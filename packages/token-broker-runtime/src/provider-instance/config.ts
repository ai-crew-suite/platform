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

/** Timeout policy frozen for one provider instance. */
export interface ProviderInstanceTimeoutConfig {
  readonly requestTimeoutMs: number;
  readonly totalOperationTimeoutMs: number;
}

/** Exact account-discovery destination and extraction declaration. */
export interface BrokerAccountDiscoveryConfig {
  readonly endpoint: string;
  readonly apiOrigin: string;
  readonly accountIdPath: readonly string[];
}

/** Explicit broker-only OAuth provider-instance configuration. */
export interface BrokerOAuth2ProviderInstanceConfig {
  readonly configKind: 'broker-oauth2';
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly dialectId: string;
  readonly providerType: string;
  readonly clientId: string;
  readonly authorizationUrl: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly tokenUrl: string;
  readonly revocationUrl?: string;
  readonly jwksUrl?: string;
  readonly accountDiscovery?: BrokerAccountDiscoveryConfig;
  readonly clientSecretRef: string;
  readonly defaultScopes: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly allowedApiOrigins: readonly string[];
  readonly pkceMethod: 'S256';
  readonly requestTimeoutMs?: number;
  readonly totalOperationTimeoutMs?: number;
  readonly maxConcurrentUpstreamRequests?: number;
  readonly approvedIssuers?: readonly string[];
  readonly cloudAccountScope?: string;
  readonly allowedRegions?: readonly string[];
  readonly pinnedKmsEndpoint?: string;
  readonly pinnedSecretManagerEndpoint?: string;
}

/** Broker-only configuration for a non-OAuth provider implementation. */
export interface BrokerCustomProviderInstanceConfig {
  readonly configKind: 'broker-custom';
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly providerType: string;
  readonly allowedApiOrigins: readonly string[];
  readonly requestTimeoutMs?: number;
  readonly totalOperationTimeoutMs?: number;
  readonly maxConcurrentUpstreamRequests?: number;
  readonly approvedIssuers?: readonly string[];
  readonly cloudAccountScope?: string;
  readonly allowedRegions?: readonly string[];
  readonly pinnedKmsEndpoint?: string;
  readonly pinnedSecretManagerEndpoint?: string;
}

/** Closed union accepted by the broker provider-instance registry. */
export type ProviderInstanceConfig =
  | BrokerOAuth2ProviderInstanceConfig
  | BrokerCustomProviderInstanceConfig;

/** Frozen projection matching the P1 public authorization catalog exactly. */
export interface PublicOAuth2ProviderInstanceProjection {
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly dialectId: string;
  readonly clientId: string;
  readonly authorizationUrl: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly defaultScopes: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly pkceMethod: 'S256';
  readonly configKind?: never;
  readonly tokenUrl?: never;
  readonly clientSecretRef?: never;
  readonly allowedApiOrigins?: never;
  readonly requestTimeoutMs?: never;
  readonly pinnedKmsEndpoint?: never;
  readonly pinnedSecretManagerEndpoint?: never;
}

/** Required runtime policy values after registry defaults have been applied. */
export type ResolvedProviderInstanceConfig =
  | (BrokerOAuth2ProviderInstanceConfig & ProviderInstanceTimeoutConfig & {
      readonly maxConcurrentUpstreamRequests: number;
    })
  | (BrokerCustomProviderInstanceConfig & ProviderInstanceTimeoutConfig & {
      readonly maxConcurrentUpstreamRequests: number;
    });
