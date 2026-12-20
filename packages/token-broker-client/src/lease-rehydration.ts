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
  createSecretEnvelope,
  type CredentialLease,
} from '@ai-crew-suite/workflow-core';
import type { TokenBrokerWireLease } from './contracts.js';
import { protocolError } from './errors.js';
import {
  canonicalDate,
  exactRecord,
  hasControlCharacter,
  parseSafeHttpUrl,
  stringArray,
  stringValue,
  utf8Length,
} from './validation.js';

const WIRE_KEYS = [
  'protocolVersion',
  'issuedAtUtc',
  'expiresAtUtc',
  'accessToken',
  'tokenType',
  'destinationOrigin',
  'grantedScopes',
];

function stableReference(
  protocolVersion: string,
): string {
  return `lease-p0-${protocolVersion.padStart(2, '0')}`;
}

function validScopes(value: unknown): readonly string[] | undefined {
  const scopes = stringArray(value);
  if (
    !scopes ||
    scopes.length < 1 ||
    scopes.length > 64 ||
    new Set(scopes).size !== scopes.length
  ) {
    return undefined;
  }
  if (scopes.some(scope =>
    scope !== scope.trim() ||
    scope.length === 0 ||
    utf8Length(scope) > 256 ||
    hasControlCharacter(scope)
  )) {
    return undefined;
  }
  return Object.freeze([...scopes]);
}

function validateWireLease(value: unknown): {
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: readonly string[];
  readonly protocolVersion: '1';
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
} | undefined {
  const record = exactRecord(value, WIRE_KEYS);
  if (!record || record['protocolVersion'] !== '1') return undefined;
  const issuedAtUtc = stringValue(record['issuedAtUtc']);
  const expiresAtUtc = stringValue(record['expiresAtUtc']);
  const accessToken = stringValue(record['accessToken']);
  const tokenType = stringValue(record['tokenType']);
  const destinationOrigin = stringValue(record['destinationOrigin']);
  const grantedScopes = validScopes(record['grantedScopes']);
  if (
    issuedAtUtc === undefined ||
    expiresAtUtc === undefined ||
    accessToken === undefined ||
    tokenType === undefined ||
    destinationOrigin === undefined ||
    grantedScopes === undefined
  ) {
    return undefined;
  }
  const issuedAt = canonicalDate(issuedAtUtc);
  const expiresAt = canonicalDate(expiresAtUtc);
  const origin = parseSafeHttpUrl(destinationOrigin, true, false);
  if (
    !issuedAt ||
    !expiresAt ||
    issuedAt.getTime() >= expiresAt.getTime() ||
    !origin ||
    origin.origin !== destinationOrigin ||
    origin.pathname !== '/' ||
    origin.search.length > 0
  ) {
    return undefined;
  }
  const accessTokenBytes = utf8Length(accessToken);
  const tokenTypeBytes = utf8Length(tokenType);
  if (
    accessToken !== accessToken.trim() ||
    accessTokenBytes < 1 ||
    accessTokenBytes > 16_384 ||
    tokenType !== tokenType.trim() ||
    tokenTypeBytes < 1 ||
    tokenTypeBytes > 64 ||
    hasControlCharacter(tokenType)
  ) {
    return undefined;
  }
  return {
    protocolVersion: '1',
    issuedAtUtc,
    expiresAtUtc,
    issuedAt,
    expiresAt,
    accessToken,
    tokenType,
    destinationOrigin,
    grantedScopes,
  };
}

/** Converts one validated wire lease into the sole P1 runtime credential envelope. */
export function rehydrateCredentialLease(
  wireLease: TokenBrokerWireLease,
): CredentialLease {
  const validated = validateWireLease(wireLease);
  if (!validated) {
    throw protocolError();
  }
  const referenceId = stableReference(
    validated.protocolVersion,
  );
  const credential = createSecretEnvelope(
    referenceId,
    validated.destinationOrigin,
    validated.expiresAt,
    {
      accessToken: validated.accessToken,
      tokenType: validated.tokenType,
      grantedScopes: validated.grantedScopes,
      issuedAt: validated.issuedAt,
    },
  );
  return Object.freeze({
    status: 'granted',
    credential,
    expiresAt: new Date(validated.expiresAt.getTime()),
  });
}
