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
const timestamp = '2026-12-09T00:00:00.000Z';
const workerIdentity = 'synthetic-release-gate';
const taskQueue = 'interpreter';
const lightQueue = 'act.light';
const counters = {
  steps: 0,
  attempts: 0,
  fanOutWidth: 0,
  concurrentCalls: 0,
  wallClockMs: 0,
  totalTokens: null,
  estimatedSpendMicros: null,
};

function payload(value) {
  return {
    metadata: { encoding: Buffer.from('json/plain').toString('base64') },
    data: Buffer.from(JSON.stringify(value)).toString('base64'),
  };
}

function makeScenario(
  id,
  initialState,
  graphIR,
  extraManifest = {},
  runId = `wb18-${id}`,
) {
  const definitionId = `wb18-${id}`;
  const manifestDigest = `synthetic-manifest-${id}`;
  const handlersDigest = 'synthetic-handlers-v1';
  const manifest = {
    manifestVersion: 1,
    definitionId,
    revision: 'v1',
    manifestDigest,
    handlersDigest,
    graphIR,
    inputJsonSchema: { type: 'object' },
    stateSchemaVersion: 1,
    requiredCapabilities: [],
    extensions: [],
    ui: {},
    ...extraManifest,
  };
  const input = {
    runId,
    identity: {
      identityVersion: 1,
      tenantRef: 'tenant-alpha',
      initiator: { kind: 'user', entityRef: 'user:synthetic' },
      connectionBindings: [],
    },
    definitionRef: { definitionId, manifestDigest, handlersDigest },
    args: [],
    manifests: [manifest],
    continuation: {
      currentNodeId: graphIR.entryNodeId,
      state: initialState,
      stateSchemaVersion: 1,
      visits: 0,
      loopIterations: [],
      operationOrdinals: [],
      parallelResults: [],
      compensationStack: [],
      logicalCounters: counters,
    },
  };
  const history = { events: [] };
  const state = { nextEventId: 1, lastWorkflowTaskCompletedEventId: undefined };

  function push(eventType, attributesName, attributes) {
    const eventId = String(state.nextEventId++);
    history.events.push({
      eventId,
      eventTime: timestamp,
      eventType,
      [attributesName]: attributes,
    });
    return eventId;
  }

  function workflowTask() {
    const scheduledEventId = push(
      'EVENT_TYPE_WORKFLOW_TASK_SCHEDULED',
      'workflowTaskScheduledEventAttributes',
      { taskQueue: { name: taskQueue }, startToCloseTimeout: '10s' },
    );
    const startedEventId = push(
      'EVENT_TYPE_WORKFLOW_TASK_STARTED',
      'workflowTaskStartedEventAttributes',
      { scheduledEventId, identity: workerIdentity },
    );
    state.lastWorkflowTaskCompletedEventId = push(
      'EVENT_TYPE_WORKFLOW_TASK_COMPLETED',
      'workflowTaskCompletedEventAttributes',
      { scheduledEventId, startedEventId, identity: workerIdentity },
    );
  }

  function activity(name, inputValue, result, options = {}) {
    const scheduledAttributes = {
      activityId: String(options.activityId),
      activityType: { name },
      taskQueue: { name: options.taskQueue ?? lightQueue },
      input: { payloads: [payload(inputValue)] },
      scheduleToCloseTimeout: '86400s',
      startToCloseTimeout: '600s',
      heartbeatTimeout: '30s',
      workflowTaskCompletedEventId: state.lastWorkflowTaskCompletedEventId,
      retryPolicy: {
        initialInterval: '1s',
        backoffCoefficient: 2,
        maximumInterval: '60s',
        maximumAttempts: 2,
      },
    };
    const scheduledEventId = push(
      'EVENT_TYPE_ACTIVITY_TASK_SCHEDULED',
      'activityTaskScheduledEventAttributes',
      scheduledAttributes,
    );
    const startedEventId = push(
      'EVENT_TYPE_ACTIVITY_TASK_STARTED',
      'activityTaskStartedEventAttributes',
      {
        scheduledEventId,
        identity: workerIdentity,
        attempt: options.failure ? 2 : 1,
        ...(options.failure ? { lastFailure: options.failure } : {}),
      },
    );
    if (options.failure) {
      push(
        'EVENT_TYPE_ACTIVITY_TASK_COMPLETED',
        'activityTaskCompletedEventAttributes',
        {
          scheduledEventId,
          startedEventId,
          identity: workerIdentity,
          result: { payloads: [payload(result)] },
        },
      );
    } else {
      push(
        'EVENT_TYPE_ACTIVITY_TASK_COMPLETED',
        'activityTaskCompletedEventAttributes',
        {
          scheduledEventId,
          startedEventId,
          identity: workerIdentity,
          result: { payloads: [payload(result)] },
        },
      );
    }
    workflowTask();
  }

  function complete(result) {
    push(
      'EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED',
      'workflowExecutionCompletedEventAttributes',
      {
        result: { payloads: [payload(result)] },
        workflowTaskCompletedEventId: state.lastWorkflowTaskCompletedEventId,
      },
    );
  }

  function fail(message) {
    push(
      'EVENT_TYPE_WORKFLOW_EXECUTION_FAILED',
      'workflowExecutionFailedEventAttributes',
      {
        failure: {
          message,
          source: 'TypeScriptSDK',
          applicationFailureInfo: { type: 'Error' },
        },
        retryState: 'RETRY_STATE_NON_RETRYABLE_FAILURE',
        workflowTaskCompletedEventId: state.lastWorkflowTaskCompletedEventId,
      },
    );
  }

  push(
    'EVENT_TYPE_WORKFLOW_EXECUTION_STARTED',
    'workflowExecutionStartedEventAttributes',
    {
      workflowType: { name: 'executeGraphWorkflow' },
      taskQueue: { name: taskQueue },
      input: { payloads: [payload(input)] },
      workflowTaskTimeout: '10s',
    },
  );
  workflowTask();
  return {
    id,
    input,
    manifest,
    history,
    state,
    push,
    workflowTask,
    activity,
    complete,
    fail,
  };
}

