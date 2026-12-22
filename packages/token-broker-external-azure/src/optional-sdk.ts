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
  isRecord,
  type AzureOptionalPeerLoader,
  type AzureSecretTransport,
  type ParsedAzureExternalBrokerConfig,
} from './config.js';

const KEY_VAULT_PEER = '@azure/keyvault-secrets';
const IDENTITY_PEER = '@azure/identity';

interface AzureCredential {
  getToken(...args: readonly unknown[]): Promise<unknown>;
}

interface AzureSecretClient {
  getSecret(
    secretName: string,
    options: {
      readonly version: string;
      readonly abortSignal: AbortSignal;
      readonly requestOptions: {
        readonly timeout: number;
      };
    },
  ): Promise<unknown>;
}

interface AzureCredentialConstructor {
  new(options: {
    readonly tenantId: string;
    readonly additionallyAllowedTenants: readonly string[];
  }): AzureCredential;
}

interface AzureSecretClientConstructor {
  new(
    vaultUrl: string,
    credential: AzureCredential,
    options: {
      readonly retryOptions: {
        readonly maxRetries: 0;
      };
      readonly redirectOptions: {
        readonly handleRedirects: false;
      };
    },
  ): AzureSecretClient;
}

/** Classified startup failure for one absent Azure optional peer. */
export class AzureOptionalPeerMissingError extends Error {
  public readonly missingPeerPackage: string;
  public readonly installGuidance: string;
  public readonly code = 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING';

  public constructor(packageName: string) {
    const installGuidance =
      `yarn workspace @ai-crew-suite/token-broker-external-azure ` +
      `add ${packageName}`;
    super(`${'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING'}:${packageName}`);
    this.name = 'AzureOptionalPeerMissingError';
    this.missingPeerPackage = packageName;
    this.installGuidance = installGuidance;
  }
}

function isModuleMissing(error: unknown, packageName: string): boolean {
  if (!isRecord(error)) return false;
  const code = error['code'];
  const message = error['message'];
  return (
    (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') &&
    (typeof message !== 'string' || message.includes(packageName))
  );
}

function moduleError(packageName: string): TypeError {
  return new TypeError(
    `EXTERNAL_ADAPTER_OPTIONAL_PEER_INVALID:${packageName}`,
  );
}

function isCredential(value: unknown): value is AzureCredential {
  return isRecord(value) && typeof value['getToken'] === 'function';
}

function isSecretClient(value: unknown): value is AzureSecretClient {
  return isRecord(value) && typeof value['getSecret'] === 'function';
}

function isCredentialConstructor(
  value: unknown,
): value is AzureCredentialConstructor {
  return typeof value === 'function';
}

function isSecretClientConstructor(
  value: unknown,
): value is AzureSecretClientConstructor {
  return typeof value === 'function';
}

async function loadPeer(
  loader: AzureOptionalPeerLoader,
  packageName: string,
): Promise<Readonly<Record<string, unknown>>> {
  let loaded: unknown;
  try {
    loaded = await loader(packageName);
  } catch (error) {
    if (isModuleMissing(error, packageName)) {
      throw new AzureOptionalPeerMissingError(packageName);
    }
    throw error;
  }
  if (!isRecord(loaded)) throw moduleError(packageName);
  return loaded;
}

/** Loads the matching optional Azure peers and exposes only one SDK operation. */
export async function loadAzureSecretTransport(
  config: ParsedAzureExternalBrokerConfig,
  loader: AzureOptionalPeerLoader,
): Promise<AzureSecretTransport> {
  const secretModule = await loadPeer(loader, KEY_VAULT_PEER);
  const identityModule = await loadPeer(loader, IDENTITY_PEER);
  const SecretClient = Reflect.get(secretModule, 'SecretClient');
  const DefaultAzureCredential = Reflect.get(
    identityModule,
    'DefaultAzureCredential',
  );
  if (
    !isSecretClientConstructor(SecretClient) ||
    !isCredentialConstructor(DefaultAzureCredential)
  ) {
    throw moduleError(
      !isSecretClientConstructor(SecretClient)
        ? KEY_VAULT_PEER
        : IDENTITY_PEER,
    );
  }
  const credential = new DefaultAzureCredential({
    tenantId: config.tenantId,
    additionallyAllowedTenants: Object.freeze([]),
  });
  if (!isCredential(credential)) throw moduleError(IDENTITY_PEER);
  const client = new SecretClient(config.pinnedVaultOrigin, credential, {
    retryOptions: Object.freeze({ maxRetries: 0 }),
    redirectOptions: Object.freeze({ handleRedirects: false }),
  });
  if (!isSecretClient(client)) throw moduleError(KEY_VAULT_PEER);
  const transport: AzureSecretTransport = {
    async getSecret(
      secretName: string,
      secretVersion: string,
      options: {
        readonly abortSignal: AbortSignal;
        readonly timeoutMs: number;
      },
    ) {
      return client.getSecret(secretName, {
        version: secretVersion,
        abortSignal: options.abortSignal,
        requestOptions: Object.freeze({ timeout: options.timeoutMs }),
      });
    },
  };
  return Object.freeze(transport);
}

/** Runtime loader used only after startup validation. */
export async function loadDynamicAzurePeer(
  packageName: string,
): Promise<unknown> {
  return import(packageName);
}

/** Exact optional peer names used by the dynamic startup loader. */
export const azureOptionalPeerPackages = Object.freeze({
  keyVaultSecrets: KEY_VAULT_PEER,
  identity: IDENTITY_PEER,
});
