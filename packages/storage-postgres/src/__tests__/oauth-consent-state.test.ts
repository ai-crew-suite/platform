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
    response.rows.forEach((source, index) => {
      const ciphertext = source['code_verifier_ciphertext'];
      const destination = rows[index];
      if (ciphertext instanceof Uint8Array && destination !== undefined) {
        Object.assign(destination, { code_verifier_ciphertext: ciphertext });
      }
    });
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
    consentId: 'consent-1',
    connectorId: 'github',
    connectorRevisionDigest: 'sha256:revision',
    requestedScopes: ['repo'],
    stateHash,
    redirectUri: 'https://broker.test/oauth/callback',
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
    expect(insert?.values[2]).toBe('consent-1');
    expect(insert?.values[6]).toBe(stateHash);
    expect(insert?.values[8]).toBe('https://broker.test/oauth/callback');
    const tenantCall = pool.client.calls.findIndex(call =>
      call.text.includes("set_config('app.tenant_id'"));
    const timeoutCall = pool.client.calls.findIndex(call =>
      call.text.includes("set_config('statement_timeout'"));
    const insertCall = pool.client.calls.findIndex(call => call === insert);
    expect(tenantCall).toBeLessThan(timeoutCall);
    expect(timeoutCall).toBeLessThan(insertCall);
  });

  it('looks up only the exact tenant-principal-consent identity', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.includes('FROM public.oauth_consents')
        ? [{
            tenant_id: 'tenant-a',
            principal_id: 'user:default/alice',
            consent_id: 'consent-1',
            connector_id: 'github',
            connector_revision_digest: 'sha256:revision',
            requested_scopes: ['repo'],
            state_hash: stateHash,
            code_verifier_ciphertext: Uint8Array.of(1, 2, 3),
            redirect_uri: 'https://broker.test/oauth/callback',
            expires_at_utc: '2030-01-01T00:00:00.000Z',
            provider_account_id: 'account-1',
            status: 'pending',
            claim_lease_expires_at_utc: null,
            completed_at_utc: null,
            resulting_connection_id: null,
            failure_code: null,
          }]
        : [],
      rowCount: text.includes('FROM public.oauth_consents') ? 1 : 0,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.getByConsentId(
      'tenant-a',
      'user:default/alice',
      'consent-1',
    )).resolves.toMatchObject({
      consentId: 'consent-1',
      codeVerifierCiphertext: Uint8Array.of(1, 2, 3),
      redirectUri: 'https://broker.test/oauth/callback',
      status: 'pending',
    });
    const lookup = pool.client.calls.find(call =>
      call.text.includes('FROM public.oauth_consents'));
    expect(lookup?.text).toContain('consent_id = $3');
    expect(lookup?.values).toEqual([
      'tenant-a',
      'user:default/alice',
      'consent-1',
    ]);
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
          claim_lease_expires_at_utc: '2030-01-01T00:00:00.000Z',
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

  it('claims consent IDs only from pending and preserves one live winner', async () => {
    let wins = 0;
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.startsWith('UPDATE public.oauth_consents')) {
        wins += 1;
        return wins === 1
          ? {
              rows: [{ consent_id: 'consent-1', state_hash: stateHash }],
              rowCount: 1,
            }
          : { rows: [], rowCount: 0 };
      }
      return {
        rows: [{
          status: 'exchanging',
          expires_at_utc: '2030-01-01T00:00:00.000Z',
          claim_lease_expires_at_utc: '2030-01-01T00:00:00.000Z',
        }],
        rowCount: 1,
      };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    const claim = {
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      consentId: 'consent-1',
      leaseMs: 1_000,
    };
    await expect(store.claimByConsentId(claim)).resolves.toBe('claimed');
    await expect(store.claimByConsentId(claim)).resolves.toBe('in_progress');
    const updates = pool.client.calls.filter(call =>
      call.text.startsWith('UPDATE public.oauth_consents'));
    expect(updates[0]?.text).toContain("status = 'pending'");
    expect(updates[0]?.text).not.toContain("OR (\n");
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

  it('terminalizes a stale exchanging lease without reclaiming it', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.startsWith('UPDATE public.oauth_consents')) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [{
          status: 'exchanging',
          expires_at_utc: '2030-01-01T00:00:00.000Z',
          claim_lease_expires_at_utc: '2000-01-01T00:00:00.000Z',
        }],
        rowCount: 1,
      };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.claimByConsentId({
      tenantId: 'tenant-a',
      principalId: 'user:default/alice',
      consentId: 'consent-1',
      leaseMs: 1_000,
    })).resolves.toBe('failed');
    const claimSql = pool.client.calls.filter(call =>
      call.text.startsWith('UPDATE public.oauth_consents'));
    expect(claimSql).toHaveLength(2);
    expect(claimSql[0]?.text).toContain("status = 'pending'");
    expect(claimSql[1]?.text).toContain('exchange_lease_expired');
    expect(claimSql[1]?.text).toContain('code_verifier_ciphertext = NULL');
  });

  it('clears verifier custody when completing by consent ID', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [{
            connector_id: flow().connectorId,
            connector_revision_digest: flow().connectorRevisionDigest,
            consent_id: flow().consentId,
            redirect_uri: flow().redirectUri,
            requested_scopes: flow().requestedScopes,
            expires_at_utc: flow().expiresAt,
            provider_account_id: 'account-1',
          }],
          rowCount: 1,
        };
      }
      return {
        rows: text.startsWith('UPDATE public.oauth_consents')
          ? [{ consent_id: 'consent-1', state_hash: stateHash }]
          : [],
        rowCount: text.startsWith('UPDATE public.oauth_consents') ? 1 : 0,
      };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.completeByConsentId(
      flow(),
      'account-1',
      'connection-1',
    )).resolves.toBe('completed');
    const completion = pool.client.calls.slice().reverse().find(call =>
      call.text.includes("SET status = 'completed'"));
    expect(completion?.text).toContain('code_verifier_ciphertext = NULL');
    expect(completion?.text).not.toContain('provider_account_id =');
    expect(completion?.values).toEqual([
      'tenant-a',
      'user:default/alice',
      'consent-1',
      'connection-1',
    ]);
  });

  it('preserves the redirect pin while terminalizing account mismatch', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('FOR UPDATE')) {
        return {
          rows: [{
            connector_id: flow().connectorId,
            connector_revision_digest: flow().connectorRevisionDigest,
            consent_id: flow().consentId,
            redirect_uri: flow().redirectUri,
            requested_scopes: flow().requestedScopes,
            expires_at_utc: flow().expiresAt,
            provider_account_id: 'expected-account',
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.completeByConsentId(
      flow(),
      'other-account',
      'connection-1',
    )).resolves.toBe('account_mismatch');
    const failure = pool.client.calls.find(call =>
      call.text.includes("failure_code = 'account_mismatch'"));
    expect(failure?.text).toContain('code_verifier_ciphertext = NULL');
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
    const failure = pool.client.calls.find(call =>
      call.text.includes("failure_code = $4"));
    expect(failure?.text).toContain('code_verifier_ciphertext = NULL');
  });

  it('persists bounded verifier ciphertext with a principal cap', async () => {
    const ciphertext = Uint8Array.of(5, 4, 3, 2, 1);
    const pool = new ScriptedPool(new ScriptedClient(text => {
      if (text.includes('pending_count')) {
        return { rows: [{ pending_count: 2 }], rowCount: 1 };
      }
      if (text.includes('RETURNING consent_id')) {
        return { rows: [{ consent_id: 'consent-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.createWithinPrincipalLimit({
      ...flow(),
      codeVerifierCiphertext: ciphertext,
    }, 3)).resolves.toBe('created');
    const calls = pool.client.calls;
    const lock = calls.findIndex(call =>
      call.text.includes('pg_advisory_xact_lock'));
    const prune = calls.findIndex(call =>
      call.text.includes("failure_code = CASE"));
    const count = calls.findIndex(call =>
      call.text.includes('pending_count'));
    const insert = calls.find(call =>
      call.text.includes('INSERT INTO public.oauth_consents'));
    expect(lock).toBeLessThan(prune);
    expect(prune).toBeLessThan(count);
    expect(insert?.values[7]).toBe(ciphertext);
    expect(insert?.text).toContain('code_verifier_ciphertext');
  });

  it('returns capacity exhausted before inserting after pruning expired flows', async () => {
    const pool = new ScriptedPool(new ScriptedClient(text => ({
      rows: text.includes('pending_count') ? [{ pending_count: 10 }] : [],
      rowCount: text.includes('pending_count') ? 1 : 0,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.createWithinPrincipalLimit({
      ...flow(),
      codeVerifierCiphertext: Uint8Array.of(1),
    }, 10)).resolves.toBe('capacity_exhausted');
    const prune = pool.client.calls.findIndex(call =>
      call.text.includes("failure_code = CASE"));
    const count = pool.client.calls.findIndex(call =>
      call.text.includes('pending_count'));
    expect(prune).toBeLessThan(count);
    expect(pool.client.calls.some(call =>
      call.text.includes('INSERT INTO public.oauth_consents'),
    )).toBe(false);
  });

  it.each([0, 101, 1.5])('rejects invalid capacity %s before SQL', async capacity => {
    const pool = new ScriptedPool(new ScriptedClient(() => ({
      rows: [],
      rowCount: 0,
    })));
    const store = new PostgresOAuthConsentFlowStore(pool);
    await expect(store.createWithinPrincipalLimit({
      ...flow(),
      codeVerifierCiphertext: Uint8Array.of(1),
    }, capacity)).rejects.toThrow('integer from 1 to 100');
    expect(pool.connectCount).toBe(0);
  });
});
