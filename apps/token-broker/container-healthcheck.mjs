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
const port = process.env['TOKEN_BROKER_PORT'] ?? '8085';
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 2_000);
timeout.unref();

try {
  const response = await fetch(
    `http://127.0.0.1:${port}/readyz`,
    {
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    },
  );
  if (!response.ok) {
    process.stderr.write('NOT READY\n');
    process.exitCode = 1;
  } else {
    process.stdout.write('READY\n');
  }
} catch {
  process.stderr.write('NOT READY\n');
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
}
