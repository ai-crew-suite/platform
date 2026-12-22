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
import {
  isLoopbackHost,
  parseSafeHttpUrl,
  utf8Length,
} from './validation.js';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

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

/** Stable sanitized failure category for generic external JSON transports. */
export type ExternalJsonHttpErrorCode =
  | 'EXTERNAL_HTTP_CONFIG_INVALID'
  | 'EXTERNAL_HTTP_REQUEST_ABORTED'
  | 'EXTERNAL_HTTP_REQUEST_TIMEOUT'
  | 'EXTERNAL_HTTP_RESPONSE_MALFORMED'
  | 'EXTERNAL_HTTP_RESPONSE_TOO_LARGE'
  | 'EXTERNAL_HTTP_UPSTREAM_UNAVAILABLE';

/** Sanitized failure raised by the generic external JSON transport. */
export class ExternalJsonHttpError extends Error {
  public constructor(
    public readonly code: ExternalJsonHttpErrorCode,
  ) {
    super(code);
    this.name = 'ExternalJsonHttpError';
  }
}

/** Resolves one operator-pinned hostname without exposing resolver internals. */
export type ExternalDnsResolutionPolicy = (
  hostname: string,
) => Promise<readonly string[]>;

/** Allows an operator to explicitly authorize a resolved non-public endpoint. */
export type ExternalResolvedAddressPolicy = (
  hostname: string,
  addresses: readonly string[],
) => boolean;

/** Configuration for exact, vendor-neutral external JSON endpoints. */
export interface ExternalJsonHttpClientConfig {
  readonly pinnedEndpoint?: string;
  readonly allowedEndpoints?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureLoopbackHttp?: boolean;
  readonly dnsResolutionPolicy?: ExternalDnsResolutionPolicy;
  readonly resolvedAddressPolicy?: ExternalResolvedAddressPolicy;
}

/** Closed method and input contract for one exact external JSON request. */
export interface ExternalJsonHttpRequest {
  readonly endpoint: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly bodyEncoding?: 'json' | 'form-urlencoded';
  readonly queryPolicy?: 'exact' | 'origin-only';
  readonly signal: AbortSignal;
}

/** Bounded JSON value returned by the external transport. */
export interface ExternalJsonHttpResponse {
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

interface ExternalValidatedConfig {
  readonly endpoints: ReadonlySet<string>;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureLoopbackHttp: boolean;
  readonly resolveDns: ExternalDnsResolutionPolicy;
  readonly allowAddresses: ExternalResolvedAddressPolicy;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_RESPONSE_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_SERVICE_TOKEN_BYTES = 16 * 1024;
const FORBIDDEN_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'transfer-encoding',
]);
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

function externalAbortError(timedOut: boolean): ExternalJsonHttpError {
  return new ExternalJsonHttpError(
    timedOut
      ? 'EXTERNAL_HTTP_REQUEST_TIMEOUT'
      : 'EXTERNAL_HTTP_REQUEST_ABORTED',
  );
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

async function readBoundedExternalBody(
  response: Response,
  maxResponseBytes: number,
): Promise<unknown> {
  try {
    return await readBoundedBody(response, maxResponseBytes);
  } catch (error) {
    if (
      error instanceof TokenBrokerClientError &&
      error.code === 'TOKEN_BROKER_RESPONSE_TOO_LARGE'
    ) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_RESPONSE_TOO_LARGE');
    }
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_RESPONSE_MALFORMED');
  }
}

async function defaultDnsResolution(
  hostname: string,
): Promise<readonly string[]> {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return Object.freeze(answers.map(answer => answer.address));
}

function denyAllPrivateAddresses(
  _hostname: string,
  _addresses: readonly string[],
): boolean {
  return false;
}

function ipv4Octets(address: string): readonly number[] | undefined {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some(part => !/^[0-9]+$/u.test(part))) {
    return undefined;
  }
  const result = parts.map(part => Number(part));
  return result.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
    ? result
    : undefined;
}

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = ipv4Octets(address);
    if (!octets) return true;
    const first = octets[0] ?? -1;
    const second = octets[1] ?? -1;
    return first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && (second === 0 || second === 168)) ||
      first >= 224;
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff') ||
      normalized.startsWith('::ffff:0:') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:169.254.');
  }
  return true;
}

function validateExternalEndpoint(
  input: string,
  allowInsecureLoopbackHttp: boolean,
  queryPolicy: 'exact' | 'origin-only',
): URL | undefined {
  const parsed = parseSafeHttpUrl(input, allowInsecureLoopbackHttp);
  if (!parsed) return undefined;
  if (queryPolicy === 'origin-only' && parsed.search.length > 0) {
    return undefined;
  }
  return parsed;
}

