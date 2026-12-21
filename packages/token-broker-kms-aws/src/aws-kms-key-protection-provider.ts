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
import { Buffer } from 'node:buffer';
import {
  DecryptCommand,
  DescribeKeyCommand,
  EncryptCommand,
  KMSClient,
} from '@aws-sdk/client-kms';
import {
  appendKeyProtectionDiagnostic,
  encodeCanonicalEnvelopeAad,
  registerKeyProtectionPolicy,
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

const providerId = 'aws-kms';
const wrapAlgorithm = 'KMS-MANAGED';
const minimumTimeoutMs = 500;
const maximumTimeoutMs = 30_000;
const maximumWrappedDekBytes = 4096;

/** One immutable historical or active AWS KMS key locator. */
export interface AwsKmsKeyVersion {
  readonly kekId?: string;
  readonly kekVersion: string;
  readonly keyArn: string;
}

/** Encryption request accepted by an injectable AWS KMS transport. */
export interface AwsKmsEncryptionRequest {
  readonly keyArn: string;
  readonly plaintextDek: Uint8Array;
  readonly encryptionContext: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

/** Encrypted result returned by an injectable AWS KMS transport. */
export interface AwsKmsEncryptionResult {
  readonly keyArn: string;
  readonly ciphertext: Uint8Array;
}

/** Decryption request accepted by an injectable AWS KMS transport. */
export interface AwsKmsDecryptionRequest {
  readonly keyArn: string;
  readonly ciphertext: Uint8Array;
  readonly encryptionContext: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}

/** Decrypted result returned by an injectable AWS KMS transport. */
export interface AwsKmsDecryptionResult {
  readonly keyArn: string;
  readonly plaintextDek: Uint8Array;
}

/** Exact key-health request accepted by an injectable AWS KMS transport. */
export interface AwsKmsDescriptionRequest {
  readonly keyArn: string;
  readonly signal: AbortSignal;
}

/** Normalized key-health metadata returned by an injectable transport. */
export interface AwsKmsDescriptionResult {
  readonly keyArn: string;
  readonly enabled: boolean;
  readonly scheduledDeletionAtUtc?: Date;
}

/** SDK boundary injected for credential-free provider tests. */
export interface AwsKmsTransport {
  encrypt(request: AwsKmsEncryptionRequest): Promise<AwsKmsEncryptionResult>;
  decrypt(request: AwsKmsDecryptionRequest): Promise<AwsKmsDecryptionResult>;
  describeKey(
    request: AwsKmsDescriptionRequest,
  ): Promise<AwsKmsDescriptionResult>;
}

/** Sovereignty-pinned options for the AWS KMS key-protection adapter. */
export interface AwsKmsKeyProtectionProviderOptions {
  readonly region: string;
  readonly accountId: string;
  readonly pinnedKmsEndpoint: string;
  readonly kekId: string;
  readonly activeKekVersion: string;
  readonly keyVersions: readonly AwsKmsKeyVersion[];
  readonly timeoutMs?: number;
  readonly transport?: AwsKmsTransport;
  readonly allowLoopbackDevelopment?: boolean;
  readonly auditLogSink?: AuditLogSink;
  readonly clock?: BrokerClock;
}

interface ParsedArn {
  readonly accountId: string;
  readonly region: string;
  readonly resourceId: string;
}

function invalid(): never {
  throw new TypeError('TOKEN_BROKER_AWS_KMS_INVALID');
}

function canonicalIdentifier(value: string, maximumLength: number): string {
  if (
    value.length === 0 ||
    value.length > maximumLength ||
    value !== value.trim()
  ) {
    invalid();
  }
  return value;
}

function parseAwsKeyArn(value: string): ParsedArn {
  const fields = value.split(':');
  if (
    fields.length !== 6 ||
    fields[0] !== 'arn' ||
    fields[1]?.length === 0 ||
    fields[2] !== 'kms' ||
    fields[3]?.length === 0 ||
    !/^\d{12}$/u.test(fields[4] ?? '') ||
    !fields[5]?.startsWith('key/')
  ) {
    invalid();
  }
  const resourceId = fields[5]?.slice(4);
  if (
    resourceId === undefined ||
    !/^[A-Za-z0-9-]+$/u.test(resourceId)
  ) {
    invalid();
  }
  return {
    accountId: fields[4] ?? invalid(),
    region: fields[3] ?? invalid(),
    resourceId,
  };
}

function parseEndpoint(
  value: string,
  region: string,
  allowLoopbackDevelopment: boolean,
): string {
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    invalid();
  }
  if (
    (endpoint.protocol !== 'https:' &&
      !(allowLoopbackDevelopment &&
        endpoint.protocol === 'http:' &&
        (endpoint.hostname.startsWith('127.') ||
          endpoint.hostname === '[::1]'))) ||
    endpoint.username.length > 0 ||
    endpoint.password.length > 0 ||
    endpoint.search.length > 0 ||
    endpoint.hash.length > 0 ||
    (endpoint.pathname !== '' && endpoint.pathname !== '/') ||
    endpoint.origin === 'null' ||
    (value !== endpoint.origin && value !== `${endpoint.origin}/`)
  ) {
    invalid();
  }
  const hostname = endpoint.hostname.toLowerCase();
  const isLoopback =
    endpoint.protocol === 'http:' ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.startsWith('127.') ||
    hostname === '[::1]';
  if (
    !isLoopback &&
    hostname !== `kms.${region}.amazonaws.com` &&
    hostname !== `kms-fips.${region}.amazonaws.com`
  ) {
    invalid();
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.startsWith('127.') ||
    hostname === '[::1]' ||
    /^169\.254\./u.test(hostname) ||
    /^0x/u.test(hostname) ||
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(hostname)
  ) {
    if (
      !allowLoopbackDevelopment ||
      !(
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.startsWith('127.') ||
        hostname === '[::1]'
      )
    ) {
      invalid();
    }
  }
  return endpoint.origin;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength &&
    Buffer.from(left).equals(Buffer.from(right))
  );
}

