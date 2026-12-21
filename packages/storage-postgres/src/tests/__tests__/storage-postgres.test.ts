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
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  encodeSessionKey,
  RedactionEngine,
} from '@ai-crew-suite/workflow-core';
import {
  ArtifactInspectionService,
  PostgresArtifactSink,
  PostgresRunSourceProvenanceStore,
  PostgresSessionStore,
  SchemaUpcasterRegistry,
} from '../../index.js';
import type { ArtifactEncryptionKeyProvider, PgPool } from '../../index.js';

function typedRows<Row extends Record<string, unknown>>(
  value: unknown,
): Row[] {
  return JSON.parse(JSON.stringify(value));
}

const migrationDirectory = fileURLToPath(new URL('../../../migrations/', import.meta.url));
const brokerMigrationDirectory = fileURLToPath(
  new URL('../../../../../apps/token-broker/migrations/', import.meta.url),
);
const packageFile = fileURLToPath(new URL('../../../package.json', import.meta.url));

function migrationSql(directory: string): string {
  return readdirSync(directory)
    .filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
    .sort()
    .map(file => readFileSync(`${directory}/${file}`, 'utf8'))
    .join('\n');
}

describe('storage-postgres DDL contracts', () => {
  const sql = migrationSql(migrationDirectory);
  const brokerSql = migrationSql(brokerMigrationDirectory);

  it('requires an explicit, non-empty tenant id on every table', () => {
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)\s*\(([\s\S]*?)\n\);/gi)];
    expect(tables.length).toBeGreaterThanOrEqual(13);
    for (const [, tableName, body] of tables) {
      expect(body, `${tableName} tenant column`).toMatch(
        /^\s*tenant_id\s+TEXT\s+NOT NULL\s+CHECK\s*\(\s*btrim\(tenant_id\)\s*<>\s*''/im,
      );
      expect(body, `${tableName} tenant has no default`).not.toMatch(
        /^\s*tenant_id\b[^,\n]*\bDEFAULT\b/im,
      );
      expect(sql, `${tableName} has forced RLS`).toMatch(
        new RegExp(`enable_tenant_rls\\('public\\.${tableName}'::regclass\\)`, 'i'),
      );
    }
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain("current_setting(''app.tenant_id'', true)");
  });

  it('rejects unknown, incomplete, and cyclic upcaster paths at boot', () => {
    expect(() => new SchemaUpcasterRegistry().register('unknown', 1, {}))
      .toThrow('Unknown persisted schema family');
    expect(() => new SchemaUpcasterRegistry().registerEdges('run', 2, []))
      .toThrow('Incomplete schema upcaster chain');
    expect(() => new SchemaUpcasterRegistry().registerEdges('run', 2, [
      { fromVersion: 1, toVersion: 2, upcast: value => value },
      { fromVersion: 2, toVersion: 1, upcast: value => value },
    ])).toThrow();
  });

  it('keeps canonical append-only and monotonic guards in the database', () => {
    expect(sql).toMatch(/CREATE TRIGGER run_events_append_only[\s\S]*?reject_append_only_mutation/);
    expect(sql).toMatch(/CREATE TRIGGER finops_ledger_append_only[\s\S]*?reject_append_only_mutation/);
    expect(sql).toMatch(/CREATE TRIGGER audit_log_append_only[\s\S]*?guard_audit_mutation/);
    expect(sql).toMatch(/CREATE TRIGGER runs_projection_guard[\s\S]*?guard_run_projection/);
    expect(sql).toMatch(
      /CREATE TRIGGER session_compactions_sequence_guard[\s\S]*?guard_session_compaction_sequence/,
    );
    expect(sql).toContain("MESSAGE = 'already_terminal'");
    expect(sql).toContain("MESSAGE = 'stale_physical_run'");
    expect(sql).toContain("MESSAGE = 'late_unreconciled_fact'");
    expect(sql).not.toMatch(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[^;]*checkpoint_store/i);
  });

  it('separates the application and broker package entrypoints and grants', () => {
    const manifest: unknown = JSON.parse(readFileSync(packageFile, 'utf8'));
    expect(typeof manifest).toBe('object');
    expect(manifest).not.toBeNull();
    if (
      typeof manifest !== 'object' ||
      manifest === null ||
      !('exports' in manifest) ||
      typeof manifest.exports !== 'object' ||
      manifest.exports === null
    ) {
      throw new Error('storage manifest exports are invalid');
    }
    expect(Object.hasOwn(manifest.exports, '.')).toBe(true);
    expect(Object.hasOwn(manifest.exports, './broker')).toBe(true);
    expect(Object.hasOwn(manifest.exports, './migrations')).toBe(false);
    expect(sql).not.toMatch(/GRANT .*TO token_broker/i);
    expect(brokerSql).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON public\.credential_payloads[\s\S]*?TO token_broker/,
    );
    expect(brokerSql).toMatch(
      /REVOKE ALL ON public\.credential_payloads[\s\S]*?FROM app_runtime/,
    );
    expect(sql).toMatch(/CREATE ROLE app_runtime LOGIN NOINHERIT .*NOBYPASSRLS/);
    expect(sql).toMatch(/CREATE ROLE token_broker LOGIN NOINHERIT .*NOBYPASSRLS/);
  });

  it('keeps shared W04 metadata separate from broker custody DDL', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.capability_effect_ledger/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.approval_requests/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.approval_decisions/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.oauth_consents/);
    expect(sql).not.toMatch(
      /CREATE TABLE IF NOT EXISTS public\.(credential_payloads|connector_generation_fences|credential_refresh_lease)/,
    );
    expect(brokerSql).toMatch(
      /CREATE TABLE IF NOT EXISTS public\.credential_refresh_lease/,
    );
    expect(brokerSql).not.toMatch(
      /CREATE TABLE IF NOT EXISTS public\.(connections|oauth_consents)/,
    );
    expect(sql).toMatch(/effect_outcome_unknown/);
    expect(sql).toMatch(/approver_principal_id/);
  });

  it('owns forced RLS, state hashing, and provider account identity in one migration set', () => {
    for (const table of [
      'connections',
      'oauth_consents',
    ]) {
      const rlsCall =
        `enable_tenant_rls('public.${table}'::regclass)`;
      expect(sql.split(rlsCall)).toHaveLength(2);
      expect(brokerSql).not.toContain(
        `enable_tenant_rls('public.${table}'::regclass)`,
      );
    }
    for (const table of [
      'credential_payloads',
      'connector_generation_fences',
      'credential_refresh_lease',
    ]) {
      const rlsCall =
        `enable_tenant_rls('public.${table}'::regclass)`;
      expect(brokerSql.split(rlsCall)).toHaveLength(2);
      expect(sql).not.toContain(
        `enable_tenant_rls('public.${table}'::regclass)`,
      );
    }
    expect(sql).toContain('state_hash CHAR(64)');
    expect(sql).toMatch(/callback_nonce[\s\S]*DROP COLUMN IF EXISTS callback_nonce/);
    expect(sql).toContain('connections_provider_account_identity_check');
    expect(brokerSql).toContain('CREATE OR REPLACE FUNCTION public.probe_token_broker_kek_references');
  });

  it('owns control-plane coordination records in PostgreSQL', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_schedules/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_webhook_deliveries/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_clarifications/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_followups/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.operator_feedback/);
  });

  it('owns Track 5 provenance, rebuild, governance, and tombstone records', () => {
    expect(sql).toMatch(/'sandbox', 'captured', 'published'/);
    expect(sql).toMatch(
      /CREATE TRIGGER artifacts_payload_immutable_guard[\s\S]*?guard_artifact_immutable_payload/,
    );
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.run_source_provenance/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.memory_rebuild_runs/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.memory_erasure_tombstones/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_voice_sessions/);
    expect(sql).toMatch(
      /CREATE TABLE IF NOT EXISTS public\.control_plane_notification_dispatches/,
    );
  });
});

