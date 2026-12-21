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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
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

describe('connection non-enumeration', () => {
  it.each([
    'missing ID',
    'cross-tenant',
    'cross-principal',
    'mismatched standing',
    'secret record missing',
    'DEK unwrap failure',
    'KEK unwrap failure',
  ])('returns one result for %s and never dispatches the provider', async scenario => {
    const fixture = intentFixture();
    const encrypted = await encryptedGrantFixture({
      now: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T00:10:00.000Z',
      refreshToken: 'refresh-token',
    });
    const store = new TestCredentialStore(
      encrypted.metadata,
      encrypted.secret,
    );
    let record = fixture.record;
    let intent = fixture.intent;
    if (scenario === 'missing ID') {
      store.metadata = undefined;
    }
    if (scenario === 'cross-tenant') {
      const tenantRef = createTenantRef('tenant-b');
      intent = { ...intent, tenantRef };
      record = {
        ...record,
        applicationOwned: {
          ...record.applicationOwned,
          tenantRef,
          runIdentity: {
            ...record.applicationOwned.runIdentity,
            tenantRef,
          },
        },
      };
    }
    if (scenario === 'cross-principal' && store.metadata) {
      store.metadata = {
        ...store.metadata,
        principal: {
          kind: 'user',
          entityRef: 'user:other',
        },
      };
    }
    if (scenario === 'mismatched standing') {
      intent = { ...intent, requiredPermissions: ['write'] };
    }
    if (scenario === 'secret record missing') {
      store.secret = undefined;
    }
    if (
      scenario === 'DEK unwrap failure' ||
      scenario === 'KEK unwrap failure'
    ) {
      encrypted.keyProvider.failUnwrap = true;
    }
    const provider = new TestProvider();
    const audit = new TestAuditSink();
    const runtime = createBrokerRuntime({
      runStore: new TestRunStore(record),
      credentialStore: store,
      keyProtectionProvider: encrypted.keyProvider,
      providers: new InMemoryBrokerCredentialProviderRegistry([provider]),
      providerInstances: new ProviderInstanceRegistry([oauthConfig()]),
      custodyMode: 'kms-envelope-custody',
      auditLogSink: audit,
      clock: fixedClock(),
    });
    const result = await runtime.engine.acquire(
      intent,
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
    expect(provider.refreshCalls).toBe(0);
    expect(provider.serviceCalls).toBe(0);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]?.payload).not.toHaveProperty('error');
    expect(JSON.stringify(audit.entries)).not.toContain('refresh-token');
  });
});
