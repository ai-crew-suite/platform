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
  ExternalConsentPort,
} from '@ai-crew-suite/token-broker-client';
import type { GcpSecretManagerTransport } from './secrets-manager-client.js';
import type { GcpSecretManagerSdkLoader } from './optional-sdk.js';

const MAX_TIMEOUT_MS = 30_000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_TTL_SECONDS = 24 * 60 * 60;

/** One immutable provider/account/destination to SecretVersion mapping. */
export interface GcpSecretVersionMapping {
  readonly providerInstanceId: string;
  readonly providerAccountId?: string;
  readonly destinationOrigin: string;
  readonly secretVersionResource?: string;
  readonly secretVersion?: string;
  readonly region?: string;
  readonly tokenType?: string;
  readonly grantedScopes?: readonly string[];
  readonly leaseTtlSeconds?: number;
  readonly requiredPermissions?: readonly string[];
}

/** Public-safe sovereignty and lifetime configuration for Secret Manager. */
export interface GcpExternalBrokerConfig {
  readonly externalProvider?: string;
  readonly projectId: string;
  readonly location?: string;
  readonly region?: string;
  readonly allowedRegions: readonly string[];
  readonly pinnedSecretManagerEndpoint: string;
  readonly secretVersionMappings?: readonly GcpSecretVersionMapping[];
  readonly secretMappings?: readonly GcpSecretVersionMapping[];
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly timeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly maxSecretBytes?: number;
  readonly externalConsentUrl?: string;
  readonly allowInsecureLoopbackHttp?: boolean;
  readonly allowLoopbackDevelopment?: boolean;
  readonly transport?: GcpSecretManagerTransport;
  readonly sdkLoader?: GcpSecretManagerSdkLoader;
  readonly loadSdk?: GcpSecretManagerSdkLoader;
  readonly consent?: ExternalConsentPort;
}

/** Fully normalized SecretVersion mapping retained after startup. */
export interface FrozenGcpSecretVersionMapping {
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly destinationOrigin: string;
  readonly secretVersionResource: string;
  readonly region?: string;
  readonly tokenType?: string;
  readonly grantedScopes?: readonly string[];
  readonly leaseTtlSeconds?: number;
  readonly requiredPermissions?: readonly string[];
}

/** Parsed, frozen values used by the production adapter after startup. */
export interface ParsedGcpExternalBrokerConfig {
  readonly externalProvider: string;
  readonly projectId: string;
  readonly location?: string;
  readonly allowedRegions: readonly string[];
  readonly endpointOrigin: string;
  readonly endpointHost: string;
  readonly mappings: readonly FrozenGcpSecretVersionMapping[];
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly timeoutMs: number;
  readonly maxPayloadBytes: number;
  readonly externalConsentUrl?: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bounded(value: unknown, maximum: number, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001F\u007F]/u.test(value)
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return value;
}

function identifier(value: unknown, label: string): string {
  const text = bounded(value, 128, label);
  if (!/^[A-Za-z0-9._:@+-]+$/u.test(text)) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return text;
}

function uniqueStrings(
  value: unknown,
  maximumItems: number,
  maximumBytes: number,
  label: string,
): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maximumItems) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  const values = value.map(item => bounded(item, maximumBytes, label));
  if (new Set(values).size !== values.length) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return Object.freeze(values);
}

