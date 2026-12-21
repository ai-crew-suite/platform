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
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  BudgetLimits,
  ReservationRequest,
  RunEventEnvelope,
} from '@ai-crew-suite/workflow-core';
import {
  createAuditLogEntry,
  encodeSessionKey,
} from '@ai-crew-suite/workflow-core';
import {
  PostgresFinOpsLedgerStore,
  PostgresArtifactSink,
  PostgresAuditLogSink,
  PostgresRevisionCatalogStore,
  PostgresRunStore,
  PostgresSessionStore,
  PersistenceBootRegistry,
  createDefaultUpcasterRegistry,
  migrate,
} from '../../index.js';
import type {
  ArtifactEncryptionKeyProvider,
  PgPool,
} from '../../index.js';

interface PgModule {
  readonly Pool: new (options: { readonly connectionString: string }) => PgPool & {
    end(): Promise<void>;
  };
}

const runPgTests = process.env['RUN_PG_TESTS'] === '1';
const require = createRequire(import.meta.url);

const pgModule: unknown = require('pg');

if (
  typeof pgModule !== 'object' ||
  pgModule === null ||
  typeof Reflect.get(pgModule, 'Pool') !== 'function'
) {
  throw new Error('pg module Pool constructor is unavailable');
}
const Pool = Reflect.get(pgModule, 'Pool');

let ownerPool: InstanceType<PgModule['Pool']>;
let appPool: InstanceType<PgModule['Pool']>;
let brokerPool: InstanceType<PgModule['Pool']>;

const testEncryptionKey: ArtifactEncryptionKeyProvider = {
  async activeKey() {
    return { version: 'v1', key: new Uint8Array(32).fill(7) };
  },
  async keyByVersion(_tenantRef, version) {
    return version === 'v1'
      ? { version: 'v1', key: new Uint8Array(32).fill(7) }
      : undefined;
  },
};