function artifactPool(): PgPool {
  let lifecycle = 'absent';
  const bytes = new TextEncoder().encode('captured evidence');
  let encryptionRows: Record<string, unknown> = {
    run_id: 'run-1',
    sha256: 'a'.repeat(64),
    byte_length: bytes.byteLength,
    content_type: 'text/plain',
  };
  const client = {
    release() {},
    async query<Row extends Record<string, unknown>>(
      text: string,
      values: unknown[] = [],
    ): Promise<{ rows: Row[]; rowCount: number }> {
      if (text.includes('INSERT INTO public.artifacts')) {
        lifecycle = String(values[9]);
        encryptionRows = {
          run_id: values[2],
          sha256: values[3],
          byte_length: values[4],
          content_type: values[5],
        };
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("SET lifecycle_state = 'captured'")) {
        const rowCount = lifecycle === 'sandbox' ? 1 : 0;
        if (rowCount === 1) lifecycle = 'captured';
        return {
          rows: typedRows<Row>(rowCount === 1 ? [encryptionRows] : []),
          rowCount,
        };
      }
      if (text.includes("SET lifecycle_state = 'published'")) {
        const rowCount = lifecycle === 'captured' ? 1 : 0;
        if (rowCount === 1) lifecycle = 'published';
        return {
          rows: typedRows<Row>(rowCount === 1 ? [encryptionRows] : []),
          rowCount,
        };
      }
      if (text.includes('SELECT sha256, byte_length, content_type, lifecycle_state')) {
        return {
          rows: typedRows<Row>(lifecycle === 'published'
            ? [{ ...encryptionRows, lifecycle_state: lifecycle, legal_hold: false }]
            : []),
          rowCount: lifecycle === 'published' ? 1 : 0,
        };
      }
      if (
        text.includes('SELECT sha256, byte_length, content_type') &&
        text.includes("lifecycle_state = 'published'")
      ) {
        return {
          rows: typedRows<Row>(lifecycle === 'published'
            ? [encryptionRows]
            : []),
          rowCount: lifecycle === 'published' ? 1 : 0,
        };
      }
      if (text.includes('SELECT run_id, sha256, byte_length, content_type')) {
        return { rows: typedRows<Row>([encryptionRows]), rowCount: 1 };
      }
      return { rows: typedRows<Row>([{ connected: 1 }]), rowCount: 1 };
    },
  };
  return {
    ...client,
    async connect() {
      return client;
    },
  };
}

