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
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  type BrokerClock,
  type BrokerCredentialProviderRegistry,
  type ConnectionMetadata,
  type CredentialStore,
  type KeyProtectionProvider,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import type {
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import type {
  BreakGlassApprovalStore,
} from '@ai-crew-suite/storage-postgres/broker';
import {
  createTenantRef,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  consumeBreakGlassApproval,
  verifiedOperatorForRequest,
  type BreakGlassApprovalVerifier,
  type TokenBrokerBreakGlassAuthenticator,
} from './admin-auth.js';
import {
  canonicalAdminActionDigest,
  parseBreakGlassOperationRequest,
  type AdminMutationKind,
  type BreakGlassOperationRequest,
} from './admin-operation.js';
import {
  createAdminRouteMiddleware,
  withAdminRoutePermit,
} from './admin-route-middleware.js';
import {
  appendBreakGlassAudit,
  type BreakGlassAuditDegradationSink,
  type BreakGlassAuditDetails,
} from './break-glass-audit.js';
import type { BrokerAuditHmacConfig } from './audit-attribution.js';
import {
  rewrapDeprecatedCredentials,
} from './credential-rewrap.js';
import {
  sweepIdleCredentials,
} from './credential-idle-sweep.js';
import {
  offboardPrincipal,
  parseCanonicalOffboardPrincipal,
} from './principal-offboarding.js';
import {
  invalidRouteRequest,
  lifecycleDependencyUnavailableRouteError,
  unauthenticatedRouteError,
} from './route-errors.js';
import { upsertServiceCredential } from './service-credential.js';
import type { SingleFlightGuard } from './single-flight.js';
import {
  brokerPrincipalAuditEvidence,
  canonicalBrokerPrincipalRef,
} from './audit-attribution.js';

/** Frozen route policy for all P8 administrative operations. */
export interface TokenBrokerAdminRoutePolicy {
  readonly maximumConcurrentOperations: number;
  readonly rateLimitMaximum: number;
  readonly rateLimitWindowMs: number;
  readonly rewrapBatchSize: number;
  readonly offboardMaximumConnections: number;
  readonly sweepBatchSize: number;
  readonly idleSweepMaximumAgeDays: number;
  readonly pitrRetentionDays: number;
  readonly ticketRefPattern: RegExp;
}

/** Complete dependency graph required when P8 admin routes are enabled. */
export interface TokenBrokerAdminRouteOptions {
  readonly policy: TokenBrokerAdminRoutePolicy;
  readonly authenticateOperator: TokenBrokerBreakGlassAuthenticator;
  readonly approvalVerifier: BreakGlassApprovalVerifier;
  readonly approvalStore: BreakGlassApprovalStore;
  readonly credentialStore: CredentialStore;
  readonly oauthConsentFlowStore: OAuthConsentFlowStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditLogSink: Parameters<typeof appendBreakGlassAudit>[0]['auditLogSink'];
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly singleFlight: SingleFlightGuard;
  readonly degradationSink?: BreakGlassAuditDegradationSink;
}

interface MutationPlan<T> {
  readonly operation: AdminMutationKind;
  readonly authorization: BreakGlassOperationRequest;
  readonly actionDigest: string;
  readonly canonicalPrincipalRef?: string;
  readonly preDetails?: BreakGlassAuditDetails;
  readonly work: () => Promise<T>;
  readonly terminalDetails: (result: T) => BreakGlassAuditDetails;
  readonly outcome: (result: T) => 'completed' | 'incomplete';
  readonly respond: (result: T) => void;
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredText(
  value: unknown,
  code: string,
  maximum = 512,
): string {
  if (
    typeof value !== 'string' ||
    [...value].length < 1 ||
    [...value].length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw invalidRouteRequest(code);
  }
  return value;
}

function optionalBatch(value: unknown, code: string): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 1_000
  ) {
    throw invalidRouteRequest(code);
  }
  return value;
}

