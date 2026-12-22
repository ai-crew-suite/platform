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

/** Atomic service-identity custody commit with optimistic generation fencing. */
export interface ServiceCredentialCustodyCommit {
  readonly tenantRef: TenantRef;
  readonly principal: Extract<PrincipalRef, { readonly kind: 'service' }>;
  readonly providerInstanceId: string;
  readonly grantedPermissions: readonly string[];
  readonly encryptedCredential: EncryptedCredentialRecord;
  readonly expectedGeneration?: number;
}

/** Bounded, non-secret connection candidate used by lifecycle automation. */
export interface LifecycleConnectionCandidate {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly generation: number;
  readonly lastUsedAtUtc: string;
}

/** Encrypted and attributed row needed to retry an unresolved revocation. */
export interface PendingRevocationRetryRecord {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly principalHash: string;
  readonly auditHmacKeyVersion: string;
  readonly pendingReason:
    | 'upstream_failed'
    | 'upstream_timeout'
    | 'unsupported';
  readonly retryCredential: EncryptedCredentialRecord;
  readonly attemptCount: number;
  readonly createdAtUtc: string;
  readonly nextAttemptAtUtc: string;
}

/** Exact immutable envelope and generation evidence for a CAS rewrap. */
export interface RewrapCandidate {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly encryptedCredential: EncryptedCredentialRecord;
  readonly kekId: string;
  readonly kekVersion: string;
  readonly connectionGeneration: number;
}

/** Persisted evidence for a retention-safe deleted-KEK decision. */
export interface KekReferenceEvidence {
  readonly liveReferenceCount: number;
  readonly lastReferenceOrRewrapAtUtc: string | null;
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
      readonly retryCredential?: EncryptedCredentialRecord;
      readonly retryGeneration?: number;
    };

/** Inputs for owner-verified, atomic local custody revocation finalization. */
export interface ConnectionRevocationFinalizationInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly state: ConnectionRevocationFinalState;
  readonly expectedGeneration?: number;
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
  commitServiceCredential(
    input: ServiceCredentialCustodyCommit,
  ): Promise<
    | {
        readonly status: 'committed';
        readonly connectionId: string;
        readonly generation: number;
      }
    | { readonly status: 'conflict' }
  >;
  listPrincipalConnections(
    tenantRef: TenantRef,
    principal: PrincipalRef,
    limit: number,
  ): Promise<readonly LifecycleConnectionCandidate[]>;
  listDeprecatedCredentialCandidates?(
    input: {
      readonly tenantRef: TenantRef;
      readonly activeKekId: string;
      readonly activeKekVersion: string;
      readonly limit: number;
    },
  ): Promise<readonly RewrapCandidate[]>;
  compareAndSwapRewrappedSecret?(
    input: {
      readonly candidate: RewrapCandidate;
      readonly encryptedCredential: EncryptedCredentialRecord;
    },
  ): Promise<'ok' | 'conflict' | 'not_found'>;
  getKekReferenceEvidence?(
    tenantRef: TenantRef,
    kekId: string,
    kekVersion: string,
  ): Promise<KekReferenceEvidence>;
  listIdleConnectionCandidates?(
    input: {
      readonly tenantRef?: TenantRef;
      readonly lastUsedBeforeUtc: string;
      readonly limit: number;
    },
  ): Promise<readonly LifecycleConnectionCandidate[]>;
  purgeIdleConnectionAfterRevocation?(
    input: ConnectionRevocationFinalizationInput,
  ): Promise<'ok' | 'not_found' | 'generation_conflict'>;
  listPendingRevocations?(
    input: {
      readonly nowUtc: string;
      readonly limit: number;
    },
  ): Promise<readonly PendingRevocationRetryRecord[]>;
  claimPendingRevocation?(
    input: {
      readonly tenantRef: TenantRef;
      readonly connectionId: string;
      readonly workerLeaseId: string;
      readonly leaseMs: number;
      readonly nowUtc: string;
    },
  ): Promise<'claimed' | 'held' | 'missing'>;
  reschedulePendingRevocation?(
    input: {
      readonly tenantRef: TenantRef;
      readonly connectionId: string;
      readonly workerLeaseId: string;
      readonly attemptCount: number;
      readonly nextAttemptAtUtc: string;
      readonly pendingReason: string;
    },
  ): Promise<'updated' | 'missing'>;
  failPendingRevocation?(
    input: {
      readonly tenantRef: TenantRef;
      readonly connectionId: string;
      readonly workerLeaseId: string;
      readonly terminalFailureCode: 'attempts_exhausted' | 'age_exhausted';
    },
  ): Promise<'failed' | 'missing'>;
  deletePendingRevocationAfterConfirmation?(
    input: {
      readonly tenantRef: TenantRef;
      readonly connectionId: string;
      readonly workerLeaseId: string;
    },
  ): Promise<'deleted' | 'missing'>;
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
