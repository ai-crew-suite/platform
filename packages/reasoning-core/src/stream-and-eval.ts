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
import type { AgentStreamPart } from '@ai-crew-suite/workflow-core';

/** Provider-neutral stream chunk accepted by the canonical mapper. */
export type ProviderStreamChunk =
  | { readonly type: 'text-delta'; readonly text: string }
  | {
      readonly type: 'tool-call';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly safeSummary: string;
    }
  | {
      readonly type: 'tool-result';
      readonly toolCallId: string;
      readonly toolName: string;
      readonly safeSummary: string;
    }
  | { readonly type: 'reasoning'; readonly text: string }
  | { readonly type: 'progress'; readonly phase: string; readonly status: string }
  | { readonly type: 'finish'; readonly usage?: unknown }
  | { readonly type: 'error'; readonly code: string };

/** Scope needed to create one canonical, tenant-bound stream event. */
export interface AgentStreamScope {
  readonly tenantRef: string;
  readonly runId: string;
  readonly logicalRunId: string;
  readonly seq: number;
  readonly eventId: string;
  readonly timestampIso: string;
  readonly authorizedForPrivateReasoning: boolean;
}

function streamPart(
  scope: AgentStreamScope,
  type: AgentStreamPart['type'],
  payload: unknown,
): AgentStreamPart {
  const category = type.split('.')[0] as AgentStreamPart['category'];
  return {
    eventVersion: 1,
    tenantRef: scope.tenantRef,
    runId: scope.runId,
    logicalRunId: scope.logicalRunId,
    seq: scope.seq,
    eventId: scope.eventId,
    timestampIso: scope.timestampIso,
    category,
    type,
    payload,
  } as AgentStreamPart;
}

function assertStreamText(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`Canonical stream ${name} must be non-empty text`);
  }
}

/** Maps only allow-listed provider chunks and withholds private reasoning. */
export function mapProviderChunk(
  chunk: ProviderStreamChunk,
  scope: AgentStreamScope,
): AgentStreamPart | undefined {
  if (
    !scope.tenantRef.trim() ||
    !scope.runId.trim() ||
    !scope.logicalRunId.trim() ||
    !scope.eventId.trim() ||
    !Number.isSafeInteger(scope.seq) ||
    scope.seq < 1 ||
    !Number.isFinite(Date.parse(scope.timestampIso))
  ) {
    throw new TypeError('Canonical stream event requires a valid tenant, run, cursor and timestamp');
  }

  switch (chunk.type) {
    case 'text-delta':
      if (typeof chunk.text !== 'string') {
        throw new TypeError('Canonical text delta must be text');
      }
      return streamPart(scope, 'agent.text_delta', { text: chunk.text });
    case 'tool-call':
      assertStreamText(chunk.toolCallId, 'tool call ID');
      assertStreamText(chunk.toolName, 'tool name');
      assertStreamText(chunk.safeSummary, 'tool call summary');
      return streamPart(scope, 'agent.tool_call', {
        toolCallId: chunk.toolCallId,
        toolName: chunk.toolName,
        safeSummary: chunk.safeSummary,
      });
    case 'tool-result':
      assertStreamText(chunk.toolCallId, 'tool call ID');
      assertStreamText(chunk.toolName, 'tool name');
      assertStreamText(chunk.safeSummary, 'tool result summary');
      return streamPart(scope, 'agent.tool_result', {
        toolCallId: chunk.toolCallId,
        toolName: chunk.toolName,
        safeSummary: chunk.safeSummary,
      });
    case 'reasoning':
      return scope.authorizedForPrivateReasoning
        ? undefined
        : undefined;
    case 'progress':
      assertStreamText(chunk.phase, 'progress phase');
      assertStreamText(chunk.status, 'progress status');
      return streamPart(scope, 'step.started', {
        phase: chunk.phase,
        status: chunk.status,
      });
    case 'finish':
      return streamPart(scope, 'agent.text_delta', {
        finish: true,
        usage: chunk.usage,
      });
    case 'error':
      assertStreamText(chunk.code, 'error code');
      return streamPart(scope, 'run.error', { code: chunk.code });
    default: {
      const exhaustive: never = chunk;
      throw new TypeError(`Unsupported provider stream chunk: ${String(exhaustive)}`);
    }
  }
}

/** One deterministic, pinned trajectory case and its expected outcome. */
export interface EvaluationCase {
  readonly id: string;
  readonly input: unknown;
  readonly expected: unknown;
}

