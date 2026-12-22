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
  AuditLogSink,
  CredentialIntent,
  PrincipalRef,
  RunRecord,
  RunStore,
  SecretFreeAuditLogEntry,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { encryptCredentialPayload } from '../credential-encryption.js';
import type { BrokerClock } from '../contracts/clock.js';
import type {
  KeyHealth,
  KeyHealthRequest,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '../contracts/key-protection.js';
import {
  decodeCanonicalBase64Url,
  encodeCanonicalBase64Url,
} from '../credential-envelope.js';
import {
  registerKeyProtectionPolicy,
} from '../key-protection/key-protection-policy.js';
import type {
  AuthorizationCodeExchangeRequest,
  BrokerCredentialProvider,
  BrokerExchangeContext,
  ProviderCredentialLease,
  ProviderGrant,
  ProviderGrantRefreshResult,
  RefreshCredentialRequest,
  RevokeGrantRequest,
  ServiceCredentialRequest,
} from '../contracts/provider.js';
import type {
  ConnectionMetadata,
  ConnectionRevocationFinalizationInput,
  ConnectionStatus,
  CredentialStore,
  EncryptedCredentialRecord,
  LifecycleConnectionCandidate,
  OAuthCallbackCustodyCommit,
  ServiceCredentialCustodyCommit,
  UpsertConnectionInput,
  UpsertConnectionResult,
} from '../contracts/storage.js';
import type {
  BrokerOAuth2ProviderInstanceConfig,
} from '../provider-instance/config.js';

/** Fixed deterministic clock for broker tests. */
export function fixedClock(iso = '2026-01-01T00:00:00.000Z'): BrokerClock {
  return { now: () => new Date(iso) };
}

/** Builds a complete broker OAuth provider configuration. */
export function oauthConfig(): BrokerOAuth2ProviderInstanceConfig {
  return {
    configKind: 'broker-oauth2',
    providerInstanceId: 'provider-1',
    displayName: 'Provider One',
    dialectId: 'github-oauth2',
    providerType: 'test-provider',
    clientId: 'client-1',
    authorizationUrl: 'https://issuer.test/authorize',
    issuer: 'https://issuer.test',
    redirectUri: 'https://app.test/oauth/callback',
    tokenUrl: 'https://issuer.test/token',
    revocationUrl: 'https://issuer.test/revoke',
    jwksUrl: 'https://issuer.test/jwks',
    accountDiscovery: {
      mode: 'json-endpoint',
      url: 'https://api.test/me',
      accountIdPath: ['id'],
    },
    clientSecretRef: 'secret://provider-1/client',
    defaultScopes: ['read'],
    allowedScopes: ['read', 'write'],
    allowedApiOrigins: ['https://api.test'],
    pkceMethod: 'S256',
  };
}

/** Creates one bound user intent and run record. */
export function intentFixture(): {
  readonly intent: CredentialIntent;
  readonly record: RunRecord;
} {
  const intent: CredentialIntent = {
    runId: 'run-1',
    operationKey: 'operation-1',
    attempt: 1,
    tenantRef: createTenantRef('tenant-a'),
    principal: { kind: 'user', entityRef: 'user:alice' },
    capabilityId: 'test.read',
    standing: 'user',
    connectionId: 'connection-1',
    destination: {
      providerInstanceId: 'provider-1',
      origin: 'https://api.test',
    },
    requiredPermissions: ['read'],
  };
  const record: RunRecord = {
    applicationOwned: {
      tenantRef: intent.tenantRef,
      runId: intent.runId,
      principalRef: 'user:alice',
      admissionIdempotencyKey: 'idem-1',
      requestPayloadDigest: 'digest-1',
      runIdentity: {
        identityVersion: 1,
        tenantRef: intent.tenantRef,
        initiator: intent.principal,
        connectionBindings: [{
          connectionId: 'connection-1',
          providerInstanceId: 'provider-1',
          standing: 'user',
        }],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'manifest-1',
    },
    temporalProjection: { status: 'running', lastEventSeq: 0 },
  };
  return { intent, record };
}

/** Fully typed run-store fixture. */
export class TestRunStore implements RunStore {
  public constructor(private readonly record: RunRecord) {}

  public async getRun(tenantRef: string, runId: string):
  Promise<RunRecord | undefined> {
    return tenantRef === this.record.applicationOwned.tenantRef &&
      runId === this.record.applicationOwned.runId
      ? this.record
      : undefined;
  }

  public async findAdmission(): Promise<RunRecord | undefined> {
    return undefined;
  }

  public async insertAdmission(): Promise<{
    readonly outcome: 'created' | 'replayed';
    readonly runId: string;
  }> {
    return {
      outcome: 'created',
      runId: this.record.applicationOwned.runId,
    };
  }

  public async transitionDispatch(): Promise<boolean> {
    return true;
  }

  public async reconcileProjection(): Promise<{
    readonly outcome: 'updated';
  }> {
    return { outcome: 'updated' };
  }

  public async checkpoint(
    tenantRef: string,
    runId: string,
    name: string,
  ) {
    return {
      tenantRef,
      runId,
      seq: 1,
      name,
      recordedAt: '2026-01-01T00:00:00.000Z',
      schemaVersion: 1,
    };
  }
}

/** In-memory, observable credential store for custody-order tests. */
export class TestCredentialStore implements CredentialStore {
  public metadata: ConnectionMetadata | undefined;
  public secret: EncryptedCredentialRecord | undefined;
  public leaseResult: 'acquired' | 'held' = 'acquired';
  public fenceResult: 'ok' | 'conflict' = 'ok';
  public casResult: 'ok' | 'conflict' = 'ok';
  public readonly events: string[] = [];
  private leaseHeld = false;
  public singleFlight = false;

  public constructor(
    metadata?: ConnectionMetadata,
    secret?: EncryptedCredentialRecord,
  ) {
    this.metadata = metadata;
    this.secret = secret;
  }

  public async upsertConnection(
    input: UpsertConnectionInput,
  ): Promise<UpsertConnectionResult> {
    const connectionId = this.metadata?.connectionId ?? 'connection-test';
    const generation = this.metadata === undefined
      ? 0
      : this.metadata.generation + 1;
    this.metadata = {
      connectionId,
      tenantRef: input.tenantRef,
      principal: input.principal,
      providerInstanceId: input.providerInstanceId,
      providerAccountId: input.providerAccountId ??
        (input.principal.kind === 'service'
          ? input.principal.servicePrincipalId
          : ''),
      status: input.status,
      grantedPermissions: input.grantedPermissions,
      generation,
    };
    return { connectionId, generation };
  }

  public async getMetadata(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined> {
    this.events.push('metadata');
    return this.metadata?.tenantRef === tenantRef &&
      this.metadata.connectionId === connectionId
      ? this.metadata
      : undefined;
  }

  public async getConnectionMetadataByIdentity(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly providerInstanceId: string;
    readonly providerAccountId: string;
  }): Promise<ConnectionMetadata | undefined> {
    const metadata = this.metadata;
    if (
      metadata === undefined ||
      metadata.tenantRef !== input.tenantRef ||
      metadata.providerInstanceId !== input.providerInstanceId ||
      metadata.providerAccountId !== input.providerAccountId ||
      metadata.principal.kind !== input.principal.kind
    ) {
      return undefined;
    }
    const samePrincipal = metadata.principal.kind === 'user' &&
      input.principal.kind === 'user'
      ? metadata.principal.entityRef === input.principal.entityRef
      : metadata.principal.kind === 'service' &&
          input.principal.kind === 'service'
        ? metadata.principal.servicePrincipalId ===
          input.principal.servicePrincipalId
        : false;
    return samePrincipal ? metadata : undefined;
  }

  public async commitOAuthCallbackCustody(
    input: OAuthCallbackCustodyCommit,
  ): Promise<
    | { readonly status: 'committed'; readonly generation: number }
    | { readonly status: 'conflict' }
  > {
    if (
      this.metadata !== undefined &&
      this.metadata.generation !== input.expectedGeneration
    ) {
      return { status: 'conflict' };
    }
    const generation = input.expectedGeneration + 1;
    this.metadata = {
      connectionId: input.connectionId,
      tenantRef: input.tenantRef,
      principal: input.principal,
      providerInstanceId: input.providerInstanceId,
      providerAccountId: input.providerAccountId,
      status: input.status,
      generation,
      grantedPermissions: input.grantedPermissions,
    };
    this.secret = input.encryptedCredential;
    return { status: 'committed', generation };
  }

  public async commitServiceCredential(
    input: ServiceCredentialCustodyCommit,
  ): Promise<
    | {
        readonly status: 'committed';
        readonly connectionId: string;
        readonly generation: number;
      }
    | { readonly status: 'conflict' }
  > {
    const previousGeneration = this.metadata?.generation ?? 0;
    if (
      input.expectedGeneration !== undefined &&
      input.expectedGeneration !== previousGeneration
    ) {
      return { status: 'conflict' };
    }
    const generation = previousGeneration + 1;
    const connectionId = this.metadata?.connectionId ?? 'connection-test';
    this.metadata = {
      connectionId,
      tenantRef: input.tenantRef,
      principal: input.principal,
      providerInstanceId: input.providerInstanceId,
      providerAccountId: input.principal.servicePrincipalId,
      status: 'connected',
      generation,
      grantedPermissions: input.grantedPermissions,
    };
    this.secret = input.encryptedCredential;
    return { status: 'committed', connectionId, generation };
  }

  public async listPrincipalConnections(
    tenantRef: TenantRef,
    principal: PrincipalRef,
    limit: number,
  ): Promise<readonly LifecycleConnectionCandidate[]> {
    const metadata = this.metadata;
    if (
      metadata === undefined ||
      metadata.tenantRef !== tenantRef ||
      metadata.principal.kind !== principal.kind ||
      limit < 1
    ) {
      return [];
    }
    return [{
      connectionId: metadata.connectionId,
      tenantRef: metadata.tenantRef,
      principal: metadata.principal,
      providerInstanceId: metadata.providerInstanceId,
      generation: metadata.generation,
      lastUsedAtUtc: '2026-01-01T00:00:00.000Z',
    }];
  }

  public async purgeOwnedConnectionAfterRevocation(
    input: ConnectionRevocationFinalizationInput,
  ): Promise<'ok' | 'not_found' | 'owner_mismatch'> {
    const metadata = this.metadata;
    if (metadata === undefined) return 'not_found';
    if (
      metadata.tenantRef !== input.tenantRef ||
      metadata.connectionId !== input.connectionId
    ) {
      return 'not_found';
    }
    const samePrincipal = metadata.principal.kind === 'user' &&
      input.principal.kind === 'user'
      ? metadata.principal.entityRef === input.principal.entityRef
      : metadata.principal.kind === 'service' &&
          input.principal.kind === 'service'
        ? metadata.principal.servicePrincipalId ===
          input.principal.servicePrincipalId
        : false;
    if (!samePrincipal) return 'owner_mismatch';
    this.metadata = undefined;
    this.secret = undefined;
    return 'ok';
  }

  public async readSecret(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined> {
    this.events.push('read');
    return this.secret?.tenantRef === tenantRef &&
      this.secret.connectionId === connectionId
      ? this.secret
      : undefined;
  }

  public async compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'> {
    this.events.push('cas');
    if (
      this.casResult === 'ok' &&
      record.generation === expectedGeneration + 1
    ) {
      this.secret = record;
      if (this.metadata) {
        this.metadata = { ...this.metadata, generation: record.generation };
      }
    }
    return this.casResult;
  }

  public async advanceCredentialGenerationFence():
  Promise<'ok' | 'conflict'> {
    this.events.push('fence');
    return this.fenceResult;
  }

  public async setStatus(
    _tenantRef: TenantRef,
    _connectionId: string,
    status: ConnectionStatus,
  ): Promise<void> {
    this.events.push(`status:${status}`);
    if (this.metadata) {
      this.metadata = { ...this.metadata, status };
    }
  }

  public async purge(): Promise<void> {
    this.metadata = undefined;
    this.secret = undefined;
  }

  public async acquireRefreshLease(): Promise<'acquired' | 'held'> {
    this.events.push('lease-acquire');
    if (this.singleFlight) {
      if (this.leaseHeld) {
        return 'held';
      }
      this.leaseHeld = true;
    }
    return this.leaseResult;
  }

  public async releaseRefreshLease(): Promise<void> {
    this.events.push('lease-release');
    this.leaseHeld = false;
  }
}

/** Collects validated audit entries without dropping event ordering. */
export class TestAuditSink implements AuditLogSink {
  public readonly entries: SecretFreeAuditLogEntry[] = [];
  public fail = false;
  public readonly eventLog: string[] = [];

  public async append(entry: SecretFreeAuditLogEntry) {
    if (this.fail) {
      throw new Error('audit-canary');
    }
    this.entries.push(entry);
    this.eventLog.push(`audit:${entry.eventType}`);
    return { durableRecordedAt: entry.occurredAt };
  }
}

/** Test key provider with CSPRNG DEKs and observable unwrapping. */
export class TestKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId = 'test-key-provider';
  public unwrapCount = 0;
  public invalidDekLength: number | undefined;
  public lastDek: Uint8Array | undefined;
  public readonly dekFingerprints: Uint8Array[] = [];
  public failUnwrap = false;

  public constructor() {
    registerKeyProtectionPolicy(this, {
      activeProviderId: this.providerId,
      allowedKekIds: new Set(['test-kek']),
      knownKekVersions: new Map([
        ['test-kek', new Set(['v1'])],
      ]),
      approvedKekWrapAlgorithms: new Set(['KMS-MANAGED']),
    });
  }

  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    this.lastDek = input.plaintextDek;
    this.dekFingerprints.push(new Uint8Array(input.plaintextDek));
    if (this.invalidDekLength !== undefined) {
      throw new TypeError('wrap-canary');
    }
    return Object.freeze({
      kekId: 'test-kek',
      kekVersion: 'v1',
      kekProvider: this.providerId,
      kekWrapAlgorithm: 'KMS-MANAGED',
      wrappedDek: encodeCanonicalBase64Url(input.plaintextDek),
    });
  }

  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    this.unwrapCount += 1;
    if (this.failUnwrap) {
      throw new Error('unwrap-canary');
    }
    return decodeCanonicalBase64Url(input.wrappedKey.wrappedDek, 32, 32, 32);
  }

  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    return Object.freeze({ ...input.wrappedKey });
  }

  public async getKeyHealth(_input: KeyHealthRequest): Promise<KeyHealth> {
    return Object.freeze({
      kekId: 'test-kek',
      kekVersion: 'v1',
      enabled: true,
    });
  }
}

