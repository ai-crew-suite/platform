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
  ExternalJsonHttpError,
  type ExternalDnsResolutionPolicy,
  type ExternalResolvedAddressPolicy,
} from '@ai-crew-suite/token-broker-client';

/** Vault token supplied directly by an operator-managed workload identity. */
export interface VaultTokenAuthConfig {
  readonly mode: 'token';
  readonly token: string;
}

/** Vault AppRole credentials exchanged against one exact configured login mount. */
export interface VaultAppRoleAuthConfig {
  readonly mode: 'approle';
  readonly mount: string;
  readonly roleId: string;
  readonly secretId: string;
}

/** Pre-exchanged Vault token obtained from an injected workload identity source. */
export interface VaultInjectedWorkloadAuthConfig {
  readonly mode: 'injected-workload';
  readonly tokenProvider: () => Promise<string>;
}

/** Authentication sources accepted by the Vault adapter. */
export type VaultAuthConfig =
  | VaultTokenAuthConfig
  | VaultAppRoleAuthConfig
  | VaultInjectedWorkloadAuthConfig;

/** One immutable provider-to-KV-v2 path binding. */
export interface VaultKvV2Mapping {
  readonly kind: 'kv-v2';
  readonly providerInstanceId: string;
  readonly mount: string;
  readonly path: string;
  readonly secretField: string;
  readonly destinationOrigin: string;
  readonly requiredPermissions: readonly string[];
  readonly tokenType: string;
  readonly leaseTtlSeconds: number;
}

/** One immutable provider-to-dynamic-secret role binding. */
export interface VaultDynamicSecretMapping {
  readonly kind: 'dynamic';
  readonly providerInstanceId: string;
  readonly mount: string;
  readonly role: string;
  readonly destinationOrigin: string;
  readonly requiredPermissions: readonly string[];
  readonly tokenType: string;
  readonly credentialFields: readonly string[];
}

/** Immutable provider secret mappings owned by the Vault adapter. */
export type VaultSecretMapping =
  | VaultKvV2Mapping
  | VaultDynamicSecretMapping;

/** Closed sovereign configuration for the Vault/OpenBao REST adapter. */
export interface VaultExternalBrokerConfig {
  readonly externalProvider: string;
  readonly pinnedSecretManagerEndpoint: string;
  readonly namespace?: string;
  readonly accountId: string;
  readonly clusterId: string;
  readonly auth: VaultAuthConfig;
  readonly mappings: readonly VaultSecretMapping[];
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxCredentialTtlSeconds?: number;
  readonly externalConsentUrl?: string;
  readonly clock?: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureLoopbackHttp?: boolean;
  readonly dnsResolutionPolicy?: ExternalDnsResolutionPolicy;
  readonly resolvedAddressPolicy?: ExternalResolvedAddressPolicy;
}

/** Parsed, frozen configuration used by every runtime operation. */
export interface ValidatedVaultExternalBrokerConfig {
  readonly externalProvider: string;
  readonly endpointOrigin: string;
  readonly namespace?: string;
  readonly accountId: string;
  readonly clusterId: string;
  readonly auth: VaultAuthConfig;
  readonly mappings: readonly VaultSecretMapping[];
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxCredentialTtlSeconds: number;
  readonly externalConsentUrl?: string;
  readonly clock: () => Date;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureLoopbackHttp: boolean;
  readonly dnsResolutionPolicy?: ExternalDnsResolutionPolicy;
  readonly resolvedAddressPolicy?: ExternalResolvedAddressPolicy;
}

interface RawRecord extends Readonly<Record<string, unknown>> {}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_MAX_CREDENTIAL_TTL_SECONDS = 3_600;
const MAX_MAX_CREDENTIAL_TTL_SECONDS = 24 * 60 * 60;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/u;
const SAFE_PATH = /^[A-Za-z0-9._~/-]+$/u;

function invalidConfig(): ExternalJsonHttpError {
  return new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFetchImplementation(
  value: unknown,
): value is typeof fetch {
  return typeof value === 'function';
}

function isDnsResolutionPolicy(
  value: unknown,
): value is ExternalDnsResolutionPolicy {
  return typeof value === 'function';
}

function isResolvedAddressPolicy(
  value: unknown,
): value is ExternalResolvedAddressPolicy {
  return typeof value === 'function';
}

function closedRecord(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
): RawRecord | undefined {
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

function boundedString(
  value: unknown,
  maximum: number,
): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

function boundedStringArray(
  value: unknown,
  maximumItems: number,
  maximumItemBytes: number,
): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximumItems) {
    return undefined;
  }
  const values: string[] = [];
  for (const entry of value) {
    const parsed = boundedString(entry, maximumItemBytes);
    if (parsed === undefined || values.includes(parsed)) return undefined;
    values.push(parsed);
  }
  return Object.freeze(values);
}

