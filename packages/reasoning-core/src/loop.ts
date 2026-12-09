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
import { z } from 'zod';
import type { BudgetLimits, Clock } from '@ai-crew-suite/workflow-core';
import type { ModelExecutor, ModelRequest, ModelResponse } from './model-contracts.js';
import { PlatformError } from '@ai-crew-suite/workflow-core';

/** Zod boundary for candidate memories emitted before a compaction boundary. */
export const MemoryFlushCandidateSchema = z.object({
  schemaVersion: z.literal(1),
  content: z.string().trim().min(1).max(20_000),
  sourceEventIds: z.array(z.string().trim().min(1).max(256)).max(100),
  sensitivity: z.enum(['public', 'internal', 'confidential', 'restricted']),
  status: z.literal('provisional'),
}).strict();

/** A validated, provisional memory suggestion; it is not a memory write. */
export type MemoryFlushCandidate = z.infer<typeof MemoryFlushCandidateSchema>;

/** Run-wide limits enforced independently from per-attempt model settings. */
export interface ReasoningRunBudget {
  readonly limits: Pick<
    BudgetLimits,
    'maxSteps' | 'maxTotalTokens' | 'maxWallClockMs'
  > & { readonly maxSpendMicros: bigint };
  readonly maxUnknownUsageCalls: number;
  readonly maxConcurrentReads?: number;
}

/** One requested tool action; its access class is resolved by platform policy. */
export interface ReasoningToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
}

/** Tool result is explicit, safe to retain, and never confused with success. */
export type ReasoningToolResult =
  | { readonly ok: true; readonly output: unknown }
  | {
      readonly ok: false;
      readonly retryable: boolean;
      readonly safeMessage: string;
    };

/** Every tool attempt is sent to canonical stores independently of prompt pruning. */
export interface ReasoningAttemptRecord {
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly attempt: number;
  readonly ok: boolean;
  readonly safeMessage?: string;
  readonly output?: unknown;
}

/** Callbacks separating model proposals, governed tool execution, and persistence. */
export interface ReasoningLoopDependencies {
  readonly modelExecutor: Pick<ModelExecutor, 'generate'>;
  readonly clock: Clock;
  readonly isReadOnlyTool: (toolName: string, args: unknown) => boolean;
  readonly executeTool: (
    call: ReasoningToolCall,
    args: unknown,
    attempt: number,
  ) => Promise<ReasoningToolResult>;
  readonly repairArguments: (
    call: ReasoningToolCall,
    safeValidationMessage: string,
    previousArgs: unknown,
    attempt: number,
  ) => Promise<unknown>;
  readonly persistAttempt: (record: ReasoningAttemptRecord) => Promise<void>;
  readonly auditAttempt: (record: ReasoningAttemptRecord) => Promise<void>;
}

/** One model/tool turn and its canonical prompt projection. */
export interface ReasoningLoopInput {
  readonly request: ModelRequest;
  readonly budget: ReasoningRunBudget;
  readonly initialMessages?: readonly unknown[];
}

/** Final output, active prompt projection, and canonical attempt count. */
export interface ReasoningLoopResult {
  readonly response: ModelResponse;
  readonly messages: readonly unknown[];
  readonly steps: number;
  readonly toolAttempts: number;
  readonly totalTokens: number;
  readonly unknownUsageCalls: number;
}

interface PromptEntry {
  readonly message: unknown;
  readonly callId?: string;
  readonly failed?: boolean;
}

function assertBudget(budget: ReasoningRunBudget): void {
  const { limits } = budget;
  if (
    !Number.isSafeInteger(limits.maxSteps) ||
    limits.maxSteps < 1 ||
    !Number.isSafeInteger(limits.maxTotalTokens) ||
    limits.maxTotalTokens < 0 ||
    !Number.isSafeInteger(limits.maxWallClockMs) ||
    limits.maxWallClockMs < 1 ||
    limits.maxSpendMicros < 0n ||
    !Number.isSafeInteger(budget.maxUnknownUsageCalls) ||
    budget.maxUnknownUsageCalls < 0
  ) {
    throw new TypeError('Reasoning run budgets must be finite non-negative limits');
  }
}

async function executeReadBatch(
  calls: readonly ReasoningToolCall[],
  execute: ReasoningLoopDependencies['executeTool'],
  readOnly: ReasoningLoopDependencies['isReadOnlyTool'],
  attempt: number,
  concurrency: number,
): Promise<readonly ReasoningToolResult[]> {
  const output: ReasoningToolResult[] = [];
  for (let offset = 0; offset < calls.length; offset += concurrency) {
    const batch = calls.slice(offset, offset + concurrency);
    const results = await Promise.all(batch.map(call => {
      if (!readOnly(call.toolName, call.args)) {
        throw new TypeError('Only policy-classified read-only tools may execute concurrently');
      }
      return execute(call, call.args, attempt);
    }));
    output.push(...results);
  }
  return output;
}

