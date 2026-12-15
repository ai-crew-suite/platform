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
import { verifyDefinitionManifestDigest } from './canonical.js';
import { findInvalidJsonData } from './json.js';
import {
  DEFINITION_MANIFEST_VERSION,
  GRAPH_IR_VERSION,
  type DefinitionManifest,
  type DefinitionRef,
  type GraphEdge,
  type GraphNode,
  type PlatformDiagnostic,
} from './schema.js';

const NODE_TYPES = new Set([
  'step',
  'choice',
  'parallel_for_each',
  'approval',
  'external_signal',
  'checkpoint_milestone',
  'subflow',
]);

/**
 * Optional capability declarations understood by this validator.
 */
export interface GraphValidationOptions {
  /** Features that this validator has implemented for Graph IR V1. */
  readonly implementedFeatures?: readonly string[];
}

interface GraphNodeRecord {
  readonly id: string;
  readonly type: string;
  readonly record: UntrustedRecord;
  readonly path: string;
}

interface DfsFrame {
  readonly nodeId: string;
  nextEdgeIndex: number;
}

interface UntrustedRecord extends Record<string, unknown> {
  readonly approvalRef?: unknown;
  readonly boundedExit?: unknown;
  readonly branches?: unknown;
  readonly branchId?: unknown;
  readonly config?: unknown;
  readonly correlationKey?: unknown;
  readonly dataDigest?: unknown;
  readonly dataSchema?: unknown;
  readonly definitionId?: unknown;
  readonly definitionRef?: unknown;
  readonly edges?: unknown;
  readonly entryNodeId?: unknown;
  readonly errorPolicy?: unknown;
  readonly errorRoute?: unknown;
  readonly exitNodeId?: unknown;
  readonly extensions?: unknown;
  readonly features?: unknown;
  readonly graphIR?: unknown;
  readonly handlerRef?: unknown;
  readonly handlersDigest?: unknown;
  readonly hookCategories?: unknown;
  readonly id?: unknown;
  readonly inputJsonSchema?: unknown;
  readonly irVersion?: unknown;
  readonly itemPath?: unknown;
  readonly joinNodeId?: unknown;
  readonly kind?: unknown;
  readonly milestoneRef?: unknown;
  readonly manifestDigest?: unknown;
  readonly manifestVersion?: unknown;
  readonly maxIterations?: unknown;
  readonly name?: unknown;
  readonly nodes?: unknown;
  readonly otherwise?: unknown;
  readonly outputJsonSchema?: unknown;
  readonly promptContextSources?: unknown;
  readonly requiredCapabilities?: unknown;
  readonly responseSchema?: unknown;
  readonly revision?: unknown;
  readonly sourceNodeId?: unknown;
  readonly signalName?: unknown;
  readonly stateSchemaVersion?: unknown;
  readonly targetNodeId?: unknown;
  readonly timeoutMs?: unknown;
  readonly onTimeout?: unknown;
  readonly type?: unknown;
  readonly ui?: unknown;
  readonly uiBadge?: unknown;
  readonly unmatched?: unknown;
  readonly version?: unknown;
}

/**
 * Purely validates serialized Graph IR or a complete DefinitionManifest.
 * Findings use stable codes and JSON Pointer paths; no environment or service
 * state is consulted.
 */
export function validateGraphIR(
  input: unknown,
  options: GraphValidationOptions = {},
): PlatformDiagnostic[] {
  const invalidJson = findInvalidJsonData(input);
  if (invalidJson.length > 0) {
    return invalidJson;
  }

  if (!isRecord(input)) {
    return [diagnostic('INVALID_GRAPH_IR', 'Graph IR must be a JSON object.', '')];
  }

  if (Object.hasOwn(input, 'manifestVersion')) {
    return validateManifest(input, options);
  }

  return validateGraphRecord(input, options, '');
}

