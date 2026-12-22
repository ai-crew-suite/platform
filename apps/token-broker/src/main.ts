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
import { performance } from 'node:perf_hooks';
import type { Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  BoundedKeyProtectionProvider,
  SanitizedBrokerError,
  createBrokerRuntime,
  decryptCredentialPayload,
  type BrokerClock,
  type BrokerCredentialProviderRegistry,
  type BrokerRuntime,
  type BrokerRuntimeOptions,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import {
  PostgresOAuthConsentFlowStore,
  type OAuthConsentFlowStore,
  type PgPool,
} from '@ai-crew-suite/storage-postgres';
import {
  PostgresCredentialStore,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  assertValidCredentialIntent,
  createTenantRef,
  standingKind,
  type AuditLogSink,
  type CredentialIntent,
  type PrincipalRef,
  type RunRecord,
  type RunStore,
  type StandingMode,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  appendBrokerPrincipalAudit,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  listOwnedConnectionSummaries,
  parseConnectionListRequest,
} from './connection-list.js';
import {
  parseConnectionRevocationRequest,
  revokeOwnedConnection,
} from './connection-revocation.js';
import {
  createInternalRouteMiddleware,
  withInternalRoutePermit,
  type TokenBrokerWorkloadAuthenticator,
} from './internal-route-middleware.js';
import {
  exchangeOAuthCallback,
  parseOAuthCallbackExchangeRequest,
} from './oauth-callback-exchange.js';
import {
  classifyTokenBrokerRouteFailure,
  createTokenBrokerErrorMiddleware,
  invalidRouteRequest,
  rejectConnectionUnavailable,
} from './route-errors.js';
import { serializeTokenBrokerWireLease } from './wire-lease.js';
import {
  createTokenBrokerAdminRouter,
  type TokenBrokerAdminRouteOptions,
} from './admin-routes.js';

export type { TokenBrokerWorkloadAuthenticator };
export { classifyTokenBrokerRouteFailure };

/** Standalone B2 broker runtime configuration. */
export interface TokenBrokerRuntimeConfig {
  readonly port: number;
  readonly internalServiceToken: string;
  readonly breakGlassToken?: string;
  readonly mtlsRequired?: boolean;
  readonly regulatedMode?: boolean;
  readonly environment?: string;
}

/** Closed P7 HTTP admission and denial policy. */
export interface TokenBrokerHttpRoutePolicy {
  readonly maxConcurrentExchanges: number;
  readonly uniformDenialFloorMs: number;
  readonly oauthClaimLeaseMs: number;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly retryAfterSeconds?: number;
}

type BrokerRunStore = RunStore & {
  readonly findRun?: (
    tenantRef: TenantRef,
    runId: string,
  ) => Promise<RunRecord | undefined>;
};

/** Complete isolated HTTP composition graph for the B2 broker. */
export interface TokenBrokerHttpAppOptions {
  readonly config: TokenBrokerRuntimeConfig;
  readonly pool?: PgPool;
  readonly runStore: BrokerRunStore;
  readonly credentialStore?: CredentialStore;
  readonly oauthConsentFlowStore?: OAuthConsentFlowStore;
  readonly keyProtectionProvider?: KeyProtectionProvider;
  readonly providers?: BrokerCredentialProviderRegistry;
  readonly providerInstances?: ProviderInstanceRegistry;
  readonly auditLogSink?: AuditLogSink;
  readonly clock?: BrokerClock;
  readonly runtime?: BrokerRuntime;
  readonly runtimeOptions?: BrokerRuntimeOptions;
  readonly authenticateWorkload?: TokenBrokerWorkloadAuthenticator;
  readonly routePolicy: TokenBrokerHttpRoutePolicy;
  readonly adminOptions?: TokenBrokerAdminRouteOptions;
  readonly readiness?: {
    readonly databaseRolePreflightComplete: true;
    readonly kmsStartupProbeComplete: true;
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePrincipalRef(value: unknown): PrincipalRef | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value).sort();
  if (
    value['kind'] === 'user' &&
    keys.length === 2 &&
    keys[0] === 'entityRef' &&
    keys[1] === 'kind' &&
    typeof value['entityRef'] === 'string'
  ) {
    return { kind: 'user', entityRef: value['entityRef'] };
  }
  if (
    value['kind'] === 'service' &&
    keys.length === 2 &&
    keys[0] === 'kind' &&
    keys[1] === 'servicePrincipalId' &&
    typeof value['servicePrincipalId'] === 'string'
  ) {
    return {
      kind: 'service',
      servicePrincipalId: value['servicePrincipalId'],
    };
  }
  return undefined;
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind && (
    left.kind === 'user' && right.kind === 'user'
      ? left.entityRef === right.entityRef
      : left.kind === 'service' &&
        right.kind === 'service' &&
        left.servicePrincipalId === right.servicePrincipalId
  );
}

function principalId(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
}

function boundedText(value: unknown, maximum = 256): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

function stringArray(value: unknown): readonly string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.some(item => typeof item !== 'string' || item.length === 0)
  ) {
    return undefined;
  }
  return Object.freeze([...value]);
}

