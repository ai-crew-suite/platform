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
  createTenantRef,
  type PrincipalRef,
} from '@ai-crew-suite/workflow-core';
import { createBrokerRuntime } from '../composition.js';
import { InMemoryBrokerCredentialProviderRegistry } from '../contracts/provider.js';
import { ProviderInstanceRegistry } from '../provider-instance/registry.js';
import {
  TestAuditSink,
  TestCredentialStore,
  TestProvider,
  TestRunStore,
  encryptedGrantFixture,
  fixedClock,
  intentFixture,
  oauthConfig,
} from './test-helpers.js';

const otherPrincipal: PrincipalRef = {
  kind: 'user',
  entityRef: 'user:other',
};

describe('TokenBrokerEngine', () => {
  it('grants a bound lease and keeps its serialized projection redacted', async () => {
    const harness = await userHarness();
    const lease = await harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    );
    expect(lease.status).toBe('granted');
    if (lease.status === 'granted') {
      expect(JSON.stringify(lease.credential)).not.toContain('stored-access');
      expect(lease.credential.toString()).toBe('[REDACTED SecretEnvelope]');
    }
    expect(harness.provider.serviceCalls).toBe(0);
  });

  it.each([
    { name: 'run', change: { runId: 'run-other' } },
    {
      name: 'tenant',
      change: { tenantRef: createTenantRef('tenant-other') },
    },
    {
      name: 'principal',
      change: { principal: otherPrincipal },
    },
    {
      name: 'connection',
      change: { connectionId: 'connection-other' },
    },
    {
      name: 'provider instance',
      change: {
        destination: {
          providerInstanceId: 'provider-other',
          origin: 'https://api.test',
        },
      },
    },
    {
      name: 'origin',
      change: {
        destination: {
          providerInstanceId: 'provider-1',
          origin: 'https://other.test',
        },
      },
    },
    { name: 'permission', change: { requiredPermissions: ['write'] } },
  ])('denies a mismatched $name before a provider dispatch', async ({ change }) => {
    const harness = await userHarness();
    const lease = await harness.runtime.engine.acquire(
      { ...harness.intent, ...change },
      new AbortController().signal,
    );
    expect(lease.status).toBe('denied');
    expect(harness.provider.refreshCalls).toBe(0);
    expect(harness.provider.serviceCalls).toBe(0);
  });

  it('never falls back between user and service standing', async () => {
    const harness = await userHarness();
    const lease = await harness.runtime.engine.acquire({
      ...harness.intent,
      providerAccountId: 'different-account',
    }, new AbortController().signal);
    expect(lease).toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
    expect(harness.provider.serviceCalls).toBe(0);
  });

  it('maps pre-crypto envelope rejection to one secret-free denial', async () => {
    const harness = await userHarness();
    const malformed: Record<string, unknown> =
      JSON.parse(harness.store.secret?.envelope ?? '{}');
    malformed['kekVersion'] = 'unknown-version';
    harness.store.secret = harness.store.secret === undefined
      ? undefined
      : {
          ...harness.store.secret,
          envelope: JSON.stringify(malformed),
        };
    await expect(harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    )).resolves.toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
    expect(harness.keyProvider.unwrapCount).toBe(0);
    expect(harness.audit.entries.at(-1)?.payload).toMatchObject({
      diagnostic: 'envelope_kek_invalid',
    });
    expect(JSON.stringify(harness.audit.entries)).not.toContain(
      'unknown-version',
    );
  });

  it('persists and audits revocation before returning', async () => {
    const harness = await userHarness();
    await harness.runtime.engine.revokeConnection({
      tenantRef: harness.intent.tenantRef,
      connectionId: 'connection-1',
      reason: 'security_revoked',
    });
    expect(harness.store.events).toContain('status:revoked');
    expect(harness.audit.entries[0]?.eventType).toBe('TOKEN_GRANT_REVOKED');
  });

  it('passes the caller signal directly to provider-managed refresh', async () => {
    const harness = await userHarness(true);
    harness.provider.managesUpstreamOperations = true;
    const caller = new AbortController();
    await harness.runtime.engine.acquire(harness.intent, caller.signal);
    expect(harness.provider.refreshCalls).toBe(1);
    expect(harness.provider.lastRefreshSignal).toBe(caller.signal);
  });
});

async function userHarness(expired = false) {
  const fixture = intentFixture();
  const encrypted = await encryptedGrantFixture({
    now: '2026-01-01T00:00:00.000Z',
    expiresAt: expired
      ? '2025-12-31T23:59:00.000Z'
      : '2026-01-01T00:10:00.000Z',
    refreshToken: expired ? 'refresh-token' : undefined,
  });
  const store = new TestCredentialStore(
    encrypted.metadata,
    encrypted.secret,
  );
  const provider = new TestProvider();
  const audit = new TestAuditSink();
  const runtime = createBrokerRuntime({
    runStore: new TestRunStore(fixture.record),
    credentialStore: store,
    keyProtectionProvider: encrypted.keyProvider,
    providers: new InMemoryBrokerCredentialProviderRegistry([provider]),
    providerInstances: new ProviderInstanceRegistry([oauthConfig()]),
    custodyMode: 'kms-envelope-custody',
    auditLogSink: audit,
    clock: fixedClock(),
  });
  return {
    runtime,
    intent: fixture.intent,
    store,
    provider,
    audit,
    keyProvider: encrypted.keyProvider,
  };
}
