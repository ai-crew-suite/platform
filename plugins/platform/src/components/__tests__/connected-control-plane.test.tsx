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
import { afterEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import type {
  PlatformClient,
  RunSnapshot,
} from '../../api/platform-client.js';
import { PlatformApiError } from '../../api/platform-client.js';
import { ControlSurfaces } from '../ControlSurfaces.js';
import { RunInspector } from '../RunInspector.js';

afterEach(() => cleanup());

function runSnapshot(): RunSnapshot {
  return {
    run: {
      applicationOwned: {} as never,
      temporalProjection: {
        status: 'completed',
        lastEventSeq: 2,
        terminalOutcome: 'completed',
      },
    },
    status: 'completed',
    terminalOutcome: 'completed',
    events: [],
  };
}

describe('RunInspector live wiring', () => {
  it('[REQ-616/625/631] renders authoritative live timeline, provenance, usage, and goals', async () => {
    const getRun = vi.fn(async () => runSnapshot());
    const client = {
      getRun,
      getEffectiveConfig: async () => ({
        workflowProvenance: { revision: 'v1', manifestDigest: 'sha256:digest' },
        modelProvenance: { model: 'pinned-model' },
        graphIR: {
          irVersion: 1,
          entryNodeId: 'start',
          nodes: [{ id: 'start', type: 'step', handlerRef: 'step:start' }],
          edges: [],
        },
      }),
      getUsage: async () => ({ status: 'KNOWN', totalRunCost: '0.25' }),
      getRunGoals: async () => ({ items: [{ seq: 2, type: 'goal.converged' }] }),
      getRunSources: async () => ({
        availableSources: [],
        selectedSources: [],
        retrievedSources: [],
        promptIncludedSources: [],
        citedSources: [],
      }),
      streamRunEvents: async function* () {
        yield {
          eventVersion: 1,
          tenantRef: 'tenant-a',
          runId: 'run-1',
          logicalRunId: 'run-1',
          seq: 1,
          eventId: 'event-1',
          timestampIso: new Date(0).toISOString(),
          category: 'step',
          type: 'step.started',
          payload: {},
        } as const;
      },
    } as unknown as PlatformClient;

    render(<RunInspector client={client} runId="run-1" />);

    expect(screen.getByRole('status').textContent).toContain('Loading run');
    await waitFor(() => {
      expect(screen.getByText('1: step.started')).toBeTruthy();
    });
    expect(screen.getByLabelText('Run provenance').textContent).toContain('sha256:digest');
    expect(screen.getByLabelText('Run usage').textContent).toContain('0.25');
    expect(screen.getByLabelText('Goal timeline').textContent).toContain('goal.converged');
  });

  it.each([
    [403, 'forbidden'],
    [404, 'not_found'],
  ] as const)('[REQ-616] distinguishes HTTP %s as %s', async (status, state) => {
    const error = new PlatformApiError(status, {
      code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
      message: status === 403 ? 'The requested action is forbidden.' : 'Not found.',
      retryable: false,
      correlationId: `correlation-${status}`,
    });
    const client = {
      getRun: vi.fn(async () => {
        throw error;
      }),
      getEffectiveConfig: vi.fn(async () => ({})),
      getUsage: vi.fn(async () => ({})),
      getRunGoals: vi.fn(async () => ({})),
      getRunSources: vi.fn(async () => ({
        availableSources: [],
        selectedSources: [],
        retrievedSources: [],
        promptIncludedSources: [],
        citedSources: [],
      })),
      streamRunEvents: async function* () {},
    } as unknown as PlatformClient;

    render(<RunInspector client={client} runId="private-run" />);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        state === 'forbidden' ? 'Forbidden' : 'Run not found',
      );
    });
  });
});

