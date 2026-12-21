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
import { createHash } from 'node:crypto';
import {
  checkInlinePayloadSize,
  encodeSessionKey,
  INLINE_PAYLOAD_HARD_LIMIT_BYTES,
  INLINE_PAYLOAD_WARNING_BYTES,
  PlatformError,
  parseDecimalAmount,
  RedactionEngine,
} from '@ai-crew-suite/workflow-core';
import type {
  ApplicationOwnedRunFields,
  ArtifactInput,
  ArtifactMetadata,
  ArtifactRef,
  ArtifactSink,
  AuditAppendReceipt,
  AuditLogSink,
  BudgetLimits,
  DispatchTransition,
  FinOpsLedgerStore,
  FinOpsSettlement,
  Money,
  ReservationKey,
  ReservationRequest,
  RevisionCatalogStore,
  RevisionKey,
  RevisionRecord,
  RunAdmission,
  RunAdmissionKey,
  RunAdmissionResult,
  RunEventEnvelope,
  RunMilestoneRecord,
  RunProjectionUpdate,
  RunProjectionUpdateResult,
  RunRecord,
  RunStore,
  SessionCompactionCheckpoint,
  SessionHistorySearchResult,
  SessionKey,
  SessionRecord,
  SessionRunClaimResult,
  SessionStore,
  SessionTranscriptEntry,
  UsageSummary,
} from '@ai-crew-suite/workflow-core';
import {
  fromJson,
  inTenantTransaction,
  postgresError,
  toIsoTimestamp,
  toJson,
} from './database.js';
import type { PgClient, PgPool } from './database.js';
import {
  assertArtifactRedacted,
  decryptArtifact,
  encryptArtifact,
  EnvironmentArtifactEncryptionKeyProvider,
  redactForPersistence,
} from './security.js';
import type { ArtifactEncryptionKeyProvider } from './security.js';

export * from './w04.js';
export * from './boot.js';
export * from './security.js';
export * from './control-plane.js';
export * from './inspection.js';
export * from './source-provenance.js';

interface RunDbRow extends Record<string, unknown> {
  tenant_id: string;
  run_id: string;
  logical_run_id: string;
  initiator_id: string;
  idempotency_key: string;
  request_payload_digest: string;
  run_identity: unknown;
  approval_state: unknown;
  policy_snapshot: unknown;
  pinned_manifest_ref: string;
  session_key: string | null;
  status: RunRecord['temporalProjection']['status'];
  temporal_workflow_id: string | null;
  temporal_run_id: string | null;
  current_step_id: string | null;
  last_event_seq: string | number;
  terminal_outcome: RunRecord['temporalProjection']['terminalOutcome'] | null;
  created_at_utc: Date | string;
}

interface StoredArtifact {
  readonly artifactId: string;
  readonly metadata: ArtifactMetadata;
}

interface NotificationClient extends PgClient {
  on(
    event: 'notification',
    listener: (notification: { readonly payload?: string }) => void,
  ): this;
  removeListener(
    event: 'notification',
    listener: (notification: { readonly payload?: string }) => void,
  ): this;
}

function mapRun(row: RunDbRow): RunRecord {
  const applicationOwned: ApplicationOwnedRunFields = {
    tenantRef: row['tenant_id'],
    runId: row['run_id'],
    principalRef: row['initiator_id'],
    admissionIdempotencyKey: row['idempotency_key'],
    requestPayloadDigest: row['request_payload_digest'],
    runIdentity: fromJson<RunAdmission['runIdentity']>(row['run_identity']),
    approvalState: fromJson<Readonly<Record<string, unknown>>>(row['approval_state']),
    policySnapshot: fromJson<Readonly<Record<string, unknown>>>(row['policy_snapshot']),
    pinnedManifestRef: row['pinned_manifest_ref'],
    ...(row['session_key'] === null ? {} : { sessionKey: row['session_key'] }),
  };
  return {
    applicationOwned,
    temporalProjection: {
      status: row['status'],
      ...(row['temporal_workflow_id'] === null
        ? {}
        : { physicalWorkflowId: row['temporal_workflow_id'] }),
      ...(row['temporal_run_id'] === null
        ? {}
        : { temporalRunId: row['temporal_run_id'] }),
      ...(row['current_step_id'] === null ? {} : { currentStepId: row['current_step_id'] }),
      lastEventSeq: Number(row['last_event_seq']),
      ...(row['terminal_outcome'] === null
        ? {}
        : { terminalOutcome: row['terminal_outcome'] }),
    },
  };
}

function runAdmissionValues(
  admission: RunAdmission,
  redaction: RedactionEngine,
): unknown[] {
  return [
    admission.tenantRef,
    admission.runId,
    admission.principalRef,
    admission.idempotencyKey,
    admission.requestPayloadDigest,
    toJson(redactForPersistence(redaction, admission.runIdentity, 'run identity')),
    toJson(redactForPersistence(redaction, admission.approvalState, 'run approval state')),
    toJson(redactForPersistence(redaction, admission.policySnapshot, 'run policy snapshot')),
    admission.pinnedManifestRef,
    admission.sessionKey ?? null,
  ];
}

async function insertArtifact(
  client: PgClient,
  input: ArtifactInput,
  encryption: ArtifactEncryptionKeyProvider,
  redaction: RedactionEngine,
  lifecycleState: 'sandbox' | 'captured' = 'captured',
): Promise<StoredArtifact> {
  redactForPersistence(
    redaction,
    {
      tenantRef: input.tenantRef,
      runId: input.runId,
      sha256: input.sha256,
      contentType: input.contentType,
    },
    'artifact metadata',
  );
  assertArtifactRedacted(redaction, input.bytes, input.contentType);
  if (input.byteLength !== input.bytes.byteLength) {
    throw new TypeError('Artifact byteLength does not match the supplied bytes');
  }
  const digest = createHash('sha256').update(input.bytes).digest('hex');
  if (digest !== input.sha256) {
    throw new TypeError('Artifact sha256 does not match the supplied bytes');
  }
  const artifactId = createHash('sha256')
    .update(input.runId)
    .update('\0')
    .update(input.sha256)
    .digest('hex');
  const key = await encryption.activeKey(input.tenantRef);
  if (key === undefined) {
    throw new Error('ARTIFACT_ENCRYPTION_KEY_UNAVAILABLE');
  }
  const encrypted = encryptArtifact(
    input.bytes,
    key,
    `${input.tenantRef}\0${input.runId}\0${input.sha256}`,
  );
  await client.query(
    `INSERT INTO public.artifacts (
       tenant_id, artifact_id, run_id, sha256, byte_length, content_type,
      inline_bytes, key_version, provenance, lifecycle_state
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
     ON CONFLICT (tenant_id, artifact_id) DO NOTHING`,
    [
      input.tenantRef,
      artifactId,
      input.runId,
      input.sha256,
      input.byteLength,
      input.contentType,
      encrypted.ciphertext,
      key.version,
      toJson({
        encryption: 'aes-256-gcm',
        nonce: encrypted.nonce,
        authTag: encrypted.authTag,
      }),
      lifecycleState,
    ],
  );
  const result = await client.query(
    `SELECT run_id, sha256, byte_length, content_type
     FROM public.artifacts WHERE tenant_id = $1 AND artifact_id = $2`,
    [input.tenantRef, artifactId],
  );
  const row = result.rows[0];
  if (
    row === undefined ||
    row['run_id'] !== input.runId ||
    row['sha256'] !== input.sha256 ||
    Number(row['byte_length']) !== input.byteLength ||
    row['content_type'] !== input.contentType
  ) {
    throw new Error('Content-addressed artifact metadata conflicts with an existing record');
  }
  return {
    artifactId,
    metadata: {
      tenantRef: input.tenantRef,
      runId: input.runId,
      sha256: input.sha256,
      byteLength: input.byteLength,
      contentType: input.contentType,
    },
  };
}

function mapSession(row: Record<string, unknown>): SessionRecord {
  const key: SessionKey = {
    tenantRef: String(row['tenant_id']),
    entityRef: String(row['entity_ref']),
    channel: String(row['channel']),
    threadId: String(row['thread_id']),
    principalRef: String(row['principal_ref']),
    sessionId: String(row['session_id']),
  };
  return {
    tenantRef: key.tenantRef,
    key,
    status: row['status'] as SessionRecord['status'],
    ...(row['active_run_id'] === null ? {} : { activeRunId: String(row['active_run_id']) }),
    compactionRevision: Number(row['compaction_revision']),
  };
}

function sessionValues(key: SessionKey): unknown[] {
  return [
    key.tenantRef,
    encodeSessionKey(key),
    key.entityRef,
    key.channel,
    key.threadId,
    key.principalRef,
    key.sessionId,
  ];
}

function sessionPredicates(): string {
  return `tenant_id = $1 AND session_key = $2 AND entity_ref = $3
          AND channel = $4 AND thread_id = $5 AND principal_ref = $6
          AND session_id = $7`;
}

function sessionScopeValues(key: SessionKey): unknown[] {
  return sessionValues(key);
}

function mapEvent(row: Record<string, unknown>): RunEventEnvelope {
  return {
    eventVersion: Number(row['event_version']) as 1,
    tenantRef: String(row['tenant_id']),
    runId: String(row['run_id']),
    logicalRunId: String(row['logical_run_id']),
    seq: Number(row['seq']),
    eventId: String(row['event_id']),
    timestampIso: toIsoTimestamp(row['timestamp_utc'] as Date | string),
    category: row['category'] as RunEventEnvelope['category'],
    type: String(row['event_type']) as RunEventEnvelope['type'],
    ...(row['occurrence_id'] === null ? {} : { occurrenceId: String(row['occurrence_id']) }),
    ...(row['step_id'] === null ? {} : { stepId: String(row['step_id']) }),
    payload: fromJson<unknown>(row['payload_json']),
  };
}

