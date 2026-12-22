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
import { describe, expect, it, vi } from 'vitest';
import type {
  PgVectorChunk,
} from '@ai-crew-suite/memory-manager';
import {
  StreamingStepFailure,
  canonicalJsonStringify,
  compileGoalRevision,
  createGoalReconciliationState,
  createTenantRef,
  createWorkflow,
  sha256Hex,
} from '@ai-crew-suite/workflow-core';
import type {
  ArtifactRef,
  GoalContract,
  GoalObservationVector,
  JsonObject,
  JsonSchema,
  RunEventEnvelope,
  RunIdentity,
  RunStore,
} from '@ai-crew-suite/workflow-core';
import { createWorkerActivities } from '../main.js';

const identity: RunIdentity = {
  identityVersion: 1,
  tenantRef: createTenantRef('tenant-a'),
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};
const stateSchema = {
  type: 'object',
  properties: { count: { type: 'number' } },
  required: ['count'],
  additionalProperties: false,
} satisfies JsonSchema;

function testRunStore(overrides: Partial<RunStore> = {}): RunStore {
  const unavailable = async (): Promise<never> => {
    throw new Error('RunStore method is not available in this test');
  };
  return {
    findAdmission: overrides.findAdmission ?? unavailable,
    insertAdmission: overrides.insertAdmission ?? unavailable,
    transitionDispatch: overrides.transitionDispatch ?? unavailable,
    reconcileProjection: overrides.reconcileProjection ?? unavailable,
    checkpoint: overrides.checkpoint ?? unavailable,
    ...(overrides.getRun === undefined ? {} : { getRun: overrides.getRun }),
    ...(overrides.appendNextEvent === undefined
      ? {}
      : { appendNextEvent: overrides.appendNextEvent }),
  };
}

function workerActivity(
  activities: Readonly<Record<string, unknown>>,
  name = 'executeStepActivity',
): (input: Readonly<Record<string, unknown>>) => Promise<unknown> {
  const operation = Reflect.get(activities, name);
  if (typeof operation !== 'function') {
    throw new TypeError(`Worker activity ${name} is unavailable`);
  }
  return async input => await Promise.resolve(
    Reflect.apply(operation, undefined, [input]),
  );
}

