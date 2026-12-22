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
import type { VaultKvV2Mapping } from './config.js';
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
const KV_DATA_KEYS = ['data', 'metadata'];
const METADATA_KEYS = [
  'created_time',
  'deletion_time',
  'destroyed',
  'version',
  'custom_metadata',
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

function secretValue(
  value: unknown,
  field: string,
): string | undefined {
  const response = closedRecord(value, RESPONSE_KEYS, ['data']);
  const kvData = response
    ? closedRecord(response['data'], KV_DATA_KEYS, ['data', 'metadata'])
    : undefined;
  const metadata = kvData
    ? closedRecord(kvData['metadata'], METADATA_KEYS, ['version'])
    : undefined;
  const secret = kvData && isRecord(kvData['data'])
    ? kvData['data']
    : undefined;
  const selected = secret?.[field];
  if (
    metadata === undefined ||
    selected === undefined ||
    typeof selected !== 'string' ||
    selected.length === 0 ||
    selected.length > 16_384 ||
    selected !== selected.trim() ||
    /[\u0000-\u001f\u007f]/u.test(selected)
  ) {
    return undefined;
  }
  return selected;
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
  const connectionId = intent.connectionId;
  if (connectionId === undefined) {
    throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_INVALID');
  }
  return Object.freeze({
    status: 'access_lost',
    reason,
    connectionId,
  });
}

/** Resolves one closed KV-v2 fetch into a validated protocol-v1 wire lease. */
export function createKvV2WireLease(
  intent: CredentialIntent,
  mapping: VaultKvV2Mapping,
  result: VaultRestFetchResult,
  issuedAt: Date,
): TokenBrokerWireLease | CredentialLease {
  if (result.status === 'denied') return deniedResult();
  if (result.status === 'access_lost') {
    return accessLostResult(intent, result.reason);
  }
  const value = secretValue(result.response.value, mapping.secretField);
  if (value === undefined) throw malformed();
  const expiresAt = new Date(
    issuedAt.getTime() + mapping.leaseTtlSeconds * 1_000,
  );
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
    accessToken: value,
    tokenType: mapping.tokenType,
    destinationOrigin: mapping.destinationOrigin,
    grantedScopes: [...mapping.requiredPermissions],
  });
}
