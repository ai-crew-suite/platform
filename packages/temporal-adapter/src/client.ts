/**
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
import { createHash } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import { VersioningBehavior } from '@temporalio/common';
import type {
  DefinitionRef,
  PromptContextSourceSpec,
  RunIdentity,
  RunStore,
} from '@ai-crew-suite/workflow-core';
import { toClientConnectionOptions, type ValidatedTemporalConnection } from './connection.js';

/** Inputs for admission and pinned dispatch of one run. */
export interface StartRunInput {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly runId: string;
  readonly identity: RunIdentity;
  readonly definitionRef: DefinitionRef;
  readonly taskQueue: string;
  readonly args: readonly unknown[];
  readonly turnId?: string;
  readonly contextSources?: readonly PromptContextSourceSpec[];
}

/** Live, redacted Temporal queue metrics for operator health displays. */
export interface TemporalQueueHealth {
  readonly queue: string;
  readonly observedAt: string;
  readonly pollers: number;
  readonly approximateBacklogCount: number;
  readonly approximateBacklogAgeSeconds?: number;
  readonly tasksAddRate: number;
  readonly tasksDispatchRate: number;
  readonly rateLimitingActive: boolean;
  readonly status: 'ready' | 'saturated' | 'unhealthy' | 'unknown';
}

/** Backstage-safe gateway for Temporal run control. */
interface TemporalDuration {
  readonly seconds?: string | number | { toString(): string } | null;
  readonly nanos?: number | null;
}

/** Backstage-safe gateway for Temporal run control. */
export class TemporalRunGateway {
  private readonly client: Client;
  private readonly connection: Connection;
  private readonly runStore: RunStore;
  private readonly namespace: string;

  private constructor(
    client: Client,
    connection: Connection,
    runStore: RunStore,
    namespace: string,
  ) {
    this.client = client;
    this.connection = connection;
    this.runStore = runStore;
    this.namespace = namespace;
  }

  /** Creates a gateway after validating and opening the shared connection. */
  public static async create(
    connection: ValidatedTemporalConnection,
    runStore: RunStore,
  ): Promise<TemporalRunGateway> {
    const native = await Connection.connect(toClientConnectionOptions(connection));
    return new TemporalRunGateway(
      new Client({ connection: native, namespace: connection.namespace }),
      native,
      runStore,
      connection.namespace,
    );
  }

  /** Verifies live Temporal service connectivity without dispatching a workflow. */
  public async probe(): Promise<void> {
    await this.connection.workflowService.getSystemInfo({});
  }

  /** Reads live queue backlog and poller observations without probing workers directly. */
  public async getFleetHealth(
    taskQueues: readonly string[],
  ): Promise<readonly TemporalQueueHealth[]> {
    const observedAt = new Date().toISOString();
    return await Promise.all(taskQueues.map(async queue => {
      const response = await this.connection.workflowService.describeTaskQueue({
        namespace: this.namespace,
        taskQueue: { name: queue },
        reportStats: true,
      });
      const stats = response.stats;
      const pollers = response.pollers.length;
      const backlog = Number(stats?.approximateBacklogCount?.toString() ?? 0);
      const duration = stats?.approximateBacklogAge as TemporalDuration | undefined;
      const seconds = duration?.seconds === undefined || duration.seconds === null
        ? undefined
        : Number(duration.seconds.toString()) + Number(duration.nanos ?? 0) / 1e9;
      const addRate = Number(stats?.tasksAddRate ?? 0);
      const dispatchRate = Number(stats?.tasksDispatchRate ?? 0);
      const rateLimitingActive = stats?.rateLimitingActive === true;
      return {
        queue,
        observedAt,
        pollers,
        approximateBacklogCount: backlog,
        ...(seconds === undefined ? {} : { approximateBacklogAgeSeconds: seconds }),
        tasksAddRate: addRate,
        tasksDispatchRate: dispatchRate,
        rateLimitingActive,
        status: pollers === 0
          ? 'unhealthy'
          : rateLimitingActive || backlog > dispatchRate * 30
            ? 'saturated'
            : 'ready',
      };
    }));
  }

  /** Closes the shared native connection during Backstage shutdown. */
  public async close(): Promise<void> {
    await this.connection.close();
  }

