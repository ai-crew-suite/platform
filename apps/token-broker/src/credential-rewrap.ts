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
  CredentialStore,
  KeyContext,
  KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import {
  encodeCanonicalEnvelopeAad,
  parseAndValidateCredentialEnvelopeV1,
  validateCredentialEnvelopeForProvider,
  type BrokerClock,
} from '@ai-crew-suite/token-broker-runtime';
import type { TenantRef } from '@ai-crew-suite/workflow-core';
import { adminOperationInProgressRouteError } from './route-errors.js';
import type { SingleFlightGuard } from './single-flight.js';

/** Closed bounded rewrap operation. */
export interface RewrapOperationInput {
  readonly tenantRef: TenantRef;
  readonly activeKekId: string;
  readonly activeKekVersion: string;
  readonly requestedBatchSize?: number;
}

/** Frozen dependencies for broker-local KMS/CAS rewrap. */
export interface RewrapOperationDependencies {
  readonly store: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly singleFlight: SingleFlightGuard;
  readonly configuredBatchSize: number;
  readonly pitrRetentionDays: number;
  readonly clock: BrokerClock;
}

/** Convergent response for one bounded rewrap batch. */
export interface RewrapOperationResult {
  readonly rewrappedCount: number;
  readonly remainingDeprecatedReferences: number;
  readonly hasMore: boolean;
  readonly safeToDeleteAfterUtc: string | null;
}

function batchSize(requested: number | undefined, configured: number): number {
  if (
    !Number.isSafeInteger(configured) ||
    configured < 1 ||
    configured > 1_000 ||
    (requested !== undefined &&
      (!Number.isSafeInteger(requested) || requested < 1 || requested > 1_000))
  ) {
    throw new TypeError('Rewrap batch policy is invalid');
  }
  return Math.min(requested ?? configured, configured, 1_000);
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw new DOMException('Operation aborted', 'AbortError');
}

/** Rewraps one convergent batch without holding PostgreSQL work across KMS. */
export async function rewrapDeprecatedCredentials(
  input: RewrapOperationInput,
  dependencies: RewrapOperationDependencies,
  signal: AbortSignal,
): Promise<RewrapOperationResult> {
  const release = dependencies.singleFlight.tryAcquire(
    `credential-rewrap:${input.tenantRef}`,
  );
  if (release === undefined) {
    throw adminOperationInProgressRouteError();
  }
  try {
    const limit = batchSize(
      input.requestedBatchSize,
      dependencies.configuredBatchSize,
    );
    if (
      dependencies.store.listDeprecatedCredentialCandidates === undefined ||
      dependencies.store.compareAndSwapRewrappedSecret === undefined ||
      dependencies.store.getKekReferenceEvidence === undefined
    ) {
      throw new TypeError('Credential rewrap storage is unavailable');
    }
    const candidates =
      await dependencies.store.listDeprecatedCredentialCandidates({
        tenantRef: input.tenantRef,
        activeKekId: input.activeKekId,
        activeKekVersion: input.activeKekVersion,
        limit,
      });
    let rewrappedCount = 0;
    for (const candidate of candidates) {
      throwIfAborted(signal);
      const metadata = await dependencies.store.getMetadata(
        candidate.tenantRef,
        candidate.connectionId,
      );
      if (
        metadata === undefined ||
        metadata.generation !== candidate.connectionGeneration
      ) {
        continue;
      }
      const validated = validateCredentialEnvelopeForProvider(
        candidate.encryptedCredential.envelope,
        dependencies.keyProtectionProvider,
      );
      const context: KeyContext = {
        tenantId: candidate.tenantRef,
        connectionId: candidate.connectionId,
        principalKind: metadata.principal.kind,
        principalId: metadata.principal.kind === 'user'
          ? metadata.principal.entityRef
          : metadata.principal.servicePrincipalId,
        providerInstanceId: metadata.providerInstanceId,
        purpose: 'provider-credential',
        generation: metadata.generation,
      };
      const wrapped = await dependencies.keyProtectionProvider.rewrapKey({
        wrappedKey: {
          kekProvider: validated.envelope.kekProvider,
          kekId: validated.envelope.kekId,
          kekVersion: validated.envelope.kekVersion,
          kekWrapAlgorithm: validated.envelope.kekWrapAlgorithm,
          wrappedDek: validated.envelope.wrappedDek,
        },
        context,
        canonicalAad: encodeCanonicalEnvelopeAad(context),
      });
      const nextEnvelope = parseAndValidateCredentialEnvelopeV1(
        JSON.stringify({
          ...validated.envelope,
          kekProvider: wrapped.kekProvider,
          kekId: wrapped.kekId,
          kekVersion: wrapped.kekVersion,
          kekWrapAlgorithm: wrapped.kekWrapAlgorithm,
          wrappedDek: wrapped.wrappedDek,
        }),
        {
          activeProviderId: dependencies.keyProtectionProvider.providerId,
          allowedKekIds: new Set([wrapped.kekId]),
          knownKekVersions: new Map([
            [wrapped.kekId, new Set([wrapped.kekVersion])],
          ]),
          approvedKekWrapAlgorithms: new Set([
            wrapped.kekWrapAlgorithm,
          ]),
        },
      );
      const result =
        await dependencies.store.compareAndSwapRewrappedSecret({
          candidate,
          encryptedCredential: {
            ...candidate.encryptedCredential,
            envelope: JSON.stringify(nextEnvelope.envelope),
          },
        });
      if (result === 'ok') rewrappedCount += 1;
    }
    const remaining =
      await dependencies.store.listDeprecatedCredentialCandidates({
        tenantRef: input.tenantRef,
        activeKekId: input.activeKekId,
        activeKekVersion: input.activeKekVersion,
        limit: 1_000,
      });
    const source = candidates[0];
    let safeToDeleteAfterUtc: string | null = null;
    if (source !== undefined) {
      const evidence = await dependencies.store.getKekReferenceEvidence(
        input.tenantRef,
        source.kekId,
        source.kekVersion,
      );
      if (
        evidence.liveReferenceCount === 0 &&
        evidence.lastReferenceOrRewrapAtUtc !== null
      ) {
        const timestamp = Date.parse(evidence.lastReferenceOrRewrapAtUtc);
        if (Number.isFinite(timestamp)) {
          safeToDeleteAfterUtc = new Date(
            timestamp + dependencies.pitrRetentionDays * 86_400_000,
          ).toISOString();
        }
      }
    }
    return Object.freeze({
      rewrappedCount,
      remainingDeprecatedReferences: remaining.length,
      hasMore: remaining.length > 0,
      safeToDeleteAfterUtc,
    });
  } finally {
    release();
  }
}