function decimalToCurrency(amountMicros: bigint): string {
  const negative = amountMicros < 0n;
  const absolute = negative ? -amountMicros : amountMicros;
  const digits = absolute.toString().padStart(9, '0');
  const major = digits.slice(0, -8);
  const fraction = digits.slice(-8);
  return `${negative ? '-' : ''}${major}.${fraction}`;
}

function count(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${field} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function ensureSameRun(
  requests: readonly ReservationRequest[],
): { tenantRef: string; logicalRunId: string } | undefined {
  const first = requests[0];
  if (first === undefined) {
    return undefined;
  }
  if (
    requests.some(
      request =>
        request.tenantRef !== first.tenantRef ||
        request.logicalRunId !== first.logicalRunId,
    )
  ) {
    throw new TypeError('reserveMany requests must share one tenant and logical run');
  }
  return { tenantRef: first.tenantRef, logicalRunId: first.logicalRunId };
}

/** PostgreSQL implementation of the hybrid-authority durable run port. */
export class PostgresRunStore implements RunStore {
  constructor(
    private readonly pool: PgPool,
    private readonly encryption: ArtifactEncryptionKeyProvider =
      new EnvironmentArtifactEncryptionKeyProvider(),
    private readonly redaction: RedactionEngine = new RedactionEngine(),
  ) {}

  async getRun(tenantRef: string, runId: string): Promise<RunRecord | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<RunDbRow>(
        `SELECT r.* FROM public.runs AS r
         WHERE r.tenant_id = $1 AND r.run_id = $2`,
        [tenantRef, runId],
      );
      return result.rows[0] === undefined ? undefined : mapRun(result.rows[0]);
    });
  }

  /** Lists caller-owned runs in a bounded tenant-first query for the control plane. */
  async listRuns(
    tenantRef: string,
    principalRef: string,
    limit: number,
  ): Promise<readonly RunRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 101) {
      throw new RangeError('Run list limit must be between 1 and 101');
    }
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<RunDbRow>(
        `SELECT r.*
         FROM public.runs AS r
         WHERE r.tenant_id = $1 AND r.initiator_id = $2
         ORDER BY r.created_at_utc DESC, r.run_id DESC
         LIMIT $3`,
        [tenantRef, principalRef, limit],
      );
      return result.rows.map(row => ({
        ...mapRun(row),
        applicationOwned: {
          ...mapRun(row).applicationOwned,
          createdAtUtc: toIsoTimestamp(row.created_at_utc),
        },
      }));
    });
  }

  async findAdmission(key: RunAdmissionKey): Promise<RunRecord | undefined> {
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query<RunDbRow>(
        `SELECT r.*
         FROM public.run_admission_idempotency AS a
         JOIN public.runs AS r
           ON r.tenant_id = a.tenant_id AND r.run_id = a.run_id
         WHERE a.tenant_id = $1 AND a.initiator_id = $2 AND a.idempotency_key = $3`,
        [key.tenantRef, key.principalRef, key.idempotencyKey],
      );
      return result.rows[0] === undefined ? undefined : mapRun(result.rows[0]);
    });
  }

  async insertAdmission(admission: RunAdmission): Promise<RunAdmissionResult> {
    redactForPersistence(this.redaction, admission, 'run admission');
    return inTenantTransaction(this.pool, admission.tenantRef, async client => {
      const tuple = toJson([
        admission.tenantRef,
        admission.principalRef,
        admission.idempotencyKey,
      ]);
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [tuple],
      );
      const existing = await client.query<RunDbRow>(
        `SELECT r.*
         FROM public.run_admission_idempotency AS a
         JOIN public.runs AS r
           ON r.tenant_id = a.tenant_id AND r.run_id = a.run_id
         WHERE a.tenant_id = $1 AND a.initiator_id = $2 AND a.idempotency_key = $3`,
        [admission.tenantRef, admission.principalRef, admission.idempotencyKey],
      );
      const prior = existing.rows[0];
      if (prior !== undefined) {
        if (prior.request_payload_digest !== admission.requestPayloadDigest) {
          throw new PlatformError('IDEMPOTENCY_CONFLICT');
        }
        return { outcome: 'replayed', runId: prior.run_id };
      }

      await client.query(
        `INSERT INTO public.runs (
           tenant_id, run_id, logical_run_id, initiator_id, idempotency_key,
           request_payload_digest, run_identity, approval_state, policy_snapshot,
           pinned_manifest_ref, session_key, status
         ) VALUES (
           $1, $2, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10,
           'accepted_locally'
         )`,
        runAdmissionValues(admission, this.redaction),
      );
      await client.query(
        `INSERT INTO public.run_admission_idempotency (
           tenant_id, initiator_id, idempotency_key, run_id, request_payload_digest
         ) VALUES ($1, $3, $4, $2, $5)`,
        [
          admission.tenantRef,
          admission.runId,
          admission.principalRef,
          admission.idempotencyKey,
          admission.requestPayloadDigest,
        ],
      );
      return { outcome: 'created', runId: admission.runId };
    });
  }

  async transitionDispatch(
    tenantRef: string,
    runId: string,
    transition: DispatchTransition,
  ): Promise<boolean> {
    redactForPersistence(this.redaction, transition, 'run dispatch transition');
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.runs
         SET status = $3
         WHERE tenant_id = $1 AND run_id = $2 AND status = $4`,
        [tenantRef, runId, transition.to, transition.from],
      );
      return result.rowCount === 1;
    });
  }

  async reconcileProjection(
    update: RunProjectionUpdate,
  ): Promise<RunProjectionUpdateResult> {
    redactForPersistence(this.redaction, update, 'run projection update');
    return inTenantTransaction(this.pool, update.tenantRef, async client => {
      await client.query(
        "SELECT set_config('app.projection_reconcile', 'true', true)",
      );
      try {
        const terminalOutcome =
          update.terminalOutcome ??
          (['completed', 'failed', 'cancelled', 'timed_out'].includes(update.status)
            ? update.status
            : null);
        const result = await client.query(
          `UPDATE public.runs
           SET temporal_workflow_id = $3, temporal_run_id = $4, status = $5,
               current_step_id = $6, last_event_seq = $7, terminal_outcome = $8
           WHERE tenant_id = $1 AND run_id = $2`,
          [
            update.tenantRef,
            update.runId,
            update.physicalWorkflowId,
            update.temporalRunId,
            update.status,
            update.currentStepId ?? null,
            update.lastEventSeq,
            terminalOutcome,
          ],
        );
        return result.rowCount === 1
          ? { outcome: 'updated' }
          : { outcome: 'late_unreconciled_fact' };
      } catch (error) {
        const { message } = postgresError(error);
        if (
          message === 'already_terminal' ||
          message === 'stale_physical_run' ||
          message === 'late_unreconciled_fact'
        ) {
          return { outcome: message };
        }
        throw error;
      }
    });
  }

  async checkpoint(
    tenantRef: string,
    runId: string,
    name: string,
    data?: unknown,
  ): Promise<RunMilestoneRecord> {
    const safeName = String(redactForPersistence(
      this.redaction,
      name,
      'run checkpoint name',
    ));
    const safeData = data === undefined
      ? undefined
      : redactForPersistence(this.redaction, data, 'run checkpoint');
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const run = await client.query(
        `SELECT 1 FROM public.runs
         WHERE tenant_id = $1 AND run_id = $2 FOR UPDATE`,
        [tenantRef, runId],
      );
      if (run.rowCount !== 1) {
        throw new Error('Cannot append a milestone for a missing run');
      }
      let artifactRef: string | undefined;
      if (safeData !== undefined) {
        const bytes = Buffer.from(toJson(safeData), 'utf8');
        const artifact = await insertArtifact(client, {
          tenantRef,
          runId,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          byteLength: bytes.byteLength,
          contentType: 'application/json',
          bytes,
        }, this.encryption, this.redaction);
        artifactRef = artifact.artifactId;
      }
      const latest = await client.query<{ next_seq: string }>(
        `SELECT (last_milestone_seq + 1)::text AS next_seq
         FROM public.runs
         WHERE tenant_id = $1 AND run_id = $2`,
        [tenantRef, runId],
      );
      const seq = Number(latest.rows[0]!.next_seq);
      const inserted = await client.query<Record<string, unknown>>(
        `INSERT INTO public.run_milestones (
           tenant_id, run_id, seq, milestone_name, schema_version, artifact_ref
         ) VALUES ($1, $2, $3, $4, 1, $5)
         RETURNING seq, milestone_name, recorded_at_utc, schema_version,
                   artifact_ref`,
        [tenantRef, runId, seq, safeName, artifactRef ?? null],
      );
      const row = inserted.rows[0]!;
      return {
        tenantRef,
        runId,
        seq: Number(row['seq']),
        name: String(row['milestone_name']),
        recordedAt: toIsoTimestamp(row['recorded_at_utc'] as Date | string),
        schemaVersion: Number(row['schema_version']),
        ...(row['artifact_ref'] === null ? {} : { artifactRef: String(row['artifact_ref']) }),
      };
    });
  }

  /** Persists one canonical durable event at its assigned per-run sequence. */
  async appendEvent(event: RunEventEnvelope): Promise<RunEventEnvelope> {
    redactForPersistence(this.redaction, event, 'run event envelope');
    const payload = redactForPersistence(this.redaction, event.payload, 'run event');
    return inTenantTransaction(this.pool, event.tenantRef, async client => {
      const inserted = await client.query<Record<string, unknown>>(
        `INSERT INTO public.run_events (
           tenant_id, run_id, seq, event_version, event_id, logical_run_id,
           timestamp_utc, category, event_type, occurrence_id, step_id, payload_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
         RETURNING *`,
        [
          event.tenantRef,
          event.runId,
          event.seq,
          event.eventVersion,
          event.eventId,
          event.logicalRunId,
          event.timestampIso,
          event.category,
          event.type,
          event.occurrenceId ?? null,
          event.stepId ?? null,
          toJson(payload),
        ],
      );
      await client.query(
        `SELECT pg_notify(
           'ai_crew_run_events',
           $1
         )`,
        [toJson({
          tenantId: event.tenantRef,
          runId: event.runId,
          seq: event.seq,
          eventId: event.eventId,
          occurrenceId: event.occurrenceId ?? null,
        })],
      );
      return mapEvent(inserted.rows[0]!);
    });
  }

  /** Atomically allocates the next durable sequence under the run row lock. */
  async appendNextEvent(
    event: Omit<RunEventEnvelope, 'seq'>,
  ): Promise<RunEventEnvelope> {
    redactForPersistence(this.redaction, event, 'run event envelope');
    const payload = redactForPersistence(this.redaction, event.payload, 'run event');
    return inTenantTransaction(this.pool, event.tenantRef, async client => {
      const run = await client.query<{ last_event_seq: string | number }>(
        `SELECT last_event_seq FROM public.runs
         WHERE tenant_id = $1 AND run_id = $2
         FOR UPDATE`,
        [event.tenantRef, event.runId],
      );
      if (run.rows[0] === undefined) {
        throw new Error('Cannot append an event to a missing run');
      }
      const seq = Number(run.rows[0]['last_event_seq']) + 1;
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO public.run_events (
           tenant_id, run_id, seq, event_version, event_id, logical_run_id,
           timestamp_utc, category, event_type, occurrence_id, step_id, payload_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
         RETURNING *`,
        [
          event.tenantRef,
          event.runId,
          seq,
          event.eventVersion,
          event.eventId,
          event.logicalRunId,
          event.timestampIso,
          event.category,
          event.type,
          event.occurrenceId ?? null,
          event.stepId ?? null,
          toJson(payload),
        ],
      );
      await client.query(
        `SELECT pg_notify('ai_crew_run_events', $1)`,
        [toJson({
          tenantId: event.tenantRef,
          runId: event.runId,
          seq,
          eventId: event.eventId,
          occurrenceId: event.occurrenceId ?? null,
        })],
      );
      return mapEvent(result.rows[0]!);
    });
  }

  /** Persists an intentional sequence gap, allowing contiguous replay to discharge it. */
  async abandonSequence(
    tenantRef: string,
    runId: string,
    seqFrom: number,
    seqTo: number,
    reason: string,
  ): Promise<void> {
    if (!Number.isSafeInteger(seqFrom) || !Number.isSafeInteger(seqTo) || seqFrom > seqTo) {
      throw new RangeError('Abandoned sequence range is invalid');
    }
    const safeReason = String(redactForPersistence(
      this.redaction,
      reason,
      'run event abandonment',
    ));
    await inTenantTransaction(this.pool, tenantRef, async client => {
      await client.query(
        `INSERT INTO public.run_event_abandonments (
           tenant_id, run_id, seq_from, seq_to, reason
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, run_id, seq_from, seq_to) DO NOTHING`,
        [tenantRef, runId, seqFrom, seqTo, safeReason],
      );
    });
  }

  /** Reads durable events after a cursor in strict tenant/run sequence order. */
  async listEvents(
    tenantRef: string,
    runId: string,
    afterSeq = 0,
    limit = 10_000,
  ): Promise<readonly RunEventEnvelope[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) {
      throw new RangeError('Event replay limit must be between 1 and 10000');
    }
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.run_events
         WHERE tenant_id = $1 AND run_id = $2 AND seq > $3
         ORDER BY seq ASC LIMIT $4`,
        [tenantRef, runId, afterSeq, limit],
      );
      return result.rows.map(mapEvent);
    });
  }

  /** Reads intentional event gaps for lossless replay cursor validation. */
  async listEventAbandonments(
    tenantRef: string,
    runId: string,
  ): Promise<readonly {
    readonly seqFrom: number;
    readonly seqTo: number;
    readonly reason: string;
  }[]> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT seq_from, seq_to, reason
         FROM public.run_event_abandonments
         WHERE tenant_id = $1 AND run_id = $2
         ORDER BY seq_from ASC, seq_to ASC`,
        [tenantRef, runId],
      );
      return result.rows.map(row => ({
        seqFrom: Number(row['seq_from']),
        seqTo: Number(row['seq_to']),
        reason: String(row['reason']),
      }));
    });
  }

  /** Waits for the existing PostgreSQL run-event notification channel or timeout. */
  async waitForRunEventNotification(
    tenantRef: string,
    runId: string,
    timeoutMs: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new RangeError('Run event notification timeout must be bounded');
    }
    const client = await this.pool.connect() as NotificationClient;
    let listening = false;
    try {
      await client.query('LISTEN ai_crew_run_events');
      listening = true;
      await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          client.removeListener('notification', onNotification);
          resolve();
        };
        const onNotification = (notification: { readonly payload?: string }) => {
          try {
            const payload = JSON.parse(notification.payload ?? '{}') as Record<string, unknown>;
            if (payload['tenantId'] === tenantRef && payload['runId'] === runId) {
              finish();
            }
          } catch {
            // Ignore unrelated or malformed channel payloads; durable polling remains authoritative.
          }
        };
        const timeout = setTimeout(finish, timeoutMs);
        client.on('notification', onNotification);
      });
    } finally {
      try {
        if (listening) await client.query('UNLISTEN ai_crew_run_events');
      } finally {
        client.release();
      }
    }
  }
}

