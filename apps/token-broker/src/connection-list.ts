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
  CredentialStore,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type ConnectionSummary,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import { invalidRouteRequest } from './route-errors.js';

export interface ConnectionListRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function principal(value: unknown): PrincipalRef | undefined {
  if (!record(value) || Object.keys(value).length < 2 || Object.keys(value).length > 2) {
    return undefined;
  }
  if (
    value['kind'] === 'user' &&
    typeof value['entityRef'] === 'string' &&
    value['entityRef'].trim().length > 0
  ) {
    return { kind: 'user', entityRef: value['entityRef'] };
  }
  if (
    value['kind'] === 'service' &&
    typeof value['servicePrincipalId'] === 'string' &&
    value['servicePrincipalId'].trim().length > 0
  ) {
    return {
      kind: 'service',
      servicePrincipalId: value['servicePrincipalId'],
    };
  }
  return undefined;
}

/** Validates the exact two-field P0 list request. */
export function parseConnectionListRequest(
  value: unknown,
): ConnectionListRequest {
  if (!record(value)) throw invalidRouteRequest('INVALID_CONNECTION_LIST');
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== 'principal' || keys[1] !== 'tenantRef') {
    throw invalidRouteRequest('INVALID_CONNECTION_LIST');
  }
  const parsedPrincipal = principal(value['principal']);
  if (
    typeof value['tenantRef'] !== 'string' ||
    value['tenantRef'].length === 0 ||
    value['tenantRef'].length > 256 ||
    value['tenantRef'] !== value['tenantRef'].trim() ||
    !parsedPrincipal
  ) {
    throw invalidRouteRequest('INVALID_CONNECTION_LIST');
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(value['tenantRef']);
  } catch {
    throw invalidRouteRequest('INVALID_CONNECTION_LIST');
  }
  return Object.freeze({ tenantRef, principal: parsedPrincipal });
}

/** Masks a provider account to a bounded display-safe prefix plus an ellipsis. */
export function maskProviderAccountId(value: string | undefined): string {
  if (value === undefined || value.length <= 17) return '…';
  let visible = '';
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && code >= 0x20 && code <= 0x7e) {
      visible += character;
      if (visible.length === 17) break;
    }
  }
  return `${visible}…`;
}

/** Loads and projects owner-scoped connection metadata. */
export async function listOwnedConnectionSummaries(
  store: CredentialStore,
  request: ConnectionListRequest,
): Promise<readonly ConnectionSummary[]> {
  if (!store.listOwnedConnectionSummaries) {
    throw new TypeError('Connection list storage is unavailable');
  }
  const rows = await store.listOwnedConnectionSummaries(
    request.tenantRef,
    request.principal,
  );
  return Object.freeze(rows.map(row => {
    if (row.principalKind !== request.principal.kind) {
      throw new TypeError('Connection list storage identity mismatch');
    }
    const parsedTimestamp = new Date(row.lastUsedAtUtc);
    if (Number.isNaN(parsedTimestamp.getTime())) {
      throw new TypeError('Connection list timestamp is invalid');
    }
    return Object.freeze({
      connectionId: row.connectionId,
      providerInstanceId: row.providerInstanceId,
      standing: row.principalKind,
      status: row.status,
      providerAccountDisplay: maskProviderAccountId(row.providerAccountId),
      grantedScopes: Object.freeze([...row.grantedPermissions]),
      lastUsedAtUtc: parsedTimestamp.toISOString(),
    });
  }));
}
