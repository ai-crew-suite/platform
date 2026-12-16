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
  PLATFORM_ERROR_CODES,
  type AgentStreamPart,
  type DefinitionManifest,
  type PromptContextSourceSpec,
  type RunRecord,
} from '@ai-crew-suite/workflow-core';
import type {
  ContextSourceKind,
  MentionResult,
} from '@ai-crew-suite/plugin-prompt-context-common';

/** Canonical secret-free error payload returned by the platform backend. */
export interface PlatformErrorEnvelope {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly correlationId: string;
  readonly activeRunId?: string;
}

/** Snapshot and dispatch state exposed by the run inspector API. */
export interface RunSnapshot {
  readonly run: RunRecord;
  readonly manifest?: DefinitionManifest;
  readonly status: RunRecord['temporalProjection']['status'];
  readonly terminalOutcome?: RunRecord['temporalProjection']['terminalOutcome'];
  readonly events: readonly AgentStreamPart[];
}

/** A snapshot transition emitted after an expired cursor is resynchronized. */
export interface RunResyncEvent {
  readonly type: 'run.resync';
  readonly snapshot: RunSnapshot;
}

/** A sanitized typed failure emitted from an established SSE connection. */
export interface RunErrorEvent {
  readonly type: 'run.error';
  readonly error: PlatformErrorEnvelope;
}

/** Public event union produced by the reconnecting SSE client. */
export type PlatformRunStreamPart =
  | AgentStreamPart
  | RunResyncEvent
  | RunErrorEvent;

/** Admission response returned by POST /runs. */
export interface RunAdmissionResponse {
  readonly runId: string;
  readonly replayed: boolean;
  readonly status:
    | 'accepted_locally'
    | 'dispatch_confirmed'
    | 'dispatch_outcome_unknown';
  readonly message?: string;
}

/** Scope-bound keyset page of run summaries. */
export interface RunPage {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly nextCursor?: string;
}

/** Typed workflow discovery result, excluding handlers and graph code. */
export interface WorkflowDiscoveryItem {
  readonly definitionId: string;
  readonly revision: string;
  readonly manifestDigest: string;
  readonly inputJsonSchema: DefinitionManifest['inputJsonSchema'];
  readonly outputJsonSchema?: DefinitionManifest['outputJsonSchema'];
  readonly requiredCapabilities: readonly string[];
  readonly optionalCapabilities: readonly string[];
  readonly active: boolean;
  readonly readiness: 'ready' | 'degraded' | 'blocked';
  readonly workerReadiness: Readonly<Record<string, unknown>>;
  readonly capabilityReadiness: Readonly<Record<string, unknown>>;
  readonly ui: Readonly<Record<string, unknown>>;
}

/** Four-axis capability preflight result. */
export interface CapabilityPreflightResult {
  readonly definitionId: string;
  readonly revision: string;
  readonly manifestDigest: string;
  readonly status: 'ready' | 'degraded' | 'blocked';
  readonly policy: Readonly<Record<string, unknown>>;
  readonly credential: Readonly<Record<string, unknown>>;
  readonly worker: Readonly<Record<string, unknown>>;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly operation: Readonly<Record<string, unknown>>;
}

/** One durable source projection; revoked records are suppressed by the server. */
export interface RunSourceClientRecord {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly sourceKind:
    | 'catalog'
    | 'techdocs'
    | 'kubernetes'
    | 'artifact'
    | 'attachment'
    | 'external';
  readonly stage: 'available' | 'selected' | 'retrieved' | 'included' | 'cited';
  readonly state: 'excluded' | 'included';
  readonly exclusionReason: string | null;
  readonly omissionReason: string | null;
  readonly stageRevision: number;
}

/** Authoritative monotonic source stages returned for an authorized run. */
export interface RunSourcesResponse {
  readonly availableSources: readonly RunSourceClientRecord[];
  readonly selectedSources: readonly RunSourceClientRecord[];
  readonly retrievedSources: readonly RunSourceClientRecord[];
  readonly promptIncludedSources: readonly RunSourceClientRecord[];
  readonly citedSources: readonly RunSourceClientRecord[];
}

