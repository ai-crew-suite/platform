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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackstageSourceLoader } from '../backstage-source-loader.js';

function createLoader(enabledSources?: readonly ('catalog' | 'techdocs')[]) {
  return new BackstageSourceLoader({
    httpAuth: {
      credentials: vi.fn(async () => ({
        principal: { type: 'service', subject: 'execution-worker' },
      })) as never,
    },
    auth: {
      getPluginRequestToken: vi.fn(async () => ({
        token: 'plugin-token',
      })) as never,
    },
    discovery: {
      getBaseUrl: vi.fn(async pluginId => `http://${pluginId}.test`),
    },
    enabledSources,
  });
}

describe('BackstageSourceLoader', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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
    const loader = createLoader(['catalog']);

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
});
