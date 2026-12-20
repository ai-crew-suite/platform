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
  configError,
  TokenBrokerClientError,
} from './errors.js';
import { parseSafeHttpUrl, utf8Length } from './validation.js';

/** Fixed P1 protocol routes accepted by the hardened HTTP helper. */
export type TokenBrokerP1Route =
  | '/internal/v1/tokens/exchange'
  | '/internal/v1/connections/lookup'
  | '/internal/v1/connections/verify-reauth'
  | '/internal/v1/connections/list'
  | '/internal/v1/connections/revoke'
  | '/internal/v1/oauth/exchange-callback';

/** Shared bounded HTTP configuration for all P1 transports. */
export interface HardenedHttpClientConfig {
  readonly baseUrl: string;
  readonly internalServiceToken: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureHttpInDev?: boolean;
}

/** Narrow JSON request accepted by the shared transport helper. */
export interface HardenedJsonRequest {
  readonly path: TokenBrokerP1Route;
  readonly method: 'POST';
  readonly body: unknown;
  readonly signal: AbortSignal;
}

/** Bounded JSON response whose runtime value remains unknown to transports. */
export interface HardenedJsonResponse {
  readonly status: number;
  readonly value: unknown;
}

interface ValidatedConfig {
  readonly baseUrl: URL;
  readonly internalServiceToken: string;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_RESPONSE_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_SERVICE_TOKEN_BYTES = 16 * 1024;
const P1_ROUTES: readonly TokenBrokerP1Route[] = [
  '/internal/v1/tokens/exchange',
  '/internal/v1/connections/lookup',
  '/internal/v1/connections/verify-reauth',
  '/internal/v1/connections/list',
  '/internal/v1/connections/revoke',
  '/internal/v1/oauth/exchange-callback',
];

function validateConfig(config: HardenedHttpClientConfig): ValidatedConfig {
  const baseUrl = parseSafeHttpUrl(
    config.baseUrl,
    config.allowInsecureHttpInDev === true,
    true,
  );
  const tokenBytes = utf8Length(config.internalServiceToken);
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes =
    config.maxResponseBytes ?? DEFAULT_RESPONSE_BYTES;
  if (
    !baseUrl ||
    config.internalServiceToken.trim().length === 0 ||
    tokenBytes > MAX_SERVICE_TOKEN_BYTES ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS ||
    !Number.isInteger(timeoutMs) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > MAX_RESPONSE_BYTES ||
    !Number.isInteger(maxResponseBytes)
  ) {
    throw configError();
  }
  return {
    baseUrl,
    internalServiceToken: config.internalServiceToken,
    timeoutMs,
    maxResponseBytes,
    ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
  };
}

function abortError(timedOut: boolean): TokenBrokerClientError {
  return timedOut
    ? new TokenBrokerClientError('TOKEN_BROKER_REQUEST_TIMEOUT')
    : new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
}

function malformedJsonError(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_MALFORMED');
}

async function readBoundedBody(
  response: Response,
  maxResponseBytes: number,
): Promise<unknown> {
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (
      !Number.isSafeInteger(parsedLength) ||
      parsedLength < 0 ||
      !/^[0-9]+$/u.test(declaredLength)
    ) {
      await response.body?.cancel();
      throw malformedJsonError();
    }
    if (parsedLength > maxResponseBytes) {
      await response.body?.cancel();
      throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_TOO_LARGE');
    }
  }
  const body = response.body;
  if (!body) {
    throw malformedJsonError();
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let byteCount = 0;
  let text = '';
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteCount += next.value.byteLength;
      if (byteCount > maxResponseBytes) {
        await reader.cancel();
        throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_TOO_LARGE');
      }
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // The original bounded-read failure remains authoritative.
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (text.length === 0) {
    throw malformedJsonError();
  }
  try {
    return JSON.parse(text);
  } catch {
    throw malformedJsonError();
  }
}

/** Framework-neutral, redirect-free, bounded outbound JSON client. */
export class HardenedHttpClient {
  private readonly validated: ValidatedConfig;

  public constructor(config: HardenedHttpClientConfig) {
    this.validated = validateConfig(config);
  }

  /** Posts JSON to one fixed P1 route with merged abort and timeout control. */
  public async requestJson(
    request: HardenedJsonRequest,
  ): Promise<HardenedJsonResponse> {
    if (!P1_ROUTES.includes(request.path)) {
      throw configError();
    }
    if (request.signal.aborted) {
      throw abortError(false);
    }
    const controller = new AbortController();
    let timedOut = false;
    const callerAbort = () => {
      controller.abort();
    };
    request.signal.addEventListener('abort', callerAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.validated.timeoutMs);
    const endpoint = new URL(request.path, this.validated.baseUrl);
    try {
      if (controller.signal.aborted) {
        throw abortError(timedOut);
      }
      const init = {
        method: request.method,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${this.validated.internalServiceToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(request.body),
        signal: controller.signal,
      } satisfies RequestInit;
      const response = this.validated.fetchImpl
        ? await this.validated.fetchImpl(endpoint, init)
        : await fetch(endpoint, init);
      try {
        const value = await readBoundedBody(
          response,
          this.validated.maxResponseBytes,
        );
        return { status: response.status, value };
      } catch (error) {
        if (
          response.status >= 500 &&
          error instanceof TokenBrokerClientError
        ) {
          return { status: response.status, value: null };
        }
        throw error;
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        request.signal.aborted
      ) {
        throw abortError(timedOut);
      }
      if (error instanceof TokenBrokerClientError) {
        throw error;
      }
      throw new TokenBrokerClientError(
        'TOKEN_BROKER_UPSTREAM_UNAVAILABLE',
      );
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', callerAbort);
    }
  }
}
