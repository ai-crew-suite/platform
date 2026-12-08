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
import { describe, expect, it } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import type {
  CapabilityDescriptor,
  CapabilityInvocationIntent,
  RunRecord,
  RunStore,
} from '@ai-crew-suite/workflow-core';
import {
  CapabilityEffectOutcomeUnknownError,
  CapabilityGateway,
  CapabilityRegistry,
} from '../index.js';

const tenantRef = createTenantRef('tenant-a');
const principal = { kind: 'user', entityRef: 'user:alice' } as const;

function descriptor(effectClass: CapabilityDescriptor['effectClass']): CapabilityDescriptor {
  return {
    capabilityId: 'example.action',
    effectClass,
    supportedStandings: ['user'],
    allowedOrigins: ['https://api.example.test'],
    inputSchema: {
      type: 'object',
      properties: {
        resourceId: { type: 'string' },
        query: { type: 'string' },
      },
      additionalProperties: false,
    },
    outputSchema: { type: 'object', properties: {}, additionalProperties: false },
    ...(effectClass === 'read'
      ? {}
      : { requiresBaselineToken: true }),
  };
}

function intent(overrides: Partial<CapabilityInvocationIntent> = {}): CapabilityInvocationIntent {
  return {
    runId: 'run-1',
    operationKey: 'operation-1',
    attempt: 1,
    tenantRef,
    principal,
    standing: 'user',
    ...overrides,
  };
}

function runStore(): RunStore & {
  findRun: (scope: typeof tenantRef, runId: string) => Promise<RunRecord | undefined>;
} {
  const record: RunRecord = {
    applicationOwned: {
      tenantRef,
      runId: 'run-1',
      principalRef: 'user:user:alice',
      admissionIdempotencyKey: 'admission-1',
      requestPayloadDigest: 'digest',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: principal,
        connectionBindings: [],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'manifest-1',
    },
    temporalProjection: { status: 'running', lastEventSeq: 0 },
  };
  return {
    findRun: async (scope, runId) =>
      scope === tenantRef && runId === 'run-1' ? record : undefined,
    findAdmission: async () => record,
    insertAdmission: async () => ({ outcome: 'created', runId: 'run-1' }),
    transitionDispatch: async () => true,
    reconcileProjection: async () => ({ outcome: 'updated' }),
    checkpoint: async () => ({
      tenantRef,
      runId: 'run-1',
      seq: 1,
      name: 'test',
      recordedAt: new Date().toISOString(),
      schemaVersion: 1,
    }),
  };
}

function options(overrides: {
  readonly isKilled?: () => Promise<boolean>;
  readonly readBaseline?: () => Promise<string | undefined>;
} = {}) {
  return {
    centralPolicy: { evaluate: async () => true },
    isKilled: overrides.isKilled ?? (async () => false),
    resolveOrigin: () => 'https://api.example.test',
    readBaseline: overrides.readBaseline ?? (async () => 'etag-1'),
  };
}

