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
  CapabilityDescriptor,
  ConnectionBindingMetadata,
  ConnectionStatus,
  PrincipalRef,
  RunIdentity,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  ConnectionBindingPort,
} from '@ai-crew-suite/token-broker-client';
import {
  TokenBrokerClientError,
} from '@ai-crew-suite/token-broker-client';
import { standingKind } from '@ai-crew-suite/workflow-core';

/** Authoritative, non-secret connection lookup used at run admission. */
export interface ConnectionLookupPort {
  listForPrincipal(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly connectionIds?: readonly string[];
  }): Promise<readonly ConnectionBindingMetadata[]>;
}

/** Server-side capability catalog view required to distinguish user standing. */
export interface CapabilityStandingCatalogPort {
  get(capabilityId: string): Pick<CapabilityDescriptor, 'supportedStandings'> | undefined;
}

/** Failure raised when trusted connection or capability metadata cannot bind a run. */
export class ConnectionBindingResolutionError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    readonly code: string,
  ) {
    super(code);
    this.name = 'ConnectionBindingResolutionError';
  }
}

const RECONNECTABLE_STATUSES = new Set<ConnectionStatus>([
  'connected',
  'insufficient_permission',
  'expired',
  'reconnect_required',
]);

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind && (left.kind === 'user'
    ? right.kind === 'user' && left.entityRef === right.entityRef
    : right.kind === 'service' &&
      left.servicePrincipalId === right.servicePrincipalId);
}

/** Adapts the P1 singular binding transport into the run-admission lookup port. */
export function createTokenBrokerConnectionLookup(
  client: ConnectionBindingPort,
): ConnectionLookupPort {
  return {
    async listForPrincipal(input) {
      if (!input.connectionIds || input.connectionIds.length === 0) {
        throw new ConnectionBindingResolutionError(
          404,
          'CONNECTION_NOT_FOUND',
        );
      }
      try {
        const result = await client.lookupConnection({
          tenantRef: input.tenantRef,
          principal: input.principal,
          connectionIds: input.connectionIds,
        }, new AbortController().signal);
        if (result.status === 'denied') {
          throw new ConnectionBindingResolutionError(
            404,
            'CONNECTION_NOT_FOUND',
          );
        }
        return [result];
      } catch (error) {
        if (error instanceof ConnectionBindingResolutionError) throw error;
        if (error instanceof TokenBrokerClientError) {
          throw new ConnectionBindingResolutionError(
            503,
            'CONNECTION_LOOKUP_UNAVAILABLE',
          );
        }
        throw new ConnectionBindingResolutionError(503, 'CONNECTION_LOOKUP_UNAVAILABLE');
      }
    },
  };
}

/** Parses caller-selected connection IDs as lookup keys, never as authority. */
export function parseConnectionIds(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    !value.every(id => typeof id === 'string' && id.trim().length > 0) ||
    new Set(value).size !== value.length
  ) {
    throw new ConnectionBindingResolutionError(400, 'INVALID_CONNECTION_IDS');
  }
  return Object.freeze([...value]);
}

/** Adds trusted, reconnectable user connection references to an immutable run identity. */
export async function resolveRunConnectionBindings(input: {
  readonly identity: RunIdentity;
  readonly requiredCapabilities: readonly string[];
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionIds?: readonly string[];
  readonly capabilityCatalog?: CapabilityStandingCatalogPort;
  readonly connectionLookup?: ConnectionLookupPort;
}): Promise<RunIdentity> {
  let requiresUserConnection = false;
  for (const capabilityId of input.requiredCapabilities) {
    if (!input.capabilityCatalog) {
      throw new ConnectionBindingResolutionError(503, 'CAPABILITY_CATALOG_UNAVAILABLE');
    }
    const descriptor = input.capabilityCatalog.get(capabilityId);
    if (!descriptor) {
      throw new ConnectionBindingResolutionError(409, 'REQUIRED_CAPABILITY_UNAVAILABLE');
    }
    if (descriptor.supportedStandings.some(standing => standingKind(standing) === 'user')) {
      requiresUserConnection = true;
    }
  }

  if (
    !requiresUserConnection &&
    (input.connectionIds === undefined || input.connectionIds.length === 0)
  ) {
    return Object.freeze({
      ...input.identity,
      connectionBindings: Object.freeze([]),
    });
  }
  if (requiresUserConnection && input.principal.kind !== 'user') {
    throw new ConnectionBindingResolutionError(403, 'USER_CONNECTION_REQUIRED');
  }
  if (!input.connectionLookup) {
    throw new ConnectionBindingResolutionError(503, 'CONNECTION_LOOKUP_UNAVAILABLE');
  }

  const connections = await input.connectionLookup.listForPrincipal({
    tenantRef: input.tenantRef,
    principal: input.principal,
    ...(input.connectionIds ? { connectionIds: input.connectionIds } : {}),
  });
  const unique: ConnectionBindingMetadata[] = [];
  for (const connection of connections) {
    if (
      connection.tenantRef !== input.tenantRef ||
      !samePrincipal(connection.principal, input.principal) ||
      !connection.connectionId.trim() ||
      !connection.providerInstanceId.trim() ||
      unique.some(existing => existing.connectionId === connection.connectionId)
    ) {
      throw new ConnectionBindingResolutionError(503, 'CONNECTION_LOOKUP_UNAVAILABLE');
    }
    unique.push(connection);
  }

  if (
    input.connectionIds &&
    input.connectionIds.some(
      connectionId => !unique.some(connection => connection.connectionId === connectionId),
    )
  ) {
    throw new ConnectionBindingResolutionError(404, 'CONNECTION_NOT_FOUND');
  }
  const selected = unique;
  if (selected.some(connection => !RECONNECTABLE_STATUSES.has(connection.status))) {
    throw new ConnectionBindingResolutionError(403, 'CONNECTION_NOT_ACTIVE');
  }
  if (requiresUserConnection && selected.length === 0) {
    throw new ConnectionBindingResolutionError(403, 'USER_CONNECTION_REQUIRED');
  }

  const connectionBindings = selected.map(connection => Object.freeze({
    connectionId: connection.connectionId,
    providerInstanceId: connection.providerInstanceId,
    standing: input.principal.kind === 'user'
      ? 'user'
      : 'service',
  }));
  return Object.freeze({
    ...input.identity,
    connectionBindings: Object.freeze(connectionBindings),
  });
}
