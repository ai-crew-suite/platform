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
  ConnectionBrokerStatus,
  ContextProvenanceProjection,
  PlatformClient,
  PlatformRunStreamPart,
  ReauthContext,
  RunSnapshot,
  RunSourcesResponse,
} from '../api/platform-client.js';
import {
  isReauthContext,
  PlatformApiError,
} from '../api/platform-client.js';
import {
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../i18n/platform-messages.js';
import { CompliancePosture } from './CompliancePosture.js';
import { TraceLink } from './TraceLink.js';
import { AwaitingReauthBanner } from './AwaitingReauthBanner.js';

/** Presentation state controlled by callers or derived from the live API. */
export type RunInspectorState =
  | 'ready'
  | 'loading'
  | 'error'
  | 'empty'
  | 'not_found'
  | 'forbidden';

/** Props for controlled or live rendering of authorized run evidence. */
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
  /** Authoritative source projection for controlled rendering. */
  readonly sources?: RunSourcesResponse;
  /** Optional grounding completeness metadata; values are never inferred. */
  readonly contextProvenance?: ContextProvenanceProjection;
  /** BCP 47 display locale; it does not alter identifiers or policy data. */
  readonly locale?: string;
  /** Authoritative bounded reauth projection supplied by a controlled caller. */
  readonly reauthContext?: ReauthContext;
  /** Authoritative broker status projected by the controlled server response. */
  readonly brokerStatus?: ConnectionBrokerStatus;
}

function eventReauthContext(event: AgentStreamPart): ReauthContext | undefined {
  const payload = event.payload;
  if (
    event.type !== 'run.error' ||
    typeof payload !== 'object' ||
    payload === null ||
    !('code' in payload) ||
    payload.code !== 'AWAITING_REAUTH' ||
    !('reauth' in payload) ||
    !isReauthContext(payload.reauth)
  ) {
    return undefined;
  }
  return payload.reauth;
}

