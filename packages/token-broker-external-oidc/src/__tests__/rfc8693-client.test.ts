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
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import { describe, expect, it } from 'vitest';
import {
  createOidcExternalBrokerBundle,
  type OidcExternalBrokerConfig,
} from '../index.js';

const ACCESS_TOKEN_TYPE =
  'urn:ietf:params:oauth:token-type:access_token';
const ISSUER = 'https://issuer.example.test/tenant';
const ENDPOINT = 'https://issuer.example.test/oauth/token';

function intent(): CredentialIntent {
  return {
    runId: 'run-1',
    operationKey: 'operation-1',
    attempt: 1,
    tenantRef: createTenantRef('tenant-1'),
    principal: {
      kind: 'service',
      servicePrincipalId: 'service:worker',
    },
    capabilityId: 'capability-1',
    standing: 'service',
    providerAccountId: 'account-1',
    destination: {
      providerInstanceId: 'provider-1',
      origin: 'https://api.example.test',
    },
    requiredPermissions: ['read', 'write'],
    allowedOrigins: ['https://api.example.test'],
  };
}

function fixture(
  fetchImpl: typeof fetch,
  overrides: Partial<OidcExternalBrokerConfig> = {},
): OidcExternalBrokerConfig {
  return {
    externalProvider: 'oidc-rfc8693',
    providerInstanceId: 'provider-1',
    providerAccountId: 'account-1',
    providerOrigin: 'https://issuer.example.test',
    issuer: ISSUER,
    tokenEndpoint: ENDPOINT,
    approvedIssuers: [ISSUER],
    audience: 'https://api.example.test',
    requestedTokenType: ACCESS_TOKEN_TYPE,
    allowedScopes: ['read', 'write'],
    destinationOrigin: 'https://api.example.test',
    workloadIdentity: {
      kind: 'oidc-subject-token',
      assumptions: 'The subject token is runtime-projected.',
    },
    workloadTokenInput: {
      mechanism: 'oidc-subject-token',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      async readToken() {
        return 'workload-jwt';
      },
    },
    fetchImpl,
    dnsResolutionPolicy: async () => ['203.0.113.10'],
    clock: () => new Date('2030-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('RFC 8693 token exchange', () => {
  it('dispatches once with the pinned exchange binding', async () => {
    const bodies: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(String(input)).toBe(ENDPOINT);
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('content-type')).toBe(
        'application/x-www-form-urlencoded',
      );
      expect(typeof init?.body).toBe('string');
      if (typeof init?.body === 'string') bodies.push(init.body);
      return new Response(JSON.stringify({
        access_token: 'opaque-access-token',
        token_type: 'Bearer',
        issued_token_type: ACCESS_TOKEN_TYPE,
        expires_in: 120,
        scope: 'write read',
      }), { status: 200 });
    };
    const bundle = createOidcExternalBrokerBundle(fixture(fetchImpl));
    const result = await bundle.acquire.resolve(
      intent(),
      new AbortController().signal,
    );

    expect(result.status).toBe('granted');
    expect(bodies).toHaveLength(1);
    const request = new URLSearchParams(bodies[0]);
    expect(request.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:token-exchange',
    );
    expect(request.get('subject_token')).toBe('workload-jwt');
    expect(request.get('audience')).toBe('https://api.example.test');
  });

  it('maps upstream denials and access loss without fallback', async () => {
    const cases = [
      {
        body: { error: 'not_found' },
        status: 404,
        result: { status: 'denied', reason: 'connection_unavailable' },
      },
      {
        body: { error: 'invalid_grant' },
        status: 400,
        result: {
          status: 'access_lost',
          reason: 'expired_no_refresh',
          connectionId: 'https://api.example.test',
        },
      },
      {
        body: { error: 'account_mismatch' },
        status: 400,
        result: {
          status: 'access_lost',
          reason: 'provider_account_mismatch',
          connectionId: 'https://api.example.test',
        },
      },
    ];
    for (const testCase of cases) {
      let calls = 0;
      const fetchImpl: typeof fetch = async () => {
        calls += 1;
        return new Response(JSON.stringify(testCase.body), {
          status: testCase.status,
        });
      };
      const serviceIntent = intent();
      const serviceWithoutConnection = {
        ...serviceIntent,
        providerAccountId: 'https://api.example.test',
      };
      const bundle = createOidcExternalBrokerBundle(
        fixture(fetchImpl, {
          providerAccountId: 'https://api.example.test',
        }),
      );
      const result = await bundle.acquire.acquire(
        serviceWithoutConnection,
        new AbortController().signal,
      );
      expect(result).toEqual(testCase.result);
      expect(calls).toBe(1);
    }
  });

  it('rejects closed response drift before rehydration', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({
        access_token: 'opaque-access-token',
        token_type: 'Unknown',
        issued_token_type: ACCESS_TOKEN_TYPE,
        expires_in: 120,
        scope: 'read write',
      }), { status: 200 });
    const bundle = createOidcExternalBrokerBundle(fixture(fetchImpl));
    await expect(bundle.acquire.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_MISMATCH',
    });
  });

  it('rejects account drift before dispatch', async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response('{}', { status: 500 });
    };
    const bundle = createOidcExternalBrokerBundle(fixture(fetchImpl));
    const result = await bundle.acquire.acquire(
      { ...intent(), providerAccountId: 'account-2' },
      new AbortController().signal,
    );
    expect(result).toEqual({
      status: 'access_lost',
      reason: 'provider_account_mismatch',
      connectionId: 'account-2',
    });
    expect(calls).toBe(0);
  });
});
