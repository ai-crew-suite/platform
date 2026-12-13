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

/** Queue classes with distinct bounded Activity profiles. */
export type NodeActivityClass = 'light' | 'capability' | 'reasoning';

/** Immutable Temporal timeouts and retry bounds for one Activity queue class. */
export interface NodeActivityProfile {
  readonly taskQueue: `act.${NodeActivityClass}`;
  readonly startToCloseTimeoutMs: number;
  readonly scheduleToCloseTimeoutMs: number;
  readonly heartbeatTimeoutMs: number;
  readonly maximumAttempts: number;
  readonly backoffCoefficient: number;
  readonly maximumIntervalMs: number;
}

/** Complete immutable profile set used by the deterministic interpreter. */
export type NodeActivityProfiles = Readonly<Record<NodeActivityClass, NodeActivityProfile>>;

/** Platform defaults; ordinary calls use 10m, reasoning calls use 30m. */
export const DEFAULT_NODE_ACTIVITY_PROFILES: NodeActivityProfiles = Object.freeze({
  light: Object.freeze({
    taskQueue: 'act.light',
    startToCloseTimeoutMs: 10 * 60_000,
    scheduleToCloseTimeoutMs: 24 * 60 * 60_000,
    heartbeatTimeoutMs: 30_000,
    maximumAttempts: 2,
    backoffCoefficient: 2,
    maximumIntervalMs: 60_000,
  }),
  capability: Object.freeze({
    taskQueue: 'act.capability',
    startToCloseTimeoutMs: 10 * 60_000,
    scheduleToCloseTimeoutMs: 24 * 60 * 60_000,
    heartbeatTimeoutMs: 30_000,
    maximumAttempts: 2,
    backoffCoefficient: 2,
    maximumIntervalMs: 300_000,
  }),
  reasoning: Object.freeze({
    taskQueue: 'act.reasoning',
    startToCloseTimeoutMs: 30 * 60_000,
    scheduleToCloseTimeoutMs: 24 * 60 * 60_000,
    heartbeatTimeoutMs: 30_000,
    maximumAttempts: 3,
    backoffCoefficient: 2,
    maximumIntervalMs: 60_000,
  }),
});

/** Validates the profile map before worker polling begins. */
export function validateNodeActivityProfiles(
  profiles: NodeActivityProfiles,
): NodeActivityProfiles {
  for (const activityClass of ['light', 'capability', 'reasoning'] as const) {
    const profile = profiles[activityClass];
    if (
      profile.taskQueue !== `act.${activityClass}` ||
      !Number.isSafeInteger(profile.startToCloseTimeoutMs) ||
      profile.startToCloseTimeoutMs < 1 ||
      profile.startToCloseTimeoutMs > 24 * 60 * 60_000 ||
      !Number.isSafeInteger(profile.scheduleToCloseTimeoutMs) ||
      profile.scheduleToCloseTimeoutMs < profile.startToCloseTimeoutMs ||
      profile.scheduleToCloseTimeoutMs > 24 * 60 * 60_000 ||
      !Number.isSafeInteger(profile.heartbeatTimeoutMs) ||
      profile.heartbeatTimeoutMs < 1 ||
      profile.heartbeatTimeoutMs >= profile.startToCloseTimeoutMs ||
      !Number.isInteger(profile.maximumAttempts) ||
      profile.maximumAttempts < 1 ||
      profile.maximumAttempts > 5 ||
      !Number.isFinite(profile.backoffCoefficient) ||
      profile.backoffCoefficient < 1 ||
      profile.backoffCoefficient > 4 ||
      !Number.isSafeInteger(profile.maximumIntervalMs) ||
      profile.maximumIntervalMs < 1 ||
      profile.maximumIntervalMs > 300_000
    ) {
      throw new TypeError(`Invalid NodeActivityProfile for ${activityClass}`);
    }
  }
  return Object.freeze({
    light: Object.freeze({ ...profiles.light }),
    capability: Object.freeze({ ...profiles.capability }),
    reasoning: Object.freeze({ ...profiles.reasoning }),
  });
}
