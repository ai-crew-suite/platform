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
import type { ExternalConsentPort } from '@ai-crew-suite/token-broker-client';
import type {
  AwsSecretsManagerSdkLoader,
} from './optional-sdk.js';
import type {
  AwsSecretsManagerTransport,
} from './secrets-manager-client.js';

const MINIMUM_TIMEOUT_MS = 500;
const MAXIMUM_TIMEOUT_MS = 30_000;
const MAXIMUM_ASSUMPTION_LENGTH = 2_048;
const MAXIMUM_SECRET_BYTES = 65_536;

const OPTION_KEYS = [
  'accountId',
  'cloudAccountScope',
  'region',
  'allowedRegions',
  'pinnedSecretManagerEndpoint',
  'secretMappings',
  'workloadIdentity',
  'timeoutMs',
  'maxAttempts',
  'maxSecretBytes',
  'allowSecretBinary',
  'allowLoopbackDevelopment',
  'allowPrivateEndpointOrigins',
  'transport',
  'sdkLoader',
  'loadSdk',
  'consent',
];

/** Supported credential-delivery chains for the AWS workload. */
export type AwsWorkloadIdentityKind =
  | 'irsa'
  | 'web-identity'
  | 'default-chain';

/** Public-safe, operator-pinned AWS workload identity assumptions. */
export interface AwsExternalWorkloadIdentity {
  readonly kind: AwsWorkloadIdentityKind;
  readonly assumptions: string;
}

/** Exact provider, secret, account-region, and destination binding. */
export interface AwsSecretProviderMapping {
  readonly providerInstanceId: string;
  readonly secretId: string;
  readonly destinationOrigin: string;
}

/**
 * Startup configuration for the AWS external broker.
 *
 * `cloudAccountScope` is accepted as the configuration-compatible alias of
 * `accountId`. Exactly one account spelling may be present.
 */
export interface AwsExternalBrokerBundleOptions {
  readonly accountId?: string;
  readonly cloudAccountScope?: string;
  readonly region: string;
  readonly allowedRegions: readonly string[];
  readonly pinnedSecretManagerEndpoint: string;
  readonly secretMappings: readonly AwsSecretProviderMapping[];
  readonly workloadIdentity: AwsExternalWorkloadIdentity;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly maxSecretBytes?: number;
  readonly allowSecretBinary?: boolean;
  readonly allowLoopbackDevelopment?: boolean;
  readonly allowPrivateEndpointOrigins?: readonly string[];
  readonly transport?: AwsSecretsManagerTransport;
  readonly sdkLoader?: AwsSecretsManagerSdkLoader;
  /** Alternate spelling for tests and composition roots. */
  readonly loadSdk?: AwsSecretsManagerSdkLoader;
  readonly consent?: ExternalConsentPort;
}

/** Immutable internal mapping retained after startup validation. */
export interface FrozenAwsSecretProviderMapping {
  readonly providerInstanceId: string;
  readonly secretId: string;
  readonly destinationOrigin: string;
  readonly secretArn?: string;
}

/** Frozen internal configuration retained for every dispatch. */
export interface FrozenAwsExternalBrokerConfig {
  readonly accountId: string;
  readonly region: string;
  readonly allowedRegions: readonly string[];
  readonly endpoint: string;
  readonly mappings: readonly FrozenAwsSecretProviderMapping[];
  readonly workloadIdentity: AwsExternalWorkloadIdentity;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly maxSecretBytes: number;
  readonly allowSecretBinary: boolean;
  readonly transport?: AwsSecretsManagerTransport;
  readonly sdkLoader?: AwsSecretsManagerSdkLoader;
  readonly consent?: ExternalConsentPort;
}

function invalidConfig(): never {
  throw new TypeError('EXTERNAL_ADAPTER_AWS_CONFIG_INVALID');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: unknown,
  expected: readonly string[],
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) invalidConfig();
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(key => typeof key !== 'string') ||
    keys.some(key => typeof key === 'string' && !expected.includes(key))
  ) {
    invalidConfig();
  }
  return value;
}

function boundedString(value: unknown, maximum: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalidConfig();
  }
  return value;
}

