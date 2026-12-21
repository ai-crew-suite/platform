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
import {
  createTenantRef,
  type PrincipalRef,
} from '@ai-crew-suite/workflow-core';
import {
  AtlassianCredentialExchangeAdapter,
  GitHubCredentialExchangeAdapter,
  OAuthRevisionPinStore,
} from '../index.js';

describe('deprecated provider compatibility adapters', () => {
  it('pins callback identity, revision, scopes, expiry, and account', async () => {
    const principal: PrincipalRef = {
      kind: 'user',
      entityRef: 'user:alice',
    };
    const tenantRef = createTenantRef('tenant-a');
    const store = new OAuthRevisionPinStore(async () => true);
    store.create({
      tenantId: tenantRef,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-1',
      requestedScopes: ['repo', 'read:user'],
      callbackNonce: 'nonce-1',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      providerAccountId: '123',
    });
    await expect(store.complete({
      tenantId: tenantRef,
      principalId: principal,
      connectorId: 'github',
      connectorRevisionDigest: 'sha256:revision-1',
      requestedScopes: ['repo', 'read:user'],
      callbackNonce: 'nonce-1',
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      providerAccountId: '123',
    })).resolves.toBe('completed');
  });

  it('exchanges GitHub credentials with pinned account lookup', async () => {
    const adapter = new GitHubCredentialExchangeAdapter({
      clientId: 'client',
      clientSecret: 'secret',
      fetchImpl: async url => ({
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
      redirectUri: 'https://app.test/callback',
    });
    expect(exchanged.providerAccountId).toBe('42');
    expect(adapter.verifyScopes(
      exchanged.grantedScopes,
      ['repo', 'read:user'],
    )).toBe(true);
    expect(exchanged.tokenType).toBe('Bearer');
  });

  it('provides Atlassian code, refresh, account, and scope seams', async () => {
    const adapter = new AtlassianCredentialExchangeAdapter({
      clientId: 'client',
      clientSecret: 'secret',
      fetchImpl: async url => ({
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
      redirectUri: 'https://app.test/callback',
    });
    expect(exchanged.providerAccountId).toBe('account-1');
    expect(adapter.verifyScopes(
      exchanged.grantedScopes,
      ['read:jira-work'],
    )).toBe(true);
  });
});
