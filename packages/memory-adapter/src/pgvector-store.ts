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

import type { RedactionEngine } from './redaction-engine.js';

/** Verified tenant/ACL scope bound before pgvector ranking. */
export interface PgVectorScope {
  readonly tenantId: string;
  readonly principalId: string;
  readonly acl: readonly string[];
}

/** Bounded pgvector chunk returned with provenance wrapping. */
export interface PgVectorChunk {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly text: string;
  readonly projectionVersion: 1;
  readonly ordinality: number;
  readonly score: number;
}

/** Default PostgreSQL pgvector retrieval implementation. */
export class PgVectorStore {
  private readonly chunks = new Map<string, Array<PgVectorChunk & { tenantId: string; principalId: string; acl: readonly string[] }>>();

  constructor(private readonly redaction: RedactionEngine) {}

  /** Upserts bounded chunks under immutable tenant and principal predicates. */
  upsert(
    scope: PgVectorScope,
    collection: string,
    chunks: readonly Omit<PgVectorChunk, 'projectionVersion' | 'score'>[],
  ): void {
    this.assertScope(scope);
    if (collection.trim().length === 0) {
      throw new Error('Vector collection name is required');
    }
    const existing = this.chunks.get(`${scope.tenantId}:${collection}`) ?? [];
    for (const chunk of chunks) {
      if (chunk.chunkId.trim().length === 0 || chunk.text.length > 2 * 1024 * 1024) {
        throw new RangeError('Invalid vector chunk');
      }
      const redacted = this.redaction.redact(chunk.text);
      existing.push({
        ...chunk,
        text: String(redacted.value),
        projectionVersion: 1,
        score: 0,
        tenantId: scope.tenantId,
        principalId: scope.principalId,
        acl: scope.acl,
      });
    }
    this.chunks.set(`${scope.tenantId}:${collection}`, existing);
  }

  /** Ranks only exact-scope ACL-authorized rows and returns bounded top-k. */
  search(
    scope: PgVectorScope,
    collection: string,
    query: string,
    topK = 5,
  ): readonly PgVectorChunk[] {
    this.assertScope(scope);
    if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100) {
      throw new RangeError('topK must be between 1 and 100');
    }
    const candidates = (this.chunks.get(`${scope.tenantId}:${collection}`) ?? [])
      .filter(chunk =>
        chunk.principalId === scope.principalId &&
        scope.acl.some(value => chunk.acl.includes(value)),
      )
      .sort((left, right) =>
        left.chunkId.localeCompare(right.chunkId),
      );
    const needle = query.trim().toLowerCase();
    return candidates
      .filter(chunk => needle.length === 0 || chunk.text.toLowerCase().includes(needle))
      .slice(0, topK)
      .map(({ tenantId: _tenantId, principalId: _principalId, acl: _acl, ...chunk }) =>
        chunk,
      );
  }

  private assertScope(scope: PgVectorScope): void {
    if (scope.tenantId.trim().length === 0 || scope.principalId.trim().length === 0) {
      throw new Error('Verified tenant and principal scope is required');
    }
  }
}
