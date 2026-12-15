/**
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
 *
 * V8-sandbox-safe deterministic workflow interpreter. Bundled into Temporal's deterministic V8 isolate.
 *
 * - Executes compiled, immutable `graphIR` definitions inside Temporal's deterministic V8 workflow isolate using `VersioningBehavior.PINNED`
 * - Handles loops (clamped `<= 50` iterations), exclusive choice routing (`no_branch_matched`), bounded parallel fan-out/join, human approval/clarification/re-consent suspension timers (`AWAITING_REAUTH` `7d` default / `30d` ceiling), LIFO compensation, opt-in goal reconciliation (`ADR-012`), and proactive `continueAsNew` history rollovers (`8 MiB` / `8,000` events watermark) with same-revision version handoff and `.configureVersion` mid-flight migrations
 */
import {
  condition,
  continueAsNew,
  defineSignal,
  defineQuery,
  defineUpdate,
  proxyActivities,
  patched,
  setHandler,
  sleep,
  startChild,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  ChoiceNode,
  DefinitionManifest,
  DefinitionRef,
  GraphNode,
  JsonObject,
  JsonSchema,
  ParallelForEachNode,
  PromptContextSourceSpec,
  RunIdentity,
  StepPromptContextSpec,
} from '@ai-crew-suite/workflow-core';
import {
  isNodeErrorEnvelope,
  validateAndMergeStateDelta,
  validateJsonSchemaValue,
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
  readonly turnId?: string;
  readonly contextSources?: readonly PromptContextSourceSpec[];
}

/** Replay-safe interpreter cursor carried through proactive history rollover. */
export interface GraphExecutionContinuation {
  readonly currentNodeId: string;
  readonly state: unknown;
  readonly stateSchemaVersion?: number;
  readonly visits: number;
  readonly loopIterations: readonly (readonly [string, number])[];
  readonly operationOrdinals: readonly (readonly [string, number])[];
  readonly parallelResults: readonly (readonly [string, readonly unknown[]])[];
  readonly compensationStack?: readonly CompensationEntry[];
  readonly logicalCounters?: LogicalBudgetCounters;
  readonly turnId?: string;
  readonly contextSources?: readonly PromptContextSourceSpec[];
}

/** A completed compensable step retained in deterministic reverse-order state. */
export interface CompensationEntry {
  readonly operationKey: string;
  readonly nodeId: string;
  readonly handlerRef: string;
  readonly args: unknown;
}

/** Multiplicative logical-run counters that survive every rollover. */
export interface LogicalBudgetCounters {
  readonly steps: number;
  readonly attempts: number;
  readonly fanOutWidth: number;
  readonly concurrentCalls: number;
  readonly wallClockMs: number;
  readonly totalTokens: number | null;
  readonly estimatedSpendMicros: string | null;
  readonly currency?: string;
}