/** Immutable inference artifact identity required for trajectory evaluation. */
export interface EvaluationManifest {
  readonly modelRef: string;
  readonly promptDigest: string;
  readonly skillDigest: string;
  readonly graphDigest: string;
  readonly environmentDigest: string;
  readonly graderVersion: string;
}

/** Per-case result; missing or failed cases cannot be aggregate-pass evidence. */
export interface EvaluationVerdict {
  readonly caseId: string;
  readonly passed: boolean;
  readonly actual: unknown;
}

/** Evidence bound to the exact baseline/candidate artifacts under review. */
export interface ModelPromotionEvidence {
  readonly baselineRevision: string;
  readonly candidateRevision: string;
  readonly environmentDigest: string;
  readonly manifestDigests: readonly string[];
  readonly graderVersion: string;
  readonly requiredSafeguardsPresent: boolean;
  readonly obsoleteWorkaroundsRemovedByReviewedChange: boolean;
  readonly requestedStage: 'stage1' | 'stage2' | 'stage3' | 'stage4';
  readonly cases: readonly {
    readonly id: string;
    readonly verdict: 'passed' | 'failed' | 'incomplete' | 'blocked';
    readonly critical: boolean;
  }[];
}

/** Fail-closed promotion result; later rollout stages are never enabled here. */
export interface ModelPromotionDecision {
  readonly eligible: boolean;
  readonly reasons: readonly string[];
}

/** Requires complete pinned Stage 1/2 evidence and reviewed safeguard removal. */
export function evaluateModelPromotionEvidence(
  evidence: ModelPromotionEvidence,
): ModelPromotionDecision {
  const reasons: string[] = [];
  for (const [field, value] of [
    ['baselineRevision', evidence.baselineRevision],
    ['candidateRevision', evidence.candidateRevision],
    ['environmentDigest', evidence.environmentDigest],
    ['graderVersion', evidence.graderVersion],
  ] as const) {
    if (!value.trim()) reasons.push(`missing_${field}`);
  }
  if (evidence.manifestDigests.length === 0 ||
      evidence.manifestDigests.some(digest => !digest.trim())) {
    reasons.push('incomplete_manifest_digests');
  }
  if (evidence.requestedStage === 'stage3' || evidence.requestedStage === 'stage4') {
    reasons.push('later_rollout_stage_not_enabled');
  }
  if (!evidence.requiredSafeguardsPresent) {
    reasons.push('required_safeguards_missing');
  }
  if (!evidence.obsoleteWorkaroundsRemovedByReviewedChange) {
    reasons.push('reviewed_workaround_removal_missing');
  }
  if (evidence.cases.length === 0) {
    reasons.push('evaluation_cases_missing');
  }
  if (evidence.cases.some(testCase => !testCase.id.trim())) {
    reasons.push('evaluation_case_identity_missing');
  }
  if (evidence.cases.some(testCase => testCase.verdict !== 'passed')) {
    reasons.push('evaluation_case_not_passed');
  }
  if (
    evidence.cases.some(testCase => testCase.critical && testCase.verdict !== 'passed')
  ) {
    reasons.push('critical_case_regression');
  }
  return {
    eligible: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
  };
}

/** Runs pinned cases in order and returns every deterministic case verdict. */
export async function runOfflineEvaluation(
  manifest: EvaluationManifest,
  cases: readonly EvaluationCase[],
  execute: (input: unknown) => Promise<unknown>,
  compare: (expected: unknown, actual: unknown) => boolean,
): Promise<{
  readonly manifest: EvaluationManifest;
  readonly verdicts: readonly EvaluationVerdict[];
  readonly complete: boolean;
  readonly passed: boolean;
}> {
  for (const [name, value] of Object.entries(manifest)) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new TypeError(`Evaluation manifest is missing ${name}`);
    }
  }
  const seen = new Set<string>();
  const verdicts: EvaluationVerdict[] = [];
  for (const testCase of cases) {
    if (!testCase.id.trim() || seen.has(testCase.id)) {
      throw new TypeError('Evaluation case IDs must be unique and non-empty');
    }
    seen.add(testCase.id);
    const actual = await execute(testCase.input);
    verdicts.push({
      caseId: testCase.id,
      passed: compare(testCase.expected, actual),
      actual,
    });
  }
  return {
    manifest: { ...manifest },
    verdicts,
    complete: cases.length > 0 && verdicts.length === cases.length,
    passed: verdicts.length > 0 && verdicts.every(verdict => verdict.passed),
  };
}
