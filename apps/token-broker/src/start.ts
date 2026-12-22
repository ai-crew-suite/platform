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
  PostgresBreakGlassApprovalStore,
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  BoundedKeyProtectionProvider,
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
  type BrokerRuntimeOptions,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2BrokerProvider } from '@ai-crew-suite/token-broker-providers';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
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
  resolveTokenBrokerHost,
} from './http-startup-config.js';
import {
  authenticateTokenBrokerOperator,
  createBreakGlassApprovalVerifier,
  verifyBreakGlassApprovalJws,
  type TokenBrokerVerifiedOperator,
} from './admin-auth.js';
import {
  appendBreakGlassAudit,
  type BreakGlassAuditDegradationSink,
} from './break-glass-audit.js';
import {
  sweepIdleCredentials,
} from './credential-idle-sweep.js';
import {
  createPendingRevocationWorker,
} from './pending-revocation-worker.js';
import {
  loadServiceCredentialSeedManifest,
  runServiceCredentialSeed,
} from './service-credential-seed.js';
import { SingleFlightGuard } from './single-flight.js';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const databaseUrl = required('TOKEN_BROKER_DATABASE_URL');
const internalServiceToken = required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN');
const breakGlassToken = process.env['TOKEN_BROKER_BREAK_GLASS_TOKEN']?.trim();
const environment = process.env['NODE_ENV'];
const regulatedValue = process.env['TOKEN_BROKER_REGULATED_MODE'];
if (
  regulatedValue !== undefined &&
  regulatedValue !== 'true' &&
  regulatedValue !== 'false'
) {
  throw new TypeError('TOKEN_BROKER_REGULATED_MODE must be true or false');
}
const regulatedMode = regulatedValue === 'true';
const httpStartupConfig = parseTokenBrokerHttpStartupConfig(process.env);
const host = resolveTokenBrokerHost(process.env);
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
  ...(breakGlassToken === undefined ? {} : { breakGlassToken }),
  environment,
  regulatedMode,
});
const seedManifestPath = process.env['TOKEN_BROKER_SERVICE_CREDENTIAL_SEED_FILE'];
const seedManifest = seedManifestPath === undefined
  ? undefined
  : await loadServiceCredentialSeedManifest(seedManifestPath, process.env);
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
  const approvalStore = new PostgresBreakGlassApprovalStore(
    pool,
    databaseConfig,
  );
  const singleFlight = new SingleFlightGuard();
  const auditHmac = Object.freeze({
    key: httpStartupConfig.auditHmacKey,
    keyVersion: httpStartupConfig.auditHmacKeyVersion,
  });
  const approvalVerifier = createBreakGlassApprovalVerifier({
    auditHmac,
    approvalStore,
    signatureVerifier: {
      verify: verifyBreakGlassApprovalJws,
    },
    maximumArtifactAgeMs: 300_000,
  });
  const internalOperator: TokenBrokerVerifiedOperator = Object.freeze({
    operatorId: 'service:token-broker:lifecycle',
    authMethod: 'mtls',
    proofRef: 'broker-internal-startup',
  });
  const degradationSink: BreakGlassAuditDegradationSink = Object.freeze({
    record: async (
      input: Parameters<BreakGlassAuditDegradationSink['record']>[0],
    ) => {
      console.error(
        `Token Broker audit degraded: ${input.eventType} ${input.operation}`,
      );
    },
  });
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
  if (seedManifest !== undefined) {
    const seedTenant = seedManifest.entries[0]?.tenantRef ??
      createTenantRef('token-broker:seed');
    await appendBreakGlassAudit({
      auditLogSink,
      degradationSink,
      auditHmac,
      clock,
    }, {
      tenantRef: seedTenant,
      operation: 'credentials.seed',
      operator: internalOperator,
      approverOperatorId: 'service:token-broker:startup-approval',
    }, { name: 'pre_mutation' });
    const seeded = await runServiceCredentialSeed(seedManifest, {
      store: credentialStore,
      keyProtectionProvider,
      providers,
      providerInstances,
    }, new AbortController().signal);
    await appendBreakGlassAudit({
      auditLogSink,
      degradationSink,
      auditHmac,
      clock,
    }, {
      tenantRef: seedTenant,
      operation: 'credentials.seed',
      operator: internalOperator,
      approverOperatorId: 'service:token-broker:startup-approval',
      ...(seeded.at(-1)?.generation === undefined
        ? {}
        : { details: { generation: seeded.at(-1)?.generation ?? 0 } }),
    }, { name: 'terminal', outcome: 'completed' });
  }
  const pendingWorker = createPendingRevocationWorker({
    batchSize: httpStartupConfig.pendingRevocationBatchSize,
    baseBackoffMs: httpStartupConfig.pendingRevocationBaseBackoffMs,
    maxBackoffMs: httpStartupConfig.pendingRevocationMaxBackoffMs,
    maxAttempts: httpStartupConfig.pendingRevocationMaxAttempts,
    maxAgeMs: httpStartupConfig.pendingRevocationMaxAgeDays *
      86_400_000,
    random: Math.random,
  }, {
    store: credentialStore,
    keyProtectionProvider,
    providers,
    providerInstances,
    auditLogSink,
    auditHmac,
    clock,
  });
  const server = await startTokenBroker({
    config,
    host,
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
    readiness: {
      databaseRolePreflightComplete: true,
      kmsStartupProbeComplete: true,
    },
    routePolicy: {
      maxConcurrentExchanges: httpStartupConfig.maxConcurrentExchanges,
      uniformDenialFloorMs: httpStartupConfig.uniformDenialFloorMs,
      oauthClaimLeaseMs: httpStartupConfig.oauthClaimLeaseMs,
      auditHmac: {
        key: auditHmac.key,
        keyVersion: auditHmac.keyVersion,
      },
    },
    adminOptions: {
      policy: {
        maximumConcurrentOperations:
          httpStartupConfig.maxConcurrentAdminOps,
        rateLimitMaximum: httpStartupConfig.adminRateLimitMax,
        rateLimitWindowMs: httpStartupConfig.adminRateLimitWindowMs,
        rewrapBatchSize: httpStartupConfig.rewrapBatchSize,
        offboardMaximumConnections:
          httpStartupConfig.offboardMaxConnections,
        sweepBatchSize: httpStartupConfig.sweepBatchSize,
        idleSweepMaximumAgeDays: httpStartupConfig.idleSweepMaxAgeDays,
        pitrRetentionDays: kmsConfig.pitrRetentionDays,
        ticketRefPattern: httpStartupConfig.ticketRefPattern,
      },
      authenticateOperator: authenticateTokenBrokerOperator,
      approvalVerifier,
      approvalStore,
      credentialStore,
      oauthConsentFlowStore,
      keyProtectionProvider,
      providers,
      providerInstances,
      auditLogSink,
      auditHmac,
      clock,
      singleFlight,
      degradationSink,
    },
  });
  let stopping = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let activeIdleRun: Promise<void> | undefined;
  let activePendingRun: Promise<void> | undefined;
  const scheduledAbort = new AbortController();
  const scheduledTenant = createTenantRef('token-broker:scheduled-sweep');
  const jittered = (intervalMs: number): number =>
    Math.max(1, Math.round(intervalMs * (0.9 + Math.random() * 0.2)));
  const scheduleIdle = () => {
    if (stopping) return;
    idleTimer = setTimeout(() => {
      activeIdleRun = (async () => {
        await appendBreakGlassAudit({
          auditLogSink,
          degradationSink,
          auditHmac,
          clock,
        }, {
          tenantRef: scheduledTenant,
          operation: 'credentials.sweep-idle',
          operator: internalOperator,
          approverOperatorId: 'service:token-broker:startup-approval',
        }, { name: 'pre_mutation' });
        const result = await sweepIdleCredentials({}, {
          store: credentialStore,
          consentStore: oauthConsentFlowStore,
          keyProtectionProvider,
          providers,
          providerInstances,
          auditHmac,
          clock,
          singleFlight,
          configuredBatchSize: httpStartupConfig.sweepBatchSize,
          maximumIdleAgeDays: httpStartupConfig.idleSweepMaxAgeDays,
        }, scheduledAbort.signal);
        await appendBreakGlassAudit({
          auditLogSink,
          degradationSink,
          auditHmac,
          clock,
        }, {
          tenantRef: scheduledTenant,
          operation: 'credentials.sweep-idle',
          operator: internalOperator,
          approverOperatorId: 'service:token-broker:startup-approval',
          details: result,
        }, {
          name: 'terminal',
          outcome: result.hasMore ? 'incomplete' : 'completed',
        });
      })().catch(() => {
        console.error('Token Broker idle sweep failed');
      }).finally(() => {
        activeIdleRun = undefined;
        scheduleIdle();
      });
    }, jittered(httpStartupConfig.idleSweepIntervalMs));
    idleTimer.unref();
  };
  const schedulePending = () => {
    if (stopping) return;
    pendingTimer = setTimeout(() => {
      activePendingRun = pendingWorker.runOnce(scheduledAbort.signal)
        .then(() => undefined)
        .catch(() => {
          console.error('Token Broker pending revocation worker failed');
        })
        .finally(() => {
          activePendingRun = undefined;
          schedulePending();
        });
    }, jittered(httpStartupConfig.pendingRevocationPollIntervalMs));
    pendingTimer.unref();
  };
  scheduleIdle();
  schedulePending();
  console.info(`Token Broker listening on ${host}:${port}`);
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    if (pendingTimer !== undefined) clearTimeout(pendingTimer);
    scheduledAbort.abort();
    await Promise.race([
      Promise.allSettled([activeIdleRun, activePendingRun]),
      new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 10_000);
        timeout.unref();
      }),
    ]);
    await new Promise<void>(resolve => {
      server.close(error => {
        if (error) {
          console.error('Token Broker shutdown failed', error);
          process.exitCode = 1;
        }
        resolve();
      });
    });
    try {
      await pool.end();
    } catch (error) {
      console.error('Token Broker database shutdown failed', error);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
} catch (error) {
  await pool.end();
  throw error;
}
