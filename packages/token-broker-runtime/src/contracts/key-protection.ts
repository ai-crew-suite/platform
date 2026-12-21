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
import type { KekWrapAlgorithm } from '../credential-envelope.js';

/** Exact authenticated context for broker DEK generation and unwrapping. */
export interface KeyContext {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly principalKind: 'user' | 'service';
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly purpose:
    | 'provider-credential'
    | 'workflow-payload'
    | 'checkpoint'
    | 'oauth-pkce-verifier';
  readonly generation: number;
}

/** Exact historical identity and ciphertext for one wrapped data-encryption key. */
export interface KeyReference {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly kekProvider: string;
  readonly kekWrapAlgorithm: KekWrapAlgorithm;
  readonly wrappedDek: string;
}

/** Inputs for wrapping a caller-owned 32-byte data-encryption key. */
export interface WrapKeyInput {
  readonly plaintextDek: Uint8Array;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

/** Inputs for exact historical DEK unwrapping. */
export interface UnwrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

/** Inputs for historical unwrap followed by wrapping under the active KEK. */
export interface RewrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly targetKekVersion?: string;
  readonly signal?: AbortSignal;
}

/** Exact historical or active KEK health query. */
export interface KeyHealthRequest {
  readonly kekId: string;
  readonly kekVersion?: string;
  readonly signal?: AbortSignal;
}

/** Secret-free KEK availability and deletion-window result. */
export interface KeyHealth {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly enabled: boolean;
  readonly scheduledDeletionAtUtc?: string;
  readonly deletionWindowEndsAtUtc?: string;
}

/** Fixed broker envelope-key protection port. */
export interface KeyProtectionProvider {
  readonly providerId: string;
  wrapKey(input: WrapKeyInput): Promise<KeyReference>;
  unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array>;
  rewrapKey(input: RewrapKeyInput): Promise<KeyReference>;
  getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth>;
}
