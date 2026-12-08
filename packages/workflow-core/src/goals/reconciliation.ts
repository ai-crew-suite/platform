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
import { canonicalJsonStringify, sha256Hex } from '../ir/canonical.js';
import type { JsonObject, JsonSchema } from '../ir/schema.js';
import type { ArtifactRef } from '../ports/session-and-artifact.js';
import type { Money } from '../ports/finops-ledger.js';

export interface PredicateDefinition {
  readonly id: string;
  readonly description: string;
  readonly provider: string;
  readonly configSchema: JsonSchema;
  readonly role: 'acceptance' | 'guard';
  readonly visibility: 'worker' | 'held-out';
}

export interface GoalContract {
  readonly schemaVersion: 1;
  readonly goalId: string;
  readonly tenantId: string;
  readonly title: string;
  readonly desiredOutcome: string;
  readonly target: {
    readonly entityRef: string;
    readonly repositoryUrl: string;
    readonly baseCommit: string;
    readonly allowedPaths: readonly string[];
  };
  readonly predicates: readonly PredicateDefinition[];
  readonly verifierPins: readonly { readonly provider: string; readonly version: string }[];
  readonly environmentProfile: JsonObject;
  readonly budgets: {
    readonly maxIterations: number;
    readonly maxDispatches: number;
    readonly maxElapsedMs: number;
    readonly maxCost: Money;
  };
}

export interface GoalRevision {
  readonly goalId: string;
  readonly revision: string;
  readonly contractDigest: string;
  readonly canonicalContract: GoalContract;
}

export interface GoalReconciliationSpec {
  readonly contract: GoalContract;
  readonly repairEntry: string;
  readonly approval?: GoalRevision;
}

export function compileGoalRevision(spec: GoalReconciliationSpec): GoalRevision {
  if (spec.repairEntry.trim().length === 0) throw new TypeError('Exactly one repair entry is required.');
  if (!spec.contract.predicates || spec.contract.predicates.length === 0) {
    throw new TypeError('Goal reconciliation requires at least one predicate.');
  }
  const ids = new Set(spec.contract.predicates.map(predicate => predicate.id));
  if (ids.size !== spec.contract.predicates.length) throw new TypeError('Predicate IDs must be unique.');
  const canonicalContract = Object.freeze(spec.contract);
  const contractDigest = sha256Hex(canonicalJsonStringify(canonicalContract)).toLowerCase();
  if (spec.approval && spec.approval.contractDigest !== contractDigest) {
    throw new TypeError('Approved goal revision digest mismatch.');
  }
  return Object.freeze({
    goalId: spec.contract.goalId,
    revision: spec.approval?.revision ?? '1',
    contractDigest,
    canonicalContract,
  });
}

export type PredicateVerdictKind = 'pass' | 'fail' | 'error' | 'unknown';

export interface PredicateVerdict {
  readonly predicateId: string;
  readonly verdict: PredicateVerdictKind;
  readonly summary: string;
  readonly evidenceRef: ArtifactRef;
}
