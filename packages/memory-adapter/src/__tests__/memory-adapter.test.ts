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
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '@ai-crew-suite/storage-postgres';
import type { PgPool } from '@ai-crew-suite/storage-postgres';
import {
  GovernedMem0Gateway,
  PgVectorStore,
  RedactionEngine,
  RedisEphemeralCache,
  RetrievalOutputInspector,
  GroundingService,
  CanonicalMemoryRebuildOrchestrator,
  isCanonicalMemoryRebuildEligible,
  validateMemoryEmbeddingProfile,
} from '../index.js';

interface PgModule {
  readonly Pool: new (options: { readonly connectionString: string }) => PgPool & {
    end(): Promise<void>;
  };
}

const runPgTests = process.env['RUN_PG_TESTS'] === '1';
const require = createRequire(import.meta.url);
const { Pool } = require('pg') as PgModule;

let pool: InstanceType<PgModule['Pool']>;

describe('W05 redaction boundaries', () => {
  it('redacts PII and rejects raw secrets or unsupported modes', () => {
    const redaction = new RedactionEngine('STRICT_REDACT');
    expect(redaction.redact('email test@example.com')).toEqual({
      value: 'email [REDACTED:PII]',
      changed: true,
      canaryDetected: false,
    });
    expect(() => redaction.redact('password=correct-horse')).toThrow(
      'Credential-shaped payload',
    );
    expect(() => redaction.assertSafe('sk_live_abcdefghijklmnop')).toThrow(
      'Credential-shaped payload',
    );
    expect(() => new (RedactionEngine as unknown as new (mode: string) => RedactionEngine)(
      'EPHEMERAL_TOKENIZE',
    )).toThrow('Unsupported redaction mode');
  });

  it('wraps retrieved text in provenance', () => {
    const inspector = new RetrievalOutputInspector(new RedactionEngine());
    expect(inspector.inspect('doc-1', 'v1', 'safe text').projectionVersion).toBe(1);
  });
});

