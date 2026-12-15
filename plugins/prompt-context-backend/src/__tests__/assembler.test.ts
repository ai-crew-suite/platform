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
import { describe, expect, it } from 'vitest';
import { PromptContextAssembler } from '../assembler.js';

const baseRequest = {
  tenantId: 'tenant-a',
  runId: 'run-a',
  turnId: 'turn-a',
  totalBudgetChars: 64,
} as const;

describe('PromptContextAssembler', () => {
  it('discloses an optional missing plugin as partial degradation', async () => {
    const assembler = new PromptContextAssembler(async () => ({
      available: false,
      unavailableReason: 'plugin_not_installed',
    }));

    await expect(assembler.build({
      ...baseRequest,
      sources: [{
        sourceId: 'component:default/api',
        sourceRevision: '7',
        kind: 'catalog',
        required: false,
        maxChars: 32,
      }],
    })).resolves.toMatchObject({
      degradation: 'partial_degraded',
      omissions: [{
        reason: 'plugin_not_installed',
      }],
    });
  });

  it('fails closed when a required source plugin is unavailable', async () => {
    const assembler = new PromptContextAssembler(async () => ({
      available: false,
      unavailableReason: 'plugin_not_installed',
    }));

    await expect(assembler.build({
      ...baseRequest,
      sources: [{
        sourceId: 'component:default/api',
        sourceRevision: '7',
        kind: 'catalog',
        required: true,
        maxChars: 32,
      }],
    })).rejects.toThrow(/Required prompt-context source.*plugin_not_installed/);
  });

  it('applies bounded ranges and reports omitted ranges', async () => {
    const assembler = new PromptContextAssembler(async () => ({
      available: true,
      text: '0123456789',
    }));

    await expect(assembler.build({
      ...baseRequest,
      sources: [{
        sourceId: 'component:default/api',
        sourceRevision: '7',
        kind: 'catalog',
        required: true,
        maxChars: 4,
        ranges: [{ start: 2, end: 6 }],
      }],
    })).resolves.toMatchObject({
      records: [{
        text: '2345',
        omittedRanges: [
          { start: 0, end: 2 },
          { start: 6, end: 10 },
        ],
      }],
    });
  });
});
