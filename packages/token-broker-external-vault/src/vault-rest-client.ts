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
  ExternalJsonHttpClient,
  ExternalJsonHttpError,
  TokenBrokerClientError,
  type ExternalJsonHttpResponse,
} from '@ai-crew-suite/token-broker-client';
import type { AccessLossReason } from '@ai-crew-suite/workflow-core';
import {
  type ValidatedVaultExternalBrokerConfig,
  vaultEndpoint,
} from './config.js';

/** Sanitized pre-dispatch result for unavailable or inaccessible Vault access. */
export type VaultRestFetchResult =
  | {
      readonly status: 'response';
      readonly response: ExternalJsonHttpResponse;
    }
  | {
      readonly status: 'denied';
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
    };

interface UnknownRecord extends Readonly<Record<string, unknown>> {}

const RESPONSE_KEYS = [
  'request_id',
  'lease_id',
  'renewable',
  'lease_duration',
  'data',
  'wrap_info',
  'warnings',
  'auth',
  'mount_type',
];
const AUTH_KEYS = [
  'client_token',
  'accessor',
  'policies',
  'token_policies',
  'identity_policies',
  'metadata',
  'lease_duration',
  'renewable',
  'entity_id',
  'token_type',
  'orphan',
  'mfa_requirement',
];

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closedRecord(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
): UnknownRecord | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(key => typeof key !== 'string' || !allowed.includes(key)) ||
    required.some(key => !Object.hasOwn(value, key))
  ) {
    return undefined;
  }
  return value;
}

function boundedSecret(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 16_384 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

function clientError(
  code:
    | 'TOKEN_BROKER_CONFIG_INVALID'
    | 'TOKEN_BROKER_REQUEST_ABORTED'
    | 'TOKEN_BROKER_REQUEST_TIMEOUT'
    | 'TOKEN_BROKER_RESPONSE_TOO_LARGE'
    | 'TOKEN_BROKER_RESPONSE_MALFORMED'
    | 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE',
): TokenBrokerClientError {
  return new TokenBrokerClientError(code);
}

function translateTransportError(error: unknown): never {
  if (!(error instanceof ExternalJsonHttpError)) throw error;
  switch (error.code) {
    case 'EXTERNAL_HTTP_CONFIG_INVALID':
      throw clientError('TOKEN_BROKER_CONFIG_INVALID');
    case 'EXTERNAL_HTTP_REQUEST_ABORTED':
      throw clientError('TOKEN_BROKER_REQUEST_ABORTED');
    case 'EXTERNAL_HTTP_REQUEST_TIMEOUT':
      throw clientError('TOKEN_BROKER_REQUEST_TIMEOUT');
    case 'EXTERNAL_HTTP_RESPONSE_TOO_LARGE':
      throw clientError('TOKEN_BROKER_RESPONSE_TOO_LARGE');
    case 'EXTERNAL_HTTP_RESPONSE_MALFORMED':
      throw clientError('TOKEN_BROKER_RESPONSE_MALFORMED');
    case 'EXTERNAL_HTTP_UPSTREAM_UNAVAILABLE':
      throw clientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
  }
}

function errorMessages(value: unknown): readonly string[] | undefined {
  const errorRecord = closedRecord(value, ['errors'], ['errors']);
  const errors = errorRecord?.['errors'];
  if (!Array.isArray(errors) || errors.length === 0 || errors.length > 32) {
    return undefined;
  }
  const parsed: string[] = [];
  for (const entry of errors) {
    const message = boundedSecret(entry);
    if (message === undefined) return undefined;
    parsed.push(message.toLowerCase());
  }
  return Object.freeze(parsed);
}

/** Classifies a Vault status without exposing raw upstream diagnostics. */
export function classifyVaultResponse(
  response: ExternalJsonHttpResponse,
): VaultRestFetchResult {
  const messages =
    response.status >= 200 && response.status < 300
      ? undefined
      : errorMessages(response.value);
  if (
    messages?.some(message =>
      message.includes('token expired') ||
      message.includes('lease not found') ||
      message.includes('credential expired')
    )
  ) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'expired_no_refresh',
    });
  }
  if (
    messages?.some(message =>
      message.includes('token revoked') ||
      message.includes('lease revoked') ||
      message.includes('credential revoked')
    )
  ) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'upstream_revoked',
    });
  }
  if (
    response.status === 401 ||
    response.status === 403 ||
    response.status === 404
  ) {
    if (messages === undefined) {
      throw clientError('TOKEN_BROKER_RESPONSE_MALFORMED');
    }
    return Object.freeze({ status: 'denied' });
  }
  if (response.status >= 200 && response.status < 300) {
    return Object.freeze({ status: 'response', response });
  }
  if (messages === undefined) {
    if (response.status >= 500) {
      throw clientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
    }
    throw clientError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  if (response.status === 409) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'upstream_revoked',
    });
  }
  if (response.status === 429 || response.status >= 500) {
    throw clientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
  }
  throw clientError('TOKEN_BROKER_RESPONSE_MALFORMED');
}

