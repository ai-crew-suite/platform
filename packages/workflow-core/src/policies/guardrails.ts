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
import type { JsonObject } from '../ir/schema.js';
import type { Money } from '../ports/finops-ledger.js';

/** Independent hard FinOps ceilings for one logical run. */
export interface FinOpsConfig {
  readonly spendLimit?: Money;
  readonly tokenLimit?: number;
  readonly llmCallLimit?: number;
  readonly stepLimit?: number;
  readonly wallClockLimitMs?: number;
  readonly warningThresholdRatio?: number;
  readonly maxUnknownCallsPerRun?: number;
}

/** Compiles and validates FinOps declarations. */
export function compileFinOps(config: FinOpsConfig): FinOpsConfig {
  if (config.spendLimit) {
    if (!/^[A-Z]{3}$/.test(config.spendLimit.currency) ||
      !isNonNegativeIntegerDecimal(config.spendLimit.amountMicros)) {
      throw new Error('FINOPS_CURRENCY_MISMATCH');
    }
  }
  for (const [name, value] of [
    ['tokenLimit', config.tokenLimit],
    ['llmCallLimit', config.llmCallLimit],
    ['stepLimit', config.stepLimit],
    ['wallClockLimitMs', config.wallClockLimitMs],
    ['maxUnknownCallsPerRun', config.maxUnknownCallsPerRun],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive integer.`);
    }
  }
  if (config.warningThresholdRatio !== undefined &&
    (!Number.isFinite(config.warningThresholdRatio) ||
      config.warningThresholdRatio < 0 ||
      config.warningThresholdRatio > 1)) {
    throw new RangeError('Warning threshold must be in [0, 1].');
  }
  return Object.freeze({
    ...config,
    ...(config.spendLimit === undefined ? {} : {
      spendLimit: Object.freeze({
        currency: config.spendLimit.currency,
        amountMicros: String(config.spendLimit.amountMicros),
      }),
    }),
    maxUnknownCallsPerRun: config.maxUnknownCallsPerRun ?? 1,
  });
}

/** Monotonic workflow compliance restrictions. */
export interface ComplianceConfig {
  readonly redactionFloor?: 'irreversible' | 'strict';
  readonly retentionFloorDays?: number;
  readonly isolationFloor?: 'tenant' | 'process';
  readonly attestations?: readonly JsonObject[];
}

/** Compiles compliance restrictions without permitting weaker policy. */
export function compileCompliance(config: ComplianceConfig): ComplianceConfig {
  if (config.redactionFloor === 'reversible' as unknown as ComplianceConfig['redactionFloor']) {
    throw new Error('Weakened redaction policy is prohibited.');
  }
  if (config.retentionFloorDays !== undefined &&
    (!Number.isSafeInteger(config.retentionFloorDays) || config.retentionFloorDays < 1)) {
    throw new RangeError('Retention floor must be positive.');
  }
  return Object.freeze({ ...config });
}

/** Author-declared throttling ceilings. */
export interface ThrottlingConfig {
  readonly maxConcurrentCalls?: number;
  readonly callsPerMinute?: number;
  readonly platformCeiling?: number;
}

/** Clamps all workflow throttling values to the immutable platform ceiling. */
export function compileThrottling(config: ThrottlingConfig): ThrottlingConfig {
  const values = [config.maxConcurrentCalls, config.callsPerMinute, config.platformCeiling];
  if (values.some(value => value !== undefined &&
      (!Number.isSafeInteger(value) || value < 1))) {
    throw new RangeError('Throttling limits must be positive integers.');
  }
  const ceiling = config.platformCeiling;
  return Object.freeze({
    ...config,
    ...(config.maxConcurrentCalls === undefined ? {} : {
      maxConcurrentCalls: ceiling === undefined
        ? config.maxConcurrentCalls
        : Math.min(config.maxConcurrentCalls, ceiling),
    }),
    ...(config.callsPerMinute === undefined ? {} : {
      callsPerMinute: ceiling === undefined
        ? config.callsPerMinute
        : Math.min(config.callsPerMinute, ceiling),
    }),
  });
}

/** Portable bounded Temporal retry policy. */
export interface ResilienceConfig {
  readonly maximumAttempts?: number;
  readonly backoffCoefficient?: number;
  readonly maximumIntervalMs?: number;
  readonly startToCloseTimeoutMs?: number;
  readonly scheduleToCloseTimeoutMs?: number;
}

/** Compiles safe resilience defaults and strict author ceilings. */
export function compileResilience(config: ResilienceConfig): Required<ResilienceConfig> {
  if (config.maximumAttempts !== undefined &&
      (!Number.isInteger(config.maximumAttempts) ||
       config.maximumAttempts < 1 ||
       config.maximumAttempts > 5)) {
    throw new RangeError('maximumAttempts must be an integer in [1, 5].');
  }
  if (config.backoffCoefficient !== undefined &&
      (!Number.isFinite(config.backoffCoefficient) || config.backoffCoefficient <= 0)) {
    throw new RangeError('backoffCoefficient must be finite and positive.');
  }
  for (const [name, value, maximum] of [
    ['maximumIntervalMs', config.maximumIntervalMs, 60_000],
    ['startToCloseTimeoutMs', config.startToCloseTimeoutMs, 86_400_000],
    ['scheduleToCloseTimeoutMs', config.scheduleToCloseTimeoutMs, 86_400_000],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
      throw new RangeError(`${name} must be finite and positive.`);
    }
    if (value !== undefined && value > maximum) {
      throw new RangeError(`${name} exceeds the platform ceiling.`);
    }
  }
  return Object.freeze({
    maximumAttempts: config.maximumAttempts ?? 2,
    backoffCoefficient: Math.min(4, Math.max(1, config.backoffCoefficient ?? 2)),
    maximumIntervalMs: config.maximumIntervalMs ?? 60_000,
    startToCloseTimeoutMs: config.startToCloseTimeoutMs ?? 10 * 60_000,
    scheduleToCloseTimeoutMs: config.scheduleToCloseTimeoutMs ?? 24 * 60 * 60_000,
  });
}

function isNonNegativeIntegerDecimal(value: bigint | string): boolean {
  const text = String(value);
  return /^(0|[1-9]\d*)$/.test(text);
}
