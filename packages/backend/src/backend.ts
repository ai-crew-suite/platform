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
import { createBackend } from '@backstage/backend-defaults';
import platformBackend from '@ai-crew-suite/plugin-platform-backend';
import promptContextBackend from '@ai-crew-suite/plugin-prompt-context-backend';
import { denyByDefaultPermissionPolicy } from './permission-policy.js';

/** Creates the Zone D Backstage backend and registers its approved plugins. */
export function createPlatformBackend() {
  const backend = createBackend();
  backend.add(platformBackend);
  backend.add(promptContextBackend);
  backend.add(
    import('@backstage/plugin-auth-backend').then(module => module.default),
  );
  backend.add(
    import('@backstage/plugin-catalog-backend').then(module => module.default),
  );
  backend.add(
    import('@backstage/plugin-permission-backend').then(module => module.default),
  );
  backend.add(denyByDefaultPermissionPolicy);

  if (process.env['AI_CREW_SUITE_ENABLE_GUEST_AUTH'] === 'true') {
    if (process.env['NODE_ENV'] !== 'development') {
      throw new Error('Guest authentication requires NODE_ENV=development');
    }
    backend.add(
      import('@backstage/plugin-auth-backend-module-guest-provider').then(
        module => module.default,
      ),
    );
  }

  return backend;
}
