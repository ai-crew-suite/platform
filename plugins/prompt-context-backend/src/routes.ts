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
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type {
  HttpAuthService,
  LoggerService,
  PermissionsService,
} from '@backstage/backend-plugin-api';
import {
  CONTEXT_SOURCE_KINDS,
  PROMPT_CONTEXT_PERMISSIONS,
  type AssembledPromptContext,
  type ContextSourceKind,
  type PromptContextRequest,
} from '@ai-crew-suite/plugin-prompt-context-common';
import type {
  PostgresRunSourceProvenanceStore,
} from '@ai-crew-suite/storage-postgres';
import type { RunRecord } from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  PlatformError,
} from '@ai-crew-suite/workflow-core';
import type { BackstageSourceLoader } from './backstage-source-loader.js';
import { PromptContextAssembler } from './assembler.js';

type RunLookup = {
  getRun(tenantId: string, runId: string): Promise<RunRecord | undefined>;
};

/** Dependencies injected into the prompt-context HTTP router. */
export interface PromptContextRouteDependencies {
  readonly tenantId: string;
  readonly httpAuth: Pick<HttpAuthService, 'credentials'>;
  readonly permissions: Pick<PermissionsService, 'authorize'>;
  readonly runStore: RunLookup;
  readonly sourceProvenance: Pick<
    PostgresRunSourceProvenanceStore,
    'recordAvailable' | 'transition' | 'exclude'
  >;
  readonly sourceLoader: Pick<BackstageSourceLoader, 'load' | 'resolveMention'>;
  readonly logger?: Pick<LoggerService, 'info'>;
}

interface VerifiedPromptContextPrincipal {
  readonly credentials: Awaited<
    ReturnType<HttpAuthService['credentials']>
  >;
  readonly principalRef: string;
  readonly principalType: 'user' | 'service';
}

function asyncHandler(handler: RequestHandler): RequestHandler {
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

function verifiedPrincipal(
  credentials: Awaited<ReturnType<HttpAuthService['credentials']>>,
): Pick<VerifiedPromptContextPrincipal, 'principalRef' | 'principalType'> {
  const principal = 'principal' in credentials
    ? credentials.principal as {
      readonly type?: string;
      readonly userEntityRef?: string;
      readonly subject?: string;
    }
    : undefined;
  if (principal?.type === 'user' && principal.userEntityRef?.trim()) {
    return {
      principalRef: `user:${principal.userEntityRef}`,
      principalType: 'user',
    };
  }
  if (principal?.type === 'service' && principal.subject?.trim()) {
    return {
      principalRef: `service:${principal.subject}`,
      principalType: 'service',
    };
  }
  throw new PlatformError('UNAUTHORIZED');
}

async function verifyPrincipal(
  deps: PromptContextRouteDependencies,
  request: Request,
): Promise<VerifiedPromptContextPrincipal> {
  try {
    const credentials = await deps.httpAuth.credentials(request, {
      allow: ['user', 'service'],
    } as never);
    return {
      credentials,
      ...verifiedPrincipal(credentials),
    };
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('UNAUTHORIZED');
  }
}

async function authorize(
  deps: PromptContextRouteDependencies,
  credentials: VerifiedPromptContextPrincipal['credentials'],
  permission: (typeof PROMPT_CONTEXT_PERMISSIONS)[keyof typeof PROMPT_CONTEXT_PERMISSIONS],
): Promise<void> {
  try {
    const [decision] = await deps.permissions.authorize(
      [{ permission }],
      { credentials },
    );
    if (decision?.result !== 'ALLOW') throw new PlatformError('FORBIDDEN');
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('UPSTREAM_UNAVAILABLE');
  }
}

async function requireOwnedRun(
  deps: PromptContextRouteDependencies,
  principal: VerifiedPromptContextPrincipal,
  runId: string,
): Promise<RunRecord> {
  const run = await deps.runStore.getRun(deps.tenantId, runId);
  if (
    run === undefined ||
    run.applicationOwned.tenantRef !== deps.tenantId ||
    (
      principal.principalType === 'user' &&
      run.applicationOwned.principalRef !== principal.principalRef
    )
  ) {
    throw new PlatformError('FORBIDDEN');
  }
  return run;
}

function assertBoundedBody(body: unknown, maxBytes: number): asserts body is Record<string, unknown> {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes
  ) {
    throw new PlatformError('VALIDATION_FAILED');
  }
}

function promptContextFailure(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof TypeError || error instanceof RangeError) {
    return new PlatformError('VALIDATION_FAILED');
  }
  if (
    error instanceof Error &&
    /Required prompt-context source|Complete prompt-context evidence/.test(error.message)
  ) {
    return new PlatformError('DEPENDENCY_UNAVAILABLE');
  }
  throw error;
}

