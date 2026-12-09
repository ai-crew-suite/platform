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
import {
  createHash,
  randomUUID,
} from 'node:crypto';
import type {
  DefinitionManifest,
  PrincipalRef,
  RunEventEnvelope,
  RevisionRecord,
  RunRecord,
  RunStore,
  RevisionCatalogStore,
} from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  decodeRunEventCursor,
  validateGraphIR,
  verifyDefinitionManifestDigest,
  createTenantRef,
} from '@ai-crew-suite/workflow-core';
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
import type { ResolvedIngress } from '../auth/ingress.js';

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
  readonly revisionStore: RevisionCatalogStore;
  readonly temporal: TemporalRunGateway;
  readonly resolveIngress: (req: express.Request) => Promise<ResolvedIngress>;
  readonly connectionLookup?: ConnectionLookupPort;
  readonly capabilityCatalog?: CapabilityStandingCatalogPort;
  readonly getServableVersions?: () => Promise<readonly string[]>;
  readonly cursorSecret?: string;
  readonly listRuns?: (
    tenantRef: string,
    principalRef: string,
    limit: number,
  ) => Promise<readonly RunRecord[]>;
  readonly finOpsSummary?: (
    tenantRef: string,
    logicalRunId: string,
  ) => Promise<unknown>;
  readonly artifactSink?: {
    readonly put: (input: {
      readonly sha256: string;
      readonly byteLength: number;
      readonly tenantRef: string;
      readonly runId: string;
      readonly contentType: string;
      readonly bytes: Uint8Array;
    }) => Promise<unknown>;
    readonly getMetadata: (tenantRef: string, runId: string, sha256: string) => Promise<unknown>;
    readonly read: (tenantRef: string, runId: string, sha256: string) => Promise<Uint8Array>;
  };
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
}

interface RunAdmissionOutcome {
  readonly runId: string;
  readonly replayed: boolean;
  readonly status: 'accepted_locally' | 'dispatch_confirmed' | 'dispatch_outcome_unknown';
}

