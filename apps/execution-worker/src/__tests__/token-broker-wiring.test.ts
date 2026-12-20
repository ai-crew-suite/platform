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
import { describe, expect, it } from 'vitest';
import type {
  ExternalBrokerBundleV1,
  TokenBroker,
} from '@ai-crew-suite/token-broker-client';
import {
  createExecutionWorker,
  mergeWorkerRuntimePorts,
  resolveWorkerBrokerBinding,
  validateWorkerTokenBroker,
} from '../main.js';

const acquire = {
  acquire: async () => ({
    status: 'denied',
    reason: 'connection_unavailable',
  }),
  resolve: async () => ({
    status: 'denied',
    reason: 'connection_unavailable',
  }),
} satisfies TokenBroker & {
  resolve: TokenBroker['acquire'];
};

const bundle = {
  protocolVersion: 1,
  acquire,
  binding: {
    lookupConnection: async () => ({
      status: 'denied',
      reason: 'connection_unavailable',
    }),
    verifyReauth: async () => ({
      outcome: 'verified',
    }),
  },
} satisfies ExternalBrokerBundleV1;

describe('execution worker token broker wiring', () => {
  it('creates a lazy starter and forwards the factory bundle into ports', () => {
    const starter = createExecutionWorker({ tokenBroker: bundle });
    expect(typeof starter).toBe('function');
    expect(mergeWorkerRuntimePorts(bundle, {})).toEqual({
      tokenBroker: bundle,
    });
  });

  it('preserves direct token broker compatibility and default callers', () => {
    expect(mergeWorkerRuntimePorts(undefined, {})).toEqual({});
    expect(() => validateWorkerTokenBroker(acquire)).not.toThrow();
  });

  it('rejects composition conflicts, protocol mismatch, and missing binding', () => {
    expect(() => mergeWorkerRuntimePorts(bundle, {
      tokenBroker: bundle,
    })).toThrow('TOKEN_BROKER_COMPOSITION_CONFLICT');
    const wrongProtocol = JSON.parse(JSON.stringify({
      ...bundle,
      protocolVersion: 2,
    }));
    expect(() => validateWorkerTokenBroker(wrongProtocol)).toThrow(
      'TOKEN_BROKER_PROTOCOL_MISMATCH',
    );
    const missingBinding = {
      protocolVersion: 1,
      acquire,
    } satisfies Omit<ExternalBrokerBundleV1, 'binding'>;
    expect(() => validateWorkerTokenBroker(missingBinding)).not.toThrow();
    expect(() => resolveWorkerBrokerBinding(missingBinding)).toThrow(
      'TOKEN_BROKER_BINDING_UNAVAILABLE',
    );
  });
});
