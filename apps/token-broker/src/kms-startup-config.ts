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
  CredentialEnvelopeValidationPolicy,
  KekWrapAlgorithm,
} from '@ai-crew-suite/token-broker-runtime';

/** Supported P4 provider families selected only by the broker composition root. */
export type TokenBrokerKmsProviderKind =
  | 'local-node'
  | 'vault-transit'
  | 'aws-kms'
  | 'gcp-kms'
  | 'azure-keyvault';

/** Frozen P4 environment values shared by provider selection and startup. */
export interface TokenBrokerKmsStartupConfig {
  readonly providerKind: TokenBrokerKmsProviderKind;
  readonly activeKekId: string;
  readonly activeKekVersion: string;
  readonly allowedKekIds: ReadonlySet<string>;
  readonly knownKekVersions: ReadonlyMap<string, ReadonlySet<string>>;
  readonly maxConcurrentKmsOps: number;
  readonly maxKmsQueueDepth: number;
  readonly maxStartupKekProbes: number;
  readonly pitrRetentionDays: number;
  readonly approvedKekWrapAlgorithms: ReadonlySet<KekWrapAlgorithm>;
}

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new TypeError(`${name} is required`);
  }
  return value;
}

function canonicalInteger(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  const raw = environment[name] ?? fallback;
  if (!/^(?:0|[1-9]\d*)$/u.test(raw)) {
    throw new TypeError(`${name} must use canonical decimal syntax`);
  }
  const parsed = Number(raw);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    throw new TypeError(
      `${name} must be an integer from ${minimum} to ${maximum}`,
    );
  }
  return parsed;
}

function providerKind(
  environment: NodeJS.ProcessEnv,
): TokenBrokerKmsProviderKind {
  const value = environment['TOKEN_BROKER_KMS_PROVIDER'];
  if (
    value === undefined &&
    (environment['NODE_ENV'] === 'development' ||
      environment['NODE_ENV'] === 'test')
  ) {
    return 'local-node';
  }
  if (
    value === 'local-node' ||
    value === 'vault-transit' ||
    value === 'aws-kms' ||
    value === 'gcp-kms' ||
    value === 'azure-keyvault'
  ) {
    return value;
  }
  throw new TypeError('TOKEN_BROKER_KMS_PROVIDER is invalid or missing');
}

function allowedKekIds(
  environment: NodeJS.ProcessEnv,
  activeKekId: string,
): ReadonlySet<string> {
  const raw = environment['TOKEN_BROKER_ALLOWED_KEK_IDS'];
  if (raw === undefined) return new Set([activeKekId]);
  const values = raw.split(',');
  if (values.some(value => value.trim().length === 0)) {
    throw new TypeError(
      'TOKEN_BROKER_ALLOWED_KEK_IDS contains an empty entry',
    );
  }
  const result = new Set(values.map(value => value.trim()));
  result.add(activeKekId);
  return result;
}

function knownKekVersions(
  environment: NodeJS.ProcessEnv,
  provider: TokenBrokerKmsProviderKind,
  activeKekId: string,
  activeKekVersion: string,
  ids: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const raw = environment['TOKEN_BROKER_KNOWN_KEK_VERSIONS'];
  if (raw === undefined) {
    if (provider === 'local-node' && ids.size === 1) {
      const onlyId = [...ids][0] ?? activeKekId;
      return new Map([[onlyId, new Set([activeKekVersion])]]);
    }
    throw new TypeError('TOKEN_BROKER_KNOWN_KEK_VERSIONS is required');
  }
  if (!raw.includes('=')) {
    const values = raw.split(',');
    if (
      ids.size !== 1 ||
      values.length === 0 ||
      values.some(value => !value || value !== value.trim())
    ) {
      throw new TypeError(
        'Historical KEKs require per-KEK version declarations',
      );
    }
    const set = new Set(values);
    if (!set.has(activeKekVersion)) set.add(activeKekVersion);
    const onlyId = [...ids][0] ?? activeKekId;
    return new Map([[onlyId, set]]);
  }
  const result = new Map<string, ReadonlySet<string>>();
  for (const declaration of raw.split(';')) {
    const parts = declaration.split('=');
    if (
      parts.length !== 2 ||
      parts[0] === undefined ||
      parts[1] === undefined ||
      !ids.has(parts[0]) ||
      result.has(parts[0])
    ) {
      throw new TypeError(
        'TOKEN_BROKER_KNOWN_KEK_VERSIONS is invalid',
      );
    }
    const versions = parts[1].split('|');
    if (
      versions.length === 0 ||
      versions.some(version => !version || version !== version.trim())
    ) {
      throw new TypeError(
        'TOKEN_BROKER_KNOWN_KEK_VERSIONS is invalid',
      );
    }
    result.set(parts[0], new Set(versions));
  }
  if (
    [...ids].some(id => !result.has(id)) ||
    !result.get(activeKekId)?.has(activeKekVersion)
  ) {
    throw new TypeError(
      'TOKEN_BROKER_KNOWN_KEK_VERSIONS is incomplete',
    );
  }
  return result;
}

