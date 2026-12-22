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
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const repositoryRoot = resolve(import.meta.dirname, '..');
const storageMigrations = join(
  repositoryRoot,
  'packages/storage-postgres/migrations',
);
const custodyMigrations = join(
  repositoryRoot,
  'apps/token-broker/migrations',
);
const custodyRelations = [
  'public.credential_payloads',
  'public.connector_generation_fences',
  'public.credential_refresh_lease',
  'public.pending_connection_revocations',
  'public.broker_admin_approval_artifacts',
];
const privileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const exactBrokerGrantMatrix = {
  'public.connections': privileges,
  'public.credential_payloads': privileges,
  'public.connector_generation_fences': privileges,
  'public.credential_refresh_lease': privileges,
  'public.pending_connection_revocations': privileges,
  'public.broker_admin_approval_artifacts': ['SELECT', 'INSERT', 'UPDATE'],
  'public.runs': ['SELECT'],
  'public.oauth_consents': ['SELECT'],
  'public.audit_log': ['SELECT', 'INSERT'],
};
const ledgerTable = 'public.ai_crew_suite_preflight_migrations';

function preflightError(message) {
  return new Error(`TOKEN_BROKER_PG_PREFLIGHT: ${message}`);
}

function migrationFiles(directory) {
  return readdir(directory).then(files =>
    files.filter(file => /^\d{3}_[a-z0-9_]+\.sql$/u.test(file)).sort(),
  );
}

function checksum(sql) {
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}

function parseConnectionReference(raw, role, label) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw preflightError(
      `${label} is required; set the explicit ${label} connection reference`,
    );
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw preflightError(`${label} must be an explicit PostgreSQL URL`);
  }
  if (
    url.protocol !== 'postgres:' &&
    url.protocol !== 'postgresql:'
  ) {
    throw preflightError(`${label} must use postgres:// or postgresql://`);
  }
  if (role !== undefined && decodeURIComponent(url.username) !== role) {
    throw preflightError(`${label} must connect as ${role}`);
  }
  const forbiddenDefaults = [
    'changeme',
    'password',
    'postgres_secret_pass',
  ];
  if (
    forbiddenDefaults.includes(url.password) ||
    /(?:^|[/:@])(?:changeme|password)(?:$|[/:@])/u.test(raw)
  ) {
    throw preflightError(
      `${label} uses an ambiguous default credential; inject an explicit test reference`,
    );
  }
  return raw;
}

