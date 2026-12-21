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
import {
  createTenantRef,
  createAuditLogEntry,
  type AuditLogSink,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { BrokerClock } from './contracts/clock.js';

const inspectCustom = Symbol.for('nodejs.util.inspect.custom');

/** Granular reason emitted only to the durable redacted audit sink. */
export type BrokerInternalDiagnostic =
  | 'connection_missing'
  | 'tenant_mismatch'
  | 'principal_mismatch'
  | 'provider_instance_mismatch'
  | 'standing_mismatch'
  | 'secret_record_missing'
  | 'dek_unwrap_failed'
  | 'kek_unwrap_failed'
  | 'generation_conflict'
  | 'refresh_provider_failed'
  | 'refresh_audit_failed'
  | 'status_transition_failed'
  | 'upstream_concurrency_limited'
  | 'envelope_identity_invalid'
  | 'envelope_kek_invalid'
  | 'envelope_algorithm_invalid'
  | 'envelope_binary_invalid'
  | 'aad_invalid'
  | 'kms_endpoint_invalid'
  | 'kms_sovereignty_mismatch'
  | 'kms_health_invalid'
  | 'kms_deletion_window_invalid'
  | 'kms_queue_saturated'
  | 'kms_operation_aborted';

/** Public non-enumerating connection denial. */
export interface ConnectionUnavailableResult {
  readonly status: 'denied';
  readonly reason: 'connection_unavailable';
}

/** A secret-free error whose standard serialization is safe for composition roots. */
export class SanitizedBrokerError extends Error {
  public readonly code: string;
  public readonly diagnostic?: BrokerInternalDiagnostic;

  public constructor(
    code = 'TOKEN_BROKER_FAILURE',
    diagnostic?: BrokerInternalDiagnostic,
  ) {
    super(code);
    this.name = 'SanitizedBrokerError';
    this.code = code;
    this.diagnostic = diagnostic;
  }

  /** Serializes only a closed failure code. */
  public toJSON(): { readonly code: string } {
    return { code: this.code };
  }

  /** Prevents the error from exposing an original cause or provider body. */
  public [inspectCustom](): string {
    return this.code;
  }
}

/** Produces the only public result for unavailable broker connection state. */
export function connectionUnavailable(): ConnectionUnavailableResult {
  return Object.freeze({
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

/** Appends one closed, redacted diagnostic without retaining the source error. */
export async function appendBrokerDiagnostic(options: {
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
  readonly tenantRef: TenantRef;
  readonly diagnostic: BrokerInternalDiagnostic;
  readonly connectionId?: string;
  readonly providerInstanceId?: string;
  readonly generation?: number;
}): Promise<void> {
  try {
    await options.auditLogSink.append(createAuditLogEntry({
      tenantRef: options.tenantRef,
      eventId: randomUUID(),
      eventType: 'TOKEN_BROKER_DIAGNOSTIC',
      occurredAt: options.clock.now().toISOString(),
      actor: {
        kind: 'service',
        servicePrincipalId: 'ai-crew-suite:token-broker',
      },
      payload: {
        diagnostic: options.diagnostic,
        ...(options.connectionId === undefined
          ? {}
          : { connectionId: options.connectionId }),
        ...(options.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: options.providerInstanceId }),
        ...(options.generation === undefined
          ? {}
          : { generation: options.generation }),
      },
    }));
  } catch {
    throw new SanitizedBrokerError('TOKEN_BROKER_AUDIT_UNAVAILABLE');
  }
}

/** Appends one pre-crypto KMS diagnostic through a provider-owned audit sink. */
export async function appendKeyProtectionDiagnostic(options: {
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
  readonly tenantId: string;
  readonly diagnostic: BrokerInternalDiagnostic;
  readonly connectionId?: string;
  readonly providerInstanceId?: string;
  readonly generation?: number;
}): Promise<void> {
  await appendBrokerDiagnostic({
    ...options,
    tenantRef: createTenantRef(options.tenantId),
  });
}