describe('Track 4B execution Activities', () => {
  it('binds cumulative curried helpers into the governed step context', async () => {
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-helpers',
      inputSchema: { type: 'object' },
      stateSchema,
    })
      .useHelpers({
        increment: (_context, value: number) => value + 1,
      })
      .useHelpers({
        sum: (_context, left: number, right: number) => left + right,
      })
      .addStep('total', (state, context) => ({
        count: context.helpers.sum(context.helpers.increment(state.count), 1),
      }))
      .compile();
    const execute = workerActivity(createWorkerActivities(fixture));

    await expect(execute(stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'total',
      handlerRef: 'author:total',
      kind: 'author',
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    }))).resolves.toEqual({ count: 3 });
  });

  it('delivers monotonic attempt cursors and commits only the final streaming delta', async () => {
    const emitted: JsonObject[] = [];
    const appendNextEvent = vi.fn(async (
      event: Omit<RunEventEnvelope, 'seq'>,
    ): Promise<RunEventEnvelope> => ({ ...event, seq: 1 }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-streaming',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStreamingStep(
      'stream',
      (state, _context, stream) => {
        void state;
        return (async () => {
          await stream.emit('one');
          await stream.emit('two');
          return { count: 2 };
        })();
      },
      {
        delivery: 'hybrid',
        partialOnFailure: 'discard',
        finalResultSchema: stateSchema,
      },
    ).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      runStore: testRunStore({ appendNextEvent }),
      streaming: {
        attempt: 4,
        signal: new AbortController().signal,
        emit: event => {
          emitted.push(event);
        },
        nowIso: () => '2026-01-01T00:00:00.000Z',
      },
    }));

    await expect(execute(stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'stream',
      handlerRef: 'stream:stream',
      kind: 'streaming',
      args: { count: 1 },
      stepConfig: {
        streaming: {
          delivery: 'hybrid',
          partialOnFailure: 'discard',
          finalResultSchema: stateSchema,
          handlerRef: 'stream:stream',
          attempt: 1,
          seq: 1,
        },
      },
      stateSchema,
      resultContract: 'delta',
    }))).resolves.toEqual({ count: 2 });
    expect(emitted.map(event => event['occurrenceId'])).toEqual(['4:1', '4:2']);
    expect(emitted.every(event => event['stepId'] === 'stream')).toBe(true);
    expect(appendNextEvent.mock.calls
      .map(([event]) => event.type)
      .filter(type => type === 'agent.text_delta')).toEqual([]);
  });

  it('persists projected streaming chunks when no emitter override is supplied', async () => {
    const appendNextEvent = vi.fn(async (
      event: Omit<RunEventEnvelope, 'seq'>,
    ): Promise<RunEventEnvelope> => ({ ...event, seq: 1 }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-streaming-persistence',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStreamingStep(
      'stream',
      async (_state, _context, stream) => {
        await stream.emit('one');
        await stream.emit('two');
        return { count: 2 };
      },
      {
        delivery: 'hybrid',
        partialOnFailure: 'discard',
        finalResultSchema: stateSchema,
      },
    ).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      runStore: testRunStore({ appendNextEvent }),
      streaming: {
        attempt: 2,
        signal: new AbortController().signal,
        nowIso: () => '2026-01-01T00:00:00.000Z',
      },
    }));

    await expect(execute(stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'stream',
      handlerRef: 'stream:stream',
      kind: 'streaming',
      args: { count: 1 },
      stepConfig: {
        streaming: {
          delivery: 'hybrid',
          partialOnFailure: 'discard',
          finalResultSchema: stateSchema,
          handlerRef: 'stream:stream',
          attempt: 1,
          seq: 1,
        },
      },
      stateSchema,
      resultContract: 'delta',
    }))).resolves.toEqual({ count: 2 });

    const persistedChunks = appendNextEvent.mock.calls
      .map(([event]) => event)
      .filter(event => event.type === 'agent.text_delta');
    expect(persistedChunks).toEqual([
      expect.objectContaining({
        tenantRef: 'tenant-a',
        runId: 'run-1',
        occurrenceId: '2:1',
        stepId: 'stream',
        payload: { delta: 'one', incomplete: true },
      }),
      expect.objectContaining({
        tenantRef: 'tenant-a',
        runId: 'run-1',
        occurrenceId: '2:2',
        stepId: 'stream',
        payload: { delta: 'two', incomplete: true },
      }),
    ]);
    expect(persistedChunks.every(event => !('seq' in event))).toBe(true);
  });

  it('honors streaming cancellation and partial-output policy', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    const discardFixture = createStreamingFailureFixture('discard');
    const discard = workerActivity(createWorkerActivities(discardFixture, {
      streaming: {
        attempt: 2,
        signal: cancelled.signal,
        emit: vi.fn(),
      },
    }));
    await expect(discard(failureInput(discardFixture, 'discard')))
      .rejects.toMatchObject({
        name: 'StreamingStepFailure',
        partialOutput: undefined,
      });

    const exposeFixture = createStreamingFailureFixture('expose-incomplete');
    const expose = workerActivity(createWorkerActivities(exposeFixture, {
      streaming: {
        attempt: 3,
        signal: new AbortController().signal,
        emit: vi.fn(),
      },
    }));
    try {
      await expose(failureInput(exposeFixture, 'expose-incomplete'));
      throw new Error('Expected streaming failure');
    } catch (error) {
      if (!(error instanceof StreamingStepFailure)) throw error;
      expect(error.partialOutput?.map(chunk =>
        chunk.cursor.seq)).toEqual([1]);
    }
  });

  it('executes tenant-bound vector search and projects large results as artifacts', async () => {
    const search = vi.fn(async (): Promise<readonly PgVectorChunk[]> => [{
      chunkId: 'chunk-1',
      sourceId: 'source-1',
      sourceRevision: 'revision-1',
      text: 'x'.repeat(520 * 1024),
      projectionVersion: 1,
      retrievalMode: 'hybrid',
      freshness: '2026-01-01T00:00:00.000Z',
      ordinality: 0,
      score: 0.9,
      metadata: {},
    }]);
    const publish = vi.fn(async (tenantRef: string, runId: string, sha256: string) => ({
      tenantRef,
      runId,
      sha256,
      byteLength: 1,
      contentType: 'application/json',
    }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-vector-search',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('noop', () => ({ count: 1 })).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      vector: {
        resolve: () => ({ search }),
        embed: vi.fn(async () => [[0.1, 0.2]]),
        artifactSink: {
          put: vi.fn(async input => input),
          publish,
        },
      },
    }));
    const result = await execute(stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'search',
      handlerRef: 'vector_search:search',
      kind: 'vector_search',
      args: { query: 'release policy' },
      stepConfig: {
        store: 'policy',
        embeddingProfile: 'v1',
        topK: 3,
      },
      resultContract: 'result',
    }));

    expect(result).toMatchObject({
      search: {
        kind: 'artifact',
        artifact: { tenantRef: 'tenant-a', runId: 'run-1' },
      },
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'tenant-a', principalId: 'user:default/alice' }),
      'policy',
      { text: 'release policy', embedding: [0.1, 0.2] },
      3,
    );
    expect(publish).toHaveBeenCalledOnce();
  });

  it('deduplicates vector upserts by Activity operation and rejects scope injection', async () => {
    const upsert = vi.fn(async () => undefined);
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-vector-upsert',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('noop', () => ({ count: 1 })).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      vector: {
        resolve: () => ({ upsert }),
        embed: vi.fn(async () => [[0.1], [0.2]]),
      },
    }));
    const request = stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'upsert',
      handlerRef: 'vector_upsert:upsert',
      kind: 'vector_upsert',
      args: {},
      stepConfig: {
        store: 'policy',
        embeddingProfile: 'v1',
        values: [
          {
            chunkId: 'one',
            sourceId: 'source',
            sourceRevision: 'v1',
            text: 'one',
            ordinality: 0,
          },
          {
            chunkId: 'two',
            sourceId: 'source',
            sourceRevision: 'v1',
            text: 'two',
            ordinality: 1,
          },
        ],
      },
      resultContract: 'result',
    });

    await execute(request);
    await execute(request);
    expect(upsert).toHaveBeenCalledOnce();
    const requestStepConfig = request['stepConfig'];
    if (
      requestStepConfig === null ||
      typeof requestStepConfig !== 'object'
    ) {
      throw new Error('stepConfig fixture is invalid');
    }
    await expect(execute({
      ...request,
      stepConfig: {
        ...requestStepConfig,
        tenantId: 'tenant-b',
      },
    })).rejects.toThrow('VECTOR_SCOPE_OVERRIDE_FORBIDDEN');
  });

  it('executes an approved goal-reconciliation Activity to exact terminal state', async () => {
    const contract = goalContract();
    const spec = { contract, repairEntry: 'repair' } satisfies {
      readonly contract: GoalContract;
      readonly repairEntry: 'repair';
    };
    const revision = compileGoalRevision(spec);
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-goal',
      inputSchema: { type: 'object' },
      stateSchema,
    }).goalReconcile('reconcile', spec).compile();
    const candidateDigest = `sha256:${'d'.repeat(64)}`;
    const state = createGoalReconciliationState(revision, candidateDigest);
    const execute = workerActivity(createWorkerActivities(fixture));

    await expect(execute(stepInput(fixture.manifest.handlersDigest, {
      nodeId: 'reconcile',
      handlerRef: 'goal_reconcile:reconcile',
      kind: 'goal_reconcile',
      args: {
        state,
        candidateDigest,
        usage: { iterations: 1, dispatches: 1, elapsedMs: 10 },
        observation: goalObservation(revision.environmentProfileDigest!, candidateDigest),
      },
      stepConfig: {
        kind: 'goal_reconcile',
        contractDigest: revision.contractDigest,
        goalId: revision.goalId,
        goalRevision: revision.revision,
        repairEntry: 'repair',
      },
      resultContract: 'result',
    }))).resolves.toMatchObject({
      reconcile: {
        phase: 'terminal',
        stopReason: 'converged',
        candidateDigest,
      },
    });
  });
});

