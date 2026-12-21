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
  OAuth2BrokerProvider,
  type OAuth2BrokerProviderOptions,
  type OAuth2ClientSecretRequest,
  type OAuth2ClientSecretResolver,
} from './oauth2/provider.js';
export {
  OAUTH2_DIALECTS,
  type OAuth2Dialect,
  type OAuth2DialectId,
} from './oauth2/dialects.js';
export {
  OAuth2ProviderError,
  type OAuth2ProviderErrorCode,
} from './oauth2/errors.js';
export type {
  OAuth2HttpClient,
  OAuth2HttpRequest,
  OAuth2HttpResult,
} from './oauth2/http-client.js';
export type {
  BrokerCredentialProvider,
  ProviderCredentialLease,
  ProviderGrant,
  ProviderGrantRefreshResult,
} from '@ai-crew-suite/token-broker-runtime';