function parseStanding(value: unknown): StandingMode | undefined {
  if (
    value === 'user' ||
    value === 'service' ||
    value === 'service+actor'
  ) {
    return value;
  }
  if (!isRecord(value)) return undefined;
  if (
    value['kind'] === 'user' &&
    Object.keys(value).length === 1
  ) {
    return { kind: 'user' };
  }
  if (
    (value['kind'] === 'service' || value['kind'] === 'service+actor') &&
    typeof value['scope'] === 'string' &&
    Object.keys(value).length === 2
  ) {
    return value['kind'] === 'service'
      ? { kind: 'service', scope: value['scope'] }
      : { kind: 'service+actor', scope: value['scope'] };
  }
  return undefined;
}

function parseCredentialIntent(value: unknown): CredentialIntent | undefined {
  if (!isRecord(value)) return undefined;
  const attempt = value['attempt'];
  const principal = parsePrincipalRef(value['principal']);
  const standing = parseStanding(value['standing']);
  const destination = value['destination'];
  const requiredPermissions = stringArray(value['requiredPermissions']);
  const allowedOrigins = value['allowedOrigins'] === undefined
    ? undefined
    : stringArray(value['allowedOrigins']);
  if (
    typeof value['runId'] !== 'string' ||
    typeof value['operationKey'] !== 'string' ||
    typeof attempt !== 'number' ||
    !Number.isSafeInteger(attempt) ||
    typeof value['tenantRef'] !== 'string' ||
    !principal ||
    typeof value['capabilityId'] !== 'string' ||
    !standing ||
    !isRecord(destination) ||
    typeof destination['providerInstanceId'] !== 'string' ||
    typeof destination['origin'] !== 'string' ||
    !requiredPermissions ||
    (value['allowedOrigins'] !== undefined && !allowedOrigins) ||
    (value['connectionId'] !== undefined &&
      typeof value['connectionId'] !== 'string') ||
    (value['providerAccountId'] !== undefined &&
      typeof value['providerAccountId'] !== 'string')
  ) {
    return undefined;
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(value['tenantRef']);
  } catch {
    return undefined;
  }
  const intent: CredentialIntent = {
    runId: value['runId'],
    operationKey: value['operationKey'],
    attempt,
    tenantRef,
    principal,
    capabilityId: value['capabilityId'],
    standing,
    destination: {
      providerInstanceId: destination['providerInstanceId'],
      origin: destination['origin'],
    },
    requiredPermissions,
    ...(value['connectionId'] === undefined
      ? {}
      : { connectionId: value['connectionId'] }),
    ...(value['providerAccountId'] === undefined
      ? {}
      : { providerAccountId: value['providerAccountId'] }),
    ...(allowedOrigins === undefined ? {} : { allowedOrigins }),
  };
  try {
    assertValidCredentialIntent(intent);
  } catch {
    return undefined;
  }
  return intent;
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
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65_535) {
    throw new TypeError('TOKEN_BROKER_PORT must be a valid TCP port');
  }
  if (!config.internalServiceToken?.trim()) {
    throw new TypeError('INTERNAL_SERVICE_TOKEN is required');
  }
  if (
    config.breakGlassToken !== undefined &&
    (
      !config.breakGlassToken.trim() ||
      config.breakGlassToken === config.internalServiceToken
    )
  ) {
    throw new TypeError('A distinct BREAK_GLASS_TOKEN is required');
  }
  if (
    config.breakGlassToken !== undefined &&
    (config.environment === 'production' || config.regulatedMode === true)
  ) {
    throw new TypeError(
      'Static BREAK_GLASS_TOKEN is prohibited in production or regulated mode',
    );
  }
  if (config.mtlsRequired && !hasWorkloadAuthenticator) {
    throw new TypeError('mTLS is required but no workload authenticator is configured');
  }
  return Object.freeze({ ...config });
}

