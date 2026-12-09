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

/** Required, opaque administrative tenant boundary. */
export type TenantRef = string & { readonly __brand: 'TenantRef' };

/** Creates a tenant reference only from a non-blank, server-resolved value. */
export function createTenantRef(raw: string): TenantRef {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new TypeError('TenantRef must be a non-empty string');
  }
  return raw as TenantRef;
}

/** Verified human or registered service principal. */
export type PrincipalRef =
  | { readonly kind: 'user'; readonly entityRef: string }
  | { readonly kind: 'service'; readonly servicePrincipalId: string };

/** Authority standing for one capability invocation. */
export type StandingMode =
  | 'user'
  | 'service'
  | 'service+actor'
  | { readonly kind: 'user' }
  | { readonly kind: 'service'; readonly scope: string }
  | { readonly kind: 'service+actor'; readonly scope: string };

/** Non-secret binding to a durable provider connection. */
export interface ConnectionBinding {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly standing: StandingMode;
  readonly providerAccountId?: string;
  readonly connectorId?: string;
  readonly connectorRevisionDigest?: string;
  readonly requestedScopes?: readonly string[];
}

/** Immutable run identity, including across continue-as-new and child runs. */
export interface RunIdentity {
  readonly identityVersion: 1;
  readonly tenantRef: TenantRef;
  readonly initiator: PrincipalRef;
  readonly attributedActor?: PrincipalRef;
  readonly triggerRef?: {
    readonly scheduleId?: string;
    readonly integrationId?: string;
    readonly deliveryId?: string;
  };
  readonly connectionBindings: readonly ConnectionBinding[];
}

/** Authoritative start-envelope carrier for run identity. */
export interface RunEnvelope {
  readonly runId: string;
  readonly identity: RunIdentity;
}

/** Verified caller context supplied to server-side ingress resolution. */
export interface VerifiedCaller {
  readonly userEntityRef?: string;
  readonly servicePrincipalId?: string;
  readonly claims?: Readonly<Record<string, unknown>>;
}

/** Resolves a tenant boundary without accepting caller-supplied authority. */
export interface TenantResolver {
  resolve(caller: VerifiedCaller): Promise<TenantRef>;
}

const SECRET_ENVELOPE_BRAND = Symbol.for('@ai-crew-suite/SecretEnvelope');

/** Marker type implemented by transient SecretEnvelope objects. */
export interface CredentialBearingEnvelope {
  readonly [SECRET_ENVELOPE_BRAND]: true;
}

/** Maps a standing value to its normalized kind. */
export function standingKind(standing: StandingMode): 'user' | 'service' | 'service+actor' {
  if (typeof standing === 'string') {
    return standing;
  }
  return standing.kind;
}

/** Token-shaped field names and secret-bearing values forbidden at workflow boundaries. */
export function containsCredentialShape(value: unknown): boolean {
  const seen = new Set<unknown>();
  const stack: unknown[] = [value];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || current === undefined) {
      continue;
    }
    if (
      typeof current === 'object' &&
      (current as Partial<CredentialBearingEnvelope>)[SECRET_ENVELOPE_BRAND] === true
    ) {
      return true;
    }
    if (typeof current !== 'object' || seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }

    for (const [key, child] of Object.entries(current as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase();
      if (
        /(secret|password|credential|private[_-]?key|refresh[_-]?token|access[_-]?token|api[_-]?key|authorization|bearer)/.test(
          normalizedKey,
        )
      ) {
        return true;
      }
      if (
        typeof child === 'string' &&
        /^(bearer\s+|gh[pousr]_[A-Za-z0-9]|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)/i.test(
          child.trim(),
        )
      ) {
        return true;
      }
      stack.push(child);
    }
  }
  return false;
}

/** Rejects credential-bearing workflow payloads, signals, state, or Activity results. */
export function assertCredentialFreePayload(value: unknown, boundary = 'workflow boundary'): void {
  if (containsCredentialShape(value)) {
    throw new TypeError(`Credential material is not permitted at ${boundary}`);
  }
}

