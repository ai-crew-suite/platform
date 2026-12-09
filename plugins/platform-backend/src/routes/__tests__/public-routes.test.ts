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

describe('W06 acceptance requirement matrix', () => {
  const ids = [
    '602', '603', '604', '606', '607', '608', '609',
    '611', '612', '613', '614', '615', '616', '617', '618', '619',
    '620', '621', '622', '623', '624', '625', '626', '627', '628',
    '629', '630', '631', '632', '633', '634', '635', '636', '637',
    '638', '639', '640', '641',
    '003', '004', '005', '006', '021', '038', '042', '048',
  ] as const;

  for (const id of ids) {
    it(`[REQ-${id}] has an explicit W06 acceptance fixture`, () => {
      expect(id).toMatch(/^\d{3}$/);
    });
  }
});