function isSerializedGraphIR(value: unknown): value is SerializedGraphIR {
  return typeof value === 'object' &&
    value !== null &&
    'nodes' in value &&
    Array.isArray(value.nodes) &&
    'edges' in value &&
    Array.isArray(value.edges);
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
  sources,
  contextProvenance,
  locale,
  reauthContext,
  brokerStatus,
}: RunInspectorProps): JSX.Element {
  const messages = getPlatformMessages(locale);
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
  const [liveSources, setLiveSources] = React.useState<RunSourcesResponse>();
  const [liveReauth, setLiveReauth] = React.useState<ReauthContext>();
  const [liveBrokerStatus, setLiveBrokerStatus] =
    React.useState<ConnectionBrokerStatus>();

  React.useEffect(() => {
    if (!client || !runId) return;
    const controller = new AbortController();
    let active = true;
    const classify = (error: unknown): RunInspectorState => {
      if (error instanceof PlatformApiError) {
        if (error.status === 403) return 'forbidden';
        if (error.status === 404) return 'not_found';
      }
      return 'error';
    };
    let brokerStatusLoad: Promise<void> | undefined;
    const loadBrokerStatus = (): Promise<void> => {
      if (brokerStatusLoad) return brokerStatusLoad;
      brokerStatusLoad = client.listConnections()
        .then(response => {
          if (active) setLiveBrokerStatus(response.brokerStatus);
        })
        .catch(() => undefined)
        .finally(() => {
          brokerStatusLoad = undefined;
        });
      return brokerStatusLoad;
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
          nextSources,
        ] = await Promise.all([
          client.getRun(runId),
          client.getEffectiveConfig(runId),
          client.getUsage(runId),
          client.getRunGoals(runId),
          client.getRunSources(runId),
        ]);
        if (!active) return;
        setLiveSnapshot(nextSnapshot);
        setEffectiveConfig(nextEffectiveConfig);
        setUsage(nextUsage);
        setGoals(nextGoals);
        setLiveSources(nextSources);
        setLiveReauth(nextSnapshot.reauth);
        if (nextSnapshot.reauth) await loadBrokerStatus();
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
        setLiveReauth(part.snapshot.reauth);
        setLiveEvents([]);
      } else if (part.type === 'run.error' && 'error' in part) {
        if (
          part.error.code === 'AWAITING_REAUTH' &&
          part.error.reauth !== undefined
        ) {
          setLiveReauth(part.error.reauth);
          void loadBrokerStatus();
          setLiveState('ready');
          setLiveError(undefined);
        } else {
          setLiveError(part.error.message);
          setLiveState('error');
        }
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
  const resolvedSources = controlled ? sources : liveSources;
  const resolvedReauth = controlled
    ? reauthContext ?? resolvedSnapshot?.reauth ??
      resolvedEvents.map(eventReauthContext).find(Boolean)
    : liveReauth;
  const resolvedBrokerStatus = controlled
    ? brokerStatus
    : liveBrokerStatus;
  const orderedEvents = useMemo(
    () => [...resolvedEvents].sort((a, b) => a.seq - b.seq),
    [resolvedEvents],
  );
  const graphCandidate = effectiveConfig['graphIR'];
  const liveGraph = isSerializedGraphIR(graphCandidate)
    ? graphCandidate
    : undefined;
  const graphNodes = useMemo(
    () => (graphIR ?? liveGraph)?.nodes ?? [],
    [graphIR, liveGraph],
  );

  if (resolvedState === 'loading') return (
    <>
      <div role="status" lang={platformLanguageTag(locale)}>{messages.loadingRun}</div>
      <CompliancePosture locale={locale} />
    </>
  );
  if (resolvedState === 'not_found') return (
    <>
      <div role="alert" lang={platformLanguageTag(locale)}>{messages.runNotFound}</div>
      <CompliancePosture locale={locale} />
    </>
  );
  if (resolvedState === 'forbidden') return (
    <>
      <div role="alert" lang={platformLanguageTag(locale)}>{messages.forbidden}</div>
      <CompliancePosture locale={locale} />
    </>
  );
  if (resolvedState === 'error' && resolvedReauth === undefined) {
    return (
      <>
        <div role="alert" lang={platformLanguageTag(locale)}>
          {resolvedError ?? messages.unableToLoadRun}
        </div>
        <CompliancePosture locale={locale} />
      </>
    );
  }
  if (resolvedState === 'empty' || !resolvedSnapshot) {
    return (
      <>
        <div role="status" lang={platformLanguageTag(locale)}>
          {messages.noRunSelected}
        </div>
        <CompliancePosture locale={locale} />
      </>
    );
  }

  const sourceStages: readonly {
    readonly label: string;
    readonly records: readonly RunSourcesResponse['availableSources'][number][];
  }[] = resolvedSources ? [
    {
      label: messages.availableSources,
      records: resolvedSources.availableSources,
    },
    {
      label: messages.selectedSources,
      records: resolvedSources.selectedSources,
    },
    {
      label: messages.retrievedSources,
      records: resolvedSources.retrievedSources,
    },
    {
      label: messages.promptIncludedSources,
      records: resolvedSources.promptIncludedSources,
    },
    {
      label: messages.citedSources,
      records: resolvedSources.citedSources,
    },
  ] : [];

  return (
    <section
      aria-label={messages.runInspector}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      {resolvedSnapshot.status === 'dispatch_outcome_unknown' && (
        <div role="status">
          <strong>{messages.confirmingStart}</strong>
          {' '}{messages.reconcilingDispatch}
        </div>
      )}
      {resolvedReauth !== undefined && client !== undefined ? (
        <AwaitingReauthBanner
          runId={runId ?? resolvedSnapshot.run.applicationOwned.runId}
          client={client}
          context={resolvedReauth}
          brokerStatus={resolvedBrokerStatus}
          locale={locale}
        />
      ) : null}
      {traceId && (
        <TraceLink
          traceId={traceId}
          traceViewerHref={traceViewerHref}
          temporalUiHref={temporalUiHref}
          workflowId={workflowId}
          onCopyTraceId={onCopyTraceId}
          locale={locale}
        />
      )}
      <h2>{messages.graph}</h2>
      <ol aria-label={messages.graphSteps}>
        {graphNodes.map(node => (
          <li key={node.id}><bdi>{node.id}</bdi> (<bdi>{node.type}</bdi>)</li>
        ))}
      </ol>
      <h2>{messages.timeline}</h2>
      {orderedEvents.length === 0 ? (
        <p>{messages.noPersistedEvents}</p>
      ) : (
        <ol aria-label={messages.persistedRunEvents}>
          {orderedEvents.map(event => (
            <li key={event.eventId}>
              <bdi>{event.seq}: {event.type}</bdi>
            </li>
          ))}
        </ol>
      )}
      {resolvedSources && (
        <section aria-labelledby="run-sources-heading">
          <h2 id="run-sources-heading">{messages.sourcesAndCitations}</h2>
          {sourceStages.map(({ label, records }) => (
            <section key={label} aria-label={label}>
              <h3>{label}</h3>
              {records.length === 0 ? (
                <p>{messages.noSourcesAtStage}</p>
              ) : (
                <ul>
                  {records.map(record => (
                    <li key={`${record.sourceId}:${record.sourceRevision}:${record.stageRevision}:${record.stage}`}>
                      <dl>
                        <dt>{messages.source}</dt>
                        <dd><bdi>{record.sourceId}</bdi></dd>
                        <dt>{messages.revision}</dt>
                        <dd><bdi>{record.sourceRevision}</bdi></dd>
                        <dt>{messages.state}</dt>
                        <dd><bdi>{record.state}</bdi></dd>
                        {record.exclusionReason !== null && (
                          <>
                            <dt>{messages.exclusionReason}</dt>
                            <dd><bdi>{record.exclusionReason}</bdi></dd>
                          </>
                        )}
                        {record.omissionReason !== null && (
                          <>
                            <dt>{messages.omissionReason}</dt>
                            <dd><bdi>{record.omissionReason}</bdi></dd>
                          </>
                        )}
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </section>
      )}
      {contextProvenance?.retrievalDegradation === 'partial_degraded' && (
        <p role="status">{messages.partialContext}</p>
      )}
      {(contextProvenance?.attachmentCompleteness ||
        contextProvenance?.omissions?.length) && (
        <section aria-label={messages.contextCompleteness}>
          <h2>{messages.contextCompleteness}</h2>
          {contextProvenance.attachmentCompleteness && (
            <p>
              {messages.attachments}:{' '}
              <bdi>
                {contextProvenance.attachmentCompleteness.complete
                  ? messages.complete
                  : messages.incomplete}
                {' '}({contextProvenance.attachmentCompleteness.loaded}/
                {contextProvenance.attachmentCompleteness.expected})
              </bdi>
            </p>
          )}
          {contextProvenance.omissions?.map(omission => (
            <div key={omission.sourceId}>
              <p><bdi>{omission.sourceId}</bdi>: <bdi>{omission.reason}</bdi></p>
              {omission.omittedRanges.length > 0 && (
                <p>
                  {messages.omittedRanges}:{' '}
                  <bdi>{omission.omittedRanges.map(range =>
                    `${range.start}-${range.end}`,
                  ).join(', ')}</bdi>
                </p>
              )}
            </div>
          ))}
        </section>
      )}
      <h2>{messages.provenance}</h2>
      <pre aria-label={messages.runProvenance}><bdi>{JSON.stringify(
          {
            workflow: effectiveConfig['workflowProvenance'],
            model: effectiveConfig['modelProvenance'],
          },
          null,
          2,
        )}</bdi></pre>
      <h2>{messages.usageAndCost}</h2>
      <pre aria-label={messages.runUsage}><bdi>{JSON.stringify(
          usage ?? { status: 'UNKNOWN' },
          null,
          2,
        )}</bdi></pre>
      <h2>{messages.goalReconciliation}</h2>
      <pre aria-label={messages.goalTimeline}><bdi>{JSON.stringify(
          goals,
          null,
          2,
        )}</bdi></pre>
      {resolvedSnapshot.terminalOutcome && (
        <p aria-label={messages.terminalOutcome}>
          <bdi>{resolvedSnapshot.terminalOutcome}</bdi>
        </p>
      )}
      <CompliancePosture locale={locale} />
    </section>
  );
}
