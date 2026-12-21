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
  ConnectionBindingMetadata,
  ConnectionMetadata,
  ConnectionStatus,
  CredentialStore,
  EncryptedCredentialRecord,
  KeyProtectionProvider,
  KeyContext,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  PrincipalRef,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { fromJson, inTenantTransaction, toJson } from './database.js';
import type { PgPool } from './database.js';

interface CiphertextEnvelope {
  readonly ciphertext: string;
  readonly nonce: string;
  readonly authTag: string;
}

interface WrappedDekEnvelope {
  readonly wrappedDek: string;
  readonly kekId: string;
  readonly kekVersion: string;
}

class GenerationConflict extends Error {}

function decodeEnvelope<T extends object>(
  serialized: string,
  fields: readonly string[],
): T {
  const parsed = fromJson<Record<string, unknown>>(serialized);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    fields.some(field => typeof parsed[field] !== 'string')
  ) {
    throw new TypeError('Credential ciphertext envelope is malformed');
  }
  return parsed as T;
}

function connectionMetadata(row: Record<string, unknown>): ConnectionMetadata {
  const principalId = String(row['principal_id']);
  return {
    connectionId: String(row['connection_id']),
    tenantRef: createTenantRef(String(row['tenant_id'])),
    principal:
      row['principal_kind'] === 'service'
        ? { kind: 'service', servicePrincipalId: principalId }
        : { kind: 'user', entityRef: principalId },
    providerInstanceId: String(row['provider_instance_id']),
    providerAccountId: String(row['provider_account_id']),
    status: row['status'] as ConnectionStatus,
    generation: Number(row['generation']),
    grantedPermissions: fromJson<readonly string[]>(row['granted_permissions']),
  };
}

/** Broker-only PostgreSQL implementation of credential custody. */
export class PostgresCredentialStore implements CredentialStore {
  constructor(private readonly pool: PgPool) {}

