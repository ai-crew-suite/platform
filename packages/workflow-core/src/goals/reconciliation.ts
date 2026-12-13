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
import {
  addMoney,
  compareMoney,
  parseDecimalAmount,
} from '../ports/finops-ledger.js';
import type { Money } from '../ports/finops-ledger.js';

/** Predicate configuration admitted for one typed verifier provider. */
export interface PredicateDefinition {
  readonly id: string;
  readonly description: string;
  readonly provider: string;
  readonly configSchema: JsonSchema;
  readonly role: 'acceptance' | 'guard';
  readonly visibility: 'worker' | 'held-out';
}

/** A child repair agent's maximum delegated authority and resources. */
export interface GoalChildDelegation {
  readonly maxDepth: number;
  readonly maxIterations: number;
  readonly maxDispatches: number;
  readonly maxElapsedMs: number;
  readonly maxCost: Money;
  readonly allowedProviders: readonly string[];
  readonly allowedPaths: readonly string[];
  readonly resultSchema: JsonSchema;
}

/** Proposal for an approved, immutable reconciliation boundary. */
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
  readonly childDelegation?: GoalChildDelegation;
  readonly budgets: {
    readonly maxIterations: number;
    readonly maxDispatches: number;
    readonly maxElapsedMs: number;
    readonly maxCost: Money;
    readonly stuckWindow?: number;
  };
}

/** Canonical approved identity used to admit a logical reconciliation run. */
export interface GoalRevision {
  readonly goalId: string;
  readonly revision: string;
  readonly contractDigest: string;
  readonly canonicalContract: GoalContract;
  readonly predicateCount?: number;
  readonly predicateDigest?: string;
  readonly environmentProfileDigest?: string;
}

/** Authoring-time reconciliation declaration retained in portable graph IR. */
export interface GoalReconciliationSpec {
  readonly contract: GoalContract;
  readonly repairEntry: string;
  readonly approval?: GoalRevision;
}

/** Validates and canonicalizes a goal proposal into a digest-bound revision. */
export function compileGoalRevision(spec: GoalReconciliationSpec): GoalRevision {
  if (
    typeof spec.repairEntry !== 'string' ||
    spec.repairEntry.trim().length === 0
  ) {
    throw new TypeError('Exactly one repair entry is required.');
  }

  validateGoalContract(spec.contract);
  const canonicalContract = freezeContractCanonicalCopy(spec.contract);
  const contractDigest = sha256Hex(canonicalJsonStringify(canonicalContract));
  const predicateDigest = sha256Hex(
    canonicalJsonStringify(canonicalContract.predicates),
  );
  const environmentProfile = canonicalContract.environmentProfile;
  const environmentProfileDigest = sha256Hex(
    canonicalJsonStringify(
      Object.fromEntries(
        Object.entries(environmentProfile).filter(([key]) => key !== 'profileDigest'),
      ),
    ),
  );

  if (spec.approval) {
    if (
      spec.approval.goalId !== canonicalContract.goalId ||
      spec.approval.contractDigest !== contractDigest ||
      spec.approval.predicateCount !== undefined &&
        spec.approval.predicateCount !== canonicalContract.predicates.length ||
      spec.approval.predicateDigest !== undefined &&
        spec.approval.predicateDigest !== predicateDigest
    ) {
      throw new TypeError('Approved goal revision digest mismatch.');
    }
  }

  return Object.freeze({
    goalId: canonicalContract.goalId,
    revision: spec.approval?.revision ?? '1',
    contractDigest,
    canonicalContract,
    predicateCount: canonicalContract.predicates.length,
    predicateDigest,
    environmentProfileDigest,
  });
}

