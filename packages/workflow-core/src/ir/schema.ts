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
import type { StandardSchemaV1 } from '@standard-schema/spec';

/**
 * JSON-compatible primitive values accepted at portable contract boundaries.
 */
export type JsonPrimitive = string | number | boolean | null;

/**
 * JSON-compatible values. Runtime validation rejects non-finite numbers and
 * values that JSON cannot faithfully represent.
 */
export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * An object whose values are portable JSON data.
 */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/**
 * The JSON Schema subset used by serialized workflow manifests.
 *
 * The open keyword index keeps drafts forward-compatible while remaining
 * data-only; schema validation itself is supplied by the authoring boundary.
 */
export interface JsonSchema {
  readonly $id?: string;
  readonly $schema?: string;
  readonly title?: string;
  readonly description?: string;
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly items?: JsonSchema;
  readonly additionalProperties?: boolean | JsonSchema;
  readonly enum?: readonly JsonValue[];
  readonly const?: JsonValue;
  readonly [keyword: string]: JsonValue | JsonSchema | readonly JsonSchema[] | undefined;
}

/**
 * A public schema boundary that accepts the Standard Schema contract or JSON
 * Schema without exposing a specific validation library's internal types.
 */
export type StandardSchema<TInput = unknown, TOutput = TInput> = StandardSchemaV1<
  TInput,
  TOutput
>;

/** Half-open character range retained from one prompt-context source. */
export interface PromptContextSourceRange {
  readonly start: number;
  readonly end: number;
}

/** Portable declaration of one Backstage prompt-context source. */
export interface PromptContextSourceSpec {
  readonly kind: 'catalog' | 'techdocs' | 'kubernetes';
  readonly sourceId: string;
  readonly sourceRevision?: string;
  readonly required?: boolean;
  readonly maxChars?: number;
  readonly ranges?: readonly PromptContextSourceRange[];
  readonly expectedAttachmentCount?: number;
}

/** Portable prompt-context requirements attached to one workflow step. */
export interface StepPromptContextSpec {
  readonly sources: readonly PromptContextSourceSpec[];
  readonly totalBudgetChars?: number;
  readonly requireCompleteEvidence?: boolean;
}

/** Current serialized Graph IR format. */
export const GRAPH_IR_VERSION = 1 as const;

/** Current serialized definition manifest format. */
export const DEFINITION_MANIFEST_VERSION = 1 as const;

/**
 * Supported serialized node kinds in Graph IR V1.
 */
export type GraphNodeType =
  | 'step'
  | 'choice'
  | 'parallel_for_each'
  | 'approval'
  | 'external_signal'
  | 'checkpoint_milestone'
  | 'subflow';

/**
 * A named branch in an exclusive choice. The predicate is data, never a
 * function, and its target must resolve to a declared graph node.
 */
export interface ExclusiveBranchDescriptor {
  readonly kind: 'exclusive';
  readonly branchId: string;
  readonly targetNodeId: string;
  readonly predicate: JsonValue;
}

/**
 * An explicit default route for an exclusive choice.
 */
export interface OtherwiseBranchDescriptor {
  readonly kind: 'otherwise';
  readonly targetNodeId: string;
}

/**
 * A bounded exit guard for a cycle. The matching edge must be explicitly
 * tagged as an exit and target a node outside the cycle.
 */
export interface BoundedExitCondition {
  readonly maxIterations: number;
  readonly exitNodeId: string;
}

/**
 * Shared serializable fields carried by each graph node kind.
 */
export interface GraphNodeBase {
  readonly id: string;
  readonly type: GraphNodeType;
  readonly errorPolicy?: 'fail' | 'continue';
  readonly errorRoute?: string;
  readonly boundedExit?: BoundedExitCondition;
  readonly config?: JsonObject;
}

/**
 * A state-reducing handler invocation.
 */
export interface StepNode extends GraphNodeBase {
  readonly type: 'step';
  readonly handlerRef: string;
}

/**
 * A read-only exclusive router with explicit unmatched-branch semantics.
 */
