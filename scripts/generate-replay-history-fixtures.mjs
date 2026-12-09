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
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outputDirectory = resolve(root, 'fixtures/replay-histories/v1');
const scenarios = [
  {
    id: 'loops',
    state: { iterations: 3, outcome: 'bounded-exit' },
  },
  {
    id: 'child-workflows',
    state: { childRunId: 'child-synthetic-1', outcome: 'completed' },
  },
  {
    id: 'step-retries',
    state: { attempts: 2, outcome: 'recovered' },
  },
  {
    id: 'approval-expiry-races',
    state: { expiryWon: true, lateDecisionIgnored: true },
  },
  {
    id: 'lifo-compensation',
    state: { compensationOrder: ['step-2', 'step-1'], outcome: 'rolled-back' },
  },
  {
    id: 'cooperative-cancellation',
    state: { cancelRequested: true, cancelObserved: true },
  },
  {
    id: 'continue-as-new',
    state: {
      logicalCounters: { steps: 4, attempts: 5, totalTokens: 21 },
      nextNode: 'resume-step',
      outcome: 'rollover-preserved',
    },
  },
  {
    id: 'patched-get-version-branches',
    state: { patched: true, version: 2, outcome: 'candidate-branch' },
  },
];

function payload(value) {
  return {
    metadata: {
      encoding: Buffer.from('json/plain').toString('base64'),
    },
    data: Buffer.from(JSON.stringify(value)).toString('base64'),
  };
}

function makeHistory(input, output) {
  const timestamp = '2026-12-09T00:00:00.000Z';
  return {
    events: [
      {
        eventId: '1',
        eventTime: timestamp,
        eventType: 'EVENT_TYPE_WORKFLOW_EXECUTION_STARTED',
        workflowExecutionStartedEventAttributes: {
          workflowType: { name: 'executeGraphWorkflow' },
          taskQueue: { name: 'interpreter' },
          input: { payloads: [payload(input)] },
          workflowTaskTimeout: '10s',
        },
      },
      {
        eventId: '2',
        eventTime: timestamp,
        eventType: 'EVENT_TYPE_WORKFLOW_TASK_SCHEDULED',
        workflowTaskScheduledEventAttributes: {
          taskQueue: { name: 'interpreter' },
          startToCloseTimeout: '10s',
        },
      },
      {
        eventId: '3',
        eventTime: timestamp,
        eventType: 'EVENT_TYPE_WORKFLOW_TASK_STARTED',
        workflowTaskStartedEventAttributes: {
          scheduledEventId: '2',
          identity: 'synthetic-release-gate',
        },
      },
      {
        eventId: '4',
        eventTime: timestamp,
        eventType: 'EVENT_TYPE_WORKFLOW_TASK_COMPLETED',
        workflowTaskCompletedEventAttributes: {
          scheduledEventId: '2',
          startedEventId: '3',
          identity: 'synthetic-release-gate',
        },
      },
      {
        eventId: '5',
        eventTime: timestamp,
        eventType: 'EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED',
        workflowExecutionCompletedEventAttributes: {
          result: { payloads: [payload(output)] },
          workflowTaskCompletedEventId: '4',
        },
      },
    ],
  };
}

const index = {
  fixtureVersion: 1,
  immutable: true,
  artifactType: 'synthetic-temporal-history-index',
  scope: 'synthetic',
  scenarios: scenarios.map(({ id }) => ({
    id,
    path: `${id}.json`,
  })),
};
const manifestDigest = createHash('sha256')
  .update(JSON.stringify(scenarios))
  .digest('hex');
index.scenarioManifestSha256 = manifestDigest;

await mkdir(outputDirectory, { recursive: true });
for (const scenario of scenarios) {
  const input = {
    runId: `wb18-${scenario.id}`,
    identity: {
      identityVersion: 1,
      tenantRef: 'tenant-alpha',
      initiator: { kind: 'user', entityRef: 'user:synthetic' },
      connectionBindings: [],
    },
    definitionRef: {
      definitionId: `wb18-${scenario.id}`,
      manifestDigest: 'synthetic-manifest-v1',
      handlersDigest: 'synthetic-handlers-v1',
    },
    args: [],
    manifests: [{
      manifestVersion: 1,
      definitionId: `wb18-${scenario.id}`,
      revision: 'v1',
      manifestDigest: 'synthetic-manifest-v1',
      handlersDigest: 'synthetic-handlers-v1',
      graphIR: {
        irVersion: 1,
        entryNodeId: 'completed',
        nodes: [],
        edges: [],
      },
      inputJsonSchema: { type: 'object' },
      stateSchemaVersion: 1,
      requiredCapabilities: [],
      extensions: [],
      ui: {},
    }],
    continuation: {
      currentNodeId: '',
      state: scenario.state,
      visits: 0,
      loopIterations: [],
      operationOrdinals: [],
      parallelResults: [],
      logicalCounters: {
        steps: 0,
        attempts: 0,
        fanOutWidth: 0,
        concurrentCalls: 0,
        wallClockMs: 0,
        totalTokens: null,
        estimatedSpendMicros: null,
      },
    },
  };
  const fixture = {
    fixtureVersion: 1,
    immutable: true,
    artifactType: 'temporal-json-history',
    scenario: scenario.id,
    replayCut: 'pre-continuation-state',
    expected: {
      preContinuationState: scenario.state,
      workflowResult: scenario.state,
    },
    history: makeHistory(input, scenario.state),
  };
  await writeFile(
    resolve(outputDirectory, `${scenario.id}.json`),
    `${JSON.stringify(fixture, null, 2)}\n`,
  );
}
await writeFile(
  resolve(outputDirectory, 'index.json'),
  `${JSON.stringify(index, null, 2)}\n`,
);
