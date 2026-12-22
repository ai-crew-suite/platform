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
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  InMemoryBrokerCredentialProviderRegistry,
  LocalNodeCryptoKeyProvider,
  ProviderInstanceRegistry,
  encryptCredentialPayload,
  type BrokerCredentialProvider,
  type ConnectionRevocationFinalizationInput,
  type CredentialStore,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import {
  parseConnectionRevocationRequest,
  revokeOwnedConnection,
} from '../connection-revocation.js';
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

type UpstreamMode =
  | 'revoked'
  | 'already_revoked'
  | 'unsupported'
  | 'failed'
  | 'timeout';

interface RevocationHarness {
  readonly execute: () => ReturnType<typeof revokeOwnedConnection>;
  readonly finalizations: ConnectionRevocationFinalizationInput[];
  readonly audit: Mock<AuditLogSink['append']>;
  setMode(mode: UpstreamMode): void;
  setPurge(result: 'ok' | 'not_found' | 'owner_mismatch'): void;
}

async function harness(): Promise<RevocationHarness> {
  const state: {
    mode: UpstreamMode;
    purge: 'ok' | 'not_found' | 'owner_mismatch';
  } = {
    mode: 'revoked',
    purge: 'ok',
  };
  const finalizations: ConnectionRevocationFinalizationInput[] = [];
  const setupAudit: AuditLogSink = {
    append: async entry => ({ durableRecordedAt: entry.occurredAt }),
  };
  const keyProvider = new LocalNodeCryptoKeyProvider({
    environment: 'test',
    masterKey: Uint8Array.from({ length: 32 }, () => 4),
    kekId: 'revocation-kek',
    keyVersion: 'revocation-v1',
    auditLogSink: setupAudit,
    clock,
  });
  const encrypted = await encryptCredentialPayload({
    payload: {
      accessToken: 'revocation-access-canary',
      refreshToken: 'revocation-refresh-canary',
      tokenType: 'Bearer',
      providerAccountId: 'provider-account-p0',
      issuedAt: clock.now(),
      expiresAt: new Date('2030-01-01T00:05:00.000Z'),
      grantedScopes: ['repo:read'],
    },
    tenantRef,
    connectionId: 'connection-p0-github',
    principal,
    providerInstanceId: 'github-enterprise',
    generation: 1,
  }, keyProvider);
  const provider: BrokerCredentialProvider = {
    providerType: 'fixture-provider',
    exchangeCode: async () => {
      throw new Error('unused');
    },
    refreshCredential: async () => {
      throw new Error('unused');
    },
    revokeGrant: async () => {
      if (state.mode === 'failed') throw new Error('provider failure canary');
      if (state.mode === 'timeout') {
        throw new DOMException('timeout canary', 'TimeoutError');
      }
      return state.mode;
    },
    exchangeIntent: async () => {
      throw new Error('unused');
    },
  };
  const providerInstances = new ProviderInstanceRegistry([{
    configKind: 'broker-oauth2',
    providerInstanceId: 'github-enterprise',
    displayName: 'GitHub Enterprise',
    dialectId: 'rfc6749-oidc',
    providerType: 'fixture-provider',
    clientId: 'fixture-client',
    authorizationUrl: 'https://issuer.example/authorize',
    issuer: 'https://issuer.example',
    redirectUri: 'https://broker.example/callback',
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
  const audit = vi.fn<AuditLogSink['append']>(async entry => ({
    durableRecordedAt: entry.occurredAt,
  }));
  const store: CredentialStore = {
    upsertConnection: async () => ({
      connectionId: 'connection-p0-github',
      generation: 1,
    }),
    getMetadata: async () => ({
      connectionId: 'connection-p0-github',
      tenantRef,
      principal,
      providerInstanceId: 'github-enterprise',
      providerAccountId: 'provider-account-p0',
      status: 'connected',
      generation: 1,
      grantedPermissions: ['repo:read'],
    }),
    getConnectionMetadataByIdentity: async () => undefined,
    readSecret: async () => encrypted,
    compareAndSwapSecret: async () => 'ok',
    commitOAuthCallbackCustody: async () => ({
      status: 'committed',
      generation: 2,
    }),
    commitServiceCredential: async input => ({
      status: 'committed',
      connectionId: input.encryptedCredential.connectionId,
      generation: input.encryptedCredential.generation,
    }),
    listPrincipalConnections: async () => [],
    purgeOwnedConnectionAfterRevocation: async input => {
      finalizations.push(input);
      return state.purge;
    },
    setStatus: async () => undefined,
    purge: async () => undefined,
  };
  const request = parseConnectionRevocationRequest({
    tenantRef,
    principal,
    connectionId: 'connection-p0-github',
  });
  const auditHmac = {
    key: Uint8Array.from({ length: 32 }, () => 8),
    keyVersion: 'revocation-audit-v1',
  };
  return {
    execute: () => revokeOwnedConnection(request, {
      store,
      keyProtectionProvider: keyProvider,
      providers,
      providerInstances,
      auditLogSink: { append: audit },
      auditHmac,
      clock,
      startedAtMs: performance.now(),
      uniformDenialFloorMs: 5,
    }, new AbortController().signal),
    finalizations,
    audit,
    setMode: mode => {
      state.mode = mode;
    },
    setPurge: result => {
      state.purge = result;
    },
  };
}

describe('self-service revocation route', () => {
  it.each([
    ['revoked', 'revoked', 200],
    ['already_revoked', 'revoked', 200],
    ['unsupported', 'revocation_pending', 202],
    ['failed', 'revocation_pending', 202],
    ['timeout', 'revocation_pending', 202],
  ] satisfies ReadonlyArray<readonly [UpstreamMode, string, number]>)(
    'maps %s upstream outcomes after local finalization',
    async (mode, expected, _status) => {
      const route = await harness();
      route.setMode(mode);
      await expect(route.execute()).resolves.toMatchObject({ status: expected });
      expect(route.finalizations).toHaveLength(1);
      expect(route.audit).toHaveBeenCalledTimes(1);
    },
  );

  it('does not return success when owner finalization fails', async () => {
    const route = await harness();
    route.setPurge('owner_mismatch');
    await expect(route.execute()).rejects.toBeInstanceOf(TokenBrokerRouteError);
    expect(route.finalizations).toHaveLength(1);
  });

  it('fails closed when mandatory audit intake fails', async () => {
    const route = await harness();
    route.audit.mockRejectedValueOnce(new Error('audit canary'));
    await expect(route.execute()).rejects.toThrow('audit canary');
    expect(route.finalizations).toHaveLength(0);
  });
});
