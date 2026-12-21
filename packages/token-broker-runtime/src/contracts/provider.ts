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
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  ResolvedBrokerOAuth2ProviderInstanceConfig,
  ResolvedProviderInstanceConfig,
} from '../provider-instance/config.js';

/** Broker-only grant returned by a provider lifecycle operation. */
export interface ProviderGrant {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: string;
  readonly providerAccountId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly grantedScopes: readonly string[];
}

/** Exact provider refresh outcome, including classified access loss. */
export type ProviderGrantRefreshResult =
  | { readonly status: 'rotated'; readonly grant: ProviderGrant }
  | {
      readonly status: 'access_lost';
      readonly cause:
        | 'refresh_rejected'
        | 'grant_revoked'
        | 'consent_expired'
        | 'provider_account_mismatch'
        | 'expired_no_refresh'
        | 'scopes_downgraded';
    }
  | {
      readonly status: 'insufficient_permission';
      readonly missingScopes: readonly string[];
    }
  | {
      readonly status: 'transient_failure';
      readonly retryAfterSeconds?: number;
    };

/** Broker-private secret projection used to construct a redacted envelope. */
export interface ProviderCredentialLease {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly providerAccountId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly grantedScopes: readonly string[];
}

/** Exact request for a non-user provider credential. */
export interface ServiceCredentialRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstance: ResolvedProviderInstanceConfig;
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
}

/** Exact broker-only authorization-code exchange request. */
export interface AuthorizationCodeExchangeRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstance: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly authorizationCode: string;
  readonly codeVerifier?: string;
  readonly redirectUri: string;
  readonly requestedScopes: readonly string[];
  readonly expectedProviderAccountId?: string;
}

/** Exact broker-only provider refresh request. */
export interface RefreshCredentialRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstance: ResolvedProviderInstanceConfig;
  readonly refreshToken: string;
  readonly providerAccountId: string;
  readonly requiredScopes: readonly string[];
}

/** Exact broker-only provider grant revocation request. */
export interface RevokeGrantRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstance: ResolvedProviderInstanceConfig;
  readonly accessToken: string;
  readonly connectionId: string;
}

/** Verified broker context accompanying intent-based provider exchange. */
export interface BrokerExchangeContext {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId?: string;
  readonly providerInstance: ResolvedProviderInstanceConfig;
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
}

/** Broker lifecycle port implemented by stateless provider adapters. */
export interface BrokerCredentialProvider {
  readonly providerType: string;
  readonly managesUpstreamOperations?: true;
  resolveServiceCredential?(
    input: ServiceCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;
  exchangeCode(
    input: AuthorizationCodeExchangeRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrant>;
  refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult>;
  revokeGrant(
    input: RevokeGrantRequest,
    signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'>;
  exchangeIntent(
    input: CredentialIntent,
    context: BrokerExchangeContext,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;
}

/** Exact provider-type registry with no fallback behavior. */
export interface BrokerCredentialProviderRegistry {
  resolve(providerType: string): BrokerCredentialProvider | undefined;
}

/** In-memory startup-frozen provider-type registry. */
export class InMemoryBrokerCredentialProviderRegistry
implements BrokerCredentialProviderRegistry {
  private readonly providers: Readonly<Record<string, BrokerCredentialProvider>>;

  public constructor(providers: readonly BrokerCredentialProvider[]) {
    const entries = new Map<string, BrokerCredentialProvider>();
    for (const provider of providers) {
      if (!provider.providerType.trim() || entries.has(provider.providerType)) {
        throw new TypeError('TOKEN_BROKER_PROVIDER_REGISTRY_INVALID');
      }
      entries.set(provider.providerType, provider);
    }
    this.providers = Object.freeze(Object.fromEntries(entries));
  }

  /** Resolves only the exact configured provider type. */
  public resolve(providerType: string): BrokerCredentialProvider | undefined {
    return this.providers[providerType];
  }
}
