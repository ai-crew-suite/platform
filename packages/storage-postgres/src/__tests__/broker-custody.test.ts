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
import type {
  CredentialEnvelopeValidationPolicy,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type PrincipalRef,
} from '@ai-crew-suite/workflow-core';
import { PostgresCredentialStore } from '../broker.js';
import type {
  PgClient,
  PgPool,
  PgQueryResult,
} from '../database.js';

interface QueryCall {
  readonly text: string;
  readonly values: readonly unknown[];
}

interface ScriptResult {
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly rowCount: number;
}

type QueryScript = (
  text: string,
  values: readonly unknown[],
) => ScriptResult;

class ScriptedClient implements PgClient {
  public readonly calls: QueryCall[] = [];
  public released = false;

  public constructor(private readonly script: QueryScript) {}

  public release(): void {
    this.released = true;
  }

  public async query<Row extends Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<PgQueryResult<Row>> {
    this.calls.push({ text, values });
    if (
      text === 'BEGIN' ||
      text === 'COMMIT' ||
      text === 'ROLLBACK' ||
      text.startsWith('SELECT set_config')
    ) {
      return { rows: [], rowCount: 0 };
    }
    const response = this.script(text, values);
    const rows: Row[] = JSON.parse(JSON.stringify(response.rows));
    return { rows, rowCount: response.rowCount };
  }
}

class ScriptedPool implements PgPool {
  public connectCount = 0;

  public constructor(public readonly client: ScriptedClient) {}

  public async connect(): Promise<PgClient> {
    this.connectCount += 1;
    return this.client;
  }

  public async query<Row extends Record<string, unknown>>():
  Promise<PgQueryResult<Row>> {
    return { rows: [], rowCount: 0 };
  }
}

const policy: CredentialEnvelopeValidationPolicy = {
  activeProviderId: 'test-kms',
  allowedKekIds: new Set(['kek-1']),
  knownKekVersions: new Map([['kek-1', new Set(['v1'])]]),
  approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
};

const principal: PrincipalRef = {
  kind: 'user',
  entityRef: 'user:default/alice',
};
const tenantRef = createTenantRef('tenant-a');

function envelope(generation: number): string {
  return JSON.stringify({
    envelopeVersion: 1,
    kekProvider: 'test-kms',
    kekId: 'kek-1',
    kekVersion: 'v1',
    kekWrapAlgorithm: 'KMS-MANAGED',
    wrappedDek: Buffer.alloc(32, 1).toString('base64url'),
    payloadAlgorithm: 'AES-256-GCM',
    payloadIv: Buffer.alloc(12, 2).toString('base64url'),
    payloadAuthTag: Buffer.alloc(16, 3).toString('base64url'),
    payloadCiphertext: Buffer.alloc(8, generation).toString('base64url'),
  });
}

function transactionOptionsIndex(calls: readonly QueryCall[]): number {
  return calls.findIndex(call =>
    call.text.includes("set_config('statement_timeout'"));
}