function validateManifest(
  value: UntrustedRecord,
  options: GraphValidationOptions,
): PlatformDiagnostic[] {
  const diagnostics: PlatformDiagnostic[] = [];

  if (value.manifestVersion !== DEFINITION_MANIFEST_VERSION) {
    diagnostics.push(
      diagnostic(
        'UNSUPPORTED_MANIFEST_VERSION',
        `Only manifestVersion ${DEFINITION_MANIFEST_VERSION} is supported.`,
        '/manifestVersion',
      ),
    );
  }

  requireString(value, 'definitionId', '/definitionId', diagnostics);
  requireString(value, 'revision', '/revision', diagnostics);
  requireString(value, 'manifestDigest', '/manifestDigest', diagnostics);
  requireString(value, 'handlersDigest', '/handlersDigest', diagnostics);
  requireRecord(value, 'inputJsonSchema', '/inputJsonSchema', diagnostics);
  requireRecord(value, 'ui', '/ui', diagnostics);
  requireStringArray(value, 'requiredCapabilities', '/requiredCapabilities', diagnostics);
  if (
    Array.isArray(value.requiredCapabilities) &&
    Array.isArray(value['optionalCapabilities'])
  ) {
    const required = new Set(value.requiredCapabilities);
    if (value['optionalCapabilities'].some(item => required.has(item))) {
      diagnostics.push(diagnostic(
        'CAPABILITY_PARTITION_OVERLAP',
        'Required and optional capabilities must be disjoint.',
        '/optionalCapabilities',
      ));
    }
  }
  if (value['optionalCapabilities'] !== undefined) {
    requireStringArray(value, 'optionalCapabilities', '/optionalCapabilities', diagnostics);
  }
  if (
    isRecord(value['agentDefinition']) &&
    Object.hasOwn(value['agentDefinition'], 'instructions')
  ) {
    diagnostics.push(diagnostic(
      'PROMPT_SECRECY_VIOLATION',
      'Raw instructions must not be present in inspection manifests.',
      '/agentDefinition/instructions',
    ));
  }

  if (!Array.isArray(value.extensions)) {
    diagnostics.push(
      diagnostic(
        'INVALID_MANIFEST_SHAPE',
        'Manifest extensions must be an array.',
        '/extensions',
      ),
    );
  } else {
    for (let index = 0; index < value.extensions.length; index += 1) {
      const extension = value.extensions[index];
      const extensionPath = `/extensions/${index}`;
      if (!isRecord(extension)) {
        diagnostics.push(
          diagnostic('INVALID_MANIFEST_SHAPE', 'Extension entries must be objects.', extensionPath),
        );
        continue;
      }
      if (typeof extension.name !== 'string' || extension.name.length === 0) {
        diagnostics.push(
          diagnostic(
            'INVALID_MANIFEST_SHAPE',
            'Extension name must be a non-empty string.',
            `${extensionPath}/name`,
          ),
        );
      }
      if (typeof extension.version !== 'string' || extension.version.length === 0) {
        diagnostics.push(
          diagnostic(
            'INVALID_MANIFEST_SHAPE',
            'Extension version must be a non-empty string.',
            `${extensionPath}/version`,
          ),
        );
      }
      const allowedHooks = new Set(['authoring', 'execution', 'events']);
      if (
        !Array.isArray(extension.hookCategories) ||
        !extension.hookCategories.every(
          category => typeof category === 'string' && allowedHooks.has(category),
        )
      ) {
        diagnostics.push(
          diagnostic(
            'INVALID_MANIFEST_SHAPE',
            'hookCategories must contain only authoring, execution, or events.',
            `${extensionPath}/hookCategories`,
          ),
        );
      }
      if (extension.uiBadge !== undefined && typeof extension.uiBadge !== 'string') {
        diagnostics.push(
          diagnostic(
            'INVALID_MANIFEST_SHAPE',
            'uiBadge must be a string when provided.',
            `${extensionPath}/uiBadge`,
          ),
        );
      }
    }
  }
  if (
    value.outputJsonSchema !== undefined &&
    !isRecord(value.outputJsonSchema)
  ) {
    diagnostics.push(
      diagnostic(
        'INVALID_MANIFEST_SHAPE',
        'outputJsonSchema must be an object when provided.',
        '/outputJsonSchema',
      ),
    );
  }
  if (
    typeof value.stateSchemaVersion !== 'number' ||
    !Number.isSafeInteger(value.stateSchemaVersion) ||
    value.stateSchemaVersion < 1
  ) {
    diagnostics.push(
      diagnostic(
        'INVALID_MANIFEST_SHAPE',
        'stateSchemaVersion must be a safe integer.',
        '/stateSchemaVersion',
      ),
    );
  }
  if (!Object.hasOwn(value, 'graphIR')) {
    diagnostics.push(
      diagnostic('INVALID_MANIFEST_SHAPE', 'Manifest graphIR is required.', '/graphIR'),
    );
  } else {
    diagnostics.push(...validateGraphRecord(value.graphIR, options, '/graphIR'));
  }

  if (isDefinitionManifest(value)) {
    if (!verifyDefinitionManifestDigest(value)) {
      diagnostics.push(
        diagnostic(
          'MANIFEST_DIGEST_MISMATCH',
          'manifestDigest does not match the canonical graph, schema, and extension content.',
          '/manifestDigest',
        ),
      );
    }
  }

  return diagnostics;
}

function isDefinitionManifest(
  value: UntrustedRecord,
): value is UntrustedRecord & DefinitionManifest {
  return (
    value.manifestVersion === DEFINITION_MANIFEST_VERSION &&
    typeof value.definitionId === 'string' &&
    typeof value.revision === 'string' &&
    typeof value.manifestDigest === 'string' &&
    typeof value.handlersDigest === 'string' &&
    isSerializedGraphIR(value.graphIR) &&
    isRecord(value.inputJsonSchema) &&
    (value.outputJsonSchema === undefined || isRecord(value.outputJsonSchema)) &&
    typeof value.stateSchemaVersion === 'number' &&
    Number.isSafeInteger(value.stateSchemaVersion) &&
    value.stateSchemaVersion >= 1 &&
    Array.isArray(value.requiredCapabilities) &&
    value.requiredCapabilities.every(item => typeof item === 'string') &&
    Array.isArray(value.extensions) &&
    value.extensions.every(isExtensionManifestEntry) &&
    (value.promptContextSources === undefined ||
      (Array.isArray(value.promptContextSources) &&
        value.promptContextSources.every(isPromptContextSource))) &&
    isRecord(value.ui)
  );
}

