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
import {
  getPlatformMessages,
  platformLanguageDirection,
  platformLanguageTag,
} from '../i18n/platform-messages.js';
import { CompliancePosture } from './CompliancePosture.js';
import {
  PromptContextAttachmentBar,
  promptContextSpecs,
  type PromptContextAttachment,
} from './PromptContextAttachmentBar.js';

/** Props for the launch form. */
export interface SchemaLaunchFormProps {
  readonly manifest: Pick<DefinitionManifest, 'inputJsonSchema'>;
  readonly onSubmit: (input: Readonly<Record<string, unknown>>) => void;
  /** BCP 47 display locale. */
  readonly locale?: string;
}

/** Schema-driven launch form with associated field labels. */
export function SchemaLaunchForm({
  manifest,
  onSubmit,
  locale,
}: SchemaLaunchFormProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const properties = manifest.inputJsonSchema.properties ?? {};
  const [value, setValue] = React.useState<Record<string, unknown>>({});
  return (
    <form
      aria-label={messages.launchWorkflow}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
      onSubmit={event => {
        event.preventDefault();
        onSubmit(value);
      }}
    >
      {Object.entries(properties).map(([name, property]) => (
        <label key={name}>
          <bdi>{name}</bdi>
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
      <button type="submit">{messages.launch}</button>
    </form>
  );
}

/** A human decision card shared by approval and clarification surfaces. */
export interface InteractionCardProps {
  readonly kind: 'approval' | 'clarification' | 'reauth';
  readonly title: string;
  readonly onResolve: () => void;
  readonly resolved?: boolean;
  /** BCP 47 display locale. */
  readonly locale?: string;
}

/** Renders an accessible action card for a pending interaction. */
export function InteractionCard({
  kind,
  title,
  onResolve,
  resolved = false,
  locale,
}: InteractionCardProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  return (
    <section
      aria-label={
        kind === 'approval'
          ? messages.approvalAction
          : kind === 'clarification'
            ? messages.clarificationAction
            : messages.reauthorizationAction
      }
      aria-live="polite"
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <h2><bdi>{title}</bdi></h2>
      <button type="button" onClick={onResolve} disabled={resolved}>
        {resolved
          ? messages.resolved
          : kind === 'reauth'
            ? messages.reauthorize
            : messages.resolve}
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
  /** BCP 47 display locale. */
  readonly locale?: string;
}

/** Accessible scope-bound runs list with keyset continuation. */
export function RunsList({
  items,
  nextCursor,
  onNext,
  onSelect,
  locale,
}: RunsListProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  return (
    <section
      aria-label={messages.runs}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <table>
        <caption>{messages.runs}</caption>
        <thead>
          <tr><th scope="col">{messages.run}</th><th scope="col">{messages.status}</th></tr>
        </thead>
        <tbody>
          {items.map(item => (
            <tr key={String(item['runId'])}>
              <td>
                {onSelect ? (
                  <button
                    type="button"
                    onClick={() => onSelect(String(item['runId']))}
                  >
                    <bdi>{String(item['runId'])}</bdi>
                  </button>
                ) : <bdi>{String(item['runId'])}</bdi>}
              </td>
              <td><bdi>{String(item['status'] ?? 'UNKNOWN')}</bdi></td>
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && (
        <button type="button" onClick={onNext}>{messages.nextPage}</button>
      )}
    </section>
  );
}

/** Props for the usage summary. */
export interface UsageSummaryProps {
  readonly summary?: unknown;
  /** BCP 47 display locale. */
  readonly locale?: string;
}

/** Displays FinOps usage while preserving unknown measurements. */
export function UsageSummary({
  summary,
  locale,
}: UsageSummaryProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const record = (summary ?? {}) as Record<string, unknown>;
  return (
    <section
      aria-label={messages.finopsUsage}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <h2>{messages.usage}</h2>
      <span><bdi>{String(record['status'] ?? 'UNKNOWN')}</bdi></span>
    </section>
  );
}

/** Props for an operator fleet health panel. */
export interface FleetHealthProps {
  readonly health?: unknown;
  /** BCP 47 display locale. */
  readonly locale?: string;
}

/** Displays fleet health without claiming unknown sources are healthy. */
export function FleetHealth({
  health,
  locale,
}: FleetHealthProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const record = (health ?? {}) as Record<string, unknown>;
  return (
    <section
      aria-label={messages.operatorFleetHealth}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      <h2>{messages.fleetHealth}</h2>
      <span><bdi>{String(record['status'] ?? 'unknown')}</bdi></span>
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

interface ClarificationInteractionCardProps {
  readonly client: PlatformClient;
  readonly interaction: PendingInteraction;
  readonly runId: string;
  readonly resolved: boolean;
  readonly onResolved: () => void;
  readonly onError: (message: string) => void;
}

function ClarificationInteractionCard({
  client,
  interaction,
  runId,
  resolved,
  onResolved,
  onError,
}: ClarificationInteractionCardProps): JSX.Element {
  const [answer, setAnswer] = React.useState('');
  const [attachments, setAttachments] = React.useState<
    readonly PromptContextAttachment[]
  >([]);
  const [submitting, setSubmitting] = React.useState(false);
  return (
    <form
      aria-label={`Clarification: ${interaction.title}`}
      onSubmit={event => {
        event.preventDefault();
        setSubmitting(true);
        void client.resolveInteraction(
          runId,
          'clarifications',
          interaction.waitId,
          {
            ...interaction.payload,
            answer,
            contextSources: promptContextSpecs(attachments),
          },
        ).then(onResolved).catch(caught => {
          onError(
            caught instanceof PlatformApiError
              ? caught.message
              : 'Unable to settle clarification.',
          );
        }).finally(() => setSubmitting(false));
      }}
    >
      <h2>{interaction.title}</h2>
      <label>
        Clarification response
        <textarea
          aria-label="Clarification response"
          value={answer}
          required
          onChange={event => setAnswer(event.target.value)}
        />
      </label>
      <PromptContextAttachmentBar
        client={client}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        text={answer}
        label="Clarification prompt context"
      />
      <button type="submit" disabled={resolved || submitting || !answer.trim()}>
        {resolved ? 'Resolved' : submitting ? 'Resolving' : 'Resolve'}
      </button>
    </form>
  );
}

/** Props for the live operator and owner control surfaces. */
export interface ControlSurfacesProps {
  readonly client: PlatformClient;
  readonly runId?: string;
  readonly interactions?: readonly PendingInteraction[];
  /** BCP 47 display locale; it never affects control requests or policy. */
  readonly locale?: string;
}

/** Connects operator, feedback, memory, and interaction controls to the API. */
export function ControlSurfaces({
  client,
  runId,
  interactions = [],
  locale,
}: ControlSurfacesProps): JSX.Element {
  const messages = getPlatformMessages(locale);
  const messagesRef = React.useRef(messages);
  messagesRef.current = messages;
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
          : messagesRef.current.controlsUnavailable,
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
        : messages.unableToUpdateKillSwitch);
    }
  };

  return (
    <section
      aria-label={messages.platformControls}
      dir={platformLanguageDirection(locale)}
      lang={platformLanguageTag(locale)}
    >
      {loading && <p role="status">{messages.loadingControls}</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && fleet && <FleetHealth health={fleet} locale={locale} />}
      {!loading && killSwitch && (
        <section aria-label={messages.policyKillSwitch}>
          <h2>{messages.policyKillSwitch}</h2>
          <p>
            {killSwitch['killSwitchEnabled'] === true
              ? messages.enabled
              : messages.disabled}
            {' '}{messages.version}{' '}
            <bdi>{String(killSwitch['version'] ?? 0)}</bdi>
          </p>
          <button type="button" onClick={() => void toggleKillSwitch()}>
            {killSwitch['killSwitchEnabled'] === true
              ? messages.disableKillSwitch
              : messages.enableKillSwitch}
          </button>
        </section>
      )}
      <section aria-label={messages.pendingInteractions}>
        <h2>{messages.pendingInteractions}</h2>
        {interactions.length === 0 && <p>{messages.noPendingInteractions}</p>}
        {interactions.map(interaction => {
          if (!runId) {
            return (
              <InteractionCard
                key={interaction.waitId}
                kind={interaction.kind === 'approvals'
                  ? 'approval'
                  : 'clarification'}
                title={interaction.title}
                locale={locale}
                resolved={false}
                onResolve={() => setError(messages.selectRunForInteraction)}
              />
            );
          }
          if (interaction.kind === 'clarifications') {
            return (
              <ClarificationInteractionCard
                key={interaction.waitId}
                client={client}
                interaction={interaction}
                runId={runId}
                resolved={resolved.includes(interaction.waitId)}
                onResolved={() => {
                  setResolved(current => [...current, interaction.waitId]);
                }}
                onError={setError}
              />
            );
          }
          return (
            <InteractionCard
              key={interaction.waitId}
              kind="approval"
              title={interaction.title}
              locale={locale}
              resolved={resolved.includes(interaction.waitId)}
              onResolve={() => {
                void client.resolveInteraction(
                  runId,
                  'approvals',
                  interaction.waitId,
                  interaction.payload,
                ).then(() => {
                  setResolved(current => [...current, interaction.waitId]);
                }).catch(caught => {
                  setError(caught instanceof PlatformApiError
                    ? caught.message
                    : messages.unableToSettleInteraction);
                });
              }}
            />
          );
        })}
      </section>
      <section aria-label={messages.operatorFeedback}>
        <h2>{messages.feedback}</h2>
        {!runId ? (
          <p>{messages.selectRunForFeedback}</p>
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
                  }).then(() => setFeedback(`${messages.feedbackRecorded}: ${vote}`))
                    .catch(caught => setError(
                      caught instanceof PlatformApiError
                        ? caught.message
                        : messages.unableToSubmitFeedback,
                    ));
                }}
              >
                {vote === 'up' ? messages.thumbsUp : messages.thumbsDown}
              </button>
            ))}
          </>
        )}
      </section>
      <section aria-label={messages.memoryManagement}>
        <h2>{messages.memory}</h2>
        <form
          aria-label={messages.createMemory}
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
                : messages.unableToCreateMemory,
            ));
          }}
        >
          <label>
            {messages.memoryText}
            <textarea
              value={newMemory}
              onChange={event => setNewMemory(event.target.value)}
            />
          </label>
          <button type="submit" disabled={!newMemory.trim()}>
            {messages.stageMemory}
          </button>
        </form>
        {memories.length === 0 ? (
          <p>{messages.noManagedMemories}</p>
        ) : (
          <ul>
            {memories.map(memory => {
              const memoryId = String(memory['memoryId'] ?? memory['candidateId'] ?? '');
              return (
                <li key={memoryId || JSON.stringify(memory)}>
                  <span>
                    <bdi>{String(memory['text'] ?? memory['content'] ?? memoryId)}</bdi>
                  </span>
                  {memoryId && (
                    <button
                      type="button"
                      onClick={() => {
                        void client.deleteMemory(memoryId)
                          .then(load)
                          .catch(caught => setError(
                            caught instanceof PlatformApiError
                              ? caught.message
                              : messages.unableToDeleteMemory,
                          ));
                      }}
                    >
                      {messages.delete}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <CompliancePosture locale={locale} />
    </section>
  );
}