function requiredConnectionString(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required when RUN_PG_TESTS=1`);
  }
  return value;
}

async function withAppTenant<T>(
  tenantRef: string,
  work: (client: Awaited<ReturnType<PgPool['connect']>>) => Promise<T>,
): Promise<T> {
  const client = await appPool.connect();
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantRef]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function seedRun(
  tenantId: string,
  runId: string,
  status: string,
  temporalRunId: string,
  lastEventSeq: number,
): Promise<void> {
  await ownerPool.query(
    `INSERT INTO public.runs (
       tenant_id, run_id, logical_run_id, initiator_id, idempotency_key,
       request_payload_digest, run_identity, approval_state, policy_snapshot,
       pinned_manifest_ref, status, temporal_workflow_id, temporal_run_id,
       last_event_seq, terminal_outcome
     ) VALUES ($1, $2, $2, 'principal', $3, 'digest', '{}'::jsonb, '{}'::jsonb,
       '{}'::jsonb, 'manifest', $4, 'workflow', $5, $6, $7)`,
    [
      tenantId,
      runId,
      `idempotency-${runId}`,
      status,
      temporalRunId,
      lastEventSeq,
      ['completed', 'failed', 'cancelled', 'timed_out'].includes(status)
        ? status
        : null,
    ],
  );
}

describe.skipIf(!runPgTests)('PostgreSQL tenant/RLS integration', () => {
  const tenantA = `l06-a-${randomUUID()}`;
  const tenantB = `l06-b-${randomUUID()}`;
  const terminalRun = `terminal-${randomUUID()}`;
  const currentRun = `current-${randomUUID()}`;
  const staleRun = `stale-${randomUUID()}`;
  const lateRun = `late-${randomUUID()}`;

  beforeAll(async () => {
    ownerPool = new Pool({
      connectionString: requiredConnectionString('PG_TEST_ADMIN_URL'),
    });
    appPool = new Pool({
      connectionString: requiredConnectionString('PG_TEST_APP_URL'),
    });
    brokerPool = new Pool({
      connectionString: requiredConnectionString('PG_TEST_BROKER_URL'),
    });
    await migrate(ownerPool);
    await migrate(ownerPool);
    const brokerMigrations = fileURLToPath(
      new URL(
        '../../../../../apps/token-broker/migrations/',
        import.meta.url,
      ),
    );
    await migrate(ownerPool, { migrationsDirectory: brokerMigrations });
    await migrate(ownerPool, { migrationsDirectory: brokerMigrations });
    await seedRun(tenantA, terminalRun, 'completed', 'temporal-terminal', 10);
    await seedRun(tenantA, staleRun, 'running', 'temporal-old', 10);
    await seedRun(tenantA, lateRun, 'running', 'temporal-late', 10);
    await seedRun(tenantA, currentRun, 'running', 'temporal-current', 0);

    await ownerPool.query(
      `INSERT INTO public.connections (
           tenant_id, connection_id, principal_kind, principal_id, provider_instance_id,
           provider_account_id, status, granted_permissions, generation
       ) VALUES ($1, $2, 'user', 'principal', 'provider-instance', 'provider-account',
         'connected', '[]'::jsonb, 0)
       ON CONFLICT (tenant_id, connection_id) DO NOTHING`,
      [tenantA, `connection-${randomUUID()}`],
    );
  });

  afterAll(async () => {
    await Promise.all([ownerPool?.end(), appPool?.end(), brokerPool?.end()]);
  });

  it('uses non-owner roles without BYPASSRLS and denies an omitted tenant', async () => {
    const role = await appPool.query<{
      rolbypassrls: boolean;
      rolsuper: boolean;
      owns_runs: boolean;
    }>(
      `SELECT r.rolbypassrls, r.rolsuper, c.relowner = r.oid AS owns_runs
       FROM pg_roles AS r
       JOIN pg_class AS c ON c.oid = 'public.runs'::regclass
       WHERE r.rolname = current_user`,
    );
    expect(role.rows[0]?.rolbypassrls).toBe(false);
    expect(role.rows[0]?.rolsuper).toBe(false);
    expect(role.rows[0]?.owns_runs).toBe(false);
    const invisible = await appPool.query(
      'SELECT run_id FROM public.runs WHERE tenant_id = $1',
      [tenantA],
    );
    expect(invisible.rows).toHaveLength(0);
    await expect(appPool.query('INSERT INTO public.runs (run_id) VALUES ($1)', ['missing-tenant']))
      .rejects.toMatchObject({ code: '42501' });
    await expect(ownerPool.query('INSERT INTO public.runs (run_id) VALUES ($1)', ['missing-tenant']))
      .rejects.toMatchObject({ code: '23502' });
  });

  it('lets the broker inspect tenant-scoped runs and write audit entries without bypassing RLS', async () => {
    const privileges = await brokerPool.query<{
      can_read_runs: boolean;
      can_read_consents: boolean;
      can_write_audit: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT has_table_privilege(current_user, 'public.runs', 'SELECT') AS can_read_runs,
              has_table_privilege(current_user, 'public.oauth_consents', 'SELECT') AS can_read_consents,
              has_table_privilege(current_user, 'public.audit_log', 'INSERT') AS can_write_audit,
              rolsuper, rolbypassrls
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(privileges.rows[0]).toMatchObject({
      can_read_runs: true,
      can_read_consents: true,
      can_write_audit: true,
      rolsuper: false,
      rolbypassrls: false,
    });
    const invisible = await brokerPool.query(
      'SELECT run_id FROM public.runs WHERE tenant_id = $1',
      [tenantA],
    );
    expect(invisible.rows).toHaveLength(0);
  });

  it('registers revisions idempotently regardless of JSONB key ordering', async () => {
    const store = new PostgresRevisionCatalogStore(appPool);
    const revision = {
      tenantRef: tenantA,
      definitionId: `definition-${randomUUID()}`,
      revision: 'v1',
      handlersDigest: 'handlers',
      manifestDigest: 'digest',
      manifest: { z: 1, a: { y: 2, b: 3 } },
      registeredAt: new Date().toISOString(),
    };
    await store.upsertRevision(revision);
    await store.upsertRevision({
      ...revision,
      manifest: { a: { b: 3, y: 2 }, z: 1 },
    });
    await expect(store.upsertRevision({
      ...revision,
      manifest: { z: 2, a: { y: 2, b: 3 } },
    })).rejects.toThrow('Revision identity is already bound to different manifest data');
  });

  it('rejects cross-tenant writes and tenant-scoped foreign-key mismatches', async () => {
    await expect(
      withAppTenant(tenantB, client =>
        client.query(
          `INSERT INTO public.runs (
             tenant_id, run_id, logical_run_id, initiator_id, idempotency_key,
             request_payload_digest, run_identity, approval_state, policy_snapshot,
             pinned_manifest_ref, status
           ) VALUES ($1, 'cross-write', 'cross-write', 'p', 'k', 'd', '{}'::jsonb,
             '{}'::jsonb, '{}'::jsonb, 'm', 'running')`,
          [tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAppTenant(tenantB, client =>
        client.query(
          `INSERT INTO public.run_admission_idempotency (
             tenant_id, initiator_id, idempotency_key, run_id, request_payload_digest
           ) VALUES ($1, 'principal', 'cross-fk', $2, 'digest')`,
          [tenantB, terminalRun],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const hidden = await withAppTenant(tenantB, client =>
      client.query('SELECT run_id FROM public.runs WHERE tenant_id = $1', [tenantA]),
    );
    expect(hidden.rows).toHaveLength(0);
  });

  it('surfaces terminal, stale-physical, and late-sequence projection conflicts', async () => {
    const store = new PostgresRunStore(appPool);
    const update: {
      readonly tenantRef: string;
      readonly physicalWorkflowId: string;
      readonly status: 'running';
      readonly lastEventSeq: number;
    } = {
      tenantRef: tenantA,
      physicalWorkflowId: 'workflow',
      status: 'running',
      lastEventSeq: 10,
    };
    await expect(
      store.reconcileProjection({
        ...update,
        runId: terminalRun,
        temporalRunId: 'temporal-terminal',
      }),
    ).resolves.toEqual({ outcome: 'already_terminal' });
    await expect(
      store.reconcileProjection({
        ...update,
        runId: staleRun,
        temporalRunId: 'temporal-new',
      }),
    ).resolves.toEqual({ outcome: 'stale_physical_run' });
    await expect(
      store.reconcileProjection({
        ...update,
        runId: lateRun,
        temporalRunId: 'temporal-late',
        lastEventSeq: 9,
      }),
    ).resolves.toEqual({ outcome: 'late_unreconciled_fact' });
  });

  it('denies the application role all access to credential ciphertext', async () => {
    await expect(
      appPool.query('SELECT ciphertext FROM public.credential_payloads'),
    ).rejects.toMatchObject({ code: '42501' });
    const brokerRole = await brokerPool.query<{
      rolbypassrls: boolean;
      rolsuper: boolean;
      owns_payloads: boolean;
    }>(
      `SELECT r.rolbypassrls, r.rolsuper, c.relowner = r.oid AS owns_payloads
       FROM pg_roles AS r
       JOIN pg_class AS c ON c.oid = 'public.credential_payloads'::regclass
       WHERE r.rolname = current_user`,
    );
    expect(brokerRole.rows[0]?.rolbypassrls).toBe(false);
    expect(brokerRole.rows[0]?.rolsuper).toBe(false);
    expect(brokerRole.rows[0]?.owns_payloads).toBe(false);
  });

  it('keeps event cursors contiguous and reservation retries idempotent', async () => {
    const runStore = new PostgresRunStore(appPool);
    const event: RunEventEnvelope = {
      eventVersion: 1,
      tenantRef: tenantA,
      runId: currentRun,
      logicalRunId: currentRun,
      seq: 1,
      eventId: `event-${randomUUID()}`,
      timestampIso: new Date().toISOString(),
      category: 'run',
      type: 'run.started',
      payload: {},
    };
    await runStore.appendEvent(event);
    await expect(
      runStore.appendEvent({ ...event, seq: 2 }),
    ).rejects.toMatchObject({ code: '23505' });
    const nextEvent = await runStore.appendEvent({
      ...event,
      seq: 2,
      eventId: `event-${randomUUID()}`,
    });
    expect(nextEvent.seq).toBe(2);
    await expect(runStore.listEvents(tenantA, currentRun)).resolves.toHaveLength(2);

    const ledger = new PostgresFinOpsLedgerStore(appPool);
    const request: ReservationRequest = {
      tenantRef: tenantA,
      logicalRunId: currentRun,
      reservationId: `reservation-${randomUUID()}`,
      estimatedCost: { amountMicros: '100000000', currency: 'USD' },
      maxTokens: 100,
      steps: 1,
      elapsedWallClockMs: 1000,
      fanOutWidth: 1,
      concurrentCalls: 1,
      attempts: 1,
    };
    const limits: BudgetLimits = {
      maxSpend: { amountMicros: '100000000', currency: 'USD' },
      maxTotalTokens: 100,
      maxSteps: 10,
      maxWallClockMs: 10_000,
      maxFanOutWidth: 10,
      maxConcurrentCalls: 10,
      maxTotalAttempts: 10,
    };
    await expect(
      ledger.reserveMany(limits, [request, { ...request, maxTokens: 99 }]),
    ).rejects.toThrow('Reservation id is duplicated with conflicting request data');
    await ledger.reserveMany(limits, [request, request]);
    await ledger.reserveMany(limits, [request]);
    const entries = await withAppTenant(tenantA, client =>
      client.query(
        `SELECT entry_id FROM public.finops_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2
           AND reservation_id = $3 AND entry_type = 'reservation'`,
        [tenantA, currentRun, request.reservationId],
      ),
    );
    expect(entries.rows).toHaveLength(1);
  });

  it('denies session anti-IDOR access and atomically reports SESSION_BUSY', async () => {
    const sessionStore = new PostgresSessionStore(appPool);
    const key = {
      tenantRef: tenantA,
      entityRef: `component:${randomUUID()}`,
      channel: 'backstage',
      threadId: randomUUID(),
      principalRef: `user:${randomUUID()}`,
      sessionId: randomUUID(),
    };
    const sessionKey = encodeSessionKey(key);
    const firstRun = `session-run-${randomUUID()}`;
    const secondRun = `session-run-${randomUUID()}`;
    await ownerPool.query(
      `INSERT INTO public.sessions (
         tenant_id, session_key, entity_ref, channel, thread_id,
         principal_ref, session_id, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'idle')`,
      [tenantA, sessionKey, key.entityRef, key.channel, key.threadId,
        key.principalRef, key.sessionId],
    );
    await ownerPool.query(
      `INSERT INTO public.runs (
         tenant_id, run_id, logical_run_id, initiator_id, idempotency_key,
         request_payload_digest, run_identity, approval_state, policy_snapshot,
         pinned_manifest_ref, session_key, status
       ) VALUES
         ($1, $2, $2, $4, $3, 'digest', '{}'::jsonb, '{}'::jsonb,
          '{}'::jsonb, 'manifest', $5, 'running'),
         ($1, $6, $6, $4, $7, 'digest', '{}'::jsonb, '{}'::jsonb,
          '{}'::jsonb, 'manifest', $5, 'running')`,
      [
        tenantA,
        firstRun,
        `idempotency-${firstRun}`,
        key.principalRef,
        sessionKey,
        secondRun,
        `idempotency-${secondRun}`,
      ],
    );
    await expect(sessionStore.get({ ...key, principalRef: `user:${randomUUID()}` }))
      .resolves.toBeUndefined();
    await expect(sessionStore.claimRun(key, firstRun))
      .resolves.toEqual({ outcome: 'claimed' });
    await expect(sessionStore.claimRun(key, secondRun)).resolves.toEqual({
      outcome: 'SESSION_BUSY',
      code: 'SESSION_BUSY',
      httpStatus: 409,
      activeRunId: firstRun,
    });
    const rootEntry = {
      tenantRef: tenantA,
      sessionKey,
      entryId: `entry-${randomUUID()}`,
      runId: firstRun,
      branch: 'main',
      node: 'turn',
      sequence: 1,
      schemaVersion: 1,
      entryType: 'user_message',
      payload: { text: 'redacted searchable history' },
      createdAt: new Date().toISOString(),
    };
    await expect(sessionStore.appendTranscriptEntry(key, rootEntry))
      .resolves.toMatchObject({ entryId: rootEntry.entryId });
    await expect(sessionStore.appendTranscriptEntry(key, {
      ...rootEntry,
      entryId: `entry-${randomUUID()}`,
      parentEntryId: rootEntry.entryId,
      branch: 'fork',
      sequence: 1,
      createdAt: new Date().toISOString(),
    })).resolves.toMatchObject({ branch: 'fork' });
    await expect(sessionStore.searchHistory(key, 'searchable')).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('searchable') }),
      ]),
    );
  });

  it('encrypts, publishes, verifies, and blocks legal-held artifact deletion', async () => {
    const runId = currentRun;
    const bytes = new TextEncoder().encode('captured and redacted evidence');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sink = new PostgresArtifactSink(appPool, testEncryptionKey);
    const input = {
      tenantRef: tenantA,
      runId,
      sha256,
      byteLength: bytes.byteLength,
      contentType: 'text/plain',
      bytes,
    };
    await expect(
      new PostgresArtifactSink(appPool, {
        async activeKey() { return undefined; },
        async keyByVersion() { return undefined; },
      }).put(input),
    ).rejects.toThrow('ARTIFACT_ENCRYPTION_KEY_UNAVAILABLE');

    await expect(sink.putSandbox(input)).resolves.toMatchObject({ sha256 });
    await expect(sink.read(tenantA, runId, sha256)).rejects.toThrow(
      'Artifact bytes are unavailable',
    );
    await expect(sink.capture(tenantA, runId, sha256))
      .resolves.toMatchObject({ sha256 });
    await expect(sink.publish(tenantA, runId, sha256)).resolves.toMatchObject({ sha256 });
    await expect(sink.read(tenantA, runId, sha256)).resolves.toEqual(bytes);
    await expect(sink.read(tenantB, runId, sha256))
      .rejects.toThrow('Artifact bytes are unavailable');

    await ownerPool.query(
      `INSERT INTO public.legal_holds (
         tenant_id, hold_id, subject_type, subject_id, reason
       ) VALUES ($1, $2, 'artifact', $3, 'test')`,
      [tenantA, `hold-${randomUUID()}`, sha256],
    );
    const artifactId = await ownerPool.query<{ artifact_id: string }>(
      `SELECT artifact_id FROM public.artifacts
       WHERE tenant_id = $1 AND run_id = $2 AND sha256 = $3`,
      [tenantA, runId, sha256],
    );
    const artifact = artifactId.rows[0];
    if (artifact === undefined) {
      throw new Error('artifact integration seed is missing');
    }
    await ownerPool.query(
      `UPDATE public.legal_holds
       SET subject_id = $3
       WHERE tenant_id = $1 AND subject_id = $2`,
      [tenantA, sha256, artifact.artifact_id],
    );
    await expect(sink.delete(tenantA, runId, sha256))
      .rejects.toThrow('LEGAL_HOLD_BLOCKS_ERASURE');
  });

  it('rejects unattributed audit writes and persists actor attribution', async () => {
    const sink = new PostgresAuditLogSink(appPool);
    const unattributed: unknown = {
      tenantRef: tenantA,
      eventId: `audit-${randomUUID()}`,
      eventType: 'test.unattributed',
      occurredAt: new Date().toISOString(),
      payload: {},
    };
    await expect(Reflect.apply(
      sink.append.bind(sink),
      sink,
      [unattributed],
    )).rejects.toThrow('Audit attribution requires');

    const entry = createAuditLogEntry({
      tenantRef: tenantA,
      eventId: `audit-${randomUUID()}`,
      eventType: 'test.attributed',
      occurredAt: new Date().toISOString(),
      actor: { kind: 'service', servicePrincipalId: 'service:integration-test' },
      payload: { safe: true },
    });
    await sink.append(entry);
    const row = await ownerPool.query(
      `SELECT actor_kind, actor_id FROM public.audit_log
       WHERE tenant_id = $1 AND audit_id = $2`,
      [tenantA, entry.eventId],
    );
    expect(row.rows[0]).toEqual({
      actor_kind: 'service',
      actor_id: 'service:integration-test',
    });
  });

  it('validates boot contracts, connectivity, extensions, and schema', async () => {
    const registry = new PersistenceBootRegistry(
      appPool,
      createDefaultUpcasterRegistry(),
    );
    expect(() => registry.register('CheckpointStore', {})).toThrow(
      'CheckpointStore is an unsupported',
    );
    registry.register('SessionStore', new PostgresSessionStore(appPool));
    registry.register('RunStore', new PostgresRunStore(appPool, testEncryptionKey));
    registry.register('ArtifactSink', new PostgresArtifactSink(appPool, testEncryptionKey));
    registry.register('AuditLogSink', new PostgresAuditLogSink(appPool));
    await expect(registry.boot()).resolves.toBeUndefined();
  });
});
