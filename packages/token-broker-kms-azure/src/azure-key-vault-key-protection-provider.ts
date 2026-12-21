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
import { DefaultAzureCredential } from '@azure/identity';
import {
  CryptographyClient,
  KeyClient,
} from '@azure/keyvault-keys';
import {
  appendKeyProtectionDiagnostic,
  encodeCanonicalEnvelopeAad,
  registerKeyProtectionPolicy,
  type AuditLogSink,
  type BrokerClock,
  type CredentialEnvelopeValidationPolicy,
  type KekWrapAlgorithm,
  type KeyHealth,
  type KeyHealthRequest,
  type KeyProtectionProvider,
  type KeyReference,
  type RewrapKeyInput,
  type UnwrapKeyInput,
  type WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';

const tenantTag = 'ai-crew-suite-token-broker-tenant-id';
const subscriptionTag = 'ai-crew-suite-token-broker-subscription-id';
const accountTag = 'ai-crew-suite-token-broker-account-id';
const regionTag = 'ai-crew-suite-token-broker-region';
const maximumWrappedDekBytes = 4_096;

/** Abort and deadline controls supplied to one injected Azure SDK operation. */
export interface AzureKeyVaultOperationOptions {
  readonly abortSignal: AbortSignal;
  readonly timeoutMs: number;
}

/** Secret-free key metadata used to enforce the Azure residency pins. */
export interface AzureKeyMetadata {
  readonly keyId: string;
  readonly version: string | undefined;
  readonly enabled: boolean | undefined;
  readonly tenantId: string | undefined;
  readonly subscriptionId: string | undefined;
  readonly accountId: string | undefined;
  readonly region: string | undefined;
}

/** Secret-free deletion state for an exact Azure Key Vault key. */
export interface AzureDeletedKeyMetadata extends AzureKeyMetadata {
  readonly deletedAtUtc: string | undefined;
  readonly purgeAtUtc: string | undefined;
}

/** Result returned by one Azure wrap or unwrap operation. */
export interface AzureCryptographyResult {
  readonly keyId: string | undefined;
  readonly result: Uint8Array;
}

/** Narrow Key Vault data-plane operations used by the provider. */
export interface AzureKeyVaultKeyClient {
  getKeyVersion(
    keyName: string,
    keyVersion: string,
    options: AzureKeyVaultOperationOptions,
  ): Promise<AzureKeyMetadata>;
  getDeletedKey(
    keyName: string,
    options: AzureKeyVaultOperationOptions,
  ): Promise<AzureDeletedKeyMetadata>;
}

/** Narrow Key Vault cryptography operations used by the provider. */
export interface AzureCryptographyClient {
  wrapKey(
    key: Uint8Array,
    options: AzureKeyVaultOperationOptions,
  ): Promise<AzureCryptographyResult>;
  unwrapKey(
    wrappedKey: Uint8Array,
    options: AzureKeyVaultOperationOptions,
  ): Promise<AzureCryptographyResult>;
}

/**
 * Typed Azure SDK seam. Production uses Key Vault and identity; tests can
 * provide deterministic clients without loading live credentials.
 */
export interface AzureKeyVaultSdk {
  createKeyClient(
    endpoint: string,
    tenantId: string,
  ): AzureKeyVaultKeyClient;
  createCryptographyClient(
    exactKeyId: string,
    tenantId: string,
  ): AzureCryptographyClient;
}

/**
 * Immutable composition options for one pinned Azure Key Vault KEK.
 *
 * The Azure key must carry exact `ai-crew-suite-token-broker-*` tags for the
 * configured tenant, subscription, account, and region sovereignty pins.
 */
export interface AzureKeyVaultKeyProtectionProviderOptions {
  readonly pinnedKmsEndpoint: string;
  readonly tenantId: string;
  readonly subscriptionId: string;
  readonly accountId: string;
  readonly region: string;
  readonly kekId: string;
  readonly activeKekVersion: string;
  readonly knownKekVersions: readonly string[];
  readonly timeoutMs?: number;
  readonly allowLoopbackDevelopment?: boolean;
  readonly sdk?: AzureKeyVaultSdk;
  readonly auditLogSink?: AuditLogSink;
  readonly clock?: BrokerClock;
}

interface OperationDeadline {
  readonly callerSignal: AbortSignal | undefined;
  readonly timeoutSignal: AbortSignal;
  readonly signal: AbortSignal;
}

function invalid(detail: string): never {
  throw new TypeError(`TOKEN_BROKER_AZURE_KMS_INVALID:${detail}`);
}

function canonicalPin(value: string, detail: string): string {
  if (
    value.length === 0 ||
    value !== value.trim() ||
    value.length > 256 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalid(detail);
  }
  return value;
}

function keySegment(value: string, detail: string): string {
  if (!/^[A-Za-z0-9-]+$/u.test(value)) invalid(detail);
  return value;
}

function endpointOrigin(
  value: string,
  accountId: string,
  allowLoopbackDevelopment: boolean,
): string {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    invalid('endpoint');
  }
  const hostname = endpoint.hostname.toLowerCase();
  const isLoopback =
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname.startsWith('127.');
  if (
    (endpoint.protocol !== 'https:' &&
      !(allowLoopbackDevelopment &&
        endpoint.protocol === 'http:' &&
        isLoopback)) ||
    endpoint.username !== '' ||
    endpoint.password !== '' ||
    endpoint.pathname !== '/' ||
    endpoint.search !== '' ||
    endpoint.hash !== '' ||
    (endpoint.port !== '' &&
      !(allowLoopbackDevelopment && isLoopback))
  ) {
    invalid('endpoint');
  }
  if (isLoopback) {
    if (!allowLoopbackDevelopment || accountId !== 'localhost') {
      invalid('endpoint');
    }
  } else if (
    hostname.startsWith('[') ||
    /^\d+\.\d+\.\d+\.\d+$/u.test(hostname) ||
    hostname === accountId ||
    !hostname.startsWith(`${accountId}.`) ||
    hostname.includes('.local') ||
    !(
      hostname.endsWith('.vault.azure.net') ||
      hostname.endsWith('.vault.azure.cn') ||
      hostname.endsWith('.vault.usgovcloudapi.net') ||
      hostname.endsWith('.vault.microsoftazure.de')
    )
  ) {
    invalid('endpoint');
  }
  if (endpoint.origin !== endpoint.href.slice(0, -1)) invalid('endpoint');
  return endpoint.origin;
}

function canonicalBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function decodeBase64Url(value: string): Uint8Array {
  if (
    value.length === 0 ||
    value.length > 5_500 ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  ) {
    invalid('wrapped key');
  }
  const padded = value
    .replaceAll('-', '+')
    .replaceAll('_', '/') +
    '='.repeat((4 - value.length % 4) % 4);
  const decoded = new Uint8Array(Buffer.from(padded, 'base64'));
  if (
    decoded.byteLength > maximumWrappedDekBytes ||
    canonicalBase64Url(decoded) !== value
  ) {
    decoded.fill(0);
    invalid('wrapped key');
  }
  return decoded;
}

function canonicalUtc(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const parsed = new Date(value);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString() !== value
  ) {
    invalid('health date');
  }
  return value;
}

function keyMetadata(
  key: {
    readonly id?: string;
    readonly properties: {
      readonly version?: string;
      readonly enabled?: boolean;
      readonly tags?: Readonly<Record<string, string>>;
    };
  },
): AzureKeyMetadata {
  return {
    keyId: key.id ?? '',
    version: key.properties.version,
    enabled: key.properties.enabled,
    tenantId: key.properties.tags?.[tenantTag],
    subscriptionId: key.properties.tags?.[subscriptionTag],
    accountId: key.properties.tags?.[accountTag],
    region: key.properties.tags?.[regionTag],
  };
}

function deletedKeyMetadata(
  key: {
    readonly id?: string;
    readonly properties: {
      readonly version?: string;
      readonly enabled?: boolean;
      readonly tags?: Readonly<Record<string, string>>;
      readonly deletedOn?: Date;
      readonly scheduledPurgeDate?: Date;
    };
  },
): AzureDeletedKeyMetadata {
  return {
    keyId: key.id ?? '',
    version: key.properties.version,
    enabled: key.properties.enabled,
    tenantId: key.properties.tags?.[tenantTag],
    subscriptionId: key.properties.tags?.[subscriptionTag],
    accountId: key.properties.tags?.[accountTag],
    region: key.properties.tags?.[regionTag],
    deletedAtUtc: key.properties.deletedOn?.toISOString(),
    purgeAtUtc: key.properties.scheduledPurgeDate?.toISOString(),
  };
}

