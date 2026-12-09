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
import { z } from 'zod';

/** Accepted logical-loop values; threshold values marked TBD stay policy supplied. */
export const LOGICAL_LOOP_DEFAULTS = Object.freeze({
  maxSteps: 50,
  maxConcurrentCalls: 8,
  maxFanOutWidth: 10,
  maxTotalAttempts: 100,
});

/** Confirmed scheduling and Activity timeout values from the accepted contract. */
export const REASONING_TIMEOUT_DEFAULTS = Object.freeze({
  scheduledMaxWallClockMs: 15 * 60 * 1000,
  activityStartToCloseTimeoutMs: 30 * 60 * 1000,
  maxActivityStartToCloseTimeoutMs: 24 * 60 * 60 * 1000,
});

/** Canonical JSON values used to construct stable, sequence-independent signatures. */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Progress signatures require plain JSON objects');
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (keys.some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) {
      throw new TypeError('Progress signatures do not accept prototype keys');
    }
    return `{${keys
      .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  throw new TypeError('Progress signatures require finite JSON-compatible values');
}

/** One normalized proposal used to distinguish repeated loop work. */
export interface ProgressToolProposal {
  /** Stable tool name from the canonical proposal. */
  readonly toolName: string;
  /** JSON-compatible proposed arguments. */
  readonly args: CanonicalValue;
}

/** Inputs that make a progress signature independent of event sequence numbers. */
export interface ProgressSignatureInput {
  /** Proposed calls in one reasoning step; order is intentionally normalized. */
  readonly calls: readonly ProgressToolProposal[];
  /** Stable digest of verified observations, not a caller completion claim. */
  readonly observationDigests: readonly string[];
}

/**
 * Produces a deterministic signature for repeated calls and ping-pong detection.
 * The result deliberately contains no event sequence or wall-clock value.
 */
export function createProgressSignature(
  input: ProgressSignatureInput,
): string {
  const calls = input.calls
    .map(call => ({
      toolName: call.toolName,
      args: canonicalJson(call.args),
    }))
    .sort((left, right) => {
      const leftKey = `${left.toolName}\u0000${left.args}`;
      const rightKey = `${right.toolName}\u0000${right.args}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
  const observations = [...input.observationDigests].sort();
  return canonicalJson({ calls, observations });
}

/** Caller-configured limits, including explicit values for unresolved thresholds. */
export interface ConfiguredReasoningLimits {
  readonly maxSteps: number;
  readonly maxConcurrentCalls: number;
  readonly maxFanOutWidth: number;
  readonly maxTotalAttempts: number;
  readonly maxToolCalls: number;
  readonly maxTotalTokens: number;
  readonly maxWallClockMs: number;
  readonly maxNoProgressObservations: number;
  readonly repeatCallSignatureLimit: number;
  readonly warnNoProgressAfter?: number;
  readonly warnRepeatedSignatureAfter?: number;
  readonly maxSpendMicros?: bigint;
}

/** Required policy values with only contract-confirmed logical defaults omitted. */
export type ReasoningLimitConfiguration = Omit<
  ConfiguredReasoningLimits,
  'maxSteps' | 'maxConcurrentCalls' | 'maxFanOutWidth' | 'maxTotalAttempts'
> & Partial<Pick<
  ConfiguredReasoningLimits,
  'maxSteps' | 'maxConcurrentCalls' | 'maxFanOutWidth' | 'maxTotalAttempts'
>>;

/**
 * Applies only accepted logical defaults; TBD thresholds remain required inputs.
 */
export function resolveReasoningLimits(
  configuration: ReasoningLimitConfiguration,
): ConfiguredReasoningLimits {
  const resolved: ConfiguredReasoningLimits = {
    ...configuration,
    maxSteps: configuration.maxSteps ?? LOGICAL_LOOP_DEFAULTS.maxSteps,
    maxConcurrentCalls:
      configuration.maxConcurrentCalls ?? LOGICAL_LOOP_DEFAULTS.maxConcurrentCalls,
    maxFanOutWidth:
      configuration.maxFanOutWidth ?? LOGICAL_LOOP_DEFAULTS.maxFanOutWidth,
    maxTotalAttempts:
      configuration.maxTotalAttempts ?? LOGICAL_LOOP_DEFAULTS.maxTotalAttempts,
  };
  validateReasoningLimits(resolved);
  return resolved;
}

/** Uses the accepted scheduled-run default while leaving explicit limits unchanged. */
export function resolveScheduledRunWallClockMs(configuredMs?: number): number {
  const resolved = configuredMs ?? REASONING_TIMEOUT_DEFAULTS.scheduledMaxWallClockMs;
  assertLimit(resolved, 'scheduledMaxWallClockMs', 1);
  return resolved;
}

/** Resolves the Activity timeout and enforces the accepted 24-hour ceiling. */
export function resolveActivityStartToCloseTimeoutMs(configuredMs?: number): number {
  const requested =
    configuredMs ?? REASONING_TIMEOUT_DEFAULTS.activityStartToCloseTimeoutMs;
  assertLimit(requested, 'activityStartToCloseTimeoutMs', 1);
  return Math.min(requested, REASONING_TIMEOUT_DEFAULTS.maxActivityStartToCloseTimeoutMs);
}

/** Cumulative measurements checked against configured loop limits. */
export interface ReasoningLimitMeasurements {
  readonly steps: number;
  readonly concurrentCalls: number;
  readonly fanOutWidth: number;
  readonly totalAttempts: number;
  readonly toolCalls: number;
  readonly totalTokens: number;
  readonly wallClockMs: number;
  readonly spendMicros?: bigint;
}

/** A named exhausted limit, never an apparent successful completion. */
export type ReasoningLimitGuard =
  | 'maxSteps'
  | 'maxConcurrentCalls'
  | 'maxFanOutWidth'
  | 'maxTotalAttempts'
  | 'maxToolCalls'
  | 'maxTotalTokens'
  | 'maxWallClockMs'
  | 'maxSpendMicros'
  | 'unknownSpendUsage';

function assertLimit(value: number, name: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new TypeError(`${name} must be a finite configured integer`);
  }
}

/** Validates configured bounds without supplying values for unresolved thresholds. */
export function validateReasoningLimits(
  limits: ConfiguredReasoningLimits,
): void {
  for (const [name, value] of Object.entries({
    maxSteps: limits.maxSteps,
    maxConcurrentCalls: limits.maxConcurrentCalls,
    maxFanOutWidth: limits.maxFanOutWidth,
    maxTotalAttempts: limits.maxTotalAttempts,
    maxToolCalls: limits.maxToolCalls,
    maxTotalTokens: limits.maxTotalTokens,
    maxWallClockMs: limits.maxWallClockMs,
    maxNoProgressObservations: limits.maxNoProgressObservations,
    repeatCallSignatureLimit: limits.repeatCallSignatureLimit,
  })) {
    assertLimit(value, name, 1);
  }
  if (limits.maxSpendMicros !== undefined && limits.maxSpendMicros < 0n) {
    throw new TypeError('maxSpendMicros must be non-negative');
  }
  for (const [name, value, hardLimit] of [
    ['warnNoProgressAfter', limits.warnNoProgressAfter, limits.maxNoProgressObservations],
    ['warnRepeatedSignatureAfter', limits.warnRepeatedSignatureAfter, limits.repeatCallSignatureLimit],
  ] as const) {
    if (value !== undefined) {
      assertLimit(value, name, 1);
      if (value >= hardLimit) {
        throw new TypeError(`${name} must precede its configured hard limit`);
      }
    }
  }
}

