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
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addMoney,
  checkInlinePayloadSize,
  compareMoney,
  createAuditLogEntry,
  createRunEventId,
  createTenantRef,
  decodeRunEventCursor,
  encodeRunEventCursor,
  encodeSessionKey,
  PlatformError,
  parseDecimalAmount,
} from '../index.js';
import type {
  AgentStreamPart,
  ApplicationOwnedRunFields,
  BudgetLimits,
  FinOpsLedgerStore,
  FinOpsSettlement,
  Money,
  ReservationKey,
  ReservationRequest,
  RunAdmission,
  RunAdmissionKey,
  RunEventCursor,
  RunProjectionUpdate,
  RunProjectionUpdateResult,
  RunRecord,
  RunStore,
  SessionKey,
  UsageSummary,
} from '../index.js';

const tenantRef = createTenantRef('tenant-a');
const identity: RunAdmission['runIdentity'] = {
  identityVersion: 1,
  tenantRef,
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};

function admission(overrides: Partial<RunAdmission> = {}): RunAdmission {
  return {
    tenantRef,
    principalRef: 'user:default/alice',
    idempotencyKey: 'admission-1',
    runId: 'run-1',
    requestPayloadDigest: 'sha256:request-a',
    runIdentity: identity,
    approvalState: {},
    policySnapshot: { policyRevision: 'policy-1' },
    pinnedManifestRef: 'definition:revision-1',
    ...overrides,
  };
}

function admissionKey(value: RunAdmission): RunAdmissionKey {
  return {
    tenantRef: value.tenantRef,
    principalRef: value.principalRef,
    idempotencyKey: value.idempotencyKey,
  };
}

function idempotencyTuple(key: RunAdmissionKey): string {
  return [key.tenantRef, key.principalRef, key.idempotencyKey]
    .map(encodeURIComponent)
    .join('/');
}

function isTerminal(status: RunRecord['temporalProjection']['status']): boolean {
  return ['completed', 'failed', 'cancelled', 'timed_out'].includes(status);
}

class FakeRunStore implements RunStore {
  private readonly records = new Map<string, RunRecord>();
  private readonly milestones = new Map<string, number>();

  async findAdmission(key: RunAdmissionKey): Promise<RunRecord | undefined> {
    return this.records.get(idempotencyTuple(key));
  }

  async insertAdmission(value: RunAdmission): Promise<{ outcome: 'created' | 'replayed'; runId: string }> {
    const key = admissionKey(value);
    const tuple = idempotencyTuple(key);
    const existing = this.records.get(tuple);
    if (existing) {
      if (
        existing.applicationOwned.requestPayloadDigest !==
        value.requestPayloadDigest
      ) {
        throw new PlatformError('IDEMPOTENCY_CONFLICT');
      }
      return { outcome: 'replayed', runId: existing.applicationOwned.runId };
    }

    const applicationOwned: ApplicationOwnedRunFields = {
      tenantRef: value.tenantRef,
      runId: value.runId,
      principalRef: value.principalRef,
      admissionIdempotencyKey: value.idempotencyKey,
      requestPayloadDigest: value.requestPayloadDigest,
      runIdentity: value.runIdentity,
      approvalState: value.approvalState,
      policySnapshot: value.policySnapshot,
      pinnedManifestRef: value.pinnedManifestRef,
      ...(value.sessionKey === undefined ? {} : { sessionKey: value.sessionKey }),
    };
    this.records.set(tuple, {
      applicationOwned,
      temporalProjection: { status: 'accepted_locally', lastEventSeq: 0 },
    });
    return { outcome: 'created', runId: value.runId };
  }

  async transitionDispatch(
    tenant: string,
    runId: string,
    transition: { from: RunRecord['temporalProjection']['status']; to: RunRecord['temporalProjection']['status'] },
  ): Promise<boolean> {
    const record = [...this.records.entries()].find(([, candidate]) =>
      candidate.applicationOwned.tenantRef === tenant &&
      candidate.applicationOwned.runId === runId
    );
    if (!record || record[1].temporalProjection.status !== transition.from) {
      return false;
    }
    this.records.set(record[0], {
      ...record[1],
      temporalProjection: {
        ...record[1].temporalProjection,
        status: transition.to,
      },
    });
    return true;
  }

