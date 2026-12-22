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
  rehydrateCredentialLease,
  TokenBrokerClientError,
  type ExternalJsonHttpResponse,
  type ExternalSecretResolver,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import {
  assertValidCredentialIntent,
  type CredentialIntent,
  type CredentialLease,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type { ParsedOidcExternalBrokerConfig } from './config.js';

type AccessLossLease = Extract<
  CredentialLease,
  { readonly status: 'access_lost' }
>;

type DeniedLease = Extract<
  CredentialLease,
  { readonly status: 'denied' }
>;

interface ParsedGrant {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly grantedScopes: readonly string[];
}

function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value);
}

function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  const result = isRecord(value) ? value : undefined;
  if (!result) return undefined;
  const keys = Object.keys(result);
  if (
    keys.some(key => !required.includes(key) && !optional.includes(key)) ||
    required.some(key => !Object.hasOwn(result, key))
  ) {
    return undefined;
  }
  return result;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function scopes(value: string): readonly string[] | undefined {
  const parsed = value.split(' ');
  if (
    parsed.length < 1 ||
    parsed.length > 64 ||
    parsed.some(scope =>
      scope.length === 0 ||
      utf8Bytes(scope) > 256 ||
      /[\u0000-\u001f\u007f]/u.test(scope)) ||
    new Set(parsed).size !== parsed.length
  ) {
    return undefined;
  }
  return Object.freeze(parsed);
}

function sameSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every(item => rightSet.has(item));
}

