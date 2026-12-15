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
import type { PgPool } from '@ai-crew-suite/storage-postgres';
import {
  fromJson,
  inTenantTransaction,
  toJson,
} from '@ai-crew-suite/storage-postgres';
import type {
  EmbeddingProfile,
  JsonObject,
  RedactionEngine,
} from '@ai-crew-suite/workflow-core';
import {
  RetrievalOutputInspector,
  type ProvenanceProjection,
} from './context-projection.js';

/** Verified tenant/principal/ACL scope bound before pgvector ranking. */
export interface PgVectorScope {
  readonly tenantId: string;
  readonly principalId: string;
  readonly acl: readonly string[];
}

/** Bounded pgvector chunk returned with immutable provenance wrapping. */
export interface PgVectorChunk extends ProvenanceProjection {
  readonly chunkId: string;
  readonly ordinality: number;
  readonly score: number;
  readonly metadata: JsonObject;
}

/** Canonical vector write carrying a validated model-space embedding. */
export interface PgVectorChunkInput {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly text: string;
  readonly ordinality: number;
  readonly embedding: readonly number[];
  readonly metadata?: JsonObject;
}

/** Immutable pgvector collection embedding profile. */
export interface PgVectorProfile extends EmbeddingProfile {
  readonly maxChunksPerUpsert?: number;
}

/** Vector query bound to the same immutable model space as its collection. */
export interface PgVectorQuery {
  readonly text: string;
  readonly embedding: readonly number[];
}

const RESERVED_METADATA_KEYS = new Set([
  'tenant',
  'tenant_id',
  'tenantid',
  'tenantref',
  'principal',
  'principal_id',
  'principalid',
  'principalref',
  'acl',
]);

/** PostgreSQL pgvector repository with tenant predicates, CAS writes, and profile checks. */
export class PgVectorStore {
  private readonly maxChunksPerUpsert: number;
  private readonly outputInspector: RetrievalOutputInspector;

  constructor(
    private readonly pool: PgPool,
    private readonly redaction: RedactionEngine,
    private readonly profile: PgVectorProfile,
  ) {
    this.maxChunksPerUpsert = profile.maxChunksPerUpsert ?? 1_000;
    this.outputInspector = new RetrievalOutputInspector(redaction);
    if (
      profile.profileId.trim().length === 0 ||
      profile.modelId.trim().length === 0 ||
      !Number.isSafeInteger(profile.dimensions) ||
      profile.dimensions < 1 ||
      !Number.isSafeInteger(this.maxChunksPerUpsert) ||
      this.maxChunksPerUpsert < 1
    ) {
      throw new TypeError('Invalid pgvector embedding profile');
    }
  }