function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  const keys = Object.keys(value);
  if (
    keys.some(key => !required.includes(key) && !optional.includes(key)) ||
    required.some(key => !Object.hasOwn(value, key))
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

function canonicalOrigin(value: unknown, label: string): string {
  const text = bounded(value, 2_048, label);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== text ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return url.origin;
}

function canonicalHttpsUrl(value: unknown, label: string): string {
  const text = bounded(value, 2_048, label);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  if (
    url.protocol !== 'https:' ||
    (url.href !== text && url.origin !== text) ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${label}`);
  }
  return text;
}

function loopbackHost(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '::1' || hostname === '[::1]') {
    return true;
  }
  const parts = hostname.split('.');
  return parts.length === 4 &&
    parts[0] === '127' &&
    parts.every(part =>
      /^(?:0|[1-9][0-9]{0,2})$/u.test(part) && Number(part) <= 255);
}

function endpoint(
  value: unknown,
  allowLoopback: boolean,
): Readonly<{ origin: string; host: string; hostname: string }> {
  const text = bounded(value, 2_048, 'pinnedSecretManagerEndpoint');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:pinnedSecretManagerEndpoint');
  }
  const protocolAllowed =
    url.protocol === 'https:' ||
    (allowLoopback && url.protocol === 'http:' && loopbackHost(url.hostname));
  if (
    !protocolAllowed ||
    (text !== url.origin && text !== `${url.origin}/`) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    (url.protocol === 'http:' && !loopbackHost(url.hostname))
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:pinnedSecretManagerEndpoint');
  }
  return Object.freeze({
    origin: url.origin,
    host: url.host,
    hostname: url.hostname,
  });
}

function parseResource(
  resource: string,
): Readonly<{ projectId: string; location?: string }> {
  const globalMatch =
    /^projects\/([a-z][a-z0-9-]{4,29}[a-z0-9])\/secrets\/([A-Za-z0-9_-]+)\/versions\/([1-9][0-9]*)$/u
      .exec(resource);
  const regionalMatch =
    /^projects\/([a-z][a-z0-9-]{4,29}[a-z0-9])\/locations\/([A-Za-z0-9-]+)\/secrets\/([A-Za-z0-9_-]+)\/versions\/([1-9][0-9]*)$/u
      .exec(resource);
  if (regionalMatch?.[1] && regionalMatch[2]) {
    return Object.freeze({
      projectId: regionalMatch[1],
      location: regionalMatch[2],
    });
  }
  if (globalMatch?.[1]) return Object.freeze({ projectId: globalMatch[1] });
  throw new TypeError(
    'EXTERNAL_ADAPTER_CONFIG_INVALID:secretVersionResource',
  );
}

function parseMapping(
  value: unknown,
  projectId: string,
  location: string | undefined,
  allowedRegions: readonly string[],
): FrozenGcpSecretVersionMapping {
  const record = exactKeys(
    value,
    [
      'providerInstanceId',
      'destinationOrigin',
    ],
    [
      'providerAccountId',
      'secretVersionResource',
      'secretVersion',
      'region',
      'tokenType',
      'grantedScopes',
      'leaseTtlSeconds',
      'requiredPermissions',
    ],
    'secretVersionMappings',
  );
  const providerInstanceId = identifier(
    record['providerInstanceId'],
    'providerInstanceId',
  );
  const providerAccountId =
    record['providerAccountId'] === undefined
      ? projectId
      : bounded(record['providerAccountId'], 512, 'providerAccountId');
  const destinationOrigin = canonicalOrigin(
    record['destinationOrigin'],
    'destinationOrigin',
  );
  const resourceA = record['secretVersionResource'];
  const resourceB = record['secretVersion'];
  if (
    (resourceA === undefined && resourceB === undefined) ||
    (resourceA !== undefined &&
      resourceB !== undefined &&
      resourceA !== resourceB)
  ) {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:secretVersionResource',
    );
  }
  const secretVersionResource = bounded(
    resourceA ?? resourceB,
    1_024,
    'secretVersionResource',
  );
  const parsedResource = parseResource(secretVersionResource);
  const region =
    record['region'] === undefined
      ? parsedResource.location
      : identifier(record['region'], 'region');
  if (
    parsedResource.projectId !== projectId ||
    (location !== undefined && parsedResource.location !== location) ||
    (region !== undefined && !allowedRegions.includes(region)) ||
    (parsedResource.location !== undefined &&
      region !== parsedResource.location)
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  const tokenType =
    record['tokenType'] === undefined
      ? undefined
      : bounded(record['tokenType'], 64, 'tokenType');
  const grantedScopes =
    record['grantedScopes'] === undefined
      ? undefined
      : uniqueStrings(
          record['grantedScopes'],
          64,
          256,
          'grantedScopes',
        );
  const leaseTtlSeconds =
    record['leaseTtlSeconds'] === undefined
      ? undefined
      : integer(
          record['leaseTtlSeconds'],
          300,
          1,
          MAX_TTL_SECONDS,
          'leaseTtlSeconds',
        );
  if (
    (tokenType === undefined) !== (grantedScopes === undefined) ||
    (tokenType !== undefined && leaseTtlSeconds === undefined)
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:raw secret mapping');
  }
  const requiredPermissions =
    record['requiredPermissions'] === undefined
      ? undefined
      : uniqueStrings(
          record['requiredPermissions'],
          64,
          256,
          'requiredPermissions',
        );
  return Object.freeze({
    providerInstanceId,
    providerAccountId,
    destinationOrigin,
    secretVersionResource,
    ...(region === undefined ? {} : { region }),
    ...(tokenType === undefined ? {} : { tokenType }),
    ...(grantedScopes === undefined ? {} : { grantedScopes }),
    ...(leaseTtlSeconds === undefined ? {} : { leaseTtlSeconds }),
    ...(requiredPermissions === undefined ? {} : { requiredPermissions }),
  });
}

/**
 * Closes, freezes, and verifies adapter configuration before peer load or
 * Secret Manager operation.
 */
export function parseGcpExternalBrokerConfig(
  value: unknown,
): ParsedGcpExternalBrokerConfig {
  const record = exactKeys(
    value,
    [
      'projectId',
      'allowedRegions',
      'pinnedSecretManagerEndpoint',
      'workloadIdentity',
    ],
    [
      'externalProvider',
      'location',
      'region',
      'timeoutMs',
      'maxPayloadBytes',
      'maxSecretBytes',
      'externalConsentUrl',
      'allowInsecureLoopbackHttp',
      'allowLoopbackDevelopment',
      'secretVersionMappings',
      'secretMappings',
      'transport',
      'sdkLoader',
      'loadSdk',
      'consent',
    ],
    'bundle',
  );
  const externalProvider =
    record['externalProvider'] === undefined
      ? 'gcp-secret-manager'
      : bounded(record['externalProvider'], 128, 'externalProvider');
  if (externalProvider !== 'gcp-secret-manager') {
    throw new TypeError('EXTERNAL_ADAPTER_PROVIDER_MISMATCH');
  }
  const projectId = bounded(record['projectId'], 30, 'projectId');
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(projectId)) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:projectId');
  }
  const allowedRegions = uniqueStrings(
    record['allowedRegions'],
    32,
    128,
    'allowedRegions',
  );
  if (
    record['location'] !== undefined &&
    record['region'] !== undefined &&
    record['location'] !== record['region']
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  const location =
    record['location'] !== undefined || record['region'] !== undefined
      ? identifier(record['location'] ?? record['region'], 'location')
      : undefined;
  if (location !== undefined && !allowedRegions.includes(location)) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  const identityRecord = exactKeys(
    record['workloadIdentity'],
    ['kind', 'assumptions'],
    [],
    'workloadIdentity',
  );
  const workloadIdentity = Object.freeze({
    kind: bounded(identityRecord['kind'], 128, 'workloadIdentity.kind'),
    assumptions: bounded(
      identityRecord['assumptions'],
      2_048,
      'workloadIdentity.assumptions',
    ),
  });
  const versionMappings = record['secretVersionMappings'];
  const secretMappings = record['secretMappings'];
  if (
    versionMappings !== undefined &&
    secretMappings !== undefined
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:secret mappings');
  }
  const mappingsValue = versionMappings ?? secretMappings;
  if (
    !Array.isArray(mappingsValue) ||
    mappingsValue.length < 1 ||
    mappingsValue.length > 256
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:secretVersionMappings');
  }
  const mappings = mappingsValue.map(item =>
    parseMapping(item, projectId, location, allowedRegions));
  const bindingKeys = mappings.map(
    item =>
      `${item.providerInstanceId}\u0000${item.providerAccountId}\u0000${item.destinationOrigin}\u0000${item.secretVersionResource}`,
  );
  if (new Set(bindingKeys).size !== bindingKeys.length) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:duplicate provider');
  }
  const allowInsecureLoopbackHttp =
    record['allowInsecureLoopbackHttp'] ??
    record['allowLoopbackDevelopment'];
  if (
    allowInsecureLoopbackHttp !== undefined &&
    typeof allowInsecureLoopbackHttp !== 'boolean'
  ) {
    throw new TypeError(
      'EXTERNAL_ADAPTER_CONFIG_INVALID:allowInsecureLoopbackHttp',
    );
  }
  const pinned = endpoint(
    record['pinnedSecretManagerEndpoint'],
    allowInsecureLoopbackHttp === true,
  );
  const regionalEndpointMatches =
    location === undefined
      ? /^secretmanager\.[a-z0-9-]+\.rep\.googleapis\.com$/u.test(
          pinned.hostname,
        )
      : pinned.hostname === `secretmanager.${location}.rep.googleapis.com`;
  if (
    pinned.hostname !== 'localhost' &&
    !loopbackHost(pinned.hostname) &&
    pinned.hostname !== 'secretmanager.googleapis.com' &&
    !regionalEndpointMatches
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  const externalConsentUrl =
    record['externalConsentUrl'] === undefined
      ? undefined
      : canonicalHttpsUrl(record['externalConsentUrl'], 'externalConsentUrl');
  const consent = record['consent'];
  if (
    consent !== undefined &&
    (
      !isRecord(consent) ||
      typeof consent['createAuthorizationUrl'] !== 'function'
    )
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:consent');
  }
  if (consent !== undefined && externalConsentUrl !== undefined) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:consent');
  }
  const mappedRegions = Object.freeze(
    mappings
      .map(mapping => mapping.region)
      .filter(region => region !== undefined),
  );
  const firstMappedRegion = mappedRegions[0];
  const oneRegionalCeiling =
    firstMappedRegion !== undefined &&
    mappedRegions.every(region => region === firstMappedRegion);
  if (
    !loopbackHost(pinned.hostname) &&
    oneRegionalCeiling &&
    pinned.hostname !==
      `secretmanager.${firstMappedRegion}.rep.googleapis.com`
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  if (
    !loopbackHost(pinned.hostname) &&
    !oneRegionalCeiling &&
    mappedRegions.length > 0
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
  }
  const transport = record['transport'];
  if (
    transport !== undefined &&
    (
      !isRecord(transport) ||
      typeof transport['endpointOrigin'] !== 'string' ||
      typeof transport['projectId'] !== 'string' ||
      typeof transport['accessSecretVersion'] !== 'function'
    )
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:transport');
  }
  const sdkLoader = record['sdkLoader'];
  const loadSdk = record['loadSdk'];
  if (
    (sdkLoader !== undefined && typeof sdkLoader !== 'function') ||
    (loadSdk !== undefined && typeof loadSdk !== 'function') ||
    (sdkLoader !== undefined && loadSdk !== undefined)
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:sdkLoader');
  }
  return Object.freeze({
    externalProvider,
    projectId,
    ...(location === undefined ? {} : { location }),
    allowedRegions: Object.freeze([...allowedRegions]),
    endpointOrigin: pinned.origin,
    endpointHost: pinned.host,
    mappings: Object.freeze([...mappings]),
    workloadIdentity,
    timeoutMs: integer(record['timeoutMs'], 10_000, 1, MAX_TIMEOUT_MS, 'timeoutMs'),
    maxPayloadBytes: integer(
      record['maxPayloadBytes'] ?? record['maxSecretBytes'],
      16_384,
      1,
      MAX_PAYLOAD_BYTES,
      'maxPayloadBytes',
    ),
    ...(externalConsentUrl === undefined ? {} : { externalConsentUrl }),
  });
}