function composeStore(options: TokenBrokerHttpAppOptions): CredentialStore {
  const store = options.credentialStore ??
    options.runtimeOptions?.credentialStore ??
    (options.pool ? new PostgresCredentialStore(options.pool) : undefined);
  if (!store) {
    throw new TypeError('A broker-only CredentialStore or PostgreSQL pool is required');
  }
  return store;
}

function routePolicy(options: TokenBrokerHttpAppOptions): TokenBrokerHttpRoutePolicy {
  return options.routePolicy;
}

function bearerAuthenticator(expected: string): TokenBrokerWorkloadAuthenticator {
  return async request => {
    const authorization = request.header('authorization') ?? '';
    const received = Buffer.from(authorization);
    const candidate = Buffer.from(`Bearer ${expected}`);
    return received.byteLength === candidate.byteLength &&
      timingSafeEqual(received, candidate);
  };
}

function responseAbortSignal(response: Response): AbortSignal {
  const controller = new AbortController();
  response.once('close', () => {
    if (!response.writableEnded) controller.abort();
  });
  return controller.signal;
}

function exchangeReadiness(
  options: TokenBrokerHttpAppOptions,
): Readonly<{
  ready: boolean;
  providerInstanceCount: number;
}> {
  const providerInstances = options.providerInstances ??
    options.runtimeOptions?.providerInstances;
  const providerInstanceCount = providerInstances?.all().length ?? 0;
  return Object.freeze({
    ready:
      providerInstanceCount > 0 &&
      options.readiness?.databaseRolePreflightComplete === true &&
      options.readiness?.kmsStartupProbeComplete === true,
    providerInstanceCount,
  });
}

function requireExchangeReadiness(options: TokenBrokerHttpAppOptions): void {
  if (!options.readiness) {
    throw new TypeError('TOKEN_BROKER_STARTUP_PREFLIGHT_INCOMPLETE');
  }
  const readiness = exchangeReadiness(options);
  if (readiness.providerInstanceCount === 0) {
    throw new TypeError('TOKEN_BROKER_PROVIDER_INSTANCE_REQUIRED');
  }
  if (!readiness.ready) {
    throw new TypeError('TOKEN_BROKER_EXCHANGE_NOT_READY');
  }
}

interface LookupRequest {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
}

function parseLookupRequest(value: unknown): LookupRequest {
  if (!isRecord(value)) throw invalidRouteRequest('INVALID_CONNECTION_LOOKUP');
  const keys = Object.keys(value).sort();
  if (
    keys.length !== 3 ||
    keys[0] !== 'connectionIds' ||
    keys[1] !== 'principal' ||
    keys[2] !== 'tenantRef' ||
    !Array.isArray(value['connectionIds']) ||
    value['connectionIds'].length !== 1
  ) {
    throw invalidRouteRequest('INVALID_CONNECTION_LOOKUP');
  }
  const candidate = value['connectionIds'][0];
  const connectionId = boundedText(candidate);
  const tenantValue = boundedText(value['tenantRef']);
  const principal = parsePrincipalRef(value['principal']);
  if (!connectionId || !tenantValue || !principal) {
    throw invalidRouteRequest('INVALID_CONNECTION_LOOKUP');
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(tenantValue);
  } catch {
    throw invalidRouteRequest('INVALID_CONNECTION_LOOKUP');
  }
  return Object.freeze({ tenantRef, principal, connectionId });
}

