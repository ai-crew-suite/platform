/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { describe, expect, it } from 'vitest';
import { rejectPrototypeKeys } from '../public-routes.js';

describe('rejectPrototypeKeys', () => {
  it('rejects nested own prototype-pollution keys', () => {
    expect(() => rejectPrototypeKeys({
      input: JSON.parse('{"safe":true,"__proto__":{"polluted":true}}'),
    })).toThrow('Prototype key rejected');
  });

  it('allows ordinary nested JSON', () => {
    expect(() => rejectPrototypeKeys({
      input: { safe: true, nested: { value: 'ok' } },
    })).not.toThrow();
  });
});