  async reconcileProjection(
    update: RunProjectionUpdate,
  ): Promise<RunProjectionUpdateResult> {
    const record = [...this.records.entries()].find(([, candidate]) =>
      candidate.applicationOwned.tenantRef === update.tenantRef &&
      candidate.applicationOwned.runId === update.runId
    );
    if (!record) {
      return { outcome: 'late_unreconciled_fact' };
    }
    const current = record[1];
    if (isTerminal(current.temporalProjection.status)) {
      return { outcome: 'already_terminal' };
    }
    if (
      current.temporalProjection.temporalRunId !== undefined &&
      current.temporalProjection.temporalRunId !== update.temporalRunId
    ) {
      return { outcome: 'stale_physical_run' };
    }
    if (update.lastEventSeq < current.temporalProjection.lastEventSeq) {
      return { outcome: 'late_unreconciled_fact' };
    }
    this.records.set(record[0], {
      applicationOwned: current.applicationOwned,
      temporalProjection: {
        status: update.status,
        physicalWorkflowId: update.physicalWorkflowId,
        temporalRunId: update.temporalRunId,
        ...(update.currentStepId === undefined
          ? {}
          : { currentStepId: update.currentStepId }),
        lastEventSeq: update.lastEventSeq,
        ...(update.terminalOutcome === undefined
          ? {}
          : { terminalOutcome: update.terminalOutcome }),
      },
    });
    return { outcome: 'updated' };
  }

  async checkpoint(
    tenant: string,
    runId: string,
    name: string,
    data?: unknown,
  ) {
    const key = `${tenant}/${runId}`;
    const seq = (this.milestones.get(key) ?? 0) + 1;
    this.milestones.set(key, seq);
    return {
      tenantRef: tenant,
      runId,
      seq,
      name,
      recordedAt: '2026-12-08T12:00:00.000Z',
      schemaVersion: 1,
      ...(data === undefined ? {} : { data }),
    };
  }
}

const usd = (amountMicros: bigint | string): Money => ({
  amountMicros,
  currency: 'USD',
});

const defaultLimits: BudgetLimits = {
  maxSpend: usd('1000000'),
  maxTotalTokens: 1000,
  maxSteps: 10,
  maxWallClockMs: 60_000,
  maxFanOutWidth: 10,
  maxConcurrentCalls: 10,
  maxTotalAttempts: 20,
};

function reservation(
  reservationId: string,
  estimatedMicros: string,
): ReservationRequest {
  return {
    tenantRef,
    logicalRunId: 'logical-run-1',
    reservationId,
    estimatedCost: usd(estimatedMicros),
    maxTokens: 100,
    steps: 1,
    elapsedWallClockMs: 1_000,
    fanOutWidth: 1,
    concurrentCalls: 1,
    attempts: 1,
  };
}

function reservationTuple(key: ReservationKey): string {
  return [key.tenantRef, key.logicalRunId, key.reservationId]
    .map(encodeURIComponent)
    .join('/');
}

class FakeFinOpsLedger implements FinOpsLedgerStore {
  private readonly reservations = new Map<string, ReservationRequest>();
  private readonly settlements = new Map<string, FinOpsSettlement>();
  private readonly settlementIds = new Set<string>();

  async reserveMany(
    limits: BudgetLimits,
    requests: readonly ReservationRequest[],
  ): Promise<readonly ReservationKey[]> {
    const ordered = [...requests].sort((left, right) =>
      left.reservationId.localeCompare(right.reservationId)
    );
    const unique = ordered.filter(
      (request, index) =>
        index === 0 ||
        reservationTuple(request) !== reservationTuple(ordered[index - 1]!),
    );
    for (const request of unique) {
      const existing = this.reservations.get(reservationTuple(request));
      if (
        existing &&
        (existing.estimatedCost.currency !== request.estimatedCost.currency ||
          parseDecimalAmount(existing.estimatedCost.amountMicros) !==
            parseDecimalAmount(request.estimatedCost.amountMicros) ||
          existing.maxTokens !== request.maxTokens)
      ) {
        throw new PlatformError('IDEMPOTENCY_CONFLICT');
      }
    }
    const existingSpend = [...this.reservations.values()]
      .filter(request =>
        request.tenantRef === unique[0]?.tenantRef &&
        request.logicalRunId === unique[0]?.logicalRunId &&
        !unique.some(candidate => reservationTuple(candidate) === reservationTuple(request))
      )
      .reduce(
        (total, request) => addMoney(total, request.estimatedCost),
        usd('0'),
      );
    const requestedSpend = unique.reduce(
      (total, request) =>
        this.reservations.has(reservationTuple(request))
          ? total
          : addMoney(total, request.estimatedCost),
      usd('0'),
    );
    const newRequests = unique.filter(
      request => !this.reservations.has(reservationTuple(request)),
    );
    const requestedTokens = newRequests.reduce((sum, request) => sum + request.maxTokens, 0);
    const requestedSteps = newRequests.reduce((sum, request) => sum + request.steps, 0);
    const requestedWallClock = newRequests.reduce(
      (max, request) => Math.max(max, request.elapsedWallClockMs),
      0,
    );
    const requestedFanOut = newRequests.reduce((sum, request) => sum + request.fanOutWidth, 0);
    const requestedConcurrent = newRequests.reduce((sum, request) => sum + request.concurrentCalls, 0);
    const requestedAttempts = newRequests.reduce((sum, request) => sum + request.attempts, 0);
    const exceeds =
      compareMoney(addMoney(existingSpend, requestedSpend), limits.maxSpend) > 0 ||
      requestedTokens > limits.maxTotalTokens ||
      requestedSteps > limits.maxSteps ||
      requestedWallClock > limits.maxWallClockMs ||
      requestedFanOut > limits.maxFanOutWidth ||
      requestedConcurrent > limits.maxConcurrentCalls ||
      requestedAttempts > limits.maxTotalAttempts;
    if (exceeds) {
      throw new PlatformError('FINOPS_BUDGET_EXCEEDED');
    }
    for (const request of unique) {
      this.reservations.set(reservationTuple(request), request);
    }
    return unique.map(({ tenantRef: tenant, logicalRunId, reservationId }) => ({
      tenantRef: tenant,
      logicalRunId,
      reservationId,
    }));
  }

