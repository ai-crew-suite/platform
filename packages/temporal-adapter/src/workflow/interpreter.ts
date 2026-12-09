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
import {
  continueAsNew,
  proxyActivities,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  ChoiceNode,
  DefinitionManifest,
  DefinitionRef,
  GraphNode,
  ParallelForEachNode,
  RunIdentity,
} from '@ai-crew-suite/workflow-core';
import { DEFAULT_NODE_ACTIVITY_PROFILES } from '../activities/profile.js';

/** Workflow input containing only serializable, secret-free data. */
export interface ExecuteGraphWorkflowInput {
  readonly runId: string;
  readonly identity: RunIdentity;
  readonly definitionRef: DefinitionRef;
  readonly args: readonly unknown[];
  readonly manifests?: readonly DefinitionManifest[];
  readonly continuation?: GraphExecutionContinuation;
}

/** Replay-safe interpreter cursor carried through proactive history rollover. */
export interface GraphExecutionContinuation {
  readonly currentNodeId: string;
  readonly state: unknown;
  readonly visits: number;
  readonly loopIterations: readonly (readonly [string, number])[];
  readonly operationOrdinals: readonly (readonly [string, number])[];
  readonly parallelResults: readonly (readonly [string, readonly unknown[]])[];
}

/** Serializable request for one pinned handler invocation. */
export interface ExecuteStepActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly handlersDigest: string;
  readonly nodeId: string;
  readonly handlerRef?: string;
  readonly operationRef: string;
  readonly identity: RunIdentity;
  readonly args: unknown;
  readonly activityArgs?: readonly unknown[];
}

/** Serializable request for one author-owned choice predicate. */
export interface EvaluateChoiceActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly handlersDigest: string;
  readonly nodeId: string;
  readonly branchId: string;
  readonly handlerRef: string;
  readonly operationRef: string;
  readonly identity: RunIdentity;
  readonly state: unknown;
}

interface InterpreterActivities {
  executeStepActivity(input: ExecuteStepActivityInput): Promise<unknown>;
  evaluateChoiceActivity(input: EvaluateChoiceActivityInput): Promise<boolean>;
}

const lightActivities = proxyActivities<InterpreterActivities>({
  taskQueue: DEFAULT_NODE_ACTIVITY_PROFILES.light.taskQueue,
  startToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.light.startToCloseTimeoutMs,
  scheduleToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.light.scheduleToCloseTimeoutMs,
  heartbeatTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.light.heartbeatTimeoutMs,
  retry: {
    maximumAttempts: DEFAULT_NODE_ACTIVITY_PROFILES.light.maximumAttempts,
    backoffCoefficient: DEFAULT_NODE_ACTIVITY_PROFILES.light.backoffCoefficient,
    maximumInterval: DEFAULT_NODE_ACTIVITY_PROFILES.light.maximumIntervalMs,
  },
});
const capabilityActivities = proxyActivities<InterpreterActivities>({
  taskQueue: DEFAULT_NODE_ACTIVITY_PROFILES.capability.taskQueue,
  startToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.capability.startToCloseTimeoutMs,
  scheduleToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.capability.scheduleToCloseTimeoutMs,
  heartbeatTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.capability.heartbeatTimeoutMs,
  retry: {
    maximumAttempts: DEFAULT_NODE_ACTIVITY_PROFILES.capability.maximumAttempts,
    backoffCoefficient: DEFAULT_NODE_ACTIVITY_PROFILES.capability.backoffCoefficient,
    maximumInterval: DEFAULT_NODE_ACTIVITY_PROFILES.capability.maximumIntervalMs,
  },
});
const reasoningActivities = proxyActivities<InterpreterActivities>({
  taskQueue: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.taskQueue,
  startToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.startToCloseTimeoutMs,
  scheduleToCloseTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.scheduleToCloseTimeoutMs,
  heartbeatTimeout: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.heartbeatTimeoutMs,
  retry: {
    maximumAttempts: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.maximumAttempts,
    backoffCoefficient: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.backoffCoefficient,
    maximumInterval: DEFAULT_NODE_ACTIVITY_PROFILES.reasoning.maximumIntervalMs,
  },
});

function activitiesFor(kind: unknown): InterpreterActivities {
  if (kind === 'capability') return capabilityActivities;
  if (kind === 'reasoning') return reasoningActivities;
  return lightActivities;
}

const bundledManifests = new Map<string, DefinitionManifest>();
const MAX_LOOP_ITERATIONS = 50;
const HISTORY_ROLLOVER_BYTES = 8 * 1024 * 1024;
const HISTORY_ROLLOVER_EVENTS = 8_000;

