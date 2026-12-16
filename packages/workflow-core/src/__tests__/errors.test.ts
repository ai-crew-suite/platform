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
import { describe, expect, it } from 'vitest';
import {
  fromNodeErrorEnvelope,
  isNodeErrorEnvelope,
  MAX_CAUSE_DEPTH,
  PLATFORM_ERROR_TAXONOMY,
  PlatformError,
  toNodeErrorEnvelope,
} from '../index.js';
import type { NodeErrorEnvelope } from '../index.js';

describe('Canonical PlatformError taxonomy', () => {
  it('preserves canonical rate-limit retry timing', () => {
    const error = new PlatformError('RATE_LIMITED', {
      retryAfterMs: 2500,
      params: { endpoint: 'model-primary', attempt: 2 },
    });
    expect(error.disposition).toBe('retry');
    expect(error.httpStatus).toBe(429);
    expect(error.messageKey).toBe('errors.rate_limited');
    expect(error.retryAfterMs).toBe(2500);
  });

  it.each([
    ['FINOPS_BUDGET_EXCEEDED', 'terminal', 429],
    ['AWAITING_REAUTH', 'suspend', 401],
    ['APPROVAL_REQUIRED', 'suspend', 403],
    ['CLARIFICATION_REQUIRED', 'suspend', 400],
    ['POLICY_DENIED', 'terminal', 403],
    ['ACCESS_REVOKED', 'terminal', 401],
    ['TENANT_MISMATCH', 'terminal', 403],
    ['REVISION_UNAVAILABLE', 'terminal', 404],
    ['DEPENDENCY_UNAVAILABLE', 'retry', 503],
    ['UPSTREAM_TIMEOUT', 'failover', 504],
  ] as const)('classifies %s canonically', (code, disposition, httpStatus) => {
    const error = new PlatformError(code);
    expect(error.disposition).toBe(disposition);
    expect(error.httpStatus).toBe(httpStatus);
  });

  it('bounds cause depth and strips secret-shaped params', () => {
    let cause: unknown = new Error('Bearer abcdef.123456');
    for (let index = 0; index < 20; index += 1) {
      cause = { cause };
    }
    const error = new PlatformError('INTERNAL_ERROR', {
      cause,
      params: {
        apiKey: 'sk-secret-value',
        authorization: 'Bearer abc',
        safe: 'provider label',
      },
    });
    expect(error.causeDepth).toBeLessThanOrEqual(MAX_CAUSE_DEPTH);
    expect(error.params).not.toHaveProperty('apiKey');
    expect(error.params).not.toHaveProperty('authorization');
    expect(error.params.safe).toBe('provider label');
  });

  it('never infers that uncertain writes were not applied', () => {
    for (const code of [
      'DISPATCH_OUTCOME_UNKNOWN',
      'EFFECT_OUTCOME_UNKNOWN',
    ] as const) {
      const envelope = toNodeErrorEnvelope(
        new PlatformError(code),
        { uncertainOutcome: true },
      );
      expect(envelope.uncertainOutcome).toBe(true);
      expect(envelope.disposition).toBe('suspend');
      expect(fromNodeErrorEnvelope(envelope).uncertainOutcome).toBe(true);
    }
  });
});

describe('NodeErrorEnvelope', () => {
  it('round-trips PlatformError through JSON without instanceof', () => {
    const original = new PlatformError('RATE_LIMITED', {
      retryAfterMs: 1250,
      params: { endpoint: 'primary', attempt: 3 },
    });
    const envelope = toNodeErrorEnvelope(original, {
      stepId: 'fetch-model',
      attempt: 3,
    });
    const encoded = JSON.stringify(envelope);
    const decoded: unknown = JSON.parse(encoded);

    expect(isNodeErrorEnvelope(decoded)).toBe(true);
    const restored = fromNodeErrorEnvelope(decoded);
    expect(restored).toBeInstanceOf(PlatformError);
    expect(restored.code).toBe('RATE_LIMITED');
    expect(restored.disposition).toBe('retry');
    expect(restored.httpStatus).toBe(429);
    expect(restored.retryAfterMs).toBe(1250);
    expect(restored.params).toEqual({
      endpoint: 'primary',
      attempt: 3,
    });
  });

  it('rejects unsupported versions and malformed shapes', () => {
    const envelope = toNodeErrorEnvelope(
      new PlatformError('INTERNAL_ERROR'),
    );
    expect(isNodeErrorEnvelope({ ...envelope, envelopeVersion: 2 })).toBe(false);
    expect(isNodeErrorEnvelope({ ...envelope, code: 'NOT_REGISTERED' })).toBe(false);
    expect(isNodeErrorEnvelope({ ...envelope, attempt: -1 })).toBe(false);
    expect(isNodeErrorEnvelope({ ...envelope, retryAfterMs: -1 })).toBe(false);
    expect(isNodeErrorEnvelope({ ...envelope, uncertainOutcome: 'yes' })).toBe(false);
    expect(fromNodeErrorEnvelope({ ...envelope, envelopeVersion: 2 }).code)
      .toBe('INTERNAL_ERROR');
  });

  it('rejects __proto__, prototype, and constructor keys iteratively', () => {
    const envelope = toNodeErrorEnvelope(
      new PlatformError('VALIDATION_FAILED'),
    );
    for (const key of ['__proto__', 'prototype', 'constructor']) {
      const nested = JSON.parse(
        JSON.stringify(envelope).replace(
          '"params":{}',
          `"params":{}, "${key}": {"nested":true}`,
        ),
      ) as unknown;
      expect(isNodeErrorEnvelope(nested)).toBe(false);
      expect(fromNodeErrorEnvelope(nested).code).toBe('INTERNAL_ERROR');
    }

    const nestedParams = JSON.parse(
      JSON.stringify(envelope).replace(
        '"params":{}',
        '"params":{"safe":"ok","constructor":{"token":"secret"}}',
      ),
    ) as unknown;
    expect(isNodeErrorEnvelope(nestedParams)).toBe(false);
  });

  it('strips raw credentials, stack traces, and cause data', () => {
    const error = new Error(
      'Authorization: Bearer top-secret-token\n at /app/private.ts:42:10',
    );
    (error as Error & { readonly stack?: string }).stack =
      'Error: ghp_abcdefghijklmnop\n at /app/private.ts:42:10';
    const envelope = toNodeErrorEnvelope(error, {
      stepId: '/run-secret',
      attempt: 1,
    });
    const serialized = JSON.stringify(envelope);
    expect(serialized).not.toContain('top-secret-token');
    expect(serialized).not.toContain('ghp_abcdefghijklmnop');
    expect(serialized).not.toContain('/app/private.ts');
    expect(serialized).not.toContain('Authorization');
    expect(envelope.code).toBe('INTERNAL_ERROR');
  });

  it('has a frozen, deterministic fallback envelope shape', () => {
    const fallback = fromNodeErrorEnvelope(null);
    expect(fallback.code).toBe('INTERNAL_ERROR');
    expect(fallback.disposition).toBe('terminal');
    expect(fallback.httpStatus).toBe(500);

    const valid = toNodeErrorEnvelope(
      new PlatformError('FINOPS_BUDGET_EXCEEDED'),
    );
    const roundTrip: NodeErrorEnvelope = JSON.parse(
      JSON.stringify(valid),
    ) as NodeErrorEnvelope;
    expect(PLATFORM_ERROR_TAXONOMY[roundTrip.code].disposition).toBe('terminal');
  });
});
