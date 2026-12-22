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
  decryptCredentialPayload,
  encryptCredentialPayload,
  type BrokerClock,
  type BrokerCredentialProviderRegistry,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import type { OAuthConsentFlowStore } from '@ai-crew-suite/storage-postgres';
import type { TenantRef } from '@ai-crew-suite/workflow-core';
import {
  brokerPrincipalAuditEvidence,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  adminOperationInProgressRouteError,
  invalidRouteRequest,
} from './route-errors.js';
import type { SingleFlightGuard } from './single-flight.js';

/** Bounded manual or scheduled dormant-custody sweep. */
export interface IdleCredentialSweepInput {
  readonly tenantRef?: TenantRef;
  readonly requestedBatchSize?: number;
}

/** Shared lifecycle dependencies for manual and scheduled sweeps. */
export interface IdleCredentialSweepDependencies {
  readonly store: CredentialStore;
  readonly consentStore: OAuthConsentFlowStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly singleFlight: SingleFlightGuard;
  readonly configuredBatchSize: number;
  readonly maximumIdleAgeDays: number;
}

/** Exact aggregate result for one bounded idle sweep. */
export interface IdleCredentialSweepResult {
  readonly sweptConnectionsCount: number;
  readonly prunedConsentsCount: number;
  readonly hasMore: boolean;
}

function pendingReason(error: unknown):
  'upstream_failed' | 'upstream_timeout' {
  if (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  ) {
    return 'upstream_timeout';
  }
  return 'upstream_failed';
}

function sweepBatchSize(requested: number | undefined, configured: number): number {
  if (
    !Number.isSafeInteger(configured) ||
    configured < 1 ||
    configured > 1_000 ||
    (requested !== undefined &&
      (!Number.isSafeInteger(requested) || requested < 1 || requested > 1_000))
  ) {
    throw invalidRouteRequest('INVALID_IDLE_SWEEP_REQUEST');
  }
  return Math.min(requested ?? configured, configured);
}