/** Returns the first exhausted configured resource guard, if any. */
export function findReasoningLimitGuard(
  measurements: ReasoningLimitMeasurements,
  limits: ConfiguredReasoningLimits,
): ReasoningLimitGuard | undefined {
  validateReasoningLimits(limits);
  const checks: readonly [ReasoningLimitGuard, number, number][] = [
    ['maxSteps', measurements.steps, limits.maxSteps],
    ['maxConcurrentCalls', measurements.concurrentCalls, limits.maxConcurrentCalls],
    ['maxFanOutWidth', measurements.fanOutWidth, limits.maxFanOutWidth],
    ['maxTotalAttempts', measurements.totalAttempts, limits.maxTotalAttempts],
    ['maxToolCalls', measurements.toolCalls, limits.maxToolCalls],
    ['maxTotalTokens', measurements.totalTokens, limits.maxTotalTokens],
    ['maxWallClockMs', measurements.wallClockMs, limits.maxWallClockMs],
  ];
  for (const [guard, current, maximum] of checks) {
    if (current >= maximum) {
      return guard;
    }
  }
  if (limits.maxSpendMicros !== undefined) {
    if (measurements.spendMicros === undefined) {
      return 'unknownSpendUsage';
    }
    if (measurements.spendMicros >= limits.maxSpendMicros) {
      return 'maxSpendMicros';
    }
  }
  return undefined;
}

/** Persistable progress state that survives prompt compaction and replay. */
export interface ReasoningProgressState {
  readonly progressDigest?: string;
  readonly noProgressObservations: number;
  readonly signatureCounts: Readonly<Record<string, number>>;
}

/** Progress evaluation with warning-before-stop and an exact terminal cause. */
export interface ReasoningProgressDecision {
  readonly state: ReasoningProgressState;
  readonly warning?: 'NO_PROGRESS_WARNING' | 'REPEATED_SIGNATURE_WARNING';
  readonly stopReason?: 'NO_PROGRESS_LIMIT' | 'REPEATED_CALL_SIGNATURE_LIMIT';
}

/**
 * Advances progress state using verified-state digests and repeat signatures.
 * Configured TBD thresholds are mandatory inputs; no threshold is inferred.
 */
export function advanceReasoningProgress(
  previous: ReasoningProgressState,
  progressDigest: string,
  loopSignature: string,
  limits: ConfiguredReasoningLimits,
): ReasoningProgressDecision {
  validateReasoningLimits(limits);
  const noProgressObservations =
    previous.progressDigest === undefined ||
    previous.progressDigest !== progressDigest
      ? 0
      : previous.noProgressObservations + 1;
  const signatureCounts = { ...previous.signatureCounts };
  const repeats = (signatureCounts[loopSignature] ?? 0) + 1;
  signatureCounts[loopSignature] = repeats;
  const state: ReasoningProgressState = {
    progressDigest,
    noProgressObservations,
    signatureCounts,
  };
  if (noProgressObservations >= limits.maxNoProgressObservations) {
    return { state, stopReason: 'NO_PROGRESS_LIMIT' };
  }
  if (repeats >= limits.repeatCallSignatureLimit) {
    return { state, stopReason: 'REPEATED_CALL_SIGNATURE_LIMIT' };
  }
  if (
    limits.warnNoProgressAfter !== undefined &&
    noProgressObservations >= limits.warnNoProgressAfter
  ) {
    return { state, warning: 'NO_PROGRESS_WARNING' };
  }
  if (
    limits.warnRepeatedSignatureAfter !== undefined &&
    repeats >= limits.warnRepeatedSignatureAfter
  ) {
    return { state, warning: 'REPEATED_SIGNATURE_WARNING' };
  }
  return { state };
}

/** Completion predicate bound to one candidate digest and environment profile. */
export interface CompletionPredicate {
  readonly predicateId: string;
  readonly candidateDigest: string;
  readonly environmentProfileId: string;
  readonly effect: 'read' | 'mutation';
}

/** Server-side evidence; model claims can be represented but never satisfy a gate. */
export interface CompletionEvidence {
  readonly predicateId: string;
  readonly candidateDigest: string;
  readonly environmentProfileId: string;
  readonly evidenceId: string;
  readonly verified: boolean;
  readonly source:
    | 'GATEWAY_VERIFIED_RECEIPT'
    | 'EXTERNAL_VERIFIED_OBSERVATION'
    | 'MODEL_CLAIM';
}

/** Exact predicate failure evidence retained when completion is denied. */
export interface FailedCompletionPredicate {
  readonly predicateId: string;
  readonly reason:
    | 'DIGEST_MISMATCH'
    | 'ENVIRONMENT_MISMATCH'
    | 'UNVERIFIED_EVIDENCE'
    | 'MISSING_VERIFIED_EVIDENCE'
    | 'GATEWAY_RECEIPT_REQUIRED';
}

/** Result of checking all predicates against a single candidate/environment. */
export interface CompletionDecision {
  readonly satisfied: boolean;
  readonly candidateDigest: string;
  readonly environmentProfileId: string;
  readonly failures: readonly FailedCompletionPredicate[];
}

/**
 * Requires verified evidence for every predicate and gateway receipts for writes.
 * Candidate digests and environment profiles must match exactly.
 */