describe('ControlSurfaces live wiring', () => {
  it('attaches resolved mentions to clarification submissions', async () => {
    const resolveInteraction = vi.fn(async () => ({ resolved: true }));
    const client = {
      getFleetHealth: async () => ({ status: 'ready' }),
      getKillSwitch: async () => ({
        killSwitchEnabled: false,
        version: 1,
      }),
      listMemory: async () => ({ items: [] }),
      resolveInteraction,
      resolveMention: async () => ({
        kind: 'techdocs' as const,
        reference: 'techdocs:component/payments-api',
        id: 'component:default/payments-api',
        title: 'Payments docs',
      }),
    } as unknown as PlatformClient;

    render(
      <ControlSurfaces
        client={client}
        runId="run-1"
        interactions={[{
          kind: 'clarifications',
          waitId: 'clarification-1',
          title: 'Which environment?',
          payload: {
            payloadDigest: 'sha256:clarification',
          },
        }]}
      />,
    );
    fireEvent.change(
      await screen.findByLabelText('Clarification response'),
      {
        target: {
          value: 'Use production @techdocs:component/payments-api',
        },
      },
    );
    await screen.findByText('Payments docs');
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));

    await waitFor(() => {
      expect(resolveInteraction).toHaveBeenCalledWith(
        'run-1',
        'clarifications',
        'clarification-1',
        {
          payloadDigest: 'sha256:clarification',
          answer: 'Use production @techdocs:component/payments-api',
          contextSources: [{
            kind: 'techdocs',
            sourceId: 'component:default/payments-api',
            sourceRevision: 'latest',
            required: false,
            maxChars: 16_000,
          }],
        },
      );
    });
  });

  it('[REQ-613/614/626/628/629] settles interactions and calls owner/operator APIs', async () => {
    const deleteMemory = vi.fn(async () => ({ state: 'pending' }));
    const submitFeedback = vi.fn(async () => ({ updated: false }));
    const setKillSwitch = vi.fn(async () => ({
      killSwitchEnabled: true,
      version: 2,
    }));
    const resolveInteraction = vi.fn(async () => ({ resolved: true }));
    const client = {
      getFleetHealth: async () => ({ status: 'ready' }),
      getKillSwitch: async () => ({
        killSwitchEnabled: false,
        version: 1,
      }),
      listMemory: async () => ({ items: [{
        memoryId: 'memory-1',
        text: 'Remember the release channel',
      }] }),
      deleteMemory,
      submitFeedback,
      setKillSwitch,
      resolveInteraction,
    } as unknown as PlatformClient;

    render(
      <ControlSurfaces
        client={client}
        runId="run-1"
        interactions={[{
          kind: 'approvals',
          waitId: 'approval-1',
          title: 'Approve deployment',
          payload: {
            decision: 'approve',
            approvalDigest: 'sha256:digest',
          },
        }]}
      />,
    );

    await screen.findByRole('button', { name: 'Enable kill switch' });
    fireEvent.click(screen.getByRole('button', { name: 'Enable kill switch' }));
    await waitFor(() => expect(setKillSwitch).toHaveBeenCalledWith({
      enabled: true,
      expectedVersion: 1,
      reason: 'Backstage operator control-plane action',
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(resolveInteraction).toHaveBeenCalledWith(
      'run-1',
      'approvals',
      'approval-1',
      expect.objectContaining({ decision: 'approve' }),
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Thumbs down' }));
    await waitFor(() => expect(submitFeedback).toHaveBeenCalledWith(
      'run-1',
      { turnId: 'current', vote: 'down' },
    ));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith('memory-1'));
  });

  it('has no WCAG 2.2 AA axe violations in representative live state', async () => {
    const client = {
      getFleetHealth: async () => ({ status: 'ready' }),
      getKillSwitch: async () => ({
        killSwitchEnabled: false,
        version: 1,
      }),
      listMemory: async () => ({ items: [] }),
    } as unknown as PlatformClient;
    const { container } = render(
      <ControlSurfaces client={client} runId="run-1" locale="ar-EG" />,
    );
    await screen.findByRole('button', { name: 'Enable kill switch' });

    const results = await axe.run(container, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag22aa'],
      },
    });
    expect(results.violations).toEqual([]);
  });
});