  async settle(value: FinOpsSettlement) {
    const key = reservationTuple(value);
    if (this.settlementIds.has(value.settlementId)) {
      return {
        outcome: 'already_settled' as const,
        settlementId: value.settlementId,
      };
    }
    const existing = this.settlements.get(key);
    if (existing) {
      return {
        outcome: 'already_settled' as const,
        settlementId: existing.settlementId,
      };
    }
    this.settlements.set(key, value);
    this.settlementIds.add(value.settlementId);
    this.reservations.delete(key);
    return { outcome: 'settled' as const, settlementId: value.settlementId };
  }

  async release(key: ReservationKey): Promise<boolean> {
    return this.reservations.delete(reservationTuple(key));
  }

  async getUsageSummary(tenant: string, logicalRunId: string): Promise<UsageSummary> {
    const settlements = [...this.settlements.values()].filter(
      item => item.tenantRef === tenant && item.logicalRunId === logicalRunId,
    );
    const knownCost = settlements
      .filter(item => item.usage.estimatedCost !== null)
      .reduce(
        (total, item) => addMoney(total, item.usage.estimatedCost!),
        usd('0'),
      );
    const unknownCount = settlements.filter(
      item => item.usage.status === 'UNKNOWN',
    ).length;
    const totalTokens = settlements.reduce(
      (sum, item) =>
        sum +
        (item.usage.inputTokens ?? 0) +
        (item.usage.outputTokens ?? 0),
      0,
    );
    return {
      tenantRef: tenant,
      logicalRunId,
      settledCost: unknownCount > 0 ? null : knownCost,
      knownSettledCost: knownCost,
      totalTokens: unknownCount > 0 ? null : totalTokens,
      settledSteps: settlements.length,
      unknownUsage: { present: unknownCount > 0, count: unknownCount },
    };
  }
}

const projection = (
  overrides: Partial<RunProjectionUpdate> = {},
): RunProjectionUpdate => ({
  tenantRef,
  runId: 'run-1',
  physicalWorkflowId: 'workflow-1',
  temporalRunId: 'temporal-1',
  status: 'running',
  lastEventSeq: 1,
  ...overrides,
});

describe('L0.5 canonical stream contracts', () => {
  it('uses stable tenant/run/sequence event identity and round-trips scoped cursors', () => {
    const cursor: RunEventCursor = {
      tenantRef,
      runId: 'run/1',
      seq: 4,
    };
    const encoded = encodeRunEventCursor(cursor);
    expect(createRunEventId(cursor)).toBe('v1/tenant-a/run%2F1/4');
    expect(decodeRunEventCursor(encoded, { tenantRef, runId: 'run/1' })).toEqual(
      cursor,
    );
    expect(createRunEventId({ ...cursor, seq: 5 })).not.toBe(
      createRunEventId(cursor),
    );

    const part: AgentStreamPart = {
      eventVersion: 1,
      tenantRef,
      runId: cursor.runId,
      logicalRunId: 'logical-run-1',
      seq: cursor.seq,
      eventId: createRunEventId(cursor),
      timestampIso: '2026-12-08T12:00:00.000Z',
      category: 'run',
      type: 'run.started',
      payload: {},
    };
    expect(part.eventId).toBe(encoded);
  });

  it('rejects tenant/run cursor scope mismatches and explicitly abandoned sequences', () => {
    const encoded = encodeRunEventCursor({ tenantRef, runId: 'run-1', seq: 7 });
    expect(() =>
      decodeRunEventCursor(encoded, { tenantRef, runId: 'run-2' }),
    ).toThrow(expect.objectContaining({ code: 'cursor_scope_mismatch' }));
    expect(() =>
      decodeRunEventCursor(encoded, {
        tenantRef: createTenantRef('tenant-b'),
        runId: 'run-1',
      }),
    ).toThrow(expect.objectContaining({ code: 'cursor_scope_mismatch' }));
    expect(() =>
      decodeRunEventCursor(
        encoded,
        { tenantRef, runId: 'run-1' },
        [7],
      ),
    ).toThrow(expect.objectContaining({ code: 'sequence_abandoned' }));
  });

});

