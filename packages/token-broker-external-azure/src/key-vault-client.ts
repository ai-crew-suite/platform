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
  rehydrateCredentialLease,
  TokenBrokerClientError,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import type {
  AccessLossReason,
  CredentialIntent,
  CredentialLease,
} from '@ai-crew-suite/workflow-core';
import {
  exactRecord,
  isRecord,
  type AzureSecretMapping,
  type AzureSecretTransport,
  type ParsedAzureExternalBrokerConfig,
} from './config.js';

const INTENT_KEYS = [
  'runId',
  'operationKey',
  'attempt',
  'tenantRef',
  'principal',
  'capabilityId',
  'standing',
  'connectionId',
  'providerAccountId',
  'destination',
  'requiredPermissions',
  'allowedOrigins',
];
const WIRE_KEYS = [
  'protocolVersion',
  'issuedAtUtc',
  'expiresAtUtc',
  'accessToken',
  'tokenType',
  'destinationOrigin',
  'grantedScopes',
];
const TAG_ACCOUNT = 'ai-crew-suite-vault-account-id';
const TAG_SUBSCRIPTION = 'ai-crew-suite-subscription-id';
const TAG_REGION = 'ai-crew-suite-region';
const CONTROL = /[\u0000-\u001f\u007f]/u;

type ParsedSecret =
  | {
      readonly status: 'granted';
      readonly lease: CredentialLease;
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
      readonly connectionId: string;
    }
  | {
      readonly status: 'denied';
      readonly reason: 'connection_unavailable';
    };

function invalidRequest(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_CONFIG_INVALID', 400);
}

function protocolInvalid(): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_INVALID');
}

function unavailable(status?: number): TokenBrokerClientError {
  return new TokenBrokerClientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE', status);
}

function safeString(value: unknown, maximum: number): string | undefined {
  return typeof value === 'string' &&
    value.length > 0 &&
    value === value.trim() &&
    value.length <= maximum &&
    !CONTROL.test(value)
    ? value
    : undefined;
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length &&
    left.every(item => right.includes(item));
}

function stringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 64) {
    return undefined;
  }
  const result: string[] = [];
  for (const candidate of value) {
    const parsed = safeString(candidate, 256);
    if (!parsed || result.includes(parsed)) return undefined;
    result.push(parsed);
  }
  return Object.freeze(result);
}

function validDate(value: unknown): Date | undefined {
  if (!(value instanceof Date)) return undefined;
  const milliseconds = value.getTime();
  return Number.isNaN(milliseconds)
    ? undefined
    : new Date(milliseconds);
}

function principalIsValid(value: unknown): boolean {
  const record = isRecord(value) ? value : undefined;
  if (!record) return false;
  if (record['kind'] === 'user') {
    return exactRecord(record, ['kind', 'entityRef']) !== undefined &&
      safeString(record['entityRef'], 512) !== undefined;
  }
  if (record['kind'] === 'service') {
    return exactRecord(record, ['kind', 'servicePrincipalId']) !== undefined &&
      safeString(record['servicePrincipalId'], 512) !== undefined;
  }
  return false;
}

function standingIsValid(value: unknown): boolean {
  if (
    value === 'user' ||
    value === 'service' ||
    value === 'service+actor'
  ) {
    return true;
  }
  const record = exactRecord(value, ['kind', 'scope']);
  if (!record || record['kind'] === 'user') {
    return exactRecord(value, ['kind']) !== undefined;
  }
  return (
    (record['kind'] === 'service' || record['kind'] === 'service+actor') &&
    safeString(record['scope'], 512) !== undefined
  );
}

