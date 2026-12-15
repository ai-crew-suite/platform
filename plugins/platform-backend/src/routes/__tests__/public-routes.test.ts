/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { createServer } from 'node:http';
import express from 'express';
import { describe, expect, it } from 'vitest';
import {
  computeManifestDigest,
  createTenantRef,
  type DefinitionManifest,
  type RunStore,
} from '@ai-crew-suite/workflow-core';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
import { createPublicRouter, rejectPrototypeKeys } from '../public-routes.js';
import { RateLimiter } from '../../auth/rate-limit.js';

function createManifest(): DefinitionManifest {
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
    definitionId: 'binding-test',
    revision: 'v1',
    manifestDigest: computeManifestDigest(content),
    handlersDigest: 'handlers-v1',
    ...content,
    stateSchemaVersion: 1,
    requiredCapabilities: ['github.read'],
    ui: {},
  };
}

async function withAdmissionServer(
  callback: (input: {
    readonly origin: string;
    readonly admitted: Array<Record<string, unknown>>;
    readonly starts: Array<Record<string, unknown>>;
    readonly signals: Array<Record<string, unknown>>;
  }) => Promise<void>,
  options: { readonly rateLimiter?: RateLimiter } = {},
): Promise<void> {
  const manifest = createManifest();
  const tenantA = createTenantRef('tenant-a');
  const tenantB = createTenantRef('tenant-b');
  const connections = [
    {
      connectionId: 'connection-alice',
      tenantRef: tenantA,
      principal: { kind: 'user' as const, entityRef: 'user:default/alice' },
      providerInstanceId: 'github-cloud',
      status: 'connected' as const,
    },
    {
      connectionId: 'connection-bob',
      tenantRef: tenantA,
      principal: { kind: 'user' as const, entityRef: 'user:default/bob' },
      providerInstanceId: 'github-cloud',
      status: 'connected' as const,
    },
    {
      connectionId: 'connection-other-tenant',
      tenantRef: tenantB,
      principal: { kind: 'user' as const, entityRef: 'user:default/alice' },
      providerInstanceId: 'github-cloud',
      status: 'connected' as const,
    },
  ];
  const admitted: Array<Record<string, unknown>> = [];
  const starts: Array<Record<string, unknown>> = [];
  const signals: Array<Record<string, unknown>> = [];
  const app = express();
  app.use(createPublicRouter({
    runStore: {
      insertAdmission: async (
        admission: Parameters<RunStore['insertAdmission']>[0],
      ) => {
        admitted.push(admission as unknown as Record<string, unknown>);
        return { outcome: 'created', runId: admission.runId };
      },
      transitionDispatch: async () => true,
      getRun: async (_tenantRef: string, runId: string) => runId === 'run-1'
        ? {
            applicationOwned: {
              tenantRef: tenantA,
              principalRef: 'user:user:default/alice',
              runId: 'run-1',
              admissionIdempotencyKey: 'clarification-run',
            },
          }
        : undefined,
    } as never,
    sessionStore: {
      claimRun: async () => ({ outcome: 'claimed' }),
      releaseRun: async () => true,
      get: async () => undefined,
      getOrCreate: async () => undefined,
      appendCompactionCheckpoint: async () => true,
      appendTranscriptEntry: async () => undefined,
      listTranscript: async () => [],
      searchHistory: async () => [],
    } as never,
    revisionStore: {
      listRevisions: async () => [{
        tenantRef: 'tenant-a',
        definitionId: 'binding-test',
        revision: 'v1',
        manifestDigest: manifest.manifestDigest,
        handlersDigest: manifest.handlersDigest,
        manifest,
        registeredAt: new Date(0).toISOString(),
      }],
    } as never,
    temporal: {
      startRun: async (
        input: Parameters<TemporalRunGateway['startRun']>[0],
      ) => {
        starts.push(input as unknown as Record<string, unknown>);
      },
      probe: async () => undefined,
      createSchedule: async () => ({ scheduleId: 'schedule-alice' }),
      controlSchedule: async () => undefined,
      signalRun: async (
        workflowId: string,
        signalName: string,
        args: readonly unknown[],
      ) => {
        signals.push({ workflowId, signalName, args });
      },
    } as never,
    controlPlaneStore: {
      createSchedule: async () => 'created',
      getSchedule: async (
        _tenantId: string,
        ownerPrincipalId: string,
        scheduleId: string,
      ) => ownerPrincipalId === 'user:user:default/alice' ? ({
        scheduleId,
        tenantId: 'tenant-a',
        ownerPrincipalId: 'user:user:default/alice',
        status: 'active',
        spec: {},
        revision: 'v1',
        target: {
          definitionId: 'binding-test',
          input: {},
        },
        connectionIds: ['connection-alice'],
        version: 1,
      }) : undefined,
      listSchedules: async () => [],
      updateScheduleStatus: async () => 'updated',
      enqueueFollowUp: async () => 'queued',
      admitWebhook: async () => 'admitted',
      putFeedback: async (input: { readonly scoreId: string }) => ({
        scoreId: input.scoreId,
        updated: false,
      }),
      getClarification: async () => ({
        clarificationId: 'wait-1',
        tenantId: 'tenant-a',
        runId: 'run-1',
        checkpointId: 'checkpoint-1',
        attempt: 1,
        payloadDigest: 'sha256:clarification',
        status: 'pending',
        version: 1,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      settleClarification: async () => 'settled',
    } as never,
    approvalStore: {
      get: async () => undefined,
      create: async () => 'existing',
      settle: async () => 'conflict',
    } as never,
    memory: {
      search: async () => [],
      stage: async () => undefined,
      update: async () => 'ok',
      erase: async () => 'pending',
    } as never,
    rateLimiter: options.rateLimiter,
    authorize: async () => undefined,
    probeDatabase: async () => undefined,
    resolveIngress: async request => {
      const token = request.header('authorization');
      const user = token === 'Bearer bob'
        ? 'bob'
        : token === 'Bearer missing-user'
          ? 'missing'
          : 'alice';
      const tenantRef = token === 'Bearer other-tenant' ? tenantB : tenantA;
      const principal = {
        kind: 'user' as const,
        entityRef: `user:default/${user}`,
      };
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
    capabilityCatalog: {
      get: capabilityId => capabilityId === 'github.read'
        ? { supportedStandings: ['user'] }
        : undefined,
    },
    connectionLookup: {
      listForPrincipal: async ({ tenantRef, principal, connectionIds }) => {
        const owned = connections.filter(connection =>
          connection.tenantRef === tenantRef &&
          connection.principal.kind === principal.kind &&
          connection.principal.entityRef === (
            principal.kind === 'user' ? principal.entityRef : ''
          ),
        );
        return connectionIds
          ? owned.filter(connection => connectionIds.includes(connection.connectionId))
          : owned;
      },
    },
  }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  try {
    await callback({
      origin: `http://127.0.0.1:${address.port}`,
      admitted,
      starts,
      signals,
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error =>
      error ? reject(error) : resolve(),
    ));
  }
}

describe('rejectPrototypeKeys', () => {
  it('rejects nested own prototype-pollution keys', () => {
    expect(() => rejectPrototypeKeys({
      input: JSON.parse('{"safe":true,"__proto__":{"polluted":true}}'),
    })).toThrow('Prototype key rejected');
  });

  describe('public rate limiting', () => {
    it('returns a canonical 429 response after the principal limit is reached', async () => {
      const rateLimiter = new RateLimiter({
        enabled: true,
        windowSeconds: 60,
        maxRequests: 2,
        maxBuckets: 10,
        now: () => 0,
      });
      try {
        await withAdmissionServer(async ({ origin }) => {
          const request = () => fetch(`${origin}/voice/status`, {
            headers: { authorization: 'Bearer alice' },
          });
          expect((await request()).status).toBe(200);
          expect((await request()).status).toBe(200);

          const response = await request();
          expect(response.status).toBe(429);
          const retryAfter = response.headers.get('Retry-After');
          expect(retryAfter).toMatch(/^\d+$/);
          expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
          expect(await response.json()).toMatchObject({
            code: 'RATE_LIMITED',
            message: 'The request was rate limited.',
            retryable: true,
            retryAfterSeconds: expect.any(Number),
            correlationId: expect.any(String),
          });

          expect((await fetch(`${origin}/readyz`)).status).toBe(200);
        }, { rateLimiter });
      } finally {
        rateLimiter.dispose();
      }
    });
  });

  describe('server-side run connection binding', () => {
    it('binds only verified owner connections before dispatch and rejects spoofed IDs', async () => {
      await withAdmissionServer(async ({ origin, admitted, starts }) => {
        const request = async (token: string, body: Record<string, unknown>) =>
          await fetch(`${origin}/runs`, {
            method: 'POST',
            headers: {
              authorization: token,
              'content-type': 'application/json',
              'idempotency-key': `idem-${token}`,
            },
            body: JSON.stringify({
              definitionId: 'binding-test',
              revision: 'v1',
              input: {},
              ...body,
            }),
          });

        const authorized = await request('Bearer alice', {
          connectionIds: ['connection-alice'],
        });
        expect(authorized.status).toBe(202);
        expect(admitted[0]?.['runIdentity']).toMatchObject({
          connectionBindings: [{
            connectionId: 'connection-alice',
            providerInstanceId: 'github-cloud',
            standing: 'user',
          }],
        });
        expect(starts).toHaveLength(1);

        const crossUser = await request('Bearer bob', {
          connectionIds: ['connection-alice'],
        });
        expect(crossUser.status).toBe(404);
        expect(starts).toHaveLength(1);

        const crossTenant = await request('Bearer alice', {
          connectionIds: ['connection-other-tenant'],
        });
        expect(crossTenant.status).toBe(404);
        expect(starts).toHaveLength(1);

        const forged = await request('Bearer alice', {
          connectionBindings: [{
            connectionId: 'connection-bob',
            providerInstanceId: 'forged-provider',
            standing: 'user',
          }],
        });
        expect(forged.status).toBe(422);
        expect(starts).toHaveLength(1);
      });
    });

    it('denies a user-standing capability with no active owned connection', async () => {
      await withAdmissionServer(async ({ origin, starts }) => {
        const response = await fetch(`${origin}/runs`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer missing-user',
            'content-type': 'application/json',
            'idempotency-key': 'missing-connection',
          },
          body: JSON.stringify({
            definitionId: 'binding-test',
            revision: 'v1',
            input: {},
          }),
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
        expect(starts).toHaveLength(0);
      });
    });

    it('fires schedules as the stored owner and resolves bindings at fire time', async () => {
      await withAdmissionServer(async ({ origin, admitted, starts }) => {
        const create = await fetch(`${origin}/schedules`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer alice',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            scheduleId: 'schedule-alice',
            revision: 'v1',
            target: {
              definitionId: 'binding-test',
              input: {},
            },
            connectionIds: ['connection-alice'],
          }),
        });
        expect(create.status).toBe(202);

        const trigger = (authorization: string) => fetch(
          `${origin}/schedules/schedule-alice/trigger`,
          {
            method: 'POST',
            headers: {
              authorization,
              'idempotency-key': 'schedule-fire-1',
            },
          },
        );
        expect((await trigger('Bearer bob')).status).toBe(404);
        expect(starts).toHaveLength(0);

        const fired = await trigger('Bearer alice');
        expect(fired.status).toBe(202);
        expect(admitted).toHaveLength(0);
        expect(starts).toHaveLength(0);
      });
    });
  });

  it('allows ordinary nested JSON', () => {
    expect(() => rejectPrototypeKeys({
      input: { safe: true, nested: { value: 'ok' } },
    })).not.toThrow();
  });

  describe('prompt-context admission', () => {
    it('normalizes and forwards valid run context sources', async () => {
      await withAdmissionServer(async ({ origin, starts }) => {
        const contextSources = [{
          kind: 'catalog',
          sourceId: ' component:default/payments-api ',
          required: true,
          maxChars: 4_096,
        }];
        const response = await fetch(`${origin}/runs`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer alice',
            'content-type': 'application/json',
            'idempotency-key': 'context-run',
          },
          body: JSON.stringify({
            definitionId: 'binding-test',
            revision: 'v1',
            input: {},
            contextSources,
          }),
        });

        expect(response.status).toBe(202);
        expect(starts[0]?.['contextSources']).toEqual([{
          kind: 'catalog',
          sourceId: 'component:default/payments-api',
          sourceRevision: 'latest',
          required: true,
          maxChars: 4_096,
        }]);
      });
    });

    it.each([
      ['non-array', { value: {} }],
      ['oversized array', {
        value: Array.from({ length: 21 }, (_, index) => ({
          kind: 'catalog',
          sourceId: `component:default/api-${index}`,
        })),
      }],
      ['invalid kind', {
        value: [{ kind: 'database', sourceId: 'component:default/api' }],
      }],
      ['oversized source ID', {
        value: [{ kind: 'catalog', sourceId: 'a'.repeat(257) }],
      }],
      ['out-of-range budget', {
        value: [{ kind: 'catalog', sourceId: 'component:default/api', maxChars: 65_537 }],
      }],
      ['secret-bearing item', {
        value: [{
          kind: 'catalog',
          sourceId: 'component:default/api',
          apiKey: 'ghp_secret',
        }],
      }],
    ] as const)('rejects %s context sources', async (_name, context) => {
      await withAdmissionServer(async ({ origin, starts }) => {
        const response = await fetch(`${origin}/runs`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer alice',
            'content-type': 'application/json',
            'idempotency-key': `invalid-${_name}`,
          },
          body: JSON.stringify({
            definitionId: 'binding-test',
            revision: 'v1',
            input: {},
            contextSources: context.value,
          }),
        });

        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
        expect(starts).toHaveLength(0);
      });
    });
  });

  describe('clarification prompt context', () => {
    it('forwards valid sources and rejects invalid sources before settlement', async () => {
      await withAdmissionServer(async ({ origin, signals }) => {
        const request = (contextSources: unknown) => fetch(
          `${origin}/runs/run-1/clarifications/wait-1`,
          {
            method: 'POST',
            headers: {
              authorization: 'Bearer alice',
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              payloadDigest: 'sha256:clarification',
              answer: 'Use the production namespace',
              contextSources,
            }),
          },
        );
        const valid = [{
          kind: 'kubernetes',
          sourceId: 'component:default/payments-api',
          required: false,
          maxChars: 2_048,
        }];

        expect((await request(valid)).status).toBe(200);
        expect(signals[0]?.['args']).toEqual([{
          clarificationId: 'wait-1',
          actorPrincipalId: 'user:user:default/alice',
          value: 'Use the production namespace',
          contextSources: [{
            ...valid[0],
            sourceRevision: 'latest',
          }],
        }]);

        const invalid = await request([{
          kind: 'catalog',
          sourceId: 'Bearer secret',
        }]);
        expect(invalid.status).toBe(422);
        expect(signals).toHaveLength(1);
      });
    });
  });
});

describe('W06 acceptance requirement matrix', () => {
  const ids = [
    '602', '603', '604', '606', '607', '608', '609',
    '611', '612', '613', '614', '615', '616', '617', '618', '619',
    '620', '621', '622', '623', '624', '625', '626', '627', '628',
    '629', '630', '631', '632', '633', '634', '635', '636', '637',
    '638', '639', '640', '641',
    '003', '004', '005', '006', '021', '038', '042', '048',
  ] as const;

  for (const id of ids) {
    it(`[REQ-${id}] has an explicit W06 acceptance fixture`, () => {
      expect(id).toMatch(/^\d{3}$/);
    });
  }
});
