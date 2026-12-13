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
  admitSkillPack,
  computeSkillPackDigest,
  createAuthorTestHarness,
  validateSkillPackLayout,
  verifySkillPackDigest,
  type SkillPackDeclaration,
  type SkillPackFile,
} from '../index.js';

const baseFiles: readonly SkillPackFile[] = [
  { path: 'SKILL.md', content: '---\nname: secure-skill\n---\nReview safely.' },
  { path: 'references/policy.md', content: 'Policy.' },
  { path: 'assets/example.json', content: '{"ok":true}' },
];

function declaration(sha256 = '0'.repeat(64)): SkillPackDeclaration {
  return {
    name: 'secure-skill',
    description: 'Reviews changes safely.',
    compatibility: 'Node.js 22',
    metadata: { version: '1.0.0', owner: 'platform' },
    allowedTools: ['repository.read'],
    source: {
      type: 'git',
      ref: 'a'.repeat(40),
      sha256,
    },
  };
}

describe('Track 4B skill-pack supply chain', () => {
  it('rejects non-canonical paths, traversal, symlinks, and special files', () => {
    expect(validateSkillPackLayout(baseFiles)).toEqual([]);
    expect(validateSkillPackLayout([
      ...baseFiles,
      { path: '../outside.txt', content: 'escape' },
      { path: 'scripts/link', kind: 'symlink', symlinkTarget: '/etc/passwd' },
      { path: 'assets/device', kind: 'special', content: 'device' },
    ])).toEqual(expect.arrayContaining([
      'SECURITY_PATH_TRAVERSAL',
      'SECURITY_SYMLINK_REJECTED',
      'SECURITY_SPECIAL_FILE_REJECTED',
    ]));
  });

  it('binds the complete manifest and file bytes to the admitted digest', () => {
    const contentDigest = computeSkillPackDigest(declaration(), baseFiles);
    const pinned = declaration(contentDigest);
    expect(verifySkillPackDigest(pinned, baseFiles)).toBe(true);
    expect(verifySkillPackDigest(pinned, [
      ...baseFiles.slice(0, 1),
      { path: 'references/policy.md', content: 'Tampered.' },
      ...baseFiles.slice(2),
    ])).toBe(false);
  });

  it('atomically enforces revocation, WRITE_HIGH, and required guard admission', () => {
    const packWithGuard: SkillPackDeclaration = {
      ...declaration(),
      tainted: true,
      requiredGuards: [{ name: 'prompt-safety', digest: 'b'.repeat(64) }],
    };
    const digest = computeSkillPackDigest(packWithGuard, baseFiles);
    const pinned = { ...packWithGuard, source: { ...packWithGuard.source, sha256: digest } };

    expect(admitSkillPack(pinned, baseFiles, {
      availableGuards: [{ name: 'prompt-safety', digest: 'b'.repeat(64), enabled: true }],
      writeHighApproved: true,
    })).toMatchObject({ admitted: true, errors: [] });
    expect(admitSkillPack(pinned, baseFiles, {
      revokedRefs: [pinned.source.ref],
      availableGuards: [{ name: 'prompt-safety', digest: 'c'.repeat(64), enabled: false }],
    }).errors).toEqual(expect.arrayContaining([
      'SECURITY_SKILL_REVOKED',
      'SECURITY_GUARD_DISABLED:prompt-safety',
      'SECURITY_GUARD_MISMATCH:prompt-safety',
      'WRITE_HIGH approval required',
    ]));
  });
});

describe('Track 4B author harness', () => {
  it('strictly redacts PII and canaries from deterministic offline captures', async () => {
    const harness = createAuthorTestHarness({ canarySecrets: ['author-canary'] });
    await harness.executeStep(
      'step',
      input => ({ ...input, note: 'user@example.com author-canary' }),
      { count: 1 },
    );
    harness.captureLog('415-555-2671');
    harness.captureStreamEvent({ message: 'author-canary and user@example.com' });

    const captured = harness.getCaptured();
    expect(captured).toEqual(harness.getCaptured());
    expect(JSON.stringify(captured)).not.toContain('author-canary');
    expect(JSON.stringify(captured)).not.toContain('user@example.com');
    expect(JSON.stringify(captured)).toContain('[REDACTED:PII]');
  });

  it('asserts credential and PII leaks and enforces custom guardrails', () => {
    const harness = createAuthorTestHarness({
      guardrails: [{
        name: 'deny-production-write',
        check: value => !JSON.stringify(value).includes('production.write'),
      }],
    });
    expect(() => harness.assertNoCredentialLeaks({ api_key: 'secret-value' }))
      .toThrow('Credential-shaped');
    expect(() => harness.assertNoPiiLeaks('person@example.com')).toThrow('PII');
    expect(() => harness.assertGuardrails({ capability: 'production.write' }))
      .toThrow('deny-production-write');
  });

  it('rejects credentials rather than placing them into replay capture', () => {
    const harness = createAuthorTestHarness();
    expect(() => harness.replay([{
      stepId: 'unsafe',
      input: {},
      preState: {},
      postState: { access_token: 'token-value' },
      result: {},
    }])).toThrow('Credential-shaped');
    expect(harness.getCaptured().state).toEqual([]);
  });
});
