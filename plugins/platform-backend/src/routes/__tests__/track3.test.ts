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
import {
  computeManifestDigest,
  createTenantRef,
  type DefinitionManifest,
  type RunEventEnvelope,
  type RunRecord,
} from '@ai-crew-suite/workflow-core';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
import type { ResolvedIngress } from '../../auth/ingress.js';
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
    inputJsonSchema: {
      type: 'object' as const,
      properties: { prompt: { type: 'string' as const } },
      required: ['prompt'],
    },
    outputJsonSchema: { type: 'object' as const },
    extensions: [],
    policies: {},
  };
  return {
    manifestVersion: 1,
    definitionId: 'track3',
    revision: 'v1',
    manifestDigest: computeManifestDigest(content),
    handlersDigest: 'handlers-v1',
    ...content,
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    ui: {},
  };
}

function run(): RunRecord {
  return {
    applicationOwned: {
      tenantRef: 'tenant-a',
      runId: 'run-1',
      principalRef: 'user:user:default/alice',
      admissionIdempotencyKey: 'admission-1',
      requestPayloadDigest: 'digest',
      runIdentity: ingress().identity,
      approvalState: {},
      policySnapshot: { mandatoryPolicy: { mode: 'locked' } },
      pinnedManifestRef: `track3:v1:${manifest().manifestDigest}`,
    },
    temporalProjection: {
      status: 'running',
      lastEventSeq: 2,
    },
  };
}

function event(seq: number, type: RunEventEnvelope['type']): RunEventEnvelope {
  return {
    eventVersion: 1,
    tenantRef: 'tenant-a',
    runId: 'run-1',
    logicalRunId: 'run-1',
    seq,
    eventId: `event-${seq}`,
    timestampIso: new Date(seq * 1_000).toISOString(),
    category: type.startsWith('run.') ? 'run' : 'step',
    type,
    payload: { password: 'secret', value: seq },
  };
}

