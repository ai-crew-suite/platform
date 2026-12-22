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
import { validateExternalBrokerBundle } from '@ai-crew-suite/token-broker-client';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import {
  createAzureExternalBrokerBundle,
  type AzureExternalBrokerConfig,
  type AzureSecretTransport,
} from '../index.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const CANARY = 'azure-secret-canary';
const CONFIG: AzureExternalBrokerConfig = Object.freeze({
  externalProvider: 'azure-key-vault-secrets',
  pinnedVaultOrigin: 'https://crew-vault.vault.azure.net',
  vaultAccount: 'crew-vault',
  tenantId: '11111111-1111-4111-8111-111111111111',
  subscriptionId: '22222222-2222-4222-8222-222222222222',
  allowedRegions: Object.freeze(['eastus2']),
  secrets: Object.freeze([
    Object.freeze({
      tenantRef: 'tenant-a',
      providerAccountId: 'account-a',
      providerInstanceId: 'azure-service-a',
      destinationOrigin: 'https://api.example.com',
      secretName: 'service-token',
      secretVersion: '0123456789abcdef0123456789abcdef',
      region: 'eastus2',
      grantedScopes: Object.freeze(['read:resource']),
    }),
  ]),
  workloadIdentity: Object.freeze({
    kind: 'azure-workload-identity',
    assumptions:
      'The workload identity is restricted to the configured vault tenant.',
  }),
  timeoutMs: 25,
  maximumSecretBytes: 4_096,
});

const INTENT: CredentialIntent = Object.freeze({
  runId: 'run-a',
  operationKey: 'operation-a',
  attempt: 1,
  tenantRef: createTenantRef('tenant-a'),
  principal: Object.freeze({
    kind: 'service',
    servicePrincipalId: 'principal-a',
  }),
  capabilityId: 'capability-a',
  standing: 'service',
  connectionId: 'connection-a',
  providerAccountId: 'account-a',
  destination: Object.freeze({
    providerInstanceId: 'azure-service-a',
    origin: 'https://api.example.com',
  }),
  requiredPermissions: Object.freeze(['read:resource']),
  allowedOrigins: Object.freeze(['https://api.example.com']),
});

interface RecordingTransport extends AzureSecretTransport {
  readonly calls: () => number;
  readonly names: () => readonly string[];
}

function wireValue(options: {
  readonly accessToken?: string;
  readonly destinationOrigin?: string;
  readonly grantedScopes?: readonly string[];
} = {}): string {
  return JSON.stringify({
    protocolVersion: '1',
    issuedAtUtc: '2025-12-31T23:55:00.000Z',
    expiresAtUtc: '2026-01-01T00:05:00.000Z',
    accessToken: options.accessToken ?? CANARY,
    tokenType: 'Bearer',
    destinationOrigin:
      options.destinationOrigin ?? 'https://api.example.com',
    grantedScopes: options.grantedScopes ?? ['read:resource'],
  });
}

function secretResponse(options: {
  readonly value?: string;
  readonly id?: string;
  readonly enabled?: boolean;
  readonly expiresOn?: Date;
  readonly accountTag?: string;
  readonly regionTag?: string;
} = {}): Readonly<Record<string, unknown>> {
  return Object.freeze({
    id:
      options.id ??
      'https://crew-vault.vault.azure.net/secrets/service-token/' +
        '0123456789abcdef0123456789abcdef',
    name: 'service-token',
    properties: Object.freeze({
      version: '0123456789abcdef0123456789abcdef',
      enabled: options.enabled ?? true,
      expiresOn:
        options.expiresOn ?? new Date('2026-01-01T00:10:00.000Z'),
      tags: Object.freeze({
        'ai-crew-suite-vault-account-id':
          options.accountTag ?? 'crew-vault',
        'ai-crew-suite-subscription-id':
          '22222222-2222-4222-8222-222222222222',
        'ai-crew-suite-region': options.regionTag ?? 'eastus2',
      }),
    }),
    value: options.value ?? wireValue(),
  });
}

