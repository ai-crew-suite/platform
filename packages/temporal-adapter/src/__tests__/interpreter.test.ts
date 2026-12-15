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
import type { DefinitionManifest, RunIdentity } from '@ai-crew-suite/workflow-core';

const activities = vi.hoisted(() => ({
  compensateActivity: vi.fn(),
  continueAsNew: vi.fn(),
  evaluateChoiceActivity: vi.fn(),
  executeStepActivity: vi.fn(),
  handlers: new Map<unknown, (value?: unknown) => unknown>(),
  historyInfo: vi.fn(),
  migrateStateActivity: vi.fn(),
  reserveBudgetActivity: vi.fn(),
  settleBudgetActivity: vi.fn(),
  startChild: vi.fn(),
  verifyReauthActivity: vi.fn(),
}));

vi.mock('@temporalio/workflow', () => ({
  proxyActivities: () => activities,
  workflowInfo: () => activities.historyInfo(),
  continueAsNew: activities.continueAsNew,
  defineSignal: (name: string) => name,
  defineQuery: (name: string) => name,
  defineUpdate: (name: string) => name,
  setHandler: (name: unknown, handler: (value?: unknown) => unknown) =>
    activities.handlers.set(name, handler),
  condition: async (predicate: () => boolean) => {
    if (!predicate()) {
      activities.handlers.get('reauthCompleted')?.({
        connectionId: 'connection-1',
        consentRef: 'consent-1',
      });
    }
    if (!predicate()) throw new Error('condition timed out');
  },
  patched: () => false,
  sleep: async () => {},
  startChild: activities.startChild,
}));

