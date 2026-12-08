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
