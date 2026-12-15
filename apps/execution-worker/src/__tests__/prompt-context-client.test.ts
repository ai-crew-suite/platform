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
import { describe, expect, it, vi } from 'vitest';
import type {
  AssembledPromptContext,
  PromptContextRequest,
} from '@ai-crew-suite/plugin-prompt-context-common';
import {
  PromptContextClient,
  PromptContextHttpError,
} from '../prompt-context-client.js';

const request: PromptContextRequest = {
  tenantId: 'tenant-a',
  runId: 'run/a',
  turnId: 'turn-a',
  totalBudgetChars: 64,
  sources: [{
    sourceId: 'component:default/api',
    sourceRevision: '7',
    kind: 'catalog',
    required: true,
    maxChars: 64,
  }],
};

const context: AssembledPromptContext = {
  projectionVersion: 1,
  tenantId: request.tenantId,
  runId: request.runId,
  turnId: request.turnId,
  records: [],
  provenance: [],
  degradation: 'none',
  omissions: [],
  attachmentCompleteness: { complete: true, expected: 0, loaded: 0 },
};

describe('PromptContextClient', () => {
  it('calls the authoritative assembly route without caller-owned identity fields', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(context), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const client = new PromptContextClient({
      baseUrl: 'http://127.0.0.1:7007/api/prompt-context/',
      serviceToken: 'service-token',
      fetch,
    });

    await expect(client.assemble(request)).resolves.toEqual(context);
    expect(fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:7007/api/prompt-context/runs/run%2Fa/context/assemble',
      expect.objectContaining({
        method: 'POST',
        headers: {
          authorization: 'Bearer service-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          turnId: request.turnId,
          sources: request.sources,
          totalBudgetChars: request.totalBudgetChars,
        }),
      }),
    );
  });

  it('preserves backend HTTP failures', async () => {
    const client = new PromptContextClient({
      baseUrl: 'http://127.0.0.1:7007/api/prompt-context',
      serviceToken: 'service-token',
      fetch: vi.fn(async () => new Response(null, { status: 503 })),
    });

    await expect(client.assemble(request)).rejects.toEqual(
      expect.objectContaining<Partial<PromptContextHttpError>>({
        status: 503,
      }),
    );
  });
});
