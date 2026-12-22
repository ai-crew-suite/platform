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
  type ExternalConsentPort,
} from '@ai-crew-suite/token-broker-client';
import {
  parseOidcExternalBrokerConfig,
  type OidcExternalBrokerConfig,
  type ParsedOidcExternalBrokerConfig,
} from './config.js';
import { Rfc8693TokenExchangeClient } from './rfc8693-client.js';

const IMPLEMENTATION_PACKAGE =
  '@ai-crew-suite/token-broker-external-oidc';
const IMPLEMENTATION_VERSION = '0.0.1';

function consentPort(
  config: ParsedOidcExternalBrokerConfig,
): ExternalConsentPort | undefined {
  const authorizationUrl = config.externalConsentUrl;
  if (authorizationUrl === undefined) return undefined;
  const port: ExternalConsentPort = {
    async createAuthorizationUrl(input, signal) {
      if (signal.aborted) {
        throw new DOMException(
          'External consent operation aborted',
          'AbortError',
        );
      }
      if (
        input.providerInstanceId !== config.providerInstanceId
      ) {
        throw new TypeError('Invalid external consent provider');
      }
      return Object.freeze({
        status: 'external_consent',
        authorizationUrl,
      });
    },
  };
  return Object.freeze(port);
}

/**
 * Creates a frozen, WeakMap-registered OIDC/RFC 8693 broker bundle.
 *
 * Invalid configuration fails before workload-token loading or upstream
 * dispatch. The bundle exposes no binding or management port.
 */
export function createOidcExternalBrokerBundle(
  config: OidcExternalBrokerConfig,
): ExternalBrokerBundleV1 {
  const parsed = parseOidcExternalBrokerConfig(config);
  const acquire = Object.freeze(
    new Rfc8693TokenExchangeClient(parsed),
  );
  const consent = consentPort(parsed);
  const bundle = Object.freeze({
    protocolVersion: 1,
    acquire,
    ...(consent === undefined ? {} : { consent }),
  });
  return registerExternalBrokerBundle(bundle, Object.freeze({
    externalProvider: parsed.externalProvider,
    implementationPackage: IMPLEMENTATION_PACKAGE,
    implementationVersion: IMPLEMENTATION_VERSION,
    protocolVersion: 1,
    workloadIdentity: parsed.workloadIdentity,
    consent: consent === undefined ? 'unsupported' : 'configured',
    optionalCapabilities: Object.freeze({
      binding: false,
      management: false,
      consent: consent !== undefined,
    }),
  }));
}
