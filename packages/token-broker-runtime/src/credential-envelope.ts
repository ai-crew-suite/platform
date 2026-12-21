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

/** Closed canonical KEK wrapping algorithms admitted by credential envelope v1. */
export type KekWrapAlgorithm =
  | 'AES-256-GCM'
  | 'RSA-OAEP-256'
  | 'HMAC-SHA256-KDF'
  | 'KMS-MANAGED';

/** Exact public serialization contract for one encrypted broker credential. */
export interface CredentialEnvelopeV1 {
  readonly envelopeVersion: 1;
  readonly kekProvider: string;
  readonly kekId: string;
  readonly kekVersion: string;
  readonly kekWrapAlgorithm: KekWrapAlgorithm;
  readonly wrappedDek: string;
  readonly payloadAlgorithm: 'AES-256-GCM';
  readonly payloadIv: string;
  readonly payloadAuthTag: string;
  readonly payloadCiphertext: string;
}

/** Frozen operator policy used to validate canonical wrapping metadata. */
export interface CredentialEnvelopeValidationPolicy {
  readonly activeProviderId: string;
  readonly allowedKekIds: ReadonlySet<string>;
  readonly knownKekVersions: ReadonlyMap<string, ReadonlySet<string>>;
  readonly approvedKekWrapAlgorithms: ReadonlySet<KekWrapAlgorithm>;
}

/** Validated envelope and non-exporting copies of its decoded binary values. */
export interface ValidatedCredentialEnvelopeV1 {
  readonly envelope: CredentialEnvelopeV1;
  readonly wrappedDek: Uint8Array;
  readonly payloadIv: Uint8Array;
  readonly payloadAuthTag: Uint8Array;
  readonly payloadCiphertext: Uint8Array;
}

/** Closed diagnostics for one envelope validation failure. */
export type CredentialEnvelopeValidationDiagnostic =
  | 'envelope_identity_invalid'
  | 'envelope_kek_invalid'
  | 'envelope_algorithm_invalid'
  | 'envelope_binary_invalid';

/** Sanitized exception retaining only a closed envelope diagnostic. */
export class CredentialEnvelopeValidationError extends Error {
  public readonly diagnostic: CredentialEnvelopeValidationDiagnostic;

  public constructor(diagnostic: CredentialEnvelopeValidationDiagnostic) {
    super('TOKEN_BROKER_CREDENTIAL_ENVELOPE_INVALID');
    this.name = 'CredentialEnvelopeValidationError';
    this.diagnostic = diagnostic;
  }
}

const envelopeKeys = [
  'envelopeVersion',
  'kekProvider',
  'kekId',
  'kekVersion',
  'kekWrapAlgorithm',
  'wrappedDek',
  'payloadAlgorithm',
  'payloadIv',
  'payloadAuthTag',
  'payloadCiphertext',
];

const canonicalAlgorithms = new Set<KekWrapAlgorithm>([
  'AES-256-GCM',
  'RSA-OAEP-256',
  'HMAC-SHA256-KDF',
  'KMS-MANAGED',
]);

const base64UrlPattern = /^[A-Za-z0-9_-]+$/;
const maxRawEnvelopeBytes = 64 * 1024;

function fail(diagnostic: CredentialEnvelopeValidationDiagnostic): never {
  throw new CredentialEnvelopeValidationError(diagnostic);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value);
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function canonicalString(value: unknown, maximumBytes: number): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    utf8Bytes(value) < 1 ||
    utf8Bytes(value) > maximumBytes
  ) {
    fail('envelope_identity_invalid');
  }
  return value;
}

function canonicalKekWrapAlgorithm(value: unknown): KekWrapAlgorithm {
  if (
    typeof value !== 'string' ||
    !(
      value === 'AES-256-GCM' ||
      value === 'RSA-OAEP-256' ||
      value === 'HMAC-SHA256-KDF' ||
      value === 'KMS-MANAGED'
    )
  ) {
    fail('envelope_algorithm_invalid');
  }
  if (canonicalAlgorithms.has(value)) {
    return value;
  }
  return fail('envelope_algorithm_invalid');
}

function skipWhitespace(raw: string, offset: number): number {
  let cursor = offset;
  while (
    cursor < raw.length &&
    (raw[cursor] === ' ' ||
      raw[cursor] === '\n' ||
      raw[cursor] === '\r' ||
      raw[cursor] === '\t')
  ) {
    cursor += 1;
  }
  return cursor;
}