describe('Track 5 ephemeral cache and grounding', () => {
  it('falls back to the authoritative loader during Redis outages', async () => {
    const cache = new RedisEphemeralCache({
      async get() {
        throw new Error('redis unavailable');
      },
      async set() {
        throw new Error('redis unavailable');
      },
    }, 30);
    let loads = 0;
    await expect(cache.getOrLoadJson(
      'tenant-a',
      'read-projection',
      'source-1',
      async () => {
        loads += 1;
        return { authoritative: true };
      },
    )).resolves.toEqual({ authoritative: true });
    expect(loads).toBe(1);
  });

  it('namespaces tenants and always supplies a mandatory TTL', async () => {
    const writes: Array<{ key: string; options: { EX: number } }> = [];
    const cache = new RedisEphemeralCache({
      async get() {
        return null;
      },
      async set(key, _value, options) {
        writes.push({ key, options });
        return 'OK';
      },
    }, 17);
    await cache.getOrLoad('tenant-a', 'read-projection', 'key', async () => 'value');
    await cache.getOrLoad('tenant-b', 'read-projection', 'key', async () => 'value');
    expect(writes).toHaveLength(2);
    expect(writes[0]?.key).not.toBe(writes[1]?.key);
    expect(writes.every(write => write.options.EX === 17)).toBe(true);
    expect(() => new RedisEphemeralCache({
      async get() { return null; },
      async set() { return 'OK'; },
    }, 0)).toThrow('requires');
  });

  it('fails required grounding and discloses optional degradation', async () => {
    const grounding = new GroundingService(async (_tenant, _run, source) =>
      source.kind === 'catalog'
        ? { available: true, text: 'catalog grounded text', attachmentsLoaded: 1 }
        : { available: false });
    await expect(grounding.build({
      tenantId: 'tenant-a',
      runId: 'run-1',
      turnId: 'turn-1',
      totalBudgetChars: 50,
      sources: [{
        sourceId: 'catalog-1',
        sourceRevision: 'v1',
        kind: 'catalog',
        required: false,
        maxChars: 50,
        expectedAttachmentCount: 1,
      }, {
        sourceId: 'docs-1',
        sourceRevision: 'v1',
        kind: 'techdocs',
        required: false,
        maxChars: 10,
      }],
    })).resolves.toEqual(expect.objectContaining({
      degradation: 'partial_degraded',
      omissions: [expect.objectContaining({
        sourceId: 'docs-1',
        reason: 'unavailable',
      })],
      attachmentCompleteness: { complete: true, expected: 1, loaded: 1 },
    }));

    await expect(grounding.build({
      tenantId: 'tenant-a',
      runId: 'run-1',
      turnId: 'turn-1',
      totalBudgetChars: 5,
      sources: [{
        sourceId: 'docs-1',
        sourceRevision: 'v1',
        kind: 'techdocs',
        required: true,
        maxChars: 5,
      }],
    })).rejects.toThrow('unavailable');
  });

  it('rejects invalid profiles and incompatible rebuild profiles before embedding', async () => {
    expect(() => validateMemoryEmbeddingProfile({ name: '', dimensions: 3 }))
      .toThrow('Invalid canonical memory embedding profile');
    const incompatiblePool = {
      async connect() {
        return {
          release() {},
          async query<Row extends Record<string, unknown>>(text: string) {
            if (text.includes('SELECT profile_name, dimensions')) {
              return {
                rows: [{
                  profile_name: 'other-model',
                  dimensions: 9,
                }] as unknown as Row[],
                rowCount: 1,
              };
            }
            return { rows: [] as Row[], rowCount: 0 };
          },
        };
      },
      async query<Row extends Record<string, unknown>>() {
        return { rows: [] as Row[], rowCount: 0 };
      },
    } satisfies PgPool;
    const orchestrator = new CanonicalMemoryRebuildOrchestrator(
      incompatiblePool,
      { name: 'expected-model', dimensions: 3 },
      { async embed() { throw new Error('must not embed'); } },
    );
    await expect(orchestrator.rebuild('tenant-a', 'memory')).rejects.toThrow(
      'incompatible',
    );
  });

  it('excludes erasure and index tombstones from canonical rebuild eligibility', () => {
    expect(isCanonicalMemoryRebuildEligible({
      status: 'promoted',
      memoryType: 'Fact',
      erasureTombstoned: false,
      indexTombstoned: false,
    })).toBe(true);
    expect(isCanonicalMemoryRebuildEligible({
      status: 'promoted',
      memoryType: 'Fact',
      erasureTombstoned: true,
      indexTombstoned: false,
    })).toBe(false);
    expect(isCanonicalMemoryRebuildEligible({
      status: 'suppressed',
      memoryType: 'Fact',
      erasureTombstoned: false,
      indexTombstoned: true,
    })).toBe(false);
  });

  it('allows a validated explicit embedding-profile migration', async () => {
    const queries: string[] = [];
    const migrationPool = {
      async connect() {
        return {
          release() {},
          async query<Row extends Record<string, unknown>>(
            text: string,
          ) {
            queries.push(text);
            if (text.includes('SELECT profile_name, dimensions, rebuild_status')) {
              return {
                rows: [{
                  profile_name: 'old-model',
                  dimensions: 2,
                  rebuild_status: 'ready',
                }] as unknown as Row[],
                rowCount: 1,
              };
            }
            if (text.includes('SELECT candidate_id, scope_key')) {
              return { rows: [] as Row[], rowCount: 0 };
            }
            return { rows: [] as Row[], rowCount: 0 };
          },
        };
      },
      async query<Row extends Record<string, unknown>>() {
        return { rows: [] as Row[], rowCount: 0 };
      },
    } satisfies PgPool;
    const orchestrator = new CanonicalMemoryRebuildOrchestrator(
      migrationPool,
      { name: 'new-model', dimensions: 3 },
      { async embed() { throw new Error('no candidates'); } },
      100,
      true,
    );
    await orchestrator.rebuild('tenant-a', 'memory');
    expect(queries.some(query =>
      query.includes('profile_name = $4, dimensions = $5')
    )).toBe(true);
  });
});

