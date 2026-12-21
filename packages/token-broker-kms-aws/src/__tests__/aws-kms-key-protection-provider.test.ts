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
import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import {
  encodeCanonicalEnvelopeAad,
  type KeyContext,
} from '@ai-crew-suite/token-broker-runtime';
import {
  AwsKmsKeyProtectionProvider,
  type AwsKmsDecryptionRequest,
  type AwsKmsDecryptionResult,
  type AwsKmsDescriptionRequest,
  type AwsKmsDescriptionResult,
  type AwsKmsEncryptionRequest,
  type AwsKmsEncryptionResult,
  type AwsKmsTransport,
} from '../index.js';

const accountId = '123456789012';
const region = 'us-east-1';
const keyArnV1 =
  `arn:aws:kms:${region}:${accountId}:key/11111111-1111-1111-1111-111111111111`;
const keyArnV2 =
  `arn:aws:kms:${region}:${accountId}:key/22222222-2222-2222-2222-222222222222`;
const endpoint = 'https://kms.us-east-1.amazonaws.com';
const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'service:broker',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};

class RecordingTransport implements AwsKmsTransport {
  public encryptRequest: AwsKmsEncryptionRequest | undefined;
  public decryptRequest: AwsKmsDecryptionRequest | undefined;
  public descriptionRequest: AwsKmsDescriptionRequest | undefined;
  public decryptTransportOutput: Uint8Array | undefined;
  public encryptCalls = 0;
  public decryptCalls = 0;
  public describeCalls = 0;
  public encryptResult: AwsKmsEncryptionResult = {
    keyArn: keyArnV2,
    ciphertext: new Uint8Array([9, 8, 7]),
  };
  public decryptResult: AwsKmsDecryptionResult = {
    keyArn: keyArnV1,
    plaintextDek: new Uint8Array(32).fill(4),
  };
  public descriptionResult: AwsKmsDescriptionResult = {
    keyArn: keyArnV2,
    enabled: true,
  };

  public async encrypt(
    request: AwsKmsEncryptionRequest,
  ): Promise<AwsKmsEncryptionResult> {
    this.encryptCalls += 1;
    this.encryptRequest = request;
    return {
      keyArn: this.encryptResult.keyArn,
      ciphertext: new Uint8Array(this.encryptResult.ciphertext),
    };
  }

  public async decrypt(
    request: AwsKmsDecryptionRequest,
  ): Promise<AwsKmsDecryptionResult> {
    this.decryptCalls += 1;
    this.decryptRequest = request;
    this.decryptTransportOutput =
      new Uint8Array(this.decryptResult.plaintextDek);
    return {
      keyArn: this.decryptResult.keyArn,
      plaintextDek: this.decryptTransportOutput,
    };
  }

  public async describeKey(
    request: AwsKmsDescriptionRequest,
  ): Promise<AwsKmsDescriptionResult> {
    this.describeCalls += 1;
    this.descriptionRequest = request;
    return this.descriptionResult;
  }
}

function provider(
  transport: AwsKmsTransport,
  timeoutMs = 5_000,
): AwsKmsKeyProtectionProvider {
  return new AwsKmsKeyProtectionProvider({
    accountId,
    region,
    pinnedKmsEndpoint: endpoint,
    kekId: 'broker-dek-kek',
    activeKekVersion: 'v2',
    keyVersions: [
      { kekVersion: 'v1', keyArn: keyArnV1 },
      { kekVersion: 'v2', keyArn: keyArnV2 },
    ],
    timeoutMs,
    transport,
  });
}

