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
import { createTenantRef, type PrincipalRef } from '@ai-crew-suite/workflow-core';
import { offboardPrincipal } from '../principal-offboarding.js';

const tenantRef = createTenantRef('tenant-a');
const principal: PrincipalRef = {
  kind: 'user',
  entityRef: 'user:default/alice',
};

const unusedKms: KeyProtectionProvider = {
  providerId: 'unused',
  wrapKey: async () => { throw new Error('unused'); },
  unwrapKey: async () => { throw new Error('unused'); },
  rewrapKey: async () => { throw new Error('unused'); },
  getKeyHealth: async () => { throw new Error('unused'); },
};

function consentStore(): OAuthConsentFlowStore {
  return {
    create: async () => undefined,
    getByConsentId: async () => undefined,
    claimByConsentId: async () => 'not_found',
    completeByConsentId: async () => 'flow_mismatch',
    failByConsentId: async () => 'not_found',
    get: async () => undefined,
    claim: async () => 'not_found',
    complete: async () => 'flow_mismatch',
    fail: async () => 'not_found',
    prunePrincipalConsents: async () => ({
      prunedCount: 0,
      hasMore: false,
    }),
  };
}

describe('principal offboarding', () => {
  it('returns completed only when no connection or consent remains', async () => {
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
    const result = await offboardPrincipal({
      tenantRef,
      principal,
      maximumConnections: 10,
    }, {
      store,
      consentStore: consentStore(),
      keyProtectionProvider: unusedKms,
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 4),
        keyVersion: 'test-v1',
      },
      clock: { now: () => new Date() },
    }, new AbortController().signal);
    expect(result.status).toBe('completed');
  });

  it('purges unavailable local custody into durable incomplete state', async () => {
    let purgeCalls = 0;
    let listings = 0;
    const store: CredentialStore = {
      upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
      getMetadata: async () => undefined,
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 1,
      }),
      commitServiceCredential: async () => ({ status: 'conflict' }),
      listPrincipalConnections: async () => {
        listings += 1;
        return listings === 1 ? [{
          connectionId: 'connection-1',
          tenantRef,
          principal,
          providerInstanceId: 'provider-1',
          generation: 2,
          lastUsedAtUtc: '2026-01-01T00:00:00.000Z',
        }] : [];
      },
      purgeOwnedConnectionAfterRevocation: async () => {
        purgeCalls += 1;
        return 'ok';
      },
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const result = await offboardPrincipal({
      tenantRef,
      principal,
      maximumConnections: 10,
    }, {
      store,
      consentStore: consentStore(),
      keyProtectionProvider: unusedKms,
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 5),
        keyVersion: 'test-v1',
      },
      clock: { now: () => new Date() },
    }, new AbortController().signal);
    expect(result).toEqual({
      status: 'offboarding_incomplete',
      unresolvedRevocationsCount: 1,
      remainingConnectionsCount: 0,
      hasMore: true,
    });
    expect(purgeCalls).toBe(1);
  });
});
