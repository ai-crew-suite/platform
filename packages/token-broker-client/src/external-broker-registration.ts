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
import type { ExternalBrokerBundleV1 } from './contracts.js';
import { exactRecord, isRecord } from './validation.js';

/** Public, secret-free assumptions made by an external adapter's workload identity. */
export interface ExternalBrokerWorkloadIdentityV1 {
  readonly kind: string;
  readonly assumptions: string;
}

/** Frozen sidecar identity and capability metadata for an external bundle. */
export interface ExternalBrokerBundleMetadataV1 {
  readonly externalProvider: string;
  readonly implementationPackage: string;
  readonly implementationVersion: string;
  readonly protocolVersion: 1;
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly consent: 'configured' | 'unsupported';
  readonly optionalCapabilities: {
    readonly binding: boolean;
    readonly management: boolean;
    readonly consent: boolean;
  };
}

/** Stable classifications emitted while registering external adapters. */
export type ExternalBrokerDiagnosticCode =
  | 'EXTERNAL_ADAPTER_READY'
  | 'EXTERNAL_ADAPTER_METADATA_MISSING'
  | 'EXTERNAL_ADAPTER_BUNDLE_SHAPE_INVALID'
  | 'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH'
  | 'EXTERNAL_ADAPTER_PROVIDER_MISMATCH'
  | 'EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING'
  | 'EXTERNAL_BROKER_FALLBACK_PROHIBITED';

/** Secret-free, closed startup diagnostic safe to log or serialize. */
export interface ExternalBrokerStartupDiagnosticV1 {
  readonly code: ExternalBrokerDiagnosticCode;
  readonly mode: 'external-broker';
  readonly externalProvider: string;
  readonly implementationPackage: string;
  readonly implementationVersion: string;
  readonly protocolCompatibility: 'compatible' | 'mismatch' | 'unknown';
  readonly workloadIdentity: ExternalBrokerWorkloadIdentityV1;
  readonly consent: 'configured' | 'unsupported' | 'unknown';
  readonly fallbackState: 'disabled';
  readonly optionalCapabilities: {
    readonly binding: boolean;
    readonly management: boolean;
    readonly consent: boolean;
  };
  readonly missingPeerPackage?: string;
  readonly installGuidance?: string;
}

/** Closed result returned when looking up bundle sidecar metadata. */
export type ExternalBrokerBundleMetadataResultV1 =
  | {
      readonly status: 'registered';
      readonly metadata: ExternalBrokerBundleMetadataV1;
    }
  | {
      readonly status: 'unregistered';
      readonly code: 'EXTERNAL_ADAPTER_METADATA_MISSING';
      readonly diagnostic: ExternalBrokerStartupDiagnosticV1;
    };

/** Closed result returned after validating an external bundle at startup. */
export type ExternalBrokerBundleValidationResultV1 =
  | {
      readonly status: 'valid';
      readonly metadata: ExternalBrokerBundleMetadataV1;
      readonly diagnostic: ExternalBrokerStartupDiagnosticV1;
    }
  | {
      readonly status: 'invalid';
      readonly code: Exclude<
        ExternalBrokerDiagnosticCode,
        'EXTERNAL_ADAPTER_READY'
      >;
      readonly diagnostic: ExternalBrokerStartupDiagnosticV1;
    };

const registeredMetadata =
  new WeakMap<object, ExternalBrokerBundleMetadataV1>();
const UNKNOWN_IDENTITY: ExternalBrokerWorkloadIdentityV1 = Object.freeze({
  kind: 'unknown',
  assumptions: 'No registered adapter metadata is available.',
});
const OPTIONAL_KEYS = ['binding', 'management', 'consent'];
const METADATA_KEYS = [
  'externalProvider',
  'implementationPackage',
  'implementationVersion',
  'protocolVersion',
  'workloadIdentity',
  'consent',
  'optionalCapabilities',
];
const BUNDLE_REQUIRED_KEYS = ['protocolVersion', 'acquire'];
function boundedString(value: unknown, maximum: number): string | undefined {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximum
    ? value
    : undefined;
}

