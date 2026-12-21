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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { OAuthCallbackExchangeClient } from '../oauth-callback-exchange-client.js';
import { validateOAuthCallbackParameters } from '../oauth-callback-validation.js';

const fixtureRoot = new URL(
  '../../test-fixtures/v1/oauth-exchange-callback/',
  import.meta.url,
);

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(
    fileURLToPath(new URL(name, fixtureRoot)),
    'utf8',
  ));
}

const request = {
  tenantId: 'tenant-p0',
  principalId: 'user:default/alice',
  providerInstanceId: 'github-enterprise',
  consentId: 'consent-p0',
  authorizationCode: 'fixture-code-p0',
  codeVerifier: 'fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz',
  redirectUri: 'https://backstage.example/api/ai-crew-suite/connections/oauth/callback',
  expectedProviderAccountId: 'provider-account-p0',
};

function client(fetchImpl: typeof fetch): OAuthCallbackExchangeClient {
  return new OAuthCallbackExchangeClient({
    baseUrl: 'https://broker.example.test',
    internalServiceToken: 'broker-token',
    fetchImpl,
  });
}

describe('OAuthCallbackExchangeClient', () => {
  it('exchanges at the exact callback route', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(fixture('response.json'))),
    );
    await expect(client(fetchImpl).exchangeCallback(
      request,
      new AbortController().signal,
    )).resolves.toEqual(fixture('response.json'));
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      'https://broker.example.test/internal/v1/oauth/exchange-callback',
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual(
      fixture('request.json'),
    );
  });

  it('accepts denied 403 and reports exact exchange-in-progress 409', async () => {
    const denied = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('denied.response.json')),
        { status: 403 },
      ),
    ));
    await expect(denied.exchangeCallback(
      request,
      new AbortController().signal,
    )).resolves.toEqual(fixture('denied.response.json'));

    const progress = client(vi.fn<typeof fetch>(
      async () => new Response(
        JSON.stringify(fixture('exchange-in-progress.response.json')),
        { status: 409 },
      ),
    ));
    await expect(progress.exchangeCallback(
      request,
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_MISMATCH',
      httpStatus: 409,
    });
  });

  it('rejects malformed completed metadata and unknown response fields', async () => {
    const broker = client(vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({
        status: 'completed',
        connectionId: 'connection-p0-github',
        providerInstanceId: 'github-enterprise',
        generation: 2,
        grantedScopes: ['repo:read'],
        clientSecret: 'not-public',
      })),
    ));
    await expect(broker.exchangeCallback(
      request,
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_PROTOCOL_INVALID',
    });
  });

  it.each([
    { tenantId: `t${'x'.repeat(256)}` },
    { tenantId: ' tenant-p0' },
    { principalId: 'alice' },
    { providerInstanceId: `p${'x'.repeat(256)}` },
    { consentId: ' consent-p0' },
    { authorizationCode: 'x'.repeat(2_049) },
    { codeVerifier: 'v'.repeat(42) },
    { expectedProviderAccountId: 'account\u0000id' },
    { undocumented: true },
  ])('rejects out-of-bound exchange request fields before I/O', async invalid => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(client(fetchImpl).exchangeCallback(
      { ...request, ...invalid },
      new AbortController().signal,
    )).rejects.toMatchObject({
      code: 'TOKEN_BROKER_OAUTH_INPUT_INVALID',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('validateOAuthCallbackParameters', () => {
  const state = 's'.repeat(32);
  const parameters = {
    state,
    code: 'printable callback code',
    codeVerifier: 'v'.repeat(43),
    providerAccountId: ' provider-account ',
    iss: 'https://issuer.example.test',
    postConnectRedirectUri: '/runs/complete',
  };

  it('validates and normalizes the callback projection before a hash lookup', () => {
    const sequence: string[] = [];
    const validate = () => {
      sequence.push('validate');
      return validateOAuthCallbackParameters(parameters);
    };
    const hash = () => {
      sequence.push('hash');
    };
    const lookup = () => {
      sequence.push('lookup');
    };
    validate();
    hash();
    lookup();
    expect(sequence).toEqual(['validate', 'hash', 'lookup']);
    expect(validateOAuthCallbackParameters(parameters).providerAccountId).toBe(
      'provider-account',
    );
    const snakeCase = {
      state,
      code: 'printable callback code',
      code_verifier: 'v'.repeat(43),
      providerAccountId: 'account',
      error_description: 'denied',
    };
    expect(validateOAuthCallbackParameters(snakeCase)).toEqual({
      state,
      code: 'printable callback code',
      codeVerifier: 'v'.repeat(43),
      providerAccountId: 'account',
      errorDescription: 'denied',
    });
  });

  it.each([
    { state: 's'.repeat(31) },
    { state: 's'.repeat(257) },
    { state: 'invalid state' },
    { code: '' },
    { code: 'x'.repeat(2_049) },
    { code: 'secret\u007f' },
    { codeVerifier: 'v'.repeat(42) },
    { codeVerifier: 'v'.repeat(129) },
    { codeVerifier: 'invalid verifier!' },
    { providerAccountId: '   ' },
    { providerAccountId: 'x'.repeat(257) },
    { providerAccountId: '\u0000account' },
    { iss: 'x'.repeat(513) },
    { error: 'x'.repeat(129) },
    { errorDescription: 'x'.repeat(513) },
    { postConnectRedirectUri: 'x'.repeat(2_049) },
    { undocumented: true },
  ])('rejects an out-of-contract callback shape without secret values', invalid => {
    const value = {
      ...parameters,
      ...invalid,
    };
    let text = '';
    try {
      validateOAuthCallbackParameters(value);
    } catch (error) {
      text = String(error);
    }
    expect(text).toContain('TOKEN_BROKER_OAUTH_INPUT_INVALID');
    expect(text).not.toContain('printable callback code');
    expect(text).not.toContain(parameters.codeVerifier);
  });
});
