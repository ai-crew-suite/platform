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
import type {
  ArtifactInspectionChunk,
  ArtifactInspectionRequest,
} from '@ai-crew-suite/storage-postgres';
import {
  hydratePromptContext,
  inspectLargeOutput,
  recordPromptContextCitations,
} from '../main.js';

describe('Track 5 execution Activities', () => {
  it('bounds inline UTF-8 inspection and rejects invalid ranges', async () => {
    const inline = {
      kind: 'inline',
      tenantRef: 'tenant-a',
      runId: 'run-a',
      text: 'x'.repeat(64 * 1024),
      offset: 10,
      length: 16,
      topK: 1,
    } satisfies Parameters<typeof inspectLargeOutput>[0];

    await expect(inspectLargeOutput(inline)).resolves.toMatchObject({
      chunks: [{
        source: {
          byteLength: 64 * 1024,
          byteOffset: 10,
          returnedBytes: 16,
        },
        text: 'x'.repeat(16),
      }],
      provenance: { kind: 'inline', boundedBytes: 16 },
    });
    await expect(inspectLargeOutput({
      ...inline,
      offset: inline.text.length - 1,
      length: 2,
    })).rejects.toThrow('range exceeds source bounds');
    await expect(inspectLargeOutput({
      ...inline,
      text: `${inline.text}x`,
    })).rejects.toThrow('exceeds 64KiB');
  });

  it('delegates artifact ranges without widening them', async () => {
    const request: ArtifactInspectionRequest = {
      tenantRef: 'tenant-a',
      runId: 'run-a',
      sha256s: ['a'.repeat(64)],
      offset: 7,
      length: 3,
      topK: 1,
    };
    const chunks: readonly ArtifactInspectionChunk[] = [{
      tenantRef: request.tenantRef,
      runId: request.runId,
      source: {
        artifactId: 'artifact-a',
        sha256: request.sha256s[0]!,
        contentType: 'text/plain',
        byteLength: 20,
        byteOffset: 7,
        returnedBytes: 3,
      },
      text: 'abc',
      provenance: {
        retrievedBy: 'postgres-artifact-inspection',
        publicationRequired: true,
        authorizationChecked: true,
      },
    }];
    const inspect = vi.fn(async () => chunks);

    await expect(inspectLargeOutput(
      { kind: 'artifact', request },
      { inspect },
    )).resolves.toMatchObject({
      chunks,
      provenance: { kind: 'artifact', boundedBytes: 3 },
    });
    expect(inspect).toHaveBeenCalledWith(request);
  });

  it('propagates artifact authorization denial', async () => {
    const inspect = vi.fn(async () => {
      throw new Error('Artifact inspection authorization denied');
    });
    await expect(inspectLargeOutput({
      kind: 'artifact',
      request: {
        tenantRef: 'tenant-a',
        runId: 'run-a',
        sha256s: ['b'.repeat(64)],
        offset: 0,
        length: 8,
        topK: 1,
      },
    }, { inspect })).rejects.toThrow('authorization denied');
  });

  it('rejects artifact service output that widens the requested range', async () => {
    await expect(inspectLargeOutput({
      kind: 'artifact',
      request: {
        tenantRef: 'tenant-a',
        runId: 'run-a',
        sha256s: ['c'.repeat(64)],
        offset: 0,
        length: 2,
        topK: 1,
      },
    }, {
      inspect: async () => [{
        tenantRef: 'tenant-a',
        runId: 'run-a',
        source: {
          artifactId: 'artifact-c',
          sha256: 'c'.repeat(64),
          contentType: 'text/plain',
          byteLength: 3,
          byteOffset: 0,
          returnedBytes: 3,
        },
        text: 'abc',
        provenance: {
          retrievedBy: 'postgres-artifact-inspection',
          publicationRequired: true,
          authorizationChecked: true,
        },
      }],
    })).rejects.toThrow('outside the requested range');
  });

  it('delegates prompt-context assembly and preserves explicit degradation', async () => {
    const input: PromptContextRequest = {
      tenantId: 'tenant-a',
      runId: 'run-a',
      turnId: 'turn-a',
      totalBudgetChars: 128,
      sources: [{
        sourceId: 'catalog:a',
        sourceRevision: '7',
        kind: 'catalog',
        required: false,
        maxChars: 64,
      }],
    };
    const assembled: AssembledPromptContext = {
      projectionVersion: 1,
      tenantId: input.tenantId,
      runId: input.runId,
      turnId: input.turnId,
      records: [],
      provenance: [],
      degradation: 'partial_degraded',
      omissions: [{
        sourceId: 'catalog:a',
        reason: 'plugin_not_installed',
        omittedRanges: [],
      }],
      attachmentCompleteness: { complete: true, expected: 0, loaded: 0 },
    };
    const assemble = vi.fn(async () => assembled);

    const result = await hydratePromptContext(input, {
      promptContext: { assemble },
    });

    expect(assemble).toHaveBeenCalledWith(input);
    expect(result.context).toMatchObject({
      degradation: 'partial_degraded',
      records: [],
      omissions: [{
        sourceId: 'catalog:a',
        reason: 'plugin_not_installed',
      }],
    });
    expect(result.contextDiff).toMatchObject({
      retrievalDegradation: 'partial_degraded',
      selected: [],
    });
  });

  it('propagates authoritative prompt-context failures', async () => {
    await expect(hydratePromptContext({
      tenantId: 'tenant-a',
      runId: 'run-a',
      turnId: 'turn-a',
      totalBudgetChars: 128,
      sources: [{
        sourceId: 'techdocs:a',
        sourceRevision: '2',
        kind: 'techdocs',
        required: true,
        maxChars: 64,
      }],
    }, {
      promptContext: {
        assemble: async () => {
          throw new Error('backend assembly rejected required source');
        },
      },
    })).rejects.toThrow('backend assembly rejected');
  });

  it('advances only authorized included sources to cited', async () => {
    const transition = vi.fn(
      async (): Promise<'advanced'> => 'advanced',
    );
    const result = await recordPromptContextCitations({
      tenantId: 'tenant-a',
      runId: 'run-a',
      authorizationFilterMarker: 'principal-a',
      citations: [{
        sourceId: 'catalog:a',
        sourceRevision: '1',
      }],
    }, {
      list: async () => [{
        tenantId: 'tenant-a',
        runId: 'run-a',
        sourceId: 'catalog:a',
        sourceRevision: '1',
        sourceKind: 'catalog',
        stage: 'included',
        excluded: false,
        revoked: false,
        authorizationFilterMarker: 'principal-a',
        metadata: {},
        stageRevision: 3,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      }],
      transition,
    });
    expect(result.cited).toEqual([{
      sourceId: 'catalog:a',
      sourceRevision: '1',
      stageRevision: 4,
    }]);
    expect(transition).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'cited',
      expectedStageRevision: 3,
    }));
  });
});
