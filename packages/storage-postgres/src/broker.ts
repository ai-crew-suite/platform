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
  BrokerClock,
  ConnectionBindingMetadata,
  ConnectionMetadata,
  ConnectionRevocationFinalizationInput,
  ConnectionStatus,
  CredentialEnvelopeValidationPolicy,
  CredentialStore,
  EncryptedCredentialRecord,
  KeyProtectionProvider,
  KeyContext,
  OAuthCallbackCustodyCommit,
  OwnedConnectionSummaryMetadata,
   UpsertConnectionInput,
   UpsertConnectionResult,
} from '@ai-crew-suite/token-broker-runtime';
import {
  appendBrokerDiagnostic,
  KmsQueueSaturatedError,
  SanitizedBrokerError,
  encodeCanonicalEnvelopeAad,
  parseAndValidateCredentialEnvelopeV1,
  validateCredentialEnvelopeForProvider,
} from '@ai-crew-suite/token-broker-runtime';
import type { PrincipalRef } from '@ai-crew-suite/workflow-core';
import type { AuditLogSink } from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { randomUUID } from 'node:crypto';
import {
  fromJson,
  inTenantTransaction,
  toIsoTimestamp,
  toJson,
} from './database.js';
import type {
  PgPool,
  TenantTransactionOptions,
} from './database.js';

