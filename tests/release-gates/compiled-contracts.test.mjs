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
import assert from 'node:assert/strict';
import http, { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';
import { Worker } from '@temporalio/worker';
import {
  createRunEventId,
  decodeRunEventCursor,
  encodeRunEventCursor,
  createTenantRef,
  PlatformError,
  validateGraphIR,
} from '@ai-crew-suite/workflow-core';
import { deriveWorkflowId } from '@ai-crew-suite/temporal-adapter/client';
import {
  validateWorkerRuntimeConfig,
  REQUIRED_QUEUE_POLLER_FLOOR,
  OptionalSpanProcessor,
} from '@ai-crew-suite/execution-worker';
import {
  validateTokenBrokerRuntimeConfig,
} from '@ai-crew-suite/token-broker';
import {
  createInternalRouter,
  validateManifestPayload,
  rejectPrototypeKeys,
  redactRunEventPayload,
} from '@ai-crew-suite/plugin-platform-backend';

const allowedEnvironment = new Set([
  'BERRY_BIN_FOLDER',
  'CI',
  'COREPACK_ENABLE_DOWNLOAD_PROMPT',
  'COREPACK_ROOT',
  'HOME',
  'INIT_CWD',
  'LANG',
  'NODE_TEST_CONTEXT',
  'NODE_ENV',
  'NODE_OPTIONS',
  'npm_config_user_agent',
  'npm_execpath',
  'npm_node_execpath',
  'npm_package_json',
  'npm_package_name',
  'npm_package_version',
  'PATH',
  'PROJECT_CWD',
  'PWD',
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

test('WB36 process environment contains only explicit allowlisted keys', () => {
  assert.deepEqual(
    Object.keys(process.env).filter(key => !allowedEnvironment.has(key)),
    [],
  );
  for (const key of Object.keys(process.env)) {
    if (/token|secret|password|credential|api[_-]?key/i.test(key)) {
      assert.fail(`Credential-shaped environment key reached the gate: ${key}`);
    }
  }
});

test('WB36 egress guard rejects non-local, non-allowlisted origins', async () => {
  await assert.rejects(fetch('https://example.invalid'), /WB36_EGRESS_BLOCKED/);
  assert.throws(() => http.request('https://example.invalid'), /WB36_EGRESS_BLOCKED/);
});

test('WB18 declares versioned synthetic Temporal history fixtures and cold replay entry point', async () => {
  assert.equal(typeof Worker.runReplayHistories, 'function');
  assert.equal(typeof Worker.create, 'function');
  const fixture = JSON.parse(await readFile(
    new URL('../../fixtures/replay-histories/v1/index.json', import.meta.url),
    'utf8',
  ));
  assert.equal(fixture.fixtureVersion, 1);
  assert.equal(fixture.immutable, true);
  assert.equal(fixture.artifactType, 'synthetic-temporal-history-index');
  assert.deepEqual(
    fixture.scenarios.map(scenario => scenario.id),
    [
      'loops',
      'child-workflows',
      'step-retries',
      'approval-expiry-races',
      'lifo-compensation',
      'cooperative-cancellation',
      'continue-as-new',
      'patched-get-version-branches',
    ],
  );
});

test('WB28 strict payload checks reject invalid input before dispatch', () => {
  const graph = {
    irVersion: 1,
    entryNodeId: 'start',
    nodes: [{ id: 'start', type: 'step', handlerRef: 'step:start' }],
    edges: [],
  };
  assert.ok(validateGraphIR({ ...graph, features: ['unsupported-feature'] })
    .some(diagnostic => diagnostic.code === 'UNIMPLEMENTED_V1_FEATURE'));
  assert.ok(validateGraphIR({
    ...graph,
    nodes: [...graph.nodes, { id: 'start', type: 'step', handlerRef: 'duplicate' }],
  }).some(diagnostic => diagnostic.code === 'DUPLICATE_NODE_ID'));
  assert.ok(validateGraphIR({
    ...graph,
    edges: [{ sourceNodeId: 'missing', targetNodeId: 'start' }],
  }).some(diagnostic => diagnostic.code === 'DANGLING_EDGE'));
  assert.throws(
    () => validateManifestPayload(
      { inputJsonSchema: { type: 'object', required: ['prompt'] } },
      {},
    ),
    /Missing required input field/,
  );
  assert.throws(
    () => rejectPrototypeKeys(JSON.parse('{"input":{"__proto__":{"unsafe":true}}}')),
    /Prototype key rejected/,
  );
});

test('WB33 deterministic workflow IDs bind tenant and idempotency key', () => {
  const first = deriveWorkflowId('tenant-a', 'request-1');
  assert.equal(first, deriveWorkflowId('tenant-a', 'request-1'));
  assert.notEqual(first, deriveWorkflowId('tenant-b', 'request-1'));
  assert.notEqual(first, deriveWorkflowId('tenant-a', 'request-2'));
});

test('WB38 cursors are tenant-scoped and redacted events disclose no credentials', () => {
  const tenantA = createTenantRef('tenant-a');
  const cursor = encodeRunEventCursor({
    tenantRef: tenantA,
    runId: 'identical-run-id',
    seq: 4,
  });
  assert.equal(createRunEventId({
    tenantRef: tenantA,
    runId: 'identical-run-id',
    seq: 4,
  }), cursor);
  assert.throws(() => decodeRunEventCursor(cursor, {
    tenantRef: createTenantRef('tenant-b'),
    runId: 'identical-run-id',
  }), /different tenant or run/);
  assert.deepEqual(
    redactRunEventPayload({ accessToken: 'secret', safe: { value: 'ok' } }),
    { accessToken: '[REDACTED]', safe: { value: 'ok' } },
  );
});

test('WB40 budget failures remain typed and non-retryable', () => {
  const error = new PlatformError('FINOPS_BUDGET_EXCEEDED');
  assert.equal(error.code, 'FINOPS_BUDGET_EXCEEDED');
  assert.equal(error.disposition, 'terminal');
});

test('S2 worker configuration preserves required queue poller floor', () => {
  const config = validateWorkerRuntimeConfig({
    temporal: { address: '127.0.0.1:7233', tls: true },
    namespace: 'default',
    deploymentName: 'release-gate',
    buildId: 'candidate',
    taskQueues: ['interpreter', 'act.capability'],
    healthPort: 19080,
    revisionRegisterUrl: 'http://127.0.0.1:19081/internal/v1/revisions/register',
    internalServiceToken: 'synthetic-only',
    tokenBrokerVerificationUrl: 'http://127.0.0.1:19082/internal/v1/connections/verify-reauth',
    authorizationEvaluateUrl: 'http://127.0.0.1:19081/internal/v1/authorize/evaluate',
    pollerReplicasByQueue: { interpreter: 1, 'act.capability': 1 },
  });
  assert.equal(REQUIRED_QUEUE_POLLER_FLOOR, 1);
  assert.deepEqual(config.pollerReplicasByQueue, {
    interpreter: 1,
    'act.capability': 1,
  });
});

test('S3 broker requires distinct internal and break-glass principals', () => {
  assert.throws(() => validateTokenBrokerRuntimeConfig({
    port: 19082,
    internalServiceToken: 'synthetic',
    breakGlassToken: 'synthetic',
  }), /distinct BREAK_GLASS_TOKEN/);
  assert.equal(validateTokenBrokerRuntimeConfig({
    port: 19082,
    internalServiceToken: 'synthetic-internal',
    breakGlassToken: 'synthetic-admin',
  }).port, 19082);
});

test('S1 W3C trace context propagates parent trace identity', async () => {
  const { ROOT_CONTEXT, trace } = await import('@opentelemetry/api');
  const { W3CTraceContextPropagator } = await import('@opentelemetry/core');
  const traceId = '0123456789abcdef0123456789abcdef';
  const spanId = '0123456789abcdef';
  const propagator = new W3CTraceContextPropagator();
  const carrier = {};
  const setter = { set(target, key, value) { target[key] = value; } };
  const getter = { get(target, key) { return target[key]; }, keys: target => Object.keys(target) };
  propagator.inject(trace.setSpanContext(ROOT_CONTEXT, {
    traceId,
    spanId,
    traceFlags: 1,
  }), carrier, setter);
  assert.equal(carrier.traceparent, `00-${traceId}-${spanId}-01`);
  const propagated = trace.getSpanContext(
    propagator.extract(ROOT_CONTEXT, carrier, getter),
  );
  assert.equal(propagated?.traceId, traceId);
  assert.equal(propagated?.spanId, spanId);
});

test('S1 OTLP outage and queue overflow remain bounded and observable', async () => {
  const callbacks = [];
  const dropped = [];
  const exporter = {
    export(_spans, callback) {
      if (callbacks.length === 0) callbacks.push(callback);
      else callback({ code: 0 });
    },
    async shutdown() {},
  };
  const processor = new OptionalSpanProcessor(exporter, {
    maxQueueSize: 2,
    maxExportBatchSize: 1,
    scheduledDelayMillis: 60_000,
    exportTimeoutMillis: 100,
  }, {
    add(count, attributes) {
      dropped.push({ count, reason: attributes.reason });
    },
  });
  processor.onEnd({ name: 'synthetic-parent' });
  processor.onEnd({ name: 'synthetic-child' });
  processor.onEnd({ name: 'overflow' });
  processor.onEnd({ name: 'second-overflow' });
  assert.deepEqual(dropped, [{ count: 1, reason: 'queue_full' }]);
  callbacks[0]({ code: 1 });
  await processor.forceFlush();
  assert.deepEqual(dropped, [
    { count: 1, reason: 'queue_full' },
    { count: 1, reason: 'export_failed' },
  ]);
  await processor.shutdown();
});

test('S3 Backstage bridge filters service standing and discloses attribution', async () => {
  const app = express();
  app.use(createInternalRouter({
    revisionStore: {},
    runStore: {
      async getRun(tenantRef, runId) {
        return {
          applicationOwned: { tenantRef, runId, principalRef: 'user:default/alice' },
        };
      },
    },
    verifyServiceAuth: async () => true,
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const endpoint = `http://127.0.0.1:${address.port}/internal/v1/authorize/evaluate`;
    const permitted = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-a',
        runId: 'same-shaped-run',
        surface: 'Catalog',
        principalType: 'service',
      }),
    });
    assert.equal(permitted.status, 200);
    assert.match((await permitted.json()).standingDisclosure, /service standing is disclosed/);
    const denied = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 'tenant-a',
        runId: 'same-shaped-run',
        surface: 'TechDocs',
        action: 'edit',
        principalType: 'service',
      }),
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).authorized, false);
  } finally {
    await new Promise((resolve, reject) => server.close(error =>
      error ? reject(error) : resolve(),
    ));
  }
});

test('compiled worker package exports an executable workflow artifact', async () => {
  const entry = import.meta.resolve('@ai-crew-suite/execution-worker');
  assert.match(new URL(entry).pathname, /execution-worker\/dist\/index\.js$/);
});
