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
import { randomUUID } from 'node:crypto';
import {
  createAuditLogEntry,
  type AuditLogSink,
} from '@ai-crew-suite/workflow-core';
import {
  assertCanonicalEnvelopeAad,
} from '../canonical-envelope-aad.js';
import type { BrokerClock } from '../contracts/clock.js';
import type {
  KeyHealth,
  KeyHealthRequest,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '../contracts/key-protection.js';
import {
  decodeCanonicalBase64Url,
  encodeCanonicalBase64Url,
  type KekWrapAlgorithm,
} from '../credential-envelope.js';
import {
  appendKeyProtectionDiagnostic,
} from '../failures.js';
import type {
  BrokerInternalDiagnostic,
} from '../failures.js';
import {
  registerKeyProtectionPolicy,
  validateWrappingMetadata,
} from './key-protection-policy.js';
import {
  requestHardenedJson,
  type HardenedHttpsOptions,
} from './outbound-https.js';

/** Zero-SDK Vault/OpenBao Transit provider composition options. */
export interface VaultTransitKeyProtectionProviderOptions {
  readonly pinnedKmsEndpoint: string;
  readonly mount: string;
  readonly kekId: string;
  readonly activeKekVersion: string;
  readonly knownKekVersions: readonly string[];
  readonly tokenProvider: () => Promise<string>;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
  readonly allowLoopbackDevelopment?: boolean;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

function invalid(message: string): never {
  throw new TypeError(`TOKEN_BROKER_VAULT_KMS_INVALID:${message}`);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredResponseString(
  response: unknown,
  key: string,
): string {
  if (!isRecord(response) || !isRecord(response['data'])) {
    invalid('response');
  }
  const value = response['data'][key];
  if (typeof value !== 'string' || value.length === 0) invalid('response field');
  return value;
}

function requiredResponseNumber(
  response: unknown,
  key: string,
): number {
  if (!isRecord(response) || !isRecord(response['data'])) {
    invalid('response');
  }
  const value = response['data'][key];
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    invalid('response field');
  }
  return value;
}

function decodeProviderBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
    invalid('base64 response');
  }
  const decoded = new Uint8Array(Buffer.from(value, 'base64'));
  if (Buffer.from(decoded).toString('base64') !== value) {
    invalid('base64 response');
  }
  return decoded;
}

function canonicalPathSegment(value: string): string {
  if (
    !value ||
    value !== value.trim() ||
    !/^[A-Za-z0-9._-]+$/u.test(value)
  ) {
    invalid('path segment');
  }
  return value;
}

function exactVaultVersion(value: string): string {
  canonicalPathSegment(value);
  if (!/^[1-9][0-9]*$/u.test(value)) invalid('key version');
  return value;
}

