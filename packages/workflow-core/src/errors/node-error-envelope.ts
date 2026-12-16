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
import { PlatformError, sanitizeErrorText } from './platform-error.js';
import type { SafeErrorParam } from './platform-error.js';
import type {
  ErrorHttpStatus,
  FailureDisposition,
  PlatformErrorCode,
} from './taxonomy.js';
import {
  isPlatformErrorCode,
  PLATFORM_ERROR_TAXONOMY,
} from './taxonomy.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const DISPOSITIONS = new Set<FailureDisposition>([
  'retry',
  'failover',
  'suspend',
  'terminal',
]);

/** Optional cross-boundary context attached to a node error envelope. */
export interface NodeErrorContext {
  readonly stepId?: string;
  readonly attempt?: number;
  readonly uncertainOutcome?: boolean;
}

/** Versioned plain-data failure DTO for Temporal and process boundaries. */
export interface NodeErrorEnvelope {
  readonly envelopeVersion: 1;
  readonly code: PlatformErrorCode;
  readonly disposition: FailureDisposition;
  readonly httpStatus: ErrorHttpStatus;
  readonly messageKey: string;
  readonly retryAfterMs?: number;
  readonly params: Readonly<Record<string, SafeErrorParam>>;
  readonly stepId?: string;
  readonly attempt?: number;
  readonly uncertainOutcome: boolean;
}

function rejectPrototypeKeysAndShape(value: unknown): boolean {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  const active = new WeakSet<object>();
  const stack: Array<{ value: unknown; depth: number }> = [
    { value, depth: 0 },
  ];
  let nodes = 0;

  while (stack.length > 0) {
    const item = stack.pop();
    if (item === undefined) {
      continue;
    }
    if (item.depth > 32 || ++nodes > 1024) {
      return false;
    }

    const current = item.value;
    if (current === null || typeof current !== 'object') {
      continue;
    }
    if (active.has(current)) {
      return false;
    }
    active.add(current);

    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index += 1) {
        stack.push({ value: current[index], depth: item.depth + 1 });
      }
      continue;
    }

    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }

    for (const key of Reflect.ownKeys(current)) {
      if (typeof key !== 'string') {
        return false;
      }
      if (FORBIDDEN_KEYS.has(key)) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, 'value')
      ) {
        return false;
      }
      stack.push({
        value: descriptor.value,
        depth: item.depth + 1,
      });
    }
  }

  return true;
}

function sanitizeEnvelopeParams(
  value: unknown,
): Readonly<Record<string, SafeErrorParam>> | undefined {
  if (value === undefined) {
    return {};
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const output: Record<string, SafeErrorParam> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      FORBIDDEN_KEYS.has(key) ||
      /(?:authorization|cookie|header|stack|trace|password|secret|credential|token|api.?key)/i.test(key)
    ) {
      return undefined;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      typeof descriptor.value === 'object' ||
      typeof descriptor.value === 'undefined' ||
      typeof descriptor.value === 'function' ||
      typeof descriptor.value === 'symbol' ||
      typeof descriptor.value === 'bigint'
    ) {
      return undefined;
    }
    if (typeof descriptor.value === 'number' && !Number.isFinite(descriptor.value)) {
      return undefined;
    }
    if (typeof descriptor.value === 'string') {
      output[key] = sanitizeErrorText(descriptor.value);
    } else {
      output[key] = descriptor.value as SafeErrorParam;
    }
  }
  return Object.freeze(output);
}

function safeContextText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const safe = sanitizeErrorText(value).slice(0, 256);
  return safe.length > 0 ? safe : undefined;
}

/**
 * Converts a platform or ordinary error into a versioned node DTO.
 *
 * The result contains no raw stack, cause, header, or credential data.
 */
