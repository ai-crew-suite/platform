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

/** Catalog and TechDocs source kind supported by the grounding projection. */
export type GroundingSourceKind = 'catalog' | 'techdocs';

/** Half-open source range omitted or retained in per-turn context. */
export interface GroundingRange {
  readonly start: number;
  readonly end: number;
}

/** Authorized source request with explicit requiredness and character budget. */
export interface GroundingSourceRequest {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly kind: GroundingSourceKind;
  readonly required: boolean;
  readonly maxChars: number;
  readonly ranges?: readonly GroundingRange[];
  readonly expectedAttachmentCount?: number;
}

/** Server-authorized loader response for one grounding source. */
export interface GroundingLoadedSource {
  readonly available: boolean;
  readonly text?: string;
  readonly attachmentsLoaded?: number;
}

/** Loader port whose implementation must perform server-side authorization. */
export type GroundingSourceLoader = (
  tenantId: string,
  runId: string,
  source: GroundingSourceRequest,
) => Promise<GroundingLoadedSource>;

/** One grounded source retained in the turn with explicit provenance. */
export interface GroundingContextRecord {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly kind: GroundingSourceKind;
  readonly text: string;
  readonly required: boolean;
  readonly omittedRanges: readonly GroundingRange[];
  readonly attachmentCompleteness: {
    readonly expected: number;
    readonly loaded: number;
    readonly complete: boolean;
  };
}

/** Per-turn grounding projection, including disclosure of partial degradation. */
export interface TurnGroundingContext {
  readonly projectionVersion: 1;
  readonly tenantId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly records: readonly GroundingContextRecord[];
  readonly provenance: readonly {
    readonly sourceId: string;
    readonly sourceRevision: string;
    readonly kind: GroundingSourceKind;
  }[];
  readonly degradation: 'none' | 'partial_degraded';
  readonly omissions: readonly {
    readonly sourceId: string;
    readonly reason: 'unavailable' | 'optional_over_budget' | 'attachment_incomplete';
    readonly omittedRanges: readonly GroundingRange[];
  }[];
  readonly attachmentCompleteness: {
    readonly complete: boolean;
    readonly expected: number;
    readonly loaded: number;
  };
}

/** Input for server-authorized, per-turn grounding assembly. */
export interface GroundingContextRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly turnId: string;
  readonly sources: readonly GroundingSourceRequest[];
  readonly totalBudgetChars: number;
  readonly requireCompleteEvidence?: boolean;
}

/** Reusable grounding assembler with required/optional fail-closed semantics. */
export class GroundingService {
  public constructor(private readonly load: GroundingSourceLoader) {}