function stringList(value: unknown, maximum: number): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    invalidConfig();
  }
  const parsed: string[] = [];
  for (const entry of value) {
    parsed.push(boundedString(entry, maximum));
  }
  if (new Set(parsed).size !== parsed.length) invalidConfig();
  return Object.freeze(parsed);
}

function booleanValue(
  value: unknown,
  fallback: boolean,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') invalidConfig();
  return value;
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    invalidConfig();
  }
  return value;
}

function canonicalOrigin(value: unknown): string {
  const raw = boundedString(value, 2_048);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    invalidConfig();
  }
  if (
    url.protocol !== 'https:' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/' ||
    url.search.length > 0 ||
    (raw !== url.origin && raw !== `${url.origin}/`)
  ) {
    invalidConfig();
  }
  return url.origin;
}

function canonicalEndpoint(
  value: unknown,
  region: string,
  allowLoopback: boolean,
  privateOrigins: readonly string[],
): string {
  const raw = boundedString(value, 2_048);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    invalidConfig();
  }
  const loopback =
    (url.hostname === 'localhost' ||
      url.hostname.endsWith('.localhost') ||
      url.hostname.startsWith('127.') ||
      url.hostname === '[::1]') &&
    allowLoopback;
  if (
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/' ||
    url.search.length > 0 ||
    (raw !== url.origin && raw !== `${url.origin}/`) ||
    (url.protocol !== 'https:' &&
      !(loopback && url.protocol === 'http:'))
  ) {
    invalidConfig();
  }
  const standardHosts = [
    `secretsmanager.${region}.amazonaws.com`,
    `secretsmanager-fips.${region}.amazonaws.com`,
  ];
  const approvedPrivate = privateOrigins.includes(url.origin);
  if (
    !loopback &&
    !standardHosts.includes(url.hostname) &&
    !approvedPrivate
  ) {
    invalidConfig();
  }
  return url.origin;
}

function parseSecretArn(
  value: string,
  accountId: string,
  region: string,
): string {
  const fields = value.split(':');
  if (
    fields.length < 7 ||
    fields[0] !== 'arn' ||
    fields[1]?.length === 0 ||
    fields[2] !== 'secretsmanager' ||
    fields[3] !== region ||
    fields[4] !== accountId ||
    fields[5] !== 'secret' ||
    fields[6]?.length === 0
  ) {
    invalidConfig();
  }
  return value;
}

function workloadIdentity(
  value: unknown,
): AwsExternalWorkloadIdentity {
  const identity = exactKeys(value, ['kind', 'assumptions']);
  const kind = identity['kind'];
  const assumptions = boundedString(
    identity['assumptions'],
    MAXIMUM_ASSUMPTION_LENGTH,
  );
  if (
    (kind !== 'irsa' &&
      kind !== 'web-identity' &&
      kind !== 'default-chain') ||
    /arn:|authorization|bearer|workload-credential|secret\//iu.test(
      assumptions,
    )
  ) {
    invalidConfig();
  }
  return Object.freeze({ kind, assumptions });
}

function isExternalConsentPort(
  value: unknown,
): value is ExternalConsentPort {
  return isRecord(value) &&
    typeof value['createAuthorizationUrl'] === 'function';
}

function isAwsSecretsManagerTransport(
  value: unknown,
): value is AwsSecretsManagerTransport {
  return isRecord(value) && typeof value['getSecretValue'] === 'function';
}

function isAwsSecretsManagerSdkLoader(
  value: unknown,
): value is AwsSecretsManagerSdkLoader {
  return typeof value === 'function';
}

function mapping(
  value: unknown,
  accountId: string,
  region: string,
): FrozenAwsSecretProviderMapping {
  const record = exactKeys(value, [
    'providerInstanceId',
    'secretId',
    'destinationOrigin',
  ]);
  const providerInstanceId = boundedString(record['providerInstanceId'], 256);
  const secretId = boundedString(record['secretId'], 2_048);
  const destinationOrigin = canonicalOrigin(record['destinationOrigin']);
  if (
    secretId.startsWith('arn:') &&
    parseSecretArn(secretId, accountId, region) !== secretId
  ) {
    invalidConfig();
  }
  return Object.freeze({
    providerInstanceId,
    secretId,
    destinationOrigin,
    ...(secretId.startsWith('arn:') ? { secretArn: secretId } : {}),
  });
}