export function evaluateCompletionEvidence(
  candidateDigest: string,
  environmentProfileId: string,
  predicates: readonly CompletionPredicate[],
  evidence: readonly CompletionEvidence[],
): CompletionDecision {
  const failures: FailedCompletionPredicate[] = [];
  for (const predicate of predicates) {
    if (predicate.candidateDigest !== candidateDigest) {
      failures.push({
        predicateId: predicate.predicateId,
        reason: 'DIGEST_MISMATCH',
      });
      continue;
    }
    if (predicate.environmentProfileId !== environmentProfileId) {
      failures.push({
        predicateId: predicate.predicateId,
        reason: 'ENVIRONMENT_MISMATCH',
      });
      continue;
    }
    const matching = evidence.filter(item =>
      item.predicateId === predicate.predicateId &&
      item.candidateDigest === candidateDigest &&
      item.environmentProfileId === environmentProfileId,
    );
    if (matching.length === 0) {
      const staleEvidence = evidence.filter(item =>
        item.predicateId === predicate.predicateId,
      );
      const reason = staleEvidence.some(item => item.candidateDigest !== candidateDigest)
        ? 'DIGEST_MISMATCH'
        : staleEvidence.some(item =>
            item.environmentProfileId !== environmentProfileId,
          )
          ? 'ENVIRONMENT_MISMATCH'
          : 'MISSING_VERIFIED_EVIDENCE';
      failures.push({
        predicateId: predicate.predicateId,
        reason,
      });
      continue;
    }
    const verified = matching.filter(item =>
      item.verified && item.source !== 'MODEL_CLAIM',
    );
    if (predicate.effect === 'mutation') {
      if (!verified.some(item => item.source === 'GATEWAY_VERIFIED_RECEIPT')) {
        failures.push({
          predicateId: predicate.predicateId,
          reason: verified.length > 0
            ? 'GATEWAY_RECEIPT_REQUIRED'
            : 'UNVERIFIED_EVIDENCE',
        });
      }
    } else if (verified.length === 0) {
      failures.push({
        predicateId: predicate.predicateId,
        reason: 'UNVERIFIED_EVIDENCE',
      });
    }
  }
  return {
    satisfied: failures.length === 0,
    candidateDigest,
    environmentProfileId,
    failures,
  };
}

/** Approved goal plus actionable current failures; excludes parent context and claims. */
export interface RepairDispatchInput {
  readonly approvedGoalContract: CanonicalValue;
  readonly latestFailureEvidence: readonly FailedCompletionPredicate[];
}

/** Bounded repair outcome; it never converts a repair proposal into completion. */
export type BoundedRepairOutcome =
  | { readonly status: 'repair-dispatched'; readonly input: RepairDispatchInput }
  | {
      readonly status: 'STOP_HOOK_UNSATISFIED' | 'REPAIR_BUDGET_EXHAUSTED';
      readonly failures: readonly FailedCompletionPredicate[];
    }
  | { readonly status: 'defer-to-reconciliation'; readonly failures: readonly FailedCompletionPredicate[] };

/**
 * Produces a repair input only while its configured budget remains; Temporal
 * goal reconciliation remains the sole repair owner when it is active.
 */
export function createBoundedRepairOutcome(input: {
  readonly approvedGoalContract: CanonicalValue;
  readonly failures: readonly FailedCompletionPredicate[];
  readonly repairsUsed: number;
  readonly maxRepairs: number;
  readonly reconciliationActive: boolean;
}): BoundedRepairOutcome {
  assertLimit(input.maxRepairs, 'maxRepairs');
  assertLimit(input.repairsUsed, 'repairsUsed');
  if (input.repairsUsed > input.maxRepairs) {
    throw new TypeError('repairsUsed cannot exceed the configured repair budget');
  }
  if (input.reconciliationActive) {
    return {
      status: 'defer-to-reconciliation',
      failures: input.failures,
    };
  }
  if (input.failures.length === 0) {
    return { status: 'STOP_HOOK_UNSATISFIED', failures: [] };
  }
  if (input.repairsUsed === input.maxRepairs) {
    return {
      status: 'REPAIR_BUDGET_EXHAUSTED',
      failures: input.failures,
    };
  }
  return {
    status: 'repair-dispatched',
    input: {
      approvedGoalContract: input.approvedGoalContract,
      latestFailureEvidence: input.failures,
    },
  };
}

/** Zod contract for one typed pending clarification question. */
export const ClarificationQuestionSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    required: z.boolean(),
    type: z.literal('text'),
  }).strict(),
  z.object({
    id: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    required: z.boolean(),
    type: z.literal('boolean'),
  }).strict(),
  z.object({
    id: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    required: z.boolean(),
    type: z.literal('enum'),
    options: z.array(z.string().trim().min(1)).min(1),
  }).strict().superRefine((question, context) => {
    if (new Set(question.options).size !== question.options.length) {
      context.addIssue({
        code: 'custom',
        message: 'Clarification enum options must be unique',
        path: ['options'],
      });
    }
  }),
]);

/** Typed active clarification question. */
export type ClarificationQuestion = z.infer<typeof ClarificationQuestionSchema>;

/** Canonical typed `ask_questions` payload; no second clarification alias. */
export const AskQuestionsSchema = z.object({
  operation: z.literal('ask_questions'),
  questions: z.array(ClarificationQuestionSchema).min(1),
  expiresAtMs: z.number().safe().nonnegative(),
}).strict().superRefine((request, context) => {
  const ids = request.questions.map(question => question.id);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({
      code: 'custom',
      message: 'Clarification question IDs must be unique',
      path: ['questions'],
    });
  }
});

/** Parsed pending clarification request. */
export type AskQuestions = z.infer<typeof AskQuestionsSchema>;

/** Answer input discriminates explicit skip from a submitted value. */
export const ClarificationAnswerSchema = z.discriminatedUnion('status', [
  z.object({
    questionId: z.string().trim().min(1),
    status: z.literal('answered'),
    value: z.unknown(),
  }).strict(),
  z.object({
    questionId: z.string().trim().min(1),
    status: z.literal('skipped'),
  }).strict(),
]);

/** One answer or explicit skip submitted for a pending question. */
export type ClarificationAnswer = z.infer<typeof ClarificationAnswerSchema>;

/** Typed result status distinguishes partial, skipped, expired, and pending-required. */
export type ClarificationResolution =
  | {
      readonly status: 'answered' | 'partial' | 'skipped' | 'awaiting-required';
      readonly answers: readonly ClarificationAnswer[];
      readonly unansweredOptionalIds: readonly string[];
      readonly unansweredRequiredIds: readonly string[];
    }
  | {
      readonly status: 'expired';
      readonly workflowStatus: 'TIMED_OUT_AWAITING_INPUT';
      readonly answers: readonly [];
    };

function validateAnswerValue(
  question: ClarificationQuestion,
  value: unknown,
): void {
  if (question.type === 'text') {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new TypeError('Clarification text answers must be non-empty strings');
    }
    return;
  }
  if (question.type === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new TypeError('Clarification boolean answers must be booleans');
    }
    return;
  }
  if (typeof value !== 'string' || !question.options.includes(value)) {
    throw new TypeError('Clarification enum answers must match a declared option');
  }
}

/**
 * Validates answers only against the active pending IDs and question types.
 * `nowMs` is supplied by the workflow boundary; no ambient clock is consulted.
 */
