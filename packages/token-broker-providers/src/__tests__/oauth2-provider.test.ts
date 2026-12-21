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
import { createTenantRef, type CredentialIntent } from '@ai-crew-suite/workflow-core';
import {
  ProviderInstanceRegistry,
  type BrokerOAuth2ProviderInstanceConfig,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuth2HttpClient,
  OAuth2HttpRequest,
  OAuth2HttpResult,
} from '../oauth2/http-client.js';
import {
  OAuth2BrokerProvider,
  type OAuth2ClientSecretRequest,
  type OAuth2ClientSecretResolver,
} from '../oauth2/provider.js';
import { oauth2Config, providerClock } from './oauth2-test-helpers.js';

const tenantRef = createTenantRef('tenant-a');
const userPrincipal = { kind: 'user', entityRef: 'user:alice' } satisfies {
  readonly kind: 'user';
  readonly entityRef: string;
};
const servicePrincipal = {
  kind: 'service',
  servicePrincipalId: 'service:test',
} satisfies {
  readonly kind: 'service';
  readonly servicePrincipalId: string;
};

class QueueHttpClient implements OAuth2HttpClient {
  public readonly requests: OAuth2HttpRequest[] = [];

  public constructor(private readonly results: readonly OAuth2HttpResult[]) {}

  public async request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult> {
    this.requests.push(input);
    const result = this.results[this.requests.length - 1];
    if (result === undefined) {
      throw new Error('unexpected request');
    }
    return result;
  }
}

class FixedSecretResolver implements OAuth2ClientSecretResolver {
  public readonly requests: OAuth2ClientSecretRequest[] = [];

  public async resolve(
    input: OAuth2ClientSecretRequest,
    _signal: AbortSignal,
  ): Promise<string> {
    this.requests.push(input);
    return 'CLIENT-SECRET-CANARY';
  }
}

