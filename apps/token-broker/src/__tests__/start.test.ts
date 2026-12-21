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
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  end: vi.fn(),
  start: vi.fn(),
  compose: vi.fn(),
}));

vi.mock('pg', () => ({
  default: {
    Pool: class {
      query = mocks.query;
      end = mocks.end;
    },
  },
}));

vi.mock('../main.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../main.js')>();
  return { ...actual, startTokenBroker: mocks.start };
});

vi.mock('@ai-crew-suite/token-broker-runtime', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@ai-crew-suite/token-broker-runtime')>();
  mocks.compose.mockImplementation(actual.createBrokerRuntime);
  return { ...actual, createBrokerRuntime: mocks.compose };
});

describe('local broker bootstrap', () => {
  const sigintListeners = process.listeners('SIGINT');
  const sigtermListeners = process.listeners('SIGTERM');

  afterEach(() => {
    for (const listener of process.listeners('SIGINT')) {
      if (!sigintListeners.includes(listener)) process.removeListener('SIGINT', listener);
    }
    for (const listener of process.listeners('SIGTERM')) {
      if (!sigtermListeners.includes(listener)) process.removeListener('SIGTERM', listener);
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('starts on loopback with a fail-closed composed runtime', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TOKEN_BROKER_DATABASE_URL', 'postgres://localhost/broker');
    vi.stubEnv('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN', 'internal-token');
    vi.stubEnv('TOKEN_BROKER_BREAK_GLASS_TOKEN', 'admin-token');
    vi.stubEnv('TOKEN_BROKER_KEY_ID', 'development-kek');
    vi.stubEnv(
      'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64',
      Buffer.alloc(32, 9).toString('base64'),
    );
    vi.stubEnv('TOKEN_BROKER_PORT', '7010');
    vi.stubEnv(
      'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64',
      Buffer.alloc(32, 7).toString('base64'),
    );
    vi.stubEnv('TOKEN_BROKER_EXPIRY_SKEW_SECONDS', '45');
    mocks.query.mockImplementation(async (query: string) => {
      if (
        query.includes('probe_token_broker_kek_references')
      ) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [{
          broker_role: true,
          runs: true,
          audit: true,
          consent: true,
          connections: true,
          credentials: true,
          fences: true,
          leases: true,
        }],
        rowCount: 1,
      };
    });
    mocks.start.mockResolvedValue({ close: vi.fn() });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await import('../start.js');

    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('has_table_privilege'));
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({
      host: '127.0.0.1',
      config: expect.objectContaining({ port: 7010 }),
      runtime: expect.objectContaining({
        engine: expect.anything(),
        tokenBroker: expect.anything(),
      }),
      credentialStore: expect.anything(),
      keyProtectionProvider: expect.anything(),
    }));
    expect(mocks.compose).toHaveBeenCalledWith(expect.objectContaining({
      expirySkewSeconds: 45,
      custodyMode: 'kms-envelope-custody',
      providerInstances: expect.anything(),
      providers: expect.anything(),
      credentialStore: expect.anything(),
      auditLogSink: expect.anything(),
      keyProtectionProvider: expect.anything(),
      clock: expect.objectContaining({ now: expect.anything() }),
    }));
  });

  it('rejects missing secrets before connecting to the database', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TOKEN_BROKER_DATABASE_URL', 'postgres://localhost/broker');
    vi.stubEnv('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN', '');
    await expect(import('../start.js')).rejects.toThrow(
      'TOKEN_BROKER_INTERNAL_SERVICE_TOKEN is required',
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('refuses to listen when database privileges are missing', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TOKEN_BROKER_DATABASE_URL', 'postgres://localhost/broker');
    vi.stubEnv('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN', 'internal-token');
    vi.stubEnv('TOKEN_BROKER_BREAK_GLASS_TOKEN', 'admin-token');
    vi.stubEnv('TOKEN_BROKER_KEY_ID', 'development-kek');
    vi.stubEnv(
      'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64',
      Buffer.alloc(32, 9).toString('base64'),
    );
    mocks.query.mockResolvedValue({ rows: [{ runs: false }] });
    mocks.end.mockResolvedValue(undefined);

    await expect(import('../start.js')).rejects.toThrow('missing required table privileges');
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.end).toHaveBeenCalled();
  });
});