function parseAppRoleToken(
  value: unknown,
  maxTtlSeconds: number,
): string | undefined {
  const response = closedRecord(value, RESPONSE_KEYS, ['auth']);
  const auth = response
    ? closedRecord(response['auth'], AUTH_KEYS, ['client_token', 'lease_duration'])
    : undefined;
  const token = auth ? boundedSecret(auth['client_token']) : undefined;
  const duration = auth?.['lease_duration'];
  if (
    token === undefined ||
    typeof duration !== 'number' ||
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    duration > maxTtlSeconds
  ) {
    return undefined;
  }
  return token;
}

function secretEndpoints(
  config: ValidatedVaultExternalBrokerConfig,
): readonly string[] {
  const endpoints = config.mappings.map(mapping =>
    mapping.kind === 'kv-v2'
      ? vaultEndpoint(config, `${mapping.mount}/data/${mapping.path}`)
      : vaultEndpoint(config, `${mapping.mount}/creds/${mapping.role}`)
  );
  if (config.auth.mode === 'approle') {
    endpoints.push(
      vaultEndpoint(config, `auth/${config.auth.mount}/login`),
    );
  }
  return Object.freeze([...new Set(endpoints)]);
}

function requestHeaders(
  config: ValidatedVaultExternalBrokerConfig,
  token: string | undefined,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  if (token !== undefined) result['x-vault-token'] = token;
  if (config.namespace !== undefined) {
    result['x-vault-namespace'] = config.namespace;
  }
  return Object.freeze(result);
}

async function requestToken(
  client: ExternalJsonHttpClient,
  config: ValidatedVaultExternalBrokerConfig,
  signal: AbortSignal,
): Promise<
  | { readonly status: 'token'; readonly token: string }
  | Exclude<VaultRestFetchResult, { readonly status: 'response' }>
> {
  if (config.auth.mode === 'token') {
    return Object.freeze({ status: 'token', token: config.auth.token });
  }
  if (config.auth.mode === 'injected-workload') {
    const token = boundedSecret(await config.auth.tokenProvider());
    if (token === undefined) {
      throw clientError('TOKEN_BROKER_CONFIG_INVALID');
    }
    return Object.freeze({ status: 'token', token });
  }
  const endpoint = vaultEndpoint(config, `auth/${config.auth.mount}/login`);
  let response: ExternalJsonHttpResponse;
  try {
    response = await client.requestJson({
      endpoint,
      method: 'POST',
      headers: requestHeaders(config, undefined),
      body: {
        role_id: config.auth.roleId,
        secret_id: config.auth.secretId,
      },
      signal,
    });
  } catch (error) {
    return translateTransportError(error);
  }
  const classified = classifyVaultResponse(response);
  if (classified.status !== 'response') return classified;
  const token = parseAppRoleToken(
    classified.response.value,
    config.maxCredentialTtlSeconds,
  );
  if (token === undefined) {
    throw clientError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  return Object.freeze({ status: 'token', token });
}

/** Bounded REST transport for one exact operator-mapped Vault secret fetch. */
export class VaultRestClient {
  private readonly transport: ExternalJsonHttpClient;

  /** Constructs a transport that can call only startup-frozen endpoints. */
  public constructor(
    private readonly config: ValidatedVaultExternalBrokerConfig,
  ) {
    this.transport = new ExternalJsonHttpClient({
      allowedEndpoints: secretEndpoints(config),
      timeoutMs: config.timeoutMs,
      maxResponseBytes: config.maxResponseBytes,
      allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp,
      ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
      ...(config.dnsResolutionPolicy === undefined
        ? {}
        : { dnsResolutionPolicy: config.dnsResolutionPolicy }),
      ...(config.resolvedAddressPolicy === undefined
        ? {}
        : { resolvedAddressPolicy: config.resolvedAddressPolicy }),
    });
  }

  /** Fetches exactly one mapped secret after acquiring the configured identity. */
  public async fetch(
    endpoint: string,
    signal: AbortSignal,
  ): Promise<VaultRestFetchResult> {
    const tokenResult = await requestToken(this.transport, this.config, signal);
    if (tokenResult.status !== 'token') return tokenResult;
    let response: ExternalJsonHttpResponse;
    try {
      response = await this.transport.requestJson({
        endpoint,
        method: 'GET',
        headers: requestHeaders(this.config, tokenResult.token),
        signal,
      });
    } catch (error) {
      return translateTransportError(error);
    }
    return classifyVaultResponse(response);
  }
}
