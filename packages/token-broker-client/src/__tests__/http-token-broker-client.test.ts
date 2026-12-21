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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createTenantRef,
  type CredentialIntent,
} from '@ai-crew-suite/workflow-core';
import { HttpTokenBrokerClient } from '../http-token-broker-client.js';

const fixtureRoot = new URL(
  '../../test-fixtures/v1/exchange/',
  import.meta.url,
);

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(
    fileURLToPath(new URL(name, fixtureRoot)),
    'utf8',
  ));
}

function intent(): CredentialIntent {
  return {
    runId: 'run-p0',
    operationKey: 'operation-p0',
    attempt: 1,
    tenantRef: createTenantRef('tenant-p0'),
    principal: { kind: 'user', entityRef: 'user:default/alice' },
    capabilityId: 'github.read',
    standing: 'user',
    connectionId: 'connection-p0-github',
    providerAccountId: 'provider-account-p0',
    destination: {
      providerInstanceId: 'github-enterprise',
      origin: 'https://api.github.example',
    },
    requiredPermissions: ['repo:read'],
    allowedOrigins: ['https://api.github.example'],
  };
}

function client(fetchImpl: typeof fetch): HttpTokenBrokerClient {
  return new HttpTokenBrokerClient({
    baseUrl: 'https://broker.example.test',
    internalServiceToken: 'broker-token',
    fetchImpl,
  });
}

describe('HttpTokenBrokerClient', () => {
  it('posts only the exchange route and returns a rehydrated Date lease', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(fixture('granted.response.json'))),
    );
    const broker = client(fetchImpl);
    const result = await broker.acquire(intent(), new AbortController().signal);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      'https://broker.example.test/internal/v1/tokens/exchange',
    );
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(result.status).toBe('granted');
    if (result.status !== 'granted') throw new Error('expected grant');
    expect(result.expiresAt).toBeInstanceOf(Date);
  });

  it('validates intent before dispatch', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const broker = client(fetchImpl);
    await expect(broker.acquire({
      ...intent(),
      runId: '',
    }, new AbortController().signal)).rejects.toThrow('runId is required');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps exact denial and access-loss fixtures', async () => {
    const denied = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('denied-binding.response.json')),
        { status: 404 },
      ),
    ));
    await expect(denied.acquire(
      intent(),
      new AbortController().signal,
    )).resolves.toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });

    const lost = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('access-lost.response.json')),
        { status: 409 },
      ),
    ));
    await expect(lost.acquire(
      intent(),
      new AbortController().signal,
    )).resolves.toEqual(fixture('access-lost.response.json'));
  });

  it.each([
    'refresh_rejected',
    'grant_revoked',
    'consent_expired',
    'provider_account_mismatch',
  ])('accepts the %s access-loss reason', async reason => {
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        status: 'access_lost',
        reason,
        connectionId: 'connection-p2',
      }), { status: 409 }),
    ));
    await expect(broker.acquire(
      intent(),
      new AbortController().signal,
    )).resolves.toEqual({
      status: 'access_lost',
      reason,
      connectionId: 'connection-p2',
    });
  });

  it.each([
    'connection_unavailable',
    'tenant_mismatch',
    'binding_mismatch',
    'standing_not_permitted',
    'destination_not_bound',
  ])('accepts the %s denial reason', async reason => {
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        status: 'denied',
        reason,
      }), { status: 404 }),
    ));
    await expect(broker.acquire(
      intent(),
      new AbortController().signal,
    )).resolves.toEqual({
      status: 'denied',
      reason,
    });
  });

  it('rejects an unknown broker reason', async () => {
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        status: 'access_lost',
        reason: 'plausible_future_reason',
        connectionId: 'connection-p2',
      }), { status: 409 }),
    ));
    await expect(broker.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_MISMATCH',
    });
  });

  it('fails closed for the legacy response and malformed status combinations', async () => {
    const legacy = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        status: 'granted',
        credential: { referenceId: 'unsafe' },
        expiresAt: '2030-01-01T00:05:00.000Z',
      })),
    ));
    await expect(legacy.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_MISMATCH',
    });

    const mismatch = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('granted.response.json')),
        { status: 403 },
      ),
    ));
    await expect(mismatch.acquire(
      intent(),
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_MISMATCH',
    });
  });

  it('maps 503 without exposing response material', async () => {
    const canary = 'raw-body-token';
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(canary, { status: 503 }),
    ));
    let text = '';
    try {
      await broker.acquire(intent(), new AbortController().signal);
    } catch (error) {
      text = String(error);
    }
    expect(text).toContain('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
    expect(text).not.toContain(canary);
  });
});