describe('PostgresCredentialStore custody CAS', () => {
  it('upserts one complete identity and applies broker timeouts first', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('INSERT INTO public.connections')) {
        return {
          rows: [{ connection_id: 'connection-1', generation: 1 }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    }));
    const store = new PostgresCredentialStore(
      pool,
      policy,
      undefined,
      { lockTimeoutMs: 2_000, statementTimeoutMs: 5_000 },
    );
    await expect(store.upsertConnection({
      tenantRef,
      principal,
      providerInstanceId: 'github',
      providerAccountId: 'account-1',
      status: 'connected',
      grantedPermissions: ['repo'],
    })).resolves.toEqual({
      connectionId: 'connection-1',
      generation: 1,
    });
    const insert = pool.client.calls.find(call =>
      call.text.includes('INSERT INTO public.connections'));
    expect(insert?.text).toContain(
      'tenant_id, principal_kind, principal_id',
    );
    expect(insert?.text).not.toContain('ON CONFLICT (tenant_id, connection_id)');
    expect(insert?.values[5]).toBe('account-1');
    expect(transactionOptionsIndex(pool.client.calls)).toBeLessThan(
      pool.client.calls.findIndex(call => call === insert),
    );
  });

  it.each([
    undefined,
    '',
    '   ',
    ' account-1',
    'account-1 ',
  ])('rejects an invalid user provider account before SQL: %s', async account => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 0,
    })));
    const store = new PostgresCredentialStore(pool, policy);
    await expect(store.upsertConnection({
      tenantRef,
      principal,
      providerInstanceId: 'github',
      ...(account === undefined ? {} : { providerAccountId: account }),
      status: 'connected',
      grantedPermissions: [],
    })).rejects.toThrow('providerAccountId');
    expect(pool.connectCount).toBe(0);
  });

  it('normalizes service provider accounts to NULL', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.includes('INSERT INTO public.connections')
        ? [{ connection_id: 'connection-service', generation: 0 }]
        : [],
      rowCount: text.includes('INSERT INTO public.connections') ? 1 : 0,
    })));
    const store = new PostgresCredentialStore(pool, policy);
    await store.upsertConnection({
      tenantRef,
      principal: { kind: 'service', servicePrincipalId: 'system:service' },
      providerInstanceId: 'github',
      providerAccountId: 'ignored-account',
      status: 'connected',
      grantedPermissions: [],
    });
    const insert = pool.client.calls.find(call =>
      call.text.includes('INSERT INTO public.connections'));
    expect(insert?.values[5]).toBeNull();
  });

  it('rejects a stale explicit reconnect generation without a row', async () => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 0,
    })));
    const store = new PostgresCredentialStore(pool, policy);
    await expect(store.upsertConnection({
      tenantRef,
      principal,
      providerInstanceId: 'github',
      providerAccountId: 'account-1',
      status: 'connected',
      grantedPermissions: [],
      expectedGeneration: 2,
    })).rejects.toThrow('TOKEN_BROKER_CONNECTION_GENERATION_CONFLICT');
  });

  it('rejects skipped generations before database work', async () => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 0,
    })));
    const store = new PostgresCredentialStore(pool, policy);
    await expect(store.compareAndSwapSecret({
      tenantRef,
      connectionId: 'connection-1',
      envelope: envelope(3),
      generation: 3,
    }, 1)).rejects.toThrow('advance by exactly one');
    expect(pool.connectCount).toBe(0);
  });

  it('returns conflict for a stale connection generation', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.includes('SELECT generation FROM public.connections')
        ? [{ generation: 2 }]
        : [],
      rowCount: text.includes('SELECT generation FROM public.connections')
        ? 1
        : 0,
    })));
    const store = new PostgresCredentialStore(pool, policy);
    await expect(store.compareAndSwapSecret({
      tenantRef,
      connectionId: 'connection-1',
      envelope: envelope(2),
      generation: 2,
    }, 1)).resolves.toBe('conflict');
    expect(pool.client.calls.some(call =>
      call.text.includes('UPDATE public.credential_payloads'))).toBe(false);
  });

  it('treats equal generation fences as idempotent and lower fences as conflict', async () => {
    const equalPool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('INSERT INTO public.connector_generation_fences')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ fence_generation: 4 }], rowCount: 1 };
    }));
    const equalStore = new PostgresCredentialStore(equalPool, policy);
    await expect(equalStore.advanceCredentialGenerationFence(
      'tenant-a',
      'connector-1',
      4,
    )).resolves.toBe('ok');

    const lowerPool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('INSERT INTO public.connector_generation_fences')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ fence_generation: 5 }], rowCount: 1 };
    }));
    const lowerStore = new PostgresCredentialStore(lowerPool, policy);
    await expect(lowerStore.advanceCredentialGenerationFence(
      'tenant-a',
      'connector-1',
      4,
    )).resolves.toBe('conflict');
  });

  it('acquires only a free or expired refresh lease', async () => {
    const expiredPool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.includes('INSERT INTO public.credential_refresh_lease')
        ? [{ holder_id: 'replica-b' }]
        : [],
      rowCount: text.includes('INSERT INTO public.credential_refresh_lease')
        ? 1
        : 0,
    })));
    const expiredStore = new PostgresCredentialStore(expiredPool, policy);
    await expect(expiredStore.acquireRefreshLease(
      'tenant-a',
      'connection-1',
      'replica-b',
      3,
      1_000,
    )).resolves.toBe('acquired');

    const heldPool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('INSERT INTO public.credential_refresh_lease')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ holder_id: 'replica-a' }], rowCount: 1 };
    }));
    const heldStore = new PostgresCredentialStore(heldPool, policy);
    await expect(heldStore.acquireRefreshLease(
      'tenant-a',
      'connection-1',
      'replica-b',
      3,
      1_000,
    )).resolves.toBe('held');
  });
});
