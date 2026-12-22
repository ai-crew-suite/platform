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

const CONFIG_KEYS = [
  'externalProvider',
  'pinnedVaultOrigin',
  'vaultAccount',
  'subscriptionId',
  'tenantId',
  'allowedRegions',
  'secrets',
  'workloadIdentity',
  'timeoutMs',
  'maximumSecretBytes',
  'externalConsentUrl',
  'allowLoopbackDevelopment',
];
const MAPPING_KEYS = [
  'tenantRef',
  'providerAccountId',
  'providerInstanceId',
  'destinationOrigin',
  'secretName',
  'secretVersion',
  'region',
  'grantedScopes',
];
const IDENTITY_KEYS = ['kind', 'assumptions'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const ACCOUNT = /^[a-z0-9-]{3,24}$/u;
const REGION = /^[a-z0-9][a-z0-9-]{1,63}$/u;
const SECRET_NAME = /^[A-Za-z0-9-]{1,127}$/u;
const SECRET_VERSION = /^[A-Za-z0-9-]{1,64}$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;

/** Pin for one Azure Key Vault secret and its credential destination. */
export interface AzureSecretMapping {
  readonly tenantRef: string;
  readonly providerAccountId: string;
  readonly providerInstanceId: string;
  readonly destinationOrigin: string;
  readonly secretName: string;
  readonly secretVersion: string;
  readonly region: string;
  readonly grantedScopes: readonly string[];
}

/** Public-safe assumptions for the Azure credential chain used by the adapter. */
export interface AzureWorkloadIdentity {
  readonly kind: 'azure-workload-identity' | 'default-chain';
  readonly assumptions: string;
}

/** Immutable public configuration consumed by the Azure external adapter. */
export interface AzureExternalBrokerConfig {
  readonly externalProvider: string;
  readonly pinnedVaultOrigin: string;
  readonly vaultAccount: string;
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly allowedRegions: readonly string[];
  readonly secrets: readonly AzureSecretMapping[];
  readonly workloadIdentity: AzureWorkloadIdentity;
  readonly timeoutMs?: number;
  readonly maximumSecretBytes?: number;
  readonly externalConsentUrl?: string;
  readonly allowLoopbackDevelopment?: boolean;
}

/** Narrow injection point for Azure optional-peer loading and SDK transport. */
export interface AzureExternalBrokerDependencies {
  readonly transport?: AzureSecretTransport;
  readonly loadOptionalPeer?: AzureOptionalPeerLoader;
  readonly now?: () => Date;
}

/** One operation performed against an exact Key Vault secret version. */
export interface AzureSecretTransport {
  getSecret(
    secretName: string,
    secretVersion: string,
    options: {
      readonly abortSignal: AbortSignal;
      readonly timeoutMs: number;
    },
  ): Promise<unknown>;
}

/** Loads one named optional peer without requiring it at package installation. */
export type AzureOptionalPeerLoader = (
  packageName: string,
) => Promise<unknown>;

/** Fully validated internal Azure configuration retained by the adapter. */
export interface ParsedAzureExternalBrokerConfig {
  readonly externalProvider: string;
  readonly pinnedVaultOrigin: string;
  readonly vaultAccount: string;
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly allowedRegions: ReadonlySet<string>;
  readonly secrets: readonly AzureSecretMapping[];
  readonly workloadIdentity: AzureWorkloadIdentity;
  readonly timeoutMs: number;
  readonly maximumSecretBytes: number;
  readonly externalConsentUrl: string | undefined;
  readonly allowLoopbackDevelopment: boolean;
}

/** Narrows an object boundary without exposing mutable array records. */
export function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Requires a record to contain only the supplied closed key names. */
export function exactRecord(
  value: unknown,
  allowedKeys: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(key =>
      typeof key !== 'string' ||
      !allowedKeys.includes(key)
    )
  ) {
    return undefined;
  }
  return value;
}

/** Throws a stable startup classification without interpolating configured values. */
export function configInvalid(detail: string): never {
  throw new TypeError(`EXTERNAL_ADAPTER_CONFIG_INVALID:${detail}`);
}

function boundedString(
  value: unknown,
  detail: string,
  maximum: number,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > maximum ||
    CONTROL.test(value)
  ) {
    configInvalid(detail);
  }
  return value;
}

