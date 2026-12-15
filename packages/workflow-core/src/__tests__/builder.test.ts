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
  createWorkflow,
  type AuthoringDiagnostic,
  type JsonSchema,
  type ParallelForEachSpec,
  type WorkflowExtension,
} from '../index.js';

const inputSchema: JsonSchema = { type: 'object', additionalProperties: true };
const stateSchema: JsonSchema = {
  type: 'object',
  properties: {
    count: { type: 'number' },
  },
};

interface State {
  readonly count: number;
  readonly approved?: boolean;
}

describe('portable fluent workflow builder', () => {
  it('compiles identical blueprints deterministically and separates handlers', () => {
    const extension: WorkflowExtension = {
      name: 'policy',
      version: '1.0.0',
      execution: {
        wrapStep: async (_context, next) => next(),
      },
    };

    const build = () =>
      createWorkflow<{ readonly input: string }, State>({
        definitionId: 'definition:test',
        inputSchema,
        stateSchema,
      })
        .addStep('first', {
          kind: 'deterministic',
          handler: state => ({ count: state.count + 1 }),
        })
        .extend(extension)
        .compile();

    const first = build();
    const second = build();

    expect(first.manifest).toEqual(second.manifest);
    expect(first.manifest.handlersDigest).toBe(second.manifest.handlersDigest);
    expect(first.manifest.revision).toBe(second.manifest.revision);
    expect(first.handlers.executionHooks).toHaveLength(1);
    expect(first.manifest.extensions).toEqual([
      { name: 'policy', version: '1.0.0', hookCategories: ['execution'] },
    ]);
  });

  it('mints a new revision for extension version and handler digest changes', () => {
    const build = (version: string, handlersDigest?: string) =>
      createWorkflow<{ readonly input: string }, State>({
        definitionId: 'definition:test',
        inputSchema,
        stateSchema,
      })
        .addStep('first', { handler: state => ({ count: state.count }) })
        .extend({ name: 'policy', version })
        .compile(handlersDigest === undefined ? {} : { handlersDigest });

    const base = build('1.0.0');
    const changedExtension = build('1.0.1');
    const changedHandlers = build('1.0.0', 'f'.repeat(64));

    expect(changedExtension.manifest.manifestDigest).not.toBe(
      base.manifest.manifestDigest,
    );
    expect(changedExtension.manifest.revision).not.toBe(base.manifest.revision);
    expect(changedHandlers.manifest.revision).not.toBe(base.manifest.revision);
  });

  it('runs authoring diagnostics at compile only and seals the builder', () => {
    const diagnostic: AuthoringDiagnostic = {
      severity: 'error',
      code: 'FORBIDDEN_STEP',
      message: 'Step is not allowed.',
    };
    const builder = createWorkflow<unknown, State>({
      definitionId: 'definition:diagnostic',
      inputSchema,
      stateSchema,
    }).addStep('blocked', { handler: state => ({ count: state.count }) });

    builder.extend({
      name: 'authoring-policy',
      version: '1.0.0',
      authoring: {
        onStepAdded: () => ({ diagnostics: [diagnostic] }),
      },
    });

    expect(() => builder.compile()).toThrow('AuthoringDiagnosticError');
    expect(() => builder.addStep('late', state => state)).toThrow(
      'sealed after compile',
    );
    expect('addInterceptor' in builder).toBe(false);
  });

  it('rejects authoring topology mutation attempts', () => {
    const builder = createWorkflow<unknown, State>({
      definitionId: 'definition:immutable',
      inputSchema,
      stateSchema,
    }).addStep('first', { handler: state => ({ count: state.count }) });

    builder.extend({
      name: 'immutable-policy',
      version: '1.0.0',
      authoring: {
        onStepAdded: descriptor => {
          Object.assign(descriptor, { id: 'replacement' });
          return undefined;
        },
      },
    });

    expect(() => builder.compile()).toThrow();
  });

  it('enforces choice, retry, timeout, loop, and fan-out bounds', () => {
    expect(() =>
      createWorkflow<unknown, State>({
        definitionId: 'choice',
        inputSchema,
        stateSchema,
      }).addChoice(
        'route',
        [{ id: 'yes', predicate: true, target: 'yes' }],
        { errorPolicy: 'continue' },
      ),
    ).toThrow('CHOICE_CONTINUE_REQUIRES_ERROR_ROUTE');

    expect(() =>
      createWorkflow<unknown, State>({
        definitionId: 'retry',
        inputSchema,
        stateSchema,
      }).addStep('retry', { maximumAttempts: 6 }),
    ).toThrow('maximumAttempts');

    expect(() =>
      createWorkflow<unknown, State>({
        definitionId: 'loop',
        inputSchema,
        stateSchema,
      }).repeatUntil('loop', {
        maxIterations: 51,
        exitNodeId: 'done',
        predicate: () => true,
      }),
    ).toThrow('Loop iterations');

    const spec: ParallelForEachSpec<State, number, number, number> = {
      itemPath: '/items',
      handler: item => item,
      join: results => results.reduce<number>((sum, item) => sum + (item ?? 0), 0),
      maxFanOutWidth: 51,
    };
    expect(() =>
      createWorkflow<unknown, State>({
        definitionId: 'parallel',
        inputSchema,
        stateSchema,
      }).addParallelForEach('work', spec),
    ).toThrow('maxFanOutWidth');
  });

  it('supports bounded retry clamping and compile-time checkpoint markers', () => {
    const result = createWorkflow<unknown, State>({
      definitionId: 'definition:bounds',
      inputSchema,
      stateSchema,
    })
      .addStep('work', {
        backoffCoefficient: 99,
        maximumAttempts: 5,
        startToCloseTimeout: 60_000,
        checkpoint: { name: 'reviewed', data: { count: 1 } },
      })
      .compile();

    expect(result.manifest.graphIR.nodes).toHaveLength(2);
  });

  it('serializes and projects validated step prompt-context declarations', () => {
    const compiled = createWorkflow<unknown, State>({
      definitionId: 'definition:prompt-context',
      inputSchema,
      stateSchema,
    })
      .addStep('reason', {
        kind: 'reasoning',
        promptContext: {
          sources: [{
            kind: 'catalog',
            sourceId: '{{input.entityRef}}',
            required: true,
            maxChars: 8_000,
          }, {
            kind: 'techdocs',
            sourceId: 'component:default/payments-api',
            sourceRevision: '7',
            maxChars: 4_000,
          }],
          totalBudgetChars: 12_000,
          requireCompleteEvidence: true,
        },
      })
      .compile();

    expect(compiled.manifest.graphIR.nodes[0]?.config?.['promptContext'])
      .toEqual({
        sources: [{
          kind: 'catalog',
          sourceId: '{{input.entityRef}}',
          sourceRevision: 'latest',
          required: true,
          maxChars: 8_000,
        }, {
          kind: 'techdocs',
          sourceId: 'component:default/payments-api',
          sourceRevision: '7',
          required: false,
          maxChars: 4_000,
        }],
        totalBudgetChars: 12_000,
        requireCompleteEvidence: true,
      });
    expect(compiled.manifest.promptContextSources).toEqual(
      compiled.manifest.graphIR.nodes
        .flatMap(node => node.type === 'step'
          ? (node.config?.['promptContext'] as {
              readonly sources: readonly unknown[];
            }).sources
          : []),
    );
  });

  it.each([
    [{ sources: [] }, /at least one source/],
    [{ sources: [{ kind: 'unknown', sourceId: 'catalog:a' }] }, /kind/],
    [{ sources: [{ kind: 'catalog', sourceId: '   ' }] }, /sourceId/],
    [{ sources: [{ kind: 'catalog', sourceId: 'catalog:a', maxChars: 0 }] }, /maxChars/],
    [{ sources: [{ kind: 'catalog', sourceId: 'catalog:a' }], totalBudgetChars: 0 }, /totalBudgetChars/],
    [{
      sources: [{
        kind: 'catalog',
        sourceId: 'catalog:a',
        maxChars: 20_000,
      }],
      totalBudgetChars: 10_000,
    }, /cannot exceed/],
  ])('rejects invalid prompt-context declarations %#', (promptContext, message) => {
    expect(() =>
      createWorkflow<unknown, State>({
        definitionId: `definition:invalid-prompt-context`,
        inputSchema,
        stateSchema,
      }).addStep('reason', {
        kind: 'reasoning',
        promptContext: promptContext as never,
      }),
    ).toThrow(message);
  });
});
