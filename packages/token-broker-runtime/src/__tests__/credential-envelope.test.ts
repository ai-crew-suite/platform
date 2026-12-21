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
  parseAndValidateCredentialEnvelopeV1,
  type CredentialEnvelopeValidationPolicy,
} from '../credential-envelope.js';

const policy: CredentialEnvelopeValidationPolicy = {
  activeProviderId: 'aws-kms',
  allowedKekIds: new Set(['kek-1']),
  knownKekVersions: new Map([
    ['kek-1', new Set(['v1', 'v2'])],
  ]),
  approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
};

function binary(byte: number, length: number): string {
  return Buffer.alloc(length, byte).toString('base64url');
}

function validEnvelope(): Record<string, unknown> {
  return {
    envelopeVersion: 1,
    kekProvider: 'aws-kms',
    kekId: 'kek-1',
    kekVersion: 'v1',
    kekWrapAlgorithm: 'KMS-MANAGED',
    wrappedDek: binary(1, 48),
    payloadAlgorithm: 'AES-256-GCM',
    payloadIv: binary(2, 12),
    payloadAuthTag: binary(3, 16),
    payloadCiphertext: binary(4, 64),
  };
}

describe('credential envelope v1 validation', () => {
  it('returns one exact frozen envelope with decoded fixed lengths', () => {
    const serialized = JSON.stringify(validEnvelope());
    const validated =
      parseAndValidateCredentialEnvelopeV1(serialized, policy);
    expect(Object.isFrozen(validated)).toBe(true);
    expect(Object.isFrozen(validated.envelope)).toBe(true);
    expect(JSON.stringify(validated.envelope)).toBe(serialized);
    expect(validated.payloadIv).toHaveLength(12);
    expect(validated.payloadAuthTag).toHaveLength(16);
  });

  it.each([
    'HKDF-SHA256-AES-256-GCM',
    'VAULT-TRANSIT-AES256-GCM96',
    'AWS-KMS-SYMMETRIC-DEFAULT',
    'GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION',
    'AZURE-KV-RSA-OAEP-256',
    'AZURE-KV-A256KW',
  ])('rejects legacy algorithm alias %s', algorithm => {
    const envelope = validEnvelope();
    envelope['kekWrapAlgorithm'] = algorithm;
    expect(() =>
      parseAndValidateCredentialEnvelopeV1(
        JSON.stringify(envelope),
        policy,
      )).toThrow();
  });

  it('rejects duplicate and prototype-shaped keys', () => {
    const serialized = JSON.stringify(validEnvelope());
    expect(() =>
      parseAndValidateCredentialEnvelopeV1(
        serialized.replace(
          '"envelopeVersion":1',
          '"envelopeVersion":1,"envelopeVersion":1',
        ),
        policy,
      )).toThrow();
    expect(() =>
      parseAndValidateCredentialEnvelopeV1(
        serialized.replace('{', '{"__proto__":"x",'),
        policy,
      )).toThrow();
  });

  it.each([
    ['missing version', 'envelopeVersion', undefined],
    ['zero version', 'envelopeVersion', 0],
    ['future version', 'envelopeVersion', 2],
    ['string version', 'envelopeVersion', '1'],
    ['fractional version', 'envelopeVersion', 1.5],
    ['missing provider', 'kekProvider', undefined],
    ['object provider', 'kekProvider', {}],
    ['unapproved key', 'kekId', 'kek-other'],
    ['wrong provider', 'kekProvider', 'gcp-kms'],
    ['missing version id', 'kekVersion', undefined],
    ['unknown key version', 'kekVersion', 'v9'],
    ['unknown payload algorithm', 'payloadAlgorithm', 'AES-128-GCM'],
    ['wrong payload algorithm case', 'payloadAlgorithm', 'aes-256-gcm'],
    ['missing wrap algorithm', 'kekWrapAlgorithm', undefined],
    ['unknown wrap algorithm', 'kekWrapAlgorithm', 'AES-CBC'],
  ])('rejects %s identity or algorithm input', (_name, field, value) => {
    const envelope = validEnvelope();
    if (value === undefined) {
      delete envelope[field];
    } else {
      envelope[field] = value;
    }
    expect(() =>
      parseAndValidateCredentialEnvelopeV1(
        JSON.stringify(envelope),
        policy,
      )).toThrow();
  });

  it.each([
    ['payloadIv', binary(2, 11)],
    ['payloadIv', binary(2, 13)],
    ['payloadAuthTag', binary(3, 15)],
    ['payloadAuthTag', binary(3, 17)],
    ['wrappedDek', ''],
    ['wrappedDek', binary(5, 4097)],
    ['payloadCiphertext', ''],
    ['payloadCiphertext', binary(6, 32769)],
    ['wrappedDek', `${binary(1, 8)}=`],
    ['wrappedDek', `${binary(1, 8)}+`],
    ['wrappedDek', 'Zh'],
    ['wrappedDek', `${binary(1, 8)}\n`],
    ['wrappedDek', '////'],
    ['wrappedDek', 42],
    ['payloadIv', 'AA'],
    ['payloadAuthTag', 'AA=='],
    ['payloadCiphertext', '/w'],
  ])('rejects malformed %s binary', (field, value) => {
    const envelope = validEnvelope();
    envelope[field] = value;
    expect(() =>
      parseAndValidateCredentialEnvelopeV1(
        JSON.stringify(envelope),
        policy,
      )).toThrow();
  });
});
