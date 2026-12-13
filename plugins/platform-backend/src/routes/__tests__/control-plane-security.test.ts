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
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
  PlatformError,
  computeManifestDigest,
  createTenantRef,
  type DefinitionManifest,
  type RunRecord,
} from '@ai-crew-suite/workflow-core';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
import type { ResolvedIngress } from '../../auth/ingress.js';
import { verifyHmacWebhook } from '../../auth/webhook.js';
import { platformErrorEnvelope } from '../../errors.js';
import {
  createPublicRouter,
  type PublicRouteDependencies,
} from '../public-routes.js';

function ingress(): ResolvedIngress {
  const tenantRef = createTenantRef('tenant-a');
  const principalRef = {
    kind: 'user' as const,
    entityRef: 'user:default/alice',
  };
  return {
    tenantRef,
    principalRef,
    caller: { userEntityRef: principalRef.entityRef },
    identity: {
      identityVersion: 1,
      tenantRef,
      initiator: principalRef,
      connectionBindings: [],
    },
  };
}

function manifest(): DefinitionManifest {
  const content = {
    graphIR: {
      irVersion: 1 as const,
      entryNodeId: 'start',
      nodes: [{ id: 'start', type: 'step' as const, handlerRef: 'step:start' }],
      edges: [],
    },
    inputJsonSchema: { type: 'object' },
    outputJsonSchema: { type: 'object' },
    extensions: [],
    policies: {},
  };
  return {
    manifestVersion: 1,
    definitionId: 'security-test',
    revision: 'v1',
    manifestDigest: computeManifestDigest(content),
    handlersDigest: 'handlers-v1',
    ...content,
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    ui: {},
  };
}

function runRecord(): RunRecord {
  return {
    applicationOwned: {
      tenantRef: 'tenant-a',
      runId: 'run-1',
      principalRef: 'user:user:default/alice',
      admissionIdempotencyKey: 'admission-1',
      requestPayloadDigest: 'digest',
      runIdentity: ingress().identity,
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'security-test:v1:digest',
    },
    temporalProjection: {
      status: 'running',
      lastEventSeq: 0,
    },
  };
}

function dependencies(
  overrides: Partial<PublicRouteDependencies> = {},
): PublicRouteDependencies {
  const defaultTemporal = {
    probe: async () => undefined,
    startRun: async () => undefined,
    signalRun: async () => undefined,
    cancelRun: async () => undefined,
    queryRun: async () => undefined,
    createSchedule: async () => ({ scheduleId: 'schedule-1' }),
    controlSchedule: async () => undefined,
  } as unknown as TemporalRunGateway;
  return {
    runStore: {
      getRun: async () => runRecord(),
      insertAdmission: async admission => ({
        outcome: 'created',
        runId: admission.runId,
      }),
      findAdmission: async () => undefined,
      transitionDispatch: async () => true,
      reconcileProjection: async () => ({ outcome: 'updated' }),
      checkpoint: async () => {
        throw new Error('not used');
      },
      listEvents: async () => [],
    },
    sessionStore: {
      get: async () => undefined,
      getOrCreate: async () => {
        throw new Error('not used');
      },
      claimRun: async () => ({ outcome: 'claimed' }),
      appendCompactionCheckpoint: async () => true,
      appendTranscriptEntry: async () => {
        throw new Error('not used');
      },
      listTranscript: async () => [],
      searchHistory: async () => [],
      releaseRun: async () => true,
    },
    revisionStore: {
      getRevision: async () => undefined,
      listRevisions: async () => [{
        tenantRef: 'tenant-a',
        definitionId: 'security-test',
        revision: 'v1',
        manifestDigest: manifest().manifestDigest,
        handlersDigest: manifest().handlersDigest,
        manifest: manifest() as unknown as Readonly<Record<string, unknown>>,
        registeredAt: new Date(0).toISOString(),
      }],
      upsertRevision: async () => undefined,
    },
    temporal: defaultTemporal,
    controlPlaneStore: {
      enqueueFollowUp: async () => 'queued',
      admitWebhook: async () => 'admitted',
      listSchedules: async () => [],
      getSchedule: async () => undefined,
      createSchedule: async () => 'created',
      updateScheduleStatus: async () => 'updated',
      putFeedback: async (input: { readonly scoreId: string }) => ({
        scoreId: input.scoreId,
        updated: false,
      }),
      getClarification: async () => undefined,
      settleClarification: async () => 'conflict',
    } as never,
    approvalStore: {
      create: async () => 'existing',
      get: async () => undefined,
      settle: async () => 'conflict',
    } as never,
    memory: {
      search: async () => [],
      stage: async () => {
        throw new Error('not used');
      },
      update: async () => 'ok',
      erase: async () => 'pending',
    } as never,
    resolveIngress: async () => ingress(),
    authorize: async () => undefined,
    probeDatabase: async () => undefined,
    ...overrides,
  };
}

async function withServer(
  deps: PublicRouteDependencies,
  callback: (origin: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(createPublicRouter(deps));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  try {
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()),
    );
  }
}

