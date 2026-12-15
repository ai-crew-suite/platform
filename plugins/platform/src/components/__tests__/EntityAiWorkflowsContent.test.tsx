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
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityAiWorkflowsContent } from '../EntityAiWorkflowsContent.js';

const testState = vi.hoisted(() => ({
  entity: {
    kind: 'Component',
    metadata: {
      name: 'payments-api',
    },
  },
  pageProps: undefined as undefined | Record<string, unknown>,
}));

vi.mock('@backstage/frontend-plugin-api', async importOriginal => {
  const actual = await importOriginal<
    typeof import('@backstage/frontend-plugin-api')
  >();
  return {
    ...actual,
    useApi: () => ({ id: 'platform-client' }),
  };
});

vi.mock('@backstage/plugin-catalog-react', () => ({
  useEntity: () => ({ entity: testState.entity }),
}));

vi.mock('../PlatformPage.js', () => ({
  PlatformPage: (props: Record<string, unknown>) => {
    testState.pageProps = props;
    return <div>Platform page</div>;
  },
}));

afterEach(() => cleanup());

describe('EntityAiWorkflowsContent', () => {
  it('reads useEntity and pre-populates all active entity source kinds', () => {
    render(<EntityAiWorkflowsContent />);

    expect(testState.pageProps?.['client']).toEqual({ id: 'platform-client' });
    expect(testState.pageProps?.['initialContextSources']).toEqual([
      {
        kind: 'catalog',
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        required: true,
        maxChars: 16_000,
      },
      {
        kind: 'techdocs',
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        required: false,
        maxChars: 16_000,
      },
      {
        kind: 'kubernetes',
        sourceId: 'component:default/payments-api',
        sourceRevision: 'latest',
        required: false,
        maxChars: 16_000,
      },
    ]);
  });
});
