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

export interface TokenBrokerHttpStartupConfig {
  readonly expirySkewSeconds: number;
  readonly maxConcurrentExchanges: number;
  readonly uniformDenialFloorMs: number;
  readonly oauthClaimLeaseMs: number;
  readonly auditHmacKeyVersion: string;
  readonly auditHmacKey: Uint8Array;
}

type StartupEnvironment = Readonly<Record<string, string | undefined>>;

function canonicalInteger(
  environment: StartupEnvironment,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  const raw = environment[name] ?? String(defaultValue);
  if (!/^(0|[1-9][0-9]*)$/u.test(raw)) {
    throw new TypeError(`${name} must be a canonical decimal integer`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new TypeError(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}

function requiredValue(environment: StartupEnvironment, name: string): string {
  const value = environment[name];
  if (value === undefined || value.length === 0 || value !== value.trim()) {
    throw new TypeError(`${name} is required`);
  }
  return value;
}

function parseAuditHmacKey(raw: string): Uint8Array {
  let decoded: Buffer;
  try {
    decoded = Buffer.from(raw, 'base64');
  } catch {
    throw new TypeError('TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64 is invalid');
  }
  if (
    decoded.byteLength !== 32 ||
    decoded.toString('base64') !== raw
  ) {
    decoded.fill(0);
    throw new TypeError(
      'TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64 must be a canonical 32-byte key',
    );
  }
  const key = Uint8Array.from(decoded);
  decoded.fill(0);
  return key;
}

/** Parses and freezes broker HTTP policy before startup I/O. */
export function parseTokenBrokerHttpStartupConfig(
  environment: StartupEnvironment = process.env,
): TokenBrokerHttpStartupConfig {
  const keyVersion = requiredValue(
    environment,
    'TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION',
  );
  if (
    keyVersion.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(keyVersion)
  ) {
    throw new TypeError(
      'TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION must be a bounded operator key version',
    );
  }
  const auditHmacKey = parseAuditHmacKey(requiredValue(
    environment,
    'TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64',
  ));
  return Object.freeze({
    expirySkewSeconds: canonicalInteger(
      environment,
      'TOKEN_BROKER_EXPIRY_SKEW_SECONDS',
      30,
      0,
      300,
    ),
    maxConcurrentExchanges: canonicalInteger(
      environment,
      'TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES',
      64,
      1,
      1_024,
    ),
    uniformDenialFloorMs: canonicalInteger(
      environment,
      'TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS',
      25,
      5,
      500,
    ),
    oauthClaimLeaseMs: canonicalInteger(
      environment,
      'TOKEN_BROKER_OAUTH_CLAIM_LEASE_MS',
      30_000,
      1,
      300_000,
    ),
    auditHmacKeyVersion: keyVersion,
    auditHmacKey,
  });
}
