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
import { canonicalJsonStringify } from '../ir/canonical.js';

/** Immutable source pin for a skill or prompt bundle. */
export interface ImmutableSourcePin {
  readonly type: 'git' | 'oci';
  readonly ref: string;
  readonly sha256: string;
}

/** One file-system entry supplied for skill-pack admission. */
export interface SkillPackFile {
  readonly path: string;
  readonly content?: string | Uint8Array;
  readonly kind?: 'file' | 'directory' | 'symlink' | 'special';
  readonly symlinkTarget?: string;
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

/** Runtime state for one required policy guard or companion capability. */
export interface SkillPackGuardState {
  readonly name: string;
  readonly digest: string;
  readonly enabled?: boolean;
}

/** Live policy inputs that must be rechecked whenever a skill pack is admitted or read. */
export interface SkillPackAdmissionPolicy {
  readonly revoked?: boolean;
  readonly revokedRefs?: readonly string[];
  readonly revokedDigests?: readonly string[];
  readonly availableGuards?: readonly SkillPackGuardState[];
  readonly writeHighApproved?: boolean;
}

/** Result of an atomic skill-pack admission check. */
export interface SkillPackAdmissionResult {
  readonly admitted: boolean;
  readonly errors: readonly string[];
  readonly contentDigest?: string;
}

/** Validates a skill declaration and immutable pin. */
export function validateSkillPack(pack: SkillPackDeclaration): readonly string[] {
  const errors: string[] = [];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pack.name) || pack.name.length > 64) {
    errors.push('Invalid skill frontmatter');
  }
  if (!pack.description || pack.description.length > 1024 ||
    !pack.compatibility || pack.compatibility.length > 500 ||
    !pack.metadata['version'] || !pack.metadata['owner']) {
    errors.push('Invalid skill frontmatter');
  }
  if (
    /[<>]/.test(pack.description) ||
    /[<>]/.test(pack.compatibility) ||
    containsInvisibleUnicode(pack.description) ||
    containsInvisibleUnicode(pack.compatibility)
  ) {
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
  if (
    pack.requiredGuards &&
    new Set(pack.requiredGuards.map(guard => guard.name)).size !== pack.requiredGuards.length
  ) {
    errors.push('SECURITY_GUARD_COLLISION');
  }
  for (const guard of pack.requiredGuards ?? []) {
    if (!guard.name.trim() || !/^[0-9a-f]{64}$/i.test(guard.digest)) {
      errors.push('SECURITY_GUARD_MISMATCH');
    }
  }
  if (pack.tainted) errors.push('WRITE_HIGH approval required');
  return [...new Set(errors)];
}

/**
 * Validates canonical skill-pack paths without touching the host file system.
 *
 * @remarks
 * Paths are relative to the skill root. Symlinks and special file entries are
 * rejected because their target and content cannot be governed deterministically.
 */
export function validateSkillPackLayout(files: readonly SkillPackFile[]): readonly string[] {
  const errors: string[] = [];
  const paths = new Set<string>();
  const foldedPaths = new Set<string>();
  const regularFiles = files.filter(file => (file.kind ?? 'file') === 'file');

  if (regularFiles.some(file => file.path === 'SKILL.md') === false) {
    errors.push('Invalid skill layout: missing SKILL.md');
  }

  for (const file of files) {
    const path = file.path;
    const decodedPath = decodePath(path);
    const segments = path.split('/');
    const kind = file.kind ?? 'file';

    if (
      path.length === 0 ||
      path.startsWith('/') ||
      path.endsWith('/') ||
      path.includes('\\') ||
      path.includes('\0') ||
      segments.some(segment => segment === '' || segment === '.' || segment === '..') ||
      decodedPath === undefined ||
      decodedPath.startsWith('/') ||
      decodedPath.split('/').some(segment => segment === '.' || segment === '..') ||
      containsInvisibleUnicode(path)
    ) {
      errors.push('SECURITY_PATH_TRAVERSAL');
    }
    if (kind === 'symlink' || file.symlinkTarget !== undefined) {
      errors.push('SECURITY_SYMLINK_REJECTED');
    } else if (kind === 'special') {
      errors.push('SECURITY_SPECIAL_FILE_REJECTED');
    }
    if (kind === 'file' && file.content === undefined) {
      errors.push(`Invalid skill layout: missing file content for ${path}`);
    }
    if (path !== 'SKILL.md' && !/^(?:scripts|references|assets|evals)\//.test(path)) {
      errors.push(`Invalid skill layout: ${path}`);
    }
    if (paths.has(path)) errors.push(`Invalid skill layout: duplicate ${path}`);
    const folded = path.toLowerCase();
    if (foldedPaths.has(folded)) errors.push(`Invalid skill layout: colliding ${path}`);
    paths.add(path);
    foldedPaths.add(folded);
  }

  for (const path of paths) {
    for (const candidate of paths) {
      if (candidate !== path && candidate.startsWith(`${path}/`)) {
        errors.push(`Invalid skill layout: file/path collision ${candidate}`);
      }
    }
  }
  return [...new Set(errors)];
}

/**
 * Computes a deterministic SHA-256 digest.
 *
 * Supplying files extends the legacy declaration digest to cover the complete
 * manifest and every regular file path and byte sequence.
 */
