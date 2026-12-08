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
import type { PlatformDiagnostic } from './schema.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

interface TraversalItem {
  readonly value: unknown;
  readonly path: string;
  readonly exiting?: boolean;
}

/**
 * Escapes a key segment for use in a JSON Pointer path.
 */
export function pointerSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * Iteratively verifies that a value is safe, acyclic, plain JSON data.
 *
 * Prototype-shaped keys are checked with Object.hasOwn before child values
 * are visited so validation never relies on inherited properties.
 */
export function findInvalidJsonData(value: unknown, rootPath = ''): PlatformDiagnostic[] {
  const diagnostics: PlatformDiagnostic[] = [];
  const activeObjects = new WeakSet<object>();
  const stack: TraversalItem[] = [{ value, path: rootPath }];

  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) {
      continue;
    }

    if (item.exiting) {
      if (typeof item.value === 'object' && item.value !== null) {
        activeObjects.delete(item.value);
      }
      continue;
    }

    const current = item.value;
    if (
      current === null ||
      typeof current === 'string' ||
      typeof current === 'boolean'
    ) {
      continue;
    }

    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        diagnostics.push({
          code: 'NON_SERIALIZABLE_VALUE',
          message: 'Numbers must be finite JSON values.',
          path: item.path,
        });
      }
      continue;
    }

    if (typeof current !== 'object') {
      diagnostics.push({
        code: 'NON_SERIALIZABLE_VALUE',
        message: 'Functions, symbols, undefined, and bigint values are not serializable.',
        path: item.path,
      });
      continue;
    }

    if (activeObjects.has(current)) {
      diagnostics.push({
        code: 'NON_SERIALIZABLE_VALUE',
        message: 'Cyclic references are not serializable.',
        path: item.path,
      });
      continue;
    }

    const isArray = Array.isArray(current);
    const prototype = Object.getPrototypeOf(current);
    if (
      (!isArray && prototype !== Object.prototype && prototype !== null) ||
      (isArray && prototype !== Array.prototype)
    ) {
      diagnostics.push({
        code: 'NON_SERIALIZABLE_VALUE',
        message: 'Only plain objects and arrays are serializable.',
        path: item.path,
      });
      continue;
    }

    activeObjects.add(current);
    stack.push({ value: current, path: item.path, exiting: true });

    const keys = Reflect.ownKeys(current);
    for (let index = keys.length - 1; index >= 0; index -= 1) {
      const key = keys[index];
      if (typeof key !== 'string') {
        diagnostics.push({
          code: 'NON_SERIALIZABLE_VALUE',
          message: 'Symbol keys are not serializable.',
          path: item.path,
        });
        continue;
      }

      if (isArray && key === 'length') {
        continue;
      }

      if (isArray && !/^(0|[1-9]\d*)$/.test(key)) {
        diagnostics.push({
          code: 'NON_SERIALIZABLE_VALUE',
          message: 'Arrays cannot contain named properties.',
          path: `${item.path}/${pointerSegment(key)}`,
        });
        continue;
      }

      const childPath = `${item.path}/${pointerSegment(key)}`;
      if (Object.hasOwn(current, key) && FORBIDDEN_KEYS.has(key)) {
        diagnostics.push({
          code: 'PROTOTYPE_KEY_REJECTED',
          message: `The prototype-shaped key "${key}" is not allowed.`,
          path: childPath,
        });
        continue;
      }

      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        diagnostics.push({
          code: 'NON_SERIALIZABLE_VALUE',
          message: 'Only enumerable data properties are serializable.',
          path: childPath,
        });
        continue;
      }

      stack.push({ value: descriptor.value, path: childPath });
    }

    if (isArray) {
      for (let index = 0; index < current.length; index += 1) {
        if (!Object.hasOwn(current, index)) {
          diagnostics.push({
            code: 'NON_SERIALIZABLE_VALUE',
            message: 'Sparse arrays are not serializable.',
            path: `${item.path}/${index}`,
          });
        }
      }
    }
  }

  return diagnostics;
}
