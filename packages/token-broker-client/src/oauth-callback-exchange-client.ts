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
import type { OAuthCallbackExchangeResult } from '@ai-crew-suite/workflow-core';
import {
  protocolError,
  TokenBrokerClientError,
  unavailableError,
  oauthInputError,
} from './errors.js';
import {
  HardenedHttpClient,
  type HardenedHttpClientConfig,
} from './outbound-http.js';
import {
  exactRecord,
  hasControlCharacter,
  integerValue,
  parseSafeHttpUrl,
  stringArray,
  stringValue,
} from './validation.js';

/** Workload-private OAuth callback exchange payload. */
export interface OAuthCallbackExchangeRequest {
  readonly tenantId: string;
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly consentId: string;
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expectedProviderAccountId: string;
}

function validRequest(input: OAuthCallbackExchangeRequest): boolean {
  const printableCode = /^[\u0020-\u007e]+$/u.test(input.authorizationCode);
  const redirect = parseSafeHttpUrl(input.redirectUri, true, false);
  const boundedIdentity = (value: string): boolean =>
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !hasControlCharacter(value);
  return Object.keys(input).length === 8 &&
    boundedIdentity(input.tenantId) &&
    boundedIdentity(input.principalId) &&
    (input.principalId.startsWith('user:') ||
      input.principalId.startsWith('service:')) &&
    boundedIdentity(input.providerInstanceId) &&
    boundedIdentity(input.consentId) &&
    input.authorizationCode.length >= 1 &&
    input.authorizationCode.length <= 2_048 &&
    printableCode &&
    input.codeVerifier.length >= 43 &&
    input.codeVerifier.length <= 128 &&
    /^[A-Za-z0-9._~-]+$/u.test(input.codeVerifier) &&
    Boolean(redirect) &&
    boundedIdentity(input.expectedProviderAccountId);
}

function parseCompleted(value: unknown): OAuthCallbackExchangeResult | undefined {
  const record = exactRecord(value, [
    'status',
    'connectionId',
    'providerInstanceId',
    'generation',
    'grantedScopes',
  ]);
  if (!record) return undefined;
  const connectionId = stringValue(record['connectionId']);
  const providerInstanceId = stringValue(record['providerInstanceId']);
  const generation = integerValue(record['generation']);
  const grantedScopes = stringArray(record['grantedScopes']);
  if (
    record['status'] !== 'completed' ||
    !connectionId?.trim() ||
    !providerInstanceId?.trim() ||
    generation === undefined ||
    generation < 1 ||
    !grantedScopes ||
    grantedScopes.length === 0 ||
    grantedScopes.some(scope => scope.trim().length === 0)
  ) {
    return undefined;
  }
  return {
    status: 'completed',
    connectionId,
    providerInstanceId,
    generation,
    grantedScopes: Object.freeze([...grantedScopes]),
  };
}

function parseDenied(value: unknown): OAuthCallbackExchangeResult | undefined {
  const record = exactRecord(value, ['status', 'reason']);
  return record?.['status'] === 'denied' &&
    record['reason'] === 'oauth_callback_denied'
    ? { status: 'denied', reason: 'oauth_callback_denied' }
    : undefined;
}

/** Broker-side callback exchange transport with no route-owned state behavior. */
export class OAuthCallbackExchangeClient {
  private readonly transport: HardenedHttpClient;

  public constructor(config: HardenedHttpClientConfig) {
    this.transport = new HardenedHttpClient(config);
  }

  /** Exchanges one claimed OAuth callback for non-secret metadata. */
  public async exchangeCallback(
    input: OAuthCallbackExchangeRequest,
    signal: AbortSignal,
  ): Promise<OAuthCallbackExchangeResult> {
    if (!validRequest(input)) {
      throw oauthInputError();
    }
    const response = await this.transport.requestJson({
      path: '/internal/v1/oauth/exchange-callback',
      method: 'POST',
      body: input,
      signal,
    });
    if (response.status >= 500) {
      throw unavailableError(response.status);
    }
    if (response.status === 200) {
      const completed = parseCompleted(response.value);
      if (completed) return completed;
      throw protocolError(200);
    }
    if (response.status === 403) {
      const denied = parseDenied(response.value);
      if (denied) return denied;
      throw protocolError(403);
    }
    if (response.status === 409) {
      const record = exactRecord(response.value, ['code']);
      if (record?.['code'] === 'exchange_in_progress') {
        throw new TokenBrokerClientError(
          'TOKEN_BROKER_PROTOCOL_MISMATCH',
          409,
        );
      }
      throw protocolError(409);
    }
    throw protocolError(response.status);
  }
}
