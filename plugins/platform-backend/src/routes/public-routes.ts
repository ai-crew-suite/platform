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
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  ApprovalDecision,
  ArtifactSink,
  DefinitionManifest,
  RevisionCatalogStore,
  RevisionRecord,
  RunEventEnvelope,
  RunRecord,
  RunStore,
  SessionKey,
  SessionStore,
} from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  decodeRunEventCursor,
  encodeSessionKey,
  PlatformError,
  validateGraphIR,
  verifyDefinitionManifestDigest,
} from '@ai-crew-suite/workflow-core';
import type {
  ApprovalStore,
  ControlPlaneScheduleRecord,
  PostgresControlPlaneStore,
} from '@ai-crew-suite/storage-postgres';
import type {
  GovernedMem0Gateway,
  GovernedMemoryScope,
} from '@ai-crew-suite/memory-adapter';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
import { deriveWorkflowId } from '@ai-crew-suite/temporal-adapter/client';
import type {
  CapabilityStandingCatalogPort,
  ConnectionLookupPort,
} from '../auth/connection-bindings.js';
import {
  ConnectionBindingResolutionError,
  parseConnectionIds,
  resolveRunConnectionBindings,
} from '../auth/connection-bindings.js';
import {
  classifyHttpAuthFailure,
  stripUntrustedIdentityHeaders,
  type ResolvedIngress,
} from '../auth/ingress.js';
import {
  CONTROL_PLANE_PERMISSIONS,
  type ControlPlanePermission,
} from '../permissions.js';
import {
  platformErrorMiddleware,
  requestCorrelationId,
  wrapAsyncRouteHandlers,
  writeSseRunError,
} from '../errors.js';

type LoggerLike = Pick<LoggerService, 'info'>;

/** Dependencies for public control-plane routes. */
export interface PublicRouteDependencies {
  readonly runStore: RunStore & {
    readonly getRun?: (
      tenantRef: string,
      runId: string,
    ) => Promise<RunRecord | undefined>;
    readonly listEvents?: (
      tenantRef: string,
      runId: string,
      afterSeq?: number,
    ) => Promise<readonly RunEventEnvelope[]>;
  };
  readonly sessionStore: SessionStore;
  readonly revisionStore: RevisionCatalogStore;
  readonly temporal: TemporalRunGateway;
  readonly controlPlaneStore: PostgresControlPlaneStore;
  readonly approvalStore: ApprovalStore;
  readonly memory: GovernedMem0Gateway;
  readonly resolveIngress: (req: express.Request) => Promise<ResolvedIngress>;
  readonly authorize: (
    req: express.Request,
    permission: ControlPlanePermission,
  ) => Promise<void>;
  readonly probeDatabase: () => Promise<void>;
  readonly connectionLookup?: ConnectionLookupPort;
  readonly capabilityCatalog?: CapabilityStandingCatalogPort;
  readonly getServableVersions?: () => Promise<readonly string[]>;
  readonly cursorSecret?: string;
  readonly trustedProxyIps?: readonly string[];
  readonly listRuns?: (
    tenantRef: string,
    principalRef: string,
    limit: number,
  ) => Promise<readonly RunRecord[]>;
  readonly finOpsSummary?: (
    tenantRef: string,
    logicalRunId: string,
  ) => Promise<unknown>;
  readonly artifactSink?: ArtifactSink & {
    readonly publish?: (
      tenantRef: string,
      runId: string,
      sha256: string,
    ) => Promise<unknown>;
  };
  readonly verifyWebhook?: (
    req: express.Request,
    adapter: string,
  ) => Promise<{
    readonly principalId: string;
    readonly payloadDigest: string;
  }>;
  readonly auditAction?: (
    ingress: ResolvedIngress,
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  readonly logger?: LoggerLike;
}

interface RunAdmissionInput {
  readonly ingress: ResolvedIngress;
  readonly manifest: DefinitionManifest;
  readonly manifestRecord: RevisionRecord;
  readonly definitionId: string;
  readonly input: unknown;
  readonly idempotencyKey: string;
  readonly connectionIds?: readonly string[];
  readonly scheduleId?: string;
  readonly sessionKey?: string;
  readonly runId?: string;
}

interface RunAdmissionOutcome {
  readonly runId: string;
  readonly replayed: boolean;
  readonly status: 'accepted_locally' | 'dispatch_confirmed' | 'dispatch_outcome_unknown';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function containsCallerIdentity(body: Record<string, unknown>): boolean {
  return ['identity', 'runIdentity', 'connectionBindings'].some(key =>
    Object.hasOwn(body, key),
  );
}

function principalIdOf(ingress: ResolvedIngress): string {
  return ingress.principalRef.kind === 'user'
    ? `user:${ingress.principalRef.entityRef}`
    : `service:${ingress.principalRef.servicePrincipalId}`;
}

function payloadDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function connectionIdsFrom(input: unknown): readonly string[] | undefined {
  try {
    return parseConnectionIds(input);
  } catch (error) {
    if (error instanceof ConnectionBindingResolutionError) {
      throw new PlatformError(
        error.status === 404
          ? 'NOT_FOUND'
          : error.status === 403
            ? 'FORBIDDEN'
            : 'VALIDATION_FAILED',
      );
    }
    throw new PlatformError('VALIDATION_FAILED');
  }
}

function safeString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PlatformError('VALIDATION_FAILED', {
      params: { field },
    });
  }
  return value.trim();
}

async function authorize(
  deps: PublicRouteDependencies,
  req: express.Request,
  permission: ControlPlanePermission,
): Promise<void> {
  try {
    await deps.authorize(req, permission);
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError('FORBIDDEN');
  }
}