function base64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64url');
}

function decodeBase64Url(value: string): Uint8Array {
  if (
    value.length === 0 ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  ) {
    invalid();
  }
  const decoded = new Uint8Array(Buffer.from(value, 'base64url'));
  if (base64Url(decoded) !== value) {
    invalid();
  }
  if (decoded.byteLength === 0 || decoded.byteLength > maximumWrappedDekBytes) {
    invalid();
  }
  return decoded;
}

function aborted(): DOMException {
  return new DOMException('KMS operation aborted', 'AbortError');
}

async function withDeadline<T>(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (callerSignal?.aborted) throw aborted();
  const controller = new AbortController();
  const abortFromCaller = () => {
    controller.abort();
  };
  callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const abortedPromise = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(aborted()),
        { once: true },
      );
    });
    return await Promise.race([
      operation(controller.signal),
      abortedPromise,
    ]);
  } catch {
    if (controller.signal.aborted) throw aborted();
    throw new TypeError('TOKEN_BROKER_AWS_KMS_INVALID');
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }
}

class SdkAwsKmsTransport implements AwsKmsTransport {
  private readonly client: KMSClient;

  public constructor(region: string, endpoint: string) {
    this.client = new KMSClient({ region, endpoint });
  }

  public async encrypt(
    request: AwsKmsEncryptionRequest,
  ): Promise<AwsKmsEncryptionResult> {
    const output = await this.client.send(new EncryptCommand({
      KeyId: request.keyArn,
      Plaintext: request.plaintextDek,
      EncryptionAlgorithm: 'SYMMETRIC_DEFAULT',
      EncryptionContext: request.encryptionContext,
    }), { abortSignal: request.signal });
    if (
      typeof output.KeyId !== 'string' ||
      output.CiphertextBlob === undefined
    ) {
      invalid();
    }
    return {
      keyArn: output.KeyId,
      ciphertext: new Uint8Array(output.CiphertextBlob),
    };
  }

