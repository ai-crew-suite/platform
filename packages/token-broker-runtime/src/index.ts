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
export {
  createBrokerRuntime,
  type BrokerRuntime,
  type BrokerRuntimeOptions,
} from './composition.js';
export {
  encryptCredentialPayload,
  decryptCredentialPayload,
  validatePayloadIv,
  type CredentialEncryptionInput,
} from './credential-encryption.js';
export {
  parseAndValidateCredentialEnvelopeV1,
  type CredentialEnvelopeV1,
  type CredentialEnvelopeValidationPolicy,
  type KekWrapAlgorithm,
  type ValidatedCredentialEnvelopeV1,
} from './credential-envelope.js';
export {
  registerKeyProtectionPolicy,
  validateCredentialEnvelopeForProvider,
} from './key-protection/key-protection-policy.js';
export { encodeCanonicalEnvelopeAad } from './canonical-envelope-aad.js';
export type { BrokerClock } from './contracts/clock.js';
export type {
  ConnectionBindingMetadata,
  ConnectionMetadata,
  ConnectionRevocationFinalizationInput,
  ConnectionRevocationFinalState,
  ConnectionStatus,
  ConnectorGenerationFenceRecord,
  CredentialRefreshLeaseRecord,
  CredentialStore,
  EncryptedCredentialRecord,
  KekReferenceEvidence,
  LifecycleConnectionCandidate,
  OAuthCallbackCustodyCommit,
  OwnedConnectionSummaryMetadata,
  PendingRevocationRetryRecord,
  RewrapCandidate,
  ServiceCredentialCustodyCommit,
  UpsertConnectionInput,
  UpsertConnectionResult,
} from './contracts/storage.js';
export type {
  KeyHealth,
  KeyHealthRequest,
  KeyContext,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from './contracts/key-protection.js';
export {
  InMemoryBrokerCredentialProviderRegistry,
  type AuthorizationCodeExchangeRequest,
  type BrokerCredentialProvider,
  type BrokerCredentialProviderRegistry,
  type BrokerExchangeContext,
  type ProviderCredentialLease,
  type ProviderGrant,
  type ProviderGrantRefreshResult,
  type RefreshCredentialRequest,
  type RevokeGrantRequest,
  type ServiceCredentialRequest,
} from './contracts/provider.js';
export {
  appendBrokerDiagnostic,
  appendKeyProtectionDiagnostic,
  connectionUnavailable,
  SanitizedBrokerError,
  type BrokerInternalDiagnostic,
  type ConnectionUnavailableResult,
} from './failures.js';
export type { AuditLogSink } from '@ai-crew-suite/workflow-core';
export type {
  BrokerAccountDiscoveryConfig,
  BrokerCustomProviderInstanceConfig,
  BrokerOAuth2ProviderInstanceConfig,
  OAuth2DialectOverrideConfig,
  OAuth2ServiceCredentialConfig,
  ProviderInstanceConfig,
  ProviderInstanceTimeoutConfig,
  PublicOAuth2ProviderInstanceProjection,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
  ResolvedProviderInstanceConfig,
} from './provider-instance/config.js';
export {
  assertProviderDispatch,
  assertRequiredScopeCeiling,
  type ProviderDispatchEvidence,
} from './provider-instance/dispatch-guards.js';
export { ProviderInstanceRegistry } from './provider-instance/registry.js';
export {
  ProviderOperationDeadline,
  type TimeoutScheduler,
} from './provider-instance/timeout.js';
export {
  UpstreamConcurrencyLimitedError,
  UpstreamRequestSemaphore,
  type UpstreamRequestPermit,
} from './provider-instance/upstream-semaphore.js';
export {
  BoundedKeyProtectionProvider,
  KmsQueueSaturatedError,
  type BoundedKeyProtectionProviderOptions,
} from './key-protection/bounded-key-protection-provider.js';
export {
  LocalNodeCryptoKeyProvider,
  type LocalNodeCryptoKeyProviderOptions,
} from './key-protection/local-node-crypto-key-provider.js';
export {
  VaultTransitKeyProtectionProvider,
  type VaultTransitKeyProtectionProviderOptions,
} from './key-protection/vault-transit-key-protection-provider.js';
export {
  TokenBrokerEngine,
  type BrokerRunBindingStore,
  type TokenBrokerEngineOptions,
} from './token-broker-engine.js';
