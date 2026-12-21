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
  type CredentialEncryptionInput,
} from './credential-encryption.js';
export type { BrokerClock } from './contracts/clock.js';
export type {
  ConnectionBindingMetadata,
  ConnectionMetadata,
  ConnectionStatus,
  ConnectorGenerationFenceRecord,
  CredentialRefreshLeaseRecord,
  CredentialStore,
  EncryptedCredentialRecord,
} from './contracts/storage.js';
export type {
  KeyContext,
  KeyProtectionProvider,
  WrappedKey,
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
  connectionUnavailable,
  SanitizedBrokerError,
  type BrokerInternalDiagnostic,
  type ConnectionUnavailableResult,
} from './failures.js';
export type {
  BrokerAccountDiscoveryConfig,
  BrokerCustomProviderInstanceConfig,
  BrokerOAuth2ProviderInstanceConfig,
  ProviderInstanceConfig,
  ProviderInstanceTimeoutConfig,
  PublicOAuth2ProviderInstanceProjection,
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
  LocalNodeCryptoKeyProvider,
  type LocalNodeCryptoKeyProviderOptions,
} from './key-protection/local-node-crypto-key-provider.js';
export {
  TokenBrokerEngine,
  type BrokerRunBindingStore,
  type TokenBrokerEngineOptions,
} from './token-broker-engine.js';
