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
  type ExternalBrokerBundleMetadataV1,
  type ExternalBrokerBundleV1,
  type ExternalConsentPort,
} from '@ai-crew-suite/token-broker-client';
import {
  parseAzureExternalBrokerConfig,
  type AzureExternalBrokerDependencies,
  type ParsedAzureExternalBrokerConfig,
} from './config.js';
import { createAzureAcquirePort } from './key-vault-client.js';
import {
  loadAzureSecretTransport,
  loadDynamicAzurePeer,
} from './optional-sdk.js';

const IMPLEMENTATION_PACKAGE =
  '@ai-crew-suite/token-broker-external-azure';
const IMPLEMENTATION_VERSION = '0.0.1';

function consentPort(
  config: ParsedAzureExternalBrokerConfig,
): ExternalConsentPort | undefined {
  const authorizationUrl = config.externalConsentUrl;
  if (authorizationUrl === undefined) return undefined;
  const port: ExternalConsentPort = {
    async createAuthorizationUrl(input) {
      const match = config.secrets.some(mapping =>
        mapping.tenantRef === input.tenantRef &&
        mapping.providerInstanceId === input.providerInstanceId
      );
      if (!match || input.postConnectRedirectUri !== undefined) {
        throw new TypeError('EXTERNAL_ADAPTER_CONSENT_INPUT_INVALID');
      }
      return Object.freeze({
        status: 'external_consent',
        authorizationUrl,
      });
    },
  };
  return Object.freeze(port);
}

function metadata(
  config: ParsedAzureExternalBrokerConfig,
  supportsConsent: boolean,
): ExternalBrokerBundleMetadataV1 {
  return Object.freeze({
    externalProvider: config.externalProvider,
    implementationPackage: IMPLEMENTATION_PACKAGE,
    implementationVersion: IMPLEMENTATION_VERSION,
    protocolVersion: 1,
    workloadIdentity: Object.freeze({
      kind: config.workloadIdentity.kind,
      assumptions: config.workloadIdentity.assumptions,
    }),
    consent: supportsConsent ? 'configured' : 'unsupported',
    optionalCapabilities: Object.freeze({
      binding: false,
      management: false,
      consent: supportsConsent,
    }),
  });
}

/**
 * Builds a frozen Azure Key Vault external broker bundle.
 *
 * Configuration and optional peers are resolved before the returned bundle is
 * registered. No SDK operation occurs during factory construction.
 */
export async function createAzureExternalBrokerBundle(
  input: unknown,
  dependencies: AzureExternalBrokerDependencies = Object.freeze({}),
): Promise<ExternalBrokerBundleV1> {
  const config = parseAzureExternalBrokerConfig(input);
  const transport =
    dependencies.transport ??
    await loadAzureSecretTransport(
      config,
      dependencies.loadOptionalPeer ?? loadDynamicAzurePeer,
    );
  const now = dependencies.now ?? (() => new Date());
  const acquire = createAzureAcquirePort(config, transport, now);
  const consent = consentPort(config);
  const bundle =
    consent === undefined
      ? Object.freeze({
          protocolVersion: 1,
          acquire,
        })
      : Object.freeze({
          protocolVersion: 1,
          acquire,
          consent,
        });
  return registerExternalBrokerBundle(
    bundle,
    metadata(config, consent !== undefined),
  );
}
