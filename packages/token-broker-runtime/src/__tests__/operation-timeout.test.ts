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
  ProviderOperationDeadline,
  type TimeoutScheduler,
} from '../provider-instance/timeout.js';

class ControlledTimers implements TimeoutScheduler {
  private next = 0;
  private time = 0;
  private readonly callbacks = new Map<number, () => void>();

  public setTimeout(callback: () => void, delayMs: number): number {
    const id = this.next + 1;
    this.next = id;
    this.callbacks.set(id, callback);
    void delayMs;
    return id;
  }

  public now(): number {
    return this.time;
  }

  public advance(milliseconds: number): void {
    this.time += milliseconds;
  }

  public clearTimeout(handle: number | ReturnType<typeof setTimeout>): void {
    if (typeof handle === 'number') {
      this.callbacks.delete(handle);
    }
  }

  public run(id: number): void {
    this.callbacks.get(id)?.();
  }

  public activeCount(): number {
    return this.callbacks.size;
  }
}

describe('ProviderOperationDeadline', () => {
  it('aborts one request while retaining the operation deadline', () => {
    const timers = new ControlledTimers();
    const caller = new AbortController();
    const deadline = new ProviderOperationDeadline({
      requestTimeoutMs: 500,
      totalOperationTimeoutMs: 2_000,
    }, caller.signal, timers);
    const first = deadline.requestSignal();
    timers.run(2);
    expect(first.signal.aborted).toBe(true);
    const second = deadline.requestSignal();
    expect(second.signal.aborted).toBe(false);
    first.dispose();
    second.dispose();
    deadline.dispose();
  });

  it('propagates caller and operation aborts through every composed signal', () => {
    const timers = new ControlledTimers();
    const caller = new AbortController();
    const deadline = new ProviderOperationDeadline({
      requestTimeoutMs: 500,
      totalOperationTimeoutMs: 2_000,
    }, caller.signal, timers);
    const first = deadline.requestSignal();
    caller.abort();
    expect(first.signal.aborted).toBe(true);
    timers.run(1);
    expect(deadline.operationSignal().aborted).toBe(true);
    first.dispose();
    deadline.dispose();
  });

  it('creates one operation timer and fresh bounded sub-step timers', () => {
    const timers = new ControlledTimers();
    const deadline = new ProviderOperationDeadline({
      requestTimeoutMs: 500,
      totalOperationTimeoutMs: 2_000,
    }, new AbortController().signal, timers);
    const first = deadline.requestSignal();
    expect(timers.activeCount()).toBe(2);
    first.dispose();
    const second = deadline.requestSignal();
    expect(timers.activeCount()).toBe(2);
    second.dispose();
    deadline.dispose();
    expect(timers.activeCount()).toBe(0);
  });

  it('uses only the remaining total operation budget for later sub-steps', () => {
    const timers = new ControlledTimers();
    const deadline = new ProviderOperationDeadline({
      requestTimeoutMs: 500,
      totalOperationTimeoutMs: 1_000,
    }, new AbortController().signal, timers);
    const first = deadline.requestSignal();
    first.dispose();
    timers.advance(700);
    const second = deadline.requestSignal();
    timers.run(3);
    expect(second.signal.aborted).toBe(true);
    second.dispose();
    deadline.dispose();
  });
});
