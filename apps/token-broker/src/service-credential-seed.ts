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
import { readFile, lstat } from 'node:fs/promises';
import { createTenantRef, type TenantRef } from '@ai-crew-suite/workflow-core';
import {
  upsertServiceCredential,
  type ServiceCredentialDependencies,
  type ServiceCredentialResult,
} from './service-credential.js';

const maximumManifestBytes = 64 * 1024;
const maximumSecretBytes = 16 * 1024;

/** Closed environment or file reference for one non-inline startup secret. */
export type ServiceCredentialSecretReference =
  | {
      readonly kind: 'environment';
      readonly name: string;
    }
  | {
      readonly kind: 'file';
      readonly path: string;
    };

/** One bounded startup service-credential operation. */
export interface ServiceCredentialSeedEntry {
  readonly tenantRef: TenantRef;
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
  readonly secretRef: ServiceCredentialSecretReference;
  readonly expectedGeneration?: number;
}

/** Frozen duplicate-free seed manifest. */
export interface ServiceCredentialSeedManifest {
  readonly entries: readonly ServiceCredentialSeedEntry[];
}

function record(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function canonicalText(value: unknown, maximum = 2_048): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    return undefined;
  }
  return value;
}

function parseSecretRef(value: unknown): ServiceCredentialSecretReference {
  if (!record(value) || !exactKeys(value, ['kind', 'name', 'path'])) {
    throw new TypeError('Service credential seed reference is invalid');
  }
  if (
    value['kind'] === 'environment' &&
    Object.keys(value).length === 2
  ) {
    const name = canonicalText(value['name'], 256);
    if (name === undefined || !/^[A-Z][A-Z0-9_]*$/u.test(name)) {
      throw new TypeError('Service credential seed environment reference is invalid');
    }
    return Object.freeze({ kind: 'environment', name });
  }
  if (value['kind'] === 'file' && Object.keys(value).length === 2) {
    const path = canonicalText(value['path'], 4_096);
    if (path === undefined) {
      throw new TypeError('Service credential seed file reference is invalid');
    }
    return Object.freeze({ kind: 'file', path });
  }
  throw new TypeError('Service credential seed reference is invalid');
}

function parseEntry(value: unknown): ServiceCredentialSeedEntry {
  if (
    !record(value) ||
    !exactKeys(value, [
      'tenantRef',
      'principalId',
      'providerInstanceId',
      'destinationOrigin',
      'requiredScopes',
      'secretRef',
      'expectedGeneration',
    ])
  ) {
    throw new TypeError('Service credential seed entry is invalid');
  }
  const tenantValue = canonicalText(value['tenantRef'], 256);
  const principalId = canonicalText(value['principalId'], 512);
  const providerInstanceId = canonicalText(value['providerInstanceId'], 256);
  const destinationOrigin = canonicalText(value['destinationOrigin']);
  const scopes = value['requiredScopes'];
  if (
    tenantValue === undefined ||
    principalId === undefined ||
    providerInstanceId === undefined ||
    destinationOrigin === undefined ||
    !Array.isArray(scopes) ||
    scopes.length < 1 ||
    !scopes.every(scope => canonicalText(scope, 512) !== undefined)
  ) {
    throw new TypeError('Service credential seed entry is invalid');
  }
  let tenantRef: TenantRef;
  try {
    tenantRef = createTenantRef(tenantValue);
  } catch {
    throw new TypeError('Service credential seed entry is invalid');
  }
  const expectedGeneration = value['expectedGeneration'];
  if (
    expectedGeneration !== undefined &&
    (
      typeof expectedGeneration !== 'number' ||
      !Number.isSafeInteger(expectedGeneration) ||
      expectedGeneration < 0
    )
  ) {
    throw new TypeError('Service credential seed generation is invalid');
  }
  return Object.freeze({
    tenantRef,
    principalId,
    providerInstanceId,
    destinationOrigin,
    requiredScopes: Object.freeze(scopes.map(String)),
    secretRef: parseSecretRef(value['secretRef']),
    ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
  });
}

async function regularFileBytes(
  path: string,
  maximumBytes: number,
): Promise<Buffer> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new TypeError('Service credential seed path must be a regular file');
  }
  if (stat.size > maximumBytes || stat.size < 1) {
    throw new TypeError('Service credential seed file size is invalid');
  }
  const bytes = await readFile(path);
  if (bytes.byteLength > maximumBytes || bytes.byteLength < 1) {
    bytes.fill(0);
    throw new TypeError('Service credential seed file size is invalid');
  }
  return bytes;
}

function decodeUtf8(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    bytes.fill(0);
    throw new TypeError('Service credential seed text encoding is invalid');
  }
}

async function validateSecretReference(
  reference: ServiceCredentialSecretReference,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (reference.kind === 'environment') {
    const value = environment[reference.name];
    if (value === undefined || value.length === 0) {
      throw new TypeError('Service credential seed environment secret is missing');
    }
    return;
  }
  const bytes = await regularFileBytes(reference.path, maximumSecretBytes);
  decodeUtf8(bytes);
  bytes.fill(0);
}

/** Reads and validates one bounded startup manifest and all secret references. */
export async function loadServiceCredentialSeedManifest(
  path: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<ServiceCredentialSeedManifest> {
  const bytes = await regularFileBytes(path, maximumManifestBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeUtf8(bytes));
  } catch {
    bytes.fill(0);
    throw new TypeError('Service credential seed manifest is invalid');
  } finally {
    if (parsed !== undefined) bytes.fill(0);
  }
  if (
    !record(parsed) ||
    !exactKeys(parsed, ['entries']) ||
    !Array.isArray(parsed['entries']) ||
    parsed['entries'].length < 1 ||
    parsed['entries'].length > 1_000
  ) {
    throw new TypeError('Service credential seed manifest is invalid');
  }
  const entries = parsed['entries'].map(parseEntry);
  const identities = new Set<string>();
  for (const entry of entries) {
    const identity = `${entry.tenantRef}\u0000${entry.principalId}\u0000${entry.providerInstanceId}`;
    if (identities.has(identity)) {
      throw new TypeError('Service credential seed identity is duplicated');
    }
    identities.add(identity);
    await validateSecretReference(entry.secretRef, environment);
  }
  return Object.freeze({ entries: Object.freeze(entries) });
}

/** Runs each seed entry through the same orchestration as live rotation. */
export async function runServiceCredentialSeed(
  manifest: ServiceCredentialSeedManifest,
  dependencies: ServiceCredentialDependencies,
  signal: AbortSignal,
): Promise<readonly ServiceCredentialResult[]> {
  const results: ServiceCredentialResult[] = [];
  for (const entry of manifest.entries) {
    if (signal.aborted) {
      throw new DOMException('Operation aborted', 'AbortError');
    }
    results.push(await upsertServiceCredential({
      tenantRef: entry.tenantRef,
      principal: {
        kind: 'service',
        servicePrincipalId: entry.principalId,
      },
      providerInstanceId: entry.providerInstanceId,
      destinationOrigin: entry.destinationOrigin,
      requiredScopes: entry.requiredScopes,
      ...(entry.expectedGeneration === undefined
        ? {}
        : { expectedGeneration: entry.expectedGeneration }),
    }, dependencies, signal));
  }
  return Object.freeze(results);
}
