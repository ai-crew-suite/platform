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
import { createHash } from 'node:crypto';

/** Minimal Redis command surface accepted without a Redis client dependency. */
export interface RedisEphemeralCommands {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options: { readonly EX: number }): Promise<unknown>;
}

/** Safe projection class that may be cached; authorization records are forbidden. */
export type RedisProjectionKind = 'read-projection' | 'grounding-projection';

/**
 * Tenant-namespaced, TTL-only Redis cache for optional read projections.
 *
 * Cache misses and every Redis failure invoke the supplied authoritative loader.
 * Authorization decisions, credentials, and canonical state must never enter this adapter.
 */
export class RedisEphemeralCache {
  public constructor(
    private readonly redis: RedisEphemeralCommands,
    private readonly ttlSeconds: number,
    private readonly namespace = 'ai-crew:track5',
  ) {
    if (
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > 86_400 ||
      namespace.trim().length === 0
    ) {
      throw new TypeError('Redis ephemeral cache requires a 1..86400 second TTL and namespace');
    }
  }

  /** Gets a cached projection or invokes the authoritative loader on any cache failure. */
  public async getOrLoad(
    tenantId: string,
    projection: RedisProjectionKind,
    key: string,
    loader: () => Promise<string>,
  ): Promise<string> {
    const cacheKey = this.cacheKey(tenantId, projection, key);
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) return cached;
    } catch {
      return loader();
    }
    const value = await loader();
    try {
      await this.redis.set(cacheKey, value, { EX: this.ttlSeconds });
    } catch {
      // Redis is optional; the authoritative value remains successful.
    }
    return value;
  }

  /** JSON-serializes a safe projection while retaining PostgreSQL fallback semantics. */
  public async getOrLoadJson<T>(
    tenantId: string,
    projection: RedisProjectionKind,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const cacheKey = this.cacheKey(tenantId, projection, key);
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached !== null) {
        try {
          return JSON.parse(cached) as T;
        } catch {
          // Corrupt ephemeral data is a cache miss.
        }
      }
    } catch {
      return loader();
    }
    const value = await loader();
    try {
      await this.redis.set(cacheKey, JSON.stringify(value), { EX: this.ttlSeconds });
    } catch {
      // Redis is optional; the authoritative value remains successful.
    }
    return value;
  }

  private cacheKey(
    tenantId: string,
    projection: RedisProjectionKind,
    key: string,
  ): string {
    if (tenantId.trim().length === 0 || key.trim().length === 0) {
      throw new TypeError('Redis cache tenant and key must be non-empty');
    }
    if (/\b(auth(?:orization)?|permission|policy-decision)\b/i.test(key)) {
      throw new TypeError('Redis cache must never receive authorization decisions');
    }
    const tenantDigest = createHash('sha256').update(tenantId).digest('hex');
    const keyDigest = createHash('sha256').update(key).digest('hex');
    return `${this.namespace}:${tenantDigest}:${projection}:${keyDigest}`;
  }
}