/** Registers data-only manifests in the workflow bundle; never performs I/O. */
export function registerWorkflowManifest(manifest: DefinitionManifest): void {
  bundledManifests.set(
    `${manifest.definitionId}:${manifest.manifestDigest}:${manifest.handlersDigest}`,
    manifest,
  );
}

/**
 * Resolves a JSON Pointer against workflow state without invoking author code.
 *
 * @throws {TypeError} When the path is invalid or does not resolve.
 */
function resolveItemPath(state: unknown, path: string): readonly unknown[] {
  if (!path.startsWith('/')) {
    throw new TypeError('PARALLEL_ITEM_PATH_MUST_BE_JSON_POINTER');
  }
  const value = path
    .slice(1)
    .split('/')
    .map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<unknown>((current, key) => {
      if (current === null || typeof current !== 'object') {
        return undefined;
      }
      return (current as Record<string, unknown>)[key];
    }, state);
  if (!Array.isArray(value)) {
    throw new TypeError('PARALLEL_ITEM_PATH_MUST_RESOLVE_TO_ARRAY');
  }
  return value;
}

function getLimit(node: ParallelForEachNode, name: string): number {
  const value = node.config?.[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 50) {
    throw new TypeError(`INVALID_PARALLEL_LIMIT:${name}`);
  }
  return value;
}

function nextEdge(
  manifest: DefinitionManifest,
  sourceNodeId: string,
  kind: 'next' | 'loop' | 'exit',
): string | undefined {
  return manifest.graphIR.edges.find(edge =>
    edge.sourceNodeId === sourceNodeId && edge.kind === kind,
  )?.targetNodeId;
}

function operationRef(runId: string, nodeId: string, ordinal: number): string {
  return ordinal === 0 ? `${runId}:${nodeId}` : `${runId}:${nodeId}:${ordinal}`;
}

function isJsonRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function selectChoiceTarget(
  node: ChoiceNode,
  input: ExecuteGraphWorkflowInput,
  state: unknown,
  operations: Map<string, number>,
): Promise<string> {
  for (const branch of node.branches) {
    const predicate = branch.predicate;
    let matched: boolean;
    if (
      isJsonRecord(predicate) &&
      typeof predicate['handlerRef'] === 'string'
    ) {
      const handlerRef = predicate['handlerRef'];
      const ordinal = operations.get(node.id) ?? 0;
      operations.set(node.id, ordinal + 1);
      matched = await lightActivities.evaluateChoiceActivity({
        definitionRef: input.definitionRef,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        branchId: branch.branchId,
        handlerRef,
        operationRef: `${input.runId}:${node.id}:branch:${branch.branchId}:${ordinal}`,
        identity: input.identity,
        state,
      });
    } else if (typeof predicate === 'boolean') {
      matched = predicate;
    } else {
      throw new TypeError(`UNSUPPORTED_CHOICE_PREDICATE:${node.id}:${branch.branchId}`);
    }
    if (matched) {
      return branch.targetNodeId;
    }
  }
  if (node.otherwise) {
    return node.otherwise.targetNodeId;
  }
  throw new Error('no_branch_matched');
}

async function runParallelNode(
  node: ParallelForEachNode,
  input: ExecuteGraphWorkflowInput,
  state: unknown,
  operations: Map<string, number>,
): Promise<readonly unknown[]> {
  const items = resolveItemPath(state, node.itemPath);
  const width = getLimit(node, 'maxFanOutWidth');
  const concurrency = Math.min(getLimit(node, 'maxConcurrentCalls'), width);
  if (items.length > width) {
    throw new Error(`MAX_FAN_OUT_WIDTH_EXCEEDED:${node.id}`);
  }

  const results: unknown[] = new Array(items.length);
  for (let offset = 0; offset < items.length; offset += concurrency) {
    const batch = items.slice(offset, offset + concurrency);
    const batchResults = await Promise.all(batch.map(async (item, batchIndex) => {
      const index = offset + batchIndex;
      const ordinal = operations.get(node.id) ?? 0;
      operations.set(node.id, ordinal + 1);
      return lightActivities.executeStepActivity({
        definitionRef: input.definitionRef,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        handlerRef: `parallel:${node.id}`,
        operationRef: `${input.runId}:${node.id}:item:${index}:${ordinal}`,
        identity: input.identity,
        args: state,
        activityArgs: [item, state],
      });
    }));
    batchResults.forEach((result, index) => {
      results[offset + index] = result;
    });
  }
  return results;
}