function tokenResult(
  body: Readonly<Record<string, unknown>>,
  status = 200,
  headers: Readonly<Record<string, string>> = Object.freeze({}),
): OAuth2HttpResult {
  return {
    status,
    headers,
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function providerFixture(
  source: BrokerOAuth2ProviderInstanceConfig,
  results: readonly OAuth2HttpResult[],
): {
  readonly provider: OAuth2BrokerProvider;
  readonly client: QueueHttpClient;
  readonly secrets: FixedSecretResolver;
  readonly instance: ResolvedBrokerOAuth2ProviderInstanceConfig;
} {
  const registry = new ProviderInstanceRegistry([source]);
  const instance = registry.resolveRequired('provider-1');
  if (instance.configKind !== 'broker-oauth2') {
    throw new Error('expected OAuth2 config');
  }
  const client = new QueueHttpClient(results);
  const secrets = new FixedSecretResolver();
  const provider = new OAuth2BrokerProvider({
    providerInstances: registry,
    clientSecrets: secrets,
    httpClient: client,
    clock: providerClock(),
  });
  return { provider, client, secrets, instance };
}

function configWithoutDiscovery(): BrokerOAuth2ProviderInstanceConfig {
  const source = oauth2Config();
  Reflect.set(source, 'accountDiscovery', { mode: 'none' });
  return source;
}

function exchangeInput(
  instance: ResolvedBrokerOAuth2ProviderInstanceConfig,
) {
  return {
    tenantRef,
    principal: userPrincipal,
    providerInstance: instance,
    authorizationCode: 'AUTHORIZATION-CODE-CANARY',
    codeVerifier: 'PKCE-VERIFIER-CANARY',
    redirectUri: instance.redirectUri,
    requestedScopes: ['read'],
    expectedProviderAccountId: 'account-1',
  };
}

describe('OAuth2BrokerProvider lifecycle', () => {
  it('exchanges an exact code using body auth and PKCE forwarding', async () => {
    const fixture = providerFixture(configWithoutDiscovery(), [
      tokenResult({
        access_token: 'ACCESS-TOKEN-CANARY',
        refresh_token: 'REFRESH-TOKEN-CANARY',
        expires_in: 60,
        scope: 'read',
        token_type: 'Bearer',
      }),
    ]);
    const grant = await fixture.provider.exchangeCode(
      exchangeInput(fixture.instance),
      new AbortController().signal,
    );
    const request = fixture.client.requests[0];
    const form = new URLSearchParams(request?.body ?? '');
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('AUTHORIZATION-CODE-CANARY');
    expect(form.get('code_verifier')).toBe('PKCE-VERIFIER-CANARY');
    expect(form.get('redirect_uri')).toBe(fixture.instance.redirectUri);
    expect(form.get('client_secret')).toBe('CLIENT-SECRET-CANARY');
    expect(grant.providerAccountId).toBe('account-1');
    expect(grant.expiresAt.toISOString()).toBe('2026-01-01T00:01:00.000Z');
  });

  it('uses basic auth and comma scope encoding from declarative data', async () => {
    const source = configWithoutDiscovery();
    Reflect.set(source, 'dialectId', 'github-oauth2');
    const fixture = providerFixture(source, [
      tokenResult({
        access_token: 'access',
        expires_in: 60,
        scope: 'read,write',
      }),
    ]);
    await fixture.provider.exchangeCode({
      ...exchangeInput(fixture.instance),
      requestedScopes: ['read', 'write'],
    }, new AbortController().signal);
    const request = fixture.client.requests[0];
    const form = new URLSearchParams(request?.body ?? '');
    expect(form.get('scope')).toBe('read,write');
    expect(form.has('client_secret')).toBe(false);
    expect(request?.headers['Authorization'])
      .toBe(`Basic ${Buffer.from('client-1:CLIENT-SECRET-CANARY').toString('base64')}`);
  });

  it('rejects redirect URI substitution and scope expansion before dispatch', async () => {
    const fixture = providerFixture(configWithoutDiscovery(), [
      tokenResult({ access_token: 'unused', expires_in: 60 }),
    ]);
    await expect(fixture.provider.exchangeCode({
      ...exchangeInput(fixture.instance),
      redirectUri: 'https://app.test/oauth/callback/other',
    }, new AbortController().signal)).rejects.toMatchObject({
      code: 'provider_configuration_error',
    });
    await expect(fixture.provider.exchangeCode({
      ...exchangeInput(fixture.instance),
      requestedScopes: ['unlisted'],
    }, new AbortController().signal)).rejects.toThrow();
    expect(fixture.client.requests).toHaveLength(0);
  });

  it('preserves an optional old refresh token and rotates a supplied one', async () => {
    const noRotation = providerFixture(configWithoutDiscovery(), [
      tokenResult({
        access_token: 'access-new',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    const preserved = await noRotation.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: noRotation.instance,
      refreshToken: 'refresh-old',
      providerAccountId: 'account-1',
      requiredScopes: ['read'],
    }, new AbortController().signal);
    expect(preserved.status === 'rotated' &&
      preserved.grant.refreshToken).toBe('refresh-old');

    const rotated = providerFixture(configWithoutDiscovery(), [
      tokenResult({
        access_token: 'access-new',
        refresh_token: 'refresh-new',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    const result = await rotated.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: rotated.instance,
      refreshToken: 'refresh-old',
      providerAccountId: 'account-1',
      requiredScopes: ['read'],
    }, new AbortController().signal);
    expect(result.status === 'rotated' &&
      result.grant.refreshToken).toBe('refresh-new');
  });

  it('fails closed when mandatory refresh rotation is omitted', async () => {
    const source = configWithoutDiscovery();
    Reflect.set(source, 'dialectId', 'atlassian-oauth2-3lo');
    const fixture = providerFixture(source, [
      tokenResult({
        access_token: 'access-new',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    await expect(fixture.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: fixture.instance,
      refreshToken: 'single-use-refresh',
      providerAccountId: 'account-1',
      requiredScopes: ['read'],
    }, new AbortController().signal)).resolves.toEqual({
      status: 'transient_failure',
    });
  });

  it.each([
    {
      response: tokenResult({ error: 'invalid_grant' }, 400),
      expected: { status: 'access_lost', cause: 'refresh_rejected' },
    },
    {
      response: tokenResult({}, 401),
      expected: { status: 'access_lost', cause: 'refresh_rejected' },
    },
    {
      response: tokenResult({}, 403),
      expected: {
        status: 'insufficient_permission',
        missingScopes: ['read'],
      },
    },
    {
      response: tokenResult({}, 429, Object.freeze({
        'retry-after': '15',
      })),
      expected: { status: 'transient_failure', retryAfterSeconds: 15 },
    },
    {
      response: tokenResult({}, 503),
      expected: { status: 'transient_failure' },
    },
  ])('normalizes a closed refresh result', async ({ response, expected }) => {
    const fixture = providerFixture(configWithoutDiscovery(), [response]);
    await expect(fixture.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: fixture.instance,
      refreshToken: 'refresh-old',
      providerAccountId: 'account-1',
      requiredScopes: ['read'],
    }, new AbortController().signal)).resolves.toEqual(expected);
  });

  it('returns account mismatch before a refreshed grant is exposed', async () => {
    const source = oauth2Config();
    const fixture = providerFixture(source, [
      tokenResult({
        access_token: 'access',
        expires_in: 60,
        scope: 'read',
      }),
      tokenResult({ id: 'account-other' }),
    ]);
    await expect(fixture.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: fixture.instance,
      refreshToken: 'refresh-old',
      providerAccountId: 'account-1',
      requiredScopes: ['read'],
    }, new AbortController().signal)).resolves.toEqual({
      status: 'access_lost',
      cause: 'provider_account_mismatch',
    });
  });

  it('reports granted-scope downgrade with a closed insufficient result', async () => {
    const fixture = providerFixture(configWithoutDiscovery(), [
      tokenResult({
        access_token: 'access',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    await expect(fixture.provider.refreshCredential({
      tenantRef,
      principal: userPrincipal,
      connectionId: 'connection-1',
      providerInstance: fixture.instance,
      refreshToken: 'refresh-old',
      providerAccountId: 'account-1',
      requiredScopes: ['read', 'write'],
    }, new AbortController().signal)).resolves.toEqual({
      status: 'insufficient_permission',
      missingScopes: ['write'],
    });
  });

  it('revokes, recognizes invalid tokens, and supports explicit absence', async () => {
    const fixture = providerFixture(configWithoutDiscovery(), [
      tokenResult({}, 200),
      tokenResult({ error: 'invalid_token' }, 400),
    ]);
    const common = {
      tenantRef,
      principal: userPrincipal,
      providerInstance: fixture.instance,
      accessToken: 'ACCESS-TOKEN-CANARY',
      connectionId: 'connection-1',
    };
    await expect(fixture.provider.revokeGrant(
      common,
      new AbortController().signal,
    )).resolves.toBe('revoked');
    await expect(fixture.provider.revokeGrant(
      common,
      new AbortController().signal,
    )).resolves.toBe('already_revoked');

    const withoutRevocation = configWithoutDiscovery();
    Reflect.set(withoutRevocation, 'revocationUrl', undefined);
    const unsupported = providerFixture(withoutRevocation, []);
    await expect(unsupported.provider.revokeGrant({
      ...common,
      providerInstance: unsupported.instance,
    }, new AbortController().signal)).resolves.toBe('unsupported');
  });

  it('resolves only configured client-credentials service grants', async () => {
    const source = configWithoutDiscovery();
    Reflect.set(source, 'serviceCredential', {
      grantType: 'client_credentials',
      providerAccountId: 'service-account',
    });
    const fixture = providerFixture(source, [
      tokenResult({
        access_token: 'service-access',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    const lease = await fixture.provider.resolveServiceCredential({
      tenantRef,
      principal: servicePrincipal,
      providerInstance: fixture.instance,
      destinationOrigin: 'https://api.test',
      requiredScopes: ['read'],
    }, new AbortController().signal);
    expect(lease.providerAccountId).toBe('service-account');
    expect(new URLSearchParams(
      fixture.client.requests[0]?.body ?? '',
    ).get('grant_type')).toBe('client_credentials');

    const unconfigured = providerFixture(configWithoutDiscovery(), []);
    await expect(unconfigured.provider.resolveServiceCredential({
      tenantRef,
      principal: servicePrincipal,
      providerInstance: unconfigured.instance,
      destinationOrigin: 'https://api.test',
      requiredScopes: ['read'],
    }, new AbortController().signal)).rejects.toMatchObject({
      code: 'provider_configuration_error',
    });
  });

  it('bridges an exact service intent and rejects user standing', async () => {
    const source = configWithoutDiscovery();
    Reflect.set(source, 'serviceCredential', {
      grantType: 'client_credentials',
      providerAccountId: 'service-account',
    });
    const fixture = providerFixture(source, [
      tokenResult({
        access_token: 'service-access',
        expires_in: 60,
        scope: 'read',
      }),
    ]);
    const intent: CredentialIntent = {
      runId: 'run-1',
      operationKey: 'operation-1',
      attempt: 1,
      tenantRef,
      principal: servicePrincipal,
      capabilityId: 'test.read',
      standing: 'service',
      destination: {
        providerInstanceId: 'provider-1',
        origin: 'https://api.test',
      },
      requiredPermissions: ['read'],
    };
    const context = {
      tenantRef,
      principal: servicePrincipal,
      providerInstance: fixture.instance,
      destinationOrigin: 'https://api.test',
      requiredScopes: ['read'],
    };
    await expect(fixture.provider.exchangeIntent(
      intent,
      context,
      new AbortController().signal,
    )).resolves.toMatchObject({ providerAccountId: 'service-account' });
    await expect(fixture.provider.exchangeIntent(
      { ...intent, standing: 'user', connectionId: 'connection-1' },
      context,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'provider_configuration_error' });
  });
});