function diagnostic(
  code: ExternalBrokerDiagnosticCode,
  values: {
    readonly externalProvider?: string;
    readonly implementationPackage?: string;
    readonly implementationVersion?: string;
    readonly protocolCompatibility?: 'compatible' | 'mismatch' | 'unknown';
    readonly workloadIdentity?: ExternalBrokerWorkloadIdentityV1;
    readonly consent?: 'configured' | 'unsupported' | 'unknown';
    readonly optionalCapabilities?: {
      readonly binding: boolean;
      readonly management: boolean;
      readonly consent: boolean;
    };
    readonly missingPeerPackage?: string;
    readonly installGuidance?: string;
  } = {},
): ExternalBrokerStartupDiagnosticV1 {
  const base = {
    code,
    mode: 'external-broker',
    externalProvider: values.externalProvider ?? 'unregistered',
    implementationPackage: values.implementationPackage ?? 'unregistered',
    implementationVersion: values.implementationVersion ?? 'unknown',
    protocolCompatibility: values.protocolCompatibility ?? 'unknown',
    workloadIdentity: values.workloadIdentity ?? UNKNOWN_IDENTITY,
    consent: values.consent ?? 'unknown',
    fallbackState: 'disabled',
    optionalCapabilities: values.optionalCapabilities ?? Object.freeze({
      binding: false,
      management: false,
      consent: false,
    }),
  } satisfies Omit<
    ExternalBrokerStartupDiagnosticV1,
    'missingPeerPackage' | 'installGuidance'
  >;
  return Object.freeze({
    ...base,
    ...(values.missingPeerPackage === undefined
      ? {}
      : { missingPeerPackage: values.missingPeerPackage }),
    ...(values.installGuidance === undefined
      ? {}
      : { installGuidance: values.installGuidance }),
  });
}

function diagnosticFromMetadata(
  code: ExternalBrokerDiagnosticCode,
  metadata: ExternalBrokerBundleMetadataV1,
): ExternalBrokerStartupDiagnosticV1 {
  return diagnostic(code, {
    ...metadata,
    protocolCompatibility:
      metadata.protocolVersion === 1 ? 'compatible' : 'mismatch',
  });
}

function freezeMetadata(
  metadata: ExternalBrokerBundleMetadataV1,
): ExternalBrokerBundleMetadataV1 {
  const record = exactRecord(metadata, METADATA_KEYS);
  if (!record) throw new TypeError('External broker metadata must be closed');
  const externalProvider = boundedString(record['externalProvider'], 128);
  const implementationPackage =
    boundedString(record['implementationPackage'], 256);
  const implementationVersion =
    boundedString(record['implementationVersion'], 128);
  const identity = exactRecord(record['workloadIdentity'], [
    'kind',
    'assumptions',
  ]);
  const kind = identity
    ? boundedString(identity['kind'], 128)
    : undefined;
  const assumptions = identity
    ? boundedString(identity['assumptions'], 2_048)
    : undefined;
  const capabilities = exactRecord(record['optionalCapabilities'], OPTIONAL_KEYS);
  const consent = record['consent'];
  if (
    externalProvider === undefined ||
    implementationPackage === undefined ||
    implementationVersion === undefined ||
    kind === undefined ||
    assumptions === undefined ||
    !capabilities ||
    typeof capabilities['binding'] !== 'boolean' ||
    typeof capabilities['management'] !== 'boolean' ||
    typeof capabilities['consent'] !== 'boolean' ||
    (consent !== 'configured' && consent !== 'unsupported')
  ) {
    throw new TypeError('External broker metadata has an invalid shape');
  }
  return Object.freeze({
    externalProvider,
    implementationPackage,
    implementationVersion,
    protocolVersion: metadata.protocolVersion,
    workloadIdentity: Object.freeze({ kind, assumptions }),
    consent,
    optionalCapabilities: Object.freeze({
      binding: capabilities['binding'],
      management: capabilities['management'],
      consent: capabilities['consent'],
    }),
  });
}

function exactPort(
  value: unknown,
  methods: readonly string[],
): boolean {
  const record = isRecord(value) ? value : undefined;
  return record !== undefined &&
    methods.every(method => typeof record[method] === 'function');
}