const productionSdk: AzureKeyVaultSdk = {
  createKeyClient(endpoint, tenantId) {
    const credential = new DefaultAzureCredential({
      tenantId,
      additionallyAllowedTenants: [],
    });
    const client = new KeyClient(endpoint, credential, {
      redirectOptions: {
        handleRedirects: false,
        maxRetries: 0,
      },
      retryOptions: { maxRetries: 0 },
    });
    return {
      async getKeyVersion(keyName, keyVersion, options) {
        const key = await client.getKey(keyName, {
          version: keyVersion,
          abortSignal: options.abortSignal,
          requestOptions: { timeout: options.timeoutMs },
        });
        return keyMetadata(key);
      },
      async getDeletedKey(keyName, options) {
        const key = await client.getDeletedKey(keyName, {
          abortSignal: options.abortSignal,
          requestOptions: { timeout: options.timeoutMs },
        });
        return deletedKeyMetadata(key);
      },
    };
  },
  createCryptographyClient(exactKeyId, tenantId) {
    const credential = new DefaultAzureCredential({
      tenantId,
      additionallyAllowedTenants: [],
    });
    const client = new CryptographyClient(exactKeyId, credential, {
      redirectOptions: {
        handleRedirects: false,
        maxRetries: 0,
      },
      retryOptions: { maxRetries: 0 },
    });
    return {
      async wrapKey(key, options) {
        const response = await client.wrapKey('RSA-OAEP-256', key, {
          abortSignal: options.abortSignal,
          requestOptions: { timeout: options.timeoutMs },
        });
        return { keyId: response.keyID, result: response.result };
      },
      async unwrapKey(wrappedKey, options) {
        const response = await client.unwrapKey(
          'RSA-OAEP-256',
          wrappedKey,
          {
            abortSignal: options.abortSignal,
            requestOptions: { timeout: options.timeoutMs },
          },
        );
        return { keyId: response.keyID, result: response.result };
      },
    };
  },
};

