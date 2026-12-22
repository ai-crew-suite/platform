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
  type ProviderGrant,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import type {
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  brokerPrincipalAuditEvidence,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  invalidRouteRequest,
  lifecycleDependencyUnavailableRouteError,
} from './route-errors.js';

/** Closed canonical principal target and bounded offboard batch. */
export interface PrincipalOffboardingInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly maximumConnections: number;
}

/** Broker-owned custody, provider, KMS, and attribution dependencies. */
export interface PrincipalOffboardingDependencies {
  readonly store: CredentialStore;
  readonly consentStore: OAuthConsentFlowStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
}

/** Honest completed or durable-incomplete offboarding result. */
export type PrincipalOffboardingResult =
  | {
      readonly status: 'completed';
      readonly unresolvedRevocationsCount: 0;
      readonly remainingConnectionsCount: 0;
      readonly hasMore: false;
    }
  | {
      readonly status: 'offboarding_incomplete';
      readonly unresolvedRevocationsCount: number;
      readonly remainingConnectionsCount: number;
      readonly hasMore: true;
    };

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

/** Parses a canonical path principal without accepting a caller-supplied kind. */
export function parseCanonicalOffboardPrincipal(value: string): PrincipalRef {
  if (
    value.length === 0 ||
    [...value].length > 512 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw invalidRouteRequest('INVALID_OFFBOARD_REQUEST');
  }
  if (value.startsWith('user:') && value.length > 'user:'.length) {
    return { kind: 'user', entityRef: value.slice('user:'.length) };
  }
  if (value.startsWith('service:') && value.length > 'service:'.length) {
    return {
      kind: 'service',
      servicePrincipalId: value.slice('service:'.length),
    };
  }
  throw invalidRouteRequest('INVALID_OFFBOARD_REQUEST');
}