function stringList(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 1_024 ||
    !value.every(item => typeof item === 'string' &&
      item.length > 0 &&
      item.length <= 512)
  ) {
    throw invalidRouteRequest('INVALID_SERVICE_CREDENTIAL_REQUEST');
  }
  return Object.freeze([...value]);
}

function actionDigest(
  value: unknown,
  operation: AdminMutationKind,
  principalId?: string,
): string {
  if (!record(value)) throw invalidRouteRequest('INVALID_ADMIN_REQUEST');
  return canonicalAdminActionDigest({
    ...value,
    operation,
    ...(principalId === undefined ? {} : { principalId }),
  });
}

async function executeMutation<T>(
  options: ExecuteContext,
  plan: MutationPlan<T>,
): Promise<void> {
  const operator = plan.authorization === undefined
    ? undefined
    : verifiedOperatorForRequest(options.currentRequest);
  if (operator === undefined) throw unauthenticatedRouteError();
  const artifact = await options.approvalVerifier.verify({
    initiator: operator,
    approverOperatorId: plan.authorization.approverOperatorId,
    approvalArtifact: plan.authorization.approvalArtifact,
    actionDigest: plan.actionDigest,
    now: options.clock.now(),
    tenantRef: plan.authorization.tenantRef,
  });
  const auditInput = {
    tenantRef: plan.authorization.tenantRef,
    operation: plan.operation,
    operator,
    approverOperatorId: plan.authorization.approverOperatorId,
    actionDigest: plan.actionDigest,
    ...(plan.canonicalPrincipalRef === undefined
      ? {}
      : { canonicalPrincipalRef: plan.canonicalPrincipalRef }),
    ...(plan.preDetails === undefined ? {} : { details: plan.preDetails }),
  };
  await appendBreakGlassAudit(options, auditInput, { name: 'pre_mutation' });
  let terminalResultEmitted = false;
  try {
    await consumeBreakGlassApproval(options.approvalStore, {
      tenantRef: plan.authorization.tenantRef,
      approvalArtifact: plan.authorization.approvalArtifact,
      artifact,
      now: options.clock.now(),
    });
    const result = await plan.work();
    await appendBreakGlassAudit(options, {
      ...auditInput,
      details: plan.terminalDetails(result),
    }, {
      name: 'terminal',
      outcome: plan.outcome(result),
    });
    terminalResultEmitted = true;
    plan.respond(result);
  } catch (error) {
    if (!terminalResultEmitted) {
      await appendBreakGlassAudit(options, auditInput, {
        name: 'terminal',
        outcome: 'failed',
      });
    }
    throw error;
  }
}

interface ExecuteContext extends TokenBrokerAdminRouteOptions {
  readonly currentRequest: Request;
}

function withPermit<T>(
  options: TokenBrokerAdminRouteOptions,
  request: Request,
  plan: MutationPlan<T>,
): Promise<void> {
  const context: ExecuteContext = {
    ...options,
    currentRequest: request,
  };
  return withAdminRoutePermit(
    request,
    () => executeMutation(context, plan),
  );
}

async function revokeOne(
  options: TokenBrokerAdminRouteOptions,
  tenantRef: TenantRef,
  connectionId: string,
  metadata: ConnectionMetadata,
  signal: AbortSignal,
): Promise<
  | { readonly status: 'revoked'; readonly connectionId: string }
  | { readonly status: 'revocation_pending'; readonly connectionId: string }