function isSerializedGraphIR(value: unknown): value is DefinitionManifest['graphIR'] {
  return (
    isRecord(value) &&
    value.irVersion === GRAPH_IR_VERSION &&
    typeof value.entryNodeId === 'string' &&
    Array.isArray(value.nodes) &&
    value.nodes.every(isGraphNodeValue) &&
    Array.isArray(value.edges) &&
    value.edges.every(isGraphEdgeValue) &&
    (value.features === undefined ||
      (Array.isArray(value.features) && value.features.every(item => typeof item === 'string')))
  );
}

function isGraphNodeValue(value: unknown): value is GraphNode {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.type !== 'string' ||
    !NODE_TYPES.has(value.type) ||
    (value.errorPolicy !== undefined &&
      value.errorPolicy !== 'fail' &&
      value.errorPolicy !== 'continue') ||
    (value.errorRoute !== undefined && typeof value.errorRoute !== 'string') ||
    (value.config !== undefined && !isRecord(value.config))
  ) {
    return false;
  }

  if (value.boundedExit !== undefined) {
    if (
      !isRecord(value.boundedExit) ||
      typeof value.boundedExit.maxIterations !== 'number' ||
      !Number.isSafeInteger(value.boundedExit.maxIterations) ||
      value.boundedExit.maxIterations <= 0 ||
      value.boundedExit.maxIterations > 50 ||
      typeof value.boundedExit.exitNodeId !== 'string'
    ) {
      return false;
    }
  }

  switch (value.type) {
    case 'step':
      return typeof value.handlerRef === 'string' &&
        (value.config === undefined ||
          value.config['promptContext'] === undefined ||
          isPromptContextSpec(value.config['promptContext']));
    case 'choice':
      return (
        value.unmatched === 'no_branch_matched' &&
        Array.isArray(value.branches) &&
        value.branches.every(
          branch =>
            isRecord(branch) &&
            branch.kind === 'exclusive' &&
            typeof branch.branchId === 'string' &&
            typeof branch.targetNodeId === 'string' &&
            Object.hasOwn(branch, 'predicate'),
        ) &&
        (value.otherwise === undefined ||
          (isRecord(value.otherwise) &&
            value.otherwise.kind === 'otherwise' &&
            typeof value.otherwise.targetNodeId === 'string'))
      );
    case 'parallel_for_each':
      return typeof value.itemPath === 'string' && typeof value.joinNodeId === 'string';
    case 'approval':
      return typeof value.approvalRef === 'string';
    case 'external_signal':
      return typeof value.signalName === 'string' &&
        typeof value.correlationKey === 'string' &&
        isRecord(value.responseSchema) &&
        typeof value.timeoutMs === 'number' &&
        Number.isSafeInteger(value.timeoutMs) &&
        value.timeoutMs > 0 &&
        typeof value.onTimeout === 'string' &&
        value.onTimeout.length > 0;
    case 'checkpoint_milestone':
      return typeof value.milestoneRef === 'string' &&
        typeof value.name === 'string' &&
        (value.dataDigest === undefined ||
          (typeof value.dataDigest === 'string' &&
            /^sha256:[0-9a-f]{64}$/.test(value.dataDigest))) &&
        (value.dataSchema === undefined || isRecord(value.dataSchema));
    case 'subflow':
      return isDefinitionRef(value.definitionRef);
  }

  return false;
}

function isGraphEdgeValue(value: unknown): value is GraphEdge {
  return (
    isRecord(value) &&
    typeof value.sourceNodeId === 'string' &&
    typeof value.targetNodeId === 'string' &&
    (value.kind === undefined || isGraphEdgeKind(value.kind))
  );
}

function isGraphEdgeKind(value: unknown): value is NonNullable<GraphEdge['kind']> {
  return (
    value === 'next' ||
    value === 'branch' ||
    value === 'otherwise' ||
    value === 'error' ||
    value === 'loop' ||
    value === 'exit'
  );
}

function isPromptContextSpec(value: unknown): boolean {
  return isRecord(value) &&
    Array.isArray(value['sources']) &&
    value['sources'].length > 0 &&
    value['sources'].every(isPromptContextSource) &&
    (value['totalBudgetChars'] === undefined ||
      (typeof value['totalBudgetChars'] === 'number' &&
        Number.isSafeInteger(value['totalBudgetChars']) &&
        value['totalBudgetChars'] > 0)) &&
    (value['requireCompleteEvidence'] === undefined ||
      typeof value['requireCompleteEvidence'] === 'boolean') &&
    (
      value['sources'].every(source =>
        (source.maxChars ?? 16_000) <=
          Number(value['totalBudgetChars'] ?? 32_000)
      )
    );
}

