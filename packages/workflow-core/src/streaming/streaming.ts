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
import type { JsonObject, JsonValue } from '../ir/schema.js';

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

/** Attempt-scoped cursor emitted by a streaming step outside workflow state. */
export interface StreamingAttemptCursor {
  readonly attempt: number;
  readonly seq: number;
}

/** One redacted, bounded stream chunk delivered out of band. */
export interface StreamingChunk {
  readonly cursor: StreamingAttemptCursor;
  readonly delta: JsonValue;
  readonly incomplete: boolean;
}

/** Snapshot retained for reconnect replay within one streaming attempt. */
export interface StreamingAttemptSnapshot {
  readonly attempt: number;
  readonly nextSeq: number;
  readonly chunks: readonly StreamingChunk[];
}

/** Worker-supplied delivery boundary for live and replayable stream chunks. */
export interface StreamingChunkEmitter {
  emit(
    stepId: string,
    chunk: StreamingChunk,
    retained: readonly StreamingChunk[],
  ): void | Promise<void>;
}

/** Controls an individual streaming attempt and exposes cooperative cancellation. */
export interface StreamingAttemptContext {
  readonly attempt: number;
  readonly signal?: AbortSignal;
  emit(delta: JsonValue): Promise<StreamingChunk>;
  throwIfCancelled(): void;
  snapshot(): StreamingAttemptSnapshot;
}

/** Streaming execution options resolved by the worker for one Activity attempt. */
export interface StreamingExecutionOptions<TFinal> {
  readonly attempt: number;
  readonly stepId: string;
  readonly declaration: StreamingStepDeclaration<TFinal>;
  readonly emitter?: StreamingChunkEmitter;
  readonly signal?: AbortSignal;
  readonly redact?: (delta: JsonValue) => JsonValue;
  readonly validateFinal: (result: unknown) => TFinal;
}

/** Result committed to workflow state after a streaming attempt completes. */
export interface StreamingExecutionResult<TFinal> {
  readonly final: TFinal;
  readonly attempt: number;
  readonly emitted: number;
}

/** Failure that optionally exposes visibly incomplete retained output. */
export class StreamingStepFailure extends Error {
  readonly code = 'STREAMING_STEP_FAILED';

  /** Constructs a failed streaming attempt without weakening discard policy. */
  public constructor(
    cause: unknown,
    readonly partialOutput: readonly StreamingChunk[] | undefined,
  ) {
    super('Streaming step failed', { cause });
    this.name = 'StreamingStepFailure';
  }
}

/** Creates a safe streaming declaration; live-only is the only relaxation. */
export function createStreamingStepDeclaration<TFinal>(
  handlerRef: string,
  finalResultSchema: JsonSchema,
  options: Partial<Omit<StreamingStepDeclaration<TFinal>, 'handlerRef' | 'finalResultSchema'>> = {},
): StreamingStepDeclaration<TFinal> {
  if (handlerRef.trim().length === 0) {
    throw new TypeError('Streaming handler reference is required.');
  }
  if (options.replayRetentionCeiling !== undefined &&
    (!Number.isSafeInteger(options.replayRetentionCeiling) || options.replayRetentionCeiling < 1)) {
    throw new RangeError('Replay retention ceiling must be positive.');
  }
  if (options.attempt !== undefined &&
    (!Number.isSafeInteger(options.attempt) || options.attempt < 1)) {
    throw new RangeError('Streaming attempt must be positive.');
  }
  if (options.seq !== undefined &&
    (!Number.isSafeInteger(options.seq) || options.seq < 1)) {
    throw new RangeError('Streaming sequence must be positive.');
  }
  return Object.freeze({
    delivery: options.delivery ?? 'hybrid',
    partialOnFailure: options.partialOnFailure ?? 'discard',
    ...(options.replayRetentionCeiling === undefined
      ? {}
      : { replayRetentionCeiling: options.replayRetentionCeiling }),
    finalResultSchema,
    handlerRef,
    attempt: options.attempt ?? 1,
    seq: options.seq ?? 1,
  });
}

/**
 * Runs an authored streaming handler while keeping chunks out of durable state.
 *
 * The final validated result is the only successful return value. Failed
 * attempts either discard their partial output or expose it as an explicitly
 * incomplete attachment on the thrown error.
 */
