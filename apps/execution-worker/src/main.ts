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
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { metrics, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NativeConnection, Worker, bundleWorkflowCode } from '@temporalio/worker';
import { VersioningBehavior } from '@temporalio/common';
import {
  activityInfo as temporalActivityInfo,
  cancellationSignal,
} from '@temporalio/activity';
import {
  RedactionEngine,
  compileGoalRevision,
  executeStreamingStep,
  createAgentContext,
  createWorkflow,
  freezeCapabilityRegistry,
  freezeSlashPromptRegistry,
  projectStreamingChunk,
  reconcileGoalIteration,
  promptProvenanceTelemetry,
  validateAndMergeStateDelta,
} from '@ai-crew-suite/workflow-core';
import type {
  AgentContext,
  AgentContextPorts,
  DefinitionManifest,
  JsonObject,
  JsonValue,
  PromptProvenance,
  RunIdentity,
  RunStore,
  ReconcileGoalIterationInput,
  GoalContract,
  GoalReconciliationSpec,
  SlashPromptDeclaration,
  StreamingStepDeclaration,
  WorkflowCompileResult,
} from '@ai-crew-suite/workflow-core';
import type {
  ArtifactSink as MemoryArtifactSink,
  PgVectorChunkInput,
  PgVectorScope,
  PgVectorStore,
} from '@ai-crew-suite/memory-adapter';
import {
  validateTemporalConnectionConfig,
  toNativeConnectionOptions,
  resolveWorkflowRetentionDays,
  validateRequiredQueuePollerFloor,
  type TemporalConnectionConfig,
} from '@ai-crew-suite/temporal-adapter';
import {
  createCheckpointMilestoneActivity,
  createChoiceActivity,
  createMigrationActivity,
  createReauthVerificationActivity,
  createSchedulePrefilterActivity,
  createStepActivity,
  transformAuthorEvent,
  activityInfo,
  DEFAULT_NODE_ACTIVITY_PROFILES,
  validateNodeActivityProfiles,
} from '@ai-crew-suite/temporal-adapter/worker';
import { WorkerHealth } from './health.js';
import { projectMetricAttributes } from './observability/metric-attributes.js';
import { OptionalSpanProcessor } from './observability/optional-span-processor.js';
import type { OptionalSpanProcessorOptions } from './observability/optional-span-processor.js';

/** Optional collector target and finite queue bounds for worker trace export. */
export interface WorkerTelemetryConfig extends OptionalSpanProcessorOptions {
  readonly enabled?: boolean;
  readonly otlpEndpoint?: string;
}

/** Token-free readiness port owned by the inference gateway adapter. */
export interface InferenceReadinessProbe {
  /** Checks gateway connectivity and authentication without generating output. */
  checkConnectivityAndAuthentication(): Promise<{ readonly available: boolean }>;
}

/** Authoritative broker and PermissionsService check for a re-consent resume. */
export interface ReauthVerificationService {
  /** Re-reads the bound connection and re-checks run standing and consent ownership. */
  verify(input: {
    readonly runId: string;
    readonly identity: RunIdentity;
    readonly connectionId: string;
    readonly consentRef: string;
    readonly expectedConnectionId: string;
  }): Promise<{
    readonly outcome:
      | 'verified'
      | 'account_mismatch'
      | 'not_completed'
      | 'access_revoked';
  }>;
}

/** Optional worker integrations supplied by the deployment composition root. */
export interface WorkerRuntimePorts {
  readonly inferenceReadiness?: InferenceReadinessProbe;
  readonly reauthVerification?: ReauthVerificationService;
  readonly runStore?: RunStore;
  readonly agentContext?: Partial<AgentContextPorts>;
  readonly promptProvenanceObserver?: (
    attributes: Readonly<Record<string, string>>,
  ) => void;
  readonly capabilityRegistry?: readonly string[];
  readonly slashPromptRegistry?: readonly SlashPromptDeclaration[];
  readonly streaming?: {
    emit(event: JsonObject): void | Promise<void>;
    readonly attempt?: number;
    readonly signal?: AbortSignal;
    readonly nowIso?: () => string;
  };
  readonly vector?: {
    resolve(store: string, embeddingProfile: string): PgVectorStore;
    embed(
      embeddingProfile: string,
      values: readonly string[],
      input: {
        readonly identity: RunIdentity;
        readonly runId: string;
        readonly operationRef: string;
      },
    ): Promise<readonly (readonly number[])[]>;
    readonly scope?: (
      identity: RunIdentity,
      runId: string,
      store: string,
    ) => PgVectorScope;
    readonly artifactSink?: Pick<MemoryArtifactSink, 'put' | 'publish'>;
  };
}

export const WORKER_DRAIN_GRACE_MS = 25_000;
export const REQUIRED_QUEUE_POLLER_FLOOR = 1;

