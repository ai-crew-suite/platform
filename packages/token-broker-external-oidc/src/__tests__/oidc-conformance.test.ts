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
import { strict as assert } from 'node:assert';
import {
  externalBrokerBundleMetadata,
  registerExternalBrokerBundle,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  runExternalBrokerConformanceSuite,
  type ExternalBrokerConformanceScenario,
  type ExternalBrokerHarness,
  type ExternalBrokerHarnessFactory,
} from '@ai-crew-suite/token-broker-external-testkit';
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
const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
const DESTINATION_ORIGIN = 'https://api.example.test';
const PROVIDER_ORIGIN = 'http://127.0.0.1:7443';
const TOKEN_ENDPOINT = `${PROVIDER_ORIGIN}/oauth/token`;
const ISSUER = `${PROVIDER_ORIGIN}/tenant`;
const TOKEN_CANARY = 'oidc-secret-canary';
const EXPIRES_AT = new Date('2030-01-01T00:01:00.000Z');

function validIntent(): CredentialIntent {
  return {
    runId: 'run-1',
    operationKey: 'operation-1',
    attempt: 1,
    tenantRef: createTenantRef('tenant-1'),
    principal: {
      kind: 'user',
      entityRef: 'user:default/example',
    },
    capabilityId: 'oidc-capability',
    standing: 'user',
    connectionId: 'connection-1',
    providerAccountId: 'account-1',
    destination: {
      providerInstanceId: 'oidc-primary',
      origin: DESTINATION_ORIGIN,
    },
    requiredPermissions: ['api:read'],
    allowedOrigins: [DESTINATION_ORIGIN],
  };
}

function driftedOriginIntent(): CredentialIntent {
  return {
    ...validIntent(),
    destination: {
      providerInstanceId: 'oidc-primary',
      origin: 'https://drift.example.test',
    },
    allowedOrigins: ['https://drift.example.test'],
  };
}

function driftedAccountIntent(): CredentialIntent {
  return {
    ...validIntent(),
    providerAccountId: 'account-drift',
  };
}

function invalidScopeIntent(): CredentialIntent {
  return {
    ...validIntent(),
    requiredPermissions: ['admin:write'],
  };
}

function responseFor(
  scenario: ExternalBrokerConformanceScenario,
): Response {
  if (scenario === 'denied') {
    return new Response(
      JSON.stringify({ error: 'not_found' }),
      { status: 404 },
    );
  }
  if (scenario === 'access_lost') {
    return new Response(
      JSON.stringify({ error: 'invalid_grant' }),
      { status: 400 },
    );
  }
  if (scenario === 'redirect') {
    return new Response(null, {
      status: 302,
      headers: { location: 'https://redirect.example.test/token' },
    });
  }
  if (scenario === 'malformed') {
    return new Response('{', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (scenario === 'oversized') {
    return new Response('x'.repeat(2_048), {
      status: 200,
      headers: { 'content-length': '2048' },
    });
  }
  return new Response(JSON.stringify({
    access_token: TOKEN_CANARY,
    token_type: 'Bearer',
    issued_token_type: ACCESS_TOKEN_TYPE,
    expires_in: 60,
    scope: 'api:read',
    issuer: ISSUER,
    audience: DESTINATION_ORIGIN,
    provider_account_id:
      scenario === 'account_drift' ? 'account-drift' : 'account-1',
    destination_origin: DESTINATION_ORIGIN,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function abortingFetch(
  signal: AbortSignal | null,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (!signal) {
      reject(new TypeError('Missing abort signal'));
      return;
    }
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal.addEventListener(
      'abort',
      () => reject(new DOMException('Aborted', 'AbortError')),
      { once: true },
    );
    void resolve;
  });
}

async function createHarness(
  scenario: ExternalBrokerConformanceScenario,
): Promise<ExternalBrokerHarness> {
  let upstreamCalls = 0;
  let fallbackCalls = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    upstreamCalls += 1;
    const requestText = String(input);
    assert.equal(requestText, TOKEN_ENDPOINT);
    assert.equal(init?.redirect, 'error');
    if (scenario === 'timeout') {
      return abortingFetch(init?.signal ?? null);
    }
    return responseFor(scenario);
  };
  const config: OidcExternalBrokerConfig = {
    externalProvider: 'oidc-rfc8693',
    providerInstanceId: 'oidc-primary',
    providerAccountId: 'account-1',
    providerOrigin: PROVIDER_ORIGIN,
    issuer: ISSUER,
    tokenEndpoint: TOKEN_ENDPOINT,
    approvedIssuers: [ISSUER],
    audience: DESTINATION_ORIGIN,
    requestedTokenType: ACCESS_TOKEN_TYPE,
    allowedScopes: ['api:read'],
    destinationOrigin: DESTINATION_ORIGIN,
    workloadIdentity: {
      kind: 'kubernetes-jwt',
      assumptions: 'The projected workload JWT is scoped to the OIDC issuer.',
    },
    workloadTokenInput: {
      mechanism: 'kubernetes-jwt',
      subjectTokenType: JWT_TOKEN_TYPE,
      readToken: async () => 'workload-token',
    },
    timeoutMs: scenario === 'timeout' ? 5 : 500,
    maxResponseBytes: scenario === 'oversized' ? 64 : 4_096,
    maxLeaseLifetimeSeconds: 60,
    allowInsecureLoopbackHttp: true,
    fetchImpl,
    clock: () => new Date('2030-01-01T00:00:00.000Z'),
  };
  const bundle = createOidcExternalBrokerBundle(config);
  const metadataResult = externalBrokerBundleMetadata(bundle);
  assert.equal(metadataResult.status, 'registered');
  if (metadataResult.status !== 'registered') {
    throw new Error('OIDC conformance bundle was not registered');
  }
  const metadata = metadataResult.metadata;
  const mutableMismatch: {
    protocolVersion: 1;
    acquire: ExternalBrokerBundleV1['acquire'];
  } = {
    protocolVersion: 1,
    acquire: bundle.acquire,
  };
  registerExternalBrokerBundle(mutableMismatch, metadata);
  Reflect.set(mutableMismatch, 'protocolVersion', 2);
  return {
    bundle,
    metadata,
    validIntent: validIntent(),
    invalidIntents: [
      {
        ...validIntent(),
        destination: {
          providerInstanceId: 'other-provider',
          origin: DESTINATION_ORIGIN,
        },
      },
      driftedOriginIntent(),
      invalidScopeIntent(),
    ],
    grant: {
      destinationOrigin: DESTINATION_ORIGIN,
      expiresAt: EXPIRES_AT,
      tokenType: 'Bearer',
      grantedScopes: ['api:read'],
      tokenCanary: TOKEN_CANARY,
    },
    counters: {
      upstream: () => upstreamCalls,
      unsafeFollowUp: () => Math.max(0, upstreamCalls - 1),
      fallback: () => fallbackCalls,
    },
    protocolMismatchBundle: mutableMismatch,
    async run(runScenario, signal) {
      const intent = runScenario === 'origin_drift'
        ? driftedOriginIntent()
        : runScenario === 'account_drift'
          ? driftedAccountIntent()
          : validIntent();
      return bundle.acquire.acquire(intent, signal);
    },
    assertNoFallback() {
      assert.equal(fallbackCalls, 0);
    },
  };
}

describe('OIDC external broker conformance', () => {
  const factory: ExternalBrokerHarnessFactory = createHarness;

  it('satisfies the shared external broker matrix', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'OIDC / RFC 8693',
      factory,
    );
    expect(report.passedCases).toBeGreaterThan(10);
  });
});