  /** Builds bounded per-turn context and never disguises required failures. */
  public async build(request: GroundingContextRequest): Promise<TurnGroundingContext> {
    this.assertRequest(request);
    const records: GroundingContextRecord[] = [];
    const omissions: Array<TurnGroundingContext['omissions'][number]> = [];
    let remaining = request.totalBudgetChars;
    let expectedAttachments = 0;
    let loadedAttachments = 0;

    for (const source of request.sources) {
      const loaded = await this.load(request.tenantId, request.runId, source);
      const expected = source.expectedAttachmentCount ?? 0;
      const attachmentsLoaded = loaded.attachmentsLoaded ?? 0;
      expectedAttachments += expected;
      loadedAttachments += attachmentsLoaded;
      if (!loaded.available || loaded.text === undefined) {
        if (source.required) {
          throw new Error(`Required grounding source ${source.sourceId} is unavailable`);
        }
        omissions.push({
          sourceId: source.sourceId,
          reason: 'unavailable',
          omittedRanges: source.ranges ?? [],
        });
        continue;
      }
      const text = this.applyRanges(loaded.text, source.ranges);
      const allowed = Math.min(source.maxChars, remaining);
      if (text.length > allowed) {
        if (source.required) {
          throw new Error(`Required grounding source ${source.sourceId} exceeds budget`);
        }
        omissions.push({
          sourceId: source.sourceId,
          reason: 'optional_over_budget',
          omittedRanges: [{ start: allowed, end: text.length }],
        });
        continue;
      }
      const complete = attachmentsLoaded >= expected;
      if (!complete) {
        if (source.required) {
          throw new Error(`Required grounding source ${source.sourceId} has incomplete attachments`);
        }
        omissions.push({
          sourceId: source.sourceId,
          reason: 'attachment_incomplete',
          omittedRanges: source.ranges ?? [],
        });
        continue;
      }
      remaining -= text.length;
      records.push({
        sourceId: source.sourceId,
        sourceRevision: source.sourceRevision,
        kind: source.kind,
        text,
        required: source.required,
        omittedRanges: this.omittedRanges(loaded.text, source.ranges),
        attachmentCompleteness: {
          expected,
          loaded: attachmentsLoaded,
          complete,
        },
      });
    }
    if (
      request.requireCompleteEvidence === true &&
      (
        omissions.length > 0 ||
        loadedAttachments < expectedAttachments
      )
    ) {
      throw new Error('Complete grounding evidence is required');
    }
    return {
      projectionVersion: 1,
      tenantId: request.tenantId,
      runId: request.runId,
      turnId: request.turnId,
      records,
      provenance: records.map(record => ({
        sourceId: record.sourceId,
        sourceRevision: record.sourceRevision,
        kind: record.kind,
      })),
      degradation: omissions.length === 0 ? 'none' : 'partial_degraded',
      omissions,
      attachmentCompleteness: {
        complete: loadedAttachments >= expectedAttachments,
        expected: expectedAttachments,
        loaded: loadedAttachments,
      },
    };
  }

  private assertRequest(request: GroundingContextRequest): void {
    if (
      request.tenantId.trim().length === 0 ||
      request.runId.trim().length === 0 ||
      request.turnId.trim().length === 0 ||
      !Number.isSafeInteger(request.totalBudgetChars) ||
      request.totalBudgetChars < 1 ||
      request.sources.length < 1
    ) {
      throw new TypeError('Grounding request identity and total budget are required');
    }
    const ids = new Set<string>();
    for (const source of request.sources) {
      const sortedRanges = [...(source.ranges ?? [])]
        .sort((left, right) => left.start - right.start);
      if (
        source.sourceId.trim().length === 0 ||
        source.sourceRevision.trim().length === 0 ||
        (source.kind !== 'catalog' && source.kind !== 'techdocs') ||
        typeof source.required !== 'boolean' ||
        !Number.isSafeInteger(source.maxChars) ||
        source.maxChars < 1 ||
        source.maxChars > request.totalBudgetChars ||
        (
          source.expectedAttachmentCount !== undefined &&
          (
            !Number.isSafeInteger(source.expectedAttachmentCount) ||
            source.expectedAttachmentCount < 0 ||
            source.expectedAttachmentCount > 10_000
          )
        ) ||
        ids.has(source.sourceId) ||
        sortedRanges.some(range =>
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < 0 ||
          range.end <= range.start) ||
        sortedRanges.some((range, index) =>
          index > 0 && range.start < sortedRanges[index - 1]!.end)
      ) {
        throw new RangeError('Grounding source bounds are invalid');
      }
      ids.add(source.sourceId);
    }
  }

  private applyRanges(text: string, ranges?: readonly GroundingRange[]): string {
    if (ranges === undefined || ranges.length === 0) return text;
    if (ranges.some(range => range.end > text.length)) {
      throw new RangeError('Grounding range exceeds loaded source bounds');
    }
    return ranges.map(range => text.slice(range.start, range.end)).join('');
  }

  private omittedRanges(
    text: string,
    ranges?: readonly GroundingRange[],
  ): readonly GroundingRange[] {
    if (ranges === undefined || ranges.length === 0) return [];
    const sorted = [...ranges].sort((left, right) => left.start - right.start);
    const omitted: GroundingRange[] = [];
    let cursor = 0;
    for (const range of sorted) {
      if (range.start > cursor) omitted.push({ start: cursor, end: range.start });
      cursor = Math.max(cursor, range.end);
    }
    if (cursor < text.length) omitted.push({ start: cursor, end: text.length });
    return omitted;
  }
}