export function resolveClarification(
  pendingInput: unknown,
  answerInput: unknown,
  nowMs: number,
): ClarificationResolution {
  assertLimit(nowMs, 'nowMs');
  const pending = AskQuestionsSchema.parse(pendingInput);
  const rawAnswers = z.array(ClarificationAnswerSchema).parse(answerInput);
  if (nowMs >= pending.expiresAtMs) {
    return {
      status: 'expired',
      workflowStatus: 'TIMED_OUT_AWAITING_INPUT',
      answers: [],
    };
  }
  const questions = new Map(pending.questions.map(question => [question.id, question]));
  const seen = new Set<string>();
  const answers: ClarificationAnswer[] = [];
  for (const answer of rawAnswers) {
    const question = questions.get(answer.questionId);
    if (question === undefined || seen.has(answer.questionId)) {
      throw new TypeError('Answer references an unknown or duplicate pending question');
    }
    seen.add(answer.questionId);
    if (answer.status === 'skipped') {
      if (question.required) {
        throw new TypeError('Required clarification questions cannot be skipped');
      }
    } else {
      validateAnswerValue(question, answer.value);
    }
    answers.push(answer);
  }
  const unanswered = pending.questions.filter(question => !seen.has(question.id));
  const unansweredRequiredIds = unanswered
    .filter(question => question.required)
    .map(question => question.id);
  const unansweredOptionalIds = unanswered
    .filter(question => !question.required)
    .map(question => question.id);
  const wasSkipped = answers.some(answer => answer.status === 'skipped');
  const status = unansweredRequiredIds.length > 0
    ? 'awaiting-required'
    : unansweredOptionalIds.length > 0
      ? 'partial'
      : wasSkipped
        ? 'skipped'
      : 'answered';
  return {
    status,
    answers,
    unansweredOptionalIds,
    unansweredRequiredIds,
  };
}

/** Advisory checklist state labels, separate from workflow and approval state. */
export const CHECKLIST_STATUSES = [
  'not-started',
  'in-progress',
  'completed',
  'blocked',
] as const;

/** Single advisory checklist item; evidence is explicitly verified by the reducer. */
export interface AdvisoryChecklistItem {
  readonly itemId: string;
  readonly title: string;
  readonly status: typeof CHECKLIST_STATUSES[number];
  readonly evidenced: boolean;
  readonly evidenceRefs: readonly string[];
}

/** One redacted, replayable checklist mutation. */
export interface AdvisoryChecklistEvent {
  readonly eventId: string;
  readonly scopeId: string;
  readonly redacted: true;
  readonly changes: readonly {
    readonly itemId: string;
    readonly title: string;
    readonly status: typeof CHECKLIST_STATUSES[number];
    readonly evidenceRefs?: readonly string[];
  }[];
}

/** Append-only advisory state retained intact across context compaction. */
export interface AdvisoryChecklistState {
  readonly scopeId: string;
  readonly revision: number;
  readonly items: Readonly<Record<string, AdvisoryChecklistItem>>;
  readonly history: readonly {
    readonly revision: number;
    readonly eventId: string;
    readonly eventSignature: string;
  }[];
}

/** Creates an empty checklist for one runtime-derived scope. */
export function createAdvisoryChecklist(scopeId: string): AdvisoryChecklistState {
  if (scopeId.trim().length === 0) {
    throw new TypeError('Checklist scopeId is required');
  }
  return { scopeId, revision: 0, items: {}, history: [] };
}

/** Reducer dependency proving a referenced item is backed by canonical evidence. */
export interface ChecklistEvidenceVerifier {
  readonly isVerifiedEvidenceRef: (reference: string) => boolean;
  readonly redactText: (value: string) => string;
}

function isAllowedChecklistTransition(
  previous: AdvisoryChecklistItem['status'] | undefined,
  next: AdvisoryChecklistItem['status'],
): boolean {
  if (previous === undefined) {
    return next === 'not-started' || next === 'in-progress' || next === 'blocked';
  }
  if (previous === 'completed') {
    return next === 'completed';
  }
  if (previous === 'not-started') {
    return next === 'not-started' || next === 'in-progress' || next === 'blocked';
  }
  if (previous === 'in-progress') {
    return next === 'in-progress' || next === 'completed' || next === 'blocked';
  }
  return next === 'blocked' || next === 'in-progress' || next === 'completed';
}

/**
 * Applies a monotonic, redacted, idempotent checklist event for one scope.
 * Evidence references are accepted only when the injected verifier confirms them.
 */
export function applyAdvisoryChecklistEvent(
  state: AdvisoryChecklistState,
  event: AdvisoryChecklistEvent,
  verifier: ChecklistEvidenceVerifier,
): AdvisoryChecklistState {
  if (!event.redacted || event.scopeId !== state.scopeId) {
    throw new TypeError('Checklist event must be redacted and match its runtime scope');
  }
  if (event.eventId.trim().length === 0 || event.changes.length === 0) {
    throw new TypeError('Checklist event requires an ID and at least one change');
  }
  const sanitizedEvent: AdvisoryChecklistEvent = {
    eventId: event.eventId,
    scopeId: event.scopeId,
    redacted: true,
    changes: event.changes.map(change => ({
      itemId: change.itemId,
      title: verifier.redactText(change.title),
      status: change.status,
      ...(change.evidenceRefs === undefined
        ? {}
        : { evidenceRefs: [...change.evidenceRefs] }),
    })),
  };
  if (sanitizedEvent.changes.some(change => change.title.trim().length === 0)) {
    throw new TypeError('Checklist title redaction must retain a non-empty label');
  }
  const signature = canonicalJson(sanitizedEvent);
  const priorEvent = state.history.find(item => item.eventId === event.eventId);
  if (priorEvent !== undefined) {
    if (priorEvent.eventSignature !== signature) {
      throw new TypeError('Checklist event ID was replayed with different content');
    }
    return state;
  }
  const changedIds = sanitizedEvent.changes.map(change => change.itemId);
  if (new Set(changedIds).size !== changedIds.length) {
    throw new TypeError('Checklist event cannot change an item more than once');
  }
  const items = { ...state.items };
  for (const change of sanitizedEvent.changes) {
    if (
      change.itemId.trim().length === 0 ||
      ['__proto__', 'constructor', 'prototype'].includes(change.itemId) ||
      change.title.trim().length === 0 ||
      !isAllowedChecklistTransition(items[change.itemId]?.status, change.status)
    ) {
      throw new TypeError('Checklist item transition is invalid');
    }
    const evidenceRefs = [...(change.evidenceRefs ?? [])];
    if (new Set(evidenceRefs).size !== evidenceRefs.length) {
      throw new TypeError('Checklist evidence references must be unique');
    }
    if (evidenceRefs.some(reference => !verifier.isVerifiedEvidenceRef(reference))) {
      throw new TypeError('Checklist evidence references require verified support');
    }
    items[change.itemId] = {
      itemId: change.itemId,
      title: change.title,
      status: change.status,
      evidenced: evidenceRefs.length > 0,
      evidenceRefs,
    };
  }
  if (Object.values(items).filter(item => item.status === 'in-progress').length > 1) {
    throw new TypeError('At most one checklist item may be in progress per scope');
  }
  const revision = state.revision + 1;
  return {
    scopeId: state.scopeId,
    revision,
    items,
    history: [
      ...state.history,
      { revision, eventId: event.eventId, eventSignature: signature },
    ],
  };
}

