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
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TokenBrokerWireLease } from '../index.js';
import { describe, expect, it } from 'vitest';

const fixtureRoot = fileURLToPath(
  new URL('../../test-fixtures/v1', import.meta.url),
);

interface FixtureManifestEntry {
  readonly path: string;
  readonly operation: string;
  readonly expectedHttpStatus: number;
  readonly sha256: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value;
}

function requireArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array`);
  }
  return value;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  return value;
}

function requireNumber(value: unknown, label: string): number {
  if (typeof value !== 'number') {
    throw new TypeError(`${label} must be a number`);
  }
  return value;
}

function parseJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function collectJsonFiles(directory: string, relative = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...collectJsonFiles(directory, path));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(path);
    }
  }
  return files.sort();
}

function parseManifestEntry(value: unknown, index: number): FixtureManifestEntry {
  const entry = requireRecord(value, `manifest fixture ${index}`);
  expect(Object.keys(entry).sort()).toEqual([
    'expectedHttpStatus',
    'operation',
    'path',
    'sha256',
  ]);
  return {
    path: requireString(entry['path'], `manifest fixture ${index} path`),
    operation: requireString(
      entry['operation'],
      `manifest fixture ${index} operation`,
    ),
    expectedHttpStatus: requireNumber(
      entry['expectedHttpStatus'],
      `manifest fixture ${index} expected status`,
    ),
    sha256: requireString(entry['sha256'], `manifest fixture ${index} digest`),
  };
}

function loadManifest(): {
  readonly protocolVersion: string;
  readonly fixtures: readonly FixtureManifestEntry[];
} {
  const value = requireRecord(
    parseJson(join(fixtureRoot, 'fixture-manifest.json')),
    'fixture manifest',
  );
  expect(Object.keys(value).sort()).toEqual(['fixtures', 'protocolVersion']);
  return {
    protocolVersion: requireString(
      value['protocolVersion'],
      'manifest protocol version',
    ),
    fixtures: requireArray(value['fixtures'], 'manifest fixtures').map(
      parseManifestEntry,
    ),
  };
}

function expectExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): Readonly<Record<string, unknown>> {
  const record = requireRecord(value, label);
  expect(
    Object.keys(record).sort(),
    `${label} must not contain unknown fields`,
  ).toEqual([...keys].sort());
  return record;
}

function expectPrincipal(value: unknown, label: string): void {
  const principal = expectExactKeys(value, ['entityRef', 'kind'], label);
  expect(principal['kind']).toBe('user');
  expect(principal['entityRef']).toBe('user:default/alice');
}

const topLevelKeys: Readonly<Record<string, readonly string[]>> = {
  'exchange/granted.request.json': [
    'allowedOrigins',
    'attempt',
    'capabilityId',
    'connectionId',
    'destination',
    'operationKey',
    'principal',
    'providerAccountId',
    'requiredPermissions',
    'runId',
    'standing',
    'tenantRef',
  ],
  'exchange/granted.response.json': ['lease', 'status'],
  'exchange/denied-binding.response.json': ['reason', 'status'],
  'exchange/access-lost.response.json': ['connectionId', 'reason', 'status'],
  'lookup/owned.request.json': ['connectionIds', 'principal', 'tenantRef'],
  'lookup/owned.response.json': [
    'connectionId',
    'principal',
    'providerInstanceId',
    'status',
    'tenantRef',
  ],
  'lookup/denied.response.json': ['reason', 'status'],
  'verify-reauth/request.json': [
    'connectionId',
    'consentRef',
    'principal',
    'providerInstanceId',
    'runId',
    'tenantRef',
  ],
  'verify-reauth/verified.response.json': ['outcome'],
  'verify-reauth/not-completed.response.json': ['outcome'],
  'verify-reauth/access-revoked.response.json': ['outcome'],
  'verify-reauth/account-mismatch.response.json': ['outcome'],
  'list/request.json': ['principal', 'tenantRef'],
  'list/response.json': ['connections'],
  'list/denied.response.json': ['reason', 'status'],
  'revoke/request.json': ['connectionId', 'principal', 'tenantRef'],
  'revoke/revoked.response.json': ['connectionId', 'status'],
  'revoke/revocation-pending.response.json': [
    'connectionId',
    'retryable',
    'status',
  ],
  'revoke/denied.response.json': ['reason', 'status'],
  'oauth-exchange-callback/request.json': [
    'authorizationCode',
    'codeVerifier',
    'consentId',
    'expectedProviderAccountId',
    'principalId',
    'providerInstanceId',
    'redirectUri',
    'tenantId',
  ],
  'oauth-exchange-callback/response.json': [
    'connectionId',
    'generation',
    'grantedScopes',
    'providerInstanceId',
    'status',
  ],
  'oauth-exchange-callback/denied.response.json': ['reason', 'status'],
  'oauth-exchange-callback/exchange-in-progress.response.json': ['code'],
  'redaction/exchange-wire-lease.json': [
    'accessToken',
    'destinationOrigin',
    'expiresAtUtc',
    'grantedScopes',
    'issuedAtUtc',
    'protocolVersion',
    'tokenType',
  ],
  'redaction/exchange-wire-lease.redacted.json': [
    'destinationOrigin',
    'expiresAtUtc',
    'grantedScopes',
    'issuedAtUtc',
    'protocolVersion',
    'redacted',
    'tokenType',
  ],
  'redaction/secret-envelope.redacted.json': [
    'boundOrigin',
    'expiresAt',
    'redacted',
    'referenceId',
  ],
};

describe('token broker golden protocol fixtures', () => {
  const manifest = loadManifest();
  const parsedFixtures = new Map(
    manifest.fixtures.map(entry => [
      entry.path,
      parseJson(join(fixtureRoot, entry.path)),
    ]),
  );

  it('lists every fixture exactly once with valid SHA-256 evidence', async () => {
    expect(manifest.protocolVersion).toBe('1');
    expect(new Set(manifest.fixtures.map(entry => entry.path)).size).toBe(
      manifest.fixtures.length,
    );
    const manifestPaths = manifest.fixtures.map(entry => entry.path).sort();
    const fixturePaths = collectJsonFiles(fixtureRoot).filter(
      path => path !== 'fixture-manifest.json',
    );
    expect(manifestPaths).toEqual(fixturePaths);
    for (const entry of manifest.fixtures) {
      const bytes = readFileSync(join(fixtureRoot, entry.path));
      const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
      const digestHex = [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('');
      expect(
        digestHex,
        entry.path,
      ).toBe(entry.sha256);
    }
  });

  it('uses exact closed key sets and the frozen discriminants', () => {
    for (const entry of manifest.fixtures) {
      const expectedKeys = topLevelKeys[entry.path];
      expect(expectedKeys, `missing schema for ${entry.path}`).toBeDefined();
      if (!expectedKeys) {
        continue;
      }
      expectExactKeys(parsedFixtures.get(entry.path), expectedKeys, entry.path);
    }

    const exchangeGrant = expectExactKeys(
      parsedFixtures.get('exchange/granted.response.json'),
      ['lease', 'status'],
      'exchange grant',
    );
    expect(exchangeGrant['status']).toBe('granted');
    const lease = expectExactKeys(
      exchangeGrant['lease'],
      [
        'accessToken',
        'destinationOrigin',
        'expiresAtUtc',
        'grantedScopes',
        'issuedAtUtc',
        'protocolVersion',
        'tokenType',
      ],
      'exchange wire lease',
    );
    expect(lease['protocolVersion']).toBe('1');
    expect(lease['destinationOrigin']).toBe('https://api.github.example');

    const exchangeRequest = requireRecord(
      parsedFixtures.get('exchange/granted.request.json'),
      'exchange request',
    );
    expectPrincipal(exchangeRequest['principal'], 'exchange principal');
    expectExactKeys(
      exchangeRequest['destination'],
      ['origin', 'providerInstanceId'],
      'exchange destination',
    );

    const lookup = requireRecord(
      parsedFixtures.get('lookup/owned.response.json'),
      'lookup response',
    );
    expectPrincipal(lookup['principal'], 'lookup principal');
    expect(lookup['status']).toBe('connected');

    const list = requireRecord(
      parsedFixtures.get('list/response.json'),
      'list response',
    );
    const summaries = requireArray(list['connections'], 'list connections');
    expect(summaries).toHaveLength(1);
    expectExactKeys(
      summaries[0],
      [
        'connectionId',
        'grantedScopes',
        'lastUsedAtUtc',
        'providerAccountDisplay',
        'providerInstanceId',
        'standing',
        'status',
      ],
      'list connection',
    );
  });

  it('rejects unknown fields at the fixture schema boundary', () => {
    const wire: TokenBrokerWireLease = {
      protocolVersion: '1',
      issuedAtUtc: '2030-01-01T00:00:00.000Z',
      expiresAtUtc: '2030-01-01T00:05:00.000Z',
      accessToken: 'fixture-exchange-token-01',
      tokenType: 'Bearer',
      destinationOrigin: 'https://api.github.example',
      grantedScopes: ['repo:read'],
    };
    const withExtra = {
      ...wire,
      undocumented: true,
    };

    expect(() =>
      expectExactKeys(
        withExtra,
        [
          'accessToken',
          'destinationOrigin',
          'expiresAtUtc',
          'grantedScopes',
          'issuedAtUtc',
          'protocolVersion',
          'tokenType',
        ],
        'wire lease with extra field',
      ),
    ).toThrow();
  });

  it('freezes each status-to-HTTP mapping', () => {
    const expectedStatuses = {
      'exchange/granted.response.json': 200,
      'exchange/denied-binding.response.json': 404,
      'exchange/access-lost.response.json': 409,
      'lookup/owned.response.json': 200,
      'lookup/denied.response.json': 404,
      'verify-reauth/verified.response.json': 200,
      'verify-reauth/not-completed.response.json': 200,
      'verify-reauth/access-revoked.response.json': 403,
      'verify-reauth/account-mismatch.response.json': 200,
      'list/response.json': 200,
      'list/denied.response.json': 404,
      'revoke/revoked.response.json': 200,
      'revoke/revocation-pending.response.json': 202,
      'revoke/denied.response.json': 404,
      'oauth-exchange-callback/response.json': 200,
      'oauth-exchange-callback/denied.response.json': 403,
      'oauth-exchange-callback/exchange-in-progress.response.json': 409,
    } satisfies Readonly<Record<string, number>>;

    for (const [path, status] of Object.entries(expectedStatuses)) {
      const entry = manifest.fixtures.find(candidate => candidate.path === path);
      expect(entry?.expectedHttpStatus, path).toBe(status);
    }
  });

  it('keeps partial revocation distinct from honest completion', () => {
    const pending = requireRecord(
      parsedFixtures.get('revoke/revocation-pending.response.json'),
      'pending revocation',
    );
    const manifestEntry = manifest.fixtures.find(
      entry => entry.path === 'revoke/revocation-pending.response.json',
    );

    expect(pending['status']).toBe('revocation_pending');
    expect(pending['status']).not.toBe('revoked');
    expect(pending['retryable']).toBe(true);
    expect(manifestEntry?.expectedHttpStatus).toBe(202);
  });

  it('keeps redaction fixtures free of secret canaries and fields', () => {
    const forbiddenKeys = [
      'accessToken',
      'refreshToken',
      'clientSecret',
      'authorizationCode',
      'codeVerifier',
      'ciphertext',
      'wrappedKey',
      'wrappedDek',
    ];
    for (const path of [
      'redaction/exchange-wire-lease.redacted.json',
      'redaction/secret-envelope.redacted.json',
      'oauth-exchange-callback/response.json',
      'oauth-exchange-callback/denied.response.json',
      'oauth-exchange-callback/exchange-in-progress.response.json',
    ]) {
      const value = parsedFixtures.get(path);
      const serialized = JSON.stringify(value);
      expect(serialized).not.toContain('fixture-exchange-token-01');
      const record = requireRecord(value, path);
      for (const forbiddenKey of forbiddenKeys) {
        expect(record).not.toHaveProperty(forbiddenKey);
      }
    }
  });
});
