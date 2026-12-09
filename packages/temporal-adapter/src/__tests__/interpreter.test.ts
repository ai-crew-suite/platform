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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DefinitionManifest, RunIdentity } from '@ai-crew-suite/workflow-core';

const activities = vi.hoisted(() => ({
  executeStepActivity: vi.fn(),
  evaluateChoiceActivity: vi.fn(),
  historyInfo: vi.fn(),
  continueAsNew: vi.fn(),
}));

vi.mock('@temporalio/workflow', () => ({
  proxyActivities: () => activities,
  workflowInfo: () => activities.historyInfo(),
  continueAsNew: activities.continueAsNew,
}));

import { executeGraphWorkflow } from '../workflow/interpreter.js';

const identity: RunIdentity = {
  identityVersion: 1,
  tenantRef: 'tenant-a' as RunIdentity['tenantRef'],
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};

const definitionRef = {
  definitionId: 'w02-interpreter',
  manifestDigest: 'manifest-v1',
  handlersDigest: 'handlers-v1',
};

function createManifest(
  nodes: DefinitionManifest['graphIR']['nodes'],
  edges: DefinitionManifest['graphIR']['edges'],
): DefinitionManifest {
  return {
    manifestVersion: 1,
    definitionId: definitionRef.definitionId,
    revision: '1',
    manifestDigest: definitionRef.manifestDigest,
    handlersDigest: definitionRef.handlersDigest,
    graphIR: {
      irVersion: 1,
      entryNodeId: nodes[0]!.id,
      nodes,
      edges,
    },
    inputJsonSchema: { type: 'array' },
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    extensions: [],
    ui: {},
  };
}

function workflowInput(manifest: DefinitionManifest) {
  return {
    runId: 'run-1',
    identity,
    definitionRef,
    args: [{ value: 1 }],
    manifests: [manifest],
  };
}

