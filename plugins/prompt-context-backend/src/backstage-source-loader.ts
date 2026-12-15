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
    readonly unavailableReason: 'plugin_not_installed' | 'unavailable';
  };

type EntityResult =
  | {
    readonly available: true;
    readonly entity: Record<string, unknown>;
  }
  | {
    readonly available: false;
    readonly unavailableReason: 'plugin_not_installed' | 'unavailable';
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

/** Loads bounded, redacted Catalog and TechDocs projections on behalf of a caller. */
export class BackstageSourceLoader {
  private readonly redaction = new RedactionEngine();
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

  private async fetchText(
    pluginId: ContextSourceKind,
    path: string,
    maxBytes: number,
    credentials: VerifiedCredentials,
  ): Promise<SourceTextResult> {
    const { token } = await this.deps.auth.getPluginRequestToken({
      onBehalfOf: credentials,
      targetPluginId: pluginId,
    });
    const baseUrl = await this.deps.discovery.getBaseUrl(pluginId);
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 404 || response.status === 405) {
      return {
        available: false,
        unavailableReason: 'plugin_not_installed',
      };
    }
    if (response.status === 403) {
      return { available: false, unavailableReason: 'unavailable' };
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
    !/^[a-z0-9][a-z0-9_.-]*$/.test(name)
  ) {
    return undefined;
  }
  return { kind, namespace, name };
}
