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
import type {
  PrincipalRef,
  StandingMode,
  TenantRef,
} from '../identity/contracts.js';

/** Intent-bound credential request for one capability operation. */
export interface CredentialIntent {
  readonly runId: string;
  readonly operationKey: string;
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly capabilityId: string;
  readonly standing: StandingMode;
  readonly connectionId?: string;
  readonly providerAccountId?: string;
  readonly destination: {
    readonly providerInstanceId: string;
    readonly origin: string;
  };
  readonly requiredPermissions: readonly string[];
  readonly allowedOrigins?: readonly string[];
}

/** Classification of credential or connection access loss. */
export type AccessLossReason =
  | 'expired_no_refresh'
  | 'refresh_rejected'
  | 'upstream_revoked'
  | 'scopes_downgraded'
  | 'insufficient_permission'
  | 'user_disconnected'
  | 'admin_revoked'
  | 'security_revoked';

/** Transient credential result with no generic token lookup API. */
export type CredentialLease =
  | {
      readonly status: 'granted';
      readonly credential: SecretEnvelope;
      readonly expiresAt: Date;
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
      readonly connectionId: string;
    }
  | {
      readonly status: 'denied';
      readonly reason:
        | 'tenant_mismatch'
        | 'binding_mismatch'
        | 'standing_not_permitted'
        | 'destination_not_bound';
    };

/** Isolated credential exchange service port. */
export interface TokenBroker {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/** In-memory redacted secret envelope with origin and expiry binding. */
export interface SecretEnvelope {
  readonly referenceId: string;
  readonly boundOrigin: string;
  readonly expiresAt: Date;
  toJSON(): unknown;
  toString(): string;
}

const SECRET_ENVELOPE_BRAND = Symbol.for('@ai-crew-suite/SecretEnvelope');

/** Creates a transient SecretEnvelope that never exposes its source secret. */
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  _secret?: string,
): SecretEnvelope {
  const redaction = '[REDACTED SecretEnvelope]';
  const envelope = {
    referenceId,
    boundOrigin,
    expiresAt,
    [SECRET_ENVELOPE_BRAND]: true as const,
    toJSON: () => ({ referenceId, boundOrigin, expiresAt: expiresAt.toISOString(), redacted: true }),
    toString: () => redaction,
    [Symbol.for('nodejs.util.inspect.custom')]: () => redaction,
  };
  return envelope;
}

/** Current durable connection state. */
export type ConnectionStatus =
  | 'connected'
  | 'insufficient_permission'
  | 'expired'
  | 'revoked'
  | 'reconnect_required';

/** Safe connection projection used to bind a run without exposing account pins. */
export interface ConnectionBindingMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status: ConnectionStatus;
}

/** Deployment-configured credential custody mode. */
export type CustodyMode =
  | 'ephemeral-interactive'
  | 'kms-envelope-custody'
  | 'external-broker';

/** Non-secret connection metadata held by the broker-private store. */
export interface ConnectionMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly status: ConnectionStatus;
  readonly generation: number;
  readonly grantedPermissions: readonly string[];
}

/** Encrypted credential record held by the broker-private store. */
export interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly ciphertext: string;
  readonly generation: number;
  readonly wrappedKeyRef: string;
}

/** Broker-private custody and credential lifecycle port. */
export interface CredentialStore {
  getMetadata(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined>;
  listBindingMetadata?(
    tenantRef: TenantRef,
    principal: PrincipalRef,
  ): Promise<readonly ConnectionBindingMetadata[]>;
  readSecret(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined>;
  compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  advanceCredentialGenerationFence?(
    tenantRef: TenantRef,
    connectorId: string,
    fenceGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  setStatus(
    tenantRef: TenantRef,
    connectionId: string,
    status: ConnectionStatus,
  ): Promise<void>;
  purge(tenantRef: TenantRef, connectionId: string): Promise<void>;
  acquireRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
    generation: number,
    leaseMs: number,
  ): Promise<'acquired' | 'held'>;
  releaseRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
  ): Promise<void>;
  rewrapSecret?(
    tenantRef: TenantRef,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'>;
}

/** Provider-neutral credential exchange extension seam. */
export interface CredentialExchangeAdapter {
  readonly providerId: string;
  exchange(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/** Key purpose separates credential, workflow, and checkpoint cryptography. */
export interface KeyContext {
  readonly tenantRef: TenantRef;
  readonly purpose:
    | 'provider-credential'
    | 'workflow-payload'
    | 'checkpoint';
}

/** Wrapped key representation owned by the protection implementation. */
export interface WrappedKey {
  readonly keyId: string;
  readonly ciphertext: string;
}

/** Pluggable envelope-key protection provider. */
export interface KeyProtectionProvider {
  readonly providerId: string;
  generateDataKey(
    ctx: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}

/** Normalizes standing for validation. */
function standingKind(standing: StandingMode): 'user' | 'service' | 'service+actor' {
  return typeof standing === 'string' ? standing : standing.kind;
}

/** Validates intent-bound credential acquisition invariants. */
export function validateCredentialIntent(
  intent: CredentialIntent,
  options: {
    readonly boundProviderInstanceId?: string;
    readonly boundOrigin?: string;
  } = {},
): readonly string[] {
  const diagnostics: string[] = [];
  if (intent.runId.trim().length === 0) {
    diagnostics.push('runId is required');
  }
  if (intent.operationKey.trim().length === 0) {
    diagnostics.push('operationKey is required');
  }
  if (standingKind(intent.standing) === 'user' && !intent.connectionId?.trim()) {
    diagnostics.push('connectionId is required for user standing');
  }
  if (
    options.boundProviderInstanceId &&
    intent.destination.providerInstanceId !== options.boundProviderInstanceId
  ) {
    diagnostics.push('destination providerInstanceId mismatch');
  }
  if (
    options.boundOrigin &&
    intent.destination.origin !== options.boundOrigin
  ) {
    diagnostics.push('destination origin mismatch');
  }
  if (
    intent.allowedOrigins &&
    !intent.allowedOrigins.includes(intent.destination.origin)
  ) {
    diagnostics.push('destination origin is not allowed');
  }
  return diagnostics;
}

/** Rejects invalid or mismatched credential intents. */
export function assertValidCredentialIntent(
  intent: CredentialIntent,
  options: Parameters<typeof validateCredentialIntent>[1] = {},
): void {
  const diagnostics = validateCredentialIntent(intent, options);
  if (diagnostics.length > 0) {
    throw new TypeError(`Invalid CredentialIntent: ${diagnostics.join('; ')}`);
  }
}
