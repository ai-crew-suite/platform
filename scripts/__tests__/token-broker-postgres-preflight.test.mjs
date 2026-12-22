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
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateTokenBrokerPostgresSnapshot,
} from '../token-broker-postgres-preflight.mjs';

const custodyRelations = [
  'public.credential_payloads',
  'public.connector_generation_fences',
  'public.credential_refresh_lease',
  'public.pending_connection_revocations',
  'public.broker_admin_approval_artifacts',
];
const readWriteRelations = [
  'public.connections',
  ...custodyRelations,
  'public.runs',
  'public.oauth_consents',
  'public.audit_log',
];
const safeRole = {
  exists: true,
  superuser: false,
  bypassRls: false,
  createDb: false,
  createRole: false,
  replication: false,
  inherit: false,
  canLogin: true,
};
function healthySnapshot() {
  return {
    mode: 'custody',
    relations: Object.fromEntries(custodyRelations.map(name => [
      name,
      { exists: true, rls: true, forcedRls: true },
    ])),
    migrationLedger: ['storage/001_roles_and_extensions.sql', 'custody/001_broker_custody.sql'],
    migrationChecksums: {},
    roles: {
      app_runtime: { ...safeRole },
      token_broker: { ...safeRole },
    },
    grants: {
      app_runtime: Object.fromEntries(custodyRelations.map(name => [name, []])),
      token_broker: Object.fromEntries(readWriteRelations.map(name => [
        name,
        name === 'public.broker_admin_approval_artifacts'
          ? ['SELECT', 'INSERT', 'UPDATE']
          : name === 'public.runs' || name === 'public.oauth_consents'
            ? ['SELECT']
            : name === 'public.audit_log'
              ? ['SELECT', 'INSERT']
              : ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
      ])),
    },
    inheritedPrivilegeRoles: [],
    functions: [
      'probe_token_broker_kek_references',
      'prune_broker_expired_consents',
      'has_broker_expired_consents',
    ],
  };
}

describe('token broker PostgreSQL preflight validation', () => {
  it('accepts the healthy two-role state', () => {
    expect(validateTokenBrokerPostgresSnapshot(healthySnapshot())).toEqual([]);
  });

  it.each(['app_runtime', 'token_broker'])(
    'rejects missing %s',
    role => {
      const snapshot = healthySnapshot();
      snapshot.roles[role] = undefined;
      expect(validateTokenBrokerPostgresSnapshot(snapshot).join(' '))
        .toContain(`role ${role}`);
    },
  );

  it('rejects mis-scoped custody grants and inherited privilege', () => {
    const snapshot = healthySnapshot();
    snapshot.grants.app_runtime['public.credential_payloads'] = ['SELECT'];
    snapshot.inheritedPrivilegeRoles = ['privileged_parent'];
    const diagnostics = validateTokenBrokerPostgresSnapshot(snapshot).join(' ');
    expect(diagnostics).toContain('app_runtime has forbidden SELECT');
    expect(diagnostics).toContain('inherited custody privileges');
  });

  it('rejects missing migration, disabled RLS, and missing function', () => {
    const snapshot = healthySnapshot();
    snapshot.migrationLedger = ['storage/001_roles_and_extensions.sql'];
    snapshot.relations['public.credential_payloads'].forcedRls = false;
    snapshot.functions = snapshot.functions.filter(
      name => name !== 'prune_broker_expired_consents',
    );
    const diagnostics = validateTokenBrokerPostgresSnapshot(snapshot).join(' ');
    expect(diagnostics).toContain('ledger is missing custody');
    expect(diagnostics).toContain('enable and force RLS');
    expect(diagnostics).toContain('prune_broker_expired_consents');
  });

  it('rejects broker migrations in storage-only mode', () => {
    const snapshot = healthySnapshot();
    snapshot.mode = 'storage-only';
    expect(validateTokenBrokerPostgresSnapshot(snapshot).join(' '))
      .toContain('storage-only mode');
  });

  it('accepts a storage-only snapshot without custody relations', () => {
    const snapshot = healthySnapshot();
    snapshot.mode = 'storage-only';
    for (const relation of custodyRelations) {
      snapshot.relations[relation] = {
        exists: false,
        rls: false,
        forcedRls: false,
      };
    }
    expect(validateTokenBrokerPostgresSnapshot(snapshot)).toEqual([]);
  });

  it('emits remediation without credential-bearing URL material', () => {
    const result = spawnSync(process.execPath, [
      'scripts/token-broker-postgres-preflight.mjs',
    ], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      encoding: 'utf8',
      env: {
        ...process.env,
        TOKEN_BROKER_PREFLIGHT_ADMIN_URL:
          'postgres://postgres:password@localhost/default',
        TOKEN_BROKER_PREFLIGHT_APP_URL:
          'postgres://app_runtime:password@localhost/default',
        TOKEN_BROKER_PREFLIGHT_BROKER_URL:
          'postgres://token_broker:password@localhost/default',
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status).toBe(1);
    expect(output).toContain('ambiguous default credential');
    expect(output).not.toContain(':password@');
  });
});
