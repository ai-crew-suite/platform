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
import type { Request } from 'express';
import type {
  AuthService,
  CacheService,
  DiscoveryService,
  HttpAuthService,
} from '@backstage/backend-plugin-api';
import { createHash } from 'node:crypto';
import { RedactionEngine } from '@ai-crew-suite/workflow-core';
import {
  CONTEXT_SOURCE_KINDS,
  type ContextSourceKind,
  type ContextSourceRequest,
  type LoadedContextSource,
  type MentionResult,
} from '@ai-crew-suite/plugin-prompt-context-common';

const MAX_ENTITY_BYTES = 256 * 1024;
const MAX_TECHDOCS_BYTES = 512 * 1024;
const MAX_KUBERNETES_BYTES = 512 * 1024;
const MAX_KUBERNETES_RESOURCES_PER_TYPE = 100;
const MAX_KUBERNETES_EVENTS = 50;

interface EntityRef {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
}

interface SourceHandler {
  load(
    entity: EntityRef,
    credentials: VerifiedCredentials,
  ): Promise<LoadedContextSource>;
}

type VerifiedCredentials = Awaited<
  ReturnType<HttpAuthService['credentials']>
>;

interface CachedProjection {
  readonly available: true;
  readonly text: string;
  readonly attachmentsLoaded: number;
}

type SourceTextResult =
  | { readonly available: true; readonly text: string }
  | {
    readonly available: false;
    readonly unavailableReason?: 'plugin_not_installed' | 'unavailable';
  };

type EntityResult =
  | {
    readonly available: true;
    readonly entity: Record<string, unknown>;
  }
  | {
    readonly available: false;
    readonly unavailableReason?: 'plugin_not_installed' | 'unavailable';
  };

/** Backstage services used by the prompt-context source loader. */
export interface BackstageSourceLoaderDependencies {
  readonly auth: Pick<AuthService, 'getPluginRequestToken'>;
  readonly discovery: Pick<DiscoveryService, 'getBaseUrl'>;
  readonly httpAuth: Pick<HttpAuthService, 'credentials'>;
  readonly enabledSources?: readonly ContextSourceKind[];
  readonly cache?: Pick<CacheService, 'get' | 'set'>;
  readonly cacheTtlSeconds?: number;
}

/** Loads bounded, redacted Backstage source projections on behalf of a caller. */
export class BackstageSourceLoader {
  private readonly redaction = new RedactionEngine('STRICT_REDACT');
  private readonly enabledSources: ReadonlySet<ContextSourceKind>;
  private readonly handlers: Record<ContextSourceKind, SourceHandler> = {
    catalog: {
      load: async (entity, credentials) => {
        const loaded = await this.readEntity(entity, credentials);
        if (!loaded.available) return loaded;
        const text = String(this.redaction.redact(
          JSON.stringify(this.catalogProjection(loaded.entity)),
        ).value);
        return { available: true, text, attachmentsLoaded: 0 };
      },
    },
    techdocs: {
      load: async (entity, credentials) => {
        const loaded = await this.readEntity(entity, credentials);
        if (!loaded.available) return loaded;
        const docs = await this.readTechDocs(entity, credentials);
        return docs.available
          ? {
            available: true,
            text: docs.text,
            attachmentsLoaded: 1,
          }
          : docs;
      },
    },
    kubernetes: {
      load: async (entity, credentials) => {
        const catalogEntity = await this.readEntity(entity, credentials);
        if (!catalogEntity.available) return catalogEntity;
        const kubernetes = await this.readKubernetes(
          entity,
          catalogEntity.entity,
          credentials,
        );
        return kubernetes.available
          ? {
            available: true,
            text: kubernetes.text,
            attachmentsLoaded: 0,
          }
          : kubernetes;
      },
    },
  };

  /** Creates a loader with optional source-kind activation. */
  public constructor(private readonly deps: BackstageSourceLoaderDependencies) {
    this.enabledSources = new Set(
      deps.enabledSources ?? [...CONTEXT_SOURCE_KINDS],
    );
  }

  /** Loads one exact source on behalf of the verified incoming request identity. */
  public async load(
    request: Request,
    tenantId: string,
    _runId: string,
    source: ContextSourceRequest,
  ): Promise<LoadedContextSource> {
    if (!this.enabledSources.has(source.kind)) {
      return {
        available: false,
        unavailableReason: 'plugin_not_installed',
      };
    }
    const entityRef = parseEntityRef(source.sourceId);
    if (entityRef === undefined) return { available: false };
    const credentials = await this.deps.httpAuth.credentials(request, {
      allow: ['user', 'service'],
    } as never);
    const cacheKey = this.cacheKey(tenantId, credentials, source);
    const cached = await this.readCachedProjection(cacheKey);
    if (cached !== undefined) return cached;

    const loaded = await this.handlers[source.kind].load(
      entityRef,
      credentials,
    );
    await this.writeCachedProjection(cacheKey, loaded);
    return loaded;
  }

