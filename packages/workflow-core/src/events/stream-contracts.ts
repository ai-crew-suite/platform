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

/** Durable, tenant-scoped event envelope persisted by the canonical run log. */
export interface RunEventEnvelope {
  readonly eventVersion: 1;
  readonly tenantRef: string;
  readonly runId: string;
  readonly logicalRunId: string;
  readonly seq: number;
  readonly eventId: string;
  readonly timestampIso: string;
  readonly category:
    | 'run'
    | 'step'
    | 'agent'
    | 'approval'
    | 'budget'
    | 'author'
    | 'sequence';
  readonly type: AgentStreamEventType;
  readonly occurrenceId?: string;
  readonly stepId?: string;
  readonly payload: unknown;
}

/** Canonical event names accepted by the portable stream contract. */
export type AgentStreamEventType =
  | 'run.started'
  | 'run.completed'
  | 'run.failed'
  | 'run.cancelled'
  | 'run.error'
  | 'run.terminal'
  | 'step.started'
  | 'step.completed'
  | 'step.failed'
  | 'agent.text_delta'
  | 'agent.tool_call'
  | 'agent.tool_result'
  | 'approval.requested'
  | 'approval.resolved'
  | 'budget.warning'
  | 'budget.exceeded'
  | 'budget.usage_recorded'
  | 'author.message'
  | 'author.annotation'
  | 'sequence_abandoned';

type EventPart<
  Category extends RunEventEnvelope['category'],
  Type extends AgentStreamEventType,
> = RunEventEnvelope & { readonly category: Category; readonly type: Type };

/** Discriminated stream event union used by worker and control-plane adapters. */
export type AgentStreamPart =
  | EventPart<'run', `run.${'started' | 'completed' | 'failed' | 'cancelled' | 'error' | 'terminal'}`>
  | EventPart<'step', `step.${'started' | 'completed' | 'failed'}`>
  | EventPart<'agent', `agent.${'text_delta' | 'tool_call' | 'tool_result'}`>
  | EventPart<'approval', `approval.${'requested' | 'resolved'}`>
  | EventPart<'budget', `budget.${'warning' | 'exceeded' | 'usage_recorded'}`>
  | EventPart<'author', `author.${'message' | 'annotation'}`>
  | EventPart<'sequence', 'sequence_abandoned'>;

/** Durable cursor scope and sequence, bound to one tenant and run. */
export interface RunEventCursor {
  readonly tenantRef: string;
  readonly runId: string;
  readonly seq: number;
}

/** Expected tenant/run scope used when validating a decoded cursor. */
export interface RunEventCursorScope {
  readonly tenantRef: string;
  readonly runId: string;
}

/** Stable error codes returned by run-event cursor validation. */
export type RunEventCursorErrorCode =
  | 'invalid_cursor'
  | 'cursor_scope_mismatch'
  | 'sequence_abandoned';

/** Cursor validation failure with a machine-readable protocol error code. */
export class RunEventCursorError extends Error {
  /** Constructs an error that identifies the cursor validation failure. */
  constructor(readonly code: RunEventCursorErrorCode, message: string) {
    super(message);
    this.name = 'RunEventCursorError';
  }
}

function assertCursorShape(cursor: RunEventCursor): void {
  if (
    cursor.tenantRef.trim().length === 0 ||
    cursor.runId.trim().length === 0 ||
    !Number.isSafeInteger(cursor.seq) ||
    cursor.seq < 1
  ) {
    throw new RunEventCursorError('invalid_cursor', 'Invalid run event cursor');
  }
}

/** Encodes the tenant, run, and sequence into a scope-bound durable cursor. */
export function encodeRunEventCursor(cursor: RunEventCursor): string {
  assertCursorShape(cursor);
  return `v1/${encodeURIComponent(cursor.tenantRef)}/${encodeURIComponent(cursor.runId)}/${cursor.seq}`;
}

/**
 * Decodes and validates a cursor against the expected run scope.
 *
 * @throws {RunEventCursorError} When the cursor is malformed, out of scope, or
 * marks a sequence explicitly recorded as abandoned.
 */
export function decodeRunEventCursor(
  encoded: string,
  expectedScope: RunEventCursorScope,
  abandonedSequences: readonly number[] = [],
): RunEventCursor {
  const parts = encoded.split('/');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new RunEventCursorError('invalid_cursor', 'Invalid run event cursor');
  }

  let tenantRef: string;
  let runId: string;
  try {
    tenantRef = decodeURIComponent(parts[1] ?? '');
    runId = decodeURIComponent(parts[2] ?? '');
  } catch {
    throw new RunEventCursorError('invalid_cursor', 'Invalid run event cursor');
  }
  if (!/^[1-9]\d*$/.test(parts[3] ?? '')) {
    throw new RunEventCursorError('invalid_cursor', 'Invalid run event cursor');
  }
  const seq = Number(parts[3]);
  const cursor: RunEventCursor = { tenantRef, runId, seq };
  assertCursorShape(cursor);

  if (
    cursor.tenantRef !== expectedScope.tenantRef ||
    cursor.runId !== expectedScope.runId
  ) {
    throw new RunEventCursorError(
      'cursor_scope_mismatch',
      'Run event cursor belongs to a different tenant or run',
    );
  }
  if (abandonedSequences.includes(cursor.seq)) {
    throw new RunEventCursorError(
      'sequence_abandoned',
      'Run event cursor points to an abandoned sequence',
    );
  }
  return cursor;
}

/** Derives a stable identity from the canonical tenant/run/sequence tuple. */
export function createRunEventId(cursor: RunEventCursor): string {
  assertCursorShape(cursor);
  return `v1/${encodeURIComponent(cursor.tenantRef)}/${encodeURIComponent(cursor.runId)}/${cursor.seq}`;
}
