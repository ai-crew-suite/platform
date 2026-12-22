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
import {
  externalBrokerBundleMetadata,
  validateExternalBrokerBundle,
} from '@ai-crew-suite/token-broker-client';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { describe, expect, it } from 'vitest';
import {
  createOidcExternalBrokerBundle,
  type OidcExternalBrokerConfig,
} from '../index.js';

const ISSUER = 'https://issuer.example.test/tenant';

function config(): OidcExternalBrokerConfig {
  return {
    externalProvider: 'oidc-rfc8693',
    providerInstanceId: 'provider-1',
    providerAccountId: 'account-1',
    providerOrigin: 'https://issuer.example.test',
    issuer: ISSUER,
    tokenEndpoint: 'https://issuer.example.test/oauth/token',
    approvedIssuers: [ISSUER],
    audience: 'https://api.example.test',
    requestedTokenType:
      'urn:ietf:params:oauth:token-type:access_token',
    allowedScopes: ['read'],
    destinationOrigin: 'https://api.example.test',
    workloadIdentity: {
      kind: 'kubernetes-jwt',
      assumptions: 'Projected tokens are audience-bound to the issuer.',
    },
    workloadTokenInput: {
      mechanism: 'kubernetes-jwt',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      readToken: async () => 'workload-jwt',
    },
  };
}

describe('OIDC startup diagnostics', () => {
  it('registers exact WeakMap metadata without enumerable bundle fields', () => {
    const bundle = createOidcExternalBrokerBundle(config());
    expect(Object.keys(bundle)).toEqual(['protocolVersion', 'acquire']);
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    expect(bundle.consent).toBeUndefined();
    const metadata = externalBrokerBundleMetadata(bundle);
    expect(metadata.status).toBe('registered');
    const validation = validateExternalBrokerBundle(
      bundle,
      'oidc-rfc8693',
    );
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') {
      throw new Error('Expected valid OIDC bundle');
    }
    expect(validation.diagnostic).toEqual({
      code: 'EXTERNAL_ADAPTER_READY',
      mode: 'external-broker',
      externalProvider: 'oidc-rfc8693',
      implementationPackage:
        '@ai-crew-suite/token-broker-external-oidc',
      implementationVersion: '0.0.1',
      protocolCompatibility: 'compatible',
      workloadIdentity: {
        kind: 'kubernetes-jwt',
        assumptions: 'Projected tokens are audience-bound to the issuer.',
      },
      consent: 'unsupported',
      fallbackState: 'disabled',
      optionalCapabilities: {
        binding: false,
        management: false,
        consent: false,
      },
    });
  });

  it('exposes only a safe configured consent portal', async () => {
    const portal = 'https://accounts.example.test/connect?provider=oidc';
    const bundle = createOidcExternalBrokerBundle({
      ...config(),
      externalConsentUrl: portal,
    });
    expect(Object.keys(bundle)).toEqual([
      'protocolVersion',
      'acquire',
      'consent',
    ]);
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    const consent = bundle.consent;
    if (consent === undefined) throw new Error('Expected consent port');
    const result = await consent.createAuthorizationUrl(
      {
        tenantRef: createTenantRef('tenant-1'),
        principal: {
          kind: 'service',
          servicePrincipalId: 'service:worker',
        },
        providerInstanceId: 'provider-1',
        postConnectRedirectUri: 'javascript:alert(1)',
      },
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'external_consent',
      authorizationUrl: portal,
    });
  });

  it('fails closed for issuer and endpoint sovereignty drift', () => {
    expect(() => createOidcExternalBrokerBundle({
      ...config(),
      approvedIssuers: ['https://other.example.test/tenant'],
    })).toThrow('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH:issuer');
    expect(() => createOidcExternalBrokerBundle({
      ...config(),
      tokenEndpoint: 'https://other.example.test/oauth/token',
    })).toThrow('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH:origin');
  });

  it('rejects unsafe consent and unavailable loopback policy', () => {
    expect(() => createOidcExternalBrokerBundle({
      ...config(),
      externalConsentUrl: 'http://accounts.example.test/connect',
    })).toThrow('EXTERNAL_ADAPTER_CONFIG_INVALID:externalConsentUrl');
    expect(() => createOidcExternalBrokerBundle({
      ...config(),
      providerOrigin: 'http://127.0.0.1:7443',
      issuer: 'http://127.0.0.1:7443/tenant',
      tokenEndpoint: 'http://127.0.0.1:7443/oauth/token',
      approvedIssuers: ['http://127.0.0.1:7443/tenant'],
    })).toThrow('EXTERNAL_ADAPTER_CONFIG_INVALID:providerOrigin');
  });
});