function bundleShapeIsValid(value: unknown): boolean {
  const record = isRecord(value) ? value : undefined;
  if (!record) return false;
  const ownKeys = Reflect.ownKeys(record);
  if (ownKeys.some(key => typeof key !== 'string')) return false;
  const keys = ownKeys.filter((key): key is string => typeof key === 'string');
  if (
    keys.some(key => !BUNDLE_REQUIRED_KEYS.includes(key) && !OPTIONAL_KEYS.includes(key))
  ) {
    return false;
  }
  if (
    !BUNDLE_REQUIRED_KEYS.every(key => Object.hasOwn(record, key)) ||
    !exactPort(record['acquire'], ['acquire', 'resolve'])
  ) {
    return false;
  }
  return (
    (record['binding'] === undefined ||
      exactPort(record['binding'], ['lookupConnection', 'verifyReauth'])) &&
    (record['management'] === undefined ||
      exactPort(record['management'], ['listConnections', 'revokeConnection'])) &&
    (record['consent'] === undefined ||
      exactPort(record['consent'], ['createAuthorizationUrl']))
  );
}

function invalidResult(
  code: Exclude<ExternalBrokerDiagnosticCode, 'EXTERNAL_ADAPTER_READY'>,
  values: Parameters<typeof diagnostic>[1],
): ExternalBrokerBundleValidationResultV1 {
  return {
    status: 'invalid',
    code,
    diagnostic: diagnostic(code, values),
  };
}

/**
 * Associates immutable, public-safe adapter metadata with one bundle.
 *
 * The original bundle is returned without enumerable augmentation or mutation.
 */
export function registerExternalBrokerBundle<T extends ExternalBrokerBundleV1>(
  bundle: T,
  metadata: ExternalBrokerBundleMetadataV1,
): T {
  if (!isRecord(bundle)) {
    throw new TypeError('External broker bundle must be an object');
  }
  registeredMetadata.set(bundle, freezeMetadata(metadata));
  return bundle;
}

/** Looks up only WeakMap-held metadata for one registered bundle. */
export function externalBrokerBundleMetadata(
  bundle: object,
): ExternalBrokerBundleMetadataResultV1 {
  const metadata = registeredMetadata.get(bundle);
  if (!metadata) {
    return {
      status: 'unregistered',
      code: 'EXTERNAL_ADAPTER_METADATA_MISSING',
      diagnostic: diagnostic('EXTERNAL_ADAPTER_METADATA_MISSING'),
    };
  }
  return { status: 'registered', metadata };
}

/**
 * Validates the exact P10 bundle shape and its registered identity at startup.
 *
 * Validation never calls a port, mutates the bundle, or enables a fallback.
 */
export function validateExternalBrokerBundle(
  bundle: object,
  expectedExternalProvider: string,
): ExternalBrokerBundleValidationResultV1 {
  const record = isRecord(bundle) ? bundle : undefined;
  const metadataResult = externalBrokerBundleMetadata(bundle);
  if (metadataResult.status === 'unregistered') {
    return {
      status: 'invalid',
      code: metadataResult.code,
      diagnostic: metadataResult.diagnostic,
    };
  }
  const metadata = metadataResult.metadata;
  const protocolVersion =
    record === undefined ? undefined : record['protocolVersion'];
  if (protocolVersion !== 1 || metadata.protocolVersion !== 1) {
    return invalidResult(
      'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH',
      {
        ...metadata,
        protocolCompatibility: 'mismatch',
      },
    );
  }
  if (!bundleShapeIsValid(bundle)) {
    return invalidResult(
      'EXTERNAL_ADAPTER_BUNDLE_SHAPE_INVALID',
      metadata,
    );
  }
  if (metadata.externalProvider !== expectedExternalProvider) {
    return invalidResult(
      'EXTERNAL_ADAPTER_PROVIDER_MISMATCH',
      metadata,
    );
  }
  if (
    record !== undefined &&
    (metadata.optionalCapabilities.binding !==
      (record['binding'] !== undefined) ||
      metadata.optionalCapabilities.management !==
        (record['management'] !== undefined) ||
      metadata.optionalCapabilities.consent !==
        (record['consent'] !== undefined) ||
      metadata.consent !==
        (record['consent'] === undefined ? 'unsupported' : 'configured'))
  ) {
    return invalidResult(
      'EXTERNAL_ADAPTER_BUNDLE_SHAPE_INVALID',
      metadata,
    );
  }
  return {
    status: 'valid',
    metadata,
    diagnostic: diagnosticFromMetadata('EXTERNAL_ADAPTER_READY', metadata),
  };
}
