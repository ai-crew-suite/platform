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
import { createTenantRef, type PrincipalRef, type TenantRef } from '../identity/contracts.js';
import type { ArtifactRef } from '../ports/session-and-artifact.js';
import type { JsonObject, JsonValue } from '../ir/schema.js';

/** Production-shaped, read-only author-facing AgentContext. */
export interface AgentContext {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly platform: {
    readonly catalog: { get(id: string): Promise<JsonObject> };
    readonly search: { query(query: string): Promise<readonly JsonObject[]> };
    readonly urlReader: { readUrl(url: string): Promise<ArtifactRef | JsonValue> };
    readonly notifications: { send(targetRef: string, content: string): Promise<void> };
  };
  readonly runtime: {
    readonly tools: Readonly<Record<string, unknown>>;
    readonly permissions: { authorize(action: string): Promise<boolean> };
    readonly cache: {
      get(key: string): Promise<JsonValue | undefined>;
      set(key: string, value: JsonValue, ttlMs?: number): Promise<void>;
    };
  };
  readonly lifecycle: { addShutdownHook(hook: () => void): void };
  readonly health: { flagLivenessFailure(reason: string): never };
  readonly vector: {
    search(store: string, embeddingProfile: string, query: string, topK?: number): JsonObject;
    upsert(store: string, embeddingProfile: string, values: readonly JsonObject[]): JsonObject;
  };
}

/** Creates a typed context only for a verified tenant and principal. */
export function createAgentContext(
  tenantId: string,
  principal: PrincipalRef,
  doubles?: Partial<AgentContext>,
): AgentContext {
  const tenantRef = createTenantRef(tenantId);
  if (!tenantId.trim()) throw new TypeError('AgentContext requires verified identity.');
  if (doubles) return Object.freeze({ ...doubles, tenantRef, principal } as AgentContext);
  return Object.freeze({
    tenantRef,
    principal,
    platform: {
      catalog: { get: async () => ({}) },
      search: { query: async () => [] },
      urlReader: { readUrl: async () => ({}) as JsonValue },
      notifications: { send: async () => undefined },
    },
    runtime: {
      tools: Object.freeze({}),
      permissions: { authorize: async () => false },
      cache: {
        get: async () => undefined,
        set: async () => undefined,
      },
    },
    lifecycle: { addShutdownHook: () => undefined },
    health: { flagLivenessFailure: (reason: string) => { throw new Error(reason); } },
    vector: {
      search: () => ({ store: 'unbound', embeddingProfile: 'unbound', results: [] }),
      upsert: () => ({ store: 'unbound', embeddingProfile: 'unbound', accepted: 0 }),
    },
  });
}
