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
import type { PublicOAuth2ProviderInstanceConfig } from './contracts.js';
import { TokenBrokerClientError } from './errors.js';
import {
  exactRecord,
  hasControlCharacter,
  parseSafeHttpUrl,
  stringArray,
  stringValue,
  utf8Length,
} from './validation.js';

const CONFIG_KEYS = [
  'providerInstanceId',
  'displayName',
  'dialectId',
  'clientId',
  'authorizationUrl',
  'issuer',
  'redirectUri',
  'defaultScopes',
  'allowedScopes',
  'pkceMethod',
];

function invalidConfig(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_OAUTH_CONFIG_INVALID');
}

function uniqueScopes(scopes: readonly string[]): boolean {
  return scopes.length > 0 &&
    scopes.length <= 64 &&
    scopes.every(scope =>
      scope.length > 0 &&
      scope === scope.trim() &&
      utf8Length(scope) <= 256 &&
      !hasControlCharacter(scope)
    ) &&
    new Set(scopes).size === scopes.length;
}

function parseConfig(
  value: unknown,
): PublicOAuth2ProviderInstanceConfig | undefined {
  const record = exactRecord(value, CONFIG_KEYS);
  if (!record || record['pkceMethod'] !== 'S256') return undefined;
  const providerInstanceId = stringValue(record['providerInstanceId']);
  const displayName = stringValue(record['displayName']);
  const dialectId = stringValue(record['dialectId']);
  const clientId = stringValue(record['clientId']);
  const authorizationUrl = stringValue(record['authorizationUrl']);
  const issuer = stringValue(record['issuer']);
  const redirectUri = stringValue(record['redirectUri']);
  const defaultScopes = stringArray(record['defaultScopes']);
  const allowedScopes = stringArray(record['allowedScopes']);
  if (
    !providerInstanceId?.trim() ||
    !displayName?.trim() ||
    !dialectId?.trim() ||
    !clientId?.trim() ||
    !authorizationUrl ||
    !issuer ||
    !redirectUri ||
    !defaultScopes ||
    !allowedScopes ||
    !uniqueScopes(defaultScopes) ||
    !uniqueScopes(allowedScopes) ||
    !parseSafeHttpUrl(authorizationUrl, true, false) ||
    !parseSafeHttpUrl(issuer, true, false) ||
    !parseSafeHttpUrl(redirectUri, true, false)
  ) {
    return undefined;
  }
  return Object.freeze({
    providerInstanceId,
    displayName,
    dialectId,
    clientId,
    authorizationUrl,
    issuer,
    redirectUri,
    defaultScopes: Object.freeze([...defaultScopes]),
    allowedScopes: Object.freeze([...allowedScopes]),
    pkceMethod: 'S256',
  });
}

/** Builds deterministic protocol-generic OAuth 2.0 authorization URLs. */
export class OAuth2AuthorizationBuilder {
  private readonly config: PublicOAuth2ProviderInstanceConfig;

  public constructor(config: PublicOAuth2ProviderInstanceConfig) {
    const parsed = parseConfig(config);
    if (!parsed) throw invalidConfig();
    this.config = parsed;
  }

  /** Builds one URL with pinned redirect, S256 challenge, and allowlisted scopes. */
  public build(input: {
    readonly state: string;
    readonly codeChallenge: string;
    readonly requestedScopes?: readonly string[];
  }): URL {
    const scopes = input.requestedScopes ?? this.config.defaultScopes;
    if (
      input.state.length < 32 ||
      input.state.length > 256 ||
      !/^[A-Za-z0-9._~-]+$/u.test(input.state) ||
      !/^[A-Za-z0-9_-]{43}$/u.test(input.codeChallenge) ||
      !uniqueScopes(scopes) ||
      scopes.some(scope => !this.config.allowedScopes.includes(scope))
    ) {
      throw invalidConfig();
    }
    const endpoint = new URL(this.config.authorizationUrl);
    endpoint.searchParams.set('client_id', this.config.clientId);
    endpoint.searchParams.set('redirect_uri', this.config.redirectUri);
    endpoint.searchParams.set('response_type', 'code');
    endpoint.searchParams.set('state', input.state);
    endpoint.searchParams.set('code_challenge', input.codeChallenge);
    endpoint.searchParams.set('code_challenge_method', 'S256');
    endpoint.searchParams.set('scope', scopes.join(' '));
    return endpoint;
  }
}

/** Fails unless a persisted callback redirect exactly matches the built value. */
export function assertOAuthRedirectUriMatch(
  persisted: string,
  built: string,
): void {
  if (persisted !== built) {
    throw invalidConfig();
  }
}
