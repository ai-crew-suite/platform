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
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { randomUUID } from 'node:crypto';
import type { BrokerClock } from '@ai-crew-suite/token-broker-runtime';
import {
  createAuditLogEntry,
  createTenantRef,
  type AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import {
  rememberVerifiedOperator,
  verifiedOperatorForRequest,
  type TokenBrokerBreakGlassAuthenticator,
} from './admin-auth.js';
import {
  brokerOperatorAuditEvidence,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  adminCapacitySaturatedRouteError,
  adminRateLimitedRouteError,
  unauthenticatedRouteError,
} from './route-errors.js';

/** Frozen process admission policy for all P8 admin mutation routes. */
export interface AdminRouteMiddlewareOptions {
  readonly authenticateOperator: TokenBrokerBreakGlassAuthenticator;
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly maximumConcurrentOperations: number;
  readonly rateLimitMaximum: number;
  readonly rateLimitWindowMs: number;
}

type PermitRelease = () => void;

const permits = new WeakMap<Request, PermitRelease>();

class AdmissionLimiter {
  private active = 0;

  public constructor(private readonly maximum: number) {}

  public acquire(): PermitRelease | undefined {
    if (this.active >= this.maximum) return undefined;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }
}

interface BucketResult {
  readonly admitted: boolean;
  readonly retryAfterSeconds: number;
}

class TokenBucket {
  private tokens: number;
  private refilledAtMs: number;

  public constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
    nowMs: number,
  ) {
    this.tokens = capacity;
    this.refilledAtMs = nowMs;
  }

  public inspect(nowMs: number): BucketResult {
    this.refill(nowMs);
    if (this.tokens < 1) {
      return {
        admitted: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((this.refilledAtMs + this.windowMs - nowMs) /
            1_000),
        ),
      };
    }
    return { admitted: true, retryAfterSeconds: 1 };
  }

  public consume(): void {
    if (this.tokens < 1) {
      throw new TypeError('Admin token bucket consumption is invalid');
    }
    this.tokens -= 1;
  }

  private refill(nowMs: number): void {
    const elapsed = nowMs - this.refilledAtMs;
    if (elapsed < this.windowMs) return;
    const windows = Math.floor(elapsed / this.windowMs);
    this.tokens = Math.min(
      this.capacity,
      this.tokens + windows * this.capacity,
    );
    this.refilledAtMs += windows * this.windowMs;
  }
}

function releasePermit(request: Request): void {
  const release = permits.get(request);
  if (release === undefined) return;
  permits.delete(request);
  release();
}

function validateOptions(options: AdminRouteMiddlewareOptions): void {
  if (
    !Number.isSafeInteger(options.maximumConcurrentOperations) ||
    options.maximumConcurrentOperations < 1 ||
    options.maximumConcurrentOperations > 16 ||
    !Number.isSafeInteger(options.rateLimitMaximum) ||
    options.rateLimitMaximum < 1 ||
    options.rateLimitMaximum > 120 ||
    !Number.isSafeInteger(options.rateLimitWindowMs) ||
    options.rateLimitWindowMs < 1_000 ||
    options.rateLimitWindowMs > 300_000
  ) {
    throw new TypeError('Admin route middleware policy is invalid');
  }
}

function operationName(request: Request): string {
  const suffix = request.path;
  if (suffix === '/credentials/revoke') return 'credentials.revoke';
  if (suffix === '/credentials/rewrap') return 'credentials.rewrap';
  if (suffix === '/credentials/service') return 'credentials.service';
  if (suffix.startsWith('/principals/') &&
      suffix.endsWith('/offboard')) return 'principals.offboard';
  if (suffix === '/credentials/sweep-idle') return 'credentials.sweep-idle';
  return 'admin.unknown';
}

