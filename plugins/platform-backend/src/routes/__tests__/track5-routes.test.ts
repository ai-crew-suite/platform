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
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import { GroundingService } from '@ai-crew-suite/memory-manager';
import { createTenantRef, encodeSessionKey } from '@ai-crew-suite/workflow-core';
import type { RunRecord, SessionCompactionCheckpoint } from '@ai-crew-suite/workflow-core';
import type { ControlPlaneVoiceSessionRecord } from '@ai-crew-suite/storage-postgres';
import { createPublicRouter } from '../public-routes.js';

interface Track5Harness {
  readonly origin: string;
  readonly setSessionActive: (active: boolean) => void;
  readonly setCompactionResult: (result: 'compacted' | 'conflict') => void;
  readonly checkpoints: SessionCompactionCheckpoint[];
  readonly voiceSignals: Array<Record<string, unknown>>;
}

async function withTrack5Server(
  callback: (harness: Track5Harness) => Promise<void>,
): Promise<void> {
  const tenantRef = createTenantRef('tenant-a');
  let sessionActive = false;
  let compactionResult: 'compacted' | 'conflict' = 'compacted';
  const checkpoints: SessionCompactionCheckpoint[] = [];
  const voiceSignals: Array<Record<string, unknown>> = [];
  const voiceSessions: ControlPlaneVoiceSessionRecord[] = [];
  const run = {
    applicationOwned: {
      tenantRef,
      runId: 'run-a',
      logicalRunId: 'run-a',
      principalRef: 'user:user:default/alice',
      admissionIdempotencyKey: 'admit-a',
      requestPayloadDigest: 'digest',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: { kind: 'user', entityRef: 'user:default/alice' },
        connectionBindings: [],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'definition:v1:digest',
    },
    temporalProjection: {
      status: 'running',
      lastEventSeq: 2,
    },
  } as RunRecord;
  const sourceRecords = [{
    tenantId: 'tenant-a',
    runId: 'run-a',
    sourceId: 'catalog:component-a',
    sourceRevision: '7',
    sourceKind: 'catalog',
    stage: 'included',
    excluded: false,
    revoked: false,
    authorizationFilterMarker: 'user:user:default/alice',
    metadata: {},
    stageRevision: 3,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  }] as const;
  const grounding = new GroundingService(async (_tenant, _run, source) => ({
    available: source.required,
    text: source.required ? 'authorized context' : undefined,
  }));
  const sessionStore = {
    get: async (key: { readonly sessionId: string }) => ({
      tenantRef,
      key,
      status: sessionActive ? 'active' as const : 'idle' as const,
      activeRunId: sessionActive ? 'run-a' : undefined,
      compactionRevision: 1,
    }),
    appendIdleCompactionCheckpoint: async (
      key: Parameters<typeof encodeSessionKey>[0],
      checkpoint: SessionCompactionCheckpoint,
    ) => {
      expect(checkpoint.sessionKey).toBe(encodeSessionKey(key));
      checkpoints.push(checkpoint);
      return compactionResult;
    },
    listTranscript: async () => [{
      tenantRef,
      sessionKey: 'session-key',
      entryId: 'entry-1',
      branch: 'main',
      node: 'node-1',
      sequence: 1,
      schemaVersion: 1,
      entryType: 'message',
      payload: { text: 'original transcript' },
      createdAt: new Date(0).toISOString(),
    }],
  };
  const controlPlaneStore = {
    createVoiceSession: async (input: {
      readonly tenantId: string;
      readonly voiceSessionId: string;
      readonly runId: string;
      readonly principalId: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    }) => {
      const session: ControlPlaneVoiceSessionRecord = {
        ...input,
        status: 'active',
        controlRevision: 0,
        metadata: input.metadata ?? {},
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      };
      voiceSessions.push(session);
      return session;
    },
    getVoiceSession: async (
      tenantId: string,
      voiceSessionId: string,
    ) => voiceSessions.find(session =>
      session.tenantId === tenantId &&
      session.voiceSessionId === voiceSessionId
    ),
    recordVoiceControlSignal: async (input: Record<string, unknown>) => {
      voiceSignals.push(input);
      return 'recorded' as const;
    },
    listVoiceControlSignals: async () => voiceSignals.map(signal => ({
      tenantId: 'tenant-a',
      signalId: String(signal['signalId']),
      voiceSessionId: String(signal['voiceSessionId']),
      signal: signal['signal'] as 'steer' | 'abort',
      expectedControlRevision: Number(signal['expectedControlRevision']),
      issuedBy: String(signal['issuedBy']),
      deliveryStatus: 'pending' as const,
      createdAt: new Date(0).toISOString(),
    })),
    markVoiceControlSignalStatus: async () => true,
    createNotificationDispatch: async () => 'created' as const,
    listNotificationDispatches: async () => [{
      tenantId: 'tenant-a',
      notificationId: 'notification-a',
      runId: 'run-a',
      recipientPrincipalId: 'user:user:default/alice',
      channel: 'in_app',
      deliveryStatus: 'pending',
      deepLink: {
        route: '/runs/run-a',
        label: 'Open run',
        runId: 'run-a',
      },
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    }],
    markNotificationStatus: async () => true,
  };
  const app = express();
  app.use(createPublicRouter({
    runStore: {
      getRun: async (_tenantId: string, runId: string) =>
        runId === 'run-a' ? run : undefined,
    } as never,
    sessionStore: sessionStore as never,
    revisionStore: {} as never,
    temporal: {
      probe: async () => undefined,
    } as never,
    controlPlaneStore: controlPlaneStore as never,
    approvalStore: {} as never,
    memory: {} as never,
    sourceProvenance: {
      list: async () => sourceRecords,
      recordAvailable: async input => ({
        ...input,
        stage: 'available',
        excluded: false,
        revoked: false,
        stageRevision: 0,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        metadata: {},
      }),
      transition: async () => 'advanced',
      exclude: async () => true,
    },
    grounding,
    mentionResolver: {
      resolve: async ({ reference }) => reference === 'component:default/a'
        ? { id: 'component:default/a', title: 'Component A' }
        : undefined,
    },
    suggestionProvider: {
      budgetAvailable: async () => true,
      suggest: async () => [{
        id: 'suggestion-a',
        kind: 'follow-up',
        prompt: 'Summarize the result',
        authorityToken: 'must-not-leak',
      } as never],
    },
    voiceControl: {
      bridgeVoiceControl: vi.fn(async () => undefined),
    },
    sessionSummarizer: {
      summarize: async ({ transcript }) => ({
        summary: `Covered ${transcript.length} transcript entries`,
      }),
    },
    authorize: async () => undefined,
    probeDatabase: async () => undefined,
    resolveIngress: async request => {
      const principal = request.header('authorization') === 'Bearer bob'
        ? { kind: 'user' as const, entityRef: 'user:default/bob' }
        : { kind: 'user' as const, entityRef: 'user:default/alice' };
      return {
        tenantRef,
        principalRef: principal,
        caller: { userEntityRef: principal.entityRef },
        identity: {
          identityVersion: 1,
          tenantRef,
          initiator: principal,
          connectionBindings: [],
        },
      };
    },
  }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  try {
    await callback({
      origin: `http://127.0.0.1:${address.port}`,
      setSessionActive: active => {
        sessionActive = active;
      },
      setCompactionResult: result => {
        compactionResult = result;
      },
      checkpoints,
      voiceSignals,
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error =>
      error ? reject(error) : resolve(),
    ));
  }
}

function jsonRequest(
  origin: string,
  path: string,
  method: string,
  body: unknown,
  token = 'Bearer alice',
): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      authorization: token,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

describe('Track 5 public routes', () => {
  it('returns durable source stages and server-authorized grounding only', async () => {
    await withTrack5Server(async ({ origin }) => {
      const sources = await fetch(`${origin}/runs/run-a/sources`, {
        headers: { authorization: 'Bearer alice' },
      });
      expect(sources.status).toBe(200);
      expect(await sources.json()).toMatchObject({
        availableSources: [{ sourceId: 'catalog:component-a' }],
        selectedSources: [{ sourceId: 'catalog:component-a' }],
        retrievedSources: [{ sourceId: 'catalog:component-a' }],
        promptIncludedSources: [{ sourceId: 'catalog:component-a' }],
        citedSources: [],
      });

      const grounded = await jsonRequest(
        origin,
        '/runs/run-a/context/ground',
        'POST',
        {
          turnId: 'turn-a',
          totalBudgetChars: 128,
          sources: [{
            sourceId: 'catalog:component-a',
            sourceRevision: '7',
            kind: 'catalog',
            required: true,
            maxChars: 64,
          }],
        },
      );
      expect(grounded.status).toBe(200);
      expect(await grounded.json()).toMatchObject({
        records: [{ sourceId: 'catalog:component-a' }],
        degradation: 'none',
      });
    });
  });

  it('anti-probes restricted mentions and redacts suggestion projections', async () => {
    await withTrack5Server(async ({ origin }) => {
      const hidden = await jsonRequest(
        origin,
        '/mentions/resolve',
        'POST',
        { reference: 'run:missing' },
      );
      expect(hidden.status).toBe(404);
      const suggestions = await fetch(
        `${origin}/runs/run-a/follow-up-suggestions`,
        { headers: { authorization: 'Bearer alice' } },
      );
      expect(await suggestions.json()).toEqual({
        status: 'available',
        items: [{
          id: 'suggestion-a',
          kind: 'follow-up',
          prompt: 'Summarize the result',
        }],
      });
    });
  });

  it('rejects raw audio and hides cross-principal voice sessions', async () => {
    await withTrack5Server(async ({ origin }) => {
      const rawAudio = await jsonRequest(origin, '/voice/sessions', 'POST', {
        runId: 'run-a',
        metadata: { audioBase64: 'not-allowed' },
      });
      expect(rawAudio.status).toBe(400);

      const handshake = await jsonRequest(origin, '/voice/sessions', 'POST', {
        runId: 'run-a',
        metadata: { locale: 'en-US' },
      });
      expect(handshake.status).toBe(201);
      const session = await handshake.json() as { readonly voiceSessionId: string };
      const hidden = await jsonRequest(
        origin,
        `/voice/sessions/${session.voiceSessionId}/control`,
        'POST',
        { action: 'abort', expectedRevision: 0 },
        'Bearer bob',
      );
      expect(hidden.status).toBe(404);
      const rawControl = await jsonRequest(
        origin,
        `/voice/sessions/${session.voiceSessionId}/control`,
        'POST',
        { action: 'steer', expectedRevision: 0, text: 'hello', audio: 'bytes' },
      );
      expect(rawControl.status).toBe(400);
    });
  });

  it('creates an idle server-owned compaction checkpoint', async () => {
    await withTrack5Server(async ({ origin, checkpoints }) => {
      const response = await jsonRequest(
        origin,
        '/sessions/session-a/compact',
        'POST',
        {
          expectedCompactionRevision: 1,
          coveredThroughEventSeq: 1,
          checkpointId: 'checkpoint-a',
        },
      );
      expect(response.status).toBe(201);
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0]).toMatchObject({
        checkpointId: 'checkpoint-a',
        summary: { summary: 'Covered 1 transcript entries' },
        sourceEntryRefs: ['entry-1'],
      });
      expect(checkpoints[0]).not.toHaveProperty('originalTranscript');
    });
  });

  it('returns conflicts for active sessions and compaction CAS failures', async () => {
    await withTrack5Server(async ({
      origin,
      setSessionActive,
      setCompactionResult,
    }) => {
      setSessionActive(true);
      const active = await jsonRequest(
        origin,
        '/sessions/session-a/compact',
        'POST',
        { expectedCompactionRevision: 1, coveredThroughEventSeq: 1 },
      );
      expect(active.status).toBe(409);

      setSessionActive(false);
      setCompactionResult('conflict');
      const stale = await jsonRequest(
        origin,
        '/sessions/session-a/compact',
        'POST',
        { expectedCompactionRevision: 1, coveredThroughEventSeq: 1 },
      );
      expect(stale.status).toBe(409);
    });
  });

  it('returns only relative deep-link notification state on open', async () => {
    await withTrack5Server(async ({ origin }) => {
      const dispatched = await jsonRequest(
        origin,
        '/runs/run-a/notifications',
        'POST',
        { recipientPrincipalId: 'user:user:default/alice' },
      );
      expect(dispatched.status).toBe(201);
      const opened = await fetch(`${origin}/notifications/notification-a/open`, {
        headers: { authorization: 'Bearer alice' },
      });
      expect(await opened.json()).toEqual({
        runId: 'run-a',
        route: '/runs/run-a',
      });
    });
  });
});
