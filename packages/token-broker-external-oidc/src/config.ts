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
  ExternalBrokerWorkloadIdentityV1,
  ExternalDnsResolutionPolicy,
  ExternalResolvedAddressPolicy,
} from '@ai-crew-suite/token-broker-client';

const MAX_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_TOKEN_BYTES = 16_384;
const MAX_LEASE_SECONDS = 24 * 60 * 60;
const TOKEN_TYPE_VALUES: readonly string[] = [
  'urn:ietf:params:oauth:token-type:access_token',
  'urn:ietf:params:oauth:token-type:refresh_token',
  'urn:ietf:params:oauth:token-type:id_token',
  'urn:ietf:params:oauth:token-type:saml1',
  'urn:ietf:params:oauth:token-type:saml2',
  'urn:ietf:params:oauth:token-type:jwt',
];

/** Workload-token mechanisms explicitly supported by the OIDC adapter. */
export type OidcWorkloadTokenMechanism =
  | 'kubernetes-jwt'
  | 'oidc-subject-token';

/** Runtime-only source for a fresh RFC 8693 subject token. */
export interface OidcWorkloadTokenInput {
  readonly mechanism: OidcWorkloadTokenMechanism;
  readonly subjectTokenType: string;
  readonly readToken: (
    signal: AbortSignal,
  ) => string | Promise<string>;
}

/** Public, secret-free startup configuration for RFC 8693 token exchange. */
export interface OidcExternalBrokerConfig {
  readonly externalProvider: string;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly providerOrigin: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly approvedIssuers: readonly string[];
  readonly audience: string;
  readonly resource?: string;
  readonly requestedTokenType: string;
  readonly allowedScopes: readonly string[];
  readonly destinationOrigin: string;
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly workloadTokenInput: OidcWorkloadTokenInput;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxWorkloadTokenBytes?: number;
  readonly maxAccessTokenBytes?: number;
  readonly maxLeaseLifetimeSeconds?: number;
  readonly externalConsentUrl?: string;
  readonly allowInsecureLoopbackHttp?: boolean;
  readonly dnsResolutionPolicy?: ExternalDnsResolutionPolicy;
  readonly resolvedAddressPolicy?: ExternalResolvedAddressPolicy;
  readonly fetchImpl?: typeof fetch;
  readonly clock?: () => Date;
}

/** Fully closed and frozen configuration used after startup validation. */
export interface ParsedOidcExternalBrokerConfig {
  readonly externalProvider: string;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly providerOrigin: string;
  readonly issuer: string;
  readonly tokenEndpoint: string;
  readonly approvedIssuers: readonly string[];
  readonly audience: string;
  readonly resource?: string;
  readonly requestedTokenType: string;
  readonly allowedScopes: readonly string[];
  readonly destinationOrigin: string;
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly workloadTokenInput: OidcWorkloadTokenInput;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxWorkloadTokenBytes: number;
  readonly maxAccessTokenBytes: number;
  readonly maxLeaseLifetimeSeconds: number;
  readonly externalConsentUrl?: string;
  readonly allowInsecureLoopbackHttp: boolean;
  readonly dnsResolutionPolicy?: ExternalDnsResolutionPolicy;
  readonly resolvedAddressPolicy?: ExternalResolvedAddressPolicy;
  readonly fetchImpl?: typeof fetch;
  readonly clock: () => Date;
}

function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value);
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return isRecord(value) ? value : undefined;
}

function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): Readonly<Record<string, unknown>> {
  const result = record(value);
  if (!result) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  const keys = Object.keys(result);
  if (
    keys.some(key => !required.includes(key) && !optional.includes(key)) ||
    required.some(key => !Object.hasOwn(result, key))
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return result;
}

function boundedString(
  value: unknown,
  maximum: number,
  label: string,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return value;
}

function integer(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  const result = value === undefined ? fallback : value;
  if (
    typeof result !== 'number' ||
    !Number.isInteger(result) ||
    result < minimum ||
    result > maximum
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return result;
}

function loopbackHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '::1' || hostname === '[::1]') {
    return true;
  }
  const parts = hostname.split('.');
  return parts.length === 4 &&
    parts[0] === '127' &&
    parts.every(part =>
      /^(?:0|[1-9][0-9]{0,2})$/u.test(part) &&
      Number(part) <= 255);
}

