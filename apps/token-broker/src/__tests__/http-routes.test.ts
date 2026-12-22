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
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import express from 'express';
import {
  afterEach,
  describe,
  expect,
  it,
} from 'vitest';
import type { OAuthConsentFlowStore } from '@ai-crew-suite/storage-postgres';
import {
  InMemoryBrokerCredentialProviderRegistry,
  LocalNodeCryptoKeyProvider,
  ProviderInstanceRegistry,
  SanitizedBrokerError,
  createBrokerRuntime,
  encryptCredentialPayload,
  type BrokerCredentialProvider,
  type ConnectionStatus,
  type CredentialStore,
  type ProviderGrant,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
  type PrincipalRef,
  type RunRecord,
  type RunStore,
} from '@ai-crew-suite/workflow-core';
import { createTokenBrokerHttpApp } from '../main.js';
import {
  createInternalRouteMiddleware,
  withInternalRoutePermit,
} from '../internal-route-middleware.js';

const fixtures = new URL(
  '../../../../packages/token-broker-client/test-fixtures/v1/',
  import.meta.url,
);
const tenantRef = createTenantRef('tenant-p0');
const principal = {
  kind: 'user',
  entityRef: 'user:default/alice',
} satisfies Extract<PrincipalRef, { readonly kind: 'user' }>;
const clock = { now: () => new Date('2030-01-01T00:00:00.000Z') };

function fixture(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, fixtures), 'utf8'));
}

async function post(
  origin: string,
  path: string,
  body: unknown,
): Promise<{ readonly status: number; readonly body: unknown; readonly cache: string | null }> {
  const response = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer worker-token',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: await response.json(),
    cache: response.headers.get('cache-control'),
  };
}

interface HarnessState {
  status: ConnectionStatus;
  available: boolean;
  revokeOutcome:
    | 'revoked'
    | 'already_revoked'
    | 'unsupported';
  claim:
    | 'claimed'
    | 'in_progress'
    | 'expired'
    | 'failed'
    | 'not_found';
  callbackAccountId: string;
  listDenied: boolean;
  flowStatus: 'pending' | 'completed';
  flowAccountId: string;
}

interface HttpHarness {
  readonly origin: string;
  readonly server: Server;
  readonly state: HarnessState;
}

