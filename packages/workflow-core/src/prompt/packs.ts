/*
 * Copyright 2026 The AI Crew Suite Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by Apache-2.0
 */
import { canonicalJsonStringify, sha256Hex } from '../ir/canonical.js';
import type { JsonObject, JsonSchema } from '../ir/schema.js';

/** Immutable, provider-neutral prompt template declaration. */
export interface PromptTemplate {
  readonly templateId: string;
  readonly version: number;
  readonly mode: 'chat' | 'structured';
  readonly inputSchema: JsonSchema;
  readonly skillRef?: string;
  readonly inline?: string;
  readonly metadata?: JsonObject;
}

/** Typed prompt pack whose contents participate in the manifest digest. */
export interface PromptPack {
  readonly packId: string;
  readonly version: number;
  readonly templates: readonly PromptTemplate[];
}

/** Validates a prompt pack and returns exact machine-readable failures. */
export function validatePromptPack(pack: PromptPack): readonly string[] {
  const errors: string[] = [];
  if (!pack.packId.trim() || !Number.isInteger(pack.version) || pack.version < 1) {
    errors.push('template_malformed');
  }
  if (pack.templates.length === 0) errors.push('template_unresolved');
  const ids = new Set<string>();
  for (const template of pack.templates) {
    if (ids.has(template.templateId)) errors.push('template_malformed');
    ids.add(template.templateId);
    if (template.skillRef && template.inline) errors.push('template_malformed');
    if (template.inline) {
      if (template.inline.length > 200 || /[\r\n]/.test(template.inline)) {
        errors.push('template_malformed');
      }
    }
  }
  return errors;
}

/** Computes a deterministic SHA-256 manifest component for a prompt pack. */
export function computePromptPackDigest(pack: PromptPack): string {
  const errors = validatePromptPack(pack);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return sha256Hex(canonicalJsonStringify(pack));
}

/** Creates and validates a typed prompt pack. */
export function definePromptPack(pack: PromptPack): Readonly<PromptPack> {
  const errors = validatePromptPack(pack);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return Object.freeze(pack);
}