/** PostgreSQL implementation of durable session and compaction storage. */
export class PostgresSessionStore implements SessionStore {
  constructor(
    private readonly pool: PgPool,
    private readonly redaction: RedactionEngine = new RedactionEngine(),
  ) {}

  async get(key: SessionKey): Promise<SessionRecord | undefined> {
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query(
        `SELECT * FROM public.sessions
         WHERE ${sessionPredicates()}`,
        sessionScopeValues(key),
      );
      const row = result.rows[0];
      return row === undefined ? undefined : mapSession(row);
    });
  }

  async getOrCreate(key: SessionKey): Promise<SessionRecord> {
    redactForPersistence(this.redaction, key, 'session identity');
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      await client.query(
        `INSERT INTO public.sessions (
           tenant_id, session_key, entity_ref, channel, thread_id,
           principal_ref, session_id, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'idle')
         ON CONFLICT (tenant_id, session_key) DO NOTHING`,
        sessionValues(key),
      );
      const result = await client.query(
        `SELECT * FROM public.sessions
         WHERE ${sessionPredicates()}`,
        sessionScopeValues(key),
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Session insert did not produce a tenant-visible record');
      }
      return mapSession(row);
    });
  }

  async claimRun(key: SessionKey, runId: string): Promise<SessionRunClaimResult> {
    redactForPersistence(this.redaction, { key, runId }, 'session run claim');
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const values = sessionValues(key);
      await client.query(
        `INSERT INTO public.sessions (
           tenant_id, session_key, entity_ref, channel, thread_id,
           principal_ref, session_id, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'idle')
         ON CONFLICT (tenant_id, session_key) DO NOTHING`,
        values,
      );
      const result = await client.query(
        `UPDATE public.sessions
         SET active_run_id = $8, status = 'active', updated_at_utc = clock_timestamp()
         WHERE ${sessionPredicates()}
           AND status <> 'archived'
           AND (active_run_id IS NULL OR active_run_id = $8)
         RETURNING active_run_id`,
        [...sessionScopeValues(key), runId],
      );
      if (result.rowCount === 1) {
        return { outcome: 'claimed' };
      }

      const current = await client.query(
        `SELECT active_run_id, status FROM public.sessions
         WHERE ${sessionPredicates()}`,
        sessionScopeValues(key),
      );
      const row = current.rows[0];
      if (row?.['active_run_id'] !== null && row?.['active_run_id'] !== undefined) {
        return {
          outcome: 'SESSION_BUSY',
          code: 'SESSION_BUSY',
          httpStatus: 409,
          activeRunId: String(row['active_run_id']),
        };
      }
      throw new Error('Archived session cannot claim a run');
    });
  }

  async appendCompactionCheckpoint(
    checkpoint: SessionCompactionCheckpoint,
  ): Promise<boolean> {
    this.assertCompaction(checkpoint);
    redactForPersistence(this.redaction, checkpoint, 'session compaction envelope');
    const summary = redactForPersistence(
      this.redaction,
      checkpoint.summary,
      'session compaction',
    );
    const expectedSeq = checkpoint.expectedCompactionRevision + 1;
    return inTenantTransaction(this.pool, checkpoint.tenantRef, async client => {
      try {
        const result = await client.query(
          `INSERT INTO public.session_compactions (
             tenant_id, session_key, compaction_seq, checkpoint_id, schema_version,
             covered_through_event_seq, summary_json, source_entry_refs, created_at_utc
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
           ON CONFLICT (tenant_id, session_key, checkpoint_id) DO NOTHING`,
          [
            checkpoint.tenantRef,
            checkpoint.sessionKey,
            expectedSeq,
            checkpoint.checkpointId,
            checkpoint.schemaVersion,
            checkpoint.coveredThroughEventSeq,
            toJson(summary),
            toJson(checkpoint.sourceEntryRefs),
            checkpoint.createdAt,
          ],
        );
        if (result.rowCount === 1) {
          const principal = await client.query(
            `SELECT principal_ref FROM public.sessions
             WHERE tenant_id = $1 AND session_key = $2`,
            [checkpoint.tenantRef, checkpoint.sessionKey],
          );
          const principalRef = principal.rows[0]?.['principal_ref'];
          if (typeof principalRef !== 'string') {
            throw new Error('Session principal is unavailable for compaction indexing');
          }

          await this.indexHistory(
            client,
            checkpoint.tenantRef,
            String(principalRef),
            `compaction:${checkpoint.checkpointId}`,
            undefined,
            checkpoint.sessionKey,
            this.summaryText(summary),
          );
        }
        return result.rowCount === 1;
      } catch (error) {
        if (postgresError(error).message === 'late_unreconciled_fact') {
          return false;
        }
        throw error;
      }
    });
  }

  /** Atomically compacts a session only while idle at the expected revision and coverage. */
  async appendIdleCompactionCheckpoint(
    key: SessionKey,
    checkpoint: SessionCompactionCheckpoint,
  ): Promise<'compacted' | 'conflict'> {
    this.assertCompaction(checkpoint);
    if (
      checkpoint.sessionKey !== encodeSessionKey(key) ||
      checkpoint.tenantRef !== key.tenantRef
    ) {
      return 'conflict';
    }
    redactForPersistence(this.redaction, checkpoint, 'manual session compaction envelope');
    const summary = redactForPersistence(
      this.redaction,
      checkpoint.summary,
      'manual session compaction',
    );
    const expectedSeq = checkpoint.expectedCompactionRevision + 1;
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const current = await client.query<Record<string, unknown>>(
        `SELECT status, compaction_revision,
                COALESCE((
                  SELECT MAX(sequence) FROM public.session_transcript_entries
                  WHERE tenant_id = $1 AND session_key = $2
                ), 0)::bigint AS covered_sequence
         FROM public.sessions
         WHERE ${sessionPredicates()}
         FOR UPDATE`,
        sessionScopeValues(key),
      );
      const row = current.rows[0];
      if (
        row === undefined ||
        row['status'] !== 'idle' ||
        Number(row['compaction_revision']) !== checkpoint.expectedCompactionRevision ||
        Number(row['covered_sequence']) < checkpoint.coveredThroughEventSeq
      ) {
        return 'conflict';
      }
      const inserted = await client.query(
        `INSERT INTO public.session_compactions (
           tenant_id, session_key, compaction_seq, checkpoint_id, schema_version,
           covered_through_event_seq, summary_json, source_entry_refs, created_at_utc
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9)
         ON CONFLICT (tenant_id, session_key, checkpoint_id) DO NOTHING`,
        [
          checkpoint.tenantRef,
          checkpoint.sessionKey,
          expectedSeq,
          checkpoint.checkpointId,
          checkpoint.schemaVersion,
          checkpoint.coveredThroughEventSeq,
          toJson(summary),
          toJson(checkpoint.sourceEntryRefs),
          checkpoint.createdAt,
        ],
      );
      return inserted.rowCount === 1 ? 'compacted' : 'conflict';
    });
  }

  async releaseRun(key: SessionKey, runId: string): Promise<boolean> {
    redactForPersistence(this.redaction, { key, runId }, 'session run release');
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.sessions
         SET active_run_id = NULL,
             status = CASE WHEN status = 'active' THEN 'idle' ELSE status END,
             updated_at_utc = clock_timestamp()
         WHERE ${sessionPredicates()} AND active_run_id = $8`,
        [...sessionScopeValues(key), runId],
      );
      return result.rowCount === 1;
    });
  }

  async appendTranscriptEntry(
    key: SessionKey,
    entry: SessionTranscriptEntry,
  ): Promise<SessionTranscriptEntry> {
    const sessionKey = encodeSessionKey(key);
    if (entry.tenantRef !== key.tenantRef || entry.sessionKey !== sessionKey) {
      throw new TypeError('Transcript entry is not bound to the verified session scope');
    }
    if (
      entry.entryId.trim().length === 0 ||
      entry.branch.trim().length === 0 ||
      entry.node.trim().length === 0 ||
      !Number.isSafeInteger(entry.sequence) ||
      entry.sequence < 1
    ) {
      throw new TypeError('Transcript entry identity, branch, node, and sequence are required');
    }
    const payload = redactForPersistence(this.redaction, entry.payload, 'session transcript');
    redactForPersistence(
      this.redaction,
      [
        entry.entryId,
        entry.parentEntryId,
        entry.runId,
        entry.branch,
        entry.node,
        entry.entryType,
      ],
      'session transcript identity',
    );
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const inserted = await client.query<Record<string, unknown>>(
        `INSERT INTO public.session_transcript_entries (
           tenant_id, session_key, entry_id, parent_entry_id, run_id, branch,
           node, sequence, schema_version, entry_type, payload_json, created_at_utc
         )
         SELECT s.tenant_id, s.session_key, $8, $9, $10, $11, $12, $13, $14,
                $15, $16::jsonb, $17
         FROM public.sessions AS s
         WHERE ${sessionPredicates()}
         RETURNING *`,
        [
          ...sessionScopeValues(key),
          entry.entryId,
          entry.parentEntryId ?? null,
          entry.runId ?? null,
          entry.branch,
          entry.node,
          entry.sequence,
          entry.schemaVersion,
          entry.entryType,
          toJson(payload),
          entry.createdAt,
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) {
        throw new Error('Transcript entry session scope was not found');
      }
      if (!entry.entryType.toLowerCase().includes('trace')) {
        await this.indexHistory(
          client,
          key.tenantRef,
          key.principalRef,
          entry.entryId,
          entry.runId,
          sessionKey,
          this.summaryText(payload),
        );
      }
      return this.mapTranscript(row);
    });
  }

  async listTranscript(
    key: SessionKey,
    branch: string,
  ): Promise<readonly SessionTranscriptEntry[]> {
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT e.*
         FROM public.session_transcript_entries AS e
         JOIN public.sessions AS s
           ON s.tenant_id = e.tenant_id AND s.session_key = e.session_key
         WHERE s.tenant_id = $1 AND s.session_key = $2
           AND s.entity_ref = $3 AND s.channel = $4 AND s.thread_id = $5
           AND s.principal_ref = $6 AND s.session_id = $7
           AND e.branch = $8
         ORDER BY e.sequence ASC`,
        [...sessionScopeValues(key), branch],
      );
      return result.rows.map(row => this.mapTranscript(row));
    });
  }

  async searchHistory(
    key: SessionKey,
    query: string,
    limit = 20,
  ): Promise<readonly SessionHistorySearchResult[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('History search limit must be between 1 and 100');
    }
    const safeQuery = String(redactForPersistence(
      this.redaction,
      query,
      'history search query',
    ));
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT h.search_id, h.run_id, h.session_key, h.allowlisted_text,
                ts_rank_cd(h.search_tsv, websearch_to_tsquery('simple', $4)) AS rank
         FROM public.history_search AS h
         JOIN public.sessions AS s
           ON s.tenant_id = h.tenant_id AND s.session_key = h.session_key
         WHERE h.tenant_id = $1 AND h.session_key = $2
           AND h.principal_ref = $3
           AND s.principal_ref = $3
           AND h.search_tsv @@ websearch_to_tsquery('simple', $4)
         ORDER BY rank DESC, h.search_id ASC
         LIMIT $5`,
        [key.tenantRef, encodeSessionKey(key), key.principalRef, safeQuery, limit],
      );
      return result.rows.map(row => ({
        searchId: String(row['search_id']),
        ...(row['run_id'] === null ? {} : { runId: String(row['run_id']) }),
        sessionKey: String(row['session_key']),
        text: String(row['allowlisted_text']),
        rank: Number(row['rank']),
      }));
    });
  }

  private assertCompaction(checkpoint: SessionCompactionCheckpoint): void {
    const summary = checkpoint.summary;
    if (
      typeof summary !== 'object' ||
      summary === null ||
      (summary as { status?: unknown }).status !== 'completed' ||
      typeof (summary as { text?: unknown }).text !== 'string' ||
      (summary as { text: string }).text.trim().length === 0
    ) {
      throw new TypeError('Compaction summary must be a completed non-empty schema object');
    }
    const bytes = Buffer.byteLength(JSON.stringify(summary), 'utf8');
    if (
      bytes > 256 * 1024 ||
      !Number.isSafeInteger(checkpoint.coveredThroughEventSeq) ||
      checkpoint.coveredThroughEventSeq < 0 ||
      !Number.isSafeInteger(checkpoint.expectedCompactionRevision) ||
      checkpoint.expectedCompactionRevision < 0 ||
      !Number.isSafeInteger(checkpoint.schemaVersion) ||
      checkpoint.schemaVersion < 1 ||
      checkpoint.sourceEntryRefs.length > 1_000
    ) {
      throw new RangeError('Compaction checkpoint exceeds schema bounds');
    }
  }

  private summaryText(value: unknown): string {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    if (Buffer.byteLength(serialized, 'utf8') > 256 * 1024) {
      throw new RangeError('Search index text exceeds the configured bound');
    }
    return serialized;
  }

  private async indexHistory(
    client: PgClient,
    tenantRef: string,
    principalRef: string,
    searchId: string,
    runId: string | undefined,
    sessionKey: string,
    text: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO public.history_search (
         tenant_id, principal_ref, search_id, run_id, session_key,
         allowlisted_text, search_tsv
       ) VALUES ($1, $2, $3, $4, $5, $6, to_tsvector('simple', $6))
       ON CONFLICT (tenant_id, search_id) DO UPDATE
         SET principal_ref = EXCLUDED.principal_ref,
             run_id = EXCLUDED.run_id,
             session_key = EXCLUDED.session_key,
             allowlisted_text = EXCLUDED.allowlisted_text,
             search_tsv = EXCLUDED.search_tsv
       WHERE public.history_search.principal_ref = EXCLUDED.principal_ref`,
      [tenantRef, principalRef, searchId, runId ?? null, sessionKey, text],
    );
  }

  private mapTranscript(row: Record<string, unknown>): SessionTranscriptEntry {
    return {
      tenantRef: String(row['tenant_id']),
      sessionKey: String(row['session_key']),
      entryId: String(row['entry_id']),
      ...(row['parent_entry_id'] === null
        ? {}
        : { parentEntryId: String(row['parent_entry_id']) }),
      ...(row['run_id'] === null ? {} : { runId: String(row['run_id']) }),
      branch: String(row['branch']),
      node: String(row['node']),
      sequence: Number(row['sequence']),
      schemaVersion: Number(row['schema_version']),
      entryType: String(row['entry_type']),
      payload: fromJson(row['payload_json']),
      createdAt: toIsoTimestamp(row['created_at_utc'] as Date | string),
    };
  }
}