/** Purges one dormant connection and consent batch with durable retry state. */
export async function sweepIdleCredentials(
  input: IdleCredentialSweepInput,
  dependencies: IdleCredentialSweepDependencies,
  signal: AbortSignal,
): Promise<IdleCredentialSweepResult> {
  const release = dependencies.singleFlight.tryAcquire(
    `credential-sweep:${input.tenantRef ?? 'global'}`,
  );
  if (release === undefined) {
    throw adminOperationInProgressRouteError();
  }
  try {
    if (
      dependencies.store.listIdleConnectionCandidates === undefined ||
      dependencies.store.purgeIdleConnectionAfterRevocation === undefined ||
      dependencies.consentStore.pruneExpiredConsents === undefined
    ) {
      throw new TypeError('Idle credential sweep storage is unavailable');
    }
    const batchSize = sweepBatchSize(
      input.requestedBatchSize,
      dependencies.configuredBatchSize,
    );
    const now = dependencies.clock.now();
    const cutoff = new Date(
      now.getTime() - dependencies.maximumIdleAgeDays * 86_400_000,
    ).toISOString();
    const candidates = await dependencies.store.listIdleConnectionCandidates({
      ...(input.tenantRef === undefined ? {} : { tenantRef: input.tenantRef }),
      lastUsedBeforeUtc: cutoff,
      limit: batchSize,
    });
    let sweptConnectionsCount = 0;
    for (const candidate of candidates) {
      if (signal.aborted) {
        throw new DOMException('Operation aborted', 'AbortError');
      }
      const evidence = brokerPrincipalAuditEvidence(
        dependencies.auditHmac,
        canonicalBrokerPrincipalRef(candidate.principal),
      );
      const encrypted = await dependencies.store.readSecret(
        candidate.tenantRef,
        candidate.connectionId,
      );
      let state:
        | { readonly outcome: 'revoked' }
        | {
            readonly outcome: 'revocation_pending';
            readonly pendingReason:
              | 'upstream_failed'
              | 'upstream_timeout'
              | 'unsupported';
            readonly principalHash: string;
            readonly auditHmacKeyVersion: string;
            readonly retryCredential?: Awaited<
              ReturnType<typeof encryptCredentialPayload>
            >;
            readonly retryGeneration?: number;
          };
      if (encrypted === undefined) {
        state = {
          outcome: 'revocation_pending',
          pendingReason: 'upstream_failed',
          principalHash: evidence.principalHash,
          auditHmacKeyVersion: evidence.auditHmacKeyVersion,
        };
      } else {
        const grant = await decryptCredentialPayload(encrypted, {
          tenantRef: candidate.tenantRef,
          connectionId: candidate.connectionId,
          principal: candidate.principal,
          providerInstanceId: candidate.providerInstanceId,
          generation: candidate.generation,
        }, dependencies.keyProtectionProvider);
        const retryCredential = await encryptCredentialPayload({
          payload: grant,
          tenantRef: candidate.tenantRef,
          connectionId: candidate.connectionId,
          principal: {
            kind: 'service',
            servicePrincipalId: `hmac-sha256:${evidence.principalHash}`,
          },
          providerInstanceId: candidate.providerInstanceId,
          generation: candidate.generation + 1,
        }, dependencies.keyProtectionProvider);
        const instance = dependencies.providerInstances.resolveRequired(
          candidate.providerInstanceId,
        );
        const provider = dependencies.providers.resolve(instance.providerType);
        if (provider === undefined) {
          throw new TypeError('TOKEN_BROKER_PROVIDER_TYPE_UNAVAILABLE');
        }
        try {
          const outcome = await provider.revokeGrant({
            tenantRef: candidate.tenantRef,
            principal: candidate.principal,
            providerInstance: instance,
            accessToken: grant.accessToken,
            connectionId: candidate.connectionId,
          }, signal);
          state = outcome === 'revoked' || outcome === 'already_revoked'
            ? { outcome: 'revoked' }
            : {
                outcome: 'revocation_pending',
                pendingReason: 'unsupported',
                principalHash: evidence.principalHash,
                auditHmacKeyVersion: evidence.auditHmacKeyVersion,
                retryCredential,
                retryGeneration: retryCredential.generation,
              };
        } catch (error) {
          state = {
            outcome: 'revocation_pending',
            pendingReason: pendingReason(error),
            principalHash: evidence.principalHash,
            auditHmacKeyVersion: evidence.auditHmacKeyVersion,
            retryCredential,
            retryGeneration: retryCredential.generation,
          };
        }
      }
      const purged =
        await dependencies.store.purgeIdleConnectionAfterRevocation({
          tenantRef: candidate.tenantRef,
          principal: candidate.principal,
          connectionId: candidate.connectionId,
          providerInstanceId: candidate.providerInstanceId,
          state,
          expectedGeneration: candidate.generation,
        });
      if (purged === 'ok') sweptConnectionsCount += 1;
    }
    const pruned = await dependencies.consentStore.pruneExpiredConsents({
      ...(input.tenantRef === undefined ? {} : { tenantRef: input.tenantRef }),
      nowUtc: now.toISOString(),
      limit: batchSize,
    });
    const remaining =
      await dependencies.store.listIdleConnectionCandidates({
        ...(input.tenantRef === undefined ? {} : { tenantRef: input.tenantRef }),
        lastUsedBeforeUtc: cutoff,
        limit: 1,
      });
    const moreConsents = dependencies.consentStore.hasExpiredConsents === undefined
      ? pruned.length === batchSize
      : await dependencies.consentStore.hasExpiredConsents({
          ...(input.tenantRef === undefined ? {} : { tenantRef: input.tenantRef }),
          nowUtc: now.toISOString(),
        });
    return Object.freeze({
      sweptConnectionsCount,
      prunedConsentsCount: pruned.length,
      hasMore: remaining.length > 0 || moreConsents,
    });
  } finally {
    release();
  }
}
