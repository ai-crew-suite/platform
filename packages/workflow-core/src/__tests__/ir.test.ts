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
import { createHash } from 'node:crypto';
import {
  canonicalJsonStringify,
  computeManifestDigest,
  definitionRefFromManifest,
  validateGraphIR,
  verifyDefinitionManifestDigest,
} from '../index.js';
import type {
  DefinitionManifest,
  ExtensionManifestEntry,
  SerializedGraphIR,
} from '../index.js';

const extension: ExtensionManifestEntry = {
  name: 'policy-check',
  version: '1.0.0',
  hookCategories: ['authoring'],
};

function createGraph(): SerializedGraphIR {
  return {
    irVersion: 1,
    entryNodeId: 'start',
    nodes: [{ id: 'start', type: 'step', handlerRef: 'handler:start' }],
    edges: [],
  };
}

function createManifest(
  overrides: Partial<DefinitionManifest> = {},
): DefinitionManifest {
  const manifestContent = {
    graphIR: overrides.graphIR ?? createGraph(),
    inputJsonSchema: overrides.inputJsonSchema ?? { type: 'object' as const },
    ...(overrides.outputJsonSchema === undefined
      ? {}
      : { outputJsonSchema: overrides.outputJsonSchema }),
    extensions: overrides.extensions ?? [extension],
  };

  return {
    manifestVersion: 1,
    definitionId: 'definition:sample',
    revision: '1',
    manifestDigest: computeManifestDigest(manifestContent),
    handlersDigest: 'a'.repeat(64),
    graphIR: manifestContent.graphIR,
    inputJsonSchema: manifestContent.inputJsonSchema,
    ...(manifestContent.outputJsonSchema === undefined
      ? {}
      : { outputJsonSchema: manifestContent.outputJsonSchema }),
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    extensions: manifestContent.extensions,
    ui: {},
    ...overrides,
  };
}

function diagnosticCodes(value: unknown): string[] {
  return validateGraphIR(value).map(diagnostic => diagnostic.code);
}