describe('Track 5 artifact and inspection contracts', () => {
  const keyProvider: ArtifactEncryptionKeyProvider = {
    async activeKey() {
      return { version: 'v1', key: new Uint8Array(32).fill(1) };
    },
    async keyByVersion() {
      return { version: 'v1', key: new Uint8Array(32).fill(1) };
    },
  };

  it('claim-checks inline and oversized payloads at the 512 KiB boundary', async () => {
    const sink = new PostgresArtifactSink(artifactPool(), keyProvider);
    const inlineBytes = new Uint8Array(512 * 1024 - 1).fill(65);
    const inline = await sink.claimCheckPayload({
      tenantRef: 'tenant-1',
      runId: 'run-inline',
      bytes: inlineBytes,
    });
    expect(inline).toEqual({ kind: 'inline', bytes: inlineBytes });
    if (inline.kind === 'inline') {
      expect(inline.bytes).not.toBe(inlineBytes);
    }

    const artifactBytes = new Uint8Array(512 * 1024).fill(66);
    const artifact = await sink.claimCheckPayload({
      tenantRef: 'tenant-1',
      runId: 'run-artifact',
      bytes: artifactBytes,
      contentType: 'application/octet-stream',
    });
    expect(artifact).toMatchObject({
      kind: 'artifact',
      artifact: {
        tenantRef: 'tenant-1',
        runId: 'run-artifact',
        byteLength: 512 * 1024,
        contentType: 'application/octet-stream',
      },
    });
  });

  it('rejects oversized, digest-mismatched, and unredacted artifacts', async () => {
    const sink = new PostgresArtifactSink(
      artifactPool(),
      keyProvider,
      new RedactionEngine(),
    );
    await expect(sink.claimCheckPayload({
      tenantRef: 'tenant-1',
      runId: 'run-too-large',
      bytes: new Uint8Array(2 * 1024 * 1024 + 1),
    })).rejects.toMatchObject({ code: 'INLINE_PAYLOAD_TOO_LARGE' });

    await expect(sink.put({
      tenantRef: 'tenant-1',
      runId: 'run-bad-digest',
      sha256: 'a'.repeat(64),
      byteLength: 4,
      contentType: 'text/plain',
      bytes: new TextEncoder().encode('safe'),
    })).rejects.toThrow('Artifact sha256 does not match the supplied bytes');

    const unredacted = new TextEncoder().encode('email test@example.com');
    await expect(sink.put({
      tenantRef: 'tenant-1',
      runId: 'run-unredacted',
      sha256: createHash('sha256').update(unredacted).digest('hex'),
      byteLength: unredacted.byteLength,
      contentType: 'text/plain',
      bytes: unredacted,
    })).rejects.toThrow('Artifact content must be redacted before persistence');
  });

  it('separates sandbox, captured, and published read exposure', async () => {
    const sink = new PostgresArtifactSink(artifactPool(), keyProvider);
    const bytes = new TextEncoder().encode('captured evidence');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await sink.putSandbox({
      tenantRef: 'tenant-1',
      runId: 'run-1',
      sha256,
      byteLength: bytes.byteLength,
      contentType: 'text/plain',
      bytes,
    });
    await expect(sink.getMetadata('tenant-1', 'run-1', sha256))
      .resolves.toBeUndefined();
    await expect(sink.publish('tenant-1', 'run-1', sha256))
      .resolves.toBeUndefined();
    await expect(sink.capture('tenant-1', 'run-1', sha256))
      .resolves.toMatchObject({ sha256 });
    await expect(sink.getMetadata('tenant-1', 'run-1', sha256))
      .resolves.toBeUndefined();
    await expect(sink.publish('tenant-1', 'run-1', sha256))
      .resolves.toMatchObject({ sha256 });
    await expect(sink.getMetadata('tenant-1', 'run-1', sha256))
      .resolves.toBeDefined();
  });

  it('rejects invalid and infeasible inspection bounds before reading', async () => {
    const service = new ArtifactInspectionService(
      {
        async getMetadata() {
          return {
            tenantRef: 'tenant-1',
            runId: 'run-1',
            sha256: 'a'.repeat(64),
            byteLength: 4,
            contentType: 'text/plain',
          };
        },
        async readRange() {
          throw new Error('must not read infeasible range');
        },
      },
      async () => true,
    );
    const request = {
      tenantRef: 'tenant-1',
      runId: 'run-1',
      sha256s: ['a'.repeat(64)],
      offset: 3,
      length: 2,
      topK: 1,
    };
    await expect(service.inspect(request)).rejects.toThrow('range exceeds');
    await expect(service.inspect({ ...request, length: 0 })).rejects.toThrow(
      'exceeds valid bounds',
    );
    await expect(service.inspect({
      ...request,
      offset: 0,
      length: 2,
      topK: 21,
    })).rejects.toThrow(
      'exceeds valid bounds',
    );
  });

  it('reauthorizes the exact artifact and emits bounded source provenance', async () => {
    const authorization: unknown[] = [];
    const service = new ArtifactInspectionService(
      {
        async getMetadata() {
          return {
            tenantRef: 'tenant-1',
            runId: 'run-1',
            sha256: 'b'.repeat(64),
            byteLength: 6,
            contentType: 'text/plain',
          };
        },
        async readRange(_tenant, _run, _sha, offset, length) {
          return new TextEncoder().encode('bounded').subarray(offset, offset + length);
        },
      },
      async request => {
        authorization.push(request);
        return true;
      },
    );
    await expect(service.inspect({
      tenantRef: 'tenant-1',
      runId: 'run-1',
      sha256s: ['b'.repeat(64)],
      offset: 1,
      length: 3,
      topK: 1,
    })).resolves.toEqual([
      expect.objectContaining({
        text: 'oun',
        source: expect.objectContaining({ returnedBytes: 3, byteOffset: 1 }),
        provenance: expect.objectContaining({ authorizationChecked: true }),
      }),
    ]);
    expect(authorization).toEqual([{
      tenantRef: 'tenant-1',
      runId: 'run-1',
      sha256: 'b'.repeat(64),
    }]);
  });
});

