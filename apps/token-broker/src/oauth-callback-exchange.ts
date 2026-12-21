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
import { randomUUID } from 'node:crypto';
import type {
  OAuthConsentFlowStore,
} from '@ai-crew-suite/storage-postgres';
import {
  encryptCredentialPayload,
  type BrokerClock,
  type BrokerCredentialProviderRegistry,
  type CredentialStore,
  type EncryptedCredentialRecord,
  type KeyProtectionProvider,
  type ProviderGrant,
  type ProviderInstanceRegistry,
} from '@ai-crew-suite/token-broker-runtime';
import {
  createTenantRef,
  type AuditLogSink,
  type PrincipalRef,
  type TenantRef,
} from '@ai-crew-suite/workflow-core';
import {
  appendBrokerPrincipalAudit,
  canonicalBrokerPrincipalRef,
  type BrokerAuditHmacConfig,
} from './audit-attribution.js';
import {
  invalidRouteRequest,
  oauthCallbackDeniedRouteError,
  TokenBrokerRouteError,
} from './route-errors.js';

export interface OAuthCallbackExchangeRequest {
  readonly tenantId: string;
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly consentId: string;
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expectedProviderAccountId: string;
}

export interface OAuthCallbackExchangeDependencies {
  readonly store: CredentialStore;
  readonly consentStore: OAuthConsentFlowStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly auditLogSink: AuditLogSink;
  readonly auditHmac: BrokerAuditHmacConfig;
  readonly clock: BrokerClock;
  readonly claimLeaseMs: number;
}

const REQUEST_KEYS = Object.freeze([
  'authorizationCode',
  'codeVerifier',
  'consentId',
  'expectedProviderAccountId',
  'principalId',
  'providerInstanceId',
  'redirectUri',
  'tenantId',
]);

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedIdentity(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

function canonicalSafeHttpUrl(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 2_048 ||
    value !== value.trim()
  ) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  const hostname = parsed.hostname.toLowerCase();
  const loopback = hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';
  if (
    (parsed.protocol !== 'https:' &&
      (parsed.protocol !== 'http:' || !loopback)) ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.toString() !== value
  ) {
    return undefined;
  }
  return value;
}

function principalFromId(value: string): PrincipalRef | undefined {
  if (value.startsWith('user:') && value.length > 'user:'.length) {
    return { kind: 'user', entityRef: value };
  }
  if (value.startsWith('service:') && value.length > 'service:'.length) {
    return { kind: 'service', servicePrincipalId: value };
  }
  return undefined;
}

/** Validates the exact eight-field callback payload before I/O. */
export function parseOAuthCallbackExchangeRequest(
  value: unknown,
): OAuthCallbackExchangeRequest {
  if (!record(value)) throw invalidRouteRequest('INVALID_OAUTH_CALLBACK');
  const keys = Object.keys(value).sort();
  if (
    keys.length !== REQUEST_KEYS.length ||
    keys.some((key, index) => key !== REQUEST_KEYS[index])
  ) {
    throw invalidRouteRequest('INVALID_OAUTH_CALLBACK');
  }
  const tenantId = boundedIdentity(value['tenantId']);
  const principalId = boundedIdentity(value['principalId']);
  const providerInstanceId = boundedIdentity(value['providerInstanceId']);
  const consentId = boundedIdentity(value['consentId']);
  const authorizationCode = value['authorizationCode'];
  const codeVerifier = value['codeVerifier'];
  const redirectUri = canonicalSafeHttpUrl(value['redirectUri']);
  const expectedProviderAccountId = boundedIdentity(
    value['expectedProviderAccountId'],
  );
  if (
    !tenantId ||
    !principalId ||
    !principalFromId(principalId) ||
    !providerInstanceId ||
    !consentId ||
    typeof authorizationCode !== 'string' ||
    authorizationCode.length < 1 ||
    authorizationCode.length > 2_048 ||
    !/^[\u0020-\u007e]+$/u.test(authorizationCode) ||
    typeof codeVerifier !== 'string' ||
    codeVerifier.length < 43 ||
    codeVerifier.length > 128 ||
    !/^[A-Za-z0-9._~-]+$/u.test(codeVerifier) ||
    !redirectUri ||
    !expectedProviderAccountId
  ) {
    throw invalidRouteRequest('INVALID_OAUTH_CALLBACK');
  }
  return Object.freeze({
    tenantId,
    principalId,
    providerInstanceId,
    consentId,
    authorizationCode,
    codeVerifier,
    redirectUri,
    expectedProviderAccountId,
  });
}

function sameScopes(
  granted: readonly string[],
  requested: readonly string[],
): boolean {
  const ceiling = new Set(requested);
  return granted.length > 0 &&
    new Set(granted).size === granted.length &&
    granted.every(scope => ceiling.has(scope));
}

