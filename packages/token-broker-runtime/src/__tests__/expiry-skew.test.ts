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

describe('deterministic expiry skew', () => {
  it.each([-1, 1.5, 301])('rejects invalid configured skew %s', skew => {
    const fixture = intentFixture();
    expect(() => createBrokerRuntime({
      runStore: new TestRunStore(fixture.record),
      credentialStore: new TestCredentialStore(),
      keyProtectionProvider: {
        providerId: 'key',
        wrapKey: async () => {
          throw new Error('unused');
        },
        unwrapKey: async () => {
          throw new Error('unused');
        },
        rewrapKey: async () => {
          throw new Error('unused');
        },
        getKeyHealth: async () => {
          throw new Error('unused');
        },
      },
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      custodyMode: 'kms-envelope-custody',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
      expirySkewSeconds: skew,
    })).toThrow('TOKEN_BROKER_EXPIRY_SKEW_INVALID');
  });

  it('uses the default 30 second skew outside and inside the refresh window', async () => {
    const outside = await acquisitionAt(
      '2026-01-01T00:09:29.000Z',
      '2026-01-01T00:10:00.000Z',
    );
    expect(outside.provider.refreshCalls).toBe(0);
    const inside = await acquisitionAt(
      '2026-01-01T00:09:31.000Z',
      '2026-01-01T00:10:00.000Z',
    );
    expect(inside.provider.refreshCalls).toBe(1);
  });

  it('bounds one-second grant skew to 500 milliseconds', async () => {
    const before = await acquisitionAt(
      '2026-01-01T00:00:00.400Z',
      '2026-01-01T00:00:01.000Z',
    );
    expect(before.provider.refreshCalls).toBe(0);
    const inside = await acquisitionAt(
      '2026-01-01T00:00:00.500Z',
      '2026-01-01T00:00:01.000Z',
    );
    expect(inside.provider.refreshCalls).toBe(1);
  });

  it('is deterministic at the same injected instant', async () => {
    const first = await acquisitionAt(
      '2026-01-01T00:09:00.000Z',
      '2026-01-01T00:10:00.000Z',
    );
    const second = await acquisitionAt(
      '2026-01-01T00:09:00.000Z',
      '2026-01-01T00:10:00.000Z',
    );
    expect(first.provider.refreshCalls).toBe(second.provider.refreshCalls);
  });
});

async function acquisitionAt(now: string, expiresAt: string) {
  const fixture = intentFixture();
  const encrypted = await encryptedGrantFixture({
    now: '2026-01-01T00:00:00.000Z',
    expiresAt,
    refreshToken: 'refresh-token',
  });
  const store = new TestCredentialStore(
    encrypted.metadata,
    encrypted.secret,
  );
  const provider = new TestProvider();
  provider.refreshResult = {
    status: 'rotated',
    grant: {
      accessToken: 'rotated-access',
      refreshToken: 'rotated-refresh',
      tokenType: 'Bearer',
      providerAccountId: 'account-1',
      issuedAt: new Date(now),
      expiresAt: new Date('2026-01-01T00:20:00.000Z'),
      grantedScopes: ['read'],
    },
  };
  const runtime = createBrokerRuntime({
    runStore: new TestRunStore(fixture.record),
    credentialStore: store,
    keyProtectionProvider: encrypted.keyProvider,
    providers: new InMemoryBrokerCredentialProviderRegistry([provider]),
    providerInstances: new ProviderInstanceRegistry([oauthConfig()]),
    custodyMode: 'kms-envelope-custody',
    auditLogSink: new TestAuditSink(),
    clock: fixedClock(now),
  });
  await runtime.engine.acquire(
    fixture.intent,
    new AbortController().signal,
  );
  return { provider };
}