function mappingForIntent(
  config: ParsedAzureExternalBrokerConfig,
  intent: CredentialIntent,
): AzureSecretMapping | undefined {
  const record = exactRecord(intent, INTENT_KEYS);
  const destination = isRecord(record?.['destination'])
    ? exactRecord(record['destination'], [
        'providerInstanceId',
        'origin',
      ])
    : undefined;
  if (
    !record ||
    INTENT_KEYS.some(key =>
      !key.includes('connectionId') &&
      !key.includes('providerAccountId') &&
      !key.includes('allowedOrigins') &&
      !Object.hasOwn(record, key)
    ) ||
    safeString(record['runId'], 512) === undefined ||
    safeString(record['operationKey'], 512) === undefined ||
    typeof record['attempt'] !== 'number' ||
    !Number.isSafeInteger(record['attempt']) ||
    record['attempt'] < 1 ||
    record['attempt'] > 100 ||
    safeString(record['tenantRef'], 256) === undefined ||
    !principalIsValid(record['principal']) ||
    safeString(record['capabilityId'], 256) === undefined ||
    !standingIsValid(record['standing']) ||
    !destination ||
    safeString(destination['providerInstanceId'], 256) === undefined ||
    safeString(destination['origin'], 2_048) === undefined ||
    !stringList(record['requiredPermissions'])
  ) {
    throw invalidRequest();
  }
  const providerInstanceId = destination['providerInstanceId'];
  const destinationOrigin = destination['origin'];
  const providerAccountId = record['providerAccountId'];
  const tenantRef = record['tenantRef'];
  const connectionId = record['connectionId'];
  const allowedOrigins = record['allowedOrigins'];
  if (
    connectionId !== undefined &&
    safeString(connectionId, 512) === undefined
  ) {
    throw invalidRequest();
  }
  if (
    allowedOrigins !== undefined &&
    (!Array.isArray(allowedOrigins) ||
      allowedOrigins.length !== 1 ||
      allowedOrigins[0] !== destinationOrigin)
  ) {
    throw invalidRequest();
  }
  const scopes = stringList(record['requiredPermissions']);
  if (!scopes) throw invalidRequest();
  for (const candidate of config.secrets) {
    if (
      candidate.tenantRef === tenantRef &&
      candidate.providerInstanceId === providerInstanceId &&
      candidate.destinationOrigin === destinationOrigin &&
      candidate.providerAccountId === providerAccountId &&
      sameStrings(candidate.grantedScopes, scopes)
    ) {
      return candidate;
    }
  }
  throw invalidRequest();
}

function statusFromSdkError(error: unknown): {
  readonly status: 'denied' | 'access_lost' | 'unavailable';
  readonly httpStatus: number | undefined;
} {
  const record = isRecord(error) ? error : undefined;
  const code = record !== undefined ? record['code'] : undefined;
  const statusCode = record !== undefined ? record['statusCode'] : undefined;
  if (
    code === 'SecretNotFound' ||
    code === 'Forbidden' ||
    statusCode === 401 ||
    statusCode === 403 ||
    statusCode === 404
  ) {
    return { status: 'denied', httpStatus: undefined };
  }
  if (code === 'SecretDisabled' || statusCode === 410) {
    return { status: 'access_lost', httpStatus: undefined };
  }
  return {
    status: 'unavailable',
    httpStatus: typeof statusCode === 'number' ? statusCode : undefined,
  };
}

async function runSecretOperation(
  transport: AzureSecretTransport,
  mapping: AzureSecretMapping,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  if (signal.aborted) {
    throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
  }
  const controller = new AbortController();
  let timeout = false;
  let settled = false;
  let rejectAbort: ((error: TokenBrokerClientError) => void) | undefined;
  const abort = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => {
    if (settled) return;
    settled = true;
    controller.abort('caller');
    rejectAbort?.(
      new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED'),
    );
  };
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    timeout = true;
    controller.abort('timeout');
    rejectAbort?.(
      new TokenBrokerClientError('TOKEN_BROKER_REQUEST_TIMEOUT'),
    );
  }, timeoutMs);
  try {
    const operation = transport.getSecret(
      mapping.secretName,
      mapping.secretVersion,
      Object.freeze({
        abortSignal: controller.signal,
        timeoutMs,
      }),
    );
    return await Promise.race([operation, abort]);
  } catch (error) {
    if (timeout && !(error instanceof TokenBrokerClientError)) {
      throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_TIMEOUT');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    settled = true;
  }
}

function canonicalDate(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? undefined
    : parsed;
}

function wireLease(
  value: unknown,
  maximumSecretBytes: number,
): TokenBrokerWireLease {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value, 'utf8') > maximumSecretBytes
  ) {
    throw protocolInvalid();
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    throw protocolInvalid();
  }
  const record = exactRecord(decoded, WIRE_KEYS);
  if (
    !record ||
    !WIRE_KEYS.every(key => Object.hasOwn(record, key)) ||
    record['protocolVersion'] !== '1'
  ) {
    throw protocolInvalid();
  }
  const issuedAtUtc = safeString(record['issuedAtUtc'], 64);
  const expiresAtUtc = safeString(record['expiresAtUtc'], 64);
  const accessToken = safeString(record['accessToken'], 16_384);
  const tokenType = safeString(record['tokenType'], 64);
  const destinationOrigin = safeString(record['destinationOrigin'], 2_048);
  const grantedScopes = stringList(record['grantedScopes']);
  if (
    issuedAtUtc === undefined ||
    expiresAtUtc === undefined ||
    accessToken === undefined ||
    tokenType === undefined ||
    destinationOrigin === undefined ||
    grantedScopes === undefined ||
    canonicalDate(issuedAtUtc) === undefined ||
    canonicalDate(expiresAtUtc) === undefined
  ) {
    throw protocolInvalid();
  }
  return Object.freeze({
    protocolVersion: '1',
    issuedAtUtc,
    expiresAtUtc,
    accessToken,
    tokenType,
    destinationOrigin,
    grantedScopes: [...grantedScopes],
  });
}

