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
import { RedactionEngine } from '@ai-crew-suite/memory-adapter';
import type {
  GroundingLoadedSource,
  GroundingSourceRequest,
} from '@ai-crew-suite/memory-adapter';

const MAX_ENTITY_BYTES = 256 * 1024;
const MAX_TECHDOCS_BYTES = 512 * 1024;

interface EntityRef {
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
}

/** Result returned by the server-authorized Backstage mention resolver. */
export interface BackstageMentionResult {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
}

/** Dependencies for on-behalf-of Catalog and TechDocs grounding. */
export interface BackstageGroundingDependencies {
  readonly auth: Pick<AuthService, 'getPluginRequestToken'>;
  readonly discovery: Pick<DiscoveryService, 'getBaseUrl'>;
  readonly httpAuth: Pick<HttpAuthService, 'credentials'>;
}

/** Server-authorized Catalog/TechDocs adapter with bounded redacted projections. */
export class BackstageGroundingAdapter {
  private readonly redaction = new RedactionEngine();

  public constructor(private readonly deps: BackstageGroundingDependencies) {}

  /** Loads one exact source on behalf of the verified incoming request identity. */
  public async load(
    request: Request,
    _tenantId: string,
    _runId: string,
    source: GroundingSourceRequest,
  ): Promise<GroundingLoadedSource> {
    const entityRef = parseEntityRef(source.sourceId);
    if (entityRef === undefined) return { available: false };
    const entity = await this.readEntity(request, entityRef);
    if (entity === undefined) return { available: false };
    if (source.kind === 'catalog') {
      const text = String(this.redaction.redact(
        JSON.stringify(this.catalogProjection(entity)),
      ).value);
      return { available: true, text, attachmentsLoaded: 0 };
    }
    const docs = await this.readTechDocs(request, entityRef);
    if (docs === undefined) return { available: false };
    return { available: true, text: docs, attachmentsLoaded: 1 };
  }

  /** Resolves a Backstage reference without exposing inaccessible existence. */
  public async resolveMention(
    request: Request,
    kind: 'catalog' | 'techdocs',
    reference: string,
  ): Promise<BackstageMentionResult | undefined> {
    const entityRef = parseEntityRef(reference);
    if (entityRef === undefined) return undefined;
    const entity = await this.readEntity(request, entityRef);
    if (
      entity === undefined ||
      kind === 'techdocs' &&
      await this.readTechDocs(request, entityRef) === undefined
    ) {
      return undefined;
    }
    const projection = this.catalogProjection(entity);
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
  ): Promise<Record<string, unknown> | undefined> {
    const path = `/entities/by-name/${encodeURIComponent(entity.kind)}/${
      encodeURIComponent(entity.namespace)
    }/${encodeURIComponent(entity.name)}`;
    const response = await this.fetch(
      request,
      'catalog',
      path,
      MAX_ENTITY_BYTES,
    );
    if (response === undefined) return undefined;
    const parsed = JSON.parse(response) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  }

  private async readTechDocs(
    request: Request,
    entity: EntityRef,
  ): Promise<string | undefined> {
    const path = `/static/docs/${encodeURIComponent(entity.namespace)}/${
      encodeURIComponent(entity.kind)
    }/${encodeURIComponent(entity.name)}/index.html`;
    const html = await this.fetch(
      request,
      'techdocs',
      path,
      MAX_TECHDOCS_BYTES,
    );
    if (html === undefined) return undefined;
    const text = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return String(this.redaction.redact(text).value);
  }

  private async fetch(
    request: Request,
    pluginId: 'catalog' | 'techdocs',
    path: string,
    maxBytes: number,
  ): Promise<string | undefined> {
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
    if (response.status === 403 || response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw new Error(`Backstage ${pluginId} grounding dependency failed`);
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new RangeError(`Backstage ${pluginId} grounding source is oversized`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new RangeError(`Backstage ${pluginId} grounding source is oversized`);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  private catalogProjection(
    entity: Record<string, unknown>,
  ): { readonly title: string; readonly description?: string } & Readonly<Record<string, unknown>> {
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
