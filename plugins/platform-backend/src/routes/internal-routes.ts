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
import type {
  DefinitionManifest,
  RevisionCatalogStore,
  RunStore,
  RevisionRecord,
} from '@ai-crew-suite/workflow-core';
import { verifyDefinitionManifestDigest } from '@ai-crew-suite/workflow-core';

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
}

/** Creates exactly the two launch internal routes. */
export function createInternalRouter(deps: InternalRouteDependencies): express.Router {
  const router = express.Router();
  router.use('/internal/v1', (req, res, next) => {
    void deps.verifyServiceAuth(req).then(verified => {
      if (!verified) {
        res.status(401).json({ code: 'UNAUTHENTICATED_SERVICE' });
        return;
      }
      next();
    }).catch(next);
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
        res.status(409).json({ code: 'REVISION_DIGEST_MISMATCH', registered: false });
        return;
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
    })().catch(next);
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
      res.status(400).json({ code: 'INVALID_SERVICE_REQUEST', authorized: false });
      return;
    }
    const runs = deps.runStore.getRun
      ? await deps.runStore.getRun(body.tenantId, body.runId)
      : undefined;
    if (!runs || runs.applicationOwned.runId !== body.runId ||
        runs.applicationOwned.tenantRef !== body.tenantId) {
      res.status(404).json({ code: 'RUN_NOT_FOUND', authorized: false });
      return;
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
        res.status(403).json({ authorized: false });
        return;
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
        standingDisclosure: 'service standing is not equivalent to named-user authority',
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

  return router;
}
