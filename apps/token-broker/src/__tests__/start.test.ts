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

const dialectIds = [
  'rfc6749-oidc',
  'github-oauth2',
  'google-oidc',
  'microsoft-entra-oidc',
  'slack-oauth2-v2',
  'atlassian-oauth2-3lo',
];

function stubProviderEnvironment(dialectId = 'rfc6749-oidc'): void {
  vi.stubEnv('TOKEN_BROKER_PROVIDER_INSTANCES_JSON', JSON.stringify([{
    configKind: 'broker-oauth2',
    providerInstanceId: 'provider-1',
    displayName: 'Provider One',
    dialectId,
    providerType: 'oauth2',
    clientId: 'client-1',
    authorizationUrl: 'https://issuer.test/authorize',
    issuer: 'https://issuer.test',
    redirectUri: 'https://broker.test/oauth/callback/',
    tokenUrl: 'https://issuer.test/token',
    revocationUrl: 'https://issuer.test/revoke',
    jwksUrl: 'https://issuer.test/jwks',
    accountDiscovery: { mode: 'none' },
    clientSecretRef: 'provider/secret',
    defaultScopes: ['read'],
    allowedScopes: ['read'],
    allowedApiOrigins: ['https://issuer.test'],
    pkceMethod: 'S256',
  }]));
  vi.stubEnv(
    'TOKEN_BROKER_OAUTH2_CLIENT_SECRETS_JSON',
    JSON.stringify({ 'provider/secret': 'STARTUP-SECRET-CANARY' }),
  );
}