async function resolveAuthenticatedIngress(
  deps: PublicRouteDependencies,
  req: express.Request,
): Promise<ResolvedIngress> {
  try {
    const ingress = await deps.resolveIngress(req);
    if (req.res?.locals) {
      req.res.locals['tenantId'] = ingress.tenantRef;
    }
    return ingress;
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    const classified =
      typeof error === 'object' && error !== null && 'status' in error
        ? error
        : classifyHttpAuthFailure(error);
    if (Number((classified as { status?: unknown }).status) === 503) {
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
    if (Number((classified as { status?: unknown }).status) === 403) {
      throw new PlatformError('FORBIDDEN');
    }
    throw new PlatformError('UNAUTHORIZED');
  }
}

async function requireOwnedRun(
  deps: PublicRouteDependencies,
  ingress: ResolvedIngress,
  runId: string,
): Promise<RunRecord> {
  const run = await deps.runStore.getRun?.(ingress.tenantRef, runId);
  if (run === undefined) throw new PlatformError('NOT_FOUND');
  if (
    run.applicationOwned.tenantRef !== ingress.tenantRef ||
    run.applicationOwned.principalRef !== principalIdOf(ingress)
  ) {
    throw new PlatformError('FORBIDDEN');
  }
  return run;
}

async function requireTenantRun(
  deps: PublicRouteDependencies,
  ingress: ResolvedIngress,
  runId: string,
): Promise<RunRecord> {
  const run = await deps.runStore.getRun?.(ingress.tenantRef, runId);
  if (run === undefined) throw new PlatformError('NOT_FOUND');
  if (run.applicationOwned.tenantRef !== ingress.tenantRef) {
    throw new PlatformError('NOT_FOUND');
  }
  return run;
}

async function admitRun(
  deps: PublicRouteDependencies,
  request: RunAdmissionInput,
): Promise<RunAdmissionOutcome> {
  const identity = request.scheduleId
    ? Object.freeze({
      ...request.ingress.identity,
      triggerRef: Object.freeze({ scheduleId: request.scheduleId }),
    })
    : request.ingress.identity;
  const runIdentity = await resolveRunConnectionBindings({
    identity,
    requiredCapabilities: request.manifest.requiredCapabilities,
    tenantRef: request.ingress.tenantRef,
    principal: request.ingress.principalRef,
    connectionIds: request.connectionIds,
    capabilityCatalog: deps.capabilityCatalog,
    connectionLookup: deps.connectionLookup,
  });
  const runId = request.runId ?? randomUUID();
  const admissionDigest = payloadDigest({
    definitionId: request.definitionId,
    revision: request.manifestRecord.revision,
    input: request.input,
    connectionBindings: runIdentity.connectionBindings,
    scheduleId: request.scheduleId,
  });
  const admitted = await deps.runStore.insertAdmission({
    tenantRef: request.ingress.tenantRef,
    principalRef: principalIdOf(request.ingress),
    idempotencyKey: request.idempotencyKey,
    runId,
    requestPayloadDigest: admissionDigest,
    runIdentity,
    approvalState: {},
    policySnapshot: {},
    pinnedManifestRef:
      `${request.definitionId}:${request.manifestRecord.revision}:${request.manifestRecord.manifestDigest}`,
    ...(request.sessionKey === undefined ? {} : { sessionKey: request.sessionKey }),
  });
  if (admitted.outcome === 'replayed') {
    return {
      runId: admitted.runId,
      replayed: true,
      status: 'accepted_locally',
    };
  }
  try {
    await deps.temporal.startRun({
      tenantId: request.ingress.tenantRef,
      idempotencyKey: request.idempotencyKey,
      runId,
      identity: runIdentity,
      definitionRef: {
        definitionId: request.definitionId,
        manifestDigest: request.manifestRecord.manifestDigest,
        handlersDigest: request.manifestRecord.handlersDigest,
      },
      taskQueue: 'interpreter',
      args: [{ definitionRef: request.manifestRecord, input: request.input }],
    });
    await deps.runStore.transitionDispatch(
      request.ingress.tenantRef,
      runId,
      { from: 'dispatch_confirmed', to: 'running' },
    );
    return { runId, replayed: false, status: 'dispatch_confirmed' };
  } catch {
    return { runId, replayed: false, status: 'dispatch_outcome_unknown' };
  }
}

/** Iteratively rejects own prototype-pollution keys before JSON/schema parsing. */
export function rejectPrototypeKeys(value: unknown): void {
  const stack: unknown[] = [value];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current !== 'object' || current === null || seen.has(current)) continue;
    seen.add(current);
    for (const key of Object.keys(current as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw new TypeError(`Prototype key rejected: ${key}`);
      }
      stack.push((current as Record<string, unknown>)[key]);
    }
  }
}

/** Performs a bounded advisory JSON Schema subset check for a manifest. */
export function validateManifestPayload(
  manifest: DefinitionManifest,
  payload: unknown,
): void {
  const schema = manifest.inputJsonSchema;
  if (
    schema.type === 'object' &&
    (payload === null || typeof payload !== 'object' || Array.isArray(payload))
  ) {
    throw new TypeError('Input payload must be an object');
  }
  if (Array.isArray(schema.required)) {
    const record = payload as Record<string, unknown>;
    for (const requiredKey of schema.required) {
      if (!record || !Object.hasOwn(record, requiredKey)) {
        throw new TypeError(`Missing required input field: ${requiredKey}`);
      }
    }
  }
  if (schema.properties) {
    const record = payload as Record<string, unknown>;
    for (const [key, property] of Object.entries(schema.properties)) {
      if (!record || !Object.hasOwn(record, key)) continue;
      const value = record[key];
      if (property.type === 'string' && typeof value !== 'string') {
        throw new TypeError(`Input field ${key} must be a string`);
      }
      if (property.type === 'number' && typeof value !== 'number') {
        throw new TypeError(`Input field ${key} must be a number`);
      }
      if (property.type === 'boolean' && typeof value !== 'boolean') {
        throw new TypeError(`Input field ${key} must be a boolean`);
      }
    }
  }
}

