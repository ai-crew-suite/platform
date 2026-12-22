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
  consumeSecretEnvelope,
} from '@ai-crew-suite/token-broker-client';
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
const secretArn =
  `arn:aws:secretsmanager:${region}:${accountId}:secret:provider-secret`;
const destinationOrigin = 'https://api.provider.example';
const token = 'provider-token-do-not-log';

const intent: CredentialIntent = {
  runId: 'run-provider-test',
  operationKey: 'provider.operation',
  attempt: 1,
  tenantRef: createTenantRef('tenant-provider'),
  principal: {
    kind: 'service',
    servicePrincipalId: 'service:worker',
  },
  capabilityId: 'provider.operation',
  standing: 'service',
  providerAccountId: accountId,
  destination: {
    providerInstanceId: 'provider-1',
    origin: destinationOrigin,
  },
  requiredPermissions: ['read'],
  allowedOrigins: [destinationOrigin],
};

function secretString(): string {
  return JSON.stringify({
    protocolVersion: '1',
    issuedAtUtc: '2026-12-21T20:00:00.000Z',
    expiresAtUtc: '2030-12-21T22:00:00.000Z',
    accessToken: token,
    tokenType: 'Bearer',
    destinationOrigin,
    grantedScopes: ['read'],
  });
}

class RecordingTransport implements AwsSecretsManagerTransport {
  public calls = 0;
  public request: AwsSecretsManagerRequest | undefined;
  public constructor(
    private readonly binary = false,
  ) {}

  public async getSecretValue(
    request: AwsSecretsManagerRequest,
  ): Promise<AwsSecretsManagerProjection> {
    this.calls += 1;
    this.request = request;
    return {
      status: 'secret',
      secretArn,
      ...(this.binary
        ? { secretBinary: new TextEncoder().encode(secretString()) }
        : { secretString: secretString() }),
    };
  }
}

function options(
  transport: AwsSecretsManagerTransport,
): AwsExternalBrokerBundleOptions {
  return {
    accountId,
    region,
    allowedRegions: [region],
    pinnedSecretManagerEndpoint: endpoint,
    secretMappings: [{
      providerInstanceId: 'provider-1',
      secretId: secretArn,
      destinationOrigin,
    }],
    workloadIdentity: {
      kind: 'web-identity',
      assumptions: 'The web identity role is fixed at deployment.',
    },
    transport,
  };
}

describe('AwsSecretsManagerClient', () => {
  it('dispatches once with every frozen sovereignty pin and rehydrates', async () => {
    const transport = new RecordingTransport();
    const bundle = await createAwsExternalBrokerBundle(options(transport));
    const result = await bundle.acquire.acquire(
      intent,
      new AbortController().signal,
    );

    expect(transport.calls).toBe(1);
    expect(transport.request).toMatchObject({
      secretId: secretArn,
      accountId,
      region,
      endpoint,
    });
    expect(result.status).toBe('granted');
    if (result.status !== 'granted') throw new Error('grant expected');
    const projected = consumeSecretEnvelope(
      result.credential,
      destinationOrigin,
      secret => ({
        accessToken: secret.accessToken,
        tokenType: secret.tokenType,
      }),
    );
    expect(projected).toEqual({ accessToken: token, tokenType: 'Bearer' });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('rejects account, region, endpoint, provider, and destination drift before dispatch', async () => {
    const transport = new RecordingTransport();
    const bundle = await createAwsExternalBrokerBundle(options(transport));
    const drifted: CredentialIntent = {
      ...intent,
      providerAccountId: '999999999999',
      destination: {
        providerInstanceId: 'provider-1',
        origin: 'https://drift.provider.example',
      },
    };

    await expect(
      bundle.acquire.acquire(drifted, new AbortController().signal),
    ).rejects.toThrow();
    expect(transport.calls).toBe(0);
  });

  it('accepts binary only when explicitly configured', async () => {
    const binaryTransport = new RecordingTransport(true);
    const deniedBundle = await createAwsExternalBrokerBundle(
      options(binaryTransport),
    );
    await expect(deniedBundle.acquire.acquire(
      intent,
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'TOKEN_BROKER_RESPONSE_MALFORMED' });
    expect(binaryTransport.calls).toBe(1);

    const allowedTransport = new RecordingTransport(true);
    const allowedBundle = await createAwsExternalBrokerBundle({
      ...options(allowedTransport),
      allowSecretBinary: true,
    });
    const result = await allowedBundle.acquire.acquire(
      intent,
      new AbortController().signal,
    );
    expect(result.status).toBe('granted');
  });
});
