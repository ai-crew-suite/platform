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
  type KeyContext,
  type KeyProtectionProvider,
  type WrappedKey,
} from '@ai-crew-suite/workflow-core';

interface WrappedDekEnvelope {
  readonly salt: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

/** Full AAD identity required for credential-purpose DEKs. */
export interface LocalNodeCryptoContext extends KeyContext {
  readonly connectionId: string;
  readonly principal: string;
  readonly providerInstanceId: string;
  readonly generation: number;
}

/** Configuration for the built-in Node.js envelope-key provider. */
export interface LocalNodeCryptoKeyProviderOptions {
  readonly environment: 'development' | 'test' | 'production';
  readonly masterKey: Uint8Array;
  readonly keyVersion: string;
  readonly previousMasterKeys?: Readonly<Record<string, Uint8Array>>;
  readonly allowLocalMasterKeyInProduction?: boolean;
  readonly auditLogSink: AuditLogSink;
}

function isCredentialContext(context: KeyContext): context is LocalNodeCryptoContext {
  const candidate = context as Partial<LocalNodeCryptoContext>;
  return typeof candidate.connectionId === 'string' &&
    typeof candidate.principal === 'string' &&
    typeof candidate.providerInstanceId === 'string' &&
    Number.isSafeInteger(candidate.generation) &&
    (candidate.generation ?? -1) >= 0;
}

function envelopeFrom(wrapped: WrappedKey): WrappedDekEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(wrapped.ciphertext) as unknown;
  } catch {
    throw new TypeError('Wrapped DEK envelope is malformed');
  }
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('Wrapped DEK envelope is malformed');
  }
  const envelope = value as Partial<WrappedDekEnvelope>;
  if (
    typeof envelope.salt !== 'string' ||
    typeof envelope.nonce !== 'string' ||
    typeof envelope.ciphertext !== 'string' ||
    typeof envelope.authTag !== 'string'
  ) {
    throw new TypeError('Wrapped DEK envelope is malformed');
  }
  return envelope as WrappedDekEnvelope;
}

/** AES-256-GCM/HKDF local provider for development, test, or opted-in production. */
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
    if (options.masterKey.byteLength !== 32) {
      throw new TypeError('Local master key must contain exactly 32 bytes');
    }
    if (!options.keyVersion.trim()) {
      throw new TypeError('Local master key version is required');
    }
    const keys = new Map<string, Uint8Array>([
      [options.keyVersion, new Uint8Array(options.masterKey)],
    ]);
    for (const [version, key] of Object.entries(options.previousMasterKeys ?? {})) {
      if (!version.trim() || key.byteLength !== 32) {
        throw new TypeError('Previous local master keys require a version and 32 bytes');
      }
      keys.set(version, new Uint8Array(key));
    }
    this.keys = keys;
  }

  /** Generates a random DEK and returns its authenticated wrapped form. */
  public async generateDataKey(
    context: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }> {
    const dek = randomBytes(32);
    return {
      plaintextDek: dek,
      wrapped: this.wrap(dek, context, this.options.keyVersion),
    };
  }

  /** Unwraps a DEK, recording secret-free audit evidence before returning it. */
  public async unwrapDataKey(
    wrapped: WrappedKey,
    context: KeyContext,
  ): Promise<Uint8Array> {
    const version = this.versionFromKeyId(wrapped.keyId);
    const masterKey = this.keys.get(version);
    if (!masterKey) {
      throw new TypeError('Wrapped DEK references an unavailable key version');
    }
    const envelope = envelopeFrom(wrapped);
    const derivedKey = this.deriveKey(masterKey, Buffer.from(envelope.salt, 'base64'));
    const dek = createDecipheriv(
      'aes-256-gcm',
      derivedKey,
      Buffer.from(envelope.nonce, 'base64'),
    );
    dek.setAAD(this.aad(context));
    dek.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
    const plaintext = Buffer.concat([
      dek.update(Buffer.from(envelope.ciphertext, 'base64')),
      dek.final(),
    ]);
    try {
      await this.options.auditLogSink.append(createAuditLogEntry({
        tenantRef: context.tenantRef,
        eventId: randomUUID(),
        eventType: 'token.dek.unwrapped',
        occurredAt: new Date().toISOString(),
        actor: {
          kind: 'service',
          servicePrincipalId: 'ai-crew-suite:token-broker',
        },
        payload: {
          purpose: context.purpose,
          keyVersion: version,
          ...(isCredentialContext(context)
            ? {
                connectionId: context.connectionId,
                providerInstanceId: context.providerInstanceId,
                generation: context.generation,
              }
            : {}),
        },
      }));
    } catch (error) {
      plaintext.fill(0);
      throw error;
    }
    return plaintext;
  }

  /** Rewraps a DEK under the active key version without changing its AAD. */
  public async rewrap(wrapped: WrappedKey, context: KeyContext): Promise<WrappedKey> {
    const plaintext = await this.unwrapDataKey(wrapped, context);
    try {
      return this.wrap(plaintext, context, this.options.keyVersion);
    } finally {
      plaintext.fill(0);
    }
  }

  private wrap(dek: Uint8Array, context: KeyContext, version: string): WrappedKey {
    const masterKey = this.keys.get(version);
    if (!masterKey) {
      throw new TypeError('Local master key version is unavailable');
    }
    const salt = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.deriveKey(masterKey, salt), nonce);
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
    if (context.purpose === 'provider-credential' && !isCredentialContext(context)) {
      throw new TypeError('Credential DEKs require complete connection AAD');
    }
    const aad = isCredentialContext(context)
      ? {
          tenantRef: context.tenantRef,
          connectionId: context.connectionId,
          principal: context.principal,
          providerInstanceId: context.providerInstanceId,
          purpose: context.purpose,
          generation: context.generation,
        }
      : { tenantRef: context.tenantRef, purpose: context.purpose };
    return Buffer.from(JSON.stringify(aad));
  }

  private versionFromKeyId(keyId: string): string {
    const prefix = 'local-node-crypto:';
    if (!keyId.startsWith(prefix) || keyId.length === prefix.length) {
      throw new TypeError('Wrapped DEK key identifier is malformed');
    }
    return keyId.slice(prefix.length);
  }
}
