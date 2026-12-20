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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { consumeSecretEnvelope } from '@ai-crew-suite/workflow-core';
import type { TokenBrokerWireLease } from '../contracts.js';
import { rehydrateCredentialLease } from '../lease-rehydration.js';

const fixture = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../test-fixtures/v1/redaction/exchange-wire-lease.json', import.meta.url)),
  'utf8',
));
const redacted = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../test-fixtures/v1/redaction/secret-envelope.redacted.json', import.meta.url)),
  'utf8',
));

function wire(
  overrides: Partial<TokenBrokerWireLease> = {},
): TokenBrokerWireLease {
  return {
    protocolVersion: '1',
    issuedAtUtc: '2030-01-01T00:00:00.000Z',
    expiresAtUtc: '2030-01-01T00:05:00.000Z',
    accessToken: 'fixture-exchange-token-01',
    tokenType: 'Bearer',
    destinationOrigin: 'https://api.github.example',
    grantedScopes: ['repo:read'],
    ...overrides,
  };
}

describe('rehydrateCredentialLease', () => {
  it('rehydrates the frozen fixture through the redacted runtime envelope', () => {
    const parsed = wire(fixture);
    const lease = rehydrateCredentialLease(parsed);
    expect(lease.status).toBe('granted');
    if (lease.status !== 'granted') throw new Error('expected grant');
    expect(lease.expiresAt).toBeInstanceOf(Date);
    expect(JSON.stringify(lease.credential)).toEqual(JSON.stringify(redacted));
    expect(Object.keys(lease.credential)).toEqual([
      'referenceId',
      'boundOrigin',
      'expiresAt',
    ]);
    expect(lease.credential.toString()).toBe('[REDACTED SecretEnvelope]');
    expect(inspect(lease.credential)).toBe('[REDACTED SecretEnvelope]');
    expect(JSON.stringify(lease.credential)).not.toContain(
      'fixture-exchange-token-01',
    );
  });

  it('copies the expiry and supports exact-origin consumption only', () => {
    const original = wire();
    const lease = rehydrateCredentialLease(original);
    if (lease.status !== 'granted') throw new Error('expected grant');
    expect(lease.expiresAt).not.toBe(original);
    expect(consumeSecretEnvelope(
      lease.credential,
      original.destinationOrigin,
      secret => secret.tokenType,
    )).toBe('Bearer');
    expect(() => consumeSecretEnvelope(
      lease.credential,
      'https://other.example.test',
      secret => secret.tokenType,
    )).toThrow('destination origin mismatch');
  });

  it.each([
    { protocolVersion: '2' },
    { issuedAtUtc: '2030-01-01 00:00:00Z' },
    { issuedAtUtc: '2030-01-01T00:05:00.000Z' },
    { expiresAtUtc: '2029-01-01T00:00:00.000Z' },
    { destinationOrigin: 'http://api.github.example' },
    { destinationOrigin: 'https://user:pass@api.github.example' },
    { destinationOrigin: 'https://api.github.example/path' },
    { destinationOrigin: 'https://api.github.example?query=1' },
    { destinationOrigin: 'https://api.github.example#fragment' },
    { accessToken: '' },
    { accessToken: ` ${'x'.repeat(16_384)}` },
    { tokenType: '' },
    { tokenType: '\u007f' },
    { grantedScopes: [] },
    { grantedScopes: ['repo:read', 'repo:read'] },
    { grantedScopes: ['repo:read\u0000'] },
    { grantedScopes: [`${'x'.repeat(257)}`] },
  ])('rejects invalid wire fields without token disclosure', overrides => {
    const tokenCanary = 'fixture-exchange-token-01';
    const value = wire(overrides);
    let thrown = '';
    try {
      rehydrateCredentialLease(value);
    } catch (error) {
      thrown = String(error);
    }
    expect(thrown).toContain('TOKEN_BROKER_PROTOCOL_INVALID');
    expect(thrown).not.toContain(tokenCanary);
  });

  it('rejects unknown, missing, non-string, and symbol-visible fields', () => {
    const withExtra = {
      ...wire(),
      undocumented: true,
    };
    expect(() => rehydrateCredentialLease(withExtra)).toThrow(
      'TOKEN_BROKER_PROTOCOL_INVALID',
    );
    const symbolValue = wire();
    Object.defineProperty(symbolValue, Symbol('visible'), {
      enumerable: false,
      value: true,
    });
    expect(() => rehydrateCredentialLease(symbolValue)).toThrow(
      'TOKEN_BROKER_PROTOCOL_INVALID',
    );
  });
});
