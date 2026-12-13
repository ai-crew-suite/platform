/**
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
import { createHash } from 'node:crypto';
import type {
  ApprovalDecision,
  ApprovalRequest,
  ClarificationResponse,
  RunIdentity,
} from '@ai-crew-suite/workflow-core';

export const DEFAULT_REAUTH_TTL_MS = 7 * 24 * 60 * 60_000;
export const MAX_REAUTH_TTL_MS = 30 * 24 * 60 * 60_000;
export const INLINE_PAYLOAD_WARNING_BYTES = 512 * 1024;
export const INLINE_PAYLOAD_HARD_LIMIT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_WORKFLOW_HISTORY_RETENTION_DAYS = 35;
export const MAX_WORKFLOW_HISTORY_RETENTION_DAYS = 95;

/** Validates and normalizes reauthentication suspension TTL. */
export function validateReauthTtlMs(value?: number): number {
  const ttl = value ?? DEFAULT_REAUTH_TTL_MS;
  if (!Number.isSafeInteger(ttl) || ttl < 60 * 60_000 || ttl > MAX_REAUTH_TTL_MS) {
    throw new RangeError('reauth TTL must be between 1h and 30d');
  }
  return ttl;
}

/** Rejects stale, mismatched, duplicate or stale-generation human decisions. */
export function validateApprovalDecision(
  request: ApprovalRequest,
  decision: ApprovalDecision,
  expectedGeneration = request.version,
): 'approve' | 'reject' | 'conflict' {
  if (
    request.status !== 'pending' ||
    request.approvalId !== decision.approvalId ||
    request.runId !== decision.runId ||
    request.tenantId !== decision.tenantId ||
    request.checkpointId !== decision.checkpointId ||
    request.attempt !== decision.attempt ||
    request.payloadDigest !== decision.payloadDigest ||
    request.connectorRevisionDigest !== decision.connectorRevisionDigest ||
    (decision.expectedVersion ?? expectedGeneration) !== expectedGeneration
  ) {
    return 'conflict';
  }
  if (decision.outcome === 'reject') return 'reject';
  return 'approve';
}

/** Validates clarification CAS binding and returns only a conforming response. */
export function validateClarificationResponse(
  response: ClarificationResponse,
  request: {
    readonly clarificationId: string;
    readonly tenantId: string;
    readonly runId: string;
    readonly checkpointId: string;
    readonly attempt: number;
    readonly payloadDigest: string;
    readonly connectorRevisionDigest: string;
  },
): boolean {
  return (
    response.clarificationId === request.clarificationId &&
    response.tenantId === request.tenantId &&
    response.runId === request.runId &&
    response.checkpointId === request.checkpointId &&
    response.attempt === request.attempt &&
    response.payloadDigest === request.payloadDigest &&
    response.connectorRevisionDigest === request.connectorRevisionDigest
  );
}

/** Narrows a child identity by preserving tenant and removing unrelated authority. */
export function narrowChildIdentity(
  parent: RunIdentity,
  childInitiator: RunIdentity['initiator'],
): RunIdentity {
  return Object.freeze({
    identityVersion: 1,
    tenantRef: parent.tenantRef,
    initiator: childInitiator,
    ...(parent.attributedActor ? { attributedActor: parent.attributedActor } : {}),
    ...(parent.triggerRef ? { triggerRef: parent.triggerRef } : {}),
    connectionBindings: Object.freeze([]),
  });
}

/** Derives a deterministic child workflow ID. */
export function deriveChildWorkflowId(parentRunId: string, childRunId: string): string {
  if (!parentRunId.trim() || !childRunId.trim()) {
    throw new TypeError('parent and child run IDs are required');
  }
  return `child-${createHash('sha256')
    .update(JSON.stringify([parentRunId, childRunId]))
    .digest('hex')
    .slice(0, 32)}`;
}

/** Derives a deterministic native schedule occurrence ID. */
export function deriveScheduleOccurrenceId(
  tenantId: string,
  scheduleId: string,
  scheduledTimeIso: string,
): string {
  if (!tenantId.trim() || !scheduleId.trim() || !scheduledTimeIso.trim()) {
    throw new TypeError('schedule occurrence dimensions are required');
  }
  return createHash('sha256')
    .update(JSON.stringify([tenantId, scheduleId, scheduledTimeIso]))
    .digest('hex');
}