  /** Starts or reconciles a run, with a deterministic workflow ID. */
  public async startRun(input: StartRunInput): Promise<{ readonly workflowId: string; readonly runId: string }> {
    const workflowId = deriveWorkflowId(input.tenantId, input.idempotencyKey);
    await this.runStore.transitionDispatch(
      input.tenantId,
      input.runId,
      { from: 'accepted_locally', to: 'dispatching' },
    );
    try {
      await this.client.workflow.start('executeGraphWorkflow', {
        taskQueue: input.taskQueue,
        workflowId,
        args: [{
          definitionRef: input.definitionRef,
          identity: input.identity,
          runId: input.runId,
          args: input.args,
          ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
          ...(input.contextSources === undefined
            ? {}
            : { contextSources: input.contextSources }),
        }],
        versioningBehavior: VersioningBehavior.PINNED,
      } as unknown as Parameters<typeof this.client.workflow.start>[1]);
      await this.runStore.transitionDispatch(
        input.tenantId,
        input.runId,
        { from: 'dispatching', to: 'dispatch_confirmed' },
      );
      return { workflowId, runId: input.runId };
    } catch (error) {
      await this.runStore.transitionDispatch(
        input.tenantId,
        input.runId,
        { from: 'dispatching', to: 'dispatch_outcome_unknown' },
      );
      throw error;
    }
  }

  /** Sends a data-only signal to a workflow. */
  public async signalRun(workflowId: string, signalName: string, args: readonly unknown[] = []): Promise<void> {
    await this.client.workflow.getHandle(workflowId).signal(signalName, ...args);
  }

  /** Queries a workflow by handle. */
  public async queryRun<TResult>(workflowId: string, queryName: string): Promise<TResult> {
    return await this.client.workflow.getHandle(workflowId).query(queryName) as TResult;
  }

  /** Requests workflow cancellation. */
  public async cancelRun(workflowId: string): Promise<void> {
    await this.client.workflow.getHandle(workflowId).cancel();
  }

  /** Creates a native Temporal schedule without activating an arbitrary second scheduler. */
  public async createSchedule(input: {
    readonly scheduleId: string;
    readonly spec: unknown;
    readonly action: unknown;
  }): Promise<{ readonly scheduleId: string }> {
    await this.client.schedule.create({
      scheduleId: input.scheduleId,
      spec: input.spec,
      action: input.action,
    } as never);
    return Object.freeze({ scheduleId: input.scheduleId });
  }

  /** Reads or changes a native schedule through the pinned control-plane client. */
  public async controlSchedule(
    scheduleId: string,
    action: 'pause' | 'unpause' | 'trigger' | 'delete',
  ): Promise<void> {
    const handle = this.client.schedule.getHandle(scheduleId);
    if (action === 'pause') await handle.pause();
    else if (action === 'unpause') await handle.unpause();
    else if (action === 'trigger') await handle.trigger();
    else await handle.delete();
  }

  /** Bridges only an authorized, redacted voice control intent into Temporal. */
  public async bridgeVoiceControl(input: {
    readonly workflowId: string;
    readonly voiceSessionId: string;
    readonly intent: 'steer' | 'abort';
    readonly transcriptDigest: string;
  }): Promise<void> {
    if (!input.voiceSessionId.trim() || !input.transcriptDigest.trim()) {
      throw new TypeError('VOICE_CONTROL_AUTHORIZATION_REQUIRED');
    }
    await this.client.workflow.getHandle(input.workflowId).signal(
      input.intent === 'abort' ? 'voice-abort' : 'voice-steer',
      Object.freeze({
        voiceSessionId: input.voiceSessionId,
        transcriptDigest: input.transcriptDigest,
      }),
    );
  }

  /** Exposes the namespace for operational diagnostics only. */
  public getNamespace(): string {
    return this.namespace;
  }
}

/** Derives an RFC-501-style deterministic workflow ID from tenant and idempotency key. */
export function deriveWorkflowId(tenantId: string, idempotencyKey: string): string {
  if (!tenantId.trim() || !idempotencyKey.trim()) {
    throw new TypeError('tenantId and idempotencyKey are required');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([tenantId, idempotencyKey]))
    .digest('hex')
    .slice(0, 32);
  return `run-${digest}`;
}
