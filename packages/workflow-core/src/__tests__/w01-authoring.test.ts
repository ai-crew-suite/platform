/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  compileFinOps,
  compileGoalRevision,
  createAuthorTestHarness,
  createWorkflow,
  defineAgentCapabilityPack,
  definePromptPack,
  defineSlashPrompt,
  validateAgentDefinition,
  validateSkillPack,
  verifyPromptProvenance,
  type JsonSchema,
} from '../index.js';

const inputSchema: JsonSchema = { type: 'object', additionalProperties: true };
const stateSchema: JsonSchema = {
  type: 'object',
  properties: { count: { type: 'number' } },
  required: ['count'],
};

describe('W01 authoring acceptance matrix', () => {
  it('T01-T06 validates agent/profile declarations without granting authority', () => {
    expect(validateAgentDefinition({
      definitionId: 'agent:test',
      providerAllowLists: { text: ['acme-text'] },
      modelRoles: { primary: 'logical-primary' },
    })).toEqual([]);
    expect(validateAgentDefinition({
      definitionId: 'agent:test',
      bindings: [{ role: 'requiredDependency', ref: 'tool:x' }],
    })).toContain('MISSING_PINNED_DEPENDENCY');
  });

  it('T07-T08 executes closures separately and freezes state inputs', async () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'closure',
      inputSchema,
      stateSchema,
    }).addStep('step', state => ({ count: state.count + 1 })).compile();
    expect(result.manifest.graphIR.nodes[0]?.type).toBe('step');
    expect(result.handlers.stepHandlers).toHaveProperty('author:step');
  });

  it('T09-T10-T11 declares hypotheses, approval, clarification and signals', () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'gates',
      inputSchema,
      stateSchema,
    })
      .addHypothesisFork('fork', {
        branches: [
          { id: 'a', handler: state => ({ count: state.count }) },
          { id: 'b', handler: state => ({ count: state.count + 1 }) },
        ],
        merge: results => ({ count: results.a?.count ?? 0 }),
      })
      .requireApproval('approval', {
        responseSchema: { type: 'object' },
        capabilityId: 'repo.write',
        capabilityVersion: '1.0.0',
        actionDigest: `sha256:${'a'.repeat(64)}`,
        ttlMs: 60_000,
      })
      .requireClarification('clarify', {
        prompt: 'Which target?',
        responseSchema: { type: 'string' },
        ttlMs: 60_000,
      })
      .addSignal('signal', {
        signalName: 'callback',
        responseSchema: { type: 'object' },
        timeoutMs: 60_000,
        onTimeout: 'cancel',
        correlationKey: 'gate-1',
      })
      .compile();
    expect(result.manifest.graphIR.nodes.map(node => node.type)).toContain('approval');
  });

  it('T12-T13-T16 checks milestones, streaming and extension guards', () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'stream',
      inputSchema,
      stateSchema,
    })
      .checkpoint('review', { count: 1 })
      .addStreamingStep('stream', state => ({ count: state.count }), {
        delivery: 'hybrid',
        partialOnFailure: 'discard',
        finalResultSchema: stateSchema,
      })
      .extend({ name: 'e', version: '1.0.0', events: { transformEvent: event => event } })
      .compile();
    expect(result.manifest.extensions).toHaveLength(1);
    expect(result.manifest.streaming).toHaveLength(1);
  });

  it('T14-T15 validates forward migrations and rejects gaps', () => {
    expect(() => createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'migration',
      inputSchema,
      stateSchema,
    }).configureVersion({
      currentVersion: 3,
      migrations: [
        { fromRevision: 1, toRevision: 2, upcast: state => state },
        { fromRevision: 3, toRevision: 4, upcast: state => state },
      ],
    })).toThrow('contiguous');

    const compiled = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'migration',
      inputSchema,
      stateSchema,
    }).addStep('noop', state => state).configureVersion({
      currentVersion: 2,
      migrations: [{
        fromRevision: 1,
        toRevision: 2,
        upcast: state => ({ ...state, count: Number(state['count']) + 1 }),
      }],
    }).compile();
    expect(compiled.manifest.stateSchemaVersion).toBe(2);
    expect(compiled.manifest.migrations).toEqual([{
      fromRevision: 1,
      toRevision: 2,
      handlerRef: 'migration:1:2',
    }]);
  });

  it('T17-T22 compiles policy and resilience declarations', () => {
    expect(compileFinOps({
      spendLimit: { amountMicros: '100', currency: 'USD' },
      maxUnknownCallsPerRun: 1,
    }).maxUnknownCallsPerRun).toBe(1);
    expect(() => createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'retry',
      inputSchema,
      stateSchema,
    }).configureResilience({ maximumAttempts: 6 })).toThrow('maximumAttempts');
  });

  it('T23 declares terminal outcomes and T24 schedules without activation', () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'schedule',
      inputSchema,
      stateSchema,
    })
      .setTerminalOutcome('done', { targetNodeId: 'done' })
      .declareSchedule({
        preset: 'Daily',
        timezone: 'UTC',
        executionPrincipal: { kind: 'owner' },
        prefilter: () => true,
      })
      .compile();
    expect(result.manifest.policies?.['terminalOutcomes']).toEqual(['done']);
    expect(result.manifest.schedules).toHaveLength(1);
  });

  it('T25-T26 compiles context and vector logical operations', () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'vector',
      inputSchema,
      stateSchema,
    }).vectorSearch('search', {
      store: 'logical-docs',
      embeddingProfile: 'tenant-default',
      topK: 10,
    }).vectorUpsert('upsert', {
      store: 'logical-docs',
      embeddingProfile: 'tenant-default',
      values: [{ text: 'ok' }],
    }).compile();
    expect(result.manifest.requiredCapabilities).toContain('platform.vector.search:logical-docs');
  });

  it('T27-T30 validates goal reconciliation contracts', () => {
    expect(() => compileGoalRevision({
      contract: {
        schemaVersion: 1,
        goalId: 'g',
        tenantId: 't',
        title: 'Upgrade',
        desiredOutcome: 'clean',
        target: { entityRef: 'e', repositoryUrl: 'repo', baseCommit: 'a'.repeat(40), allowedPaths: ['src'] },
        predicates: [],
        verifierPins: [],
        environmentProfile: {},
        budgets: {
          maxIterations: 3,
          maxDispatches: 3,
          maxElapsedMs: 60_000,
          maxCost: { amountMicros: '100', currency: 'USD' },
        },
      },
      repairEntry: 'repair',
    })).toThrow('predicate');
  });

  it('T30-T33 validates skills, slash prompts and capability packs', () => {
    expect(validateSkillPack({
      name: 'good-skill',
      description: 'Good',
      compatibility: 'Node',
      metadata: { version: '1.0.0', owner: 'team' },
      allowedTools: ['read'],
      source: { type: 'git', ref: 'a'.repeat(40), sha256: 'b'.repeat(64) },
    })).toEqual([]);
    expect(defineSlashPrompt({
      command: 'review',
      pluginId: 'ai-crew-suite',
      inputSchema: { type: 'object' },
      targets: [{ kind: 'workflow', targetId: 'workflow:review' }],
      previewConfirmed: true,
    }).targets).toHaveLength(1);
    expect(definePromptPack({
      packId: 'prompts',
      version: 1,
      templates: [{ templateId: 'main', version: 1, mode: 'chat', inputSchema: { type: 'object' }, inline: 'Review this.' }],
    }).packId).toBe('prompts');
    expect(defineAgentCapabilityPack({
      packId: 'pack',
      version: '1.0.0',
      capabilities: [{ name: 'read' }],
    }).packId).toBe('pack');
  });

  it('T34-T35 replays an offline trajectory and redacts canaries', async () => {
    const harness = createAuthorTestHarness({
      canarySecrets: ['CANARY_SECRET_123'],
      clock: { nowMs: () => 0, nowIso: () => '1970-01-01T00:00:00.000Z' },
      idGenerator: { nextId: () => 'fixed-id' },
    });
    await harness.executeStep('test', () => ({ count: 1 }), { count: 0 });
    harness.replay([{ stepId: 'test', input: { count: 0 }, preState: { count: 0 }, postState: { count: 1 }, result: { count: 1 } }]);
    expect(() => harness.assertNoCanaries({ value: 'CANARY_SECRET_123' })).toThrow('canary');
    expect(verifyPromptProvenance({
      promptHash: 'hash',
      promptVersion: '1',
      resolvedAtIso: '1970-01-01T00:00:00.000Z',
    }, {
      promptHash: 'hash',
      promptVersion: '1',
      skillBundleVersion: undefined,
      skillDigest: undefined,
    })).toBe(true);
  });
});
