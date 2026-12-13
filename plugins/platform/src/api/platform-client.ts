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
  OWN10_ERROR_CODES,
  type AgentStreamPart,
  type DefinitionManifest,
  type RunRecord,
} from '@ai-crew-suite/workflow-core';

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

const ERROR_CODES = new Set<string>(OWN10_ERROR_CODES);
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
    return await this.deps.discoveryApi.getBaseUrl('platform');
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
    payload: Readonly<Record<string, unknown>>,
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
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    return await this.postJson(
      `/runs/${encodeURIComponent(runId)}/${kind}/${encodeURIComponent(waitId)}`,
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

  private async postJson(
    path: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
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
