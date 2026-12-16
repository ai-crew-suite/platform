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
  ErrorHttpStatus,
  FailureDisposition,
  PlatformErrorCode,
  PlatformErrorTaxonomyEntry,
} from './taxonomy.js';
import {
  isPlatformErrorCode,
  PLATFORM_ERROR_TAXONOMY,
} from './taxonomy.js';

export const MAX_CAUSE_DEPTH = 5;

export type SafeErrorParam = string | number | boolean;

/** Construction metadata for a normalized platform error. */
export interface PlatformErrorOptions {
  readonly retryAfterMs?: number;
  readonly params?: Readonly<Record<string, SafeErrorParam>>;
  readonly cause?: unknown;
  readonly causeDepth?: number;
  readonly uncertainOutcome?: boolean;
}

interface PlatformErrorInput extends PlatformErrorOptions {
  readonly code: PlatformErrorCode;
  readonly disposition?: FailureDisposition;
  readonly httpStatus?: ErrorHttpStatus;
  readonly messageKey?: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const SENSITIVE_KEY =
  /(?:authorization|proxy.?authorization|cookie|set.?cookie|header|stack|trace|password|passphrase|secret|credential|api.?key|access.?token|refresh.?token|bearer|private.?key)/i;

/** Removes credentials and internal diagnostic text from transport-safe strings. */
export function sanitizeErrorText(value: string): string {
  let safe = value;
  safe = safe.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  safe = safe.replace(/(?:sk|pk|rk|xox[baprs]?)-[A-Za-z0-9_-]+/gi, '[REDACTED]');
  safe = safe.replace(/(?:gh[pousr]?_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/gi, '[REDACTED]');
  safe = safe.replace(/(?:eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g, '[REDACTED]');
  safe = safe.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|credential)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]');
  safe = safe.replace(/(?:^|\n)\s*(?:at\s|\S+\.(?:ts|js|mjs|cjs):\d+:\d+|stack trace)/gim, '\n[STACK_REDACTED]');
  return safe.trim().slice(0, 4096) || 'An error occurred.';
}

function credentialShapedValue(value: string): boolean {
  return (
    /(?:^|[\s=:])(Bearer\s+|eyJ[A-Za-z0-9_-]{5,}\.|(?:gh[pousr]?_|github_pat_|sk-|pk-|rk-|xox[baprs]?-))/i.test(value) ||
    /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|credential)\s*[=:]/i.test(value)
  );
}

function sanitizeParams(
  params: Readonly<Record<string, SafeErrorParam>> | undefined,
): Readonly<Record<string, SafeErrorParam>> {
  const output: Record<string, SafeErrorParam> = {};
  if (params === undefined) {
    return Object.freeze(output);
  }

  for (const key of Object.keys(params)) {
    if (FORBIDDEN_KEYS.has(key) || SENSITIVE_KEY.test(key)) {
      continue;
    }
    const value = params[key];
    if (typeof value === 'string') {
      if (credentialShapedValue(value)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = sanitizeErrorText(value);
      }
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        output[key] = value;
      }
    } else if (typeof value === 'boolean') {
      output[key] = value;
    }
  }
  return Object.freeze(output);
}

function countCauseDepth(cause: unknown): number {
  let current = cause;
  let depth = 0;
  const seen = new Set<object>();
  while (current !== undefined && current !== null && depth < MAX_CAUSE_DEPTH) {
    if (typeof current !== 'object') {
      break;
    }
    if (seen.has(current)) {
      break;
    }
    seen.add(current);
    depth += 1;
    const next = Object.hasOwn(current, 'cause')
      ? (current as { readonly cause?: unknown }).cause
      : undefined;
    current = next;
  }
  return depth;
}

function sanitizedRetryAfter(retryAfterMs: number | undefined): number | undefined {
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs)) {
    return undefined;
  }
  return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(retryAfterMs)));
}

/**
 * Canonical sanitized platform failure.
 */
export class PlatformError extends Error {
  readonly code: PlatformErrorCode;
  readonly disposition: FailureDisposition;
  readonly httpStatus: ErrorHttpStatus;
  readonly messageKey: string;
  readonly retryAfterMs?: number;
  readonly params: Readonly<Record<string, SafeErrorParam>>;
  readonly causeDepth: number;
  readonly uncertainOutcome: boolean;

  constructor(code: PlatformErrorCode, options?: PlatformErrorOptions);
  constructor(code: PlatformErrorCode, message: string, options?: PlatformErrorOptions);
  constructor(input: PlatformErrorInput);
  constructor(
    codeOrInput: PlatformErrorCode | PlatformErrorInput,
    messageOrOptions?: string | PlatformErrorOptions,
    options?: PlatformErrorOptions,
  ) {
    let code: PlatformErrorCode;
    let normalizedOptions: PlatformErrorOptions;
    let message: string | undefined;

    if (typeof codeOrInput === 'string') {
      code = isPlatformErrorCode(codeOrInput) ? codeOrInput : 'INTERNAL_ERROR';
      if (typeof messageOrOptions === 'string') {
        message = messageOrOptions;
        normalizedOptions = options ?? {};
      } else {
        normalizedOptions = messageOrOptions ?? {};
      }
    } else {
      code = isPlatformErrorCode(codeOrInput.code)
        ? codeOrInput.code
        : 'INTERNAL_ERROR';
      normalizedOptions = codeOrInput;
    }

    const taxonomy: PlatformErrorTaxonomyEntry =
      PLATFORM_ERROR_TAXONOMY[code];
    const rawText = message ?? taxonomy.messageKey;
    super(sanitizeErrorText(rawText));
    this.name = 'PlatformError';
    this.code = code;
    this.disposition = taxonomy.disposition;
    this.httpStatus = taxonomy.httpStatus;
    this.messageKey = taxonomy.messageKey;
    this.retryAfterMs = sanitizedRetryAfter(normalizedOptions.retryAfterMs);
    this.params = sanitizeParams(normalizedOptions.params);
    this.causeDepth = Math.max(
      0,
      Math.min(
        MAX_CAUSE_DEPTH,
        typeof normalizedOptions.causeDepth === 'number'
          ? normalizedOptions.causeDepth
          : countCauseDepth(normalizedOptions.cause),
      ),
    );
    this.uncertainOutcome =
      normalizedOptions.uncertainOutcome ??
      (code === 'DISPATCH_OUTCOME_UNKNOWN' ||
        code === 'EFFECT_OUTCOME_UNKNOWN');

    Object.setPrototypeOf(this, PlatformError.prototype);
  }
}
