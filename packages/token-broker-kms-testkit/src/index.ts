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
import { describe, expect, it } from 'vitest';
import {
  encodeCanonicalEnvelopeAad,
  type KeyContext,
  type KeyProtectionProvider,
  type KeyReference,
} from '@ai-crew-suite/token-broker-runtime';

/** Observable provider transport counters required by the conformance suite. */
export interface ProviderCallCounters {
  readonly wrap: () => number;
  readonly unwrap: () => number;
  readonly rewrap: () => number;
  readonly health: () => number;
}

/** One credential-free provider fixture and its exact historical references. */
export interface ProviderHarness {
  readonly provider: KeyProtectionProvider;
  readonly context: KeyContext;
  readonly historicalVersion: string;
  readonly counters: ProviderCallCounters;
  readonly seedHistoricalKey: (
    plaintextDek: Uint8Array,
  ) => Promise<KeyReference>;
}

/** Supplies fresh state for each independently executed conformance case. */
export type ProviderHarnessFactory = () => Promise<ProviderHarness>;

function tamperedContext(
  context: KeyContext,
  field: keyof KeyContext,
): KeyContext {
  if (field === 'generation') {
    return { ...context, generation: context.generation + 1 };
  }
  if (field === 'principalKind') {
    return {
      ...context,
      principalKind:
        context.principalKind === 'user' ? 'service' : 'user',
    };
  }
  if (field === 'purpose') {
    return {
      ...context,
      purpose: context.purpose === 'checkpoint'
        ? 'provider-credential'
        : 'checkpoint',
    };
  }
  return { ...context, [field]: `${context[field]}-tampered` };
}

/** Runs the shared P4 provider conformance matrix for one adapter. */
export function runKeyProtectionConformanceSuite(
  providerName: string,
  factory: ProviderHarnessFactory,
): void {
  describe(`${providerName} key-protection conformance`, () => {
    it('round-trips exact canonical AAD bytes and zeroes wrap input', async () => {
      const harness = await factory();
      const aad = encodeCanonicalEnvelopeAad(harness.context);
      const plaintext = new Uint8Array(32).fill(17);
      const wrapsBefore = harness.counters.wrap();
      const wrapped = await harness.provider.wrapKey({
        plaintextDek: plaintext,
        context: harness.context,
        canonicalAad: aad,
      });
      expect(harness.counters.wrap()).toBeGreaterThan(wrapsBefore);
      expect(plaintext.every(byte => byte === 0)).toBe(true);
      const unwrapsBefore = harness.counters.unwrap();
      const recovered = await harness.provider.unwrapKey({
        wrappedKey: wrapped,
        context: harness.context,
        canonicalAad: aad,
      });
      expect(harness.counters.unwrap()).toBeGreaterThan(unwrapsBefore);
      expect(new Uint8Array(recovered)).toEqual(
        new Uint8Array(32).fill(17),
      );
      recovered.fill(0);
    });

    it('uses fresh wrapped ciphertext and DEK randomness for consecutive wraps', async () => {
      const harness = await factory();
      const aad = encodeCanonicalEnvelopeAad(harness.context);
      const firstDek = new Uint8Array(32).fill(17);
      const secondDek = new Uint8Array(32).fill(19);
      const first = await harness.provider.wrapKey({
        plaintextDek: firstDek,
        context: harness.context,
        canonicalAad: aad,
      });
      const second = await harness.provider.wrapKey({
        plaintextDek: secondDek,
        context: harness.context,
        canonicalAad: aad,
      });
      expect(first.wrappedDek).not.toBe(second.wrappedDek);
      expect(firstDek.every(byte => byte === 0)).toBe(true);
      expect(secondDek.every(byte => byte === 0)).toBe(true);
    });

    it.each([
      'tenantId',
      'connectionId',
      'principalKind',
      'principalId',
      'providerInstanceId',
      'purpose',
      'generation',
    ] satisfies readonly (keyof KeyContext)[])(
      'rejects tampering of canonical AAD field %s before transport',
      async field => {
        const harness = await factory();
        const aad = encodeCanonicalEnvelopeAad(harness.context);
        const wrapped = await harness.seedHistoricalKey(
          new Uint8Array(32).fill(23),
        );
        const before = harness.counters.unwrap();
        await expect(harness.provider.unwrapKey({
          wrappedKey: wrapped,
          context: tamperedContext(harness.context, field),
          canonicalAad: aad,
        })).rejects.toThrow();
        expect(harness.counters.unwrap()).toBe(before);
      },
    );

    it('uses exact historical wrapping metadata and preserves AAD on rewrap', async () => {
      const harness = await factory();
      const aad = encodeCanonicalEnvelopeAad(harness.context);
      const historical = await harness.seedHistoricalKey(
        new Uint8Array(32).fill(29),
      );
      expect(historical.kekVersion).toBe(harness.historicalVersion);
      const rewrapped = await harness.provider.rewrapKey({
        wrappedKey: historical,
        context: harness.context,
        canonicalAad: aad,
      });
      const recovered = await harness.provider.unwrapKey({
        wrappedKey: rewrapped,
        context: harness.context,
        canonicalAad: aad,
      });
      expect(new Uint8Array(recovered)).toEqual(
        new Uint8Array(32).fill(29),
      );
      recovered.fill(0);
    });

    it('does not dispatch already-aborted operations', async () => {
      const harness = await factory();
      const aad = encodeCanonicalEnvelopeAad(harness.context);
      const controller = new AbortController();
      controller.abort();
      const before = harness.counters.wrap();
      await expect(harness.provider.wrapKey({
        plaintextDek: new Uint8Array(32),
        context: harness.context,
        canonicalAad: aad,
        signal: controller.signal,
      })).rejects.toMatchObject({ name: 'AbortError' });
      expect(harness.counters.wrap()).toBe(before);
    });
  });
}