/** Validates every admission, verifier, environment, and delegation bound. */
export function validateGoalContract(contract: GoalContract): void {
  if (!isRecord(contract) || contract.schemaVersion !== 1) {
    throw new TypeError('Goal contract schemaVersion must be 1.');
  }
  requireNonEmptyStrings(contract, [
    'goalId',
    'tenantId',
    'title',
    'desiredOutcome',
  ]);
  validateTarget(contract.target);

  if (!Array.isArray(contract.predicates) || contract.predicates.length === 0) {
    throw new TypeError('Goal reconciliation requires at least one predicate.');
  }
  const predicateIds = new Set<string>();
  for (const predicate of contract.predicates) {
    if (!isRecord(predicate)) throw new TypeError('Predicate definition is invalid.');
    const id = predicate['id'];
    const description = predicate['description'];
    const provider = predicate['provider'];
    const configSchema = predicate['configSchema'];
    const role = predicate['role'];
    const visibility = predicate['visibility'];
    for (const field of ['id', 'description', 'provider'] as const) {
      if (!isNonEmptyString(predicate[field])) {
        throw new TypeError(`Predicate ${field} must be non-empty.`);
      }
    }
    if (predicateIds.has(String(id))) {
      throw new TypeError('Predicate IDs must be unique.');
    }
    predicateIds.add(String(id));
    if (!isRecord(configSchema)) {
      throw new TypeError(`Predicate ${String(id)} requires a config schema.`);
    }
    if (role !== 'acceptance' && role !== 'guard') {
      throw new TypeError(`Predicate ${String(id)} has an invalid role.`);
    }
    if (visibility !== 'worker' && visibility !== 'held-out') {
      throw new TypeError(`Predicate ${String(id)} has invalid visibility.`);
    }
    void description;
    void provider;
  }

  validateVerifierPins(contract);
  validateEnvironmentProfile(
    contract.environmentProfile,
    contract.target.baseCommit,
    contract.budgets.maxElapsedMs,
  );
  validateBudgets(contract.budgets);
  validateChildDelegation(contract);
}

/** Four-state verifier result. Unknown and error never imply success. */
export type PredicateVerdictKind = 'pass' | 'fail' | 'error' | 'unknown';

/** Backward-compatible verdict declaration; bound fields are checked at evaluation. */
export interface PredicateVerdict {
  readonly predicateId: string;
  readonly verdict: PredicateVerdictKind;
  readonly summary: string;
  readonly score?: number;
  readonly candidateDigest?: string;
  readonly verifierVersion?: string;
  readonly environmentProfileDigest?: string;
  readonly observedAt?: string;
  readonly evidenceRef: ArtifactRef;
}

/** One complete observation vector bound to a candidate and environment. */
export interface GoalObservationVector {
  readonly candidateDigest: string;
  readonly environmentProfileDigest: string;
  readonly observedAt: string;
  readonly verdicts: readonly PredicateVerdict[];
}

/** Exact stop taxonomy exposed to durable workers and projections. */
export type GoalReconciliationStopReason =
  | 'converged'
  | 'budget_exhausted'
  | 'stuck'
  | 'policy_blocked'
  | 'aborted';

/** Durable phase of an admitted logical reconciliation run. */
export type GoalReconciliationPhase =
  | 'admitted'
  | 'observing'
  | 'repairing'
  | 'verifying'
  | 'terminal';

interface FailureSnapshot {
  readonly predicateIds: readonly string[];
  readonly scores: Readonly<Record<string, number>>;
}

/**
 * Internal durable state for a logical run. Workers may restore and update this
 * value, but it must not be passed directly through publication boundaries.
 */
export interface GoalReconciliationState {
  readonly goalId: string;
  readonly revision: string;
  readonly contractDigest: string;
  readonly phase: GoalReconciliationPhase;
  readonly candidateDigest: string;
  readonly iterations: number;
  readonly dispatches: number;
  readonly elapsedMs: number;
  readonly cost: Money;
  readonly currentObservation?: GoalObservationVector;
  readonly staleEvidence: boolean;
  readonly noProgressIterations: number;
  readonly lastFailure?: FailureSnapshot;
  readonly stopReason?: GoalReconciliationStopReason;
}

/** A cumulative usage delta recorded by the logical-run owner. */
export interface GoalReconciliationUsage {
  readonly iterations?: number;
  readonly dispatches?: number;
  readonly elapsedMs?: number;
  readonly cost?: Money;
}

/** Pure input for one worker-owned reconciliation Activity transition. */
export interface ReconcileGoalIterationInput {
  readonly revision: GoalRevision;
  readonly state: GoalReconciliationState;
  readonly candidateDigest: string;
  readonly usage?: GoalReconciliationUsage;
  readonly observation: GoalObservationVector;
}

/** Safe result exposed outside the reconciliation implementation. */
export interface PublicGoalReconciliationResult {
  readonly goalId: string;
  readonly revision: string;
  readonly stopReason: GoalReconciliationStopReason;
  readonly candidateDigest: string;
  readonly evidenceRefs: readonly ArtifactRef[];
}