/** Executes one bounded offboard batch and never claims unresolved erasure. */
export async function offboardPrincipal(
  input: PrincipalOffboardingInput,
  dependencies: PrincipalOffboardingDependencies,
  signal: AbortSignal,
): Promise<PrincipalOffboardingResult> {
  if (
    !Number.isSafeInteger(input.maximumConnections) ||
    input.maximumConnections < 1 ||
    input.maximumConnections > 1_000
  ) {
    throw invalidRouteRequest('INVALID_OFFBOARD_REQUEST');
  }
  const candidates = await dependencies.store.listPrincipalConnections(
    input.tenantRef,
    input.principal,
    input.maximumConnections,
  );
  const principalHash = brokerPrincipalAuditEvidence(
    dependencies.auditHmac,
    canonicalBrokerPrincipalRef(input.principal),
  );
  let unresolvedRevocationsCount = 0;
  let localFailures = 0;
  for (const candidate of candidates) {
    if (signal.aborted) {
      throw new DOMException('Operation aborted', 'AbortError');
    }
    const encrypted = await dependencies.store.readSecret(
      input.tenantRef,
      candidate.connectionId,
    );
    if (encrypted === undefined) {
      const purged = await dependencies.store.purgeOwnedConnectionAfterRevocation({
        tenantRef: input.tenantRef,
        principal: input.principal,
        connectionId: candidate.connectionId,
        providerInstanceId: candidate.providerInstanceId,
        state: {
          outcome: 'revocation_pending',
          pendingReason: 'upstream_failed',
          principalHash: principalHash.principalHash,
          auditHmacKeyVersion: principalHash.auditHmacKeyVersion,
        },
        expectedGeneration: candidate.generation,
      });
      if (purged === 'ok') {
        unresolvedRevocationsCount += 1;
      } else {
        localFailures += 1;
      }
      continue;
    }
    let grant: ProviderGrant;
    try {
      grant = await decryptCredentialPayload(encrypted, {
        tenantRef: input.tenantRef,
        connectionId: candidate.connectionId,
        principal: input.principal,
        providerInstanceId: candidate.providerInstanceId,
        generation: candidate.generation,
      }, dependencies.keyProtectionProvider);
    } catch {
      const purged =
        await dependencies.store.purgeOwnedConnectionAfterRevocation({
          tenantRef: input.tenantRef,
          principal: input.principal,
          connectionId: candidate.connectionId,
          providerInstanceId: candidate.providerInstanceId,
          state: {
            outcome: 'revocation_pending',
            pendingReason: 'upstream_failed',
            principalHash: principalHash.principalHash,
            auditHmacKeyVersion: principalHash.auditHmacKeyVersion,
          },
          expectedGeneration: candidate.generation,
        });
      if (purged === 'ok') {
        unresolvedRevocationsCount += 1;
      } else {
        localFailures += 1;
      }
      continue;
    }
    const retryPrincipal: PrincipalRef = {
      kind: 'service',
      servicePrincipalId: `hmac-sha256:${principalHash.principalHash}`,
    };
    const retryCredential = await encryptCredentialPayload({
      payload: grant,
      tenantRef: input.tenantRef,
      connectionId: candidate.connectionId,
      principal: retryPrincipal,
      providerInstanceId: candidate.providerInstanceId,
      generation: candidate.generation + 1,
    }, dependencies.keyProtectionProvider);
    const instance = dependencies.providerInstances.resolveRequired(
      candidate.providerInstanceId,
    );
    const provider = dependencies.providers.resolve(instance.providerType);
    if (provider === undefined) {
      const purged =
        await dependencies.store.purgeOwnedConnectionAfterRevocation({
          tenantRef: input.tenantRef,
          principal: input.principal,
          connectionId: candidate.connectionId,
          providerInstanceId: candidate.providerInstanceId,
          state: {
            outcome: 'revocation_pending',
            pendingReason: 'unsupported',
            principalHash: principalHash.principalHash,
            auditHmacKeyVersion: principalHash.auditHmacKeyVersion,
            retryCredential,
            retryGeneration: retryCredential.generation,
          },
          expectedGeneration: candidate.generation,
        });
      if (purged === 'ok') {
        unresolvedRevocationsCount += 1;
      } else {
        localFailures += 1;
      }
      continue;
    }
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
          readonly retryCredential: typeof retryCredential;
          readonly retryGeneration: number;
        };
    try {
      const outcome = await provider.revokeGrant({
        tenantRef: input.tenantRef,
        principal: input.principal,
        providerInstance: instance,
        accessToken: grant.accessToken,
        connectionId: candidate.connectionId,
      }, signal);
      if (outcome === 'revoked' || outcome === 'already_revoked') {
        state = { outcome: 'revoked' };
      } else {
        state = {
          outcome: 'revocation_pending',
          pendingReason: 'unsupported',
          principalHash: principalHash.principalHash,
          auditHmacKeyVersion: principalHash.auditHmacKeyVersion,
          retryCredential,
          retryGeneration: retryCredential.generation,
        };
      }
    } catch (error) {
      state = {
        outcome: 'revocation_pending',
        pendingReason: pendingReason(error),
        principalHash: principalHash.principalHash,
        auditHmacKeyVersion: principalHash.auditHmacKeyVersion,
        retryCredential,
        retryGeneration: retryCredential.generation,
      };
    }
    const purged = await dependencies.store.purgeOwnedConnectionAfterRevocation({
      tenantRef: input.tenantRef,
      principal: input.principal,
      connectionId: candidate.connectionId,
      providerInstanceId: candidate.providerInstanceId,
      state,
      expectedGeneration: candidate.generation,
    });
    if (purged !== 'ok') {
      localFailures += 1;
      continue;
    }
    if (state.outcome === 'revocation_pending') {
      unresolvedRevocationsCount += 1;
    }
  }
  const remaining = await dependencies.store.listPrincipalConnections(
    input.tenantRef,
    input.principal,
    1,
  );
  const principalId = input.principal.kind === 'user'
    ? input.principal.entityRef
    : input.principal.servicePrincipalId;
  if (dependencies.consentStore.prunePrincipalConsents === undefined) {
    throw lifecycleDependencyUnavailableRouteError();
  }
  const consents = await dependencies.consentStore.prunePrincipalConsents({
    tenantRef: input.tenantRef,
    principalId,
    nowUtc: dependencies.clock.now().toISOString(),
    limit: input.maximumConnections,
  });
  if (
    remaining.length === 0 &&
    !consents.hasMore &&
    unresolvedRevocationsCount === 0 &&
    localFailures === 0
  ) {
    return Object.freeze({
      status: 'completed',
      unresolvedRevocationsCount: 0,
      remainingConnectionsCount: 0,
      hasMore: false,
    });
  }
  return Object.freeze({
    status: 'offboarding_incomplete',
    unresolvedRevocationsCount:
      unresolvedRevocationsCount + localFailures,
    remainingConnectionsCount: remaining.length + localFailures,
    hasMore: true,
  });
}
