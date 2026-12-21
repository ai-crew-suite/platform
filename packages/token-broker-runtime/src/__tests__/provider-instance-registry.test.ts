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

    const badDialect = oauthConfig();
    Reflect.set(badDialect, 'dialectId', 'unknown');
    expect(() => new ProviderInstanceRegistry([badDialect])).toThrow();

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
    expect(Object.isFrozen(resolved.accountDiscovery?.accountIdPath)).toBe(true);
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
});
