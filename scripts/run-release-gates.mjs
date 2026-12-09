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
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const resultsPath = resolve(root, 'artifacts/release-gates/results.json');
const repoPath = (...parts) => resolve(root, ...parts);
const allowedKeys = new Set([
  'CI',
  'HOME',
  'LANG',
  'NODE_ENV',
  'PATH',
  'RUN_WB36_E2E',
  'TEMP',
  'TMP',
  'TMPDIR',
  'TZ',
  'WB36_ALLOWED_ORIGINS',
  'WB36_POSTGRES_URL',
  'WB36_TEMPORAL_ADDRESS',
  'WB36_TEMPORAL_NAMESPACE',
  'WB36_TEMPORAL_SERVER_VERSION',
]);

function buildEnvironment(integration) {
  const environment = {};
  for (const key of allowedKeys) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  environment.NODE_ENV = 'test';
  environment.TZ = 'UTC';
  if (integration) {
    if (environment.RUN_WB36_E2E !== '1') {
      throw new Error('Set RUN_WB36_E2E=1 to enable workbench release gates');
    }
    if (!environment.WB36_POSTGRES_URL || !environment.WB36_TEMPORAL_ADDRESS) {
      throw new Error('WB36 E2E requires WB36_POSTGRES_URL and WB36_TEMPORAL_ADDRESS');
    }
  } else {
    delete environment.RUN_WB36_E2E;
    delete environment.WB36_POSTGRES_URL;
    delete environment.WB36_TEMPORAL_ADDRESS;
    delete environment.WB36_TEMPORAL_NAMESPACE;
    delete environment.WB36_TEMPORAL_SERVER_VERSION;
    delete environment.WB36_ALLOWED_ORIGINS;
  }
  return environment;
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const integration = process.argv.includes('--workbench');
const environment = buildEnvironment(integration);
const buildStatus = run('yarn', [
  'turbo',
  'run',
  'build',
  '--filter=@ai-crew-suite/plugin-platform-backend',
  '--filter=@ai-crew-suite/execution-worker',
  '--filter=@ai-crew-suite/token-broker',
  '--filter=@ai-crew-suite/temporal-adapter',
  '--filter=@ai-crew-suite/workflow-core',
], environment);

let testStatus = buildStatus;
if (buildStatus === 0) {
  const testArgs = [
    '--import',
    './tests/release-gates/egress-guard.mjs',
    '--test',
    './tests/release-gates/compiled-contracts.test.mjs',
  ];
  if (integration) testArgs.push('./tests/release-gates/workbench-prerequisites.test.mjs');
  testStatus = run('yarn', ['node', ...testArgs], environment);
}

await mkdir(resolve(root, 'artifacts/release-gates'), { recursive: true });
await writeFile(resultsPath, `${JSON.stringify({
  schemaVersion: 1,
  mode: integration ? 'workbench-preflight' : 'compiled-contracts',
  completedAt: new Date().toISOString(),
  result: testStatus === 0 ? 'contract_only' : 'failed',
  gates: [
    { gate: 'WB18', requirements: ['REQ-037', 'REQ-205'] },
    { gate: 'WB28', requirements: ['REQ-115', 'REQ-135', 'REQ-136', 'REQ-535', 'REQ-601'] },
    { gate: 'WB33', requirements: ['REQ-209', 'REQ-502', 'REQ-508', 'REQ-601', 'REQ-616'] },
    { gate: 'WB38', requirements: ['REQ-014', 'REQ-240', 'REQ-515', 'REQ-527', 'REQ-605', 'REQ-606'] },
    { gate: 'WB40', requirements: ['REQ-029', 'REQ-030', 'REQ-031', 'REQ-032', 'REQ-033', 'REQ-118', 'REQ-229', 'REQ-230', 'REQ-231', 'REQ-321'] },
    { gate: 'S1', requirements: ['REQ-022', 'REQ-023', 'REQ-024', 'REQ-025'] },
    { gate: 'S2', requirements: ['REQ-203', 'REQ-205', 'REQ-234'] },
    { gate: 'S3', requirements: ['REQ-414', 'REQ-415', 'REQ-416', 'REQ-417', 'REQ-608'] },
    { gate: 'CD-15', requirements: ['REQ-101', 'REQ-115', 'REQ-135', 'REQ-136', 'REQ-203', 'REQ-205', 'REQ-601'] },
  ].map(gate => ({ ...gate, result: testStatus === 0 ? 'contract_only' : 'failed' })),
}, null, 2)}\n`);
process.exitCode = testStatus;
