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
import { describe, expect, it } from 'vitest';
import {
  assertRequiredScopeCeiling,
  type ResolvedBrokerOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';

const oauth: ResolvedBrokerOAuth2ProviderInstanceConfig = {
  configKind: 'broker-oauth2',
  providerInstanceId: 'oauth',
  displayName: 'OAuth',
  dialectId: 'oauth',
  providerType: 'oauth2',
  clientId: 'client',
  authorizationUrl: 'https://issuer.example/authorize',
  issuer: 'https://issuer.example',
  redirectUri: 'https://broker.example/callback',
  tokenUrl: 'https://issuer.example/token',
  clientSecretRef: 'secret',
  defaultScopes: ['repo:read'],
  allowedScopes: ['repo:read'],
  allowedApiOrigins: ['https://api.example'],
  pkceMethod: 'S256',
  requestTimeoutMs: 1_000,
  totalOperationTimeoutMs: 1_000,
  maxConcurrentUpstreamRequests: 1,
};

describe('service credential scope ceiling', () => {
  it('rejects scopes above the frozen OAuth ceiling', () => {
    expect(() => assertRequiredScopeCeiling(oauth, ['repo:write']))
      .toThrow('TOKEN_BROKER_SCOPE_NOT_ALLOWED');
  });

  it('fails closed for provider-neutral service scope dispatch', () => {
    const custom = {
      configKind: 'broker-custom',
      providerInstanceId: 'custom',
      displayName: 'Custom',
      providerType: 'custom',
      allowedApiOrigins: ['https://api.example'],
      requestTimeoutMs: 1_000,
      totalOperationTimeoutMs: 1_000,
      maxConcurrentUpstreamRequests: 1,
    } satisfies ResolvedProviderServiceTest;
    expect(() => assertRequiredScopeCeiling(custom, ['repo:read']))
      .toThrow('TOKEN_BROKER_SERVICE_SCOPE_CONFIG_UNAVAILABLE');
  });
});

interface ResolvedProviderServiceTest {
  readonly configKind: 'broker-custom';
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly providerType: string;
  readonly allowedApiOrigins: readonly string[];
  readonly requestTimeoutMs: number;
  readonly totalOperationTimeoutMs: number;
  readonly maxConcurrentUpstreamRequests: number;
}
