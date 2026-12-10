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
import pg from 'pg';
import { PostgresRunStore } from '@ai-crew-suite/storage-postgres';
import { startTokenBroker, validateTokenBrokerRuntimeConfig } from './main.js';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

if (process.env['NODE_ENV'] !== 'development') {
  throw new Error('The local broker bootstrap requires NODE_ENV=development');
}
const databaseUrl = required('TOKEN_BROKER_DATABASE_URL');
const internalServiceToken = required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
const breakGlassToken = required('TOKEN_BROKER_BREAK_GLASS_TOKEN');
const port = Number(process.env['TOKEN_BROKER_PORT'] ?? '7010');
const config = validateTokenBrokerRuntimeConfig({
  port,
  internalServiceToken,
  breakGlassToken,
});
const pool = new pg.Pool({ connectionString: databaseUrl });

try {
  const permissions = await pool.query<{
    broker_role: boolean;
    runs: boolean;
    audit: boolean;
    consent: boolean;
    connections: boolean;
    credentials: boolean;
    fences: boolean;
    leases: boolean;
  }>(`
    SELECT
      (current_user = 'token_broker' AND NOT rol.rolsuper AND NOT rol.rolbypassrls) AS broker_role,
      has_table_privilege(current_user, 'public.runs', 'SELECT') AS runs,
      (has_table_privilege(current_user, 'public.audit_log', 'SELECT')
       AND has_table_privilege(current_user, 'public.audit_log', 'INSERT')) AS audit,
      has_table_privilege(current_user, 'public.oauth_consents', 'SELECT') AS consent,
      NOT EXISTS (
        SELECT 1
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS privilege
        WHERE NOT has_table_privilege(current_user, 'public.connections', privilege)
      ) AS connections,
      NOT EXISTS (
        SELECT 1
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS privilege
        WHERE NOT has_table_privilege(current_user, 'public.credential_payloads', privilege)
      ) AS credentials,
      NOT EXISTS (
        SELECT 1
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS privilege
        WHERE NOT has_table_privilege(current_user, 'public.connector_generation_fences', privilege)
      ) AS fences,
      NOT EXISTS (
        SELECT 1
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS privilege
        WHERE NOT has_table_privilege(current_user, 'public.credential_refresh_lease', privilege)
      ) AS leases
    FROM pg_roles AS rol
    WHERE rol.rolname = current_user
  `);
  if (!permissions.rows[0] || Object.values(permissions.rows[0]).some(value => !value)) {
    throw new Error('Token Broker database role is missing required table privileges');
  }
  const server = await startTokenBroker({
    config,
    host: '127.0.0.1',
    pool,
    runStore: new PostgresRunStore(pool),
    exchangeAdapter: {
      providerId: 'unconfigured',
      async exchange() {
        throw new Error('No credential exchange provider is configured');
      },
    },
  });
  console.warn('Local broker started without a credential exchange provider');
  console.info(`Token Broker listening on 127.0.0.1:${port}`);
  const shutdown = () => {
    server.close(error => {
      if (error) {
        console.error('Token Broker shutdown failed', error);
        process.exitCode = 1;
      }
      void pool.end().catch(poolError => {
        console.error('Token Broker database shutdown failed', poolError);
        process.exitCode = 1;
      });
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch (error) {
  await pool.end();
  throw error;
}
