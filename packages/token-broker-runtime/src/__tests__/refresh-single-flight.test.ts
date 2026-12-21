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

describe('refresh single-flight custody', () => {
  it('permits one winner and one refresh for concurrent generation use', async () => {
    const harness = await refreshHarness();
    harness.store.singleFlight = true;
    const leases = await Promise.all([
      harness.runtime.engine.acquire(
        harness.intent,
        new AbortController().signal,
      ),
      harness.runtime.engine.acquire(
        harness.intent,
        new AbortController().signal,
      ),
    ]);
    expect(harness.provider.refreshCalls).toBe(1);
    expect(harness.store.events.filter(event => event === 'cas')).toHaveLength(1);
    expect(leases.some(lease => lease.status === 'granted')).toBe(true);
    expect(leases.some(lease =>
      lease.status === 'denied' &&
      lease.reason === 'connection_unavailable')).toBe(true);
  });

  it('does not release a held lease and performs no refresh or CAS', async () => {
    const harness = await refreshHarness();
    harness.store.leaseResult = 'held';
    const result = await harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
    expect(harness.provider.refreshCalls).toBe(0);
    expect(harness.store.events).not.toContain('cas');
    expect(harness.store.events).not.toContain('lease-release');
  });

  it('stops on stale generation and fence conflict before provider work', async () => {
    const stale = await refreshHarness();
    stale.store.fenceResult = 'conflict';
    await stale.runtime.engine.acquire(
      stale.intent,
      new AbortController().signal,
    );
    expect(stale.provider.refreshCalls).toBe(0);
    expect(stale.store.events).not.toContain('cas');

    const conflict = await refreshHarness();
    conflict.store.casResult = 'conflict';
    await conflict.runtime.engine.acquire(
      conflict.intent,
      new AbortController().signal,
    );
    expect(conflict.store.secret?.generation).toBe(1);
    expect(conflict.audit.entries.at(-1)?.eventType).toBe(
      'TOKEN_BROKER_DIAGNOSTIC',
    );
  });

  it('advances one generation and audits before returning the winner', async () => {
    const harness = await refreshHarness();
    const result = await harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    );
    expect(result.status).toBe('granted');
    expect(harness.store.secret?.generation).toBe(2);
    expect(harness.audit.eventLog.at(-1)).toBe('audit:TOKEN_GRANT_REFRESHED');
    expect(harness.store.events).toContain('lease-release');
  });

  it('releases the acquired lease after provider failure', async () => {
    const harness = await refreshHarness();
    harness.provider.refreshResult = { status: 'transient_failure' };
    await harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    );
    expect(harness.store.events.at(-1)).toBe('lease-release');
  });
});

async function refreshHarness() {
  const fixture = intentFixture();
  const encrypted = await encryptedGrantFixture({
    now: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-01T00:00:01.000Z',
    refreshToken: 'stored-refresh',
  });
  const store = new TestCredentialStore(
    encrypted.metadata,
    encrypted.secret,
  );
  const provider = new TestProvider();
  provider.refreshResult = {
    status: 'rotated',
    grant: {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      tokenType: 'Bearer',
      providerAccountId: 'account-1',
      issuedAt: new Date('2026-01-01T00:00:00.900Z'),
      expiresAt: new Date('2026-01-01T00:10:00.000Z'),
      grantedScopes: ['read'],
    },
  };
  const audit = new TestAuditSink();
  const runtime = createBrokerRuntime({
    runStore: new TestRunStore(fixture.record),
    credentialStore: store,
    keyProtectionProvider: encrypted.keyProvider,
    providers: new InMemoryBrokerCredentialProviderRegistry([provider]),
    providerInstances: new ProviderInstanceRegistry([oauthConfig()]),
    custodyMode: 'kms-envelope-custody',
    auditLogSink: audit,
    clock: fixedClock('2026-01-01T00:00:00.900Z'),
  });
  return {
    runtime,
    intent: fixture.intent,
    store,
    provider,
    audit,
  };
}