async function failConsent(
  dependencies: OAuthCallbackExchangeDependencies,
  request: OAuthCallbackExchangeRequest,
  failureCode: string,
): Promise<void> {
  const result = await dependencies.consentStore.failByConsentId({
    tenantId: request.tenantId,
    principalId: request.principalId,
    consentId: request.consentId,
    failureCode,
  });
  if (result === 'not_found') {
    throw new TypeError('OAuth consent disappeared during terminalization');
  }
  if (result === 'conflict') {
    throw new TypeError('OAuth consent terminalization conflicted');
  }
}

async function denyAfterClaim(
  dependencies: OAuthCallbackExchangeDependencies,
  request: OAuthCallbackExchangeRequest,
  tenantRef: TenantRef,
  principal: PrincipalRef,
  failureCode: string,
  eventType: string,
): Promise<never> {
  await failConsent(dependencies, request, failureCode);
  await appendBrokerPrincipalAudit({
    auditLogSink: dependencies.auditLogSink,
    auditHmac: dependencies.auditHmac,
    clock: dependencies.clock,
    tenantRef,
    canonicalPrincipalRef: canonicalBrokerPrincipalRef(principal),
    eventType,
    payload: {
      operation: 'oauth_callback_denied',
      providerInstanceId: request.providerInstanceId,
    },
  });
  throw oauthCallbackDeniedRouteError();
}

async function denyBeforeClaim(
  dependencies: OAuthCallbackExchangeDependencies,
  request: OAuthCallbackExchangeRequest,
  tenantRef: TenantRef,
  principal: PrincipalRef,
): Promise<never> {
  await appendBrokerPrincipalAudit({
    auditLogSink: dependencies.auditLogSink,
    auditHmac: dependencies.auditHmac,
    clock: dependencies.clock,
    tenantRef,
    canonicalPrincipalRef: canonicalBrokerPrincipalRef(principal),
    eventType: 'token_broker.oauth_callback_denied',
    payload: {
      operation: 'oauth_callback_denied',
      providerInstanceId: request.providerInstanceId,
    },
  });
  throw oauthCallbackDeniedRouteError();
}