/** Finite child allocation; values are inherited or reduced, never defaulted. */
export interface DelegationBudget {
  readonly tokens: number;
  readonly spendMicros: bigint;
  readonly resourceUnits: number;
}

/** Parent authority available to a delegated task. */
export interface ParentDelegationAuthority {
  readonly capabilities: readonly string[];
  readonly remainingDepth: number;
  readonly budget: DelegationBudget;
  readonly deadlineMs: number;
}

/** Delimited lower-trust source data allowed into a clean child context. */
export interface DelegationSource {
  readonly sourceId: string;
  readonly content: string;
  readonly taint: 'untrusted';
  readonly classification: 'redacted';
  readonly openDelimiter: string;
  readonly closeDelimiter: string;
}

/** Requested child work, without a parent transcript or preference surface. */
export interface RequestedDelegation {
  readonly task: string;
  readonly capabilities: readonly string[];
  readonly maxDelegationDepth: number;
  readonly budget: DelegationBudget;
  readonly deadlineMs: number;
  readonly sources: readonly DelegationSource[];
}

/** Minimal isolated context sent to a delegated worker. */
export interface ScopedDelegationBrief {
  readonly task: string;
  readonly capabilities: readonly string[];
  readonly maxDelegationDepth: number;
  readonly budget: DelegationBudget;
  readonly deadlineMs: number;
  readonly sources: readonly DelegationSource[];
}

function escapeSourceDelimiters(
  content: string,
  openDelimiter: string,
  closeDelimiter: string,
): string {
  return content
    .split(openDelimiter)
    .join(`\\${openDelimiter}`)
    .split(closeDelimiter)
    .join(`\\${closeDelimiter}`);
}

/** Non-retryable delegation contract violations fail closed. */
export type DelegationFailure =
  | 'POLICY_UNAVAILABLE'
  | 'MODEL_INELIGIBLE'
  | 'CAPABILITY_WIDENING'
  | 'DEPTH_WIDENING'
  | 'BUDGET_WIDENING'
  | 'DEADLINE_WIDENING'
  | 'DEADLINE_EXPIRED'
  | 'UNREDACTED_SOURCE'
  | 'INVALID_DELEGATION_CONTRACT';

/** Validates child scope against parent authority and an injected clock value. */
export function createScopedDelegationBrief(input: {
  readonly parent: ParentDelegationAuthority;
  readonly requested: RequestedDelegation;
  readonly nowMs: number;
  readonly policyAvailable: boolean;
  readonly modelEligible: boolean;
  readonly redactSource: (source: DelegationSource) => string;
}): { readonly ok: true; readonly brief: ScopedDelegationBrief } | {
  readonly ok: false;
  readonly failure: DelegationFailure;
} {
  const { parent, requested } = input;
  if (!input.policyAvailable) {
    return { ok: false, failure: 'POLICY_UNAVAILABLE' };
  }
  if (!input.modelEligible) {
    return { ok: false, failure: 'MODEL_INELIGIBLE' };
  }
  if (
    requested.task.trim().length === 0 ||
    !Number.isSafeInteger(input.nowMs) ||
    !Number.isSafeInteger(requested.maxDelegationDepth) ||
    requested.maxDelegationDepth < 0 ||
    !Number.isSafeInteger(parent.remainingDepth) ||
    parent.remainingDepth < 0 ||
    !Number.isSafeInteger(requested.deadlineMs) ||
    !Number.isSafeInteger(parent.deadlineMs) ||
    !Number.isSafeInteger(requested.budget.tokens) ||
    requested.budget.tokens < 0 ||
    !Number.isSafeInteger(requested.budget.resourceUnits) ||
    requested.budget.resourceUnits < 0 ||
    requested.budget.spendMicros < 0n ||
    !Number.isSafeInteger(parent.budget.tokens) ||
    parent.budget.tokens < 0 ||
    !Number.isSafeInteger(parent.budget.resourceUnits) ||
    parent.budget.resourceUnits < 0 ||
    parent.budget.spendMicros < 0n ||
    new Set(requested.capabilities).size !== requested.capabilities.length ||
    requested.capabilities.some(capability => capability.trim().length === 0)
  ) {
    return { ok: false, failure: 'INVALID_DELEGATION_CONTRACT' };
  }
  if (!requested.capabilities.every(capability => parent.capabilities.includes(capability))) {
    return { ok: false, failure: 'CAPABILITY_WIDENING' };
  }
  if (requested.maxDelegationDepth >= parent.remainingDepth) {
    return { ok: false, failure: 'DEPTH_WIDENING' };
  }
  if (
    requested.budget.tokens > parent.budget.tokens ||
    requested.budget.spendMicros > parent.budget.spendMicros ||
    requested.budget.resourceUnits > parent.budget.resourceUnits
  ) {
    return { ok: false, failure: 'BUDGET_WIDENING' };
  }
  if (requested.deadlineMs > parent.deadlineMs) {
    return { ok: false, failure: 'DEADLINE_WIDENING' };
  }
  if (requested.deadlineMs <= input.nowMs) {
    return { ok: false, failure: 'DEADLINE_EXPIRED' };
  }
  if (requested.sources.some(source =>
    source.sourceId.trim().length === 0 ||
    source.content.length === 0 ||
    source.taint !== 'untrusted' ||
    source.classification !== 'redacted' ||
    source.openDelimiter.length === 0 ||
    source.closeDelimiter.length === 0 ||
    source.openDelimiter === source.closeDelimiter ||
    source.openDelimiter.includes(source.closeDelimiter) ||
    source.closeDelimiter.includes(source.openDelimiter),
  ) || new Set(requested.sources.map(source => source.sourceId)).size !== requested.sources.length) {
    return { ok: false, failure: 'UNREDACTED_SOURCE' };
  }
  let redactedSources: DelegationSource[];
  try {
    redactedSources = requested.sources.map(source => ({
      sourceId: source.sourceId,
      content: escapeSourceDelimiters(
        input.redactSource(source),
        source.openDelimiter,
        source.closeDelimiter,
      ),
      taint: 'untrusted',
      classification: 'redacted',
      openDelimiter: source.openDelimiter,
      closeDelimiter: source.closeDelimiter,
    }));
  } catch {
    return { ok: false, failure: 'UNREDACTED_SOURCE' };
  }
  if (redactedSources.some(source =>
    typeof source.content !== 'string' || source.content.trim().length === 0,
  )) {
    return { ok: false, failure: 'UNREDACTED_SOURCE' };
  }
  return {
    ok: true,
    brief: {
      task: requested.task,
      capabilities: [...requested.capabilities],
      maxDelegationDepth: requested.maxDelegationDepth,
      budget: { ...requested.budget },
      deadlineMs: requested.deadlineMs,
      sources: redactedSources,
    },
  };
}

