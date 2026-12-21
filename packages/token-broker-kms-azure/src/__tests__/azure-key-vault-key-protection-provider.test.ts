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
  encodeCanonicalEnvelopeAad,
  type KeyContext,
} from '@ai-crew-suite/token-broker-runtime';
import {
  AzureKeyVaultKeyProtectionProvider,
  type AzureCryptographyClient,
  type AzureDeletedKeyMetadata,
  type AzureKeyMetadata,
  type AzureKeyVaultKeyClient,
  type AzureKeyVaultOperationOptions,
  type AzureKeyVaultSdk,
} from '../index.js';

const endpoint = 'https://broker-kek.vault.azure.net';
const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'user',
  principalId: 'user:alice',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};
function keyId(version: string): string {
  return `${endpoint}/keys/credential-kek/${version}`;
}

function bytesKey(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** Deterministic in-memory seam proving no live Azure credentials are needed. */
class FakeAzureKeyVaultSdk implements AzureKeyVaultSdk {
  public enabled = true;
  public deleted = false;
  public regionOverride: string | undefined;
  public cryptographyCalls = 0;
  public lastExactKeyId = '';
  public lastWrapResult = new Uint8Array();
  public lastUnwrapResult = new Uint8Array();
  public waitForAbort = false;
  private readonly plaintextByWrapped = new Map<string, Uint8Array>();

  public createKeyClient(
    actualEndpoint: string,
    tenantId: string,
  ): AzureKeyVaultKeyClient {
    expect(actualEndpoint).toBe(endpoint);
    expect(tenantId).toBe('tenant-identity');
    return {
      getKeyVersion: async (
        keyName,
        version,
        options,
      ): Promise<AzureKeyMetadata> => {
        this.assertOperation(options);
        expect(keyName).toBe('credential-kek');
        if (this.deleted) {
          throw new Error('sensitive deleted-key diagnostic');
        }
        return {
          keyId: keyId(version),
          version,
          enabled: this.enabled,
          tenantId: 'tenant-identity',
          subscriptionId: 'subscription-1',
          accountId: 'broker-kek',
          region: this.regionOverride ?? 'eastus2',
        };
      },
      getDeletedKey: async (
        keyName,
        options,
      ): Promise<AzureDeletedKeyMetadata> => {
        this.assertOperation(options);
        expect(keyName).toBe('credential-kek');
        return {
          keyId: `${endpoint}/deletedkeys/credential-kek`,
          version: 'v2',
          enabled: false,
          tenantId: 'tenant-identity',
          subscriptionId: 'subscription-1',
          accountId: 'broker-kek',
          region: 'eastus2',
          deletedAtUtc: '2030-01-01T00:00:00.000Z',
          purgeAtUtc: '2030-04-01T00:00:00.000Z',
        };
      },
    };
  }

  public createCryptographyClient(
    exactKeyId: string,
    tenantId: string,
  ): AzureCryptographyClient {
    this.lastExactKeyId = exactKeyId;
    expect(tenantId).toBe('tenant-identity');
    return {
      wrapKey: async (key, options) => {
        this.cryptographyCalls += 1;
        this.assertOperation(options);
        if (this.waitForAbort) {
          return this.abortOperation(options);
        }
        const response = new Uint8Array(64);
        response.set(key);
        response.fill(0xa5, key.byteLength);
        this.plaintextByWrapped.set(
          bytesKey(response),
          new Uint8Array(key),
        );
        this.lastWrapResult = response;
        return { keyId: exactKeyId, result: response };
      },
      unwrapKey: async (wrappedKey, options) => {
        this.cryptographyCalls += 1;
        this.assertOperation(options);
        if (this.waitForAbort) {
          return this.abortOperation(options);
        }
        const plaintext = this.plaintextByWrapped.get(bytesKey(wrappedKey));
        if (plaintext === undefined) {
          throw new Error('sensitive missing wrapped key diagnostic');
        }
        const response = new Uint8Array(plaintext);
        this.lastUnwrapResult = response;
        return { keyId: exactKeyId, result: response };
      },
    };
  }

  private assertOperation(options: AzureKeyVaultOperationOptions): void {
    expect(options.timeoutMs).toBeGreaterThan(0);
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  }

  private abortOperation(
    options: AzureKeyVaultOperationOptions,
  ): Promise<never> {
    return new Promise((resolve, reject) => {
      void resolve;
      options.abortSignal.addEventListener(
        'abort',
        () => reject(new Error('sensitive provider abort diagnostic')),
        { once: true },
      );
    });
  }
}

function createProvider(
  sdk: FakeAzureKeyVaultSdk,
  timeoutMs = 5_000,
  activeKekVersion = 'v2',
): AzureKeyVaultKeyProtectionProvider {
  return new AzureKeyVaultKeyProtectionProvider({
    pinnedKmsEndpoint: endpoint,
    tenantId: 'tenant-identity',
    subscriptionId: 'subscription-1',
    accountId: 'broker-kek',
    region: 'eastus2',
    kekId: 'credential-kek',
    activeKekVersion,
    knownKekVersions: ['v1', 'v2'],
    timeoutMs,
    sdk,
  });
}

describe('AzureKeyVaultKeyProtectionProvider', () => {
  it('uses only canonical RSA-OAEP-256 and exact version URLs', async () => {
    const sdk = new FakeAzureKeyVaultSdk();
    const provider = createProvider(sdk);
    const aad = encodeCanonicalEnvelopeAad(context);
    const plaintext = new Uint8Array(32).fill(7);
    const expected = new Uint8Array(plaintext);

    const wrapped = await provider.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: aad,
    });

    expect(wrapped).toEqual({
      kekProvider: 'azure-keyvault',
      kekId: 'credential-kek',
      kekVersion: 'v2',
      kekWrapAlgorithm: 'RSA-OAEP-256',
      wrappedDek: wrapped.wrappedDek,
    });
    expect(sdk.lastExactKeyId).toBe(keyId('v2'));
    expect(plaintext.every(byte => byte === 0)).toBe(true);
    expect(sdk.lastWrapResult.every(byte => byte === 0)).toBe(true);

    const recovered = await provider.unwrapKey({
      wrappedKey: wrapped,
      context,
      canonicalAad: aad,
    });
    expect(recovered).toEqual(expected);
    expect(sdk.lastUnwrapResult.every(byte => byte === 0)).toBe(true);
    recovered.fill(0);
  });

  it('rejects pin and AAD drift before cryptography', async () => {
    const sdk = new FakeAzureKeyVaultSdk();
    const provider = createProvider(sdk);
    const aad = encodeCanonicalEnvelopeAad(context);
    const mismatchedAad = new Uint8Array(aad);
    mismatchedAad[0] = 9;
    const dek = new Uint8Array(32).fill(3);

    await expect(provider.wrapKey({
      plaintextDek: dek,
      context,
      canonicalAad: mismatchedAad,
    })).rejects.toThrow('TOKEN_BROKER_AZURE_KMS_INVALID:AAD');
    expect(sdk.cryptographyCalls).toBe(0);
    expect(dek.every(byte => byte === 0)).toBe(true);

    sdk.regionOverride = 'westus';
    const secondDek = new Uint8Array(32).fill(4);
    await expect(provider.wrapKey({
      plaintextDek: secondDek,
      context,
      canonicalAad: aad,
    })).rejects.toThrow('TOKEN_BROKER_AZURE_KMS_OPERATION_FAILED');
    expect(sdk.cryptographyCalls).toBe(0);
    expect(secondDek.every(byte => byte === 0)).toBe(true);
  });

  it('unwraps and rewraps exact historical versions', async () => {
    const sdk = new FakeAzureKeyVaultSdk();
    const historicalProvider = createProvider(sdk, 5_000, 'v1');
    const provider = createProvider(sdk);
    const aad = encodeCanonicalEnvelopeAad(context);
    const originalDek = new Uint8Array(32).fill(6);
    const expectedDek = new Uint8Array(originalDek);
    const historical = await historicalProvider.wrapKey({
      plaintextDek: originalDek,
      context,
      canonicalAad: aad,
    });

    const recovered = await provider.unwrapKey({
      wrappedKey: historical,
      context,
      canonicalAad: aad,
    });
    expect(sdk.lastExactKeyId).toBe(keyId('v1'));
    expect(recovered).toEqual(expectedDek);
    recovered.fill(0);

    const rewrapped = await provider.rewrapKey({
      wrappedKey: historical,
      context,
      canonicalAad: aad,
    });
    expect(rewrapped.kekVersion).toBe('v2');
    expect(sdk.lastExactKeyId).toBe(keyId('v2'));
  });

  it('maps deleted health state without exposing provider diagnostics', async () => {
    const sdk = new FakeAzureKeyVaultSdk();
    sdk.deleted = true;
    const provider = createProvider(sdk);

    await expect(provider.getKeyHealth({
      kekId: 'credential-kek',
      kekVersion: 'v2',
    })).resolves.toEqual({
      kekId: 'credential-kek',
      kekVersion: 'v2',
      enabled: false,
      scheduledDeletionAtUtc: '2030-01-01T00:00:00.000Z',
      deletionWindowEndsAtUtc: '2030-04-01T00:00:00.000Z',
    });
  });

  it('bounds SDK work by timeout and caller abort', async () => {
    const sdk = new FakeAzureKeyVaultSdk();
    sdk.waitForAbort = true;
    const provider = createProvider(sdk, 5);
    const aad = encodeCanonicalEnvelopeAad(context);
    const timedOut = new Uint8Array(32).fill(8);

    await expect(provider.wrapKey({
      plaintextDek: timedOut,
      context,
      canonicalAad: aad,
    })).rejects.toThrow('TOKEN_BROKER_AZURE_KMS_TIMEOUT');
    expect(timedOut.every(byte => byte === 0)).toBe(true);

    const controller = new AbortController();
    controller.abort();
    await expect(provider.wrapKey({
      plaintextDek: new Uint8Array(32).fill(9),
      context,
      canonicalAad: aad,
      signal: controller.signal,
    })).rejects.toHaveProperty('name', 'AbortError');
  });
});
