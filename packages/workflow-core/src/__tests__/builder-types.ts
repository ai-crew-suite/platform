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
import { createWorkflow } from '../index.js';
import type { JsonSchema } from '../index.js';

const inputSchema: JsonSchema = { type: 'object' };
const stateSchema: JsonSchema = { type: 'object' };

interface BaseState {
  readonly count: number;
}

createWorkflow<unknown, BaseState>({
  definitionId: 'type-fixture',
  inputSchema,
  stateSchema,
})
  .addStep('increment', state => ({ count: state.count + 1 }))
  .addStep('read', state => {
    const count: number = state.count;
    // @ts-expect-error branch-only state is not declared on the base path.
    const approved: boolean = state.approved;
    void approved;
    return { count };
  });

createWorkflow<unknown, BaseState>({
  definitionId: 'parallel-type-fixture',
  inputSchema,
  stateSchema,
})
  .addParallelForEach('fan-out', {
    itemPath: '/items',
    join: results => ({
      joinedCount: results.length,
    }),
  })
  .addStep('incompatible-join-read', state => {
    const joinedCount: number = state.join.joinedCount;
    // @ts-expect-error join result is an object, not a numeric total.
    const wrong: number = state.join;
    return { count: joinedCount + wrong };
  });
