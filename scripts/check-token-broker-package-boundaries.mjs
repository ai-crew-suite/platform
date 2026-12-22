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
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repositoryRoot = resolve(import.meta.dirname, '..');
const defaultManifestPaths = [
  'packages/workflow-core/package.json',
  'packages/token-broker-client/package.json',
  'packages/token-broker-external-testkit/package.json',
  'packages/token-broker-external-oidc/package.json',
  'packages/token-broker-external-vault/package.json',
  'packages/token-broker-external-aws/package.json',
  'packages/token-broker-external-gcp/package.json',
  'packages/token-broker-external-azure/package.json',
  'packages/token-broker-runtime/package.json',
  'packages/token-broker-providers/package.json',
  'packages/token-broker-kms-testkit/package.json',
  'packages/token-broker-kms-aws/package.json',
  'packages/token-broker-kms-gcp/package.json',
  'packages/token-broker-kms-azure/package.json',
  'packages/capability-adapter/package.json',
  'packages/storage-postgres/package.json',
  'apps/token-broker/package.json',
];

const rootExport = {
  '.': {
    types: './dist/index.d.ts',
    import: './dist/index.js',
  },
};

const expectedExports = {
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
  '@ai-crew-suite/capability-adapter': {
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

const allowedInternalDependencies = {
  '@ai-crew-suite/workflow-core': new Set(),
  '@ai-crew-suite/token-broker-client': new Set([
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-testkit': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-oidc': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-vault': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-aws': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-gcp': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-external-azure': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-runtime': new Set([
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-providers': new Set([
    '@ai-crew-suite/token-broker-runtime',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker-kms-testkit': new Set([
    '@ai-crew-suite/token-broker-runtime',
  ]),
  '@ai-crew-suite/token-broker-kms-aws': new Set([
    '@ai-crew-suite/token-broker-runtime',
  ]),
  '@ai-crew-suite/token-broker-kms-gcp': new Set([
    '@ai-crew-suite/token-broker-runtime',
  ]),
  '@ai-crew-suite/token-broker-kms-azure': new Set([
    '@ai-crew-suite/token-broker-runtime',
  ]),
  '@ai-crew-suite/capability-adapter': new Set([
    '@ai-crew-suite/token-broker-client',
    '@ai-crew-suite/token-broker-runtime',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/storage-postgres': new Set([
    '@ai-crew-suite/token-broker-runtime',
    '@ai-crew-suite/workflow-core',
  ]),
  '@ai-crew-suite/token-broker': new Set([
    '@ai-crew-suite/storage-postgres',
    '@ai-crew-suite/token-broker-providers',
    '@ai-crew-suite/token-broker-runtime',
    '@ai-crew-suite/token-broker-kms-aws',
    '@ai-crew-suite/token-broker-kms-gcp',
    '@ai-crew-suite/token-broker-kms-azure',
    '@ai-crew-suite/workflow-core',
  ]),
};

const dependencySections = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
];

const cloudExternalPeerDependencies = {
  '@ai-crew-suite/token-broker-external-aws': [
    '@aws-sdk/client-secrets-manager',
  ],
  '@ai-crew-suite/token-broker-external-gcp': [
    '@google-cloud/secret-manager',
  ],
  '@ai-crew-suite/token-broker-external-azure': [
    '@azure/keyvault-secrets',
    '@azure/identity',
  ],
};

const externalSecretsSdkOwners = new Map([
  [
    '@aws-sdk/client-secrets-manager',
    '@ai-crew-suite/token-broker-external-aws',
  ],
  [
    '@google-cloud/secret-manager',
    '@ai-crew-suite/token-broker-external-gcp',
  ],
  [
    '@azure/keyvault-secrets',
    '@ai-crew-suite/token-broker-external-azure',
  ],
  [
    '@azure/identity',
    '@ai-crew-suite/token-broker-external-azure',
  ],
]);

function readManifest(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function findWorkspaceManifestPaths(directory) {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = join(directory, entry.name);
    if (entry.isDirectory()) {
      const manifest = join(child, 'package.json');
    if (existsSync(manifest)) {
      paths.push(manifest);
      }
      if (directory.endsWith('/plugins')) {
        paths.push(...findWorkspaceManifestPaths(child));
      }
    }
  }
  return paths;
}

function collectWorkspaceManifests() {
  const manifests = new Map();
  const packageDirectories = [
    join(repositoryRoot, 'packages'),
    join(repositoryRoot, 'apps'),
    join(repositoryRoot, 'plugins'),
  ];
  for (const directory of packageDirectories) {
    for (const path of findWorkspaceManifestPaths(directory)) {
      const manifest = readManifest(path);
      if (typeof manifest.name === 'string') {
        manifests.set(manifest.name, manifest);
      }
    }
  }
  return manifests;
}

function declaredDependencies(manifest) {
  const names = new Set();
  for (const section of dependencySections) {
    const declaration = manifest[section];
    if (
      declaration !== null &&
      typeof declaration === 'object' &&
      !Array.isArray(declaration)
    ) {
      for (const name of Object.keys(declaration)) {
        names.add(name);
      }
    }
  }
  return names;
}

function checkExports(manifest, label, errors) {
  const expected = expectedExports[manifest.name];
  if (!expected) {
    errors.push(`${label}: unsupported package name ${manifest.name}`);
    return;
  }
  if (
    manifest.exports === null ||
    typeof manifest.exports !== 'object' ||
    Array.isArray(manifest.exports)
  ) {
    errors.push(`${label}: ${manifest.name} exports path is missing or invalid`);
    return;
  }
  if (
    Object.hasOwn(manifest.exports, './*') ||
    Object.hasOwn(manifest.exports, 'default')
  ) {
    errors.push(`${label}: ${manifest.name} exports must be closed without "./*" or default`);
  }
  if (JSON.stringify(manifest.exports) !== JSON.stringify(expected)) {
    errors.push(
      `${label}: ${manifest.name} exports path does not match the exact closed map`,
    );
  }
}

function checkManifestPolicy(manifest, label, errors) {
  const allowed = allowedInternalDependencies[manifest.name];
  if (!allowed) {
    errors.push(`${label}: unsupported package name ${manifest.name}`);
    return;
  }
  const declared = declaredDependencies(manifest);
  for (const dependency of declared) {
    if (
      dependency.startsWith('@ai-crew-suite/') &&
      dependency !== manifest.name &&
      !allowed.has(dependency)
    ) {
      errors.push(
        `${label}: ${manifest.name} forbidden internal dependency ${dependency}`,
      );
    }
  }
  if (
    manifest.name === '@ai-crew-suite/token-broker-client' ||
    manifest.name === '@ai-crew-suite/token-broker-runtime' ||
    manifest.name === '@ai-crew-suite/token-broker-external-testkit'
  ) {
    for (const dependency of declared) {
      if (
        dependency.startsWith('@aws-sdk/') ||
        dependency.startsWith('@google-cloud/') ||
        dependency.startsWith('@azure/')
      ) {
        errors.push(
          `${label}: ${manifest.name} forbidden vendor SDK ${dependency}`,
        );
      }
      if (
        dependency === '@aws-sdk/client-secrets-manager' ||
        dependency === '@google-cloud/secret-manager' ||
        dependency === '@azure/keyvault-secrets' ||
        dependency === '@azure/identity'
      ) {
        errors.push(
          `${label}: ${manifest.name} forbidden external Secrets Manager SDK ${dependency}`,
        );
      }
    }
  }
  const requiredOptionalPeers = cloudExternalPeerDependencies[manifest.name];
  if (requiredOptionalPeers) {
    const peerDependencies = isRecord(manifest.peerDependencies)
      ? manifest.peerDependencies
      : {};
    const peerDependenciesMeta = isRecord(manifest.peerDependenciesMeta)
      ? manifest.peerDependenciesMeta
      : {};
    for (const dependency of requiredOptionalPeers) {
      if (typeof peerDependencies[dependency] !== 'string') {
        errors.push(
          `${label}: ${manifest.name} missing optional peer ${dependency}`,
        );
      }
      const metadata = peerDependenciesMeta[dependency];
      if (
        !isRecord(metadata) ||
        metadata.optional !== true
      ) {
        errors.push(
          `${label}: ${manifest.name} missing optional peer metadata for ${dependency}`,
        );
      }
      for (const section of ['dependencies', 'optionalDependencies']) {
        if (
          isRecord(manifest[section]) &&
          Object.hasOwn(manifest[section], dependency)
        ) {
          errors.push(
            `${label}: ${manifest.name} vendor SDK ${dependency} must be an optional peer, not ${section}`,
          );
        }
      }
    }
  }
  if (manifest.name === '@ai-crew-suite/token-broker-providers') {
    const forbidden = new Set([
      'express',
      'pg',
      'jose',
      'openid-client',
      'simple-oauth2',
      '@ai-crew-suite/token-broker-client',
      '@ai-crew-suite/storage-postgres',
      '@ai-crew-suite/token-broker-kms-testkit',
      '@ai-crew-suite/token-broker-kms-aws',
      '@ai-crew-suite/token-broker-kms-gcp',
      '@ai-crew-suite/token-broker-kms-azure',
    ]);
    for (const dependency of declared) {
      if (forbidden.has(dependency)) {
        errors.push(
          `${label}: ${manifest.name} forbidden provider dependency ${dependency}`,
        );
      }
    }
  }
  for (const dependency of declared) {
    const vendorOwner =
      externalSecretsSdkOwners.get(dependency) ??
      (dependency.startsWith('@aws-sdk/')
        ? '@ai-crew-suite/token-broker-kms-aws'
        : dependency.startsWith('@google-cloud/')
          ? '@ai-crew-suite/token-broker-kms-gcp'
          : dependency.startsWith('@azure/')
            ? '@ai-crew-suite/token-broker-kms-azure'
            : undefined);
    const allowedVendorOwner =
      dependency === '@azure/identity' &&
      manifest.name === '@ai-crew-suite/token-broker-kms-azure';
    if (
      vendorOwner !== undefined &&
      manifest.name !== vendorOwner &&
      !allowedVendorOwner
    ) {
      errors.push(
        `${label}: ${manifest.name} forbidden vendor SDK ${dependency}`,
      );
    }
  }

  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

function validateTransitiveGraph(
  rootName,
  workspaceManifests,
  label,
  errors,
) {
  const visited = new Set();
  const stack = [];
  stack.push({ name: rootName, path: [rootName] });
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current.name)) {
      continue;
    }
    visited.add(current.name);
    const manifest = workspaceManifests.get(current.name);
    if (!manifest) {
      errors.push(
        `${label}: ${rootName} unresolved workspace dependency ${current.name}`,
      );
      continue;
    }
    const allowed = allowedInternalDependencies[current.name];
    for (const dependency of declaredDependencies(manifest)) {
      if (!workspaceManifests.has(dependency)) {
        continue;
      }
      const nextPath = [...current.path, dependency];
      if (allowed && !allowed.has(dependency)) {
        errors.push(
          `${label}: ${rootName} forbidden transitive path ${nextPath.join(' -> ')}`,
        );
      }
      stack.push({ name: dependency, path: nextPath });
    }
  }
}

function collectFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(path));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(path);
    }
  }
  return files;
}

function checkProductionStorageBrokerBoundaries(errors) {
  const roots = [
    'packages',
    'plugins',
    'apps',
  ];
  for (const root of roots) {
    const directory = join(repositoryRoot, root);
    for (const path of collectFiles(directory)) {
      const relative = path.slice(repositoryRoot.length + 1);
      const parts = relative.split('/');
      if (
        !parts.includes('src') ||
        relative.includes('/__tests__/')
      ) {
        continue;
      }
      const source = readFileSync(path, 'utf8');
      if (
        source.includes('@ai-crew-suite/storage-postgres/broker') &&
        !relative.startsWith('apps/token-broker/src/')
      ) {
        errors.push(
          `${relative}: broker storage subpath is restricted to apps/token-broker/src`,
        );
      }
      if (
        /(?:packages\/)?storage-postgres\/src\/broker(?:\.ts)?/.test(source) &&
        !relative.startsWith('packages/storage-postgres/src/')
      ) {
        errors.push(
          `${relative}: direct storage broker source import is forbidden`,
        );
      }
      if (
        (
          relative.startsWith('plugins/platform-backend/src/') ||
          relative.startsWith('plugins/platform/src/')
        ) &&
        /@ai-crew-suite\/(?:storage-postgres\/broker|token-broker-(?:runtime|providers|kms-(?:aws|gcp|azure|testkit)))|@aws-sdk\/|@google-cloud\/|@azure\/|(?:^|['"])(?:\.\.\/)*apps\/token-broker\/src\//m.test(
          source,
        )
      ) {
        errors.push(
          `${relative}: P9 Backstage source contains a broker-private or KMS import`,
        );
      }
    }
  }
}

function checkCapabilityShimBoundary(errors) {
  const sourceRoot = join(
    repositoryRoot,
    'packages/capability-adapter/src',
  );
  const shim = join(sourceRoot, 'broker/index.ts');
  const shimText = readFileSync(shim, 'utf8');
  if (
    /\b(?:class|interface|function)\s+\w+/.test(
      shimText.replace(/\/\*[\s\S]*?\*\//g, ''),
    ) ||
    /node:crypto|credentialStore|exchangeCode|refreshCredential|token-broker-providers/.test(shimText)
  ) {
    errors.push(
      'packages/capability-adapter/src/broker/index.ts: P11 shim must contain only re-exports',
    );
  }
  for (const path of collectFiles(sourceRoot)) {
    if (path === shim) {
      continue;
    }
    const source = readFileSync(path, 'utf8');
    if (
      source.includes('@ai-crew-suite/token-broker-runtime') ||
      source.includes('@ai-crew-suite/token-broker-providers')
    ) {
      errors.push(
        `${path.slice(repositoryRoot.length + 1)}: broker runtime/provider import is limited to the exact P11 shim`,
      );
    }
  }
}

const explicitPaths = process.argv.slice(2).map(path => resolve(repositoryRoot, path));
const manifestPaths =
  explicitPaths.length > 0
    ? explicitPaths
    : defaultManifestPaths.map(path => resolve(repositoryRoot, path));
const workspaceManifests = collectWorkspaceManifests();
const errors = [];

for (const path of manifestPaths) {
  const manifest = readManifest(path);
  const label = path.slice(repositoryRoot.length + 1);
  checkExports(manifest, label, errors);
  checkManifestPolicy(manifest, label, errors);
  if (typeof manifest.name === 'string') {
    workspaceManifests.set(manifest.name, manifest);
  }

}

checkCapabilityShimBoundary(errors);
checkProductionStorageBrokerBoundaries(errors);

for (const path of manifestPaths) {
  const manifest = readManifest(path);
  if (typeof manifest.name === 'string') {
    validateTransitiveGraph(
      manifest.name,
      workspaceManifests,
      path.slice(repositoryRoot.length + 1),
      errors,
    );
  }
}

for (const error of errors) {
  console.error(`TOKEN_BROKER_PACKAGE_BOUNDARY: ${error}`);
}

if (errors.length > 0) {
  process.exitCode = 1;
} else {
  console.log(
    `TOKEN_BROKER_PACKAGE_BOUNDARY: ${manifestPaths.length} manifest(s) passed`,
  );
}