/** Serializable request for one pinned handler invocation. */
export interface ExecuteStepActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly runId?: string;
  readonly handlersDigest: string;
  readonly nodeId: string;
  readonly handlerRef?: string;
  readonly kind?: string;
  readonly capability?: string;
  readonly reasoning?: JsonObject;
  readonly stepConfig?: JsonObject;
  readonly promptContext?: StepPromptContextSpec;
  readonly contextSources?: readonly PromptContextSourceSpec[];
  readonly turnId?: string;
  readonly operationRef: string;
  readonly identity: RunIdentity;
  readonly args: unknown;
  readonly activityArgs?: readonly unknown[];
  readonly stateForMerge?: unknown;
  readonly stateSchema?: JsonSchema;
  readonly resultSchema?: JsonSchema;
  readonly resultContract?: 'delta' | 'result' | 'void';
  readonly promptProvenance?: {
    readonly promptHash: string;
    readonly promptVersion: string;
    readonly skillBundleVersion?: string;
    readonly skillDigest?: string;
  };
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
  reconcileEffectActivity(input: {
    readonly operationKey: string;
    readonly identity: RunIdentity;
  }): Promise<{ readonly outcome: 'applied' | 'not_applied' | 'unknown' }>;
  compensateActivity(input: {
    readonly operationKey: string;
    readonly nodeId: string;
    readonly handlerRef: string;
    readonly identity: RunIdentity;
  }): Promise<{ readonly outcome: 'compensated' }>;
  migrateStateActivity(input: {
    readonly definitionRef: DefinitionRef;
    readonly sourceRevision: number | string;
    readonly targetRevision: number | string;
    readonly handlerRef: string;
    readonly state: unknown;
    readonly stateSchema: NonNullable<DefinitionManifest['outputJsonSchema']>;
  }): Promise<unknown>;
  offloadPayloadActivity(input: {
    readonly identity: RunIdentity;
    readonly runId: string;
    readonly payload: unknown;
  }): Promise<unknown>;
  verifyReauthActivity(input: {
    readonly runId: string;
    readonly identity: RunIdentity;
    readonly connectionId: string;
    readonly consentRef: string;
    readonly expectedConnectionId: string;
  }): Promise<{
    readonly outcome:
      | 'verified'
      | 'account_mismatch'
      | 'not_completed'
      | 'access_revoked';
  }>;
  reserveBudgetActivity(input: {
    readonly identity: RunIdentity;
    readonly logicalRunId: string;
    readonly operationKey: string;
  }): Promise<{ readonly reserved: boolean }>;
  settleBudgetActivity(input: {
    readonly identity: RunIdentity;
    readonly logicalRunId: string;
    readonly operationKey: string;
    readonly settlementId: string;
  }): Promise<{ readonly settled: boolean }>;
  checkpointMilestoneActivity(input: {
    readonly identity: RunIdentity;
    readonly runId: string;
    readonly nodeId: string;
    readonly operationRef: string;
    readonly name: string;
    readonly data?: unknown;
    readonly dataDigest?: string;
    readonly dataSchema?: JsonSchema;
  }): Promise<unknown>;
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
  if (
    kind === 'capability' ||
    kind === 'vector_search' ||
    kind === 'vector_upsert' ||
    kind === 'goal_reconcile'
  ) return capabilityActivities;
  if (kind === 'reasoning') return reasoningActivities;
  return lightActivities;
}