/** Vault/OpenBao Transit adapter using only pinned REST requests. */
export class VaultTransitKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId = 'vault-transit';
  private readonly ceiling: HardenedHttpsOptions;
  private readonly policy;

  public constructor(
    private readonly options: VaultTransitKeyProtectionProviderOptions,
  ) {
    const mount = canonicalPathSegment(options.mount);
    const kekId = canonicalPathSegment(options.kekId);
    const activeVersion =
      exactVaultVersion(options.activeKekVersion);
    if (
      options.knownKekVersions.length === 0 ||
      options.knownKekVersions.some(version =>
        exactVaultVersion(version) !== version) ||
      !options.knownKekVersions.includes(activeVersion)
    ) {
      invalid('known versions');
    }
    this.ceiling = {
      pinnedKmsEndpoint: options.pinnedKmsEndpoint,
      allowLoopbackDevelopment: options.allowLoopbackDevelopment,
      timeoutMs: options.timeoutMs ?? 5_000,
      maxResponseBytes: options.maxResponseBytes ?? 32_768,
      allowedPathPrefixes: [
        `/v1/${mount}/encrypt/`,
        `/v1/${mount}/decrypt/`,
        `/v1/${mount}/keys/`,
      ],
    };
    this.policy = Object.freeze({
      activeProviderId: this.providerId,
      allowedKekIds: new Set([kekId]),
      knownKekVersions: new Map([
        [kekId, new Set(options.knownKekVersions)],
      ]),
      approvedKekWrapAlgorithms: new Set<KekWrapAlgorithm>(['KMS-MANAGED']),
    });
    registerKeyProtectionPolicy(this, this.policy);
  }

  /** Encrypts a 32-byte DEK with the active exact Vault key version. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    try {
      try {
        assertCanonicalEnvelopeAad(input.context, input.canonicalAad);
        this.assertNotAborted(input.signal);
        if (input.plaintextDek.byteLength !== 32) {
          invalid('DEK length');
        }
      } catch (error) {
        await this.auditValidation(
          input.context,
          'aad_invalid',
        );
        throw error;
      }
      const token = await this.options.tokenProvider();
      const response = await requestHardenedJson({
        url: `${this.options.pinnedKmsEndpoint}/v1/${this.options.mount}/encrypt/${this.options.kekId}`,
        method: 'POST',
        headers: {
          'x-vault-token': token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          plaintext: Buffer.from(input.plaintextDek).toString('base64'),
          context: Buffer.from(input.canonicalAad).toString('base64'),
          key_version: Number(this.options.activeKekVersion),
        }),
        ceiling: this.ceiling,
        signal: input.signal,
      });
      const ciphertext = requiredResponseString(response, 'ciphertext');
      this.assertCiphertextVersion(
        ciphertext,
        this.options.activeKekVersion,
      );
      return Object.freeze({
        kekProvider: this.providerId,
        kekId: this.options.kekId,
        kekVersion: this.options.activeKekVersion,
        kekWrapAlgorithm: 'KMS-MANAGED',
        wrappedDek: encodeCanonicalBase64Url(
          Buffer.from(ciphertext, 'utf8'),
        ),
      });
    } finally {
      input.plaintextDek.fill(0);
    }
  }

  /** Decrypts with the exact historical version encoded in the reference. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    try {
      assertCanonicalEnvelopeAad(input.context, input.canonicalAad);
      validateWrappingMetadata(input.wrappedKey, this.policy);
      this.assertNotAborted(input.signal);
    } catch (error) {
      await this.auditValidation(
        input.context,
        'envelope_kek_invalid',
      );
      throw error;
    }
    const encoded = decodeCanonicalBase64Url(
      input.wrappedKey.wrappedDek,
      1,
      4096,
    );
    const ciphertext = Buffer.from(encoded).toString('utf8');
    this.assertCiphertextVersion(
      ciphertext,
      input.wrappedKey.kekVersion,
    );
    const token = await this.options.tokenProvider();
    let plaintext: Uint8Array | undefined;
    try {
      const response = await requestHardenedJson({
        url: `${this.options.pinnedKmsEndpoint}/v1/${this.options.mount}/decrypt/${input.wrappedKey.kekId}`,
        method: 'POST',
        headers: {
          'x-vault-token': token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ciphertext,
          context: Buffer.from(input.canonicalAad).toString('base64'),
        }),
        ceiling: this.ceiling,
        signal: input.signal,
      });
      plaintext = decodeProviderBase64(
        requiredResponseString(response, 'plaintext'),
      );
      if (plaintext.byteLength !== 32) invalid('DEK length');
      await this.options.auditLogSink.append(createAuditLogEntry({
        tenantRef: input.context.tenantId,
        eventId: randomUUID(),
        eventType: 'token.dek.unwrapped',
        occurredAt: this.options.clock.now().toISOString(),
        actor: {
          kind: 'service',
          servicePrincipalId: 'ai-crew-suite:token-broker',
        },
        payload: {
          purpose: input.context.purpose,
          connectionId: input.context.connectionId,
          providerInstanceId: input.context.providerInstanceId,
          generation: input.context.generation,
        },
      }));
      return plaintext;
    } catch {
      plaintext?.fill(0);
      throw new TypeError('TOKEN_BROKER_VAULT_UNWRAP_INVALID');
    } finally {
      encoded.fill(0);
    }
  }

  /** Rewraps historical ciphertext through exact unwrap and active wrap calls. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    try {
      validateWrappingMetadata(input.wrappedKey, this.policy);
    } catch (error) {
      await this.auditValidation(
        input.context,
        'envelope_kek_invalid',
      );
      throw error;
    }
    const plaintext = await this.unwrapKey({
      wrappedKey: input.wrappedKey,
      context: input.context,
      canonicalAad: input.canonicalAad,
      signal: input.signal,
    });
    try {
      if (
        input.targetKekVersion !== undefined &&
        input.targetKekVersion !== this.options.activeKekVersion
      ) {
        invalid('target version');
      }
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

  /** Resolves exact key health and current Vault version availability. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    if (input.kekId !== this.options.kekId) invalid('health key');
    const version = input.kekVersion ?? this.options.activeKekVersion;
    const token = await this.options.tokenProvider();
    const response = await requestHardenedJson({
      url: `${this.options.pinnedKmsEndpoint}/v1/${this.options.mount}/keys/${this.options.kekId}`,
      method: 'GET',
      headers: { 'x-vault-token': token },
      ceiling: this.ceiling,
      signal: input.signal,
    });
    const latest = requiredResponseNumber(response, 'latest_version');
    const minimum = requiredResponseNumber(response, 'min_decryption_version');
    const numericVersion = Number(version);
    if (
      !Number.isSafeInteger(numericVersion) ||
      numericVersion < 1
    ) {
      invalid('health version');
    }
    return Object.freeze({
      kekId: this.options.kekId,
      kekVersion: version,
      enabled: numericVersion <= latest && numericVersion >= minimum,
    });
  }

  private assertCiphertextVersion(
    ciphertext: string,
    version: string,
  ): void {
    const prefix = `vault:v${version}:`;
    if (!ciphertext.startsWith(prefix)) invalid('ciphertext version');
  }

  private assertNotAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
      throw new DOMException('KMS operation aborted', 'AbortError');
    }
  }

  private async auditValidation(
    context: UnwrapKeyInput['context'],
    diagnostic: BrokerInternalDiagnostic,
  ): Promise<void> {
    await appendKeyProtectionDiagnostic({
      auditLogSink: this.options.auditLogSink,
      clock: this.options.clock,
      tenantId: context.tenantId,
      connectionId: context.connectionId,
      providerInstanceId: context.providerInstanceId,
      generation: context.generation,
      diagnostic,
    });
  }
}