describe('AwsKmsKeyProtectionProvider', () => {
  it('wraps with the pinned active key and exact canonical AAD', async () => {
    const transport = new RecordingTransport();
    const keyProvider = provider(transport);
    const plaintext = new Uint8Array(32).fill(3);
    const aad = encodeCanonicalEnvelopeAad(context);

    const wrapped = await keyProvider.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: aad,
    });

    expect(wrapped).toEqual({
      kekProvider: 'aws-kms',
      kekId: 'broker-dek-kek',
      kekVersion: 'v2',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: Buffer.from([9, 8, 7]).toString('base64url'),
    });
    expect(transport.encryptRequest?.keyArn).toBe(keyArnV2);
    expect(transport.encryptRequest?.encryptionContext).toEqual({
      'ai-crew-suite-envelope-aad-v1':
        Buffer.from(aad).toString('base64url'),
    });
    expect(plaintext.every(byte => byte === 0)).toBe(true);
    expect(transport.encryptRequest?.plaintextDek.every(byte => byte === 0))
      .toBe(true);
  });

  it('unwraps with the exact historical ARN and zeroes transport plaintext', async () => {
    const transport = new RecordingTransport();
    const keyProvider = provider(transport);
    const aad = encodeCanonicalEnvelopeAad(context);
    const sourcePlaintext = transport.decryptResult.plaintextDek;
    const wrapped = Object.freeze({
      kekProvider: 'aws-kms',
      kekId: 'broker-dek-kek',
      kekVersion: 'v1',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: 'AQID',
    });

    const plaintext = await keyProvider.unwrapKey({
      wrappedKey: wrapped,
      context,
      canonicalAad: aad,
    });

    expect(transport.decryptRequest?.keyArn).toBe(keyArnV1);
    expect(plaintext).toEqual(new Uint8Array(32).fill(4));
    expect(transport.decryptTransportOutput?.every(byte => byte === 0))
      .toBe(true);
    plaintext.fill(0);
    expect(sourcePlaintext.every(byte => byte === 4)).toBe(true);
  });

  it('rejects metadata and AAD mismatches before SDK dispatch', async () => {
    const transport = new RecordingTransport();
    const keyProvider = provider(transport);
    const aad = encodeCanonicalEnvelopeAad(context);
    const plaintext = new Uint8Array(32).fill(1);

    await expect(keyProvider.wrapKey({
      plaintextDek: plaintext,
      context: { ...context, generation: 2 },
      canonicalAad: aad,
    })).rejects.toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
    expect(plaintext.every(byte => byte === 0)).toBe(true);
    expect(transport.encryptCalls).toBe(0);

    await expect(keyProvider.unwrapKey({
      wrappedKey: {
        kekProvider: 'aws-kms',
        kekId: 'other-kek',
        kekVersion: 'v1',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: 'AQID',
      },
      context,
      canonicalAad: aad,
    })).rejects.toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
    expect(transport.decryptCalls).toBe(0);
  });

  it('zeroes caller DEK material when the transport fails', async () => {
    class FailingTransport extends RecordingTransport {
      public override async encrypt(
        _request: AwsKmsEncryptionRequest,
      ): Promise<AwsKmsEncryptionResult> {
        throw new Error('provider response must not escape');
      }
    }
    const plaintext = new Uint8Array(32).fill(6);
    await expect(provider(new FailingTransport()).wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
    expect(plaintext.every(byte => byte === 0)).toBe(true);
  });

  it('rewraps old ciphertext through exact v1 then active v2', async () => {
    const transport = new RecordingTransport();
    const keyProvider = provider(transport);
    const aad = encodeCanonicalEnvelopeAad(context);
    const original = {
      kekProvider: 'aws-kms',
      kekId: 'broker-dek-kek',
      kekVersion: 'v1',
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: 'AQID',
    } satisfies Awaited<ReturnType<AwsKmsKeyProtectionProvider['wrapKey']>>;

    const rewrapped = await keyProvider.rewrapKey({
      wrappedKey: original,
      context,
      canonicalAad: aad,
      targetKekVersion: 'v2',
    });

    expect(transport.decryptRequest?.keyArn).toBe(keyArnV1);
    expect(transport.encryptRequest?.keyArn).toBe(keyArnV2);
    expect(rewrapped.kekVersion).toBe('v2');
  });

  it('rejects endpoint, account, and region ceiling drift', () => {
    expect(() => new AwsKmsKeyProtectionProvider({
      accountId,
      region,
      pinnedKmsEndpoint: 'https://kms.us-east-1.amazonaws.com/path',
      kekId: 'broker-dek-kek',
      activeKekVersion: 'v2',
      keyVersions: [{ kekVersion: 'v2', keyArn: keyArnV2 }],
    })).toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
    expect(() => new AwsKmsKeyProtectionProvider({
      accountId: '999999999999',
      region,
      pinnedKmsEndpoint: endpoint,
      kekId: 'broker-dek-kek',
      activeKekVersion: 'v2',
      keyVersions: [{ kekVersion: 'v2', keyArn: keyArnV2 }],
    })).toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
    expect(() => new AwsKmsKeyProtectionProvider({
      accountId,
      region: 'us-west-2',
      pinnedKmsEndpoint: endpoint,
      kekId: 'broker-dek-kek',
      activeKekVersion: 'v2',
      keyVersions: [{ kekVersion: 'v2', keyArn: keyArnV2 }],
    })).toThrow('TOKEN_BROKER_AWS_KMS_INVALID');
  });

  it('bounds transport waits with AbortSignal', async () => {
    class WaitingTransport extends RecordingTransport {
      public override async encrypt(
        request: AwsKmsEncryptionRequest,
      ): Promise<AwsKmsEncryptionResult> {
        return new Promise((_resolve, reject) => {
          request.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }
    }
    const keyProvider = provider(new WaitingTransport(), 500);
    await expect(keyProvider.wrapKey({
      plaintextDek: new Uint8Array(32),
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('returns exact redacted health and deletion schedule', async () => {
    const transport = new RecordingTransport();
    transport.descriptionResult = {
      keyArn: keyArnV2,
      enabled: false,
      scheduledDeletionAtUtc: new Date('2027-01-10T00:00:00.000Z'),
    };
    const health = await provider(transport).getKeyHealth({
      kekId: 'broker-dek-kek',
      kekVersion: 'v2',
    });

    expect(health).toEqual({
      kekId: 'broker-dek-kek',
      kekVersion: 'v2',
      enabled: false,
      scheduledDeletionAtUtc: '2027-01-10T00:00:00.000Z',
      deletionWindowEndsAtUtc: '2027-01-10T00:00:00.000Z',
    });
    expect(JSON.stringify(health)).not.toContain(keyArnV2);
  });
});
