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
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import type {
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '../provider-instance/config.js';

/** Connector revision pin protecting an OAuth callback flow. */
export interface OAuthRevisionPin {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly requestedScopes: readonly string[];
  readonly callbackNonce: string;
  readonly expiresAt: Date;
  readonly providerAccountId?: string;
}

/** Callback-time live permission reverification port. */
export type PermissionsReverifier = (
  tenantRef: TenantRef,
  principal: PrincipalRef,
  connectorId: string,
) => Promise<boolean>;

/** Broker-internal OAuth callback input containing secret callback material. */
export interface OAuthCallbackCustodyInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstance: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly callbackNonce: string;
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly requestedScopes: readonly string[];
  readonly expectedProviderAccountId?: string;
}

/** Secret-free receipt issued after successful callback custody exchange. */
export interface OAuthCallbackCustodyReceipt {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly generation: number;
  readonly grantedScopes: readonly string[];
}

/** Closed denied result for expired or mismatched callback custody. */
export type OAuthCallbackCustodyDenial = {
  readonly status: 'denied';
  readonly reason: 'oauth_callback_denied' | 'oauth_callback_expired';
};
