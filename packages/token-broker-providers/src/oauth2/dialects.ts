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
  OAuth2DialectOverrideConfig,
  ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import { OAuth2ProviderError } from './errors.js';

/** Closed protocol preset identifier set. */
export type OAuth2DialectId =
  | 'rfc6749-oidc'
  | 'github-oauth2'
  | 'google-oidc'
  | 'microsoft-entra-oidc'
  | 'slack-oauth2-v2'
  | 'atlassian-oauth2-3lo';

/** Declarative protocol behavior for a supported OAuth2 dialect. */
export interface OAuth2Dialect {
  readonly id: OAuth2DialectId;
  readonly tokenAuthMethod: 'basic' | 'body';
  readonly revocationAuthMethod: 'basic' | 'body' | 'none';
  readonly acceptJson: boolean;
  readonly scopeDelimiter: ' ' | ',';
  readonly refreshTokenRotation: 'required' | 'optional';
  readonly tokenPaths: {
    readonly accessToken: readonly string[];
    readonly refreshToken: readonly string[];
    readonly expiresIn: readonly string[];
    readonly scope: readonly string[];
    readonly idToken: readonly string[];
  };
  readonly accountDiscoveryDefault?:
    | 'oidc-userinfo'
    | 'id-token-claims'
    | 'json-endpoint';
}

function frozenPath(...segments: string[]): readonly string[] {
  return Object.freeze(segments);
}

function frozenDialect(input: OAuth2Dialect): OAuth2Dialect {
  return Object.freeze({
    ...input,
    tokenPaths: Object.freeze({
      accessToken: Object.freeze([...input.tokenPaths.accessToken]),
      refreshToken: Object.freeze([...input.tokenPaths.refreshToken]),
      expiresIn: Object.freeze([...input.tokenPaths.expiresIn]),
      scope: Object.freeze([...input.tokenPaths.scope]),
      idToken: Object.freeze([...input.tokenPaths.idToken]),
    }),
  });
}

const standardPaths = {
  accessToken: frozenPath('access_token'),
  refreshToken: frozenPath('refresh_token'),
  expiresIn: frozenPath('expires_in'),
  scope: frozenPath('scope'),
  idToken: frozenPath('id_token'),
};

/** Immutable built-in P5 protocol presets. */
export const OAUTH2_DIALECTS: Readonly<Record<OAuth2DialectId, OAuth2Dialect>> =
  Object.freeze({
    'rfc6749-oidc': frozenDialect({
      id: 'rfc6749-oidc',
      tokenAuthMethod: 'body',
      revocationAuthMethod: 'body',
      acceptJson: true,
      scopeDelimiter: ' ',
      refreshTokenRotation: 'optional',
      tokenPaths: standardPaths,
    }),
    'github-oauth2': frozenDialect({
      id: 'github-oauth2',
      tokenAuthMethod: 'basic',
      revocationAuthMethod: 'basic',
      acceptJson: true,
      scopeDelimiter: ',',
      refreshTokenRotation: 'optional',
      tokenPaths: standardPaths,
      accountDiscoveryDefault: 'json-endpoint',
    }),
    'google-oidc': frozenDialect({
      id: 'google-oidc',
      tokenAuthMethod: 'body',
      revocationAuthMethod: 'body',
      acceptJson: true,
      scopeDelimiter: ' ',
      refreshTokenRotation: 'optional',
      tokenPaths: standardPaths,
      accountDiscoveryDefault: 'id-token-claims',
    }),
    'microsoft-entra-oidc': frozenDialect({
      id: 'microsoft-entra-oidc',
      tokenAuthMethod: 'body',
      revocationAuthMethod: 'body',
      acceptJson: true,
      scopeDelimiter: ' ',
      refreshTokenRotation: 'optional',
      tokenPaths: standardPaths,
      accountDiscoveryDefault: 'id-token-claims',
    }),
    'slack-oauth2-v2': frozenDialect({
      id: 'slack-oauth2-v2',
      tokenAuthMethod: 'body',
      revocationAuthMethod: 'none',
      acceptJson: true,
      scopeDelimiter: ',',
      refreshTokenRotation: 'optional',
      tokenPaths: {
        accessToken: frozenPath('authed_user', 'access_token'),
        refreshToken: frozenPath('authed_user', 'refresh_token'),
        expiresIn: frozenPath('authed_user', 'expires_in'),
        scope: frozenPath('authed_user', 'scope'),
        idToken: frozenPath('id_token'),
      },
      accountDiscoveryDefault: 'json-endpoint',
    }),
    'atlassian-oauth2-3lo': frozenDialect({
      id: 'atlassian-oauth2-3lo',
      tokenAuthMethod: 'body',
      revocationAuthMethod: 'body',
      acceptJson: true,
      scopeDelimiter: ' ',
      refreshTokenRotation: 'required',
      tokenPaths: standardPaths,
      accountDiscoveryDefault: 'json-endpoint',
    }),
  });

function tokenPaths(
  base: OAuth2Dialect['tokenPaths'],
  override: OAuth2DialectOverrideConfig['tokenPaths'],
): OAuth2Dialect['tokenPaths'] {
  if (override === undefined) {
    return base;
  }
  return Object.freeze({
    accessToken: Object.freeze([...override.accessToken]),
    refreshToken: Object.freeze([...override.refreshToken]),
    expiresIn: Object.freeze([...override.expiresIn]),
    scope: Object.freeze([...override.scope]),
    idToken: Object.freeze([...override.idToken]),
  });
}

/** Finds and immutably merges one preset using bounded instance overrides. */
export function resolveOAuth2Dialect(
  config: ResolvedBrokerOAuth2ProviderInstanceConfig,
): OAuth2Dialect {
  const preset = Object.values(OAUTH2_DIALECTS).find(
    dialect => dialect.id === config.dialectId,
  );
  if (preset === undefined || config.providerType !== 'oauth2') {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  const override = config.dialectOverrides;
  if (
    preset.refreshTokenRotation === 'required' &&
    override?.refreshTokenRotation === 'optional'
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  return frozenDialect({
    ...preset,
    tokenPaths: tokenPaths(preset.tokenPaths, override?.tokenPaths),
    tokenAuthMethod: override?.tokenAuthMethod ?? preset.tokenAuthMethod,
    revocationAuthMethod:
      override?.revocationAuthMethod ?? preset.revocationAuthMethod,
    acceptJson: override?.acceptJson ?? preset.acceptJson,
    scopeDelimiter: override?.scopeDelimiter ?? preset.scopeDelimiter,
    refreshTokenRotation:
      override?.refreshTokenRotation ?? preset.refreshTokenRotation,
  });
}

/** Validates discovery-mode compatibility without vendor-specific branching. */
export function assertDialectConfiguration(
  config: ResolvedBrokerOAuth2ProviderInstanceConfig,
  dialect: OAuth2Dialect,
): void {
  const discovery = config.accountDiscovery;
  if (
    discovery !== undefined &&
    discovery.mode !== 'none' &&
    dialect.accountDiscoveryDefault !== undefined &&
    discovery.mode !== dialect.accountDiscoveryDefault
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
  if (
    dialect.accountDiscoveryDefault === 'id-token-claims' &&
    (discovery?.mode === 'id-token-claims' || discovery === undefined) &&
    config.jwksUrl === undefined
  ) {
    throw new OAuth2ProviderError('provider_configuration_error');
  }
}