describe('canonical control-plane failures', () => {
  it('sanitizes stacks, file paths, SQL, and credentials', () => {
    const source = new Error(
      'password=secret at /home/private/app.ts:42:8\nSELECT * FROM users WHERE token=secret',
    );
    const projected = platformErrorEnvelope(
      new PlatformError('INTERNAL_ERROR', { cause: source }),
      'correlation-1',
    );
    const serialized = JSON.stringify(projected.envelope);
    expect(projected.httpStatus).toBe(500);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('/home/private');
    expect(serialized).not.toContain('SELECT');
    expect(serialized).not.toContain('stack');
    expect(projected.envelope).toMatchObject({
      code: 'INTERNAL_ERROR',
      retryable: false,
      correlationId: 'correlation-1',
    });
  });

  it('returns 403 when a per-action permission is denied', async () => {
    await withServer(dependencies({
      authorize: async () => {
        throw new PlatformError('FORBIDDEN');
      },
    }), async origin => {
      const response = await fetch(`${origin}/runs/run-1`);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
    });
  });

  it('blocks self-approval without a CAS settlement or Temporal signal', async () => {
    const settle = vi.fn(async () => 'settled' as const);
    const signalRun = vi.fn(async () => undefined);
    const request = {
      approvalId: 'approval-1',
      tenantId: 'tenant-a',
      runId: 'run-1',
      checkpointId: 'checkpoint-1',
      attempt: 1,
      requesterPrincipalId: 'user:user:default/alice',
      capabilityId: 'github.write',
      capabilityVersion: 'v1',
      payloadDigest: 'sha256:digest',
      connectorRevisionDigest: 'sha256:connector',
      dryRunUnavailable: false,
      approvals: [{
        approverGroupRef: 'group:default/reviewers',
        minApprovals: 1 as const,
        separationOfDuties: true,
      }],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      status: 'pending' as const,
      version: 0,
    };
    await withServer(dependencies({
      approvalStore: {
        create: async () => 'existing',
        get: async () => request,
        settle,
      } as never,
      temporal: {
        probe: async () => undefined,
        signalRun,
      } as unknown as TemporalRunGateway,
    }), async origin => {
      const response = await fetch(`${origin}/runs/run-1/approvals/approval-1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          approvalDigest: request.payloadDigest,
        }),
      });
      expect(response.status).toBe(403);
      expect(settle).not.toHaveBeenCalled();
      expect(signalRun).not.toHaveBeenCalled();
    });
  });
});

describe('required dependency and session readiness', () => {
  it('fails readyz when PostgreSQL or Temporal is unavailable', async () => {
    await withServer(dependencies({
      probeDatabase: async () => {
        throw new Error('postgres://user:secret@database/internal');
      },
    }), async origin => {
      const response = await fetch(`${origin}/readyz`);
      const body = await response.text();
      expect(response.status).toBe(503);
      expect(body).toContain('UPSTREAM_UNAVAILABLE');
      expect(body).not.toContain('secret');
    });

    await withServer(dependencies({
      temporal: {
        probe: async () => {
          throw new Error('10.0.0.8:7233 unavailable');
        },
      } as unknown as TemporalRunGateway,
    }), async origin => {
      expect((await fetch(`${origin}/readyz`)).status).toBe(503);
    });
  });

  it('returns SESSION_BUSY with only the verified active run id', async () => {
    await withServer(dependencies({
      sessionStore: {
        ...dependencies().sessionStore,
        claimRun: async () => ({
          outcome: 'SESSION_BUSY',
          code: 'SESSION_BUSY',
          httpStatus: 409,
          activeRunId: 'run-active',
        }),
      },
    }), async origin => {
      const response = await fetch(`${origin}/runs`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'busy-admission',
        },
        body: JSON.stringify({
          definitionId: 'security-test',
          revision: 'v1',
          input: {},
          session: {
            entityRef: 'component:default/service',
            channel: 'backstage',
            threadId: 'thread-1',
            sessionId: 'session-1',
          },
        }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: 'SESSION_BUSY',
        activeRunId: 'run-active',
      });
    });
  });
});

describe('signed webhook admission', () => {
  const secret = 'a'.repeat(32);
  const binding = {
    principalId: 'service:external-webhook',
    secret,
  };

  it('rejects an invalid signature before PostgreSQL admission', async () => {
    const admit = vi.fn(async () => 'admitted' as const);
    await withServer(dependencies({
      controlPlaneStore: {
        ...dependencies().controlPlaneStore,
        admitWebhook: admit,
      } as never,
      verifyWebhook: async request => verifyHmacWebhook(request, binding),
    }), async origin => {
      const timestamp = new Date().toISOString();
      const response = await fetch(`${origin}/webhooks/github`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ai-crew-timestamp': timestamp,
          'x-ai-crew-delivery-id': 'delivery-1',
          'x-ai-crew-signature': 'sha256=00',
        },
        body: JSON.stringify({ event: 'push' }),
      });
      expect(response.status).toBe(401);
      expect(admit).not.toHaveBeenCalled();
    });
  });

  it('rejects a replay after valid HMAC verification', async () => {
    const admit = vi.fn(async () => 'replay' as const);
    const raw = JSON.stringify({ event: 'push' });
    const timestamp = new Date().toISOString();
    const deliveryId = 'delivery-2';
    const signature = createHmac('sha256', secret)
      .update(timestamp)
      .update('\n')
      .update(deliveryId)
      .update('\n')
      .update(raw)
      .digest('hex');
    await withServer(dependencies({
      controlPlaneStore: {
        ...dependencies().controlPlaneStore,
        admitWebhook: admit,
      } as never,
      verifyWebhook: async request => verifyHmacWebhook(request, binding),
    }), async origin => {
      const response = await fetch(`${origin}/webhooks/github`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ai-crew-timestamp': timestamp,
          'x-ai-crew-delivery-id': deliveryId,
          'x-ai-crew-signature': `sha256=${signature}`,
        },
        body: raw,
      });
      expect(response.status).toBe(409);
      expect(admit).toHaveBeenCalledOnce();
    });
  });
});
