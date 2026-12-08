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
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgPool } from './database.js';

/** Optional location override for migration files in packaged deployments. */
export interface MigrationOptions {
  readonly migrationsDirectory?: string;
}

/**
 * Applies ordered, idempotent SQL migrations while holding a database lock.
 *
 * Each migration is executed in its own transaction. Migrations are safe to
 * replay, so the runner needs no second schema-history table.
 */
export async function migrate(
  pool: PgPool,
  options: MigrationOptions = {},
): Promise<void> {
  const directory =
    options.migrationsDirectory ??
    fileURLToPath(new URL('../migrations/', import.meta.url));
  const files = (await readdir(directory))
    .filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
    .sort();
  if (files.length === 0) {
    throw new Error(`No PostgreSQL migrations found in ${directory}`);
  }

  const client = await pool.connect();
  let lockHeld = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [1_146_243_915]);
    lockHeld = true;
    for (const file of files) {
      const sql = await readFile(join(directory, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('COMMIT');
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Migration ${file} and rollback both failed`,
          );
        }
        throw new Error(`Failed to apply PostgreSQL migration ${file}`, {
          cause: error,
        });
      }
    }
  } finally {
    try {
      if (lockHeld) {
        await client.query('SELECT pg_advisory_unlock($1)', [1_146_243_915]);
      }
    } finally {
      client.release();
    }
  }
}
