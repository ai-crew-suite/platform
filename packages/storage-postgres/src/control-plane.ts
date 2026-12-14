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
import { inTenantTransaction, toJson } from './database.js';
import type { PgPool } from './database.js';

/** Durable schedule projection used by Backstage schedule orchestration. */
export interface ControlPlaneScheduleRecord {
  readonly scheduleId: string;
  readonly tenantId: string;
  readonly ownerPrincipalId: string;
  readonly status: 'pending' | 'active' | 'paused' | 'deleted';
  readonly spec: unknown;
  readonly revision: string;
  readonly target: unknown;
  readonly connectionIds: readonly string[];
  readonly version: number;
}

/** Durable clarification state used for digest-bound CAS settlement. */
export interface ControlPlaneClarificationRecord {
  readonly clarificationId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly payloadDigest: string;
  readonly status: 'pending' | 'resolved' | 'expired' | 'cancelled' | 'superseded';
  readonly version: number;
  readonly expiresAt: string;
  readonly responderPrincipalId?: string;
  readonly response?: unknown;
}

/** Immutable revision currently promoted for new workflow runs. */
export interface WorkflowPromotionRecord {
  readonly tenantId: string;
  readonly definitionId: string;
  readonly revision: string;
  readonly handlersDigest: string;
  readonly manifestDigest: string;
  readonly approvalRef: string;
  readonly approvedBy: string;
  readonly version: number;
  readonly promotedAt: string;
}

/** Tenant-wide administrative policy projection. */
export interface ControlPlanePolicyRecord {
  readonly tenantId: string;
  readonly killSwitchEnabled: boolean;
  readonly reason: string;
  readonly changedBy: string;
  readonly version: number;
  readonly updatedAt: string;
}

/** Durable operator recovery request for one run. */
export interface ControlPlaneRecoveryRecord {
  readonly tenantId: string;
  readonly recoveryId: string;
  readonly runId: string;
  readonly requestedBy: string;
  readonly action: 'resume' | 'retry' | 'reconcile';
  readonly status: 'requested' | 'signalled' | 'reconciled' | 'failed';
  readonly auditRef: string;
  readonly request: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Redacted projection of a cataloged workflow revision. */
export interface ControlPlaneWorkflowRecord {
  readonly definitionId: string;
  readonly revision: string;
  readonly handlersDigest: string;
  readonly manifestDigest: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly registeredAt: string;
  readonly active: boolean;
}

/** Live database counters used by the operator fleet projection. */
export interface ControlPlaneFleetSnapshot {
  readonly observedAt: string;
  readonly activeRuns: number;
  readonly terminalRuns: number;
  readonly waitingRuns: number;
  readonly reconciliationRequiredRuns: number;
  readonly schedules: number;
  readonly pendingRecoveries: number;
}

/** Durable voice-session projection bound to an exact tenant and run. */
export interface ControlPlaneVoiceSessionRecord {
  readonly tenantId: string;
  readonly voiceSessionId: string;
  readonly runId: string;
  readonly principalId: string;
  readonly status: 'active' | 'paused' | 'ended' | 'revoked';
  readonly controlRevision: number;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Durable voice control signal; execution authorization remains in the backend. */
export interface ControlPlaneVoiceSignalRecord {
  readonly tenantId: string;
  readonly signalId: string;
  readonly voiceSessionId: string;
  readonly signal: 'steer' | 'abort';
  readonly expectedControlRevision: number;
  readonly issuedBy: string;
  readonly deliveryStatus: 'pending' | 'delivered' | 'failed';
  readonly deliveredAt?: string;
  readonly failureReason?: string;
  readonly createdAt: string;
}

/** Read-only deep-link metadata carried by a notification dispatch. */
export interface NotificationDeepLink {
  readonly route: string;
  readonly label: string;
  readonly runId: string;
}

/** Tenant-fenced notification delivery evidence with no action authority. */
export interface ControlPlaneNotificationDispatchRecord {
  readonly tenantId: string;
  readonly notificationId: string;
  readonly runId: string;
  readonly recipientPrincipalId: string;
  readonly channel: string;
  readonly deliveryStatus: 'pending' | 'dispatched' | 'delivered' | 'failed' | 'read';
  readonly deepLink: NotificationDeepLink;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Tenant-scoped PostgreSQL persistence for Backstage-only coordination records. */
export class PostgresControlPlaneStore {
  public constructor(private readonly pool: PgPool) {}

