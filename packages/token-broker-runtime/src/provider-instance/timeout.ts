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
import type { ProviderInstanceTimeoutConfig } from './config.js';

type TimeoutHandle = number | ReturnType<typeof setTimeout>;

/** Timer injection seam for deterministic timeout tests. */
export interface TimeoutScheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): TimeoutHandle;
  clearTimeout(handle: TimeoutHandle): void;
}

const defaultScheduler: TimeoutScheduler = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle),
};

/** One operation deadline that is never restarted for later sub-steps. */
export class ProviderOperationDeadline {
  private readonly startedAt: number;
  private readonly controller = new AbortController();
  private readonly callerSignal: AbortSignal;
  private readonly requestTimeoutMs: number;
  private readonly totalOperationTimeoutMs: number;
  private readonly scheduler: TimeoutScheduler;
  private readonly operationHandle: TimeoutHandle;

  public constructor(
    timeout: ProviderInstanceTimeoutConfig,
    callerSignal: AbortSignal,
    scheduler: TimeoutScheduler = defaultScheduler,
  ) {
    this.callerSignal = callerSignal;
    this.requestTimeoutMs = timeout.requestTimeoutMs;
    this.totalOperationTimeoutMs = timeout.totalOperationTimeoutMs;
    this.scheduler = scheduler;
    this.startedAt = scheduler.now();
    this.operationHandle = scheduler.setTimeout(
      () => this.controller.abort('PROVIDER_OPERATION_TIMEOUT'),
      timeout.totalOperationTimeoutMs,
    );
  }

  /** Returns the one operation signal combined with the caller signal. */
  public operationSignal(): AbortSignal {
    return AbortSignal.any([this.controller.signal, this.callerSignal]);
  }

  /** Composes a new per-request signal into the remaining operation budget. */
  public requestSignal(): {
    readonly signal: AbortSignal;
    readonly dispose: () => void;
  } {
    const remaining = Math.max(
      0,
      this.totalOperationTimeoutMs -
        (this.scheduler.now() - this.startedAt),
    );
    const requestController = new AbortController();
    const handle = this.scheduler.setTimeout(
      () => requestController.abort('PROVIDER_REQUEST_TIMEOUT'),
      Math.min(this.requestTimeoutMs, remaining),
    );
    return {
      signal: AbortSignal.any([
        this.controller.signal,
        requestController.signal,
        this.callerSignal,
      ]),
      dispose: () => this.scheduler.clearTimeout(handle),
    };
  }

  /** Releases the operation timer after all sub-steps complete. */
  public dispose(): void {
    this.scheduler.clearTimeout(this.operationHandle);
  }
}
