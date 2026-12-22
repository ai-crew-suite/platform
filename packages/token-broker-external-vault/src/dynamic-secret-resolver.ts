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
  TokenBrokerClientError,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import type {
  CredentialIntent,
  CredentialLease,
} from '@ai-crew-suite/workflow-core';
import type { VaultDynamicSecretMapping } from './config.js';
import type { VaultRestFetchResult } from './vault-rest-client.js';

interface UnknownRecord extends Readonly<Record<string, unknown>> {}

const RESPONSE_KEYS = [
  'request_id',
  'lease_id',
  'renewable',
  'lease_duration',
  'data',
  'wrap_info',
  'warnings',
  'auth',
  'mount_type',
];

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closedRecord(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
): UnknownRecord | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(key => typeof key !== 'string' || !allowed.includes(key)) ||
    required.some(key => !Object.hasOwn(value, key))
  ) {
    return undefined;
  }
  return value;
}

function malformed(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_MALFORMED');
}

function projectCredentials(
  value: unknown,
  fields: readonly string[],
): string | undefined {
  const response = closedRecord(value, RESPONSE_KEYS, [
    'data',
    'lease_duration',
  ]);
  const data = response && isRecord(response['data'])
    ? response['data']
    : undefined;
  if (data === undefined) return undefined;
  const projected: Record<string, string> = {};
  for (const field of fields) {
    const selected = data[field];
    if (
      typeof selected !== 'string' ||
      selected.length === 0 ||
      selected.length > 16_384
    ) {
      return undefined;
    }
    projected[field] = selected;
  }
  return JSON.stringify(projected);
}

function deniedResult(): CredentialLease {
  return Object.freeze({
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

function accessLostResult(
  intent: CredentialIntent,
  reason: Extract<
    CredentialLease,
    { readonly status: 'access_lost' }
  >['reason'],
): CredentialLease {
  if (intent.connectionId === undefined) {
    throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_INVALID');
  }
  return Object.freeze({
    status: 'access_lost',
    reason,
    connectionId: intent.connectionId,
  });
}

/** Resolves one dynamic response while excluding all Vault lease metadata. */
export function createDynamicSecretWireLease(
  intent: CredentialIntent,
  mapping: VaultDynamicSecretMapping,
  result: VaultRestFetchResult,
  issuedAt: Date,
  maxTtlSeconds: number,
): TokenBrokerWireLease | CredentialLease {
  if (result.status === 'denied') return deniedResult();
  if (result.status === 'access_lost') {
    return accessLostResult(intent, result.reason);
  }
  const response = result.response.value;
  const record = closedRecord(response, RESPONSE_KEYS, [
    'data',
    'lease_duration',
  ]);
  const duration = record?.['lease_duration'];
  if (
    typeof duration !== 'number' ||
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    duration > maxTtlSeconds
  ) {
    throw malformed();
  }
  const accessToken = projectCredentials(response, mapping.credentialFields);
  if (accessToken === undefined) throw malformed();
  const expiresAt = new Date(issuedAt.getTime() + duration * 1_000);
  if (
    Number.isNaN(expiresAt.getTime()) ||
    expiresAt.getTime() <= issuedAt.getTime()
  ) {
    throw malformed();
  }
  return Object.freeze({
    protocolVersion: '1',
    issuedAtUtc: issuedAt.toISOString(),
    expiresAtUtc: expiresAt.toISOString(),
    accessToken,
    tokenType: mapping.tokenType,
    destinationOrigin: mapping.destinationOrigin,
    grantedScopes: [...mapping.requiredPermissions],
  });
}