function isPromptContextSource(value: unknown): value is {
  readonly kind: 'catalog' | 'techdocs' | 'kubernetes';
  readonly sourceId: string;
  readonly maxChars?: number;
} {
  return isRecord(value) &&
    ['catalog', 'techdocs', 'kubernetes'].includes(String(value['kind'])) &&
    typeof value['sourceId'] === 'string' &&
    value['sourceId'].trim().length > 0 &&
    (value['sourceRevision'] === undefined ||
      (typeof value['sourceRevision'] === 'string' &&
        value['sourceRevision'].trim().length > 0)) &&
    (value['required'] === undefined || typeof value['required'] === 'boolean') &&
    (value['maxChars'] === undefined ||
      (typeof value['maxChars'] === 'number' &&
        Number.isSafeInteger(value['maxChars']) &&
        value['maxChars'] > 0)) &&
    (value['expectedAttachmentCount'] === undefined ||
      (typeof value['expectedAttachmentCount'] === 'number' &&
        Number.isSafeInteger(value['expectedAttachmentCount']) &&
        value['expectedAttachmentCount'] >= 0)) &&
    (value['ranges'] === undefined ||
      (Array.isArray(value['ranges']) &&
        value['ranges'].every(range =>
          isRecord(range) &&
          typeof range['start'] === 'number' &&
          Number.isSafeInteger(range['start']) &&
          range['start'] >= 0 &&
          typeof range['end'] === 'number' &&
          Number.isSafeInteger(range['end']) &&
          range['end'] > range['start']
        )));
}

function isExtensionManifestEntry(
  value: unknown,
): value is DefinitionManifest['extensions'][number] {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.version === 'string' &&
    Array.isArray(value.hookCategories) &&
    value.hookCategories.every(
      category =>
        category === 'authoring' ||
        category === 'execution' ||
        category === 'events',
    ) &&
    (value.uiBadge === undefined || typeof value.uiBadge === 'string')
  );
}

function validateGraphRecord(
  graph: unknown,
  options: GraphValidationOptions,
  pathPrefix: string,
): PlatformDiagnostic[] {
  if (!isRecord(graph)) {
    return [
      diagnostic('INVALID_GRAPH_IR', 'Graph IR must be a JSON object.', pathPrefix),
    ];
  }

  const diagnostics: PlatformDiagnostic[] = [];
  if (graph.irVersion !== GRAPH_IR_VERSION) {
    diagnostics.push(
      diagnostic(
        'UNSUPPORTED_IR_VERSION',
        `Only irVersion ${GRAPH_IR_VERSION} is supported.`,
        joinPath(pathPrefix, 'irVersion'),
      ),
    );
  }

  const entryNodeId =
    typeof graph.entryNodeId === 'string' ? graph.entryNodeId : undefined;
  if (entryNodeId === undefined) {
    diagnostics.push(
      diagnostic(
        'MISSING_ENTRY_NODE',
        'Graph IR must declare an entryNodeId.',
        joinPath(pathPrefix, 'entryNodeId'),
      ),
    );
  }

  const nodesValue = graph.nodes;
  if (!Array.isArray(nodesValue)) {
    diagnostics.push(
      diagnostic(
        'INVALID_GRAPH_IR',
        'Graph nodes must be an array.',
        joinPath(pathPrefix, 'nodes'),
      ),
    );
    return diagnostics;
  }
  if (nodesValue.length === 0) {
    diagnostics.push(
      diagnostic('EMPTY_GRAPH', 'Graph IR must contain at least one node.', joinPath(pathPrefix, 'nodes')),
    );
  }

  const nodeRecords: GraphNodeRecord[] = [];
  const nodeById = new Map<string, GraphNodeRecord>();
  for (let index = 0; index < nodesValue.length; index += 1) {
    const nodePath = joinPath(pathPrefix, `nodes/${index}`);
    const node = nodesValue[index];
    if (!isRecord(node)) {
      diagnostics.push(
        diagnostic('INVALID_GRAPH_NODE', 'Graph node must be an object.', nodePath),
      );
      continue;
    }

    if (typeof node.id !== 'string' || node.id.length === 0) {
      diagnostics.push(
        diagnostic('INVALID_GRAPH_NODE', 'Graph node id must be a non-empty string.', `${nodePath}/id`),
      );
      continue;
    }
    if (typeof node.type !== 'string') {
      diagnostics.push(
        diagnostic('INVALID_GRAPH_NODE', 'Graph node type must be a string.', `${nodePath}/type`),
      );
      continue;
    }
    if (!NODE_TYPES.has(node.type)) {
      diagnostics.push(
        diagnostic(
          'UNIMPLEMENTED_V1_FEATURE',
          `Node type "${node.type}" is not implemented in Graph IR V1.`,
          `${nodePath}/type`,
        ),
      );
    }

    const parsed: GraphNodeRecord = {
      id: node.id,
      type: node.type,
      record: node,
      path: nodePath,
    };
    nodeRecords.push(parsed);

    if (nodeById.has(parsed.id)) {
      diagnostics.push(
        diagnostic(
          'DUPLICATE_NODE_ID',
          `Node id "${parsed.id}" is declared more than once.`,
          `${nodePath}/id`,
        ),
      );
    } else {
      nodeById.set(parsed.id, parsed);
    }

    validateNodeFields(parsed, diagnostics);
  }

  const edgesValue = graph.edges;
  const edges: GraphEdge[] = [];
  const edgeOrigins = new Map<GraphEdge, string>();
  if (!Array.isArray(edgesValue)) {
    diagnostics.push(
      diagnostic(
        'INVALID_GRAPH_IR',
        'Graph edges must be an array.',
        joinPath(pathPrefix, 'edges'),
      ),
    );
  } else {
    for (let index = 0; index < edgesValue.length; index += 1) {
      const edgePath = joinPath(pathPrefix, `edges/${index}`);
      const edge = edgesValue[index];
      if (!isRecord(edge)) {
        diagnostics.push(
          diagnostic('INVALID_GRAPH_EDGE', 'Graph edge must be an object.', edgePath),
        );
        continue;
      }

      const sourceNodeId = edge.sourceNodeId;
      const targetNodeId = edge.targetNodeId;
      if (typeof sourceNodeId !== 'string' || !nodeById.has(sourceNodeId)) {
        diagnostics.push(
          diagnostic(
            'DANGLING_EDGE',
            'Edge source must resolve to a declared graph node.',
            `${edgePath}/sourceNodeId`,
          ),
        );
      }
      if (typeof targetNodeId !== 'string' || !nodeById.has(targetNodeId)) {
        diagnostics.push(
          diagnostic(
            'DANGLING_EDGE',
            'Edge target must resolve to a declared graph node.',
            `${edgePath}/targetNodeId`,
          ),
        );
      }
      if (
        edge.kind !== undefined &&
        edge.kind !== 'next' &&
        edge.kind !== 'branch' &&
        edge.kind !== 'otherwise' &&
        edge.kind !== 'error' &&
        edge.kind !== 'loop' &&
        edge.kind !== 'exit'
      ) {
        diagnostics.push(
          diagnostic(
            'UNIMPLEMENTED_V1_FEATURE',
            'Graph edge kind is not implemented in Graph IR V1.',
            `${edgePath}/kind`,
          ),
        );
      }
      if (typeof sourceNodeId === 'string' && typeof targetNodeId === 'string') {
        const kind = isGraphEdgeKind(edge.kind) ? edge.kind : undefined;
        const parsedEdge: GraphEdge = {
          sourceNodeId,
          targetNodeId,
          ...(kind === undefined ? {} : { kind }),
        };
        edges.push(parsedEdge);
        edgeOrigins.set(parsedEdge, edgePath);
      }
    }

  }

  validateNodeRoutes(nodeRecords, edges, nodeById, diagnostics);
  validateFeatures(graph, options, pathPrefix, diagnostics);

  if (entryNodeId !== undefined && !nodeById.has(entryNodeId)) {
    diagnostics.push(
      diagnostic(
        'MISSING_ENTRY_NODE',
        `Entry node "${entryNodeId}" is not declared in nodes.`,
        joinPath(pathPrefix, 'entryNodeId'),
      ),
    );
  }

  if (entryNodeId !== undefined && nodeById.has(entryNodeId)) {
    validateReachability(entryNodeId, nodeRecords, edges, diagnostics);
  }
  validateCycles(nodeRecords, edges, edgeOrigins, pathPrefix, diagnostics);

  return diagnostics;
}

