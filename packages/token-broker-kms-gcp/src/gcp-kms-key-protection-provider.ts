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
import { KeyManagementServiceClient } from '@google-cloud/kms';
import {
  appendKeyProtectionDiagnostic,
  encodeCanonicalEnvelopeAad,
  registerKeyProtectionPolicy,
  type AuditLogSink,
  type BrokerClock,
  type KekWrapAlgorithm,
  type KeyHealth,
  type KeyHealthRequest,
  type KeyProtectionProvider,
  type KeyReference,
  type RewrapKeyInput,
  type UnwrapKeyInput,
  type WrapKeyInput,
} from '@ai-crew-suite/token-broker-runtime';

const MAX_WRAPPED_DEK_BYTES = 4_096;
const MAX_TIMEOUT_MS = 60_000;

/** Per-call controls forwarded to the Google Cloud KMS transport. */
export interface GcpKmsCallOptions {
  readonly timeout: number;
  readonly signal: AbortSignal;
}

/** Minimum request accepted by the injected Cloud KMS encryption seam. */
export interface GcpKmsEncryptRequest {
  readonly name: string;
  readonly plaintext: Uint8Array;
  readonly additionalAuthenticatedData: Uint8Array;
}

/** Secret-bearing Cloud KMS encryption result. */
export interface GcpKmsEncryptResponse {
  readonly name: string;
  readonly ciphertext: Uint8Array;
}

/** Minimum request accepted by the injected Cloud KMS decryption seam. */
export interface GcpKmsDecryptRequest {
  readonly name: string;
  readonly ciphertext: Uint8Array;
  readonly additionalAuthenticatedData: Uint8Array;
}

/** Secret-bearing Cloud KMS decryption result. */
export interface GcpKmsDecryptResponse {
  readonly plaintext: Uint8Array;
}

/** State vocabulary consumed from an exact Cloud KMS key version. */
export type GcpKmsVersionState =
  | 'ENABLED'
  | 'DISABLED'
  | 'DESTROYED'
  | 'DESTROY_SCHEDULED'
  | 'PENDING_GENERATION'
  | 'PENDING_IMPORT'
  | 'IMPORT_FAILED'
  | 'GENERATION_FAILED'
  | 'PENDING_EXTERNAL_DESTRUCTION'
  | 'EXTERNAL_DESTRUCTION_FAILED'
  | 'UNKNOWN';

/** Exact Cloud KMS key-version metadata required by this provider. */
export interface GcpKmsVersion {
  readonly name: string;
  readonly state: GcpKmsVersionState;
  readonly destroyTime?: string;
  readonly destroyEventTime?: string;
}

/**
 * Typed Cloud KMS seam used by production and credential-free tests.
 *
 * Implementations must reject mismatched endpoint, project, and service
 * identity before performing a cryptographic operation.
 */
export interface GcpKmsClient {
  readonly endpointOrigin: string;
  getProjectId(): Promise<string>;
  getServiceIdentity(): Promise<string>;
  encrypt(
    request: GcpKmsEncryptRequest,
    options: GcpKmsCallOptions,
  ): Promise<GcpKmsEncryptResponse>;
  decrypt(
    request: GcpKmsDecryptRequest,
    options: GcpKmsCallOptions,
  ): Promise<GcpKmsDecryptResponse>;
  getCryptoKeyVersion(
    name: string,
    options: GcpKmsCallOptions,
  ): Promise<GcpKmsVersion>;
}

