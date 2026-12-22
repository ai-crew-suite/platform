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
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditLogSink } from '@ai-crew-suite/workflow-core';
import {
  createAdminRouteMiddleware,
  withAdminRoutePermit,
} from '../admin-route-middleware.js';

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server =>
    new Promise<void>(resolve => server.close(() => resolve())),
  ));
});

async function harness(options: {
  readonly maximum: number;
  readonly rate: number;
  readonly delayMs?: number;
}) {
  let auditCount = 0;
  const auditLogSink: AuditLogSink = {
    append: async entry => {
      auditCount += 1;
      return { durableRecordedAt: entry.occurredAt };
    },
  };
  const app = express();
  app.post(
    '/admin',
    ...createAdminRouteMiddleware({
      authenticateOperator: async request => {
        const operatorId = request.header('x-operator');
        return operatorId === undefined ? undefined : {
          operatorId,
          authMethod: 'mtls',
          proofRef: `proof:${operatorId}`,
        };
      },
      auditLogSink,
      auditHmac: {
        key: Uint8Array.from({ length: 32 }, () => 1),
        keyVersion: 'test-v1',
      },
      clock: { now: () => new Date('2026-01-01T00:00:00.000Z') },
      maximumConcurrentOperations: options.maximum,
      rateLimitMaximum: options.rate,
      rateLimitWindowMs: 60_000,
    }),
    (request, response, next) => {
      void withAdminRoutePermit(request, async () => {
        if (options.delayMs !== undefined) {
          await new Promise<void>(resolve =>
            setTimeout(resolve, options.delayMs),
          );
        }
        response.status(200).json({ status: 'ok' });
      }).catch(next);
    },
  );
  app.use((error: unknown, _request: express.Request,
    response: express.Response, _next: express.NextFunction) => {
    const status = typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      typeof error.status === 'number'
      ? error.status
      : 500;
    const body = typeof error === 'object' &&
      error !== null &&
      'body' in error
      ? error.body
      : { code: 'INTERNAL_ERROR' };
    if (
      typeof error === 'object' &&
      error !== null &&
      'retryAfterSeconds' in error &&
      typeof error.retryAfterSeconds === 'number'
    ) {
      response.setHeader(
        'Retry-After',
        String(error.retryAfterSeconds),
      );
    }
    response.status(status).json(body);
  });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected listener');
  }
  return {
    send: (operator = 'operator-a') => fetch(
      `http://127.0.0.1:${address.port}/admin`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-operator': operator,
        },
        body: '{}',
      },
    ),
    auditCount: () => auditCount,
  };
}

describe('admin route middleware', () => {
  it('shares aggregate capacity and releases every admitted permit', async () => {
    const setup = await harness({ maximum: 1, rate: 10, delayMs: 25 });
    const first = setup.send('operator-a');
    const second = await setup.send('operator-b');
    expect(second.status).toBe(503);
    expect(second.headers.get('retry-after')).toBe('1');
    expect((await first).status).toBe(200);
    expect((await setup.send('operator-c')).status).toBe(200);
  });

  it('isolates operator buckets but enforces the global bucket', async () => {
    const isolated = await harness({ maximum: 4, rate: 1 });
    expect((await isolated.send('operator-a')).status).toBe(200);
    expect((await isolated.send('operator-b')).status).toBe(200);
    const limited = await isolated.send('operator-a');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(isolated.auditCount()).toBe(1);

    const global = await harness({ maximum: 4, rate: 2 });
    expect((await global.send('operator-a')).status).toBe(200);
    expect((await global.send('operator-b')).status).toBe(200);
    for (let index = 0; index < 5; index += 1) {
      expect((await global.send(`operator-${index}`)).status).toBe(200);
    }
    expect((await global.send('operator-a')).status).toBe(200);
    expect((await global.send('operator-final')).status).toBe(429);
  });
});
