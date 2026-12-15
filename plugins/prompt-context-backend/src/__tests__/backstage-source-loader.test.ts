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
import type { Request } from 'express';
import type { CacheService } from '@backstage/backend-plugin-api';
import type { ContextSourceKind } from '@ai-crew-suite/plugin-prompt-context-common';
import { RedactionEngine } from '@ai-crew-suite/workflow-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptContextAssembler } from '../assembler.js';
import { BackstageSourceLoader } from '../backstage-source-loader.js';

function createLoader(options: {
  readonly enabledSources?: readonly ContextSourceKind[];
  readonly cache?: Pick<CacheService, 'get' | 'set'>;
  readonly cacheTtlSeconds?: number;
  readonly credentials?: () => Promise<unknown>;
} = {}) {
  return new BackstageSourceLoader({
    httpAuth: {
      credentials: vi.fn(options.credentials ?? (async () => ({
        principal: { type: 'service', subject: 'execution-worker' },
      }))) as never,
    },
    auth: {
      getPluginRequestToken: vi.fn(async () => ({
        token: 'plugin-token',
      })) as never,
    },
    discovery: {
      getBaseUrl: vi.fn(async pluginId => `http://${pluginId}.test`),
    },
    enabledSources: options.enabledSources,
    cache: options.cache,
    cacheTtlSeconds: options.cacheTtlSeconds,
  });
}

function createCache(): Pick<CacheService, 'get' | 'set'> & {
  readonly values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn(async key => values.get(key)) as never,
    set: vi.fn(async (key, value) => {
      values.set(key, value as string);
    }),
  };
}

function sourceRequest(sourceRevision = '7') {
  return {
    sourceId: 'component:default/api',
    sourceRevision,
    kind: 'catalog' as const,
    required: true,
    maxChars: 1_024,
  };
}

function catalogEntity() {
  return {
    apiVersion: 'backstage.io/v1alpha1',
    kind: 'Component',
    metadata: {
      name: 'api',
      namespace: 'default',
      title: 'Payments API',
      description: 'Payments service',
    },
    spec: { owner: 'team-a' },
  };
}

function kubernetesResponse() {
  return {
    items: [{
      cluster: { name: 'prod-us' },
      resources: [
        {
          type: 'deployments',
          resources: [{
            metadata: {
              name: 'payments',
              namespace: 'production',
              annotations: { secret: 'annotation-secret' },
              managedFields: [{ manager: 'kubectl' }],
            },
            spec: {
              replicas: 3,
              template: {
                spec: {
                  containers: [{
                    name: 'api',
                    env: [{ name: 'DB_PASSWORD', value: 'raw-env-secret' }],
                  }],
                },
              },
            },
            status: {
              readyReplicas: 2,
              conditions: [{
                type: 'Available',
                status: 'False',
                reason: 'MinimumReplicasUnavailable',
                message: 'Waiting for replicas',
              }],
            },
          }],
        },
        {
          type: 'statefulsets',
          resources: [{
            metadata: { name: 'database', namespace: 'production' },
            spec: { replicas: 2 },
            status: { readyReplicas: 2, conditions: [] },
          }],
        },
        {
          type: 'daemonsets',
          resources: [{
            metadata: { name: 'agent', namespace: 'production' },
            spec: {},
            status: {
              desiredNumberScheduled: 4,
              numberReady: 3,
              conditions: [],
            },
          }],
        },
        {
          type: 'pods',
          resources: [{
            metadata: {
              name: 'payments-abc',
              namespace: 'production',
              managedFields: [{ manager: 'kube-controller-manager' }],
            },
            status: {
              phase: 'Running',
              conditions: [{ type: 'Ready', status: 'True' }],
              containerStatuses: [{
                name: 'api',
                restartCount: 5,
                state: { waiting: { reason: 'CrashLoopBackOff' } },
              }],
            },
          }],
        },
        {
          type: 'services',
          resources: [{
            metadata: { name: 'payments', namespace: 'production' },
            spec: {
              type: 'ClusterIP',
              ports: [{ name: 'http', port: 80, targetPort: 8_080 }],
            },
          }],
        },
        {
          type: 'ingresses',
          resources: [{
            metadata: { name: 'payments', namespace: 'production' },
            spec: {
              tls: [{ secretName: 'payments-tls' }],
              rules: [{ host: 'payments.example.com' }],
            },
          }],
        },
        {
          type: 'events',
          resources: [
            {
              metadata: {
                name: 'backoff',
                namespace: 'production',
                annotations: { secret: 'event-secret' },
              },
              type: 'Warning',
              reason: 'BackOff',
              message: 'Restarting container',
              count: 7,
              lastTimestamp: '2026-12-15T12:00:00Z',
            },
            {
              metadata: { name: 'scheduled', namespace: 'production' },
              type: 'Normal',
              reason: 'Scheduled',
              message: 'Successfully assigned',
              count: 1,
              lastTimestamp: '2026-12-15T12:30:00Z',
            },
          ],
        },
        {
          type: 'secrets',
          resources: [{
            metadata: { name: 'database', namespace: 'production' },
            data: { password: 'raw-secret-payload' },
          }],
        },
        {
          type: 'configmaps',
          resources: [{
            metadata: { name: 'settings', namespace: 'production' },
            data: { credentials: 'raw-configmap-secret' },
          }],
        },
      ],
      errors: [],
      podMetrics: [],
    }],
  };
}