describe('L0.5 RunStore contracts', () => {
  it('returns the original run on exact idempotent replay and conflicts on payload mismatch', async () => {
    const store = new FakeRunStore();
    const first = admission();
    expect(await store.insertAdmission(first)).toEqual({
      outcome: 'created',
      runId: first.runId,
    });
    expect(await store.insertAdmission(first)).toEqual({
      outcome: 'replayed',
      runId: first.runId,
    });
    await expect(
      store.insertAdmission(admission({ requestPayloadDigest: 'sha256:other' })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409 });
    expect(await store.findAdmission(admissionKey(first))).toMatchObject({
      applicationOwned: {
        admissionIdempotencyKey: 'admission-1',
        runIdentity: identity,
        policySnapshot: { policyRevision: 'policy-1' },
        pinnedManifestRef: 'definition:revision-1',
      },
      temporalProjection: { status: 'accepted_locally' },
    });
  });

  it('permits only dispatch transitions and guards terminal, stale, and late projections', async () => {
    const store = new FakeRunStore();
    await store.insertAdmission(admission());
    expect(
      await store.transitionDispatch(tenantRef, 'run-1', {
        from: 'accepted_locally',
        to: 'dispatching',
      }),
    ).toBe(true);
    expect(
      await store.transitionDispatch(tenantRef, 'run-1', {
        from: 'dispatching',
        to: 'dispatch_outcome_unknown',
      }),
    ).toBe(true);
    expect(await store.reconcileProjection(projection({ lastEventSeq: 3 }))).toEqual({
      outcome: 'updated',
    });
    expect(
      await store.reconcileProjection(
        projection({ temporalRunId: 'old-temporal-run', lastEventSeq: 4 }),
      ),
    ).toEqual({ outcome: 'stale_physical_run' });
    expect(
      await store.reconcileProjection(projection({ lastEventSeq: 2 })),
    ).toEqual({ outcome: 'late_unreconciled_fact' });
    expect(
      await store.reconcileProjection(
        projection({
          status: 'completed',
          terminalOutcome: 'completed',
          lastEventSeq: 4,
        }),
      ),
    ).toEqual({ outcome: 'updated' });
    expect(
      await store.reconcileProjection(projection({ status: 'running', lastEventSeq: 5 })),
    ).toEqual({ outcome: 'already_terminal' });

    const record = await store.findAdmission(admissionKey(admission()));
    expect(record?.applicationOwned).toMatchObject({
      admissionIdempotencyKey: 'admission-1',
      requestPayloadDigest: 'sha256:request-a',
      pinnedManifestRef: 'definition:revision-1',
    });
    expect(record?.temporalProjection).toMatchObject({
      status: 'completed',
      temporalRunId: 'temporal-1',
      lastEventSeq: 4,
      terminalOutcome: 'completed',
    });
  });
});

