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
  createHmac,
  randomBytes,
} from 'node:crypto';
import { RedactionEngine } from '@ai-crew-suite/workflow-core';

/** Tenant-derived AES-256 key supplied for artifact envelope encryption. */
export interface ArtifactEncryptionKey {
  readonly version: string;
  readonly key: Uint8Array;
}

/** Fail-closed key source supporting reads of retired artifact key versions. */
export interface ArtifactEncryptionKeyProvider {
  activeKey(tenantRef: string): Promise<ArtifactEncryptionKey | undefined>;
  keyByVersion(
    tenantRef: string,
    version: string,
  ): Promise<ArtifactEncryptionKey | undefined>;
}

/** Authenticated artifact envelope fields persisted outside the ciphertext bytea. */
export interface ArtifactEncryptionEnvelope {
  readonly ciphertext: Uint8Array;
  readonly nonce: string;
  readonly authTag: string;
}

/** Environment-backed key provider deriving a distinct key for each tenant. */
export class EnvironmentArtifactEncryptionKeyProvider
implements ArtifactEncryptionKeyProvider {
  async activeKey(tenantRef: string): Promise<ArtifactEncryptionKey | undefined> {
    const version = process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY_VERSION'];
    const encoded = process.env['AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY'];
    if (!version?.trim() || !encoded?.trim()) {
      return undefined;
    }
    return {
      version,
      key: this.deriveTenantKey(tenantRef, version, encoded),
    };
  }

  async keyByVersion(
    tenantRef: string,
    version: string,
  ): Promise<ArtifactEncryptionKey | undefined> {
    const active = await this.activeKey(tenantRef);
    if (active?.version === version) {
      return active;
    }
    const serialized = process.env['AI_CREW_SUITE_ARTIFACT_RETIRED_KEYS_JSON'];
    if (!serialized) {
      return undefined;
    }
    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    const encoded = parsed[version];
    if (typeof encoded !== 'string') {
      return undefined;
    }
    return {
      version,
      key: this.deriveTenantKey(tenantRef, version, encoded),
    };
  }

  private deriveTenantKey(
    tenantRef: string,
    version: string,
    encodedMasterKey: string,
  ): Uint8Array {
    if (tenantRef.trim().length === 0) {
      throw new TypeError('tenantRef must be non-empty for artifact encryption');
    }
    const master = Buffer.from(encodedMasterKey, 'base64');
    if (master.byteLength !== 32) {
      throw new TypeError('Artifact encryption master key must contain 32 bytes');
    }
    return createHmac('sha256', master)
      .update('ai-crew-suite/artifact/v1\0')
      .update(tenantRef)
      .update('\0')
      .update(version)
      .digest();
  }
}

/** Encrypts bytes with AES-256-GCM while preserving ciphertext byte length. */
export function encryptArtifact(
  bytes: Uint8Array,
  key: ArtifactEncryptionKey,
  aad: string,
): ArtifactEncryptionEnvelope {
  if (key.key.byteLength !== 32) {
    throw new TypeError('Artifact encryption requires a 32-byte AES-256 key');
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key.key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return {
    ciphertext: new Uint8Array(ciphertext),
    nonce: nonce.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  };
}

/** Decrypts and authenticates bytes from one persisted artifact envelope. */
export function decryptArtifact(
  envelope: ArtifactEncryptionEnvelope,
  key: ArtifactEncryptionKey,
  aad: string,
): Uint8Array {
  if (key.key.byteLength !== 32) {
    throw new TypeError('Artifact encryption requires a 32-byte AES-256 key');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key.key,
    Buffer.from(envelope.nonce, 'base64'),
  );
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
  return new Uint8Array(Buffer.concat([
    decipher.update(envelope.ciphertext),
    decipher.final(),
  ]));
}

/** Applies mandatory irreversible redaction before a structured persistence write. */
export function redactForPersistence(
  redaction: RedactionEngine,
  value: unknown,
  boundary: string,
): unknown {
  redaction.assertSafe(value);
  const result = redaction.redact(value);
  if (result.canaryDetected) {
    throw new TypeError(`Redaction canary remains at ${boundary}`);
  }
  return result.value;
}

/** Rejects artifact text that was not pre-redacted by its producer. */
export function assertArtifactRedacted(
  redaction: RedactionEngine,
  bytes: Uint8Array,
  contentType: string,
): void {
  redaction.assertSafe(Buffer.from(bytes).toString('utf8'));
  if (!/^(?:text\/|application\/(?:json|xml|javascript|x-www-form-urlencoded))/i.test(contentType)) {
    return;
  }
  const text = Buffer.from(bytes).toString('utf8');
  const result = redaction.redact(text);
  if (result.canaryDetected || result.changed) {
    throw new TypeError('Artifact content must be redacted before persistence');
  }
}