function stubKubernetesFetch(kubernetesStatus = 200) {
  const fetch = vi.fn(async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://catalog.test/')) {
      return new Response(JSON.stringify(catalogEntity()), { status: 200 });
    }
    if (url.startsWith('http://kubernetes.test/')) {
      expect(init).toMatchObject({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer plugin-token',
          'content-type': 'application/json',
        }),
      });
      return new Response(
        kubernetesStatus === 200 ? JSON.stringify(kubernetesResponse()) : null,
        { status: kubernetesStatus },
      );
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function kubernetesSource(required = true, sourceRevision = '7') {
  return {
    sourceId: 'component:default/api',
    sourceRevision,
    kind: 'kubernetes' as const,
    required,
    maxChars: 16_384,
  };
}

describe('BackstageSourceLoader', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns a clean Catalog projection and scrubs its fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Component',
      metadata: {
        name: 'api',
        title: 'Payments API',
        description: 'Contact test@example.com',
        namespace: 'default',
        tags: ['payments'],
      },
      spec: { owner: 'team-a', lifecycle: 'production' },
    }), { status: 200 })));
    const loader = createLoader();

    const loaded = await loader.load({} as Request, 'tenant-a', 'run-a', {
      sourceId: 'component:default/api',
      sourceRevision: '7',
      kind: 'catalog',
      required: true,
      maxChars: 1_024,
    });

    expect(loaded).toMatchObject({ available: true });
    expect(loaded.text).toContain('Payments API');
    expect(loaded.text).toContain('[REDACTED:PII]');
    expect(loaded.text).not.toContain('lifecycle');
  });

  it('classifies disabled and 405 sources as missing optional plugins', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 405 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({ enabledSources: ['catalog'] });

    await expect(loader.load({} as Request, 'tenant-a', 'run-a', {
      sourceId: 'component:default/api',
      sourceRevision: '7',
      kind: 'techdocs',
      required: false,
      maxChars: 64,
    })).resolves.toEqual({
      available: false,
      unavailableReason: 'plugin_not_installed',
    });
    expect(fetch).not.toHaveBeenCalled();

    const activeLoader = createLoader();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 405 })));
    await expect(activeLoader.load({} as Request, 'tenant-a', 'run-a', {
      sourceId: 'component:default/api',
      sourceRevision: '7',
      kind: 'catalog',
      required: false,
      maxChars: 64,
    })).resolves.toEqual({
      available: false,
      unavailableReason: 'plugin_not_installed',
    });
  });

  it('uses a cached projection for the same principal and revision', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Component',
      metadata: { name: 'api', description: 'test@example.com' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const redact = vi.spyOn(RedactionEngine.prototype, 'redact');
    const cache = createCache();
    const loader = createLoader({ cache, cacheTtlSeconds: 120 });

    const first = await loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    );
    const second = await loader.load(
      {} as Request,
      'tenant-a',
      'run-b',
      sourceRequest(),
    );

    expect(second).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(redact).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      { ttl: 120_000 },
    );
  });

  it('isolates cached projections by verified principal', async () => {
    let userEntityRef = 'user:default/user-a';
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Component',
      metadata: { name: 'api', title: userEntityRef },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({
      cache: createCache(),
      credentials: async () => ({
        principal: { type: 'user', userEntityRef },
      }),
    });

    const first = await loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    );
    userEntityRef = 'user:default/user-b';
    const second = await loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    );

    expect(first.text).toContain('user-a');
    expect(second.text).toContain('user-b');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('invalidates cached projections when the source revision changes', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      apiVersion: 'backstage.io/v1alpha1',
      kind: 'Component',
      metadata: { name: 'api' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({ cache: createCache() });

    await loader.load({} as Request, 'tenant-a', 'run-a', sourceRequest('7'));
    await loader.load({} as Request, 'tenant-a', 'run-b', sourceRequest('8'));

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('falls back to loading when the cache read fails', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      kind: 'Component',
      metadata: { name: 'api' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({
      cache: {
        get: vi.fn(async () => {
          throw new Error('cache unavailable');
        }),
        set: vi.fn(async () => undefined),
      },
    });

    await expect(loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    )).resolves.toMatchObject({ available: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to loading again when the cache write fails', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      kind: 'Component',
      metadata: { name: 'api' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({
      cache: {
        get: vi.fn(async () => undefined),
        set: vi.fn(async () => {
          throw new Error('cache unavailable');
        }),
      },
    });

    await expect(loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    )).resolves.toMatchObject({ available: true });
    await loader.load({} as Request, 'tenant-a', 'run-b', sourceRequest());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('treats corrupt cached values as misses', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      kind: 'Component',
      metadata: { name: 'api' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({
      cache: {
        get: vi.fn(async () => '{not-json') as never,
        set: vi.fn(async () => undefined),
      },
    });

    await expect(loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      sourceRequest(),
    )).resolves.toMatchObject({ available: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not access the cache when caching is disabled', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      kind: 'Component',
      metadata: { name: 'api' },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const cache = createCache();
    const loader = createLoader({ cache, cacheTtlSeconds: 0 });

    await loader.load({} as Request, 'tenant-a', 'run-a', sourceRequest());
    await loader.load({} as Request, 'tenant-a', 'run-b', sourceRequest());

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('loads and safely projects Kubernetes operational context', async () => {
    const fetch = stubKubernetesFetch();
    const loader = createLoader();

    const loaded = await loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      kubernetesSource(),
    );

    expect(loaded.available).toBe(true);
    const projection = JSON.parse(loaded.text ?? '{}');
    expect(projection.clusters[0]).toMatchObject({
      name: 'prod-us',
      deployments: [{
        name: 'payments',
        desired: 3,
        ready: 2,
      }],
      statefulsets: [{
        name: 'database',
        desired: 2,
        ready: 2,
      }],
      daemonsets: [{
        name: 'agent',
        desired: 4,
        ready: 3,
      }],
      pods: [{
        name: 'payments-abc',
        phase: 'Running',
        ready: true,
        containers: [{
          name: 'api',
          restartCount: 5,
          waitingReason: 'CrashLoopBackOff',
        }],
      }],
      services: [{
        type: 'ClusterIP',
        ports: [{ name: 'http', port: 80, targetPort: 8_080 }],
      }],
      ingresses: [{
        hosts: ['payments.example.com'],
        ports: [443],
      }],
      events: [{
        reason: 'BackOff',
        message: 'Restarting container',
        count: 7,
        timestamp: '2026-12-15T12:00:00Z',
      }],
    });
    expect(loaded.text).not.toMatch(
      /raw-secret-payload|raw-configmap-secret|raw-env-secret|managedFields|annotation-secret|event-secret/,
    );
    expect(fetch).toHaveBeenLastCalledWith(
      'http://kubernetes.test/services/api',
      expect.objectContaining({
        body: JSON.stringify({ entity: catalogEntity() }),
      }),
    );
  });

  it('redacts secret-shaped Kubernetes messages while dropping annotations', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      if (String(input).startsWith('http://catalog.test/')) {
        return new Response(JSON.stringify(catalogEntity()), { status: 200 });
      }
      const response = kubernetesResponse();
      response.items[0]!.resources[6]!.resources[0] = {
        ...response.items[0]!.resources[6]!.resources[0],
        message: 'Database failed with password=hunter-2',
      } as never;
      return new Response(JSON.stringify(response), { status: 200 });
    }));
    const loaded = await createLoader().load(
      {} as Request,
      'tenant-a',
      'run-a',
      kubernetesSource(),
    );

    expect(loaded.available).toBe(true);
    expect(loaded.text).toContain('[REDACTED:SECRET]');
    expect(loaded.text).not.toMatch(/hunter-2|event-secret|annotation-secret/);
  });

  it.each([404, 405])(
    'degrades an unavailable Kubernetes plugin with status %s',
    async status => {
      stubKubernetesFetch(status);
      const loader = createLoader();
      const assembler = new PromptContextAssembler(
        async (tenantId, runId, source) =>
          loader.load({} as Request, tenantId, runId, source),
      );
      const request = {
        tenantId: 'tenant-a',
        runId: 'run-a',
        turnId: 'turn-a',
        totalBudgetChars: 16_384,
        sources: [kubernetesSource(false)],
      };

      await expect(assembler.build(request)).resolves.toMatchObject({
        degradation: 'partial_degraded',
        omissions: [{ reason: 'plugin_not_installed' }],
      });
      await expect(assembler.build({
        ...request,
        sources: [kubernetesSource(true)],
      })).rejects.toThrow(/Required prompt-context source.*plugin_not_installed/);
    },
  );

  it('treats a disabled Kubernetes source as an unavailable optional plugin', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const loader = createLoader({ enabledSources: ['catalog', 'techdocs'] });

    await expect(loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      kubernetesSource(false),
    )).resolves.toEqual({
      available: false,
      unavailableReason: 'plugin_not_installed',
    });
    const assembler = new PromptContextAssembler(
      async (tenantId, runId, source) =>
        loader.load({} as Request, tenantId, runId, source),
    );
    await expect(assembler.build({
      tenantId: 'tenant-a',
      runId: 'run-a',
      turnId: 'turn-a',
      totalBudgetChars: 16_384,
      sources: [kubernetesSource(true)],
    })).rejects.toThrow(/Required prompt-context source.*plugin_not_installed/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('resolves Kubernetes mentions only after Kubernetes availability', async () => {
    const fetch = stubKubernetesFetch();
    const loader = createLoader();

    await expect(loader.resolveMention(
      {} as Request,
      'kubernetes',
      'component:default/api',
    )).resolves.toEqual({
      id: 'component:default/api',
      title: 'Payments API',
      summary: 'Payments service',
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    stubKubernetesFetch(404);
    await expect(loader.resolveMention(
      {} as Request,
      'kubernetes',
      'component:default/api',
    )).resolves.toBeUndefined();
  });

  it('caches Kubernetes projections by source kind and revision', async () => {
    const fetch = stubKubernetesFetch();
    const cache = createCache();
    const loader = createLoader({ cache });

    const first = await loader.load(
      {} as Request,
      'tenant-a',
      'run-a',
      kubernetesSource(true, '7'),
    );
    const cached = await loader.load(
      {} as Request,
      'tenant-a',
      'run-b',
      kubernetesSource(true, '7'),
    );
    await loader.load(
      {} as Request,
      'tenant-a',
      'run-c',
      kubernetesSource(true, '8'),
    );

    expect(cached).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(cache.values.size).toBe(2);
  });

  it('does not query Kubernetes when the Catalog entity is absent', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetch);

    await expect(createLoader().load(
      {} as Request,
      'tenant-a',
      'run-a',
      kubernetesSource(),
    )).resolves.toEqual({ available: false });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
