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
import type { RunIdentity } from '@ai-crew-suite/workflow-core';

/** Pure input for prompt rendering. */
export interface PromptRenderInput {
  readonly identity: RunIdentity;
  readonly runId: string;
  readonly systemPrompt: string;
  readonly taskPrompt: string;
  readonly context: readonly {
    readonly kind: 'stable' | 'volatile';
    readonly key: string;
    readonly value: unknown;
  }[];
  readonly toolDescriptions: readonly {
    readonly capabilityId: string;
    readonly description: string;
  }[];
}

/** Prompt cache boundary with stable prefix and volatile suffix separated. */
export interface RenderedPrompt {
  readonly cachePrefix: string;
  readonly volatileSuffix: string;
  readonly messages: readonly unknown[];
}

/** Separates stable prompt content from run-volatile context. */
export function renderPromptBoundary(input: PromptRenderInput): RenderedPrompt {
  const stableContext = input.context
    .filter(context => context.kind === 'stable')
    .map(context => `${context.key}=${JSON.stringify(context.value)}`)
    .join('\n');
  const volatileContext = input.context
    .filter(context => context.kind === 'volatile')
    .map(context => `${context.key}=${JSON.stringify(context.value)}`)
    .join('\n');
  const cachePrefix = [
    input.systemPrompt,
    stableContext,
    input.toolDescriptions
      .map(tool => `${tool.capabilityId}:${tool.description}`)
      .join('\n'),
  ].filter(Boolean).join('\n');
  const volatileSuffix = [volatileContext, input.taskPrompt].filter(Boolean).join('\n');
  return {
    cachePrefix,
    volatileSuffix,
    messages: [
      { role: 'system', content: cachePrefix },
      { role: 'user', content: volatileSuffix },
    ],
  };
}

/** Pure prompt renderer seam. */
export interface PromptRenderer {
  render(input: PromptRenderInput): RenderedPrompt;
}

/** Outcome used to prune retry-chain tool state. */
export interface ToolExecutionOutcome {
  readonly attempt: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: 'success' | 'retryable_error' | 'terminal_error';
  readonly retryable: boolean;
  readonly pruneFromRetryChain: boolean;
  readonly outputDigest?: string;
  readonly safeMessage?: string;
}
