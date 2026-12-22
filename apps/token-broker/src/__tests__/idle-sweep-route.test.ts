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
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
  type CredentialStore,
  type KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import type { OAuthConsentFlowStore } from '@ai-crew-suite/storage-postgres';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { sweepIdleCredentials } from '../credential-idle-sweep.js';
import { SingleFlightGuard } from '../single-flight.js';

const tenantRef = createTenantRef('tenant-a');

describe('idle credential sweep', () => {
  it('uses the dedicated last-use cutoff and returns one bounded aggregate', async () => {
    let cutoff = '';
    let purges = 0;
    let lists = 0;
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => ({ status: 'conflict' }),
      listPrincipalConnections: async () => [],
      listIdleConnectionCandidates: async input => {
        cutoff = input.lastUsedBeforeUtc;
        lists += 1;
        return lists === 1 ? [{
          connectionId: 'connection-1',
          tenantRef,
          principal: { kind: 'user', entityRef: 'user:default/alice' },
          providerInstanceId: 'provider-1',
          generation: 1,
          lastUsedAtUtc: '2025-01-01T00:00:00.000Z',
        }] : [];
      },
      purgeIdleConnectionAfterRevocation: async () => {
        purges += 1;
        return 'ok';
      },
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const consentStore: OAuthConsentFlowStore = {
      create: async () => undefined,
      getByConsentId: async () => undefined,
      claimByConsentId: async () => 'not_found',
      completeByConsentId: async () => 'flow_mismatch',
      failByConsentId: async () => 'not_found',
      get: async () => undefined,
      claim: async () => 'not_found',
      complete: async () => 'flow_mismatch',
      fail: async () => 'not_found',
      pruneExpiredConsents: async () => [{ tenantId: tenantRef, consentId: 'c-1' }],
      hasExpiredConsents: async () => false,
    };
    const kms: KeyProtectionProvider = {
      providerId: 'unused',
      wrapKey: async () => { throw new Error('unused'); },
      unwrapKey: async () => { throw new Error('unused'); },
      rewrapKey: async () => { throw new Error('unused'); },
      getKeyHealth: async () => { throw new Error('unused'); },
    };
    const result = await sweepIdleCredentials({
      tenantRef,
      requestedBatchSize: 1,
    }, {
      store,
      consentStore,
      keyProtectionProvider: kms,
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 6),
        keyVersion: 'test-v1',
      },
      clock: { now: () => new Date('2026-04-01T00:00:00.000Z') },
      singleFlight: new SingleFlightGuard(),
      configuredBatchSize: 1,
      maximumIdleAgeDays: 90,
    }, new AbortController().signal);
    expect(cutoff).toBe('2026-01-01T00:00:00.000Z');
    expect(result).toEqual({
      sweptConnectionsCount: 1,
      prunedConsentsCount: 1,
      hasMore: false,
    });
    expect(purges).toBe(1);
  });

  it('shares one manual and scheduled overlap guard', async () => {
    const guard = new SingleFlightGuard();
    const release = guard.tryAcquire(`credential-sweep:${tenantRef}`);
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => ({ status: 'conflict' }),
      listPrincipalConnections: async () => [],
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const consentStore = {
      create: async () => undefined,
      getByConsentId: async () => undefined,
      claimByConsentId: async () => 'not_found',
      completeByConsentId: async () => 'flow_mismatch',
      failByConsentId: async () => 'not_found',
      get: async () => undefined,
      claim: async () => 'not_found',
      complete: async () => 'flow_mismatch',
      fail: async () => 'not_found',
    } satisfies OAuthConsentFlowStore;
    await expect(sweepIdleCredentials({ tenantRef }, {
      store,
      consentStore,
      keyProtectionProvider: {
        providerId: 'unused',
        wrapKey: async () => { throw new Error('unused'); },
        unwrapKey: async () => { throw new Error('unused'); },
        rewrapKey: async () => { throw new Error('unused'); },
        getKeyHealth: async () => { throw new Error('unused'); },
      },
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 6),
        keyVersion: 'test-v1',
      },
      clock: { now: () => new Date() },
      singleFlight: guard,
      configuredBatchSize: 1,
      maximumIdleAgeDays: 90,
    }, new AbortController().signal)).rejects.toMatchObject({ status: 409 });
    release?.();
  });
});
