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
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import type {
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import {
  InMemoryBrokerCredentialProviderRegistry,
  KmsQueueSaturatedError,
  ProviderInstanceRegistry,
  createBrokerRuntime,
  type ConnectionStatus,
  type CredentialStore,
  type KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
  type PrincipalRef,
  type RunRecord,
  type RunStore,
} from '@ai-crew-suite/workflow-core';
import {
  classifyTokenBrokerRouteFailure,
  createTokenBrokerApp,
  validateTokenBrokerRuntimeConfig,
} from '../main.js';

describe('token broker runtime configuration', () => {
  it('maps bounded KMS saturation to a bounded 503 retry', () => {
    expect(classifyTokenBrokerRouteFailure(
      new KmsQueueSaturatedError(),
    )).toEqual({
      status: 503,
      body: { code: 'KMS_QUEUE_SATURATED' },
      retryAfterSeconds: 1,
    });
  });

  it('requires a separate break-glass token and an authenticator when mTLS is required', () => {
    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'worker-token',
    })).toThrow('distinct BREAK_GLASS_TOKEN');

    expect(() => validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    })).toThrow('no workload authenticator');

    expect(validateTokenBrokerRuntimeConfig({
      port: 8080,
      internalServiceToken: 'worker-token',
      breakGlassToken: 'admin-token',
      mtlsRequired: true,
    }, true).mtlsRequired).toBe(true);
  });
});