export interface ChoiceNode extends GraphNodeBase {
  readonly type: 'choice';
  readonly branches: readonly ExclusiveBranchDescriptor[];
  readonly otherwise?: OtherwiseBranchDescriptor;
  readonly unmatched: 'no_branch_matched';
}

/**
 * A bounded fan-out/fan-in node.
 */
export interface ParallelForEachNode extends GraphNodeBase {
  readonly type: 'parallel_for_each';
  readonly itemPath: string;
  readonly joinNodeId: string;
}

/**
 * A durable human approval node.
 */
export interface ApprovalNode extends GraphNodeBase {
  readonly type: 'approval';
  readonly approvalRef: string;
}

/** A durable schema-validated external callback wait. */
export interface ExternalSignalNode extends GraphNodeBase {
  readonly type: 'external_signal';
  readonly signalName: string;
  readonly correlationKey: string;
  readonly responseSchema: JsonSchema;
  readonly timeoutMs: number;
  readonly onTimeout: string;
}

/** An append-only business milestone persisted through RunStore. */
export interface CheckpointMilestoneNode extends GraphNodeBase {
  readonly type: 'checkpoint_milestone';
  readonly milestoneRef: string;
  readonly name: string;
  readonly dataDigest?: string;
  readonly dataSchema?: JsonSchema;
}

/**
 * A call to a separately versioned child workflow.
 */
export interface SubflowNode extends GraphNodeBase {
  readonly type: 'subflow';
  readonly definitionRef: DefinitionRef;
}

/**
 * A node in a serialized workflow graph.
 */
export type GraphNode =
  | StepNode
  | ChoiceNode
  | ParallelForEachNode
  | ApprovalNode
  | ExternalSignalNode
  | CheckpointMilestoneNode
  | SubflowNode;

/**
 * A directed edge between two declared graph nodes.
 */
export interface GraphEdge {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly kind?: 'next' | 'branch' | 'otherwise' | 'error' | 'loop' | 'exit';
}

/**
 * Portable, versioned workflow topology. The IR contains no closures, runtime
 * handles, credentials, or framework objects.
 */
export interface SerializedGraphIR {
  readonly irVersion: typeof GRAPH_IR_VERSION;
  readonly entryNodeId: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly features?: readonly string[];
}

/**
 * Manifest metadata for one registered workflow extension.
 */
export interface ExtensionManifestEntry {
  readonly name: string;
  readonly version: string;
  readonly hookCategories: readonly ('authoring' | 'execution' | 'events')[];
  readonly uiBadge?: string;
}

/**
 * The immutable identity tuple used to resolve one built definition revision.
 */
export interface DefinitionRef {
  readonly definitionId: string;
  readonly manifestDigest: string;
  readonly handlersDigest: string;
}

/**
 * Data-only, versioned projection registered by the control plane and bundled
 * with the corresponding worker artifact.
 */
export interface DefinitionManifest {
  readonly manifestVersion: typeof DEFINITION_MANIFEST_VERSION;
  readonly definitionId: string;
  readonly revision: string;
  readonly manifestDigest: string;
  readonly handlersDigest: string;
  readonly graphIR: SerializedGraphIR;
  readonly inputJsonSchema: JsonSchema;
  readonly outputJsonSchema?: JsonSchema;
  readonly stateSchemaVersion: number;
  readonly requiredCapabilities: readonly string[];
  readonly optionalCapabilities?: readonly string[];
  readonly extensions: readonly ExtensionManifestEntry[];
  readonly ui: JsonObject;
  readonly promptContextSources?: readonly PromptContextSourceSpec[];
  readonly promptPacks?: readonly JsonObject[];
  readonly promptProvenance?: {
    readonly promptHash: string;
    readonly promptVersion: string;
    readonly skillBundleVersion?: string;
    readonly skillDigest?: string;
  };
  readonly schedules?: readonly JsonObject[];
  readonly agentDefinition?: JsonObject;
  readonly goalReconciliation?: JsonObject;
  readonly streaming?: readonly JsonObject[];
  readonly migrations?: readonly JsonObject[];
  readonly policies?: JsonObject;
}

/**
 * Structured validation finding with a stable machine code and JSON Pointer.
 */
export interface PlatformDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}
