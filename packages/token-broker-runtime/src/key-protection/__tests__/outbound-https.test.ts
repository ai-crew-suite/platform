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
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  requestHardenedJson,
} from '../outbound-https.js';

const servers: Server[] = [];

async function serverFor(
  response: (
    status: number,
    body: string,
  ) => { readonly status: number; readonly body: string },
): Promise<string> {
  let calls = 0;
  const server = createServer((request, responseStream) => {
    calls += 1;
    const result = response(calls, request.url ?? '');
    responseStream.statusCode = result.status;
    responseStream.setHeader('content-type', 'application/json');
    responseStream.end(result.body);
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected loopback listener');
  }
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server =>
    new Promise<void>((resolve, reject) => {
      server.close(error => error === undefined ? resolve() : reject(error));
    })));
});

describe('hardened KMS HTTPS request', () => {
  it('accepts the exact pinned loopback target once', async () => {
    const origin = await serverFor(() => ({
      status: 200,
      body: '{"status":"ok"}',
    }));
    await expect(requestHardenedJson({
      url: `${origin}/v1/transit/keys/key-1`,
      method: 'GET',
      ceiling: {
        pinnedKmsEndpoint: origin,
        allowLoopbackDevelopment: true,
        timeoutMs: 1_000,
        maxResponseBytes: 1024,
        allowedPathPrefixes: ['/v1/transit/'],
      },
    })).resolves.toEqual({ status: 'ok' });
  });

  it('rejects redirects, oversized responses, and origin drift', async () => {
    const redirect = await serverFor(() => ({
      status: 302,
      body: '{}',
    }));
    const ceiling = {
      pinnedKmsEndpoint: redirect,
      allowLoopbackDevelopment: true,
      timeoutMs: 1_000,
      maxResponseBytes: 64,
      allowedPathPrefixes: ['/v1/transit/'],
    };
    await expect(requestHardenedJson({
      url: `${redirect}/v1/transit/keys/key-1`,
      method: 'GET',
      ceiling,
    })).rejects.toThrow('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
    await expect(requestHardenedJson({
      url: 'http://127.0.0.2:1/v1/transit/keys/key-1',
      method: 'GET',
      ceiling,
    })).rejects.toThrow('TOKEN_BROKER_KMS_ENDPOINT_INVALID');

    const oversized = await serverFor(() => ({
      status: 200,
      body: JSON.stringify({ value: 'x'.repeat(128) }),
    }));
    await expect(requestHardenedJson({
      url: `${oversized}/v1/transit/keys/key-1`,
      method: 'GET',
      ceiling: {
        ...ceiling,
        pinnedKmsEndpoint: oversized,
      },
    })).rejects.toThrow('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
  });

  it('rejects private and credential-bearing operator endpoints', async () => {
    await expect(requestHardenedJson({
      url: 'https://10.0.0.1/v1/transit/keys/key-1',
      method: 'GET',
      ceiling: {
        pinnedKmsEndpoint: 'https://10.0.0.1',
        timeoutMs: 1_000,
        maxResponseBytes: 64,
        allowedPathPrefixes: ['/v1/transit/'],
      },
    })).rejects.toThrow('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
    await expect(requestHardenedJson({
      url: 'https://user:secret@example.com/v1/transit/keys/key-1',
      method: 'GET',
      ceiling: {
        pinnedKmsEndpoint: 'https://example.com',
        timeoutMs: 1_000,
        maxResponseBytes: 64,
        allowedPathPrefixes: ['/v1/transit/'],
      },
    })).rejects.toThrow('TOKEN_BROKER_KMS_ENDPOINT_INVALID');
  });
});
