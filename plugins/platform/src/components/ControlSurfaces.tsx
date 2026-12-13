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
import type { DefinitionManifest } from '@ai-crew-suite/workflow-core';
import {
  PlatformApiError,
  type PlatformClient,
} from '../api/platform-client.js';

/** Props for the launch form. */
export interface SchemaLaunchFormProps {
  readonly manifest: Pick<DefinitionManifest, 'inputJsonSchema'>;
  readonly onSubmit: (input: Readonly<Record<string, unknown>>) => void;
}

/** Schema-driven launch form with associated field labels. */
export function SchemaLaunchForm({
  manifest,
  onSubmit,
}: SchemaLaunchFormProps): JSX.Element {
  const properties = manifest.inputJsonSchema.properties ?? {};
  const [value, setValue] = React.useState<Record<string, unknown>>({});
  return (
    <form
      aria-label="Launch workflow"
      onSubmit={event => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      {Object.entries(properties).map(([name, property]) => (
        <label key={name}>
          {name}
          <input
            name={name}
            type={property.type === 'boolean' ? 'checkbox' : property.type === 'number' ? 'number' : 'text'}
            required={manifest.inputJsonSchema.required?.includes(name)}
            onChange={event => setValue(current => ({
              ...current,
              [name]: property.type === 'boolean' ? event.target.checked : event.target.value,
            }))}
          />
        </label>
      ))}
      <button type="submit">Launch</button>
    </form>
  );
}

/** A human decision card shared by approval and clarification surfaces. */
export interface InteractionCardProps {
  readonly kind: 'approval' | 'clarification' | 'reauth';
  readonly title: string;
  readonly onResolve: () => void;
  readonly resolved?: boolean;
}

/** Renders an accessible action card for a pending interaction. */
export function InteractionCard({
  kind,
  title,
  onResolve,
  resolved = false,
}: InteractionCardProps): JSX.Element {
  return (
    <section aria-label={`${kind} action`} aria-live="polite">
      <h2>{title}</h2>
      <button type="button" onClick={onResolve} disabled={resolved}>
        {resolved ? 'Resolved' : kind === 'reauth' ? 'Re-authorize' : 'Resolve'}
      </button>
    </section>
  );
}

/** Props for the paginated runs list. */
export interface RunsListProps {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly nextCursor?: string;
  readonly onNext?: () => void | Promise<void>;
  readonly onSelect?: (runId: string) => void;
}

/** Accessible scope-bound runs list with keyset continuation. */
export function RunsList({
  items,
  nextCursor,
  onNext,
  onSelect,
}: RunsListProps): JSX.Element {
  return (
    <section aria-label="Runs">
      <table>
        <caption>Runs</caption>
        <thead><tr><th scope="col">Run</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {items.map(item => (
            <tr key={String(item['runId'])}>
              <td>
                {onSelect ? (
                  <button
                    type="button"
                    onClick={() => onSelect(String(item['runId']))}
                  >
                    {String(item['runId'])}
                  </button>
                ) : String(item['runId'])}
              </td>
              <td>{String(item['status'] ?? 'UNKNOWN')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && <button type="button" onClick={onNext}>Next page</button>}
    </section>
  );
}

/** Props for the usage summary. */
export interface UsageSummaryProps {
  readonly summary?: unknown;
}

/** Displays FinOps usage while preserving unknown measurements. */
export function UsageSummary({ summary }: UsageSummaryProps): JSX.Element {
  const record = (summary ?? {}) as Record<string, unknown>;
  return (
    <section aria-label="FinOps usage">
      <h2>Usage</h2>
      <span>{String(record['status'] ?? 'UNKNOWN')}</span>
    </section>
  );
}

/** Props for an operator fleet health panel. */
export interface FleetHealthProps {
  readonly health?: unknown;
}

/** Displays fleet health without claiming unknown sources are healthy. */
export function FleetHealth({ health }: FleetHealthProps): JSX.Element {
  const record = (health ?? {}) as Record<string, unknown>;
  return (
    <section aria-label="Operator fleet health">
      <h2>Fleet health</h2>
      <span>{String(record['status'] ?? 'unknown')}</span>
    </section>
  );
}

/** Pending approval or clarification decision shown by the connected controls. */
export interface PendingInteraction {
  readonly kind: 'approvals' | 'clarifications';
  readonly waitId: string;
  readonly title: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Props for the live operator and owner control surfaces. */
export interface ControlSurfacesProps {
  readonly client: PlatformClient;
  readonly runId?: string;
  readonly interactions?: readonly PendingInteraction[];
}

/** Connects operator, feedback, memory, and interaction controls to the API. */
export function ControlSurfaces({
  client,
  runId,
  interactions = [],
}: ControlSurfacesProps): JSX.Element {
  const [loading, setLoading] = React.useState(true);
  const [fleet, setFleet] = React.useState<Readonly<Record<string, unknown>>>();
  const [killSwitch, setKillSwitch] = React.useState<
    Readonly<Record<string, unknown>>
  >();
  const [memories, setMemories] = React.useState<
    readonly Readonly<Record<string, unknown>>[]
  >([]);
  const [error, setError] = React.useState<string>();
  const [resolved, setResolved] = React.useState<readonly string[]>([]);
  const [feedback, setFeedback] = React.useState<string>();
  const [newMemory, setNewMemory] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(undefined);
    const [fleetResult, policyResult, memoryResult] = await Promise.allSettled([
      client.getFleetHealth(),
      client.getKillSwitch(),
      client.listMemory(),
    ]);
    if (fleetResult.status === 'fulfilled') setFleet(fleetResult.value);
    if (policyResult.status === 'fulfilled') setKillSwitch(policyResult.value);
    if (memoryResult.status === 'fulfilled') setMemories(memoryResult.value.items);
    const failed = [fleetResult, policyResult, memoryResult].find(
      result => result.status === 'rejected',
    );
    if (failed?.status === 'rejected') {
      const reason = failed.reason as unknown;
      setError(
        reason instanceof PlatformApiError
          ? reason.message
          : 'Some control surfaces are unavailable.',
      );
    }
    setLoading(false);
  }, [client]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const toggleKillSwitch = async () => {
    try {
      const next = await client.setKillSwitch({
        enabled: killSwitch?.['killSwitchEnabled'] !== true,
        expectedVersion: Number(killSwitch?.['version'] ?? 0),
        reason: 'Backstage operator control-plane action',
      });
      setKillSwitch(next);
    } catch (caught) {
      setError(caught instanceof PlatformApiError
        ? caught.message
        : 'Unable to update kill switch.');
    }
  };

  return (
    <section aria-label="Platform controls">
      {loading && <p role="status">Loading control surfaces…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && fleet && <FleetHealth health={fleet} />}
      {!loading && killSwitch && (
        <section aria-label="Policy kill switch">
          <h2>Policy kill switch</h2>
          <p>
            {killSwitch['killSwitchEnabled'] === true ? 'Enabled' : 'Disabled'}
            {' '}at version {String(killSwitch['version'] ?? 0)}
          </p>
          <button type="button" onClick={() => void toggleKillSwitch()}>
            {killSwitch['killSwitchEnabled'] === true ? 'Disable' : 'Enable'} kill switch
          </button>
        </section>
      )}
      <section aria-label="Pending interactions">
        <h2>Pending interactions</h2>
        {interactions.length === 0 && <p>No pending interactions</p>}
        {interactions.map(interaction => (
          <InteractionCard
            key={interaction.waitId}
            kind={interaction.kind === 'approvals' ? 'approval' : 'clarification'}
            title={interaction.title}
            resolved={resolved.includes(interaction.waitId)}
            onResolve={() => {
              if (!runId) {
                setError('A run must be selected before settling an interaction.');
                return;
              }
              void client.resolveInteraction(
                runId,
                interaction.kind,
                interaction.waitId,
                interaction.payload,
              ).then(() => {
                setResolved(current => [...current, interaction.waitId]);
              }).catch(caught => {
                setError(caught instanceof PlatformApiError
                  ? caught.message
                  : 'Unable to settle interaction.');
              });
            }}
          />
        ))}
      </section>
      <section aria-label="Operator feedback">
        <h2>Feedback</h2>
        {!runId ? (
          <p>Select a run to submit feedback</p>
        ) : (
          <>
            {feedback && <p role="status">{feedback}</p>}
            {(['up', 'down'] as const).map(vote => (
              <button
                key={vote}
                type="button"
                onClick={() => {
                  void client.submitFeedback(runId, {
                    turnId: 'current',
                    vote,
                  }).then(() => setFeedback(`Feedback recorded: ${vote}`))
                    .catch(caught => setError(
                      caught instanceof PlatformApiError
                        ? caught.message
                        : 'Unable to submit feedback.',
                    ));
                }}
              >
                {vote === 'up' ? 'Thumbs up' : 'Thumbs down'}
              </button>
            ))}
          </>
        )}
      </section>
      <section aria-label="Memory management">
        <h2>Memory</h2>
        <form
          aria-label="Create memory"
          onSubmit={event => {
            event.preventDefault();
            const text = newMemory.trim();
            if (!text) return;
            void client.createMemory(crypto.randomUUID(), {
              type: 'Fact',
              text,
              sourceIds: runId ? [runId] : [],
            }).then(() => {
              setNewMemory('');
              return load();
            }).catch(caught => setError(
              caught instanceof PlatformApiError
                ? caught.message
                : 'Unable to create memory.',
            ));
          }}
        >
          <label>
            Memory text
            <textarea
              value={newMemory}
              onChange={event => setNewMemory(event.target.value)}
            />
          </label>
          <button type="submit" disabled={!newMemory.trim()}>Stage memory</button>
        </form>
        {memories.length === 0 ? (
          <p>No managed memories</p>
        ) : (
          <ul>
            {memories.map(memory => {
              const memoryId = String(memory['memoryId'] ?? memory['candidateId'] ?? '');
              return (
                <li key={memoryId || JSON.stringify(memory)}>
                  <span>{String(memory['text'] ?? memory['content'] ?? memoryId)}</span>
                  {memoryId && (
                    <button
                      type="button"
                      onClick={() => {
                        void client.deleteMemory(memoryId)
                          .then(load)
                          .catch(caught => setError(
                            caught instanceof PlatformApiError
                              ? caught.message
                              : 'Unable to delete memory.',
                          ));
                      }}
                    >
                      Delete
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}
