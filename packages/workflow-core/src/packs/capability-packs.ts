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
import type { JsonObject } from '../ir/schema.js';

/** Strict semantic-versioned declarative agent capability pack. */
export interface AgentCapabilityPack {
  readonly packId: string;
  readonly version: string;
  readonly agents?: readonly JsonObject[];
  readonly skills?: readonly JsonObject[];
  readonly capabilities?: readonly JsonObject[];
  readonly stopHooks?: readonly JsonObject[];
  readonly lifecycleHooks?: readonly JsonObject[];
  readonly metadata?: JsonObject;
}

/** Validates an immutable capability pack declaration. */
export function validateAgentCapabilityPack(pack: AgentCapabilityPack): readonly string[] {
  const errors: string[] = [];
  if (!pack.packId.trim()) errors.push('packId is required.');
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(pack.version)) {
    errors.push('Pack version must be semantic.');
  }
  for (const group of [pack.agents, pack.skills, pack.capabilities, pack.stopHooks, pack.lifecycleHooks]) {
    if (group?.some(entry => Object.isFrozen(entry) === false)) {
      Object.freeze(group);
    }
  }
  return errors;
}

/** Creates and validates a declarative agent capability pack. */
export function defineAgentCapabilityPack(pack: AgentCapabilityPack): Readonly<AgentCapabilityPack> {
  const errors = validateAgentCapabilityPack(pack);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return deepFreeze(pack);
}

/** Creates an immutable boot registry and rejects duplicate capability IDs. */
export function freezeCapabilityRegistry(
  capabilityIds: readonly string[],
): readonly string[] {
  const normalized = capabilityIds.map(id => id.trim());
  if (normalized.some(id => id.length === 0) || new Set(normalized).size !== normalized.length) {
    throw new TypeError('Capability registry IDs must be unique and non-empty.');
  }
  return Object.freeze([...normalized]);
}

function deepFreeze<TValue>(value: TValue): TValue {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