/** Output from one pure reconciliation Activity transition. */
export interface ReconcileGoalIterationOutput {
  readonly state: GoalReconciliationState;
}

/** Creates isolated durable state from an already admitted approved revision. */
export function createGoalReconciliationState(
  revision: GoalRevision,
  candidateDigest: string,
): GoalReconciliationState {
  validateRevisionIdentity(revision);
  if (!isNonEmptyString(candidateDigest)) {
    throw new TypeError('Candidate digest must be non-empty.');
  }
  return Object.freeze({
    goalId: revision.goalId,
    revision: revision.revision,
    contractDigest: revision.contractDigest,
    phase: 'admitted' as const,
    candidateDigest,
    iterations: 0,
    dispatches: 0,
    elapsedMs: 0,
    cost: Object.freeze({
      amountMicros: '0',
      currency: revision.canonicalContract.budgets.maxCost.currency,
    }),
    staleEvidence: false,
    noProgressIterations: 0,
  });
}

/** Returns fresh state with all evidence invalidated after a candidate change. */
export function invalidateGoalEvidence(
  state: GoalReconciliationState,
  candidateDigest: string,
): GoalReconciliationState {
  assertActiveState(state);
  if (!isNonEmptyString(candidateDigest)) {
    throw new TypeError('Candidate digest must be non-empty.');
  }
  if (state.candidateDigest === candidateDigest && !state.staleEvidence) {
    return state;
  }
  const {
    currentObservation: _currentObservation,
    lastFailure: _lastFailure,
    stopReason: _stopReason,
    ...retained
  } = state;
  return Object.freeze({
    ...retained,
    candidateDigest,
    phase: 'repairing',
    staleEvidence: true,
    noProgressIterations: 0,
  });
}

/** Adds one usage delta without allowing retries or restarts to reset totals. */
export function recordGoalReconciliationUsage(
  state: GoalReconciliationState,
  usage: GoalReconciliationUsage,
): GoalReconciliationState {
  assertActiveState(state);
  const iterations = addCounter(state.iterations, usage.iterations, 'iterations');
  const dispatches = addCounter(state.dispatches, usage.dispatches, 'dispatches');
  const elapsedMs = addCounter(state.elapsedMs, usage.elapsedMs, 'elapsedMs');
  if (
    usage.cost !== undefined &&
    parseDecimalAmount(usage.cost.amountMicros) < 0n
  ) {
    throw new RangeError('Goal reconciliation usage cost cannot be negative.');
  }
  const cost = usage.cost === undefined ? state.cost : addMoney(state.cost, usage.cost);
  if (parseDecimalAmount(cost.amountMicros) < 0n) {
    throw new RangeError('Goal reconciliation cost cannot be negative.');
  }
  return Object.freeze({
    ...state,
    phase: dispatches > state.dispatches ? 'repairing' : state.phase,
    iterations,
    dispatches,
    elapsedMs,
    cost,
  });
}

/**
 * Checks a complete vector without mutating state. Stale or partial evidence
 * returns false; it can never converge accidentally.
 */
export function isGoalConverged(
  revision: GoalRevision,
  candidateDigest: string,
  observation: GoalObservationVector,
): boolean {
  validateRevisionIdentity(revision);
  const predicates = revision.canonicalContract.predicates;
  if (
    observation.candidateDigest !== candidateDigest ||
    observation.environmentProfileDigest !== revision.environmentProfileDigest ||
    observation.verdicts.length !== predicates.length
  ) {
    return false;
  }

  const verdicts = new Map<string, PredicateVerdict>();
  for (const verdict of observation.verdicts) {
    if (
      verdicts.has(verdict.predicateId) ||
      !validateBoundVerdict(verdict, revision, candidateDigest, observation)
    ) {
      return false;
    }
    verdicts.set(verdict.predicateId, verdict);
  }

  return predicates.every(predicate => {
    const verdict = verdicts.get(predicate.id);
    return verdict !== undefined && verdict.verdict === 'pass';
  });
}

/**
 * Applies a full verifier observation and deterministically selects the next
 * terminal reason, or leaves the run in its next repair/verify phase.
 */