/** Attachment readiness and extraction completeness are separate facts. */
export type AttachmentLifecycle = 'ready' | 'partial' | 'in-flight' | 'revoked';

/** Provenance required before attachment content is considered for a model. */
export interface AttachmentProvenance {
  readonly artifactRef: string;
  readonly version: string;
  readonly digest: string;
  readonly processingPath: string;
  readonly lifecycle: AttachmentLifecycle;
  readonly completeness: 'complete' | 'partial';
  readonly omissions: readonly string[];
  readonly authorized: boolean;
  readonly modality: 'text' | 'image' | 'audio' | 'video' | 'other';
  readonly classification: 'ordinary' | 'regulated';
  readonly requireCompleteExtraction: boolean;
  readonly originalContentEgress: boolean;
  readonly redacted: boolean;
  readonly quarantineRequired: boolean;
  readonly quarantineApplied: boolean;
}

/** Resolved model and egress eligibility checked before original content dispatch. */
export interface AttachmentModelEligibility {
  readonly supportsVision: boolean;
  readonly allowedClassifications: readonly ('ordinary' | 'regulated')[];
  readonly region: string;
  readonly allowedRegions: readonly string[];
  readonly zeroDataRetention: boolean;
  readonly requireZeroDataRetention: boolean;
}

/** Attachment decision retains provenance and an explicit omission or rejection. */
export type AttachmentEligibilityDecision =
  | {
      readonly status: 'eligible';
      readonly provenance: AttachmentProvenance;
      readonly omission?: string;
      readonly quarantined: boolean;
    }
  | {
      readonly status: 'clarify' | 'blocked' | 'unsupported';
      readonly reason:
        | 'INCOMPLETE_EXTRACTION'
        | 'IN_FLIGHT'
        | 'REVOKED'
        | 'UNAUTHORIZED'
        | 'UNSUPPORTED_MODALITY'
        | 'VISION_UNSUPPORTED'
        | 'CLASSIFICATION_INELIGIBLE'
        | 'REGION_INELIGIBLE'
        | 'ZERO_RETENTION_REQUIRED'
        | 'REGULATED_IMAGE_UNREDACTABLE'
        | 'QUARANTINE_REQUIRED'
        | 'UNSUPPORTED_LIFECYCLE'
        | 'PROVENANCE_INCOMPLETE';
    };

/**
 * Checks artifact provenance, completeness, modality and classification before egress.
 * The decision is pure; artifact authorization and quarantine execution remain ports.
 */
export function evaluateAttachmentEligibility(
  attachment: AttachmentProvenance,
  model: AttachmentModelEligibility,
): AttachmentEligibilityDecision {
  if (!attachment.authorized) {
    return { status: 'blocked', reason: 'UNAUTHORIZED' };
  }
  if (attachment.lifecycle === 'revoked') {
    return { status: 'blocked', reason: 'REVOKED' };
  }
  if (attachment.lifecycle === 'in-flight') {
    return { status: 'blocked', reason: 'IN_FLIGHT' };
  }
  if (attachment.lifecycle !== 'ready' && attachment.lifecycle !== 'partial') {
    return { status: 'blocked', reason: 'UNSUPPORTED_LIFECYCLE' };
  }
  if (
    attachment.artifactRef.length === 0 ||
    attachment.version.length === 0 ||
    attachment.digest.length === 0 ||
    attachment.processingPath.length === 0
  ) {
    return { status: 'blocked', reason: 'PROVENANCE_INCOMPLETE' };
  }
  if (attachment.quarantineRequired && !attachment.quarantineApplied) {
    return { status: 'blocked', reason: 'QUARANTINE_REQUIRED' };
  }
  if (
    attachment.completeness === 'partial' &&
    (
      attachment.omissions.length === 0 ||
      attachment.omissions.some(omission => omission.trim().length === 0)
    )
  ) {
    return { status: 'blocked', reason: 'PROVENANCE_INCOMPLETE' };
  }
  if (attachment.requireCompleteExtraction && attachment.completeness !== 'complete') {
    return { status: 'clarify', reason: 'INCOMPLETE_EXTRACTION' };
  }
  if (
    attachment.modality !== 'text' &&
    attachment.modality !== 'image'
  ) {
    return { status: 'unsupported', reason: 'UNSUPPORTED_MODALITY' };
  }
  if (attachment.modality === 'image' && !model.supportsVision) {
    return { status: 'blocked', reason: 'VISION_UNSUPPORTED' };
  }
  if (!model.allowedClassifications.includes(attachment.classification)) {
    return { status: 'blocked', reason: 'CLASSIFICATION_INELIGIBLE' };
  }
  if (
    attachment.originalContentEgress &&
    !model.allowedRegions.includes(model.region)
  ) {
    return { status: 'blocked', reason: 'REGION_INELIGIBLE' };
  }
  if (
    attachment.originalContentEgress &&
    model.requireZeroDataRetention &&
    !model.zeroDataRetention
  ) {
    return { status: 'blocked', reason: 'ZERO_RETENTION_REQUIRED' };
  }
  if (
    attachment.classification === 'regulated' &&
    attachment.modality === 'image' &&
    !attachment.redacted
  ) {
    return { status: 'blocked', reason: 'REGULATED_IMAGE_UNREDACTABLE' };
  }
  return {
    status: 'eligible',
    provenance: attachment,
    ...(attachment.completeness === 'partial'
      ? { omission: attachment.omissions.join('; ') }
      : {}),
    quarantined: attachment.quarantineApplied,
  };
}

/** Strict candidate suggestion schema before permission, budget, and redaction projection. */
export const FollowUpCandidateSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1),
  targetId: z.string().trim().min(1).optional(),
  estimatedCostMicros: z.bigint().nonnegative(),
}).strict();

/** Candidate suggestion before permission, budget, and redaction projection. */
export type FollowUpCandidate = z.infer<typeof FollowUpCandidateSchema>;

/** Declarative chip; contains no capability token or executable authority. */
export interface FollowUpChip {
  readonly id: string;
  readonly label: string;
  readonly targetId?: string;
}

/** Omission reason for an optional follow-up projection. */
export type FollowUpOmission =
  | 'disabled'
  | 'budget-exhausted'
  | 'auxiliary-unavailable';

/** Follow-up projection is chips only and never starts work. */
export interface FollowUpProjection {
  readonly chips: readonly FollowUpChip[];
  readonly omittedReason?: FollowUpOmission;
}

/**
 * Filters optional suggestions by status, remaining budget, live permission, and redaction.
 * Permission is checked before target identity can enter the returned projection.
 */