/** Recursively replaces credential-shaped fields before public SSE serialization. */
export function redactRunEventPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactRunEventPayload);
  if (typeof value !== 'object' || value === null) return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    result[key] =
      /secret|password|credential|private[_-]?key|token|authorization|bearer/i.test(key)
        ? '[REDACTED]'
        : redactRunEventPayload(child);
  }
  return result;
}

function rejectRoutePrototypeKeys(value: unknown): void {
  try {
    rejectPrototypeKeys(value);
  } catch {
    throw new PlatformError('VALIDATION_FAILED');
  }
}

function sessionKeyFrom(
  ingress: ResolvedIngress,
  input: unknown,
  sessionIdFallback?: string,
): SessionKey {
  if (!isRecord(input)) throw new PlatformError('VALIDATION_FAILED');
  return {
    tenantRef: ingress.tenantRef,
    entityRef: safeString(input['entityRef'] ?? 'platform', 'entityRef'),
    channel: safeString(input['channel'] ?? 'backstage', 'channel'),
    threadId: safeString(input['threadId'] ?? input['sessionId'] ?? sessionIdFallback, 'threadId'),
    principalRef: principalIdOf(ingress),
    sessionId: safeString(input['sessionId'] ?? sessionIdFallback, 'sessionId'),
  };
}

function memoryScope(
  ingress: ResolvedIngress,
  session: Partial<GovernedMemoryScope> = {},
): GovernedMemoryScope {
  const principalId = principalIdOf(ingress);
  return {
    tenantId: ingress.tenantRef,
    entityRef: session.entityRef ?? 'platform',
    channel: session.channel ?? 'backstage',
    threadId: session.threadId ?? `memory:${principalId}`,
    principalId,
    sessionId: session.sessionId ?? `memory:${principalId}`,
  };
}

