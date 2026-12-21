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

/**
 * JSON-only protocol-v1 transport lease owned temporarily for P0 compatibility.
 *
 * @deprecated P1 moves this DTO to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface TokenBrokerWireLease {
  readonly protocolVersion: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: string[];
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

/**
 * Creates a validated redacted envelope with optional P0 compatibility custody.
 */
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: SecretEnvelopeSecret,
): SecretEnvelope;
/**
 * @deprecated P0 string-only compatibility is limited to synthetic legacy callers. Remove the overload in Phase P11 after those callers migrate.
 */
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: string,
): SecretEnvelope;
/** Implements the typed factory and narrowly retained P0 synthetic overload. */
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: SecretEnvelopeSecret | string,
): SecretEnvelope {
  validateEnvelopeMetadata(referenceId, boundOrigin, expiresAt);
  const envelope = new PrivateSecretEnvelope(
    referenceId,
    boundOrigin,
    new Date(expiresAt.getTime()),
  ) satisfies SecretEnvelope;
  if (typeof secret === 'string') {
    if (secret.trim().length === 0) {
      throw new TypeError('SecretEnvelope access token is required');
    }
    const legacySecret = {
      accessToken: secret,
      tokenType: 'Bearer',
      grantedScopes: ['p0-legacy-synthetic'],
      issuedAt: new Date(),
    } satisfies SecretEnvelopeSecret;
    const secretCopy = copyEnvelopeSecret(legacySecret);
    if (referenceId.includes(secretCopy.accessToken)) {
      throw new TypeError('SecretEnvelope referenceId must not contain secret material');
    }
    secretEnvelopeSecrets.set(envelope, secretCopy);
  } else if (secret) {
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

/**
 * Current durable connection state retained temporarily in the compatibility package.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export type ConnectionStatus =
  | 'connected'
  | 'insufficient_permission'
  | 'expired'
  | 'revoked'
  | 'reconnect_required';

/**
 * Safe connection metadata retained temporarily for run-binding consumers.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface ConnectionBindingMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status: ConnectionStatus;
}

/** Supported credential custody ownership modes. */
export type CustodyMode =
  | 'kms-envelope-custody'
  | 'external-broker'
  | 'ephemeral-interactive';

/**
 * Non-secret broker connection metadata retained temporarily for custody code.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface ConnectionMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly status: ConnectionStatus;
  readonly generation: number;
  readonly grantedPermissions: readonly string[];
}

/**
 * Encrypted broker record retained temporarily for custody compatibility.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly envelope: string;
  readonly generation: number;
}

/**
 * Broker-private credential lifecycle port retained during package extraction.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface CredentialStore {
  getMetadata(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined>;
  listBindingMetadata?(
    tenantRef: TenantRef,
    principal: PrincipalRef,
  ): Promise<readonly ConnectionBindingMetadata[]>;
  readSecret(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined>;
  compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  advanceCredentialGenerationFence?(
    tenantRef: TenantRef,
    connectorId: string,
    fenceGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  setStatus(
    tenantRef: TenantRef,
    connectionId: string,
    status: ConnectionStatus,
  ): Promise<void>;
  purge(tenantRef: TenantRef, connectionId: string): Promise<void>;
  acquireRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
    generation: number,
    leaseMs: number,
  ): Promise<'acquired' | 'held'>;
  releaseRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
  ): Promise<void>;
  rewrapSecret?(
    tenantRef: TenantRef,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'>;
}

/**
 * Provider-neutral broker exchange seam retained during package extraction.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface CredentialExchangeAdapter {
  readonly providerId: string;
  exchange(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/**
 * Canonical key identity plus narrowly retained P0 compatibility aliases.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface KeyContext {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly principalKind: 'user' | 'service';
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly purpose:
    | 'provider-credential'
    | 'workflow-payload'
    | 'checkpoint'
    | 'oauth-pkce-verifier';
  readonly generation: number;
}

/**
 * Wrapped DEK representation retained during key-provider extraction.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export type KekWrapAlgorithm =
  | 'AES-256-GCM'
  | 'RSA-OAEP-256'
  | 'HMAC-SHA256-KDF'
  | 'KMS-MANAGED';

/**
 * Exact wrapping metadata retained for one protected data-encryption key.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface KeyReference {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly kekProvider: string;
  readonly kekWrapAlgorithm: KekWrapAlgorithm;
  readonly wrappedDek: string;
}

/**
 * Inputs for wrapping a caller-owned 32-byte DEK.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface WrapKeyInput {
  readonly plaintextDek: Uint8Array;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

/**
 * Inputs for exact historical unwrapping.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface UnwrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

/**
 * Inputs for exact historical rewrapping.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface RewrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly targetKekVersion?: string;
  readonly signal?: AbortSignal;
}

/**
 * Exact historical or active key health query.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface KeyHealthRequest {
  readonly kekId: string;
  readonly kekVersion?: string;
  readonly signal?: AbortSignal;
}

/**
 * Secret-free KEK availability and deletion-window result.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface KeyHealth {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly enabled: boolean;
  readonly scheduledDeletionAtUtc?: string;
  readonly deletionWindowEndsAtUtc?: string;
}

/**
 * Broker-private envelope-key protection port retained during P0.
 *
 * @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11.
 */
export interface KeyProtectionProvider {
  readonly providerId: string;
  wrapKey(input: WrapKeyInput): Promise<KeyReference>;
  unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array>;
  rewrapKey(input: RewrapKeyInput): Promise<KeyReference>;
  getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth>;
}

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

/**
 * External secret-acquisition port retained temporarily in the compatibility package.
 *
 * @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface ExternalSecretResolver {
  resolve(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/**
 * External broker connection-binding operations for lookup and reauth.
 *
 * @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface ConnectionBindingPort {
  lookupConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionIds: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ConnectionBindingMetadata | ConnectionUnavailableResult>;
  verifyReauth(
    input: {
      readonly runId: string;
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
      readonly consentRef: string;
      readonly providerInstanceId: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly outcome:
      | 'verified'
      | 'not_completed'
      | 'access_revoked'
      | 'account_mismatch';
  }>;
}

/**
 * External broker self-service connection-management operations.
 *
 * @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface ConnectionManagementPort {
  listConnections(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
    },
    signal: AbortSignal,
  ): Promise<ConnectionListResult>;
  revokeConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
    },
    signal: AbortSignal,
  ): Promise<RevocationResult>;
}

/**
 * Optional external consent URL or explicit unsupported-result port.
 *
 * @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface ExternalConsentPort {
  createAuthorizationUrl(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly providerInstanceId: string;
      readonly postConnectRedirectUri?: string;
    },
    signal: AbortSignal,
  ): Promise<
    | {
        readonly status: 'external_consent';
        readonly authorizationUrl: string;
      }
    | {
        readonly status: 'unsupported';
        readonly reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE';
      }
  >;
}

/**
 * Versioned external-broker compatibility bundle frozen for P0.
 *
 * @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11.
 */
export interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}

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
