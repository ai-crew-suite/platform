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
import type {
  OAuth2HttpClient,
  OAuth2HttpRequest,
  OAuth2HttpResult,
} from '../oauth2/http-client.js';
import type { OAuth2DialectId } from '../oauth2/dialects.js';
import { verifyOidcIdToken } from '../oauth2/jwks.js';
import {
  createOidcFixture,
  oauth2Config,
  providerClock,
} from './oauth2-test-helpers.js';

class StaticHttpClient implements OAuth2HttpClient {
  public constructor(private readonly result: OAuth2HttpResult) {}

  public async request(_input: OAuth2HttpRequest): Promise<OAuth2HttpResult> {
    return this.result;
  }
}

function oidcConfig(
  dialectId: OAuth2DialectId = 'google-oidc',
): ResolvedBrokerOAuth2ProviderInstanceConfig {
  const source = oauth2Config();
  Reflect.set(source, 'dialectId', dialectId);
  Reflect.set(source, 'accountDiscovery', {
    mode: 'id-token-claims',
    accountIdPath: ['sub'],
    idTokenPath: ['id_token'],
  });
  const instance = new ProviderInstanceRegistry([source])
    .resolveRequired('provider-1');
  if (instance.configKind !== 'broker-oauth2') {
    throw new Error('expected OAuth2 config');
  }
  return instance;
}

async function verifyFixture(options: {
  readonly issuer?: string;
  readonly audience?: unknown;
  readonly expiration?: unknown;
  readonly subject?: unknown;
  readonly algorithm?: string;
  readonly wrongSignature?: boolean;
  readonly tokenKid?: string;
  readonly jwksKid?: string;
  readonly duplicate?: boolean;
  readonly dialectId?: 'rfc6749-oidc' | 'google-oidc' | 'microsoft-entra-oidc';
} = {}): Promise<Readonly<Record<string, unknown>>> {
  const fixture = createOidcFixture({
    issuer: options.issuer,
    audience: options.audience,
    expiration: options.expiration,
    subject: options.subject,
    algorithm: options.algorithm,
    wrongSignature: options.wrongSignature,
    kid: options.tokenKid,
  });
  const parsed: unknown = JSON.parse(new TextDecoder().decode(fixture.jwks));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('expected JWKS object');
  }
  const originalKeys: unknown = Object.fromEntries(Object.entries(parsed))['keys'];
  if (!Array.isArray(originalKeys)) {
    throw new Error('expected JWKS keys');
  }
  if (options.jwksKid !== undefined) {
    const key: unknown = originalKeys[0];
    if (typeof key !== 'object' || key === null || Array.isArray(key)) {
      throw new Error('expected JWK');
    }
    originalKeys[0] = {
      ...Object.fromEntries(Object.entries(key)),
      kid: options.jwksKid,
    };
  }
  const keys = options.duplicate === true
    ? [...originalKeys, originalKeys[0]]
    : originalKeys;
  const config = oidcConfig(options.dialectId);
  const deadline = new ProviderOperationDeadline(
    config,
    new AbortController().signal,
  );
  try {
    return await verifyOidcIdToken({
      token: fixture.token,
      config,
      clock: providerClock(),
      deadline,
      httpClient: new StaticHttpClient({
        status: 200,
        headers: Object.freeze({}),
        body: new TextEncoder().encode(JSON.stringify({ keys })),
      }),
    });
  } finally {
    deadline.dispose();
  }
}

describe('OIDC id-token verification', () => {
  const oidcDialectIds = [
    'rfc6749-oidc',
    'google-oidc',
    'microsoft-entra-oidc',
  ] satisfies readonly ('rfc6749-oidc' | 'google-oidc' | 'microsoft-entra-oidc')[];

  it.each(oidcDialectIds)(
    'accepts a valid %s signed token and returns verified claims',
    async dialectId => {
      await expect(verifyFixture({ dialectId })).resolves.toMatchObject({
      iss: 'https://issuer.test',
      aud: 'client-1',
      sub: 'account-1',
    });
    },
  );

  it.each([
    { issuer: 'https://other.test' },
    { audience: 'client-other' },
    { audience: ['client-1', 'client-other'] },
    { expiration: 1 },
    { subject: '' },
    { subject: { id: 'account-1' } },
    { wrongSignature: true },
    { algorithm: 'HS256' },
    { tokenKid: 'unknown', jwksKid: 'key-1' },
    { duplicate: true },
  ])('rejects an invalid signed-claim structure', async options => {
    await expect(verifyFixture(options)).rejects.toMatchObject({
      code: 'provider_identification_failed',
    });
  });

  it('never includes token or JWKS bytes in sanitized diagnostics', async () => {
    const config = oidcConfig();
    const fixture = createOidcFixture();
    const deadline = new ProviderOperationDeadline(
      config,
      new AbortController().signal,
    );
    try {
      await expect(verifyOidcIdToken({
        token: `${fixture.token}x`,
        config,
        clock: providerClock(),
        deadline,
        httpClient: new StaticHttpClient({
          status: 200,
          headers: Object.freeze({}),
          body: fixture.jwks,
        }),
      })).rejects.toSatisfy(error =>
        String(error).indexOf(fixture.token) === -1 &&
        JSON.stringify(error).indexOf('keys') === -1,
      );
    } finally {
      deadline.dispose();
    }
  });
});
