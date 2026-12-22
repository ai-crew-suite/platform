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
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(
  new URL('../../../..', import.meta.url),
);

const rootExport = {
  '.': {
    types: './dist/index.d.ts',
    import: './dist/index.js',
  },
};

const capabilityPackageName = [
  '@ai-crew-suite',
  'capability-adapter',
].join('/');

const exactExports: Readonly<Record<string, object>> = {
  '@ai-crew-suite/workflow-core': rootExport,
  '@ai-crew-suite/token-broker-client': rootExport,
  '@ai-crew-suite/token-broker-external-testkit': rootExport,
  '@ai-crew-suite/token-broker-external-oidc': rootExport,
  '@ai-crew-suite/token-broker-external-vault': rootExport,
  '@ai-crew-suite/token-broker-external-aws': rootExport,
  '@ai-crew-suite/token-broker-external-gcp': rootExport,
  '@ai-crew-suite/token-broker-external-azure': rootExport,
  '@ai-crew-suite/token-broker-runtime': rootExport,
  '@ai-crew-suite/token-broker-providers': rootExport,
  '@ai-crew-suite/token-broker-kms-testkit': rootExport,
  '@ai-crew-suite/token-broker-kms-aws': rootExport,
  '@ai-crew-suite/token-broker-kms-gcp': rootExport,
  '@ai-crew-suite/token-broker-kms-azure': rootExport,
  [capabilityPackageName]: {
    ...rootExport,
    './broker': {
      types: './dist/broker/index.d.ts',
      import: './dist/broker/index.js',
    },
  },
  '@ai-crew-suite/storage-postgres': {
    ...rootExport,
    './broker': {
      types: './dist/broker.d.ts',
      import: './dist/broker.js',
    },
  },
  '@ai-crew-suite/token-broker': rootExport,
};

const checkedManifests = {
  '@ai-crew-suite/workflow-core': 'packages/workflow-core/package.json',
  '@ai-crew-suite/token-broker-client': 'packages/token-broker-client/package.json',
  '@ai-crew-suite/token-broker-external-testkit':
    'packages/token-broker-external-testkit/package.json',
  '@ai-crew-suite/token-broker-external-oidc':
    'packages/token-broker-external-oidc/package.json',
  '@ai-crew-suite/token-broker-external-vault':
    'packages/token-broker-external-vault/package.json',
  '@ai-crew-suite/token-broker-external-aws':
    'packages/token-broker-external-aws/package.json',
  '@ai-crew-suite/token-broker-external-gcp':
    'packages/token-broker-external-gcp/package.json',
  '@ai-crew-suite/token-broker-external-azure':
    'packages/token-broker-external-azure/package.json',
  '@ai-crew-suite/token-broker-runtime': 'packages/token-broker-runtime/package.json',
  '@ai-crew-suite/token-broker-providers': 'packages/token-broker-providers/package.json',
  [capabilityPackageName]: 'packages/capability-adapter/package.json',
  '@ai-crew-suite/storage-postgres': 'packages/storage-postgres/package.json',
  '@ai-crew-suite/token-broker-kms-testkit':
    'packages/token-broker-kms-testkit/package.json',
  '@ai-crew-suite/token-broker-kms-aws':
    'packages/token-broker-kms-aws/package.json',
  '@ai-crew-suite/token-broker-kms-gcp':
    'packages/token-broker-kms-gcp/package.json',
  '@ai-crew-suite/token-broker-kms-azure':
    'packages/token-broker-kms-azure/package.json',
  '@ai-crew-suite/token-broker': 'apps/token-broker/package.json',
} satisfies Readonly<Record<string, string>>;

