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
  canonicalJsonStringify,
  computeManifestDigest,
  sha256Hex,
} from '../ir/canonical.js';
import { validateGraphIR } from '../ir/validate.js';
import type {
  Clock,
  IdGenerator,
} from '../ports/determinism.js';
import type { AgentDefinition } from '../definition/authoring.js';
import {
  assertMonotonicCapabilityNarrowing,
  toPublicAgentDefinition,
  validateAgentDefinition,
} from '../definition/authoring.js';
import type { PromptPack } from '../prompt/packs.js';
import { validatePromptPack, computePromptPackDigest } from '../prompt/packs.js';
import type { ScheduleDeclaration } from '../schedules/templates.js';
import { compileScheduleTemplate } from '../schedules/templates.js';
import type {
  StreamingAttemptContext,
  StreamingStepDeclaration,
} from '../streaming/streaming.js';
import type { GoalReconciliationSpec } from '../goals/reconciliation.js';
import { compileGoalRevision } from '../goals/reconciliation.js';
import type {
  FinOpsConfig,
  ComplianceConfig,
  ThrottlingConfig,
  ResilienceConfig,
} from '../policies/guardrails.js';
import {
  compileFinOps,
  compileCompliance,
  compileThrottling,
  compileResilience,
} from '../policies/guardrails.js';
import { compilePromptProvenance } from '../provenance/prompt-provenance.js';
import type { AgentContext } from '../context/agent-context.js';
import type {
  DefinitionManifest,
  DefinitionRef,
  ExtensionManifestEntry,
  GraphEdge,
  GraphNode,
  JsonObject,
  JsonSchema,
  JsonValue,
  PromptContextSourceSpec,
  SerializedGraphIR,
  StandardSchema,
  StepPromptContextSpec,
} from '../ir/schema.js';

/** Replaces updated fields without losing the shape of the current path. */
export type MergeWorkflowState<TCurrentState, TDelta> =
  TCurrentState extends unknown
    ? Omit<TCurrentState, keyof TDelta> & TDelta
    : never;

/** Removes the leading immutable AgentContext argument from a helper. */
export type CurriedHelper<TFunction> =
  TFunction extends (
    context: DeepReadonly<AgentContext>,
    ...args: infer TArguments
  ) => infer TResult
    ? (...args: TArguments) => TResult
    : never;

/** The call-site facade exposed as `context.helpers`. */
export type CurriedHelpers<THelpers> = {
  readonly [TKey in keyof THelpers]: CurriedHelper<THelpers[TKey]>;
};

/** A governed step context with its helper facade bound by the worker. */
export type WorkflowStepContext<THelpers = Record<never, never>> =
  DeepReadonly<AgentContext> & {
    readonly helpers: CurriedHelpers<THelpers>;
  };

type HelperDictionaryConstraint<THelpers> = {
  readonly [TKey in keyof THelpers]:
    THelpers[TKey] extends (
      context: DeepReadonly<AgentContext>,
      ...args: never[]
    ) => unknown
      ? THelpers[TKey]
      : never;
};

/** Deeply immutable state exposed to portable authoring callbacks. */
export type DeepReadonly<TValue> = TValue extends readonly (infer TItem)[]
  ? readonly DeepReadonly<TItem>[]
  : TValue extends (...args: never[]) => unknown
    ? TValue
    : TValue extends object
      ? { readonly [TKey in keyof TValue]: DeepReadonly<TValue[TKey]> }
      : TValue;

/** Bounded retry settings attached to an authored step. */
export interface RetryPolicy {
  readonly maximumAttempts?: number;
  readonly backoffCoefficient?: number;
  readonly maximumIntervalMs?: number;
  readonly startToCloseTimeoutMs?: number;
  readonly scheduleToCloseTimeoutMs?: number;
}

/** Serializable step timeout settings. */
export interface StepTimeoutOptions {
  readonly startToCloseMs?: number;
  readonly scheduleToCloseMs?: number;
}

/** Generic author, deterministic, capability, or reasoning step specification. */
export interface StepSpec<
  TState,
  TInput = DeepReadonly<TState>,
  TDelta = Partial<TState>,
  THelpers = Record<never, never>,
> {
  readonly kind?: 'deterministic' | 'author' | 'capability' | 'reasoning';
  readonly handler?: (
    input: TInput,
    context: WorkflowStepContext<THelpers>,
  ) => TDelta | Promise<TDelta>;
  readonly handlerRef?: string;
  readonly capability?: string | { readonly name: string; readonly [key: string]: JsonValue };
  readonly reasoning?: JsonObject;
  readonly retry?: RetryPolicy;
  readonly retryPolicy?: RetryPolicy;
  readonly timeout?: number | StepTimeoutOptions;
  readonly maximumAttempts?: number;
  readonly backoffCoefficient?: number;
  readonly startToCloseTimeout?: number;
  readonly checkpoint?: { readonly name: string; readonly data?: JsonValue };
  readonly metadata?: JsonObject;
  readonly promptContext?: StepPromptContextSpec;
  readonly [key: string]: unknown;
}

/** Serializable input contract emitted for registered goal reconciliation workers. */
export interface GoalReconcileWorkerInput extends JsonObject {
  readonly kind: 'goal_reconcile';
  readonly goalId: string;
  readonly goalRevision: string;
  readonly contractDigest: string;
  readonly repairEntry: string;
}

/** A closed exclusive-choice branch descriptor. */
export interface ChoiceBranch<TState> {
  readonly id?: string;
  readonly branchId?: string;
  readonly target?: string;
  readonly targetNodeId?: string;
  readonly predicate?: JsonValue;
  readonly when?: (state: DeepReadonly<TState>) => boolean;
}

/** Choices require an explicit default and reject continue-without-error-route. */
export interface ChoiceOptions {
  readonly otherwise?: string;
  readonly otherwiseNodeId?: string;
  readonly errorPolicy?: 'fail' | 'continue';
  readonly errorRoute?: string;
}

/** A bounded parallel fan-out/fan-in declaration. */
export interface ParallelForEachSpec<
  TState,
  TItem,
  TItemResult,
  TJoin,
> {
  readonly itemPath: string;
  readonly items?: (state: DeepReadonly<TState>) => readonly TItem[];
  readonly handler?: (item: TItem, state: DeepReadonly<TState>) => TItemResult | Promise<TItemResult>;
  readonly handlerRef?: string;
  readonly join: (results: readonly (TItemResult | undefined)[]) => TJoin;
  readonly joinNodeId?: string;
  readonly maxFanOutWidth?: number;
  readonly maxConcurrentCalls?: number;
  readonly errorPolicy?: 'fail' | 'continue';
  readonly errorRoute?: string;
  readonly itemResultSchema?: JsonSchema;
  readonly joinResultSchema?: JsonSchema;
}

/** A forward-only state migration rule. */
export interface MigrationSpec<TState = JsonObject> {
  readonly fromRevision: number | string;
  readonly toRevision: number | string;
  readonly upcast: (state: DeepReadonly<TState>) => TState;
  readonly handlerRef?: string;
}

/** Forward-only workflow revision migration declaration. */
export interface VersionMigrationSpec {
  readonly currentVersion: number;
  readonly migrations:
    | readonly MigrationSpec[]
    | Readonly<{
        readonly fromRevision: number | string;
        readonly toRevision: number | string;
        readonly upcast: (state: DeepReadonly<JsonObject>) => JsonObject;
        readonly handlerRef?: string;
      }[]>;
}

/** Diagnostic emitted by an authoring extension hook. */
export interface AuthoringDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly stepId?: string;
  readonly timestampMs?: number;
  readonly id?: string;
  readonly metadata?: JsonObject;
}

/** Read-only step descriptor supplied to authoring hooks. */
export interface ReadonlyStepDescriptor {
  readonly id: string;
  readonly kind: 'step' | 'choice' | 'parallel_for_each' | 'checkpoint';
  readonly handlerRef?: string;
  readonly metadata: Readonly<Record<string, JsonValue>>;
}

/** Safe authoring hook result. */
export interface AuthoringHookResult {
  readonly diagnostics?: readonly AuthoringDiagnostic[];
  readonly metadata?: JsonObject;
}

/** Execution wrapper registered worker-side. */
export type StepWrapper = (
  context: Readonly<JsonObject>,
  next: () => Promise<unknown>,
) => Promise<unknown>;

/** Worker-side event transform for author.emitted custom events. */
export type EventTransformer = (event: JsonObject) => JsonObject | null;

/** Categorized author extension. */
export interface WorkflowExtension {
  readonly name: string;
  readonly version: string;
  readonly uiBadge?: string;
  readonly authoring?: {
    readonly onStepAdded: (
      descriptor: ReadonlyStepDescriptor,
    ) => AuthoringHookResult | readonly AuthoringDiagnostic[] | void;
  };
  readonly execution?: {
    readonly wrapStep: StepWrapper;
  };
  readonly events?: {
    readonly transformEvent: EventTransformer;
  };
}

