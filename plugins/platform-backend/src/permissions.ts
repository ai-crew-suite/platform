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

/** Stable action-bound Backstage permission names for the control plane. */
export const CONTROL_PLANE_PERMISSIONS = Object.freeze({
  runAdmit: 'ai-crew-suite.run.admit',
  runRead: 'ai-crew-suite.run.read',
  runControl: 'ai-crew-suite.run.control',
  sessionRead: 'ai-crew-suite.session.read',
  sessionWrite: 'ai-crew-suite.session.write',
  approvalSettle: 'ai-crew-suite.approval.settle',
  clarificationSettle: 'ai-crew-suite.clarification.settle',
  scheduleRead: 'ai-crew-suite.schedule.read',
  scheduleManage: 'ai-crew-suite.schedule.manage',
  webhookAdmit: 'ai-crew-suite.webhook.admit',
  artifactUpload: 'ai-crew-suite.artifact.upload',
  artifactRead: 'ai-crew-suite.artifact.read',
  memoryRead: 'ai-crew-suite.memory.read',
  memoryWrite: 'ai-crew-suite.memory.write',
  memoryForget: 'ai-crew-suite.memory.forget',
  usageRead: 'ai-crew-suite.usage.read',
  feedbackWrite: 'ai-crew-suite.feedback.write',
  operatorRead: 'ai-crew-suite.operator.read',
  operatorRecover: 'ai-crew-suite.operator.recover',
  policyRecover: 'ai-crew-suite.policy.recover',
  workflowRead: 'ai-crew-suite.workflow.read',
  workflowPromote: 'ai-crew-suite.workflow.promote',
  policyManage: 'ai-crew-suite.policy.manage',
  contextGround: 'ai-crew-suite.context.ground',
  followUpSuggestionsRead: 'ai-crew-suite.follow-up-suggestions.read',
  voiceControl: 'ai-crew-suite.voice.control',
  notificationDispatch: 'ai-crew-suite.notification.dispatch',
  notificationRead: 'ai-crew-suite.notification.read',
} as const);

/** One registered permission action. */
export type ControlPlanePermission =
  (typeof CONTROL_PLANE_PERMISSIONS)[keyof typeof CONTROL_PLANE_PERMISSIONS];

/** User-safe permission set allowed by the repository's baseline policy. */
export const BASELINE_USER_PERMISSIONS: ReadonlySet<ControlPlanePermission> = new Set([
  CONTROL_PLANE_PERMISSIONS.runAdmit,
  CONTROL_PLANE_PERMISSIONS.runRead,
  CONTROL_PLANE_PERMISSIONS.runControl,
  CONTROL_PLANE_PERMISSIONS.sessionRead,
  CONTROL_PLANE_PERMISSIONS.sessionWrite,
  CONTROL_PLANE_PERMISSIONS.approvalSettle,
  CONTROL_PLANE_PERMISSIONS.clarificationSettle,
  CONTROL_PLANE_PERMISSIONS.scheduleRead,
  CONTROL_PLANE_PERMISSIONS.scheduleManage,
  CONTROL_PLANE_PERMISSIONS.webhookAdmit,
  CONTROL_PLANE_PERMISSIONS.artifactUpload,
  CONTROL_PLANE_PERMISSIONS.artifactRead,
  CONTROL_PLANE_PERMISSIONS.memoryRead,
  CONTROL_PLANE_PERMISSIONS.memoryWrite,
  CONTROL_PLANE_PERMISSIONS.memoryForget,
  CONTROL_PLANE_PERMISSIONS.usageRead,
  CONTROL_PLANE_PERMISSIONS.feedbackWrite,
  CONTROL_PLANE_PERMISSIONS.workflowRead,
  CONTROL_PLANE_PERMISSIONS.contextGround,
  CONTROL_PLANE_PERMISSIONS.followUpSuggestionsRead,
  CONTROL_PLANE_PERMISSIONS.voiceControl,
  CONTROL_PLANE_PERMISSIONS.notificationDispatch,
  CONTROL_PLANE_PERMISSIONS.notificationRead,
]);
