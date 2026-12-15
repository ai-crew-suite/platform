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
  AssembledPromptContext,
  PromptContextRequest,
} from '@ai-crew-suite/plugin-prompt-context-common';

/** Dependencies for calling the prompt-context Backstage service. */
export interface PromptContextClientOptions {
  readonly baseUrl: string;
  readonly serviceToken: string;
  readonly fetch?: typeof globalThis.fetch;
}

/** HTTP failure returned by the prompt-context Backstage service. */
export class PromptContextHttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PromptContextHttpError';
  }
}

/** Typed worker-side client for server-authorized prompt-context assembly. */
export class PromptContextClient {
  private readonly baseUrl: string;
  private readonly fetch: typeof globalThis.fetch;

  /** Creates a client from an already validated service URL and token. */
  public constructor(private readonly options: PromptContextClientOptions) {
    const baseUrl = options.baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(baseUrl)) {
      throw new TypeError('Prompt-context base URL must use HTTP or HTTPS');
    }
    if (options.serviceToken.trim().length === 0) {
      throw new TypeError('Prompt-context service token is required');
    }
    this.baseUrl = baseUrl;
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  /** Assembles prompt context through the authoritative backend route. */
  public async assemble(
    request: PromptContextRequest,
  ): Promise<AssembledPromptContext> {
    const response = await this.fetch(
      `${this.baseUrl}/runs/${encodeURIComponent(request.runId)}/context/assemble`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.options.serviceToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          turnId: request.turnId,
          sources: request.sources,
          totalBudgetChars: request.totalBudgetChars,
          ...(request.requireCompleteEvidence === undefined
            ? {}
            : { requireCompleteEvidence: request.requireCompleteEvidence }),
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      throw new PromptContextHttpError(
        response.status,
        `Prompt-context backend request failed with status ${response.status}`,
      );
    }
    return await response.json() as AssembledPromptContext;
  }
}
