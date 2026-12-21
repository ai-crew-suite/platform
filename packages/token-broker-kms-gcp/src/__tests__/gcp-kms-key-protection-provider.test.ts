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
  type KeyReference,
} from '@ai-crew-suite/token-broker-runtime';
import {
  GcpKmsKeyProtectionProvider,
  type GcpKmsCallOptions,
  type GcpKmsClient,
  type GcpKmsDecryptRequest,
  type GcpKmsEncryptRequest,
  type GcpKmsVersion,
} from '../index.js';

const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'worker-1',
  providerInstanceId: 'github-1',
  purpose: 'provider-credential',
  generation: 1,
};

const cryptoKeyName =
  'projects/project-a/locations/us-east1/keyRings/ring-a/cryptoKeys/key-a';

class FakeGcpKmsClient implements GcpKmsClient {
  public readonly endpointOrigin = 'https://us-east1-kms.googleapis.com';
  public encryptCalls = 0;
  public decryptCalls = 0;
  public versionCalls = 0;
  public lastEncryptRequest: GcpKmsEncryptRequest | undefined;
  public lastDecryptRequest: GcpKmsDecryptRequest | undefined;
  public rejectWith: Error | undefined;
  public projectId = 'project-a';
  public serviceIdentity = 'broker@project-a.iam.gserviceaccount.com';
  public versionState: GcpKmsVersion['state'] = 'ENABLED';
  public delayEncryption = false;

  public async getProjectId(): Promise<string> {
    return this.projectId;
  }

  public async getServiceIdentity(): Promise<string> {
    return this.serviceIdentity;
  }

  public async encrypt(
    request: GcpKmsEncryptRequest,
    options: GcpKmsCallOptions,
  ): Promise<{ readonly name: string; readonly ciphertext: Uint8Array }> {
    this.encryptCalls += 1;
    this.lastEncryptRequest = request;
    if (this.delayEncryption) {
      await new Promise<void>(resolve => {
        options.signal.addEventListener('abort', () => resolve(), {
          once: true,
        });
      });
      throw new DOMException('aborted', 'AbortError');
    }
    if (this.rejectWith !== undefined) throw this.rejectWith;
    return {
      name: `${cryptoKeyName}/cryptoKeyVersions/2`,
      ciphertext: new Uint8Array(request.plaintext.length).fill(9),
    };
  }

  public async decrypt(
    request: GcpKmsDecryptRequest,
    _options: GcpKmsCallOptions,
  ): Promise<{ readonly plaintext: Uint8Array }> {
    this.decryptCalls += 1;
    this.lastDecryptRequest = {
      ...request,
      ciphertext: new Uint8Array(request.ciphertext),
      additionalAuthenticatedData:
        new Uint8Array(request.additionalAuthenticatedData),
    };
    return { plaintext: new Uint8Array(32).fill(4) };
  }

  public async getCryptoKeyVersion(
    name: string,
    _options: GcpKmsCallOptions,
  ): Promise<GcpKmsVersion> {
    this.versionCalls += 1;
    return {
      name,
      state: this.versionState,
      destroyTime: '2035-01-01T00:00:00.000Z',
    };
  }
}

function createProvider(client = new FakeGcpKmsClient()) {
  const provider = new GcpKmsKeyProtectionProvider({
    projectId: 'project-a',
    location: 'us-east1',
    keyRingId: 'ring-a',
    keyId: 'key-a',
    region: 'us-east1',
    serviceIdentity: 'broker@project-a.iam.gserviceaccount.com',
    activeKekVersion: '2',
    knownKekVersions: ['1', '2'],
    pinnedKmsEndpoint: 'https://us-east1-kms.googleapis.com',
    client,
  });
  return { client, provider };
}

function historicalReference(): KeyReference {
  return {
    kekProvider: 'gcp-kms',
    kekId: 'key-a',
    kekVersion: '1',
    kekWrapAlgorithm: 'KMS-MANAGED',
    wrappedDek: 'AQID',
  };
}

