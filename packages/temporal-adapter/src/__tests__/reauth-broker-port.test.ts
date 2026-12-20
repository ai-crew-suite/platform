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
import { describe, expect, it, vi } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { createReauthVerificationActivity } from '../activities/reauth-activity.js';
import type {
  ReauthVerificationActivityOptions,
} from '../activities/reauth-activity.js';

describe('injected broker reauth verification', () => {
  it('uses the binding callback and never falls through to broker fetch', async () => {
    const verifyBroker = vi.fn<NonNullable<
      ReauthVerificationActivityOptions['verifyBroker']
    >>(async () => ({ outcome: 'verified' }));
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ authorized: true })),
    );
    const verify = createReauthVerificationActivity({
      authorizationEvaluateUrl:
        'https://backstage.example.test/internal/v1/authorize/evaluate',
      internalServiceToken: 'worker-token',
      verifyBroker,
      fetchImpl,
    });
    await expect(verify({
      runId: 'run-1',
      identity: {
        identityVersion: 1,
        tenantRef: createTenantRef('tenant-a'),
        initiator: {
          kind: 'user',
          entityRef: 'user:default/alice',
        },
        connectionBindings: [{
          connectionId: 'connection-1',
          providerInstanceId: 'github',
          standing: 'user',
        }],
      },
      connectionId: 'connection-1',
      consentRef: 'consent-1',
      expectedConnectionId: 'connection-1',
    })).resolves.toEqual({ outcome: 'verified' });
    expect(verifyBroker).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain(
      '/authorize/evaluate',
    );
  });
});
