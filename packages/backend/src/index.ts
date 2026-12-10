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
import { NodeSDK } from '@opentelemetry/sdk-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { coreServices, createBackendModule } from '@backstage/backend-plugin-api';
import { createPlatformBackend } from './backend.js';

function resolveTraceEndpoint(): string {
  const tracesEndpoint = process.env['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT']?.trim();
  const endpoint = tracesEndpoint ||
    process.env['OTEL_EXPORTER_OTLP_ENDPOINT']?.trim() ||
    'http://127.0.0.1:4318';
  const parsed = new URL(endpoint);
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new TypeError('OTLP endpoint must be an HTTP(S) URL without credentials or query parameters');
  }
  if (tracesEndpoint || parsed.pathname.endsWith('/v1/traces')) {
    return parsed.toString();
  }
  parsed.pathname = `${parsed.pathname.replace(/\/$/, '')}/v1/traces`;
  return parsed.toString();
}

const telemetry = new NodeSDK({
  resource: resourceFromAttributes({
    'service.name': 'ai-crew-suite-backend',
  }),
  traceExporter: new OTLPTraceExporter({
    url: resolveTraceEndpoint(),
  }),
});
telemetry.start();

const telemetryLifecycleModule = createBackendModule({
  pluginId: 'root',
  moduleId: 'ai-crew-suite-otel-lifecycle',
  register(reg) {
    reg.registerInit({
      deps: { lifecycle: coreServices.lifecycle },
      async init({ lifecycle }) {
        lifecycle.addShutdownHook(() => telemetry.shutdown());
      },
    });
  },
});

const backend = createPlatformBackend();
backend.add(telemetryLifecycleModule);
await backend.start();
