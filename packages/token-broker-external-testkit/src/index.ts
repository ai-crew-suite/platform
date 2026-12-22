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
import { strict } from 'node:assert';
import {
  consumeSecretEnvelope,
  validateExternalBrokerBundle,
  type ExternalBrokerBundleMetadataV1,
  type ExternalBrokerBundleV1,
} from '@ai-crew-suite/token-broker-client';
import type {
  CredentialIntent,
  CredentialLease,
} from '@ai-crew-suite/workflow-core';

/** Acquisition and sovereignty conditions exercised by the shared harness. */
export type ExternalBrokerConformanceScenario =
  | 'granted'
  | 'denied'
  | 'access_lost'
  | 'redirect'
  | 'origin_drift'
  | 'account_drift'
  | 'timeout'
  | 'malformed'
  | 'oversized';

/** Observable upstream operations and prohibited fallback attempts. */
export interface ExternalBrokerCallCounters {
  readonly upstream: () => number;
  readonly unsafeFollowUp: () => number;
  readonly fallback: () => number;
}

/** Exact public-safe grant expectations used by the conformance suite. */
export interface ExternalBrokerGrantFixture {
  readonly destinationOrigin: string;
  readonly expiresAt: Date;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
  readonly tokenCanary: string;
}

/** One fresh adapter fixture for a single conformance condition. */
export interface ExternalBrokerHarness {
  readonly bundle: ExternalBrokerBundleV1;
  readonly metadata: ExternalBrokerBundleMetadataV1;
  readonly validIntent: CredentialIntent;
  readonly invalidIntents: readonly CredentialIntent[];
  readonly grant: ExternalBrokerGrantFixture;
  readonly counters: ExternalBrokerCallCounters;
  readonly run: (
    scenario: ExternalBrokerConformanceScenario,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly assertNoFallback: () => void;
  readonly protocolMismatchBundle?: object;
  readonly optionalPeerPackage?: string;
  readonly optionalPeerInstallGuidance?: string;
  readonly runWithoutOptionalPeer?: () => Promise<unknown>;
}

/** Supplies fresh adapter state and bounded upstream fixtures per test case. */
export type ExternalBrokerHarnessFactory = (
  scenario: ExternalBrokerConformanceScenario,
) => Promise<ExternalBrokerHarness>;

/** Summary returned when the reusable conformance matrix completes. */
export interface ExternalBrokerConformanceReport {
  readonly adapterName: string;
  readonly passedCases: number;
}

/** Explicit host-side result for an intentionally omitted external port. */
export interface UnsupportedExternalBrokerPortResult {
  readonly status: 'unsupported';
  readonly reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE';
}

/** Returns an unsupported host result without creating or invoking a fallback. */
export function unsupportedExternalBrokerPort(
  harness: ExternalBrokerHarness,
  port: 'binding' | 'management' | 'consent',
): UnsupportedExternalBrokerPortResult {
  const present =
    port === 'binding'
      ? harness.bundle.binding !== undefined
      : port === 'management'
        ? harness.bundle.management !== undefined
        : harness.bundle.consent !== undefined;
  strict.equal(present, false, `${port} was expected to be omitted`);
  harness.assertNoFallback();
  return {
    status: 'unsupported',
    reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isGrantedLease(
  value: unknown,
): value is Extract<CredentialLease, { readonly status: 'granted' }> {
  if (!isRecord(value) || value['status'] !== 'granted') return false;
  if (
    !isRecord(value['credential']) ||
    !(value['credential']['expiresAt'] instanceof Date) ||
    !(value['expiresAt'] instanceof Date)
  ) {
    return false;
  }
  const credential = value['credential'];
  if (
    typeof credential['referenceId'] !== 'string' ||
    typeof credential['boundOrigin'] !== 'string' ||
    typeof credential['toJSON'] !== 'function' ||
    typeof credential['toString'] !== 'function'
  ) {
    return false;
  }
  return true;
}

function assertDenied(value: unknown, reason: string): void {
  strict.ok(isRecord(value));
  strict.equal(value['status'], 'denied');
  strict.equal(value['reason'], reason);
}

function assertErrorCode(value: unknown, code: string): void {
  strict.ok(isRecord(value) || value instanceof Error);
  if (isRecord(value)) {
    strict.equal(value['code'], code);
    return;
  }
  strict.ok(value instanceof Error);
  strict.equal(value.message, code);
}

async function captureError(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
    return undefined;
  } catch (error) {
    return error;
  }
}

function abortController(): AbortController {
  return new AbortController();
}

/**
 * Runs the shared P10 conformance matrix with fresh state for every condition.
 *
 * The runner has no Vitest dependency and uses Node's assertion library only.
 */
export async function runExternalBrokerConformanceSuite(
  adapterName: string,
  factory: ExternalBrokerHarnessFactory,
): Promise<ExternalBrokerConformanceReport> {
  let passedCases = 0;

  const validHarness = await factory('granted');
  const validation = validateExternalBrokerBundle(
    validHarness.bundle,
    validHarness.metadata.externalProvider,
  );
  strict.equal(validation.status, 'valid');
  strict.equal(validHarness.bundle.protocolVersion, 1);
  strict.equal(typeof validHarness.bundle.acquire.acquire, 'function');
  strict.equal(typeof validHarness.bundle.acquire.resolve, 'function');
  passedCases += 1;

  const grant = await validHarness.run('granted', abortController().signal);
  strict.ok(isGrantedLease(grant));
  const credential = grant.credential;
  const expiresAt = grant.expiresAt;
  strict.equal(credential.boundOrigin, validHarness.grant.destinationOrigin);
  strict.equal(expiresAt.toISOString(), validHarness.grant.expiresAt.toISOString());
  strict.equal(JSON.stringify(grant).includes(validHarness.grant.tokenCanary), false);
  strict.equal(validHarness.counters.upstream(), 1);
  const destinationOrigin = credential.boundOrigin;
  strict.equal(typeof destinationOrigin, 'string');
  const projection = consumeSecretEnvelope(
    credential,
    destinationOrigin,
    secret => ({
      tokenType: secret.tokenType,
      grantedScopes: secret.grantedScopes,
    }),
  );
  strict.equal(projection.tokenType, validHarness.grant.tokenType);
  strict.deepEqual(
    projection.grantedScopes,
    validHarness.grant.grantedScopes,
  );
  passedCases += 1;

  const invalidHarness = await factory('granted');
  for (const invalidIntent of invalidHarness.invalidIntents) {
    const before = invalidHarness.counters.upstream();
    await strict.rejects(() =>
      invalidHarness.bundle.acquire.acquire(
        invalidIntent,
        abortController().signal,
      ),
    );
    strict.equal(invalidHarness.counters.upstream(), before);
  }
  passedCases += 1;

  const deniedHarness = await factory('denied');
  const denied = await deniedHarness.run('denied', abortController().signal);
  assertDenied(denied, 'connection_unavailable');
  passedCases += 1;

  const accessLostHarness = await factory('access_lost');
  const accessLost = await accessLostHarness.run(
    'access_lost',
    abortController().signal,
  );
  strict.ok(isRecord(accessLost));
  strict.equal(accessLost['status'], 'access_lost');
  strict.equal(typeof accessLost['reason'], 'string');
  passedCases += 1;

  const unsafeScenarios: readonly ExternalBrokerConformanceScenario[] = [
    'redirect',
    'origin_drift',
    'account_drift',
    'timeout',
    'malformed',
    'oversized',
  ];
  for (const scenario of unsafeScenarios) {
    const harness = await factory(scenario);
    await captureError(harness.run(scenario, abortController().signal));
    strict.equal(harness.counters.unsafeFollowUp(), 0);
    harness.assertNoFallback();
    passedCases += 1;
  }

  const abortHarness = await factory('timeout');
  const abortedController = abortController();
  abortedController.abort();
  const abortError = await captureError(
    abortHarness.run('timeout', abortedController.signal),
  );
  assertErrorCode(abortError, 'TOKEN_BROKER_REQUEST_ABORTED');
  const timeoutHarness = await factory('timeout');
  const timeoutError = await captureError(
    timeoutHarness.run('timeout', abortController().signal),
  );
  strict.notEqual(timeoutError, undefined);
  strict.notEqual(timeoutError, abortError);
  passedCases += 1;

  if (validHarness.protocolMismatchBundle) {
    const mismatch = validateExternalBrokerBundle(
      validHarness.protocolMismatchBundle,
      validHarness.metadata.externalProvider,
    );
    strict.equal(mismatch.status, 'invalid');
    if (mismatch.status === 'invalid') {
      strict.equal(
        mismatch.code,
        'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH',
      );
    }
    passedCases += 1;
  }

  const optionalPorts: readonly ('binding' | 'management' | 'consent')[] = [
    'binding',
    'management',
    'consent',
  ];
  for (const port of optionalPorts) {
    const present =
      port === 'binding'
        ? validHarness.bundle.binding !== undefined
        : port === 'management'
          ? validHarness.bundle.management !== undefined
          : validHarness.bundle.consent !== undefined;
    if (!present) {
      strict.deepEqual(unsupportedExternalBrokerPort(validHarness, port), {
        status: 'unsupported',
        reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE',
      });
    }
    passedCases += 1;
  }

  if (
    validHarness.runWithoutOptionalPeer &&
    validHarness.optionalPeerPackage &&
    validHarness.optionalPeerInstallGuidance
  ) {
    const missingPeer = await captureError(
      validHarness.runWithoutOptionalPeer(),
    );
    strict.ok(isRecord(missingPeer));
    strict.equal(
      missingPeer['code'],
      'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING',
    );
    strict.equal(missingPeer['missingPeerPackage'], validHarness.optionalPeerPackage);
    strict.equal(
      missingPeer['installGuidance'],
      validHarness.optionalPeerInstallGuidance,
    );
    passedCases += 1;
  }

  const diagnostic = validation.status === 'valid'
    ? JSON.stringify(validation.diagnostic)
    : JSON.stringify(validation);
  for (const forbidden of [
    validHarness.grant.tokenCanary,
    'authorization: bearer',
    'secret/',
    'arn:aws',
    'workload-credential',
  ]) {
    strict.equal(diagnostic.toLowerCase().includes(forbidden.toLowerCase()), false);
  }
  validHarness.assertNoFallback();
  passedCases += 1;

  return Object.freeze({ adapterName, passedCases });
}