function validateExternalConfig(
  config: ExternalJsonHttpClientConfig,
): ExternalValidatedConfig {
  const hasPinned = config.pinnedEndpoint !== undefined;
  const hasAllowed = config.allowedEndpoints !== undefined;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes =
    config.maxResponseBytes ?? DEFAULT_RESPONSE_BYTES;
  if (
    hasPinned === hasAllowed ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS ||
    !Number.isInteger(timeoutMs) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > MAX_RESPONSE_BYTES ||
    !Number.isInteger(maxResponseBytes)
  ) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
  const endpointInputs = config.pinnedEndpoint === undefined
    ? config.allowedEndpoints ?? []
    : [config.pinnedEndpoint];
  if (endpointInputs.length === 0 || endpointInputs.length > 32) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
  const endpoints = new Set<string>();
  for (const endpoint of endpointInputs) {
    const parsed = validateExternalEndpoint(
      endpoint,
      config.allowInsecureLoopbackHttp === true,
      'exact',
    );
    if (!parsed || parsed.href !== endpoint) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
    }
    endpoints.add(endpoint);
  }
  return {
    endpoints,
    timeoutMs,
    maxResponseBytes,
    allowInsecureLoopbackHttp: config.allowInsecureLoopbackHttp === true,
    resolveDns: config.dnsResolutionPolicy ?? defaultDnsResolution,
    allowAddresses: config.resolvedAddressPolicy ?? denyAllPrivateAddresses,
    ...(config.fetchImpl === undefined ? {} : { fetchImpl: config.fetchImpl }),
  };
}

function externalHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Headers {
  const result = new Headers();
  if (!headers) return result;
  const entries = Object.entries(headers);
  if (entries.length > 32) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
  for (const [name, value] of entries) {
    if (
      name.trim() !== name ||
      value.trim() !== value ||
      /[\u0000-\u001f\u007f]/u.test(name + value) ||
      FORBIDDEN_HEADERS.has(name.toLowerCase())
    ) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
    }
    result.set(name, value);
  }
  return result;
}

async function validateResolvedEndpoint(
  endpoint: URL,
  config: ExternalValidatedConfig,
): Promise<void> {
  if (
    config.allowInsecureLoopbackHttp &&
    endpoint.protocol === 'http:' &&
    isLoopbackHost(endpoint.hostname)
  ) {
    return;
  }
  const hostname = endpoint.hostname.replace(/^\[/u, '').replace(/\]$/u, '');
  const first = await config.resolveDns(hostname);
  const second = await config.resolveDns(hostname);
  if (
    first.length === 0 ||
    second.length === 0 ||
    first.some(address => isIP(address) === 0) ||
    second.some(address => isIP(address) === 0)
  ) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
  const sortedFirst = [...first].sort();
  const sortedSecond = [...second].sort();
  if (
    sortedFirst.length !== sortedSecond.length ||
    sortedFirst.some((address, index) => address !== sortedSecond[index])
  ) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
  if (
    first.some(isPrivateAddress) &&
    !config.allowAddresses(hostname, Object.freeze([...first]))
  ) {
    throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
  }
}

/** Generic hardened JSON transport for external adapters with exact endpoints. */
export class ExternalJsonHttpClient {
  private readonly validated: ExternalValidatedConfig;

  public constructor(config: ExternalJsonHttpClientConfig) {
    this.validated = validateExternalConfig(config);
  }

  /** Executes one exact-pinned request with redirect and cancellation controls. */
  public async requestJson(
    request: ExternalJsonHttpRequest,
  ): Promise<ExternalJsonHttpResponse> {
    if (request.signal.aborted) {
      throw externalAbortError(false);
    }
    if (!this.validated.endpoints.has(request.endpoint)) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
    }
    const endpoint = validateExternalEndpoint(
      request.endpoint,
      this.validated.allowInsecureLoopbackHttp,
      request.queryPolicy ?? 'exact',
    );
    if (!endpoint || endpoint.href !== request.endpoint) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
    }
    if (
      (request.method === 'GET' && request.body !== undefined) ||
      (request.method !== 'GET' &&
        request.body === undefined) ||
      (
        request.bodyEncoding === 'form-urlencoded' &&
        typeof request.body !== 'string'
      )
    ) {
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_CONFIG_INVALID');
    }
    const headers = externalHeaders(request.headers);
    if (request.body !== undefined) {
      headers.set(
        'content-type',
        request.bodyEncoding === 'form-urlencoded'
          ? 'application/x-www-form-urlencoded'
          : 'application/json',
      );
    }
    await validateResolvedEndpoint(endpoint, this.validated);
    if (request.signal.aborted) {
      throw externalAbortError(false);
    }
    const controller = new AbortController();
    let timedOut = false;
    const callerAbort = () => controller.abort();
    request.signal.addEventListener('abort', callerAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.validated.timeoutMs);
    try {
      const response = this.validated.fetchImpl
        ? await this.validated.fetchImpl(endpoint, {
            method: request.method,
            redirect: 'error',
            headers,
            body: request.body === undefined
              ? undefined
              : request.bodyEncoding === 'form-urlencoded' &&
                  typeof request.body === 'string'
                ? request.body
                : JSON.stringify(request.body),
            signal: controller.signal,
          })
        : await fetch(endpoint, {
            method: request.method,
            redirect: 'error',
            headers,
            body: request.body === undefined
              ? undefined
              : request.bodyEncoding === 'form-urlencoded' &&
                  typeof request.body === 'string'
                ? request.body
                : JSON.stringify(request.body),
            signal: controller.signal,
          });
      return {
        status: response.status,
        value: await readBoundedExternalBody(
          response,
          this.validated.maxResponseBytes,
        ),
      };
    } catch (error) {
      if (controller.signal.aborted || request.signal.aborted) {
        throw externalAbortError(timedOut);
      }
      if (error instanceof ExternalJsonHttpError) throw error;
      throw new ExternalJsonHttpError('EXTERNAL_HTTP_UPSTREAM_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort', callerAbort);
    }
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
