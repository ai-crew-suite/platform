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
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { KeyProtectionProvider } from './key-protection.js';

/** Persisted broker connection availability state. */
export type ConnectionStatus =
  | 'connected'
  | 'insufficient_permission'
  | 'expired'
  | 'revoked'
  | 'reconnect_required';

/** Non-secret connection identity used for run-to-connection binding checks. */
export interface ConnectionBindingMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status: ConnectionStatus;
}

/** Non-secret persisted connection metadata used by the broker engine. */
export interface ConnectionMetadata extends ConnectionBindingMetadata {
  readonly providerAccountId: string;
  readonly generation: number;
  readonly grantedPermissions: readonly string[];
}

/** Owner-scoped, non-secret metadata used to build connection summaries. */
export interface OwnedConnectionSummaryMetadata {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly principalKind: 'user' | 'service';
  readonly status: ConnectionStatus;
  readonly providerAccountId: string | undefined;
  readonly grantedPermissions: readonly string[];
  readonly lastUsedAtUtc: string;
}

/** Opaque, generation-fenced encrypted credential persistence record. */
export interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly envelope: string;
  readonly generation: number;
}

/** Validated broker-owned connection identity and reconnect metadata. */
export interface UpsertConnectionInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly providerAccountId?: string;
  readonly status: ConnectionStatus;
  readonly grantedPermissions: readonly string[];
  readonly expectedGeneration?: number;
}

/** Stable connection identity returned by an insert or reconnect. */
export interface UpsertConnectionResult {
  readonly connectionId: string;
  readonly generation: number;
}

/** Connector generation fence persisted independently from credential records. */
export interface ConnectorGenerationFenceRecord {
  readonly tenantRef: TenantRef;
  readonly connectorId: string;
  readonly fenceGeneration: number;
}

/** Cross-replica credential refresh ownership lease. */
export interface CredentialRefreshLeaseRecord {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly holderId: string;
  readonly generation: number;
  readonly expiresAt: Date;
}

/** Atomic connection and credential custody commit for an OAuth callback. */
export interface OAuthCallbackCustodyCommit {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly grantedPermissions: readonly string[];
  readonly status: 'connected';
  readonly expectedGeneration: number;
  readonly encryptedCredential: EncryptedCredentialRecord;
}

/** Verified or pending final state after an upstream grant revocation attempt. */
export type ConnectionRevocationFinalState =
  | { readonly outcome: 'revoked' }
  | {
      readonly outcome: 'revocation_pending';
      readonly pendingReason:
        | 'upstream_failed'
        | 'upstream_timeout'
        | 'unsupported';
      readonly principalHash: string;
      readonly auditHmacKeyVersion: string;
    };

/** Inputs for owner-verified, atomic local custody revocation finalization. */
export interface ConnectionRevocationFinalizationInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly state: ConnectionRevocationFinalState;
}

/** Persistence port for broker credential custody and generation fencing. */
export interface CredentialStore {
  upsertConnection(
    input: UpsertConnectionInput,
  ): Promise<UpsertConnectionResult>;
  listOwnedConnectionSummaries?(
    tenantRef: TenantRef,
    principal: PrincipalRef,
  ): Promise<readonly OwnedConnectionSummaryMetadata[]>;
  getMetadata(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined>;
  getConnectionMetadataByIdentity(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly providerInstanceId: string;
    readonly providerAccountId: string;
  }): Promise<ConnectionMetadata | undefined>;
  commitOAuthCallbackCustody(
    input: OAuthCallbackCustodyCommit,
  ): Promise<
    | { readonly status: 'committed'; readonly generation: number }
    | { readonly status: 'conflict' }
  >;
  purgeOwnedConnectionAfterRevocation(
    input: ConnectionRevocationFinalizationInput,
  ): Promise<'ok' | 'not_found' | 'owner_mismatch'>;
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
