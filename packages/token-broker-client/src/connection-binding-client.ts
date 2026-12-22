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
  ConnectionUnavailableResult,
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  ConnectionBindingMetadata,
  ConnectionBindingPort,
} from './contracts.js';
import { protocolError, unavailableError } from './errors.js';
import {
  HardenedHttpClient,
  type HardenedHttpClientConfig,
} from './outbound-http.js';
import {
  exactRecord,
  isConnectionStatus,
  principalFromUnknown,
  samePrincipal,
  stringValue,
  tenantValue,
} from './validation.js';

function parseUnavailable(
  value: unknown,
): ConnectionUnavailableResult | undefined {
  const record = exactRecord(value, ['status', 'reason']);
  if (
    record?.['status'] === 'denied' &&
    record['reason'] === 'connection_unavailable'
  ) {
    return {
      status: 'denied',
      reason: 'connection_unavailable',
    };
  }
  return undefined;
}

function parseBinding(
  value: unknown,
): ConnectionBindingMetadata | undefined {
  const record = exactRecord(value, [
    'connectionId',
    'tenantRef',
    'principal',
    'providerInstanceId',
    'status',
  ]);
  if (!record) return undefined;
  const connectionId = stringValue(record['connectionId']);
  const tenantRef = tenantValue(record['tenantRef']);
  const principal = principalFromUnknown(record['principal']);
  const providerInstanceId = stringValue(record['providerInstanceId']);
  if (
    !connectionId?.trim() ||
    !tenantRef ||
    !principal ||
    !providerInstanceId?.trim() ||
    !isConnectionStatus(record['status'])
  ) {
    return undefined;
  }
  return {
    connectionId,
    tenantRef,
    principal,
    providerInstanceId,
    status: record['status'],
  };
}

function validateConnectionIds(ids: readonly string[]): boolean {
  return ids.length > 0 &&
    ids.every(id => typeof id === 'string' && id.trim().length > 0) &&
    new Set(ids).size === ids.length;
}

/** Client for run-admission connection lookup and reauthentication verification. */
export class ConnectionBindingClient implements ConnectionBindingPort {
  private readonly transport: HardenedHttpClient;

  public constructor(config: HardenedHttpClientConfig) {
    this.transport = new HardenedHttpClient(config);
  }

  /** Looks up one authoritative binding projection for the supplied owner. */
  public async lookupConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionIds: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ConnectionBindingMetadata | ConnectionUnavailableResult> {
    if (!validateConnectionIds(input.connectionIds)) {
      throw protocolError(400);
    }
    const response = await this.transport.requestJson({
      path: '/internal/v1/connections/lookup',
      method: 'POST',
      body: {
        tenantRef: input.tenantRef,
        principal: input.principal,
        connectionIds: input.connectionIds,
      },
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
    const binding = parseBinding(response.value);
    if (
      !binding ||
      binding.tenantRef !== input.tenantRef ||
      !samePrincipal(binding.principal, input.principal) ||
      !input.connectionIds.includes(binding.connectionId)
    ) {
      throw protocolError(200);
    }
    return binding;
  }

  /** Verifies a previously admitted binding and live reauthentication outcome. */
  public async verifyReauth(
    input: {
      readonly runId: string;
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
      readonly consentRef: string;
      readonly providerInstanceId: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly outcome:
      | 'verified'
      | 'not_completed'
      | 'access_revoked'
      | 'account_mismatch';
  }> {
    const response = await this.transport.requestJson({
      path: '/internal/v1/connections/verify-reauth',
      method: 'POST',
      body: input,
      signal,
    });
    if (response.status >= 500) {
      throw unavailableError(response.status);
    }
    const record = exactRecord(response.value, ['outcome']);
    if (response.status === 403) {
      if (record?.['outcome'] === 'access_revoked') {
        return { outcome: 'access_revoked' };
      }
      throw protocolError(403);
    }
    if (
      response.status !== 200 ||
      !record ||
      (
        record['outcome'] !== 'verified' &&
        record['outcome'] !== 'not_completed' &&
        record['outcome'] !== 'account_mismatch'
      )
    ) {
      throw protocolError(response.status);
    }
    return { outcome: record['outcome'] };
  }
}
