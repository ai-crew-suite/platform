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
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
  computeManifestDigest,
  type SecretFreeAuditLogEntry,
} from '@ai-crew-suite/workflow-core';
import { createInternalServiceVerifier } from '../../auth/ingress.js';
import { createInternalRouter } from '../internal-routes.js';

describe('internal service authentication', () => {
  it('rejects and audits invalid credentials while allowing the configured Bearer token', async () => {
    const token = randomBytes(32).toString('base64url');
    const entries: SecretFreeAuditLogEntry[] = [];
    let auditUnavailable = false;
    const upsertRevision = vi.fn(async () => {});
    const app = express();
    app.use(createInternalRouter({
      revisionStore: {
        upsertRevision,
        getRevision: vi.fn(),
        listRevisions: vi.fn(),
      },
      runStore: {
        findAdmission: vi.fn(),
        insertAdmission: vi.fn(),
        transitionDispatch: vi.fn(),
        reconcileProjection: vi.fn(),
        checkpoint: vi.fn(),
      },
      verifyServiceAuth: createInternalServiceVerifier({
        token,
        tenantRef: 'tenant-a',
        auditSink: {
          append: async entry => {
            if (auditUnavailable) throw new Error('audit unavailable');
            entries.push(entry);
            return { durableRecordedAt: entry.occurredAt };
          },
        },
      }),
    }));
    app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(503).json({ code: error.message });
    });
    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const base = `http://127.0.0.1:${address.port}/internal/v1`;
    try {
      for (const [path, headers] of [
        ['/revisions/register', { authorization: 'Bearer arbitrary-nonempty' }],
        ['/authorize/evaluate', { authorization: 'Bearer arbitrary-nonempty' }],
        ['/revisions/register', { 'X-AI-Crew-Service-Token': token }],
        ['/authorize/evaluate', { authorization: `Bearer ${'x'.repeat(token.length)}` }],
        ['/authorize/evaluate', {}],
      ] as const) {
        const response = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: '{',
        });
        expect(response.status).toBe(401);
      }
      expect(entries).toHaveLength(5);
      expect(entries.every(entry =>
        entry.tenantRef === 'tenant-a' &&
        entry.eventType === 'service.authentication.denied' &&
        JSON.stringify(entry).includes('arbitrary-nonempty') === false &&
        JSON.stringify(entry).includes(token) === false
      )).toBe(true);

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
      const manifest = {
        manifestVersion: 1,
        definitionId: 'example',
        revision: 'v1',
        manifestDigest: computeManifestDigest(content),
        handlersDigest: 'handlers-v1',
        ...content,
        stateSchemaVersion: 1,
        requiredCapabilities: [],
        ui: {},
      };
      const response = await fetch(`${base}/revisions/register`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tenantRef: 'tenant-a', manifest }),
      });
      expect(response.status).toBe(200);
      expect(upsertRevision).toHaveBeenCalledOnce();
      upsertRevision.mockRejectedValueOnce(new Error('registration failed'));
      const failedRegistration = await fetch(`${base}/revisions/register`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ tenantRef: 'tenant-a', manifest }),
      });
      expect(failedRegistration.status).toBe(503);
      const evaluate = await fetch(`${base}/authorize/evaluate`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      expect(evaluate.status).toBe(400);
      expect(entries).toHaveLength(5);
      auditUnavailable = true;
      const auditFailure = await fetch(`${base}/revisions/register`, {
        method: 'POST',
        headers: { authorization: 'Bearer invalid' },
      });
      expect(auditFailure.status).toBe(503);
      expect(upsertRevision).toHaveBeenCalledTimes(2);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error =>
        error ? reject(error) : resolve(),
      ));
    }
  });
});
