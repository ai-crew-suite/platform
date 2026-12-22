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
import type { PgPool } from '@ai-crew-suite/storage-postgres';

const invalidPrivileges = 'TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID';

/**
 * Fails closed unless the broker connects with the isolated P6 grant matrix.
 *
 * @throws `TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID` without database details.
 */
export async function verifyTokenBrokerDatabasePrivileges(
  pool: PgPool,
): Promise<void> {
  try {
    const result = await pool.query<{ readonly valid: boolean }>(`
      WITH required_relations (name) AS (
        VALUES
          ('public.connections'),
          ('public.oauth_consents'),
          ('public.credential_payloads'),
          ('public.connector_generation_fences'),
          ('public.credential_refresh_lease'),
          ('public.pending_connection_revocations'),
          ('public.broker_admin_approval_artifacts')
      ),
      custody_relations (name) AS (
        VALUES
          ('public.credential_payloads'),
          ('public.connector_generation_fences'),
          ('public.credential_refresh_lease')
      ),
      application_forbidden_relations (name) AS (
        VALUES
          ('public.credential_payloads'),
          ('public.connector_generation_fences'),
          ('public.credential_refresh_lease'),
          ('public.pending_connection_revocations'),
          ('public.broker_admin_approval_artifacts')
      ),
      forbidden_roles (name) AS (
        VALUES
          ('app_runtime'),
          ('platform_backend'),
          ('execution_worker')
      ),
      current_role_attributes AS (
        SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole,
               rolreplication, rolinherit, rolcanlogin
        FROM pg_roles
        WHERE rolname = current_user
      )
      SELECT (
        current_user = 'token_broker'
        AND (SELECT NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb
                    AND NOT rolcreaterole AND NOT rolreplication
                    AND NOT rolinherit AND rolcanlogin
             FROM current_role_attributes)
        AND NOT EXISTS (
          SELECT 1
          FROM pg_roles AS inherited
          CROSS JOIN custody_relations
          WHERE inherited.rolname <> current_user
            AND pg_has_role(current_user, inherited.oid, 'MEMBER')
            AND (
              has_table_privilege(
                inherited.rolname, custody_relations.name, 'SELECT'
              )
              OR has_table_privilege(
                inherited.rolname, custody_relations.name, 'INSERT'
              )
              OR has_table_privilege(
                inherited.rolname, custody_relations.name, 'UPDATE'
              )
              OR has_table_privilege(
                inherited.rolname, custody_relations.name, 'DELETE'
              )
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM required_relations
          WHERE to_regclass(name) IS NULL
        )
        AND NOT EXISTS (
          SELECT 1
          FROM required_relations
          JOIN pg_class ON pg_class.oid = to_regclass(name)
          WHERE NOT pg_class.relrowsecurity
             OR NOT pg_class.relforcerowsecurity
        )
        AND NOT EXISTS (
          SELECT 1
          FROM custody_relations
          WHERE NOT has_table_privilege(
                  current_user, custody_relations.name, 'SELECT'
                )
             OR NOT has_table_privilege(
                  current_user, custody_relations.name, 'INSERT'
                )
             OR NOT has_table_privilege(
                  current_user, custody_relations.name, 'UPDATE'
                )
             OR NOT has_table_privilege(
                  current_user, custody_relations.name, 'DELETE'
                )
        )
        AND has_table_privilege(current_user, 'public.connections', 'SELECT')
        AND has_table_privilege(current_user, 'public.connections', 'INSERT')
        AND has_table_privilege(current_user, 'public.connections', 'UPDATE')
        AND has_table_privilege(
          current_user, 'public.connections', 'DELETE'
        )
        AND has_table_privilege(current_user, 'public.runs', 'SELECT')
        AND NOT has_table_privilege(current_user, 'public.runs', 'INSERT')
        AND NOT has_table_privilege(current_user, 'public.runs', 'UPDATE')
        AND NOT has_table_privilege(current_user, 'public.runs', 'DELETE')
        AND has_table_privilege(
          current_user, 'public.oauth_consents', 'SELECT'
        )
        AND NOT has_table_privilege(
          current_user, 'public.oauth_consents', 'INSERT'
        )
        AND NOT has_table_privilege(
          current_user, 'public.oauth_consents', 'UPDATE'
        )
        AND NOT has_table_privilege(
          current_user, 'public.oauth_consents', 'DELETE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents', 'status', 'UPDATE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents',
          'claim_lease_expires_at_utc', 'UPDATE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents',
          'completed_at_utc', 'UPDATE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents',
          'resulting_connection_id', 'UPDATE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents',
          'failure_code', 'UPDATE'
        )
        AND has_column_privilege(
          current_user, 'public.oauth_consents',
          'code_verifier_ciphertext', 'UPDATE'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM (
            VALUES
              ('tenant_id'),
              ('principal_id'),
              ('consent_id'),
              ('connector_id'),
              ('connector_revision_digest'),
              ('requested_scopes'),
              ('state_hash'),
              ('redirect_uri'),
              ('expires_at_utc'),
              ('provider_account_id'),
              ('created_at_utc')
          ) AS immutable_oauth_columns(name)
          WHERE has_column_privilege(
            current_user,
            'public.oauth_consents',
            immutable_oauth_columns.name,
            'UPDATE'
          )
        )
        AND has_table_privilege(
          current_user,
          'public.pending_connection_revocations',
          'SELECT'
        )
        AND has_table_privilege(
          current_user,
          'public.pending_connection_revocations',
          'INSERT'
        )
        AND has_table_privilege(
          current_user,
          'public.pending_connection_revocations',
          'UPDATE'
        )
        AND has_table_privilege(
          current_user,
          'public.pending_connection_revocations',
          'DELETE'
        )
        AND has_table_privilege(
          current_user,
          'public.broker_admin_approval_artifacts',
          'SELECT'
        )
        AND has_table_privilege(
          current_user,
          'public.broker_admin_approval_artifacts',
          'INSERT'
        )
        AND has_table_privilege(
          current_user,
          'public.broker_admin_approval_artifacts',
          'UPDATE'
        )
        AND NOT has_table_privilege(
          current_user,
          'public.broker_admin_approval_artifacts',
          'DELETE'
        )
        AND has_column_privilege(
          current_user,
          'public.connections',
          'last_used_at_utc',
          'SELECT'
        )
        AND has_column_privilege(
          current_user,
          'public.connections',
          'last_used_at_utc',
          'UPDATE'
        )
        AND has_column_privilege(
          current_user,
          'public.credential_payloads',
          'last_rewrapped_at_utc',
          'SELECT'
        )
        AND has_column_privilege(
          current_user,
          'public.credential_payloads',
          'last_rewrapped_at_utc',
          'UPDATE'
        )
        AND has_table_privilege(current_user, 'public.audit_log', 'SELECT')
        AND has_table_privilege(current_user, 'public.audit_log', 'INSERT')
        AND NOT has_table_privilege(current_user, 'public.audit_log', 'UPDATE')
        AND NOT has_table_privilege(current_user, 'public.audit_log', 'DELETE')
        AND NOT EXISTS (
          SELECT 1
          FROM forbidden_roles
          CROSS JOIN application_forbidden_relations
          WHERE to_regrole(forbidden_roles.name) IS NOT NULL
            AND (
              has_table_privilege(
                forbidden_roles.name,
                application_forbidden_relations.name,
                'SELECT'
              )
              OR has_table_privilege(
                forbidden_roles.name,
                application_forbidden_relations.name,
                'INSERT'
              )
              OR has_table_privilege(
                forbidden_roles.name,
                application_forbidden_relations.name,
                'UPDATE'
              )
              OR has_table_privilege(
                forbidden_roles.name,
                application_forbidden_relations.name,
                'DELETE'
              )
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM forbidden_roles
          CROSS JOIN pg_roles AS member
          CROSS JOIN pg_roles AS inherited
          CROSS JOIN application_forbidden_relations
          WHERE member.rolname = forbidden_roles.name
            AND inherited.rolname <> forbidden_roles.name
            AND pg_has_role(member.oid, inherited.oid, 'MEMBER')
            AND (
              has_table_privilege(
                inherited.rolname,
                application_forbidden_relations.name,
                'SELECT'
              )
              OR has_table_privilege(
                inherited.rolname,
                application_forbidden_relations.name,
                'INSERT'
              )
              OR has_table_privilege(
                inherited.rolname,
                application_forbidden_relations.name,
                'UPDATE'
              )
              OR has_table_privilege(
                inherited.rolname,
                application_forbidden_relations.name,
                'DELETE'
              )
            )
        )
      ) AS valid
    `);
    if (result.rows[0]?.valid !== true) throw new Error(invalidPrivileges);
  } catch {
    throw new Error(invalidPrivileges);
  }
}