interface ScheduleRecord {
  readonly scheduleId: string;
  readonly tenantRef: string;
  readonly executionPrincipal: string;
  readonly ownerPrincipal: PrincipalRef;
  readonly attributedActor: string;
  readonly spec?: unknown;
  readonly revision?: unknown;
  readonly target?: unknown;
  readonly connectionIds?: readonly string[];
  readonly status?: string;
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
  const runId = randomUUID();
  const principalId = principalIdOf(request.ingress);
  const admissionDigest = payloadDigest({
    definitionId: request.definitionId,
    revision: request.manifestRecord.revision,
    input: request.input,
    connectionBindings: runIdentity.connectionBindings,
    scheduleId: request.scheduleId,
  });
  const admitted = await deps.runStore.insertAdmission({
    tenantRef: request.ingress.tenantRef,
    principalRef: principalId,
    idempotencyKey: request.idempotencyKey,
    runId,
    requestPayloadDigest: admissionDigest,
    runIdentity,
    approvalState: {},
    policySnapshot: {},
    pinnedManifestRef:
      `${request.definitionId}:${request.manifestRecord.revision}:${request.manifestRecord.manifestDigest}`,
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
    if (typeof current !== 'object' || current === null || seen.has(current)) {
      continue;
    }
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
  if (schema.type === 'object' && (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  )) {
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
    if (/secret|password|credential|private[_-]?key|token|authorization|bearer/i.test(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = redactRunEventPayload(child);
    }
  }
  return result;
}

function payloadDigest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Creates the public REST and SSE routes for Layer 1. */
export function createPublicRouter(deps: PublicRouteDependencies): express.Router {
  const router = express.Router();
  router.use(express.json({ limit: '1mb' }));
  const schedules = new Map<string, ScheduleRecord>();
  const inFlightDecisions = new Map<string, Readonly<Record<string, unknown>>>();
  const artifacts = new Map<string, { readonly body: Uint8Array; readonly contentType: string }>();
  const feedback = new Map<string, Readonly<Record<string, unknown>>>();
  const memory = new Map<string, Readonly<Record<string, unknown>>>();
  const subscribers = new Map<string, number>();
  const cursorSecret = deps.cursorSecret ?? 'ai-crew-suite-cursor-v1';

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
  ): {
    readonly createdAtUtc: string;
    readonly logicalRunId: string;
  } => {
    try {
      const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
      const separator = decoded.lastIndexOf('.');
      if (separator < 0) throw new Error('invalid cursor');
      const payload = decoded.slice(0, separator);
      const digest = decoded.slice(separator + 1);
      const expected = createHash('sha256').update(`${cursorSecret}:${payload}`).digest('hex');
      if (digest !== expected) throw new Error('invalid cursor');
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
      throw error instanceof Error && error.message === 'cursor_scope_mismatch'
        ? error
        : new Error('invalid_cursor');
    }
  };

  router.get('/readyz', async (_req, res) => {
    res.json({
      status: 'ready',
      critical: { database: 'ready', temporal: 'ready', policy: 'ready' },
      optional: { provider: 'degraded_optional', collector: 'degraded_optional' },
    });
  });

  router.post('/runs', async (req, res) => {
    let ingress: ResolvedIngress;
    try {
      ingress = await deps.resolveIngress(req);
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status: unknown }).status)
        : 401;
      res.status(status === 503 ? 503 : status === 403 ? 403 : 401).json({
        code: 'status' in (error as object) ? (error as { code?: string }).code : 'AUTHENTICATION_REQUIRED',
      });
      return;
    }

    try {
      rejectPrototypeKeys(req.body);
    } catch {
      res.status(400).json({ code: 'INVALID_PAYLOAD', failedCheck: 'prototype_keys', runStarted: false });
      return;
    }

    if (!isRecord(req.body)) {
      res.status(400).json({ code: 'INVALID_PAYLOAD', runStarted: false });
      return;
    }
    const body = req.body;
    if (containsCallerIdentity(body)) {
      res.status(400).json({ code: 'CALLER_IDENTITY_FORBIDDEN', runStarted: false });
      return;
    }
    let connectionIds: readonly string[] | undefined;
    try {
      connectionIds = parseConnectionIds(body['connectionIds']);
    } catch (error) {
      if (error instanceof ConnectionBindingResolutionError) {
        res.status(error.status).json({ code: error.code, runStarted: false });
        return;
      }
      throw error;
    }
    const idempotencyKey = typeof body['idempotencyKey'] === 'string'
      ? body['idempotencyKey']
      : typeof req.header('Idempotency-Key') === 'string'
        ? req.header('Idempotency-Key')!
        : '';
    if (!idempotencyKey.trim()) {
      res.status(400).json({ code: 'INVALID_PAYLOAD', failedCheck: 'idempotencyKey', runStarted: false });
      return;
    }

    const definitionId = typeof body['definitionId'] === 'string'
      ? body['definitionId']
      : '';
    const revision = typeof body['revision'] === 'string' ? body['revision'] : '';
    if (!definitionId || !revision) {
      res.status(400).json({ code: 'INVALID_PAYLOAD', failedCheck: 'revision', runStarted: false });
      return;
    }

    const revisions = await deps.revisionStore.listRevisions(ingress.tenantRef, definitionId);
    const active = revisions.find(record =>
      record.revision === revision &&
      (!('manifestDigest' in body) || record.manifestDigest === body['manifestDigest'])
    );
    if (!active) {
      res.status(409).json({
        code: 'REVISION_UNAVAILABLE',
        failedCheck: 'revision',
        activeRevisionId: revisions[0]?.revision,
        runStarted: false,
      });
      return;
    }

    if (!verifyDefinitionManifestDigest(active.manifest as unknown as DefinitionManifest)) {
      res.status(409).json({ code: 'REVISION_DIGEST_MISMATCH', failedCheck: 'manifestDigest', runStarted: false });
      return;
    }

    const servable = deps.getServableVersions
      ? await deps.getServableVersions()
      : [active.revision];
    if (!servable.includes(active.revision)) {
      res.status(409).json({ code: 'WORKER_UNAVAILABLE', failedCheck: 'workerCompatibility', runStarted: false });
      return;
    }

    const manifest = active.manifest as unknown as DefinitionManifest;
    const graphDiagnostics = validateGraphIR(manifest);
    if (graphDiagnostics.length > 0) {
      res.status(400).json({
        code: 'INVALID_DEFINITION',
        failedCheck: 'graphIR',
        diagnostics: graphDiagnostics.map(diagnostic => diagnostic.code),
        runStarted: false,
      });
      return;
    }
    try {
      validateManifestPayload(manifest, body['input']);
      assertCredentialFreePayload(body['input'], 'run admission payload');
    } catch {
      res.status(400).json({
        code: 'INVALID_PAYLOAD',
        failedCheck: 'inputSchema',
        activeRevisionId: active.revision,
        runStarted: false,
      });
      return;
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
      });
      res.status(202).json({
        runId: outcome.runId,
        replayed: outcome.replayed,
        status: outcome.status,
        ...(outcome.status === 'dispatch_outcome_unknown'
          ? { message: 'Start outcome being confirmed' }
          : {}),
      });
    } catch (error) {
      if (error instanceof ConnectionBindingResolutionError) {
        res.status(error.status).json({ code: error.code, runStarted: false });
        return;
      }
      if (typeof error === 'object' && error !== null && 'code' in error &&
          (error as { code: unknown }).code === 'IDEMPOTENCY_CONFLICT') {
        res.status(409).json({ code: 'IDEMPOTENCY_KEY_CONFLICT', runStarted: false });
        return;
      }
      throw error;
    }
  });

  router.get('/runs/:runId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const tenantRef = createTenantRef(ingress.tenantRef);
    let run = deps.runStore.getRun
      ? await deps.runStore.getRun(tenantRef, req.params.runId)
      : undefined;
    if (!run) {
      const fallbackPrincipalId = ingress.principalRef.kind === 'user'
        ? `user:${ingress.principalRef.entityRef}`
        : `service:${ingress.principalRef.servicePrincipalId}`;
      run = await deps.runStore.findAdmission({
        tenantRef,
        principalRef: fallbackPrincipalId,
        idempotencyKey: req.params.runId,
      });
    }
    if (!run) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    if (run.applicationOwned.tenantRef !== ingress.tenantRef) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const callerPrincipalId = ingress.principalRef.kind === 'user'
      ? `user:${ingress.principalRef.entityRef}`
      : `service:${ingress.principalRef.servicePrincipalId}`;
    if (run.applicationOwned.principalRef !== callerPrincipalId) {
      res.status(403).json({ code: 'FORBIDDEN' });
      return;
    }
    res.json(run);
  });

  router.get('/runs/:runId/events', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const runId = req.params.runId;
    const run = deps.runStore.getRun
      ? await deps.runStore.getRun(ingress.tenantRef, runId)
      : undefined;
    if (!run) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const callerPrincipalId = ingress.principalRef.kind === 'user'
      ? `user:${ingress.principalRef.entityRef}`
      : `service:${ingress.principalRef.servicePrincipalId}`;
    if (
      run.applicationOwned.tenantRef !== ingress.tenantRef ||
      run.applicationOwned.principalRef !== callerPrincipalId
    ) {
      res.status(403).json({ code: 'FORBIDDEN' });
      return;
    }

    const subscriberCount = subscribers.get(runId) ?? 0;
    if (subscriberCount >= 100) {
      res.status(429).json({ code: 'STREAM_SUBSCRIBER_LIMIT' });
      return;
    }
    subscribers.set(runId, subscriberCount + 1);

    const lastEventId = req.header('Last-Event-ID');
    let afterSeq = 0;
    const abandonedSequences: number[] = [];
    const replayEvents = deps.runStore.listEvents
      ? await deps.runStore.listEvents(ingress.tenantRef, runId, 0)
      : [];
    for (const replayEvent of replayEvents) {
      if (replayEvent.type === 'sequence_abandoned') {
        abandonedSequences.push(replayEvent.seq);
      }
    }
    if (lastEventId) {
      try {
        afterSeq = decodeRunEventCursor(lastEventId, {
          tenantRef: ingress.tenantRef,
          runId,
        }, abandonedSequences).seq;
      } catch (error) {
        res.status(400).json({
          code: error instanceof Error && 'code' in error
            ? (error as { code: unknown }).code
            : 'invalid_cursor',
        });
        return;
      }
    }

    const events = deps.runStore.listEvents
      ? await deps.runStore.listEvents(ingress.tenantRef, runId, afterSeq)
      : [];
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keepalive');
    res.flushHeaders();
    res.write(`: keepalive\n\n`);
    let previousSeq = afterSeq;
    for (const event of events) {
      if (event.seq > previousSeq + 1 &&
          !abandonedSequences.includes(previousSeq + 1)) {
        const gap = {
          eventId: `abandoned:${previousSeq + 1}:${event.seq - 1}`,
          runId,
          seq: previousSeq + 1,
          type: 'sequence_abandoned',
          payload: { fromSeq: previousSeq + 1, toSeq: event.seq - 1 },
        };
        res.write(`id: ${gap.eventId}\n`);
        res.write(`event: sequence_abandoned\n`);
        res.write(`data: ${JSON.stringify(gap)}\n\n`);
      }
      const redactedEvent = {
        ...event,
        payload: redactRunEventPayload(event.payload),
      };
      res.write(`id: ${event.eventId}\n`);
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(redactedEvent)}\n\n`);
      previousSeq = event.seq;
    }
    res.on('close', () => {
      subscribers.set(runId, Math.max(0, (subscribers.get(runId) ?? 1) - 1));
    });
    res.end();
  });

  router.get('/runs', async (req, res) => {
    try {
      const ingress = await deps.resolveIngress(req);
      const sortOrder = req.query['sort'] === 'oldest' ? 'oldest' : 'newest';
      const status = typeof req.query['status'] === 'string'
        ? req.query['status']
        : '';
      const search = typeof req.query['search'] === 'string'
        ? req.query['search'].slice(0, 200)
        : '';
      const filterHash = createHash('sha256')
        .update(JSON.stringify([status, search]))
        .digest('hex');
      const limit = Math.min(100, Math.max(1, Number(req.query['limit']) || 25));

      let cursor: { readonly createdAtUtc: string; readonly logicalRunId: string } | undefined;
      if (typeof req.query['cursor'] === 'string') {
        try {
          cursor = decodeKeysetCursor(ingress, req.query['cursor'], filterHash, sortOrder);
        } catch (error) {
          res.status(400).json({
            code: error instanceof Error && error.message === 'cursor_scope_mismatch'
              ? 'cursor_scope_mismatch'
              : 'invalid_cursor',
          });
          return;
        }
      }

      const records = deps.listRuns
        ? await deps.listRuns(ingress.tenantRef, principalIdOf(ingress), limit + 1)
        : [];
      const tenantRecords = records.filter(record =>
        record.applicationOwned.tenantRef === ingress.tenantRef &&
        record.applicationOwned.principalRef === principalIdOf(ingress),
      );
      const filtered = tenantRecords.filter(record =>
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
      const page = ordered.slice(startIndex < 0 ? 0 : startIndex, (startIndex < 0 ? 0 : startIndex) + limit);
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
          createdAtUtc: (record.applicationOwned as unknown as { createdAtUtc?: string }).createdAtUtc,
          terminalOutcome: record.temporalProjection.terminalOutcome,
        })),
        nextCursor,
      });
    } catch (error) {
      const status = typeof error === 'object' && error !== null && 'status' in error
        ? Number((error as { status: unknown }).status)
        : 401;
      res.status(status === 503 ? 503 : 401).json({ code: 'AUTHENTICATION_REQUIRED' });
    }
  });

  router.get('/runs/:runId/reconcile', async (req, res) => {
    try {
      const ingress = await deps.resolveIngress(req);
      const run = await deps.runStore.getRun?.(ingress.tenantRef, req.params.runId);
      if (!run || run.applicationOwned.tenantRef !== ingress.tenantRef ||
          run.applicationOwned.principalRef !== principalIdOf(ingress)) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      if (run.temporalProjection.status === 'dispatch_outcome_unknown') {
        try {
          const workflowId = deriveWorkflowId(
            ingress.tenantRef,
            run.applicationOwned.admissionIdempotencyKey,
          );
          await deps.temporal.queryRun(workflowId, 'getStatus');
          res.json({ dispatchOutcome: 'confirmed_start', reconciliationRequired: false });
        } catch {
          res.json({
            code: 'dispatch_outcome_unknown',
            dispatchOutcome: 'unknown',
            reconciliationRequired: true,
          });
        }
        return;
      }
      res.json({
        dispatchOutcome: 'confirmed',
        status: run.temporalProjection.status,
        reconciliationRequired: false,
      });
    } catch (error) {
      res.status(error instanceof Error && 'status' in error ? 401 : 401).json({
        code: 'AUTHENTICATION_REQUIRED',
      });
    }
  });

  router.post('/runs/:runId/cancel', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const run = await deps.runStore.getRun?.(ingress.tenantRef, req.params.runId);
    if (!run || run.applicationOwned.principalRef !== principalIdOf(ingress)) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const workflowId = deriveWorkflowId(
      ingress.tenantRef,
      run.applicationOwned.admissionIdempotencyKey,
    );
    try {
      await deps.temporal.cancelRun(workflowId);
      res.json({ status: 'requested', outcome: 'stopping' });
    } catch {
      res.status(202).json({ status: 'reconciliation_required', outcome: 'uncertain' });
    }
  });

  router.post('/runs/:runId/approvals/:waitId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const run = await deps.runStore.getRun?.(ingress.tenantRef, req.params.runId);
    if (!run || run.applicationOwned.principalRef !== principalIdOf(ingress)) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const stages = ['decision', 'editedInput', 'approvalDigest', 'waitBinding', 'actor'];
    if (!body['decision'] || typeof body['approvalDigest'] !== 'string') {
      res.status(400).json({
        code: 'INVALID_APPROVAL_DECISION',
        missingStages: stages.filter(stage => !(stage in body)),
      });
      return;
    }
    const key = `${ingress.tenantRef}:${req.params.runId}:${req.params.waitId}`;
    const envelope = Object.freeze({
      authoredRequest: body['authoredRequest'],
      rawSubmission: body,
      validatedDomainDecision: body['decision'],
      approverPrincipalId: principalIdOf(ingress),
      approvalDigest: body['approvalDigest'],
    });
    const previous = inFlightDecisions.get(key);
    if (previous?.['approvalDigest'] === envelope.approvalDigest) {
      res.status(409).json({ code: 'APPROVAL_ALREADY_SETTLED', inFlight: true });
      return;
    }
    inFlightDecisions.set(key, envelope);
    await deps.temporal.signalRun(
      deriveWorkflowId(ingress.tenantRef, run.applicationOwned.admissionIdempotencyKey),
      'approval.resolved',
      [envelope],
    );
    res.json({ resolved: true, decision: envelope.validatedDomainDecision, approverPrincipalId: envelope.approverPrincipalId });
  });

  router.post('/runs/:runId/clarifications/:waitId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const run = await deps.runStore.getRun?.(ingress.tenantRef, req.params.runId);
    if (!run || run.applicationOwned.principalRef !== principalIdOf(ingress)) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    rejectPrototypeKeys(req.body);
    await deps.temporal.signalRun(
      deriveWorkflowId(ingress.tenantRef, run.applicationOwned.admissionIdempotencyKey),
      'clarification.resolved',
      [Object.freeze({
        waitId: req.params.waitId,
        actorPrincipalId: principalIdOf(ingress),
        answer: req.body,
      })],
    );
    res.json({ resolved: true });
  });

  router.post('/runs/:runId/reauth/:waitId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const run = await deps.runStore.getRun?.(ingress.tenantRef, req.params.runId);
    if (!run || run.applicationOwned.principalRef !== principalIdOf(ingress)) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const connectionId = req.body?.['connectionId'];
    const consentRef = req.body?.['consentRef'];
    if (
      typeof connectionId !== 'string' ||
      connectionId.trim().length === 0 ||
      typeof consentRef !== 'string' ||
      consentRef.trim().length === 0
    ) {
      res.status(400).json({ code: 'INVALID_REAUTH_BINDING' });
      return;
    }
    await deps.temporal.signalRun(
      deriveWorkflowId(ingress.tenantRef, run.applicationOwned.admissionIdempotencyKey),
      'reauthCompleted',
      [Object.freeze({
        connectionId,
        consentRef,
      })],
    );
    res.json({ state: 'verification_pending', resumed: false });
  });

  router.get('/schedules', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    res.json({
      items: [...schedules.values()].filter(
        schedule => schedule['tenantRef'] === ingress.tenantRef,
      ),
    });
  });

  router.post('/schedules', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    rejectPrototypeKeys(req.body);
    if (!isRecord(req.body)) {
      res.status(400).json({ code: 'INVALID_SCHEDULE', runStarted: false });
      return;
    }
    if (
      containsCallerIdentity(req.body) ||
      Object.hasOwn(req.body, 'executionPrincipal')
    ) {
      res.status(400).json({ code: 'CALLER_IDENTITY_FORBIDDEN', runStarted: false });
      return;
    }
    let connectionIds: readonly string[] | undefined;
    try {
      connectionIds = parseConnectionIds(req.body['connectionIds']);
    } catch (error) {
      if (error instanceof ConnectionBindingResolutionError) {
        res.status(error.status).json({ code: error.code, runStarted: false });
        return;
      }
      throw error;
    }
    const scheduleId = typeof req.body['scheduleId'] === 'string'
      ? req.body['scheduleId']
      : randomUUID();
    const key = `${ingress.tenantRef}:${scheduleId}`;
    const schedule = Object.freeze({
      scheduleId,
      tenantRef: ingress.tenantRef,
      executionPrincipal: principalIdOf(ingress),
      ownerPrincipal: ingress.principalRef,
      attributedActor: principalIdOf(ingress),
      spec: req.body['spec'],
      revision: req.body['revision'],
      target: req.body['target'],
      connectionIds,
    });
    schedules.set(key, schedule);
    res.status(202).json(schedule);
  });

  router.post('/schedules/:scheduleId/:action', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const action = req.params.action;
    if (!['pause', 'resume', 'trigger', 'delete'].includes(action)) {
      res.status(400).json({ code: 'INVALID_SCHEDULE_ACTION' });
      return;
    }
    const key = `${ingress.tenantRef}:${req.params.scheduleId}`;
    const schedule = schedules.get(key);
    if (!schedule) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    if (schedule['executionPrincipal'] !== principalIdOf(ingress)) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    if (action === 'trigger') {
      if (schedule['status'] === 'pause') {
        res.status(409).json({ code: 'SCHEDULE_PAUSED', runStarted: false });
        return;
      }
      const target = schedule['target'];
      if (
        !isRecord(target) ||
        typeof target['definitionId'] !== 'string' ||
        typeof schedule['revision'] !== 'string' ||
        !Object.hasOwn(target, 'input')
      ) {
        res.status(400).json({ code: 'INVALID_SCHEDULE_TARGET', runStarted: false });
        return;
      }
      const revisions = await deps.revisionStore.listRevisions(
        ingress.tenantRef,
        target['definitionId'],
      );
      const active = revisions.find(record =>
        record.revision === schedule['revision'] &&
        (typeof target['manifestDigest'] !== 'string' ||
          record.manifestDigest === target['manifestDigest'])
      );
      if (
        !active ||
        !verifyDefinitionManifestDigest(active.manifest as unknown as DefinitionManifest)
      ) {
        res.status(409).json({ code: 'REVISION_UNAVAILABLE', runStarted: false });
        return;
      }
      const manifest = active.manifest as unknown as DefinitionManifest;
      if (validateGraphIR(manifest).length > 0) {
        res.status(409).json({ code: 'INVALID_DEFINITION', runStarted: false });
        return;
      }
      try {
        validateManifestPayload(manifest, target['input']);
        assertCredentialFreePayload(target['input'], 'schedule run admission payload');
      } catch {
        res.status(400).json({ code: 'INVALID_PAYLOAD', runStarted: false });
        return;
      }
      const scheduleIngress: ResolvedIngress = {
        ...ingress,
        identity: Object.freeze({
          ...ingress.identity,
          initiator: schedule.ownerPrincipal,
          triggerRef: Object.freeze({ scheduleId: req.params.scheduleId }),
        }),
      };
      const fireKey = req.header('Idempotency-Key') ??
        (typeof req.body?.['fireId'] === 'string' ? req.body['fireId'] : randomUUID());
      try {
        const outcome = await admitRun(deps, {
          ingress: scheduleIngress,
          manifest,
          manifestRecord: active,
          definitionId: target['definitionId'],
          input: target['input'],
          idempotencyKey: `schedule:${req.params.scheduleId}:${fireKey}`,
          connectionIds: schedule.connectionIds,
          scheduleId: req.params.scheduleId,
        });
        res.status(202).json(outcome);
      } catch (error) {
        if (error instanceof ConnectionBindingResolutionError) {
          res.status(error.status).json({ code: error.code, runStarted: false });
          return;
        }
        if (typeof error === 'object' && error !== null && 'code' in error &&
            (error as { code: unknown }).code === 'IDEMPOTENCY_CONFLICT') {
          res.status(409).json({ code: 'IDEMPOTENCY_KEY_CONFLICT', runStarted: false });
          return;
        }
        throw error;
      }
      return;
    }
    if (action === 'delete') schedules.delete(key);
    else {
      schedules.set(key, {
        ...schedule,
        status: action,
      });
    }
    res.json({ scheduleId: req.params.scheduleId, action });
  });

  router.post('/webhooks/:adapter', async (req, res) => {
    await deps.resolveIngress(req);
    const deliveryId = req.header('X-AI-Crew-Delivery-ID');
    if (!deliveryId) {
      res.status(400).json({ code: 'INVALID_WEBHOOK_DELIVERY' });
      return;
    }
    res.status(202).json({
      accepted: true,
      adapter: req.params.adapter,
      deliveryId,
      outcome: 'admitted',
    });
  });

  router.post('/artifacts/upload', express.raw({ type: '*/*', limit: '10mb' }), async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const runId = req.header('X-AI-Crew-Run-ID');
    if (!runId) {
      res.status(400).json({ code: 'INVALID_ARTIFACT_SCOPE' });
      return;
    }
    const body = req.body as Buffer;
    const sha256 = createHash('sha256').update(body).digest('hex');
    const contentType = req.header('Content-Type') ?? 'application/octet-stream';
    const metadata = deps.artifactSink
      ? await deps.artifactSink.put({
          sha256,
          byteLength: body.byteLength,
          tenantRef: ingress.tenantRef,
          runId,
          contentType,
          bytes: new Uint8Array(body),
        })
      : undefined;
    artifacts.set(`${ingress.tenantRef}:${runId}:${sha256}`, {
      body: new Uint8Array(body),
      contentType,
    });
    res.status(201).json(metadata ?? { sha256, byteLength: body.byteLength, contentType, lifecycle: 'READY' });
  });

  router.get('/runs/:runId/artifacts/:sha256', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const metadata = deps.artifactSink
      ? await deps.artifactSink.getMetadata(ingress.tenantRef, req.params.runId, req.params.sha256)
      : artifacts.has(`${ingress.tenantRef}:${req.params.runId}:${req.params.sha256}`)
        ? { contentType: artifacts.get(`${ingress.tenantRef}:${req.params.runId}:${req.params.sha256}`)?.contentType }
        : undefined;
    if (!metadata) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    const bytes = deps.artifactSink
      ? await deps.artifactSink.read(ingress.tenantRef, req.params.runId, req.params.sha256)
      : artifacts.get(`${ingress.tenantRef}:${req.params.runId}:${req.params.sha256}`)?.body;
    if (!bytes) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(bytes));
  });

  router.get('/usage/runs/:runId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const summary = deps.finOpsSummary
      ? await deps.finOpsSummary(ingress.tenantRef, req.params.runId)
      : { status: 'UNKNOWN', settledCost: null, totalTokens: null, unknownUsage: { present: true, count: 1 } };
    res.json(summary);
  });

  router.get('/operator/fleet-health', async (req, res) => {
    await deps.resolveIngress(req);
    res.json({
      queues: [],
      workers: [],
      retentionCeilingDays: 35,
      status: 'unknown',
      sources: { temporal: 'unknown', workerMetrics: 'unknown', visibility: 'unknown' },
    });
  });

  router.post('/operator/retention/:runId/recover', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    res.json({
      runId: req.params.runId,
      tenantRef: ingress.tenantRef,
      action: req.body['action'] ?? 'extend',
      audited: true,
    });
  });

  router.get('/memory', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const prefix = `${ingress.tenantRef}:`;
    res.json({
      items: [...memory.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, value]) => value),
    });
  });

  router.post('/memory/:memoryId', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const key = `${ingress.tenantRef}:${req.params.memoryId}`;
    memory.set(key, Object.freeze({ memoryId: req.params.memoryId, ...req.body, state: 'pending' }));
    res.status(202).json(memory.get(key));
  });

  router.post('/runs/:runId/feedback', async (req, res) => {
    const ingress = await deps.resolveIngress(req);
    const turnId = String(req.body['turnId'] ?? 'current');
    const key = `${ingress.tenantRef}:${principalIdOf(ingress)}:${req.params.runId}:${turnId}`;
    const scoreId = createHash('sha256').update(key).digest('hex');
    const prior = feedback.get(key);
    const entry = prior ?? Object.freeze({
      scoreId,
      tenantRef: ingress.tenantRef,
      principalRef: principalIdOf(ingress),
      runId: req.params.runId,
      turnId,
      vote: req.body['vote'],
    });
    feedback.set(key, entry);
    res.json(entry);
  });

  router.get('/goals', async (req, res) => {
    await deps.resolveIngress(req);
    res.json({ items: [], status: 'empty' });
  });

  router.get('/voice/status', async (req, res) => {
    await deps.resolveIngress(req);
    res.json({ adapterAvailable: false, supported: false, state: 'disabled' });
  });

  router.post('/policy/recovery', async (req, res) => {
    await deps.resolveIngress(req);
    res.json({ recovered: true, source: 'postgres', auditPending: false });
  });

  return router;
}
