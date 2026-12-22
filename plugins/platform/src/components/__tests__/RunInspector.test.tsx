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
import { cleanup, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createTenantRef } from '@ai-crew-suite/workflow-core';
import {
  PlatformClient,
  type ConnectionBrokerStatus,
  type RunSourceClientRecord,
  type RunSnapshot,
} from '../../api/platform-client.js';
import { RunInspector } from '../RunInspector.js';

afterEach(() => cleanup());

function completedSnapshot(): RunSnapshot {
  return {
    run: {
      applicationOwned: {
        tenantRef: 'tenant-a',
        runId: 'run-1',
        principalRef: 'user:default/test',
        admissionIdempotencyKey: 'admission-1',
        requestPayloadDigest: 'sha256:request',
        runIdentity: {
          identityVersion: 1,
          tenantRef: createTenantRef('tenant-a'),
          initiator: {
            kind: 'user',
            entityRef: 'user:default/test',
          },
          connectionBindings: [],
        },
        approvalState: {},
        policySnapshot: {},
        pinnedManifestRef: 'sha256:manifest',
      },
      temporalProjection: {
        status: 'waiting_for_human_or_reauth',
        lastEventSeq: 2,
      },
    },
    status: 'waiting_for_human_or_reauth',
    events: [],
  };
}

describe('RunInspector', () => {
  it('[REQ-308/309] distinguishes loading, empty, not-found, forbidden, and error states accessibly', () => {
    const renderMarkup = (state: 'loading' | 'not_found' | 'forbidden' | 'error') =>
      renderToStaticMarkup(
        <RunInspector state={state} errorMessage="Network unavailable" />,
      );

    expect(renderMarkup('loading')).toContain('role="status"');
    expect(renderMarkup('loading')).toContain('Loading run');
    expect(renderToStaticMarkup(<RunInspector state="empty" />)).toContain('No run selected');
    expect(renderMarkup('not_found')).toContain('Run not found');
    expect(renderMarkup('forbidden')).toContain('Forbidden');
    expect(renderMarkup('error')).toContain('Network unavailable');
  });

  it('renders authoritative source and context states with localized display text', async () => {
    const snapshot: RunSnapshot = {
      ...completedSnapshot(),
      status: 'completed',
      terminalOutcome: 'completed',
      run: {
        ...completedSnapshot().run,
        temporalProjection: {
          ...completedSnapshot().run.temporalProjection,
          status: 'completed',
          terminalOutcome: 'completed',
        },
      },
    };
    const source: RunSourceClientRecord = {
      sourceId: 'catalog:service',
      sourceRevision: 'sha256:revision',
      sourceKind: 'catalog',
      stage: 'available',
      state: 'excluded',
      exclusionReason: 'policy_filtered',
      omissionReason: 'optional_over_budget',
      stageRevision: 3,
    };
    const { container, getByText } = render(
      <RunInspector
        state="ready"
        snapshot={snapshot}
        locale="es-MX"
        sources={{
          availableSources: [source],
          selectedSources: [],
          retrievedSources: [],
          promptIncludedSources: [],
          citedSources: [],
        }}
        contextProvenance={{
          retrievalDegradation: 'partial_degraded',
          omissions: [{
            sourceId: 'artifact:release',
            reason: 'attachment_incomplete',
            omittedRanges: [{ start: 4, end: 8 }],
          }],
          attachmentCompleteness: {
            complete: false,
            expected: 2,
            loaded: 1,
          },
        }}
      />,
    );

    expect(getByText('Fuentes y citas')).toBeTruthy();
    expect(getByText('catalog:service')).toBeTruthy();
    expect(getByText('policy_filtered')).toBeTruthy();
    expect(getByText('Designed-For Regulated Deployments')).toBeTruthy();
    expect(container.textContent).toContain('not a certification');

    const results = await axe.run(container, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag22aa'],
      },
    });
    expect(results.violations).toEqual([]);
  });

  it('renders the authoritative AWAITING_REAUTH banner instead of terminal error UI', () => {
    const client = new PlatformClient({
      discoveryApi: { getBaseUrl: async () => 'http://platform.test/api' },
      fetchApi: { fetch: async () => new Response('{}') },
    });
    const snapshot: RunSnapshot = {
      ...completedSnapshot(),
      status: 'AWAITING_REAUTH',
      reauth: {
        providerInstanceId: 'github-main',
        providerDisplayName: 'GitHub Enterprise',
        connectionId: 'connection-1',
      },
    };

    render(
      <RunInspector
        state="error"
        client={client}
        snapshot={snapshot}
        brokerStatus={{
          mode: 'external-broker',
          label: 'External Credential Provider',
          externalProvider: 'enterprise-broker',
          providerLabel: 'Enterprise Credentials',
          capabilities: {
            binding: 'available',
            management: 'unsupported',
            consent: 'available',
          },
        }}
        errorMessage="Ordinary terminal error"
      />,
    );

    expect(screen.getByRole('heading', {
      name: 'Reauthorization required',
    })).toBeTruthy();
    expect(screen.queryByText('Ordinary terminal error')).toBeNull();
    expect(screen.getByText('External Credential Provider')).toBeTruthy();
    expect(screen.getByText('Enterprise Credentials')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-authorize' })).toBeTruthy();
  });

  it('passes authoritative unsupported broker status into reauthorization UI', () => {
    const client = new PlatformClient({
      discoveryApi: { getBaseUrl: async () => 'http://platform.test/api' },
      fetchApi: { fetch: async () => new Response('{}') },
    });
    const brokerStatus: ConnectionBrokerStatus = {
      mode: 'external-broker',
      label: 'External Credential Provider',
      externalProvider: 'enterprise-broker',
      capabilities: {
        binding: 'unsupported',
        management: 'unsupported',
        consent: 'unsupported',
      },
    };
    render(
      <RunInspector
        state="ready"
        client={client}
        snapshot={{
          ...completedSnapshot(),
          status: 'AWAITING_REAUTH',
          reauth: {
            providerInstanceId: 'external',
            connectionId: 'connection-1',
          },
        }}
        brokerStatus={brokerStatus}
      />,
    );

    expect(screen.queryByRole('button', {
      name: 'Re-authorize',
    })).toBeNull();
    expect(screen.getByText(
      'This external provider does not support connection verification from Backstage.',
    )).toBeTruthy();
  });
});