function denied(): DeniedLease {
  return Object.freeze({
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

function accessLost(
  intent: CredentialIntent,
  reason: AccessLossLease['reason'],
): AccessLossLease {
  return Object.freeze({
    status: 'access_lost',
    reason,
    connectionId:
      intent.connectionId ??
      intent.providerAccountId ??
      intent.destination.providerInstanceId,
  });
}

function protocolMismatch(status: number): TokenBrokerClientError {
  return new TokenBrokerClientError(
    'TOKEN_BROKER_PROTOCOL_MISMATCH',
    status,
  );
}

function translatedTransportError(error: unknown): never {
  if (!(error instanceof ExternalJsonHttpError)) throw error;
  switch (error.code) {
    case 'EXTERNAL_HTTP_REQUEST_ABORTED':
      throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
    case 'EXTERNAL_HTTP_REQUEST_TIMEOUT':
      throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_TIMEOUT');
    case 'EXTERNAL_HTTP_RESPONSE_TOO_LARGE':
      throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_TOO_LARGE');
    case 'EXTERNAL_HTTP_RESPONSE_MALFORMED':
      throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_MALFORMED');
    case 'EXTERNAL_HTTP_CONFIG_INVALID':
      throw new TokenBrokerClientError('TOKEN_BROKER_CONFIG_INVALID');
    case 'EXTERNAL_HTTP_UPSTREAM_UNAVAILABLE':
      throw new TokenBrokerClientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
  }
}

function parseErrorReason(value: unknown): string | undefined {
  const parsed = exactKeys(
    value,
    ['error'],
    ['error_description', 'error_uri'],
  );
  return parsed && typeof parsed['error'] === 'string'
    ? parsed['error']
    : undefined;
}

function parseGrant(
  value: unknown,
  intent: CredentialIntent,
  config: ParsedOidcExternalBrokerConfig,
): ParsedGrant | AccessLossLease {
  const parsed = exactKeys(
    value,
    [
      'access_token',
      'token_type',
      'issued_token_type',
      'expires_in',
    ],
    [
      'scope',
      'issuer',
      'audience',
      'resource',
      'provider_account_id',
      'destination_origin',
    ],
  );
  if (!parsed) throw protocolMismatch(200);
  const accessToken = parsed['access_token'];
  const tokenType = parsed['token_type'];
  const issuedTokenType = parsed['issued_token_type'];
  const expiresIn = parsed['expires_in'];
  if (
    typeof accessToken !== 'string' ||
    typeof tokenType !== 'string' ||
    issuedTokenType !== config.requestedTokenType ||
    tokenType !== 'Bearer' ||
    typeof expiresIn !== 'number' ||
    !Number.isInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > config.maxLeaseLifetimeSeconds ||
    accessToken.length === 0 ||
    accessToken !== accessToken.trim() ||
    utf8Bytes(accessToken) > config.maxAccessTokenBytes ||
    /[\u0000-\u001f\u007f]/u.test(accessToken)
  ) {
    throw protocolMismatch(200);
  }
  if (
    (parsed['issuer'] !== undefined &&
      parsed['issuer'] !== config.issuer) ||
    (parsed['audience'] !== undefined &&
      parsed['audience'] !== config.audience) ||
    (parsed['resource'] !== undefined &&
      parsed['resource'] !== config.resource) ||
    (parsed['destination_origin'] !== undefined &&
      parsed['destination_origin'] !== config.destinationOrigin)
  ) {
    throw protocolMismatch(200);
  }
  if (
    parsed['provider_account_id'] !== undefined &&
    parsed['provider_account_id'] !== config.providerAccountId
  ) {
    return accessLost(intent, 'provider_account_mismatch');
  }
  const scopeValue = parsed['scope'];
  const responseScopes =
    scopeValue === undefined
      ? Object.freeze([...intent.requiredPermissions])
      : typeof scopeValue === 'string'
        ? scopes(scopeValue)
        : undefined;
  if (
    !responseScopes ||
    !sameSet(responseScopes, intent.requiredPermissions)
  ) {
    throw protocolMismatch(200);
  }
  const issuedAt = config.clock();
  const expiresAt = new Date(
    issuedAt.getTime() + expiresIn * 1_000,
  );
  if (Number.isNaN(expiresAt.getTime())) {
    throw protocolMismatch(200);
  }
  return Object.freeze({
    accessToken,
    tokenType,
    issuedAt,
    expiresAt,
    grantedScopes: responseScopes,
  });
}

function validateRequestedScopes(
  intent: CredentialIntent,
  config: ParsedOidcExternalBrokerConfig,
): void {
  const requested = intent.requiredPermissions;
  if (
    requested.length < 1 ||
    requested.length > 64 ||
    new Set(requested).size !== requested.length ||
    requested.some(scope =>
      scope.length === 0 ||
      scope !== scope.trim() ||
      utf8Bytes(scope) > 256 ||
      /[\s\u0000-\u001f\u007f]/u.test(scope) ||
      !config.allowedScopes.includes(scope))
  ) {
    throw new TypeError(
      'Invalid CredentialIntent: requested scopes exceed OIDC ceiling',
    );
  }
}

/** Exact-pinned RFC 8693 acquisition port for one OIDC provider binding. */
export class Rfc8693TokenExchangeClient implements TokenBroker, ExternalSecretResolver {
  private readonly transport: ExternalJsonHttpClient;

  public constructor(
    private readonly config: ParsedOidcExternalBrokerConfig,
  ) {
    this.transport = new ExternalJsonHttpClient({
      pinnedEndpoint: config.tokenEndpoint,
      timeoutMs: config.timeoutMs,
      maxResponseBytes: config.maxResponseBytes,
      allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp,
      ...(config.dnsResolutionPolicy === undefined
        ? {}
        : { dnsResolutionPolicy: config.dnsResolutionPolicy }),
      ...(config.resolvedAddressPolicy === undefined
        ? {}
        : { resolvedAddressPolicy: config.resolvedAddressPolicy }),
      ...(config.fetchImpl === undefined
        ? {}
        : { fetchImpl: config.fetchImpl }),
    });
  }

  /** Acquires one exactly bound RFC 8693 lease. */
  public acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    return this.exchange(intent, signal);
  }

  /** Resolves through the same single-dispatch exchange as acquisition. */
  public resolve(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    return this.exchange(intent, signal);
  }

  private async exchange(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    assertValidCredentialIntent(intent, {
      boundProviderInstanceId: this.config.providerInstanceId,
      boundOrigin: this.config.destinationOrigin,
    });
    if (signal.aborted) {
      throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
    }
    validateRequestedScopes(intent, this.config);
    if (
      intent.providerAccountId !== undefined &&
      intent.providerAccountId !== this.config.providerAccountId
    ) {
      return accessLost(intent, 'provider_account_mismatch');
    }
    const workloadToken = await Promise.resolve(
      this.config.workloadTokenInput.readToken(signal),
    );
    if (
      typeof workloadToken !== 'string' ||
      workloadToken.length === 0 ||
      workloadToken !== workloadToken.trim() ||
      utf8Bytes(workloadToken) > this.config.maxWorkloadTokenBytes ||
      /[\u0000-\u001f\u007f]/u.test(workloadToken)
    ) {
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_PROTOCOL_INVALID',
      );
    }
    let response: ExternalJsonHttpResponse;
    try {
      const body = new URLSearchParams({
        grant_type:
          'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: workloadToken,
        subject_token_type: this.config.workloadTokenInput.subjectTokenType,
        requested_token_type: this.config.requestedTokenType,
        audience: this.config.audience,
        ...(this.config.resource === undefined
          ? {}
          : { resource: this.config.resource }),
        scope: intent.requiredPermissions.join(' '),
      });
      response = await this.transport.requestJson({
        endpoint: this.config.tokenEndpoint,
        method: 'POST',
        headers: {
          accept: 'application/json',
        },
        body: body.toString(),
        bodyEncoding: 'form-urlencoded',
        queryPolicy: 'origin-only',
        signal,
      });
    } catch (error) {
      translatedTransportError(error);
    }
    if (response.status === 404 || response.status === 401 ||
      response.status === 403) {
      return denied();
    }
    if (response.status === 400) {
      const error = parseErrorReason(response.value);
      if (
        error === 'invalid_grant' ||
        error === 'expired_token' ||
        error === 'expired' ||
        error === 'token_expired'
      ) {
        return accessLost(intent, 'expired_no_refresh');
      }
      if (error === 'revoked' || error === 'grant_revoked') {
        return accessLost(intent, 'grant_revoked');
      }
      if (
        error === 'account_mismatch' ||
        error === 'provider_account_mismatch'
      ) {
        return accessLost(intent, 'provider_account_mismatch');
      }
      if (
        error === 'access_denied' ||
        error === 'not_found' ||
        error === 'invalid_subject'
      ) {
        return denied();
      }
      throw protocolMismatch(response.status);
    }
    if (response.status >= 500) {
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_UPSTREAM_UNAVAILABLE',
        response.status,
      );
    }
    if (response.status !== 200) {
      throw protocolMismatch(response.status);
    }
    const grant = parseGrant(response.value, intent, this.config);
    if ('status' in grant) return grant;
    const wire: TokenBrokerWireLease = Object.freeze({
      protocolVersion: '1',
      issuedAtUtc: grant.issuedAt.toISOString(),
      expiresAtUtc: grant.expiresAt.toISOString(),
      accessToken: grant.accessToken,
      tokenType: grant.tokenType,
      destinationOrigin: this.config.destinationOrigin,
      grantedScopes: [...grant.grantedScopes],
    });
    return rehydrateCredentialLease(wire);
  }
}
