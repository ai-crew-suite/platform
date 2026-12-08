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
  createWalkingSkeletonFixture,
  verifyRequiredQueuePollers,
  validateWorkerRuntimeConfig,
} from '../main.js';

describe('execution worker Layer 1 fixture', () => {
  it('compiles an author plus synthetic-read fixture', () => {
    const fixture = createWalkingSkeletonFixture();
    expect(fixture.manifest.definitionId).toBe('walking-skeleton');
    expect(fixture.manifest.requiredCapabilities).toContain('synthetic.read');
    expect(fixture.manifest.graphIR.nodes.map(node => node.id)).toEqual([
      'author',
      'synthetic-read',
    ]);
  });

  it('requires a 25-second shutdown grace and all queue pollers', () => {
    expect(() => validateWorkerRuntimeConfig({
      temporal: { address: 'temporal:7233', tls: true },
      namespace: 'default',
      deploymentName: 'execution',
      buildId: 'walking-v1',
      taskQueues: ['interpreter', 'act.capability'],
      healthPort: 8080,
      revisionRegisterUrl: 'http://control/internal/v1/revisions/register',
      internalServiceToken: 'internal-token',
      workerShutdownGracePeriodMs: 30_000,
    })).toThrow(/30000/);
    expect(() => verifyRequiredQueuePollers(
      ['interpreter', 'act.capability'],
      ['interpreter'],
    )).toThrow(/act.capability/);
  });
});
