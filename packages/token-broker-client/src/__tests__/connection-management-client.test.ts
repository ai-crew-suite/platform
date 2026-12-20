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
import { ConnectionManagementClient } from '../connection-management-client.js';

const fixtureRoot = new URL(
  '../../test-fixtures/v1/',
  import.meta.url,
);
const tenantRef = createTenantRef('tenant-p0');
const principal = { kind: 'user', entityRef: 'user:default/alice' } satisfies {
  readonly kind: 'user';
  readonly entityRef: string;
};

function fixture(path: string): unknown {
  return JSON.parse(readFileSync(
    fileURLToPath(new URL(path, fixtureRoot)),
    'utf8',
  ));
}

function client(fetchImpl: typeof fetch): ConnectionManagementClient {
  return new ConnectionManagementClient({
    baseUrl: 'https://broker.example.test',
    internalServiceToken: 'broker-token',
    fetchImpl,
  });
}

describe('ConnectionManagementClient', () => {
  it('uses exact list and revoke routes and sends owner fields', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(
        fixture('list/response.json'),
      )))
      .mockResolvedValueOnce(new Response(JSON.stringify(
        fixture('revoke/revoked.response.json'),
      )));
    const broker = client(fetchImpl);
    await expect(broker.listConnections({
      tenantRef,
      principal,
    }, new AbortController().signal)).resolves.toEqual(
      fixture('list/response.json'),
    );
    await broker.revokeConnection({
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
    }, new AbortController().signal);
    expect(fetchImpl.mock.calls.map(call => String(call[0]))).toEqual([
      'https://broker.example.test/internal/v1/connections/list',
      'https://broker.example.test/internal/v1/connections/revoke',
    ]);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual(
      fixture('list/request.json'),
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual(
      fixture('revoke/request.json'),
    );
  });

  it('rejects missing, unknown, and secret summary fields', async () => {
    const base = fixture('list/response.json');
    const record = typeof base === 'object' && base !== null
      ? base
      : {};
    const connections = 'connections' in record &&
      Array.isArray(record.connections)
      ? record.connections
      : [];
    const first = connections[0];
    const malformedValues = [
      { connections: [{ ...first, secret: 'hidden' }] },
      { connections: [{ ...first, lastUsedAtUtc: 'not-a-date' }] },
      { connections: [{ ...first, standing: 'actor' }] },
    ];
    for (const value of malformedValues) {
      const broker = client(vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(value)),
      ));
      await expect(broker.listConnections({
        tenantRef,
        principal,
      }, new AbortController().signal)).rejects.toMatchObject({
        code: 'TOKEN_BROKER_PROTOCOL_INVALID',
      });
    }
  });

  it('preserves revoked and pending completion states', async () => {
    const revoked = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(
        fixture('revoke/revoked.response.json'),
      )),
    ));
    await expect(revoked.revokeConnection({
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
    }, new AbortController().signal)).resolves.toEqual(
      fixture('revoke/revoked.response.json'),
    );

    const pending = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('revoke/revocation-pending.response.json')),
        { status: 202 },
      ),
    ));
    await expect(pending.revokeConnection({
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
    }, new AbortController().signal)).resolves.toEqual(
      fixture('revoke/revocation-pending.response.json'),
    );
  });

  it('maps list and revoke 404 values to uniform non-enumeration', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async (_input, init) => new Response(
        JSON.stringify(fixture(
          String(init?.body).includes('"connectionId"')
            ? 'revoke/denied.response.json'
            : 'list/denied.response.json',
        )),
        { status: 404 },
      ),
    );
    const broker = client(fetchImpl);
    const expected = {
      status: 'denied',
      reason: 'connection_unavailable',
    };
    await expect(broker.listConnections({
      tenantRef,
      principal,
    }, new AbortController().signal)).resolves.toEqual(expected);
    await expect(broker.revokeConnection({
      tenantRef,
      principal,
      connectionId: 'connection-p0-github',
    }, new AbortController().signal)).resolves.toEqual(expected);
  });
});