describe('CapabilityGateway', () => {
  it('persists committed and uncertain effects across gateway instances', async () => {
    const records = new Map<string, {
      readonly status: 'pending' | 'committed' | 'effect_outcome_unknown' | 'failed';
      readonly payloadDigest: string;
      readonly receiptId?: string;
      readonly outcome: unknown;
      readonly attempt: number;
      readonly version: number;
    }>();
    const effectLedger = {
      get: async (input: { readonly tenantId: string; readonly logicalRunId: string; readonly operationKey: string }) =>
        records.get(`${input.tenantId}:${input.logicalRunId}:${input.operationKey}`),
      settle: async (input: {
        readonly tenantId: string;
        readonly logicalRunId: string;
        readonly operationKey: string;
        readonly status: 'pending' | 'committed' | 'effect_outcome_unknown' | 'failed';
        readonly payloadDigest: string;
        readonly receiptId?: string;
        readonly outcome: unknown;
        readonly attempt: number;
        readonly version: number;
        readonly expectedVersion: number;
      }) => {
        const key = `${input.tenantId}:${input.logicalRunId}:${input.operationKey}`;
        const compact = {
          status: input.status,
          payloadDigest: input.payloadDigest,
          ...(input.receiptId === undefined ? {} : { receiptId: input.receiptId }),
          outcome: input.outcome,
          attempt: input.attempt,
          version: input.version,
        };
        records.set(key, compact);
        return 'ok' as const;
      },
    };
    let calls = 0;
    const write = descriptor('write');
    const first = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => { calls += 1; throw new Error('after send'); },
      { ...options(), singleShotWrites: new Set(['example.action']), effectLedgerStore: effectLedger },
    );
    await expect(first.invoke(
      write,
      intent(),
      { resourceId: 'resource-1' },
    )).rejects.toBeInstanceOf(CapabilityEffectOutcomeUnknownError);

    const second = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => { calls += 1; },
      { ...options(), singleShotWrites: new Set(['example.action']), effectLedgerStore: effectLedger },
    );
    await expect(second.invoke(
      write,
      intent(),
      { resourceId: 'resource-1' },
    )).rejects.toBeInstanceOf(CapabilityEffectOutcomeUnknownError);
    expect(calls).toBe(1);
  });
  it('fails closed without live policy and run-record binding', async () => {
    let dispatched = false;
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([descriptor('read')]),
      runStore(),
      async () => { dispatched = true; },
    );

    await expect(gateway.invoke(descriptor('read'), intent(), {}))
      .rejects.toThrow('CAPABILITY_POLICY_UNAVAILABLE');
    expect(dispatched).toBe(false);
  });

  it('does not dispatch a staged write after a kill switch changes', async () => {
    let killed = false;
    let dispatched = false;
    const write = descriptor('write');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => { dispatched = true; },
      options({ isKilled: async () => killed }),
    );
    const staged = await gateway.stage(write, intent(), { resourceId: 'resource-1' });
    killed = true;

    await expect(gateway.commit(staged)).rejects.toThrow('CAPABILITY_KILL_SWITCH_ACTIVE');
    expect(dispatched).toBe(false);
  });

  it('rejects a stale optimistic baseline before the driver is invoked', async () => {
    let baseline = 'etag-1';
    let dispatched = false;
    const write = descriptor('write');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => { dispatched = true; },
      options({ readBaseline: async () => baseline }),
    );
    const staged = await gateway.stage(write, intent(), { resourceId: 'resource-1' });
    baseline = 'etag-2';

    await expect(gateway.commit(staged)).rejects.toThrow('OCC_BASELINE_MISMATCH');
    expect(dispatched).toBe(false);
  });

  it('rejects preview substitution and reports uncertain writes without replaying them', async () => {
    let calls = 0;
    const write = descriptor('write');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => {
        calls += 1;
        throw new Error('transport disconnected after send');
      },
      options(),
    );
    const staged = await gateway.stage(write, intent(), { resourceId: 'resource-1' });
    await expect(gateway.commit({
      ...staged,
      preview: { resourceId: 'resource-2' },
    })).rejects.toThrow('STAGE_BINDING_MISMATCH');

    await expect(gateway.commit(staged)).rejects.toBeInstanceOf(
      CapabilityEffectOutcomeUnknownError,
    );
    await expect(gateway.commit(staged)).rejects.toBeInstanceOf(
      CapabilityEffectOutcomeUnknownError,
    );
    expect(calls).toBe(1);
  });

  it('deduplicates concurrent retries by stable operation identity, not attempt number', async () => {
    let calls = 0;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => {
        calls += 1;
        await new Promise(resolve => setTimeout(resolve, 5));
      },
      options(),
    );
    const first = gateway.invoke(read, intent(), { query: 'x' });
    const retry = gateway.invoke(read, intent({ attempt: 2 }), { query: 'x' });

    const [firstReceipt, retryReceipt] = await Promise.all([first, retry]);
    expect(calls).toBe(1);
    expect(firstReceipt.outcome).toBe('committed');
    expect(retryReceipt.outcome).toBe('committed');
  });
});