describe('canonical Graph IR and manifest identity', () => {
  it('serializes object keys deterministically and hashes stable definition content', () => {
    const first = createManifest();
    const reordered = createManifest({
      graphIR: {
        edges: [],
        nodes: [{ handlerRef: 'handler:start', type: 'step', id: 'start' }],
        entryNodeId: 'start',
        irVersion: 1,
      },
      extensions: [
        {
          hookCategories: ['authoring'],
          version: '1.0.0',
          name: 'policy-check',
        },
      ],
    });

    expect(
      canonicalJsonStringify({ z: 1, a: { y: true, x: null } }),
    ).toBe('{"a":{"x":null,"y":true},"z":1}');
    expect(canonicalJsonStringify(first)).toBe(canonicalJsonStringify(reordered));
    expect(first.manifestDigest).toBe(reordered.manifestDigest);
    expect(verifyDefinitionManifestDigest(first)).toBe(true);
    expect(first.manifestDigest).toBe(
      createHash('sha256')
        .update(
          canonicalJsonStringify({
            graphIR: first.graphIR,
            inputJsonSchema: first.inputJsonSchema,
            extensions: first.extensions,
          }),
        )
        .digest('hex'),
    );
  });

  it('mints a distinct identity when handlers, extension versions, or graph structure change', () => {
    const base = createManifest();
    const changedHandlers = createManifest({
      handlersDigest: 'b'.repeat(64),
    });
    const changedExtension = createManifest({
      extensions: [{ ...extension, version: '1.0.1' }],
    });
    const changedGraph = createManifest({
      graphIR: {
        ...createGraph(),
        nodes: [
          { id: 'start', type: 'step', handlerRef: 'handler:start' },
          { id: 'finish', type: 'step', handlerRef: 'handler:finish' },
        ],
        edges: [{ sourceNodeId: 'start', targetNodeId: 'finish', kind: 'next' }],
      },
    });

    expect(definitionRefFromManifest(changedHandlers)).not.toEqual(
      definitionRefFromManifest(base),
    );
    expect(changedHandlers.manifestDigest).toBe(base.manifestDigest);
    expect(changedHandlers.handlersDigest).not.toBe(base.handlersDigest);
    expect(changedExtension.manifestDigest).not.toBe(base.manifestDigest);
    expect(changedGraph.manifestDigest).not.toBe(base.manifestDigest);
  });

  it('rejects prototype keys and non-serializable values before canonicalization', () => {
    const withPrototypeKey: unknown = JSON.parse(
      '{"irVersion":1,"entryNodeId":"start","nodes":[{"id":"start","type":"step","handlerRef":"h","config":{"constructor":{"polluted":true}}}],"edges":[]}',
    );
    expect(diagnosticCodes(withPrototypeKey)).toContain('PROTOTYPE_KEY_REJECTED');
    expect(() => canonicalJsonStringify(withPrototypeKey)).toThrow(
      'PROTOTYPE_KEY_REJECTED',
    );

    const withFunction = {
      ...createGraph(),
      nodes: [
        {
          id: 'start',
          type: 'step',
          handlerRef: 'handler:start',
          config: { callback: () => undefined },
        },
      ],
    };
    expect(diagnosticCodes(withFunction)).toContain('NON_SERIALIZABLE_VALUE');
  });

  it('rejects deeply nested prototype keys with an iterative pre-parse walk', () => {
    const root: Record<string, unknown> = {};
    let cursor = root;
    for (let depth = 0; depth < 10_000; depth += 1) {
      const child: Record<string, unknown> = {};
      cursor.child = child;
      cursor = child;
    }
    Object.defineProperty(cursor, 'prototype', {
      value: true,
      enumerable: true,
    });

    expect(diagnosticCodes(root)).toContain('PROTOTYPE_KEY_REJECTED');
  });

  it('rejects invalid versions and undeclared V1 features', () => {
    expect(
      diagnosticCodes({ ...createGraph(), irVersion: 2 }),
    ).toContain('UNSUPPORTED_IR_VERSION');
    expect(
      diagnosticCodes({ ...createGraph(), features: ['streaming'] }),
    ).toContain('UNIMPLEMENTED_V1_FEATURE');
  });

  it('rejects duplicate nodes, dangling edges, and unreachable nodes', () => {
    const duplicate = {
      ...createGraph(),
      nodes: [
        { id: 'start', type: 'step', handlerRef: 'a' },
        { id: 'start', type: 'step', handlerRef: 'b' },
      ],
    };
    expect(diagnosticCodes(duplicate)).toContain('DUPLICATE_NODE_ID');

    const dangling = {
      ...createGraph(),
      edges: [{ sourceNodeId: 'missing', targetNodeId: 'start' }],
    };
    expect(diagnosticCodes(dangling)).toContain('DANGLING_EDGE');

    const unreachable = {
      ...createGraph(),
      nodes: [
        { id: 'start', type: 'step', handlerRef: 'a' },
        { id: 'orphan', type: 'step', handlerRef: 'b' },
      ],
    };
    expect(diagnosticCodes(unreachable)).toContain('UNREACHABLE_NODE');
  });

  it('rejects unguarded cycles and accepts cycles with a bounded explicit exit', () => {
    const unguarded = {
      irVersion: 1,
      entryNodeId: 'start',
      nodes: [
        { id: 'start', type: 'step', handlerRef: 'a' },
        { id: 'loop', type: 'step', handlerRef: 'b' },
      ],
      edges: [
        { sourceNodeId: 'start', targetNodeId: 'loop' },
        { sourceNodeId: 'loop', targetNodeId: 'start', kind: 'loop' },
      ],
    };
    expect(diagnosticCodes(unguarded)).toContain('UNGUARDED_CYCLE');

    const bounded = {
      irVersion: 1,
      entryNodeId: 'start',
      nodes: [
        { id: 'start', type: 'step', handlerRef: 'a' },
        {
          id: 'loop',
          type: 'step',
          handlerRef: 'b',
          boundedExit: { maxIterations: 3, exitNodeId: 'done' },
        },
        { id: 'done', type: 'step', handlerRef: 'c' },
      ],
      edges: [
        { sourceNodeId: 'start', targetNodeId: 'loop' },
        { sourceNodeId: 'loop', targetNodeId: 'start', kind: 'loop' },
        { sourceNodeId: 'loop', targetNodeId: 'done', kind: 'exit' },
      ],
    };
    expect(validateGraphIR(bounded)).toEqual([]);
  });

  it('requires explicit exclusive-choice unmatched and error-route behavior', () => {
    const choice = {
      irVersion: 1,
      entryNodeId: 'route',
      nodes: [
        {
          id: 'route',
          type: 'choice',
          branches: [],
          unmatched: 'no_branch_matched',
          errorPolicy: 'continue',
        },
      ],
      edges: [],
    };
    expect(diagnosticCodes(choice)).toContain(
      'CHOICE_CONTINUE_REQUIRES_ERROR_ROUTE',
    );
  });

  it('rejects stale manifest digests', () => {
    const manifest = createManifest({
      graphIR: {
        ...createGraph(),
        nodes: [{ id: 'start', type: 'step', handlerRef: 'changed' }],
      },
    });
    const staleManifest = {
      ...manifest,
      graphIR: createGraph(),
    };

    expect(verifyDefinitionManifestDigest(staleManifest)).toBe(false);
    expect(diagnosticCodes(staleManifest)).toContain('MANIFEST_DIGEST_MISMATCH');
  });
});
