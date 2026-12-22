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
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import express from 'express';
import { describe, expect, it } from 'vitest';
import type {
  OAuthConsentFlow,
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import type { PublicOAuth2ProviderInstanceConfig } from '@ai-crew-suite/token-broker-client';
import type { ResolvedIngress } from '../../auth/ingress.js';
import { platformErrorMiddleware } from '../../errors.js';
import { createOAuthCallbackResume } from '../../oauth/oauth-callback-resume.js';
import { createConnectionsRouter } from '../connections-routes.js';
import type { ConnectionsBrowserRuntimeConfig } from '../connections-routes.js';

const state = 'S'.repeat(43);
const stateHash = createHash('sha256').update(state).digest('hex');
const verifier = 'V'.repeat(43);
const callback = {
  state,
  code: 'authorization-code-canary',
  codeVerifier: verifier,
  providerAccountId: 'account-1',
  iss: 'https://github.example.test',
  postConnectRedirectUri: '/ai-crew-suite/connections',
};

function pendingFlow(): OAuthConsentFlow {
  return {
    tenantId: 'tenant-a',
    principalId: 'user:default/alice',
    consentId: 'consent-1',
    connectorId: 'github',
    connectorRevisionDigest: 'unused-until-start-test',
    requestedScopes: ['repo:read'],
    stateHash,
    codeVerifierCiphertext: Uint8Array.of(1, 2, 3),
    redirectUri:
      'https://backstage.example.test/api/ai-crew-suite/connections/oauth/callback',
    expiresAt: '2030-01-01T00:00:00.000Z',
    status: 'pending',
  };
}

class MemoryConsentStore implements OAuthConsentFlowStore {
  public flow: OAuthConsentFlow | undefined = pendingFlow();
  public getCount = 0;
  public getByConsentIdCount = 0;
  public claimCount = 0;
  public completeCount = 0;
  public failCount = 0;
  public created: OAuthConsentFlow | undefined;
  public capacity: 'created' | 'capacity_exhausted' = 'created';

  public async create(flow: OAuthConsentFlow): Promise<void> {
    this.created = flow;
    this.flow = flow;
  }

  public async createWithinPrincipalLimit(
    flow: OAuthConsentFlow & {
      readonly codeVerifierCiphertext: Uint8Array | Buffer;
    },
  ): Promise<'created' | 'capacity_exhausted'> {
    if (this.capacity === 'created') {
      this.created = flow;
      this.flow = flow;
    }
    return this.capacity;
  }

  public async getByConsentId(
    _tenantId: string,
    _principalId: string,
    consentId: string,
  ): Promise<OAuthConsentFlow | undefined> {
    this.getByConsentIdCount += 1;
    return this.flow?.consentId === consentId ? this.flow : undefined;
  }

  public async get(
    _tenantId: string,
    _principalId: string,
    candidateStateHash: string,
  ): Promise<OAuthConsentFlow | undefined> {
    this.getCount += 1;
    return this.flow?.stateHash === candidateStateHash ? this.flow : undefined;
  }

  public async claimByConsentId(input: {
    readonly consentId: string;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'> {
    this.claimCount += 1;
    if (this.flow?.consentId !== input.consentId) return 'not_found';
    if (this.flow.status !== 'pending') return 'in_progress';
    this.flow = { ...this.flow, status: 'exchanging' };
    return 'claimed';
  }

  public async claim(input: {
    readonly stateHash: string;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'> {
    return input.stateHash === this.flow?.stateHash
      ? 'claimed'
      : 'not_found';
  }

  public async completeByConsentId(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'> {
    this.completeCount += 1;
    if (this.flow?.consentId !== flow.consentId) return 'flow_mismatch';
    this.flow = {
      ...this.flow,
      status: 'completed',
      providerAccountId,
      ...(resultingConnectionId === undefined
        ? {}
        : { resultingConnectionId }),
    };
    return 'completed';
  }

  public async complete(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ) {
    return this.completeByConsentId(
      flow,
      providerAccountId,
      resultingConnectionId,
    );
  }

  public async failByConsentId(input: {
    readonly consentId: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'> {
    this.failCount += 1;
    if (this.flow?.consentId !== input.consentId) return 'not_found';
    this.flow = {
      ...this.flow,
      status: 'failed',
      failureCode: input.failureCode,
    };
    return 'failed';
  }

  public async fail(input: {
    readonly stateHash: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'> {
    if (this.flow?.stateHash !== input.stateHash) return 'not_found';
    this.failCount += 1;
    return 'failed';
  }
}

class AuthenticationError extends Error {
  public readonly status = 401;

  public constructor() {
    super('Authentication required');
  }
}

function runtimeConfig(
  mode: 'kms-envelope-custody' | 'external-broker' =
    'kms-envelope-custody',
): ConnectionsBrowserRuntimeConfig {
  const provider: PublicOAuth2ProviderInstanceConfig = {
    providerInstanceId: 'github',
    displayName: 'GitHub',
    dialectId: 'github',
    clientId: 'client-id',
    authorizationUrl: 'https://github.example.test/oauth/authorize',
    issuer: 'https://github.example.test',
    redirectUri:
      'https://backstage.example.test/api/ai-crew-suite/connections/oauth/callback',
    defaultScopes: Object.freeze(['repo:read']),
    allowedScopes: Object.freeze(['repo:read', 'user:email']),
    pkceMethod: 'S256',
  };
  return Object.freeze({
    mode,
    allowedPostConnectOrigins: ['https://backstage.example.test'],
    allowLoopbackPostConnectRedirect: false,
    maxPendingConsentsPerPrincipal: 10,
    providerInstances: Object.freeze([provider]),
    ...(mode === 'external-broker'
      ? { externalProvider: 'github' }
      : {}),
  });
}

interface RouteHarness {
  readonly origin: string;
  readonly store: MemoryConsentStore;
  readonly setAuthenticated: (value: boolean) => void;
  readonly exchangeCount: () => number;
  readonly hashCount: () => number;
  readonly resume: (callbackValue: Readonly<Record<string, unknown>>) => string;
  readonly resumeSignalCount: () => number;
  readonly bindingLookupCount: () => number;
  readonly bindingVerifyCount: () => number;
}

type ReauthOutcome =
  | 'verified'
  | 'not_completed'
  | 'access_revoked'
  | 'account_mismatch';

const externalReauthCases: readonly Readonly<
  [
    ReauthOutcome,
    number,
    'verification_pending' | 'resumed' | undefined,
    boolean | undefined,
  ]
>[] = [
  ['not_completed', 202, 'verification_pending', false],
  ['verified', 202, 'resumed', true],
  ['access_revoked', 401, undefined, undefined],
  ['account_mismatch', 403, undefined, undefined],
];

async function withRoutes(
  exercise: (harness: RouteHarness) => Promise<void>,
  options: {
    readonly external?: boolean;
    readonly externalCapabilities?: boolean;
    readonly hashState?: (stateValue: string) => string;
    readonly reauthOutcome?: ReauthOutcome;
  } = {},
): Promise<void> {
  let authenticated = true;
  let exchanges = 0;
  let hashes = 0;
  let resumeSignals = 0;
  let bindingLookups = 0;
  let bindingVerifications = 0;
  const store = new MemoryConsentStore();
  const config = runtimeConfig(
    options.external === true ? 'external-broker' : 'kms-envelope-custody',
  );
  const provider = config.providerInstances[0];
  if (provider !== undefined) {
    store.flow = {
      ...pendingFlow(),
      connectorRevisionDigest: createHash('sha256')
        .update(JSON.stringify({
          providerInstanceId: provider.providerInstanceId,
          displayName: provider.displayName,
          dialectId: provider.dialectId,
          clientId: provider.clientId,
          authorizationUrl: provider.authorizationUrl,
          issuer: provider.issuer,
          redirectUri: provider.redirectUri,
          defaultScopes: provider.defaultScopes,
          allowedScopes: provider.allowedScopes,
          pkceMethod: provider.pkceMethod,
        }))
        .digest('hex'),
    };
  }
  const ingress: ResolvedIngress = {
    tenantRef: createTenantRef('tenant-a'),
    principalRef: {
      kind: 'user',
      entityRef: 'user:default/alice',
    },
    caller: { userEntityRef: 'user:default/alice' },
    identity: {
      identityVersion: 1,
      tenantRef: createTenantRef('tenant-a'),
      initiator: {
        kind: 'user',
        entityRef: 'user:default/alice',
      },
      connectionBindings: [],
    },
  };
  const callbackResume = createOAuthCallbackResume(randomBytes(32));
  const app = express();
  app.use(express.json());
  const external = options.external === true;
  app.use('/api/ai-crew-suite', createConnectionsRouter({
    config,
    resolveIngress: async () => {
      if (!authenticated) throw new AuthenticationError();
      return ingress;
    },
    authorize: async () => undefined,
    consentStore: store,
    verifierCustody: {
      encrypt: async () => Uint8Array.of(7, 8, 9),
      decrypt: async () => verifier,
    },
    callbackResume,
    management: external && options.externalCapabilities === false
      ? undefined
      : {
          listConnections: async () => ({
            connections: [{
              connectionId: 'connection-1',
              providerInstanceId: 'github',
              standing: 'user',
              status: 'connected',
              providerAccountDisplay: 'a•••1',
              grantedScopes: ['repo:read'],
              lastUsedAtUtc: '2026-01-01T00:00:00.000Z',
            }],
          }),
          revokeConnection: async input =>
            input.connectionId === 'pending-1'
              ? {
                  status: 'revocation_pending',
                  connectionId: input.connectionId,
                  retryable: true,
                }
              : { status: 'revoked', connectionId: input.connectionId },
        },
    callbackExchange: {
      exchangeCallback: async () => {
        exchanges += 1;
        return {
          status: 'completed',
          connectionId: 'connection-1',
          providerInstanceId: 'github',
          generation: 1,
          grantedScopes: ['repo:read'],
        };
      },
    },
    externalBundle: external && options.externalCapabilities !== false
      ? {
          consent: {
            createAuthorizationUrl: async () => ({
              status: 'external_consent',
              authorizationUrl:
                'https://id.example.test/oauth/authorize?operation=opaque',
            }),
          },
          management: {
            listConnections: async () => ({ connections: [] }),
            revokeConnection: async input => ({
              status: 'revoked',
              connectionId: input.connectionId,
            }),
          },
          binding: {
            lookupConnection: async input => {
              bindingLookups += 1;
              return {
                connectionId: input.connectionIds[0] ?? '',
                tenantRef: input.tenantRef,
                principal: input.principal,
                providerInstanceId: 'github',
                status: 'connected',
              };
            },
            verifyReauth: async () => {
              bindingVerifications += 1;
              return { outcome: options.reauthOutcome ?? 'verified' };
            },
          },
        }
      : undefined,
    getRun: async (_tenantRef, runId) => runId === 'run-1'
      ? {
          applicationOwned: {
            tenantRef: 'tenant-a',
            principalRef: 'user:user:default/alice',
            admissionIdempotencyKey: 'admission-1',
          },
        }
      : undefined,
    temporal: {
      signalRun: async () => {
        resumeSignals += 1;
      },
    },
    auditAction: async () => undefined,
    logger: { error: () => undefined },
    hashState: stateValue => {
      hashes += 1;
      return options.hashState?.(stateValue) ??
        createHash('sha256').update(stateValue).digest('hex');
    },
  }));
  app.use(platformErrorMiddleware);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Test server did not bind');
    }
    await exercise({
      origin: `http://127.0.0.1:${address.port}`,
      store,
      setAuthenticated: value => {
        authenticated = value;
      },
      exchangeCount: () => exchanges,
      hashCount: () => hashes,
      resume: value => callbackResume.seal(value),
      resumeSignalCount: () => resumeSignals,
      bindingLookupCount: () => bindingLookups,
      bindingVerifyCount: () => bindingVerifications,
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

function commonHeaders(): Readonly<Record<string, string>> {
  return {
    origin: 'https://backstage.example.test',
    'sec-fetch-site': 'same-origin',
  };
}

describe('connections routes', () => {
  it('starts only an authenticated POST with S256 and opaque persistence', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            providerInstanceId: 'github',
            requestedScopes: ['repo:read'],
            postConnectRedirectUri: '/ai-crew-suite/connections',
          }),
        },
      );
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(body).toMatchObject({
        consentId: expect.stringMatching(/^.+$/),
      });
      if (typeof body !== 'object' || body === null || !('authorizationUrl' in body)) {
        throw new Error('Start response is invalid');
      }
      const authorization = new URL(String(body.authorizationUrl));
      expect(authorization.origin).toBe('https://github.example.test');
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
      expect(authorization.searchParams.get('state')).toHaveLength(43);
      expect(authorization.searchParams.get('code_challenge')).toHaveLength(43);
      expect(harness.store.created?.codeVerifierCiphertext).toBeInstanceOf(
        Uint8Array,
      );
      expect(JSON.stringify(harness.store.created)).not.toContain(verifier);
      expect(response.headers.get('cache-control')).toBe('no-store');
    });
  });

  it('fails start CSRF and pending capacity before consent persistence', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            origin: 'https://evil.test',
            'sec-fetch-site': 'cross-site',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ providerInstanceId: 'github' }),
        },
      );
      expect(response.status).toBe(403);
      expect(harness.store.created).toBeUndefined();
      harness.store.capacity = 'capacity_exhausted';
      const accepted = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ providerInstanceId: 'github' }),
        },
      );
      expect(accepted.status).toBe(429);
    });
  });

  it('rejects unauthenticated and unknown-provider starts without insertion', async () => {
    await withRoutes(async harness => {
      harness.setAuthenticated(false);
      const unauthenticated = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ providerInstanceId: 'github' }),
        },
      );
      expect(unauthenticated.status).toBe(401);
      harness.setAuthenticated(true);
      const unknown = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ providerInstanceId: 'unknown' }),
        },
      );
      expect(unknown.status).toBe(404);
      expect(harness.store.created).toBeUndefined();
    });
  });

  it('returns a CSP confirmation with zero store work for a cookie-less GET', async () => {
    await withRoutes(async harness => {
      harness.setAuthenticated(false);
      const query = new URLSearchParams(callback).toString();
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/callback?${query}`,
        { redirect: 'manual' },
      );
      const html = await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain(
        "default-src 'none'",
      );
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(html).toContain('<button type="submit">Continue</button>');
      expect(html).not.toContain(callback.state);
      expect(html).not.toContain(callback.code);
      expect(harness.hashCount()).toBe(0);
      expect(harness.store.getCount).toBe(0);
      expect(harness.store.claimCount).toBe(0);
      expect(harness.exchangeCount()).toBe(0);
    });
  });

  it('validates callback input before hashing or storage access', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/callback?state=short&code=x&codeVerifier=${verifier}&providerAccountId=a`,
      );
      expect(response.status).toBe(400);
      expect(harness.hashCount()).toBe(0);
      expect(harness.store.getCount).toBe(0);
      expect(harness.exchangeCount()).toBe(0);
    });
  });

  it('resumes the same callback once and terminalizes cleanly', async () => {
    await withRoutes(async harness => {
      const continuation = harness.resume(callback);
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/callback`,
        {
          method: 'POST',
          redirect: 'manual',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ continuation }),
        },
      );
      expect(response.status).toBe(303);
      const location = response.headers.get('location');
      expect(location).toBe(
        '/ai-crew-suite/connections?oauthComplete=1&connectionId=connection-1&consentId=consent-1',
      );
      expect(harness.hashCount()).toBe(1);
      expect(harness.store.claimCount).toBe(1);
      expect(harness.exchangeCount()).toBe(1);
      expect(harness.store.completeCount).toBe(1);
      expect(location).not.toContain(callback.code);
    }, {
      hashState: () => stateHash,
    });
  });

  it('preserves list and exact 200/202 revocation semantics', async () => {
    await withRoutes(async harness => {
      const listed = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections`,
      );
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({
        connections: [{
          displayName: 'GitHub',
          providerAccountDisplay: 'a•••1',
        }],
      });
      const revoked = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/connection-1/revoke`,
        { method: 'POST' },
      );
      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toEqual({
        status: 'revoked',
        connectionId: 'connection-1',
      });
      const pending = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/pending-1/revoke`,
        { method: 'POST' },
      );
      expect(pending.status).toBe(202);
      expect(await pending.json()).toEqual({
        status: 'revocation_pending',
        connectionId: 'pending-1',
        retryable: true,
      });
      expect(await (await fetch(
        `${harness.origin}/api/ai-crew-suite/connections`,
      )).json()).toMatchObject({
        brokerStatus: {
          mode: 'kms-envelope-custody',
          label: 'Local Token Broker',
          capabilities: {
            binding: 'available',
            management: 'available',
            consent: 'available',
          },
        },
      });
    });
  });

  it('resumes only an owned run with an authorized completed consent', async () => {
    await withRoutes(async harness => {
      harness.store.flow = {
        ...pendingFlow(),
        status: 'completed',
        resultingConnectionId: 'connection-1',
      };
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/runs/run-1/reauth/resume`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            connectionId: 'connection-1',
            consentId: 'consent-1',
          }),
        },
      );
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({
        status: 'verification_pending',
        resumed: false,
      });
      expect(harness.resumeSignalCount()).toBe(1);
    });
  });

  it('delegates external consent and never persists local state', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            providerInstanceId: 'github',
            postConnectRedirectUri: '/ai-crew-suite/connections',
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        authorizationUrl:
          'https://id.example.test/oauth/authorize?operation=opaque',
      });
      expect(harness.store.created).toBeUndefined();
      const listed = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections`,
      );
      expect(await listed.json()).toMatchObject({
        brokerStatus: {
          mode: 'external-broker',
          externalProvider: 'github',
          providerLabel: 'GitHub',
          capabilities: {
            binding: 'available',
            management: 'available',
            consent: 'available',
          },
        },
      });
    }, { external: true });
  });

  it('fails unsupported external capabilities without a local fallback', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ providerInstanceId: 'github' }),
        },
      );
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({
        code: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
      });
      expect(harness.store.created).toBeUndefined();
      expect(harness.hashCount()).toBe(0);
    }, { external: true, externalCapabilities: false });
  });

  it('projects external management omission without an authoritative empty list', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        connections: [],
        brokerStatus: {
          mode: 'external-broker',
          label: 'External Credential Provider',
          externalProvider: 'github',
          providerLabel: 'GitHub',
          capabilities: {
            binding: 'unsupported',
            management: 'unsupported',
            consent: 'unsupported',
          },
        },
      });
      const revoke = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/stale/revoke`,
        { method: 'POST' },
      );
      expect(revoke.status).toBe(501);
      expect(await revoke.json()).toMatchObject({
        code: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
      });
    }, { external: true, externalCapabilities: false });
  });

  it.each(externalReauthCases)(
    'resumes external run for %s without reading local consent state',
    async (outcome, expectedStatus, expectedBodyStatus, resumed) => {
      await withRoutes(async harness => {
        const response = await fetch(
          `${harness.origin}/api/ai-crew-suite/runs/run-1/reauth/resume`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              connectionId: 'connection-1',
              consentId: 'external-consent-1',
            }),
          },
        );
        expect(response.status).toBe(expectedStatus);
        if (expectedBodyStatus) {
          expect(await response.json()).toEqual({
            status: expectedBodyStatus,
            resumed,
          });
        }
        expect(harness.store.getByConsentIdCount).toBe(0);
        expect(harness.bindingLookupCount()).toBe(1);
        expect(harness.bindingVerifyCount()).toBe(1);
        expect(harness.resumeSignalCount()).toBe(
          outcome === 'verified' ? 1 : 0,
        );
      }, {
        external: true,
        reauthOutcome: outcome,
      });
    },
  );

  it('returns unsupported external resume when binding is omitted', async () => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/runs/run-1/reauth/resume`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            connectionId: 'connection-1',
            consentId: 'external-consent-1',
          }),
        },
      );
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({
        code: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
      });
      expect(harness.store.getByConsentIdCount).toBe(0);
      expect(harness.bindingVerifyCount()).toBe(0);
      expect(harness.resumeSignalCount()).toBe(0);
    }, { external: true, externalCapabilities: false });
  });

  it('returns unsupported for external callbacks before opening local state', async () => {
    await withRoutes(async harness => {
      const get = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/callback?invalid=1`,
      );
      expect(get.status).toBe(501);
      const post = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/callback`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ continuation: 'not-a-local-continuation' }),
        },
      );
      expect(post.status).toBe(501);
      expect(harness.store.getCount).toBe(0);
      expect(harness.hashCount()).toBe(0);
    }, { external: true });
  });

  it.each([
    'https://evil.test/steal',
    '//evil.test/steal',
    'javascript:alert(1)',
    'https://user:pass@app.example.test/path',
    '/safe\\evil.test',
  ])('rejects post-connect redirect %s', async redirect => {
    await withRoutes(async harness => {
      const response = await fetch(
        `${harness.origin}/api/ai-crew-suite/connections/oauth/start`,
        {
          method: 'POST',
          headers: {
            ...commonHeaders(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            providerInstanceId: 'github',
            postConnectRedirectUri: redirect,
          }),
        },
      );
      expect(response.status).toBe(422);
      expect(harness.store.created).toBeUndefined();
    });
  });
});