describe('token broker reauthentication verification', () => {
  it('checks run binding, account, completed consent pins, and granted scopes', async () => {
    let providerAccountId = 'account-1';
    let connectionStatus: ConnectionStatus = 'connected';
    let grantedScopes = ['repo', 'read:user'];
    const tenantRef = createTenantRef('tenant-a');
    const principal: PrincipalRef = {
      kind: 'user',
      entityRef: 'user:default/alice',
    };
    const record: RunRecord = {
      applicationOwned: {
        runId: 'run-1',
        tenantRef,
        principalRef: 'user:user:default/alice',
        admissionIdempotencyKey: 'idem-1',
        requestPayloadDigest: 'digest-1',
        runIdentity: {
          identityVersion: 1,
          tenantRef,
          initiator: principal,
          connectionBindings: [{
            connectionId: 'connection-1',
            providerInstanceId: 'github',
            standing: 'user',
          }],
        },
        approvalState: {},
        policySnapshot: {},
        pinnedManifestRef: 'manifest-1',
      },
      temporalProjection: { status: 'running', lastEventSeq: 0 },
    };
    const runStore: RunStore = {
      getRun: async (candidateTenant, candidateRun) =>
        candidateTenant === tenantRef && candidateRun === record.applicationOwned.runId
          ? record
          : undefined,
      findAdmission: async () => undefined,
      insertAdmission: async () => ({
        outcome: 'created',
        runId: record.applicationOwned.runId,
      }),
      transitionDispatch: async () => true,
      reconcileProjection: async update => ({
        outcome: 'updated',
        status: update.status,
      }),
      checkpoint: async (_candidateTenant, _candidateRun, name) => ({
        tenantRef,
        runId: record.applicationOwned.runId,
        seq: 1,
        name,
        recordedAt: '2026-01-01T00:00:00.000Z',
        schemaVersion: 1,
      }),
    };
    const credentialStore: CredentialStore = {
      upsertConnection: async () => ({
        connectionId: 'connection-1',
        generation: 1,
      }),
      getMetadata: async () => ({
        connectionId: 'connection-1',
        tenantRef,
        principal,
        providerInstanceId: 'github',
        providerAccountId,
        status: connectionStatus,
        generation: 1,
        grantedPermissions: grantedScopes,
      }),
      getConnectionMetadataByIdentity: async () => undefined,
      commitOAuthCallbackCustody: async () => ({
        status: 'committed',
        generation: 2,
      }),
      commitServiceCredential: async input => ({
        status: 'committed',
        connectionId: input.encryptedCredential.connectionId,
        generation: input.encryptedCredential.generation,
      }),
      listPrincipalConnections: async () => [],
      purgeOwnedConnectionAfterRevocation: async () => 'ok',
      listBindingMetadata: async () => [{
        connectionId: 'connection-1',
        tenantRef,
        principal,
        providerInstanceId: 'github',
        status: connectionStatus,
      }],
      readSecret: async () => undefined,
      compareAndSwapSecret: async () => 'ok',
      setStatus: async () => undefined,
      purge: async () => undefined,
    };
    const auditLogSink: AuditLogSink = {
      append: async entry => ({ durableRecordedAt: entry.occurredAt }),
    };
    const keyProtectionProvider: KeyProtectionProvider = {
      providerId: 'test-key-provider',
      wrapKey: async () => {
        throw new Error('unused');
      },
      unwrapKey: async () => {
        throw new Error('unused');
      },
      rewrapKey: async () => {
        throw new Error('unused');
      },
      getKeyHealth: async () => {
        throw new Error('unused');
      },
    };
    const providers = new InMemoryBrokerCredentialProviderRegistry([]);
    const providerInstances = new ProviderInstanceRegistry([]);
    const clock = { now: () => new Date('2026-01-01T00:00:00.000Z') };
    const runtime = createBrokerRuntime({
      runStore,
      credentialStore,
      keyProtectionProvider,
      providers,
      providerInstances,
      custodyMode: 'kms-envelope-custody',
      auditLogSink,
      clock,
    });
    const oauthConsentFlowStore: OAuthConsentFlowStore = {
      create: async () => undefined,
      getByConsentId: async () => undefined,
      claimByConsentId: async () => 'claimed',
      completeByConsentId: async () => 'completed',
      failByConsentId: async () => 'failed',
      get: async () => ({
        tenantId: 'tenant-a',
        principalId: 'user:user:default/alice',
        consentId: 'consent-1',
        connectorId: 'github',
        connectorRevisionDigest: 'sha256:connector-1',
        requestedScopes: ['repo', 'read:user'],
        stateHash: 'a'.repeat(64),
        redirectUri: 'https://broker.test/oauth/callback',
        expiresAt: new Date('2030-01-02T00:00:00.000Z').toISOString(),
        providerAccountId: 'account-1',
        status: 'completed',
      }),
      claim: async () => 'claimed',
      complete: async () => 'completed',
      fail: async () => 'failed',
    };
    const app = createTokenBrokerApp({
      config: {
        port: 8080,
        internalServiceToken: 'worker-token',
        breakGlassToken: 'admin-token',
      },
      runStore,
      credentialStore,
      oauthConsentFlowStore,
      keyProtectionProvider,
      providers,
      providerInstances,
      auditLogSink,
      clock,
      runtime,
      routePolicy: {
        maxConcurrentExchanges: 2,
        uniformDenialFloorMs: 5,
        oauthClaimLeaseMs: 30_000,
        auditHmac: {
          key: Uint8Array.from({ length: 32 }, () => 4),
          keyVersion: 'test-v1',
        },
      },
    });
    const server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}/internal/v1/connections/verify-reauth`;
    const lookupEndpoint = `http://127.0.0.1:${address.port}/internal/v1/connections/lookup`;
    const exchangeEndpoint = `http://127.0.0.1:${address.port}/internal/v1/tokens/exchange`;
    const lookup = await fetch(lookupEndpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer worker-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        tenantRef: 'tenant-a',
        principal,
        connectionIds: ['connection-1'],
      }),
    });
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toEqual({
      connectionId: 'connection-1',
      tenantRef: 'tenant-a',
      principal,
      providerInstanceId: 'github',
      status: 'connected',
    });
    const request = async () => await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer worker-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        runId: 'run-1',
        tenantRef: 'tenant-a',
        principal,
        connectionId: 'connection-1',
        consentRef: 'consent-1',
        providerInstanceId: 'github',
      }),
    });
    try {
      const verified = await request();
      const verifiedBody: unknown = await verified.json();
      expect(verifiedBody).toEqual({
        status: 'denied',
        reason: 'connection_unavailable',
      });
      expect(verified.status).toBe(404);

      const exchange = async (runId: string, tenantId = 'tenant-a') =>
        fetch(exchangeEndpoint, {
          method: 'POST',
          headers: {
            authorization: 'Bearer worker-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            runId,
            operationKey: 'operation-1',
            attempt: 1,
            tenantRef: tenantId,
            principal,
            capabilityId: 'test.read',
            standing: 'user',
            connectionId: 'connection-1',
            destination: {
              providerInstanceId: 'missing-provider',
              origin: 'https://api.test',
            },
            requiredPermissions: ['repo'],
          }),
        });
      const deniedMissing = await exchange('run-1');
      const deniedOtherRun = await exchange('run-other');
      const deniedOtherTenant = await exchange('run-1', 'tenant-other');
      const results = [
        deniedMissing,
        deniedOtherRun,
        deniedOtherTenant,
      ];
      expect(results.map(result => result.status)).toEqual([404, 404, 404]);
      const bodies = await Promise.all(results.map(result => result.json()));
      expect(bodies[0]).toEqual({
        status: 'denied',
        reason: 'connection_unavailable',
      });
      expect(new Set(bodies.map(body => JSON.stringify(body))).size).toBe(1);
      expect(JSON.stringify(bodies)).not.toContain('providerInstanceId');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error =>
        error ? reject(error) : resolve(),
      ));
    }
  });
});
