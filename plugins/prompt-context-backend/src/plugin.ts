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
import { Pool } from 'pg';
import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import {
  CONTEXT_SOURCE_KINDS,
  type ContextSourceKind,
} from '@ai-crew-suite/plugin-prompt-context-common';
import {
  PostgresRunSourceProvenanceStore,
  PostgresRunStore,
} from '@ai-crew-suite/storage-postgres';
import { BackstageSourceLoader } from './backstage-source-loader.js';
import { createPromptContextRouter } from './routes.js';

function enabledSources(
  configured: readonly string[] | undefined,
): readonly ContextSourceKind[] | undefined {
  if (configured === undefined) return undefined;
  const unique = new Set<ContextSourceKind>();
  for (const value of configured) {
    if (!CONTEXT_SOURCE_KINDS.includes(value as ContextSourceKind)) {
      throw new Error(`Unknown prompt-context source kind: ${value}`);
    }
    unique.add(value as ContextSourceKind);
  }
  return [...unique];
}

function cacheTtlSeconds(configured: number | undefined): number {
  const value = configured ?? 120;
  if (!Number.isInteger(value) || value < 0 || value > 86_400) {
    throw new Error(
      'aiCrewSuite.promptContext.cacheTtlSeconds must be an integer between 0 and 86400 seconds',
    );
  }
  return value;
}

/** Backstage prompt-context backend plugin. */
export default createBackendPlugin({
  pluginId: 'prompt-context',
  register(env) {
    env.registerInit({
      deps: {
        httpRouter: coreServices.httpRouter,
        httpAuth: coreServices.httpAuth,
        auth: coreServices.auth,
        discovery: coreServices.discovery,
        permissions: coreServices.permissions,
        cache: coreServices.cache,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        lifecycle: coreServices.lifecycle,
      },
      async init({
        httpRouter,
        httpAuth,
        auth,
        discovery,
        permissions,
        cache,
        config,
        logger,
        lifecycle,
      }) {
        const tenantId = config.getOptionalString('aiCrewSuite.tenantId')?.trim();
        if (!tenantId) {
          throw new Error(
            'aiCrewSuite.tenantId is required for prompt-context assembly',
          );
        }
        const connectionString = config.getOptionalString(
          'aiCrewSuite.postgres.connectionString',
        );
        if (!connectionString) {
          throw new Error(
            'aiCrewSuite.postgres.connectionString is required for prompt-context provenance',
          );
        }
        const projectionCacheTtlSeconds = cacheTtlSeconds(
          config.getOptionalNumber(
            'aiCrewSuite.promptContext.cacheTtlSeconds',
          ),
        );
        const pool = new Pool({ connectionString });
        lifecycle.addShutdownHook(async () => pool.end());
        const sourceLoader = new BackstageSourceLoader({
          auth,
          discovery,
          httpAuth,
          cache,
          cacheTtlSeconds: projectionCacheTtlSeconds,
          enabledSources: enabledSources(
            config.getOptionalStringArray(
              'aiCrewSuite.promptContext.enabledSources',
            ),
          ),
        });
        httpRouter.use(createPromptContextRouter({
          tenantId,
          httpAuth,
          permissions,
          runStore: new PostgresRunStore(pool),
          sourceProvenance: new PostgresRunSourceProvenanceStore(pool),
          sourceLoader,
          logger,
        }));
        logger.info('AI Crew Suite prompt-context backend initialized');
      },
    });
  },
});