function validateNodeFields(
  node: GraphNodeRecord,
  diagnostics: PlatformDiagnostic[],
): void {
  const { record, path, id, type } = node;

  if (type === 'choice') {
    if (record.unmatched !== 'no_branch_matched') {
      diagnostics.push(
        diagnostic(
          'UNIMPLEMENTED_V1_FEATURE',
          'Exclusive choice unmatched behavior must be "no_branch_matched".',
          `${path}/unmatched`,
        ),
      );
    }
    if (!Array.isArray(record.branches)) {
      diagnostics.push(
        diagnostic('INVALID_CHOICE', 'Choice branches must be an array.', `${path}/branches`),
      );
    } else {
      const branchIds = new Set<string>();
      for (let index = 0; index < record.branches.length; index += 1) {
        const branch = record.branches[index];
        const branchPath = `${path}/branches/${index}`;
        if (!isRecord(branch) || branch.kind !== 'exclusive') {
          diagnostics.push(
            diagnostic(
              'UNIMPLEMENTED_V1_FEATURE',
              'Choice branches must use the exclusive branch descriptor.',
              branchPath,
            ),
          );
          continue;
        }
        if (typeof branch.branchId !== 'string' || branch.branchId.length === 0) {
          diagnostics.push(
            diagnostic(
              'INVALID_CHOICE',
              'Exclusive branch branchId must be a non-empty string.',
              `${branchPath}/branchId`,
            ),
          );
        } else if (branchIds.has(branch.branchId)) {
          diagnostics.push(
            diagnostic(
              'DUPLICATE_BRANCH_ID',
              `Branch id "${branch.branchId}" is declared more than once.`,
              `${branchPath}/branchId`,
            ),
          );
        } else {
          branchIds.add(branch.branchId);
        }
        if (typeof branch.targetNodeId !== 'string') {
          diagnostics.push(
            diagnostic(
              'INVALID_CHOICE',
              'Exclusive branch targetNodeId must be a string.',
              `${branchPath}/targetNodeId`,
            ),
          );
        }
        if (!Object.hasOwn(branch, 'predicate')) {
          diagnostics.push(
            diagnostic(
              'INVALID_CHOICE',
              'Exclusive branches must declare a serializable predicate.',
              `${branchPath}/predicate`,
            ),
          );
        }
      }
    }

    if (record.otherwise !== undefined) {
      if (!isRecord(record.otherwise) || record.otherwise.kind !== 'otherwise') {
        diagnostics.push(
          diagnostic(
            'UNIMPLEMENTED_V1_FEATURE',
            'The explicit default route must use the otherwise descriptor.',
            `${path}/otherwise`,
          ),
        );
      } else if (typeof record.otherwise.targetNodeId !== 'string') {
        diagnostics.push(
          diagnostic(
            'INVALID_CHOICE',
            'Otherwise targetNodeId must be a string.',
            `${path}/otherwise/targetNodeId`,
          ),
        );
      }
    }
  }

  if (type === 'step' && (typeof record.handlerRef !== 'string' || record.handlerRef.length === 0)) {
    diagnostics.push(
      diagnostic('INVALID_GRAPH_NODE', 'Step handlerRef must be a non-empty string.', `${path}/handlerRef`),
    );
  }
  if (type === 'parallel_for_each') {
    if (typeof record.itemPath !== 'string' || typeof record.joinNodeId !== 'string') {
      diagnostics.push(
        diagnostic(
          'INVALID_GRAPH_NODE',
          'parallel_for_each requires itemPath and joinNodeId strings.',
          path,
        ),
      );
    }
  }
  if (type === 'approval' && typeof record.approvalRef !== 'string') {
    diagnostics.push(
      diagnostic('INVALID_GRAPH_NODE', 'Approval nodes require approvalRef.', `${path}/approvalRef`),
    );
  }
  if (type === 'subflow' && !isDefinitionRef(record.definitionRef)) {
    diagnostics.push(
      diagnostic('INVALID_GRAPH_NODE', 'Subflow nodes require a DefinitionRef.', `${path}/definitionRef`),
    );
  }

  if (record.errorPolicy !== undefined && record.errorPolicy !== 'fail' && record.errorPolicy !== 'continue') {
    diagnostics.push(
      diagnostic(
        'UNIMPLEMENTED_V1_FEATURE',
        'errorPolicy must be "fail" or "continue".',
        `${path}/errorPolicy`,
      ),
    );
  }
  if (record.boundedExit !== undefined) {
    if (!isRecord(record.boundedExit)) {
      diagnostics.push(
        diagnostic('INVALID_BOUNDED_EXIT', 'boundedExit must be an object.', `${path}/boundedExit`),
      );
    } else if (
      typeof record.boundedExit.maxIterations !== 'number' ||
      !Number.isSafeInteger(record.boundedExit.maxIterations) ||
      record.boundedExit.maxIterations <= 0 ||
      record.boundedExit.maxIterations > 50 ||
      typeof record.boundedExit.exitNodeId !== 'string'
    ) {
      diagnostics.push(
        diagnostic(
          'INVALID_BOUNDED_EXIT',
          'boundedExit requires a positive safe maxIterations and an exitNodeId.',
          `${path}/boundedExit`,
        ),
      );
    }
  }

  if (type === 'choice' && record.errorPolicy === 'continue' && typeof record.errorRoute !== 'string') {
    diagnostics.push(
      diagnostic(
        'CHOICE_CONTINUE_REQUIRES_ERROR_ROUTE',
        `Exclusive choice "${id}" cannot continue without an explicit error route.`,
        `${path}/errorRoute`,
      ),
    );
  }
}

