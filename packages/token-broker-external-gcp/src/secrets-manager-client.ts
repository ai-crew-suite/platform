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
  TokenBrokerClientError,
  rehydrateCredentialLease,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import {
  assertValidCredentialIntent,
  type CredentialIntent,
  type CredentialLease,
} from '@ai-crew-suite/workflow-core';
import type {
  FrozenGcpSecretVersionMapping,
  ParsedGcpExternalBrokerConfig,
} from './config.js';

/** One call to the exact immutable SecretVersion resource. */
export interface GcpAccessSecretVersionRequest {
  readonly name: string;
  readonly projectId: string;
  readonly location?: string;
  readonly region?: string;
  readonly endpoint: string;
  readonly signal: AbortSignal;
}

/** Bounded controls passed to an injected transport or optional SDK. */
export interface GcpSecretManagerCallOptions {
  readonly timeout: number;
  readonly signal: AbortSignal;
}

/** The only approved provider response shape admitted by the adapter. */
export interface GcpSecretVersionTransportResult {
  readonly name: string;
  readonly payload: {
    readonly data: string | Uint8Array;
  };
  readonly state?: string;
  readonly expireTime?: string;
}

/** Injectable one-fetch Secret Manager seam used by production and tests. */
export interface GcpSecretManagerTransport {
  readonly endpointOrigin: string;
  readonly projectId: string;
  accessSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options: GcpSecretManagerCallOptions,
  ): Promise<GcpSecretVersionTransportResult>;
}

