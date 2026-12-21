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
  BrokerOAuth2ProviderInstanceConfig,
  ProviderInstanceConfig,
  PublicOAuth2ProviderInstanceProjection,
  ResolvedProviderInstanceConfig,
} from './config.js';
import type { BrokerCredentialProviderRegistry } from '../contracts/provider.js';
import { validateProviderInstanceConfig } from './validation.js';

function publicProjection(
  config: BrokerOAuth2ProviderInstanceConfig,
): PublicOAuth2ProviderInstanceProjection {
  return Object.freeze({
    providerInstanceId: config.providerInstanceId,
    displayName: config.displayName,
    dialectId: config.dialectId,
    clientId: config.clientId,
    authorizationUrl: config.authorizationUrl,
    issuer: config.issuer,
    redirectUri: config.redirectUri,
    defaultScopes: Object.freeze([...config.defaultScopes]),
    allowedScopes: Object.freeze([...config.allowedScopes]),
    pkceMethod: config.pkceMethod,
  });
}

/** Startup-frozen, exact provider-instance lookup and public catalog. */
export class ProviderInstanceRegistry {
  private readonly instances: readonly ResolvedProviderInstanceConfig[];
  private readonly catalog: readonly PublicOAuth2ProviderInstanceProjection[];

  public constructor(configs: readonly ProviderInstanceConfig[]) {
    const seen = new Set<string>();
    const validated = configs.map(config => {
      const frozen = validateProviderInstanceConfig(config);
      if (seen.has(frozen.providerInstanceId)) {
        throw new TypeError(
          `TOKEN_BROKER_PROVIDER_INSTANCE_DUPLICATE:${frozen.providerInstanceId}`,
        );
      }
      seen.add(frozen.providerInstanceId);
      return frozen;
    });
    this.instances = Object.freeze(validated);
    this.catalog = Object.freeze(validated.flatMap(config =>
      config.configKind === 'broker-oauth2'
        ? [publicProjection(config)]
        : [],
    ));
  }

  /** Resolves only the exact configured provider instance identifier. */
  public resolve(providerInstanceId: string):
  ResolvedProviderInstanceConfig | undefined {
    return this.instances.find(
      candidate => candidate.providerInstanceId === providerInstanceId,
    );
  }

  /** Resolves one exact provider instance or fails startup/dispatch closed. */
  public resolveRequired(providerInstanceId: string): ResolvedProviderInstanceConfig {
    const config = this.resolve(providerInstanceId);
    if (!config) {
      throw new TypeError('TOKEN_BROKER_PROVIDER_INSTANCE_UNAVAILABLE');
    }
    return config;
  }

  /** Returns only the independently frozen ten-field P1 public projection. */
  public publicCatalog(): readonly PublicOAuth2ProviderInstanceProjection[] {
    return this.catalog;
  }

  /** Fails startup when a frozen instance has no exact provider implementation. */
  public validateProviderTypes(
    providers: BrokerCredentialProviderRegistry,
  ): void {
    for (const instance of this.instances) {
      if (!providers.resolve(instance.providerType)) {
        throw new TypeError('TOKEN_BROKER_PROVIDER_TYPE_UNAVAILABLE');
      }
    }
  }
}
