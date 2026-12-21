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
  AwsKmsKeyProtectionProvider,
  type AwsKmsDecryptionRequest,
  type AwsKmsDescriptionRequest,
  type AwsKmsEncryptionRequest,
  type AwsKmsTransport,
} from '../index.js';

const accountId = '123456789012';
const region = 'us-east-1';
const keyArnV1 =
  `arn:aws:kms:${region}:${accountId}:key/11111111-1111-1111-1111-111111111111`;
const keyArnV2 =
  `arn:aws:kms:${region}:${accountId}:key/22222222-2222-2222-2222-222222222222`;

class ConformanceTransport implements AwsKmsTransport {
  public wrapCalls = 0;
  public unwrapCalls = 0;
  public rewrapCalls = 0;
  public healthCalls = 0;
  private next = 1;
  private readonly entries = new Map<string, {
    readonly plaintext: Uint8Array;
    readonly keyArn: string;
  }>();

  public async encrypt(request: AwsKmsEncryptionRequest) {
    this.wrapCalls += 1;
    const ciphertext = new Uint8Array([this.next, 2, 3]);
    this.next += 1;
    this.entries.set(Buffer.from(ciphertext).toString('base64url'), {
      plaintext: new Uint8Array(request.plaintextDek),
      keyArn: request.keyArn,
    });
    return { keyArn: request.keyArn, ciphertext };
  }

  public async decrypt(request: AwsKmsDecryptionRequest) {
    this.unwrapCalls += 1;
    const entry = this.entries.get(
      Buffer.from(request.ciphertext).toString('base64url'),
    );
    if (entry === undefined || entry.keyArn !== request.keyArn) {
      throw new Error('missing test key');
    }
    return {
      keyArn: entry.keyArn,
      plaintextDek: new Uint8Array(entry.plaintext),
    };
  }

  public async describeKey(request: AwsKmsDescriptionRequest) {
    this.healthCalls += 1;
    return { keyArn: request.keyArn, enabled: true };
  }

  public seed(plaintext: Uint8Array): string {
    const ciphertext = new Uint8Array([31, 30, 29]);
    this.entries.set(Buffer.from(ciphertext).toString('base64url'), {
      plaintext: new Uint8Array(plaintext),
      keyArn: keyArnV1,
    });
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
  const transport = new ConformanceTransport();
  const provider = new AwsKmsKeyProtectionProvider({
    region,
    accountId,
    pinnedKmsEndpoint: 'https://kms.us-east-1.amazonaws.com',
    kekId: 'broker-dek-kek',
    activeKekVersion: 'v2',
    keyVersions: [
      { kekVersion: 'v1', keyArn: keyArnV1 },
      { kekVersion: 'v2', keyArn: keyArnV2 },
    ],
    transport,
  });
  return {
    provider,
    context,
    historicalVersion: 'v1',
    counters: {
      wrap: () => transport.wrapCalls,
      unwrap: () => transport.unwrapCalls,
      rewrap: () => transport.rewrapCalls,
      health: () => transport.healthCalls,
    },
    async seedHistoricalKey(plaintext) {
      const copy = new Uint8Array(plaintext);
      plaintext.fill(0);
      return {
        kekProvider: 'aws-kms',
        kekId: 'broker-dek-kek',
        kekVersion: 'v1',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: transport.seed(copy),
      };
    },
  };
}

runKeyProtectionConformanceSuite('AWS KMS', createHarness);
