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
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import type { Request, RequestHandler, Response, Router } from 'express';
import type { LoggerService } from '@backstage/backend-plugin-api';
import type {
  ConnectionManagementPort,
  ExternalBrokerBundleV1,
  OAuthCallbackExchangeClient,
  PublicOAuth2ProviderInstanceConfig,
} from '@ai-crew-suite/token-broker-client';
import {
  OAuth2AuthorizationBuilder,
  TokenBrokerClientError,
  validateOAuthCallbackParameters,
} from '@ai-crew-suite/token-broker-client';
import type {
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import { PlatformError } from '@ai-crew-suite/workflow-core';
import type { TemporalRunGateway } from '@ai-crew-suite/temporal-adapter/client';
import { deriveWorkflowId } from '@ai-crew-suite/temporal-adapter/client';
import { principalId, type ResolvedIngress } from '../auth/ingress.js';
import type { RateLimiter } from '../auth/rate-limit.js';
import type { OAuthVerifierCustody } from '../oauth/oauth-verifier-custody.js';
import {
  oauthCompletedRedirect,
  oauthErrorRedirect,
  validatePostConnectRedirectUri,
} from '../oauth/oauth-redirect-policy.js';
import type { OAuthCallbackResume } from '../oauth/oauth-callback-resume.js';
import { renderOAuthCallbackResumeHtml } from '../oauth/oauth-callback-resume.js';
import { CONTROL_PLANE_PERMISSIONS } from '../permissions.js';
import type { ControlPlanePermission } from '../permissions.js';
import { requestCorrelationId, wrapAsyncRouteHandlers } from '../errors.js';

const DEFAULT_POST_CONNECT_PATH = '/ai-crew-suite/connections';
const MAX_IDENTIFIER_LENGTH = 256;
const CONSENT_LIFETIME_MS = 10 * 60_000;
const CLAIM_LEASE_MS = 60_000;

type ConnectionManagement = Pick<
  ConnectionManagementPort,
  'listConnections' | 'revokeConnection'
>;

/** Public capability projection for the configured connection broker. */
export interface ConnectionBrokerStatus {
  readonly mode:
    | 'kms-envelope-custody'
    | 'external-broker'
    | 'ephemeral-interactive';
  readonly label: 'Local Token Broker' | 'External Credential Provider';
  readonly externalProvider?: string;
  readonly providerLabel?: string;
  readonly capabilities: {
    readonly binding: 'available' | 'unsupported';
    readonly management: 'available' | 'unsupported';
    readonly consent: 'available' | 'unsupported';
  };
}

/** Public-only P9 configuration projection safe to pass into request handlers. */
export interface ConnectionsBrowserRuntimeConfig {
  readonly mode:
    | 'kms-envelope-custody'
    | 'external-broker'
    | 'ephemeral-interactive';
  readonly providerInstances: readonly PublicOAuth2ProviderInstanceConfig[];
  readonly allowedPostConnectOrigins: readonly string[];
  readonly allowLoopbackPostConnectRedirect: boolean;
  readonly maxPendingConsentsPerPrincipal: number;
  readonly externalProvider?: string;
}

/** Dependencies for the browser-owned P9 connections and OAuth router. */
export interface ConnectionsRouteDependencies {
  readonly config: ConnectionsBrowserRuntimeConfig;
  readonly resolveIngress: (request: Request) => Promise<ResolvedIngress>;
  readonly authorize: (
    request: Request,
    permission: ControlPlanePermission,
  ) => Promise<void>;
  readonly consentStore?: OAuthConsentFlowStore;
  readonly verifierCustody?: OAuthVerifierCustody;
  readonly callbackResume?: OAuthCallbackResume;
  readonly management?: ConnectionManagement;
  readonly callbackExchange?: Pick<
    OAuthCallbackExchangeClient,
    'exchangeCallback'
  >;
  readonly externalBundle?: Pick<
    ExternalBrokerBundleV1,
    'binding' | 'consent' | 'management'
  >;
  readonly rateLimiter?: RateLimiter;
  readonly clock?: () => Date;
  readonly random?: (size: number) => Buffer;
  readonly getRun: (
    tenantRef: string,
    runId: string,
  ) => Promise<OwnedRunProjection | undefined>;
  readonly temporal: Pick<TemporalRunGateway, 'signalRun'>;
  readonly auditAction: (
    ingress: ResolvedIngress,
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  readonly logger: Pick<LoggerService, 'error'>;
  readonly hashState?: (state: string) => string;
}

interface OAuthStartInput {
  readonly providerInstanceId: string;
  readonly requestedScopes?: readonly string[];
  readonly postConnectRedirectUri?: string;
}

interface OwnedRunProjection {
  readonly applicationOwned: {
    readonly tenantRef: string;
    readonly principalRef: string;
    readonly admissionIdempotencyKey: string;
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
): Readonly<Record<string, unknown>> | undefined {
  if (
    !isRecord(value) ||
    Reflect.ownKeys(value).some(key => typeof key !== 'string') ||
    Object.keys(value).some(key => !allowed.includes(key)) ||
    required.some(key => !Object.hasOwn(value, key))
  ) {
    return undefined;
  }
  return value;
}

function boundedText(value: unknown, maximum = MAX_IDENTIFIER_LENGTH): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new PlatformError('VALIDATION_FAILED');
  }
  return value;
}

function parseStartInput(
  value: unknown,
  deps: ConnectionsRouteDependencies,
): OAuthStartInput {
  const record = exactKeys(
    value,
    ['providerInstanceId', 'requestedScopes', 'postConnectRedirectUri'],
    ['providerInstanceId'],
  );
  if (!record) throw new PlatformError('VALIDATION_FAILED');
  const providerInstanceId = boundedText(record['providerInstanceId']);
  let requestedScopes: readonly string[] | undefined;
  const requested = record['requestedScopes'];
  if (requested !== undefined) {
    if (
      !Array.isArray(requested) ||
      requested.length === 0 ||
      requested.length > 64
    ) {
      throw new PlatformError('VALIDATION_FAILED');
    }
    const scopes: string[] = [];
    for (const candidate of requested) {
      scopes.push(boundedText(candidate, 256));
    }
    requestedScopes = Object.freeze(scopes);
  }
  const rawRedirect = record['postConnectRedirectUri'];
  let postConnectRedirectUri: string | undefined;
  if (rawRedirect !== undefined) {
    try {
      postConnectRedirectUri = validatePostConnectRedirectUri(
        boundedText(rawRedirect, 2_048),
        deps.config,
      );
    } catch {
      throw new PlatformError('VALIDATION_FAILED');
    }
  }
  return Object.freeze({
    providerInstanceId,
    ...(requestedScopes === undefined ? {} : { requestedScopes }),
    ...(postConnectRedirectUri === undefined ? {} : { postConnectRedirectUri }),
  });
}

function setNoStore(response: Response): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
}

