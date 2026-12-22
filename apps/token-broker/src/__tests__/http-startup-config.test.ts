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
  parseTokenBrokerHttpStartupConfig,
  resolveTokenBrokerHost,
} from '../http-startup-config.js';

const auditEnvironment = {
  TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION: 'test-v1',
  TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64: Buffer.alloc(32, 7).toString('base64'),
  NODE_ENV: 'development',
} satisfies Readonly<Record<string, string | undefined>>;

describe('token broker HTTP startup configuration', () => {
  it.each([
    [undefined, 30],
    ['0', 0],
    ['1', 1],
    ['300', 300],
  ])('accepts expiry skew %s as %s', (raw, expected) => {
    const environment = raw === undefined
      ? auditEnvironment
      : {
          ...auditEnvironment,
          TOKEN_BROKER_EXPIRY_SKEW_SECONDS: raw,
        };
    expect(
      parseTokenBrokerHttpStartupConfig(environment).expirySkewSeconds,
    ).toBe(expected);
  });

  it.each(['301', '-1', '1.5', '+1', '', ' 1', '01', 'one'])(
    'rejects malformed expiry skew %s before readiness',
    raw => {
      expect(() => parseTokenBrokerHttpStartupConfig({
        ...auditEnvironment,
        TOKEN_BROKER_EXPIRY_SKEW_SECONDS: raw,
      })).toThrow('TOKEN_BROKER_EXPIRY_SKEW_SECONDS');
    },
  );

  it('defaults to loopback and permits wildcard only for container binding', () => {
    expect(resolveTokenBrokerHost({})).toBe('127.0.0.1');
    expect(resolveTokenBrokerHost({
      TOKEN_BROKER_HOST: '0.0.0.0',
      TOKEN_BROKER_CONTAINER: 'true',
    })).toBe('0.0.0.0');
    expect(() => resolveTokenBrokerHost({
      TOKEN_BROKER_HOST: '0.0.0.0',
    })).toThrow('TOKEN_BROKER_HOST');
    expect(() => resolveTokenBrokerHost({
      TOKEN_BROKER_HOST: '192.0.2.1',
      TOKEN_BROKER_CONTAINER: 'true',
    })).toThrow('TOKEN_BROKER_HOST');
  });
});
