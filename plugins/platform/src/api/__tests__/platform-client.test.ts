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
import {
  createPlatformRunEvidenceReader,
  PlatformApiError,
  PlatformClient,
} from '../platform-client.js';

function createClient(fetch: typeof globalThis.fetch) {
  return new PlatformClient({
    discoveryApi: { getBaseUrl: vi.fn(async () => 'http://platform.test/api/platform') },
    fetchApi: { fetch },
  });
}

describe('PlatformClient', () => {
  it('[REQ-327] offers diagnostics a read-only, caller-authenticated evidence client', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'FORBIDDEN' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }));
    const reader = createPlatformRunEvidenceReader(createClient(fetch));

    expect(Object.keys(reader).sort()).toEqual(['getRun', 'streamRunEvents']);
    await expect(reader.getRun('private-run')).rejects.toMatchObject({
      name: 'PlatformApiError',
      status: 403,
      message: 'Platform API request failed with HTTP 403',
    });
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/platform/runs/private-run',
    );
  });

  it('[REQ-300] submits a run with its idempotency key and returns the server-issued identity', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      runId: 'run-server-17',
      replayed: false,
      status: 'accepted_locally',
    }), { status: 201, headers: { 'content-type': 'application/json' } }));
    const client = createClient(fetch);

    await expect(client.createRun({ definitionId: 'demo' }, 'request-once')).resolves.toEqual({
      runId: 'run-server-17',
      replayed: false,
      status: 'accepted_locally',
    });
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/platform/runs',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'request-once',
        },
        body: JSON.stringify({ definitionId: 'demo' }),
      }),
    );
  });

  it('[REQ-302] reads a URL-escaped run snapshot and derives status from its projection', async () => {
    const run = {
      temporalProjection: { status: 'completed', terminalOutcome: 'succeeded' },
    };
    const fetch = vi.fn(async () => new Response(JSON.stringify(run), { status: 200 }));

    await expect(createClient(fetch).getRun('tenant/run 17')).resolves.toEqual({
      run,
      status: 'completed',
      terminalOutcome: 'succeeded',
      events: [],
    });
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/platform/runs/tenant%2Frun%2017',
    );
  });

  it('[REQ-303] preserves the HTTP status and response payload in typed API errors', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ reason: 'denied' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(createClient(fetch).getRun('private-run')).rejects.toMatchObject({
      name: 'PlatformApiError',
      status: 403,
      payload: { reason: 'denied' },
    } satisfies Partial<PlatformApiError>);
  });

  it('[REQ-304/305/306] replays from Last-Event-ID and decodes SSE frames split across chunks', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'id: 20\ndata: {"eventId":"e20",',
      '"seq":20,"type":"step.started"}\n\n',
      'id: 21\ndata: {"eventId":"e21","seq":21,',
      '"type":"step.completed"}\n\n',
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const fetch = vi.fn(async () => new Response(body, { status: 200 }));
    const iterator = createClient(fetch).streamRunEvents('run/with space', '19');

    const events = [];
    for await (const event of iterator) events.push(event);

    expect(events).toEqual([
      { eventId: 'e20', seq: 20, type: 'step.started' },
      { eventId: 'e21', seq: 21, type: 'step.completed' },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/platform/runs/run%2Fwith%20space/events',
      { headers: { 'Last-Event-ID': '19' } },
    );
  });

  it('[REQ-307] reports non-success responses when opening an event stream', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'not_found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(async () => {
      for await (const event of createClient(fetch).streamRunEvents('missing-run')) void event;
    }).rejects.toMatchObject({ name: 'PlatformApiError', status: 404 });
  });
});