function canonicalOrigin(
  value: unknown,
  detail: string,
  allowLoopbackDevelopment: boolean,
): string {
  const text = boundedString(value, detail, 2_048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    configInvalid(detail);
  }
  const hostname = url.hostname.toLowerCase();
  const loopback =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';
  if (
    url.origin !== text ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    (url.protocol !== 'https:' &&
      !(allowLoopbackDevelopment && loopback && url.protocol === 'http:'))
  ) {
    configInvalid(detail);
  }
  return url.origin;
}

function account(
  value: unknown,
  allowLoopbackDevelopment: boolean,
): string {
  const parsed = boundedString(value, 'vault account', 24).toLowerCase();
  if (
    parsed !== value ||
    (!ACCOUNT.test(parsed) &&
      !(allowLoopbackDevelopment && parsed === 'localhost'))
  ) {
    configInvalid('vault account');
  }
  return parsed;
}

function uuid(value: unknown, detail: string): string {
  const parsed = boundedString(value, detail, 36).toLowerCase();
  if (parsed !== value || !UUID.test(parsed)) configInvalid(detail);
  return parsed;
}

function region(value: unknown): string {
  const parsed = boundedString(value, 'region', 64).toLowerCase();
  if (parsed !== value || !REGION.test(parsed)) configInvalid('region');
  return parsed;
}

function scopes(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    configInvalid('granted scopes');
  }
  const parsed: string[] = [];
  for (const candidate of value) {
    const scope = boundedString(candidate, 'granted scope', 256);
    if (parsed.includes(scope)) configInvalid('granted scopes');
    parsed.push(scope);
  }
  return Object.freeze(parsed);
}

function verifyVaultOrigin(
  origin: string,
  vaultAccount: string,
  allowLoopbackDevelopment: boolean,
): void {
  const url = new URL(origin);
  if (allowLoopbackDevelopment && url.protocol === 'http:') {
    if (vaultAccount !== 'localhost') configInvalid('vault origin');
    return;
  }
  const suffixes = [
    '.vault.azure.net',
    '.vault.azure.cn',
    '.vault.usgovcloudapi.net',
    '.vault.microsoftazure.de',
  ];
  const matches = suffixes.some(
    suffix => url.hostname.toLowerCase() === `${vaultAccount}${suffix}`,
  );
  if (!matches) configInvalid('vault origin');
}

function mapping(
  value: unknown,
  allowedRegions: ReadonlySet<string>,
  allowLoopbackDevelopment: boolean,
): AzureSecretMapping {
  const record = exactRecord(value, MAPPING_KEYS);
  if (!record || MAPPING_KEYS.some(key => !Object.hasOwn(record, key))) {
    configInvalid('secret mapping shape');
  }
  const tenantRef = boundedString(record['tenantRef'], 'tenant reference', 256);
  const providerAccountId = boundedString(
    record['providerAccountId'],
    'provider account',
    256,
  );
  const providerInstanceId = boundedString(
    record['providerInstanceId'],
    'provider instance',
    256,
  );
  const destinationOrigin = canonicalOrigin(
    record['destinationOrigin'],
    'destination origin',
    allowLoopbackDevelopment,
  );
  const secretName = boundedString(record['secretName'], 'secret name', 127);
  const secretVersion = boundedString(
    record['secretVersion'],
    'secret version',
    64,
  );
  const mappingRegion = region(record['region']);
  if (
    !SECRET_NAME.test(secretName) ||
    !SECRET_VERSION.test(secretVersion) ||
    !allowedRegions.has(mappingRegion)
  ) {
    configInvalid('secret mapping');
  }
  return Object.freeze({
    tenantRef,
    providerAccountId,
    providerInstanceId,
    destinationOrigin,
    secretName,
    secretVersion,
    region: mappingRegion,
    grantedScopes: scopes(record['grantedScopes']),
  });
}

