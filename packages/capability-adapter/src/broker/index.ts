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
import {
  assertValidCredentialIntent,
  createSecretEnvelope,
  standingKind,
  type CredentialExchangeAdapter,
  type CredentialIntent,
  type CredentialLease,
  type CredentialStore,
  type RunStore,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type { RunBindingStore } from '../index.js';

/** Broker-side engine options. */
export interface TokenBrokerEngineOptions {
  readonly runStore: RunStore & Partial<RunBindingStore>;
  readonly credentialStore: CredentialStore;
  readonly exchangeAdapter: CredentialExchangeAdapter;
  readonly leaseMs?: number;
}

/** Provider-agnostic B2 broker engine with deterministic fake exchange support. */
export class TokenBrokerEngine implements TokenBroker {
  public constructor(private readonly options: TokenBrokerEngineOptions) {}

  /** Acquires a bound, short-lived credential after verifying tenant/run/connection. */
  public async acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease> {
    assertValidCredentialIntent(intent);
    if (this.options.runStore.findRun) {
      const record = await this.options.runStore.findRun(intent.tenantRef, intent.runId);
      if (!record ||
          record.applicationOwned.runId !== intent.runId ||
          record.applicationOwned.tenantRef !== intent.tenantRef) {
        return { status: 'denied', reason: 'binding_mismatch' };
      }
    }
    const metadata = intent.connectionId
      ? await this.options.credentialStore.getMetadata(intent.tenantRef, intent.connectionId)
      : undefined;
    if (standingKind(intent.standing) === 'user' && !metadata) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    if (metadata &&
        (metadata.tenantRef !== intent.tenantRef ||
         metadata.providerInstanceId !== intent.destination.providerInstanceId ||
         metadata.status !== 'connected')) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    const exchanged = await this.options.exchangeAdapter.exchange(intent, signal);
    if (exchanged.status !== 'granted') {
      return exchanged;
    }
    const expiresAt = exchanged.credential.expiresAt;
    return {
      status: 'granted',
      credential: createSecretEnvelope(
        exchanged.credential.referenceId,
        intent.destination.origin,
        expiresAt,
      ),
      expiresAt,
    };
  }
}

/** Deterministic fake exchange adapter for the Layer 1 walking skeleton. */
export class DeterministicFakeCredentialExchangeAdapter implements CredentialExchangeAdapter {
  public readonly providerId = 'synthetic';

  public constructor(private readonly approvedConnectionId = 'synthetic-read-connection') {}

  /** Grants a transient envelope only for the approved synthetic bound connection. */
  public async exchange(intent: CredentialIntent, _signal: AbortSignal): Promise<CredentialLease> {
    if (intent.connectionId !== this.approvedConnectionId ||
        intent.destination.providerInstanceId !== 'synthetic-provider') {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    if (!intent.destination.origin.startsWith('https://') &&
        !intent.destination.origin.startsWith('synthetic://')) {
      return { status: 'denied', reason: 'destination_not_bound' };
    }
    const expiresAt = new Date(Date.now() + 60_000);
    return {
      status: 'granted',
      credential: createSecretEnvelope(
        `lease-${intent.runId}-${intent.operationKey}-${intent.attempt}`,
        intent.destination.origin,
        expiresAt,
      ),
      expiresAt,
    };
  }
}
