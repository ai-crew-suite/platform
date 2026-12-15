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
  AgentContextBindingError,
  compileFinOps,
  compileResilience,
  compileThrottling,
  createAgentContext,
  createFrozenJsonSnapshot,
  createWorkflow,
  defineAgentDefinition,
  freezeCapabilityRegistry,
  freezeSlashPromptRegistry,
  toPublicAgentDefinition,
  validateAndMergeStateDelta,
} from '../index.js';
import type { PrincipalRef } from '../index.js';

const principal: PrincipalRef = {
  kind: 'user',
  entityRef: 'user:default/alice',
};
const stateSchema = {
  type: 'object',
  properties: {
    count: { type: 'number' },
  },
  required: ['count'],
  additionalProperties: false,
} as const;

describe('Track 4 governed authoring runtime contracts', () => {
  it('fails closed for every unbound governed AgentContext port', async () => {
    const context = createAgentContext('tenant-a', principal, 'run-1');

    await expect(context.model.invoke({ prompt: 'hello' }))
      .rejects.toBeInstanceOf(AgentContextBindingError);
    await expect(context.capability.dispatch('read'))
      .rejects.toBeInstanceOf(AgentContextBindingError);
    await expect(context.memory.read('key'))
      .rejects.toBeInstanceOf(AgentContextBindingError);
    await expect(context.artifacts.offload({
      sha256: 'a'.repeat(64),
      byteLength: 1,
      tenantRef: 'tenant-a',
      runId: 'run-1',
      contentType: 'application/json',
      bytes: new Uint8Array([1]),
    })).rejects.toBeInstanceOf(AgentContextBindingError);
    await expect(context.audit.record('run.started', { runId: 'run-1' }))
      .rejects.toBeInstanceOf(AgentContextBindingError);
  });

  it('deep freezes snapshots and rejects malformed or undeclared state deltas', () => {
    const frozen = createFrozenJsonSnapshot({ nested: { value: 1 }, count: 0 });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.nested)).toBe(true);
    expect(() => {
      (frozen.nested as { value: number }).value = 2;
    }).toThrow();

    expect(validateAndMergeStateDelta(
      { count: 0 },
      { count: 1 },
      stateSchema,
    )).toEqual({ count: 1 });
    expect(() => validateAndMergeStateDelta(
      { count: 0 },
      { unexpected: true },
      stateSchema,
    )).toThrow('Unexpected property');
    expect(() => validateAndMergeStateDelta(
      { count: 0 },
      { count: 'invalid' },
      stateSchema,
    )).toThrow('Expected number');
  });

  it('compiles approval, signal, and milestone nodes as distinct durable IR', () => {
    const result = createWorkflow<unknown, { readonly count: number }>({
      definitionId: 'durable-nodes',
      inputSchema: { type: 'object' },
      stateSchema,
    })
      .requireApproval('approval', {
        responseSchema: { type: 'object' },
        capabilityId: 'repo.write',
        capabilityVersion: '1',
        actionDigest: `sha256:${'a'.repeat(64)}`,
        ttlMs: 1_000,
      })
      .waitForSignal('callback', {
        signalName: 'deploy-complete',
        responseSchema: { type: 'object', properties: { count: { type: 'number' } } },
        timeoutMs: 1_000,
        onTimeout: 'cancel',
        correlationKey: 'deployment-1',
      })
      .checkpointMilestone('committed', { count: 1 }, stateSchema)
      .compile();

    expect(result.manifest.graphIR.nodes.map(node => node.type)).toEqual([
      'approval',
      'external_signal',
      'checkpoint_milestone',
    ]);
    expect(result.manifest.graphIR.nodes[1]).toMatchObject({
      correlationKey: 'deployment-1',
      timeoutMs: 1_000,
    });
    expect(result.manifest.graphIR.nodes[2]).toMatchObject({
      name: 'committed',
      dataDigest: expect.stringMatching(/^sha256:/),
    });
  });

  it('enforces prompt secrecy, control admission, and frozen registries', () => {
    const definition = defineAgentDefinition({
      definitionId: 'profile',
      instructions: 'Internal system instructions',
      controls: [{
        optionId: 'balanced',
        version: 1,
        scope: 'run',
        parameters: { temperature: 0.2 },
      }],
      requiredCapabilities: ['read'],
    });
    expect(toPublicAgentDefinition(definition)).not.toHaveProperty('instructions');
    expect(() => defineAgentDefinition({
      definitionId: 'duplicate',
      controls: [
        { optionId: 'one', version: 1, scope: 'run', parameters: { temperature: 0 } },
        { optionId: 'two', version: 1, scope: 'run', parameters: { temperature: 0 } },
      ],
    })).toThrow('Duplicate');
    expect(() => defineAgentDefinition({
      definitionId: 'unknown',
      controls: [{
        optionId: 'unsafe',
        version: 1,
        scope: 'run',
        parameters: { max_tokens: 100 },
      }],
    })).toThrow('INVALID_CONTROL_OPTION');
    expect(() => createWorkflow<unknown, { count: number }>({
      definitionId: 'overlap',
      inputSchema: { type: 'object' },
      stateSchema,
      requiredCapabilities: ['read'],
      optionalCapabilities: ['read'],
    })).toThrow('both required and optional');

    expect(Object.isFrozen(freezeCapabilityRegistry(['read', 'write']))).toBe(true);
    expect(() => freezeCapabilityRegistry(['read', 'read'])).toThrow('unique');
    expect(Object.isFrozen(freezeSlashPromptRegistry([{
      command: 'review',
      pluginId: 'ai-crew-suite',
      inputSchema: { type: 'object' },
      targets: [{ kind: 'workflow', targetId: 'review' }],
      previewConfirmed: true,
    }]))).toBe(true);
  });

  it('compiles FinOps, throttling, and resilience ceilings monotonically', () => {
    expect(compileFinOps({
      spendLimit: { amountMicros: 100n, currency: 'USD' },
      stepLimit: 1,
    })).toMatchObject({
      spendLimit: { amountMicros: '100', currency: 'USD' },
      maxUnknownCallsPerRun: 1,
    });
    expect(compileThrottling({
      maxConcurrentCalls: 20,
      callsPerMinute: 100,
      platformCeiling: 10,
    })).toMatchObject({
      maxConcurrentCalls: 10,
      callsPerMinute: 10,
    });
    expect(compileResilience({})).toMatchObject({
      maximumAttempts: 2,
      backoffCoefficient: 2,
      maximumIntervalMs: 60_000,
      startToCloseTimeoutMs: 600_000,
    });
    expect(() => compileFinOps({ maxUnknownCallsPerRun: 0 })).toThrow();
    expect(() => compileThrottling({ platformCeiling: 0 })).toThrow();
    expect(() => compileResilience({ maximumAttempts: 6 })).toThrow();
  });
});