describe('GcpKmsKeyProtectionProvider', () => {
  it('pins scope, canonical AAD, active version, and zeroes the caller DEK', async () => {
    const { client, provider } = createProvider();
    const plaintext = new Uint8Array(32).fill(7);
    const canonicalAad = encodeCanonicalEnvelopeAad(context);
    const wrapped = await provider.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad,
    });

    expect(plaintext.every(byte => byte === 0)).toBe(true);
    expect(wrapped).toEqual({
      kekProvider: 'gcp-kms',
      kekId: 'key-a',
      kekVersion: '2',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk',
    });
    expect(client.encryptCalls).toBe(1);
    expect(client.lastEncryptRequest?.name).toBe(cryptoKeyName);
    expect(client.lastEncryptRequest?.additionalAuthenticatedData)
      .toEqual(canonicalAad);
  });

  it('resolves and decrypts with the exact historical version', async () => {
    const { client, provider } = createProvider();
    const plaintext = await provider.unwrapKey({
      wrappedKey: historicalReference(),
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    });

    expect(client.versionCalls).toBe(1);
    expect(client.decryptCalls).toBe(1);
    expect(client.lastDecryptRequest?.name).toBe(
      `${cryptoKeyName}/cryptoKeyVersions/1`,
    );
    expect(client.lastDecryptRequest?.ciphertext).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(plaintext).toEqual(new Uint8Array(32).fill(4));
    plaintext.fill(0);
  });

  it('fails before cryptographic calls on reference or scope mismatch', async () => {
    const client = new FakeGcpKmsClient();
    client.projectId = 'project-b';
    const { provider } = createProvider(client);
    const dek = new Uint8Array(32).fill(1);

    await expect(provider.wrapKey({
      plaintextDek: dek,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toThrow('SOVEREIGNTY_MISMATCH');
    expect(client.encryptCalls).toBe(0);
    expect(dek.every(byte => byte === 0)).toBe(true);

    const reference: KeyReference = {
      ...historicalReference(),
      kekVersion: '9',
    };
    const other = createProvider();
    await expect(other.provider.unwrapKey({
      wrappedKey: reference,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toThrow('wrapping metadata');
    expect(other.client.versionCalls).toBe(0);
    expect(other.client.decryptCalls).toBe(0);
  });

  it('bounds and redacts provider failures', async () => {
    const client = new FakeGcpKmsClient();
    client.rejectWith = new Error(
      'secret project-a service-account-key and plaintext',
    );
    const { provider } = createProvider(client);
    const dek = new Uint8Array(32).fill(8);

    await expect(provider.wrapKey({
      plaintextDek: dek,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toThrow('TOKEN_BROKER_GCP_KMS_OPERATION_INVALID');
    expect(dek.every(byte => byte === 0)).toBe(true);
  });

  it('aborts timed-out operations and reports exact version health', async () => {
    const client = new FakeGcpKmsClient();
    client.delayEncryption = true;
    const provider = new GcpKmsKeyProtectionProvider({
      projectId: 'project-a',
      location: 'us-east1',
      keyRingId: 'ring-a',
      keyId: 'key-a',
      region: 'us-east1',
      serviceIdentity: 'broker@project-a.iam.gserviceaccount.com',
      activeKekVersion: '2',
      knownKekVersions: ['1', '2'],
      pinnedKmsEndpoint: 'https://us-east1-kms.googleapis.com',
      timeoutMs: 5,
      client,
    });
    const dek = new Uint8Array(32).fill(3);
    await expect(provider.wrapKey({
      plaintextDek: dek,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(dek.every(byte => byte === 0)).toBe(true);

    const healthy = createProvider();
    await expect(healthy.provider.getKeyHealth({
      kekId: 'key-a',
      kekVersion: '1',
    })).resolves.toEqual({
      kekId: 'key-a',
      kekVersion: '1',
      enabled: true,
      scheduledDeletionAtUtc: '2035-01-01T00:00:00.000Z',
      deletionWindowEndsAtUtc: '2035-01-01T00:00:00.000Z',
    });
  });
});