function configuredBrowserOrigins(
  config: ConnectionsBrowserRuntimeConfig,
): ReadonlySet<string> {
  const origins = new Set(config.allowedPostConnectOrigins);
  for (const provider of config.providerInstances) {
    try {
      origins.add(new URL(provider.redirectUri).origin);
    } catch {
      throw new Error('Validated provider redirect became invalid');
    }
  }
  return origins;
}

function validateMutationOrigin(
  request: Request,
  origins: ReadonlySet<string>,
): void {
  const fetchSite = request.header('sec-fetch-site');
  if (
    fetchSite !== undefined &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'none'
  ) {
    throw new PlatformError('FORBIDDEN');
  }
  const origin = request.header('origin');
  if (origin !== undefined) {
    if (!origins.has(origin)) throw new PlatformError('FORBIDDEN');
    return;
  }
  if (!/^Bearer\s+\S+$/u.test(request.header('authorization') ?? '')) {
    throw new PlatformError('FORBIDDEN');
  }
}

function authenticationFailed(error: unknown): boolean {
  if (error instanceof PlatformError) {
    return error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN';
  }
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return false;
  }
  const status = Number(error.status);
  return status === 401 || status === 403;
}

function unsupported(
  response: Response,
): void {
  response.status(501).json({
    code: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
    message: 'This operation is managed by the external broker.',
    retryable: false,
    correlationId:
      typeof response.locals['correlationId'] === 'string'
        ? response.locals['correlationId']
        : randomUUID(),
  });
}

