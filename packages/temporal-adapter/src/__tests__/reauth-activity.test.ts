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
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import { createReauthVerificationActivity } from '../activities/reauth-activity.js';

const input = {
  runId: 'run-1',
  identity: {
    identityVersion: 1 as const,
    tenantRef: createTenantRef('tenant-a'),
    initiator: { kind: 'user' as const, entityRef: 'user:default/alice' },
    connectionBindings: [{
      connectionId: 'connection-1',
      providerInstanceId: 'github',
      standing: 'user' as const,
    }],
  },
  connectionId: 'connection-1',
  consentRef: 'consent-1',
  expectedConnectionId: 'connection-1',
};

const options = {
  tokenBrokerVerificationUrl: 'http://broker/internal/v1/connections/verify-reauth',
  authorizationEvaluateUrl: 'http://control/internal/v1/authorize/evaluate',
  internalServiceToken: 'worker-token',
};

describe('createReauthVerificationActivity', () => {
  it('requires broker pin verification and live Backstage authorization', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ outcome: 'verified' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authorized: true })));
    const verify = createReauthVerificationActivity({ ...options, fetchImpl });

    await expect(verify(input)).resolves.toEqual({ outcome: 'verified' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({
      runId: 'run-1',
      connectionId: 'connection-1',
      providerInstanceId: 'github',
    });

    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toMatchObject({
      action: 'reauth.resume',
      principalId: 'user:user:default/alice',
      standing: 'named-user',
    });
  });

  it('uses the broker credential only for the broker request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ outcome: 'verified' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authorized: true })));
    const verify = createReauthVerificationActivity({
      ...options,
      tokenBrokerInternalServiceToken: 'broker-token',
      fetchImpl,
    });

    await expect(verify(input)).resolves.toEqual({ outcome: 'verified' });
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: 'Bearer broker-token',
    });
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({
      authorization: 'Bearer worker-token',
    });
  });

  it('does not continue to Backstage when the broker finds an account mismatch', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ outcome: 'account_mismatch' })),
    );
    const verify = createReauthVerificationActivity({ ...options, fetchImpl });

    await expect(verify(input)).resolves.toEqual({ outcome: 'account_mismatch' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fails closed without an admission-bound connection', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const verify = createReauthVerificationActivity({ ...options, fetchImpl });

    await expect(verify({
      ...input,
      identity: {
        ...input.identity,
        connectionBindings: [],
      },
    })).resolves.toEqual({ outcome: 'not_completed' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('treats a live Backstage denial as revoked access', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ outcome: 'verified' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ authorized: false }), {
        status: 403,
      }));
    const verify = createReauthVerificationActivity({ ...options, fetchImpl });

    await expect(verify(input)).resolves.toEqual({ outcome: 'access_revoked' });
  });
});
