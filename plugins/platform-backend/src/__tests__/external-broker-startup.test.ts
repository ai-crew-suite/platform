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
import { ConfigReader } from '@backstage/config';
import {
  registerExternalBrokerBundle,
  validateExternalBrokerBundle,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import { describe, expect, it } from 'vitest';
import { parseTokenBrokerClientConfig } from '../token-broker-config.js';

const acquire = {
  async acquire() {
    return {
      status: 'denied',
      reason: 'connection_unavailable',
    } satisfies { readonly status: 'denied'; readonly reason: 'connection_unavailable' };
  },
  async resolve() {
    return {
      status: 'denied',
      reason: 'connection_unavailable',
    } satisfies { readonly status: 'denied'; readonly reason: 'connection_unavailable' };
  },
};

function registeredBundle(): ExternalBrokerBundleV1 {
  return registerExternalBrokerBundle(
    Object.freeze({
      protocolVersion: 1,
      acquire,
    }),
    Object.freeze({
      externalProvider: 'oidc-rfc8693',
      implementationPackage: '@ai-crew-suite/token-broker-external-oidc',
      implementationVersion: '0.0.1',
      protocolVersion: 1,
      workloadIdentity: Object.freeze({
        kind: 'kubernetes-jwt',
        assumptions: 'The projected workload identity is operator bounded.',
      }),
      consent: 'unsupported',
      optionalCapabilities: Object.freeze({
        binding: false,
        management: false,
        consent: false,
      }),
    }),
  );
}

function externalConfig(externalProvider: string): ConfigReader {
  return new ConfigReader({
    aiCrewSuite: {
      tokenBroker: {
        mode: 'external-broker',
        externalProvider,
      },
    },
  });
}

describe('external broker startup contract', () => {
  it('accepts public-safe external configuration and exact registered identity', () => {
    const runtime = parseTokenBrokerClientConfig(
      externalConfig('oidc-rfc8693'),
    );
    expect(runtime?.mode).toBe('external-broker');
    expect(runtime?.baseUrl).toBeUndefined();
    expect(runtime?.internalServiceToken).toBeUndefined();

    const validation = validateExternalBrokerBundle(
      registeredBundle(),
      runtime?.externalProvider ?? '',
    );
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') {
      throw new Error('external bundle validation failed');
    }
    expect(validation.diagnostic.fallbackState).toBe('disabled');
  });

  it('classifies provider mismatch before composition contact', () => {
    const runtime = parseTokenBrokerClientConfig(
      externalConfig('vault'),
    );
    const validation = validateExternalBrokerBundle(
      registeredBundle(),
      runtime?.externalProvider ?? '',
    );
    expect(validation.status).toBe('invalid');
    if (validation.status !== 'invalid') {
      throw new Error('provider mismatch was accepted');
    }
    expect(validation.code).toBe('EXTERNAL_ADAPTER_PROVIDER_MISMATCH');
  });
});
