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
import { ApplicationFailure, activityInfo as getActivityInfo } from '@temporalio/activity';
import type { DefinitionRef } from '@ai-crew-suite/workflow-core';
import type {
  EvaluateChoiceActivityInput,
  ExecuteStepActivityInput,
} from '../workflow/interpreter.js';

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
