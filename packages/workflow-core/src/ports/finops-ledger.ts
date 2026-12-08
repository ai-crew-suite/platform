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
import { PlatformError } from '../errors/platform-error.js';

/** Exact integer micro-unit amount; string form is canonical for JSON storage. */
export type DecimalAmount = bigint | string;

/** Currency-aware money value that never requires floating-point arithmetic. */
export interface Money {
  readonly amountMicros: DecimalAmount;
  readonly currency: string;
}

/** Parses integer micros and rejects float-shaped or non-canonical strings. */
export function parseDecimalAmount(amount: DecimalAmount): bigint {
  if (typeof amount === 'bigint') {
    return amount;
  }
  if (!/^-?(0|[1-9]\d*)$/.test(amount)) {
    throw new TypeError('Decimal amount must be a canonical integer micro-unit string');
  }
  return BigInt(amount);
}

/** Adds money with exact integer arithmetic and requires matching currencies. */
export function addMoney(left: Money, right: Money): Money {
  if (left.currency !== right.currency) {
    throw new PlatformError('FINOPS_CURRENCY_MISMATCH');
  }
  return {
    amountMicros: (
      parseDecimalAmount(left.amountMicros) +
      parseDecimalAmount(right.amountMicros)
    ).toString(),
    currency: left.currency,
  };
}

/** Compares two amounts exactly; currency mismatch is rejected. */
export function compareMoney(left: Money, right: Money): -1 | 0 | 1 {
  if (left.currency !== right.currency) {
    throw new PlatformError('FINOPS_CURRENCY_MISMATCH');
  }
  const leftMicros = parseDecimalAmount(left.amountMicros);
  const rightMicros = parseDecimalAmount(right.amountMicros);
  return leftMicros < rightMicros ? -1 : leftMicros > rightMicros ? 1 : 0;
}

/** Independent hard caps enforced before work starts. */
export interface BudgetLimits {
  readonly maxSpend: Money;
  readonly maxTotalTokens: number;
  readonly maxSteps: number;
  readonly maxWallClockMs: number;
  readonly maxFanOutWidth: number;
  readonly maxConcurrentCalls: number;
  readonly maxTotalAttempts: number;
}

/** Stable idempotency scope for one logical-run reservation. */
export interface ReservationKey {
  readonly tenantRef: string;
  readonly logicalRunId: string;
  readonly reservationId: string;
}

/** Budget consumption request atomically considered by reserveMany. */
export interface ReservationRequest extends ReservationKey {
  readonly estimatedCost: Money;
  readonly maxTokens: number;
  readonly steps: number;
  readonly elapsedWallClockMs: number;
  readonly fanOutWidth: number;
  readonly concurrentCalls: number;
  readonly attempts: number;
}

/** Whether provider-reported usage is known without substituting a zero. */
export type UsageStatus = 'REPORTED' | 'ESTIMATED' | 'UNKNOWN';

/** Actual usage for a reservation; UNKNOWN carries null metrics and cost. */
export type SettledUsage =
  | {
      readonly status: 'UNKNOWN';
      readonly inputTokens: null;
      readonly outputTokens: null;
      readonly estimatedCost: null;
    }
  | {
      readonly status: Exclude<UsageStatus, 'UNKNOWN'>;
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly estimatedCost: Money;
    };

/** Immutable settlement identity and measured usage. */
export interface FinOpsSettlement extends ReservationKey {
  readonly settlementId: string;
  readonly usage: SettledUsage;
}

/** Idempotent settlement outcome. */
export type SettlementResult =
  | { readonly outcome: 'settled'; readonly settlementId: string }
  | { readonly outcome: 'already_settled'; readonly settlementId: string };

/** Usage aggregate that retains unreported usage as an explicit state/count. */
export interface UsageSummary {
  readonly tenantRef: string;
  readonly logicalRunId: string;
  /** Null when any settlement has unknown cost; never presents a lower bound as total. */
  readonly settledCost: Money | null;
  readonly knownSettledCost: Money;
  /** Null when any settlement has unknown token usage. */
  readonly totalTokens: number | null;
  readonly settledSteps: number;
  readonly unknownUsage: {
    readonly present: boolean;
    readonly count: number;
  };
}

/** Append-only, idempotent budget and usage accounting boundary. */
export interface FinOpsLedgerStore {
  /**
   * Atomically reserves every request or rejects the whole batch before work.
   * Repeating an existing reservation key must not consume budget twice.
   *
   * @throws {PlatformError} With `FINOPS_BUDGET_EXCEEDED` if any hard limit
   * would be exceeded.
   */
  reserveMany(
    limits: BudgetLimits,
    requests: readonly ReservationRequest[],
  ): Promise<readonly ReservationKey[]>;

  /** Settles once per `settlementId`; duplicate IDs do not charge twice. */
  settle(settlement: FinOpsSettlement): Promise<SettlementResult>;

  /** Releases an unsettled reservation without creating a settlement record. */
  release(key: ReservationKey): Promise<boolean>;

  /** Returns usage while preserving unknown measurements explicitly. */
  getUsageSummary(
    tenantRef: string,
    logicalRunId: string,
  ): Promise<UsageSummary>;
}
