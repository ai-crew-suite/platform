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
  UpstreamConcurrencyLimitedError,
  UpstreamRequestSemaphore,
} from '../provider-instance/upstream-semaphore.js';

describe('UpstreamRequestSemaphore', () => {
  it('fails immediately at the instance ceiling and recovers after release', () => {
    const semaphore = new UpstreamRequestSemaphore();
    const first = semaphore.tryAcquire('provider-a', 2);
    const second = semaphore.tryAcquire('provider-a', 2);
    expect(() => semaphore.tryAcquire('provider-a', 2)).toThrow(
      UpstreamConcurrencyLimitedError,
    );
    first.release();
    expect(() => semaphore.tryAcquire('provider-a', 2)).not.toThrow();
    second.release();
  });

  it('keeps independent instance capacity', () => {
    const semaphore = new UpstreamRequestSemaphore();
    const permit = semaphore.tryAcquire('provider-a', 1);
    expect(() => semaphore.tryAcquire('provider-b', 1)).not.toThrow();
    permit.release();
  });

  it('never invokes a provider operation for a rejected permit', async () => {
    const semaphore = new UpstreamRequestSemaphore();
    const permit = semaphore.tryAcquire('provider-a', 1);
    let calls = 0;
    await expect(semaphore.run(
      'provider-a',
      1,
      async () => {
        calls += 1;
      },
    )).rejects.toMatchObject({
      code: 'UPSTREAM_CONCURRENCY_LIMITED',
      retryAfterSeconds: 1,
    });
    expect(calls).toBe(0);
    permit.release();
  });
});