/** Optional metadata-only projection of grounding completeness for a displayed turn. */
export interface ContextProvenanceProjection {
  readonly retrievalDegradation?: 'none' | 'partial_degraded';
  readonly omissions?: readonly {
    readonly sourceId: string;
    readonly reason: string;
    readonly omittedRanges: readonly {
      readonly start: number;
      readonly end: number;
    }[];
  }[];
  readonly attachmentCompleteness?: {
    readonly complete: boolean;
    readonly expected: number;
    readonly loaded: number;
  };
}

/** Redacted suggestion with no target or execution authority. */
export interface FollowUpSuggestionResult {
  readonly id: string;
  readonly prompt: string;
  readonly kind?: string;
}

/** Availability-explicit follow-up suggestion result. */
export interface FollowUpSuggestionsResponse {
  readonly items: readonly FollowUpSuggestionResult[];
  readonly status: 'available' | 'budget_exhausted' | 'unavailable';
}

/** Metadata-only resolution for an authorized run or Backstage mention. */
export type ResolvedMention =
  | {
    readonly kind: 'run';
    readonly reference: string;
    readonly runId: string;
    readonly status: RunRecord['temporalProjection']['status'];
  }
  | (MentionResult & {
    readonly kind: ContextSourceKind;
    readonly reference: string;
  });

/** Voice capability posture without an audio delivery contract. */
export interface VoiceStatusResponse {
  readonly adapterAvailable: boolean;
  readonly supported: boolean;
  readonly state: 'ready' | 'disabled';
}