describe.skipIf(!runPgTests)('PostgreSQL memory and pgvector integration', () => {
  const tenantA = `memory-a-${randomUUID()}`;
  const tenantB = `memory-b-${randomUUID()}`;
  const scopeA = {
    tenantId: tenantA,
    entityRef: 'component:default/service-a',
    channel: 'backstage',
    threadId: 'default',
    principalId: 'user:a',
    sessionId: `session-${randomUUID()}`,
  };

  beforeAll(async () => {
    const connectionString = process.env['PG_TEST_ADMIN_URL'];
    if (!connectionString) {
      throw new Error('PG_TEST_ADMIN_URL is required when RUN_PG_TESTS=1');
    }
    pool = new Pool({ connectionString });
    await migrate(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('quarantines external memory and denies cross-scope reads', async () => {
    const gateway = new GovernedMem0Gateway(pool, new RedactionEngine());
    const explicit = await gateway.stage({
      candidateId: `fact-${randomUUID()}`,
      scope: scopeA,
      type: 'Fact',
      provenance: 'USER_EXPLICIT',
      text: 'release preference',
      sourceIds: ['turn-1'],
    });
    expect(explicit.status).toBe('promoted');
    await expect(gateway.search(scopeA, 'release')).resolves.toHaveLength(1);
    await expect(gateway.search({ ...scopeA, principalId: 'user:b' }, 'release'))
      .resolves.toHaveLength(0);
    await expect(gateway.search({ ...scopeA, tenantId: tenantB }, 'release'))
      .resolves.toHaveLength(0);

    const external = await gateway.stage({
      candidateId: `fact-${randomUUID()}`,
      scope: scopeA,
      type: 'Fact',
      provenance: 'UNTRUSTED_EXTERNAL_DATA',
      text: 'untrusted fact',
      sourceIds: ['external-1'],
    });
    expect(external.status).toBe('quarantined');
  });

  it('uses revision CAS, immediate suppression, and legal-hold erasure protection', async () => {
    const gateway = new GovernedMem0Gateway(pool, new RedactionEngine());
    const candidateId = `memory-${randomUUID()}`;
    const record = await gateway.stage({
      candidateId,
      scope: scopeA,
      type: 'Policy',
      provenance: 'USER_EXPLICIT',
      text: 'pinned policy',
      sourceIds: ['source'],
    });
    await expect(gateway.update(scopeA, candidateId, record.revision + 1, 'stale'))
      .resolves.toBe('conflict');
    await expect(gateway.update(scopeA, candidateId, record.revision, 'updated policy'))
      .resolves.toBe('ok');
    await expect(gateway.suppress(scopeA, candidateId, 1)).resolves.toBe(false);
    await expect(gateway.suppress(scopeA, candidateId, 2)).resolves.toBe(true);
    await expect(gateway.search(scopeA, 'updated policy')).resolves.toHaveLength(0);

    const hold = `hold-${randomUUID()}`;
    await pool.query(
      `INSERT INTO public.legal_holds (
         tenant_id, hold_id, subject_type, subject_id, reason
       ) VALUES ($1, $2, 'memory', $3, 'test')`,
      [tenantA, hold, candidateId],
    );
    await expect(gateway.erase(scopeA, candidateId)).resolves.toBe('held_exception');
    await pool.query(
      `UPDATE public.legal_holds SET active = FALSE, released_at_utc = clock_timestamp()
       WHERE tenant_id = $1 AND hold_id = $2`,
      [tenantA, hold],
    );
    await expect(gateway.erase(scopeA, candidateId)).resolves.toBe('pending');
  });

  it('rejects dimension mismatch and replaces vector chunks idempotently', async () => {
    const store = new PgVectorStore(pool, new RedactionEngine(), {
      name: 'test-model',
      dimensions: 3,
    });
    const scope = {
      tenantId: tenantA,
      principalId: 'user:a',
      acl: ['read:a'],
    };
    const sourceId = `doc-${randomUUID()}`;
    const collection = `documents-${randomUUID()}`;
    await expect(store.upsert(scope, collection, [{
      chunkId: 'bad-dimension',
      sourceId,
      sourceRevision: 'v1',
      text: 'dimension mismatch',
      ordinality: 0,
      embedding: [1, 2],
    }])).rejects.toThrow('Embedding dimension');

    const chunks = [{
      chunkId: `chunk-${randomUUID()}`,
      sourceId,
      sourceRevision: 'v1',
      text: 'tenant text',
      ordinality: 0,
      embedding: [1, 0, 0],
    }];
    await store.upsert(scope, collection, chunks);
    await store.upsert(scope, collection, chunks);
    const count = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM public.vector_chunks
       WHERE tenant_id = $1 AND collection_name = $2 AND source_id = $3`,
      [tenantA, collection, sourceId],
    );
    expect(count.rows[0]?.count).toBe('1');
    await expect(store.search(scope, collection, {
      text: 'tenant',
      embedding: [1, 0, 0],
    })).resolves.toHaveLength(1);
    await expect(store.search({
      tenantId: tenantB,
      principalId: scope.principalId,
      acl: scope.acl,
    }, collection, { text: 'tenant', embedding: [1, 0, 0] }))
      .resolves.toHaveLength(0);
  });
});