export function toNodeErrorEnvelope(
  err: unknown,
  context?: NodeErrorContext,
): NodeErrorEnvelope {
  let normalized: PlatformError;

  if (err instanceof PlatformError) {
    normalized = err;
  } else if (
    err !== null &&
    typeof err === 'object' &&
    isPlatformErrorCode((err as { readonly code?: unknown }).code)
  ) {
    const candidate = err as {
      readonly code: PlatformErrorCode;
      readonly retryAfterMs?: unknown;
      readonly params?: Readonly<Record<string, SafeErrorParam>>;
      readonly uncertainOutcome?: unknown;
      readonly message?: unknown;
    };
    normalized = new PlatformError(candidate.code, {
      retryAfterMs:
        typeof candidate.retryAfterMs === 'number'
          ? candidate.retryAfterMs
          : undefined,
      params: candidate.params,
      uncertainOutcome:
        typeof candidate.uncertainOutcome === 'boolean'
          ? candidate.uncertainOutcome
          : undefined,
      cause: err,
    });
  } else {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : undefined;
    normalized = new PlatformError('INTERNAL_ERROR', {
      cause: err,
      ...(message === undefined ? {} : { params: { message } }),
    });
  }

  const uncertainOutcome =
    context?.uncertainOutcome ??
    (normalized.uncertainOutcome ||
      normalized.code === 'DISPATCH_OUTCOME_UNKNOWN' ||
      normalized.code === 'EFFECT_OUTCOME_UNKNOWN');

  const params = Object.freeze({ ...normalized.params });
  const stepId = safeContextText(context?.stepId);
  const attempt =
    context?.attempt !== undefined &&
    Number.isSafeInteger(context.attempt) &&
    context.attempt >= 0
      ? context.attempt
      : undefined;

  return Object.freeze({
    envelopeVersion: 1,
    code: normalized.code,
    disposition: normalized.disposition,
    httpStatus: normalized.httpStatus,
    messageKey: normalized.messageKey,
    ...(normalized.retryAfterMs === undefined
      ? {}
      : { retryAfterMs: normalized.retryAfterMs }),
    params,
    ...(stepId === undefined ? {} : { stepId }),
    ...(attempt === undefined ? {} : { attempt }),
    uncertainOutcome,
  });
}

/** Deterministically validates a NodeErrorEnvelope DTO without instanceof checks. */
export function isNodeErrorEnvelope(value: unknown): value is NodeErrorEnvelope {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !rejectPrototypeKeysAndShape(value)
  ) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  if (candidate['envelopeVersion'] !== 1) {
    return false;
  }
  if (!isPlatformErrorCode(candidate['code'])) {
    return false;
  }
  if (
    typeof candidate['disposition'] !== 'string' ||
    !DISPOSITIONS.has(candidate['disposition'] as FailureDisposition)
  ) {
    return false;
  }
  if (
    typeof candidate['httpStatus'] !== 'number' ||
    ![400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504].includes(
      candidate['httpStatus'],
    )
  ) {
    return false;
  }
  if (
    typeof candidate['messageKey'] !== 'string' ||
    candidate['messageKey'].length === 0 ||
    candidate['messageKey'].length > 256
  ) {
    return false;
  }
  if (
    candidate['retryAfterMs'] !== undefined &&
    (typeof candidate['retryAfterMs'] !== 'number' ||
      !Number.isFinite(candidate['retryAfterMs']) ||
      candidate['retryAfterMs'] < 0)
  ) {
    return false;
  }
  if (sanitizeEnvelopeParams(candidate['params']) === undefined) {
    return false;
  }
  if (
    candidate['stepId'] !== undefined &&
    typeof candidate['stepId'] !== 'string'
  ) {
    return false;
  }
  if (
    candidate['attempt'] !== undefined &&
    (typeof candidate['attempt'] !== 'number' ||
      !Number.isSafeInteger(candidate['attempt']) ||
      candidate['attempt'] < 0)
  ) {
    return false;
  }
  if (typeof candidate['uncertainOutcome'] !== 'boolean') {
    return false;
  }

  const code = candidate['code'] as PlatformErrorCode;
  const taxonomy = PLATFORM_ERROR_TAXONOMY[code];
  if (
    candidate['disposition'] !== taxonomy.disposition ||
    candidate['httpStatus'] !== taxonomy.httpStatus
  ) {
    return false;
  }
  return true;
}

/**
 * Rehydrates a plain envelope or deterministically normalizes malformed data.
 *
 * Malformed input always becomes a terminal INTERNAL_ERROR and never throws.
 */
export function fromNodeErrorEnvelope(raw: unknown): PlatformError {
  if (!isNodeErrorEnvelope(raw)) {
    return new PlatformError('INTERNAL_ERROR');
  }

  const params = sanitizeEnvelopeParams(raw.params);
  return new PlatformError(raw.code, {
    retryAfterMs: raw.retryAfterMs,
    params: params ?? {},
    uncertainOutcome:
      raw.uncertainOutcome ||
      raw.code === 'DISPATCH_OUTCOME_UNKNOWN' ||
      raw.code === 'EFFECT_OUTCOME_UNKNOWN',
  });
}