/** Metadata-only voice session projection. */
export interface VoiceSessionResponse {
  readonly voiceSessionId: string;
  readonly runId: string;
  readonly status: 'active' | 'paused' | 'ended' | 'revoked';
  readonly controlRevision: number;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/** Optimistic voice control command; `text` is accepted only for steering. */
export interface VoiceControlInput {
  readonly action: 'steer' | 'abort';
  readonly expectedRevision: number;
  readonly signalId: string;
  readonly text?: string;
}

/** Durable acknowledgement for an accepted voice control signal. */
export interface VoiceControlResponse {
  readonly voiceSessionId: string;
  readonly signalId: string;
  readonly signal: VoiceControlInput['action'];
  readonly status: 'recorded' | 'replayed';
  readonly controlRevision: number;
}

/** Relative deep-link-only notification projection. */
export interface NotificationSummary {
  readonly notificationId: string;
  readonly runId: string;
  readonly status: string;
  readonly route: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Notification opening result after live authorization. */
export interface OpenedNotification {
  readonly runId: string;
  readonly route: string;
}

/** Server-created in-app notification acknowledgement. */
export interface RunNotificationDispatch {
  readonly notificationId: string;
  readonly runId: string;
  readonly status: 'dispatched';
}

/** Caller-supplied CAS inputs for server-generated idle-session compaction. */
export interface SessionCompactionInput {
  readonly expectedCompactionRevision: number;
  readonly coveredThroughEventSeq: number;
  readonly checkpointId?: string;
  readonly branch?: string;
  readonly entityRef?: string;
  readonly channel?: string;
  readonly threadId?: string;
  readonly sessionId?: string;
}

/** Server-generated summary checkpoint acknowledgement. */
export interface SessionCompactionResponse {
  readonly checkpointId: string;
  readonly status: 'compacted';
  readonly coveredThroughEventSeq: number;
  readonly compactionRevision: number;
}

/** Readiness and regulated-deployment design posture exposed at `/readyz`. */
export interface PlatformMetadata {
  readonly status: 'ready';
  readonly critical: {
    readonly database: 'ready';
    readonly temporal: 'ready';
    readonly policy: 'ready';
  };
  readonly optional: {
    readonly provider: 'degraded_optional';
    readonly collector: 'degraded_optional';
  };
  readonly compliancePosture: 'Designed-For Regulated Deployments';
  readonly complianceDisclaimer:
    'Design posture only; this service is not a certification or compliance attestation.';
}

/** Typed Backstage discovery/fetch dependencies used by the platform client. */
export interface PlatformClientDependencies {
  readonly discoveryApi: {
    readonly getBaseUrl: (pluginId: string) => Promise<string>;
  };
  readonly fetchApi: {
    readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  };
}

/** Options for live stream consumption. */
export interface RunEventStreamOptions {
  /** Cancels pending reconnect waits and response reads. */
  readonly signal?: AbortSignal;
  /** Initial and maximum reconnect delay in milliseconds. */
  readonly reconnectDelayMs?: number;
}

/** Read-only run evidence capabilities for diagnostics and inspection consumers. */
export interface PlatformRunEvidenceReader {
  /** Reads the caller-authorized run snapshot through Backstage auth. */
  getRun(runId: string): Promise<RunSnapshot>;
  /** Reads durable events and reconnects from the latest durable cursor. */
  streamRunEvents(
    runId: string,
    lastEventId?: string,
    options?: RunEventStreamOptions,
  ): AsyncGenerator<PlatformRunStreamPart>;
}

const ERROR_CODES = new Set<string>(PLATFORM_ERROR_CODES);
const SAFE_ERROR_MESSAGE = 'The request could not be completed. Please try again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fallbackEnvelope(
  response: Response,
): PlatformErrorEnvelope {
  const retryAfter = Number(response.headers.get('Retry-After'));
  return {
    code: response.status >= 500 ? 'UPSTREAM_UNAVAILABLE' : 'INTERNAL_ERROR',
    message: SAFE_ERROR_MESSAGE,
    retryable: response.status === 429 || response.status >= 500,
    ...(Number.isFinite(retryAfter) && retryAfter > 0
      ? { retryAfterSeconds: retryAfter }
      : {}),
    correlationId: 'unavailable',
  };
}

/** Validates and sanitizes one canonical platform error envelope. */
export function parsePlatformErrorEnvelope(
  value: unknown,
  fallback: PlatformErrorEnvelope,
): PlatformErrorEnvelope {
  if (!isRecord(value)) return fallback;
  if (
    typeof value['code'] !== 'string' ||
    !ERROR_CODES.has(value['code']) ||
    typeof value['message'] !== 'string' ||
    value['message'].length > 1_024 ||
    typeof value['retryable'] !== 'boolean' ||
    typeof value['correlationId'] !== 'string' ||
    value['correlationId'].length < 1 ||
    value['correlationId'].length > 256 ||
    (
      value['retryAfterSeconds'] !== undefined &&
      (
        typeof value['retryAfterSeconds'] !== 'number' ||
        !Number.isFinite(value['retryAfterSeconds']) ||
        value['retryAfterSeconds'] < 0
      )
    ) ||
    (
      value['activeRunId'] !== undefined &&
      typeof value['activeRunId'] !== 'string'
    )
  ) {
    return fallback;
  }
  return {
    code: value['code'],
    message: value['message'],
    retryable: value['retryable'],
    correlationId: value['correlationId'],
    ...(value['retryAfterSeconds'] === undefined
      ? {}
      : { retryAfterSeconds: value['retryAfterSeconds'] }),
    ...(value['activeRunId'] === undefined
      ? {}
      : { activeRunId: value['activeRunId'] }),
  };
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timeout);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Typed HTTP and reconnecting Server-Sent Events client for the platform plugin. */
export class PlatformClient {
  constructor(private readonly deps: PlatformClientDependencies) {}

  private async baseUrl(): Promise<string> {
    return await this.deps.discoveryApi.getBaseUrl('ai-crew-suite');
  }

  private async parseError(response: Response): Promise<PlatformApiError> {
    const fallback = fallbackEnvelope(response);
    let parsed: unknown;
    try {
      const text = await response.text();
      parsed = text ? JSON.parse(text) as unknown : undefined;
    } catch {
      parsed = undefined;
    }
    return new PlatformApiError(
      response.status,
      parsePlatformErrorEnvelope(parsed, fallback),
    );
  }

  private async request<T>(
    path: string,
    init?: RequestInit,
  ): Promise<T> {
    const response = init === undefined
      ? await this.deps.fetchApi.fetch(`${await this.baseUrl()}${path}`)
      : await this.deps.fetchApi.fetch(`${await this.baseUrl()}${path}`, init);
    if (!response.ok) throw await this.parseError(response);
    return await response.json() as T;
  }

