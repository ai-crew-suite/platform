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
  AwsKmsKeyProtectionProvider,
  type AwsKmsKeyVersion,
} from '@ai-crew-suite/token-broker-kms-aws';
import {
  GcpKmsKeyProtectionProvider,
} from '@ai-crew-suite/token-broker-kms-gcp';
import {
  AzureKeyVaultKeyProtectionProvider,
} from '@ai-crew-suite/token-broker-kms-azure';
import {
  LocalNodeCryptoKeyProvider,
  registerKeyProtectionPolicy,
  VaultTransitKeyProtectionProvider,
  type AuditLogSink,
  type BrokerClock,
  type KeyHealth,
  type KeyHealthRequest,
  type KeyProtectionProvider,
  type KeyReference,
  type RewrapKeyInput,
  type UnwrapKeyInput,
  type WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';
import type { TokenBrokerKmsStartupConfig } from './kms-startup-config.js';

/** Frozen dependencies used by the broker-only vendor provider selector. */
export interface TokenBrokerKmsProviderSelectionOptions {
  readonly config: TokenBrokerKmsStartupConfig;
  readonly environment: NodeJS.ProcessEnv;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
}

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new TypeError(`${name} is required`);
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function loopbackAllowed(environment: NodeJS.ProcessEnv): boolean {
  return environment['NODE_ENV'] === 'development' ||
    environment['NODE_ENV'] === 'test';
}

function parseAwsKeyVersions(raw: string): readonly AwsKmsKeyVersion[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new TypeError('TOKEN_BROKER_AWS_KMS_KEY_VERSIONS is invalid');
  }
  return parsed.map(value => {
    if (
      !isRecord(value) ||
      typeof value['kekVersion'] !== 'string' ||
      typeof value['keyArn'] !== 'string' ||
      (value['kekId'] !== undefined &&
        typeof value['kekId'] !== 'string')
    ) {
      throw new TypeError(
        'TOKEN_BROKER_AWS_KMS_KEY_VERSIONS is invalid',
      );
    }
    return Object.freeze({
      ...(typeof value['kekId'] === 'string'
        ? { kekId: value['kekId'] }
        : {}),
      kekVersion: value['kekVersion'],
      keyArn: value['keyArn'],
    });
  });
}

function localMasterKey(raw: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(raw)) {
    throw new TypeError(
      'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64 is not canonical base64',
    );
  }
  const decoded = new Uint8Array(Buffer.from(raw, 'base64'));
  if (Buffer.from(decoded).toString('base64') !== raw) {
    throw new TypeError(
      'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64 is not canonical base64',
    );
  }
  if (decoded.byteLength !== 32) {
    decoded.fill(0);
    throw new TypeError(
      'TOKEN_BROKER_LOCAL_MASTER_KEY must decode to 32 bytes',
    );
  }
  return decoded;
}

function versionsFor(
  config: TokenBrokerKmsStartupConfig,
  kekId = config.activeKekId,
): readonly string[] {
  const versions = config.knownKekVersions.get(kekId);
  if (versions === undefined || versions.size === 0) {
    throw new TypeError('TOKEN_BROKER_KNOWN_KEK_VERSIONS is invalid');
  }
  return [...versions];
}

function activeVersionFor(
  config: TokenBrokerKmsStartupConfig,
  kekId: string,
): string {
  if (kekId === config.activeKekId) return config.activeKekVersion;
  const version = versionsFor(config, kekId)[0];
  if (version === undefined) {
    throw new TypeError('TOKEN_BROKER_KEK_VERSION_MISSING');
  }
  return version;
}

class RoutedKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId: string;

  public constructor(
    private readonly config: TokenBrokerKmsStartupConfig,
    private readonly providers: ReadonlyMap<
      string,
      KeyProtectionProvider
    >,
  ) {
    const active = providers.get(config.activeKekId);
    if (active === undefined) {
      throw new TypeError('TOKEN_BROKER_ACTIVE_KEK_PROVIDER_MISSING');
    }
    this.providerId = active.providerId;
    if ([...providers.values()].some(
      provider => provider.providerId !== this.providerId,
    )) {
      throw new TypeError('TOKEN_BROKER_KEK_PROVIDER_MISMATCH');
    }
    registerKeyProtectionPolicy(this, {
      activeProviderId: this.providerId,
      allowedKekIds: config.allowedKekIds,
      knownKekVersions: config.knownKekVersions,
      approvedKekWrapAlgorithms: config.approvedKekWrapAlgorithms,
    });
  }

  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    return this.requiredProvider(this.config.activeKekId).wrapKey(input);
  }

  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    return this.requiredProvider(input.wrappedKey.kekId).unwrapKey(input);
  }

  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    if (
      input.targetKekVersion !== undefined &&
      input.targetKekVersion !== this.config.activeKekVersion
    ) {
      throw new TypeError('TOKEN_BROKER_TARGET_KEK_VERSION_INVALID');
    }
    const plaintext = await this.unwrapKey({
      wrappedKey: input.wrappedKey,
      context: input.context,
      canonicalAad: input.canonicalAad,
      signal: input.signal,
    });
    try {
      return await this.wrapKey({
        plaintextDek: plaintext,
        context: input.context,
        canonicalAad: input.canonicalAad,
        signal: input.signal,
      });
    } finally {
      plaintext.fill(0);
    }
  }

  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    return this.requiredProvider(input.kekId).getKeyHealth(input);
  }

  private requiredProvider(kekId: string): KeyProtectionProvider {
    const provider = this.providers.get(kekId);
    if (provider === undefined) {
      throw new TypeError('TOKEN_BROKER_KEK_PROVIDER_UNAVAILABLE');
    }
    return provider;
  }
}

