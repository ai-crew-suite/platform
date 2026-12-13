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
import { validateTemporalConnectionConfig } from '../connection.js';
import { deriveWorkflowId } from '../client.js';
import { createStepActivity } from '../activities/step-activity.js';
import {
  DEFAULT_NODE_ACTIVITY_PROFILES,
  validateNodeActivityProfiles,
} from '../activities/profile.js';
import type { ExecuteStepActivityInput } from '../workflow/interpreter.js';

describe('Layer 1 Temporal adapter', () => {
  it('[REQ-219] freezes validated Activity profiles and rejects heartbeat bounds beyond execution time', () => {
    const profiles = validateNodeActivityProfiles(DEFAULT_NODE_ACTIVITY_PROFILES);
    expect(Object.isFrozen(profiles)).toBe(true);
    expect(Object.isFrozen(profiles.reasoning)).toBe(true);
    expect(profiles.reasoning.startToCloseTimeoutMs).toBe(30 * 60_000);
    expect(() => validateNodeActivityProfiles({
      ...DEFAULT_NODE_ACTIVITY_PROFILES,
      light: {
        ...DEFAULT_NODE_ACTIVITY_PROFILES.light,
        heartbeatTimeoutMs: DEFAULT_NODE_ACTIVITY_PROFILES.light.startToCloseTimeoutMs,
      },
    })).toThrow(/Invalid NodeActivityProfile for light/);
  });

  it('rejects plaintext downgrade and incomplete mTLS', () => {
    expect(() => validateTemporalConnectionConfig({ address: 'temporal:7233' }))
      .toThrow(/plaintext/i);
    expect(() => validateTemporalConnectionConfig({
      address: 'temporal:7233',
      tls: { clientCert: 'cert' },
    })).toThrow(/mTLS/);
  });

  it('derives deterministic tenant-scoped workflow IDs', () => {
    expect(deriveWorkflowId('tenant-a', 'idem-1'))
      .toBe(deriveWorkflowId('tenant-a', 'idem-1'));
    expect(deriveWorkflowId('tenant-a', 'idem-1'))
      .not.toBe(deriveWorkflowId('tenant-b', 'idem-1'));
  });

  it('rejects mismatched handlersDigest with a non-retryable revision failure', async () => {
    const activity = createStepActivity('expected-digest', {
      author: () => ({ ok: true }),
    });
    const input: ExecuteStepActivityInput = {
      definitionRef: {
        definitionId: 'walking-skeleton',
        manifestDigest: 'manifest',
        handlersDigest: 'wrong-digest',
      },
      handlersDigest: 'wrong-digest',
      nodeId: 'author',
      operationRef: 'run-author',
      identity: {
        identityVersion: 1,
        tenantRef: 'tenant-a' as never,
        initiator: { kind: 'user', entityRef: 'user:a' },
        connectionBindings: [],
      },
      args: {},
    };
    await expect(activity(input)).rejects.toMatchObject({
      type: 'RevisionUnavailable',
      message: 'REVISION_UNAVAILABLE',
      nonRetryable: true,
    });
  });
});
