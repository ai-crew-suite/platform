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
import type {
  AgentStreamPart,
  DefinitionManifest,
  RunRecord,
} from '@ai-crew-suite/workflow-core';

/** Snapshot and dispatch state exposed by the run inspector API. */
export interface RunSnapshot {
  readonly run: RunRecord;
  readonly manifest?: DefinitionManifest;
  readonly status: RunRecord['temporalProjection']['status'];
  readonly terminalOutcome?: RunRecord['temporalProjection']['terminalOutcome'];
  readonly events: readonly AgentStreamPart[];
}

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

/** Typed Backstage discovery/fetch dependencies used by the platform client. */
export interface PlatformClientDependencies {
  readonly discoveryApi: {
    readonly getBaseUrl: (pluginId: string) => Promise<string>;
  };
  readonly fetchApi: {
    readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  };
}

/** Read-only run evidence capabilities for diagnostics and inspection consumers. */
export interface PlatformRunEvidenceReader {
  /** Reads the caller-authorized run snapshot through Backstage auth. */
  getRun(runId: string): Promise<RunSnapshot>;
  /** Reads the caller-authorized durable event stream from its cursor. */
  streamRunEvents(runId: string, lastEventId?: string): AsyncGenerator<AgentStreamPart>;
}

/** Typed HTTP and Server-Sent Events client for the platform plugin. */
export class PlatformClient {
  constructor(private readonly deps: PlatformClientDependencies) {}

  private async baseUrl(): Promise<string> {
    return await this.deps.discoveryApi.getBaseUrl('platform');
  }

  /** Admits a run and returns the stable server-issued run identity. */
  public async createRun(
    payload: Readonly<Record<string, unknown>>,
    idempotencyKey: string,
  ): Promise<RunAdmissionResponse> {
    const response = await this.deps.fetchApi.fetch(`${await this.baseUrl()}/runs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new PlatformApiError(response.status, await response.json());
    }
    return await response.json() as RunAdmissionResponse;
  }

  /** Lists authorized run summaries with a scope-bound keyset cursor. */
  public async listRuns(
    cursor?: string,
    limit = 25,
  ): Promise<RunPage> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs?${params.toString()}`,
    );
    if (!response.ok) throw new PlatformApiError(response.status, await response.json());
    return await response.json() as RunPage;
  }

  /** Reconciles uncertain dispatch outcome against Temporal Visibility. */
  public async reconcileRun(runId: string): Promise<Readonly<Record<string, unknown>>> {
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}/reconcile`,
    );
    if (!response.ok) throw new PlatformApiError(response.status, await response.json());
    return await response.json() as Readonly<Record<string, unknown>>;
  }

  /** Requests cancellation for an authorized run. */
  public async cancelRun(runId: string): Promise<Readonly<Record<string, unknown>>> {
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST' },
    );
    if (!response.ok) throw new PlatformApiError(response.status, await response.json());
    return await response.json() as Readonly<Record<string, unknown>>;
  }

  /** Resolves an approval or clarification wait with a server-enveloped decision. */
  public async resolveInteraction(
    runId: string,
    kind: 'approvals' | 'clarifications',
    waitId: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}/${kind}/${encodeURIComponent(waitId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    if (!response.ok) throw new PlatformApiError(response.status, await response.json());
    return await response.json() as Readonly<Record<string, unknown>>;
  }

  /** Reads authorized FinOps usage and preserves UNKNOWN measurements. */
  public async getUsage(runId: string): Promise<unknown> {
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/usage/runs/${encodeURIComponent(runId)}`,
    );
    if (!response.ok) throw new PlatformApiError(response.status, await response.json());
    return await response.json();
  }

  /** Reads an authorized run snapshot. */
  public async getRun(runId: string): Promise<RunSnapshot> {
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}`,
    );
    if (!response.ok) {
      throw new PlatformApiError(response.status, await response.json());
    }
    const run = await response.json() as RunRecord;
    return {
      run,
      status: run.temporalProjection.status,
      terminalOutcome: run.temporalProjection.terminalOutcome,
      events: [],
    };
  }

  /**
   * Streams durable events with Last-Event-ID replay and snapshot resync.
   *
   * @returns An async iterable of canonical SSE payload parts.
   */
  public async *streamRunEvents(
    runId: string,
    lastEventId?: string,
  ): AsyncGenerator<AgentStreamPart> {
    const headers: Record<string, string> = {};
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;
    const response = await this.deps.fetchApi.fetch(
      `${await this.baseUrl()}/runs/${encodeURIComponent(runId)}/events`,
      { headers },
    );
    if (!response.ok) {
      throw new PlatformApiError(response.status, await response.json());
    }
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.indexOf('\n\n');
      while (separator !== -1) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = frame
          .split('\n')
          .filter(line => line.startsWith('data: '))
          .map(line => line.slice(6))
          .join('\n');
        if (data) yield JSON.parse(data) as AgentStreamPart;
        separator = buffer.indexOf('\n\n');
      }
    }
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
    streamRunEvents: (runId: string, lastEventId?: string) =>
      client.streamRunEvents(runId, lastEventId),
  });
}

/** Typed HTTP error carrying a stable status and sanitized response payload. */
export class PlatformApiError extends Error {
  constructor(readonly status: number, readonly payload: unknown) {
    super(`Platform API request failed with HTTP ${status}`);
    this.name = 'PlatformApiError';
  }
}