> {
  const encrypted = await options.credentialStore.readSecret(
    tenantRef,
    connectionId,
  );
  if (encrypted === undefined) {
    throw lifecycleDependencyUnavailableRouteError();
  }
  const grant = await decryptCredentialPayload(encrypted, {
    tenantRef,
    connectionId,
    principal: metadata.principal,
    providerInstanceId: metadata.providerInstanceId,
    generation: metadata.generation,
  }, options.keyProtectionProvider);
  const attribution = brokerPrincipalAuditEvidence(
    options.auditHmac,
    canonicalBrokerPrincipalRef(metadata.principal),
  );
  const retry = await encryptCredentialPayload({
    payload: grant,
    tenantRef,
    connectionId,
    principal: {
      kind: 'service',
      servicePrincipalId: `hmac-sha256:${attribution.principalHash}`,
    },
    providerInstanceId: metadata.providerInstanceId,
    generation: metadata.generation + 1,
  }, options.keyProtectionProvider);
  const instance = options.providerInstances.resolveRequired(
    metadata.providerInstanceId,
  );
  const provider = options.providers.resolve(instance.providerType);
  if (provider === undefined) {
    throw lifecycleDependencyUnavailableRouteError();
  }
  let state:
    | { readonly outcome: 'revoked' }
    | {
        readonly outcome: 'revocation_pending';
        readonly pendingReason:
          | 'upstream_failed'
          | 'upstream_timeout'
          | 'unsupported';
        readonly principalHash: string;
        readonly auditHmacKeyVersion: string;
        readonly retryCredential: typeof retry;
        readonly retryGeneration: number;
      };
  try {
    const outcome = await provider.revokeGrant({
      tenantRef,
      principal: metadata.principal,
      providerInstance: instance,
      accessToken: grant.accessToken,
      connectionId,
    }, signal);
    state = outcome === 'revoked' || outcome === 'already_revoked'
      ? { outcome: 'revoked' }
      : {
          outcome: 'revocation_pending',
          pendingReason: 'unsupported',
          principalHash: attribution.principalHash,
          auditHmacKeyVersion: attribution.auditHmacKeyVersion,
          retryCredential: retry,
          retryGeneration: retry.generation,
        };
  } catch (error) {
    state = {
      outcome: 'revocation_pending',
      pendingReason: typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError')
        ? 'upstream_timeout'
        : 'upstream_failed',
      principalHash: attribution.principalHash,
      auditHmacKeyVersion: attribution.auditHmacKeyVersion,
      retryCredential: retry,
      retryGeneration: retry.generation,
    };
  }
  const purged =
    await options.credentialStore.purgeOwnedConnectionAfterRevocation({
      tenantRef,
      principal: metadata.principal,
      connectionId,
      providerInstanceId: metadata.providerInstanceId,
      state,
      expectedGeneration: metadata.generation,
    });
  if (purged !== 'ok') {
    throw lifecycleDependencyUnavailableRouteError();
  }
  return state.outcome === 'revoked'
    ? { status: 'revoked', connectionId }
    : { status: 'revocation_pending', connectionId };
}

function responseSignal(response: Response): AbortSignal {
  const controller = new AbortController();
  response.once('close', () => {
    if (!response.writableEnded) controller.abort();
  });
  return controller.signal;
}

