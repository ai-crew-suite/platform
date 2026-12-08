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

/** Redaction modes supported by the launch engine. */
export type RedactionMode = 'STRICT_REDACT';

/** Redaction result with a deterministic placeholder set and canary status. */
export interface RedactionResult {
  readonly value: unknown;
  readonly changed: boolean;
  readonly canaryDetected: boolean;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk)_(?:live|test)?[_-]?[A-Za-z0-9]{12,}\b/gi,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,
  /\b(?:bearer|authorization)\s*[:=]?\s*[A-Za-z0-9._~+/=-]{12,}\b/gi,
];

const PII_PATTERNS: readonly RegExp[] = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  /\b\d{3}-\d{2}-\d{4}\b/g,
  /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]\d{4}\b/g,
];

const CREDENTIAL_SHAPES =
  /\b(?:password|passwd|secret|client_secret|api_key|access_token|refresh_token)\b\s*[:=]/i;

/**
 * Central irreversible redaction engine shared across W05 boundary adapters.
 */
export class RedactionEngine {
  constructor(private readonly mode: RedactionMode = 'STRICT_REDACT') {
    if (mode !== 'STRICT_REDACT') {
      throw new Error(`Unsupported redaction mode: ${mode}`);
    }
  }

  /** Applies deterministic redaction to arbitrary JSON-shaped values. */
  redact(value: unknown): RedactionResult {
    if (typeof value === 'string') {
      return this.redactString(value);
    }
    if (Array.isArray(value)) {
      const entries = value.map(item => this.redact(item));
      return {
        value: entries.map(entry => entry.value),
        changed: entries.some(entry => entry.changed),
        canaryDetected: entries.some(entry => entry.canaryDetected),
      };
    }
    if (typeof value === 'object' && value !== null) {
      let changed = false;
      let canaryDetected = false;
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (CREDENTIAL_SHAPES.test(`${key}: ${String(item)}`)) {
          throw new Error('Credential-shaped payload rejected by STRICT_REDACT');
        }
        const result = this.redact(item);
        output[key] = result.value;
        changed ||= result.changed;
        canaryDetected ||= result.canaryDetected;
      }
      return { value: output, changed, canaryDetected };
    }
    return { value, changed: false, canaryDetected: false };
  }

  /** Rejects credential-shaped text instead of allowing it to be persisted. */
  assertSafe(value: unknown): void {
    if (CREDENTIAL_SHAPES.test(typeof value === 'string' ? value : JSON.stringify(value))) {
      throw new Error('Credential-shaped payload rejected by STRICT_REDACT');
    }
  }

  private redactString(value: string): RedactionResult {
    if (CREDENTIAL_SHAPES.test(value)) {
      throw new Error('Credential-shaped payload rejected by STRICT_REDACT');
    }
    let result = value;
    let changed = false;
    for (const pattern of SECRET_PATTERNS) {
      const next = result.replace(pattern, '[REDACTED:SECRET]');
      changed ||= next !== result;
      result = next;
    }
    for (const pattern of PII_PATTERNS) {
      const next = result.replace(pattern, '[REDACTED:PII]');
      changed ||= next !== result;
      result = next;
    }
    return {
      value: result,
      changed,
      canaryDetected: /(?:CANARY|ACME-CANARY|AI_CREW_CANARY)/i.test(result),
    };
  }
}
