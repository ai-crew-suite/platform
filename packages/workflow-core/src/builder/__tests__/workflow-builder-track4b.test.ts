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
  canonicalJsonStringify,
  createWorkflow,
  sha256Hex,
  type JsonObject,
  type JsonSchema,
} from '../../index.js';
import type { GoalReconciliationSpec } from '../../goals/reconciliation.js';

const inputSchema: JsonSchema = { type: 'object' };
const stateSchema: JsonSchema = {
  type: 'object',
  properties: { count: { type: 'number' } },
  required: ['count'],
};

interface State {
  readonly count: number;
}

function goalSpec(): GoalReconciliationSpec {
  const environmentProfile: JsonObject = {
    schemaVersion: 1,
    baseCommit: 'a'.repeat(40),
    containerImageDigest: `sha256:${'b'.repeat(64)}`,
    resourceLimits: {
      cpu: '1',
      memory: '1Gi',
      disk: '1Gi',
      wallClockTtlMs: 60_000,
    },
    networkPolicy: 'none',
    setupCommands: [],
  };
  return {
    contract: {
      schemaVersion: 1,
      goalId: 'goal:typed',
      tenantId: 'tenant-a',
      title: 'Typed goal',
      desiredOutcome: 'Checks pass',
      target: {
        entityRef: 'component:default/example',
        repositoryUrl: 'https://example.invalid/repository',
        baseCommit: 'a'.repeat(40),
        allowedPaths: ['src'],
      },
      predicates: [{
        id: 'tests',
        description: 'Tests pass',
        provider: 'verification:tests',
        configSchema: { type: 'object' },
        role: 'acceptance',
        visibility: 'worker',
      }],
      verifierPins: [{ provider: 'verification:tests', version: '1' }],
      environmentProfile: {
        ...environmentProfile,
        profileDigest: sha256Hex(canonicalJsonStringify(environmentProfile)),
      },
      budgets: {
        maxIterations: 2,
        maxDispatches: 2,
        maxElapsedMs: 60_000,
        maxCost: { amountMicros: '100', currency: 'USD' },
      },
    },
    repairEntry: 'repair',
  };
}

describe('Track 4B workflow builder contracts', () => {
  it('compiles concrete registered-capability nodes and reserved worker refs', () => {
    const result = createWorkflow<unknown, State>({
      definitionId: 'concrete-operations',
      inputSchema,
      stateSchema,
    })
      .streamStep('stream', (state, _context, streaming) => ({
        count: state.count + streaming.attempt + streaming.snapshot().nextSeq,
      }))
      .vectorSearch('search', {
        store: 'documents',
        embeddingProfile: 'default',
        topK: 5,
      })
      .vectorUpsert('upsert', {
        store: 'documents',
        embeddingProfile: 'default',
        values: [{ text: 'indexed' }],
      })
      .goalReconcile('reconcile', goalSpec())
      .compile();

    expect(result.manifest.graphIR.nodes.map(node => node.type)).toEqual([
      'step',
      'step',
      'step',
      'step',
    ]);
    expect(result.manifest.graphIR.nodes.map(node => ({
      handlerRef: node.type === 'step' ? node.handlerRef : undefined,
      kind: node.config?.['kind'],
    }))).toEqual([
      {
        handlerRef: 'stream:stream',
        kind: 'streaming',
      },
      {
        handlerRef: 'vector_search:search',
          kind: 'vector_search',
      },
      {
        handlerRef: 'vector_upsert:upsert',
          kind: 'vector_upsert',
      },
      {
        handlerRef: 'goal_reconcile:reconcile',
          kind: 'goal_reconcile',
      },
    ]);
    expect(result.handlers.stepHandlers).toHaveProperty('stream:stream');
    expect(result.handlers.stepHandlers).not.toHaveProperty('vector_search:search');
    expect(result.manifest.goalReconciliation).toMatchObject({
      goalId: 'goal:typed',
      repairEntry: 'repair',
      contractDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      revision: '1',
    });
  });

  it('accumulates helper handlers without serializing implementations', () => {
    const result = createWorkflow<unknown, State>({
      definitionId: 'helpers',
      inputSchema,
      stateSchema,
    })
      .useHelpers({
        increment: (_context, value: number) => value + 1,
      })
      .useHelpers({
        sum: (_context, left: number, right: number) => left + right,
      })
      .addStep('total', (state, context) => ({
        count: context.helpers.sum(
          context.helpers.increment(state.count),
          1,
        ),
      }))
      .compile();

    expect(Object.keys(result.handlers.helpers)).toEqual(['increment', 'sum']);
    expect(result.handlers.helpers.increment).toBeTypeOf('function');
    expect(JSON.stringify(result.manifest)).not.toContain('increment');
  });

  it('records explicit error edges for recovery routes', () => {
    const result = createWorkflow<unknown, State>({
      definitionId: 'recovery-edges',
      inputSchema,
      stateSchema,
    })
      .addChoice(
        'route',
        [{ id: 'work', target: 'work', predicate: true }],
        { errorPolicy: 'continue', errorRoute: 'recovery' },
      )
      .addStep('work', state => state)
      .addStep('recovery', state => state)
      .compile();

    expect(result.manifest.graphIR.edges).toContainEqual({
      sourceNodeId: 'route',
      targetNodeId: 'recovery',
      kind: 'error',
    });
  });
});