function positiveInteger(
  value: unknown,
  maximum: number,
): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= maximum
    ? value
    : undefined;
}

function canonicalOrigin(
  value: unknown,
  allowLoopbackHttp: boolean,
): string | undefined {
  const text = boundedString(value, 2_048);
  if (text === undefined) return undefined;
  try {
    const parsed = new URL(text);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.hash.length > 0 ||
      parsed.search.length > 0 ||
      parsed.pathname !== '/' ||
      text !== parsed.origin ||
      (parsed.protocol === 'http:' &&
        (!allowLoopbackHttp ||
          !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)))
    ) {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function canonicalPinnedUrl(
  value: unknown,
  allowLoopbackHttp: boolean,
): string | undefined {
  const text = boundedString(value, 2_048);
  if (text === undefined) return undefined;
  try {
    const parsed = new URL(text);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.hash.length > 0 ||
      (parsed.href !== text && text !== parsed.origin) ||
      (parsed.protocol === 'http:' &&
        (!allowLoopbackHttp ||
          !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)))
    ) {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

function safePath(value: unknown): string | undefined {
  const text = boundedString(value, 1_024);
  if (
    text === undefined ||
    !SAFE_PATH.test(text) ||
    text.startsWith('/') ||
    text.endsWith('/') ||
    text.includes('//') ||
    text.split('/').includes('..') ||
    text.split('/').includes('.')
  ) {
    return undefined;
  }
  return text;
}

function safeSegment(value: unknown): string | undefined {
  const text = boundedString(value, 256);
  return text !== undefined && SAFE_PATH_SEGMENT.test(text)
    ? text
    : undefined;
}

function parseTokenAuth(value: unknown): VaultTokenAuthConfig | undefined {
  const record = closedRecord(value, ['mode', 'token'], ['mode', 'token']);
  const token = record ? boundedString(record['token'], 16_384) : undefined;
  return record?.['mode'] === 'token' && token !== undefined
    ? Object.freeze({ mode: 'token', token })
    : undefined;
}

function parseAppRoleAuth(
  value: unknown,
): VaultAppRoleAuthConfig | undefined {
  const record = closedRecord(
    value,
    ['mode', 'mount', 'roleId', 'secretId'],
    ['mode', 'mount', 'roleId', 'secretId'],
  );
  const mount = record ? safeSegment(record['mount']) : undefined;
  const roleId = record ? boundedString(record['roleId'], 4_096) : undefined;
  const secretId = record ? boundedString(record['secretId'], 4_096) : undefined;
  return record?.['mode'] === 'approle' &&
    mount !== undefined &&
    roleId !== undefined &&
    secretId !== undefined
    ? Object.freeze({ mode: 'approle', mount, roleId, secretId })
    : undefined;
}

function parseInjectedAuth(
  value: unknown,
): VaultInjectedWorkloadAuthConfig | undefined {
  const record = closedRecord(
    value,
    ['mode', 'tokenProvider'],
    ['mode', 'tokenProvider'],
  );
  if (
    record?.['mode'] !== 'injected-workload' ||
    typeof record['tokenProvider'] !== 'function'
  ) {
    return undefined;
  }
  const candidate = record['tokenProvider'];
  return Object.freeze({
    mode: 'injected-workload',
    tokenProvider: async () => {
      const result: unknown = await Reflect.apply(candidate, undefined, []);
      if (typeof result !== 'string') {
        throw invalidConfig();
      }
      return result;
    },
  });
}

function parseAuth(value: unknown): VaultAuthConfig | undefined {
  return parseTokenAuth(value) ??
    parseAppRoleAuth(value) ??
    parseInjectedAuth(value);
}

function parseKvMapping(
  value: RawRecord,
): VaultKvV2Mapping | undefined {
  const record = closedRecord(value, [
    'kind',
    'providerInstanceId',
    'mount',
    'path',
    'secretField',
    'destinationOrigin',
    'requiredPermissions',
    'tokenType',
    'leaseTtlSeconds',
  ], [
    'kind',
    'providerInstanceId',
    'mount',
    'path',
    'secretField',
    'destinationOrigin',
    'requiredPermissions',
    'tokenType',
    'leaseTtlSeconds',
  ]);
  if (!record || record['kind'] !== 'kv-v2') return undefined;
  const providerInstanceId = boundedString(
    record['providerInstanceId'],
    256,
  );
  const mount = safeSegment(record['mount']);
  const path = safePath(record['path']);
  const secretField = boundedString(record['secretField'], 256);
  const destinationOrigin = canonicalOrigin(record['destinationOrigin'], true);
  const requiredPermissions = boundedStringArray(
    record['requiredPermissions'],
    64,
    256,
  );
  const tokenType = boundedString(record['tokenType'], 64);
  const leaseTtlSeconds = positiveInteger(
    record['leaseTtlSeconds'],
    MAX_MAX_CREDENTIAL_TTL_SECONDS,
  );
  if (
    providerInstanceId === undefined ||
    mount === undefined ||
    path === undefined ||
    secretField === undefined ||
    destinationOrigin === undefined ||
    requiredPermissions === undefined ||
    tokenType === undefined ||
    leaseTtlSeconds === undefined
  ) {
    return undefined;
  }
  return Object.freeze({
    kind: 'kv-v2',
    providerInstanceId,
    mount,
    path,
    secretField,
    destinationOrigin,
    requiredPermissions,
    tokenType,
    leaseTtlSeconds,
  });
}

function parseDynamicMapping(
  value: RawRecord,
): VaultDynamicSecretMapping | undefined {
  const record = closedRecord(value, [
    'kind',
    'providerInstanceId',
    'mount',
    'role',
    'destinationOrigin',
    'requiredPermissions',
    'tokenType',
    'credentialFields',
  ], [
    'kind',
    'providerInstanceId',
    'mount',
    'role',
    'destinationOrigin',
    'requiredPermissions',
    'tokenType',
    'credentialFields',
  ]);
  if (!record || record['kind'] !== 'dynamic') return undefined;
  const providerInstanceId = boundedString(
    record['providerInstanceId'],
    256,
  );
  const mount = safeSegment(record['mount']);
  const role = safePath(record['role']);
  const destinationOrigin = canonicalOrigin(record['destinationOrigin'], true);
  const requiredPermissions = boundedStringArray(
    record['requiredPermissions'],
    64,
    256,
  );
  const tokenType = boundedString(record['tokenType'], 64);
  const credentialFields = boundedStringArray(
    record['credentialFields'],
    16,
    256,
  );
  if (
    providerInstanceId === undefined ||
    mount === undefined ||
    role === undefined ||
    destinationOrigin === undefined ||
    requiredPermissions === undefined ||
    tokenType === undefined ||
    credentialFields === undefined
  ) {
    return undefined;
  }
  return Object.freeze({
    kind: 'dynamic',
    providerInstanceId,
    mount,
    role,
    destinationOrigin,
    requiredPermissions,
    tokenType,
    credentialFields,
  });
}

function parseMapping(value: unknown): VaultSecretMapping | undefined {
  if (!isRecord(value)) return undefined;
  return value['kind'] === 'kv-v2'
    ? parseKvMapping(value)
    : value['kind'] === 'dynamic'
      ? parseDynamicMapping(value)
      : undefined;
}

function parseMappings(value: unknown): readonly VaultSecretMapping[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 128) {
    return undefined;
  }
  const mappings: VaultSecretMapping[] = [];
  const providers = new Set<string>();
  for (const raw of value) {
    const mapping = parseMapping(raw);
    if (!mapping || providers.has(mapping.providerInstanceId)) return undefined;
    providers.add(mapping.providerInstanceId);
    mappings.push(mapping);
  }
  return Object.freeze(mappings);
}

/** Parses and freezes one fail-closed adapter configuration. */
export function parseVaultExternalBrokerConfig(
  value: unknown,
): ValidatedVaultExternalBrokerConfig {
  const record = closedRecord(value, [
    'externalProvider',
    'pinnedSecretManagerEndpoint',
    'namespace',
    'accountId',
    'clusterId',
    'auth',
    'mappings',
    'timeoutMs',
    'maxResponseBytes',
    'maxCredentialTtlSeconds',
    'externalConsentUrl',
    'clock',
    'fetchImpl',
    'allowInsecureLoopbackHttp',
    'dnsResolutionPolicy',
    'resolvedAddressPolicy',
  ], [
    'externalProvider',
    'pinnedSecretManagerEndpoint',
    'accountId',
    'clusterId',
    'auth',
    'mappings',
  ]);
  const allowInsecureLoopbackHttp =
    record?.['allowInsecureLoopbackHttp'] === true;
  const externalProvider = record
    ? boundedString(record['externalProvider'], 128)
    : undefined;
  const endpointOrigin = record
    ? canonicalOrigin(
        record['pinnedSecretManagerEndpoint'],
        allowInsecureLoopbackHttp,
      )
    : undefined;
  const namespaceValue = record?.['namespace'];
  const namespace = namespaceValue === undefined
    ? undefined
    : boundedString(namespaceValue, 256);
  const accountId = record ? boundedString(record['accountId'], 256) : undefined;
  const clusterId = record ? boundedString(record['clusterId'], 256) : undefined;
  const auth = record ? parseAuth(record['auth']) : undefined;
  const mappings = record ? parseMappings(record['mappings']) : undefined;
  const timeoutMsValue = record?.['timeoutMs'];
  const timeoutMs = timeoutMsValue === undefined
    ? DEFAULT_TIMEOUT_MS
    : positiveInteger(timeoutMsValue, 30_000);
  const responseBytesValue = record?.['maxResponseBytes'];
  const maxResponseBytes = responseBytesValue === undefined
    ? DEFAULT_MAX_RESPONSE_BYTES
    : positiveInteger(responseBytesValue, 1_048_576);
  const ttlValue = record?.['maxCredentialTtlSeconds'];
  const maxCredentialTtlSeconds = ttlValue === undefined
    ? DEFAULT_MAX_CREDENTIAL_TTL_SECONDS
    : positiveInteger(ttlValue, MAX_MAX_CREDENTIAL_TTL_SECONDS);
  const consentValue = record?.['externalConsentUrl'];
  const externalConsentUrl = consentValue === undefined
    ? undefined
    : canonicalPinnedUrl(consentValue, allowInsecureLoopbackHttp);
  const fetchImpl = record?.['fetchImpl'];
  const clock = record?.['clock'];
  const dnsResolutionPolicy = record?.['dnsResolutionPolicy'];
  const resolvedAddressPolicy = record?.['resolvedAddressPolicy'];
  if (
    externalProvider === undefined ||
    endpointOrigin === undefined ||
    (namespaceValue !== undefined && namespace === undefined) ||
    accountId === undefined ||
    clusterId === undefined ||
    auth === undefined ||
    mappings === undefined ||
    timeoutMs === undefined ||
    maxResponseBytes === undefined ||
    maxCredentialTtlSeconds === undefined ||
    (consentValue !== undefined && externalConsentUrl === undefined) ||
    (clock !== undefined && typeof clock !== 'function') ||
    (fetchImpl !== undefined && !isFetchImplementation(fetchImpl)) ||
    (dnsResolutionPolicy !== undefined &&
      !isDnsResolutionPolicy(dnsResolutionPolicy)) ||
    (resolvedAddressPolicy !== undefined &&
      !isResolvedAddressPolicy(resolvedAddressPolicy)) ||
    mappings.some(mapping =>
      !mapping.destinationOrigin.startsWith('https:') &&
      !allowInsecureLoopbackHttp
    ) ||
    mappings.some(mapping =>
      mapping.kind === 'kv-v2' &&
      mapping.leaseTtlSeconds > maxCredentialTtlSeconds
    )
  ) {
    throw invalidConfig();
  }
  return Object.freeze({
    externalProvider,
    endpointOrigin,
    ...(namespace === undefined ? {} : { namespace }),
    accountId,
    clusterId,
    auth,
    mappings,
    timeoutMs,
    maxResponseBytes,
    maxCredentialTtlSeconds,
    ...(externalConsentUrl === undefined ? {} : { externalConsentUrl }),
    clock: typeof clock === 'function'
      ? () => {
          const clockValue: unknown = Reflect.apply(clock, undefined, []);
          if (
            !(clockValue instanceof Date) ||
            Number.isNaN(clockValue.getTime())
          ) {
            throw invalidConfig();
          }
          return new Date(clockValue.getTime());
        }
      : () => new Date(),
    ...(isFetchImplementation(fetchImpl) ? { fetchImpl } : {}),
    allowInsecureLoopbackHttp,
    ...(isDnsResolutionPolicy(dnsResolutionPolicy)
      ? { dnsResolutionPolicy }
      : {}),
    ...(isResolvedAddressPolicy(resolvedAddressPolicy)
      ? { resolvedAddressPolicy }
      : {}),
  });
}

/** Builds one exact Vault API endpoint from operator-owned path segments. */
export function vaultEndpoint(
  config: ValidatedVaultExternalBrokerConfig,
  path: string,
): string {
  const parsedPath = safePath(path);
  if (parsedPath === undefined) throw invalidConfig();
  return `${config.endpointOrigin}/v1/${parsedPath}`;
}