  /** Lists only non-secret binding fields for connections owned by one principal. */
  async listBindingMetadata(
    tenantRef: string,
    principal: PrincipalRef,
  ): Promise<readonly ConnectionBindingMetadata[]> {
    const principalKind = principal.kind;
    const principalId = principal.kind === 'user'
      ? principal.entityRef
      : principal.servicePrincipalId;
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, tenant_id, principal_kind, principal_id,
                provider_instance_id, status
         FROM public.connections
         WHERE tenant_id = $1 AND principal_kind = $2 AND principal_id = $3
         ORDER BY connection_id`,
        [tenantRef, principalKind, principalId],
      );
      return result.rows.map(row => ({
        connectionId: String(row['connection_id']),
        tenantRef: createTenantRef(String(row['tenant_id'])),
        principal: principalKind === 'user'
          ? { kind: 'user' as const, entityRef: String(row['principal_id']) }
          : { kind: 'service' as const, servicePrincipalId: String(row['principal_id']) },
        providerInstanceId: String(row['provider_instance_id']),
        status: row['status'] as ConnectionStatus,
      }));
    });
  }

  /** Acquires a cross-replica refresh lease or reports an active holder. */
  async acquireRefreshLease(
    tenantRef: string,
    connectionId: string,
    holderId: string,
    generation: number,
    leaseMs: number,
  ): Promise<'acquired' | 'held'> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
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
  async releaseRefreshLease(
    tenantRef: string,
    connectionId: string,
    holderId: string,
  ): Promise<void> {
    await inTenantTransaction(this.pool, tenantRef, async client => {
      await client.query(
        `DELETE FROM public.credential_refresh_lease
         WHERE tenant_id = $1 AND connection_id = $2 AND holder_id = $3`,
        [tenantRef, connectionId, holderId],
      );
    });
  }

  async getMetadata(
    tenantRef: string,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT connection_id, tenant_id, principal_kind, principal_id, provider_instance_id,
                provider_account_id, status, granted_permissions, generation
         FROM public.connections
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      return result.rows[0] === undefined
        ? undefined
        : connectionMetadata(result.rows[0]);
    });
  }

  async readSecret(
    tenantRef: string,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT ciphertext, nonce, auth_tag, wrapped_dek, kek_id, kek_version, generation
         FROM public.credential_payloads
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return undefined;
      }
      const ciphertext: CiphertextEnvelope = {
        ciphertext: Buffer.from(row['ciphertext'] as Uint8Array).toString('base64'),
        nonce: Buffer.from(row['nonce'] as Uint8Array).toString('base64'),
        authTag: Buffer.from(row['auth_tag'] as Uint8Array).toString('base64'),
      };
      const wrapped: WrappedDekEnvelope = {
        wrappedDek: Buffer.from(row['wrapped_dek'] as Uint8Array).toString('base64'),
        kekId: String(row['kek_id']),
        kekVersion: String(row['kek_version']),
      };
      return {
        connectionId,
        tenantRef: createTenantRef(tenantRef),
        ciphertext: toJson(ciphertext),
        generation: Number(row['generation']),
        wrappedKeyRef: toJson(wrapped),
      };
    });
  }

  /** Re-wraps a persisted credential DEK without changing payload ciphertext or AEAD context. */
  async rewrapSecret(
    tenantRef: string,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'> {
    return inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `SELECT payload.ciphertext, payload.nonce, payload.auth_tag,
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
      if (!row) return 'not_found';
      const wrapped: WrappedDekEnvelope = {
        wrappedDek: Buffer.from(row['wrapped_dek'] as Uint8Array).toString('base64'),
        kekId: String(row['kek_id']),
        kekVersion: String(row['kek_version']),
      };
      const principalKind = row['principal_kind'] === 'service'
        ? 'service'
        : 'user';
      const context: KeyContext = {
        tenantId: String(tenantRef),
        connectionId,
        principalKind,
        principalId: String(row['principal_id']),
        providerInstanceId: String(row['provider_instance_id']),
        purpose: 'provider-credential',
        generation: Number(row['generation']),
      };
      const rewrapped = await keyProvider.rewrap(
        {
          keyId: wrapped.kekId,
          ciphertext: wrapped.wrappedDek,
        },
        context,
      );
      const updated = await client.query(
        `UPDATE public.credential_payloads
         SET wrapped_dek = $3, kek_id = $4, kek_version = $5,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND connection_id = $2
         RETURNING generation`,
        [
          tenantRef,
          connectionId,
          Buffer.from(rewrapped.ciphertext, 'base64'),
          rewrapped.keyId,
          rewrapped.keyId,
        ],
      );
      return updated.rowCount === 1 ? 'ok' : 'not_found';
    });
  }

  /** Alias for composition roots that describe the operation as KEK rewrap. */
  async rewrapCredentialSecret(
    tenantRef: string,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'> {
    return this.rewrapSecret(tenantRef, connectionId, keyProvider);
  }

  async compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'> {
    const ciphertext = decodeEnvelope<CiphertextEnvelope>(
      record.ciphertext,
      ['ciphertext', 'nonce', 'authTag'],
    );
    const wrapped = decodeEnvelope<WrappedDekEnvelope>(
      record.wrappedKeyRef,
      ['wrappedDek', 'kekId', 'kekVersion'],
    );
    if (record.generation !== expectedGeneration + 1) {
      throw new TypeError('Credential generation must advance by exactly one');
    }

    try {
      await inTenantTransaction(this.pool, record.tenantRef, async client => {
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

        const updated = await client.query(
          `UPDATE public.credential_payloads
           SET ciphertext = $3, nonce = $4, auth_tag = $5, wrapped_dek = $6,
               kek_id = $7, kek_version = $8, generation = $9,
               updated_at_utc = clock_timestamp()
           WHERE tenant_id = $1 AND connection_id = $2 AND generation = $10`,
          [
            record.tenantRef,
            record.connectionId,
            Buffer.from(ciphertext.ciphertext, 'base64'),
            Buffer.from(ciphertext.nonce, 'base64'),
            Buffer.from(ciphertext.authTag, 'base64'),
            Buffer.from(wrapped.wrappedDek, 'base64'),
            wrapped.kekId,
            wrapped.kekVersion,
            record.generation,
            expectedGeneration,
          ],
        );
        if (updated.rowCount === 0 && expectedGeneration === 0) {
          const inserted = await client.query(
            `INSERT INTO public.credential_payloads (
               tenant_id, connection_id, ciphertext, nonce, auth_tag, wrapped_dek,
               kek_id, kek_version, generation
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (tenant_id, connection_id) DO NOTHING`,
            [
              record.tenantRef,
              record.connectionId,
              Buffer.from(ciphertext.ciphertext, 'base64'),
              Buffer.from(ciphertext.nonce, 'base64'),
              Buffer.from(ciphertext.authTag, 'base64'),
              Buffer.from(wrapped.wrappedDek, 'base64'),
              wrapped.kekId,
              wrapped.kekVersion,
              record.generation,
            ],
          );
          if (inserted.rowCount !== 1) {
            throw new GenerationConflict();
          }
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
        if (advanced.rowCount !== 1) {
          throw new GenerationConflict();
        }
      });
      return 'ok';
    } catch (error) {
      if (error instanceof GenerationConflict) {
        return 'conflict';
      }
      throw error;
    }
  }

  async advanceCredentialGenerationFence(
    tenantRef: string,
    connectorId: string,
    fenceGeneration: number,
  ): Promise<'ok' | 'conflict'> {
    const updated = await inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `INSERT INTO public.connector_generation_fences (
           tenant_id, connector_id, fence_generation
         ) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, connector_id) DO UPDATE
           SET fence_generation = EXCLUDED.fence_generation,
               updated_at_utc = clock_timestamp()
           WHERE public.connector_generation_fences.fence_generation < EXCLUDED.fence_generation
         RETURNING fence_generation`,
        [tenantRef, connectorId, fenceGeneration],
      );
      if (result.rowCount === 1) {
        return true;
      }
      const existing = await client.query(
        `SELECT fence_generation FROM public.connector_generation_fences
         WHERE tenant_id = $1 AND connector_id = $2`,
        [tenantRef, connectorId],
      );
      return Number(existing.rows[0]?.['fence_generation']) === fenceGeneration;
    });
    return updated ? 'ok' : 'conflict';
  }

  async setStatus(
    tenantRef: string,
    connectionId: string,
    status: ConnectionStatus,
  ): Promise<void> {
    await inTenantTransaction(this.pool, tenantRef, async client => {
      const result = await client.query(
        `UPDATE public.connections
         SET status = $3, updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND connection_id = $2`,
        [tenantRef, connectionId, status],
      );
      if (result.rowCount !== 1) {
        throw new Error('Cannot update status for a missing connection');
      }
    });
  }

  async purge(tenantRef: string, connectionId: string): Promise<void> {
    await inTenantTransaction(this.pool, tenantRef, async client => {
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
}