function brokerStatus(
  dependencies: ConnectionsRouteDependencies,
): ConnectionBrokerStatus {
  const external = dependencies.config.mode === 'external-broker';
  const local = dependencies.config.mode === 'kms-envelope-custody';
  const providerLabel = dependencies.config.providerInstances.find(
    provider => provider.providerInstanceId ===
      dependencies.config.externalProvider,
  )?.displayName;
  return Object.freeze({
    mode: dependencies.config.mode,
    label: external
      ? 'External Credential Provider'
      : 'Local Token Broker',
    ...(external && dependencies.config.externalProvider
      ? { externalProvider: dependencies.config.externalProvider }
      : {}),
    ...(external && providerLabel ? { providerLabel } : {}),
    capabilities: Object.freeze({
      binding: external
        ? dependencies.externalBundle?.binding
          ? 'available'
          : 'unsupported'
        : local
          ? 'available'
          : 'unsupported',
      management: external
        ? dependencies.externalBundle?.management
          ? 'available'
          : 'unsupported'
        : local
          ? 'available'
          : 'unsupported',
      consent: external
        ? dependencies.externalBundle?.consent
          ? 'available'
          : 'unsupported'
        : local
          ? 'available'
          : 'unsupported',
    }),
  });
}

function connectorRevision(
  provider: PublicOAuth2ProviderInstanceConfig,
): string {
  return createHash('sha256')
    .update(JSON.stringify({
      providerInstanceId: provider.providerInstanceId,
      displayName: provider.displayName,
      dialectId: provider.dialectId,
      clientId: provider.clientId,
      authorizationUrl: provider.authorizationUrl,
      issuer: provider.issuer,
      redirectUri: provider.redirectUri,
      defaultScopes: provider.defaultScopes,
      allowedScopes: provider.allowedScopes,
      pkceMethod: provider.pkceMethod,
    }))
    .digest('hex');
}

function defaultStateHash(state: string): string {
  return createHash('sha256').update(state, 'ascii').digest('hex');
}

function externalAuthorizationUrl(value: string): string {
  if (value.length === 0 || value.length > 2_048 || value.trim() !== value) {
    throw new TypeError('External authorization URL is invalid');
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError('External authorization URL is invalid');
  }
  const loopback = parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.hash.length > 0 ||
    (parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && loopback))
  ) {
    throw new TypeError('External authorization URL is invalid');
  }
  return parsed.toString();
}

function providerById(
  config: ConnectionsBrowserRuntimeConfig,
  providerInstanceId: string,
): PublicOAuth2ProviderInstanceConfig {
  const provider = config.providerInstances.find(candidate =>
    candidate.providerInstanceId === providerInstanceId,
  );
  if (!provider) throw new PlatformError('NOT_FOUND');
  return provider;
}

function consumeRateLimit(
  deps: ConnectionsRouteDependencies,
  ingress: ResolvedIngress,
): void {
  deps.rateLimiter?.consume(
    ingress.tenantRef,
    principalId(ingress.principalRef),
  );
}

function translateClientError(error: TokenBrokerClientError): PlatformError {
  if (
    error.code === 'TOKEN_BROKER_OAUTH_INPUT_INVALID' ||
    error.code === 'TOKEN_BROKER_OAUTH_CONFIG_INVALID'
  ) {
    return new PlatformError('VALIDATION_FAILED');
  }
  if (
    error.code === 'TOKEN_BROKER_REQUEST_TIMEOUT' ||
    error.code === 'TOKEN_BROKER_UPSTREAM_UNAVAILABLE' ||
    error.code === 'TOKEN_BROKER_REQUEST_ABORTED'
  ) {
    return new PlatformError('UPSTREAM_UNAVAILABLE');
  }
  return new PlatformError('DEPENDENCY_UNAVAILABLE');
}

function transportFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('status' in error)) {
    return false;
  }
  const status = Number(error.status);
  return status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 409 ||
    status === 422 ||
    status === 429 ||
    status >= 500;
}

function asyncRoute(
  deps: ConnectionsRouteDependencies,
  handler: (request: Request, response: Response) => Promise<void>,
): RequestHandler {
  return (request, response, next) => {
    void handler(request, response).catch(error => {
      if (error instanceof TokenBrokerClientError) {
        if (
          error.code === 'TOKEN_BROKER_OAUTH_INPUT_INVALID' ||
          error.code === 'TOKEN_BROKER_OAUTH_CONFIG_INVALID'
        ) {
          response.status(400).json({
            code: 'VALIDATION_FAILED',
            message: 'The request is invalid.',
            retryable: false,
            correlationId: requestCorrelationId(request),
          });
          return;
        }
        next(translateClientError(error));
        return;
      }
      if (error instanceof PlatformError) {
        next(error);
        return;
      }
      if (transportFailure(error)) {
        next(error);
        return;
      }
      const errorRef = randomUUID();
      deps.logger.error('P9 connections route failed', { errorRef });
      response.status(500).json({
        code: 'INTERNAL_ERROR',
        message: 'The request could not be completed.',
        retryable: false,
        correlationId: requestCorrelationId(request),
        errorRef,
      });
    });
  };
}

function responseCallbackRedirect(
  response: Response,
  redirect: string,
): void {
  setNoStore(response);
  response.redirect(303, redirect);
}

