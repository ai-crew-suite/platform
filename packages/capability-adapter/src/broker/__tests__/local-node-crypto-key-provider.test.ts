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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import type {
  AuditLogSink,
  SecretFreeAuditLogEntry,
} from '@ai-crew-suite/workflow-core';
import {
  LocalNodeCryptoKeyProvider,
  type LocalNodeCryptoContext,
} from '../local-node-crypto-key-provider.js';

function auditSink(entries: SecretFreeAuditLogEntry[]): AuditLogSink {
  return {
    append: async entry => {
      entries.push(entry);
      return { durableRecordedAt: entry.occurredAt };
    },
  };
}

function context(tenantRef: ReturnType<typeof createTenantRef>): LocalNodeCryptoContext {
  return {
    tenantRef,
    purpose: 'provider-credential',
    connectionId: 'connection-1',
    principal: 'user:alice',
    providerInstanceId: 'github-cloud',
    generation: 1,
  };
}

describe('LocalNodeCryptoKeyProvider', () => {
  it('encrypts using connection-bound AAD and audits every unwrap', async () => {
    const entries: SecretFreeAuditLogEntry[] = [];
    const provider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(7),
      keyVersion: 'v1',
      auditLogSink: auditSink(entries),
    });
    const tenantRef = createTenantRef('tenant-a');
    const keyContext = context(tenantRef);
    const generated = await provider.generateDataKey(keyContext);
    const recovered = await provider.unwrapDataKey(generated.wrapped, keyContext);

    expect(recovered).toEqual(generated.plaintextDek);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.eventType).toBe('token.dek.unwrapped');
    expect(JSON.stringify(entries[0])).not.toContain(
      Buffer.from(generated.plaintextDek).toString('base64'),
    );

    await expect(provider.unwrapDataKey(
      generated.wrapped,
      { ...keyContext, tenantRef: createTenantRef('tenant-b') },
    )).rejects.toThrow();
    expect(entries).toHaveLength(1);
  });

  it('rejects local master-key use in production without explicit opt-in', () => {
    expect(() => new LocalNodeCryptoKeyProvider({
      environment: 'production',
      masterKey: new Uint8Array(32).fill(1),
      keyVersion: 'v1',
      auditLogSink: auditSink([]),
    })).toThrow(/allowLocalMasterKeyInProduction/);
  });

  it('rewraps under the active key without changing the authenticated context', async () => {
    const entries: SecretFreeAuditLogEntry[] = [];
    const tenantRef = createTenantRef('tenant-a');
    const keyContext = context(tenantRef);
    const provider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(2),
      keyVersion: 'v2',
      previousMasterKeys: { v1: new Uint8Array(32).fill(1) },
      auditLogSink: auditSink(entries),
    });
    const oldProvider = new LocalNodeCryptoKeyProvider({
      environment: 'test',
      masterKey: new Uint8Array(32).fill(1),
      keyVersion: 'v1',
      auditLogSink: auditSink([]),
    });
    const generated = await oldProvider.generateDataKey(keyContext);

    const rewrapped = await provider.rewrap(generated.wrapped, keyContext);
    expect(rewrapped.keyId).toBe('local-node-crypto:v2');
    expect(await provider.unwrapDataKey(rewrapped, keyContext)).toEqual(generated.plaintextDek);
  });
});
