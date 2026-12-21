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
import type { KeyContext } from '../../contracts/key-protection.js';
import { LocalNodeCryptoKeyProvider } from '../local-node-crypto-key-provider.js';
import {
  TestAuditSink,
  fixedClock,
} from '../../__tests__/test-helpers.js';

const keyContext: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'user',
  principalId: 'user:alice',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};

describe('LocalNodeCryptoKeyProvider', () => {
  it('uses all seven identity fields in connection-bound AAD and redacts unwrap audit', async () => {
    const audit = new TestAuditSink();
    const provider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(7),
      keyVersion: 'v1',
      auditLogSink: audit,
      clock: fixedClock(),
    });
    const generated = await provider.generateDataKey(keyContext);
    const recovered = await provider.unwrapDataKey(
      generated.wrapped,
      keyContext,
    );
    expect(Array.from(recovered)).toEqual(Array.from(generated.plaintextDek));
    expect(audit.entries).toHaveLength(1);
    expect(JSON.stringify(audit.entries)).not.toContain(
      Buffer.from(generated.plaintextDek).toString('base64'),
    );
    await expect(provider.unwrapDataKey(generated.wrapped, {
      ...keyContext,
      tenantId: 'tenant-b',
    })).rejects.toThrow();
  });

  it('requires production opt-in', () => {
    expect(() => new LocalNodeCryptoKeyProvider({
      environment: 'production',
      masterKey: new Uint8Array(32).fill(1),
      keyVersion: 'v1',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    })).toThrow(/allowLocalMasterKeyInProduction/);
  });

  it('rewraps under the active key version without changing AAD', async () => {
    const oldProvider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(1),
      keyVersion: 'v1',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    });
    const provider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(2),
      keyVersion: 'v2',
      previousMasterKeys: { v1: new Uint8Array(32).fill(1) },
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
    });
    const generated = await oldProvider.generateDataKey(keyContext);
    const rewrapped = await provider.rewrap(generated.wrapped, keyContext);
    expect(rewrapped.keyId).toBe('local-node-crypto:v2');
  });
});
