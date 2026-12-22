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
  consumeSecretEnvelope,
  createSecretEnvelope,
  type ConnectionListResult,
  type ConnectionSummary,
  type ConnectionUnavailableResult,
  type CredentialIntent,
  type CredentialLease,
  type OAuthCallbackExchangeResult,
  type RevocationResult,
  type SecretEnvelope,
  type SecretEnvelopeSecret,
  type SecretEnvelopeSecretProjection,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
export {
  ConnectionBindingClient,
} from './connection-binding-client.js';
export {
  ConnectionManagementClient,
} from './connection-management-client.js';
export type {
  ConnectionBindingPort,
  ConnectionManagementPort,
  ExternalBrokerBundleV1,
  ExternalConsentPort,
  ExternalSecretResolver,
  PublicOAuth2ProviderInstanceConfig,
  TokenBrokerWireLease,
} from './contracts.js';
export {
  HttpTokenBrokerClient,
  type TokenBrokerClientConfig,
} from './http-token-broker-client.js';
export {
  rehydrateCredentialLease,
} from './lease-rehydration.js';
export {
  OAuthCallbackExchangeClient,
  type OAuthCallbackExchangeRequest,
} from './oauth-callback-exchange-client.js';
export {
  validateOAuthCallbackParameters,
  type OAuthCallbackParameters,
} from './oauth-callback-validation.js';
export {
  OAuth2AuthorizationBuilder,
  assertOAuthRedirectUriMatch,
} from './oauth2-authorization-builder.js';
export {
  externalBrokerBundleMetadata,
  registerExternalBrokerBundle,
  validateExternalBrokerBundle,
  type ExternalBrokerBundleMetadataResultV1,
  type ExternalBrokerBundleMetadataV1,
  type ExternalBrokerBundleValidationResultV1,
  type ExternalBrokerDiagnosticCode,
  type ExternalBrokerStartupDiagnosticV1,
  type ExternalBrokerWorkloadIdentityV1,
} from './external-broker-registration.js';
export {
  ExternalJsonHttpClient,
  ExternalJsonHttpError,
  HardenedHttpClient,
  type ExternalDnsResolutionPolicy,
  type ExternalJsonHttpClientConfig,
  type ExternalJsonHttpErrorCode,
  type ExternalJsonHttpRequest,
  type ExternalJsonHttpResponse,
  type ExternalResolvedAddressPolicy,
  type HardenedHttpClientConfig,
  type HardenedJsonRequest,
  type HardenedJsonResponse,
  type TokenBrokerP1Route,
} from './outbound-http.js';
export {
  TokenBrokerClientError,
  type TokenBrokerClientErrorCode,
} from './errors.js';