  public async decrypt(
    request: AwsKmsDecryptionRequest,
  ): Promise<AwsKmsDecryptionResult> {
    const output = await this.client.send(new DecryptCommand({
      KeyId: request.keyArn,
      CiphertextBlob: request.ciphertext,
      EncryptionAlgorithm: 'SYMMETRIC_DEFAULT',
      EncryptionContext: request.encryptionContext,
    }), { abortSignal: request.signal });
    if (
      typeof output.KeyId !== 'string' ||
      output.Plaintext === undefined
    ) {
      invalid();
    }
    return {
      keyArn: output.KeyId,
      plaintextDek: new Uint8Array(output.Plaintext),
    };
  }

  public async describeKey(
    request: AwsKmsDescriptionRequest,
  ): Promise<AwsKmsDescriptionResult> {
    const output = await this.client.send(new DescribeKeyCommand({
      KeyId: request.keyArn,
    }), { abortSignal: request.signal });
    if (
      typeof output.KeyMetadata?.Arn !== 'string' ||
      output.KeyMetadata.KeyState === undefined
    ) {
      invalid();
    }
    return {
      keyArn: output.KeyMetadata.Arn,
      enabled: output.KeyMetadata.KeyState === 'Enabled',
      scheduledDeletionAtUtc: output.KeyMetadata.DeletionDate,
    };
  }
}