describe('Track 5 CAS and provenance contracts', () => {
  it('rejects an idle-only compaction when the session is active', async () => {
    const key = {
      tenantRef: 'tenant-1',
      entityRef: 'component:default/service',
      channel: 'backstage',
      threadId: 'thread-1',
      principalRef: 'user:one',
      sessionId: 'session-1',
    };
    let inserts = 0;
    const client = {
      release() {},
      async query(text: string) {
        if (text.includes('FROM public.sessions') && text.includes('covered_sequence')) {
          return {
            rows: [{
              status: 'active',
              compaction_revision: 0,
              covered_sequence: 5,
            }],
            rowCount: 1,
          };
        }
        if (text.includes('INSERT INTO public.session_compactions')) {
          inserts += 1;
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const store = new PostgresSessionStore(poolForClient(client));
    await expect(store.appendIdleCompactionCheckpoint(key, {
      tenantRef: key.tenantRef,
      sessionKey: encodeSessionKey(key),
      checkpointId: 'checkpoint-1',
      schemaVersion: 1,
      expectedCompactionRevision: 0,
      coveredThroughEventSeq: 5,
      summary: { status: 'completed', text: 'safe summary' },
      sourceEntryRefs: ['entry-1'],
      createdAt: new Date().toISOString(),
    })).resolves.toBe('conflict');
    expect(inserts).toBe(0);
  });

  it('rejects reverse source-stage transitions without an update', async () => {
    let updates = 0;
    const client = {
      release() {},
      async query(text: string) {
        if (text.includes('SELECT stage FROM public.run_source_provenance')) {
          return { rows: [{ stage: 'cited' }], rowCount: 1 };
        }
        if (text.includes('UPDATE public.run_source_provenance')) updates += 1;
        return { rows: [], rowCount: 0 };
      },
    };
    const store = new PostgresRunSourceProvenanceStore(poolForClient(client));
    await expect(store.transition({
      tenantId: 'tenant-1',
      runId: 'run-1',
      sourceId: 'source-1',
      sourceRevision: 'v1',
      expectedStageRevision: 4,
      stage: 'selected',
    })).resolves.toBe('conflict');
    expect(updates).toBe(0);
  });

  interface LooseQueryResult {
    readonly rows: readonly unknown[];
    readonly rowCount: number;
  }

  interface LooseClient {
    query(
      text: string,
      values?: readonly unknown[],
    ): Promise<LooseQueryResult>;
    release?: () => void;
  }

  function poolForClient(client: LooseClient): PgPool {
    const adapter = {
      release() {
        client.release?.();
      },
      async query<Row extends Record<string, unknown>>(
        text: string,
        values: unknown[] = [],
      ) {
        const result = await client.query(text, values);
        return {
          rows: typedRows<Row>(result.rows),
          rowCount: result.rowCount,
        };
      },
    };
    return {
      async connect() {
        return adapter;
      },
      query: adapter.query,
    };
  }
});
