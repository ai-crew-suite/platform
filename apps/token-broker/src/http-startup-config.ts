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
  readonly maxConcurrentAdminOps: number;
  readonly adminRateLimitMax: number;
  readonly adminRateLimitWindowMs: number;
  readonly rewrapBatchSize: number;
  readonly offboardMaxConnections: number;
  readonly sweepBatchSize: number;
  readonly idleSweepMaxAgeDays: number;
  readonly ticketRefPattern: RegExp;
  readonly pendingRevocationBatchSize: number;
  readonly pendingRevocationBaseBackoffMs: number;
  readonly pendingRevocationMaxBackoffMs: number;
  readonly pendingRevocationMaxAttempts: number;
  readonly pendingRevocationMaxAgeDays: number;
  readonly pendingRevocationPollIntervalMs: number;
  readonly idleSweepIntervalMs: number;
}

type StartupEnvironment = Readonly<Record<string, string | undefined>>;

/** Resolves loopback binding or an explicitly enabled container wildcard. */
export function resolveTokenBrokerHost(
  environment: StartupEnvironment,
): string {
  const configured = environment['TOKEN_BROKER_HOST'];
  if (configured === undefined) return '127.0.0.1';
  if (configured === '127.0.0.1' || configured === '::1') {
    return configured;
  }
  if (
    (configured === '0.0.0.0' || configured === '::') &&
    environment['TOKEN_BROKER_CONTAINER'] === 'true'
  ) {
    return configured;
  }
  throw new TypeError(
    'TOKEN_BROKER_HOST is limited to loopback or an explicit container bind',
  );
}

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

function compileTicketPattern(
  environment: StartupEnvironment,
): RegExp {
  const regulatedValue = environment['TOKEN_BROKER_REGULATED_MODE'];
  if (
    regulatedValue !== undefined &&
    regulatedValue !== 'true' &&
    regulatedValue !== 'false'
  ) {
    throw new TypeError('TOKEN_BROKER_REGULATED_MODE must be true or false');
  }
  const configured = environment['TOKEN_BROKER_TICKET_REF_PATTERN'];
  const regulated = regulatedValue === 'true';
  const production = environment['NODE_ENV'] === 'production';
  if (configured === undefined && (production || regulated)) {
    throw new TypeError('TOKEN_BROKER_TICKET_REF_PATTERN is required');
  }
  const source = configured ?? '[A-Z0-9][A-Z0-9._-]{0,127}';
  const ranges = [...source.matchAll(/\{([0-9]+),([0-9]*)\}/gu)];
  if (
    source.length === 0 ||
    source.length > 256 ||
    source !== source.trim() ||
    ranges.some(range =>
      range[2] === '' ||
      Number(range[2]) > 128
    ) ||
    /\(\?[=!<]|\\[1-9]|\\p\{|\*\*|\+\+|\(\S*[+*?]\S*\)[+*?{]|\.\*|\.\+/u.test(source)
  ) {
    throw new TypeError('TOKEN_BROKER_TICKET_REF_PATTERN is unsafe');
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(`^(?:${source})$`, 'u');
  } catch {
    throw new TypeError('TOKEN_BROKER_TICKET_REF_PATTERN is invalid');
  }
  if (compiled.test('')) {
    throw new TypeError('TOKEN_BROKER_TICKET_REF_PATTERN matches empty text');
  }
  return Object.freeze(compiled);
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
  const pendingRevocationBaseBackoffMs = canonicalInteger(
    environment,
    'TOKEN_BROKER_PENDING_REVOCATION_BASE_BACKOFF_MS',
    1_000,
    100,
    60_000,
  );
  const pendingRevocationMaxBackoffMs = canonicalInteger(
    environment,
    'TOKEN_BROKER_PENDING_REVOCATION_MAX_BACKOFF_MS',
    300_000,
    1,
    86_400_000,
  );
  if (pendingRevocationMaxBackoffMs < pendingRevocationBaseBackoffMs) {
    throw new TypeError(
      'TOKEN_BROKER_PENDING_REVOCATION_MAX_BACKOFF_MS must not be below base',
    );
  }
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
    maxConcurrentAdminOps: canonicalInteger(
      environment,
      'TOKEN_BROKER_MAX_CONCURRENT_ADMIN_OPS',
      2,
      1,
      16,
    ),
    adminRateLimitMax: canonicalInteger(
      environment,
      'TOKEN_BROKER_ADMIN_RATE_LIMIT_MAX',
      10,
      1,
      120,
    ),
    adminRateLimitWindowMs: canonicalInteger(
      environment,
      'TOKEN_BROKER_ADMIN_RATE_LIMIT_WINDOW_MS',
      60_000,
      1_000,
      300_000,
    ),
    rewrapBatchSize: canonicalInteger(
      environment,
      'TOKEN_BROKER_REWRAP_BATCH_SIZE',
      100,
      1,
      1_000,
    ),
    offboardMaxConnections: canonicalInteger(
      environment,
      'TOKEN_BROKER_OFFBOARD_MAX_CONNECTIONS',
      200,
      1,
      1_000,
    ),
    sweepBatchSize: canonicalInteger(
      environment,
      'TOKEN_BROKER_SWEEP_BATCH_SIZE',
      100,
      1,
      1_000,
    ),
    idleSweepMaxAgeDays: canonicalInteger(
      environment,
      'TOKEN_BROKER_IDLE_SWEEP_MAX_AGE_DAYS',
      90,
      1,
      36_500,
    ),
    ticketRefPattern: compileTicketPattern(environment),
    pendingRevocationBatchSize: canonicalInteger(
      environment,
      'TOKEN_BROKER_PENDING_REVOCATION_BATCH_SIZE',
      25,
      1,
      100,
    ),
    pendingRevocationBaseBackoffMs,
    pendingRevocationMaxBackoffMs,
    pendingRevocationMaxAttempts: canonicalInteger(
      environment,
      'TOKEN_BROKER_PENDING_REVOCATION_MAX_ATTEMPTS',
      12,
      1,
      1_000,
    ),
    pendingRevocationMaxAgeDays: canonicalInteger(
      environment,
      'TOKEN_BROKER_PENDING_REVOCATION_MAX_AGE_DAYS',
      30,
      1,
      3_650,
    ),
    pendingRevocationPollIntervalMs: canonicalInteger(
      environment,
      'TOKEN_BROKER_PENDING_REVOCATION_POLL_INTERVAL_MS',
      60_000,
      1_000,
      3_600_000,
    ),
    idleSweepIntervalMs: canonicalInteger(
      environment,
      'TOKEN_BROKER_IDLE_SWEEP_INTERVAL_MS',
      900_000,
      60_000,
      86_400_000,
    ),
  });
}
