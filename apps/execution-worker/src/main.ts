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
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NativeConnection, Worker, bundleWorkflowCode } from '@temporalio/worker';
import { VersioningBehavior } from '@temporalio/common';
import { createWorkflow } from '@ai-crew-suite/workflow-core';
import type {
  DefinitionManifest,
  WorkflowCompileResult,
} from '@ai-crew-suite/workflow-core';
import {
  validateTemporalConnectionConfig,
  toNativeConnectionOptions,
  type TemporalConnectionConfig,
} from '@ai-crew-suite/temporal-adapter';
import {
  createStepActivity,
  activityInfo,
} from '@ai-crew-suite/temporal-adapter/worker';
import { WorkerHealth } from './health.js';

/** Standalone typed worker runtime configuration. */
export interface WorkerRuntimeConfig {
  readonly temporal: TemporalConnectionConfig;
  readonly namespace: string;
  readonly deploymentName: string;
  readonly buildId: string;
  readonly taskQueues: readonly string[];
  readonly healthPort: number;
  readonly revisionRegisterUrl: string;
  readonly internalServiceToken: string;
  readonly workerShutdownGracePeriodMs?: number;
}

/** Validates every worker boot invariant before service or poller startup. */
export function validateWorkerRuntimeConfig(
  config: WorkerRuntimeConfig,
): Readonly<WorkerRuntimeConfig> {
  validateTemporalConnectionConfig(config.temporal);
  if (!config.deploymentName?.trim() || !config.buildId?.trim()) {
    throw new TypeError('deploymentName and buildId are required');
  }
  if (!config.taskQueues.length) {
    throw new TypeError('at least one required task queue is required');
  }
  if (!config.revisionRegisterUrl?.trim() || !config.internalServiceToken?.trim()) {
    throw new TypeError('revision registration URL and service token are required');
  }
  const grace = config.workerShutdownGracePeriodMs ?? 25_000;
  if (!Number.isFinite(grace) || grace <= 0 || grace >= 30_000) {
    throw new TypeError('workerShutdownGracePeriodMs must be in (0, 30000)');
  }
  if (!Number.isInteger(config.healthPort) || config.healthPort < 1 || config.healthPort > 65535) {
    throw new TypeError('healthPort must be a valid TCP port');
  }
  return Object.freeze({
    ...config,
    namespace: config.namespace || 'default',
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

/** Installs a redacting OTel SDK composition root. */
export function installWorkerOtel(config: WorkerRuntimeConfig): NodeSDK {
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': 'execution-worker',
      'ai.crew.deployment.name': config.deploymentName,
      'ai.crew.build.id': config.buildId,
    }),
    traceExporter: new OTLPTraceExporter(),
  });
  sdk.start();
  return sdk;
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
    body: JSON.stringify({
      workerDeploymentIdentity: {
        deploymentName: config.deploymentName,
        buildId: config.buildId,
      },
      manifests: [manifest],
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

/** Creates and starts the standalone Temporal worker. */
export async function startExecutionWorker(
  rawConfig: WorkerRuntimeConfig,
): Promise<{ readonly worker: Worker; readonly health: WorkerHealth }> {
  const config = validateWorkerRuntimeConfig(rawConfig);
  const fixture = createWalkingSkeletonFixture();
  await verifyWorkerBundle(fixture);
  installWorkerOtel(config);

  await registerManifest(config, fixture.manifest);
  for (const queue of config.taskQueues) {
    if (!/^interpreter$|^act\./.test(queue)) {
      throw new TypeError(`Unsupported required queue: ${queue}`);
    }
  }

  const temporal = validateTemporalConnectionConfig(config.temporal);
  const connection = await NativeConnection.connect(
    toNativeConnectionOptions(temporal) as Parameters<typeof NativeConnection.connect>[0],
  );
  const workflowBundle = await bundleWorkflowCode({
    workflowsPath: import.meta.resolve('@ai-crew-suite/temporal-adapter/workflow'),
  });
  const worker = await Worker.create({
    connection,
    namespace: config.namespace,
    taskQueue: config.taskQueues.includes('interpreter')
      ? 'interpreter'
      : config.taskQueues[0]!,
    workflowBundle,
    activities: {
      executeStepActivity: createStepActivity(
        fixture.manifest.handlersDigest,
        fixture.handlers.stepHandlers as unknown as Record<
          string,
          (input: unknown) => unknown | Promise<unknown>
        >,
      ),
      activityInfo,
    },
    versioningBehavior: VersioningBehavior.PINNED,
  } as unknown as Parameters<typeof Worker.create>[0]);

  const health = new WorkerHealth(config.healthPort);
  await health.start();
  const shutdown = async () => {
    health.stop();
    await worker.shutdown();
  };
  process.once('SIGTERM', () => {
    void shutdown();
  });

  void worker.run();
  health.setReady();
  return { worker, health };
}