  /** Creates an idempotent durable schedule projection. */
  public async createSchedule(
    schedule: Omit<ControlPlaneScheduleRecord, 'version' | 'status'>,
  ): Promise<'created' | 'existing'> {
    return inTenantTransaction(this.pool, schedule.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.control_plane_schedules (
           tenant_id, schedule_id, owner_principal_id, status, record_json
         ) VALUES ($1, $2, $3, 'pending', $4::jsonb)
         ON CONFLICT (tenant_id, schedule_id) DO NOTHING
         RETURNING schedule_id`,
        [
          schedule.tenantId,
          schedule.scheduleId,
          schedule.ownerPrincipalId,
          toJson(schedule),
        ],
      );
      if (inserted.rowCount === 1) return 'created';
      const existing = await client.query(
        `SELECT record_json FROM public.control_plane_schedules
         WHERE tenant_id = $1 AND schedule_id = $2`,
        [schedule.tenantId, schedule.scheduleId],
      );
      if (toJson(existing.rows[0]?.['record_json']) !== toJson(schedule)) {
        throw new Error('Schedule identity is already bound to different data');
      }
      return 'existing';
    });
  }

  /** Lists schedules owned by the verified principal. */
  public async listSchedules(
    tenantId: string,
    ownerPrincipalId: string,
  ): Promise<readonly ControlPlaneScheduleRecord[]> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT record_json, status, version
         FROM public.control_plane_schedules
         WHERE tenant_id = $1 AND owner_principal_id = $2 AND status <> 'deleted'
         ORDER BY created_at_utc DESC, schedule_id ASC`,
        [tenantId, ownerPrincipalId],
      );
      return result.rows.map(row => ({
        ...this.parseJson<ControlPlaneScheduleRecord>(row['record_json']),
        status: row['status'] as ControlPlaneScheduleRecord['status'],
        version: Number(row['version']),
      }));
    });
  }

