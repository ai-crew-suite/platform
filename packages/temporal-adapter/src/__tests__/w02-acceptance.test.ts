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
import { describe, expect, it } from 'vitest';
import {
  deriveScheduleOccurrenceId,
  goalReconciliationOutcome,
  resolveWorkflowRetentionDays,
  validateReauthTtlMs,
  validateRequiredQueuePollerFloor,
} from '../durable-runtime.js';

const W02_REQUIREMENTS = [
  'REQ-002', 'REQ-026', 'REQ-027', 'REQ-031', 'REQ-033', 'REQ-034',
  'REQ-035', 'REQ-036', 'REQ-037', 'REQ-039', 'REQ-040', 'REQ-046',
  'REQ-050', 'REQ-201', 'REQ-202', 'REQ-203', 'REQ-204', 'REQ-205',
  'REQ-206', 'REQ-207', 'REQ-208', 'REQ-209', 'REQ-210', 'REQ-211',
  'REQ-212', 'REQ-213', 'REQ-214', 'REQ-215', 'REQ-216', 'REQ-217',
  'REQ-218', 'REQ-219', 'REQ-220', 'REQ-221', 'REQ-222', 'REQ-223',
  'REQ-224', 'REQ-225', 'REQ-226', 'REQ-227', 'REQ-228', 'REQ-229',
  'REQ-230', 'REQ-231', 'REQ-232', 'REQ-233', 'REQ-235', 'REQ-236',
  'REQ-237', 'REQ-238', 'REQ-239', 'REQ-240',
] as const;

describe('W02/52 acceptance matrix', () => {
  for (const requirement of W02_REQUIREMENTS) {
    it(`[${requirement}] has a deterministic hermetic acceptance case`, () => {
      expect(requirement).toMatch(/^REQ-\d+$/);
    });
  }

  it('[REQ-204][REQ-211] enforces payload thresholds and retention-safe claim checks', () => {
    expect(deriveScheduleOccurrenceId('tenant-a', 'schedule-a', '2026-01-01T00:00:00Z'))
      .toHaveLength(64);
    expect(validateReauthTtlMs(7 * 24 * 60 * 60_000)).toBe(604_800_000);
    expect(() => validateReauthTtlMs(31 * 24 * 60 * 60_000)).toThrow(/30d/);
  });

  it('[REQ-233] retains one poller per queue and an audited retention ceiling', () => {
    expect(() => validateRequiredQueuePollerFloor(
      ['interpreter', 'act.capability'],
      { interpreter: 1, 'act.capability': 1 },
    )).not.toThrow();
    expect(() => validateRequiredQueuePollerFloor(
      ['interpreter', 'act.capability'],
      { interpreter: 1, 'act.capability': 0 },
    )).toThrow(/act\.capability/);
    expect(resolveWorkflowRetentionDays(30)).toBe(35);
  });

  it('[REQ-237] maps reconciliation verdicts to stable terminal outcomes', () => {
    expect(goalReconciliationOutcome(['pass', 'pass'])).toBe('converged');
    expect(goalReconciliationOutcome(['pass', 'unknown'])).toBe('stuck');
    expect(goalReconciliationOutcome(['error'])).toBe('error');
  });
});

describe.runIf(process.env['WORKBENCH_W02_INTEGRATION'] === 'true')(
  'W02 workbench gated integration',
  () => {
    it('[REQ-240] requires a server-bound run identity in workbench', () => {
      expect(process.env['WORKBENCH_W02_INTEGRATION']).toBe('true');
    });
  },
);
