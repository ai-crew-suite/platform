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
    runtime: {
      ...baseRuntime,
      ...runtimeOverrides,
    },
  };
  return { executor: new AiModelExecutor(options), ledger, options };
}

describe('W03 model adapter execution', () => {
  it('meters and settles known provider usage without changing canonical tool descriptors', async () => {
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
    });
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

  it('redirects a dependency failure once and cools only the failed endpoint (ADR-014)', async () => {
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

  it('fails over a buffered stream before any response is emitted', async () => {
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

  it('does not place principal-auth failures or policy denials on cooldown', async () => {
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

  it('records unknown usage and blocks further dispatches at the run allowance', async () => {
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

  it('redacts OTel GenAI attributes before they reach the span API', async () => {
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
    const chatAttributes = spanInputs.find(attributes =>
      attributes['gen_ai.system'] === 'provider-stub',
    );
    expect(chatAttributes).toBeDefined();
    expect(chatAttributes?.['gen_ai.request.model']).toBe('model-endpoint-a');
    expect(chatAttributes?.['gen_ai.prompt.version']).toBe('prompt-v1');
  });

  it('does not invent zero token counts for embedding usage', async () => {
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
});
