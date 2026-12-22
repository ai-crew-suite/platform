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
import { verifyPlatformBackendDatabasePrivileges } from '../database-privileges.js';

class VerifierPool implements PgPool {
  public statement = '';

  public constructor(private readonly valid: boolean) {}

  public async connect(): Promise<PgClient> {
    throw new Error('verifier must not open a client directly');
  }

  public async query<Row extends Record<string, unknown>>(
    text: string,
  ): Promise<PgQueryResult<Row>> {
    this.statement = text;
    const rows: Row[] = JSON.parse(JSON.stringify([{ valid: this.valid }]));
    return { rows, rowCount: 1 };
  }
}

describe('platform backend database privilege verifier', () => {
  it('allows a role with absent or inaccessible custody relations', async () => {
    const pool = new VerifierPool(true);
    await expect(
      verifyPlatformBackendDatabasePrivileges(pool),
    ).resolves.toBeUndefined();
    expect(pool.statement).toContain('to_regclass(name) IS NOT NULL');
    expect(pool.statement).toContain('has_table_privilege');
    expect(pool.statement).toContain('rolbypassrls');
    expect(pool.statement).toContain("to_regclass('public.oauth_consents')");
    expect(pool.statement).toContain("'public.oauth_consents', 'SELECT'");
    expect(pool.statement).toContain("'public.oauth_consents', 'INSERT'");
    expect(pool.statement).toContain("'public.oauth_consents', 'UPDATE'");
    expect(pool.statement).toContain("NOT has_table_privilege");
  });

  it.each([
    'SELECT',
    'INSERT',
    'UPDATE',
    'DELETE',
  ])('rejects an effective %s custody privilege', async privilege => {
    const pool = new VerifierPool(false);
    await expect(
      verifyPlatformBackendDatabasePrivileges(pool),
    ).rejects.toThrow('PLATFORM_BACKEND_DATABASE_PRIVILEGES_INVALID');
    expect(pool.statement).toContain(`'${privilege}'`);
  });
});
