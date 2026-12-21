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
import { OAuth2ProviderError } from './errors.js';

const maximumDepth = 16;
const maximumSegmentBytes = 128;
const unsafeSegments = new Set(['__proto__', 'prototype', 'constructor']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSegment(segment: string): boolean {
  return segment.length > 0 &&
    Buffer.byteLength(segment, 'utf8') <= maximumSegmentBytes &&
    !unsafeSegments.has(segment);
}

/** Extracts a bounded own-property path without traversing prototypes. */
export function extractBoundedPath(
  root: Readonly<Record<string, unknown>>,
  path: readonly string[],
): unknown {
  if (
    path.length === 0 ||
    path.length > maximumDepth ||
    path.some(segment => !validSegment(segment))
  ) {
    throw new OAuth2ProviderError('upstream_response_invalid');
  }
  let current: unknown = root;
  for (const segment of path) {
    if (isRecord(current)) {
      if (!Object.hasOwn(current, segment)) {
        return undefined;
      }
      current = current[segment];
      continue;
    }
    return undefined;
  }
  return current;
}