  /** Atomically replaces one source revision's stale chunks and upserts the new revision. */
  async upsert(
    scope: PgVectorScope,
    collection: string,
    chunks: readonly PgVectorChunkInput[],
  ): Promise<void> {
    this.assertScope(scope);
    this.assertCollection(collection);
    if (chunks.length < 1 || chunks.length > this.maxChunksPerUpsert) {
      throw new RangeError('Vector upsert exceeds the configured chunk bound');
    }
    const chunkIds = new Set<string>();
    for (const chunk of chunks) {
      this.assertChunk(chunk);
      if (chunkIds.has(chunk.chunkId)) {
        throw new TypeError(`Duplicate vector chunk id ${chunk.chunkId}`);
      }
      chunkIds.add(chunk.chunkId);
    }
    await inTenantTransaction(this.pool, scope.tenantId, async client => {
      const erased = await client.query(
        `SELECT 1 FROM public.memory_erasure_tombstones
         WHERE tenant_id = $1 AND candidate_id = ANY($2::text[])
         LIMIT 1`,
        [scope.tenantId, [...new Set(chunks.map(chunk => chunk.sourceId))]],
      );
      if (erased.rowCount === 1) {
        throw new TypeError('Memory erasure tombstone blocks vector upsert');
      }
      await this.ensureCollection(client, scope.tenantId, collection);
      const sourceIds = [...new Set(chunks.map(chunk => chunk.sourceId))];
      for (const sourceId of sourceIds) {
        const sourceChunks = chunks.filter(chunk => chunk.sourceId === sourceId);
        const stableIds = sourceChunks.map(chunk => chunk.chunkId);
        await client.query(
          `DELETE FROM public.vector_chunks
           WHERE tenant_id = $1 AND collection_name = $2 AND source_id = $3
             AND NOT (chunk_id = ANY($4::text[]))`,
          [scope.tenantId, collection, sourceId, stableIds],
        );
        for (const chunk of sourceChunks) {
          this.redaction.assertSafe(chunk.text);
          const redacted = this.redaction.redact(chunk.text);
          if (redacted.canaryDetected) {
            throw new TypeError('Redaction canary remains in vector chunk');
          }
          const text = String(redacted.value);
          const metadata = this.redaction.redact(chunk.metadata ?? {}).value;
          await client.query(
            `INSERT INTO public.vector_chunks (
               tenant_id, collection_name, chunk_id, principal_ref, source_id,
               source_revision, content_sha256, redacted_text, metadata_json,
               ordinality, acl, tombstone, embedding_json, embedding
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb,
               FALSE, $12::jsonb, $13::vector
             )
             ON CONFLICT (tenant_id, collection_name, chunk_id) DO UPDATE
               SET principal_ref = EXCLUDED.principal_ref,
                   source_id = EXCLUDED.source_id,
                   source_revision = EXCLUDED.source_revision,
                   content_sha256 = EXCLUDED.content_sha256,
                   redacted_text = EXCLUDED.redacted_text,
                   metadata_json = EXCLUDED.metadata_json,
                   ordinality = EXCLUDED.ordinality,
                   acl = EXCLUDED.acl,
                   tombstone = FALSE,
                   embedding_json = EXCLUDED.embedding_json,
                   embedding = EXCLUDED.embedding`,
            [
              scope.tenantId,
              collection,
              chunk.chunkId,
              scope.principalId,
              chunk.sourceId,
              chunk.sourceRevision,
              createHash('sha256').update(text).digest('hex'),
              text,
              toJson(metadata),
              chunk.ordinality,
              toJson(scope.acl),
              toJson(chunk.embedding),
              this.vectorLiteral(chunk.embedding),
            ],
          );
        }
      }
    });
  }

