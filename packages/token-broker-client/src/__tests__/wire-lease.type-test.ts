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
  createSecretEnvelope,
  type CredentialLease,
  type SecretEnvelope,
  type TokenBrokerWireLease,
} from '../index.js';

declare const wireLease: TokenBrokerWireLease;
declare const runtimeEnvelope: SecretEnvelope;
declare const envelopeRequest: {
  readonly url: string;
  readonly init: RequestInit;
};

declare function fetchWithEnvelope<T>(
  envelope: SecretEnvelope,
  input: {
    readonly url: string;
    readonly init: RequestInit;
  },
): Promise<T>;

// @ts-expect-error wire JSON must be rehydrated before runtime lease use.
const runtimeLease: CredentialLease = wireLease;

// @ts-expect-error wire JSON cannot be used as an in-memory envelope.
void consumeSecretEnvelope(wireLease, wireLease.destinationOrigin, () => true);

// @ts-expect-error wire JSON cannot reach privileged HTTP egress directly.
void fetchWithEnvelope(wireLease, envelopeRequest);

// @ts-expect-error protocol runtime envelopes do not expose token carriers.
void runtimeEnvelope.accessToken;

const hydratedEnvelope = createSecretEnvelope(
  'lease-client-p0',
  'https://api.github.example',
  new Date('2030-01-01T00:05:00.000Z'),
);
const hydratedLease = {
  status: 'granted',
  credential: hydratedEnvelope,
  expiresAt: hydratedEnvelope.expiresAt,
} satisfies CredentialLease;

void runtimeLease;
void hydratedLease;
