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
import type { RunIdentity } from '../identity/contracts.js';
import type { RunEventEnvelope } from '../events/stream-contracts.js';

/** The two mutually exclusive ownership groups in a persisted run record. */
export interface RunRecord {
  readonly applicationOwned: ApplicationOwnedRunFields;
  readonly temporalProjection: TemporalReconciledRunFields;
}

/** Product/admission facts authoritative in the application database. */
export interface ApplicationOwnedRunFields {
  readonly tenantRef: string;
  readonly runId: string;
  readonly principalRef: string;
  readonly admissionIdempotencyKey: string;
  readonly requestPayloadDigest: string;
  readonly runIdentity: RunIdentity;
  readonly approvalState: Readonly<Record<string, unknown>>;
  readonly policySnapshot: Readonly<Record<string, unknown>>;
  readonly pinnedManifestRef: string;
  readonly sessionKey?: string;
}

/** Status and execution facts that can be reconciled from Temporal. */
export interface TemporalReconciledRunFields {
  readonly status: RunProjectionStatus;
  readonly physicalWorkflowId?: string;
  readonly temporalRunId?: string;
  readonly currentStepId?: string;
  readonly lastEventSeq: number;
  readonly terminalOutcome?: RunTerminalOutcome;
}

/** Projection states for admission, uncertain dispatch, execution, and finish. */
export type RunProjectionStatus =
  | 'accepted_locally'
  | 'dispatching'
  | 'dispatch_outcome_unknown'
  | 'dispatch_confirmed'
  | 'running'
  | 'waiting_for_human_or_reauth'
  | 'result_produced'
  | 'result_committed'
  | 'reconciliation_required'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

/** Terminal result recorded in the Temporal-reconcilable projection. */
export type RunTerminalOutcome = 'completed' | 'failed' | 'cancelled' | 'timed_out';

/** Admission idempotency tuple scoped to tenant and verified principal. */
export interface RunAdmissionKey {
  readonly tenantRef: string;
  readonly principalRef: string;
  readonly idempotencyKey: string;
}

/** New run data supplied when an admission binding is first inserted. */
export interface RunAdmission extends RunAdmissionKey {
  readonly runId: string;
  readonly requestPayloadDigest: string;
  readonly runIdentity: RunIdentity;
  readonly approvalState: Readonly<Record<string, unknown>>;
  readonly policySnapshot: Readonly<Record<string, unknown>>;
  readonly pinnedManifestRef: string;
  readonly sessionKey?: string;
}

/** Outcome of an admission insert, including exact idempotent replays. */
export type RunAdmissionResult =
  | { readonly outcome: 'created'; readonly runId: string }
  | { readonly outcome: 'replayed'; readonly runId: string };

/** Dispatch state transition accepted by the uncertain-start protocol. */
export type DispatchTransition =
  | { readonly from: 'accepted_locally'; readonly to: 'dispatching' }
  | {
      readonly from: 'dispatching';
      readonly to: 'dispatch_outcome_unknown' | 'dispatch_confirmed';
    }
  | {
      readonly from: 'dispatch_outcome_unknown';
      readonly to: 'dispatch_confirmed';
    }
  | { readonly from: 'dispatch_confirmed'; readonly to: 'running' };

/** A request to apply one Temporal observation to the run projection. */
export interface RunProjectionUpdate {
  readonly tenantRef: string;
  readonly runId: string;
  readonly physicalWorkflowId: string;
  readonly temporalRunId: string;
  readonly status: RunProjectionStatus;
  readonly currentStepId?: string;
  readonly lastEventSeq: number;
  readonly terminalOutcome?: RunTerminalOutcome;
}

/** Result of applying a monotonic Temporal projection update. */
export type RunProjectionUpdateResult =
  | { readonly outcome: 'updated' }
  | { readonly outcome: 'already_terminal' }
  | { readonly outcome: 'stale_physical_run' }
  | { readonly outcome: 'late_unreconciled_fact' };

/** Append-only business milestone record; this is not execution resume state. */
export interface RunMilestoneRecord {
  readonly tenantRef: string;
  readonly runId: string;
  readonly seq: number;
  readonly name: string;
  readonly recordedAt: string;
  readonly schemaVersion: number;
  readonly artifactRef?: string;
  readonly data?: unknown;
}

/** Portable persistence boundary for admission, projections, and milestones. */
export interface RunStore {
  /** Finds a run record directly by verified tenant/run identity. */
  getRun?(tenantRef: string, runId: string): Promise<RunRecord | undefined>;

  /** Finds an existing admission by its tenant/principal/idempotency tuple. */
  findAdmission(key: RunAdmissionKey): Promise<RunRecord | undefined>;

  /**
   * Inserts a run or returns the prior run on an exact replay.
   *
   * @throws {Error} With code `IDEMPOTENCY_CONFLICT` when the tuple exists but
   * its payload digest differs.
   */
  insertAdmission(admission: RunAdmission): Promise<RunAdmissionResult>;

  /** Applies a legal uncertain-dispatch transition using compare-and-set. */
  transitionDispatch(
    tenantRef: string,
    runId: string,
    transition: DispatchTransition,
  ): Promise<boolean>;

  /** Reconciles only Temporal-owned projection fields; never product fields. */
  reconcileProjection(
    update: RunProjectionUpdate,
  ): Promise<RunProjectionUpdateResult>;

  /** Appends business milestone evidence without changing execution position. */
  checkpoint(
    tenantRef: string,
    runId: string,
    name: string,
    data?: unknown,
  ): Promise<RunMilestoneRecord>;

  /** Atomically appends the next durable canonical run event. */
  appendNextEvent?(
    event: Omit<RunEventEnvelope, 'seq'>,
  ): Promise<RunEventEnvelope>;
}
