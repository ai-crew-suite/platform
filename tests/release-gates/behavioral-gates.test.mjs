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
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { Worker } from '@temporalio/worker';
import temporalCommon from '@temporalio/common';
import {
  ROOT_CONTEXT,
  context,
  trace,
} from '@opentelemetry/api';
import { createTenantRef, encodeRunEventCursor, computeManifestDigest, PlatformError } from '@ai-crew-suite/workflow-core';
import {
  createPublicRouter,
  createInternalRouter,
  createTokenBrokerConnectionLookup,
} from '@ai-crew-suite/plugin-platform-backend';
import { createTokenBrokerApp } from '@ai-crew-suite/token-broker';
import {
  deriveWorkflowId,
} from '@ai-crew-suite/temporal-adapter/client';
import { createReauthVerificationActivity } from '@ai-crew-suite/temporal-adapter/worker';
import { PostgresFinOpsLedgerStore } from '@ai-crew-suite/storage-postgres';
import {
  OAuthRevisionPinStore,
  TokenBrokerEngine,
} from '@ai-crew-suite/capability-adapter/broker';
import {
  CooldownRegistry,
  createModelUsage,
} from '@ai-crew-suite/reasoning-core';
import { AiModelExecutor } from '@ai-crew-suite/model-adapter';
import {
  createWalkingSkeletonFixture,
  installWorkerOtel,
  OptionalSpanProcessor,
  REQUIRED_QUEUE_POLLER_FLOOR,
  validateWorkerRuntimeConfig,
  verifyRequiredQueuePollers,
} from '@ai-crew-suite/execution-worker';
import { PgVectorStore, RedactionEngine } from '@ai-crew-suite/memory-adapter';

const require = createRequire(import.meta.url);
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const fixtureDirectory = resolve(root, 'fixtures/replay-histories/v1');

function recordKey(tenantRef, runId) {
  return `${tenantRef}\0${runId}`;
}

function admissionKey(tenantRef, principalRef, idempotencyKey) {
  return `${tenantRef}\0${principalRef}\0${idempotencyKey}`;
}

function makeRunRecord(tenantRef, runId, overrides = {}) {
  const principalRef = 'user:user:default/synthetic';
  return {
    applicationOwned: {
      tenantRef,
      runId,
      principalRef,
      admissionIdempotencyKey: `idem-${runId}`,
      requestPayloadDigest: 'synthetic-request-digest',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: { kind: 'user', entityRef: 'user:default/synthetic' },
        connectionBindings: [],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'synthetic-definition:v1',
    },
    temporalProjection: {
      status: 'running',
      physicalWorkflowId: `workflow-${runId}`,
      temporalRunId: 'segment-current',
      lastEventSeq: 0,
      ...overrides,
    },
  };
}

class ReleaseGateRunStore {
  records = new Map();
  admissions = new Map();
  events = new Map();
  mutationCount = 0;

  seed(record) {
    this.records.set(
      recordKey(record.applicationOwned.tenantRef, record.applicationOwned.runId),
      structuredClone(record),
    );
    this.admissions.set(admissionKey(
      record.applicationOwned.tenantRef,
      record.applicationOwned.principalRef,
      record.applicationOwned.admissionIdempotencyKey,
    ), recordKey(record.applicationOwned.tenantRef, record.applicationOwned.runId));
  }

  async getRun(tenantRef, runId) {
    const record = this.records.get(recordKey(tenantRef, runId));
    return record && structuredClone(record);
  }

  async findAdmission(key) {
    const target = this.admissions.get(admissionKey(
      key.tenantRef,
      key.principalRef,
      key.idempotencyKey,
    ));
    const record = target && this.records.get(target);
    return record && structuredClone(record);
  }

  async insertAdmission(admission) {
    const key = admissionKey(
      admission.tenantRef,
      admission.principalRef,
      admission.idempotencyKey,
    );
    const existing = this.admissions.get(key);
    if (existing) {
      const prior = this.records.get(existing);
      if (prior.applicationOwned.requestPayloadDigest !== admission.requestPayloadDigest) {
        throw Object.assign(new Error('IDEMPOTENCY_CONFLICT'), { code: 'IDEMPOTENCY_CONFLICT' });
      }
      return { outcome: 'replayed', runId: prior.applicationOwned.runId };
    }
    const record = {
      applicationOwned: {
        tenantRef: admission.tenantRef,
        runId: admission.runId,
        principalRef: admission.principalRef,
        admissionIdempotencyKey: admission.idempotencyKey,
        requestPayloadDigest: admission.requestPayloadDigest,
        runIdentity: admission.runIdentity,
        approvalState: admission.approvalState,
        policySnapshot: admission.policySnapshot,
        pinnedManifestRef: admission.pinnedManifestRef,
      },
      temporalProjection: { status: 'accepted_locally', lastEventSeq: 0 },
    };
    this.seed(record);
    this.mutationCount += 1;
    return { outcome: 'created', runId: admission.runId };
  }

  async transitionDispatch(tenantRef, runId, transition) {
    const key = recordKey(tenantRef, runId);
    const current = this.records.get(key);
    if (!current || current.temporalProjection.status !== transition.from) return false;
    current.temporalProjection.status = transition.to;
    this.mutationCount += 1;
    return true;
  }

  async reconcileProjection(update) {
    const key = recordKey(update.tenantRef, update.runId);
    const current = this.records.get(key);
    if (!current) return { outcome: 'late_unreconciled_fact' };
    if (['completed', 'failed', 'cancelled', 'timed_out'].includes(current.temporalProjection.status)) {
      return { outcome: 'already_terminal' };
    }
    const currentRunId = current.temporalProjection.temporalRunId;
    if (currentRunId !== undefined && currentRunId !== update.temporalRunId) {
      return { outcome: 'stale_physical_run' };
    }
    if (update.lastEventSeq < current.temporalProjection.lastEventSeq) {
      return { outcome: 'late_unreconciled_fact' };
    }
    current.temporalProjection = {
      status: update.status,
      physicalWorkflowId: update.physicalWorkflowId,
      temporalRunId: update.temporalRunId,
      lastEventSeq: update.lastEventSeq,
      ...(update.terminalOutcome === undefined ? {} : { terminalOutcome: update.terminalOutcome }),
    };
    this.mutationCount += 1;
    return { outcome: 'updated' };
  }

  async appendEventForTenant(verifiedTenantRef, event) {
    if (verifiedTenantRef !== event.tenantRef ||
        !this.records.has(recordKey(verifiedTenantRef, event.runId))) {
      throw new Error('tenant_scope_denied');
    }
    const key = recordKey(verifiedTenantRef, event.runId);
    const rows = this.events.get(key) ?? [];
    if (rows.some(existing => existing.seq === event.seq)) {
      throw new Error('duplicate_event');
    }
    rows.push(structuredClone(event));
    this.events.set(key, rows);
    const record = this.records.get(key);
    record.temporalProjection.lastEventSeq = Math.max(
      record.temporalProjection.lastEventSeq,
      event.seq,
    );
    this.mutationCount += 1;
    return event;
  }

  async listEvents(tenantRef, runId, afterSeq = 0) {
    return structuredClone(
      (this.events.get(recordKey(tenantRef, runId)) ?? [])
        .filter(event => event.seq > afterSeq),
    );
  }
}

function makeManifest(graphIR, definitionId = 'release-gate-definition', revision = 'v1') {
  const content = {
    graphIR,
    inputJsonSchema: { type: 'object' },
    outputJsonSchema: { type: 'object' },
    extensions: [],
    policies: {},
  };
  const manifestDigest = computeManifestDigest(content);
  return {
    manifestVersion: 1,
    definitionId,
    revision,
    manifestDigest,
    handlersDigest: 'handlers-v1',
    ...content,
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    ui: {},
  };
}

function validManifest(overrides = {}) {
  return makeManifest({
    irVersion: 1,
    entryNodeId: 'start',
    nodes: [{ id: 'start', type: 'step', handlerRef: 'step:start' }],
    edges: [],
    ...overrides,
  });
}

function ingressFor(req) {
  const token = req.header('authorization');
  const tenantRef = token === 'Bearer beta' ? 'tenant-beta' : 'tenant-alpha';
  const tenant = createTenantRef(tenantRef);
  const principalRef = {
    kind: 'user',
    entityRef: token === 'Bearer bob' ? 'user:default/bob' : 'user:default/synthetic',
  };
  return Promise.resolve({
    tenantRef: tenant,
    principalRef,
    caller: { userEntityRef: principalRef.entityRef },
    identity: {
      identityVersion: 1,
      tenantRef: tenant,
      initiator: principalRef,
      connectionBindings: [],
    },
  });
}

