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
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import {
  createAuditLogEntry,
  type AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import {
  assertCanonicalEnvelopeAad,
} from '../canonical-envelope-aad.js';
import type { BrokerClock } from '../contracts/clock.js';
import type {
  KeyContext,
  KeyHealthRequest,
  KeyHealth,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '../contracts/key-protection.js';
import {
  decodeCanonicalBase64Url,
  encodeCanonicalBase64Url,
  type KekWrapAlgorithm,
} from '../credential-envelope.js';
import {
  appendKeyProtectionDiagnostic,
} from '../failures.js';
import type {
  BrokerInternalDiagnostic,
} from '../failures.js';
import {
  registerKeyProtectionPolicy,
  validateWrappingMetadata,
} from './key-protection-policy.js';

interface WrappedDekEnvelope {
  readonly salt: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

/** Configuration for development/test-only local AES-256-GCM/HKDF protection. */
export interface LocalNodeCryptoKeyProviderOptions {
  readonly environment: 'development' | 'test' | 'production' | 'regulated';
  readonly masterKey: Uint8Array;
  readonly kekId: string;
  readonly keyVersion: string;
  readonly previousMasterKeys?: Readonly<Record<string, Uint8Array>>;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
}

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_LOCAL_KEY_INVALID:${message}`);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactCanonicalString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    invalid(field);
  }
  return value;
}

function envelopeFrom(wrappedDek: string): WrappedDekEnvelope {
  let decoded: Uint8Array | undefined;
  try {
    decoded = decodeCanonicalBase64Url(wrappedDek, 1, 4096);
    const parsed: unknown = JSON.parse(Buffer.from(decoded).toString('utf8'));
    if (
      !isRecord(parsed) ||
      Object.keys(parsed).length !== 4 ||
      !Object.hasOwn(parsed, 'salt') ||
      !Object.hasOwn(parsed, 'nonce') ||
      !Object.hasOwn(parsed, 'ciphertext') ||
      !Object.hasOwn(parsed, 'authTag')
    ) {
      return invalid('wrapped DEK');
    }
    return Object.freeze({
      salt: exactCanonicalString(parsed['salt'], 'salt'),
      nonce: exactCanonicalString(parsed['nonce'], 'nonce'),
      ciphertext: exactCanonicalString(parsed['ciphertext'], 'ciphertext'),
      authTag: exactCanonicalString(parsed['authTag'], 'authTag'),
    });
  } catch (error) {
    if (error instanceof TypeError &&
        error.message.startsWith('TOKEN_BROKER_LOCAL_KEY_INVALID:')) {
      throw error;
    }
    return invalid('wrapped DEK');
  } finally {
    decoded?.fill(0);
  }
}

/** AES-256-GCM/HKDF key protection available only in development and test. */
export class LocalNodeCryptoKeyProvider implements KeyProtectionProvider {
  public readonly providerId = 'local-node-crypto';
  private readonly keys: ReadonlyMap<string, Uint8Array>;
  private readonly policy;

  public constructor(
    private readonly options: LocalNodeCryptoKeyProviderOptions,
  ) {
    if (
      options.environment === 'production' ||
      options.environment === 'regulated'
    ) {
      throw new TypeError(
        'TOKEN_BROKER_LOCAL_KEY_PROVIDER_ENVIRONMENT_FORBIDDEN',
      );
    }
    const activeVersion = exactCanonicalString(
      options.keyVersion,
      'active version',
    );
    const kekId = exactCanonicalString(options.kekId, 'KEK ID');
    if (options.masterKey.byteLength !== 32) {
      invalid('master key length');
    }
    const keys = new Map<string, Uint8Array>([
      [activeVersion, new Uint8Array(options.masterKey)],
    ]);
    for (const [version, key] of Object.entries(
      options.previousMasterKeys ?? {},
    )) {
      exactCanonicalString(version, 'historical version');
      if (key.byteLength !== 32) invalid('historical master key length');
      keys.set(version, new Uint8Array(key));
    }
    this.keys = keys;
    this.policy = Object.freeze({
      activeProviderId: this.providerId,
      allowedKekIds: new Set([kekId]),
      knownKekVersions: new Map([
        [kekId, new Set(keys.keys())],
      ]),
      approvedKekWrapAlgorithms: new Set<KekWrapAlgorithm>([
        'HMAC-SHA256-KDF',
      ]),
    });
    registerKeyProtectionPolicy(this, this.policy);
  }

  /** Wraps one caller-owned DEK under the configured active local version. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    try {
      try {
        assertCanonicalEnvelopeAad(input.context, input.canonicalAad);
        this.assertNotAborted(input.signal);
        if (input.plaintextDek.byteLength !== 32) {
          invalid('DEK length');
        }
      } catch (error) {
        await this.auditValidation(
          input.context,
          'envelope_binary_invalid',
        );
        throw error;
      }
      return this.wrap(
        input.plaintextDek,
        input.canonicalAad,
        this.options.keyVersion,
      );
    } finally {
      input.plaintextDek.fill(0);
    }
  }

  /** Unwraps one exact historical local key version and durably audits it. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    try {
      assertCanonicalEnvelopeAad(input.context, input.canonicalAad);
      this.assertNotAborted(input.signal);
      validateWrappingMetadata(input.wrappedKey, this.policy);
    } catch (error) {
      await this.auditValidation(
        input.context,
        'envelope_kek_invalid',
      );
      throw error;
    }
    const masterKey = this.keys.get(input.wrappedKey.kekVersion);
    if (masterKey === undefined) {
      invalid('unavailable key version');
    }
    const envelope = envelopeFrom(input.wrappedKey.wrappedDek);
    const salt = decodeCanonicalBase64Url(envelope.salt, 32, 32, 32);
    const nonce = decodeCanonicalBase64Url(envelope.nonce, 12, 12, 12);
    const authTag = decodeCanonicalBase64Url(envelope.authTag, 16, 16, 16);
    const ciphertext = decodeCanonicalBase64Url(
      envelope.ciphertext,
      32,
      32,
      32,
    );
    const derived = this.deriveKey(masterKey, salt);
    let plaintext: Buffer | undefined;
    try {
      const decipher = createDecipheriv('aes-256-gcm', derived, nonce);
      decipher.setAAD(input.canonicalAad);
      decipher.setAuthTag(authTag);
      plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]);
      if (plaintext.byteLength !== 32) invalid('DEK length');
      try {
        await this.options.auditLogSink.append(createAuditLogEntry({
          tenantRef: input.context.tenantId,
          eventId: randomUUID(),
          eventType: 'token.dek.unwrapped',
          occurredAt: this.options.clock.now().toISOString(),
          actor: {
            kind: 'service',
            servicePrincipalId: 'ai-crew-suite:token-broker',
          },
          payload: {
            purpose: input.context.purpose,
            connectionId: input.context.connectionId,
            providerInstanceId: input.context.providerInstanceId,
            generation: input.context.generation,
          },
        }));
      } catch {
        plaintext.fill(0);
        throw new TypeError('TOKEN_BROKER_UNWRAP_AUDIT_UNAVAILABLE');
      }
      return plaintext;
    } finally {
      salt.fill(0);
      nonce.fill(0);
      authTag.fill(0);
      ciphertext.fill(0);
      derived.fill(0);
      if (plaintext !== undefined && plaintext.byteLength !== 32) {
        plaintext.fill(0);
      }
    }
  }

  /** Rewraps an exact historical DEK under the configured active version. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    try {
      assertCanonicalEnvelopeAad(input.context, input.canonicalAad);
      validateWrappingMetadata(input.wrappedKey, this.policy);
    } catch (error) {
      await this.auditValidation(
        input.context,
        'envelope_kek_invalid',
      );
      throw error;
    }
    const plaintext = await this.unwrapKey({
      wrappedKey: input.wrappedKey,
      context: input.context,
      canonicalAad: input.canonicalAad,
      signal: input.signal,
    });
    try {
      if (
        input.targetKekVersion !== undefined &&
        input.targetKekVersion !== this.options.keyVersion
      ) {
        invalid('target version');
      }
      return this.wrap(
        plaintext,
        input.canonicalAad,
        this.options.keyVersion,
      );
    } finally {
      plaintext.fill(0);
    }
  }

  /** Reports the enabled state for the active or exact historical local key. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    this.assertNotAborted(input.signal);
    const version = input.kekVersion ?? this.options.keyVersion;
    if (
      input.kekId !== this.options.kekId ||
      !this.keys.has(version)
    ) {
      invalid('health reference');
    }
    return Object.freeze({
      kekId: this.options.kekId,
      kekVersion: version,
      enabled: true,
    });
  }

  private wrap(
    dek: Uint8Array,
    canonicalAad: Uint8Array,
    version: string,
  ): KeyReference {
    const masterKey = this.keys.get(version);
    if (masterKey === undefined) invalid('unavailable key version');
    const salt = randomBytes(32);
    const nonce = randomBytes(12);
    const derived = this.deriveKey(masterKey, salt);
    try {
      const cipher = createCipheriv('aes-256-gcm', derived, nonce);
      cipher.setAAD(canonicalAad);
      const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
      const authTag = cipher.getAuthTag();
      const serialized = Buffer.from(JSON.stringify({
        salt: encodeCanonicalBase64Url(salt),
        nonce: encodeCanonicalBase64Url(nonce),
        ciphertext: encodeCanonicalBase64Url(ciphertext),
        authTag: encodeCanonicalBase64Url(authTag),
      }), 'utf8');
      try {
        return Object.freeze({
          kekId: this.options.kekId,
          kekVersion: version,
          kekProvider: this.providerId,
          kekWrapAlgorithm: 'HMAC-SHA256-KDF',
          wrappedDek: encodeCanonicalBase64Url(serialized),
        });
      } finally {
        ciphertext.fill(0);
        authTag.fill(0);
        serialized.fill(0);
      }
    } finally {
      salt.fill(0);
      nonce.fill(0);
      derived.fill(0);
    }
  }

  private deriveKey(masterKey: Uint8Array, salt: Uint8Array): Buffer {
    return Buffer.from(hkdfSync(
      'sha256',
      masterKey,
      salt,
      Buffer.from('ai-crew-suite:local-node-crypto:dek-wrap:v1'),
      32,
    ));
  }

  private assertNotAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
      throw new DOMException('KMS operation aborted', 'AbortError');
    }
  }

  private async auditValidation(
    context: KeyContext,
    diagnostic: BrokerInternalDiagnostic,
  ): Promise<void> {
    await appendKeyProtectionDiagnostic({
      auditLogSink: this.options.auditLogSink,
      clock: this.options.clock,
      tenantId: context.tenantId,
      connectionId: context.connectionId,
      providerInstanceId: context.providerInstanceId,
      generation: context.generation,
      diagnostic,
    });
  }
}
