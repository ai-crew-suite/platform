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
  PostgresOAuthConsentFlowStore,
  type OAuthConsentFlow,
} from '../w04.js';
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

  public constructor(private readonly script: QueryScript) {}

  public release(): void {}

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

const stateHash = 'ab'.repeat(32);
const rawStateCanary = 'RAW-OAUTH-STATE-CANARY';

function flow(): OAuthConsentFlow {
  return {
    tenantId: 'tenant-a',
    principalId: 'user:default/alice',
    connectorId: 'github',
    connectorRevisionDigest: 'sha256:revision',
    requestedScopes: ['repo'],
    stateHash,
    expiresAt: '2030-01-01T00:00:00.000Z',
    status: 'pending',
  };
}

describe('PostgresOAuthConsentFlowStore hashed state', () => {
  it.each([
    rawStateCanary,
    'A'.repeat(64),
    'a'.repeat(63),
    'g'.repeat(64),
  ])('rejects a non-digest state before SQL', async value => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 0,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.create({
      ...flow(),
      stateHash: value,
    })).rejects.toThrow('lowercase SHA-256 digest');
    expect(pool.connectCount).toBe(0);
  });

  it('persists only the validated digest and applies transaction timeouts', async () => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 1,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool, {
      lockTimeoutMs: 2_000,
      statementTimeoutMs: 5_000,
    });
    await store.create(flow());
    const insert = pool.client.calls.find(call =>
      call.text.includes('INSERT INTO public.oauth_consents'));
    expect(insert?.text).toContain('state_hash');
    expect(insert?.text).not.toContain('callback_nonce');
    expect(insert?.values).not.toContain(rawStateCanary);
    expect(insert?.values[5]).toBe(stateHash);
    const tenantCall = pool.client.calls.findIndex(call =>
      call.text.includes("set_config('app.tenant_id'"));
    const timeoutCall = pool.client.calls.findIndex(call =>
      call.text.includes("set_config('statement_timeout'"));
    const insertCall = pool.client.calls.findIndex(call => call === insert);
    expect(tenantCall).toBeLessThan(timeoutCall);
    expect(timeoutCall).toBeLessThan(insertCall);
  });

  it('makes tenant-principal-hash lookup cross-tenant invisible', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('FROM public.oauth_consents')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.get(
      'tenant-a',
      'user:default/mallory',
      stateHash,
    )).resolves.toBeUndefined();
    const lookup = pool.client.calls.find(call =>
      call.text.includes('FROM public.oauth_consents'));
    expect(lookup?.values).toEqual([
      'tenant-a',
      'user:default/mallory',
      stateHash,
    ]);
  });

  it('allows one claim to win and reports a live holder as in progress', async () => {
    let wins = 0;
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.startsWith('UPDATE public.oauth_consents')) {
        wins += 1;
        return wins === 1
          ? { rows: [{ state_hash: stateHash }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      return {
        rows: [{
          status: 'exchanging',
          expires_at_utc: '2030-01-01T00:00:00.000Z',
        }],
        rowCount: 1,
      };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    const claim = {
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      stateHash,
      leaseMs: 1_000,
    };
    await expect(store.claim(claim)).resolves.toBe('claimed');
    await expect(store.claim(claim)).resolves.toBe('in_progress');
  });

  it('marks expired claims failed with a bounded reason', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.startsWith('UPDATE public.oauth_consents')) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [{
          status: 'pending',
          expires_at_utc: '2000-01-01T00:00:00.000Z',
        }],
        rowCount: 1,
      };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.claim({
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      stateHash,
      leaseMs: 1_000,
    })).resolves.toBe('expired');
    const failure = pool.client.calls.slice().reverse().find(call =>
      call.text.includes("failure_code = 'expired'"));
    expect(failure).toBeDefined();
  });

  it('atomically records final failure and rejects oversized reasons', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.startsWith('UPDATE public.oauth_consents')
        ? [{ state_hash: stateHash }]
        : [],
      rowCount: text.startsWith('UPDATE public.oauth_consents') ? 1 : 0,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.fail({
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      stateHash,
      failureCode: 'provider_exchange_failed',
    })).resolves.toBe('failed');
    await expect(store.fail({
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      stateHash,
      failureCode: 'x'.repeat(129),
    })).rejects.toThrow('failureCode');
  });
});