function baseDependencies(
  overrides: Partial<PublicRouteDependencies> = {},
): PublicRouteDependencies {
  const revision = {
    tenantRef: 'tenant-a',
    definitionId: 'track3',
    revision: 'v1',
    manifestDigest: manifest().manifestDigest,
    handlersDigest: 'handlers-v1',
    manifest: manifest() as unknown as Readonly<Record<string, unknown>>,
    registeredAt: new Date(0).toISOString(),
  };
  return {
    runStore: {
      getRun: async () => run(),
      insertAdmission: async () => ({ outcome: 'created', runId: 'run-1' }),
      findAdmission: async () => undefined,
      transitionDispatch: async () => true,
      reconcileProjection: async () => ({ outcome: 'updated' }),
      checkpoint: async () => {
        throw new Error('not used');
      },
      listEvents: async () => [],
      listEventAbandonments: async () => [],
    },
    sessionStore: {} as never,
    revisionStore: {
      upsertRevision: async () => undefined,
      getRevision: async () => undefined,
      listRevisions: async () => [revision],
    },
    temporal: {
      probe: async () => undefined,
      getFleetHealth: async () => [{
        queue: 'interpreter',
        observedAt: new Date(0).toISOString(),
        pollers: 1,
        approximateBacklogCount: 0,
        tasksAddRate: 1,
        tasksDispatchRate: 1,
        rateLimitingActive: false,
        status: 'ready',
      }],
      startRun: async () => undefined,
      signalRun: async () => undefined,
      queryRun: async () => ({ status: 'running' }),
    } as unknown as TemporalRunGateway,
    controlPlaneStore: {
      listWorkflows: async () => [{
        ...revision,
        active: true,
      }],
      getPolicyState: async () => ({
        tenantId: 'tenant-a',
        killSwitchEnabled: false,
        reason: 'ready',
        changedBy: 'user:user:default/alice',
        version: 1,
        updatedAt: new Date(0).toISOString(),
      }),
      getWorkflowPromotion: async () => ({
        tenantId: 'tenant-a',
        definitionId: 'track3',
        revision: 'v1',
        handlersDigest: 'handlers-v1',
        manifestDigest: revision.manifestDigest,
        approvalRef: 'approval-1',
        approvedBy: 'user:user:default/operator',
        version: 1,
        promotedAt: new Date(0).toISOString(),
      }),
      promoteWorkflowRevision: async () => ({
        tenantId: 'tenant-a',
        definitionId: 'track3',
        revision: 'v1',
        handlersDigest: 'handlers-v1',
        manifestDigest: revision.manifestDigest,
        approvalRef: 'approval-1',
        approvedBy: 'user:user:default/alice',
        version: 2,
        promotedAt: new Date(0).toISOString(),
      }),
      setKillSwitch: async (input: {
        tenantId: string;
        enabled: boolean;
        reason: string;
        changedBy: string;
        expectedVersion: number;
      }) => ({
        tenantId: input.tenantId,
        killSwitchEnabled: input.enabled,
        reason: input.reason,
        changedBy: input.changedBy,
        version: input.expectedVersion + 1,
        updatedAt: new Date().toISOString(),
      }),
      recordRecovery: async () => 'created',
      updateRecoveryStatus: async () => true,
      listRunGoalTimeline: async () => [{
        seq: 1,
        type: 'step.completed',
        payload: { contractDigest: 'sha256:digest' },
      }],
      getFleetSnapshot: async () => ({
        observedAt: new Date(0).toISOString(),
        activeRuns: 2,
        terminalRuns: 5,
        waitingRuns: 1,
        reconciliationRequiredRuns: 1,
        schedules: 1,
        pendingRecoveries: 0,
      }),
      acquireRunSubscriber: async () => true,
      renewRunSubscriber: async () => true,
      releaseRunSubscriber: async () => undefined,
    } as never,
    approvalStore: {} as never,
    memory: {} as never,
    authorize: async () => undefined,
    resolveIngress: async () => ingress(),
    probeDatabase: async () => undefined,
    auditAction: async () => undefined,
    capabilityCatalog: {
      get: () => undefined,
    },
    fleetTaskQueues: ['interpreter'],
    ssePollIntervalMs: 5,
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

describe('Track 3 control plane', () => {
  it('[REQ-610/611/612] hands replay atomically to a redacted live tail without duplicates', async () => {
    const first = event(1, 'step.started');
    const terminal = event(2, 'run.completed');
    let afterOneReads = 0;
    const listEvents = vi.fn(async (
      _tenant: string,
      _runId: string,
      afterSeq = 0,
    ) => {
      if (afterSeq === 0) return [first];
      afterOneReads += 1;
      return afterOneReads === 1 ? [terminal] : [];
    });
    const acquire = vi.fn(async () => true);
    const release = vi.fn(async () => undefined);
    await withServer(baseDependencies({
      runStore: {
        ...baseDependencies().runStore,
        listEvents,
        listEventAbandonments: async () => [],
      },
      controlPlaneStore: {
        ...baseDependencies().controlPlaneStore,
        acquireRunSubscriber: acquire,
        releaseRunSubscriber: release,
      } as never,
    }), async origin => {
      const response = await fetch(`${origin}/runs/run-1/events`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body.split('id: v1/tenant-a/run-1/1').length - 1).toBe(1);
      expect(body.split('id: v1/tenant-a/run-1/2').length - 1).toBe(1);
      expect(body).not.toContain('secret');
      expect(body).toContain('[REDACTED]');
      expect(acquire).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    });
  });

  it('[REQ-611] returns 410 for an expired retained cursor', async () => {
    await withServer(baseDependencies({
      runStore: {
        ...baseDependencies().runStore,
        listEvents: async () => [event(3, 'step.completed')],
      },
    }), async origin => {
      const response = await fetch(`${origin}/runs/run-1/events`, {
        headers: {
          'Last-Event-ID': 'v1/tenant-a/run-1/1',
        },
      });
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ code: 'CURSOR_EXPIRED' });
    });
  });

  it('[REQ-618/609] returns secret-free discovery and four-axis preflight', async () => {
    await withServer(baseDependencies(), async origin => {
      const discovery = await fetch(`${origin}/workflows`);
      expect(discovery.status).toBe(200);
      expect(await discovery.json()).toMatchObject({
        items: [{
          definitionId: 'track3',
          revision: 'v1',
          active: true,
          readiness: 'ready',
        }],
      });
      const preflight = await fetch(`${origin}/preflight`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          definitionId: 'track3',
          revision: 'v1',
          input: { prompt: 'inspect' },
        }),
      });
      expect(preflight.status).toBe(200);
      expect(await preflight.json()).toMatchObject({
        status: 'ready',
        policy: { status: 'ready' },
        credential: { status: 'ready' },
        worker: { status: 'ready' },
        schema: { status: 'ready' },
      });
    });
  });

  it('[REQ-603] applies revision promotion optimistic concurrency', async () => {
    const promote = vi.fn(async (input: { expectedVersion: number }) =>
      input.expectedVersion === 1 ? {
        tenantId: 'tenant-a',
        definitionId: 'track3',
        revision: 'v1',
        handlersDigest: 'handlers-v1',
        manifestDigest: manifest().manifestDigest,
        approvalRef: 'approval-1',
        approvedBy: 'user:user:default/alice',
        version: 2,
        promotedAt: new Date(0).toISOString(),
      } : undefined,
    );
    await withServer(baseDependencies({
      controlPlaneStore: {
        ...baseDependencies().controlPlaneStore,
        promoteWorkflowRevision: promote,
      } as never,
    }), async origin => {
      const request = (expectedVersion: number) => fetch(
        `${origin}/workflows/track3/promote`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            revision: 'v1',
            manifestDigest: manifest().manifestDigest,
            expectedVersion,
            approvalRef: 'approval-1',
          }),
        },
      );
      expect((await request(1)).status).toBe(200);
      expect((await request(0)).status).toBe(409);
      expect(promote).toHaveBeenCalledTimes(2);
    });
  });

  it('[REQ-626] persists kill-switch versions and returns the current projection', async () => {
    const setKillSwitch = vi.fn(async (input: {
      enabled: boolean;
      expectedVersion: number;
    }) => ({
      tenantId: 'tenant-a',
      killSwitchEnabled: input.enabled,
      reason: 'incident',
      changedBy: 'user:user:default/alice',
      version: input.expectedVersion + 1,
      updatedAt: new Date(0).toISOString(),
    }));
    const store = baseDependencies().controlPlaneStore;
    await withServer(baseDependencies({
      controlPlaneStore: {
        ...store,
        setKillSwitch,
      } as never,
    }), async origin => {
      const response = await fetch(`${origin}/policy/kill-switch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          expectedVersion: 1,
          reason: 'incident',
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        killSwitchEnabled: true,
        version: 2,
      });
      expect(setKillSwitch).toHaveBeenCalledWith(expect.objectContaining({
        enabled: true,
        expectedVersion: 1,
      }));
      expect((await fetch(`${origin}/policy/kill-switch`)).status).toBe(200);
    });
  });

  it('[REQ-627] combines live PostgreSQL and Temporal fleet metrics', async () => {
    const fleetHealth = vi.fn(baseDependencies().temporal.getFleetHealth!);
    const snapshot = vi.fn(baseDependencies().controlPlaneStore.getFleetSnapshot!);
    await withServer(baseDependencies({
      temporal: {
        ...baseDependencies().temporal,
        getFleetHealth: fleetHealth,
      } as unknown as TemporalRunGateway,
      controlPlaneStore: {
        ...baseDependencies().controlPlaneStore,
        getFleetSnapshot: snapshot,
      } as never,
    }), async origin => {
      const response = await fetch(`${origin}/fleet/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: 'ready',
        database: { activeRuns: 2 },
        queues: [{ queue: 'interpreter', pollers: 1 }],
        policy: { killSwitchEnabled: false },
      });
      expect(snapshot).toHaveBeenCalledOnce();
      expect(fleetHealth).toHaveBeenCalledWith(['interpreter']);
    });
  });
});
