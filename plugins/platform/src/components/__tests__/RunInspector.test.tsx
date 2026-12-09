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
import React from 'react';
// @ts-expect-error The package supplies react-dom at runtime without its type package.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunInspector } from '../RunInspector.js';

describe('RunInspector', () => {
  it('[REQ-308/309] distinguishes loading, empty, not-found, forbidden, and error states accessibly', () => {
    const render = (state: 'loading' | 'not_found' | 'forbidden' | 'error') =>
      renderToStaticMarkup(
        <RunInspector state={state} errorMessage="Network unavailable" />,
      );

    expect(render('loading')).toContain('role="status"');
    expect(render('loading')).toContain('Loading run');
    expect(renderToStaticMarkup(<RunInspector state="empty" />)).toContain('No run selected');
    expect(render('not_found')).toContain('Run not found');
    expect(render('forbidden')).toContain('Forbidden');
    expect(render('error')).toContain('Network unavailable');
  });
});