/** Worker-only registry of handlers and runtime extension hooks. */
export interface WorkerHandlerRegistry {
  readonly stepHandlers: Readonly<Record<string, (...args: readonly never[]) => unknown>>;
  readonly branchHandlers: Readonly<Record<string, (...args: readonly never[]) => unknown>>;
  readonly migrationHandlers: Readonly<Record<string, (...args: readonly never[]) => unknown>>;
  readonly scheduleHandlers: Readonly<Record<string, (...args: readonly never[]) => unknown>>;
  readonly helpers: Readonly<Record<string, (...args: readonly never[]) => unknown>>;
  readonly executionHooks: readonly { readonly name: string; readonly wrapStep: StepWrapper }[];
  readonly eventHooks: readonly { readonly name: string; readonly transformEvent: EventTransformer }[];
  readonly steps: WorkerHandlerRegistry['stepHandlers'];
  readonly branches: WorkerHandlerRegistry['branchHandlers'];
  readonly migrations: WorkerHandlerRegistry['migrationHandlers'];
  readonly schedules: WorkerHandlerRegistry['scheduleHandlers'];
}

/** Portable workflow builder configuration. */
export interface WorkflowConfig<TInput, TState> {
  readonly id?: string;
  readonly definitionId?: string;
  readonly name?: string;
  readonly revision?: string;
  readonly inputSchema:
    | JsonSchema
    | StandardSchema<TInput>
    | StandardSchema<TInput, TInput>;
  readonly stateSchema:
    | JsonSchema
    | StandardSchema<TState>
    | StandardSchema<TState, TState>;
  readonly requiredCapabilities?: readonly string[];
  readonly optionalCapabilities?: readonly string[];
  readonly agentDefinition?: AgentDefinition;
  readonly promptPacks?: readonly PromptPack[];
  readonly schedule?: ScheduleDeclaration;
  readonly ui?: JsonObject;
}

/** Injectable compilation dependencies that do not affect canonical IR. */
export interface CompileOptions {
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
  readonly handlersDigest?: string;
  readonly handlerBundleDigest?: string;
  readonly revision?: string;
}

/** A sealed builder compilation result. */
export interface WorkflowCompileResult {
  readonly manifest: DefinitionManifest;
  readonly handlers: WorkerHandlerRegistry;
  readonly diagnostics: readonly AuthoringDiagnostic[];
}

interface MutableBuilderState {
  readonly nodes: GraphNode[];
  readonly edges: GraphEdge[];
  readonly stepHandlers: Record<string, (...args: readonly never[]) => unknown>;
  readonly branchHandlers: Record<string, (...args: readonly never[]) => unknown>;
  readonly migrationHandlers: Record<string, (...args: readonly never[]) => unknown>;
  readonly scheduleHandlers: Record<string, (...args: readonly never[]) => unknown>;
  helpers: Record<string, (...args: readonly never[]) => unknown>;
  executionHooks: WorkerHandlerRegistry['executionHooks'];
  eventHooks: WorkerHandlerRegistry['eventHooks'];
  readonly extensions: ExtensionManifestEntry[];
  readonly checkpointNames: Set<string>;
  readonly metadata: Map<string, JsonObject>;
  migrationRules: readonly MigrationSpec[];
  migrationVersion: number;
  authoringExtensions: readonly WorkflowExtension[];
  readonly requiredCapabilities: Set<string>;
  readonly optionalCapabilities: Set<string>;
  agentDefinition?: AgentDefinition;
  readonly promptPacks: PromptPack[];
  readonly schedules: ScheduleDeclaration[];
  readonly streaming: StreamingStepDeclaration[];
  goalReconciliation?: GoalReconciliationSpec;
  finOps?: FinOpsConfig;
  compliance?: ComplianceConfig;
  throttling?: ThrottlingConfig;
  storage?: JsonObject;
  resilience?: JsonObject;
  readonly terminalOutcomes: Map<string, JsonObject>;
  lastNodeId: string;
  sealed: boolean;
}

function freezeJson<TValue>(value: TValue): TValue {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
  }
  return value;
}

function normalizeSchema<TValue>(
  schema: JsonSchema | StandardSchema<TValue>,
): JsonSchema {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object' };
  }
  const record = schema as unknown as Record<string, unknown>;
  if (typeof record['~standard'] === 'object') {
    const standard = record['~standard'] as {
      readonly jsonSchema?: { readonly input?: unknown; readonly output?: unknown };
    };
    const projected = standard.jsonSchema?.input ?? standard.jsonSchema?.output;
    if (projected && typeof projected === 'object') {
      return freezeJson(projected as JsonSchema);
    }
  }
  const candidateKeys = ['$id', '$schema', 'type', 'properties', 'required', 'items', 'additionalProperties', 'enum', 'const'];
  if (candidateKeys.some(key => Object.hasOwn(record, key))) {
    return freezeJson(record as unknown as JsonSchema);
  }
  if (typeof (schema as unknown as { readonly toJSON?: unknown }).toJSON === 'function') {
    const toJSON = (schema as unknown as { readonly toJSON: () => unknown }).toJSON;
    const projected = toJSON.call(schema);
    if (projected && typeof projected === 'object') {
      return freezeJson(projected as JsonSchema);
    }
  }
  return { type: 'object' };
}

function normalizeRetry(policy: RetryPolicy | undefined): RetryPolicy | undefined {
  if (policy === undefined) {
    return undefined;
  }
  if (policy.maximumAttempts !== undefined) {
    if (
      !Number.isFinite(policy.maximumAttempts) ||
      !Number.isInteger(policy.maximumAttempts) ||
      policy.maximumAttempts < 1 ||
      policy.maximumAttempts > 5
    ) {
      throw new RangeError('maximumAttempts must be an integer in [1, 5].');
    }
  }
  if (policy.backoffCoefficient !== undefined) {
    if (!Number.isFinite(policy.backoffCoefficient)) {
      throw new RangeError('backoffCoefficient must be finite.');
    }
  }
  for (const timeout of [
    policy.startToCloseTimeoutMs,
    policy.scheduleToCloseTimeoutMs,
  ]) {
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0 || timeout > 86_400_000)) {
      throw new RangeError('step timeout must be finite, positive, and at most 24h.');
    }
  }
  return freezeJson({
    ...policy,
    backoffCoefficient:
      policy.backoffCoefficient === undefined
        ? undefined
        : Math.min(4, Math.max(1, policy.backoffCoefficient)),
  });
}

function normalizePromptContext(
  spec: StepPromptContextSpec | undefined,
): StepPromptContextSpec | undefined {
  if (spec === undefined) {
    return undefined;
  }
  if (!Array.isArray(spec.sources) || spec.sources.length === 0) {
    throw new TypeError('promptContext.sources must contain at least one source.');
  }
  const totalBudgetChars = spec.totalBudgetChars ?? 32_000;
  if (
    !Number.isSafeInteger(totalBudgetChars) ||
    totalBudgetChars <= 0
  ) {
    throw new RangeError('promptContext.totalBudgetChars must be a positive integer.');
  }
  if (
    spec.requireCompleteEvidence !== undefined &&
    typeof spec.requireCompleteEvidence !== 'boolean'
  ) {
    throw new TypeError('promptContext.requireCompleteEvidence must be boolean.');
  }
  const sources = spec.sources.map((source: PromptContextSourceSpec) => {
    if (
      source === null ||
      typeof source !== 'object' ||
      !['catalog', 'techdocs', 'kubernetes'].includes(source.kind)
    ) {
      throw new TypeError('promptContext source kind must be catalog, techdocs, or kubernetes.');
    }
    if (typeof source.sourceId !== 'string' || source.sourceId.trim().length === 0) {
      throw new TypeError('promptContext sourceId must be a non-blank string.');
    }
    const maxChars = source.maxChars ?? 16_000;
    if (!Number.isSafeInteger(maxChars) || maxChars <= 0) {
      throw new RangeError('promptContext source maxChars must be a positive integer.');
    }
    if (maxChars > totalBudgetChars) {
      throw new RangeError('promptContext source maxChars cannot exceed totalBudgetChars.');
    }
    const sourceRevision = source.sourceRevision ?? 'latest';
    if (
      typeof sourceRevision !== 'string' ||
      sourceRevision.trim().length === 0
    ) {
      throw new TypeError('promptContext sourceRevision must be a non-blank string.');
    }
    if (source.required !== undefined && typeof source.required !== 'boolean') {
      throw new TypeError('promptContext source required must be boolean.');
    }
    if (
      source.expectedAttachmentCount !== undefined &&
      (!Number.isSafeInteger(source.expectedAttachmentCount) ||
        source.expectedAttachmentCount < 0)
    ) {
      throw new RangeError(
        'promptContext expectedAttachmentCount must be a non-negative integer.',
      );
    }
    if (
      source.ranges !== undefined &&
      (!Array.isArray(source.ranges) ||
        source.ranges.some(range =>
          range === null ||
          typeof range !== 'object' ||
          !Number.isSafeInteger(range.start) ||
          range.start < 0 ||
          !Number.isSafeInteger(range.end) ||
          range.end <= range.start
        ))
    ) {
      throw new RangeError('promptContext ranges must contain positive half-open bounds.');
    }
    const normalized: PromptContextSourceSpec = Object.freeze({
      kind: source.kind,
      sourceId: source.sourceId,
      sourceRevision,
      required: source.required ?? false,
      maxChars,
      ...(source.ranges === undefined
        ? {}
        : { ranges: Object.freeze(source.ranges.map(range =>
            Object.freeze({ start: range.start, end: range.end }),
          )) }),
      ...(source.expectedAttachmentCount === undefined
        ? {}
        : { expectedAttachmentCount: source.expectedAttachmentCount }),
    });
    return normalized;
  });
  return Object.freeze({
    sources: Object.freeze(sources),
    totalBudgetChars,
    requireCompleteEvidence: spec.requireCompleteEvidence ?? false,
  });
}

