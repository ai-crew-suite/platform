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
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createSecretEnvelope,
  type CredentialLease,
  type CustodyMode,
  type SecretEnvelopeSecret,
} from '../governance/broker-contracts.js';
import { describe, expect, it } from 'vitest';

const tokenCanary = 'fixture-exchange-token-01';
const destinationOrigin = 'https://api.github.example';
const issuedAt = new Date('2030-01-01T00:00:00.000Z');
const expiresAt = new Date('2030-01-01T00:05:00.000Z');

const wireLease = {
  protocolVersion: '1',
  issuedAtUtc: issuedAt.toISOString(),
  expiresAtUtc: expiresAt.toISOString(),
  accessToken: tokenCanary,
  tokenType: 'Bearer',
  destinationOrigin,
  grantedScopes: ['repo:read'],
} as const;

function secretCarrier(overrides: Partial<SecretEnvelopeSecret> = {}): SecretEnvelopeSecret {
  return {
    accessToken: tokenCanary,
    tokenType: 'Bearer',
    grantedScopes: ['repo:read'],
    issuedAt,
    ...overrides,
  };
}

describe('token broker compatibility contracts', () => {
  it('accepts the structured non-enumerating connection denial', () => {
    const lease = {
      status: 'denied',
      reason: 'connection_unavailable',
    } satisfies CredentialLease;
    expect(lease).toEqual({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  });

  it('keeps the wire lease as seven-key plain JSON', () => {
    expect(Object.getPrototypeOf(wireLease)).toBe(Object.prototype);
    expect(Object.keys(wireLease).sort()).toEqual([
      'accessToken',
      'destinationOrigin',
      'expiresAtUtc',
      'grantedScopes',
      'issuedAtUtc',
      'protocolVersion',
      'tokenType',
    ]);
    expect(JSON.parse(JSON.stringify(wireLease))).toEqual(wireLease);
  });

  it('constructs a Date-bound envelope with only metadata keys', () => {
    const envelope = createSecretEnvelope(
      'lease-p0-01',
      destinationOrigin,
      expiresAt,
    );

    expect(envelope.expiresAt).toBeInstanceOf(Date);
    expect(Object.keys(envelope)).toEqual([
      'referenceId',
      'boundOrigin',
      'expiresAt',
    ]);
    expect(Object.values(envelope).some(value => value === tokenCanary)).toBe(false);
  });

  it('matches the approved redaction fixtures without leaking the canary', () => {
    const envelope = createSecretEnvelope(
      'lease-p0-01',
      destinationOrigin,
      expiresAt,
      secretCarrier(),
    );
    const approved: unknown = JSON.parse(readFileSync(
      new URL(
        '../../../token-broker-client/test-fixtures/v1/redaction/secret-envelope.redacted.json',
        import.meta.url,
      ),
      'utf8',
    ));
    const serialized = JSON.stringify(envelope);

    expect(JSON.parse(serialized)).toEqual(approved);
    expect(String(envelope)).toBe('[REDACTED SecretEnvelope]');
    expect(inspect(envelope)).toBe('[REDACTED SecretEnvelope]');
    expect(serialized).not.toContain(tokenCanary);
    expect(String(envelope)).not.toContain(tokenCanary);
    expect(inspect(envelope)).not.toContain(tokenCanary);
  });

  it('fails closed when an envelope has no carrier', () => {
    const envelope = createSecretEnvelope(
      'lease-p0-carrierless',
      destinationOrigin,
      new Date(Date.now() + 60_000),
    );

    expect(Object.hasOwn(envelope, 'accessToken')).toBe(false);
    expect(JSON.stringify(envelope)).not.toContain(tokenCanary);
  });

  it('rejects malformed carrier input before storage', () => {
    expect(() =>
      createSecretEnvelope(
        'lease-p0-invalid',
        destinationOrigin,
        expiresAt,
        secretCarrier({ grantedScopes: ['repo:read', 'repo:read'] }),
      ),
    ).toThrow('non-empty and unique');
  });

  it('accepts exactly the three custody modes', () => {
    const modes = [
      'kms-envelope-custody',
      'external-broker',
      'ephemeral-interactive',
    ] satisfies readonly CustodyMode[];

    expect(modes).toHaveLength(3);
  });

  it('compiles the dedicated negative type matrix', () => {
    const result = spawnSync(
      process.execPath,
      [
        'node_modules/typescript/bin/tsc',
        '--ignoreConfig',
        '--noEmit',
        '--pretty',
        'false',
        '--strict',
        '--skipLibCheck',
        '--target',
        'ES2022',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        'packages/workflow-core/src/__tests__/broker-contracts.type-test.ts',
      ],
      {
        cwd: fileURLToPath(new URL('../../../..', import.meta.url)),
        encoding: 'utf8',
      },
    );

    expect(
      result.status,
      `${result.stdout}\n${result.stderr}`,
    ).toBe(0);
  });

  it('retains only the final consumer-facing broker contract surface', () => {
    const source = readFileSync(
      new URL('../governance/broker-contracts.ts', import.meta.url),
      'utf8',
    );
    const privateNames = [
      'ConnectionBindingMetadata',
      'ConnectionMetadata',
      'EncryptedCredentialRecord',
      'CredentialStore',
      'CredentialExchangeAdapter',
      'KeyContext',
      'KeyReference',
      'KeyProtectionProvider',
    ];

    for (const name of privateNames) {
      expect(source).not.toContain(`export interface ${name}`);
      expect(source).not.toContain(`export type ${name}`);
    }
    expect(source).not.toContain(['@', 'deprecated'].join(''));
    expect(source).not.toContain('p0-legacy-synthetic');
    expect(source).toContain('envelope.boundOrigin !== destinationOrigin');
    expect(source).toContain(
      'envelope.expiresAt.getTime() <= Date.now()',
    );
  });
});
