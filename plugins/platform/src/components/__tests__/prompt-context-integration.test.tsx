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
import type { PlatformClient } from '../../api/platform-client.js';
import { PlatformPage } from '../PlatformPage.js';

vi.mock('../RunInspector.js', () => ({
  RunInspector: () => null,
}));

vi.mock('@backstage/core-components', () => ({
  Page: ({ children }: { readonly children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Header: ({ title }: { readonly title: string }) => <h1>{title}</h1>,
  Content: ({ children }: { readonly children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

afterEach(() => cleanup());

describe('prompt-context launch integration', () => {
  it('resolves, removes, re-adds, and submits mention context', async () => {
    const resolveMention = vi.fn(async () => ({
      kind: 'catalog' as const,
      reference: 'catalog:component/payments-api',
      id: 'component:default/payments-api',
      title: 'Payments API',
    }));
    const createRun = vi.fn(async () => ({
      runId: 'run-1',
      replayed: false,
      status: 'dispatch_confirmed' as const,
    }));
    const client = {
      discoverWorkflows: async () => ({
        items: [{
          definitionId: 'demo',
          revision: 'v1',
          manifestDigest: 'sha256:digest',
          inputJsonSchema: { type: 'object' },
          outputJsonSchema: { type: 'object' },
          requiredCapabilities: [],
          optionalCapabilities: [],
          active: true,
          readiness: 'ready',
          workerReadiness: {},
          capabilityReadiness: {},
          ui: {},
        }],
      }),
      listRuns: async () => ({ items: [] }),
      preflight: async () => ({
        definitionId: 'demo',
        revision: 'v1',
        manifestDigest: 'sha256:digest',
        status: 'ready',
        policy: {},
        credential: {},
        worker: {},
        schema: {},
        operation: {},
      }),
      createRun,
      resolveMention,
      getFleetHealth: async () => ({ status: 'ready' }),
      getKillSwitch: async () => ({
        killSwitchEnabled: false,
        version: 1,
      }),
      listMemory: async () => ({ items: [] }),
    } as unknown as PlatformClient;

    render(<PlatformPage client={client} />);
    fireEvent.click(await screen.findByRole('button', {
      name: 'demo v1 (Ready)',
    }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Slash prompt' }), {
      target: { value: 'Review @catalog:component/payments-api' },
    });

    expect(await screen.findByText('Payments API')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Payments API' }));
    await waitFor(() => {
      expect(screen.queryByText('Payments API')).toBeNull();
    });

    fireEvent.change(screen.getByLabelText('Add context mention'), {
      target: { value: '@catalog:component/payments-api' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
    expect(await screen.findByText('Payments API')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Require Payments API'));
    fireEvent.click(screen.getByRole('button', { name: 'Run prompt' }));

    await waitFor(() => {
      expect(createRun).toHaveBeenCalledWith(
        expect.objectContaining({
          definitionId: 'demo',
          input: {
            prompt: 'Review @catalog:component/payments-api',
          },
          contextSources: [{
            kind: 'catalog',
            sourceId: 'component:default/payments-api',
            sourceRevision: 'latest',
            required: true,
            maxChars: 16_000,
          }],
        }),
        expect.any(String),
      );
    });
  });
});
