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
  createSecretEnvelope,
  createTenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  CapabilityDescriptor,
  CredentialLease,
  RunIdentity,
  RunRecord,
  RunStore,
} from '@ai-crew-suite/workflow-core';
import {
  CapabilityRegistry,
  type AuthenticatedHttpCapabilityInvoker,
  type CapabilityCredentialDenialReason,
} from '@ai-crew-suite/capability-adapter';
import type {
  ExternalBrokerBundleV1,
  ExternalSecretResolver,
  TokenBroker,
} from '@ai-crew-suite/token-broker-client';
import {
  createWalkingSkeletonFixture,
  createExecutionWorker,
  createWorkerReauthVerificationActivity,
  createWorkerActivities,
  mergeWorkerRuntimePorts,
  resolveWorkerBrokerBinding,
  resolveWorkerCapabilityRuntime,
  resolveWorkerTokenBroker,
  validateWorkerTokenBroker,
} from '../main.js';
import type { WorkerRuntimePorts } from '../main.js';

const tenantRef = createTenantRef('tenant-a');
const identity: RunIdentity = {
  identityVersion: 1,
  tenantRef,
  initiator: { kind: 'user', entityRef: 'user:default/alice' },
  connectionBindings: [],
};
const acquire: TokenBroker & ExternalSecretResolver = {
  acquire: async () => ({
    status: 'denied',
    reason: 'connection_unavailable',
  }),
  resolve: async () => ({
    status: 'denied',
    reason: 'connection_unavailable',
  }),
};

const bundle: ExternalBrokerBundleV1 = {
  protocolVersion: 1,
  acquire,
  binding: {
    lookupConnection: async () => ({
      status: 'denied',
      reason: 'connection_unavailable',
    }),
    verifyReauth: async () => ({
      outcome: 'verified',
    }),
  },
};

function capabilityDescriptor(): CapabilityDescriptor {
  return {
    capabilityId: 'synthetic.read',
    effectClass: 'read',
    supportedStandings: ['user'],
    allowedOrigins: ['https://api.example.test'],
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      additionalProperties: true,
    },
  };
}

function gatewayRunStore(): RunStore & {
  findRun: (tenant: typeof tenantRef, runId: string) => Promise<RunRecord | undefined>;
} {
  const record: RunRecord = {
    applicationOwned: {
      tenantRef,
      runId: 'run-capability',
      principalRef: 'user:default/alice',
      admissionIdempotencyKey: 'admission-1',
      requestPayloadDigest: 'digest',
      runIdentity: identity,
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'manifest-1',
    },
    temporalProjection: { status: 'running', lastEventSeq: 0 },
  };
  return {
    findRun: async (tenant, runId) =>
      tenant === tenantRef && runId === 'run-capability'
        ? record
        : undefined,
    findAdmission: async () => record,
    insertAdmission: async () => ({ outcome: 'created', runId: 'run-capability' }),
    transitionDispatch: async () => true,
    reconcileProjection: async () => ({ outcome: 'updated' }),
    checkpoint: async () => ({
      tenantRef,
      runId: 'run-capability',
      seq: 1,
      name: 'test',
      recordedAt: new Date().toISOString(),
      schemaVersion: 1,
    }),
  };
}

function grantedLease(): Extract<CredentialLease, { readonly status: 'granted' }> {
  const expiresAt = new Date('2035-01-01T00:00:00.000Z');
  return {
    status: 'granted',
    credential: createSecretEnvelope(
      'lease-p2',
      'https://api.example.test',
      expiresAt,
      {
        accessToken: 'TOKEN-CANARY',
        tokenType: 'Bearer',
        grantedScopes: ['read'],
        issuedAt: new Date('2029-01-01T00:00:00.000Z'),
      },
    ),
    expiresAt,
  };
}

function capabilityPorts(
  tokenBroker: TokenBroker | ExternalBrokerBundleV1,
  attempt = 1,
  authenticatedHttpInvoker: AuthenticatedHttpCapabilityInvoker =
    async () => ({ value: 'safe-result' }),
): WorkerRuntimePorts {
  return {
    tokenBroker,
    streaming: {
      attempt,
      signal: new AbortController().signal,
    },
    capabilityGateway: {
      registry: CapabilityRegistry.boot([capabilityDescriptor()]),
      runStore: gatewayRunStore(),
      invoker: async () => {
        throw new Error('generic invoker must not execute');
      },
      authenticatedHttpInvoker,
      options: {
        centralPolicy: { evaluate: async () => true },
        isKilled: async () => false,
        resolveOrigin: () => 'https://api.example.test',
        resolveDriverKind: () => 'http',
        resolveCredentialIntent: (
          descriptor,
          invocation,
          _args,
          destinationOrigin,
        ) => ({
          runId: invocation.runId,
          operationKey: invocation.operationKey,
          attempt: invocation.attempt,
          tenantRef: invocation.tenantRef,
          principal: invocation.principal,
          capabilityId: descriptor.capabilityId,
          standing: invocation.standing,
          connectionId: 'connection-1',
          providerAccountId: 'provider-account-1',
          destination: {
            providerInstanceId: 'example-provider',
            origin: destinationOrigin,
          },
          requiredPermissions: ['example:read'],
          allowedOrigins: [destinationOrigin],
        }),
      },
    },
  };
}

