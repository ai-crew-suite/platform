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
import type {
  GroundingLoadedSource,
  GroundingSourceRequest,
} from '@ai-crew-suite/memory-adapter';
import {
  GroundingService,
  RedactionEngine,
} from '@ai-crew-suite/memory-adapter';
import {
  ArtifactInspectionService,
  EnvironmentArtifactEncryptionKeyProvider,
  PostgresArtifactSink,
  PostgresRunSourceProvenanceStore,
  PostgresRunStore,
} from '@ai-crew-suite/storage-postgres';
import { startExecutionWorker } from './main.js';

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
const platformUrl = 'http://127.0.0.1:7007/api/platform/internal/v1';
const pool = new Pool({
  connectionString:
    process.env['AI_CREW_SUITE_POSTGRES_CONNECTION_STRING'] ??
    'postgresql://workbench:postgres_secret_pass@127.0.0.1:15432/postgres_workbench',
});
const artifactEncryption = new EnvironmentArtifactEncryptionKeyProvider();
const runStore = new PostgresRunStore(pool, artifactEncryption);
const artifactSink = new PostgresArtifactSink(pool, artifactEncryption);
const redaction = new RedactionEngine();

async function loadGroundingSource(
  source: GroundingSourceRequest,
): Promise<GroundingLoadedSource> {
  const baseUrl = source.kind === 'catalog'
    ? process.env['AI_CREW_SUITE_CATALOG_BASE_URL']
    : process.env['AI_CREW_SUITE_TECHDOCS_BASE_URL'];
  const token = process.env['AI_CREW_SUITE_BACKSTAGE_SERVICE_TOKEN'];
  if (!baseUrl || !token) return { available: false };
  const entityRef = parseEntityRef(source.sourceId);
  if (entityRef === undefined) return { available: false };
  const path = source.kind === 'catalog'
    ? `/entities/by-name/${encodeURIComponent(entityRef.kind)}/${
        encodeURIComponent(entityRef.namespace)
      }/${encodeURIComponent(entityRef.name)}`
    : `/static/docs/${encodeURIComponent(entityRef.namespace)}/${
        encodeURIComponent(entityRef.kind)
      }/${encodeURIComponent(entityRef.name)}/index.html`;
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 403 || response.status === 404) {
    return { available: false };
  }
  if (!response.ok) {
    throw new Error(`Backstage ${source.kind} grounding dependency failed`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 512 * 1024) {
    throw new RangeError('Backstage grounding source is oversized');
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const projected = source.kind === 'catalog'
    ? text
    : text
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
  return {
    available: true,
    text: String(redaction.redact(projected).value),
    attachmentsLoaded: source.kind === 'techdocs' ? 1 : 0,
  };
}

function parseEntityRef(
  reference: string,
): {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
} | undefined {
  const separator = reference.indexOf(':');
  if (separator < 1) return undefined;
  const kind = reference.slice(0, separator);
  const remainder = reference.slice(separator + 1);
  const slash = remainder.lastIndexOf('/');
  const namespace = slash < 0 ? 'default' : remainder.slice(0, slash);
  const name = slash < 0 ? remainder : remainder.slice(slash + 1);
  return kind && namespace && name ? { kind, namespace, name } : undefined;
}

const grounding = new GroundingService(
  async (_tenantId, _runId, source) => loadGroundingSource(source),
);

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
  tokenBrokerInternalServiceToken: required('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN'),
  authorizationEvaluateUrl: `${platformUrl}/authorize/evaluate`,
  telemetry: { enabled: false },
}, {
  runStore,
  artifactInspection: new ArtifactInspectionService(
    artifactSink,
    async request => (
      await runStore.getRun(request.tenantRef, request.runId)
    ) !== undefined,
  ),
  grounding,
  sourceProvenance: new PostgresRunSourceProvenanceStore(pool),
});
console.info('Local execution worker started; only the walking-skeleton fixture is registered');
