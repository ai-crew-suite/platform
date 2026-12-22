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
  type PendingRevocationRetryRecord,
} from '@ai-crew-suite/token-broker-runtime';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { createPendingRevocationWorker } from '../pending-revocation-worker.js';

const tenantRef = createTenantRef('tenant-a');

function pending(): PendingRevocationRetryRecord {
  return {
    tenantRef,
    connectionId: 'connection-1',
    providerInstanceId: 'provider-1',
    principalHash: 'a'.repeat(64),
    auditHmacKeyVersion: 'audit-v1',
    pendingReason: 'upstream_failed',
    retryCredential: {
      tenantRef,
      connectionId: 'connection-1',
      generation: 2,
      envelope: '{}',
    },
    attemptCount: 12,
    createdAtUtc: '2026-01-01T00:00:00.000Z',
    nextAttemptAtUtc: '2026-01-01T00:00:00.000Z',
  };
}

describe('pending revocation worker', () => {
  it('uses one bounded batch and retains attempts-exhausted rows failed', async () => {
    let requestedLimit = 0;
    let failedCode = '';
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
      listPendingRevocations: async input => {
        requestedLimit = input.limit;
        return [pending()];
      },
      claimPendingRevocation: async () => 'claimed',
      reschedulePendingRevocation: async () => 'updated',
      failPendingRevocation: async input => {
        failedCode = input.terminalFailureCode;
        return 'failed';
      },
      deletePendingRevocationAfterConfirmation: async () => 'deleted',
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const kms: KeyProtectionProvider = {
      providerId: 'unused',
      wrapKey: async () => { throw new Error('unused'); },
      unwrapKey: async () => { throw new Error('unused'); },
      rewrapKey: async () => { throw new Error('unused'); },
      getKeyHealth: async () => { throw new Error('unused'); },
    };
    const worker = createPendingRevocationWorker({
      batchSize: 7,
      baseBackoffMs: 1_000,
      maxBackoffMs: 300_000,
      maxAttempts: 12,
      maxAgeMs: 86_400_000,
      random: () => 0.5,
    }, {
      store,
      keyProtectionProvider: kms,
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditLogSink: {
        append: async entry => ({ durableRecordedAt: entry.occurredAt }),
      },
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 7),
        keyVersion: 'audit-v1',
      },
      clock: { now: () => new Date('2026-01-02T00:00:00.000Z') },
    });
    const result = await worker.runOnce(new AbortController().signal);
    expect(requestedLimit).toBe(7);
    expect(failedCode).toBe('attempts_exhausted');
    expect(result).toEqual({
      processedCount: 1,
      terminalCount: 0,
      rescheduledCount: 0,
      failedCount: 1,
    });
  });

  it('does not claim or mutate rows after abort', async () => {
    let claims = 0;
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
      listPendingRevocations: async () => [pending()],
      claimPendingRevocation: async () => {
        claims += 1;
        return 'claimed';
      },
      reschedulePendingRevocation: async () => 'updated',
      failPendingRevocation: async () => 'failed',
      deletePendingRevocationAfterConfirmation: async () => 'deleted',
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const controller = new AbortController();
    controller.abort();
    const worker = createPendingRevocationWorker({
      batchSize: 1,
      baseBackoffMs: 1_000,
      maxBackoffMs: 300_000,
      maxAttempts: 12,
      maxAgeMs: 86_400_000,
      random: () => 0.5,
    }, {
      store,
      keyProtectionProvider: {
        providerId: 'unused',
        wrapKey: async () => { throw new Error('unused'); },
        unwrapKey: async () => { throw new Error('unused'); },
        rewrapKey: async () => { throw new Error('unused'); },
        getKeyHealth: async () => { throw new Error('unused'); },
      },
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      auditLogSink: {
        append: async entry => ({ durableRecordedAt: entry.occurredAt }),
      },
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 7),
        keyVersion: 'audit-v1',
      },
      clock: { now: () => new Date('2026-01-01T00:00:00.000Z') },
    });
    await worker.runOnce(controller.signal);
    expect(claims).toBe(0);
  });
});
