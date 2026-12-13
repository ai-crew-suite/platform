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
import { canonicalJsonStringify } from '../ir/canonical.js';
import { RedactionEngine } from '../security/redaction.js';
import type { ComplianceConfig } from '../policies/guardrails.js';
import { compileCompliance } from '../policies/guardrails.js';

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
  readonly compliance?: ComplianceConfig;
  readonly guardrails?: readonly AuthorHarnessGuardrail[];
}

/** Named fail-closed policy applied to every value captured by the harness. */
export interface AuthorHarnessGuardrail {
  readonly name: string;
  readonly check: (value: unknown) => boolean | readonly string[];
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
  readonly captureLog: (log: unknown) => void;
  readonly captureStreamEvent: (event: JsonObject) => void;
  readonly assertNoCanaries: (
    captured: unknown,
  ) => void;
  readonly assertNoCredentialLeaks: (captured: unknown) => void;
  readonly assertNoPiiLeaks: (captured: unknown) => void;
  readonly assertGuardrails: (captured: unknown) => void;
  readonly getCaptured: () => {
    readonly state: readonly JsonValue[];
    readonly logs: readonly unknown[];
    readonly streamEvents: readonly JsonObject[];
    readonly trajectories: readonly AuthorTrajectory[];
  };
}

/** Builds an offline author harness; durable timers remain outside this harness. */
export function createAuthorTestHarness(options: AuthorHarnessOptions = {}): AuthorTestHarness {
  const compliance = compileCompliance({
    ...options.compliance,
    redactionFloor: options.compliance?.redactionFloor ?? 'strict',
  });
  const clock = options.clock ?? {
    nowMs: () => 0,
    nowIso: () => '1970-01-01T00:00:00.000Z',
  };
  const idGenerator = options.idGenerator ?? { nextId: () => 'author-test-1' };
  const state: JsonValue[] = [];
  const logs: unknown[] = [];
  const streamEvents: JsonObject[] = [];
  const capturedTrajectoryState: AuthorTrajectory[] = [];
  const canaries = options.canarySecrets ?? [];
  const redaction = new RedactionEngine();
  assertProductionContracts(options.context, options.capabilityGateway);

  const assertNoCanaries = (captured: unknown): void => {
    const serialized = safeSerialize(captured);
    for (const canary of canaries) {
      if (canary && serialized.includes(canary)) {
        throw new Error('Captured author-test data contains a canary secret.');
      }
    }
  };

  const assertNoCredentialLeaks = (captured: unknown): void => {
    redaction.assertSafe(captured);
    if (containsCredentialShape(captured)) {
      throw new Error('Captured author-test data contains credential-shaped material.');
    }
  };

  const assertNoPiiLeaks = (captured: unknown): void => {
    assertNoCredentialLeaks(captured);
    if (redaction.redact(captured).changed) {
      throw new Error('Captured author-test data contains PII or secret-shaped material.');
    }
  };

  const assertGuardrails = (captured: unknown): void => {
    if (
      compliance.redactionFloor !== 'strict' &&
      compliance.redactionFloor !== 'irreversible'
    ) {
      throw new Error('Author harness requires STRICT_REDACT compliance.');
    }
    for (const guardrail of options.guardrails ?? []) {
      const result = guardrail.check(captured);
      if (
        result === false ||
        (Array.isArray(result) && result.length > 0)
      ) {
        throw new Error(`Author harness guardrail failed: ${guardrail.name}`);
      }
    }
  };

  const sanitizeCapture = (captured: unknown): JsonValue => {
    assertNoCredentialLeaks(captured);
    assertGuardrails(captured);
    const serialized = canonicalJsonStringify(captured);
    const redacted = redaction.redact(JSON.parse(serialized) as JsonValue).value;
    const redactedValue = replaceCanaries(redacted, canaries);
    const safeSerialized = canonicalJsonStringify(redactedValue);
    assertNoCanaries(redactedValue);
    assertNoPiiLeaks(redactedValue);
    return JSON.parse(safeSerialized) as JsonValue;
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
      const safeInput = sanitizeCapture(input);
      const safeResult = sanitizeCapture(result);
      state.push(safeInput, safeResult);
      capturedTrajectoryState.push(Object.freeze({
        stepId,
        input: safeInput,
        preState: safeInput,
        postState: safeResult,
        result: safeResult,
      }));
      return Object.freeze({ stepId, result });
    },
    replay: (trajectories: readonly AuthorTrajectory[]) => {
      const capturedTrajectories: AuthorTrajectory[] = [];
      const capturedState: JsonValue[] = [];
      const capturedLogs: JsonValue[] = [];
      const capturedEvents: JsonObject[] = [];
      for (const trajectory of trajectories) {
        const safeInput = sanitizeCapture(trajectory.input);
        const safePreState = sanitizeCapture(trajectory.preState);
        const safePostState = sanitizeCapture(trajectory.postState);
        const safeResult = sanitizeCapture(trajectory.result);
        const safeLogs = (trajectory.logs ?? []).map(log => sanitizeCapture(log) as string);
        const safeEvents = (trajectory.streamEvents ?? []).map(event =>
          sanitizeCapture(event) as JsonObject);
        const safeTrajectory = Object.freeze({
          stepId: trajectory.stepId,
          input: safeInput,
          preState: safePreState,
          postState: safePostState,
          result: safeResult,
          ...(trajectory.logs === undefined ? {} : { logs: Object.freeze(safeLogs) }),
          ...(trajectory.streamEvents === undefined
            ? {}
            : { streamEvents: Object.freeze(safeEvents) }),
        });
        capturedState.push(safePreState, safePostState);
        capturedLogs.push(...safeLogs);
        capturedEvents.push(...safeEvents);
        capturedTrajectories.push(safeTrajectory);
      }
      state.push(...capturedState);
      logs.push(...capturedLogs);
      streamEvents.push(...capturedEvents);
      capturedTrajectoryState.push(...capturedTrajectories);
      assertGuardrails({ state, logs, streamEvents });
      return Object.freeze(capturedTrajectories);
    },
    captureLog: (log: unknown) => {
      logs.push(sanitizeCapture(log));
    },
    captureStreamEvent: (event: JsonObject) => {
      streamEvents.push(sanitizeCapture(event) as JsonObject);
    },
    assertNoCanaries,
    assertNoCredentialLeaks,
    assertNoPiiLeaks,
    assertGuardrails,
    getCaptured: () => Object.freeze({
      state: Object.freeze([...state]),
      logs: Object.freeze([...logs]),
      streamEvents: Object.freeze([...streamEvents]),
      trajectories: Object.freeze([...capturedTrajectoryState]),
    }),
  });
}

