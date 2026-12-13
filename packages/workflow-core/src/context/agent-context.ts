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
  createTenantRef,
  type PrincipalRef,
  type TenantRef,
} from '../identity/contracts.js';
import type { ArtifactInput, ArtifactRef } from '../ports/session-and-artifact.js';
import type { JsonObject, JsonValue } from '../ir/schema.js';
import type { AuditAppendReceipt } from '../ports/audit-and-catalog.js';

/** Verified identity carried by every governed AgentContext port request. */
export interface AgentContextIdentity {
  readonly tenantId: string;
  readonly principalId: string;
  readonly runId: string;
}

/** Typed model invocation Activity boundary. */
export interface ModelActivityPort {
  invoke(request: JsonObject & { readonly identity: AgentContextIdentity }): Promise<JsonValue>;
}

/** Typed capability dispatch Activity boundary. */
export interface CapabilityActivityPort {
  dispatch(request: JsonObject & {
    readonly identity: AgentContextIdentity;
    readonly capability: string;
  }): Promise<JsonValue>;
}

/** Tenant/run-scoped memory Activity boundary. */
export interface MemoryActivityPort {
  read(request: {
    readonly identity: AgentContextIdentity;
    readonly key: string;
  }): Promise<JsonValue | undefined>;
  write(request: {
    readonly identity: AgentContextIdentity;
    readonly key: string;
    readonly value: JsonValue;
    readonly ttlMs?: number;
  }): Promise<void>;
}

/** Claim-checked artifact Activity boundary. */
export interface ArtifactActivityPort {
  offload(request: ArtifactInput & {
    readonly identity: AgentContextIdentity;
  }): Promise<ArtifactRef>;
}

/** Append-only governed audit Activity boundary. */
export interface AuditActivityPort {
  record(request: {
    readonly identity: AgentContextIdentity;
    readonly eventType: string;
    readonly payload: JsonObject;
  }): Promise<AuditAppendReceipt>;
}

/** Runtime ports required to execute governed AgentContext facades. */
export interface AgentContextPorts {
  readonly model: ModelActivityPort;
  readonly capability: CapabilityActivityPort;
  readonly memory: MemoryActivityPort;
  readonly artifacts: ArtifactActivityPort;
  readonly audit: AuditActivityPort;
  readonly lifecycle?: {
    addShutdownHook(hook: () => void): void;
  };
}

/** Typed configuration error raised before an unbound Activity port is used. */
export class AgentContextBindingError extends Error {
  readonly code = 'AGENT_CONTEXT_PORT_UNBOUND';

  /** Constructs a fail-closed error for one missing Activity port. */
  public constructor(readonly port: keyof AgentContextPorts) {
    super(`AgentContext ${port} port is not bound`);
    this.name = 'AgentContextBindingError';
  }
}

/** Production-shaped, read-only author-facing AgentContext. */
export interface AgentContext {
  readonly identity: AgentContextIdentity;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly model: {
    invoke(request: JsonObject): Promise<JsonValue>;
  };
  readonly capability: {
    dispatch(capability: string, input?: JsonObject): Promise<JsonValue>;
  };
  readonly memory: {
    read(key: string): Promise<JsonValue | undefined>;
    write(key: string, value: JsonValue, ttlMs?: number): Promise<void>;
  };
  readonly artifacts: {
    offload(input: ArtifactInput): Promise<ArtifactRef>;
  };
  readonly audit: {
    record(eventType: string, payload: JsonObject): Promise<AuditAppendReceipt>;
  };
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
    search(store: string, embeddingProfile: string, query: string, topK?: number): Promise<JsonObject>;
    upsert(store: string, embeddingProfile: string, values: readonly JsonObject[]): Promise<JsonObject>;
  };
}

/** Creates a context for verified identity and explicitly bound Activity ports. */
export function createAgentContext(
  identity: AgentContextIdentity & { readonly principal: PrincipalRef },
  ports?: Partial<AgentContextPorts>,
): AgentContext;

/** Creates a context for verified tenant, principal, run, and explicitly bound Activity ports. */
export function createAgentContext(
  tenantId: string,
  principal: PrincipalRef,
  runId: string,
  ports?: Partial<AgentContextPorts>,
): AgentContext;

