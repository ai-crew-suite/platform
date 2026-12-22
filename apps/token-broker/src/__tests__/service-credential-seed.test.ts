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
import {
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadServiceCredentialSeedManifest } from '../service-credential-seed.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map(path =>
    rm(path, { recursive: true, force: true }),
  ));
});

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'token-broker-p8-seed-'));
  tempDirectories.push(path);
  return path;
}

describe('service credential seed manifest', () => {
  it('accepts one closed environment-secret reference', async () => {
    const root = await directory();
    const manifestPath = join(root, 'manifest.json');
    await writeFile(manifestPath, JSON.stringify({
      entries: [{
        tenantRef: 'tenant-a',
        principalId: 'service-1',
        providerInstanceId: 'oauth-1',
        destinationOrigin: 'https://api.example',
        requiredScopes: ['repo:read'],
        secretRef: { kind: 'environment', name: 'P8_SERVICE_SECRET' },
      }],
    }));
    const manifest = await loadServiceCredentialSeedManifest(
      manifestPath,
      { P8_SERVICE_SECRET: 'bounded-secret' },
    );
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]?.principalId).toBe('service-1');
  });

  it('rejects inline plaintext, missing references, and symlinks', async () => {
    const root = await directory();
    const inlinePath = join(root, 'inline.json');
    await writeFile(inlinePath, JSON.stringify({
      entries: [{
        tenantRef: 'tenant-a',
        principalId: 'service-1',
        providerInstanceId: 'oauth-1',
        destinationOrigin: 'https://api.example',
        requiredScopes: ['repo:read'],
        secretRef: { kind: 'environment', name: 'MISSING_SECRET' },
        secret: 'startup-canary',
      }],
    }));
    await expect(loadServiceCredentialSeedManifest(inlinePath, {}))
      .rejects.toThrow('Service credential seed entry is invalid');

    const missingPath = join(root, 'missing.json');
    await writeFile(missingPath, JSON.stringify({
      entries: [{
        tenantRef: 'tenant-a',
        principalId: 'service-1',
        providerInstanceId: 'oauth-1',
        destinationOrigin: 'https://api.example',
        requiredScopes: ['repo:read'],
        secretRef: { kind: 'environment', name: 'MISSING_SECRET' },
      }],
    }));
    await expect(loadServiceCredentialSeedManifest(missingPath, {}))
      .rejects.toThrow('environment secret is missing');

    const secretPath = join(root, 'secret.txt');
    await writeFile(secretPath, 'secret');
    const linkPath = join(root, 'secret-link');
    await symlink(secretPath, linkPath);
    const symlinkPath = join(root, 'symlink.json');
    await writeFile(symlinkPath, JSON.stringify({
      entries: [{
        tenantRef: 'tenant-a',
        principalId: 'service-1',
        providerInstanceId: 'oauth-1',
        destinationOrigin: 'https://api.example',
        requiredScopes: ['repo:read'],
        secretRef: { kind: 'file', path: linkPath },
      }],
    }));
    await expect(loadServiceCredentialSeedManifest(symlinkPath, {}))
      .rejects.toThrow('regular file');
  });
});
