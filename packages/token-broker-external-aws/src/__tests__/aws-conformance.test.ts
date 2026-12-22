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
  createAwsExternalBrokerBundle,
  type AwsExternalBrokerBundleOptions,
  type AwsSecretsManagerProjection,
  type AwsSecretsManagerRequest,
  type AwsSecretsManagerTransport,
} from '../index.js';

const accountId = '123456789012';
const region = 'us-east-1';
const endpoint = 'https://secretsmanager.us-east-1.amazonaws.com';
const providerInstanceId = 'github-production';
const destinationOrigin = 'https://api.github.com';
const secretArn =
  `arn:aws:secretsmanager:${region}:${accountId}:secret:github-production`;
const tokenCanary = 'aws-external-secret-canary';
const issuedAt = '2026-12-21T20:00:00.000Z';
const expiresAt = '2030-12-21T22:00:00.000Z';

const validIntent: CredentialIntent = {
  runId: 'run-aws-conformance',
  operationKey: 'operation-aws-conformance',
  attempt: 1,
  tenantRef: createTenantRef('tenant-aws'),
  principal: {
    kind: 'user',
    entityRef: 'user:default/alice',
  },
  capabilityId: 'github.request',
  standing: 'user',
  connectionId: 'connection-aws-1',
  providerAccountId: accountId,
  destination: {
    providerInstanceId,
    origin: destinationOrigin,
  },
  requiredPermissions: ['repository:read'],
  allowedOrigins: [destinationOrigin],
};

function wireLease(options: {
  readonly origin?: string;
  readonly expiry?: string;
} = {}): string {
  return JSON.stringify({
    protocolVersion: '1',
    issuedAtUtc: issuedAt,
    expiresAtUtc: options.expiry ?? expiresAt,
    accessToken: tokenCanary,
    tokenType: 'Bearer',
    destinationOrigin: options.origin ?? destinationOrigin,
    grantedScopes: ['repository:read'],
  });
}

function errorNamed(name: string): Error {
  const error = new Error('sanitized fixture error');
  error.name = name;
  return error;
}

class ScenarioTransport implements AwsSecretsManagerTransport {
  public upstream = 0;
  public unsafeFollowUp = 0;
  public fallback = 0;
  public request: AwsSecretsManagerRequest | undefined;

  public constructor(
    private readonly scenario: ExternalBrokerConformanceScenario,
  ) {}

  public async getSecretValue(
    request: AwsSecretsManagerRequest,
  ): Promise<AwsSecretsManagerProjection> {
    this.upstream += 1;
    this.request = request;
    if (this.scenario === 'timeout') {
      return new Promise<AwsSecretsManagerProjection>((_resolve, reject) => {
        request.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    }
    if (this.scenario === 'denied') {
      throw errorNamed('ResourceNotFoundException');
    }
    if (this.scenario === 'redirect') {
      throw errorNamed('RedirectRejected');
    }
    if (this.scenario === 'origin_drift') {
      return {
        status: 'secret',
        secretArn,
        secretString: wireLease({ origin: 'https://drift.example.test' }),
      };
    }
    if (this.scenario === 'account_drift') {
      return {
        status: 'secret',
        secretArn:
          `arn:aws:secretsmanager:${region}:999999999999:secret:github-production`,
        secretString: wireLease(),
      };
    }
    if (this.scenario === 'access_lost') {
      return {
        status: 'secret',
        secretArn,
        secretString: wireLease({ expiry: '2020-01-01T00:00:00.000Z' }),
      };
    }
    if (this.scenario === 'malformed') {
      return { status: 'secret', secretArn, secretString: '{' };
    }
    if (this.scenario === 'oversized') {
      return {
        status: 'secret',
        secretArn,
        secretString: 'x'.repeat(20_000),
      };
    }
    return { status: 'secret', secretArn, secretString: wireLease() };
  }
}

async function factoryOptions(
  transport: AwsSecretsManagerTransport,
  scenario: ExternalBrokerConformanceScenario,
): Promise<AwsExternalBrokerBundleOptions> {
  return {
    accountId,
    region,
    allowedRegions: [region],
    pinnedSecretManagerEndpoint: endpoint,
    secretMappings: [{
      providerInstanceId,
      secretId: secretArn,
      destinationOrigin,
    }],
    workloadIdentity: {
      kind: 'irsa',
      assumptions: 'The deployed workload role is fixed by operator policy.',
    },
    transport,
    timeoutMs: scenario === 'timeout' ? 500 : 1_000,
    maxSecretBytes: 16_384,
  };
}

async function createHarness(
  scenario: ExternalBrokerConformanceScenario,
): Promise<ExternalBrokerHarness> {
  const transport = new ScenarioTransport(scenario);
  const bundle = await createAwsExternalBrokerBundle(
    await factoryOptions(transport, scenario),
  );
  const metadataResult = externalBrokerBundleMetadata(bundle);
  if (metadataResult.status !== 'registered') {
    throw new Error('metadata fixture registration failed');
  }
  const protocolMismatchBundle = Reflect.apply(
    registerExternalBrokerBundle,
    undefined,
    [{ protocolVersion: 2, acquire: bundle.acquire }, metadataResult.metadata],
  );
  return {
    bundle,
    metadata: metadataResult.metadata,
    validIntent,
    invalidIntents: [
      { ...validIntent, runId: '' },
      {
        ...validIntent,
        destination: {
          ...validIntent.destination,
          origin: 'https://wrong.example.test',
        },
      },
    ],
    grant: {
      destinationOrigin,
      expiresAt: new Date(expiresAt),
      tokenType: 'Bearer',
      grantedScopes: ['repository:read'],
      tokenCanary,
    },
    counters: {
      upstream: () => transport.upstream,
      unsafeFollowUp: () => transport.unsafeFollowUp,
      fallback: () => transport.fallback,
    },
    run: (_runScenario, signal) => bundle.acquire.acquire(validIntent, signal),
    assertNoFallback: () => {
      expect(transport.fallback).toBe(0);
    },
    protocolMismatchBundle,
    optionalPeerPackage: '@aws-sdk/client-secrets-manager',
    optionalPeerInstallGuidance:
      'yarn add @aws-sdk/client-secrets-manager',
    runWithoutOptionalPeer: () => createAwsExternalBrokerBundle({
      accountId,
      region,
      allowedRegions: [region],
      pinnedSecretManagerEndpoint: endpoint,
      secretMappings: [{
        providerInstanceId,
        secretId: secretArn,
        destinationOrigin,
      }],
      workloadIdentity: {
        kind: 'default-chain',
        assumptions: 'The default AWS credential chain is operator controlled.',
      },
      sdkLoader: async () => {
        throw new Error('fixture peer unavailable');
      },
    }),
  };
}

describe('AWS external broker conformance', () => {
  it('passes the shared external broker matrix', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'AWS Secrets Manager',
      createHarness,
    );
    expect(report.passedCases).toBeGreaterThanOrEqual(18);
  });
});