/** AWS KMS adapter with exact account, region, key-version, and origin pinning. */
export class AwsKmsKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId = providerId;
  private readonly endpoint: string;
  private readonly keyArns: ReadonlyMap<string, string>;
  private readonly timeoutMs: number;
  private readonly transport: AwsKmsTransport;

  public constructor(
    private readonly options: AwsKmsKeyProtectionProviderOptions,
  ) {
    canonicalIdentifier(options.region, 64);
    if (
      !/^[a-z0-9-]+$/u.test(options.region) ||
      !/^\d{12}$/u.test(options.accountId)
    ) {
      invalid();
    }
    const kekId = canonicalIdentifier(options.kekId, 512);
    this.endpoint = parseEndpoint(
      options.pinnedKmsEndpoint,
      options.region,
      options.allowLoopbackDevelopment === true,
    );
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < minimumTimeoutMs ||
      timeoutMs > maximumTimeoutMs
    ) {
      invalid();
    }
    this.timeoutMs = timeoutMs;
    const keyArns = new Map<string, string>();
    for (const version of options.keyVersions) {
      const parsedArn = parseAwsKeyArn(version.keyArn);
      if (
        parsedArn.accountId !== options.accountId ||
        parsedArn.region !== options.region ||
        version.kekVersion.length === 0 ||
        version.kekVersion !== version.kekVersion.trim() ||
        keyArns.has(version.kekVersion)
      ) {
        invalid();
      }
      keyArns.set(
        version.kekVersion,
        canonicalIdentifier(version.keyArn, 2048),
      );
    }
    const activeKeyArn = keyArns.get(options.activeKekVersion);
    if (keyArns.size === 0 || activeKeyArn === undefined) invalid();
    this.keyArns = keyArns;
    this.transport =
      options.transport ?? new SdkAwsKmsTransport(options.region, this.endpoint);
    registerKeyProtectionPolicy(this, {
      activeProviderId: this.providerId,
      allowedKekIds: new Set([kekId]),
      knownKekVersions: new Map([
        [kekId, new Set(keyArns.keys())],
      ]),
      approvedKekWrapAlgorithms: new Set([wrapAlgorithm]),
    });
  }

  /** Wraps one caller-owned DEK using the exact configured active key ARN. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    let sdkPlaintext: Uint8Array | undefined;
    let ciphertext: Uint8Array | undefined;
    try {
      try {
        this.assertAad(input);
        if (input.plaintextDek.byteLength !== 32) invalid();
      } catch (error) {
        await this.auditValidation(input.context);
        throw error;
      }
      sdkPlaintext = new Uint8Array(input.plaintextDek);
      const keyArn = this.exactKeyArn(this.options.activeKekVersion);
      const output = await withDeadline(
        input.signal,
        this.timeoutMs,
        signal => this.transport.encrypt({
          keyArn,
          plaintextDek: sdkPlaintext ?? invalid(),
          encryptionContext: this.encryptionContext(input.canonicalAad),
          signal,
        }),
      );
      ciphertext = output.ciphertext;
      this.assertKeyArn(output.keyArn, keyArn);
      if (
        ciphertext.byteLength === 0 ||
        ciphertext.byteLength > maximumWrappedDekBytes
      ) {
        invalid();
      }
      return Object.freeze({
        kekProvider: this.providerId,
        kekId: this.options.kekId,
        kekVersion: this.options.activeKekVersion,
        kekWrapAlgorithm: wrapAlgorithm,
        wrappedDek: base64Url(ciphertext),
      });
    } finally {
      input.plaintextDek.fill(0);
      sdkPlaintext?.fill(0);
      ciphertext?.fill(0);
    }
  }

  /** Unwraps a DEK using the exact historical key ARN for its reference. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    try {
      this.assertAad(input);
      this.assertReference(input.wrappedKey);
    } catch (error) {
      await this.auditValidation(input.context);
      throw error;
    }
    const keyArn = this.exactKeyArn(input.wrappedKey.kekVersion);
    const ciphertext = decodeBase64Url(input.wrappedKey.wrappedDek);
    let sdkPlaintext: Uint8Array | undefined;
    try {
      const output = await withDeadline(
        input.signal,
        this.timeoutMs,
        signal => this.transport.decrypt({
          keyArn,
          ciphertext,
          encryptionContext: this.encryptionContext(input.canonicalAad),
          signal,
        }),
      );
      sdkPlaintext = output.plaintextDek;
      this.assertKeyArn(output.keyArn, keyArn);
      if (sdkPlaintext.byteLength !== 32) invalid();
      return new Uint8Array(sdkPlaintext);
    } finally {
      ciphertext.fill(0);
      sdkPlaintext?.fill(0);
    }
  }

  /** Rewraps a historical reference under the configured active key ARN. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    if (
      input.targetKekVersion !== undefined &&
      input.targetKekVersion !== this.options.activeKekVersion
    ) {
      invalid();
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

  /** Resolves exact key state and AWS scheduled-deletion metadata. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    if (input.kekId !== this.options.kekId) invalid();
    const version = input.kekVersion ?? this.options.activeKekVersion;
    const keyArn = this.exactKeyArn(version);
    const result = await withDeadline(
      input.signal,
      this.timeoutMs,
      signal => this.transport.describeKey({ keyArn, signal }),
    );
    this.assertKeyArn(result.keyArn, keyArn);
    const scheduledDeletionAtUtc = result.scheduledDeletionAtUtc;
    if (
      scheduledDeletionAtUtc !== undefined &&
      (
        !(scheduledDeletionAtUtc instanceof Date) ||
        !Number.isFinite(scheduledDeletionAtUtc.getTime())
      )
    ) {
      invalid();
    }
    const deletion = scheduledDeletionAtUtc?.toISOString();
    return Object.freeze({
      kekId: this.options.kekId,
      kekVersion: version,
      enabled: result.enabled,
      ...(deletion === undefined
        ? {}
        : {
            scheduledDeletionAtUtc: deletion,
            deletionWindowEndsAtUtc: deletion,
          }),
    });
  }

  private assertAad(
    input: Pick<WrapKeyInput, 'context' | 'canonicalAad'>,
  ): void {
    const expected = encodeCanonicalEnvelopeAad(input.context);
    if (!equalBytes(expected, input.canonicalAad)) invalid();
  }

  private assertReference(reference: KeyReference): void {
    if (
      reference.kekProvider !== this.providerId ||
      reference.kekId !== this.options.kekId ||
      reference.kekWrapAlgorithm !== wrapAlgorithm ||
      !this.keyArns.has(reference.kekVersion)
    ) {
      invalid();
    }
  }

  private exactKeyArn(version: string): string {
    const keyArn = this.keyArns.get(version);
    if (keyArn === undefined) invalid();
    return keyArn;
  }

  private assertKeyArn(actual: string, expected: string): void {
    const parsed = parseAwsKeyArn(actual);
    if (
      actual !== expected ||
      parsed.accountId !== this.options.accountId ||
      parsed.region !== this.options.region
    ) {
      invalid();
    }
  }

  private encryptionContext(aad: Uint8Array): Readonly<Record<string, string>> {
    return Object.freeze({
      'ai-crew-suite-envelope-aad-v1': base64Url(aad),
    });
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