function operationKey(runId, nodeId, ordinal = 0) {
  return ordinal === 0 ? `${runId}:${nodeId}` : `${runId}:${nodeId}:${ordinal}`;
}

function reservationInput(runId, identity, nodeId, ordinal = 0) {
  return {
    identity,
    logicalRunId: runId,
    operationKey: operationKey(runId, nodeId, ordinal),
  };
}

function stepInput(runId, identity, definitionRef, nodeId, handlerRef, state, ordinal = 0) {
  return {
    definitionRef,
    handlersDigest: definitionRef.handlersDigest,
    nodeId,
    handlerRef,
    operationRef: operationKey(runId, nodeId, ordinal),
    identity,
    args: state,
  };
}

function settlementInput(runId, identity, nodeId, ordinal = 0) {
  const key = operationKey(runId, nodeId, ordinal);
  return {
    identity,
    logicalRunId: runId,
    operationKey: key,
    settlementId: `${key}:settlement`,
  };
}

function addStepActivities(scenario, nodeId, handlerRef, state, result = state, firstActivityId = 1) {
  const { input, activity } = scenario;
  const runId = input.runId;
  const identity = input.identity;
  const definitionRef = input.definitionRef;
  activity('reserveBudgetActivity', reservationInput(runId, identity, nodeId), {
    reserved: true,
  }, { activityId: firstActivityId });
  activity(
    'executeStepActivity',
    stepInput(runId, identity, definitionRef, nodeId, handlerRef, state),
    result,
    { activityId: firstActivityId + 1 },
  );
  activity('settleBudgetActivity', settlementInput(runId, identity, nodeId), {
    settled: true,
  }, { activityId: firstActivityId + 2 });
}

