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
import { describe, expect, it } from 'vitest';
import {
  createModelUsage,
  renderPromptBoundary,
} from '../index.js';
import type {
  ModelExecutor,
  ModelRequest,
  ModelResponse,
  PromptRenderInput,
  ToolExecutionOutcome,
} from '../index.js';
import { createTenantRef } from '@ai-crew-suite/workflow-core';

describe('L0.4 reasoning-core contracts', () => {
  it('preserves unknown usage instead of defaulting missing usage to zero', () => {
    expect(createModelUsage(undefined)).toEqual({ unknownUsage: true });
    expect(createModelUsage({ inputTokens: 12, outputTokens: 4, totalTokens: 16 }))
      .toEqual({
        inputTokens: 12,
        outputTokens: 4,
        totalTokens: 16,
        unknownUsage: false,
      });
  });

  it('keeps prompt cache prefix separate from volatile suffix', () => {
    const input: PromptRenderInput = {
      identity: {
        identityVersion: 1,
        tenantRef: createTenantRef('tenant-a'),
        initiator: { kind: 'user', entityRef: 'user:default/alice' },
        connectionBindings: [],
      },
      runId: 'run-1',
      systemPrompt: 'You are a careful agent.',
      taskPrompt: 'Create the pull request.',
      context: [
        { kind: 'stable', key: 'policy', value: 'approved' },
        { kind: 'volatile', key: 'runData', value: { title: 'Fix it' } },
      ],
      toolDescriptions: [{
        capabilityId: 'scm:open-pr',
        description: 'Open a pull request',
      }],
    };
    const prompt = renderPromptBoundary(input);
    expect(prompt.cachePrefix).toContain('You are a careful agent');
    expect(prompt.cachePrefix).toContain('policy=');
    expect(prompt.cachePrefix).not.toContain('runData');
    expect(prompt.volatileSuffix).toContain('runData');
    expect(prompt.volatileSuffix).not.toContain('policy=');
  });

  it('supports a port-double contract with no runtime SDK dependency', async () => {
    const executor: ModelExecutor = {
      async generate(request: ModelRequest): Promise<ModelResponse> {
        return {
          text: `tenant:${request.tenantRef}`,
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
      async *stream(): AsyncIterable<ModelResponse> {
        yield {
          text: 'streamed',
          toolCalls: [],
          usage: createModelUsage(undefined),
        };
      },
      async embed(): Promise<readonly (readonly number[])[]> {
        return [[0.1, 0.2]];
      },
    };
    const request: ModelRequest = {
      runId: 'run-1',
      tenantRef: createTenantRef('tenant-a'),
      identity: {
        identityVersion: 1,
        tenantRef: createTenantRef('tenant-a'),
        initiator: { kind: 'service', servicePrincipalId: 'service:builder' },
        connectionBindings: [],
      },
      logicalModel: { profileId: 'default' },
      messages: [],
    };
    expect((await executor.generate(request)).usage.unknownUsage).toBe(true);
  });

  it('preserves retry-chain pruning outcomes', () => {
    const outcome: ToolExecutionOutcome = {
      attempt: 2,
      toolCallId: 'call-1',
      toolName: 'scm:open-pr',
      status: 'terminal_error',
      retryable: false,
      pruneFromRetryChain: true,
      safeMessage: 'Approval was rejected',
    };
    expect(outcome.pruneFromRetryChain).toBe(true);
  });
});
