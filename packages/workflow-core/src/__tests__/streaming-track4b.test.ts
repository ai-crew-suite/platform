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
  StreamingStepFailure,
  createStreamingStepDeclaration,
  executeStreamingStep,
  replayStreamingChunks,
} from '../index.js';

describe('Track 4B streaming delivery', () => {
  it('uses monotonic attempt cursors and bounds replay retention', async () => {
    const snapshots: number[][] = [];
    const declaration = createStreamingStepDeclaration(
      'stream:run',
      { type: 'object' },
      { replayRetentionCeiling: 2 },
    );
    const result = await executeStreamingStep(
      { count: 1 },
      async (state, stream) => {
        for (const value of ['one', 'two', 'three']) {
          await stream.emit(value);
          snapshots.push(stream.snapshot().chunks.map(chunk => chunk.cursor.seq));
        }
        return { count: state.count + 1 };
      },
      {
        attempt: 7,
        stepId: 'run',
        declaration,
        validateFinal: value => value as { count: number },
      },
    );

    expect(result).toEqual({ final: { count: 2 }, attempt: 7, emitted: 3 });
    expect(snapshots).toEqual([[1], [1, 2], [2, 3]]);
    expect(replayStreamingChunks({
      attempt: 7,
      nextSeq: 4,
      chunks: [
        { cursor: { attempt: 7, seq: 2 }, delta: 'two', incomplete: true },
        { cursor: { attempt: 7, seq: 3 }, delta: 'three', incomplete: true },
      ],
    }, 'run:stream:7:2', { runId: 'run', stepId: 'stream' })
      .map(chunk => chunk.cursor.seq)).toEqual([3]);
    expect(() => replayStreamingChunks({
      attempt: 7,
      nextSeq: 4,
      chunks: [{
        cursor: { attempt: 7, seq: 3 },
        delta: 'three',
        incomplete: true,
      }],
    }, 'run:stream:7:1')).toThrow('outside retention');
  });

  it('cancels cooperatively and applies discard versus incomplete retention', async () => {
    const controller = new AbortController();
    controller.abort();
    const discarded = createStreamingStepDeclaration(
      'stream:cancelled',
      { type: 'object' },
    );
    await expect(executeStreamingStep(
      {},
      (_state, stream) => {
        stream.throwIfCancelled();
        return {};
      },
      {
        attempt: 1,
        stepId: 'cancelled',
        declaration: discarded,
        signal: controller.signal,
        validateFinal: value => value as Record<string, never>,
      },
    )).rejects.toMatchObject({
      name: 'StreamingStepFailure',
      partialOutput: undefined,
    });

    const exposed = createStreamingStepDeclaration(
      'stream:failed',
      { type: 'object' },
      { partialOnFailure: 'expose-incomplete' },
    );
    try {
      await executeStreamingStep(
        {},
        async (_state, stream) => {
          await stream.emit('partial');
          throw new Error('failed');
        },
        {
          attempt: 2,
          stepId: 'failed',
          declaration: exposed,
          validateFinal: value => value as Record<string, never>,
        },
      );
      throw new Error('Expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(StreamingStepFailure);
      expect((error as StreamingStepFailure).partialOutput).toEqual([{
        cursor: { attempt: 2, seq: 1 },
        delta: 'partial',
        incomplete: true,
      }]);
    }
  });
});
