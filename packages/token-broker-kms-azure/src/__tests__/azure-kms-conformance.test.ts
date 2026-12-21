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
  runKeyProtectionConformanceSuite,
  type ProviderHarness,
} from '@ai-crew-suite/token-broker-kms-testkit';
import type { KeyContext } from '@ai-crew-suite/token-broker-runtime';
import {
  AzureKeyVaultKeyProtectionProvider,
  type AzureCryptographyClient,
  type AzureKeyVaultKeyClient,
  type AzureKeyVaultSdk,
} from '../index.js';

const endpoint = 'https://broker-kek.vault.azure.net';

class ConformanceSdk implements AzureKeyVaultSdk {
  public wrapCalls = 0;
  public unwrapCalls = 0;
  public rewrapCalls = 0;
  public healthCalls = 0;
  private next = 1;
  private readonly entries = new Map<string, Uint8Array>();

  public createKeyClient(): AzureKeyVaultKeyClient {
    return {
      getKeyVersion: async (keyName, version) => {
        this.healthCalls += 1;
        return {
          keyId: `${endpoint}/keys/${keyName}/${version}`,
          version,
          enabled: true,
          tenantId: 'tenant-identity',
          subscriptionId: 'subscription-1',
          accountId: 'broker-kek',
          region: 'eastus2',
        };
      },
      getDeletedKey: async keyName => ({
        keyId: `${endpoint}/deletedkeys/${keyName}`,
        version: 'v2',
        enabled: false,
        tenantId: 'tenant-identity',
        subscriptionId: 'subscription-1',
        accountId: 'broker-kek',
        region: 'eastus2',
        deletedAtUtc: undefined,
        purgeAtUtc: undefined,
      }),
    };
  }

  public createCryptographyClient(
    exactKeyId: string,
  ): AzureCryptographyClient {
    return {
      wrapKey: async plaintext => {
        this.wrapCalls += 1;
        const result = new Uint8Array(64);
        result.set(plaintext);
        result[result.byteLength - 1] = this.next;
        this.next += 1;
        this.entries.set(
          Buffer.from(result).toString('base64url'),
          new Uint8Array(plaintext),
        );
        return { keyId: exactKeyId, result };
      },
      unwrapKey: async wrapped => {
        this.unwrapCalls += 1;
        const plaintext = this.entries.get(
          Buffer.from(wrapped).toString('base64url'),
        );
        if (plaintext === undefined) throw new Error('missing test key');
        return { keyId: exactKeyId, result: new Uint8Array(plaintext) };
      },
    };
  }

  public seed(plaintext: Uint8Array): string {
    const result = new Uint8Array(64).fill(44);
    this.entries.set(
      Buffer.from(result).toString('base64url'),
      new Uint8Array(plaintext),
    );
    return Buffer.from(result).toString('base64url');
  }
}

const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'service:broker',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};

async function createHarness(): Promise<ProviderHarness> {
  const sdk = new ConformanceSdk();
  const provider = new AzureKeyVaultKeyProtectionProvider({
    pinnedKmsEndpoint: endpoint,
    tenantId: 'tenant-identity',
    subscriptionId: 'subscription-1',
    accountId: 'broker-kek',
    region: 'eastus2',
    kekId: 'credential-kek',
    activeKekVersion: 'v2',
    knownKekVersions: ['v1', 'v2'],
    sdk,
  });
  return {
    provider,
    context,
    historicalVersion: 'v1',
    counters: {
      wrap: () => sdk.wrapCalls,
      unwrap: () => sdk.unwrapCalls,
      rewrap: () => sdk.rewrapCalls,
      health: () => sdk.healthCalls,
    },
    async seedHistoricalKey(plaintext) {
      const wrappedDek = sdk.seed(plaintext);
      plaintext.fill(0);
      return {
        kekProvider: 'azure-keyvault',
        kekId: 'credential-kek',
        kekVersion: 'v1',
        kekWrapAlgorithm: 'RSA-OAEP-256',
        wrappedDek,
      };
    },
  };
}

runKeyProtectionConformanceSuite('Azure Key Vault', createHarness);