function validateNodeRoutes(
  nodes: readonly GraphNodeRecord[],
  edges: readonly GraphEdge[],
  nodeById: ReadonlyMap<string, GraphNodeRecord>,
  diagnostics: PlatformDiagnostic[],
): void {
  for (const node of nodes) {
    const { record, path, id, type } = node;
    if (type === 'choice' && Array.isArray(record.branches)) {
      for (let index = 0; index < record.branches.length; index += 1) {
        const branch = record.branches[index];
        if (isRecord(branch) && typeof branch.targetNodeId === 'string') {
          if (!nodeById.has(branch.targetNodeId)) {
            diagnostics.push(
              diagnostic(
                'DANGLING_ROUTE',
                'Exclusive choice branch target must resolve to a declared graph node.',
                `${path}/branches/${index}/targetNodeId`,
              ),
            );
          } else if (
            !edges.some(
              edge =>
                edge.sourceNodeId === id &&
                edge.targetNodeId === branch.targetNodeId &&
                edge.kind === 'branch',
            )
          ) {
            diagnostics.push(
              diagnostic(
                'MISSING_CHOICE_EDGE',
                'Each exclusive branch must have a matching explicit branch edge.',
                `${path}/branches/${index}/targetNodeId`,
              ),
            );
          }
        }
      }
      const otherwiseDescriptor = record.otherwise;
      if (
        isRecord(otherwiseDescriptor) &&
        typeof otherwiseDescriptor.targetNodeId === 'string'
      ) {
        const otherwiseTargetNodeId = otherwiseDescriptor.targetNodeId;
        if (!nodeById.has(otherwiseTargetNodeId)) {
          diagnostics.push(
            diagnostic(
              'DANGLING_ROUTE',
              'Otherwise target must resolve to a declared graph node.',
              `${path}/otherwise/targetNodeId`,
            ),
          );
        } else if (
          !edges.some(
            edge =>
              edge.sourceNodeId === id &&
              edge.targetNodeId === otherwiseTargetNodeId &&
              edge.kind === 'otherwise',
          )
        ) {
          diagnostics.push(
            diagnostic(
              'MISSING_CHOICE_EDGE',
              'The explicit otherwise route must have a matching otherwise edge.',
              `${path}/otherwise/targetNodeId`,
            ),
          );
        }
      }
    }

    if (type === 'parallel_for_each' && typeof record.joinNodeId === 'string') {
      if (!nodeById.has(record.joinNodeId)) {
        diagnostics.push(
          diagnostic(
            'DANGLING_ROUTE',
            'Parallel join target must resolve to a declared graph node.',
            `${path}/joinNodeId`,
          ),
        );
      } else if (
        !edges.some(
          edge =>
            edge.sourceNodeId === id &&
            edge.targetNodeId === record.joinNodeId &&
            edge.kind === 'next',
        )
      ) {
        diagnostics.push(
          diagnostic(
            'MISSING_PARALLEL_JOIN_EDGE',
            'parallel_for_each requires an explicit next edge to its join node.',
            `${path}/joinNodeId`,
          ),
        );
      }
    }
    if (record.boundedExit !== undefined && isRecord(record.boundedExit)) {
      const exitNodeId = record.boundedExit.exitNodeId;
      if (typeof exitNodeId === 'string' && !nodeById.has(exitNodeId)) {
        diagnostics.push(
          diagnostic(
            'DANGLING_ROUTE',
            'Bounded exit target must resolve to a declared graph node.',
            `${path}/boundedExit/exitNodeId`,
          ),
        );
      }
      const hasExitEdge =
        typeof exitNodeId === 'string' &&
        edges.some(
          edge =>
            edge.sourceNodeId === id &&
            edge.targetNodeId === exitNodeId &&
            edge.kind === 'exit',
        );
      if (
        typeof exitNodeId === 'string' &&
        nodeById.has(exitNodeId) &&
        !hasExitEdge
      ) {
        diagnostics.push(
          diagnostic(
            'INVALID_BOUNDED_EXIT',
            'boundedExit requires a matching explicit exit edge.',
            `${path}/boundedExit/exitNodeId`,
          ),
        );
      }
    }

    if (type === 'choice' && record.errorPolicy === 'continue') {
      const errorRoute = record.errorRoute;
      const explicitEdge =
        typeof errorRoute === 'string' &&
        edges.some(
          edge =>
            edge.sourceNodeId === id &&
            edge.targetNodeId === errorRoute &&
            edge.kind === 'error',
        );
      if (!explicitEdge) {
        diagnostics.push(
          diagnostic(
            'CHOICE_CONTINUE_REQUIRES_ERROR_ROUTE',
            'Continuing after an exclusive choice error requires a declared error route and matching error edge.',
            `${path}/errorRoute`,
          ),
        );
      }
    }
  }
}

