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
  oauthCompletedRedirect,
  oauthErrorRedirect,
  validatePostConnectRedirectUri,
} from '../oauth-redirect-policy.js';

const policy = {
  allowedPostConnectOrigins: [
    'https://app.example.test',
    'http://127.0.0.1:3000',
  ],
  allowLoopbackPostConnectRedirect: true,
};

describe('OAuth post-connect redirect policy', () => {
  it('accepts a single-slash relative path and an exact origin allowlist', () => {
    expect(validatePostConnectRedirectUri(
      '/ai-crew-suite/runs/run-1?view=inspect',
      policy,
    )).toBe('/ai-crew-suite/runs/run-1?view=inspect');
    expect(validatePostConnectRedirectUri(
      'https://app.example.test/connected?view=all',
      policy,
    )).toBe('https://app.example.test/connected?view=all');
    expect(validatePostConnectRedirectUri(
      'http://127.0.0.1:3000/connected',
      policy,
    )).toBe('http://127.0.0.1:3000/connected');
  });

  it.each([
    'https://evil.test/steal',
    '//evil.test/steal',
    'javascript:alert(1)',
    '/\\evil.test',
    '/safe\\evil.test',
    'https://user:pass@app.example.test/path',
    'https://app.example.test/path#fragment',
    'https://*.example.test/path',
  ])('rejects unsafe redirect %s', redirect => {
    expect(() => validatePostConnectRedirectUri(redirect, policy)).toThrow(
      'not allowed',
    );
  });

  it('rejects loopback unless explicitly enabled and constructs clean errors', () => {
    expect(() => validatePostConnectRedirectUri(
      'http://127.0.0.1:3000/connected',
      { ...policy, allowLoopbackPostConnectRedirect: false },
    )).toThrow('not allowed');
    expect(oauthErrorRedirect(
      '/ai-crew-suite/runs/run-1?code=secret&state=secret',
      policy,
      'oauth_failed',
    )).toBe('/ai-crew-suite/runs/run-1?oauthError=oauth_failed');
    expect(oauthCompletedRedirect(
      '/ai-crew-suite/runs/run-1?code=secret',
      policy,
      'connection-1',
      'consent-1',
    )).toBe(
      '/ai-crew-suite/runs/run-1?oauthComplete=1&connectionId=connection-1&consentId=consent-1',
    );
  });
});