/** Immutable composition options for the Google Cloud KMS adapter. */
export interface GcpKmsKeyProtectionProviderOptions {
  readonly projectId: string;
  readonly location: string;
  readonly keyRingId: string;
  readonly keyId: string;
  readonly region: string;
  readonly serviceIdentity: string;
  readonly activeKekVersion: string;
  readonly knownKekVersions: readonly string[];
  readonly pinnedKmsEndpoint: string;
  readonly timeoutMs?: number;
  readonly allowLoopbackDevelopment?: boolean;
  readonly client?: GcpKmsClient;
  readonly auditLogSink?: AuditLogSink;
  readonly clock?: BrokerClock;
}

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_GCP_KMS_INVALID:${message}`);
}

function mismatch(): never {
  throw new TypeError('TOKEN_BROKER_GCP_KMS_SOVEREIGNTY_MISMATCH');
}

function requiredSegment(value: string, allowAt = false): string {
  const pattern = allowAt
    ? /^[A-Za-z0-9._:@+-]+$/u
    : /^[A-Za-z0-9._-]+$/u;
  if (!value || value !== value.trim() || !pattern.test(value)) {
    invalid('resource segment');
  }
  return value;
}

function requireVersion(value: string): string {
  if (!/^[1-9][0-9]*$/u.test(value)) invalid('key version');
  return value;
}

function pinnedEndpoint(
  value: string,
  region: string,
  allowLoopback: boolean,
): Readonly<{ origin: string; host: string }> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid('endpoint');
  }
  if (
    url.origin !== value ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:'))
  ) {
    invalid('endpoint');
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    invalid('loopback endpoint');
  }
  if (url.protocol === 'https:' && isForbiddenIp(url.hostname)) {
    invalid('endpoint address');
  }
  if (
    !isLoopbackHost(url.hostname) &&
    url.hostname !== `${region}-kms.googleapis.com`
  ) {
    invalid('endpoint region');
  }
  return Object.freeze({ origin: url.origin, host: url.host });
}

function isLoopbackHost(hostname: string): boolean {
  if (hostname === '::1' || hostname === '[::1]') return true;
  const octets = hostname.split('.');
  if (octets.length !== 4 || octets[0] !== '127') return false;
  return octets.every(octet =>
    /^(?:0|[1-9][0-9]{0,2})$/u.test(octet) &&
    Number(octet) <= 255);
}

function isForbiddenIp(hostname: string): boolean {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname === '::1' || hostname === '[::1]' || hostname.startsWith('fe80:')) {
    return true;
  }
  const octets = hostname.split('.');
  if (
    octets.length !== 4 ||
    octets.some(octet =>
      !/^(?:0|[1-9][0-9]{0,2})$/u.test(octet) ||
      Number(octet) > 255)
  ) {
    return false;
  }
  const first = Number(octets[0]);
  const second = Number(octets[1]);
  return first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first >= 224);
}

function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function decodeBase64Url(value: string): Uint8Array {
  if (
    value.length === 0 ||
    value.length > 5_464 ||
    value.length % 4 === 1 ||
    !/^[A-Za-z0-9_-]+$/u.test(value)
  ) {
    invalid('wrapped DEK');
  }
  const bytes = new Uint8Array(Buffer.from(value, 'base64url'));
  if (
    bytes.byteLength === 0 ||
    bytes.byteLength > MAX_WRAPPED_DEK_BYTES ||
    encodeBase64Url(bytes) !== value
  ) {
    bytes.fill(0);
    invalid('wrapped DEK');
  }
  return bytes;
}

function exactCanonicalBytes(value: unknown, maximum: number): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    invalid('provider response');
  }
  const copy = new Uint8Array(value);
  value.fill(0);
  if (copy.byteLength > maximum) {
    copy.fill(0);
    invalid('provider response size');
  }
  return copy;
}

function sdkBytes(value: unknown, maximum: number): Uint8Array {
  if (value instanceof Uint8Array) return exactCanonicalBytes(value, maximum);
  if (typeof value !== 'string' || !value) invalid('provider response');
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value,
    )
  ) {
    invalid('provider response');
  }
  const decoded = new Uint8Array(Buffer.from(value, 'base64'));
  if (
    decoded.byteLength === 0 ||
    decoded.byteLength > maximum ||
    Buffer.from(decoded).toString('base64') !== value
  ) {
    decoded.fill(0);
    invalid('provider response');
  }
  return decoded;
}

function versionState(value: unknown): GcpKmsVersionState {
  if (typeof value === 'string') {
    switch (value) {
      case 'ENABLED':
      case 'DISABLED':
      case 'DESTROYED':
      case 'DESTROY_SCHEDULED':
      case 'PENDING_GENERATION':
      case 'PENDING_IMPORT':
      case 'IMPORT_FAILED':
      case 'GENERATION_FAILED':
      case 'PENDING_EXTERNAL_DESTRUCTION':
      case 'EXTERNAL_DESTRUCTION_FAILED':
        return value;
      default:
        return 'UNKNOWN';
    }
  }
  if (typeof value === 'number') {
    switch (value) {
      case 1:
        return 'ENABLED';
      case 2:
        return 'DISABLED';
      case 3:
        return 'DESTROYED';
      case 4:
        return 'DESTROY_SCHEDULED';
      case 5:
        return 'PENDING_GENERATION';
      case 6:
        return 'PENDING_IMPORT';
      case 7:
        return 'IMPORT_FAILED';
      case 8:
        return 'GENERATION_FAILED';
      case 9:
        return 'PENDING_EXTERNAL_DESTRUCTION';
      case 10:
        return 'EXTERNAL_DESTRUCTION_FAILED';
      default:
        return 'UNKNOWN';
    }
  }
  return 'UNKNOWN';
}

function timestampSeconds(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?[0-9]+$/u.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  if (typeof value === 'object' && value !== null) {
    const rendered = String(value);
    if (/^-?[0-9]+$/u.test(rendered)) {
      const parsed = Number(rendered);
      return Number.isSafeInteger(parsed) ? parsed : undefined;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timestampIso(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const seconds = timestampSeconds(value['seconds']);
  const nanosValue = value['nanos'];
  const nanos =
    typeof nanosValue === 'number' &&
    Number.isSafeInteger(nanosValue) &&
    nanosValue >= 0 &&
    nanosValue < 1_000_000_000
      ? nanosValue
      : 0;
  if (seconds === undefined) return undefined;
  return new Date(seconds * 1_000 + Math.floor(nanos / 1_000_000))
    .toISOString();
}

function createSdkClient(
  endpoint: Readonly<{ origin: string; host: string }>,
): GcpKmsClient {
  const sdk = new KeyManagementServiceClient({
    apiEndpoint: endpoint.host,
    fallback: false,
  });
  const client: GcpKmsClient = {
    endpointOrigin: endpoint.origin,
    async getProjectId(): Promise<string> {
      return sdk.getProjectId();
    },
    async getServiceIdentity(): Promise<string> {
      const credentials = await sdk.auth.getCredentials();
      if (
        typeof credentials.client_email === 'string' &&
        credentials.client_email.length > 0
      ) {
        return credentials.client_email;
      }
      invalid('service identity unavailable');
    },
    async encrypt(
      request: GcpKmsEncryptRequest,
      options: GcpKmsCallOptions,
    ): Promise<GcpKmsEncryptResponse> {
      const [response] = await sdk.encrypt(request, {
        ...options,
        retry: null,
      });
      if (typeof response.name !== 'string') invalid('provider response');
      const ciphertext = sdkBytes(response.ciphertext, MAX_WRAPPED_DEK_BYTES);
      if (options.signal.aborted) {
        ciphertext.fill(0);
        throw new DOMException('KMS operation aborted', 'AbortError');
      }
      return {
        name: response.name,
        ciphertext,
      };
    },
    async decrypt(
      request: GcpKmsDecryptRequest,
      options: GcpKmsCallOptions,
    ): Promise<GcpKmsDecryptResponse> {
      const [response] = await sdk.decrypt(request, {
        ...options,
        retry: null,
      });
      const plaintext = sdkBytes(response.plaintext, 32);
      if (options.signal.aborted) {
        plaintext.fill(0);
        throw new DOMException('KMS operation aborted', 'AbortError');
      }
      return { plaintext };
    },
    async getCryptoKeyVersion(
      name: string,
      options: GcpKmsCallOptions,
    ): Promise<GcpKmsVersion> {
      const [response] = await sdk.getCryptoKeyVersion(
        { name },
        { ...options, retry: null },
      );
      if (typeof response.name !== 'string') invalid('provider response');
      const destroyTime = timestampIso(response.destroyTime);
      const destroyEventTime = timestampIso(response.destroyEventTime);
      return {
        name: response.name,
        state: versionState(response.state),
        ...(destroyTime === undefined ? {} : { destroyTime }),
        ...(destroyEventTime === undefined ? {} : { destroyEventTime }),
      };
    },
  };
  return Object.freeze(client);
}

/** Google Cloud KMS envelope-key protection with exact version pinning. */
export class GcpKmsKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId = 'gcp-kms';
  private readonly client: GcpKmsClient;
  private readonly cryptoKeyName: string;
  private readonly knownVersions: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private pinnedScope: Promise<void> | undefined;
  private readonly policy;

  public constructor(
    private readonly options: GcpKmsKeyProtectionProviderOptions,
  ) {
    const projectId = requiredSegment(options.projectId);
    const location = requiredSegment(options.location);
    const keyRingId = requiredSegment(options.keyRingId);
    const keyId = requiredSegment(options.keyId);
    const region = requiredSegment(options.region);
    requiredSegment(options.serviceIdentity, true);
    const activeVersion = requireVersion(options.activeKekVersion);
    const knownVersions = new Set(
      options.knownKekVersions.map(requireVersion),
    );
    if (
      location !== region ||
      knownVersions.size !== options.knownKekVersions.length ||
      !knownVersions.has(activeVersion)
    ) {
      invalid('version or region configuration');
    }
    if (
      options.timeoutMs !== undefined &&
      (!Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs < 1 ||
        options.timeoutMs > MAX_TIMEOUT_MS)
    ) {
      invalid('timeout');
    }
    const endpoint = pinnedEndpoint(
      options.pinnedKmsEndpoint,
      options.region,
      options.allowLoopbackDevelopment === true,
    );
    this.cryptoKeyName =
      `projects/${projectId}/locations/${location}/keyRings/${keyRingId}` +
      `/cryptoKeys/${keyId}`;
    this.knownVersions = new Set(knownVersions);
    this.timeoutMs = options.timeoutMs ?? 5_000;
    try {
      this.client = options.client ?? createSdkClient(endpoint);
    } catch {
      invalid('client initialization');
    }
    if (this.client.endpointOrigin !== endpoint.origin) mismatch();
    this.policy = Object.freeze({
      activeProviderId: this.providerId,
      allowedKekIds: new Set([keyId]),
      knownKekVersions: new Map([
        [keyId, new Set(this.knownVersions)],
      ]),
      approvedKekWrapAlgorithms: new Set<KekWrapAlgorithm>(['KMS-MANAGED']),
    });
    registerKeyProtectionPolicy(this, this.policy);
  }

  /** Encrypts one caller-owned DEK using the configured active version. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    let ciphertext: Uint8Array | undefined;
    try {
      try {
        this.assertAad(input.canonicalAad, input.context);
        if (input.plaintextDek.byteLength !== 32) invalid('DEK length');
      } catch (error) {
        await this.auditValidation(input.context);
        throw error;
      }
      await this.assertPinnedScope(input.signal);
      const response = await this.bounded(input.signal, callOptions =>
        this.client.encrypt({
          name: this.cryptoKeyName,
          plaintext: input.plaintextDek,
          additionalAuthenticatedData: input.canonicalAad,
        }, callOptions));
      ciphertext = response.ciphertext;
      if (
        !(ciphertext instanceof Uint8Array) ||
        ciphertext.byteLength === 0 ||
        ciphertext.byteLength > MAX_WRAPPED_DEK_BYTES
      ) {
        invalid('provider response');
      }
      if (
        response.name !== this.cryptoKeyVersionName(this.options.activeKekVersion)
      ) {
        mismatch();
      }
      return Object.freeze({
        kekProvider: this.providerId,
        kekId: this.options.keyId,
        kekVersion: this.options.activeKekVersion,
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: encodeBase64Url(ciphertext),
      });
    } catch (error) {
      return this.throwSanitized(error);
    } finally {
      input.plaintextDek.fill(0);
      ciphertext?.fill(0);
    }
  }

  /** Decrypts with the exact historical version recorded in the reference. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    try {
      this.assertAad(input.canonicalAad, input.context);
      this.validateReference(input.wrappedKey);
    } catch (error) {
      await this.auditValidation(input.context);
      throw error;
    }
    const ciphertext = decodeBase64Url(input.wrappedKey.wrappedDek);
    let plaintext: Uint8Array | undefined;
    try {
      await this.assertPinnedScope(input.signal);
      const version = await this.readVersion(
        input.wrappedKey.kekVersion,
        input.signal,
      );
      if (version.state !== 'ENABLED') invalid('key version unavailable');
      const response = await this.bounded(input.signal, callOptions =>
        this.client.decrypt({
          name: this.cryptoKeyVersionName(
            input.wrappedKey.kekVersion,
          ),
          ciphertext,
          additionalAuthenticatedData: input.canonicalAad,
        }, callOptions));
      plaintext = response.plaintext;
      if (plaintext.byteLength !== 32) invalid('DEK length');
      return plaintext;
    } catch (error) {
      plaintext?.fill(0);
      return this.throwSanitized(error);
    } finally {
      ciphertext.fill(0);
    }
  }

  /** Rewraps an exact historical DEK under the pinned active version. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    this.validateReference(input.wrappedKey);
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

  /** Resolves exact Cloud KMS health and destruction metadata. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    const version = input.kekVersion ?? this.options.activeKekVersion;
    if (input.kekId !== this.options.keyId || !this.knownVersions.has(version)) {
      invalid('health reference');
    }
    try {
      await this.assertPinnedScope(input.signal);
      const metadata = await this.readVersion(version, input.signal);
      const destructionAt = metadata.destroyTime ?? metadata.destroyEventTime;
      if (destructionAt !== undefined) this.assertIsoTime(destructionAt);
      return Object.freeze({
        kekId: this.options.keyId,
        kekVersion: version,
        enabled: metadata.state === 'ENABLED',
        ...(destructionAt === undefined
          ? {}
          : {
              scheduledDeletionAtUtc: destructionAt,
              deletionWindowEndsAtUtc: destructionAt,
            }),
      });
    } catch (error) {
      return this.throwSanitized(error);
    }
  }

  private cryptoKeyVersionName(version: string): string {
    return `${this.cryptoKeyName}/cryptoKeyVersions/${version}`;
  }

  private assertAad(
    supplied: Uint8Array,
    context: WrapKeyInput['context'],
  ): void {
    const expected = encodeCanonicalEnvelopeAad(context);
    try {
      if (
        supplied.byteLength !== expected.byteLength ||
        !Buffer.from(supplied).equals(Buffer.from(expected))
      ) {
        invalid('canonical AAD');
      }
    } finally {
      expected.fill(0);
    }
  }

  private validateReference(reference: KeyReference): void {
    if (
      reference.kekProvider !== this.providerId ||
      reference.kekId !== this.options.keyId ||
      reference.kekWrapAlgorithm !== 'KMS-MANAGED' ||
      !this.knownVersions.has(reference.kekVersion)
    ) {
      invalid('wrapping metadata');
    }
  }

  private async resolvePinnedScope(): Promise<void> {
    if (this.client.endpointOrigin !== this.options.pinnedKmsEndpoint) mismatch();
    const [project, identity] = await Promise.all([
      this.client.getProjectId(),
      this.client.getServiceIdentity(),
    ]);
    if (
      project !== this.options.projectId ||
      identity !== this.options.serviceIdentity
    ) {
      mismatch();
    }
  }

  private async assertPinnedScope(signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) this.abort();
    if (this.pinnedScope === undefined) {
      this.pinnedScope = this.resolvePinnedScope();
    }
    try {
      await this.bounded(signal, async () => this.pinnedScope);
    } catch (error) {
      this.throwSanitized(error);
    }
  }

  private async readVersion(
    version: string,
    signal: AbortSignal | undefined,
  ): Promise<GcpKmsVersion> {
    const name = this.cryptoKeyVersionName(version);
    const metadata = await this.bounded(signal, callOptions =>
      this.client.getCryptoKeyVersion(name, callOptions));
    if (metadata.name !== name) mismatch();
    return metadata;
  }

  private async bounded<T>(
    signal: AbortSignal | undefined,
    operation: (options: GcpKmsCallOptions) => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) this.abort();
    const controller = new AbortController();
    let rejectAborted: (() => void) | undefined;
    const abort = (): void => {
      controller.abort();
      rejectAborted?.();
    };
    signal?.addEventListener('abort', abort, { once: true });
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      rejectAborted = () => {
        reject(new DOMException('KMS operation aborted', 'AbortError'));
      };
      timeoutHandle = setTimeout(() => {
        controller.abort();
        rejectAborted?.();
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        operation({ timeout: this.timeoutMs, signal: controller.signal }),
        deadline,
      ]);
    } finally {
      signal?.removeEventListener('abort', abort);
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    }
  }

  private assertIsoTime(value: string): void {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) {
      invalid('destruction schedule');
    }
  }

  private throwSanitized(error: unknown): never {
    if (
      error instanceof DOMException &&
      error.name === 'AbortError'
    ) {
      this.abort();
    }
    if (
      error instanceof TypeError &&
      (error.message.startsWith('TOKEN_BROKER_GCP_KMS_INVALID:') ||
        error.message === 'TOKEN_BROKER_GCP_KMS_SOVEREIGNTY_MISMATCH')
    ) {
      throw error;
    }
    throw new TypeError('TOKEN_BROKER_GCP_KMS_OPERATION_INVALID');
  }

  private abort(): never {
    throw new DOMException('KMS operation aborted', 'AbortError');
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