  /** Resolves a Backstage reference without exposing inaccessible existence. */
  public async resolveMention(
    request: Request,
    kind: ContextSourceKind,
    reference: string,
  ): Promise<MentionResult | undefined> {
    if (!this.enabledSources.has(kind)) return undefined;
    const entityRef = parseEntityRef(reference);
    if (entityRef === undefined) return undefined;
    const credentials = await this.deps.httpAuth.credentials(request, {
      allow: ['user', 'service'],
    } as never);
    const entity = await this.readEntity(entityRef, credentials);
    if (!entity.available) return undefined;
    if (kind === 'techdocs') {
      const docs = await this.readTechDocs(entityRef, credentials);
      if (!docs.available) return undefined;
    }
    if (kind === 'kubernetes') {
      const kubernetes = await this.readKubernetes(
        entityRef,
        entity.entity,
        credentials,
      );
      if (!kubernetes.available) return undefined;
    }
    const projection = this.catalogProjection(entity.entity);
    return {
      id: `${entityRef.kind}:${entityRef.namespace}/${entityRef.name}`,
      title: projection.title,
      ...(projection.description === undefined
        ? {}
        : {
            summary: String(
              this.redaction.redact(projection.description).value,
            ),
          }),
    };
  }

  private async readEntity(
    entity: EntityRef,
    credentials: VerifiedCredentials,
  ): Promise<EntityResult> {
    const path = `/entities/by-name/${encodeURIComponent(entity.kind)}/${
      encodeURIComponent(entity.namespace)
    }/${encodeURIComponent(entity.name)}`;
    const response = await this.fetchText(
      'catalog',
      path,
      MAX_ENTITY_BYTES,
      credentials,
      {
        inaccessibleResponse: 'unavailable',
        missingResponse: 'unavailable',
      },
    );
    if (!response.available) return response;
    const parsed = JSON.parse(response.text) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? {
        available: true,
        entity: parsed as Record<string, unknown>,
      }
      : { available: false, unavailableReason: 'unavailable' };
  }