function stepInput(
  handlersDigest: string,
  override: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    definitionRef: {
      definitionId: 'fixture',
      manifestDigest: 'manifest',
      handlersDigest,
    },
    handlersDigest,
    runId: 'run-1',
    operationRef: 'run-1:operation',
    identity,
    ...override,
  });
}

function createStreamingFailureFixture(
  partialOnFailure: 'discard' | 'expose-incomplete',
) {
  return createWorkflow<unknown, { readonly count: number }>({
    definitionId: `worker-stream-failure-${partialOnFailure}`,
    inputSchema: { type: 'object' },
    stateSchema,
  }).addStreamingStep(
    'stream',
    async (_state, _context, stream) => {
      await stream.emit('partial');
      throw new Error('stream failed');
    },
    {
      partialOnFailure,
      finalResultSchema: stateSchema,
    },
  ).compile();
}

function failureInput(
  fixture: ReturnType<typeof createStreamingFailureFixture>,
  partialOnFailure: 'discard' | 'expose-incomplete',
): Readonly<Record<string, unknown>> {
  return stepInput(fixture.manifest.handlersDigest, {
    nodeId: 'stream',
    handlerRef: 'stream:stream',
    kind: 'streaming',
    args: { count: 1 },
    stepConfig: {
      streaming: {
        delivery: 'hybrid',
        partialOnFailure,
        finalResultSchema: stateSchema,
        handlerRef: 'stream:stream',
        attempt: 1,
        seq: 1,
      },
    },
    stateSchema,
    resultContract: 'delta',
  });
}

