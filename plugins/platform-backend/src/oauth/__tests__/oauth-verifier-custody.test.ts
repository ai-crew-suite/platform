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
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createOAuthVerifierCustody,
  parseOAuthVerifierCustodyKey,
} from '../oauth-verifier-custody.js';

const binding = {
  tenantId: 'tenant-a',
  principalId: 'user:default/alice',
  consentId: 'consent-1',
  providerInstanceId: 'github',
  stateHash: 'ab'.repeat(32),
};
const verifier = 'A'.repeat(43);

describe('OAuth verifier custody', () => {
  it('round trips with dedicated AAD and emits only an opaque envelope', async () => {
    const custody = createOAuthVerifierCustody(randomBytes(32));
    const ciphertext = await custody.encrypt({ ...binding, verifier });
    expect(ciphertext.byteLength).toBeGreaterThan(verifier.length);
    expect(Buffer.from(ciphertext).toString('utf8')).not.toContain(verifier);
    await expect(custody.decrypt({
      ...binding,
      ciphertext,
    })).resolves.toBe(verifier);
  });

  it('rejects ciphertext tampering and AAD drift', async () => {
    const custody = createOAuthVerifierCustody(randomBytes(32));
    const ciphertext = await custody.encrypt({ ...binding, verifier });
    const tampered = Uint8Array.from(ciphertext);
    tampered[tampered.byteLength - 1] =
      (tampered[tampered.byteLength - 1] ?? 0) ^ 1;
    await expect(custody.decrypt({
      ...binding,
      ciphertext: tampered,
    })).rejects.toThrow('invalid');
    await expect(custody.decrypt({
      ...binding,
      principalId: 'user:default/mallory',
      ciphertext,
    })).rejects.toThrow('invalid');
  });

  it('rejects invalid keys, verifier shape, and oversized envelopes', async () => {
    expect(() => parseOAuthVerifierCustodyKey(undefined)).toThrow('32');
    expect(() => parseOAuthVerifierCustodyKey('short')).toThrow('32');
    const custody = createOAuthVerifierCustody(randomBytes(32));
    await expect(custody.encrypt({
      ...binding,
      verifier: 'short',
    })).rejects.toThrow('invalid');
    await expect(custody.decrypt({
      ...binding,
      ciphertext: Uint8Array.from({ length: 4_097 }),
    })).rejects.toThrow('invalid');
  });
});