function scanString(raw: string, start: number): number {
  if (raw[start] !== '"') return fail('envelope_identity_invalid');
  let cursor = start + 1;
  while (cursor < raw.length) {
    const character = raw[cursor];
    if (character === '"') return cursor + 1;
    if (character === '\\') {
      cursor += 2;
      continue;
    }
    cursor += 1;
  }
  return fail('envelope_identity_invalid');
}

function scanPrimitive(raw: string, start: number): number {
  let cursor = start;
  while (cursor < raw.length && !',}] \n\r\t'.includes(raw[cursor] ?? '')) {
    cursor += 1;
  }
  return cursor;
}

function scanComposite(raw: string, start: number): number {
  const opening = raw[start];
  const closing = opening === '{' ? '}' : ']';
  let depth = 1;
  let inString = false;
  let escaped = false;
  let cursor = start + 1;
  while (cursor < raw.length) {
    const character = raw[cursor];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
    } else if (character === '"') {
      inString = true;
    } else if (character === opening) {
      depth += 1;
    } else if (character === closing) {
      depth -= 1;
      if (depth === 0) return cursor + 1;
    }
    cursor += 1;
  }
  return fail('envelope_identity_invalid');
}

function scanValue(raw: string, start: number): number {
  const character = raw[start];
  if (character === '"') return scanString(raw, start);
  if (character === '{' || character === '[') return scanComposite(raw, start);
  return scanPrimitive(raw, start);
}

function assertTopLevelKeys(raw: string): void {
  let cursor = skipWhitespace(raw, 0);
  if (raw[cursor] !== '{') fail('envelope_identity_invalid');
  cursor = skipWhitespace(raw, cursor + 1);
  const keys = new Set<string>();
  while (cursor < raw.length && raw[cursor] !== '}') {
    const end = scanString(raw, cursor);
    const keyValue: unknown = JSON.parse(raw.slice(cursor, end));
    if (typeof keyValue !== 'string') fail('envelope_identity_invalid');
    if (keys.has(keyValue) ||
        keyValue === '__proto__' ||
        keyValue === 'prototype' ||
        keyValue === 'constructor') {
      fail('envelope_identity_invalid');
    }
    keys.add(keyValue);
    cursor = skipWhitespace(raw, end);
    if (raw[cursor] !== ':') fail('envelope_identity_invalid');
    cursor = skipWhitespace(raw, cursor + 1);
    cursor = skipWhitespace(raw, scanValue(raw, cursor));
    if (raw[cursor] === ',') {
      cursor = skipWhitespace(raw, cursor + 1);
      continue;
    }
    if (raw[cursor] === '}') break;
    fail('envelope_identity_invalid');
  }
  if (raw[cursor] !== '}' || skipWhitespace(raw, cursor + 1) !== raw.length) {
    fail('envelope_identity_invalid');
  }
}

function objectKeysAreExact(value: Readonly<Record<string, unknown>>): boolean {
  const actual = Object.keys(value);
  return actual.length === envelopeKeys.length &&
    envelopeKeys.every(key => Object.hasOwn(value, key));
}

/** Encodes bytes as canonical unpadded URL-safe base64. */
export function encodeCanonicalBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

/** Decodes canonical unpadded URL-safe base64 or throws an envelope error. */
export function decodeCanonicalBase64Url(
  value: unknown,
  minimumBytes: number,
  maximumBytes: number,
  exactBytes?: number,
): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    !base64UrlPattern.test(value) ||
    value.length % 4 === 1
  ) {
    fail('envelope_binary_invalid');
  }
  const padded = value
    .replaceAll('-', '+')
    .replaceAll('_', '/') +
    '='.repeat((4 - value.length % 4) % 4);
  const decoded = new Uint8Array(Buffer.from(padded, 'base64'));
  if (
    encodeCanonicalBase64Url(decoded) !== value ||
    decoded.byteLength < minimumBytes ||
    decoded.byteLength > maximumBytes ||
    (exactBytes !== undefined && decoded.byteLength !== exactBytes)
  ) {
    fail('envelope_binary_invalid');
  }
  return decoded;
}

