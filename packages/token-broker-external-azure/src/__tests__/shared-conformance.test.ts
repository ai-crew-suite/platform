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
import { describe, expect, it } from 'vitest';
import {
  externalBrokerBundleMetadata,
  registerExternalBrokerBundle,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  runExternalBrokerConformanceSuite,
  type ExternalBrokerConformanceScenario,
  type ExternalBrokerHarness,
  type ExternalBrokerHarnessFactory,
} from '@ai-crew-suite/token-broker-external-testkit';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import {
  createAzureExternalBrokerBundle,
  type AzureExternalBrokerConfig,
  type AzureSecretTransport,
} from '../index.js';

const EXPIRES_AT = new Date('2099-02-01T00:05:00.000Z');
const CANARY = 'shared-azure-secret-canary';
const CONFIG: AzureExternalBrokerConfig = Object.freeze({
  externalProvider: 'azure-key-vault-secrets',
  pinnedVaultOrigin: 'https://shared-vault.vault.azure.net',
  vaultAccount: 'shared-vault',
  tenantId: '11111111-1111-4111-8111-111111111111',
  subscriptionId: '22222222-2222-4222-8222-222222222222',
  allowedRegions: Object.freeze(['eastus2']),
  secrets: Object.freeze([
    Object.freeze({
      tenantRef: 'shared-tenant',
      providerAccountId: 'shared-account',
      providerInstanceId: 'azure-shared-provider',
      destinationOrigin: 'https://shared-api.example.com',
      secretName: 'shared-token',
      secretVersion: 'abcdef0123456789abcdef0123456789',
      region: 'eastus2',
      grantedScopes: Object.freeze(['read:shared']),
    }),
  ]),
  workloadIdentity: Object.freeze({
    kind: 'azure-workload-identity',
    assumptions:
      'The workload identity can read only the pinned shared vault secret.',
  }),
  timeoutMs: 10,
  maximumSecretBytes: 4_096,
});

const VALID_INTENT: CredentialIntent = Object.freeze({
  runId: 'shared-run',
  operationKey: 'shared-operation',
  attempt: 1,
  tenantRef: createTenantRef('shared-tenant'),
  principal: Object.freeze({
    kind: 'service',
    servicePrincipalId: 'shared-principal',
  }),
  capabilityId: 'shared-capability',
  standing: 'service',
  connectionId: 'shared-connection',
  providerAccountId: 'shared-account',
  destination: Object.freeze({
    providerInstanceId: 'azure-shared-provider',
    origin: 'https://shared-api.example.com',
  }),
  requiredPermissions: Object.freeze(['read:shared']),
  allowedOrigins: Object.freeze(['https://shared-api.example.com']),
});

const KEY_VAULT_PEER = '@azure/keyvault-secrets';
const KEY_VAULT_INSTALL_GUIDANCE =
  'yarn workspace @ai-crew-suite/token-broker-external-azure ' +
  `add ${KEY_VAULT_PEER}`;

function wireValue(options: {
  readonly destinationOrigin?: string;
  readonly grantedScopes?: readonly string[];
} = {}): string {
  return JSON.stringify({
    protocolVersion: '1',
    issuedAtUtc: '2026-02-01T00:00:00.000Z',
    expiresAtUtc: EXPIRES_AT.toISOString(),
    accessToken: CANARY,
    tokenType: 'Bearer',
    destinationOrigin:
      options.destinationOrigin ?? 'https://shared-api.example.com',
    grantedScopes: options.grantedScopes ?? ['read:shared'],
  });
}

function secretResponse(options: {
  readonly value?: string;
  readonly id?: string;
  readonly enabled?: boolean;
  readonly account?: string;
} = {}): Readonly<Record<string, unknown>> {
  return Object.freeze({
    id:
      options.id ??
      'https://shared-vault.vault.azure.net/secrets/shared-token/' +
        'abcdef0123456789abcdef0123456789',
    name: 'shared-token',
    properties: Object.freeze({
      version: 'abcdef0123456789abcdef0123456789',
      enabled: options.enabled ?? true,
      expiresOn: new Date('2099-02-01T00:10:00.000Z'),
      tags: Object.freeze({
        'ai-crew-suite-vault-account-id':
          options.account ?? 'shared-vault',
        'ai-crew-suite-subscription-id':
          '22222222-2222-4222-8222-222222222222',
        'ai-crew-suite-region': 'eastus2',
      }),
    }),
    value: options.value ?? wireValue(),
  });
}

function moduleNotFound(packageName: string): Error {
  return Object.assign(
    new Error(`Cannot find package '${packageName}' imported from adapter`),
    { code: 'ERR_MODULE_NOT_FOUND' },
  );
}

