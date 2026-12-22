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
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  runExternalBrokerConformanceSuite,
  type ExternalBrokerConformanceScenario,
  type ExternalBrokerHarness,
  type ExternalBrokerHarnessFactory,
} from '@ai-crew-suite/token-broker-external-testkit';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import { createVaultExternalBrokerBundle } from '../index.js';

const ENDPOINT = 'http://127.0.0.1:8200';
const DESTINATION = 'http://127.0.0.1:9100';
const ISSUED_AT = new Date('2030-01-02T03:04:05.000Z');
const EXPIRES_AT = new Date('2030-01-02T03:09:05.000Z');
const TOKEN = 'vault-shared-conformance-canary';
const SCOPES = Object.freeze(['payments:read']);
type VaultConformanceMode = 'kv-v2' | 'dynamic';

function intent(): CredentialIntent {
  return Object.freeze({
    runId: 'run-vault',
    operationKey: 'operation-vault',
    attempt: 1,
    tenantRef: createTenantRef('tenant-vault'),
    principal: Object.freeze({
      kind: 'service',
      servicePrincipalId: 'service:payments',
    }),
    capabilityId: 'payments.read',
    standing: 'service',
    connectionId: 'connection-vault',
    providerAccountId: 'account-production',
    destination: Object.freeze({
      providerInstanceId: 'vault-payments',
      origin: DESTINATION,
    }),
    requiredPermissions: SCOPES,
  });
}

function invalidIntents(): readonly CredentialIntent[] {
  const valid = intent();
  return Object.freeze([
    Object.freeze({ ...valid, runId: '' }),
    Object.freeze({ ...valid, attempt: 0 }),
    Object.freeze({ ...valid, providerAccountId: 'account-other' }),
    Object.freeze({ ...valid, requiredPermissions: Object.freeze(['other']) }),
    Object.freeze({
      ...valid,
      destination: Object.freeze({
        ...valid.destination,
        providerInstanceId: 'vault-other',
      }),
    }),
    Object.freeze({
      ...valid,
      destination: Object.freeze({
        ...valid.destination,
        origin: 'http://127.0.0.1:9999',
      }),
    }),
  ]);
}

function responseFor(
  scenario: ExternalBrokerConformanceScenario,
  mode: VaultConformanceMode,
): Response {
  if (scenario === 'denied') {
    return new Response(JSON.stringify({ errors: ['permission denied'] }), {
      status: 403,
    });
  }
  if (scenario === 'access_lost') {
    return new Response(JSON.stringify({ errors: ['lease revoked'] }), {
      status: 409,
    });
  }
  if (scenario === 'redirect') {
    return new Response(JSON.stringify({ errors: ['redirect'] }), {
      status: 302,
      headers: { location: 'http://127.0.0.1:9999/v1/redirect' },
    });
  }
  if (scenario === 'malformed') {
    return new Response(JSON.stringify({ unexpected: true }), { status: 200 });
  }
  if (scenario === 'oversized') {
    return new Response(JSON.stringify({ data: { value: 'x'.repeat(2_000) } }), {
      status: 200,
    });
  }
  if (mode === 'dynamic') {
    return new Response(JSON.stringify({
      request_id: 'request-shared',
      lease_id: 'database/creds/payments/lease-shared',
      renewable: false,
      lease_duration: 300,
      data: {
        username: TOKEN,
        password: 'vault-dynamic-password',
        unrelated: 'must-not-project',
      },
      wrap_info: null,
      warnings: null,
      auth: null,
      mount_type: 'database',
    }), { status: 200 });
  }
  return new Response(JSON.stringify({
    request_id: 'request-shared',
    lease_id: '',
    renewable: false,
    lease_duration: 0,
    data: {
      data: {
        token: TOKEN,
        unrelated: 'must-not-project',
      },
      metadata: {
        version: 1,
      },
    },
    wrap_info: null,
    warnings: null,
    auth: null,
    mount_type: 'kv',
  }), { status: 200 });
}