function sha256Fallback(value: unknown): string {
  return sha256Hex(canonicalJsonStringify(value));
}

function compileHandlersDigest(
  state: MutableBuilderState,
  supplied: string | undefined,
): string {
  if (supplied !== undefined) {
    if (typeof supplied !== 'string' || supplied.length === 0) {
      throw new TypeError('handlersDigest must be a non-empty string.');
    }
    return supplied;
  }
  const records = new Map<string, { readonly ref: string; readonly kind: string }>();
  for (const ref of Object.keys(state.stepHandlers)) {
    records.set(ref, { ref, kind: 'step' });
  }
  for (const node of state.nodes) {
    if (node.type === 'step' && !records.has(node.handlerRef)) {
      records.set(node.handlerRef, {
        ref: node.handlerRef,
        kind: typeof node.config?.['kind'] === 'string'
          ? node.config['kind']
          : 'registered',
      });
    }
  }
  for (const ref of Object.keys(state.branchHandlers)) {
    records.set(ref, { ref, kind: 'branch' });
  }
  for (const ref of Object.keys(state.migrationHandlers)) {
    records.set(ref, { ref, kind: 'migration' });
  }
  for (const ref of Object.keys(state.helpers)) {
    records.set(`helper:${ref}`, { ref: `helper:${ref}`, kind: 'helper' });
  }
  return sha256Fallback({
    records: [...records.values()].sort((left, right) =>
      left.ref.localeCompare(right.ref),
    ),
    execution: state.executionHooks.map(hook => ({
      name: hook.name,
      category: 'execution',
    })),
    events: state.eventHooks.map(hook => ({
      name: hook.name,
      category: 'events',
    })),
  });
}

function deepFreeze<TValue>(value: TValue): TValue {
  if (value !== null && typeof value === 'object') {
    const record = value as unknown as Record<string, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      deepFreeze(record[key as string]);
    }
    Object.freeze(value);
  }
  return value;
}

/**
 * Fluent, portable workflow builder.
 *
 * Building is mutable only before compile; `.compile()` seals the builder and
 * returns a data-only manifest plus a worker-only handler registry.
 */
export class WorkflowBuilder<
  TInput,
  TState,
  TCurrentState = TState,
  THelpers = Record<never, never>,
