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
  type CredentialEnvelopeValidationPolicy,
} from '@ai-crew-suite/token-broker-runtime';
import {
  PostgresCredentialStore,
} from '../broker.js';
import type {
  PgClient,
  PgPool,
  PgQueryResult,
} from '../database.js';

const policy: CredentialEnvelopeValidationPolicy = {
  activeProviderId: 'test-kms',
  allowedKekIds: new Set(['kek-1']),
  knownKekVersions: new Map([['kek-1', new Set(['v1', 'v2'])]]),
  approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
};

function row(version = 'v1'): Readonly<Record<string, unknown>> {
  return {
    connection_id: 'connection-1',
    envelope_version: 1,
    kek_provider: 'test-kms',
    kek_wrap_algorithm: 'KMS-MANAGED',
    payload_algorithm: 'AES-256-GCM',
    ciphertext: Buffer.alloc(8, 7),
    nonce: Buffer.alloc(12, 8),
    auth_tag: Buffer.alloc(16, 9),
    wrapped_dek: Buffer.alloc(32, 10),
    kek_id: 'kek-1',
    kek_version: version,
    generation: 1,
    connection_generation: 1,
    principal_kind: 'user',
    principal_id: 'user:alice',
    provider_instance_id: 'provider-1',
  };
}

function poolReturning(
  response: () => Readonly<Record<string, unknown>>[],
) {
  function typedRows<Row>(
    rows: readonly Readonly<Record<string, unknown>>[],
  ): Row[] {
    return JSON.parse(JSON.stringify(rows), (_key, value: unknown) => {
      if (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        'type' in value &&
        value.type === 'Buffer' &&
        'data' in value &&
        Array.isArray(value.data) &&
        value.data.every(byte => typeof byte === 'number')
      ) {
        return Buffer.from(value.data);
      }
      return value;
    });
  }
  class Client implements PgClient {
    public readonly calls: {
      readonly text: string;
      readonly values: readonly unknown[];
    }[] = [];

    public release(): void {}

    public async query<Row extends Record<string, unknown>>(
      text: string,
      values: unknown[] = [],
    ): Promise<PgQueryResult<Row>> {
      this.calls.push({ text, values });
      if (
        text.includes('SELECT envelope_version') ||
        text.includes('SELECT payload.envelope_version')
      ) {
        const rows = response();
        return { rows: typedRows<Row>(rows), rowCount: rows.length };
      }
      if (text.includes('FROM public.connections')) {
        return {
          rows: typedRows<Row>([{
            connection_id: 'connection-1',
            tenant_id: 'tenant-a',
            principal_kind: 'user',
            principal_id: 'user:alice',
            provider_instance_id: 'provider-1',
            provider_account_id: 'account-1',
            status: 'connected',
            granted_permissions: [],
            generation: 1,
          }]),
          rowCount: 1,
        };
      }
      if (text.includes('RETURNING payload.connection_id')) {
        return {
          rows: typedRows<Row>([{ connection_id: 'connection-1' }]),
          rowCount: 1,
        };
      }
      if (text.includes('RETURNING generation')) {
        return {
          rows: typedRows<Row>([{ generation: 1 }]),
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }
  }
  class Pool implements PgPool {
    public constructor(public readonly client: Client) {}

    public async query<Row extends Record<string, unknown>>():
    Promise<PgQueryResult<Row>> {
      return { rows: [], rowCount: 0 };
    }

    public async connect(): Promise<PgClient> {
      return this.client;
    }
  }
  const client = new Client();
  return {
    pool: new Pool(client),
    client,
  };
}

describe('PostgresCredentialStore canonical envelope', () => {
  it('reconstructs and validates one canonical persisted envelope', async () => {
    const { pool } = poolReturning(() => [row()]);
    const store = new PostgresCredentialStore(pool, policy);
    const record = await store.readSecret('tenant-a', 'connection-1');
    expect(record).toBeDefined();
    const envelope: Record<string, unknown> =
      JSON.parse(record?.envelope ?? '{}');
    expect(envelope).toMatchObject({
      envelopeVersion: 1,
      kekProvider: 'test-kms',
      kekId: 'kek-1',
      kekVersion: 'v1',
      kekWrapAlgorithm: 'KMS-MANAGED',
      payloadAlgorithm: 'AES-256-GCM',
    });
    expect(Buffer.from(String(envelope['payloadIv']), 'base64url'))
      .toHaveLength(12);
    expect(Buffer.from(String(envelope['payloadAuthTag']), 'base64url'))
      .toHaveLength(16);
  });

  it('selects and converges canonical candidate rewrap without payload mutation', async () => {
    const { pool, client } = poolReturning(() => [row()]);
    const store = new PostgresCredentialStore(pool, policy);
    const candidates = await store.listDeprecatedCredentialCandidates({
      tenantRef: 'tenant-a',
      activeKekId: 'kek-1',
      activeKekVersion: 'v2',
      limit: 10,
    });
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0];
    if (candidate === undefined) throw new Error('candidate expected');
    const currentEnvelope = JSON.parse(candidate.encryptedCredential.envelope);
    const result = await store.compareAndSwapRewrappedSecret({
      candidate,
      encryptedCredential: {
        ...candidate.encryptedCredential,
        envelope: JSON.stringify({
          ...currentEnvelope,
          kekVersion: 'v2',
          wrappedDek: Buffer.alloc(32, 11).toString('base64url'),
        }),
      },
    });
    expect(result).toBe('ok');
    const update = client.calls.find(call =>
      call.text.includes('UPDATE public.credential_payloads'));
    const assignment = update?.text.split('WHERE')[0] ?? '';
    expect(assignment).not.toContain('ciphertext =');
    expect(assignment).not.toContain('nonce =');
    expect(assignment).not.toContain('auth_tag =');
    expect(assignment).not.toContain('generation =');
  });

  it('denies an unknown historical version during candidate validation', async () => {
    const { pool } = poolReturning(() => [row('v9')]);
    const store = new PostgresCredentialStore(pool, policy);
    const candidates = await store.listDeprecatedCredentialCandidates({
      tenantRef: 'tenant-a',
      activeKekId: 'kek-1',
      activeKekVersion: 'v2',
      limit: 10,
    });
    const candidate = candidates[0];
    if (candidate === undefined) throw new Error('candidate expected');
    await expect(store.compareAndSwapRewrappedSecret({
      candidate,
      encryptedCredential: candidate.encryptedCredential,
    })).rejects.toThrow('TOKEN_BROKER_CREDENTIAL_ENVELOPE_INVALID');
  });

  it('returns a generation conflict without installing stale metadata', async () => {
    const { pool, client } = poolReturning(() => [row()]);
    const store = new PostgresCredentialStore(pool, policy);
    const [candidate] = await store.listDeprecatedCredentialCandidates({
      tenantRef: 'tenant-a',
      activeKekId: 'kek-1',
      activeKekVersion: 'v2',
      limit: 10,
    });
    if (candidate === undefined) throw new Error('candidate expected');
    const result = await store.compareAndSwapRewrappedSecret({
      candidate,
      encryptedCredential: {
        ...candidate.encryptedCredential,
        generation: candidate.encryptedCredential.generation + 1,
        envelope: candidate.encryptedCredential.envelope,
      },
    });
    expect(result).toBe('conflict');
    expect(client.calls.some(call =>
      call.text.includes('UPDATE public.credential_payloads')
    )).toBe(false);
  });
});