async function applyDirectory(admin, directory, scope) {
  const files = await migrationFiles(directory);
  if (files.length === 0) {
    throw preflightError(`no migrations found for scope ${scope}`);
  }
  await admin.query(`
    CREATE TABLE IF NOT EXISTS ${ledgerTable} (
      scope TEXT NOT NULL,
      file TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      applied_at_utc TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (scope, file)
    )
  `);
  const client = await admin.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [1_146_243_915]);
    for (const file of files) {
      const sql = await readFile(join(directory, file), 'utf8');
      const prior = await client.query(
        `SELECT sha256 FROM ${ledgerTable} WHERE scope = $1 AND file = $2`,
        [scope, file],
      );
      const expected = checksum(sql);
      if (
        prior.rowCount === 1 &&
        prior.rows[0]?.['sha256'] !== expected
      ) {
        throw preflightError(
          `migration ${scope}/${file} changed after ledger application`,
        );
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO ${ledgerTable} (scope, file, sha256)
           VALUES ($1, $2, $3)
           ON CONFLICT (scope, file) DO UPDATE
             SET sha256 = EXCLUDED.sha256
           WHERE ${ledgerTable}.sha256 = EXCLUDED.sha256`,
          [scope, file, expected],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw preflightError(
          `apply migration ${scope}/${file} failed; repair it before continuing`,
        );
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [1_146_243_915]);
    } finally {
      client.release();
    }
  }
}

async function relationSnapshot(admin) {
  const names = custodyRelations;
  const result = await admin.query(
    `SELECT requested.name,
            class.relrowsecurity,
            class.relforcerowsecurity
     FROM unnest($1::text[]) AS requested(name)
     LEFT JOIN pg_class AS class ON class.oid = to_regclass(requested.name)`,
    [names],
  );
  return Object.fromEntries(names.map(name => {
    const row = result.rows.find(candidate => candidate['name'] === name);
    return [name, {
      exists: row?.['relrowsecurity'] !== null &&
        row?.['relrowsecurity'] !== undefined,
      rls: row?.['relrowsecurity'] === true,
      forcedRls: row?.['relforcerowsecurity'] === true,
    }];
  }));
}

async function roleSnapshot(admin, role) {
  const attributes = await admin.query(
    `SELECT rolname, rolsuper, rolbypassrls, rolcreatedb,
            rolcreaterole, rolreplication, rolinherit, rolcanlogin
     FROM pg_roles
     WHERE rolname = $1`,
    [role],
  );
  const row = attributes.rows[0];
  if (!row) return undefined;
  return {
    exists: true,
    superuser: row['rolsuper'] === true,
    bypassRls: row['rolbypassrls'] === true,
    createDb: row['rolcreatedb'] === true,
    createRole: row['rolcreaterole'] === true,
    replication: row['rolreplication'] === true,
    inherit: row['rolinherit'] === true,
    canLogin: row['rolcanlogin'] === true,
  };
}

async function grantSnapshot(admin, role) {
  const grants = {};
  for (const relation of Object.keys(exactBrokerGrantMatrix)) {
    const exists = await admin.query(
      'SELECT to_regclass($1) AS relation',
      [relation],
    );
    if (exists.rows[0]?.['relation'] === null) {
      grants[relation] = [];
      continue;
    }
    const row = (
      await admin.query(
        `SELECT
           has_table_privilege($1, $2, 'SELECT') AS can_select,
           has_table_privilege($1, $2, 'INSERT') AS can_insert,
           has_table_privilege($1, $2, 'UPDATE') AS can_update,
           has_table_privilege($1, $2, 'DELETE') AS can_delete`,
        [role, relation],
      )
    ).rows[0];
    grants[relation] = privileges.filter(privilege =>
      row?.[`can_${privilege.toLowerCase()}`] === true,
    );
  }
  return grants;
}

async function readSnapshot(admin) {
  const ledgerExists = await admin.query(
    'SELECT to_regclass($1) AS relation',
    [ledgerTable],
  );
  const ledger = ledgerExists.rows[0]?.['relation'] === null
    ? { rows: [] }
    : await admin.query(
        `SELECT scope, file, sha256
         FROM ${ledgerTable}
         ORDER BY scope, file`,
      );
  const functions = await admin.query(
    `SELECT proname
     FROM pg_proc
     JOIN pg_namespace ON pg_namespace.oid = pg_proc.pronamespace
     WHERE pg_namespace.nspname = 'public'
       AND proname = ANY($1::text[])`,
    [[
      'probe_token_broker_kek_references',
      'prune_broker_expired_consents',
      'has_broker_expired_consents',
    ]],
  );
  const inherited = await admin.query(
    `SELECT inherited.rolname
     FROM pg_roles AS inherited
     WHERE pg_has_role('token_broker', inherited.oid, 'MEMBER')
       AND inherited.rolname <> 'token_broker'
       AND EXISTS (
         SELECT 1
         FROM unnest($1::text[]) AS relation(name)
         WHERE
           has_table_privilege(inherited.rolname, relation.name, 'SELECT') OR
           has_table_privilege(inherited.rolname, relation.name, 'INSERT') OR
           has_table_privilege(inherited.rolname, relation.name, 'UPDATE') OR
           has_table_privilege(inherited.rolname, relation.name, 'DELETE')
       )`,
    [custodyRelations],
  );
  const appRole = await roleSnapshot(admin, 'app_runtime');
  const brokerRole = await roleSnapshot(admin, 'token_broker');
  return {
    mode: 'custody',
    relations: await relationSnapshot(admin),
    migrationLedger: ledger.rows.map(row =>
      `${row['scope']}/${row['file']}`,
    ),
    migrationChecksums: Object.fromEntries(ledger.rows.map(row => [
      `${row['scope']}/${row['file']}`,
      row['sha256'],
    ])),
    roles: {
      app_runtime: appRole,
      token_broker: brokerRole,
    },
    grants: {
      app_runtime: appRole === undefined
        ? {}
        : await grantSnapshot(admin, 'app_runtime'),
      token_broker: brokerRole === undefined
        ? {}
        : await grantSnapshot(admin, 'token_broker'),
    },
    inheritedPrivilegeRoles: inherited.rows.map(row =>
      String(row['rolname']),
    ),
    functions: functions.rows.map(row => String(row['proname'])),
  };
}

function roleIsSafe(role) {
  return role?.exists === true &&
    role.superuser !== true &&
    role.bypassRls !== true &&
    role.createDb !== true &&
    role.createRole !== true &&
    role.replication !== true &&
    role.inherit !== true &&
    role.canLogin === true;
}

/**
 * Validates one secret-free PostgreSQL preflight snapshot.
 *
 * @returns {readonly string[]} Actionable diagnostics; an empty array is healthy.
 */
export function validateTokenBrokerPostgresSnapshot(snapshot) {
  const diagnostics = [];
  for (const role of ['app_runtime', 'token_broker']) {
    if (!roleIsSafe(snapshot.roles?.[role])) {
      diagnostics.push(
        `role ${role} is missing or privileged; rerun packages/storage-postgres/migrations/001_roles_and_extensions.sql`,
      );
    }
  }
  if (snapshot.inheritedPrivilegeRoles?.length > 0) {
    diagnostics.push(
      'role token_broker has inherited custody privileges; revoke the listed membership before startup',
    );
  }
  if (snapshot.mode === 'storage-only') {
    for (const relation of custodyRelations) {
      if (snapshot.relations?.[relation]?.exists === true) {
        diagnostics.push(
          `relation ${relation} exists in storage-only mode; use a fresh database and apply only packages/storage-postgres/migrations`,
        );
      }
    }
    return diagnostics;
  }
  for (const relation of custodyRelations) {
    const state = snapshot.relations?.[relation];
    if (state?.exists !== true) {
      diagnostics.push(
        `relation ${relation} is missing; apply apps/token-broker/migrations`,
      );
      continue;
    }
    if (state.rls !== true || state.forcedRls !== true) {
      diagnostics.push(
        `relation ${relation} must enable and force RLS; reapply the owning migration`,
      );
    }
  }
  for (const scope of ['storage', 'custody']) {
    if (!snapshot.migrationLedger?.some(entry => entry.startsWith(`${scope}/`))) {
      diagnostics.push(
        `migration ledger is missing ${scope}; run broker:db-preflight -- --mode=${snapshot.mode} --apply`,
      );
    }
  }
  for (const relation of custodyRelations) {
    const appGrant = snapshot.grants?.app_runtime?.[relation] ?? [];
    if (appGrant.length > 0) {
      diagnostics.push(
        `role app_runtime has forbidden ${appGrant.join(',')} on ${relation}; revoke it with the ownership migration`,
      );
    }
  }
  for (const [relation, expected] of Object.entries(exactBrokerGrantMatrix)) {
    const brokerGrant = snapshot.grants?.token_broker?.[relation] ?? [];
    const missing = expected.filter(value => !brokerGrant.includes(value));
    const extra = brokerGrant.filter(value => !expected.includes(value));
    if (missing.length > 0 || extra.length > 0) {
      diagnostics.push(
        `role token_broker has an invalid ${brokerGrant.join(',') || 'empty'} grant on ${relation}; expected ${expected.join(',')}; apply apps/token-broker/migrations`,
      );
    }
  }
  for (const required of [
    'probe_token_broker_kek_references',
    'prune_broker_expired_consents',
    'has_broker_expired_consents',
  ]) {
    if (!snapshot.functions?.includes(required)) {
      diagnostics.push(
        `function ${required} is missing; apply the migration that owns this broker lifecycle function`,
      );
    }
  }
  return Object.freeze(diagnostics);
}

/**
 * Runs an explicit PostgreSQL migration and role preflight.
 *
 * @returns {Promise<void>}
 */
export async function runTokenBrokerPostgresPreflight(options) {
  const adminUrl = parseConnectionReference(
    options.adminUrl,
    undefined,
    'TOKEN_BROKER_PREFLIGHT_ADMIN_URL',
  );
  const appUrl = parseConnectionReference(
    options.appUrl,
    'app_runtime',
    'TOKEN_BROKER_PREFLIGHT_APP_URL',
  );
  const brokerUrl = parseConnectionReference(
    options.brokerUrl,
    'token_broker',
    'TOKEN_BROKER_PREFLIGHT_BROKER_URL',
  );
  if (options.mode !== 'storage-only' && options.mode !== 'custody') {
    throw preflightError('mode must be storage-only or custody');
  }
  const admin = new pg.Pool({ connectionString: adminUrl });
  try {
    if (options.apply === true) {
      await applyDirectory(admin, storageMigrations, 'storage');
      if (options.mode === 'custody') {
        await applyDirectory(admin, custodyMigrations, 'custody');
      }
    }
    const snapshot = await readSnapshot(admin);
    snapshot.mode = options.mode;
    for (const [url, expectedRole] of [
      [appUrl, 'app_runtime'],
      [brokerUrl, 'token_broker'],
    ]) {
      const pool = new pg.Pool({ connectionString: url });
      try {
        const result = await pool.query('SELECT current_user AS role');
        if (result.rows[0]?.['role'] !== expectedRole) {
          throw preflightError(
            `connection role ${expectedRole} is not exact`,
          );
        }
      } finally {
        await pool.end();
      }
    }
    const diagnostics = validateTokenBrokerPostgresSnapshot(snapshot);
    if (diagnostics.length > 0) {
      throw preflightError(diagnostics.join('; '));
    }
  } finally {
    await admin.end();
  }
}

function cliOptions(argv) {
  const modeArgument = argv.find(argument => argument.startsWith('--mode='));
  return {
    adminUrl:
      process.env['TOKEN_BROKER_PREFLIGHT_ADMIN_URL'] ??
      process.env['PG_TEST_ADMIN_URL'],
    appUrl:
      process.env['TOKEN_BROKER_PREFLIGHT_APP_URL'] ??
      process.env['PG_TEST_APP_URL'],
    brokerUrl:
      process.env['TOKEN_BROKER_PREFLIGHT_BROKER_URL'] ??
      process.env['PG_TEST_BROKER_URL'],
    mode: modeArgument?.slice('--mode='.length) ?? 'custody',
    apply: argv.includes('--apply'),
  };
}

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : undefined;
if (invokedPath === import.meta.url) {
  try {
    await runTokenBrokerPostgresPreflight(cliOptions(process.argv.slice(2)));
    console.log('TOKEN_BROKER_PG_PREFLIGHT: custody role and migration checks passed');
  } catch (error) {
    const diagnostic = error instanceof Error
      ? error.message
      : 'preflight failed';
    console.error(diagnostic.replace(/postgres(?:ql)?:\/\/[^\s;]+/gu, '[REDACTED]'));
    process.exitCode = 1;
  }
}
