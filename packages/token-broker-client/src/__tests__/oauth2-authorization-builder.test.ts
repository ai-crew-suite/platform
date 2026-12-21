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
import type { PublicOAuth2ProviderInstanceConfig } from '../contracts.js';
import {
  assertOAuthRedirectUriMatch,
  OAuth2AuthorizationBuilder,
} from '../oauth2-authorization-builder.js';

const config = {
  providerInstanceId: 'github-enterprise',
  displayName: 'GitHub Enterprise',
  dialectId: 'github-oauth2',
  clientId: 'public-client-id',
  authorizationUrl: 'https://github.example.test/login/oauth/authorize',
  issuer: 'https://github.example.test',
  redirectUri: 'https://backstage.example.test/api/oauth/callback/',
  defaultScopes: ['repo:read'],
  allowedScopes: ['repo:read', 'user:email'],
  pkceMethod: 'S256',
} satisfies PublicOAuth2ProviderInstanceConfig;

const state = 's'.repeat(32);
const challenge = 'a'.repeat(43);

describe('OAuth2AuthorizationBuilder', () => {
  const dialectIds = [
    'rfc6749-oidc',
    'github-oauth2',
    'google-oidc',
    'microsoft-entra-oidc',
    'slack-oauth2-v2',
    'atlassian-oauth2-3lo',
  ];

  it.each(dialectIds)('pins S256 and redirect behavior for %s', dialectId => {
    const url = new OAuth2AuthorizationBuilder({
      ...config,
      dialectId,
    }).build({ state, codeChallenge: challenge });
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('plain')).toBe(false);
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('scope')).toBe('repo:read');
  });

  it('builds deterministic S256 URLs with the exact configured redirect', () => {
    const builder = new OAuth2AuthorizationBuilder(config);
    const first = builder.build({ state, codeChallenge: challenge });
    const second = builder.build({ state, codeChallenge: challenge });
    expect(first.toString()).toBe(second.toString());
    expect(first.searchParams.get('code_challenge_method')).toBe('S256');
    expect(first.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(first.searchParams.get('scope')).toBe('repo:read');
  });

  it.each([
    { clientSecret: 'secret' },
    { clientSecretRef: 'secret-ref' },
    { kmsKeyId: 'key' },
    { keyProvider: 'local' },
    { vaultResolver: 'vault' },
    { vaultSecretPath: 'oauth/client' },
    { tokenUrl: 'https://github.example.test/token' },
    { revocationUrl: 'https://github.example.test/revoke' },
    { jwksUrl: 'https://github.example.test/jwks' },
    { accountDiscovery: true },
    { allowedApiOrigins: ['https://api.github.example'] },
  ])('rejects forbidden and unknown runtime config keys', extra => {
    const input = {
      ...config,
      ...extra,
    };
    expect(() => new OAuth2AuthorizationBuilder(input)).toThrow(
      'TOKEN_BROKER_OAUTH_CONFIG_INVALID',
    );
  });

  it('requires S256, safe URLs, and unique allowlisted scopes', () => {
    const invalidPkce = JSON.parse(JSON.stringify({
      ...config,
      pkceMethod: 'plain',
    }));
    expect(() => new OAuth2AuthorizationBuilder(invalidPkce)).toThrow(
      'TOKEN_BROKER_OAUTH_CONFIG_INVALID',
    );
    expect(() => new OAuth2AuthorizationBuilder({
      ...config,
      authorizationUrl: 'https://user:pass@github.example.test/auth',
    })).toThrow('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
    const builder = new OAuth2AuthorizationBuilder(config);
    expect(() => builder.build({
      state,
      codeChallenge: challenge,
      requestedScopes: ['repo:read', 'repo:read'],
    })).toThrow('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
    expect(() => builder.build({
      state,
      codeChallenge: challenge,
      requestedScopes: ['admin:write'],
    })).toThrow('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
    expect(() => builder.build({
      state,
      codeChallenge: 'v'.repeat(44),
      requestedScopes: ['repo:read'],
    })).toThrow('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
  });

  it('preserves every redirect component byte-for-byte', () => {
    const redirects = [
      'https://a.example.test:8443/path',
      'https://b.example.test/path/',
    ];
    for (const redirectUri of redirects) {
      const url = new OAuth2AuthorizationBuilder({
        ...config,
        redirectUri,
      }).build({ state, codeChallenge: challenge });
      expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    }
    expect(() => assertOAuthRedirectUriMatch(
      'https://a.example.test:8443/path',
      'https://a.example.test:8443/path',
    )).not.toThrow();
    expect(() => assertOAuthRedirectUriMatch(
      'https://a.example.test:8443/path',
      'https://b.example.test/path/',
    )).toThrow('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
  });
});
