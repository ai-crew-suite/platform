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
import type {
  KeyContext,
  KeyHealth,
  KeyHealthRequest,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '../../contracts/key-protection.js';
import {
  BoundedKeyProtectionProvider,
  KmsQueueSaturatedError,
} from '../bounded-key-protection-provider.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolveValue: ((value: T) => void) | undefined;
  let rejectValue: ((error: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  return {
    promise,
    resolve: value => {
      if (resolveValue === undefined) {
        throw new Error('Deferred resolver unavailable');
      }
      resolveValue(value);
    },
    reject: error => {
      if (rejectValue === undefined) {
        throw new Error('Deferred rejecter unavailable');
      }
      rejectValue(error);
    },
  };
}

const reference: KeyReference = {
  kekId: 'kek-1',
  kekVersion: 'v1',
  kekProvider: 'bounded-test',
  kekWrapAlgorithm: 'KMS-MANAGED',
  wrappedDek: 'AQ',
};

class GatedProvider implements KeyProtectionProvider {
  public readonly providerId = 'bounded-test';
  public readonly starts: string[] = [];
  public readonly gates: Deferred<KeyReference>[] = [];

  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    void input;
    return this.start('wrap');
  }

  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    void input;
    await this.start('unwrap');
    return new Uint8Array(32);
  }

  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    void input;
    return this.start('rewrap');
  }

  public async getKeyHealth(_input: KeyHealthRequest): Promise<KeyHealth> {
    await this.start('health');
    return {
      kekId: 'kek-1',
      kekVersion: 'v1',
      enabled: true,
    };
  }

  private async start(name: string): Promise<KeyReference> {
    this.starts.push(name);
    const gate = deferred<KeyReference>();
    this.gates.push(gate);
    return gate.promise;
  }
}

function waitForMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

describe('BoundedKeyProtectionProvider', () => {
  it('admits the exact active and queue bounds, rejects overflow, and evicts aborts', async () => {
    const raw = new GatedProvider();
    const provider = new BoundedKeyProtectionProvider(raw, {
      maxConcurrentKmsOps: 1,
      maxKmsQueueDepth: 1,
    });
    const active = provider.wrapKey({
      plaintextDek: new Uint8Array(32),
      context: {
        tenantId: 'tenant-a',
        connectionId: 'connection-1',
        principalKind: 'user',
        principalId: 'user:alice',
        providerInstanceId: 'provider-1',
        purpose: 'provider-credential',
        generation: 1,
      },
      canonicalAad: new Uint8Array(),
    });
    const controller = new AbortController();
    const queued = provider.rewrapKey({
      wrappedKey: reference,
      context: {
        tenantId: 'tenant-a',
        connectionId: 'connection-1',
        principalKind: 'user',
        principalId: 'user:alice',
        providerInstanceId: 'provider-1',
        purpose: 'provider-credential',
        generation: 1,
      },
      canonicalAad: new Uint8Array(),
      signal: controller.signal,
    });
    await expect(provider.getKeyHealth({
      kekId: 'kek-1',
    })).rejects.toBeInstanceOf(KmsQueueSaturatedError);
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(raw.starts).toEqual(['wrap']);
    raw.gates[0]?.resolve(reference);
    await active;
    await waitForMicrotasks();
    expect(raw.starts).toEqual(['wrap']);
  });

  it('shares one FIFO limiter across all four methods', async () => {
    const raw = new GatedProvider();
    const provider = new BoundedKeyProtectionProvider(raw, {
      maxConcurrentKmsOps: 1,
      maxKmsQueueDepth: 3,
    });
    const context: KeyContext = {
      tenantId: 'tenant-a',
      connectionId: 'connection-1',
      principalKind: 'user',
      principalId: 'user:alice',
      providerInstanceId: 'provider-1',
      purpose: 'provider-credential',
      generation: 1,
    };
    const wrap = provider.wrapKey({
      plaintextDek: new Uint8Array(32),
      context,
      canonicalAad: new Uint8Array(),
    });
    const unwrap = provider.unwrapKey({
      wrappedKey: reference,
      context,
      canonicalAad: new Uint8Array(),
    });
    const health = provider.getKeyHealth({ kekId: 'kek-1' });
    const rewrap = provider.rewrapKey({
      wrappedKey: reference,
      context,
      canonicalAad: new Uint8Array(),
    });
    expect(raw.starts).toEqual(['wrap']);
    raw.gates[0]?.resolve(reference);
    await wrap;
    await waitForMicrotasks();
    expect(raw.starts).toEqual(['wrap', 'unwrap']);
    raw.gates[1]?.resolve(reference);
    await unwrap;
    await waitForMicrotasks();
    expect(raw.starts).toEqual(['wrap', 'unwrap', 'health']);
    raw.gates[2]?.resolve(reference);
    await health;
    await waitForMicrotasks();
    expect(raw.starts).toEqual(['wrap', 'unwrap', 'health', 'rewrap']);
    raw.gates[3]?.resolve(reference);
    await rewrap;
  });

  it('releases its permit after provider failure', async () => {
    const raw = new GatedProvider();
    const provider = new BoundedKeyProtectionProvider(raw, {
      maxConcurrentKmsOps: 1,
      maxKmsQueueDepth: 1,
    });
    const context: KeyContext = {
      tenantId: 'tenant-a',
      connectionId: 'connection-1',
      principalKind: 'user',
      principalId: 'user:alice',
      providerInstanceId: 'provider-1',
      purpose: 'provider-credential',
      generation: 1,
    };
    const failed = provider.wrapKey({
      plaintextDek: new Uint8Array(32),
      context,
      canonicalAad: new Uint8Array(),
    });
    const queued = provider.getKeyHealth({ kekId: 'kek-1' });
    raw.gates[0]?.reject(new Error('provider failure'));
    await expect(failed).rejects.toThrow('provider failure');
    await waitForMicrotasks();
    expect(raw.starts).toEqual(['wrap', 'health']);
    raw.gates[1]?.resolve(reference);
    await queued;
  });
});
