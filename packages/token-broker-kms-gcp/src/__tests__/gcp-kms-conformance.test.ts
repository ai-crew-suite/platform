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
  GcpKmsKeyProtectionProvider,
  type GcpKmsCallOptions,
  type GcpKmsClient,
  type GcpKmsDecryptRequest,
  type GcpKmsEncryptRequest,
  type GcpKmsVersion,
} from '../index.js';

const cryptoKeyName =
  'projects/project-a/locations/us-east1/keyRings/ring-a/cryptoKeys/key-a';

class ConformanceClient implements GcpKmsClient {
  public readonly endpointOrigin = 'https://us-east1-kms.googleapis.com';
  public wrapCalls = 0;
  public unwrapCalls = 0;
  public rewrapCalls = 0;
  public healthCalls = 0;
  private next = 1;
  private readonly entries = new Map<string, Uint8Array>();

  public async getProjectId(): Promise<string> {
    return 'project-a';
  }

  public async getServiceIdentity(): Promise<string> {
    return 'broker@project-a.iam.gserviceaccount.com';
  }

  public async encrypt(
    request: GcpKmsEncryptRequest,
    _options: GcpKmsCallOptions,
  ) {
    this.wrapCalls += 1;
    const ciphertext = new Uint8Array([this.next, 2, 3]);
    this.next += 1;
    this.entries.set(
      Buffer.from(ciphertext).toString('base64url'),
      new Uint8Array(request.plaintext),
    );
    return {
      name: `${cryptoKeyName}/cryptoKeyVersions/2`,
      ciphertext,
    };
  }

  public async decrypt(
    request: GcpKmsDecryptRequest,
    _options: GcpKmsCallOptions,
  ) {
    this.unwrapCalls += 1;
    const plaintext = this.entries.get(
      Buffer.from(request.ciphertext).toString('base64url'),
    );
    if (plaintext === undefined) throw new Error('missing test key');
    return { plaintext: new Uint8Array(plaintext) };
  }

  public async getCryptoKeyVersion(
    name: string,
    _options: GcpKmsCallOptions,
  ): Promise<GcpKmsVersion> {
    this.healthCalls += 1;
    return { name, state: 'ENABLED' };
  }

  public seed(plaintext: Uint8Array): string {
    const ciphertext = new Uint8Array([30, 31, 32]);
    this.entries.set(
      Buffer.from(ciphertext).toString('base64url'),
      new Uint8Array(plaintext),
    );
    return Buffer.from(ciphertext).toString('base64url');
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
  const client = new ConformanceClient();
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
  return {
    provider,
    context,
    historicalVersion: '1',
    counters: {
      wrap: () => client.wrapCalls,
      unwrap: () => client.unwrapCalls,
      rewrap: () => client.rewrapCalls,
      health: () => client.healthCalls,
    },
    async seedHistoricalKey(plaintext) {
      const wrappedDek = client.seed(plaintext);
      plaintext.fill(0);
      return {
        kekProvider: 'gcp-kms',
        kekId: 'key-a',
        kekVersion: '1',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek,
      };
    },
  };
}

runKeyProtectionConformanceSuite('GCP KMS', createHarness);
