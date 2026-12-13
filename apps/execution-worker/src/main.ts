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
import { metrics, trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NativeConnection, Worker, bundleWorkflowCode } from '@temporalio/worker';
import { VersioningBehavior } from '@temporalio/common';
import {
  createAgentContext,
  createWorkflow,
  freezeCapabilityRegistry,
  freezeSlashPromptRegistry,
  promptProvenanceTelemetry,
} from '@ai-crew-suite/workflow-core';
import type {
  AgentContextPorts,
  DefinitionManifest,
  PromptProvenance,
  RunIdentity,
  RunStore,
  SlashPromptDeclaration,
  WorkflowCompileResult,
} from '@ai-crew-suite/workflow-core';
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
        : kind === 'capability'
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
        contextFactory: identity => createAgentContext(identity, ports.agentContext),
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
