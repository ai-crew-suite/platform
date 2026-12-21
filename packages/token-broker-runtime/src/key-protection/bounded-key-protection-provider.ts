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
import type {
  KeyHealth,
  KeyHealthRequest,
  KeyProtectionProvider,
  KeyReference,
  RewrapKeyInput,
  UnwrapKeyInput,
  WrapKeyInput,
} from '../contracts/key-protection.js';
import { SanitizedBrokerError } from '../failures.js';
import { inheritKeyProtectionPolicy } from './key-protection-policy.js';

interface QueueEntry {
  readonly start: () => void;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
}

/** Frozen concurrency and queue limits for one KMS provider composition. */
export interface BoundedKeyProtectionProviderOptions {
  readonly maxConcurrentKmsOps: number;
  readonly maxKmsQueueDepth: number;
}

/** Secret-free bounded-dispatch failure suitable for HTTP 503 mapping. */
export class KmsQueueSaturatedError extends SanitizedBrokerError {
  public readonly retryAfterSeconds = 1;

  public constructor() {
    super('KMS_QUEUE_SATURATED');
    this.name = 'KmsQueueSaturatedError';
  }
}

function aborted(): DOMException {
  return new DOMException('KMS operation aborted', 'AbortError');
}

/** Applies one FIFO concurrency and queue ceiling to every key operation. */
export class BoundedKeyProtectionProvider implements KeyProtectionProvider {
  public readonly providerId: string;
  private active = 0;
  private readonly queue: QueueEntry[] = [];

  public constructor(
    private readonly wrapped: KeyProtectionProvider,
    private readonly options: BoundedKeyProtectionProviderOptions,
  ) {
    if (
      !Number.isSafeInteger(options.maxConcurrentKmsOps) ||
      options.maxConcurrentKmsOps < 1 ||
      !Number.isSafeInteger(options.maxKmsQueueDepth) ||
      options.maxKmsQueueDepth < 0
    ) {
      throw new TypeError('TOKEN_BROKER_KMS_BOUND_INVALID');
    }
    this.providerId = wrapped.providerId;
    inheritKeyProtectionPolicy(this, wrapped);
  }

  /** Wraps with the shared bounded KMS operation permit. */
  public async wrapKey(input: WrapKeyInput): Promise<KeyReference> {
    return this.run(input.signal, () => this.wrapped.wrapKey(input));
  }

  /** Unwraps with the shared bounded KMS operation permit. */
  public async unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array> {
    return this.run(input.signal, () => this.wrapped.unwrapKey(input));
  }

  /** Rewraps with the shared bounded KMS operation permit. */
  public async rewrapKey(input: RewrapKeyInput): Promise<KeyReference> {
    return this.run(input.signal, () => this.wrapped.rewrapKey(input));
  }

  /** Probes key health with the shared bounded KMS operation permit. */
  public async getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth> {
    return this.run(input.signal, () => this.wrapped.getKeyHealth(input));
  }

  private run<T>(
    signal: AbortSignal | undefined,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(aborted());
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active += 1;
        void (async () => {
          try {
            if (signal?.aborted) {
              reject(aborted());
              return;
            }
            resolve(await operation());
          } catch (error) {
            reject(error);
          } finally {
            this.active -= 1;
            this.drain();
          }
        })();
      };
      if (this.active < this.options.maxConcurrentKmsOps) {
        start();
        return;
      }
      if (this.queue.length >= this.options.maxKmsQueueDepth) {
        reject(new KmsQueueSaturatedError());
        return;
      }
      let entry: QueueEntry;
      const onAbort = () => {
        const index = this.queue.indexOf(entry);
        if (index >= 0) {
          this.queue.splice(index, 1);
        }
        reject(aborted());
      };
      entry = {
        start,
        signal,
        onAbort,
      };
      this.queue.push(entry);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private drain(): void {
    while (
      this.active < this.options.maxConcurrentKmsOps &&
      this.queue.length > 0
    ) {
      const entry = this.queue.shift();
      if (entry === undefined) return;
      if (entry.onAbort !== undefined && entry.signal !== undefined) {
        entry.signal.removeEventListener('abort', entry.onAbort);
      }
      if (entry.signal?.aborted) continue;
      entry.start();
    }
  }
}
