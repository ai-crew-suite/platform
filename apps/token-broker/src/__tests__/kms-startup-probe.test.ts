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
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  KeyHealth,
  KeyHealthRequest,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';
import {
  probeTokenBrokerKekHealth,
} from '../kms-startup-probe.js';
import {
  parseTokenBrokerKmsStartupConfig,
} from '../kms-startup-config.js';

class StartupProvider implements KeyProtectionProvider {
  public readonly providerId = 'startup-test';
  public readonly calls: KeyHealthRequest[] = [];
  public disabledVersions = new Set<string>();
  public deletionAt: string | undefined;
  public deletionWindowAt: string | undefined;

  public async wrapKey(_input: WrapKeyInput): Promise<KeyReference> {
    throw new Error('unused');
  }

  public async unwrapKey(_input: UnwrapKeyInput): Promise<Uint8Array> {
    throw new Error('unused');
  }

  public async rewrapKey(_input: RewrapKeyInput): Promise<KeyReference> {
    throw new Error('unused');
  }

  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    this.calls.push({ ...input });
    const version = input.kekVersion ?? 'v2';
    return {
      kekId: input.kekId,
      kekVersion: version,
      enabled: !this.disabledVersions.has(version),
      ...(this.deletionAt === undefined
        ? {}
        : { scheduledDeletionAtUtc: this.deletionAt }),
      ...(this.deletionWindowAt === undefined
        ? {}
        : { deletionWindowEndsAtUtc: this.deletionWindowAt }),
    };
  }
}

const auditEntries: unknown[] = [];
const auditLogSink = {
  async append(entry: unknown) {
    auditEntries.push(entry);
    return { durableRecordedAt: '2026-01-01T00:00:00.000Z' };
  },
};
const clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };

function poolWithRows(
  rows: readonly Readonly<Record<string, unknown>>[],
): {
  readonly pool: pg.Pool;
  readonly query: ReturnType<typeof vi.fn>;
} {
  const pool = new pg.Pool();
  const query = vi.fn(async () => ({
    command: 'SELECT',
    rowCount: rows.length,
    oid: 0,
    fields: [],
    rows: [...rows],
  }));
  Object.defineProperty(pool, 'query', {
    configurable: true,
    value: query,
  });
  return { pool, query };
}

function options(
  pool: pg.Pool,
  provider: StartupProvider,
) {
  return {
    pool,
    keyProvider: provider,
    activeKekId: 'kek-1',
    allowedKekIds: new Set(['kek-1', 'kek-legacy']),
    maxStartupKekProbes: 32,
    pitrRetentionDays: 35,
    clock,
    auditLogSink,
  };
}

afterEach(() => {
  auditEntries.length = 0;
  vi.restoreAllMocks();
});

