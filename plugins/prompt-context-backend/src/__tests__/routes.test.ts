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
import type { RunRecord } from '@ai-crew-suite/workflow-core';
import { createPromptContextRouter } from '../routes.js';

describe('prompt-context routes', () => {
  it('enforces ownership, assembles context, and persists provenance', async () => {
    const transition = vi.fn(async (_input: {
      readonly stage: 'selected' | 'retrieved' | 'included';
    }) => 'advanced' as const);
    const recordAvailable = vi.fn(async (input: {
      readonly sourceId: string;
    }) => ({
      ...input,
      stage: 'available' as const,
      excluded: false,
      revoked: false,
      metadata: {},
      stageRevision: 0,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    }));
    const run = {
      applicationOwned: {
        tenantRef: 'tenant-a',
        runId: 'run-a',
        principalRef: 'user:user:default/alice',
      },
    } as RunRecord;
    const sourceLoader = {
      load: vi.fn(async () => ({
        available: true,
        text: 'authorized context',
      })),
      resolveMention: vi.fn(async () => ({
        id: 'component:default/api',
        title: 'API',
      })),
    };
    const app = express();
    app.use(express.json());
    app.use(createPromptContextRouter({
      tenantId: 'tenant-a',
      httpAuth: {
        credentials: vi.fn(async () => ({
          principal: {
            type: 'service',
            subject: 'execution-worker',
          },
        })) as never,
      },
      permissions: {
        authorize: vi.fn(async () => [{ result: 'ALLOW' }]) as never,
      },
      runStore: {
        getRun: vi.fn(async () => run),
      },
      sourceProvenance: {
        recordAvailable,
        transition,
        exclude: vi.fn(async () => true),
      } as never,
      sourceLoader,
    }));
    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Expected TCP address');
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      const response = await fetch(
        `${origin}/runs/run-a/context/assemble`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            turnId: 'turn-a',
            totalBudgetChars: 64,
            sources: [{
              sourceId: 'catalog:component:default/api',
              sourceRevision: '7',
              kind: 'catalog',
              required: true,
              maxChars: 64,
            }],
          }),
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        records: [{ text: 'authorized context' }],
        degradation: 'none',
      });
      expect(recordAvailable).toHaveBeenCalledWith(expect.objectContaining({
        tenantId: 'tenant-a',
        runId: 'run-a',
        authorizationFilterMarker: 'service:execution-worker',
      }));
      expect(transition.mock.calls.map(([input]) => input.stage)).toEqual([
        'selected',
        'retrieved',
        'included',
      ]);

      const mention = await fetch(
        `${origin}/mentions/resolve?reference=catalog%3Acomponent%3Adefault%2Fapi`,
      );
      expect(mention.status).toBe(200);
      expect(await mention.json()).toMatchObject({
        kind: 'catalog',
        reference: 'catalog:component:default/api',
        title: 'API',
      });

      const kubernetesMention = await fetch(
        `${origin}/mentions/resolve?reference=kubernetes%3Acomponent%3Adefault%2Fapi`,
      );
      expect(kubernetesMention.status).toBe(200);
      expect(await kubernetesMention.json()).toMatchObject({
        kind: 'kubernetes',
        reference: 'kubernetes:component:default/api',
        title: 'API',
      });
      expect(sourceLoader.resolveMention).toHaveBeenCalledWith(
        expect.anything(),
        'kubernetes',
        'component:default/api',
      );
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error =>
        error ? reject(error) : resolve(),
      ));
    }
  });
});