/** PostgreSQL-backed encrypted, digest-bound artifact lifecycle. */
export class PostgresArtifactSink implements ArtifactSink {
  static readonly ARTIFACT_WARNING_BYTES = INLINE_PAYLOAD_WARNING_BYTES;
  static readonly ARTIFACT_HARD_LIMIT_BYTES = INLINE_PAYLOAD_HARD_LIMIT_BYTES;

  constructor(
    private readonly pool: PgPool,
    private readonly encryption: ArtifactEncryptionKeyProvider =
      new EnvironmentArtifactEncryptionKeyProvider(),
    private readonly redaction: RedactionEngine = new RedactionEngine(),
  ) {}

  async put(input: ArtifactInput): Promise<ArtifactMetadata> {
    await this.store(input, 'captured');
    const published = await this.publish(
      input.tenantRef,
      input.runId,
      input.sha256,
    );
    if (published === undefined) {
      throw new Error('Captured artifact publication failed');
    }
    return published;
  }

  /** Returns small payloads inline and persists oversized payloads by digest. */
  async claimCheckPayload(input: {
    readonly tenantRef: string;
    readonly runId: string;
    readonly bytes: Uint8Array;
    readonly contentType?: string;
  }): Promise<ClaimCheckResult> {
    checkInlinePayloadSize(input.bytes.byteLength);
    if (input.bytes.byteLength < PostgresArtifactSink.ARTIFACT_WARNING_BYTES) {
      return { kind: 'inline', bytes: new Uint8Array(input.bytes) };
    }
    const sha256 = createHash('sha256').update(input.bytes).digest('hex');
    const metadata = await this.put({
      tenantRef: input.tenantRef,
      runId: input.runId,
      sha256,
      byteLength: input.bytes.byteLength,
      contentType: input.contentType ?? 'application/octet-stream',
      bytes: input.bytes,
    });
    const published = await this.publish(
      input.tenantRef,
      input.runId,
      metadata.sha256,
    );
    if (published === undefined) {
      throw new Error('Artifact claim-check publication failed');
    }
    return { kind: 'artifact', artifact: published };
  }

