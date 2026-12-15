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
import { RedactionEngine } from '@ai-crew-suite/workflow-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackstageSourceLoader } from '../backstage-source-loader.js';

function createLoader(options: {
  readonly enabledSources?: readonly ('catalog' | 'techdocs')[];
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
});