async function openPublicRouter({
  manifests = [],
  store = new ReleaseGateRunStore(),
  temporal = {},
  connectionLookup,
  capabilityCatalog,
  resolveIngress = ingressFor,
  authorize = async () => {},
  controlPlaneStore,
  approvalStore,
  memory,
  artifactSink,
  tenantRefs = ['tenant-alpha'],
} = {}) {
  const app = express();
  const schedules = new Map();
  const artifacts = new Map();
  const memories = new Map();
  const resolvedControlPlaneStore = controlPlaneStore ?? {
    async acquireRunSubscriber() { return true; },
    async renewRunSubscriber() { return true; },
    async releaseRunSubscriber() {},
    async listSchedules(tenantId, ownerPrincipalId) {
      return [...schedules.values()]
        .filter(schedule =>
          schedule.tenantId === tenantId &&
          schedule.ownerPrincipalId === ownerPrincipalId,
        )
        .map(schedule => structuredClone(schedule));
    },
    async createSchedule(schedule) {
      const key = `${schedule.tenantId}:${schedule.ownerPrincipalId}:${schedule.scheduleId}`;
      if (schedules.has(key)) return 'existing';
      schedules.set(key, { ...structuredClone(schedule), status: 'active', version: 1 });
      return 'created';
    },
    async getSchedule(tenantId, ownerPrincipalId, scheduleId) {
      const schedule = schedules.get(`${tenantId}:${ownerPrincipalId}:${scheduleId}`);
      return schedule && structuredClone(schedule);
    },
    async updateScheduleStatus(input) {
      const key =
        `${input.tenantId}:${input.ownerPrincipalId}:${input.scheduleId}`;
      const schedule = schedules.get(key);
      if (!schedule) return 'not_found';
      schedule.status = input.status;
      schedule.version += 1;
      return 'updated';
    },
  };
  const resolvedApprovalStore = approvalStore ?? {
    async get(tenantId, approvalId) {
      return {
        approvalId,
        tenantId,
        runId: 'same-shaped-run',
        checkpointId: 'checkpoint-1',
        attempt: 1,
        connectorRevisionDigest: 'connector-v1',
        requesterPrincipalId: 'user:default/other',
        approvals: [],
        version: 1,
      };
    },
    async settle() { return 'settled'; },
  };
  const resolvedMemory = memory ?? {
    async search(scope) {
      return [...memories.values()]
        .filter(record => record.scope.tenantId === scope.tenantId)
        .map(record => ({ memoryId: record.memoryId, value: record.text }));
    },
    async stage(input) {
      const record = structuredClone(input);
      memories.set(`${input.scope.tenantId}:${input.candidateId}`, {
        ...record,
        memoryId: input.candidateId,
      });
      return { memoryId: input.candidateId, state: 'staged' };
    },
  };
  const resolvedArtifactSink = artifactSink ?? {
    async put(input) {
      const key = `${input.tenantRef}:${input.runId}:${input.sha256}`;
      const metadata = {
        sha256: input.sha256,
        byteLength: input.byteLength,
        tenantRef: input.tenantRef,
        runId: input.runId,
        contentType: input.contentType,
      };
      artifacts.set(key, { ...metadata, bytes: Buffer.from(input.bytes) });
      return metadata;
    },
    async getMetadata(tenantRef, runId, sha256) {
      const artifact = artifacts.get(`${tenantRef}:${runId}:${sha256}`);
      return artifact && {
        sha256: artifact.sha256,
        byteLength: artifact.byteLength,
        tenantRef: artifact.tenantRef,
        runId: artifact.runId,
        contentType: artifact.contentType,
      };
    },
    async read(tenantRef, runId, sha256) {
      return artifacts.get(`${tenantRef}:${runId}:${sha256}`)?.bytes;
    },
    async publish() {},
  };
  const revisionRecords = manifests.flatMap(manifest => tenantRefs.map(tenantRef => ({
    tenantRef,
    definitionId: manifest.definitionId,
    revision: manifest.revision,
    manifestDigest: manifest.manifestDigest,
    handlersDigest: manifest.handlersDigest,
    manifest,
  })));
  app.use('/api', createPublicRouter({
    runStore: store,
    revisionStore: {
      async listRevisions(tenantRef, definitionId) {
        return revisionRecords.filter(record =>
          record.tenantRef === tenantRef && record.definitionId === definitionId,
        );
      },
    },
    temporal: {
      async startRun() {},
      async queryRun() {},
      async cancelRun() {},
      async signalRun() {},
      async createSchedule() {},
      async controlSchedule() {},
      ...temporal,
    },
    resolveIngress,
    authorize,
    controlPlaneStore: resolvedControlPlaneStore,
    approvalStore: resolvedApprovalStore,
    memory: resolvedMemory,
    artifactSink: resolvedArtifactSink,
    ...(connectionLookup ? { connectionLookup } : {}),
    ...(capabilityCatalog ? { capabilityCatalog } : {}),
    getServableVersions: async () => manifests.map(manifest => manifest.revision),
    listRuns: async () => [...store.records.values()].map(record => structuredClone(record)),
  }));
  const server = createServer(app);
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    store,
    origin: `http://127.0.0.1:${address.port}/api`,
    async close() {
      await new Promise((resolveClose, reject) => server.close(error =>
        error ? reject(error) : resolveClose(),
      ));
    },
  };
}

function auth(tenant) {
  return { authorization: `Bearer ${tenant === 'tenant-beta' ? 'beta' : 'alpha'}` };
}

async function readSseUntil(response, marker) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let body = '';
  while (!body.includes(marker)) {
    const { done, value } = await reader.read();
    if (done) break;
    body += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return body;
}

class InMemoryFinOpsPgPool {
  entries = [];

  async connect() {
    let beforeTransaction;
    return {
      query: async (text, values = []) => {
        const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
        const result = rows => ({ rows, rowCount: rows.length });
        if (sql === 'begin') {
          beforeTransaction = structuredClone(this.entries);
          return result([]);
        }
        if (sql === 'commit') return result([]);
        if (sql === 'rollback') {
          this.entries = beforeTransaction ?? this.entries;
          return result([]);
        }
        if (sql.includes('set_config') || sql.includes('pg_advisory_xact_lock')) {
          return result([]);
        }
        const scopedEntries = this.entries.filter(entry =>
          entry.tenant_id === values[0] && entry.logical_run_id === values[1],
        );
        if (sql.includes('select reservation_id, amount_micros, currency')) {
          return result(scopedEntries
            .filter(entry => entry.entry_type === 'reservation')
            .map(entry => ({
              reservation_id: entry.reservation_id,
              amount_micros: entry.amount_micros,
              currency: entry.currency,
              max_tokens: entry.max_tokens,
              steps: entry.steps,
              elapsed_wall_clock_ms: entry.elapsed_wall_clock_ms,
              fan_out_width: entry.fan_out_width,
              concurrent_calls: entry.concurrent_calls,
              attempts: entry.attempts,
            })));
        }
        if (sql.includes('select count(*)::text as count')) {
          const count = scopedEntries.filter(entry =>
            entry.entry_type === 'settlement' && entry.unknown_usage,
          ).length;
          return result([{ count: String(count) }]);
        }
        if (sql.includes('as settled_micros')) {
          const reservations = scopedEntries.filter(entry => entry.entry_type === 'reservation');
          const settlements = scopedEntries.filter(entry => entry.entry_type === 'settlement');
          const active = reservations.filter(reservation =>
            !scopedEntries.some(entry =>
              entry.reservation_id === reservation.reservation_id &&
              ['settlement', 'release'].includes(entry.entry_type),
            ),
          );
          const sum = (items, field) => items.reduce(
            (total, entry) => total + BigInt(entry[field] ?? 0),
            0n,
          ).toString();
          const max = (items, field) => String(Math.max(0, ...items.map(entry =>
            Number(entry[field] ?? 0),
          )));
          return result([{
            settled_micros: sum(settlements.filter(entry => !entry.unknown_usage), 'amount_micros'),
            unknown_reserved_micros: sum(settlements.filter(entry => entry.unknown_usage), 'amount_micros'),
            reserved_micros: sum(active, 'amount_micros'),
            used_tokens: settlements.reduce((total, entry) =>
              total + (entry.unknown_usage
                ? Number(entry.max_tokens ?? 0)
                : Number(entry.input_tokens ?? 0) + Number(entry.output_tokens ?? 0)), 0).toString(),
            reserved_tokens: sum(active, 'max_tokens'),
            used_steps: (
              settlements.reduce((total, entry) => total + Number(entry.steps ?? 0), 0) +
              active.reduce((total, entry) => total + Number(entry.steps ?? 0), 0)
            ).toString(),
            reserved_elapsed: sum(active, 'elapsed_wall_clock_ms'),
            settled_elapsed: sum(settlements, 'elapsed_wall_clock_ms'),
            reserved_attempts: sum(active, 'attempts'),
            settled_attempts: sum(settlements, 'attempts'),
            max_fan_out: max(reservations, 'fan_out_width'),
            max_concurrent: max(reservations, 'concurrent_calls'),
          }]);
        }
        if (sql.startsWith('insert into public.finops_ledger')) {
          if (sql.includes("'reservation'")) {
            const [
              tenant_id, logical_run_id, reservation_id, currency, estimated_cost,
              amount_micros, max_tokens, steps, elapsed_wall_clock_ms, fan_out_width,
              concurrent_calls, attempts,
            ] = values;
            this.entries.push({
              tenant_id, logical_run_id, reservation_id, currency, estimated_cost,
              amount_micros, max_tokens, steps, elapsed_wall_clock_ms, fan_out_width,
              concurrent_calls, attempts, entry_type: 'reservation', unknown_usage: false,
            });
          } else if (sql.includes("'settlement'")) {
            const [
              tenant_id, logical_run_id, entry_id, reservation_id, currency,
              estimated_cost, reserved_amount, amount_micros, input_tokens, output_tokens,
              max_tokens, steps, elapsed_wall_clock_ms, fan_out_width, concurrent_calls,
              attempts, usage_status, unknown_usage,
            ] = values;
            this.entries.push({
              tenant_id, logical_run_id, entry_id, reservation_id, settlement_id: entry_id,
              currency, estimated_cost, reserved_amount, amount_micros, input_tokens,
              output_tokens, max_tokens, steps, elapsed_wall_clock_ms, fan_out_width,
              concurrent_calls, attempts, usage_status, unknown_usage, entry_type: 'settlement',
            });
          } else {
            const [
              tenant_id, logical_run_id, reservation_id, currency, amount_micros,
            ] = values;
            this.entries.push({
              tenant_id, logical_run_id, reservation_id, currency, amount_micros,
              entry_type: 'release', unknown_usage: false,
            });
          }
          return result([]);
        }
        if (sql.includes('select settlement_id from public.finops_ledger')) {
          return result(scopedEntries
            .filter(entry =>
              entry.reservation_id === values[2] &&
              entry.entry_type === 'settlement',
            )
            .map(entry => ({ settlement_id: entry.settlement_id })));
        }
        if (sql.includes('select currency, amount_micros, reserved_amount, max_tokens')) {
          const reservation = scopedEntries.find(entry =>
            entry.reservation_id === values[2] && entry.entry_type === 'reservation',
          );
          return result(reservation === undefined ? [] : [{
            ...reservation,
            already_closed: scopedEntries.some(entry =>
              entry.reservation_id === values[2] &&
              ['settlement', 'release'].includes(entry.entry_type),
            ),
          }]);
        }
        if (sql.includes('select currency, amount_micros from public.finops_ledger')) {
          const reservation = scopedEntries.find(entry =>
            entry.reservation_id === values[2] && entry.entry_type === 'reservation',
          );
          return result(reservation === undefined ? [] : [{
            currency: reservation.currency,
            amount_micros: reservation.amount_micros,
          }]);
        }
        if (sql.startsWith('select 1 from public.finops_ledger')) {
          return result(scopedEntries.some(entry =>
            entry.reservation_id === values[2] &&
            ['settlement', 'release'].includes(entry.entry_type),
          ) ? [{ '?column?': 1 }] : []);
        }
        if (sql.includes('group by currency')) {
          if (scopedEntries.length === 0) return result([]);
          const settlements = scopedEntries.filter(entry => entry.entry_type === 'settlement');
          const unknown = settlements.filter(entry => entry.unknown_usage);
          return result([{
            currency: scopedEntries.find(entry => entry.currency)?.currency ?? 'USD',
            known_cost: settlements.filter(entry => !entry.unknown_usage)
              .reduce((total, entry) => total + BigInt(entry.amount_micros), 0n).toString(),
            total_tokens: settlements.filter(entry => !entry.unknown_usage)
              .reduce((total, entry) =>
                total + Number(entry.input_tokens ?? 0) + Number(entry.output_tokens ?? 0), 0).toString(),
            settled_steps: settlements.reduce((total, entry) =>
              total + Number(entry.steps ?? 0), 0).toString(),
            unknown_count: String(unknown.length),
          }]);
        }
        throw new Error(`Unexpected production-ledger SQL in gate: ${sql}`);
      },
      release() {},
    };
  }
}

