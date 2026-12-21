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
  fetchWithEnvelope,
  type AuthenticatedHttpCapabilityInvoker,
  type CapabilityGatewayOptions,
  type CapabilityInvoker,
  type EnvelopeFetchInput,
  type SafeProcessRequest,
} from '../index.js';
import {
  rehydrateCredentialLease,
  type ExternalBrokerBundleV1,
  type TokenBrokerWireLease,
} from '@ai-crew-suite/token-broker-client';
import type {
  CapabilityDescriptor,
  CapabilityInvocationIntent,
  CredentialLease,
  SecretEnvelope,
  TokenBroker,
} from '@ai-crew-suite/workflow-core';

declare const wireLease: TokenBrokerWireLease;
declare const envelope: SecretEnvelope;
declare const broker: TokenBroker;
declare const externalBundle: ExternalBrokerBundleV1;
declare const lease: CredentialLease;
declare const descriptor: CapabilityDescriptor;
declare const invocation: CapabilityInvocationIntent;

const request = {
  url: 'https://example.test/resource',
  init: { method: 'GET' },
  decode: async response => response.ok,
} satisfies EnvelopeFetchInput<boolean>;

void fetchWithEnvelope(envelope, request);
const hydratedLease = rehydrateCredentialLease(wireLease);
if (hydratedLease.status === 'granted') {
  void fetchWithEnvelope(hydratedLease.credential, request);
}

// @ts-expect-error wire JSON cannot enter authenticated HTTP egress.
void fetchWithEnvelope(wireLease, request);

// @ts-expect-error raw access-token projection is not public.
void envelope.accessToken;

// @ts-expect-error raw secret projection is not public.
void envelope.secret;

// @ts-expect-error envelopes cannot enter subprocess arguments.
const envelopeArgs: SafeProcessRequest['args'] = [envelope];

// @ts-expect-error credential leases cannot enter subprocess arguments.
const leaseArgs: SafeProcessRequest['args'] = [lease];

// @ts-expect-error envelopes cannot enter subprocess environment values.
const envelopeEnv: SafeProcessRequest['env'] = { PATH: envelope };

// @ts-expect-error credential leases cannot enter subprocess environment values.
const leaseEnv: SafeProcessRequest['env'] = { PATH: lease };

const authenticatedInvoker: AuthenticatedHttpCapabilityInvoker =
  async (_descriptor, _intent, _args, context) => context.origin;

const genericInvoker: CapabilityInvoker =
  async (_descriptor, _intent, _args) => undefined;

// @ts-expect-error the generic invoker has no fourth envelope context.
void genericInvoker(descriptor, invocation, {}, { credential: envelope });

declare function acceptsGatewayOptions(
  options: CapabilityGatewayOptions,
): void;

acceptsGatewayOptions({
  centralPolicy: { evaluate: async () => true },
  isKilled: async () => false,
  tokenBroker: broker,
});

acceptsGatewayOptions({
  centralPolicy: { evaluate: async () => true },
  isKilled: async () => false,
  // @ts-expect-error external bundles must be resolved before gateway wiring.
  tokenBroker: externalBundle,
});

void envelopeArgs;
void leaseArgs;
void envelopeEnv;
void leaseEnv;
void authenticatedInvoker;
