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
  registerExternalBrokerBundle,
  rehydrateCredentialLease,
  TokenBrokerClientError,
  validateExternalBrokerBundle,
  type ExternalBrokerBundleMetadataV1,
  type ExternalBrokerBundleV1,
  type ExternalConsentPort,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import {
  assertValidCredentialIntent,
  type CredentialIntent,
  type CredentialLease,
} from '@ai-crew-suite/workflow-core';
import {
  parseVaultExternalBrokerConfig,
  vaultEndpoint,
  type VaultSecretMapping,
  type ValidatedVaultExternalBrokerConfig,
} from './config.js';
import { createDynamicSecretWireLease } from './dynamic-secret-resolver.js';
import { createKvV2WireLease } from './kv-v2-resolver.js';
import { VaultRestClient } from './vault-rest-client.js';

const PACKAGE_NAME = '@ai-crew-suite/token-broker-external-vault';
const PACKAGE_VERSION = '0.0.1';

interface UnknownRecord extends Readonly<Record<string, unknown>> {}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validPrincipal(intent: CredentialIntent): boolean {
  if (!isRecord(intent.principal)) return false;
  const principal = intent.principal;
  if (principal['kind'] === 'user') {
    return Object.keys(principal).length === 2 &&
      typeof principal['entityRef'] === 'string' &&
      principal['entityRef'].trim().length > 0;
  }
  return principal['kind'] === 'service' &&
    Object.keys(principal).length === 2 &&
    typeof principal['servicePrincipalId'] === 'string' &&
    principal['servicePrincipalId'].trim().length > 0;
}

function validStanding(intent: CredentialIntent): boolean {
  if (typeof intent.standing === 'string') {
    return intent.standing === 'user' ||
      intent.standing === 'service' ||
      intent.standing === 'service+actor';
  }
  if (!isRecord(intent.standing)) return false;
  if (intent.standing['kind'] === 'user') {
    return Object.keys(intent.standing).length === 1;
  }
  return intent.standing['kind'] === 'service' &&
    Object.keys(intent.standing).length === 2 &&
    typeof intent.standing['scope'] === 'string' &&
    intent.standing['scope'].trim().length > 0;
}

function permissionsMatch(
  expected: readonly string[],
  actual: readonly string[],
): boolean {
  return expected.length === actual.length &&
    expected.every((permission, index) => permission === actual[index]);
}

function mappingForIntent(
  config: ValidatedVaultExternalBrokerConfig,
  intent: CredentialIntent,
): VaultSecretMapping {
  assertValidCredentialIntent(intent);
  if (
    typeof intent.runId !== 'string' ||
    intent.runId.trim().length === 0 ||
    typeof intent.operationKey !== 'string' ||
    intent.operationKey.trim().length === 0 ||
    !Number.isSafeInteger(intent.attempt) ||
    intent.attempt < 1 ||
    typeof intent.capabilityId !== 'string' ||
    intent.capabilityId.trim().length === 0 ||
    typeof intent.tenantRef !== 'string' ||
    intent.tenantRef.trim().length === 0 ||
    !validPrincipal(intent) ||
    !validStanding(intent) ||
    typeof intent.connectionId !== 'string' ||
    intent.connectionId.trim().length === 0 ||
    intent.providerAccountId !== config.accountId
  ) {
    throw new TypeError('CredentialIntent does not match Vault scope');
  }
  const mapping = config.mappings.find(candidate =>
    candidate.providerInstanceId === intent.destination.providerInstanceId
  );
  if (
    mapping === undefined ||
    mapping.destinationOrigin !== intent.destination.origin ||
    !permissionsMatch(mapping.requiredPermissions, intent.requiredPermissions)
  ) {
    throw new TypeError('CredentialIntent does not match configured Vault mapping');
  }
  return mapping;
}

function isWireLease(value: unknown): value is TokenBrokerWireLease {
  return isRecord(value) && value['protocolVersion'] === '1';
}

function isCredentialLease(value: unknown): value is CredentialLease {
  return isRecord(value) &&
    (value['status'] === 'granted' ||
      value['status'] === 'denied' ||
      value['status'] === 'access_lost');
}