const bundledManifests = new Map<string, DefinitionManifest>();
const MAX_LOOP_ITERATIONS = 50;
const HISTORY_ROLLOVER_BYTES = 8 * 1024 * 1024;
const HISTORY_ROLLOVER_EVENTS = 8_000;
const MAX_APPROVAL_WAIT_MS = 30 * 24 * 60 * 60_000;
const DEFAULT_REAUTH_WAIT_MS = 7 * 24 * 60 * 60_000;
const REAUTH_COMPLETED_SIGNAL = defineSignal<[{
  readonly connectionId: string;
  readonly consentRef: string;
}]>('reauthCompleted');
const EXECUTION_STATUS_QUERY = defineQuery<string>('getExecutionStatus');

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
  turnId: string,
  contextSources: readonly PromptContextSourceSpec[],
): Promise<readonly unknown[]> {
  if (node.config?.['hypothesisFork'] === true) {
    const branchIds = node.config['branchIds'];
    const handlerRefs = node.config['branchHandlerRefs'];
    const resultSchemas = node.config['branchResultSchemas'];
    if (!Array.isArray(branchIds) || !Array.isArray(handlerRefs) ||
        branchIds.length < 2 || branchIds.length !== handlerRefs.length) {
      throw new TypeError(`INVALID_HYPOTHESIS_FORK:${node.id}`);
    }
    return Promise.all(branchIds.map(async (branchId, index) => {
      const handlerRef = handlerRefs[index];
      if (typeof branchId !== 'string' || typeof handlerRef !== 'string') {
        throw new TypeError(`INVALID_HYPOTHESIS_FORK:${node.id}`);
      }
      const ordinal = operations.get(node.id) ?? 0;
      operations.set(node.id, ordinal + 1);
      const schema = Array.isArray(resultSchemas) ? resultSchemas[index] : undefined;
      return lightActivities.executeStepActivity({
        definitionRef: input.definitionRef,
        runId: input.runId,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        handlerRef,
        operationRef: `${input.runId}:${node.id}:branch:${branchId}:${ordinal}`,
        identity: input.identity,
        args: state,
        activityArgs: [state],
        turnId,
        ...(contextSources.length === 0 ? {} : { contextSources }),
        resultContract: 'result',
        ...(isJsonRecord(schema) ? { resultSchema: schema as JsonSchema } : {}),
      });
    }));
  }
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
        runId: input.runId,
        handlersDigest: input.definitionRef.handlersDigest,
        nodeId: node.id,
        handlerRef: `parallel:${node.id}`,
        operationRef: `${input.runId}:${node.id}:item:${index}:${ordinal}`,
        identity: input.identity,
        args: state,
        activityArgs: [item, state],
        turnId,
        ...(contextSources.length === 0 ? {} : { contextSources }),
        resultContract: 'result',
        ...(isJsonRecord(node.config?.['itemResultSchema'])
          ? { resultSchema: node.config?.['itemResultSchema'] as JsonSchema }
          : {}),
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
  let state: unknown = continuation
    ? continuation.state
    : manifest.inputJsonSchema.type === 'object' && input.args.length === 1
      ? input.args[0]
      : input.args;
  let stateSchemaVersion = continuation?.stateSchemaVersion ?? 1;
  let visits = continuation?.visits ?? 0;
  const loopIterations = new Map(continuation?.loopIterations ?? []);
  const operationOrdinals = new Map(continuation?.operationOrdinals ?? []);
  const parallelResults = new Map(continuation?.parallelResults ?? []);
  let compensationStack = [...(continuation?.compensationStack ?? [])];
  let logicalCounters: LogicalBudgetCounters = continuation?.logicalCounters ?? {
    steps: 0,
    attempts: 0,
    fanOutWidth: 0,
    concurrentCalls: 0,
    wallClockMs: 0,
    totalTokens: null,
    estimatedSpendMicros: null,
  };
  let turnId = continuation?.turnId ?? input.turnId ?? input.runId;
  let contextSources = [
    ...(continuation?.contextSources ?? input.contextSources ?? []),
  ];
  const recordTurnContext = (value: unknown): void => {
    if (!isJsonRecord(value)) return;
    const nextTurnId = value['turnId'];
    if (typeof nextTurnId === 'string' && nextTurnId.trim().length > 0) {
      turnId = nextTurnId;
    }
    const attached = value['contextSources'];
    if (Array.isArray(attached)) {
      contextSources = [
        ...contextSources,
        ...attached as PromptContextSourceSpec[],
      ];
    }
  };
  const maxVisits = manifest.graphIR.nodes.length * (MAX_LOOP_ITERATIONS + 1);
  let executionStatus = 'RUNNING';
  const reauthResponse: {
    value?: { readonly connectionId: string; readonly consentRef: string };
  } = {};
  const currentReauthResponse = (): {
    readonly connectionId: string;
    readonly consentRef: string;
  } | undefined => reauthResponse.value;
  if (typeof setHandler === 'function') {
    setHandler(EXECUTION_STATUS_QUERY, () => executionStatus);
    setHandler(REAUTH_COMPLETED_SIGNAL, signal => {
      if (reauthResponse.value !== undefined) {
        throw new Error('REAUTH_RESPONSE_CONFLICT');
      }
      if (
        !isJsonRecord(signal) ||
        typeof signal['connectionId'] !== 'string' ||
        signal['connectionId'].length === 0 ||
        typeof signal['consentRef'] !== 'string' ||
        signal['consentRef'].length === 0
      ) {
        throw new TypeError('INVALID_REAUTH_COMPLETION');
      }
      reauthResponse.value = {
        connectionId: signal['connectionId'],
        consentRef: signal['consentRef'],
      };
    });
  }
  const waitForVerifiedReauth = async (
    expectedConnectionId: string,
    ttl: number,
  ): Promise<void> => {
    if (!Number.isSafeInteger(ttl) || ttl < 60 * 60_000 || ttl > MAX_APPROVAL_WAIT_MS) {
      throw new RangeError('reauth TTL must be between 1h and 30d');
    }
    executionStatus = 'AWAITING_REAUTH';
    await condition(() => currentReauthResponse() !== undefined, ttl);
    const completion = currentReauthResponse();
    if (completion === undefined) {
      throw new Error('reauth_expired');
    }
    if (completion.connectionId !== expectedConnectionId) {
      throw new Error('connector_changed');
    }
    const verified = await lightActivities.verifyReauthActivity({
      runId: input.runId,
      identity: input.identity,
      connectionId: completion.connectionId,
      consentRef: completion.consentRef,
      expectedConnectionId,
    });
    if (verified.outcome !== 'verified') {
      throw new Error(verified.outcome === 'account_mismatch'
        ? 'ACCOUNT_MISMATCH_ON_RECONNECT'
        : verified.outcome);
    }
    executionStatus = 'RUNNING';
    reauthResponse.value = undefined;
  };
  const compensateStack = async (): Promise<void> => {
    for (let index = compensationStack.length - 1; index >= 0; index -= 1) {
      const compensation = compensationStack[index]!;
      if (typeof lightActivities.compensateActivity === 'function') {
        await lightActivities.compensateActivity({
          operationKey: compensation.operationKey,
          nodeId: compensation.nodeId,
          handlerRef: compensation.handlerRef,
          identity: input.identity,
        });
      }
    }
  };
  if (
    !Number.isSafeInteger(stateSchemaVersion) ||
    stateSchemaVersion < 1 ||
    !Number.isSafeInteger(manifest.stateSchemaVersion) ||
    manifest.stateSchemaVersion < 1
  ) {
    throw new Error('INVALID_STATE_SCHEMA_VERSION');
  }
  if (stateSchemaVersion > manifest.stateSchemaVersion) {
    throw new Error('STATE_MIGRATION_DOWNGRADE_UNSUPPORTED');
  }
  if (continuation && stateSchemaVersion < manifest.stateSchemaVersion) {
    while (stateSchemaVersion < manifest.stateSchemaVersion) {
      const migration = manifest.migrations?.find(candidate => {
        const from = Number(String(candidate['fromRevision']).replace(/^v/, ''));
        const to = Number(String(candidate['toRevision']).replace(/^v/, ''));
        return from === stateSchemaVersion && to === stateSchemaVersion + 1;
      });
      if (
        !migration ||
        typeof migration['handlerRef'] !== 'string' ||
        typeof lightActivities.migrateStateActivity !== 'function'
      ) {
        throw new Error('STATE_MIGRATION_UNAVAILABLE');
      }
      try {
        state = await lightActivities.migrateStateActivity({
          definitionRef: input.definitionRef,
          sourceRevision: stateSchemaVersion,
          targetRevision: stateSchemaVersion + 1,
          handlerRef: migration['handlerRef'],
          state,
          stateSchema: manifest.outputJsonSchema ?? {},
        });
      } catch {
        throw new Error('STATE_MIGRATION_FAILED');
      }
      stateSchemaVersion += 1;
    }
  }

  while (current) {
    const history = workflowInfo();
    if (
      history.historySize >= HISTORY_ROLLOVER_BYTES ||
      history.historyLength >= HISTORY_ROLLOVER_EVENTS
    ) {
      let rolloverState: unknown = state;
      try {
        const serialized = JSON.stringify(state);
        const byteLength = typeof TextEncoder === 'undefined'
          ? (serialized?.length ?? 0)
          : new TextEncoder().encode(serialized ?? '').byteLength;
        if (byteLength >= 512 * 1024) {
          if (typeof lightActivities.offloadPayloadActivity !== 'function') {
            throw new RangeError('ARTIFACT_SINK_REQUIRED_FOR_LARGE_PAYLOAD');
          }
          rolloverState = await lightActivities.offloadPayloadActivity({
            identity: input.identity,
            runId: input.runId,
            payload: state,
          });
        }
      } catch (error) {
        if (error instanceof RangeError) throw error;
        throw new RangeError('STATE_PAYLOAD_OFFLOAD_FAILED');
      }
      await continueAsNew<typeof executeGraphWorkflow>({
        ...input,
        args: [],
        continuation: {
          currentNodeId: current,
          state: rolloverState,
          stateSchemaVersion,
          visits,
          loopIterations: [...loopIterations],
          operationOrdinals: [...operationOrdinals],
          parallelResults: [...parallelResults],
          compensationStack,
          logicalCounters,
          turnId,
          contextSources,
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
        turnId,
        contextSources,
      ));
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type === 'checkpoint_milestone') {
      const ordinal = operationOrdinals.get(node.id) ?? 0;
      operationOrdinals.set(node.id, ordinal + 1);
      if (typeof lightActivities.checkpointMilestoneActivity !== 'function') {
        throw new Error('RUN_STORE_UNBOUND');
      }
      const data = node.config?.['data'];
      await lightActivities.checkpointMilestoneActivity({
        identity: input.identity,
        runId: input.runId,
        nodeId: node.id,
        operationRef: operationRef(input.runId, node.id, ordinal),
        name: node.name,
        ...(data === undefined ? {} : { data }),
        ...(node.dataDigest === undefined ? {} : { dataDigest: node.dataDigest }),
        ...(node.dataSchema === undefined ? {} : { dataSchema: node.dataSchema }),
      });
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type === 'external_signal') {
      let received: unknown;
      const signalName = `external-signal:${node.signalName}:${node.correlationKey}`;
      if (typeof setHandler === 'function') {
        const externalSignal = defineSignal<[unknown]>(signalName);
        setHandler(externalSignal, value => {
          if (received !== undefined) throw new Error('EXTERNAL_SIGNAL_REPLAY');
          received = value;
          recordTurnContext(value);
        });
      }
      const outcome = await Promise.race([
        condition(() => received !== undefined).then(() => 'received' as const),
        sleep(node.timeoutMs).then(() => 'timed_out' as const),
      ]);
      if (outcome === 'timed_out') {
        if (node.onTimeout === 'cancel' || node.onTimeout === 'timeout') {
          throw new Error('TIMED_OUT_AWAITING_EXTERNAL_SIGNAL');
        }
        if (!manifest.graphIR.nodes.some(candidate => candidate.id === node.onTimeout)) {
          throw new Error('EXTERNAL_SIGNAL_TIMEOUT_TARGET_UNREACHABLE');
        }
        current = node.onTimeout;
        continue;
      }
      if (!isJsonRecord(received) ||
          received['verified'] !== true ||
          received['tenantRef'] !== input.identity.tenantRef ||
          received['runId'] !== input.runId ||
          received['correlationKey'] !== node.correlationKey) {
        throw new TypeError('EXTERNAL_SIGNAL_SCOPE_MISMATCH');
      }
      const payload = received['payload'];
      validateJsonSchemaValue(payload, node.responseSchema);
      state = validateAndMergeStateDelta(
        state,
        payload,
        manifest.outputJsonSchema ?? { type: 'object' },
      );
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type === 'approval') {
      const checkpointId = `${input.runId}:${node.id}:${visits}`;
      let approvalDecision: unknown;
      let clarificationResponse: unknown;
      let approvalReauthResponse: unknown;
      if (typeof setHandler === 'function') {
        const registerHandler = setHandler as unknown as (
          definition: unknown,
          handler: (value: unknown) => unknown,
        ) => void;
        const approvalSignal = typeof defineSignal === 'function'
          ? defineSignal(`approval:${node.approvalRef}:${checkpointId}`)
          : `approval:${node.approvalRef}:${checkpointId}`;
        registerHandler(approvalSignal, (decision: unknown) => {
          if (decision !== null && typeof decision === 'object') {
            approvalDecision = decision;
            recordTurnContext(decision);
          }
          return approvalDecision;
        });
        if (typeof defineUpdate === 'function') {
          const approvalUpdate = defineUpdate(`approval-update:${node.approvalRef}:${checkpointId}`);
          registerHandler(approvalUpdate, (decision: unknown) => {
            if (approvalDecision !== undefined) {
              throw new Error('APPROVAL_DECISION_CONFLICT');
            }
            approvalDecision = decision;
            recordTurnContext(decision);
            return approvalDecision;
          });
        }
        const clarificationSignal = typeof defineSignal === 'function'
          ? defineSignal(`clarification:${node.approvalRef}:${checkpointId}`)
          : `clarification:${node.approvalRef}:${checkpointId}`;
        registerHandler(clarificationSignal, (response: unknown) => {
          clarificationResponse = response;
          recordTurnContext(response);
          return response;
        });
        if (typeof defineUpdate === 'function') {
          const clarificationUpdate = defineUpdate(`clarification-update:${node.approvalRef}:${checkpointId}`);
          registerHandler(clarificationUpdate, (response: unknown) => {
            if (clarificationResponse !== undefined) {
              throw new Error('CLARIFICATION_RESPONSE_CONFLICT');
            }
            clarificationResponse = response;
            recordTurnContext(response);
            return response;
          });
        }
      }
      const configuredTtl = node.config?.['ttlMs'];
      const ttl = typeof configuredTtl === 'number'
        ? configuredTtl
        : MAX_APPROVAL_WAIT_MS;
      if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > MAX_APPROVAL_WAIT_MS) {
        throw new RangeError('APPROVAL_TTL_OUT_OF_RANGE');
      }
      const deadline = sleep(ttl);
      await Promise.race([
        condition(() => approvalDecision !== undefined || clarificationResponse !== undefined || approvalReauthResponse !== undefined),
        deadline,
      ]);
      if (approvalDecision === undefined && clarificationResponse === undefined && approvalReauthResponse === undefined) {
        throw new Error('TIMED_OUT_AWAITING_INPUT');
      }
      if (approvalDecision !== undefined &&
          (approvalDecision as { outcome?: unknown }).outcome === 'reject') {
        throw new Error('APPROVAL_REJECTED');
      }
      if (approvalDecision !== undefined) {
        const decision = approvalDecision as Record<string, unknown>;
        const expectedDigest = node.config?.['actionDigest'];
        if (decision['actionDigest'] !== expectedDigest) {
          throw new Error('APPROVAL_DIGEST_MISMATCH');
        }
        const payload = decision['approvalData'] ?? decision['payload'] ?? decision;
        const responseSchema = node.config?.['responseSchema'];
        if (responseSchema !== null && typeof responseSchema === 'object') {
          validateJsonSchemaValue(payload, responseSchema as JsonSchema);
        }
      }
      if (clarificationResponse !== undefined &&
          (clarificationResponse as { value?: unknown }).value === undefined) {
        throw new Error('CLARIFICATION_RESPONSE_INVALID');
      }
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type === 'subflow') {
      const childRunId = `${input.runId}:${node.definitionRef.definitionId}:${visits}`;
      const child = await startChild('executeGraphWorkflow', {
        workflowId: childRunId,
        taskQueue: 'interpreter',
        args: [{
          runId: childRunId,
          identity: input.identity,
          definitionRef: node.definitionRef,
          args: [state],
          logicalParentRunId: input.runId,
          turnId,
          contextSources,
        }],
      });
      state = await child.result();
      const target = nextEdge(manifest, node.id, 'next');
      if (!target) break;
      current = target;
      continue;
    }

    if (node.type !== 'step') {
      throw new Error('UNSUPPORTED_GRAPH_NODE');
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
        ...(typeof node.config?.['kind'] === 'string' ? { kind: node.config['kind'] } : {}),
        ...(typeof node.config?.['capability'] === 'string' ? {
          capability: node.config['capability'],
        } : {}),
        ...(isJsonRecord(node.config?.['reasoning']) ? {
          reasoning: node.config['reasoning'] as JsonObject,
        } : {}),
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

    if (node.config?.['kind'] === 'state_migration' ||
        (manifest.migrations && manifest.migrations.length > 0 &&
         typeof patched === 'function' &&
         patched(`state-migration:${input.definitionRef.handlersDigest}`))) {
      const sourceRevision = node.config?.['sourceRevision'];
      const targetRevision = node.config?.['targetRevision'] ??
        manifest.migrations?.[manifest.migrations.length - 1]?.['toRevision'];
      const migrationHandlerRef = node.config?.['handlerRef'] ??
        manifest.migrations?.find(candidate =>
          candidate['fromRevision'] === sourceRevision &&
          candidate['toRevision'] === targetRevision,
        )?.['handlerRef'];
      if (sourceRevision !== undefined && targetRevision !== undefined &&
          typeof migrationHandlerRef === 'string' &&
          typeof lightActivities.migrateStateActivity === 'function') {
        state = await lightActivities.migrateStateActivity({
          definitionRef: input.definitionRef,
          sourceRevision: Number(sourceRevision),
          targetRevision: Number(targetRevision),
          handlerRef: migrationHandlerRef,
          state,
          stateSchema: manifest.outputJsonSchema ?? {},
        });
      }
    }

    let result: unknown;
    const activityOperationKey = operationRef(input.runId, node.id, ordinal);
    const finOps = isJsonRecord(manifest.policies)
      ? isJsonRecord(manifest.policies['finOps'])
        ? manifest.policies['finOps']
        : undefined
      : undefined;
    if (finOps &&
        ((typeof finOps['stepLimit'] === 'number' &&
          logicalCounters.steps + 1 > finOps['stepLimit']) ||
         (typeof finOps['llmCallLimit'] === 'number' &&
          logicalCounters.steps + 1 > finOps['llmCallLimit']))) {
      throw new Error('FINOPS_BUDGET_EXCEEDED');
    }
    try {
      if (typeof lightActivities.reserveBudgetActivity === 'function') {
        const reservation = await lightActivities.reserveBudgetActivity({
          identity: input.identity,
          logicalRunId: input.runId,
          operationKey: activityOperationKey,
        });
        if (!reservation.reserved) {
          throw new Error('FINOPS_BUDGET_EXCEEDED');
        }
      }
    } catch (error) {
      await compensateStack();
      throw error;
    }
    logicalCounters = {
      ...logicalCounters,
      steps: logicalCounters.steps + 1,
      attempts: logicalCounters.attempts + 1,
      wallClockMs: logicalCounters.wallClockMs,
    };
    const parallelSource = manifest.graphIR.nodes.find(candidate =>
      candidate.type === 'parallel_for_each' && candidate.joinNodeId === node.id,
    );
    const recordedParallelResults = parallelResults.get(node.id);
    const hypothesisBranchIds = parallelSource?.config?.['branchIds'];
    const joinInput = parallelSource?.config?.['hypothesisFork'] === true &&
      Array.isArray(hypothesisBranchIds) &&
      Array.isArray(recordedParallelResults)
      ? Object.fromEntries(hypothesisBranchIds.map((branchId, index) =>
          [String(branchId), recordedParallelResults[index]]))
      : recordedParallelResults ?? state;
    const joinResultSchema = isJsonRecord(parallelSource?.config?.['joinResultSchema'])
      ? parallelSource.config['joinResultSchema'] as JsonSchema
      : isJsonRecord(parallelSource?.config?.['mergeResultSchema'])
        ? parallelSource.config['mergeResultSchema'] as JsonSchema
        : undefined;
    const resultContract = node.config?.['terminalOutcome'] !== undefined
      ? 'void'
      : node.handlerRef.startsWith('parallel_join:')
        ? 'result'
        : 'delta';
    const stepActivityInput: ExecuteStepActivityInput = {
      definitionRef: input.definitionRef,
      runId: input.runId,
      handlersDigest: input.definitionRef.handlersDigest,
      nodeId: node.id,
      handlerRef: node.handlerRef,
      ...(typeof node.config?.['kind'] === 'string'
        ? { kind: node.config['kind'] }
        : {}),
      ...(typeof node.config?.['capability'] === 'string'
        ? { capability: node.config['capability'] }
        : {}),
      ...(isJsonRecord(node.config?.['reasoning'])
        ? { reasoning: node.config['reasoning'] as JsonObject }
        : {}),
      ...(isJsonRecord(node.config?.['promptContext'])
        ? {
            promptContext: node.config['promptContext'] as
              unknown as StepPromptContextSpec,
          }
        : {}),
      ...(contextSources.length === 0 ? {} : { contextSources }),
      turnId,
      ...(node.config === undefined ? {} : { stepConfig: node.config }),
      operationRef: activityOperationKey,
      identity: input.identity,
      args: joinInput,
      ...(parallelResults.has(node.id) ? { stateForMerge: state } : {}),
      stateSchema: manifest.outputJsonSchema,
      ...(joinResultSchema === undefined ? {} : { resultSchema: joinResultSchema }),
      resultContract,
      ...(manifest.promptProvenance === undefined ? {} : {
        promptProvenance: manifest.promptProvenance,
      }),
    };
    try {
      if (node.config?.['kind'] === 'reauth') {
        const expectedConnectionId = typeof node.config?.['connectionId'] === 'string'
          ? node.config['connectionId']
          : input.identity.connectionBindings[0]?.connectionId;
        if (!expectedConnectionId) throw new Error('REAUTH_CONNECTION_UNAVAILABLE');
        const configuredTtl = node.config?.['ttlMs'];
        const ttl = typeof configuredTtl === 'number'
          ? configuredTtl
          : DEFAULT_REAUTH_WAIT_MS;
        await waitForVerifiedReauth(expectedConnectionId, ttl);
        result = state;
      } else {
        result = await activitiesFor(node.config?.['kind']).executeStepActivity(stepActivityInput);
      }
    } catch (error) {
      const code = (error as { code?: unknown })?.code ??
        (error as { name?: unknown })?.name;
      if (code === 'EFFECT_OUTCOME_UNKNOWN') {
        if (typeof lightActivities.reconcileEffectActivity !== 'function') {
          throw new Error('EFFECT_OUTCOME_UNKNOWN:RECONCILIATION_UNAVAILABLE');
        }
        const reconciled = await lightActivities.reconcileEffectActivity({
          operationKey: activityOperationKey,
          identity: input.identity,
        });
        if (reconciled.outcome === 'unknown') {
          throw new Error('unknown/reconciliation_required');
        }
        if (reconciled.outcome === 'not_applied') {
          throw error;
        }
      }
      if (typeof (error as { uncertainOutcome?: unknown }).uncertainOutcome === 'boolean' &&
          (error as { uncertainOutcome: boolean }).uncertainOutcome) {
        throw new Error('unknown/reconciliation_required');
      }
      await compensateStack();
      throw error;
    }

    if (
      isNodeErrorEnvelope(result) &&
      result.code === 'AWAITING_REAUTH' &&
      result.disposition === 'suspend'
    ) {
      const configuredConnectionId = node.config?.['connectionId'];
      const connectionId = typeof configuredConnectionId === 'string'
        ? configuredConnectionId
        : input.identity.connectionBindings[0]?.connectionId;
      if (!connectionId) throw new Error('REAUTH_CONNECTION_UNAVAILABLE');
      const configuredTtl = node.config?.['ttlMs'];
      const ttl = typeof configuredTtl === 'number' ? configuredTtl : DEFAULT_REAUTH_WAIT_MS;
      await waitForVerifiedReauth(connectionId, ttl);
      result = await activitiesFor(node.config?.['kind']).executeStepActivity(stepActivityInput);
      if (
        isNodeErrorEnvelope(result) &&
        result.code === 'AWAITING_REAUTH' &&
        result.disposition === 'suspend'
      ) {
        throw new Error('AWAITING_REAUTH_RESUME_FAILED');
      }
    }

    if (typeof node.config?.['compensationRef'] === 'string') {
      compensationStack.push({
        operationKey: activityOperationKey,
        nodeId: node.id,
        handlerRef: node.config['compensationRef'],
        args: parallelResults.get(node.id) ?? state,
      });
    }
    if (typeof lightActivities.settleBudgetActivity === 'function') {
      await lightActivities.settleBudgetActivity({
        identity: input.identity,
        logicalRunId: input.runId,
        operationKey: activityOperationKey,
        settlementId: `${activityOperationKey}:settlement`,
      });
    }

    if (node.config?.['terminalOutcome'] !== undefined) {
      break;
    }
    if (parallelResults.has(node.id)) {
      const results = parallelResults.get(node.id)!;
      state = parallelSource?.config?.['hypothesisFork'] === true
        ? result
        : mergeParallelResult(state, results, result);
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
