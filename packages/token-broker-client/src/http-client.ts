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
  assertValidCredentialIntent,
  type AccessLossReason,
  type CredentialIntent,
  type CredentialLease,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type {
  ExternalSecretResolver,
  TokenBrokerWireLease,
} from './contracts.js';
import {
  TokenBrokerClientError,
  unavailableError,
} from './errors.js';
import { rehydrateCredentialLease } from './lease-rehydration.js';
import {
  HardenedHttpClient,
  type HardenedHttpClientConfig,
} from './outbound-http.js';
import {
  exactRecord,
  stringValue,
} from './validation.js';

/** Backward-compatible name for the shared hardened transport configuration. */
export type TokenBrokerClientConfig = HardenedHttpClientConfig;

const ACCESS_LOSS_REASONS: readonly AccessLossReason[] = [
  'expired_no_refresh',
  'refresh_rejected',
  'grant_revoked',
  'consent_expired',
  'provider_account_mismatch',
  'upstream_revoked',
  'scopes_downgraded',
  'insufficient_permission',
  'user_disconnected',
  'admin_revoked',
  'security_revoked',
];

type CredentialDenialReason = Extract<
  CredentialLease,
  { readonly status: 'denied' }
>['reason'];

const DENIAL_REASONS: readonly CredentialDenialReason[] = [
  'connection_unavailable',
  'tenant_mismatch',
  'binding_mismatch',
  'standing_not_permitted',
  'destination_not_bound',
];

function isAccessLossReason(
  value: unknown,
): value is AccessLossReason {
  if (typeof value !== 'string') return false;
  return ACCESS_LOSS_REASONS.some(reason => reason === value);
}

function isDenialReason(
  value: unknown,
): value is CredentialDenialReason {
  if (typeof value !== 'string') return false;
  return DENIAL_REASONS.some(reason => reason === value);
}

function parseWireLease(value: unknown): TokenBrokerWireLease | undefined {
  const record = exactRecord(value, [
    'protocolVersion',
    'issuedAtUtc',
    'expiresAtUtc',
    'accessToken',
    'tokenType',
    'destinationOrigin',
    'grantedScopes',
  ]);
  if (!record) return undefined;
  const protocolVersion = stringValue(record['protocolVersion']);
  const issuedAtUtc = stringValue(record['issuedAtUtc']);
  const expiresAtUtc = stringValue(record['expiresAtUtc']);
  const accessToken = stringValue(record['accessToken']);
  const tokenType = stringValue(record['tokenType']);
  const destinationOrigin = stringValue(record['destinationOrigin']);
  const scopes = record['grantedScopes'];
  if (
    protocolVersion === undefined ||
    issuedAtUtc === undefined ||
    expiresAtUtc === undefined ||
    accessToken === undefined ||
    tokenType === undefined ||
    destinationOrigin === undefined ||
    !Array.isArray(scopes)
  ) {
    return undefined;
  }
  const grantedScopes: string[] = [];
  for (const scope of scopes) {
    if (typeof scope !== 'string') return undefined;
    grantedScopes.push(scope);
  }
  return {
    protocolVersion,
    issuedAtUtc,
    expiresAtUtc,
    accessToken,
    tokenType,
    destinationOrigin,
    grantedScopes: [...grantedScopes],
  };
}

function parseGrant(value: unknown): CredentialLease | undefined {
  const response = exactRecord(value, ['status', 'lease']);
  if (!response || response['status'] !== 'granted') return undefined;
  const wire = parseWireLease(response['lease']);
  return wire ? rehydrateCredentialLease(wire) : undefined;
}

function parseDenied(value: unknown): CredentialLease | undefined {
  const response = exactRecord(value, ['status', 'reason']);
  if (
    !response ||
    response['status'] !== 'denied' ||
    !isDenialReason(response['reason'])
  ) {
    return undefined;
  }
  return {
    status: 'denied',
    reason: response['reason'],
  };
}

function parseAccessLoss(value: unknown): CredentialLease | undefined {
  const response = exactRecord(value, ['status', 'reason', 'connectionId']);
  if (
    !response ||
    response['status'] !== 'access_lost' ||
    !isAccessLossReason(response['reason']) ||
    typeof response['connectionId'] !== 'string' ||
    response['connectionId'].trim().length === 0
  ) {
    return undefined;
  }
  const reason = response['reason'];
  return {
    status: 'access_lost',
    reason,
    connectionId: response['connectionId'],
  };
}

/** Isolated broker exchange client using the closed wire rehydration boundary. */
export class HttpTokenBrokerClient implements TokenBroker, ExternalSecretResolver {
  private readonly transport: HardenedHttpClient;

  public constructor(config: TokenBrokerClientConfig) {
    this.transport = new HardenedHttpClient(config);
  }

  /** Acquires one validated short-lived runtime credential lease. */
  public async acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    assertValidCredentialIntent(intent);
    const response = await this.transport.requestJson({
      path: '/internal/v1/tokens/exchange',
      method: 'POST',
      body: intent,
      signal,
    });
    if (response.status === 503) {
      throw unavailableError(503);
    }
    if (response.status === 200) {
      const result = parseGrant(response.value);
      if (result) return result;
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_PROTOCOL_MISMATCH',
        200,
      );
    }
    if (response.status === 404) {
      const result = parseDenied(response.value);
      if (result) return result;
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_PROTOCOL_MISMATCH',
        404,
      );
    }
    if (response.status === 409) {
      const result = parseAccessLoss(response.value);
      if (result) return result;
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_PROTOCOL_MISMATCH',
        409,
      );
    }
    if (response.status >= 500) {
      throw unavailableError(response.status);
    }
    throw new TokenBrokerClientError(
      'TOKEN_BROKER_PROTOCOL_MISMATCH',
      response.status,
    );
  }

  /** Provides the external-resolver spelling for the versioned bundle. */
  public resolve(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    return this.acquire(intent, signal);
  }
}
