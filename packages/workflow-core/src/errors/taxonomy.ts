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

/**
 * Platform-owned failure disposition used for retry and workflow control flow.
 */
export type FailureDisposition =
  | 'retry'
  | 'failover'
  | 'suspend'
  | 'terminal';

export type ErrorHttpStatus =
  | 400
  | 401
  | 403
  | 404
  | 409
  | 410
  | 422
  | 429
  | 500
  | 502
  | 503
  | 504;

/** Registered canonical OWN-10 error codes. */
export type PlatformErrorCode =
  | 'INTERNAL_ERROR'
  | 'VALIDATION_FAILED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SESSION_BUSY'
  | 'CURSOR_EXPIRED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'FINOPS_BUDGET_EXCEEDED'
  | 'FINOPS_UNKNOWN_USAGE_LIMIT'
  | 'FINOPS_CURRENCY_MISMATCH'
  | 'APPROVAL_REQUIRED'
  | 'AWAITING_REAUTH'
  | 'CLARIFICATION_REQUIRED'
  | 'POLICY_DENIED'
  | 'ACCESS_REVOKED'
  | 'TENANT_MISMATCH'
  | 'REVISION_UNAVAILABLE'
  | 'DISPATCH_OUTCOME_UNKNOWN'
  | 'EFFECT_OUTCOME_UNKNOWN'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'
  | 'NO_ELIGIBLE_MODEL'
  | 'STRICT_MODEL_PIN_VIOLATION'
  | 'CONTEXT_LIMIT_IRREDUCIBLE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'MISSING_PINNED_DEPENDENCY'
  | 'CANCELLED';

/** Backward-compatible descriptive alias for the canonical code union. */
export type ErrorCode = PlatformErrorCode;
/** Alternate descriptive alias for the canonical OWN-10 code union. */
export type Own10ErrorCode = PlatformErrorCode;

/** Metadata registered for each canonical OWN-10 code. */
export interface PlatformErrorTaxonomyEntry {
  readonly disposition: FailureDisposition;
  readonly httpStatus: ErrorHttpStatus;
  readonly messageKey: string;
}

function entry(
  disposition: FailureDisposition,
  httpStatus: ErrorHttpStatus,
  code: PlatformErrorCode,
): PlatformErrorTaxonomyEntry {
  return {
    disposition,
    httpStatus,
    messageKey: `errors.${code.toLowerCase()}`,
  };
}

/** Canonical static OWN-10 disposition and HTTP status registry. */
export const OWN10_TAXONOMY: Readonly<
  Record<PlatformErrorCode, PlatformErrorTaxonomyEntry>
> = Object.freeze({
  INTERNAL_ERROR: entry('terminal', 500, 'INTERNAL_ERROR'),
  VALIDATION_FAILED: entry('terminal', 422, 'VALIDATION_FAILED'),
  UNAUTHORIZED: entry('terminal', 401, 'UNAUTHORIZED'),
  FORBIDDEN: entry('terminal', 403, 'FORBIDDEN'),
  NOT_FOUND: entry('terminal', 404, 'NOT_FOUND'),
  CONFLICT: entry('terminal', 409, 'CONFLICT'),
  SESSION_BUSY: entry('terminal', 409, 'SESSION_BUSY'),
  CURSOR_EXPIRED: entry('terminal', 410, 'CURSOR_EXPIRED'),
  RATE_LIMITED: entry('retry', 429, 'RATE_LIMITED'),
  QUOTA_EXCEEDED: entry('terminal', 429, 'QUOTA_EXCEEDED'),
  FINOPS_BUDGET_EXCEEDED: entry('terminal', 429, 'FINOPS_BUDGET_EXCEEDED'),
  FINOPS_UNKNOWN_USAGE_LIMIT: entry('terminal', 429, 'FINOPS_UNKNOWN_USAGE_LIMIT'),
  FINOPS_CURRENCY_MISMATCH: entry('terminal', 409, 'FINOPS_CURRENCY_MISMATCH'),
  APPROVAL_REQUIRED: entry('suspend', 403, 'APPROVAL_REQUIRED'),
  AWAITING_REAUTH: entry('suspend', 401, 'AWAITING_REAUTH'),
  CLARIFICATION_REQUIRED: entry('suspend', 400, 'CLARIFICATION_REQUIRED'),
  POLICY_DENIED: entry('terminal', 403, 'POLICY_DENIED'),
  ACCESS_REVOKED: entry('terminal', 401, 'ACCESS_REVOKED'),
  TENANT_MISMATCH: entry('terminal', 403, 'TENANT_MISMATCH'),
  REVISION_UNAVAILABLE: entry('terminal', 404, 'REVISION_UNAVAILABLE'),
  DISPATCH_OUTCOME_UNKNOWN: entry('suspend', 409, 'DISPATCH_OUTCOME_UNKNOWN'),
  EFFECT_OUTCOME_UNKNOWN: entry('suspend', 409, 'EFFECT_OUTCOME_UNKNOWN'),
  DEPENDENCY_UNAVAILABLE: entry('retry', 503, 'DEPENDENCY_UNAVAILABLE'),
  UPSTREAM_TIMEOUT: entry('failover', 504, 'UPSTREAM_TIMEOUT'),
  UPSTREAM_UNAVAILABLE: entry('retry', 502, 'UPSTREAM_UNAVAILABLE'),
  NO_ELIGIBLE_MODEL: entry('failover', 503, 'NO_ELIGIBLE_MODEL'),
  STRICT_MODEL_PIN_VIOLATION: entry('terminal', 409, 'STRICT_MODEL_PIN_VIOLATION'),
  CONTEXT_LIMIT_IRREDUCIBLE: entry('terminal', 422, 'CONTEXT_LIMIT_IRREDUCIBLE'),
  IDEMPOTENCY_CONFLICT: entry('terminal', 409, 'IDEMPOTENCY_CONFLICT'),
  MISSING_PINNED_DEPENDENCY: entry('terminal', 409, 'MISSING_PINNED_DEPENDENCY'),
  CANCELLED: entry('terminal', 409, 'CANCELLED'),
});

/** Alias suitable for consumers that prefer the taxonomy name. */
export const OWN10_ERROR_TAXONOMY = OWN10_TAXONOMY;
/** Public alias for the canonical code registry. */
export const PLATFORM_ERROR_TAXONOMY = OWN10_TAXONOMY;

/** Registered canonical code names, exposed for iteration and validation. */
export const OWN10_ERROR_CODES = Object.freeze(
  Object.keys(OWN10_TAXONOMY) as readonly PlatformErrorCode[],
);

/** Type guard for registered OWN-10 codes. */
export function isOwn10ErrorCode(value: unknown): value is PlatformErrorCode {
  return typeof value === 'string' &&
    Object.hasOwn(OWN10_TAXONOMY, value);
}
