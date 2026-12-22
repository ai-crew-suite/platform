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
import type express from 'express';
import {
  KmsQueueSaturatedError,
  SanitizedBrokerError,
  UpstreamConcurrencyLimitedError,
  type BrokerClock,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  AuditLogSink,
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  appendBrokerPrincipalAudit,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';

export interface TokenBrokerRouteFailure {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
  readonly retryAfterSeconds?: number;
}

export class TokenBrokerRouteError extends Error {
  public constructor(
    public readonly status: number,
    public readonly body: Readonly<Record<string, unknown>>,
    public readonly retryAfterSeconds?: number,
  ) {
    super('TOKEN_BROKER_ROUTE_ERROR');
    this.name = 'TokenBrokerRouteError';
  }
}

export function invalidRouteRequest(code: string): TokenBrokerRouteError {
  return new TokenBrokerRouteError(400, { code });
}

export function unauthenticatedRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(401, { code: 'UNAUTHENTICATED' });
}

export function auditIntakeUnavailableRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(503, { code: 'AUDIT_INTAKE_UNAVAILABLE' });
}

export function adminCapacitySaturatedRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(
    503,
    { code: 'ADMIN_CAPACITY_SATURATED' },
    1,
  );
}

export function adminRateLimitedRouteError(
  retryAfterSeconds: number,
): TokenBrokerRouteError {
  if (
    !Number.isSafeInteger(retryAfterSeconds) ||
    retryAfterSeconds < 1 ||
    retryAfterSeconds > 300
  ) {
    throw new TypeError('Admin retry interval is invalid');
  }
  return new TokenBrokerRouteError(
    429,
    { code: 'ADMIN_RATE_LIMITED' },
    retryAfterSeconds,
  );
}

export function adminOperationInProgressRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(409, {
    code: 'ADMIN_OPERATION_IN_PROGRESS',
  });
}

export function breakGlassApprovalDeniedRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(403, {
    code: 'BREAK_GLASS_APPROVAL_DENIED',
  });
}

export function lifecycleDependencyUnavailableRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(503, {
    code: 'LIFECYCLE_DEPENDENCY_UNAVAILABLE',
  });
}

export function connectionUnavailableRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(404, {
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

export function oauthCallbackDeniedRouteError(): TokenBrokerRouteError {
  return new TokenBrokerRouteError(403, {
    status: 'denied',
    reason: 'oauth_callback_denied',
  });
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Maps route failures to closed, secret-free HTTP results. */
export function classifyTokenBrokerRouteFailure(
  error: unknown,
): TokenBrokerRouteFailure {
  if (error instanceof TokenBrokerRouteError) {
    return Object.freeze({
      status: error.status,
      body: error.body,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    });
  }
  if (error instanceof KmsQueueSaturatedError) {
    return Object.freeze({
      status: 503,
      body: Object.freeze({ code: 'KMS_QUEUE_SATURATED' }),
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  if (error instanceof UpstreamConcurrencyLimitedError) {
    return Object.freeze({
      status: 503,
      body: Object.freeze({ code: 'UPSTREAM_CAPACITY_SATURATED' }),
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  if (error instanceof SanitizedBrokerError) {
    return Object.freeze({
      status: 503,
      body: Object.freeze({ code: 'BROKER_OPERATION_UNAVAILABLE' }),
    });
  }
  if (
    record(error) &&
    (error['type'] === 'entity.too.large' || error['status'] === 413)
  ) {
    return Object.freeze({
      status: 413,
      body: Object.freeze({ code: 'REQUEST_TOO_LARGE' }),
    });
  }
  if (
    record(error) &&
    error['type'] === 'entity.parse.failed'
  ) {
    return Object.freeze({
      status: 400,
      body: Object.freeze({ code: 'INVALID_JSON' }),
    });
  }
  return Object.freeze({
    status: 500,
    body: Object.freeze({ code: 'INTERNAL_ERROR', errorRef: randomUUID() }),
  });
}

/** Waits on a monotonic source from the beginning of a denied route path. */
export async function waitForUniformDenialFloor(
  startedAtMs: number,
  floorMs: number,
  now: () => number = () => performance.now(),
): Promise<void> {
  if (
    !Number.isFinite(startedAtMs) ||
    !Number.isSafeInteger(floorMs) ||
    floorMs < 0 ||
    floorMs > 500
  ) {
    throw new TypeError('Uniform denial timer is invalid');
  }
  const remaining = floorMs - (now() - startedAtMs);
  if (remaining > 0) {
    await new Promise<void>(resolve => setTimeout(resolve, remaining));
  }
}

/** Records a uniform denial and applies the route-entry timing floor. */
export async function rejectConnectionUnavailable(options: {
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly operation: string;
  readonly startedAtMs: number;
  readonly floorMs: number;
}): Promise<never> {
  await appendBrokerPrincipalAudit({
    auditLogSink: options.auditLogSink,
    auditHmac: options.auditHmac,
    clock: options.clock,
    tenantRef: options.tenantRef,
    canonicalPrincipalRef: canonicalBrokerPrincipalRef(options.principal),
    eventType: 'token_broker.connection_unavailable',
    payload: { operation: options.operation },
  });
  await waitForUniformDenialFloor(options.startedAtMs, options.floorMs);
  throw connectionUnavailableRouteError();
}

/** Creates the final secret-free Express error mapper. */
export function createTokenBrokerErrorMiddleware(options: {
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
}): express.ErrorRequestHandler {
  return async (error, _request, response, _next) => {
    const classified = classifyTokenBrokerRouteFailure(error);
    if (classified.status === 500) {
      try {
        await appendBrokerPrincipalAudit({
          auditLogSink: options.auditLogSink,
          auditHmac: options.auditHmac,
          clock: options.clock,
          tenantRef: createTenantRef('token-broker:http-errors'),
          canonicalPrincipalRef: 'service:ai-crew-suite:token-broker',
          eventType: 'token_broker.route_failure',
          payload: {
            classification: 'unclassified_error',
            errorRef: classified.body['errorRef'],
          },
        });
      } catch {
        // Diagnostic intake must not turn a closed error response into a leak.
      }
    }
    if (classified.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', String(classified.retryAfterSeconds));
    }
    response.status(classified.status).json(classified.body);
  };
}
