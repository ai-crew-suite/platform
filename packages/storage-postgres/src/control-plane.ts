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
}
