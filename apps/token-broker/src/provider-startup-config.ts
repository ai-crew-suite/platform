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
  ProviderInstanceRegistry,
  type ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuth2ClientSecretRequest,
  OAuth2ClientSecretResolver,
} from '@ai-crew-suite/token-broker-providers';

/** Broker-local frozen provider declarations and exact secret resolver. */
export interface TokenBrokerProviderStartupConfig {
  readonly providerInstances: readonly ProviderInstanceConfig[];
  readonly clientSecretResolver: OAuth2ClientSecretResolver;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function providerInput(value: unknown): value is ProviderInstanceConfig {
  return isRecord(value) &&
    (
      value['configKind'] === 'broker-oauth2' ||
      value['configKind'] === 'broker-custom'
    );
}

function parseJson(raw: string | undefined, name: string): unknown {
  if (raw === undefined || raw.trim().length === 0) {
    throw new TypeError(`TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:${name}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new TypeError(`TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:${name}`);
  }
}

function parseSecretMap(
  value: unknown,
): Readonly<Record<string, string>> {
  if (!isRecord(value)) {
    throw new TypeError(
      'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:CLIENT_SECRETS',
    );
  }
  const entries: [string, string][] = [];
  for (const [reference, secret] of Object.entries(value)) {
    if (
      reference.trim().length === 0 ||
      typeof secret !== 'string' ||
      secret.trim().length === 0
    ) {
      throw new TypeError(
        'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:CLIENT_SECRETS',
      );
    }
    entries.push([reference, secret]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

/** Validates broker-local provider declarations and secret references at boot. */
export function parseTokenBrokerProviderStartupConfig(
  environment: Readonly<Record<string, string | undefined>>,
): TokenBrokerProviderStartupConfig {
  const raw = parseJson(
    environment['TOKEN_BROKER_PROVIDER_INSTANCES_JSON'],
    'PROVIDER_INSTANCES',
  );
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(providerInput)) {
    throw new TypeError(
      'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:PROVIDER_INSTANCES',
    );
  }
  const providerInstances: readonly ProviderInstanceConfig[] = Object.freeze(
    [...raw],
  );
  const validated = new ProviderInstanceRegistry(providerInstances);
  const secretMap = parseSecretMap(parseJson(
    environment['TOKEN_BROKER_OAUTH2_CLIENT_SECRETS_JSON'],
    'CLIENT_SECRETS',
  ));
  const bindings = new Map<string, {
    readonly clientSecretRef: string;
    readonly secret: string;
  }>();
  const requiredRefs = new Set<string>();
  for (const instance of validated.oauth2Instances()) {
    const secret = secretMap[instance.clientSecretRef];
    if (secret === undefined) {
      throw new TypeError(
        'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:SECRET_REFERENCE',
      );
    }
    requiredRefs.add(instance.clientSecretRef);
    bindings.set(instance.providerInstanceId, {
      clientSecretRef: instance.clientSecretRef,
      secret,
    });
  }
  if (Object.keys(secretMap).some(reference => !requiredRefs.has(reference))) {
    throw new TypeError(
      'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:UNUSED_SECRET_REFERENCE',
    );
  }
  const clientSecretResolver: OAuth2ClientSecretResolver = Object.freeze({
    resolve: async (
      input: OAuth2ClientSecretRequest,
      signal: AbortSignal,
    ) => {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const binding = bindings.get(input.providerInstanceId);
      if (
        binding === undefined ||
        binding.clientSecretRef !== input.clientSecretRef
      ) {
        throw new TypeError(
          'TOKEN_BROKER_STARTUP_PROVIDER_CONFIG_INVALID:SECRET_REFERENCE',
        );
      }
      return binding.secret;
    },
  });
  return Object.freeze({
    providerInstances,
    clientSecretResolver,
  });
}
