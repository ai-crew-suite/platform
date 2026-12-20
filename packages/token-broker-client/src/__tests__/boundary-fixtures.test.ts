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
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repositoryRoot = fileURLToPath(
  new URL('../../../..', import.meta.url),
);
const fixtureRoot = join(
  repositoryRoot,
  'tests/architecture/token-broker',
);

interface ExpectedFailure {
  readonly path: string;
  readonly eslintRules: readonly string[];
  readonly dependencyRules: readonly string[];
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

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new TypeError(`${label} must be a string`);
  }
  return value;
}

function requireStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw new TypeError(`${label} must be a string array`);
  }
  return value;
}

function parseExpectedFailures(): readonly ExpectedFailure[] {
  const root = requireRecord(
    JSON.parse(
      readFileSync(join(fixtureRoot, 'expected-failures.json'), 'utf8'),
    ),
    'expected failures',
  );
  if (!Array.isArray(root['fixtures'])) {
    throw new TypeError('expected failures fixtures must be an array');
  }
  return root['fixtures'].map((value, index) => {
    const entry = requireRecord(value, `expected failure ${index}`);
    return {
      path: requireString(entry['path'], `expected failure ${index} path`),
      eslintRules: requireStringArray(
        entry['eslintRules'],
        `expected failure ${index} ESLint rules`,
      ),
      dependencyRules: requireStringArray(
        entry['dependencyRules'],
        `expected failure ${index} dependency rules`,
      ),
    };
  });
}

function collectFiles(directory: string, relative = ''): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(join(directory, relative), {
    withFileTypes: true,
  })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result.push(...collectFiles(directory, path));
    } else if (entry.isFile()) {
      result.push(path);
    }
  }
  return result.sort();
}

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

const expectedFailures = parseExpectedFailures();
const expectedSourceFailures = expectedFailures.filter(
  entry => entry.path.endsWith('.ts'),
);
const expectedManifestFailures = expectedFailures.filter(
  entry => entry.path.endsWith('/package.json'),
);

describe('token broker boundary fixtures', () => {
  it('requires an exact expected-failure record for every negative fixture', () => {
    const normalizedSources = [
      ...collectFiles(join(fixtureRoot, 'forbidden-imports')).map(
        path => `forbidden-imports/${path}`,
      ),
      ...collectFiles(join(fixtureRoot, 'forbidden-deep-paths')).map(
        path => `forbidden-deep-paths/${path}`,
      ),
    ].sort();
    const manifestFixtures = collectFiles(
      join(fixtureRoot, 'forbidden-manifests'),
    ).filter(path => path.endsWith('/package.json'));

    expect(normalizedSources).toEqual(
      expectedSourceFailures.map(entry => entry.path).sort(),
    );
    expect(manifestFixtures.map(path => `forbidden-manifests/${path}`).sort())
      .toEqual(expectedManifestFailures.map(entry => entry.path).sort());
  });

  it(
    'makes every forbidden source fixture fail for its exact ESLint rules',
    () => {
      for (const fixture of expectedSourceFailures) {
        const result = runNode([
          'node_modules/eslint/bin/eslint.js',
          '--no-ignore',
          '--format',
          'stylish',
          join('tests/architecture/token-broker', fixture.path),
        ]);
        const output = `${result.stdout}\n${result.stderr}`;
        expect(
          result.status,
          `${fixture.path}\n${output}`,
        ).toBeGreaterThan(0);
        expect(output).toMatch(/\b\d+:\d+\b/);
        for (const rule of fixture.eslintRules) {
          expect(output, fixture.path).toContain(rule);
        }
      }
    },
    180_000,
  );

  it(
    'makes every forbidden source fixture fail for its exact dependency rule',
    () => {
      for (const fixture of expectedSourceFailures) {
        const result = runNode([
          'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
          '--config',
          '.dependency-cruiser.cjs',
          '--exclude',
          '^$',
          '--include-only',
          '.*',
          join('tests/architecture/token-broker', fixture.path),
        ]);
        const output = `${result.stdout}\n${result.stderr}`;
        expect(
          result.status,
          `${fixture.path}\n${output}`,
        ).toBeGreaterThan(0);
        for (const rule of fixture.dependencyRules) {
          expect(output, fixture.path).toContain(rule);
        }
      }
    },
    180_000,
  );

  it(
    'makes every forbidden manifest fail the explicit manifest checker',
    () => {
      for (const fixture of expectedManifestFailures) {
        const result = runNode([
          'scripts/check-token-broker-package-boundaries.mjs',
          join('tests/architecture/token-broker', fixture.path),
        ]);
        const output = `${result.stdout}\n${result.stderr}`;
        expect(
          result.status,
          `${fixture.path}\n${output}`,
        ).toBeGreaterThan(0);
        expect(output).toContain('TOKEN_BROKER_PACKAGE_BOUNDARY');
        expect(output).toMatch(/forbidden|closed|exact|invalid|missing/i);
      }
    },
    120_000,
  );

  it(
    'keeps all positive architecture fixtures clean',
    () => {
      const paths = collectFiles(join(fixtureRoot, 'valid')).map(path =>
        join('tests/architecture/token-broker/valid', path),
      );
      const lint = runNode([
        'node_modules/eslint/bin/eslint.js',
        '--no-ignore',
        '--format',
        'stylish',
        ...paths,
      ]);
      expect(lint.status, `${lint.stdout}\n${lint.stderr}`).toBe(0);

      const dependency = runNode([
        'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs',
        '--config',
        '.dependency-cruiser.cjs',
        '--exclude',
        '^$',
        '--include-only',
        '.*',
        ...paths,
      ]);
      expect(
        dependency.status,
        `${dependency.stdout}\n${dependency.stderr}`,
      ).toBe(0);
    },
    60_000,
  );
});
