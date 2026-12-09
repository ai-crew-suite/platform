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
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client, Connection } from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { Pool } from 'pg';
import {
  PlatformError,
  createTenantRef,
  toNodeErrorEnvelope,
} from '@ai-crew-suite/workflow-core';
import {
  PostgresFinOpsLedgerStore,
  PostgresRunStore,
  migrate,
} from '@ai-crew-suite/storage-postgres';
import { createMigrationActivity } from '@ai-crew-suite/temporal-adapter/worker';

const stateSchema = {
  type: 'object',
  properties: {
    approved: { type: 'boolean' },
    version: { type: 'number' },
  },
  required: ['approved', 'version'],
  additionalProperties: false,
};

function makeWorkflowInput(runId, identity, stateSchemaVersion, migrations, continuation) {
  const definitionId = `wb36-${runId}`;
  const definitionRef = {
    definitionId,
    manifestDigest: `manifest-${runId}`,
    handlersDigest: 'wb36-handlers-v1',
  };
  const manifest = {
    manifestVersion: 1,
    ...definitionRef,
    revision: 'wb36-v1',
    graphIR: {
      irVersion: 1,
      entryNodeId: 'step',
      nodes: [{ id: 'step', type: 'step', handlerRef: 'step-handler' }],
      edges: [],
    },
    inputJsonSchema: { type: 'object' },
    outputJsonSchema: stateSchemaVersion === 1 ? { type: 'object' } : stateSchema,
    stateSchemaVersion,
    migrations,
    requiredCapabilities: [],
    extensions: [],
    ui: {},
  };
  return {
    runId,
    identity,
    definitionRef,
    args: [],
    manifests: [manifest],
    ...(continuation === undefined ? {} : { continuation }),
  };
}

