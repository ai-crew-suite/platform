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
import { createAzureExternalBrokerBundle } from '../index.js';

const CONFIG = Object.freeze({
  externalProvider: 'azure-key-vault-secrets',
  pinnedVaultOrigin: 'https://crew-vault.vault.azure.net',
  vaultAccount: 'crew-vault',
  tenantId: '11111111-1111-4111-8111-111111111111',
  subscriptionId: '22222222-2222-4222-8222-222222222222',
  allowedRegions: Object.freeze(['eastus2']),
  secrets: Object.freeze([
    Object.freeze({
      tenantRef: 'tenant-a',
      providerAccountId: 'account-a',
      providerInstanceId: 'azure-service-a',
      destinationOrigin: 'https://api.example.com',
      secretName: 'service-token',
      secretVersion: '0123456789abcdef0123456789abcdef',
      region: 'eastus2',
      grantedScopes: Object.freeze(['read:resource']),
    }),
  ]),
  workloadIdentity: Object.freeze({
    kind: 'default-chain',
    assumptions: 'DefaultAzureCredential is restricted to one Azure tenant.',
  }),
});

function moduleNotFound(packageName: string): Error {
  return Object.assign(
    new Error(`Cannot find package '${packageName}' imported from adapter`),
    { code: 'ERR_MODULE_NOT_FOUND' },
  );
}

describe('Azure external broker startup', () => {
  it.each([
    '@azure/keyvault-secrets',
    '@azure/identity',
  ])('classifies absent peer %s with exact guidance', async packageName => {
    const loader = async (requested: string): Promise<unknown> => {
      if (
        requested === packageName ||
        packageName === '@azure/keyvault-secrets'
      ) {
        throw moduleNotFound(requested);
      }
      return Object.freeze({
        SecretClient: class {
          public getSecret(): Promise<unknown> {
            return Promise.resolve(undefined);
          }
        },
      });
    };
    await expect(
      createAzureExternalBrokerBundle(CONFIG, {
        loadOptionalPeer: loader,
      }),
    ).rejects.toMatchObject({
      code: 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING',
      missingPeerPackage: packageName,
      installGuidance:
        'yarn workspace @ai-crew-suite/token-broker-external-azure ' +
        `add ${packageName}`,
    });
  });

  it('loads present peers and creates a no-redirect, no-retry transport', async () => {
    let secretOperations = 0;
    const SecretClient = class {
      public constructor(
        readonly vaultUrl: string,
        readonly credential: object,
        readonly options: Readonly<Record<string, unknown>>,
      ) {
        expect(vaultUrl).toBe('https://crew-vault.vault.azure.net');
        expect(options).toEqual({
          retryOptions: { maxRetries: 0 },
          redirectOptions: { handleRedirects: false },
        });
      }

      public async getSecret(
        _name: string,
        options: Readonly<Record<string, unknown>>,
      ): Promise<unknown> {
        secretOperations += 1;
        expect(options['version']).toBe(
          '0123456789abcdef0123456789abcdef',
        );
        return Object.freeze({});
      }
    };
    const DefaultAzureCredential = class {
      public constructor(options: Readonly<Record<string, unknown>>) {
        expect(options).toEqual({
          tenantId: '11111111-1111-4111-8111-111111111111',
          additionallyAllowedTenants: [],
        });
      }

      public async getToken(): Promise<unknown> {
        return Object.freeze({});
      }
    };
    const loader = async (packageName: string): Promise<unknown> =>
      packageName === '@azure/keyvault-secrets'
        ? Object.freeze({ SecretClient })
        : Object.freeze({ DefaultAzureCredential });
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      loadOptionalPeer: loader,
    });
    expect(secretOperations).toBe(0);
    expect(bundle).toBeDefined();
  });

  it('does not load peers when an explicit transport is supplied', async () => {
    let loads = 0;
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport: Object.freeze({
        async getSecret() {
          return Object.freeze({});
        },
      }),
      loadOptionalPeer: async () => {
        loads += 1;
        return Object.freeze({});
      },
    });
    expect(bundle.protocolVersion).toBe(1);
    expect(loads).toBe(0);
  });

  it.each([
    ['blank provider', { ...CONFIG, externalProvider: '' }],
    [
      'broad provider',
      { ...CONFIG, externalProvider: 'azure-key-vault' },
    ],
    [
      'management endpoint',
      {
        ...CONFIG,
        pinnedVaultOrigin:
          'https://management.azure.com/subscriptions/subscription',
      },
    ],
    [
      'vault drift',
      {
        ...CONFIG,
        pinnedVaultOrigin: 'https://other-vault.vault.azure.net',
      },
    ],
    [
      'unapproved region',
      {
        ...CONFIG,
        secrets: [{
          ...CONFIG.secrets[0],
          region: 'westus2',
        }],
      },
    ],
    [
      'broad tenant default',
      {
        ...CONFIG,
        tenantId: 'common',
      },
    ],
    [
      'unsafe origin',
      {
        ...CONFIG,
        pinnedVaultOrigin: 'http://crew-vault.vault.azure.net',
      },
    ],
  ])('rejects %s before peer loading', async (_name, invalidConfig) => {
    let loads = 0;
    await expect(
      createAzureExternalBrokerBundle(invalidConfig, {
        loadOptionalPeer: async () => {
          loads += 1;
          return Object.freeze({});
        },
      }),
    ).rejects.toThrow(/^EXTERNAL_ADAPTER_CONFIG_INVALID:/u);
    expect(loads).toBe(0);
  });

  it('allows a loopback origin only under explicit development opt-in', async () => {
    const loopback = {
      ...CONFIG,
      pinnedVaultOrigin: 'http://localhost:8443',
      vaultAccount: 'localhost',
      allowLoopbackDevelopment: true,
    };
    const bundle = await createAzureExternalBrokerBundle(loopback, {
      transport: Object.freeze({
        async getSecret() {
          return Object.freeze({});
        },
      }),
    });
    expect(bundle.protocolVersion).toBe(1);
    await expect(
      createAzureExternalBrokerBundle(
        {
          ...loopback,
          allowLoopbackDevelopment: false,
        },
        {
          transport: Object.freeze({
            async getSecret() {
              return Object.freeze({});
            },
          }),
        },
      ),
    ).rejects.toThrow(/^EXTERNAL_ADAPTER_CONFIG_INVALID:/u);
  });
});
