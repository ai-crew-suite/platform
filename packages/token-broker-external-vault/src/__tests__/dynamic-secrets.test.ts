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

const ISSUED_AT = new Date('2032-03-04T05:06:07.000Z');

function intent(): CredentialIntent {
  return {
    runId: 'run-dynamic',
    operationKey: 'operation-dynamic',
    attempt: 1,
    tenantRef: createTenantRef('tenant-dynamic'),
    principal: {
      kind: 'service',
      servicePrincipalId: 'service:database-client',
    },
    capabilityId: 'database.query',
    standing: 'service',
    connectionId: 'connection-dynamic',
    providerAccountId: 'account-db',
    destination: {
      providerInstanceId: 'provider-dynamic',
      origin: 'https://database.example.com',
    },
    requiredPermissions: ['database:read'],
  };
}

function config(fetchImpl: typeof fetch) {
  return {
    externalProvider: 'openbao',
    pinnedSecretManagerEndpoint: 'https://openbao.example.com',
    accountId: 'account-db',
    clusterId: 'cluster-db',
    auth: { mode: 'token', token: 'dynamic-vault-token' },
    mappings: [{
      kind: 'dynamic',
      providerInstanceId: 'provider-dynamic',
      mount: 'database',
      role: 'readonly',
      destinationOrigin: 'https://database.example.com',
      requiredPermissions: ['database:read'],
      tokenType: 'vault-dynamic',
      credentialFields: ['username', 'password'],
    }],
    maxCredentialTtlSeconds: 120,
    fetchImpl,
    clock: () => new Date(ISSUED_AT.getTime()),
    dnsResolutionPolicy: async () => Object.freeze(['203.0.113.20']),
  };
}

describe('Vault dynamic secret resolver', () => {
  it('returns only projected credentials and bounded lease expiry', async () => {
    let callCount = 0;
    const fetchImpl: typeof fetch = async () => {
      callCount += 1;
      return new Response(JSON.stringify({
        request_id: 'dynamic-request',
        lease_id: 'database/creds/readonly/lease-1',
        renewable: true,
        lease_duration: 90,
        data: {
          username: 'runtime-user',
          password: 'runtime-password',
          internal: 'do-not-return',
        },
      }), { status: 200 });
    };
    const bundle = createVaultExternalBrokerBundle(config(fetchImpl));

    const lease = await bundle.acquire.acquire(
      intent(),
      new AbortController().signal,
    );

    expect(callCount).toBe(1);
    if (lease.status !== 'granted') throw new Error('expected grant');
    const credential = consumeSecretEnvelope(
      lease.credential,
      'https://database.example.com',
      secret => ({
        value: secret.accessToken,
        tokenType: secret.tokenType,
      }),
    );
    expect(credential).toEqual({
      value: '{"username":"runtime-user","password":"runtime-password"}',
      tokenType: 'vault-dynamic',
    });
    expect(lease.expiresAt.toISOString()).toBe('2032-03-04T05:07:37.000Z');
    expect(JSON.stringify(lease)).not.toContain('lease-1');
    expect(JSON.stringify(lease)).not.toContain('do-not-return');
  });

  it('rejects an unbounded or absent dynamic lease duration', async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({
      data: {
        username: 'runtime-user',
        password: 'runtime-password',
      },
      lease_duration: 121,
    }), { status: 200 });
    const bundle = createVaultExternalBrokerBundle(config(fetchImpl));

    await expect(bundle.acquire.acquire(intent(), new AbortController().signal))
      .rejects.toThrow('TOKEN_BROKER_RESPONSE_MALFORMED');
  });
});
