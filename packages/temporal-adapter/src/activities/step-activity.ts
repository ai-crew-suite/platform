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
import { randomUUID } from 'node:crypto';
import {
  RedactionEngine,
  assertCredentialFreePayload,
  canonicalJsonStringify,
  createFrozenJsonSnapshot,
  sha256Hex,
  validateAndMergeStateDelta,
  validateJsonSchemaValue,
} from '@ai-crew-suite/workflow-core';
import type {
  AgentContext,
  AgentContextIdentity,
  DefinitionRef,
  EventTransformer,
  JsonObject,
  JsonSchema,
  PrincipalRef,
  RunEventEnvelope,
  RunStore,
  StepWrapper,
} from '@ai-crew-suite/workflow-core';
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

/** Input for an append-only RunStore business milestone Activity. */
export interface CheckpointMilestoneActivityInput {
  readonly identity: ExecuteStepActivityInput['identity'];
  readonly runId: string;
  readonly nodeId: string;
  readonly operationRef: string;
  readonly name: string;
  readonly data?: unknown;
  readonly dataDigest?: string;
  readonly dataSchema?: JsonSchema;
}

/** Frozen worker-local handler registry for exactly one bundled revision. */
export type StepHandlerRegistry = Readonly<Record<
  string,
  (input: unknown, secondaryInput?: unknown) => unknown | Promise<unknown>
>>;

/** Frozen worker-local registry for author-owned exclusive-choice predicates. */
export type ChoiceHandlerRegistry = Readonly<Record<string, (state: unknown) => boolean | Promise<boolean>>>;

/** Activity-side extension bindings and provenance telemetry hook. */
export interface StepActivityOptions {
  readonly executionHooks?: readonly {
    readonly name: string;
    readonly wrapStep: StepWrapper;
  }[];
  readonly provenanceSink?: (
    provenance: NonNullable<ExecuteStepActivityInput['promptProvenance']>,
  ) => void;
  readonly contextFactory?: (
    identity: AgentContextIdentity & { readonly principal: PrincipalRef },
  ) => AgentContext;
  readonly adapter?: {
    matches(input: ExecuteStepActivityInput): boolean;
    execute(
      input: ExecuteStepActivityInput,
      handler: StepHandlerRegistry[string] | undefined,
      args: unknown,
      secondaryArgs: readonly unknown[] | undefined,
      context: AgentContext | undefined,
    ): unknown | Promise<unknown>;
  };
  readonly runStore?: Pick<RunStore, 'appendNextEvent'>;
  readonly redaction?: RedactionEngine;
  readonly eventTransform?: (event: JsonObject) => JsonObject | null;
}

/** Serializable schedule tick request executed outside the workflow isolate. */
export interface EvaluateSchedulePrefilterActivityInput {
  readonly handlersDigest: string;
  readonly handlerRef: string;
  readonly runId: string;
  readonly snapshot: unknown;
}

