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
import { encodeCanonicalEnvelopeAad } from '../canonical-envelope-aad.js';
import type { KeyContext } from '../contracts/key-protection.js';

const context: KeyContext = {
  tenantId: 'tenant-\u00e9',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'service:broker',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 12,
};

function expectedAad(): Uint8Array {
  const fields = [
    '1',
    'tenant-\u00e9',
    'connection-1',
    'service',
    'service:broker',
    'provider-1',
    'provider-credential',
    '12',
  ];
  const encoded = fields.map(field => new TextEncoder().encode(field));
  const result = new Uint8Array(
    encoded.reduce((total, field) => total + 4 + field.byteLength, 0),
  );
  const view = new DataView(result.buffer);
  let offset = 0;
  for (const field of encoded) {
    view.setUint32(offset, field.byteLength, false);
    offset += 4;
    result.set(field, offset);
    offset += field.byteLength;
  }
  return result;
}

describe('canonical envelope AAD', () => {
  it('uses exact ordered uint32-BE UTF-8 byte lengths', () => {
    expect(encodeCanonicalEnvelopeAad(context)).toEqual(expectedAad());
  });

  it.each([
    ['tenantId', 'tenant-other'],
    ['connectionId', 'connection-other'],
    ['principalKind', 'user'],
    ['principalId', 'service:other'],
    ['providerInstanceId', 'provider-other'],
    ['purpose', 'checkpoint'],
    ['generation', 13],
  ])('changes when %s changes', (field, value) => {
    const changed: Record<string, unknown> = { ...context };
    changed[field] = value;
    const typedChanged: KeyContext = {
      tenantId: String(changed['tenantId']),
      connectionId: String(changed['connectionId']),
      principalKind: changed['principalKind'] === 'service'
        ? 'service'
        : 'user',
      principalId: String(changed['principalId']),
      providerInstanceId: String(changed['providerInstanceId']),
      purpose: changed['purpose'] === 'checkpoint'
        ? 'checkpoint'
        : 'provider-credential',
      generation: Number(changed['generation']),
    };
    expect(encodeCanonicalEnvelopeAad(typedChanged)).not.toEqual(
      encodeCanonicalEnvelopeAad(context),
    );
  });
});
