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
import type { KeyContext } from './contracts/key-protection.js';

const textEncoder = new TextEncoder();
const principalKinds = new Set<KeyContext['principalKind']>(['user', 'service']);
const purposes = new Set<KeyContext['purpose']>([
  'provider-credential',
  'workflow-payload',
  'checkpoint',
  'oauth-pkce-verifier',
]);
const contextKeys = [
  'tenantId',
  'connectionId',
  'principalKind',
  'principalId',
  'providerInstanceId',
  'purpose',
  'generation',
];

function invalid(): never {
  throw new TypeError('TOKEN_BROKER_CANONICAL_AAD_INVALID');
}

function requiredCanonicalString(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim()
  ) {
    invalid();
  }
  return value;
}

function encodedField(value: string): Uint8Array {
  const encoded = textEncoder.encode(value);
  if (encoded.byteLength === 0 || encoded.byteLength > 0xffffffff) {
    invalid();
  }
  return encoded;
}

/** Encodes the exact length-prefixed UTF-8 context tuple for envelope v1 AAD. */
export function encodeCanonicalEnvelopeAad(context: KeyContext): Uint8Array {
  const actualKeys = Object.keys(context);
  if (
    actualKeys.length !== contextKeys.length ||
    contextKeys.some(key => !Object.hasOwn(context, key)) ||
    !principalKinds.has(context.principalKind) ||
    !purposes.has(context.purpose) ||
    !Number.isSafeInteger(context.generation) ||
    context.generation < 0 ||
    Object.is(context.generation, -0)
  ) {
    invalid();
  }
  const fields = [
    encodedField('1'),
    encodedField(requiredCanonicalString(context.tenantId)),
    encodedField(requiredCanonicalString(context.connectionId)),
    encodedField(context.principalKind),
    encodedField(requiredCanonicalString(context.principalId)),
    encodedField(requiredCanonicalString(context.providerInstanceId)),
    encodedField(context.purpose),
    encodedField(String(context.generation)),
  ];
  const length = fields.reduce((total, field) => total + 4 + field.byteLength, 0);
  const result = new Uint8Array(length);
  const view = new DataView(result.buffer, result.byteOffset, result.byteLength);
  let offset = 0;
  for (const field of fields) {
    view.setUint32(offset, field.byteLength, false);
    offset += 4;
    result.set(field, offset);
    offset += field.byteLength;
  }
  return result;
}

/** Verifies provider-supplied AAD bytes against the caller's exact context tuple. */
export function assertCanonicalEnvelopeAad(
  context: KeyContext,
  supplied: Uint8Array,
): void {
  const expected = encodeCanonicalEnvelopeAad(context);
  if (
    supplied.byteLength !== expected.byteLength ||
    !Buffer.from(supplied).equals(Buffer.from(expected))
  ) {
    invalid();
  }
}
