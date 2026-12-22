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
import {
  HttpTokenBrokerClient,
  validateExternalBrokerBundle,
} from '@ai-crew-suite/token-broker-client';
import type {
  ExternalBrokerBundleV1,
  ExternalBrokerStartupDiagnosticV1,
} from '@ai-crew-suite/token-broker-client';
import { startExecutionWorker } from './main.js';
import { PromptContextClient } from './prompt-context-client.js';

const OIDC_ADAPTER = Object.freeze({
  packageName: '@ai-crew-suite/token-broker-external-oidc',
  factoryExport: 'createOidcExternalBrokerBundle',
});
const VAULT_ADAPTER = Object.freeze({
  packageName: '@ai-crew-suite/token-broker-external-vault',
  factoryExport: 'createVaultExternalBrokerBundle',
});
const AWS_ADAPTER = Object.freeze({
  packageName: '@ai-crew-suite/token-broker-external-aws',
  factoryExport: 'createAwsExternalBrokerBundle',
});
const GCP_ADAPTER = Object.freeze({
  packageName: '@ai-crew-suite/token-broker-external-gcp',
  factoryExport: 'createGcpExternalBrokerBundle',
});
const AZURE_ADAPTER = Object.freeze({
  packageName: '@ai-crew-suite/token-broker-external-azure',
  factoryExport: 'createAzureExternalBrokerBundle',
});
const EXTERNAL_ADAPTERS: Readonly<Record<string, {
  readonly packageName: string;
  readonly factoryExport: string;
}>> = Object.freeze({
  'oidc-rfc8693': OIDC_ADAPTER,
  oidc: OIDC_ADAPTER,
  keycloak: OIDC_ADAPTER,
  'microsoft-entra-id': OIDC_ADAPTER,
  okta: OIDC_ADAPTER,
  'ping-identity': OIDC_ADAPTER,
  authentik: OIDC_ADAPTER,
  'vault-kv': VAULT_ADAPTER,
  vault: VAULT_ADAPTER,
  openbao: VAULT_ADAPTER,
  aws: AWS_ADAPTER,
  'aws-secrets-manager': AWS_ADAPTER,
  gcp: GCP_ADAPTER,
  'gcp-secret-manager': GCP_ADAPTER,
  azure: AZURE_ADAPTER,
  'azure-key-vault-secrets': AZURE_ADAPTER,
  'azure-keyvault-secrets': AZURE_ADAPTER,
});

/** Injection seam for testing and operator-supplied adapter composition. */
export interface ExternalAdapterLoadOptions {
  /** Bare package name or resolvable module URL overriding official selection. */
  readonly moduleName?: string;
  /** Named public-root factory export. */
  readonly factoryExport?: string;
  /** Test or deployment loader that resolves the selected module. */
  readonly loadModule?: (specifier: string) => Promise<unknown>;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function externalAdapter(
  value: string,
  moduleOverride: string | undefined,
  factoryOverride: string | undefined,
): {
  readonly packageName: string;
  readonly factoryExport: string;
} {
  const adapter = EXTERNAL_ADAPTERS[value];
  if (adapter !== undefined) return adapter;
  if (moduleOverride !== undefined && factoryOverride !== undefined) {
    return {
      packageName: moduleOverride,
      factoryExport: factoryOverride,
    };
  }
  throw new Error(`EXTERNAL_ADAPTER_PROVIDER_UNSUPPORTED:${value}`);
}

function adapterConfig(): Readonly<Record<string, unknown>> {
  const raw = process.env[
    'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_CONFIG'
  ];
  if (raw === undefined || raw.trim() === '') return Object.freeze({});
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('EXTERNAL_ADAPTER_CONFIG_INVALID');
  }
  if (!isRecord(parsed)) {
    throw new Error('EXTERNAL_ADAPTER_CONFIG_INVALID');
  }
  return Object.freeze(parsed);
}

function isBundle(value: unknown): value is ExternalBrokerBundleV1 {
  return isRecord(value) &&
    value['protocolVersion'] === 1 &&
    isRecord(value['acquire']);
}

function bundleFromFactoryResult(value: unknown): ExternalBrokerBundleV1 {
  if (isBundle(value)) return value;
  if (isRecord(value) && isBundle(value['bundle'])) return value['bundle'];
  throw new Error('EXTERNAL_ADAPTER_FACTORY_INVALID');
}

