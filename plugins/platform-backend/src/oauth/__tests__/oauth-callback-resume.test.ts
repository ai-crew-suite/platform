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
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createOAuthCallbackResume,
  renderOAuthCallbackResumeHtml,
} from '../oauth-callback-resume.js';

const callback = {
  state: 's'.repeat(43),
  code: 'authorization-code-canary',
  codeVerifier: 'v'.repeat(43),
  providerAccountId: 'account-canary',
  iss: 'https://issuer.example.test',
  postConnectRedirectUri: '/ai-crew-suite/runs/run-1',
};

describe('OAuth callback resume', () => {
  it('seals and opens only validated callback parameters', () => {
    const resume = createOAuthCallbackResume(randomBytes(32));
    const token = resume.seal(callback);
    expect(token).not.toContain(callback.state);
    expect(resume.open(token)).toEqual(callback);
  });

  it('rejects expiry and tampering', () => {
    let now = 1_000;
    const resume = createOAuthCallbackResume(randomBytes(32), {
      now: () => now,
      ttlMs: 1_000,
    });
    const token = resume.seal(callback);
    now += 1_000;
    expect(() => resume.open(token)).toThrow('invalid');
    const fresh = resume.seal(callback);
    const tampered = `${fresh.slice(0, -1)}${fresh.endsWith('A') ? 'B' : 'A'}`;
    expect(() => resume.open(tampered)).toThrow('invalid');
  });

  it('renders no raw OAuth material and keeps a manual same-origin POST', () => {
    const resume = createOAuthCallbackResume(randomBytes(32));
    const html = renderOAuthCallbackResumeHtml(resume.seal(callback));
    expect(html).toContain('method="post"');
    expect(html).toContain(
      'action="/api/ai-crew-suite/connections/oauth/callback"',
    );
    expect(html).toContain('type="submit"');
    for (const secret of [
      callback.state,
      callback.code,
      callback.codeVerifier,
      callback.providerAccountId,
    ]) {
      expect(html).not.toContain(secret);
    }
  });
});
