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
import { createHmac, randomUUID } from 'node:crypto';
import {
  createAuditLogEntry,
  type AuditLogSink,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { BrokerClock } from '@ai-crew-suite/token-broker-runtime';

/** Versioned broker-owned key used only for non-PII audit attribution. */
export interface BrokerAuditHmacConfig {
  readonly key: Uint8Array;
  readonly keyVersion: string;
}

/** Non-reversible, versioned evidence for one verified principal. */
export interface BrokerPrincipalAuditEvidence {
  readonly principalHash: string;
  readonly auditHmacKeyVersion: string;
}

/** Versioned non-reversible evidence for initiating and approving operators. */
export interface BrokerOperatorAuditEvidence {
  readonly operatorHash: string;
  readonly approverOperatorHash: string;
  readonly auditHmacKeyVersion: string;
}

export interface BrokerPrincipalAuditOptions {
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly tenantRef: TenantRef;
  readonly canonicalPrincipalRef: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

function validateHmacConfig(config: BrokerAuditHmacConfig): void {
  if (
    config.key.byteLength !== 32 ||
    config.keyVersion.length === 0 ||
    config.keyVersion.length > 128 ||
    config.keyVersion !== config.keyVersion.trim() ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(config.keyVersion)
  ) {
    throw new TypeError('Broker audit HMAC configuration is invalid');
  }
}

function hmacSha256(config: BrokerAuditHmacConfig, value: string): string {
  return createHmac('sha256', config.key)
    .update(value, 'utf8')
    .digest('hex');
}

function canonicalOperatorId(value: string): string {
  if (
    [...value].length < 1 ||
    [...value].length > 512 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError('Canonical operator identity is invalid');
  }
  return value;
}

/** Produces lowercase hexadecimal HMAC-SHA-256 principal attribution. */
export function brokerPrincipalAuditEvidence(
  config: BrokerAuditHmacConfig,
  canonicalPrincipalRef: string,
): BrokerPrincipalAuditEvidence {
  validateHmacConfig(config);
  if (
    canonicalPrincipalRef.length === 0 ||
    canonicalPrincipalRef.length > 512
  ) {
    throw new TypeError('Canonical principal reference is invalid');
  }
  return Object.freeze({
    principalHash: hmacSha256(config, canonicalPrincipalRef),
    auditHmacKeyVersion: config.keyVersion,
  });
}

/** Produces versioned attribution for distinct initiating and approving operators. */
export function brokerOperatorAuditEvidence(
  config: BrokerAuditHmacConfig,
  operatorId: string,
  approverOperatorId: string,
): BrokerOperatorAuditEvidence {
  validateHmacConfig(config);
  const operator = canonicalOperatorId(operatorId);
  const approver = canonicalOperatorId(approverOperatorId);
  return Object.freeze({
    operatorHash: hmacSha256(config, `operator:${operator}`),
    approverOperatorHash: hmacSha256(config, `approver:${approver}`),
    auditHmacKeyVersion: config.keyVersion,
  });
}

/** Returns the stable P7 audit identity for a typed principal. */
export function canonicalBrokerPrincipalRef(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? `user:${principal.entityRef}`
    : `service:${principal.servicePrincipalId}`;
}

/** Appends mandatory attribution without placing the raw principal in audit data. */
export async function appendBrokerPrincipalAudit(
  options: BrokerPrincipalAuditOptions,
): Promise<void> {
  const evidence = brokerPrincipalAuditEvidence(
    options.auditHmac,
    options.canonicalPrincipalRef,
  );
  const actor: PrincipalRef = {
    kind: 'service',
    servicePrincipalId: `hmac-sha256:${evidence.principalHash}`,
  };
  await options.auditLogSink.append(createAuditLogEntry({
    tenantRef: options.tenantRef,
    eventId: randomUUID(),
    eventType: options.eventType,
    occurredAt: options.clock.now().toISOString(),
    actor,
    payload: {
      ...options.payload,
      principalHash: evidence.principalHash,
      auditHmacKeyVersion: evidence.auditHmacKeyVersion,
    },
  }));
}
