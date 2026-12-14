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
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { PlatformError } from '@ai-crew-suite/workflow-core';

/** Canonical transport envelope used by HTTP and SSE control-plane responses. */
export interface PlatformErrorEnvelope {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly correlationId: string;
  readonly activeRunId?: string;
  readonly activeRevisionId?: string;
  readonly failedCheck?: string;
  readonly diagnostics?: readonly string[];
  readonly runStarted?: boolean;
}

const SAFE_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  INTERNAL_ERROR: 'The request could not be completed.',
  VALIDATION_FAILED: 'The request is invalid.',
  UNAUTHORIZED: 'Authentication is required.',
  FORBIDDEN: 'The requested action is forbidden.',
  NOT_FOUND: 'The requested resource was not found.',
  CONFLICT: 'The request conflicts with the current resource state.',
  SESSION_BUSY: 'The session already has an active run.',
  CURSOR_EXPIRED: 'The stream cursor has expired.',
  RATE_LIMITED: 'The request was rate limited.',
  QUOTA_EXCEEDED: 'The usage quota is exhausted.',
  FINOPS_BUDGET_EXCEEDED: 'The run budget is exhausted.',
  FINOPS_UNKNOWN_USAGE_LIMIT: 'The unknown-usage limit is exhausted.',
  FINOPS_CURRENCY_MISMATCH: 'The requested accounting currency is invalid.',
  APPROVAL_REQUIRED: 'Approval is required.',
  AWAITING_REAUTH: 'Reauthorization is required.',
  CLARIFICATION_REQUIRED: 'Clarification is required.',
  POLICY_DENIED: 'Policy denied the requested action.',
  ACCESS_REVOKED: 'Access has been revoked.',
  TENANT_MISMATCH: 'The resource is outside the verified tenant.',
  REVISION_UNAVAILABLE: 'The workflow revision is unavailable.',
  DISPATCH_OUTCOME_UNKNOWN: 'The dispatch outcome is being reconciled.',
  EFFECT_OUTCOME_UNKNOWN: 'The operation outcome is being reconciled.',
  DEPENDENCY_UNAVAILABLE: 'A required dependency is unavailable.',
  UPSTREAM_TIMEOUT: 'A required upstream dependency timed out.',
  UPSTREAM_UNAVAILABLE: 'A required upstream dependency is unavailable.',
  NO_ELIGIBLE_MODEL: 'No eligible model is available.',
  STRICT_MODEL_PIN_VIOLATION: 'The pinned model constraint was violated.',
  CONTEXT_LIMIT_IRREDUCIBLE: 'The context cannot be reduced further.',
  IDEMPOTENCY_CONFLICT: 'The idempotency key is bound to another request.',
  MISSING_PINNED_DEPENDENCY: 'A pinned dependency is unavailable.',
  CANCELLED: 'The request was cancelled.',
});

/** Builds a stable correlation identifier without trusting arbitrary header content. */
export function requestCorrelationId(request: Request): string {
  const candidate = request.header('x-correlation-id') ?? request.header('x-request-id');
  return candidate && /^[A-Za-z0-9._:-]{8,128}$/.test(candidate)
    ? candidate
    : randomUUID();
}

function statusFrom(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || !('status' in value)) {
    return undefined;
  }
  const candidate = Number((value as { status?: unknown }).status);
  return Number.isInteger(candidate) ? candidate : undefined;
}

