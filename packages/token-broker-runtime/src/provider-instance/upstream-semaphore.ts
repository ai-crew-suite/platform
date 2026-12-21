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
const inspectCustom = Symbol.for('nodejs.util.inspect.custom');

/** A released-once permit held by one upstream provider operation. */
export interface UpstreamRequestPermit {
  release(): void;
}

/** Sanitized fail-fast concurrency diagnostic. */
export class UpstreamConcurrencyLimitedError extends Error {
  public readonly code = 'UPSTREAM_CONCURRENCY_LIMITED';
  public readonly retryAfterSeconds = 1;

  public constructor() {
    super('UPSTREAM_CONCURRENCY_LIMITED');
    this.name = 'UpstreamConcurrencyLimitedError';
  }

  /** Serializes only the closed retry metadata. */
  public toJSON(): { readonly code: string; readonly retryAfterSeconds: number } {
    return {
      code: this.code,
      retryAfterSeconds: this.retryAfterSeconds,
    };
  }

  /** Prevents diagnostic object inspection from exposing provider state. */
  public [inspectCustom](): string {
    return this.code;
  }
}

/** Per-provider-instance, fail-fast upstream request semaphore. */
export class UpstreamRequestSemaphore {
  private readonly inFlight = new Map<string, number>();

  /** Acquires immediately or throws without queueing a promise. */
  public tryAcquire(
    providerInstanceId: string,
    maximum: number,
  ): UpstreamRequestPermit {
    const current = this.inFlight.get(providerInstanceId) ?? 0;
    if (current >= maximum) {
      throw new UpstreamConcurrencyLimitedError();
    }
    this.inFlight.set(providerInstanceId, current + 1);
    let released = false;
    return Object.freeze({
      release: () => {
        if (released) {
          return;
        }
        released = true;
        const next = (this.inFlight.get(providerInstanceId) ?? 1) - 1;
        if (next === 0) {
          this.inFlight.delete(providerInstanceId);
        } else {
          this.inFlight.set(providerInstanceId, next);
        }
      },
    });
  }

  /** Runs a provider operation under one fail-fast permit. */
  public async run<T>(
    providerInstanceId: string,
    maximum: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    const permit = this.tryAcquire(providerInstanceId, maximum);
    try {
      return await operation();
    } finally {
      permit.release();
    }
  }
}
