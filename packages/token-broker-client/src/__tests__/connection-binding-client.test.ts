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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { ConnectionBindingClient } from '../connection-binding-client.js';

const tenantRef = createTenantRef('tenant-p0');
const principal = { kind: 'user', entityRef: 'user:default/alice' } satisfies {
  readonly kind: 'user';
  readonly entityRef: string;
};
const fixtureRoot = new URL(
  '../../test-fixtures/v1/',
  import.meta.url,
);

function fixture(path: string): unknown {
  return JSON.parse(readFileSync(
    fileURLToPath(new URL(path, fixtureRoot)),
    'utf8',
  ));
}

function client(fetchImpl: typeof fetch): ConnectionBindingClient {
  return new ConnectionBindingClient({
    baseUrl: 'https://broker.example.test',
    internalServiceToken: 'broker-token',
    fetchImpl,
  });
}

describe('ConnectionBindingClient', () => {
  it('uses exact P0 lookup and verify routes with exact request keys', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(
        fixture('lookup/owned.response.json'),
      )))
      .mockResolvedValueOnce(new Response(JSON.stringify(
        fixture('verify-reauth/verified.response.json'),
      )));
    const broker = client(fetchImpl);
    await broker.lookupConnection({
      tenantRef,
      principal,
      connectionIds: ['connection-p0-github'],
    }, new AbortController().signal);
    await broker.verifyReauth({
      runId: 'run-p0-verify',
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
      consentRef: 'consent-p0',
      providerInstanceId: 'github-enterprise',
    }, new AbortController().signal);
    expect(fetchImpl.mock.calls.map(call => String(call[0]))).toEqual([
      'https://broker.example.test/internal/v1/connections/lookup',
      'https://broker.example.test/internal/v1/connections/verify-reauth',
    ]);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual(
      fixture('lookup/owned.request.json'),
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual(
      fixture('verify-reauth/request.json'),
    );
  });

  it('maps 404 lookup uniformly and rejects ownership mismatches', async () => {
    const denied = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('lookup/denied.response.json')),
        { status: 404 },
      ),
    ));
    await expect(denied.lookupConnection({
      tenantRef,
      principal,
      connectionIds: ['connection-p0-github'],
    }, new AbortController().signal)).resolves.toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });

    const mismatch = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        connectionId: 'connection-p0-github',
        tenantRef: 'tenant-other',
        principal,
        providerInstanceId: 'github-enterprise',
        status: 'connected',
      })),
    ));
    await expect(mismatch.lookupConnection({
      tenantRef,
      principal,
      connectionIds: ['connection-p0-github'],
    }, new AbortController().signal)).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_INVALID',
    });
  });

  it.each([
    ['verified', 200],
    ['not_completed', 200],
    ['account_mismatch', 200],
    ['access_revoked', 403],
  ])('accepts the exact %s verify outcome at %s', async (outcome, status) => {
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify({ outcome }),
        { status },
      ),
    ));
    await expect(broker.verifyReauth({
      runId: 'run-p0',
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
      consentRef: 'consent-p0',
      providerInstanceId: 'github-enterprise',
    }, new AbortController().signal)).resolves.toEqual({ outcome });
  });

  it('requires 403 access_revoked and rejects malformed metadata and duplicate IDs', async () => {
    const malformed = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify({ outcome: 'verified' }),
        { status: 403 },
      ),
    ));
    await expect(malformed.verifyReauth({
      runId: 'run-p0',
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
      consentRef: 'consent-p0',
      providerInstanceId: 'github-enterprise',
    }, new AbortController().signal)).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_INVALID',
    });

    const duplicateFetch = vi.fn<typeof fetch>();
    await expect(client(duplicateFetch).lookupConnection({
      tenantRef,
      principal,
      connectionIds: ['same', 'same'],
    }, new AbortController().signal)).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_INVALID',
    });
    expect(duplicateFetch).not.toHaveBeenCalled();
    expect('listConnections' in client(duplicateFetch)).toBe(false);
    expect('revokeConnection' in client(duplicateFetch)).toBe(false);
  });
});
