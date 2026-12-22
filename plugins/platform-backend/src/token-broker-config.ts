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
import type { Config } from '@backstage/config';
import {
  OAuth2AuthorizationBuilder,
  type PublicOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-client';
import type { CustodyMode } from '@ai-crew-suite/workflow-core';

const CONFIG_PATH = 'aiCrewSuite.tokenBroker';
const LOOKUP_SUFFIX = '/internal/v1/connections/lookup';
// P1 legacy connectionLookupUrl configuration; remove after migration in P11.
const KNOWN_KEYS = [
  'mode',
  'baseUrl',
  'externalProvider',
  'externalConsentUrl',
  'allowedPostConnectOrigins',
  'allowLoopbackPostConnectRedirect',
  'maxPendingConsentsPerPrincipal',
  'providerInstances',
  'connectionLookupUrl',
  'internalServiceToken',
];
const PROVIDER_KEYS = [
  'providerInstanceId',
  'displayName',
  'dialectId',
  'clientId',
  'authorizationUrl',
  'issuer',
  'redirectUri',
  'defaultScopes',
  'allowedScopes',
  'pkceMethod',
];
let legacyWarningEmitted = false;

/** Validated public token-broker client configuration used at plugin startup. */
export interface TokenBrokerClientRuntimeConfig {
  readonly mode: CustodyMode;
  readonly baseUrl?: string;
  readonly internalServiceToken?: string;
  readonly externalProvider?: string;
  readonly externalConsentUrl?: string;
  readonly allowedPostConnectOrigins: readonly string[];
  readonly allowLoopbackPostConnectRedirect: boolean;
  readonly maxPendingConsentsPerPrincipal: number;
  readonly providerInstances: readonly PublicOAuth2ProviderInstanceConfig[];
}

function invalid(message: string): Error {
  return new Error(`Invalid ${CONFIG_PATH}: ${message}`);
}

function requireNoUnknownKeys(config: Config, allowed: readonly string[]): void {
  const unknown = config.keys().filter(key => !allowed.includes(key));
  if (unknown.length > 0) {
    throw invalid(`unknown key ${unknown[0]}`);
  }
}

function canonicalOrigin(input: string, allowRootOnly: boolean): string {
  if (input.trim() !== input || input.includes('@')) {
    throw invalid('URL is not canonical');
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw invalid('URL must be absolute');
  }
  const loopback = parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    (parsed.protocol === 'http:' && !loopback)
  ) {
    throw invalid('URL policy is invalid');
  }
  if (allowRootOnly) {
    if (
      parsed.pathname !== '/' ||
      (input !== parsed.origin && input !== `${parsed.origin}/`)
    ) {
      throw invalid('baseUrl must be a canonical origin');
    }
    return parsed.origin;
  }
  return parsed.toString();
}

function canonicalExternalConsentUrl(input: string): string {
  const canonical = canonicalOrigin(input, false);
  if (new URL(canonical).protocol !== 'https:') {
    throw invalid('externalConsentUrl must use HTTPS');
  }
  return canonical;
}

function optionalNonBlank(
  config: Config,
  key: string,
): string | undefined {
  const value = config.getOptionalString(key);
  if (value === undefined) return undefined;
  if (value.trim().length === 0) throw invalid(`${key} must not be blank`);
  return value;
}

function parsePostConnectOrigin(input: string, allowLoopback: boolean): string {
  if (
    input.includes('*') ||
    input.includes('\\') ||
    input.trim() !== input
  ) {
    throw invalid('allowedPostConnectOrigins contains an invalid origin');
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw invalid('allowedPostConnectOrigins must contain absolute origins');
  }
  const loopback = parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (
    parsed.origin !== input ||
    parsed.pathname !== '/' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    (parsed.protocol !== 'https:' &&
      !(allowLoopback && parsed.protocol === 'http:' && loopback))
  ) {
    throw invalid('allowedPostConnectOrigins contains an invalid origin');
  }
  return parsed.origin;
}

function pendingConsentLimit(section: Config): number {
  const value = section.getOptionalNumber('maxPendingConsentsPerPrincipal') ?? 10;
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw invalid('maxPendingConsentsPerPrincipal must be an integer from 1 to 100');
  }
  return value;
}

function baseFromLookupUrl(input: string): string {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw invalid('connectionLookupUrl must be absolute');
  }
  if (parsed.pathname !== LOOKUP_SUFFIX) {
    throw invalid(`connectionLookupUrl must end with ${LOOKUP_SUFFIX}`);
  }
  const base = parsed.origin;
  canonicalOrigin(base, true);
  const canonicalLookup = new URL(LOOKUP_SUFFIX, base).toString();
  if (canonicalLookup !== input) {
    throw invalid('connectionLookupUrl is not canonical');
  }
  return base;
}

