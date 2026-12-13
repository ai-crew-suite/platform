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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DefinitionManifest,
  RunIdentity,
} from '@ai-crew-suite/workflow-core';
import { createMigrationActivity, createStepActivity } from '../activities/step-activity.js';
import type { ExecuteStepActivityInput } from '../workflow/interpreter.js';

const { executeStepActivity } = vi.hoisted(() => ({
  executeStepActivity: vi.fn(),
}));

vi.mock('@temporalio/workflow', () => ({
  proxyActivities: () => ({ executeStepActivity }),
  workflowInfo: () => ({ historyLength: 0, historySize: 0 }),
  continueAsNew: vi.fn(),
  defineSignal: (name: string) => name,
  defineQuery: (name: string) => name,
  setHandler: vi.fn(),
  condition: async (predicate: () => boolean) => {
    if (!predicate()) throw new Error('condition timed out');
  },
  defineUpdate: (name: string) => name,
  patched: () => false,
  sleep: async () => {},
  startChild: async () => ({ result: async () => undefined }),
}));

import { executeGraphWorkflow } from '../workflow/interpreter.js';

const identity: RunIdentity = {
  identityVersion: 1,
  tenantRef: 'tenant-a' as RunIdentity['tenantRef'],
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};

const definitionRef = {
  definitionId: 'w03-sequence',
  manifestDigest: 'manifest-v1',
  handlersDigest: 'handlers-v1',
};

const manifest: DefinitionManifest = {
  manifestVersion: 1,
  definitionId: definitionRef.definitionId,
  revision: '1',
  manifestDigest: definitionRef.manifestDigest,
  handlersDigest: definitionRef.handlersDigest,
  graphIR: {
    irVersion: 1,
    entryNodeId: 'first',
    nodes: [
      { id: 'first', type: 'step', handlerRef: 'first-handler' },
      { id: 'second', type: 'step', handlerRef: 'second-handler' },
    ],
    edges: [{ sourceNodeId: 'first', targetNodeId: 'second', kind: 'next' }],
  },
  inputJsonSchema: { type: 'array' },
  stateSchemaVersion: 1,
  requiredCapabilities: [],
  extensions: [],
  ui: {},
};

describe('W03 Temporal dispatch acceptance', () => {
  beforeEach(() => {
    executeStepActivity.mockReset();
  });

  it('[REQ-300] dispatches pinned steps in graph order and threads each result forward', async () => {
    executeStepActivity.mockImplementation(async (input: {
      readonly nodeId: string;
      readonly args: unknown;
    }) => input.nodeId === 'first'
      ? {
          value: (input.args as readonly [{ value: number }])[0].value + 1,
        }
      : { ...(input.args as { value: number }), complete: true });

    await expect(executeGraphWorkflow({
      runId: 'run-1',
      identity,
      definitionRef,
      args: [{ value: 1 }],
      manifests: [manifest],
    })).resolves.toEqual({ value: 2, complete: true });

    expect(executeStepActivity).toHaveBeenNthCalledWith(1, expect.objectContaining({
      definitionRef,
      handlersDigest: definitionRef.handlersDigest,
      nodeId: 'first',
      operationRef: 'run-1:first',
      identity,
      args: [{ value: 1 }],
    }));
    expect(executeStepActivity).toHaveBeenNthCalledWith(2, expect.objectContaining({
      nodeId: 'second',
      operationRef: 'run-1:second',
      args: { value: 2 },
    }));
  });

  it('[REQ-300] refuses dispatch when the pinned definition revision is unavailable', async () => {
    await expect(executeGraphWorkflow({
      runId: 'run-1',
      identity,
      definitionRef,
      args: [],
      manifests: [],
    })).rejects.toThrow('REVISION_UNAVAILABLE');

    expect(executeStepActivity).not.toHaveBeenCalled();
  });

  it('[REQ-300] invokes only the frozen handler selected by the pinned node', async () => {
    const args = { prompt: 'Summarize this run' };
    const handler = vi.fn(async (received: unknown) => ({
      received,
      status: 'complete',
    }));
    const activity = createStepActivity(definitionRef.handlersDigest, {
      summarize: handler,
    });
    const input: ExecuteStepActivityInput = {
      definitionRef,
      handlersDigest: definitionRef.handlersDigest,
      nodeId: 'summarize',
      operationRef: 'run-1:summarize',
      identity,
      args,
    };

    await expect(activity(input)).resolves.toEqual({
      received: args,
      status: 'complete',
    });
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith(args);
  });

  it('[WB28] runs forward upcasters as Activities and rejects invalid migrated state', async () => {
    const stateSchema = {
      type: 'object',
      properties: {
        priorDecision: { type: 'string' },
        version: { type: 'number' },
      },
      required: ['priorDecision', 'version'],
      additionalProperties: false,
    } as const;
    const activity = createMigrationActivity(definitionRef.handlersDigest, {
      'migration:1:2': (state: unknown) => ({
        ...(state as { readonly priorDecision: string }),
        version: 2,
      }),
    });
    const request = {
      definitionRef,
      sourceRevision: 1,
      targetRevision: 2,
      handlerRef: 'migration:1:2',
      state: { priorDecision: 'approved' },
      stateSchema,
    };

    await expect(activity(request)).resolves.toEqual({
      priorDecision: 'approved',
      version: 2,
    });
    const invalidActivity = createMigrationActivity(definitionRef.handlersDigest, {
      'migration:1:2': () => ({ version: 'two' }),
    });
    await expect(invalidActivity(request)).rejects.toThrow('STATE_MIGRATION_FAILED');
  });
});
