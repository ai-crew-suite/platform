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
import { createTenantRef, createSecretEnvelope } from '@ai-crew-suite/workflow-core';
import type {
  AuditLogSink,
  CredentialIntent,
  CredentialStore,
  RunRecord,
  RunStore,
  SecretFreeAuditLogEntry,
} from '@ai-crew-suite/workflow-core';
import {
  DeterministicFakeCredentialExchangeAdapter,
  TokenBrokerEngine,
} from '../broker/index.js';

function credentialStore(): CredentialStore {
  return {
    getMetadata: async (tenantRef, connectionId) => ({
      connectionId,
      tenantRef,
      principal: { kind: 'user', entityRef: 'user:a' },
      providerInstanceId: 'synthetic-provider',
      providerAccountId: 'synthetic-account',
      status: 'connected',
      generation: 1,
      grantedPermissions: ['read'],
    }),
    readSecret: async () => undefined,
    compareAndSwapSecret: async () => 'ok',
    setStatus: async () => undefined,
    purge: async () => undefined,
  };
}

function runStore(record: RunRecord): RunStore & {
  findRun(tenantRef: ReturnType<typeof createTenantRef>, runId: string): Promise<RunRecord | undefined>;
} {
  return {
    findAdmission: async () => record,
    insertAdmission: async admission => ({ outcome: 'created', runId: admission.runId }),
    transitionDispatch: async () => true,
    reconcileProjection: async () => ({ outcome: 'updated' }),
    checkpoint: async () => ({
      tenantRef: record.applicationOwned.tenantRef,
      runId: record.applicationOwned.runId,
      seq: 1,
      name: 'test',
      recordedAt: new Date().toISOString(),
      schemaVersion: 1,
    }),
    findRun: async (tenantRef, runId) =>
      tenantRef === record.applicationOwned.tenantRef && runId === record.applicationOwned.runId
        ? record
        : undefined,
  };
}

describe('B2 TokenBroker', () => {
  it('grants only a bound synthetic intent and redacts SecretEnvelope JSON', async () => {
    const tenantRef = createTenantRef('tenant-a');
    const record: RunRecord = {
      applicationOwned: {
        tenantRef,
        runId: 'run-a',
        principalRef: 'user:a',
        admissionIdempotencyKey: 'idem-a',
        requestPayloadDigest: 'digest',
        runIdentity: {
          identityVersion: 1,
          tenantRef,
          initiator: { kind: 'user', entityRef: 'user:a' },
          connectionBindings: [{
            connectionId: 'synthetic-read-connection',
            providerInstanceId: 'synthetic-provider',
            standing: 'user',
          }],
        },
        approvalState: {},
        policySnapshot: {},
        pinnedManifestRef: 'walking-skeleton',
      },
      temporalProjection: {
        status: 'accepted_locally',
        lastEventSeq: 0,
      },
    };
    const engine = new TokenBrokerEngine({
      runStore: runStore(record),
      credentialStore: credentialStore(),
      exchangeAdapter: new DeterministicFakeCredentialExchangeAdapter(),
    });
    const intent: CredentialIntent = {
      runId: 'run-a',
      operationKey: 'operation-a',
      attempt: 1,
      tenantRef,
      principal: { kind: 'user', entityRef: 'user:a' },
      capabilityId: 'synthetic.read',
      standing: 'user',
      connectionId: 'synthetic-read-connection',
      destination: {
        providerInstanceId: 'synthetic-provider',
        origin: 'synthetic://read',
      },
      requiredPermissions: ['read'],
    };
    const granted = await engine.acquire(intent, new AbortController().signal);
    expect(granted.status).toBe('granted');
    if (granted.status === 'granted') {
      expect(JSON.stringify(granted.credential)).not.toContain('secret');
      expect(granted.credential.toString()).toBe('[REDACTED SecretEnvelope]');
    }

    const unbound = await engine.acquire({
      ...intent,
      connectionId: 'another-owned-connection',
    }, new AbortController().signal);
    expect(unbound).toEqual({ status: 'denied', reason: 'binding_mismatch' });

    const denied = await engine.acquire({
      ...intent,
      runId: 'other-run',
    }, new AbortController().signal);
    expect(denied.status).toBe('denied');
  });

  it('keeps a raw SecretEnvelope source non-serializable', () => {
    const envelope = createSecretEnvelope(
      'lease-a',
      'synthetic://read',
      new Date(Date.now() + 60_000),
      'raw-secret',
    );
    expect(JSON.stringify(envelope)).not.toContain('raw-secret');
  });

  it('maps security and routine admin revocations to distinct connection states', async () => {
    const statuses: string[] = [];
    const auditEntries: SecretFreeAuditLogEntry[] = [];
    const store: CredentialStore = {
      ...credentialStore(),
      setStatus: async (_tenantRef, _connectionId, status) => {
        statuses.push(status);
      },
    };
    const auditLogSink: AuditLogSink = {
      append: async entry => {
        auditEntries.push(entry);
        return { durableRecordedAt: entry.occurredAt };
      },
    };
    const tenantRef = createTenantRef('tenant-a');
    const record: RunRecord = {
      applicationOwned: {
        tenantRef,
        runId: 'run-a',
        principalRef: 'user:a',
        admissionIdempotencyKey: 'idem-a',
        requestPayloadDigest: 'digest',
        runIdentity: {
          identityVersion: 1,
          tenantRef,
          initiator: { kind: 'user', entityRef: 'user:a' },
          connectionBindings: [],
        },
        approvalState: {},
        policySnapshot: {},
        pinnedManifestRef: 'walking-skeleton',
      },
      temporalProjection: { status: 'running', lastEventSeq: 0 },
    };
    const engine = new TokenBrokerEngine({
      runStore: runStore(record),
      credentialStore: store,
      exchangeAdapter: new DeterministicFakeCredentialExchangeAdapter(),
      auditLogSink,
    });

    await engine.revokeConnection({
      tenantRef,
      connectionId: 'synthetic-read-connection',
      reason: 'security_revoked',
    });
    await engine.revokeConnection({
      tenantRef,
      connectionId: 'synthetic-read-connection',
      reason: 'admin_revoked',
    });

    expect(statuses).toEqual(['revoked', 'reconnect_required']);
    expect(auditEntries).toHaveLength(2);
    expect(auditEntries.every(entry => entry.eventType === 'TOKEN_GRANT_REVOKED')).toBe(true);
    expect(JSON.stringify(auditEntries)).not.toContain('raw-secret');
  });
});