describe('token broker KEK startup probe', () => {
  it('always probes the active key on an empty database with bounded query', async () => {
    const { pool, query } = poolWithRows([]);
    const provider = new StartupProvider();
    await probeTokenBrokerKekHealth(options(pool, provider));
    expect(provider.calls).toEqual([{ kekId: 'kek-1' }]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'public.probe_token_broker_kek_references($1)',
      ),
      [33],
    );
    await pool.end();
  });

  it('allows max exact historical references without substituting versions', async () => {
    const rows = Array.from({ length: 32 }, (_, index) => ({
      kek_id: 'kek-1',
      kek_version: `v${index + 1}`,
    }));
    const provider = new StartupProvider();
    const { pool } = poolWithRows(rows);
    await probeTokenBrokerKekHealth(options(pool, provider));
    expect(provider.calls).toHaveLength(32);
    expect(provider.calls).toContainEqual({
      kekId: 'kek-1',
      kekVersion: 'v1',
    });
    await pool.end();
  });

  it('fails before KMS for max plus one rows or an unapproved ID', async () => {
    const tooMany = Array.from({ length: 33 }, (_, index) => ({
      kek_id: 'kek-1',
      kek_version: `v${index + 1}`,
    }));
    const firstProvider = new StartupProvider();
    const { pool: tooManyPool } = poolWithRows(tooMany);
    await expect(probeTokenBrokerKekHealth(
      options(tooManyPool, firstProvider),
    )).rejects.toThrow('KMS_HEALTH_INVALID');
    expect(firstProvider.calls).toHaveLength(0);
    await tooManyPool.end();

    const secondProvider = new StartupProvider();
    const { pool: invalidPool } = poolWithRows([{
      kek_id: 'not-approved',
      kek_version: 'v1',
    }]);
    await expect(probeTokenBrokerKekHealth(
      options(invalidPool, secondProvider),
    )).rejects.toThrow('KMS_HEALTH_INVALID');
    expect(secondProvider.calls).toHaveLength(0);
    await invalidPool.end();
  });

  it('fails disabled and deletion windows shorter than PITR retention', async () => {
    const disabledProvider = new StartupProvider();
    disabledProvider.disabledVersions.add('v2');
    const { pool: disabledPool } = poolWithRows([]);
    await expect(probeTokenBrokerKekHealth(
      options(disabledPool, disabledProvider),
    )).rejects.toThrow('KMS_HEALTH_INVALID');
    await disabledPool.end();

    const deletionProvider = new StartupProvider();
    deletionProvider.deletionAt = '2026-02-04T00:00:00.000Z';
    deletionProvider.deletionWindowAt = '2026-02-04T00:00:00.000Z';
    const { pool: deletionPool } = poolWithRows([]);
    await expect(probeTokenBrokerKekHealth(
      options(deletionPool, deletionProvider),
    )).rejects.toThrow('KMS_HEALTH_INVALID');
    await deletionPool.end();
  });

  it('accepts a deletion exactly at the PITR horizon', async () => {
    const provider = new StartupProvider();
    provider.deletionAt = '2026-02-05T00:00:00.000Z';
    provider.deletionWindowAt = '2026-02-05T00:00:00.000Z';
    const { pool } = poolWithRows([]);
    await expect(probeTokenBrokerKekHealth(
      options(pool, provider),
    )).resolves.toBeUndefined();
    await pool.end();
  });
});

describe('token broker KMS startup configuration', () => {
  it('uses the documented P4 defaults and rejects malformed integers', () => {
    const defaults = parseTokenBrokerKmsStartupConfig({
      NODE_ENV: 'development',
      TOKEN_BROKER_KEY_ID: 'kek-1',
    });
    expect(defaults.maxConcurrentKmsOps).toBe(16);
    expect(defaults.maxKmsQueueDepth).toBe(64);
    expect(defaults.maxStartupKekProbes).toBe(32);
    expect(defaults.pitrRetentionDays).toBe(35);
    expect(() => parseTokenBrokerKmsStartupConfig({
      NODE_ENV: 'development',
      TOKEN_BROKER_KEY_ID: 'kek-1',
      TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS: '01',
    })).toThrow('canonical decimal');
  });

  it('keeps historical versions exact per KEK ID', () => {
    const config = parseTokenBrokerKmsStartupConfig({
      NODE_ENV: 'production',
      TOKEN_BROKER_KMS_PROVIDER: 'aws-kms',
      TOKEN_BROKER_KEY_ID: 'kek-active',
      TOKEN_BROKER_KEY_VERSION: 'v2',
      TOKEN_BROKER_ALLOWED_KEK_IDS: 'kek-active,kek-legacy',
      TOKEN_BROKER_KNOWN_KEK_VERSIONS:
        'kek-active=v2;kek-legacy=v1',
    });
    expect(config.knownKekVersions.get('kek-active')?.has('v1'))
      .toBe(false);
    expect(config.knownKekVersions.get('kek-legacy')?.has('v1'))
      .toBe(true);
    expect(config.knownKekVersions.get('kek-legacy')?.has('v2'))
      .toBe(false);
  });
});
