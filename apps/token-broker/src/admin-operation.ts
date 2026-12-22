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
import { createHash } from 'node:crypto';
import { createTenantRef, type TenantRef } from '@ai-crew-suite/workflow-core';
import { invalidRouteRequest } from './route-errors.js';

/** Closed set of P8 administrative mutations. */
export type AdminMutationKind =
  | 'credentials.revoke'
  | 'credentials.rewrap'
  | 'credentials.service'
  | 'principals.offboard'
  | 'credentials.sweep-idle';

/** Shared closed authorization evidence admitted to every admin operation. */
export interface BreakGlassOperationRequest {
  readonly tenantRef: TenantRef;
  readonly reason: string;
  readonly ticketRef: string;
  readonly approverOperatorId: string;
  readonly approvalArtifact: string;
}

const operationKeys: Readonly<Record<AdminMutationKind, readonly string[]>> =
  Object.freeze({
    'credentials.revoke': [
      'approvalArtifact',
      'approverOperatorId',
      'connectionId',
      'reason',
      'tenantRef',
      'ticketRef',
    ],
    'credentials.rewrap': [
      'activeKekId',
      'activeKekVersion',
      'approvalArtifact',
      'approverOperatorId',
      'batchSize',
      'reason',
      'tenantRef',
      'ticketRef',
    ],
    'credentials.service': [
      'approvalArtifact',
      'approverOperatorId',
      'destinationOrigin',
      'expectedGeneration',
      'principalId',
      'providerInstanceId',
      'reason',
      'requiredScopes',
      'tenantRef',
      'ticketRef',
    ],
    'principals.offboard': [
      'approvalArtifact',
      'approverOperatorId',
      'reason',
      'tenantRef',
      'ticketRef',
    ],
    'credentials.sweep-idle': [
      'approvalArtifact',
      'approverOperatorId',
      'batchSize',
      'reason',
      'tenantRef',
      'ticketRef',
    ],
  });

const optionalKeys: Readonly<Record<AdminMutationKind, readonly string[]>> =
  Object.freeze({
    'credentials.revoke': [],
    'credentials.rewrap': ['batchSize'],
    'credentials.service': ['expectedGeneration'],
    'principals.offboard': [],
    'credentials.sweep-idle': ['batchSize', 'tenantRef'],
  });

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidOperation(operation: AdminMutationKind): never {
  if (operation === 'credentials.service') {
    throw invalidRouteRequest('INVALID_SERVICE_CREDENTIAL_REQUEST');
  }
  if (operation === 'principals.offboard') {
    throw invalidRouteRequest('INVALID_OFFBOARD_REQUEST');
  }
  if (operation === 'credentials.sweep-idle') {
    throw invalidRouteRequest('INVALID_IDLE_SWEEP_REQUEST');
  }
  throw invalidRouteRequest('INVALID_ADMIN_REQUEST');
}

function exactOperationKeys(
  value: Readonly<Record<string, unknown>>,
  operation: AdminMutationKind,
): boolean {
  const expected = operationKeys[operation];
  const optional = optionalKeys[operation];
  const actual = Object.keys(value).sort();
  const required = expected.filter(key => !optional.includes(key));
  return required.every(key => Object.hasOwn(value, key)) &&
    actual.every(key => expected.includes(key));
}

function canonicalText(
  value: unknown,
  maximumCodePoints: number,
): string | undefined {
  if (
    typeof value !== 'string' ||
    [...value].length < 1 ||
    [...value].length > maximumCodePoints ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

/** Parses and closes one operation-specific break-glass request envelope. */
export function parseBreakGlassOperationRequest(
  value: unknown,
  ticketPattern: RegExp,
  operation: AdminMutationKind,
): BreakGlassOperationRequest {
  if (!record(value) || !exactOperationKeys(value, operation)) {
    return invalidOperation(operation);
  }
  const reason = canonicalText(value['reason'], 512);
  if (reason === undefined) {
    throw invalidRouteRequest('INVALID_ADMIN_REASON');
  }
  const ticketRef = canonicalText(value['ticketRef'], 128);
  const ticket = new RegExp(ticketPattern.source, ticketPattern.flags
    .replaceAll('g', '')
    .replaceAll('y', ''));
  if (ticketRef === undefined || !ticket.test(ticketRef)) {
    throw invalidRouteRequest('INVALID_ADMIN_TICKET');
  }
  const approverOperatorId = canonicalText(value['approverOperatorId'], 512);
  const approvalArtifact = canonicalText(value['approvalArtifact'], 16_384);
  const tenantValue = value['tenantRef'];
  if (
    approverOperatorId === undefined ||
    approvalArtifact === undefined ||
    (tenantValue !== undefined && typeof tenantValue !== 'string')
  ) {
    return invalidOperation(operation);
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(tenantValue === undefined
      ? 'token-broker:admin-global'
      : tenantValue);
  } catch {
    return invalidOperation(operation);
  }
  return Object.freeze({
    tenantRef,
    reason,
    ticketRef,
    approverOperatorId,
    approvalArtifact,
  });
}

type CanonicalJson =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJson[]
  | Readonly<{ readonly [key: string]: CanonicalJson }>;

function canonicalJson(value: unknown): CanonicalJson {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (!record(value)) {
    throw new TypeError('Admin action digest source is not canonical JSON');
  }
  const entries = Object.keys(value).sort().map(key => [
    key,
    canonicalJson(value[key]),
  ]);
  return Object.freeze(Object.fromEntries(entries));
}

/** Hashes stable operation input while excluding the signed artifact itself. */
export function canonicalAdminActionDigest(
  value: Readonly<Record<string, unknown>>,
): string {
  const entries = Object.entries(value).filter(
    ([key]) => key !== 'approvalArtifact',
  );
  const canonical = canonicalJson(Object.fromEntries(entries));
  return createHash('sha256')
    .update(JSON.stringify(canonical), 'utf8')
    .digest('hex');
}
