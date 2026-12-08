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
import { describe, expect, it } from 'vitest';
import {
  GitOpsSkillPackVerifier,
  type SkillPackVerificationInput,
} from '../gitops-trust.js';

function verificationInput(): SkillPackVerificationInput {
  const content = Buffer.from('# A pinned skill pack');
  const schema = Buffer.from('{"type":"object"}');
  const linkedSchemas = [{ path: 'schemas/input.json', bytes: schema }];
  const linkedSchemaDigest = createHash('sha256').update(schema).digest('hex');
  const expectedSha256 = createHash('sha256')
    .update(content)
    .update('\n')
    .update(JSON.stringify([{ path: 'schemas/input.json', sha256: linkedSchemaDigest }]))
    .digest('hex');
  return {
    reference: {
      kind: 'git',
      repositoryUrl: 'https://example.test/team/skills',
      commitSha: 'a'.repeat(40),
    },
    content,
    linkedSchemas,
    expectedSha256,
    requiredGuards: ['credential-scan'],
    dependencies: [
      { id: 'required-companion' },
      { id: 'optional-docs', optional: true },
    ],
    availableGuards: new Set(['credential-scan']),
    availableDependencies: new Set(['required-companion']),
  };
}

describe('GitOpsSkillPackVerifier', () => {
  it('accepts a pinned, digest-valid pack and isolates missing optional dependencies', () => {
    const result = new GitOpsSkillPackVerifier().verify(verificationInput());
    expect(result.sha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(result.availableOptionalDependencies).toEqual([]);
  });

  it('rejects floating refs, digest drift, and missing mandatory guards atomically', () => {
    const verifier = new GitOpsSkillPackVerifier();
    const input = verificationInput();
    expect(() => verifier.verify({
      ...input,
      reference: {
        kind: 'git',
        repositoryUrl: 'https://example.test/team/skills',
        commitSha: 'main',
      },
    })).toThrow('SKILL_REFERENCE_MUST_PIN_IMMUTABLE_GIT_COMMIT');
    expect(() => verifier.verify({
      ...input,
      expectedSha256: '0'.repeat(64),
    })).toThrow('SKILL_PACK_DIGEST_MISMATCH');
    expect(() => verifier.verify({
      ...input,
      availableGuards: new Set(),
    })).toThrow('SKILL_PACK_REQUIRED_GUARD_MISSING');
  });
});