function makeApprovalScenario(id, state, nextNodeId, options = {}) {
  const approvalNodeId = options.approvalNodeId ?? 'approval-node';
  const approvalRef = options.approvalRef ?? 'release-approval';
  const scenario = makeScenario(id, state, {
    irVersion: 1,
    entryNodeId: approvalNodeId,
    nodes: [
      { id: approvalNodeId, type: 'approval', approvalRef },
      ...(nextNodeId
        ? [{ id: nextNodeId, type: 'step', handlerRef: 'resume-handler' }]
        : []),
    ],
    edges: nextNodeId
      ? [{
        sourceNodeId: approvalNodeId,
        targetNodeId: nextNodeId,
        kind: 'next',
      }]
      : [],
  }, {}, options.runId);
  scenario.approvalNodeId = approvalNodeId;
  scenario.approvalRef = approvalRef;
  return scenario;
}

function startApprovalTimer(scenario) {
  return scenario.push(
    'EVENT_TYPE_TIMER_STARTED',
    'timerStartedEventAttributes',
    {
      timerId: '1',
      startToFireTimeout: '2592000s',
      workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId,
    },
  );
}

function approvalSignalName(scenario) {
  return `approval:${scenario.approvalRef}:${scenario.input.runId}:${scenario.approvalNodeId}:1`;
}

const scenarios = [];

{
  const state = { iterations: 3, outcome: 'bounded-exit' };
  const scenario = makeScenario('loops', state, {
    irVersion: 1,
    entryNodeId: 'loop',
    nodes: [
      {
        id: 'loop',
        type: 'step',
        handlerRef: 'loop-predicate',
        boundedExit: { maxIterations: 3, exitNodeId: 'done' },
      },
      { id: 'done', type: 'step', handlerRef: 'finish-loop' },
    ],
    edges: [
      { sourceNodeId: 'loop', targetNodeId: 'loop', kind: 'loop' },
      { sourceNodeId: 'loop', targetNodeId: 'done', kind: 'exit' },
    ],
  });
  for (const [ordinal, result] of [[0, false], [1, true]]) {
    scenario.activity('evaluateChoiceActivity', {
      definitionRef: scenario.input.definitionRef,
      handlersDigest: scenario.input.definitionRef.handlersDigest,
      nodeId: 'loop',
      branchId: 'loop-exit',
      handlerRef: 'loop-predicate',
      operationRef: operationKey(scenario.input.runId, 'loop', ordinal),
      identity: scenario.input.identity,
      state,
    }, result, { activityId: ordinal + 1 });
  }
  addStepActivities(scenario, 'done', 'finish-loop', state);
  scenario.complete(state);
  scenarios.push({
    id: 'loops',
    expected: {
      initialState: state,
      workflowResult: state,
      requiredEventTypes: [
        'EVENT_TYPE_ACTIVITY_TASK_SCHEDULED',
        'EVENT_TYPE_ACTIVITY_TASK_COMPLETED',
      ],
    },
    history: scenario.history,
  });
}