function validateUpload(contentType: string, bytes: Buffer): void {
  const allowed = new Set([
    'application/octet-stream',
    'application/json',
    'application/pdf',
    'text/plain',
    'text/csv',
    'image/png',
    'image/jpeg',
  ]);
  if (!allowed.has(contentType)) throw new PlatformError('VALIDATION_FAILED');
  if (bytes.byteLength > 2 * 1024 * 1024) {
    throw new PlatformError('VALIDATION_FAILED', { params: { field: 'byteLength' } });
  }
  const magicMatches =
    (contentType === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (contentType === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    (contentType === 'application/pdf' && bytes.subarray(0, 5).toString('ascii') === '%PDF-') ||
    !['image/png', 'image/jpeg', 'application/pdf'].includes(contentType);
  if (!magicMatches) throw new PlatformError('VALIDATION_FAILED');
}

/** Creates the public REST and SSE routes for Layer 1. */
export function createPublicRouter(deps: PublicRouteDependencies): express.Router {
  const router = express.Router();
  const cursorSecret = deps.cursorSecret ?? randomUUID();

  router.use((req, res, next) => {
    stripUntrustedIdentityHeaders(req, deps.trustedProxyIps);
    const correlationId = requestCorrelationId(req);
    res.locals['correlationId'] = correlationId;
    res.locals['traceId'] = req.header('traceparent')?.split('-')[1] ?? correlationId;
    res.on('finish', () => {
      deps.logger?.info('control-plane request completed', {
        tenantId: res.locals['tenantId'] ?? 'system',
        runId: res.locals['runId'] ?? req.params['runId'] ?? 'system',
        traceId: res.locals['traceId'],
        route: req.route?.path ?? req.path,
        outcome: res.statusCode,
      });
    });
    next();
  });
  const jsonParser = express.json({
    limit: '1mb',
    verify: (req, _res, buffer) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody =
        Buffer.from(buffer);
    },
  });
  router.use((req, res, next) => {
    if (req.path === '/artifacts/upload') {
      next();
      return;
    }
    jsonParser(req, res, next);
  });

  const encodeKeysetCursor = (
    ingress: ResolvedIngress,
    filterHash: string,
    sortOrder: string,
    createdAtUtc: string,
    logicalRunId: string,
  ): string => {
    const payload = JSON.stringify({
      cursorVersion: 1,
      tenantId: ingress.tenantRef,
      filterHash,
      sortOrder,
      createdAtUtc,
      logicalRunId,
    });
    const digest = createHash('sha256').update(`${cursorSecret}:${payload}`).digest('hex');
    return Buffer.from(`${payload}.${digest}`).toString('base64url');
  };

  const decodeKeysetCursor = (
    ingress: ResolvedIngress,
    cursor: string,
    filterHash: string,
    sortOrder: string,
  ): { readonly createdAtUtc: string; readonly logicalRunId: string } => {
    try {
      const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
      const separator = decoded.lastIndexOf('.');
      if (separator < 0) throw new Error('invalid cursor');
      const payload = decoded.slice(0, separator);
      const digest = decoded.slice(separator + 1);
      const expected = createHash('sha256').update(`${cursorSecret}:${payload}`).digest('hex');
      if (
        digest.length !== expected.length ||
        !timingSafeEqual(Buffer.from(digest), Buffer.from(expected))
      ) {
        throw new Error('invalid_cursor');
      }
      const value = JSON.parse(payload) as Record<string, unknown>;
      if (
        value['cursorVersion'] !== 1 ||
        value['tenantId'] !== ingress.tenantRef ||
        value['filterHash'] !== filterHash ||
        value['sortOrder'] !== sortOrder
      ) {
        throw new Error('cursor_scope_mismatch');
      }
      return {
        createdAtUtc: String(value['createdAtUtc']),
        logicalRunId: String(value['logicalRunId']),
      };
    } catch (error) {
      const conflict = error instanceof Error && error.message === 'cursor_scope_mismatch'
        ? new PlatformError('CONFLICT', { params: { reason: 'cursor_scope_mismatch' } })
        : new PlatformError('VALIDATION_FAILED', { params: { field: 'cursor' } });
      throw conflict;
    }
  };

  router.get('/readyz', async (_req, res) => {
    await Promise.all([
      deps.probeDatabase().catch(() => {
        throw new PlatformError('UPSTREAM_UNAVAILABLE');
      }),
      deps.temporal.probe().catch(() => {
        throw new PlatformError('UPSTREAM_UNAVAILABLE');
      }),
    ]);
    res.json({
      status: 'ready',
      critical: { database: 'ready', temporal: 'ready', policy: 'ready' },
      optional: { provider: 'degraded_optional', collector: 'degraded_optional' },
    });
  });

  router.post('/runs', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runAdmit);
    if (!isRecord(req.body) || containsCallerIdentity(req.body)) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    rejectRoutePrototypeKeys(req.body);
    const body = req.body;
    const connectionIds = connectionIdsFrom(body['connectionIds']);
    const idempotencyKey = safeString(
      body['idempotencyKey'] ?? req.header('Idempotency-Key'),
      'idempotencyKey',
    );
    const definitionId = safeString(body['definitionId'], 'definitionId');
    const revision = safeString(body['revision'], 'revision');
    const revisions = await deps.revisionStore.listRevisions(ingress.tenantRef, definitionId);
    const active = revisions.find(record =>
      record.revision === revision &&
      (!('manifestDigest' in body) || record.manifestDigest === body['manifestDigest'])
    );
    if (!active) throw new PlatformError('REVISION_UNAVAILABLE');
    if (!verifyDefinitionManifestDigest(active.manifest as unknown as DefinitionManifest)) {
      throw new PlatformError('CONFLICT');
    }
    const servable = deps.getServableVersions
      ? await deps.getServableVersions()
      : [active.revision];
    if (!servable.includes(active.revision)) throw new PlatformError('MISSING_PINNED_DEPENDENCY');
    const manifest = active.manifest as unknown as DefinitionManifest;
    if (validateGraphIR(manifest).length > 0) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    try {
      validateManifestPayload(manifest, body['input']);
      assertCredentialFreePayload(body['input'], 'run admission payload');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }

    const sessionInput = body['session'];
    const sessionKey = sessionInput === undefined
      ? undefined
      : sessionKeyFrom(ingress, sessionInput);
    const encodedSessionKey = sessionKey === undefined
      ? undefined
      : encodeSessionKey(sessionKey);
    let claimedRunId: string | undefined;
    if (sessionKey !== undefined) {
      claimedRunId = randomUUID();
      const claimed = await deps.sessionStore.claimRun(sessionKey, claimedRunId);
      if (claimed.outcome === 'SESSION_BUSY') {
        if (body['followUp'] === true) {
          const followupId = safeString(
            body['followupId'] ?? idempotencyKey,
            'followupId',
          );
          const queued = await deps.controlPlaneStore.enqueueFollowUp({
            tenantId: ingress.tenantRef,
            sessionKey: encodedSessionKey!,
            followupId,
            principalId: principalIdOf(ingress),
            activeRunId: claimed.activeRunId,
            payloadDigest: payloadDigest(body),
            payload: body,
          });
          if (queued === 'conflict') throw new PlatformError('CONFLICT');
          res.status(202).json({
            queued: true,
            followupId,
            activeRunId: claimed.activeRunId,
            status: queued,
          });
          return;
        }
        throw new PlatformError('SESSION_BUSY', {
          params: { activeRunId: claimed.activeRunId },
        });
      }
    }

    try {
      const outcome = await admitRun(deps, {
        ingress,
        manifest,
        manifestRecord: active,
        definitionId,
        input: body['input'],
        idempotencyKey,
        connectionIds,
        ...(encodedSessionKey === undefined ? {} : { sessionKey: encodedSessionKey }),
        ...(claimedRunId === undefined ? {} : { runId: claimedRunId }),
      });
      res.locals['runId'] = outcome.runId;
      res.status(202).json(outcome);
    } catch (error) {
      if (sessionKey !== undefined && claimedRunId !== undefined) {
        await deps.sessionStore.releaseRun(sessionKey, claimedRunId);
      }
      if (error instanceof ConnectionBindingResolutionError) {
        throw new PlatformError(
          error.status === 403
            ? 'FORBIDDEN'
            : error.status === 404
              ? 'NOT_FOUND'
              : 'VALIDATION_FAILED',
        );
      }
      if (
        typeof error === 'object' && error !== null &&
        'code' in error &&
        (error as { code?: unknown }).code === 'IDEMPOTENCY_CONFLICT'
      ) {
        throw new PlatformError('IDEMPOTENCY_CONFLICT');
      }
      throw error;
    }
  });

  router.get('/runs/:runId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    res.locals['runId'] = req.params.runId;
    res.json(await requireOwnedRun(deps, ingress, req.params.runId));
  });

  router.get('/runs/:runId/events', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const runId = req.params.runId;
    res.locals['runId'] = runId;
    await requireOwnedRun(deps, ingress, runId);
    const lastEventId = req.header('Last-Event-ID');
    let afterSeq = 0;
    let abandonedSequences: number[] = [];
    const replayEvents = deps.runStore.listEvents
      ? await deps.runStore.listEvents(ingress.tenantRef, runId, 0)
      : [];
    abandonedSequences = replayEvents
      .filter(event => event.type === 'sequence_abandoned')
      .map(event => event.seq);
    if (lastEventId) {
      afterSeq = decodeRunEventCursor(lastEventId, {
        tenantRef: ingress.tenantRef,
        runId,
      }, abandonedSequences).seq;
    }
    const events = deps.runStore.listEvents
      ? await deps.runStore.listEvents(ingress.tenantRef, runId, afterSeq)
      : [];
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keepalive');
    res.flushHeaders();
    res.write(': keepalive\n\n');
    let previousSeq = afterSeq;
    try {
      for (const event of events) {
        if (event.seq > previousSeq + 1 && !abandonedSequences.includes(previousSeq + 1)) {
          const gap = {
            eventId: `abandoned:${previousSeq + 1}:${event.seq - 1}`,
            runId,
            seq: previousSeq + 1,
            type: 'sequence_abandoned',
            payload: { fromSeq: previousSeq + 1, toSeq: event.seq - 1 },
          };
          res.write('event: sequence_abandoned\n');
          res.write(`data: ${JSON.stringify(gap)}\n\n`);
        }
        res.write(`id: ${event.eventId}\n`);
        res.write(`event: ${event.type}\n`);
        res.write(`data: ${JSON.stringify({
          ...event,
          payload: redactRunEventPayload(event.payload),
        })}\n\n`);
        previousSeq = event.seq;
      }
    } catch (error) {
      writeSseRunError(res, error);
    } finally {
      res.end();
    }
  });

  router.get('/runs', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const sortOrder = req.query['sort'] === 'oldest' ? 'oldest' : 'newest';
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : '';
    const search = typeof req.query['search'] === 'string'
      ? req.query['search'].slice(0, 200)
      : '';
    const filterHash = createHash('sha256')
      .update(JSON.stringify([status, search]))
      .digest('hex');
    const limit = Math.min(100, Math.max(1, Number(req.query['limit']) || 25));
    const cursor = typeof req.query['cursor'] === 'string'
      ? decodeKeysetCursor(ingress, req.query['cursor'], filterHash, sortOrder)
      : undefined;
    const records = deps.listRuns
      ? await deps.listRuns(ingress.tenantRef, principalIdOf(ingress), limit + 1)
      : [];
    const filtered = records.filter(record =>
      record.applicationOwned.tenantRef === ingress.tenantRef &&
      record.applicationOwned.principalRef === principalIdOf(ingress) &&
      (!status || record.temporalProjection.status === status) &&
      (!search || JSON.stringify(record).toLowerCase().includes(search.toLowerCase()))
    );
    const ordered = [...filtered].sort((left, right) => {
      const leftTime = (left.applicationOwned as unknown as { createdAtUtc?: string }).createdAtUtc ?? '';
      const rightTime = (right.applicationOwned as unknown as { createdAtUtc?: string }).createdAtUtc ?? '';
      return sortOrder === 'oldest'
        ? leftTime.localeCompare(rightTime)
        : rightTime.localeCompare(leftTime);
    });
    const startIndex = cursor
      ? ordered.findIndex(record =>
          record.applicationOwned.runId === cursor.logicalRunId &&
          String((record.applicationOwned as unknown as { createdAtUtc?: string }).createdAtUtc ?? '') === cursor.createdAtUtc
        ) + 1
      : 0;
    const page = ordered.slice(
      startIndex < 0 ? 0 : startIndex,
      (startIndex < 0 ? 0 : startIndex) + limit,
    );
    const last = page.at(-1);
    const endIndex = startIndex < 0 ? limit : startIndex + limit;
    const nextCursor = page.length === limit && ordered.length > endIndex && last
      ? encodeKeysetCursor(
          ingress,
          filterHash,
          sortOrder,
          String((last.applicationOwned as unknown as { createdAtUtc?: string }).createdAtUtc ?? ''),
          last.applicationOwned.runId,
        )
      : undefined;
    res.json({
      items: page.map(record => ({
        runId: record.applicationOwned.runId,
        status: record.temporalProjection.status,
        terminalOutcome: record.temporalProjection.terminalOutcome,
      })),
      nextCursor,
    });
  });

  router.get('/runs/:runId/reconcile', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    if (run.temporalProjection.status !== 'dispatch_outcome_unknown') {
      res.json({
        dispatchOutcome: 'confirmed',
        status: run.temporalProjection.status,
        reconciliationRequired: false,
      });
      return;
    }
    try {
      await deps.temporal.queryRun(
        deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
        'getStatus',
      );
      res.json({ dispatchOutcome: 'confirmed_start', reconciliationRequired: false });
    } catch {
      throw new PlatformError('DISPATCH_OUTCOME_UNKNOWN');
    }
  });

  router.post('/runs/:runId/cancel', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runControl);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    try {
      await deps.temporal.cancelRun(
        deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
      );
      res.json({ status: 'requested', outcome: 'stopping' });
    } catch {
      throw new PlatformError('DISPATCH_OUTCOME_UNKNOWN');
    }
  });

  router.post('/runs/:runId/approvals/:waitId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.approvalSettle);
    const run = await requireTenantRun(deps, ingress, req.params.runId);
    const request = await deps.approvalStore.get(ingress.tenantRef, req.params.waitId);
    if (!request || request.runId !== run.applicationOwned.runId) {
      throw new PlatformError('NOT_FOUND');
    }
    const approverPrincipalId = principalIdOf(ingress);
    if (
      approverPrincipalId === request.requesterPrincipalId &&
      request.approvals.some(requirement => requirement.separationOfDuties)
    ) {
      throw new PlatformError('FORBIDDEN');
    }
    const body = isRecord(req.body) ? req.body : {};
    const outcome = body['decision'];
    if (outcome !== 'approve' && outcome !== 'reject' && outcome !== 'modify') {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const decision: ApprovalDecision = {
      approvalId: request.approvalId,
      tenantId: request.tenantId,
      runId: request.runId,
      checkpointId: request.checkpointId,
      attempt: request.attempt,
      payloadDigest: safeString(body['approvalDigest'], 'approvalDigest'),
      connectorRevisionDigest: request.connectorRevisionDigest,
      outcome,
      approverPrincipalId,
      decidedAt: new Date().toISOString(),
      ...(typeof body['expectedVersion'] === 'number'
        ? { expectedVersion: body['expectedVersion'] }
        : { expectedVersion: request.version }),
      ...(Object.hasOwn(body, 'editedInput') ? { modifiedArgs: body['editedInput'] } : {}),
    };
    const settlement = await deps.approvalStore.settle(request, decision);
    if (settlement !== 'settled') throw new PlatformError('CONFLICT');
    try {
      await deps.temporal.signalRun(
        deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
        'approval.resolved',
        [Object.freeze(decision)],
      );
    } catch {
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
    res.json({
      resolved: true,
      decision: outcome,
      approverPrincipalId,
    });
  });

  router.post('/runs/:runId/clarifications/:waitId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.clarificationSettle);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    rejectRoutePrototypeKeys(req.body);
    const clarification = await deps.controlPlaneStore.getClarification(
      ingress.tenantRef,
      req.params.waitId,
      run.applicationOwned.runId,
    );
    if (!clarification) throw new PlatformError('NOT_FOUND');
    const body = isRecord(req.body) ? req.body : {};
    const settlement = await deps.controlPlaneStore.settleClarification({
      tenantId: ingress.tenantRef,
      clarificationId: clarification.clarificationId,
      runId: clarification.runId,
      expectedVersion: clarification.version,
      expectedDigest: safeString(body['payloadDigest'], 'payloadDigest'),
      responderPrincipalId: principalIdOf(ingress),
      response: body['answer'],
    });
    if (settlement !== 'settled') throw new PlatformError('CONFLICT');
    try {
      await deps.temporal.signalRun(
        deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
        'clarification.resolved',
        [{
          clarificationId: clarification.clarificationId,
          actorPrincipalId: principalIdOf(ingress),
          value: body['answer'],
        }],
      );
    } catch {
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
    res.json({ resolved: true });
  });

  router.post('/runs/:runId/reauth/:waitId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runControl);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    const body = isRecord(req.body) ? req.body : {};
    const connectionId = safeString(body['connectionId'], 'connectionId');
    const consentRef = safeString(body['consentRef'], 'consentRef');
    await deps.temporal.signalRun(
      deriveWorkflowId(
        ingress.tenantRef,
        run.applicationOwned.admissionIdempotencyKey,
      ),
      'reauthCompleted',
      [{ connectionId, consentRef }],
    );
    res.json({ state: 'verification_pending', resumed: false });
  });

  router.get('/sessions/:sessionId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.sessionRead);
    const key = sessionKeyFrom(ingress, req.query, req.params.sessionId);
    const session = await deps.sessionStore.get(key);
    if (!session) throw new PlatformError('NOT_FOUND');
    res.json(session);
  });

  router.get('/sessions/:sessionId/transcript', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.sessionRead);
    const key = sessionKeyFrom(ingress, req.query, req.params.sessionId);
    res.json({
      items: await deps.sessionStore.listTranscript(
        key,
        typeof req.query['branch'] === 'string' ? req.query['branch'] : 'main',
      ),
    });
  });

  router.post('/sessions/:sessionId/follow-ups', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.sessionWrite);
    const key = sessionKeyFrom(ingress, req.body, req.params.sessionId);
    const session = await deps.sessionStore.get(key);
    if (!session?.activeRunId) throw new PlatformError('CONFLICT');
    const followupId = safeString(req.body?.['followupId'] ?? randomUUID(), 'followupId');
    const result = await deps.controlPlaneStore.enqueueFollowUp({
      tenantId: ingress.tenantRef,
      sessionKey: encodeSessionKey(key),
      followupId,
      principalId: principalIdOf(ingress),
      activeRunId: session.activeRunId,
      payloadDigest: payloadDigest(req.body),
      payload: req.body,
    });
    if (result === 'conflict') throw new PlatformError('CONFLICT');
    res.status(202).json({ followupId, status: result, activeRunId: session.activeRunId });
  });

  router.get('/schedules', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.scheduleRead);
    res.json({
      items: await deps.controlPlaneStore.listSchedules(
        ingress.tenantRef,
        principalIdOf(ingress),
      ),
    });
  });

  router.post('/schedules', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.scheduleManage);
    if (
      !isRecord(req.body) ||
      containsCallerIdentity(req.body) ||
      Object.hasOwn(req.body, 'executionPrincipal') ||
      Object.hasOwn(req.body, 'ownerPrincipal')
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    rejectRoutePrototypeKeys(req.body);
    assertCredentialFreePayload(req.body, 'schedule definition');
    const target = req.body['target'];
    if (
      !isRecord(target) ||
      typeof target['definitionId'] !== 'string' ||
      !Object.hasOwn(target, 'input')
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const revision = safeString(req.body['revision'], 'revision');
    const revisions = await deps.revisionStore.listRevisions(
      ingress.tenantRef,
      target['definitionId'],
    );
    const pinned = revisions.find(record =>
      record.revision === revision &&
      (typeof target['manifestDigest'] !== 'string' ||
        record.manifestDigest === target['manifestDigest'])
    );
    if (!pinned) throw new PlatformError('REVISION_UNAVAILABLE');
    const targetManifest = pinned.manifest as unknown as DefinitionManifest;
    if (
      !verifyDefinitionManifestDigest(targetManifest) ||
      validateGraphIR(targetManifest).length > 0
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    try {
      validateManifestPayload(targetManifest, target['input']);
      assertCredentialFreePayload(target['input'], 'schedule input');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const schedule = {
      scheduleId: safeString(req.body['scheduleId'] ?? randomUUID(), 'scheduleId'),
      tenantId: ingress.tenantRef,
      ownerPrincipalId: principalIdOf(ingress),
      spec: req.body['spec'],
      revision,
      target,
      connectionIds: [...(connectionIdsFrom(req.body['connectionIds']) ?? [])],
    };
    const creation = await deps.controlPlaneStore.createSchedule(schedule);
    if (creation === 'existing') {
      const existing = await deps.controlPlaneStore.getSchedule(
        ingress.tenantRef,
        principalIdOf(ingress),
        schedule.scheduleId,
      );
      if (!existing) throw new PlatformError('CONFLICT');
      res.status(200).json(existing);
      return;
    }
    try {
      await deps.temporal.createSchedule({
        scheduleId: schedule.scheduleId,
        spec: schedule.spec,
        action: {
          type: 'startWorkflow',
          workflowType: 'executeGraphWorkflow',
          taskQueue: 'interpreter',
          args: [schedule],
        },
      });
      await deps.controlPlaneStore.updateScheduleStatus({
        tenantId: schedule.tenantId,
        ownerPrincipalId: schedule.ownerPrincipalId,
        scheduleId: schedule.scheduleId,
        expectedVersion: 0,
        status: 'active',
      });
      res.status(202).json({ ...schedule, status: 'active', version: 1 });
    } catch {
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
  });

  router.post('/schedules/:scheduleId/:action', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.scheduleManage);
    const action = req.params.action;
    if (!['pause', 'resume', 'trigger', 'delete'].includes(action)) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const schedule = await deps.controlPlaneStore.getSchedule(
      ingress.tenantRef,
      principalIdOf(ingress),
      req.params.scheduleId,
    );
    if (!schedule) throw new PlatformError('NOT_FOUND');
    if (action === 'trigger' && schedule.status === 'paused') {
      throw new PlatformError('CONFLICT');
    }
    const temporalAction = action === 'resume' ? 'unpause' : action;
    await deps.temporal.controlSchedule(
      schedule.scheduleId,
      temporalAction as 'pause' | 'unpause' | 'trigger' | 'delete',
    );
    const status: ControlPlaneScheduleRecord['status'] =
      action === 'pause' ? 'paused' : action === 'delete' ? 'deleted' : 'active';
    if (await deps.controlPlaneStore.updateScheduleStatus({
      tenantId: ingress.tenantRef,
      ownerPrincipalId: principalIdOf(ingress),
      scheduleId: schedule.scheduleId,
      expectedVersion: schedule.version,
      status,
    }) !== 'updated') {
      throw new PlatformError('CONFLICT');
    }
    res.status(action === 'trigger' ? 202 : 200).json({
      scheduleId: schedule.scheduleId,
      action,
    });
  });

  router.post('/webhooks/:adapter', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.webhookAdmit);
    if (!deps.verifyWebhook) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const verified = await deps.verifyWebhook(req, req.params.adapter);
    const deliveryId = safeString(
      req.header('X-AI-Crew-Delivery-ID'),
      'deliveryId',
    );
    const result = await deps.controlPlaneStore.admitWebhook({
      tenantId: ingress.tenantRef,
      adapter: req.params.adapter,
      deliveryId,
      servicePrincipalId: verified.principalId,
      payloadDigest: verified.payloadDigest,
    });
    if (result !== 'admitted') throw new PlatformError('CONFLICT');
    res.status(202).json({
      accepted: true,
      adapter: req.params.adapter,
      deliveryId,
      outcome: 'admitted',
    });
  });

  router.post(
    '/artifacts/upload',
    express.raw({ type: '*/*', limit: '2mb' }),
    async (req, res) => {
      const ingress = await resolveAuthenticatedIngress(deps, req);
      await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.artifactUpload);
      const runId = safeString(req.header('X-AI-Crew-Run-ID'), 'runId');
      await requireOwnedRun(deps, ingress, runId);
      if (!Buffer.isBuffer(req.body) || !deps.artifactSink) {
        throw new PlatformError('DEPENDENCY_UNAVAILABLE');
      }
      const body = req.body;
      const contentType = req.header('Content-Type') ?? 'application/octet-stream';
      validateUpload(contentType, body);
      const sha256 = createHash('sha256').update(body).digest('hex');
      const declaredSha256 = req.header('X-AI-Crew-SHA256');
      if (
        declaredSha256 !== undefined &&
        (!/^[0-9a-f]{64}$/.test(declaredSha256) ||
          !timingSafeEqual(
            Buffer.from(declaredSha256, 'hex'),
            Buffer.from(sha256, 'hex'),
          ))
      ) {
        throw new PlatformError('CONFLICT');
      }
      const metadata = await deps.artifactSink.put({
        sha256,
        byteLength: body.byteLength,
        tenantRef: ingress.tenantRef,
        runId,
        contentType,
        bytes: new Uint8Array(body),
      });
      if (deps.artifactSink.publish) {
        await deps.artifactSink.publish(ingress.tenantRef, runId, sha256);
      } else {
        throw new PlatformError('DEPENDENCY_UNAVAILABLE');
      }
      res.status(201).json(metadata);
    },
  );

  router.get('/runs/:runId/artifacts/:sha256', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.artifactRead);
    await requireOwnedRun(deps, ingress, req.params.runId);
    if (!deps.artifactSink) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const metadata = await deps.artifactSink.getMetadata(
      ingress.tenantRef,
      req.params.runId,
      req.params.sha256,
    );
    if (!metadata) throw new PlatformError('NOT_FOUND');
    const bytes = await deps.artifactSink.read(
      ingress.tenantRef,
      req.params.runId,
      req.params.sha256,
    );
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Type', metadata.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(bytes));
  });

  router.get('/usage/runs/:runId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.usageRead);
    await requireOwnedRun(deps, ingress, req.params.runId);
    if (!deps.finOpsSummary) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    res.json(await deps.finOpsSummary(ingress.tenantRef, req.params.runId));
  });

  router.get('/operator/fleet-health', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.operatorRead);
    await deps.probeDatabase();
    await deps.temporal.probe();
    res.json({
      queues: [],
      workers: [],
      retentionCeilingDays: 35,
      status: 'ready',
      tenantId: ingress.tenantRef,
      sources: { temporal: 'ready', workerMetrics: 'unknown', visibility: 'ready' },
    });
  });

  router.post('/operator/retention/:runId/recover', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.operatorRecover);
    await requireOwnedRun(deps, ingress, req.params.runId);
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    await deps.auditAction(ingress, 'operator.retention.recovery_requested', {
      runId: req.params.runId,
      action: req.body?.['action'] ?? 'extend',
    });
    res.json({ runId: req.params.runId, action: 'requested', audited: true });
  });

  router.get('/memory', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.memoryRead);
    const query = typeof req.query['query'] === 'string' ? req.query['query'] : '';
    res.json({ items: await deps.memory.search(memoryScope(ingress), query) });
  });

  router.post('/memory/:memoryId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.memoryWrite);
    rejectRoutePrototypeKeys(req.body);
    const body = isRecord(req.body) ? req.body : {};
    const scope = memoryScope(ingress);
    if (body['expectedRevision'] !== undefined) {
      const updated = await deps.memory.update(
        scope,
        req.params.memoryId,
        Number(body['expectedRevision']),
        safeString(body['text'], 'text'),
      );
      if (updated !== 'ok') throw new PlatformError('CONFLICT');
      res.json({ memoryId: req.params.memoryId, updated: true });
      return;
    }
    const type = body['type'];
    if (!['Policy', 'Preference', 'Fact', 'Episodic'].includes(String(type))) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const record = await deps.memory.stage({
      candidateId: req.params.memoryId,
      scope,
      type: type as 'Policy' | 'Preference' | 'Fact' | 'Episodic',
      provenance: 'USER_EXPLICIT',
      text: safeString(body['text'], 'text'),
      standingPreferenceIntent: body['standingPreferenceIntent'] === true,
      sourceIds: Array.isArray(body['sourceIds'])
        ? body['sourceIds'].map(String)
        : [],
    });
    res.status(202).json(record);
  });

  router.delete('/memory/:memoryId', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.memoryForget);
    const result = await deps.memory.erase(memoryScope(ingress), req.params.memoryId);
    if (result === 'not_found') throw new PlatformError('NOT_FOUND');
    res.status(202).json({ memoryId: req.params.memoryId, state: result });
  });

  router.post('/runs/:runId/feedback', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.feedbackWrite);
    await requireOwnedRun(deps, ingress, req.params.runId);
    const body = isRecord(req.body) ? req.body : {};
    assertCredentialFreePayload(body, 'operator feedback');
    const turnId = safeString(body['turnId'] ?? 'current', 'turnId');
    const vote = safeString(body['vote'], 'vote');
    if (!['up', 'down', 'positive', 'negative'].includes(vote)) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const principal = principalIdOf(ingress);
    const scoreId = createHash('sha256')
      .update(`${ingress.tenantRef}:${principal}:${req.params.runId}:${turnId}`)
      .digest('hex');
    const result = await deps.controlPlaneStore.putFeedback({
      tenantId: ingress.tenantRef,
      scoreId,
      principalId: principal,
      runId: req.params.runId,
      turnId,
      vote,
      details: body,
    });
    res.json({ ...result, tenantId: ingress.tenantRef, principal, runId: req.params.runId, turnId, vote });
  });

  router.get('/goals', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    res.json({ items: [], status: 'empty', tenantId: ingress.tenantRef });
  });

  router.get('/voice/status', async (req, res) => {
    await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    res.json({ adapterAvailable: false, supported: false, state: 'disabled' });
  });

  router.post('/policy/recovery', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.policyRecover);
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    await deps.auditAction(ingress, 'policy.recovery_requested', {});
    res.json({ recovered: false, state: 'pending_review', audited: true });
  });

  wrapAsyncRouteHandlers(router);
  router.use(platformErrorMiddleware);
  return router;
}
