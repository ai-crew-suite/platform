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
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createBrokerRuntime } from '../composition.js';
import type { BrokerRuntimeOptions } from '../composition.js';
import { ProviderInstanceRegistry } from '../provider-instance/registry.js';
import { InMemoryBrokerCredentialProviderRegistry } from '../contracts/provider.js';
import {
  TestAuditSink,
  TestCredentialStore,
  TestKeyProtectionProvider,
  TestRunStore,
  fixedClock,
  intentFixture,
  oauthConfig,
} from './test-helpers.js';

describe('createBrokerRuntime', () => {
  it('returns one engine for both runtime access points and uses exact ports', () => {
    const fixture = intentFixture();
    const options: BrokerRuntimeOptions = {
      runStore: new TestRunStore(fixture.record),
      credentialStore: new TestCredentialStore(),
      keyProtectionProvider: new TestKeyProtectionProvider(),
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      custodyMode: 'kms-envelope-custody',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    };
    const runtime = createBrokerRuntime(options);
    expect(runtime.engine).toBe(runtime.tokenBroker);
    expect(options.clock.now().toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('rejects a missing required port synchronously with a safe configuration code', () => {
    const fixture = intentFixture();
    const options: BrokerRuntimeOptions = {
      runStore: new TestRunStore(fixture.record),
      credentialStore: new TestCredentialStore(),
      keyProtectionProvider: new TestKeyProtectionProvider(),
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([]),
      custodyMode: 'kms-envelope-custody',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    };
    Reflect.deleteProperty(options, 'clock');
    expect(() => createBrokerRuntime(options)).toThrow(
      'TOKEN_BROKER_RUNTIME_CONFIGURATION_INVALID',
    );
  });

  it('rejects an unresolved provider type during startup', () => {
    const fixture = intentFixture();
    const options: BrokerRuntimeOptions = {
      runStore: new TestRunStore(fixture.record),
      credentialStore: new TestCredentialStore(),
      keyProtectionProvider: new TestKeyProtectionProvider(),
      providers: new InMemoryBrokerCredentialProviderRegistry([]),
      providerInstances: new ProviderInstanceRegistry([oauthConfig()]),
      custodyMode: 'kms-envelope-custody',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    };
    expect(() => createBrokerRuntime(options)).toThrow(
      'TOKEN_BROKER_PROVIDER_TYPE_UNAVAILABLE',
    );
  });

  it('keeps composition independent from frameworks and provider implementations', () => {
    const source = readFileSync(
      new URL('../composition.ts', import.meta.url),
      'utf8',
    );
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(withoutComments).not.toMatch(
      /from ['"](?:express|pg|@ai-crew-suite\/token-broker-(?:client|providers))/,
    );
  });
});
