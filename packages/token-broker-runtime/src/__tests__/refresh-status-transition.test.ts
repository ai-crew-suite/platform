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
import type {
  ProviderGrantRefreshResult,
} from '../contracts/provider.js';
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

const cases: readonly {
  readonly label: string;
  readonly result: ProviderGrantRefreshResult;
  readonly persisted: string;
  readonly reason: string;
}[] = [
  {
    label: 'invalid grant and 401',
    result: {
      status: 'access_lost',
      cause: 'refresh_rejected',
    },
    persisted: 'reconnect_required',
    reason: 'refresh_rejected',
  },
  {
    label: '403 and missing scope',
    result: {
      status: 'insufficient_permission',
      missingScopes: ['write'],
    },
    persisted: 'insufficient_permission',
    reason: 'scopes_downgraded',
  },
  {
    label: 'grant revoked',
    result: { status: 'access_lost', cause: 'grant_revoked' },
    persisted: 'revoked',
    reason: 'grant_revoked',
  },
  {
    label: 'consent expired',
    result: { status: 'access_lost', cause: 'consent_expired' },
    persisted: 'reconnect_required',
    reason: 'consent_expired',
  },
  {
    label: 'provider account mismatch',
    result: {
      status: 'access_lost',
      cause: 'provider_account_mismatch',
    },
    persisted: 'reconnect_required',
    reason: 'provider_account_mismatch',
  },
  {
    label: 'expired without refresh',
    result: { status: 'access_lost', cause: 'expired_no_refresh' },
    persisted: 'expired',
    reason: 'expired_no_refresh',
  },
  {
    label: 'scope downgrade',
    result: { status: 'access_lost', cause: 'scopes_downgraded' },
    persisted: 'insufficient_permission',
    reason: 'scopes_downgraded',
  },
];

describe('refresh failure transitions', () => {
  it.each(cases)('$label persists and audits before returning', async row => {
    const fixture = intentFixture();
    const encrypted = await encryptedGrantFixture({
      now: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:00:01.000Z',
      refreshToken: row.reason === 'expired_no_refresh'
        ? undefined
        : 'refresh-canary',
    });
    const originalSecret = encrypted.secret;
    const store = new TestCredentialStore(
      encrypted.metadata,
      encrypted.secret,
    );
    const provider = new TestProvider();
    provider.refreshResult = row.result;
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
    const result = await runtime.engine.acquire(
      fixture.intent,
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'access_lost',
      reason: row.reason,
      connectionId: 'connection-1',
    });
    expect(store.metadata?.status).toBe(row.persisted);
    expect(store.secret).toBe(originalSecret);
    expect(store.events).toContain(`status:${row.persisted}`);
    expect(audit.entries.at(-1)?.eventType).toBe(
      'TOKEN_BROKER_DIAGNOSTIC',
    );
    expect(JSON.stringify(result)).not.toContain('refresh-canary');
    expect(JSON.stringify(audit.entries)).not.toContain('refresh-canary');
  });
});