export function applyGoalObservation(
  state: GoalReconciliationState,
  revision: GoalRevision,
  observation: GoalObservationVector,
): GoalReconciliationState {
  assertActiveState(state);
  assertStateRevision(state, revision);
  const expectedCount = revision.canonicalContract.predicates.length;
  if (
    observation.verdicts.length !== expectedCount ||
    new Set(observation.verdicts.map(verdict => verdict.predicateId)).size !==
      expectedCount
  ) {
    throw new TypeError('Observation must contain the complete unique predicate vector.');
  }
  const expectedPredicateIds = new Set(
    revision.canonicalContract.predicates.map(predicate => predicate.id),
  );
  if (observation.verdicts.some(
    verdict => !expectedPredicateIds.has(verdict.predicateId),
  )) {
    throw new TypeError('Observation contains an unbound predicate verdict.');
  }

  if (
    observation.candidateDigest !== state.candidateDigest ||
    observation.environmentProfileDigest !== revision.environmentProfileDigest
  ) {
    const {
      currentObservation: _currentObservation,
      lastFailure: _lastFailure,
      stopReason: _stopReason,
      ...retained
    } = state;
    return Object.freeze({
      ...retained,
      phase: 'verifying',
      staleEvidence: true,
    });
  }

  const converged = isGoalConverged(
    revision,
    state.candidateDigest,
    observation,
  );
  const overBudget = isGoalBudgetExhausted(state, revision.canonicalContract);
  const snapshot = failureSnapshot(
    observation,
    revision.canonicalContract.predicates,
  );
  const noProgress = isNoProgress(snapshot, state.lastFailure);
  const noProgressIterations = converged
    ? 0
    : noProgress
      ? state.noProgressIterations + 1
      : 1;
  const stuck =
    !converged &&
    noProgressIterations >=
      (revision.canonicalContract.budgets.stuckWindow ?? 3);

  let stopReason: GoalReconciliationStopReason | undefined;
  if (converged) stopReason = 'converged';
  else if (overBudget) stopReason = 'budget_exhausted';
  else if (stuck) stopReason = 'stuck';

  const {
    lastFailure: _lastFailure,
    stopReason: _stopReason,
    ...retained
  } = state;
  return Object.freeze({
    ...retained,
    phase: stopReason === undefined ? 'repairing' : 'terminal',
    currentObservation: deepFreeze(observation),
    staleEvidence: false,
    noProgressIterations,
    ...(stopReason === 'converged' ? {} : { lastFailure: snapshot }),
    ...(stopReason === undefined ? {} : { stopReason }),
  });
}

/**
 * Executes one deterministic reconciliation transition for a registered
 * worker Activity. This function has no Temporal or worker dependencies.
 *
 * The worker persists the returned internal state. It must use
 * `toPublicGoalReconciliationResult` before exposing terminal output.
 */
export function reconcileGoalIteration(
  input: ReconcileGoalIterationInput,
): ReconcileGoalIterationOutput {
  let state = input.state;
  assertStateRevision(state, input.revision);
  if (input.usage !== undefined) {
    state = recordGoalReconciliationUsage(state, input.usage);
  }
  if (input.candidateDigest !== state.candidateDigest) {
    state = invalidateGoalEvidence(state, input.candidateDigest);
  }
  return Object.freeze({
    state: applyGoalObservation(state, input.revision, input.observation),
  });
}

/** Records an authorized stop without exposing an internal publication path. */
export function stopGoalReconciliation(
  state: GoalReconciliationState,
  stopReason: Extract<
    GoalReconciliationStopReason,
    'policy_blocked' | 'aborted'
  >,
): GoalReconciliationState {
  assertActiveState(state);
  return Object.freeze({
    ...state,
    phase: 'terminal',
    stopReason,
  });
}

/**
 * Projects terminal internal state to the sole publishable result shape.
 * Internal counters, repair evidence, failure signatures, and transition APIs
 * are intentionally absent.
 */
export function toPublicGoalReconciliationResult(
  state: GoalReconciliationState,
): PublicGoalReconciliationResult {
  if (state.phase !== 'terminal' || state.stopReason === undefined) {
    throw new TypeError('Only terminal goal reconciliation state can be published.');
  }
  const evidenceRefs = state.currentObservation?.verdicts
    .map(verdict => deepFreeze(verdict.evidenceRef)) ?? [];
  return Object.freeze({
    goalId: state.goalId,
    revision: state.revision,
    stopReason: state.stopReason,
    candidateDigest: state.candidateDigest,
    evidenceRefs: Object.freeze(evidenceRefs),
  });
}

