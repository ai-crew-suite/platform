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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { CooldownRegistry, createModelUsage } from '@ai-crew-suite/reasoning-core';
import type {
  ModelRequest,
  ModelResponse,
} from '@ai-crew-suite/reasoning-core';
import type {
  BudgetLimits,
  FinOpsLedgerStore,
  FinOpsSettlement,
  Money,
  ReservationRequest,
  SettlementResult,
  UsageSummary,
} from '@ai-crew-suite/workflow-core';
import { jsonSchema } from 'ai';
import type { LanguageModel, ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { AiModelExecutor } from '../index.js';
import type {
  InferenceRuntime,
  ModelDispatchAccounting,
  ModelExecutorOptions,
  ModelFailure,
  ResolvedModelTarget,
} from '../index.js';

class FakeClock {
  now = 1_000;

  nowMs(): number {
    return this.now;
  }

  nowIso(): string {
    return new Date(this.now).toISOString();
  }
}

class FakeLedger implements FinOpsLedgerStore {
  readonly reservations: ReservationRequest[] = [];
  readonly settlements: FinOpsSettlement[] = [];

  async reserveMany(
    _limits: BudgetLimits,
    requests: readonly ReservationRequest[],
  ): Promise<readonly ReservationRequest[]> {
    this.reservations.push(...requests);
    return requests;
  }

  async settle(settlement: FinOpsSettlement): Promise<SettlementResult> {
    this.settlements.push(settlement);
    return { outcome: 'settled', settlementId: settlement.settlementId };
  }

  async release(): Promise<boolean> {
    return true;
  }

  async getUsageSummary(
    scopeTenantRef: string,
    logicalRunId: string,
  ): Promise<UsageSummary> {
    const unknownCount = this.settlements.filter(
      settlement => settlement.usage.status === 'UNKNOWN',
    ).length;
    return {
      tenantRef: scopeTenantRef,
      logicalRunId,
      settledCost: null,
      knownSettledCost: { amountMicros: '0', currency: 'USD' },
      totalTokens: null,
      settledSteps: this.settlements.length,
      unknownUsage: { present: unknownCount > 0, count: unknownCount },
    };
  }
}

const tenantRef = createTenantRef('tenant-model-test');
const limits: BudgetLimits = {
  maxSpend: { amountMicros: '100000', currency: 'USD' },
  maxTotalTokens: 10_000,
  maxSteps: 10,
  maxWallClockMs: 60_000,
  maxFanOutWidth: 10,
  maxConcurrentCalls: 8,
  maxTotalAttempts: 100,
};
const zeroCost: Money = { amountMicros: '0', currency: 'USD' };
const cost: Money = { amountMicros: '5', currency: 'USD' };

const baseRequest: ModelRequest = {
  runId: 'run-model-test',
  logicalRunId: 'logical-run-test',
  stepId: 'step-1',
  logicalAttemptId: 'attempt-1',
  callOrdinal: 1,
  tenantRef,
  identity: {
    identityVersion: 1,
    tenantRef,
    initiator: { kind: 'user', entityRef: 'user:default/tester' },
    connectionBindings: [],
  },
  logicalModel: { profileId: 'reasoning' },
  messages: [{ role: 'user', content: 'CANARY_PROMPT_DO_NOT_EXPORT' }],
  dataSensitivity: 'confidential',
  promptVersion: 'prompt-v1',
};

function target(
  endpointId: string,
  overrides: Partial<ResolvedModelTarget> = {},
): ResolvedModelTarget {
  return {
    alias: 'reasoning',
    endpointId,
    credentialProfileId: `${endpointId}-profile`,
    provider: 'provider-stub',
    modelId: `model-${endpointId}`,
    maximumSensitivity: 'restricted',
    tenantRef,
    enabled: true,
    model: {} as LanguageModel,
    ...overrides,
  };
}

function makeExecutor(
  overrides: Partial<ModelExecutorOptions> = {},
  runtimeOverrides: Partial<InferenceRuntime> = {},
) {
  const ledger = new FakeLedger();
  const clock = new FakeClock();
  const targets = overrides.resolver === undefined
    ? [target('endpoint-a')]
    : undefined;
  const baseRuntime: InferenceRuntime = {
    async generate() {
      return {
        text: 'safe output',
        toolCalls: [],
        usage: createModelUsage({
          inputTokens: 5,
          outputTokens: 3,
          totalTokens: 8,
          costMicros: '5',
          currency: 'USD',
        }),
      };
    },
    async *stream() {
      yield {
        text: 'safe stream',
        toolCalls: [],
        usage: createModelUsage(undefined),
      };
    },
    async embed() {
      return [[0.1, 0.2]];
    },
  };
  const options: ModelExecutorOptions = {
    resolver: overrides.resolver ?? {
      async resolveCandidates() {
        return targets ?? [];
      },
    },
    redaction: overrides.redaction ?? {
      mode: 'STRICT_REDACT',
      async redactRequest(request) {
        return request;
      },
      async redactResponse(value) {
        return value;
      },
      async redactEmbeddingInputs(values) {
        return values;
      },
    },
    ledger: overrides.ledger ?? ledger,
    accounting: overrides.accounting ?? {
      createDispatch(
        request,
        _resolvedTarget,
        candidateOrdinal,
      ): ModelDispatchAccounting {
        const reservationId = `dispatch-${candidateOrdinal}`;
        return {
          limits,
          reservation: {
            tenantRef: request.tenantRef,
            logicalRunId: request.logicalRunId ?? 'missing-logical-run',
            reservationId,
            estimatedCost: zeroCost,
            maxTokens: 1_000,
            steps: 1,
            elapsedWallClockMs: 0,
            fanOutWidth: 1,
            concurrentCalls: 1,
            attempts: 1,
          },
          settlementId: `settlement-${candidateOrdinal}`,
          maxUnknownUsageCalls: 10,
          estimateCost: () => cost,
        };
      },
    },
    spanRedaction: overrides.spanRedaction ?? {
      mode: 'STRICT_REDACT',
      redact(attributes) {
        return Object.fromEntries(
          Object.entries(attributes).filter(([, value]) =>
            typeof value !== 'string' || !value.includes('CANARY'),
          ),
        );
      },
    },
    cooldowns: overrides.cooldowns ?? new CooldownRegistry(clock),
    inCallCandidateLimit: overrides.inCallCandidateLimit ?? 2,
    classifyFailure: overrides.classifyFailure ?? (() => ({ kind: 'terminal' })),
    ...(overrides.eligibilityPolicy === undefined
      ? {}
      : { eligibilityPolicy: overrides.eligibilityPolicy }),
    runtime: {
      ...baseRuntime,
      ...runtimeOverrides,
    },
  };
  return { executor: new AiModelExecutor(options), ledger, options };
}

describe(
  'W03 model adapter execution (REQ-022, REQ-024, REQ-032, REQ-300, REQ-301, REQ-313, REQ-320, REQ-321, REQ-322, REQ-323, REQ-324)',
  () => {
  it('meters known usage and preserves canonical tool descriptors (REQ-300, REQ-313, REQ-321)', async () => {
    const canonicalTools: ToolSet = {};
    let toolsSeen: ToolSet | undefined;
    const { executor, ledger } = makeExecutor({}, {
      async generate(_model, request) {
        toolsSeen = request.tools;
        return {
          text: 'safe output',
          toolCalls: [],
          usage: createModelUsage({
            inputTokens: 5,
            outputTokens: 3,
            totalTokens: 8,
            costMicros: '5',
            currency: 'USD',
          }),
        };
      },
      },
    );
    const response = await executor.generate({
      ...baseRequest,
      tools: canonicalTools,
    });
    expect(response.usage.totalTokens).toBe(8);
    expect(toolsSeen).toBe(canonicalTools);
    expect(ledger.reservations).toHaveLength(1);
    expect(ledger.settlements[0]?.usage).toEqual({
      status: 'REPORTED',
      inputTokens: 5,
      outputTokens: 3,
      estimatedCost: cost,
    });
  });

  it('rejects inline tool execution before reservation or provider dispatch (REQ-300)', async () => {
    let providerCalls = 0;
    const { executor, ledger } = makeExecutor({}, {
      async generate() {
        providerCalls += 1;
        return {
          text: 'must not run',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    const tools: ToolSet = {
      read: {
        description: 'Read data',
        inputSchema: jsonSchema({
          type: 'object',
          properties: { key: { type: 'string' } },
          required: ['key'],
        }),
        execute: async () => 'inline side effect',
      },
    };
    await expect(executor.generate({
      ...baseRequest,
      tools,
    })).rejects.toThrow(/may only propose tools/i);
    expect(providerCalls).toBe(0);
    expect(ledger.reservations).toHaveLength(0);
  });

  it('redirects a dependency failure once and cools only the failed endpoint (REQ-301, REQ-321)', async () => {
    const clock = new FakeClock();
    const cooldowns = new CooldownRegistry(clock);
    const targets = [target('endpoint-a'), target('endpoint-b')];
    const targetModelA = targets[0]!.model;
    let providerCalls = 0;
    const { executor, ledger } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      cooldowns,
      classifyFailure(error): ModelFailure {
        return error instanceof Error && error.message === 'temporary outage'
          ? { kind: 'dependency', retryAfterMs: 5_000 }
          : { kind: 'terminal' };
      },
    }, {
      async generate(model) {
        providerCalls += 1;
        if (model === targetModelA) {
          throw new Error('temporary outage');
        }
        return {
          text: 'fallback',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    const response = await executor.generate(baseRequest);
    expect(response.text).toBe('fallback');
    expect(providerCalls).toBe(2);
    expect(cooldowns.remainingMs(CooldownRegistry.key(
      'endpoint-a',
      'endpoint-a-profile',
    ))).toBe(15_000);
    expect(ledger.settlements).toHaveLength(2);
  });

  it('fails over a buffered stream before any response is emitted (REQ-301, REQ-323)', async () => {
    const clock = new FakeClock();
    const cooldowns = new CooldownRegistry(clock);
    const targets = [target('stream-a'), target('stream-b')];
    const targetModelA = targets[0]!.model;
    let providerCalls = 0;
    const { executor, ledger } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      cooldowns,
      classifyFailure(error): ModelFailure {
        return error instanceof Error && error.message === 'stream outage'
          ? { kind: 'dependency' }
          : { kind: 'terminal' };
      },
    }, {
      async *stream(model) {
        providerCalls += 1;
        if (model === targetModelA) {
          throw new Error('stream outage');
        }
        yield {
          text: 'fallback stream',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    const responses: ModelResponse[] = [];
    for await (const response of executor.stream(baseRequest)) {
      responses.push(response);
    }
    expect(responses.map(response => response.text)).toEqual(['fallback stream']);
    expect(providerCalls).toBe(2);
    expect(ledger.settlements).toHaveLength(2);
    expect(cooldowns.remainingMs(CooldownRegistry.key(
      'stream-a',
      'stream-a-profile',
    ))).toBe(15_000);
  });

  it('does not cool endpoints for principal-auth failures or policy denials (REQ-301)', async () => {
    const clock = new FakeClock();
    const cooldowns = new CooldownRegistry(clock);
    for (const kind of ['principal_auth', 'policy_denied'] as const) {
      const { executor } = makeExecutor({
        cooldowns,
        classifyFailure: () => ({ kind }),
      }, {
        async generate() {
          throw new Error(kind);
        },
      });
      await expect(executor.generate(baseRequest)).rejects.toThrow(kind);
      expect(cooldowns.remainingMs(CooldownRegistry.key(
        'endpoint-a',
        'endpoint-a-profile',
      ))).toBe(0);
    }
  });

  it('rejects spoofed tenants and sensitivity-ineligible model targets (REQ-301)', async () => {
    let providerCalls = 0;
    const { executor } = makeExecutor({}, {
      async generate() {
        providerCalls += 1;
        return {
          text: 'unexpected',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    const spoofedTenant = createTenantRef('tenant-spoofed');
    await expect(executor.generate({
      ...baseRequest,
      identity: { ...baseRequest.identity, tenantRef: spoofedTenant },
    })).rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
    expect(providerCalls).toBe(0);

    const lowSensitivity = target('public-only', { maximumSensitivity: 'public' });
    const restrictedExecutor = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return [lowSensitivity];
        },
      },
    }).executor;
    await expect(restrictedExecutor.generate({
      ...baseRequest,
      dataSensitivity: 'restricted',
    })).rejects.toMatchObject({ code: 'NO_ELIGIBLE_MODEL' });
  });

  it('honors an established-endpoint pin without using another fallback (REQ-301)', async () => {
    const targets = [
      target('unrelated'),
      target('pinned', { model: 'pinned-model' }),
    ];
    let dispatchedModel: LanguageModel | undefined;
    const { executor } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      eligibilityPolicy: { establishedEndpointId: 'pinned' },
    }, {
      async generate(model) {
        dispatchedModel = model;
        return {
          text: 'pinned response',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    expect((await executor.generate(baseRequest)).text).toBe('pinned response');
    expect(dispatchedModel).toBe(targets[1]?.model);
  });

  it('rotates a rejected platform credential profile without cooling it (REQ-301)', async () => {
    const cooldowns = new CooldownRegistry(new FakeClock());
    const targets = [target('profile-a'), target('profile-b')];
    let calls = 0;
    const { executor } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      cooldowns,
      classifyFailure(error): ModelFailure {
        return error instanceof Error && error.message === 'profile expired'
          ? { kind: 'platform_profile_auth' }
          : { kind: 'terminal' };
      },
    }, {
      async generate(model) {
        calls += 1;
        if (model === targets[0]?.model) throw new Error('profile expired');
        return {
          text: 'recovered with approved profile',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    expect((await executor.generate(baseRequest)).text)
      .toBe('recovered with approved profile');
    expect(calls).toBe(2);
    expect(cooldowns.remainingMs(CooldownRegistry.key(
      'profile-a',
      'profile-a-profile',
    ))).toBe(0);
  });

  it('does not redispatch an already-cancelled generation (REQ-324)', async () => {
    const controller = new AbortController();
    controller.abort();
    let providerCalls = 0;
    const { executor } = makeExecutor({}, {
      async generate() {
        providerCalls += 1;
        return {
          text: 'must not run',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    await expect(executor.generate({
      ...baseRequest,
      signal: controller.signal,
    })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(providerCalls).toBe(0);
  });

  it('does not fail over after cancellation during an upstream call (REQ-324)', async () => {
    const controller = new AbortController();
    const targets = [target('cancelled-a'), target('cancelled-b')];
    let providerCalls = 0;
    const { executor, ledger } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      classifyFailure: () => ({ kind: 'cancelled' }),
    }, {
      async generate(_model, request) {
        providerCalls += 1;
        expect(request.signal?.aborted).toBe(false);
        controller.abort();
        throw new Error('upstream aborted');
      },
    });
    await expect(executor.generate({
      ...baseRequest,
      signal: controller.signal,
    })).rejects.toThrow('upstream aborted');
    expect(providerCalls).toBe(1);
    expect(ledger.settlements[0]?.usage.status).toBe('UNKNOWN');
  });

  it('records unknown usage and blocks dispatch at the run allowance (REQ-321)', async () => {
    let calls = 0;
    const { executor, ledger, options } = makeExecutor({
      accounting: {
        createDispatch(request, _target, ordinal) {
          return {
            limits,
            reservation: {
              tenantRef: request.tenantRef,
              logicalRunId: 'logical-run-test',
              reservationId: `unknown-${ordinal}`,
              estimatedCost: zeroCost,
              maxTokens: 1_000,
              steps: 1,
              elapsedWallClockMs: 0,
              fanOutWidth: 1,
              concurrentCalls: 1,
              attempts: 1,
            },
            settlementId: `unknown-settlement-${ordinal}`,
            maxUnknownUsageCalls: 1,
            estimateCost: () => undefined,
          };
        },
      },
    }, {
      async generate() {
        calls += 1;
        return {
          text: 'unknown',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    await executor.generate(baseRequest);
    expect(ledger.settlements[0]?.usage.status).toBe('UNKNOWN');
    await expect(executor.generate(baseRequest)).rejects.toMatchObject({
      code: 'FINOPS_UNKNOWN_USAGE_LIMIT',
    });
    expect(calls).toBe(1);
    expect(options.ledger).toBe(ledger);
  });

  it('keeps already-settled rate-card snapshots unchanged (REQ-032)', async () => {
    let activeRate = '7';
    const { executor, ledger } = makeExecutor({
      accounting: {
        createDispatch(request, _target, ordinal) {
          return {
            limits,
            reservation: {
              tenantRef: request.tenantRef,
              logicalRunId: request.logicalRunId ?? 'missing-logical-run',
              reservationId: `rate-${request.callOrdinal ?? ordinal}`,
              estimatedCost: zeroCost,
              maxTokens: 1_000,
              steps: 1,
              elapsedWallClockMs: 0,
              fanOutWidth: 1,
              concurrentCalls: 1,
              attempts: 1,
            },
            settlementId: `rate-settlement-${request.callOrdinal ?? ordinal}`,
            maxUnknownUsageCalls: 10,
            estimateCost: () => ({ amountMicros: activeRate, currency: 'USD' }),
          };
        },
      },
    });
    await executor.generate(baseRequest);
    activeRate = '11';
    await executor.generate({ ...baseRequest, callOrdinal: 2 });
    expect(ledger.settlements.map(settlement => settlement.usage.estimatedCost?.amountMicros))
      .toEqual(['7', '11']);
  });

  it('redacts OTel GenAI attributes before they reach the span API (REQ-022, REQ-024)', async () => {
    const spanInputs: Readonly<Record<string, string | number | boolean | string[]>>[] = [];
    const { executor } = makeExecutor({
      spanRedaction: {
        mode: 'STRICT_REDACT',
        redact(attributes) {
          spanInputs.push(attributes);
          return Object.fromEntries(
            Object.entries(attributes).filter(([, value]) =>
              typeof value !== 'string' || !value.includes('CANARY'),
            ),
          );
        },
      },
      redaction: {
        mode: 'STRICT_REDACT',
        async redactRequest(request) {
          return request;
        },
        async redactResponse(value) {
          return value;
        },
        async redactEmbeddingInputs(values) {
          return values;
        },
      },
    });
    const response = await executor.generate(baseRequest);
    expect(response.traceId).toBeDefined();
    expect(JSON.stringify(spanInputs)).not.toContain('CANARY_PROMPT_DO_NOT_EXPORT');
    expect(spanInputs.some(attributes =>
      attributes['gen_ai.operation.name'] === 'invoke_agent',
    )).toBe(true);
    const chatAttributes = spanInputs.find(attributes =>
      attributes['gen_ai.system'] === 'provider-stub',
    );
    expect(chatAttributes).toBeDefined();
    expect(chatAttributes?.['gen_ai.request.model']).toBe('model-endpoint-a');
    expect(chatAttributes?.['gen_ai.prompt.version']).toBe('prompt-v1');
  });

  it('does not invent zero token counts for embedding usage (REQ-321)', async () => {
    const embeddingTarget = target('endpoint-embed', {
      embeddingModel: {} as NonNullable<ResolvedModelTarget['embeddingModel']>,
    });
    const { executor, ledger } = makeExecutor({
      resolver: {
        async resolveCandidates() {
          return [embeddingTarget];
        },
      },
    });
    await executor.embed({ ...baseRequest, values: ['hello'] });
    expect(ledger.settlements[0]?.usage.status).toBe('UNKNOWN');
    expect(ledger.settlements[0]?.usage.inputTokens).toBeNull();
  });

  it('does not fall back to a generation model when no embedding target is eligible (REQ-322)', async () => {
    const { executor, ledger } = makeExecutor();
    await expect(executor.embed({
      ...baseRequest,
      values: ['hello'],
    })).rejects.toMatchObject({ code: 'NO_ELIGIBLE_MODEL' });
    expect(ledger.reservations).toHaveLength(0);
  });

  it('applies strict redaction before provider egress and response return (REQ-320)', async () => {
    let providerInput: ModelRequest | undefined;
    const { executor } = makeExecutor({
      redaction: {
        mode: 'STRICT_REDACT',
        async redactRequest(request) {
          return {
            ...request,
            messages: [{ role: 'user', content: '[REDACTED]' }],
          };
        },
        async redactResponse(value) {
          return typeof value === 'string'
            ? value.replace('CANARY', '[REDACTED]')
            : value;
        },
        async redactEmbeddingInputs(values) {
          return values.map(value => value.replace('CANARY', '[REDACTED]'));
        },
      },
    }, {
      async generate(_model, request) {
        providerInput = request;
        return {
          text: 'CANARY_RESPONSE',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
    });
    const response = await executor.generate(baseRequest);
    expect(JSON.stringify(providerInput?.messages)).not.toContain('CANARY_PROMPT');
    expect(response.text).toBe('[REDACTED]_RESPONSE');
  });
});