function validateFeatures(
  graph: UntrustedRecord,
  options: GraphValidationOptions,
  pathPrefix: string,
  diagnostics: PlatformDiagnostic[],
): void {
  if (graph.features === undefined) {
    return;
  }
  if (!Array.isArray(graph.features)) {
    diagnostics.push(
      diagnostic('INVALID_GRAPH_IR', 'features must be an array of feature names.', joinPath(pathPrefix, 'features')),
    );
    return;
  }

  const implemented = new Set(options.implementedFeatures ?? []);
  for (let index = 0; index < graph.features.length; index += 1) {
    const feature = graph.features[index];
    if (typeof feature !== 'string' || !implemented.has(feature)) {
      diagnostics.push(
        diagnostic(
          'UNIMPLEMENTED_V1_FEATURE',
          `Graph IR V1 feature "${String(feature)}" is not implemented.`,
          joinPath(pathPrefix, `features/${index}`),
        ),
      );
    }
  }
}

function validateReachability(
  entryNodeId: string,
  nodes: readonly GraphNodeRecord[],
  edges: readonly GraphEdge[],
  diagnostics: PlatformDiagnostic[],
): void {
  const outgoing = buildOutgoingEdges(edges);
  const reachable = new Set<string>([entryNodeId]);
  const pending = [entryNodeId];

  while (pending.length > 0) {
    const nodeId = pending.pop();
    if (nodeId === undefined) {
      continue;
    }
    for (const edge of outgoing.get(nodeId) ?? []) {
      if (!reachable.has(edge.targetNodeId)) {
        reachable.add(edge.targetNodeId);
        pending.push(edge.targetNodeId);
      }
    }
  }

  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      diagnostics.push(
        diagnostic(
          'UNREACHABLE_NODE',
          `Node "${node.id}" cannot be reached from the entry node.`,
          node.path,
        ),
      );
    }
  }
}

