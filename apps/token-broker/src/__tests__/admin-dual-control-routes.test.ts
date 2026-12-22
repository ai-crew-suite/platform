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
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryBrokerCredentialProviderRegistry,
  ProviderInstanceRegistry,
  type CredentialStore,
  type KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import type { OAuthConsentFlowStore } from '@ai-crew-suite/storage-postgres';
import type { BreakGlassApprovalStore } from '@ai-crew-suite/storage-postgres/broker';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { createTokenBrokerAdminRouter } from '../admin-routes.js';
import { SingleFlightGuard } from '../single-flight.js';
import {
  classifyTokenBrokerRouteFailure,
} from '../route-errors.js';

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server =>
    new Promise<void>(resolve => server.close(() => resolve())),
  ));
});

async function failureHarness() {
  const mutations = {
    custody: 0,
    provider: 0,
    kms: 0,
    approval: 0,
  };
  const tenantRef = createTenantRef('tenant-a');
  const store: CredentialStore = {
    upsertConnection: async () => ({ connectionId: 'unused', generation: 0 }),
    getMetadata: async () => ({
      connectionId: 'connection-1',
      tenantRef,
      principal: { kind: 'user', entityRef: 'user:default/alice' },
      providerAccountId: 'account-1',
      providerInstanceId: 'provider-1',
      status: 'connected',
      generation: 1,
      grantedPermissions: ['repo'],
    }),
    getConnectionMetadataByIdentity: async () => undefined,
    commitOAuthCallbackCustody: async () => ({
      status: 'committed',
      generation: 1,
    }),
    commitServiceCredential: async () => {
      mutations.custody += 1;
      return { status: 'committed', connectionId: 'service-1', generation: 1 };
    },
    listPrincipalConnections: async () => [],
    purgeOwnedConnectionAfterRevocation: async () => {
      mutations.custody += 1;
      return 'ok';
    },
    readSecret: async () => undefined,
    compareAndSwapSecret: async () => {
      mutations.custody += 1;
      return 'ok';
    },
    setStatus: async () => {
      mutations.custody += 1;
    },
    purge: async () => {
      mutations.custody += 1;
    },
  };
  const consentStore: OAuthConsentFlowStore = {
    create: async () => undefined,
    getByConsentId: async () => undefined,
    claimByConsentId: async () => 'not_found',
    completeByConsentId: async () => 'flow_mismatch',
    failByConsentId: async () => 'not_found',
    get: async () => undefined,
    claim: async () => 'not_found',
    complete: async () => 'flow_mismatch',
    fail: async () => 'not_found',
  };
  const keyProvider: KeyProtectionProvider = {
    providerId: 'test-kms',
    wrapKey: async () => {
      mutations.kms += 1;
      throw new Error('must not run');
    },
    unwrapKey: async () => {
      mutations.kms += 1;
      throw new Error('must not run');
    },
    rewrapKey: async () => {
      mutations.kms += 1;
      throw new Error('must not run');
    },
    getKeyHealth: async () => {
      mutations.kms += 1;
      throw new Error('must not run');
    },
  };
  const approvalStore: BreakGlassApprovalStore = {
    lookupFresh: async () => undefined,
    consume: async () => {
      mutations.approval += 1;
      return 'consumed';
    },
  };
  const app = express();
  app.use('/admin', createTokenBrokerAdminRouter({
    policy: {
      maximumConcurrentOperations: 4,
      rateLimitMaximum: 20,
      rateLimitWindowMs: 60_000,
      rewrapBatchSize: 10,
      offboardMaximumConnections: 10,
      sweepBatchSize: 10,
      idleSweepMaximumAgeDays: 90,
      pitrRetentionDays: 30,
      ticketRefPattern: /^INC-\d+$/u,
    },
    authenticateOperator: async () => ({
      operatorId: 'operator-1',
      authMethod: 'mtls',
      proofRef: 'proof-1',
    }),
    approvalVerifier: {
      verify: async () => ({
        approvalId: 'approval-1',
        operatorId: 'operator-1',
        approverOperatorId: 'approver-1',
        authMethod: 'mtls',
        actionDigest: 'a'.repeat(64),
        issuedAtUtc: '2026-01-01T00:00:00.000Z',
        expiresAtUtc: '2026-01-01T00:05:00.000Z',
        nonce: 'nonce-1',
      }),
    },
    approvalStore,
    credentialStore: store,
    oauthConsentFlowStore: consentStore,
    keyProtectionProvider: keyProvider,
    providers: new InMemoryBrokerCredentialProviderRegistry([]),
    providerInstances: new ProviderInstanceRegistry([]),
    auditLogSink: {
      append: async () => {
        throw new Error('audit canary');
      },
    },
    auditHmac: {
      key: Uint8Array.from({ length: 32 }, () => 2),
      keyVersion: 'test-v1',
    },
    clock: { now: () => new Date('2026-01-01T00:01:00.000Z') },
    singleFlight: new SingleFlightGuard(),
  }));
  app.use((error: unknown, _request: express.Request,
    response: express.Response, _next: express.NextFunction) => {
    const failure = classifyTokenBrokerRouteFailure(error);
    response.status(failure.status).json(failure.body);
  });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected listener');
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    mutations,
  };
}

const sharedEvidence = {
  reason: 'Validate P8 fail-closed audit',
  ticketRef: 'INC-123',
  approverOperatorId: 'approver-1',
  approvalArtifact: 'signed-artifact',
};

const routes = [
  {
    path: '/credentials/revoke',
    body: { ...sharedEvidence, tenantRef: 'tenant-a', connectionId: 'connection-1' },
  },
  {
    path: '/credentials/rewrap',
    body: {
      ...sharedEvidence,
      tenantRef: 'tenant-a',
      activeKekId: 'kek-1',
      activeKekVersion: 'v2',
      batchSize: 1,
    },
  },
  {
    path: '/credentials/service',
    body: {
      ...sharedEvidence,
      tenantRef: 'tenant-a',
      principalId: 'service-1',
      providerInstanceId: 'provider-1',
      destinationOrigin: 'https://api.example',
      requiredScopes: ['repo'],
    },
  },
  {
    path: '/principals/user%3Adefault%2Falice/offboard',
    body: { ...sharedEvidence, tenantRef: 'tenant-a' },
  },
  {
    path: '/credentials/sweep-idle',
    body: { ...sharedEvidence, tenantRef: 'tenant-a', batchSize: 1 },
  },
];

describe('admin dual-control routes', () => {
  for (const candidate of routes) {
    it(`fails closed before mutation on ${candidate.path}`, async () => {
      const harness = await failureHarness();
      const response = await fetch(`${harness.origin}/admin${candidate.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(candidate.body),
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        code: 'AUDIT_INTAKE_UNAVAILABLE',
      });
      expect(harness.mutations).toEqual({
        custody: 0,
        provider: 0,
        kms: 0,
        approval: 0,
      });
    });
  }
});
