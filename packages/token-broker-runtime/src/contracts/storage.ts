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

/** Persistence port for broker credential custody and generation fencing. */
export interface CredentialStore {
  upsertConnection(
    input: UpsertConnectionInput,
  ): Promise<UpsertConnectionResult>;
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