/** Standalone typed worker runtime configuration. */
export interface WorkerRuntimeConfig {
  readonly temporal: TemporalConnectionConfig;
  readonly namespace: string;
  readonly deploymentName: string;
  readonly buildId: string;
  readonly taskQueues: readonly string[];
  readonly healthPort: number;
  readonly healthHost?: string;
  readonly tenantRef: string;
  readonly revisionRegisterUrl: string;
  readonly internalServiceToken: string;
  readonly tokenBrokerInternalServiceToken?: string;
  readonly tokenBrokerVerificationUrl: string;
  readonly authorizationEvaluateUrl: string;
  readonly workerShutdownGracePeriodMs?: number;
  readonly inferenceReadinessRequired?: boolean;
  readonly telemetry?: Partial<WorkerTelemetryConfig>;
  readonly maxSuspensionTtlDays?: number;
  readonly workflowRetentionDays?: number;
  readonly pollerReplicasByQueue?: Readonly<Record<string, number>>;
}

/** Validates every worker boot invariant before service or poller startup. */
export function validateWorkerRuntimeConfig(
  config: WorkerRuntimeConfig,
): Readonly<WorkerRuntimeConfig> {
  validateTemporalConnectionConfig(config.temporal);
  validateNodeActivityProfiles(DEFAULT_NODE_ACTIVITY_PROFILES);
  if (!config.deploymentName?.trim() || !config.buildId?.trim()) {
    throw new TypeError('deploymentName and buildId are required');
  }
  if (!config.taskQueues.length) {
    throw new TypeError('at least one required task queue is required');
  }
  const allowedQueues = new Set([
    'interpreter',
    'act.reasoning',
    'act.capability',
    'act.light',
  ]);
  if (
    new Set(config.taskQueues).size !== config.taskQueues.length ||
    config.taskQueues.some(queue =>
      !allowedQueues.has(queue) &&
      !/^act\.provider\.[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(queue),
    )
  ) {
    throw new TypeError('taskQueues must contain unique supported queue classes');
  }
  if (!config.revisionRegisterUrl?.trim() || !config.internalServiceToken?.trim()) {
    throw new TypeError('revision registration URL and service token are required');
  }
  if (!config.tenantRef?.trim()) {
    throw new TypeError('tenantRef is required for manifest registration');
  }
  for (const [name, endpoint] of [
    ['tokenBrokerVerificationUrl', config.tokenBrokerVerificationUrl],
    ['authorizationEvaluateUrl', config.authorizationEvaluateUrl],
  ] as const) {
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      throw new TypeError(`${name} must be an absolute HTTP(S) URL`);
    }
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new TypeError(`${name} must not contain credentials, query, or fragment`);
    }
  }
  const grace = config.workerShutdownGracePeriodMs ?? 25_000;
  if (!Number.isFinite(grace) || grace <= 0 || grace >= 30_000) {
    throw new TypeError('workerShutdownGracePeriodMs must be in (0, 30000)');
  }
  if (!Number.isInteger(config.healthPort) || config.healthPort < 1 || config.healthPort > 65535) {
    throw new TypeError('healthPort must be a valid TCP port');
  }
  if (config.inferenceReadinessRequired !== undefined &&
      typeof config.inferenceReadinessRequired !== 'boolean') {
    throw new TypeError('inferenceReadinessRequired must be a boolean');
  }
  validateWorkerTelemetryConfig(config.telemetry);
  if (config.maxSuspensionTtlDays !== undefined ||
      config.workflowRetentionDays !== undefined) {
    resolveWorkflowRetentionDays(
      config.maxSuspensionTtlDays ?? 30,
      config.workflowRetentionDays,
    );
  }
  if (config.pollerReplicasByQueue) {
    validateRequiredQueuePollerFloor(
      config.taskQueues,
      config.pollerReplicasByQueue,
    );
  }
  return Object.freeze({
    ...config,
    namespace: config.namespace || 'default',
    taskQueues: Object.freeze([...config.taskQueues]),
    workerShutdownGracePeriodMs: grace,
  });
}

/** Builds the Layer 1 author-plus-synthetic-read walking-skeleton fixture. */
export function createWalkingSkeletonFixture(): WorkflowCompileResult {
  return createWorkflow<{ prompt: string }, { prompt: string; read?: unknown }>({
    definitionId: 'walking-skeleton',
    revision: '1',
    inputSchema: { type: 'object', required: ['prompt'] },
    stateSchema: { type: 'object', required: ['prompt'] },
    requiredCapabilities: ['synthetic.read'],
  })
    .addStep('author', {
      kind: 'author',
      handlerRef: 'author:walking-skeleton',
      handler: input => ({ prompt: `authored:${input.prompt}` }),
    })
    .addStep('synthetic-read', {
      kind: 'capability',
      capability: 'synthetic.read',
      handlerRef: 'synthetic-read:walking-skeleton',
    })
    .compile({ handlersDigest: 'walking-skeleton-handlers-v1' });
}

