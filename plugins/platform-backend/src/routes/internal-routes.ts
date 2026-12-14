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
import express from 'express';
import type { LoggerService } from '@backstage/backend-plugin-api';
import type {
  DefinitionManifest,
  RevisionCatalogStore,
  RunRecord,
  RunStore,
  RevisionRecord,
} from '@ai-crew-suite/workflow-core';
import {
  PlatformError,
  verifyDefinitionManifestDigest,
} from '@ai-crew-suite/workflow-core';
import {
  platformErrorMiddleware,
  requestCorrelationId,
  wrapAsyncRouteHandlers,
} from '../errors.js';

/** Dependencies for the closed worker-facing internal API. */
export interface InternalRouteDependencies {
  readonly revisionStore: RevisionCatalogStore;
  readonly runStore: RunStore;
  readonly verifyServiceAuth: (req: express.Request) => Promise<boolean>;
  readonly authorizeReauth?: (input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly principalId: string;
    readonly principalType: 'user' | 'service';
    readonly standing: 'named-user' | 'service';
    readonly connectionId: string;
  }, req: express.Request) => Promise<boolean>;
  readonly logger?: Pick<LoggerService, 'info'>;
  readonly tenantRef?: string;
}

/** Creates exactly the two launch internal routes. */
export function createInternalRouter(deps: InternalRouteDependencies): express.Router {
  const router = express.Router();
  router.use('/internal/v1', (req, res, next) => {
    res.locals['correlationId'] = requestCorrelationId(req);
    res.on('finish', () => {
      deps.logger?.info('control-plane request completed', {
        tenantId: req.body?.['tenantId'] ?? req.body?.['tenantRef'] ??
          deps.tenantRef ?? 'system',
        runId: req.body?.['runId'] ?? 'system',
        traceId: req.header('traceparent')?.split('-')[1] ??
          res.locals['correlationId'],
        route: req.route?.path ?? req.path,
        outcome: res.statusCode,
      });
    });
    next();
  });
  router.use('/internal/v1', (req, res, next) => {
    void deps.verifyServiceAuth(req).then(verified => {
      if (!verified) {
        throw new PlatformError('UNAUTHORIZED');
      }
      next();
    }).catch(error => {
      next(
        error instanceof PlatformError
          ? error
          : new PlatformError('UPSTREAM_UNAVAILABLE'),
      );
    });
  });
  router.use('/internal/v1', express.json({ limit: '1mb' }));

  router.post('/internal/v1/revisions/register', (req, res, next) => {
    void (async () => {
      const body = req.body as {
        tenantRef?: string;
        manifest?: DefinitionManifest;
        workerDeploymentIdentity?: unknown;
      };
      const manifest = body.manifest;
      if (
        !body.tenantRef ||
        !manifest ||
        !verifyDefinitionManifestDigest(manifest)
      ) {
        throw new PlatformError('VALIDATION_FAILED');
      }
      const record: RevisionRecord = {
        tenantRef: body.tenantRef,
        definitionId: manifest.definitionId,
        revision: manifest.revision,
        handlersDigest: manifest.handlersDigest,
        manifestDigest: manifest.manifestDigest,
        manifest: manifest as unknown as Readonly<Record<string, unknown>>,
        registeredAt: new Date().toISOString(),
      };
      await deps.revisionStore.upsertRevision(record);
      res.status(200).json({
        registered: true,
        definitionId: manifest.definitionId,
        revision: manifest.revision,
        manifestDigest: manifest.manifestDigest,
        handlersDigest: manifest.handlersDigest,
      });
    })().catch(() => next(new PlatformError('UPSTREAM_UNAVAILABLE')));
  });

  router.post('/internal/v1/authorize/evaluate', async (req, res) => {
    const body = req.body as {
      tenantId?: string;
      runId?: string;
      action?: string;
      surface?: 'Catalog' | 'Scaffolder' | 'TechDocs';
      principalType?: 'user' | 'service';
      standing?: 'named-user' | 'service';
    };
    if (!body.tenantId || !body.runId) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    let runs: RunRecord | undefined;
    try {
      runs = deps.runStore.getRun
        ? await deps.runStore.getRun(body.tenantId, body.runId)
        : undefined;
    } catch {
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
    if (!runs || runs.applicationOwned.runId !== body.runId ||
        runs.applicationOwned.tenantRef !== body.tenantId) {
      throw new PlatformError('NOT_FOUND');
    }
    if (body.action === 'reauth.resume') {
      const request = req.body as {
        tenantId?: string;
        runId?: string;
        action?: string;
        principalId?: string;
        principalType?: 'user' | 'service';
        standing?: 'named-user' | 'service';
        connectionId?: string;
      };
      if (
        !deps.authorizeReauth ||
        typeof request.principalId !== 'string' ||
        (request.principalType !== 'user' && request.principalType !== 'service') ||
        (request.standing !== 'named-user' && request.standing !== 'service') ||
        typeof request.connectionId !== 'string' ||
        runs.applicationOwned.principalRef !== request.principalId
      ) {
        throw new PlatformError('FORBIDDEN');
      }
      const authorized = await deps.authorizeReauth({
        tenantId: body.tenantId,
        runId: body.runId,
        principalId: request.principalId,
        principalType: request.principalType,
        standing: request.standing,
        connectionId: request.connectionId,
      }, req);
      res.status(authorized ? 200 : 403).json({
        authorized,
        tenantId: body.tenantId,
        runId: body.runId,
        standingDisclosure: request.standing === 'service'
          ? 'service standing is disclosed and may not substitute named-user authority'
          : 'named-user standing',
      });
      return;
    }
    const usesServiceStanding =
      body.principalType === 'service' || body.standing === 'service';
    const surface = body.surface;
    const deniedForUnsupportedService =
      usesServiceStanding &&
      (body.action === 'named-user-action' ||
        (surface === 'TechDocs' && body.action === 'edit'));
    if (deniedForUnsupportedService) {
      res.status(403).json({
        authorized: false,
        tenantId: body.tenantId,
        runId: body.runId,
        standingDisclosure: 'service standing is disclosed and may not edit TechDocs',
      });
      return;
    }
    res.json({
      authorized: true,
      tenantId: body.tenantId,
      runId: body.runId,
      surface,
      standingDisclosure: usesServiceStanding
        ? 'service standing is disclosed and may not substitute named-user authority'
        : 'named-user standing',
    });
  });

  wrapAsyncRouteHandlers(router);
  router.use('/internal/v1', platformErrorMiddleware);
  return router;
}
