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
import {
  SanitizedBrokerError,
  type BrokerClock,
  type BrokerInternalDiagnostic,
  type KeyHealth,
  type KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import {
  appendBrokerDiagnostic,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';

/** Frozen startup ceiling and operator policy for historical KEK recovery. */
export interface TokenBrokerKekStartupProbeOptions {
  readonly pool: PgPool;
  readonly keyProvider: KeyProtectionProvider;
  readonly activeKekId: string;
  readonly allowedKekIds: ReadonlySet<string>;
  readonly maxStartupKekProbes: number;
  readonly pitrRetentionDays: number;
  readonly clock: BrokerClock;
  readonly auditLogSink: AuditLogSink;
}

interface KeyRow extends Record<string, unknown> {
  readonly kek_id: string;
  readonly kek_version: string;
}

function invalidConfig(): never {
  throw new SanitizedBrokerError('TOKEN_BROKER_KMS_STARTUP_CONFIG_INVALID');
}

function validateConfig(options: TokenBrokerKekStartupProbeOptions): void {
  if (
    !options.activeKekId ||
    options.activeKekId !== options.activeKekId.trim() ||
    !options.allowedKekIds.has(options.activeKekId) ||
    [...options.allowedKekIds].some(value =>
      !value || value !== value.trim()) ||
    !Number.isSafeInteger(options.maxStartupKekProbes) ||
    options.maxStartupKekProbes < 1 ||
    options.maxStartupKekProbes > 128 ||
    !Number.isSafeInteger(options.pitrRetentionDays) ||
    options.pitrRetentionDays < 1
  ) {
    invalidConfig();
  }
}

function parseRows(rows: KeyRow[]): readonly KeyRow[] {
  return rows.map(row => {
    if (
      !row ||
      typeof row.kek_id !== 'string' ||
      !row.kek_id ||
      row.kek_id !== row.kek_id.trim() ||
      typeof row.kek_version !== 'string' ||
      !row.kek_version ||
      row.kek_version !== row.kek_version.trim()
    ) {
      invalidConfig();
    }
    return Object.freeze({
      kek_id: row.kek_id,
      kek_version: row.kek_version,
    });
  });
}

async function fail(
  options: TokenBrokerKekStartupProbeOptions,
  diagnostic: BrokerInternalDiagnostic,
): Promise<never> {
  await appendBrokerDiagnostic({
    auditLogSink: options.auditLogSink,
    clock: options.clock,
    tenantRef: createTenantRef('token-broker:startup'),
    diagnostic,
  });
  throw new SanitizedBrokerError('TOKEN_BROKER_KMS_HEALTH_INVALID');
}

function validIsoDate(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return invalidConfig();
  return time;
}

async function assertHealthy(
  health: KeyHealth,
  expectedKekId: string,
  expectedKekVersion: string | undefined,
  options: TokenBrokerKekStartupProbeOptions,
): Promise<void> {
  if (
    health.kekId !== expectedKekId ||
    (expectedKekVersion !== undefined &&
      health.kekVersion !== expectedKekVersion) ||
    !health.kekVersion ||
    !health.enabled
  ) {
    await fail(options, 'kms_health_invalid');
  }
  const horizon =
    options.clock.now().getTime() +
    options.pitrRetentionDays * 24 * 60 * 60 * 1000;
  const scheduledDeletion = validIsoDate(health.scheduledDeletionAtUtc);
  const deletionWindowEnd = validIsoDate(health.deletionWindowEndsAtUtc);
  if (
    (scheduledDeletion !== undefined && scheduledDeletion < horizon) ||
    (deletionWindowEnd !== undefined && deletionWindowEnd < horizon)
  ) {
    await fail(options, 'kms_deletion_window_invalid');
  }
  if (
    scheduledDeletion !== undefined &&
    deletionWindowEnd !== undefined &&
    deletionWindowEnd < scheduledDeletion
  ) {
    await fail(options, 'kms_deletion_window_invalid');
  }
}

/** Probes active and every persisted historical KEK before broker readiness. */
export async function probeTokenBrokerKekHealth(
  options: TokenBrokerKekStartupProbeOptions,
): Promise<void> {
  try {
    validateConfig(options);
  } catch {
    return await fail(options, 'kms_health_invalid');
  }
  const result = await options.pool.query<KeyRow>(
    `SELECT kek_id, kek_version
     FROM public.probe_token_broker_kek_references($1)
     ORDER BY kek_id, kek_version
     `,
    [options.maxStartupKekProbes + 1],
  );
  let rows: readonly KeyRow[];
  try {
    rows = parseRows(result.rows);
  } catch {
    return await fail(options, 'kms_health_invalid');
  }
  if (rows.length > options.maxStartupKekProbes) {
    await fail(options, 'kms_health_invalid');
  }
  if (rows.some(row => !options.allowedKekIds.has(row.kek_id))) {
    await fail(options, 'kms_health_invalid');
  }

  const active = await options.keyProvider.getKeyHealth({
    kekId: options.activeKekId,
  });
  await assertHealthy(
    active,
    options.activeKekId,
    undefined,
    options,
  );
  for (const row of rows) {
    if (
      row.kek_id === active.kekId &&
      row.kek_version === active.kekVersion
    ) {
      continue;
    }
    const historical = await options.keyProvider.getKeyHealth({
      kekId: row.kek_id,
      kekVersion: row.kek_version,
    });
    await assertHealthy(
      historical,
      row.kek_id,
      row.kek_version,
      options,
    );
  }
}
