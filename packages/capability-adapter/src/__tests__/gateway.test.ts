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
import {
  PlatformError,
  createSecretEnvelope,
  createTenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  AccessLossReason,
  CapabilityDescriptor,
  CapabilityInvocationIntent,
  CredentialIntent,
  CredentialLease,
  PrincipalRef,
  RunRecord,
  RunStore,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';
import {
  CapabilityCredentialDeniedError,
  CapabilityEffectOutcomeUnknownError,
  CapabilityGateway,
  CapabilityRegistry,
} from '../index.js';
import type {
  AuthenticatedHttpCapabilityInvoker,
  CapabilityCredentialDenialReason,
  CapabilityGatewayOptions,
  CapabilityInvoker,
} from '../index.js';

const tenantRef = createTenantRef('tenant-a');
const principal = {
  kind: 'user',
  entityRef: 'user:alice',
} satisfies PrincipalRef;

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
      }): Promise<'ok' | 'conflict'> => {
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
        return 'ok';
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

function credentialIntent(invocation: CapabilityInvocationIntent): CredentialIntent {
  return {
    runId: invocation.runId,
    operationKey: invocation.operationKey,
    attempt: invocation.attempt,
    tenantRef: invocation.tenantRef,
    principal: invocation.principal,
    capabilityId: 'example.action',
    standing: invocation.standing,
    connectionId: 'connection-1',
    providerAccountId: 'provider-account-1',
    destination: {
      providerInstanceId: 'example-provider',
      origin: 'https://api.example.test',
    },
    requiredPermissions: ['example:read'],
    allowedOrigins: ['https://api.example.test'],
  };
}

function grantedLease(
  boundOrigin = 'https://api.example.test',
  expiresAt = new Date('2035-01-01T00:00:00.000Z'),
  leaseExpiresAt = expiresAt,
): Extract<CredentialLease, { readonly status: 'granted' }> {
  return {
    status: 'granted',
    credential: createSecretEnvelope(
      'lease-p2',
      boundOrigin,
      expiresAt,
      {
        accessToken: 'TOKEN-CANARY',
        tokenType: 'Bearer',
        grantedScopes: ['read'],
        issuedAt: new Date('2029-01-01T00:00:00.000Z'),
      },
    ),
    expiresAt: leaseExpiresAt,
  };
}

function authenticatedOptions(
  broker: TokenBroker,
  httpInvoker: AuthenticatedHttpCapabilityInvoker,
  resolveCredentialIntent: CapabilityGatewayOptions['resolveCredentialIntent'] =
    (_descriptor, invocation, _args, _origin) => credentialIntent(invocation),
): CapabilityGatewayOptions {
  return {
    ...options(),
    tokenBroker: broker,
    resolveDriverKind: () => 'http',
    resolveCredentialIntent,
    authenticatedHttpInvoker: httpInvoker,
    operationAbortSignal: () => new AbortController().signal,
  };
}

describe('CapabilityGateway authenticated HTTP', () => {
  it.each([
    'refresh_rejected',
    'grant_revoked',
    'consent_expired',
    'provider_account_mismatch',
  ] satisfies readonly AccessLossReason[])(
    'maps %s to awaiting reauthentication',
    async reason => {
    const broker = {
      acquire: async () => ({
        status: 'access_lost',
        reason,
        connectionId: 'connection-1',
      }),
    } satisfies TokenBroker;
    const httpInvoker = async () => {
      throw new Error('HTTP driver must not execute');
    };
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, httpInvoker),
    );

    await expect(gateway.invoke(read, intent(), { query: 'x' }))
      .rejects.toMatchObject({ code: 'AWAITING_REAUTH' });
    },
  );

  it.each([
    'connection_unavailable',
    'tenant_mismatch',
    'binding_mismatch',
    'standing_not_permitted',
    'destination_not_bound',
  ] satisfies readonly CapabilityCredentialDenialReason[])(
    'maps %s to one capability denial',
    async reason => {
    const broker = {
      acquire: async () => ({
        status: 'denied',
        reason,
      }),
    } satisfies TokenBroker;
    let invocations = 0;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => {
        invocations += 1;
      }),
    );

    let caught: unknown;
    try {
      await gateway.invoke(read, intent(), { query: 'x' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CapabilityCredentialDeniedError);
    if (!(caught instanceof CapabilityCredentialDeniedError)) {
      throw new Error('Expected capability denial');
    }
    expect(caught).toMatchObject({
      code: 'CAPABILITY_CREDENTIAL_DENIED',
      reason,
      },
    );
    expect(invocations).toBe(0);
  });

  it('acquires again after a failed retry and preserves the attempt', async () => {
    const attempts: number[] = [];
    const broker = {
      acquire: async acquisition => {
        attempts.push(acquisition.attempt);
        return grantedLease();
      },
    } satisfies TokenBroker;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => {
        throw new Error('transport failed after request');
      }),
    );

    await expect(gateway.invoke(read, intent(), { query: 'x' }))
      .rejects.toBeInstanceOf(PlatformError);
    await expect(gateway.invoke(
      read,
      intent({ attempt: 2 }),
      { query: 'x' },
    )).rejects.toBeInstanceOf(PlatformError);
    expect(attempts).toEqual([1, 2]);
  });

  it('shares one acquisition across concurrent in-flight calls', async () => {
    let acquisitions = 0;
    let invocations = 0;
    let release: (() => void) | undefined;
    const pause = new Promise<void>(resolve => {
      release = resolve;
    });
    const broker = {
      acquire: async () => {
        acquisitions += 1;
        return grantedLease();
      },
    } satisfies TokenBroker;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => {
        invocations += 1;
        await pause;
      }),
    );

    const first = gateway.invoke(read, intent(), { query: 'x' });
    const retry = gateway.invoke(read, intent({ attempt: 2 }), { query: 'x' });
    if (release) release();
    await Promise.all([first, retry]);
    expect(acquisitions).toBe(1);
    expect(invocations).toBe(1);
  });

  it('does not acquire for staged or already committed operations', async () => {
    let acquisitions = 0;
    const broker = {
      acquire: async () => {
        acquisitions += 1;
        return grantedLease();
      },
    } satisfies TokenBroker;
    const write = descriptor('write');
    const writeGateway = new CapabilityGateway(
      CapabilityRegistry.boot([write]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => undefined),
    );
    await writeGateway.stage(write, intent(), { resourceId: 'resource-1' });
    expect(acquisitions).toBe(0);

    const read = descriptor('read');
    const readGateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => undefined),
    );
    await readGateway.invoke(read, intent(), { query: 'x' });
    await readGateway.invoke(read, intent(), { query: 'x' });
    expect(acquisitions).toBe(1);
  });

  it('never passes a fourth argument to the generic invoker', async () => {
    const argumentCounts: number[] = [];
    const genericInvoker: CapabilityInvoker = async (...values) => {
      argumentCounts.push(values.length);
    };
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      genericInvoker,
      options(),
    );
    await gateway.invoke(read, intent(), { query: 'x' });
    expect(argumentCounts).toEqual([3]);
  });

  it.each([
    ['run ID', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      runId: 'different-run',
    })],
    ['operation key', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      operationKey: 'different-operation',
    })],
    ['attempt', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      attempt: 2,
    })],
    ['capability ID', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      capabilityId: 'different.capability',
    })],
    ['tenant', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      tenantRef: createTenantRef('tenant-b'),
    })],
    ['principal', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      principal: { kind: 'user', entityRef: 'user:bob' },
    })],
    ['standing', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      standing: 'service',
    })],
    ['destination origin', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      destination: {
        ...value.destination,
        origin: 'https://other.example.test',
      },
      allowedOrigins: ['https://other.example.test'],
    })],
    ['provider origin', (value: CredentialIntent): CredentialIntent => ({
      ...value,
      allowedOrigins: [
        'https://api.example.test',
        'https://other.example.test',
      ],
    })],
  ])('rejects a mismatched %s before acquisition', async (_name, mutate) => {
    let acquisitions = 0;
    const broker = {
      acquire: async () => {
        acquisitions += 1;
        return grantedLease();
      },
    } satisfies TokenBroker;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(
        broker,
        async () => undefined,
        (_descriptor, invocation) => mutate(credentialIntent(invocation)),
      ),
    );

    await expect(gateway.invoke(read, intent(), { query: 'x' }))
      .rejects.toThrow('CAPABILITY_CREDENTIAL_INTENT_MISMATCH');
    expect(acquisitions).toBe(0);
  });

  it.each([
    ['bound origin', grantedLease('https://other.example.test')],
    [
      'lease expiration',
      grantedLease(
        'https://api.example.test',
        new Date('2035-01-01T00:00:00.000Z'),
        new Date('2035-01-02T00:00:00.000Z'),
      ),
    ],
  ])('rejects a granted lease with a mismatched %s', async (_name, lease) => {
    const broker = {
      acquire: async () => lease,
    } satisfies TokenBroker;
    let invocations = 0;
    const read = descriptor('read');
    const gateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => {
        invocations += 1;
      }),
    );

    await expect(gateway.invoke(read, intent(), { query: 'x' }))
      .rejects.toThrow('CAPABILITY_CREDENTIAL_LEASE_MISMATCH');
    expect(invocations).toBe(0);
  });

  it('rejects envelope results and redacts thrown token canaries', async () => {
    const broker = {
      acquire: async () => grantedLease(),
    } satisfies TokenBroker;
    const read = descriptor('read');
    const resultGateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async (_d, _i, _a, context) =>
        context.credential,
      ),
    );
    await expect(resultGateway.invoke(read, intent(), { query: 'x' }))
      .rejects.toBeInstanceOf(PlatformError);

    const errorGateway = new CapabilityGateway(
      CapabilityRegistry.boot([read]),
      runStore(),
      async () => undefined,
      authenticatedOptions(broker, async () => {
        throw new Error('Authorization: Bearer TOKEN-CANARY');
      }),
    );
    let text = '';
    try {
      await errorGateway.invoke(read, intent(), { query: 'x' });
    } catch (error) {
      text = String(error);
    }
    expect(text).not.toContain('TOKEN-CANARY');
    expect(text).not.toContain('Authorization');
  });
});