/** Strictly parses and validates one credential envelope before cryptographic use. */
export function parseAndValidateCredentialEnvelopeV1(
  raw: string | Uint8Array,
  policy: CredentialEnvelopeValidationPolicy,
): ValidatedCredentialEnvelopeV1 {
  let serialized: string;
  if (typeof raw === 'string') {
    if (utf8Bytes(raw) > maxRawEnvelopeBytes) {
      fail('envelope_identity_invalid');
    }
    serialized = raw;
  } else {
    if (raw.byteLength > maxRawEnvelopeBytes) {
      fail('envelope_identity_invalid');
    }
    try {
      serialized = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      fail('envelope_identity_invalid');
    }
  }

  assertTopLevelKeys(serialized);
  let candidate: unknown;
  try {
    candidate = JSON.parse(serialized);
  } catch {
    fail('envelope_identity_invalid');
  }
  if (!isRecord(candidate) || !objectKeysAreExact(candidate)) {
    fail('envelope_identity_invalid');
  }
  if (candidate['envelopeVersion'] !== 1) {
    fail('envelope_identity_invalid');
  }

  const kekProvider = canonicalString(candidate['kekProvider'], 128);
  const kekId = canonicalString(candidate['kekId'], 512);
  const kekVersion = canonicalString(candidate['kekVersion'], 128);
  const kekWrapAlgorithm =
    canonicalKekWrapAlgorithm(candidate['kekWrapAlgorithm']);
  if (
    kekProvider !== policy.activeProviderId ||
    !policy.allowedKekIds.has(kekId) ||
    !policy.knownKekVersions.get(kekId)?.has(kekVersion)
  ) {
    fail('envelope_kek_invalid');
  }
  const expectedByProvider: ReadonlyMap<string, ReadonlySet<KekWrapAlgorithm>> =
    new Map([
      ['local-node-crypto', new Set<KekWrapAlgorithm>(['HMAC-SHA256-KDF'])],
      ['vault-transit', new Set<KekWrapAlgorithm>(['KMS-MANAGED'])],
      ['aws-kms', new Set<KekWrapAlgorithm>(['KMS-MANAGED'])],
      ['gcp-kms', new Set<KekWrapAlgorithm>(['KMS-MANAGED'])],
      ['azure-keyvault', new Set<KekWrapAlgorithm>([
        'RSA-OAEP-256',
        'AES-256-GCM',
      ])],
    ]);
  const approvedForProvider = expectedByProvider.get(kekProvider);
  if (
    candidate['payloadAlgorithm'] !== 'AES-256-GCM' ||
    !policy.approvedKekWrapAlgorithms.has(kekWrapAlgorithm) ||
    (approvedForProvider !== undefined &&
      !approvedForProvider.has(kekWrapAlgorithm))
  ) {
    fail('envelope_algorithm_invalid');
  }

  const wrappedDek = decodeCanonicalBase64Url(
    candidate['wrappedDek'],
    1,
    4096,
  );
  const payloadIv = decodeCanonicalBase64Url(
    candidate['payloadIv'],
    12,
    12,
    12,
  );
  const payloadAuthTag = decodeCanonicalBase64Url(
    candidate['payloadAuthTag'],
    16,
    16,
    16,
  );
  const payloadCiphertext = decodeCanonicalBase64Url(
    candidate['payloadCiphertext'],
    1,
    32_768,
  );

  const envelope: CredentialEnvelopeV1 = Object.freeze({
    envelopeVersion: 1,
    kekProvider,
    kekId,
    kekVersion,
    kekWrapAlgorithm,
    wrappedDek: typeof candidate['wrappedDek'] === 'string'
      ? candidate['wrappedDek']
      : fail('envelope_binary_invalid'),
    payloadAlgorithm: 'AES-256-GCM',
    payloadIv: typeof candidate['payloadIv'] === 'string'
      ? candidate['payloadIv']
      : fail('envelope_binary_invalid'),
    payloadAuthTag: typeof candidate['payloadAuthTag'] === 'string'
      ? candidate['payloadAuthTag']
      : fail('envelope_binary_invalid'),
    payloadCiphertext: typeof candidate['payloadCiphertext'] === 'string'
      ? candidate['payloadCiphertext']
      : fail('envelope_binary_invalid'),
  });
  return Object.freeze({
    envelope,
    wrappedDek,
    payloadIv,
    payloadAuthTag,
    payloadCiphertext,
  });
}
