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

/** Registered Backstage source kinds that can provide prompt context. */
export const CONTEXT_SOURCE_KINDS = [
  'catalog',
  'techdocs',
  'kubernetes',
] as const;

/** Backstage source kind accepted by the prompt-context API. */
export type ContextSourceKind = (typeof CONTEXT_SOURCE_KINDS)[number];

/** Half-open character range retained from a loaded context source. */
export interface ContextSourceRange {
  readonly start: number;
  readonly end: number;
}

/** One explicitly required or optional source requested for prompt assembly. */
export interface ContextSourceRequest {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly kind: ContextSourceKind;
  readonly required: boolean;
  readonly maxChars: number;
  readonly ranges?: readonly ContextSourceRange[];
  readonly expectedAttachmentCount?: number;
}

/** Server-authorized result from loading one prompt-context source. */
export interface LoadedContextSource {
  readonly available: boolean;
  readonly text?: string;
  readonly attachmentsLoaded?: number;
  readonly unavailableReason?: 'plugin_not_installed' | 'unavailable';
}

/** Port for loading one source after server-side authorization. */
export type ContextSourceLoader = (
  tenantId: string,
  runId: string,
  source: ContextSourceRequest,
) => Promise<LoadedContextSource>;

/** One source retained in the assembled context with provenance. */
export interface ContextSourceRecord {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly kind: ContextSourceKind;
  readonly text: string;
  readonly required: boolean;
  readonly omittedRanges: readonly ContextSourceRange[];
  readonly attachmentCompleteness: {
    readonly expected: number;
    readonly loaded: number;
    readonly complete: boolean;
  };
}

/** Assembled per-turn prompt context with explicit partial degradation. */
export interface AssembledPromptContext {
  readonly projectionVersion: 1;
  readonly tenantId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly records: readonly ContextSourceRecord[];
  readonly provenance: readonly {
    readonly sourceId: string;
    readonly sourceRevision: string;
    readonly kind: ContextSourceKind;
  }[];
  readonly degradation: 'none' | 'partial_degraded';
  readonly omissions: readonly {
    readonly sourceId: string;
    readonly reason:
      | 'unavailable'
      | 'plugin_not_installed'
      | 'optional_over_budget'
      | 'attachment_incomplete';
    readonly omittedRanges: readonly ContextSourceRange[];
  }[];
  readonly attachmentCompleteness: {
    readonly complete: boolean;
    readonly expected: number;
    readonly loaded: number;
  };
}

/** Input for server-authorized, bounded per-turn prompt assembly. */
export interface PromptContextRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly sources: readonly ContextSourceRequest[];
  readonly totalBudgetChars: number;
  readonly requireCompleteEvidence?: boolean;
}

/** Metadata-only result from resolving a caller-authorized Backstage mention. */
export interface MentionResult {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
}