function algorithmSet(
  provider: TokenBrokerKmsProviderKind,
): ReadonlySet<KekWrapAlgorithm> {
  switch (provider) {
    case 'local-node':
      return new Set(['HMAC-SHA256-KDF']);
    case 'azure-keyvault':
      return new Set(['RSA-OAEP-256']);
    case 'vault-transit':
    case 'aws-kms':
    case 'gcp-kms':
      return new Set(['KMS-MANAGED']);
  }
}

/** Parses and freezes all provider-neutral P4 broker environment ceilings. */
export function parseTokenBrokerKmsStartupConfig(
  environment: NodeJS.ProcessEnv = process.env,
): TokenBrokerKmsStartupConfig {
  const provider = providerKind(environment);
  if (
    provider === 'local-node' &&
    environment['NODE_ENV'] !== 'development' &&
    environment['NODE_ENV'] !== 'test' &&
    !(
      environment['NODE_ENV'] === 'production' &&
      environment['TOKEN_BROKER_CONTAINER'] === 'true' &&
      environment['TOKEN_BROKER_ALLOW_LOCAL_KMS_IN_CONTAINER'] === 'true'
    )
  ) {
    throw new TypeError(
      'LocalNodeCryptoKeyProvider requires development/test or explicit container development',
    );
  }
  const activeKekId = required(environment, 'TOKEN_BROKER_KEY_ID');
  const activeKekVersion = provider === 'local-node'
    ? (environment['TOKEN_BROKER_KEY_VERSION'] ?? 'development-v1')
    : required(environment, 'TOKEN_BROKER_KEY_VERSION');
  if (
    activeKekVersion.length === 0 ||
    activeKekVersion !== activeKekVersion.trim()
  ) {
    throw new TypeError('TOKEN_BROKER_KEY_VERSION is invalid');
  }
  const ids = allowedKekIds(environment, activeKekId);
  const versions = knownKekVersions(
    environment,
    provider,
    activeKekId,
    activeKekVersion,
    ids,
  );
  return Object.freeze({
    providerKind: provider,
    activeKekId,
    activeKekVersion,
    allowedKekIds: ids,
    knownKekVersions: versions,
    maxConcurrentKmsOps: canonicalInteger(
      environment,
      'TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS',
      '16',
      1,
    ),
    maxKmsQueueDepth: canonicalInteger(
      environment,
      'TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH',
      '64',
      0,
    ),
    maxStartupKekProbes: canonicalInteger(
      environment,
      'TOKEN_BROKER_MAX_STARTUP_KEK_PROBES',
      '32',
      1,
      128,
    ),
    pitrRetentionDays: canonicalInteger(
      environment,
      'TOKEN_BROKER_PITR_RETENTION_DAYS',
      '35',
      1,
    ),
    approvedKekWrapAlgorithms: algorithmSet(provider),
  });
}

/** Builds the exact storage validation policy from frozen startup config. */
export function credentialEnvelopePolicyFromStartupConfig(
  config: TokenBrokerKmsStartupConfig,
  providerId: string,
): CredentialEnvelopeValidationPolicy {
  return Object.freeze({
    activeProviderId: providerId,
    allowedKekIds: config.allowedKekIds,
    knownKekVersions: config.knownKekVersions,
    approvedKekWrapAlgorithms: config.approvedKekWrapAlgorithms,
  });
}
