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
import type {
  AuditLogSink,
  CustodyMode,
  RunStore,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type { BrokerClock } from './contracts/clock.js';
import type { KeyProtectionProvider } from './contracts/key-protection.js';
import type { BrokerCredentialProviderRegistry } from './contracts/provider.js';
import type { CredentialStore } from './contracts/storage.js';
import { SanitizedBrokerError } from './failures.js';
import type { ProviderInstanceRegistry } from './provider-instance/registry.js';
import {
  TokenBrokerEngine,
  type BrokerRunBindingStore,
} from './token-broker-engine.js';

/** Framework-neutral dependency graph used to construct the broker runtime. */
export interface BrokerRuntimeOptions {
  readonly runStore: RunStore & Partial<BrokerRunBindingStore>;
  readonly credentialStore: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly custodyMode: CustodyMode;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
  readonly expirySkewSeconds?: number;
  readonly refreshLeaseMs?: number;
}

/** Composed framework-neutral runtime returned to server composition roots. */
export interface BrokerRuntime {
  readonly engine: TokenBrokerEngine;
  readonly tokenBroker: TokenBroker;
}

/** Constructs the broker engine without Express, PostgreSQL, or process state. */
export function createBrokerRuntime(options: BrokerRuntimeOptions): BrokerRuntime {
  if (
    !options ||
    !options.runStore ||
    !options.credentialStore ||
    !options.keyProtectionProvider ||
    !options.providers ||
    !options.providerInstances ||
    !options.auditLogSink ||
    !options.clock
  ) {
    throw new SanitizedBrokerError('TOKEN_BROKER_RUNTIME_CONFIGURATION_INVALID');
  }
  options.providerInstances.validateProviderTypes(options.providers);
  const engine = new TokenBrokerEngine(options);
  return Object.freeze({ engine, tokenBroker: engine });
}
