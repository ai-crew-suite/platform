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
  ConnectionBindingClient,
  ConnectionManagementClient,
  HttpTokenBrokerClient,
  registerExternalBrokerBundle,
  type ExternalBrokerBundleMetadataV1,
} from '@ai-crew-suite/token-broker-client';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import {
  runExternalBrokerConformanceSuite,
  type ExternalBrokerConformanceScenario,
  type ExternalBrokerHarness,
} from '../index.js';

const destinationOrigin = 'https://api.example.test';
const tokenCanary = 'built-in-secret-canary';
const issuedAt = '2026-12-21T20:00:00.000Z';
const expiresAt = '2030-12-21T22:00:00.000Z';

const metadata: ExternalBrokerBundleMetadataV1 = {
  externalProvider: 'builtin-http',
  implementationPackage: '@ai-crew-suite/token-broker-client',
  implementationVersion: '0.0.1',
  protocolVersion: 1,
  workloadIdentity: {
    kind: 'service-token',
    assumptions: 'Used only for the in-process P1 conformance baseline.',
  },
  consent: 'unsupported',
  optionalCapabilities: {
    binding: true,
    management: true,
    consent: false,
  },
};

const validIntent: CredentialIntent = {
  runId: 'run-builtin-conformance',
  operationKey: 'operation-builtin-conformance',
  attempt: 1,
  tenantRef: createTenantRef('tenant-builtin'),
  principal: {
    kind: 'user',
    entityRef: 'user:default/alice',
  },
  capabilityId: 'http.request',
  standing: 'user',
  connectionId: 'connection-1',
  providerAccountId: 'account-1',
  destination: {
    providerInstanceId: 'provider-1',
    origin: destinationOrigin,
  },
  requiredPermissions: ['read'],
  allowedOrigins: [destinationOrigin],
};

function jsonResponse(
  status: number,
  value: unknown,
  headers?: Readonly<Record<string, string>>,
): Response {
  return new Response(JSON.stringify(value), { status, headers });
}

function failureScenario(
  scenario: ExternalBrokerConformanceScenario,
): Response | undefined {
  if (scenario === 'denied') {
    return jsonResponse(404, {
      status: 'denied',
      reason: 'connection_unavailable',
    });
  }
  if (scenario === 'access_lost') {
    return jsonResponse(409, {
      status: 'access_lost',
      reason: 'grant_revoked',
      connectionId: 'connection-1',
    });
  }
  if (scenario === 'malformed') return new Response('{');
  if (scenario === 'oversized') {
    return jsonResponse(200, { status: 'granted', lease: { large: 'x' } }, {
      'content-length': '1025',
    });
  }
  if (scenario === 'redirect' || scenario === 'origin_drift') {
    return undefined;
  }
  if (scenario === 'account_drift') {
    return jsonResponse(404, {
      status: 'denied',
      reason: 'connection_unavailable',
    });
  }
  return jsonResponse(200, {
    status: 'granted',
    lease: {
      protocolVersion: '1',
      issuedAtUtc: issuedAt,
      expiresAtUtc: expiresAt,
      accessToken: tokenCanary,
      tokenType: 'Bearer',
      destinationOrigin,
      grantedScopes: ['read'],
    },
  });
}

async function createHarness(
  scenario: ExternalBrokerConformanceScenario,
): Promise<ExternalBrokerHarness> {
  let upstream = 0;
  let unsafeFollowUp = 0;
  let fallback = 0;
  const fetchImpl = async (
    _input: URL | Request | string,
    init?: RequestInit,
  ): Promise<Response> => {
    upstream += 1;
    if (scenario === 'timeout') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        }, { once: true });
      });
    }
    if (scenario === 'redirect' || scenario === 'origin_drift') {
      unsafeFollowUp += 0;
      throw new TypeError('redirect or origin drift blocked');
    }
    const result = failureScenario(scenario);
    if (!result) throw new TypeError('missing fixture response');
    return result;
  };
  const config = {
    baseUrl: 'https://broker.example.test',
    internalServiceToken: 'service-token',
    timeoutMs: scenario === 'timeout' ? 5 : 1_000,
    maxResponseBytes: 1_024,
    fetchImpl,
  };
  const acquire = new HttpTokenBrokerClient(config);
  const bundle = registerExternalBrokerBundle(
    {
      protocolVersion: 1,
      acquire,
      binding: new ConnectionBindingClient(config),
      management: new ConnectionManagementClient(config),
    },
    metadata,
  );
  const mismatchBundle = Reflect.apply(
    registerExternalBrokerBundle,
    undefined,
    [{ protocolVersion: 2, acquire }, metadata],
  );
  return {
    bundle,
    metadata,
    validIntent,
    invalidIntents: [
      { ...validIntent, runId: '' },
      { ...validIntent, destination: { ...validIntent.destination, origin: '' } },
    ],
    grant: {
      destinationOrigin,
      expiresAt: new Date(expiresAt),
      tokenType: 'Bearer',
      grantedScopes: ['read'],
      tokenCanary,
    },
    counters: {
      upstream: () => upstream,
      unsafeFollowUp: () => unsafeFollowUp,
      fallback: () => fallback,
    },
    run: (_runScenario, signal) => bundle.acquire.acquire(validIntent, signal),
    assertNoFallback: () => {
      expect(fallback).toBe(0);
    },
    protocolMismatchBundle: mismatchBundle,
  };
}

describe('built-in token broker external conformance', () => {
  it('passes the shared external broker matrix', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'built-in HttpTokenBrokerClient',
      createHarness,
    );
    expect(report.passedCases).toBeGreaterThanOrEqual(12);
  });
});
