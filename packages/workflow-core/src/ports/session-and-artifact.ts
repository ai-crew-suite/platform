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

/** Canonical hierarchical session identity used for isolation and fencing. */
export interface SessionKey {
  readonly tenantRef: string;
  readonly entityRef: string;
  readonly channel: string;
  readonly threadId: string;
  readonly principalRef: string;
  readonly sessionId: string;
}

/** Encodes all tuple dimensions into the stable session namespace. */
export function encodeSessionKey(key: SessionKey): string {
  const fields: readonly string[] = [
    key.tenantRef,
    key.entityRef,
    key.channel,
    key.threadId,
    key.principalRef,
    key.sessionId,
  ];
  if (fields.some(value => value.trim().length === 0)) {
    throw new TypeError('Session key fields must be non-empty');
  }
  const encode = (value: string): string =>
    encodeURIComponent(value).replace(/:/g, '%3A');
  const tenantRef = encode(key.tenantRef);
  const entityRef = encode(key.entityRef);
  const channel = encode(key.channel);
  const threadId = encode(key.threadId);
  const principalRef = encode(key.principalRef);
  const sessionId = encode(key.sessionId);
  return `tenant:${tenantRef}:entity:${entityRef}:channel:${channel}:thread:${threadId}:principal:${principalRef}:session:${sessionId}`;
}

/** Durable session compaction summary and its compare-and-swap boundary. */
export interface SessionCompactionCheckpoint {
  readonly tenantRef: string;
  readonly sessionKey: string;
  readonly checkpointId: string;
  readonly schemaVersion: number;
  readonly coveredThroughEventSeq: number;
  readonly expectedCompactionRevision: number;
  readonly summary: unknown;
  readonly sourceEntryRefs: readonly string[];
  readonly createdAt: string;
}

/** Durable session entity with the hierarchical identity used for run fencing. */
export interface SessionRecord {
  readonly tenantRef: string;
  readonly key: SessionKey;
  readonly status: 'idle' | 'active' | 'archived';
  readonly activeRunId?: string;
  readonly compactionRevision: number;
}

/** Append-only provider-neutral entry in a directed session transcript tree. */
export interface SessionTranscriptEntry {
  readonly tenantRef: string;
  readonly sessionKey: string;
  readonly entryId: string;
  readonly parentEntryId?: string;
  readonly runId?: string;
  readonly branch: string;
  readonly node: string;
  readonly sequence: number;
  readonly schemaVersion: number;
  readonly entryType: string;
  readonly payload: unknown;
  readonly createdAt: string;
}

/** Principal-scoped full-text result over redacted session history. */
export interface SessionHistorySearchResult {
  readonly searchId: string;
  readonly runId?: string;
  readonly sessionKey: string;
  readonly text: string;
  readonly rank: number;
}

/** Atomic fencing outcome when a run attempts to claim a session. */
export type SessionRunClaimResult =
  | { readonly outcome: 'claimed' }
  | {
      readonly outcome: 'SESSION_BUSY';
      readonly code: 'SESSION_BUSY';
      readonly httpStatus: 409;
      readonly activeRunId: string;
    };

/** Durable session storage and compaction boundary. */
export interface SessionStore {
  /** Loads a session by its full hierarchical identity. */
  get(key: SessionKey): Promise<SessionRecord | undefined>;

  /** Creates or retrieves the session at the full tenant-scoped key. */
  getOrCreate(key: SessionKey): Promise<SessionRecord>;

  /** Atomically claims the single-active-run slot for this session. */
  claimRun(key: SessionKey, runId: string): Promise<SessionRunClaimResult>;

  /** Appends a validated compaction checkpoint using revision compare-and-swap. */
  appendCompactionCheckpoint(
    checkpoint: SessionCompactionCheckpoint,
  ): Promise<boolean>;

  /** Appends one immutable directed-tree transcript node. */
  appendTranscriptEntry(
    key: SessionKey,
    entry: SessionTranscriptEntry,
  ): Promise<SessionTranscriptEntry>;

  /** Lists one authorized transcript branch in strict sequence order. */
  listTranscript(
    key: SessionKey,
    branch: string,
  ): Promise<readonly SessionTranscriptEntry[]>;

  /** Searches only the caller principal's redacted history. */
  searchHistory(
    key: SessionKey,
    query: string,
    limit?: number,
  ): Promise<readonly SessionHistorySearchResult[]>;

  /** Releases a session's active-run fence only for the matching run. */
  releaseRun(key: SessionKey, runId: string): Promise<boolean>;
}

/** Content-addressed artifact metadata bound to its owning tenant and run. */
export interface ArtifactMetadata {
  readonly sha256: string;
  readonly byteLength: number;
  readonly tenantRef: string;
  readonly runId: string;
  readonly contentType: string;
}

/** Opaque portable reference to claim-checked artifact bytes. */
export interface ArtifactRef {
  readonly sha256: string;
  readonly byteLength: number;
  readonly tenantRef: string;
  readonly runId: string;
  readonly contentType: string;
}

/** Artifact content and immutable metadata accepted by the artifact sink. */
export interface ArtifactInput extends ArtifactMetadata {
  readonly bytes: Uint8Array;
}

/** Result of checking whether bytes are safe for inline workflow payload use. */
export type InlinePayloadCheck = 'within_limit' | 'warning';

/** Inline payload size at which callers should claim-check to an artifact. */
export const INLINE_PAYLOAD_WARNING_BYTES = 512 * 1024;
/** Hard maximum size for a payload passed inline to Temporal. */
export const INLINE_PAYLOAD_HARD_LIMIT_BYTES = 2 * 1024 * 1024;

/** Inline payload size violation with a stable machine-readable code. */
export class InlinePayloadSizeError extends RangeError {
  readonly code = 'INLINE_PAYLOAD_TOO_LARGE';

  /** Constructs a hard-limit error with the rejected byte length. */
  constructor(readonly byteLength: number) {
    super(`Inline payload exceeds ${INLINE_PAYLOAD_HARD_LIMIT_BYTES} bytes`);
    this.name = 'InlinePayloadSizeError';
  }
}

/**
 * Applies the warning and hard limit before an inline payload is scheduled.
 *
 * @throws {InlinePayloadSizeError} When the payload exceeds 2 MiB.
 */
export function checkInlinePayloadSize(byteLength: number): InlinePayloadCheck {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new RangeError('Inline payload byte length must be a non-negative integer');
  }
  if (byteLength > INLINE_PAYLOAD_HARD_LIMIT_BYTES) {
    throw new InlinePayloadSizeError(byteLength);
  }
  return byteLength >= INLINE_PAYLOAD_WARNING_BYTES ? 'warning' : 'within_limit';
}

/** Content-addressed metadata and bytes persistence boundary. */
export interface ArtifactSink {
  /** Stores bytes under their digest and returns the verified metadata record. */
  put(input: ArtifactInput): Promise<ArtifactMetadata>;

  /** Looks up metadata only after checking tenant/run scope. */
  getMetadata(
    tenantRef: string,
    runId: string,
    sha256: string,
  ): Promise<ArtifactMetadata | undefined>;

  /** Reads bytes only after verifying the same tenant/run/digest binding. */
  read(tenantRef: string, runId: string, sha256: string): Promise<Uint8Array>;
}