/** Creates the authenticated P9 browser connection router. */
export function createConnectionsRouter(
  dependencies: ConnectionsRouteDependencies,
): Router {
  const router = express.Router();
  const origins = configuredBrowserOrigins(dependencies.config);
  const clock = dependencies.clock ?? (() => new Date());
  const random = dependencies.random ?? randomBytes;

  router.post('/connections/oauth/start', asyncRoute(
    dependencies,
    async (request, response) => {
      setNoStore(response);
      validateMutationOrigin(request, origins);
      const ingress = await dependencies.resolveIngress(request);
      await dependencies.authorize(
        request,
        CONTROL_PLANE_PERMISSIONS.runControl,
      );
      consumeRateLimit(dependencies, ingress);
      const input = parseStartInput(request.body, dependencies);
      const provider = providerById(
        dependencies.config,
        input.providerInstanceId,
      );
      if (dependencies.config.mode === 'external-broker') {
        const consent = dependencies.externalBundle?.consent;
        if (!consent) {
          unsupported(response);
          return;
        }
        const result = await consent.createAuthorizationUrl({
          tenantRef: ingress.tenantRef,
          principal: ingress.principalRef,
          providerInstanceId: provider.providerInstanceId,
          ...(input.postConnectRedirectUri === undefined
            ? {}
            : { postConnectRedirectUri: input.postConnectRedirectUri }),
        }, request.signal ?? AbortSignal.timeout(30_000));
        if (result.status === 'unsupported') {
          unsupported(response);
          return;
        }
        await dependencies.auditAction(ingress, 'oauth.consent_start', {
          mode: 'external',
          providerInstanceId: provider.providerInstanceId,
        });
        let authorizationUrl: string;
        try {
          authorizationUrl = externalAuthorizationUrl(
            result.authorizationUrl,
          );
        } catch {
          throw new PlatformError('DEPENDENCY_UNAVAILABLE');
        }
        response.json({
          authorizationUrl,
          consentId: randomUUID(),
        });
        return;
      }
      if (
        dependencies.config.mode !== 'kms-envelope-custody' ||
        !dependencies.consentStore ||
        !dependencies.consentStore.createWithinPrincipalLimit ||
        !dependencies.verifierCustody
      ) {
        unsupported(response);
        return;
      }
      const consentStore = dependencies.consentStore;
      const createWithinPrincipalLimit =
        consentStore.createWithinPrincipalLimit?.bind(consentStore);
      if (!createWithinPrincipalLimit) {
        throw new PlatformError('INTERNAL_ERROR');
      }
      const verifierCustody = dependencies.verifierCustody;
      const state = random(32).toString('base64url');
      const verifier = random(32).toString('base64url');
      if (state.length !== 43 || verifier.length !== 43) {
        throw new Error('OAuth random source returned invalid entropy length');
      }
      const stateHash = (dependencies.hashState ?? defaultStateHash)(state);
      const codeChallenge = createHash('sha256')
        .update(verifier, 'ascii')
        .digest('base64url');
      const builder = new OAuth2AuthorizationBuilder(provider);
      const authorization = builder.build({
        state,
        codeChallenge,
        requestedScopes: input.requestedScopes,
      });
      if (
        authorization.searchParams.get('code_challenge_method') !== 'S256' ||
        authorization.searchParams.get('redirect_uri') !== provider.redirectUri
      ) {
        throw new Error('OAuth authorization URL drifted from pinned policy');
      }
      const consentId = randomUUID();
      const ciphertext = await verifierCustody.encrypt({
        tenantId: ingress.tenantRef,
        principalId: principalId(ingress.principalRef),
        consentId,
        providerInstanceId: provider.providerInstanceId,
        stateHash,
        verifier,
      });
      const created = await createWithinPrincipalLimit({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId,
          connectorId: provider.providerInstanceId,
          connectorRevisionDigest: connectorRevision(provider),
          requestedScopes:
            input.requestedScopes ?? provider.defaultScopes,
          stateHash,
          codeVerifierCiphertext: ciphertext,
          redirectUri: provider.redirectUri,
          expiresAt: new Date(clock().getTime() + CONSENT_LIFETIME_MS).toISOString(),
          status: 'pending',
        }, dependencies.config.maxPendingConsentsPerPrincipal);
      if (created !== 'created') {
        throw new PlatformError('RATE_LIMITED');
      }
      await dependencies.auditAction(ingress, 'oauth.consent_start', {
        mode: 'local',
        providerInstanceId: provider.providerInstanceId,
        consentId,
      });
      response.json({
        authorizationUrl: authorization.toString(),
        consentId,
      });
    },
  ));

  router.get('/connections/oauth/callback', asyncRoute(
    dependencies,
    async (request, response) => {
      setNoStore(response);
      if (dependencies.config.mode === 'external-broker') {
        unsupported(response);
        return;
      }
      const callback = validateOAuthCallbackParameters(request.query);
      try {
        await dependencies.resolveIngress(request);
      } catch (error) {
        if (!authenticationFailed(error)) throw error;
      }
      const resume = dependencies.callbackResume;
      if (!resume) throw new PlatformError('INTERNAL_ERROR');
      const continuation = resume.seal(callback);
      response.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'",
      );
      response.status(200).type('html').send(
        renderOAuthCallbackResumeHtml(continuation),
      );
    },
  ));

  router.post('/connections/oauth/callback', asyncRoute(
    dependencies,
    async (request, response) => {
      setNoStore(response);
      validateMutationOrigin(request, origins);
      let ingress: ResolvedIngress;
      try {
        ingress = await dependencies.resolveIngress(request);
        await dependencies.authorize(
          request,
          CONTROL_PLANE_PERMISSIONS.runControl,
        );
      } catch (error) {
        if (!authenticationFailed(error)) throw error;
        const login = new URL('/login', 'https://backstage.invalid');
        login.searchParams.set('oauthError', 'session_expired');
        response.redirect(303, `${login.pathname}${login.search}`);
        return;
      }
      consumeRateLimit(dependencies, ingress);
      if (dependencies.config.mode === 'external-broker') {
        unsupported(response);
        return;
      }
      const body = exactKeys(
        request.body,
        ['continuation'],
        ['continuation'],
      );
      if (!body) throw new PlatformError('VALIDATION_FAILED');
      const continuation = boundedText(body['continuation'], 12_000);
      const resume = dependencies.callbackResume;
      if (!resume) throw new PlatformError('INTERNAL_ERROR');
      const consentStore = dependencies.consentStore;
      if (!consentStore) throw new PlatformError('INTERNAL_ERROR');
      const callback = resume.open(continuation);
      let redirectUri: string;
      try {
        redirectUri = validatePostConnectRedirectUri(
          callback.postConnectRedirectUri ?? DEFAULT_POST_CONNECT_PATH,
          dependencies.config,
        );
      } catch {
        throw new PlatformError('VALIDATION_FAILED');
      }
      const stateHash =
        (dependencies.hashState ?? defaultStateHash)(callback.state);
      const flow = await consentStore.getByStateHash(
        ingress.tenantRef,
        principalId(ingress.principalRef),
        stateHash,
      );
      if (!flow || flow.stateHash !== stateHash) {
        throw new PlatformError('NOT_FOUND');
      }
      const provider = providerById(
        dependencies.config,
        flow.connectorId,
      );
      if (
        flow.redirectUri !== provider.redirectUri ||
        flow.connectorRevisionDigest !== connectorRevision(provider) ||
        (callback.iss !== undefined && callback.iss !== provider.issuer)
      ) {
        await consentStore.failByConsentId({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId: flow.consentId,
          failureCode: 'connector_changed',
        });
        responseCallbackRedirect(
          response,
          oauthErrorRedirect(
            redirectUri,
            dependencies.config,
            'oauth_failed',
          ),
        );
        return;
      }
      const claim = await consentStore.claimByConsentId({
        tenantId: ingress.tenantRef,
        principalId: principalId(ingress.principalRef),
        consentId: flow.consentId,
        leaseMs: CLAIM_LEASE_MS,
      });
      if (claim !== 'claimed') {
        throw new PlatformError('CONFLICT');
      }
      if (callback.error !== undefined) {
        await consentStore.failByConsentId({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId: flow.consentId,
          failureCode: 'provider_callback_denied',
        });
        responseCallbackRedirect(
          response,
          oauthErrorRedirect(
            redirectUri,
            dependencies.config,
            'oauth_failed',
          ),
        );
        return;
      }
      const callbackExchange = dependencies.callbackExchange;
      const verifierCustody = dependencies.verifierCustody;
      if (
        !callbackExchange ||
        !verifierCustody ||
        flow.codeVerifierCiphertext === undefined
      ) {
        await consentStore.failByConsentId({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId: flow.consentId,
          failureCode: 'verifier_custody_unavailable',
        });
        throw new PlatformError('INTERNAL_ERROR');
      }
      let verifier = '';
      try {
        verifier = await verifierCustody.decrypt({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId: flow.consentId,
          providerInstanceId: provider.providerInstanceId,
          stateHash: flow.stateHash,
          ciphertext: flow.codeVerifierCiphertext,
        });
        const result = await callbackExchange.exchangeCallback({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          providerInstanceId: provider.providerInstanceId,
          consentId: flow.consentId,
          authorizationCode: callback.code,
          codeVerifier: verifier,
          redirectUri: provider.redirectUri,
          expectedProviderAccountId: callback.providerAccountId,
        }, request.signal ?? AbortSignal.timeout(30_000));
        if (result.status === 'completed') {
          if (result.providerInstanceId !== provider.providerInstanceId) {
            await consentStore.failByConsentId({
              tenantId: ingress.tenantRef,
              principalId: principalId(ingress.principalRef),
              consentId: flow.consentId,
              failureCode: 'provider_instance_mismatch',
            });
            throw new PlatformError('CONFLICT');
          }
          const finalized = await consentStore.completeByConsentId(
            flow,
            callback.providerAccountId,
            result.connectionId,
          );
          if (finalized !== 'completed') {
            throw new PlatformError('CONFLICT');
          }
          await dependencies.auditAction(
            ingress,
            'oauth.consent_claim',
            {
              consentId: flow.consentId,
              providerInstanceId: provider.providerInstanceId,
              result: 'completed',
            },
          );
          responseCallbackRedirect(
            response,
            oauthCompletedRedirect(
              redirectUri,
              dependencies.config,
              result.connectionId,
              flow.consentId,
            ),
          );
          return;
        }
        await consentStore.failByConsentId({
          tenantId: ingress.tenantRef,
          principalId: principalId(ingress.principalRef),
          consentId: flow.consentId,
          failureCode: 'provider_callback_denied',
        });
        responseCallbackRedirect(
          response,
          oauthErrorRedirect(
            redirectUri,
            dependencies.config,
            'oauth_failed',
          ),
        );
      } finally {
        verifier = '';
      }
    },
  ));

  router.get('/connections', asyncRoute(
    dependencies,
    async (request, response) => {
      const ingress = await dependencies.resolveIngress(request);
      await dependencies.authorize(
        request,
        CONTROL_PLANE_PERMISSIONS.runRead,
      );
      consumeRateLimit(dependencies, ingress);
      const status = brokerStatus(dependencies);
      if (
        !dependencies.management &&
        dependencies.config.mode !== 'external-broker'
      ) {
        unsupported(response);
        return;
      }
      let connections: readonly {
        readonly connectionId: string;
        readonly providerInstanceId: string;
        readonly displayName: string;
        readonly standing: 'user' | 'service' | 'service+actor';
        readonly status: string;
        readonly providerAccountDisplay: string;
        readonly grantedScopes: readonly string[];
        readonly lastUsedAtUtc: string | undefined;
      }[] = [];
      if (dependencies.management) {
        const result = await dependencies.management.listConnections({
          tenantRef: ingress.tenantRef,
          principal: ingress.principalRef,
        }, request.signal ?? AbortSignal.timeout(30_000));
        if ('status' in result) {
          throw new PlatformError('NOT_FOUND');
        }
        connections = result.connections.map(connection => ({
          connectionId: connection.connectionId,
          providerInstanceId: connection.providerInstanceId,
          displayName:
            dependencies.config.providerInstances.find(provider =>
              provider.providerInstanceId === connection.providerInstanceId,
            )?.displayName ?? connection.providerInstanceId,
          standing: connection.standing,
          status: connection.status,
          providerAccountDisplay: connection.providerAccountDisplay,
          grantedScopes: connection.grantedScopes,
          lastUsedAtUtc: connection.lastUsedAtUtc,
        }));
      }
      await dependencies.auditAction(ingress, 'connections.list', {
        count: connections.length,
      });
      response.json({
        connections,
        providers: dependencies.config.providerInstances.map(provider => ({
          providerInstanceId: provider.providerInstanceId,
          displayName: provider.displayName,
          consentMode:
            dependencies.config.mode === 'external-broker'
              ? dependencies.externalBundle?.consent
                ? 'external_managed'
                : 'unsupported'
              : dependencies.config.mode === 'kms-envelope-custody'
                ? 'available'
                : 'unsupported',
        })),
        brokerStatus: status,
      });
    },
  ));

  router.post('/connections/:connectionId/revoke', asyncRoute(
    dependencies,
    async (request, response) => {
      const ingress = await dependencies.resolveIngress(request);
      await dependencies.authorize(
        request,
        CONTROL_PLANE_PERMISSIONS.runControl,
      );
      consumeRateLimit(dependencies, ingress);
      const connectionId = boundedText(request.params['connectionId']);
      if (!dependencies.management) {
        unsupported(response);
        return;
      }
      const result = await dependencies.management.revokeConnection({
        tenantRef: ingress.tenantRef,
        principal: ingress.principalRef,
        connectionId,
      }, request.signal ?? AbortSignal.timeout(30_000));
      if ('reason' in result) throw new PlatformError('NOT_FOUND');
      await dependencies.auditAction(ingress, 'connections.revoke', {
        connectionId,
        status: result.status,
      });
      response.status(result.status === 'revoked' ? 200 : 202).json(result);
    },
  ));

  router.post('/runs/:runId/reauth/resume', asyncRoute(
    dependencies,
    async (request, response) => {
      const ingress = await dependencies.resolveIngress(request);
      await dependencies.authorize(
        request,
        CONTROL_PLANE_PERMISSIONS.runControl,
      );
      const body = exactKeys(
        request.body,
        ['connectionId', 'consentId'],
        ['connectionId', 'consentId'],
      );
      if (!body) throw new PlatformError('VALIDATION_FAILED');
      const runId = boundedText(request.params['runId']);
      const connectionId = boundedText(body['connectionId']);
      const consentId = boundedText(body['consentId']);
      const run = await dependencies.getRun(ingress.tenantRef, runId);
      if (
        !run ||
        run.applicationOwned.tenantRef !== ingress.tenantRef ||
        run.applicationOwned.principalRef !== principalId(ingress.principalRef)
      ) {
        throw new PlatformError('NOT_FOUND');
      }
      if (dependencies.config.mode === 'external-broker') {
        const binding = dependencies.externalBundle?.binding;
        if (!binding) {
          unsupported(response);
          return;
        }
        const connection = await binding.lookupConnection({
          tenantRef: ingress.tenantRef,
          principal: ingress.principalRef,
          connectionIds: [connectionId],
        }, request.signal ?? AbortSignal.timeout(30_000));
        if (
          'status' in connection &&
          connection.status === 'denied'
        ) {
          throw new PlatformError('NOT_FOUND');
        }
        if (
          connection.connectionId !== connectionId ||
          connection.tenantRef !== ingress.tenantRef ||
          principalId(connection.principal) !==
            principalId(ingress.principalRef)
        ) {
          throw new PlatformError('FORBIDDEN');
        }
        const outcome = await binding.verifyReauth({
          runId,
          tenantRef: ingress.tenantRef,
          principal: ingress.principalRef,
          connectionId,
          consentRef: consentId,
          providerInstanceId: connection.providerInstanceId,
        }, request.signal ?? AbortSignal.timeout(30_000));
        if (outcome.outcome === 'not_completed') {
          response.status(202).json({
            status: 'verification_pending',
            resumed: false,
          });
          return;
        }
        if (outcome.outcome === 'access_revoked') {
          throw new PlatformError('ACCESS_REVOKED');
        }
        if (outcome.outcome === 'account_mismatch') {
          throw new PlatformError('FORBIDDEN');
        }
        if (outcome.outcome !== 'verified') {
          throw new PlatformError('DEPENDENCY_UNAVAILABLE');
        }
        await dependencies.temporal.signalRun(
          deriveWorkflowId(
            ingress.tenantRef,
            run.applicationOwned.admissionIdempotencyKey,
          ),
          'reauthCompleted',
          [{
            connectionId,
            consentRef: consentId,
          }],
        );
        await dependencies.auditAction(ingress, 'reauth.resume', {
          runId,
          connectionId,
          consentAuthorized: true,
          mode: 'external',
        });
        response.status(202).json({
          status: 'resumed',
          resumed: true,
        });
        return;
      }
      const consentStore = dependencies.consentStore;
      if (!consentStore) {
        throw new PlatformError('INTERNAL_ERROR');
      }
      const flow = await consentStore.getByConsentId(
        ingress.tenantRef,
        principalId(ingress.principalRef),
        consentId,
      );
      if (
        flow?.status !== 'completed' ||
        flow.resultingConnectionId !== connectionId
      ) {
        throw new PlatformError('FORBIDDEN');
      }
      await dependencies.temporal.signalRun(
        deriveWorkflowId(
          ingress.tenantRef,
          run.applicationOwned.admissionIdempotencyKey,
        ),
        'reauthCompleted',
        [{
          connectionId,
          consentRef: consentId,
        }],
      );
      await dependencies.auditAction(ingress, 'reauth.resume', {
        runId,
        connectionId,
        consentAuthorized: true,
      });
      response.status(202).json({
        status: 'verification_pending',
        resumed: false,
      });
    },
  ));

  wrapAsyncRouteHandlers(router);
  return router;
}
