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
import type {
  PrincipalRef,
  StandingMode,
  TenantRef,
} from '../identity/contracts.js';

/** Intent-bound credential request for one capability operation. */
export interface CredentialIntent {
  readonly runId: string;
  readonly operationKey: string;
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly capabilityId: string;
  readonly standing: StandingMode;
  readonly connectionId?: string;
  readonly providerAccountId?: string;
  readonly destination: {
    readonly providerInstanceId: string;
    readonly origin: string;
  };
  readonly requiredPermissions: readonly string[];
  readonly allowedOrigins?: readonly string[];
}

/** Classification of credential or connection access loss. */
export type AccessLossReason =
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

/** Transient credential result with no generic token lookup API. */
export type CredentialLease =
  | {
      readonly status: 'granted';
      readonly credential: SecretEnvelope;
      readonly expiresAt: Date;
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
      readonly connectionId: string;
    }
  | {
      readonly status: 'denied';
      readonly reason:
        | 'tenant_mismatch'
        | 'binding_mismatch'
        | 'standing_not_permitted'
        | 'destination_not_bound'
        | 'connection_unavailable';
    };

/** Isolated credential exchange service port. */
export interface TokenBroker {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/** In-memory redacted secret envelope with origin and expiry binding. */
export interface SecretEnvelope {
  readonly referenceId: string;
  readonly boundOrigin: string;
  readonly expiresAt: Date;
  toJSON(): {
    readonly referenceId: string;
    readonly boundOrigin: string;
    readonly expiresAt: string;
    readonly redacted: true;
  };
  toString(): string;
}

/** Secret carrier accepted only by the privileged envelope factory and rehydrator. */
export interface SecretEnvelopeSecret {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
  readonly issuedAt: Date;
}

/** Minimum secret projection exposed synchronously to a trusted egress consumer. */
export interface SecretEnvelopeSecretProjection {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
}

const secretEnvelopeSecrets =
  new WeakMap<SecretEnvelope, SecretEnvelopeSecret>();
const secretEnvelopeBrand = Symbol.for('@ai-crew-suite/SecretEnvelope');
const inspectSymbol = Symbol.for('nodejs.util.inspect.custom');
const envelopeRedaction = '[REDACTED SecretEnvelope]';

class PrivateSecretEnvelope implements SecretEnvelope {
  public readonly [secretEnvelopeBrand]: true = true;

  public constructor(
    public readonly referenceId: string,
    public readonly boundOrigin: string,
    public readonly expiresAt: Date,
  ) {}

  public toJSON(): {
    readonly referenceId: string;
    readonly boundOrigin: string;
    readonly expiresAt: string;
    readonly redacted: true;
  } {
    return {
      referenceId: this.referenceId,
      boundOrigin: this.boundOrigin,
      expiresAt: this.expiresAt.toISOString(),
      redacted: true,
    };
  }

  public toString(): string {
    return envelopeRedaction;
  }

  public [inspectSymbol](): string {
    return envelopeRedaction;
  }
}

function validateEnvelopeMetadata(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
): void {
  if (referenceId.trim().length === 0) {
    throw new TypeError('SecretEnvelope referenceId is required');
  }
  if (boundOrigin.trim().length === 0) {
    throw new TypeError('SecretEnvelope boundOrigin is required');
  }
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
    throw new TypeError('SecretEnvelope expiresAt must be a valid Date');
  }
}

function copyEnvelopeSecret(secret: SecretEnvelopeSecret): SecretEnvelopeSecret {
  if (secret.accessToken.trim().length === 0) {
    throw new TypeError('SecretEnvelope access token is required');
  }
  if (secret.tokenType.trim().length === 0) {
    throw new TypeError('SecretEnvelope token type is required');
  }
  if (
    !(secret.issuedAt instanceof Date) ||
    Number.isNaN(secret.issuedAt.getTime())
  ) {
    throw new TypeError('SecretEnvelope issuedAt must be a valid Date');
  }
  if (
    secret.grantedScopes.length === 0 ||
    secret.grantedScopes.some(scope => scope.trim().length === 0) ||
    new Set(secret.grantedScopes).size !== secret.grantedScopes.length
  ) {
    throw new TypeError('SecretEnvelope granted scopes must be non-empty and unique');
  }
  return {
    accessToken: secret.accessToken,
    tokenType: secret.tokenType,
    grantedScopes: Object.freeze([...secret.grantedScopes]),
    issuedAt: new Date(secret.issuedAt.getTime()),
  } satisfies SecretEnvelopeSecret;
}

/** Creates a validated redacted credential envelope. */
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: SecretEnvelopeSecret,
): SecretEnvelope {
  validateEnvelopeMetadata(referenceId, boundOrigin, expiresAt);
  const envelope = new PrivateSecretEnvelope(
    referenceId,
    boundOrigin,
    new Date(expiresAt.getTime()),
  ) satisfies SecretEnvelope;
  if (secret) {
    const secretCopy = copyEnvelopeSecret(secret);
    if (referenceId.includes(secretCopy.accessToken)) {
      throw new TypeError('SecretEnvelope referenceId must not contain secret material');
    }
    secretEnvelopeSecrets.set(envelope, secretCopy);
  }
  return envelope;
}