/** Executes a step only when the frozen handler digest matches the pinned request. */
export function createStepActivity(
  handlersDigest: string,
  registry: StepHandlerRegistry,
  options: StepActivityOptions = {},
): (input: ExecuteStepActivityInput) => Promise<unknown> {
  const frozen = Object.freeze({ ...registry });
  const hooks = Object.freeze([...(options.executionHooks ?? [])]);
  return async (input) => {
    if (input.handlersDigest !== handlersDigest) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    const handler = frozen[input.handlerRef ?? input.nodeId] ?? frozen[input.nodeId];
    const adapter = options.adapter?.matches(input) === true
      ? options.adapter
      : undefined;
    if (
      !handler &&
      adapter === undefined &&
      input.kind !== 'capability' &&
      input.kind !== 'reasoning'
    ) {
      throw ApplicationFailure.nonRetryable(
        'REVISION_UNAVAILABLE',
        'RevisionUnavailable',
      );
    }
    assertCredentialFreePayload(input.args, 'step input');
    assertCredentialFreePayload(input.activityArgs, 'step secondary input');
    assertCredentialFreePayload(input.promptContext, 'step prompt context');
    assertCredentialFreePayload(input.contextSources, 'turn prompt context');
    if (input.promptProvenance) options.provenanceSink?.(
      Object.freeze({ ...input.promptProvenance }),
    );

    const args = createFrozenJsonSnapshot(input.args);
    const secondaryArgs = input.activityArgs?.map(value =>
      createFrozenJsonSnapshot(value),
    );
    if (options.contextFactory && !input.runId) {
      throw ApplicationFailure.nonRetryable(
        'RUN_IDENTITY_UNBOUND',
        'ActivityPortUnbound',
      );
    }
    const context = input.runId === undefined
      ? undefined
      : options.contextFactory?.({
          tenantId: input.identity.tenantRef,
          principalId: input.identity.initiator.kind === 'user'
            ? input.identity.initiator.entityRef
            : input.identity.initiator.servicePrincipalId,
          runId: input.runId,
          principal: input.identity.initiator,
        });
    if (!handler && context === undefined) {
      throw ApplicationFailure.nonRetryable(
        'AGENT_CONTEXT_PORT_UNBOUND',
        'ActivityPortUnbound',
      );
    }
    const invoke = (): unknown | Promise<unknown> => {
      if (adapter) {
        return adapter.execute(input, handler, args, secondaryArgs, context);
      }
      if (!handler) {
        if (input.kind === 'capability' && input.capability) {
          return context!.capability.dispatch(
            input.capability,
            args as JsonObject,
          );
        }
        if (input.kind === 'reasoning') {
          return context!.model.invoke({
            ...(input.reasoning ?? {}),
            state: args,
          } as JsonObject);
        }
        throw ApplicationFailure.nonRetryable(
          'REVISION_UNAVAILABLE',
          'RevisionUnavailable',
        );
      }
      if (secondaryArgs !== undefined) {
        return secondaryArgs.length >= 2
          ? handler(secondaryArgs[0], secondaryArgs[1])
          : handler(secondaryArgs[0]);
      }
      return context === undefined ? handler(args) : handler(args, context);
    };
    await publishStepEvent(options, input, 'step.started', {});
    try {
      const result = await executeWithExtensions(
        hooks,
        Object.freeze({
          nodeId: input.nodeId,
          operationRef: input.operationRef,
          tenantRef: input.identity.tenantRef,
          principal: input.identity.initiator,
        }) as unknown as JsonObject,
        invoke,
      );
      assertCredentialFreePayload(result, 'step result');

      let validated: unknown;
      if (input.resultContract === 'void') {
        if (result !== undefined) {
          throw ApplicationFailure.nonRetryable(
            'TERMINAL_OUTCOME_MUST_RETURN_VOID',
            'TerminalOutcomeContractError',
          );
        }
        validated = undefined;
      } else if (input.resultSchema !== undefined) {
        try {
          validateJsonSchemaValue(result, input.resultSchema);
        } catch (error) {
          throw ApplicationFailure.nonRetryable(
            'PARALLEL_RESULT_SCHEMA_VIOLATION',
            'StateContractValidationError',
            error instanceof Error ? error.message : 'Invalid branch result',
          );
        }
      }
      if (input.resultContract === 'delta') {
        if (!input.stateSchema) {
          throw ApplicationFailure.nonRetryable(
            'STATE_SCHEMA_REQUIRED',
            'StateContractValidationError',
          );
        }
        try {
          validated = validateAndMergeStateDelta(
            input.stateForMerge === undefined
              ? args
              : createFrozenJsonSnapshot(input.stateForMerge),
            result,
            input.stateSchema,
          );
        } catch (error) {
          throw ApplicationFailure.nonRetryable(
            'STATE_CONTRACT_VIOLATION',
            'StateContractValidationError',
            error instanceof Error ? error.message : 'Invalid state delta',
          );
        }
      } else if (validated === undefined && result !== undefined) {
        validated = createFrozenJsonSnapshot(result);
      }
      await publishStepEvent(options, input, 'step.completed', {});
      return validated;
    } catch (error) {
      await publishStepEvent(
        options,
        input,
        'step.failed',
        stepFailurePayload(options.redaction, error),
      );
      throw error;
    }
  };
}

async function publishStepEvent(
  options: StepActivityOptions,
  input: ExecuteStepActivityInput,
  type: 'step.started' | 'step.completed' | 'step.failed',
  payload: JsonObject,
): Promise<void> {
  const append = options.runStore?.appendNextEvent;
  if (append === undefined || input.runId === undefined) return;
  const event: Omit<RunEventEnvelope, 'seq'> = {
    eventVersion: 1,
    tenantRef: input.identity.tenantRef,
    runId: input.runId,
    logicalRunId: input.runId,
    eventId: randomUUID(),
    timestampIso: new Date().toISOString(),
    category: 'step',
    type,
    occurrenceId: input.operationRef,
    stepId: input.nodeId,
    payload,
  };
  const transformed = options.eventTransform === undefined
    ? event as unknown as JsonObject
    : options.eventTransform(event as unknown as JsonObject);
  if (transformed === null) return;
  await append.call(
    options.runStore,
    transformed as unknown as Omit<RunEventEnvelope, 'seq'>,
  );
}

