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
  registerExternalBrokerBundle,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  freezeAwsExternalBrokerConfig,
  type AwsExternalBrokerBundleOptions,
} from './config.js';
import { loadAwsSecretsManagerTransport } from './optional-sdk.js';
import { AwsSecretsManagerClient } from './secrets-manager-client.js';

const IMPLEMENTATION_PACKAGE =
  '@ai-crew-suite/token-broker-external-aws';
const IMPLEMENTATION_VERSION = '0.0.1';

/**
 * Creates the exact, frozen P10 bundle for AWS Secrets Manager.
 *
 * The injected transport wins over SDK loading. Without one, the optional
 * SDK peer is resolved only while this factory is running.
 *
 * @throws when configuration, a sovereignty binding, or the optional peer is
 * unavailable.
 */
export async function createAwsExternalBrokerBundle(
  options: AwsExternalBrokerBundleOptions,
): Promise<ExternalBrokerBundleV1> {
  const config = freezeAwsExternalBrokerConfig(options);
  const transport = await loadAwsSecretsManagerTransport(config);
  const acquire = Object.freeze(
    new AwsSecretsManagerClient(config, transport),
  );
  const bundle = config.consent === undefined
    ? Object.freeze({
        protocolVersion: 1,
        acquire,
      })
    : Object.freeze({
        protocolVersion: 1,
        acquire,
        consent: config.consent,
      });
  return registerExternalBrokerBundle(bundle, Object.freeze({
    externalProvider: 'aws-secrets-manager',
    implementationPackage: IMPLEMENTATION_PACKAGE,
    implementationVersion: IMPLEMENTATION_VERSION,
    protocolVersion: 1,
    workloadIdentity: config.workloadIdentity,
    consent: config.consent === undefined ? 'unsupported' : 'configured',
    optionalCapabilities: Object.freeze({
      binding: false,
      management: false,
      consent: config.consent !== undefined,
    }),
  }));
}