function canonicalUrl(
  value: unknown,
  allowLoopbackHttp: boolean,
  originOnly: boolean,
  label: string,
): Readonly<{ value: string; url: URL }> {
  const text = boundedString(value, 2_048, label);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  const protocolAllowed =
    url.protocol === 'https:' ||
    (allowLoopbackHttp &&
      url.protocol === 'http:' &&
      loopbackHost(url.hostname));
  if (
    !protocolAllowed ||
    (!originOnly && url.href !== text) ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    (originOnly &&
      (url.origin !== text ||
        url.pathname !== '/' ||
        url.search !== ''))
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return Object.freeze({ value: text, url });
}

function canonicalEndpoint(
  value: unknown,
  allowLoopbackHttp: boolean,
  label: string,
): string {
  const parsed = canonicalUrl(value, allowLoopbackHttp, false, label);
  if (parsed.url.search !== '') {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return parsed.value;
}

function stringSet(
  value: unknown,
  maximumItems: number,
  maximumLength: number,
  label: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maximumItems) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  const values = value.map(item => boundedString(item, maximumLength, label));
  if (new Set(values).size !== values.length) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return Object.freeze(values);
}

function workloadIdentity(
  value: unknown,
): ExternalBrokerWorkloadIdentityV1 {
  const identity = exactKeys(
    value,
    ['kind', 'assumptions'],
    [],
    'workloadIdentity',
  );
  const kind = identity['kind'];
  if (kind !== 'kubernetes-jwt' && kind !== 'oidc-subject-token') {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:workloadIdentity.kind',
    );
  }
  return Object.freeze({
    kind,
    assumptions: boundedString(
      identity['assumptions'],
      2_048,
      'workloadIdentity.assumptions',
    ),
  });
}

function workloadTokenInput(
  value: unknown,
  identity: ExternalBrokerWorkloadIdentityV1,
): OidcWorkloadTokenInput {
  const input = exactKeys(
    value,
    ['mechanism', 'subjectTokenType', 'readToken'],
    [],
    'workloadTokenInput',
  );
  const mechanism = input['mechanism'];
  const subjectTokenType = boundedString(
    input['subjectTokenType'],
    128,
    'workloadTokenInput.subjectTokenType',
  );
  const readToken = input['readToken'];
  if (
    (mechanism !== 'kubernetes-jwt' &&
      mechanism !== 'oidc-subject-token') ||
    mechanism !== identity.kind ||
    !TOKEN_TYPE_VALUES.includes(subjectTokenType) ||
    typeof readToken !== 'function'
  ) {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:workloadTokenInput',
    );
  }
  return Object.freeze({
    mechanism,
    subjectTokenType,
    readToken: (signal: AbortSignal) =>
      Promise.resolve(Reflect.apply(readToken, undefined, [signal])),
  });
}

function isFetch(
  value: unknown,
): value is typeof fetch {
  return typeof value === 'function';
}

/**
 * Parses, closes, and freezes an OIDC adapter configuration before startup.
 *
 * This function never reads environment state or invokes the workload-token
 * input or network transport.
 */
