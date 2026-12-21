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
import {
  parseAndValidateCredentialEnvelopeV1,
} from '../credential-envelope.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  validatePayloadIv,
} from '../credential-encryption.js';
import {
  TestKeyProtectionProvider,
  intentFixture,
} from './test-helpers.js';

function encryptionInput() {
  const fixture = intentFixture();
  return {
    payload: {
      accessToken: 'ACCESS-CANARY',
      refreshToken: 'REFRESH-CANARY',
      tokenType: 'Bearer',
      providerAccountId: 'ACCOUNT-CANARY',
      issuedAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: new Date('2026-01-01T00:01:00.000Z'),
      grantedScopes: ['read'],
    },
    tenantRef: fixture.intent.tenantRef,
    connectionId: 'connection-1',
    principal: fixture.intent.principal,
    providerInstanceId: 'provider-1',
    generation: 1,
  };
}

describe('credential encryption', () => {
  it('denies malformed envelopes before KMS unwrap dispatch', async () => {
    const provider = new TestKeyProtectionProvider();
    const record = await encryptCredentialPayload(encryptionInput(), provider);
    const envelope: Record<string, unknown> =
      JSON.parse(record.envelope);
    envelope['kekVersion'] = 'unknown-version';
    await expect(decryptCredentialPayload({
      ...record,
      envelope: JSON.stringify(envelope),
    }, {
      tenantRef: encryptionInput().tenantRef,
      connectionId: 'connection-1',
      principal: encryptionInput().principal,
      providerInstanceId: 'provider-1',
      generation: 1,
    }, provider)).rejects.toMatchObject({
      code: 'TOKEN_BROKER_CREDENTIAL_ENVELOPE_INVALID',
    });
    expect(provider.unwrapCount).toBe(0);
  });

  it('uses distinct 32-byte DEKs and 12-byte IVs for consecutive records', async () => {
    const provider = new TestKeyProtectionProvider();
    const first = await encryptCredentialPayload(encryptionInput(), provider);
    const firstDek = Buffer.from(provider.dekFingerprints[0] ?? []);
    const firstIv = parseAndValidateCredentialEnvelopeV1(first.envelope, {
      activeProviderId: provider.providerId,
      allowedKekIds: new Set(['test-kek']),
      knownKekVersions: new Map([['test-kek', new Set(['v1'])]]),
      approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
    }).payloadIv;
    const second = await encryptCredentialPayload(encryptionInput(), provider);
    const secondDek = Buffer.from(provider.dekFingerprints[1] ?? []);
    const secondIv = parseAndValidateCredentialEnvelopeV1(second.envelope, {
      activeProviderId: provider.providerId,
      allowedKekIds: new Set(['test-kek']),
      knownKekVersions: new Map([['test-kek', new Set(['v1'])]]),
      approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
    }).payloadIv;
    expect(firstDek.byteLength).toBe(32);
    expect(secondDek.byteLength).toBe(32);
    expect(firstDek).not.toEqual(secondDek);
    expect(provider.lastDek?.every(byte => byte === 0)).toBe(true);
    expect(firstIv.byteLength).toBe(12);
    expect(secondIv.byteLength).toBe(12);
    expect(firstIv).not.toBe(secondIv);
  });

  it('zeroes the generated DEK if wrapping fails', async () => {
    const provider = new TestKeyProtectionProvider();
    provider.invalidDekLength = 31;
    await expect(
      encryptCredentialPayload(encryptionInput(), provider),
    ).rejects.toThrow('wrap-canary');
    expect(provider.lastDek?.every(byte => byte === 0)).toBe(true);
  });

  it.each([11, 13])('rejects a %s byte IV at the helper boundary', length => {
    expect(() => validatePayloadIv(new Uint8Array(length))).toThrow(
      'payload IV must contain exactly 12 bytes',
    );
  });

  it('does not serialize token, refresh token, DEK, or IV canaries', async () => {
    const provider = new TestKeyProtectionProvider();
    const record = await encryptCredentialPayload(encryptionInput(), provider);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('ACCESS-CANARY');
    expect(serialized).not.toContain('REFRESH-CANARY');
    expect(serialized).not.toContain('ACCOUNT-CANARY');
  });
});