/** Persists monotonic source availability and inclusion after successful assembly. */
export async function persistPromptContextProvenance(
  store: PromptContextRouteDependencies['sourceProvenance'],
  principal: string,
  request: PromptContextRequest,
  context: AssembledPromptContext,
): Promise<void> {
  const stages = ['available', 'selected', 'retrieved', 'included', 'cited'] as const;
  for (const source of request.sources) {
    const record = await store.recordAvailable({
      tenantId: request.tenantId,
      runId: request.runId,
      sourceId: source.sourceId,
      sourceRevision: source.sourceRevision,
      sourceKind: source.kind,
      authorizationFilterMarker: principal,
    });
    if (record.revoked) continue;
    const included = context.provenance.some(candidate =>
      candidate.sourceId === source.sourceId &&
      candidate.sourceRevision === source.sourceRevision
    );
    if (!included) {
      const omission = context.omissions.find(
        candidate => candidate.sourceId === source.sourceId,
      );
      const excluded = await store.exclude(
        request.tenantId,
        request.runId,
        source.sourceId,
        source.sourceRevision,
        `prompt_context_${omission?.reason ?? 'unavailable'}`,
      );
      if (!excluded) throw new PlatformError('CONFLICT');
      continue;
    }
    let currentStage = record.stage;
    let expectedStageRevision = record.stageRevision;
    for (const stage of ['selected', 'retrieved', 'included'] as const) {
      if (stages.indexOf(currentStage) >= stages.indexOf(stage)) continue;
      const transitioned = await store.transition({
        tenantId: request.tenantId,
        runId: request.runId,
        sourceId: source.sourceId,
        sourceRevision: source.sourceRevision,
        expectedStageRevision,
        stage,
      });
      if (transitioned === 'not_found') throw new PlatformError('NOT_FOUND');
      if (transitioned !== 'advanced') throw new PlatformError('CONFLICT');
      currentStage = stage;
      expectedStageRevision += 1;
    }
  }
}

/** Creates authenticated prompt assembly and mention-resolution routes. */
export function createPromptContextRouter(
  deps: PromptContextRouteDependencies,
): express.Router {
  const router = express.Router();

  router.post('/runs/:runId/context/assemble', asyncHandler(async (request, response) => {
    const runId = request.params['runId'];
    if (!runId) throw new PlatformError('VALIDATION_FAILED');
    const principal = await verifyPrincipal(deps, request);
    await authorize(
      deps,
      principal.credentials,
      PROMPT_CONTEXT_PERMISSIONS.assemble,
    );
    await requireOwnedRun(deps, principal, runId);
    assertBoundedBody(request.body, 64 * 1024);
    if (
      ['tenantId', 'tenantRef', 'runId', 'principalId', 'identity'].some(key =>
        Object.hasOwn(request.body, key)
      )
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    try {
      assertCredentialFreePayload(request.body, 'prompt-context request');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const assemblyRequest = {
      ...request.body,
      tenantId: deps.tenantId,
      runId,
    } as unknown as PromptContextRequest;
    const assembler = new PromptContextAssembler(
      (tenantId, loaderRunId, source) =>
        deps.sourceLoader.load(request, tenantId, loaderRunId, source),
    );
    let context: AssembledPromptContext;
    try {
      context = await assembler.build(assemblyRequest);
    } catch (error) {
      throw promptContextFailure(error);
    }
    await persistPromptContextProvenance(
      deps.sourceProvenance,
      principal.principalRef,
      assemblyRequest,
      context,
    );
    deps.logger?.info('run prompt-context provenance persisted', {
      tenantId: deps.tenantId,
      principalId: principal.principalRef,
      runId: assemblyRequest.runId,
      sourceCount: assemblyRequest.sources.length,
    });
    response.json(context);
  }));

  router.get('/mentions/resolve', asyncHandler(async (request, response) => {
    const principal = await verifyPrincipal(deps, request);
    await authorize(
      deps,
      principal.credentials,
      PROMPT_CONTEXT_PERMISSIONS.mentionRead,
    );
    const reference = typeof request.query['reference'] === 'string'
      ? request.query['reference'].trim()
      : '';
    if (reference.length < 1 || reference.length > 512) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    if (reference.startsWith('run:')) {
      const runId = reference.slice(4).trim();
      if (!runId) throw new PlatformError('NOT_FOUND');
      const run = await deps.runStore.getRun(deps.tenantId, runId);
      if (
        run === undefined ||
        run.applicationOwned.tenantRef !== deps.tenantId ||
        (
          principal.principalType === 'user' &&
          run.applicationOwned.principalRef !== principal.principalRef
        )
      ) {
        throw new PlatformError('NOT_FOUND');
      }
      response.json({
        kind: 'run',
        reference,
        runId: run.applicationOwned.runId,
        status: run.temporalProjection.status,
      });
      return;
    }
    const separator = reference.indexOf(':');
    const kind = separator < 0 ? '' : reference.slice(0, separator);
    if (!CONTEXT_SOURCE_KINDS.includes(kind as ContextSourceKind)) {
      throw new PlatformError('NOT_FOUND');
    }
    const resolved = await deps.sourceLoader.resolveMention(
      request,
      kind as ContextSourceKind,
      reference.slice(separator + 1),
    );
    if (resolved === undefined) throw new PlatformError('NOT_FOUND');
    response.json({
      kind,
      reference,
      ...resolved,
    });
  }));

  router.use((
    error: unknown,
    _request: Request,
    response: Response,
    _next: NextFunction,
  ) => {
    if (error instanceof PlatformError) {
      response.status(error.httpStatus).json({
        code: error.code,
        message: error.message,
        retryable:
          error.disposition === 'retry' || error.disposition === 'failover',
        correlationId: 'unavailable',
      });
      return;
    }
    response.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'The request could not be completed. Please try again.',
      retryable: false,
      correlationId: 'unavailable',
    });
  });
  return router;
}
