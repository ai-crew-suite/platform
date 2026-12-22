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
  rehydrateCredentialLease,
  type ExternalSecretResolver,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import {
  assertValidCredentialIntent,
  type CredentialIntent,
  type CredentialLease,
  type TokenBroker,
} from '@ai-crew-suite/workflow-core';
import type {
  FrozenAwsExternalBrokerConfig,
  FrozenAwsSecretProviderMapping,
} from './config.js';

const TEXT_ENCODER = new TextEncoder();
const ACCESS_DENIAL_NAMES = [
  'AccessDenied',
  'AccessDeniedException',
  'DecryptionFailure',
  'ResourceNotFound',
  'ResourceNotFoundException',
  'UnrecognizedClientException',
  'InvalidClientTokenId',
  'ExpiredTokenException',
  'NotAuthorized',
  'NotAuthorizedException',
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

/** One exact, sovereignty-pinned Secrets Manager request. */
export interface AwsSecretsManagerRequest {
  readonly secretId: string;
  readonly accountId: string;
  readonly region: string;
  readonly endpoint: string;
  readonly signal: AbortSignal;
}

/** Closed normalized projection of one AWS Secrets Manager response. */
export interface AwsSecretsManagerSecretProjection {
  readonly status: 'secret';
  readonly secretArn?: string;
  readonly name?: string;
  readonly secretString?: string;
  readonly secretBinary?: Uint8Array;
}

/** Explicit normalized unavailability outcome for injected transports. */
export interface AwsSecretsManagerUnavailableProjection {
  readonly status: 'unavailable';
}

/** Explicit normalized access-loss outcome for injected transports. */
export interface AwsSecretsManagerAccessLossProjection {
  readonly status: 'access_lost';
  readonly reason:
    | 'expired_no_refresh'
    | 'refresh_rejected'
    | 'grant_revoked'
    | 'consent_expired'
    | 'provider_account_mismatch'
    | 'upstream_revoked'
    | 'scopes_downgraded'
    | 'insufficient_permission'
    | 'user_disconnected'
    | 'admin_revoked'
    | 'security_revoked';
}

/** Normalized result accepted by the provider from SDK or test transports. */
export type AwsSecretsManagerProjection =
  | AwsSecretsManagerSecretProjection
  | AwsSecretsManagerUnavailableProjection
  | AwsSecretsManagerAccessLossProjection;

/** Injectable boundary that returns only the approved secret projection. */
export interface AwsSecretsManagerTransport {
  getSecretValue(
    request: AwsSecretsManagerRequest,
  ): Promise<AwsSecretsManagerProjection>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function malformed(): never {
  throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_MALFORMED');
}

function tooLarge(): never {
  throw new TokenBrokerClientError('TOKEN_BROKER_RESPONSE_TOO_LARGE');
}

function denial(): CredentialLease {
  return Object.freeze({
    status: 'denied',
    reason: 'connection_unavailable',
  });
}

function accessLoss(
  intent: CredentialIntent,
  reason: AwsSecretsManagerAccessLossProjection['reason'],
): CredentialLease {
  return Object.freeze({
    status: 'access_lost',
    reason,
    connectionId:
      intent.connectionId ?? `provider:${intent.destination.providerInstanceId}`,
  });
}

function exactRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return malformed();
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(key => typeof key !== 'string') ||
    keys.length !== WIRE_KEYS.length ||
    !WIRE_KEYS.every(key => Object.hasOwn(value, key))
  ) {
    return malformed();
  }
  return value;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : malformed();
}

function parseScopes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    return malformed();
  }
  const scopes: string[] = [];
  for (const scope of value) {
    if (
      typeof scope !== 'string' ||
      scope.length === 0 ||
      scope !== scope.trim()
    ) {
      return malformed();
    }
    scopes.push(scope);
  }
  if (new Set(scopes).size !== scopes.length) return malformed();
  return scopes;
}

function parseWireLease(value: unknown): TokenBrokerWireLease {
  const record = exactRecord(value);
  return Object.freeze({
    protocolVersion: stringValue(record['protocolVersion']),
    issuedAtUtc: stringValue(record['issuedAtUtc']),
    expiresAtUtc: stringValue(record['expiresAtUtc']),
    accessToken: stringValue(record['accessToken']),
    tokenType: stringValue(record['tokenType']),
    destinationOrigin: stringValue(record['destinationOrigin']),
    grantedScopes: parseScopes(record['grantedScopes']),
  });
}

function sameScopes(
  granted: readonly string[],
  required: readonly string[],
): boolean {
  return granted.length === required.length &&
    granted.every((scope, index) => scope === required[index]);
}

function errorName(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const name = error['name'];
  return typeof name === 'string' ? name : undefined;
}

function deniedError(error: unknown): boolean {
  const name = errorName(error);
  if (name !== undefined && ACCESS_DENIAL_NAMES.includes(name)) return true;
  if (!isRecord(error)) return false;
  const code = error['code'];
  return typeof code === 'string' && ACCESS_DENIAL_NAMES.includes(code);
}

function assertProjectionIdentity(
  projection: AwsSecretsManagerSecretProjection,
  mapping: FrozenAwsSecretProviderMapping,
  config: FrozenAwsExternalBrokerConfig,
): void {
  if (mapping.secretArn !== undefined) {
    if (projection.secretArn !== mapping.secretArn) {
      throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_MISMATCH');
    }
    return;
  }
  if (
    projection.name !== mapping.secretId ||
    projection.secretArn === undefined
  ) {
    throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_MISMATCH');
  }
  const fields = projection.secretArn.split(':');
  if (
    fields.length < 7 ||
    fields[0] !== 'arn' ||
    fields[2] !== 'secretsmanager' ||
    fields[3] !== config.region ||
    fields[4] !== config.accountId ||
    fields[5] !== 'secret' ||
    fields[6]?.length === 0
  ) {
    throw new TokenBrokerClientError('TOKEN_BROKER_PROTOCOL_MISMATCH');
  }
}