class GenerationConflict extends Error {}

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_STORAGE_ENVELOPE_INVALID:${message}`);
}

function bytes(row: Readonly<Record<string, unknown>>, key: string): Buffer {
  const value = row[key];
  if (!(value instanceof Uint8Array)) invalid(key);
  return Buffer.from(value);
}

function text(row: Readonly<Record<string, unknown>>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') invalid(key);
  return value;
}

function number(row: Readonly<Record<string, unknown>>, key: string): number {
  const value = row[key];
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) invalid(key);
  return parsed;
}

function canonicalBase64Url(value: Uint8Array): string {
  return Buffer.from(value)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

function status(value: unknown): ConnectionStatus {
  if (
    value === 'connected' ||
    value === 'insufficient_permission' ||
    value === 'expired' ||
    value === 'revoked' ||
    value === 'reconnect_required'
  ) {
    return value;
  }
  return invalid('status');
}

function principalFromRow(
  row: Readonly<Record<string, unknown>>,
): PrincipalRef {
  const principalId = text(row, 'principal_id');
  if (row['principal_kind'] === 'service') {
    return { kind: 'service', servicePrincipalId: principalId };
  }
  if (row['principal_kind'] === 'user') {
    return { kind: 'user', entityRef: principalId };
  }
  return invalid('principal kind');
}

function connectionMetadata(
  row: Readonly<Record<string, unknown>>,
): ConnectionMetadata {
  const principal = principalFromRow(row);
  const storedProviderAccountId = row['provider_account_id'];
  if (
    principal.kind === 'user' &&
    typeof storedProviderAccountId !== 'string'
  ) {
    invalid('provider account identity');
  }
  const providerAccountId = typeof storedProviderAccountId === 'string'
    ? storedProviderAccountId
    : principal.kind === 'service'
      ? principal.servicePrincipalId
      : invalid('provider account identity');
  return {
    connectionId: text(row, 'connection_id'),
    tenantRef: createTenantRef(text(row, 'tenant_id')),
    principal,
    providerInstanceId: text(row, 'provider_instance_id'),
    providerAccountId,
    status: status(row['status']),
    generation: number(row, 'generation'),
    grantedPermissions:
      fromJson<readonly string[]>(row['granted_permissions']),
  };
}

function serializedEnvelopeFromRow(
  row: Readonly<Record<string, unknown>>,
): string {
  return JSON.stringify({
    envelopeVersion: number(row, 'envelope_version'),
    kekProvider: text(row, 'kek_provider'),
    kekId: text(row, 'kek_id'),
    kekVersion: text(row, 'kek_version'),
    kekWrapAlgorithm: text(row, 'kek_wrap_algorithm'),
    wrappedDek: canonicalBase64Url(bytes(row, 'wrapped_dek')),
    payloadAlgorithm: text(row, 'payload_algorithm'),
    payloadIv: canonicalBase64Url(bytes(row, 'nonce')),
    payloadAuthTag: canonicalBase64Url(bytes(row, 'auth_tag')),
    payloadCiphertext: canonicalBase64Url(bytes(row, 'ciphertext')),
  });
}

function contextFromRow(
  row: Readonly<Record<string, unknown>>,
  tenantRef: string,
  connectionId: string,
): KeyContext {
  const principalKind = row['principal_kind'];
  if (principalKind !== 'user' && principalKind !== 'service') {
    invalid('principal kind');
  }
  return {
    tenantId: tenantRef,
    connectionId,
    principalKind,
    principalId: text(row, 'principal_id'),
    providerInstanceId: text(row, 'provider_instance_id'),
    purpose: 'provider-credential',
    generation: number(row, 'generation'),
  };
}

/** Broker-only PostgreSQL implementation of credential custody. */
export class PostgresCredentialStore implements CredentialStore {
  private readonly transactionOptions: Readonly<TenantTransactionOptions>;

  public constructor(
    private readonly pool: PgPool,
    private readonly envelopePolicy?: CredentialEnvelopeValidationPolicy,
    private readonly diagnostics?: {
      readonly auditLogSink: AuditLogSink;
      readonly clock: BrokerClock;
    },
    transactionOptions: TenantTransactionOptions = {},
  ) {
    this.transactionOptions = Object.freeze({ ...transactionOptions });
  }

  /** Inserts a connection identity or reconnects it in place. */
  public async upsertConnection(
    input: UpsertConnectionInput,
  ): Promise<UpsertConnectionResult> {
    const providerInstanceId = input.providerInstanceId.trim();
    if (
      providerInstanceId.length === 0 ||
      providerInstanceId !== input.providerInstanceId
    ) {
      throw new TypeError('providerInstanceId must be a non-empty trimmed string');
    }
    const principalId = input.principal.kind === 'user'
      ? input.principal.entityRef
      : input.principal.servicePrincipalId;
    if (principalId.trim().length === 0 || principalId !== principalId.trim()) {
      throw new TypeError('principal ID must be a non-empty trimmed string');
    }
    const providerAccountId = input.principal.kind === 'user'
      ? input.providerAccountId
      : null;
    if (
      input.principal.kind === 'user' &&
      (
        typeof providerAccountId !== 'string' ||
        providerAccountId.length === 0 ||
        providerAccountId !== providerAccountId.trim()
      )
    ) {
      throw new TypeError(
        'providerAccountId must be a non-empty trimmed string for user principals',
      );
    }
    if (
      input.expectedGeneration !== undefined &&
      (
        !Number.isSafeInteger(input.expectedGeneration) ||
        input.expectedGeneration < 0
      )
    ) {
      throw new TypeError('expectedGeneration must be a non-negative integer');
    }
    const connectionId = randomUUID();
    return this.transaction(input.tenantRef, async client => {
      const result = await client.query(
        `INSERT INTO public.connections (
           tenant_id, connection_id, principal_kind, principal_id,
           provider_instance_id, provider_account_id, status,
           granted_permissions, generation
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,0)
         ON CONFLICT (
           tenant_id, principal_kind, principal_id,
           provider_instance_id, provider_account_id
         ) DO UPDATE
           SET status = EXCLUDED.status,
               granted_permissions = EXCLUDED.granted_permissions,
               generation = public.connections.generation + 1,
               updated_at_utc = clock_timestamp()
         WHERE $9::bigint IS NULL
            OR public.connections.generation = $9::bigint
         RETURNING connection_id, generation`,
        [
          input.tenantRef,
          connectionId,
          input.principal.kind,
          principalId,
          providerInstanceId,
          providerAccountId,
          status(input.status),
          toJson(input.grantedPermissions),
          input.expectedGeneration ?? null,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new GenerationConflict(
          'TOKEN_BROKER_CONNECTION_GENERATION_CONFLICT',
        );
      }
      return {
        connectionId: text(row, 'connection_id'),
        generation: number(row, 'generation'),
      };
    });
  }

  /** Lists only non-secret binding fields for connections owned by one principal. */
  public async listBindingMetadata(
    tenantRef: string,
    principal: PrincipalRef,
  ): Promise<readonly ConnectionBindingMetadata[]> {
    const principalKind = principal.kind;
    const principalId = principal.kind === 'user'
      ? principal.entityRef
      : principal.servicePrincipalId;
    return this.transaction(tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, tenant_id, principal_kind, principal_id,
                provider_instance_id, status
         FROM public.connections
         WHERE tenant_id = $1 AND principal_kind = $2 AND principal_id = $3
         ORDER BY connection_id`,
        [tenantRef, principalKind, principalId],
      );
      return result.rows.map(row => ({
        connectionId: text(row, 'connection_id'),
        tenantRef: createTenantRef(text(row, 'tenant_id')),
        principal: principalFromRow(row),
        providerInstanceId: text(row, 'provider_instance_id'),
        status: status(row['status']),
      }));
    });
  }

  /** Lists owner-scoped metadata without producing a masked display value. */
  public async listOwnedConnectionSummaries(
    tenantRef: string,
    principal: PrincipalRef,
  ): Promise<readonly OwnedConnectionSummaryMetadata[]> {
    const principalId = inputPrincipalId(principal);
    return this.transaction(tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, provider_instance_id, principal_kind, status,
                provider_account_id, granted_permissions, updated_at_utc
         FROM public.connections
         WHERE tenant_id = $1 AND principal_kind = $2 AND principal_id = $3
         ORDER BY connection_id`,
        [tenantRef, principal.kind, principalId],
      );
      return result.rows.map(row => {
        const principalKind = row['principal_kind'];
        if (principalKind !== 'user' && principalKind !== 'service') {
          invalid('principal kind');
        }
        const providerAccountId = row['provider_account_id'];
        if (
          principalKind === 'user' &&
          typeof providerAccountId !== 'string'
        ) {
          invalid('provider account identity');
        }
        return {
          connectionId: text(row, 'connection_id'),
          providerInstanceId: text(row, 'provider_instance_id'),
          principalKind,
          status: status(row['status']),
          providerAccountId: typeof providerAccountId === 'string'
            ? providerAccountId
            : undefined,
          grantedPermissions:
            stringArray(row['granted_permissions']),
          lastUsedAtUtc: isoTimestamp(row['updated_at_utc']),
        };
      });
    });
  }

  /** Acquires a cross-replica refresh lease or reports an active holder. */
  public async acquireRefreshLease(
    tenantRef: string,
    connectionId: string,
    holderId: string,
    generation: number,
    leaseMs: number,
  ): Promise<'acquired' | 'held'> {
    return this.transaction(tenantRef, async client => {
      const inserted = await client.query(
        `INSERT INTO public.credential_refresh_lease (
           tenant_id, connection_id, holder_id, expires_at, generation
         ) VALUES ($1,$2,$3,clock_timestamp() + ($4::bigint * interval '1 millisecond'),$5)
         ON CONFLICT (tenant_id, connection_id) DO UPDATE
           SET holder_id = EXCLUDED.holder_id,
               expires_at = EXCLUDED.expires_at,
               generation = EXCLUDED.generation
         WHERE public.credential_refresh_lease.expires_at <= clock_timestamp()
           AND public.credential_refresh_lease.generation <= EXCLUDED.generation
         RETURNING holder_id`,
        [tenantRef, connectionId, holderId, leaseMs, generation],
      );
      if (inserted.rowCount === 1) return 'acquired';
      const held = await client.query(
        `SELECT holder_id FROM public.credential_refresh_lease
         WHERE tenant_id = $1 AND connection_id = $2
           AND expires_at > clock_timestamp()`,
        [tenantRef, connectionId],
      );
      return held.rows[0]?.['holder_id'] === holderId ? 'acquired' : 'held';
    });
  }

  /** Releases a refresh lease only when the same replica still owns it. */
  public async releaseRefreshLease(
    tenantRef: string,
    connectionId: string,
    holderId: string,
  ): Promise<void> {
    await this.transaction(tenantRef, async client => {
      await client.query(
        `DELETE FROM public.credential_refresh_lease
         WHERE tenant_id = $1 AND connection_id = $2 AND holder_id = $3`,
        [tenantRef, connectionId, holderId],
      );
    });
  }

  public async getMetadata(
    tenantRef: string,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined> {
    return this.transaction(tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, tenant_id, principal_kind, principal_id,
                provider_instance_id, provider_account_id, status,
                granted_permissions, generation
         FROM public.connections
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : connectionMetadata(row);
    });
  }

  /** Reads one exact owner/provider/account identity without mutation. */
  public async getConnectionMetadataByIdentity(input: {
    readonly tenantRef: string;
    readonly principal: PrincipalRef;
    readonly providerInstanceId: string;
    readonly providerAccountId: string;
  }): Promise<ConnectionMetadata | undefined> {
    const principalId = inputPrincipalId(input.principal);
    if (
      input.principal.kind === 'service' &&
      input.providerAccountId !== principalId
    ) {
      return undefined;
    }
    return this.transaction(input.tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, tenant_id, principal_kind, principal_id,
                provider_instance_id, provider_account_id, status,
                granted_permissions, generation
         FROM public.connections
         WHERE tenant_id = $1
           AND principal_kind = $2
           AND principal_id = $3
           AND provider_instance_id = $4
           AND (
             (principal_kind = 'user' AND provider_account_id = $5)
             OR (
               principal_kind = 'service'
               AND provider_account_id IS NULL
               AND $5 = $3
             )
           )`,
        [
          input.tenantRef,
          input.principal.kind,
          principalId,
          input.providerInstanceId,
          input.providerAccountId,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : connectionMetadata(row);
    });
  }

  public async readSecret(
    tenantRef: string,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined> {
    return this.transaction(tenantRef, async client => {
      const result = await client.query(
        `SELECT envelope_version, kek_provider, kek_wrap_algorithm,
                payload_algorithm, ciphertext, nonce, auth_tag, wrapped_dek,
                kek_id, kek_version, generation
         FROM public.credential_payloads
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      const row = result.rows[0];
      if (row === undefined) return undefined;
      const policy = this.envelopePolicy;
      if (policy === undefined) {
        invalid('missing validation policy');
      }
      const validated = parseAndValidateCredentialEnvelopeV1(
        serializedEnvelopeFromRow(row),
        policy,
      );
      return {
        connectionId,
        tenantRef: createTenantRef(tenantRef),
        envelope: JSON.stringify(validated.envelope),
        generation: number(row, 'generation'),
      };
    });
  }

  /** Rewraps only historical key metadata and leaves payload bytes unchanged. */
  public async rewrapSecret(
    tenantRef: string,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'> {
    return this.transaction(tenantRef, async client => {
      const result = await client.query(
        `SELECT payload.envelope_version, payload.kek_provider,
                payload.kek_wrap_algorithm, payload.payload_algorithm,
                payload.ciphertext, payload.nonce, payload.auth_tag,
                payload.wrapped_dek, payload.kek_id, payload.kek_version,
                payload.generation, connection.principal_kind,
                connection.principal_id, connection.provider_instance_id
         FROM public.credential_payloads AS payload
         JOIN public.connections AS connection
           ON connection.tenant_id = payload.tenant_id
          AND connection.connection_id = payload.connection_id
         WHERE payload.tenant_id = $1 AND payload.connection_id = $2
         FOR UPDATE`,
        [tenantRef, connectionId],
      );
      const row = result.rows[0];
      if (row === undefined) return 'not_found';
      let validated;
      let rewrapped;
      try {
        validated = validateCredentialEnvelopeForProvider(
          serializedEnvelopeFromRow(row),
          keyProvider,
        );
        const context = contextFromRow(row, tenantRef, connectionId);
        const canonicalAad = encodeCanonicalEnvelopeAad(context);
        rewrapped = await keyProvider.rewrapKey({
          wrappedKey: {
            kekProvider: validated.envelope.kekProvider,
            kekId: validated.envelope.kekId,
            kekVersion: validated.envelope.kekVersion,
            kekWrapAlgorithm: validated.envelope.kekWrapAlgorithm,
            wrappedDek: validated.envelope.wrappedDek,
          },
          context,
          canonicalAad,
        });
      } catch (error) {
        if (this.diagnostics !== undefined) {
          await appendBrokerDiagnostic({
            ...this.diagnostics,
            tenantRef: createTenantRef(tenantRef),
            connectionId,
            diagnostic: error instanceof KmsQueueSaturatedError
              ? 'kms_queue_saturated'
              : 'envelope_kek_invalid',
          });
        }
        if (error instanceof KmsQueueSaturatedError) {
          throw error;
        }
        throw new SanitizedBrokerError(
          'TOKEN_BROKER_CONNECTION_UNAVAILABLE',
          'envelope_kek_invalid',
        );
      }
      const nextEnvelope = parseAndValidateCredentialEnvelopeV1(JSON.stringify({
        ...validated.envelope,
        kekProvider: rewrapped.kekProvider,
        kekId: rewrapped.kekId,
        kekVersion: rewrapped.kekVersion,
        kekWrapAlgorithm: rewrapped.kekWrapAlgorithm,
        wrappedDek: rewrapped.wrappedDek,
      }), this.requireEnvelopePolicy());
      const updated = await client.query(
        `UPDATE public.credential_payloads
         SET wrapped_dek = $3,
             kek_id = $4,
             kek_version = $5,
             kek_provider = $6,
             kek_wrap_algorithm = $7,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND connection_id = $2
         RETURNING generation`,
        [
          tenantRef,
          connectionId,
          Buffer.from(nextEnvelope.wrappedDek),
          nextEnvelope.envelope.kekId,
          nextEnvelope.envelope.kekVersion,
          nextEnvelope.envelope.kekProvider,
          nextEnvelope.envelope.kekWrapAlgorithm,
        ],
      );
      return updated.rowCount === 1 ? 'ok' : 'not_found';
    });
  }

  /** Alias for composition roots that describe the operation as KEK rewrap. */
  public async rewrapCredentialSecret(
    tenantRef: string,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'> {
    return this.rewrapSecret(tenantRef, connectionId, keyProvider);
  }

  public async compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'> {
    const validated = parseAndValidateCredentialEnvelopeV1(
      record.envelope,
      this.requireEnvelopePolicy(),
    );
    if (record.generation !== expectedGeneration + 1) {
      throw new TypeError(
        'Credential generation must advance by exactly one',
      );
    }
    try {
      await this.transaction(record.tenantRef, async client => {
        const connection = await client.query(
          `SELECT generation FROM public.connections
           WHERE tenant_id = $1 AND connection_id = $2 FOR UPDATE`,
          [record.tenantRef, record.connectionId],
        );
        if (
          connection.rows[0] === undefined ||
          Number(connection.rows[0]['generation']) !== expectedGeneration
        ) {
          throw new GenerationConflict();
        }
        const values = [
          record.tenantRef,
          record.connectionId,
          Buffer.from(validated.payloadCiphertext),
          Buffer.from(validated.payloadIv),
          Buffer.from(validated.payloadAuthTag),
          Buffer.from(validated.wrappedDek),
          validated.envelope.kekId,
          validated.envelope.kekVersion,
          validated.envelope.kekProvider,
          validated.envelope.kekWrapAlgorithm,
          validated.envelope.payloadAlgorithm,
          validated.envelope.envelopeVersion,
          record.generation,
          expectedGeneration,
        ];
        const updated = await client.query(
          `UPDATE public.credential_payloads
           SET ciphertext = $3, nonce = $4, auth_tag = $5,
               wrapped_dek = $6, kek_id = $7, kek_version = $8,
               kek_provider = $9, kek_wrap_algorithm = $10,
               payload_algorithm = $11, envelope_version = $12,
               generation = $13, updated_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND connection_id = $2 AND generation = $14`,
          values,
        );
        if (updated.rowCount === 0 && expectedGeneration === 0) {
          const inserted = await client.query(
            `INSERT INTO public.credential_payloads (
               tenant_id, connection_id, ciphertext, nonce, auth_tag,
               wrapped_dek, kek_id, kek_version, kek_provider,
               kek_wrap_algorithm, payload_algorithm, envelope_version,
               generation
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
             )
             ON CONFLICT (tenant_id, connection_id) DO NOTHING`,
            values.slice(0, 13),
          );
          if (inserted.rowCount !== 1) throw new GenerationConflict();
        } else if (updated.rowCount !== 1) {
          throw new GenerationConflict();
        }
        const advanced = await client.query(
          `UPDATE public.connections
           SET generation = $3, updated_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND connection_id = $2 AND generation = $4`,
          [
            record.tenantRef,
            record.connectionId,
            record.generation,
            expectedGeneration,
          ],
        );
        if (advanced.rowCount !== 1) throw new GenerationConflict();
      });
      return 'ok';
    } catch (error) {
      if (error instanceof GenerationConflict) return 'conflict';
      throw error;
    }
  }

  /** Atomically commits callback connection, custody payload, and fence CAS. */
  public async commitOAuthCallbackCustody(
    input: OAuthCallbackCustodyCommit,
  ): Promise<
    | { readonly status: 'committed'; readonly generation: number }
    | { readonly status: 'conflict' }
  > {
    if (
      !Number.isSafeInteger(input.expectedGeneration) ||
      input.expectedGeneration < 0
    ) {
      throw new TypeError('expectedGeneration must be a non-negative integer');
    }
    const generation = input.expectedGeneration + 1;
    if (
      input.encryptedCredential.generation !== generation ||
      input.encryptedCredential.connectionId !== input.connectionId ||
      input.encryptedCredential.tenantRef !== input.tenantRef
    ) {
      throw new TypeError(
        'Encrypted credential must match the callback custody identity and generation',
      );
    }
    const validated = parseAndValidateCredentialEnvelopeV1(
      input.encryptedCredential.envelope,
      this.requireEnvelopePolicy(),
    );
    const principalId = inputPrincipalId(input.principal);
    const storedProviderAccountId = input.principal.kind === 'user'
      ? input.providerAccountId
      : null;
    if (
      input.principal.kind === 'service' &&
      input.providerAccountId !== principalId
    ) {
      throw new TypeError(
        'Service providerAccountId must match the service principal ID',
      );
    }
    if (
      typeof input.providerAccountId !== 'string' ||
      input.providerAccountId.length === 0 ||
      input.providerAccountId !== input.providerAccountId.trim()
    ) {
      throw new TypeError(
        'providerAccountId must be a non-empty trimmed string',
      );
    }

    try {
      return await this.transaction(input.tenantRef, async client => {
        const connection = await client.query(
          `INSERT INTO public.connections (
             tenant_id, connection_id, principal_kind, principal_id,
             provider_instance_id, provider_account_id, status,
             granted_permissions, generation
          )
          SELECT $1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9
          WHERE $10 = 0 OR EXISTS (
            SELECT 1
            FROM public.connections AS expected_connection
            WHERE expected_connection.tenant_id = $1
              AND expected_connection.connection_id = $2
              AND expected_connection.principal_kind = $3
              AND expected_connection.principal_id = $4
              AND expected_connection.provider_instance_id = $5
              AND expected_connection.provider_account_id IS NOT DISTINCT FROM $6
              AND expected_connection.generation = $10
          )
           ON CONFLICT (
             tenant_id, principal_kind, principal_id,
             provider_instance_id, provider_account_id
           ) DO UPDATE
             SET status = EXCLUDED.status,
                 granted_permissions = EXCLUDED.granted_permissions,
                 generation = EXCLUDED.generation,
                 updated_at_utc = clock_timestamp()
           WHERE public.connections.connection_id = EXCLUDED.connection_id
             AND public.connections.generation = $10
           RETURNING connection_id, generation`,
          [
            input.tenantRef,
            input.connectionId,
            input.principal.kind,
            principalId,
            input.providerInstanceId,
            storedProviderAccountId,
            input.status,
            toJson(input.grantedPermissions),
            generation,
            input.expectedGeneration,
          ],
        );
        const connectionRow = connection.rows[0];
        if (
          connection.rowCount !== 1 ||
          connectionRow === undefined ||
          connectionRow['connection_id'] !== input.connectionId ||
          number(connectionRow, 'generation') !== generation
        ) {
          throw new GenerationConflict();
        }

        const payload = await client.query(
          `INSERT INTO public.credential_payloads (
             tenant_id, connection_id, ciphertext, nonce, auth_tag,
             wrapped_dek, kek_id, kek_version, kek_provider,
             kek_wrap_algorithm, payload_algorithm, envelope_version,
             generation
          )
          SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
          WHERE $14 = 0 OR EXISTS (
            SELECT 1
            FROM public.credential_payloads AS expected_payload
            WHERE expected_payload.tenant_id = $1
              AND expected_payload.connection_id = $2
              AND expected_payload.generation = $14
          )
           ON CONFLICT (tenant_id, connection_id) DO UPDATE
             SET ciphertext = EXCLUDED.ciphertext,
                 nonce = EXCLUDED.nonce,
                 auth_tag = EXCLUDED.auth_tag,
                 wrapped_dek = EXCLUDED.wrapped_dek,
                 kek_id = EXCLUDED.kek_id,
                 kek_version = EXCLUDED.kek_version,
                 kek_provider = EXCLUDED.kek_provider,
                 kek_wrap_algorithm = EXCLUDED.kek_wrap_algorithm,
                 payload_algorithm = EXCLUDED.payload_algorithm,
                 envelope_version = EXCLUDED.envelope_version,
                 generation = EXCLUDED.generation,
                 updated_at_utc = clock_timestamp()
             WHERE public.credential_payloads.generation = $14
           RETURNING generation`,
          [
            input.tenantRef,
            input.connectionId,
            Buffer.from(validated.payloadCiphertext),
            Buffer.from(validated.payloadIv),
            Buffer.from(validated.payloadAuthTag),
            Buffer.from(validated.wrappedDek),
            validated.envelope.kekId,
            validated.envelope.kekVersion,
            validated.envelope.kekProvider,
            validated.envelope.kekWrapAlgorithm,
            validated.envelope.payloadAlgorithm,
            validated.envelope.envelopeVersion,
            generation,
            input.expectedGeneration,
          ],
        );
        const payloadRow = payload.rows[0];
        if (
          payload.rowCount !== 1 ||
          payloadRow === undefined ||
          number(payloadRow, 'generation') !== generation
        ) {
          throw new GenerationConflict();
        }

        const fence = await client.query(
          `INSERT INTO public.connector_generation_fences (
             tenant_id, connector_id, fence_generation
          )
          SELECT $1,$2,$3
          WHERE $4 = 0 OR EXISTS (
            SELECT 1
            FROM public.connector_generation_fences AS expected_fence
            WHERE expected_fence.tenant_id = $1
              AND expected_fence.connector_id = $2
              AND expected_fence.fence_generation = $4
          )
           ON CONFLICT (tenant_id, connector_id) DO UPDATE
             SET fence_generation = EXCLUDED.fence_generation,
                 updated_at_utc = clock_timestamp()
             WHERE public.connector_generation_fences.fence_generation = $4
           RETURNING fence_generation`,
          [
            input.tenantRef,
            input.providerInstanceId,
            generation,
            input.expectedGeneration,
          ],
        );
        const fenceRow = fence.rows[0];
        if (
          fence.rowCount !== 1 ||
          fenceRow === undefined ||
          number(fenceRow, 'fence_generation') !== generation
        ) {
          throw new GenerationConflict();
        }
        return { status: 'committed', generation };
      });
    } catch (error) {
      if (error instanceof GenerationConflict) return { status: 'conflict' };
      throw error;
    }
  }

  public async advanceCredentialGenerationFence(
    tenantRef: string,
    connectorId: string,
    fenceGeneration: number,
  ): Promise<'ok' | 'conflict'> {
    const updated = await this.transaction(
      tenantRef,
      async client => {
        const result = await client.query(
          `INSERT INTO public.connector_generation_fences (
             tenant_id, connector_id, fence_generation
           ) VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id, connector_id) DO UPDATE
             SET fence_generation = EXCLUDED.fence_generation,
                 updated_at_utc = clock_timestamp()
             WHERE public.connector_generation_fences.fence_generation
                   < EXCLUDED.fence_generation
           RETURNING fence_generation`,
          [tenantRef, connectorId, fenceGeneration],
        );
        if (result.rowCount === 1) return true;
        const existing = await client.query(
          `SELECT fence_generation FROM public.connector_generation_fences
           WHERE tenant_id = $1 AND connector_id = $2`,
          [tenantRef, connectorId],
        );
        return Number(existing.rows[0]?.['fence_generation']) ===
          fenceGeneration;
      },
    );
    return updated ? 'ok' : 'conflict';
  }

  public async setStatus(
    tenantRef: string,
    connectionId: string,
    nextStatus: ConnectionStatus,
  ): Promise<void> {
    await this.transaction(tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.connections
         SET status = $3, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId, nextStatus],
      );
      if (result.rowCount !== 1) {
        throw new Error('Cannot update status for a missing connection');
      }
    });
  }

  public async purge(tenantRef: string, connectionId: string): Promise<void> {
    await this.transaction(tenantRef, async client => {
      await client.query(
        `DELETE FROM public.credential_refresh_lease
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      await client.query(
        `DELETE FROM public.credential_payloads
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      await client.query(
        `DELETE FROM public.connections
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
    });
  }

  /** Atomically purges owner-verified custody and records unresolved revocation. */
  public async purgeOwnedConnectionAfterRevocation(
    input: ConnectionRevocationFinalizationInput,
  ): Promise<'ok' | 'not_found' | 'owner_mismatch'> {
    if (
      input.state.outcome === 'revocation_pending' &&
      (
        !/^[0-9a-f]{64}$/u.test(input.state.principalHash) ||
        input.state.auditHmacKeyVersion.length === 0 ||
        input.state.auditHmacKeyVersion.length > 128 ||
        input.state.auditHmacKeyVersion !==
          input.state.auditHmacKeyVersion.trim()
      )
    ) {
      throw new TypeError(
        'Pending revocation attribution must be bounded and canonical',
      );
    }
    return this.transaction(input.tenantRef, async client => {
      const owned = await client.query(
        `SELECT principal_kind, principal_id, provider_instance_id
         FROM public.connections
         WHERE tenant_id = $1 AND connection_id = $2
         FOR UPDATE`,
        [input.tenantRef, input.connectionId],
      );
      const row = owned.rows[0];
      if (row === undefined) return 'not_found';
      const storedPrincipal = principalFromRow(row);
      if (
        !samePrincipal(storedPrincipal, input.principal) ||
        text(row, 'provider_instance_id') !== input.providerInstanceId
      ) {
        return 'owner_mismatch';
      }

      await client.query(
        `DELETE FROM public.credential_refresh_lease
         WHERE tenant_id = $1 AND connection_id = $2`,
        [input.tenantRef, input.connectionId],
      );
      await client.query(
        `DELETE FROM public.credential_payloads
         WHERE tenant_id = $1 AND connection_id = $2`,
        [input.tenantRef, input.connectionId],
      );
      const deleted = await client.query(
        `DELETE FROM public.connections
         WHERE tenant_id = $1 AND connection_id = $2`,
        [input.tenantRef, input.connectionId],
      );
      if (deleted.rowCount !== 1) {
        throw new Error('Cannot purge an owner-verified connection');
      }

      if (input.state.outcome === 'revocation_pending') {
        await client.query(
          `INSERT INTO public.pending_connection_revocations (
             tenant_id, connection_id, provider_instance_id, pending_reason,
             status, principal_hash, audit_hmac_key_version
           ) VALUES ($1,$2,$3,$4,'pending',$5,$6)
           ON CONFLICT (tenant_id, connection_id) DO NOTHING`,
          [
            input.tenantRef,
            input.connectionId,
            input.providerInstanceId,
            input.state.pendingReason,
            input.state.principalHash,
            input.state.auditHmacKeyVersion,
          ],
        );
      }
      return 'ok';
    });
  }

  private requireEnvelopePolicy(): CredentialEnvelopeValidationPolicy {
    if (this.envelopePolicy === undefined) {
      invalid('missing validation policy');
    }
    return this.envelopePolicy;
  }

  private transaction<T>(
    tenantRef: string,
    work: Parameters<typeof inTenantTransaction<T>>[2],
  ): Promise<T> {
    return inTenantTransaction(
      this.pool,
      tenantRef,
      work,
      this.transactionOptions,
    );
  }
}

function inputPrincipalId(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'user' && right.kind === 'user') {
    return left.entityRef === right.entityRef;
  }
  if (left.kind === 'service' && right.kind === 'service') {
    return left.servicePrincipalId === right.servicePrincipalId;
  }
  return false;
}

function isoTimestamp(value: unknown): string {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    invalid('timestamp');
  }
  return toIsoTimestamp(value);
}

function stringArray(value: unknown): readonly string[] {
  const parsed = fromJson<unknown>(value);
  if (
    !Array.isArray(parsed) ||
    !parsed.every(item => typeof item === 'string')
  ) {
    invalid('granted permissions');
  }
  return parsed;
}
