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
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SchemaUpcasterRegistry } from '../../index.js';

const migrationDirectory = fileURLToPath(new URL('../../../migrations/', import.meta.url));
const packageFile = fileURLToPath(new URL('../../../package.json', import.meta.url));

function migrationSql(): string {
  return readdirSync(migrationDirectory)
    .filter(file => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
    .sort()
    .map(file => readFileSync(`${migrationDirectory}/${file}`, 'utf8'))
    .join('\n');
}

describe('storage-postgres DDL contracts', () => {
  const sql = migrationSql();

  it('requires an explicit, non-empty tenant id on every table', () => {
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)\s*\(([\s\S]*?)\n\);/gi)];
    expect(tables.length).toBeGreaterThanOrEqual(13);
    for (const [, tableName, body] of tables) {
      expect(body, `${tableName} tenant column`).toMatch(
        /^\s*tenant_id\s+TEXT\s+NOT NULL\s+CHECK\s*\(btrim\(tenant_id\)\s*<>\s*''\)/im,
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
    const manifest = JSON.parse(readFileSync(packageFile, 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(manifest.exports['.']).toBeDefined();
    expect(manifest.exports['./broker']).toBeDefined();
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON public\.credential_payloads[\s\S]*?TO token_broker/);
    expect(sql).toMatch(/REVOKE ALL ON public\.credential_payloads FROM app_runtime/);
    expect(sql).toMatch(/CREATE ROLE app_runtime LOGIN NOINHERIT .*NOBYPASSRLS/);
    expect(sql).toMatch(/CREATE ROLE token_broker LOGIN NOINHERIT .*NOBYPASSRLS/);
  });

  it('includes durable W04 effect, approval, OAuth and refresh CAS surfaces', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.capability_effect_ledger/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.approval_requests/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.approval_decisions/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.oauth_consents/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.credential_refresh_lease/);
    expect(sql).toMatch(/effect_outcome_unknown/);
    expect(sql).toMatch(/approver_principal_id/);
  });

  it('owns control-plane coordination records in PostgreSQL', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_schedules/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_webhook_deliveries/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_clarifications/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.control_plane_followups/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.operator_feedback/);
  });
});
