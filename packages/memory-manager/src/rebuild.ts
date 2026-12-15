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
import { createHash, randomUUID } from 'node:crypto';
import type { PgPool } from '@ai-crew-suite/storage-postgres';
import { fromJson, inTenantTransaction, toJson } from '@ai-crew-suite/storage-postgres';
import type { EmbeddingProvider } from '@ai-crew-suite/workflow-core';
import type { PgVectorProfile } from './pgvector-store.js';

/** Durable outcome of a PostgreSQL-coordinated vector rebuild. */
export interface MemoryRebuildOutcome {
  readonly rebuildId: string;
  readonly status: 'complete' | 'conflict' | 'failed';
  readonly eligibleItemCount: number;
  readonly rebuiltItemCount: number;
}

/** Eligibility decision shared by orchestration callers before index work is staged. */
export interface CanonicalMemoryRebuildEligibility {
  readonly status: string;
  readonly memoryType: string;
  readonly erasureTombstoned: boolean;
  readonly indexTombstoned: boolean;
}

interface EligibleCanonicalMemory {
  readonly candidateId: string;
  readonly revision: number;
  readonly text: string;
  readonly principalRef: string;
}

/** Pure validation helper for immutable vector embedding profiles. */
export function validateMemoryEmbeddingProfile(profile: PgVectorProfile): void {
  if (
    profile.profileId.trim().length === 0 ||
    profile.modelId.trim().length === 0 ||
    !Number.isSafeInteger(profile.dimensions) ||
    profile.dimensions < 1
  ) {
    throw new TypeError('Invalid canonical memory embedding profile');
  }
}

/** Returns true only for non-erased, non-tombstoned canonical memory records. */
export function isCanonicalMemoryRebuildEligible(
  input: CanonicalMemoryRebuildEligibility,
): boolean {
  return !input.erasureTombstoned &&
    !input.indexTombstoned &&
    input.memoryType !== 'Trace' &&
    !['pending_deletion', 'suppressed', 'quarantined'].includes(input.status);
}

