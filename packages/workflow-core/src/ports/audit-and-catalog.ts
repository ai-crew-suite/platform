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
import { assertCredentialFreePayload } from '../identity/contracts.js';
import type { PrincipalRef } from '../identity/contracts.js';

const AUDIT_LOG_ENTRY_BRAND: unique symbol = Symbol('SecretFreeAuditLogEntry');

/** Secret-free data accepted as append-only audit evidence. */
export interface AuditLogEntry {
  readonly tenantRef: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly actor: PrincipalRef;
  readonly runId?: string;
  readonly sessionKey?: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Audit entry validated by the secret-free constructor before sink intake. */
export interface SecretFreeAuditLogEntry extends AuditLogEntry {
  readonly [AUDIT_LOG_ENTRY_BRAND]: true;
}

/** Constructs an audit entry only after rejecting credential-shaped content. */
export function createAuditLogEntry(
  entry: AuditLogEntry,
): SecretFreeAuditLogEntry {
  assertCredentialFreePayload(entry, 'audit log');
  if (
    entry.actor === null ||
    typeof entry.actor !== 'object' ||
    (entry.actor.kind !== 'user' && entry.actor.kind !== 'service')
  ) {
    throw new TypeError('Audit attribution requires a verified user or service principal');
  }
  const actorId = entry.actor.kind === 'user'
    ? entry.actor.entityRef
    : entry.actor.servicePrincipalId;
  if (actorId.trim().length === 0) {
    throw new TypeError('Audit attribution requires a verified user or service principal');
  }
  return Object.freeze({
    ...entry,
    payload: Object.freeze({ ...entry.payload }),
    [AUDIT_LOG_ENTRY_BRAND]: true as const,
  });
}

/** Durable database recording and optional WORM archival are distinct receipts. */
export type AuditAppendReceipt = {
  readonly durableRecordedAt: string;
} & (
  | { readonly wormProtectedAt?: never; readonly wormReceiptId?: never }
  | { readonly wormProtectedAt: string; readonly wormReceiptId: string }
);

/** Append-only audit intake; WORM confirmation is never implied by append. */
export interface AuditLogSink {
  /** Appends a secret-free record and reports durable/WORM receipts separately. */
  append(entry: SecretFreeAuditLogEntry): Promise<AuditAppendReceipt>;
}

/** Immutable revision identity scoped to a tenant and handler bundle digest. */
export interface RevisionKey {
  readonly tenantRef: string;
  readonly definitionId: string;
  readonly revision: string;
  readonly handlersDigest: string;
}

/** Catalog entry data independent of framework or storage-driver types. */
export interface RevisionRecord extends RevisionKey {
  readonly manifestDigest: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly registeredAt: string;
}

/** Tenant-scoped immutable definition revision catalog. */
export interface RevisionCatalogStore {
  /** Inserts or refreshes the same revision identity idempotently. */
  upsertRevision(revision: RevisionRecord): Promise<void>;

  /** Reads one revision by the complete digest-bound identity. */
  getRevision(key: RevisionKey): Promise<RevisionRecord | undefined>;

  /** Lists revisions for one definition within one tenant. */
  listRevisions(
    tenantRef: string,
    definitionId: string,
  ): Promise<readonly RevisionRecord[]>;
}
