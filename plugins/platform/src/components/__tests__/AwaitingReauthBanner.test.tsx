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
// @vitest-environment jsdom
import React from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PlatformApiError,
  type ConnectionBrokerStatus,
  type OAuthStartResponse,
  type ReauthResumeResponse,
} from '../../api/platform-client.js';
import {
  AwaitingReauthBanner,
  type AwaitingReauthBannerProps,
} from '../AwaitingReauthBanner.js';

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/ai-crew-suite/runs?run=run-1');
});

afterEach(() => cleanup());

function createClient(): AwaitingReauthBannerProps['client'] {
  return {
    startOAuthConsent: vi.fn(async () => ({
      authorizationUrl: 'https://provider.example.test/oauth',
      consentId: 'external-consent-1',
    })),
    resumeRunAfterReauth: vi.fn(
      async (): Promise<ReauthResumeResponse> => ({
      status: 'resumed',
      resumed: true,
      }),
    ),
  };
}

const context = {
  providerInstanceId: 'github-main',
  providerDisplayName: 'GitHub Enterprise',
  connectionId: 'connection-1',
};

const externalAvailableBrokerStatus: ConnectionBrokerStatus = {
  mode: 'external-broker',
  label: 'External Credential Provider',
  externalProvider: 'enterprise-broker',
  providerLabel: 'Enterprise Credentials',
  capabilities: {
    binding: 'available',
    management: 'unsupported',
    consent: 'available',
  },
};