  /** Stores a sandbox artifact that is invisible until capture and publication. */
  async putSandbox(input: ArtifactInput): Promise<ArtifactMetadata> {
    return this.store(input, 'sandbox');
  }

  private async store(
    input: ArtifactInput,
    lifecycleState: 'sandbox' | 'captured',
  ): Promise<ArtifactMetadata> {
    if (
      input.bytes.byteLength >
      PostgresArtifactSink.ARTIFACT_HARD_LIMIT_BYTES
    ) {
      throw new RangeError('Artifact exceeds the 2 MiB hard boundary');
    }
    if (input.byteLength !== input.bytes.byteLength) {
      throw new TypeError('Artifact byteLength does not match the supplied bytes');
    }
    const actualDigest = createHash('sha256').update(input.bytes).digest('hex');
    if (actualDigest !== input.sha256) {
      throw new TypeError('Artifact sha256 does not match the supplied bytes');
    }
    return inTenantTransaction(this.pool, input.tenantRef, async client => {
      return (await insertArtifact(
        client,
        input,
        this.encryption,
        this.redaction,
        lifecycleState,
      )).metadata;
    });
  }

  /** Captures an explicitly sandboxed artifact for subsequent publication. */
  async capture(
    tenantRef: string,
    runId: string,
    sha256: string,
  ): Promise<ArtifactMetadata | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE public.artifacts
         SET lifecycle_state = 'captured'
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND lifecycle_state = 'sandbox'
         RETURNING sha256, byte_length, content_type`,
        [tenantRef, runId, sha256],
      );
      return result.rows[0] === undefined
        ? undefined
        : {
            tenantRef,
            runId,
            sha256: String(result.rows[0]['sha256']),
            byteLength: Number(result.rows[0]['byte_length']),
            contentType: String(result.rows[0]['content_type']),
          };
    });
  }

  /** Publishes only a captured artifact without mutating immutable bytes. */
  async publish(
    tenantRef: string,
    runId: string,
    sha256: string,
  ): Promise<ArtifactMetadata | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE public.artifacts
         SET lifecycle_state = 'published', published_at = clock_timestamp()
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND lifecycle_state = 'captured'
         RETURNING sha256, byte_length, content_type`,
        [tenantRef, runId, sha256],
      );
      const row = result.rows[0];
      if (row !== undefined) {
        return {
          tenantRef,
          runId,
          sha256: String(row['sha256']),
          byteLength: Number(row['byte_length']),
          contentType: String(row['content_type']),
        };
      }
      const existing = await client.query<Record<string, unknown>>(
        `SELECT sha256, byte_length, content_type
         FROM public.artifacts
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND lifecycle_state = 'published'`,
        [tenantRef, runId, sha256],
      );
      const published = existing.rows[0];
      return published === undefined ? undefined : {
        tenantRef,
        runId,
        sha256: String(published['sha256']),
        byteLength: Number(published['byte_length']),
        contentType: String(published['content_type']),
      };
    });
  }

  async getMetadata(
    tenantRef: string,
    runId: string,
    sha256: string,
  ): Promise<ArtifactMetadata | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT sha256, byte_length, content_type, lifecycle_state, legal_hold
         FROM public.artifacts
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND lifecycle_state = 'published'
           AND (retention_until IS NULL OR retention_until > clock_timestamp())
           AND NOT EXISTS (
             SELECT 1 FROM public.legal_holds
             WHERE tenant_id = $1 AND active = TRUE
               AND subject_type IN ('artifact', 'run', 'session')
               AND subject_id IN (
                 public.artifacts.artifact_id,
                 public.artifacts.run_id,
                 public.artifacts.session_key
               )
           )`,
        [tenantRef, runId, sha256],
      );
      const row = result.rows[0];
      if (
        row === undefined ||
        row['lifecycle_state'] !== 'published'
      ) {
        return undefined;
      }
      return {
        tenantRef,
        runId,
        sha256: String(row['sha256']),
        byteLength: Number(row['byte_length']),
        contentType: String(row['content_type']),
      };
    });
  }

  async read(tenantRef: string, runId: string, sha256: string): Promise<Uint8Array> {
    const metadata = await this.getMetadata(tenantRef, runId, sha256);
    if (metadata === undefined) {
      throw new Error('Artifact bytes are unavailable');
    }
    return this.readRange(tenantRef, runId, sha256, 0, metadata.byteLength);
  }

  /** Reads a bounded byte range after exact tenant/run/digest publication checks. */
  async readRange(
    tenantRef: string,
    runId: string,
    sha256: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      length > PostgresArtifactSink.ARTIFACT_HARD_LIMIT_BYTES
    ) {
      throw new RangeError('Artifact read range is invalid');
    }
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT inline_bytes, sha256, byte_length, lifecycle_state, legal_hold,
                key_version, provenance
         FROM public.artifacts
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND lifecycle_state = 'published'
           AND (retention_until IS NULL OR retention_until > clock_timestamp())
           AND NOT EXISTS (
             SELECT 1 FROM public.legal_holds
             WHERE tenant_id = $1 AND active = TRUE
               AND subject_type IN ('artifact', 'run', 'session')
               AND subject_id IN (
                 public.artifacts.artifact_id,
                 public.artifacts.run_id,
                 public.artifacts.session_key
               )
           )`,
        [tenantRef, runId, sha256],
      );
      const row = result.rows[0];
      if (
        row === undefined ||
        row['legal_hold'] === true ||
        !(row['inline_bytes'] instanceof Uint8Array) ||
        offset + length > Number(row['byte_length'])
      ) {
        throw new Error('Artifact bytes are unavailable');
      }
      const keyVersion = String(row['key_version'] ?? '');
      const key = await this.encryption.keyByVersion(tenantRef, keyVersion);
      if (key === undefined) {
        throw new Error('ARTIFACT_ENCRYPTION_KEY_UNAVAILABLE');
      }
      const provenance = fromJson<Record<string, unknown>>(row['provenance']);
      if (
        typeof provenance['nonce'] !== 'string' ||
        typeof provenance['authTag'] !== 'string' ||
        provenance['encryption'] !== 'aes-256-gcm'
      ) {
        throw new Error('Artifact encryption envelope is malformed');
      }
      const bytes = decryptArtifact(
        {
          ciphertext: row['inline_bytes'],
          nonce: provenance['nonce'],
          authTag: provenance['authTag'],
        },
        key,
        `${tenantRef}\0${runId}\0${sha256}`,
      );
      const actual = createHash('sha256').update(bytes).digest('hex');
      if (
        actual !== String(row['sha256']) ||
        bytes.byteLength !== Number(row['byte_length'])
      ) {
        throw new Error('Artifact digest or length mismatch');
      }
      return new Uint8Array(bytes.subarray(offset, offset + length));
    });
  }

  /** Deletes only a tenant/run-scoped artifact, allowing the database hold trigger to veto. */
  async delete(tenantRef: string, runId: string, sha256: string): Promise<boolean> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const held = await client.query(
        `SELECT 1 FROM public.artifacts
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
           AND (
             legal_hold = TRUE
             OR EXISTS (
               SELECT 1 FROM public.legal_holds
               WHERE tenant_id = $1 AND active = TRUE
                 AND subject_type IN ('artifact', 'run', 'session')
                 AND subject_id IN (
                   public.artifacts.artifact_id,
                   public.artifacts.run_id,
                   public.artifacts.session_key
                 )
             )
           )`,
        [tenantRef, runId, sha256],
      );
      if (held.rowCount === 1) {
        throw new Error('LEGAL_HOLD_BLOCKS_ERASURE');
      }
      const result = await client.query(
        `DELETE FROM public.artifacts
         WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3
         RETURNING artifact_id`,
        [tenantRef, runId, sha256],
      );
      return result.rowCount === 1;
    });
  }
}

/** Result of projecting a payload across the inline artifact boundary. */
export type ClaimCheckResult =
  | { readonly kind: 'inline'; readonly bytes: Uint8Array }
  | { readonly kind: 'artifact'; readonly artifact: ArtifactRef };

