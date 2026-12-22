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
  type ExternalConsentPort,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import {
  parseGcpExternalBrokerConfig,
  type GcpExternalBrokerConfig,
  type ParsedGcpExternalBrokerConfig,
} from './config.js';
import {
  loadGcpSecretManagerTransport,
  type GcpSecretManagerSdkLoader,
} from './optional-sdk.js';
import {
  createGcpSecretManagerClient,
  type GcpSecretManagerTransport,
} from './secrets-manager-client.js';

const IMPLEMENTATION_PACKAGE = '@ai-crew-suite/token-broker-external-gcp';
const IMPLEMENTATION_VERSION = '0.0.1';

/** Factory inputs, including hermetic transport and peer-loader injection. */
export interface GcpExternalBrokerOptions extends GcpExternalBrokerConfig {
  readonly transport?: GcpSecretManagerTransport;
  readonly sdkLoader?: GcpSecretManagerSdkLoader;
}

/** Backwards-compatible descriptive alias used by P10 cloud adapters. */
export type GcpExternalBrokerBundleOptions = GcpExternalBrokerOptions;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function transportFromOptions(
  options: unknown,
): GcpSecretManagerTransport | undefined {
  if (!isRecord(options)) return undefined;
  const candidate = options['transport'];
  if (candidate === undefined) return undefined;
  if (
    !isRecord(candidate) ||
    typeof candidate['endpointOrigin'] !== 'string' ||
    typeof candidate['projectId'] !== 'string' ||
    typeof candidate['accessSecretVersion'] !== 'function'
  ) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:transport');
  }
  return {
    endpointOrigin: candidate['endpointOrigin'],
    projectId: candidate['projectId'],
    async accessSecretVersion(request, callOptions) {
      const operation = candidate['accessSecretVersion'];
      if (typeof operation !== 'function') {
        throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:transport');
      }
      const result = await Reflect.apply(operation, candidate, [
        request,
        callOptions,
      ]);
      if (
        !isRecord(result) ||
        typeof result['name'] !== 'string' ||
        !isRecord(result['payload']) ||
        !(
          typeof result['payload']['data'] === 'string' ||
          result['payload']['data'] instanceof Uint8Array
        )
      ) {
        throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:response');
      }
      const state = result['state'];
      const expireTime = result['expireTime'];
      if (
        (state !== undefined && typeof state !== 'string') ||
        (expireTime !== undefined && typeof expireTime !== 'string')
      ) {
        throw new TypeError('TOKEN_BROKER_GCP_RESPONSE_INVALID:response');
      }
      return Object.freeze({
        name: result['name'],
        payload: Object.freeze({
          data:
            result['payload']['data'] instanceof Uint8Array
              ? new Uint8Array(result['payload']['data'])
              : result['payload']['data'],
        }),
        ...(typeof state === 'string' ? { state } : {}),
        ...(typeof expireTime === 'string' ? { expireTime } : {}),
      });
    },
  };
}

function sdkLoaderFromOptions(
  options: unknown,
): GcpSecretManagerSdkLoader | undefined {
  if (!isRecord(options)) return undefined;
  const sdkLoader = options['sdkLoader'];
  const loadSdk = options['loadSdk'];
  if (sdkLoader !== undefined && loadSdk !== undefined) {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:sdkLoader');
  }
  const loader = sdkLoader ?? loadSdk;
  if (loader === undefined) return undefined;
  if (typeof loader !== 'function') {
    throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:sdkLoader');
  }
  return () => Promise.resolve(Reflect.apply(loader, undefined, []));
}

function consentPort(
  config: ParsedGcpExternalBrokerConfig,
  options: unknown,
): ExternalConsentPort | undefined {
  if (isRecord(options) && options['consent'] !== undefined) {
    const injected = options['consent'];
    if (
      !isRecord(injected) ||
      typeof injected['createAuthorizationUrl'] !== 'function'
    ) {
      throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:consent');
    }
    return {
      async createAuthorizationUrl(input, signal) {
        const operation = injected['createAuthorizationUrl'];
        if (typeof operation !== 'function') {
          throw new TypeError('EXTERNAL_ADAPTER_CONFIG_INVALID:consent');
        }
        return Reflect.apply(operation, injected, [input, signal]);
      },
    };
  }
  const authorizationUrl = config.externalConsentUrl;
  if (authorizationUrl === undefined) return undefined;
  return Object.freeze({
    async createAuthorizationUrl(
      input: Parameters<ExternalConsentPort['createAuthorizationUrl']>[0],
      signal: AbortSignal,
    ) {
      if (signal.aborted) {
        throw new DOMException('External consent operation aborted', 'AbortError');
      }
      if (
        !config.mappings.some(
          mapping =>
            mapping.providerInstanceId === input.providerInstanceId,
        )
      ) {
        throw new TypeError('Invalid external consent provider');
      }
      return Object.freeze({
        status: 'external_consent',
        authorizationUrl,
      });
    },
  });
}

/**
 * Creates and registers a frozen GCP Secret Manager external broker bundle.
 *
 * An injected transport avoids peer loading. Otherwise the factory dynamically
 * loads the optional Google Cloud SDK and classifies a missing peer precisely.
 */
export async function createGcpExternalBrokerBundle(
  options: GcpExternalBrokerOptions,
): Promise<ExternalBrokerBundleV1> {
  const config = parseGcpExternalBrokerConfig(options);
  const injectedTransport = transportFromOptions(options);
  const transport =
    injectedTransport ??
    await loadGcpSecretManagerTransport(
      config,
      sdkLoaderFromOptions(options),
    );
  const acquire = createGcpSecretManagerClient(config, transport);
  const consent = consentPort(config, options);
  const bundle = Object.freeze({
    protocolVersion: 1,
    acquire,
    ...(consent === undefined ? {} : { consent }),
  });
  return registerExternalBrokerBundle(bundle, Object.freeze({
    externalProvider: config.externalProvider,
    implementationPackage: IMPLEMENTATION_PACKAGE,
    implementationVersion: IMPLEMENTATION_VERSION,
    protocolVersion: 1,
    workloadIdentity: config.workloadIdentity,
    consent: consent === undefined ? 'unsupported' : 'configured',
    optionalCapabilities: Object.freeze({
      binding: false,
      management: false,
      consent: consent !== undefined,
    }),
  }));
}