/** Creates the one shared five-route P8 administrative router. */
export function createTokenBrokerAdminRouter(
  options: TokenBrokerAdminRouteOptions,
): express.Router {
  const router = express.Router();
  router.use(...createAdminRouteMiddleware({
    authenticateOperator: options.authenticateOperator,
    auditLogSink: options.auditLogSink,
    auditHmac: options.auditHmac,
    clock: options.clock,
    maximumConcurrentOperations: options.policy.maximumConcurrentOperations,
    rateLimitMaximum: options.policy.rateLimitMaximum,
    rateLimitWindowMs: options.policy.rateLimitWindowMs,
  }));

  router.post('/credentials/revoke', (request, response, next) => {
    const operation = 'credentials.revoke';
    const authorization = parseBreakGlassOperationRequest(
      request.body,
      options.policy.ticketRefPattern,
      operation,
    );
    if (!record(request.body)) {
      next(invalidRouteRequest('INVALID_ADMIN_REVOCATION_REQUEST'));
      return;
    }
    const connectionId = requiredText(
      request.body['connectionId'],
      'INVALID_ADMIN_REVOCATION_REQUEST',
      256,
    );
    void (async () => {
      const metadata = await options.credentialStore.getMetadata(
        authorization.tenantRef,
        connectionId,
      );
      if (metadata === undefined) {
        throw invalidRouteRequest('INVALID_ADMIN_REVOCATION_TARGET');
      }
      await withPermit(options, request, {
        operation,
        authorization,
        actionDigest: actionDigest(request.body, operation),
        canonicalPrincipalRef: canonicalBrokerPrincipalRef(metadata.principal),
        preDetails: { connectionId },
        work: () => revokeOne(
          options,
          authorization.tenantRef,
          connectionId,
          metadata,
          responseSignal(response),
        ),
        terminalDetails: result => ({
          connectionId,
          hasMore: result.status !== 'revoked',
        }),
        outcome: result => result.status === 'revoked'
          ? 'completed'
          : 'incomplete',
        respond: result => response.status(
          result.status === 'revoked' ? 200 : 202,
        ).json(result),
      });
    })().catch(next);
  });

  router.post('/credentials/rewrap', (request, response, next) => {
    const operation = 'credentials.rewrap';
    const authorization = parseBreakGlassOperationRequest(
      request.body,
      options.policy.ticketRefPattern,
      operation,
    );
    if (!record(request.body)) {
      next(invalidRouteRequest('INVALID_REWRAP_REQUEST'));
      return;
    }
    const activeKekId = requiredText(
      request.body['activeKekId'],
      'INVALID_REWRAP_REQUEST',
    );
    const activeKekVersion = requiredText(
      request.body['activeKekVersion'],
      'INVALID_REWRAP_REQUEST',
      128,
    );
    const requestedBatchSize = optionalBatch(
      request.body['batchSize'],
      'INVALID_REWRAP_REQUEST',
    );
    void withPermit(options, request, {
      operation,
      authorization,
      actionDigest: actionDigest(request.body, operation),
      work: () => rewrapDeprecatedCredentials({
        tenantRef: authorization.tenantRef,
        activeKekId,
        activeKekVersion,
        ...(requestedBatchSize === undefined ? {} : { requestedBatchSize }),
      }, {
        store: options.credentialStore,
        keyProtectionProvider: options.keyProtectionProvider,
        singleFlight: options.singleFlight,
        configuredBatchSize: options.policy.rewrapBatchSize,
        pitrRetentionDays: options.policy.pitrRetentionDays,
        clock: options.clock,
      }, responseSignal(response)),
      terminalDetails: result => result,
      outcome: () => 'completed',
      respond: result => response.status(200).json(result),
    }).catch(next);
  });

  router.post('/credentials/service', (request, response, next) => {
    const operation = 'credentials.service';
    const authorization = parseBreakGlassOperationRequest(
      request.body,
      options.policy.ticketRefPattern,
      operation,
    );
    if (!record(request.body)) {
      next(invalidRouteRequest('INVALID_SERVICE_CREDENTIAL_REQUEST'));
      return;
    }
    const principal: PrincipalRef = {
      kind: 'service',
      servicePrincipalId: requiredText(
        request.body['principalId'],
        'INVALID_SERVICE_CREDENTIAL_REQUEST',
      ),
    };
    const providerInstanceId = requiredText(
      request.body['providerInstanceId'],
      'INVALID_SERVICE_CREDENTIAL_REQUEST',
      256,
    );
    const destinationOrigin = requiredText(
      request.body['destinationOrigin'],
      'INVALID_SERVICE_CREDENTIAL_REQUEST',
      2_048,
    );
    const expectedGeneration = request.body['expectedGeneration'];
    if (
      expectedGeneration !== undefined &&
      (
        typeof expectedGeneration !== 'number' ||
        !Number.isSafeInteger(expectedGeneration) ||
        expectedGeneration < 0
      )
    ) {
      next(invalidRouteRequest('INVALID_SERVICE_CREDENTIAL_REQUEST'));
      return;
    }
    void withPermit(options, request, {
      operation,
      authorization,
      actionDigest: actionDigest(request.body, operation),
      canonicalPrincipalRef: canonicalBrokerPrincipalRef(principal),
      preDetails: { providerInstanceId },
      work: () => upsertServiceCredential({
        tenantRef: authorization.tenantRef,
        principal: {
          kind: 'service',
          servicePrincipalId: principal.servicePrincipalId,
        },
        providerInstanceId,
        destinationOrigin,
        requiredScopes: stringList(request.body['requiredScopes']),
        ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
      }, {
        store: options.credentialStore,
        keyProtectionProvider: options.keyProtectionProvider,
        providers: options.providers,
        providerInstances: options.providerInstances,
      }, responseSignal(response)),
      terminalDetails: result => ({
        providerInstanceId,
        connectionId: result.connectionId,
        generation: result.generation,
      }),
      outcome: () => 'completed',
      respond: result => response.status(
        result.status === 'created' ? 201 : 200,
      ).json(result),
    }).catch(next);
  });

  router.post('/principals/:principalId/offboard', (
    request,
    response,
    next,
  ) => {
    const operation = 'principals.offboard';
    const authorization = parseBreakGlassOperationRequest(
      request.body,
      options.policy.ticketRefPattern,
      operation,
    );
    const principal = parseCanonicalOffboardPrincipal(
      request.params['principalId'] ?? '',
    );
    void withPermit(options, request, {
      operation,
      authorization,
      actionDigest: actionDigest(request.body, operation, (
        principal.kind === 'user'
          ? `user:${principal.entityRef}`
          : `service:${principal.servicePrincipalId}`
      )),
      canonicalPrincipalRef: canonicalBrokerPrincipalRef(principal),
      work: () => offboardPrincipal({
        tenantRef: authorization.tenantRef,
        principal,
        maximumConnections: options.policy.offboardMaximumConnections,
      }, {
        store: options.credentialStore,
        consentStore: options.oauthConsentFlowStore,
        keyProtectionProvider: options.keyProtectionProvider,
        providers: options.providers,
        providerInstances: options.providerInstances,
        auditHmac: options.auditHmac,
        clock: options.clock,
      }, responseSignal(response)),
      terminalDetails: result => ({
        unresolvedRevocationsCount: result.unresolvedRevocationsCount,
        remainingConnectionsCount: result.remainingConnectionsCount,
        hasMore: result.hasMore,
      }),
      outcome: result => result.status === 'completed'
        ? 'completed'
        : 'incomplete',
      respond: result => response.status(
        result.status === 'completed' ? 200 : 202,
      ).json(result),
    }).catch(next);
  });

  router.post('/credentials/sweep-idle', (request, response, next) => {
    const operation = 'credentials.sweep-idle';
    const authorization = parseBreakGlassOperationRequest(
      request.body,
      options.policy.ticketRefPattern,
      operation,
    );
    if (!record(request.body)) {
      next(invalidRouteRequest('INVALID_IDLE_SWEEP_REQUEST'));
      return;
    }
    const tenantValue = request.body['tenantRef'];
    let tenantRef: TenantRef | undefined;
    try {
      tenantRef = tenantValue === undefined
        ? undefined
        : createTenantRef(requiredText(
            tenantValue,
            'INVALID_IDLE_SWEEP_REQUEST',
            256,
          ));
    } catch {
      next(invalidRouteRequest('INVALID_IDLE_SWEEP_REQUEST'));
      return;
    }
    const requestedBatchSize = optionalBatch(
      request.body['batchSize'],
      'INVALID_IDLE_SWEEP_REQUEST',
    );
    void withPermit(options, request, {
      operation,
      authorization,
      actionDigest: actionDigest(request.body, operation),
      work: () => sweepIdleCredentials({
        ...(tenantRef === undefined ? {} : { tenantRef }),
        ...(requestedBatchSize === undefined ? {} : { requestedBatchSize }),
      }, {
        ...options,
        store: options.credentialStore,
        consentStore: options.oauthConsentFlowStore,
        singleFlight: options.singleFlight,
        configuredBatchSize: options.policy.sweepBatchSize,
        maximumIdleAgeDays: options.policy.idleSweepMaximumAgeDays,
      }, responseSignal(response)),
      terminalDetails: result => result,
      outcome: result => result.hasMore ? 'incomplete' : 'completed',
      respond: result => response.status(200).json(result),
    }).catch(next);
  });

  return router;
}
