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
  type BrokerCredentialProviderRegistry,
  type BrokerClock,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderGrant,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  appendBrokerPrincipalAudit,
  brokerPrincipalAuditEvidence,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  invalidRouteRequest,
  rejectConnectionUnavailable,
} from './route-errors.js';

export interface ConnectionRevocationRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
}

export interface ConnectionRevocationDependencies {
  readonly store: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly startedAtMs: number;
  readonly uniformDenialFloorMs: number;
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePrincipal(value: unknown): PrincipalRef | undefined {
  if (!record(value)) return undefined;
  const keys = Object.keys(value).sort();
  if (
    keys.length === 2 &&
    keys[0] === 'entityRef' &&
    keys[1] === 'kind' &&
    value['kind'] === 'user' &&
    typeof value['entityRef'] === 'string'
  ) {
    return { kind: 'user', entityRef: value['entityRef'] };
  }
  if (
    keys.length === 2 &&
    keys[0] === 'kind' &&
    keys[1] === 'servicePrincipalId' &&
    value['kind'] === 'service' &&
    typeof value['servicePrincipalId'] === 'string'
  ) {
    return {
      kind: 'service',
      servicePrincipalId: value['servicePrincipalId'],
    };
  }
  return undefined;
}

function boundedText(value: unknown, maximum = 256): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim()
  ) {
    return undefined;
  }
  return /[\u0000-\u001f\u007f]/u.test(value) ? undefined : value;
}

/** Validates the exact three-field self-service revoke payload. */
export function parseConnectionRevocationRequest(
  value: unknown,
): ConnectionRevocationRequest {
  if (!record(value)) throw invalidRouteRequest('INVALID_REVOCATION_REQUEST');
  const keys = Object.keys(value).sort();
  if (
    keys.length !== 3 ||
    keys[0] !== 'connectionId' ||
    keys[1] !== 'principal' ||
    keys[2] !== 'tenantRef'
  ) {
    throw invalidRouteRequest('INVALID_REVOCATION_REQUEST');
  }
  const tenantValue = boundedText(value['tenantRef']);
  const connectionId = boundedText(value['connectionId']);
  const principal = parsePrincipal(value['principal']);
  if (!tenantValue || !connectionId || !principal) {
    throw invalidRouteRequest('INVALID_REVOCATION_REQUEST');
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(tenantValue);
  } catch {
    throw invalidRouteRequest('INVALID_REVOCATION_REQUEST');
  }
  return Object.freeze({ tenantRef, principal, connectionId });
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind && (
    left.kind === 'user' && right.kind === 'user'
      ? left.entityRef === right.entityRef
      : left.kind === 'service' &&
        right.kind === 'service' &&
        left.servicePrincipalId === right.servicePrincipalId
  );
}

function pendingReason(error: unknown): 'upstream_failed' | 'upstream_timeout' {
  if (record(error)) {
    const name = error['name'];
    if (name === 'AbortError' || name === 'TimeoutError') {
      return 'upstream_timeout';
    }
  }
  return 'upstream_failed';
}

/** Revokes upstream custody before atomically purging local broker state. */
export async function revokeOwnedConnection(
  request: ConnectionRevocationRequest,
  dependencies: ConnectionRevocationDependencies,
  signal: AbortSignal,
): Promise<
  | { readonly status: 'revoked'; readonly connectionId: string }
  | {
      readonly status: 'revocation_pending';
      readonly connectionId: string;
      readonly retryable: true;
    }
