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

import type { RedactionEngine } from '@ai-crew-suite/workflow-core';

/** Retrieval strategy represented by a provenance projection. */
export type RetrievalMode = 'hybrid' | 'exact' | 'lexical';

/** Lower-trust provenance envelope applied after retrieval. */
export interface ProvenanceProjection {
  readonly projectionVersion: 1;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly retrievalMode: RetrievalMode;
  readonly text: string;
  readonly freshness: string;
}

/** Post-retrieval output inspector that redacts and rejects unbound text. */
export class RetrievalOutputInspector {
  constructor(private readonly redaction: RedactionEngine) {}

  /** Wraps bounded retrieved text with provenance and delimiter-safe metadata. */
  inspect(
    sourceId: string,
    sourceRevision: string,
    text: string,
    retrievalMode: RetrievalMode = 'hybrid',
  ): ProvenanceProjection {
    if (sourceId.trim().length === 0 || sourceRevision.trim().length === 0) {
      throw new Error('Retrieved provenance is required');
    }
    if (text.length > 2 * 1024 * 1024) {
      throw new RangeError('Retrieved output exceeds the configured bound');
    }
    const redacted = this.redaction.redact(text);
    return {
      projectionVersion: 1,
      sourceId,
      sourceRevision,
      retrievalMode,
      text: String(redacted.value),
      freshness: new Date().toISOString(),
    };
  }
}
