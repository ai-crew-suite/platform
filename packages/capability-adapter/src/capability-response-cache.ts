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
  assertCredentialFreePayload,
  canonicalJsonStringify,
} from '@ai-crew-suite/workflow-core';

/** Complete authorization scope for a cacheable read capability. */
export interface CapabilityResponseCacheScope {
  readonly tenantRef: string;
  readonly principalOrServiceScope: string;
  readonly connectionId: string;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly effect: 'read' | 'write';
  readonly dataClass?: string;
}

interface CacheEntry {
  readonly value: unknown;
  readonly expiresAt: number;
}

function assertReadScope(scope: CapabilityResponseCacheScope): void {
  if (
    scope.effect !== 'read' ||
    scope.dataClass === 'regulated' ||
    !scope.tenantRef.trim() ||
    !scope.principalOrServiceScope.trim() ||
    !scope.connectionId.trim() ||
    !scope.capabilityId.trim() ||
    !scope.capabilityVersion.trim()
  ) {
    throw new TypeError('CAPABILITY_RESPONSE_CACHE_SCOPE_INVALID');
  }
}

/** Tenant/principal/connection-bound cache for already-redacted read results. */
export class CapabilityResponseCache {
  private readonly entries = new Map<string, CacheEntry>();

  public constructor(
    private readonly ttlMs = 30_000,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(ttlMs) || ttlMs < 0 || ttlMs > 60_000) {
      throw new RangeError('Capability response cache TTL must be between 0 and 60000ms');
    }
  }

  /** Returns a cached value only for the exact tenant, principal, connection, and args. */
  public get(
    scope: CapabilityResponseCacheScope,
    normalizedArgs: unknown,
  ): unknown | undefined {
    assertReadScope(scope);
    if (this.ttlMs === 0) {
      return undefined;
    }
    const key = this.key(scope, normalizedArgs);
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return structuredClone(entry.value);
  }

  /** Stores an already-redacted read result; writes and regulated data are rejected. */
  public set(
    scope: CapabilityResponseCacheScope,
    normalizedArgs: unknown,
    redactedValue: unknown,
  ): void {
    assertReadScope(scope);
    assertCredentialFreePayload(redactedValue, 'capability response cache');
    if (this.ttlMs === 0) {
      return;
    }
    const key = this.key(scope, normalizedArgs);
    this.entries.set(key, {
      value: structuredClone(redactedValue),
      expiresAt: this.now() + this.ttlMs,
    });
  }

  /** Invalidates entries when a connection is revoked or reauthorized. */
  public invalidateConnection(tenantRef: string, connectionId: string): void {
    this.invalidate(scope =>
      scope.tenantRef === tenantRef && scope.connectionId === connectionId,
    );
  }

  /** Invalidates all cached reads for a user or service authority. */
  public invalidatePrincipal(tenantRef: string, principalOrServiceScope: string): void {
    this.invalidate(scope =>
      scope.tenantRef === tenantRef &&
      scope.principalOrServiceScope === principalOrServiceScope,
    );
  }

  /** Invalidates cached reads for a capability when its descriptor version changes. */
  public invalidateCapability(
    tenantRef: string,
    capabilityId: string,
    currentVersion: string,
  ): void {
    this.invalidate(scope =>
      scope.tenantRef === tenantRef &&
      scope.capabilityId === capabilityId &&
      scope.capabilityVersion !== currentVersion,
    );
  }

  private key(scope: CapabilityResponseCacheScope, args: unknown): string {
    return canonicalJsonStringify({
      tenantRef: scope.tenantRef,
      principalOrServiceScope: scope.principalOrServiceScope,
      connectionId: scope.connectionId,
      capabilityId: scope.capabilityId,
      capabilityVersion: scope.capabilityVersion,
      normalizedArgs: args,
    });
  }

  private invalidate(predicate: (scope: CapabilityResponseCacheScope) => boolean): void {
    for (const key of this.entries.keys()) {
      const parsed: unknown = JSON.parse(key);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        !('tenantRef' in parsed) ||
        typeof parsed.tenantRef !== 'string' ||
        !('principalOrServiceScope' in parsed) ||
        typeof parsed.principalOrServiceScope !== 'string' ||
        !('connectionId' in parsed) ||
        typeof parsed.connectionId !== 'string' ||
        !('capabilityId' in parsed) ||
        typeof parsed.capabilityId !== 'string' ||
        !('capabilityVersion' in parsed) ||
        typeof parsed.capabilityVersion !== 'string'
      ) {
        this.entries.delete(key);
        continue;
      }
      if (predicate({
        tenantRef: parsed.tenantRef,
        principalOrServiceScope: parsed.principalOrServiceScope,
        connectionId: parsed.connectionId,
        capabilityId: parsed.capabilityId,
        capabilityVersion: parsed.capabilityVersion,
        effect: 'read',
      })) {
        this.entries.delete(key);
      }
    }
  }
}
