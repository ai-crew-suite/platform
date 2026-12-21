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
  BrokerClock,
  ProviderOperationDeadline,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import type { OAuth2Dialect } from './dialects.js';
import { OAuth2ProviderError } from './errors.js';
import type { OAuth2HttpClient } from './http-client.js';
import { extractBoundedPath } from './path.js';
import { verifyOidcIdToken } from './jwks.js';

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function parseJson(
  bytes: Uint8Array,
): Readonly<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  const parsed = record(value);
  if (parsed === undefined) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  return parsed;
}

function canonicalAccountId(value: unknown): string {
  const candidate = typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : '';
  if (
    candidate.length === 0 ||
    candidate.length > 512 ||
    Buffer.byteLength(candidate, 'utf8') > 512
  ) {
    throw new OAuth2ProviderError('provider_identification_failed');
  }
  return candidate;
}

function assertAccountMatch(
  accountId: string,
  expected: string | undefined,
): string {
  if (expected !== undefined && accountId !== expected) {
    throw new OAuth2ProviderError('provider_account_mismatch');
  }
  return accountId;
}

function configuredDiscovery(
  config: ResolvedBrokerOAuth2ProviderInstanceConfig,
  dialect: OAuth2Dialect,
):
  | {
      readonly mode: 'none';
    }
  | {
      readonly mode: 'oidc-userinfo' | 'json-endpoint';
      readonly url: string;
      readonly accountIdPath: readonly string[];
    }
  | {
      readonly mode: 'id-token-claims';
      readonly accountIdPath: readonly string[];
      readonly idTokenPath: readonly string[];
    } {
  if (config.accountDiscovery !== undefined) {
    return config.accountDiscovery;
  }
  if (dialect.accountDiscoveryDefault === 'id-token-claims') {
    return Object.freeze({
      mode: 'id-token-claims',
      accountIdPath: Object.freeze(['sub']),
      idTokenPath: dialect.tokenPaths.idToken,
    });
  }
  return Object.freeze({ mode: 'none' });
}

/** Discovers and verifies one canonical provider account identifier. */
export async function discoverProviderAccount(input: {
  readonly config: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly dialect: OAuth2Dialect;
  readonly tokenPayload: Readonly<Record<string, unknown>>;
  readonly accessToken: string;
  readonly expectedProviderAccountId?: string;
  readonly httpClient: OAuth2HttpClient;
  readonly deadline: ProviderOperationDeadline;
  readonly clock: BrokerClock;
}): Promise<string> {
  const discovery = configuredDiscovery(input.config, input.dialect);
  if (discovery.mode === 'none') {
    if (input.expectedProviderAccountId === undefined) {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
    return canonicalAccountId(input.expectedProviderAccountId);
  }
  if (discovery.mode === 'id-token-claims') {
    const token = extractBoundedPath(
      input.tokenPayload,
      discovery.idTokenPath,
    );
    if (typeof token !== 'string' || token.length === 0) {
      throw new OAuth2ProviderError('provider_identification_failed');
    }
    const claims = await verifyOidcIdToken({
      token,
      config: input.config,
      httpClient: input.httpClient,
      deadline: input.deadline,
      clock: input.clock,
    });
    return assertAccountMatch(
      canonicalAccountId(extractBoundedPath(
        claims,
        discovery.accountIdPath,
      )),
      input.expectedProviderAccountId,
    );
  }
  const response = await input.httpClient.request({
    providerInstance: input.config,
    url: discovery.url,
    method: 'GET',
    headers: Object.freeze({
      Accept: 'application/json',
      Authorization: `Bearer ${input.accessToken}`,
    }),
    responseLimit: 'account-discovery',
    deadline: input.deadline,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new OAuth2ProviderError('upstream_request_failed');
  }
  return assertAccountMatch(
    canonicalAccountId(extractBoundedPath(
      parseJson(response.body),
      discovery.accountIdPath,
    )),
    input.expectedProviderAccountId,
  );
}
