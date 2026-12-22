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
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    include: [
      '**/src/**/__tests__/**/*.{test,spec}.{ts,tsx}',
      'scripts/__tests__/**/*.test.mjs',
    ],
    isolate: true,
    maxWorkers: 1,
    pool: 'forks',
    sequence: {
      concurrent: false,
    },
    server: {
      deps: {
        inline: ['material-ui-popup-state'],
      },
    },
    testTimeout: 5000,
    hookTimeout: 5000,
    reporters: ['dot'],
  },
});
