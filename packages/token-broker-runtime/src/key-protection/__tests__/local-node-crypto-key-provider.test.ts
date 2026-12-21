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
import { describe, expect, it } from 'vitest';
import { encodeCanonicalEnvelopeAad } from '../../canonical-envelope-aad.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
} from '../../credential-encryption.js';
import type { KeyContext } from '../../contracts/key-protection.js';
import {
  intentFixture,
  TestAuditSink,
  fixedClock,
} from '../../__tests__/test-helpers.js';
import {
  LocalNodeCryptoKeyProvider,
  type LocalNodeCryptoKeyProviderOptions,
} from '../local-node-crypto-key-provider.js';

const keyContext: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'user',
  principalId: 'user:alice',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};

function createProvider(
  version = 'v1',
  masterKey: Uint8Array = new Uint8Array(32).fill(1),
  previousMasterKeys?: Readonly<Record<string, Uint8Array>>,
): LocalNodeCryptoKeyProvider {
  return new LocalNodeCryptoKeyProvider({
    environment: 'test',
    masterKey,
    kekId: 'local-test-kek',
    keyVersion: version,
    previousMasterKeys,
    auditLogSink: new TestAuditSink(),
    clock: fixedClock(),
  });
}

describe('LocalNodeCryptoKeyProvider', () => {
  it('rotates wrapping metadata without changing canonical payload bytes', async () => {
    const oldProvider = createProvider();
    const provider = createProvider(
      'v2',
      new Uint8Array(32).fill(2),
      { v1: new Uint8Array(32).fill(1) },
    );
    const fixture = intentFixture();
    const input = {
      payload: {
        accessToken: 'payload-canary',
        tokenType: 'Bearer',
        providerAccountId: 'account-1',
        issuedAt: new Date('2026-01-01T00:00:00.000Z'),
        expiresAt: new Date('2026-01-01T00:10:00.000Z'),
        grantedScopes: ['read'],
      },
      tenantRef: fixture.intent.tenantRef,
      connectionId: 'connection-1',
      principal: fixture.intent.principal,
      providerInstanceId: 'provider-1',
      generation: 1,
    };
    const record = await encryptCredentialPayload(input, oldProvider);
    const oldEnvelope: Record<string, unknown> =
      JSON.parse(record.envelope);
    const aad = encodeCanonicalEnvelopeAad(keyContext);
    const rewrapped = await provider.rewrapKey({
      wrappedKey: {
        kekProvider: String(oldEnvelope['kekProvider']),
        kekId: String(oldEnvelope['kekId']),
        kekVersion: String(oldEnvelope['kekVersion']),
        kekWrapAlgorithm: 'HMAC-SHA256-KDF',
        wrappedDek: String(oldEnvelope['wrappedDek']),
      },
      context: keyContext,
      canonicalAad: aad,
    });
    oldEnvelope['kekProvider'] = rewrapped.kekProvider;
    oldEnvelope['kekId'] = rewrapped.kekId;
    oldEnvelope['kekVersion'] = rewrapped.kekVersion;
    oldEnvelope['kekWrapAlgorithm'] = rewrapped.kekWrapAlgorithm;
    oldEnvelope['wrappedDek'] = rewrapped.wrappedDek;
    const rotatedEnvelope = JSON.stringify(oldEnvelope);
    const rotated: Record<string, unknown> =
      JSON.parse(rotatedEnvelope);
    const original: Record<string, unknown> =
      JSON.parse(record.envelope);
    expect(rotated['payloadCiphertext']).toBe(
      original['payloadCiphertext'],
    );
    expect(rotated['payloadIv']).toBe(original['payloadIv']);
    expect(rotated['payloadAuthTag']).toBe(original['payloadAuthTag']);
    const decrypted = await decryptCredentialPayload({
      ...record,
      envelope: rotatedEnvelope,
    }, {
      tenantRef: input.tenantRef,
      connectionId: input.connectionId,
      principal: input.principal,
      providerInstanceId: input.providerInstanceId,
      generation: input.generation,
    }, provider);
    expect(decrypted.accessToken).toBe('payload-canary');
  });

  it('round-trips with exact canonical AAD and redacts unwrap audit', async () => {
    const audit = new TestAuditSink();
    const provider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(7),
      kekId: 'local-test-kek',
      keyVersion: 'v1',
      auditLogSink: audit,
      clock: fixedClock(),
    });
    const aad = encodeCanonicalEnvelopeAad(keyContext);
    const plaintext = new Uint8Array(32).fill(3);
    const expected = new Uint8Array(plaintext);
    const wrapped = await provider.wrapKey({
      plaintextDek: plaintext,
      context: keyContext,
      canonicalAad: aad,
    });
    expect(plaintext.every(byte => byte === 0)).toBe(true);
    const recovered = await provider.unwrapKey({
      wrappedKey: wrapped,
      context: keyContext,
      canonicalAad: aad,
    });
    expect(new Uint8Array(recovered)).toEqual(expected);
    expect(audit.entries).toHaveLength(1);
    expect(JSON.stringify(audit.entries)).not.toContain('AwMDA');
    recovered.fill(0);
    await expect(provider.unwrapKey({
      wrappedKey: wrapped,
      context: { ...keyContext, tenantId: 'tenant-b' },
      canonicalAad: aad,
    })).rejects.toThrow();
  });

  it('rejects production and regulated environments without an opt-in', () => {
    const environments: ReadonlyArray<
      LocalNodeCryptoKeyProviderOptions['environment']
    > = ['production', 'regulated'];
    for (const environment of environments) {
      expect(() => new LocalNodeCryptoKeyProvider({
        environment,
        masterKey: new Uint8Array(32).fill(1),
        kekId: 'local-test-kek',
        keyVersion: 'v1',
        auditLogSink: new TestAuditSink(),
        clock: fixedClock(),
      })).toThrow('ENVIRONMENT_FORBIDDEN');
    }
  });

  it('uses exact historical versions while rewrapping to the active version', async () => {
    const oldProvider = createProvider();
    const aad = encodeCanonicalEnvelopeAad(keyContext);
    const oldDek = new Uint8Array(32).fill(4);
    const original = await oldProvider.wrapKey({
      plaintextDek: oldDek,
      context: keyContext,
      canonicalAad: aad,
    });
    const provider = createProvider(
      'v2',
      new Uint8Array(32).fill(2),
      { v1: new Uint8Array(32).fill(1) },
    );
    const rewrapped = await provider.rewrapKey({
      wrappedKey: original,
      context: keyContext,
      canonicalAad: aad,
    });
    expect(rewrapped.kekVersion).toBe('v2');
    const recovered = await provider.unwrapKey({
      wrappedKey: original,
      context: keyContext,
      canonicalAad: aad,
    });
    expect(new Uint8Array(recovered)).toEqual(new Uint8Array(32).fill(4));
    recovered.fill(0);
  });
});
