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
  createAuditLogEntry,
  createSecretEnvelope,
  standingKind,
  type AccessLossReason,
  type AuditLogSink,
  type CredentialIntent,
  type CredentialLease,
  type CustodyMode,
  type PrincipalRef,
  type RunRecord,
  type RunStore,
  type TenantRef,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type { BrokerClock } from './contracts/clock.js';
import type { KeyProtectionProvider } from './contracts/key-protection.js';
import type {
  BrokerCredentialProvider,
  BrokerCredentialProviderRegistry,
  BrokerExchangeContext,
  ProviderCredentialLease,
  ProviderGrant,
  ProviderGrantRefreshResult,
} from './contracts/provider.js';
import type {
  ConnectionMetadata,
  ConnectionStatus,
  CredentialStore,
} from './contracts/storage.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
} from './credential-encryption.js';
import {
  appendBrokerDiagnostic,
  connectionUnavailable,
  SanitizedBrokerError,
  type BrokerInternalDiagnostic,
  type ConnectionUnavailableResult,
} from './failures.js';
import { CredentialEnvelopeValidationError } from './credential-envelope.js';
import type { ResolvedProviderInstanceConfig } from './provider-instance/config.js';
import {
  assertProviderDispatch,
  assertRequiredScopeCeiling,
} from './provider-instance/dispatch-guards.js';
import type { ProviderInstanceRegistry } from './provider-instance/registry.js';
import { ProviderOperationDeadline } from './provider-instance/timeout.js';
import { UpstreamConcurrencyLimitedError } from './provider-instance/upstream-semaphore.js';
import {
  KmsQueueSaturatedError,
} from './key-protection/bounded-key-protection-provider.js';

/** Run lookup extension used by the broker without importing its compatibility adapter. */
export interface BrokerRunBindingStore {
  findRun?(
    tenantRef: TenantRef,
    runId: string,
  ): Promise<RunRecord | undefined>;
}

/** Complete dependency and policy surface for the broker engine. */
export interface TokenBrokerEngineOptions {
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

function validGrant(grant: ProviderGrant): boolean {
  return grant.accessToken.trim().length > 0 &&
    grant.tokenType.trim().length > 0 &&
    grant.providerAccountId.trim().length > 0 &&
    Number.isFinite(grant.issuedAt.getTime()) &&
    Number.isFinite(grant.expiresAt.getTime()) &&
    grant.expiresAt.getTime() >= grant.issuedAt.getTime() &&
    grant.grantedScopes.length > 0 &&
    grant.grantedScopes.every(scope => scope.trim().length > 0) &&
    new Set(grant.grantedScopes).size === grant.grantedScopes.length;
}

function accessLossStatus(reason: AccessLossReason): ConnectionStatus {
  switch (reason) {
    case 'expired_no_refresh':
      return 'expired';
    case 'grant_revoked':
    case 'upstream_revoked':
    case 'admin_revoked':
    case 'security_revoked':
      return 'revoked';
    case 'scopes_downgraded':
    case 'insufficient_permission':
      return 'insufficient_permission';
    case 'refresh_rejected':
    case 'consent_expired':
    case 'provider_account_mismatch':
    case 'user_disconnected':
      return 'reconnect_required';
  }
}

function expirySkew(configuredSeconds: number | undefined): number {
  const seconds = configuredSeconds ?? 30;
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 300) {
    throw new TypeError('TOKEN_BROKER_EXPIRY_SKEW_INVALID');
  }

  return seconds * 1000;
}

function upstreamConcurrencyLimited(error: unknown): boolean {
  return error instanceof UpstreamConcurrencyLimitedError ||
    typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'UPSTREAM_CONCURRENCY_LIMITED';
}

/** Refresh, custody, generation-fencing, and credential-leasing coordinator. */
export class TokenBrokerEngine implements TokenBroker {
  private readonly skewMs: number;
  private readonly refreshLeaseMs: number;

  public constructor(private readonly options: TokenBrokerEngineOptions) {
    this.skewMs = expirySkew(options.expirySkewSeconds);
    const leaseMs = options.refreshLeaseMs ?? 30_000;
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) {
      throw new TypeError('TOKEN_BROKER_REFRESH_LEASE_INVALID');
    }
    this.refreshLeaseMs = leaseMs;
    if (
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
  }