export function parseOidcExternalBrokerConfig(
  value: unknown,
): ParsedOidcExternalBrokerConfig {
  const input = exactKeys(
    value,
    [
      'externalProvider',
      'providerInstanceId',
      'providerAccountId',
      'providerOrigin',
      'issuer',
      'tokenEndpoint',
      'approvedIssuers',
      'audience',
      'requestedTokenType',
      'allowedScopes',
      'destinationOrigin',
      'workloadIdentity',
      'workloadTokenInput',
    ],
    [
      'resource',
      'timeoutMs',
      'maxResponseBytes',
      'maxWorkloadTokenBytes',
      'maxAccessTokenBytes',
      'maxLeaseLifetimeSeconds',
      'externalConsentUrl',
      'allowInsecureLoopbackHttp',
      'dnsResolutionPolicy',
      'resolvedAddressPolicy',
      'fetchImpl',
      'clock',
    ],
    'bundle',
  );
  const loopback = input['allowInsecureLoopbackHttp'];
  if (loopback !== undefined && typeof loopback !== 'boolean') {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:allowInsecureLoopbackHttp',
    );
  }
  const allowLoopback = loopback === true;
  const providerOrigin = canonicalUrl(
    input['providerOrigin'],
    allowLoopback,
    true,
    'providerOrigin',
  );
  const destinationOrigin = canonicalUrl(
    input['destinationOrigin'],
    allowLoopback,
    true,
    'destinationOrigin',
  );
  const issuer = canonicalEndpoint(
    input['issuer'],
    allowLoopback,
    'issuer',
  );
  const tokenEndpoint = canonicalEndpoint(
    input['tokenEndpoint'],
    allowLoopback,
    'tokenEndpoint',
  );
  const issuerUrl = new URL(issuer);
  const tokenUrl = new URL(tokenEndpoint);
  if (
    issuerUrl.origin !== providerOrigin.url.origin ||
    tokenUrl.origin !== providerOrigin.url.origin
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH:origin');
  }
  const approvedIssuers = stringSet(
    input['approvedIssuers'],
    32,
    2_048,
    'approvedIssuers',
  ).map(item =>
    canonicalEndpoint(item, allowLoopback, 'approvedIssuers'));
  if (!approvedIssuers.includes(issuer)) {
    throw new TypeError(
      'EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH:issuer',
    );
  }
  const requestedTokenType = boundedString(
    input['requestedTokenType'],
    128,
    'requestedTokenType',
  );
  if (!TOKEN_TYPE_VALUES.includes(requestedTokenType)) {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:requestedTokenType',
    );
  }
  const identity = workloadIdentity(input['workloadIdentity']);
  const tokenInput = workloadTokenInput(
    input['workloadTokenInput'],
    identity,
  );
  const allowedScopes = stringSet(
    input['allowedScopes'],
    64,
    256,
    'allowedScopes',
  ).map(item => {
    if (/\s/u.test(item)) {
      throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:allowedScopes');
    }
    return item;
  });
  const consent =
    input['externalConsentUrl'] === undefined
      ? undefined
      : canonicalUrl(
          input['externalConsentUrl'],
          allowLoopback,
          false,
          'externalConsentUrl',
        ).value;
  const dnsResolutionPolicy =
    input['dnsResolutionPolicy'];
  const resolvedAddressPolicy =
    input['resolvedAddressPolicy'];
  const fetchImpl = input['fetchImpl'];
  const clock = input['clock'] === undefined ? () => new Date() : input['clock'];
  if (
    (dnsResolutionPolicy !== undefined &&
      typeof dnsResolutionPolicy !== 'function') ||
    (resolvedAddressPolicy !== undefined &&
      typeof resolvedAddressPolicy !== 'function') ||
    (fetchImpl !== undefined && !isFetch(fetchImpl)) ||
    typeof clock !== 'function'
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:callback');
  }
  const dnsPolicy: ExternalDnsResolutionPolicy | undefined =
    dnsResolutionPolicy === undefined
      ? undefined
      : async hostname =>
          Promise.resolve(
            Reflect.apply(dnsResolutionPolicy, undefined, [hostname]),
          );
  const addressPolicy: ExternalResolvedAddressPolicy | undefined =
    resolvedAddressPolicy === undefined
      ? undefined
      : (hostname, addresses) =>
          Boolean(
            Reflect.apply(
              resolvedAddressPolicy,
              undefined,
              [hostname, addresses],
            ),
          );
  const fetchPolicy = fetchImpl === undefined || !isFetch(fetchImpl)
    ? undefined
    : fetchImpl;
  return Object.freeze({
    externalProvider: boundedString(
      input['externalProvider'],
      128,
      'externalProvider',
    ),
    providerInstanceId: boundedString(
      input['providerInstanceId'],
      256,
      'providerInstanceId',
    ),
    providerAccountId: boundedString(
      input['providerAccountId'],
      512,
      'providerAccountId',
    ),
    providerOrigin: providerOrigin.value,
    issuer,
    tokenEndpoint,
    approvedIssuers: Object.freeze([...approvedIssuers]),
    audience: boundedString(input['audience'], 2_048, 'audience'),
    ...(input['resource'] === undefined
      ? {}
      : { resource: boundedString(input['resource'], 2_048, 'resource') }),
    requestedTokenType,
    allowedScopes: Object.freeze([...allowedScopes]),
    destinationOrigin: destinationOrigin.value,
    workloadIdentity: identity,
    workloadTokenInput: tokenInput,
    timeoutMs: integer(
      input['timeoutMs'],
      10_000,
      1,
      MAX_TIMEOUT_MS,
      'timeoutMs',
    ),
    maxResponseBytes: integer(
      input['maxResponseBytes'],
      256 * 1024,
      1,
      MAX_RESPONSE_BYTES,
      'maxResponseBytes',
    ),
    maxWorkloadTokenBytes: integer(
      input['maxWorkloadTokenBytes'],
      16_384,
      1,
      MAX_TOKEN_BYTES,
      'maxWorkloadTokenBytes',
    ),
    maxAccessTokenBytes: integer(
      input['maxAccessTokenBytes'],
      16_384,
      1,
      MAX_TOKEN_BYTES,
      'maxAccessTokenBytes',
    ),
    maxLeaseLifetimeSeconds: integer(
      input['maxLeaseLifetimeSeconds'],
      3_600,
      1,
      MAX_LEASE_SECONDS,
      'maxLeaseLifetimeSeconds',
    ),
    ...(consent === undefined ? {} : { externalConsentUrl: consent }),
    allowInsecureLoopbackHttp: allowLoopback,
    ...(dnsPolicy === undefined ? {} : { dnsResolutionPolicy: dnsPolicy }),
    ...(addressPolicy === undefined
      ? {}
      : { resolvedAddressPolicy: addressPolicy }),
    ...(fetchPolicy === undefined ? {} : { fetchImpl: fetchPolicy }),
    clock: () => {
      const result = Reflect.apply(clock, undefined, []);
      if (!(result instanceof Date) || Number.isNaN(result.getTime())) {
        throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:clock');
      }
      return new Date(result.getTime());
    },
  });
}
