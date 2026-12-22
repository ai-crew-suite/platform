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
import { randomUUID } from 'node:crypto';
import {
  decryptCredentialPayload,
  type BrokerClock,
  type BrokerCredentialProviderRegistry,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderGrant,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createAuditLogEntry,
  type AuditLogSink,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import type { BrokerAuditHmacConfig } from './audit-attribution.js';

/** Frozen bounded backoff and batch policy for pending revocation work. */
export interface PendingRevocationWorkerOptions {
  readonly batchSize: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly maxAttempts: number;
  readonly maxAgeMs: number;
  readonly random: () => number;
}

/** Immutable worker dependencies for storage, provider, KMS, and audit. */
export interface PendingRevocationWorkerDependencies {
  readonly store: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
}

/** Aggregate bounded result for one worker invocation. */
export interface PendingRevocationWorkerRunResult {
  readonly processedCount: number;
  readonly terminalCount: number;
  readonly rescheduledCount: number;
  readonly failedCount: number;
}

/** One bounded pending-revocation invocation. */
export interface PendingRevocationWorker {
  runOnce(signal: AbortSignal): Promise<PendingRevocationWorkerRunResult>;
}

function validateOptions(options: PendingRevocationWorkerOptions): void {
  if (
    !Number.isSafeInteger(options.batchSize) ||
    options.batchSize < 1 ||
    options.batchSize > 100 ||
    !Number.isSafeInteger(options.baseBackoffMs) ||
    options.baseBackoffMs < 100 ||
    options.baseBackoffMs > 60_000 ||
    !Number.isSafeInteger(options.maxBackoffMs) ||
    options.maxBackoffMs < options.baseBackoffMs ||
    options.maxBackoffMs > 86_400_000 ||
    !Number.isSafeInteger(options.maxAttempts) ||
    options.maxAttempts < 1 ||
    options.maxAttempts > 1_000 ||
    !Number.isSafeInteger(options.maxAgeMs) ||
    options.maxAgeMs < 1
  ) {
    throw new TypeError('Pending revocation worker policy is invalid');
  }
}

function backoff(
  options: PendingRevocationWorkerOptions,
  attemptCount: number,
): number {
  const random = options.random();
  if (!Number.isFinite(random) || random < 0 || random > 1) {
    throw new TypeError('Pending revocation jitter source is invalid');
  }
  const exponential = options.baseBackoffMs * (2 ** attemptCount);
  const capped = Math.min(
    options.maxBackoffMs,
    Number.isFinite(exponential) ? exponential : options.maxBackoffMs,
  );
  const jittered = capped * (0.8 + random * 0.4);
  return Math.round(Math.min(options.maxBackoffMs, jittered));
}

async function audit(
  dependencies: PendingRevocationWorkerDependencies,
  input: {
    readonly tenantRef: TenantRef;
    readonly principalHash: string;
    readonly providerInstanceId: string;
    readonly auditHmacKeyVersion: string;
    readonly attemptCount: number;
    readonly reason: string;
    readonly outcome: 'terminal' | 'rescheduled' | 'failed';
  },
): Promise<void> {
  const receipt = await dependencies.auditLogSink.append(createAuditLogEntry({
    tenantRef: input.tenantRef,
    eventId: randomUUID(),
    eventType: 'token_broker.pending_revocation',
    occurredAt: dependencies.clock.now().toISOString(),
    actor: {
      kind: 'service',
      servicePrincipalId: `hmac-sha256:${input.principalHash}`,
    },
    payload: {
      principalHash: input.principalHash,
      auditHmacKeyVersion: input.auditHmacKeyVersion,
      providerInstanceId: input.providerInstanceId,
      attemptCount: input.attemptCount,
      reason: input.reason,
      outcome: input.outcome,
    },
  }));
  if (
    typeof receipt.durableRecordedAt !== 'string' ||
    Number.isNaN(Date.parse(receipt.durableRecordedAt))
  ) {
    throw new TypeError('Pending revocation audit receipt is unavailable');
  }
}

/** Creates a one-batch worker with fenced retry ownership and bounded backoff. */
export function createPendingRevocationWorker(
  options: PendingRevocationWorkerOptions,
  dependencies: PendingRevocationWorkerDependencies,
): PendingRevocationWorker {
  validateOptions(options);
  const listPending =
    dependencies.store.listPendingRevocations?.bind(dependencies.store);
  const claimPending =
    dependencies.store.claimPendingRevocation?.bind(dependencies.store);
  const reschedulePending =
    dependencies.store.reschedulePendingRevocation?.bind(dependencies.store);
  const failPending =
    dependencies.store.failPendingRevocation?.bind(dependencies.store);
  const deletePending =
    dependencies.store.deletePendingRevocationAfterConfirmation?.bind(
      dependencies.store,
    );
  if (
    listPending === undefined ||
    claimPending === undefined ||
    reschedulePending === undefined ||
    failPending === undefined ||
    deletePending === undefined
  ) {
    throw new TypeError('Pending revocation worker storage is unavailable');
  }
  return Object.freeze({
    runOnce: async (signal: AbortSignal) => {
      const now = dependencies.clock.now();
      const records = await listPending({
        nowUtc: now.toISOString(),
        limit: options.batchSize,
      });
      let terminalCount = 0;
      let rescheduledCount = 0;
      let failedCount = 0;
      let processedCount = 0;
      for (const record of records) {
        if (signal.aborted) break;
        const workerLeaseId = randomUUID();
        const claim = await claimPending({
          tenantRef: record.tenantRef,
          connectionId: record.connectionId,
          workerLeaseId,
          leaseMs: Math.max(30_000, options.baseBackoffMs),
          nowUtc: dependencies.clock.now().toISOString(),
        });
        if (claim !== 'claimed') continue;
        processedCount += 1;
        const ageMs = now.getTime() - Date.parse(record.createdAtUtc);
        const failureCode =
          record.attemptCount >= options.maxAttempts
            ? 'attempts_exhausted'
            : ageMs > options.maxAgeMs
              ? 'age_exhausted'
              : undefined;
        if (failureCode !== undefined) {
          await failPending({
            tenantRef: record.tenantRef,
            connectionId: record.connectionId,
            workerLeaseId,
            terminalFailureCode: failureCode,
          });
          await audit(dependencies, {
            tenantRef: record.tenantRef,
            principalHash: record.principalHash,
            auditHmacKeyVersion: record.auditHmacKeyVersion,
            providerInstanceId: record.providerInstanceId,
            attemptCount: record.attemptCount,
            reason: failureCode,
            outcome: 'failed',
          });
          failedCount += 1;
          continue;
        }
        const principal: PrincipalRef = {
          kind: 'service',
          servicePrincipalId: `hmac-sha256:${record.principalHash}`,
        };
        let grant: ProviderGrant;
        try {
          grant = await decryptCredentialPayload(
            record.retryCredential,
            {
              tenantRef: record.tenantRef,
              connectionId: record.connectionId,
              principal,
              providerInstanceId: record.providerInstanceId,
              generation: record.retryCredential.generation,
            },
            dependencies.keyProtectionProvider,
          );
        } catch {
          if (signal.aborted) break;
          const attemptCount = record.attemptCount + 1;
          await audit(dependencies, {
            tenantRef: record.tenantRef,
            principalHash: record.principalHash,
            auditHmacKeyVersion: record.auditHmacKeyVersion,
            providerInstanceId: record.providerInstanceId,
            attemptCount,
            reason: 'upstream_failed',
            outcome: 'rescheduled',
          });
          const updated = await reschedulePending({
            tenantRef: record.tenantRef,
            connectionId: record.connectionId,
            workerLeaseId,
            attemptCount,
            nextAttemptAtUtc: new Date(
              dependencies.clock.now().getTime() +
                backoff(options, attemptCount),
            ).toISOString(),
            pendingReason: 'upstream_failed',
          });
          if (updated === 'updated') rescheduledCount += 1;
          continue;
        }
        const instance = dependencies.providerInstances.resolveRequired(
          record.providerInstanceId,
        );
        const provider = dependencies.providers.resolve(instance.providerType);
        if (provider === undefined) {
          throw new TypeError('TOKEN_BROKER_PROVIDER_TYPE_UNAVAILABLE');
        }
        const attemptCount = record.attemptCount + 1;
        let outcome: 'revoked' | 'already_revoked' | 'unsupported';
        let reason = 'upstream_failed';
        let providerThrew = false;
        try {
          outcome = await provider.revokeGrant({
            tenantRef: record.tenantRef,
            principal,
            providerInstance: instance,
            accessToken: grant.accessToken,
            connectionId: record.connectionId,
          }, signal);
        } catch (error) {
          if (signal.aborted) break;
          outcome = 'unsupported';
          providerThrew = true;
          if (
            typeof error === 'object' &&
            error !== null &&
            'name' in error &&
            (error.name === 'AbortError' || error.name === 'TimeoutError')
          ) {
            reason = 'upstream_timeout';
          }
        }
        if (outcome === 'revoked' || outcome === 'already_revoked') {
          await audit(dependencies, {
            tenantRef: record.tenantRef,
            principalHash: record.principalHash,
            auditHmacKeyVersion: record.auditHmacKeyVersion,
            providerInstanceId: record.providerInstanceId,
            attemptCount,
            reason: outcome,
            outcome: 'terminal',
          });
          const deleted =
            await deletePending({
              tenantRef: record.tenantRef,
              connectionId: record.connectionId,
              workerLeaseId,
            });
          if (deleted === 'deleted') terminalCount += 1;
          continue;
        }
        const normalizedReason = providerThrew ? reason : 'unsupported';
        const nextAttemptAtUtc = new Date(
          dependencies.clock.now().getTime() +
            backoff(options, attemptCount),
        ).toISOString();
        await audit(dependencies, {
          tenantRef: record.tenantRef,
          principalHash: record.principalHash,
          auditHmacKeyVersion: record.auditHmacKeyVersion,
          providerInstanceId: record.providerInstanceId,
          attemptCount,
          reason: normalizedReason,
          outcome: 'rescheduled',
        });
        const updated =
          await reschedulePending({
            tenantRef: record.tenantRef,
            connectionId: record.connectionId,
            workerLeaseId,
            attemptCount,
            nextAttemptAtUtc,
            pendingReason: normalizedReason,
          });
        if (updated === 'updated') rescheduledCount += 1;
      }
      return Object.freeze({
        processedCount,
        terminalCount,
        rescheduledCount,
        failedCount,
      });
    },
  });
}