/** PostgreSQL-backed rebuild coordinator; canonical rows remain sole truth. */
export class CanonicalMemoryRebuildOrchestrator {
  public constructor(
    private readonly pool: PgPool,
    private readonly profile: PgVectorProfile,
    private readonly embedding: EmbeddingProvider,
    private readonly maxItems = 10_000,
    private readonly allowProfileMigration = false,
  ) {
    validateMemoryEmbeddingProfile(profile);
    this.embedding.validateProfile(profile);
    if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 100_000) {
      throw new TypeError('Rebuild item bound is invalid');
    }
  }

  /** Rebuilds eligible canonical memories and atomically cuts over the index. */
  public async rebuild(
    tenantId: string,
    collectionName: string,
  ): Promise<MemoryRebuildOutcome> {
    if (tenantId.trim().length === 0 || collectionName.trim().length === 0) {
      throw new TypeError('Tenant and collection are required for rebuild');
    }
    const rebuildId = randomUUID();
    let eligible: readonly EligibleCanonicalMemory[] = [];
    await inTenantTransaction(this.pool, tenantId, async client => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
        [tenantId, collectionName],
      );
      const collection = await client.query<Record<string, unknown>>(
        `SELECT profile_name, dimensions, rebuild_status, active_rebuild_id
         FROM public.vector_collections
         WHERE tenant_id = $1 AND collection_name = $2 FOR UPDATE`,
        [tenantId, collectionName],
      );
      const profile = collection.rows[0];
      if (profile === undefined) {
        throw new TypeError(
          'Vector embedding collection is unavailable',
        );
      }
      if (profile['rebuild_status'] === 'index_rebuilding') {
        const active = await client.query<Record<string, unknown>>(
          `SELECT status
           FROM public.memory_rebuild_runs
           WHERE tenant_id = $1 AND rebuild_id = $2`,
          [tenantId, String(profile['active_rebuild_id'] ?? '')],
        );
        const activeStatus = active.rows[0]?.['status'];
        if (
          activeStatus !== 'failed' &&
          activeStatus !== 'degraded'
        ) {
          throw new TypeError('Vector index rebuild is still active');
        }
      }
      if (
        !this.allowProfileMigration &&
        (
          profile['profile_name'] !== this.profile.profileId ||
          Number(profile['dimensions']) !== this.profile.dimensions
        )
      ) {
        throw new TypeError('Vector embedding profile is incompatible');
      }
      const records = await client.query<Record<string, unknown>>(
        `SELECT candidate_id, scope_key, revision, text_redacted
         FROM public.memory_candidates
         WHERE tenant_id = $1
           AND status NOT IN ('pending_deletion', 'suppressed', 'quarantined')
           AND memory_type <> 'Trace'
           AND NOT EXISTS (
             SELECT 1 FROM public.memory_erasure_tombstones
             WHERE tenant_id = memory_candidates.tenant_id
               AND candidate_id = memory_candidates.candidate_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.vector_chunks
             WHERE tenant_id = memory_candidates.tenant_id
               AND collection_name = $2
               AND source_id = memory_candidates.candidate_id
               AND tombstone = TRUE
           )
         ORDER BY candidate_id ASC
         LIMIT $3`,
        [tenantId, collectionName, this.maxItems + 1],
      );
      if (records.rows.length > this.maxItems) {
        throw new RangeError('Canonical memory rebuild exceeds configured item bound');
      }
      eligible = records.rows.map(row => ({
        candidateId: String(row['candidate_id']),
        revision: Number(row['revision']),
        text: String(row['text_redacted']),
        principalRef: this.principalFromScope(String(row['scope_key'])),
      }));
      const snapshotRevision = eligible.reduce(
        (maximum, candidate) => Math.max(maximum, candidate.revision),
        0,
      );
      await client.query(
        `INSERT INTO public.memory_rebuild_runs (
           tenant_id, rebuild_id, collection_name, profile_name, dimensions,
           source_snapshot_revision, expected_item_count
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          tenantId,
          rebuildId,
          collectionName,
          this.profile.profileId,
          this.profile.dimensions,
          snapshotRevision,
          eligible.length,
        ],
      );
      await client.query(
        `UPDATE public.vector_collections
         SET rebuild_status = 'index_rebuilding', active_rebuild_id = $3,
             profile_name = $4, dimensions = $5
         WHERE tenant_id = $1 AND collection_name = $2`,
        [
          tenantId,
          collectionName,
          rebuildId,
          this.profile.profileId,
          this.profile.dimensions,
        ],
      );
    });

    try {
      const embeddings = await this.embedding.embed(
        eligible.map(candidate => candidate.text),
        { tenantRef: tenantId, operationRef: rebuildId },
      );
      if (embeddings.length !== eligible.length) {
        throw new TypeError('Embedding provider returned an unexpected vector count');
      }
      for (const [index, candidate] of eligible.entries()) {
        const embedding = embeddings[index];
        if (embedding === undefined) {
          throw new TypeError('Injected embedding is required');
        }
        if (
          embedding.length !== this.profile.dimensions ||
          embedding.some(value => !Number.isFinite(value))
        ) {
          throw new TypeError('Injected embedding does not match the validated profile');
        }
        await inTenantTransaction(this.pool, tenantId, async client => {
          await client.query(
            `INSERT INTO public.memory_rebuild_items (
               tenant_id, rebuild_id, candidate_id, principal_ref,
               source_revision, redacted_text, embedding_json
             ) SELECT $1, $2, $3, $4, $5, $6, $7::jsonb
             FROM public.memory_rebuild_runs
             WHERE tenant_id = $1 AND rebuild_id = $2 AND status = 'index_rebuilding'`,
            [
              tenantId,
              rebuildId,
              candidate.candidateId,
              candidate.principalRef,
              candidate.revision,
              candidate.text,
              toJson(embedding),
            ],
          );
          await client.query(
            `UPDATE public.memory_rebuild_runs
             SET completed_item_count = (
               SELECT count(*) FROM public.memory_rebuild_items
               WHERE tenant_id = $1 AND rebuild_id = $2
             )
             WHERE tenant_id = $1 AND rebuild_id = $2 AND status = 'index_rebuilding'`,
            [tenantId, rebuildId],
          );
        });
      }
    } catch (error) {
      await this.markFailed(tenantId, rebuildId, error);
      return {
        rebuildId,
        status: 'failed',
        eligibleItemCount: eligible.length,
        rebuiltItemCount: 0,
      };
    }

    return inTenantTransaction(this.pool, tenantId, async client => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
        [tenantId, collectionName],
      );
      const collection = await client.query<Record<string, unknown>>(
        `SELECT profile_name, dimensions, active_rebuild_id
         FROM public.vector_collections
         WHERE tenant_id = $1 AND collection_name = $2
           AND rebuild_status = 'index_rebuilding'
         FOR UPDATE`,
        [tenantId, collectionName],
      );
      const activeCollection = collection.rows[0];
      const run = await client.query<Record<string, unknown>>(
        `SELECT *
         FROM public.memory_rebuild_runs
         WHERE tenant_id = $1 AND rebuild_id = $2
           AND status = 'index_rebuilding'
         FOR UPDATE`,
        [tenantId, rebuildId],
      );
      const degradation = await client.query<Record<string, unknown>>(
        `SELECT 1
         FROM public.memory_rebuild_items AS item
         LEFT JOIN public.memory_candidates AS memory
           ON memory.tenant_id = item.tenant_id
          AND memory.candidate_id = item.candidate_id
         WHERE item.tenant_id = $1 AND item.rebuild_id = $2
           AND (
             memory.candidate_id IS NULL
             OR memory.revision <> item.source_revision
             OR memory.status IN ('pending_deletion', 'suppressed', 'quarantined')
             OR EXISTS (
               SELECT 1 FROM public.memory_erasure_tombstones AS tombstone
               WHERE tombstone.tenant_id = item.tenant_id
                 AND tombstone.candidate_id = item.candidate_id
             )
           )
         LIMIT 1`,
        [tenantId, rebuildId],
      );
      const eligibleCount = await client.query<{ eligible_count: string }>(
        `SELECT count(*)::text AS eligible_count
         FROM public.memory_candidates
         WHERE tenant_id = $1
           AND status NOT IN ('pending_deletion', 'suppressed', 'quarantined')
           AND memory_type <> 'Trace'
           AND NOT EXISTS (
             SELECT 1 FROM public.memory_erasure_tombstones
             WHERE tenant_id = memory_candidates.tenant_id
               AND candidate_id = memory_candidates.candidate_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.vector_chunks
             WHERE tenant_id = memory_candidates.tenant_id
               AND collection_name = $2
               AND source_id = memory_candidates.candidate_id
               AND tombstone = TRUE
           )`,
        [tenantId, collectionName],
      );
      if (
        run.rows[0] === undefined ||
        activeCollection === undefined ||
        activeCollection['active_rebuild_id'] !== rebuildId ||
        activeCollection['profile_name'] !== this.profile.profileId ||
        Number(activeCollection['dimensions']) !== this.profile.dimensions ||
        Number(run.rows[0]['completed_item_count']) !== Number(
          run.rows[0]['expected_item_count'],
        ) ||
        Number(eligibleCount.rows[0]?.eligible_count ?? -1) !==
          Number(run.rows[0]?.['expected_item_count'] ?? -2) ||
        degradation.rowCount === 1
      ) {
        await client.query(
          `UPDATE public.memory_rebuild_runs
           SET status = 'degraded', failure_reason = 'canonical_or_tombstone_conflict',
               completed_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND rebuild_id = $2`,
          [tenantId, rebuildId],
        );
        return {
          rebuildId,
          status: 'conflict' as const,
          eligibleItemCount: eligible.length,
          rebuiltItemCount: 0,
        };
      }
      const items = await client.query<Record<string, unknown>>(
        `SELECT item.*, memory.scope_key
         FROM public.memory_rebuild_items AS item
         JOIN public.memory_candidates AS memory
           ON memory.tenant_id = item.tenant_id
          AND memory.candidate_id = item.candidate_id
         WHERE item.tenant_id = $1 AND item.rebuild_id = $2
         ORDER BY item.candidate_id`,
        [tenantId, rebuildId],
      );
      await client.query(
        `UPDATE public.vector_chunks
         SET tombstone = TRUE
         WHERE tenant_id = $1 AND collection_name = $2
           AND NOT EXISTS (
             SELECT 1 FROM public.memory_rebuild_items AS item
             WHERE item.tenant_id = vector_chunks.tenant_id
               AND item.rebuild_id = $3
               AND item.candidate_id = vector_chunks.source_id
           )`,
        [tenantId, collectionName, rebuildId],
      );
      for (const item of items.rows) {
        const text = String(item['redacted_text']);
        const embedding = fromJson<readonly number[]>(item['embedding_json']);
        await client.query(
          `INSERT INTO public.vector_chunks (
             tenant_id, collection_name, chunk_id, principal_ref, source_id,
             source_revision, content_sha256, redacted_text, ordinality, acl,
             tombstone, embedding_json, embedding
           ) VALUES (
             $1, $2, $3, $4, $3, $5, $6, $7, 0, '[]'::jsonb, FALSE,
             $8::jsonb, $9::vector
           )
           ON CONFLICT (tenant_id, collection_name, chunk_id) DO UPDATE
             SET principal_ref = EXCLUDED.principal_ref,
                 source_revision = EXCLUDED.source_revision,
                 content_sha256 = EXCLUDED.content_sha256,
                 redacted_text = EXCLUDED.redacted_text,
                 acl = EXCLUDED.acl,
                 tombstone = FALSE,
                 embedding_json = EXCLUDED.embedding_json,
                 embedding = EXCLUDED.embedding`,
          [
            tenantId,
            collectionName,
            String(item['candidate_id']),
            String(item['principal_ref']),
            String(item['source_revision']),
            createHash('sha256').update(text).digest('hex'),
            text,
            toJson(embedding),
            `[${embedding.join(',')}]`,
          ],
        );
      }
      await client.query(
        `UPDATE public.vector_collections
         SET rebuild_status = 'ready', active_rebuild_id = NULL,
             collection_version = collection_version + 1
         WHERE tenant_id = $1 AND collection_name = $2
           AND rebuild_status = 'index_rebuilding' AND active_rebuild_id = $3`,
        [tenantId, collectionName, rebuildId],
      );
      await client.query(
        `UPDATE public.memory_rebuild_runs
         SET status = 'complete', completed_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND rebuild_id = $2`,
        [tenantId, rebuildId],
      );
      return {
        rebuildId,
        status: 'complete' as const,
        eligibleItemCount: eligible.length,
        rebuiltItemCount: items.rows.length,
      };
    });
  }

  private async markFailed(
    tenantId: string,
    rebuildId: string,
    error: unknown,
  ): Promise<void> {
    await inTenantTransaction(this.pool, tenantId, async client => {
      await client.query(
        `UPDATE public.memory_rebuild_runs
         SET status = 'failed', failure_reason = $3,
             completed_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND rebuild_id = $2 AND status = 'index_rebuilding'`,
        [
          tenantId,
          rebuildId,
          error instanceof Error ? error.message.slice(0, 500) : 'unknown rebuild failure',
        ],
      );
    });
  }

  private principalFromScope(scopeKey: string): string {
    const principal = scopeKey.match(/:principal:([^:]+):session:/)?.[1];
    if (principal === undefined) {
      throw new TypeError('Canonical memory scope has no principal');
    }
    return decodeURIComponent(principal);
  }
}