function recordingTransport(
  response: unknown = secretResponse(),
): RecordingTransport {
  let calls = 0;
  const names: string[] = [];
  return Object.freeze({
    calls: () => calls,
    names: () => Object.freeze([...names]),
    async getSecret(name: string, version: string) {
      calls += 1;
      names.push(`${name}/${version}`);
      return response;
    },
  });
}

function expectCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(Error);
  expect(
    typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code,
  ).toBe(code);
}

describe('Azure external broker conformance', () => {
  it('dispatches once and grants only through the rehydrated envelope', async () => {
    const transport = recordingTransport();
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => NOW,
    });
    const result = await bundle.acquire.acquire(
      INTENT,
      new AbortController().signal,
    );

    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Reflect.ownKeys(bundle)).toEqual(['protocolVersion', 'acquire']);
    expect(bundle.protocolVersion).toBe(1);
    expect(result.status).toBe('granted');
    expect(transport.calls()).toBe(1);
    expect(transport.names()).toEqual([
      'service-token/0123456789abcdef0123456789abcdef',
    ]);
    if (result.status !== 'granted') {
      throw new Error('expected grant');
    }
    expect(JSON.stringify(result)).not.toContain(CANARY);
    expect(result.credential.boundOrigin).toBe('https://api.example.com');
    expect(result.credential.expiresAt.toISOString()).toBe(
      '2026-01-01T00:05:00.000Z',
    );
  });

  it('rejects invalid intent dimensions before transport dispatch', async () => {
    const transport = recordingTransport();
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => NOW,
    });
    const invalid: CredentialIntent[] = [
      { ...INTENT, runId: ' ' },
      { ...INTENT, operationKey: '' },
      { ...INTENT, attempt: 0 },
      { ...INTENT, tenantRef: createTenantRef('tenant-b') },
      { ...INTENT, providerAccountId: 'account-b' },
      {
        ...INTENT,
        destination: {
          providerInstanceId: 'azure-service-b',
          origin: INTENT.destination.origin,
        },
      },
      {
        ...INTENT,
        destination: {
          providerInstanceId: INTENT.destination.providerInstanceId,
          origin: 'https://other.example.com',
        },
      },
      { ...INTENT, requiredPermissions: ['write:resource'] },
    ];
    for (const intent of invalid) {
      await expect(
        bundle.acquire.acquire(intent, new AbortController().signal),
      ).rejects.toMatchObject({
        code: 'TOKEN_BROKER_CONFIG_INVALID',
      });
    }
    expect(transport.calls()).toBe(0);
  });

  it('maps hidden and denied secrets to connection unavailable', async () => {
    const transport: AzureSecretTransport = Object.freeze({
      async getSecret() {
        throw Object.freeze({
          code: 'SecretNotFound',
          statusCode: 404,
        });
      },
    });
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => NOW,
    });
    await expect(
      bundle.acquire.acquire(INTENT, new AbortController().signal),
    ).resolves.toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  });

  it.each([
    {
      name: 'disabled secret',
      response: secretResponse({ enabled: false }),
      reason: 'security_revoked',
    },
    {
      name: 'expired secret',
      response: secretResponse({
        expiresOn: new Date('2025-12-31T23:59:00.000Z'),
      }),
      reason: 'expired_no_refresh',
    },
    {
      name: 'vault drift',
      response: secretResponse({
        id:
          'https://other-vault.vault.azure.net/secrets/service-token/' +
          '0123456789abcdef0123456789abcdef',
      }),
      reason: 'provider_account_mismatch',
    },
    {
      name: 'account drift',
      response: secretResponse({ accountTag: 'other-vault' }),
      reason: 'provider_account_mismatch',
    },
    {
      name: 'region drift',
      response: secretResponse({ regionTag: 'westus2' }),
      reason: 'provider_account_mismatch',
    },
    {
      name: 'destination drift',
      response: secretResponse({
        value: wireValue({ destinationOrigin: 'https://other.example.com' }),
      }),
      reason: 'provider_account_mismatch',
    },
  ])('maps $name to access lost', async ({ response, reason }) => {
    const transport = recordingTransport(response);
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => NOW,
    });
    const result = await bundle.acquire.acquire(
      INTENT,
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      status: 'access_lost',
      reason,
      connectionId: 'connection-a',
    });
    expect(transport.calls()).toBe(1);
  });

  it('rejects malformed and oversized values without follow-up operations', async () => {
    for (const response of [
      secretResponse({ value: '{"protocolVersion":"1"}' }),
      secretResponse({ value: 'x'.repeat(4_097) }),
    ]) {
      const transport = recordingTransport(response);
      const bundle = await createAzureExternalBrokerBundle(CONFIG, {
        transport,
        now: () => NOW,
      });
      await expect(
        bundle.acquire.acquire(INTENT, new AbortController().signal),
      ).rejects.toMatchObject({
        code: 'TOKEN_BROKER_PROTOCOL_INVALID',
      });
      expect(transport.calls()).toBe(1);
    }
  });

  it('distinguishes caller abort from timeout', async () => {
    const transport: AzureSecretTransport = Object.freeze({
      getSecret(
        _name: string,
        _version: string,
        options: {
          readonly abortSignal: AbortSignal;
          readonly timeoutMs: number;
        },
      ) {
        return new Promise((_resolve, reject) => {
          options.abortSignal.addEventListener(
            'abort',
            () => reject(new Error('aborted transport')),
            { once: true },
          );
        });
      },
    });
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport,
      now: () => NOW,
    });
    const caller = new AbortController();
    caller.abort();
    try {
      await bundle.acquire.acquire(INTENT, caller.signal);
      throw new Error('caller abort was accepted');
    } catch (error) {
      expectCode(error, 'TOKEN_BROKER_REQUEST_ABORTED');
    }
    try {
      await bundle.acquire.acquire(INTENT, new AbortController().signal);
      throw new Error('timeout was accepted');
    } catch (error) {
      expectCode(error, 'TOKEN_BROKER_REQUEST_TIMEOUT');
    }
  });

  it('emits validated metadata and no secret-bearing diagnostic', async () => {
    const bundle = await createAzureExternalBrokerBundle(CONFIG, {
      transport: recordingTransport(),
      now: () => NOW,
    });
    const validation = validateExternalBrokerBundle(
      bundle,
      'azure-key-vault-secrets',
    );
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') {
      throw new Error('bundle validation failed');
    }
    expect(Object.isFrozen(validation.metadata)).toBe(true);
    const diagnostic = JSON.stringify(validation.diagnostic);
    expect(diagnostic).not.toContain(CANARY);
    expect(diagnostic).not.toContain('service-token');
    expect(diagnostic).not.toContain('account-a');
    expect(bundle.binding).toBeUndefined();
    expect(bundle.management).toBeUndefined();
    expect(bundle.consent).toBeUndefined();
  });

  it('exposes consent only for an exact configured URL and provider', async () => {
    const bundle = await createAzureExternalBrokerBundle(
      {
        ...CONFIG,
        externalConsentUrl: 'https://portal.example.com',
      },
      { transport: recordingTransport(), now: () => NOW },
    );
    expect(bundle.consent).toBeDefined();
    await expect(
      bundle.consent?.createAuthorizationUrl(
        {
          tenantRef: INTENT.tenantRef,
          principal: INTENT.principal,
          providerInstanceId: INTENT.destination.providerInstanceId,
        },
        new AbortController().signal,
      ),
    ).resolves.toEqual({
      status: 'external_consent',
      authorizationUrl: 'https://portal.example.com',
    });
  });
});