test('WB36 live workbench migrates parked state, verifies reauth, and uses the production PostgreSQL ledger', async () => {
  assert.equal(process.env.RUN_WB36_E2E, '1');
  const databaseUrl = process.env.WB36_POSTGRES_URL;
  const temporalAddress = process.env.WB36_TEMPORAL_ADDRESS;
  assert.ok(databaseUrl);
  assert.ok(temporalAddress);

  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  let nativeConnection;
  let clientConnection;
  let workers = [];
  let workerRuns = [];
  try {
    await migrate(pool);
    assert.equal((await pool.query('SELECT 1 AS wb36_ready')).rows[0]?.wb36_ready, 1);

    const ledger = new PostgresFinOpsLedgerStore(pool);
    const runStore = new PostgresRunStore(pool);
    const tenantRef = `tenant-wb36-${randomUUID()}`;
    const logicalRunId = `wb36-ledger-${randomUUID()}`;
    await runStore.insertAdmission({
      tenantRef,
      principalRef: 'user:default/wb36-ledger',
      idempotencyKey: `wb36-ledger-${randomUUID()}`,
      runId: logicalRunId,
      requestPayloadDigest: 'wb36-ledger-request',
      runIdentity: {
        identityVersion: 1,
        tenantRef,
        initiator: { kind: 'user', entityRef: 'user:default/wb36-ledger' },
        connectionBindings: [],
      },
      approvalState: {},
      policySnapshot: {},
      pinnedManifestRef: 'wb36-ledger:v1',
    });
    const limits = {
      maxSpend: { amountMicros: '10', currency: 'USD' },
      maxTotalTokens: 10,
      maxSteps: 10,
      maxWallClockMs: 60_000,
      maxFanOutWidth: 3,
      maxConcurrentCalls: 2,
      maxTotalAttempts: 10,
    };
    const reservation = {
      tenantRef,
      logicalRunId,
      reservationId: 'unknown-usage',
      estimatedCost: { amountMicros: '2', currency: 'USD' },
      maxTokens: 4,
      steps: 1,
      elapsedWallClockMs: 1,
      fanOutWidth: 1,
      concurrentCalls: 1,
      attempts: 1,
    };
    await assert.rejects(ledger.reserveMany(limits, [{
      ...reservation,
      reservationId: 'preflight-rejection',
      estimatedCost: { amountMicros: '11', currency: 'USD' },
    }]), error => error.code === 'FINOPS_BUDGET_EXCEEDED');
    const [reserved] = await ledger.reserveMany(limits, [reservation]);
    await ledger.settle({
      ...reserved,
      settlementId: 'unknown-usage-settlement',
      usage: {
        status: 'UNKNOWN',
        inputTokens: null,
        outputTokens: null,
        estimatedCost: null,
      },
    });
    const usage = await ledger.getUsageSummary(tenantRef, logicalRunId);
    assert.deepEqual(usage.unknownUsage, { present: true, count: 1 });
    assert.equal(usage.totalTokens, null);
    assert.equal(usage.settledCost, null);

    nativeConnection = await NativeConnection.connect({ address: temporalAddress });
    clientConnection = await Connection.connect({ address: temporalAddress });
    const client = new Client({
      connection: clientConnection,
      namespace: process.env.WB36_TEMPORAL_NAMESPACE ?? 'default',
    });
    const systemInfo = await clientConnection.workflowService.getSystemInfo({});
    assert.ok(systemInfo.serverVersion);

    let reauthActivityCalls = 0;
    const activities = {
      reserveBudgetActivity: async () => ({ reserved: true }),
      settleBudgetActivity: async () => ({ settled: true }),
      executeStepActivity: async input => {
        if (input.nodeId === 'reauth-step' && reauthActivityCalls++ === 0) {
          return toNodeErrorEnvelope(new PlatformError('AWAITING_REAUTH'));
        }
        return input.args;
      },
      migrateStateActivity: createMigrationActivity('wb36-handlers-v1', {
        'migration:1:2': state => ({ ...state, version: 2 }),
      }),
      verifyReauthActivity: async input => {
        const binding = input.identity.connectionBindings.find(candidate =>
          candidate.connectionId === input.connectionId,
        );
        if (!binding || input.connectionId !== input.expectedConnectionId) {
          return { outcome: 'connector_changed' };
        }
        if (input.consentRef !== 'wb36-consent-reference') {
          return { outcome: 'flow_mismatch' };
        }
        return { outcome: 'verified' };
      },
    };
    const taskQueue = `wb36-${randomUUID()}`;
    const namespace = process.env.WB36_TEMPORAL_NAMESPACE ?? 'default';
    const workflowsPath = fileURLToPath(
      import.meta.resolve('@ai-crew-suite/temporal-adapter/workflow'),
    );
    workers = await Promise.all(['interpreter', 'act.light'].map(async queue =>
      Worker.create({
        connection: nativeConnection,
        namespace,
        taskQueue: queue === 'interpreter' ? taskQueue : 'act.light',
        ...(queue === 'interpreter' ? { workflowsPath } : {}),
        activities,
        maxCachedWorkflows: 0,
      }),
    ));
    workerRuns = workers.map(worker => worker.run());

    const migrationRunId = `wb36-migration-${randomUUID()}`;
    const migrationIdentity = {
      identityVersion: 1,
      tenantRef: createTenantRef('tenant-wb36-migration'),
      initiator: { kind: 'user', entityRef: 'user:default/wb36' },
      connectionBindings: [],
    };
    const migrationInput = makeWorkflowInput(
      migrationRunId,
      migrationIdentity,
      2,
      [{ fromRevision: 1, toRevision: 2, handlerRef: 'migration:1:2' }],
      {
        currentNodeId: 'step',
        state: { approved: true },
        stateSchemaVersion: 1,
        visits: 0,
        loopIterations: [],
        operationOrdinals: [],
        parallelResults: [],
      },
    );
    const migrated = await client.workflow.execute('executeGraphWorkflow', {
      workflowId: migrationRunId,
      taskQueue,
      args: [migrationInput],
    });
    assert.deepEqual(migrated, { approved: true, version: 2 });

    const reauthRunId = `wb36-reauth-${randomUUID()}`;
    const reauthIdentity = {
      ...migrationIdentity,
      connectionBindings: [{
        connectionId: 'wb36-connection',
        providerInstanceId: 'wb36-provider',
        standing: 'user',
      }],
    };
    const reauthInput = makeWorkflowInput(
      reauthRunId,
      reauthIdentity,
      1,
      [],
    );
    reauthInput.manifests[0].graphIR.entryNodeId = 'reauth-step';
    reauthInput.manifests[0].graphIR.nodes[0].id = 'reauth-step';
    const reauthHandle = await client.workflow.start('executeGraphWorkflow', {
      workflowId: reauthRunId,
      taskQueue,
      args: [reauthInput],
    });
    let awaitingReauth = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await reauthHandle.query('getExecutionStatus') === 'AWAITING_REAUTH') {
        awaitingReauth = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(awaitingReauth, true);
    await reauthHandle.signal('reauthCompleted', {
      connectionId: 'wb36-connection',
      consentRef: 'wb36-consent-reference',
    });
    assert.deepEqual(await reauthHandle.result(), []);
    assert.equal(reauthActivityCalls, 2);

    const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
    await mkdir(resolve(root, 'artifacts/release-gates'), { recursive: true });
    await writeFile(resolve(root, 'artifacts/release-gates/live-stack.json'), `${JSON.stringify({
      temporalServerVersion: systemInfo.serverVersion,
      migrationWorkflowId: migrationRunId,
      reauthWorkflowId: reauthRunId,
      postgresLedgerTenant: tenantRef,
      postgresLedgerRun: logicalRunId,
    }, null, 2)}\n`);
  } finally {
    for (const worker of workers) worker.shutdown();
    if (workerRuns.length > 0) await Promise.all(workerRuns);
    await nativeConnection?.close();
    await clientConnection?.close();
    await pool.end();
  }
});
