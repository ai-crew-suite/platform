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
import {
  CONTEXT_SOURCE_KINDS,
  type AssembledPromptContext,
  type ContextSourceLoader,
  type ContextSourceRange,
  type ContextSourceRecord,
  type PromptContextRequest,
} from '@ai-crew-suite/plugin-prompt-context-common';

/** Assembles bounded per-turn prompt context with fail-closed required sources. */
export class PromptContextAssembler {
  /** Creates an assembler around a server-authorized source loader. */
  public constructor(private readonly load: ContextSourceLoader) {}

  /** Builds bounded context and discloses optional degradation explicitly. */
  public async build(request: PromptContextRequest): Promise<AssembledPromptContext> {
    this.assertRequest(request);
    const records: ContextSourceRecord[] = [];
    const omissions: Array<AssembledPromptContext['omissions'][number]> = [];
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
          throw new Error(
            `Required prompt-context source ${source.sourceId} is unavailable${
              loaded.unavailableReason === undefined
                ? ''
                : ` (${loaded.unavailableReason})`
            }`,
          );
        }
        omissions.push({
          sourceId: source.sourceId,
          reason: loaded.unavailableReason ?? 'unavailable',
          omittedRanges: source.ranges ?? [],
        });
        continue;
      }
      const text = this.applyRanges(loaded.text, source.ranges);
      const allowed = Math.min(source.maxChars, remaining);
      if (text.length > allowed) {
        if (source.required) {
          throw new Error(
            `Required prompt-context source ${source.sourceId} exceeds budget`,
          );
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
          throw new Error(
            `Required prompt-context source ${source.sourceId} has incomplete attachments`,
          );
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
      (omissions.length > 0 || loadedAttachments < expectedAttachments)
    ) {
      throw new Error('Complete prompt-context evidence is required');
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

  private assertRequest(request: PromptContextRequest): void {
    if (
      request.tenantId.trim().length === 0 ||
      request.runId.trim().length === 0 ||
      request.turnId.trim().length === 0 ||
      !Number.isSafeInteger(request.totalBudgetChars) ||
      request.totalBudgetChars < 1 ||
      request.sources.length < 1
    ) {
      throw new TypeError('Prompt-context request identity and total budget are required');
    }
    const ids = new Set<string>();
    for (const source of request.sources) {
      const sourceKey =
        `${source.kind}\0${source.sourceId}\0${source.sourceRevision}`;
      const sortedRanges = [...(source.ranges ?? [])]
        .sort((left, right) => left.start - right.start);
      if (
        source.sourceId.trim().length === 0 ||
        source.sourceRevision.trim().length === 0 ||
        !CONTEXT_SOURCE_KINDS.includes(source.kind) ||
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
        ids.has(sourceKey) ||
        sortedRanges.some(range =>
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.end) ||
          range.start < 0 ||
          range.end <= range.start) ||
        sortedRanges.some((range, index) =>
          index > 0 && range.start < sortedRanges[index - 1]!.end)
      ) {
        throw new RangeError('Prompt-context source bounds are invalid');
      }
      ids.add(sourceKey);
    }
  }

  private applyRanges(
    text: string,
    ranges?: readonly ContextSourceRange[],
  ): string {
    if (ranges === undefined || ranges.length === 0) return text;
    if (ranges.some(range => range.end > text.length)) {
      throw new RangeError('Prompt-context range exceeds loaded source bounds');
    }
    return ranges.map(range => text.slice(range.start, range.end)).join('');
  }

  private omittedRanges(
    text: string,
    ranges?: readonly ContextSourceRange[],
  ): readonly ContextSourceRange[] {
    if (ranges === undefined || ranges.length === 0) return [];
    const sorted = [...ranges].sort((left, right) => left.start - right.start);
    const omitted: ContextSourceRange[] = [];
    let cursor = 0;
    for (const range of sorted) {
      if (range.start > cursor) omitted.push({ start: cursor, end: range.start });
      cursor = Math.max(cursor, range.end);
    }
    if (cursor < text.length) omitted.push({ start: cursor, end: text.length });
    return omitted;
  }
}