function validateCycles(
  nodes: readonly GraphNodeRecord[],
  edges: readonly GraphEdge[],
  edgeOrigins: ReadonlyMap<GraphEdge, string>,
  pathPrefix: string,
  diagnostics: PlatformDiagnostic[],
): void {
  const outgoing = buildOutgoingEdges(edges);
  const state = new Map<string, 0 | 1 | 2>();
  const stackPositions = new Map<string, number>();
  const visitedRoots = new Set<string>();

  for (const root of nodes) {
    if (visitedRoots.has(root.id)) {
      continue;
    }

    const nodeStack = [root.id];
    const frames: DfsFrame[] = [{ nodeId: root.id, nextEdgeIndex: 0 }];
    state.set(root.id, 1);
    stackPositions.set(root.id, 0);

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const outgoingEdges = outgoing.get(frame.nodeId) ?? [];
      if (frame.nextEdgeIndex >= outgoingEdges.length) {
        frames.pop();
        nodeStack.pop();
        stackPositions.delete(frame.nodeId);
        state.set(frame.nodeId, 2);
        visitedRoots.add(frame.nodeId);
        continue;
      }

      const edge = outgoingEdges[frame.nextEdgeIndex]!;
      frame.nextEdgeIndex += 1;
      const targetState = state.get(edge.targetNodeId) ?? 0;
      if (targetState === 0) {
        state.set(edge.targetNodeId, 1);
        stackPositions.set(edge.targetNodeId, nodeStack.length);
        nodeStack.push(edge.targetNodeId);
        frames.push({ nodeId: edge.targetNodeId, nextEdgeIndex: 0 });
        continue;
      }
      if (targetState !== 1) {
        continue;
      }

      const cycleStart = stackPositions.get(edge.targetNodeId);
      if (cycleStart === undefined) {
        continue;
      }
      const cycleIds = nodeStack.slice(cycleStart);
      const cycle = new Set(cycleIds);
      if (!hasBoundedExit(cycle, cycleIds, outgoing, nodes)) {
        diagnostics.push(
          diagnostic(
            'UNGUARDED_CYCLE',
            'Every cycle requires a positive iteration bound and an explicit exit edge.',
            edgeOrigins.get(edge) ?? joinPath(pathPrefix, 'edges'),
          ),
        );
      }
    }
  }
}

function hasBoundedExit(
  cycle: ReadonlySet<string>,
  cycleIds: readonly string[],
  outgoing: ReadonlyMap<string, readonly GraphEdge[]>,
  nodes: readonly GraphNodeRecord[],
): boolean {
  for (const nodeId of cycleIds) {
    const node = nodes.find(candidate => candidate.id === nodeId);
    const boundedExit = node?.record.boundedExit;
    if (
      !isRecord(boundedExit) ||
      typeof boundedExit.maxIterations !== 'number' ||
      !Number.isSafeInteger(boundedExit.maxIterations) ||
      boundedExit.maxIterations <= 0 ||
      boundedExit.maxIterations > 50 ||
      typeof boundedExit.exitNodeId !== 'string' ||
      cycle.has(boundedExit.exitNodeId)
    ) {
      continue;
    }
    if (
      (outgoing.get(nodeId) ?? []).some(
        edge => edge.kind === 'exit' && edge.targetNodeId === boundedExit.exitNodeId,
      )
    ) {
      return true;
    }
  }
  return false;
}

function buildOutgoingEdges(edges: readonly GraphEdge[]): Map<string, GraphEdge[]> {
  const outgoing = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const from = outgoing.get(edge.sourceNodeId) ?? [];
    from.push(edge);
    outgoing.set(edge.sourceNodeId, from);
  }
  return outgoing;
}

function requireString(
  value: Record<string, unknown>,
  key: string,
  path: string,
  diagnostics: PlatformDiagnostic[],
): void {
  if (typeof value[key] !== 'string' || value[key] === '') {
    diagnostics.push(
      diagnostic('INVALID_MANIFEST_SHAPE', `${key} must be a non-empty string.`, path),
    );
  }
}

function requireRecord(
  value: Record<string, unknown>,
  key: string,
  path: string,
  diagnostics: PlatformDiagnostic[],
): void {
  if (!isRecord(value[key])) {
    diagnostics.push(diagnostic('INVALID_MANIFEST_SHAPE', `${key} must be an object.`, path));
  }
}

function requireStringArray(
  value: Record<string, unknown>,
  key: string,
  path: string,
  diagnostics: PlatformDiagnostic[],
): void {
  if (!Array.isArray(value[key]) || !value[key].every(item => typeof item === 'string')) {
    diagnostics.push(
      diagnostic('INVALID_MANIFEST_SHAPE', `${key} must be an array of strings.`, path),
    );
  }
}

function isRecord(value: unknown): value is UntrustedRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDefinitionRef(value: unknown): value is DefinitionRef {
  return (
    isRecord(value) &&
    typeof value.definitionId === 'string' &&
    typeof value.manifestDigest === 'string' &&
    typeof value.handlersDigest === 'string'
  );
}

function diagnostic(
  code: string,
  message: string,
  path: string,
): PlatformDiagnostic {
  return { code, message, path };
}

function joinPath(prefix: string, suffix: string): string {
  const normalizedSuffix = suffix.startsWith('/') ? suffix.slice(1) : suffix;
  return `${prefix}/${normalizedSuffix}`;
}
