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
import { canonicalJsonStringify, sha256Hex } from '../ir/canonical.js';
import type { PromptPack } from '../prompt/packs.js';
import { computePromptPackDigest } from '../prompt/packs.js';

/** Secret-free prompt and skill provenance snapshot. */
export interface PromptProvenance {
  readonly promptHash: string;
  readonly promptVersion: string;
  readonly skillBundleVersion?: string;
  readonly skillDigest?: string;
  readonly resolvedAtIso: string;
}

/** Verifies prompt/skill provenance without retaining rendered prompt text. */
export function verifyPromptProvenance(
  provenance: PromptProvenance,
  expected: Pick<PromptProvenance, 'promptHash' | 'promptVersion' | 'skillBundleVersion' | 'skillDigest'>,
): boolean {
  return provenance.promptHash === expected.promptHash &&
    provenance.promptVersion === expected.promptVersion &&
    provenance.skillBundleVersion === expected.skillBundleVersion &&
    provenance.skillDigest === expected.skillDigest;
}

/** Computes a secret-free aggregate provenance snapshot for admitted packs. */
export function compilePromptProvenance(
  packs: readonly PromptPack[],
  resolvedAtIso: string,
): Readonly<PromptProvenance> {
  const versions = packs.map(pack => `${pack.packId}:${pack.version}`);
  const promptHash = sha256Hex(canonicalJsonStringify(
    packs.map(pack => computePromptPackDigest(pack)),
  ));
  const skills = packs.flatMap(pack =>
    pack.templates.flatMap(template =>
      template.skillRef === undefined ? [] : [template.skillRef],
    ),
  );
  return Object.freeze({
    promptHash: `sha256:${promptHash}`,
    promptVersion: versions.join(','),
    ...(skills.length === 0 ? {} : {
      skillBundleVersion: [...new Set(skills)].sort().join(','),
      skillDigest: `sha256:${sha256Hex(canonicalJsonStringify(skills.sort()))}`,
    }),
    resolvedAtIso,
  });
}

/** Projects provenance to secret-free OpenTelemetry-compatible attributes. */
export function promptProvenanceTelemetry(
  provenance: PromptProvenance,
): Readonly<Record<string, string>> {
  return Object.freeze({
    'gen_ai.prompt.hash': provenance.promptHash,
    'gen_ai.prompt.version': provenance.promptVersion,
    'gen_ai.prompt.resolved_at': provenance.resolvedAtIso,
    ...(provenance.skillBundleVersion === undefined ? {} : {
      'gen_ai.skill.bundle_version': provenance.skillBundleVersion,
    }),
    ...(provenance.skillDigest === undefined ? {} : {
      'gen_ai.skill.digest': provenance.skillDigest,
    }),
  });
}