  private async readTechDocs(
    entity: EntityRef,
    credentials: VerifiedCredentials,
  ): Promise<SourceTextResult> {
    const path = `/static/docs/${encodeURIComponent(entity.namespace)}/${
      encodeURIComponent(entity.kind)
    }/${encodeURIComponent(entity.name)}/index.html`;
    const html = await this.fetchText(
      'techdocs',
      path,
      MAX_TECHDOCS_BYTES,
      credentials,
    );
    if (!html.available) return html;
    const text = html.text
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      available: true,
      text: String(this.redaction.redact(text).value),
    };
  }

  private async readKubernetes(
    entity: EntityRef,
    catalogEntity: Record<string, unknown>,
    credentials: VerifiedCredentials,
  ): Promise<SourceTextResult> {
    const response = await this.fetchText(
      'kubernetes',
      `/services/${encodeURIComponent(entity.name)}`,
      MAX_KUBERNETES_BYTES,
      credentials,
      {
        method: 'POST',
        body: JSON.stringify({ entity: catalogEntity }),
      },
    );
    if (!response.available) return response;
    const parsed = JSON.parse(response.text) as unknown;
    const projection = this.kubernetesProjection(parsed);
    const sanitized = sanitizeCredentialAssignments(projection);
    return {
      available: true,
      text: String(this.redaction.redact(JSON.stringify(sanitized)).value),
    };
  }

  private async fetchText(
    pluginId: ContextSourceKind,
    path: string,
    maxBytes: number,
    credentials: VerifiedCredentials,
    options: {
      readonly method?: 'GET' | 'POST';
      readonly body?: string;
      readonly inaccessibleResponse?: 'unavailable';
      readonly missingResponse?: 'plugin_not_installed' | 'unavailable';
    } = {},
  ): Promise<SourceTextResult> {
    const { token } = await this.deps.auth.getPluginRequestToken({
      onBehalfOf: credentials,
      targetPluginId: pluginId,
    });
    const baseUrl = await this.deps.discovery.getBaseUrl(pluginId);
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        ...(options.body === undefined ? {} : {
          'content-type': 'application/json',
        }),
      },
      ...(options.body === undefined ? {} : { body: options.body }),
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 404) {
      return options.missingResponse === 'unavailable'
        ? { available: false }
        : {
          available: false,
          unavailableReason: 'plugin_not_installed',
        };
    }
    if (response.status === 405) {
      return {
        available: false,
        unavailableReason: 'plugin_not_installed',
      };
    }
    if (response.status === 403) {
      return options.inaccessibleResponse === 'unavailable'
        ? { available: false }
        : { available: false, unavailableReason: 'unavailable' };
    }
    if (!response.ok) {
      throw new Error(`Backstage ${pluginId} prompt-context dependency failed`);
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new RangeError(`Backstage ${pluginId} prompt-context source is oversized`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new RangeError(`Backstage ${pluginId} prompt-context source is oversized`);
    }
    return {
      available: true,
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    };
  }

  private cacheKey(
    tenantId: string,
    credentials: VerifiedCredentials,
    source: ContextSourceRequest,
  ): string | undefined {
    if (this.deps.cache === undefined || !this.cacheEnabled()) return undefined;
    const principal = verifiedPrincipalRef(credentials);
    const principalDigest = sha256(principal);
    const scopeDigest = sha256(JSON.stringify([
      tenantId,
      principalDigest,
      source.kind,
      source.sourceId,
      source.sourceRevision,
    ]));
    return `ai-crew-suite:prompt-context:${principalDigest}:${scopeDigest}`;
  }

  private cacheEnabled(): boolean {
    return this.deps.cacheTtlSeconds === undefined ||
      this.deps.cacheTtlSeconds > 0;
  }

  private async readCachedProjection(
    key: string | undefined,
  ): Promise<CachedProjection | undefined> {
    if (key === undefined || this.deps.cache === undefined) return undefined;
    try {
      const serialized = await this.deps.cache.get<string>(key);
      if (serialized === undefined) return undefined;
      return parseCachedProjection(serialized);
    } catch {
      return undefined;
    }
  }

  private async writeCachedProjection(
    key: string | undefined,
    loaded: LoadedContextSource,
  ): Promise<void> {
    if (
      key === undefined ||
      this.deps.cache === undefined ||
      loaded.available !== true ||
      typeof loaded.text !== 'string' ||
      typeof loaded.attachmentsLoaded !== 'number' ||
      !Number.isSafeInteger(loaded.attachmentsLoaded) ||
      loaded.attachmentsLoaded < 0
    ) {
      return;
    }
    const payload: CachedProjection = {
      available: true,
      text: loaded.text,
      attachmentsLoaded: loaded.attachmentsLoaded,
    };
    try {
      await this.deps.cache.set(
        key,
        JSON.stringify(payload),
        { ttl: (this.deps.cacheTtlSeconds ?? 120) * 1000 },
      );
    } catch {
      return;
    }
  }

  private catalogProjection(
    entity: Record<string, unknown>,
  ): { readonly title: string; readonly description?: string } &
    Readonly<Record<string, unknown>> {
    const metadata = typeof entity['metadata'] === 'object' &&
        entity['metadata'] !== null &&
        !Array.isArray(entity['metadata'])
      ? entity['metadata'] as Record<string, unknown>
      : {};
    const name = typeof metadata['name'] === 'string' ? metadata['name'] : 'unknown';
    const title = typeof metadata['title'] === 'string' ? metadata['title'] : name;
    const description = typeof metadata['description'] === 'string'
      ? metadata['description']
      : undefined;
    return {
      apiVersion: entity['apiVersion'],
      kind: entity['kind'],
      name,
      title,
      ...(description === undefined ? {} : { description }),
      namespace: metadata['namespace'],
      owner: (entity['spec'] as Record<string, unknown> | undefined)?.['owner'],
      tags: metadata['tags'],
      links: metadata['links'],
    };
  }

  private kubernetesProjection(value: unknown): Readonly<Record<string, unknown>> {
    const response = asRecord(value);
    const items = asArray(response?.['items']).slice(0, 20);
    return {
      clusters: items.flatMap(itemValue => {
        const item = asRecord(itemValue);
        if (item === undefined) return [];
        const cluster = asRecord(item['cluster']);
        const clusterName = typeof cluster?.['name'] === 'string'
          ? cluster['name']
          : 'unknown';
        const resources = asArray(item['resources']);
        return [{
          name: clusterName,
          deployments: workloadProjections(resources, 'deployments', false),
          statefulsets: workloadProjections(resources, 'statefulsets', false),
          daemonsets: workloadProjections(resources, 'daemonsets', true),
          pods: podProjections(resources),
          services: serviceProjections(resources),
          ingresses: ingressProjections(resources),
          events: eventProjections(resources),
        }];
      }),
    };
  }
}