  /** Acquires a bound credential with user refresh custody or service dispatch. */
  public async acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    assertValidCredentialIntent(intent);
    const run = await this.findRun(intent);
    if (!run) {
      return await this.unavailable(intent, 'connection_missing');
    }
    if (!this.runMatches(run, intent)) {
      return await this.unavailable(intent, 'tenant_mismatch');
    }
    if (!this.bindingMatches(run, intent)) {
      if (intent.connectionId) {
        const binding =
          run.applicationOwned.runIdentity.connectionBindings.find(
            candidate => candidate.connectionId === intent.connectionId,
          );
        if (
          binding &&
          (
            binding.providerInstanceId !== intent.destination.providerInstanceId ||
            standingKind(binding.standing) !== standingKind(intent.standing)
          )
        ) {
          return await this.unavailable(intent, 'provider_instance_mismatch');
        }
      }
      return Object.freeze({ status: 'denied', reason: 'binding_mismatch' });
    }
    let providerInstance: ResolvedProviderInstanceConfig;
    try {
      providerInstance = this.options.providerInstances.resolveRequired(
        intent.destination.providerInstanceId,
      );
      assertProviderDispatch(providerInstance, {
        destinationOrigin: intent.destination.origin,
        requiredScopes: intent.requiredPermissions,
      });
    } catch {
      return await this.unavailable(intent, 'provider_instance_mismatch');
    }
    if (
      intent.allowedOrigins &&
      !intent.allowedOrigins.includes(intent.destination.origin)
    ) {
      return Object.freeze({ status: 'denied', reason: 'destination_not_bound' });
    }
    const provider = this.options.providers.resolve(providerInstance.providerType);
    if (!provider) {
      return await this.unavailable(intent, 'provider_instance_mismatch');
    }
    if (standingKind(intent.standing) === 'service') {
      return this.acquireService(intent, provider, providerInstance, signal);
    }
    if (!intent.connectionId) {
      return await this.unavailable(intent, 'standing_mismatch');
    }
    return this.acquireUser(
      { ...intent, connectionId: intent.connectionId },
      provider,
      providerInstance,
      signal,
    );
  }

  /** Persists and audits a break-glass connection revocation. */
  public async revokeConnection(input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly reason: 'security_revoked' | 'admin_revoked';
  }): Promise<void> {
    const metadata = await this.options.credentialStore.getMetadata(
      input.tenantRef,
      input.connectionId,
    );
    if (!metadata) {
      await appendBrokerDiagnostic({
        auditLogSink: this.options.auditLogSink,
        clock: this.options.clock,
        tenantRef: input.tenantRef,
        connectionId: input.connectionId,
        diagnostic: 'connection_missing',
      });
      throw new SanitizedBrokerError('TOKEN_BROKER_CONNECTION_UNAVAILABLE');
    }
    const status = input.reason === 'security_revoked'
      ? 'revoked'
      : 'reconnect_required';
    await this.options.credentialStore.setStatus(
      input.tenantRef,
      input.connectionId,
      status,
    );
    try {
      await this.audit(
        input.tenantRef,
        'TOKEN_GRANT_REVOKED',
        {
          connectionId: input.connectionId,
          providerInstanceId: metadata.providerInstanceId,
          reason: input.reason,
          status,
        },
      );
    } catch {
      throw new SanitizedBrokerError('TOKEN_BROKER_AUDIT_UNAVAILABLE');
    }
  }

  private async findRun(intent: CredentialIntent): Promise<RunRecord | undefined> {
    if (this.options.runStore.findRun) {
      return this.options.runStore.findRun(intent.tenantRef, intent.runId);
    }
    if (this.options.runStore.getRun) {
      return this.options.runStore.getRun(intent.tenantRef, intent.runId);
    }
    return undefined;
  }

  private runMatches(record: RunRecord | undefined, intent: CredentialIntent): boolean {
    if (!record) {
      return false;
    }
    return record.applicationOwned.runId === intent.runId &&
      record.applicationOwned.tenantRef === intent.tenantRef &&
      matchesPrincipalRef(
        record.applicationOwned.principalRef,
        intent.principal,
      ) &&
      record.applicationOwned.runIdentity.tenantRef === intent.tenantRef &&
      (
        samePrincipal(
          record.applicationOwned.runIdentity.initiator,
          intent.principal,
        ) ||
        samePrincipal(
          record.applicationOwned.runIdentity.attributedActor ??
            record.applicationOwned.runIdentity.initiator,
          intent.principal,
        )
      );
  }

  private bindingMatches(
    record: RunRecord | undefined,
    intent: CredentialIntent,
  ): boolean {
    if (!record || !intent.connectionId) {
      return standingKind(intent.standing) !== 'user';
    }
    const binding = record.applicationOwned.runIdentity.connectionBindings.find(
      candidate => candidate.connectionId === intent.connectionId,
    );
    return binding !== undefined &&
      binding.providerInstanceId === intent.destination.providerInstanceId &&
      standingKind(binding.standing) === standingKind(intent.standing);
  }

  private async acquireService(
    intent: CredentialIntent,
    provider: BrokerCredentialProvider,
    instance: ResolvedProviderInstanceConfig,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    const context: BrokerExchangeContext = {
      tenantRef: intent.tenantRef,
      principal: intent.principal,
      providerInstance: instance,
      destinationOrigin: intent.destination.origin,
      requiredScopes: intent.requiredPermissions,
    };
    try {
      const lease = await this.runProviderOperation(
        provider,
        instance,
        signal,
        operationSignal => provider.resolveServiceCredential
          ? provider.resolveServiceCredential({
              tenantRef: intent.tenantRef,
              principal: intent.principal,
              providerInstance: instance,
              destinationOrigin: intent.destination.origin,
              requiredScopes: intent.requiredPermissions,
            }, operationSignal)
          : provider.exchangeIntent(intent, context, operationSignal),
      );
      this.assertProviderLease(lease, intent);
      await this.audit(intent.tenantRef, 'TOKEN_GRANT_ACQUIRED', {
        providerInstanceId: instance.providerInstanceId,
        operationKey: intent.operationKey,
        standing: 'service',
      });
      return this.grantedLease(intent, lease);
    } catch (error) {
      if (upstreamConcurrencyLimited(error)) {
        await appendBrokerDiagnostic({
          auditLogSink: this.options.auditLogSink,
          clock: this.options.clock,
          tenantRef: intent.tenantRef,
          diagnostic: 'upstream_concurrency_limited',
          providerInstanceId: instance.providerInstanceId,
        });
      }
      return await this.unavailable(intent, 'refresh_provider_failed');
    }
  }

  private async acquireUser(
    intent: CredentialIntent & { readonly connectionId: string },
    provider: BrokerCredentialProvider,
    instance: ResolvedProviderInstanceConfig,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    const metadata = await this.options.credentialStore.getMetadata(
      intent.tenantRef,
      intent.connectionId,
    );
    if (!metadata) {
      return await this.unavailable(intent, 'connection_missing');
    }
    if (metadata.tenantRef !== intent.tenantRef) {
      return await this.unavailable(intent, 'tenant_mismatch');
    }
    if (!samePrincipal(metadata.principal, intent.principal)) {
      return await this.unavailable(intent, 'principal_mismatch');
    }
    if (metadata.providerInstanceId !== instance.providerInstanceId) {
      return await this.unavailable(intent, 'provider_instance_mismatch');
    }
    if (!intent.requiredPermissions.every(scope =>
      metadata.grantedPermissions.includes(scope))) {
      return await this.unavailable(intent, 'standing_mismatch');
    }
    if (
      intent.providerAccountId !== undefined &&
      intent.providerAccountId !== metadata.providerAccountId
    ) {
      return await this.unavailable(intent, 'provider_instance_mismatch');
    }
    const terminal = this.terminalResult(metadata);
    if (terminal) {
      return terminal;
    }
    let stored;
    try {
      stored = await this.options.credentialStore.readSecret(
        intent.tenantRef,
        intent.connectionId,
      );
    } catch (error) {
      return await this.unavailable(
        intent,
        error instanceof CredentialEnvelopeValidationError
          ? error.diagnostic
          : error instanceof SanitizedBrokerError &&
              error.diagnostic !== undefined
            ? error.diagnostic
            : 'envelope_identity_invalid',
        metadata.generation,
      );
    }
    if (!stored) {
      return await this.unavailable(intent, 'secret_record_missing');
    }
    if (stored.generation !== metadata.generation) {
      return await this.unavailable(intent, 'generation_conflict', metadata.generation);
    }
    let grant: ProviderGrant;
    try {
      grant = await decryptCredentialPayload(stored, {
        tenantRef: intent.tenantRef,
        connectionId: intent.connectionId,
        principal: intent.principal,
        providerInstanceId: instance.providerInstanceId,
        generation: metadata.generation,
      }, this.options.keyProtectionProvider);
    } catch (error) {
      if (error instanceof KmsQueueSaturatedError) {
        await appendBrokerDiagnostic({
          auditLogSink: this.options.auditLogSink,
          clock: this.options.clock,
          tenantRef: intent.tenantRef,
          connectionId: intent.connectionId,
          providerInstanceId: instance.providerInstanceId,
          generation: metadata.generation,
          diagnostic: 'kms_queue_saturated',
        });
        throw error;
      }
      return await this.unavailable(
        intent,
        error instanceof SanitizedBrokerError &&
          error.diagnostic !== undefined
          ? error.diagnostic
          : 'dek_unwrap_failed',
        metadata.generation,
      );
    }
    if (
      grant.providerAccountId !== metadata.providerAccountId ||
      !intent.requiredPermissions.every(scope => grant.grantedScopes.includes(scope))
    ) {
      return await this.transitionAccessLoss(
        intent,
        'provider_account_mismatch',
        metadata,
      );
    }
    const now = this.options.clock.now().getTime();
    const issuedTtl = Math.max(0, grant.expiresAt.getTime() - grant.issuedAt.getTime());
    const effectiveSkew = Math.min(this.skewMs, Math.floor(issuedTtl / 2));
    if (now < grant.expiresAt.getTime() - effectiveSkew) {
      return this.grantedLease(intent, grant);
    }
    return this.refreshUser(
      intent,
      provider,
      instance,
      metadata,
      grant,
      signal,
    );
  }

  private async refreshUser(
    intent: CredentialIntent & { readonly connectionId: string },
    provider: BrokerCredentialProvider,
    instance: ResolvedProviderInstanceConfig,
    metadata: ConnectionMetadata,
    grant: ProviderGrant,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    const store = this.options.credentialStore;
    if (!store.acquireRefreshLease || !store.releaseRefreshLease ||
        !store.advanceCredentialGenerationFence) {
      return await this.unavailable(intent, 'generation_conflict', metadata.generation);
    }
    if (!grant.refreshToken) {
      return await this.transitionAccessLoss(
        intent,
        'expired_no_refresh',
        metadata,
      );
    }
    const holderId = randomUUID();
    const acquired = await store.acquireRefreshLease(
      intent.tenantRef,
      intent.connectionId,
      holderId,
      metadata.generation,
      this.refreshLeaseMs,
    );
    if (acquired === 'held') {
      return await this.unavailable(intent, 'generation_conflict', metadata.generation);
    }
    try {
      const current = await store.getMetadata(intent.tenantRef, intent.connectionId);
      if (!current || current.generation !== metadata.generation) {
        return await this.unavailable(
          intent,
          'generation_conflict',
          metadata.generation,
        );
      }
      const connectorId = `${instance.providerInstanceId}:${intent.connectionId}`;
      const fence = await store.advanceCredentialGenerationFence(
        intent.tenantRef,
        connectorId,
        metadata.generation,
      );
      if (fence === 'conflict') {
        return await this.unavailable(
          intent,
          'generation_conflict',
          metadata.generation,
        );
      }
      const currentSecret = await store.readSecret(
        intent.tenantRef,
        intent.connectionId,
      );
      if (!currentSecret ||
          currentSecret.generation !== metadata.generation) {
        return await this.unavailable(
          intent,
          'secret_record_missing',
          metadata.generation,
        );
      }
      let currentGrant: ProviderGrant;
      try {
        currentGrant = await decryptCredentialPayload(currentSecret, {
          tenantRef: intent.tenantRef,
          connectionId: intent.connectionId,
          principal: intent.principal,
          providerInstanceId: instance.providerInstanceId,
          generation: metadata.generation,
        }, this.options.keyProtectionProvider);
      } catch {
        return await this.unavailable(
          intent,
          'kek_unwrap_failed',
          metadata.generation,
        );
      }
      if (!currentGrant.refreshToken) {
        return await this.transitionAccessLoss(
          intent,
          'expired_no_refresh',
          metadata,
        );
      }
      const refreshToken = currentGrant.refreshToken;
      let result: ProviderGrantRefreshResult;
      try {
        result = await this.runProviderOperation(
          provider,
          instance,
          signal,
          async operationSignal => {
            assertProviderDispatch(instance, {
              destinationOrigin: intent.destination.origin,
              requiredScopes: intent.requiredPermissions,
              ...(instance.configKind === 'broker-oauth2'
                ? {
                    upstreamEndpoint: instance.tokenUrl,
                    issuer: instance.issuer,
                    ...(instance.accountDiscovery?.mode === 'oidc-userinfo' ||
                      instance.accountDiscovery?.mode === 'json-endpoint'
                      ? {
                          accountDiscoveryUrl:
                            instance.accountDiscovery.url,
                        }
                      : {}),
                  }
                : {}),
            });
            return provider.refreshCredential({
              tenantRef: intent.tenantRef,
              principal: intent.principal,
              connectionId: intent.connectionId,
              providerInstance: instance,
              refreshToken,
              providerAccountId: metadata.providerAccountId,
              requiredScopes: intent.requiredPermissions,
            }, operationSignal);
          },
        );
      } catch (error) {
        await appendBrokerDiagnostic({
          auditLogSink: this.options.auditLogSink,
          clock: this.options.clock,
          tenantRef: intent.tenantRef,
          connectionId: intent.connectionId,
          providerInstanceId: instance.providerInstanceId,
          generation: metadata.generation,
          diagnostic: upstreamConcurrencyLimited(error)
            ? 'upstream_concurrency_limited'
            : 'refresh_provider_failed',
        });
        return connectionUnavailable();
      }
      if (result.status === 'access_lost') {
        return await this.transitionAccessLoss(intent, result.cause, metadata);
      }
      if (result.status === 'insufficient_permission') {
        return await this.transitionAccessLoss(
          intent,
          'scopes_downgraded',
          metadata,
        );
      }
      if (result.status === 'transient_failure') {
        await appendBrokerDiagnostic({
          auditLogSink: this.options.auditLogSink,
          clock: this.options.clock,
          tenantRef: intent.tenantRef,
          connectionId: intent.connectionId,
          providerInstanceId: instance.providerInstanceId,
          generation: metadata.generation,
          diagnostic: 'refresh_provider_failed',
        });
        return connectionUnavailable();
      }
      const refreshed = result.grant;
      if (
        !validGrant(refreshed) ||
        refreshed.providerAccountId !== metadata.providerAccountId ||
        !intent.requiredPermissions.every(scope =>
          refreshed.grantedScopes.includes(scope))
      ) {
        return await this.transitionAccessLoss(
          intent,
          refreshed.providerAccountId !== metadata.providerAccountId
            ? 'provider_account_mismatch'
            : 'scopes_downgraded',
          metadata,
        );
      }
      assertRequiredScopeCeiling(instance, refreshed.grantedScopes);
      const nextGeneration = metadata.generation + 1;
      const encrypted = await encryptCredentialPayload({
        payload: refreshed,
        tenantRef: intent.tenantRef,
        connectionId: intent.connectionId,
        principal: intent.principal,
        providerInstanceId: instance.providerInstanceId,
        generation: nextGeneration,
      }, this.options.keyProtectionProvider);
      const cas = await store.compareAndSwapSecret(
        encrypted,
        metadata.generation,
      );
      if (cas === 'conflict') {
        return await this.unavailable(
          intent,
          'generation_conflict',
          metadata.generation,
        );
      }
      await this.audit(intent.tenantRef, 'TOKEN_GRANT_REFRESHED', {
        connectionId: intent.connectionId,
        providerInstanceId: instance.providerInstanceId,
        generation: nextGeneration,
      });
      return this.grantedLease(intent, refreshed);
    } finally {
      try {
        await store.releaseRefreshLease(
          intent.tenantRef,
          intent.connectionId,
          holderId,
        );
      } catch {
        throw new SanitizedBrokerError('TOKEN_BROKER_REFRESH_LEASE_RELEASE_FAILED');
      }
    }
  }

  private terminalResult(
    metadata: ConnectionMetadata,
  ): CredentialLease | undefined {
    switch (metadata.status) {
      case 'connected':
        return undefined;
      case 'expired':
        return {
          status: 'access_lost',
          reason: 'expired_no_refresh',
          connectionId: metadata.connectionId,
        };
      case 'insufficient_permission':
        return {
          status: 'access_lost',
          reason: 'scopes_downgraded',
          connectionId: metadata.connectionId,
        };
      case 'revoked':
        return {
          status: 'access_lost',
          reason: 'grant_revoked',
          connectionId: metadata.connectionId,
        };
      case 'reconnect_required':
        return {
          status: 'access_lost',
          reason: 'refresh_rejected',
          connectionId: metadata.connectionId,
        };
    }
  }

  private async runProviderOperation<T>(
    provider: BrokerCredentialProvider,
    instance: ResolvedProviderInstanceConfig,
    callerSignal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (provider.managesUpstreamOperations === true) {
      return operation(callerSignal);
    }
    const deadline = new ProviderOperationDeadline(instance, callerSignal);
    const request = deadline.requestSignal();
    try {
      return await this.options.providerInstances.runUpstream(
        instance.providerInstanceId,
        () => operation(request.signal),
      );
    } finally {
      request.dispose();
      deadline.dispose();
    }
  }

  private assertProviderLease(
    lease: ProviderCredentialLease,
    intent: CredentialIntent,
  ): void {
    if (
      !validGrant(lease) ||
      !intent.requiredPermissions.every(scope =>
        lease.grantedScopes.includes(scope))
    ) {
      throw new SanitizedBrokerError('TOKEN_BROKER_PROVIDER_GRANT_INVALID');
    }
  }

  private grantedLease(
    intent: CredentialIntent,
    grant: ProviderCredentialLease,
  ): CredentialLease {
    const expiresAt = new Date(grant.expiresAt.getTime());
    return {
      status: 'granted',
      credential: createSecretEnvelope(
        `lease-${randomUUID()}`,
        intent.destination.origin,
        expiresAt,
        {
          accessToken: grant.accessToken,
          tokenType: grant.tokenType,
          grantedScopes: grant.grantedScopes,
          issuedAt: grant.issuedAt,
        },
      ),
      expiresAt,
    };
  }

  private async transitionAccessLoss(
    intent: CredentialIntent & { readonly connectionId: string },
    reason: AccessLossReason,
    metadata: ConnectionMetadata,
  ): Promise<CredentialLease> {
    try {
      await this.options.credentialStore.setStatus(
        intent.tenantRef,
        intent.connectionId,
        accessLossStatus(reason),
      );
    } catch {
      throw new SanitizedBrokerError('TOKEN_BROKER_STATUS_TRANSITION_FAILED');
    }
    await appendBrokerDiagnostic({
      auditLogSink: this.options.auditLogSink,
      clock: this.options.clock,
      tenantRef: intent.tenantRef,
      connectionId: intent.connectionId,
      providerInstanceId: metadata.providerInstanceId,
      generation: metadata.generation,
      diagnostic: reason === 'scopes_downgraded'
        ? 'standing_mismatch'
        : 'refresh_provider_failed',
    });
    return {
      status: 'access_lost',
      reason,
      connectionId: intent.connectionId,
    };
  }

  private async unavailable(
    intent: CredentialIntent,
    diagnostic: BrokerInternalDiagnostic,
    generation?: number,
  ): Promise<ConnectionUnavailableResult> {
    await appendBrokerDiagnostic({
      auditLogSink: this.options.auditLogSink,
      clock: this.options.clock,
      tenantRef: intent.tenantRef,
      ...(intent.connectionId === undefined
        ? {}
        : { connectionId: intent.connectionId }),
      providerInstanceId: intent.destination.providerInstanceId,
      ...(generation === undefined ? {} : { generation }),
      diagnostic,
    });
    return connectionUnavailable();
  }

  private async audit(
    tenantRef: TenantRef,
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.options.auditLogSink.append(createAuditLogEntry({
      tenantRef,
      eventId: randomUUID(),
      eventType,
      occurredAt: this.options.clock.now().toISOString(),
      actor: {
        kind: 'service',
        servicePrincipalId: 'ai-crew-suite:token-broker',
      },
      payload,
    }));
  }
}