function parseSecret(
  value: unknown,
  config: ParsedAzureExternalBrokerConfig,
  mapping: AzureSecretMapping,
  intent: CredentialIntent,
  now: Date,
): ParsedSecret {
  const record = isRecord(value) ? value : undefined;
  const properties = isRecord(record?.['properties'])
    ? record['properties']
    : undefined;
  if (!record || !properties) throw protocolInvalid();
  const id = safeString(record['id'], 4_096);
  const name = safeString(record['name'], 127);
  const version = safeString(properties['version'], 64);
  const enabled = properties['enabled'];
  const expiresOn = validDate(properties['expiresOn']);
  const notBefore = validDate(properties['notBefore']);
  const tags = isRecord(properties['tags']) ? properties['tags'] : undefined;
  const expectedId =
    `${config.pinnedVaultOrigin}/secrets/${mapping.secretName}/` +
    mapping.secretVersion;
  if (
    id !== expectedId ||
    name !== mapping.secretName ||
    version !== mapping.secretVersion ||
    expiresOn === undefined ||
    tags === undefined ||
    tags[TAG_ACCOUNT] !== config.vaultAccount ||
    tags[TAG_SUBSCRIPTION] !== config.subscriptionId ||
    tags[TAG_REGION] !== mapping.region
  ) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'provider_account_mismatch',
      connectionId: intent.connectionId ?? '',
    });
  }
  if (enabled !== true) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'security_revoked',
      connectionId: intent.connectionId ?? '',
    });
  }
  if (expiresOn.getTime() <= now.getTime()) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'expired_no_refresh',
      connectionId: intent.connectionId ?? '',
    });
  }
  if (notBefore !== undefined && notBefore.getTime() > now.getTime()) {
    return Object.freeze({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  }
  const lease = wireLease(record['value'], config.maximumSecretBytes);
  const wireExpiry = canonicalDate(lease.expiresAtUtc);
  if (wireExpiry !== undefined && wireExpiry.getTime() <= now.getTime()) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'expired_no_refresh',
      connectionId: intent.connectionId ?? '',
    });
  }
  if (
    lease.destinationOrigin !== mapping.destinationOrigin ||
    !sameStrings(lease.grantedScopes, mapping.grantedScopes) ||
    wireExpiry === undefined
  ) {
    return Object.freeze({
      status: 'access_lost',
      reason: 'provider_account_mismatch',
      connectionId: intent.connectionId ?? '',
    });
  }
  if (wireExpiry.getTime() > expiresOn.getTime()) throw protocolInvalid();
  return Object.freeze({
    status: 'granted',
    lease: rehydrateCredentialLease(lease),
  });
}

function sdkFailure(
  error: unknown,
  intent: CredentialIntent,
): CredentialLease {
  const classification = statusFromSdkError(error);
  if (classification.status === 'denied') {
    return Object.freeze({
      status: 'denied',
      reason: 'connection_unavailable',
    });
  }
  if (classification.status === 'access_lost') {
    return Object.freeze({
      status: 'access_lost',
      reason: 'security_revoked',
      connectionId: intent.connectionId ?? '',
    });
  }
  throw unavailable(classification.httpStatus);
}

/** Creates the exact acquire and resolve implementation for pinned Azure secrets. */
export function createAzureAcquirePort(
  config: ParsedAzureExternalBrokerConfig,
  transport: AzureSecretTransport,
  now: () => Date,
): ExternalAcquirePort {
  const acquire = async (
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> => {
    const mapping = mappingForIntent(config, intent);
    if (!mapping) throw invalidRequest();
    let response: unknown;
    try {
      response = await runSecretOperation(
        transport,
        mapping,
        signal,
        config.timeoutMs,
      );
    } catch (error) {
      if (
        error instanceof TokenBrokerClientError &&
        (error.code === 'TOKEN_BROKER_REQUEST_ABORTED' ||
          error.code === 'TOKEN_BROKER_REQUEST_TIMEOUT')
      ) {
        throw error;
      }
      return sdkFailure(error, intent);
    }
    const parsed = parseSecret(
      response,
      config,
      mapping,
      intent,
      now(),
    );
    return parsed.status === 'granted'
      ? parsed.lease
      : parsed;
  };
  return Object.freeze({
    acquire,
    resolve: acquire,
  });
}

/** Exact acquisition methods exposed in the external bundle. */
export interface ExternalAcquirePort {
  acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
  resolve(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}