function routedProvider(
  config: TokenBrokerKmsStartupConfig,
  createProvider: (kekId: string) => KeyProtectionProvider,
): KeyProtectionProvider {
  const providers = new Map<string, KeyProtectionProvider>();
  for (const kekId of config.allowedKekIds) {
    providers.set(kekId, createProvider(kekId));
  }
  if (providers.size === 1) {
    return providers.get(config.activeKekId) ??
      (() => {
        throw new TypeError('TOKEN_BROKER_ACTIVE_KEK_PROVIDER_MISSING');
      })();
  }
  return new RoutedKeyProtectionProvider(config, providers);
}

/** Selects one raw KMS provider only at the token-broker composition root. */
export function selectTokenBrokerKmsProvider(
  options: TokenBrokerKmsProviderSelectionOptions,
): KeyProtectionProvider {
  const { config, environment, auditLogSink, clock } = options;
  const endpoint = () => required(
    environment,
    'TOKEN_BROKER_KMS_ENDPOINT',
  );
  switch (config.providerKind) {
    case 'local-node':
      if (config.allowedKekIds.size !== 1) {
        throw new TypeError(
          'LocalNodeCryptoKeyProvider cannot route multiple KEK IDs',
        );
      }
      return new LocalNodeCryptoKeyProvider({
        environment: environment['NODE_ENV'] === 'test'
          ? 'test'
          : 'development',
        masterKey: localMasterKey(required(
          environment,
          'TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64',
        )),
        kekId: config.activeKekId,
        keyVersion: config.activeKekVersion,
        auditLogSink,
        clock,
      });
    case 'vault-transit': {
      const token = required(environment, 'TOKEN_BROKER_VAULT_TOKEN');
      const mount = required(environment, 'TOKEN_BROKER_VAULT_MOUNT');
      return routedProvider(config, kekId =>
        new VaultTransitKeyProtectionProvider({
          pinnedKmsEndpoint: endpoint(),
          mount,
          kekId,
          activeKekVersion: activeVersionFor(config, kekId),
          knownKekVersions: versionsFor(config, kekId),
          tokenProvider: async () => token,
          auditLogSink,
          clock,
          allowLoopbackDevelopment: loopbackAllowed(environment),
        }));
    }
    case 'aws-kms': {
      const allVersions = parseAwsKeyVersions(required(
        environment,
        'TOKEN_BROKER_AWS_KMS_KEY_VERSIONS',
      ));
      return routedProvider(config, kekId => {
        const keyVersions = allVersions.filter(version =>
          (version.kekId ?? config.activeKekId) === kekId);
        if (keyVersions.length === 0) {
          throw new TypeError(
            'TOKEN_BROKER_AWS_KMS_KEY_LOCATOR_MISSING',
          );
        }
        return new AwsKmsKeyProtectionProvider({
          pinnedKmsEndpoint: endpoint(),
          region: required(environment, 'TOKEN_BROKER_KMS_REGION'),
          accountId: required(
            environment,
            'TOKEN_BROKER_KMS_CLOUD_ACCOUNT_SCOPE',
          ),
          kekId,
          activeKekVersion: activeVersionFor(config, kekId),
          keyVersions,
          allowLoopbackDevelopment: loopbackAllowed(environment),
          auditLogSink,
          clock,
        });
      });
    }
    case 'gcp-kms': {
      const common = {
        pinnedKmsEndpoint: endpoint(),
        projectId: required(
          environment,
          'TOKEN_BROKER_KMS_CLOUD_ACCOUNT_SCOPE',
        ),
        location: required(environment, 'TOKEN_BROKER_KMS_REGION'),
        region: required(environment, 'TOKEN_BROKER_KMS_REGION'),
        keyRingId: required(
          environment,
          'TOKEN_BROKER_GCP_KMS_KEY_RING',
        ),
        serviceIdentity: required(
          environment,
          'TOKEN_BROKER_KMS_SERVICE_IDENTITY',
        ),
        allowLoopbackDevelopment: loopbackAllowed(environment),
        auditLogSink,
        clock,
      };
      return routedProvider(config, kekId =>
        new GcpKmsKeyProtectionProvider({
          ...common,
          keyId: kekId,
          activeKekVersion: activeVersionFor(config, kekId),
          knownKekVersions: versionsFor(config, kekId),
        }));
    }
    case 'azure-keyvault': {
      const common = {
        pinnedKmsEndpoint: endpoint(),
        tenantId: required(
          environment,
          'TOKEN_BROKER_AZURE_TENANT_ID',
        ),
        subscriptionId: required(
          environment,
          'TOKEN_BROKER_AZURE_SUBSCRIPTION_ID',
        ),
        accountId: required(
          environment,
          'TOKEN_BROKER_KMS_CLOUD_ACCOUNT_SCOPE',
        ),
        region: required(environment, 'TOKEN_BROKER_KMS_REGION'),
        allowLoopbackDevelopment: loopbackAllowed(environment),
        auditLogSink,
        clock,
      };
      return routedProvider(config, kekId =>
        new AzureKeyVaultKeyProtectionProvider({
          ...common,
          kekId,
          activeKekVersion: activeVersionFor(config, kekId),
          knownKekVersions: versionsFor(config, kekId),
        }));
    }
  }
}
