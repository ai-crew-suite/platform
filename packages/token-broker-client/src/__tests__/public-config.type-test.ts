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
import {
  OAuth2AuthorizationBuilder,
  type PublicOAuth2ProviderInstanceConfig,
} from '../index.js';

const base = {
  providerInstanceId: 'github',
  displayName: 'GitHub',
  dialectId: 'github',
  clientId: 'client',
  authorizationUrl: 'https://github.example.test/oauth/authorize',
  issuer: 'https://github.example.test',
  redirectUri: 'https://backstage.example.test/oauth/callback',
  defaultScopes: ['repo:read'],
  allowedScopes: ['repo:read'],
  pkceMethod: 'S256',
} satisfies PublicOAuth2ProviderInstanceConfig;

// @ts-expect-error public OAuth configuration must not carry client secrets.
new OAuth2AuthorizationBuilder({ ...base, clientSecret: 'secret' });
// @ts-expect-error public OAuth configuration must not carry client secret references.
new OAuth2AuthorizationBuilder({ ...base, clientSecretRef: 'secret-ref' });
// @ts-expect-error public OAuth configuration must not carry KMS key identifiers.
new OAuth2AuthorizationBuilder({ ...base, kmsKeyId: 'key' });
// @ts-expect-error public OAuth configuration must not carry key providers.
new OAuth2AuthorizationBuilder({ ...base, keyProvider: 'local' });
// @ts-expect-error public OAuth configuration must not carry Vault resolvers.
new OAuth2AuthorizationBuilder({ ...base, vaultResolver: 'vault' });
// @ts-expect-error public OAuth configuration must not carry Vault paths.
new OAuth2AuthorizationBuilder({ ...base, vaultSecretPath: 'path' });
// @ts-expect-error token endpoints are broker-private.
new OAuth2AuthorizationBuilder({ ...base, tokenUrl: 'https://broker.test/token' });
// @ts-expect-error revocation endpoints are broker-private.
new OAuth2AuthorizationBuilder({ ...base, revocationUrl: 'https://broker.test/revoke' });
// @ts-expect-error JWKS endpoints are broker-private.
new OAuth2AuthorizationBuilder({ ...base, jwksUrl: 'https://broker.test/jwks' });
// @ts-expect-error account discovery is broker-private.
new OAuth2AuthorizationBuilder({ ...base, accountDiscovery: true });
// @ts-expect-error API origins are broker-private.
new OAuth2AuthorizationBuilder({ ...base, allowedApiOrigins: [] });
// @ts-expect-error the public builder permits S256 only.
new OAuth2AuthorizationBuilder({ ...base, pkceMethod: 'plain' });

declare const brokerOAuthConfig: {
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly dialectId: string;
  readonly clientId: string;
  readonly authorizationUrl: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly defaultScopes: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly pkceMethod: string;
  readonly clientSecretRef: string;
};

// @ts-expect-error broker-private provider shapes are not public builder inputs.
new OAuth2AuthorizationBuilder(brokerOAuthConfig);