function stubBaseEnvironment(): void {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('TOKEN_BROKER_DATABASE_URL', 'postgres://localhost/broker');
  vi.stubEnv('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN', 'internal-token');
  vi.stubEnv('TOKEN_BROKER_BREAK_GLASS_TOKEN', 'admin-token');
  vi.stubEnv('TOKEN_BROKER_KEY_ID', 'development-kek');
  vi.stubEnv(
    'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64',
    Buffer.alloc(32, 7).toString('base64'),
  );
  vi.stubEnv('TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION', 'startup-v1');
  vi.stubEnv(
    'TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64',
    Buffer.alloc(32, 9).toString('base64'),
  );
  stubProviderEnvironment();
}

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
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_PORT', '7010');
    vi.stubEnv('TOKEN_BROKER_EXPIRY_SKEW_SECONDS', '45');
    vi.stubEnv('TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES', '7');
    vi.stubEnv('TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS', '19');
    vi.stubEnv('TOKEN_BROKER_OAUTH_CLAIM_LEASE_MS', '120000');
    mocks.query.mockImplementation(async (query: string) => {
      if (
        query.includes('probe_token_broker_kek_references')
      ) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [{ valid: true }],
        rowCount: 1,
      };
    });
    mocks.start.mockResolvedValue({ close: vi.fn() });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await import('../start.js');

    expect(mocks.query).toHaveBeenCalledWith(
      expect.stringContaining('has_table_privilege'),
    );
    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({
      host: '127.0.0.1',
      config: expect.objectContaining({ port: 7010 }),
      credentialStore: expect.anything(),
      oauthConsentFlowStore: expect.anything(),
      keyProtectionProvider: expect.anything(),
      runtimeOptions: expect.objectContaining({
        expirySkewSeconds: 45,
        custodyMode: 'kms-envelope-custody',
      }),
      routePolicy: expect.objectContaining({
        maxConcurrentExchanges: 7,
        uniformDenialFloorMs: 19,
        oauthClaimLeaseMs: 120000,
        auditHmac: expect.objectContaining({
          keyVersion: 'startup-v1',
        }),
      }),
    }));
    const composition = mocks.start.mock.calls[0]?.[0]?.runtimeOptions;
    expect(composition).toBeDefined();
    if (composition === undefined) {
      throw new Error('expected broker composition');
    }
    expect(composition.providerInstances.oauth2Instances()).toHaveLength(1);
    expect(composition.providers.resolve('oauth2')).toMatchObject({
      providerType: 'oauth2',
      managesUpstreamOperations: true,
    });
    const routePolicy = mocks.start.mock.calls[0]?.[0]?.routePolicy;
    expect(routePolicy?.auditHmac.key).toBeInstanceOf(Uint8Array);

  });

  it('accepts the explicit container bind only with container configuration', async () => {
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_HOST', '0.0.0.0');
    vi.stubEnv('TOKEN_BROKER_CONTAINER', 'true');
    vi.stubEnv('TOKEN_BROKER_PORT', '8085');
    mocks.query.mockImplementation(async (query: string) => {
      if (query.includes('probe_token_broker_kek_references')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ valid: true }], rowCount: 1 };
    });
    mocks.start.mockResolvedValue({ close: vi.fn() });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    await import('../start.js');

    expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({
      host: '0.0.0.0',
      config: expect.objectContaining({ port: 8085 }),
      readiness: {
        databaseRolePreflightComplete: true,
        kmsStartupProbeComplete: true,
      },
    }));
  });

  it.each([
      ['TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES', '0'],
      ['TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES', '1025'],
      ['TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES', '+64'],
      ['TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS', '4'],
      ['TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS', '501'],
      ['TOKEN_BROKER_OAUTH_CLAIM_LEASE_MS', '0'],
      ['TOKEN_BROKER_OAUTH_CLAIM_LEASE_MS', '300001'],
  ])('rejects invalid %s before database I/O', async (name, value) => {
    stubBaseEnvironment();
    vi.stubEnv(name, value);
    await expect(import('../start.js')).rejects.toThrow(name);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects noncanonical audit key material without echoing it', async () => {
    stubBaseEnvironment();
    const canary = `${Buffer.alloc(32, 11).toString('base64')}=`;
    vi.stubEnv('TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64', canary);
    let diagnostic = '';
    try {
      await import('../start.js');
    } catch (error) {
      diagnostic = String(error);
    }
    expect(diagnostic).toContain(
      'TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64',
    );
    expect(diagnostic).not.toContain(canary);
    expect(mocks.query).not.toHaveBeenCalled();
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
    stubBaseEnvironment();
    mocks.query.mockResolvedValue({ rows: [{ valid: false }] });
    mocks.end.mockResolvedValue(undefined);

    await expect(import('../start.js')).rejects.toThrow(
      'TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID',
    );
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.end).toHaveBeenCalled();
  });

  it('rejects invalid transaction timeouts before database I/O', async () => {
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_DB_LOCK_TIMEOUT_MS', '2.5');
    await expect(import('../start.js')).rejects.toThrow(
      'TOKEN_BROKER_DB_LOCK_TIMEOUT_MS must be a positive integer',
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects malformed provider JSON before database I/O', async () => {
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_PROVIDER_INSTANCES_JSON', '{invalid');
    await expect(import('../start.js')).rejects.toThrow(
      'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID',
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects an empty provider registry before database I/O', async () => {
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_PROVIDER_INSTANCES_JSON', '[]');
    await expect(import('../start.js')).rejects.toThrow(
      'PROVIDER_INSTANCES',
    );
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('rejects a wildcard bind outside explicit container configuration', async () => {
    stubBaseEnvironment();
    vi.stubEnv('TOKEN_BROKER_HOST', '0.0.0.0');
    await expect(import('../start.js')).rejects.toThrow(
      'TOKEN_BROKER_HOST',
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects a missing or unused client-secret reference', async () => {
    stubBaseEnvironment();
    vi.stubEnv(
      'TOKEN_BROKER_OAUTH2_CLIENT_SECRETS_JSON',
      JSON.stringify({ 'provider/other': 'secret-canary' }),
    );
    await expect(import('../start.js')).rejects.toThrow(
      'SECRET_REFERENCE',
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(dialectIds)('starts with the frozen %s preset', async dialectId => {
    stubBaseEnvironment();
    stubProviderEnvironment(dialectId);
    mocks.query.mockImplementation(async (query: string) => {
      if (query.includes('probe_token_broker_kek_references')) {
        return { rows: [], rowCount: 0 };
      }
      return {
        rows: [{ valid: true }],
        rowCount: 1,
      };
    });
    mocks.start.mockResolvedValue({ close: vi.fn() });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await import('../start.js');
    expect(mocks.start).toHaveBeenCalled();
  });

  it('rejects an unknown dialect before database I/O', async () => {
    stubBaseEnvironment();
    const raw: unknown = JSON.parse(
      process.env['TOKEN_BROKER_PROVIDER_INSTANCES_JSON'] ?? '[]',
    );
    if (!Array.isArray(raw) || typeof raw[0] !== 'object' || raw[0] === null) {
      throw new Error('expected provider fixture');
    }
    Reflect.set(raw[0], 'dialectId', 'unknown');
    vi.stubEnv(
      'TOKEN_BROKER_PROVIDER_INSTANCES_JSON',
      JSON.stringify(raw),
    );
    await expect(import('../start.js')).rejects.toMatchObject({
      code: 'provider_configuration_error',
    });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects raw client secrets without echoing them', async () => {
    stubBaseEnvironment();
    const raw: unknown = JSON.parse(
      process.env['TOKEN_BROKER_PROVIDER_INSTANCES_JSON'] ?? '[]',
    );
    if (!Array.isArray(raw) || typeof raw[0] !== 'object' || raw[0] === null) {
      throw new Error('expected provider fixture');
    }
    Reflect.set(raw[0], 'clientSecret', 'RAW-CLIENT-SECRET-CANARY');
    vi.stubEnv(
      'TOKEN_BROKER_PROVIDER_INSTANCES_JSON',
      JSON.stringify(raw),
    );
    let diagnostic = '';
    try {
      await import('../start.js');
      throw new Error('expected startup rejection');
    } catch (error) {
      diagnostic = String(error);
    }
    expect(diagnostic).not.toContain('RAW-CLIENT-SECRET-CANARY');
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
