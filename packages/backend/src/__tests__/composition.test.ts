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
import { afterEach, describe, expect, it, vi } from 'vitest';
import platformBackend from '@ai-crew-suite/plugin-platform-backend';
import promptContextBackend from '@ai-crew-suite/plugin-prompt-context-backend';

const { addMock } = vi.hoisted(() => ({
  addMock: vi.fn(),
}));

vi.mock('@backstage/backend-defaults', () => ({
  createBackend: () => ({ add: addMock }),
}));

describe('backend composition', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    addMock.mockReset();
  });

  it('registers the platform plugin, core plugins, and restrictive policy', async () => {
    vi.stubEnv('AI_CREW_SUITE_ENABLE_GUEST_AUTH', 'false');
    const { createPlatformBackend } = await import('../backend.js');
    createPlatformBackend();

    expect(addMock).toHaveBeenCalledTimes(6);
    expect(addMock).toHaveBeenNthCalledWith(1, platformBackend);
    expect(addMock).toHaveBeenNthCalledWith(2, promptContextBackend);
  });

  it('does not enable the guest provider unless local development explicitly opts in', async () => {
    vi.stubEnv('AI_CREW_SUITE_ENABLE_GUEST_AUTH', 'true');
    vi.stubEnv('NODE_ENV', 'development');
    const { createPlatformBackend } = await import('../backend.js');
    createPlatformBackend();

    expect(addMock).toHaveBeenCalledTimes(7);
  });

  it('refuses guest authentication outside development', async () => {
    vi.stubEnv('AI_CREW_SUITE_ENABLE_GUEST_AUTH', 'true');
    vi.stubEnv('NODE_ENV', 'production');
    const { createPlatformBackend } = await import('../backend.js');
    expect(() => createPlatformBackend()).toThrow('Guest authentication requires NODE_ENV=development');
  });
});
