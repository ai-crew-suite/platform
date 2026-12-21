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
import {
  PostgresAuditLogSink,
  PostgresRunStore,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  BoundedKeyProtectionProvider,
  createBrokerRuntime,
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2BrokerProvider } from '@ai-crew-suite/token-broker-providers';
import { probeTokenBrokerKekHealth } from './kms-startup-probe.js';
import {
  credentialEnvelopePolicyFromStartupConfig,
  parseTokenBrokerKmsStartupConfig,
} from './kms-startup-config.js';
import { selectTokenBrokerKmsProvider } from './kms-provider-selection.js';
import { startTokenBroker, validateTokenBrokerRuntimeConfig } from './main.js';
import {
  parseTokenBrokerProviderStartupConfig,
} from './provider-startup-config.js';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const databaseUrl = required('TOKEN_BROKER_DATABASE_URL');
const internalServiceToken = required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
const breakGlassToken = required('TOKEN_BROKER_BREAK_GLASS_TOKEN');
const kmsConfig = parseTokenBrokerKmsStartupConfig();
const providerConfig = parseTokenBrokerProviderStartupConfig(process.env);
const providerInstances = new ProviderInstanceRegistry(
  providerConfig.providerInstances,
);
const clock = { now: () => new Date() };
const oauth2Provider = new OAuth2BrokerProvider({
  providerInstances,
  clientSecrets: providerConfig.clientSecretResolver,
  clock,
});
const providers = new InMemoryBrokerCredentialProviderRegistry([
  oauth2Provider,
]);
providerInstances.validateProviderTypes(providers);
const port = Number(process.env['TOKEN_BROKER_PORT'] ?? '7010');
const expirySkewSeconds = Number(
  process.env['TOKEN_BROKER_EXPIRY_SKEW_SECONDS'] ?? '30',
);
if (
  !Number.isSafeInteger(expirySkewSeconds) ||
  expirySkewSeconds < 0 ||
  expirySkewSeconds > 300
) {
  throw new TypeError('TOKEN_BROKER_EXPIRY_SKEW_SECONDS must be an integer from 0 to 300');
}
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
  const auditLogSink = new PostgresAuditLogSink(pool);
  const runStore = new PostgresRunStore(pool);
  const rawKeyProtectionProvider = selectTokenBrokerKmsProvider({
    config: kmsConfig,
    environment: process.env,
    auditLogSink,
    clock,
  });
  const keyProtectionProvider = new BoundedKeyProtectionProvider(
    rawKeyProtectionProvider,
    {
      maxConcurrentKmsOps: kmsConfig.maxConcurrentKmsOps,
      maxKmsQueueDepth: kmsConfig.maxKmsQueueDepth,
    },
  );
  await probeTokenBrokerKekHealth({
    pool,
    keyProvider: keyProtectionProvider,
    activeKekId: kmsConfig.activeKekId,
    allowedKekIds: kmsConfig.allowedKekIds,
    maxStartupKekProbes: kmsConfig.maxStartupKekProbes,
    pitrRetentionDays: kmsConfig.pitrRetentionDays,
    clock,
    auditLogSink,
  });
  const credentialStore = new PostgresCredentialStore(
    pool,
    credentialEnvelopePolicyFromStartupConfig(
      kmsConfig,
      rawKeyProtectionProvider.providerId,
    ),
    { auditLogSink, clock },
  );
  const runtime = createBrokerRuntime({
    runStore,
    credentialStore,
    keyProtectionProvider,
    providers,
    providerInstances,
    custodyMode: 'kms-envelope-custody',
    auditLogSink,
    clock,
    expirySkewSeconds,
  });
  const server = await startTokenBroker({
    config,
    host: '127.0.0.1',
    pool,
    runStore,
    credentialStore,
    keyProtectionProvider,
    runtime,
  });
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
