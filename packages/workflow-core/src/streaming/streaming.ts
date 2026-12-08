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
import type { JsonSchema } from '../ir/schema.js';

/** Portable streaming step declaration. */
export interface StreamingStepDeclaration<TFinal = unknown> {
  readonly __finalType?: TFinal;
  readonly delivery: 'hybrid' | 'live-only';
  readonly partialOnFailure: 'discard' | 'expose-incomplete';
  readonly replayRetentionCeiling?: number;
  readonly finalResultSchema: JsonSchema;
  readonly handlerRef: string;
  readonly attempt: number;
  readonly seq: number;
}

/** Creates a safe streaming declaration; live-only is the only relaxation. */
export function createStreamingStepDeclaration<TFinal>(
  handlerRef: string,
  finalResultSchema: JsonSchema,
  options: Partial<Omit<StreamingStepDeclaration<TFinal>, 'handlerRef' | 'finalResultSchema'>> = {},
): StreamingStepDeclaration<TFinal> {
  if (options.replayRetentionCeiling !== undefined &&
    (!Number.isSafeInteger(options.replayRetentionCeiling) || options.replayRetentionCeiling < 1)) {
    throw new RangeError('Replay retention ceiling must be positive.');
  }
  return Object.freeze({
    delivery: options.delivery ?? 'hybrid',
    partialOnFailure: options.partialOnFailure ?? 'discard',
    replayRetentionCeiling: options.replayRetentionCeiling,
    finalResultSchema,
    handlerRef,
    attempt: options.attempt ?? 1,
    seq: options.seq ?? 1,
  });
}
