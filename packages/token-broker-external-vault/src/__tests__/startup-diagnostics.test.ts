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
  externalBrokerBundleMetadata,
  validateExternalBrokerBundle,
} from '@ai-crew-suite/token-broker-client';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import { createVaultExternalBrokerBundle } from '../index.js';

function baseConfig() {
  return {
    externalProvider: 'vault',
    pinnedSecretManagerEndpoint: 'https://vault.example.com',
    namespace: 'platform',
    accountId: 'account-1',
    clusterId: 'cluster-1',
    auth: { mode: 'token', token: 'sensitive-vault-token' },
    mappings: [{
      kind: 'kv-v2',
      providerInstanceId: 'provider-1',
      mount: 'secret',
      path: 'service/token',
      secretField: 'token',
      destinationOrigin: 'https://service.example.com',
      requiredPermissions: ['service:read'],
      tokenType: 'vault-kv-v2',
      leaseTtlSeconds: 60,
    }],
    externalConsentUrl: 'https://consent.example.com',
  };
}

function intent(): CredentialIntent {
  return {
    runId: 'run-startup',
    operationKey: 'operation-startup',
    attempt: 1,
    tenantRef: createTenantRef('tenant-startup'),
    principal: {
      kind: 'service',
      servicePrincipalId: 'service:startup',
    },
    capabilityId: 'service.read',
    standing: 'service',
    connectionId: 'connection-startup',
    providerAccountId: 'account-1',
    destination: {
      providerInstanceId: 'provider-1',
      origin: 'https://service.example.com',
    },
    requiredPermissions: ['service:read'],
  };
}

describe('Vault startup and diagnostics', () => {
  it('registers exact closed metadata and exposes only acquire and consent', () => {
    const bundle = createVaultExternalBrokerBundle(baseConfig());

    expect(Object.keys(bundle).sort()).toEqual([
      'acquire',
      'consent',
      'protocolVersion',
    ]);
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    const metadata = externalBrokerBundleMetadata(bundle);
    expect(metadata.status).toBe('registered');
    const validation = validateExternalBrokerBundle(bundle, 'vault');
    expect(validation.status).toBe('valid');
    const serialized = JSON.stringify(validation);
    expect(serialized).not.toContain('sensitive-vault-token');
    expect(serialized).not.toContain('service/token');
    expect(serialized).not.toContain('consent.example.com');
  });

  it('pins AppRole login then uses one exact secret fetch', async () => {
    let callCount = 0;
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      callCount += 1;
      const url = typeof input === 'string' ? input : input.toString();
      seen.push(url);
      if (url.endsWith('/v1/auth/approle/login')) {
        expect(new Headers(init?.headers).has('x-vault-token')).toBe(false);
        return new Response(JSON.stringify({
          auth: {
            client_token: 'approle-client-token',
            lease_duration: 60,
          },
        }), { status: 200 });
      }
      expect(new Headers(init?.headers).get('x-vault-token'))
        .toBe('approle-client-token');
      return new Response(JSON.stringify({
        data: {
          data: { token: 'secret-value' },
          metadata: { version: 1 },
        },
      }), { status: 200 });
    };
    const bundle = createVaultExternalBrokerBundle({
      ...baseConfig(),
      auth: {
        mode: 'approle',
        mount: 'approle',
        roleId: 'role-public-opaque-id',
        secretId: 'role-secret',
      },
      fetchImpl,
      dnsResolutionPolicy: async () => Object.freeze(['203.0.113.30']),
    });

    await bundle.acquire.acquire(intent(), new AbortController().signal);

    expect(callCount).toBe(2);
    expect(seen).toEqual([
      'https://vault.example.com/v1/auth/approle/login',
      'https://vault.example.com/v1/secret/data/service/token',
    ]);
  });

  it('uses an injected workload token without fallback', async () => {
    let providerCalls = 0;
    let observedToken = '';
    const fetchImpl: typeof fetch = async (_input, init) => {
      observedToken =
        new Headers(init?.headers).get('x-vault-token') ?? '';
      return new Response(JSON.stringify({
        data: {
          data: { token: 'workload-secret' },
          metadata: { version: 1 },
        },
      }), { status: 200 });
    };
    const bundle = createVaultExternalBrokerBundle({
      ...baseConfig(),
      auth: {
        mode: 'injected-workload',
        tokenProvider: async () => {
          providerCalls += 1;
          return 'injected-workload-token';
        },
      },
      fetchImpl,
      dnsResolutionPolicy: async () => Object.freeze(['203.0.113.40']),
    });

    await bundle.acquire.acquire(intent(), new AbortController().signal);

    expect(providerCalls).toBe(1);
    expect(observedToken).toBe('injected-workload-token');
  });

  it('fails startup for open, duplicate, or drifting sovereignty config', () => {
    expect(() => createVaultExternalBrokerBundle({
      ...baseConfig(),
      pinnedSecretManagerEndpoint: 'http://vault.example.com',
    })).toThrow('EXTERNAL_HTTP_CONFIG_INVALID');
    expect(() => createVaultExternalBrokerBundle({
      ...baseConfig(),
      mappings: [
        ...baseConfig().mappings,
        {
          ...baseConfig().mappings[0],
          path: 'other/path',
        },
      ],
    })).toThrow('EXTERNAL_HTTP_CONFIG_INVALID');
    expect(() => createVaultExternalBrokerBundle({
      ...baseConfig(),
      arbitraryPath: '/secret/other',
    })).toThrow('EXTERNAL_HTTP_CONFIG_INVALID');
  });

  it('returns a pinned external consent action', async () => {
    const bundle = createVaultExternalBrokerBundle(baseConfig());
    const consent = bundle.consent;
    if (consent === undefined) throw new Error('expected consent');

    await expect(consent.createAuthorizationUrl({
      tenantRef: createTenantRef('tenant-startup'),
      principal: {
        kind: 'service',
        servicePrincipalId: 'service:startup',
      },
      providerInstanceId: 'provider-1',
      postConnectRedirectUri: 'https://ignored.example.com/callback',
    }, new AbortController().signal)).resolves.toEqual({
      status: 'external_consent',
      authorizationUrl: 'https://consent.example.com',
    });
  });
});
