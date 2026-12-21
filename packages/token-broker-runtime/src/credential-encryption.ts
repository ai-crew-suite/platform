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
import type { KeyContext, KeyProtectionProvider } from './contracts/key-protection.js';
import type {
  ProviderGrant,
  ProviderGrantRefreshResult,
} from './contracts/provider.js';
import type { EncryptedCredentialRecord } from './contracts/storage.js';

interface CiphertextEnvelope {
  readonly ciphertext: string;
  readonly nonce: string;
  readonly authTag: string;
}

interface WrappedKeyEnvelope {
  readonly wrappedDek: string;
  readonly kekId: string;
  readonly kekVersion: string;
}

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

function keyContext(input: CredentialEncryptionInput): KeyContext {
  if (!Number.isSafeInteger(input.generation) || input.generation < 0) {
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

function aad(context: KeyContext): Buffer {
  return Buffer.from(JSON.stringify({
    tenantId: context.tenantId,
    connectionId: context.connectionId,
    principalKind: context.principalKind,
    principalId: context.principalId,
    providerInstanceId: context.providerInstanceId,
    purpose: context.purpose,
    generation: context.generation,
  }));
}

function parseEnvelope(
  serialized: string,
  fields: readonly string[],
): Readonly<Record<string, string>> {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    invalid('envelope');
  }
  if (!isRecord(value) || fields.some(field => typeof value[field] !== 'string')) {
    invalid('envelope fields');
  }
  return Object.freeze(Object.fromEntries(
    fields.map(field => [field, String(value[field])]),
  ));
}

function requiredField(
  envelope: Readonly<Record<string, string>>,
  field: string,
): string {
  const value = envelope[field];
  if (value === undefined) {
    invalid(`missing ${field}`);
  }
  return value;
}

function validateGrantPayload(value: unknown): ProviderGrant {
  if (!isRecord(value) ||
      typeof value['accessToken'] !== 'string' ||
      (value['refreshToken'] !== undefined &&
        typeof value['refreshToken'] !== 'string') ||
      typeof value['tokenType'] !== 'string' ||
      typeof value['providerAccountId'] !== 'string' ||
      typeof value['issuedAt'] !== 'string' ||
      typeof value['expiresAt'] !== 'string' ||
      !Array.isArray(value['grantedScopes']) ||
      !value['grantedScopes'].every(scope => typeof scope === 'string')) {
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
  const generated = await keyProvider.generateDataKey(context);
  if (generated.plaintextDek.byteLength !== 32) {
    generated.plaintextDek.fill(0);
    invalid('DEK must contain exactly 32 bytes');
  }
  const plaintext = Buffer.from(encodeGrant(input.payload), 'utf8');
  const iv = randomBytes(12);
  try {
    validatePayloadIv(iv);
    const cipher = createCipheriv('aes-256-gcm', generated.plaintextDek, iv);
    cipher.setAAD(aad(context));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const payload: CiphertextEnvelope = {
      ciphertext: ciphertext.toString('base64'),
      nonce: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
    };
    const wrapped: WrappedKeyEnvelope = {
      wrappedDek: generated.wrapped.ciphertext,
      kekId: generated.wrapped.keyId,
      kekVersion: generated.wrapped.keyId,
    };
    return Object.freeze({
      connectionId: input.connectionId,
      tenantRef: input.tenantRef,
      ciphertext: JSON.stringify(payload),
      generation: input.generation,
      wrappedKeyRef: JSON.stringify(wrapped),
    });
  } finally {
    plaintext.fill(0);
    generated.plaintextDek.fill(0);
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
  if (record.connectionId !== input.connectionId ||
      record.tenantRef !== input.tenantRef ||
      record.generation !== input.generation) {
    invalid('record binding');
  }
  const context = keyContext({ ...input, payload: {
    accessToken: '',
    tokenType: '',
    providerAccountId: '',
    issuedAt: new Date(0),
    expiresAt: new Date(0),
    grantedScopes: [],
  } });
  const ciphertext = parseEnvelope(
    record.ciphertext,
    ['ciphertext', 'nonce', 'authTag'],
  );
  const wrapped = parseEnvelope(
    record.wrappedKeyRef,
    ['wrappedDek', 'kekId', 'kekVersion'],
  );
  if (wrapped['kekId'] !== wrapped['kekVersion']) {
    invalid('wrapped key identity');
  }
  const dek = await keyProvider.unwrapDataKey({
    keyId: requiredField(wrapped, 'kekId'),
    ciphertext: requiredField(wrapped, 'wrappedDek'),
  }, context);
  if (dek.byteLength !== 32) {
    dek.fill(0);
    invalid('DEK must contain exactly 32 bytes');
  }
  let plaintext: Buffer | undefined;
  try {
    const iv = Buffer.from(requiredField(ciphertext, 'nonce'), 'base64');
    validatePayloadIv(iv);
    const decipher = createDecipheriv('aes-256-gcm', dek, iv);
    decipher.setAAD(aad(context));
    decipher.setAuthTag(Buffer.from(requiredField(ciphertext, 'authTag'), 'base64'));
    plaintext = Buffer.concat([
      decipher.update(Buffer.from(requiredField(ciphertext, 'ciphertext'), 'base64')),
      decipher.final(),
    ]);
    return validateGrantPayload(JSON.parse(plaintext.toString('utf8')));
  } finally {
    plaintext?.fill(0);
    dek.fill(0);
  }
}

/** Classifies a provider refresh result without exposing its secret fields. */
export function refreshResultStatus(
  result: ProviderGrantRefreshResult,
): ProviderGrantRefreshResult['status'] {
  return result.status;
}