import { executeGraphWorkflow } from '../workflow/interpreter.js';
import { toNodeErrorEnvelope } from '@ai-crew-suite/workflow-core';
import { PlatformError } from '@ai-crew-suite/workflow-core';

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
    activities.migrateStateActivity.mockReset();
    activities.verifyReauthActivity.mockReset();
    activities.reserveBudgetActivity.mockReset().mockResolvedValue({ reserved: true });
    activities.settleBudgetActivity.mockReset().mockResolvedValue({ settled: true });
    activities.compensateActivity.mockReset().mockResolvedValue({ outcome: 'compensated' });
    activities.handlers.clear();
    activities.historyInfo.mockReset().mockReturnValue({
      historyLength: 0,
      historySize: 0,
    });
    activities.continueAsNew.mockReset();
    activities.startChild.mockReset();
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

  it('forwards declared and run-attached prompt context to step Activities', async () => {
    const manifest = createManifest(
      [{
        id: 'reason',
        type: 'step',
        handlerRef: 'reasoning:reason',
        config: {
          kind: 'reasoning',
          promptContext: {
            sources: [{
              kind: 'catalog',
              sourceId: '{{input.entityRef}}',
              sourceRevision: 'latest',
              required: true,
              maxChars: 4_000,
            }],
            totalBudgetChars: 8_000,
            requireCompleteEvidence: false,
          },
        },
      }],
      [],
    );
    activities.executeStepActivity.mockResolvedValue({ value: 1 });

    await executeGraphWorkflow({
      ...workflowInput(manifest),
      turnId: 'turn-7',
      contextSources: [{
        kind: 'techdocs',
        sourceId: 'component:default/payments-api',
        sourceRevision: '3',
      }],
    });

    expect(activities.executeStepActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: 'reason',
        turnId: 'turn-7',
        promptContext: {
          sources: [expect.objectContaining({
            sourceId: '{{input.entityRef}}',
          })],
          totalBudgetChars: 8_000,
          requireCompleteEvidence: false,
        },
        contextSources: [expect.objectContaining({
          kind: 'techdocs',
          sourceRevision: '3',
        })],
      }),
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

  it('[WB28] migrates parked continuation state through pinned Activity upcasters', async () => {
    const manifest = {
      ...createManifest(
        [{ id: 'step', type: 'step', handlerRef: 'step-handler' }],
        [],
      ),
      stateSchemaVersion: 3,
      migrations: [
        { fromRevision: 1, toRevision: 2, handlerRef: 'migration:1:2' },
        { fromRevision: 2, toRevision: 3, handlerRef: 'migration:2:3' },
      ],
    };
    activities.migrateStateActivity
      .mockImplementation(async ({ state, targetRevision }) => ({
        ...(state as Record<string, unknown>),
        schemaVersion: targetRevision,
      }));
    activities.executeStepActivity.mockImplementation(async ({ args }) => args);

    await expect(executeGraphWorkflow({
      ...workflowInput(manifest),
      continuation: {
        currentNodeId: 'step',
        state: { historicalDecision: 'keep' },
        stateSchemaVersion: 1,
        visits: 4,
        loopIterations: [],
        operationOrdinals: [],
        parallelResults: [],
      },
    })).resolves.toEqual({
      historicalDecision: 'keep',
      schemaVersion: 3,
    });
    expect(activities.migrateStateActivity).toHaveBeenNthCalledWith(1, expect.objectContaining({
      sourceRevision: 1,
      targetRevision: 2,
      handlerRef: 'migration:1:2',
      state: { historicalDecision: 'keep' },
    }));
    expect(activities.migrateStateActivity).toHaveBeenNthCalledWith(2, expect.objectContaining({
      sourceRevision: 2,
      targetRevision: 3,
      handlerRef: 'migration:2:3',
      state: { historicalDecision: 'keep', schemaVersion: 2 },
    }));
    expect(activities.executeStepActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        args: { historicalDecision: 'keep', schemaVersion: 3 },
      }),
    );
  });

  it('[S3] verifies reauth completion before retrying a suspended step', async () => {
    const manifest = createManifest(
      [{
        id: 'step',
        type: 'step',
        handlerRef: 'step-handler',
        config: { connectionId: 'connection-1' },
      }],
      [],
    );
    const awaitingReauth = toNodeErrorEnvelope(new PlatformError('AWAITING_REAUTH'));
    activities.executeStepActivity
      .mockResolvedValueOnce(awaitingReauth)
      .mockResolvedValueOnce({ resumed: true });
    activities.verifyReauthActivity.mockResolvedValue({ outcome: 'verified' });

    await expect(executeGraphWorkflow(workflowInput(manifest)))
      .resolves.toEqual({ resumed: true });
    expect(activities.verifyReauthActivity).toHaveBeenCalledWith({
      runId: 'run-1',
      identity,
      connectionId: 'connection-1',
      consentRef: 'consent-1',
      expectedConnectionId: 'connection-1',
    });
    expect(activities.executeStepActivity).toHaveBeenCalledTimes(2);
  });

  it('[WB38] preserves tenant identity when starting same-shaped child workflows', async () => {
    const manifest = createManifest([{
      id: 'child',
      type: 'subflow',
      definitionRef: {
        definitionId: 'child-definition',
        manifestDigest: 'child-manifest',
        handlersDigest: 'child-handlers',
      },
    }], []);
    activities.startChild.mockImplementation(async (_name: string, options: {
      readonly args: readonly [{ readonly identity: RunIdentity }];
    }) => ({
      result: async () => ({ tenantRef: options.args[0].identity.tenantRef }),
    }));

    for (const tenantRef of ['tenant-alpha', 'tenant-beta']) {
      const tenantIdentity = {
        ...identity,
        tenantRef: tenantRef as RunIdentity['tenantRef'],
      };
      await expect(executeGraphWorkflow({
        ...workflowInput(manifest),
        identity: tenantIdentity,
      })).resolves.toEqual({ tenantRef });
    }

    expect(activities.startChild).toHaveBeenNthCalledWith(1, 'executeGraphWorkflow',
      expect.objectContaining({
        workflowId: 'run-1:child-definition:1',
        args: [expect.objectContaining({
          identity: expect.objectContaining({ tenantRef: 'tenant-alpha' }),
        })],
      }));
    expect(activities.startChild).toHaveBeenNthCalledWith(2, 'executeGraphWorkflow',
      expect.objectContaining({
        workflowId: 'run-1:child-definition:1',
        args: [expect.objectContaining({
          identity: expect.objectContaining({ tenantRef: 'tenant-beta' }),
        })],
      }));
  });

  it('[WB40] compensates completed work in LIFO order after a terminal budget error', async () => {
    const manifest = createManifest(
      [
        {
          id: 'parent-write',
          type: 'step',
          handlerRef: 'parent-write',
          config: { compensationRef: 'undo-parent' },
        },
        {
          id: 'child-write',
          type: 'step',
          handlerRef: 'child-write',
          config: { compensationRef: 'undo-child' },
        },
        { id: 'over-budget', type: 'step', handlerRef: 'over-budget' },
      ],
      [
        { sourceNodeId: 'parent-write', targetNodeId: 'child-write', kind: 'next' },
        { sourceNodeId: 'child-write', targetNodeId: 'over-budget', kind: 'next' },
      ],
    );
    activities.executeStepActivity
      .mockResolvedValueOnce({ parent: true })
      .mockResolvedValueOnce({ child: true });
    activities.reserveBudgetActivity
      .mockResolvedValueOnce({ reserved: true })
      .mockResolvedValueOnce({ reserved: true })
      .mockResolvedValueOnce({ reserved: false });

    await expect(executeGraphWorkflow(workflowInput(manifest)))
      .rejects.toThrow('FINOPS_BUDGET_EXCEEDED');
    expect(activities.executeStepActivity).toHaveBeenCalledTimes(2);
    expect(activities.compensateActivity).toHaveBeenNthCalledWith(1, expect.objectContaining({
      operationKey: 'run-1:child-write',
      handlerRef: 'undo-child',
    }));
    expect(activities.compensateActivity).toHaveBeenNthCalledWith(2, expect.objectContaining({
      operationKey: 'run-1:parent-write',
      handlerRef: 'undo-parent',
    }));
  });

  it.each([
    ['account_mismatch', 'ACCOUNT_MISMATCH_ON_RECONNECT'],
    ['not_completed', 'not_completed'],
    ['access_revoked', 'access_revoked'],
  ] as const)('[S3] fails closed when reauth verification reports %s', async (outcome, error) => {
    const manifest = createManifest(
      [{
        id: 'step',
        type: 'step',
        handlerRef: 'step-handler',
        config: { connectionId: 'connection-1' },
      }],
      [],
    );
    activities.executeStepActivity.mockResolvedValue(
      toNodeErrorEnvelope(new PlatformError('AWAITING_REAUTH')),
    );
    activities.verifyReauthActivity.mockResolvedValue({ outcome });

    await expect(executeGraphWorkflow(workflowInput(manifest))).rejects.toThrow(error);
    expect(activities.executeStepActivity).toHaveBeenCalledTimes(1);
  });
});