/** Creates a fail-closed governed AgentContext. */
export function createAgentContext(
  identityOrTenant: string | (AgentContextIdentity & { readonly principal: PrincipalRef }),
  principalOrPorts?: PrincipalRef | Partial<AgentContextPorts>,
  runId?: string,
  suppliedPorts?: Partial<AgentContextPorts>,
): AgentContext {
  const objectIdentity = typeof identityOrTenant === 'object' ? identityOrTenant : undefined;
  const principal = objectIdentity?.principal ?? principalOrPorts as PrincipalRef;
  if (
    principal === null ||
    typeof principal !== 'object' ||
    (principal.kind !== 'user' && principal.kind !== 'service')
  ) {
    throw new TypeError('AgentContext requires a verified principal');
  }
  const identity: AgentContextIdentity = objectIdentity
    ? {
        tenantId: objectIdentity.tenantId,
        principalId: objectIdentity.principalId,
        runId: objectIdentity.runId,
      }
    : {
        tenantId: identityOrTenant as string,
        principalId: principal.kind === 'user'
          ? principal.entityRef
          : principal.servicePrincipalId,
        runId: runId ?? '',
      };
  if (
    identity.tenantId.trim() === '' ||
    identity.principalId.trim() === '' ||
    identity.runId.trim() === ''
  ) {
    throw new TypeError('AgentContext requires verified tenant, principal, and run identity');
  }
  const expectedPrincipalId = principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
  if (identity.principalId !== expectedPrincipalId) {
    throw new TypeError('AgentContext principal identity mismatch');
  }
  const tenantRef = createTenantRef(identity.tenantId);
  const ports = objectIdentity
    ? principalOrPorts as Partial<AgentContextPorts> | undefined
    : suppliedPorts;
  const frozenIdentity = Object.freeze({ ...identity });

  const model = {
    invoke: async (request: JsonObject) => {
      assertCredentialFreePayload(request, 'model invocation');
      return bound(ports?.model, 'model').invoke({ ...request, identity: frozenIdentity });
    },
  };
  const capability = {
    dispatch: async (capabilityId: string, input: JsonObject = {}) => {
      assertCredentialFreePayload(input, 'capability dispatch');
      return bound(ports?.capability, 'capability').dispatch({
        ...input,
        identity: frozenIdentity,
        capability: capabilityId,
      });
    },
  };
  const memory = {
    read: async (key: string) => bound(ports?.memory, 'memory').read({
      identity: frozenIdentity,
      key,
    }),
    write: async (key: string, value: JsonValue, ttlMs?: number) => {
      assertCredentialFreePayload(value, 'memory write');
      return bound(ports?.memory, 'memory').write({
        identity: frozenIdentity,
        key,
        value,
        ...(ttlMs === undefined ? {} : { ttlMs }),
      });
    },
  };
  const artifacts = {
    offload: async (input: ArtifactInput) => {
      if (
        input.tenantRef !== frozenIdentity.tenantId ||
        input.runId !== frozenIdentity.runId
      ) {
        throw new TypeError('AgentContext artifact scope mismatch');
      }
      return bound(ports?.artifacts, 'artifacts').offload({
        ...input,
        identity: frozenIdentity,
      });
    },
  };
  const audit = {
    record: async (eventType: string, payload: JsonObject) => {
      assertCredentialFreePayload(payload, 'audit record');
      return bound(ports?.audit, 'audit').record({
        identity: frozenIdentity,
        eventType,
        payload,
      });
    },
  };

  return Object.freeze({
    identity: frozenIdentity,
    tenantRef,
    principal: Object.freeze({ ...principal }),
    model,
    capability,
    memory,
    artifacts,
    audit,
    platform: {
      catalog: {
        get: async (id: string) => asJsonObject(
          await capability.dispatch('platform.catalog.get', { id }),
        ),
      },
      search: {
        query: async (query: string) => asJsonObjectArray(
          await capability.dispatch('platform.search.query', { query }),
        ),
      },
      urlReader: {
        readUrl: (url: string) => capability.dispatch('platform.url-reader.read', { url }),
      },
      notifications: {
        send: async (targetRef: string, content: string) => {
          await capability.dispatch('platform.notifications.send', { targetRef, content });
        },
      },
    },
    runtime: {
      tools: Object.freeze(new Proxy({}, {
        get: (_target, property) => property === Symbol.toStringTag
          ? 'AgentContextTools'
          : async (input?: JsonObject) =>
              capability.dispatch(`tool.${String(property)}`, input ?? {}),
      })),
      permissions: {
        authorize: async (action: string) =>
          (await capability.dispatch('platform.permissions.authorize', { action })) === true,
      },
      cache: {
        get: memory.read,
        set: memory.write,
      },
    },
    lifecycle: {
      addShutdownHook: (hook: () => void) => bound(ports?.lifecycle, 'lifecycle').addShutdownHook(hook),
    },
    health: {
      flagLivenessFailure: (reason: string) => {
        throw new Error(`Worker liveness failure: ${reason}`);
      },
    },
    vector: {
      search: async (store: string, embeddingProfile: string, query: string, topK?: number) =>
        asJsonObject(await capability.dispatch(`platform.vector.search:${store}`, {
          store,
          embeddingProfile,
          query,
          ...(topK === undefined ? {} : { topK }),
        })),
      upsert: async (store: string, embeddingProfile: string, values: readonly JsonObject[]) =>
        asJsonObject(await capability.dispatch(`platform.vector.upsert:${store}`, {
          store,
          embeddingProfile,
          values,
        })),
    },
  });
}

function bound<TPort>(
  port: TPort | undefined,
  name: keyof AgentContextPorts,
): TPort {
  if (port === undefined) throw new AgentContextBindingError(name);
  return port;
}

function asJsonObject(value: JsonValue): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Governed capability returned a non-object payload');
  }
  return value as JsonObject;
}

function asJsonObjectArray(value: JsonValue): readonly JsonObject[] {
  if (!Array.isArray(value)) {
    throw new TypeError('Governed capability returned a non-array payload');
  }
  return value.map(asJsonObject);
}
