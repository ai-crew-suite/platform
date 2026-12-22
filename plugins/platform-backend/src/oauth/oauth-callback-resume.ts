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
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';
import {
  validateOAuthCallbackParameters,
  type OAuthCallbackParameters,
} from '@ai-crew-suite/token-broker-client';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MAX_TOKEN_BYTES = 8_192;
const DEFAULT_TTL_MS = 5 * 60_000;
const AAD = Buffer.from(
  'ai-crew-suite.oauth-callback-continuation.v1',
  'utf8',
);

/** Stateless sealed continuation for a cookie-less callback recovery POST. */
export interface OAuthCallbackResume {
  seal(input: unknown): string;
  open(token: string): OAuthCallbackParameters;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class SealedOAuthCallbackResume implements OAuthCallbackResume {
  private readonly now: () => number;
  private readonly ttlMs: number;

  public constructor(
    private readonly key: Buffer,
    options: {
      readonly now?: () => number;
      readonly ttlMs?: number;
    },
  ) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (
      !Number.isInteger(this.ttlMs) ||
      this.ttlMs < 1_000 ||
      this.ttlMs > 15 * 60_000
    ) {
      throw new TypeError('OAuth callback continuation TTL is invalid');
    }
  }

  public seal(input: unknown): string {
    const callback = validateOAuthCallbackParameters(input);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(AAD);
    const plaintext = Buffer.from(JSON.stringify({
      expiresAt: this.now() + this.ttlMs,
      callback,
    }), 'utf8');
    const encrypted = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    plaintext.fill(0);
    const token = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
    if (token.byteLength > MAX_TOKEN_BYTES) {
      throw new TypeError('OAuth callback continuation is too large');
    }
    return token.toString('base64url');
  }

  public open(token: string): OAuthCallbackParameters {
    if (
      token.length === 0 ||
      token.length > Math.ceil(MAX_TOKEN_BYTES * 4 / 3) ||
      !/^[A-Za-z0-9_-]+$/u.test(token)
    ) {
      throw new TypeError('OAuth callback continuation is invalid');
    }
    const envelope = Buffer.from(token, 'base64url');
    if (
      envelope.byteLength <= NONCE_BYTES + TAG_BYTES ||
      envelope.toString('base64url') !== token
    ) {
      throw new TypeError('OAuth callback continuation is invalid');
    }
    const nonce = envelope.subarray(0, NONCE_BYTES);
    const tag = envelope.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
    const encrypted = envelope.subarray(NONCE_BYTES + TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(AAD);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]);
      try {
        const value: unknown = JSON.parse(plaintext.toString('utf8'));
        if (
          !isRecord(value) ||
          typeof value['expiresAt'] !== 'number' ||
          !Number.isSafeInteger(value['expiresAt']) ||
          value['expiresAt'] <= this.now()
        ) {
          throw new TypeError('OAuth callback continuation is expired');
        }
        return validateOAuthCallbackParameters(value['callback']);
      } finally {
        plaintext.fill(0);
      }
    } catch {
      throw new TypeError('OAuth callback continuation is invalid');
    }
  }
}

/** Creates a bounded continuation cipher using the dedicated process key. */
export function createOAuthCallbackResume(
  key: Buffer,
  options: {
    readonly now?: () => number;
    readonly ttlMs?: number;
  } = {},
): OAuthCallbackResume {
  if (key.byteLength !== 32) {
    throw new TypeError('OAuth callback continuation key is invalid');
  }
  return new SealedOAuthCallbackResume(Buffer.from(key), options);
}

/** Renders a CSP-locked, manual, same-origin callback confirmation form. */
export function renderOAuthCallbackResumeHtml(token: string): string {
  if (
    token.length === 0 ||
    token.length > 12_000 ||
    !/^[A-Za-z0-9_-]+$/u.test(token)
  ) {
    throw new TypeError('OAuth callback continuation is invalid');
  }
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    '<title>Continue connection</title>',
    '</head>',
    '<body>',
    '<main>',
    '<h1>Continue connection</h1>',
    '<form method="post" action="/api/ai-crew-suite/connections/oauth/callback">',
    `<input type="hidden" name="continuation" value="${token}">`,
    '<button type="submit">Continue</button>',
    '</form>',
    '</main>',
    '</body>',
    '</html>',
  ].join('');
}