function workloadAssumptions(
  config: ValidatedVaultExternalBrokerConfig,
): {
  readonly kind: string;
  readonly assumptions: string;
} {
  if (config.auth.mode === 'approle') {
    return Object.freeze({
      kind: 'vault-approle',
      assumptions:
        `The operator pins one AppRole login mount for account ${config.accountId} and cluster ${config.clusterId}.`,
    });
  }
  if (config.auth.mode === 'injected-workload') {
    return Object.freeze({
      kind: 'injected-vault-token',
      assumptions:
        `The injected workload source returns a scoped Vault token for account ${config.accountId} and cluster ${config.clusterId}.`,
    });
  }
  return Object.freeze({
    kind: 'vault-token',
    assumptions:
      `The operator supplies a scoped Vault token for account ${config.accountId} and cluster ${config.clusterId}.`,
  });
}

function metadata(
  config: ValidatedVaultExternalBrokerConfig,
): ExternalBrokerBundleMetadataV1 {
  return Object.freeze({
    externalProvider: config.externalProvider,
    implementationPackage: PACKAGE_NAME,
    implementationVersion: PACKAGE_VERSION,
    protocolVersion: 1,
    workloadIdentity: workloadAssumptions(config),
    consent: config.externalConsentUrl === undefined
      ? 'unsupported'
      : 'configured',
    optionalCapabilities: Object.freeze({
      binding: false,
      management: false,
      consent: config.externalConsentUrl !== undefined,
    }),
  });
}

function consentPort(
  config: ValidatedVaultExternalBrokerConfig,
): ExternalConsentPort | undefined {
  const authorizationUrl = config.externalConsentUrl;
  if (authorizationUrl === undefined) return undefined;
  return Object.freeze({
    createAuthorizationUrl: async (
      input: Parameters<ExternalConsentPort['createAuthorizationUrl']>[0],
      signal: AbortSignal,
    ) => {
      if (signal.aborted) {
        throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
      }
      if (
        !config.mappings.some(mapping =>
          mapping.providerInstanceId === input.providerInstanceId
        )
      ) {
        throw new TypeError(
          'Consent providerInstanceId does not match Vault mapping',
        );
      }
      return Object.freeze({
        status: 'external_consent',
        authorizationUrl,
      });
    },
  });
}

/** Creates and registers the sovereign Vault/OpenBao external broker bundle. */
export function createVaultExternalBrokerBundle(
  rawConfig: unknown,
): ExternalBrokerBundleV1 {
  const config = parseVaultExternalBrokerConfig(rawConfig);
  const transport = new VaultRestClient(config);
  const acquire = async (
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> => {
    const mapping = mappingForIntent(config, intent);
    const endpoint = mapping.kind === 'kv-v2'
      ? vaultEndpoint(config, `${mapping.mount}/data/${mapping.path}`)
      : vaultEndpoint(config, `${mapping.mount}/creds/${mapping.role}`);
    const response = await transport.fetch(endpoint, signal);
    const issuedAt = config.clock();
    const resolved = mapping.kind === 'kv-v2'
      ? createKvV2WireLease(intent, mapping, response, issuedAt)
      : createDynamicSecretWireLease(
          intent,
          mapping,
          response,
          issuedAt,
          config.maxCredentialTtlSeconds,
        );
    if (isWireLease(resolved)) return rehydrateCredentialLease(resolved);
    if (isCredentialLease(resolved)) return resolved;
    throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_INVALID');
  };
  const acquirePort = Object.freeze({
    acquire,
    resolve: acquire,
  });
  const consent = consentPort(config);
  const bundle = registerExternalBrokerBundle(
    Object.freeze({
      protocolVersion: 1,
      acquire: acquirePort,
      ...(consent === undefined ? {} : { consent }),
    }),
    metadata(config),
  );
  const validation = validateExternalBrokerBundle(
    bundle,
    config.externalProvider,
  );
  if (validation.status !== 'valid') {
    throw new TokenBrokerClientError('TOKEN_BROKER_CONFIG_INVALID');
  }
  return bundle;
}
