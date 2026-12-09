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
import type { Attributes, AttributeValue } from '@opentelemetry/api';

const SAFE_METRIC_VALUES: Readonly<Record<string, ReadonlySet<string>>> = {
  'deployment.environment.name': new Set([
    'development',
    'production',
    'staging',
    'test',
  ]),
  'error.type': new Set([
    'AUTHENTICATION',
    'CANCELLED',
    'CONTEXT_LIMIT',
    'POLICY_DENIED',
    'RATE_LIMITED',
    'TIMEOUT',
    'UNKNOWN',
  ]),
  'gen_ai.operation.name': new Set([
    'chat',
    'embeddings',
    'execute_tool',
    'generate_content',
  ]),
  'gen_ai.system': new Set([
    'anthropic',
    'aws.bedrock',
    'azure.ai.openai',
    'google',
    'ollama',
    'openai',
  ]),
  reason: new Set(['export_failed', 'queue_full']),
  'service.name': new Set(['execution-worker']),
};

/** Projects metric labels onto a bounded low-cardinality allowlist. */
export function projectMetricAttributes(
  input: Attributes,
  onOverflow: (droppedCount: number) => void,
): Attributes {
  const output: Record<string, AttributeValue> = {};
  let droppedCount = 0;
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'string' &&
      SAFE_METRIC_VALUES[key]?.has(value)
    ) {
      output[key] = value;
    } else {
      droppedCount += 1;
    }
  }
  if (droppedCount > 0) {
    try {
      onOverflow(droppedCount);
    } catch {
      // A broken overflow observer must not block metric emission or work.
    }
  }
  return output;
}
