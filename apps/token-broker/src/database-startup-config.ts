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

/** Bounded transaction timeouts applied to all broker custody operations. */
export interface TokenBrokerDatabaseStartupConfig {
  readonly lockTimeoutMs: number;
  readonly statementTimeoutMs: number;
}

function timeout(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
): number {
  const raw = environment[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > 600_000) {
    throw new TypeError(`${name} must be an integer from 1 to 600000`);
  }
  return value;
}

/**
 * Parses broker database limits before pool or provider I/O begins.
 *
 * @returns Frozen positive millisecond limits suitable for tenant transactions.
 */
export function parseTokenBrokerDatabaseStartupConfig(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<TokenBrokerDatabaseStartupConfig> {
  return Object.freeze({
    lockTimeoutMs: timeout(
      environment,
      'TOKEN_BROKER_DB_LOCK_TIMEOUT_MS',
      2_000,
    ),
    statementTimeoutMs: timeout(
      environment,
      'TOKEN_BROKER_DB_STATEMENT_TIMEOUT_MS',
      5_000,
    ),
  });
}
