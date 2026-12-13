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
import { randomUUID } from 'node:crypto';
import {
  assertValidCredentialIntent,
  createSecretEnvelope,
  standingKind,
  createAuditLogEntry,
  type CredentialExchangeAdapter,
  type CredentialIntent,
  type CredentialLease,
  type CredentialStore,
  type RunStore,
  type TokenBroker,
  type PrincipalRef,
  type AuditLogSink,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { RunBindingStore } from '../index.js';

export * from './local-node-crypto-key-provider.js';
export * from './adapters.js';

/** Broker-side engine options. */
export interface TokenBrokerEngineOptions {
  readonly runStore: RunStore & Partial<RunBindingStore>;
  readonly credentialStore: CredentialStore;
  readonly exchangeAdapter: CredentialExchangeAdapter;
  readonly auditLogSink?: AuditLogSink;
  readonly leaseMs?: number;
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind &&
    (left.kind === 'user'
      ? right.kind === 'user' && left.entityRef === right.entityRef
      : right.kind === 'service' &&
        left.servicePrincipalId === right.servicePrincipalId);
}

function principalRef(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? `user:${principal.entityRef}`
    : `service:${principal.servicePrincipalId}`;
}

function matchesPrincipalRef(reference: string, principal: PrincipalRef): boolean {
  const identifier = principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
  return reference === identifier || reference === principalRef(principal);
}

/** Provider-agnostic B2 broker engine with deterministic fake exchange support. */
export class TokenBrokerEngine implements TokenBroker {
  public constructor(private readonly options: TokenBrokerEngineOptions) {}

  /** Applies a break-glass revocation and emits secret-free audit evidence. */
  public async revokeConnection(input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly reason: 'security_revoked' | 'admin_revoked';
  }): Promise<void> {
    const auditLogSink = this.options.auditLogSink;
    if (!auditLogSink) {
      throw new TypeError('TOKEN_BROKER_AUDIT_UNAVAILABLE');
    }
    const metadata = await this.options.credentialStore.getMetadata(
      input.tenantRef,
      input.connectionId,
    );
    if (!metadata) {
      throw new TypeError('CONNECTION_NOT_FOUND');
    }
    const status = input.reason === 'security_revoked' ? 'revoked' : 'reconnect_required';
    await this.options.credentialStore.setStatus(
      input.tenantRef,
      input.connectionId,
      status,
    );
    await auditLogSink.append(createAuditLogEntry({
      tenantRef: input.tenantRef,
      eventId: randomUUID(),
      eventType: 'TOKEN_GRANT_REVOKED',
      occurredAt: new Date().toISOString(),
      actor: {
        kind: 'service',
        servicePrincipalId: 'ai-crew-suite:token-broker',
      },
      payload: {
        connectionId: input.connectionId,
        providerInstanceId: metadata.providerInstanceId,
        reason: input.reason,
        status,
      },
    }));
  }

  /** Acquires a bound, short-lived credential after verifying tenant/run/connection. */
  public async acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease> {
    assertValidCredentialIntent(intent);
    const lookupRun = this.options.runStore.findRun
      ? (tenantRef: CredentialIntent['tenantRef'], runId: string) =>
          this.options.runStore.findRun!(tenantRef, runId)
      : this.options.runStore.getRun
        ? (tenantRef: CredentialIntent['tenantRef'], runId: string) =>
            this.options.runStore.getRun!(tenantRef, runId)
        : undefined;
    if (!lookupRun) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    const record = await lookupRun(intent.tenantRef, intent.runId);
    if (
      !record ||
      record.applicationOwned.runId !== intent.runId ||
      record.applicationOwned.tenantRef !== intent.tenantRef ||
      !matchesPrincipalRef(record.applicationOwned.principalRef, intent.principal) ||
      record.applicationOwned.runIdentity.tenantRef !== intent.tenantRef ||
      (!samePrincipal(record.applicationOwned.runIdentity.initiator, intent.principal) &&
        !samePrincipal(
          record.applicationOwned.runIdentity.attributedActor ??
            record.applicationOwned.runIdentity.initiator,
          intent.principal,
        ))
    ) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    if (intent.connectionId) {
      const binding = record.applicationOwned.runIdentity.connectionBindings.find(
        candidate => candidate.connectionId === intent.connectionId,
      );
      if (
        !binding ||
        binding.providerInstanceId !== intent.destination.providerInstanceId ||
        standingKind(binding.standing) !== standingKind(intent.standing)
      ) {
        return { status: 'denied', reason: 'binding_mismatch' };
      }
    }
    const metadata = intent.connectionId
      ? await this.options.credentialStore.getMetadata(intent.tenantRef, intent.connectionId)
      : undefined;
    if (standingKind(intent.standing) === 'user' && !metadata) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    if (
      metadata &&
      intent.providerAccountId !== undefined &&
      metadata.providerAccountId !== intent.providerAccountId
    ) {
      throw new TypeError('ACCOUNT_MISMATCH_ON_RECONNECT');
    }
    if (metadata &&
        (metadata.tenantRef !== intent.tenantRef ||
         !samePrincipal(metadata.principal, intent.principal) ||
         metadata.providerInstanceId !== intent.destination.providerInstanceId ||
         metadata.status !== 'connected' ||
         !intent.requiredPermissions.every(permission =>
           metadata.grantedPermissions.includes(permission),
         ))) {
      return { status: 'denied', reason: 'binding_mismatch' };
    }
    if (
      intent.allowedOrigins &&
      !intent.allowedOrigins.includes(intent.destination.origin)
    ) {
      return { status: 'denied', reason: 'destination_not_bound' };
    }
    const holderId = randomUUID();
    if (
      standingKind(intent.standing) === 'user' &&
      intent.connectionId &&
      this.options.credentialStore.acquireRefreshLease
    ) {
      const refreshMetadata = await this.options.credentialStore.getMetadata(
        intent.tenantRef,
        intent.connectionId,
      );
      if (!refreshMetadata || refreshMetadata.status !== 'connected') {
        return {
          status: 'access_lost',
          reason: refreshMetadata?.status === 'expired' ? 'expired_no_refresh' : 'refresh_rejected',
          connectionId: intent.connectionId,
        };
      }
      const lease = await this.options.credentialStore.acquireRefreshLease(
        intent.tenantRef,
        intent.connectionId,
        holderId,
        refreshMetadata.generation,
        this.options.leaseMs ?? 30_000,
      );
      if (lease === 'held') {
        const rechecked = await this.options.credentialStore.getMetadata(
          intent.tenantRef,
          intent.connectionId,
        );
        if (!rechecked || rechecked.generation !== refreshMetadata.generation) {
          return {
            status: 'access_lost',
            reason: 'refresh_rejected',
            connectionId: intent.connectionId,
          };
        }
      }
    }
    try {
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
    } finally {
      if (intent.connectionId && this.options.credentialStore.releaseRefreshLease) {
        await this.options.credentialStore.releaseRefreshLease(
          intent.tenantRef,
          intent.connectionId,
          holderId,
        );
      }
    }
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
