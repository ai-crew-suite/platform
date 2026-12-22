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
  validateExternalBrokerBundle,
} from '@ai-crew-suite/token-broker-client';
import {
  createAwsExternalBrokerBundle,
  type AwsExternalBrokerBundleOptions,
} from '../index.js';

const baseOptions: AwsExternalBrokerBundleOptions = {
  accountId: '123456789012',
  region: 'us-east-1',
  allowedRegions: ['us-east-1'],
  pinnedSecretManagerEndpoint:
    'https://secretsmanager.us-east-1.amazonaws.com',
  secretMappings: [{
    providerInstanceId: 'provider-1',
    secretId:
      'arn:aws:secretsmanager:us-east-1:123456789012:secret:provider-secret',
    destinationOrigin: 'https://api.provider.example',
  }],
  workloadIdentity: {
    kind: 'irsa',
    assumptions: 'The deployed workload role is fixed by operator policy.',
  },
};

describe('AWS external broker startup', () => {
  it.each(['cloudAccountScope', 'loadSdk'])(
    'rejects the removed %s spelling as unknown configuration',
    async key => {
      const candidate = { ...baseOptions };
      Reflect.set(candidate, key, key === 'cloudAccountScope'
        ? '123456789012'
        : async () => ({}));
      await expect(createAwsExternalBrokerBundle(candidate))
        .rejects.toThrow('EXTERNAL_ADAPTER_AWS_CONFIG_INVALID');
    },
  );

  it('classifies a missing optional peer with exact guidance', async () => {
    let observed: unknown;
    try {
      await createAwsExternalBrokerBundle({
        ...baseOptions,
        sdkLoader: async () => {
          throw new Error('ERR_MODULE_NOT_FOUND');
        },
      });
    } catch (error) {
      observed = error;
    }

    expect(observed).toMatchObject({
      code: 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING',
      missingPeerPackage: '@aws-sdk/client-secrets-manager',
      installGuidance: 'yarn add @aws-sdk/client-secrets-manager',
    });
    expect(String(observed)).not.toContain('ERR_MODULE_NOT_FOUND');
  });

  it('creates an exact frozen bundle and secret-free sidecar metadata', async () => {
    const bundle = await createAwsExternalBrokerBundle({
      ...baseOptions,
      transport: {
        async getSecretValue() {
          return { status: 'unavailable' };
        },
      },
    });
    const validation = validateExternalBrokerBundle(
      bundle,
      'aws-secrets-manager',
    );

    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Reflect.ownKeys(bundle).sort()).toEqual([
      'acquire',
      'protocolVersion',
    ]);
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    expect(bundle.consent).toBeUndefined();
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') throw new Error('bundle expected valid');
    const diagnostic = JSON.stringify(validation.diagnostic);
    expect(diagnostic).not.toContain('arn:aws');
    expect(diagnostic).not.toContain('provider-secret');
    expect(diagnostic).toContain('EXTERNAL_ADAPTER_READY');
  });

  it('does not load the peer when a transport is injected', async () => {
    let loads = 0;
    const bundle = await createAwsExternalBrokerBundle({
      ...baseOptions,
      transport: {
        async getSecretValue() {
          return { status: 'unavailable' };
        },
      },
      sdkLoader: async () => {
        loads += 1;
        throw new Error('loader must not run');
      },
    });

    expect(bundle.protocolVersion).toBe(1);
    expect(loads).toBe(0);
  });

  it('loads a structurally valid injected SDK once', async () => {
    class TestCommand {
      public constructor(
        public readonly input: { readonly SecretId: string },
      ) {}
    }
    class TestClient {
      public constructor(
        public readonly config: { readonly region: string },
      ) {}

      public async send(command: unknown): Promise<unknown> {
        if (!(command instanceof TestCommand)) {
          throw new Error('command shape invalid');
        }
        return {
          ARN: baseOptions.secretMappings[0]?.secretId,
          SecretString: command.input.SecretId,
        };
      }
    }
    let loads = 0;
    const bundle = await createAwsExternalBrokerBundle({
      ...baseOptions,
      sdkLoader: async () => {
        loads += 1;
        return {
          SecretsManagerClient: TestClient,
          GetSecretValueCommand: TestCommand,
        };
      },
    });

    expect(bundle.protocolVersion).toBe(1);
    expect(loads).toBe(1);
  });
});
