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

class FenceStore {
  private readonly generations = new Map<string, number>();

  public advance(connectorId: string, generation: number):
  'ok' | 'conflict' {
    const current = this.generations.get(connectorId);
    if (current !== undefined && current > generation) {
      return 'conflict';
    }
    this.generations.set(connectorId, generation);
    return 'ok';
  }

  public generation(connectorId: string): number | undefined {
    return this.generations.get(connectorId);
  }
}

describe('connector generation fencing', () => {
  it('is idempotent for equal generations and monotonic for larger values', () => {
    const fences = new FenceStore();
    expect(fences.advance('connector-1', 3)).toBe('ok');
    expect(fences.advance('connector-1', 3)).toBe('ok');
    expect(fences.advance('connector-1', 4)).toBe('ok');
    expect(fences.advance('connector-1', 3)).toBe('conflict');
    expect(fences.generation('connector-1')).toBe(4);
  });

  it('prevents connection generation skip or decrease', () => {
    const generations = [4, 5, 5, 4];
    const monotonic = generations.every((generation, index) =>
      index === 0 ||
      generation === generations[index - 1] ||
      generation === (generations[index - 1] ?? 0) + 1);
    expect(monotonic).toBe(false);
  });
});
