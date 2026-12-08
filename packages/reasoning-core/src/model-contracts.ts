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
import type { LanguageModel } from 'ai';
import type { ToolSet } from 'ai';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { DataSensitivity } from './routing.js';
import type {
  BudgetLimits,
  RunIdentity,
  TenantRef,
} from '@ai-crew-suite/workflow-core';

/** Provider-neutral logical model reference used for routing. */
export interface LogicalModelConfig {
  readonly profileId: string;
  readonly model?: LanguageModel | LanguageModelV4 | string;
  readonly tenantRef?: TenantRef;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
}

/** Platform-owned model usage projection. Missing usage is explicit. */
export interface ModelUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly costMicros?: string;
  readonly currency?: string;
  readonly unknownUsage: boolean;
  readonly usageDetails?: Readonly<Record<string, number | undefined>>;
}

/** Builds known usage without inferring zero when provider usage is missing. */
export function createModelUsage(
  usage: Omit<ModelUsage, 'unknownUsage'> | undefined,
): ModelUsage {
  if (usage === undefined) {
    return { unknownUsage: true };
  }
  return { ...usage, unknownUsage: false };
}

/** A provider-neutral request crossing the reasoning/model boundary. */
export interface ModelRequest {
  readonly runId: string;
  readonly logicalRunId?: string;
  readonly stepId?: string;
  readonly logicalAttemptId?: string;
  readonly callOrdinal?: number;
  readonly tenantRef: TenantRef;
  readonly identity: RunIdentity;
  readonly logicalModel: LogicalModelConfig;
  readonly messages: readonly unknown[];
  readonly tools?: ToolSet;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  readonly signal?: AbortSignal;
  readonly promptVersion?: string;
  readonly dataSensitivity?: DataSensitivity;
  readonly metering?: {
    readonly limits: BudgetLimits;
    readonly estimatedCost: {
      readonly amountMicros: string;
      readonly currency: string;
    };
    readonly maxTokens: number;
    readonly maxUnknownUsageCalls: number;
  };
}

/** Platform-owned model response projection. */
export interface ModelResponse {
  readonly text: string;
  readonly toolCalls: readonly {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly args: unknown;
  }[];
  readonly finishReason?: string;
  readonly usage: ModelUsage;
  readonly responseId?: string;
  readonly traceId?: string;
}

/** Port implemented by the Zone C model runtime adapter. */
export interface ModelExecutor {
  generate(request: ModelRequest): Promise<ModelResponse>;
  stream(
    request: ModelRequest,
  ): AsyncIterable<ModelResponse>;
  embed(
    request: ModelRequest & {
      readonly values: readonly string[];
    },
  ): Promise<readonly (readonly number[])[]>;
}