function scenarioTransport(
  scenario: ExternalBrokerConformanceScenario,
  counters: {
    incrementUpstream: () => void;
  },
): AzureSecretTransport {
  return Object.freeze({
    async getSecret(
      _name: string,
      _version: string,
      options: {
        readonly abortSignal: AbortSignal;
        readonly timeoutMs: number;
      },
    ): Promise<unknown> {
      counters.incrementUpstream();
      if (scenario === 'denied') {
        throw Object.freeze({
          code: 'SecretNotFound',
          statusCode: 404,
        });
      }
      if (scenario === 'access_lost') {
        return secretResponse({ enabled: false });
      }
      if (scenario === 'redirect') {
        throw Object.freeze({
          code: 'RedirectRejected',
          statusCode: 302,
        });
      }
      if (scenario === 'origin_drift') {
        return secretResponse({
          value: wireValue({
            destinationOrigin: 'https://drifted-api.example.com',
          }),
        });
      }
      if (scenario === 'account_drift') {
        return secretResponse({ account: 'drifted-vault' });
      }
      if (scenario === 'malformed') {
        return secretResponse({ value: '{"protocolVersion":"1"}' });
      }
      if (scenario === 'oversized') {
        return secretResponse({ value: 'x'.repeat(4_097) });
      }
      if (scenario === 'timeout') {
        return new Promise((_resolve, reject) => {
          options.abortSignal.addEventListener(
            'abort',
            () => reject(new Error('transport aborted')),
            { once: true },
          );
        });
      }
      return secretResponse();
    },
  });
}

function registeredMetadata(
  bundle: ExternalBrokerBundleV1,
): ExternalBrokerHarness['metadata'] {
  const result = externalBrokerBundleMetadata(bundle);
  if (result.status !== 'registered') {
    throw new Error('expected registered external broker metadata');
  }
  return result.metadata;
}

function mismatchBundle(
  source: ExternalBrokerBundleV1,
  metadata: ExternalBrokerHarness['metadata'],
): object {
  const candidate: ExternalBrokerBundleV1 = {
    protocolVersion: 1,
    acquire: source.acquire,
  };
  registerExternalBrokerBundle(candidate, metadata);
  Object.defineProperty(candidate, 'protocolVersion', {
    configurable: true,
    enumerable: true,
    value: 2,
  });
  return candidate;
}

const azureHarnessFactory: ExternalBrokerHarnessFactory =
  async scenario => {
    let upstreamCalls = 0;
    let fallbackCalls = 0;
    const transport = scenarioTransport(scenario, {
      incrementUpstream: () => {
        upstreamCalls += 1;
      },
    });
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => new Date('2026-02-01T00:01:00.000Z'),
    });
    const metadata = registeredMetadata(bundle);
    return Object.freeze({
      bundle,
      metadata,
      validIntent: VALID_INTENT,
      invalidIntents: Object.freeze([
        { ...VALID_INTENT, runId: '' },
        {
          ...VALID_INTENT,
          tenantRef: createTenantRef('drifted-tenant'),
        },
        { ...VALID_INTENT, providerAccountId: 'drifted-account' },
        {
          ...VALID_INTENT,
          destination: {
            providerInstanceId: 'drifted-provider',
            origin: VALID_INTENT.destination.origin,
          },
        },
        {
          ...VALID_INTENT,
          destination: {
            providerInstanceId: VALID_INTENT.destination.providerInstanceId,
            origin: 'https://drifted-api.example.com',
          },
        },
      ]),
      grant: Object.freeze({
        destinationOrigin: 'https://shared-api.example.com',
        expiresAt: EXPIRES_AT,
        tokenType: 'Bearer',
        grantedScopes: Object.freeze(['read:shared']),
        tokenCanary: CANARY,
      }),
      counters: Object.freeze({
        upstream: () => upstreamCalls,
        unsafeFollowUp: () => 0,
        fallback: () => fallbackCalls,
      }),
      run: async (
        _runScenario: ExternalBrokerConformanceScenario,
        signal: AbortSignal,
      ): Promise<unknown> =>
        bundle.acquire.acquire(VALID_INTENT, signal),
      assertNoFallback: (): void => {
        if (fallbackCalls !== 0) {
          fallbackCalls += 1;
          throw new Error('external fallback invoked');
        }
      },
      protocolMismatchBundle: mismatchBundle(bundle, metadata),
      optionalPeerPackage: KEY_VAULT_PEER,
      optionalPeerInstallGuidance: KEY_VAULT_INSTALL_GUIDANCE,
      runWithoutOptionalPeer: async (): Promise<unknown> =>
        createAzureExternalBrokerBundle(CONFIG, {
          loadOptionalPeer: async packageName => {
            throw moduleNotFound(packageName);
          },
        }),
    });
  };

describe('Azure shared external broker conformance', () => {
  it('passes the P10 conformance suite', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'azure-key-vault-secrets',
      azureHarnessFactory,
    );
    expect(report.adapterName).toBe('azure-key-vault-secrets');
    expect(report.passedCases).toBeGreaterThan(0);
  });
});
