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
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { OAuth2ProviderError } from '../oauth2/errors.js';

const canaries = [
  'RAW-BODY-CANARY',
  'ACCESS-TOKEN-CANARY',
  'REFRESH-TOKEN-CANARY',
  'CLIENT-SECRET-CANARY',
  'AUTHORIZATION-CODE-CANARY',
  'PKCE-VERIFIER-CANARY',
  'JWKS-CANARY',
];

describe('OAuth2ProviderError normalization', () => {
  it.each([
    'provider_account_mismatch',
    'provider_identification_failed',
    'provider_configuration_error',
    'upstream_request_failed',
    'upstream_response_invalid',
    'upstream_response_too_large',
    'upstream_redirect_rejected',
    'upstream_timeout',
    'UPSTREAM_CONCURRENCY_LIMITED',
    'insufficient_permission',
  ] satisfies readonly OAuth2ProviderError['code'][])(
    'serializes only fixed metadata for %s',
    code => {
      const error = new OAuth2ProviderError(code, 12);
      const values = [
        error.message,
        String(error),
        JSON.stringify(error),
        inspect(error, { customInspect: true }),
      ];
      expect(values).toEqual([
        code,
        code,
        JSON.stringify({ code, retryAfterSeconds: 12 }),
        code,
      ]);
      for (const canary of canaries) {
        for (const value of values) {
          expect(value).not.toContain(canary);
        }
      }
    },
  );

  it('drops invalid retry values', () => {
    expect(new OAuth2ProviderError(
      'upstream_request_failed',
      301,
    ).toJSON()).toEqual({ code: 'upstream_request_failed' });
    expect(new OAuth2ProviderError(
      'upstream_request_failed',
      1.5,
    ).toJSON()).toEqual({ code: 'upstream_request_failed' });
  });
});
