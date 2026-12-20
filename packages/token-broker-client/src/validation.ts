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
import type {
  ConnectionStatus,
  PrincipalRef,
  TenantRef,
} from '@ai-crew-suite/workflow-core';
import { createTenantRef } from '@ai-crew-suite/workflow-core';

export type UnknownRecord = Readonly<Record<string, unknown>>;

const encoder = new TextEncoder();

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function exactRecord(
  value: unknown,
  keys: readonly string[],
): UnknownRecord | undefined {
  if (!isRecord(value)) return undefined;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => typeof key !== 'string')) return undefined;
  const stringKeys = ownKeys.filter(
    (key): key is string => typeof key === 'string',
  );
  const sortedActual = [...stringKeys].sort();
  const sortedExpected = [...keys].sort();
  if (
    sortedActual.length !== sortedExpected.length ||
    sortedActual.some((key, index) => key !== sortedExpected[index])
  ) {
    return undefined;
  }
  return value;
}

export function exactObjectKeys(
  value: UnknownRecord,
  keys: readonly string[],
): boolean {
  return exactRecord(value, keys) !== undefined;
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function booleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function integerValue(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value)
    ? value
    : undefined;
}

export function unknownArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function stringArray(value: unknown): readonly string[] | undefined {
  const array = unknownArray(value);
  if (!array) return undefined;
  const result: string[] = [];
  for (const entry of array) {
    if (typeof entry !== 'string') return undefined;
    result.push(entry);
  }
  return Object.freeze(result);
}

export function utf8Length(value: string): number {
  return encoder.encode(value).byteLength;
}

export function hasControlCharacter(value: string): boolean {
  return /[\u0000-\u001f\u007f]/u.test(value);
}

export function canonicalDate(value: string): Date | undefined {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  if (parsed.toISOString() !== value) return undefined;
  return new Date(parsed.getTime());
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]';
}

export function parseSafeHttpUrl(
  input: string,
  allowLoopbackHttp: boolean,
  requireOrigin = false,
): URL | undefined {
  if (typeof input !== 'string' || input.trim() !== input || input.includes('@')) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return undefined;
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.hash.length > 0
  ) {
    return undefined;
  }
  if (
    parsed.protocol === 'http:' &&
    (!allowLoopbackHttp || !isLoopbackHost(parsed.hostname))
  ) {
    return undefined;
  }
  if (requireOrigin) {
    const accepted = input === parsed.origin ||
      input === `${parsed.origin}/`;
    if (
      !accepted ||
      parsed.pathname !== '/' ||
      parsed.search.length > 0
    ) {
      return undefined;
    }
  }
  return parsed;
}

export function principalFromUnknown(value: unknown): PrincipalRef | undefined {
  const record = isRecord(value) ? value : undefined;
  if (!record) return undefined;
  if (record['kind'] === 'user' && exactObjectKeys(record, ['kind', 'entityRef'])) {
    const entityRef = stringValue(record['entityRef']);
    if (!entityRef?.trim()) return undefined;
    return { kind: 'user', entityRef };
  }
  if (
    record['kind'] === 'service' &&
    exactObjectKeys(record, ['kind', 'servicePrincipalId'])
  ) {
    const servicePrincipalId = stringValue(record['servicePrincipalId']);
    if (!servicePrincipalId?.trim()) return undefined;
    return { kind: 'service', servicePrincipalId };
  }
  return undefined;
}

export function samePrincipal(
  left: PrincipalRef,
  right: PrincipalRef,
): boolean {
  if (left.kind === 'user') {
    return right.kind === 'user' && left.entityRef === right.entityRef;
  }
  return right.kind === 'service' &&
    left.servicePrincipalId === right.servicePrincipalId;
}

export function isConnectionStatus(value: unknown): value is ConnectionStatus {
  return value === 'connected' ||
    value === 'insufficient_permission' ||
    value === 'expired' ||
    value === 'revoked' ||
    value === 'reconnect_required';
}

export function tenantValue(value: unknown): TenantRef | undefined {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return createTenantRef(value);
}
