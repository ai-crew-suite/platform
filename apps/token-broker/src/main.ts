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
import express, { type Request, type Response } from 'express';
import type { Server } from 'node:http';
import {
  DeterministicFakeCredentialExchangeAdapter,
  TokenBrokerEngine,
} from '@ai-crew-suite/capability-adapter/broker';
import type {
  CredentialIntent,
  CredentialStore,
  RunRecord,
  RunStore,
  TenantRef,
} from '@ai-crew-suite/workflow-core';

/** Standalone B2 broker runtime configuration. */
export interface TokenBrokerRuntimeConfig {
  readonly port: number;
  readonly internalServiceToken: string;
  readonly mtlsRequired?: boolean;
}

/** Validates broker boot configuration and rejects an empty internal token. */
export function validateTokenBrokerRuntimeConfig(
  config: TokenBrokerRuntimeConfig,
): Readonly<TokenBrokerRuntimeConfig> {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new TypeError('TOKEN_BROKER_PORT must be a valid TCP port');
  }
  if (!config.internalServiceToken?.trim()) {
    throw new TypeError('INTERNAL_SERVICE_TOKEN is required');
  }
  return Object.freeze({ ...config });
}

/** Creates the isolated B2 HTTP service. */
export function createTokenBrokerApp(options: {
  readonly config: TokenBrokerRuntimeConfig;
  readonly runStore: RunStore & {
    readonly findRun?: (tenantRef: TenantRef, runId: string) => Promise<RunRecord | undefined>;
  };
  readonly credentialStore: CredentialStore;
  readonly engine?: TokenBrokerEngine;
}): express.Express {
  const config = validateTokenBrokerRuntimeConfig(options.config);
  const engine = options.engine ?? new TokenBrokerEngine({
    runStore: options.runStore,
    credentialStore: options.credentialStore,
    exchangeAdapter: new DeterministicFakeCredentialExchangeAdapter(),
  });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_request: Request, response: Response) => {
    response.status(200).json({ status: 'ok', broker: 'b2', workerPolling: false });
  });

  app.post('/internal/v1/tokens/exchange', async (request: Request, response: Response) => {
    const authorization = request.header('authorization');
    if (authorization !== `Bearer ${config.internalServiceToken}`) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    const intent = request.body as CredentialIntent;
    if (!intent || typeof intent !== 'object') {
      response.status(400).json({ code: 'INVALID_INTENT' });
      return;
    }
    const controller = new AbortController();
    request.once('close', () => controller.abort());
    const lease = await engine.acquire(intent, controller.signal);
    if (lease.status === 'granted') {
      response.status(200).json({
        status: 'granted',
        credential: lease.credential,
        expiresAt: lease.expiresAt.toISOString(),
      });
      return;
    }
    response.status(lease.status === 'access_lost' ? 403 : 403).json({ ...lease });
  });
  return app;
}

/** Starts the B2 broker listener and never initializes a Temporal poller. */
export async function startTokenBroker(options: {
  readonly config: TokenBrokerRuntimeConfig;
  readonly runStore: RunStore & {
    readonly findRun?: (tenantRef: TenantRef, runId: string) => Promise<RunRecord | undefined>;
  };
  readonly credentialStore: CredentialStore;
}): Promise<Server> {
  const app = createTokenBrokerApp(options);
  const config = validateTokenBrokerRuntimeConfig(options.config);
  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(config.port, () => resolve(server));
    server.once('error', reject);
  });
}
