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
import type { ArtifactMetadata } from '@ai-crew-suite/workflow-core';

const DEFAULT_MAX_INSPECTION_BYTES = 64 * 1024;
const DEFAULT_MAX_ARTIFACTS = 20;

/** Exact scope request applied before every artifact inspection. */
export interface ArtifactInspectionAuthorization {
  readonly tenantRef: string;
  readonly runId: string;
  readonly sha256: string;
}

/** Authorizer port that must reauthorize the exact artifact tuple at read time. */
export type ArtifactInspectionAuthorizer = (
  request: ArtifactInspectionAuthorization,
) => Promise<boolean>;

/** Read-only artifact range port used by an execution-worker inspection activity. */
export interface BoundedArtifactReader {
  getMetadata(
    tenantRef: string,
    runId: string,
    sha256: string,
  ): Promise<ArtifactMetadata | undefined>;
  readRange(
    tenantRef: string,
    runId: string,
    sha256: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array>;
}

/** Bounded worker request for one or more exact published artifacts. */
export interface ArtifactInspectionRequest {
  readonly tenantRef: string;
  readonly runId: string;
  readonly sha256s: readonly string[];
  readonly offset: number;
  readonly length: number;
  readonly topK: number;
}

/** Bounded decoded chunk plus source metadata safe for activity history. */
export interface ArtifactInspectionChunk {
  readonly tenantRef: string;
  readonly runId: string;
  readonly source: {
    readonly artifactId: string;
    readonly sha256: string;
    readonly contentType: string;
    readonly byteLength: number;
    readonly byteOffset: number;
    readonly returnedBytes: number;
  };
  readonly text: string;
  readonly provenance: {
    readonly retrievedBy: 'postgres-artifact-inspection';
    readonly publicationRequired: true;
    readonly authorizationChecked: true;
  };
}

/** Configuration limits for fail-closed artifact inspection. */
export interface ArtifactInspectionLimits {
  readonly maxBytes: number;
  readonly maxArtifacts: number;
}

/** Server-authorized, byte-bounded inspection service for worker activities. */
export class ArtifactInspectionService {
  private readonly limits: ArtifactInspectionLimits;

  public constructor(
    private readonly reader: BoundedArtifactReader,
    private readonly authorize: ArtifactInspectionAuthorizer,
    limits: ArtifactInspectionLimits = {
      maxBytes: DEFAULT_MAX_INSPECTION_BYTES,
      maxArtifacts: DEFAULT_MAX_ARTIFACTS,
    },
  ) {
    if (
      !Number.isSafeInteger(limits.maxBytes) ||
      limits.maxBytes < 1 ||
      limits.maxBytes > 1024 * 1024 ||
      !Number.isSafeInteger(limits.maxArtifacts) ||
      limits.maxArtifacts < 1 ||
      limits.maxArtifacts > 100
    ) {
      throw new TypeError('Invalid artifact inspection limits');
    }
    this.limits = limits;
  }

  /** Reauthorizes and returns only bounded published chunks, never full blobs. */
  public async inspect(
    request: ArtifactInspectionRequest,
  ): Promise<readonly ArtifactInspectionChunk[]> {
    this.assertRequest(request);
    const chunks: ArtifactInspectionChunk[] = [];
    for (const sha256 of request.sha256s.slice(0, request.topK)) {
      const authorized = await this.authorize({
        tenantRef: request.tenantRef,
        runId: request.runId,
        sha256,
      });
      if (!authorized) {
        throw new Error('Artifact inspection authorization denied');
      }
      const metadata = await this.reader.getMetadata(
        request.tenantRef,
        request.runId,
        sha256,
      );
      if (metadata === undefined) {
        throw new Error('Artifact is unavailable or unpublished');
      }
      if (request.offset + request.length > metadata.byteLength) {
        throw new RangeError('Artifact inspection range exceeds artifact bounds');
      }
      const bytes = await this.reader.readRange(
        request.tenantRef,
        request.runId,
        sha256,
        request.offset,
        request.length,
      );
      chunks.push({
        tenantRef: request.tenantRef,
        runId: request.runId,
        source: {
          artifactId: createHash('sha256')
            .update(request.runId)
            .update('\0')
            .update(sha256)
            .digest('hex'),
          sha256,
          contentType: metadata.contentType,
          byteLength: metadata.byteLength,
          byteOffset: request.offset,
          returnedBytes: bytes.byteLength,
        },
        text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        provenance: {
          retrievedBy: 'postgres-artifact-inspection',
          publicationRequired: true,
          authorizationChecked: true,
        },
      });
    }
    return chunks;
  }

  private assertRequest(request: ArtifactInspectionRequest): void {
    if (
      request.tenantRef.trim().length === 0 ||
      request.runId.trim().length === 0 ||
      !Array.isArray(request.sha256s) ||
      request.sha256s.length < 1 ||
      request.sha256s.length > this.limits.maxArtifacts ||
      new Set(request.sha256s).size !== request.sha256s.length ||
      request.sha256s.some(sha => !/^[0-9a-f]{64}$/.test(sha)) ||
      !Number.isSafeInteger(request.offset) ||
      request.offset < 0 ||
      !Number.isSafeInteger(request.length) ||
      request.length < 1 ||
      request.length > this.limits.maxBytes ||
      request.length * request.sha256s.length > this.limits.maxBytes ||
      !Number.isSafeInteger(request.topK) ||
      request.topK < 1 ||
      request.topK > this.limits.maxArtifacts ||
      request.sha256s.length > request.topK
    ) {
      throw new RangeError('Artifact inspection request exceeds valid bounds');
    }
  }
}
