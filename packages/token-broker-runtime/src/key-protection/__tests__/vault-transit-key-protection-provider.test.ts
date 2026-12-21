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
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeCanonicalEnvelopeAad } from '../../canonical-envelope-aad.js';
import type { KeyContext } from '../../contracts/key-protection.js';
import {
  TestAuditSink,
  fixedClock,
} from '../../__tests__/test-helpers.js';
import {
  VaultTransitKeyProtectionProvider,
} from '../vault-transit-key-protection-provider.js';

const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'service:broker',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};
const servers: Server[] = [];

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function vaultServer(): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => {
      if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
    });
    request.on('end', () => {
      if (request.url?.includes('/encrypt/')) {
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        );
        if (!isRecord(parsed) || typeof parsed['plaintext'] !== 'string') {
          response.statusCode = 400;
          response.end('{}');
          return;
        }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({
          data: { ciphertext: `vault:v2:${parsed['plaintext']}` },
        }));
        return;
      }
      if (request.url?.includes('/decrypt/')) {
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        );
        if (!isRecord(parsed) || typeof parsed['ciphertext'] !== 'string') {
          response.statusCode = 400;
          response.end('{}');
          return;
        }
        const parts = parsed['ciphertext'].split(':');
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({
          data: { plaintext: parts[2] ?? '' },
        }));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        data: {
          latest_version: 2,
          min_decryption_version: 1,
        },
      }));
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected loopback listener');
  }
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server =>
    new Promise<void>((resolve, reject) => {
      server.close(error => error === undefined ? resolve() : reject(error));
    })));
});

describe('VaultTransitKeyProtectionProvider', () => {
  it('binds canonical AAD, exact historical versions, and secret-free audit', async () => {
    const endpoint = await vaultServer();
    const audit = new TestAuditSink();
    const provider = new VaultTransitKeyProtectionProvider({
      pinnedKmsEndpoint: endpoint,
      mount: 'transit',
      kekId: 'credential-kek',
      activeKekVersion: '2',
      knownKekVersions: ['1', '2'],
      tokenProvider: async () => 'token',
      auditLogSink: audit,
      clock: fixedClock(),
      allowLoopbackDevelopment: true,
    });
    const aad = encodeCanonicalEnvelopeAad(context);
    const plaintext = new Uint8Array(32).fill(11);
    const wrapped = await provider.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: aad,
    });
    expect(plaintext.every(byte => byte === 0)).toBe(true);
    const recovered = await provider.unwrapKey({
      wrappedKey: wrapped,
      context,
      canonicalAad: aad,
    });
    expect(recovered).toEqual(new Uint8Array(32).fill(11));
    recovered.fill(0);
    expect(audit.entries).toHaveLength(1);
    await expect(provider.getKeyHealth({
      kekId: 'credential-kek',
      kekVersion: '1',
    })).resolves.toEqual({
      kekId: 'credential-kek',
      kekVersion: '1',
      enabled: true,
    });
  });

  it('rejects an AAD substitution before HTTP dispatch', async () => {
    const endpoint = await vaultServer();
    const provider = new VaultTransitKeyProtectionProvider({
      pinnedKmsEndpoint: endpoint,
      mount: 'transit',
      kekId: 'credential-kek',
      activeKekVersion: '2',
      knownKekVersions: ['1', '2'],
      tokenProvider: async () => 'token',
      auditLogSink: new TestAuditSink(),
      clock: fixedClock(),
      allowLoopbackDevelopment: true,
    });
    const canonical = encodeCanonicalEnvelopeAad(context);
    await expect(provider.unwrapKey({
      wrappedKey: {
        kekProvider: 'vault-transit',
        kekId: 'credential-kek',
        kekVersion: '1',
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: 'dmF1bHQ6djE6YWJj',
      },
      context: { ...context, tenantId: 'tenant-other' },
      canonicalAad: canonical,
    })).rejects.toThrow('CANONICAL_AAD_INVALID');
  });
});
