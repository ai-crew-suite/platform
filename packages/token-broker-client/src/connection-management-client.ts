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
  ConnectionListResult,
  ConnectionSummary,
  ConnectionUnavailableResult,
  PrincipalRef,
  RevocationResult,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { ConnectionManagementPort } from './contracts.js';
import { protocolError, unavailableError } from './errors.js';
import {
  HardenedHttpClient,
  type HardenedHttpClientConfig,
} from './outbound-http.js';
import {
  canonicalDate,
  exactRecord,
  isConnectionStatus,
  stringArray,
  stringValue,
  unknownArray,
} from './validation.js';

function parseUnavailable(
  value: unknown,
): ConnectionUnavailableResult | undefined {
  const record = exactRecord(value, ['status', 'reason']);
  return record?.['status'] === 'denied' &&
    record['reason'] === 'connection_unavailable'
    ? { status: 'denied', reason: 'connection_unavailable' }
    : undefined;
}

function parseSummary(value: unknown): ConnectionSummary | undefined {
  const record = exactRecord(value, [
    'connectionId',
    'providerInstanceId',
    'standing',
    'status',
    'providerAccountDisplay',
    'grantedScopes',
    'lastUsedAtUtc',
  ]);
  if (!record) return undefined;
  const connectionId = stringValue(record['connectionId']);
  const providerInstanceId = stringValue(record['providerInstanceId']);
  const providerAccountDisplay = stringValue(record['providerAccountDisplay']);
  const lastUsedAtUtc = stringValue(record['lastUsedAtUtc']);
  const grantedScopes = stringArray(record['grantedScopes']);
  if (
    !connectionId?.trim() ||
    !providerInstanceId?.trim() ||
    providerAccountDisplay === undefined ||
    providerAccountDisplay.trim().length === 0 ||
    !lastUsedAtUtc ||
    !canonicalDate(lastUsedAtUtc) ||
    !grantedScopes ||
    grantedScopes.some(scope => scope.trim().length === 0) ||
    !isConnectionStatus(record['status']) ||
    (
      record['standing'] !== 'user' &&
      record['standing'] !== 'service' &&
      record['standing'] !== 'service+actor'
    )
  ) {
    return undefined;
  }
  return {
    connectionId,
    providerInstanceId,
    standing: record['standing'],
    status: record['status'],
    providerAccountDisplay: providerAccountDisplay,
    grantedScopes: Object.freeze([...grantedScopes]),
    lastUsedAtUtc,
  };
}

/** Client for the principal-owned list and revoke connection capabilities. */
export class ConnectionManagementClient implements ConnectionManagementPort {
  private readonly transport: HardenedHttpClient;

  public constructor(config: HardenedHttpClientConfig) {
    this.transport = new HardenedHttpClient(config);
  }

  /** Lists complete non-secret owned connection summaries. */
  public async listConnections(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
    },
    signal: AbortSignal,
  ): Promise<ConnectionListResult> {
    const response = await this.transport.requestJson({
      path: '/internal/v1/connections/list',
      method: 'POST',
      body: input,
      signal,
    });
    if (response.status === 404) {
      const denied = parseUnavailable(response.value);
      if (denied) return denied;
      throw protocolError(404);
    }
    if (response.status >= 500) {
      throw unavailableError(response.status);
    }
    if (response.status !== 200) {
      throw protocolError(response.status);
    }
    const record = exactRecord(response.value, ['connections']);
    const values = record ? unknownArray(record['connections']) : undefined;
    if (!values) throw protocolError(200);
    const connections: ConnectionSummary[] = [];
    for (const value of values) {
      const summary = parseSummary(value);
      if (!summary) throw protocolError(200);
      connections.push(summary);
    }
    return {
      connections: Object.freeze(connections),
    };
  }

  /** Revokes one owned connection while retaining pending completion semantics. */
  public async revokeConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
    },
    signal: AbortSignal,
  ): Promise<RevocationResult> {
    const response = await this.transport.requestJson({
      path: '/internal/v1/connections/revoke',
      method: 'POST',
      body: input,
      signal,
    });
    if (response.status === 404) {
      const denied = parseUnavailable(response.value);
      if (denied) return denied;
      throw protocolError(404);
    }
    if (response.status >= 500) {
      throw unavailableError(response.status);
    }
    if (response.status === 200) {
      const record = exactRecord(response.value, ['status', 'connectionId']);
      if (
        record?.['status'] === 'revoked' &&
        typeof record['connectionId'] === 'string' &&
        record['connectionId'] === input.connectionId
      ) {
        return {
          status: 'revoked',
          connectionId: record['connectionId'],
        };
      }
      throw protocolError(200);
    }
    if (response.status === 202) {
      const record = exactRecord(response.value, [
        'status',
        'connectionId',
        'retryable',
      ]);
      if (
        record?.['status'] === 'revocation_pending' &&
        record['retryable'] === true &&
        typeof record['connectionId'] === 'string' &&
        record['connectionId'] === input.connectionId
      ) {
        return {
          status: 'revocation_pending',
          connectionId: record['connectionId'],
          retryable: true,
        };
      }
      throw protocolError(202);
    }
    throw protocolError(response.status);
  }
}