  /** Loads one exact tenant schedule without cross-owner disclosure. */
  public async getSchedule(
    tenantId: string,
    ownerPrincipalId: string,
    scheduleId: string,
  ): Promise<ControlPlaneScheduleRecord | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT record_json, status, version
         FROM public.control_plane_schedules
         WHERE tenant_id = $1 AND owner_principal_id = $2
           AND schedule_id = $3 AND status <> 'deleted'`,
        [tenantId, ownerPrincipalId, scheduleId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : {
        ...this.parseJson<ControlPlaneScheduleRecord>(row['record_json']),
        status: row['status'] as ControlPlaneScheduleRecord['status'],
        version: Number(row['version']),
      };
    });
  }

  /** Applies an optimistic schedule status change for its verified owner. */
  public async updateScheduleStatus(input: {
    readonly tenantId: string;
    readonly ownerPrincipalId: string;
    readonly scheduleId: string;
    readonly expectedVersion: number;
    readonly status: ControlPlaneScheduleRecord['status'];
  }): Promise<'updated' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.control_plane_schedules
         SET status = $5, version = version + 1, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND owner_principal_id = $2
           AND schedule_id = $3 AND version = $4 AND status <> 'deleted'
         RETURNING schedule_id`,
        [
          input.tenantId,
          input.ownerPrincipalId,
          input.scheduleId,
          input.expectedVersion,
          input.status,
        ],
      );
      return result.rowCount === 1 ? 'updated' : 'conflict';
    });
  }

  /** Atomically records a signed webhook delivery once per tenant and adapter. */
  public async admitWebhook(input: {
    readonly tenantId: string;
    readonly adapter: string;
    readonly deliveryId: string;
    readonly servicePrincipalId: string;
    readonly payloadDigest: string;
  }): Promise<'admitted' | 'replay' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.control_plane_webhook_deliveries (
           tenant_id, adapter, delivery_id, service_principal_id, payload_digest
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, adapter, delivery_id) DO NOTHING
         RETURNING delivery_id`,
        [
          input.tenantId,
          input.adapter,
          input.deliveryId,
          input.servicePrincipalId,
          input.payloadDigest,
        ],
      );
      if (inserted.rowCount === 1) return 'admitted';
      const existing = await client.query(
        `SELECT service_principal_id, payload_digest
         FROM public.control_plane_webhook_deliveries
         WHERE tenant_id = $1 AND adapter = $2 AND delivery_id = $3`,
        [input.tenantId, input.adapter, input.deliveryId],
      );
      const row = existing.rows[0];
      return row?.['service_principal_id'] === input.servicePrincipalId &&
          row?.['payload_digest'] === input.payloadDigest
        ? 'replay'
        : 'conflict';
    });
  }

  /** Creates the server-owned pending clarification state. */
  public async createClarification(
    input: Omit<
      ControlPlaneClarificationRecord,
      'status' | 'version' | 'responderPrincipalId' | 'response'
    >,
  ): Promise<'created' | 'existing'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `INSERT INTO public.control_plane_clarifications (
           tenant_id, clarification_id, run_id, checkpoint_id, attempt,
           payload_digest, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, clarification_id) DO NOTHING
         RETURNING clarification_id`,
        [
          input.tenantId,
          input.clarificationId,
          input.runId,
          input.checkpointId,
          input.attempt,
          input.payloadDigest,
          input.expiresAt,
        ],
      );
      return result.rowCount === 1 ? 'created' : 'existing';
    });
  }

  /** Loads one tenant/run-bound clarification. */
  public async getClarification(
    tenantId: string,
    clarificationId: string,
    runId: string,
  ): Promise<ControlPlaneClarificationRecord | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_clarifications
         WHERE tenant_id = $1 AND clarification_id = $2 AND run_id = $3`,
        [tenantId, clarificationId, runId],
      );
      const row = result.rows[0];
      if (row === undefined) return undefined;
      return {
        clarificationId: String(row['clarification_id']),
        tenantId: String(row['tenant_id']),
        runId: String(row['run_id']),
        checkpointId: String(row['checkpoint_id']),
        attempt: Number(row['attempt']),
        payloadDigest: String(row['payload_digest']),
        status: row['status'] as ControlPlaneClarificationRecord['status'],
        version: Number(row['version']),
        expiresAt: new Date(row['expires_at'] as Date | string).toISOString(),
        ...(row['responder_principal_id'] === null
          ? {}
          : { responderPrincipalId: String(row['responder_principal_id']) }),
        ...(row['response_json'] === null
          ? {}
          : { response: this.parseJson(row['response_json']) }),
      };
    });
  }

  /** Settles a clarification only for a matching pending digest and version. */
  public async settleClarification(input: {
    readonly tenantId: string;
    readonly clarificationId: string;
    readonly runId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
    readonly responderPrincipalId: string;
    readonly response: unknown;
  }): Promise<'settled' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.control_plane_clarifications
         SET status = 'resolved', responder_principal_id = $6,
             response_json = $7::jsonb, version = version + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND clarification_id = $2 AND run_id = $3
           AND version = $4 AND payload_digest = $5 AND status = 'pending'
           AND expires_at > clock_timestamp()
         RETURNING clarification_id`,
        [
          input.tenantId,
          input.clarificationId,
          input.runId,
          input.expectedVersion,
          input.expectedDigest,
          input.responderPrincipalId,
          toJson(input.response),
        ],
      );
      return result.rowCount === 1 ? 'settled' : 'conflict';
    });
  }

  /** Persists an idempotent turn into the session's durable follow-up queue. */
  public async enqueueFollowUp(input: {
    readonly tenantId: string;
    readonly sessionKey: string;
    readonly followupId: string;
    readonly principalId: string;
    readonly activeRunId: string;
    readonly payloadDigest: string;
    readonly payload: unknown;
  }): Promise<'queued' | 'replayed' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `INSERT INTO public.control_plane_followups (
           tenant_id, session_key, followup_id, principal_id, active_run_id,
           payload_digest, payload_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (tenant_id, session_key, followup_id) DO NOTHING
         RETURNING followup_id`,
        [
          input.tenantId,
          input.sessionKey,
          input.followupId,
          input.principalId,
          input.activeRunId,
          input.payloadDigest,
          toJson(input.payload),
        ],
      );
      if (result.rowCount === 1) return 'queued';
      const existing = await client.query(
        `SELECT principal_id, payload_digest
         FROM public.control_plane_followups
         WHERE tenant_id = $1 AND session_key = $2 AND followup_id = $3`,
        [input.tenantId, input.sessionKey, input.followupId],
      );
      const row = existing.rows[0];
      return row?.['principal_id'] === input.principalId &&
          row?.['payload_digest'] === input.payloadDigest
        ? 'replayed'
        : 'conflict';
    });
  }

  /** Upserts the one owner feedback record for a run and turn. */
  public async putFeedback(input: {
    readonly tenantId: string;
    readonly scoreId: string;
    readonly principalId: string;
    readonly runId: string;
    readonly turnId: string;
    readonly vote: string;
    readonly details: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly scoreId: string; readonly updated: boolean }> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO public.operator_feedback (
           tenant_id, score_id, principal_id, run_id, turn_id, vote, vote_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (tenant_id, principal_id, run_id, turn_id) DO UPDATE
           SET vote = EXCLUDED.vote, vote_json = EXCLUDED.vote_json,
               updated_at_utc = clock_timestamp()
         RETURNING score_id, (xmax = 0) AS inserted`,
        [
          input.tenantId,
          input.scoreId,
          input.principalId,
          input.runId,
          input.turnId,
          input.vote,
          toJson(input.details),
        ],
      );
      return {
        scoreId: String(result.rows[0]?.['score_id'] ?? input.scoreId),
        updated: result.rows[0]?.['inserted'] !== true,
      };
    });
  }

  /** Lists cataloged revisions and their authoritative active promotion marker. */
  public async listWorkflows(
    tenantId: string,
  ): Promise<readonly ControlPlaneWorkflowRecord[]> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT revision.definition_id, revision.revision,
                revision.handlers_digest, revision.manifest_digest,
                revision.manifest_json, revision.registered_at_utc,
                promotion.active_revision = revision.revision
                  AND promotion.handlers_digest = revision.handlers_digest
                  AND promotion.manifest_digest = revision.manifest_digest AS active
         FROM public.revision_catalog AS revision
         LEFT JOIN public.control_plane_workflow_promotions AS promotion
           ON promotion.tenant_id = revision.tenant_id
          AND promotion.definition_id = revision.definition_id
         WHERE revision.tenant_id = $1
         ORDER BY revision.definition_id ASC, revision.registered_at_utc DESC`,
        [tenantId],
      );
      return result.rows.map(row => ({
        definitionId: String(row['definition_id']),
        revision: String(row['revision']),
        handlersDigest: String(row['handlers_digest']),
        manifestDigest: String(row['manifest_digest']),
        manifest: this.parseJson<Readonly<Record<string, unknown>>>(row['manifest_json']),
        registeredAt: new Date(row['registered_at_utc'] as Date | string).toISOString(),
        active: row['active'] === true,
      }));
    });
  }

  /** Atomically advances the active immutable workflow revision with CAS. */
  public async promoteWorkflowRevision(input: {
    readonly tenantId: string;
    readonly definitionId: string;
    readonly revision: string;
    readonly handlersDigest: string;
    readonly manifestDigest: string;
    readonly expectedVersion: number;
    readonly approvalRef: string;
    readonly approvedBy: string;
  }): Promise<WorkflowPromotionRecord | undefined> {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) {
      throw new RangeError('expectedVersion must be a non-negative safe integer');
    }
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO public.control_plane_workflow_promotions (
           tenant_id, definition_id, active_revision, handlers_digest,
           manifest_digest, approval_ref, approved_by, version
         ) SELECT $1, $2, $3, $4, $5, $6, $7, 1
         WHERE $8 = 0
         ON CONFLICT (tenant_id, definition_id) DO UPDATE
           SET active_revision = EXCLUDED.active_revision,
               handlers_digest = EXCLUDED.handlers_digest,
               manifest_digest = EXCLUDED.manifest_digest,
               approval_ref = EXCLUDED.approval_ref,
               approved_by = EXCLUDED.approved_by,
               version = control_plane_workflow_promotions.version + 1,
               promoted_at_utc = clock_timestamp()
         WHERE control_plane_workflow_promotions.version = $8
         RETURNING *`,
        [
          input.tenantId,
          input.definitionId,
          input.revision,
          input.handlersDigest,
          input.manifestDigest,
          input.approvalRef,
          input.approvedBy,
          input.expectedVersion,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : {
        tenantId: String(row['tenant_id']),
        definitionId: String(row['definition_id']),
        revision: String(row['active_revision']),
        handlersDigest: String(row['handlers_digest']),
        manifestDigest: String(row['manifest_digest']),
        approvalRef: String(row['approval_ref']),
        approvedBy: String(row['approved_by']),
        version: Number(row['version']),
        promotedAt: new Date(row['promoted_at_utc'] as Date | string).toISOString(),
      };
    });
  }

  /** Reads the authoritative active promotion for one workflow. */
  public async getWorkflowPromotion(
    tenantId: string,
    definitionId: string,
  ): Promise<WorkflowPromotionRecord | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_workflow_promotions
         WHERE tenant_id = $1 AND definition_id = $2`,
        [tenantId, definitionId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : {
        tenantId: String(row['tenant_id']),
        definitionId: String(row['definition_id']),
        revision: String(row['active_revision']),
        handlersDigest: String(row['handlers_digest']),
        manifestDigest: String(row['manifest_digest']),
        approvalRef: String(row['approval_ref']),
        approvedBy: String(row['approved_by']),
        version: Number(row['version']),
        promotedAt: new Date(row['promoted_at_utc'] as Date | string).toISOString(),
      };
    });
  }

  /** Reads the durable tenant kill-switch state without process-local caching. */
  public async getPolicyState(
    tenantId: string,
  ): Promise<ControlPlanePolicyRecord> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_policy_state WHERE tenant_id = $1`,
        [tenantId],
      );
      const row = result.rows[0];
      return row === undefined ? {
        tenantId,
        killSwitchEnabled: false,
        reason: 'default policy state',
        changedBy: 'system:default',
        version: 0,
        updatedAt: new Date(0).toISOString(),
      } : {
        tenantId: String(row['tenant_id']),
        killSwitchEnabled: row['kill_switch_enabled'] === true,
        reason: String(row['reason']),
        changedBy: String(row['changed_by']),
        version: Number(row['version']),
        updatedAt: new Date(row['updated_at_utc'] as Date | string).toISOString(),
      };
    });
  }

  /** Applies an optimistic, durable tenant kill-switch change. */
  public async setKillSwitch(input: {
    readonly tenantId: string;
    readonly enabled: boolean;
    readonly reason: string;
    readonly changedBy: string;
    readonly expectedVersion: number;
  }): Promise<ControlPlanePolicyRecord | undefined> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO public.control_plane_policy_state (
           tenant_id, kill_switch_enabled, reason, changed_by, version
         ) SELECT $1, $2, $3, $4, 1
         WHERE $5 = 0
         ON CONFLICT (tenant_id) DO UPDATE
           SET kill_switch_enabled = EXCLUDED.kill_switch_enabled,
               reason = EXCLUDED.reason,
               changed_by = EXCLUDED.changed_by,
               version = control_plane_policy_state.version + 1,
               updated_at_utc = clock_timestamp()
         WHERE control_plane_policy_state.version = $5
         RETURNING *`,
        [
          input.tenantId,
          input.enabled,
          input.reason,
          input.changedBy,
          input.expectedVersion,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : {
        tenantId: String(row['tenant_id']),
        killSwitchEnabled: row['kill_switch_enabled'] === true,
        reason: String(row['reason']),
        changedBy: String(row['changed_by']),
        version: Number(row['version']),
        updatedAt: new Date(row['updated_at_utc'] as Date | string).toISOString(),
      };
    });
  }

  /** Records an idempotent durable operator recovery request. */
  public async recordRecovery(input: {
    readonly tenantId: string;
    readonly recoveryId: string;
    readonly runId: string;
    readonly requestedBy: string;
    readonly action: ControlPlaneRecoveryRecord['action'];
    readonly auditRef: string;
    readonly request: unknown;
  }): Promise<'created' | 'replayed' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.control_plane_recoveries (
           tenant_id, recovery_id, run_id, requested_by, action, audit_ref,
           request_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (tenant_id, recovery_id) DO NOTHING
         RETURNING recovery_id`,
        [
          input.tenantId,
          input.recoveryId,
          input.runId,
          input.requestedBy,
          input.action,
          input.auditRef,
          toJson(input.request),
        ],
      );
      if (inserted.rowCount === 1) return 'created';
      const existing = await client.query<Record<string, unknown>>(
        `SELECT run_id, requested_by, action, request_json
         FROM public.control_plane_recoveries
         WHERE tenant_id = $1 AND recovery_id = $2`,
        [input.tenantId, input.recoveryId],
      );
      const row = existing.rows[0];
      return row?.['run_id'] === input.runId &&
          row?.['requested_by'] === input.requestedBy &&
          row?.['action'] === input.action &&
          toJson(row?.['request_json']) === toJson(input.request)
        ? 'replayed'
        : 'conflict';
    });
  }

  /** Marks recovery signaling outcome without changing run execution state. */
  public async updateRecoveryStatus(input: {
    readonly tenantId: string;
    readonly recoveryId: string;
    readonly status: ControlPlaneRecoveryRecord['status'];
  }): Promise<boolean> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.control_plane_recoveries
         SET status = $3, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND recovery_id = $2`,
        [input.tenantId, input.recoveryId, input.status],
      );
      return result.rowCount === 1;
    });
  }

  /** Acquires a bounded PostgreSQL-backed stream subscriber lease. */
  public async acquireRunSubscriber(input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly subscriberId: string;
    readonly principalId: string;
    readonly maxSubscribers: number;
    readonly leaseSeconds: number;
  }): Promise<boolean> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
        [input.tenantId, input.runId],
      );
      await client.query(
        `DELETE FROM public.control_plane_stream_subscribers
         WHERE tenant_id = $1 AND run_id = $2
           AND lease_until_utc <= clock_timestamp()`,
        [input.tenantId, input.runId],
      );
      const count = await client.query<{ active: string }>(
        `SELECT count(*)::text AS active
         FROM public.control_plane_stream_subscribers
         WHERE tenant_id = $1 AND run_id = $2`,
        [input.tenantId, input.runId],
      );
      if (Number(count.rows[0]?.active ?? 0) >= input.maxSubscribers) return false;
      const inserted = await client.query(
        `INSERT INTO public.control_plane_stream_subscribers (
           tenant_id, run_id, subscriber_id, principal_id, lease_until_utc
         ) VALUES ($1, $2, $3, $4, clock_timestamp() + $5::double precision * interval '1 second')
         RETURNING subscriber_id`,
        [
          input.tenantId,
          input.runId,
          input.subscriberId,
          input.principalId,
          input.leaseSeconds,
        ],
      );
      return inserted.rowCount === 1;
    });
  }

  /** Renews one lease so a stale process cannot consume the subscriber cap. */
  public async renewRunSubscriber(input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly subscriberId: string;
    readonly leaseSeconds: number;
  }): Promise<boolean> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.control_plane_stream_subscribers
         SET lease_until_utc =
           clock_timestamp() + $4::double precision * interval '1 second'
         WHERE tenant_id = $1 AND run_id = $2 AND subscriber_id = $3`,
        [
          input.tenantId,
          input.runId,
          input.subscriberId,
          input.leaseSeconds,
        ],
      );
      return result.rowCount === 1;
    });
  }

  /** Releases a subscriber lease immediately on stream completion. */
  public async releaseRunSubscriber(
    tenantId: string,
    runId: string,
    subscriberId: string,
  ): Promise<void> {
    await inTenantTransaction(this.pool, tenantId, async client => {
      await client.query(
        `DELETE FROM public.control_plane_stream_subscribers
         WHERE tenant_id = $1 AND run_id = $2 AND subscriber_id = $3`,
        [tenantId, runId, subscriberId],
      );
    });
  }

  /** Returns only durable goal-tagged evidence, never inferred client goal state. */
  public async listRunGoalTimeline(
    tenantId: string,
    runId: string,
  ): Promise<readonly Record<string, unknown>[]> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT seq, event_id, event_type, timestamp_utc, payload_json
         FROM public.run_events
         WHERE tenant_id = $1 AND run_id = $2
           AND (
             payload_json ? 'goalId'
             OR payload_json ? 'goalRevision'
             OR payload_json ? 'contractDigest'
             OR event_type LIKE 'goal.%'
           )
         ORDER BY seq ASC`,
        [tenantId, runId],
      );
      return result.rows.map(row => ({
        seq: Number(row['seq']),
        eventId: String(row['event_id']),
        type: String(row['event_type']),
        occurredAt: new Date(row['timestamp_utc'] as Date | string).toISOString(),
        payload: this.parseJson(row['payload_json']),
      }));
    });
  }

  /** Reads current run and recovery counters directly from PostgreSQL. */
  public async getFleetSnapshot(
    tenantId: string,
  ): Promise<ControlPlaneFleetSnapshot> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT clock_timestamp() AS observed_at,
           count(*) FILTER (
             WHERE status NOT IN ('completed', 'failed', 'cancelled', 'timed_out')
           )::integer AS active_runs,
           count(*) FILTER (
             WHERE status IN ('completed', 'failed', 'cancelled', 'timed_out')
           )::integer AS terminal_runs,
           count(*) FILTER (
             WHERE status = 'waiting_for_human_or_reauth'
           )::integer AS waiting_runs,
           count(*) FILTER (
             WHERE status IN ('reconciliation_required', 'dispatch_outcome_unknown')
           )::integer AS reconciliation_required_runs,
           (SELECT count(*)::integer FROM public.control_plane_schedules
            WHERE tenant_id = $1 AND status <> 'deleted') AS schedules,
           (SELECT count(*)::integer FROM public.control_plane_recoveries
            WHERE tenant_id = $1 AND status IN ('requested', 'signalled')) AS pending_recoveries
         FROM public.runs
         WHERE tenant_id = $1`,
        [tenantId],
      );
      const row = result.rows[0]!;
      return {
        observedAt: new Date(row['observed_at'] as Date | string).toISOString(),
        activeRuns: Number(row['active_runs'] ?? 0),
        terminalRuns: Number(row['terminal_runs'] ?? 0),
        waitingRuns: Number(row['waiting_runs'] ?? 0),
        reconciliationRequiredRuns: Number(row['reconciliation_required_runs'] ?? 0),
        schedules: Number(row['schedules'] ?? 0),
        pendingRecoveries: Number(row['pending_recoveries'] ?? 0),
      };
    });
  }

  /** Creates or loads one immutable tenant/run voice-session identity. */
  public async createVoiceSession(input: {
    readonly tenantId: string;
    readonly voiceSessionId: string;
    readonly runId: string;
    readonly principalId: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<ControlPlaneVoiceSessionRecord> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      await client.query(
        `INSERT INTO public.control_plane_voice_sessions (
           tenant_id, voice_session_id, run_id, principal_id, metadata_json
         ) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (tenant_id, voice_session_id) DO NOTHING`,
        [
          input.tenantId,
          input.voiceSessionId,
          input.runId,
          input.principalId,
          toJson(input.metadata ?? {}),
        ],
      );
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_voice_sessions
         WHERE tenant_id = $1 AND voice_session_id = $2`,
        [input.tenantId, input.voiceSessionId],
      );
      const row = result.rows[0];
      if (
        row === undefined ||
        row['run_id'] !== input.runId ||
        row['principal_id'] !== input.principalId
      ) {
        throw new Error('Voice session identity is already bound to different data');
      }
      return this.mapVoiceSession(row);
    });
  }

  /** Atomically records a control signal only at the expected voice revision. */
  public async recordVoiceControlSignal(input: {
    readonly tenantId: string;
    readonly voiceSessionId: string;
    readonly signalId: string;
    readonly signal: ControlPlaneVoiceSignalRecord['signal'];
    readonly expectedControlRevision: number;
    readonly issuedBy: string;
    readonly payloadDigest: string;
  }): Promise<'recorded' | 'conflict' | 'replayed'> {
    if (
      !Number.isSafeInteger(input.expectedControlRevision) ||
      input.expectedControlRevision < 0 ||
      !/^[0-9a-f]{64}$/.test(input.payloadDigest)
    ) {
      throw new RangeError('Voice control revision or payload digest is invalid');
    }

    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const inserted = await client.query(
        `UPDATE public.control_plane_voice_sessions
         SET control_revision = control_revision + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND voice_session_id = $2
           AND control_revision = $3 AND status NOT IN ('ended', 'revoked')
           AND principal_id = $4
         RETURNING control_revision`,
        [
          input.tenantId,
          input.voiceSessionId,
          input.expectedControlRevision,
          input.issuedBy,
        ],
      );
      if (inserted.rowCount !== 1) {
        const replay = await client.query(
          `SELECT 1 FROM public.control_plane_voice_control_signals
           WHERE tenant_id = $1 AND signal_id = $2 AND voice_session_id = $3
             AND signal = $4 AND expected_control_revision = $5 AND issued_by = $6
             AND payload_digest = $7`,
          [
            input.tenantId,
            input.signalId,
            input.voiceSessionId,
            input.signal,
            input.expectedControlRevision,
            input.issuedBy,
            input.payloadDigest,
          ],
        );
        return replay.rowCount === 1 ? 'replayed' : 'conflict';
      }
      await client.query(
        `INSERT INTO public.control_plane_voice_control_signals (
           tenant_id, signal_id, voice_session_id, signal,
           expected_control_revision, issued_by, payload_digest
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.tenantId,
          input.signalId,
          input.voiceSessionId,
          input.signal,
          input.expectedControlRevision,
          input.issuedBy,
          input.payloadDigest,
        ],
      );
      return 'recorded';
    });
  }

  /** Reconciles one durable voice signal delivery after Temporal accepts or rejects it. */
  public async markVoiceControlSignalStatus(input: {
    readonly tenantId: string;
    readonly voiceSessionId: string;
    readonly signalId: string;
    readonly status: 'delivered' | 'failed';
    readonly failureReason?: string;
  }): Promise<boolean> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE public.control_plane_voice_control_signals
         SET delivery_status = $4,
             delivered_at_utc = CASE WHEN $4 = 'delivered'
               THEN clock_timestamp() ELSE NULL END,
             failure_reason = $5
         WHERE tenant_id = $1 AND voice_session_id = $2 AND signal_id = $3
         RETURNING signal`,
        [
          input.tenantId,
          input.voiceSessionId,
          input.signalId,
          input.status,
          input.failureReason?.slice(0, 500) ?? null,
        ],
      );
      if (result.rowCount !== 1) return false;
      if (input.status === 'delivered' && result.rows[0]?.['signal'] === 'abort') {
        await client.query(
          `UPDATE public.control_plane_voice_sessions
           SET status = 'ended', updated_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND voice_session_id = $2`,
          [input.tenantId, input.voiceSessionId],
        );
      }
      return true;
    });
  }

  /** Loads one exact tenant voice session. */
  public async getVoiceSession(
    tenantId: string,
    voiceSessionId: string,
  ): Promise<ControlPlaneVoiceSessionRecord | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_voice_sessions
         WHERE tenant_id = $1 AND voice_session_id = $2`,
        [tenantId, voiceSessionId],
      );
      return result.rows[0] === undefined
        ? undefined
        : this.mapVoiceSession(result.rows[0]);
    });
  }

  /** Lists bounded control signals for one exact tenant voice session. */
  public async listVoiceControlSignals(
    tenantId: string,
    voiceSessionId: string,
    limit = 100,
  ): Promise<readonly ControlPlaneVoiceSignalRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new RangeError('Voice signal limit must be between 1 and 500');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_voice_control_signals
         WHERE tenant_id = $1 AND voice_session_id = $2
         ORDER BY created_at_utc DESC, signal_id ASC
         LIMIT $3`,
        [tenantId, voiceSessionId, limit],
      );
      return result.rows.map(row => ({
        tenantId: String(row['tenant_id']),
        signalId: String(row['signal_id']),
        voiceSessionId: String(row['voice_session_id']),
        signal: row['signal'] as ControlPlaneVoiceSignalRecord['signal'],
        expectedControlRevision: Number(row['expected_control_revision']),
        issuedBy: String(row['issued_by']),
        deliveryStatus: row['delivery_status'] as
          ControlPlaneVoiceSignalRecord['deliveryStatus'],
        ...(row['delivered_at_utc'] === null
          ? {}
          : {
              deliveredAt: new Date(
                row['delivered_at_utc'] as Date | string,
              ).toISOString(),
            }),
        ...(row['failure_reason'] === null
          ? {}
          : { failureReason: String(row['failure_reason']) }),
        createdAt: new Date(row['created_at_utc'] as Date | string).toISOString(),
      }));
    });
  }

  /** Creates a read-only notification delivery projection with no action payload. */
  public async createNotificationDispatch(input: {
    readonly tenantId: string;
    readonly notificationId: string;
    readonly runId: string;
    readonly recipientPrincipalId: string;
    readonly channel: string;
    readonly deepLink: NotificationDeepLink;
  }): Promise<'created' | 'replayed' | 'conflict'> {
    if (
      input.deepLink.runId !== input.runId ||
      !input.deepLink.route.startsWith('/') ||
      input.deepLink.route.startsWith('//')
    ) {
      throw new TypeError('Notification deep link must be run-bound and relative');
    }
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.control_plane_notification_dispatches (
           tenant_id, notification_id, run_id, recipient_principal_id,
           channel, deep_link_json
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (tenant_id, notification_id) DO NOTHING
         RETURNING notification_id`,
        [
          input.tenantId,
          input.notificationId,
          input.runId,
          input.recipientPrincipalId,
          input.channel,
          toJson(input.deepLink),
        ],
      );
      if (inserted.rowCount === 1) return 'created';
      const existing = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_notification_dispatches
         WHERE tenant_id = $1 AND notification_id = $2`,
        [input.tenantId, input.notificationId],
      );
      const row = existing.rows[0];
      return row?.['run_id'] === input.runId &&
          row?.['recipient_principal_id'] === input.recipientPrincipalId &&
          row?.['channel'] === input.channel &&
          toJson(row?.['deep_link_json']) === toJson(input.deepLink)
        ? 'replayed'
        : 'conflict';
    });
  }

  /** Marks delivery/read status for one tenant and recipient-bound notification. */
  public async markNotificationStatus(input: {
    readonly tenantId: string;
    readonly notificationId: string;
    readonly recipientPrincipalId: string;
    readonly status: ControlPlaneNotificationDispatchRecord['deliveryStatus'];
  }): Promise<boolean> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.control_plane_notification_dispatches
         SET delivery_status = $4, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND notification_id = $2
           AND recipient_principal_id = $3`,
        [
          input.tenantId,
          input.notificationId,
          input.recipientPrincipalId,
          input.status,
        ],
      );
      return result.rowCount === 1;
    });
  }

  /** Lists deep-link-only notification projections for one exact recipient. */
  public async listNotificationDispatches(
    tenantId: string,
    recipientPrincipalId: string,
    limit = 100,
  ): Promise<readonly ControlPlaneNotificationDispatchRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new RangeError('Notification limit must be between 1 and 500');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.control_plane_notification_dispatches
         WHERE tenant_id = $1 AND recipient_principal_id = $2
         ORDER BY updated_at_utc DESC, notification_id ASC
         LIMIT $3`,
        [tenantId, recipientPrincipalId, limit],
      );
      return result.rows.map(row => ({
        tenantId: String(row['tenant_id']),
        notificationId: String(row['notification_id']),
        runId: String(row['run_id']),
        recipientPrincipalId: String(row['recipient_principal_id']),
        channel: String(row['channel']),
        deliveryStatus: row['delivery_status'] as
          ControlPlaneNotificationDispatchRecord['deliveryStatus'],
        deepLink: this.parseJson<NotificationDeepLink>(row['deep_link_json']),
        createdAt: new Date(row['created_at_utc'] as Date | string).toISOString(),
        updatedAt: new Date(row['updated_at_utc'] as Date | string).toISOString(),
      }));
    });
  }

  /** Verifies that the required control-plane tables remain queryable. */
  public async probe(): Promise<void> {
    const result = await this.pool.query<{ connected: number }>(
      `SELECT 1 AS connected
       FROM public.control_plane_schedules
       RIGHT JOIN (SELECT 1) AS probe(value) ON TRUE
       LIMIT 1`,
    );
    if (result.rows[0]?.connected !== 1) {
      throw new Error('Control-plane persistence probe failed');
    }
  }

  private parseJson<T>(value: unknown): T {
    return typeof value === 'string' ? JSON.parse(value) as T : value as T;
  }

  private mapVoiceSession(
    row: Record<string, unknown>,
  ): ControlPlaneVoiceSessionRecord {
    return {
      tenantId: String(row['tenant_id']),
      voiceSessionId: String(row['voice_session_id']),
      runId: String(row['run_id']),
      principalId: String(row['principal_id']),
      status: row['status'] as ControlPlaneVoiceSessionRecord['status'],
      controlRevision: Number(row['control_revision']),
      metadata: this.parseJson<Readonly<Record<string, unknown>>>(row['metadata_json']),
      createdAt: new Date(row['created_at_utc'] as Date | string).toISOString(),
      updatedAt: new Date(row['updated_at_utc'] as Date | string).toISOString(),
    };
  }
}
