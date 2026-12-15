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
import type { Config } from '@backstage/config';
import type { Request, RequestHandler } from 'express';
import { PlatformError } from '@ai-crew-suite/workflow-core';
import type { ResolvedIngress } from './ingress.js';
import { principalId } from './ingress.js';

const DEFAULT_WINDOW_SECONDS = 60;
const DEFAULT_MAX_REQUESTS = 300;
const DEFAULT_MAX_BUCKETS = 10_000;

/** Validated per-replica request admission settings. */
export interface RateLimitConfig {
  readonly enabled: boolean;
  readonly windowSeconds: number;
  readonly maxRequests: number;
  readonly maxTenantRequests?: number;
  readonly maxBuckets: number;
}

/** Injectable sources for deterministic rate-limiter tests. */
export interface RateLimiterOptions extends RateLimitConfig {
  readonly now?: () => number;
}

interface TokenBucket {
  readonly tokens: number;
  readonly updatedAt: number;
  readonly capacity: number;
}

function positiveInteger(
  value: number | undefined,
  path: string,
  fallback: number,
  maximum?: number,
): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`${path} must be a positive integer`);
  }
  if (maximum !== undefined && resolved > maximum) {
    throw new Error(`${path} must be no greater than ${maximum}`);
  }
  return resolved;
}

/**
 * Reads and validates `aiCrewSuite.rateLimit`.
 *
 * Supplying both `maxRequests` and `windowSeconds` enables the guard unless
 * `enabled` is explicitly set.
 */
export function readRateLimitConfig(config: Config): RateLimitConfig {
  const section = config.getOptionalConfig('aiCrewSuite.rateLimit');
  if (!section) {
    return Object.freeze({
      enabled: false,
      windowSeconds: DEFAULT_WINDOW_SECONDS,
      maxRequests: DEFAULT_MAX_REQUESTS,
      maxBuckets: DEFAULT_MAX_BUCKETS,
    });
  }

  const configuredWindow = section.getOptionalNumber('windowSeconds');
  const configuredRequests = section.getOptionalNumber('maxRequests');
  const configuredTenantRequests = section.getOptionalNumber('maxTenantRequests');
  const configuredBuckets = section.getOptionalNumber('maxBuckets');
  const windowSeconds = positiveInteger(
    configuredWindow,
    'aiCrewSuite.rateLimit.windowSeconds',
    DEFAULT_WINDOW_SECONDS,
    3_600,
  );
  const maxRequests = positiveInteger(
    configuredRequests,
    'aiCrewSuite.rateLimit.maxRequests',
    DEFAULT_MAX_REQUESTS,
    100_000,
  );
  const maxTenantRequests = configuredTenantRequests === undefined
    ? undefined
    : positiveInteger(
        configuredTenantRequests,
        'aiCrewSuite.rateLimit.maxTenantRequests',
        configuredTenantRequests,
        1_000_000,
      );
  const maxBuckets = positiveInteger(
    configuredBuckets,
    'aiCrewSuite.rateLimit.maxBuckets',
    DEFAULT_MAX_BUCKETS,
    1_000_000,
  );

  return Object.freeze({
    enabled:
      section.getOptionalBoolean('enabled') ??
      (configuredRequests !== undefined && configuredWindow !== undefined),
    windowSeconds,
    maxRequests,
    ...(maxTenantRequests === undefined ? {} : { maxTenantRequests }),
    maxBuckets,
  });
}

/**
 * Bounded per-process token bucket limiter.
 *
 * Entries are scoped from server-verified tenant and principal references.
 * Callers must not construct keys from request headers or body fields.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(private readonly options: RateLimiterOptions) {
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowSeconds * 1_000;
    const sweepIntervalMs = Math.min(this.windowMs, 60_000);
    this.sweepTimer = setInterval(() => this.sweep(), sweepIntervalMs);
    this.sweepTimer.unref();
  }

  /** Number of currently retained principal and tenant buckets. */
  get size(): number {
    return this.buckets.size;
  }

  /** Consumes one principal and optional tenant token atomically. */
  consume(tenantId: string, principalIdValue: string): void {
    const now = this.now();
    const principalKey = `principal:${JSON.stringify([tenantId, principalIdValue])}`;
    const tenantKey = `tenant:${JSON.stringify([tenantId])}`;
    const principal = this.read(
      principalKey,
      now,
      this.options.maxRequests,
    );
    const tenant = this.options.maxTenantRequests === undefined
      ? undefined
      : this.read(
          tenantKey,
          now,
          this.options.maxTenantRequests,
        );
    const retryAfterMs = Math.max(
      this.retryAfter(principal),
      tenant === undefined ? 0 : this.retryAfter(tenant),
    );
    if (retryAfterMs > 0) {
      throw new PlatformError('RATE_LIMITED', { retryAfterMs });
    }

    this.write(principalKey, {
      ...principal,
      tokens: principal.tokens - 1,
    });
    if (tenant !== undefined) {
      this.write(tenantKey, {
        ...tenant,
        tokens: tenant.tokens - 1,
      });
    }
  }

  /** Removes the sweep timer; continued use is unsupported after disposal. */
  dispose(): void {
    clearInterval(this.sweepTimer);
    this.buckets.clear();
  }

  private read(key: string, now: number, capacity: number): TokenBucket {
    const existing = this.buckets.get(key);
    if (existing === undefined) {
      return { tokens: capacity, updatedAt: now, capacity };
    }
    const elapsedMs = Math.max(0, now - existing.updatedAt);
    const refilled = Math.min(
      capacity,
      existing.tokens + elapsedMs * capacity / this.windowMs,
    );
    return { tokens: refilled, updatedAt: now, capacity };
  }

  private retryAfter(bucket: TokenBucket): number {
    if (bucket.tokens >= 1) return 0;
    return Math.max(
      1_000,
      Math.ceil((1 - bucket.tokens) * this.windowMs / bucket.capacity),
    );
  }

  private write(key: string, bucket: TokenBucket): void {
    if (this.buckets.has(key)) {
      this.buckets.delete(key);
    }
    this.buckets.set(key, bucket);
    while (this.buckets.size > this.options.maxBuckets) {
      const oldest = this.buckets.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.buckets.delete(oldest);
    }
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt >= this.windowMs) {
        this.buckets.delete(key);
      }
    }
  }
}

/**
 * Creates Express middleware that keys admission by verified Backstage ingress.
 * Probe routes remain available even while the public API is rate limited.
 */
export function createRateLimitMiddleware(options: {
  readonly limiter: RateLimiter;
  readonly resolveIngress: (request: Request) => Promise<ResolvedIngress>;
  readonly excludedPaths?: readonly string[];
}): RequestHandler {
  const excludedPaths = new Set(options.excludedPaths ?? ['/readyz']);
  return (request, _response, next) => {
    if (excludedPaths.has(request.path)) {
      next();
      return;
    }
    void options.resolveIngress(request).then(ingress => {
      options.limiter.consume(ingress.tenantRef, principalId(ingress.principalRef));
      next();
    }).catch(next);
  };
}