/** Backward-compatible short name for the author harness. */
export const createTestHarness = createAuthorTestHarness;

function replaceCanaries(value: unknown, canaries: readonly string[]): JsonValue {
  if (typeof value === 'string') {
    let result = value;
    for (const canary of canaries) {
      if (canary) result = result.split(canary).join('[REDACTED:CANARY]');
    }
    return result;
  }
  if (Array.isArray(value)) return value.map(item => replaceCanaries(item, canaries));
  if (value !== null && typeof value === 'object') {
    const output: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = replaceCanaries(item, canaries);
    }
    return output;
  }
  return value as JsonValue;
}

function safeSerialize(value: unknown): string {
  try {
    return canonicalJsonStringify(value);
  } catch {
    return String(value);
  }
}

function assertProductionContracts(
  context: AgentContext | undefined,
  capabilityGateway: CapabilityGateway | undefined,
): void {
  if (context !== undefined) {
    const candidate = context as unknown as Record<string, unknown>;
    for (const port of [
      'model',
      'capability',
      'memory',
      'artifacts',
      'audit',
      'platform',
      'runtime',
      'lifecycle',
      'health',
      'vector',
    ]) {
      if (candidate[port] === null || typeof candidate[port] !== 'object') {
        throw new TypeError('Author harness AgentContext contract mismatch.');
      }
    }
  }
  if (capabilityGateway !== undefined) {
    const candidate = capabilityGateway as unknown as Record<string, unknown>;
    for (const method of ['stage', 'invoke', 'commit']) {
      if (typeof candidate[method] !== 'function') {
        throw new TypeError('Author harness CapabilityGateway contract mismatch.');
      }
    }
  }
}