function validateTarget(target: GoalContract['target']): void {
  if (!isRecord(target)) throw new TypeError('Goal target is required.');
  requireNonEmptyStrings(target, [
    'entityRef',
    'repositoryUrl',
    'baseCommit',
  ]);
  if (!Array.isArray(target.allowedPaths) || target.allowedPaths.length === 0) {
    throw new TypeError('Goal target requires at least one allowed path.');
  }
  const paths = new Set<string>();
  for (const path of target.allowedPaths) {
    if (
      !isNonEmptyString(path) ||
      path.startsWith('/') ||
      path.split('/').some(segment => segment === '..')
    ) {
      throw new TypeError('Goal target allowed paths are invalid.');
    }
    if (paths.has(path)) throw new TypeError('Goal target allowed paths must be unique.');
    paths.add(path);
  }
}

function validateVerifierPins(contract: GoalContract): void {
  if (!Array.isArray(contract.verifierPins) || contract.verifierPins.length === 0) {
    throw new TypeError('Every predicate provider requires a verifier pin.');
  }
  const pins = new Map<string, string>();
  for (const pin of contract.verifierPins) {
    const provider = pin?.['provider'];
    const version = pin?.['version'];
    if (
      !isRecord(pin) ||
      !isNonEmptyString(provider) ||
      !isNonEmptyString(version) ||
      pins.has(provider)
    ) {
      throw new TypeError('Verifier pins must be unique and fully bound.');
    }
    pins.set(provider, version);
  }
  for (const provider of new Set(contract.predicates.map(predicate => predicate.provider))) {
    if (!pins.has(provider)) {
      throw new TypeError(`Predicate provider ${provider} has no verifier pin.`);
    }
  }
  if ([...pins.keys()].some(provider =>
    !contract.predicates.some(predicate => predicate.provider === provider)
  )) {
    throw new TypeError('Verifier pins cannot widen predicate provider scope.');
  }
}

function validateEnvironmentProfile(
  profile: JsonObject,
  baseCommit: string,
  maxElapsedMs: number,
): void {
  if (!isRecord(profile)) {
    throw new TypeError('Goal environment profile is required.');
  }
  if (
    profile['schemaVersion'] !== 1 ||
    profile['baseCommit'] !== baseCommit ||
    !/^sha256:[a-f0-9]{64}$/.test(String(profile['containerImageDigest'] ?? ''))
  ) {
    throw new TypeError('Goal environment image and base commit must be pinned.');
  }
  const limits = profile['resourceLimits'];
  if (
    !isRecord(limits) ||
    !isNonEmptyString(limits['cpu']) ||
    !isNonEmptyString(limits['memory']) ||
    !isNonEmptyString(limits['disk']) ||
    !isPositiveSafeInteger(limits['wallClockTtlMs']) ||
    limits['wallClockTtlMs'] > maxElapsedMs
  ) {
    throw new TypeError('Goal environment resource limits exceed the run bounds.');
  }
  if (profile['networkPolicy'] !== 'none' && profile['networkPolicy'] !== 'allowlist') {
    throw new TypeError('Goal environment network policy must be none or allowlist.');
  }
  if (profile['networkPolicy'] === 'allowlist') {
    const allowlist = profile['networkAllowlist'];
    if (
      !Array.isArray(allowlist) ||
      allowlist.length === 0 ||
      !allowlist.every(isNonEmptyString)
    ) {
      throw new TypeError('Allowlisted network policy requires explicit destinations.');
    }
  } else if (profile['networkAllowlist'] !== undefined) {
    throw new TypeError('None network policy cannot declare an allowlist.');
  }
  if (
    !Array.isArray(profile['setupCommands']) ||
    !profile['setupCommands'].every(isNonEmptyString) ||
    profile['inheritCredentials'] === true ||
    profile['credentials'] !== undefined
  ) {
    throw new TypeError('Goal environment setup must be deterministic and credential-free.');
  }

  const profileDigestInput = Object.fromEntries(
    Object.entries(profile).filter(([key]) => key !== 'profileDigest'),
  );
  const computedProfileDigest = sha256Hex(
    canonicalJsonStringify(profileDigestInput),
  );
  if (profile['profileDigest'] !== computedProfileDigest) {
    throw new TypeError('Goal environment profile digest mismatch.');
  }
}

