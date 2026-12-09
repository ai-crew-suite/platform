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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

const contractsOnly = process.argv.includes('--contracts-only');
const integration = !contractsOnly &&
  (process.argv.includes('--workbench') || process.env.RUN_WB36_E2E === '1');
const environment = buildEnvironment(integration);
const buildStatus = run('yarn', [
  'turbo',
  'run',
  'build',
  '--filter=@ai-crew-suite/plugin-platform-backend',
  '--filter=@ai-crew-suite/plugin-platform',
  '--filter=@ai-crew-suite/execution-worker',
  '--filter=@ai-crew-suite/token-broker',
  '--filter=@ai-crew-suite/temporal-adapter',
  '--filter=@ai-crew-suite/workflow-core',
  '--filter=@ai-crew-suite/model-adapter',
  '--filter=@ai-crew-suite/storage-postgres',
  '--filter=@ai-crew-suite/capability-adapter',
  '--filter=@ai-crew-suite/memory-adapter',
], environment);

let testStatus = buildStatus;
let fixtureStatus = 0;
let liveStatus = 0;
let liveEvidence = {};
if (buildStatus === 0) {
  if (!contractsOnly) {
    fixtureStatus = run('yarn', ['node', 'scripts/generate-replay-history-fixtures.mjs'], environment);
  }
}
if (buildStatus === 0 && fixtureStatus === 0) {
  const testArgs = [
    '--import',
    './tests/release-gates/egress-guard.mjs',
    '--test',
    './tests/release-gates/compiled-contracts.test.mjs',
  ];
  if (!contractsOnly) testArgs.push('./tests/release-gates/behavioral-gates.test.mjs');
  testStatus = run('yarn', ['node', ...testArgs], environment);
  if (testStatus === 0 && !contractsOnly) {
    testStatus = run('yarn', [
      'workspace',
      '@ai-crew-suite/temporal-adapter',
      'test:unit',
    ], environment);
  }
  if (testStatus === 0 && integration) {
    liveStatus = run('yarn', [
      'node',
      '--import',
      './tests/release-gates/egress-guard.mjs',
      '--test',
      './tests/release-gates/workbench-prerequisites.test.mjs',
    ], environment);
    if (liveStatus === 0) {
      liveEvidence = JSON.parse(await readFile(
        repoPath('artifacts/release-gates/live-stack.json'),
        'utf8',
      ));
    }
  }
}
if (fixtureStatus !== 0) testStatus = fixtureStatus;

