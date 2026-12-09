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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { CooldownRegistry } from '@ai-crew-suite/reasoning-core';
import type { Clock } from '@ai-crew-suite/workflow-core';
import type { ModelRequest } from '@ai-crew-suite/reasoning-core';
import { describe, expect, it } from 'vitest';
import { checkInferenceReadiness } from '../readiness.js';
import type { InferenceReadinessOptions, ReadinessTarget, ResolvedModelTarget } from '../index.js';

class FixedClock implements Clock {
  nowMs(): number {
    return 1_000;
  }

  nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }
}

const tenantRef = createTenantRef('tenant-readiness');
const request: ModelRequest = {
  runId: 'readiness-run',
  tenantRef,
  identity: {
    identityVersion: 1,
    tenantRef,
    initiator: { kind: 'service', servicePrincipalId: 'service:readiness' },
    connectionBindings: [],
  },
  logicalModel: { profileId: 'reasoning' },
  messages: [{ role: 'user', content: 'must-not-be-sent-to-probe' }],
  dataSensitivity: 'confidential',
};

function target(endpointId: string): ResolvedModelTarget {
  return {
    alias: 'reasoning',
    endpointId,
    credentialProfileId: `${endpointId}-profile`,
    provider: 'test-provider',
    modelId: `${endpointId}-model`,
    maximumSensitivity: 'restricted',
    tenantRef,
    enabled: true,
    model: `${endpointId}-model`,
  };
}

function dependencies(
  targets: readonly ResolvedModelTarget[],
  probe: (target: ReadinessTarget) => Promise<void>,
  classifyFailure: InferenceReadinessOptions['classifyFailure'] = () => ({
    kind: 'terminal',
  }),
) {
  const cooldowns = new CooldownRegistry(new FixedClock());
  const calls: ReadinessTarget[] = [];
  return {
    cooldowns,
    calls,
    options: {
      resolver: {
        async resolveCandidates() {
          return targets;
        },
      },
      probe: {
        async check(readinessTarget: ReadinessTarget) {
          calls.push(readinessTarget);
          await probe(readinessTarget);
        },
      },
      cooldowns,
      classifyFailure,
      candidateLimit: 3,
    } satisfies InferenceReadinessOptions,
  };
}

describe('W03 inference readiness (REQ-332)', () => {
  it('probes eligible targets without passing prompts or dispatching generation (REQ-332)', async () => {
    const setup = dependencies([target('endpoint-a')], async () => {});
    expect(await checkInferenceReadiness(request, setup.options)).toEqual({
      ready: true,
      checkedCandidates: 1,
    });
    expect(setup.calls.map(call => call.endpointId)).toEqual(['endpoint-a']);
    expect(Object.keys(setup.calls[0] ?? {}).sort()).toEqual([
      'credentialProfileId',
      'endpointId',
      'modelId',
      'provider',
    ]);
  });

  it('classifies gateway failure, cools that endpoint and probes the next candidate (REQ-332)', async () => {
    const setup = dependencies(
      [target('endpoint-a'), target('endpoint-b')],
      async targetInfo => {
        if (targetInfo.endpointId === 'endpoint-a') {
          throw new Error('synthetic timeout');
        }
      },
      error => error instanceof Error && error.message === 'synthetic timeout'
        ? { kind: 'dependency', retryAfterMs: 5_000 }
        : { kind: 'terminal' },
    );
    expect(await checkInferenceReadiness(request, setup.options)).toEqual({
      ready: true,
      checkedCandidates: 2,
    });
    expect(setup.calls.map(call => call.endpointId)).toEqual(['endpoint-a', 'endpoint-b']);
    expect(setup.cooldowns.remainingMs(CooldownRegistry.key(
      'endpoint-a',
      'endpoint-a-profile',
    ))).toBe(15_000);
  });

  it('does not rotate on principal authorization loss (REQ-332)', async () => {
    const setup = dependencies(
      [target('endpoint-a'), target('endpoint-b')],
      async () => {
        throw new Error('principal grant lost');
      },
      () => ({ kind: 'principal_auth' }),
    );
    expect(await checkInferenceReadiness(request, setup.options)).toEqual({
      ready: false,
      reason: 'principal_auth',
      checkedCandidates: 1,
    });
    expect(setup.calls).toHaveLength(1);
    expect(setup.cooldowns.remainingMs(CooldownRegistry.key(
      'endpoint-a',
      'endpoint-a-profile',
    ))).toBe(0);
  });

  it('reports the earliest cooldown when every eligible endpoint is cooling (REQ-332)', async () => {
    const setup = dependencies([target('endpoint-a'), target('endpoint-b')], async () => {});
    setup.cooldowns.recordFailure(
      CooldownRegistry.key('endpoint-a', 'endpoint-a-profile'),
      'dependency',
      30_000,
    );
    setup.cooldowns.recordFailure(
      CooldownRegistry.key('endpoint-b', 'endpoint-b-profile'),
      'dependency',
      20_000,
    );
    expect(await checkInferenceReadiness(request, setup.options)).toEqual({
      ready: false,
      reason: 'cooling_down',
      checkedCandidates: 0,
      retryAfterMs: 20_000,
    });
    expect(setup.calls).toHaveLength(0);
  });

  it('rejects a tenant mismatch before probing (REQ-332)', async () => {
    const setup = dependencies([target('endpoint-a')], async () => {});
    await expect(checkInferenceReadiness({
      ...request,
      identity: {
        ...request.identity,
        tenantRef: createTenantRef('tenant-other'),
      },
    }, setup.options)).rejects.toThrow(/verified tenant/i);
    expect(setup.calls).toHaveLength(0);
  });
});
