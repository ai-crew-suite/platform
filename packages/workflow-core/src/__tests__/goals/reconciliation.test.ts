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
  applyGoalObservation,
  canonicalJsonStringify,
  compileGoalRevision,
  createGoalReconciliationState,
  invalidateGoalEvidence,
  isGoalConverged,
  reconcileGoalIteration,
  recordGoalReconciliationUsage,
  sha256Hex,
  stopGoalReconciliation,
  toPublicGoalReconciliationResult,
} from '../../index.js';
import type {
  ArtifactRef,
  GoalContract,
  GoalObservationVector,
  GoalRevision,
} from '../../index.js';

const evidenceRef: ArtifactRef = {
  sha256: 'a'.repeat(64),
  byteLength: 12,
  tenantRef: 'tenant-a',
  runId: 'run-a',
  contentType: 'application/json',
};

function createContract(): GoalContract {
  const environmentProfile = {
    schemaVersion: 1,
    baseCommit: 'b'.repeat(40),
    containerImageDigest: `sha256:${'c'.repeat(64)}`,
    resourceLimits: {
      cpu: '2',
      memory: '4Gi',
      disk: '10Gi',
      wallClockTtlMs: 30_000,
    },
    networkPolicy: 'none',
    setupCommands: ['corepack enable'],
  };
  return {
    schemaVersion: 1,
    goalId: 'goal-a',
    tenantId: 'tenant-a',
    title: 'Repair package',
    desiredOutcome: 'All declared checks pass',
    target: {
      entityRef: 'component:default/example',
      repositoryUrl: 'https://example.test/org/repo.git',
      baseCommit: 'b'.repeat(40),
      allowedPaths: ['packages/example'],
    },
    predicates: [
      {
        id: 'tests',
        description: 'Tests pass',
        provider: 'ci',
        configSchema: { type: 'object' },
        role: 'acceptance',
        visibility: 'worker',
      },
      {
        id: 'guard',
        description: 'Policy guard passes',
        provider: 'guard',
        configSchema: { type: 'object' },
        role: 'guard',
        visibility: 'held-out',
      },
    ],
    verifierPins: [
      { provider: 'ci', version: '1' },
      { provider: 'guard', version: '2' },
    ],
    environmentProfile: {
      ...environmentProfile,
      profileDigest: sha256Hex(canonicalJsonStringify(environmentProfile)),
    },
    budgets: {
      maxIterations: 3,
      maxDispatches: 3,
      maxElapsedMs: 60_000,
      maxCost: { amountMicros: '500', currency: 'USD' },
      stuckWindow: 2,
    },
  };
}

function compile(): GoalRevision {
  return compileGoalRevision({
    contract: createContract(),
    repairEntry: 'repair',
  });
}

function observation(
  revision: GoalRevision,
  candidateDigest: string,
  verdicts: readonly ('pass' | 'fail' | 'error' | 'unknown')[],
): GoalObservationVector {
  const observedAt = '2026-12-13T00:00:00.000Z';
  return {
    candidateDigest,
    environmentProfileDigest: revision.environmentProfileDigest!,
    observedAt,
    verdicts: revision.canonicalContract.predicates.map((predicate, index) => ({
      predicateId: predicate.id,
      verdict: verdicts[index]!,
      summary: verdicts[index]!,
      score: verdicts[index] === 'pass' ? 100 : 0,
      candidateDigest,
      verifierVersion: revision.canonicalContract.verifierPins.find(
        pin => pin.provider === predicate.provider,
      )!.version,
      environmentProfileDigest: revision.environmentProfileDigest!,
      observedAt,
      evidenceRef,
    })),
  };
}