export function computeSkillPackDigest(
  pack: SkillPackDeclaration,
  files?: readonly SkillPackFile[],
): string {
  if (files === undefined) {
    const errors = validateSkillPack(pack);
    if (errors.length > 0) throw new TypeError(errors.join(','));
    return sha256Hex(canonicalJsonStringify(pack));
  }

  const errors = [
    ...validateSkillPack(pack).filter(error => error !== 'WRITE_HIGH approval required'),
    ...validateSkillPackLayout(files),
  ];
  if (errors.length > 0) throw new TypeError(errors.join(','));
  const contents = files
    .filter(file => (file.kind ?? 'file') === 'file')
    .map(file => ({
      path: file.path,
      content: typeof file.content === 'string'
        ? bytesToHex(new TextEncoder().encode(file.content))
        : bytesToHex(file.content as Uint8Array),
    }))
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const digestManifest = {
    ...pack,
    source: {
      type: pack.source.type,
      ref: pack.source.ref,
    },
  };
  return sha256Hex(canonicalJsonStringify({ manifest: digestManifest, files: contents }));
}

/** Verifies the complete manifest and file digest against the immutable source pin. */
export function verifySkillPackDigest(
  pack: SkillPackDeclaration,
  files: readonly SkillPackFile[],
): boolean {
  try {
    return timingSafeDigestEqual(computeSkillPackDigest(pack, files), pack.source.sha256);
  } catch {
    return false;
  }
}

/** Descriptive alias emphasizing that file content participates in verification. */
export const verifySkillPackContentDigest = verifySkillPackDigest;

/**
 * Returns all admission failures without partially admitting a pack.
 */
export function validateSkillPackAdmission(
  pack: SkillPackDeclaration,
  files: readonly SkillPackFile[],
  policy: SkillPackAdmissionPolicy = {},
): readonly string[] {
  const errors = [
    ...validateSkillPack(pack).filter(error => error !== 'WRITE_HIGH approval required'),
    ...validateSkillPackLayout(files),
  ];
  if (pack.tainted && policy.writeHighApproved !== true) {
    errors.push('WRITE_HIGH approval required');
  }
  if (
    policy.revoked === true ||
    policy.revokedRefs?.includes(pack.source.ref) === true ||
    policy.revokedDigests?.some(digest =>
      timingSafeDigestEqual(stripDigestPrefix(digest), stripDigestPrefix(pack.source.sha256))) === true
  ) {
    errors.push('SECURITY_SKILL_REVOKED');
  }

  const availableByName = new Map<string, readonly SkillPackGuardState[]>();
  for (const guard of policy.availableGuards ?? []) {
    const existing = availableByName.get(guard.name) ?? [];
    availableByName.set(guard.name, [...existing, guard]);
  }
  for (const required of pack.requiredGuards ?? []) {
    const matches = availableByName.get(required.name) ?? [];
    if (matches.length === 0) {
      errors.push(`SECURITY_GUARD_MISSING:${required.name}`);
      continue;
    }
    if (matches.length > 1) {
      errors.push(`SECURITY_GUARD_COLLISION:${required.name}`);
      continue;
    }
    const available = matches[0]!;
    if (available.enabled !== true) {
      errors.push(`SECURITY_GUARD_DISABLED:${required.name}`);
    }
    if (!timingSafeDigestEqual(available.digest, required.digest)) {
      errors.push(`SECURITY_GUARD_MISMATCH:${required.name}`);
    }
  }

  if (errors.every(error =>
    !error.startsWith('SECURITY_PATH_') &&
    !error.startsWith('SECURITY_SYMLINK_') &&
    !error.startsWith('SECURITY_SPECIAL_FILE_') &&
    !error.startsWith('SECURITY_GUARD_') &&
    error !== 'SECURITY_DIGEST_MISMATCH' &&
    !error.startsWith('Invalid skill')
  )) {
    if (!verifySkillPackDigest(pack, files)) {
      errors.push('SECURITY_DIGEST_MISMATCH');
    }
  }
  return [...new Set(errors)];
}

/**
 * Atomically admits a valid, unrevoked pack with a complete required guard set.
 *
 * A rejected result contains no partial digest or mount authorization.
 */
export function admitSkillPack(
  pack: SkillPackDeclaration,
  files: readonly SkillPackFile[],
  policy: SkillPackAdmissionPolicy = {},
): SkillPackAdmissionResult {
  const errors = validateSkillPackAdmission(pack, files, policy);
  if (errors.length > 0) return Object.freeze({ admitted: false, errors: Object.freeze(errors) });
  return Object.freeze({
    admitted: true,
    errors: Object.freeze([]),
    contentDigest: computeSkillPackDigest(pack, files),
  });
}

function containsInvisibleUnicode(value: string): boolean {
  return /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(value);
}

function decodePath(path: string): string | undefined {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function stripDigestPrefix(value: string): string {
  return value.replace(/^sha256:/i, '').toLowerCase();
}

function timingSafeDigestEqual(left: string, right: string): boolean {
  const normalizedLeft = stripDigestPrefix(left);
  const normalizedRight = stripDigestPrefix(right);
  if (normalizedLeft.length !== normalizedRight.length) return false;
  let difference = 0;
  for (let index = 0; index < normalizedLeft.length; index += 1) {
    difference |= normalizedLeft.charCodeAt(index) ^ normalizedRight.charCodeAt(index);
  }
  return difference === 0;
}
