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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpTokenBrokerClient } from '@ai-crew-suite/token-broker-client';
import type {
  ExternalBrokerBundleV1,
  ExternalSecretResolver,
  TokenBroker,
} from '@ai-crew-suite/token-broker-client';

const { start } = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock('../main.js', () => ({ startExecutionWorker: start }));

describe('local execution worker bootstrap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    Reflect.deleteProperty(globalThis, '__executionWorkerExternalBundle');
    vi.resetModules();
    start.mockReset();
  });

  it('starts the local fixture with separate service credentials', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AI_CREW_SUITE_TOKEN_BROKER_MODE', 'kms-envelope-custody');
    vi.stubEnv('TEMPORAL_ADDRESS', '127.0.0.1:7233');
    vi.stubEnv('AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN', 'control-token');
    vi.stubEnv('AI_CREW_SUITE_PROMPT_CONTEXT_URL', 'http://127.0.0.1:7007/api/prompt-context');
    vi.stubEnv('AI_CREW_SUITE_BACKSTAGE_SERVICE_TOKEN', 'backstage-token');
    vi.stubEnv('TOKEN_BROKER_INTERNAL_SERVICE_TOKEN', 'broker-token');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    start.mockResolvedValue(undefined);

    await import('../start.js');

    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      tenantRef: 'local',
      taskQueues: ['interpreter', 'act.capability', 'act.light'],
      healthHost: '127.0.0.1',
      internalServiceToken: 'control-token',
      tokenBrokerInternalServiceToken: 'broker-token',
      telemetry: { enabled: false },
    }), expect.objectContaining({
      tokenBroker: expect.any(HttpTokenBrokerClient),
      runStore: expect.anything(),
      artifactInspection: expect.anything(),
      promptContext: expect.anything(),
      sourceProvenance: expect.anything(),
    }));
  });

  it('starts external mode without local URL, token, or broker port', async () => {
    const acquire: TokenBroker & ExternalSecretResolver = {
      acquire: async () => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
      resolve: async () => ({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
    };
    const bundle: ExternalBrokerBundleV1 = {
      protocolVersion: 1,
      acquire,
    };
    const {
      registerExternalBrokerBundle,
    } = await import('@ai-crew-suite/token-broker-client');
    registerExternalBrokerBundle(bundle, {
      externalProvider: 'oidc-rfc8693',
      implementationPackage:
        '@ai-crew-suite/token-broker-external-oidc',
      implementationVersion: '0.0.1',
      protocolVersion: 1,
      workloadIdentity: {
        kind: 'kubernetes-jwt',
        assumptions: 'pinned issuer and audience',
      },
      consent: 'unsupported',
      optionalCapabilities: {
        binding: false,
        management: false,
        consent: false,
      },
    });
    Reflect.set(globalThis, '__executionWorkerExternalBundle', bundle);
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_MODE',
      'external-broker',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_PROVIDER',
      'oidc-rfc8693',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_MODULE',
      'data:text/javascript,export const createBundle=()=>globalThis.__executionWorkerExternalBundle',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_FACTORY',
      'createBundle',
    );
    vi.stubEnv('AI_CREW_SUITE_INTERNAL_SERVICE_TOKEN', 'control-token');
    vi.stubEnv(
      'AI_CREW_SUITE_PROMPT_CONTEXT_URL',
      'http://127.0.0.1:7007/api/prompt-context',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_BACKSTAGE_SERVICE_TOKEN',
      'backstage-token',
    );
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    start.mockResolvedValue(undefined);

    await import('../start.js');

    const [, ports] = start.mock.calls[0] ?? [];
    expect(ports?.tokenBroker).toBe(bundle);
    expect(start.mock.calls[0]?.[0]).not.toHaveProperty(
      'tokenBrokerVerificationUrl',
    );
    expect(start.mock.calls[0]?.[0]).not.toHaveProperty(
      'tokenBrokerInternalServiceToken',
    );
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining(
        '@ai-crew-suite/token-broker-external-oidc',
      ),
    );
  });

  it('does not fall back locally when an external adapter fails', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_MODE',
      'external-broker',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_PROVIDER',
      'aws-secrets-manager',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_MODULE',
      'data:text/javascript,export const createBundle=()=>{throw Object.assign(new Error("missing peer"),{code:"EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING",installGuidance:"yarn add @aws-sdk/client-secrets-manager"})}',
    );
    vi.stubEnv(
      'AI_CREW_SUITE_TOKEN_BROKER_EXTERNAL_ADAPTER_FACTORY',
      'createBundle',
    );

    await expect(import('../start.js')).rejects.toThrow(
      'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING: yarn add @aws-sdk/client-secrets-manager',
    );
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses non-local Temporal addresses and non-development execution', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(import('../start.js')).rejects.toThrow('NODE_ENV=development');
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TEMPORAL_ADDRESS', 'temporal.example:7233');
    await expect(import('../start.js')).rejects.toThrow('loopback TEMPORAL_ADDRESS');
    expect(start).not.toHaveBeenCalled();
  });
});