  /** Admits a run and returns the stable server-issued run identity. */
  public async createRun(
    payload: Readonly<Record<string, unknown>> & {
      readonly contextSources?: readonly PromptContextSourceSpec[];
    },
    idempotencyKey: string,
  ): Promise<RunAdmissionResponse> {
    return await this.request<RunAdmissionResponse>('/runs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
  }

  /** Lists caller-permitted workflows and launch readiness. */
  public async discoverWorkflows(): Promise<{
    readonly items: readonly WorkflowDiscoveryItem[];
  }> {
    return await this.request('/workflows');
  }

  /** Checks policy, credential, worker and pinned-schema readiness. */
  public async preflight(
    payload: Readonly<Record<string, unknown>>,
  ): Promise<CapabilityPreflightResult> {
    return await this.request('/preflight', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  /** Lists authorized run summaries with a scope-bound keyset cursor. */
  public async listRuns(cursor?: string, limit = 25): Promise<RunPage> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return await this.request(`/runs?${params.toString()}`);
  }

  /** Reconciles uncertain dispatch outcome against Temporal Visibility. */
  public async reconcileRun(runId: string): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(
      `/runs/${encodeURIComponent(runId)}/reconcile`,
    );
  }

  /** Requests cancellation for an authorized run. */
  public async cancelRun(runId: string): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(
      `/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' },
    );
  }

  /** Requests a governed retry, resume, or reconciliation for a run. */
  public async recoverRun(
    runId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/runs/${encodeURIComponent(runId)}/recover`,
      payload,
    );
  }

  /** Resolves an approval or clarification wait with a server-enveloped decision. */
  public async resolveInteraction(
    runId: string,
    kind: 'approvals' | 'clarifications',
    waitId: string,
    payload: Readonly<Record<string, unknown>> & {
      readonly contextSources?: readonly PromptContextSourceSpec[];
    },
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/runs/${encodeURIComponent(runId)}/${kind}/${encodeURIComponent(waitId)}`,
      payload,
    );
  }

  /** Queues one caller-authorized follow-up with optional prompt context. */
  public async submitFollowUp(
    sessionId: string,
    payload: Readonly<Record<string, unknown>> & {
      readonly contextSources?: readonly PromptContextSourceSpec[];
    },
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/sessions/${encodeURIComponent(sessionId)}/follow-ups`,
      payload,
    );
  }

  /** Reads immutable effective policy/model/workflow provenance for a run. */
  public async getEffectiveConfig(
    runId: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(
      `/runs/${encodeURIComponent(runId)}/effective-config`,
    );
  }

  /** Reads the durable goal revision and reconciliation timeline. */
  public async getRunGoals(
    runId: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(`/runs/${encodeURIComponent(runId)}/goals`);
  }

  /** Reads authoritative source lineage and exclusions for one authorized run. */
  public async getRunSources(runId: string): Promise<RunSourcesResponse> {
    return await this.request(`/runs/${encodeURIComponent(runId)}/sources`);
  }

  /** Reads availability-explicit, prompt-only follow-up suggestions. */
  public async getFollowUpSuggestions(
    runId: string,
  ): Promise<FollowUpSuggestionsResponse> {
    return await this.request(
      `/runs/${encodeURIComponent(runId)}/follow-up-suggestions`,
    );
  }

  /** Resolves a caller-authorized mention while preserving 404 anti-probing errors. */
  public async resolveMention(
    reference: string,
  ): Promise<ResolvedMention | undefined> {
    const baseUrl = await this.deps.discoveryApi.getBaseUrl('prompt-context');
    const params = new URLSearchParams({ reference });
    const response = await this.deps.fetchApi.fetch(
      `${baseUrl}/mentions/resolve?${params.toString()}`,
    );
    if (!response.ok) throw await this.parseError(response);
    return await response.json() as ResolvedMention;
  }

  /** Reads whether metadata-only voice control is currently available. */
  public async getVoiceStatus(): Promise<VoiceStatusResponse> {
    return await this.request('/voice/status');
  }

  /** Creates a metadata-only voice session; raw audio is never part of the contract. */
  public async createVoiceSession(
    runId: string,
    metadata: Readonly<Record<string, unknown>> = {},
  ): Promise<VoiceSessionResponse> {
    return await this.postJson<VoiceSessionResponse>('/voice/sessions', {
      runId,
      metadata,
    });
  }

