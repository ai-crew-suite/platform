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
import { parseTokenBrokerDatabaseStartupConfig } from '../database-startup-config.js';

describe('token broker database startup configuration', () => {
  it('uses frozen P6 defaults', () => {
    const config = parseTokenBrokerDatabaseStartupConfig({});
    expect(config).toEqual({
      lockTimeoutMs: 2_000,
      statementTimeoutMs: 5_000,
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it.each([
    ['TOKEN_BROKER_DB_LOCK_TIMEOUT_MS', '0'],
    ['TOKEN_BROKER_DB_LOCK_TIMEOUT_MS', '-1'],
    ['TOKEN_BROKER_DB_LOCK_TIMEOUT_MS', '1.5'],
    ['TOKEN_BROKER_DB_STATEMENT_TIMEOUT_MS', 'not-a-number'],
    ['TOKEN_BROKER_DB_STATEMENT_TIMEOUT_MS', '600001'],
  ])('rejects an invalid %s value', (name, value) => {
    expect(() => parseTokenBrokerDatabaseStartupConfig({
      [name]: value,
    })).toThrow(name);
  });
});
