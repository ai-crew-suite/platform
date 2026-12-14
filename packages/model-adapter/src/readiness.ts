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
  ModelRequest,
  ModelEligibilityPolicy,
} from '@ai-crew-suite/reasoning-core';
import {
  CooldownRegistry,
  resolveModelCandidates,
} from '@ai-crew-suite/reasoning-core';
import type { ModelFailure, ModelTargetResolver, ResolvedModelTarget } from './index.js';

/** Provider-owned metadata sufficient for a token-free connectivity/auth probe. */
export type ReadinessTarget = Pick<
  ResolvedModelTarget,
  'provider' | 'endpointId' | 'credentialProfileId' | 'modelId'
>;

/** Probe must authenticate/connect without generating or exposing credential data. */
export interface InferenceReadinessProbe {
  check(target: ReadinessTarget): Promise<void>;
}

/** Dependencies needed to evaluate one bounded, ordered readiness chain. */
export interface InferenceReadinessOptions {
  readonly resolver: ModelTargetResolver;
  readonly probe: InferenceReadinessProbe;
  readonly cooldowns: CooldownRegistry;
  readonly classifyFailure: (
    error: unknown,
    request: ModelRequest,
    target: ResolvedModelTarget,
  ) => ModelFailure;
  readonly eligibilityPolicy?: ModelEligibilityPolicy;
  readonly candidateLimit: number;
}

/** Safe readiness result; provider errors and credential details never escape. */
export type InferenceReadinessResult =
  | { readonly ready: true; readonly checkedCandidates: number }
  | {
      readonly ready: false;
      readonly reason:
        | 'no_eligible_model'
        | 'cooling_down'
        | 'probe_failed'
        | 'principal_auth'
        | 'policy_denied'
        | 'quota'
        | 'cancelled';
      readonly checkedCandidates: number;
      readonly retryAfterMs?: number;
    };

function isSensitivity(
  value: ModelRequest['dataSensitivity'],
): value is NonNullable<ModelRequest['dataSensitivity']> {
  return value === 'public' ||
    value === 'internal' ||
    value === 'confidential' ||
    value === 'restricted';
}

/**
 * Probes ordered eligible gateways without invoking a generation or embedding API.
 * Dependency failures cool that endpoint and may redirect; auth/policy failures do not.
 */
export async function checkInferenceReadiness(
  request: ModelRequest,
  options: InferenceReadinessOptions,
): Promise<InferenceReadinessResult> {
  if (
    request.tenantRef.trim().length === 0 ||
    request.identity.tenantRef !== request.tenantRef ||
    (request.logicalModel.tenantRef !== undefined &&
      request.logicalModel.tenantRef !== request.tenantRef)
  ) {
    throw new TypeError('Readiness requires a matching verified tenant');
  }
  if (!isSensitivity(request.dataSensitivity)) {
    throw new TypeError('Readiness requires verified data sensitivity');
  }
  if (!Number.isSafeInteger(options.candidateLimit) || options.candidateLimit < 1) {
    throw new TypeError('Readiness candidate limit must be a positive integer');
  }
  if (request.signal?.aborted) {
    return { ready: false, reason: 'cancelled', checkedCandidates: 0 };
  }

  const targets = await options.resolver.resolveCandidates(request);
  const resolution = resolveModelCandidates({
    tenantRef: request.tenantRef,
    verifiedTenantRef: request.identity.tenantRef,
    alias: request.logicalModel.profileId,
    sensitivity: request.dataSensitivity,
    policy: options.eligibilityPolicy ?? {},
    candidates: targets,
    cooldowns: options.cooldowns,
  });
  if (resolution.candidates.length === 0) {
    if (resolution.coolingDown.length === 0) {
      return { ready: false, reason: 'no_eligible_model', checkedCandidates: 0 };
    }
    return {
      ready: false,
      reason: 'cooling_down',
      checkedCandidates: 0,
      retryAfterMs: Math.min(
        ...resolution.coolingDown.map(candidate => candidate.retryAfterMs),
      ),
    };
  }

  const targetsByKey = new Map(
    targets.map(target => [
      CooldownRegistry.key(target.endpointId, target.credentialProfileId),
      target,
    ]),
  );
  const candidates = resolution.candidates.flatMap(candidate => {
    const target = targetsByKey.get(
      CooldownRegistry.key(candidate.endpointId, candidate.credentialProfileId),
    );
    return target === undefined ? [] : [target];
  }).slice(0, options.candidateLimit);
  let checkedCandidates = 0;
  let retryAfterMs: number | undefined;

  for (const target of candidates) {
    const cooldownKey = CooldownRegistry.key(target.endpointId, target.credentialProfileId);
    const remaining = options.cooldowns.remainingMs(cooldownKey);
    if (remaining > 0) {
      retryAfterMs = Math.min(retryAfterMs ?? remaining, remaining);
      continue;
    }
    if (
      options.cooldowns.needsRecoveryProbe(cooldownKey) &&
      !options.cooldowns.admitRecoveryProbe(cooldownKey)
    ) {
      retryAfterMs = Math.min(retryAfterMs ?? 5_000, 5_000);
      continue;
    }
    if (request.signal?.aborted) {
      options.cooldowns.releaseRecoveryProbe(cooldownKey);
      return { ready: false, reason: 'cancelled', checkedCandidates };
    }
    try {
      checkedCandidates += 1;
      await options.probe.check({
        provider: target.provider,
        endpointId: target.endpointId,
        credentialProfileId: target.credentialProfileId,
        modelId: target.modelId,
      });
      options.cooldowns.recordSuccess(cooldownKey);
      return { ready: true, checkedCandidates };
    } catch (error) {
      const failure = options.classifyFailure(error, request, target);
      if (failure.kind === 'dependency') {
        options.cooldowns.recordFailure(
          cooldownKey,
          'dependency',
          failure.retryAfterMs,
        );
        const delay = options.cooldowns.remainingMs(cooldownKey);
        retryAfterMs = Math.min(retryAfterMs ?? delay, delay);
        continue;
      }
      options.cooldowns.releaseRecoveryProbe(cooldownKey);
      if (failure.kind === 'platform_profile_auth') {
        continue;
      }
      if (failure.kind === 'principal_auth') {
        return { ready: false, reason: 'principal_auth', checkedCandidates };
      }
      if (failure.kind === 'policy_denied') {
        return { ready: false, reason: 'policy_denied', checkedCandidates };
      }
      if (failure.kind === 'quota') {
        return { ready: false, reason: 'quota', checkedCandidates };
      }
      if (failure.kind === 'cancelled') {
        return { ready: false, reason: 'cancelled', checkedCandidates };
      }
      return { ready: false, reason: 'probe_failed', checkedCandidates };
    }
  }

  if (retryAfterMs !== undefined) {
    return {
      ready: false,
      reason: 'cooling_down',
      checkedCandidates,
      retryAfterMs,
    };
  }
  return { ready: false, reason: 'probe_failed', checkedCandidates };
}