function validateBudgets(budgets: GoalContract['budgets']): void {
  if (!isRecord(budgets)) throw new TypeError('Goal reconciliation budgets are required.');
  for (const field of [
    'maxIterations',
    'maxDispatches',
    'maxElapsedMs',
  ] as const) {
    if (!isPositiveSafeInteger(budgets[field])) {
      throw new TypeError(`Goal budget ${field} must be a positive safe integer.`);
    }
  }
  if (
    budgets.stuckWindow !== undefined &&
    (!isPositiveSafeInteger(budgets.stuckWindow) ||
      budgets.stuckWindow > budgets.maxIterations)
  ) {
    throw new TypeError('Goal stuck window must fit within the iteration budget.');
  }
  validateMoney(budgets.maxCost);
}

function validateChildDelegation(contract: GoalContract): void {
  const child = contract.childDelegation;
  if (child === undefined) return;
  if (!isRecord(child)) throw new TypeError('Child delegation is invalid.');
  if (
    !isPositiveSafeInteger(child.maxDepth) ||
    !isPositiveSafeInteger(child.maxIterations) ||
    !isPositiveSafeInteger(child.maxDispatches) ||
    !isPositiveSafeInteger(child.maxElapsedMs) ||
    child.maxIterations > contract.budgets.maxIterations ||
    child.maxDispatches > contract.budgets.maxDispatches ||
    child.maxElapsedMs > contract.budgets.maxElapsedMs ||
    compareMoney(child.maxCost, contract.budgets.maxCost) > 0 ||
    !isRecord(child.resultSchema) ||
    !Array.isArray(child.allowedProviders) ||
    !Array.isArray(child.allowedPaths)
  ) {
    throw new TypeError('Child delegation cannot widen parent bounds.');
  }
  validateMoney(child.maxCost);
  const providerSet = new Set(
    contract.predicates.map(predicate => predicate.provider),
  );
  if (
    child.allowedProviders.some(provider =>
      !isNonEmptyString(provider) || !providerSet.has(provider)
    ) ||
    child.allowedPaths.some(path =>
      !isNonEmptyString(path) || !contract.target.allowedPaths.includes(path)
    )
  ) {
    throw new TypeError('Child delegation scope cannot widen parent authority.');
  }
}

function validateMoney(money: Money): void {
  if (
    !isRecord(money) ||
    !/^[A-Z]{3}$/.test(money.currency) ||
    parseDecimalAmount(money.amountMicros) < 0n
  ) {
    throw new RangeError('Goal money must use non-negative integer micros and currency.');
  }
}

function validateRevisionIdentity(revision: GoalRevision): void {
  validateGoalContract(revision.canonicalContract);
  const compiled = compileGoalRevision({
    contract: revision.canonicalContract,
    repairEntry: '__admission__',
  });
  if (
    revision.goalId !== compiled.goalId ||
    revision.contractDigest !== compiled.contractDigest ||
    !isNonEmptyString(revision.revision) ||
    !/^[a-f0-9]{64}$/.test(revision.contractDigest) ||
    revision.predicateCount !== undefined &&
      revision.predicateCount !== compiled.predicateCount ||
    revision.predicateDigest !== undefined &&
      revision.predicateDigest !== compiled.predicateDigest ||
    revision.environmentProfileDigest !== compiled.environmentProfileDigest
  ) {
    throw new TypeError('Goal revision identity is inconsistent.');
  }
}

function validateBoundVerdict(
  verdict: PredicateVerdict,
  revision: GoalRevision,
  candidateDigest: string,
  observation: GoalObservationVector,
): boolean {
  const predicate = revision.canonicalContract.predicates.find(
    item => item.id === verdict.predicateId,
  );
  const pin = revision.canonicalContract.verifierPins.find(
    item => item.provider === predicate?.provider,
  );
  return predicate !== undefined &&
    pin !== undefined &&
    (verdict.verdict === 'pass' ||
      verdict.verdict === 'fail' ||
      verdict.verdict === 'error' ||
      verdict.verdict === 'unknown') &&
    verdict.candidateDigest === candidateDigest &&
    verdict.environmentProfileDigest === observation.environmentProfileDigest &&
    verdict.verifierVersion === pin.version &&
    verdict.observedAt === observation.observedAt &&
    isNonEmptyString(verdict.summary) &&
    isArtifactRef(verdict.evidenceRef);
}