/** Normalizes arbitrary failures into one secret-free registered platform failure. */
export function normalizePlatformError(error: unknown): PlatformError {
  if (error instanceof PlatformError) {
    return error;
  }
  const status = statusFrom(error);
  if (status === 400 || status === 422) return new PlatformError('VALIDATION_FAILED');
  if (status === 401) return new PlatformError('UNAUTHORIZED');
  if (status === 403) return new PlatformError('FORBIDDEN');
  if (status === 404) return new PlatformError('NOT_FOUND');
  if (status === 409) return new PlatformError('CONFLICT');
  if (status === 429) return new PlatformError('RATE_LIMITED');
  if (status === 413) return new PlatformError('VALIDATION_FAILED');
  if (status === 503 || status === 504) {
    return new PlatformError(status === 504 ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE');
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  if (
    /^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|080\d{2}|57P0[123])$/.test(code) ||
    code === '14' ||
    code === 'UNAVAILABLE'
  ) {
    return new PlatformError('UPSTREAM_UNAVAILABLE');
  }
  return new PlatformError('UPSTREAM_UNAVAILABLE');
}

/** Projects a normalized platform failure into the canonical HTTP/SSE envelope. */
export function platformErrorEnvelope(
  error: unknown,
  correlationId: string,
): {
  readonly httpStatus: number;
  readonly envelope: PlatformErrorEnvelope;
  readonly retryAfterSeconds?: number;
} {
  const normalized = normalizePlatformError(error);
  const retryAfterSeconds = normalized.retryAfterMs === undefined
    ? undefined
    : Math.max(1, Math.ceil(normalized.retryAfterMs / 1_000));
  const httpStatus =
    normalized.code === 'UPSTREAM_UNAVAILABLE' ||
    normalized.code === 'DEPENDENCY_UNAVAILABLE'
      ? 503
      : normalized.code === 'VALIDATION_FAILED' &&
          normalized.params['field'] === 'rawMedia'
        ? 400
      : normalized.httpStatus;
  return {
    httpStatus,
    envelope: {
      code: normalized.code,
      message: SAFE_MESSAGES[normalized.code] ?? SAFE_MESSAGES['INTERNAL_ERROR']!,
      retryable: normalized.disposition === 'retry' || normalized.disposition === 'failover',
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      correlationId,
      ...(typeof normalized.params['activeRunId'] === 'string'
        ? { activeRunId: normalized.params['activeRunId'] }
        : {}),
      ...(typeof normalized.params['activeRevisionId'] === 'string'
        ? { activeRevisionId: normalized.params['activeRevisionId'] }
        : {}),
      ...(typeof normalized.params['failedCheck'] === 'string'
        ? { failedCheck: normalized.params['failedCheck'] }
        : {}),
      ...(typeof normalized.params['diagnostics'] === 'string'
        ? {
            diagnostics: normalized.params['diagnostics']
              .split(',')
              .filter(Boolean),
          }
        : {}),
      ...(typeof normalized.params['runStarted'] === 'boolean'
        ? { runStarted: normalized.params['runStarted'] }
        : {}),
    },
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  };
}

/** Sends a canonical sanitized error response and `Retry-After` when applicable. */
export function sendPlatformError(response: Response, error: unknown): void {
  const projected = platformErrorEnvelope(
    error,
    response.locals['correlationId'] as string || randomUUID(),
  );
  if (projected.retryAfterSeconds !== undefined) {
    response.setHeader('Retry-After', projected.retryAfterSeconds.toString());
  }
  response.status(projected.httpStatus).json(projected.envelope);
}

/** Emits a canonical `run.error` event only from sanitized error metadata. */
export function writeSseRunError(response: Response, error: unknown): void {
  const projected = platformErrorEnvelope(
    error,
    response.locals['correlationId'] as string || randomUUID(),
  );
  response.write('event: run.error\n');
  response.write(`data: ${JSON.stringify({
    type: 'run.error',
    error: projected.envelope,
  })}\n\n`);
}

/** Central Express terminal handler for all asynchronous control-plane failures. */
export function platformErrorMiddleware(
  error: unknown,
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (response.headersSent) {
    if (!response.writableEnded) {
      writeSseRunError(response, error);
      response.end();
    }
    next();
    return;
  }
  sendPlatformError(response, error);
}

/** Adapts asynchronous Express 4 route handlers to centralized error middleware. */
export function wrapAsyncRouteHandlers(router: Router): void {
  interface RouteStackLayer {
    readonly route?: {
      readonly stack: Array<{ handle: RequestHandler }>;
    };
  }
  const stack = Reflect.get(router, 'stack');
  if (!Array.isArray(stack)) return;
  for (const candidate of stack as unknown[]) {
    const layer = candidate as RouteStackLayer;
    for (const routeLayer of layer.route?.stack ?? []) {
      const handler = routeLayer.handle;
      routeLayer.handle = (request, response, next) => {
        void Promise.resolve(handler(request, response, next)).catch(next);
      };
    }
  }
}
