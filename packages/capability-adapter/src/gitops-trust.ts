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
import { createHash } from 'node:crypto';

/** Immutable Git commit or OCI digest reference for a skill artifact. */
export type ImmutableArtifactReference =
  | { readonly kind: 'git'; readonly repositoryUrl: string; readonly commitSha: string }
  | { readonly kind: 'oci'; readonly digest: string };

/** Linked schema bytes included in the artifact's integrity digest. */
export interface LinkedSkillSchema {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Declarative dependency that must be present before any pack is admitted. */
export interface SkillPackDependency {
  readonly id: string;
  readonly optional?: boolean;
}

/** Data-only inputs for atomic skill-pack integrity and guard verification. */
export interface SkillPackVerificationInput {
  readonly reference: ImmutableArtifactReference;
  readonly content: Uint8Array;
  readonly expectedSha256: string;
  readonly linkedSchemas: readonly LinkedSkillSchema[];
  readonly requiredGuards: readonly string[];
  readonly dependencies: readonly SkillPackDependency[];
  readonly availableGuards: ReadonlySet<string>;
  readonly availableDependencies: ReadonlySet<string>;
}

/** Verified immutable skill artifact identity. */
export interface VerifiedSkillPack {
  readonly reference: ImmutableArtifactReference;
  readonly sha256: string;
  readonly availableOptionalDependencies: readonly string[];
}

function assertImmutableReference(reference: ImmutableArtifactReference): void {
  if (reference.kind === 'git') {
    if (
      !reference.repositoryUrl.trim() ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(reference.commitSha)
    ) {
      throw new TypeError('SKILL_REFERENCE_MUST_PIN_IMMUTABLE_GIT_COMMIT');
    }
    return;
  }
  if (!/^sha256:[a-f0-9]{64}$/i.test(reference.digest)) {
    throw new TypeError('SKILL_REFERENCE_MUST_PIN_IMMUTABLE_OCI_DIGEST');
  }
}

/** Verifies immutable pinning, content/schema integrity, and complete guards. */
export class GitOpsSkillPackVerifier {
  /** Rejects floating refs, content drift, and incomplete mandatory guard sets. */
  public verify(input: SkillPackVerificationInput): VerifiedSkillPack {
    assertImmutableReference(input.reference);
    if (input.content.byteLength === 0) {
      throw new TypeError('SKILL_PACK_CONTENT_EMPTY');
    }
    const schemaPaths = new Set<string>();
    const linkedSchemas = [...input.linkedSchemas]
      .sort((left, right) => left.path.localeCompare(right.path))
      .map(schema => {
        if (!schema.path.trim() || schemaPaths.has(schema.path)) {
          throw new TypeError('SKILL_SCHEMA_PATH_INVALID_OR_DUPLICATED');
        }
        schemaPaths.add(schema.path);
        return {
          path: schema.path,
          sha256: createHash('sha256').update(schema.bytes).digest('hex'),
        };
      });
    const digest = createHash('sha256')
      .update(input.content)
      .update('\n')
      .update(JSON.stringify(linkedSchemas))
      .digest('hex');
    if (digest.toLowerCase() !== input.expectedSha256.replace(/^sha256:/i, '').toLowerCase()) {
      throw new TypeError('SKILL_PACK_DIGEST_MISMATCH');
    }

    const missingGuards = input.requiredGuards.filter(
      guard => !input.availableGuards.has(guard),
    );
    if (missingGuards.length > 0) {
      throw new TypeError('SKILL_PACK_REQUIRED_GUARD_MISSING');
    }
    const missingRequiredDependencies = input.dependencies.filter(
      dependency => dependency.optional !== true &&
        !input.availableDependencies.has(dependency.id),
    );
    if (missingRequiredDependencies.length > 0) {
      throw new TypeError('SKILL_PACK_REQUIRED_DEPENDENCY_MISSING');
    }
    return Object.freeze({
      reference: Object.freeze({ ...input.reference }),
      sha256: `sha256:${digest}`,
      availableOptionalDependencies: Object.freeze(
        input.dependencies
          .filter(dependency =>
            dependency.optional === true &&
            input.availableDependencies.has(dependency.id),
          )
          .map(dependency => dependency.id)
          .sort(),
      ),
    });
  }
}