function stepFailurePayload(
  redaction: RedactionEngine | undefined,
  error: unknown,
): JsonObject {
  const errorRecord =
    error !== null && typeof error === 'object'
      ? error as Record<string, unknown>
      : {};
  const classification = {
    errorType:
      typeof errorRecord['type'] === 'string'
        ? errorRecord['type']
        : error instanceof Error
          ? error.name
          : typeof error,
  };
  return (redaction ?? new RedactionEngine()).redact(classification).value as JsonObject;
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
    const result = await handler(createFrozenJsonSnapshot(input.state));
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
      const migrated = await handler(createFrozenJsonSnapshot(input.state));
      assertCredentialFreePayload(migrated, 'state migration result');
      const validated = createFrozenJsonSnapshot(migrated);
      validateJsonSchemaValue(validated, input.stateSchema);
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

/** Creates the idempotent RunStore business-milestone Activity. */
export function createCheckpointMilestoneActivity(
  store: Pick<RunStore, 'checkpoint'> | undefined,
): (input: CheckpointMilestoneActivityInput) => Promise<unknown> {
  const receipts = new Map<string, Promise<unknown>>();
  return async input => {
    if (!store) {
      throw ApplicationFailure.nonRetryable(
        'RUN_STORE_UNBOUND',
        'ActivityPortUnbound',
      );
    }

    assertCredentialFreePayload(input.data, 'checkpoint milestone data');
    if (input.dataSchema && input.data !== undefined) {
      validateJsonSchemaValue(input.data, input.dataSchema);
    }
    if (input.data !== undefined && input.dataDigest !== undefined) {
      const actual = `sha256:${sha256Hex(canonicalJsonStringify(input.data))}`;
      if (actual !== input.dataDigest) {
        throw ApplicationFailure.nonRetryable(
          'SECURITY_DIGEST_MISMATCH',
          'MilestoneDigestMismatch',
        );
      }
    }
    const existing = receipts.get(input.operationRef);
    if (existing) return existing;
    const receipt = store.checkpoint(
      input.identity.tenantRef,
      input.runId,
      input.name,
      input.data === undefined ? undefined : createFrozenJsonSnapshot(input.data),
    );
    receipts.set(input.operationRef, receipt);
    return receipt;
  };
}

/** Executes a pure compiled schedule prefilter as a deterministic gatekeeper. */
export function createSchedulePrefilterActivity(
  handlersDigest: string,
  registry: Readonly<Record<string, (...args: readonly never[]) => unknown>>,
): (input: EvaluateSchedulePrefilterActivityInput) => Promise<boolean> {
  const frozen = Object.freeze({ ...registry });
  return async input => {
    if (input.handlersDigest !== handlersDigest) {
      throw ApplicationFailure.nonRetryable('REVISION_UNAVAILABLE', 'RevisionUnavailable');
    }
    const handler = frozen[input.handlerRef] as
      | ((snapshot: unknown) => boolean | Promise<boolean>)
      | undefined;
    if (!handler) {
      throw ApplicationFailure.nonRetryable('SCHEDULE_PREFILTER_UNAVAILABLE', 'RevisionUnavailable');
    }
    const result = await handler(createFrozenJsonSnapshot(input.snapshot));
    if (typeof result !== 'boolean') {
      throw ApplicationFailure.nonRetryable(
        'SCHEDULE_PREFILTER_MUST_RETURN_BOOLEAN',
        'SchedulePrefilterContractError',
      );
    }
    return result;
  };
}

/** Applies registered transforms only to author-emitted custom events. */
export function transformAuthorEvent(
  event: JsonObject,
  hooks: readonly {
    readonly name: string;
    readonly transformEvent: EventTransformer;
  }[],
): JsonObject | null {
  const eventType = event['type'];
  if (typeof eventType !== 'string' || !eventType.startsWith('author.')) {
    return deepFreezeEvent(event);
  }
  let transformed: JsonObject | null = deepFreezeEvent(event);
  for (const hook of hooks) {
    if (transformed === null) break;
    const next = hook.transformEvent(createFrozenJsonSnapshot(transformed));
    if (next === null) return null;
    assertCredentialFreePayload(next, 'author event transform');
    if (typeof next['type'] !== 'string' || !next['type'].startsWith('author.')) {
      throw new TypeError('Event transforms cannot mutate canonical platform events.');
    }
    transformed = deepFreezeEvent(next);
  }
  return transformed;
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

async function executeWithExtensions(
  hooks: readonly { readonly name: string; readonly wrapStep: StepWrapper }[],
  context: JsonObject,
  handler: () => unknown | Promise<unknown>,
): Promise<unknown> {
  let failure: unknown;
  let terminal = handler;
  let invoked = true;
  for (let index = hooks.length - 1; index >= 0; index -= 1) {
    const hook = hooks[index]!;
    const next = terminal;
    terminal = async () => {
      const previous = invoked;
      invoked = false;
      try {
        const result = await hook.wrapStep(context, async () => {
          invoked = true;
          try {
            return await next();
          } catch (error) {
            failure = error;
            throw error;
          }
        });
        if (!invoked && previous) {
          throw new TypeError(`Workflow extension "${hook.name}" did not continue execution`);
        }
        return result;
      } catch (error) {
        failure ??= error;
        throw error;
      }
    };
  }
  try {
    return await terminal();
  } catch (error) {
    failure ??= error;
    throw failure;
  } finally {
    if (failure !== undefined && hooks.length > 0) {
      throw failure;
    }
  }
}

function deepFreezeEvent(event: JsonObject): JsonObject {
  return createFrozenJsonSnapshot(event);
}
