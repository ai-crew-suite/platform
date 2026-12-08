/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by Apache-2.0
 */
import { containsCredentialShape } from '../identity/contracts.js';
import type { AgentContext } from '../context/agent-context.js';
import type { CapabilityGateway } from '../governance/capability-contracts.js';
import type { Clock, IdGenerator } from '../ports/determinism.js';
import type { JsonObject, JsonValue } from '../ir/schema.js';

/** One recorded step trajectory. */
export interface AuthorTrajectory<TState = JsonValue, TInput = JsonValue, TResult = JsonValue> {
  readonly stepId: string;
  readonly input: TInput;
  readonly preState: TState;
  readonly postState: TState;
  readonly result: TResult;
  readonly logs?: readonly string[];
  readonly streamEvents?: readonly JsonObject[];
}

/** Offline author-test harness options. */
export interface AuthorHarnessOptions {
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
  readonly context?: AgentContext;
  readonly capabilityGateway?: CapabilityGateway;
  readonly canarySecrets?: readonly string[];
}

/** Vitest/Jest-compatible spy without importing a test framework. */
export interface AuthorHarnessSpy<TArgs extends readonly unknown[] = readonly unknown[], TResult = unknown> {
  (...args: TArgs): TResult;
  readonly calls: readonly (readonly unknown[])[];
  readonly mock: { readonly calls: readonly (readonly unknown[])[] };
}

/** Creates a spy compatible with Vitest/Jest call assertions. */
export function createAuthorSpy<TArgs extends readonly unknown[], TResult>(
  implementation?: (...args: TArgs) => TResult,
): AuthorHarnessSpy<TArgs, TResult> {
  const calls: (readonly unknown[])[] = [];
  const fn = ((...args: TArgs) => {
    calls.push(args);
    return implementation?.(...args);
  }) as AuthorHarnessSpy<TArgs, TResult>;
  Object.defineProperties(fn, {
    calls: { value: calls, enumerable: true },
    mock: { value: { calls }, enumerable: true },
  });
  return fn;
}

/** Offline authoring harness with deterministic ports and redaction checks. */
export interface AuthorTestHarness {
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly context: AgentContext | undefined;
  readonly capabilityGateway: CapabilityGateway | undefined;
  readonly executeStep: <TInput, TResult>(
    stepId: string,
    handler: (input: TInput) => TResult | Promise<TResult>,
    input: TInput,
  ) => Promise<{ readonly stepId: string; readonly result: TResult }>;
  readonly replay: (trajectories: readonly AuthorTrajectory[]) => readonly AuthorTrajectory[];
  readonly assertNoCanaries: (
    captured: unknown,
  ) => void;
  readonly getCaptured: () => {
    readonly state: readonly JsonValue[];
    readonly logs: readonly unknown[];
    readonly streamEvents: readonly JsonObject[];
  };
}

/** Builds an offline author harness; durable timers remain outside this harness. */
export function createAuthorTestHarness(options: AuthorHarnessOptions = {}): AuthorTestHarness {
  const clock = options.clock ?? {
    nowMs: () => 0,
    nowIso: () => '1970-01-01T00:00:00.000Z',
  };
  const idGenerator = options.idGenerator ?? { nextId: () => 'author-test-1' };
  const state: JsonValue[] = [];
  const logs: unknown[] = [];
  const streamEvents: JsonObject[] = [];
  const canaries = options.canarySecrets ?? [];

  const assertNoCanaries = (captured: unknown): void => {
    if (containsCredentialShape(captured)) {
      throw new Error('Captured author-test data contains credential-shaped material.');
    }
    const serialized = JSON.stringify(captured);
    for (const canary of canaries) {
      if (serialized.includes(canary)) {
        throw new Error('Captured author-test data contains a canary secret.');
      }
    }
  };

  return Object.freeze({
    clock,
    idGenerator,
    context: options.context,
    capabilityGateway: options.capabilityGateway,
    executeStep: async <TInput, TResult>(
      stepId: string,
      handler: (input: TInput) => TResult | Promise<TResult>,
      input: TInput,
    ) => {
      const result = await handler(input);
      state.push(input as JsonValue);
      state.push(result as JsonValue);
      assertNoCanaries({ input, result });
      return Object.freeze({ stepId, result });
    },
    replay: (trajectories: readonly AuthorTrajectory[]) => {
      for (const trajectory of trajectories) {
        state.push(trajectory.preState as JsonValue);
        state.push(trajectory.postState as JsonValue);
        for (const log of trajectory.logs ?? []) logs.push(log);
        streamEvents.push(...(trajectory.streamEvents ?? []));
      }
      assertNoCanaries({ state, logs, streamEvents });
      return Object.freeze([...trajectories]);
    },
    assertNoCanaries,
    getCaptured: () => Object.freeze({
      state: Object.freeze([...state]),
      logs: Object.freeze([...logs]),
      streamEvents: Object.freeze([...streamEvents]),
    }),
  });
}

/** Backward-compatible short name for the author harness. */
export const createTestHarness = createAuthorTestHarness;
