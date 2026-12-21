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
import type { BrokerClock } from '../contracts/clock.js';
import type {
  KeyContext,
  KeyProtectionProvider,
  WrappedKey,
} from '../contracts/key-protection.js';

interface WrappedDekEnvelope {
  readonly salt: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

/** Configuration for the development/test or explicitly opted-in local provider. */
export interface LocalNodeCryptoKeyProviderOptions {
  readonly environment: 'development' | 'test' | 'production';
  readonly masterKey: Uint8Array;
  readonly keyVersion: string;
  readonly previousMasterKeys?: Readonly<Record<string, Uint8Array>>;
  readonly allowLocalMasterKeyInProduction?: boolean;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function envelopeFrom(wrapped: WrappedKey): WrappedDekEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(wrapped.ciphertext);
  } catch {
    throw new TypeError('TOKEN_BROKER_WRAPPED_DEK_INVALID');
  }
  if (
    !isRecord(value) ||
    typeof value['salt'] !== 'string' ||
    typeof value['nonce'] !== 'string' ||
    typeof value['ciphertext'] !== 'string' ||
    typeof value['authTag'] !== 'string'
  ) {
    throw new TypeError('TOKEN_BROKER_WRAPPED_DEK_INVALID');
  }
  return {
    salt: value['salt'],
    nonce: value['nonce'],
    ciphertext: value['ciphertext'],
    authTag: value['authTag'],
  };
}

function validateContext(context: KeyContext): void {
  if (
    !context.tenantId.trim() ||
    !context.connectionId.trim() ||
    !context.principalId.trim() ||
    !context.providerInstanceId.trim() ||
    !Number.isSafeInteger(context.generation) ||
    context.generation < 0
  ) {
    throw new TypeError('TOKEN_BROKER_KEY_CONTEXT_INVALID');
  }
}

/** AES-256-GCM/HKDF local key protection for non-cloud environments. */
export class LocalNodeCryptoKeyProvider implements KeyProtectionProvider {
  public readonly providerId = 'local-node-crypto';
  private readonly keys: ReadonlyMap<string, Uint8Array>;

  public constructor(private readonly options: LocalNodeCryptoKeyProviderOptions) {
    if (
      options.environment === 'production' &&
      options.allowLocalMasterKeyInProduction !== true
    ) {
      throw new TypeError(
        'LocalNodeCryptoKeyProvider in production requires allowLocalMasterKeyInProduction',
      );
    }
    if (options.masterKey.byteLength !== 32 || !options.keyVersion.trim()) {
      throw new TypeError('TOKEN_BROKER_LOCAL_MASTER_KEY_INVALID');
    }
    const keys = new Map<string, Uint8Array>([
      [options.keyVersion, new Uint8Array(options.masterKey)],
    ]);
    for (const [version, key] of Object.entries(options.previousMasterKeys ?? {})) {
      if (!version.trim() || key.byteLength !== 32) {
        throw new TypeError('TOKEN_BROKER_LOCAL_MASTER_KEY_INVALID');
      }
      keys.set(version, new Uint8Array(key));
    }
    this.keys = keys;
  }

  /** Generates one CSPRNG-backed 32-byte DEK and its wrapped form. */
  public async generateDataKey(
    context: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }> {
    validateContext(context);
    const dek = new Uint8Array(randomBytes(32));
    return {
      plaintextDek: dek,
      wrapped: this.wrap(dek, context, this.options.keyVersion),
    };
  }

  /** Unwraps a DEK and durably audits the operation without secret material. */
  public async unwrapDataKey(
    wrapped: WrappedKey,
    context: KeyContext,
  ): Promise<Uint8Array> {
    validateContext(context);
    const version = this.versionFromKeyId(wrapped.keyId);
    const masterKey = this.keys.get(version);
    if (!masterKey) {
      throw new TypeError('TOKEN_BROKER_KEY_VERSION_UNAVAILABLE');
    }
    const envelope = envelopeFrom(wrapped);
    const derived = this.deriveKey(masterKey, Buffer.from(envelope.salt, 'base64'));
    const decipher = createDecipheriv(
      'aes-256-gcm',
      derived,
      Buffer.from(envelope.nonce, 'base64'),
    );
    decipher.setAAD(this.aad(context));
    decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
    try {
      await this.options.auditLogSink.append(createAuditLogEntry({
        tenantRef: context.tenantId,
        eventId: randomUUID(),
        eventType: 'token.dek.unwrapped',
        occurredAt: this.options.clock.now().toISOString(),
        actor: {
          kind: 'service',
          servicePrincipalId: 'ai-crew-suite:token-broker',
        },
        payload: {
          purpose: context.purpose,
          keyVersion: version,
          connectionId: context.connectionId,
          providerInstanceId: context.providerInstanceId,
          generation: context.generation,
        },
      }));
      return plaintext;
    } catch {
      plaintext.fill(0);
      throw new TypeError('TOKEN_BROKER_UNWRAP_AUDIT_UNAVAILABLE');
    }
  }

  /** Rewraps a DEK under the active key version using unchanged AAD. */
  public async rewrap(
    wrapped: WrappedKey,
    context: KeyContext,
  ): Promise<WrappedKey> {
    const plaintext = await this.unwrapDataKey(wrapped, context);
    try {
      return this.wrap(plaintext, context, this.options.keyVersion);
    } finally {
      plaintext.fill(0);
    }
  }

  private wrap(
    dek: Uint8Array,
    context: KeyContext,
    version: string,
  ): WrappedKey {
    const masterKey = this.keys.get(version);
    if (!masterKey) {
      throw new TypeError('TOKEN_BROKER_KEY_VERSION_UNAVAILABLE');
    }
    const salt = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.deriveKey(masterKey, salt),
      nonce,
    );
    cipher.setAAD(this.aad(context));
    const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
    const envelope: WrappedDekEnvelope = {
      salt: salt.toString('base64'),
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
    };
    return {
      keyId: `local-node-crypto:${version}`,
      ciphertext: JSON.stringify(envelope),
    };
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

  private aad(context: KeyContext): Buffer {
    validateContext(context);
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

  private versionFromKeyId(keyId: string): string {
    const prefix = 'local-node-crypto:';
    if (!keyId.startsWith(prefix) || keyId.length === prefix.length) {
      throw new TypeError('TOKEN_BROKER_WRAPPED_DEK_INVALID');
    }
    return keyId.slice(prefix.length);
  }
}