describe('goal reconciliation contract validation', () => {
  it('compiles a canonical immutable revision with predicate and environment digests', () => {
    const contract = createContract();
    const revision = compileGoalRevision({ contract, repairEntry: 'repair' });

    expect(revision.contractDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(revision.predicateCount).toBe(2);
    expect(revision.predicateDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(revision.canonicalContract)).toBe(true);
    expect(Object.isFrozen(revision.canonicalContract.predicates[0])).toBe(true);
    contract.target.allowedPaths.push('src');
    expect(revision.canonicalContract.target.allowedPaths).toEqual([
      'packages/example',
    ]);
  });

  it('rejects invalid predicate/provider and environment bindings', () => {
    const missingPin = createContract();
    const invalidVerifierContract = {
      ...missingPin,
      verifierPins: [{ provider: 'ci', version: '1' }],
    };
    expect(() => compileGoalRevision({
      contract: invalidVerifierContract,
      repairEntry: 'repair',
    })).toThrow('verifier pin');

    const duplicate = createContract();
    const duplicatePredicateContract = {
      ...duplicate,
      predicates: [duplicate.predicates[0]!, duplicate.predicates[0]!],
    };
    expect(() => compileGoalRevision({
      contract: duplicatePredicateContract,
      repairEntry: 'repair',
    })).toThrow('unique');

    const unsafeEnvironment = createContract();
    const unsafeContract = {
      ...unsafeEnvironment,
      environmentProfile: {
        ...unsafeEnvironment.environmentProfile,
        credentials: { token: 'ambient' },
      },
    };
    expect(() => compileGoalRevision({
      contract: unsafeContract,
      repairEntry: 'repair',
    })).toThrow('credential-free');
  });

  it('rejects child delegation that widens budget, provider, or path scope', () => {
    const contract = createContract();
    const invalidChild = {
      ...contract,
      childDelegation: {
        maxDepth: 1,
        maxIterations: 4,
        maxDispatches: 1,
        maxElapsedMs: 1_000,
        maxCost: { amountMicros: '1', currency: 'USD' },
        allowedProviders: ['ci'],
        allowedPaths: ['packages/example'],
        resultSchema: { type: 'object' },
      },
    };
    expect(() => compileGoalRevision({
      contract: invalidChild,
      repairEntry: 'repair',
    })).toThrow('widen');
  });
});

describe('goal observation and convergence', () => {
  it('requires the complete bound vector and all predicates to pass', () => {
    const revision = compile();
    const passing = observation(revision, 'candidate-a', ['pass', 'pass']);

    expect(isGoalConverged(revision, 'candidate-a', passing)).toBe(true);
    expect(isGoalConverged(
      revision,
      'candidate-a',
      { ...passing, verdicts: passing.verdicts.slice(1) },
    )).toBe(false);
    expect(isGoalConverged(
      revision,
      'candidate-b',
      passing,
    )).toBe(false);
    expect(isGoalConverged(
      revision,
      'candidate-a',
      observation(revision, 'candidate-a', ['pass', 'unknown']),
    )).toBe(false);
  });

  it('invalidates all prior evidence after a candidate changes', () => {
    const revision = compile();
    let state = createGoalReconciliationState(revision, 'candidate-a');
    state = applyGoalObservation(
      state,
      revision,
      observation(revision, 'candidate-a', ['pass', 'fail']),
    );
    expect(state.currentObservation).toBeDefined();

    state = invalidateGoalEvidence(state, 'candidate-b');
    expect(state.currentObservation).toBeUndefined();
    expect(state.staleEvidence).toBe(true);
    state = applyGoalObservation(
      state,
      revision,
      observation(revision, 'candidate-a', ['pass', 'pass']),
    );
    expect(state.stopReason).toBeUndefined();
    expect(state.currentObservation).toBeUndefined();
  });
});

describe('logical-run budgets and honest stops', () => {
  it('provides one pure worker Activity transition API', () => {
    const revision = compile();
    const initial = createGoalReconciliationState(revision, 'candidate-a');
    const output = reconcileGoalIteration({
      revision,
      state: initial,
      candidateDigest: 'candidate-a',
      usage: { iterations: 1 },
      observation: observation(revision, 'candidate-a', ['pass', 'pass']),
    });

    expect(output.state.stopReason).toBe('converged');
    expect(output.state.iterations).toBe(1);
    expect(initial.iterations).toBe(0);
  });

  it('tracks usage monotonically and stops on an exhausted independent cap', () => {
    const revision = compile();
    let state = createGoalReconciliationState(revision, 'candidate-a');
    state = recordGoalReconciliationUsage(state, {
      iterations: 2,
      dispatches: 1,
      elapsedMs: 10_000,
      cost: { amountMicros: '100', currency: 'USD' },
    });
    state = recordGoalReconciliationUsage(state, {
      iterations: 1,
      elapsedMs: 50_000,
      cost: { amountMicros: '100', currency: 'USD' },
    });
    state = applyGoalObservation(
      state,
      revision,
      observation(revision, 'candidate-a', ['fail', 'pass']),
    );

    expect(state).toMatchObject({
      iterations: 3,
      dispatches: 1,
      elapsedMs: 60_000,
      stopReason: 'budget_exhausted',
    });
    expect(state.cost).toEqual({ amountMicros: '200', currency: 'USD' });
  });

  it('detects repeated identical non-improving failures independently of caps', () => {
    const revision = compile();
    let state = createGoalReconciliationState(revision, 'candidate-a');
    state = applyGoalObservation(
      state,
      revision,
      observation(revision, 'candidate-a', ['fail', 'pass']),
    );
    expect(state.stopReason).toBeUndefined();
    state = applyGoalObservation(
      state,
      revision,
      observation(revision, 'candidate-a', ['fail', 'pass']),
    );
    expect(state.stopReason).toBe('stuck');
  });

  it('uses only exact stop reasons and exports no internal state', () => {
    const revision = compile();
    const converged = applyGoalObservation(
      createGoalReconciliationState(revision, 'candidate-a'),
      revision,
      observation(revision, 'candidate-a', ['pass', 'pass']),
    );
    const result = toPublicGoalReconciliationResult(converged);
    expect(result.stopReason).toBe('converged');
    expect(result).not.toHaveProperty('iterations');
    expect(result).not.toHaveProperty('currentObservation');
    expect(result).not.toHaveProperty('lastFailure');

    const blocked = stopGoalReconciliation(
      createGoalReconciliationState(revision, 'candidate-a'),
      'policy_blocked',
    );
    expect(toPublicGoalReconciliationResult(blocked).stopReason)
      .toBe('policy_blocked');
    const aborted = stopGoalReconciliation(
      createGoalReconciliationState(revision, 'candidate-a'),
      'aborted',
    );
    expect(toPublicGoalReconciliationResult(aborted).stopReason).toBe('aborted');
  });

  it('refuses to publish active internal state', () => {
    expect(() => toPublicGoalReconciliationResult(
      createGoalReconciliationState(compile(), 'candidate-a'),
    )).toThrow('terminal');
  });
});
