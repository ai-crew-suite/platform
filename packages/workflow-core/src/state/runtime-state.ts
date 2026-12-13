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
import { canonicalJsonStringify } from '../ir/canonical.js';
import type { JsonSchema } from '../ir/schema.js';

/** Machine-readable state boundary failure. */
export class StateContractError extends TypeError {
  readonly code = 'STATE_CONTRACT_VIOLATION';

  /** Constructs a state-contract error at a deterministic JSON path. */
  public constructor(readonly path: string, message: string) {
    super(`${message} at ${path}`);
    this.name = 'StateContractError';
  }
}

/** Recursively freezes an object graph without cloning it. */
export function deepFreezeRuntimeValue<TValue>(value: TValue): TValue {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreezeRuntimeValue(child);
    }
    Object.freeze(value);
  }
  return value;
}

/** Clones portable JSON and returns a recursively frozen snapshot. */
export function createFrozenJsonSnapshot<TValue>(value: TValue): TValue {
  const serialized = canonicalJsonStringify(value);
  return deepFreezeRuntimeValue(JSON.parse(serialized) as TValue);
}

/**
 * Validates the portable JSON Schema subset used at workflow state boundaries.
 *
 * @throws {StateContractError} When the value does not satisfy the schema.
 */
export function validateJsonSchemaValue(
  value: unknown,
  schema: JsonSchema,
  path = '$',
): void {
  const types = schema.type === undefined
    ? []
    : typeof schema.type === 'string'
      ? [schema.type]
      : schema.type;
  const actualType = value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number'
        ? Number.isInteger(value) ? 'integer' : 'number'
        : typeof value;
  if (types.length > 0 && !types.some(type =>
    type === actualType || (type === 'number' && actualType === 'integer'),
  )) {
    throw new StateContractError(path, `Expected ${types.join(' or ')}`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new StateContractError(path, 'Non-finite number is not portable JSON');
  }
  if (schema.const !== undefined &&
      canonicalJsonStringify(value) !== canonicalJsonStringify(schema.const)) {
    throw new StateContractError(path, 'Value does not match const');
  }
  if (schema.enum !== undefined &&
      !schema.enum.some(candidate =>
        canonicalJsonStringify(value) === canonicalJsonStringify(candidate),
      )) {
    throw new StateContractError(path, 'Value is not in enum');
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    if (schema.items !== undefined) {
      value.forEach((item, index) =>
        validateJsonSchemaValue(item, schema.items!, `${path}/${index}`),
      );
    }
    return;
  }

  const record = value as Readonly<Record<string, unknown>>;
  for (const required of schema.required ?? []) {
    if (!Object.hasOwn(record, required)) {
      throw new StateContractError(`${path}/${required}`, 'Missing required property');
    }
  }
  const properties = schema.properties ?? {};
  for (const [key, child] of Object.entries(record)) {
    const childSchema = properties[key];
    if (childSchema !== undefined) {
      validateJsonSchemaValue(child, childSchema, `${path}/${key}`);
    } else if (
      schema.additionalProperties === false ||
      (schema.additionalProperties === undefined &&
        Object.keys(properties).length > 0)
    ) {
      throw new StateContractError(`${path}/${key}`, 'Unexpected property');
    } else if (typeof schema.additionalProperties === 'object') {
      validateJsonSchemaValue(child, schema.additionalProperties, `${path}/${key}`);
    }
  }
}

/** Validates a state delta by validating its deterministic merge result. */
export function validateAndMergeStateDelta(
  state: unknown,
  delta: unknown,
  schema: JsonSchema,
): unknown {
  if (!isPlainRecord(state) || !isPlainRecord(delta)) {
    throw new StateContractError('$', 'State and state delta must be JSON objects');
  }
  const merged = { ...state, ...delta };
  validateJsonSchemaValue(merged, schema);
  return deepFreezeRuntimeValue(merged);
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
