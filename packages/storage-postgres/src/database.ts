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

/** Minimal query result shape shared by node-postgres Pool and Client. */
export interface PgQueryResult<Row extends Record<string, unknown> = Record<string, unknown>> {
  readonly rows: Row[];
  readonly rowCount: number | null;
}

/** The query surface required from a PostgreSQL connection. */
export interface PgQueryable {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<PgQueryResult<Row>>;
}

/** A checked-out PostgreSQL connection that can be returned to its pool. */
export interface PgClient extends PgQueryable {
  release(): void;
}

/** Pool contract accepted from `pg.Pool` without coupling this package to pg. */
export interface PgPool extends PgQueryable {
  connect(): Promise<PgClient>;
}

/** Transaction-local PostgreSQL timeouts applied to broker tenant work. */
export interface TenantTransactionOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
}

function timeoutMilliseconds(
  name: string,
  value: number | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  if (
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > 600_000
  ) {
    throw new TypeError(`${name} must be an integer from 1 to 600000`);
  }
  return `${value}ms`;
}

/** Runs work with transaction-local tenant scope and explicit rollback. */
export async function inTenantTransaction<T>(
  pool: PgPool,
  tenantRef: string,
  work: (client: PgClient) => Promise<T>,
  options: TenantTransactionOptions = {},
): Promise<T> {
  if (tenantRef.trim().length === 0) {
    throw new TypeError('tenantRef must be a non-empty string');
  }
  const lockTimeout = timeoutMilliseconds(
    'lockTimeoutMs',
    options.lockTimeoutMs,
  );
  const statementTimeout = timeoutMilliseconds(
    'statementTimeoutMs',
    options.statementTimeoutMs,
  );

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true)",
      [tenantRef],
    );
    if (lockTimeout !== undefined) {
      await client.query(
        "SELECT set_config('lock_timeout', $1, true)",
        [lockTimeout],
      );
    }
    if (statementTimeout !== undefined) {
      await client.query(
        "SELECT set_config('statement_timeout', $1, true)",
        [statementTimeout],
      );
    }
    const result = await work(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'PostgreSQL operation and rollback both failed',
        );
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Serializes application data as JSON and rejects non-serializable values. */
export function toJson(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError('Value is not JSON-serializable');
  }
  return serialized;
}

/** Converts node-postgres JSON output to its typed application value. */
export function fromJson<T>(value: unknown): T {
  if (typeof value === 'string') {
    return JSON.parse(value) as T;
  }
  return value as T;
}

/** Normalizes PostgreSQL timestamps to the ISO-8601 contract representation. */
export function toIsoTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** Reads the stable driver error fields used by repository conflict mapping. */
export function postgresError(error: unknown): {
  readonly code?: string;
  readonly message?: string;
} {
  if (typeof error !== 'object' || error === null) {
    return {};
  }
  const fields = error as { readonly code?: unknown; readonly message?: unknown };
  return {
    ...(typeof fields.code === 'string' ? { code: fields.code } : {}),
    ...(typeof fields.message === 'string' ? { message: fields.message } : {}),
  };
}
