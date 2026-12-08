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
  ApprovalDecision,
  ApprovalRequest,
} from '@ai-crew-suite/workflow-core';
import { inTenantTransaction, toJson } from './database.js';
import type { PgPool } from './database.js';

/** Durable status of an external capability effect. */
export type EffectLedgerStatus =
  | 'pending'
  | 'committed'
  | 'effect_outcome_unknown'
  | 'failed';

/** A durable effect ledger row used to reconcile retries. */
export interface EffectLedgerRecord {
  readonly tenantId: string;
  readonly logicalRunId: string;
  readonly operationKey: string;
  readonly status: EffectLedgerStatus;
  readonly payloadDigest: string;
  readonly receiptId?: string;
  readonly outcome: unknown;
  readonly attempt: number;
  readonly version: number;
}

/** CAS port for durable external-effect settlement. */
export interface EffectLedgerStore {
  get(input: {
    readonly tenantId: string;
    readonly logicalRunId: string;
    readonly operationKey: string;
  }): Promise<EffectLedgerRecord | undefined>;
  settle(input: EffectLedgerRecord & {
    readonly expectedVersion: number;
  }): Promise<'ok' | 'conflict'>;
}

/** CAS port for durable approval requests and decisions. */
export interface ApprovalStore {
  create(request: ApprovalRequest): Promise<'created' | 'existing'>;
  get(tenantId: string, approvalId: string): Promise<ApprovalRequest | undefined>;
  settle(
    request: ApprovalRequest,
    decision: ApprovalDecision,
  ): Promise<'settled' | 'conflict' | 'mismatch'>;
}

/** A pinned OAuth/re-consent flow record. */
export interface OAuthConsentFlow {
  readonly tenantId: string;
  readonly principalId: string;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly requestedScopes: readonly string[];
  readonly callbackNonce: string;
  readonly expiresAt: string;
  readonly providerAccountId?: string;
  readonly status: 'pending' | 'completed' | 'expired' | 'mismatch' | 'cancelled';
}

/** Durable OAuth callback and re-consent pin store. */
export interface OAuthConsentFlowStore {
  create(flow: OAuthConsentFlow): Promise<void>;
  get(
    tenantId: string,
    principalId: string,
    callbackNonce: string,
  ): Promise<OAuthConsentFlow | undefined>;
  complete(
    flow: OAuthConsentFlow,
    providerAccountId: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'>;
}

/** PostgreSQL effect ledger implementation. */
export class PostgresEffectLedgerStore implements EffectLedgerStore {
  public constructor(private readonly pool: PgPool) {}