interface VerifyReauthRequest {
  readonly runId: string;
  readonly tenantRef: TenantRef;
  readonly tenantId: string;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly consentRef: string;
  readonly providerInstanceId: string;
}

function parseVerifyReauthRequest(value: unknown): VerifyReauthRequest {
  if (!isRecord(value)) throw invalidRouteRequest('INVALID_REAUTH_REQUEST');
  const keys = Object.keys(value).sort();
  if (
    keys.length !== 6 ||
    keys.join(',') !== [
      'connectionId',
      'consentRef',
      'principal',
      'providerInstanceId',
      'runId',
      'tenantRef',
    ].join(',')
  ) {
    throw invalidRouteRequest('INVALID_REAUTH_REQUEST');
  }
  const runId = boundedText(value['runId']);
  const tenantId = boundedText(value['tenantRef']);
  const connectionId = boundedText(value['connectionId']);
  const consentRef = boundedText(value['consentRef']);
  const providerInstanceId = boundedText(value['providerInstanceId']);
  const principal = parsePrincipalRef(value['principal']);
  if (
    !runId ||
    !tenantId ||
    !connectionId ||
    !consentRef ||
    !providerInstanceId ||
    !principal
  ) {
    throw invalidRouteRequest('INVALID_REAUTH_REQUEST');
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(tenantId);
  } catch {
    throw invalidRouteRequest('INVALID_REAUTH_REQUEST');
  }
  return Object.freeze({
    runId,
    tenantRef,
    tenantId,
    principal,
    connectionId,
    consentRef,
    providerInstanceId,
  });
}