function runNode(args: readonly string[]) {
  const result = spawnSync(process.execPath, [...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}

function requireRecord(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sourceFiles(directory: string, relativeDirectory = ''): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(join(directory, relativeDirectory), {
    withFileTypes: true,
  })) {
    const path = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name;
    if (entry.isDirectory()) {
      result.push(...sourceFiles(directory, path));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      result.push(join(directory, path));
    }
  }
  return result;
}

describe('token broker package boundaries', () => {
  it('freezes the exact closed package export maps', () => {
    for (const [name, path] of Object.entries(checkedManifests)) {
      const manifest = requireRecord(
        JSON.parse(readFileSync(join(repositoryRoot, path), 'utf8')),
        name,
      );
      expect(manifest['exports']).toEqual(exactExports[name]);
      const exportsObject = requireRecord(manifest['exports'], `${name} exports`);
      expect(exportsObject).not.toHaveProperty('./*');
      expect(exportsObject).not.toHaveProperty('default');
    }
  });

  it('accepts the direct and transitive workspace DAG', () => {
    const result = runNode([
      'scripts/check-token-broker-package-boundaries.mjs',
    ]);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('17 manifest(s) passed');
  });

  it('keeps the storage broker entrypoint exclusive to the broker app', () => {
    const consumers: string[] = [];
    for (const root of ['packages', 'plugins', 'apps']) {
      for (const path of sourceFiles(join(repositoryRoot, root))) {
        if (
          path.includes('/__tests__/') ||
          path.includes('/dist/')
        ) {
          continue;
        }
        if (
          readFileSync(path, 'utf8').includes(
            '@ai-crew-suite/storage-postgres/broker',
          )
        ) {
          consumers.push(relative(repositoryRoot, path));
        }
      }
    }

    expect(consumers.sort()).toEqual([
      'apps/token-broker/src/admin-auth.ts',
      'apps/token-broker/src/admin-routes.ts',
      'apps/token-broker/src/main.ts',
      'apps/token-broker/src/start.ts',
    ]);
  });

  it(
    'proves the P3/P6 ESLint allowlist removal targets fail closed',
    () => {
      const privateImportsRule = JSON.stringify([
        'error',
        {
          paths: [
            {
              name: '@ai-crew-suite/workflow-core',
              importNames: [
                'ConnectionBindingMetadata',
                'ConnectionMetadata',
                'ConnectionStatus',
                'CredentialExchangeAdapter',
                'CredentialStore',
                'EncryptedCredentialRecord',
                'KeyContext',
                'KeyProtectionProvider',
                'KeyReference',
              ],
            },
            {
              name: '@ai-crew-suite/token-broker-runtime',
              importNames: [
                'ConnectionBindingMetadata',
                'ConnectionMetadata',
                'ConnectionStatus',
                'CredentialStore',
                'EncryptedCredentialRecord',
                'KeyContext',
                'KeyProtectionProvider',
                'KeyReference',
              ],
            },
          ],
        },
      ]);
      for (const path of [
        'packages/capability-adapter/src/broker/index.ts',
        'packages/storage-postgres/src/broker.ts',
      ]) {
        const result = runNode([
          'node_modules/eslint/bin/eslint.js',
          '--no-ignore',
          '--rule',
          `no-restricted-imports:${privateImportsRule}`,
          path,
        ]);
        expect(result.status, `${path}\n${result.stdout}\n${result.stderr}`)
          .toBeGreaterThan(0);
        expect(`${result.stdout}\n${result.stderr}`).toContain(
          'no-restricted-imports',
        );
      }
    },
    60_000,
  );

  it(
    'proves the dependency allowlist removal targets fail closed',
    () => {
      const temporaryDirectory = mkdtempSync(
        join(tmpdir(), 'token-broker-boundary-'),
      );
      const configPath = join(temporaryDirectory, 'dependency-config.cjs');
      writeFileSync(
        configPath,
        `module.exports = {
  forbidden: [
    {
      name: 'broker-private-removal-proof',
      severity: 'error',
      from: {
        path: '^(packages/capability-adapter/src/broker/(?:index|adapters|local-node-crypto-key-provider)\\\\.ts|packages/storage-postgres/src/broker\\\\.ts)$'
      },
      to: { path: '^@ai-crew-suite/workflow-core$' }
    }
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true
  }
};
`,
      );

      try {
        const result = runNode([
          'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
          '--config',
          configPath,
          'packages/capability-adapter/src/broker/index.ts',
          'packages/storage-postgres/src/broker.ts',
        ]);
        expect(result.status, `${result.stdout}\n${result.stderr}`)
          .toBeGreaterThan(0);
        expect(`${result.stdout}\n${result.stderr}`).toContain(
          'broker-private-removal-proof',
        );
      } finally {
        unlinkSync(configPath);
        rmdirSync(temporaryDirectory);
      }
    },
    60_000,
  );
});
