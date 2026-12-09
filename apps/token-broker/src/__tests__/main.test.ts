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
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createTokenBrokerApp, validateTokenBrokerRuntimeConfig } from '../main.js';

describe('token broker runtime configuration', () => {
  it('requires a separate break-glass token and an authenticator when mTLS is required', () => {
    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'worker-token',
    })).toThrow('distinct BREAK_GLASS_TOKEN');

    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    })).toThrow('no workload authenticator');

    expect(validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    }, true).mtlsRequired).toBe(true);
  });
});

describe('token broker reauthentication verification', () => {
  it('checks run binding, account, completed consent pins, and granted scopes', async () => {
    let providerAccountId = 'account-1';
    let connectionStatus = 'connected';
    let grantedScopes = ['repo', 'read:user'];
    const app = createTokenBrokerApp({
      config: {
        port: 8080,
        internalServiceToken: 'worker-token',
        breakGlassToken: 'admin-token',
      },
      runStore: {
        getRun: async () => ({
          applicationOwned: {
            runId: 'run-1',
            tenantRef: 'tenant-a',
            principalRef: 'user:user:default/alice',
            runIdentity: {
              identityVersion: 1,
              tenantRef: 'tenant-a',
              initiator: { kind: 'user', entityRef: 'user:default/alice' },
              connectionBindings: [{
                connectionId: 'connection-1',
                providerInstanceId: 'github',
                standing: 'user',
              }],
            },
          },
        }),
      } as never,
      credentialStore: {
        getMetadata: async () => ({
          connectionId: 'connection-1',
          tenantRef: 'tenant-a',
          principal: { kind: 'user', entityRef: 'user:default/alice' },
          providerInstanceId: 'github',
          providerAccountId,
          status: connectionStatus,
          generation: 1,
          grantedPermissions: grantedScopes,
        }),
        listBindingMetadata: async () => [{
          connectionId: 'connection-1',
          tenantRef: 'tenant-a',
          principal: { kind: 'user' as const, entityRef: 'user:default/alice' },
          providerInstanceId: 'github',
          status: connectionStatus as 'connected' | 'revoked',
        }],
      } as never,
      oauthConsentFlowStore: {
        get: async () => ({
          tenantId: 'tenant-a',
          principalId: 'user:user:default/alice',
          connectorId: 'github',
          connectorRevisionDigest: 'sha256:connector-1',
          requestedScopes: ['repo', 'read:user'],
          callbackNonce: 'consent-1',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          providerAccountId: 'account-1',
          status: 'completed',
        }),
      } as never,
      exchangeAdapter: {} as never,
      auditLogSink: {} as never,
      engine: {} as never,
    });
    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}/internal/v1/connections/verify-reauth`;
    const lookupEndpoint = `http://127.0.0.1:${address.port}/internal/v1/connections/lookup`;
    const principal = { kind: 'user', entityRef: 'user:default/alice' };
    const lookup = await fetch(lookupEndpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer worker-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tenantRef: 'tenant-a',
        principal,
      }),
    });
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toEqual({
      connections: [{
        connectionId: 'connection-1',
        tenantRef: 'tenant-a',
        principal,
        providerInstanceId: 'github',
        status: 'connected',
      }],
    });
    const request = async () => await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer worker-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        runId: 'run-1',
        tenantRef: 'tenant-a',
        principal,
        connectionId: 'connection-1',
        consentRef: 'consent-1',
        providerInstanceId: 'github',
      }),
    });
    try {
      const verified = await request();
      expect(verified.status).toBe(200);
      expect(await verified.json()).toEqual({ outcome: 'verified' });

      providerAccountId = 'different-account';
      const accountMismatch = await request();
      expect(await accountMismatch.json()).toEqual({ outcome: 'account_mismatch' });

      providerAccountId = 'account-1';
      grantedScopes = ['repo'];
      const scopeMismatch = await request();
      expect(await scopeMismatch.json()).toEqual({ outcome: 'not_completed' });

      grantedScopes = ['repo', 'read:user'];
      connectionStatus = 'revoked';
      const revoked = await request();
      expect(revoked.status).toBe(403);
      expect(await revoked.json()).toEqual({ outcome: 'access_revoked' });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error =>
        error ? reject(error) : resolve(),
      ));
    }
  });
});