/** Runs bounded single-generation turns and prunes recovered failure pairs. */
export async function runReasoningLoop(
  input: ReasoningLoopInput,
  dependencies: ReasoningLoopDependencies,
): Promise<ReasoningLoopResult> {
  assertBudget(input.budget);
  const startMs = dependencies.clock.nowMs();
  const messages: PromptEntry[] = (input.initialMessages ?? input.request.messages)
    .map(message => ({ message }));
  let totalTokens = 0;
  let totalSpendMicros = 0n;
  let unknownUsageCalls = 0;
  let toolAttempts = 0;

  for (let step = 1; step <= input.budget.limits.maxSteps; step += 1) {
    if (dependencies.clock.nowMs() - startMs >= input.budget.limits.maxWallClockMs) {
      throw new PlatformError('FINOPS_BUDGET_EXCEEDED', {
        params: { budget: 'maxWallClockMs' },
      });
    }
    if (
      unknownUsageCalls > 0 &&
      unknownUsageCalls >= input.budget.maxUnknownUsageCalls
    ) {
      throw new PlatformError('FINOPS_UNKNOWN_USAGE_LIMIT');
    }

    const response = await dependencies.modelExecutor.generate({
      ...input.request,
      messages: messages.map(entry => entry.message),
    });
    if (dependencies.clock.nowMs() - startMs >= input.budget.limits.maxWallClockMs) {
      throw new PlatformError('FINOPS_BUDGET_EXCEEDED', {
        params: { budget: 'maxWallClockMs' },
      });
    }
    if (response.usage.unknownUsage || response.usage.costMicros === undefined) {
      unknownUsageCalls += 1;
      if (unknownUsageCalls > input.budget.maxUnknownUsageCalls) {
        throw new PlatformError('FINOPS_UNKNOWN_USAGE_LIMIT');
      }
    }
    if (!response.usage.unknownUsage) {
      const stepTokens =
        response.usage.totalTokens ??
        (response.usage.inputTokens ?? 0) + (response.usage.outputTokens ?? 0);
      totalTokens += stepTokens;
      if (totalTokens > input.budget.limits.maxTotalTokens) {
        throw new PlatformError('FINOPS_BUDGET_EXCEEDED', {
          params: { budget: 'maxTotalTokens' },
        });
      }
    }
    if (response.usage.costMicros !== undefined) {
      totalSpendMicros += BigInt(response.usage.costMicros);
      if (totalSpendMicros > input.budget.limits.maxSpendMicros) {
        throw new PlatformError('FINOPS_BUDGET_EXCEEDED', {
          params: { budget: 'maxSpend' },
        });
      }
    }

    if (response.toolCalls.length === 0) {
      messages.push({
        message: { role: 'assistant', content: response.text },
      });
      return {
        response,
        messages: messages.map(entry => entry.message),
        steps: step,
        toolAttempts,
        totalTokens,
        unknownUsageCalls,
      };
    }

    const readLimit = Math.min(8, input.budget.maxConcurrentReads ?? 8);
    if (!Number.isSafeInteger(readLimit) || readLimit < 1) {
      throw new TypeError('maxConcurrentReads must be a positive integer');
    }
    messages.push({
      message: {
        role: 'assistant',
        content: response.toolCalls.map(call => ({
          type: 'tool-call',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: call.args,
        })),
      },
    });
    const executeWithRepair = async (
      call: ReasoningToolCall,
      firstResult?: ReasoningToolResult,
    ): Promise<ReasoningToolResult> => {
      let args = call.args;
      let result = firstResult ?? await dependencies.executeTool(call, args, 1);
      for (let attempt = 1; ; attempt += 1) {
        toolAttempts += 1;
        const record: ReasoningAttemptRecord = {
          runId: input.request.runId,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          attempt,
          ok: result.ok,
          ...(result.ok
            ? { output: result.output }
            : { safeMessage: result.safeMessage }),
        };
        await dependencies.persistAttempt(record);
        await dependencies.auditAttempt(record);
        if (result.ok || !result.retryable || attempt >= 3) {
          break;
        }
        args = await dependencies.repairArguments(
          call,
          result.safeMessage,
          args,
          attempt,
        );
        result = await dependencies.executeTool(call, args, attempt + 1);
      }
      return result;
    };
    const appendToolResult = (
      call: ReasoningToolCall,
      result: ReasoningToolResult,
    ): void => {
      messages.push({
        message: {
          role: 'tool',
          content: [{
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: result.ok ? result.output : result.safeMessage,
          }],
        },
        callId: call.toolCallId,
        failed: !result.ok,
      });
      if (result.ok) {
        for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
          const entry = messages[messageIndex];
          if (entry?.callId === call.toolCallId && entry.failed) {
            messages.splice(messageIndex, 1);
          }
        }
      }
    };

    for (let index = 0; index < response.toolCalls.length;) {
      const current = response.toolCalls[index];
      if (current === undefined) {
        throw new TypeError('Model returned a sparse tool-call list');
      }
      const call: ReasoningToolCall = {
        toolCallId: current.toolCallId,
        toolName: current.toolName,
        args: current.args,
      };
      let result: ReasoningToolResult;
      if (dependencies.isReadOnlyTool(call.toolName, call.args)) {
        const batch: ReasoningToolCall[] = [];
        for (
          let cursor = index;
          cursor < response.toolCalls.length;
          cursor += 1
        ) {
          const next = response.toolCalls[cursor];
          if (
            next === undefined ||
            !dependencies.isReadOnlyTool(next.toolName, next.args)
          ) {
            break;
          }
          batch.push({
            toolCallId: next.toolCallId,
            toolName: next.toolName,
            args: next.args,
          });
        }
        const results = await executeReadBatch(
          batch,
          dependencies.executeTool,
          dependencies.isReadOnlyTool,
          1,
          readLimit,
        );
        if (results.length !== batch.length) {
          throw new TypeError('Read tool batch returned an incomplete result set');
        }
        for (const [batchIndex, readCall] of batch.entries()) {
          const readResult = results[batchIndex];
          if (readResult === undefined) {
            throw new TypeError(`Missing tool result for ${readCall.toolCallId}`);
          }
          appendToolResult(
            readCall,
            await executeWithRepair(readCall, readResult),
          );
        }
        index += batch.length;
      } else {
        result = await executeWithRepair(call);
        appendToolResult(call, result);
        index += 1;
      }
    }
  }

  throw new PlatformError('FINOPS_BUDGET_EXCEEDED', {
    params: { budget: 'maxSteps' },
  });
}
