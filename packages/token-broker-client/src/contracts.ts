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
  ConnectionListResult,
  ConnectionUnavailableResult,
  CredentialIntent,
  CredentialLease,
  PrincipalRef,
  RevocationResult,
  TenantRef,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';

/** Consumer-safe, non-secret connection binding metadata. */
export interface ConnectionBindingMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status:
    | 'connected'
    | 'insufficient_permission'
    | 'expired'
    | 'revoked'
    | 'reconnect_required';
}

/** Closed JSON protocol-v1 lease accepted only at the client transport boundary. */
export interface TokenBrokerWireLease {
  readonly protocolVersion: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: string[];
}

/** Public, secret-free OAuth provider metadata accepted by the authorization builder. */
export interface PublicOAuth2ProviderInstanceConfig {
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
}

/** Portable credential acquisition implemented by local and external brokers. */
export interface ExternalSecretResolver {
  resolve(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/** External broker connection-binding operations for lookup and reauthentication. */
export interface ConnectionBindingPort {
  lookupConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionIds: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ConnectionBindingMetadata | ConnectionUnavailableResult>;

  verifyReauth(
    input: {
      readonly runId: string;
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
      readonly consentRef: string;
      readonly providerInstanceId: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly outcome:
      | 'verified'
      | 'not_completed'
      | 'access_revoked'
      | 'account_mismatch';
  }>;
}

/** External broker self-service connection-management operations. */
export interface ConnectionManagementPort {
  listConnections(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
    },
    signal: AbortSignal,
  ): Promise<ConnectionListResult>;

  revokeConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
    },
    signal: AbortSignal,
  ): Promise<RevocationResult>;
}

/** Optional external-consent URL capability. */
export interface ExternalConsentPort {
  createAuthorizationUrl(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly providerInstanceId: string;
      readonly postConnectRedirectUri?: string;
    },
    signal: AbortSignal,
  ): Promise<
    | {
        readonly status: 'external_consent';
        readonly authorizationUrl: string;
      }
    | {
        readonly status: 'unsupported';
        readonly reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE';
      }
  >;
}

/** Versioned local or external broker capability bundle. */
export interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}
