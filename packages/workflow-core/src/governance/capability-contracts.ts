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
import { canonicalJsonStringify, sha256Hex } from '../ir/canonical.js';
import type { JsonObject, JsonSchema } from '../ir/schema.js';
import type { PrincipalRef, StandingMode, TenantRef } from '../identity/contracts.js';

/** Immutable classification and schema metadata for one capability. */
export interface CapabilityDescriptor {
  readonly capabilityId: string;
  readonly effectClass: 'read' | 'write' | 'destructive';
  readonly supportedStandings: readonly StandingMode[];
  readonly allowedOrigins: readonly string[];
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  readonly approvalRequired?: boolean;
  readonly requiresBaselineToken?: boolean;
}

/** Intent-bound identity context for a single capability attempt. */
export interface CapabilityInvocationIntent {
  readonly runId: string;
  readonly operationKey: string;
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly standing: StandingMode;
  readonly baselineToken?: string;
  readonly approvalDigest?: string;
}

/** A staged preview before a mutating capability is committed. */
export interface StagedCapabilityPreview {
  readonly stageId: string;
  readonly capabilityId: string;
  readonly intent: CapabilityInvocationIntent;
  readonly payloadDigest: string;
  readonly preview?: unknown;
  readonly expiresAt: string;
}

/** Durable receipt from a governed capability invocation. */
export interface CapabilityReceipt {
  readonly receiptId: string;
  readonly capabilityId: string;
  readonly intent: CapabilityInvocationIntent;
  readonly payloadDigest: string;
  readonly outcome: 'committed' | 'already_committed' | 'uncertain';
  readonly committedAt: string;
}

/** Uniform two-phase capability dispatch port. */
export interface CapabilityGateway {
  stage(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<StagedCapabilityPreview>;
  invoke(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<CapabilityReceipt>;
  commit(stage: StagedCapabilityPreview): Promise<CapabilityReceipt>;
}

/** One launch-eligible approval requirement. */
export interface ApprovalRequirement {
  readonly approverGroupRef: string;
  readonly minApprovals: 1;
  readonly separationOfDuties: boolean;
}

/** Human approval request bound to canonical action and execution state. */
export interface ApprovalRequest {
  readonly approvalId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly requesterPrincipalId: string;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly payloadDigest: string;
  readonly connectorRevisionDigest: string;
  readonly dryRunArtifactRef?: string;
  readonly dryRunUnavailable: boolean;
  readonly approvals: readonly ApprovalRequirement[];
  readonly expiresAt: string;
  readonly status: 'pending' | 'approved' | 'rejected' | 'expired' | 'superseded';
  readonly version: number;
}

/** Server-validated human decision with CAS binding. */
export interface ApprovalDecision {
  readonly approvalId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly payloadDigest: string;
  readonly connectorRevisionDigest: string;
  readonly outcome: 'approve' | 'reject' | 'modify';
  readonly approverPrincipalId: string;
  readonly decidedAt: string;
  readonly modifiedArgs?: unknown;
  readonly settledApprovedPayload?: unknown;
  readonly expectedVersion?: number;
}

/** Request for missing or ambiguous human-provided values. */
export interface ClarificationRequest {
  readonly clarificationId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly payloadDigest: string;
  readonly approverPrincipalId?: string;
  readonly connectorRevisionDigest: string;
  readonly prompt: string;
  readonly responseSchema: JsonSchema;
  readonly expiresAt: string;
}

/** Validated clarification response bound to the request digest. */
export interface ClarificationResponse {
  readonly clarificationId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly payloadDigest: string;
  readonly approverPrincipalId: string;
  readonly connectorRevisionDigest: string;
  readonly value: JsonObject;
  readonly respondedAt: string;
}

/** Computes a canonical approval payload digest. */
export function computeApprovalDigest(input: {
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: number;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly targetResourceId: string;
  readonly canonicalArgs: unknown;
  readonly connectorRevisionDigest: string;
}): string {
  const canonical = canonicalJsonStringify(input);
  return `sha256:${sha256Hex(canonical)}`;
}

/** Checks whether an approval decision matches a request's CAS binding. */
export function verifyApprovalDecisionBinding(
  request: ApprovalRequest,
  decision: ApprovalDecision,
): boolean {
  return (
    request.approvalId === decision.approvalId &&
    request.tenantId === decision.tenantId &&
    request.runId === decision.runId &&
    request.checkpointId === decision.checkpointId &&
    request.attempt === decision.attempt &&
    request.payloadDigest === decision.payloadDigest &&
    request.connectorRevisionDigest === decision.connectorRevisionDigest &&
    (decision.expectedVersion === undefined ||
      decision.expectedVersion === request.version)
  );
}

/** Rejects approval decisions whose CAS binding or digest does not match. */
export function assertApprovalDecisionBinding(
  request: ApprovalRequest,
  decision: ApprovalDecision,
): void {
  if (!verifyApprovalDecisionBinding(request, decision)) {
    throw new TypeError('APPROVAL_CAS_DIGEST_MISMATCH');
  }
}

