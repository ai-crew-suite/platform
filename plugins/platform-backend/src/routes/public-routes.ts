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
  SessionCompactionCheckpoint,
  SessionTranscriptEntry,
  SessionStore,
} from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  decodeRunEventCursor,
  encodeRunEventCursor,
  encodeSessionKey,
  PlatformError,
  validateGraphIR,
  verifyDefinitionManifestDigest,
} from '@ai-crew-suite/workflow-core';
import type {
  ApprovalStore,
  ControlPlaneScheduleRecord,
  PostgresControlPlaneStore,
  PostgresRunSourceProvenanceStore,
  RunSourceProvenanceRecord,
} from '@ai-crew-suite/storage-postgres';
import type {
  GovernedMem0Gateway,
  GovernedMemoryScope,
  GroundingContextRequest,
  GroundingSourceRequest,
} from '@ai-crew-suite/memory-adapter';
import {
  GroundingService,
  RedactionEngine,
} from '@ai-crew-suite/memory-adapter';
import type { GroundingLoadedSource } from '@ai-crew-suite/memory-adapter';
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

/** Redacted client-facing follow-up suggestion without execution authority. */
export interface FollowUpSuggestion {
  readonly id: string;
  readonly prompt: string;
  readonly kind?: string;
}

/** Availability-explicit follow-up suggestion projection. */
export interface FollowUpSuggestionsResponse {
  readonly items: readonly FollowUpSuggestion[];
  readonly status: 'available' | 'budget_exhausted' | 'unavailable';
}

/** Metadata-only mention resolution safe for the verified principal. */
export interface ResolvedMention {
  readonly kind: 'run' | 'catalog' | 'techdocs';
  readonly reference: string;
  readonly id?: string;
  readonly runId?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly status?: RunRecord['temporalProjection']['status'];
}

/** Voice control capability posture without unsupported feature advertising. */
export interface VoiceStatusResponse {
  readonly adapterAvailable: boolean;
  readonly supported: boolean;
  readonly state: 'ready' | 'disabled';
}

/** Metadata-only voice session projection; never an audio delivery contract. */
export interface VoiceSessionResponse {
  readonly voiceSessionId: string;
  readonly runId: string;
  readonly status: 'active' | 'paused' | 'ended' | 'revoked';
  readonly controlRevision: number;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/** Notification summary containing only relative navigation state. */
export interface NotificationSummary {
  readonly notificationId: string;
  readonly runId: string;
  readonly status: string;
  readonly route: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Read result for a notification deep link after live authorization. */
export interface OpenedNotification {
  readonly runId: string;
  readonly route: string;
}

/** Client projection of one durable run-source provenance record. */
export interface RunSourceClientRecord {
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly sourceKind: RunSourceProvenanceRecord['sourceKind'];
  readonly stage: RunSourceProvenanceRecord['stage'];
  readonly state: 'excluded' | 'included';
  readonly exclusionReason: string | null;
  readonly omissionReason: string | null;
  readonly stageRevision: number;
}

/** Durable monotonic stages exposed without inferring lineage from prompt text. */
export interface RunSourcesResponse {
  readonly availableSources: readonly RunSourceClientRecord[];
  readonly selectedSources: readonly RunSourceClientRecord[];
  readonly retrievedSources: readonly RunSourceClientRecord[];
  readonly promptIncludedSources: readonly RunSourceClientRecord[];
  readonly citedSources: readonly RunSourceClientRecord[];
}

/** Server-created idle-session compaction acknowledgement. */
export interface SessionCompactionResponse {
  readonly checkpointId: string;
  readonly status: 'compacted';
  readonly coveredThroughEventSeq: number;
  readonly compactionRevision: number;
}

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
      limit?: number,
    ) => Promise<readonly RunEventEnvelope[]>;
    readonly listEventAbandonments?: (
      tenantRef: string,
      runId: string,
    ) => Promise<readonly {
      readonly seqFrom: number;
      readonly seqTo: number;
      readonly reason: string;
    }[]>;
    readonly waitForRunEventNotification?: (
      tenantRef: string,
      runId: string,
      timeoutMs: number,
    ) => Promise<void>;
  };
  readonly sessionStore: SessionStore & {
    readonly appendIdleCompactionCheckpoint?: (
      key: SessionKey,
      checkpoint: SessionCompactionCheckpoint,
    ) => Promise<'compacted' | 'conflict'>;
  };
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
  readonly fleetTaskQueues?: readonly string[];
  readonly sseSubscriberCap?: number;
  readonly ssePollIntervalMs?: number;
  readonly sseMaxEventBytes?: number;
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
  readonly sourceProvenance?: Pick<
    PostgresRunSourceProvenanceStore,
    'list' | 'recordAvailable' | 'transition' | 'exclude'
  >;
  readonly grounding?: Pick<GroundingService, 'build'>;
  readonly groundingLoader?: (
    request: express.Request,
    tenantId: string,
    runId: string,
    source: GroundingSourceRequest,
  ) => Promise<GroundingLoadedSource>;
  readonly mentionResolver?: {
    resolve(input: {
      readonly tenantId: string;
      readonly principalId: string;
      readonly reference: string;
      readonly kind: 'catalog' | 'techdocs';
    }, request: express.Request): Promise<Readonly<{
      readonly id: string;
      readonly title: string;
      readonly summary?: string;
    }> | undefined>;
  };
  readonly suggestionProvider?: {
    budgetAvailable(input: {
      readonly tenantId: string;
      readonly principalId: string;
      readonly runId: string;
    }): boolean | Promise<boolean>;
    suggest(input: {
      readonly tenantId: string;
      readonly principalId: string;
      readonly runId: string;
    }): Promise<readonly {
      readonly id: string;
      readonly prompt: string;
      readonly kind?: string;
    }[]>;
  };
  readonly voiceControl?: Pick<TemporalRunGateway, 'bridgeVoiceControl'>;
  readonly sessionSummarizer?: {
    summarize(input: {
      readonly tenantId: string;
      readonly sessionKey: string;
      readonly coveredThroughEventSeq: number;
      readonly transcript: readonly SessionTranscriptEntry[];
    }): Promise<unknown>;
  };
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

async function requireAntiProbingOwnedRun(
  deps: PublicRouteDependencies,
  ingress: ResolvedIngress,
  runId: string,
): Promise<RunRecord> {
  const run = await deps.runStore.getRun?.(ingress.tenantRef, runId);
  if (
    run === undefined ||
    run.applicationOwned.tenantRef !== ingress.tenantRef ||
    run.applicationOwned.principalRef !== principalIdOf(ingress)
  ) {
    throw new PlatformError('NOT_FOUND');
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

function assertBoundedJsonBody(
  body: unknown,
  maxBytes: number,
): asserts body is Record<string, unknown> {
  if (
    !isRecord(body) ||
    Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes
  ) {
    throw new PlatformError('VALIDATION_FAILED');
  }
  rejectRoutePrototypeKeys(body);
}

function rejectRawMediaFields(value: unknown): void {
  const stack: unknown[] = [value];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current !== 'object' || current === null || seen.has(current)) continue;
    seen.add(current);
    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      if (/(?:audio|media|wav|pcm|opus|mp3|base64|blob|dataurl|payloadurl)/i.test(key)) {
        throw new PlatformError('VALIDATION_FAILED', {
          params: { field: 'rawMedia' },
        });
      }
      if (
        typeof child === 'string' &&
        (
          /^data:audio\//i.test(child) ||
          child.length > 512 && /^[A-Za-z0-9+/]+={0,2}$/.test(child)
        )
      ) {
        throw new PlatformError('VALIDATION_FAILED', {
          params: { field: 'rawMedia' },
        });
      }
      stack.push(child);
    }
  }
}

