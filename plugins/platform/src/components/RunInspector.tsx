/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import React, { useMemo } from 'react';
import type { AgentStreamPart, SerializedGraphIR } from '@ai-crew-suite/workflow-core';
import type { RunSnapshot } from '../api/platform-client.js';
import { TraceLink } from './TraceLink.js';

export type RunInspectorState =
  | 'ready'
  | 'loading'
  | 'error'
  | 'empty'
  | 'not_found'
  | 'forbidden';

export interface RunInspectorProps {
  readonly state: RunInspectorState;
  readonly snapshot?: RunSnapshot;
  readonly graphIR?: SerializedGraphIR;
  readonly events?: readonly AgentStreamPart[];
  readonly errorMessage?: string;
  /** Authorized persisted trace ID from the control-plane projection. */
  readonly traceId?: string;
  /** Configured deep link derived from this authorized trace ID. */
  readonly traceViewerHref?: string;
  /** Separately resolved Temporal UI URL and actual workflow identity. */
  readonly temporalUiHref?: string;
  readonly workflowId?: string;
  readonly onCopyTraceId?: (traceId: string) => void | Promise<void>;
}

/** Renders persisted graph topology and ordered run event outcomes. */
export function RunInspector({
  state,
  snapshot,
  graphIR,
  events = [],
  errorMessage,
  traceId,
  traceViewerHref,
  temporalUiHref,
  workflowId,
  onCopyTraceId,
}: RunInspectorProps): JSX.Element {
  const orderedEvents = useMemo(
    () => [...events].sort((a, b) => a.seq - b.seq),
    [events],
  );
  const graphNodes = useMemo(() => graphIR?.nodes ?? [], [graphIR]);

  if (state === 'loading') return <div role="status">Loading run…</div>;
  if (state === 'not_found') return <div role="alert">Run not found</div>;
  if (state === 'forbidden') return <div role="alert">Forbidden</div>;
  if (state === 'error') return <div role="alert">{errorMessage ?? 'Unable to load run'}</div>;
  if (state === 'empty' || !snapshot) return <div role="status">No run selected</div>;

  return (
    <section aria-label="Run inspector">
      {snapshot.status === 'dispatch_outcome_unknown' && (
        <div role="status">
          <strong>Start outcome being confirmed</strong>
          Dispatch status is being reconciled.
        </div>
      )}
      {traceId && (
        <TraceLink
          traceId={traceId}
          traceViewerHref={traceViewerHref}
          temporalUiHref={temporalUiHref}
          workflowId={workflowId}
          onCopyTraceId={onCopyTraceId}
        />
      )}
      <h2>Graph</h2>
      <ol aria-label="Graph steps">
        {graphNodes.map(node => (
          <li key={node.id}>{node.id} ({node.type})</li>
        ))}
      </ol>
      <h2>Timeline</h2>
      {orderedEvents.length === 0 ? (
        <p>No persisted run events</p>
      ) : (
        <ol aria-label="Persisted run events">
          {orderedEvents.map(event => (
            <li key={event.eventId}>
              {event.seq}: {event.type}
            </li>
          ))}
        </ol>
      )}
      {snapshot.terminalOutcome && (
        <p aria-label="Terminal outcome">{snapshot.terminalOutcome}</p>
      )}
    </section>
  );
}
