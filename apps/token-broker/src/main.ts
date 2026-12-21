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
import { timingSafeEqual } from 'node:crypto';
import {
  BoundedKeyProtectionProvider,
  KmsQueueSaturatedError,
  SanitizedBrokerError,
  createBrokerRuntime,
  type CredentialStore,
  type BrokerRuntime,
  type BrokerRuntimeOptions,
  type KeyProtectionProvider,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuthConsentFlowStore,
  PgPool,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresOAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import type {
  CredentialIntent,
  PrincipalRef,
  RunRecord,
  RunStore,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  createTenantRef,
  assertValidCredentialIntent,
  standingKind,
} from '@ai-crew-suite/workflow-core';

/** Standalone B2 broker runtime configuration. */
export interface TokenBrokerRuntimeConfig {
  readonly port: number;
  readonly internalServiceToken: string;
  readonly breakGlassToken: string;
  readonly mtlsRequired?: boolean;
}

/** Workload authentication hook for mTLS or short-lived signed service JWTs. */
export type TokenBrokerWorkloadAuthenticator = (request: Request) => Promise<boolean>;

/** Closed HTTP classification for secret-free broker route failures. */
export function classifyTokenBrokerRouteFailure(error: unknown): Readonly<{
  status: number;
  body: Readonly<Record<string, unknown>>;
  retryAfterSeconds?: number;
}> {
  if (error instanceof KmsQueueSaturatedError) {
    return Object.freeze({
      status: 503,
      body: Object.freeze({ code: 'KMS_QUEUE_SATURATED' }),
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  if (error instanceof SanitizedBrokerError) {
    return Object.freeze({
      status: 503,
      body: Object.freeze({
        status: 'denied',
        reason: 'connection_unavailable',
      }),
    });
  }
  return Object.freeze({
    status: 500,
    body: Object.freeze({ code: 'TOKEN_BROKER_FAILURE' }),
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrincipalRef(value: unknown): value is PrincipalRef {
  if (!isRecord(value)) return false;
  return value['kind'] === 'user' &&
      typeof value['entityRef'] === 'string' ||
    value['kind'] === 'service' &&
      typeof value['servicePrincipalId'] === 'string';
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind && (left.kind === 'user'
    ? right.kind === 'user' && left.entityRef === right.entityRef
    : right.kind === 'service' &&
      left.servicePrincipalId === right.servicePrincipalId);
}

function includesScopes(
  grantedScopes: readonly string[],
  requestedScopes: readonly string[],
): boolean {
  const granted = new Set(grantedScopes);
  return requestedScopes.every(scope => granted.has(scope));
}

/** Validates broker boot configuration and rejects an empty internal token. */
export function validateTokenBrokerRuntimeConfig(
  config: TokenBrokerRuntimeConfig,
  hasWorkloadAuthenticator = false,
): Readonly<TokenBrokerRuntimeConfig> {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new TypeError('TOKEN_BROKER_PORT must be a valid TCP port');
  }
  if (!config.internalServiceToken?.trim()) {
    throw new TypeError('INTERNAL_SERVICE_TOKEN is required');
  }
  if (
    !config.breakGlassToken?.trim() ||
    config.breakGlassToken === config.internalServiceToken
  ) {
    throw new TypeError('A distinct BREAK_GLASS_TOKEN is required');
  }
  if (config.mtlsRequired && !hasWorkloadAuthenticator) {
    throw new TypeError('mTLS is required but no workload authenticator is configured');
  }
  return Object.freeze({ ...config });
}

/** Creates the isolated B2 HTTP service. */
export function createTokenBrokerApp(options: {
  readonly config: TokenBrokerRuntimeConfig;
  readonly pool?: PgPool;
  readonly runStore: RunStore & {
    readonly findRun?: (tenantRef: TenantRef, runId: string) => Promise<RunRecord | undefined>;
  };
  readonly credentialStore?: CredentialStore;
  readonly oauthConsentFlowStore?: OAuthConsentFlowStore;
  readonly keyProtectionProvider?: KeyProtectionProvider;
  readonly runtime?: BrokerRuntime;
  readonly runtimeOptions?: BrokerRuntimeOptions;
  readonly authenticateWorkload?: TokenBrokerWorkloadAuthenticator;
  readonly authenticateBreakGlass?: TokenBrokerWorkloadAuthenticator;
}): express.Express {
  const config = validateTokenBrokerRuntimeConfig(
    options.config,
    options.authenticateWorkload !== undefined,
  );
  const credentialStore = options.credentialStore ??
    options.runtimeOptions?.credentialStore ??
    (options.pool ? new PostgresCredentialStore(options.pool) : undefined);
  if (!credentialStore) {
    throw new TypeError('A broker-only CredentialStore or PostgreSQL pool is required');
  }
  const runtime = options.runtime ??
    (options.runtimeOptions
      ? createBrokerRuntime(options.runtimeOptions)
      : undefined);
  if (!runtime) {
    throw new TypeError('A composed BrokerRuntime is required');
  }
  const engine = runtime.engine;
  const keyProtectionProvider = options.keyProtectionProvider ??
    options.runtimeOptions?.keyProtectionProvider;
  if (
    keyProtectionProvider !== undefined &&
    credentialStore.rewrapSecret !== undefined &&
    !(keyProtectionProvider instanceof BoundedKeyProtectionProvider)
  ) {
    throw new TypeError(
      'A bounded KeyProtectionProvider is required for credential rewrap',
    );
  }
  const oauthConsentFlowStore = options.oauthConsentFlowStore ??
    (options.pool ? new PostgresOAuthConsentFlowStore(options.pool) : undefined);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/healthz', (_request: Request, response: Response) => {
    response.status(200).json({ status: 'ok', broker: 'b2', workerPolling: false });
  });

  const route = (
    handler: (request: Request, response: Response) => Promise<void>,
  ): express.RequestHandler => (request, response, next) => {
    void handler(request, response).catch(next);
  };
  const authenticate = async (request: Request): Promise<boolean> => {
    if (options.authenticateWorkload) {
      return options.authenticateWorkload(request);
    }
    const authorization = request.header('authorization') ?? '';
    const expected = `Bearer ${config.internalServiceToken}`;
    const receivedBytes = Buffer.from(authorization);
    const expectedBytes = Buffer.from(expected);
    return receivedBytes.byteLength === expectedBytes.byteLength &&
      timingSafeEqual(receivedBytes, expectedBytes);
  };
  const authenticateBreakGlass = async (request: Request): Promise<boolean> => {
    if (options.authenticateBreakGlass) {
      return options.authenticateBreakGlass(request);
    }
    const authorization = request.header('authorization') ?? '';
    const expected = `Bearer ${config.breakGlassToken}`;
    const receivedBytes = Buffer.from(authorization);
    const expectedBytes = Buffer.from(expected);
    return receivedBytes.byteLength === expectedBytes.byteLength &&
      timingSafeEqual(receivedBytes, expectedBytes);
  };

  app.post('/internal/v1/tokens/exchange', route(async (request, response) => {
    if (!await authenticate(request)) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    const intent: CredentialIntent = request.body;
    try {
      assertValidCredentialIntent(intent);
    } catch {
      response.status(400).json({ code: 'INVALID_INTENT' });
      return;
    }
    const controller = new AbortController();
    response.once('close', () => {
      if (!response.writableEnded) {
        controller.abort();
      }
    });
    const lease = await engine.acquire(intent, controller.signal);
    if (lease.status === 'granted') {
      response.status(200).json({
        status: 'granted',
        credential: lease.credential,
        expiresAt: lease.expiresAt.toISOString(),
      });
      return;
    }
    response.status(403).json(lease);
  }));
  app.post('/internal/v1/connections/lookup', route(async (request, response) => {
    if (!await authenticate(request)) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ code: 'INVALID_CONNECTION_LOOKUP' });
      return;
    }
    const principal = body['principal'];
    if (
      typeof body['tenantRef'] !== 'string' ||
      !isPrincipalRef(principal) ||
      (body['connectionIds'] !== undefined &&
        (!Array.isArray(body['connectionIds']) ||
          !body['connectionIds'].every(id =>
            typeof id === 'string' && id.trim().length > 0,
          ) ||
          new Set(body['connectionIds']).size !== body['connectionIds'].length))
    ) {
      response.status(400).json({ code: 'INVALID_CONNECTION_LOOKUP' });
      return;
    }
    let tenantRef: ReturnType<typeof createTenantRef>;
    try {
      tenantRef = createTenantRef(body['tenantRef']);
    } catch {
      response.status(400).json({ code: 'INVALID_CONNECTION_LOOKUP' });
      return;
    }
    if (!credentialStore.listBindingMetadata) {
      response.status(503).json({ code: 'CONNECTION_LOOKUP_UNAVAILABLE' });
      return;
    }
    const owned = await credentialStore.listBindingMetadata(tenantRef, principal);
    if (owned.some(connection =>
      connection.tenantRef !== tenantRef ||
      !samePrincipal(connection.principal, principal)
    )) {
      response.status(503).json({ code: 'CONNECTION_LOOKUP_UNAVAILABLE' });
      return;
    }
    const requestedIds = Array.isArray(body['connectionIds']) &&
      body['connectionIds'].every(id => typeof id === 'string')
      ? body['connectionIds']
      : undefined;
    const connections = requestedIds
      ? owned.filter(connection => requestedIds.includes(connection.connectionId))
      : owned;
    if (requestedIds && connections.length !== requestedIds.length) {
      response.status(404).json({ code: 'CONNECTION_NOT_FOUND' });
      return;
    }
    response.status(200).json({ connections });
  }));
  app.post('/internal/v1/connections/verify-reauth', route(async (request, response) => {
    if (!await authenticate(request)) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    if (!oauthConsentFlowStore) {
      response.status(503).json({ code: 'REAUTH_VERIFICATION_UNAVAILABLE' });
      return;
    }
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ code: 'INVALID_REAUTH_REQUEST' });
      return;
    }
    if (
      typeof body['runId'] !== 'string' ||
      body['runId'].trim().length === 0 ||
      typeof body['tenantRef'] !== 'string' ||
      !isPrincipalRef(body['principal']) ||
      typeof body['connectionId'] !== 'string' ||
      body['connectionId'].trim().length === 0 ||
      typeof body['consentRef'] !== 'string' ||
      body['consentRef'].trim().length === 0 ||
      typeof body['providerInstanceId'] !== 'string' ||
      body['providerInstanceId'].trim().length === 0
    ) {
      response.status(400).json({ code: 'INVALID_REAUTH_REQUEST' });
      return;
    }

    let tenantRef: ReturnType<typeof createTenantRef>;
    try {
      tenantRef = createTenantRef(body['tenantRef']);
    } catch {
      response.status(400).json({ code: 'INVALID_REAUTH_REQUEST' });
      return;
    }
    const principal = body['principal'];
    const expectedPrincipalId = principal.kind === 'user'
      ? `user:${principal.entityRef}`
      : `service:${principal.servicePrincipalId}`;
    const currentRun = options.runStore.getRun
      ? await options.runStore.getRun(body['tenantRef'], body['runId'])
      : undefined;
    if (
      !currentRun ||
      currentRun.applicationOwned.runId !== body['runId'] ||
      currentRun.applicationOwned.tenantRef !== body['tenantRef'] ||
      currentRun.applicationOwned.principalRef !== expectedPrincipalId
    ) {
      response.status(404).json({ outcome: 'not_completed' });
      return;
    }

    const binding = currentRun.applicationOwned.runIdentity.connectionBindings.find(
      candidate => candidate.connectionId === body['connectionId'],
    );
    if (
      !binding ||
      binding.providerInstanceId !== body['providerInstanceId'] ||
      standingKind(binding.standing) !== 'user'
    ) {
      response.json({ outcome: 'not_completed' });
      return;
    }

    const metadata = await credentialStore.getMetadata(
      tenantRef,
      body['connectionId'],
    );
    if (!metadata) {
      response.json({ outcome: 'not_completed' });
      return;
    }
    if (metadata.status === 'revoked') {
      response.status(403).json({ outcome: 'access_revoked' });
      return;
    }
    if (
      metadata.status !== 'connected' ||
      metadata.providerInstanceId !== body['providerInstanceId'] ||
      !samePrincipal(metadata.principal, principal)
    ) {
      response.json({ outcome: 'not_completed' });
      return;
    }
    const flow = await oauthConsentFlowStore.get(
      body['tenantRef'],
      expectedPrincipalId,
      body['consentRef'],
    );
    if (
      !flow ||
      flow.status !== 'completed' ||
      Date.parse(flow.expiresAt) <= Date.now() ||
      flow.tenantId !== body['tenantRef'] ||
      flow.principalId !== expectedPrincipalId
    ) {
      response.json({ outcome: 'not_completed' });
      return;
    }
    if (flow.providerAccountId !== metadata.providerAccountId) {
      response.json({ outcome: 'account_mismatch' });
      return;
    }
    if (!includesScopes(metadata.grantedPermissions, flow.requestedScopes)) {
      response.json({ outcome: 'not_completed' });
      return;
    }
    response.json({ outcome: 'verified' });
  }));
  app.post('/internal/v1/admin/credentials/revoke', route(async (request, response) => {
    if (!await authenticateBreakGlass(request)) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ code: 'INVALID_REVOCATION_REQUEST' });
      return;
    }
    if (
      typeof body['tenantRef'] !== 'string' ||
      typeof body['connectionId'] !== 'string' ||
      (body['reason'] !== 'security_revoked' &&
        body['reason'] !== 'admin_revoked')
    ) {
      response.status(400).json({ code: 'INVALID_REVOCATION_REQUEST' });
      return;
    }
    let tenantRef: ReturnType<typeof createTenantRef>;
    try {
      tenantRef = createTenantRef(body['tenantRef']);
    } catch {
      response.status(400).json({ code: 'INVALID_REVOCATION_REQUEST' });
      return;
    }
    await engine.revokeConnection({
      tenantRef,
      connectionId: body['connectionId'],
      reason: body['reason'],
    });
    response.status(200).json({ status: 'revoked' });
  }));
  app.post('/internal/v1/admin/credentials/rewrap', route(async (request, response) => {
    if (!await authenticateBreakGlass(request)) {
      response.status(401).json({ code: 'UNAUTHENTICATED' });
      return;
    }
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ code: 'INVALID_REWRAP_REQUEST' });
      return;
    }
    if (
      typeof body['tenantRef'] !== 'string' ||
      typeof body['connectionId'] !== 'string' ||
      !keyProtectionProvider ||
      !credentialStore.rewrapSecret
    ) {
      response.status(400).json({ code: 'INVALID_REWRAP_REQUEST' });
      return;
    }
    let tenantRef: ReturnType<typeof createTenantRef>;
    try {
      tenantRef = createTenantRef(body['tenantRef']);
    } catch {
      response.status(400).json({ code: 'INVALID_REWRAP_REQUEST' });
      return;
    }
    const result = await credentialStore.rewrapSecret(
      tenantRef,
      body['connectionId'],
      keyProtectionProvider,
    );
    response.status(result === 'ok' ? 200 : 404).json({ status: result });
  }));
  app.use((
    error: unknown,
    _request: Request,
    response: Response,
    _next: express.NextFunction,
  ) => {
    const classified = classifyTokenBrokerRouteFailure(error);
    if (classified.retryAfterSeconds !== undefined) {
      response.setHeader(
        'Retry-After',
        String(classified.retryAfterSeconds),
      );
    }
    response.status(classified.status).json(classified.body);
  });
  return app;
}

