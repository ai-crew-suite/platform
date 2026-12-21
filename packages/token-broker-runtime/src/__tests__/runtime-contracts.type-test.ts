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
  CredentialIntent,
  CredentialLease,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
// @ts-expect-error The removed P0 exchange seam is not runtime-owned.
import type { CredentialExchangeAdapter } from '../index.js';
import type {
  BrokerOAuth2ProviderInstanceConfig,
  AuthorizationCodeExchangeRequest,
  BrokerRuntimeOptions,
  CredentialEnvelopeV1,
  CredentialEncryptionInput,
  KeyContext,
  PublicOAuth2ProviderInstanceProjection,
  KeyProtectionProvider,
  KeyReference,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '../index.js';

const completeContext: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'user',
  principalId: 'user:alice',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
};
void completeContext;

// @ts-expect-error All seven canonical context fields are required.
const incompleteContext: KeyContext = {
  tenantId: 'tenant-a',
  purpose: 'provider-credential',
};
void incompleteContext;

const aliasContext: KeyContext = {
  tenantId: 'tenant-a',
  connectionId: 'connection-1',
  principalKind: 'user',
  principalId: 'user:alice',
  providerInstanceId: 'provider-1',
  purpose: 'provider-credential',
  generation: 1,
  // @ts-expect-error The legacy tenant alias is rejected.
  tenantRef: 'tenant-a',
};
void aliasContext;

declare const publicConfig: PublicOAuth2ProviderInstanceProjection;
declare const brokerConfig: BrokerOAuth2ProviderInstanceConfig;

const exactPublic: PublicOAuth2ProviderInstanceProjection = {
  ...publicConfig,
  // @ts-expect-error Public authorization metadata rejects token endpoints.
  tokenUrl: brokerConfig.tokenUrl,
};
void exactPublic;

// @ts-expect-error A broker declaration is distinct from public metadata.
const publicFromBroker: PublicOAuth2ProviderInstanceProjection = brokerConfig;
void publicFromBroker;

// @ts-expect-error Public metadata does not satisfy broker-only requirements.
const brokerFromPublic: BrokerOAuth2ProviderInstanceConfig = publicConfig;
void brokerFromPublic;

declare const unresolvedOAuth: BrokerOAuth2ProviderInstanceConfig;
declare const resolvedOAuth: ResolvedBrokerOAuth2ProviderInstanceConfig;
declare const resolvedExchange: AuthorizationCodeExchangeRequest;
const exchangeIdentity: AuthorizationCodeExchangeRequest = {
  ...resolvedExchange,
  providerInstance: resolvedOAuth,
};
void exchangeIdentity;

const unresolvedExchange: AuthorizationCodeExchangeRequest = {
  ...resolvedExchange,
  // @ts-expect-error Provider operations require registry-resolved OAuth config.
  providerInstance: unresolvedOAuth,
};
void unresolvedExchange;

const publicExchange: AuthorizationCodeExchangeRequest = {
  ...resolvedExchange,
  // @ts-expect-error Public authorization metadata cannot enter broker lifecycle calls.
  providerInstance: publicConfig,
};
void publicExchange;

const rawSecretConfig: BrokerOAuth2ProviderInstanceConfig = {
  ...unresolvedOAuth,
  // @ts-expect-error Raw client secrets are not broker config fields.
  clientSecret: 'raw-secret',
};
void rawSecretConfig;

const badServiceGrant: BrokerOAuth2ProviderInstanceConfig = {
  ...unresolvedOAuth,
  serviceCredential: {
    // @ts-expect-error Service credentials support only client_credentials.
    grantType: 'password',
    providerAccountId: 'service-account',
  },
};
void badServiceGrant;

const badDiscoveryKeys: BrokerOAuth2ProviderInstanceConfig = {
  ...unresolvedOAuth,
  accountDiscovery: {
    mode: 'none',
    // @ts-expect-error The none discovery variant has exactly one key.
    url: 'https://api.test/me',
  },
};
void badDiscoveryKeys;

declare function createRuntime(options: BrokerRuntimeOptions): void;
// @ts-expect-error Runtime composition requires every injected port.
createRuntime({});

export type RemovedExchangeAdapter = CredentialExchangeAdapter;

const encryptionWithOverride: CredentialEncryptionInput = {
  payload: {
    accessToken: 'token',
    tokenType: 'Bearer',
    providerAccountId: 'account-1',
    issuedAt: new Date(),
    expiresAt: new Date(),
    grantedScopes: ['read'],
  },
  tenantRef: createTenantRef('tenant-a'),
  connectionId: 'connection-1',
  principal: { kind: 'user', entityRef: 'user:alice' },
  providerInstanceId: 'provider-1',
  generation: 1,
  // @ts-expect-error Production encryption rejects caller-selected DEK material.
  plaintextDek: new Uint8Array(32),
};
void encryptionWithOverride;

const tenantRef = createTenantRef('tenant-a');
const generationFromCaller: CredentialIntent = {
  runId: 'run-1',
  operationKey: 'operation-1',
  attempt: 1,
  tenantRef,
  principal: { kind: 'user', entityRef: 'user:alice' },
  capabilityId: 'test.read',
  standing: 'user',
  destination: {
    providerInstanceId: 'provider-1',
    origin: 'https://api.test',
  },
  requiredPermissions: ['read'],
  // @ts-expect-error Workflow callers cannot select a persisted generation.
  generation: 8,
};
void generationFromCaller;

declare const rawGrant: {
  readonly accessToken: string;
  readonly tokenType: string;
};
// @ts-expect-error Raw provider material is not a public credential lease.
const rawLease: CredentialLease = rawGrant;
void rawLease;

const legacyReference: KeyReference = {
  kekId: 'kek-1',
  kekVersion: 'v1',
  kekProvider: 'aws-kms',
  kekWrapAlgorithm: 'KMS-MANAGED',
  wrappedDek: 'AQ',
};
void legacyReference;

const forbiddenEnvelope: CredentialEnvelopeV1 = {
  envelopeVersion: 1,
  kekProvider: 'aws-kms',
  kekId: 'kek-1',
  kekVersion: 'v1',
  kekWrapAlgorithm: 'KMS-MANAGED',
  wrappedDek: 'AQ',
  payloadAlgorithm: 'AES-256-GCM',
  payloadIv: 'AAAAAAAAAAAAAAAA',
  payloadAuthTag: 'AAAAAAAAAAAAAAAAAAAAAA',
  payloadCiphertext: 'AQ',
  // @ts-expect-error Envelope v1 rejects caller extension fields.
  custom: true,
};
void forbiddenEnvelope;

const wrongAlgorithm: KeyReference = {
  kekId: 'kek-1',
  kekVersion: 'v1',
  kekProvider: 'aws-kms',
  // @ts-expect-error Legacy provider algorithm aliases are closed out.
  kekWrapAlgorithm: 'AWS-KMS-SYMMETRIC-DEFAULT',
  wrappedDek: 'AQ',
};
void wrongAlgorithm;

const obsoleteProvider: KeyProtectionProvider = {
  providerId: 'obsolete',
  // @ts-expect-error The obsolete provider vocabulary is no longer accepted.
  generateDataKey: async () => {
    throw new Error('obsolete');
  },
};
void obsoleteProvider;