{
  const state = { childRunId: 'child-synthetic-1', outcome: 'completed' };
  const scenario = makeScenario('child-workflows', state, {
    irVersion: 1,
    entryNodeId: 'child',
    nodes: [{
      id: 'child',
      type: 'subflow',
      definitionRef: {
        definitionId: 'wb18-child-target',
        manifestDigest: 'synthetic-child-manifest',
        handlersDigest: 'synthetic-child-handlers',
      },
    }],
    edges: [],
  });
  const childRunId = `${scenario.input.runId}:wb18-child-target:1`;
  const childInput = {
    runId: childRunId,
    identity: scenario.input.identity,
    definitionRef: scenario.manifest.graphIR.nodes[0].definitionRef,
    args: [state],
    logicalParentRunId: scenario.input.runId,
  };
  const initiatedEventId = scenario.push(
    'EVENT_TYPE_START_CHILD_WORKFLOW_EXECUTION_INITIATED',
    'startChildWorkflowExecutionInitiatedEventAttributes',
    {
      namespace: 'default',
      workflowId: childRunId,
      workflowType: { name: 'executeGraphWorkflow' },
      taskQueue: { name: taskQueue },
      input: { payloads: [payload(childInput)] },
      workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId,
    },
  );
  const startedEventId = scenario.push(
    'EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_STARTED',
    'childWorkflowExecutionStartedEventAttributes',
    {
      initiatedEventId,
      workflowExecution: { workflowId: childRunId, runId: 'child-run-1' },
      workflowType: { name: 'executeGraphWorkflow' },
    },
  );
  scenario.workflowTask();
  scenario.push(
    'EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_COMPLETED',
    'childWorkflowExecutionCompletedEventAttributes',
    {
      initiatedEventId,
      startedEventId,
      result: { payloads: [payload(state)] },
    },
  );
  scenario.workflowTask();
  scenario.complete(state);
  scenarios.push({
    id: 'child-workflows',
    expected: {
      initialState: state,
      workflowResult: state,
      requiredEventTypes: [
        'EVENT_TYPE_START_CHILD_WORKFLOW_EXECUTION_INITIATED',
        'EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_STARTED',
        'EVENT_TYPE_CHILD_WORKFLOW_EXECUTION_COMPLETED',
      ],
    },
    history: scenario.history,
  });
}

{
  const state = { attempts: 2, outcome: 'recovered' };
  const scenario = makeScenario('step-retries', state, {
    irVersion: 1,
    entryNodeId: 'retry-step',
    nodes: [{ id: 'retry-step', type: 'step', handlerRef: 'retry-handler' }],
    edges: [],
  });
  const runId = scenario.input.runId;
  const identity = scenario.input.identity;
  const definitionRef = scenario.input.definitionRef;
  scenario.activity('reserveBudgetActivity', reservationInput(runId, identity, 'retry-step'), {
    reserved: true,
  }, { activityId: 1 });
  scenario.activity(
    'executeStepActivity',
    stepInput(runId, identity, definitionRef, 'retry-step', 'retry-handler', state),
    state,
    {
      activityId: 2,
      failure: {
        message: 'transient synthetic failure',
        source: 'TypeScriptSDK',
        applicationFailureInfo: { type: 'Error' },
      },
    },
  );
  scenario.activity('settleBudgetActivity', settlementInput(runId, identity, 'retry-step'), {
    settled: true,
  }, { activityId: 3 });
  scenario.complete(state);
  scenarios.push({
    id: 'step-retries',
    expected: {
      initialState: state,
      workflowResult: state,
      requiredEventTypes: ['EVENT_TYPE_ACTIVITY_TASK_STARTED'],
      retryAttempt: 2,
      retryFailure: 'transient synthetic failure',
    },
    history: scenario.history,
  });
}

{
  const state = { approved: true, outcome: 'continued' };
  const scenario = makeApprovalScenario('approval-expiry-races', state);
  startApprovalTimer(scenario);
  scenario.push(
    'EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED',
    'workflowExecutionSignaledEventAttributes',
    {
      signalName: approvalSignalName(scenario),
      input: { payloads: [payload({ outcome: 'approve' })] },
      identity: 'synthetic-approver',
    },
  );
  scenario.workflowTask();
  scenario.complete(state);
  scenarios.push({
    id: 'approval-expiry-races',
    expected: {
      initialState: state,
      workflowResult: state,
      requiredEventTypes: [
        'EVENT_TYPE_TIMER_STARTED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED',
      ],
    },
    history: scenario.history,
  });
}

