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
import type {
  AgentStreamPart,
  SerializedGraphIR,
} from '@ai-crew-suite/workflow-core';
import type {
  PlatformClient,
  PlatformRunStreamPart,
  RunSnapshot,
} from '../api/platform-client.js';
import { PlatformApiError } from '../api/platform-client.js';
import { TraceLink } from './TraceLink.js';

export type RunInspectorState =
  | 'ready'
  | 'loading'
  | 'error'
  | 'empty'
  | 'not_found'
  | 'forbidden';

export interface RunInspectorProps {
  readonly state?: RunInspectorState;
  /** Live client used when the inspector owns loading and stream state. */
  readonly client?: PlatformClient;
  readonly runId?: string;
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
  client,
  runId,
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
  const controlled = client === undefined || runId === undefined;
  const [liveState, setLiveState] = React.useState<RunInspectorState>(
    state ?? 'loading',
  );
  const [liveSnapshot, setLiveSnapshot] = React.useState<RunSnapshot | undefined>(
    snapshot,
  );
  const [liveEvents, setLiveEvents] = React.useState<readonly AgentStreamPart[]>(
    events,
  );
  const [liveError, setLiveError] = React.useState<string | undefined>(errorMessage);
  const [effectiveConfig, setEffectiveConfig] = React.useState<
    Readonly<Record<string, unknown>>
  >({});
  const [usage, setUsage] = React.useState<unknown>();
  const [goals, setGoals] = React.useState<Readonly<Record<string, unknown>>>({});

  React.useEffect(() => {
    if (!client || !runId) return;
    const controller = new AbortController();
    let active = true;
    const classify = (error: unknown) => {
      if (error instanceof PlatformApiError) {
        if (error.status === 403) return 'forbidden' as const;
        if (error.status === 404) return 'not_found' as const;
      }
      return 'error' as const;
    };
    const load = async () => {
      setLiveState('loading');
      setLiveError(undefined);
      try {
        const [
          nextSnapshot,
          nextEffectiveConfig,
          nextUsage,
          nextGoals,
        ] = await Promise.all([
          client.getRun(runId),
          client.getEffectiveConfig(runId),
          client.getUsage(runId),
          client.getRunGoals(runId),
        ]);
        if (!active) return;
        setLiveSnapshot(nextSnapshot);
        setEffectiveConfig(nextEffectiveConfig);
        setUsage(nextUsage);
        setGoals(nextGoals);
        setLiveState('ready');
        for await (const part of client.streamRunEvents(
          runId,
          undefined,
          { signal: controller.signal },
        )) {
          if (!active) break;
          consumeEvent(part);
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setLiveError(
          error instanceof PlatformApiError
            ? error.message
            : 'Unable to load run.',
        );
        setLiveState(classify(error));
      }
    };
    const consumeEvent = (part: PlatformRunStreamPart) => {
      if (part.type === 'run.resync') {
        setLiveSnapshot(part.snapshot);
        setLiveEvents([]);
      } else if (part.type === 'run.error' && 'error' in part) {
        setLiveError(part.error.message);
        setLiveState('error');
      } else {
        setLiveEvents(current => [
          ...current.filter(event =>
            event.eventId !== part.eventId && event.seq !== part.seq
          ),
          part,
        ]);
      }
    };
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, runId]);

  const resolvedState = controlled ? (state ?? 'empty') : liveState;
  const resolvedSnapshot = controlled ? snapshot : liveSnapshot;
  const resolvedEvents = controlled ? events : liveEvents;
  const resolvedError = controlled ? errorMessage : liveError;
  const orderedEvents = useMemo(
    () => [...resolvedEvents].sort((a, b) => a.seq - b.seq),
    [resolvedEvents],
  );
  const liveGraph = effectiveConfig['graphIR'] as SerializedGraphIR | undefined;
  const graphNodes = useMemo(
    () => (graphIR ?? liveGraph)?.nodes ?? [],
    [graphIR, liveGraph],
  );

  if (resolvedState === 'loading') return <div role="status">Loading run…</div>;
  if (resolvedState === 'not_found') return <div role="alert">Run not found</div>;
  if (resolvedState === 'forbidden') return <div role="alert">Forbidden</div>;
  if (resolvedState === 'error') {
    return <div role="alert">{resolvedError ?? 'Unable to load run'}</div>;
  }
  if (resolvedState === 'empty' || !resolvedSnapshot) {
    return <div role="status">No run selected</div>;
  }

  return (
    <section aria-label="Run inspector">
      {resolvedSnapshot.status === 'dispatch_outcome_unknown' && (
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
      <h2>Provenance</h2>
      <pre aria-label="Run provenance">{JSON.stringify(
        {
          workflow: effectiveConfig['workflowProvenance'],
          model: effectiveConfig['modelProvenance'],
        },
        null,
        2,
      )}</pre>
      <h2>Usage and cost</h2>
      <pre aria-label="Run usage">{JSON.stringify(usage ?? { status: 'UNKNOWN' }, null, 2)}</pre>
      <h2>Goal reconciliation</h2>
      <pre aria-label="Goal timeline">{JSON.stringify(goals, null, 2)}</pre>
      {resolvedSnapshot.terminalOutcome && (
        <p aria-label="Terminal outcome">{resolvedSnapshot.terminalOutcome}</p>
      )}
    </section>
  );
}
