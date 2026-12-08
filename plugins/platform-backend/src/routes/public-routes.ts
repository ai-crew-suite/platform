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
  RunEventEnvelope,
  RunRecord,
  RunStore,
  RevisionCatalogStore,
} from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  decodeRunEventCursor,
  verifyDefinitionManifestDigest,
  createTenantRef,
} from '@ai-crew-suite/workflow-core';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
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
  readonly getServableVersions?: () => Promise<readonly string[]>;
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

    const body = req.body as Record<string, unknown>;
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

    const runId = randomUUID();
    const principalId = ingress.principalRef.kind === 'user'
      ? `user:${ingress.principalRef.entityRef}`
      : `service:${ingress.principalRef.servicePrincipalId}`;
    const admissionDigest = payloadDigest({ definitionId, revision, input: body['input'] });
    try {
      const admitted = await deps.runStore.insertAdmission({
        tenantRef: ingress.tenantRef,
        principalRef: principalId,
        idempotencyKey,
        runId,
        requestPayloadDigest: admissionDigest,
        runIdentity: ingress.identity,
        approvalState: {},
        policySnapshot: {},
        pinnedManifestRef: `${definitionId}:${revision}:${active.manifestDigest}`,
      });
      if (admitted.outcome === 'replayed') {
        res.status(202).json({ runId: admitted.runId, replayed: true, status: 'accepted_locally' });
        return;
      }
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error &&
          (error as { code: unknown }).code === 'IDEMPOTENCY_CONFLICT') {
        res.status(409).json({ code: 'IDEMPOTENCY_KEY_CONFLICT', runStarted: false });
        return;
      }
      throw error;
    }

    try {
      await deps.temporal.startRun({
        tenantId: ingress.tenantRef,
        idempotencyKey,
        runId,
        identity: ingress.identity,
        definitionRef: {
          definitionId,
          manifestDigest: active.manifestDigest,
          handlersDigest: active.handlersDigest,
        },
        taskQueue: 'interpreter',
        args: [{ definitionRef: active, input: body['input'] }],
      });
      await deps.runStore.transitionDispatch(
        ingress.tenantRef,
        runId,
        { from: 'dispatch_confirmed', to: 'running' },
      );
      res.status(202).json({ runId, replayed: false, status: 'dispatch_confirmed' });
    } catch {
      res.status(202).json({
        runId,
        replayed: false,
        status: 'dispatch_outcome_unknown',
        message: 'Start outcome being confirmed',
      });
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
    for (const event of events) {
      const redactedEvent = {
        ...event,
        payload: redactRunEventPayload(event.payload),
      };
      res.write(`id: ${event.eventId}\n`);
      res.write(`event: ${event.type}\n`);
      res.write(`data: ${JSON.stringify(redactedEvent)}\n\n`);
    }
    res.end();
  });

  return router;
}