describe('L0.5 FinOps ledger contracts', () => {
  it('rejects an over-limit reserveMany batch atomically and deterministically', async () => {
    const runAttempt = async () => {
      const store = new FakeFinOpsLedger();
      const requests = [reservation('b', '600000'), reservation('a', '600000')];
      let rejectionCode = 'unexpectedly-allowed';
      try {
        await store.reserveMany(
          { ...defaultLimits, maxSpend: usd('1000000') },
          requests,
        );
      } catch (error) {
        rejectionCode =
          error instanceof PlatformError ? error.code : 'unexpected-error';
      }
      const reservedAfterRejection = await store.reserveMany(
        { ...defaultLimits, maxSpend: usd('1000000') },
        [reservation('a', '600000')],
      );
      expect(reservedAfterRejection).toHaveLength(1);
      return rejectionCode;
    };
    expect(await runAttempt()).toBe('FINOPS_BUDGET_EXCEEDED');
    expect(await runAttempt()).toBe('FINOPS_BUDGET_EXCEEDED');
  });

  it('settles once per reservation and keeps decimal arithmetic and unknown usage exact', async () => {
    expect(addMoney(usd('100000'), usd('200000'))).toEqual(usd('300000'));
    expect(parseDecimalAmount('300000')).toBe(300000n);
    expect(() => parseDecimalAmount('0.3')).toThrow(/canonical integer/);

    const store = new FakeFinOpsLedger();
    const requests = [reservation('a', '300000')];
    const reserved = await store.reserveMany(defaultLimits, requests);
    const key = reserved[0]!;
    const known: FinOpsSettlement = {
      ...key,
      settlementId: 'settlement-1',
      usage: {
        status: 'REPORTED',
        inputTokens: 10,
        outputTokens: 5,
        estimatedCost: usd('300000'),
      },
    };
    expect(await store.settle(known)).toEqual({
      outcome: 'settled',
      settlementId: 'settlement-1',
    });
    expect(await store.settle(known)).toEqual({
      outcome: 'already_settled',
      settlementId: 'settlement-1',
    });
    const duplicateKey = (await store.reserveMany(defaultLimits, [
      reservation('duplicate', '250000'),
    ]))[0]!;
    expect(
      await store.settle({
        ...duplicateKey,
        settlementId: 'settlement-1',
        usage: {
          status: 'REPORTED',
          inputTokens: 50,
          outputTokens: 50,
          estimatedCost: usd('250000'),
        },
      }),
    ).toEqual({ outcome: 'already_settled', settlementId: 'settlement-1' });

    const unknownKey = (await store.reserveMany(defaultLimits, [
      reservation('b', '200000'),
    ]))[0]!;
    await store.settle({
      ...unknownKey,
      settlementId: 'settlement-2',
      usage: {
        status: 'UNKNOWN',
        inputTokens: null,
        outputTokens: null,
        estimatedCost: null,
      },
    });
    const usage = await store.getUsageSummary(tenantRef, 'logical-run-1');
    expect(usage).toMatchObject({
      settledCost: null,
      knownSettledCost: usd('300000'),
      totalTokens: null,
      unknownUsage: { present: true, count: 1 },
    });
  });
});

describe('L0.5 session, artifact, audit, and public-surface contracts', () => {
  it('encodes every session tuple dimension and applies artifact payload thresholds', () => {
    const key: SessionKey = {
      tenantRef,
      entityRef: 'component:default/catalog',
      channel: 'backstage',
      threadId: 'thread-1',
      principalRef: 'user:default/alice',
      sessionId: 'session-1',
    };
    const encoded = encodeSessionKey(key);
    expect(encoded).toContain('tenant:tenant-a:entity:');
    expect(encodeSessionKey({ ...key, threadId: 'thread-2' })).not.toBe(encoded);
    expect(checkInlinePayloadSize(512 * 1024)).toBe('warning');
    expect(checkInlinePayloadSize(2 * 1024 * 1024)).toBe('warning');
    expect(() => checkInlinePayloadSize(2 * 1024 * 1024 + 1)).toThrow(
      expect.objectContaining({ code: 'INLINE_PAYLOAD_TOO_LARGE' }),
    );
  });

  it('rejects credential-shaped audit payloads', () => {
    expect(() =>
      createAuditLogEntry({
        tenantRef,
        eventId: 'event-1',
        eventType: 'run.started',
        occurredAt: '2026-12-08T12:00:00.000Z',
        actor: { kind: 'user', entityRef: 'user:default/alice' },
        payload: { authorization: 'Bearer sensitive' },
      }),
    ).toThrow(/Credential material/);
  });

  it('keeps standalone checkpoint and execution replay APIs out of workflow-core', () => {
    type Assert<Value extends true> = Value;
    type ForbiddenRunMethods = Extract<
      keyof RunStore,
      'replay' | 'rewind' | 'resume'
    >;
    const noExecutionControlApi: Assert<
      [ForbiddenRunMethods] extends [never] ? true : false
    > = true;
    expect(noExecutionControlApi).toBe(true);

    const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
    const sourceFiles = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
          return entry.name === '__tests__' ? [] : sourceFiles(path);
        }
        return entry.name.endsWith('.ts') ? [path] : [];
      });
    const sourceText = sourceFiles(sourceRoot)
      .map(path => readFileSync(path, 'utf8'))
      .join('\n');
    expect(sourceText).not.toMatch(/\bCheckpointStore\b/);
    expect(sourceText).not.toMatch(/\b(replay|rewind|resume)\s*\(/);
  });
});
