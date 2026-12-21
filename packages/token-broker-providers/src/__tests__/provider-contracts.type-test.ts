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
  AuthorizationCodeExchangeRequest,
  BrokerCredentialProvider,
  ProviderGrantRefreshResult,
  ProviderInstanceRegistry,
  PublicOAuth2ProviderInstanceProjection,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuth2BrokerProvider,
  OAuth2BrokerProviderOptions,
  OAuth2ClientSecretResolver,
  OAuth2Dialect,
  OAuth2DialectId,
} from '../index.js';
// @ts-expect-error Vendor-specific provider classes are not exported.
import type { GitHubCredentialExchangeAdapter } from '../index.js';
// @ts-expect-error Legacy compatibility stores are not exported.
import type { OAuthRevisionPinStore } from '../index.js';

export type RemovedGitHubProvider = GitHubCredentialExchangeAdapter;
export type RemovedRevisionPinStore = OAuthRevisionPinStore;

declare const registry: ProviderInstanceRegistry;
declare const secrets: OAuth2ClientSecretResolver;
declare const provider: OAuth2BrokerProvider;
declare const publicConfig: PublicOAuth2ProviderInstanceProjection;
declare const exchange: AuthorizationCodeExchangeRequest;

const options = {
  providerInstances: registry,
  clientSecrets: secrets,
} satisfies OAuth2BrokerProviderOptions;
void options;

const rawSecretOptions: OAuth2BrokerProviderOptions = {
  providerInstances: registry,
  clientSecrets: secrets,
  // @ts-expect-error Raw client secrets are not provider options.
  clientSecret: 'secret',
};
void rawSecretOptions;

const wrongRegistry: OAuth2BrokerProviderOptions = {
  // @ts-expect-error The provider accepts only a ProviderInstanceRegistry.
  providerInstances: {},
  clientSecrets: secrets,
};
void wrongRegistry;

const publicExchange: AuthorizationCodeExchangeRequest = {
  ...exchange,
  // @ts-expect-error Public authorization metadata cannot enter broker calls.
  providerInstance: publicConfig,
};
void publicExchange;

// @ts-expect-error Dialect identifiers are a closed union.
const invalidDialect: OAuth2DialectId = 'github';
void invalidDialect;

declare const dialect: OAuth2Dialect;
const unknownDialectKey: OAuth2Dialect = {
  ...dialect,
  // @ts-expect-error Dialect descriptors reject unknown fields.
  vendorClass: 'github',
};
void unknownDialectKey;

const invalidPaths: OAuth2Dialect = {
  ...dialect,
  tokenPaths: {
    ...dialect.tokenPaths,
    // @ts-expect-error Token extraction paths reject unsupported fields.
    unsupported: ['token'],
  },
};
void invalidPaths;

const closedRefresh: ProviderGrantRefreshResult = {
  status: 'rotated',
  grant: {
    accessToken: 'token',
    tokenType: 'Bearer',
    providerAccountId: 'account',
    issuedAt: new Date(),
    expiresAt: new Date(),
    grantedScopes: [],
  },
};
void closedRefresh;

const contract: BrokerCredentialProvider = provider;
void contract;
// @ts-expect-error Runtime providers do not expose provider-private HTTP types.
const providerHttpClient = provider.httpClient;
void providerHttpClient;

