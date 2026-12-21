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
import { afterAll, beforeAll } from 'vitest';
import {
  encodeCanonicalEnvelopeAad,
  LocalNodeCryptoKeyProvider,
  VaultTransitKeyProtectionProvider,
  type KeyHealth,
  type KeyHealthRequest,
  type KeyContext,
  type KeyReference,
  type RewrapKeyInput,
  type UnwrapKeyInput,
  type WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';
import {
  runKeyProtectionConformanceSuite,
  type ProviderHarness,
} from '../index.js';

const context: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'service',
  principalId: 'service:broker',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};
const clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };
const auditLogSink = {
  async append(entry: { readonly occurredAt: string }) {
    return { durableRecordedAt: entry.occurredAt };
  },
};

class CountingLocalProvider extends LocalNodeCryptoKeyProvider {
  public wrapCalls = 0;
  public unwrapCalls = 0;
  public rewrapCalls = 0;
  public healthCalls = 0;

  public override async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    const result = await super.wrapKey(input);
    this.wrapCalls += 1;
    return result;
  }

  public override async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    const result = await super.unwrapKey(input);
    this.unwrapCalls += 1;
    return result;
  }

  public override async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    const result = await super.rewrapKey(input);
    this.rewrapCalls += 1;
    return result;
  }

  public override async getKeyHealth(
    input: KeyHealthRequest,
  ): Promise<KeyHealth> {
    const result = await super.getKeyHealth(input);
    this.healthCalls += 1;
    return result;
  }
}

async function localHarness(): Promise<ProviderHarness> {
  const historical = new LocalNodeCryptoKeyProvider({
    environment: 'test',
    masterKey: new Uint8Array(32).fill(1),
    kekId: 'local-kek',
    keyVersion: 'v1',
    auditLogSink,
    clock,
  });
  const provider = new CountingLocalProvider({
    environment: 'test',
    masterKey: new Uint8Array(32).fill(2),
    kekId: 'local-kek',
    keyVersion: 'v2',
    previousMasterKeys: { v1: new Uint8Array(32).fill(1) },
    auditLogSink,
    clock,
  });
  return {
    provider,
    context,
    historicalVersion: 'v1',
    counters: {
      wrap: () => provider.wrapCalls,
      unwrap: () => provider.unwrapCalls,
      rewrap: () => provider.rewrapCalls,
      health: () => provider.healthCalls,
    },
    seedHistoricalKey: plaintext => historical.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    }),
  };
}

let vaultOrigin = '';
let vaultServer: Server | undefined;
let vaultWrapCalls = 0;
let vaultUnwrapCalls = 0;
let vaultHealthCalls = 0;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

beforeAll(async () => {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => {
      if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
    });
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      if (request.url?.includes('/encrypt/')) {
        vaultWrapCalls += 1;
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        );
        if (!isRecord(parsed) || typeof parsed['plaintext'] !== 'string') {
          response.statusCode = 400;
          response.end('{}');
          return;
        }
        const version = Number(parsed['key_version']);
        response.end(JSON.stringify({
          data: {
            ciphertext: `vault:v${version}:${parsed['plaintext']}`,
          },
        }));
        return;
      }
      if (request.url?.includes('/decrypt/')) {
        vaultUnwrapCalls += 1;
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        );
        if (!isRecord(parsed) || typeof parsed['ciphertext'] !== 'string') {
          response.statusCode = 400;
          response.end('{}');
          return;
        }
        response.end(JSON.stringify({
          data: { plaintext: parsed['ciphertext'].split(':')[2] ?? '' },
        }));
        return;
      }
      vaultHealthCalls += 1;
      response.end(JSON.stringify({
        data: {
          latest_version: 2,
          min_decryption_version: 1,
        },
      }));
    });
  });
  vaultServer = server;
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected loopback listener');
  }
  vaultOrigin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (vaultServer !== undefined) {
    await new Promise<void>((resolve, reject) => {
      vaultServer?.close(
        error => error === undefined ? resolve() : reject(error),
      );
    });
  }
});

async function vaultHarness(): Promise<ProviderHarness> {
  const historical = new VaultTransitKeyProtectionProvider({
    pinnedKmsEndpoint: vaultOrigin,
    mount: 'transit',
    kekId: 'vault-kek',
    activeKekVersion: '1',
    knownKekVersions: ['1', '2'],
    tokenProvider: async () => 'token',
    auditLogSink,
    clock,
    allowLoopbackDevelopment: true,
  });
  const provider = new VaultTransitKeyProtectionProvider({
    pinnedKmsEndpoint: vaultOrigin,
    mount: 'transit',
    kekId: 'vault-kek',
    activeKekVersion: '2',
    knownKekVersions: ['1', '2'],
    tokenProvider: async () => 'token',
    auditLogSink,
    clock,
    allowLoopbackDevelopment: true,
  });
  return {
    provider,
    context,
    historicalVersion: '1',
    counters: {
      wrap: () => vaultWrapCalls,
      unwrap: () => vaultUnwrapCalls,
      rewrap: () => 0,
      health: () => vaultHealthCalls,
    },
    seedHistoricalKey: plaintext => historical.wrapKey({
      plaintextDek: plaintext,
      context,
      canonicalAad: encodeCanonicalEnvelopeAad(context),
    }),
  };
}

runKeyProtectionConformanceSuite('local-node crypto', localHarness);
runKeyProtectionConformanceSuite('Vault Transit', vaultHarness);