function goalContract(): GoalContract {
  const environmentProfile = {
    schemaVersion: 1,
    baseCommit: 'b'.repeat(40),
    containerImageDigest: `sha256:${'c'.repeat(64)}`,
    resourceLimits: {
      cpu: '1',
      memory: '1Gi',
      disk: '1Gi',
      wallClockTtlMs: 30_000,
    },
    networkPolicy: 'none',
    setupCommands: [],
  };
  return {
    schemaVersion: 1,
    goalId: 'goal-worker',
    tenantId: 'tenant-a',
    title: 'Worker goal',
    desiredOutcome: 'All checks pass',
    target: {
      entityRef: 'component:default/example',
      repositoryUrl: 'https://example.invalid/repository.git',
      baseCommit: 'b'.repeat(40),
      allowedPaths: ['src'],
    },
    predicates: [{
      id: 'tests',
      description: 'Tests pass',
      provider: 'ci',
      configSchema: { type: 'object' },
      role: 'acceptance',
      visibility: 'worker',
    }],
    verifierPins: [{ provider: 'ci', version: '1' }],
    environmentProfile: {
      ...environmentProfile,
      profileDigest: sha256Hex(canonicalJsonStringify(environmentProfile)),
    },
    budgets: {
      maxIterations: 2,
      maxDispatches: 2,
      maxElapsedMs: 60_000,
      maxCost: { amountMicros: '100', currency: 'USD' },
      stuckWindow: 2,
    },
  };
}

function goalObservation(
  environmentProfileDigest: string,
  candidateDigest: string,
): GoalObservationVector {
  const evidenceRef: ArtifactRef = {
    sha256: 'a'.repeat(64),
    byteLength: 1,
    tenantRef: 'tenant-a',
    runId: 'run-1',
    contentType: 'application/json',
  };
  const observedAt = '2026-12-13T00:00:00.000Z';
  return {
    candidateDigest,
    environmentProfileDigest,
    observedAt,
    verdicts: [{
      predicateId: 'tests',
      verdict: 'pass',
      summary: 'passed',
      score: 100,
      candidateDigest,
      verifierVersion: '1',
      environmentProfileDigest,
      observedAt,
      evidenceRef,
    }],
  };
}