/** Azure Key Vault RSA-OAEP-256 DEK protection with exact identity pins. */
export class AzureKeyVaultKeyProtectionProvider
implements KeyProtectionProvider {
  public readonly providerId = 'azure-keyvault';
  private readonly options: AzureKeyVaultKeyProtectionProviderOptions;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly knownVersions: ReadonlySet<string>;
  private readonly sdk: AzureKeyVaultSdk;
  private readonly policy: CredentialEnvelopeValidationPolicy;

  public constructor(options: AzureKeyVaultKeyProtectionProviderOptions) {
    canonicalPin(options.tenantId, 'tenant');
    canonicalPin(options.subscriptionId, 'subscription');
    const accountId = keySegment(
      canonicalPin(options.accountId, 'account').toLowerCase(),
      'account',
    );
    if (options.accountId !== accountId) invalid('account');
    canonicalPin(options.region, 'region');
    const kekId = keySegment(options.kekId, 'key');
    const activeVersion = keySegment(
      options.activeKekVersion,
      'active version',
    );
    const versions = new Set<string>();
    for (const version of options.knownKekVersions) {
      versions.add(keySegment(version, 'known version'));
    }
    if (versions.size === 0 || !versions.has(activeVersion)) {
      invalid('known versions');
    }
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 60_000
    ) {
      invalid('timeout');
    }
    this.endpoint = endpointOrigin(
      options.pinnedKmsEndpoint,
      accountId,
      options.allowLoopbackDevelopment === true,
    );
    this.timeoutMs = timeoutMs;
    this.knownVersions = new Set(versions);
    this.sdk = options.sdk ?? productionSdk;
    this.options = Object.freeze({
      pinnedKmsEndpoint: this.endpoint,
      tenantId: options.tenantId,
      subscriptionId: options.subscriptionId,
      accountId: options.accountId,
      region: options.region,
      kekId,
      activeKekVersion: activeVersion,
      knownKekVersions: Object.freeze([...versions]),
      timeoutMs,
      allowLoopbackDevelopment:
        options.allowLoopbackDevelopment === true,
      sdk: this.sdk,
      auditLogSink: options.auditLogSink,
      clock: options.clock,
    });
    this.policy = Object.freeze({
      activeProviderId: this.providerId,
      allowedKekIds: new Set([kekId]),
      knownKekVersions: new Map([[kekId, this.knownVersions]]),
      approvedKekWrapAlgorithms: new Set<KekWrapAlgorithm>([
        'RSA-OAEP-256',
      ]),
    });
    registerKeyProtectionPolicy(this, this.policy);
  }

  /** Wraps one caller-owned 32-byte DEK with exact RSA-OAEP-256. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    try {
      try {
        this.assertAad(input);
        if (input.plaintextDek.byteLength !== 32) {
          invalid('DEK length');
        }
      } catch (error) {
        await this.auditValidation(input.context);
        throw error;
      }
      const deadline = this.deadline(input.signal);
      try {
        const keyId = this.exactKeyId(this.options.activeKekVersion);
        await this.assertUsableKey(
          this.options.activeKekVersion,
          deadline,
        );
        const client = this.sdk.createCryptographyClient(
          keyId,
          this.options.tenantId,
        );
        const response = await client.wrapKey(input.plaintextDek, {
          abortSignal: deadline.signal,
          timeoutMs: this.timeoutMs,
        });
        try {
          this.throwForDeadline(deadline);
          if (
            response.keyId !== keyId ||
            response.result.byteLength === 0 ||
            response.result.byteLength > maximumWrappedDekBytes
          ) {
            invalid('wrap response');
          }
          return Object.freeze({
            kekProvider: this.providerId,
            kekId: this.options.kekId,
            kekVersion: this.options.activeKekVersion,
            kekWrapAlgorithm: 'RSA-OAEP-256',
            wrappedDek: canonicalBase64Url(response.result),
          });
        } finally {
          response.result.fill(0);
        }
      } catch {
        this.throwForDeadline(deadline);
        throw new TypeError('TOKEN_BROKER_AZURE_KMS_OPERATION_FAILED');
      }
    } finally {
      input.plaintextDek.fill(0);
    }
  }

  /** Unwraps a DEK with the exact historical Key Vault key URL. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    try {
      this.assertAad(input);
      this.assertWrappingMetadata(input.wrappedKey);
    } catch (error) {
      await this.auditValidation(input.context);
      throw error;
    }
    const deadline = this.deadline(input.signal);
    const wrapped = decodeBase64Url(input.wrappedKey.wrappedDek);
    let sdkResult: Uint8Array | undefined;
    let plaintext: Uint8Array | undefined;
    try {
      const keyId = this.exactKeyId(input.wrappedKey.kekVersion);
      await this.assertUsableKey(input.wrappedKey.kekVersion, deadline);
      const client = this.sdk.createCryptographyClient(
        keyId,
        this.options.tenantId,
      );
      const response = await client.unwrapKey(wrapped, {
        abortSignal: deadline.signal,
        timeoutMs: this.timeoutMs,
      });
      sdkResult = response.result;
      this.throwForDeadline(deadline);
      if (
        response.keyId !== keyId ||
        sdkResult.byteLength !== 32
      ) {
        invalid('unwrap response');
      }
      plaintext = new Uint8Array(sdkResult);
      return plaintext;
    } catch {
      plaintext?.fill(0);
      this.throwForDeadline(deadline);
      throw new TypeError('TOKEN_BROKER_AZURE_KMS_OPERATION_FAILED');
    } finally {
      wrapped.fill(0);
      sdkResult?.fill(0);
    }
  }

  /** Rewraps historical ciphertext under the configured active version. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    this.assertWrappingMetadata(input.wrappedKey);
    if (
      input.targetKekVersion !== undefined &&
      input.targetKekVersion !== this.options.activeKekVersion
    ) {
      invalid('target version');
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

  /** Maps exact enabled, disabled, and deleted Azure key state. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    if (input.kekId !== this.options.kekId) invalid('health key');
    const version = input.kekVersion ?? this.options.activeKekVersion;
    if (!this.knownVersions.has(version)) invalid('health version');
    const deadline = this.deadline(input.signal);
    let client: AzureKeyVaultKeyClient;
    try {
      client = this.sdk.createKeyClient(
        this.endpoint,
        this.options.tenantId,
      );
    } catch {
      this.throwForDeadline(deadline);
      throw new TypeError('TOKEN_BROKER_AZURE_KMS_HEALTH_UNAVAILABLE');
    }
    try {
      const key = await client.getKeyVersion(
        this.options.kekId,
        version,
        {
          abortSignal: deadline.signal,
          timeoutMs: this.timeoutMs,
        },
      );
      this.throwForDeadline(deadline);
      this.assertPins(key, version);
      return Object.freeze({
        kekId: this.options.kekId,
        kekVersion: version,
        enabled: key.enabled === true,
      });
    } catch {
      this.throwForDeadline(deadline);
    }
    try {
      const deleted = await client.getDeletedKey(this.options.kekId, {
        abortSignal: deadline.signal,
        timeoutMs: this.timeoutMs,
      });
      this.throwForDeadline(deadline);
      this.assertDeletedPins(deleted, version);
      const scheduledDeletionAtUtc = canonicalUtc(deleted.deletedAtUtc);
      const deletionWindowEndsAtUtc = canonicalUtc(deleted.purgeAtUtc);
      return Object.freeze({
        kekId: this.options.kekId,
        kekVersion: version,
        enabled: false,
        ...(scheduledDeletionAtUtc === undefined
          ? {}
          : { scheduledDeletionAtUtc }),
        ...(deletionWindowEndsAtUtc === undefined
          ? {}
          : { deletionWindowEndsAtUtc }),
      });
    } catch {
      this.throwForDeadline(deadline);
      throw new TypeError('TOKEN_BROKER_AZURE_KMS_HEALTH_UNAVAILABLE');
    }
  }

  private deadline(callerSignal: AbortSignal | undefined): OperationDeadline {
    if (callerSignal?.aborted) {
      throw new DOMException('KMS operation aborted', 'AbortError');
    }
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    let signal = timeoutSignal;
    if (callerSignal !== undefined) {
      const controller = new AbortController();
      callerSignal.addEventListener(
        'abort',
        () => controller.abort(),
        { once: true },
      );
      timeoutSignal.addEventListener(
        'abort',
        () => controller.abort(),
        { once: true },
      );
      signal = controller.signal;
    }
    return Object.freeze({ callerSignal, timeoutSignal, signal });
  }

  private throwForDeadline(deadline: OperationDeadline): void {
    if (deadline.callerSignal?.aborted) {
      throw new DOMException('KMS operation aborted', 'AbortError');
    }
    if (deadline.timeoutSignal.aborted) {
      throw new TypeError('TOKEN_BROKER_AZURE_KMS_TIMEOUT');
    }
  }

  private exactKeyId(version: string): string {
    return `${this.endpoint}/keys/${this.options.kekId}/${version}`;
  }

  private async assertUsableKey(
    version: string,
    deadline: OperationDeadline,
  ): Promise<void> {
    const client = this.sdk.createKeyClient(
      this.endpoint,
      this.options.tenantId,
    );
    const key = await client.getKeyVersion(
      this.options.kekId,
      version,
      {
        abortSignal: deadline.signal,
        timeoutMs: this.timeoutMs,
      },
    );
    this.assertPins(key, version);
    if (key.enabled !== true) invalid('disabled key');
  }

  private assertPins(metadata: AzureKeyMetadata, version: string): void {
    if (
      metadata.keyId !== this.exactKeyId(version) ||
      metadata.version !== version
    ) {
      invalid('key identity');
    }
    this.assertPinIdentity(metadata);
  }

  private assertDeletedPins(
    metadata: AzureDeletedKeyMetadata,
    version: string,
  ): void {
    let deletedKey: URL;
    try {
      deletedKey = new URL(metadata.keyId);
    } catch {
      invalid('deleted key identity');
    }
    if (
      deletedKey.origin !== this.endpoint ||
      deletedKey.pathname !== `/deletedkeys/${this.options.kekId}` ||
      deletedKey.search !== '' ||
      deletedKey.hash !== '' ||
      metadata.version !== version
    ) {
      invalid('deleted key identity');
    }
    this.assertPinIdentity(metadata);
  }

  private assertPinIdentity(metadata: AzureKeyMetadata): void {
    if (
      metadata.tenantId !== this.options.tenantId ||
      metadata.subscriptionId !== this.options.subscriptionId ||
      metadata.accountId !== this.options.accountId ||
      metadata.region !== this.options.region
    ) {
      invalid('sovereignty pins');
    }
  }

  private assertAad(
    input: WrapKeyInput | UnwrapKeyInput,
  ): void {
    const expected = encodeCanonicalEnvelopeAad(input.context);
    try {
      if (
        expected.byteLength !== input.canonicalAad.byteLength ||
        !Buffer.from(expected).equals(Buffer.from(input.canonicalAad))
      ) {
        invalid('AAD');
      }
    } finally {
      expected.fill(0);
    }
  }

  private assertWrappingMetadata(reference: KeyReference): void {
    if (
      reference.kekProvider !== this.providerId ||
      reference.kekId !== this.options.kekId ||
      !this.knownVersions.has(reference.kekVersion) ||
      reference.kekWrapAlgorithm !== 'RSA-OAEP-256'
    ) {
      invalid('wrapping metadata');
    }
  }

  private async auditValidation(
    context: WrapKeyInput['context'],
  ): Promise<void> {
    if (
      this.options.auditLogSink === undefined ||
      this.options.clock === undefined
    ) {
      return;
    }
    await appendKeyProtectionDiagnostic({
      auditLogSink: this.options.auditLogSink,
      clock: this.options.clock,
      tenantId: context.tenantId,
      connectionId: context.connectionId,
      providerInstanceId: context.providerInstanceId,
      generation: context.generation,
      diagnostic: 'envelope_kek_invalid',
    });
  }
}
