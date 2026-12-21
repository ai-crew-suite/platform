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
import { Pool } from 'pg';
import {
  ArtifactInspectionService,
  EnvironmentArtifactEncryptionKeyProvider,
  PostgresArtifactSink,
  PostgresRunSourceProvenanceStore,
  PostgresRunStore,
} from '@ai-crew-suite/storage-postgres';
import { startExecutionWorker } from './main.js';
import { HttpTokenBrokerClient } from '@ai-crew-suite/token-broker-client';
import { PromptContextClient } from './prompt-context-client.js';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

if (process.env['NODE_ENV'] !== 'development') {
  throw new Error('The local worker bootstrap requires NODE_ENV=development');
}
const temporalAddress = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(temporalAddress)) {
  throw new Error('The local worker requires a loopback TEMPORAL_ADDRESS');
}
const brokerPort = Number(process.env['TOKEN_BROKER_PORT'] ?? '7010');
if (!Number.isInteger(brokerPort) || brokerPort < 1 || brokerPort > 65535) {
  throw new Error('TOKEN_BROKER_PORT must be a valid TCP port');
}
const platformUrl = 'http://127.0.0.1:7007/api/ai-crew-suite/internal/v1';
const pool = new Pool({
  connectionString:
    process.env['AI_CREW_SUITE_POSTGRES_CONNECTION_STRING'] ??
    'postgresql://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench',
});
const artifactEncryption = new EnvironmentArtifactEncryptionKeyProvider();
const runStore = new PostgresRunStore(pool, artifactEncryption);
const artifactSink = new PostgresArtifactSink(pool, artifactEncryption);
const promptContext = new PromptContextClient({
  baseUrl: required('AI_CREW_SUITE_PROMPT_CONTEXT_URL'),
  serviceToken: required('AI_CREW_SUITE_BACKSTAGE_SERVICE_TOKEN'),
});
const tokenBrokerInternalServiceToken = required(
  'TOKEN_BROKER_INTERNAL_SERVICE_TOKEN',
);
const tokenBroker = new HttpTokenBrokerClient({
  baseUrl: `http://127.0.0.1:${brokerPort}`,
  internalServiceToken: tokenBrokerInternalServiceToken,
  allowInsecureHttpInDev: true,
});

await startExecutionWorker({
  temporal: { address: temporalAddress, tls: false, allowInsecurePlaintext: true },
  namespace: process.env['TEMPORAL_NAMESPACE'] ?? 'default',
  deploymentName: 'local-execution',
  buildId: 'walking-skeleton-v1',
  taskQueues: ['interpreter', 'act.capability', 'act.light'],
  healthPort: Number(process.env['EXECUTION_WORKER_HEALTH_PORT'] ?? '7080'),
  healthHost: '127.0.0.1',
  tenantRef: process.env['AI_CREW_SUITE_TENANT_ID'] ?? 'local',
  revisionRegisterUrl: `${platformUrl}/revisions/register`,
  internalServiceToken: required('AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN'),
  tokenBrokerVerificationUrl: `http://127.0.0.1:${brokerPort}/internal/v1/connections/verify-reauth`,
  tokenBrokerInternalServiceToken,
  authorizationEvaluateUrl: `${platformUrl}/authorize/evaluate`,
  telemetry: { enabled: false },
}, {
  tokenBroker,
  runStore,
  artifactInspection: new ArtifactInspectionService(
    artifactSink,
    async request => (
      await runStore.getRun(request.tenantRef, request.runId)
    ) !== undefined,
  ),
  promptContext,
  sourceProvenance: new PostgresRunSourceProvenanceStore(pool),
});
console.info('Local execution worker started; only the walking-skeleton fixture is registered');
