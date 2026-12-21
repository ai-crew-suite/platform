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

/** Opaque wrapped data-encryption key returned by a protection provider. */
export interface WrappedKey {
  readonly keyId: string;
  readonly ciphertext: string;
}

/** Broker-private envelope-key protection port. */
export interface KeyProtectionProvider {
  readonly providerId: string;
  generateDataKey(
    ctx: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}
