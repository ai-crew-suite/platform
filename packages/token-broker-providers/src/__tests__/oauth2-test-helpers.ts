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
import type {
  BrokerOAuth2ProviderInstanceConfig,
  BrokerClock,
} from '@ai-crew-suite/token-broker-runtime';
import { generateKeyPairSync, sign } from 'node:crypto';

/** Fixed clock used by provider conformance fixtures. */
export function providerClock(
  iso = '2026-01-01T00:00:00.000Z',
): BrokerClock {
  return { now: () => new Date(iso) };
}

/** Builds one complete unresolved OAuth2 provider declaration. */
export function oauth2Config(): BrokerOAuth2ProviderInstanceConfig {
  return {
    configKind: 'broker-oauth2',
    providerInstanceId: 'provider-1',
    displayName: 'Provider One',
    dialectId: 'rfc6749-oidc',
    providerType: 'oauth2',
    clientId: 'client-1',
    authorizationUrl: 'https://issuer.test/authorize',
    issuer: 'https://issuer.test',
    redirectUri: 'https://app.test/oauth/callback',
    tokenUrl: 'https://issuer.test/token',
    revocationUrl: 'https://issuer.test/revoke',
    jwksUrl: 'https://issuer.test/jwks',
    accountDiscovery: {
      mode: 'json-endpoint',
      url: 'https://api.test/me',
      accountIdPath: ['id'],
    },
    clientSecretRef: 'provider/secret',
    defaultScopes: ['read'],
    allowedScopes: ['read', 'write'],
    allowedApiOrigins: [
      'https://issuer.test',
      'https://api.test',
    ],
    pkceMethod: 'S256',
    requestTimeoutMs: 1_000,
    totalOperationTimeoutMs: 2_000,
  };
}

/** Generates one deterministic-shape RS256 token and matching JWKS fixture. */
export function createOidcFixture(options: {
  readonly issuer?: string;
  readonly audience?: unknown;
  readonly expiration?: unknown;
  readonly subject?: unknown;
  readonly kid?: string;
  readonly algorithm?: string;
  readonly wrongSignature?: boolean;
} = {}): {
  readonly token: string;
  readonly jwks: Uint8Array;
} {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingPair = options.wrongSignature === true
    ? generateKeyPairSync('rsa', { modulusLength: 2048 })
    : pair;
  const kid = options.kid ?? 'key-1';
  const header = {
    alg: options.algorithm ?? 'RS256',
    kid,
    typ: 'JWT',
  };
  const claims = {
    iss: options.issuer ?? 'https://issuer.test',
    aud: options.audience ?? 'client-1',
    exp: options.expiration ?? 1_767_229_200,
    sub: options.subject ?? 'account-1',
  };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = sign('RSA-SHA256', Buffer.from(signingInput), signingPair.privateKey);
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const jwks = new TextEncoder().encode(JSON.stringify({
    keys: [{
      ...jwk,
      alg: 'RS256',
      use: 'sig',
      kid,
    }],
  }));
  return {
    token: `${signingInput}.${signature.toString('base64url')}`,
    jwks,
  };
}