function capabilityInput(): Readonly<Record<string, unknown>> {
  const fixture = createWalkingSkeletonFixture();
  return {
    definitionRef: {
      definitionId: fixture.manifest.definitionId,
      manifestDigest: fixture.manifest.manifestDigest,
      handlersDigest: fixture.manifest.handlersDigest,
    },
    handlersDigest: fixture.manifest.handlersDigest,
    runId: 'run-capability',
    nodeId: 'synthetic-read',
    handlerRef: 'synthetic-read:walking-skeleton',
    kind: 'capability',
    capability: 'synthetic.read',
    operationRef: 'run-capability:synthetic-read',
    identity,
    args: {},
  };
}

type StepActivity = (
  input: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

function isStepActivity(value: unknown): value is StepActivity {
  return typeof value === 'function';
}

function stepActivity(
  ports: WorkerRuntimePorts,
): StepActivity {
  const runtime = resolveWorkerCapabilityRuntime(ports);
  if (runtime === undefined) {
    throw new Error('Expected capability runtime');
  }
  const activity = createWorkerActivities(
    createWalkingSkeletonFixture(),
    ports,
    runtime,
  )['executeStepActivity'];
  if (!isStepActivity(activity)) {
    throw new Error('Expected step Activity');
  }
  return activity;
}

describe('execution worker token broker wiring', () => {
  it('resolves direct brokers and external bundle acquisition ports', () => {
    expect(resolveWorkerTokenBroker(acquire)).toBe(acquire);
    expect(resolveWorkerTokenBroker(bundle)).toBe(bundle.acquire);
    expect(resolveWorkerTokenBroker(undefined)).toBeUndefined();
  });

  it('creates a lazy starter and forwards the factory bundle into ports', () => {
    const starter = createExecutionWorker({ tokenBroker: bundle });
    expect(typeof starter).toBe('function');
    expect(mergeWorkerRuntimePorts(bundle, {})).toEqual({
      tokenBroker: bundle,
    });
  });

  it('rejects composition conflicts and protocol mismatch without rejecting omitted binding', () => {
    expect(() => mergeWorkerRuntimePorts(bundle, {
      tokenBroker: bundle,
    })).toThrow('TOKEN_BROKER_COMPOSITION_CONFLICT');
    const wrongProtocol = {
      ...bundle,
      protocolVersion: 2,
    };
    expect(() => Reflect.apply(
      validateWorkerTokenBroker,
      undefined,
      [wrongProtocol],
    )).toThrow('TOKEN_BROKER_PROTOCOL_MISMATCH');
    const missingBinding: ExternalBrokerBundleV1 = {
      protocolVersion: 1,
      acquire,
    };
    expect(() => validateWorkerTokenBroker(missingBinding)).not.toThrow();
    expect(resolveWorkerBrokerBinding(missingBinding)).toBeUndefined();
  });

  it('binds bundle acquire to gateway construction before Activities', async () => {
    const acquired: string[] = [];
    let resolved = 0;
    const external: TokenBroker & ExternalSecretResolver = {
      acquire: async intent => {
        acquired.push(intent.operationKey);
        return grantedLease();
      },
      resolve: async () => {
        resolved += 1;
        return grantedLease();
      },
    };
    const externalBundle: ExternalBrokerBundleV1 = {
      protocolVersion: 1,
      acquire: external,
    };
    const ports = capabilityPorts(externalBundle);
    const runtime = resolveWorkerCapabilityRuntime(ports);
    expect(runtime).toBeDefined();
    await stepActivity(ports)(capabilityInput());
    expect(acquired).toEqual(['run-capability:synthetic-read']);
    expect(resolved).toBe(0);
  });

  it('returns a sanitized suspension envelope for access loss', async () => {
    const broker: TokenBroker = {
      acquire: async () => ({
        status: 'access_lost',
        reason: 'grant_revoked',
        connectionId: 'provider-connection',
      }),
    };
    const result = await stepActivity(capabilityPorts(broker))(capabilityInput());
    expect(result).toMatchObject({
      code: 'AWAITING_REAUTH',
      disposition: 'suspend',
      stepId: 'synthetic-read',
      attempt: 1,
    });
    expect(JSON.stringify(result)).not.toContain('provider-connection');
    expect(JSON.stringify(result)).not.toContain('grant_revoked');
  });

  const credentialDenialReasons: readonly CapabilityCredentialDenialReason[] = [
    'connection_unavailable',
    'tenant_mismatch',
    'binding_mismatch',
    'standing_not_permitted',
    'destination_not_bound',
  ];

  it.each(credentialDenialReasons)(
    'returns one stable policy envelope for %s',
    async reason => {
      let driverCalls = 0;
      const broker: TokenBroker = {
        acquire: async () => ({
          status: 'denied',
          reason,
        }),
      };
      const ports = capabilityPorts(broker, 1, async () => {
        driverCalls += 1;
      });
      const result = await stepActivity(ports)(capabilityInput());
      expect(result).toMatchObject({
        code: 'POLICY_DENIED',
        disposition: 'terminal',
        params: { reason },
      });
      expect(driverCalls).toBe(0);
    },
  );

  it('acquires once per Activity attempt and keeps envelopes out of results', async () => {
    const attempts: number[] = [];
    const broker: TokenBroker = {
      acquire: async intent => {
        attempts.push(intent.attempt);
        return {
          status: 'access_lost',
          reason: 'grant_revoked',
          connectionId: 'connection-1',
        };
      },
    };
    const firstPorts = capabilityPorts(broker, 1);
    const runtime = resolveWorkerCapabilityRuntime(firstPorts);
    if (runtime === undefined) throw new Error('Expected capability runtime');

    const firstActivity = createWorkerActivities(
      createWalkingSkeletonFixture(),
      firstPorts,
      runtime,
    )['executeStepActivity'];
    if (!isStepActivity(firstActivity)) throw new Error('Expected step Activity');
    const first = await firstActivity(capabilityInput());

    const secondPorts = capabilityPorts(broker, 2);
    const secondActivity = createWorkerActivities(
      createWalkingSkeletonFixture(),
      secondPorts,
      runtime,
    )['executeStepActivity'];
    if (!isStepActivity(secondActivity)) throw new Error('Expected step Activity');
    await secondActivity(capabilityInput());

    expect(attempts).toEqual([1, 2]);
    expect(JSON.stringify(first)).not.toContain('TOKEN-CANARY');
    expect(JSON.stringify(first)).not.toContain('SecretEnvelope');
  });

  it('fails only the reauth Activity when external binding is omitted', async () => {
    const externalBundle: ExternalBrokerBundleV1 = {
      protocolVersion: 1,
      acquire,
    };
    const verify = createWorkerReauthVerificationActivity({
      temporal: { address: 'temporal:7233', tls: true },
      namespace: 'default',
      deploymentName: 'execution',
      buildId: 'walking-v1',
      taskQueues: ['interpreter', 'act.capability'],
      healthPort: 8080,
      tenantRef: 'tenant-a',
      revisionRegisterUrl: 'https://control.example/register',
      internalServiceToken: 'control-token',
      authorizationEvaluateUrl: 'https://control.example/authorize',
    }, {
      tokenBroker: externalBundle,
    });

    await expect(verify({
      runId: 'run-1',
      identity,
      connectionId: 'connection-1',
      consentRef: 'consent-1',
      expectedConnectionId: 'connection-1',
    })).rejects.toThrow('TOKEN_BROKER_BINDING_UNAVAILABLE');
  });

  const externalNonVerifiedOutcomes: readonly (
    | 'not_completed'
    | 'access_revoked'
    | 'account_mismatch'
  )[] = [
    'not_completed',
    'access_revoked',
    'account_mismatch',
  ];

  it.each(externalNonVerifiedOutcomes)(
    'preserves external binding reauth outcome %s without a local broker URL',
    async outcome => {
      const calls: unknown[] = [];
      const externalBundle: ExternalBrokerBundleV1 = {
        protocolVersion: 1,
        acquire,
        binding: {
          lookupConnection: async () => ({
            status: 'denied',
            reason: 'connection_unavailable',
          }),
          verifyReauth: async (input, _signal) => {
            calls.push(input);
            return { outcome };
          },
        },
      };
      const verify = createWorkerReauthVerificationActivity({
        temporal: { address: 'temporal:7233', tls: true },
        namespace: 'default',
        deploymentName: 'execution',
        buildId: 'walking-v1',
        taskQueues: ['interpreter', 'act.capability'],
        healthPort: 8080,
        tenantRef: 'tenant-a',
        revisionRegisterUrl: 'https://control.example/register',
        internalServiceToken: 'control-token',
        authorizationEvaluateUrl: 'https://control.example/authorize',
      }, {
        tokenBroker: externalBundle,
      });

      await expect(verify({
        runId: 'run-1',
        identity: {
          ...identity,
          connectionBindings: [{
            connectionId: 'connection-1',
            providerInstanceId: 'provider-1',
            standing: 'user',
          }],
        },
        connectionId: 'connection-1',
        consentRef: 'consent-1',
        expectedConnectionId: 'connection-1',
      })).resolves.toEqual({ outcome });
      expect(calls).toHaveLength(1);
    },
  );
});