function fixtureFactory(
  mode: VaultConformanceMode,
): ExternalBrokerHarnessFactory {
  return async scenario => {
    let upstream = 0;
    let unsafeFollowUp = 0;
    let fallback = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const endpoint = typeof input === 'string' ? input : input.toString();
      const expectedPath = mode === 'kv-v2'
        ? '/v1/secret/data/payments/runtime'
        : '/v1/database/creds/payments';
      if (new URL(endpoint).pathname !== expectedPath) {
        throw new Error(`unexpected Vault path:${new URL(endpoint).pathname}`);
      }
      upstream += 1;
      if (scenario === 'timeout') {
        return new Promise((resolve, reject) => {
          const signal = init?.signal;
          const rejectAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (signal?.aborted) {
            rejectAbort();
            return;
          }
          signal?.addEventListener('abort', rejectAbort, { once: true });
        });
      }
      return responseFor(scenario, mode);
    };
    const mapping = mode === 'kv-v2'
      ? {
          kind: 'kv-v2',
          providerInstanceId: 'vault-payments',
          mount: 'secret',
          path: 'payments/runtime',
          secretField: 'token',
          destinationOrigin: DESTINATION,
          requiredPermissions: SCOPES,
          tokenType: 'vault-kv-v2',
          leaseTtlSeconds: 300,
        }
      : {
          kind: 'dynamic',
          providerInstanceId: 'vault-payments',
          mount: 'database',
          role: 'payments',
          destinationOrigin: DESTINATION,
          requiredPermissions: SCOPES,
          tokenType: 'vault-dynamic',
          credentialFields: ['username', 'password'],
        };
    const bundle: ExternalBrokerBundleV1 =
      createVaultExternalBrokerBundle({
        externalProvider: mode === 'kv-v2' ? 'vault' : 'openbao',
        pinnedSecretManagerEndpoint: ENDPOINT,
        accountId: 'account-production',
        clusterId: 'cluster-primary',
        auth: { mode: 'token', token: 'operator-vault-token' },
        mappings: [mapping],
        timeoutMs: scenario === 'timeout' ? 5 : 50,
        maxResponseBytes: scenario === 'oversized' ? 64 : 8_192,
        clock: () => new Date(ISSUED_AT.getTime()),
        fetchImpl,
        allowInsecureLoopbackHttp: true,
      });
    const metadataResult = externalBrokerBundleMetadata(bundle);
    if (metadataResult.status !== 'registered') {
      throw new Error('expected registered metadata');
    }
    const baseIntent = intent();
    const run = async (
      selected: ExternalBrokerConformanceScenario,
      signal: AbortSignal,
    ): Promise<unknown> => {
      if (selected === 'origin_drift' || selected === 'account_drift') {
        const drifted = selected === 'origin_drift'
          ? Object.freeze({
              ...baseIntent,
              destination: Object.freeze({
                ...baseIntent.destination,
                origin: 'http://127.0.0.1:9999',
              }),
            })
          : Object.freeze({
              ...baseIntent,
              providerAccountId: 'account-other',
            });
        return bundle.acquire.acquire(drifted, signal);
      }
      return bundle.acquire.acquire(baseIntent, signal);
    };
    const harness: ExternalBrokerHarness = Object.freeze({
      bundle,
      metadata: metadataResult.metadata,
      validIntent: baseIntent,
      invalidIntents: invalidIntents(),
      grant: Object.freeze({
        destinationOrigin: DESTINATION,
        expiresAt: EXPIRES_AT,
        tokenType: mode === 'kv-v2' ? 'vault-kv-v2' : 'vault-dynamic',
        grantedScopes: SCOPES,
        tokenCanary: TOKEN,
      }),
      counters: Object.freeze({
        upstream: () => upstream,
        unsafeFollowUp: () => unsafeFollowUp,
        fallback: () => fallback,
      }),
      run,
      assertNoFallback: () => {
        if (fallback !== 0) throw new Error('fallback invoked');
        unsafeFollowUp = 0;
      },
    });
    return harness;
  };
}

describe('Vault external broker conformance', () => {
  it('passes the shared external broker matrix for KV v2', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'vault-kv-v2',
      fixtureFactory('kv-v2'),
    );
    expect(report.adapterName).toBe('vault-kv-v2');
    expect(report.passedCases).toBeGreaterThan(0);
  });

  it('passes the shared external broker matrix for dynamic secrets', async () => {
    const report = await runExternalBrokerConformanceSuite(
      'vault-dynamic-secrets',
      fixtureFactory('dynamic'),
    );
    expect(report.adapterName).toBe('vault-dynamic-secrets');
    expect(report.passedCases).toBeGreaterThan(0);
  });
});