async function auditRateLimit(
  options: AdminRouteMiddlewareOptions,
  operatorId: string,
  request: Request,
): Promise<void> {
  const evidence = brokerOperatorAuditEvidence(
    options.auditHmac,
    operatorId,
    operatorId,
  );
  const actor = Object.freeze({
    kind: 'service',
    servicePrincipalId: `hmac-sha256:${evidence.operatorHash}`,
  });
  await options.auditLogSink.append(createAuditLogEntry({
    tenantRef: createTenantRef('token-broker:admin'),
    eventId: randomUUID(),
    eventType: 'token_broker.admin_rate_limit',
    occurredAt: options.clock.now().toISOString(),
    actor,
    payload: {
      operation: operationName(request),
      operatorHash: evidence.operatorHash,
      auditHmacKeyVersion: evidence.auditHmacKeyVersion,
    },
  }));
}

function noStore(
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  response.setHeader('Cache-Control', 'no-store');
  next();
}

function requireJson(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (!request.is('application/json')) {
    response.status(415).json({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    return;
  }
  next();
}

/** Installs the common no-store, JSON, identity, capacity, and rate pipeline. */
export function createAdminRouteMiddleware(
  options: AdminRouteMiddlewareOptions,
): readonly RequestHandler[] {
  validateOptions(options);
  const limiter = new AdmissionLimiter(options.maximumConcurrentOperations);
  const globalBucket = new TokenBucket(
    options.rateLimitMaximum * options.maximumConcurrentOperations,
    options.rateLimitWindowMs,
    options.clock.now().getTime(),
  );
  const operatorBuckets = new Map<string, TokenBucket>();
  return Object.freeze([
    noStore,
    requireJson,
    express.json({ limit: '64kb', type: 'application/json' }),
    async (request, _response, next) => {
      try {
        const operator = await options.authenticateOperator(request);
        if (operator === undefined) {
          next(unauthenticatedRouteError());
          return;
        }
        rememberVerifiedOperator(request, operator);
        next();
      } catch (error) {
        next(error);
      }
    },
    (request, _response, next) => {
      const release = limiter.acquire();
      if (release === undefined) {
        next(adminCapacitySaturatedRouteError());
        return;
      }
      permits.set(request, release);
      request.once('aborted', () => releasePermit(request));
      _response.once('close', () => releasePermit(request));
      _response.once('error', () => releasePermit(request));
      next();
    },
    async (request, _response, next) => {
      const operator = verifiedOperatorForRequest(request);
      if (operator === undefined) {
        releasePermit(request);
        next(unauthenticatedRouteError());
        return;
      }
      const nowMs = options.clock.now().getTime();
      let operatorBucket = operatorBuckets.get(operator.operatorId);
      if (operatorBucket === undefined) {
        if (operatorBuckets.size >= 10_000) {
          releasePermit(request);
          next(adminRateLimitedRouteError(
            Math.max(1, Math.ceil(options.rateLimitWindowMs / 1_000)),
          ));
          return;
        }
        operatorBucket = new TokenBucket(
          options.rateLimitMaximum,
          options.rateLimitWindowMs,
          nowMs,
        );
        operatorBuckets.set(operator.operatorId, operatorBucket);
      }
      const operatorResult = operatorBucket.inspect(nowMs);
      const globalResult = globalBucket.inspect(nowMs);
      if (!operatorResult.admitted || !globalResult.admitted) {
        releasePermit(request);
        try {
          await auditRateLimit(options, operator.operatorId, request);
          next(adminRateLimitedRouteError(Math.max(
            operatorResult.retryAfterSeconds,
            globalResult.retryAfterSeconds,
          )));
        } catch (error) {
          next(error);
        }
        return;
      }
      operatorBucket.consume();
      globalBucket.consume();
      next();
    },
  ]);
}

/** Releases one process admission permit on every handler exit path. */
export async function withAdminRoutePermit(
  request: Request,
  handler: () => Promise<void>,
): Promise<void> {
  if (!permits.has(request)) {
    throw new TypeError('Admin route handler requires an admitted permit');
  }
  try {
    await handler();
  } finally {
    releasePermit(request);
  }
}
