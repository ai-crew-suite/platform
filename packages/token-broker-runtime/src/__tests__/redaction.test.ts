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
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createBrokerRuntime } from '../composition.js';
import { InMemoryBrokerCredentialProviderRegistry } from '../contracts/provider.js';
import type {
  ProviderGrantRefreshResult,
  RefreshCredentialRequest,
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

const canaries = [
  'ACCESS-CANARY',
  'REFRESH-CANARY',
  'CLIENT-SECRET-CANARY',
  'AUTH-CODE-CANARY',
  'VERIFIER-CANARY',
  'RAW-PROVIDER-CANARY',
  'ACCOUNT-PII-CANARY',
  'DEK-CANARY',
  'WRAPPED-DEK-CANARY',
  'KEK-CANARY',
];

class CanaryProvider extends TestProvider {
  public override async refreshCredential(
    _input: RefreshCredentialRequest,
  ): Promise<ProviderGrantRefreshResult> {
    throw new Error(canaries.join(':'));
  }
}

describe('broker redaction', () => {
  it('keeps provider failure output and audit free of canary values', async () => {
    const harness = await redactionHarness(new CanaryProvider());
    const result = await harness.runtime.engine.acquire(
      harness.intent,
      new AbortController().signal,
    );
    assertClean(JSON.stringify(result));
    assertClean(JSON.stringify(harness.audit.entries));
    expect(result).toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  });

  it('sanitizes thrown audit failures across common serialization paths', async () => {
    const provider = new TestProvider();
    provider.refreshResult = { status: 'transient_failure' };
    const harness = await redactionHarness(provider);
    harness.audit.fail = true;
    let failure: unknown;
    try {
      await harness.runtime.engine.acquire(
        harness.intent,
        new AbortController().signal,
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    assertClean(String(failure));
    assertClean(JSON.stringify(failure));
    assertClean(inspect(failure));
  });
});

function assertClean(value: string): void {
  for (const canary of canaries) {
    expect(value).not.toContain(canary);
  }
}

async function redactionHarness(provider: TestProvider) {
  const fixture = intentFixture();
  const encrypted = await encryptedGrantFixture({
    now: '2026-01-01T00:00:00.000Z',
    expiresAt: '2026-01-01T00:00:01.000Z',
    refreshToken: canaries[1],
  });
  const store = new TestCredentialStore(
    encrypted.metadata,
    encrypted.secret,
  );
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
  return { runtime, intent: fixture.intent, audit };
}
