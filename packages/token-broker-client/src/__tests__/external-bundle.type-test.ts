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
  ConnectionBindingPort,
  ConnectionManagementPort,
  ExternalBrokerBundleV1,
  ExternalConsentPort,
  TokenBroker,
  ExternalSecretResolver,
  ExternalBrokerBundleMetadataV1,
} from '../index.js';
import {
  externalBrokerBundleMetadata,
  registerExternalBrokerBundle,
  validateExternalBrokerBundle,
} from '../index.js';

declare const acquire: TokenBroker & ExternalSecretResolver;
declare const binding: ConnectionBindingPort;
declare const management: ConnectionManagementPort;
declare const consent: ExternalConsentPort;
declare function setClient(bundle: ExternalBrokerBundleV1): void;
declare function createExecutionWorker(options: {
  readonly tokenBroker?: ExternalBrokerBundleV1;
}): void;

// @ts-expect-error every bundle requires an acquisition capability.
setClient({ protocolVersion: 1 });
// @ts-expect-error protocol version is the numeric literal one.
setClient({ protocolVersion: '1', acquire });
// @ts-expect-error protocol version two is closed.
setClient({ protocolVersion: 2, acquire });
// @ts-expect-error optional capability shapes remain closed.
setClient({ protocolVersion: 1, acquire, undocumented: true });

const acquireOnly = {
  protocolVersion: 1,
  acquire,
} satisfies ExternalBrokerBundleV1;
const complete = {
  protocolVersion: 1,
  acquire,
  binding,
  management,
  consent,
} satisfies ExternalBrokerBundleV1;
const metadata = {
  externalProvider: 'type-test',
  implementationPackage: '@example/type-test',
  implementationVersion: '1.0.0',
  protocolVersion: 1,
  workloadIdentity: {
    kind: 'test',
    assumptions: 'No privileged workload identity is used.',
  },
  consent: 'configured',
  optionalCapabilities: {
    binding: true,
    management: true,
    consent: true,
  },
} satisfies ExternalBrokerBundleMetadataV1;

setClient(acquireOnly);
setClient(complete);
createExecutionWorker({ tokenBroker: complete });
const registered = registerExternalBrokerBundle(complete, metadata);
externalBrokerBundleMetadata(registered);
validateExternalBrokerBundle(registered, 'type-test');
