/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import type {
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  encodeCanonicalEnvelopeAad,
} from './canonical-envelope-aad.js';
import type {
  KeyContext,
  KeyProtectionProvider,
} from './contracts/key-protection.js';
import type {
  ProviderGrant,
  ProviderGrantRefreshResult,
} from './contracts/provider.js';
import type { EncryptedCredentialRecord } from './contracts/storage.js';
import {
  encodeCanonicalBase64Url,
  CredentialEnvelopeValidationError,
  type CredentialEnvelopeV1,
} from './credential-envelope.js';
import { SanitizedBrokerError } from './failures.js';
import {
  keyProtectionPolicyFor,
  validateCredentialEnvelopeForProvider,
} from './key-protection/key-protection-policy.js';

/** Exact production input for credential payload encryption. */
export interface CredentialEncryptionInput {
  readonly payload: ProviderGrant;
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly generation: number;
}

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_ENCRYPTION_INVALID:${message}`);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keyContext(input: {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly generation: number;
}): KeyContext {
  if (
    !Number.isSafeInteger(input.generation) ||
    input.generation < 0
  ) {
    invalid('generation');
  }
  return {
    tenantId: input.tenantRef,
    connectionId: input.connectionId,
    principalKind: input.principal.kind,
    principalId: input.principal.kind === 'user'
      ? input.principal.entityRef
      : input.principal.servicePrincipalId,
    providerInstanceId: input.providerInstanceId,
    purpose: 'provider-credential',
    generation: input.generation,
  };
}

function validateGrantPayload(value: unknown): ProviderGrant {
  if (
    !isRecord(value) ||
    typeof value['accessToken'] !== 'string' ||
    (value['refreshToken'] !== undefined &&
      typeof value['refreshToken'] !== 'string') ||
    typeof value['tokenType'] !== 'string' ||
    typeof value['providerAccountId'] !== 'string' ||
    typeof value['issuedAt'] !== 'string' ||
    typeof value['expiresAt'] !== 'string' ||
    !Array.isArray(value['grantedScopes']) ||
    !value['grantedScopes'].every(scope => typeof scope === 'string')
  ) {
    invalid('plaintext grant');
  }
  const issuedAt = new Date(value['issuedAt']);
  const expiresAt = new Date(value['expiresAt']);
  if (Number.isNaN(issuedAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    invalid('grant dates');
  }
  return {
    accessToken: value['accessToken'],
    ...(value['refreshToken'] === undefined
      ? {}
      : { refreshToken: value['refreshToken'] }),
    tokenType: value['tokenType'],
    providerAccountId: value['providerAccountId'],
    issuedAt,
    expiresAt,
    grantedScopes: Object.freeze([...value['grantedScopes']]),
  };
}

function encodeGrant(payload: ProviderGrant): string {
  return JSON.stringify({
    accessToken: payload.accessToken,
    ...(payload.refreshToken === undefined
      ? {}
      : { refreshToken: payload.refreshToken }),
    tokenType: payload.tokenType,
    providerAccountId: payload.providerAccountId,
    issuedAt: payload.issuedAt.toISOString(),
    expiresAt: payload.expiresAt.toISOString(),
    grantedScopes: [...payload.grantedScopes],
  });
}

/** Validates a CSPRNG IV at the package-private cryptographic boundary. */
export function validatePayloadIv(iv: Uint8Array): void {
  if (iv.byteLength !== 12) {
    invalid('payload IV must contain exactly 12 bytes');
  }
}

/** Encrypts a provider grant with fresh DEK and IV material. */
export async function encryptCredentialPayload(
  input: CredentialEncryptionInput,
  keyProvider: KeyProtectionProvider,
): Promise<EncryptedCredentialRecord> {
  const context = keyContext(input);
  const canonicalAad = encodeCanonicalEnvelopeAad(context);
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const plaintext = Buffer.from(encodeGrant(input.payload), 'utf8');
  try {
    validatePayloadIv(iv);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(canonicalAad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const wrappedKey = await keyProvider.wrapKey({
      plaintextDek: dek,
      context,
      canonicalAad,
    });
    const envelope: CredentialEnvelopeV1 = {
      envelopeVersion: 1,
      kekProvider: wrappedKey.kekProvider,
      kekId: wrappedKey.kekId,
      kekVersion: wrappedKey.kekVersion,
      kekWrapAlgorithm: wrappedKey.kekWrapAlgorithm,
      wrappedDek: wrappedKey.wrappedDek,
      payloadAlgorithm: 'AES-256-GCM',
      payloadIv: encodeCanonicalBase64Url(iv),
      payloadAuthTag: encodeCanonicalBase64Url(authTag),
      payloadCiphertext: encodeCanonicalBase64Url(ciphertext),
    };
    return Object.freeze({
      connectionId: input.connectionId,
      tenantRef: input.tenantRef,
      envelope: JSON.stringify(Object.freeze(envelope)),
      generation: input.generation,
    });
  } finally {
    plaintext.fill(0);
    dek.fill(0);
    iv.fill(0);
  }
}

/** Decrypts one exact-generation broker record and zeroes plaintext buffers. */
export async function decryptCredentialPayload(
  record: EncryptedCredentialRecord,
  input: Omit<CredentialEncryptionInput, 'payload' | 'generation'> & {
    readonly generation: number;
  },
  keyProvider: KeyProtectionProvider,
): Promise<ProviderGrant> {
  if (
    record.connectionId !== input.connectionId ||
    record.tenantRef !== input.tenantRef ||
    record.generation !== input.generation
  ) {
    invalid('record binding');
  }
  const context = keyContext(input);
  const policy = keyProtectionPolicyFor(keyProvider);
  if (policy === undefined) {
    throw new SanitizedBrokerError('TOKEN_BROKER_KEY_POLICY_UNAVAILABLE');
  }
  let validated;
  try {
    validated = validateCredentialEnvelopeForProvider(record.envelope, keyProvider);
  } catch (error) {
    if (error instanceof CredentialEnvelopeValidationError) {
      throw new SanitizedBrokerError(
        'TOKEN_BROKER_CREDENTIAL_ENVELOPE_INVALID',
        error.diagnostic,
      );
    }
    throw new SanitizedBrokerError(
      'TOKEN_BROKER_CREDENTIAL_ENVELOPE_INVALID',
      'envelope_identity_invalid',
    );
  }
  const canonicalAad = encodeCanonicalEnvelopeAad(context);
  const dek = await keyProvider.unwrapKey({
    wrappedKey: {
      kekProvider: validated.envelope.kekProvider,
      kekId: validated.envelope.kekId,
      kekVersion: validated.envelope.kekVersion,
      kekWrapAlgorithm: validated.envelope.kekWrapAlgorithm,
      wrappedDek: validated.envelope.wrappedDek,
    },
    context,
    canonicalAad,
  });
  let plaintext: Buffer | undefined;
  try {
    if (dek.byteLength !== 32) invalid('DEK must contain exactly 32 bytes');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      dek,
      validated.payloadIv,
    );
    decipher.setAAD(canonicalAad);
    decipher.setAuthTag(validated.payloadAuthTag);
    plaintext = Buffer.concat([
      decipher.update(validated.payloadCiphertext),
      decipher.final(),
    ]);
    const parsed: unknown = JSON.parse(plaintext.toString('utf8'));
    return validateGrantPayload(parsed);
  } finally {
    plaintext?.fill(0);
    dek.fill(0);
    validated.wrappedDek.fill(0);
    validated.payloadIv.fill(0);
    validated.payloadAuthTag.fill(0);
    validated.payloadCiphertext.fill(0);
  }
}

/** Classifies a provider refresh result without exposing its secret fields. */
export function refreshResultStatus(
  result: ProviderGrantRefreshResult,
): ProviderGrantRefreshResult['status'] {
  return result.status;
}
