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
import { ExternalJsonHttpClient } from '../index.js';

const endpoint = 'https://external.example.test/token';

function signal(): AbortSignal {
  return new AbortController().signal;
}

function resolver(
  ...results: (readonly string[])[]
): (hostname: string) => Promise<readonly string[]> {
  let index = 0;
  return async () => {
    const result = results[Math.min(index, results.length - 1)] ?? [];
    index += 1;
    return result;
  };
}

function response(
  body = '{"ok":true}',
  headers?: Readonly<Record<string, string>>,
): Response {
  return new Response(body, { headers });
}

function transport(options: {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly dnsResolutionPolicy?: (
    hostname: string,
  ) => Promise<readonly string[]>;
  readonly resolvedAddressPolicy?: (
    hostname: string,
    addresses: readonly string[],
  ) => boolean;
} = {}): ExternalJsonHttpClient {
  return new ExternalJsonHttpClient({
    pinnedEndpoint: endpoint,
    dnsResolutionPolicy: resolver(['203.0.113.10'], ['203.0.113.10']),
    ...options,
  });
}

describe('ExternalJsonHttpClient', () => {
  it.each([
    'http://external.example.test/token',
    'https://user:pass@external.example.test/token',
    'https://external.example.test/token#fragment',
  ])('rejects unsafe endpoint %s', unsafeEndpoint => {
    expect(() => new ExternalJsonHttpClient({
      pinnedEndpoint: unsafeEndpoint,
    })).toThrow('EXTERNAL_HTTP_CONFIG_INVALID');
  });

  it('allows explicitly enabled canonical loopback HTTP', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response());
    const client = new ExternalJsonHttpClient({
      pinnedEndpoint: 'http://127.0.0.1:8181/token',
      allowInsecureLoopbackHttp: true,
      fetchImpl,
    });
    await client.requestJson({
      endpoint: 'http://127.0.0.1:8181/token',
      method: 'POST',
      body: {},
      signal: signal(),
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('rejects endpoint drift, origin-only queries, and forbidden headers', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = transport({ fetchImpl });
    await expect(client.requestJson({
      endpoint: 'https://external.example.test/other',
      method: 'POST',
      body: {},
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_CONFIG_INVALID' });
    const queryClient = new ExternalJsonHttpClient({
      pinnedEndpoint: 'https://external.example.test/token?audience=one',
      dnsResolutionPolicy: resolver(['203.0.113.10'], ['203.0.113.10']),
    });
    await expect(queryClient.requestJson({
      endpoint: 'https://external.example.test/token?audience=one',
      method: 'POST',
      body: {},
      queryPolicy: 'origin-only',
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_CONFIG_INVALID' });
    await expect(client.requestJson({
      endpoint,
      method: 'POST',
      body: {},
      headers: { host: 'attacker.example.test' },
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_CONFIG_INVALID' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects private and DNS-rebinding resolutions before dispatch', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const privateClient = transport({
      fetchImpl,
      dnsResolutionPolicy: resolver(['169.254.169.254'], ['169.254.169.254']),
    });
    await expect(privateClient.requestJson({
      endpoint,
      method: 'POST',
      body: {},
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_CONFIG_INVALID' });

    const rebound = transport({
      fetchImpl,
      dnsResolutionPolicy: resolver(['203.0.113.10'], ['198.51.100.20']),
    });
    await expect(rebound.requestJson({
      endpoint,
      method: 'POST',
      body: {},
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_CONFIG_INVALID' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('permits an explicit resolved-address policy', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response());
    const client = transport({
      fetchImpl,
      dnsResolutionPolicy: resolver(['10.0.0.4'], ['10.0.0.4']),
      resolvedAddressPolicy: (_hostname, addresses) =>
        addresses.length === 1 && addresses[0] === '10.0.0.4',
    });
    await client.requestJson({
      endpoint,
      method: 'POST',
      body: {},
      signal: signal(),
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('classifies malformed, declared-oversize, and streaming-oversize responses', async () => {
    const malformed = transport({
      fetchImpl: vi.fn<typeof fetch>(async () => response('{')),
    });
    await expect(malformed.requestJson({
      endpoint,
      method: 'GET',
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_RESPONSE_MALFORMED' });

    const declared = transport({
      maxResponseBytes: 2,
      fetchImpl: vi.fn<typeof fetch>(
        async () => response('{}', { 'content-length': '3' }),
      ),
    });
    await expect(declared.requestJson({
      endpoint,
      method: 'GET',
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_RESPONSE_TOO_LARGE' });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    const streaming = transport({
      maxResponseBytes: 2,
      fetchImpl: vi.fn<typeof fetch>(async () => new Response(stream)),
    });
    await expect(streaming.requestJson({
      endpoint,
      method: 'GET',
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_RESPONSE_TOO_LARGE' });
  });

  it('distinguishes caller abort and timeout and dispatches neither for pre-abort', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const preFetch = vi.fn<typeof fetch>();
    await expect(transport({ fetchImpl: preFetch }).requestJson({
      endpoint,
      method: 'GET',
      signal: preAborted.signal,
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_REQUEST_ABORTED' });
    expect(preFetch).not.toHaveBeenCalled();

    const callerFetch = vi.fn<typeof fetch>(
      (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    const controller = new AbortController();
    const request = transport({ fetchImpl: callerFetch }).requestJson({
      endpoint,
      method: 'GET',
      signal: controller.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    await expect(request).rejects.toMatchObject({
      code: 'EXTERNAL_HTTP_REQUEST_ABORTED',
    });

    const timeoutFetch = vi.fn<typeof fetch>(
      (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    await expect(transport({
      timeoutMs: 5,
      fetchImpl: timeoutFetch,
    }).requestJson({
      endpoint,
      method: 'GET',
      signal: signal(),
    })).rejects.toMatchObject({
      code: 'EXTERNAL_HTTP_REQUEST_TIMEOUT',
    });
  });

  it('uses redirect-error and makes no retry after redirect failure', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error('redirect blocked');
    });
    const client = transport({ fetchImpl });
    await expect(client.requestJson({
      endpoint,
      method: 'GET',
      signal: signal(),
    })).rejects.toMatchObject({ code: 'EXTERNAL_HTTP_UPSTREAM_UNAVAILABLE' });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
});