/** Validates an execution principal and rejects caller-supplied authority. */
export function validateScheduleExecutionPrincipal(
  principal: unknown,
): principal is {
  readonly kind: 'owner';
} | {
  readonly kind: 'service';
  readonly principal: { readonly kind: 'service'; readonly servicePrincipalId: string };
} {
  if (
    principal !== null &&
    typeof principal === 'object' &&
    (principal as { kind?: unknown }).kind === 'owner'
  ) return true;
  if (
    principal !== null &&
    typeof principal === 'object' &&
    (principal as { kind?: unknown }).kind === 'service'
  ) {
    const nested = (principal as { principal?: unknown }).principal;
    return nested !== null &&
      typeof nested === 'object' &&
      (nested as { kind?: unknown }).kind === 'service' &&
      typeof (nested as { servicePrincipalId?: unknown }).servicePrincipalId === 'string';
  }
  return false;
}

/** Computes the default and maximum audit retention ceiling. */
export function resolveWorkflowRetentionDays(
  maxSuspensionTtlDays: number,
  configuredRetentionDays?: number,
): number {
  if (!Number.isSafeInteger(maxSuspensionTtlDays) ||
      maxSuspensionTtlDays < 1 ||
      maxSuspensionTtlDays > 90) {
    throw new RangeError('maxSuspensionTtl must be between 1d and 90d');
  }
  const ceiling = Math.min(
    95,
    Math.max(DEFAULT_WORKFLOW_HISTORY_RETENTION_DAYS, maxSuspensionTtlDays + 5),
  );
  const retention = configuredRetentionDays ?? ceiling;
  if (!Number.isSafeInteger(retention) ||
      retention < 1 ||
      retention > MAX_WORKFLOW_HISTORY_RETENTION_DAYS ||
      retention > ceiling) {
    throw new RangeError('workflow retention exceeds the audited ceiling');
  }
  return retention;
}

/** Returns one queue poller floor; every required queue has at least one replica. */
export function validateRequiredQueuePollerFloor(
  requiredQueues: readonly string[],
  replicasByQueue: Readonly<Record<string, number>>,
): void {
  for (const queue of requiredQueues) {
    const replicas = replicasByQueue[queue] ?? 0;
    if (!Number.isSafeInteger(replicas) || replicas < 1) {
      throw new Error(`MISSING_QUEUE_POLLERS:${queue}`);
    }
  }
}

/** Reconciles a goal only from an approved digest and a complete immutable predicate vector. */
export function validateGoalReconciliationSpec(spec: {
  readonly approval?: { readonly contractDigest?: string };
  readonly contractDigest: string;
  readonly predicates: readonly unknown[];
  readonly repairEntry: string;
  readonly innerRepairLoops?: boolean;
}): void {
  if (spec.approval?.contractDigest !== spec.contractDigest) {
    throw new Error('GOAL_REVISION_DIGEST_MISMATCH');
  }
  if (spec.predicates.length === 0) {
    throw new Error('GOAL_PREDICATE_VECTOR_EMPTY');
  }
  if (!spec.repairEntry.trim()) {
    throw new Error('GOAL_REPAIR_ENTRY_REQUIRED');
  }
  if (spec.innerRepairLoops) {
    throw new Error('GOAL_INNER_REPAIR_LOOP_PROHIBITED');
  }
}

/** Maps a reconciliation vector to the only stable terminal goal outcomes. */
export function goalReconciliationOutcome(
  verdicts: readonly ('pass' | 'fail' | 'error' | 'unknown')[],
): 'converged' | 'stuck' | 'over_budget' | 'error' | 'cancelled' {
  if (verdicts.length === 0) return 'error';
  if (verdicts.some(verdict => verdict === 'error')) return 'error';
  if (verdicts.some(verdict => verdict === 'unknown')) return 'stuck';
  if (verdicts.every(verdict => verdict === 'pass')) return 'converged';
  return 'stuck';
}
