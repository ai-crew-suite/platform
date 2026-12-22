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

const FIXED_ORIGIN = 'https://post-connect.invalid';
const MAX_REDIRECT_LENGTH = 2_048;

/** Startup redirect policy used by browser-owned OAuth flows. */
export interface OAuthRedirectPolicy {
  readonly allowedPostConnectOrigins: readonly string[];
  readonly allowLoopbackPostConnectRedirect: boolean;
}

function invalidRedirect(): TypeError {
  return new TypeError('postConnectRedirectUri is not allowed');
}

function loopback(hostname: string): boolean {
  return hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';
}

function removeCallbackQueryValues(parsed: URL): void {
  const sensitive = new Set([
    'code',
    'state',
    'codeverifier',
    'code_verifier',
    'provideraccountid',
    'providercountid',
    'error',
    'errordescription',
    'error_description',
    'iss',
  ]);
  for (const key of [...parsed.searchParams.keys()]) {
    if (sensitive.has(key.toLowerCase())) parsed.searchParams.delete(key);
  }
}

/**
 * Validates a relative or explicitly allowlisted post-connect redirect.
 *
 * The returned value is reconstructed from a URL parser and never derived
 * from Express request authority headers.
 */
export function validatePostConnectRedirectUri(
  input: string,
  policy: OAuthRedirectPolicy,
): string {
  if (
    input.length === 0 ||
    input.length > MAX_REDIRECT_LENGTH ||
    input.trim() !== input ||
    input.includes('\\') ||
    /%(?:2f|5c)/iu.test(input) ||
    /[\u0000-\u001f\u007f]/u.test(input) ||
    input.includes('*')
  ) {
    throw invalidRedirect();
  }
  let parsed: URL;
  if (input.startsWith('/')) {
    if (input.startsWith('//')) throw invalidRedirect();
    try {
      parsed = new URL(input, FIXED_ORIGIN);
    } catch {
      throw invalidRedirect();
    }
    if (
      parsed.origin !== FIXED_ORIGIN ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.hash.length > 0
    ) {
      throw invalidRedirect();
    }
    return `${parsed.pathname}${parsed.search}`;
  }
  try {
    parsed = new URL(input);
  } catch {
    throw invalidRedirect();
  }
  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.hash.length > 0 ||
    !policy.allowedPostConnectOrigins.includes(parsed.origin) ||
    (parsed.protocol !== 'https:' &&
      !(
        policy.allowLoopbackPostConnectRedirect &&
        parsed.protocol === 'http:' &&
        loopback(parsed.hostname)
      ))
  ) {
    throw invalidRedirect();
  }
  return parsed.toString();
}

/** Adds only an allowlisted OAuth error indicator to a validated redirect. */
export function oauthErrorRedirect(
  redirect: string,
  policy: OAuthRedirectPolicy,
  error: 'consent_expired' | 'session_expired' | 'oauth_failed',
): string {
  const validated = validatePostConnectRedirectUri(redirect, policy);
  const base = new URL(FIXED_ORIGIN);
  const parsed = validated.startsWith('/')
    ? new URL(validated, base)
    : new URL(validated);
  removeCallbackQueryValues(parsed);
  parsed.searchParams.set('oauthError', error);
  return validated.startsWith('/')
    ? `${parsed.pathname}${parsed.search}`
    : parsed.toString();
}

/** Adds only opaque completion metadata to a validated post-connect redirect. */
export function oauthCompletedRedirect(
  redirect: string,
  policy: OAuthRedirectPolicy,
  connectionId: string,
  consentId: string,
): string {
  if (
    connectionId.length === 0 ||
    connectionId.length > 256 ||
    consentId.length === 0 ||
    consentId.length > 256
  ) {
    throw invalidRedirect();
  }
  const validated = validatePostConnectRedirectUri(redirect, policy);
  const parsed = validated.startsWith('/')
    ? new URL(validated, FIXED_ORIGIN)
    : new URL(validated);
  removeCallbackQueryValues(parsed);
  parsed.searchParams.set('oauthComplete', '1');
  parsed.searchParams.set('connectionId', connectionId);
  parsed.searchParams.set('consentId', consentId);
  return validated.startsWith('/')
    ? `${parsed.pathname}${parsed.search}`
    : parsed.toString();
}
