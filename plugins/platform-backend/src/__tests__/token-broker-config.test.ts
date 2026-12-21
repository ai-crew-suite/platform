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
import { ConfigReader } from '@backstage/config';
import { describe, expect, it } from 'vitest';
import { parseTokenBrokerClientConfig } from '../token-broker-config.js';

const token = 'broker-token';

function reader(tokenBroker: unknown): ConfigReader {
  const value = JSON.parse(JSON.stringify({
    aiCrewSuite: {
      tokenBroker,
    },
  }));
  return new ConfigReader(value);
}

describe('token broker client configuration', () => {
  it('preserves complete legacy local configuration', () => {
    expect(parseTokenBrokerClientConfig(reader({
      connectionLookupUrl:
        'http://127.0.0.1:7010/internal/v1/connections/lookup',
      internalServiceToken: token,
    }))).toEqual({
      mode: 'kms-envelope-custody',
      baseUrl: 'http://127.0.0.1:7010',
      internalServiceToken: token,
      providerInstances: [],
    });
    expect(parseTokenBrokerClientConfig(reader({
      baseUrl: 'http://127.0.0.1:7010',
      connectionLookupUrl:
        'http://127.0.0.1:7010/internal/v1/connections/lookup',
      internalServiceToken: token,
    }))?.baseUrl).toBe('http://127.0.0.1:7010');
  });

  it('accepts public local and external configurations', () => {
    expect(parseTokenBrokerClientConfig(reader({
      mode: 'kms-envelope-custody',
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
    }))).toMatchObject({
      mode: 'kms-envelope-custody',
      baseUrl: 'https://broker.example.test',
    });
    expect(parseTokenBrokerClientConfig(reader({
      mode: 'external-broker',
      externalProvider: 'enterprise-broker',
      externalConsentUrl: 'https://id.example.test/oauth/start',
      providerInstances: [{
        providerInstanceId: 'github-enterprise',
        displayName: 'GitHub Enterprise',
        dialectId: 'github',
        clientId: 'client-id',
        authorizationUrl: 'https://github.example.test/oauth/authorize',
        issuer: 'https://github.example.test',
        redirectUri: 'https://backstage.example.test/oauth/callback',
        defaultScopes: ['repo:read'],
        allowedScopes: ['repo:read'],
        pkceMethod: 'S256',
      }],
    }))).toMatchObject({
      mode: 'external-broker',
      externalProvider: 'enterprise-broker',
    });
  });

  it.each([
    { clientSecret: 'secret' },
    { kmsKeyId: 'key' },
    { vaultSecretPath: 'secret/path' },
    { undocumented: true },
  ])('fails closed for forbidden or unknown token-broker keys', extra => {
    expect(() => parseTokenBrokerClientConfig(reader({
      mode: 'kms-envelope-custody',
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      ...extra,
    }))).toThrow('unknown key');
  });

  it('rejects external fallback, mismatched bases, unsafe URLs, and incomplete legacy config', () => {
    expect(() => parseTokenBrokerClientConfig(reader({
      mode: 'external-broker',
      externalProvider: 'enterprise-broker',
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
    }))).toThrow('cannot mix');
    expect(() => parseTokenBrokerClientConfig(reader({
      baseUrl: 'https://first.example.test',
      connectionLookupUrl:
        'https://second.example.test/internal/v1/connections/lookup',
      internalServiceToken: token,
    }))).toThrow('origins differ');
    expect(() => parseTokenBrokerClientConfig(reader({
      mode: 'kms-envelope-custody',
      baseUrl: 'https://user:pass@broker.example.test',
      internalServiceToken: token,
    }))).toThrow('URL is not canonical');
    expect(() => parseTokenBrokerClientConfig(reader({
      connectionLookupUrl:
        'https://broker.example.test/internal/v1/connections/lookup',
    }))).toThrow('configured together');
  });

  it('rejects duplicate provider IDs and non-S256 provider entries', () => {
    const provider = {
      providerInstanceId: 'github',
      displayName: 'GitHub',
      dialectId: 'github',
      clientId: 'client',
      authorizationUrl: 'https://github.example.test/oauth',
      issuer: 'https://github.example.test',
      redirectUri: 'https://backstage.example.test/callback',
      defaultScopes: ['repo:read'],
      allowedScopes: ['repo:read'],
      pkceMethod: 'S256',
    };
    expect(() => parseTokenBrokerClientConfig(reader({
      mode: 'external-broker',
      externalProvider: 'enterprise-broker',
      providerInstances: [provider, provider],
    }))).toThrow('must be unique');
    expect(() => parseTokenBrokerClientConfig(reader({
      mode: 'external-broker',
      externalProvider: 'enterprise-broker',
      providerInstances: [{
        ...provider,
        pkceMethod: 'plain',
      }],
    }))).toThrow('must be S256');
  });
});