describe('W02 deterministic interpreter', () => {
  beforeEach(() => {
    activities.executeStepActivity.mockReset();
    activities.evaluateChoiceActivity.mockReset();
    activities.historyInfo.mockReset().mockReturnValue({
      historyLength: 0,
      historySize: 0,
    });
    activities.continueAsNew.mockReset();
  });

  it('[REQ-201] evaluates exclusive branch predicates as Activities and follows the selected edge', async () => {
    const manifest = createManifest(
      [
        {
          id: 'route',
          type: 'choice',
          branches: [{
            kind: 'exclusive',
            branchId: 'yes',
            targetNodeId: 'selected',
            predicate: { handlerRef: 'choice:route:yes' },
          }],
          otherwise: { kind: 'otherwise', targetNodeId: 'fallback' },
          unmatched: 'no_branch_matched',
        },
        { id: 'selected', type: 'step', handlerRef: 'selected-handler' },
        { id: 'fallback', type: 'step', handlerRef: 'fallback-handler' },
      ],
      [
        { sourceNodeId: 'route', targetNodeId: 'selected', kind: 'branch' },
        { sourceNodeId: 'route', targetNodeId: 'fallback', kind: 'otherwise' },
      ],
    );
    activities.evaluateChoiceActivity.mockResolvedValue(true);
    activities.executeStepActivity.mockResolvedValue({ selected: true });

    await expect(executeGraphWorkflow(workflowInput(manifest)))
      .resolves.toEqual({ selected: true });
    expect(activities.evaluateChoiceActivity).toHaveBeenCalledWith(
      expect.objectContaining({ handlerRef: 'choice:route:yes', state: [{ value: 1 }] }),
    );
    expect(activities.executeStepActivity).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'selected' }),
    );
  });

  it('[REQ-206] stops a bounded loop when its Activity predicate passes and rejects exhausted loops', async () => {
    const loop = createManifest(
      [
        {
          id: 'repeat',
          type: 'step',
          handlerRef: 'loop:repeat',
          boundedExit: { maxIterations: 3, exitNodeId: 'done' },
        },
        { id: 'done', type: 'step', handlerRef: 'done-handler' },
      ],
      [
        { sourceNodeId: 'repeat', targetNodeId: 'repeat', kind: 'loop' },
        { sourceNodeId: 'repeat', targetNodeId: 'done', kind: 'exit' },
      ],
    );
    activities.evaluateChoiceActivity
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    activities.executeStepActivity.mockResolvedValue({ complete: true });

    await expect(executeGraphWorkflow(workflowInput(loop)))
      .resolves.toEqual({ complete: true });
    expect(activities.evaluateChoiceActivity).toHaveBeenCalledTimes(3);

    activities.evaluateChoiceActivity.mockReset().mockResolvedValue(false);
    await expect(executeGraphWorkflow(workflowInput(loop)))
      .rejects.toThrow('LOOP_ITERATION_LIMIT_EXCEEDED:repeat');
    expect(activities.evaluateChoiceActivity).toHaveBeenCalledTimes(3);
  });

  it('[REQ-201] bounds parallel fan-out and concurrency, then joins recorded item results', async () => {
    const manifest = createManifest(
      [
        {
          id: 'fanout',
          type: 'parallel_for_each',
          itemPath: '/0/items',
          joinNodeId: 'join',
          config: { maxFanOutWidth: 4, maxConcurrentCalls: 2 },
        },
        { id: 'join', type: 'step', handlerRef: 'parallel_join:fanout' },
      ],
      [{ sourceNodeId: 'fanout', targetNodeId: 'join', kind: 'next' }],
    );
    let active = 0;
    let peak = 0;
    activities.executeStepActivity.mockImplementation(async (call: {
      readonly nodeId: string;
      readonly activityArgs?: readonly unknown[];
      readonly args: unknown;
    }) => {
      if (call.nodeId === 'fanout') {
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return Number(call.activityArgs?.[0]) * 2;
      }
      return call.args;
    });

    const input = {
      ...workflowInput(manifest),
      args: [{ items: [1, 2, 3] }],
    };
    await expect(executeGraphWorkflow(input)).resolves.toEqual({
      state: [{ items: [1, 2, 3] }],
      results: [2, 4, 6],
      join: [2, 4, 6],
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(activities.executeStepActivity).toHaveBeenCalledTimes(4);
  });

  it('[REQ-206] fails closed when an exclusive choice has no matching branch or default', async () => {
    const manifest = createManifest(
      [{
        id: 'route',
        type: 'choice',
        branches: [{
          kind: 'exclusive',
          branchId: 'yes',
          targetNodeId: 'done',
          predicate: { handlerRef: 'choice:route:yes' },
        }],
        unmatched: 'no_branch_matched',
      }, { id: 'done', type: 'step', handlerRef: 'done-handler' }],
      [{ sourceNodeId: 'route', targetNodeId: 'done', kind: 'branch' }],
    );
    activities.evaluateChoiceActivity.mockResolvedValue(false);

    await expect(executeGraphWorkflow(workflowInput(manifest)))
      .rejects.toThrow('no_branch_matched');
    expect(activities.executeStepActivity).not.toHaveBeenCalled();
  });

  it('[REQ-204] continues as new at the history watermark with the pinned cursor and counters', async () => {
    const manifest = createManifest(
      [{ id: 'step', type: 'step', handlerRef: 'step-handler' }],
      [],
    );
    activities.historyInfo.mockReturnValue({
      historyLength: 8_000,
      historySize: 0,
    });
    activities.continueAsNew.mockRejectedValue(new Error('rollover-requested'));

    await expect(executeGraphWorkflow(workflowInput(manifest)))
      .rejects.toThrow('rollover-requested');
    expect(activities.continueAsNew).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionRef,
        continuation: expect.objectContaining({
          currentNodeId: 'step',
          state: [{ value: 1 }],
          visits: 0,
        }),
      }),
    );
    expect(activities.executeStepActivity).not.toHaveBeenCalled();
  });
});
