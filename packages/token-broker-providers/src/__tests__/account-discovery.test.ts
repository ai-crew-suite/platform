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
  ProviderInstanceRegistry,
  ProviderOperationDeadline,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import { discoverProviderAccount } from '../oauth2/account-discovery.js';
import { resolveOAuth2Dialect } from '../oauth2/dialects.js';
import type {
  OAuth2HttpClient,
  OAuth2HttpRequest,
  OAuth2HttpResult,
} from '../oauth2/http-client.js';
import { extractBoundedPath } from '../oauth2/path.js';
import {
  createOidcFixture,
  oauth2Config,
  providerClock,
} from './oauth2-test-helpers.js';

class FixtureHttpClient implements OAuth2HttpClient {
  public readonly requests: OAuth2HttpRequest[] = [];

  public constructor(
    private readonly results: readonly OAuth2HttpResult[],
  ) {}

  public async request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult> {
    this.requests.push(input);
    const result = this.results[this.requests.length - 1];
    if (result === undefined) {
      throw new Error('unexpected request');
    }
    return result;
  }
}

function discoveryConfig(
  mode: 'none' | 'oidc-userinfo' | 'json-endpoint' | 'id-token-claims',
): ResolvedBrokerOAuth2ProviderInstanceConfig {
  const source = oauth2Config();
  Reflect.set(source, 'accountDiscovery', mode === 'none'
    ? { mode }
    : mode === 'id-token-claims'
      ? {
          mode,
          accountIdPath: ['sub'],
          idTokenPath: ['id_token'],
        }
      : {
          mode,
          url: 'https://api.test/me',
          accountIdPath: ['account', 'id'],
        });
  const instance = new ProviderInstanceRegistry([source])
    .resolveRequired('provider-1');
  if (instance.configKind !== 'broker-oauth2') {
    throw new Error('expected OAuth2 config');
  }
  return instance;
}

async function discover(options: {
  readonly config: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly client: OAuth2HttpClient;
  readonly tokenPayload?: Readonly<Record<string, unknown>>;
  readonly expectedProviderAccountId?: string;
}): Promise<string> {
  const deadline = new ProviderOperationDeadline(
    options.config,
    new AbortController().signal,
  );
  try {
    return await discoverProviderAccount({
      config: options.config,
      dialect: resolveOAuth2Dialect(options.config),
      tokenPayload: options.tokenPayload ?? Object.freeze({}),
      accessToken: 'ACCESS-TOKEN-CANARY',
      expectedProviderAccountId: options.expectedProviderAccountId,
      httpClient: options.client,
      deadline,
      clock: providerClock(),
    });
  } finally {
    deadline.dispose();
  }
}

describe('account discovery', () => {
  it('uses the expected ID for mode none without a network fallback', async () => {
    const client = new FixtureHttpClient([]);
    await expect(discover({
      config: discoveryConfig('none'),
      client,
      expectedProviderAccountId: 'account-1',
    })).resolves.toBe('account-1');
    expect(client.requests).toHaveLength(0);
  });

  const endpointModes: readonly ('oidc-userinfo' | 'json-endpoint')[] = [
    'oidc-userinfo',
    'json-endpoint',
  ];

  it.each(endpointModes)(
    'extracts an own-property ID for %s',
    async mode => {
      const client = new FixtureHttpClient([{
        status: 200,
        headers: Object.freeze({}),
        body: new TextEncoder().encode(JSON.stringify({
          account: { id: 42 },
        })),
      }]);
      await expect(discover({
        config: discoveryConfig(mode),
        client,
      })).resolves.toBe('42');
      expect(client.requests[0]?.headers['Authorization'])
        .toBe('Bearer ACCESS-TOKEN-CANARY');
    },
  );

  it('verifies id-token claims before extracting the account ID', async () => {
    const fixture = createOidcFixture();
    const client = new FixtureHttpClient([{
      status: 200,
      headers: Object.freeze({}),
      body: fixture.jwks,
    }]);
    await expect(discover({
      config: discoveryConfig('id-token-claims'),
      client,
      tokenPayload: Object.freeze({ id_token: fixture.token }),
    })).resolves.toBe('account-1');
  });

  it.each([
    undefined,
    '',
    '   ',
    {},
    [],
  ])('rejects a missing or non-canonical account ID', async accountId => {
    const client = new FixtureHttpClient([{
      status: 200,
      headers: Object.freeze({}),
      body: new TextEncoder().encode(JSON.stringify({
        account: { id: accountId },
      })),
    }]);
    await expect(discover({
      config: discoveryConfig('json-endpoint'),
      client,
    })).rejects.toMatchObject({ code: 'provider_identification_failed' });
  });

  it('fails closed on account mismatch without trying another identity source', async () => {
    const client = new FixtureHttpClient([{
      status: 200,
      headers: Object.freeze({}),
      body: new TextEncoder().encode(JSON.stringify({
        account: { id: 'account-other' },
      })),
    }]);
    await expect(discover({
      config: discoveryConfig('json-endpoint'),
      client,
      expectedProviderAccountId: 'account-1',
    })).rejects.toMatchObject({ code: 'provider_account_mismatch' });
    expect(client.requests).toHaveLength(1);
  });

  it('rejects inherited and dangerous path segments', () => {
    expect(() => extractBoundedPath(
      Object.freeze({ safe: true }),
      ['__proto__', 'polluted'],
    )).toThrow();
    expect(() => extractBoundedPath(
      Object.freeze({ safe: true }),
      Array.from({ length: 17 }, (_, index) => `segment-${index}`),
    )).toThrow();
  });
});
