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
import { describe, expect, it, vi } from 'vitest';
import type { OAuthConsentFlowStore } from '@ai-crew-suite/storage-postgres';
import {
  InMemoryBrokerCredentialProviderRegistry,
  LocalNodeCryptoKeyProvider,
  ProviderInstanceRegistry,
  type BrokerCredentialProvider,
  type CredentialStore,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import {
  exchangeOAuthCallback,
  parseOAuthCallbackExchangeRequest,
} from '../oauth-callback-exchange.js';
import { TokenBrokerRouteError } from '../route-errors.js';

const tenantRef = createTenantRef('tenant-p0');
const principal = {
  kind: 'user',
  entityRef: 'user:default/alice',
} satisfies {
  readonly kind: 'user';
  readonly entityRef: string;
};
const clock = { now: () => new Date('2030-01-01T00:00:00.000Z') };
const validRequest = {
  tenantId: 'tenant-p0',
  principalId: 'user:default/alice',
  providerInstanceId: 'github-enterprise',
  consentId: 'consent-p0',
  authorizationCode: 'fixture-code-p0',
  codeVerifier:
    'fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz',
  redirectUri:
    'https://backstage.example/api/ai-crew-suite/connections/oauth/callback',
  expectedProviderAccountId: 'provider-account-p0',
};

interface CallbackState {
  claim:
    | 'claimed'
    | 'in_progress'
    | 'expired'
    | 'failed'
    | 'not_found';
  accountId: string;
  redirectUri: string;
  conflict: boolean;
  auditFailure: boolean;
  consentLookups: number;
  custodyCommits: number;
  providerExchanges: number;
}

async function createHarness() {
  const state: CallbackState = {
    claim: 'claimed',
    accountId: validRequest.expectedProviderAccountId,
    redirectUri: validRequest.redirectUri,
    conflict: false,
    auditFailure: false,
    consentLookups: 0,
    custodyCommits: 0,
    providerExchanges: 0,
  };
  const setupAudit: AuditLogSink = {
    append: async entry => ({ durableRecordedAt: entry.occurredAt }),
  };
  const keyProvider = new LocalNodeCryptoKeyProvider({
    environment: 'test',
    masterKey: Uint8Array.from({ length: 32 }, () => 5),
    kekId: 'callback-kek',
    keyVersion: 'callback-v1',
    auditLogSink: setupAudit,
    clock,
  });
  const provider: BrokerCredentialProvider = {
    providerType: 'fixture-provider',
    exchangeCode: async () => {
      state.providerExchanges += 1;
      return {
        accessToken: 'callback-access-canary',
        refreshToken: 'callback-refresh-canary',
        tokenType: 'Bearer',
        providerAccountId: state.accountId,
        issuedAt: clock.now(),
        expiresAt: new Date('2030-01-01T00:05:00.000Z'),
        grantedScopes: ['repo:read'],
      };
    },
    refreshCredential: async () => {
      throw new Error('unused');
    },
    revokeGrant: async () => 'revoked',
    exchangeIntent: async () => {
      throw new Error('unused');
    },
  };
  const providerInstances = new ProviderInstanceRegistry([{
    configKind: 'broker-oauth2',
    providerInstanceId: validRequest.providerInstanceId,
    displayName: 'GitHub Enterprise',
    dialectId: 'rfc6749-oidc',
    providerType: 'fixture-provider',
    clientId: 'fixture-client',
    authorizationUrl: 'https://issuer.example/authorize',
    issuer: 'https://issuer.example',
    redirectUri: validRequest.redirectUri,
    tokenUrl: 'https://issuer.example/token',
    revocationUrl: 'https://issuer.example/revoke',
    jwksUrl: 'https://issuer.example/jwks',
    clientSecretRef: 'fixture/secret',
    defaultScopes: ['repo:read'],
    allowedScopes: ['repo:read'],
    allowedApiOrigins: ['https://api.example'],
    pkceMethod: 'S256',
  }]);
  const providers = new InMemoryBrokerCredentialProviderRegistry([provider]);
  const store: CredentialStore = {
    upsertConnection: async () => ({
      connectionId: 'connection-p0-github',
      generation: 1,
    }),
    getMetadata: async () => undefined,
    getConnectionMetadataByIdentity: async () => ({
      connectionId: 'connection-p0-github',
      tenantRef,
      principal,
      providerInstanceId: validRequest.providerInstanceId,
      providerAccountId: validRequest.expectedProviderAccountId,
      status: 'connected',
      generation: 1,
      grantedPermissions: ['repo:read'],
    }),
    readSecret: async () => undefined,
    compareAndSwapSecret: async () => 'ok',
    commitOAuthCallbackCustody: async input => {
      state.custodyCommits += 1;
      return state.conflict
        ? { status: 'conflict' }
        : {
            status: 'committed',
            generation: input.expectedGeneration + 1,
          };
    },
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
  const consentStore: OAuthConsentFlowStore = {
    create: async () => undefined,
    getByConsentId: async () => {
      state.consentLookups += 1;
      return {
        tenantId: validRequest.tenantId,
        principalId: validRequest.principalId,
        consentId: validRequest.consentId,
        connectorId: validRequest.providerInstanceId,
        connectorRevisionDigest: 'sha256:fixture',
        requestedScopes: ['repo:read'],
        stateHash: 'a'.repeat(64),
        redirectUri: state.redirectUri,
        expiresAt: '2030-01-01T00:30:00.000Z',
        providerAccountId: validRequest.expectedProviderAccountId,
        status: 'pending',
      };
    },
    claimByConsentId: async () => state.claim,
    completeByConsentId: async () => 'completed',
    failByConsentId: async () => 'failed',
    get: async () => undefined,
    claim: async () => 'claimed',
    complete: async () => 'completed',
    fail: async () => 'failed',
  };
  const audit = vi.fn<AuditLogSink['append']>(async entry => {
    if (state.auditFailure) throw new Error('audit canary');
    return { durableRecordedAt: entry.occurredAt };
  });
  return {
    state,
    execute: () => exchangeOAuthCallback(
      parseOAuthCallbackExchangeRequest(validRequest),
      {
        store,
        consentStore,
        keyProtectionProvider: keyProvider,
        providers,
        providerInstances,
        auditLogSink: { append: audit },
        auditHmac: {
          key: Uint8Array.from({ length: 32 }, () => 6),
          keyVersion: 'callback-audit-v1',
        },
        clock,
        claimLeaseMs: 30_000,
      },
      new AbortController().signal,
    ),
    audit,
  };
}

describe('OAuth callback exchange route', () => {
  it('validates the complete request before consent lookup', async () => {
    const invalid = {
      ...validRequest,
      codeVerifier: 'short',
    };
    expect(() => parseOAuthCallbackExchangeRequest(invalid))
      .toThrow('TOKEN_BROKER_ROUTE_ERROR');
    const harness = await createHarness();
    expect(harness.state.consentLookups).toBe(0);
  });

  it('returns completed metadata with generation two and no secrets', async () => {
    const harness = await createHarness();
    await expect(harness.execute()).resolves.toEqual({
      status: 'completed',
      connectionId: 'connection-p0-github',
      providerInstanceId: 'github-enterprise',
      generation: 2,
      grantedScopes: ['repo:read'],
    });
    expect(harness.state.custodyCommits).toBe(1);
    expect(harness.audit).toHaveBeenCalledTimes(1);
  });

  it('returns the closed exchange-in-progress result for a live claim', async () => {
    const harness = await createHarness();
    harness.state.claim = 'in_progress';
    await expect(harness.execute()).rejects.toMatchObject({
      status: 409,
      body: { code: 'exchange_in_progress' },
    } satisfies Partial<TokenBrokerRouteError>);
  });

  it('denies account mismatch before custody commit', async () => {
    const harness = await createHarness();
    harness.state.accountId = 'different-account';
    await expect(harness.execute()).rejects.toMatchObject({
      status: 403,
      body: {
        status: 'denied',
        reason: 'oauth_callback_denied',
      },
    } satisfies Partial<TokenBrokerRouteError>);
    expect(harness.state.custodyCommits).toBe(0);
  });

  it('rejects pinned redirect drift before provider exchange', async () => {
    const harness = await createHarness();
    harness.state.redirectUri = 'https://backstage.example/other-callback';
    await expect(harness.execute()).rejects.toBeInstanceOf(TokenBrokerRouteError);
    expect(harness.state.providerExchanges).toBe(0);
  });

  it('fails closed on audit intake and generation conflict', async () => {
    const auditHarness = await createHarness();
    auditHarness.state.auditFailure = true;
    await expect(auditHarness.execute()).rejects.toThrow('audit canary');
    expect(auditHarness.state.custodyCommits).toBe(0);

    const conflictHarness = await createHarness();
    conflictHarness.state.conflict = true;
    await expect(conflictHarness.execute()).rejects.toThrow(
      'custody generation conflict',
    );
    expect(conflictHarness.state.custodyCommits).toBe(1);
  });
});