/** Configurable provider implementation for runtime dispatch tests. */
export class TestProvider implements BrokerCredentialProvider {
  public readonly providerType = 'test-provider';
  public managesUpstreamOperations?: true;
  public refreshCalls = 0;
  public serviceCalls = 0;
  public lastRefreshSignal: AbortSignal | undefined;
  public lastServiceSignal: AbortSignal | undefined;
  public refreshResult: ProviderGrantRefreshResult = {
    status: 'transient_failure',
  };
  public serviceLease: ProviderCredentialLease = {
    accessToken: 'access-service',
    tokenType: 'Bearer',
    providerAccountId: 'account-1',
    issuedAt: new Date('2026-01-01T00:00:00.000Z'),
    expiresAt: new Date('2026-01-01T00:01:00.000Z'),
    grantedScopes: ['read'],
  };

  public async resolveServiceCredential(
    _input: ServiceCredentialRequest,
    signal: AbortSignal,
  ):
  Promise<ProviderCredentialLease> {
    this.serviceCalls += 1;
    this.lastServiceSignal = signal;
    return this.serviceLease;
  }

  public async exchangeCode(
    _input: AuthorizationCodeExchangeRequest,
  ): Promise<ProviderGrant> {
    throw new Error('unused');
  }

  public async refreshCredential(
    _input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult> {
    this.refreshCalls += 1;
    this.lastRefreshSignal = signal;
    return this.refreshResult;
  }

  public async revokeGrant(
    _input: RevokeGrantRequest,
  ): Promise<'revoked'> {
    return 'revoked';
  }

  public async exchangeIntent(
    _input: CredentialIntent,
    _context: BrokerExchangeContext,
  ): Promise<ProviderCredentialLease> {
    this.serviceCalls += 1;
    return this.serviceLease;
  }
}

/** Builds one valid persisted grant using the same production encryption helper. */
export async function encryptedGrantFixture(options: {
  readonly now: string;
  readonly expiresAt: string;
  readonly generation?: number;
  readonly refreshToken?: string;
}): Promise<{
  readonly metadata: ConnectionMetadata;
  readonly secret: EncryptedCredentialRecord;
  readonly keyProvider: TestKeyProtectionProvider;
}> {
  const fixture = intentFixture();
  const generation = options.generation ?? 1;
  const metadata: ConnectionMetadata = {
    connectionId: 'connection-1',
    tenantRef: fixture.intent.tenantRef,
    principal: fixture.intent.principal,
    providerInstanceId: 'provider-1',
    providerAccountId: 'account-1',
    status: 'connected',
    generation,
    grantedPermissions: ['read'],
  };
  const keyProvider = new TestKeyProtectionProvider();
  const secret = await encryptCredentialPayload({
    payload: {
      accessToken: 'stored-access',
      ...(options.refreshToken === undefined
        ? {}
        : { refreshToken: options.refreshToken }),
      tokenType: 'Bearer',
      providerAccountId: 'account-1',
      issuedAt: new Date(options.now),
      expiresAt: new Date(options.expiresAt),
      grantedScopes: ['read'],
    },
    tenantRef: fixture.intent.tenantRef,
    connectionId: 'connection-1',
    principal: fixture.intent.principal,
    providerInstanceId: 'provider-1',
    generation,
  }, keyProvider);
  return { metadata, secret, keyProvider };
}
