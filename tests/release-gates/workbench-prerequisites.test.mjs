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
import assert from 'node:assert/strict';
import test from 'node:test';
import { Connection } from '@temporalio/client';
import { Pool } from 'pg';

test('WB36 workbench prerequisites reach the isolated PostgreSQL and Temporal targets', async () => {
  assert.equal(process.env.RUN_WB36_E2E, '1');
  const databaseUrl = process.env.WB36_POSTGRES_URL;
  const temporalAddress = process.env.WB36_TEMPORAL_ADDRESS;
  assert.ok(databaseUrl);
  assert.ok(temporalAddress);

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    const result = await pool.query('SELECT 1 AS wb36_ready');
    assert.equal(result.rows[0]?.wb36_ready, 1);
  } finally {
    await pool.end();
  }

  const connection = await Connection.connect({ address: temporalAddress });
  await connection.close();
});
