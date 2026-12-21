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
import { assertProviderDispatch } from '../provider-instance/dispatch-guards.js';
import { ProviderInstanceRegistry } from '../provider-instance/registry.js';
import { oauthConfig } from './test-helpers.js';

describe('provider dispatch guards', () => {
  it('accepts the exact origin and scope ceiling', () => {
    const registry = new ProviderInstanceRegistry([oauthConfig()]);
    expect(() => assertProviderDispatch(
      registry.resolveRequired('provider-1'),
      {
        destinationOrigin: 'https://api.test',
        requiredScopes: ['read'],
      },
    )).not.toThrow();
  });

  it.each([
    'http://api.test',
    'https://other.test',
    'https://api.test/',
    'https://api.test:443',
  ])('rejects destination drift %s', destinationOrigin => {
    const config = registryConfig();
    expect(() => assertProviderDispatch(config, {
      destinationOrigin,
      requiredScopes: ['read'],
    })).toThrow();
  });

  it.each([
    { scopes: ['unknown'] },
    { scopes: ['read', 'read'] },
    { scopes: [''] },
  ])('rejects an invalid required scope list', ({ scopes }) => {
    const config = registryConfig();
    expect(() => assertProviderDispatch(config, {
      destinationOrigin: 'https://api.test',
      requiredScopes: scopes,
    })).toThrow();
  });

  it.each([
    { issuer: 'https://other.test' },
    { cloudAccountId: 'account-other' },
    { region: 'us-other' },
    { accountDiscoveryEndpoint: 'https://other.test/me' },
    { kmsEndpoint: 'https://kms.other.test' },
    { secretManagerEndpoint: 'https://secrets.other.test' },
    { upstreamEndpoint: 'https://issuer.test/other' },
  ])('rejects sovereignty and endpoint mismatch before dispatch', override => {
    const source = oauthConfig();
    Reflect.set(source, 'approvedIssuers', ['https://issuer.test']);
    Reflect.set(source, 'cloudAccountScope', 'account-1');
    Reflect.set(source, 'allowedRegions', ['us-east']);
    Reflect.set(source, 'pinnedKmsEndpoint', 'https://kms.test');
    Reflect.set(
      source,
      'pinnedSecretManagerEndpoint',
      'https://secrets.test',
    );
    const registry = new ProviderInstanceRegistry([source]);
    const evidence = {
      destinationOrigin: 'https://api.test',
      requiredScopes: ['read'],
      upstreamEndpoint: 'https://issuer.test/token',
      issuer: 'https://issuer.test',
      cloudAccountId: 'account-1',
      region: 'us-east',
      accountDiscoveryEndpoint: 'https://api.test/me',
      kmsEndpoint: 'https://kms.test',
      secretManagerEndpoint: 'https://secrets.test',
      ...override,
    };
    expect(() => assertProviderDispatch(
      registry.resolveRequired('provider-1'),
      evidence,
    )).toThrow();
  });

  it('cannot be altered through a mutated source declaration', () => {
    const source = oauthConfig();
    const origins = ['https://api.test'];
    Reflect.set(source, 'allowedApiOrigins', origins);
    const registry = new ProviderInstanceRegistry([source]);
    origins[0] = 'https://evil.test';
    expect(() => assertProviderDispatch(
      registry.resolveRequired('provider-1'),
      {
        destinationOrigin: 'https://evil.test',
        requiredScopes: ['read'],
      },
    )).toThrow();
  });
});

function registryConfig() {
  return new ProviderInstanceRegistry([oauthConfig()])
    .resolveRequired('provider-1');
}
