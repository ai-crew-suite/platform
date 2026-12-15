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
  DiscoveryService,
  HttpAuthService,
} from '@backstage/backend-plugin-api';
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
    request: Request,
    entity: EntityRef,
  ): Promise<LoadedContextSource>;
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
}

/** Loads bounded, redacted Catalog and TechDocs projections on behalf of a caller. */
export class BackstageSourceLoader {
  private readonly redaction = new RedactionEngine();
  private readonly enabledSources: ReadonlySet<ContextSourceKind>;
  private readonly handlers: Record<ContextSourceKind, SourceHandler> = {
    catalog: {
      load: async (request, entity) => {
        const loaded = await this.readEntity(request, entity);
        if (!loaded.available) return loaded;
        const text = String(this.redaction.redact(
          JSON.stringify(this.catalogProjection(loaded.entity)),
        ).value);
        return { available: true, text, attachmentsLoaded: 0 };
      },
    },
    techdocs: {
      load: async (request, entity) => {
        const loaded = await this.readEntity(request, entity);
        if (!loaded.available) return loaded;
        const docs = await this.readTechDocs(request, entity);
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
    _tenantId: string,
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
    return await this.handlers[source.kind].load(request, entityRef);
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
    const entity = await this.readEntity(request, entityRef);
    if (!entity.available) return undefined;
    if (kind === 'techdocs') {
      const docs = await this.readTechDocs(request, entityRef);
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
    request: Request,
    entity: EntityRef,
  ): Promise<EntityResult> {
    const path = `/entities/by-name/${encodeURIComponent(entity.kind)}/${
      encodeURIComponent(entity.namespace)
    }/${encodeURIComponent(entity.name)}`;
    const response = await this.fetchText(
      request,
      'catalog',
      path,
      MAX_ENTITY_BYTES,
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
    request: Request,
    entity: EntityRef,
  ): Promise<SourceTextResult> {
    const path = `/static/docs/${encodeURIComponent(entity.namespace)}/${
      encodeURIComponent(entity.kind)
    }/${encodeURIComponent(entity.name)}/index.html`;
    const html = await this.fetchText(
      request,
      'techdocs',
      path,
      MAX_TECHDOCS_BYTES,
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
    request: Request,
    pluginId: ContextSourceKind,
    path: string,
    maxBytes: number,
  ): Promise<SourceTextResult> {
    const credentials = await this.deps.httpAuth.credentials(request, {
      allow: ['user', 'service'],
    } as never);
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
