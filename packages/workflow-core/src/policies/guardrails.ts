/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * Use of this source code is governed by the Apache License.
 */
import type { JsonObject } from '../ir/schema.js';
import type { Money } from '../ports/finops-ledger.js';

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
      (typeof config.spendLimit.amountMicros === 'string' &&
        !/^-?(0|[1-9]\d*)$/.test(config.spendLimit.amountMicros))) {
      throw new Error('FINOPS_CURRENCY_MISMATCH');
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
    maxUnknownCallsPerRun: config.maxUnknownCallsPerRun ?? 1,
  });
}

export interface ComplianceConfig {
  readonly redactionFloor?: 'irreversible' | 'strict';
  readonly retentionFloorDays?: number;
  readonly isolationFloor?: 'tenant' | 'process';
  readonly attestations?: readonly JsonObject[];
}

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

export interface ThrottlingConfig {
  readonly maxConcurrentCalls?: number;
  readonly callsPerMinute?: number;
  readonly platformCeiling?: number;
}

export function compileThrottling(config: ThrottlingConfig): ThrottlingConfig {
  const ceiling = config.platformCeiling;
  if (ceiling !== undefined && (!Number.isSafeInteger(ceiling) || ceiling < 1)) {
    throw new RangeError('Invalid platform ceiling.');
  }
  const limit = config.maxConcurrentCalls ?? config.callsPerMinute;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError('Throttling limits must be positive integers.');
  }
  return Object.freeze({
    ...config,
    ...(ceiling !== undefined && limit !== undefined
      ? { maxConcurrentCalls: Math.min(limit, ceiling), callsPerMinute: Math.min(config.callsPerMinute ?? limit, ceiling) }
      : {}),
  });
}