  /** Ranks authorized chunks by cosine distance with a strict top-k bound. */
  async search(
    scope: PgVectorScope,
    collection: string,
    query: PgVectorQuery,
    topK = 5,
  ): Promise<readonly PgVectorChunk[]> {
    this.assertScope(scope);
    this.assertCollection(collection);
    this.assertEmbedding(query.embedding);
    if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100) {
      throw new RangeError('topK must be between 1 and 100');
    }
    this.redaction.assertSafe(query.text);
    return inTenantTransaction(this.pool, scope.tenantId, async client => {
      const compatible = await this.collectionIsCompatible(
        client,
        scope.tenantId,
        collection,
      );
      if (!compatible) {
        return [];
      }
      const result = await client.query<Record<string, unknown>>(
        `SELECT chunk_id, source_id, source_revision, redacted_text, metadata_json,
                ordinality,
                1 - (embedding <=> $6::vector) AS score
         FROM public.vector_chunks
         WHERE tenant_id = $1 AND collection_name = $2 AND tombstone = FALSE
           AND (
             principal_ref = $3
             OR EXISTS (
               SELECT 1
               FROM jsonb_array_elements_text(acl) AS allowed(value)
               WHERE allowed.value = ANY($4::text[])
             )
           )
           AND embedding IS NOT NULL
         ORDER BY embedding <=> $6::vector ASC, chunk_id ASC
         LIMIT $5`,
        [
          scope.tenantId,
          collection,
          scope.principalId,
          scope.acl,
          topK,
          this.vectorLiteral(query.embedding),
        ],
      );
      return result.rows.map(row => {
        const sourceId = String(row['source_id']);
        const sourceRevision = String(row['source_revision']);
        const metadata = fromJson<JsonObject>(
          row['metadata_json'] ?? {},
        );
        if (
          metadata === null ||
          typeof metadata !== 'object' ||
          Array.isArray(metadata)
        ) {
          throw new TypeError('Vector chunk metadata must be a JSON object');
        }
        return {
          chunkId: String(row['chunk_id']),
          ...this.outputInspector.inspect(
            sourceId,
            sourceRevision,
            String(row['redacted_text']),
            'hybrid',
          ),
          ordinality: Number(row['ordinality']),
          score: Number(row['score']),
          metadata,
        };
      });
    });
  }

  private async ensureCollection(
    client: Awaited<ReturnType<PgPool['connect']>>,
    tenantId: string,
    collection: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO public.vector_collections (
         tenant_id, collection_name, profile_name, dimensions
       ) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, collection_name) DO NOTHING`,
      [tenantId, collection, this.profile.profileId, this.profile.dimensions],
    );
    if (!await this.collectionIsCompatible(client, tenantId, collection)) {
      throw new TypeError('Vector embedding profile or dimension is incompatible');
    }
  }

  private async collectionIsCompatible(
    client: Awaited<ReturnType<PgPool['connect']>>,
    tenantId: string,
    collection: string,
  ): Promise<boolean> {
    const stored = await client.query<Record<string, unknown>>(
      `SELECT profile_name, dimensions
       FROM public.vector_collections
       WHERE tenant_id = $1 AND collection_name = $2
         AND rebuild_status = 'ready'`,
      [tenantId, collection],
    );
    const row = stored.rows[0];
    if (row === undefined) {
      return false;
    }
    return row['profile_name'] === this.profile.profileId &&
      Number(row['dimensions']) === this.profile.dimensions;
  }

  private assertScope(scope: PgVectorScope): void {
    if (
      scope.tenantId.trim().length === 0 ||
      scope.principalId.trim().length === 0 ||
      scope.acl.length === 0 ||
      scope.acl.some(value => value.trim().length === 0)
    ) {
      throw new TypeError('Verified tenant, principal, and ACL scope are required');
    }
  }

  private assertCollection(collection: string): void {
    if (collection.trim().length === 0 || collection.length > 200) {
      throw new TypeError('Vector collection name is required');
    }
  }

  private assertChunk(chunk: PgVectorChunkInput): void {
    this.redaction.assertSafe(chunk);
    if (
      chunk.chunkId.trim().length === 0 ||
      chunk.sourceId.trim().length === 0 ||
      chunk.sourceRevision.trim().length === 0 ||
      !Number.isSafeInteger(chunk.ordinality) ||
      chunk.ordinality < 0 ||
      chunk.text.length > 2 * 1024 * 1024
    ) {
      throw new RangeError('Invalid vector chunk');
    }
    this.assertEmbedding(chunk.embedding);
    this.redaction.assertSafe(chunk.metadata ?? {});
    for (const key of Object.keys(chunk.metadata ?? {})) {
      if (RESERVED_METADATA_KEYS.has(key.toLowerCase())) {
        throw new TypeError(`Reserved vector metadata key ${key} is forbidden`);
      }
    }
  }

  private assertEmbedding(embedding: readonly number[]): void {
    if (
      embedding.length !== this.profile.dimensions ||
      embedding.some(value => !Number.isFinite(value))
    ) {
      throw new TypeError(
        `Embedding dimension must equal ${this.profile.dimensions}`,
      );
    }
  }

  private vectorLiteral(embedding: readonly number[]): string {
    return `[${embedding.map(value => value.toString()).join(',')}]`;
  }
}
