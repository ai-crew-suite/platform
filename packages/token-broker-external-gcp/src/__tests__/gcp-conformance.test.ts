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
  registerExternalBrokerBundle,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  runExternalBrokerConformanceSuite,
  type ExternalBrokerConformanceScenario,
  type ExternalBrokerHarness,
} from '@ai-crew-suite/token-broker-external-testkit';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import {
  createGcpExternalBrokerBundle,
  type GcpExternalBrokerOptions,
  type GcpSecretManagerCallOptions,
  type GcpSecretManagerTransport,
  type GcpSecretVersionTransportResult,
} from '../index.js';

const PROJECT_ID = 'project-a';
const REGION = 'us-central1';
const ENDPOINT =
  'https://secretmanager.us-central1.rep.googleapis.com';
const RESOURCE =
  'projects/project-a/locations/us-central1/secrets/github/versions/1';
const DESTINATION_ORIGIN = 'https://api.github.com';
const TOKEN_CANARY = 'gcp-external-secret-canary';
const ISSUED_AT = '2026-12-21T20:00:00.000Z';
const EXPIRES_AT = '2030-12-21T22:00:00.000Z';

const VALID_INTENT_VALUE: CredentialIntent = {
  runId: 'run-gcp-conformance',
  operationKey: 'operation-gcp-conformance',
  attempt: 1,
  tenantRef: createTenantRef('tenant-gcp'),
  principal: {
    kind: 'service',
    servicePrincipalId: 'worker-gcp',
  },
  capabilityId: 'github.request',
  standing: 'service',
  providerAccountId: PROJECT_ID,
  destination: {
    providerInstanceId: 'github-production',
    origin: DESTINATION_ORIGIN,
  },
  requiredPermissions: ['repo:read'],
  allowedOrigins: [DESTINATION_ORIGIN],
};
const VALID_INTENT = Object.freeze(VALID_INTENT_VALUE);

function wireLease(origin = DESTINATION_ORIGIN, expiry = EXPIRES_AT): string {
  return JSON.stringify({
    protocolVersion: '1',
    issuedAtUtc: ISSUED_AT,
    expiresAtUtc: expiry,
    accessToken: TOKEN_CANARY,
    tokenType: 'Bearer',
    destinationOrigin: origin,
    grantedScopes: ['repo:read', 'repo:status'],
  });
}

function providerError(code: number): Readonly<{ code: number }> {
  return Object.freeze({ code });
}

class ScenarioTransport implements GcpSecretManagerTransport {
  public readonly endpointOrigin = ENDPOINT;
  public readonly projectId = PROJECT_ID;
  public upstream = 0;
  public unsafeFollowUp = 0;
  public fallback = 0;

  public constructor(
    private readonly scenario: ExternalBrokerConformanceScenario,
  ) {}

  public async accessSecretVersion(
    _request: {
      readonly name: string;
      readonly projectId: string;
      readonly endpoint: string;
      readonly signal: AbortSignal;
    },
    callOptions: GcpSecretManagerCallOptions,
  ): Promise<GcpSecretVersionTransportResult> {
    this.upstream += 1;
    if (this.scenario === 'timeout') {
      return new Promise<GcpSecretVersionTransportResult>(
        (_resolve, reject) => {
          callOptions.signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        },
      );
    }
    if (this.scenario === 'denied') throw providerError(7);
    if (this.scenario === 'redirect') {
      throw Object.freeze(new Error('RedirectRejected'));
    }
    if (this.scenario === 'account_drift') {
      return Object.freeze({
        name:
          'projects/project-b/locations/us-central1/secrets/github/versions/1',
        payload: Object.freeze({ data: wireLease() }),
      });
    }
    if (this.scenario === 'origin_drift') {
      return Object.freeze({
        name: RESOURCE,
        payload: Object.freeze({
          data: wireLease('https://drift.example.test'),
        }),
      });
    }
    if (this.scenario === 'access_lost') {
      return Object.freeze({
        name: RESOURCE,
        state: 'DISABLED',
        payload: Object.freeze({
          data: wireLease(DESTINATION_ORIGIN, '2020-01-01T00:00:00.000Z'),
        }),
      });
    }
    if (this.scenario === 'malformed') {
      return Object.freeze({
        name: RESOURCE,
        payload: Object.freeze({ data: '{' }),
      });
    }
    if (this.scenario === 'oversized') {
      return Object.freeze({
        name: RESOURCE,
        payload: Object.freeze({ data: 'x'.repeat(20_000) }),
      });
    }
    return Object.freeze({
      name: RESOURCE,
      state: 'ENABLED',
      payload: Object.freeze({ data: wireLease() }),
    });
  }
}