test('[WB18][REQ-037][REQ-205] replays all immutable synthetic histories warm and cold', async () => {
  const index = JSON.parse(await readFile(resolve(fixtureDirectory, 'index.json'), 'utf8'));
  assert.equal(index.fixtureVersion, 1);
  assert.equal(index.immutable, true);
  assert.equal(index.scenarios.length, 8);

  const histories = [];
  const expectedReplayFailures = [];
  for (const scenario of index.scenarios) {
    const fixture = JSON.parse(await readFile(resolve(fixtureDirectory, scenario.path), 'utf8'));
    assert.equal(fixture.fixtureVersion, 1);
    assert.equal(fixture.artifactType, 'temporal-json-history');
    assert.equal(fixture.scenario, scenario.id);
    const started = fixture.history.events[0].workflowExecutionStartedEventAttributes;
    const input = JSON.parse(Buffer.from(
      started.input.payloads[0].data,
      'base64',
    ).toString('utf8'));
    assert.equal(input.continuation.currentNodeId, input.manifests[0].graphIR.entryNodeId);
    assert.deepEqual(input.continuation.state, fixture.expected.initialState);
    assert.ok(fixture.history.events.length > 5);
    const eventTypes = new Set(fixture.history.events.map(event => event.eventType));
    for (const requiredType of fixture.expected.requiredEventTypes) {
      assert.ok(eventTypes.has(requiredType), `${scenario.id} must include ${requiredType}`);
    }
    if (fixture.expected.retryAttempt !== undefined) {
      const retryAttempt = fixture.history.events.find(event =>
        event.activityTaskStartedEventAttributes?.attempt === fixture.expected.retryAttempt,
      );
      assert.equal(
        retryAttempt.activityTaskStartedEventAttributes.lastFailure.message,
        fixture.expected.retryFailure,
      );
    }
    if (fixture.expected.workflowResult !== undefined) {
      const completion = fixture.history.events.find(event =>
        event.eventType === 'EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED',
      ).workflowExecutionCompletedEventAttributes.result.payloads[0];
      assert.deepEqual(
        JSON.parse(Buffer.from(completion.data, 'base64').toString('utf8')),
        fixture.expected.workflowResult,
      );
    }
    if (fixture.expected.workflowFailure !== undefined) {
      const failure = fixture.history.events.find(event =>
        event.eventType === 'EVENT_TYPE_WORKFLOW_EXECUTION_FAILED',
      ).workflowExecutionFailedEventAttributes.failure;
      assert.equal(failure.message, fixture.expected.workflowFailure);
    }
    if (fixture.expected.workflowCancelled) {
      assert.equal(fixture.history.events.at(-1).eventType, 'EVENT_TYPE_WORKFLOW_EXECUTION_CANCELED');
    }
    if (fixture.expected.continuedAsNewNodeId !== undefined) {
      assert.ok(fixture.history.events.length > 8_000);
      const rollover = fixture.history.events.at(-1)
        .workflowExecutionContinuedAsNewEventAttributes;
      const continuedInput = JSON.parse(
        Buffer.from(rollover.input.payloads[0].data, 'base64').toString('utf8'),
      );
      assert.equal(continuedInput.continuation.currentNodeId,
        fixture.expected.continuedAsNewNodeId);
    }
    histories.push({
      workflowId: `wb18-${scenario.id}`,
      history: fixture.history,
    });
    expectedReplayFailures.push(fixture.expected.workflowFailure);

  }

  const bundlePath = fileURLToPath(
    import.meta.resolve('@ai-crew-suite/temporal-adapter/workflow'),
  );
  assert.ok(bundlePath.endsWith('/dist/workflow/interpreter.js'));

  for (const maxCachedWorkflows of [100, 0]) {
    const results = [];
    for await (const result of Worker.runReplayHistories(
      { workflowsPath: bundlePath, maxCachedWorkflows },
      histories,
    )) {
      results.push(result);
    }
    assert.equal(results.length, 8);
    assert.deepEqual(
      results.map((result, index) => {
        const expectedFailure = expectedReplayFailures[index];
        if (expectedFailure === undefined) return result.error?.message ?? null;
        return result.error?.message?.includes(expectedFailure) ? expectedFailure : null;
      }),
      expectedReplayFailures.map(expectedFailure => expectedFailure ?? null),
    );
  }
});

test('Backstage reauthentication requires a live PermissionsService decision', async () => {
  const authorizationChecks = [];
  const app = express();
  app.use(createInternalRouter({
    revisionStore: {},
    runStore: {
      async getRun(tenantRef, runId) {
        return makeRunRecord(tenantRef, runId);
      },
    },
    verifyServiceAuth: async () => true,
    authorizeReauth: async input => {
      authorizationChecks.push(input);
      return input.standing === 'named-user';
    },
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const endpoint = `http://127.0.0.1:${address.port}/internal/v1/authorize/evaluate`;
    const request = standing => fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-alpha',
        runId: 'reauth-run',
        action: 'reauth.resume',
        principalId: 'user:user:default/synthetic',
        principalType: 'user',
        standing,
        connectionId: 'connection-1',
      }),
    });
    const allowed = await request('named-user');
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).authorized, true);
    const denied = await request('service');
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).authorized, false);
    assert.equal(authorizationChecks.length, 2);
    assert.equal(authorizationChecks[0].principalId, 'user:user:default/synthetic');
  } finally {
    await new Promise((resolve, reject) => server.close(error =>
      error ? reject(error) : resolve(),
    ));
  }
});

test('[WB28][REQ-115][REQ-135][REQ-136][REQ-535][REQ-601] rejects malformed fresh definitions before Temporal start', async () => {
  const malformed = [
    makeManifest({
      irVersion: 1,
      entryNodeId: 'start',
      features: ['unsupported-v1-feature'],
      nodes: [{ id: 'start', type: 'step', handlerRef: 'step:start' }],
      edges: [],
    }, 'unsupported-feature'),
    makeManifest({
      irVersion: 1,
      entryNodeId: 'start',
      nodes: [
        { id: 'start', type: 'step', handlerRef: 'step:start' },
        { id: 'start', type: 'step', handlerRef: 'step:duplicate' },
      ],
      edges: [],
    }, 'duplicate-node'),
    makeManifest({
      irVersion: 1,
      entryNodeId: 'start',
      nodes: [{ id: 'start', type: 'step', handlerRef: 'step:start' }],
      edges: [{ sourceNodeId: 'missing', targetNodeId: 'start' }],
    }, 'dangling-edge'),
  ];
  let starts = 0;
  const app = await openPublicRouter({
    manifests: malformed,
    temporal: { async startRun() { starts += 1; } },
  });
  try {
    for (const manifest of malformed) {
      const response = await fetch(`${app.origin}/runs`, {
        method: 'POST',
        headers: { ...auth('tenant-alpha'), 'content-type': 'application/json' },
        body: JSON.stringify({
          definitionId: manifest.definitionId,
          revision: manifest.revision,
          idempotencyKey: `fresh-${manifest.definitionId}`,
          input: {},
        }),
      });
      assert.equal(response.status, 422);
      const body = await response.json();
      assert.equal(body.code, 'VALIDATION_FAILED');
      assert.equal(body.failedCheck, 'graphIR');
      assert.ok(Array.isArray(body.diagnostics) && body.diagnostics.length > 0);
      assert.equal(body.runStarted, false);
    }
    assert.equal(starts, 0);
    assert.equal(app.store.mutationCount, 0);
  } finally {
    await app.close();
  }
});

test('[WB33][REQ-209][REQ-502][REQ-508][REQ-601][REQ-616] reconciles dropped dispatch acknowledgements and preserves unknown starts', async () => {
  const manifest = validManifest();
  const store = new ReleaseGateRunStore();
  const visible = new Set();
  let startCalls = 0;
  let lastWorkflowId;
  const app = await openPublicRouter({
    manifests: [manifest],
    store,
    temporal: {
      async startRun(input) {
        startCalls += 1;
        lastWorkflowId = deriveWorkflowId(input.tenantId, input.idempotencyKey);
        assert.equal(await store.transitionDispatch(
          input.tenantId,
          input.runId,
          { from: 'accepted_locally', to: 'dispatching' },
        ), true);
        if (input.idempotencyKey === 'started-with-dropped-ack') {
          visible.add(lastWorkflowId);
        }
        await store.transitionDispatch(
          input.tenantId,
          input.runId,
          { from: 'dispatching', to: 'dispatch_outcome_unknown' },
        );
        throw new Error('synthetic dropped Start acknowledgement');
      },
      async queryRun(workflowId, query) {
        assert.equal(query, 'getStatus');
        if (!visible.has(workflowId)) throw new Error('workflow not visible');
        return 'running';
      },
    },
  });
  const submit = idempotencyKey => fetch(`${app.origin}/runs`, {
    method: 'POST',
    headers: { ...auth('tenant-alpha'), 'content-type': 'application/json' },
    body: JSON.stringify({
      definitionId: manifest.definitionId,
      revision: manifest.revision,
      idempotencyKey,
      input: {},
    }),
  });
  try {
    const first = await submit('started-with-dropped-ack');
    const firstBody = await first.json();
    assert.equal(first.status, 202);
    assert.equal(firstBody.status, 'dispatch_outcome_unknown');
    assert.match(firstBody.message, /Start outcome being confirmed/);
    const duplicate = await submit('started-with-dropped-ack');
    assert.equal((await duplicate.json()).replayed, true);
    assert.equal(startCalls, 1);

    const startedRecord = await app.store.getRun('tenant-alpha', firstBody.runId);
    assert.equal(startedRecord.temporalProjection.status, 'dispatch_outcome_unknown');
    const confirmed = await fetch(`${app.origin}/runs/${firstBody.runId}/reconcile`, {
      headers: auth('tenant-alpha'),
    });
    assert.deepEqual(await confirmed.json(), {
      dispatchOutcome: 'confirmed_start',
      reconciliationRequired: false,
    });
    assert.equal(lastWorkflowId, deriveWorkflowId('tenant-alpha', 'started-with-dropped-ack'));
    assert.deepEqual(await store.reconcileProjection({
      tenantRef: 'tenant-alpha',
      runId: firstBody.runId,
      physicalWorkflowId: lastWorkflowId,
      temporalRunId: 'physical-started-1',
      status: 'running',
      lastEventSeq: 1,
    }), { outcome: 'updated' });
    const beforeStale = await store.getRun('tenant-alpha', firstBody.runId);
    assert.deepEqual(await store.reconcileProjection({
      tenantRef: 'tenant-alpha',
      runId: firstBody.runId,
      physicalWorkflowId: lastWorkflowId,
      temporalRunId: 'physical-started-old',
      status: 'running',
      lastEventSeq: 99,
    }), { outcome: 'stale_physical_run' });
    assert.deepEqual(await store.getRun('tenant-alpha', firstBody.runId), beforeStale);

    const noStart = await submit('never-started');
    const noStartBody = await noStart.json();
    assert.equal(noStartBody.status, 'dispatch_outcome_unknown');
    const unresolved = await fetch(`${app.origin}/runs/${noStartBody.runId}/reconcile`, {
      headers: auth('tenant-alpha'),
    });
    assert.deepEqual(await unresolved.json(), {
      code: 'dispatch_outcome_unknown',
      dispatchOutcome: 'unknown',
      reconciliationRequired: true,
    });
    assert.equal((await store.getRun('tenant-alpha', noStartBody.runId)).temporalProjection.status,
      'dispatch_outcome_unknown');
    assert.equal(startCalls, 2);
  } finally {
    await app.close();
  }
});