/** PostgreSQL implementation of append-only FinOps reservation accounting. */
export class PostgresFinOpsLedgerStore implements FinOpsLedgerStore {
  constructor(private readonly pool: PgPool) {}

  async reserveMany(
    limits: BudgetLimits,
    requests: readonly ReservationRequest[],
  ): Promise<readonly ReservationKey[]> {
    const scope = ensureSameRun(requests);
    if (scope === undefined) {
      return [];
    }
    const budgetMicros = parseDecimalAmount(limits.maxSpend.amountMicros);
    const additions = requests.map(request => {
      if (request.estimatedCost.currency !== limits.maxSpend.currency) {
        throw new PlatformError('FINOPS_CURRENCY_MISMATCH');
      }
      return {
        request,
        amount: parseDecimalAmount(request.estimatedCost.amountMicros),
      };
    });

    return inTenantTransaction(this.pool, scope.tenantRef, async client => {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [toJson([scope.tenantRef, scope.logicalRunId])],
      );
      const prior = await client.query(
        `SELECT reservation_id, amount_micros, currency, max_tokens, steps,
                elapsed_wall_clock_ms, fan_out_width, concurrent_calls, attempts
         FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2 AND entry_type = 'reservation'`,
        [scope.tenantRef, scope.logicalRunId],
      );
      const byId = new Map(prior.rows.map(row => [String(row['reservation_id']), row]));
      if (prior.rows.some(row => row['currency'] !== limits.maxSpend.currency)) {
        throw new PlatformError('FINOPS_CURRENCY_MISMATCH');
      }
      const seen = new Map<string, ReservationRequest>();
      let freshAmount = 0n;
      let freshTokens = 0n;
      let freshSteps = 0n;
      let freshElapsed = 0n;
      let freshAttempts = 0n;
      let freshReservation = false;
      const freshAdditions: typeof additions = [];
      for (const { request, amount } of additions) {
        if (amount < 0n) {
          throw new TypeError('Reservation cost must not be negative');
        }
        const duplicate = seen.get(request.reservationId);
        if (duplicate !== undefined) {
          if (
            duplicate.estimatedCost.currency !== request.estimatedCost.currency ||
            parseDecimalAmount(duplicate.estimatedCost.amountMicros) !== amount ||
            duplicate.maxTokens !== request.maxTokens ||
            duplicate.steps !== request.steps ||
            duplicate.elapsedWallClockMs !== request.elapsedWallClockMs ||
            duplicate.fanOutWidth !== request.fanOutWidth ||
            duplicate.concurrentCalls !== request.concurrentCalls ||
            duplicate.attempts !== request.attempts
          ) {
            throw new Error('Reservation id is duplicated with conflicting request data');
          }
          continue;
        }
        seen.set(request.reservationId, request);
        const existing = byId.get(request.reservationId);
        if (existing !== undefined) {
          if (
            BigInt(String(existing['amount_micros'])) !== amount ||
            existing['currency'] !== request.estimatedCost.currency ||
            Number(existing['max_tokens']) !== request.maxTokens ||
            Number(existing['steps']) !== request.steps ||
            Number(existing['elapsed_wall_clock_ms']) !== request.elapsedWallClockMs ||
            Number(existing['fan_out_width']) !== request.fanOutWidth ||
            Number(existing['concurrent_calls']) !== request.concurrentCalls ||
            Number(existing['attempts']) !== request.attempts
          ) {
            throw new Error('Reservation id is already bound to different cost data');
          }
          continue;
        }
        freshAmount += amount;
        freshReservation = true;
        freshAdditions.push({ request, amount });
        freshTokens += count(request.maxTokens, 'maxTokens');
        freshSteps += count(request.steps, 'steps');
        freshElapsed += count(request.elapsedWallClockMs, 'elapsedWallClockMs');
        freshAttempts += count(request.attempts, 'attempts');
      }

      if (freshAmount >= 0n) {
        const unknown = await client.query(
          `SELECT COUNT(*)::text AS count
           FROM public.finops_ledger
           WHERE tenant_id = $1 AND logical_run_id = $2
             AND entry_type = 'settlement' AND unknown_usage = TRUE`,
          [scope.tenantRef, scope.logicalRunId],
        );
        if (
            freshReservation &&
          Number(String(unknown.rows[0]?.['count'] ?? '0')) >= 1
        ) {
          throw new PlatformError('FINOPS_UNKNOWN_USAGE_LIMIT');
        }
      }

      const totals = await client.query(
        `SELECT
           COALESCE((
             SELECT SUM(e.amount_micros)
             FROM public.finops_ledger AS e
             WHERE e.tenant_id = $1 AND e.logical_run_id = $2
               AND e.entry_type = 'settlement' AND NOT e.unknown_usage
           ), 0)::text AS settled_micros,
           COALESCE((
             SELECT SUM(e.amount_micros)
             FROM public.finops_ledger AS e
             WHERE e.tenant_id = $1 AND e.logical_run_id = $2
               AND e.entry_type = 'settlement' AND e.unknown_usage
           ), 0)::text AS unknown_reserved_micros,
           COALESCE((
             SELECT SUM(r.amount_micros)
             FROM public.finops_ledger AS r
             WHERE r.tenant_id = $1 AND r.logical_run_id = $2
               AND r.entry_type = 'reservation'
               AND NOT EXISTS (
                 SELECT 1 FROM public.finops_ledger AS done
                 WHERE done.tenant_id = r.tenant_id
                   AND done.logical_run_id = r.logical_run_id
                   AND done.reservation_id = r.reservation_id
                   AND done.entry_type IN ('settlement', 'release')
               )
           ), 0)::text AS reserved_micros,
           COALESCE((
             SELECT SUM(
               CASE WHEN unknown_usage THEN COALESCE(max_tokens, 0)
                 ELSE COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)
               END
             )
             FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'settlement'
           ), 0)::text AS used_tokens,
           COALESCE((
             SELECT SUM(r.max_tokens)
             FROM public.finops_ledger AS r
             WHERE r.tenant_id = $1 AND r.logical_run_id = $2
               AND r.entry_type = 'reservation'
               AND NOT EXISTS (
                 SELECT 1 FROM public.finops_ledger AS done
                 WHERE done.tenant_id = r.tenant_id
                   AND done.logical_run_id = r.logical_run_id
                   AND done.reservation_id = r.reservation_id
                   AND done.entry_type IN ('settlement', 'release')
               )
           ), 0)::text AS reserved_tokens,
           COALESCE((
             SELECT SUM(steps) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type IN ('reservation', 'settlement')
               AND (entry_type <> 'reservation' OR NOT EXISTS (
                 SELECT 1 FROM public.finops_ledger AS done
                 WHERE done.tenant_id = public.finops_ledger.tenant_id
                   AND done.logical_run_id = public.finops_ledger.logical_run_id
                   AND done.reservation_id = public.finops_ledger.reservation_id
                   AND done.entry_type IN ('settlement', 'release')
               ))
           ), 0)::text AS used_steps,
           COALESCE((
             SELECT SUM(elapsed_wall_clock_ms) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'reservation'
               AND NOT EXISTS (
                 SELECT 1 FROM public.finops_ledger AS done
                 WHERE done.tenant_id = public.finops_ledger.tenant_id
                   AND done.logical_run_id = public.finops_ledger.logical_run_id
                   AND done.reservation_id = public.finops_ledger.reservation_id
                   AND done.entry_type IN ('settlement', 'release')
               )
           ), 0)::text AS reserved_elapsed,
           COALESCE((
             SELECT SUM(elapsed_wall_clock_ms) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'settlement'
           ), 0)::text AS settled_elapsed,
           COALESCE((
             SELECT SUM(attempts) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'reservation'
               AND NOT EXISTS (
                 SELECT 1 FROM public.finops_ledger AS done
                 WHERE done.tenant_id = public.finops_ledger.tenant_id
                   AND done.logical_run_id = public.finops_ledger.logical_run_id
                   AND done.reservation_id = public.finops_ledger.reservation_id
                   AND done.entry_type IN ('settlement', 'release')
               )
           ), 0)::text AS reserved_attempts,
           COALESCE((
             SELECT SUM(attempts) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'settlement'
           ), 0)::text AS settled_attempts,
           COALESCE((
             SELECT MAX(fan_out_width) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'reservation'
           ), 0)::text AS max_fan_out,
           COALESCE((
             SELECT MAX(concurrent_calls) FROM public.finops_ledger
             WHERE tenant_id = $1 AND logical_run_id = $2
               AND entry_type = 'reservation'
           ), 0)::text AS max_concurrent`,
        [scope.tenantRef, scope.logicalRunId],
      );
      const used = totals.rows[0]!;
      const usedCost =
        BigInt(String(used['settled_micros'])) +
        BigInt(String(used['unknown_reserved_micros'])) +
        BigInt(String(used['reserved_micros'])) +
        freshAmount;
      const usedTokens =
        BigInt(String(used['used_tokens'])) +
        BigInt(String(used['reserved_tokens'])) +
        freshTokens;
      const usedSteps =
        BigInt(String(used['used_steps'])) +
        freshSteps;
      const usedWallClock =
        BigInt(String(used['reserved_elapsed'])) +
        BigInt(String(used['settled_elapsed'])) +
        freshElapsed;
      const usedAttempts =
        BigInt(String(used['reserved_attempts'])) +
        BigInt(String(used['settled_attempts'])) +
        freshAttempts;
      const maxFanOut = additions.reduce(
        (value, item) =>
          byId.has(item.request.reservationId)
            ? value
            : value > count(item.request.fanOutWidth, 'fanOutWidth')
              ? value
              : count(item.request.fanOutWidth, 'fanOutWidth'),
        BigInt(String(used['max_fan_out'])),
      );
      const maxConcurrent = additions.reduce(
        (value, item) =>
          byId.has(item.request.reservationId)
            ? value
            : value > count(item.request.concurrentCalls, 'concurrentCalls')
              ? value
              : count(item.request.concurrentCalls, 'concurrentCalls'),
        BigInt(String(used['max_concurrent'])),
      );
      if (
        usedCost > budgetMicros ||
        usedTokens > count(limits.maxTotalTokens, 'maxTotalTokens') ||
        usedSteps > count(limits.maxSteps, 'maxSteps') ||
        usedWallClock > count(limits.maxWallClockMs, 'maxWallClockMs') ||
        maxFanOut > count(limits.maxFanOutWidth, 'maxFanOutWidth') ||
        maxConcurrent > count(limits.maxConcurrentCalls, 'maxConcurrentCalls') ||
        usedAttempts > count(limits.maxTotalAttempts, 'maxTotalAttempts')
      ) {
        throw new PlatformError('FINOPS_BUDGET_EXCEEDED');
      }

      for (const { request, amount } of freshAdditions) {
        await client.query(
          `INSERT INTO public.finops_ledger (
             tenant_id, logical_run_id, reservation_id, entry_type, currency,
             estimated_cost, reserved_amount, amount_micros, max_tokens, steps,
             elapsed_wall_clock_ms, fan_out_width, concurrent_calls, attempts,
             unknown_usage
           ) VALUES ($1, $2, $3, 'reservation', $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, FALSE)`,
          [
            request.tenantRef,
            request.logicalRunId,
            request.reservationId,
            request.estimatedCost.currency,
            decimalToCurrency(amount),
            amount.toString(),
            request.maxTokens,
            request.steps,
            request.elapsedWallClockMs,
            request.fanOutWidth,
            request.concurrentCalls,
            request.attempts,
          ],
        );
      }
      return requests.map(({ tenantRef, logicalRunId, reservationId }) => ({
        tenantRef,
        logicalRunId,
        reservationId,
      }));
    });
  }

  async settle(settlement: FinOpsSettlement): Promise<{
    outcome: 'settled' | 'already_settled';
    settlementId: string;
  }> {
    return inTenantTransaction(this.pool, settlement.tenantRef, async client => {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [toJson([settlement.tenantRef, settlement.logicalRunId])],
      );
      const existing = await client.query(
        `SELECT settlement_id FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
           AND reservation_id = $3 AND entry_type = 'settlement'`,
        [settlement.tenantRef, settlement.logicalRunId, settlement.reservationId],
      );
      if (existing.rows[0] !== undefined) {
        if (existing.rows[0]['settlement_id'] !== settlement.settlementId) {
          throw new Error('Reservation already settled with a different settlement id');
        }
        return { outcome: 'already_settled', settlementId: settlement.settlementId };
      }
      const reservation = await client.query(
        `SELECT currency, amount_micros, reserved_amount, max_tokens, steps,
                elapsed_wall_clock_ms, fan_out_width,
                concurrent_calls, attempts,
                EXISTS (
                  SELECT 1 FROM public.finops_ledger AS terminal
                  WHERE terminal.tenant_id = public.finops_ledger.tenant_id
                    AND terminal.logical_run_id = public.finops_ledger.logical_run_id
                    AND terminal.reservation_id = public.finops_ledger.reservation_id
                    AND terminal.entry_type IN ('settlement', 'release')
                ) AS already_closed
         FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
           AND reservation_id = $3 AND entry_type = 'reservation'`,
        [settlement.tenantRef, settlement.logicalRunId, settlement.reservationId],
      );
      const reserved = reservation.rows[0];
      if (reserved === undefined) {
        throw new Error('Cannot settle a missing reservation');
      }
      if (reserved['already_closed']) {
        throw new Error('Cannot settle a released or already-settled reservation');
      }
      const usage = settlement.usage;
      const currency = usage.status === 'UNKNOWN' ? String(reserved['currency']) : usage.estimatedCost.currency;
      if (currency !== reserved['currency']) {
        throw new PlatformError('FINOPS_CURRENCY_MISMATCH');
      }
      const micros =
        usage.status === 'UNKNOWN'
          ? null
          : parseDecimalAmount(usage.estimatedCost.amountMicros);
      if (micros !== null && micros < 0n) {
        throw new TypeError('Settled cost must not be negative');
      }
      const reservedMicros = BigInt(String(reserved['amount_micros']));
      const releaseMicros =
        micros === null || reservedMicros <= micros
          ? 0n
          : reservedMicros - micros;
      await client.query(
        `INSERT INTO public.finops_ledger (
           tenant_id, logical_run_id, entry_id, reservation_id, settlement_id,
           entry_type, currency, estimated_cost, settled_cost, reserved_amount,
           amount_micros,
           input_tokens, output_tokens, max_tokens, steps, elapsed_wall_clock_ms,
           fan_out_width, concurrent_calls, attempts, usage_status, unknown_usage
         ) VALUES (
           $1, $2, $3, $4, $3, 'settlement', $5, $6, $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15, $16, $17, $18
         )`,
        [
          settlement.tenantRef,
          settlement.logicalRunId,
          settlement.settlementId,
          settlement.reservationId,
          currency,
          micros === null ? null : decimalToCurrency(micros),
          micros === null ? String(reserved['reserved_amount']) : null,
          (micros ?? reservedMicros).toString(),
          usage.status === 'UNKNOWN' ? null : usage.inputTokens,
          usage.status === 'UNKNOWN' ? null : usage.outputTokens,
          reserved['max_tokens'],
          reserved['steps'],
          reserved['elapsed_wall_clock_ms'],
          reserved['fan_out_width'],
          reserved['concurrent_calls'],
          reserved['attempts'],
          usage.status,
          usage.status === 'UNKNOWN',
        ],
      );
      if (releaseMicros > 0n) {
        await client.query(
          `INSERT INTO public.finops_ledger (
             tenant_id, logical_run_id, reservation_id, entry_type, currency,
             amount_micros, unknown_usage
           ) VALUES ($1, $2, $3, 'release', $4, $5, FALSE)`,
          [
            settlement.tenantRef,
            settlement.logicalRunId,
            settlement.reservationId,
            currency,
            releaseMicros.toString(),
          ],
        );
      }
      return { outcome: 'settled', settlementId: settlement.settlementId };
    });
  }

  async release(key: ReservationKey): Promise<boolean> {
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [toJson([key.tenantRef, key.logicalRunId])],
      );
      const reservation = await client.query(
        `SELECT currency, amount_micros FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
           AND reservation_id = $3 AND entry_type = 'reservation'`,
        [key.tenantRef, key.logicalRunId, key.reservationId],
      );
      if (reservation.rows[0] === undefined) {
        return false;
      }
      const released = await client.query(
        `SELECT 1 FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
           AND reservation_id = $3 AND entry_type IN ('settlement', 'release')`,
        [key.tenantRef, key.logicalRunId, key.reservationId],
      );
      if (released.rows[0] !== undefined) {
        return false;
      }
      await client.query(
        `INSERT INTO public.finops_ledger (
           tenant_id, logical_run_id, reservation_id, entry_type, currency,
           amount_micros, unknown_usage
         ) VALUES ($1, $2, $3, 'release', $4, $5, FALSE)`,
        [
          key.tenantRef,
          key.logicalRunId,
          key.reservationId,
          reservation.rows[0]['currency'],
          String(reservation.rows[0]['amount_micros']),
        ],
      );
      return true;
    });
  }

  async getUsageSummary(
    tenantRef: string,
    logicalRunId: string,
  ): Promise<UsageSummary> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT currency,
           COALESCE(SUM(amount_micros) FILTER (
             WHERE entry_type = 'settlement' AND NOT unknown_usage
           ), 0)::text AS known_cost,
           COALESCE(SUM(input_tokens + output_tokens) FILTER (
             WHERE entry_type = 'settlement' AND NOT unknown_usage
           ), 0)::text AS total_tokens,
           COALESCE(SUM(steps) FILTER (WHERE entry_type = 'settlement'), 0)::text AS settled_steps,
           COUNT(*) FILTER (
             WHERE entry_type = 'settlement' AND unknown_usage
           )::text AS unknown_count
         FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
         GROUP BY currency`,
        [tenantRef, logicalRunId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Cannot summarize FinOps usage before a currency is recorded');
      }
      const unknownCount = Number(row['unknown_count']);
      const knownCost = BigInt(String(row['known_cost']));
      const money: Money = {
        amountMicros: knownCost.toString(),
        currency: String(row['currency']),
      };
      return {
        tenantRef,
        logicalRunId,
        settledCost: unknownCount > 0 ? null : money,
        knownSettledCost: money,
        totalTokens: unknownCount > 0 ? null : Number(row['total_tokens']),
        settledSteps: Number(row['settled_steps']),
        unknownUsage: { present: unknownCount > 0, count: unknownCount },
      };
    });
  }
}

/** PostgreSQL implementation of durable, append-only audit intake. */
export class PostgresAuditLogSink implements AuditLogSink {
  constructor(
    private readonly pool: PgPool,
    private readonly redaction: RedactionEngine = new RedactionEngine(),
  ) {}

  async append(entry: Parameters<AuditLogSink['append']>[0]): Promise<AuditAppendReceipt> {
    const actorId = entry.actor?.kind === 'user'
      ? entry.actor.entityRef
      : entry.actor?.servicePrincipalId;
    if (
      entry.actor === undefined ||
      actorId === undefined ||
      actorId.trim().length === 0
    ) {
      throw new TypeError('Audit attribution requires a verified user or service principal');
    }
    redactForPersistence(this.redaction, entry, 'audit event envelope');
    const payload = redactForPersistence(this.redaction, entry.payload, 'audit log');
    return inTenantTransaction(this.pool, entry.tenantRef, async client => {
      const inserted = await client.query(
        `INSERT INTO public.audit_log (
           tenant_id, audit_id, event_type, occurred_at, run_id, session_key,
           actor_kind, actor_id, payload_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         ON CONFLICT (tenant_id, audit_id) DO NOTHING
         RETURNING durable_recorded_at`,
        [
          entry.tenantRef,
          entry.eventId,
          entry.eventType,
          entry.occurredAt,
          entry.runId ?? null,
          entry.sessionKey ?? null,
          entry.actor.kind,
          actorId,
          toJson(payload),
        ],
      );
      if (inserted.rows[0] !== undefined) {
        await client.query(
          `INSERT INTO public.audit_archive_outbox (
             tenant_id, audit_id
           ) VALUES ($1, $2)
           ON CONFLICT (tenant_id, audit_id) DO NOTHING`,
          [entry.tenantRef, entry.eventId],
        );
        return {
          durableRecordedAt: toIsoTimestamp(
            inserted.rows[0]['durable_recorded_at'] as Date | string,
          ),
        };
      }
      await client.query(
        `INSERT INTO public.audit_archive_outbox (
           tenant_id, audit_id
         ) VALUES ($1, $2)
         ON CONFLICT (tenant_id, audit_id) DO NOTHING`,
        [entry.tenantRef, entry.eventId],
      );
      const existing = await client.query(
        `SELECT durable_recorded_at, worm_protected_at, worm_receipt_id,
                event_type, occurred_at, run_id, session_key, payload_json,
                actor_kind, actor_id
         FROM public.audit_log WHERE tenant_id = $1 AND audit_id = $2`,
        [entry.tenantRef, entry.eventId],
      );
      const row = existing.rows[0];
      if (
        row === undefined ||
        row['event_type'] !== entry.eventType ||
        toIsoTimestamp(row['occurred_at'] as Date | string) !== entry.occurredAt ||
        row['run_id'] !== (entry.runId ?? null) ||
        row['session_key'] !== (entry.sessionKey ?? null) ||
        row['actor_kind'] !== entry.actor.kind ||
        row['actor_id'] !== actorId ||
        toJson(fromJson<unknown>(row['payload_json'])) !== toJson(payload)
      ) {
        throw new Error('Audit event id is already bound to different evidence');
      }
      const durableRecordedAt = toIsoTimestamp(row['durable_recorded_at'] as Date | string);
      if (row['worm_protected_at'] !== null && typeof row['worm_receipt_id'] === 'string') {
        return {
          durableRecordedAt,
          wormProtectedAt: toIsoTimestamp(row['worm_protected_at'] as Date | string),
          wormReceiptId: row['worm_receipt_id'],
        };
      }
      return {
        durableRecordedAt,
      };
    });
  }
}

/** PostgreSQL implementation of tenant-scoped immutable revision metadata. */
export class PostgresRevisionCatalogStore implements RevisionCatalogStore {
  constructor(private readonly pool: PgPool) {}

  async upsertRevision(revision: RevisionRecord): Promise<void> {
    await inTenantTransaction(this.pool, revision.tenantRef, async client => {
      await client.query(
        `INSERT INTO public.revision_catalog (
           tenant_id, definition_id, revision, handlers_digest, manifest_digest,
           manifest_json, registered_at_utc
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (tenant_id, definition_id, revision, handlers_digest) DO NOTHING`,
        [
          revision.tenantRef,
          revision.definitionId,
          revision.revision,
          revision.handlersDigest,
          revision.manifestDigest,
          toJson(revision.manifest),
          revision.registeredAt,
        ],
      );
      const stored = await client.query(
        `SELECT manifest_digest, manifest_json = $5::jsonb AS manifest_matches
         FROM public.revision_catalog
         WHERE tenant_id = $1 AND definition_id = $2 AND revision = $3
           AND handlers_digest = $4`,
        [
          revision.tenantRef,
          revision.definitionId,
          revision.revision,
          revision.handlersDigest,
          toJson(revision.manifest),
        ],
      );
      const row = stored.rows[0];
      if (
        row === undefined ||
        row['manifest_digest'] !== revision.manifestDigest ||
        row['manifest_matches'] !== true
      ) {
        throw new Error('Revision identity is already bound to different manifest data');
      }
    });
  }

  async getRevision(key: RevisionKey): Promise<RevisionRecord | undefined> {
    return inTenantTransaction(this.pool, key.tenantRef, async client => {
      const result = await client.query(
        `SELECT * FROM public.revision_catalog
         WHERE tenant_id = $1 AND definition_id = $2 AND revision = $3
           AND handlers_digest = $4`,
        [key.tenantRef, key.definitionId, key.revision, key.handlersDigest],
      );
      return result.rows[0] === undefined ? undefined : this.mapRevision(result.rows[0]);
    });
  }

  async listRevisions(
    tenantRef: string,
    definitionId: string,
  ): Promise<readonly RevisionRecord[]> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT * FROM public.revision_catalog
         WHERE tenant_id = $1 AND definition_id = $2
         ORDER BY registered_at_utc DESC, revision ASC, handlers_digest ASC`,
        [tenantRef, definitionId],
      );
      return result.rows.map(row => this.mapRevision(row));
    });
  }

  private mapRevision(row: Record<string, unknown>): RevisionRecord {
    return {
      tenantRef: String(row['tenant_id']),
      definitionId: String(row['definition_id']),
      revision: String(row['revision']),
      handlersDigest: String(row['handlers_digest']),
      manifestDigest: String(row['manifest_digest']),
      manifest: fromJson<Readonly<Record<string, unknown>>>(row['manifest_json']),
      registeredAt: toIsoTimestamp(row['registered_at_utc'] as Date | string),
    };
  }
}

