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
import { randomUUID } from 'node:crypto';
import type { BrokerClock } from '@ai-crew-suite/token-broker-runtime';
import {
  createAuditLogEntry,
  type AuditLogSink,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { TokenBrokerVerifiedOperator } from './admin-auth.js';
import {
  brokerOperatorAuditEvidence,
  brokerPrincipalAuditEvidence,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import { auditIntakeUnavailableRouteError } from './route-errors.js';

/** Secondary closed telemetry used only when durable audit intake degrades. */
export interface BreakGlassAuditDegradationSink {
  record(input: {
    readonly eventType:
      | 'audit.intake_failed'
      | 'audit.system_degraded'
      | 'audit.system_recovered';
    readonly occurredAtUtc: string;
    readonly operation: string;
  }): Promise<void>;
}

/** Secret-free aggregate details admitted to P8 audit payloads. */
export interface BreakGlassAuditDetails {
  readonly connectionId?: string;
  readonly providerInstanceId?: string;
  readonly generation?: number;
  readonly principalHash?: string;
  readonly auditHmacKeyVersion?: string;
  readonly rewrappedCount?: number;
  readonly remainingDeprecatedReferences?: number;
  readonly sweptConnectionsCount?: number;
  readonly prunedConsentsCount?: number;
  readonly unresolvedRevocationsCount?: number;
  readonly remainingConnectionsCount?: number;
  readonly hasMore?: boolean;
}

/** Closed operation attribution required for pre-mutation and terminal evidence. */
export interface BreakGlassAuditInput {
  readonly tenantRef: TenantRef;
  readonly operation: string;
  readonly operator: TokenBrokerVerifiedOperator;
  readonly approverOperatorId: string;
  readonly actionDigest?: string;
  readonly canonicalPrincipalRef?: string;
  readonly details?: BreakGlassAuditDetails;
}

/** Dependencies shared by each fail-closed P8 audit append. */
export interface BreakGlassAuditDependencies {
  readonly auditLogSink: AuditLogSink;
  readonly degradationSink?: BreakGlassAuditDegradationSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
}

const detailKeys = new Set([
  'connectionId',
  'providerInstanceId',
  'generation',
  'principalHash',
  'auditHmacKeyVersion',
  'rewrappedCount',
  'remainingDeprecatedReferences',
  'sweptConnectionsCount',
  'prunedConsentsCount',
  'unresolvedRevocationsCount',
  'remainingConnectionsCount',
  'hasMore',
]);

function validateDetails(details: BreakGlassAuditDetails): void {
  if (typeof details !== 'object' || details === null) {
    throw new TypeError('P8 audit details are invalid');
  }
  if (!Object.keys(details).every(key => detailKeys.has(key))) {
    throw new TypeError('P8 audit details contain an unknown field');
  }
}

function validReceipt(value: unknown): boolean {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'durableRecordedAt' in value &&
    typeof value.durableRecordedAt === 'string' &&
    !Number.isNaN(Date.parse(value.durableRecordedAt));
}

async function recordDegradation(
  sink: BreakGlassAuditDegradationSink | undefined,
  operation: string,
  now: string,
): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink.record({
      eventType: 'audit.intake_failed',
      occurredAtUtc: now,
      operation,
    });
    await sink.record({
      eventType: 'audit.system_degraded',
      occurredAtUtc: now,
      operation,
    });
  } catch {
    // Secondary degradation telemetry must never replace the fail-closed result.
  }
}

/** Appends and verifies one durable redacted P8 phase record. */
export async function appendBreakGlassAudit(
  dependencies: BreakGlassAuditDependencies,
  input: BreakGlassAuditInput,
  phase:
    | { readonly name: 'pre_mutation' }
    | {
        readonly name: 'terminal';
        readonly outcome: 'completed' | 'incomplete' | 'failed';
      },
): Promise<void> {
  const occurredAt = dependencies.clock.now().toISOString();
  const operatorEvidence = brokerOperatorAuditEvidence(
    dependencies.auditHmac,
    input.operator.operatorId,
    input.approverOperatorId,
  );
  const principalEvidence = input.canonicalPrincipalRef === undefined
    ? undefined
    : brokerPrincipalAuditEvidence(
        dependencies.auditHmac,
        input.canonicalPrincipalRef,
      );
  const details = input.details ?? {};
  validateDetails(details);
  if (
    input.actionDigest !== undefined &&
    !/^[0-9a-f]{64}$/u.test(input.actionDigest)
  ) {
    throw new TypeError('P8 audit action digest is invalid');
  }
  const closedPayload = Object.freeze({
    operation: input.operation,
    phase: phase.name,
    ...(phase.name === 'terminal' ? { outcome: phase.outcome } : {}),
    ...details,
    operatorHash: operatorEvidence.operatorHash,
    approverOperatorHash: operatorEvidence.approverOperatorHash,
    auditHmacKeyVersion: operatorEvidence.auditHmacKeyVersion,
    ...(input.actionDigest === undefined
      ? {}
      : { actionDigest: input.actionDigest }),
    ...(principalEvidence === undefined
      ? {}
      : { principalHash: principalEvidence.principalHash }),
  });
  try {
    const receipt = await dependencies.auditLogSink.append(createAuditLogEntry({
      tenantRef: input.tenantRef,
      eventId: randomUUID(),
      eventType: `token_broker.admin.${phase.name}`,
      occurredAt,
      actor: {
        kind: 'service',
        servicePrincipalId:
          `hmac-sha256:${operatorEvidence.operatorHash}`,
      },
      payload: closedPayload,
    }));
    if (!validReceipt(receipt)) {
      throw new TypeError('Durable audit receipt is unavailable');
    }
  } catch {
    await recordDegradation(
      dependencies.degradationSink,
      input.operation,
      occurredAt,
    );
    throw auditIntakeUnavailableRouteError();
  }
}