async function createHarness(options: {
  readonly emptyProviders?: boolean;
  readonly startupReady?: boolean;
} = {}): Promise<HttpHarness> {
  const state: HarnessState = {
    status: 'connected',
    available: true,
    revokeOutcome: 'revoked',
    claim: 'claimed',
    callbackAccountId: 'provider-account-p0',
    listDenied: false,
    flowStatus: 'completed',
    flowAccountId: 'provider-account-p0',
  };
  const auditLogSink: AuditLogSink = {
    append: async entry => ({ durableRecordedAt: entry.occurredAt }),
  };
  const keyProtectionProvider = new LocalNodeCryptoKeyProvider({
    environment: 'test',
    masterKey: Uint8Array.from({ length: 32 }, () => 3),
    kekId: 'fixture-kek',
    keyVersion: 'fixture-v1',
    auditLogSink,
    clock,
  });
  const providerGrant: ProviderGrant = {
    accessToken: 'fixture-exchange-token-01',
    refreshToken: 'fixture-refresh-token-01',
    tokenType: 'Bearer',
    providerAccountId: 'provider-account-p0',
    issuedAt: new Date('2030-01-01T00:00:00.000Z'),
    expiresAt: new Date('2030-01-01T00:05:00.000Z'),
    grantedScopes: ['repo:read'],
  };
  const encrypted = await encryptCredentialPayload({
    payload: providerGrant,
    tenantRef,
    connectionId: 'connection-p0-github',
    principal,
    providerInstanceId: 'github-enterprise',
    generation: 1,
  }, keyProtectionProvider);
  const provider: BrokerCredentialProvider = {
    providerType: 'fixture-provider',
    managesUpstreamOperations: true,
    exchangeCode: async () => ({
      ...providerGrant,
      providerAccountId: state.callbackAccountId,
    }),
    refreshCredential: async () => ({ status: 'rotated', grant: providerGrant }),
    revokeGrant: async () => state.revokeOutcome,
    exchangeIntent: async () => ({
      accessToken: providerGrant.accessToken,
      tokenType: providerGrant.tokenType,
      providerAccountId: providerGrant.providerAccountId,
      issuedAt: providerGrant.issuedAt,
      expiresAt: providerGrant.expiresAt,
      grantedScopes: providerGrant.grantedScopes,
    }),
  };
  const providers = new InMemoryBrokerCredentialProviderRegistry([provider]);
  const providerInstances = new ProviderInstanceRegistry(options.emptyProviders === true ? [] : [{
    configKind: 'broker-oauth2',
    providerInstanceId: 'github-enterprise',
    displayName: 'GitHub Enterprise',
    dialectId: 'rfc6749-oidc',
    providerType: 'fixture-provider',
    clientId: 'fixture-client',
    authorizationUrl: 'https://issuer.github.example/authorize',
    issuer: 'https://issuer.github.example',
    redirectUri:
      'https://backstage.example/api/ai-crew-suite/connections/oauth/callback',
    tokenUrl: 'https://issuer.github.example/token',
    revocationUrl: 'https://issuer.github.example/revoke',
    jwksUrl: 'https://issuer.github.example/jwks',
    accountDiscovery: { mode: 'none' },
    clientSecretRef: 'fixture/secret',
    defaultScopes: ['repo:read'],
    allowedScopes: ['repo:read'],
    allowedApiOrigins: ['https://api.github.example'],
    pkceMethod: 'S256',
  }]);
  const exchangeRun: RunRecord = {
    applicationOwned: {
      runId: 'run-p0-exchange',
      tenantRef,
      principalRef: principal.entityRef,
      admissionIdempotencyKey: 'admission-p0',
      requestPayloadDigest: 'digest-p0',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: principal,
        connectionBindings: [{
          connectionId: 'connection-p0-github',
          providerInstanceId: 'github-enterprise',
          standing: 'user',
        }],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'manifest-p0',
    },
    temporalProjection: { status: 'running', lastEventSeq: 0 },
  };
  const verifyRun: RunRecord = {
    ...exchangeRun,
    applicationOwned: {
      ...exchangeRun.applicationOwned,
      runId: 'run-p0-verify',
    },
  };
  const runStore: RunStore = {
    getRun: async (_candidateTenant, runId) =>
      runId === exchangeRun.applicationOwned.runId
        ? exchangeRun
        : runId === verifyRun.applicationOwned.runId
          ? verifyRun
          : undefined,
    findAdmission: async () => undefined,
    insertAdmission: async (_input) => ({
      outcome: 'created',
      runId: exchangeRun.applicationOwned.runId,
    }),
    transitionDispatch: async () => true,
    reconcileProjection: async update => ({
      outcome: 'updated',
      status: update.status,
    }),
    checkpoint: async (_tenant, runId, name) => ({
      tenantRef,
      runId,
      seq: 1,
      name,
      recordedAt: clock.now().toISOString(),
      schemaVersion: 1,
    }),
  };
  const store: CredentialStore = {
    upsertConnection: async () => ({
      connectionId: 'connection-p0-github',
      generation: 1,
    }),
    listBindingMetadata: async () => state.available ? [{
      connectionId: 'connection-p0-github',
      tenantRef,
      principal,
      providerInstanceId: 'github-enterprise',
      status: state.status,
    }] : [],
    listOwnedConnectionSummaries: async () => {
      if (state.listDenied) {
        throw new SanitizedBrokerError(
          'TOKEN_BROKER_CONNECTION_UNAVAILABLE',
        );
      }
      return state.available ? [{
        connectionId: 'connection-p0-github',
        providerInstanceId: 'github-enterprise',
        principalKind: 'user',
        status: state.status,
        providerAccountId: 'provider-account-p0-long',
        grantedPermissions: ['repo:read'],
        lastUsedAtUtc: '2029-12-31T23:59:00.000Z',
      }] : [];
    },
    getMetadata: async () => state.available ? {
      connectionId: 'connection-p0-github',
      tenantRef,
      principal,
      providerInstanceId: 'github-enterprise',
      providerAccountId: 'provider-account-p0',
      status: state.status,
      generation: 1,
      grantedPermissions: ['repo:read'],
    } : undefined,
    getConnectionMetadataByIdentity: async () => state.available ? {
      connectionId: 'connection-p0-github',
      tenantRef,
      principal,
      providerInstanceId: 'github-enterprise',
      providerAccountId: 'provider-account-p0',
      status: state.status,
      generation: 1,
      grantedPermissions: ['repo:read'],
    } : undefined,
    readSecret: async () =>
      state.available && state.status !== 'revoked' ? encrypted : undefined,
    compareAndSwapSecret: async () => 'ok',
    commitOAuthCallbackCustody: async input => ({
      status: 'committed',
      generation: input.expectedGeneration + 1,
    }),
    commitServiceCredential: async input => ({
      status: 'committed',
      connectionId: input.encryptedCredential.connectionId,
      generation: input.encryptedCredential.generation,
    }),
    listPrincipalConnections: async () => [],
    purgeOwnedConnectionAfterRevocation: async () => 'ok',
    setStatus: async () => undefined,
    purge: async () => undefined,
  };
  const flow = {
    tenantId: tenantRef,
    principalId: 'user:default/alice',
    consentId: 'consent-p0',
    connectorId: 'github-enterprise',
    connectorRevisionDigest: 'sha256:fixture',
    requestedScopes: ['repo:read'],
    stateHash: 'a'.repeat(64),
    redirectUri:
      'https://backstage.example/api/ai-crew-suite/connections/oauth/callback',
    expiresAt: '2030-01-01T00:30:00.000Z',
    providerAccountId: 'provider-account-p0',
    status: 'pending',
  } satisfies NonNullable<
    Awaited<ReturnType<OAuthConsentFlowStore['getByConsentId']>>
  >;
  const consentStore: OAuthConsentFlowStore = {
    create: async () => undefined,
    getByConsentId: async () => ({
      ...flow,
      status: state.flowStatus,
      providerAccountId: state.flowAccountId,
    }),
    getByStateHash: async () => ({
      ...flow,
      status: state.flowStatus,
      providerAccountId: state.flowAccountId,
    }),
    claimByConsentId: async () => state.claim,
    completeByConsentId: async () => 'completed',
    failByConsentId: async () => 'failed',
  };
  const runtime = createBrokerRuntime({
    runStore,
    credentialStore: store,
    keyProtectionProvider,
    providers,
    providerInstances,
    custodyMode: 'kms-envelope-custody',
    auditLogSink,
    clock,
  });
  const app = createTokenBrokerHttpApp({
    config: {
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
    },
    runStore,
    credentialStore: store,
    oauthConsentFlowStore: consentStore,
    keyProtectionProvider,
    providers,
    providerInstances,
    auditLogSink,
    clock,
    runtime,
    ...(options.startupReady === false
      ? {}
      : {
          readiness: {
            databaseRolePreflightComplete: true,
            kmsStartupProbeComplete: true,
          },
        }),
    routePolicy: {
      maxConcurrentExchanges: 64,
      uniformDenialFloorMs: 5,
      oauthClaimLeaseMs: 30_000,
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 7),
        keyVersion: 'fixture-v1',
      },
    },
  });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP listener');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    server,
    state,
  };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