function exactConsent(value: unknown): ExternalConsentPort | undefined {
  if (value === undefined) return undefined;
  if (!isExternalConsentPort(value)) invalidConfig();
  return value;
}

/**
 * Validates, copies, and freezes all operator sovereignty bindings.
 *
 * This runs before optional peer loading so invalid configuration never starts
 * an SDK client.
 */
export function freezeAwsExternalBrokerConfig(
  options: AwsExternalBrokerBundleOptions,
): FrozenAwsExternalBrokerConfig {
  const record = exactKeys(options, OPTION_KEYS);
  const accountId = record['accountId'] === undefined
    ? boundedString(record['cloudAccountScope'], 12)
    : boundedString(record['accountId'], 12);
  if (
    !/^\d{12}$/u.test(accountId) ||
    (record['accountId'] !== undefined &&
      record['cloudAccountScope'] !== undefined &&
      record['accountId'] !== record['cloudAccountScope'])
  ) {
    invalidConfig();
  }
  const region = boundedString(record['region'], 64);
  if (!/^[a-z0-9-]+$/u.test(region)) invalidConfig();
  const allowedRegions = stringList(record['allowedRegions'], 64);
  if (!allowedRegions.includes(region)) invalidConfig();
  const allowLoopback = booleanValue(
    record['allowLoopbackDevelopment'],
    false,
  );
  const privateOrigins =
    record['allowPrivateEndpointOrigins'] === undefined
      ? []
      : stringList(record['allowPrivateEndpointOrigins'], 2_048);
  const endpoint = canonicalEndpoint(
    record['pinnedSecretManagerEndpoint'],
    region,
    allowLoopback,
    privateOrigins,
  );
  const rawMappings = record['secretMappings'];
  if (
    !Array.isArray(rawMappings) ||
    rawMappings.length === 0 ||
    rawMappings.length > 256
  ) {
    invalidConfig();
  }
  const mappings = new Map<string, FrozenAwsSecretProviderMapping>();
  for (const entry of rawMappings) {
    const parsed = mapping(entry, accountId, region);
    if (mappings.has(parsed.providerInstanceId)) invalidConfig();
    mappings.set(parsed.providerInstanceId, parsed);
  }
  const transport = record['transport'];
  if (transport !== undefined && !isAwsSecretsManagerTransport(transport)) {
    invalidConfig();
  }
  const sdkLoader = record['sdkLoader'] ?? record['loadSdk'];
  if (
    sdkLoader !== undefined &&
    (!isAwsSecretsManagerSdkLoader(sdkLoader) ||
      (record['sdkLoader'] !== undefined && record['loadSdk'] !== undefined))
  ) {
    invalidConfig();
  }
  const consent = exactConsent(record['consent']);
  const frozenMappings = Object.freeze([...mappings.values()]);
  return Object.freeze({
    accountId,
    region,
    allowedRegions,
    endpoint,
    mappings: frozenMappings,
    workloadIdentity: workloadIdentity(record['workloadIdentity']),
    timeoutMs: boundedInteger(
      record['timeoutMs'],
      5_000,
      MINIMUM_TIMEOUT_MS,
      MAXIMUM_TIMEOUT_MS,
    ),
    maxAttempts: boundedInteger(record['maxAttempts'], 2, 1, 3),
    maxSecretBytes: boundedInteger(
      record['maxSecretBytes'],
      16_384,
      1,
      MAXIMUM_SECRET_BYTES,
    ),
    allowSecretBinary: booleanValue(record['allowSecretBinary'], false),
    ...(isAwsSecretsManagerTransport(transport)
      ? { transport }
      : {}),
    ...(isAwsSecretsManagerSdkLoader(sdkLoader) ? { sdkLoader } : {}),
    ...(consent === undefined ? {} : { consent }),
  });
}
