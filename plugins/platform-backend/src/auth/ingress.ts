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
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import type { HttpAuthService, PermissionsService } from '@backstage/backend-plugin-api';
import type {
  AuditLogSink,
  PrincipalRef,
  RunIdentity,
  TenantRef,
  TenantResolver,
  VerifiedCaller,
} from '@ai-crew-suite/workflow-core';
import {
  createAuditLogEntry,
  createTenantRef,
} from '@ai-crew-suite/workflow-core';

/** Required trusted bindings and security settings for platform ingress. */
export interface IngressBindings {
  readonly tenantResolver?: TenantResolver;
  readonly httpAuth?: Pick<HttpAuthService, 'credentials'>;
  readonly permissions?: Pick<PermissionsService, 'authorize'>;
  readonly permissionsEnabled?: boolean;
  readonly defaultAuthPolicyDisabled?: boolean;
}

/** Rejects missing services and Backstage configurations that disable authorization. */
export function validateIngressBindings(bindings: IngressBindings): void {
  if (typeof bindings.tenantResolver?.resolve !== 'function') {
    throw new Error('A TenantResolver is required');
  }
  if (typeof bindings.httpAuth?.credentials !== 'function') {
    throw new Error('Backstage httpAuth is required');
  }
  if (typeof bindings.permissions?.authorize !== 'function' || bindings.permissionsEnabled !== true) {
    throw new Error('An enabled Backstage PermissionsService is required');
  }
  if (bindings.defaultAuthPolicyDisabled) {
    throw new Error('The Backstage default authentication policy must be enabled');
  }
}

/**
 * Validates the format of a randomly generated shared service credential.
 * Length and diversity checks cannot establish the source's randomness.
 */
export function validateInternalServiceToken(token: string | undefined): string {
  if (
    !token ||
    Buffer.byteLength(token, 'utf8') < 32 ||
    !/^[\x21-\x7e]+$/.test(token) ||
    new Set(token).size < 16 ||
    /change.?me|replace.?me|your.?secret|placeholder|insecure|example|sample|dummy|development|test.?token|dev.?token|default|password|abcdefghijklmnopqrstuvwxyz|0123456789/i.test(token)
  ) {
    throw new Error('A randomly generated internal service token of at least 32 bytes is required');
  }
  return token;
}

/** Creates the worker-facing Bearer verifier and records rejected attempts durably. */
export function createInternalServiceVerifier(options: {
  readonly token: string;
  readonly tenantRef: string;
  readonly auditSink: AuditLogSink;
}): (request: Request) => Promise<boolean> {
  const expected = createHash('sha256')
    .update(`Bearer ${validateInternalServiceToken(options.token)}`)
    .digest();
  return async request => {
    const received = createHash('sha256')
      .update(request.header('authorization') ?? '')
      .digest();
    if (timingSafeEqual(received, expected)) return true;

    await options.auditSink.append(createAuditLogEntry({
      tenantRef: options.tenantRef,
      eventId: randomUUID(),
      eventType: 'service.authentication.denied',
      occurredAt: new Date().toISOString(),
      actor: {
        kind: 'service',
        servicePrincipalId: 'ai-crew-suite:platform-backend',
      },
      payload: { reason: 'invalid_service_authentication' },
    }));
    return false;
  };
}

/** HTTP failure produced while resolving or authorizing request identity. */
export class IngressError extends Error {
  constructor(
    readonly status: 401 | 403 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'IngressError';
  }
}

const FORWARDED_IDENTITY_HEADERS = Object.freeze([
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-user',
  'x-forwarded-email',
  'x-auth-request-user',
  'x-auth-request-email',
  'x-user',
  'x-user-id',
  'x-principal',
  'x-tenant',
  'x-tenant-id',
  'x-original-user',
]);

function normalizedIp(address: string | undefined): string {
  return address?.startsWith('::ffff:') ? address.slice(7) : address ?? '';
}

/** Strips proxy-derived authority unless the direct peer is explicitly trusted. */
export function stripUntrustedIdentityHeaders(
  request: Request,
  trustedProxyIps: readonly string[] = [],
): void {
  const peer = normalizedIp(request.socket.remoteAddress);
  const trusted = trustedProxyIps
    .map(normalizedIp)
    .some(value => isIP(value) !== 0 && value === peer);
  if (trusted) return;
  for (const header of FORWARDED_IDENTITY_HEADERS) {
    delete request.headers[header];
  }
}

/** Distinguishes credential rejection from operational identity-provider failure. */
export function classifyHttpAuthFailure(error: unknown): IngressError {
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : undefined;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /(?:unavailable|timeout|jwks|idp|discovery)/i.test(code)
  ) {
    return new IngressError(
      503,
      'UPSTREAM_UNAVAILABLE',
      'Identity verification is unavailable',
    );
  }
  return new IngressError(401, 'UNAUTHORIZED', 'Authentication is required');
}

/** Minimal Backstage credential interface needed for tenant and principal resolution. */
export interface CallerCredentials {
  readonly principal?: { readonly type?: string; readonly userEntityRef?: string };
  readonly token?: string;
}

/** Authorization input that is independent of caller-controlled tenant fields. */
export interface ResolvedIngress {
  readonly tenantRef: TenantRef;
  readonly principalRef: PrincipalRef;
  readonly caller: VerifiedCaller;
  readonly identity: RunIdentity;
}

/**
 * Resolves verified identity from trusted services only.
 *
 * Request headers and JSON fields named tenantId, tenantRef, userId,
 * principalId, and identity are never accepted as authority.
 */
export async function resolveIngress(
  credentials: CallerCredentials | undefined,
  tenantResolver: TenantResolver,
  options: {
    readonly servicePrincipalId?: string;
  } = {},
): Promise<ResolvedIngress> {
  if (!credentials || (!credentials.token && !credentials.principal)) {
    throw new IngressError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');
  }

  const caller: VerifiedCaller = credentials.principal?.userEntityRef
    ? { userEntityRef: credentials.principal.userEntityRef }
    : options.servicePrincipalId
      ? { servicePrincipalId: options.servicePrincipalId }
      : {};

  if (!caller.userEntityRef && !caller.servicePrincipalId) {
    throw new IngressError(401, 'INVALID_CALLER_TOKEN', 'Caller token is invalid');
  }

  let tenantRef: TenantRef;
  try {
    tenantRef = await tenantResolver.resolve(caller);
  } catch {
    throw new IngressError(
      503,
      'UPSTREAM_UNAVAILABLE',
      'Tenant resolution is unavailable',
    );
  }

  if (!tenantRef?.trim()) {
    throw new IngressError(503, 'UPSTREAM_UNAVAILABLE', 'Tenant resolution is unavailable');
  }

  const principalRef: PrincipalRef = caller.userEntityRef
    ? { kind: 'user', entityRef: caller.userEntityRef }
    : { kind: 'service', servicePrincipalId: caller.servicePrincipalId! };

  return {
    tenantRef: createTenantRef(tenantRef),
    principalRef,
    caller,
    identity: {
      identityVersion: 1,
      tenantRef: createTenantRef(tenantRef),
      initiator: principalRef,
      connectionBindings: [],
    },
  };
}

/** Produces a stable principal reference string for storage and idempotency keys. */
export function principalId(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? `user:${principal.entityRef}`
    : `service:${principal.servicePrincipalId}`;
}

