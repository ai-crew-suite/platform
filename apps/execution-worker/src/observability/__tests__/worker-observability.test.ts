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
import { ExportResultCode } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { describe, expect, it, vi } from 'vitest';
import {
  resolveWorkerTelemetryConfig,
  validateWorkerRuntimeConfig,
  verifyInferenceReadiness,
  type WorkerRuntimeConfig,
} from '../../main.js';
import { projectMetricAttributes } from '../metric-attributes.js';
import {
  OptionalSpanProcessor,
  type DroppedSpanCounter,
} from '../optional-span-processor.js';

const config: WorkerRuntimeConfig = {
  temporal: { address: 'temporal:7233', tls: true },
  namespace: 'default',
  deploymentName: 'execution',
  buildId: 'w03-test',
  taskQueues: ['interpreter'],
  healthPort: 8080,
  tenantRef: 'tenant-a',
  revisionRegisterUrl: 'http://control/internal/v1/revisions/register',
  internalServiceToken: 'internal-token',
  tokenBrokerVerificationUrl: 'http://broker/internal/v1/connections/verify-reauth',
  authorizationEvaluateUrl: 'http://control/internal/v1/authorize/evaluate',
};

describe('worker optional telemetry and readiness', () => {
  it('[REQ-023] bounds exporter buffering, records drops, and isolates collector failures', async () => {
    const callbacks: Array<(result: { code: number }) => void> = [];
    const batches: ReadableSpan[][] = [];
    const exporter: SpanExporter = {
      export: vi.fn((spans, callback) => {
        batches.push(spans);
        if (batches.length === 1) callbacks.push(callback);
        else callback({ code: ExportResultCode.SUCCESS });
      }),
      shutdown: vi.fn(async () => undefined),
    };
    const drops: Array<{ count: number; reason: string }> = [];
    const counter: DroppedSpanCounter = {
      add: (count, attributes) => drops.push({ count, reason: attributes.reason }),
    };
    const processor = new OptionalSpanProcessor(exporter, {
      maxQueueSize: 2,
      maxExportBatchSize: 1,
      scheduledDelayMillis: 60_000,
      exportTimeoutMillis: 100,
    }, counter);

    const span = Object.freeze({});
    Reflect.apply(processor.onEnd, processor, [span]);
    Reflect.apply(processor.onEnd, processor, [span]);
    Reflect.apply(processor.onEnd, processor, [span]);
    Reflect.apply(processor.onEnd, processor, [span]);
    expect(batches).toHaveLength(1);
    expect(drops).toEqual([{ count: 1, reason: 'queue_full' }]);

    callbacks[0]!({ code: ExportResultCode.FAILED });
    await processor.forceFlush();
    expect(batches).toHaveLength(3);
    expect(drops).toEqual([
      { count: 1, reason: 'queue_full' },
      { count: 1, reason: 'export_failed' },
    ]);
    await processor.shutdown();
  });

  it('[REQ-025] strips high-cardinality and URL labels and counts the overflow', () => {
    const overflow = vi.fn();
    const labels = projectMetricAttributes({
      'service.name': 'execution-worker',
      'error.type': 'TIMEOUT',
      userId: 'user:private',
      runId: 'run-private',
      endpoint: 'https://collector.example/private?token=secret',
      prompt: 'contains-sensitive-content',
    }, overflow);

    expect(labels).toEqual({
      'service.name': 'execution-worker',
      'error.type': 'TIMEOUT',
    });
    expect(overflow).toHaveBeenCalledWith(4);
  });

  it('[REQ-332] requires token-free inference readiness before required startup', async () => {
    const required = { ...config, inferenceReadinessRequired: true };
    expect(() => validateWorkerRuntimeConfig(required)).not.toThrow();
    await expect(verifyInferenceReadiness(required)).rejects.toThrow(
      'INFERENCE_READINESS_PROBE_REQUIRED',
    );

    const check = vi.fn(async () => ({ available: true }));
    await expect(verifyInferenceReadiness(required, {
      checkConnectivityAndAuthentication: check,
    })).resolves.toBeUndefined();
    expect(check).toHaveBeenCalledOnce();
    await expect(verifyInferenceReadiness(required, {
      checkConnectivityAndAuthentication: async () => ({ available: false }),
    })).rejects.toThrow('INFERENCE_GATEWAY_UNAVAILABLE');
    await expect(verifyInferenceReadiness(required, {
      checkConnectivityAndAuthentication: async () => {
        throw new Error('credential-bearing provider exception');
      },
    })).rejects.toThrow('INFERENCE_GATEWAY_UNAVAILABLE');
  });

  it('[REQ-023] keeps OTLP disabled by default and rejects unsafe endpoint configuration', () => {
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', '');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
    try {
      expect(resolveWorkerTelemetryConfig(undefined)).toBeUndefined();
      expect(resolveWorkerTelemetryConfig({ enabled: false })).toBeUndefined();
      expect(() => resolveWorkerTelemetryConfig({ enabled: true }))
        .toThrow(/no collector endpoint/);
      expect(resolveWorkerTelemetryConfig({
        otlpEndpoint: 'https://collector.example/v1/traces',
      })).toMatchObject({
        enabled: true,
        otlpEndpoint: 'https://collector.example/v1/traces',
        maxQueueSize: 2048,
        maxExportBatchSize: 512,
      });
      expect(() => validateWorkerRuntimeConfig({
        ...config,
        telemetry: { maxQueueSize: 4, maxExportBatchSize: 5 },
      })).toThrow(/queue and timing bounds/);
      expect(() => validateWorkerRuntimeConfig({
        ...config,
        telemetry: { otlpEndpoint: 'https://user:secret@collector.example/v1/traces' },
      })).toThrow(/credentials/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