function parseProvider(
  config: Config,
): PublicOAuth2ProviderInstanceConfig {
  requireNoUnknownKeys(config, PROVIDER_KEYS);
  const pkceMethod = config.getString('pkceMethod');
  if (pkceMethod !== 'S256') {
    throw invalid('providerInstances pkceMethod must be S256');
  }
  const provider = Object.freeze({
    providerInstanceId: config.getString('providerInstanceId'),
    displayName: config.getString('displayName'),
    dialectId: config.getString('dialectId'),
    clientId: config.getString('clientId'),
    authorizationUrl: config.getString('authorizationUrl'),
    issuer: config.getString('issuer'),
    redirectUri: config.getString('redirectUri'),
    defaultScopes: Object.freeze(config.getStringArray('defaultScopes')),
    allowedScopes: Object.freeze(config.getStringArray('allowedScopes')),
    pkceMethod,
  });
  const textFields: ReadonlyArray<readonly [string, string]> = [
    [provider.providerInstanceId, 'providerInstanceId'],
    [provider.displayName, 'displayName'],
    [provider.dialectId, 'dialectId'],
    [provider.clientId, 'clientId'],
    [provider.authorizationUrl, 'authorizationUrl'],
    [provider.issuer, 'issuer'],
    [provider.redirectUri, 'redirectUri'],
  ];
  for (const [value, key] of textFields) {
    if (value.trim().length === 0) {
      throw invalid(`providerInstances ${key} must not be blank`);
    }
  }
  canonicalOrigin(provider.authorizationUrl, false);
  canonicalOrigin(provider.issuer, false);
  canonicalOrigin(provider.redirectUri, false);
  try {
    new OAuth2AuthorizationBuilder(provider);
  } catch {
    throw invalid('providerInstances public OAuth configuration is invalid');
  }
  return provider;
}

/** Parses only the public and explicitly retained legacy token-broker keys. */
export function parseTokenBrokerClientConfig(
  config: Config,
): TokenBrokerClientRuntimeConfig | undefined {
  const section = config.getOptionalConfig(CONFIG_PATH);
  if (!section) return undefined;
  requireNoUnknownKeys(section, KNOWN_KEYS);
  const baseUrlInput = optionalNonBlank(section, 'baseUrl');
  const lookupUrl = optionalNonBlank(section, 'connectionLookupUrl');
  const token = optionalNonBlank(section, 'internalServiceToken');
  if (lookupUrl && !token) {
    throw invalid(
      'connectionLookupUrl and internalServiceToken must be configured together',
    );
  }
  const lookupBase = lookupUrl ? baseFromLookupUrl(lookupUrl) : undefined;
  const baseUrl = baseUrlInput
    ? canonicalOrigin(baseUrlInput, true)
    : lookupBase;
  if (!baseUrlInput && token && lookupBase === undefined) {
    throw invalid('legacy broker configuration is invalid');
  }
  const rawMode = section.getOptionalString('mode');
  const mode = rawMode ?? (
    baseUrl && token
      ? 'kms-envelope-custody'
      : undefined
  );
  if (
    mode !== 'kms-envelope-custody' &&
    mode !== 'external-broker' &&
    mode !== 'ephemeral-interactive'
  ) {
    throw invalid('mode is required unless complete legacy configuration exists');
  }
  const externalProvider = optionalNonBlank(section, 'externalProvider');
  const externalConsentUrlInput =
    optionalNonBlank(section, 'externalConsentUrl');
  const externalConsentUrl = externalConsentUrlInput
    ? canonicalExternalConsentUrl(externalConsentUrlInput)
    : undefined;
  const allowLoopbackPostConnectRedirect =
    section.getOptionalBoolean('allowLoopbackPostConnectRedirect') ?? false;
  const allowedPostConnectOriginInputs =
    section.getOptionalStringArray('allowedPostConnectOrigins') ?? [];
  const allowedPostConnectOrigins = Object.freeze(
    allowedPostConnectOriginInputs.map(origin =>
      parsePostConnectOrigin(origin, allowLoopbackPostConnectRedirect),
    ),
  );
  if (new Set(allowedPostConnectOrigins).size !== allowedPostConnectOrigins.length) {
    throw invalid('allowedPostConnectOrigins must not contain duplicates');
  }
  if (mode === 'kms-envelope-custody' && (!baseUrl || !token)) {
    throw invalid(
      'kms-envelope-custody requires baseUrl and internalServiceToken',
    );
  }
  if (mode === 'external-broker' && !externalProvider) {
    throw invalid('external-broker requires externalProvider');
  }
  if (mode === 'external-broker' && (baseUrl || token)) {
    throw invalid('external-broker cannot mix local broker configuration');
  }
  const providerInstances = (
    section.getOptionalConfigArray('providerInstances') ?? []
  ).map(parseProvider);
  if (
    new Set(providerInstances.map(provider => provider.providerInstanceId)).size !==
    providerInstances.length
  ) {
    throw invalid('providerInstances IDs must be unique');
  }
  const usesLegacyConfig = baseUrlInput === undefined &&
    lookupUrl !== undefined &&
    token !== undefined;
  if (usesLegacyConfig && !legacyWarningEmitted) {
    legacyWarningEmitted = true;
    process.emitWarning(
      'Legacy token broker connection lookup configuration is in use',
      {
        code: 'AI_CREW_SUITE_LEGACY_TOKEN_BROKER_CONFIG',
        type: 'DeprecationWarning',
      },
    );
  }
  return Object.freeze({
    mode,
    allowedPostConnectOrigins,
    allowLoopbackPostConnectRedirect,
    maxPendingConsentsPerPrincipal: pendingConsentLimit(section),
    providerInstances: Object.freeze(providerInstances),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(token === undefined ? {} : { internalServiceToken: token }),
    ...(externalProvider === undefined ? {} : { externalProvider }),
    ...(externalConsentUrl === undefined ? {} : { externalConsentUrl }),
  });
}
