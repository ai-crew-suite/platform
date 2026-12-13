/**
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by Apache License, Version 2.0 (the "License");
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
 *
 * Activity execution wrappers, Worker Versioning & Lane 3 Interceptors
 *
 * Consumed by `apps/execution-worker`: wraps step / capability / reasoning / reauth Activities, timeouts, and Lane 3 OTel / identity interceptors
 * - Executes all author step handlers, reasoning turns, capability calls, and re-consent verification checks inside Activities with frozen boot-validated `NodeActivityProfile` timeouts, heartbeats, cooperative cancellation, and Invariant V2 `(definitionRef, handlersDigest)` verification (`revision_unavailable` non-retryable rejection on mismatch).
 * - Wires closed Lane 3 infrastructure interceptors (`@temporalio/interceptors-opentelemetry` + secret-free `RunIdentity` header propagation) and wraps Lane 1 `.extend({ execution })` hooks inside the Activity attempt.
 */
export {
  createChoiceActivity,
  createCheckpointMilestoneActivity,
  createMigrationActivity,
  createSchedulePrefilterActivity,
  createStepActivity,
  activityInfo,
  verifyFrozenRevision,
  transformAuthorEvent,
} from './activities/step-activity.js';
export {
  createReauthVerificationActivity,
} from './activities/reauth-activity.js';
export type {
  ReauthVerificationActivityOptions,
  ReauthVerificationOutcome,
  VerifyReauthActivityInput,
} from './activities/reauth-activity.js';
export {
  DEFAULT_NODE_ACTIVITY_PROFILES,
  validateNodeActivityProfiles,
} from './activities/profile.js';
export type {
  ChoiceHandlerRegistry,
  CheckpointMilestoneActivityInput,
  MigrateStateActivityInput,
  StepActivityOptions,
  EvaluateSchedulePrefilterActivityInput,
  StepHandlerRegistry,
} from './activities/step-activity.js';
export type {
  NodeActivityClass,
  NodeActivityProfile,
  NodeActivityProfiles,
} from './activities/profile.js';