/** Starts the B2 broker listener and never initializes a Temporal poller. */
export async function startTokenBroker(options: {
  readonly config: TokenBrokerRuntimeConfig;
  readonly host?: string;
  readonly pool?: PgPool;
  readonly runStore: RunStore & {
    readonly findRun?: (tenantRef: TenantRef, runId: string) => Promise<RunRecord | undefined>;
  };
  readonly credentialStore?: CredentialStore;
  readonly oauthConsentFlowStore?: OAuthConsentFlowStore;
  readonly keyProtectionProvider?: KeyProtectionProvider;
  readonly runtime?: BrokerRuntime;
  readonly runtimeOptions?: BrokerRuntimeOptions;
  readonly authenticateWorkload?: TokenBrokerWorkloadAuthenticator;
  readonly authenticateBreakGlass?: TokenBrokerWorkloadAuthenticator;
}): Promise<Server> {
  const app = createTokenBrokerApp(options);
  const config = validateTokenBrokerRuntimeConfig(
    options.config,
    options.authenticateWorkload !== undefined,
  );
  return await new Promise<Server>((resolve, reject) => {
    const server = options.host
      ? app.listen(config.port, options.host, () => resolve(server))
      : app.listen(config.port, () => resolve(server));
    server.once('error', reject);
  });
}