await mkdir(resolve(root, 'artifacts/release-gates'), { recursive: true });
const requirementsByGate = [
  { gate: 'WB18', requirements: ['REQ-037', 'REQ-205'] },
  { gate: 'WB28', requirements: ['REQ-115', 'REQ-135', 'REQ-136', 'REQ-535', 'REQ-601'] },
  { gate: 'WB33', requirements: ['REQ-209', 'REQ-502', 'REQ-508', 'REQ-601', 'REQ-616'] },
  { gate: 'WB38', requirements: ['REQ-014', 'REQ-240', 'REQ-515', 'REQ-527', 'REQ-605', 'REQ-606'] },
  { gate: 'WB40', requirements: ['REQ-029', 'REQ-030', 'REQ-031', 'REQ-032', 'REQ-033', 'REQ-118', 'REQ-229', 'REQ-230', 'REQ-231', 'REQ-321'] },
  { gate: 'S1', requirements: ['REQ-022', 'REQ-023', 'REQ-024', 'REQ-025'] },
  { gate: 'S2', requirements: ['REQ-203', 'REQ-205', 'REQ-234'] },
  { gate: 'S3', requirements: ['REQ-414', 'REQ-415', 'REQ-416', 'REQ-417', 'REQ-608'] },
  { gate: 'CD-15', requirements: ['REQ-101', 'REQ-115', 'REQ-135', 'REQ-136', 'REQ-203', 'REQ-205', 'REQ-601'] },
];
const coverageNotes = {
  WB18: 'Replays the eight immutable Temporal histories warm and with a cold workflow cache.',
  WB28: 'Validates malformed definitions and activity-hosted forward migration of parked state.',
  WB33: 'Exercises public reconciliation with in-memory run storage and Temporal stubs, not a live Temporal execution.',
  WB38: 'Exercises tenant isolation across admission, API snapshots, live/replayed SSE, vector, artifacts, targets, actions and rollover projection.',
  WB40: 'Exercises cumulative budget limits, unknown usage, and compensation behavior against the production ledger adapter.',
  S1: 'Exercises the compiled model adapter and worker OTLP protobuf exporter against a local receiver.',
  S2: 'Checks worker configuration and modeled routing; Worker Deployment rollout and migration behavior are not exercised.',
  S3: 'Exercises broker pinning and the workflow AWAITING_REAUTH transition with verified signal handling.',
  'CD-15': 'Requires complete gate coverage and live workbench evidence before a GO decision.',
};
const testSuiteResult = testStatus === 0 && !contractsOnly ? 'PASS' : 'FAIL';
const completeGateCoverage = new Set([
  'WB18', 'WB28', 'WB33', 'WB38', 'WB40', 'S1', 'S2', 'S3',
]);
const gateResults = new Map(requirementsByGate.map(({ gate }) => [
  gate,
  contractsOnly
    ? 'contract_only'
    : testSuiteResult === 'FAIL'
      ? 'FAIL'
    : gate === 'CD-15'
      ? integration
        ? liveStatus === 0 ? 'PASS' : 'FAIL'
        : 'PENDING_WORKBENCH_RUN'
      : completeGateCoverage.has(gate)
        ? 'PASS'
        : 'INCOMPLETE',
]));
const hermeticBehavioralResult = contractsOnly
  ? 'not-run'
  : testSuiteResult === 'FAIL'
    ? 'FAIL'
    : [...completeGateCoverage].every(gate => gateResults.get(gate) === 'PASS')
      ? 'PASS'
      : 'INCOMPLETE';
const gateResult = gate => gateResults.get(gate);
const gates = requirementsByGate.map(gate => ({
  ...gate,
  result: gateResult(gate.gate),
  testResult: contractsOnly ? 'not-run' : testSuiteResult,
  coverageNote: coverageNotes[gate.gate],
  evidence: contractsOnly ? 'contract-only' : 'hermetic-behavioral',
}));
const requirements = Object.fromEntries(
  [...new Set(requirementsByGate.flatMap(gate => gate.requirements))].map(requirement => [
    requirement,
    {
      gates: requirementsByGate
        .filter(gate => gate.requirements.includes(requirement))
        .map(gate => gate.gate),
      result: contractsOnly
        ? 'contract_only'
        : testSuiteResult === 'FAIL'
          ? 'FAIL'
          : requirementsByGate
              .filter(gate => gate.requirements.includes(requirement))
              .every(gate => gateResults.get(gate.gate) === 'PASS')
            ? 'PASS'
            : 'INCOMPLETE',
    },
  ]),
);
const liveStackVerification = integration
  ? {
      requested: true,
      status: liveStatus === 0 ? 'PASS' : 'FAIL',
      scope: 'WB36 live workbench verification',
      ...liveEvidence,
    }
  : {
      requested: false,
      status: 'PENDING_WORKBENCH_RUN',
      scope: 'Set RUN_WB36_E2E=1 with workbench endpoints to run live server checks',
    };
await writeFile(resultsPath, `${JSON.stringify({
  schemaVersion: 2,
  mode: contractsOnly
    ? 'contracts-only'
    : integration
      ? 'workbench-live-verification'
      : 'hermetic-behavioral',
  completedAt: new Date().toISOString(),
  result: contractsOnly
    ? 'contract_only'
    : testSuiteResult === 'FAIL'
      ? 'FAIL'
      : integration
        ? liveStatus === 0 ? 'GO' : 'NO_GO'
        : 'PENDING_WORKBENCH_RUN',
  testSuiteResult: contractsOnly ? 'not-run' : testSuiteResult,
  hermeticBehavioralResult,
  liveStackVerification,
  gates,
  requirements,
}, null, 2)}\n`);
const evidenceStatus = !contractsOnly && buildStatus === 0
  ? run('yarn', ['node', 'scripts/collect-release-evidence.mjs'], environment)
  : 0;
process.exitCode = testStatus || liveStatus || evidenceStatus;
