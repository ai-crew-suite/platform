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
import { ConfigReader } from '@backstage/config';
import { PlatformError } from '@ai-crew-suite/workflow-core';
import { describe, expect, it } from 'vitest';
import { RateLimiter, readRateLimitConfig } from '../rate-limit.js';

describe('readRateLimitConfig', () => {
  it('uses defaults and only auto-enables a complete configured window', () => {
    expect(readRateLimitConfig(new ConfigReader({}))).toEqual({
      enabled: false,
      windowSeconds: 60,
      maxRequests: 300,
      maxBuckets: 10_000,
    });
    expect(readRateLimitConfig(new ConfigReader({
      aiCrewSuite: {
        rateLimit: {
          windowSeconds: 10,
          maxRequests: 20,
        },
      },
    })).enabled).toBe(true);
    expect(readRateLimitConfig(new ConfigReader({
      aiCrewSuite: {
        rateLimit: {
          enabled: false,
          windowSeconds: 10,
          maxRequests: 20,
        },
      },
    })).enabled).toBe(false);
  });

  it.each([
    ['windowSeconds', 0],
    ['windowSeconds', 1.5],
    ['maxRequests', -1],
    ['maxTenantRequests', 0],
    ['maxBuckets', 0],
  ])('rejects invalid %s', (key, value) => {
    const config = new ConfigReader({
      aiCrewSuite: {
        rateLimit: { [key]: value },
      },
    });
    expect(() => readRateLimitConfig(config)).toThrow('positive integer');
  });
});

describe('RateLimiter', () => {
  const create = (
    overrides: Partial<ConstructorParameters<typeof RateLimiter>[0]> = {},
  ): RateLimiter => new RateLimiter({
    enabled: true,
    windowSeconds: 60,
    maxRequests: 2,
    maxBuckets: 10,
    ...overrides,
  });

  it('admits requests through the limit and rejects the next request', () => {
    const limiter = create();
    try {
      limiter.consume('tenant-a', 'user:alice');
      limiter.consume('tenant-a', 'user:alice');
      expect(() => limiter.consume('tenant-a', 'user:alice')).toThrow(
        expect.objectContaining({
          code: 'RATE_LIMITED',
          retryAfterMs: expect.any(Number),
        }) as unknown as PlatformError,
      );
    } finally {
      limiter.dispose();
    }
  });

  it('refills after a complete window with an injectable clock', () => {
    let now = 0;
    const limiter = create({ now: () => now, windowSeconds: 2 });
    try {
      limiter.consume('tenant-a', 'user:alice');
      limiter.consume('tenant-a', 'user:alice');
      expect(() => limiter.consume('tenant-a', 'user:alice'))
        .toThrow(PlatformError);
      now = 2_000;
      expect(() => limiter.consume('tenant-a', 'user:alice')).not.toThrow();
      expect(() => limiter.consume('tenant-a', 'user:alice')).not.toThrow();
    } finally {
      limiter.dispose();
    }
  });

  it('isolates principals and enforces an optional tenant ceiling', () => {
    const principalLimiter = create();
    const tenantLimiter = create({
      maxRequests: 5,
      maxTenantRequests: 2,
    });
    try {
      principalLimiter.consume('tenant-a', 'user:alice');
      principalLimiter.consume('tenant-a', 'user:alice');
      expect(() => principalLimiter.consume('tenant-a', 'user:alice'))
        .toThrow(PlatformError);
      expect(() => principalLimiter.consume('tenant-a', 'user:bob')).not.toThrow();

      tenantLimiter.consume('tenant-a', 'user:alice');
      tenantLimiter.consume('tenant-a', 'user:alice');
      expect(() => tenantLimiter.consume('tenant-a', 'user:bob'))
        .toThrow(PlatformError);
    } finally {
      principalLimiter.dispose();
      tenantLimiter.dispose();
    }
  });

  it('never retains more than maxBuckets under high cardinality', () => {
    const limiter = create({ maxBuckets: 3 });
    try {
      for (let index = 0; index < 100; index += 1) {
        limiter.consume('tenant-a', `user:${index}`);
        expect(limiter.size).toBeLessThanOrEqual(3);
      }
      expect(limiter.size).toBe(3);
    } finally {
      limiter.dispose();
    }
  });
});
