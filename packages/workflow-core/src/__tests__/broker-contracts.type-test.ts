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
import type {
  CapabilityGateway,
} from '../governance/capability-contracts.js';
import {
  createSecretEnvelope,
  type CredentialLease,
  type CustodyMode,
  type ExternalBrokerBundleV1,
  type ExternalSecretResolver,
  type KeyContext,
  type SecretEnvelope,
  type TokenBroker,
  type TokenBrokerWireLease,
} from '../governance/broker-contracts.js';
import { createTenantRef } from '../identity/contracts.js';

declare const wireLease: TokenBrokerWireLease;
declare const envelope: SecretEnvelope;
declare const gateway: CapabilityGateway;

declare function executeCredentialLease(
  gatewayPort: CapabilityGateway,
  lease: CredentialLease,
): Promise<void>;
declare function fetchWithEnvelope<T>(
  envelopeValue: SecretEnvelope,
  request: {
    readonly url: string;
    readonly init: RequestInit;
  },
): Promise<T>;

const request = {
  url: 'https://api.github.example',
  init: {
    method: 'GET',
  },
};

// @ts-expect-error raw wire DTO cannot be a runtime credential lease.
const lease: CredentialLease = wireLease;

// @ts-expect-error raw wire DTO must be rehydrated before gateway use.
void executeCredentialLease(gateway, wireLease);

// @ts-expect-error raw wire DTO cannot become an envelope.
void fetchWithEnvelope(wireLease, request);

// @ts-expect-error SecretEnvelope has no public accessToken property.
void envelope.accessToken;

// @ts-expect-error legacy custody spelling is not accepted.
const legacyMode: CustodyMode = 'ephemeral';

// @ts-expect-error a partial key context is invalid.
const partialContext: KeyContext = {
  tenantId: 'tenant-p0',
  purpose: 'provider-credential',
};

const fullContext = {
  tenantRef: createTenantRef('tenant-p0'),
  tenantId: 'tenant-p0',
  connectionId: 'connection-p0-github',
  principalKind: 'user',
  principalId: 'user:default/alice',
  providerInstanceId: 'github-enterprise',
  purpose: 'oauth-pkce-verifier',
  generation: 1,
} satisfies KeyContext;

const hydratedEnvelope = createSecretEnvelope(
  'lease-p0-positive',
  'https://api.github.example',
  new Date('2030-01-01T00:05:00.000Z'),
);
const hydratedLease = {
  status: 'granted',
  credential: hydratedEnvelope,
  expiresAt: hydratedEnvelope.expiresAt,
} satisfies CredentialLease;

const externalAcquire = {
  acquire: async () => ({
    status: 'denied',
    reason: 'binding_mismatch',
  }),
  resolve: async () => ({
    status: 'denied',
    reason: 'binding_mismatch',
  }),
} satisfies TokenBroker & ExternalSecretResolver;

const externalBundle = {
  protocolVersion: 1,
  acquire: externalAcquire,
} satisfies ExternalBrokerBundleV1;

const modes = [
  'kms-envelope-custody',
  'external-broker',
  'ephemeral-interactive',
] satisfies readonly CustodyMode[];

const accessLossLeases = [
  {
    status: 'access_lost',
    reason: 'refresh_rejected',
    connectionId: 'connection-p2',
  },
  {
    status: 'access_lost',
    reason: 'grant_revoked',
    connectionId: 'connection-p2',
  },
  {
    status: 'access_lost',
    reason: 'consent_expired',
    connectionId: 'connection-p2',
  },
  {
    status: 'access_lost',
    reason: 'provider_account_mismatch',
    connectionId: 'connection-p2',
  },
] satisfies readonly CredentialLease[];

void fullContext;
void lease;
void partialContext;
void legacyMode;
void hydratedLease;
void externalBundle;
void modes;
void accessLossLeases;