function options(
  transport: GcpSecretManagerTransport,
  timeoutMs = 1_000,
): GcpExternalBrokerOptions {
  return {
    externalProvider: 'gcp-secret-manager',
    projectId: PROJECT_ID,
    location: REGION,
    allowedRegions: [REGION],
    pinnedSecretManagerEndpoint: ENDPOINT,
    secretVersionMappings: [{
      providerInstanceId: 'github-production',
      providerAccountId: PROJECT_ID,
      destinationOrigin: DESTINATION_ORIGIN,
      secretVersionResource: RESOURCE,
      region: REGION,
    }],
    workloadIdentity: {
      kind: 'workload-identity-federation',
      assumptions: 'The workload identity is restricted to the pinned project.',
    },
    timeoutMs,
    maxPayloadBytes: 16_384,
    transport,
  };
}

function protocolMismatchBundle(
  bundle: ExternalBrokerBundleV1,
): object {
  const metadata = externalBrokerBundleMetadata(bundle);
  if (metadata.status !== 'registered') {
    throw new Error('GCP conformance metadata was not registered');
  }
  const mismatched: {
    protocolVersion: 1;
    readonly acquire: ExternalBrokerBundleV1['acquire'];
  } = {
    protocolVersion: 1,
    acquire: bundle.acquire,
  };
  registerExternalBrokerBundle(mismatched, metadata.metadata);
  if (!Reflect.set(mismatched, 'protocolVersion', 2)) {
    throw new Error('GCP protocol mismatch fixture could not be created');
  }
  return mismatched;
}

async function createHarness(
  scenario: ExternalBrokerConformanceScenario,
): Promise<ExternalBrokerHarness> {
  const transport = new ScenarioTransport(scenario);
  const bundle = await createGcpExternalBrokerBundle(
    options(transport, scenario === 'timeout' ? 10 : 1_000),
  );
  const metadata = externalBrokerBundleMetadata(bundle);
  if (metadata.status !== 'registered') {
    throw new Error('GCP conformance metadata was not registered');
  }
  const invalidIntents: readonly CredentialIntent[] = [
    { ...VALID_INTENT, runId: '' },
    { ...VALID_INTENT, attempt: 0 },
    { ...VALID_INTENT, providerAccountId: 'project-b' },
    {
      ...VALID_INTENT,
      destination: {
        ...VALID_INTENT.destination,
        providerInstanceId: 'github-other',
      },
    },
    {
      ...VALID_INTENT,
      destination: {
        ...VALID_INTENT.destination,
        origin: 'https://drift.example.test',
      },
    },
  ];
  const withoutTransport = options(transport);
  return Object.freeze({
    bundle,
    metadata: metadata.metadata,
    validIntent: VALID_INTENT,
    invalidIntents,
    grant: Object.freeze({
      destinationOrigin: DESTINATION_ORIGIN,
      expiresAt: new Date(EXPIRES_AT),
      tokenType: 'Bearer',
      grantedScopes: Object.freeze(['repo:read', 'repo:status']),
      tokenCanary: TOKEN_CANARY,
    }),
    counters: Object.freeze({
      upstream: () => transport.upstream,
      unsafeFollowUp: () => transport.unsafeFollowUp,
      fallback: () => transport.fallback,
    }),
    run: (
      _runScenario: ExternalBrokerConformanceScenario,
      signal: AbortSignal,
    ) =>
      bundle.acquire.acquire(VALID_INTENT, signal),
    assertNoFallback: () => {
      expect(transport.fallback).toBe(0);
    },
    protocolMismatchBundle: protocolMismatchBundle(bundle),
    optionalPeerPackage: '@google-cloud/secret-manager',
    optionalPeerInstallGuidance: 'yarn add @google-cloud/secret-manager',
    runWithoutOptionalPeer: () => createGcpExternalBrokerBundle({
      ...withoutTransport,
      transport: undefined,
      sdkLoader: async () => {
        throw new Error('fixture peer unavailable');
      },
    }),
  });
}

describe('GCP external broker conformance', () => {
  it('passes the shared P10 external broker matrix', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'GCP Secret Manager',
      createHarness,
    );
    expect(report.passedCases).toBeGreaterThanOrEqual(18);
  });
});