function isGoalBudgetExhausted(
  state: GoalReconciliationState,
  contract: GoalContract,
): boolean {
  const budgets = contract.budgets;
  return state.iterations >= budgets.maxIterations ||
    state.dispatches >= budgets.maxDispatches ||
    state.elapsedMs >= budgets.maxElapsedMs ||
    compareMoney(state.cost, budgets.maxCost) >= 0;
}

function failureSnapshot(
  observation: GoalObservationVector,
  predicates: readonly PredicateDefinition[],
): FailureSnapshot {
  const scores: Record<string, number> = {};
  const allowed = new Set(predicates.map(predicate => predicate.id));
  const predicateIds = observation.verdicts
    .filter(verdict => allowed.has(verdict.predicateId) && verdict.verdict !== 'pass')
    .map(verdict => verdict.predicateId)
    .sort();
  for (const verdict of observation.verdicts) {
    if (verdict.score !== undefined) scores[verdict.predicateId] = verdict.score;
  }
  return Object.freeze({
    predicateIds: Object.freeze(predicateIds),
    scores: Object.freeze(scores),
  });
}

function isNoProgress(
  current: FailureSnapshot,
  previous: FailureSnapshot | undefined,
): boolean {
  if (
    previous === undefined ||
    previous.predicateIds.length !== current.predicateIds.length ||
    previous.predicateIds.some((id, index) => id !== current.predicateIds[index])
  ) {
    return false;
  }
  return Object.entries(current.scores).every(([predicateId, score]) => {
    const previousScore = previous.scores[predicateId];
    return previousScore === undefined || score <= previousScore;
  });
}

function freezeContractCanonicalCopy(contract: GoalContract): GoalContract {
  const normalized = {
    ...contract,
    budgets: {
      ...contract.budgets,
      maxCost: normalizeMoney(contract.budgets.maxCost),
    },
    ...(contract.childDelegation === undefined
      ? {}
      : {
          childDelegation: {
            ...contract.childDelegation,
            maxCost: normalizeMoney(contract.childDelegation.maxCost),
          },
        }),
  };
  return deepFreeze(
    JSON.parse(canonicalJsonStringify(normalized)) as GoalContract,
  );
}

function normalizeMoney(money: Money): Money {
  return {
    amountMicros: parseDecimalAmount(money.amountMicros).toString(),
    currency: money.currency,
  };
}

function deepFreeze<TValue>(value: TValue): TValue {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function assertStateRevision(
  state: GoalReconciliationState,
  revision: GoalRevision,
): void {
  if (
    state.goalId !== revision.goalId ||
    state.revision !== revision.revision ||
    state.contractDigest !== revision.contractDigest
  ) {
    throw new TypeError('Goal reconciliation state and revision mismatch.');
  }
}

function assertActiveState(state: GoalReconciliationState): void {
  if (state.phase === 'terminal' || state.stopReason !== undefined) {
    throw new TypeError('Terminal goal reconciliation state is immutable.');
  }
}

function addCounter(
  current: number,
  delta: number | undefined,
  name: string,
): number {
  if (
    delta === undefined ||
    delta === 0
  ) return current;
  if (!isPositiveSafeInteger(delta) || current > Number.MAX_SAFE_INTEGER - delta) {
    throw new RangeError(`Goal reconciliation ${name} delta is invalid.`);
  }
  return current + delta;
}

function isArtifactRef(value: unknown): value is ArtifactRef {
  if (!isRecord(value)) return false;
  return /^[a-f0-9]{64}$/.test(String(value['sha256'])) &&
    Number.isSafeInteger(value['byteLength']) &&
    Number(value['byteLength']) >= 0 &&
    isNonEmptyString(value['tenantRef']) &&
    isNonEmptyString(value['runId']) &&
    isNonEmptyString(value['contentType']);
}

function requireNonEmptyStrings<T extends Record<string, unknown>>(
  value: T,
  fields: readonly (keyof T & string)[],
): void {
  for (const field of fields) {
    if (!isNonEmptyString(value[field])) {
      throw new TypeError(`${field} must be non-empty.`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}
