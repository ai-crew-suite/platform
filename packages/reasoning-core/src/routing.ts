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
import type { Clock } from '@ai-crew-suite/workflow-core';
import type { TenantRef } from '@ai-crew-suite/workflow-core';

/** Data classification order used to prevent routing to weaker endpoints. */
export type DataSensitivity = 'public' | 'internal' | 'confidential' | 'restricted';

const SENSITIVITY_RANK: Readonly<Record<DataSensitivity, number>> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};

/** A policy-approved destination for one logical model name. */
export interface ModelCandidate {
  readonly alias: string;
  readonly endpointId: string;
  readonly credentialProfileId: string;
  readonly provider: string;
  readonly modelId: string;
  readonly maximumSensitivity: DataSensitivity;
  readonly tenantRef?: TenantRef;
  readonly region?: string;
  readonly zeroDataRetention?: boolean;
  readonly supportsTools?: boolean;
  readonly supportsStructuredOutput?: boolean;
  readonly enabled: boolean;
}

/** Requirements that must all hold before a model endpoint is eligible. */
export interface ModelEligibilityPolicy {
  readonly requiredRegion?: string;
  readonly requireZeroDataRetention?: boolean;
  readonly requireTools?: boolean;
  readonly requireStructuredOutput?: boolean;
  readonly establishedEndpointId?: string;
}

/** Verified routing context. The tenant binding is compared, never inferred. */
export interface CandidateResolutionInput {
  readonly tenantRef: TenantRef;
  readonly verifiedTenantRef: TenantRef;
  readonly alias: string;
  readonly sensitivity: DataSensitivity;
  readonly policy: ModelEligibilityPolicy;
  readonly candidates: readonly ModelCandidate[];
  readonly cooldowns?: CooldownRegistry;
}

/** Ordered model candidates and the earliest policy-compliant retry time. */
export interface CandidateResolution {
  readonly candidates: readonly ModelCandidate[];
  readonly coolingDown: readonly {
    readonly candidate: ModelCandidate;
    readonly retryAfterMs: number;
  }[];
  readonly rejected: readonly {
    readonly endpointId: string;
    readonly reason: string;
  }[];
}

/** Failure classes that determine whether an endpoint becomes unavailable. */
export type EndpointFailureClass =
  | 'dependency'
  | 'principal_auth'
  | 'policy_denied'
  | 'quota'
  | 'cancelled';

interface CooldownState {
  readonly untilMs: number;
  readonly recoveryJitterMs: number;
  probeInFlight: boolean;
}

/** Worker-local endpoint cooldown registry; it never stores tenant state. */
export class CooldownRegistry {
  private readonly endpoints = new Map<string, CooldownState>();

