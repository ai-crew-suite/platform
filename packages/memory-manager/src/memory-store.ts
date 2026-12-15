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
import { randomUUID } from 'node:crypto';
import type { PgClient, PgPool } from '@ai-crew-suite/storage-postgres';
import { inTenantTransaction, toJson } from '@ai-crew-suite/storage-postgres';
import type { RedactionEngine } from '@ai-crew-suite/workflow-core';
import {
  RetrievalOutputInspector,
  type ProvenanceProjection,
} from './context-projection.js';

/** Verified hierarchical scope used for every governed memory operation. */
export interface GovernedMemoryScope {
  readonly tenantId: string;
  readonly entityRef: string;
  readonly channel: string;
  readonly threadId: string;
  readonly principalId: string;
  readonly sessionId: string;
}

export type MemoryType = 'Policy' | 'Preference' | 'Fact' | 'Episodic' | 'Trace';
export type MemoryProvenance =
  | 'USER_EXPLICIT'
  | 'AGENT_SYNTHESIZED_INTERNAL'
  | 'UNTRUSTED_EXTERNAL_DATA';
export type MemoryStatus =
  | 'quarantined'
  | 'provisional'
  | 'promoted'
  | 'suppressed'
  | 'pending_deletion';

/** Pre-persistence candidate carrying verified provenance and source lineage. */
export interface MemoryCandidate {
  readonly candidateId: string;
  readonly scope: GovernedMemoryScope;
  readonly type: MemoryType;
  readonly provenance: MemoryProvenance;
  readonly text: string;
  readonly standingPreferenceIntent?: boolean;
  readonly acl?: readonly string[];
  readonly sourceIds: readonly string[];
}

/** Stable admitted or staged memory record. */
export interface GovernedMemoryRecord {
  readonly memoryId: string;
  readonly scopeKey: string;
  readonly type: MemoryType;
  readonly provenance: MemoryProvenance;
  readonly status: MemoryStatus;
  readonly redactedText: string;
  readonly revision: number;
  readonly policyVersion: string;
}

/** Governed memory record with the lower-trust retrieval envelope attached. */
export interface GovernedMemorySearchHit
  extends GovernedMemoryRecord, ProvenanceProjection {}

/** PostgreSQL-authoritative governed memory manager. */
export class GovernedMemoryStore {
  private readonly outputInspector: RetrievalOutputInspector;

  constructor(
    private readonly pool: PgPool,
    private readonly redaction: RedactionEngine,
    private readonly policyVersion = 'v1',
  ) {
    this.outputInspector = new RetrievalOutputInspector(redaction);
  }

  /** Stages a candidate and auto-admits only eligible explicit principal facts. */
  async stage(candidate: MemoryCandidate): Promise<GovernedMemoryRecord> {
    this.assertScope(candidate.scope);
    if (candidate.type === 'Trace') {
      throw new TypeError('Trace memory is never eligible for prompts or durable memory persistence');
    }
    this.redaction.assertSafe(candidate);
    const redacted = this.redaction.redact(candidate.text);
    const sourceRefs = this.redaction.redact(candidate.sourceIds);
    if (redacted.canaryDetected) {
      throw new TypeError('Redaction canary remains in memory candidate');
    }
    const scopeKey = this.scopeKey(candidate.scope);
    const eligible =
      candidate.provenance === 'USER_EXPLICIT' &&
      candidate.scope.principalId.trim().length > 0 &&
      (candidate.type !== 'Preference' || candidate.standingPreferenceIntent === true);
    const status: MemoryStatus =
      candidate.provenance === 'USER_EXPLICIT' && eligible
        ? 'promoted'
        : candidate.provenance === 'AGENT_SYNTHESIZED_INTERNAL'
          ? 'provisional'
          : 'quarantined';
    return inTenantTransaction(this.pool, candidate.scope.tenantId, async client => {
      const inserted = await client.query<Record<string, unknown>>(
        `INSERT INTO public.memory_candidates (
           tenant_id, candidate_id, scope_key, memory_type, provenance, status,
           text_redacted, revision, policy_version, source_refs, reason_codes
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9::jsonb, $10::jsonb)
         ON CONFLICT (tenant_id, candidate_id) DO NOTHING
         RETURNING *`,
        [
          candidate.scope.tenantId,
          candidate.candidateId,
          scopeKey,
          candidate.type,
          candidate.provenance,
          status,
          String(redacted.value),
          this.policyVersion,
          toJson(sourceRefs.value),
          toJson([]),
        ],
      );
      let row = inserted.rows[0];
      if (row === undefined) {
        const existing = await client.query<Record<string, unknown>>(
          `SELECT * FROM public.memory_candidates
           WHERE tenant_id = $1 AND candidate_id = $2 AND scope_key = $3`,
          [candidate.scope.tenantId, candidate.candidateId, scopeKey],
        );
        row = existing.rows[0];
        if (
          row === undefined ||
          row['text_redacted'] !== String(redacted.value) ||
          row['memory_type'] !== candidate.type ||
          row['provenance'] !== candidate.provenance
        ) {
          throw new Error('Memory id is already bound to different canonical data');
        }
      } else {
        await this.audit(
          client,
          candidate.scope.tenantId,
          `memory.stage.${candidate.candidateId}`,
          'created',
          candidate.candidateId,
          { scopeKey, status, provenance: candidate.provenance },
        );
      }
      return this.mapRecord(row!);
    });
  }