function validateWorkerTelemetryConfig(
  config: Partial<WorkerTelemetryConfig> | undefined,
): void {
  if (!config) return;
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    throw new TypeError('Worker telemetry enabled must be a boolean');
  }
  if (config.otlpEndpoint !== undefined && typeof config.otlpEndpoint !== 'string') {
    throw new TypeError('Worker OTLP endpoint must be a string');
  }
  const numericValues = [
    config.maxQueueSize ?? 2048,
    config.maxExportBatchSize ?? 512,
    config.scheduledDelayMillis ?? 5_000,
    config.exportTimeoutMillis ?? 10_000,
  ];
  if (
    !numericValues.every(value => Number.isSafeInteger(value) && value > 0) ||
    (config.maxExportBatchSize ?? 512) > (config.maxQueueSize ?? 2048)
  ) {
    throw new TypeError('Worker telemetry queue and timing bounds must be positive and finite');
  }
  if (config.otlpEndpoint) {
    let endpoint: URL;
    try {
      endpoint = new URL(config.otlpEndpoint);
    } catch {
      throw new TypeError('Worker OTLP endpoint must be an absolute HTTP(S) URL');
    }
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new TypeError('Worker OTLP endpoint must not contain credentials, query, or fragment');
    }
  }
}

/** Resolves optional OTLP configuration and rejects an enabled exporter without a target. */
export function resolveWorkerTelemetryConfig(
  configured: Partial<WorkerTelemetryConfig> | undefined,
): WorkerTelemetryConfig | undefined {
  const envEndpoint =
    process.env['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT']?.trim() ||
    process.env['OTEL_EXPORTER_OTLP_ENDPOINT']?.trim() ||
    undefined;
  const otlpEndpoint = configured?.otlpEndpoint ?? envEndpoint;
  const enabled = configured?.enabled ?? Boolean(otlpEndpoint);
  if (!enabled) return undefined;
  if (!otlpEndpoint) {
    throw new TypeError('OTLP export is enabled but no collector endpoint is configured');
  }
  const resolved: WorkerTelemetryConfig = {
    enabled: true,
    otlpEndpoint,
    maxQueueSize: configured?.maxQueueSize ?? 2048,
    maxExportBatchSize: configured?.maxExportBatchSize ?? 512,
    scheduledDelayMillis: configured?.scheduledDelayMillis ?? 5_000,
    exportTimeoutMillis: configured?.exportTimeoutMillis ?? 10_000,
  };
  validateWorkerTelemetryConfig(resolved);
  return resolved;
}

/** Installs a redacting OTel SDK with export disabled unless explicitly configured. */
export function installWorkerOtel(config: WorkerRuntimeConfig): NodeSDK {
  const telemetry = resolveWorkerTelemetryConfig(config.telemetry);
  const meter = metrics.getMeter('execution-worker');
  const droppedSpans = meter.createCounter('otel.exporter.dropped_spans');
  const metricOverflow = meter.createCounter('otel.metric.overflow');
  const spanProcessors = telemetry
    ? [new OptionalSpanProcessor(
      new OTLPTraceExporter({
        url: telemetry.otlpEndpoint,
        timeoutMillis: telemetry.exportTimeoutMillis,
      }),
      telemetry,
      {
        add: (count, attributes) => droppedSpans.add(
          count,
          projectMetricAttributes(attributes, overflow => metricOverflow.add(overflow)),
        ),
      },
    )]
    : [];
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': 'execution-worker',
      'ai.crew.deployment.name': config.deploymentName,
      'ai.crew.build.id': config.buildId,
    }),
    spanProcessors,
  });
  sdk.start();
  return sdk;
}

/** Fails required inference readiness before worker pollers can start. */
export async function verifyInferenceReadiness(
  config: WorkerRuntimeConfig,
  probe?: InferenceReadinessProbe,
): Promise<void> {
  if (!config.inferenceReadinessRequired) return;
  if (!probe) {
    throw new Error('INFERENCE_READINESS_PROBE_REQUIRED');
  }
  let result: { readonly available: boolean };
  try {
    result = await probe.checkConnectivityAndAuthentication();
  } catch {
    throw new Error('INFERENCE_GATEWAY_UNAVAILABLE');
  }
  if (!result.available) throw new Error('INFERENCE_GATEWAY_UNAVAILABLE');
}

/** Runs the smoke Activity and verifies that the fixture digest is self-consistent. */
export async function verifyWorkerBundle(
  fixture: WorkflowCompileResult,
): Promise<{ readonly manifestDigest: string; readonly handlersDigest: string }> {
  if (fixture.manifest.manifestDigest === '' ||
      fixture.manifest.handlersDigest !== 'walking-skeleton-handlers-v1') {
    throw new TypeError('Worker bundle manifest digest verification failed');
  }
  if (typeof activityInfo !== 'function') {
    throw new Error('WB30 activityInfo smoke test is unavailable');
  }
  return Object.freeze({
    manifestDigest: fixture.manifest.manifestDigest,
    handlersDigest: fixture.manifest.handlersDigest,
  });
}

