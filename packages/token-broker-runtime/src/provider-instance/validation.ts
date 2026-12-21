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
  BrokerAccountDiscoveryConfig,
  BrokerCustomProviderInstanceConfig,
  BrokerOAuth2ProviderInstanceConfig,
  ProviderInstanceConfig,
  ResolvedProviderInstanceConfig,
} from './config.js';

const oauthKeys = new Set([
  'configKind',
  'providerInstanceId',
  'displayName',
  'dialectId',
  'providerType',
  'clientId',
  'authorizationUrl',
  'issuer',
  'redirectUri',
  'tokenUrl',
  'revocationUrl',
  'jwksUrl',
  'accountDiscovery',
  'clientSecretRef',
  'defaultScopes',
  'allowedScopes',
  'allowedApiOrigins',
  'pkceMethod',
  'requestTimeoutMs',
  'totalOperationTimeoutMs',
  'maxConcurrentUpstreamRequests',
  'approvedIssuers',
  'cloudAccountScope',
  'allowedRegions',
  'pinnedKmsEndpoint',
  'pinnedSecretManagerEndpoint',
]);
const customKeys = new Set([
  'configKind',
  'providerInstanceId',
  'displayName',
  'providerType',
  'allowedApiOrigins',
  'requestTimeoutMs',
  'totalOperationTimeoutMs',
  'maxConcurrentUpstreamRequests',
  'approvedIssuers',
  'cloudAccountScope',
  'allowedRegions',
  'pinnedKmsEndpoint',
  'pinnedSecretManagerEndpoint',
]);
const accountDiscoveryKeys = new Set([
  'endpoint',
  'apiOrigin',
  'accountIdPath',
]);
const knownDialects = new Set([
  'github',
  'atlassian',
  'oauth2-generic',
]);

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_PROVIDER_INSTANCE_INVALID:${message}`);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
  required: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      invalid(`unknown key ${key}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) {
      invalid(`missing key ${key}`);
    }
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    invalid(`${field} must be a non-empty string`);
  }
  return value;
}

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    invalid(`${field} must be an array`);
  }
  const strings = value.map(entry => nonEmptyString(entry, field));
  if (new Set(strings).size !== strings.length) {
    invalid(`${field} must contain unique values`);
  }
  return Object.freeze(strings);
}

function loopbackUrl(url: URL): boolean {
  return url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]';
}

function endpoint(value: unknown, field: string, exactOrigin = false): string {
  const raw = nonEmptyString(value, field);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    invalid(`${field} must be a valid URL`);
  }
  if (url.username || url.password) {
    invalid(`${field} must not contain userinfo`);
  }
  if (url.hash || url.search) {
    invalid(`${field} must not contain query or hash`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackUrl(url))) {
    invalid(`${field} requires HTTPS`);
  }
  if (exactOrigin && (url.pathname !== '/' || raw !== url.origin)) {
    invalid(`${field} must be a canonical origin`);
  }
  return raw;
}

function boundedInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const resolved = value === undefined
    ? fallback
    : typeof value === 'number'
      ? value
      : Number.NaN;
  if (!Number.isSafeInteger(resolved) || resolved < minimum || resolved > maximum) {
    invalid(`${field} is out of range`);
  }
  return resolved;
}

function validateAccountDiscovery(value: unknown): BrokerAccountDiscoveryConfig | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    invalid('accountDiscovery must be an object');
  }
  exactKeys(value, accountDiscoveryKeys, [...accountDiscoveryKeys]);
  return Object.freeze({
    endpoint: endpoint(value['endpoint'], 'accountDiscovery.endpoint'),
    apiOrigin: endpoint(value['apiOrigin'], 'accountDiscovery.apiOrigin', true),
    accountIdPath: stringArray(value['accountIdPath'], 'accountDiscovery.accountIdPath'),
  });
}

function validateSovereignty(
  value: Readonly<Record<string, unknown>>,
): Pick<
  ResolvedProviderInstanceConfig,
  | 'approvedIssuers'
  | 'cloudAccountScope'
  | 'allowedRegions'
  | 'pinnedKmsEndpoint'
  | 'pinnedSecretManagerEndpoint'
> {
  const approvedIssuers = value['approvedIssuers'] === undefined
    ? undefined
    : stringArray(value['approvedIssuers'], 'approvedIssuers')
        .map(item => endpoint(item, 'approvedIssuers'));
  const allowedRegions = value['allowedRegions'] === undefined
    ? undefined
    : stringArray(value['allowedRegions'], 'allowedRegions');
  return Object.freeze({
    ...(approvedIssuers === undefined
      ? {}
      : { approvedIssuers: Object.freeze(approvedIssuers) }),
    ...(value['cloudAccountScope'] === undefined
      ? {}
      : {
          cloudAccountScope: nonEmptyString(
            value['cloudAccountScope'],
            'cloudAccountScope',
          ),
        }),
    ...(allowedRegions === undefined ? {} : { allowedRegions }),
    ...(value['pinnedKmsEndpoint'] === undefined
      ? {}
      : {
          pinnedKmsEndpoint: endpoint(
            value['pinnedKmsEndpoint'],
            'pinnedKmsEndpoint',
          ),
        }),
    ...(value['pinnedSecretManagerEndpoint'] === undefined
      ? {}
      : {
          pinnedSecretManagerEndpoint: endpoint(
            value['pinnedSecretManagerEndpoint'],
            'pinnedSecretManagerEndpoint',
          ),
        }),
  });
}

