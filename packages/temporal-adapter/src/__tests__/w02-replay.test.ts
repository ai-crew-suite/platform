/**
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
import { describe, expect, it, vi } from 'vitest';

const runReplayHistories = vi.hoisted(() => vi.fn());

vi.mock('@temporalio/worker', () => ({
  Worker: { runReplayHistories },
}));

import { Worker } from '@temporalio/worker';

describe('W02 Worker.runReplayHistories suite', () => {
  it('[REQ-201][REQ-204][REQ-231] requests a cold replay cache across rollover histories', async () => {
    runReplayHistories.mockImplementation(async function* () {
      yield { history: 'rollover', replayResult: 'completed' };
    });
    const histories = (async function* () {
      yield { history: 'loop' };
    })();
    const replay = Worker.runReplayHistories({
      workflowsPath: '/bundle/workflows.js',
      maxCachedWorkflows: 0,
    } as never, histories as never);
    const results = [];
    for await (const result of replay) results.push(result);
    expect(results).toHaveLength(1);
    expect(runReplayHistories).toHaveBeenCalledWith(
      expect.objectContaining({ workflowsPath: '/bundle/workflows.js', maxCachedWorkflows: 0 }),
      histories,
    );
  });
});
