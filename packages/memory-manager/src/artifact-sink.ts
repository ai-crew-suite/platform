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
import {
  PostgresArtifactSink,
  type ArtifactEncryptionKeyProvider,
  type PgPool,
} from '@ai-crew-suite/storage-postgres';
import {
  checkInlinePayloadSize,
  INLINE_PAYLOAD_WARNING_BYTES,
  type ArtifactRef,
} from '@ai-crew-suite/workflow-core';
import type { RedactionEngine } from '@ai-crew-suite/workflow-core';

export const ARTIFACT_WARNING_BYTES = INLINE_PAYLOAD_WARNING_BYTES;
export const ARTIFACT_HARD_LIMIT_BYTES = 2 * 1024 * 1024;

/** PostgreSQL-backed encrypted artifact adapter exposed at the memory boundary. */
export class ArtifactSink extends PostgresArtifactSink {
  constructor(
    pool: PgPool,
    encryption: ArtifactEncryptionKeyProvider,
    redaction: RedactionEngine,
  ) {
    super(pool, encryption, redaction);
  }
}

/** Result of projecting a potentially oversized payload before workflow scheduling. */
export type ClaimCheckResult =
  | { readonly kind: 'inline'; readonly bytes: Uint8Array }
  | { readonly kind: 'artifact'; readonly artifact: ArtifactRef };

/**
 * Persists and publishes payloads at the 512 KiB warning boundary before
 * returning an immutable reference suitable for Temporal history.
 */
export async function claimCheckPayload(
  sink: ArtifactSink,
  input: {
    readonly tenantRef: string;
    readonly runId: string;
    readonly bytes: Uint8Array;
    readonly contentType?: string;
  },
): Promise<ClaimCheckResult> {
  checkInlinePayloadSize(input.bytes.byteLength);
  if (input.bytes.byteLength < ARTIFACT_WARNING_BYTES) {
    return { kind: 'inline', bytes: new Uint8Array(input.bytes) };
  }
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const metadata = await sink.put({
    tenantRef: input.tenantRef,
    runId: input.runId,
    sha256,
    byteLength: input.bytes.byteLength,
    contentType: input.contentType ?? 'application/octet-stream',
    bytes: input.bytes,
  });
  const published = await sink.publish(input.tenantRef, input.runId, metadata.sha256);
  if (published === undefined) {
    throw new Error('Artifact claim-check publication failed');
  }
  return { kind: 'artifact', artifact: published };
}
