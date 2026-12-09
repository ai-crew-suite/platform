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
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWalkingSkeletonFixture } from '@ai-crew-suite/execution-worker';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const resultsFile = resolve(root, 'artifacts/release-gates/results.json');
const outputDirectory = resolve(root, 'artifacts/release-evidence');

async function hashDirectory(directory) {
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const target = resolve(path, entry.name);
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile()) files.push(target);
    }
  }
  await visit(directory);
  files.sort((left, right) => left.localeCompare(right));
  const digest = createHash('sha256');
  for (const file of files) {
    digest.update(relative(directory, file).split(sep).join('/'));
    digest.update('\0');
    digest.update(await readFile(file));
    digest.update('\0');
  }
  return digest.digest('hex');
}

async function packageVersion(packageName) {
  const packageJson = require.resolve(`${packageName}/package.json`);
  const metadata = JSON.parse(await readFile(packageJson, 'utf8'));
  return metadata.version;
}

const results = JSON.parse(await readFile(resultsFile, 'utf8'));
const workerArtifact = resolve(root, 'apps/execution-worker/dist');
const manifest = createWalkingSkeletonFixture().manifest;
const temporalServer = process.env.WB36_TEMPORAL_SERVER_VERSION ?? null;
const missingFullEvidence = results.gates
  .filter(gate => gate.result !== 'PASS')
  .map(gate => gate.gate);
if (!temporalServer) missingFullEvidence.push('TEMPORAL_SERVER_VERSION');
if (!results.workbenchConfirmation?.requested ||
    results.workbenchConfirmation.status !== 'connectivity-confirmed') {
  missingFullEvidence.push('WORKBENCH_TEMPORAL_POSTGRES_CONFIRMATION');
}
missingFullEvidence.push('WB36_FULL_ROLLOUT_AND_MIGRATION_EVIDENCE');
const complete = missingFullEvidence.length === 0;
const evidence = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  mode: results.mode,
  decision: complete ? 'GO' : 'NO_GO_EVIDENCE_INCOMPLETE',
  artifacts: {
    manifestDigest: manifest.manifestDigest,
    handlersDigest: await hashDirectory(workerArtifact),
    bundles: {
      pluginPlatformBackend: await hashDirectory(resolve(root, 'plugins/platform-backend/dist')),
      pluginPlatform: await hashDirectory(resolve(root, 'plugins/platform/dist')),
      executionWorker: await hashDirectory(workerArtifact),
      tokenBroker: await hashDirectory(resolve(root, 'apps/token-broker/dist')),
      temporalAdapter: await hashDirectory(resolve(root, 'packages/temporal-adapter/dist')),
    },
  },
  versions: {
    temporalSdk: await packageVersion('@temporalio/worker'),
    temporalServer,
  },
  hermeticBehavioralResult: results.hermeticBehavioralResult ?? results.result,
  testSuiteResult: results.testSuiteResult ?? results.result,
  workbenchConfirmation: results.workbenchConfirmation ?? {
    requested: false,
    status: 'not-recorded',
  },
  gates: results.gates,
  requirements: results.requirements ?? {},
  goNoGo: {
    complete,
    missingFullEvidence,
  },
};

await mkdir(outputDirectory, { recursive: true });
await writeFile(resolve(outputDirectory, 'release-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
const markdown = [
  '# Release Evidence',
  '',
  `- Mode: ${evidence.mode}`,
  `- Decision: ${evidence.decision}`,
  `- Manifest digest: \`${evidence.artifacts.manifestDigest}\``,
  `- Handler bundle digest: \`${evidence.artifacts.handlersDigest}\``,
  `- Temporal SDK: \`${evidence.versions.temporalSdk}\``,
  `- Temporal server: \`${evidence.versions.temporalServer ?? 'not recorded'}\``,
  `- Hermetic behavioral gates: **${evidence.hermeticBehavioralResult}**`,
  `- Behavioral test suite: **${evidence.testSuiteResult}**`,
  `- Live workbench Temporal/PostgreSQL confirmation: **${evidence.workbenchConfirmation.status}**`,
  '',
  '| Gate | Requirements | Result | Test suite | Coverage note |',
  '| --- | --- | --- | --- | --- |',
  ...evidence.gates.map(gate =>
    `| ${gate.gate} | ${gate.requirements.join(', ')} | ${gate.result} | ${gate.testResult} | ${gate.coverageNote} |`,
  ),
  '',
  `GO evidence complete: **${evidence.goNoGo.complete ? 'yes' : 'no'}**`,
  ...(evidence.goNoGo.complete
    ? []
    : [`Missing full evidence: ${evidence.goNoGo.missingFullEvidence.join(', ')}`]),
  '',
].join('\n');
await writeFile(resolve(outputDirectory, 'release-evidence.md'), markdown);
