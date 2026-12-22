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
import { validateExternalBrokerBundle } from '@ai-crew-suite/token-broker-client';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  createGcpExternalBrokerBundle,
  type GcpExternalBrokerOptions,
  type GcpSecretManagerTransport,
} from '../index.js';

class StartupTransport implements GcpSecretManagerTransport {
  public readonly endpointOrigin =
    'https://secretmanager.us-central1.rep.googleapis.com';
  public readonly projectId = 'project-a';
  public calls = 0;

  public async accessSecretVersion() {
    this.calls += 1;
    return Object.freeze({
      name:
        'projects/project-a/locations/us-central1/secrets/github/versions/1',
      payload: Object.freeze({ data: 'startup-secret' }),
    });
  }
}

function options(
  transport: GcpSecretManagerTransport = new StartupTransport(),
): GcpExternalBrokerOptions {
  return {
    externalProvider: 'gcp-secret-manager',
    projectId: 'project-a',
    location: 'us-central1',
    allowedRegions: ['us-central1'],
    pinnedSecretManagerEndpoint:
      'https://secretmanager.us-central1.rep.googleapis.com',
    secretVersionMappings: [{
      providerInstanceId: 'github-production',
      providerAccountId: 'credential-account',
      destinationOrigin: 'https://api.github.com',
      secretVersionResource:
        'projects/project-a/locations/us-central1/secrets/github/versions/1',
      region: 'us-central1',
      tokenType: 'Bearer',
      grantedScopes: ['repo:read'],
      leaseTtlSeconds: 300,
    }],
    workloadIdentity: {
      kind: 'workload-identity-federation',
      assumptions: 'The identity is restricted to the configured project.',
    },
    transport,
  };
}

function mapping() {
  return {
    providerInstanceId: 'github-production',
    providerAccountId: 'credential-account',
    destinationOrigin: 'https://api.github.com',
    secretVersionResource:
      'projects/project-a/locations/us-central1/secrets/github/versions/1',
    region: 'us-central1',
    tokenType: 'Bearer',
    grantedScopes: ['repo:read'],
    leaseTtlSeconds: 300,
  };
}

describe('createGcpExternalBrokerBundle startup', () => {
  it('rejects the removed loadSdk spelling as unknown configuration', async () => {
    const candidate = options();
    Reflect.set(candidate, 'loadSdk', async () => ({}));
    await expect(createGcpExternalBrokerBundle(candidate))
      .rejects.toThrow('EXTERNAL_ADAPTER_CONFIG_INVALID');
  });

  it('registers frozen exact metadata and exposes only acquire', async () => {
    const transport = new StartupTransport();
    const bundle = await createGcpExternalBrokerBundle(options(transport));
    const result = validateExternalBrokerBundle(
      bundle,
      'gcp-secret-manager',
    );

    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.keys(bundle)).toEqual(['protocolVersion', 'acquire']);
    expect(result.status).toBe('valid');
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    expect(bundle.consent).toBeUndefined();
    expect(transport.calls).toBe(0);
    if (result.status === 'valid') {
      expect(JSON.stringify(result.diagnostic)).not.toContain('startup-secret');
      expect(result.diagnostic.optionalCapabilities).toEqual({
        binding: false,
        management: false,
        consent: false,
      });
    }
  });

  it('classifies a missing optional peer with exact install guidance', async () => {
    const withoutTransport = options();
    await expect(createGcpExternalBrokerBundle({
      ...withoutTransport,
      transport: undefined,
      sdkLoader: async () => {
        throw new Error('ERR_MODULE_NOT_FOUND');
      },
    })).rejects.toMatchObject({
      code: 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING',
      missingPeerPackage: '@google-cloud/secret-manager',
      installGuidance: 'yarn add @google-cloud/secret-manager',
    });
  });

  it('loads an injected SDK only through the projected one-call seam', async () => {
    class FakeSecretManagerServiceClient {
      public async accessSecretVersion() {
        return [{
          name:
            'projects/project-a/locations/us-central1/secrets/github/versions/1',
          payload: { data: new Uint8Array([115, 101, 99, 114, 101, 116]) },
        }];
      }
    }
    const withoutTransport = options();
    const bundle = await createGcpExternalBrokerBundle({
      ...withoutTransport,
      transport: undefined,
      sdkLoader: async () => ({
        SecretManagerServiceClient: FakeSecretManagerServiceClient,
      }),
    });

    expect(
      validateExternalBrokerBundle(bundle, 'gcp-secret-manager').status,
    ).toBe('valid');
  });

  it('rejects project, location, endpoint, and resource drift at startup', async () => {
    const base = options();
    const variants: readonly GcpExternalBrokerOptions[] = [
      {
        ...base,
        projectId: 'project-b',
        secretVersionMappings: [{
          ...mapping(),
          secretVersionResource:
            'projects/project-a/locations/us-central1/secrets/github/versions/1',
        }],
      },
      {
        ...base,
        location: 'europe-west1',
        allowedRegions: ['europe-west1'],
      },
      {
        ...base,
        pinnedSecretManagerEndpoint: 'https://secretmanager.googleapis.com',
      },
      {
        ...base,
        secretVersionMappings: [{
          ...mapping(),
          secretVersionResource:
            'projects/project-a/locations/europe-west1/secrets/github/versions/1',
        }],
      },
    ];

    for (const variant of variants) {
      await expect(createGcpExternalBrokerBundle(variant)).rejects.toThrow();
    }
  });

  it('exposes consent only when the pinned portal URL is configured', async () => {
    const bundle = await createGcpExternalBrokerBundle({
      ...options(),
      externalConsentUrl: 'https://identity.example.test',
    });
    if (bundle.consent === undefined) throw new Error('consent was omitted');

    await expect(bundle.consent.createAuthorizationUrl({
      tenantRef: createTenantRef('tenant-a'),
      principal: { kind: 'service', servicePrincipalId: 'worker-a' },
      providerInstanceId: 'github-production',
    }, new AbortController().signal)).resolves.toEqual({
      status: 'external_consent',
      authorizationUrl: 'https://identity.example.test',
    });
    expect(Object.keys(bundle)).toEqual([
      'protocolVersion',
      'acquire',
      'consent',
    ]);
  });
});