  public async get(input: {
    readonly tenantId: string;
    readonly logicalRunId: string;
    readonly operationKey: string;
  }): Promise<EffectLedgerRecord | undefined> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const result = await client.query(
        `SELECT tenant_id, logical_run_id, operation_key, status, payload_digest,
                receipt_id, outcome_json, attempt, version
         FROM public.capability_effect_ledger
         WHERE tenant_id = $1 AND logical_run_id = $2 AND operation_key = $3`,
        [input.tenantId, input.logicalRunId, input.operationKey],
      );
      const row = result.rows[0];
      return row ? {
        tenantId: String(row['tenant_id']),
        logicalRunId: String(row['logical_run_id']),
        operationKey: String(row['operation_key']),
        status: row['status'] as EffectLedgerStatus,
        payloadDigest: String(row['payload_digest']),
        ...(row['receipt_id'] === null ? {} : { receiptId: String(row['receipt_id']) }),
        outcome: row['outcome_json'],
        attempt: Number(row['attempt']),
        version: Number(row['version']),
      } : undefined;
    });
  }

  public async settle(input: EffectLedgerRecord & {
    readonly expectedVersion: number;
  }): Promise<'ok' | 'conflict'> {
    return inTenantTransaction(this.pool, input.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.capability_effect_ledger (
           tenant_id, logical_run_id, operation_key, status, payload_digest,
           receipt_id, outcome_json, attempt, version
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
         ON CONFLICT (tenant_id, logical_run_id, operation_key) DO UPDATE
           SET status = EXCLUDED.status,
               payload_digest = EXCLUDED.payload_digest,
               receipt_id = EXCLUDED.receipt_id,
               outcome_json = EXCLUDED.outcome_json,
               attempt = EXCLUDED.attempt,
               version = EXCLUDED.version,
               updated_at_utc = clock_timestamp()
           WHERE public.capability_effect_ledger.version = $10
         RETURNING version`,
        [
          input.tenantId,
          input.logicalRunId,
          input.operationKey,
          input.status,
          input.payloadDigest,
          input.receiptId ?? null,
          toJson(input.outcome),
          input.attempt,
          input.expectedVersion + 1,
          input.expectedVersion,
        ],
      );
      return inserted.rowCount === 1 ? 'ok' : 'conflict';
    });
  }
}

/** PostgreSQL approval request/decision CAS implementation. */
export class PostgresApprovalStore implements ApprovalStore {
  public constructor(private readonly pool: PgPool) {}

  public async create(request: ApprovalRequest): Promise<'created' | 'existing'> {
    return inTenantTransaction(this.pool, request.tenantId, async client => {
      const inserted = await client.query(
        `INSERT INTO public.approval_requests (
           tenant_id, approval_id, run_id, checkpoint_id, attempt,
           requester_principal_id, payload_digest, connector_revision_digest,
           capability_id, capability_version, status, version, expires_at,
           approval_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
         ON CONFLICT (tenant_id, approval_id) DO NOTHING
         RETURNING approval_id`,
        [
          request.tenantId, request.approvalId, request.runId, request.checkpointId,
          request.attempt, request.requesterPrincipalId, request.payloadDigest,
          request.connectorRevisionDigest, request.capabilityId, request.capabilityVersion,
          request.status, request.version, request.expiresAt,
          toJson({ approvals: request.approvals, dryRunUnavailable: request.dryRunUnavailable }),
        ],
      );
      return inserted.rowCount === 1 ? 'created' : 'existing';
    });
  }

  public async get(
    tenantId: string,
    approvalId: string,
  ): Promise<ApprovalRequest | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query(
        `SELECT * FROM public.approval_requests
         WHERE tenant_id = $1 AND approval_id = $2`,
        [tenantId, approvalId],
      );
      const row = result.rows[0];
      if (!row) return undefined;
      const approvalJson = typeof row['approval_json'] === 'string'
        ? JSON.parse(row['approval_json'] as string)
        : row['approval_json'];
      return {
        approvalId: String(row['approval_id']),
        tenantId: String(row['tenant_id']),
        runId: String(row['run_id']),
        checkpointId: String(row['checkpoint_id']),
        attempt: Number(row['attempt']),
        requesterPrincipalId: String(row['requester_principal_id']),
        capabilityId: String(row['capability_id']),
        capabilityVersion: String(row['capability_version']),
        payloadDigest: String(row['payload_digest']),
        connectorRevisionDigest: String(row['connector_revision_digest']),
        dryRunUnavailable: Boolean(approvalJson?.dryRunUnavailable),
        approvals: (approvalJson?.approvals ?? []) as ApprovalRequest['approvals'],
        expiresAt: new Date(row['expires_at'] as Date | string).toISOString(),
        status: row['status'] as ApprovalRequest['status'],
        version: Number(row['version']),
      };
    });
  }

  public async settle(
    request: ApprovalRequest,
    decision: ApprovalDecision,
  ): Promise<'settled' | 'conflict' | 'mismatch'> {
    if (
      request.approvalId !== decision.approvalId ||
      request.tenantId !== decision.tenantId ||
      request.runId !== decision.runId ||
      request.checkpointId !== decision.checkpointId ||
      request.attempt !== decision.attempt ||
      request.payloadDigest !== decision.payloadDigest ||
      request.connectorRevisionDigest !== decision.connectorRevisionDigest ||
      (decision.expectedVersion !== undefined &&
        decision.expectedVersion !== request.version)
    ) {
      return 'mismatch';
    }
    if (
      decision.approverPrincipalId === request.requesterPrincipalId &&
      request.approvals.some(requirement => requirement.separationOfDuties)
    ) {
      return 'mismatch';
    }
    const status = decision.outcome === 'approve'
      ? 'approved'
      : decision.outcome === 'reject'
        ? 'rejected'
        : 'pending';
    return inTenantTransaction(this.pool, request.tenantId, async client => {
      const updated = await client.query(
        `UPDATE public.approval_requests
         SET status = $3, approver_principal_id = $4, version = version + 1,
             updated_at_utc = clock_timestamp()
         WHERE tenant_id = $1 AND approval_id = $2
           AND version = $5 AND status = 'pending'
         RETURNING version`,
        [
          request.tenantId,
          request.approvalId,
          status,
          decision.approverPrincipalId,
          request.version,
        ],
      );
      if (updated.rowCount !== 1) return 'conflict';
      await client.query(
        `INSERT INTO public.approval_decisions (
           tenant_id, approval_id, approver_principal_id, run_id, checkpoint_id,
           attempt, payload_digest, connector_revision_digest, outcome,
           expected_version
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (tenant_id, approval_id, approver_principal_id) DO NOTHING`,
        [
          decision.tenantId,
          decision.approvalId,
          decision.approverPrincipalId,
          decision.runId,
          decision.checkpointId,
          decision.attempt,
          decision.payloadDigest,
          decision.connectorRevisionDigest,
          decision.outcome,
          decision.expectedVersion ?? null,
        ],
      );
      return 'settled';
    });
  }
}

/** PostgreSQL OAuth flow pinning and callback settlement. */
export class PostgresOAuthConsentFlowStore implements OAuthConsentFlowStore {
  public constructor(private readonly pool: PgPool) {}

  public async create(flow: OAuthConsentFlow): Promise<void> {
    await inTenantTransaction(this.pool, flow.tenantId, async client => {
      await client.query(
        `INSERT INTO public.oauth_consents (
           tenant_id, principal_id, connector_id, connector_revision_digest,
           requested_scopes, callback_nonce, expires_at, provider_account_id,
           status, flow_json
         ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb)
         ON CONFLICT (tenant_id, callback_nonce) DO NOTHING`,
        [
          flow.tenantId,
          flow.principalId,
          flow.connectorId,
          flow.connectorRevisionDigest,
          toJson(flow.requestedScopes),
          flow.callbackNonce,
          flow.expiresAt,
          flow.providerAccountId ?? null,
          flow.status,
          toJson({}),
        ],
      );
    });
  }

  public async get(
    tenantId: string,
    principalId: string,
    callbackNonce: string,
  ): Promise<OAuthConsentFlow | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query(
        `SELECT * FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2 AND callback_nonce = $3`,
        [tenantId, principalId, callbackNonce],
      );
      const row = result.rows[0];
      if (!row) return undefined;
      const scopes = typeof row['requested_scopes'] === 'string'
        ? JSON.parse(row['requested_scopes'] as string)
        : row['requested_scopes'];
      return {
        tenantId: String(row['tenant_id']),
        principalId: String(row['principal_id']),
        connectorId: String(row['connector_id']),
        connectorRevisionDigest: String(row['connector_revision_digest']),
        requestedScopes: scopes as readonly string[],
        callbackNonce: String(row['callback_nonce']),
        expiresAt: new Date(row['expires_at'] as Date | string).toISOString(),
        ...(row['provider_account_id'] === null
          ? {}
          : { providerAccountId: String(row['provider_account_id']) }),
        status: row['status'] as OAuthConsentFlow['status'],
      };
    });
  }

  public async complete(
    flow: OAuthConsentFlow,
    providerAccountId: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'> {
    const now = Date.now();
    if (new Date(flow.expiresAt).getTime() <= now) return 'expired';
    return inTenantTransaction(this.pool, flow.tenantId, async client => {
      const result = await client.query(
        `SELECT * FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2 AND callback_nonce = $3
         FOR UPDATE`,
        [flow.tenantId, flow.principalId, flow.callbackNonce],
      );
      const row = result.rows[0];
      if (!row) return 'flow_mismatch';
      if (
        String(row['connector_id']) !== flow.connectorId ||
        String(row['connector_revision_digest']) !== flow.connectorRevisionDigest
      ) return 'connector_changed';
      const scopes = typeof row['requested_scopes'] === 'string'
        ? JSON.parse(row['requested_scopes'] as string)
        : row['requested_scopes'];
      if (JSON.stringify(scopes) !== JSON.stringify(flow.requestedScopes)) {
        return 'flow_mismatch';
      }
      if (new Date(row['expires_at'] as Date | string).getTime() <= now) {
        await client.query(
          `UPDATE public.oauth_consents SET status = 'expired'
           WHERE tenant_id = $1 AND callback_nonce = $2`,
          [flow.tenantId, flow.callbackNonce],
        );
        return 'expired';
      }
      if (row['provider_account_id'] !== null &&
          String(row['provider_account_id']) !== providerAccountId) {
        await client.query(
          `UPDATE public.oauth_consents SET status = 'mismatch'
           WHERE tenant_id = $1 AND callback_nonce = $2`,
          [flow.tenantId, flow.callbackNonce],
        );
        return 'account_mismatch';
      }
      const updated = await client.query(
        `UPDATE public.oauth_consents
         SET status = 'completed', provider_account_id = $4
         WHERE tenant_id = $1 AND principal_id = $2 AND callback_nonce = $3
           AND status = 'pending'
         RETURNING callback_nonce`,
        [flow.tenantId, flow.principalId, flow.callbackNonce, providerAccountId],
      );
      return updated.rowCount === 1 ? 'completed' : 'conflict';
    });
  }
}

