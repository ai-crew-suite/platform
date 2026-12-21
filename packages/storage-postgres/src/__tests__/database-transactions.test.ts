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
  inTenantTransaction,
} from '../database.js';
import type {
  PgClient,
  PgPool,
  PgQueryResult,
} from '../database.js';

interface QueryCall {
  readonly text: string;
  readonly values: readonly unknown[];
}

class RecordingClient implements PgClient {
  public readonly calls: QueryCall[] = [];
  public released = false;

  public release(): void {
    this.released = true;
  }

  public async query<Row extends Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ): Promise<PgQueryResult<Row>> {
    this.calls.push({ text, values });
    return { rows: [], rowCount: 0 };
  }
}

class RecordingPool implements PgPool {
  public connectCount = 0;

  public constructor(public readonly client = new RecordingClient()) {}

  public async connect(): Promise<PgClient> {
    this.connectCount += 1;
    return this.client;
  }

  public async query<Row extends Record<string, unknown>>():
  Promise<PgQueryResult<Row>> {
    return { rows: [], rowCount: 0 };
  }
}

describe('inTenantTransaction', () => {
  it('preserves the existing tenant transaction behavior by default', async () => {
    const pool = new RecordingPool();
    await inTenantTransaction(pool, 'tenant-a', async () => 'ok');
    expect(pool.client.calls.map(call => call.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.tenant_id', $1, true)",
      'COMMIT',
    ]);
    expect(pool.client.released).toBe(true);
  });

  it('sets validated transaction-local timeouts before custody work', async () => {
    const pool = new RecordingPool();
    await inTenantTransaction(
      pool,
      'tenant-a',
      async client => {
        await client.query('SELECT custody_operation');
      },
      { lockTimeoutMs: 2_000, statementTimeoutMs: 5_000 },
    );
    expect(pool.client.calls.map(call => call.text)).toEqual([
      'BEGIN',
      "SELECT set_config('app.tenant_id', $1, true)",
      "SELECT set_config('lock_timeout', $1, true)",
      "SELECT set_config('statement_timeout', $1, true)",
      'SELECT custody_operation',
      'COMMIT',
    ]);
    expect(pool.client.calls[2]?.values).toEqual(['2000ms']);
    expect(pool.client.calls[3]?.values).toEqual(['5000ms']);
  });

  it.each([
    0,
    -1,
    1.5,
    600_001,
  ])('rejects an invalid timeout %s before opening a client', async value => {
    const pool = new RecordingPool();
    await expect(inTenantTransaction(
      pool,
      'tenant-a',
      async () => undefined,
      { lockTimeoutMs: value },
    )).rejects.toThrow('lockTimeoutMs');
    expect(pool.connectCount).toBe(0);
  });
});
