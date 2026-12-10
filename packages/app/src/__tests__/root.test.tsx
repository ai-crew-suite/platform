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
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';

describe('Backstage application shell', () => {
  it('renders the host navigation and redirects the root route to Control Surfaces', async () => {
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'AI Crew Suite' })).toBeTruthy();
    expect(screen.getByText('Control Surfaces')).toBeTruthy();
    expect(screen.getByText('Run Inspector')).toBeTruthy();
  });
});