function verifiedPrincipalRef(credentials: VerifiedCredentials): string {
  const principal = credentials.principal as {
    readonly type?: string;
    readonly userEntityRef?: string;
    readonly subject?: string;
  };
  if (principal.type === 'user' && principal.userEntityRef?.trim()) {
    return `user:${principal.userEntityRef}`;
  }
  if (principal.type === 'service' && principal.subject?.trim()) {
    return `service:${principal.subject}`;
  }
  throw new Error('Verified Backstage credentials lack a user or service principal');
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseCachedProjection(value: string): CachedProjection | undefined {
  const parsed = JSON.parse(value) as unknown;
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    return undefined;
  }
  const candidate = parsed as Record<string, unknown>;
  if (
    candidate['available'] !== true ||
    typeof candidate['text'] !== 'string' ||
    typeof candidate['attachmentsLoaded'] !== 'number' ||
    !Number.isSafeInteger(candidate['attachmentsLoaded']) ||
    candidate['attachmentsLoaded'] < 0
  ) {
    return undefined;
  }
  return {
    available: true,
    text: candidate['text'],
    attachmentsLoaded: candidate['attachmentsLoaded'],
  };
}

function parseEntityRef(value: string): EntityRef | undefined {
  const separator = value.indexOf(':');
  if (separator < 1) return undefined;
  const kind = value.slice(0, separator).toLowerCase();
  const remainder = value.slice(separator + 1);
  const slash = remainder.lastIndexOf('/');
  const namespace = slash < 0 ? 'default' : remainder.slice(0, slash);
  const name = slash < 0 ? remainder : remainder.slice(slash + 1);
  if (
    !/^[a-z][a-z0-9_.-]*$/.test(kind) ||
    !/^[a-z0-9][a-z0-9_.-]*$/.test(namespace) ||
    !/^[a-z0-9][a-z0-9_.-]*$/.test(name) ||
    kind.length > 63 ||
    namespace.length > 63 ||
    name.length > 63
  ) {
    return undefined;
  }
  return { kind, namespace, name };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function resourceObjects(
  groups: readonly unknown[],
  type: string,
): readonly Record<string, unknown>[] {
  return groups.flatMap(groupValue => {
    const group = asRecord(groupValue);
    if (group?.['type'] !== type) return [];
    return asArray(group['resources'])
      .map(asRecord)
      .filter((resource): resource is Record<string, unknown> =>
        resource !== undefined
      )
  }).slice(0, MAX_KUBERNETES_RESOURCES_PER_TYPE);
}

function objectIdentity(
  resource: Record<string, unknown>,
): {
  readonly name: string;
  readonly namespace: string;
} {
  const metadata = asRecord(resource['metadata']);
  return {
    name: typeof metadata?.['name'] === 'string' ? metadata['name'] : 'unknown',
    namespace: typeof metadata?.['namespace'] === 'string'
      ? metadata['namespace']
      : 'default',
  };
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : undefined;
}

function conditionProjections(
  resource: Record<string, unknown>,
): readonly Readonly<Record<string, unknown>>[] {
  const status = asRecord(resource['status']);
  return asArray(status?.['conditions'])
    .map(asRecord)
    .filter((condition): condition is Record<string, unknown> =>
      condition !== undefined
    )
    .map(condition => ({
      ...(typeof condition['type'] === 'string' ? { type: condition['type'] } : {}),
      ...(typeof condition['status'] === 'string'
        ? { status: condition['status'] }
        : {}),
      ...(typeof condition['reason'] === 'string'
        ? { reason: condition['reason'] }
        : {}),
      ...(typeof condition['message'] === 'string'
        ? { message: condition['message'] }
        : {}),
    }));
}

function workloadProjections(
  groups: readonly unknown[],
  type: 'deployments' | 'statefulsets' | 'daemonsets',
  daemonset: boolean,
): readonly Readonly<Record<string, unknown>>[] {
  return resourceObjects(groups, type).map(resource => {
    const identity = objectIdentity(resource);
    const spec = asRecord(resource['spec']);
    const status = asRecord(resource['status']);
    return {
      ...identity,
      desired: integer(daemonset
        ? status?.['desiredNumberScheduled']
        : spec?.['replicas']) ?? 0,
      ready: integer(daemonset
        ? status?.['numberReady']
        : status?.['readyReplicas']) ?? 0,
      conditions: conditionProjections(resource),
    };
  });
}

function podProjections(
  groups: readonly unknown[],
): readonly Readonly<Record<string, unknown>>[] {
  return resourceObjects(groups, 'pods').map(resource => {
    const identity = objectIdentity(resource);
    const status = asRecord(resource['status']);
    const readyCondition = asArray(status?.['conditions'])
      .map(asRecord)
      .find(condition => condition?.['type'] === 'Ready');
    const containers = [
      ...asArray(status?.['initContainerStatuses']),
      ...asArray(status?.['containerStatuses']),
    ]
      .map(asRecord)
      .filter((container): container is Record<string, unknown> =>
        container !== undefined
      )
      .map(container => {
        const state = asRecord(container['state']);
        const waiting = asRecord(state?.['waiting']);
        const terminated = asRecord(state?.['terminated']);
        return {
          ...(typeof container['name'] === 'string'
            ? { name: container['name'] }
            : {}),
          restartCount: integer(container['restartCount']) ?? 0,
          ...(typeof waiting?.['reason'] === 'string'
            ? { waitingReason: waiting['reason'] }
            : {}),
          ...(typeof terminated?.['reason'] === 'string'
            ? { terminatedReason: terminated['reason'] }
            : {}),
        };
      });
    return {
      ...identity,
      phase: typeof status?.['phase'] === 'string' ? status['phase'] : 'Unknown',
      ready: readyCondition?.['status'] === 'True',
      containers,
    };
  });
}

function serviceProjections(
  groups: readonly unknown[],
): readonly Readonly<Record<string, unknown>>[] {
  return resourceObjects(groups, 'services').map(resource => {
    const spec = asRecord(resource['spec']);
    return {
      ...objectIdentity(resource),
      type: typeof spec?.['type'] === 'string' ? spec['type'] : 'ClusterIP',
      ports: asArray(spec?.['ports'])
        .map(asRecord)
        .filter((port): port is Record<string, unknown> => port !== undefined)
        .map(port => ({
          ...(typeof port['name'] === 'string' ? { name: port['name'] } : {}),
          ...(integer(port['port']) === undefined ? {} : { port: port['port'] }),
          ...(typeof port['protocol'] === 'string'
            ? { protocol: port['protocol'] }
            : {}),
          ...(typeof port['targetPort'] === 'string' ||
              integer(port['targetPort']) !== undefined
            ? { targetPort: port['targetPort'] }
            : {}),
        })),
    };
  });
}

function ingressProjections(
  groups: readonly unknown[],
): readonly Readonly<Record<string, unknown>>[] {
  return resourceObjects(groups, 'ingresses').map(resource => {
    const spec = asRecord(resource['spec']);
    const hosts = asArray(spec?.['rules'])
      .map(asRecord)
      .flatMap(rule => typeof rule?.['host'] === 'string' ? [rule['host']] : []);
    return {
      ...objectIdentity(resource),
      hosts,
      ports: asArray(spec?.['tls']).length > 0 ? [443] : [80],
    };
  });
}

function eventProjections(
  groups: readonly unknown[],
): readonly Readonly<Record<string, unknown>>[] {
  const events = resourceObjects(groups, 'events').filter(resource => {
    const type = resource['type'];
    return typeof type === 'string' && /^(warning|error)$/i.test(type);
  });
  return events
    .map(resource => {
      const metadata = asRecord(resource['metadata']);
      const timestamp = [
        resource['eventTime'],
        resource['lastTimestamp'],
        resource['firstTimestamp'],
        metadata?.['creationTimestamp'],
      ].find(value => typeof value === 'string');
      return {
        ...objectIdentity(resource),
        ...(typeof resource['type'] === 'string'
          ? { type: resource['type'] }
          : {}),
        ...(typeof resource['reason'] === 'string'
          ? { reason: resource['reason'] }
          : {}),
        ...(typeof resource['message'] === 'string'
          ? { message: resource['message'] }
          : {}),
        ...(integer(resource['count']) === undefined
          ? {}
          : { count: resource['count'] }),
        ...(typeof timestamp === 'string' ? { timestamp } : {}),
      };
    })
    .sort((left, right) =>
      String(right['timestamp'] ?? '').localeCompare(String(left['timestamp'] ?? ''))
    )
    .slice(0, MAX_KUBERNETES_EVENTS);
}

function sanitizeCredentialAssignments(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(
      /\b(?:password|passwd|secret|client_secret|api_key|access_token|refresh_token)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;})]+)/gi,
      '[REDACTED:SECRET]',
    );
  }
  if (Array.isArray(value)) return value.map(sanitizeCredentialAssignments);
  const record = asRecord(value);
  if (record === undefined) return value;
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      sanitizeCredentialAssignments(item),
    ]),
  );
}