function classifiedExternalError(error: unknown): Error {
  if (isRecord(error)) {
    const code = error['code'];
    const installGuidance = error['installGuidance'];
    if (
      typeof code === 'string' &&
      code === 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING' &&
      typeof installGuidance === 'string'
    ) {
      return new Error(`${code}: ${installGuidance}`, { cause: error });
    }
  }
  if (error instanceof Error && (
    error.message.includes('EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING') ||
    error.message.includes('ERR_MODULE_NOT_FOUND')
  )) {
    return new Error(`EXTERNAL_ADAPTER_LOAD_FAILED:${error.message}`, {
      cause: error,
    });
  }
  if (error instanceof Error) return error;
  return new Error('EXTERNAL_ADAPTER_LOAD_FAILED');
}

/**
 * Loads and validates one configured external adapter without local fallback.
 */
export async function loadExternalBrokerBundle(
  providerName: string,
  options: ExternalAdapterLoadOptions = {},
): Promise<{
  readonly bundle: ExternalBrokerBundleV1;
  readonly diagnostic: ExternalBrokerStartupDiagnosticV1;
}> {
  const official = externalAdapter(
    providerName,
    options.moduleName,
    options.factoryExport,
  );
  const moduleName = options.moduleName ?? official.packageName;
  const factoryExport = options.factoryExport ?? official.factoryExport;
  const loadModule = options.loadModule ?? (specifier => import(specifier));
  let moduleValue: unknown;
  let result: unknown;
  try {
    moduleValue = await loadModule(moduleName);
    const factory = isRecord(moduleValue)
      ? Reflect.get(moduleValue, factoryExport)
      : undefined;
    if (typeof factory !== 'function') {
      throw new Error(
        `EXTERNAL_ADAPTER_FACTORY_UNAVAILABLE:${factoryExport}`,
      );
    }
    result = await Reflect.apply(factory, undefined, [adapterConfig()]);
  } catch (error) {
    throw classifiedExternalError(error);
  }
  const bundle = bundleFromFactoryResult(result);
  const validation = validateExternalBrokerBundle(bundle, providerName);
  if (validation.status !== 'valid') {
    throw new Error(validation.code);
  }
  return { bundle, diagnostic: validation.diagnostic };
}

function localTokenBrokerComposition(): {
  readonly tokenBroker: HttpTokenBrokerClient;
  readonly tokenBrokerVerificationUrl: string;
  readonly tokenBrokerInternalServiceToken: string;
} {
  const brokerPort = Number(process.env['TOKEN_BROKER_PORT'] ?? '7010');
  if (!Number.isInteger(brokerPort) || brokerPort < 1 || brokerPort > 65535) {
    throw new Error('TOKEN_BROKER_PORT must be a valid TCP port');
  }
  const tokenBrokerInternalServiceToken = required(
    'TOKEN_BROKER_INTERNAL_SERVICE_TOKEN',
  );
  return {
    tokenBroker: new HttpTokenBrokerClient({
      baseUrl: `http://127.0.0.1:${brokerPort}`,
      internalServiceToken: tokenBrokerInternalServiceToken,
      allowInsecureHttpInDev: true,
    }),
    tokenBrokerVerificationUrl:
      `http://127.0.0.1:${brokerPort}/internal/v1/connections/verify-reauth`,
    tokenBrokerInternalServiceToken,
  };
}

if (process.env['NODE_ENV'] !== 'development') {
  throw new Error('The local worker bootstrap requires NODE_ENV=development');
}
const temporalAddress = process.env['TEMPORAL_ADDRESS'] ?? '127.0.0.1:7233';
if (!/^(?:127\.0\.0\.1|localhost):[0-9]+$/.test(temporalAddress)) {
  throw new Error('The local worker requires a loopback TEMPORAL_ADDRESS');
}
const mode = process.env['AI_CREW_SUITE_TOKEN_BROKER_MODE'] ??
  'kms-envelope-custody';
const external =
  mode === 'external-broker'
    ? await loadExternalBrokerBundle(
        required('AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_PROVIDER'),
        {
          moduleName:
            process.env['AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_MODULE'],
          factoryExport:
            process.env['AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_FACTORY'],
        },
      )
    : undefined;
if (mode !== 'kms-envelope-custody' && external === undefined) {
  throw new Error(`AI_CREW_SUITE_TOKEN_BROKER_MODE unsupported:${mode}`);
}
const local = external === undefined ? localTokenBrokerComposition() : undefined;
if (external !== undefined) {
  console.info(JSON.stringify(external.diagnostic));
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
  ...(local === undefined
    ? {}
    : {
        tokenBrokerVerificationUrl: local.tokenBrokerVerificationUrl,
        tokenBrokerInternalServiceToken:
          local.tokenBrokerInternalServiceToken,
      }),
  authorizationEvaluateUrl: `${platformUrl}/authorize/evaluate`,
  telemetry: { enabled: false },
}, {
  tokenBroker: external?.bundle ?? local?.tokenBroker,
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
console.info(
  `${mode} execution worker started; only the walking-skeleton fixture is registered`,
);
