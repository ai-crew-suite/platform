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

const invalidPrivileges = 'PLATFORM_BACKEND_DATABASE_PRIVILEGES_INVALID';

/**
 * Fails closed when the effective platform role can reach broker custody.
 *
 * Missing custody relations are valid for external-broker deployments.
 *
 * @throws `PLATFORM_BACKEND_DATABASE_PRIVILEGES_INVALID` without details.
 */
export async function verifyPlatformBackendDatabasePrivileges(
  pool: PgPool,
): Promise<void> {
  try {
    const result = await pool.query<{ readonly valid: boolean }>(`
      WITH custody_relations (name) AS (
        VALUES
          ('public.credential_payloads'),
          ('public.connector_generation_fences'),
          ('public.credential_refresh_lease')
      )
      SELECT (
        (SELECT NOT rolsuper AND NOT rolbypassrls
         FROM pg_roles
         WHERE rolname = current_user)
        AND (
          to_regclass('public.oauth_consents') IS NULL
          OR (
            has_table_privilege(
              current_user, 'public.oauth_consents', 'SELECT'
            )
            AND has_table_privilege(
              current_user, 'public.oauth_consents', 'INSERT'
            )
            AND has_table_privilege(
              current_user, 'public.oauth_consents', 'UPDATE'
            )
            AND NOT has_table_privilege(
              current_user, 'public.oauth_consents', 'DELETE'
            )
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM custody_relations
          WHERE to_regclass(name) IS NOT NULL
            AND (
              has_table_privilege(current_user, name, 'SELECT')
              OR has_table_privilege(current_user, name, 'INSERT')
              OR has_table_privilege(current_user, name, 'UPDATE')
              OR has_table_privilege(current_user, name, 'DELETE')
            )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM pg_roles AS inherited
          CROSS JOIN custody_relations
          WHERE inherited.rolname <> current_user
            AND pg_has_role(current_user, inherited.oid, 'MEMBER')
            AND to_regclass(custody_relations.name) IS NOT NULL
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
      ) AS valid
    `);
    if (result.rows[0]?.valid !== true) throw new Error(invalidPrivileges);
  } catch {
    throw new Error(invalidPrivileges);
  }
}
