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
import type {
  PrincipalRef,
  RunIdentity,
  TenantRef,
  TenantResolver,
  VerifiedCaller,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';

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
  } catch (error) {
    throw new IngressError(
      503,
      'TENANT_RESOLUTION_UNAVAILABLE',
      error instanceof Error ? error.message : 'Tenant resolution is unavailable',
    );
  }

  if (!tenantRef?.trim()) {
    throw new IngressError(503, 'TENANT_RESOLUTION_UNAVAILABLE', 'Tenant resolution is unavailable');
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