describe('AwaitingReauthBanner', () => {
  it('shows authoritative reauthorization context and navigates after validation', async () => {
    const client = createClient();
    const navigate = vi.fn();
    const view = render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={externalAvailableBrokerStatus}
        navigate={navigate}
      />,
    );

    expect(screen.getByRole('heading', {
      name: 'Reauthorization required',
    })).toBeTruthy();
    expect(screen.getByText(/GitHub Enterprise/u)).toBeTruthy();
    expect(screen.getByText('External Credential Provider')).toBeTruthy();
    expect(screen.getByText('Enterprise Credentials')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Re-authorize' }));

    await waitFor(() => {
      expect(client.startOAuthConsent).toHaveBeenCalledWith({
        providerInstanceId: 'github-main',
        postConnectRedirectUri:
          '/ai-crew-suite/runs?run=run-1&oauthComplete=1',
      });
    });
    expect(navigate).toHaveBeenCalledWith(
      'https://provider.example.test/oauth',
    );
    expect((await axe.run(view.container)).violations).toEqual([]);
  });

  it('preserves an explicit validated post-connect route', async () => {
    const client = createClient();
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        navigate={vi.fn()}
        postConnectRedirectUri="/ai-crew-suite/runs?run=run-1&view=inspector"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Re-authorize' }));

    await waitFor(() => {
      expect(client.startOAuthConsent).toHaveBeenCalledWith({
        providerInstanceId: 'github-main',
        postConnectRedirectUri:
          '/ai-crew-suite/runs?run=run-1&view=inspector',
      });
    });
  });

  it('resumes after a completed consent without duplicate requests', async () => {
    window.sessionStorage.setItem(
      'ai-crew-suite:reauth-consent:run-1',
      'consent-1',
    );
    window.history.replaceState(
      {},
      '',
      '/ai-crew-suite/runs?run=run-1&oauthComplete=1',
    );
    const client = createClient();
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={externalAvailableBrokerStatus}
      />,
    );

    expect(await screen.findByText(
      'Reauthorization completed; the run has resumed.',
    )).toBeTruthy();
    expect(client.resumeRunAfterReauth).toHaveBeenCalledTimes(1);
    expect(client.resumeRunAfterReauth).toHaveBeenCalledWith('run-1', {
      connectionId: 'connection-1',
      consentId: 'consent-1',
    });
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite');
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('keeps unsupported external consent visible without navigation', async () => {
    const client = createClient();
    client.startOAuthConsent = vi.fn(async (): Promise<OAuthStartResponse> => ({
      status: 'unsupported',
      reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
    }));
    const navigate = vi.fn();
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={externalAvailableBrokerStatus}
        navigate={navigate}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Re-authorize' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Use the configured external identity or credential portal',
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it('shows pending resume verification and retries once requested', async () => {
    window.history.replaceState(
      {},
      '',
      '/ai-crew-suite/runs?run=run-1&oauthComplete=1&connectionId=connection-1&consentId=consent-1',
    );
    const client = createClient();
    let callCount = 0;
    client.resumeRunAfterReauth = vi.fn(async (): Promise<ReauthResumeResponse> => {
      callCount += 1;
      if (callCount === 1) {
        return {
          status: 'verification_pending',
          resumed: false,
        };
      }
      return { status: 'resumed', resumed: true };
    });
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={externalAvailableBrokerStatus}
      />,
    );

    expect(await screen.findByText(
      'External connection verification is pending. Retry after completing the provider workflow.',
    )).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(
      'Reauthorization completed; the run has resumed.',
    )).toBeTruthy();
    expect(client.resumeRunAfterReauth).toHaveBeenCalledTimes(2);
  });

  it('shows external unsupported capability guidance without navigation', async () => {
    const brokerStatus: ConnectionBrokerStatus = {
      ...externalAvailableBrokerStatus,
      capabilities: {
        binding: 'unsupported',
        management: 'unsupported',
        consent: 'unsupported',
      },
    };
    const client = createClient();
    const navigate = vi.fn();
    const view = render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={brokerStatus}
        navigate={navigate}
      />,
    );

    expect(screen.getByText(
      'Use the configured external identity or credential portal to connect this account.',
    )).toBeTruthy();
    expect(screen.getByText(
      'This external provider does not support connection verification from Backstage.',
    )).toBeTruthy();
    expect(screen.queryByRole('button', {
      name: 'Re-authorize',
    })).toBeNull();
    expect(client.startOAuthConsent).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect((await axe.run(view.container)).violations).toEqual([]);
  });

  it.each([
    [
      'ACCESS_REVOKED',
      'Access has been revoked by the external credential provider.',
    ],
    [
      'FORBIDDEN',
      'The externally verified account does not match the account required by this run.',
    ],
    [
      'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
      'This external provider does not support connection verification from Backstage.',
    ],
  ])('projects external resume failure %s without claiming success', async (
    code,
    expected,
  ) => {
    window.history.replaceState(
      {},
      '',
      '/ai-crew-suite/runs?run=run-1&oauthComplete=1&consentId=consent-1',
    );
    const client = createClient();
    client.resumeRunAfterReauth = vi.fn(async () => {
      throw new PlatformApiError(501, {
        code,
        message: 'Server-safe failure.',
        retryable: false,
        correlationId: `external-${code}`,
      });
    });
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
        brokerStatus={externalAvailableBrokerStatus}
      />,
    );

    expect((await screen.findByRole('alert')).textContent).toContain(expected);
    expect(screen.queryByText(
      'Reauthorization completed; the run has resumed.',
    )).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('prevents duplicate in-flight starts and exposes safe retry errors', async () => {
    const client = createClient();
    let rejectStart: ((reason: unknown) => void) | undefined;
    client.startOAuthConsent = vi.fn(
      async (): Promise<OAuthStartResponse> => new Promise<OAuthStartResponse>(
        (_resolve, reject) => {
          rejectStart = reject;
        },
      ),
    );
    render(
      <AwaitingReauthBanner
        runId="run-1"
        context={context}
        client={client}
      />,
    );
    const action = screen.getByRole('button', { name: 'Re-authorize' });
    fireEvent.click(action);
    fireEvent.click(screen.getByRole('button', { name: 'Reauthorizing…' }));

    expect(client.startOAuthConsent).toHaveBeenCalledTimes(1);
    rejectStart?.(new PlatformApiError(503, {
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'The provider is temporarily unavailable.',
      retryable: true,
      correlationId: 'reauth-upstream',
    }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The provider is temporarily unavailable.',
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('alert'));
  });
});
