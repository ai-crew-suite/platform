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
import { describe, expect, it, vi } from 'vitest';
import {
  createWalkingSkeletonFixture,
  registerManifest,
  verifyRequiredQueuePollers,
  validateWorkerRuntimeConfig,
} from '../main.js';
import { WorkerHealth } from '../health.js';

describe('execution worker Layer 1 fixture', () => {
  it('compiles an author plus synthetic-read fixture', () => {
    const fixture = createWalkingSkeletonFixture();
    expect(fixture.manifest.definitionId).toBe('walking-skeleton');
    expect(fixture.manifest.requiredCapabilities).toContain('synthetic.read');
    expect(fixture.manifest.graphIR.nodes.map(node => node.id)).toEqual([
      'author',
      'synthetic-read',
    ]);
  });

  it('requires a 25-second shutdown grace and all queue pollers', () => {
    expect(() => validateWorkerRuntimeConfig({
      temporal: { address: 'temporal:7233', tls: true },
      namespace: 'default',
      deploymentName: 'execution',
      buildId: 'walking-v1',
      taskQueues: ['interpreter', 'act.capability'],
      healthPort: 8080,
      tenantRef: 'tenant-a',
      revisionRegisterUrl: 'http://control/internal/v1/revisions/register',
      internalServiceToken: 'internal-token',
      tokenBrokerVerificationUrl: 'http://broker/internal/v1/connections/verify-reauth',
      authorizationEvaluateUrl: 'http://control/internal/v1/authorize/evaluate',
      workerShutdownGracePeriodMs: 30_000,
    })).toThrow(/30000/);
    expect(() => validateWorkerRuntimeConfig({
      temporal: { address: 'temporal:7233', tls: true },
      namespace: 'default',
      deploymentName: 'execution',
      buildId: 'walking-v1',
      taskQueues: ['interpreter', 'act.sandbox'],
      healthPort: 8080,
      tenantRef: 'tenant-a',
      revisionRegisterUrl: 'http://control/internal/v1/revisions/register',
      internalServiceToken: 'internal-token',
      tokenBrokerVerificationUrl: 'http://broker/internal/v1/connections/verify-reauth',
      authorizationEvaluateUrl: 'http://control/internal/v1/authorize/evaluate',
    })).toThrow(/supported queue classes/);
    expect(() => verifyRequiredQueuePollers(
      ['interpreter', 'act.capability'],
      ['interpreter'],
    )).toThrow(/act.capability/);
  });
});

describe('execution worker boot and health contracts', () => {
  const config = {
    temporal: { address: 'temporal:7233', tls: true },
    namespace: '',
    deploymentName: 'execution',
    buildId: 'walking-v1',
    taskQueues: ['interpreter', 'act.capability'],
    healthPort: 8080,
    tenantRef: 'tenant-a',
    revisionRegisterUrl: 'http://control/internal/v1/revisions/register',
    internalServiceToken: 'internal-token',
    tokenBrokerVerificationUrl: 'http://broker/internal/v1/connections/verify-reauth',
    authorizationEvaluateUrl: 'http://control/internal/v1/authorize/evaluate',
  } satisfies Parameters<typeof validateWorkerRuntimeConfig>[0];

  it('[REQ-022] applies safe boot defaults and rejects an empty required queue set', () => {
    const validated = validateWorkerRuntimeConfig(config);
    expect(validated.namespace).toBe('default');
    expect(validated.workerShutdownGracePeriodMs).toBe(25_000);
    expect(Object.isFrozen(validated.taskQueues)).toBe(true);
    expect(() => validateWorkerRuntimeConfig({
      ...config,
      taskQueues: [],
    })).toThrow(/at least one required task queue/);
    expect(() => validateWorkerRuntimeConfig({
      ...config,
      authorizationEvaluateUrl: 'http://user:pass@control/internal/v1/authorize/evaluate',
    })).toThrow(/credentials, query, or fragment/);
  });

  it('[REQ-023] registers the manifest once with deployment identity and bearer authentication', async () => {
    const fixture = createWalkingSkeletonFixture();
    const fetchMock = vi.fn<typeof globalThis.fetch>(
      async () => new Response(null, { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      await registerManifest(config, fixture.manifest);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(config.revisionRegisterUrl);
      expect(init?.method).toBe('POST');
      expect(init?.headers).toEqual({
        'content-type': 'application/json',
        authorization: 'Bearer internal-token',
      });
      expect(JSON.parse(String(init?.body))).toEqual({
        workerDeploymentIdentity: {
          deploymentName: 'execution',
          buildId: 'walking-v1',
        },
        tenantRef: 'tenant-a',
        manifest: fixture.manifest,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[REQ-024] fails manifest registration when the control plane rejects it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    try {
      await expect(registerManifest(config, createWalkingSkeletonFixture().manifest))
        .rejects.toThrow('REVISION_REGISTER_HTTP_503');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(() => verifyRequiredQueuePollers(
      ['interpreter', 'act.capability'],
      ['interpreter'],
    )).toThrow('MISSING_QUEUE_POLLERS:act.capability');
    expect(() => verifyRequiredQueuePollers(
      ['interpreter', 'act.capability'],
      ['interpreter', 'act.capability'],
    )).not.toThrow();
  });

  it('[REQ-025] exposes starting and ready health states, rejects other paths, and closes on drain', async () => {
    const portServer = createServer();
    await new Promise<void>(resolve => portServer.listen(0, '127.0.0.1', resolve));
    const address = portServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    await new Promise<void>(resolve => portServer.close(() => resolve()));

    const health = new WorkerHealth(address.port);
    await health.start();
    try {
      const starting = await fetch(`http://127.0.0.1:${address.port}/healthz`);
      expect(starting.status).toBe(200);
      expect(await starting.json()).toEqual({ status: 'live', brokerPolling: false });
      const startingReady = await fetch(`http://127.0.0.1:${address.port}/readyz`);
      expect(startingReady.status).toBe(503);
      expect(await startingReady.json()).toEqual({ status: 'starting', brokerPolling: false });

      health.setReady();
      const ready = await fetch(`http://127.0.0.1:${address.port}/readyz`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({ status: 'ready', brokerPolling: false });
      health.setNotReady();
      const draining = await fetch(`http://127.0.0.1:${address.port}/readyz`);
      expect(draining.status).toBe(503);
      expect(await draining.json()).toEqual({ status: 'draining', brokerPolling: false });

      expect((await fetch(`http://127.0.0.1:${address.port}/other`)).status).toBe(404);
    } finally {
      await health.stop();
    }
    await expect(fetch(`http://127.0.0.1:${address.port}/healthz`)).rejects.toThrow();
  });
});
