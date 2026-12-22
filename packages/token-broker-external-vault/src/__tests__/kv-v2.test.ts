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
import { consumeSecretEnvelope } from '@ai-crew-suite/token-broker-client';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import { createVaultExternalBrokerBundle } from '../index.js';

const ISSUED_AT = new Date('2031-02-03T04:05:06.000Z');

function intent(): CredentialIntent {
  return {
    runId: 'run-kv',
    operationKey: 'op-kv',
    attempt: 1,
    tenantRef: createTenantRef('tenant-kv'),
    principal: {
      kind: 'user',
      entityRef: 'user:default/developer',
    },
    capabilityId: 'payments.read',
    standing: 'user',
    connectionId: 'connection-kv',
    providerAccountId: 'account-1',
    destination: {
      providerInstanceId: 'provider-kv',
      origin: 'https://payments.example.com',
    },
    requiredPermissions: ['secret:read'],
  };
}

describe('Vault KV v2 resolver', () => {
  it('dispatches the pinned path once and projects only the configured field', async () => {
    const requests: RequestInit[] = [];
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      urls.push(typeof input === 'string' ? input : input.toString());
      if (init !== undefined) requests.push(init);
      return new Response(JSON.stringify({
        data: {
          data: {
            selected: 'projected-secret',
            unrelated: 'not-runtime-credential',
          },
          metadata: {
            created_time: '2031-02-03T04:00:00.000Z',
            version: 4,
          },
        },
      }), { status: 200 });
    };
    const bundle = createVaultExternalBrokerBundle({
      externalProvider: 'vault-kv',
      pinnedSecretManagerEndpoint: 'https://vault.example.com',
      namespace: 'namespace-a',
      accountId: 'account-1',
      clusterId: 'cluster-a',
      auth: { mode: 'token', token: 'fixed-vault-token' },
      mappings: [{
        kind: 'kv-v2',
        providerInstanceId: 'provider-kv',
        mount: 'secret',
        path: 'payments/runtime',
        secretField: 'selected',
        destinationOrigin: 'https://payments.example.com',
        requiredPermissions: ['secret:read'],
        tokenType: 'vault-kv-v2',
        leaseTtlSeconds: 60,
      }],
      clock: () => new Date(ISSUED_AT.getTime()),
      fetchImpl,
      dnsResolutionPolicy: async () => Object.freeze(['203.0.113.10']),
    });

    const lease = await bundle.acquire.resolve(
      intent(),
      new AbortController().signal,
    );

    expect(urls).toEqual([
      'https://vault.example.com/v1/secret/data/payments/runtime',
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.redirect).toBe('error');
    expect(new Headers(requests[0]?.headers).get('x-vault-token'))
      .toBe('fixed-vault-token');
    expect(new Headers(requests[0]?.headers).get('x-vault-namespace'))
      .toBe('namespace-a');
    if (lease.status !== 'granted') throw new Error('expected grant');
    const projected = consumeSecretEnvelope(
      lease.credential,
      'https://payments.example.com',
      secret => ({
        accessToken: secret.accessToken,
      }),
    );
    expect(projected).toEqual({
      accessToken: 'projected-secret',
    });
    expect(lease.expiresAt.toISOString()).toBe('2031-02-03T04:06:06.000Z');
    expect(JSON.stringify(lease)).not.toContain('not-runtime-credential');
  });

  it('rejects unknown response wrapper fields before rehydration', async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({
      data: {
        data: { selected: 'secret' },
        metadata: { version: 1 },
      },
      unknown: 'closed-parser-failure',
    }), { status: 200 });
    const bundle = createVaultExternalBrokerBundle({
      externalProvider: 'vault',
      pinnedSecretManagerEndpoint: 'https://vault.example.com',
      accountId: 'account-1',
      clusterId: 'cluster-a',
      auth: { mode: 'token', token: 'fixed-vault-token' },
      mappings: [{
        kind: 'kv-v2',
        providerInstanceId: 'provider-kv',
        mount: 'secret',
        path: 'payments/runtime',
        secretField: 'selected',
        destinationOrigin: 'https://payments.example.com',
        requiredPermissions: ['secret:read'],
        tokenType: 'vault-kv-v2',
        leaseTtlSeconds: 60,
      }],
      fetchImpl,
      dnsResolutionPolicy: async () => Object.freeze(['203.0.113.10']),
    });

    await expect(bundle.acquire.acquire(intent(), new AbortController().signal))
      .rejects.toThrow('TOKEN_BROKER_RESPONSE_MALFORMED');
  });
});
