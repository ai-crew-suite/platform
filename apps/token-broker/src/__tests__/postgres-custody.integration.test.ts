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
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  CredentialEnvelopeValidationPolicy,
  UpsertConnectionInput,
} from '@ai-crew-suite/token-broker-runtime';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  inTenantTransaction,
  migrate,
  PostgresOAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import type {
  PgPool,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import { verifyTokenBrokerDatabasePrivileges } from '../database-privileges.js';

interface PgModule {
  readonly Pool: new (options: {
    readonly connectionString: string;
  }) => PgPool & {
    end(): Promise<void>;
  };
}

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
const runPgTests = process.env['RUN_PG_TESTS'] === '1';

let ownerPool: InstanceType<PgModule['Pool']>;
let appPool: InstanceType<PgModule['Pool']>;
let brokerPool: InstanceType<PgModule['Pool']>;
let controlPool: InstanceType<PgModule['Pool']>;

function requiredConnectionString(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required when RUN_PG_TESTS=1`);
  }
  return value;
}

function brokerMigrationsDirectory(): string {
  return fileURLToPath(
    new URL('../../migrations/', import.meta.url),
  );
}

function storageMigrationsDirectory(): string {
  return fileURLToPath(
    new URL(
      '../../../../packages/storage-postgres/migrations/',
      import.meta.url,
    ),
  );
}

function databaseUrl(source: string, database: string): string {
  const parsed = new URL(source);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function databaseName(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`;
}

function sqlIdentifier(value: string): string {
  if (!/^[a-z0-9_]+$/u.test(value)) {
    throw new Error('invalid test database identifier');
  }
  return `"${value}"`;
}

async function createDatabase(pool: PgPool, name: string): Promise<void> {
  await pool.query(`CREATE DATABASE ${sqlIdentifier(name)}`);
}

async function dropDatabase(pool: PgPool, name: string): Promise<void> {
  await pool.query(
    `DROP DATABASE IF EXISTS ${sqlIdentifier(name)} WITH (FORCE)`,
  );
}

async function applyLegacyShape(pool: PgPool): Promise<void> {
  const directory = storageMigrationsDirectory();
  for (const file of [
    '001_roles_and_extensions.sql',
    '002_core_runs_and_events.sql',
    '003_sessions_artifacts_and_catalog.sql',
    '004_finops_and_audit.sql',
  ]) {
    await pool.query(await readFile(`${directory}/${file}`, 'utf8'));
  }
  await pool.query(`
    CREATE TABLE public.connections (
      tenant_id TEXT NOT NULL CHECK (btrim(tenant_id) <> ''),
      connection_id TEXT NOT NULL CHECK (btrim(connection_id) <> ''),
      principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user', 'service')),
      principal_id TEXT NOT NULL CHECK (btrim(principal_id) <> ''),
      provider_instance_id TEXT NOT NULL CHECK (btrim(provider_instance_id) <> ''),
      provider_account_id TEXT NOT NULL CHECK (btrim(provider_account_id) <> ''),
      status TEXT NOT NULL CHECK (status IN (
        'connected', 'insufficient_permission', 'expired', 'revoked',
        'reconnect_required'
      )),
      granted_permissions JSONB NOT NULL,
      generation BIGINT NOT NULL CHECK (generation >= 0),
      created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, connection_id),
      UNIQUE (
        tenant_id, principal_kind, principal_id,
        provider_instance_id, provider_account_id
      )
    );
    CREATE TABLE public.credential_payloads (
      tenant_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      envelope_version SMALLINT NOT NULL DEFAULT 1 CHECK (envelope_version = 1),
      kek_provider TEXT NOT NULL,
      kek_wrap_algorithm TEXT NOT NULL,
      payload_algorithm TEXT NOT NULL,
      ciphertext BYTEA NOT NULL,
      nonce BYTEA NOT NULL,
      auth_tag BYTEA NOT NULL,
      wrapped_dek BYTEA NOT NULL,
      kek_id TEXT NOT NULL,
      kek_version TEXT NOT NULL,
      generation BIGINT NOT NULL CHECK (generation >= 0),
      updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, connection_id),
      FOREIGN KEY (tenant_id, connection_id)
        REFERENCES public.connections (tenant_id, connection_id)
    );
    CREATE TABLE public.connector_generation_fences (
      tenant_id TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      fence_generation BIGINT NOT NULL CHECK (fence_generation >= 0),
      updated_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, connector_id)
    );
    CREATE TABLE public.oauth_consents (
      tenant_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      connector_revision_digest TEXT NOT NULL,
      requested_scopes JSONB NOT NULL,
      callback_nonce TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      provider_account_id TEXT,
      status TEXT NOT NULL CHECK (status IN (
        'pending', 'completed', 'expired', 'mismatch', 'cancelled'
      )),
      flow_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (tenant_id, callback_nonce),
      UNIQUE (tenant_id, principal_id, connector_id, callback_nonce)
    );
    CREATE TABLE public.credential_refresh_lease (
      tenant_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      holder_id TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      generation BIGINT NOT NULL CHECK (generation >= 0),
      PRIMARY KEY (tenant_id, connection_id),
      FOREIGN KEY (tenant_id, connection_id)
        REFERENCES public.connections (tenant_id, connection_id)
    );
  `);
}

const envelopePolicy: CredentialEnvelopeValidationPolicy = {
  activeProviderId: 'test-kms',
  allowedKekIds: new Set(['kek-1']),
  knownKekVersions: new Map([['kek-1', new Set(['v1'])]]),
  approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
};

function envelope(sequence: number): string {
  return JSON.stringify({
    envelopeVersion: 1,
    kekProvider: 'test-kms',
    kekId: 'kek-1',
    kekVersion: 'v1',
    kekWrapAlgorithm: 'KMS-MANAGED',
    wrappedDek: Buffer.alloc(32, sequence).toString('base64url'),
    payloadAlgorithm: 'AES-256-GCM',
    payloadIv: Buffer.alloc(12, sequence).toString('base64url'),
    payloadAuthTag: Buffer.alloc(16, sequence).toString('base64url'),
    payloadCiphertext: Buffer.alloc(8, sequence).toString('base64url'),
  });
}

describe.skipIf(!runPgTests)('PostgreSQL broker custody integration', () => {
  const tenantA = `p6-a-${randomUUID()}`;
  const tenantB = `p6-b-${randomUUID()}`;
  const tenantARef = createTenantRef(tenantA);
  const custodyDatabase = databaseName('p6_custody');

  beforeAll(async () => {
    const adminUrl = requiredConnectionString('PG_TEST_ADMIN_URL');
    controlPool = new Pool({ connectionString: adminUrl });
    await createDatabase(controlPool, custodyDatabase);
    ownerPool = new Pool({
      connectionString: databaseUrl(adminUrl, custodyDatabase),
    });
    appPool = new Pool({
      connectionString: databaseUrl(
        requiredConnectionString('PG_TEST_APP_URL'),
        custodyDatabase,
      ),
    });
    brokerPool = new Pool({
      connectionString: databaseUrl(
        requiredConnectionString('PG_TEST_BROKER_URL'),
        custodyDatabase,
      ),
    });
    await migrate(ownerPool);
    await migrate(ownerPool);
    await migrate(ownerPool, {
      migrationsDirectory: brokerMigrationsDirectory(),
    });
    await migrate(ownerPool, {
      migrationsDirectory: brokerMigrationsDirectory(),
    });
  });

  afterAll(async () => {
    await Promise.all([ownerPool?.end(), appPool?.end(), brokerPool?.end()]);
    if (controlPool !== undefined) {
      await dropDatabase(controlPool, custodyDatabase);
      await controlPool.end();
    }
  });

  it('runs storage-only migrations twice without custody tables', async () => {
    const name = databaseName('p6_core');
    await createDatabase(controlPool, name);
    const pool: InstanceType<PgModule['Pool']> = new Pool({
      connectionString: databaseUrl(
        requiredConnectionString('PG_TEST_ADMIN_URL'),
        name,
      ),
    });
    try {
      await migrate(pool);
      await migrate(pool);
      const result = await pool.query<{ readonly table: string | null }>(
        `SELECT to_regclass('public.credential_payloads')::text AS table
         UNION ALL
         SELECT to_regclass('public.connector_generation_fences')::text
         UNION ALL
         SELECT to_regclass('public.credential_refresh_lease')::text`,
      );
      expect(result.rows.map(row => row.table)).toEqual([null, null, null]);
    } finally {
      await pool.end();
      await dropDatabase(controlPool, name);
    }
  });

  it('upgrades a populated pre-P6 legacy custody database', async () => {
    const name = databaseName('p6_legacy');
    await createDatabase(controlPool, name);
    const pool: InstanceType<PgModule['Pool']> = new Pool({
      connectionString: databaseUrl(
        requiredConnectionString('PG_TEST_ADMIN_URL'),
        name,
      ),
    });
    try {
      await applyLegacyShape(pool);
      await pool.query(
        `INSERT INTO public.connections (
           tenant_id, connection_id, principal_kind, principal_id,
           provider_instance_id, provider_account_id, status,
           granted_permissions, generation
         ) VALUES (
           'legacy-tenant', 'legacy-connection', 'user', 'user:legacy',
           'github', 'legacy-account', 'connected', '[]'::jsonb, 0
         )`,
      );
      await migrate(pool);
      await migrate(pool, {
        migrationsDirectory: brokerMigrationsDirectory(),
      });
      await migrate(pool, {
        migrationsDirectory: brokerMigrationsDirectory(),
      });
      const relation = await pool.query<{
        readonly connection_id: string;
        readonly provider_account_id: string;
      }>(
        `SELECT connection_id, provider_account_id
         FROM public.connections
         WHERE tenant_id = 'legacy-tenant'`,
      );
      expect(relation.rows[0]).toEqual({
        connection_id: 'legacy-connection',
        provider_account_id: 'legacy-account',
      });
    } finally {
      await pool.end();
      await dropDatabase(controlPool, name);
    }
  });

  it('fails an invalid pre-P6 provider identity without a partial migration', async () => {
    const name = databaseName('p6_invalid');
    await createDatabase(controlPool, name);
    const pool: InstanceType<PgModule['Pool']> = new Pool({
      connectionString: databaseUrl(
        requiredConnectionString('PG_TEST_ADMIN_URL'),
        name,
      ),
    });
    try {
      await applyLegacyShape(pool);
      await pool.query(
        `INSERT INTO public.connections (
           tenant_id, connection_id, principal_kind, principal_id,
           provider_instance_id, provider_account_id, status,
           granted_permissions, generation
         ) VALUES (
           'legacy-tenant', 'invalid-connection', 'user', 'user:invalid',
           'github', ' untrimmed-account ', 'connected', '[]'::jsonb, 0
         )`,
      );
      await expect(migrate(pool)).rejects.toThrow(
        'Failed to apply PostgreSQL migration 005_broker_custody.sql',
      );
      const invalid = await pool.query<{ readonly value: string }>(
        `SELECT provider_account_id AS value
         FROM public.connections
         WHERE connection_id = 'invalid-connection'`,
      );
      expect(invalid.rows[0]?.value).toBe(' untrimmed-account ');
      const custodyState = await pool.query<{ readonly value: number }>(
        `SELECT count(*)::integer AS value
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'oauth_consents'
           AND column_name = 'state_hash'`,
      );
      expect(custodyState.rows[0]?.value).toBe(0);
    } finally {
      await pool.end();
      await dropDatabase(controlPool, name);
    }
  });

  it('passes broker verification and forces RLS on all tenant tables', async () => {
    await expect(
      verifyTokenBrokerDatabasePrivileges(brokerPool),
    ).resolves.toBeUndefined();
    const relations = await ownerPool.query<{
      readonly relname: string;
      readonly relrowsecurity: boolean;
      readonly relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname = ANY($1::text[])`,
      [[
        'connections',
        'oauth_consents',
        'credential_payloads',
        'connector_generation_fences',
        'credential_refresh_lease',
        'pending_connection_revocations',
        'broker_admin_approval_artifacts',
      ]],
    );
    expect(relations.rows).toHaveLength(7);
    expect(relations.rows.every(row =>
      row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    const columns = await ownerPool.query<{ readonly columnName: string }>(
      `SELECT table_name || ':' || column_name AS "columnName"
       FROM information_schema.columns
       WHERE (table_name, column_name) IN (
         ('connections', 'last_used_at_utc'),
         ('credential_payloads', 'last_rewrapped_at_utc'),
         ('pending_connection_revocations', 'retry_envelope'),
         ('pending_connection_revocations', 'worker_lease_id'),
         ('broker_admin_approval_artifacts', 'signed_artifact_digest')
       )`,
    );
    expect(columns.rows).toHaveLength(5);
  });

  it('denies every application-role custody DML privilege', async () => {
    for (const table of [
      'credential_payloads',
      'connector_generation_fences',
      'credential_refresh_lease',
      'pending_connection_revocations',
      'broker_admin_approval_artifacts',
    ]) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const result = await ownerPool.query<{ readonly denied: boolean }>(
          `SELECT NOT has_table_privilege(
             'app_runtime', $1, $2
           ) AS denied`,
          [table, privilege],
        );
        expect(result.rows[0]?.denied).toBe(true);
      }
    }
    await expect(
      appPool.query('SELECT * FROM public.credential_payloads'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps all seven tenant tables invisible across tenants and contexts', async () => {
    const connectionA = `connection-a-${randomUUID()}`;
    const connectionB = `connection-b-${randomUUID()}`;
    const stateA = 'a'.repeat(64);
    const stateB = 'b'.repeat(64);
    for (const [tenant, connection] of [
      [tenantA, connectionA],
      [tenantB, connectionB],
    ]) {
      await ownerPool.query(
        `INSERT INTO public.connections (
           tenant_id, connection_id, principal_kind, principal_id,
           provider_instance_id, provider_account_id, status,
           granted_permissions, generation
         ) VALUES ($1, $2, 'user', $3, 'github', $4,
           'connected', '[]'::jsonb, 0)`,
        [tenant, connection, `user:${connection}`, `account:${connection}`],
      );
      await ownerPool.query(
        `INSERT INTO public.credential_payloads (
           tenant_id, connection_id, envelope_version, kek_provider,
           kek_wrap_algorithm, payload_algorithm, ciphertext, nonce,
           auth_tag, wrapped_dek, kek_id, kek_version, generation
         ) VALUES (
           $1, $2, 1, 'test-kms', 'KMS-MANAGED', 'AES-256-GCM',
           $3, $4, $5, $6, 'kek-1', 'v1', 0
         )`,
        [
          tenant,
          connection,
          Buffer.alloc(8, 1),
          Buffer.alloc(12, 2),
          Buffer.alloc(16, 3),
          Buffer.alloc(32, 4),
        ],
      );
      await ownerPool.query(
        `INSERT INTO public.credential_refresh_lease (
           tenant_id, connection_id, holder_id, expires_at, generation
         ) VALUES ($1, $2, 'holder', clock_timestamp() + interval '1 minute', 0)`,
        [tenant, connection],
      );
    }
    await ownerPool.query(
      `INSERT INTO public.connector_generation_fences (
         tenant_id, connector_id, fence_generation
       ) VALUES ($1, 'connector-a', 1), ($2, 'connector-b', 1)`,
      [tenantA, tenantB],
    );
    await ownerPool.query(
      `INSERT INTO public.oauth_consents (
         tenant_id, principal_id, consent_id, connector_id,
         connector_revision_digest, requested_scopes, state_hash,
         redirect_uri, expires_at_utc, status
       ) VALUES
         ($1, 'user:a', 'consent-visible-a', 'github', 'revision',
          '[]'::jsonb, $2, 'https://broker.test/oauth/callback',
          clock_timestamp() + interval '1 hour', 'pending'),
         ($3, 'user:b', 'consent-visible-b', 'github', 'revision',
          '[]'::jsonb, $4, 'https://broker.test/oauth/callback',
          clock_timestamp() + interval '1 hour', 'pending')`,
      [tenantA, stateA, tenantB, stateB],
    );

    const tenantAResults = await inTenantTransaction(
      brokerPool,
      tenantA,
      async client => {
        const visible = [];
        visible.push(await client.query(
          `SELECT connection_id FROM public.connections
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        visible.push(await client.query(
          `SELECT connection_id FROM public.credential_payloads
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        visible.push(await client.query(
          `SELECT connector_id FROM public.connector_generation_fences
           WHERE tenant_id = $1 AND connector_id = 'connector-b'`,
          [tenantB],
        ));
        visible.push(await client.query(
          `SELECT connection_id FROM public.credential_refresh_lease
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        const changed = [];
        changed.push(await client.query(
          `UPDATE public.connections
           SET status = 'expired'
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        changed.push(await client.query(
          `UPDATE public.credential_payloads
           SET updated_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        changed.push(await client.query(
          `UPDATE public.connector_generation_fences
           SET fence_generation = 2
           WHERE tenant_id = $1 AND connector_id = 'connector-b'`,
          [tenantB],
        ));
        changed.push(await client.query(
          `DELETE FROM public.credential_refresh_lease
           WHERE tenant_id = $1 AND connection_id = $2`,
          [tenantB, connectionB],
        ));
        return {
          visible: visible.map(result => result.rows.length),
          changed: changed.map(result => result.rowCount),
        };
      },
    );
    expect(tenantAResults).toEqual({
      visible: [0, 0, 0, 0],
      changed: [0, 0, 0, 0],
    });
    const oauth = await inTenantTransaction(
      appPool,
      tenantA,
      async client => {
        const visible = await client.query(
          `SELECT state_hash FROM public.oauth_consents
           WHERE tenant_id = $1 AND state_hash = $2`,
          [tenantB, stateB],
        );
        const changed = await client.query(
          `UPDATE public.oauth_consents
           SET status = 'failed', failure_code = 'cross_tenant_test'
           WHERE tenant_id = $1 AND state_hash = $2`,
          [tenantB, stateB],
        );
        return { visible: visible.rows.length, changed: changed.rowCount };
      },
    );
    expect(oauth).toEqual({ visible: 0, changed: 0 });
    for (const table of [
      'connections',
      'oauth_consents',
      'credential_payloads',
      'connector_generation_fences',
      'credential_refresh_lease',
    ]) {
      const omitted = await brokerPool.query(
        `SELECT 1 FROM public.${table} WHERE tenant_id = $1`,
        [tenantB],
      );
      expect(omitted.rows).toHaveLength(0);
    }
    await expect(inTenantTransaction(
      brokerPool,
      tenantA,
      async client => client.query(
        `INSERT INTO public.credential_payloads (
           tenant_id, connection_id, envelope_version, kek_provider,
           kek_wrap_algorithm, payload_algorithm, ciphertext, nonce,
           auth_tag, wrapped_dek, kek_id, kek_version, generation
         ) VALUES (
           $1, $2, 1, 'test-kms', 'KMS-MANAGED', 'AES-256-GCM',
           $3, $4, $5, $6, 'kek-1', 'v1', 0
         )`,
        [
          tenantA,
          connectionB,
          Buffer.alloc(8, 7),
          Buffer.alloc(12, 8),
          Buffer.alloc(16, 9),
          Buffer.alloc(32, 10),
        ],
      ),
    )).rejects.toMatchObject({ code: '23503' });
  });

  it('makes connection upserts stable, monotonic, and tenant isolated', async () => {
    const store = new PostgresCredentialStore(brokerPool, envelopePolicy);
    const input: UpsertConnectionInput = {
      tenantRef: tenantARef,
      principal: {
        kind: 'user',
        entityRef: 'user:default/alice',
      },
      providerInstanceId: 'github',
      providerAccountId: 'account-a',
      status: 'connected',
      grantedPermissions: ['repo'],
    };
    const results = await Promise.all([
      store.upsertConnection(input),
      store.upsertConnection(input),
    ]);
    expect(new Set(results.map(result => result.connectionId)).size).toBe(1);
    expect(results.map(result => result.generation).sort((a, b) => a - b))
      .toEqual([0, 1]);
    await expect(store.getMetadata(
      tenantB,
      results[0]?.connectionId ?? '',
    )).resolves.toBeUndefined();
    const omitted = await brokerPool.query(
      'SELECT connection_id FROM public.connections WHERE tenant_id = $1',
      [tenantA],
    );
    expect(omitted.rows).toHaveLength(0);
  });

  it('Scenario 6 - claims one OAuth callback atomically with one exchange', async () => {
    const store = new PostgresOAuthConsentFlowStore(appPool);
    const hash = 'c'.repeat(64);
    const ciphertext = Buffer.from([1, 2, 3, 4]);
    await store.create({
      tenantId: tenantA,
      principalId: 'user:oauth',
      consentId: 'consent-oauth-1',
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision',
      requestedScopes: ['repo'],
      stateHash: hash,
      codeVerifierCiphertext: ciphertext,
      redirectUri: 'https://broker.test/oauth/callback',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: 'pending',
    });
    let exchangeCount = 0;
    const attempt = async () => {
      const claim = await store.claimByConsentId({
        tenantId: tenantA,
        principalId: 'user:oauth',
        consentId: 'consent-oauth-1',
        leaseMs: 5_000,
      });
      if (claim === 'claimed') exchangeCount += 1;
      return claim;
    };
    const claims = await Promise.all([attempt(), attempt()]);
    expect(claims.sort()).toEqual(['claimed', 'in_progress']);
    expect(exchangeCount).toBe(1);
    await expect(store.getByStateHash(
      tenantB,
      'user:oauth',
      hash,
    )).resolves.toBeUndefined();
    const flow = await store.getByConsentId(
      tenantA,
      'user:oauth',
      'consent-oauth-1',
    );
    if (flow === undefined) throw new Error('claimed OAuth flow is missing');
    await expect(store.completeByConsentId(
      flow,
      'account-oauth',
      'connection-oauth',
    )).resolves.toBe('completed');
    await expect(store.completeByConsentId(
      flow,
      'account-oauth',
      'connection-oauth',
    )).resolves.toBe('conflict');
    const row = await ownerPool.query<{
      readonly callback_nonce: string | null;
      readonly state_hash: string;
      readonly status: string;
      readonly resulting_connection_id: string;
    }>(
      `SELECT
         NULL::text AS callback_nonce,
         state_hash, status, resulting_connection_id
       FROM public.oauth_consents
       WHERE tenant_id = $1 AND state_hash = $2`,
      [tenantA, hash],
    );
    expect(row.rows[0]).toMatchObject({
      callback_nonce: null,
      state_hash: hash,
      status: 'completed',
      resulting_connection_id: 'connection-oauth',
    });
  });

  it('Scenario 7 - purges verifier custody on terminal callback failure', async () => {
    const store = new PostgresOAuthConsentFlowStore(appPool);
    const hash = 'd'.repeat(64);
    await store.create({
      tenantId: tenantA,
      principalId: 'user:oauth-failure',
      consentId: 'consent-oauth-failure-1',
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision',
      requestedScopes: ['repo'],
      stateHash: hash,
      codeVerifierCiphertext: Buffer.from([9, 8, 7, 6]),
      redirectUri: 'https://broker.test/oauth/callback',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: 'pending',
    });
    await expect(store.claimByConsentId({
      tenantId: tenantA,
      principalId: 'user:oauth-failure',
      consentId: 'consent-oauth-failure-1',
      leaseMs: 5_000,
    })).resolves.toBe('claimed');
    await expect(store.failByConsentId({
      tenantId: tenantA,
      principalId: 'user:oauth-failure',
      consentId: 'consent-oauth-failure-1',
      failureCode: 'provider_callback_rejected',
    })).resolves.toBe('failed');
    const row = await ownerPool.query<{
      readonly status: string;
      readonly failure_code: string;
      readonly code_verifier_ciphertext: Buffer | null;
      readonly claim_lease_expires_at_utc: Date | null;
    }>(
      `SELECT status, failure_code, code_verifier_ciphertext,
              claim_lease_expires_at_utc
       FROM public.oauth_consents
       WHERE tenant_id = $1 AND state_hash = $2`,
      [tenantA, hash],
    );
    expect(row.rows[0]).toMatchObject({
      status: 'failed',
      failure_code: 'provider_callback_rejected',
      code_verifier_ciphertext: null,
      claim_lease_expires_at_utc: null,
    });
    await expect(store.failByConsentId({
      tenantId: tenantA,
      principalId: 'user:oauth-failure',
      consentId: 'consent-oauth-failure-1',
      failureCode: 'provider_callback_rejected',
    })).resolves.toBe('conflict');
  });

  it('admits one credential CAS transition from a generation', async () => {
    const store = new PostgresCredentialStore(brokerPool, envelopePolicy);
    const connection = await store.upsertConnection({
      tenantRef: tenantARef,
      principal: {
        kind: 'user',
        entityRef: `user:${randomUUID()}`,
      },
      providerInstanceId: 'github',
      providerAccountId: `account-${randomUUID()}`,
      status: 'connected',
      grantedPermissions: [],
    });
    const writes = await Promise.all([
      store.compareAndSwapSecret({
        tenantRef: tenantARef,
        connectionId: connection.connectionId,
        envelope: envelope(1),
        generation: connection.generation + 1,
      }, connection.generation),
      store.compareAndSwapSecret({
        tenantRef: tenantARef,
        connectionId: connection.connectionId,
        envelope: envelope(2),
        generation: connection.generation + 1,
      }, connection.generation),
    ]);
    expect(writes.sort()).toEqual(['conflict', 'ok']);
    await expect(store.compareAndSwapSecret({
      tenantRef: tenantARef,
      connectionId: connection.connectionId,
      envelope: envelope(3),
      generation: connection.generation,
    }, connection.generation - 1)).resolves.toBe('conflict');
  });

  it('serializes refresh leases and makes generation fences monotonic', async () => {
    const store = new PostgresCredentialStore(brokerPool, envelopePolicy);
    const connection = await store.upsertConnection({
      tenantRef: tenantARef,
      principal: {
        kind: 'user',
        entityRef: `user:${randomUUID()}`,
      },
      providerInstanceId: 'github',
      providerAccountId: `account-${randomUUID()}`,
      status: 'connected',
      grantedPermissions: [],
    });
    const leases = await Promise.all([
      store.acquireRefreshLease(
        tenantA,
        connection.connectionId,
        'replica-a',
        connection.generation,
        5_000,
      ),
      store.acquireRefreshLease(
        tenantA,
        connection.connectionId,
        'replica-b',
        connection.generation,
        5_000,
      ),
    ]);
    expect(leases.sort()).toEqual(['acquired', 'held']);
    const fence = `connector-${randomUUID()}`;
    await expect(Promise.all([
      store.advanceCredentialGenerationFence(tenantA, fence, 7),
      store.advanceCredentialGenerationFence(tenantA, fence, 7),
    ])).resolves.toEqual(['ok', 'ok']);
    await expect(
      store.advanceCredentialGenerationFence(tenantA, fence, 6),
    ).resolves.toBe('conflict');
  });

  it('bounds lock waits, rolls back, releases, and resets the pool session', async () => {
    const store = new PostgresCredentialStore(
      brokerPool,
      envelopePolicy,
      undefined,
      { lockTimeoutMs: 25, statementTimeoutMs: 500 },
    );
    const connection = await store.upsertConnection({
      tenantRef: tenantARef,
      principal: {
        kind: 'user',
        entityRef: `user:${randomUUID()}`,
      },
      providerInstanceId: 'github',
      providerAccountId: `account-${randomUUID()}`,
      status: 'connected',
      grantedPermissions: [],
    });
    const blocker = await ownerPool.connect();
    await blocker.query('BEGIN');
    await blocker.query(
      `SELECT connection_id FROM public.connections
       WHERE tenant_id = $1 AND connection_id = $2 FOR UPDATE`,
      [tenantA, connection.connectionId],
    );
    try {
      await expect(store.setStatus(
        tenantA,
        connection.connectionId,
        'expired',
      )).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    await expect(store.setStatus(
      tenantA,
      connection.connectionId,
      'expired',
    )).resolves.toBeUndefined();
    await expect(inTenantTransaction(
      brokerPool,
      tenantA,
      async client => client.query("SHOW statement_timeout"),
    )).resolves.toMatchObject({
      rows: [{ statement_timeout: '0' }],
    });
  });
});