describe('token broker golden HTTP routes', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(close));
  });

  it('reports both health endpoints not ready without a provider instance', async () => {
    const harness = await createHarness({ emptyProviders: true });
    servers.push(harness.server);
    for (const path of ['/healthz', '/readyz']) {
      const response = await fetch(`${harness.origin}${path}`);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: 'not_ready',
        broker: 'b2',
        workerPolling: false,
        providerInstanceCount: 0,
      });
    }
  });

  it('reports ready only after provider and startup preflights', async () => {
    const harness = await createHarness();
    servers.push(harness.server);
    for (const path of ['/healthz', '/readyz']) {
      const response = await fetch(`${harness.origin}${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: 'ready',
        broker: 'b2',
        workerPolling: false,
        providerInstanceCount: 1,
      });
    }
  });

  it('matches the P0 exchange, lookup, list, revoke, callback, and verify fixtures', async () => {
    const harness = await createHarness();
    servers.push(harness.server);
    const cases = [
      [
        '/internal/v1/tokens/exchange',
        'exchange/granted.request.json',
        'exchange/granted.response.json',
      ],
      [
        '/internal/v1/connections/lookup',
        'lookup/owned.request.json',
        'lookup/owned.response.json',
      ],
      [
        '/internal/v1/connections/verify-reauth',
        'verify-reauth/request.json',
        'verify-reauth/verified.response.json',
      ],
      [
        '/internal/v1/connections/list',
        'list/request.json',
        'list/response.json',
      ],
      [
        '/internal/v1/connections/revoke',
        'revoke/request.json',
        'revoke/revoked.response.json',
      ],
      [
        '/internal/v1/oauth/exchange-callback',
        'oauth-exchange-callback/request.json',
        'oauth-exchange-callback/response.json',
      ],
    ] satisfies ReadonlyArray<readonly [string, string, string]>;
    for (const [path, requestPath, responsePath] of cases) {
      if (path.includes('/oauth/exchange-callback')) {
        harness.state.flowStatus = 'pending';
      }
      const result = await post(harness.origin, path, fixture(requestPath));
      expect(result.status, path).toBe(200);
      expect(result.body, path).toEqual(fixture(responsePath));
      expect(result.cache).toBe('no-store');
    }
  });

  it('matches uniform denial, access-loss, pending, and callback fixtures', async () => {
    const harness = await createHarness();
    servers.push(harness.server);
    const lookupRequest = fixture('lookup/owned.request.json');
    if (!lookupRequest || typeof lookupRequest !== 'object' || Array.isArray(lookupRequest)) {
      throw new Error('Expected lookup fixture object');
    }
    Reflect.set(lookupRequest, 'connectionIds', ['missing']);
    const denialStartedAt = performance.now();
    const lookupDenied = await post(
      harness.origin,
      '/internal/v1/connections/lookup',
      lookupRequest,
    );
    expect(lookupDenied.status).toBe(404);
    expect(lookupDenied.body).toEqual(fixture('lookup/denied.response.json'));
    expect(performance.now() - denialStartedAt).toBeGreaterThanOrEqual(4);

    const exchangeRequest = fixture('exchange/granted.request.json');
    if (
      !exchangeRequest ||
      typeof exchangeRequest !== 'object' ||
      Array.isArray(exchangeRequest)
    ) {
      throw new Error('Expected exchange fixture object');
    }
    Reflect.set(exchangeRequest, 'runId', 'missing-run');
    const exchangeDenied = await post(
      harness.origin,
      '/internal/v1/tokens/exchange',
      exchangeRequest,
    );
    expect(exchangeDenied.status).toBe(404);
    expect(exchangeDenied.body).toEqual(
      fixture('exchange/denied-binding.response.json'),
    );

    harness.state.status = 'reconnect_required';
    const accessLost = await post(
      harness.origin,
      '/internal/v1/tokens/exchange',
      fixture('exchange/granted.request.json'),
    );
    expect(accessLost.status).toBe(409);
    expect(accessLost.body).toEqual(fixture('exchange/access-lost.response.json'));
    harness.state.status = 'connected';

    harness.state.listDenied = true;
    const listDenied = await post(
      harness.origin,
      '/internal/v1/connections/list',
      fixture('list/request.json'),
    );
    expect(listDenied.status).toBe(404);
    expect(listDenied.body).toEqual(fixture('list/denied.response.json'));
    harness.state.listDenied = false;

    harness.state.flowStatus = 'pending';
    const notCompleted = await post(
      harness.origin,
      '/internal/v1/connections/verify-reauth',
      fixture('verify-reauth/request.json'),
    );
    expect(notCompleted.body).toEqual(
      fixture('verify-reauth/not-completed.response.json'),
    );
    harness.state.flowStatus = 'completed';
    harness.state.flowAccountId = 'different-account';
    const accountMismatch = await post(
      harness.origin,
      '/internal/v1/connections/verify-reauth',
      fixture('verify-reauth/request.json'),
    );
    expect(accountMismatch.body).toEqual(
      fixture('verify-reauth/account-mismatch.response.json'),
    );
    harness.state.flowAccountId = 'provider-account-p0';
    harness.state.status = 'revoked';
    const accessRevoked = await post(
      harness.origin,
      '/internal/v1/connections/verify-reauth',
      fixture('verify-reauth/request.json'),
    );
    expect(accessRevoked.status).toBe(403);
    expect(accessRevoked.body).toEqual(
      fixture('verify-reauth/access-revoked.response.json'),
    );
    harness.state.status = 'connected';

    harness.state.revokeOutcome = 'unsupported';
    const pending = await post(
      harness.origin,
      '/internal/v1/connections/revoke',
      fixture('revoke/request.json'),
    );
    expect(pending.status).toBe(202);
    expect(pending.body).toEqual(
      fixture('revoke/revocation-pending.response.json'),
    );
    harness.state.available = false;
    const revokeDenied = await post(
      harness.origin,
      '/internal/v1/connections/revoke',
      fixture('revoke/request.json'),
    );
    expect(revokeDenied.status).toBe(404);
    expect(revokeDenied.body).toEqual(
      fixture('revoke/denied.response.json'),
    );
    harness.state.available = true;

    harness.state.flowStatus = 'pending';
    harness.state.claim = 'in_progress';
    const inProgress = await post(
      harness.origin,
      '/internal/v1/oauth/exchange-callback',
      fixture('oauth-exchange-callback/request.json'),
    );
    expect(inProgress.status).toBe(409);
    expect(inProgress.body).toEqual(
      fixture('oauth-exchange-callback/exchange-in-progress.response.json'),
    );
    harness.state.claim = 'claimed';
    harness.state.callbackAccountId = 'different-account';
    const denied = await post(
      harness.origin,
      '/internal/v1/oauth/exchange-callback',
      fixture('oauth-exchange-callback/request.json'),
    );
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual(
      fixture('oauth-exchange-callback/denied.response.json'),
    );
  });

  it('rejects invalid, oversized, and unauthenticated internal requests', async () => {
    const harness = await createHarness();
    servers.push(harness.server);
    const unauthenticated = await fetch(
      `${harness.origin}/internal/v1/connections/list`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('cache-control')).toBe('no-store');
    const oversized = await fetch(
      `${harness.origin}/internal/v1/connections/list`,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer worker-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ value: 'x'.repeat(65_536) }),
      },
    );
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ code: 'REQUEST_TOO_LARGE' });
    const exactLimitBody = JSON.stringify({
      padding: 'x'.repeat(
        65_536 - JSON.stringify({ padding: '' }).length,
      ),
    });
    expect(Buffer.byteLength(exactLimitBody)).toBe(65_536);
    const exactLimit = await fetch(
      `${harness.origin}/internal/v1/connections/list`,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer worker-token',
          'content-type': 'application/json',
        },
        body: exactLimitBody,
      },
    );
    expect(exactLimit.status).toBe(400);
  });

  it('saturates before downstream I/O and releases the shared permit', async () => {
    let downstream = 0;
    let releaseFirst: (() => void) | undefined;
    let enteredFirst: (() => void) | undefined;
    const hold = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const entered = new Promise<void>(resolve => {
      enteredFirst = resolve;
    });
    const app = express();
    app.post(
      '/limited',
      ...createInternalRouteMiddleware({
        authenticateWorkload: async () => true,
        maxConcurrentExchanges: 1,
        retryAfterSeconds: 2,
      }),
      (request, response, next) => {
        void withInternalRoutePermit(request, async () => {
          downstream += 1;
          if (downstream === 1) {
            enteredFirst?.();
            await hold;
          }
          response.status(200).json({ status: 'ok' });
        }).catch(next);
      },
    );
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP listener');
    }
    const url = `http://127.0.0.1:${address.port}/limited`;
    const send = () => fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const first = send();
    await entered;
    const saturated = await send();
    expect(saturated.status).toBe(429);
    expect(saturated.headers.get('retry-after')).toBe('2');
    expect(await saturated.json()).toEqual({
      code: 'BROKER_CAPACITY_SATURATED',
    });
    expect(downstream).toBe(1);
    releaseFirst?.();
    expect((await first).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(downstream).toBe(2);
  });
});
