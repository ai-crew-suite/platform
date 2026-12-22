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
  type ConnectionBrokerStatus,
} from '../platform-client.js';

function createClient(fetch: typeof globalThis.fetch) {
  return new PlatformClient({
    discoveryApi: { getBaseUrl: vi.fn(async () => 'http://platform.test/api/ai-crew-suite') },
    fetchApi: { fetch },
  });
}

const localBrokerStatus: ConnectionBrokerStatus = {
  mode: 'kms-envelope-custody',
  label: 'Local Token Broker',
  capabilities: {
    binding: 'available',
    management: 'available',
    consent: 'available',
  },
};

describe('PlatformClient', () => {
  it('[REQ-430] maps connected-account routes with closed response guards', async () => {
    const responses = [
      {
        connections: [{
          connectionId: 'connection-1',
          providerInstanceId: 'github-main',
          displayName: 'GitHub',
          providerAccountDisplay: 'octo***@example.test',
          standing: 'user',
          status: 'connected',
          grantedScopes: ['repo:read'],
          lastUsedAtUtc: '2026-01-02T03:04:05.000Z',
        }],
        providers: [{
          providerInstanceId: 'github-main',
          displayName: 'GitHub',
          consentMode: 'available',
        }],
        brokerStatus: localBrokerStatus,
      },
      {
        authorizationUrl: 'https://github.example.test/oauth/authorize?state=opaque',
        consentId: 'consent-1',
      },
      {
        status: 'revocation_pending',
        connectionId: 'connection-1',
        retryable: true,
      },
      {
        status: 'verification_pending',
        resumed: false,
      },
    ];
    const fetch = vi.fn(async (
      _input: string | URL | Request,
      _init?: RequestInit,
    ) => new Response(
      JSON.stringify(responses.shift()),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const client = createClient(fetch);

    await expect(client.listConnections()).resolves.toMatchObject({
      connections: [{ displayName: 'GitHub' }],
    });
    await client.startOAuthConsent({
      providerInstanceId: 'github-main',
      postConnectRedirectUri: '/ai-crew-suite/connections',
    });
    await expect(client.revokeConnection('connection-1')).resolves.toEqual({
      status: 'revocation_pending',
      connectionId: 'connection-1',
      retryable: true,
    });
    await client.resumeRunAfterReauth('run-1', {
      connectionId: 'connection-1',
      consentId: 'consent-1',
    });

    expect(fetch.mock.calls.map(call => String(call[0]))).toEqual([
      'http://platform.test/api/ai-crew-suite/connections',
      'http://platform.test/api/ai-crew-suite/connections/oauth/start',
      'http://platform.test/api/ai-crew-suite/connections/connection-1/revoke',
      'http://platform.test/api/ai-crew-suite/runs/run-1/reauth/resume',
    ]);
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({
        providerInstanceId: 'github-main',
        postConnectRedirectUri: '/ai-crew-suite/connections',
      }),
    });
    expect(fetch.mock.calls[3]?.[1]?.body).toBe(JSON.stringify({
      connectionId: 'connection-1',
      consentId: 'consent-1',
    }));
  });

  it('accepts the closed external broker status projection', async () => {
    const externalResponse = {
      connections: [],
      providers: [],
      brokerStatus: {
        mode: 'external-broker',
        label: 'External Credential Provider',
        externalProvider: 'enterprise-broker',
        providerLabel: 'Enterprise Credentials',
        capabilities: {
          binding: 'available',
          management: 'unsupported',
          consent: 'unsupported',
        },
      },
    };
    const fetch = vi.fn(async () =>
      new Response(JSON.stringify(externalResponse)));

    await expect(createClient(fetch).listConnections()).resolves.toEqual(
      externalResponse,
    );
  });

  it('rejects incomplete, open, mismatched, or unsafe broker status', async () => {
    const valid = {
      connections: [],
      brokerStatus: {
        mode: 'external-broker',
        label: 'External Credential Provider',
        externalProvider: 'enterprise-broker',
        capabilities: {
          binding: 'unsupported',
          management: 'unsupported',
          consent: 'unsupported',
        },
      },
    };
    const malformed = [
      { connections: [] },
      {
        ...valid,
        diagnostic: 'must-not-cross-the-boundary',
      },
      {
        ...valid,
        brokerStatus: { ...valid.brokerStatus, label: 'Local Token Broker' },
      },
      {
        ...valid,
        brokerStatus: {
          ...valid.brokerStatus,
          externalProvider: 'arn:aws:secretsmanager:secret',
        },
      },
      {
        ...valid,
        brokerStatus: {
          ...valid.brokerStatus,
          providerLabel: 'Unsafe\u202eLabel',
        },
      },
      {
        ...valid,
        brokerStatus: {
          ...valid.brokerStatus,
          capabilities: {
            ...valid.brokerStatus.capabilities,
            consent: 'unknown',
          },
        },
      },
      {
        ...valid,
        brokerStatus: {
          ...valid.brokerStatus,
          capabilities: {
            ...valid.brokerStatus.capabilities,
            extra: 'unsupported',
          },
        },
      },
    ];

    for (const response of malformed) {
      const fetch = vi.fn(async () =>
        new Response(JSON.stringify(response)));
      await expect(createClient(fetch).listConnections()).rejects.toThrow(
        'invalid response',
      );
    }
  });

  it('[REQ-430] rejects malformed or unexpected OAuth start responses', async () => {
    const malformed = [
      {
        authorizationUrl: 'javascript:alert(1)',
        consentId: 'consent-1',
      },
      {
        authorizationUrl: 'https://user:secret@provider.example.test/oauth',
        consentId: 'consent-1',
      },
      {
        authorizationUrl: 'https://provider.example.test/oauth#fragment',
        consentId: 'consent-1',
      },
      {
        authorizationUrl: 'https://provider.example.test/oauth',
        consentId: 'consent-1',
        providerDiagnostic: 'secret',
      },
    ];
    for (const response of malformed) {
      const fetch = vi.fn(async (
        _input: string | URL | Request,
        _init?: RequestInit,
      ) => new Response(JSON.stringify(response)));
      await expect(createClient(fetch).startOAuthConsent({
        providerInstanceId: 'provider-1',
      })).rejects.toThrow('invalid response');
    }
    const fetch = vi.fn(async (
      _input: string | URL | Request,
      _init?: RequestInit,
    ) => new Response(JSON.stringify({
      authorizationUrl: 'https://provider.example.test/oauth',
      consentId: 'consent-1',
    })));
    await expect(createClient(fetch).startOAuthConsent({
      providerInstanceId: 'provider-1',
      postConnectRedirectUri: '//evil.example.test',
    })).rejects.toThrow('Invalid OAuth start request');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('[REQ-430] preserves unsupported consent without a navigation side effect', async () => {
    const fetch = vi.fn(async (
      _input: string | URL | Request,
      _init?: RequestInit,
    ) => new Response(JSON.stringify({
      status: 'unsupported',
      reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
    })));

    await expect(createClient(fetch).startOAuthConsent({
      providerInstanceId: 'external-provider',
    })).resolves.toEqual({
      status: 'unsupported',
      reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
    });
  });

  it('[REQ-432] distinguishes exact revoked and retryable pending responses', async () => {
    const revokedFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'revoked',
      connectionId: 'connection-1',
    }), { status: 200 }));
    const pendingFetch = vi.fn(async () => new Response(JSON.stringify({
      status: 'revocation_pending',
      connectionId: 'connection-1',
      retryable: true,
    }), { status: 202 }));

    await expect(createClient(revokedFetch).revokeConnection('connection-1'))
      .resolves.toEqual({ status: 'revoked', connectionId: 'connection-1' });
    await expect(createClient(pendingFetch).revokeConnection('connection-1'))
      .resolves.toEqual({
        status: 'revocation_pending',
        connectionId: 'connection-1',
        retryable: true,
      });
  });

  it('[REQ-430] preserves sanitized 429 retry metadata', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 'RATE_LIMITED',
      message: 'Try again later.',
      retryable: true,
      retryAfterSeconds: 30,
      correlationId: 'p9-rate-limit',
      diagnostic: 'broker secret',
    }), { status: 429 }));

    await expect(createClient(fetch).listConnections()).rejects.toMatchObject({
      status: 429,
      payload: {
        code: 'RATE_LIMITED',
        message: 'Try again later.',
        retryable: true,
        retryAfterSeconds: 30,
        correlationId: 'p9-rate-limit',
      },
    });
  });

  it('[REQ-327] offers diagnostics a read-only, caller-authenticated evidence client', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 'FORBIDDEN',
      message: 'The requested action is forbidden.',
      retryable: false,
      correlationId: 'correlation-1',
    }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }));
    const reader = createPlatformRunEvidenceReader(createClient(fetch));

    expect(Object.keys(reader).sort()).toEqual(['getRun', 'streamRunEvents']);
    await expect(reader.getRun('private-run')).rejects.toMatchObject({
      name: 'PlatformApiError',
      status: 403,
      message: 'The requested action is forbidden.',
    });
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/ai-crew-suite/runs/private-run',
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
      'http://platform.test/api/ai-crew-suite/runs',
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
      'http://platform.test/api/ai-crew-suite/runs/tenant%2Frun%2017',
    );
  });

  it('[REQ-303] preserves only a canonical validated error payload', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 'FORBIDDEN',
      message: 'The requested action is forbidden.',
      retryable: false,
      correlationId: 'correlation-2',
    }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(createClient(fetch).getRun('private-run')).rejects.toMatchObject({
      name: 'PlatformApiError',
      status: 403,
      payload: {
        code: 'FORBIDDEN',
        message: 'The requested action is forbidden.',
        retryable: false,
        correlationId: 'correlation-2',
      },
    } satisfies Partial<PlatformApiError>);
  });

  it('[REQ-304/305/306] replays from Last-Event-ID and decodes SSE frames split across chunks', async () => {
    const encoder = new TextEncoder();
    const chunks = [
      'id: v1/tenant-a/run-1/20\ndata: {"eventId":"e20",',
      '"seq":20,"type":"step.started"}\n\n',
      'id: v1/tenant-a/run-1/21\ndata: {"eventId":"e21","seq":21,',
      '"type":"run.completed"}\n\n',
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
      { eventId: 'e21', seq: 21, type: 'run.completed' },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      'http://platform.test/api/ai-crew-suite/runs/run%2Fwith%20space/events',
      { headers: { 'Last-Event-ID': '19' } },
    );
  });

  it('[REQ-307] reports non-success responses when opening an event stream', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 'NOT_FOUND',
      message: 'The requested resource was not found.',
      retryable: false,
      correlationId: 'correlation-3',
    }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(async () => {
      for await (const event of createClient(fetch).streamRunEvents('missing-run')) void event;
    }).rejects.toMatchObject({ name: 'PlatformApiError', status: 404 });
  });

  it('[REQ-615] uses a safe fallback for non-JSON proxy failures', async () => {
    const fetch = vi.fn(async () => new Response(
      '<html><body>upstream secret stack</body></html>',
      { status: 502 },
    ));

    await expect(createClient(fetch).getRun('run-1')).rejects.toMatchObject({
      name: 'PlatformApiError',
      status: 502,
      payload: {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'The request could not be completed. Please try again.',
        retryable: true,
        correlationId: 'unavailable',
      },
    });
  });

  it('[REQ-038] reconnects from the last emitted SSE id after a dropped connection', async () => {
    const encoder = new TextEncoder();
    const first = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          'id: v1/tenant-a/run-1/20\ndata: {"eventId":"e20","seq":20,"type":"step.started"}\n\n',
        ));
        controller.close();
      },
    });
    const second = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(
          'id: v1/tenant-a/run-1/21\ndata: {"eventId":"e21","seq":21,"type":"run.completed"}\n\n',
        ));
        controller.close();
      },
    });
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(first, { status: 200 }))
      .mockResolvedValueOnce(new Response(second, { status: 200 }));

    const events = [];
    for await (const event of createClient(fetch).streamRunEvents(
      'run-1',
      'v1/tenant-a/run-1/19',
      { reconnectDelayMs: 1 },
    )) {
      events.push(event);
    }

    expect(events).toHaveLength(2);
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'http://platform.test/api/ai-crew-suite/runs/run-1/events',
      { headers: { 'Last-Event-ID': 'v1/tenant-a/run-1/20' } },
    );
  });

  it('[REQ-038/611] performs snapshot resync after a 410 cursor expiry', async () => {
    const encoder = new TextEncoder();
    const run = {
      applicationOwned: {},
      temporalProjection: { status: 'running', lastEventSeq: 5 },
    };
    const fetch = vi.fn(async (
      input: string | URL | Request,
      _init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.endsWith('/runs/run-1/events') && fetch.mock.calls.length === 1) {
        return new Response(JSON.stringify({
          code: 'CURSOR_EXPIRED',
          message: 'The stream cursor has expired.',
          retryable: false,
          correlationId: 'correlation-4',
        }), { status: 410 });
      }
      if (url.endsWith('/runs/run-1')) return new Response(JSON.stringify(run));
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(
            'id: v1/tenant-a/run-1/6\ndata: {"eventId":"e6","seq":6,"type":"run.completed"}\n\n',
          ));
          controller.close();
        },
      }), { status: 200 });
    });

    const events = [];
    for await (const event of createClient(fetch).streamRunEvents(
      'run-1',
      'v1/tenant-a/run-1/2',
    )) {
      events.push(event);
    }

    expect(events[0]).toMatchObject({
      type: 'run.resync',
      snapshot: { run, status: 'running' },
    });
    expect(events.at(-1)).toMatchObject({ type: 'run.completed', seq: 6 });
    const eventCalls = fetch.mock.calls.filter(call =>
      String(call[0]).endsWith('/runs/run-1/events')
    );
    expect(eventCalls[1]?.[1]).toEqual({ headers: {} });
  });

  it('maps Track 5 routes without client authority or raw media fields', async () => {
    const responses = [
      {
        availableSources: [], selectedSources: [], retrievedSources: [],
        promptIncludedSources: [], citedSources: [],
      },
      { items: [{ id: 'suggestion-1', prompt: 'Summarize' }], status: 'available' },
      { kind: 'run', reference: 'run:run-1', runId: 'run-1', status: 'completed' },
      { adapterAvailable: true, supported: true, state: 'ready' },
      {
        voiceSessionId: 'voice-1',
        runId: 'run-1',
        status: 'active',
        controlRevision: 0,
        metadata: { handshake: 'metadata-only' },
      },
      {
        voiceSessionId: 'voice-1',
        signal: 'steer',
        status: 'recorded',
        controlRevision: 1,
      },
      { items: [] },
      { runId: 'run-1', route: '/runs/run-1' },
      { notificationId: 'notification-1', runId: 'run-1', status: 'dispatched' },
      {
        checkpointId: 'checkpoint-1',
        status: 'compacted',
        coveredThroughEventSeq: 4,
        compactionRevision: 2,
      },
      {
        status: 'ready',
        critical: { database: 'ready', temporal: 'ready', policy: 'ready' },
        optional: { provider: 'degraded_optional', collector: 'degraded_optional' },
        compliancePosture: 'Designed-For Regulated Deployments',
        complianceDisclaimer:
          'Design posture only; this service is not a certification or compliance attestation.',
      },
      {
        status: 'ready',
        critical: { database: 'ready', temporal: 'ready', policy: 'ready' },
        optional: { provider: 'degraded_optional', collector: 'degraded_optional' },
        compliancePosture: 'Designed-For Regulated Deployments',
        complianceDisclaimer:
          'Design posture only; this service is not a certification or compliance attestation.',
      },
    ];
    const fetch = vi.fn(async (
      _input: string | URL | Request,
      _init?: RequestInit,
    ) => new Response(JSON.stringify(responses.shift()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const client = createClient(fetch);

    await client.getRunSources('run/1');
    await client.getFollowUpSuggestions('run/1');
    await client.resolveMention('run:run-1');
    await client.getVoiceStatus();
    await client.createVoiceSession('run-1', { locale: 'ar-EG' });
    await client.controlVoiceSession('voice-1', {
      action: 'steer',
      expectedRevision: 0,
      signalId: 'signal-1',
      text: 'Continue',
    });
    await client.listNotifications();
    await client.openNotification('notification-1');
    await client.dispatchRunNotification('run/1');
    await client.compactSession('session-1', {
      expectedCompactionRevision: 1,
      coveredThroughEventSeq: 4,
    });
    const metadata = await client.getPlatformMetadata();
    const readiness = await client.getReadiness();

    expect(String(fetch.mock.calls[0]?.[0])).toContain('/runs/run%2F1/sources');
    expect(String(fetch.mock.calls[2]?.[0])).toContain(
      '/mentions/resolve?reference=run%3Arun-1',
    );
    expect(fetch.mock.calls[2]?.[1]).toBeUndefined();
    expect(fetch.mock.calls[4]?.[1]?.body).toBe(JSON.stringify({
      runId: 'run-1',
      metadata: { locale: 'ar-EG' },
    }));
    expect(fetch.mock.calls[5]?.[1]?.body).not.toContain('audio');
    expect(fetch.mock.calls[8]?.[1]?.body).toBe('{}');
    expect(fetch.mock.calls[9]?.[1]?.body).toBe(JSON.stringify({
      expectedCompactionRevision: 1,
      coveredThroughEventSeq: 4,
    }));
    expect(metadata.compliancePosture).toBe('Designed-For Regulated Deployments');
    expect(readiness).toEqual(metadata);
  });

  it('preserves mention resolution 404 as PlatformApiError', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      code: 'NOT_FOUND',
      message: 'The requested resource was not found.',
      retryable: false,
      correlationId: 'correlation-mention',
    }), { status: 404 }));

    await expect(createClient(fetch).resolveMention('catalog:missing'))
      .rejects.toMatchObject({ name: 'PlatformApiError', status: 404 });
  });
});
