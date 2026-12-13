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
import type { JsonObject, JsonSchema } from '../ir/schema.js';
import { canonicalJsonStringify } from '../ir/canonical.js';
import { containsCredentialShape } from '../identity/contracts.js';

/** Logical model role that a definition may request. */
export type LogicalModelRole = 'primary' | 'utility' | 'planner' | 'grader' | 'embedding';

/** Stable, server-resolved curated model control. */
export interface CuratedModelControl {
  readonly optionId: string;
  readonly version: number;
  readonly scope: 'turn' | 'run' | 'session' | 'schedule';
  readonly parameters: JsonObject;
}

/** Curated, provider-neutral model parameters admitted by the authoring SDK. */
export const APPROVED_CURATED_MODEL_PARAMETERS = Object.freeze([
  'temperature',
  'topP',
  'maxOutputTokens',
  'seed',
  'reasoningEffort',
] as const);

/** Binding role for tools, skills, and knowledge sources. */
export type BindingRole =
  | 'allowed'
  | 'defaultVisible'
  | 'requiredDependency'
  | 'requiredActionOrEvidence';

/** One declarative binding; required bindings must be pinned. */
export interface AuthoringBinding {
  readonly role: BindingRole;
  readonly ref: string;
  readonly pinnedDigest?: string;
  readonly effectClass?: 'read' | 'write' | 'destructive';
  readonly inputSchema?: JsonSchema;
}

/** Provider-neutral agent definition declaration. */
export interface AgentDefinition {
  readonly definitionId: string;
  readonly name?: string;
  readonly instructions?: string;
  readonly promptMode?: 'chat' | 'structured';
  readonly providerAllowLists?: Readonly<Record<string, readonly string[]>>;
  readonly modelRoles?: Readonly<Partial<Record<LogicalModelRole, string>>>;
  readonly dataSensitivity?: 'public' | 'internal' | 'confidential' | 'restricted';
  readonly controls?: readonly CuratedModelControl[];
  readonly bindings?: readonly AuthoringBinding[];
  readonly requiredCapabilities?: readonly string[];
  readonly optionalCapabilities?: readonly string[];
  readonly profileId?: string;
  readonly revision?: string;
  readonly ui?: JsonObject;
}

/** Validates a provider-neutral agent definition without resolving live authority. */
export function validateAgentDefinition(definition: AgentDefinition): readonly string[] {
  const errors: string[] = [];
  if (!definition.definitionId.trim()) errors.push('Agent definitionId is required.');
  if (containsCredentialShape(definition)) {
    errors.push('Raw credentials are prohibited in agent definitions.');
  }
  for (const [category, allowList] of Object.entries(definition.providerAllowLists ?? {})) {
    if (!category.trim() || allowList.length === 0) {
      errors.push('INVALID_CONTROL_OPTION');
    }
  }
  const optionIds = new Set<string>();
  const parameterMappings = new Set<string>();
  for (const control of definition.controls ?? []) {
    if (
      !/^[a-z][a-z0-9._-]*$/.test(control.optionId) ||
      !Number.isInteger(control.version) ||
      control.version < 1 ||
      !['turn', 'run', 'session', 'schedule'].includes(control.scope)
    ) {
      errors.push('INVALID_CONTROL_OPTION');
    }
    const optionIdentity = `${control.optionId}:${control.version}:${control.scope}`;
    if (optionIds.has(optionIdentity)) errors.push('INVALID_CONTROL_OPTION');
    optionIds.add(optionIdentity);
    const parameterKeys = Object.keys(control.parameters);
    if (parameterKeys.some(key =>
      !(APPROVED_CURATED_MODEL_PARAMETERS as readonly string[]).includes(key),
    )) {
      errors.push('INVALID_CONTROL_OPTION');
    }
    const mapping = canonicalJsonStringify(control.parameters);
    if (parameterMappings.has(mapping)) errors.push('Duplicate control parameter mapping.');
    parameterMappings.add(mapping);
  }
  const bindingRefs = new Set<string>();
  const bindingRoles = new Set([
    'allowed',
    'defaultVisible',
    'requiredDependency',
    'requiredActionOrEvidence',
  ]);
  for (const binding of definition.bindings ?? []) {
    if (!bindingRoles.has(binding.role)) errors.push('INVALID_BINDING_ROLE');
    if (bindingRefs.has(binding.ref)) errors.push('Duplicate binding ref.');
    bindingRefs.add(binding.ref);
    if (
      (binding.role === 'requiredDependency' || binding.role === 'requiredActionOrEvidence') &&
      (!binding.pinnedDigest || !binding.inputSchema)
    ) {
      errors.push('MISSING_PINNED_DEPENDENCY');
    }
  }
  const optionalCapabilities = new Set(definition.optionalCapabilities ?? []);
  if (definition.requiredCapabilities?.some(capability => optionalCapabilities.has(capability))) {
    errors.push('Required and optional capabilities must be disjoint.');
  }
  return errors;
}

/** Creates a provider-neutral agent definition declaration. */
export function defineAgentDefinition(definition: AgentDefinition): Readonly<AgentDefinition> {
  const errors = validateAgentDefinition(definition);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return deepFreeze(definition);
}

/** Returns the secret-minimized profile projection safe for public inspection. */
export function toPublicAgentDefinition(
  definition: AgentDefinition,
): Readonly<Omit<AgentDefinition, 'instructions'>> {
  const { instructions: _instructions, ...publicDefinition } = definition;
  void _instructions;
  return Object.freeze(publicDefinition);
}

/**
 * Rejects a capability set that widens a pinned parent profile.
 */
export function assertMonotonicCapabilityNarrowing(
  parent: Pick<AgentDefinition, 'requiredCapabilities' | 'optionalCapabilities'>,
  child: Pick<AgentDefinition, 'requiredCapabilities' | 'optionalCapabilities'>,
): void {
  const parentCapabilities = new Set([
    ...(parent.requiredCapabilities ?? []),
    ...(parent.optionalCapabilities ?? []),
  ]);
  const childCapabilities = [
    ...(child.requiredCapabilities ?? []),
    ...(child.optionalCapabilities ?? []),
  ];
  const widened = childCapabilities.find(capability => !parentCapabilities.has(capability));
  if (widened) {
    throw new TypeError(`Capability profile cannot widen authority: ${widened}`);
  }
}

function deepFreeze<TValue>(value: TValue): TValue {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