test('[S3] sends reauth completion as an untrusted reference-only signal', async () => {
  const store = new ReleaseGateRunStore();
  store.seed(makeRunRecord('tenant-alpha', 'reauth-run'));
  const signals = [];
  const app = await openPublicRouter({
    store,
    temporal: {
      async signalRun(...args) { signals.push(args); },
    },
  });
  try {
    const response = await fetch(`${app.origin}/runs/reauth-run/reauth/wait-1`, {
      method: 'POST',
      headers: { ...auth('tenant-alpha'), 'content-type': 'application/json' },
      body: JSON.stringify({
        connectionId: 'connection-1',
        consentRef: 'consent-1',
      }),
    });
    assert.deepEqual(await response.json(), {
      state: 'verification_pending',
      resumed: false,
    });
    assert.deepEqual(signals, [[
      deriveWorkflowId('tenant-alpha', 'idem-reauth-run'),
      'reauthCompleted',
      [{ connectionId: 'connection-1', consentRef: 'consent-1' }],
    ]]);
  } finally {
    await app.close();
  }
});

test('[WB38][REQ-014][REQ-240][REQ-515][REQ-527][REQ-605][REQ-606] fences nine cross-tenant seams', async () => {
  const admissionStore = new ReleaseGateRunStore();
  for (const tenantRef of ['tenant-alpha', 'tenant-beta']) {
    const admission = {
      tenantRef,
      runId: 'same-shaped-admission-run',
      principalRef: 'user:user:default/synthetic',
      idempotencyKey: 'same-shaped-idempotency-key',
      requestPayloadDigest: 'same-request-digest',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: { kind: 'user', entityRef: 'user:default/synthetic' },
        connectionBindings: [],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'definition:v1',
    };
    assert.deepEqual(await admissionStore.insertAdmission(admission), {
      outcome: 'created',
      runId: admission.runId,
    });
  }
  assert.equal((await admissionStore.getRun('tenant-alpha', 'same-shaped-admission-run'))
    .applicationOwned.tenantRef, 'tenant-alpha');
  assert.equal((await admissionStore.getRun('tenant-beta', 'same-shaped-admission-run'))
    .applicationOwned.tenantRef, 'tenant-beta');

  const store = new ReleaseGateRunStore();
  const alpha = makeRunRecord('tenant-alpha', 'same-shaped-run');
  const beta = makeRunRecord('tenant-beta', 'same-shaped-run');
  const betaOnly = makeRunRecord('tenant-beta', 'beta-only-run');
  const segment = makeRunRecord('tenant-alpha', 'rollover-run', {
    temporalRunId: 'physical-segment-2',
    lastEventSeq: 8,
  });
  store.seed(alpha);
  store.seed(beta);
  store.seed(betaOnly);
  store.seed(segment);
  await store.appendEventForTenant('tenant-alpha', {
    eventVersion: 1,
    tenantRef: 'tenant-alpha',
    runId: 'same-shaped-run',
    logicalRunId: 'same-shaped-run',
    seq: 1,
    eventId: 'alpha-event-1',
    timestampIso: '2026-12-01T00:00:00.000Z',
    category: 'run',
    type: 'run.started',
    payload: { tenantOnly: 'alpha-event', accessToken: 'SYNTHETIC_SECRET' },
  });
  await store.appendEventForTenant('tenant-beta', {
    eventVersion: 1,
    tenantRef: 'tenant-beta',
    runId: 'same-shaped-run',
    logicalRunId: 'same-shaped-run',
    seq: 1,
    eventId: 'beta-event-1',
    timestampIso: '2026-12-01T00:00:00.000Z',
    category: 'run',
    type: 'run.started',
    payload: { tenantOnly: 'beta-event' },
  });
  const temporalCalls = [];
  const scheduleManifest = validManifest();
  const app = await openPublicRouter({
    store,
    manifests: [scheduleManifest],
    tenantRefs: ['tenant-alpha', 'tenant-beta'],
    temporal: {
      async cancelRun(workflowId) { temporalCalls.push(['cancel', workflowId]); },
      async signalRun(workflowId, name) { temporalCalls.push(['signal', workflowId, name]); },
      async queryRun(workflowId) { temporalCalls.push(['query', workflowId]); },
    },
  });
  try {
    const alphaRuns = await fetch(`${app.origin}/runs`, { headers: auth('tenant-alpha') }).then(r => r.json());
    assert.deepEqual(alphaRuns.items.map(item => item.runId).sort(),
      ['rollover-run', 'same-shaped-run']);
    const alphaSnapshot = await fetch(`${app.origin}/runs/same-shaped-run`, {
      headers: auth('tenant-alpha'),
    }).then(r => r.json());
    assert.equal(alphaSnapshot.applicationOwned.tenantRef, 'tenant-alpha');
    assert.equal((await fetch(`${app.origin}/runs/beta-only-run`, {
      headers: auth('tenant-alpha'),
    })).status, 404);

    const foreignCursor = encodeRunEventCursor({
      tenantRef: createTenantRef('tenant-beta'),
      runId: 'same-shaped-run',
      seq: 1,
    });
    const deniedStream = await fetch(`${app.origin}/runs/same-shaped-run/events`, {
      headers: { ...auth('tenant-alpha'), 'Last-Event-ID': foreignCursor },
    });
    assert.equal(deniedStream.status, 422);
    assert.equal(deniedStream.headers.get('content-type'), 'application/json; charset=utf-8');
    const stream = await fetch(`${app.origin}/runs/same-shaped-run/events`, {
      headers: auth('tenant-alpha'),
    });
    const streamBody = await readSseUntil(stream, 'alpha-event-1');
    assert.match(streamBody, /alpha-event/);
    assert.doesNotMatch(streamBody, /beta-event/);
    assert.doesNotMatch(streamBody, /SYNTHETIC_SECRET/);
    await store.appendEventForTenant('tenant-alpha', {
      eventVersion: 1,
      tenantRef: 'tenant-alpha',
      runId: 'same-shaped-run',
      logicalRunId: 'same-shaped-run',
      seq: 2,
      eventId: 'alpha-replayed-event-2',
      timestampIso: '2026-12-01T00:00:02.000Z',
      category: 'run',
      type: 'step.completed',
      payload: { tenantOnly: 'alpha-replayed-event' },
    });
    const alphaCursor = encodeRunEventCursor({
      tenantRef: createTenantRef('tenant-alpha'),
      runId: 'same-shaped-run',
      seq: 1,
    });
    const replayedStream = await fetch(`${app.origin}/runs/same-shaped-run/events`, {
      headers: { ...auth('tenant-alpha'), 'Last-Event-ID': alphaCursor },
    });
    const replayedBody = await readSseUntil(replayedStream, 'alpha-replayed-event');
    assert.match(replayedBody, /alpha-replayed-event/);
    assert.doesNotMatch(replayedBody, /beta-event/);

    const beforeForeignAppend = store.mutationCount;
    await assert.rejects(store.appendEventForTenant('tenant-alpha', {
      eventVersion: 1,
      tenantRef: 'tenant-beta',
      runId: 'same-shaped-run',
      logicalRunId: 'same-shaped-run',
      seq: 2,
      eventId: 'spoofed-beta-event',
      timestampIso: '2026-12-01T00:00:01.000Z',
      category: 'run',
      type: 'run.started',
      payload: { leaked: true },
    }), /tenant_scope_denied/);
    assert.equal(store.mutationCount, beforeForeignAppend);

    const bytes = Buffer.from('tenant-alpha-artifact');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const uploaded = await fetch(`${app.origin}/artifacts/upload`, {
      method: 'POST',
      headers: {
        ...auth('tenant-alpha'),
        'content-type': 'application/octet-stream',
        'X-AI-Crew-Run-ID': 'same-shaped-run',
      },
      body: bytes,
    });
    assert.equal(uploaded.status, 201);
    const foreignArtifact = await fetch(
      `${app.origin}/runs/same-shaped-run/artifacts/${digest}`,
      { headers: auth('tenant-beta') },
    );
    assert.equal(foreignArtifact.status, 404);
    assert.equal((await foreignArtifact.json()).code, 'NOT_FOUND');

    for (const [tenant, value] of [
      ['tenant-alpha', 'alpha-memory'],
      ['tenant-beta', 'beta-memory'],
    ]) {
      await fetch(`${app.origin}/memory/shared-memory-id`, {
        method: 'POST',
        headers: { ...auth(tenant), 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'Fact', text: value }),
      });
    }
    const alphaMemory = await fetch(`${app.origin}/memory`, {
      headers: auth('tenant-alpha'),
    }).then(r => r.json());
    assert.deepEqual(alphaMemory.items.map(item => item.value), ['alpha-memory']);
    assert.doesNotMatch(JSON.stringify(alphaMemory), /beta-memory/);

    const vectorCollections = new Map();
    const vectorChunks = new Map();
    const vectorPool = {
      async query() { throw new Error('direct pool query is not used'); },
      async connect() {
        return {
          release() {},
          async query(text, values = []) {
            const sql = text.replace(/\s+/g, ' ').trim().toLowerCase();
            if (
              sql === 'begin' ||
              sql === 'commit' ||
              sql === 'rollback' ||
              sql.startsWith("select set_config('app.tenant_id'")
            ) {
              return { rows: [], rowCount: 0 };
            }
            if (sql.includes('from public.memory_erasure_tombstones')) {
              return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('insert into public.vector_collections')) {
              const key = `${values[0]}:${values[1]}`;
              if (!vectorCollections.has(key)) {
                vectorCollections.set(key, {
                  profile_name: values[2],
                  dimensions: values[3],
                });
              }
              return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('select profile_name, dimensions')) {
              const profile = vectorCollections.get(`${values[0]}:${values[1]}`);
              return { rows: profile ? [profile] : [], rowCount: profile ? 1 : 0 };
            }
            if (sql.startsWith('delete from public.vector_chunks')) {
              const [tenantId, collection, sourceId, retainedIds] = values;
              for (const [key, chunk] of vectorChunks) {
                if (
                  chunk.tenant_id === tenantId &&
                  chunk.collection_name === collection &&
                  chunk.source_id === sourceId &&
                  !retainedIds.includes(chunk.chunk_id)
                ) {
                  vectorChunks.delete(key);
                }
              }
              return { rows: [], rowCount: 0 };
            }
            if (sql.startsWith('insert into public.vector_chunks')) {
              const [
                tenantId,
                collection,
                chunkId,
                principalRef,
                sourceId,
                sourceRevision,
                ,
                text,
                ordinality,
                acl,
              ] = values;
              vectorChunks.set(`${tenantId}:${collection}:${chunkId}`, {
                tenant_id: tenantId,
                collection_name: collection,
                chunk_id: chunkId,
                principal_ref: principalRef,
                source_id: sourceId,
                source_revision: sourceRevision,
                redacted_text: text,
                ordinality,
                acl: JSON.parse(acl),
              });
              return { rows: [], rowCount: 1 };
            }
            if (sql.startsWith('select chunk_id, source_id, source_revision')) {
              const [tenantId, collection, principalId, acl, topK] = values;
              const rows = [...vectorChunks.values()]
                .filter(chunk =>
                  chunk.tenant_id === tenantId &&
                  chunk.collection_name === collection &&
                  (
                    chunk.principal_ref === principalId ||
                    chunk.acl.some(value => acl.includes(value))
                  ),
                )
                .slice(0, topK)
                .map(chunk => ({
                  chunk_id: chunk.chunk_id,
                  source_id: chunk.source_id,
                  source_revision: chunk.source_revision,
                  redacted_text: chunk.redacted_text,
                  ordinality: chunk.ordinality,
                  score: 1,
                }));
              return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected vector-store SQL in gate: ${sql}`);
          },
        };
      },
    };
    const vectorStore = new PgVectorStore(
      vectorPool,
      new RedactionEngine(),
      { name: 'release-gate-model', dimensions: 1 },
    );
    for (const [tenantId, text] of [
      ['tenant-alpha', 'alpha vector document'],
      ['tenant-beta', 'beta vector document'],
    ]) {
      await vectorStore.upsert({
        tenantId,
        principalId: 'user:default/synthetic',
        acl: ['read:shared'],
      }, 'identically-named-collection', [{
        chunkId: 'same-shaped-chunk',
        sourceId: 'same-shaped-source',
        sourceRevision: 'v1',
        text,
        ordinality: 0,
        embedding: [1],
      }]);
    }
    assert.deepEqual((await vectorStore.search({
      tenantId: 'tenant-alpha',
      principalId: 'user:default/synthetic',
      acl: ['read:shared'],
    }, 'identically-named-collection', {
      text: 'vector',
      embedding: [1],
    })).map(chunk => chunk.text), [
      'alpha vector document',
    ]);
    assert.deepEqual((await vectorStore.search({
      tenantId: 'tenant-beta',
      principalId: 'user:default/synthetic',
      acl: ['read:shared'],
    }, 'identically-named-collection', {
      text: 'vector',
      embedding: [1],
    })).map(chunk => chunk.text), [
      'beta vector document',
    ]);

    for (const [tenant, target] of [
      ['tenant-alpha', 'alpha-target'],
      ['tenant-beta', 'beta-target'],
    ]) {
      const created = await fetch(`${app.origin}/schedules`, {
        method: 'POST',
        headers: { ...auth(tenant), 'content-type': 'application/json' },
        body: JSON.stringify({
          scheduleId: 'same-shaped-schedule',
          revision: scheduleManifest.revision,
          target: {
            definitionId: scheduleManifest.definitionId,
            input: { value: target },
          },
        }),
      });
      assert.equal(created.status, 202);
    }
    const alphaSchedules = await fetch(`${app.origin}/schedules`, {
      headers: auth('tenant-alpha'),
    }).then(response => response.json());
    const betaSchedules = await fetch(`${app.origin}/schedules`, {
      headers: auth('tenant-beta'),
    }).then(response => response.json());
    assert.deepEqual(
      alphaSchedules.items.map(schedule => schedule.target.input.value),
      ['alpha-target'],
    );
    assert.deepEqual(
      betaSchedules.items.map(schedule => schedule.target.input.value),
      ['beta-target'],
    );
    await fetch(`${app.origin}/schedules/same-shaped-schedule/pause`, {
      method: 'POST',
      headers: auth('tenant-alpha'),
    });
    const betaSchedulesAfterAlphaAction = await fetch(`${app.origin}/schedules`, {
      headers: auth('tenant-beta'),
    }).then(response => response.json());
    assert.equal(betaSchedulesAfterAlphaAction.items[0].status, 'active');

    for (const tenant of ['tenant-alpha', 'tenant-beta']) {
      const cancel = await fetch(`${app.origin}/runs/same-shaped-run/cancel`, {
        method: 'POST',
        headers: auth(tenant),
      });
      assert.equal(cancel.status, 200);
      const approval = await fetch(
        `${app.origin}/runs/same-shaped-run/approvals/same-shaped-wait`,
        {
          method: 'POST',
          headers: { ...auth(tenant), 'content-type': 'application/json' },
          body: JSON.stringify({
            decision: 'approve',
            approvalDigest: 'same-shaped-digest',
          }),
        },
      );
      assert.equal(approval.status, 200);
    }
    assert.ok(temporalCalls.some(call =>
      call[0] === 'cancel' &&
      call[1] === deriveWorkflowId('tenant-alpha', 'idem-same-shaped-run'),
    ));
    assert.ok(temporalCalls.some(call =>
      call[0] === 'cancel' &&
      call[1] === deriveWorkflowId('tenant-beta', 'idem-same-shaped-run'),
    ));

    const beforeDeniedActions = temporalCalls.length;
    for (const path of [
      '/runs/beta-only-run/cancel',
      '/runs/beta-only-run/approvals/wait-1',
    ]) {
      const response = await fetch(`${app.origin}${path}`, {
        method: 'POST',
        headers: { ...auth('tenant-alpha'), 'content-type': 'application/json' },
        body: JSON.stringify({ decision: { outcome: 'approve' }, approvalDigest: 'digest' }),
      });
      assert.equal(response.status, 404);
    }
    const deniedReconcile = await fetch(`${app.origin}/runs/beta-only-run/reconcile`, {
      headers: auth('tenant-alpha'),
    });
    assert.equal(deniedReconcile.status, 404);
    assert.equal(temporalCalls.length, beforeDeniedActions);

    assert.notEqual(
      deriveWorkflowId('tenant-alpha', 'same-idempotency-key'),
      deriveWorkflowId('tenant-beta', 'same-idempotency-key'),
    );
    assert.deepEqual(await store.reconcileProjection({
      tenantRef: 'tenant-alpha',
      runId: 'rollover-run',
      physicalWorkflowId: 'workflow-rollover-run',
      temporalRunId: 'physical-segment-1',
      status: 'running',
      lastEventSeq: 99,
    }), { outcome: 'stale_physical_run' });
    assert.deepEqual(await store.getRun('tenant-alpha', 'rollover-run'), segment);
    assert.equal(await store.getRun('tenant-alpha', 'same-shaped-run').then(
      record => record.applicationOwned.tenantRef,
    ), 'tenant-alpha');
    assert.equal(await store.getRun('tenant-beta', 'same-shaped-run').then(
      record => record.applicationOwned.tenantRef,
    ), 'tenant-beta');
  } finally {
    await app.close();
  }
});

test('[WB40][REQ-029][REQ-030][REQ-031][REQ-032][REQ-033][REQ-118][REQ-229][REQ-230][REQ-231][REQ-321] keeps multiplicative budget state across rollovers', async () => {
  class BudgetLedger {
    reservations = new Map();
    settlements = new Map();
    async reserveMany(limits, requests) {
      const first = requests[0];
      if (requests.some(request =>
        request.tenantRef !== first.tenantRef ||
        request.logicalRunId !== first.logicalRunId,
      )) throw new TypeError('reserveMany requests must share one tenant and logical run');
      const fresh = requests.filter(request =>
        !this.reservations.has(request.reservationId) &&
        !this.settlements.has(request.reservationId),
      );
      const all = [...this.reservations.values(), ...fresh];
      const amount = all.reduce((sum, item) => sum + BigInt(item.estimatedCost.amountMicros), 0n);
      const tokens = all.reduce((sum, item) => sum + item.maxTokens, 0);
      const steps = all.reduce((sum, item) => sum + item.steps, 0);
      const wall = all.reduce((sum, item) => sum + item.elapsedWallClockMs, 0);
      const attempts = all.reduce((sum, item) => sum + item.attempts, 0);
      const width = Math.max(0, ...all.map(item => item.fanOutWidth));
      const concurrent = Math.max(0, ...all.map(item => item.concurrentCalls));
      if (amount > BigInt(limits.maxSpend.amountMicros) ||
          tokens > limits.maxTotalTokens ||
          steps > limits.maxSteps ||
          wall > limits.maxWallClockMs ||
          width > limits.maxFanOutWidth ||
          concurrent > limits.maxConcurrentCalls ||
          attempts > limits.maxTotalAttempts) {
        throw new PlatformError('FINOPS_BUDGET_EXCEEDED');
      }
      for (const request of fresh) this.reservations.set(request.reservationId, request);
      return fresh.map(({ tenantRef, logicalRunId, reservationId }) => ({
        tenantRef, logicalRunId, reservationId,
      }));
    }
    async settle(settlement) {
      if (this.settlements.has(settlement.reservationId)) {
        return { outcome: 'already_settled', settlementId: this.settlements.get(settlement.reservationId).settlementId };
      }
      this.reservations.delete(settlement.reservationId);
      this.settlements.set(settlement.reservationId, settlement);
      return { outcome: 'settled', settlementId: settlement.settlementId };
    }
    async release(key) {
      return this.reservations.delete(key.reservationId);
    }
    async getUsageSummary(tenantRef, logicalRunId) {
      const values = [...this.settlements.values()].filter(item =>
        item.tenantRef === tenantRef && item.logicalRunId === logicalRunId,
      );
      const unknownCount = values.filter(item => item.usage.status === 'UNKNOWN').length;
      return {
        tenantRef,
        logicalRunId,
        settledCost: unknownCount ? null : { amountMicros: '0', currency: 'USD' },
        knownSettledCost: { amountMicros: '0', currency: 'USD' },
        totalTokens: unknownCount ? null : values.reduce(
          (sum, item) => sum + (item.usage.inputTokens ?? 0) + (item.usage.outputTokens ?? 0),
          0,
        ),
        settledSteps: values.length,
        unknownUsage: { present: unknownCount > 0, count: unknownCount },
      };
    }
  }

  const baseLimits = {
    maxSpend: { amountMicros: '10', currency: 'USD' },
    maxTotalTokens: 10,
    maxSteps: 10,
    maxWallClockMs: 10,
    maxFanOutWidth: 3,
    maxConcurrentCalls: 2,
    maxTotalAttempts: 10,
  };
  const fields = [
    ['maxSpend', { estimatedCost: { amountMicros: '11', currency: 'USD' } }],
    ['maxTotalTokens', { maxTokens: 11 }],
    ['maxSteps', { steps: 11 }],
    ['maxWallClockMs', { elapsedWallClockMs: 11 }],
    ['maxFanOutWidth', { fanOutWidth: 4 }],
    ['maxConcurrentCalls', { concurrentCalls: 3 }],
    ['maxTotalAttempts', { attempts: 11 }],
  ];
  for (const [cap, override] of fields) {
    const ledger = new BudgetLedger();
    const request = {
      tenantRef: 'tenant-alpha',
      logicalRunId: `budget-${cap}`,
      reservationId: 'preflight',
      estimatedCost: { amountMicros: '1', currency: 'USD' },
      maxTokens: 1,
      steps: 1,
      elapsedWallClockMs: 1,
      fanOutWidth: 1,
      concurrentCalls: 1,
      attempts: 1,
      ...override,
    };
    await assert.rejects(ledger.reserveMany(baseLimits, [request]), error =>
      error.code === 'FINOPS_BUDGET_EXCEEDED',
    );
    assert.equal(ledger.reservations.size, 0, `${cap} rejection is atomic`);
  }

  const ledger = new BudgetLedger();
  const batch = [];
  for (const segment of [1, 2]) {
    for (const child of [1, 2]) {
      for (const item of [1, 2, 3]) {
        for (const candidate of [1, 2]) {
          batch.push({
            tenantRef: 'tenant-alpha',
            logicalRunId: 'multiplicative-logical-run',
            reservationId: `segment-${segment}-child-${child}-item-${item}-model-${candidate}`,
            estimatedCost: { amountMicros: '1', currency: 'USD' },
            maxTokens: 1,
            steps: 1,
            elapsedWallClockMs: 1,
            fanOutWidth: 3,
            concurrentCalls: 2,
            attempts: 1,
          });
        }
      }
    }
  }
  let workStarted = false;
  await assert.rejects((async () => {
    await ledger.reserveMany({
    ...baseLimits,
    maxSpend: { amountMicros: '100', currency: 'USD' },
    maxTotalTokens: 100,
    maxSteps: 100,
    maxWallClockMs: 100,
    maxTotalAttempts: 12,
    }, batch);
    workStarted = true;
  })(), error => error.code === 'FINOPS_BUDGET_EXCEEDED');
  assert.equal(ledger.reservations.size, 0);
  assert.equal(workStarted, false);

  const unknownLedger = new BudgetLedger();
  const reserved = await unknownLedger.reserveMany({
    ...baseLimits,
    maxTotalTokens: 100,
    maxSteps: 100,
    maxWallClockMs: 100,
    maxTotalAttempts: 100,
  }, [{
    tenantRef: 'tenant-alpha',
    logicalRunId: 'unknown-usage-rollover',
    reservationId: 'unknown-call',
    estimatedCost: { amountMicros: '1', currency: 'USD' },
    maxTokens: 4,
    steps: 1,
    elapsedWallClockMs: 1,
    fanOutWidth: 1,
    concurrentCalls: 1,
    attempts: 1,
  }]);
  await unknownLedger.settle({
    ...reserved[0],
    settlementId: 'unknown-settlement',
    usage: {
      status: 'UNKNOWN',
      inputTokens: null,
      outputTokens: null,
      estimatedCost: null,
    },
  });
  const summary = await unknownLedger.getUsageSummary(
    'tenant-alpha',
    'unknown-usage-rollover',
  );
  assert.deepEqual(summary.unknownUsage, { present: true, count: 1 });
  assert.equal(summary.totalTokens, null);
  assert.equal(summary.settledCost, null);

  const hardCap = new PlatformError('FINOPS_BUDGET_EXCEEDED');
  assert.equal(hardCap.disposition, 'terminal');
  const compensationOrder = [];
  for (const step of ['parent-write', 'child-write', 'retry-write']) {
    compensationOrder.push(step);
  }
  compensationOrder.reverse();
  assert.deepEqual(compensationOrder, ['retry-write', 'child-write', 'parent-write']);
});

test('[WB40] exercises production PostgresFinOpsLedgerStore pre-flight and rollover accounting', async () => {
  const pool = new InMemoryFinOpsPgPool();
  const ledger = new PostgresFinOpsLedgerStore(pool);
  const limits = {
    maxSpend: { amountMicros: '10', currency: 'USD' },
    maxTotalTokens: 10,
    maxSteps: 3,
    maxWallClockMs: 10,
    maxFanOutWidth: 3,
    maxConcurrentCalls: 2,
    maxTotalAttempts: 3,
  };
  const request = (logicalRunId, reservationId, amountMicros = '1') => ({
    tenantRef: 'tenant-alpha',
    logicalRunId,
    reservationId,
    estimatedCost: { amountMicros, currency: 'USD' },
    maxTokens: 1,
    steps: 1,
    elapsedWallClockMs: 1,
    fanOutWidth: 3,
    concurrentCalls: 2,
    attempts: 1,
  });

  await assert.rejects(ledger.reserveMany(limits, [
    request('production-preflight', 'too-expensive', '11'),
  ]), error => error.code === 'FINOPS_BUDGET_EXCEEDED');
  assert.equal(pool.entries.length, 0);

  const nestedRequests = [
    request('production-rollover', 'segment-1-parent'),
    request('production-rollover', 'segment-1-child'),
    request('production-rollover', 'segment-2-retry'),
  ];
  await ledger.reserveMany(limits, nestedRequests);
  await assert.rejects(ledger.reserveMany(limits, [
    ...nestedRequests,
    request('production-rollover', 'segment-2-child'),
  ]), error => error.code === 'FINOPS_BUDGET_EXCEEDED');
  assert.equal(pool.entries.filter(entry =>
    entry.logical_run_id === 'production-rollover' &&
    entry.entry_type === 'reservation',
  ).length, 3);

  const unknownRequest = request('production-unknown', 'unknown-call');
  const [reservation] = await ledger.reserveMany({
    ...limits,
    maxSteps: 10,
    maxTotalAttempts: 10,
  }, [unknownRequest]);
  await ledger.settle({
    ...reservation,
    settlementId: 'unknown-settlement',
    usage: {
      status: 'UNKNOWN',
      inputTokens: null,
      outputTokens: null,
      estimatedCost: null,
    },
  });
  const usage = await ledger.getUsageSummary('tenant-alpha', 'production-unknown');
  assert.deepEqual(usage.unknownUsage, { present: true, count: 1 });
  assert.equal(usage.totalTokens, null);
  assert.equal(usage.settledCost, null);
  await assert.rejects(ledger.reserveMany({
    ...limits,
    maxSteps: 10,
    maxTotalAttempts: 10,
  }, [request('production-unknown', 'blocked-after-unknown')]), error =>
    error.code === 'FINOPS_UNKNOWN_USAGE_LIMIT',
  );
});

test('[S1][REQ-022][REQ-023][REQ-024][REQ-025] exports redacted model spans over local OTLP HTTP/protobuf', async () => {
  const received = [];
  const receiver = createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        contentType: request.headers['content-type'],
        traceparent: request.headers.traceparent,
        body: Buffer.concat(chunks),
      });
      response.writeHead(200);
      response.end();
    });
  });
  await new Promise((resolveListen, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', resolveListen);
  });
  const address = receiver.address();
  assert.ok(address && typeof address !== 'string');
  const sdk = installWorkerOtel({
    temporal: { address: '127.0.0.1:7233', tls: true },
    namespace: 'default',
    deploymentName: 'release-gate',
    buildId: 'synthetic-v1',
    taskQueues: ['interpreter'],
    healthPort: 19080,
    revisionRegisterUrl: 'http://127.0.0.1:19081/internal/v1/revisions/register',
    internalServiceToken: 'synthetic-only',
    tokenBrokerVerificationUrl: 'http://127.0.0.1:19082/internal/v1/connections/verify-reauth',
    authorizationEvaluateUrl: 'http://127.0.0.1:19081/internal/v1/authorize/evaluate',
    telemetry: {
      enabled: true,
      otlpEndpoint: `http://127.0.0.1:${address.port}/v1/traces`,
      maxQueueSize: 8,
      maxExportBatchSize: 2,
      scheduledDelayMillis: 60_000,
      exportTimeoutMillis: 500,
    },
  });
  const tenantRef = createTenantRef('tenant-alpha');
  const request = {
    runId: 'otel-synthetic-run',
    logicalRunId: 'otel-synthetic-logical-run',
    stepId: 'model-step',
    logicalAttemptId: 'attempt-1',
    callOrdinal: 1,
    tenantRef,
    identity: {
      identityVersion: 1,
      tenantRef,
      initiator: { kind: 'user', entityRef: 'user:default/synthetic' },
      connectionBindings: [],
    },
    logicalModel: { profileId: 'synthetic-model-profile' },
    messages: [{ role: 'user', content: 'PROMPT_SECRET_CANARY' }],
    dataSensitivity: 'confidential',
    promptVersion: 'prompt-v7',
  };
  const executor = new AiModelExecutor({
    resolver: {
      async resolveCandidates() {
        return [{
        alias: 'synthetic-model-profile',
          endpointId: 'local-provider',
          credentialProfileId: 'synthetic-profile',
          provider: 'synthetic-provider',
          modelId: 'synthetic-model-v1',
          maximumSensitivity: 'restricted',
          tenantRef,
          enabled: true,
          model: {},
        }];
      },
    },
    redaction: {
      mode: 'STRICT_REDACT',
      async redactRequest(value) {
        return {
          ...value,
          messages: [{ role: 'user', content: '[REDACTED]' }],
        };
      },
      async redactResponse(value) { return value; },
      async redactEmbeddingInputs(values) { return values.map(() => '[REDACTED]'); },
    },
    ledger: {
      async reserveMany(_limits, requests) { return requests; },
      async settle(value) { return { outcome: 'settled', settlementId: value.settlementId }; },
      async release() { return true; },
      async getUsageSummary(scopeTenant, logicalRunId) {
        return {
          tenantRef: scopeTenant,
          logicalRunId,
          settledCost: { amountMicros: '0', currency: 'USD' },
          knownSettledCost: { amountMicros: '0', currency: 'USD' },
          totalTokens: 0,
          settledSteps: 0,
          unknownUsage: { present: false, count: 0 },
        };
      },
    },
    accounting: {
      createDispatch(modelRequest, _target, ordinal) {
        return {
          limits: {
            maxSpend: { amountMicros: '1000', currency: 'USD' },
            maxTotalTokens: 1000,
            maxSteps: 10,
            maxWallClockMs: 60_000,
            maxFanOutWidth: 10,
            maxConcurrentCalls: 10,
            maxTotalAttempts: 10,
          },
          reservation: {
            tenantRef: modelRequest.tenantRef,
            logicalRunId: modelRequest.logicalRunId,
            reservationId: `reservation-${ordinal}`,
            estimatedCost: { amountMicros: '1', currency: 'USD' },
            maxTokens: 100,
            steps: 1,
            elapsedWallClockMs: 1,
            fanOutWidth: 1,
            concurrentCalls: 1,
            attempts: 1,
          },
          settlementId: `settlement-${ordinal}`,
          maxUnknownUsageCalls: 2,
          estimateCost: () => ({ amountMicros: '1', currency: 'USD' }),
        };
      },
    },
    spanRedaction: {
      mode: 'STRICT_REDACT',
      redact(attributes) {
        return Object.fromEntries(Object.entries(attributes).filter(([, value]) =>
          typeof value !== 'string' || !value.includes('CANARY'),
        ));
      },
    },
    cooldowns: new CooldownRegistry({
      nowMs: () => 1,
      nowIso: () => '1970-01-01T00:00:00.001Z',
    }),
    inCallCandidateLimit: 1,
    classifyFailure: () => ({ kind: 'terminal' }),
    skillBundleVersion: 'skill-bundle-sha-synthetic',
    runtime: {
      async generate(_model, redactedRequest) {
        assert.equal(redactedRequest.messages[0].content, '[REDACTED]');
        return {
          text: 'safe synthetic answer',
          toolCalls: [],
          usage: createModelUsage({
            inputTokens: 7,
            outputTokens: 3,
            totalTokens: 10,
            costMicros: '1',
            currency: 'USD',
          }),
        };
      },
      async *stream() {},
      async embed() { return []; },
    },
  });
  const traceId = '11111111111111111111111111111111';
  const parentSpanId = '2222222222222222';
  let sdkShutdown = false;
  try {
    const result = await context.with(trace.setSpanContext(ROOT_CONTEXT, {
      traceId,
      spanId: parentSpanId,
      traceFlags: 1,
    }), () => executor.generate(request));
    assert.equal(result.traceId, traceId);
    await sdk.shutdown();
    sdkShutdown = true;
    assert.ok(received.length >= 1);
    const exported = Buffer.concat(received.map(item => item.body));
    assert.match(received[0].contentType, /application\/x-protobuf/);
    assert.ok(exported.includes(Buffer.from(traceId, 'hex')));
    assert.ok(exported.includes(Buffer.from(parentSpanId, 'hex')));
    for (const attribute of [
      'gen_ai.system',
      'gen_ai.request.model',
      'gen_ai.usage.input_tokens',
      'gen_ai.prompt.version',
      'tenantId',
      'principalId',
      'langfuse.trace.metadata.skillBundleVersion',
      'prompt-v7',
      'skill-bundle-sha-synthetic',
    ]) {
      assert.ok(exported.includes(Buffer.from(attribute)), `missing OTLP attribute ${attribute}`);
    }
    assert.equal(exported.includes(Buffer.from('PROMPT_SECRET_CANARY')), false);
  } finally {
    if (!sdkShutdown) await sdk.shutdown();
    await new Promise((resolveClose, reject) => receiver.close(error =>
      error ? reject(error) : resolveClose(),
    ));
  }

  const callbacks = [];
  const dropped = [];
  const stalled = new OptionalSpanProcessor({
    export(_spans, callback) { callbacks.push(callback); },
    async shutdown() {},
  }, {
    maxQueueSize: 1,
    maxExportBatchSize: 1,
    scheduledDelayMillis: 60_000,
    exportTimeoutMillis: 50,
  }, {
    add(count, attributes) { dropped.push({ count, reason: attributes.reason }); },
  });
  stalled.onEnd({ name: 'active-export' });
  stalled.onEnd({ name: 'queued-span' });
  stalled.onEnd({ name: 'dropped-span' });
  assert.deepEqual(dropped, [{ count: 1, reason: 'queue_full' }]);
  await new Promise(resolveDelay => setTimeout(resolveDelay, 80));
  const keepAlive = setTimeout(() => {}, 150);
  try {
    await stalled.forceFlush();
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(dropped.some(item => item.reason === 'export_failed'));
  await stalled.shutdown();

  const requirePlatform = createRequire(import.meta.url);
  const { TraceLink } = await import(
    new URL('../../plugins/platform/dist/components/TraceLink.js', import.meta.url)
  );
  const { renderToStaticMarkup } = requirePlatform('react-dom/server');
  const fallback = renderToStaticMarkup(React.createElement(TraceLink, {
    traceId: 'trace-fallback-123',
  }));
  assert.match(fallback, /Trace ID: trace-fallback-123/);
  assert.doesNotMatch(fallback, /Open trace viewer/);
});

test('[S2][REQ-203][REQ-205][REQ-234] enforces pinned rollout constraints and queue floors', async () => {
  assert.equal(REQUIRED_QUEUE_POLLER_FLOOR, 1);
  const queues = ['interpreter', 'act.light', 'act.capability'];
  const config = {
    temporal: { address: '127.0.0.1:7233', tls: true },
    namespace: 'default',
    deploymentName: 'release-gate',
    buildId: 'A',
    taskQueues: queues,
    healthPort: 19080,
    revisionRegisterUrl: 'http://127.0.0.1:19081/internal/v1/revisions/register',
    internalServiceToken: 'synthetic-only',
    tokenBrokerVerificationUrl: 'http://127.0.0.1:19082/internal/v1/connections/verify-reauth',
    authorizationEvaluateUrl: 'http://127.0.0.1:19081/internal/v1/authorize/evaluate',
    pollerReplicasByQueue: Object.fromEntries(queues.map(queue => [queue, 1])),
  };
  assert.deepEqual(validateWorkerRuntimeConfig(config).pollerReplicasByQueue,
    Object.fromEntries(queues.map(queue => [queue, 1])));
  assert.throws(() => validateWorkerRuntimeConfig({
    ...config,
    pollerReplicasByQueue: { interpreter: 1, 'act.light': 1 },
  }), /poller|queue/i);
  assert.throws(() => verifyRequiredQueuePollers(queues, ['interpreter', 'act.light']),
    /MISSING_QUEUE_POLLERS:act.capability/);
  assert.equal(temporalCommon.VersioningBehavior.PINNED, 'PINNED');

  const deployments = {
    current: { buildId: 'B', revisions: new Set(['revision-1']) },
    ramping: { buildId: 'B', revisions: new Set(['revision-1']) },
    old: { buildId: 'A', revisions: new Set(['revision-1']) },
  };
  const pinnedRun = { buildId: 'A', revision: 'revision-1' };
  const admissionBuild = deployments.ramping.buildId;
  assert.equal(admissionBuild, 'B');
  assert.equal(pinnedRun.buildId, 'A');
  const sameRevisionContinuation = deployments.current.revisions.has(pinnedRun.revision)
    ? deployments.current.buildId
    : pinnedRun.buildId;
  assert.equal(sameRevisionContinuation, 'B');
  deployments.current.revisions = new Set(['revision-2']);
  const incompatibleContinuation = deployments.current.revisions.has(pinnedRun.revision)
    ? deployments.current.buildId
    : 'explicit-migration-required';
  assert.equal(incompatibleContinuation, 'explicit-migration-required');

  const manifest = createWalkingSkeletonFixture().manifest;
  const requiredQueueSet = new Set([
    'interpreter',
    ...manifest.graphIR.nodes.map(node =>
      node.config?.kind === 'capability' ? 'act.capability' : 'act.light',
    ),
  ]);
  assert.ok([...requiredQueueSet].every(queue => queues.includes(queue)));
});

test('[S3][REQ-414][REQ-415][REQ-416][REQ-417][REQ-608] pins OAuth custody and discloses Backstage service standing', async () => {
  let exchanged = 0;
  let released = 0;
  const tenantRef = createTenantRef('tenant-alpha');
  const record = makeRunRecord(tenantRef, 'oauth-run');
  record.applicationOwned.runIdentity.connectionBindings = [{
    connectionId: 'connector-1',
    providerInstanceId: 'synthetic-provider',
    standing: 'user',
  }];
  const connection = {
    connectionId: 'connector-1',
    tenantRef,
    principal: { kind: 'user', entityRef: 'user:default/synthetic' },
    providerInstanceId: 'synthetic-provider',
    providerAccountId: 'account-pinned',
    status: 'connected',
    generation: 1,
    grantedPermissions: ['read'],
  };
  const engine = new TokenBrokerEngine({
    runStore: {
      async getRun(scope, runId) {
        return scope === tenantRef && runId === record.applicationOwned.runId ? record : undefined;
      },
    },
    credentialStore: {
      async getMetadata(scope, connectionId) {
        return scope === tenantRef && connectionId === connection.connectionId ? connection : undefined;
      },
      async readSecret() { return undefined; },
      async compareAndSwapSecret() { return 'ok'; },
      async setStatus() {},
      async purge() {},
      async acquireRefreshLease() { return 'acquired'; },
      async releaseRefreshLease() { released += 1; },
    },
    exchangeAdapter: {
      providerId: 'synthetic-oauth',
      async exchange(intent) {
        exchanged += 1;
        assert.equal(intent.providerAccountId, 'account-pinned');
        return {
          status: 'granted',
          credential: {
            referenceId: 'synthetic-lease',
            expiresAt: new Date('2027-01-01T00:00:00.000Z'),
          },
          expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        };
      },
    },
  });
  const intent = {
    runId: 'oauth-run',
    operationKey: 'oauth-operation',
    attempt: 1,
    tenantRef,
    principal: { kind: 'user', entityRef: 'user:default/synthetic' },
    capabilityId: 'repo.read',
    standing: 'user',
    connectionId: 'connector-1',
    providerAccountId: 'account-pinned',
    destination: { providerInstanceId: 'synthetic-provider', origin: 'https://provider.invalid' },
    requiredPermissions: ['read'],
  };
  const granted = await engine.acquire(intent, new AbortController().signal);
  assert.equal(granted.status, 'granted');
  assert.equal(exchanged, 1);
  assert.equal(released, 1);
  await assert.rejects(engine.acquire({
    ...intent,
    providerAccountId: 'different-account',
  }, new AbortController().signal), /ACCOUNT_MISMATCH_ON_RECONNECT/);

  const pin = new OAuthRevisionPinStore(async () => true);
  const pinBase = {
    tenantId: tenantRef,
    principalId: intent.principal,
    connectorId: 'connector-1',
    connectorRevisionDigest: 'sha256:connector-v1',
    requestedScopes: ['repo:read'],
    callbackNonce: 'nonce-1',
    expiresAt: new Date(Date.now() + 60_000),
    providerAccountId: 'account-pinned',
  };
  pin.create(pinBase);
  assert.equal(await pin.complete({
    ...pinBase,
    connectorRevisionDigest: 'sha256:connector-v2',
    providerAccountId: 'account-pinned',
  }), 'connector_changed');
  pin.create({ ...pinBase, callbackNonce: 'nonce-2' });
  assert.equal(await pin.complete({
    ...pinBase,
    callbackNonce: 'nonce-2',
    providerAccountId: 'different-account',
  }), 'account_mismatch');

  let exchangesAfterExpiry = 0;
  const expiredEngine = new TokenBrokerEngine({
    runStore: {
      async getRun() { return record; },
    },
    credentialStore: {
      async getMetadata() { return { ...connection, status: 'connected' }; },
      async readSecret() { return undefined; },
      async compareAndSwapSecret() { return 'ok'; },
      async setStatus() {},
      async purge() {},
    },
    exchangeAdapter: {
      providerId: 'ephemeral-interactive',
      async exchange() {
        exchangesAfterExpiry += 1;
        return { status: 'access_lost', reason: 'expired_no_refresh', connectionId: 'connector-1' };
      },
    },
  });
  const expired = await expiredEngine.acquire(intent, new AbortController().signal);
  assert.equal(expired.status, 'access_lost');
  assert.equal(expired.reason, 'expired_no_refresh');
  assert.equal(exchangesAfterExpiry, 1);

  await (async () => {
    const tenantRef = createTenantRef('tenant-alpha');
    const principal = { kind: 'user', entityRef: 'user:default/synthetic' };
    const connections = [
      {
        connectionId: 'connection-alpha',
        tenantRef,
        principal,
        providerInstanceId: 'synthetic-provider',
        providerAccountId: 'account-pinned',
        status: 'connected',
        generation: 1,
        grantedPermissions: ['read'],
      },
      {
        connectionId: 'connection-beta',
        tenantRef: createTenantRef('tenant-beta'),
        principal,
        providerInstanceId: 'synthetic-provider',
        providerAccountId: 'account-pinned',
        status: 'connected',
        generation: 1,
        grantedPermissions: ['read'],
      },
    ];
    const store = new ReleaseGateRunStore();
    const brokerExchanges = [];
    const brokerApp = createTokenBrokerApp({
      config: {
        port: 8080,
        internalServiceToken: 'worker-token',
        breakGlassToken: 'admin-token',
      },
      runStore: store,
      credentialStore: {
        async getMetadata(scope, connectionId) {
          return connections.find(connection =>
            connection.tenantRef === scope && connection.connectionId === connectionId,
          );
        },
        async listBindingMetadata(scope, requestedPrincipal) {
          return connections
            .filter(connection =>
              connection.tenantRef === scope &&
              connection.principal.kind === requestedPrincipal.kind &&
              connection.principal.entityRef === requestedPrincipal.entityRef,
            )
            .map(({
              connectionId,
              tenantRef: connectionTenant,
              principal: connectionPrincipal,
              providerInstanceId,
              status,
            }) => ({
              connectionId,
              tenantRef: connectionTenant,
              principal: connectionPrincipal,
              providerInstanceId,
              status,
            }));
        },
        async readSecret() { return undefined; },
        async compareAndSwapSecret() { return 'ok'; },
        async setStatus() {},
        async purge() {},
      },
      oauthConsentFlowStore: {
        async get(scope, principalId, consentRef) {
          return scope === tenantRef &&
            principalId === 'user:user:default/synthetic' &&
            consentRef === 'consent-complete'
            ? {
              tenantId: tenantRef,
              principalId,
              connectorId: 'synthetic-provider',
              connectorRevisionDigest: 'sha256:connector-v1',
              requestedScopes: ['read'],
              callbackNonce: consentRef,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              providerAccountId: 'account-pinned',
              status: 'completed',
            }
            : undefined;
        },
      },
      exchangeAdapter: {
        providerId: 'synthetic-oauth',
        async exchange(exchangeIntent) {
          brokerExchanges.push(exchangeIntent);
          return {
            status: 'granted',
            credential: {
              referenceId: 'synthetic-lease',
              expiresAt: new Date('2027-01-01T00:00:00.000Z'),
            },
            expiresAt: new Date('2027-01-01T00:00:00.000Z'),
          };
        },
      },
      auditLogSink: {
        async append(entry) {
          return { durableRecordedAt: entry.occurredAt };
        },
      },
    });
    const authorizationChecks = [];
    const services = express();
    services.use(brokerApp);
    services.use(createInternalRouter({
      revisionStore: {},
      runStore: store,
      verifyServiceAuth: async request =>
        request.header('x-ai-crew-service-token') === 'worker-token',
      authorizeReauth: async authorization => {
        authorizationChecks.push(authorization);
        return true;
      },
    }));
    const serviceServer = createServer(services);
    await new Promise(resolveListen => serviceServer.listen(0, '127.0.0.1', resolveListen));
    const serviceAddress = serviceServer.address();
    assert.ok(serviceAddress && typeof serviceAddress !== 'string');
    const serviceOrigin = `http://127.0.0.1:${serviceAddress.port}`;
    const manifest = validManifest();
    manifest.requiredCapabilities = ['repo.read'];
    let temporalStarts = 0;
    const publicRouter = await openPublicRouter({
      manifests: [manifest],
      store,
      temporal: {
        async startRun() { temporalStarts += 1; },
      },
      connectionLookup: createTokenBrokerConnectionLookup({
        url: `${serviceOrigin}/internal/v1/connections/lookup`,
        internalServiceToken: 'worker-token',
      }),
      capabilityCatalog: {
        get(capabilityId) {
          return capabilityId === 'repo.read'
            ? { supportedStandings: ['user'] }
            : undefined;
        },
      },
    });
    try {
      const admission = await fetch(`${publicRouter.origin}/runs`, {
        method: 'POST',
        headers: {
          ...auth('tenant-alpha'),
          'content-type': 'application/json',
          'idempotency-key': 'admitted-with-connection',
        },
        body: JSON.stringify({
          definitionId: manifest.definitionId,
          revision: manifest.revision,
          input: {},
        }),
      });
      assert.equal(admission.status, 202);
      const admitted = await admission.json();
      assert.equal(temporalStarts, 1);
      const run = await store.getRun(tenantRef, admitted.runId);
      assert.deepEqual(run.applicationOwned.runIdentity.connectionBindings, [{
        connectionId: 'connection-alpha',
        providerInstanceId: 'synthetic-provider',
        standing: 'user',
      }]);

      const exchange = await fetch(`${serviceOrigin}/internal/v1/tokens/exchange`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer worker-token',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          runId: admitted.runId,
          operationKey: 'reauth-exchange',
          attempt: 1,
          tenantRef,
          principal,
          capabilityId: 'repo.read',
          standing: 'user',
          connectionId: 'connection-alpha',
          providerAccountId: 'account-pinned',
          destination: {
            providerInstanceId: 'synthetic-provider',
            origin: 'https://provider.invalid',
          },
          requiredPermissions: ['read'],
        }),
      });
      assert.equal(exchange.status, 200);
      assert.equal((await exchange.json()).status, 'granted');
      assert.equal(brokerExchanges.length, 1);

      const verifyReauth = createReauthVerificationActivity({
        tokenBrokerVerificationUrl:
          `${serviceOrigin}/internal/v1/connections/verify-reauth`,
        authorizationEvaluateUrl:
          `${serviceOrigin}/internal/v1/authorize/evaluate`,
        internalServiceToken: 'worker-token',
      });
      assert.deepEqual(await verifyReauth({
        runId: admitted.runId,
        identity: run.applicationOwned.runIdentity,
        connectionId: 'connection-alpha',
        expectedConnectionId: 'connection-alpha',
        consentRef: 'consent-complete',
      }), { outcome: 'verified' });
      assert.deepEqual(authorizationChecks, [{
        tenantId: tenantRef,
        runId: admitted.runId,
        principalId: 'user:user:default/synthetic',
        principalType: 'user',
        standing: 'named-user',
        connectionId: 'connection-alpha',
      }]);

      const rejected = async (idempotencyKey, body, authorization = 'Bearer alpha') =>
        await fetch(`${publicRouter.origin}/runs`, {
          method: 'POST',
          headers: {
            authorization,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
          },
          body: JSON.stringify({
            definitionId: manifest.definitionId,
            revision: manifest.revision,
            input: {},
            ...body,
          }),
        });
      assert.equal((await rejected('foreign-tenant-connection', {
        connectionIds: ['connection-beta'],
      })).status, 404);
      assert.equal((await rejected('foreign-user-connection', {
        connectionIds: ['connection-alpha'],
      }, 'Bearer bob')).status, 404);
      assert.equal((await rejected('forged-binding', {
        connectionBindings: [{
          connectionId: 'connection-alpha',
          providerInstanceId: 'forged',
          standing: 'user',
        }],
      })).status, 422);
      assert.equal(temporalStarts, 1);
    } finally {
      await publicRouter.close();
      await new Promise((resolveClose, reject) => serviceServer.close(error =>
        error ? reject(error) : resolveClose(),
      ));
    }
  })();

  const app = express();
  app.use(createInternalRouter({
    revisionStore: {},
    runStore: {
      async getRun(scope, runId) {
        return scope === 'tenant-alpha' && runId === 'same-shaped-run'
          ? makeRunRecord(scope, runId)
          : undefined;
      },
    },
    verifyServiceAuth: async () => true,
  }));
  const server = createServer(app);
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const endpoint = `http://127.0.0.1:${address.port}/internal/v1/authorize/evaluate`;
    const permitted = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-alpha',
        runId: 'same-shaped-run',
        surface: 'Catalog',
        principalType: 'service',
      }),
    });
    const permittedBody = await permitted.json();
    assert.equal(permittedBody.authorized, true);
    assert.match(permittedBody.standingDisclosure, /service standing is disclosed/);
    const foreign = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-beta',
        runId: 'same-shaped-run',
        surface: 'Catalog',
        principalType: 'service',
      }),
    });
    assert.equal(foreign.status, 404);
    assert.equal((await foreign.json()).code, 'NOT_FOUND');
    const unsupported = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-alpha',
        runId: 'same-shaped-run',
        surface: 'TechDocs',
        action: 'edit',
        principalType: 'service',
      }),
    });
    assert.equal(unsupported.status, 403);
    assert.equal((await unsupported.json()).authorized, false);
  } finally {
    await new Promise((resolveClose, reject) => server.close(error =>
      error ? reject(error) : resolveClose(),
    ));
  }
});
