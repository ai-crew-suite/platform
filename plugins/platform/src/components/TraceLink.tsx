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
import React from 'react';
import {
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../i18n/platform-messages.js';

/** A viewer URL resolved by the authenticated control-plane integration. */
export interface TraceLinkProps {
  /** Authorized persisted trace ID; never substitute a workflow ID. */
  readonly traceId?: string;
  /** Optional viewer deep link built from the configured viewer and this trace. */
  readonly traceViewerHref?: string;
  /** Optional Temporal UI link; shown only with its actual workflow ID. */
  readonly temporalUiHref?: string;
  readonly workflowId?: string;
  /** Overrides the browser clipboard fallback; receives the trace ID only. */
  readonly onCopyTraceId?: (traceId: string) => void | Promise<void>;
  /** BCP 47 display locale; identifiers and URLs remain unchanged. */
  readonly locale?: string;
}

function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

/** Presents an authorized trace ID and separately configured viewer links. */
export function TraceLink({
  traceId,
  traceViewerHref,
  temporalUiHref,
  workflowId,
  onCopyTraceId,
  locale,
}: TraceLinkProps): JSX.Element | null {
  const messages = getPlatformMessages(locale);
  const resolvedTraceId = traceId?.trim();
  if (!resolvedTraceId) return null;

  const viewerHref = safeHref(traceViewerHref);
  const temporalHref = workflowId?.trim() ? safeHref(temporalUiHref) : undefined;
  return (
    <section
      aria-label={messages.executionTrace}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <span><bdi>{messages.traceId}: {resolvedTraceId}</bdi></span>
      <button
        type="button"
        onClick={() => {
          if (onCopyTraceId) {
            void onCopyTraceId(resolvedTraceId);
          } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(resolvedTraceId).catch(() => undefined);
          }
        }}
      >
        {messages.copyTraceId}
      </button>
      {viewerHref && (
        <a href={viewerHref} target="_blank" rel="noopener noreferrer">
          {messages.openTraceViewer}
        </a>
      )}
      {temporalHref && (
        <a href={temporalHref} target="_blank" rel="noopener noreferrer">
          <bdi>{messages.openTemporalWorkflow} ({workflowId})</bdi>
        </a>
      )}
    </section>
  );
}
