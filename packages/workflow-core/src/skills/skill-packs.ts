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
import { sha256Hex } from '../ir/canonical.js';

/** Immutable source pin for a skill or prompt bundle. */
export interface ImmutableSourcePin {
  readonly type: 'git' | 'oci';
  readonly ref: string;
  readonly sha256: string;
}

/** Frontmatter and dependency declaration for a canonical skill pack. */
export interface SkillPackDeclaration {
  readonly name: string;
  readonly description: string;
  readonly compatibility: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly allowedTools: readonly string[];
  readonly source: ImmutableSourcePin;
  readonly requiredGuards?: readonly { readonly name: string; readonly digest: string }[];
  readonly optionalComponents?: readonly string[];
  readonly tainted?: boolean;
}

/** Validates a skill declaration and immutable pin. */
export function validateSkillPack(pack: SkillPackDeclaration): readonly string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pack.name) || pack.name.length > 64) {
    errors.push('Invalid skill frontmatter');
  }
  if (!pack.description || !pack.compatibility ||
    !pack.metadata['version'] || !pack.metadata['owner']) {
    errors.push('Invalid skill frontmatter');
  }
  if (pack.source.type === 'git' && !/^[0-9a-f]{40,64}$/i.test(pack.source.ref)) {
    errors.push('SECURITY_DIGEST_MISMATCH');
  }
  if (pack.source.type === 'oci' && !/^sha256:[0-9a-f]{64}$/i.test(pack.source.ref)) {
    errors.push('SECURITY_DIGEST_MISMATCH');
  }
  if (!/^[0-9a-f]{64}$/i.test(pack.source.sha256)) {
    errors.push('SECURITY_DIGEST_MISMATCH');
  }
  if (pack.tainted) errors.push('WRITE_HIGH approval required');
  return errors;
}

/** Computes a canonical pack integrity digest. */
export function computeSkillPackDigest(pack: SkillPackDeclaration): string {
  const errors = validateSkillPack(pack);
  if (errors.length > 0) throw new TypeError(errors.join(','));
  return sha256Hex(JSON.stringify(pack));
}