function mergeParallelResult(
  state: unknown,
  results: readonly unknown[],
  joined: unknown,
): unknown {
  if (state !== null && typeof state === 'object' && !Array.isArray(state)) {
    return { ...state, results, join: joined };
  }
  return { state, results, join: joined };
}

/** Deterministic graph interpreter workflow entrypoint. */
export async function executeGraphWorkflow(input: ExecuteGraphWorkflowInput): Promise<unknown> {
  const key = `${input.definitionRef.definitionId}:${input.definitionRef.manifestDigest}:${input.definitionRef.handlersDigest}`;
  const manifest = bundledManifests.get(key) ?? input.manifests?.find(candidate =>
    candidate.definitionId === input.definitionRef.definitionId &&
    candidate.manifestDigest === input.definitionRef.manifestDigest &&
    candidate.handlersDigest === input.definitionRef.handlersDigest,
  );
  if (!manifest) {
    throw new Error('REVISION_UNAVAILABLE');
  }

  const continuation = input.continuation;
  let current = continuation?.currentNodeId ?? manifest.graphIR.entryNodeId;
  let state: unknown = continuation ? continuation.state : input.args;
  let visits = continuation?.visits ?? 0;
  const loopIterations = new Map(continuation?.loopIterations ?? []);
  const operationOrdinals = new Map(continuation?.operationOrdinals ?? []);
  const parallelResults = new Map(continuation?.parallelResults ?? []);
  const maxVisits = manifest.graphIR.nodes.length * (MAX_LOOP_ITERATIONS + 1);

  while (current) {
    const history = workflowInfo();
    if (
      history.historySize >= HISTORY_ROLLOVER_BYTES ||
      history.historyLength >= HISTORY_ROLLOVER_EVENTS
    ) {
      await continueAsNew<typeof executeGraphWorkflow>({
        ...input,
        args: [],
        continuation: {
          currentNodeId: current,
          state,
          visits,
          loopIterations: [...loopIterations],
          operationOrdinals: [...operationOrdinals],
          parallelResults: [...parallelResults],
        },
      });
    }
    if (++visits > maxVisits) {
      throw new Error('GRAPH_EXECUTION_LIMIT_EXCEEDED');
    }
    const node: GraphNode | undefined = manifest.graphIR.nodes.find(candidate => candidate.id === current);
    if (!node) {
      throw new Error('REVISION_UNAVAILABLE');
    }

    if (node.type === 'choice') {
      current = await selectChoiceTarget(node, input, state, operationOrdinals);
      continue;
    }

    if (node.type === 'parallel_for_each') {
      parallelResults.set(node.joinNodeId, await runParallelNode(
        node,
        input,
        state,
        operationOrdinals,
      ));
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type !== 'step') {
      throw new Error(`UNSUPPORTED_GRAPH_NODE:${node.type}`);
    }

    const ordinal = operationOrdinals.get(node.id) ?? 0;
    operationOrdinals.set(node.id, ordinal + 1);
    if (node.boundedExit) {
      const result = await lightActivities.evaluateChoiceActivity({
        definitionRef: input.definitionRef,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        branchId: 'loop-exit',
        handlerRef: node.handlerRef,
        operationRef: operationRef(input.runId, node.id, ordinal),
        identity: input.identity,
        state,
      });
      const iterations = (loopIterations.get(node.id) ?? 0) + 1;
      loopIterations.set(node.id, iterations);
      if (typeof result !== 'boolean') {
        throw new TypeError(`LOOP_PREDICATE_MUST_RETURN_BOOLEAN:${node.id}`);
      }
      if (result) {
        current = nextEdge(manifest, node.id, 'exit') ?? node.boundedExit.exitNodeId;
      } else if (iterations >= Math.min(node.boundedExit.maxIterations, MAX_LOOP_ITERATIONS)) {
        throw new Error(`LOOP_ITERATION_LIMIT_EXCEEDED:${node.id}`);
      } else {
        current = nextEdge(manifest, node.id, 'loop') ?? node.id;
      }
      continue;
    }

    const result = await activitiesFor(node.config?.['kind']).executeStepActivity({
      definitionRef: input.definitionRef,
      handlersDigest: input.definitionRef.handlersDigest,
      nodeId: node.id,
      handlerRef: node.handlerRef,
      operationRef: operationRef(input.runId, node.id, ordinal),
      identity: input.identity,
      args: parallelResults.get(node.id) ?? state,
    });

    if (parallelResults.has(node.id)) {
      const results = parallelResults.get(node.id)!;
      state = mergeParallelResult(state, results, result);
      parallelResults.delete(node.id);
    } else {
      state = result;
    }
    const target = nextEdge(manifest, node.id, 'next');
    if (!target) break;
    current = target;
  }
  return state;
}