/** Creates the canonical isolated B2 HTTP service. */
export function createTokenBrokerHttpApp(
  options: TokenBrokerHttpAppOptions,
): express.Express {
  const config = validateTokenBrokerRuntimeConfig(
    options.config,
    options.authenticateWorkload !== undefined,
  );
  if (options.runtime && options.runtimeOptions) {
    throw new TypeError('Broker runtime composition is ambiguous');
  }
  const policy = routePolicy(options);
  const credentialStore = composeStore(options);
  const oauthConsentFlowStore = options.oauthConsentFlowStore ??
    (options.pool ? new PostgresOAuthConsentFlowStore(options.pool) : undefined);
  const keyProtectionProvider = options.keyProtectionProvider ??
    options.runtimeOptions?.keyProtectionProvider;
  const providers = options.providers ?? options.runtimeOptions?.providers;
  const providerInstances = options.providerInstances ??
    options.runtimeOptions?.providerInstances;
  const auditLogSink = options.auditLogSink ??
    options.runtimeOptions?.auditLogSink;
  const clock = options.clock ??
    options.runtimeOptions?.clock ??
    ({ now: () => new Date() } satisfies BrokerClock);
  if (
    !oauthConsentFlowStore ||
    !keyProtectionProvider ||
    !providers ||
    !providerInstances ||
    !auditLogSink
  ) {
    throw new TypeError('P7 broker route composition is incomplete');
  }
  const runtime = options.runtime ??
    (options.runtimeOptions
      ? createBrokerRuntime({
          ...options.runtimeOptions,
          credentialStore,
        })
      : undefined);
  if (!runtime) throw new TypeError('A composed BrokerRuntime is required');
  if (
    credentialStore.listDeprecatedCredentialCandidates !== undefined &&
    credentialStore.compareAndSwapRewrappedSecret !== undefined &&
    keyProtectionProvider &&
    !(keyProtectionProvider instanceof BoundedKeyProtectionProvider)
  ) {
    throw new TypeError(
      'A bounded KeyProtectionProvider is required for credential rewrap',
    );
  }
  const authenticateWorkload = options.authenticateWorkload ??
    bearerAuthenticator(config.internalServiceToken);
  const app = express();
  app.disable('x-powered-by');
  const readiness = exchangeReadiness(options);
  const readinessHandler = (_request: Request, response: Response): void => {
    response.status(readiness.ready ? 200 : 503).json({
      status: readiness.ready ? 'ready' : 'not_ready',
      broker: 'b2',
      workerPolling: false,
      providerInstanceCount: readiness.providerInstanceCount,
    });
  };
  app.get('/healthz', readinessHandler);
  app.get('/readyz', readinessHandler);
  app.use((request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use('/internal/v1', (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });

  const internalRouter = express.Router();
  const internalGuard = createInternalRouteMiddleware({
    authenticateWorkload,
    maxConcurrentExchanges: policy.maxConcurrentExchanges,
    retryAfterSeconds: policy.retryAfterSeconds ?? 1,
  });
  const route = (
    handler: (
      request: Request,
      response: Response,
      startedAtMs: number,
    ) => Promise<void>,
  ): express.RequestHandler => (request, response, next) => {
    const startedAtMs = performance.now();
    void withInternalRoutePermit(
      request,
      () => handler(request, response, startedAtMs),
    ).catch(next);
  };

  internalRouter.post('/tokens/exchange', ...internalGuard, route(async (
    request,
    response,
    startedAtMs,
  ) => {
    const intent = parseCredentialIntent(request.body);
    if (!intent) throw invalidRouteRequest('INVALID_INTENT');
    const lease = await runtime.engine.acquire(
      intent,
      responseAbortSignal(response),
    );
    if (lease.status === 'granted') {
      await appendBrokerPrincipalAudit({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: intent.tenantRef,
        canonicalPrincipalRef: canonicalBrokerPrincipalRef(intent.principal),
        eventType: 'token_broker.token_exchange',
        payload: {
          operation: 'exchange_granted',
          providerInstanceId: intent.destination.providerInstanceId,
          ...(intent.connectionId === undefined
            ? {}
            : { connectionId: intent.connectionId }),
        },
      });
      const wireLease = serializeTokenBrokerWireLease(
        lease,
        intent.destination.origin,
        clock.now(),
      );
      response.status(200).json({ status: 'granted', lease: wireLease });
      return;
    }
    if (lease.status === 'access_lost') {
      response.status(409).json({
        status: 'access_lost',
        reason: lease.reason,
        connectionId: lease.connectionId,
      });
      return;
    }
    return rejectConnectionUnavailable({
      auditLogSink,
      auditHmac: policy.auditHmac,
      clock,
      tenantRef: intent.tenantRef,
      principal: intent.principal,
      operation: 'tokens.exchange',
      startedAtMs,
      floorMs: policy.uniformDenialFloorMs,
    });
  }));

  internalRouter.post('/connections/lookup', ...internalGuard, route(async (
    request,
    response,
    startedAtMs,
  ) => {
    const lookup = parseLookupRequest(request.body);
    if (!credentialStore.listBindingMetadata) {
      throw new TypeError('Connection lookup storage is unavailable');
    }
    const owned = await credentialStore.listBindingMetadata(
      lookup.tenantRef,
      lookup.principal,
    );
    if (owned.some(connection =>
      connection.tenantRef !== lookup.tenantRef ||
      !samePrincipal(connection.principal, lookup.principal)
    )) {
      throw new TypeError('Connection lookup storage identity mismatch');
    }
    const connection = owned.find(candidate =>
      candidate.connectionId === lookup.connectionId,
    );
    if (!connection) {
      return rejectConnectionUnavailable({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: lookup.tenantRef,
        principal: lookup.principal,
        operation: 'connections.lookup',
        startedAtMs,
        floorMs: policy.uniformDenialFloorMs,
      });
    }
    response.status(200).json({
      connectionId: connection.connectionId,
      tenantRef: connection.tenantRef,
      principal: connection.principal,
      providerInstanceId: connection.providerInstanceId,
      status: connection.status,
    });
  }));

  internalRouter.post('/connections/verify-reauth', ...internalGuard, route(async (
    request,
    response,
    startedAtMs,
  ) => {
    const verify = parseVerifyReauthRequest(request.body);
    const currentRun = options.runStore.getRun
      ? await options.runStore.getRun(verify.tenantRef, verify.runId)
      : undefined;
    const currentPrincipalId = principalId(verify.principal);
    const durablePrincipalId = currentPrincipalId;
    const prefixedPrincipalId = verify.principal.kind === 'user'
      ? `user:${currentPrincipalId}`
      : `service:${currentPrincipalId}`;
    if (
      !currentRun ||
      currentRun.applicationOwned.runId !== verify.runId ||
      currentRun.applicationOwned.tenantRef !== verify.tenantRef ||
      (
        currentRun.applicationOwned.principalRef !== durablePrincipalId &&
        currentRun.applicationOwned.principalRef !== prefixedPrincipalId
      )
    ) {
      return rejectConnectionUnavailable({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: verify.tenantRef,
        principal: verify.principal,
        operation: 'connections.verify_reauth',
        startedAtMs,
        floorMs: policy.uniformDenialFloorMs,
      });
    }
    const metadata = await credentialStore.getMetadata(
      verify.tenantRef,
      verify.connectionId,
    );
    if (
      !metadata ||
      metadata.tenantRef !== verify.tenantRef ||
      !samePrincipal(metadata.principal, verify.principal)
    ) {
      return rejectConnectionUnavailable({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: verify.tenantRef,
        principal: verify.principal,
        operation: 'connections.verify_reauth',
        startedAtMs,
        floorMs: policy.uniformDenialFloorMs,
      });
    }
    if (metadata.status === 'revoked') {
      response.status(403).json({ outcome: 'access_revoked' });
      return;
    }
    const secret = await credentialStore.readSecret(
      verify.tenantRef,
      verify.connectionId,
    );
    if (!secret) {
      return rejectConnectionUnavailable({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: verify.tenantRef,
        principal: verify.principal,
        operation: 'connections.verify_reauth',
        startedAtMs,
        floorMs: policy.uniformDenialFloorMs,
      });
    }
    try {
      await decryptCredentialPayload(secret, {
        tenantRef: verify.tenantRef,
        connectionId: verify.connectionId,
        principal: verify.principal,
        providerInstanceId: metadata.providerInstanceId,
        generation: metadata.generation,
      }, keyProtectionProvider);
    } catch {
      return rejectConnectionUnavailable({
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        tenantRef: verify.tenantRef,
        principal: verify.principal,
        operation: 'connections.verify_reauth',
        startedAtMs,
        floorMs: policy.uniformDenialFloorMs,
      });
    }
    await appendBrokerPrincipalAudit({
      auditLogSink,
      auditHmac: policy.auditHmac,
      clock,
      tenantRef: verify.tenantRef,
      canonicalPrincipalRef: canonicalBrokerPrincipalRef(verify.principal),
      eventType: 'token_broker.custody_unwrapped',
      payload: {
        operation: 'verify_reauth',
        connectionId: verify.connectionId,
        providerInstanceId: metadata.providerInstanceId,
        generation: metadata.generation,
      },
    });
    const binding = currentRun.applicationOwned.runIdentity.connectionBindings
      .find(candidate => candidate.connectionId === verify.connectionId);
    if (
      !binding ||
      binding.providerInstanceId !== verify.providerInstanceId ||
      standingKind(binding.standing) !== 'user' ||
      metadata.status !== 'connected' ||
      metadata.providerInstanceId !== verify.providerInstanceId
    ) {
      response.status(200).json({ outcome: 'not_completed' });
      return;
    }
    const flow = await oauthConsentFlowStore.getByConsentId(
      verify.tenantId,
      durablePrincipalId,
      verify.consentRef,
    );
    if (
      !flow ||
      flow.status !== 'completed' ||
      Date.parse(flow.expiresAt) <= clock.now().getTime() ||
      flow.tenantId !== verify.tenantId ||
      flow.principalId !== durablePrincipalId
    ) {
      response.status(200).json({ outcome: 'not_completed' });
      return;
    }
    if (flow.providerAccountId !== metadata.providerAccountId) {
      response.status(200).json({ outcome: 'account_mismatch' });
      return;
    }
    if (!includesScopes(metadata.grantedPermissions, flow.requestedScopes)) {
      response.status(200).json({ outcome: 'not_completed' });
      return;
    }
    response.status(200).json({ outcome: 'verified' });
  }));

  internalRouter.post('/connections/list', ...internalGuard, route(async (
    request,
    response,
    startedAtMs,
  ) => {
    const listRequest = parseConnectionListRequest(request.body);
    let connections: Awaited<ReturnType<typeof listOwnedConnectionSummaries>>;
    try {
      connections = await listOwnedConnectionSummaries(
        credentialStore,
        listRequest,
      );
    } catch (error) {
      if (
        error instanceof SanitizedBrokerError &&
        error.code === 'TOKEN_BROKER_CONNECTION_UNAVAILABLE'
      ) {
        return rejectConnectionUnavailable({
          auditLogSink,
          auditHmac: policy.auditHmac,
          clock,
          tenantRef: listRequest.tenantRef,
          principal: listRequest.principal,
          operation: 'connections.list',
          startedAtMs,
          floorMs: policy.uniformDenialFloorMs,
        });
      }
      throw error;
    }
    response.status(200).json({ connections });
  }));

  internalRouter.post('/connections/revoke', ...internalGuard, route(async (
    request,
    response,
    startedAtMs,
  ) => {
    const revocation = parseConnectionRevocationRequest(request.body);
    const result = await revokeOwnedConnection(
      revocation,
      {
        store: credentialStore,
        keyProtectionProvider,
        providers,
        providerInstances,
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        startedAtMs,
        uniformDenialFloorMs: policy.uniformDenialFloorMs,
      },
      responseAbortSignal(response),
    );
    response.status(result.status === 'revoked' ? 200 : 202).json(result);
  }));

  internalRouter.post('/oauth/exchange-callback', ...internalGuard, route(async (
    request,
    response,
  ) => {
    const callback = parseOAuthCallbackExchangeRequest(request.body);
    const result = await exchangeOAuthCallback(
      callback,
      {
        store: credentialStore,
        consentStore: oauthConsentFlowStore,
        keyProtectionProvider,
        providers,
        providerInstances,
        auditLogSink,
        auditHmac: policy.auditHmac,
        clock,
        claimLeaseMs: policy.oauthClaimLeaseMs,
      },
      responseAbortSignal(response),
    );
    response.status(200).json(result);
  }));
  app.use('/internal/v1', internalRouter);

  if (options.adminOptions) {
    if (
      options.adminOptions.credentialStore !== credentialStore ||
      options.adminOptions.keyProtectionProvider !== keyProtectionProvider ||
      options.adminOptions.providers !== providers ||
      options.adminOptions.providerInstances !== providerInstances ||
      options.adminOptions.auditLogSink !== auditLogSink
    ) {
      throw new TypeError('Admin broker composition does not share P7 dependencies');
    }
    if (
      !(keyProtectionProvider instanceof BoundedKeyProtectionProvider)
    ) {
      throw new TypeError(
        'A bounded KeyProtectionProvider is required for admin operations',
      );
    }
    if (config.breakGlassToken !== undefined) {
      const localTransportToken = config.breakGlassToken;
      const staticTransportGate = bearerAuthenticator(localTransportToken);
      app.use('/internal/v1/admin', (request, response, next) => {
        void staticTransportGate(request).then(authenticated => {
          if (!authenticated) {
            response.status(401).json({ code: 'UNAUTHENTICATED' });
            return;
          }
          next();
        }).catch(next);
      });
    }
    app.use(
      '/internal/v1/admin',
      createTokenBrokerAdminRouter(options.adminOptions),
    );
  }
  app.use(createTokenBrokerErrorMiddleware({
    auditLogSink,
    auditHmac: policy.auditHmac,
    clock,
  }));
  return app;
}

/** Starts the B2 broker listener and never initializes a Temporal poller. */
export async function startTokenBroker(
  options: TokenBrokerHttpAppOptions & { readonly host?: string },
): Promise<Server> {
  requireExchangeReadiness(options);
  const app = createTokenBrokerHttpApp(options);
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
