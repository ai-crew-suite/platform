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

/**
 * P11 removal owner: compatibility-only exports. Runtime and provider
 * ownership must not be added to this entrypoint after Phase P11.
 */
export {
  LocalNodeCryptoKeyProvider,
  TokenBrokerEngine,
  createBrokerRuntime,
  ProviderInstanceRegistry,
  InMemoryBrokerCredentialProviderRegistry,
  type BrokerRuntime,
  type BrokerRuntimeOptions,
  type ConnectionBindingMetadata,
  type ConnectionMetadata,
  type ConnectionStatus,
  type CredentialStore,
  type EncryptedCredentialRecord,
  type KeyContext,
  type KeyProtectionProvider,
  type KeyReference,
  type TokenBrokerEngineOptions,
} from '@ai-crew-suite/token-broker-runtime';
export {
  AtlassianCredentialExchangeAdapter,
  GitHubCredentialExchangeAdapter,
  OAuthRevisionPinStore,
  type ExchangedCredential,
  type OAuthAdapterOptions,
  type OAuthRevisionPin,
  type PermissionsReverifier,
} from '@ai-crew-suite/token-broker-providers';
