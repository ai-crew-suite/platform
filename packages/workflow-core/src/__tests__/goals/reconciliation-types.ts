/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */
import {
  reconcileGoalIteration,
  stopGoalReconciliation,
  toPublicGoalReconciliationResult,
} from '../../goals/reconciliation.js';
import type {
  ReconcileGoalIterationInput,
  ReconcileGoalIterationOutput,
  GoalReconciliationState,
  GoalReconciliationStopReason,
  PublicGoalReconciliationResult,
} from '../../goals/reconciliation.js';

declare const state: GoalReconciliationState;
declare const activityInput: ReconcileGoalIterationInput;
const reason: GoalReconciliationStopReason = 'budget_exhausted';
void reason;

const activityOutput: ReconcileGoalIterationOutput =
  reconcileGoalIteration(activityInput);
void activityOutput;

stopGoalReconciliation(state, 'policy_blocked');
stopGoalReconciliation(state, 'aborted');

// @ts-expect-error legacy and publication stop reasons are not in the public taxonomy.
const invalidReason: GoalReconciliationStopReason = 'over_budget';
void invalidReason;

const publicResult: PublicGoalReconciliationResult =
  toPublicGoalReconciliationResult(state);
// @ts-expect-error internal counters cannot cross the public projection boundary.
void publicResult.iterations;