export function projectFollowUpSuggestions(input: {
  readonly enabled: boolean;
  readonly auxiliaryAvailable: boolean;
  readonly remainingBudgetMicros: bigint;
  readonly candidates: readonly FollowUpCandidate[];
  readonly canSuggestTarget: (targetId: string) => boolean;
  readonly redactLabel: (label: string) => string;
}): FollowUpProjection {
  if (!input.enabled) {
    return { chips: [], omittedReason: 'disabled' };
  }
  if (!input.auxiliaryAvailable) {
    return { chips: [], omittedReason: 'auxiliary-unavailable' };
  }
  if (input.remainingBudgetMicros <= 0n) {
    return { chips: [], omittedReason: 'budget-exhausted' };
  }
  const chips: FollowUpChip[] = [];
  const seenIds = new Set<string>();
  for (const candidateInput of input.candidates) {
    const parsedCandidate = FollowUpCandidateSchema.safeParse(candidateInput);
    if (!parsedCandidate.success) {
      continue;
    }
    const candidate = parsedCandidate.data;
    if (
      seenIds.has(candidate.id) ||
      candidate.estimatedCostMicros > input.remainingBudgetMicros
    ) {
      continue;
    }
    if (candidate.targetId !== undefined) {
      try {
        if (!input.canSuggestTarget(candidate.targetId)) {
          continue;
        }
      } catch {
        continue;
      }
    }
    let label: string;
    try {
      label = input.redactLabel(candidate.label);
    } catch {
      return { chips: [], omittedReason: 'auxiliary-unavailable' };
    }
    if (typeof label !== 'string' || label.trim().length === 0) {
      continue;
    }
    seenIds.add(candidate.id);
    chips.push({
      id: candidate.id,
      label,
      ...(candidate.targetId === undefined ? {} : { targetId: candidate.targetId }),
    });
  }
  return { chips };
}

/** Supported Catalog entity or run reference parsed from ingress text. */
export type IngressReference =
  | {
      readonly kind: 'catalog';
      readonly entityKind: string;
      readonly namespace?: string;
      readonly name: string;
    }
  | { readonly kind: 'run'; readonly runId: string };

/** Parsed references are deduplicated and invalid syntax is represented uniformly. */
export interface ParsedIngressReferences {
  readonly references: readonly IngressReference[];
  readonly valid: boolean;
}

const catalogIdentifier = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const runIdentifier = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function referenceKey(reference: IngressReference): string {
  return reference.kind === 'run'
    ? `run:${reference.runId}`
    : `catalog:${reference.entityKind}:${reference.namespace ?? ''}:${reference.name}`;
}

/**
 * Parses only `@kind[:namespace]/name` and `#run:<id>` references.
 * External-system mention forms are never treated as fetch instructions.
 */