{
  const initialState = { start: true };
  const firstState = { firstCommitted: true };
  const scenario = makeScenario('lifo-compensation', initialState, {
    irVersion: 1,
    entryNodeId: 'write-first',
    nodes: [
      {
        id: 'write-first',
        type: 'step',
        handlerRef: 'write-first',
        config: { compensationRef: 'undo-first' },
      },
      { id: 'write-second', type: 'step', handlerRef: 'write-second' },
    ],
    edges: [{
      sourceNodeId: 'write-first',
      targetNodeId: 'write-second',
      kind: 'next',
    }],
  });
  const runId = scenario.input.runId;
  const identity = scenario.input.identity;
  const definitionRef = scenario.input.definitionRef;
  scenario.activity('reserveBudgetActivity', reservationInput(runId, identity, 'write-first'), {
    reserved: true,
  }, { activityId: 1 });
  scenario.activity(
    'executeStepActivity',
    stepInput(runId, identity, definitionRef, 'write-first', 'write-first', initialState),
    firstState,
    { activityId: 2 },
  );
  scenario.activity('settleBudgetActivity', settlementInput(runId, identity, 'write-first'), {
    settled: true,
  }, { activityId: 3 });
  scenario.activity('reserveBudgetActivity', reservationInput(runId, identity, 'write-second'), {
    reserved: false,
  }, { activityId: 4 });
  scenario.activity('compensateActivity', {
    operationKey: operationKey(runId, 'write-first'),
    nodeId: 'write-first',
    handlerRef: 'undo-first',
    identity,
  }, { outcome: 'compensated' }, { activityId: 5 });
  scenario.fail('FINOPS_BUDGET_EXCEEDED');
  scenarios.push({
    id: 'lifo-compensation',
    expected: {
      initialState,
      workflowFailure: 'FINOPS_BUDGET_EXCEEDED',
      requiredEventTypes: [
        'EVENT_TYPE_ACTIVITY_TASK_COMPLETED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_FAILED',
      ],
    },
    history: scenario.history,
  });
}

{
  const state = { cancelRequested: true, cancelObserved: true };
  const scenario = makeApprovalScenario('cooperative-cancellation', state);
  const timerStartedEventId = startApprovalTimer(scenario);
  scenario.push(
    'EVENT_TYPE_WORKFLOW_EXECUTION_CANCEL_REQUESTED',
    'workflowExecutionCancelRequestedEventAttributes',
    { cause: 'synthetic release-gate cancellation', identity: 'synthetic-client' },
  );
  scenario.workflowTask();
  scenario.push(
    'EVENT_TYPE_TIMER_CANCELED',
    'timerCanceledEventAttributes',
    {
      timerId: '1',
      startedEventId: timerStartedEventId,
      workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId,
    },
  );
  scenario.push(
    'EVENT_TYPE_WORKFLOW_EXECUTION_CANCELED',
    'workflowExecutionCanceledEventAttributes',
    { workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId },
  );
  scenarios.push({
    id: 'cooperative-cancellation',
    expected: {
      initialState: state,
      workflowCancelled: true,
      requiredEventTypes: [
        'EVENT_TYPE_TIMER_STARTED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_CANCEL_REQUESTED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_CANCELED',
      ],
    },
    history: scenario.history,
  });
}

{
  const state = {
    logicalCounters: { steps: 4, attempts: 5, totalTokens: 21 },
    nextNode: 'resume-step',
    outcome: 'rollover-preserved',
  };
  const scenario = makeApprovalScenario('continue-as-new', state, 'resume-step', {
    runId: 'r',
    approvalNodeId: 'a',
    approvalRef: 'a',
  });
  startApprovalTimer(scenario);
  const signalPayload = { payloads: [payload({})] };
  for (let index = 0; index < 8_000; index += 1) {
    scenario.push(
      'EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED',
      'workflowExecutionSignaledEventAttributes',
      {
        signalName: approvalSignalName(scenario),
        input: signalPayload,
        identity: 'a',
      },
    );
  }
  scenario.workflowTask();
  const continuationInput = {
    ...scenario.input,
    args: [],
    continuation: {
      currentNodeId: 'resume-step',
      state,
      stateSchemaVersion: 1,
      visits: 1,
      loopIterations: [],
      operationOrdinals: [],
      parallelResults: [],
      compensationStack: [],
      logicalCounters: counters,
    },
  };
  scenario.push(
    'EVENT_TYPE_WORKFLOW_EXECUTION_CONTINUED_AS_NEW',
    'workflowExecutionContinuedAsNewEventAttributes',
    {
      newExecutionRunId: 'wb18-continue-as-new-next',
      workflowType: { name: 'executeGraphWorkflow' },
      taskQueue: { name: taskQueue },
      input: { payloads: [payload(continuationInput)] },
      workflowRunTimeout: '86400s',
      workflowTaskTimeout: '10s',
      workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId,
    },
  );
  scenarios.push({
    id: 'continue-as-new',
    expected: {
      initialState: state,
      continuedAsNewNodeId: 'resume-step',
      requiredEventTypes: [
        'EVENT_TYPE_TIMER_STARTED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED',
        'EVENT_TYPE_WORKFLOW_EXECUTION_CONTINUED_AS_NEW',
      ],
    },
    history: scenario.history,
  });
}

