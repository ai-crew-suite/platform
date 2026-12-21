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
import { ProviderInstanceRegistry } from '../provider-instance/registry.js';
import { oauthConfig } from './test-helpers.js';

describe('ProviderInstanceRegistry', () => {
  it('applies closed timeout and concurrency defaults', () => {
    const registry = new ProviderInstanceRegistry([oauthConfig()]);
    const resolved = registry.resolveRequired('provider-1');
    expect(resolved.requestTimeoutMs).toBe(10_000);
    expect(resolved.totalOperationTimeoutMs).toBe(20_000);
    expect(resolved.maxConcurrentUpstreamRequests).toBe(16);
  });

  it.each([
    ['requestTimeoutMs', 499],
    ['requestTimeoutMs', 30_001],
    ['totalOperationTimeoutMs', 999],
    ['totalOperationTimeoutMs', 60_001],
  ])('rejects an out-of-range %s value', (field, value) => {
    const config = oauthConfig();
    Reflect.set(config, field, value);
    expect(() => new ProviderInstanceRegistry([config])).toThrow();
  });

  it.each([
    ['requestTimeoutMs', 500],
    ['requestTimeoutMs', 30_000],
    ['totalOperationTimeoutMs', 1_000],
    ['totalOperationTimeoutMs', 60_000],
  ])('accepts a boundary %s value when the other timeout remains valid', (field, value) => {
    const config = oauthConfig();
    if (field === 'requestTimeoutMs' && value === 30_000) {
      Reflect.set(config, 'totalOperationTimeoutMs', 60_000);
    }
    if (field === 'totalOperationTimeoutMs' && value === 1_000) {
      Reflect.set(config, 'requestTimeoutMs', 500);
    }
    Reflect.set(config, field, value);
    expect(() => new ProviderInstanceRegistry([config])).not.toThrow();
  });

  it('rejects duplicate identifiers and a total budget below request time', () => {
    expect(() => new ProviderInstanceRegistry([
      oauthConfig(),
      oauthConfig(),
    ])).toThrow(/DUPLICATE/);
    const config = oauthConfig();
    Reflect.set(config, 'requestTimeoutMs', 20_000);
    Reflect.set(config, 'totalOperationTimeoutMs', 10_000);
    expect(() => new ProviderInstanceRegistry([config])).toThrow();
  });

  it.each([
    'https://api.test/',
    'https://api.test/path',
    'https://api.test?query=1',
    'https://api.test#fragment',
    'https://user@api.test',
    'http://api.test',
  ])('rejects a noncanonical origin declaration %s', origin => {
    const config = oauthConfig();
    Reflect.set(config, 'allowedApiOrigins', [origin]);
    expect(() => new ProviderInstanceRegistry([config])).toThrow();
  });

  it('rejects unknown, mixed, secret, sovereignty, and malformed keys', () => {
    const unknown = oauthConfig();
    Reflect.set(unknown, 'unexpected', true);
    expect(() => new ProviderInstanceRegistry([unknown])).toThrow(/unknown key/);

    const secret = oauthConfig();
    Reflect.set(secret, 'clientSecret', 'raw-secret');
    expect(() => new ProviderInstanceRegistry([secret])).toThrow();

    const publicFieldMix = oauthConfig();
    Reflect.set(publicFieldMix, 'custodyMode', 'external-broker');
    expect(() => new ProviderInstanceRegistry([publicFieldMix])).toThrow();

    const badPkce = oauthConfig();
    Reflect.set(badPkce, 'pkceMethod', 'plain');
    expect(() => new ProviderInstanceRegistry([badPkce])).toThrow();

    const badEndpoint = oauthConfig();
    Reflect.set(badEndpoint, 'tokenUrl', 'http://issuer.test/token');
    expect(() => new ProviderInstanceRegistry([badEndpoint])).toThrow();
  });

  it('deep freezes broker and public values and isolates source mutation', () => {
    const config = oauthConfig();
    const mutableScopes = ['read', 'write'];
    const mutableOrigins = ['https://api.test'];
    Reflect.set(config, 'allowedScopes', mutableScopes);
    Reflect.set(config, 'allowedApiOrigins', mutableOrigins);
    const registry = new ProviderInstanceRegistry([config]);
    const resolved = registry.resolveRequired('provider-1');
    const catalog = registry.publicCatalog();
    mutableScopes.splice(0, 1);
    mutableOrigins.push('https://mutated.test');
    if (resolved.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth config');
    }
    expect(resolved.allowedScopes).toEqual(['read', 'write']);
    expect(resolved.allowedApiOrigins).toEqual(['https://api.test']);
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.allowedScopes)).toBe(true);
    expect(Object.isFrozen(resolved.accountDiscovery)).toBe(true);
    if (
      resolved.accountDiscovery === undefined ||
      resolved.accountDiscovery.mode === 'none'
    ) {
      throw new Error('expected configured account discovery');
    }
    expect(Object.isFrozen(resolved.accountDiscovery.accountIdPath)).toBe(true);
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog[0])).toBe(true);
    expect(Object.keys(catalog[0] ?? {})).toEqual([
      'providerInstanceId',
      'displayName',
      'dialectId',
      'clientId',
      'authorizationUrl',
      'issuer',
      'redirectUri',
      'defaultScopes',
      'allowedScopes',
      'pkceMethod',
    ]);
  });

  it('keeps dialect configuration, discovery, and service config deeply frozen', () => {
    const config = oauthConfig();
    Reflect.set(config, 'dialectOverrides', {
      tokenAuthMethod: 'body',
      tokenPaths: {
        accessToken: ['token', 'access'],
        refreshToken: ['token', 'refresh'],
        expiresIn: ['expires_in'],
        scope: ['scope'],
        idToken: ['id_token'],
      },
    });
    Reflect.set(config, 'accountDiscovery', {
      mode: 'id-token-claims',
      accountIdPath: ['sub'],
      idTokenPath: ['id_token'],
    });
    Reflect.set(config, 'serviceCredential', {
      grantType: 'client_credentials',
      providerAccountId: 'service-account',
    });
    const resolved = new ProviderInstanceRegistry([config])
      .resolveRequired('provider-1');
    if (resolved.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth config');
    }
    expect(Object.isFrozen(resolved.dialectOverrides)).toBe(true);
    expect(Object.isFrozen(resolved.dialectOverrides?.tokenPaths)).toBe(true);
    expect(
      Object.isFrozen(resolved.dialectOverrides?.tokenPaths?.accessToken),
    ).toBe(true);
    expect(Object.isFrozen(resolved.serviceCredential)).toBe(true);
    expect(Object.isFrozen(resolved.accountDiscovery)).toBe(true);
  });

  it.each([
    {
      mode: 'oidc-userinfo',
      url: 'https://api.test/me',
      accountIdPath: ['sub'],
      unexpected: true,
    },
    {
      mode: 'id-token-claims',
      accountIdPath: ['sub'],
      idTokenPath: ['id_token'],
      url: 'https://api.test/unused',
    },
    {
      mode: 'none',
      url: 'https://api.test/unused',
    },
  ])('rejects an inexact account discovery object', accountDiscovery => {
    const config = oauthConfig();
    Reflect.set(config, 'accountDiscovery', accountDiscovery);
    expect(() => new ProviderInstanceRegistry([config])).toThrow();
  });

  it('rejects dangerous and oversized token paths', () => {
    const dangerous = oauthConfig();
    Reflect.set(dangerous, 'dialectOverrides', {
      tokenPaths: {
        accessToken: ['__proto__'],
        refreshToken: ['refresh_token'],
        expiresIn: ['expires_in'],
        scope: ['scope'],
        idToken: ['id_token'],
      },
    });
    expect(() => new ProviderInstanceRegistry([dangerous])).toThrow();

    const oversized = oauthConfig();
    Reflect.set(oversized, 'accountDiscovery', {
      mode: 'json-endpoint',
      url: 'https://api.test/me',
      accountIdPath: Array.from({ length: 17 }, (_, index) => `part-${index}`),
    });
    expect(() => new ProviderInstanceRegistry([oversized])).toThrow();
  });

  it('rejects id-token discovery without a JWKS endpoint', () => {
    const config = oauthConfig();
    Reflect.set(config, 'jwksUrl', undefined);
    Reflect.set(config, 'accountDiscovery', {
      mode: 'id-token-claims',
      accountIdPath: ['sub'],
      idTokenPath: ['id_token'],
    });
    expect(() => new ProviderInstanceRegistry([config])).toThrow(/jwksUrl/);
  });

  it('accepts the exact loopback endpoint only with explicit opt-in', () => {
    const config = oauthConfig();
    Reflect.set(config, 'allowPrivateEndpoints', true);
    Reflect.set(config, 'allowedApiOrigins', ['http://127.0.0.1:8080']);
    Reflect.set(config, 'tokenUrl', 'http://127.0.0.1:8080/token');
    Reflect.set(config, 'accountDiscovery', {
      mode: 'none',
    });
    expect(() => new ProviderInstanceRegistry([config])).not.toThrow();
  });

  it('exposes registry-owned OAuth identities and isolates permits', async () => {
    const firstConfig = oauthConfig();
    Reflect.set(firstConfig, 'maxConcurrentUpstreamRequests', 1);
    const secondConfig = oauthConfig();
    Reflect.set(secondConfig, 'providerInstanceId', 'provider-2');
    const registry = new ProviderInstanceRegistry([firstConfig, secondConfig]);
    expect(registry.all()[0]).toBe(registry.oauth2Instances()[0]);
    let release: () => void = () => undefined;
    let markStarted: () => void = () => undefined;
    const blocked = new Promise<void>(resolve => {
      release = resolve;
    });
    const started = new Promise<void>(resolve => {
      markStarted = resolve;
    });
    const first = registry.runUpstream('provider-1', async () => {
      markStarted();
      await blocked;
    });
    await started;
    await expect(registry.runUpstream(
      'provider-1',
      async () => undefined,
    )).rejects.toMatchObject({
      code: 'UPSTREAM_CONCURRENCY_LIMITED',
      retryAfterSeconds: 1,
    });
    await expect(registry.runUpstream(
      'provider-2',
      async () => 'isolated',
    )).resolves.toBe('isolated');
    release();
    await first;
    await expect(registry.runUpstream(
      'provider-1',
      async () => 'released',
    )).resolves.toBe('released');
  });
});