/** Validates and freezes the exact Azure adapter configuration boundary. */
export function parseAzureExternalBrokerConfig(
  value: unknown,
): ParsedAzureExternalBrokerConfig {
  const record = exactRecord(value, CONFIG_KEYS);
  if (!record) configInvalid('shape');
  const externalProvider = boundedString(
    record['externalProvider'],
    'external provider',
    128,
  );
  if (
    externalProvider !== 'azure-key-vault-secrets' &&
    externalProvider !== 'azure-keyvault-secrets'
  ) {
    configInvalid('external provider');
  }
  const allowLoopbackDevelopment =
    record['allowLoopbackDevelopment'] === undefined
      ? false
      : record['allowLoopbackDevelopment'];
  if (typeof allowLoopbackDevelopment !== 'boolean') {
    configInvalid('loopback development');
  }
  const vaultAccount = account(
    record['vaultAccount'],
    allowLoopbackDevelopment,
  );
  const pinnedVaultOrigin = canonicalOrigin(
    record['pinnedVaultOrigin'],
    'vault origin',
    allowLoopbackDevelopment,
  );
  verifyVaultOrigin(
    pinnedVaultOrigin,
    vaultAccount,
    allowLoopbackDevelopment,
  );
  const subscriptionId = uuid(record['subscriptionId'], 'subscription');
  const tenantId = uuid(record['tenantId'], 'tenant');
  if (
    !Array.isArray(record['allowedRegions']) ||
    record['allowedRegions'].length < 1 ||
    record['allowedRegions'].length > 32
  ) {
    configInvalid('allowed regions');
  }
  const allowedRegions = new Set<string>();
  for (const candidate of record['allowedRegions']) {
    const parsed = region(candidate);
    if (allowedRegions.has(parsed)) configInvalid('allowed regions');
    allowedRegions.add(parsed);
  }
  if (
    !Array.isArray(record['secrets']) ||
    record['secrets'].length < 1 ||
    record['secrets'].length > 256
  ) {
    configInvalid('secret mappings');
  }
  const secrets: AzureSecretMapping[] = [];
  const destinations = new Set<string>();
  for (const candidate of record['secrets']) {
    const parsed = mapping(
      candidate,
      allowedRegions,
      allowLoopbackDevelopment,
    );
    const identity =
      `${parsed.tenantRef}\u0000${parsed.providerInstanceId}\u0000` +
      parsed.destinationOrigin;
    if (destinations.has(identity)) configInvalid('duplicate secret mapping');
    destinations.add(identity);
    secrets.push(parsed);
  }
  const workload = exactRecord(record['workloadIdentity'], IDENTITY_KEYS);
  if (
    !workload ||
    !Object.hasOwn(workload, 'kind') ||
    !Object.hasOwn(workload, 'assumptions') ||
    (workload['kind'] !== 'azure-workload-identity' &&
      workload['kind'] !== 'default-chain')
  ) {
    configInvalid('workload identity');
  }
  const assumptions = boundedString(
    workload['assumptions'],
    'workload identity assumptions',
    2_048,
  );
  const timeoutCandidate = record['timeoutMs'] ?? 5_000;
  const maximumSecretCandidate = record['maximumSecretBytes'] ?? 32_768;
  if (
    typeof timeoutCandidate !== 'number' ||
    !Number.isSafeInteger(timeoutCandidate) ||
    timeoutCandidate < 1 ||
    timeoutCandidate > 60_000
  ) {
    configInvalid('timeout');
  }
  if (
    typeof maximumSecretCandidate !== 'number' ||
    !Number.isSafeInteger(maximumSecretCandidate) ||
    maximumSecretCandidate < 1 ||
    maximumSecretCandidate > 262_144
  ) {
    configInvalid('secret byte ceiling');
  }
  const externalConsentUrl =
    record['externalConsentUrl'] === undefined
      ? undefined
      : canonicalOrigin(
          record['externalConsentUrl'],
          'external consent URL',
          allowLoopbackDevelopment,
        );
  return Object.freeze({
    externalProvider,
    pinnedVaultOrigin,
    vaultAccount,
    subscriptionId,
    tenantId,
    allowedRegions,
    secrets: Object.freeze(secrets),
    workloadIdentity: Object.freeze({
      kind: workload['kind'],
      assumptions,
    }),
    timeoutMs: timeoutCandidate,
    maximumSecretBytes: maximumSecretCandidate,
    externalConsentUrl,
    allowLoopbackDevelopment,
  });
}