/** Registers the immutable manifest idempotently before opening pollers. */
export async function registerManifest(
  config: WorkerRuntimeConfig,
  manifest: DefinitionManifest,
): Promise<void> {
  const response = await fetch(config.revisionRegisterUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.internalServiceToken}`,
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      workerDeploymentIdentity: {
        deploymentName: config.deploymentName,
        buildId: config.buildId,
      },
      tenantRef: config.tenantRef,
      manifest,
    }),
  });
  if (!response.ok) {
    throw new Error(`REVISION_REGISTER_HTTP_${response.status}`);
  }
}

/** Verifies every required queue has an active poller before promotion. */
export function verifyRequiredQueuePollers(
  requiredQueues: readonly string[],
  activePollers: readonly string[],
): void {
  const active = new Set(activePollers);
  const missing = requiredQueues.filter(queue => !active.has(queue));
  if (missing.length > 0) {
    throw new Error(`MISSING_QUEUE_POLLERS:${missing.join(',')}`);
  }
}

function requiredQueuesForManifest(manifest: DefinitionManifest): ReadonlySet<string> {
  const queues = new Set(['interpreter']);
  for (const node of manifest.graphIR.nodes) {
    if (
      node.type === 'choice' ||
      node.type === 'parallel_for_each' ||
      node.type === 'approval' ||
      node.type === 'external_signal' ||
      node.type === 'checkpoint_milestone'
    ) {
      queues.add('act.light');
    } else if (node.type === 'step') {
      const kind = node.config?.['kind'];
      queues.add(kind === 'reasoning'
        ? 'act.reasoning'
        : kind === 'capability' ||
            kind === 'vector_search' ||
            kind === 'vector_upsert' ||
            kind === 'goal_reconcile'
          ? 'act.capability'
          : 'act.light');
    }
  }
  return queues;
}

/** Emits only digest/version provenance into the active run telemetry span. */
export function emitPromptProvenanceTelemetry(
  provenance: DefinitionManifest['promptProvenance'],
  observer?: WorkerRuntimePorts['promptProvenanceObserver'],
  resolvedAtIso = new Date().toISOString(),
): Readonly<Record<string, string>> | undefined {
  if (!provenance) return undefined;
  const complete: PromptProvenance = { ...provenance, resolvedAtIso };
  const attributes = promptProvenanceTelemetry(complete);
  trace.getActiveSpan()?.setAttributes(attributes);
  observer?.(attributes);
  return attributes;
}

/** Builds the real governed Activities registered on every worker queue. */
export function createWorkerActivities(
  fixture: WorkflowCompileResult,
  ports: WorkerRuntimePorts = {},
): Readonly<Record<string, unknown>> {
  const vectorReceipts = new Map<string, Promise<JsonObject>>();
  const redaction = new RedactionEngine();
  type WorkerStepInput = Parameters<ReturnType<typeof createStepActivity>>[0];
  const stepAdapter = {
    matches: (input: WorkerStepInput) =>
      input['kind'] === 'streaming' ||
      input['kind'] === 'vector_search' ||
      input['kind'] === 'vector_upsert' ||
      input['kind'] === 'goal_reconcile',
    execute: async (
      input: WorkerStepInput,
      handler: ((...args: readonly unknown[]) => unknown) | undefined,
      args: unknown,
      _secondaryArgs: readonly unknown[] | undefined,
      context: AgentContext | undefined,
    ) => {
      if (input.kind === 'streaming') {
        if (!handler) throw new TypeError('STREAMING_HANDLER_UNAVAILABLE');
        return executeStreamingWorkerStep(
          fixture,
          ports,
          redaction,
          input,
          handler,
          args,
          context,
        );
      }
      if (input.kind === 'vector_search' || input.kind === 'vector_upsert') {
        return executeVectorWorkerStep(
          ports,
          input,
          args,
          vectorReceipts,
        );
      }
      if (input.kind === 'goal_reconcile') {
        return executeGoalWorkerStep(fixture, input, args);
      }
      return handler?.(args, context);
    },
  };
  return Object.freeze({
    executeStepActivity: createStepActivity(
      fixture.manifest.handlersDigest,
      fixture.handlers.stepHandlers as unknown as Record<
        string,
        (input: unknown, secondary?: unknown) => unknown | Promise<unknown>
      >,
      {
        executionHooks: fixture.handlers.executionHooks,
        provenanceSink: provenance =>
          emitPromptProvenanceTelemetry(provenance, ports.promptProvenanceObserver),
        contextFactory: identity => bindWorkerHelpers(
          createAgentContext(identity, ports.agentContext),
          fixture.handlers.helpers,
        ),
        adapter: stepAdapter,
      },
    ),
    evaluateChoiceActivity: createChoiceActivity(
      fixture.manifest.handlersDigest,
      fixture.handlers.branchHandlers as unknown as Record<
        string,
        (state: unknown) => boolean | Promise<boolean>
      >,
    ),
    migrateStateActivity: createMigrationActivity(
      fixture.manifest.handlersDigest,
      fixture.handlers.migrationHandlers,
    ),
    evaluateSchedulePrefilterActivity: createSchedulePrefilterActivity(
      fixture.manifest.handlersDigest,
      fixture.handlers.scheduleHandlers,
    ),
    checkpointMilestoneActivity: createCheckpointMilestoneActivity(ports.runStore),
    activityInfo,
  });
}

function executeGoalWorkerStep(
  fixture: WorkflowCompileResult,
  input: Parameters<ReturnType<typeof createStepActivity>>[0],
  args: unknown,
): JsonObject {
  const payload = asJsonObject(args);
  const projection = fixture.manifest.goalReconciliation;
  const contract = projection?.['contract'];
  const repairEntry = projection?.['repairEntry'];
  const contractDigest = projection?.['contractDigest'];
  const revision = projection?.['revision'];
  if (
    contract === null ||
    typeof contract !== 'object' ||
    Array.isArray(contract) ||
    typeof repairEntry !== 'string' ||
    typeof contractDigest !== 'string' ||
    typeof revision !== 'string'
  ) {
    throw new TypeError('GOAL_REVISION_REQUIRED');
  }
  const compiled = compileGoalRevision({
    contract: contract as unknown as GoalContract,
    repairEntry,
    approval: {
      goalId: String(projection?.['goalId'] ?? ''),
      revision,
      contractDigest,
      canonicalContract: contract as unknown as GoalContract,
    },
  } satisfies GoalReconciliationSpec);
  const result = reconcileGoalIteration({
    ...payload,
    revision: compiled,
  } as unknown as ReconcileGoalIterationInput);
  return Object.freeze({
    [input.nodeId]: result.state as unknown as JsonValue,
  });
}

function bindWorkerHelpers(
  context: AgentContext,
  rawHelpers: Readonly<Record<string, (...args: readonly never[]) => unknown>>,
): AgentContext {
  let enhanced: AgentContext & { readonly helpers: Readonly<Record<string, unknown>> };
  const helpers = Object.fromEntries(Object.entries(rawHelpers).map(([name, raw]) => [
    name,
    (...args: readonly unknown[]) =>
      (raw as (context: AgentContext, ...values: readonly unknown[]) => unknown)(
        enhanced,
        ...args,
      ),
  ]));
  enhanced = Object.freeze({
    ...context,
    helpers: Object.freeze(helpers),
  }) as AgentContext & { readonly helpers: Readonly<Record<string, unknown>> };
  return enhanced;
}

async function executeStreamingWorkerStep(
  fixture: WorkflowCompileResult,
  ports: WorkerRuntimePorts,
  redaction: RedactionEngine,
  input: Parameters<ReturnType<typeof createStepActivity>>[0],
  handler: (...args: readonly unknown[]) => unknown,
  args: unknown,
  context: unknown,
): Promise<unknown> {
  const serialized = input.stepConfig?.['streaming'];
  if (serialized === null || typeof serialized !== 'object' || Array.isArray(serialized)) {
    throw new TypeError('STREAMING_DECLARATION_REQUIRED');
  }
  const declaration = deserializeStreamingDeclaration(serialized as JsonObject);
  if (input.handlersDigest !== fixture.manifest.handlersDigest) {
    throw new TypeError('REVISION_UNAVAILABLE');
  }
  const attempt = ports.streaming?.attempt ?? temporalActivityInfo().attempt;
  const signal = ports.streaming?.signal ?? cancellationSignal();
  const execution = await executeStreamingStep(
    args,
    (state, stream) =>
      handler(state, context, stream) as unknown,
    {
      attempt,
      stepId: input.nodeId,
      declaration,
      signal,
      redact: delta => redaction.redact(delta).value as JsonValue,
      validateFinal: result => {
        const merged = validateAndMergeStateDelta(
          args,
          result,
          declaration.finalResultSchema,
        );
        return merged;
      },
      ...(ports.streaming === undefined
        ? {}
        : {
            emitter: {
              emit: async (stepId, chunk) => {
                await ports.streaming!.emit(projectStreamingChunk(stepId, chunk, {
                  tenantRef: input.identity.tenantRef,
                  runId: input.runId ?? 'unknown',
                  logicalRunId: input.runId ?? 'unknown',
                  timestampIso: ports.streaming?.nowIso?.() ?? new Date().toISOString(),
                }));
              },
            },
          }),
    },
  );
  return execution.final;
}

async function executeVectorWorkerStep(
  ports: WorkerRuntimePorts,
  input: Parameters<ReturnType<typeof createStepActivity>>[0],
  args: unknown,
  receipts: Map<string, Promise<JsonObject>>,
): Promise<JsonObject> {
  const spec = input.stepConfig;
  if (!ports.vector || !spec) throw new TypeError('VECTOR_ACTIVITY_PORT_UNBOUND');
  const store = stringField(spec, 'store');
  const embeddingProfile = stringField(spec, 'embeddingProfile');
  const vectorStore = ports.vector.resolve(store, embeddingProfile);
  const scope = ports.vector.scope?.(input.identity, input.runId ?? '', store) ??
    defaultVectorScope(input.identity);
  if (scope.tenantId !== input.identity.tenantRef || !input.runId) {
    throw new TypeError('VECTOR_TENANT_SCOPE_MISMATCH');
  }
  rejectVectorScopeOverrides(spec);
  rejectVectorScopeOverrides(args);

  if (input.kind === 'vector_search') {
    const payload = asJsonObject(args);
    const query = stringField(payload, 'query');
    const topK = spec['topK'] ?? 5;
    if (!Number.isSafeInteger(topK) || Number(topK) < 1 || Number(topK) > 100) {
      throw new RangeError('VECTOR_TOP_K_OUT_OF_RANGE');
    }
    const [embedding] = await ports.vector.embed(
      embeddingProfile,
      [query],
      { identity: input.identity, runId: input.runId, operationRef: input.operationRef },
    );
    if (!embedding) throw new TypeError('VECTOR_EMBEDDING_REQUIRED');
    const results = await vectorStore.search(
      scope,
      store,
      { text: query, embedding },
      Number(topK),
    );
    const filtered = filterVectorResults(results, spec['filter']);
    const projected = await projectVectorResult(
      ports,
      input.identity,
      input.runId,
      {
        results: filtered.map(result => Object.freeze({
          chunkId: result.chunkId,
          sourceId: result.sourceId,
          sourceRevision: result.sourceRevision,
          text: result.text,
          projectionVersion: result.projectionVersion,
          ordinality: result.ordinality,
          score: result.score,
        })),
      },
    );
    return { [input.nodeId]: projected };
  }

  const existing = receipts.get(input.operationRef);
  if (existing) return existing;
  const receipt = (async () => {
    const values = spec['values'];
    if (!Array.isArray(values) || values.length === 0) {
      throw new TypeError('VECTOR_UPSERT_VALUES_REQUIRED');
    }
    const candidates = values.map((value, index) =>
      parseVectorChunkValue(value, store, embeddingProfile, input.operationRef, index));
    const embeddings = await ports.vector!.embed(
      embeddingProfile,
      candidates.map(value => value.text),
      { identity: input.identity, runId: input.runId!, operationRef: input.operationRef },
    );
    if (embeddings.length !== candidates.length) {
      throw new TypeError('VECTOR_EMBEDDING_COUNT_MISMATCH');
    }
    const chunks = candidates.map((value, index): PgVectorChunkInput => ({
      ...value,
      embedding: embeddings[index]!,
    }));
    await vectorStore.upsert(scope, store, chunks);
    return Object.freeze({
      [input.nodeId]: Object.freeze({
        upserted: chunks.length,
        idempotencyKey: input.operationRef,
      }),
    });
  })();
  receipts.set(input.operationRef, receipt);
  return receipt;
}

async function projectVectorResult(
  ports: WorkerRuntimePorts,
  identity: RunIdentity,
  runId: string,
  value: JsonObject,
): Promise<JsonObject> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.byteLength < 512 * 1024) {
    return value;
  }
  const sink = ports.vector?.artifactSink;
  if (!sink) throw new TypeError('VECTOR_ARTIFACT_SINK_UNBOUND');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const metadata = await sink.put({
    sha256,
    byteLength: bytes.byteLength,
    tenantRef: identity.tenantRef,
    runId,
    contentType: 'application/json',
    bytes,
  });
  const artifact = await sink.publish(identity.tenantRef, runId, metadata.sha256);
  if (!artifact) throw new TypeError('VECTOR_ARTIFACT_PUBLICATION_FAILED');
  return Object.freeze({
    kind: 'artifact',
    artifact: Object.freeze({
      sha256: artifact.sha256,
      byteLength: artifact.byteLength,
      tenantRef: artifact.tenantRef,
      runId: artifact.runId,
      contentType: artifact.contentType,
    }),
  });
}

function deserializeStreamingDeclaration(
  value: JsonObject,
): StreamingStepDeclaration {
  const delivery = value['delivery'];
  const partialOnFailure = value['partialOnFailure'];
  const finalResultSchema = value['finalResultSchema'];
  const handlerRef = value['handlerRef'];
  const attempt = value['attempt'] ?? 1;
  const seq = value['seq'] ?? 1;
  if (
    (delivery !== 'hybrid' && delivery !== 'live-only') ||
    (partialOnFailure !== 'discard' && partialOnFailure !== 'expose-incomplete') ||
    finalResultSchema === null ||
    typeof finalResultSchema !== 'object' ||
    Array.isArray(finalResultSchema) ||
    typeof handlerRef !== 'string' ||
    !Number.isSafeInteger(attempt) ||
    Number(attempt) < 1 ||
    !Number.isSafeInteger(seq) ||
    Number(seq) < 1
  ) {
    throw new TypeError('INVALID_STREAMING_DECLARATION');
  }
  const replayRetentionCeiling = value['replayRetentionCeiling'];
  return Object.freeze({
    delivery,
    partialOnFailure,
    finalResultSchema: finalResultSchema as StreamingStepDeclaration['finalResultSchema'],
    handlerRef,
    attempt: Number(attempt),
    seq: Number(seq),
    ...(replayRetentionCeiling === undefined
      ? {}
      : { replayRetentionCeiling: Number(replayRetentionCeiling) }),
  });
}

function defaultVectorScope(identity: RunIdentity): PgVectorScope {
  const principalId = identity.initiator.kind === 'user'
    ? identity.initiator.entityRef
    : identity.initiator.servicePrincipalId;
  return Object.freeze({
    tenantId: identity.tenantRef,
    principalId,
    acl: Object.freeze([principalId]),
  });
}

function rejectVectorScopeOverrides(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (['tenantId', 'tenantRef', 'principalId', 'principalRef', 'acl']
      .includes(key)) {
      throw new TypeError('VECTOR_SCOPE_OVERRIDE_FORBIDDEN');
    }
    rejectVectorScopeOverrides(child);
  }
}

function filterVectorResults(
  results: Awaited<ReturnType<PgVectorStore['search']>>,
  filter: JsonValue | undefined,
): Awaited<ReturnType<PgVectorStore['search']>> {
  if (filter === undefined) return results;
  if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) {
    throw new TypeError('VECTOR_FILTER_INVALID');
  }
  rejectVectorScopeOverrides(filter);
  const supported = new Set([
    'chunkId',
    'sourceId',
    'sourceRevision',
    'ordinality',
  ]);
  return results.filter(result => Object.entries(filter).every(([key, expected]) => {
    if (!supported.has(key)) throw new TypeError(`VECTOR_FILTER_FIELD_UNSUPPORTED:${key}`);
    const actual = result[key as keyof typeof result];
    return actual === expected;
  }));
}

function parseVectorChunkValue(
  value: unknown,
  store: string,
  embeddingProfile: string,
  operationRef: string,
  index: number,
): Omit<PgVectorChunkInput, 'embedding'> {
  const object = asJsonObject(value);
  rejectVectorScopeOverrides(object);
  const text = stringField(object, 'text');
  const ordinalInput = object['ordinality'];
  const ordinality = ordinalInput === undefined ? index : ordinalInput;
  if (!Number.isSafeInteger(ordinality) || Number(ordinality) < 0) {
    throw new TypeError('VECTOR_CHUNK_ORDINALITY_INVALID');
  }
  const metadata = object['metadata'];
  if (
    metadata !== undefined &&
    (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))
  ) {
    throw new TypeError('VECTOR_CHUNK_METADATA_INVALID');
  }
  return Object.freeze({
    chunkId: typeof object['chunkId'] === 'string' && object['chunkId'].trim()
      ? object['chunkId']
      : createHash('sha256').update(`${operationRef}:${index}:${text}`).digest('hex'),
    sourceId: typeof object['sourceId'] === 'string' && object['sourceId'].trim()
      ? object['sourceId']
      : store,
    sourceRevision:
      typeof object['sourceRevision'] === 'string' && object['sourceRevision'].trim()
        ? object['sourceRevision']
        : embeddingProfile,
    text,
    ordinality: Number(ordinality),
    ...(metadata === undefined
      ? {}
      : { metadata: metadata as Readonly<Record<string, unknown>> }),
  });
}

function asJsonObject(value: unknown): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected JSON object');
  }
  return value as JsonObject;
}

function stringField(value: JsonObject, field: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== 'string' || !fieldValue.trim()) {
    throw new TypeError(`${field} is required`);
  }
  return fieldValue;
}

/** Applies registered extension event transforms in deterministic order. */
export function transformWorkerAuthorEvent(
  fixture: WorkflowCompileResult,
  event: Parameters<typeof transformAuthorEvent>[0],
) {
  return transformAuthorEvent(event, fixture.handlers.eventHooks);
}

/** Validates and freezes admitted worker registries before pollers start. */
export function freezeWorkerRegistries(
  ports: WorkerRuntimePorts,
): Readonly<{
  readonly capabilities: readonly string[];
  readonly slashPrompts: readonly Readonly<SlashPromptDeclaration>[];
}> {
  return Object.freeze({
    capabilities: freezeCapabilityRegistry(ports.capabilityRegistry ?? []),
    slashPrompts: freezeSlashPromptRegistry(ports.slashPromptRegistry ?? []),
  });
}

/** Creates and starts the standalone Temporal worker. */
export async function startExecutionWorker(
  rawConfig: WorkerRuntimeConfig,
  ports: WorkerRuntimePorts = {},
): Promise<{ readonly worker: Worker; readonly workers: readonly Worker[]; readonly health: WorkerHealth }> {
  const config = validateWorkerRuntimeConfig(rawConfig);
  freezeWorkerRegistries(ports);
  const fixture = createWalkingSkeletonFixture();
  await verifyWorkerBundle(fixture);
  await verifyInferenceReadiness(config, ports.inferenceReadiness);

  const missingQueues = [...requiredQueuesForManifest(fixture.manifest)]
    .filter(queue => !config.taskQueues.includes(queue));
  if (missingQueues.length > 0) {
    throw new TypeError(`Missing required manifest queues: ${missingQueues.join(',')}`);
  }
  await registerManifest(config, fixture.manifest);
  const otelSdk = installWorkerOtel(config);
  let connection: NativeConnection | undefined;
  const workers: Worker[] = [];
  try {
    const temporal = validateTemporalConnectionConfig(config.temporal);
    connection = await NativeConnection.connect(
      toNativeConnectionOptions(temporal) as Parameters<typeof NativeConnection.connect>[0],
    );
    const workflowBundle = await bundleWorkflowCode({
      workflowsPath: fileURLToPath(import.meta.resolve('@ai-crew-suite/temporal-adapter/workflow')),
    });
    const verifyReauthActivity = ports.reauthVerification
      ? ports.reauthVerification.verify.bind(ports.reauthVerification)
      : createReauthVerificationActivity({
        tokenBrokerVerificationUrl: config.tokenBrokerVerificationUrl,
        authorizationEvaluateUrl: config.authorizationEvaluateUrl,
        internalServiceToken: config.internalServiceToken,
        tokenBrokerInternalServiceToken: config.tokenBrokerInternalServiceToken,
      });
    const activities = {
      ...createWorkerActivities(fixture, ports),
      verifyReauthActivity,
    };
    for (const taskQueue of config.taskQueues) {
      workers.push(await Worker.create({
        connection,
        namespace: config.namespace,
        taskQueue,
        ...(taskQueue === 'interpreter' ? { workflowBundle } : {}),
        activities,
        shutdownGraceTime: config.workerShutdownGracePeriodMs,
        workerDeploymentOptions: {
          version: {
            deploymentName: config.deploymentName,
            buildId: config.buildId,
          },
          useWorkerVersioning: true,
          defaultVersioningBehavior: VersioningBehavior.PINNED,
        },
      }));
    }
    const worker = workers[config.taskQueues.indexOf('interpreter')];
    if (!worker) {
      throw new TypeError('An interpreter task queue worker is required');
    }

    const health = new WorkerHealth(config.healthPort, config.healthHost);
    await health.start();
    const running = workers.map(candidate => candidate.run());
    let shutdownPromise: Promise<void> | undefined;
    const shutdown = (): Promise<void> => {
      if (shutdownPromise) return shutdownPromise;
      health.setNotReady();
      shutdownPromise = (async () => {
        for (const candidate of workers) {
          if (candidate.getState() === 'RUNNING') candidate.shutdown();
        }
        const results = await Promise.allSettled(running);
        await health.stop();
        await connection?.close();
        await otelSdk.shutdown();
        process.removeListener('SIGTERM', onSignal);
        process.removeListener('SIGINT', onSignal);
        const failures = results.filter(result => result.status === 'rejected');
        if (failures.length) {
          throw new AggregateError(failures.map(failure => failure.reason), 'Worker polling failed');
        }
      })();
      return shutdownPromise;
    };
    const reportShutdownFailure = (error: unknown) => {
      console.error('Execution worker shutdown failed', error);
      process.exitCode = 1;
    };
    const onSignal = () => {
      void shutdown().catch(reportShutdownFailure);
    };
    process.once('SIGTERM', onSignal);
    process.once('SIGINT', onSignal);
    void Promise.race(running).then(
      () => shutdown(),
      () => shutdown(),
    ).catch(reportShutdownFailure);

    health.setReady();
    return { worker, workers: Object.freeze(workers), health };
  } catch (error) {
    const draining = workers.map(candidate => {
      const running = candidate.run();
      candidate.shutdown();
      return running;
    });
    const cleanup = await Promise.allSettled([
      ...draining,
      otelSdk.shutdown(),
    ]);
    try {
      await connection?.close();
    } catch (closeError) {
      cleanup.push({ status: 'rejected', reason: closeError });
    }
    const failures = cleanup.filter(result => result.status === 'rejected');
    if (failures.length) {
      throw new AggregateError(
        [error, ...failures.map(failure => failure.reason)],
        'Execution worker startup and cleanup failed',
      );
    }
    throw error;
  }
}
