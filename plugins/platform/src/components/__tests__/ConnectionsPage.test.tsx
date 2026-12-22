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
  within,
} from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PlatformApiError,
  type ConnectionBrokerStatus,
  type ConnectionListResponse,
  type ConnectionProviderOption,
  type OAuthStartResponse,
  type RevokeConnectionResponse,
} from '../../api/platform-client.js';
import {
  ConnectionsPage,
  type ConnectionsPageProps,
} from '../ConnectionsPage.js';

vi.mock('@backstage/core-components', () => ({
  Page: ({ children }: { readonly children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Header: ({ title }: { readonly title: string }) => <header>{title}</header>,
  Content: ({ children }: { readonly children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  InfoCard: ({
    title,
    children,
  }: {
    readonly title: string;
    readonly children: React.ReactNode;
  }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));

afterEach(() => cleanup());

function renderConnections(element: React.ReactElement) {
  return render(element);
}

const provider = {
  providerInstanceId: 'github-main',
  displayName: 'GitHub Enterprise',
  consentMode: 'available',
} satisfies ConnectionProviderOption;

const connection = {
  connectionId: 'connection-1',
  providerInstanceId: 'github-main',
  displayName: 'GitHub Enterprise',
  providerAccountDisplay: 'octo***@example.test',
  standing: 'user',
  status: 'connected',
  grantedScopes: ['repo:read', 'workflow:read'],
  lastUsedAtUtc: '2026-01-02T03:04:05.000Z',
} satisfies ConnectionListResponse['connections'][number];

const localBrokerStatus: ConnectionBrokerStatus = {
  mode: 'kms-envelope-custody',
  label: 'Local Token Broker',
  capabilities: {
    binding: 'available',
    management: 'available',
    consent: 'available',
  },
};

const externalUnsupportedBrokerStatus: ConnectionBrokerStatus = {
  mode: 'external-broker',
  label: 'External Credential Provider',
  externalProvider: 'enterprise-broker',
  providerLabel: 'Enterprise Credentials',
  capabilities: {
    binding: 'unsupported',
    management: 'unsupported',
    consent: 'unsupported',
  },
};

function createClient(
  response: ConnectionListResponse = {
    connections: [connection],
    providers: [provider],
    brokerStatus: localBrokerStatus,
  },
): ConnectionsPageProps['client'] {
  return {
    listConnections: vi.fn(async () => response),
    startOAuthConsent: vi.fn(async () => ({
      authorizationUrl: 'https://provider.example.test/oauth',
      consentId: 'consent-1',
    })),
    revokeConnection: vi.fn(async (): Promise<RevokeConnectionResponse> => ({
      status: 'revoked',
      connectionId: 'connection-1',
    })),
  };
}

describe('ConnectionsPage', () => {
  it('renders loading and empty states', async () => {
    let finishLoading: ((value: ConnectionListResponse) => void) | undefined;
    const pending = new Promise<ConnectionListResponse>(resolve => {
      finishLoading = resolve;
    });
    const client = createClient();
    client.listConnections = vi.fn(async () => pending);
    const view = renderConnections(<ConnectionsPage client={client} />);

    expect(screen.getByRole('status').textContent).toContain('Loading connected');
    finishLoading?.({
      connections: [],
      providers: [],
      brokerStatus: localBrokerStatus,
    });
    await waitFor(() => {
      expect(screen.getByText('No connected accounts.')).toBeTruthy();
    });
    expect(await axe.run(view.container)).toHaveProperty('violations', []);
  });

  it('shows provider, masked account, standing, scopes, status, and last use', async () => {
    const view = renderConnections(<ConnectionsPage client={createClient()} />);

    expect(await screen.findByText('octo***@example.test')).toBeTruthy();
    expect(screen.getAllByText('GitHub Enterprise')).toHaveLength(2);
    expect(screen.getByText('github-main')).toBeTruthy();
    expect(screen.getByText('repo:read, workflow:read')).toBeTruthy();
    expect(screen.getByText('user')).toBeTruthy();
    expect(screen.getByText('connected')).toBeTruthy();
    expect(screen.getByText(/2026/u)).toBeTruthy();
    expect((await axe.run(view.container)).violations).toEqual([]);
  });

  it('navigates only after a validated connect response', async () => {
    const navigate = vi.fn();
    renderConnections(
      <ConnectionsPage client={createClient()} navigate={navigate} />,
    );
    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith(
        'https://provider.example.test/oauth',
      );
    });
  });

  it('projects external mode and suppresses unsupported local actions', async () => {
    const client = createClient({
      connections: [],
      providers: [provider],
      brokerStatus: externalUnsupportedBrokerStatus,
    });
    const view = renderConnections(<ConnectionsPage client={client} />);

    expect(await screen.findByText('External Credential Provider')).toBeTruthy();
    expect(screen.getByText('Enterprise Credentials')).toBeTruthy();
    expect(screen.queryByRole('button', {
      name: 'Connect Provider',
    })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.queryByText('No connected accounts.')).toBeNull();
    expect(screen.getByText(
      'Connected accounts are managed in the configured external credential portal.',
    )).toBeTruthy();
    expect(screen.getByText(
      'Use the configured external identity or credential portal to connect this account.',
    )).toBeTruthy();
    expect((await axe.run(view.container)).violations).toEqual([]);
  });

  it('navigates to an external portal only when consent is available', async () => {
    const consentBrokerStatus: ConnectionBrokerStatus = {
      ...externalUnsupportedBrokerStatus,
      capabilities: {
        binding: 'available',
        management: 'unsupported',
        consent: 'available',
      },
    };
    const navigate = vi.fn();
    renderConnections(
      <ConnectionsPage
        client={createClient({
          connections: [connection],
          providers: [provider],
          brokerStatus: consentBrokerStatus,
        })}
        navigate={navigate}
      />,
    );

    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
  });

  it('does not navigate on unsupported or malformed consent responses', async () => {
    const navigate = vi.fn();
    const client = createClient();
    client.startOAuthConsent = vi.fn(async (): Promise<OAuthStartResponse> => ({
      status: 'unsupported',
      reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
    }));
    const view = renderConnections(
      <ConnectionsPage client={client} navigate={navigate} />,
    );
    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));

    expect(await screen.findByText(
      'This provider is not supported for browser consent.',
    )).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();

    client.startOAuthConsent = vi.fn(async () => ({
      authorizationUrl: 'javascript:alert(1)',
      consentId: 'consent-1',
    }));
    view.unmount();
    renderConnections(
      <ConnectionsPage client={client} navigate={navigate} />,
    );
    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));
    expect(await screen.findByText(
      'Unable to update the connected account.',
    )).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('renders direct external unsupported errors as non-retryable', async () => {
    const client = createClient({
      connections: [connection],
      providers: [provider],
      brokerStatus: localBrokerStatus,
    });
    client.startOAuthConsent = vi.fn(async () => {
      throw new PlatformApiError(501, {
        code: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
        message: 'This operation is managed by the external broker.',
        retryable: false,
        correlationId: 'external-unsupported',
      });
    });
    renderConnections(<ConnectionsPage client={client} />);

    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'managed by the external broker',
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('requires confirmation and prevents duplicate in-flight disconnects', async () => {
    let resolveRevoke:
      | ((value: RevokeConnectionResponse) => void)
      | undefined;
    const client = createClient();
    client.revokeConnection = vi.fn(async () => new Promise<RevokeConnectionResponse>(
      resolve => {
        resolveRevoke = resolve;
      },
    ));
    renderConnections(<ConnectionsPage client={client} />);
    fireEvent.click(await screen.findByRole('button', {
      name: 'Disconnect',
    }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    expect(client.revokeConnection).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', {
      name: 'Disconnect',
    }));
    const inFlightButton = await screen.findByRole('button', {
      name: 'Disconnecting…',
    });
    fireEvent.click(inFlightButton);

    expect(client.revokeConnection).toHaveBeenCalledTimes(1);
    resolveRevoke?.({
      status: 'revoked',
      connectionId: 'connection-1',
    });
    expect(await screen.findByText('Disconnected')).toBeTruthy();
  });

  it('renders Revocation Pending for 202 and never claims Disconnected', async () => {
    const client = createClient();
    client.revokeConnection = vi.fn(async (): Promise<RevokeConnectionResponse> => ({
      status: 'revocation_pending',
      connectionId: 'connection-1',
      retryable: true,
    }));
    const view = renderConnections(<ConnectionsPage client={client} />);
    fireEvent.click(await screen.findByRole('button', {
      name: 'Disconnect',
    }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', {
      name: 'Disconnect',
    }));

    expect(await screen.findByText('Revocation Pending')).toBeTruthy();
    expect(screen.queryByText('Disconnected')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect((await axe.run(view.container)).violations).toEqual([]);
  });

  it.each([
    [429, 'Try again later.'],
    [503, 'The provider service is unavailable.'],
    [404, 'The requested resource was not found.'],
  ])('renders safe %s list failures with explicit retry behavior', async (
    status,
    message,
  ) => {
    const client = createClient();
    client.listConnections = vi.fn(async () => {
      throw new PlatformApiError(status, {
        code: status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR',
        message,
        retryable: status >= 400,
        correlationId: `error-${status}`,
      });
    });
    renderConnections(<ConnectionsPage client={client} />);

    expect((await screen.findByRole('alert')).textContent).toContain(message);
    if (status === 429 || status >= 500) {
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    }
  });

  it('retries network action failures and manages live status focus', async () => {
    const client = createClient();
    let calls = 0;
    client.startOAuthConsent = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('offline');
      return {
        authorizationUrl: 'https://provider.example.test/oauth',
        consentId: 'consent-2',
      };
    });
    const navigate = vi.fn();
    renderConnections(
      <ConnectionsPage client={client} navigate={navigate} />,
    );
    fireEvent.click(await screen.findByRole('button', {
      name: 'Connect Provider',
    }));

    const alert = await screen.findByRole('alert');
    expect(document.activeElement).toBe(alert);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(client.startOAuthConsent).toHaveBeenCalledTimes(2);
  });
});
