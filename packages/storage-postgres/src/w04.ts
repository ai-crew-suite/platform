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
import type {
  PgPool,
  PgQueryable,
  TenantTransactionOptions,
} from './database.js';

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
  readonly consentId: string;
  readonly connectorId: string;
  readonly connectorRevisionDigest: string;
  readonly requestedScopes: readonly string[];
  readonly stateHash: string;
  readonly codeVerifierCiphertext?: Uint8Array | Buffer;
  readonly redirectUri: string;
  readonly expiresAt: string;
  readonly providerAccountId?: string;
  readonly status: 'pending' | 'exchanging' | 'completed' | 'failed';
  readonly claimLeaseExpiresAt?: string;
  readonly completedAt?: string;
  readonly resultingConnectionId?: string;
  readonly failureCode?: string;
}

/** Durable OAuth callback and re-consent pin store. */
export interface OAuthConsentFlowStore {
  create(flow: OAuthConsentFlow): Promise<void>;
  createWithinPrincipalLimit?(
    flow: OAuthConsentFlow & {
      readonly codeVerifierCiphertext: Uint8Array | Buffer;
    },
    maxPendingConsentsPerPrincipal: number,
  ): Promise<'created' | 'capacity_exhausted'>;
  getByConsentId(
    tenantId: string,
    principalId: string,
    consentId: string,
  ): Promise<OAuthConsentFlow | undefined>;
  claimByConsentId(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly leaseMs: number;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'>;
  completeByConsentId(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'>;
  failByConsentId(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'>;
  pruneExpiredConsents?(
    input: {
      readonly tenantRef?: string;
      readonly nowUtc: string;
      readonly limit: number;
    },
  ): Promise<
    readonly {
      readonly tenantId: string;
      readonly consentId: string;
    }[]
  >;
  prunePrincipalConsents?(
    input: {
      readonly tenantRef: string;
      readonly principalId: string;
      readonly nowUtc: string;
      readonly limit: number;
    },
  ): Promise<{
    readonly prunedCount: number;
    readonly hasMore: boolean;
  }>;
  hasExpiredConsents?(
    input: {
      readonly tenantRef?: string;
      readonly nowUtc: string;
    },
  ): Promise<boolean>;
  /**
   * @deprecated Use getByConsentId(...). Remove in Phase P11.
   */
  get(
    tenantId: string,
    principalId: string,
    stateHash: string,
  ): Promise<OAuthConsentFlow | undefined>;
  /**
   * @deprecated Use claimByConsentId(...). Remove in Phase P11.
   */
  claim(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly stateHash: string;
    readonly leaseMs: number;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'>;
  /**
   * @deprecated Use completeByConsentId(...). Remove in Phase P11.
   */
  complete(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'>;
  /**
   * @deprecated Use failByConsentId(...). Remove in Phase P11.
   */
  fail(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly stateHash: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'>;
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
        status: effectLedgerStatus(row['status']),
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
      const approvalJsonValue: unknown = typeof row['approval_json'] === 'string'
        ? JSON.parse(row['approval_json'])
        : row['approval_json'];
      if (!isRecord(approvalJsonValue)) {
        throw new TypeError('Approval payload is invalid');
      }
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
        dryRunUnavailable: approvalJsonValue['dryRunUnavailable'] === true,
        approvals: approvalRequirements(approvalJsonValue['approvals']),
        expiresAt: timestamp(row['expires_at']).toISOString(),
        status: approvalStatus(row['status']),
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
  private readonly transactionOptions: Readonly<TenantTransactionOptions>;

  public constructor(
    private readonly pool: PgPool,
    transactionOptions: TenantTransactionOptions = {},
  ) {
    this.transactionOptions = Object.freeze({ ...transactionOptions });
  }

  public async create(flow: OAuthConsentFlow): Promise<void> {
    assertPendingFlow(flow);
    await inTenantTransaction(this.pool, flow.tenantId, async client => {
      await client.query(
        `INSERT INTO public.oauth_consents (
           tenant_id, principal_id, consent_id, connector_id,
           connector_revision_digest, requested_scopes, state_hash,
           code_verifier_ciphertext, redirect_uri, expires_at_utc,
           provider_account_id, status
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (tenant_id, state_hash) DO NOTHING`,
        [
          flow.tenantId,
          flow.principalId,
          flow.consentId,
          flow.connectorId,
          flow.connectorRevisionDigest,
          toJson(flow.requestedScopes),
          flow.stateHash,
          flow.codeVerifierCiphertext ?? null,
          flow.redirectUri,
          flow.expiresAt,
          flow.providerAccountId ?? null,
          flow.status,
        ],
      );
    }, this.transactionOptions);
  }

  public async createWithinPrincipalLimit(
    flow: OAuthConsentFlow & {
      readonly codeVerifierCiphertext: Uint8Array | Buffer;
    },
    maxPendingConsentsPerPrincipal: number,
  ): Promise<'created' | 'capacity_exhausted'> {
    assertPendingFlow(flow);
    assertVerifierCiphertext(flow.codeVerifierCiphertext);
    if (
      !Number.isInteger(maxPendingConsentsPerPrincipal) ||
      maxPendingConsentsPerPrincipal < 1 ||
      maxPendingConsentsPerPrincipal > 100
    ) {
      throw new TypeError(
        'maxPendingConsentsPerPrincipal must be an integer from 1 to 100',
      );
    }
    return inTenantTransaction(this.pool, flow.tenantId, async client => {
      await client.query(
        `SELECT pg_advisory_xact_lock(
           hashtextextended($1 || ':' || $2, 0)
         )`,
        [flow.tenantId, flow.principalId],
      );
      await client.query(
        `UPDATE public.oauth_consents
         SET status = 'failed',
             failure_code = CASE
               WHEN status = 'pending' THEN 'expired'
               ELSE 'exchange_lease_expired'
             END,
             claim_lease_expires_at_utc = NULL,
             code_verifier_ciphertext = NULL
         WHERE tenant_id = $1
           AND principal_id = $2
           AND (
             (status = 'pending' AND expires_at_utc <= clock_timestamp())
             OR (
               status = 'exchanging'
               AND (
                 claim_lease_expires_at_utc IS NULL
                 OR claim_lease_expires_at_utc <= clock_timestamp()
               )
             )
           )`,
        [flow.tenantId, flow.principalId],
      );
      const pending = await client.query(
        `SELECT count(*)::integer AS pending_count
         FROM public.oauth_consents
         WHERE tenant_id = $1
           AND principal_id = $2
           AND status = 'pending'
           AND expires_at_utc > clock_timestamp()`,
        [flow.tenantId, flow.principalId],
      );
      if (
        Number(pending.rows[0]?.['pending_count'] ?? 0) >=
        maxPendingConsentsPerPrincipal
      ) {
        return 'capacity_exhausted';
      }
      const inserted = await client.query(
        `INSERT INTO public.oauth_consents (
           tenant_id, principal_id, consent_id, connector_id,
           connector_revision_digest, requested_scopes, state_hash,
           code_verifier_ciphertext, redirect_uri, expires_at_utc,
           provider_account_id, status
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (tenant_id, state_hash) DO NOTHING
         RETURNING consent_id`,
        [
          flow.tenantId,
          flow.principalId,
          flow.consentId,
          flow.connectorId,
          flow.connectorRevisionDigest,
          toJson(flow.requestedScopes),
          flow.stateHash,
          flow.codeVerifierCiphertext,
          flow.redirectUri,
          flow.expiresAt,
          flow.providerAccountId ?? null,
          flow.status,
        ],
      );
      return inserted.rowCount === 1 ? 'created' : 'capacity_exhausted';
    }, this.transactionOptions);
  }

  public async getByConsentId(
    tenantId: string,
    principalId: string,
    consentId: string,
  ): Promise<OAuthConsentFlow | undefined> {
    assertConsentId(consentId);
    return this.getByIdentifier(
      tenantId,
      principalId,
      'consent_id',
      consentId,
    );
  }

  /** @deprecated Use getByConsentId(...). Remove in Phase P11. */
  public async get(
    tenantId: string,
    principalId: string,
    stateHash: string,
  ): Promise<OAuthConsentFlow | undefined> {
    assertStateHash(stateHash);
    return this.getByIdentifier(
      tenantId,
      principalId,
      'state_hash',
      stateHash,
    );
  }

  private async getByIdentifier(
    tenantId: string,
    principalId: string,
    identifierColumn: 'consent_id' | 'state_hash',
    identifier: string,
  ): Promise<OAuthConsentFlow | undefined> {
    return inTenantTransaction(this.pool, tenantId, async client => {
      const result = await client.query(
        `SELECT tenant_id, principal_id, consent_id, connector_id,
                connector_revision_digest, requested_scopes, state_hash,
                code_verifier_ciphertext, redirect_uri,
                expires_at_utc, provider_account_id, status,
                claim_lease_expires_at_utc, completed_at_utc,
                resulting_connection_id, failure_code
         FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3`,
        [tenantId, principalId, identifier],
      );
      const row = result.rows[0];
      if (!row) return undefined;
      return parseOAuthConsentFlow(row);
    }, this.transactionOptions);
  }

  public async claimByConsentId(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly leaseMs: number;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'> {
    assertConsentId(input.consentId);
    return this.claimByIdentifier(
      input.tenantId,
      input.principalId,
      'consent_id',
      input.consentId,
      input.leaseMs,
    );
  }

  /** @deprecated Use claimByConsentId(...). Remove in Phase P11. */
  public async claim(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly stateHash: string;
    readonly leaseMs: number;
  }): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'> {
    assertStateHash(input.stateHash);
    return this.claimByIdentifier(
      input.tenantId,
      input.principalId,
      'state_hash',
      input.stateHash,
      input.leaseMs,
    );
  }

  private async claimByIdentifier(
    tenantId: string,
    principalId: string,
    identifierColumn: 'consent_id' | 'state_hash',
    identifier: string,
    leaseMs: number,
  ): Promise<'claimed' | 'in_progress' | 'expired' | 'failed' | 'not_found'> {
    if (
      !Number.isSafeInteger(leaseMs) ||
      leaseMs <= 0 ||
      leaseMs > 300_000
    ) {
      throw new TypeError('leaseMs must be an integer from 1 to 300000');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const claimed = await client.query(
        `UPDATE public.oauth_consents
         SET status = 'exchanging',
             claim_lease_expires_at_utc =
               LEAST(
                 expires_at_utc,
                 clock_timestamp() + ($4::bigint * interval '1 millisecond')
               )
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3
           AND status = 'pending'
           AND expires_at_utc > clock_timestamp()
         RETURNING consent_id, state_hash`,
        [
          tenantId,
          principalId,
          identifier,
          leaseMs,
        ],
      );
      if (claimed.rowCount === 1) return 'claimed';
      const existing = await client.query(
        `SELECT status, expires_at_utc, claim_lease_expires_at_utc
         FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3`,
        [tenantId, principalId, identifier],
      );
      const row = existing.rows[0];
      if (row === undefined) return 'not_found';
      if (row['status'] === 'failed' || row['status'] === 'completed') {
        return 'failed';
      }
      if (timestamp(row['expires_at_utc']).getTime() <= Date.now()) {
        await client.query(
          `UPDATE public.oauth_consents
           SET status = 'failed', failure_code = 'expired',
               claim_lease_expires_at_utc = NULL,
               code_verifier_ciphertext = NULL
           WHERE tenant_id = $1 AND principal_id = $2
             AND ${identifierColumn} = $3
             AND status IN ('pending', 'exchanging')`,
          [tenantId, principalId, identifier],
        );
        return 'expired';
      }
      if (row['status'] === 'exchanging') {
        const claimExpiresAt = row['claim_lease_expires_at_utc'];
        const claimExpired = claimExpiresAt === null ||
          timestamp(claimExpiresAt).getTime() <= Date.now();
        if (claimExpired) {
          await client.query(
            `UPDATE public.oauth_consents
             SET status = 'failed',
                 failure_code = 'exchange_lease_expired',
                 claim_lease_expires_at_utc = NULL,
                 code_verifier_ciphertext = NULL
             WHERE tenant_id = $1 AND principal_id = $2
               AND ${identifierColumn} = $3
               AND status = 'exchanging'
               AND (
                 claim_lease_expires_at_utc IS NULL
                 OR claim_lease_expires_at_utc <= clock_timestamp()
               )
             RETURNING consent_id`,
            [tenantId, principalId, identifier],
          );
          return 'failed';
        }
      }
      return 'in_progress';
    }, this.transactionOptions);
  }

  public async completeByConsentId(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'> {
    assertConsentId(flow.consentId);
    return this.completeByIdentifier(
      flow,
      providerAccountId,
      'consent_id',
      flow.consentId,
      resultingConnectionId,
    );
  }

  /** @deprecated Use completeByConsentId(...). Remove in Phase P11. */
  public async complete(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'> {
    assertStateHash(flow.stateHash);
    return this.completeByIdentifier(
      flow,
      providerAccountId,
      'state_hash',
      flow.stateHash,
      resultingConnectionId,
    );
  }

  private async completeByIdentifier(
    flow: OAuthConsentFlow,
    providerAccountId: string,
    identifierColumn: 'consent_id' | 'state_hash',
    identifier: string,
    resultingConnectionId?: string,
  ): Promise<'completed' | 'flow_mismatch' | 'connector_changed' | 'expired' | 'account_mismatch' | 'conflict'> {
    return inTenantTransaction(this.pool, flow.tenantId, async client => {
      const result = await client.query(
        `SELECT * FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3
         FOR UPDATE`,
        [flow.tenantId, flow.principalId, identifier],
      );
      const row = result.rows[0];
      if (!row) return 'flow_mismatch';
      if (
        String(row['connector_id']) !== flow.connectorId ||
        String(row['connector_revision_digest']) !== flow.connectorRevisionDigest ||
        String(row['consent_id']) !== flow.consentId ||
        String(row['redirect_uri']) !== flow.redirectUri
      ) return 'connector_changed';
      const scopes = stringArray(row['requested_scopes']);
      if (JSON.stringify(scopes) !== JSON.stringify(flow.requestedScopes)) {
        return 'flow_mismatch';
      }
      if (timestamp(row['expires_at_utc']).getTime() <= Date.now()) {
        await client.query(
          `UPDATE public.oauth_consents
           SET status = 'failed', failure_code = 'expired',
               claim_lease_expires_at_utc = NULL,
               code_verifier_ciphertext = NULL
           WHERE tenant_id = $1 AND ${identifierColumn} = $2`,
          [flow.tenantId, identifier],
        );
        return 'expired';
      }
      if (row['provider_account_id'] !== null &&
          String(row['provider_account_id']) !== providerAccountId) {
        await client.query(
          `UPDATE public.oauth_consents
           SET status = 'failed', failure_code = 'account_mismatch',
               claim_lease_expires_at_utc = NULL,
               code_verifier_ciphertext = NULL
           WHERE tenant_id = $1 AND ${identifierColumn} = $2`,
          [flow.tenantId, identifier],
        );
        return 'account_mismatch';
      }
      const updated = await client.query(
        `UPDATE public.oauth_consents
         SET status = 'completed', resulting_connection_id = $4,
             completed_at_utc = clock_timestamp(),
             failure_code = NULL,
             claim_lease_expires_at_utc = NULL,
             code_verifier_ciphertext = NULL
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3
           AND status = 'exchanging'
         RETURNING consent_id, state_hash`,
        [
          flow.tenantId,
          flow.principalId,
          identifier,
          resultingConnectionId ?? null,
        ],
      );
      return updated.rowCount === 1 ? 'completed' : 'conflict';
    }, this.transactionOptions);
  }

  public async failByConsentId(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly consentId: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'> {
    assertConsentId(input.consentId);
    return this.failByIdentifier(
      input.tenantId,
      input.principalId,
      'consent_id',
      input.consentId,
      input.failureCode,
    );
  }

  /** Expires one bounded, deterministic consent batch and purges verifier material. */
  public async pruneExpiredConsents(input: {
    readonly tenantRef?: string;
    readonly nowUtc: string;
    readonly limit: number;
  }): Promise<
    readonly {
      readonly tenantId: string;
      readonly consentId: string;
    }[]
  > {
    if (
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 1_000
    ) {
      throw new TypeError('Consent prune limit must be from 1 to 1000');
    }
    const prune = async (
      query: PgQueryable,
    ): Promise<readonly { readonly tenantId: string; readonly consentId: string }[]> => {
      const result = await query.query(
        `WITH expired AS (
           SELECT tenant_id, consent_id, state_hash
           FROM public.oauth_consents
           WHERE ($1::text IS NULL OR tenant_id = $1)
             AND (
               (status = 'pending' AND expires_at_utc <= $2::timestamptz)
               OR (
                 status = 'exchanging'
                 AND claim_lease_expires_at_utc <= $2::timestamptz
               )
             )
           ORDER BY expires_at_utc, consent_id
           LIMIT $3
           FOR UPDATE SKIP LOCKED
         )
         UPDATE public.oauth_consents AS consent
         SET status = 'failed',
             failure_code = CASE
               WHEN consent.status = 'pending' THEN 'expired'
               ELSE 'exchange_lease_expired'
             END,
             claim_lease_expires_at_utc = NULL,
             code_verifier_ciphertext = NULL
         FROM expired
         WHERE consent.tenant_id = expired.tenant_id
           AND consent.consent_id = expired.consent_id
           AND consent.state_hash = expired.state_hash
         RETURNING consent.tenant_id, consent.consent_id`,
        [input.tenantRef ?? null, input.nowUtc, input.limit],
      );
      return result.rows.map(row => ({
        tenantId: String(row['tenant_id']),
        consentId: String(row['consent_id']),
      }));
    };
    if (input.tenantRef !== undefined) {
      return inTenantTransaction(
        this.pool,
        input.tenantRef,
        prune,
        this.transactionOptions,
      );
    }
    const result = await this.pool.query(
      `SELECT tenant_id, consent_id
       FROM public.prune_broker_expired_consents(
         $1::timestamptz, $2
       )`,
      [input.nowUtc, input.limit],
    );
    return result.rows.map(row => ({
      tenantId: String(row['tenant_id']),
      consentId: String(row['consent_id']),
    }));
  }

  /** Fails one bounded principal-owned consent batch without touching code material. */
  public async prunePrincipalConsents(input: {
    readonly tenantRef: string;
    readonly principalId: string;
    readonly nowUtc: string;
    readonly limit: number;
  }): Promise<{
    readonly prunedCount: number;
    readonly hasMore: boolean;
  }> {
    if (
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 1_000
    ) {
      throw new TypeError('Consent prune limit must be from 1 to 1000');
    }
    return inTenantTransaction(this.pool, input.tenantRef, async client => {
      const result = await client.query(
        `WITH selected AS (
           SELECT consent_id, state_hash
           FROM public.oauth_consents
           WHERE tenant_id = $1
             AND principal_id = $2
             AND status IN ('pending', 'exchanging')
           ORDER BY consent_id
           LIMIT $3
           FOR UPDATE SKIP LOCKED
         )
         UPDATE public.oauth_consents AS consent
         SET status = 'failed',
             failure_code = CASE
               WHEN consent.status = 'exchanging'
                 THEN 'principal_offboard'
               ELSE 'principal_offboard'
             END,
             completed_at_utc = $4::timestamptz,
             claim_lease_expires_at_utc = NULL,
             code_verifier_ciphertext = NULL
         FROM selected
         WHERE consent.tenant_id = $1
           AND consent.principal_id = $2
           AND consent.consent_id = selected.consent_id
           AND consent.state_hash = selected.state_hash
         RETURNING consent.consent_id`,
        [
          input.tenantRef,
          input.principalId,
          input.limit,
          input.nowUtc,
        ],
      );
      const remaining = await client.query(
        `SELECT consent_id FROM public.oauth_consents
         WHERE tenant_id = $1
           AND principal_id = $2
           AND status IN ('pending', 'exchanging')
         ORDER BY consent_id
         LIMIT 1`,
        [input.tenantRef, input.principalId],
      );
      return {
        prunedCount: result.rows.length,
        hasMore: remaining.rowCount === 1,
      };
    }, this.transactionOptions);
  }

  /** Checks whether a later bounded consent cleanup batch remains. */
  public async hasExpiredConsents(input: {
    readonly tenantRef?: string;
    readonly nowUtc: string;
  }): Promise<boolean> {
    if (input.tenantRef === undefined) {
      const result = await this.pool.query(
        `SELECT public.has_broker_expired_consents(
           $1::timestamptz
         ) AS has_more`,
        [input.nowUtc],
      );
      return result.rows[0]?.['has_more'] === true;
    }
    const result = await inTenantTransaction(
      this.pool,
      input.tenantRef,
      client => client.query(
        `SELECT consent_id
         FROM public.oauth_consents
         WHERE tenant_id = $1
           AND (
             (status = 'pending' AND expires_at_utc <= $2::timestamptz)
             OR (
               status = 'exchanging'
               AND claim_lease_expires_at_utc <= $2::timestamptz
             )
           )
         LIMIT 1`,
        [input.tenantRef, input.nowUtc],
      ),
      this.transactionOptions,
    );
    return result.rowCount === 1;
  }

  /** @deprecated Use failByConsentId(...). Remove in Phase P11. */
  public async fail(input: {
    readonly tenantId: string;
    readonly principalId: string;
    readonly stateHash: string;
    readonly failureCode: string;
  }): Promise<'failed' | 'conflict' | 'not_found'> {
    assertStateHash(input.stateHash);
    return this.failByIdentifier(
      input.tenantId,
      input.principalId,
      'state_hash',
      input.stateHash,
      input.failureCode,
    );
  }

  private async failByIdentifier(
    tenantId: string,
    principalId: string,
    identifierColumn: 'consent_id' | 'state_hash',
    identifier: string,
    candidateFailureCode: string,
  ): Promise<'failed' | 'conflict' | 'not_found'> {
    const failureCode = candidateFailureCode.trim();
    if (
      failureCode.length === 0 ||
      failureCode.length > 128 ||
      failureCode !== candidateFailureCode
    ) {
      throw new TypeError('failureCode must be a trimmed string of 1 to 128 characters');
    }
    return inTenantTransaction(this.pool, tenantId, async client => {
      const existing = await client.query(
        `UPDATE public.oauth_consents
         SET status = 'failed', failure_code = $4,
             claim_lease_expires_at_utc = NULL,
             code_verifier_ciphertext = NULL
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3
           AND status IN ('pending', 'exchanging')
         RETURNING consent_id, state_hash`,
        [tenantId, principalId, identifier, failureCode],
      );
      if (existing.rowCount === 1) return 'failed';
      const found = await client.query(
        `SELECT consent_id, state_hash FROM public.oauth_consents
         WHERE tenant_id = $1 AND principal_id = $2
           AND ${identifierColumn} = $3`,
        [tenantId, principalId, identifier],
      );
      return found.rowCount === 1 ? 'conflict' : 'not_found';
    }, this.transactionOptions);
  }
}

function assertPendingFlow(flow: OAuthConsentFlow): void {
  assertStateHash(flow.stateHash);
  assertConsentId(flow.consentId);
  assertRedirectUri(flow.redirectUri);
  if (flow.status !== 'pending') {
    throw new TypeError('New OAuth consent flows must be pending');
  }
  if (flow.codeVerifierCiphertext !== undefined) {
    assertVerifierCiphertext(flow.codeVerifierCiphertext);
  }
}

function assertVerifierCiphertext(value: Uint8Array | Buffer): void {
  if (
    !(value instanceof Uint8Array) ||
    value.byteLength === 0 ||
    value.byteLength > 4_096
  ) {
    throw new TypeError(
      'codeVerifierCiphertext must contain from 1 to 4096 bytes',
    );
  }
}

function assertConsentId(value: string): void {
  if (
    value.length === 0 ||
    value.length > 256 ||
    value !== value.trim()
  ) {
    throw new TypeError('consentId must be a trimmed string of 1 to 256 characters');
  }
}

function assertRedirectUri(value: string): void {
  if (
    value.length === 0 ||
    value.length > 2048 ||
    value !== value.trim()
  ) {
    throw new TypeError('redirectUri must be a trimmed string of 1 to 2048 characters');
  }
}

function assertStateHash(value: string): void {
  if (!/^[0-9a-f]{64}$/u.test(value)) {
    throw new TypeError('stateHash must be a lowercase SHA-256 digest');
  }
}

function timestamp(value: unknown): Date {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    throw new TypeError('OAuth consent timestamp is invalid');
  }
  return new Date(value);
}

function stringArray(value: unknown): readonly string[] {
  const parsed = typeof value === 'string'
    ? JSON.parse(value)
    : value;
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) {
    throw new TypeError('OAuth consent requested scopes are invalid');
  }
  return parsed;
}

function parseOAuthConsentStatus(value: unknown): OAuthConsentFlow['status'] {
  if (
    value === 'pending' ||
    value === 'exchanging' ||
    value === 'completed' ||
    value === 'failed'
  ) {
    return value;
  }
  throw new TypeError('OAuth consent status is invalid');
}

function parseOAuthConsentFlow(
  row: Readonly<Record<string, unknown>>,
): OAuthConsentFlow {
  const codeVerifierCiphertext = row['code_verifier_ciphertext'];
  const providerAccountId = row['provider_account_id'];
  const claimLeaseExpiresAt = row['claim_lease_expires_at_utc'];
  const completedAt = row['completed_at_utc'];
  const resultingConnectionId = row['resulting_connection_id'];
  const failureCode = row['failure_code'];
  return {
    tenantId: String(row['tenant_id']),
    principalId: String(row['principal_id']),
    consentId: text(row, 'consent_id'),
    connectorId: String(row['connector_id']),
    connectorRevisionDigest: String(row['connector_revision_digest']),
    requestedScopes: stringArray(row['requested_scopes']),
    stateHash: String(row['state_hash']).trim(),
    redirectUri: text(row, 'redirect_uri'),
    expiresAt: timestamp(row['expires_at_utc']).toISOString(),
    status: parseOAuthConsentStatus(row['status']),
    ...(codeVerifierCiphertext === null || codeVerifierCiphertext === undefined
      ? {}
      : {
          codeVerifierCiphertext:
            verifierCiphertext(codeVerifierCiphertext),
        }),
    ...(providerAccountId === null
      ? {}
      : { providerAccountId: String(providerAccountId) }),
    ...(claimLeaseExpiresAt === null
      ? {}
      : { claimLeaseExpiresAt: timestamp(claimLeaseExpiresAt).toISOString() }),
    ...(completedAt === null
      ? {}
      : { completedAt: timestamp(completedAt).toISOString() }),
    ...(resultingConnectionId === null
      ? {}
      : { resultingConnectionId: String(resultingConnectionId) }),
    ...(failureCode === null
      ? {}
      : { failureCode: String(failureCode) }),
  };
}

function verifierCiphertext(value: unknown): Uint8Array | Buffer {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError('OAuth consent verifier ciphertext is invalid');
  }
  assertVerifierCiphertext(value);
  return value;
}

function isRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(
  row: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw new TypeError(`OAuth consent ${key} is invalid`);
  }
  return value;
}

function effectLedgerStatus(value: unknown): EffectLedgerStatus {
  if (
    value === 'pending' ||
    value === 'committed' ||
    value === 'effect_outcome_unknown' ||
    value === 'failed'
  ) {
    return value;
  }
  throw new TypeError('Effect ledger status is invalid');
}

function approvalStatus(value: unknown): ApprovalRequest['status'] {
  if (
    value === 'pending' ||
    value === 'approved' ||
    value === 'rejected' ||
    value === 'expired' ||
    value === 'superseded'
  ) {
    return value;
  }
  throw new TypeError('Approval status is invalid');
}

function approvalRequirements(
  value: unknown,
): ApprovalRequest['approvals'] {
  if (
    !Array.isArray(value) ||
    !value.every(item =>
      isRecord(item) &&
      typeof item['approverGroupRef'] === 'string' &&
      item['minApprovals'] === 1 &&
      typeof item['separationOfDuties'] === 'boolean')
  ) {
    throw new TypeError('Approval requirements are invalid');
  }
  return value;
}