function validateCommon(
  value: Readonly<Record<string, unknown>>,
): {
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly providerType: string;
  readonly allowedApiOrigins: readonly string[];
  readonly requestTimeoutMs: number;
  readonly totalOperationTimeoutMs: number;
  readonly maxConcurrentUpstreamRequests: number;
  } & ReturnType<typeof validateSovereignty> {
  const providerInstanceId = nonEmptyString(
    value['providerInstanceId'],
    'providerInstanceId',
  );
  const displayName = nonEmptyString(value['displayName'], 'displayName');
  const providerType = nonEmptyString(value['providerType'], 'providerType');
  const allowedApiOrigins = stringArray(
    value['allowedApiOrigins'],
    'allowedApiOrigins',
  ).map(origin => endpoint(origin, 'allowedApiOrigins', true));
  if (allowedApiOrigins.length === 0) {
    invalid('allowedApiOrigins must not be empty');
  }
  const requestTimeoutMs = boundedInteger(
    value['requestTimeoutMs'],
    'requestTimeoutMs',
    500,
    30_000,
    10_000,
  );
  const totalOperationTimeoutMs = boundedInteger(
    value['totalOperationTimeoutMs'],
    'totalOperationTimeoutMs',
    1_000,
    60_000,
    20_000,
  );
  if (totalOperationTimeoutMs < requestTimeoutMs) {
    invalid('totalOperationTimeoutMs must be at least requestTimeoutMs');
  }
  const maxConcurrentUpstreamRequests = boundedInteger(
    value['maxConcurrentUpstreamRequests'],
    'maxConcurrentUpstreamRequests',
    1,
    256,
    16,
  );
  return {
    providerInstanceId,
    displayName,
    providerType,
    allowedApiOrigins: Object.freeze(allowedApiOrigins),
    requestTimeoutMs,
    totalOperationTimeoutMs,
    maxConcurrentUpstreamRequests,
    ...validateSovereignty(value),
  };
}

function validateOAuth(
  config: BrokerOAuth2ProviderInstanceConfig,
): ResolvedProviderInstanceConfig {
  const value: Readonly<Record<string, unknown>> =
    Object.fromEntries(Object.entries(config));
  exactKeys(value, oauthKeys, [
    'configKind',
    'providerInstanceId',
    'displayName',
    'dialectId',
    'providerType',
    'clientId',
    'authorizationUrl',
    'issuer',
    'redirectUri',
    'tokenUrl',
    'clientSecretRef',
    'defaultScopes',
    'allowedScopes',
    'allowedApiOrigins',
    'pkceMethod',
  ]);
  if (config.configKind !== 'broker-oauth2') {
    invalid('configKind');
  }
  if (!knownDialects.has(config.dialectId)) {
    invalid('unknown dialectId');
  }
  if (config.pkceMethod !== 'S256') {
    invalid('pkceMethod must be S256');
  }
  const common = validateCommon(value);
  const defaultScopes = stringArray(config.defaultScopes, 'defaultScopes');
  const allowedScopes = stringArray(config.allowedScopes, 'allowedScopes');
  if (defaultScopes.some(scope => !allowedScopes.includes(scope))) {
    invalid('defaultScopes must be a subset of allowedScopes');
  }
  const accountDiscovery = validateAccountDiscovery(config.accountDiscovery);
  if (
    accountDiscovery &&
    new URL(accountDiscovery.endpoint).origin !== accountDiscovery.apiOrigin
  ) {
    invalid('accountDiscovery endpoint origin mismatch');
  }
  if (
    common.approvedIssuers !== undefined &&
    !common.approvedIssuers.includes(config.issuer)
  ) {
    invalid('issuer must be approved');
  }
  if (defaultScopes.length === 0 || allowedScopes.length === 0) {
    invalid('OAuth scope sets must not be empty');
  }
  return Object.freeze({
    configKind: 'broker-oauth2',
    ...common,
    dialectId: nonEmptyString(config.dialectId, 'dialectId'),
    clientId: nonEmptyString(config.clientId, 'clientId'),
    authorizationUrl: endpoint(config.authorizationUrl, 'authorizationUrl'),
    issuer: endpoint(config.issuer, 'issuer'),
    redirectUri: endpoint(config.redirectUri, 'redirectUri'),
    tokenUrl: endpoint(config.tokenUrl, 'tokenUrl'),
    ...(config.revocationUrl === undefined
      ? {}
      : { revocationUrl: endpoint(config.revocationUrl, 'revocationUrl') }),
    ...(config.jwksUrl === undefined
      ? {}
      : { jwksUrl: endpoint(config.jwksUrl, 'jwksUrl') }),
    ...(accountDiscovery === undefined ? {} : { accountDiscovery }),
    clientSecretRef: nonEmptyString(config.clientSecretRef, 'clientSecretRef'),
    defaultScopes,
    allowedScopes,
    pkceMethod: 'S256',
  });
}

function validateCustom(
  config: BrokerCustomProviderInstanceConfig,
): ResolvedProviderInstanceConfig {
  const value: Readonly<Record<string, unknown>> =
    Object.fromEntries(Object.entries(config));
  exactKeys(value, customKeys, [
    'configKind',
    'providerInstanceId',
    'displayName',
    'providerType',
    'allowedApiOrigins',
  ]);
  if (config.configKind !== 'broker-custom') {
    invalid('configKind');
  }
  return Object.freeze({
    configKind: 'broker-custom',
    ...validateCommon(value),
  });
}

/** Validates, clones, applies defaults, and freezes one provider declaration. */
export function validateProviderInstanceConfig(
  config: ProviderInstanceConfig,
): ResolvedProviderInstanceConfig {
  if (!isRecord(config)) {
    invalid('config must be an object');
  }
  return config.configKind === 'broker-oauth2'
    ? validateOAuth(config)
    : validateCustom(config);
}
