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
import type { PromptContextSourceSpec } from '@ai-crew-suite/workflow-core';
import { Content, Header, Page } from '@backstage/core-components';
import { useApi } from '@backstage/frontend-plugin-api';
import {
  PlatformApiError,
  type PlatformClient,
  type WorkflowDiscoveryItem,
} from '../api/platform-client.js';
import { platformApiRef } from '../api/platform-api.js';
import { RunInspector } from './RunInspector.js';
import {
  ControlSurfaces,
  RunsList,
  SchemaLaunchForm,
} from './ControlSurfaces.js';
import {
  PromptContextAttachmentBar,
  promptContextSpecs,
  type PromptContextAttachment,
} from './PromptContextAttachmentBar.js';

/** Props for the testable platform page container. */
export interface PlatformPageProps {
  readonly client: PlatformClient;
  readonly initialContextSources?: readonly PromptContextSourceSpec[];
}

function readinessLabel(readiness: string): string {
  if (readiness === 'blocked') return 'Blocked';
  if (readiness === 'degraded') return 'Degraded';
  return 'Ready';
}

function selectedRunFromLocation(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const runId = new URLSearchParams(window.location.search).get('run');
  return runId && runId.length <= 256 ? runId : undefined;
}

function oauthReturnError(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const code = new URLSearchParams(window.location.search).get('oauthError');
  if (code === 'session_expired') return 'The OAuth session expired. Reconnect the provider and retry.';
  if (code === 'consent_expired') return 'The OAuth consent expired. Start again.';
  if (code === 'oauth_failed') return 'The provider connection was not completed.';
  return undefined;
}

