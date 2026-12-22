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
  registerKeyProtectionPolicy,
  type CredentialStore,
  type KeyProtectionProvider,
  type RewrapCandidate,
} from '@ai-crew-suite/token-broker-runtime';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { rewrapDeprecatedCredentials } from '../credential-rewrap.js';
import { SingleFlightGuard } from '../single-flight.js';

const tenantRef = createTenantRef('tenant-a');

function candidate(): RewrapCandidate {
  return {
    tenantRef,
    connectionId: 'connection-1',
    encryptedCredential: {
      tenantRef,
      connectionId: 'connection-1',
      generation: 1,
      envelope: JSON.stringify({
        envelopeVersion: 1,
        kekProvider: 'test-kms',
        kekId: 'kek-1',
        kekVersion: 'v1',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: Buffer.alloc(32, 1).toString('base64url'),
        payloadAlgorithm: 'AES-256-GCM',
        payloadIv: Buffer.alloc(12, 2).toString('base64url'),
        payloadAuthTag: Buffer.alloc(16, 3).toString('base64url'),
        payloadCiphertext: Buffer.alloc(8, 4).toString('base64url'),
      }),
    },
    kekId: 'kek-1',
    kekVersion: 'v1',
    connectionGeneration: 1,
  };
}

function keyProvider(): KeyProtectionProvider & {
  readonly calls: string[];
} {
  const calls: string[] = [];
  const provider: KeyProtectionProvider & { readonly calls: string[] } = {
    providerId: 'test-kms',
    calls,
    wrapKey: async () => {
      throw new Error('unused');
    },
    unwrapKey: async () => {
      throw new Error('unused');
    },
    rewrapKey: async input => {
      calls.push(input.wrappedKey.kekId);
      return {
        kekProvider: 'test-kms',
        kekId: 'kek-2',
        kekVersion: 'v2',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: Buffer.alloc(32, 8).toString('base64url'),
      };
    },
    getKeyHealth: async () => ({
      kekId: 'kek-2',
      kekVersion: 'v2',
      enabled: true,
    }),
  };
  registerKeyProtectionPolicy(provider, {
    activeProviderId: 'test-kms',
    allowedKekIds: new Set(['kek-1', 'kek-2']),
    knownKekVersions: new Map([
      ['kek-1', new Set(['v1'])],
      ['kek-2', new Set(['v2'])],
    ]),
    approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
  });
  return provider;
}

describe('credential rewrap operation', () => {
  it('counts only CAS commits and computes persisted retention evidence', async () => {
    const old = candidate();
    let selections = 0;
    let casCalls = 0;
    const kms = keyProvider();
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => ({
        connectionId: 'connection-1',
        tenantRef,
        principal: { kind: 'user', entityRef: 'user:default/alice' },
        providerAccountId: 'account-1',
        providerInstanceId: 'provider-1',
        status: 'connected',
        generation: 1,
        grantedPermissions: ['repo'],
      }),
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => ({
        status: 'committed',
        connectionId: 'service-1',
        generation: 1,
      }),
      listPrincipalConnections: async () => [],
      listDeprecatedCredentialCandidates: async () => {
        selections += 1;
        return selections === 1 ? [old] : [];
      },
      compareAndSwapRewrappedSecret: async () => {
        casCalls += 1;
        return 'conflict';
      },
      getKekReferenceEvidence: async () => ({
        liveReferenceCount: 0,
        lastReferenceOrRewrapAtUtc: '2026-01-01T00:00:00.000Z',
      }),
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const result = await rewrapDeprecatedCredentials({
      tenantRef,
      activeKekId: 'kek-2',
      activeKekVersion: 'v2',
      requestedBatchSize: 1_000,
    }, {
      store,
      keyProtectionProvider: kms,
      singleFlight: new SingleFlightGuard(),
      configuredBatchSize: 10,
      pitrRetentionDays: 30,
      clock: { now: () => new Date() },
    }, new AbortController().signal);
    expect(result).toEqual({
      rewrappedCount: 0,
      remainingDeprecatedReferences: 0,
      hasMore: false,
      safeToDeleteAfterUtc: '2026-01-31T00:00:00.000Z',
    });
    expect(kms.calls).toEqual(['kek-1']);
    expect(casCalls).toBe(1);
  });

  it('rejects overlapping rewrap and releases the guard afterward', async () => {
    const guard = new SingleFlightGuard();
    const release = guard.tryAcquire(`credential-rewrap:${tenantRef}`);
    expect(release).toBeDefined();
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => ({
        status: 'conflict',
      }),
      listPrincipalConnections: async () => [],
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    await expect(rewrapDeprecatedCredentials({
      tenantRef,
      activeKekId: 'kek-2',
      activeKekVersion: 'v2',
    }, {
      store,
      keyProtectionProvider: keyProvider(),
      singleFlight: guard,
      configuredBatchSize: 10,
      pitrRetentionDays: 30,
      clock: { now: () => new Date() },
    }, new AbortController().signal)).rejects.toMatchObject({
      status: 409,
      body: { code: 'ADMIN_OPERATION_IN_PROGRESS' },
    });
    release?.();
    expect(guard.tryAcquire(`credential-rewrap:${tenantRef}`)).toBeDefined();
  });
});
