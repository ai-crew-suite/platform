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
import { ProviderInstanceRegistry } from '@ai-crew-suite/token-broker-runtime';
import {
  OAUTH2_DIALECTS,
  resolveOAuth2Dialect,
  type OAuth2DialectId,
} from '../oauth2/dialects.js';
import { oauth2Config } from './oauth2-test-helpers.js';

const dialectIds: readonly OAuth2DialectId[] = [
  'rfc6749-oidc',
  'github-oauth2',
  'google-oidc',
  'microsoft-entra-oidc',
  'slack-oauth2-v2',
  'atlassian-oauth2-3lo',
];

describe('OAuth2 dialect presets', () => {
  it.each(dialectIds)('freezes the %s descriptor and token paths', id => {
    const dialect = OAUTH2_DIALECTS[id];
    expect(Object.isFrozen(dialect)).toBe(true);
    expect(Object.isFrozen(dialect.tokenPaths)).toBe(true);
    expect(Object.values(dialect.tokenPaths).every(Object.isFrozen)).toBe(true);
  });

  it.each(dialectIds)('resolves %s through one oauth2 provider type', id => {
    const source = oauth2Config();
    Reflect.set(source, 'dialectId', id);
    Reflect.set(source, 'accountDiscovery', { mode: 'none' });
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    expect(resolveOAuth2Dialect(instance).id).toBe(id);
    expect(instance.providerType).toBe('oauth2');
    expect(instance.pkceMethod).toBe('S256');
  });

  it('merges overrides without mutating a preset', () => {
    const source = oauth2Config();
    Reflect.set(source, 'dialectOverrides', {
      tokenAuthMethod: 'basic',
      scopeDelimiter: ',',
      tokenPaths: {
        accessToken: ['data', 'token'],
        refreshToken: ['data', 'refresh'],
        expiresIn: ['data', 'expires'],
        scope: ['data', 'scope'],
        idToken: ['data', 'id'],
      },
    });
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    const effective = resolveOAuth2Dialect(instance);
    expect(effective.tokenAuthMethod).toBe('basic');
    expect(effective.scopeDelimiter).toBe(',');
    expect(effective.tokenPaths).not.toBe(
      OAUTH2_DIALECTS['rfc6749-oidc'].tokenPaths,
    );
    expect(OAUTH2_DIALECTS['rfc6749-oidc'].tokenPaths.accessToken)
      .toEqual(['access_token']);
    expect(Object.isFrozen(effective.tokenPaths.accessToken)).toBe(true);
  });

  it('rejects an unknown dialect in the provider-owned preset lookup', () => {
    const source = oauth2Config();
    Reflect.set(source, 'dialectId', 'unknown');
    const registry = new ProviderInstanceRegistry([source]);
    const instance = registry.resolveRequired('provider-1');
    if (instance.configKind !== 'broker-oauth2') {
      throw new Error('expected OAuth2 config');
    }
    expect(() => resolveOAuth2Dialect(instance)).toThrow(
      expect.objectContaining({ code: 'provider_configuration_error' }),
    );
  });
});