function publicSourceRecord(record: RunSourceProvenanceRecord): RunSourceClientRecord {
  return Object.freeze({
    sourceId: record.sourceId,
    sourceRevision: record.sourceRevision,
    sourceKind: record.sourceKind,
    stage: record.stage,
    state: record.excluded ? 'excluded' : 'included',
    exclusionReason: record.exclusionReason ?? null,
    omissionReason: record.exclusionReason ?? null,
    stageRevision: record.stageRevision,
  });
}

function groundingFailure(error: unknown): PlatformError {
  if (error instanceof PlatformError) return error;
  if (error instanceof TypeError || error instanceof RangeError) {
    return new PlatformError('VALIDATION_FAILED');
  }
  if (
    error instanceof Error &&
    /Required grounding source|Complete grounding evidence is required/.test(error.message)
  ) {
    return new PlatformError('DEPENDENCY_UNAVAILABLE');
  }
  throw error;
}

async function persistGroundingProvenance(
  store: NonNullable<PublicRouteDependencies['sourceProvenance']>,
  ingress: ResolvedIngress,
  request: GroundingContextRequest,
  context: Awaited<ReturnType<GroundingService['build']>>,
): Promise<void> {
  const stages = ['available', 'selected', 'retrieved', 'included', 'cited'] as const;
  for (const source of request.sources) {
    const record = await store.recordAvailable({
      tenantId: request.tenantId,
      runId: request.runId,
      sourceId: source.sourceId,
      sourceRevision: source.sourceRevision,
      sourceKind: source.kind,
      authorizationFilterMarker: principalIdOf(ingress),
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
        `grounding_${omission?.reason ?? 'unavailable'}`,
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

function pinnedManifestParts(
  pinnedManifestRef: string,
): {
  readonly definitionId: string;
  readonly revision: string;
  readonly manifestDigest: string;
} {
  const parts = pinnedManifestRef.split(':');
  if (parts.length < 3) throw new PlatformError('REVISION_UNAVAILABLE');
  const manifestDigest = parts.pop()!;
  const revision = parts.pop()!;
  const definitionId = parts.join(':');
  if (!definitionId || !revision || !manifestDigest) {
    throw new PlatformError('REVISION_UNAVAILABLE');
  }
  return { definitionId, revision, manifestDigest };
}

function publicManifest(record: RevisionRecord): Readonly<Record<string, unknown>> {
  const manifest = record.manifest as unknown as DefinitionManifest;
  return Object.freeze({
    definitionId: record.definitionId,
    revision: record.revision,
    manifestDigest: record.manifestDigest,
    inputJsonSchema: manifest.inputJsonSchema,
    outputJsonSchema: manifest.outputJsonSchema,
    requiredCapabilities: manifest.requiredCapabilities,
    optionalCapabilities: manifest.optionalCapabilities ?? [],
    stateSchemaVersion: manifest.stateSchemaVersion,
    ui: manifest.ui,
  });
}

function terminalEvent(event: RunEventEnvelope): boolean {
  return event.type === 'run.completed' ||
    event.type === 'run.failed' ||
    event.type === 'run.cancelled' ||
    event.type === 'run.terminal' ||
    event.type === 'run.error';
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function waitForSseDrain(
  response: express.Response,
  timeoutMs = 2_000,
): Promise<boolean> {
  if (response.writableEnded) return false;
  return await Promise.race([
    new Promise<boolean>(resolve => response.once('drain', () => resolve(true))),
    delay(timeoutMs).then(() => false),
  ]);
}

/** Creates the public REST and SSE routes for Layer 1. */
export function createPublicRouter(deps: PublicRouteDependencies): express.Router {
  const router = express.Router();
  const responseRedaction = new RedactionEngine();
  const cursorSecret = deps.cursorSecret ?? randomUUID();
  const sseSubscriberCap = Math.min(
    100,
    Math.max(1, deps.sseSubscriberCap ?? 25),
  );
  const ssePollIntervalMs = Math.min(
    5_000,
    Math.max(50, deps.ssePollIntervalMs ?? 250),
  );
  const sseMaxEventBytes = Math.min(
    256 * 1024,
    Math.max(1_024, deps.sseMaxEventBytes ?? 64 * 1024),
  );
  const fleetTaskQueues = deps.fleetTaskQueues ?? [
    'interpreter',
    'act.reasoning',
    'act.capability',
    'act.light',
  ];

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

  const readTemporalQueues = async (): Promise<{
    readonly status: 'ready' | 'degraded' | 'blocked';
    readonly queues: readonly Readonly<Record<string, unknown>>[];
  }> => {
    try {
      const queues = typeof deps.temporal.getFleetHealth === 'function'
        ? await deps.temporal.getFleetHealth(fleetTaskQueues)
        : [];
      if (queues.length !== fleetTaskQueues.length) {
        return {
          status: 'degraded',
          queues: queues.map(queue => ({ ...queue })),
        };
      }
      const status = queues.some(queue => queue.status === 'unhealthy')
        ? 'blocked'
        : queues.some(queue => queue.status === 'saturated' || queue.status === 'unknown')
          ? 'degraded'
          : 'ready';
      return {
        status,
        queues: queues.map(queue => ({ ...queue })),
      };
    } catch {
      return { status: 'blocked', queues: [] };
    }
  };

  const preflight = async (
    ingress: ResolvedIngress,
    manifest: DefinitionManifest,
    input: unknown,
    connectionIds: readonly string[] | undefined,
    validateInput: boolean,
  ): Promise<Readonly<Record<string, unknown>>> => {
    const policy = await deps.controlPlaneStore.getPolicyState(ingress.tenantRef);
    const policyAxis = {
      status: policy.killSwitchEnabled ? 'blocked' : 'ready',
      killSwitchEnabled: policy.killSwitchEnabled,
      version: policy.version,
      observedAt: policy.updatedAt,
    } as const;

    let schemaStatus: 'ready' | 'blocked' = 'ready';
    let schemaErrors: readonly string[] = [];
    if (validateInput) {
      try {
        rejectRoutePrototypeKeys(input);
        validateManifestPayload(manifest, input);
        assertCredentialFreePayload(input, 'preflight input');
      } catch {
        schemaStatus = 'blocked';
        schemaErrors = ['input does not satisfy the pinned workflow schema'];
      }
    }
    const schemaAxis = {
      status: schemaStatus,
      schemaVersion: manifest.manifestVersion,
      errors: schemaErrors,
    } as const;

    const requiredCapabilityChecks: Array<Record<string, unknown>> = [];
    const optionalCapabilityChecks: Array<Record<string, unknown>> = [];
    let requiresConnection = false;
    let capabilityConfigurationBlocked = false;
    for (const capabilityId of manifest.requiredCapabilities) {
      const descriptor = deps.capabilityCatalog?.get(capabilityId);
      if (!descriptor) {
        capabilityConfigurationBlocked = true;
        requiredCapabilityChecks.push({
          capabilityId,
          status: 'blocked_missing_required',
        });
        continue;
      }
      const requiresUserStanding = descriptor.supportedStandings.some(
        standing => standing === 'user' || standing === 'service+actor',
      );
      requiresConnection ||= requiresUserStanding;
      requiredCapabilityChecks.push({
        capabilityId,
        status: 'configuration_ready',
      });
    }
    for (const capabilityId of manifest.optionalCapabilities ?? []) {
      optionalCapabilityChecks.push({
        capabilityId,
        status: deps.capabilityCatalog?.get(capabilityId)
          ? 'configuration_ready'
          : 'degraded_optional',
      });
    }
    let credentialBlocked = capabilityConfigurationBlocked;
    let connections: readonly {
      readonly connectionId: string;
      readonly status: string;
    }[] = [];
    if (requiresConnection || (connectionIds?.length ?? 0) > 0) {
      try {
        if (!deps.connectionLookup) {
          credentialBlocked = true;
        } else {
          connections = await deps.connectionLookup.listForPrincipal({
            tenantRef: ingress.tenantRef,
            principal: ingress.principalRef,
            ...(connectionIds ? { connectionIds } : {}),
          });
          credentialBlocked ||=
            connections.some(connection => connection.status !== 'connected') ||
            connections.length === 0 ||
            (connectionIds !== undefined &&
              connectionIds.some(connectionId =>
                !connections.some(connection => connection.connectionId === connectionId)
              ));
        }
      } catch {
        credentialBlocked = true;
      }
    }
    const credentialAxis = {
      status: credentialBlocked ? 'blocked' : 'ready',
      required: requiredCapabilityChecks,
      optional: optionalCapabilityChecks,
      connections: connections.map(connection => ({
        connectionId: connection.connectionId,
        status: connection.status,
      })),
    } as const;

    const workerAxis = await readTemporalQueues();
    const axes = [policyAxis, credentialAxis, workerAxis, schemaAxis];
    const status = axes.some(axis => axis.status === 'blocked')
      ? 'blocked'
      : axes.some(axis => axis.status === 'degraded') ||
          optionalCapabilityChecks.some(item => item['status'] === 'degraded_optional')
        ? 'degraded'
        : 'ready';
    return {
      status,
      policy: policyAxis,
      credential: credentialAxis,
      worker: workerAxis,
      schema: schemaAxis,
      operation: {
        status,
        advisory: true,
        recheckedAtInvocation: true,
      },
    };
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
      compliancePosture: 'Designed-For Regulated Deployments',
      complianceDisclaimer:
        'Design posture only; this service is not a certification or compliance attestation.',
    });
  });

  router.get('/workflows', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.workflowRead);
    const records = await deps.controlPlaneStore.listWorkflows(ingress.tenantRef);
    const definitions = records
      .filter((record, index, all) =>
        record.active ||
        !all.some(candidate =>
          candidate.definitionId === record.definitionId && candidate.active
        ) &&
        all.findIndex(candidate =>
          candidate.definitionId === record.definitionId
        ) === index
      );
    const items = await Promise.all(definitions.map(async record => {
      const manifest = record.manifest as unknown as DefinitionManifest;
      const readiness = await preflight(
        ingress,
        manifest,
        undefined,
        undefined,
        false,
      );
      return {
        ...publicManifest({
          ...record,
          tenantRef: ingress.tenantRef,
          registeredAt: record.registeredAt,
        }),
        active: record.active,
        workerReadiness: readiness['worker'],
        capabilityReadiness: readiness['credential'],
        readiness: readiness['status'],
      };
    }));
    res.json({ items });
  });

  router.post('/preflight', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runAdmit);
    if (!isRecord(req.body)) throw new PlatformError('VALIDATION_FAILED');
    rejectRoutePrototypeKeys(req.body);
    const definitionId = safeString(req.body['definitionId'], 'definitionId');
    const requestedRevision = typeof req.body['revision'] === 'string'
      ? req.body['revision']
      : undefined;
    const revisions = await deps.revisionStore.listRevisions(
      ingress.tenantRef,
      definitionId,
    );
    const promotion = await deps.controlPlaneStore.getWorkflowPromotion(
      ingress.tenantRef,
      definitionId,
    );
    const selected = revisions.find(record =>
      requestedRevision === undefined
        ? promotion !== undefined &&
          record.revision === promotion.revision &&
          record.manifestDigest === promotion.manifestDigest &&
          record.handlersDigest === promotion.handlersDigest
        : record.revision === requestedRevision
    );
    if (!selected) throw new PlatformError('REVISION_UNAVAILABLE');
    const manifest = selected.manifest as unknown as DefinitionManifest;
    res.json({
      definitionId,
      revision: selected.revision,
      manifestDigest: selected.manifestDigest,
      ...await preflight(
        ingress,
        manifest,
        req.body['input'],
        connectionIdsFrom(req.body['connectionIds']),
        true,
      ),
    });
  });

  router.post('/workflows/:workflowId/promote', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.workflowPromote);
    if (!isRecord(req.body)) throw new PlatformError('VALIDATION_FAILED');
    rejectRoutePrototypeKeys(req.body);
    const revisionId = safeString(req.body['revision'], 'revision');
    const approvalRef = safeString(req.body['approvalRef'], 'approvalRef');
    const expectedVersion = req.body['expectedVersion'];
    if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0) {
      throw new PlatformError('VALIDATION_FAILED', {
        params: { field: 'expectedVersion' },
      });
    }
    const revisions = await deps.revisionStore.listRevisions(
      ingress.tenantRef,
      req.params.workflowId,
    );
    const revision = revisions.find(candidate =>
      candidate.revision === revisionId &&
      (
        req.body['manifestDigest'] === undefined ||
        req.body['manifestDigest'] === candidate.manifestDigest
      )
    );
    if (!revision) throw new PlatformError('REVISION_UNAVAILABLE');
    const manifest = revision.manifest as unknown as DefinitionManifest;
    if (
      !verifyDefinitionManifestDigest(manifest) ||
      validateGraphIR(manifest).length > 0
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const auditRef = randomUUID();
    await deps.auditAction(
      ingress,
      'workflow.revision.promotion_authorized',
      {
        auditRef,
        definitionId: req.params.workflowId,
        revision: revision.revision,
        manifestDigest: revision.manifestDigest,
        handlersDigest: revision.handlersDigest,
        approvalRef,
        expectedVersion,
      },
    );
    const promoted = await deps.controlPlaneStore.promoteWorkflowRevision({
      tenantId: ingress.tenantRef,
      definitionId: req.params.workflowId,
      revision: revision.revision,
      manifestDigest: revision.manifestDigest,
      handlersDigest: revision.handlersDigest,
      expectedVersion: Number(expectedVersion),
      approvalRef,
      approvedBy: principalIdOf(ingress),
    });
    if (!promoted) throw new PlatformError('CONFLICT');
    deps.logger?.info('workflow revision promoted', {
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      definitionId: promoted.definitionId,
      revision: promoted.revision,
      manifestDigest: promoted.manifestDigest,
      version: promoted.version,
      auditRef,
    });
    res.json({ ...promoted, auditRef });
  });

  router.post('/runs', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runAdmit);
    if (typeof deps.controlPlaneStore.getPolicyState === 'function') {
      const policy = await deps.controlPlaneStore.getPolicyState(ingress.tenantRef);
      if (policy.killSwitchEnabled) {
        throw new PlatformError('POLICY_DENIED', {
          params: { reason: 'administrative kill switch' },
        });
      }
    }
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
    if (typeof deps.controlPlaneStore.getWorkflowPromotion === 'function') {
      const promotion = await deps.controlPlaneStore.getWorkflowPromotion(
        ingress.tenantRef,
        definitionId,
      );
      if (
        !promotion ||
        promotion.revision !== active.revision ||
        promotion.manifestDigest !== active.manifestDigest ||
        promotion.handlersDigest !== active.handlersDigest
      ) {
        throw new PlatformError('REVISION_UNAVAILABLE');
      }
    }
    if (!verifyDefinitionManifestDigest(active.manifest as unknown as DefinitionManifest)) {
      throw new PlatformError('CONFLICT');
    }
    const servable = deps.getServableVersions
      ? await deps.getServableVersions()
      : [active.revision];
    if (!servable.includes(active.revision)) throw new PlatformError('MISSING_PINNED_DEPENDENCY');
    const manifest = active.manifest as unknown as DefinitionManifest;
    const graphDiagnostics = validateGraphIR(manifest);
    if (graphDiagnostics.length > 0) {
      throw new PlatformError('VALIDATION_FAILED', {
        params: {
          failedCheck: 'graphIR',
          diagnostics: graphDiagnostics.map(diagnostic => diagnostic.code).join(','),
          activeRevisionId: active.revision,
          runStarted: false,
        },
      });
    }
    try {
      validateManifestPayload(manifest, body['input']);
      assertCredentialFreePayload(body['input'], 'run admission payload');
    } catch {
      throw new PlatformError('VALIDATION_FAILED', {
        params: {
          failedCheck: 'inputSchema',
          activeRevisionId: active.revision,
          runStarted: false,
        },
      });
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
      res.status(202).json({
        ...outcome,
        ...(outcome.status === 'dispatch_outcome_unknown'
          ? { message: 'Start outcome being confirmed' }
          : {}),
      });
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

  router.get('/runs/:runId/sources', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    await requireOwnedRun(deps, ingress, req.params.runId);
    if (!deps.sourceProvenance) {
      throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    }
    res.locals['runId'] = req.params.runId;
    const records = (await deps.sourceProvenance.list(
      ingress.tenantRef,
      req.params.runId,
      500,
    )).filter(record =>
      !record.revoked &&
      record.tenantId === ingress.tenantRef &&
      record.runId === req.params.runId &&
      record.authorizationFilterMarker === principalIdOf(ingress)
    );
    const stageAtLeast = (
      minimum: RunSourceProvenanceRecord['stage'],
    ): readonly RunSourceProvenanceRecord[] => {
      const order = ['available', 'selected', 'retrieved', 'included', 'cited'];
      return records.filter(record =>
        order.indexOf(record.stage) >= order.indexOf(minimum)
      );
    };
    const response: RunSourcesResponse = {
      availableSources: records.map(publicSourceRecord),
      selectedSources: stageAtLeast('selected').map(publicSourceRecord),
      retrievedSources: stageAtLeast('retrieved').map(publicSourceRecord),
      promptIncludedSources: stageAtLeast('included').map(publicSourceRecord),
      citedSources: stageAtLeast('cited').map(publicSourceRecord),
    };
    res.json(response);
  });

  router.post('/runs/:runId/context/ground', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.contextGround);
    await requireOwnedRun(deps, ingress, req.params.runId);
    res.locals['runId'] = req.params.runId;
    assertBoundedJsonBody(req.body, 64 * 1024);
    if (
      containsCallerIdentity(req.body) ||
      ['tenantId', 'tenantRef', 'runId', 'principalId'].some(key =>
        Object.hasOwn(req.body, key)
      )
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    try {
      assertCredentialFreePayload(req.body, 'grounding request');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const grounding = deps.grounding ?? (
      deps.groundingLoader
        ? new GroundingService((tenantId, runId, source) =>
            deps.groundingLoader!(req, tenantId, runId, source)
          )
        : undefined
    );
    if (!grounding) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const request = {
      ...req.body,
      tenantId: ingress.tenantRef,
      runId: req.params.runId,
    } as unknown as GroundingContextRequest;
    let context;
    try {
      context = await grounding.build(request);
    } catch (error) {
      throw groundingFailure(error);
    }
    if (deps.sourceProvenance) {
      await persistGroundingProvenance(
        deps.sourceProvenance,
        ingress,
        request,
        context,
      );
      deps.logger?.info('run grounding provenance persisted', {
        tenantId: ingress.tenantRef,
        principalId: principalIdOf(ingress),
        runId: request.runId,
        sourceCount: request.sources.length,
      });
    }
    res.json(context);
  });

  router.get('/runs/:runId/effective-config', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    const pinned = pinnedManifestParts(
      run.applicationOwned.pinnedManifestRef,
    );
    const revisions = await deps.revisionStore.listRevisions(
      ingress.tenantRef,
      pinned.definitionId,
    );
    const revision = revisions.find(candidate =>
      candidate.revision === pinned.revision &&
      candidate.manifestDigest === pinned.manifestDigest
    );
    if (!revision) throw new PlatformError('REVISION_UNAVAILABLE');
    const manifest = revision.manifest as unknown as DefinitionManifest;
    const policyEntries = Object.entries(run.applicationOwned.policySnapshot).map(
      ([key, value]) => ({
        key,
        effectiveValue: redactRunEventPayload(value),
        sourceLayer: 'run-pinned-policy',
        lockedByPolicy: true,
        lockReason: 'effective policy is immutable for an admitted run',
        provenance: 'locked-by-policy',
      }),
    );
    res.json({
      runId: run.applicationOwned.runId,
      readOnly: true,
      workflowProvenance: {
        definitionId: pinned.definitionId,
        revision: pinned.revision,
        manifestDigest: pinned.manifestDigest,
        handlersDigest: revision.handlersDigest,
        pinned: true,
      },
      graphIR: manifest.graphIR,
      modelProvenance: redactRunEventPayload(
        manifest.agentDefinition ?? manifest.policies ?? {},
      ),
      effectiveConfiguration: policyEntries,
      identityProvenance: {
        principalRef: run.applicationOwned.principalRef,
        connectionBindings: run.applicationOwned.runIdentity.connectionBindings.map(
          binding => ({
            connectionId: binding.connectionId,
            providerInstanceId: binding.providerInstanceId,
            standing: binding.standing,
          }),
        ),
      },
    });
  });

  router.get('/runs/:runId/goals', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    const pinned = pinnedManifestParts(run.applicationOwned.pinnedManifestRef);
    const revisions = await deps.revisionStore.listRevisions(
      ingress.tenantRef,
      pinned.definitionId,
    );
    const revision = revisions.find(candidate =>
      candidate.revision === pinned.revision &&
      candidate.manifestDigest === pinned.manifestDigest
    );
    if (!revision) throw new PlatformError('REVISION_UNAVAILABLE');
    const manifest = revision.manifest as unknown as DefinitionManifest;
    res.json({
      runId: run.applicationOwned.runId,
      contract: redactRunEventPayload(manifest.goalReconciliation ?? {}),
      items: (await deps.controlPlaneStore.listRunGoalTimeline(
        ingress.tenantRef,
        run.applicationOwned.runId,
      )).map(item => ({
        ...item,
        payload: redactRunEventPayload(item['payload']),
      })),
    });
  });

  router.get('/runs/:runId/events', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    const runId = req.params.runId;
    res.locals['runId'] = runId;
    const run = await requireOwnedRun(deps, ingress, runId);
    const lastEventId = req.header('Last-Event-ID');
    const retainedEvents = deps.runStore.listEvents
      ? await deps.runStore.listEvents(ingress.tenantRef, runId, 0, 256)
      : [];
    const abandonments = deps.runStore.listEventAbandonments
      ? await deps.runStore.listEventAbandonments(ingress.tenantRef, runId)
      : retainedEvents
          .filter(event => event.type === 'sequence_abandoned')
          .map(event => ({
            seqFrom: event.seq,
            seqTo: event.seq,
            reason: 'persisted sequence abandonment',
          }));
    let afterSeq = 0;
    try {
      afterSeq = lastEventId
        ? decodeRunEventCursor(lastEventId, {
            tenantRef: ingress.tenantRef,
            runId,
          }).seq
        : 0;
    } catch {
      throw new PlatformError('VALIDATION_FAILED', {
        params: { field: 'Last-Event-ID' },
      });
    }
    const firstRetainedSeq = retainedEvents[0]?.seq;
    if (!lastEventId && firstRetainedSeq !== undefined && firstRetainedSeq > 1) {
      afterSeq = firstRetainedSeq - 1;
    }
    const lastRetainedSeq = retainedEvents.at(-1)?.seq ?? 0;
    const cursorPointsAtRetainedEvent = retainedEvents.some(event => event.seq === afterSeq);
    const cursorPointsAtAbandonmentEnd = abandonments.some(
      range => range.seqTo === afterSeq,
    );
    if (
      afterSeq > run.temporalProjection.lastEventSeq ||
      (
        afterSeq > 0 &&
        run.temporalProjection.lastEventSeq > 0 &&
        retainedEvents.length === 0
      ) ||
      (
        afterSeq > 0 &&
        firstRetainedSeq !== undefined &&
        afterSeq < firstRetainedSeq - 1 &&
        !cursorPointsAtAbandonmentEnd
      ) ||
      (
        afterSeq > 0 &&
        !cursorPointsAtRetainedEvent &&
        !cursorPointsAtAbandonmentEnd &&
        afterSeq <= lastRetainedSeq
      )
    ) {
      throw new PlatformError('CURSOR_EXPIRED');
    }
    if (lastEventId) {
      let expectedSeq = afterSeq + 1;
      for (const event of retainedEvents) {
        if (event.seq <= afterSeq) continue;
        if (
          event.seq !== expectedSeq &&
          !abandonments.some(
            range => range.seqFrom <= expectedSeq && range.seqTo >= event.seq - 1,
          )
        ) {
          throw new PlatformError('CURSOR_EXPIRED');
        }
        expectedSeq = event.seq + 1;
      }
    }

    const subscriberId = randomUUID();
    const acquired = await deps.controlPlaneStore.acquireRunSubscriber({
      tenantId: ingress.tenantRef,
      runId,
      subscriberId,
      principalId: principalIdOf(ingress),
      maxSubscribers: sseSubscriberCap,
      leaseSeconds: Math.max(30, Math.ceil(ssePollIntervalMs / 1000) * 4),
    });
    if (!acquired) {
      throw new PlatformError('RATE_LIMITED', {
        retryAfterMs: 1_000,
        params: { reason: 'stream subscriber limit' },
      });
    }

    let disconnected = false;
    const markDisconnected = () => {
      disconnected = true;
    };
    req.once('close', markDisconnected);
    res.once('close', markDisconnected);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keepalive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    let previousSeq = afterSeq;
    let leaseRenewedAt = Date.now();
    let terminal = false;
    let keepaliveAt = Date.now();
    const writeEvent = async (event: RunEventEnvelope): Promise<void> => {
      const redacted = Object.freeze({
        ...event,
        payload: redactRunEventPayload(event.payload),
      });
      const serialized = JSON.stringify(redacted);
      if (Buffer.byteLength(serialized, 'utf8') > sseMaxEventBytes) {
        throw new PlatformError('RATE_LIMITED', {
          retryAfterMs: 1_000,
          params: { reason: 'stream event exceeds bound' },
        });
      }
      const cursor = encodeRunEventCursor({
        tenantRef: ingress.tenantRef,
        runId,
        seq: event.seq,
      });
      const writable = res.write(
        `id: ${cursor}\nevent: ${event.type}\ndata: ${serialized}\n\n`,
      );
      if (!writable && !await waitForSseDrain(res)) {
        throw new PlatformError('RATE_LIMITED', {
          retryAfterMs: 1_000,
          params: { reason: 'stream subscriber backpressure' },
        });
      }
      previousSeq = event.seq;
      if (terminalEvent(event)) terminal = true;
    };

    try {
      res.write(': keepalive\n\n');
      while (!disconnected && !terminal && !res.writableEnded) {
        const events = deps.runStore.listEvents
          ? await deps.runStore.listEvents(
              ingress.tenantRef,
              runId,
              previousSeq,
              256,
            )
          : [];
        if (events.length === 0) {
          const latestRun = await deps.runStore.getRun?.(ingress.tenantRef, runId);
          if (latestRun?.temporalProjection.terminalOutcome !== undefined) break;
          if (Date.now() - keepaliveAt >= 15_000) {
            res.write(': keepalive\n\n');
            keepaliveAt = Date.now();
          }
          if (deps.runStore.waitForRunEventNotification) {
            await deps.runStore.waitForRunEventNotification(
              ingress.tenantRef,
              runId,
              Math.min(1_000, Math.max(ssePollIntervalMs, 250)),
            );
          } else {
            await delay(ssePollIntervalMs);
          }
        } else {
          for (const event of events) {
            if (event.seq > previousSeq + 1) {
              const gapFrom = previousSeq + 1;
              const gapTo = event.seq - 1;
              const liveAbandonments =
                deps.runStore.listEventAbandonments
                  ? await deps.runStore.listEventAbandonments(
                      ingress.tenantRef,
                      runId,
                    )
                  : abandonments;
              const covered = liveAbandonments.some(range =>
                range.seqFrom <= gapFrom && range.seqTo >= gapTo
              );
              if (!covered) throw new PlatformError('CURSOR_EXPIRED');
              await writeEvent({
                eventVersion: 1,
                tenantRef: ingress.tenantRef,
                runId,
                logicalRunId: runId,
                seq: gapTo,
                eventId: encodeRunEventCursor({
                  tenantRef: ingress.tenantRef,
                  runId,
                  seq: gapTo,
                }),
                timestampIso: new Date().toISOString(),
                category: 'sequence',
                type: 'sequence_abandoned',
                payload: { fromSeq: gapFrom, toSeq: gapTo },
              });
            }
            await writeEvent(event);
            if (terminal) break;
          }
        }
        if (Date.now() - leaseRenewedAt >= 10_000) {
          const renewed = await deps.controlPlaneStore.renewRunSubscriber({
            tenantId: ingress.tenantRef,
            runId,
            subscriberId,
            leaseSeconds: 30,
          });
          if (!renewed) throw new PlatformError('RATE_LIMITED');
          leaseRenewedAt = Date.now();
        }
      }
    } catch (error) {
      if (!disconnected && !res.writableEnded) writeSseRunError(res, error);
    } finally {
      req.off('close', markDisconnected);
      try {
        await deps.controlPlaneStore.releaseRunSubscriber(
          ingress.tenantRef,
          runId,
          subscriberId,
        );
      } catch (error) {
        deps.logger?.info('stream subscriber lease release failed', {
          tenantId: ingress.tenantRef,
          runId,
          subscriberId,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
      if (!res.writableEnded) res.end();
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

  router.get('/runs/:runId/follow-up-suggestions', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.followUpSuggestionsRead);
    await requireOwnedRun(deps, ingress, req.params.runId);
    res.locals['runId'] = req.params.runId;
    const input = {
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      runId: req.params.runId,
    };
    if (!deps.suggestionProvider) {
      res.json({ items: [], status: 'unavailable' });
      return;
    }
    if (!await deps.suggestionProvider.budgetAvailable(input)) {
      res.json({ items: [], status: 'budget_exhausted' });
      return;
    }
    const suggestions = await deps.suggestionProvider.suggest(input);
    res.json({
      status: 'available',
      items: suggestions.slice(0, 8).map(suggestion => ({
        id: suggestion.id,
        ...(suggestion.kind === undefined ? {} : { kind: suggestion.kind }),
        prompt: responseRedaction.redact(suggestion.prompt).value,
      })),
    });
  });

  router.post('/mentions/resolve', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    assertBoundedJsonBody(req.body, 16 * 1024);
    try {
      assertCredentialFreePayload(req.body, 'mention resolution request');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const reference = safeString(req.body['reference'], 'reference');
    if (reference.length > 512) throw new PlatformError('VALIDATION_FAILED');
    if (reference.startsWith('run:')) {
      const runId = reference.slice(4).trim();
      if (!runId) throw new PlatformError('NOT_FOUND');
      const run = await requireAntiProbingOwnedRun(deps, ingress, runId);
      res.json({
        kind: 'run',
        reference,
        runId: run.applicationOwned.runId,
        status: run.temporalProjection.status,
      });
      return;
    }
    const separator = reference.indexOf(':');
    const kind = separator < 0 ? '' : reference.slice(0, separator);
    if (kind !== 'catalog' && kind !== 'techdocs') {
      throw new PlatformError('NOT_FOUND');
    }
    if (!deps.mentionResolver) throw new PlatformError('NOT_FOUND');
    const resolved = await deps.mentionResolver.resolve({
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      kind,
      reference: reference.slice(separator + 1),
    }, req);
    if (!resolved) throw new PlatformError('NOT_FOUND');
    res.json({
      kind,
      reference,
      id: resolved.id,
      title: resolved.title,
      ...(resolved.summary === undefined
        ? {}
        : { summary: responseRedaction.redact(resolved.summary).value }),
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
      res.json({
        code: 'dispatch_outcome_unknown',
        dispatchOutcome: 'unknown',
        reconciliationRequired: true,
      });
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

  router.post('/runs/:runId/recover', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.operatorRecover);
    const run = await requireOwnedRun(deps, ingress, req.params.runId);
    if (!isRecord(req.body)) throw new PlatformError('VALIDATION_FAILED');
    rejectRoutePrototypeKeys(req.body);
    const action = req.body['action'];
    if (action !== 'resume' && action !== 'retry' && action !== 'reconcile') {
      throw new PlatformError('VALIDATION_FAILED');
    }
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const recoveryId = safeString(
      req.body['recoveryId'] ?? randomUUID(),
      'recoveryId',
    );
    const auditRef = randomUUID();
    await deps.auditAction(ingress, 'run.recovery_requested', {
      auditRef,
      recoveryId,
      runId: run.applicationOwned.runId,
      action,
    });
    const recorded = await deps.controlPlaneStore.recordRecovery({
      tenantId: ingress.tenantRef,
      recoveryId,
      runId: run.applicationOwned.runId,
      requestedBy: principalIdOf(ingress),
      action,
      auditRef,
      request: req.body,
    });
    if (recorded === 'conflict') throw new PlatformError('CONFLICT');
    try {
      const workflowId = deriveWorkflowId(
        ingress.tenantRef,
        run.applicationOwned.admissionIdempotencyKey,
      );
      if (action === 'reconcile') {
        await deps.temporal.queryRun(workflowId, 'getStatus');
      } else {
        await deps.temporal.signalRun(
          workflowId,
          `operator.${action}`,
          [{ recoveryId, auditRef }],
        );
      }
      await deps.controlPlaneStore.updateRecoveryStatus({
        tenantId: ingress.tenantRef,
        recoveryId,
        status: action === 'reconcile' ? 'reconciled' : 'signalled',
      });
      res.status(202).json({
        runId: run.applicationOwned.runId,
        recoveryId,
        action,
        status: action === 'reconcile' ? 'reconciled' : 'signalled',
        auditRef,
        replayed: recorded === 'replayed',
      });
    } catch {
      await deps.controlPlaneStore.updateRecoveryStatus({
        tenantId: ingress.tenantRef,
        recoveryId,
        status: 'failed',
      });
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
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

  router.post('/sessions/:sessionId/compact', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.sessionWrite);
    assertBoundedJsonBody(req.body, 32 * 1024);
    if (Object.hasOwn(req.body, 'summary') || containsCallerIdentity(req.body)) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const key = sessionKeyFrom(ingress, req.body, req.params.sessionId);
    const expectedCompactionRevision = req.body['expectedCompactionRevision'];
    const coveredThroughEventSeq = req.body['coveredThroughEventSeq'];
    if (
      !Number.isSafeInteger(expectedCompactionRevision) ||
      Number(expectedCompactionRevision) < 0 ||
      !Number.isSafeInteger(coveredThroughEventSeq) ||
      Number(coveredThroughEventSeq) < 0
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const checkpointId = req.body['checkpointId'] === undefined
      ? randomUUID()
      : safeString(req.body['checkpointId'], 'checkpointId');
    if (checkpointId.length > 200) throw new PlatformError('VALIDATION_FAILED');
    if (deps.auditAction) {
      await deps.auditAction(ingress, 'session.compaction_attempted', {
        sessionId: req.params.sessionId,
        expectedCompactionRevision,
        coveredThroughEventSeq,
      });
    }
    const session = await deps.sessionStore.get(key);
    if (!session) throw new PlatformError('NOT_FOUND');
    if (session.status !== 'idle') throw new PlatformError('CONFLICT');
    if (
      !deps.sessionSummarizer ||
      !deps.sessionStore.appendIdleCompactionCheckpoint
    ) {
      throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    }
    const transcript = await deps.sessionStore.listTranscript(
      key,
      typeof req.body['branch'] === 'string' ? req.body['branch'] : 'main',
    );
    const covered = transcript.filter(
      entry => entry.sequence <= Number(coveredThroughEventSeq),
    );
    const summary = await deps.sessionSummarizer.summarize({
      tenantId: ingress.tenantRef,
      sessionKey: encodeSessionKey(key),
      coveredThroughEventSeq: Number(coveredThroughEventSeq),
      transcript: covered,
    });
    const outcome = await deps.sessionStore.appendIdleCompactionCheckpoint(key, {
      tenantRef: ingress.tenantRef,
      sessionKey: encodeSessionKey(key),
      checkpointId,
      schemaVersion: 1,
      coveredThroughEventSeq: Number(coveredThroughEventSeq),
      expectedCompactionRevision: Number(expectedCompactionRevision),
      summary,
      sourceEntryRefs: covered.map(entry => entry.entryId),
      createdAt: new Date().toISOString(),
    });
    if (outcome !== 'compacted') throw new PlatformError('CONFLICT');
    deps.logger?.info('session compaction recorded', {
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      sessionId: req.params.sessionId,
      checkpointId,
    });
    const response: SessionCompactionResponse = {
      checkpointId,
      status: 'compacted',
      coveredThroughEventSeq: Number(coveredThroughEventSeq),
      compactionRevision: Number(expectedCompactionRevision) + 1,
    };
    res.status(201).json(response);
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

  const fleetHealthHandler = async (
    req: express.Request,
    res: express.Response,
  ): Promise<void> => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.operatorRead);
    await deps.probeDatabase();
    const database = await deps.controlPlaneStore.getFleetSnapshot(
      ingress.tenantRef,
    );
    const temporal = await readTemporalQueues();
    const policy = await deps.controlPlaneStore.getPolicyState(ingress.tenantRef);
    res.json({
      queues: temporal.queues,
      workers: temporal.queues.map(queue => ({
        queue: queue['queue'],
        pollers: queue['pollers'],
        status: queue['status'],
      })),
      retentionCeilingDays: 35,
      status: temporal.status === 'blocked'
        ? 'unhealthy'
        : temporal.status === 'degraded'
          ? 'degraded'
          : 'ready',
      tenantId: ingress.tenantRef,
      database,
      policy: {
        killSwitchEnabled: policy.killSwitchEnabled,
        version: policy.version,
        observedAt: policy.updatedAt,
      },
      sources: {
        temporal: temporal.status,
        workerMetrics: 'temporal_task_queue',
        visibility: 'ready',
      },
    });
  };
  router.get('/fleet/health', fleetHealthHandler);
  router.get('/operator/fleet-health', fleetHealthHandler);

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

  router.post('/runs/:runId/notifications', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.notificationDispatch);
    await requireOwnedRun(deps, ingress, req.params.runId);
    assertBoundedJsonBody(req.body, 8 * 1024);
    if (
      ['payload', 'actionToken', 'token', 'recipientPayload'].some(key =>
        Object.hasOwn(req.body, key)
      )
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    try {
      assertCredentialFreePayload(req.body, 'notification dispatch');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const principal = principalIdOf(ingress);
    if (
      req.body['recipientPrincipalId'] !== undefined &&
      safeString(req.body['recipientPrincipalId'], 'recipientPrincipalId') !== principal
    ) {
      throw new PlatformError('NOT_FOUND');
    }
    const notificationId = randomUUID();
    const created = await deps.controlPlaneStore.createNotificationDispatch({
      tenantId: ingress.tenantRef,
      notificationId,
      runId: req.params.runId,
      recipientPrincipalId: principal,
      channel: 'in_app',
      deepLink: {
        route: `/runs/${encodeURIComponent(req.params.runId)}`,
        label: 'Open run',
        runId: req.params.runId,
      },
    });
    if (created === 'conflict') throw new PlatformError('CONFLICT');
    if (!await deps.controlPlaneStore.markNotificationStatus({
      tenantId: ingress.tenantRef,
      notificationId,
      recipientPrincipalId: principal,
      status: 'dispatched',
    })) {
      throw new PlatformError('CONFLICT');
    }
    deps.logger?.info('run notification dispatched', {
      tenantId: ingress.tenantRef,
      principalId: principal,
      runId: req.params.runId,
      notificationId,
    });
    res.status(201).json({
      notificationId,
      runId: req.params.runId,
      status: 'dispatched',
    });
  });

  router.get('/notifications', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.notificationRead);
    const notifications = await deps.controlPlaneStore.listNotificationDispatches(
      ingress.tenantRef,
      principalIdOf(ingress),
      100,
    );
    res.json({
      items: notifications.map(notification => ({
        notificationId: notification.notificationId,
        runId: notification.runId,
        status: notification.deliveryStatus,
        route: notification.deepLink.route,
        createdAt: notification.createdAt,
        updatedAt: notification.updatedAt,
      })),
    });
  });

  router.get('/notifications/:notificationId/open', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.notificationRead);
    const principal = principalIdOf(ingress);
    const notification = (await deps.controlPlaneStore.listNotificationDispatches(
      ingress.tenantRef,
      principal,
      500,
    )).find(candidate => candidate.notificationId === req.params.notificationId);
    if (!notification) throw new PlatformError('NOT_FOUND');
    await requireAntiProbingOwnedRun(deps, ingress, notification.runId);
    if (
      !await deps.controlPlaneStore.markNotificationStatus({
        tenantId: ingress.tenantRef,
        notificationId: notification.notificationId,
        recipientPrincipalId: principal,
        status: 'read',
      })
    ) {
      throw new PlatformError('NOT_FOUND');
    }
    deps.logger?.info('notification opened', {
      tenantId: ingress.tenantRef,
      principalId: principal,
      runId: notification.runId,
      notificationId: notification.notificationId,
    });
    res.json({
      runId: notification.runId,
      route: notification.deepLink.route,
    });
  });

  router.get('/goals', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.runRead);
    res.json({ items: [], status: 'empty', tenantId: ingress.tenantRef });
  });

  router.get('/voice/status', async (req, res) => {
    await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.voiceControl);
    const enabled = deps.voiceControl !== undefined;
    const response: VoiceStatusResponse = {
      adapterAvailable: enabled,
      supported: enabled,
      state: enabled ? 'ready' : 'disabled',
    };
    res.json(response);
  });

  router.post('/voice/sessions', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.voiceControl);
    if (!deps.voiceControl) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    assertBoundedJsonBody(req.body, 16 * 1024);
    rejectRawMediaFields(req.body);
    try {
      assertCredentialFreePayload(req.body, 'voice handshake');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const runId = safeString(req.body['runId'], 'runId');
    await requireAntiProbingOwnedRun(deps, ingress, runId);
    const metadata = req.body['metadata'] ?? {};
    if (
      !isRecord(metadata) ||
      Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 4 * 1024
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const voiceSessionId = randomUUID();
    const voiceSession = await deps.controlPlaneStore.createVoiceSession({
      tenantId: ingress.tenantRef,
      voiceSessionId,
      runId,
      principalId: principalIdOf(ingress),
      metadata: {
        ...metadata,
        handshake: 'metadata-only',
      },
    });
    deps.logger?.info('voice session created', {
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      runId,
      voiceSessionId,
    });
    const response: VoiceSessionResponse = {
      voiceSessionId: voiceSession.voiceSessionId,
      runId: voiceSession.runId,
      status: voiceSession.status,
      controlRevision: voiceSession.controlRevision,
      metadata: voiceSession.metadata,
    };
    res.status(201).json(response);
  });

  router.post('/voice/sessions/:voiceSessionId/control', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.voiceControl);
    if (!deps.voiceControl) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    assertBoundedJsonBody(req.body, 8 * 1024);
    rejectRawMediaFields(req.body);
    try {
      assertCredentialFreePayload(req.body, 'voice control');
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const voiceSession = await deps.controlPlaneStore.getVoiceSession(
      ingress.tenantRef,
      req.params.voiceSessionId,
    );
    const principal = principalIdOf(ingress);
    if (
      !voiceSession ||
      voiceSession.principalId !== principal
    ) {
      throw new PlatformError('NOT_FOUND');
    }
    const run = await requireAntiProbingOwnedRun(
      deps,
      ingress,
      voiceSession.runId,
    );
    const action = req.body['action'];
    if (action !== 'steer' && action !== 'abort') {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const expectedRevision = req.body['expectedRevision'];
    if (
      !Number.isSafeInteger(expectedRevision) ||
      Number(expectedRevision) < 0
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    if (action === 'abort' && Object.hasOwn(req.body, 'text')) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const rawText = action === 'steer'
      ? safeString(req.body['text'], 'text')
      : '';
    if (Buffer.byteLength(rawText, 'utf8') > 2 * 1024) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const redactedText = responseRedaction.redact(rawText).value;
    if (typeof redactedText !== 'string') {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const voicePayloadDigest = createHash('sha256')
      .update(redactedText)
      .digest('hex');
    const signalId = req.body['signalId'] === undefined
      ? randomUUID()
      : safeString(req.body['signalId'], 'signalId');
    if (signalId.length > 200) throw new PlatformError('VALIDATION_FAILED');
    const recorded = await deps.controlPlaneStore.recordVoiceControlSignal({
      tenantId: ingress.tenantRef,
      voiceSessionId: voiceSession.voiceSessionId,
      signalId,
      signal: action,
      expectedControlRevision: Number(expectedRevision),
      issuedBy: principal,
      payloadDigest: voicePayloadDigest,
    });
    if (recorded === 'conflict') throw new PlatformError('CONFLICT');
    const prior = recorded === 'replayed'
      ? (await deps.controlPlaneStore.listVoiceControlSignals(
          ingress.tenantRef,
          voiceSession.voiceSessionId,
          500,
        )).find(signal => signal.signalId === signalId)
      : undefined;
    if (prior?.deliveryStatus === 'delivered') {
      res.json({
        voiceSessionId: voiceSession.voiceSessionId,
        signalId,
        signal: action,
        status: 'replayed',
        controlRevision: Number(expectedRevision) + 1,
      });
      return;
    }
    try {
      await deps.voiceControl.bridgeVoiceControl({
        workflowId: deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
        voiceSessionId: voiceSession.voiceSessionId,
        intent: action,
        transcriptDigest: voicePayloadDigest,
      });
    } catch {
      await deps.controlPlaneStore.markVoiceControlSignalStatus({
        tenantId: ingress.tenantRef,
        voiceSessionId: voiceSession.voiceSessionId,
        signalId,
        status: 'failed',
        failureReason: 'temporal_delivery_failed',
      });
      throw new PlatformError('UPSTREAM_UNAVAILABLE');
    }
    if (!await deps.controlPlaneStore.markVoiceControlSignalStatus({
      tenantId: ingress.tenantRef,
      voiceSessionId: voiceSession.voiceSessionId,
      signalId,
      status: 'delivered',
    })) {
      throw new PlatformError('CONFLICT');
    }
    deps.logger?.info('voice control signal recorded', {
      tenantId: ingress.tenantRef,
      principalId: principal,
      runId: run.applicationOwned.runId,
      voiceSessionId: voiceSession.voiceSessionId,
      signal: action,
    });
    res.json({
      voiceSessionId: voiceSession.voiceSessionId,
      signalId,
      signal: action,
      status: recorded,
      controlRevision: Number(expectedRevision) + 1,
    });
  });

  router.post('/policy/recovery', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.policyRecover);
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    await deps.auditAction(ingress, 'policy.recovery_requested', {});
    res.json({ recovered: false, state: 'pending_review', audited: true });
  });

  router.get('/policy/kill-switch', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.operatorRead);
    res.json(await deps.controlPlaneStore.getPolicyState(ingress.tenantRef));
  });

  router.post('/policy/kill-switch', async (req, res) => {
    const ingress = await resolveAuthenticatedIngress(deps, req);
    await authorize(deps, req, CONTROL_PLANE_PERMISSIONS.policyManage);
    if (!isRecord(req.body) || typeof req.body['enabled'] !== 'boolean') {
      throw new PlatformError('VALIDATION_FAILED');
    }
    rejectRoutePrototypeKeys(req.body);
    const expectedVersion = req.body['expectedVersion'];
    if (!Number.isSafeInteger(expectedVersion) || Number(expectedVersion) < 0) {
      throw new PlatformError('VALIDATION_FAILED', {
        params: { field: 'expectedVersion' },
      });
    }
    if (!deps.auditAction) throw new PlatformError('DEPENDENCY_UNAVAILABLE');
    const reason = safeString(req.body['reason'], 'reason');
    await deps.auditAction(ingress, 'policy.kill_switch_change_authorized', {
      enabled: req.body['enabled'],
      expectedVersion,
      reason,
    });
    const policy = await deps.controlPlaneStore.setKillSwitch({
      tenantId: ingress.tenantRef,
      enabled: req.body['enabled'],
      reason,
      changedBy: principalIdOf(ingress),
      expectedVersion: Number(expectedVersion),
    });
    if (!policy) throw new PlatformError('CONFLICT');
    deps.logger?.info('policy kill switch changed', {
      tenantId: ingress.tenantRef,
      principalId: principalIdOf(ingress),
      enabled: policy.killSwitchEnabled,
      version: policy.version,
    });
    res.json(policy);
  });

  wrapAsyncRouteHandlers(router);
  router.use(platformErrorMiddleware);
  return router;
}
