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
  PgClient,
  PgPool,
  PgQueryResult,
} from '@ai-crew-suite/storage-postgres';
import { verifyTokenBrokerDatabasePrivileges } from '../database-privileges.js';

class VerifierPool implements PgPool {
  public statement = '';

  public constructor(
    private readonly valid: boolean,
    private readonly failure?: Error,
  ) {}

  public async connect(): Promise<PgClient> {
    throw new Error('verifier must not open a client directly');
  }

  public async query<Row extends Record<string, unknown>>(
    text: string,
  ): Promise<PgQueryResult<Row>> {
    this.statement = text;
    if (this.failure !== undefined) throw this.failure;
    const rows: Row[] = JSON.parse(JSON.stringify([{ valid: this.valid }]));
    return { rows, rowCount: 1 };
  }
}

describe('token broker database privilege verifier', () => {
  it('checks P7 grants, forbidden roles, and forced RLS', async () => {
    const pool = new VerifierPool(true);
    await expect(verifyTokenBrokerDatabasePrivileges(pool)).resolves.toBeUndefined();
    expect(pool.statement).toContain("current_user = 'token_broker'");
    expect(pool.statement).toContain('relforcerowsecurity');
    expect(pool.statement).toContain('platform_backend');
    expect(pool.statement).toContain('execution_worker');
    expect(pool.statement).toContain("'public.connections', 'DELETE'");
    expect(pool.statement).not.toContain(
      "NOT has_table_privilege(\n          current_user, 'public.connections', 'DELETE'",
    );
    expect(pool.statement).toContain('pending_connection_revocations');
    expect(pool.statement).toContain('claim_lease_expires_at_utc');
    expect(pool.statement).toContain('code_verifier_ciphertext');
    expect(pool.statement).toContain('has_column_privilege');
  });

  it('rejects false privilege projections', async () => {
    await expect(verifyTokenBrokerDatabasePrivileges(
      new VerifierPool(false),
    )).rejects.toThrow('TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID');
  });

  it('does not echo database errors', async () => {
    const secret = 'postgres://broker:secret-canary@database.test/private';
    let diagnostic = '';
    try {
      await verifyTokenBrokerDatabasePrivileges(
        new VerifierPool(false, new Error(secret)),
      );
    } catch (error) {
      diagnostic = String(error);
    }
    expect(diagnostic).toBe('Error: TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID');
    expect(diagnostic).not.toContain(secret);
  });
});