export function parseIngressReferences(text: string): ParsedIngressReferences {
  const references = new Map<string, IngressReference>();
  const tokens = text.match(/(^|\s)([@#][^\s,;!?()[\]{}<>]+)/g) ?? [];
  for (const tokenWithBoundary of tokens) {
    const token = tokenWithBoundary.trim().replace(/[.]+$/, '');
    if (token.startsWith('@')) {
      const match = /^@([^:/]+)(?::([^/]+))?\/([^/]+)$/.exec(token);
      if (
        match === null ||
        !catalogIdentifier.test(match[1] ?? '') ||
        (match[2] !== undefined && !catalogIdentifier.test(match[2])) ||
        !catalogIdentifier.test(match[3] ?? '')
      ) {
        return { references: [], valid: false };
      }
      const reference: IngressReference = {
        kind: 'catalog',
        entityKind: match[1] as string,
        ...(match[2] === undefined ? {} : { namespace: match[2] }),
        name: match[3] as string,
      };
      references.set(referenceKey(reference), reference);
    } else if (token.startsWith('#run:')) {
      const runId = token.slice('#run:'.length);
      if (!runIdentifier.test(runId)) {
        return { references: [], valid: false };
      }
      const reference: IngressReference = { kind: 'run', runId };
      references.set(referenceKey(reference), reference);
    }
  }
  return { references: [...references.values()], valid: true };
}

/** Verified identity passed to a resolver port; no credentials or provider handles. */
export interface ReferenceCaller {
  readonly tenantId: string;
  readonly principalId: string;
}

/** Compact redacted metadata allowed to enter the prompt projection. */
export interface RedactedReferenceMetadata {
  readonly title: string;
  readonly summary: string;
  readonly redacted: true;
}

/** Runtime guard against unredacted or expanded metadata from a resolver port. */
export const RedactedReferenceMetadataSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  redacted: z.literal(true),
}).strict();

/** Resolver ports require authorization before each metadata retrieval. */
export interface IngressReferenceResolver {
  readonly authorize: (
    caller: ReferenceCaller,
    reference: IngressReference,
  ) => Promise<boolean>;
  readonly resolveCatalog: (
    caller: ReferenceCaller,
    reference: Extract<IngressReference, { kind: 'catalog' }>,
  ) => Promise<RedactedReferenceMetadata | undefined>;
  readonly resolveRun: (
    caller: ReferenceCaller,
    reference: Extract<IngressReference, { kind: 'run' }>,
  ) => Promise<RedactedReferenceMetadata | undefined>;
}

/** Successful once-only resolution or a uniform non-leaking ingress error. */
export type IngressResolution =
  | {
      readonly ok: true;
      readonly resolved: readonly {
        readonly reference: IngressReference;
        readonly metadata: RedactedReferenceMetadata;
      }[];
    }
  | { readonly ok: false; readonly error: 'REFERENCE_UNAVAILABLE' };

/**
 * Authorizes every unique reference before fetching it, at most once per ingress.
 * Resolver failures and denials collapse to one non-leaking result.
 */
export async function resolveIngressReferences(
  parsed: ParsedIngressReferences,
  caller: ReferenceCaller,
  resolver: IngressReferenceResolver,
): Promise<IngressResolution> {
  if (!parsed.valid) {
    return { ok: false, error: 'REFERENCE_UNAVAILABLE' };
  }
  const resolved: {
    reference: IngressReference;
    metadata: RedactedReferenceMetadata;
  }[] = [];
  const uniqueReferences = new Map(
    parsed.references.map(reference => [referenceKey(reference), reference]),
  );
  try {
    for (const reference of uniqueReferences.values()) {
      if (!await resolver.authorize(caller, reference)) {
        return { ok: false, error: 'REFERENCE_UNAVAILABLE' };
      }
      const rawMetadata = reference.kind === 'catalog'
        ? await resolver.resolveCatalog(caller, reference)
        : await resolver.resolveRun(caller, reference);
      if (rawMetadata === undefined) {
        return { ok: false, error: 'REFERENCE_UNAVAILABLE' };
      }
      const metadata = RedactedReferenceMetadataSchema.parse(rawMetadata);
      resolved.push({ reference, metadata });
    }
  } catch {
    return { ok: false, error: 'REFERENCE_UNAVAILABLE' };
  }
  return { ok: true, resolved };
}

/** Intent strategies supported before entering the reasoning loop. */
export type IntentStrategy =
  | 'explicit'
  | 'rule'
  | 'model-classifier'
  | 'general-loop';

/** Rule input must consume the exact full request and can only route reads. */
export interface ExactReadIntentRule {
  readonly exactRequest: string;
  readonly targetId: string;
  readonly effect: 'read';
}

/** Governed classifier result; model execution/metering itself remains an Activity. */
export type GovernedIntentClassification =
  | {
      readonly status: 'matched';
      readonly targetId: string;
      readonly effect: 'read' | 'mutation';
      readonly redacted: true;
      readonly metered: true;
      readonly executedInActivity: true;
    }
  | {
      readonly status: 'ambiguous';
      readonly redacted: true;
      readonly metered: true;
      readonly executedInActivity: true;
    };

/** Typed route outcome; denials are terminal and cannot fall through. */
export type IntentRoute =
  | {
      readonly status: 'routed';
      readonly strategy: IntentStrategy;
      readonly targetId: string;
      readonly effect: 'read' | 'mutation';
    }
  | {
      readonly status: 'routed';
      readonly strategy: IntentStrategy;
      readonly targetId: 'general-loop';
      readonly effect: 'read';
    }
  | { readonly status: 'clarify'; readonly strategy: IntentStrategy }
  | { readonly status: 'denied'; readonly strategy: IntentStrategy; readonly code: 'AUTHORIZATION_DENIED' | 'INVALID_AUTOMATIC_ROUTE' };

/** Pre-loop policy input with explicit-routing as the platform default. */
export interface IntentRoutingInput {
  readonly request: string;
  readonly strategy?: IntentStrategy;
  readonly explicitTargetId?: string;
  readonly explicitEffect?: 'read' | 'mutation';
  readonly rules?: readonly ExactReadIntentRule[];
  readonly classification?: GovernedIntentClassification;
  readonly clarifyOnAmbiguity?: boolean;
}

/**
 * Routes only explicit mutations; automatic paths are exact and read-only.
 * Authorization denial is surfaced immediately, never hidden by a fallback.
 */
export function routePreLoopIntent(
  input: IntentRoutingInput,
  authorize: (targetId: string, effect: 'read' | 'mutation') => boolean,
): IntentRoute {
  const strategy = input.strategy ?? 'explicit';
  const canAuthorize = (targetId: string, effect: 'read' | 'mutation'): boolean => {
    try {
      return targetId.trim().length > 0 && authorize(targetId, effect);
    } catch {
      return false;
    }
  };
  const routeGeneral = (): IntentRoute => canAuthorize('general-loop', 'read')
    ? { status: 'routed', strategy, targetId: 'general-loop', effect: 'read' }
    : { status: 'denied', strategy, code: 'AUTHORIZATION_DENIED' };
  if (strategy === 'explicit') {
    if (input.explicitTargetId === undefined) {
      return routeGeneral();
    }
    const effect = input.explicitEffect ?? 'read';
    return canAuthorize(input.explicitTargetId, effect)
      ? {
          status: 'routed',
          strategy,
          targetId: input.explicitTargetId,
          effect,
        }
      : { status: 'denied', strategy, code: 'AUTHORIZATION_DENIED' };
  }
  if (strategy === 'general-loop') {
    return routeGeneral();
  }
  if (strategy === 'rule') {
    const matchingRules = (input.rules ?? []).filter(rule =>
      rule.exactRequest === input.request,
    );
    if (matchingRules.length === 0) {
      return routeGeneral();
    }
    const rule = matchingRules[0];
    if (
      matchingRules.length !== 1 ||
      rule === undefined ||
      rule.effect !== 'read'
    ) {
      return { status: 'denied', strategy, code: 'INVALID_AUTOMATIC_ROUTE' };
    }
    return canAuthorize(rule.targetId, 'read')
      ? { status: 'routed', strategy, targetId: rule.targetId, effect: 'read' }
      : { status: 'denied', strategy, code: 'AUTHORIZATION_DENIED' };
  }
  const classification = input.classification;
  if (
    classification === undefined ||
    classification.redacted !== true ||
    classification.metered !== true ||
    classification.executedInActivity !== true
  ) {
    return { status: 'denied', strategy, code: 'INVALID_AUTOMATIC_ROUTE' };
  }
  if (classification.status === 'ambiguous') {
    return input.clarifyOnAmbiguity
      ? { status: 'clarify', strategy }
      : routeGeneral();
  }
  if (classification.effect !== 'read') {
    return { status: 'denied', strategy, code: 'INVALID_AUTOMATIC_ROUTE' };
  }
  return canAuthorize(classification.targetId, 'read')
    ? {
        status: 'routed',
        strategy,
        targetId: classification.targetId,
        effect: 'read',
      }
    : { status: 'denied', strategy, code: 'AUTHORIZATION_DENIED' };
}

/** Strict operational triage output; the result never grants notification authority. */
export const StructuredTriageSchema = z.object({
  schemaVersion: z.literal(1),
  category: z.enum(['availability', 'quality', 'security', 'other']),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  summary: z.string().trim().min(1),
  indicators: z.array(z.string().trim().min(1)),
}).strict();

/** Strict extracted facts, explicitly represented as candidates with source spans. */
export const StructuredExtractionSchema = z.object({
  schemaVersion: z.literal(1),
  sourceRef: z.string().trim().min(1),
  candidateFacts: z.array(z.object({
    field: z.string().trim().min(1),
    value: z.string(),
    sourceSpan: z.string().trim().min(1),
  }).strict()),
}).strict();

/** Strict summary output with explicit source coverage and omissions. */
export const StructuredSummarySchema = z.object({
  schemaVersion: z.literal(1),
  summary: z.string().trim().min(1),
  coveredRefs: z.array(z.string().trim().min(1)),
  omittedRefs: z.array(z.string().trim().min(1)),
}).strict();

/** Repair suggestions remain proposals and cannot be mistaken for approved criteria. */
export const StructuredRepairObservationSchema = z.object({
  schemaVersion: z.literal(1),
  failureCodes: z.array(z.string().trim().min(1)),
  actionableObservation: z.string().trim().min(1),
  candidateCriteria: z.array(z.string().trim().min(1)),
  criteriaStatus: z.literal('proposal'),
}).strict();

/** Parsed schemas available to auxiliary inference; none imply approval or completion. */
export const AuxiliaryOutputSchemas = Object.freeze({
  triage: StructuredTriageSchema,
  extraction: StructuredExtractionSchema,
  summary: StructuredSummarySchema,
  repair: StructuredRepairObservationSchema,
});

/** Parse and normalize one auxiliary result before it can enter parent context. */
export function parseAuxiliaryOutput<
  T extends keyof typeof AuxiliaryOutputSchemas,
>(
  kind: T,
  output: unknown,
): z.infer<(typeof AuxiliaryOutputSchemas)[T]> {
  return AuxiliaryOutputSchemas[kind].parse(output) as z.infer<
    (typeof AuxiliaryOutputSchemas)[T]
  >;
}
