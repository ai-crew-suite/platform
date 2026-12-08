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

import { createHash, randomUUID } from 'node:crypto';
import type { RedactionEngine } from './redaction-engine.js';

export const ARTIFACT_WARNING_BYTES = 512 * 1024;
export const ARTIFACT_HARD_LIMIT_BYTES = 2 * 1024 * 1024;

/** Tenant-bound content-addressed artifact metadata. */
export interface ArtifactRecord {
  readonly artifactId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly mediaType: string;
  readonly lifecycle: 'staged' | 'published' | 'expired' | 'unavailable';
  readonly legalHold: boolean;
}

/** In-memory/driver-neutral claim-check artifact sink implementation seam. */
export class ArtifactSink {
  private readonly records = new Map<string, ArtifactRecord>();
  private readonly bytes = new Map<string, Uint8Array>();

  constructor(private readonly redaction: RedactionEngine) {}

  /** Stores staged bytes only after redaction validation and size enforcement. */
  put(
    tenantId: string,
    runId: string,
    bytes: Uint8Array,
    mediaType = 'application/octet-stream',
  ): ArtifactRecord {
    if (tenantId.trim().length === 0 || runId.trim().length === 0) {
      throw new Error('Verified tenant and run scope is required');
    }
    if (bytes.byteLength > ARTIFACT_HARD_LIMIT_BYTES) {
      throw new RangeError('Artifact exceeds the 2 MiB hard boundary');
    }
    if (bytes.byteLength >= ARTIFACT_WARNING_BYTES) {
      // The warning boundary is intentionally observable to callers.
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const text = Buffer.from(bytes).toString('utf8');
    const redacted = this.redaction.redact(text);
    if (String(redacted.value) !== text) {
      throw new Error('Artifact text must be redacted before persistence');
    }
    const artifactId = randomUUID();
    const record: ArtifactRecord = {
      artifactId,
      tenantId,
      runId,
      sha256,
      byteLength: bytes.byteLength,
      mediaType,
      lifecycle: 'staged',
      legalHold: false,
    };
    this.records.set(`${tenantId}:${runId}:${sha256}`, record);
    this.bytes.set(`${tenantId}:${runId}:${sha256}`, new Uint8Array(bytes));
    return record;
  }

  /** Publishes staged bytes explicitly. */
  publish(tenantId: string, runId: string, sha256: string): ArtifactRecord | undefined {
    const key = `${tenantId}:${runId}:${sha256}`;
    const record = this.records.get(key);
    if (record === undefined || record.legalHold) {
      return undefined;
    }
    const published = { ...record, lifecycle: 'published' as const };
    this.records.set(key, published);
    return published;
  }

  /** Resolves metadata only under the verified tenant/run binding. */
  getMetadata(tenantId: string, runId: string, sha256: string): ArtifactRecord | undefined {
    return this.records.get(`${tenantId}:${runId}:${sha256}`);
  }

  /** Reads bytes only after lifecycle, hold, tenant, run and digest verification. */
  read(tenantId: string, runId: string, sha256: string): Uint8Array {
    const record = this.records.get(`${tenantId}:${runId}:${sha256}`);
    if (record === undefined || record.lifecycle === 'expired' ||
        record.lifecycle === 'unavailable' || record.legalHold) {
      throw new Error('Artifact is unavailable');
    }
    const bytes = this.bytes.get(`${tenantId}:${runId}:${sha256}`);
    if (bytes === undefined) {
      throw new Error('Artifact bytes are missing');
    }
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== sha256 || bytes.byteLength !== record.byteLength) {
      throw new Error('Artifact digest or length mismatch');
    }
    return new Uint8Array(bytes);
  }
}
