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

const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_CIPHERTEXT_BYTES = 4_096;
const MIN_VERIFIER_LENGTH = 43;
const MAX_VERIFIER_LENGTH = 128;

/** Backstage-owned, non-KMS custody for one short-lived OAuth verifier. */
export interface OAuthVerifierCustody {
  encrypt(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly providerInstanceId: string;
    readonly stateHash: string;
    readonly verifier: string;
  }): Promise<Uint8Array>;
  decrypt(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly providerInstanceId: string;
    readonly stateHash: string;
    readonly ciphertext: Uint8Array | Buffer;
  }): Promise<string>;
}

function invalidCustodyMaterial(): TypeError {
  return new TypeError('OAuth verifier custody material is invalid');
}

function associatedData(input: {
  readonly tenantId: string;
  readonly principalId: string;
  readonly consentId: string;
  readonly providerInstanceId: string;
  readonly stateHash: string;
}): Buffer {
  if (
    input.tenantId.length < 1 ||
    input.tenantId.length > 256 ||
    input.principalId.length < 1 ||
    input.principalId.length > 256 ||
    input.consentId.length < 1 ||
    input.consentId.length > 256 ||
    input.providerInstanceId.length < 1 ||
    input.providerInstanceId.length > 256 ||
    !/^[0-9a-f]{64}$/u.test(input.stateHash)
  ) {
    throw invalidCustodyMaterial();
  }
  return Buffer.from(JSON.stringify([
    'ai-crew-suite.oauth-verifier.v1',
    input.tenantId,
    input.principalId,
    input.consentId,
    input.providerInstanceId,
    input.stateHash,
  ]), 'utf8');
}

class NodeOAuthVerifierCustody implements OAuthVerifierCustody {
  private readonly key: Buffer;

  public constructor(key: Buffer) {
    this.key = Buffer.from(key);
  }

  public async encrypt(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly providerInstanceId: string;
    readonly stateHash: string;
    readonly verifier: string;
  }): Promise<Uint8Array> {
    if (
      input.verifier.length < MIN_VERIFIER_LENGTH ||
      input.verifier.length > MAX_VERIFIER_LENGTH ||
      !/^[A-Za-z0-9._~-]+$/u.test(input.verifier)
    ) {
      throw invalidCustodyMaterial();
    }
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(associatedData(input));
    const encrypted = Buffer.concat([
      cipher.update(input.verifier, 'utf8'),
      cipher.final(),
    ]);
    const envelope = Buffer.concat([
      Buffer.of(VERSION),
      nonce,
      cipher.getAuthTag(),
      encrypted,
    ]);
    if (envelope.byteLength > MAX_CIPHERTEXT_BYTES) {
      throw invalidCustodyMaterial();
    }
    return envelope;
  }

  public async decrypt(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly providerInstanceId: string;
    readonly stateHash: string;
    readonly ciphertext: Uint8Array | Buffer;
  }): Promise<string> {
    if (
      !(input.ciphertext instanceof Uint8Array) ||
      input.ciphertext.byteLength <= 1 + NONCE_BYTES + TAG_BYTES ||
      input.ciphertext.byteLength > MAX_CIPHERTEXT_BYTES
    ) {
      throw invalidCustodyMaterial();
    }
    const envelope = Buffer.from(input.ciphertext);
    if (envelope[0] !== VERSION) throw invalidCustodyMaterial();
    const nonce = envelope.subarray(1, 1 + NONCE_BYTES);
    const tagStart = 1 + NONCE_BYTES;
    const ciphertextStart = tagStart + TAG_BYTES;
    const tag = envelope.subarray(tagStart, ciphertextStart);
    const encrypted = envelope.subarray(ciphertextStart);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(associatedData(input));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]);
      try {
        const verifier = plaintext.toString('utf8');
        if (
          verifier.length < MIN_VERIFIER_LENGTH ||
          verifier.length > MAX_VERIFIER_LENGTH ||
          !/^[A-Za-z0-9._~-]+$/u.test(verifier)
        ) {
          throw invalidCustodyMaterial();
        }
        return verifier;
      } finally {
        plaintext.fill(0);
      }
    } catch {
      throw invalidCustodyMaterial();
    }
  }
}

/**
 * Parses the dedicated 32-byte Backstage verifier-custody key.
 *
 * The key must be independently provisioned and must never be copied from
 * artifact, broker, DEK, KEK, or KMS configuration.
 */
export function parseOAuthVerifierCustodyKey(
  encoded: string | undefined,
): Buffer {
  if (
    encoded === undefined ||
    encoded.length === 0 ||
    !/^[A-Za-z0-9_-]{43}$/u.test(encoded)
  ) {
    throw new Error(
      'AI_CREW_SUITE_OAUTH_VERIFIER_KEY must contain 32 base64url bytes',
    );
  }
  const key = Buffer.from(encoded, 'base64url');
  if (key.byteLength !== 32 || key.toString('base64url') !== encoded) {
    throw new Error(
      'AI_CREW_SUITE_OAUTH_VERIFIER_KEY must contain 32 base64url bytes',
    );
  }
  return key;
}

/** Constructs Backstage verifier custody with a validated process key. */
export function createOAuthVerifierCustody(key: Buffer): OAuthVerifierCustody {
  if (key.byteLength !== 32) throw invalidCustodyMaterial();
  return new NodeOAuthVerifierCustody(key);
}
