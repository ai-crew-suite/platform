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
  assertRequiredScopeCeiling,
  encryptCredentialPayload,
  SanitizedBrokerError,
  type BrokerCredentialProviderRegistry,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import { invalidRouteRequest } from './route-errors.js';

/** Closed live or internal service credential upsert operation. */
export interface ServiceCredentialInput {
  readonly tenantRef: TenantRef;
  readonly principal: Extract<PrincipalRef, { readonly kind: 'service' }>;
  readonly providerInstanceId: string;
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
  readonly expectedGeneration?: number;
}

/** Immutable provider, storage, and KMS composition for service custody. */
export interface ServiceCredentialDependencies {
  readonly store: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
}

/** Non-secret result returned for a service create or rotation. */
export interface ServiceCredentialResult {
  readonly connectionId: string;
  readonly generation: number;
  readonly status: 'created' | 'rotated';
}

function invalidServiceRequest(): never {
  throw invalidRouteRequest('INVALID_SERVICE_CREDENTIAL_REQUEST');
}

function nonSecretConflict(): never {
  throw invalidRouteRequest('SERVICE_CREDENTIAL_GENERATION_CONFLICT');
}

/** Resolves, encrypts, and atomically upserts one service credential. */
export async function upsertServiceCredential(
  input: ServiceCredentialInput,
  dependencies: ServiceCredentialDependencies,
  signal: AbortSignal,
): Promise<ServiceCredentialResult> {
  if (
    input.principal.kind !== 'service' ||
    input.principal.servicePrincipalId.length === 0 ||
    input.principal.servicePrincipalId !==
      input.principal.servicePrincipalId.trim()
  ) {
    return invalidServiceRequest();
  }
  const instance = dependencies.providerInstances.resolve(
    input.providerInstanceId,
  );
  const provider = instance === undefined
    ? undefined
    : dependencies.providers.resolve(instance.providerType);
  if (
    instance === undefined ||
    instance.configKind !== 'broker-oauth2' ||
    instance.serviceCredential === undefined ||
    provider === undefined ||
    provider.resolveServiceCredential === undefined ||
    !instance.allowedApiOrigins.includes(input.destinationOrigin)
  ) {
    return invalidServiceRequest();
  }
  try {
    assertRequiredScopeCeiling(instance, input.requiredScopes);
  } catch {
    return invalidServiceRequest();
  }
  let lease;
  try {
    lease = await provider.resolveServiceCredential({
      tenantRef: input.tenantRef,
      principal: input.principal,
      providerInstance: instance,
      destinationOrigin: input.destinationOrigin,
      requiredScopes: input.requiredScopes,
    }, signal);
  } catch {
    throw new SanitizedBrokerError(
      'TOKEN_BROKER_SERVICE_CREDENTIAL_UNAVAILABLE',
    );
  }
  if (
    lease.accessToken.length === 0 ||
    lease.tokenType.length === 0 ||
    lease.grantedScopes.length === 0 ||
    !lease.grantedScopes.every(scope =>
      instance.allowedScopes.includes(scope) &&
      input.requiredScopes.includes(scope)
    ) ||
    !input.requiredScopes.every(scope =>
      lease.grantedScopes.includes(scope)
    ) ||
    Number.isNaN(lease.issuedAt.getTime()) ||
    Number.isNaN(lease.expiresAt.getTime())
  ) {
    return invalidServiceRequest();
  }
  const existing = await dependencies.store.getConnectionMetadataByIdentity({
    tenantRef: input.tenantRef,
    principal: input.principal,
    providerInstanceId: input.providerInstanceId,
    providerAccountId: input.principal.servicePrincipalId,
  });
  if (
    input.expectedGeneration !== undefined &&
    existing?.generation !== input.expectedGeneration
  ) {
    return nonSecretConflict();
  }
  const previousGeneration = existing?.generation ?? 0;
  const generation = previousGeneration + 1;
  const connectionId = existing?.connectionId ?? randomUUID();
  const encrypted = await encryptCredentialPayload({
    payload: {
      accessToken: lease.accessToken,
      tokenType: lease.tokenType,
      providerAccountId: input.principal.servicePrincipalId,
      issuedAt: lease.issuedAt,
      expiresAt: lease.expiresAt,
      grantedScopes: Object.freeze([...lease.grantedScopes]),
    },
    tenantRef: input.tenantRef,
    connectionId,
    principal: input.principal,
    providerInstanceId: input.providerInstanceId,
    generation,
  }, dependencies.keyProtectionProvider);
  const committed = await dependencies.store.commitServiceCredential({
    tenantRef: input.tenantRef,
    principal: input.principal,
    providerInstanceId: input.providerInstanceId,
    grantedPermissions: Object.freeze([...lease.grantedScopes]),
    encryptedCredential: encrypted,
    expectedGeneration: input.expectedGeneration ?? previousGeneration,
  });
  if (committed.status !== 'committed') return nonSecretConflict();
  if (
    committed.connectionId !== connectionId ||
    committed.generation !== generation
  ) {
    return invalidServiceRequest();
  }
  return Object.freeze({
    connectionId,
    generation,
    status: existing === undefined ? 'created' : 'rotated',
  });
}
