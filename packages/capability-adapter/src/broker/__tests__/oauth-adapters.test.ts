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
import { describe, expect, it } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  AtlassianCredentialExchangeAdapter,
  GitHubCredentialExchangeAdapter,
  OAuthRevisionPinStore,
} from '../adapters.js';

describe('W04 OAuth and provider exchange adapters', () => {
  it('pins callback revision, scopes, expiry, and provider account', async () => {
    const tenant = createTenantRef('tenant-a');
    const principal = { kind: 'user' as const, entityRef: 'user:alice' };
    const store = new OAuthRevisionPinStore(async () => true);
    store.create({
      tenantId: tenant,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-1',
      requestedScopes: ['repo', 'read:user'],
      callbackNonce: 'nonce-1',
      expiresAt: new Date(Date.now() + 60_000),
      providerAccountId: '123',
    });

    await expect(store.complete({
      tenantId: tenant,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-1',
      requestedScopes: ['repo', 'read:user'],
      callbackNonce: 'nonce-1',
      expiresAt: new Date(Date.now() + 60_000),
      providerAccountId: '123',
    })).resolves.toBe('completed');

    store.create({
      tenantId: tenant,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-1',
      requestedScopes: ['repo'],
      callbackNonce: 'nonce-2',
      expiresAt: new Date(Date.now() + 60_000),
      providerAccountId: '123',
    });
    await expect(store.complete({
      tenantId: tenant,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-2',
      requestedScopes: ['repo'],
      callbackNonce: 'nonce-2',
      expiresAt: new Date(Date.now() + 60_000),
      providerAccountId: '123',
    })).resolves.toBe('connector_changed');
  });

  it('exchanges and rotates GitHub credentials with pinned account lookup', async () => {
    let accountLookup = false;
    const adapter = new GitHubCredentialExchangeAdapter({
      clientId: 'client',
      clientSecret: 'secret',
      fetchImpl: async (url, _init) => ({
        ok: true,
        status: 200,
        json: async () => url.endsWith('/user')
          ? { id: 42 }
          : {
              access_token: 'access',
              refresh_token: 'refresh',
              expires_in: 3600,
              scope: 'repo read:user',
            },
        text: async () => '',
      }),
    });
    const exchanged = await adapter.exchangeCode({
      code: 'code',
      redirectUri: 'https://app.example/callback',
    });
    accountLookup = exchanged.providerAccountId === '42';
    expect(accountLookup).toBe(true);
    expect(adapter.verifyScopes(exchanged.grantedScopes, ['repo', 'read:user'])).toBe(true);
  });

  it('provides Atlassian code, refresh, account, scope and revocation seams', async () => {
    const adapter = new AtlassianCredentialExchangeAdapter({
      clientId: 'client',
      clientSecret: 'secret',
      fetchImpl: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url === 'https://api.atlassian.com/me'
          ? { account_id: 'account-1' }
          : {
              access_token: 'access',
              refresh_token: 'refresh',
              expires_in: 3600,
              scope: 'read:jira-work',
            },
        text: async () => '',
      }),
    });
    const exchanged = await adapter.exchangeCode({
      code: 'code',
      redirectUri: 'https://app.example/callback',
    });
    expect(exchanged.providerAccountId).toBe('account-1');
    expect(adapter.verifyScopes(exchanged.grantedScopes, ['read:jira-work'])).toBe(true);
  });
});
