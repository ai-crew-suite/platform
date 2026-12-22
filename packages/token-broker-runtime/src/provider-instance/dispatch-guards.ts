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
import type { ResolvedProviderInstanceConfig } from './config.js';

/** Trusted evidence checked immediately before an upstream dispatch. */
export interface ProviderDispatchEvidence {
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
  readonly upstreamEndpoint?: string;
  readonly issuer?: string;
  readonly cloudAccountId?: string;
  readonly region?: string;
  readonly accountDiscoveryUrl?: string;
  readonly kmsEndpoint?: string;
  readonly secretManagerEndpoint?: string;
}

function ensure(condition: boolean, code: string): asserts condition {
  if (!condition) {
    throw new TypeError(code);
  }
}

/** Validates exact scope uniqueness and the configured scope ceiling. */
export function assertRequiredScopeCeiling(
  config: ResolvedProviderInstanceConfig,
  requiredScopes: readonly string[],
): void {
  ensure(requiredScopes.length > 0, 'TOKEN_BROKER_SCOPES_REQUIRED');
  ensure(new Set(requiredScopes).size === requiredScopes.length,
    'TOKEN_BROKER_SCOPES_DUPLICATE');
  ensure(requiredScopes.every(scope => scope.trim().length > 0),
    'TOKEN_BROKER_SCOPE_INVALID');
  ensure(config.configKind === 'broker-oauth2',
    'TOKEN_BROKER_SERVICE_SCOPE_CONFIG_UNAVAILABLE');
  ensure(requiredScopes.every(scope => config.allowedScopes.includes(scope)),
    'TOKEN_BROKER_SCOPE_NOT_ALLOWED');
}

/** Revalidates all frozen endpoint, scope, issuer, account, and region pins. */
export function assertProviderDispatch(
  config: ResolvedProviderInstanceConfig,
  evidence: ProviderDispatchEvidence,
): void {
  ensure(
    config.allowedApiOrigins.includes(evidence.destinationOrigin),
    'TOKEN_BROKER_DESTINATION_NOT_ALLOWED',
  );
  assertRequiredScopeCeiling(config, evidence.requiredScopes);
  if (evidence.upstreamEndpoint !== undefined &&
      config.configKind === 'broker-oauth2') {
    const permitted = [
      config.tokenUrl,
      config.revocationUrl,
      config.jwksUrl,
      config.accountDiscovery?.mode === 'oidc-userinfo' ||
        config.accountDiscovery?.mode === 'json-endpoint'
        ? config.accountDiscovery.url
        : undefined,
    ].includes(evidence.upstreamEndpoint);
    ensure(permitted, 'TOKEN_BROKER_ENDPOINT_MISMATCH');
  }
  if (config.approvedIssuers !== undefined) {
    ensure(
      evidence.issuer !== undefined &&
        config.approvedIssuers.includes(evidence.issuer),
      'TOKEN_BROKER_ISSUER_MISMATCH',
    );
  }
  if (config.cloudAccountScope !== undefined) {
    ensure(
      evidence.cloudAccountId === config.cloudAccountScope,
      'TOKEN_BROKER_ACCOUNT_SCOPE_MISMATCH',
    );
  }
  if (config.allowedRegions !== undefined) {
    ensure(
      evidence.region !== undefined && config.allowedRegions.includes(evidence.region),
      'TOKEN_BROKER_REGION_MISMATCH',
    );
  }
  if (
    config.configKind === 'broker-oauth2' &&
    config.accountDiscovery &&
    evidence.accountDiscoveryUrl !== undefined
  ) {
    ensure(
      config.accountDiscovery.mode !== 'none' &&
        config.accountDiscovery.mode !== 'id-token-claims' &&
        evidence.accountDiscoveryUrl === config.accountDiscovery.url,
      'TOKEN_BROKER_ACCOUNT_ENDPOINT_MISMATCH',
    );
  }
  if (config.pinnedKmsEndpoint !== undefined &&
      evidence.kmsEndpoint !== undefined) {
    ensure(
      evidence.kmsEndpoint === config.pinnedKmsEndpoint,
      'TOKEN_BROKER_KMS_ENDPOINT_MISMATCH',
    );
  }
  if (config.pinnedSecretManagerEndpoint !== undefined &&
      evidence.secretManagerEndpoint !== undefined) {
    ensure(
      evidence.secretManagerEndpoint === config.pinnedSecretManagerEndpoint,
      'TOKEN_BROKER_SECRET_MANAGER_ENDPOINT_MISMATCH',
    );
  }
}
