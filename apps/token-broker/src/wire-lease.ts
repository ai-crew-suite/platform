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
import {
  consumeSecretEnvelope,
  type CredentialLease,
} from '@ai-crew-suite/workflow-core';
import type { TokenBrokerWireLease } from '@ai-crew-suite/token-broker-client';

/** Serializes a one-time broker grant without exposing its SecretEnvelope. */
export function serializeTokenBrokerWireLease(
  lease: Extract<CredentialLease, { readonly status: 'granted' }>,
  destinationOrigin: string,
  issuedAt: Date,
): TokenBrokerWireLease {
  if (
    Number.isNaN(issuedAt.getTime()) ||
    Number.isNaN(lease.expiresAt.getTime()) ||
    issuedAt.getTime() >= lease.expiresAt.getTime()
  ) {
    throw new TypeError('Token broker wire lease dates are invalid');
  }
  return consumeSecretEnvelope(
    lease.credential,
    destinationOrigin,
    secret => Object.freeze({
      protocolVersion: '1',
      issuedAtUtc: issuedAt.toISOString(),
      expiresAtUtc: lease.expiresAt.toISOString(),
      accessToken: secret.accessToken,
      tokenType: secret.tokenType,
      destinationOrigin,
      grantedScopes: [...secret.grantedScopes],
    }),
  );
}
