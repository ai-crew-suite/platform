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
import {
  createTenantRef,
  createWorkflow,
} from '@ai-crew-suite/workflow-core';
import type {
  JsonObject,
  JsonSchema,
  RunEventEnvelope,
  RunIdentity,
  RunStore,
} from '@ai-crew-suite/workflow-core';
import type {
  AssembledPromptContext,
} from '@ai-crew-suite/plugin-prompt-context-common';
import {
  createWorkerActivities,
  resolvePromptContextSources,
  transformWorkerAuthorEvent,
} from '../main.js';

const identity: RunIdentity = {
  identityVersion: 1,
  tenantRef: createTenantRef('tenant-a'),
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};
const stateSchema: JsonSchema = {
  type: 'object',
  properties: {
    count: { type: 'number' },
  },
  required: ['count'],
  additionalProperties: false,
};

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
  name: string,
): (input: Readonly<Record<string, unknown>>) => Promise<unknown> {
  const operation = Reflect.get(activities, name);
  if (typeof operation !== 'function') {
    throw new TypeError(`Worker activity ${name} is unavailable`);
  }
  return async input => await Promise.resolve(
    Reflect.apply(operation, undefined, [input]),
  );
}

describe('execution worker Track 4 runtime wiring', () => {
  it('resolves only credential-free primitive prompt-context placeholders', () => {
    const args = Object.freeze({
      input: Object.freeze({
        entityRef: 'component:default/payments-api',
        missing: undefined,
      }),
    });

    expect(resolvePromptContextSources([{
      kind: 'catalog',
      sourceId: '{{input.entityRef}}',
    }], args)).toEqual([{
      kind: 'catalog',
      sourceId: 'component:default/payments-api',
      sourceRevision: 'latest',
      required: false,
      maxChars: 16_000,
    }]);
    expect(resolvePromptContextSources([{
      kind: 'techdocs',
      sourceId: '{{input.optional}}',
    }], args)).toEqual([]);
    expect(() => resolvePromptContextSources([{
      kind: 'catalog',
      sourceId: '{{input.optional}}',
      required: true,
    }], args)).toThrow('PROMPT_CONTEXT_PLACEHOLDER_MISSING');
    expect(() => resolvePromptContextSources([{
      kind: 'catalog',
      sourceId: '{{input}}',
      required: true,
    }], args)).toThrow('PROMPT_CONTEXT_PLACEHOLDER_NON_STRING');
    expect(() => resolvePromptContextSources([{
      kind: 'catalog',
      sourceId: '{{access_token}}',
      required: true,
    }], { access_token: 'opaque-value' })).toThrow(
      'PROMPT_CONTEXT_PLACEHOLDER_UNSAFE',
    );
  });

  it('persists canonical step lifecycle events with execution scope', async () => {
    const appended: Array<Omit<RunEventEnvelope, 'seq'>> = [];
    const appendNextEvent = vi.fn(async (
      event: Omit<RunEventEnvelope, 'seq'>,
    ): Promise<RunEventEnvelope> => {
      appended.push(event);
      return { ...event, seq: appended.length };
    });
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-events',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('increment', state => ({ count: state.count + 1 })).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      runStore: testRunStore({ appendNextEvent }),
    }), 'executeStepActivity');

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-events',
      nodeId: 'increment',
      handlerRef: 'author:increment',
      operationRef: 'run-events:increment',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).resolves.toEqual({ count: 2 });

    expect(appended.map(event => event.type)).toEqual([
      'step.started',
      'step.completed',
    ]);
    expect(appended).toEqual([
      expect.objectContaining({
        eventVersion: 1,
        tenantRef: 'tenant-a',
        runId: 'run-events',
        logicalRunId: 'run-events',
        occurrenceId: 'run-events:increment',
        stepId: 'increment',
        category: 'step',
      }),
      expect.objectContaining({
        tenantRef: 'tenant-a',
        runId: 'run-events',
        occurrenceId: 'run-events:increment',
        stepId: 'increment',
        category: 'step',
      }),
    ]);
  });

  it('persists redacted step failure classification and rethrows the failure', async () => {
    const appendNextEvent = vi.fn(async (
      event: Omit<RunEventEnvelope, 'seq'>,
    ): Promise<RunEventEnvelope> => ({ ...event, seq: 1 }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-event-failure',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('fail', () => {
      throw new Error('password=hunter2');
    }).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      runStore: testRunStore({ appendNextEvent }),
    }), 'executeStepActivity');

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-failure',
      nodeId: 'fail',
      handlerRef: 'author:fail',
      operationRef: 'run-failure:fail',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).rejects.toThrow('password=hunter2');

    expect(appendNextEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'step.started',
      'step.failed',
    ]);
    expect(appendNextEvent.mock.calls.at(-1)?.[0].payload).toEqual({
      errorType: 'Error',
    });
    expect(JSON.stringify(appendNextEvent.mock.calls)).not.toContain('hunter2');
  });

  it('executes cleanly when a RunStore has no appendNextEvent implementation', async () => {
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-events-unbound',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('increment', state => ({ count: state.count + 1 })).compile();
    const execute = workerActivity(
      createWorkerActivities(fixture),
      'executeStepActivity',
    );

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-unbound',
      nodeId: 'increment',
      handlerRef: 'author:increment',
      operationRef: 'run-unbound:increment',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).resolves.toEqual({ count: 2 });
  });

  it('executes frozen state and schema-validated deltas through ordered extension hooks', async () => {
    const order: string[] = [];
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-hooks',
      inputSchema: { type: 'object' },
      stateSchema,
    })
      .addStep('increment', {
        handler: state => {
          order.push('handler');
          expect(Object.isFrozen(state)).toBe(true);
          expect(Reflect.set(state, 'count', 9)).toBe(false);
          return { count: state.count + 1 };
        },
      })
      .extend({
        name: 'first',
        version: '1.0.0',
        execution: {
          wrapStep: async (_context, next) => {
            order.push('first:before');
            const result = await next();
            order.push('first:after');
            return result;
          },
        },
      })
      .extend({
        name: 'second',
        version: '1.0.0',
        execution: {
          wrapStep: async (_context, next) => {
            order.push('second:before');
            const result = await next();
            order.push('second:after');
            return result;
          },
        },
      })
      .compile();
    const execute = workerActivity(
      createWorkerActivities(fixture),
      'executeStepActivity',
    );

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-1',
      nodeId: 'increment',
      handlerRef: 'author:increment',
      operationRef: 'run-1:increment',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).resolves.toEqual({ count: 2 });
    expect(order).toEqual([
      'first:before',
      'second:before',
      'handler',
      'second:after',
      'first:after',
    ]);

    const rejectInvalidDelta = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-invalid-delta',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('invalid', {
      // @ts-expect-error Deliberately violates the declared step state contract.
      handler: () => ({ unexpected: true }),
    }).compile();
    const invalidActivity = workerActivity(
      createWorkerActivities(rejectInvalidDelta),
      'executeStepActivity',
    );
    await expect(invalidActivity({
      definitionRef: {
        definitionId: rejectInvalidDelta.manifest.definitionId,
        manifestDigest: rejectInvalidDelta.manifest.manifestDigest,
        handlersDigest: rejectInvalidDelta.manifest.handlersDigest,
      },
      handlersDigest: rejectInvalidDelta.manifest.handlersDigest,
      runId: 'run-2',
      nodeId: 'invalid',
      handlerRef: 'author:invalid',
      operationRef: 'run-2:invalid',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).rejects.toMatchObject({ message: 'STATE_CONTRACT_VIOLATION' });
  });

  it('fails closed when a handler invokes an unbound AgentContext model', async () => {
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-unbound-context',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('model', {
      handler: async (state, context) => {
        await context.model.invoke({ prompt: 'hello' });
        return { count: state.count };
      },
    }).compile();
    const execute = workerActivity(
      createWorkerActivities(fixture),
      'executeStepActivity',
    );

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-context',
      nodeId: 'model',
      handlerRef: 'author:model',
      operationRef: 'run-context:model',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).rejects.toThrow('model port is not bound');
  });

  it('dispatches capability nodes through the bound governed Activity port', async () => {
    const dispatch = vi.fn(async () => ({ count: 2 }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-capability',
      inputSchema: { type: 'object' },
      stateSchema,
      requiredCapabilities: ['synthetic.read'],
    }).addStep('read', {
      kind: 'capability',
      capability: 'synthetic.read',
    }).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      agentContext: {
        capability: { dispatch },
      },
    }), 'executeStepActivity');

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-capability',
      nodeId: 'read',
      handlerRef: 'capability:read',
      kind: 'capability',
      capability: 'synthetic.read',
      operationRef: 'run-capability:read',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).resolves.toEqual({ count: 2 });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      capability: 'synthetic.read',
      count: 1,
      identity: {
        tenantId: 'tenant-a',
        principalId: 'user:default/alice',
        runId: 'run-capability',
      },
    }));
  });

  it('assembles declared and attached context for rendered reasoning invocation', async () => {
    interface ReasoningState {
      readonly count: number;
      readonly input: { readonly entityRef: string };
    }
    const reasoningSchema: JsonSchema = {
      type: 'object',
      properties: {
        count: { type: 'number' },
        input: {
          type: 'object',
          properties: { entityRef: { type: 'string' } },
          required: ['entityRef'],
        },
      },
      required: ['count', 'input'],
    };
    const fixture = createWorkflow<unknown, ReasoningState>({
      definitionId: 'worker-reasoning-prompt-context',
      inputSchema: { type: 'object' },
      stateSchema: reasoningSchema,
    }).addStep('reason', {
      kind: 'reasoning',
      reasoning: {
        systemPrompt: 'Review the component.',
        taskPrompt: 'Summarize the retrieved evidence.',
      },
      promptContext: {
        sources: [{
          kind: 'catalog',
          sourceId: '{{input.entityRef}}',
          required: true,
          maxChars: 4_000,
        }],
        totalBudgetChars: 8_000,
      },
    }).compile();
    const assembled: AssembledPromptContext = {
      projectionVersion: 1,
      tenantId: 'tenant-a',
      runId: 'run-reasoning',
      turnId: 'turn-1',
      records: [{
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        kind: 'catalog',
        text: 'payments owns invoices',
        required: true,
        omittedRanges: [],
        attachmentCompleteness: {
          expected: 0,
          loaded: 0,
          complete: true,
        },
      }],
      provenance: [{
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        kind: 'catalog',
      }],
      degradation: 'none',
      omissions: [],
      attachmentCompleteness: {
        expected: 0,
        loaded: 0,
        complete: true,
      },
    };
    const assemble = vi.fn(async () => assembled);
    const invoke = vi.fn(async () => ({ count: 2 }));
    const promptContext = fixture.manifest.graphIR.nodes[0]?.config?.[
      'promptContext'
    ];
    if (
      promptContext === null ||
      typeof promptContext !== 'object' ||
      !('sources' in promptContext)
    ) {
      throw new Error('promptContext fixture is missing');
    }
    const execute = workerActivity(createWorkerActivities(fixture, {
      promptContext: { assemble },
      agentContext: {
        model: { invoke },
      },
    }), 'executeStepActivity');

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-reasoning',
      turnId: 'turn-1',
      nodeId: 'reason',
      handlerRef: 'reasoning:reason',
      kind: 'reasoning',
      reasoning: {
        systemPrompt: 'Review the component.',
        taskPrompt: 'Summarize the retrieved evidence.',
      },
      promptContext,
      contextSources: [{
        kind: 'catalog',
        sourceId: 'component:default/payments-api',
      }],
      operationRef: 'run-reasoning:reason:0',
      identity,
      args: {
        count: 1,
        input: { entityRef: 'component:default/payments-api' },
      },
      stateSchema: reasoningSchema,
      resultContract: 'delta',
    })).resolves.toEqual({
      count: 2,
      input: { entityRef: 'component:default/payments-api' },
    });

    expect(assemble).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      runId: 'run-reasoning',
      turnId: 'turn-1',
      sources: [{
        kind: 'catalog',
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        required: true,
        maxChars: 4_000,
      }],
      totalBudgetChars: 8_000,
      requireCompleteEvidence: false,
    });
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
      systemPrompt: expect.stringContaining('Review the component.'),
      volatileSuffix: expect.stringContaining('payments owns invoices'),
    }));
  });

  it('fails closed when a required prompt-context source has no bound client', async () => {
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-required-prompt-context',
      inputSchema: { type: 'object' },
      stateSchema,
    }).addStep('reason', {
      kind: 'reasoning',
      promptContext: {
        sources: [{
          kind: 'catalog',
          sourceId: 'component:default/payments-api',
          required: true,
        }],
      },
    }).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      agentContext: {
        model: { invoke: async () => ({ count: 2 }) },
      },
    }), 'executeStepActivity');

    await expect(execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-required-context',
      nodeId: 'reason',
      handlerRef: 'reasoning:reason',
      kind: 'reasoning',
      promptContext: fixture.manifest.graphIR.nodes[0]?.config?.['promptContext'],
      operationRef: 'run-required-context:reason',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
    })).rejects.toMatchObject({ message: 'ACTIVITY_PORT_UNBOUND' });
  });

  it('deduplicates milestone writes and preserves author-only event transform ordering', async () => {
    const checkpoint = vi.fn(async () => ({
      tenantRef: 'tenant-a',
      runId: 'run-milestone',
      seq: 1,
      name: 'committed',
      recordedAt: '2026-01-01T00:00:00.000Z',
      schemaVersion: 1,
    }));
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-durable',
      inputSchema: { type: 'object' },
      stateSchema,
    })
      .checkpoint('committed', { count: 1 }, stateSchema)
      .extend({
        name: 'event-first',
        version: '1.0.0',
        events: {
          transformEvent: event => ({
            ...event,
            trace: `${String(event['trace'] ?? '')}a`,
          }),
        },
      })
      .extend({
        name: 'event-second',
        version: '1.0.0',
        events: {
          transformEvent: event => ({
            ...event,
            trace: `${String(event['trace'] ?? '')}b`,
          }),
        },
      })
      .compile();
    const activities = createWorkerActivities(fixture, {
      runStore: testRunStore({ checkpoint }),
    });
    const milestone = workerActivity(activities, 'checkpointMilestoneActivity');
    const request = {
      identity,
      runId: 'run-milestone',
      nodeId: 'checkpoint:committed',
      operationRef: 'run-milestone:checkpoint:committed',
      name: 'committed',
      data: { count: 1 },
      dataSchema: stateSchema,
    };
    await milestone(request);
    await milestone(request);
    expect(checkpoint).toHaveBeenCalledOnce();

    expect(transformWorkerAuthorEvent(fixture, {
      type: 'author.progress',
      trace: '',
    })).toEqual({
      type: 'author.progress',
      trace: 'ab',
    });
    expect(transformWorkerAuthorEvent(fixture, {
      type: 'platform.progress',
      trace: '',
    })).toEqual({
      type: 'platform.progress',
      trace: '',
    });
  });

  it('emits prompt and skill revision digests without raw prompt telemetry', async () => {
    const observer = vi.fn();
    const fixture = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'worker-provenance',
      inputSchema: { type: 'object' },
      stateSchema,
      promptPacks: [{
        packId: 'review-prompts',
        version: 7,
        templates: [{
          templateId: 'review',
          version: 3,
          mode: 'chat',
          inputSchema: { type: 'object' },
          skillRef: 'skills/review@sha256:abc',
          metadata: { visible: true } satisfies JsonObject,
        }],
      }],
    }).addStep('noop', {
      handler: state => ({ count: state.count }),
    }).compile();
    const execute = workerActivity(createWorkerActivities(fixture, {
      promptProvenanceObserver: observer,
    }), 'executeStepActivity');

    await execute({
      definitionRef: {
        definitionId: fixture.manifest.definitionId,
        manifestDigest: fixture.manifest.manifestDigest,
        handlersDigest: fixture.manifest.handlersDigest,
      },
      handlersDigest: fixture.manifest.handlersDigest,
      runId: 'run-provenance',
      nodeId: 'noop',
      handlerRef: 'author:noop',
      operationRef: 'run-provenance:noop',
      identity,
      args: { count: 1 },
      stateSchema,
      resultContract: 'delta',
      promptProvenance: fixture.manifest.promptProvenance,
    });

    expect(observer).toHaveBeenCalledOnce();
    const call = observer.mock.calls[0];
    if (call === undefined) throw new Error('observer was not called');
    const candidate: unknown = call[0];
    if (
      candidate === null ||
      typeof candidate !== 'object'
    ) {
      throw new Error('observer attributes are invalid');
    }
    const attributes = Object.fromEntries(
      Object.entries(candidate).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    expect(attributes['gen_ai.prompt.hash']).toMatch(/^sha256:/);
    expect(attributes['gen_ai.prompt.version']).toBe('review-prompts:7');
    expect(attributes['gen_ai.skill.digest']).toMatch(/^sha256:/);
    expect(JSON.stringify(attributes)).not.toContain('visible');
  });
});