  /** Applies an optimistic metadata-only voice control action. */
  public async controlVoiceSession(
    sessionId: string,
    input: VoiceControlInput,
  ): Promise<VoiceControlResponse> {
    return await this.postJson<VoiceControlResponse>(
      `/voice/sessions/${encodeURIComponent(sessionId)}/control`,
      input,
    );
  }

  /** Lists caller-authorized in-app notifications with relative deep links only. */
  public async listNotifications(): Promise<{
    readonly items: readonly NotificationSummary[];
  }> {
    return await this.request('/notifications');
  }

  /** Opens one authorized notification and returns its relative deep link. */
  public async openNotification(notificationId: string): Promise<OpenedNotification> {
    return await this.request(
      `/notifications/${encodeURIComponent(notificationId)}/open`,
    );
  }

  /** Dispatches the server-defined in-app deep link for an authorized run. */
  public async dispatchRunNotification(
    runId: string,
  ): Promise<RunNotificationDispatch> {
    return await this.postJson<RunNotificationDispatch>(
      `/runs/${encodeURIComponent(runId)}/notifications`,
      {},
    );
  }

  /** Requests server-generated compaction using caller-provided CAS inputs only. */
  public async compactSession(
    sessionId: string,
    payload: SessionCompactionInput,
  ): Promise<SessionCompactionResponse> {
    return await this.postJson<SessionCompactionResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/compact`,
      payload,
    );
  }

  /** Reads public platform readiness metadata without duplicating transport logic. */
  public async getPlatformMetadata(): Promise<PlatformMetadata> {
    return await this.request('/readyz');
  }

  /** Reads the same canonical readiness response exposed by the backend. */
  public async getReadiness(): Promise<PlatformMetadata> {
    return await this.request('/readyz');
  }

  /** Reads authorized schedules owned by the caller. */
  public async listSchedules(): Promise<{
    readonly items: readonly Readonly<Record<string, unknown>>[];
  }> {
    return await this.request('/schedules');
  }

  /** Creates an authorized schedule bound to an immutable workflow revision. */
  public async createSchedule(
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson('/schedules', payload);
  }

  /** Pauses, resumes, triggers, or deletes one owned schedule. */
  public async controlSchedule(
    scheduleId: string,
    action: 'pause' | 'resume' | 'trigger' | 'delete',
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(
      `/schedules/${encodeURIComponent(scheduleId)}/${action}`,
      { method: 'POST' },
    );
  }

  /** Reads authorized FinOps usage and preserves UNKNOWN measurements. */
  public async getUsage(runId: string): Promise<unknown> {
    return await this.request(
      `/usage/runs/${encodeURIComponent(runId)}`,
    );
  }

  /** Reads the caller's governed memory records. */
  public async listMemory(query = ''): Promise<{
    readonly items: readonly Readonly<Record<string, unknown>>[];
  }> {
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    return await this.request(`/memory?${params.toString()}`);
  }

  /** Creates or stages one governed memory candidate. */
  public async createMemory(
    memoryId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/memory/${encodeURIComponent(memoryId)}`,
      payload,
    );
  }

  /** Updates one memory with an expected revision. */
  public async updateMemory(
    memoryId: string,
    expectedRevision: number,
    text: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/memory/${encodeURIComponent(memoryId)}`,
      { expectedRevision, text },
    );
  }

  /** Erases or initiates erasure of one governed memory record. */
  public async deleteMemory(
    memoryId: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.request(`/memory/${encodeURIComponent(memoryId)}`, {
      method: 'DELETE',
    });
  }

  /** Persists one run-linked thumbs-up or thumbs-down feedback vote. */
  public async submitFeedback(
    runId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/runs/${encodeURIComponent(runId)}/feedback`,
      payload,
    );
  }

  /** Reads the persisted administrative kill-switch projection. */
  public async getKillSwitch(): Promise<Readonly<Record<string, unknown>>> {
    return await this.request('/policy/kill-switch');
  }

  /** Applies an audited optimistic kill-switch mutation. */
  public async setKillSwitch(
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson('/policy/kill-switch', payload);
  }

  /** Reads live PostgreSQL and Temporal fleet health. */
  public async getFleetHealth(): Promise<Readonly<Record<string, unknown>>> {
    return await this.request('/fleet/health');
  }

  /** Reads an authorized run snapshot. */
  public async getRun(runId: string): Promise<RunSnapshot> {
    const run = await this.request<RunRecord>(
      `/runs/${encodeURIComponent(runId)}`,
    );
    return {
      run,
      status: run.temporalProjection.status,
      terminalOutcome: run.temporalProjection.terminalOutcome,
      events: [],
    };
  }

  /**
   * Streams durable events with Last-Event-ID reconnect and `410` snapshot resync.
   *
   * A clean close without a terminal event is treated as a disconnect rather
   * than completion, preserving durable replay across replicas.
   */
  public async *streamRunEvents(
    runId: string,
    lastEventId?: string,
    options: RunEventStreamOptions = {},
  ): AsyncGenerator<PlatformRunStreamPart> {
    let cursor = lastEventId;
    const initialDelay = Math.min(
      5_000,
      Math.max(50, options.reconnectDelayMs ?? 250),
    );
    let reconnectDelay = initialDelay;
    while (!options.signal?.aborted) {
      const headers: Record<string, string> = {};
      if (cursor) headers['Last-Event-ID'] = cursor;
      const response = await this.deps.fetchApi.fetch(
        `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}/events`,
        { headers, ...(options.signal ? { signal: options.signal } : {}) },
      );
      if (response.status === 410) {
        await this.parseError(response);
        const snapshot = await this.getRun(runId);
        yield { type: 'run.resync', snapshot };
        cursor = undefined;
        reconnectDelay = initialDelay;
        continue;
      }
      if (!response.ok) throw await this.parseError(response);
      if (!response.body) return;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let terminal = false;
      while (!terminal) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let separator = buffer.indexOf('\n\n');
        while (separator !== -1 && !terminal) {
          const frame = buffer.slice(0, separator).replaceAll('\r', '');
          buffer = buffer.slice(separator + 2);
          separator = buffer.indexOf('\n\n');
          const id = frame
            .split('\n')
            .find(line => line.startsWith('id: '))
            ?.slice(4);
          if (id) cursor = id;
          const data = frame
            .split('\n')
            .filter(line => line.startsWith('data: '))
            .map(line => line.slice(6))
            .join('\n');
          if (!data) continue;
          const parsed = JSON.parse(data) as PlatformRunStreamPart;
          yield parsed;
          terminal =
            parsed.type === 'run.completed' ||
            parsed.type === 'run.failed' ||
            parsed.type === 'run.cancelled' ||
            parsed.type === 'run.terminal' ||
            parsed.type === 'run.error';
        }
      }
      if (terminal || options.signal?.aborted) return;
      await abortableDelay(reconnectDelay, options.signal);
      reconnectDelay = Math.min(5_000, reconnectDelay * 2);
    }
  }

  private async postJson<T = Readonly<Record<string, unknown>>>(
    path: string,
    payload: object,
  ): Promise<T> {
    return await this.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }
}

/**
 * Narrows a platform client to authorized reads for diagnostic evidence.
 * The server still enforces tenant and principal scope on each request.
 */
export function createPlatformRunEvidenceReader(
  client: PlatformClient,
): PlatformRunEvidenceReader {
  return Object.freeze({
    getRun: (runId: string) => client.getRun(runId),
    streamRunEvents: (
      runId: string,
      lastEventId?: string,
      options?: RunEventStreamOptions,
    ) => client.streamRunEvents(runId, lastEventId, options),
  });
}

/** Typed HTTP error carrying a stable status and canonical safe payload. */
export class PlatformApiError extends Error {
  constructor(
    readonly status: number,
    readonly payload: PlatformErrorEnvelope,
  ) {
    super(payload.message);
    this.name = 'PlatformApiError';
  }

  /** Canonical machine code for localized presentation and control flow. */
  get code(): string {
    return this.payload.code;
  }

  /** Whether the server permits retrying the failed operation. */
  get retryable(): boolean {
    return this.payload.retryable;
  }
}
