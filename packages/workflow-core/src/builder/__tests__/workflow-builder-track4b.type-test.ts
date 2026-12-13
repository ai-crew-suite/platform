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
import {
  createWorkflow,
  type DeepReadonly,
  type JsonSchema,
} from '../../index.js';

const inputSchema: JsonSchema = { type: 'object' };
const stateSchema: JsonSchema = { type: 'object' };

interface DeclaredState {
  readonly count: number;
  readonly outcome?: 'approved' | 'rejected';
  readonly approvedBy?: string;
  readonly reason?: string;
}

type ApprovedExit =
  & DeclaredState
  & { readonly outcome: 'approved'; readonly approvedBy: string };
type RejectedExit =
  & DeclaredState
  & { readonly outcome: 'rejected'; readonly reason: string };

createWorkflow<unknown, DeclaredState>({
  definitionId: 'overwrite-type-fixture',
  inputSchema,
  stateSchema,
})
  .addStep('optional-approval', (): { readonly approvedBy?: string } => ({}))
  .addStep('after-optional', state => {
    // @ts-expect-error optional updates never make a property guaranteed.
    const approvedBy: string = state.approvedBy;
    void approvedBy;
    return {};
  });

createWorkflow<unknown, DeclaredState>({
  definitionId: 'choice-type-fixture',
  inputSchema,
  stateSchema,
})
  .addChoice<ApprovedExit | RejectedExit>(
    'route',
    [
      { id: 'approved', target: 'approved', predicate: true },
      { id: 'rejected', target: 'rejected', predicate: false },
    ],
  )
  .addStep('joined', state => {
    const common: number = state.count;
    // @ts-expect-error branch fields require discriminant narrowing.
    const branchOnly: string = state.approvedBy;
    void branchOnly;
    if (state.outcome === 'approved') {
      const approvedBy: string = state.approvedBy;
      void approvedBy;
    } else {
      const reason: string = state.reason;
      void reason;
    }
    return { count: common };
  });

createWorkflow<unknown, DeclaredState>({
  definitionId: 'parallel-type-fixture',
  inputSchema,
  stateSchema,
})
  .addParallelForEach('fan-out', {
    itemPath: '/items',
    handler: (item: number) => ({ item }),
    join: results => ({
      size: results.length,
      first: results[0],
    }),
  })
  .addStep('after-join', state => {
    const item:
      | DeepReadonly<{ readonly item: number }>
      | undefined = state.join.first;
    // @ts-expect-error a partial or empty fan-out has no guaranteed first item.
    const guaranteed: DeepReadonly<{ readonly item: number }> = state.join.first;
    void item;
    void guaranteed;
    return { count: state.count };
  });

const recovered = createWorkflow<unknown, DeclaredState>({
  definitionId: 'loop-recovery-type-fixture',
  inputSchema,
  stateSchema,
})
  .addStep('guarantee-path-field', () => ({ outcome: 'approved' as const }))
  .repeatUntil('recover', {
    exitNodeId: 'done',
    maxIterations: 2,
    predicate: state => state.outcome === 'approved',
  });

recovered.addStep('after-recovery', state => {
  // @ts-expect-error loops conservatively recover to the declared entry state.
  const outcome: 'approved' = state.outcome;
  void outcome;
  return {};
});

createWorkflow<unknown, DeclaredState>({
  definitionId: 'helper-type-fixture',
  inputSchema,
  stateSchema,
})
  .useHelpers({
    format: (_context, value: number, suffix: string) => `${value}${suffix}`,
  })
  .useHelpers({
    increment: (_context, value: number) => value + 1,
  })
  .addStep('helpers', (state, context) => {
    const next = context.helpers.increment(state.count);
    const text: string = context.helpers.format(next, ' items');
    // @ts-expect-error the leading context parameter is removed at call sites.
    context.helpers.increment(context, state.count);
    void text;
    return { count: next };
  });

createWorkflow<unknown, DeclaredState>({
  definitionId: 'streaming-type-fixture',
  inputSchema,
  stateSchema,
}).streamStep('stream', (state, context, streaming) => {
  const count: number = state.count;
  const attempt: number = streaming.attempt;
  const seq: number = streaming.snapshot().nextSeq;
  const identity: string = context.identity.tenantId;
  void identity;
  return { count: count + attempt + seq };
});
