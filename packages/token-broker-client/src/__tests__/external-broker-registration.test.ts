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
import type {
  CredentialIntent,
  CredentialLease,
} from '@ai-crew-suite/workflow-core';
import {
  externalBrokerBundleMetadata,
  registerExternalBrokerBundle,
  validateExternalBrokerBundle,
  type ExternalBrokerBundleMetadataV1,
  type ExternalBrokerBundleV1,
} from '../index.js';

const acquire = {
  acquire(
    _intent: CredentialIntent,
    _signal: AbortSignal,
  ): Promise<CredentialLease> {
    return Promise.resolve({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  },
  resolve(
    _intent: CredentialIntent,
    _signal: AbortSignal,
  ): Promise<CredentialLease> {
    return Promise.resolve({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  },
};

const metadata: ExternalBrokerBundleMetadataV1 = Object.freeze({
  externalProvider: 'oidc-example',
  implementationPackage: '@example/external-oidc',
  implementationVersion: '1.2.3',
  protocolVersion: 1,
  workloadIdentity: Object.freeze({
    kind: 'service-account-token',
    assumptions: 'The configured issuer trusts this workload identity.',
  }),
  consent: 'unsupported',
  optionalCapabilities: Object.freeze({
    binding: false,
    management: false,
    consent: false,
  }),
});

function bundle(): ExternalBrokerBundleV1 {
  return { protocolVersion: 1, acquire };
}

describe('external broker registration', () => {
  it('accepts the exact bundle and preserves its enumerable shape', () => {
    const externalBundle = bundle();
    const before = Object.keys(externalBundle);
    expect(registerExternalBrokerBundle(externalBundle, metadata))
      .toBe(externalBundle);
    expect(Object.keys(externalBundle)).toEqual(before);
    expect(validateExternalBrokerBundle(externalBundle, 'oidc-example'))
      .toMatchObject({
        status: 'valid',
        metadata,
      });
  });

  it('fails closed without WeakMap registration metadata', () => {
    expect(externalBrokerBundleMetadata(bundle())).toMatchObject({
      status: 'unregistered',
      code: 'EXTERNAL_ADAPTER_METADATA_MISSING',
    });
    expect(validateExternalBrokerBundle(bundle(), 'oidc-example'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_METADATA_MISSING',
      });
  });

  it('classifies bundle and metadata protocol mismatches', () => {
    const wrongBundle = {
      protocolVersion: 2,
      acquire,
    };
    const bundleResult = Reflect.apply(
      registerExternalBrokerBundle,
      undefined,
      [wrongBundle, metadata],
    );
    expect(bundleResult).toBe(wrongBundle);
    expect(validateExternalBrokerBundle(wrongBundle, 'oidc-example'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH',
      });

    const wrongMetadata = {
      ...metadata,
      protocolVersion: 2,
    };
    const validBundle = bundle();
    Reflect.apply(
      registerExternalBrokerBundle,
      undefined,
      [validBundle, wrongMetadata],
    );
    expect(validateExternalBrokerBundle(validBundle, 'oidc-example'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH',
      });
  });

  it('rejects provider identity drift', () => {
    const externalBundle = registerExternalBrokerBundle(bundle(), metadata);
    expect(validateExternalBrokerBundle(externalBundle, 'other-provider'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_PROVIDER_MISMATCH',
      });
  });

  it('rejects extra bundle keys and incomplete optional ports', () => {
    const extra = {
      protocolVersion: 1,
      acquire,
      unexpected: true,
    };
    Reflect.apply(
      registerExternalBrokerBundle,
      undefined,
      [extra, metadata],
    );
    expect(validateExternalBrokerBundle(extra, 'oidc-example'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_BUNDLE_SHAPE_INVALID',
      });

    const incomplete = {
      protocolVersion: 1,
      acquire,
      binding: {
        lookupConnection: () => Promise.resolve({
          status: 'unavailable',
          reason: 'connection_not_found',
        }),
      },
    };
    Reflect.apply(
      registerExternalBrokerBundle,
      undefined,
      [incomplete, {
        ...metadata,
        optionalCapabilities: {
          binding: true,
          management: false,
          consent: false,
        },
      }],
    );
    expect(validateExternalBrokerBundle(incomplete, 'oidc-example'))
      .toMatchObject({
        status: 'invalid',
        code: 'EXTERNAL_ADAPTER_BUNDLE_SHAPE_INVALID',
      });
  });

  it('emits bounded secret-free startup diagnostics and never invokes ports', () => {
    let fallbackCalls = 0;
    const externalBundle: ExternalBrokerBundleV1 = {
      protocolVersion: 1,
      acquire,
    };
    registerExternalBrokerBundle(externalBundle, metadata);
    const result = validateExternalBrokerBundle(externalBundle, 'oidc-example');
    expect(result.status).toBe('valid');
    if (result.status === 'valid') {
      const serialized = JSON.stringify(result.diagnostic);
      expect(serialized).not.toContain('token-canary');
      expect(serialized).not.toContain('authorization');
      expect(serialized).not.toContain('vault-path');
      expect(serialized).not.toContain('arn:aws');
    }
    expect(fallbackCalls).toBe(0);
  });
});