/** Appends and reconciles transactional WORM archive deliveries independently of SQL intake. */
export class PostgresArchiveOutbox {
  constructor(private readonly pool: PgPool) {}

  /** Returns pending rows so an archive worker can retry them idempotently. */
  async listPending(tenantRef: string, limit = 100): Promise<readonly Record<string, unknown>[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError('Archive outbox limit must be positive');
    }
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT tenant_id, audit_id, outbox_seq, delivery_status, attempt_count,
                last_error, worm_receipt_id, worm_protected_at, created_at_utc
         FROM public.audit_archive_outbox
         WHERE tenant_id = $1 AND delivery_status IN ('pending', 'failed')
         ORDER BY outbox_seq ASC LIMIT $2`,
        [tenantRef, limit],
      );
      return result.rows;
    });
  }

  /** Records a verified object-lock receipt and promotes the audit row to WORM-protected. */
  async confirmReceipt(
    tenantRef: string,
    auditId: string,
    receiptId: string,
  ): Promise<boolean> {
    if (receiptId.trim().length === 0) {
      throw new TypeError('WORM receipt id must be non-empty');
    }
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.audit_log
         SET worm_protected_at = clock_timestamp(), worm_receipt_id = $3
         WHERE tenant_id = $1 AND audit_id = $2
           AND worm_protected_at IS NULL
         RETURNING audit_id`,
        [tenantRef, auditId, receiptId],
      );
      if (result.rowCount !== 1) {
        return false;
      }
      await client.query(
        `UPDATE public.audit_archive_outbox
         SET delivery_status = 'confirmed', worm_receipt_id = $3,
             worm_protected_at = clock_timestamp()
         WHERE tenant_id = $1 AND audit_id = $2`,
        [tenantRef, auditId, receiptId],
      );
      return true;
    });
  }
}

