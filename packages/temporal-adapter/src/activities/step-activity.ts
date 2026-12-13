/**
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
import { ApplicationFailure, activityInfo as getActivityInfo } from '@temporalio/activity';
import { assertCredentialFreePayload } from '@ai-crew-suite/workflow-core';
import type { DefinitionRef, JsonSchema } from '@ai-crew-suite/workflow-core';
import type {
  EvaluateChoiceActivityInput,
  ExecuteStepActivityInput,
} from '../workflow/interpreter.js';

/** Serializable request for one worker-hosted forward state upcast. */
export interface MigrateStateActivityInput {
  readonly definitionRef: DefinitionRef;
  readonly sourceRevision: number | string;
  readonly targetRevision: number | string;
  readonly handlerRef: string;
  readonly state: unknown;
  readonly stateSchema: JsonSchema;
}

function validateMigratedState(
  value: unknown,
  schema: JsonSchema,
  path = '$',
): void {
  const expectedTypes = schema.type === undefined
    ? []
    : typeof schema.type === 'string'
      ? [schema.type]
      : schema.type;
  const actualType = value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'object'
        ? 'object'
        : typeof value;
  if (expectedTypes.length > 0 && !expectedTypes.includes(actualType)) {
    throw new TypeError(`Migrated state does not match schema at ${path}`);
  }
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    throw new TypeError(`Migrated state does not match schema at ${path}`);
  }
  if (schema.enum !== undefined &&
      !schema.enum.some(candidate => JSON.stringify(candidate) === JSON.stringify(value))) {
    throw new TypeError(`Migrated state does not match schema at ${path}`);
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    if (schema.items !== undefined) {
      value.forEach((item, index) => validateMigratedState(item, schema.items!, `${path}/${index}`));
    }
    return;
  }
  const record = value as Readonly<Record<string, unknown>>;
  for (const required of schema.required ?? []) {
    if (!Object.hasOwn(record, required)) {
      throw new TypeError(`Migrated state is missing ${path}/${required}`);
    }
  }
  const properties = schema.properties ?? {};
  for (const [key, child] of Object.entries(record)) {
    const childSchema = properties[key];
    if (childSchema !== undefined) {
      validateMigratedState(child, childSchema, `${path}/${key}`);
    } else if (schema.additionalProperties === false) {
      throw new TypeError(`Migrated state has an unexpected property at ${path}/${key}`);
    }
  }
}

/** A frozen worker-local handler registry for exactly one bundled revision. */
export type StepHandlerRegistry = Readonly<Record<
  string,
  (input: unknown, secondaryInput?: unknown) => unknown | Promise<unknown>
>>;

/** Frozen worker-local registry for author-owned exclusive-choice predicates. */
export type ChoiceHandlerRegistry = Readonly<Record<string, (state: unknown) => boolean | Promise<boolean>>>;

/** Executes a step only when the frozen handler digest matches the pinned request. */
export function createStepActivity(
  handlersDigest: string,
  registry: StepHandlerRegistry,
): (input: ExecuteStepActivityInput) => Promise<unknown> {
  const frozen = Object.freeze({ ...registry });
  return async (input) => {
    if (input.handlersDigest !== handlersDigest) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    const handler = frozen[input.handlerRef ?? input.nodeId] ?? frozen[input.nodeId];
    if (!handler) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    if (input.activityArgs === undefined || input.activityArgs.length < 2) {
      return await handler(
        input.activityArgs === undefined ? input.args : input.activityArgs[0],
      );
    }
    return await handler(input.activityArgs[0], input.activityArgs[1]);
  };
}

/** Evaluates one choice predicate as a recorded Activity result. */
export function createChoiceActivity(
  handlersDigest: string,
  registry: ChoiceHandlerRegistry,
): (input: EvaluateChoiceActivityInput) => Promise<boolean> {
  const frozen = Object.freeze({ ...registry });
  return async input => {
    if (input.handlersDigest !== handlersDigest) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    const handler = frozen[input.handlerRef];
    if (!handler) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    const result = await handler(input.state);
    if (typeof result !== 'boolean') {
      throw ApplicationFailure.nonRetryable(
        'INVALID_CHOICE_RESULT',
        'Choice predicates must return a boolean',
      );
    }
    return result;
  };
}

/** Runs a pinned migration handler outside the deterministic workflow isolate. */
export function createMigrationActivity(
  handlersDigest: string,
  registry: Readonly<Record<string, (...args: readonly never[]) => unknown>>,
): (input: MigrateStateActivityInput) => Promise<unknown> {
  const frozen = Object.freeze({ ...registry });
  return async input => {
    if (input.definitionRef.handlersDigest !== handlersDigest) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    const sourceRevision = Number(String(input.sourceRevision).replace(/^v/, ''));
    const targetRevision = Number(String(input.targetRevision).replace(/^v/, ''));
    if (
      !Number.isSafeInteger(sourceRevision) ||
      !Number.isSafeInteger(targetRevision) ||
      targetRevision !== sourceRevision + 1
    ) {
      throw ApplicationFailure.nonRetryable(
        'INVALID_STATE_MIGRATION_CHAIN',
        'StateMigrationValidationError',
      );
    }
    const handler = frozen[input.handlerRef] as
      | ((state: unknown) => unknown | Promise<unknown>)
      | undefined;
    if (!handler) {
      throw ApplicationFailure.nonRetryable(
        'STATE_MIGRATION_UNAVAILABLE',
        'StateMigrationValidationError',
      );
    }
    try {
      const migrated = await handler(input.state);
      assertCredentialFreePayload(migrated, 'state migration result');
      const serialized = JSON.stringify(migrated);
      if (serialized === undefined) {
        throw new TypeError('Migrated state is not JSON serializable');
      }
      const validated = JSON.parse(serialized) as unknown;
      validateMigratedState(validated, input.stateSchema);
      return validated;
    } catch (error) {
      throw ApplicationFailure.nonRetryable(
        'STATE_MIGRATION_FAILED',
        'StateMigrationValidationError',
        error instanceof Error ? error.message : 'Migration validation failed',
      );
    }
  };
}

/** Verifies a full DefinitionRef against the frozen registry before execution. */
export function verifyFrozenRevision(
  expected: DefinitionRef,
  received: DefinitionRef,
): void {
  if (
    expected.definitionId !== received.definitionId ||
    expected.manifestDigest !== received.manifestDigest ||
    expected.handlersDigest !== received.handlersDigest
  ) {
    throw ApplicationFailure.nonRetryable(
      'REVISION_UNAVAILABLE',
      'RevisionUnavailable',
    );
  }
}

/** Returns the WB30 smoke-test Activity bundle. */
export async function activityInfo(): Promise<{
  readonly activityId: string;
  readonly workflowId: string;
  readonly taskQueue: string;
  readonly attempt: number;
}> {
  const info = getActivityInfo() as unknown as {
    readonly activityId: string;
    readonly workflowExecution?: { readonly workflowId?: string };
    readonly taskQueue: string;
    readonly attempt: number;
  };
  return Object.freeze({
    activityId: info.activityId,
    workflowId: info.workflowExecution?.workflowId ?? 'unknown',
    taskQueue: info.taskQueue,
    attempt: info.attempt,
  });
}