/**
 * Uses one private carrier for a privileged capability-adapter HTTP egress call.
 *
 * Callers must validate the operation attempt separately and must not return
 * the projection or token. A production consumer is expected to consume the
 * projection synchronously while constructing the outbound request.
 */
export function consumeSecretEnvelope<T>(
  envelope: SecretEnvelope,
  destinationOrigin: string,
  consumer: (secret: SecretEnvelopeSecretProjection) => T,
): T {
  const secret = secretEnvelopeSecrets.get(envelope);
  if (!secret) {
    throw new TypeError('SecretEnvelope has no private credential carrier');
  }
  if (envelope.boundOrigin !== destinationOrigin) {
    throw new TypeError('SecretEnvelope destination origin mismatch');
  }
  if (!(envelope.expiresAt instanceof Date) || envelope.expiresAt.getTime() <= Date.now()) {
    throw new TypeError('SecretEnvelope is expired');
  }
  const projection = {
    accessToken: secret.accessToken,
    tokenType: secret.tokenType,
    grantedScopes: secret.grantedScopes,
  } satisfies SecretEnvelopeSecretProjection;
  const result = consumer(projection);
  if (Object.is(result, projection) || Object.is(result, secret.accessToken)) {
    throw new TypeError('Privileged consumer returned secret material');
  }
  return result;
}

/** Consumer-safe durable connection state. */
export type ConnectionStatus =
  | 'connected'
  | 'insufficient_permission'
  | 'expired'
  | 'revoked'
  | 'reconnect_required';

/** Supported credential custody ownership modes. */
export type CustodyMode =
  | 'kms-envelope-custody'
  | 'external-broker'
  | 'ephemeral-interactive';

/** A non-enumerating denial for connection lookup and management operations. */
export type ConnectionUnavailableResult = {
  readonly status: 'denied';
  readonly reason: 'connection_unavailable';
};

/** A closed non-secret connection summary suitable for connection management. */
export interface ConnectionSummary {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly standing: 'user' | 'service' | 'service+actor';
  readonly status: ConnectionStatus;
  readonly providerAccountDisplay: string;
  readonly grantedScopes: readonly string[];
  readonly lastUsedAtUtc: string;
}

/** Result of listing owned broker connections. */
export type ConnectionListResult =
  | {
      readonly connections: readonly ConnectionSummary[];
    }
  | ConnectionUnavailableResult;

/** Result of self-service connection revocation. */
export type RevocationResult =
  | {
      readonly status: 'revoked';
      readonly connectionId: string;
    }
  | {
      readonly status: 'revocation_pending';
      readonly connectionId: string;
      readonly retryable: true;
    }
  | ConnectionUnavailableResult;

/** Broker-internal OAuth callback result containing only non-secret metadata. */
export type OAuthCallbackExchangeResult =
  | {
      readonly status: 'completed';
      readonly connectionId: string;
      readonly providerInstanceId: string;
      readonly generation: number;
      readonly grantedScopes: readonly string[];
    }
  | {
      readonly status: 'denied';
      readonly reason: 'oauth_callback_denied';
    };

/** Normalizes standing for validation. */
function standingKind(standing: StandingMode): 'user' | 'service' | 'service+actor' {
  return typeof standing === 'string' ? standing : standing.kind;
}

/** Validates intent-bound credential acquisition invariants. */
export function validateCredentialIntent(
  intent: CredentialIntent,
  options: {
    readonly boundProviderInstanceId?: string;
    readonly boundOrigin?: string;
  } = {},
): readonly string[] {
  const diagnostics: string[] = [];
  if (intent.runId.trim().length === 0) {
    diagnostics.push('runId is required');
  }
  if (intent.operationKey.trim().length === 0) {
    diagnostics.push('operationKey is required');
  }
  if (standingKind(intent.standing) === 'user' && !intent.connectionId?.trim()) {
    diagnostics.push('connectionId is required for user standing');
  }
  if (
    options.boundProviderInstanceId &&
    intent.destination.providerInstanceId !== options.boundProviderInstanceId
  ) {
    diagnostics.push('destination providerInstanceId mismatch');
  }
  if (
    options.boundOrigin &&
    intent.destination.origin !== options.boundOrigin
  ) {
    diagnostics.push('destination origin mismatch');
  }
  if (
    intent.allowedOrigins &&
    !intent.allowedOrigins.includes(intent.destination.origin)
  ) {
    diagnostics.push('destination origin is not allowed');
  }
  return diagnostics;
}

/** Rejects invalid or mismatched credential intents. */
export function assertValidCredentialIntent(
  intent: CredentialIntent,
  options: Parameters<typeof validateCredentialIntent>[1] = {},
): void {
  const diagnostics = validateCredentialIntent(intent, options);
  if (diagnostics.length > 0) {
    throw new TypeError(`Invalid CredentialIntent: ${diagnostics.join('; ')}`);
  }
}
