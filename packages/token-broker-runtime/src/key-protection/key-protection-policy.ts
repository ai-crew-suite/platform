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
import type { KeyProtectionProvider, KeyReference } from '../contracts/key-protection.js';
import {
  CredentialEnvelopeValidationError,
  parseAndValidateCredentialEnvelopeV1,
  type CredentialEnvelopeValidationPolicy,
  type KekWrapAlgorithm,
  type ValidatedCredentialEnvelopeV1,
} from '../credential-envelope.js';

const providerPolicies = new WeakMap<
  KeyProtectionProvider,
  CredentialEnvelopeValidationPolicy
>();

/** Copies and freezes one immutable provider envelope policy. */
export function freezeCredentialEnvelopeValidationPolicy(
  policy: CredentialEnvelopeValidationPolicy,
): CredentialEnvelopeValidationPolicy {
  if (
    typeof policy.activeProviderId !== 'string' ||
    policy.activeProviderId.length === 0 ||
    policy.activeProviderId !== policy.activeProviderId.trim()
  ) {
    throw new CredentialEnvelopeValidationError('envelope_kek_invalid');
  }
  const allowedKekIds = new Set(policy.allowedKekIds);
  const knownKekVersions = new Map<string, ReadonlySet<string>>();
  for (const [kekId, versions] of policy.knownKekVersions) {
    knownKekVersions.set(kekId, new Set(versions));
  }
  for (const kekId of allowedKekIds) {
    if (!knownKekVersions.has(kekId)) {
      throw new CredentialEnvelopeValidationError('envelope_kek_invalid');
    }
  }
  return Object.freeze({
    activeProviderId: policy.activeProviderId,
    allowedKekIds,
    knownKekVersions,
    approvedKekWrapAlgorithms:
      new Set<KekWrapAlgorithm>(policy.approvedKekWrapAlgorithms),
  });
}

/** Associates a provider instance with its frozen pre-crypto policy. */
export function registerKeyProtectionPolicy(
  provider: KeyProtectionProvider,
  policy: CredentialEnvelopeValidationPolicy,
): void {
  if (providerPolicies.has(provider)) {
    throw new TypeError('TOKEN_BROKER_KEY_PROVIDER_POLICY_ALREADY_REGISTERED');
  }
  providerPolicies.set(provider, freezeCredentialEnvelopeValidationPolicy(policy));
}

/** Returns the exact policy registered for a provider composition. */
export function keyProtectionPolicyFor(
  provider: KeyProtectionProvider,
): CredentialEnvelopeValidationPolicy | undefined {
  return providerPolicies.get(provider);
}

/** Validates an envelope with the exact policy bound to one provider instance. */
export function validateCredentialEnvelopeForProvider(
  raw: string | Uint8Array,
  provider: KeyProtectionProvider,
): ValidatedCredentialEnvelopeV1 {
  const policy = providerPolicies.get(provider);
  if (policy === undefined) {
    throw new CredentialEnvelopeValidationError('envelope_kek_invalid');
  }
  return parseAndValidateCredentialEnvelopeV1(raw, policy);
}

/** Propagates an existing raw provider policy through a composition wrapper. */
export function inheritKeyProtectionPolicy(
  wrapper: KeyProtectionProvider,
  wrapped: KeyProtectionProvider,
): void {
  const policy = providerPolicies.get(wrapped);
  if (policy !== undefined) {
    providerPolicies.set(wrapper, policy);
  }
}

/** Validates wrapping metadata before a provider dispatch. */
export function validateWrappingMetadata(
  reference: KeyReference,
  policy: CredentialEnvelopeValidationPolicy,
): void {
  const versions = policy.knownKekVersions.get(reference.kekId);
  if (
    reference.kekProvider !== policy.activeProviderId ||
    !policy.allowedKekIds.has(reference.kekId) ||
    !versions?.has(reference.kekVersion) ||
    !policy.approvedKekWrapAlgorithms.has(reference.kekWrapAlgorithm)
  ) {
    throw new CredentialEnvelopeValidationError(
      policy.approvedKekWrapAlgorithms.has(reference.kekWrapAlgorithm)
        ? 'envelope_kek_invalid'
        : 'envelope_algorithm_invalid',
    );
  }
}
