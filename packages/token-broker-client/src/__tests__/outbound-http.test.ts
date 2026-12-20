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
import { describe, expect, it, vi } from 'vitest';
import { HardenedHttpClient } from '../outbound-http.js';

const route = '/internal/v1/tokens/exchange';
const token = 'service-token-canary';

function signal(): AbortSignal {
  return new AbortController().signal;
}

function jsonResponse(
  value: unknown,
  headers?: Readonly<Record<string, string>>,
): Response {
  return new Response(JSON.stringify(value), { headers });
}

function chunkedResponse(chunks: readonly Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream);
}

describe('HardenedHttpClient', () => {
  it.each([
    'file:///tmp/token-broker',
    'ftp://example.test',
    'https://example.test/path',
    'https://example.test?query=1',
    'https://example.test#fragment',
    'https://user:pass@example.test',
    'https://example.test@evil.test',
    'https://%75ser:%70ass@example.test',
  ])('rejects unsafe base URL %s', baseUrl => {
    expect(() => new HardenedHttpClient({
      baseUrl,
      internalServiceToken: token,
      fetchImpl: vi.fn<typeof fetch>(),
    })).toThrow('TOKEN_BROKER_CONFIG_INVALID');
  });

  it('requires the loopback development flag for HTTP and accepts HTTPS', async () => {
    expect(() => new HardenedHttpClient({
      baseUrl: 'http://127.0.0.1:7010',
      internalServiceToken: token,
    })).toThrow('TOKEN_BROKER_CONFIG_INVALID');
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
    const secure = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      fetchImpl,
    });
    const loopback = new HardenedHttpClient({
      baseUrl: 'http://[::1]:7010/',
      internalServiceToken: token,
      allowInsecureHttpInDev: true,
      fetchImpl,
    });
    await secure.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: signal(),
    });
    await loopback.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: signal(),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[1]?.[0])).toBe(
      'http://[::1]:7010/internal/v1/tokens/exchange',
    );
  });

  it('joins one fixed route, rejects redirects, and never echoes service tokens', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => jsonResponse({ ok: true }),
    );
    const client = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      fetchImpl,
    });
    await client.requestJson({
      path: route,
      method: 'POST',
      body: { principal: 'user:default/alice' },
      signal: signal(),
    });
    const call = fetchImpl.mock.calls[0];
    expect(String(call?.[0])).toBe(
      'https://broker.example.test/internal/v1/tokens/exchange',
    );
    expect(call?.[1]?.redirect).toBe('error');
    expect(String(call?.[1]?.headers)).not.toContain(token);

    const redirectFailure = vi.fn<typeof fetch>(
      async () => {
        throw new Error('redirect blocked');
      },
    );
    const failing = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      fetchImpl: redirectFailure,
    });
    await expect(failing.requestJson({
      path: route,
      method: 'POST',
      body: { raw: token },
      signal: signal(),
    })).rejects.toMatchObject({
      code: 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE',
    });

    const unsafeRequest = JSON.parse(JSON.stringify({
      path: '//evil.example.test/internal/v1/tokens/exchange',
      method: 'POST',
      body: {},
      signal: signal(),
    }));
    await expect(client.requestJson(unsafeRequest)).rejects.toMatchObject({
      code: 'TOKEN_BROKER_CONFIG_INVALID',
    });
  });

  it('prevents dispatch for a caller-aborted request', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      fetchImpl,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(client.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: controller.signal,
    })).rejects.toMatchObject({
      code: 'TOKEN_BROKER_REQUEST_ABORTED',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('propagates in-flight caller cancellation and bounded timeout aborts', async () => {
    const callerFetch = vi.fn<typeof fetch>(
      (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    const callerClient = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      timeoutMs: 1_000,
      fetchImpl: callerFetch,
    });
    const controller = new AbortController();
    const callerRequest = callerClient.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: controller.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    await expect(callerRequest).rejects.toMatchObject({
      code: 'TOKEN_BROKER_REQUEST_ABORTED',
    });

    const timeoutFetch = vi.fn<typeof fetch>(
      (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    const timeoutClient = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      timeoutMs: 5,
      fetchImpl: timeoutFetch,
    });
    await expect(timeoutClient.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: 'TOKEN_BROKER_REQUEST_TIMEOUT',
    });
  });

  it('rejects declared and streamed responses above the exact byte cap', async () => {
    const declared = vi.fn<typeof fetch>(
      async () => jsonResponse({ ok: true }, { 'content-length': '5' }),
    );
    const declaredClient = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      maxResponseBytes: 4,
      fetchImpl: declared,
    });
    await expect(declaredClient.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: signal(),
    })).rejects.toMatchObject({
      code: 'TOKEN_BROKER_RESPONSE_TOO_LARGE',
    });

    const streamed = vi.fn<typeof fetch>(async () => chunkedResponse([
      new Uint8Array([1, 2]),
      new Uint8Array([3, 4]),
      new Uint8Array([5]),
    ]));
    const streamClient = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      maxResponseBytes: 4,
      fetchImpl: streamed,
    });
    await expect(streamClient.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: signal(),
    })).rejects.toMatchObject({
      code: 'TOKEN_BROKER_RESPONSE_TOO_LARGE',
    });
  });

  it('fails closed for malformed, missing, or over-limit JSON bodies', async () => {
    const cases = [
      new Response('{'),
      new Response(null),
      new Response('', { status: 200 }),
    ];
    for (const response of cases) {
      const client = new HardenedHttpClient({
        baseUrl: 'https://broker.example.test',
        internalServiceToken: token,
        fetchImpl: vi.fn<typeof fetch>(async () => response),
      });
      await expect(client.requestJson({
        path: route,
        method: 'POST',
        body: {},
        signal: signal(),
      })).rejects.toMatchObject({
        code: 'TOKEN_BROKER_RESPONSE_MALFORMED',
      });
    }
  });

  it('returns bounded JSON as an unknown runtime value', async () => {
    const value = { ok: true, nested: [1, 2] };
    const client = new HardenedHttpClient({
      baseUrl: 'https://broker.example.test',
      internalServiceToken: token,
      maxResponseBytes: 1_024,
      fetchImpl: vi.fn<typeof fetch>(async () => jsonResponse(value)),
    });
    await expect(client.requestJson({
      path: route,
      method: 'POST',
      body: {},
      signal: signal(),
    })).resolves.toEqual({ status: 200, value });
  });
});