  /** Returns only promoted, exact-scope records; Trace and deletion states are excluded. */
  async search(
    scope: GovernedMemoryScope,
    query: string,
    limit = 50,
  ): Promise<readonly GovernedMemorySearchHit[]> {
    this.assertScope(scope);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('Memory search limit must be between 1 and 100');
    }
    this.redaction.assertSafe(query);
    const safeQuery = this.redaction.redact(query).value;
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT *
         FROM public.memory_candidates
         WHERE tenant_id = $1 AND scope_key = $2
           AND status = 'promoted' AND memory_type <> 'Trace'
           AND ($3 = '' OR text_redacted ILIKE '%' || $3 || '%')
         ORDER BY updated_at_utc DESC, candidate_id ASC
         LIMIT $4`,
        [scope.tenantId, this.scopeKey(scope), String(safeQuery).trim(), limit],
      );
      return result.rows
        .filter(row =>
          row['status'] === 'promoted' && row['memory_type'] !== 'Trace')
        .map(row => {
          const memory = this.mapRecord(row);
          const projection = this.outputInspector.inspect(
            memory.memoryId,
            String(memory.revision),
            memory.redactedText,
            'exact',
          );
          return {
            ...memory,
            ...projection,
            redactedText: projection.text,
          };
        });
    });
  }

  /** Gets one exact-scope memory while suppressing pending-deletion state. */
  async get(
    scope: GovernedMemoryScope,
    memoryId: string,
  ): Promise<GovernedMemoryRecord | undefined> {
    this.assertScope(scope);
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.memory_candidates
         WHERE tenant_id = $1 AND scope_key = $2 AND candidate_id = $3
           AND status <> 'pending_deletion'`,
        [scope.tenantId, this.scopeKey(scope), memoryId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : this.mapRecord(row);
    });
  }

  /** Replaces stable memory content only when the optimistic revision is current. */
  async update(
    scope: GovernedMemoryScope,
    memoryId: string,
    expectedRevision: number,
    text: string,
  ): Promise<'ok' | 'conflict'> {
    this.assertScope(scope);
    this.redaction.assertSafe(text);
    const redacted = this.redaction.redact(text);
    if (redacted.canaryDetected) {
      throw new TypeError('Redaction canary remains in memory update');
    }
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const updated = await client.query(
        `UPDATE public.memory_candidates
         SET text_redacted = $4, revision = revision + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND scope_key = $2 AND candidate_id = $3
           AND revision = $5 AND status <> 'pending_deletion'
         RETURNING revision`,
        [
          scope.tenantId,
          this.scopeKey(scope),
          memoryId,
          String(redacted.value),
          expectedRevision,
        ],
      );
      if (updated.rowCount !== 1) return 'conflict';
      await this.audit(
        client,
        scope.tenantId,
        randomUUID(),
        'updated',
        memoryId,
        { expectedRevision, newRevision: expectedRevision + 1 },
      );
      return 'ok';
    });
  }

  /** Applies immediate authoritative suppression and audit evidence. */
  async suppress(
    scope: GovernedMemoryScope,
    memoryId: string,
    expectedRevision?: number,
  ): Promise<boolean> {
    this.assertScope(scope);
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const result = await client.query(
        `UPDATE public.memory_candidates
         SET status = 'suppressed', revision = revision + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND scope_key = $2 AND candidate_id = $3
           AND status <> 'pending_deletion'
           AND ($4::bigint IS NULL OR revision = $4)
         RETURNING revision`,
        [
          scope.tenantId,
          this.scopeKey(scope),
          memoryId,
          expectedRevision ?? null,
        ],
      );
      if (result.rowCount !== 1) return false;
      await this.audit(client, scope.tenantId, randomUUID(), 'suppressed', memoryId, {});
      return true;
    });
  }

  /** Excludes memory immediately and cascades to derived index rows unless held. */
  async erase(
    scope: GovernedMemoryScope,
    memoryId: string,
  ): Promise<'pending' | 'held_exception' | 'not_found'> {
    this.assertScope(scope);
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const record = await client.query(
        `SELECT candidate_id, revision FROM public.memory_candidates
         WHERE tenant_id = $1 AND scope_key = $2 AND candidate_id = $3
         FOR UPDATE`,
        [scope.tenantId, this.scopeKey(scope), memoryId],
      );
      if (record.rowCount !== 1) return 'not_found';
      const held = await client.query(
        `SELECT 1 FROM public.legal_holds
         WHERE tenant_id = $1 AND active = TRUE
           AND subject_type = 'memory' AND subject_id = $2`,
        [scope.tenantId, memoryId],
      );
      if (held.rowCount === 1) {
        await this.audit(
          client,
          scope.tenantId,
          randomUUID(),
          'erase_held',
          memoryId,
          { legalHold: true },
        );
        return 'held_exception';
      }
      await client.query(
        `INSERT INTO public.memory_erasure_tombstones (
           tenant_id, candidate_id, revision
         ) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, candidate_id) DO UPDATE
           SET revision = EXCLUDED.revision, erased_at_utc = clock_timestamp()`,
        [scope.tenantId, memoryId, Number(record.rows[0]?.['revision'] ?? 0) + 1],
      );
      await client.query(
        `UPDATE public.memory_candidates
         SET status = 'pending_deletion', revision = revision + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND scope_key = $2 AND candidate_id = $3`,
        [scope.tenantId, this.scopeKey(scope), memoryId],
      );
      await client.query(
        `DELETE FROM public.vector_chunks
         WHERE tenant_id = $1 AND source_id = $2`,
        [scope.tenantId, memoryId],
      );
      await client.query(
        `DELETE FROM public.history_search
         WHERE tenant_id = $1 AND search_id = $2`,
        [scope.tenantId, memoryId],
      );
      await client.query(
        `INSERT INTO public.memory_erasure_tombstones (
           tenant_id, candidate_id, revision
         ) VALUES ($1, $2, (
           SELECT revision FROM public.memory_candidates
           WHERE tenant_id = $1 AND candidate_id = $2
         ))
         ON CONFLICT (tenant_id, candidate_id) DO UPDATE
           SET revision = EXCLUDED.revision, erased_at_utc = clock_timestamp()`,
        [scope.tenantId, memoryId],
      );
      await client.query(
        `INSERT INTO public.erasure_requests (
           tenant_id, request_id, principal_ref, status, hold_count
         ) VALUES ($1, $2, $3, 'pending', 0)
         ON CONFLICT (tenant_id, request_id) DO NOTHING`,
        [scope.tenantId, `memory:${memoryId}:${randomUUID()}`, scope.principalId],
      );
      await this.audit(client, scope.tenantId, randomUUID(), 'erase_started', memoryId, {});
      return 'pending';
    });
  }

  private async audit(
    client: PgClient,
    tenantId: string,
    auditId: string,
    operation: string,
    memoryId: string,
    details: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO public.audit_log (
         tenant_id, audit_id, event_type, occurred_at, actor_kind, actor_id, payload_json
       ) VALUES ($1, $2, $3, clock_timestamp(), 'service', 'memory-manager', $4::jsonb)
       ON CONFLICT (tenant_id, audit_id) DO NOTHING`,
      [
        tenantId,
        auditId,
        `memory.${operation}`,
        toJson({ memoryId, operation, ...details }),
      ],
    );
  }

  private assertScope(scope: GovernedMemoryScope): void {
    for (const value of Object.values(scope)) {
      if (value.trim().length === 0) {
        throw new TypeError('Governed memory scope requires verified non-empty fields');
      }
    }
  }

  private scopeKey(scope: GovernedMemoryScope): string {
    const part = (value: string): string => encodeURIComponent(value).replace(/:/g, '%3A');
    return `tenant:${part(scope.tenantId)}:entity:${part(scope.entityRef)}:channel:${part(scope.channel)}:thread:${part(scope.threadId)}:principal:${part(scope.principalId)}:session:${part(scope.sessionId)}`;
  }

  private mapRecord(row: Record<string, unknown>): GovernedMemoryRecord {
    return {
      memoryId: String(row['candidate_id']),
      scopeKey: String(row['scope_key']),
      type: row['memory_type'] as MemoryType,
      provenance: row['provenance'] as MemoryProvenance,
      status: row['status'] as MemoryStatus,
      redactedText: String(row['text_redacted']),
      revision: Number(row['revision']),
      policyVersion: String(row['policy_version']),
    };
  }
}