/** Backstage control-plane page with discovery, launch, inspection, and operations. */
export function PlatformPage({
  client,
  initialContextSources = [],
}: PlatformPageProps): JSX.Element {
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string>();
  const [forbidden, setForbidden] = React.useState(false);
  const [workflows, setWorkflows] = React.useState<
    readonly WorkflowDiscoveryItem[]
  >([]);
  const [runs, setRuns] = React.useState<{
    readonly items: readonly Readonly<Record<string, unknown>>[];
    readonly nextCursor?: string;
  }>({ items: [] });
  const [selectedRunId, setSelectedRunId] = React.useState<string | undefined>(
    selectedRunFromLocation,
  );
  const [selectedWorkflow, setSelectedWorkflow] =
    React.useState<WorkflowDiscoveryItem>();
  const [prompt, setPrompt] = React.useState('');
  const [busyRunId, setBusyRunId] = React.useState<string>();
  const [launchStatus, setLaunchStatus] = React.useState<string>();
  const [attachments, setAttachments] = React.useState<
    readonly PromptContextAttachment[]
  >(() => initialContextSources.map(source => ({
    kind: source.kind,
    sourceId: source.sourceId,
    sourceRevision: source.sourceRevision ?? 'latest',
    required: source.required ?? false,
    maxChars: source.maxChars ?? 16_000,
    title: source.sourceId,
    reference: `${source.kind}:${source.sourceId}`,
  })));

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(undefined);
    setForbidden(false);
    try {
      const [workflowPage, runPage] = await Promise.all([
        client.discoverWorkflows(),
        client.listRuns(),
      ]);
      setWorkflows(workflowPage.items);
      setRuns(runPage);
    } catch (caught) {
      if (caught instanceof PlatformApiError && caught.status === 403) {
        setForbidden(true);
      } else {
        setError(
          caught instanceof PlatformApiError
            ? caught.message
            : 'Unable to load platform workflows.',
        );
      }
    } finally {
      setLoading(false);
    }
  }, [client]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const launch = async (
    input: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    if (!selectedWorkflow) return;
    setLaunchStatus(undefined);
    setBusyRunId(undefined);
    try {
      const preflight = await client.preflight({
        definitionId: selectedWorkflow.definitionId,
        revision: selectedWorkflow.revision,
        input,
      });
      if (preflight.status === 'blocked') {
        setLaunchStatus('Workflow launch is blocked by preflight.');
        return;
      }
      const admission = await client.createRun({
        definitionId: selectedWorkflow.definitionId,
        revision: selectedWorkflow.revision,
        manifestDigest: selectedWorkflow.manifestDigest,
        input,
        ...(attachments.length === 0
          ? {}
          : { contextSources: promptContextSpecs(attachments) }),
      }, crypto.randomUUID());
      setSelectedRunId(admission.runId);
      setLaunchStatus(`Run admitted: ${admission.runId}`);
      await load();
    } catch (caught) {
      if (
        caught instanceof PlatformApiError &&
        caught.payload.code === 'SESSION_BUSY'
      ) {
        setBusyRunId(caught.payload.activeRunId);
        setLaunchStatus('The session already has an active run. Your draft is preserved.');
        return;
      }
      setLaunchStatus(
        caught instanceof PlatformApiError
          ? caught.message
          : 'Unable to launch workflow.',
      );
    }
  };

  if (loading) return <div role="status">Loading platform…</div>;
  if (forbidden) return <div role="alert">Forbidden</div>;
  if (error) return <div role="alert">{error}</div>;

  return (
    <Page themeId="tool">
      <Header title="AI Crew platform" />
      <Content>
        <main aria-label="AI Crew platform">
          <nav aria-label="Platform management">
            <a href="/ai-crew-suite/connections">Connected Accounts</a>
          </nav>
          {oauthReturnError() && (
            <p role="alert">{oauthReturnError()}</p>
          )}
          <section aria-labelledby="workflow-heading">
        <h1 id="workflow-heading">AI Crew workflows</h1>
        {workflows.length === 0 ? (
          <p>No discoverable workflows</p>
        ) : (
          <ul aria-label="Workflows">
            {workflows.map(workflow => (
              <li key={`${workflow.definitionId}:${workflow.revision}`}>
                <button
                  type="button"
                  onClick={() => setSelectedWorkflow(workflow)}
                  disabled={!workflow.active}
                >
                  {workflow.definitionId} {workflow.revision}
                  {' '}({readinessLabel(workflow.readiness)})
                </button>
              </li>
            ))}
          </ul>
        )}
        {selectedWorkflow && (
          <section aria-label="Workflow launch">
            <h2>Launch {selectedWorkflow.definitionId}</h2>
            <PromptContextAttachmentBar
              client={client}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
              text={prompt}
            />
            <SchemaLaunchForm
              manifest={{
                inputJsonSchema: selectedWorkflow.inputJsonSchema,
              }}
              onSubmit={input => void launch(input)}
            />
            <form
              aria-label="Slash prompt"
              onSubmit={event => {
                event.preventDefault();
                void launch({ prompt });
              }}
            >
              <label>
                Slash prompt
                <textarea
                  name="prompt"
                  value={prompt}
                  onChange={event => setPrompt(event.target.value)}
                />
              </label>
              <button type="submit" disabled={!prompt.trim()}>Run prompt</button>
            </form>
            {launchStatus && <p role="status">{launchStatus}</p>}
            {busyRunId && (
              <button
                type="button"
                onClick={() => setSelectedRunId(busyRunId)}
              >
                Inspect active run {busyRunId}
              </button>
            )}
          </section>
        )}
      </section>
      <RunsList
        items={runs.items}
        nextCursor={runs.nextCursor}
        onSelect={setSelectedRunId}
        onNext={async () => {
          const page = await client.listRuns(runs.nextCursor);
          setRuns(page);
        }}
      />
      {selectedRunId ? (
        <RunInspector client={client} runId={selectedRunId} />
      ) : (
        <RunInspector state="empty" />
      )}
          <ControlSurfaces client={client} runId={selectedRunId} />
        </main>
      </Content>
    </Page>
  );
}

/** Resolves the registered platform API and renders the control-plane page. */
export function PlatformPluginPage(): JSX.Element {
  const client = useApi(platformApiRef);
  return <PlatformPage client={client} />;
}