/** Tenant-scoped legal holds and policy retention sweeps. */
export class PostgresRetentionStore {
  constructor(private readonly pool: PgPool) {}

  /** Applies or retrieves an active legal hold for one subject. */
  async setLegalHold(
    tenantRef: string,
    holdId: string,
    subjectType: 'run' | 'session' | 'artifact' | 'audit' | 'memory',
    subjectId: string,
    reason: string,
  ): Promise<void> {
    await inTenantTransaction(this.pool, tenantRef, async client => {
      await client.query(
        `INSERT INTO public.legal_holds (
           tenant_id, hold_id, subject_type, subject_id, reason
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, hold_id) DO NOTHING`,
        [tenantRef, holdId, subjectType, subjectId, reason],
      );
    });
  }

  /** Returns whether a subject is currently protected by a legal hold. */
  async isHeld(tenantRef: string, subjectId: string): Promise<boolean> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT 1 FROM public.legal_holds
         WHERE tenant_id = $1 AND active = TRUE
           AND subject_id = $2`,
        [tenantRef, subjectId],
      );
      return result.rowCount === 1;
    });
  }

  /** Releases a hold only by verified tenant and hold identity. */
  async releaseHold(tenantRef: string, holdId: string): Promise<boolean> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.legal_holds
         SET active = FALSE, released_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND hold_id = $2 AND active = TRUE`,
        [tenantRef, holdId],
      );
      return result.rowCount === 1;
    });
  }
}

/** Asynchronous right-to-be-forgotten request lifecycle. */
export class PostgresErasureStore {
  constructor(private readonly pool: PgPool) {}

  /** Atomically records a pending erasure and suppresses canonical memory reads. */
  async requestErasure(
    tenantRef: string,
    requestId: string,
    principalRef: string,
  ): Promise<'pending' | 'held_exception'> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const holds = await client.query(
        `SELECT 1 FROM public.legal_holds
         WHERE tenant_id = $1 AND active = TRUE
           AND subject_type = 'memory' AND subject_id = $2`,
        [tenantRef, principalRef],
      );
      const status = holds.rowCount === 1 ? 'held_exception' : 'pending';
      await client.query(
        `INSERT INTO public.erasure_requests (
           tenant_id, request_id, principal_ref, status, hold_count
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, request_id) DO NOTHING`,
        [tenantRef, requestId, principalRef, status, holds.rowCount ?? 0],
      );
      await client.query(
        `UPDATE public.memory_candidates
         SET status = 'pending_deletion', updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND scope_key LIKE '%' || $2 || '%'`,
        [tenantRef, principalRef],
      );
      return status;
    });
  }
}

export { migrate } from './migrate.js';
export type { MigrationOptions } from './migrate.js';
export { fromJson, inTenantTransaction, toJson } from './database.js';
export type {
  PgClient,
  PgPool,
  PgQueryable,
  PgQueryResult,
  TenantTransactionOptions,
} from './database.js';