  constructor(
    private readonly clock: Clock,
    private readonly intervalMs = 15_000,
  ) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new TypeError('Cooldown interval must be a positive finite duration');
    }
  }

  /** Returns a stable endpoint/profile key without a tenant component. */
  static key(endpointId: string, credentialProfileId: string): string {
    if (!endpointId.trim() || !credentialProfileId.trim()) {
      throw new TypeError('Endpoint and credential profile are required');
    }
    return `${endpointId}\u0000${credentialProfileId}`;
  }

  /** Records only dependency failures; auth and policy errors do not cool endpoints. */
  recordFailure(
    key: string,
    failureClass: EndpointFailureClass,
    retryAfterMs?: number,
    recoveryJitterMs = 0,
  ): void {
    if (failureClass !== 'dependency') {
      return;
    }
    if (!Number.isFinite(recoveryJitterMs) || recoveryJitterMs < 0) {
      throw new TypeError('Recovery jitter must be a non-negative finite duration');
    }
    const interval = Math.max(5_000, Math.min(60_000, this.intervalMs));
    if (
      retryAfterMs !== undefined &&
      (!Number.isFinite(retryAfterMs) || retryAfterMs < 0)
    ) {
      throw new TypeError('Provider retry delay must be a non-negative finite duration');
    }
    const providerDelay = retryAfterMs === undefined
      ? 0
      : Math.max(0, Math.floor(retryAfterMs));
    this.endpoints.set(key, {
      untilMs: this.clock.nowMs() + Math.max(interval, providerDelay),
      recoveryJitterMs,
      probeInFlight: false,
    });
  }

  /** Returns the remaining provider delay, or zero when a target is available. */
  remainingMs(key: string): number {
    const state = this.endpoints.get(key);
    if (state === undefined) {
      return 0;
    }
    return Math.max(0, state.untilMs + state.recoveryJitterMs - this.clock.nowMs());
  }

  /** Allows exactly one recovery probe after the cooldown and jitter expire. */
  admitRecoveryProbe(key: string): boolean {
    const state = this.endpoints.get(key);
    if (
      state === undefined ||
      this.clock.nowMs() < state.untilMs + state.recoveryJitterMs ||
      state.probeInFlight
    ) {
      return false;
    }
    state.probeInFlight = true;
    return true;
  }

  /** Indicates that a cooldown record requires a single recovery probe. */
  needsRecoveryProbe(key: string): boolean {
    return this.endpoints.has(key);
  }

  /** Releases a probe gate after a non-dependency failure. */
  releaseRecoveryProbe(key: string): void {
    const state = this.endpoints.get(key);
    if (state !== undefined) {
      state.probeInFlight = false;
    }
  }

  /** Clears a recovered endpoint after its admitted probe succeeds. */
  recordSuccess(key: string): void {
    this.endpoints.delete(key);
  }
}

/** Resolves an alias to candidates that preserve tenant and data policy. */
export function resolveModelCandidates(
  input: CandidateResolutionInput,
): CandidateResolution {
  if (
    !input.tenantRef ||
    !input.verifiedTenantRef ||
    input.tenantRef !== input.verifiedTenantRef
  ) {
    throw new TypeError('Model routing requires a matching verified tenant');
  }

  const candidates: ModelCandidate[] = [];
  const coolingDown: CandidateResolution['coolingDown'][number][] = [];
  const rejected: CandidateResolution['rejected'][number][] = [];

  for (const candidate of input.candidates) {
    let reason: string | undefined;
    if (!candidate.enabled || candidate.alias !== input.alias) {
      reason = 'not_enabled_for_alias';
    } else if (candidate.tenantRef !== undefined && candidate.tenantRef !== input.tenantRef) {
      reason = 'tenant_mismatch';
    } else if (
      SENSITIVITY_RANK[candidate.maximumSensitivity] <
      SENSITIVITY_RANK[input.sensitivity]
    ) {
      reason = 'data_classification_mismatch';
    } else if (
      input.policy.requiredRegion !== undefined &&
      candidate.region !== input.policy.requiredRegion
    ) {
      reason = 'region_mismatch';
    } else if (
      input.policy.requireZeroDataRetention === true &&
      candidate.zeroDataRetention !== true
    ) {
      reason = 'zero_data_retention_required';
    } else if (input.policy.requireTools === true && candidate.supportsTools !== true) {
      reason = 'tool_support_required';
    } else if (
      input.policy.requireStructuredOutput === true &&
      candidate.supportsStructuredOutput !== true
    ) {
      reason = 'structured_output_required';
    } else if (
      input.policy.establishedEndpointId !== undefined &&
      candidate.endpointId !== input.policy.establishedEndpointId
    ) {
      reason = 'established_endpoint_pinned';
    }

    if (reason !== undefined) {
      rejected.push({ endpointId: candidate.endpointId, reason });
      continue;
    }

    const cooldownKey = CooldownRegistry.key(
      candidate.endpointId,
      candidate.credentialProfileId,
    );
    const retryAfterMs = input.cooldowns?.remainingMs(cooldownKey) ?? 0;
    if (retryAfterMs > 0) {
      coolingDown.push({ candidate, retryAfterMs });
    } else {
      candidates.push(candidate);
    }
  }

  return {
    candidates,
    coolingDown,
    rejected,
  };
}