> {
  private readonly state: MutableBuilderState;
  private readonly inputSchema: JsonSchema;
  private readonly stateSchema: JsonSchema;
  private readonly definitionId: string;
  private readonly seedRevision: string;

  public constructor(
    config: WorkflowConfig<TInput, TState>,
  ) {
    const requiredCapabilities = new Set(config.requiredCapabilities ?? []);
    const overlappingCapability = (config.optionalCapabilities ?? [])
      .find(capability => requiredCapabilities.has(capability));
    if (overlappingCapability) {
      throw new TypeError(`Capability "${overlappingCapability}" cannot be both required and optional.`);
    }
    if (config.agentDefinition) {
      const errors = validateAgentDefinition(config.agentDefinition);
      if (errors.length > 0) throw new TypeError(errors.join(','));
      assertMonotonicCapabilityNarrowing(
        config.agentDefinition,
        {
          requiredCapabilities: config.requiredCapabilities,
          optionalCapabilities: config.optionalCapabilities,
        },
      );
    }
    this.definitionId = config.definitionId ?? config.id ?? config.name ?? 'workflow';
    this.seedRevision = config.revision ?? '1';
    this.inputSchema = normalizeSchema(config.inputSchema);
    this.stateSchema = normalizeSchema(config.stateSchema);
    this.state = {
      nodes: [],
      edges: [],
      stepHandlers: {},
      branchHandlers: {},
      migrationHandlers: {},
      scheduleHandlers: {},
      helpers: {},
      executionHooks: [],
      eventHooks: [],
      extensions: [],
      checkpointNames: new Set(),
      metadata: new Map(),
      migrationRules: [],
      migrationVersion: 1,
      authoringExtensions: [],
      requiredCapabilities,
      optionalCapabilities: new Set(config.optionalCapabilities ?? []),
      promptPacks: [...(config.promptPacks ?? [])],
      schedules: config.schedule ? [config.schedule] : [],
      agentDefinition: config.agentDefinition,
      streaming: [],
      terminalOutcomes: new Map(),
      lastNodeId: '',
      sealed: false,
    };
  }

  private assertMutable(): void {
    if (this.state.sealed) {
      throw new Error('WorkflowBuilder is sealed after compile().');
    }
  }

  private addEdge(sourceNodeId: string, targetNodeId: string, kind: GraphEdge['kind'] = 'next'): void {
    this.state.edges.push({ sourceNodeId, targetNodeId, kind });
  }

  /**
   * Adds a deterministic, capability, or reasoning step.
   */
  public addStep<TDelta extends Partial<TState> = Partial<TState>>(
    id: string,
    spec:
      | StepSpec<TState, DeepReadonly<TCurrentState>, TDelta, THelpers>
      | ((input: DeepReadonly<TCurrentState>, context: WorkflowStepContext<THelpers>) => TDelta | Promise<TDelta>),
  ): WorkflowBuilder<TInput, TState, MergeWorkflowState<TCurrentState, TDelta>, THelpers> {
    this.assertMutable();
    if (!id || this.state.nodes.some(node => node.id === id)) {
      throw new Error(`Step ID "${id}" must be non-empty and unique.`);
    }

    const normalizedSpec =
      typeof spec === 'function'
        ? { kind: 'author' as const, handler: spec }
        : spec;
    const directRetry: RetryPolicy = {
      ...(normalizedSpec.retryPolicy ?? normalizedSpec.retry ?? {}),
      ...(normalizedSpec.maximumAttempts === undefined
        ? {}
        : { maximumAttempts: normalizedSpec.maximumAttempts }),
      ...(normalizedSpec.backoffCoefficient === undefined
        ? {}
        : { backoffCoefficient: normalizedSpec.backoffCoefficient }),
    };
    const retry = normalizeRetry(
      Object.keys(directRetry).length === 0 ? undefined : directRetry,
    );
    const timeout =
      typeof normalizedSpec.timeout === 'number'
        ? { startToCloseMs: normalizedSpec.timeout }
        : normalizedSpec.timeout;
    const directStartTimeout =
      normalizedSpec.startToCloseTimeout as number | undefined;
    const directScheduleTimeout =
      normalizedSpec['scheduleToCloseTimeout'] as number | undefined;
    const startToCloseMs =
      timeout?.startToCloseMs ?? directStartTimeout;
    const normalizedTimeout =
      startToCloseMs === undefined &&
      timeout?.scheduleToCloseMs === undefined &&
      directScheduleTimeout === undefined
        ? undefined
        : {
            ...(startToCloseMs === undefined ? {} : { startToCloseMs }),
            ...(timeout?.scheduleToCloseMs === undefined &&
            directScheduleTimeout === undefined
              ? {}
              : {
                  scheduleToCloseMs:
                    timeout?.scheduleToCloseMs ?? directScheduleTimeout,
                }),
          };
    if (normalizedTimeout?.startToCloseMs !== undefined &&
      (!Number.isFinite(normalizedTimeout.startToCloseMs) ||
        normalizedTimeout.startToCloseMs <= 0 ||
        normalizedTimeout.startToCloseMs > 86_400_000)) {
      throw new RangeError('step timeout must be finite, positive, and at most 24h.');
    }
    if (normalizedTimeout?.scheduleToCloseMs !== undefined &&
      (!Number.isFinite(normalizedTimeout.scheduleToCloseMs) ||
        normalizedTimeout.scheduleToCloseMs <= 0 ||
        normalizedTimeout.scheduleToCloseMs > 86_400_000)) {
      throw new RangeError('step timeout must be finite, positive, and at most 24h.');
    }

    const capabilityName =
      typeof normalizedSpec.capability === 'string'
        ? normalizedSpec.capability
        : normalizedSpec.capability?.name;
    if (capabilityName) {
      this.state.requiredCapabilities.add(capabilityName);
    }

    const handlerRef =
      normalizedSpec.handlerRef ??
      `${normalizedSpec.kind ?? 'author'}:${id}`;
    if (normalizedSpec.handler !== undefined) {
      this.state.stepHandlers[handlerRef] =
        normalizedSpec.handler as unknown as (...args: readonly never[]) => unknown;
    }
    const promptContext = normalizePromptContext(normalizedSpec.promptContext);

    const nodeConfig: JsonObject = {
      kind: normalizedSpec.kind ?? 'author',
      ...(retry === undefined ? {} : { retry: retry as unknown as JsonValue }),
      ...(normalizedTimeout === undefined ? {} : { timeout: normalizedTimeout as unknown as JsonValue }),
      ...(normalizedSpec.metadata === undefined ? {} : { metadata: normalizedSpec.metadata }),
      ...(capabilityName === undefined ? {} : { capability: capabilityName }),
      ...(normalizedSpec.reasoning === undefined ? {} : { reasoning: normalizedSpec.reasoning }),
      ...(normalizedSpec.checkpoint === undefined ? {} : { checkpoint: normalizedSpec.checkpoint as unknown as JsonValue }),
      ...(promptContext === undefined ? {} : {
        promptContext: promptContext as unknown as JsonValue,
      }),
    };
    const node: GraphNode = {
      id,
      type: 'step',
      handlerRef,
      config: nodeConfig,
    };
    this.state.nodes.push(node);
    if (this.state.lastNodeId) {
      this.addEdge(this.state.lastNodeId, id);
    }
    this.state.lastNodeId = id;

    if (normalizedSpec.checkpoint) {
      this.checkpoint(normalizedSpec.checkpoint.name, normalizedSpec.checkpoint.data);
    }
    return this as unknown as WorkflowBuilder<
      TInput,
      TState,
      MergeWorkflowState<TCurrentState, TDelta>,
      THelpers
    >;
  }

  /**
   * Adds an explicit closed exclusive-choice node.
   */
  public addChoice<TBranchState = TState>(
    id: string,
    branches:
      | readonly ChoiceBranch<TCurrentState>[]
      | Readonly<
          Record<
            string,
            | ((state: DeepReadonly<TCurrentState>) => boolean)
            | ChoiceBranch<TCurrentState>
          >
        >,
    options: ChoiceOptions = {},
  ): WorkflowBuilder<TInput, TState, TBranchState, THelpers> {
    this.assertMutable();
    if (!id || this.state.nodes.some(node => node.id === id)) {
      throw new Error(`Choice ID "${id}" must be non-empty and unique.`);
    }
    if (options.errorPolicy === 'continue' && !options.errorRoute) {
      throw new Error(
        'CHOICE_CONTINUE_REQUIRES_ERROR_ROUTE: exclusive choices cannot continue without an explicit error route.',
      );
    }

    const normalizedBranches =
      Array.isArray(branches)
        ? branches.map((branch, index) => ({
            id: branch.id ?? branch.branchId ?? `branch-${index}`,
            target: branch.target ?? branch.targetNodeId,
            predicate: branch.predicate,
            when: branch.when,
          }))
        : Object.entries(branches).map(([branchId, value]) =>
            typeof value === 'function'
              ? {
                  id: branchId,
                  predicate: undefined,
                  target: undefined,
                  when: value,
                }
              : {
                  id: value.id ?? value.branchId ?? branchId,
                  predicate: value.predicate,
                  target: value.target ?? value.targetNodeId,
                  when: value.when,
                },
          );

    if (normalizedBranches.length === 0) {
      throw new Error('Exclusive choices must declare at least one branch or an otherwise route.');
    }
    for (const branch of normalizedBranches) {
      if (!branch.target) {
        throw new Error(`Choice branch "${branch.id}" must declare a targetNodeId.`);
      }
    }

    const otherwise = options.otherwise ?? options.otherwiseNodeId;
    const choiceBranches = normalizedBranches.map(branch => {
      const handlerRef = `choice:${id}:${branch.id}`;
      if (branch.when) {
        this.state.branchHandlers[handlerRef] =
          branch.when as unknown as (...args: readonly never[]) => unknown;
      }
      return {
        kind: 'exclusive' as const,
        branchId: branch.id,
        targetNodeId: branch.target!,
        predicate: (branch.predicate ?? { handlerRef }) as JsonValue,
      };
    });
    const node: GraphNode = {
      id,
      type: 'choice',
      branches: choiceBranches,
      unmatched: 'no_branch_matched',
      ...(otherwise === undefined ? {} : {
        otherwise: { kind: 'otherwise', targetNodeId: otherwise },
      }),
      ...(options.errorPolicy === undefined ? {} : { errorPolicy: options.errorPolicy }),
      ...(options.errorRoute === undefined ? {} : { errorRoute: options.errorRoute }),
    };
    this.state.nodes.push(node);
    if (this.state.lastNodeId) {
      this.addEdge(this.state.lastNodeId, id);
    }
    for (const branch of choiceBranches) {
      this.addEdge(id, branch.targetNodeId, 'branch');
    }
    if (otherwise !== undefined) {
      this.addEdge(id, otherwise, 'otherwise');
    }
    if (options.errorPolicy === 'continue' && options.errorRoute !== undefined) {
      this.addEdge(id, options.errorRoute, 'error');
    }
    this.state.lastNodeId = id;
    return this as unknown as WorkflowBuilder<
      TInput,
      TState,
      TBranchState,
      THelpers
    >;
  }

  /**
   * Adds a bounded parallel fan-out/fan-in node.
   */
  public addParallelForEach<
    TItem,
    TItemResult,
    TJoin,
  >(
    id: string,
    spec: ParallelForEachSpec<TCurrentState, TItem, TItemResult, TJoin>,
  ): WorkflowBuilder<
    TInput,
    TState,
    MergeWorkflowState<
      TCurrentState,
      {
        readonly results: readonly (TItemResult | undefined)[];
        readonly join: TJoin;
      }
    >,
    THelpers
  > {
    this.assertMutable();
    if (!id || this.state.nodes.some(node => node.id === id)) {
      throw new Error(`Parallel-for-each ID "${id}" must be non-empty and unique.`);
    }
    if (spec.maxFanOutWidth !== undefined &&
      (!Number.isSafeInteger(spec.maxFanOutWidth) || spec.maxFanOutWidth < 1 || spec.maxFanOutWidth > 50)) {
      throw new RangeError('maxFanOutWidth must be in [1, 50].');
    }
    if (spec.maxConcurrentCalls !== undefined &&
      (!Number.isSafeInteger(spec.maxConcurrentCalls) || spec.maxConcurrentCalls < 1 || spec.maxConcurrentCalls > 50)) {
      throw new RangeError('maxConcurrentCalls must be in [1, 50].');
    }
    if (spec.errorPolicy === 'continue' && !spec.errorRoute) {
      throw new Error('PARALLEL_CONTINUE_REQUIRES_ERROR_ROUTE');
    }

    const joinNodeId = spec.joinNodeId ?? `${id}:join`;
    const handlerRef = spec.handlerRef ?? `parallel:${id}`;
    if (spec.handler) {
      this.state.stepHandlers[handlerRef] =
        spec.handler as unknown as (...args: readonly never[]) => unknown;
    }
    this.state.stepHandlers[`parallel_join:${id}`] =
      spec.join as unknown as (...args: readonly never[]) => unknown;
    this.state.nodes.push({
      id,
      type: 'parallel_for_each',
      itemPath: spec.itemPath,
      joinNodeId,
      config: {
        itemHandlerRef: handlerRef,
        joinHandlerRef: `parallel_join:${id}`,
        maxFanOutWidth: spec.maxFanOutWidth ?? 50,
        maxConcurrentCalls: spec.maxConcurrentCalls ?? 50,
        isolatedSnapshots: true,
        stateSchema: this.stateSchema,
        ...(spec.itemResultSchema === undefined ? {} : {
          itemResultSchema: spec.itemResultSchema,
        }),
        ...(spec.joinResultSchema === undefined ? {} : {
          joinResultSchema: spec.joinResultSchema,
        }),
      } as unknown as JsonObject,
      ...(spec.errorPolicy === undefined ? {} : { errorPolicy: spec.errorPolicy }),
      ...(spec.errorRoute === undefined ? {} : { errorRoute: spec.errorRoute }),
    });
    if (!this.state.nodes.some(node => node.id === joinNodeId)) {
      this.state.nodes.push({
        id: joinNodeId,
        type: 'step',
        handlerRef: `parallel_join:${id}`,
      });
    }
    if (this.state.lastNodeId) {
      this.addEdge(this.state.lastNodeId, id);
    }
    this.addEdge(id, joinNodeId, 'next');
    if (spec.errorPolicy === 'continue' && spec.errorRoute !== undefined) {
      this.addEdge(id, spec.errorRoute, 'error');
    }
    this.state.lastNodeId = joinNodeId;
    return this as unknown as WorkflowBuilder<
      TInput,
      TState,
      MergeWorkflowState<
        TCurrentState,
        {
          readonly results: readonly (TItemResult | undefined)[];
          readonly join: TJoin;
        }
      >,
      THelpers
    >;
  }

  /**
   * Adds a named business milestone without creating a resume/checkpoint store.
   */
  public checkpoint(name: string, data?: JsonValue, dataSchema?: JsonSchema): this {
    this.assertMutable();
    if (!name) {
      throw new Error('Checkpoint name must be non-empty.');
    }
    if (this.state.checkpointNames.has(name)) {
      throw new Error(`Checkpoint name "${name}" must be unique.`);
    }
    if (data !== undefined) {
      canonicalJsonStringify(data);
    }
    this.state.checkpointNames.add(name);
    const id = `checkpoint:${name}`;
    if (!this.state.nodes.some(node => node.id === id)) {
      this.state.nodes.push({
        id,
        type: 'checkpoint_milestone',
        milestoneRef: `checkpoint:${name}`,
        name,
        ...(data === undefined ? {} : {
          dataDigest: `sha256:${sha256Fallback(data)}`,
          ...(dataSchema === undefined ? {} : { dataSchema }),
        }),
        config: (data === undefined ? {} : {
          data,
          ...(dataSchema === undefined ? {} : { dataSchema }),
        }) as unknown as JsonObject,
      });
      if (this.state.lastNodeId) {
        this.addEdge(this.state.lastNodeId, id);
      }
      this.state.lastNodeId = id;
    }
    return this;
  }

  /** Explicit authoring alias for the durable checkpoint milestone node. */
  public checkpointMilestone(
    name: string,
    data?: JsonValue,
    dataSchema?: JsonSchema,
  ): this {
    return this.checkpoint(name, data, dataSchema);
  }

  /**
   * Adds a bounded post-test loop. Max iterations is inclusive and capped at 50.
   */
  public repeatUntil(
    id: string,
    spec: {
      readonly maxIterations?: number;
      readonly iterations?: number;
      readonly exitNodeId: string;
      readonly predicate: (state: DeepReadonly<TCurrentState>) => boolean;
    },
  ): WorkflowBuilder<TInput, TState, TState, THelpers> {
    this.assertMutable();
    const maxIterations = spec.maxIterations ?? spec.iterations;
    if (maxIterations === undefined ||
      !Number.isSafeInteger(maxIterations) ||
      maxIterations < 1 ||
      maxIterations > 50) {
      throw new RangeError('Loop iterations must be in [1, 50].');
    }
    if (!spec.exitNodeId || this.state.nodes.some(node => node.id === id)) {
      throw new Error(`Loop ID "${id}" must be unique and its exit node must be non-empty.`);
    }
    const handlerRef = `loop:${id}`;
    this.state.branchHandlers[handlerRef] =
      spec.predicate as unknown as (...args: readonly never[]) => unknown;
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef,
      boundedExit: {
        maxIterations,
        exitNodeId: spec.exitNodeId,
      },
    });
    if (this.state.lastNodeId) {
      this.addEdge(this.state.lastNodeId, id);
    }
    if (!this.state.nodes.some(node => node.id === spec.exitNodeId)) {
      this.state.nodes.push({
        id: spec.exitNodeId,
        type: 'step',
        handlerRef: `loop_exit:${id}`,
      });
    }
    this.addEdge(id, id, 'loop');
    this.addEdge(id, spec.exitNodeId, 'exit');
    this.state.lastNodeId = spec.exitNodeId;
    return this as unknown as WorkflowBuilder<TInput, TState, TState, THelpers>;
  }

  /**
   * Adds at least two isolated read-only hypothesis branches and a merge gate.
   */
  public addHypothesisFork(
    id: string,
    spec: {
      readonly branches: readonly {
        readonly id: string;
        readonly handlerRef?: string;
        readonly handler?: (state: DeepReadonly<TCurrentState>) => Partial<TState>;
        readonly resultSchema?: JsonSchema;
      }[];
      readonly merge: (results: Readonly<Record<string, Partial<TState>>>) => Partial<TState>;
      readonly mergeNodeId?: string;
      readonly mergeResultSchema?: JsonSchema;
    },
  ): this {
    this.assertMutable();
    if (spec.branches.length < 2 ||
      spec.branches.some(branch => !branch.id.trim())) {
      throw new TypeError('Hypothesis forks require at least two non-empty branches.');
    }
    const mergeNodeId = spec.mergeNodeId ?? `${id}:merge`;
    const branchIds = spec.branches.map(branch => branch.id);
    if (new Set(branchIds).size !== branchIds.length) {
      throw new TypeError('Hypothesis branch IDs must be unique.');
    }
    for (const branch of spec.branches) {
      if (branch.handler) {
        this.state.stepHandlers[branch.handlerRef ?? `hypothesis:${id}:${branch.id}`] =
          branch.handler as unknown as (...args: readonly never[]) => unknown;
      }
    }
    this.state.stepHandlers[`hypothesis_merge:${id}`] =
      spec.merge as unknown as (...args: readonly never[]) => unknown;
    this.state.nodes.push({
      id,
      type: 'parallel_for_each',
      itemPath: '/hypotheses',
      joinNodeId: mergeNodeId,
      config: {
        hypothesisFork: true,
        branchIds,
        branchHandlerRefs: spec.branches.map(branch =>
          branch.handlerRef ?? `hypothesis:${id}:${branch.id}`,
        ),
        branchResultSchemas: spec.branches.map(branch => branch.resultSchema ?? null),
        ...(spec.mergeResultSchema === undefined ? {} : {
          mergeResultSchema: spec.mergeResultSchema,
        }),
        readOnly: true,
      } as unknown as JsonObject,
    });
    this.state.nodes.push({
      id: mergeNodeId,
      type: 'step',
      handlerRef: `hypothesis_merge:${id}`,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.addEdge(id, mergeNodeId, 'next');
    this.state.lastNodeId = mergeNodeId;
    return this;
  }

  /**
   * Declares a hybrid or live-only streaming step.
   */
  public addStreamingStep<TDelta extends Partial<TState> = Partial<TState>>(
    id: string,
    handler: (
      input: DeepReadonly<TCurrentState>,
      context: WorkflowStepContext<THelpers>,
      streaming: DeepReadonly<StreamingAttemptContext>,
    ) => TDelta | Promise<TDelta>,
    options: Partial<StreamingStepDeclaration<TDelta>> = {},
  ): WorkflowBuilder<
    TInput,
    TState,
    MergeWorkflowState<TCurrentState, TDelta>,
    THelpers
  > {
    this.assertMutable();
    if (!id || this.state.nodes.some(node => node.id === id)) {
      throw new TypeError(`Streaming step ID "${id}" must be non-empty and unique.`);
    }
    const declaration: StreamingStepDeclaration<TDelta> = Object.freeze({
      delivery: options.delivery ?? 'hybrid',
      partialOnFailure: options.partialOnFailure ?? 'discard',
      ...(options.replayRetentionCeiling === undefined
        ? {}
        : { replayRetentionCeiling: options.replayRetentionCeiling }),
      finalResultSchema: options.finalResultSchema ?? this.stateSchema,
      handlerRef: options.handlerRef ?? `stream:${id}`,
      attempt: options.attempt ?? 1,
      seq: options.seq ?? 1,
    });
    if (declaration.replayRetentionCeiling !== undefined &&
      (!Number.isSafeInteger(declaration.replayRetentionCeiling) ||
        declaration.replayRetentionCeiling < 1)) {
      throw new RangeError('Replay retention ceiling must be positive.');
    }
    this.state.streaming.push(declaration);
    this.state.stepHandlers[declaration.handlerRef] =
      handler as unknown as (...args: readonly never[]) => unknown;
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef: declaration.handlerRef,
      config: {
        kind: 'streaming',
        streaming: {
          delivery: declaration.delivery,
          partialOnFailure: declaration.partialOnFailure,
          finalResultSchema: declaration.finalResultSchema,
          handlerRef: declaration.handlerRef,
          attempt: declaration.attempt,
          seq: declaration.seq,
          ...(declaration.replayRetentionCeiling === undefined
            ? {}
            : { replayRetentionCeiling: declaration.replayRetentionCeiling }),
        } as unknown as JsonValue,
      },
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this as unknown as WorkflowBuilder<
      TInput,
      TState,
      MergeWorkflowState<TCurrentState, TDelta>,
      THelpers
    >;
  }

  /** Backward-compatible concise alias for a concrete streaming step. */
  public streamStep<TDelta extends Partial<TState> = Partial<TState>>(
    id: string,
    handler: (
      input: DeepReadonly<TCurrentState>,
      context: WorkflowStepContext<THelpers>,
      streaming: DeepReadonly<StreamingAttemptContext>,
    ) => TDelta | Promise<TDelta>,
    options: Partial<StreamingStepDeclaration<TDelta>> = {},
  ): WorkflowBuilder<
    TInput,
    TState,
    MergeWorkflowState<TCurrentState, TDelta>,
    THelpers
  > {
    return this.addStreamingStep(id, handler, options);
  }

  /**
   * Declares a durable human approval gate.
   */
  public requireApproval(
    id: string,
    spec: {
      readonly responseSchema: JsonSchema;
      readonly capabilityId: string;
      readonly capabilityVersion: string;
      readonly actionDigest: string;
      readonly ttlMs: number;
    },
  ): this {
    this.assertMutable();
    if (this.state.nodes.some(node => node.id === id)) {
      throw new TypeError(`Approval ID "${id}" must be unique.`);
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(spec.actionDigest)) {
      throw new TypeError('Approval action digest must be SHA-256 prefixed.');
    }
    if (!Number.isSafeInteger(spec.ttlMs) || spec.ttlMs < 1) {
      throw new RangeError('Approval TTL must be positive.');
    }
    this.state.nodes.push({
      id,
      type: 'approval',
      approvalRef: `approval:${id}`,
      config: {
        responseSchema: spec.responseSchema,
        capabilityId: spec.capabilityId,
        capabilityVersion: spec.capabilityVersion,
        actionDigest: spec.actionDigest,
        ttlMs: spec.ttlMs,
      } as unknown as JsonObject,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /** Explicit authoring alias for the durable approval gate node. */
  public approvalGate(
    id: string,
    spec: Parameters<WorkflowBuilder<TInput, TState, TCurrentState, THelpers>['requireApproval']>[1],
  ): this {
    return this.requireApproval(id, spec);
  }

  /** Declares a clarification suspension with a typed response schema. */
  public requireClarification(
    id: string,
    spec: { readonly prompt: string; readonly responseSchema: JsonSchema; readonly ttlMs: number },
  ): this {
    this.assertMutable();
    if (!spec.prompt.trim() || !Number.isSafeInteger(spec.ttlMs) || spec.ttlMs < 1) {
      throw new TypeError('Clarification prompt and positive TTL are required.');
    }
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef: `clarification:${id}`,
      config: spec as unknown as JsonObject,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /** Declares a re-consent suspension for lost standing or credentials. */
  public requireReConsent(
    id: string,
    spec: {
      readonly reason: 'reauth_required' | 'standing_expired';
      readonly reverifiedTarget: string;
      readonly ttlMs: number;
    },
  ): this {
    this.assertMutable();
    if (!spec.reverifiedTarget.trim() || !Number.isSafeInteger(spec.ttlMs) || spec.ttlMs < 1) {
      throw new TypeError('Re-consent target and positive TTL are required.');
    }
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef: `re_consent:${id}`,
      config: spec as unknown as JsonObject,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /**
   * Declares a verification signal gate with schema and timeout metadata.
   */
  public addSignal(
    id: string,
    spec: {
      readonly signalName: string;
      readonly responseSchema: JsonSchema;
      readonly timeoutMs: number;
      readonly onTimeout: string;
      readonly correlationKey: string;
    },
  ): this {
    this.assertMutable();
    if (!spec.signalName || !spec.correlationKey || spec.timeoutMs < 1) {
      throw new TypeError('Signal name, correlation key, and positive timeout are required.');
    }
    this.state.nodes.push({
      id,
      type: 'external_signal',
      signalName: spec.signalName,
      correlationKey: spec.correlationKey,
      responseSchema: spec.responseSchema,
      timeoutMs: spec.timeoutMs,
      onTimeout: spec.onTimeout,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /** Backward-compatible name for the durable external signal gate. */
  public waitForSignal(
    id: string,
    spec: Parameters<WorkflowBuilder<TInput, TState, TCurrentState, THelpers>['addSignal']>[1],
  ): this {
    return this.addSignal(id, spec);
  }

  /** Explicit authoring alias for the durable external signal node. */
  public externalSignal(
    id: string,
    spec: Parameters<WorkflowBuilder<TInput, TState, TCurrentState, THelpers>['addSignal']>[1],
  ): this {
    return this.addSignal(id, spec);
  }

  /**
   * Declares a separately revisioned child workflow.
   */
  public addSubflow(
    id: string,
    definitionRef: DefinitionRef,
  ): this {
    this.assertMutable();
    if (!definitionRef.definitionId || !definitionRef.manifestDigest || !definitionRef.handlersDigest) {
      throw new TypeError('Subflow requires a complete pinned definitionRef.');
    }
    this.state.nodes.push({
      id,
      type: 'subflow',
      definitionRef,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /**
   * Adds typed prompt packs to the immutable manifest.
   */
  public usePromptPacks(packs: readonly PromptPack[]): this {
    this.assertMutable();
    for (const pack of packs) {
      const errors = validatePromptPack(pack);
      if (errors.length > 0) throw new TypeError(errors.join(','));
      if (this.state.promptPacks.some(existing => existing.packId === pack.packId)) {
        throw new TypeError('Prompt pack IDs must be unique.');
      }
      this.state.promptPacks.push(pack);
    }
    return this;
  }

  /** Adds a declarative schedule template without activating it. */
  public declareSchedule(declaration: ScheduleDeclaration): this {
    this.assertMutable();
    compileScheduleTemplate(declaration);
    this.state.schedules.push(declaration);
    if (declaration.prefilter) {
      this.state.scheduleHandlers[`schedule:${this.state.schedules.length - 1}:prefilter`] =
        declaration.prefilter as unknown as (...args: readonly never[]) => unknown;
    }
    return this;
  }

  /** Adds or replaces accumulated helper dictionaries. */
  public useHelpers<TNewHelpers extends object>(
    helpers: TNewHelpers & HelperDictionaryConstraint<TNewHelpers>,
  ): WorkflowBuilder<
    TInput,
    TState,
    TCurrentState,
    THelpers & TNewHelpers
  > {
    this.assertMutable();
    const accumulated = { ...this.state.helpers };
    for (const [name, helper] of Object.entries(helpers)) {
      if (typeof helper !== 'function') {
        throw new TypeError(`Helper "${name}" must be a function with a leading context.`);
      }
      if (Object.hasOwn(this.state.helpers, name)) {
        throw new TypeError(`Helper "${name}" cannot replace an accumulated helper.`);
      }
      accumulated[name] =
        helper as (...args: readonly never[]) => unknown;
    }
    this.state.helpers = deepFreeze(accumulated);
    return this as unknown as WorkflowBuilder<
      TInput,
      TState,
      TCurrentState,
      THelpers & TNewHelpers
    >;
  }

  /** Compiles decimal-safe FinOps guardrails. */
  public configureFinOps(config: FinOpsConfig): this {
    this.assertMutable();
    this.state.finOps = compileFinOps(config);
    return this;
  }

  /** Adds monotonic compliance restrictions. */
  public configureCompliance(config: ComplianceConfig): this {
    this.assertMutable();
    this.state.compliance = compileCompliance(config);
    return this;
  }

  /** Compiles author ceilings that cannot exceed platform throttling. */
  public configureThrottling(config: ThrottlingConfig): this {
    this.assertMutable();
    this.state.throttling = compileThrottling(config);
    return this;
  }

  /** Declares validated rollover/storage bounds. */
  public configureStorage(config: {
    readonly historyLimitBytes?: number;
    readonly historyLimitEvents?: number;
    readonly maxInlinePayloadBytes?: number;
  }): this {
    this.assertMutable();
    for (const value of Object.values(config)) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError('Storage limits must be positive integers.');
      }
    }
    if (config.maxInlinePayloadBytes !== undefined && config.maxInlinePayloadBytes > 5 * 1024 * 1024) {
      throw new RangeError('Oversized inline payloads must use ArtifactRef claim checks.');
    }
    this.state.storage = Object.freeze({ ...config });
    return this;
  }

  /** Compiles bounded resilience settings. */
  public configureResilience(config: ResilienceConfig & { readonly circuitBreakers?: unknown }): this {
    this.assertMutable();
    if ('circuitBreakers' in config) {
      throw new TypeError('Author-level circuit breakers are not supported.');
    }
    this.state.resilience = compileResilience(config) as unknown as JsonObject;
    return this;
  }

  /** Declares an explicit named terminal outcome. */
  public setTerminalOutcome(
    name: string,
    spec:
      | { readonly handlerRef?: string; readonly targetNodeId?: string }
      | ((
          state: DeepReadonly<TCurrentState>,
          context: WorkflowStepContext<THelpers>,
        ) => void | Promise<void>) = {},
    options: { readonly targetNodeId?: string } = {},
  ): this {
    this.assertMutable();
    if (!name.trim()) throw new TypeError('Terminal outcome name is required.');
    if (this.state.terminalOutcomes.has(name)) throw new TypeError('Terminal outcome names must be unique.');
    const handler = typeof spec === 'function' ? spec : undefined;
    const normalizedSpec = typeof spec === 'function'
      ? { targetNodeId: options.targetNodeId }
      : spec;
    this.state.terminalOutcomes.set(name, Object.freeze({ ...normalizedSpec }));
    const handlerRef = normalizedSpec.handlerRef ?? `terminal:${name}`;
    if (handler) {
      this.state.stepHandlers[handlerRef] =
        handler as unknown as (...args: readonly never[]) => unknown;
    } else {
      this.state.stepHandlers[handlerRef] = () => undefined;
    }
    const id = `terminal:${name}`;
    if (!this.state.nodes.some(node => node.id === id)) {
      this.state.nodes.push({
        id,
        type: 'step',
        handlerRef,
        config: {
          terminalOutcome: name,
          resultContract: 'void',
          ...(normalizedSpec.targetNodeId === undefined ? {} : {
            targetNodeId: normalizedSpec.targetNodeId,
          }),
        },
      });
      if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
      this.state.lastNodeId = id;
    }
    return this;
  }

  /** Opts this ordinary graph into the one-loop reconciliation wrapper. */
  public withGoalReconciliation(spec: GoalReconciliationSpec): this {
    this.assertMutable();
    compileGoalRevision(spec);
    this.state.goalReconciliation = deepFreeze(spec);
    return this;
  }

  /**
   * Adds an explicit worker-dispatched reconciliation node.
   *
   * Use `.withGoalReconciliation()` for the ordinary-graph outer-loop wrapper;
   * this primitive is for graphs that intentionally model reconciliation as
   * a single concrete Activity.
   */
  public goalReconcile(
    idOrSpec: string | GoalReconciliationSpec,
    suppliedSpec?: GoalReconciliationSpec,
  ): this {
    this.assertMutable();
    const id =
      typeof idOrSpec === 'string' ? idOrSpec : `goal-reconcile:${idOrSpec.contract.goalId}`;
    const spec = typeof idOrSpec === 'string' ? suppliedSpec : idOrSpec;
    if (spec === undefined) {
      throw new TypeError('Goal reconciliation spec is required.');
    }
    if (!id.trim() || this.state.nodes.some(node => node.id === id)) {
      throw new TypeError('Goal reconciliation ID must be non-empty and unique.');
    }
    const revision = compileGoalRevision(spec);
    this.state.goalReconciliation = deepFreeze(spec);
    const handlerRef = `goal_reconcile:${id}`;
    const workerInput: GoalReconcileWorkerInput = {
      kind: 'goal_reconcile',
      contractDigest: revision.contractDigest,
      goalId: revision.goalId,
      goalRevision: revision.revision,
      repairEntry: spec.repairEntry,
    };
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef,
      config: workerInput,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /** Declares an agent/profile definition as manifest metadata. */
  public setAgentDefinition(definition: AgentDefinition): this {
    this.assertMutable();
    const errors = validateAgentDefinition(definition);
    if (errors.length > 0) throw new TypeError(errors.join(','));
    this.state.agentDefinition = deepFreeze(definition);
    return this;
  }

  /** Declares a logical vector search Activity. */
  public vectorSearch(
    id: string,
    spec: {
      readonly store: string;
      readonly embeddingProfile: string;
      readonly topK?: number;
      readonly filter?: JsonObject;
    },
  ): this {
    this.assertMutable();
    if (!spec.store.trim() || !spec.embeddingProfile.trim()) {
      throw new TypeError('Vector store and embedding profile are required.');
    }
    if (spec.topK !== undefined && (!Number.isSafeInteger(spec.topK) || spec.topK < 1 || spec.topK > 100)) {
      throw new RangeError('topK must be in [1, 100].');
    }
    this.state.requiredCapabilities.add(`platform.vector.search:${spec.store}`);
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef: `vector_search:${id}`,
      config: {
        ...spec,
        kind: 'vector_search',
        capability: `platform.vector.search:${spec.store}`,
      } as unknown as JsonObject,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /** Declares a logical tenant-bound vector upsert Activity. */
  public vectorUpsert(
    id: string,
    spec: {
      readonly store: string;
      readonly embeddingProfile: string;
      readonly values: readonly JsonObject[];
    },
  ): this {
    this.assertMutable();
    if (!spec.store.trim() || !spec.embeddingProfile.trim()) {
      throw new TypeError('Vector store and embedding profile are required.');
    }
    this.state.requiredCapabilities.add(`platform.vector.upsert:${spec.store}`);
    this.state.nodes.push({
      id,
      type: 'step',
      handlerRef: `vector_upsert:${id}`,
      config: {
        ...spec,
        kind: 'vector_upsert',
        capability: `platform.vector.upsert:${spec.store}`,
      } as unknown as JsonObject,
    });
    if (this.state.lastNodeId) this.addEdge(this.state.lastNodeId, id);
    this.state.lastNodeId = id;
    return this;
  }

  /**
   * Declares explicit forward-only state migrations.
   */
  public configureVersion(spec: VersionMigrationSpec): this {
    this.assertMutable();
    if (!Number.isSafeInteger(spec.currentVersion) || spec.currentVersion < 1) {
      throw new RangeError('currentVersion must be a positive integer.');
    }
    const migrations = [...spec.migrations] as readonly MigrationSpec[];
    if (migrations.length === 0) {
      throw new RangeError('A migration declaration requires at least one migration rule.');
    }
    for (let index = 0; index < migrations.length; index += 1) {
      const migration = migrations[index]!;
      const from = typeof migration.fromRevision === 'number'
        ? migration.fromRevision
        : Number.parseInt(String(migration.fromRevision).replace(/^v/, ''), 10);
      const to = typeof migration.toRevision === 'number'
        ? migration.toRevision
        : Number.parseInt(String(migration.toRevision).replace(/^v/, ''), 10);
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to !== from + 1) {
        throw new Error('Migration rules must form a complete contiguous forward-only chain.');
      }
      if (index === 0 && from !== 1) {
        throw new Error('Migration rules must form a complete contiguous forward-only chain.');
      }
      if (index > 0) {
        const previous = migrations[index - 1]!;
        const previousTo = typeof previous.toRevision === 'number'
          ? previous.toRevision
          : Number.parseInt(String(previous.toRevision).replace(/^v/, ''), 10);
        if (from !== previousTo) {
          throw new Error('Migration rules must form a complete contiguous forward-only chain.');
        }
      }
      const last = migrations[migrations.length - 1]!;
      const lastTo = typeof last.toRevision === 'number'
        ? last.toRevision
        : Number.parseInt(String(last.toRevision).replace(/^v/, ''), 10);
      if (lastTo !== spec.currentVersion) {
        throw new Error('Migration rules must form a complete contiguous forward-only chain.');
      }
    }
    this.state.migrationRules = migrations;
    this.state.migrationVersion = spec.currentVersion;
    for (const migration of migrations) {
      const ref = migration.handlerRef ??
        `migration:${String(migration.fromRevision)}:${String(migration.toRevision)}`;
      this.state.migrationHandlers[ref] =
        migration.upcast as unknown as (...args: readonly never[]) => unknown;
    }
    return this;
  }

  /**
   * Registers the sole categorized author extension API.
   */
  public extend(extension: WorkflowExtension): this {
    this.assertMutable();
    if (!extension.name || !extension.version) {
      throw new Error('Extension name and version are required.');
    }
    const hookCategories: ExtensionManifestEntry['hookCategories'] = [];
    if (extension.authoring) {
      (hookCategories as ('authoring' | 'execution' | 'events')[]).push('authoring');
    }
    if (extension.execution) {
      (hookCategories as ('authoring' | 'execution' | 'events')[]).push('execution');
      this.state.executionHooks = [
        ...this.state.executionHooks,
        { name: extension.name, wrapStep: extension.execution.wrapStep },
      ];
    }
    if (extension.events) {
      (hookCategories as ('authoring' | 'execution' | 'events')[]).push('events');
      this.state.eventHooks = [
        ...this.state.eventHooks,
        { name: extension.name, transformEvent: extension.events.transformEvent },
      ];
    }
    this.state.extensions.push({
      name: extension.name,
      version: extension.version,
      hookCategories,
      ...(extension.uiBadge === undefined ? {} : { uiBadge: extension.uiBadge }),
    });
    if (extension.authoring) {
      (this.state as MutableBuilderState & {
        authoringExtensions: readonly WorkflowExtension[];
      }).authoringExtensions = [
        ...this.state.authoringExtensions,
        extension,
      ];
    }
    return this;
  }

  /**
   * Seals the builder, runs compile-only authoring hooks, validates Graph IR,
   * and returns the public manifest and worker-only handler registry.
   */
  public compile(options: CompileOptions = {}): WorkflowCompileResult {
    if (this.state.sealed) {
      throw new Error('WorkflowBuilder is already sealed.');
    }
    this.state.sealed = true;
    if (this.state.nodes.length === 0) {
      throw new Error('A workflow must contain at least one graph node.');
    }
    const overlappingCapability = [...this.state.requiredCapabilities]
      .find(capability => this.state.optionalCapabilities.has(capability));
    if (overlappingCapability) {
      throw new TypeError(
        `Capability "${overlappingCapability}" cannot be both required and optional.`,
      );
    }
    if (this.state.agentDefinition) {
      assertMonotonicCapabilityNarrowing(
        this.state.agentDefinition,
        {
          requiredCapabilities: [...this.state.requiredCapabilities],
          optionalCapabilities: [...this.state.optionalCapabilities],
        },
      );
    }
    if (!this.state.nodes.some(node => node.id === this.state.nodes[0]?.id)) {
      throw new Error('A workflow entry node is required.');
    }
    const entryNodeId = this.state.nodes[0]!.id;

    const diagnostics: AuthoringDiagnostic[] = [];
    for (const node of this.state.nodes) {
      if (node.type !== 'step') {
        continue;
      }
      const descriptor: ReadonlyStepDescriptor = deepFreeze({
        id: node.id,
        kind: node.type,
        handlerRef: node.handlerRef,
        metadata: this.state.metadata.get(node.id) ?? {},
      });
      for (const extension of this.state.authoringExtensions) {
        const result = extension.authoring?.onStepAdded(descriptor);
        if (result === undefined) {
          continue;
        }
        const hookResult = Array.isArray(result)
          ? { diagnostics: result }
          : result;
        if ('metadata' in hookResult && hookResult.metadata !== undefined) {
          const metadata = deepFreeze(hookResult.metadata);
          this.state.metadata.set(node.id, metadata);
        }
        if ('diagnostics' in hookResult) {
          for (const diagnostic of hookResult.diagnostics ?? []) {
            const timestampMs = diagnostic.timestampMs ??
              options.clock?.nowMs();
            const id = diagnostic.id ?? options.idGenerator?.nextId();
            diagnostics.push({
              ...diagnostic,
              ...(timestampMs === undefined ? {} : { timestampMs }),
              ...(id === undefined ? {} : { id }),
              ...(diagnostic.stepId === undefined ? { stepId: node.id } : {}),
            });
          }
        }
      }
    }

    const errorDiagnostics = diagnostics.filter(diagnostic => diagnostic.severity === 'error');
    if (errorDiagnostics.length > 0) {
      throw new Error(
        `AuthoringDiagnosticError: ${errorDiagnostics.map(diagnostic => `${diagnostic.code}: ${diagnostic.message}`).join('; ')}`,
      );
    }

    for (const node of this.state.nodes) {
      if (this.state.metadata.has(node.id)) {
        (node as GraphNode & { config: JsonObject }).config = {
          ...node.config,
          metadata: this.state.metadata.get(node.id)!,
        };
      }
    }

    const graphNodeIds = new Set(this.state.nodes.map(node => node.id));
    for (const [name, outcome] of this.state.terminalOutcomes) {
      const target = outcome['targetNodeId'];
      if (typeof target === 'string' &&
          target !== name &&
          !graphNodeIds.has(target)) {
        throw new Error(`TERMINAL_OUTCOME_TARGET_UNREACHABLE:${name}:${target}`);
      }
    }
    const terminalNodeIds = new Set([...this.state.terminalOutcomes.keys()]
      .map(name => `terminal:${name}`));
    const terminalWithSuccessor = this.state.edges.find(edge =>
      terminalNodeIds.has(edge.sourceNodeId),
    );
    if (terminalWithSuccessor) {
      throw new Error(
        `TERMINAL_OUTCOME_CANNOT_CONTINUE:${terminalWithSuccessor.sourceNodeId}`,
      );
    }
    if (this.state.throttling) {
      const concurrencyCeiling =
        this.state.throttling.maxConcurrentCalls ??
        this.state.throttling.callsPerMinute;
      if (concurrencyCeiling !== undefined) {
        for (const node of this.state.nodes) {
          if (node.type !== 'parallel_for_each' || !node.config) continue;
          const configured = node.config['maxConcurrentCalls'];
          if (typeof configured === 'number' &&
              configured > concurrencyCeiling) {
            (node as GraphNode & { config: JsonObject }).config = {
              ...node.config,
              maxConcurrentCalls: concurrencyCeiling,
            } as JsonObject;
          }
        }
      }
    }
    for (const node of this.state.nodes) {
      if (node.type === 'external_signal' &&
          !['cancel', 'timeout'].includes(node.onTimeout) &&
          !graphNodeIds.has(node.onTimeout)) {
        throw new Error(`EXTERNAL_SIGNAL_TIMEOUT_TARGET_UNREACHABLE:${node.id}`);
      }
    }

    const graphIR: SerializedGraphIR = deepFreeze({
      irVersion: 1,
      entryNodeId,
      nodes: this.state.nodes,
      edges: this.state.edges,
    });
    const graphDiagnostics = validateGraphIR(graphIR);
    if (graphDiagnostics.length > 0) {
      throw new Error(
        `GraphIRValidationError: ${graphDiagnostics.map(diagnostic => `${diagnostic.code}: ${diagnostic.message}`).join('; ')}`,
      );
    }

    const handlersDigest = compileHandlersDigest(
      this.state,
      options.handlersDigest ?? options.handlerBundleDigest,
    );
    const promptPacks = deepFreeze(this.state.promptPacks.map(pack =>
      ({
        ...pack,
        templates: pack.templates.map(template => {
          const { inline: _inline, ...portable } = template;
          void _inline;
          return portable;
        }),
        packDigest: computePromptPackDigest(pack),
      }) as unknown as JsonObject,
    ));
    const schedules = deepFreeze(this.state.schedules.map((schedule, index) => {
      const { prefilter: _prefilter, ...portable } = schedule;
      void _prefilter;
      return {
        ...portable,
        ...(schedule.prefilter === undefined ? {} : {
          prefilterRef: `schedule:${index}:prefilter`,
        }),
      } as unknown as JsonObject;
    }));
    const promptProvenance = this.state.promptPacks.length === 0
      ? undefined
      : compilePromptProvenance(this.state.promptPacks, 'compile-time');
    const promptProvenanceProjection = promptProvenance === undefined
      ? undefined
      : {
          promptHash: promptProvenance.promptHash,
          promptVersion: promptProvenance.promptVersion,
          ...(promptProvenance.skillBundleVersion === undefined ? {} : {
            skillBundleVersion: promptProvenance.skillBundleVersion,
          }),
          ...(promptProvenance.skillDigest === undefined ? {} : {
            skillDigest: promptProvenance.skillDigest,
          }),
        };
    const publicAgentDefinition = this.state.agentDefinition === undefined
      ? undefined
      : toPublicAgentDefinition(this.state.agentDefinition);
    const streaming = deepFreeze(this.state.streaming.map(stream => ({
      delivery: stream.delivery,
      partialOnFailure: stream.partialOnFailure,
      finalResultSchema: stream.finalResultSchema,
      handlerRef: stream.handlerRef,
      attempt: stream.attempt,
      seq: stream.seq,
      ...(stream.replayRetentionCeiling === undefined
        ? {}
        : { replayRetentionCeiling: stream.replayRetentionCeiling }),
    }) as unknown as JsonObject));
    const policies = deepFreeze({
      ...(this.state.finOps === undefined ? {} : { finOps: this.state.finOps }),
      ...(this.state.compliance === undefined ? {} : { compliance: this.state.compliance }),
      ...(this.state.throttling === undefined ? {} : { throttling: this.state.throttling }),
      ...(this.state.storage === undefined ? {} : { storage: this.state.storage }),
      ...(this.state.resilience === undefined ? {} : { resilience: this.state.resilience }),
      terminalOutcomes: [...this.state.terminalOutcomes.keys()],
    } as unknown as JsonObject);
    const goalProjection = this.state.goalReconciliation === undefined
      ? undefined
      : compileGoalRevision(this.state.goalReconciliation);
    const promptContextSources = this.state.nodes
      .filter((node): node is Extract<GraphNode, { readonly type: 'step' }> =>
        node.type === 'step',
      )
      .flatMap(node => {
        const promptContext = node.config?.['promptContext'] as
          StepPromptContextSpec | undefined;
        return promptContext?.sources ?? [];
      });
    const manifestContent = deepFreeze({
      graphIR,
      inputJsonSchema: this.inputSchema,
      outputJsonSchema: this.stateSchema,
      extensions: [...this.state.extensions],
      ...(promptContextSources.length === 0 ? {} : {
        promptContextSources,
      }),
      promptPacks,
      ...(promptProvenanceProjection === undefined ? {} : {
        promptProvenance: promptProvenanceProjection,
      }),
      schedules,
      streaming,
      policies,
      ...(publicAgentDefinition === undefined ? {} : {
        agentDefinition: publicAgentDefinition as unknown as JsonObject,
      }),
      ...(goalProjection === undefined ? {} : {
        goalReconciliation: {
          contract: goalProjection.canonicalContract,
          contractDigest: goalProjection.contractDigest,
          goalId: goalProjection.goalId,
          repairEntry: this.state.goalReconciliation!.repairEntry,
          revision: goalProjection.revision,
        } as unknown as JsonObject,
      }),
      migrations: this.state.migrationRules.map(migration => ({
        fromRevision: migration.fromRevision,
        toRevision: migration.toRevision,
        handlerRef: migration.handlerRef ??
          `migration:${String(migration.fromRevision)}:${String(migration.toRevision)}`,
      })) as unknown as readonly JsonObject[],
      stateSchemaVersion: this.state.migrationVersion,
    });
    const manifestDigest = computeManifestDigest(manifestContent);
    const revision = sha256Fallback({
      seed: options.revision ?? this.seedRevision,
      definitionId: this.definitionId,
      manifestDigest,
      handlersDigest,
    });
    const manifest: DefinitionManifest = deepFreeze({
      manifestVersion: 1,
      definitionId: this.definitionId,
      revision,
      manifestDigest,
      handlersDigest,
      graphIR,
      inputJsonSchema: this.inputSchema,
      outputJsonSchema: this.stateSchema,
      stateSchemaVersion: this.state.migrationVersion,
      requiredCapabilities: [...this.state.requiredCapabilities].sort(),
      optionalCapabilities: [...this.state.optionalCapabilities].sort(),
      extensions: [...this.state.extensions],
      ui: {},
      ...(promptContextSources.length === 0 ? {} : {
        promptContextSources,
      }),
      promptPacks,
      ...(promptProvenanceProjection === undefined ? {} : {
        promptProvenance: promptProvenanceProjection,
      }),
      schedules,
      streaming,
      policies,
      ...(publicAgentDefinition === undefined ? {} : {
        agentDefinition: publicAgentDefinition as unknown as JsonObject,
      }),
      ...(goalProjection === undefined ? {} : {
        goalReconciliation: {
          contract: goalProjection.canonicalContract,
          contractDigest: goalProjection.contractDigest,
          goalId: goalProjection.goalId,
          repairEntry: this.state.goalReconciliation!.repairEntry,
          revision: goalProjection.revision,
        } as unknown as JsonObject,
      }),
      migrations: this.state.migrationRules.map(migration => ({
        fromRevision: migration.fromRevision,
        toRevision: migration.toRevision,
        handlerRef: migration.handlerRef ??
          `migration:${String(migration.fromRevision)}:${String(migration.toRevision)}`,
      })) as unknown as readonly JsonObject[],
    });
    const manifestDiagnostics = validateGraphIR(manifest);
    if (manifestDiagnostics.length > 0) {
      throw new Error(
        `DefinitionManifestValidationError: ${manifestDiagnostics.map(diagnostic => `${diagnostic.code}: ${diagnostic.message}`).join('; ')}`,
      );
    }

    const handlers: WorkerHandlerRegistry = {
      stepHandlers: deepFreeze({ ...this.state.stepHandlers }),
      branchHandlers: deepFreeze({ ...this.state.branchHandlers }),
      migrationHandlers: deepFreeze({ ...this.state.migrationHandlers }),
      scheduleHandlers: deepFreeze({ ...this.state.scheduleHandlers }),
      helpers: deepFreeze({ ...this.state.helpers }),
      executionHooks: deepFreeze([...this.state.executionHooks]),
      eventHooks: deepFreeze([...this.state.eventHooks]),
      steps: deepFreeze({ ...this.state.stepHandlers }),
      branches: deepFreeze({ ...this.state.branchHandlers }),
      migrations: deepFreeze({ ...this.state.migrationHandlers }),
      schedules: deepFreeze({ ...this.state.scheduleHandlers }),
    };

    return deepFreeze({ manifest, handlers, diagnostics });
  }
}

/**
 * Creates a portable fluent workflow builder.
 */
export function createWorkflow<TInput, TState>(
  config: WorkflowConfig<TInput, TState>,
): WorkflowBuilder<TInput, TState> {
  return new WorkflowBuilder<TInput, TState>(config);
}

/** Public stable provider-neutral workflow definition entrypoint. */
export const defineWorkflow = createWorkflow;
