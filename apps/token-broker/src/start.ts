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
  PostgresOAuthConsentFlowStore,
  PostgresRunStore,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  BoundedKeyProtectionProvider,
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
  type BrokerRuntimeOptions,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2BrokerProvider } from '@ai-crew-suite/token-broker-providers';
import { probeTokenBrokerKekHealth } from './kms-startup-probe.js';
import {
  credentialEnvelopePolicyFromStartupConfig,
  parseTokenBrokerKmsStartupConfig,
} from './kms-startup-config.js';
import { selectTokenBrokerKmsProvider } from './kms-provider-selection.js';
import { startTokenBroker, validateTokenBrokerRuntimeConfig } from './main.js';
import { parseTokenBrokerDatabaseStartupConfig } from './database-startup-config.js';
import { verifyTokenBrokerDatabasePrivileges } from './database-privileges.js';
import {
  parseTokenBrokerProviderStartupConfig,
} from './provider-startup-config.js';
import {
  parseTokenBrokerHttpStartupConfig,
} from './http-startup-config.js';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const databaseUrl = required('TOKEN_BROKER_DATABASE_URL');
const internalServiceToken = required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
const breakGlassToken = required('TOKEN_BROKER_BREAK_GLASS_TOKEN');
const httpStartupConfig = parseTokenBrokerHttpStartupConfig(process.env);
const kmsConfig = parseTokenBrokerKmsStartupConfig();
const providerConfig = parseTokenBrokerProviderStartupConfig(process.env);
const databaseConfig = parseTokenBrokerDatabaseStartupConfig(process.env);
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
const config = validateTokenBrokerRuntimeConfig({
  port,
  internalServiceToken,
  breakGlassToken,
});
const pool = new pg.Pool({ connectionString: databaseUrl });

try {
  await verifyTokenBrokerDatabasePrivileges(pool);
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
    databaseConfig,
  );
  const oauthConsentFlowStore = new PostgresOAuthConsentFlowStore(
    pool,
    databaseConfig,
  );
  const runtimeOptions = {
    runStore,
    credentialStore,
    keyProtectionProvider,
    providers,
    providerInstances,
    custodyMode: 'kms-envelope-custody',
    auditLogSink,
    clock,
    expirySkewSeconds: httpStartupConfig.expirySkewSeconds,
  } satisfies BrokerRuntimeOptions;
  const server = await startTokenBroker({
    config,
    host: '127.0.0.1',
    pool,
    runStore,
    credentialStore,
    oauthConsentFlowStore,
    keyProtectionProvider,
    providers,
    providerInstances,
    auditLogSink,
    clock,
    runtimeOptions,
    routePolicy: {
      maxConcurrentExchanges: httpStartupConfig.maxConcurrentExchanges,
      uniformDenialFloorMs: httpStartupConfig.uniformDenialFloorMs,
      oauthClaimLeaseMs: httpStartupConfig.oauthClaimLeaseMs,
      auditHmac: {
        key: httpStartupConfig.auditHmacKey,
        keyVersion: httpStartupConfig.auditHmacKeyVersion,
      },
    },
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