/** Runtime implementation shared by the bundle's acquire and resolve methods. */
export interface GcpExternalSecretResolver {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
  resolve(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestError(code:
  | 'TOKEN_BROKER_REQUEST_ABORTED'
  | 'TOKEN_BROKER_REQUEST_TIMEOUT'
  | 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE'
  | 'TOKEN_BROKER_RESPONSE_MALFORMED'): TokenBrokerClientError {
  return new TokenBrokerClientError(code);
}

function malformed(): never {
  throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
}

function denied(): CredentialLease {
  return Object.freeze({
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

function accessLost(
  reason:
    | 'expired_no_refresh'
    | 'provider_account_mismatch'
    | 'upstream_revoked'
    | 'scopes_downgraded',
  mapping: FrozenGcpSecretVersionMapping,
  intent: CredentialIntent,
): CredentialLease {
  return Object.freeze({
    status: 'access_lost',
    reason,
    connectionId: intent.connectionId ?? mapping.providerInstanceId,
  });
}

function errorCode(error: unknown): string | number | undefined {
  if (!isRecord(error)) return undefined;
  const code = error['code'];
  if (typeof code === 'string' || typeof code === 'number') return code;
  return undefined;
}

function outcomeForProviderError(
  error: unknown,
  intent: CredentialIntent,
  mapping: FrozenGcpSecretVersionMapping,
): CredentialLease | undefined {
  const code = errorCode(error);
  if (
    code === 5 ||
    code === 7 ||
    code === 16 ||
    code === 'NOT_FOUND' ||
    code === 'PERMISSION_DENIED' ||
    code === 'UNAUTHENTICATED'
  ) {
    return denied();
  }
  if (code === 9 || code === 'FAILED_PRECONDITION') {
    return accessLost('upstream_revoked', mapping, intent);
  }
  return undefined;
}

function utf8Payload(
  value: string | Uint8Array,
  maximum: number,
): string {
  let text: string;
  try {
    text =
      typeof value === 'string'
        ? value
        : new TextDecoder('utf-8', { fatal: true }).decode(value);
  } catch {
    throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  if (
    text.length === 0 ||
    new TextEncoder().encode(text).byteLength > maximum ||
    /[\u0000-\u001F\u007F]/u.test(text)
  ) {
    throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  return text;
}

function mappingForIntent(
  config: ParsedGcpExternalBrokerConfig,
  intent: CredentialIntent,
): FrozenGcpSecretVersionMapping {
  assertValidCredentialIntent(intent, {
    boundProviderInstanceId: intent.destination.providerInstanceId,
    boundOrigin: intent.destination.origin,
  });
  if (
    intent.attempt < 1 ||
    !Number.isInteger(intent.attempt) ||
    intent.tenantRef.trim().length === 0 ||
    (intent.principal.kind === 'user'
      ? intent.principal.entityRef.trim().length === 0
      : intent.principal.servicePrincipalId.trim().length === 0)
  ) {
    throw new TypeError('Invalid CredentialIntent: identity or attempt');
  }
  const mapping = config.mappings.find(
    candidate =>
      candidate.providerInstanceId ===
        intent.destination.providerInstanceId &&
      candidate.providerAccountId === intent.providerAccountId,
  );
  if (!mapping) throw new TypeError('Invalid CredentialIntent: provider');
  const mappingScopes = mapping.grantedScopes;
  if (
    mapping.destinationOrigin !== intent.destination.origin ||
    (intent.allowedOrigins !== undefined &&
      !intent.allowedOrigins.includes(intent.destination.origin)) ||
    intent.providerAccountId !== mapping.providerAccountId ||
    intent.requiredPermissions.length === 0 ||
    (mappingScopes !== undefined &&
      intent.requiredPermissions.some(
        permission => !mappingScopes.includes(permission),
      )) ||
    (mapping.requiredPermissions !== undefined &&
      (mapping.requiredPermissions.length !== intent.requiredPermissions.length ||
        mapping.requiredPermissions.some(
          permission => !intent.requiredPermissions.includes(permission),
        )))
  ) {
    throw new TypeError('Invalid CredentialIntent: provider binding');
  }
  if (mapping.region !== undefined && !config.allowedRegions.includes(mapping.region)) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  return mapping;
}

function assertTransportSovereignty(
  transport: GcpSecretManagerTransport,
  config: ParsedGcpExternalBrokerConfig,
): void {
  if (
    transport.endpointOrigin !== config.endpointOrigin ||
    transport.projectId !== config.projectId
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
}

async function withBounds(
  operation: (signal: AbortSignal) => Promise<GcpSecretVersionTransportResult>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<GcpSecretVersionTransportResult> {
  if (signal.aborted) throw requestError('TOKEN_BROKER_REQUEST_ABORTED');
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref();
  try {
    const result = await Promise.race([
      operation(controller.signal),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () =>
            reject(
              requestError(
                timedOut
                  ? 'TOKEN_BROKER_REQUEST_TIMEOUT'
                  : 'TOKEN_BROKER_REQUEST_ABORTED',
              ),
            ),
          { once: true },
        );
      }),
    ]);
    if (timedOut) throw requestError('TOKEN_BROKER_REQUEST_TIMEOUT');
    return result;
  } catch (error) {
    if (controller.signal.aborted) {
      throw requestError(
        timedOut
          ? 'TOKEN_BROKER_REQUEST_TIMEOUT'
          : 'TOKEN_BROKER_REQUEST_ABORTED',
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

function parseExpireTime(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const parsed = new Date(value);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString() !== value
  ) {
    throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  return parsed;
}

function wireLeaseFromPayload(value: string): TokenBrokerWireLease {
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  const keys = [
    'protocolVersion',
    'issuedAtUtc',
    'expiresAtUtc',
    'accessToken',
    'tokenType',
    'destinationOrigin',
    'grantedScopes',
  ];
  if (
    !isRecord(decoded) ||
    Object.keys(decoded).length !== keys.length ||
    keys.some(key => !Object.hasOwn(decoded, key)) ||
    typeof decoded['protocolVersion'] !== 'string' ||
    typeof decoded['issuedAtUtc'] !== 'string' ||
    typeof decoded['expiresAtUtc'] !== 'string' ||
    typeof decoded['accessToken'] !== 'string' ||
    typeof decoded['tokenType'] !== 'string' ||
    typeof decoded['destinationOrigin'] !== 'string' ||
    !Array.isArray(decoded['grantedScopes']) ||
    decoded['grantedScopes'].some(scope => typeof scope !== 'string')
  ) {
    throw requestError('TOKEN_BROKER_RESPONSE_MALFORMED');
  }
  const scopes: string[] = [];
  for (const scope of decoded['grantedScopes']) {
    if (typeof scope === 'string') scopes.push(scope);
  }
  return Object.freeze({
    protocolVersion: decoded['protocolVersion'],
    issuedAtUtc: decoded['issuedAtUtc'],
    expiresAtUtc: decoded['expiresAtUtc'],
    accessToken: decoded['accessToken'],
    tokenType: decoded['tokenType'],
    destinationOrigin: decoded['destinationOrigin'],
    grantedScopes: scopes,
  });
}

function projectResponse(
  response: GcpSecretVersionTransportResult,
  mapping: FrozenGcpSecretVersionMapping,
  intent: CredentialIntent,
  config: ParsedGcpExternalBrokerConfig,
): CredentialLease {
  if (response.name !== mapping.secretVersionResource) {
    return accessLost('provider_account_mismatch', mapping, intent);
  }
  const state = response.state?.toUpperCase();
  if (
    state === 'DISABLED' ||
    state === 'DESTROYED' ||
    state === 'DESTROY_SCHEDULED'
  ) {
    return accessLost('upstream_revoked', mapping, intent);
  }
  const now = Date.now();
  const providerExpiry = parseExpireTime(response.expireTime);
  if (
    providerExpiry !== undefined &&
    providerExpiry.getTime() <= now
  ) {
    return accessLost('expired_no_refresh', mapping, intent);
  }
  const payload = utf8Payload(response.payload.data, config.maxPayloadBytes);
  const usesWirePayload = payload.trimStart().startsWith('{');
  const wire: TokenBrokerWireLease = usesWirePayload
    ? wireLeaseFromPayload(payload)
    : mapping.tokenType === undefined ||
        mapping.grantedScopes === undefined ||
        mapping.leaseTtlSeconds === undefined
      ? malformed()
      : Object.freeze({
          protocolVersion: '1',
          issuedAtUtc: new Date(now).toISOString(),
          expiresAtUtc: (
            providerExpiry !== undefined &&
            providerExpiry.getTime() <
              now + mapping.leaseTtlSeconds * 1_000
              ? providerExpiry
              : new Date(now + mapping.leaseTtlSeconds * 1_000)
          ).toISOString(),
          accessToken: payload,
          tokenType: mapping.tokenType,
          destinationOrigin: mapping.destinationOrigin,
          grantedScopes: [...mapping.grantedScopes],
        });
  if (wire.destinationOrigin !== mapping.destinationOrigin) {
    return accessLost('provider_account_mismatch', mapping, intent);
  }
  const wireExpiry = parseExpireTime(wire.expiresAtUtc);
  if (wireExpiry === undefined || wireExpiry.getTime() <= now) {
    return accessLost('expired_no_refresh', mapping, intent);
  }
  if (
    intent.requiredPermissions.some(
      permission => !wire.grantedScopes.includes(permission),
    )
  ) {
    return accessLost('scopes_downgraded', mapping, intent);
  }
  return rehydrateCredentialLease(wire);
}

/**
 * Creates the exact-once acquire resolver with sovereignty checks before the
 * transport call and protocol rehydration after the approved payload projection.
 */
export function createGcpSecretManagerClient(
  config: ParsedGcpExternalBrokerConfig,
  transport: GcpSecretManagerTransport,
): GcpExternalSecretResolver {
  assertTransportSovereignty(transport, config);
  const acquire = async (
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> => {
    const mapping = mappingForIntent(config, intent);
    assertTransportSovereignty(transport, config);
    let response: GcpSecretVersionTransportResult;
    try {
      response = await withBounds(
        operationSignal =>
          transport.accessSecretVersion(
            Object.freeze({
              name: mapping.secretVersionResource,
              projectId: config.projectId,
              ...(config.location === undefined
                ? {}
                : { location: config.location }),
              ...(mapping.region === undefined
                ? {}
                : { region: mapping.region }),
              endpoint: config.endpointOrigin,
              signal: operationSignal,
            }),
            Object.freeze({
              timeout: config.timeoutMs,
              signal: operationSignal,
            }),
          ),
        signal,
        config.timeoutMs,
      );
    } catch (error) {
      const providerOutcome = outcomeForProviderError(error, intent, mapping);
      if (providerOutcome !== undefined) return providerOutcome;
      if (error instanceof TokenBrokerClientError) throw error;
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw requestError('TOKEN_BROKER_REQUEST_ABORTED');
      }
      throw requestError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
    }
    return projectResponse(response, mapping, intent, config);
  };
  return Object.freeze({ acquire, resolve: acquire });
}