export async function executeStreamingStep<TInput, TFinal>(
  input: TInput,
  handler: (
    input: TInput,
    stream: StreamingAttemptContext,
  ) => TFinal | Promise<TFinal>,
  options: StreamingExecutionOptions<TFinal>,
): Promise<StreamingExecutionResult<TFinal>> {
  if (!Number.isSafeInteger(options.attempt) || options.attempt < 1) {
    throw new RangeError('Streaming attempt must be a positive integer.');
  }
  const ceiling = options.declaration.replayRetentionCeiling ?? 1_000;
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) {
    throw new RangeError('Streaming replay retention ceiling must be positive.');
  }
  const retained: StreamingChunk[] = [];
  let nextSeq = Math.max(1, options.declaration.seq);
  const throwIfCancelled = (): void => {
    if (options.signal?.aborted) {
      throw new DOMException('Streaming attempt cancelled', 'AbortError');
    }
  };
  const context: StreamingAttemptContext = Object.freeze({
    attempt: options.attempt,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    emit: async (delta: JsonValue) => {
      throwIfCancelled();
      const safeDelta = options.redact?.(delta) ?? delta;
      const chunk = Object.freeze({
        cursor: Object.freeze({ attempt: options.attempt, seq: nextSeq++ }),
        delta: safeDelta,
        incomplete: true,
      }) satisfies StreamingChunk;
      retained.push(chunk);
      if (retained.length > ceiling) retained.shift();
      await options.emitter?.emit(
        options.stepId,
        chunk,
        Object.freeze([...retained]),
      );
      throwIfCancelled();
      return chunk;
    },
    throwIfCancelled,
    snapshot: () => Object.freeze({
      attempt: options.attempt,
      nextSeq,
      chunks: Object.freeze([...retained]),
    }),
  });

  try {
    throwIfCancelled();
    const final = options.validateFinal(await handler(input, context));
    throwIfCancelled();
    return Object.freeze({
      final,
      attempt: options.attempt,
      emitted: nextSeq - Math.max(1, options.declaration.seq),
    });
  } catch (error) {
    const partialOutput =
      options.declaration.partialOnFailure === 'expose-incomplete' &&
      retained.length > 0
        ? Object.freeze([...retained])
        : undefined;
    if (error instanceof StreamingStepFailure) {
      throw error;
    }
    throw new StreamingStepFailure(error, partialOutput);
  }
}

/** Encodes a stream chunk as an author event without durable state exposure. */
export function projectStreamingChunk(
  stepId: string,
  chunk: StreamingChunk,
  scope: {
    readonly tenantRef: string;
    readonly runId: string;
    readonly logicalRunId: string;
    readonly timestampIso: string;
  },
): JsonObject {
  return Object.freeze({
    eventVersion: 1,
    tenantRef: scope.tenantRef,
    runId: scope.runId,
    logicalRunId: scope.logicalRunId,
    seq: chunk.cursor.seq,
    eventId: `${encodeURIComponent(scope.runId)}:${encodeURIComponent(stepId)}:` +
      `${chunk.cursor.attempt}:${chunk.cursor.seq}`,
    timestampIso: scope.timestampIso,
    category: 'agent',
    type: 'agent.text_delta',
    occurrenceId: `${chunk.cursor.attempt}:${chunk.cursor.seq}`,
    stepId,
    payload: Object.freeze({
      delta: chunk.delta,
      incomplete: chunk.incomplete,
    }),
  });
}

/**
 * Replays retained chunks after a reconnect `Last-Event-ID` cursor.
 *
 * @throws {RangeError} When the cursor requests chunks that have already
 * fallen outside the bounded replay retention window.
 */
export function replayStreamingChunks(
  snapshot: StreamingAttemptSnapshot,
  lastEventId?: string,
  scope?: { readonly runId: string; readonly stepId: string },
): readonly StreamingChunk[] {
  if (lastEventId === undefined) return Object.freeze([...snapshot.chunks]);
  const parts = lastEventId.split(':');
  if (parts.length !== 4) throw new TypeError('Invalid Last-Event-ID cursor.');
  if (
    scope !== undefined &&
    (decodeURIComponent(parts[0] ?? '') !== scope.runId ||
      decodeURIComponent(parts[1] ?? '') !== scope.stepId)
  ) {
    throw new RangeError('Streaming replay cursor belongs to a different scope.');
  }
  const seqText = parts.at(-1);
  const attemptText = parts.at(-2);
  if (
    !/^[1-9]\d*$/.test(attemptText ?? '') ||
    !/^[1-9]\d*$/.test(seqText ?? '')
  ) {
    throw new TypeError('Invalid Last-Event-ID cursor.');
  }
  const attempt = Number(attemptText);
  const seq = Number(seqText);
  if (attempt !== snapshot.attempt) {
    throw new RangeError('Streaming replay cursor belongs to a different attempt.');
  }
  const firstSeq = snapshot.chunks[0]?.cursor.seq;
  if (firstSeq !== undefined && seq < firstSeq - 1) {
    throw new RangeError('Streaming replay cursor is outside retention.');
  }
  return Object.freeze(
    snapshot.chunks.filter(chunk => chunk.cursor.seq > seq),
  );
}