{
  const initialState = { patch: 'candidate' };
  const scenario = makeScenario('patched-get-version-branches', initialState, {
    irVersion: 1,
    entryNodeId: 'migrate',
    nodes: [{
      id: 'migrate',
      type: 'step',
      handlerRef: 'migration-step',
      config: {
        sourceRevision: 1,
        targetRevision: 2,
        handlerRef: 'migration:1:2',
      },
    }],
    edges: [],
  }, {
    migrations: [{
      fromRevision: '1',
      toRevision: '2',
      handlerRef: 'migration:1:2',
    }],
  });
  const patchId = `state-migration:${scenario.input.definitionRef.handlersDigest}`;
  scenario.push(
    'EVENT_TYPE_MARKER_RECORDED',
    'markerRecordedEventAttributes',
    {
      markerName: 'core_patch',
      details: { 'patch-data': { payloads: [payload({ id: patchId, deprecated: false })] } },
      workflowTaskCompletedEventId: scenario.state.lastWorkflowTaskCompletedEventId,
    },
  );
  const migratedState = { ...initialState, version: 2 };
  scenario.activity('migrateStateActivity', {
    definitionRef: scenario.input.definitionRef,
    sourceRevision: 1,
    targetRevision: 2,
    handlerRef: 'migration:1:2',
    state: initialState,
    stateSchema: {},
  }, migratedState, { activityId: 1 });
  const result = { ...migratedState, outcome: 'candidate-branch' };
  addStepActivities(scenario, 'migrate', 'migration-step', migratedState, result, 2);
  scenario.complete(result);
  scenarios.push({
    id: 'patched-get-version-branches',
    expected: {
      initialState,
      workflowResult: result,
      requiredEventTypes: [
        'EVENT_TYPE_MARKER_RECORDED',
        'EVENT_TYPE_ACTIVITY_TASK_SCHEDULED',
      ],
    },
    history: scenario.history,
  });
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
index.scenarioManifestSha256 = createHash('sha256')
  .update(JSON.stringify(scenarios.map(({ id, expected }) => ({ id, expected }))))
  .digest('hex');

await mkdir(outputDirectory, { recursive: true });
for (const scenario of scenarios) {
  const fixture = {
    fixtureVersion: 1,
    immutable: true,
    artifactType: 'temporal-json-history',
    scenario: scenario.id,
    replayCut: 'scenario-specific-history',
    expected: scenario.expected,
    history: scenario.history,
  };
  const prettyFixture = JSON.stringify(fixture, null, 2);
  const serializedFixture = scenario.id === 'continue-as-new'
    ? JSON.stringify({
      ...fixture,
      history: { ...fixture.history, events: [] },
    }, null, 2).replace(
      '"events": []',
      `"events": [\n      ${scenario.history.events
        .map(event => JSON.stringify(event))
        .join(',\n      ')}\n    ]`,
    )
    : prettyFixture;
  await writeFile(resolve(outputDirectory, `${scenario.id}.json`), `${serializedFixture}\n`);
}
await writeFile(
  resolve(outputDirectory, 'index.json'),
  `${JSON.stringify(index, null, 2)}\n`,
);
