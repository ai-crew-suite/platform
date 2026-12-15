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
import { fromJson, inTenantTransaction, toJson } from './database.js';
import type { PgPool } from './database.js';

const STAGE_ORDER = [
  'available',
  'selected',
  'retrieved',
  'included',
  'cited',
] as const;

/** Monotonic provenance stage persisted for a grounded run source. */
export type RunSourceStage = (typeof STAGE_ORDER)[number];

/** Durable source lineage used by the run sources control-plane projection. */
export interface RunSourceProvenanceRecord {
  readonly tenantId: string;
  readonly runId: string;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly sourceKind:
    | 'catalog'
    | 'techdocs'
    | 'kubernetes'
    | 'artifact'
    | 'attachment'
    | 'external';
  readonly stage: RunSourceStage;
  readonly excluded: boolean;
  readonly exclusionReason?: string;
  readonly revoked: boolean;
  readonly authorizationFilterMarker: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly stageRevision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Input accepted when a server-authorized source first becomes available. */
export interface AvailableRunSource {
  readonly tenantId: string;
  readonly runId: string;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly sourceKind: RunSourceProvenanceRecord['sourceKind'];
  readonly authorizationFilterMarker: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** PostgreSQL store for tenant/run-fenced, monotonic source provenance. */
export class PostgresRunSourceProvenanceStore {
  public constructor(private readonly pool: PgPool) {}

  /** Records one available source idempotently and rejects identity conflicts. */
  public async recordAvailable(
    input: AvailableRunSource,
  ): Promise<RunSourceProvenanceRecord> {
    this.assertIdentity(input);
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      await client.query(
        `INSERT INTO public.run_source_provenance (
           tenant_id, run_id, source_id, source_revision, source_kind,
           authorization_filter_marker, metadata_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (tenant_id, run_id, source_id, source_revision) DO NOTHING`,
        [
          input.tenantId,
          input.runId,
          input.sourceId,
          input.sourceRevision,
          input.sourceKind,
          input.authorizationFilterMarker,
          toJson(input.metadata ?? {}),
        ],
      );
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.run_source_provenance
         WHERE tenant_id = $1 AND run_id = $2
           AND source_id = $3 AND source_revision = $4`,
        [input.tenantId, input.runId, input.sourceId, input.sourceRevision],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error('Available source did not produce a tenant-visible record');
      }
      if (
        row['source_kind'] !== input.sourceKind ||
        row['authorization_filter_marker'] !== input.authorizationFilterMarker
      ) {
        throw new Error('Source identity is already bound to different authorization data');
      }
      return this.map(row);
    });
  }

  /** Advances a source by one or more stages without allowing reversal. */
  public async transition(
    input: {
      readonly tenantId: string;
      readonly runId: string;
      readonly sourceId: string;
      readonly sourceRevision: string;
      readonly expectedStageRevision: number;
      readonly stage: RunSourceStage;
    },
  ): Promise<'advanced' | 'conflict' | 'not_found'> {
    const target = STAGE_ORDER.indexOf(input.stage);
    if (
      target < 0 ||
      !Number.isSafeInteger(input.expectedStageRevision) ||
      input.expectedStageRevision < 0
    ) {
      throw new RangeError('Invalid source transition expectation');
    }
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const existing = await client.query<Record<string, unknown>>(
        `SELECT stage FROM public.run_source_provenance
         WHERE tenant_id = $1 AND run_id = $2
           AND source_id = $3 AND source_revision = $4`,
        [input.tenantId, input.runId, input.sourceId, input.sourceRevision],
      );
      const current = STAGE_ORDER.indexOf(
        String(existing.rows[0]?.['stage']) as RunSourceStage,
      );
      if (current < 0) return 'not_found';
      if (target < current) return 'conflict';
      if (target === current) return 'conflict';
      const result = await client.query(
        `UPDATE public.run_source_provenance
         SET stage = $6, stage_revision = stage_revision + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND run_id = $2
           AND source_id = $3 AND source_revision = $4
           AND stage_revision = $5 AND excluded = FALSE AND revoked = FALSE
           AND stage = $7`,
        [
          input.tenantId,
          input.runId,
          input.sourceId,
          input.sourceRevision,
          input.expectedStageRevision,
          input.stage,
          STAGE_ORDER[current],
        ],
      );
      return result.rowCount === 1 ? 'advanced' : 'conflict';
    });
  }

  /** Marks a source excluded without granting read or execution authority. */
  public async exclude(
    tenantId: string,
    runId: string,
    sourceId: string,
    sourceRevision: string,
    reason: string,
  ): Promise<boolean> {
    if (reason.trim().length === 0) {
      throw new TypeError('Exclusion reason is required');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query(
        `UPDATE public.run_source_provenance
         SET excluded = TRUE, exclusion_reason = $5, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND run_id = $2
           AND source_id = $3 AND source_revision = $4`,
        [tenantId, runId, sourceId, sourceRevision, reason],
      );
      return result.rowCount === 1;
    });
  }

  /** Revokes future inclusion while preserving durable prior lineage. */
  public async revoke(
    tenantId: string,
    runId: string,
    sourceId: string,
    sourceRevision: string,
  ): Promise<boolean> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query(
        `UPDATE public.run_source_provenance
         SET revoked = TRUE, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND run_id = $2
           AND source_id = $3 AND source_revision = $4`,
        [tenantId, runId, sourceId, sourceRevision],
      );
      return result.rowCount === 1;
    });
  }

  /** Lists provenance only from the exact tenant and run. */
  public async list(
    tenantId: string,
    runId: string,
    limit = 100,
  ): Promise<readonly RunSourceProvenanceRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new RangeError('Source provenance limit must be between 1 and 500');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.run_source_provenance
         WHERE tenant_id = $1 AND run_id = $2
         ORDER BY created_at_utc ASC, source_id ASC
         LIMIT $3`,
        [tenantId, runId, limit],
      );
      return result.rows.map(row => this.map(row));
    });
  }

  private assertIdentity(input: AvailableRunSource): void {
    if (
      input.tenantId.trim().length === 0 ||
      input.runId.trim().length === 0 ||
      input.sourceId.trim().length === 0 ||
      input.sourceRevision.trim().length === 0 ||
      input.authorizationFilterMarker.trim().length === 0
    ) {
      throw new TypeError('Source provenance identity and authorization marker are required');
    }
  }

  private map(row: Record<string, unknown>): RunSourceProvenanceRecord {
    return {
      tenantId: String(row['tenant_id']),
      runId: String(row['run_id']),
      sourceId: String(row['source_id']),
      sourceRevision: String(row['source_revision']),
      sourceKind: row['source_kind'] as RunSourceProvenanceRecord['sourceKind'],
      stage: row['stage'] as RunSourceStage,
      excluded: row['excluded'] === true,
      ...(row['exclusion_reason'] === null
        ? {}
        : { exclusionReason: String(row['exclusion_reason']) }),
      revoked: row['revoked'] === true,
      authorizationFilterMarker: String(row['authorization_filter_marker']),
      metadata: fromJson<Readonly<Record<string, unknown>>>(row['metadata_json']),
      stageRevision: Number(row['stage_revision']),
      createdAt: new Date(row['created_at_utc'] as Date | string).toISOString(),
      updatedAt: new Date(row['updated_at_utc'] as Date | string).toISOString(),
    };
  }
}