> {
  const metadata = await dependencies.store.getMetadata(
    request.tenantRef,
    request.connectionId,
  );
  if (
    !metadata ||
    metadata.tenantRef !== request.tenantRef ||
    !samePrincipal(metadata.principal, request.principal)
  ) {
    return rejectConnectionUnavailable({
      auditLogSink: dependencies.auditLogSink,
      auditHmac: dependencies.auditHmac,
      clock: dependencies.clock,
      tenantRef: request.tenantRef,
      principal: request.principal,
      operation: 'connections.revoke',
      startedAtMs: dependencies.startedAtMs,
      floorMs: dependencies.uniformDenialFloorMs,
    });
  }
  const providerInstance = dependencies.providerInstances.resolveRequired(
    metadata.providerInstanceId,
  );
  const provider = dependencies.providers.resolve(providerInstance.providerType);
  if (!provider) {
    throw new TypeError('TOKEN_BROKER_PROVIDER_TYPE_UNAVAILABLE');
  }
  const encrypted = await dependencies.store.readSecret(
    request.tenantRef,
    request.connectionId,
  );
  if (!encrypted) {
    return rejectConnectionUnavailable({
      auditLogSink: dependencies.auditLogSink,
      auditHmac: dependencies.auditHmac,
      clock: dependencies.clock,
      tenantRef: request.tenantRef,
      principal: request.principal,
      operation: 'connections.revoke',
      startedAtMs: dependencies.startedAtMs,
      floorMs: dependencies.uniformDenialFloorMs,
    });
  }
  let grant: ProviderGrant;
  try {
    grant = await decryptCredentialPayload(encrypted, {
      tenantRef: request.tenantRef,
      connectionId: request.connectionId,
      principal: request.principal,
      providerInstanceId: metadata.providerInstanceId,
      generation: metadata.generation,
    }, dependencies.keyProtectionProvider);
  } catch {
    return rejectConnectionUnavailable({
      auditLogSink: dependencies.auditLogSink,
      auditHmac: dependencies.auditHmac,
      clock: dependencies.clock,
      tenantRef: request.tenantRef,
      principal: request.principal,
      operation: 'connections.revoke',
      startedAtMs: dependencies.startedAtMs,
      floorMs: dependencies.uniformDenialFloorMs,
    });
  }
  let upstream:
    | { readonly verified: true }
    | {
        readonly verified: false;
        readonly reason: 'upstream_failed' | 'upstream_timeout' | 'unsupported';
      };
  try {
    const outcome = await provider.revokeGrant({
      tenantRef: request.tenantRef,
      principal: request.principal,
      providerInstance,
      accessToken: grant.accessToken,
      connectionId: request.connectionId,
    }, signal);
    upstream = outcome === 'unsupported'
      ? { verified: false, reason: 'unsupported' }
      : { verified: true };
  } catch (error) {
    upstream = { verified: false, reason: pendingReason(error) };
  }
  const evidence = brokerPrincipalAuditEvidence(
    dependencies.auditHmac,
    canonicalBrokerPrincipalRef(request.principal),
  );
  await appendBrokerPrincipalAudit({
    auditLogSink: dependencies.auditLogSink,
    auditHmac: dependencies.auditHmac,
    clock: dependencies.clock,
    tenantRef: request.tenantRef,
    canonicalPrincipalRef: canonicalBrokerPrincipalRef(request.principal),
    eventType: 'token_broker.connection_revocation',
    payload: {
      operation: upstream.verified ? 'revocation_verified' : 'revocation_pending',
      connectionId: request.connectionId,
      providerInstanceId: metadata.providerInstanceId,
      generation: metadata.generation,
    },
  });
  const state = upstream.verified
    ? { outcome: 'revoked' } satisfies { readonly outcome: 'revoked' }
    : {
        outcome: 'revocation_pending',
        pendingReason: upstream.reason,
        principalHash: evidence.principalHash,
        auditHmacKeyVersion: evidence.auditHmacKeyVersion,
      } satisfies {
        readonly outcome: 'revocation_pending';
        readonly pendingReason:
          | 'upstream_failed'
          | 'upstream_timeout'
          | 'unsupported';
        readonly principalHash: string;
        readonly auditHmacKeyVersion: string;
      };
  const finalized = await dependencies.store.purgeOwnedConnectionAfterRevocation({
    tenantRef: request.tenantRef,
    principal: request.principal,
    connectionId: request.connectionId,
    providerInstanceId: metadata.providerInstanceId,
    state,
  });
  if (finalized !== 'ok') {
    return rejectConnectionUnavailable({
      auditLogSink: dependencies.auditLogSink,
      auditHmac: dependencies.auditHmac,
      clock: dependencies.clock,
      tenantRef: request.tenantRef,
      principal: request.principal,
      operation: 'connections.revoke',
      startedAtMs: dependencies.startedAtMs,
      floorMs: dependencies.uniformDenialFloorMs,
    });
  }
  return upstream.verified
    ? { status: 'revoked', connectionId: request.connectionId }
    : {
        status: 'revocation_pending',
        connectionId: request.connectionId,
        retryable: true,
      };
}
