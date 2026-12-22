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
import { createTenantRef, type CredentialIntent } from '@ai-crew-suite/workflow-core';
import {
  createGcpExternalBrokerBundle,
  type GcpExternalBrokerOptions,
  type GcpSecretManagerCallOptions,
  type GcpSecretManagerTransport,
  type GcpSecretVersionTransportResult,
} from '../index.js';

const RESOURCE =
  'projects/project-a/locations/us-central1/secrets/github/versions/1';

function options(
  transport: GcpSecretManagerTransport,
): GcpExternalBrokerOptions {
  return {
    externalProvider: 'gcp-secret-manager',
    projectId: 'project-a',
    location: 'us-central1',
    allowedRegions: ['us-central1'],
    pinnedSecretManagerEndpoint:
      'https://secretmanager.us-central1.rep.googleapis.com',
    secretVersionMappings: [{
      providerInstanceId: 'github-production',
      providerAccountId: 'credential-account',
      destinationOrigin: 'https://api.github.com',
      secretVersionResource: RESOURCE,
      region: 'us-central1',
      tokenType: 'Bearer',
      grantedScopes: ['repo:read'],
      leaseTtlSeconds: 300,
    }],
    workloadIdentity: {
      kind: 'adc',
      assumptions: 'ADC is project-scoped.',
    },
    timeoutMs: 10,
    transport,
  };
}

function intent(): CredentialIntent {
  return {
    runId: 'run-a',
    operationKey: 'operation-a',
    attempt: 1,
    tenantRef: createTenantRef('tenant-a'),
    principal: { kind: 'service', servicePrincipalId: 'worker-a' },
    capabilityId: 'capability-a',
    standing: 'service',
    providerAccountId: 'credential-account',
    destination: {
      providerInstanceId: 'github-production',
      origin: 'https://api.github.com',
    },
    requiredPermissions: ['repo:read'],
  };
}

class BaseTransport implements GcpSecretManagerTransport {
  public readonly endpointOrigin =
    'https://secretmanager.us-central1.rep.googleapis.com';
  public readonly projectId = 'project-a';
  public calls = 0;

  public async accessSecretVersion(
    _request: { readonly name: string },
    _options: GcpSecretManagerCallOptions,
  ): Promise<GcpSecretVersionTransportResult> {
    this.calls += 1;
    return Object.freeze({
      name: RESOURCE,
      payload: Object.freeze({ data: 'secret' }),
    });
  }
}

describe('GCP Secret Manager client boundaries', () => {
  it('checks transport project and endpoint pins before dispatch', async () => {
    const transport = new BaseTransport();
    await expect(createGcpExternalBrokerBundle(options({
      ...transport,
      projectId: 'project-b',
      accessSecretVersion: transport.accessSecretVersion.bind(transport),
    }))).rejects.toThrow('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
    expect(transport.calls).toBe(0);

    await expect(createGcpExternalBrokerBundle(options({
      ...transport,
      endpointOrigin: 'https://secretmanager.europe-west1.rep.googleapis.com',
      accessSecretVersion: transport.accessSecretVersion.bind(transport),
    }))).rejects.toThrow('EXTERNAL_ADAPTER_SOVEREIGNTY_MISMATCH');
    expect(transport.calls).toBe(0);
  });

  it('does not dispatch for an already-aborted caller', async () => {
    const transport = new BaseTransport();
    const bundle = await createGcpExternalBrokerBundle(options(transport));
    const controller = new AbortController();
    controller.abort();

    await expect(bundle.acquire.acquire(
      intent(),
      controller.signal,
    )).rejects.toMatchObject({ code: 'TOKEN_BROKER_REQUEST_ABORTED' });
    expect(transport.calls).toBe(0);
  });

  it('distinguishes caller abort from bounded timeout', async () => {
    class WaitingTransport extends BaseTransport {
      public override async accessSecretVersion(
        _request: { readonly name: string },
        callOptions: GcpSecretManagerCallOptions,
      ): Promise<GcpSecretVersionTransportResult> {
        this.calls += 1;
        await new Promise<void>(resolve => {
          callOptions.signal.addEventListener('abort', () => resolve(), {
            once: true,
          });
        });
        throw new DOMException('aborted', 'AbortError');
      }
    }
    const timeoutTransport = new WaitingTransport();
    const timeoutBundle = await createGcpExternalBrokerBundle(
      options(timeoutTransport),
    );
    await expect(timeoutBundle.acquire.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'TOKEN_BROKER_REQUEST_TIMEOUT' });
    expect(timeoutTransport.calls).toBe(1);

    const abortTransport = new WaitingTransport();
    const abortBundle = await createGcpExternalBrokerBundle(
      options(abortTransport),
    );
    const controller = new AbortController();
    const operation = abortBundle.acquire.acquire(intent(), controller.signal);
    await new Promise<void>(resolve => setTimeout(resolve, 1));
    controller.abort();
    await expect(operation).rejects.toMatchObject({
      code: 'TOKEN_BROKER_REQUEST_ABORTED',
    });
    expect(abortTransport.calls).toBe(1);
  });

  it('sanitizes unavailable and malformed provider responses', async () => {
    const unavailableBundle = await createGcpExternalBrokerBundle(options({
      ...new BaseTransport(),
      async accessSecretVersion() {
        throw new Error('credential material and full SDK object');
      },
    }));
    await expect(unavailableBundle.acquire.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({ code: 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE' });

    const malformedTransport = new BaseTransport();
    const malformedBundle = await createGcpExternalBrokerBundle(options({
      ...malformedTransport,
      async accessSecretVersion() {
        return {
          name: RESOURCE,
          payload: {
            data: new TextEncoder().encode('\u0000'),
          },
        };
      },
    }));
    await expect(malformedBundle.acquire.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toThrow('TOKEN_BROKER_RESPONSE_MALFORMED');
  });
});