/** AWS Secrets Manager acquisition implementation with no local fallback. */
export class AwsSecretsManagerClient
  implements TokenBroker, ExternalSecretResolver
{
  public constructor(
    private readonly config: FrozenAwsExternalBrokerConfig,
    private readonly transport: AwsSecretsManagerTransport,
  ) {}

  /** Acquires one exactly mapped and revalidated wire lease. */
  public async acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    const mapping = this.config.mappings.find(
      candidate =>
        candidate.providerInstanceId === intent.destination.providerInstanceId,
    );
    if (mapping === undefined) {
      throw new TypeError('TOKEN_BROKER_AWS_PROVIDER_MAPPING_MISSING');
    }
    assertValidCredentialIntent(intent, {
      boundProviderInstanceId: mapping.providerInstanceId,
      boundOrigin: mapping.destinationOrigin,
    });
    this.assertSovereignty(intent, mapping);
    let projection: AwsSecretsManagerProjection;
    try {
      projection = await this.withDeadline(signal, boundSignal =>
        this.transport.getSecretValue({
          secretId: mapping.secretId,
          accountId: this.config.accountId,
          region: this.config.region,
          endpoint: this.config.endpoint,
          signal: boundSignal,
        }),
      );
    } catch (error) {
      if (
        error instanceof TokenBrokerClientError &&
        (error.code === 'TOKEN_BROKER_REQUEST_ABORTED' ||
          error.code === 'TOKEN_BROKER_REQUEST_TIMEOUT')
      ) {
        throw error;
      }
      if (deniedError(error)) return denial();
      throw new TokenBrokerClientError('TOKEN_BROKER_UPSTREAM_UNAVAILABLE');
    }
    if (projection.status === 'unavailable') return denial();
    if (projection.status === 'access_lost') {
      return accessLoss(intent, projection.reason);
    }
    return this.project(intent, mapping, projection);
  }

  /** Provides the external-resolver spelling for the bundle. */
  public resolve(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease> {
    return this.acquire(intent, signal);
  }

  private assertSovereignty(
    intent: CredentialIntent,
    mapping: FrozenAwsSecretProviderMapping,
  ): void {
    if (
      !this.config.allowedRegions.includes(this.config.region) ||
      (intent.providerAccountId !== undefined &&
        intent.providerAccountId !== this.config.accountId) ||
      intent.destination.providerInstanceId !== mapping.providerInstanceId ||
      intent.destination.origin !== mapping.destinationOrigin ||
      intent.requiredPermissions.length === 0 ||
      new Set(intent.requiredPermissions).size !==
        intent.requiredPermissions.length
    ) {
      throw new TypeError('TOKEN_BROKER_AWS_SOVEREIGNTY_MISMATCH');
    }
  }

  private project(
    intent: CredentialIntent,
    mapping: FrozenAwsSecretProviderMapping,
    projection: AwsSecretsManagerSecretProjection,
  ): CredentialLease {
    assertProjectionIdentity(projection, mapping, this.config);
    const hasString = projection.secretString !== undefined;
    const hasBinary = projection.secretBinary !== undefined;
    if (hasString === hasBinary) return malformed();
    if (
      hasBinary &&
      (!this.config.allowSecretBinary || !(projection.secretBinary instanceof Uint8Array))
    ) {
      return malformed();
    }
    let jsonText: string;
    if (hasString) {
      const value = projection.secretString;
      if (value === undefined) return malformed();
      if (TEXT_ENCODER.encode(value).byteLength > this.config.maxSecretBytes) {
        return tooLarge();
      }
      jsonText = value;
    } else {
      const binary = projection.secretBinary;
      if (!(binary instanceof Uint8Array)) return malformed();
      if (binary.byteLength > this.config.maxSecretBytes) return tooLarge();
      try {
        jsonText = new TextDecoder('utf-8', { fatal: true }).decode(binary);
      } catch {
        return malformed();
      }
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(jsonText);
    } catch {
      return malformed();
    }
    const wire = parseWireLease(decoded);
    if (wire.destinationOrigin !== mapping.destinationOrigin) {
      return accessLoss(intent, 'provider_account_mismatch');
    }
    if (!sameScopes(wire.grantedScopes, intent.requiredPermissions)) {
      return accessLoss(intent, 'scopes_downgraded');
    }
    const expiresAt = new Date(wire.expiresAtUtc);
    if (
      Number.isNaN(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()
    ) {
      return accessLoss(intent, 'expired_no_refresh');
    }
    return rehydrateCredentialLease(wire);
  }

  private async withDeadline<T>(
    callerSignal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (callerSignal.aborted) {
      throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
    }
    const controller = new AbortController();
    let timedOut = false;
    const abortFromCaller = () => controller.abort();
    callerSignal.addEventListener('abort', abortFromCaller, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);
    try {
      return await operation(controller.signal);
    } catch (error) {
      if (callerSignal.aborted) {
        throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_ABORTED');
      }
      if (timedOut) {
        throw new TokenBrokerClientError('TOKEN_BROKER_REQUEST_TIMEOUT');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      callerSignal.removeEventListener('abort', abortFromCaller);
    }
  }
}