/** Exchanges one claimed callback into atomically committed broker custody. */
export async function exchangeOAuthCallback(
  request: OAuthCallbackExchangeRequest,
  dependencies: OAuthCallbackExchangeDependencies,
  signal: AbortSignal,
): Promise<{
  readonly status: 'completed';
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly generation: number;
  readonly grantedScopes: readonly string[];
}> {
  const principal = principalFromId(request.principalId);
  if (!principal) throw invalidRouteRequest('INVALID_OAUTH_CALLBACK');
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(request.tenantId);
  } catch {
    throw invalidRouteRequest('INVALID_OAUTH_CALLBACK');
  }
  const flow = await dependencies.consentStore.getByConsentId(
    request.tenantId,
    request.principalId,
    request.consentId,
  );
  if (
    !flow ||
    flow.tenantId !== request.tenantId ||
    flow.principalId !== request.principalId ||
    flow.consentId !== request.consentId ||
    flow.status !== 'pending' ||
    flow.connectorId !== request.providerInstanceId ||
    flow.redirectUri !== request.redirectUri ||
    flow.providerAccountId !== request.expectedProviderAccountId
  ) {
    return denyBeforeClaim(dependencies, request, tenantRef, principal);
  }
  const expiresAt = Date.parse(flow.expiresAt);
  const now = dependencies.clock.now().getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    return denyBeforeClaim(dependencies, request, tenantRef, principal);
  }
  if (dependencies.claimLeaseMs > expiresAt - now) {
    return denyBeforeClaim(dependencies, request, tenantRef, principal);
  }
  const claim = await dependencies.consentStore.claimByConsentId({
    tenantId: request.tenantId,
    principalId: request.principalId,
    consentId: request.consentId,
    leaseMs: dependencies.claimLeaseMs,
  });
  if (claim === 'in_progress') {
    throw new TokenBrokerRouteError(409, { code: 'exchange_in_progress' });
  }
  if (claim !== 'claimed') {
    return denyBeforeClaim(dependencies, request, tenantRef, principal);
  }
  const providerInstance = dependencies.providerInstances.resolve(
    request.providerInstanceId,
  );
  if (
    !providerInstance ||
    providerInstance.configKind !== 'broker-oauth2' ||
    providerInstance.redirectUri !== request.redirectUri ||
    flow.redirectUri !== providerInstance.redirectUri
  ) {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'provider_configuration_mismatch',
      'token_broker.oauth_callback_denied',
    );
  }
  const provider = dependencies.providers.resolve(providerInstance.providerType);
  if (!provider) {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'provider_unavailable',
      'token_broker.oauth_callback_denied',
    );
  }
  let grant: ProviderGrant;
  try {
    grant = await provider.exchangeCode({
      tenantRef,
      principal,
      providerInstance,
      authorizationCode: request.authorizationCode,
      codeVerifier: request.codeVerifier,
      redirectUri: request.redirectUri,
      requestedScopes: flow.requestedScopes,
      expectedProviderAccountId: request.expectedProviderAccountId,
    }, signal);
  } catch {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'upstream_exchange_failed',
      'token_broker.oauth_callback_denied',
    );
  }
  if (
    grant.providerAccountId !== request.expectedProviderAccountId ||
    grant.providerAccountId !== flow.providerAccountId
  ) {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'account_mismatch',
      'token_broker.oauth_callback_denied',
    );
  }
  if (
    !sameScopes(grant.grantedScopes, flow.requestedScopes) ||
    !sameScopes(grant.grantedScopes, providerInstance.allowedScopes)
  ) {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'scope_mismatch',
      'token_broker.oauth_callback_denied',
    );
  }
  let existing: Awaited<
    ReturnType<CredentialStore['getConnectionMetadataByIdentity']>
  >;
  try {
    existing = await dependencies.store.getConnectionMetadataByIdentity({
      tenantRef,
      principal,
      providerInstanceId: request.providerInstanceId,
      providerAccountId: request.expectedProviderAccountId,
    });
  } catch (error) {
    await failConsent(dependencies, request, 'connection_identity_read_failed');
    throw error;
  }
  if (
    existing &&
    (
      existing.tenantRef !== tenantRef ||
      existing.providerInstanceId !== request.providerInstanceId ||
      existing.providerAccountId !== request.expectedProviderAccountId ||
      existing.principal.kind !== principal.kind ||
      (
        principal.kind === 'user' &&
        existing.principal.kind === 'user' &&
        existing.principal.entityRef !== principal.entityRef
      ) ||
      (
        principal.kind === 'service' &&
        existing.principal.kind === 'service' &&
        existing.principal.servicePrincipalId !== principal.servicePrincipalId
      )
    )
  ) {
    return denyAfterClaim(
      dependencies,
      request,
      tenantRef,
      principal,
      'connection_identity_mismatch',
      'token_broker.oauth_callback_denied',
    );
  }
  const expectedGeneration = existing?.generation ?? 0;
  const generation = expectedGeneration + 1;
  const connectionId = existing?.connectionId ?? randomUUID();
  let encrypted: EncryptedCredentialRecord;
  try {
    encrypted = await encryptCredentialPayload({
      payload: grant,
      tenantRef,
      connectionId,
      principal,
      providerInstanceId: request.providerInstanceId,
      generation,
    }, dependencies.keyProtectionProvider);
  } catch (error) {
    await failConsent(
      dependencies,
      request,
      'credential_encryption_failed',
    );
    throw error;
  }
  try {
    await appendBrokerPrincipalAudit({
      auditLogSink: dependencies.auditLogSink,
      auditHmac: dependencies.auditHmac,
      clock: dependencies.clock,
      tenantRef,
      canonicalPrincipalRef: canonicalBrokerPrincipalRef(principal),
      eventType: 'token_broker.oauth_callback_custody',
      payload: {
        operation: 'oauth_callback_commit',
        connectionId,
        providerInstanceId: request.providerInstanceId,
        generation,
      },
    });
  } catch (error) {
    await failConsent(dependencies, request, 'audit_intake_failed');
    throw error;
  }
  let committed: Awaited<ReturnType<CredentialStore['commitOAuthCallbackCustody']>>;
  try {
    committed = await dependencies.store.commitOAuthCallbackCustody({
      tenantRef,
      principal,
      connectionId,
      providerInstanceId: request.providerInstanceId,
      providerAccountId: request.expectedProviderAccountId,
      grantedPermissions: grant.grantedScopes,
      status: 'connected',
      expectedGeneration,
      encryptedCredential: encrypted,
    });
  } catch (error) {
    await failConsent(dependencies, request, 'custody_commit_failed');
    throw error;
  }
  if (committed.status === 'conflict') {
    await failConsent(dependencies, request, 'custody_generation_conflict');
    throw new TypeError('OAuth callback custody generation conflict');
  }
  const completed = await dependencies.consentStore.completeByConsentId(
    flow,
    grant.providerAccountId,
    connectionId,
  );
  if (completed !== 'completed') {
    throw new TypeError('OAuth consent completion did not commit');
  }
  return {
    status: 'completed',
    connectionId,
    providerInstanceId: request.providerInstanceId,
    generation: committed.generation,
    grantedScopes: Object.freeze([...grant.grantedScopes]),
  };
}
