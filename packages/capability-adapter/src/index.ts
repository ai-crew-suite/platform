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
import { randomUUID } from 'node:crypto';
import type {
  CapabilityDescriptor,
  CapabilityInvocationIntent,
  CapabilityReceipt,
  CredentialIntent,
  CredentialLease,
  StagedCapabilityPreview,
  SecretEnvelope,
  TokenBroker,
  RunStore,
  RunRecord,
  TenantRef,
  PrincipalRef,
  JsonSchema,
} from '@ai-crew-suite/workflow-core';
import {
  assertCredentialFreePayload,
  assertValidCredentialIntent,
  canonicalJsonStringify,
  PlatformError,
  sha256Hex,
  standingKind,
} from '@ai-crew-suite/workflow-core';

export * from './broker-client.js';
export * from './capability-response-cache.js';
export * from './gitops-trust.js';
export * from './safe-execution.js';

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value;
  }

  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

const MAX_CAPABILITY_ARGUMENT_BYTES = 256 * 1024;
const MAX_CAPABILITY_ARGUMENT_NODES = 10_000;
const MAX_CAPABILITY_ARGUMENT_DEPTH = 32;

function validateJsonSchema(
  schema: JsonSchema,
  value: unknown,
  path: string,
  diagnostics: string[],
): void {
  const actualType = value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number' && Number.isInteger(value)
        ? 'integer'
        : typeof value;
  const declaredTypes = schema.type === undefined
    ? []
    : typeof schema.type === 'string'
      ? [schema.type]
      : schema.type;
  if (
    declaredTypes.length > 0 &&
    !declaredTypes.includes(actualType) &&
    !(actualType === 'integer' && declaredTypes.includes('number'))
  ) {
    diagnostics.push(path);
    return;
  }
  if (schema.const !== undefined &&
      canonicalJsonStringify(schema.const) !== canonicalJsonStringify(value)) {
    diagnostics.push(path);
  }
  if (schema.enum !== undefined &&
      !schema.enum.some(candidate =>
        canonicalJsonStringify(candidate) === canonicalJsonStringify(value),
      )) {
    diagnostics.push(path);
  }
  if (typeof value === 'string') {
    const minLength = schema['minLength'];
    const maxLength = schema['maxLength'];
    const pattern = schema['pattern'];
    if (
      (typeof minLength === 'number' && value.length < minLength) ||
      (typeof maxLength === 'number' && value.length > maxLength) ||
      (typeof pattern === 'string' && !new RegExp(pattern).test(value))
    ) {
      diagnostics.push(path);
    }
  }
  if (typeof value === 'number') {
    const minimum = schema['minimum'];
    const maximum = schema['maximum'];
    if (
      (typeof minimum === 'number' && value < minimum) ||
      (typeof maximum === 'number' && value > maximum)
    ) {
      diagnostics.push(path);
    }
  }
  if (Array.isArray(value)) {
    const minItems = schema['minItems'];
    const maxItems = schema['maxItems'];
    if (
      (typeof minItems === 'number' && value.length < minItems) ||
      (typeof maxItems === 'number' && value.length > maxItems)
    ) {
      diagnostics.push(path);
    }
    if (schema.items) {
      value.forEach((item, index) =>
        validateJsonSchema(schema.items!, item, `${path}/${index}`, diagnostics),
      );
    }
    return;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return;
  }
  const properties = schema.properties ?? {};
  const required = schema.required ?? [];
  for (const requiredProperty of required) {
    if (!Object.hasOwn(value, requiredProperty)) {
      diagnostics.push(`${path}/${requiredProperty}`);
    }
  }
  for (const [key, child] of Object.entries(value)) {
    const childSchema = properties[key];
    if (childSchema) {
      validateJsonSchema(childSchema, child, `${path}/${key}`, diagnostics);
    } else if (schema.additionalProperties === false) {
      diagnostics.push(`${path}/${key}`);
    } else if (
      typeof schema.additionalProperties === 'object' &&
      schema.additionalProperties !== null &&
      !Array.isArray(schema.additionalProperties)
    ) {
      validateJsonSchema(
        schema.additionalProperties,
        child,
        `${path}/${key}`,
        diagnostics,
      );
    }
  }
}

function validateCapabilityArguments(descriptor: CapabilityDescriptor, args: unknown): string {
  const canonical = canonicalJsonStringify(args);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_CAPABILITY_ARGUMENT_BYTES) {
    throw new TypeError('CAPABILITY_ARGUMENTS_TOO_LARGE');
  }
  const stack: Array<{ readonly value: unknown; readonly depth: number }> = [
    { value: args, depth: 0 },
  ];
  let nodeCount = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    nodeCount += 1;
    if (
      nodeCount > MAX_CAPABILITY_ARGUMENT_NODES ||
      current.depth > MAX_CAPABILITY_ARGUMENT_DEPTH
    ) {
      throw new TypeError('CAPABILITY_ARGUMENTS_TOO_COMPLEX');
    }
    if (typeof current.value === 'object' && current.value !== null) {
      for (const child of Object.values(current.value)) {
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
  const diagnostics: string[] = [];
  validateJsonSchema(descriptor.inputSchema, args, '', diagnostics);
  if (diagnostics.length > 0) {
    throw new TypeError(`CAPABILITY_ARGUMENT_SCHEMA_INVALID:${diagnostics.slice(0, 20).join(',')}`);
  }
  return canonical;
}

function samePrincipal(left: PrincipalRef, right: PrincipalRef): boolean {
  return left.kind === right.kind &&
    (left.kind === 'user'
      ? right.kind === 'user' && left.entityRef === right.entityRef
      : right.kind === 'service' && left.servicePrincipalId === right.servicePrincipalId);
}

/** Evaluated by the central-first, deny-wins policy cascade at every stage. */
export interface CapabilityPolicyLayer {
  readonly evaluate: (context: CapabilityPolicyContext) => Promise<boolean>;
}

/** Exact context available to each live policy layer. */
export interface CapabilityPolicyContext {
  readonly action: 'stage' | 'invoke' | 'commit';
  readonly descriptor: CapabilityDescriptor;
  readonly intent: CapabilityInvocationIntent;
  readonly args: unknown;
}

/** Live controls required to authorize a gateway operation. */
export interface CapabilityGatewayOptions {
  readonly centralPolicy: CapabilityPolicyLayer;
  readonly narrowingPolicies?: readonly CapabilityPolicyLayer[];
  readonly isKilled: (
    tenantRef: TenantRef,
    capabilityId: string,
  ) => Promise<boolean>;
  readonly resolveOrigin?: (
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ) => string;
  readonly readBaseline?: (
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ) => Promise<string | undefined>;
  readonly verifyApproval?: (
    intent: CapabilityInvocationIntent,
    approvalDigest: string,
    expectedPayloadDigest: string,
  ) => Promise<boolean>;
  readonly singleShotWrites?: ReadonlySet<string>;
  readonly now?: () => number;
  readonly stageTtlMs?: number;
  readonly effectLedgerStore?: EffectLedgerStore;
  readonly tokenBroker?: TokenBroker;
  readonly resolveDriverKind?: (
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ) => CapabilityDriverKind;
  readonly resolveCredentialIntent?: (
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
    destinationOrigin: string,
  ) => CredentialIntent;
  readonly authenticatedHttpInvoker?: AuthenticatedHttpCapabilityInvoker;
  readonly operationAbortSignal?: (
    intent: CapabilityInvocationIntent,
  ) => AbortSignal;
}

/** Worker-local execution mechanism selected from frozen boot configuration. */
export type CapabilityDriverKind = 'http' | 'subprocess' | 'in-process';

/** Authenticated HTTP driver boundary that receives no raw token projection. */
export type AuthenticatedHttpCapabilityInvoker = (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
  context: {
    readonly origin: string;
    readonly credential: SecretEnvelope;
    readonly signal: AbortSignal;
  },
) => Promise<unknown>;

/** Closed credential denial reasons exposed at the capability boundary. */
export type CapabilityCredentialDenialReason =
  | 'connection_unavailable'
  | 'tenant_mismatch'
  | 'binding_mismatch'
  | 'standing_not_permitted'
  | 'destination_not_bound';

/** Sanitized capability denial that carries no broker or provider detail. */
export class CapabilityCredentialDeniedError extends Error {
  public readonly code = 'CAPABILITY_CREDENTIAL_DENIED';

  public constructor(
    public readonly reason: CapabilityCredentialDenialReason,
  ) {
    super('CAPABILITY_CREDENTIAL_DENIED');
    this.name = 'CapabilityCredentialDeniedError';
  }
}

/** Durable external-effect outcome contract used across worker replicas. */
export interface EffectLedgerStore {
  get(input: {
    readonly tenantId: string;
    readonly logicalRunId: string;
    readonly operationKey: string;
  }): Promise<{
    readonly status: 'pending' | 'committed' | 'effect_outcome_unknown' | 'failed';
    readonly payloadDigest: string;
    readonly receiptId?: string;
    readonly outcome: unknown;
    readonly attempt: number;
    readonly version: number;
  } | undefined>;
  settle(input: {
    readonly tenantId: string;
    readonly logicalRunId: string;
    readonly operationKey: string;
    readonly status: 'pending' | 'committed' | 'effect_outcome_unknown' | 'failed';
    readonly payloadDigest: string;
    readonly receiptId?: string;
    readonly outcome: unknown;
    readonly attempt: number;
    readonly version: number;
    readonly expectedVersion: number;
  }): Promise<'ok' | 'conflict'>;
}

interface StagedOperation {
  readonly stage: StagedCapabilityPreview;
  readonly descriptor: CapabilityDescriptor;
  readonly args: unknown;
  readonly origin: string;
  readonly baselineToken?: string;
  readonly actionDigest: string;
  readonly expiresAtMs: number;
}

/** Stable, caller-safe error code for uncertain external writes. */
export class CapabilityEffectOutcomeUnknownError extends Error {
  public readonly code = 'EFFECT_OUTCOME_UNKNOWN';

  public constructor() {
    super('External write outcome is unknown; reconcile before retrying');
    this.name = 'CapabilityEffectOutcomeUnknownError';
  }
}

/** Frozen boot-time capability registry. */
export class CapabilityRegistry {
  private readonly descriptors: ReadonlyMap<string, CapabilityDescriptor>;
  public readonly catalogDigest: string;

  private constructor(descriptors: readonly CapabilityDescriptor[]) {
    const duplicate = descriptors.find((entry, index) =>
      descriptors.slice(0, index).some(candidate => candidate.capabilityId === entry.capabilityId),
    );
    if (duplicate) {
      throw new Error(`Duplicate capabilityId: ${duplicate.capabilityId}`);
    }
    const frozen = descriptors
      .map(entry => deepFreeze(structuredClone(entry)))
      .sort((left, right) => left.capabilityId.localeCompare(right.capabilityId));
    const map = new Map(frozen.map(entry => [entry.capabilityId, entry]));
    this.descriptors = Object.freeze(map);
    this.catalogDigest = `sha256:${sha256Hex(canonicalJsonStringify(frozen))}`;
  }

  /** Builds and freezes a registry after validating all boot descriptors. */
  public static boot(descriptors: readonly CapabilityDescriptor[]): CapabilityRegistry {
    if (descriptors.length === 0) {
      throw new TypeError('CapabilityRegistry must contain at least one capability');
    }
    return new CapabilityRegistry(descriptors);
  }

  /** Resolves an exact capability descriptor. */
  public get(capabilityId: string): CapabilityDescriptor | undefined {
    return this.descriptors.get(capabilityId);
  }

  /** Returns a stable read-only descriptor list. */
  public list(): readonly CapabilityDescriptor[] {
    return Object.freeze(Array.from(this.descriptors.values()));
  }
}

/** Destination origin metadata for one capability invocation. */
export interface CapabilityDestination {
  readonly origin: string;
  readonly providerInstanceId?: string;
  readonly connectionId?: string;
}

/** Verified run binding lookup used by the gateway and broker. */
export interface RunBindingStore {
  findRun?(tenantRef: TenantRef, runId: string): Promise<RunRecord | undefined>;
  findAdmission?(key: {
    readonly tenantRef: string;
    readonly principalRef: string;
    readonly idempotencyKey: string;
  }): Promise<RunRecord | undefined>;
}

/** Synthetic invocation implementation registered by the worker pool. */
export type CapabilityInvoker = (
  descriptor: CapabilityDescriptor,
  intent: CapabilityInvocationIntent,
  args: unknown,
) => Promise<unknown>;

const ACCESS_LOSS_REASONS = new Set([
  'expired_no_refresh',
  'refresh_rejected',
  'grant_revoked',
  'consent_expired',
  'provider_account_mismatch',
  'upstream_revoked',
  'scopes_downgraded',
  'insufficient_permission',
  'user_disconnected',
  'admin_revoked',
  'security_revoked',
]);

const SAFE_CAPABILITY_ERRORS = new Set([
  'CAPABILITY_HTTP_WIRING_UNAVAILABLE',
  'CAPABILITY_CREDENTIAL_INTENT_MISMATCH',
  'CAPABILITY_CREDENTIAL_LEASE_MISMATCH',
  'TOKEN_BROKER_PROTOCOL_MISMATCH',
  'CAPABILITY_REGISTRATION_MISMATCH',
  'DESTINATION_ORIGIN_NOT_ALLOWED',
]);

function isCapabilityCredentialDenialReason(
  value: unknown,
): value is CapabilityCredentialDenialReason {
  return value === 'connection_unavailable' ||
    value === 'tenant_mismatch' ||
    value === 'binding_mismatch' ||
    value === 'standing_not_permitted' ||
    value === 'destination_not_bound';
}

function sanitizeCapabilityExecutionError(error: unknown): Error {
  if (
    error instanceof PlatformError ||
    error instanceof CapabilityCredentialDeniedError
  ) {
    return error;
  }
  if (
    error instanceof TypeError &&
    SAFE_CAPABILITY_ERRORS.has(error.message)
  ) {
    return new TypeError(error.message);
  }
  return new PlatformError('INTERNAL_ERROR');
}

/** Governed stage/invoke/commit gateway. */
export class CapabilityGateway {
  private readonly staged = new Map<string, StagedOperation>();
  private readonly committed = new Map<string, CapabilityReceipt>();
  private readonly inFlight = new Map<string, Promise<CapabilityReceipt>>();
  private readonly uncertain = new Set<string>();

  public constructor(
    private readonly registry: CapabilityRegistry,
    private readonly runStore: RunStore & Partial<RunBindingStore>,
    private readonly invoker: CapabilityInvoker,
    private readonly options?: CapabilityGatewayOptions,
  ) {}

  private async authorize(
    action: CapabilityPolicyContext['action'],
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
    origin: string,
  ): Promise<void> {
    const registered = this.registry.get(descriptor.capabilityId);
    if (!registered || canonicalJsonStringify(registered) !== canonicalJsonStringify(descriptor)) {
      throw new TypeError('CAPABILITY_REGISTRATION_MISMATCH');
    }
    if (!descriptor.supportedStandings.some(standing => standingKind(standing) === standingKind(intent.standing))) {
      throw new TypeError('STANDING_NOT_PERMITTED');
    }
    if (!descriptor.allowedOrigins.includes(origin)) {
      throw new TypeError('DESTINATION_ORIGIN_NOT_ALLOWED');
    }
    if (!intent.runId.trim() || !intent.tenantRef.trim() || !intent.operationKey.trim()) {
      throw new TypeError('TENANT_MISMATCH');
    }
    if (!this.options) {
      throw new TypeError('CAPABILITY_POLICY_UNAVAILABLE');
    }
    if (await this.options.isKilled(intent.tenantRef, descriptor.capabilityId)) {
      throw new TypeError('CAPABILITY_KILL_SWITCH_ACTIVE');
    }
    await this.verifyRun(intent);
    const context: CapabilityPolicyContext = { action, descriptor, intent, args };
    const layers = [this.options.centralPolicy, ...(this.options.narrowingPolicies ?? [])];
    for (const layer of layers) {
      if (!await layer.evaluate(context)) {
        throw new TypeError('CAPABILITY_POLICY_DENIED');
      }
    }
  }

  private async verifyRun(intent: CapabilityInvocationIntent): Promise<void> {
    const findRun = this.runStore.findRun
      ? (tenantRef: TenantRef, runId: string) => this.runStore.findRun!(tenantRef, runId)
      : this.runStore.getRun
        ? (tenantRef: TenantRef, runId: string) => this.runStore.getRun!(tenantRef, runId)
        : undefined;
    if (!findRun) {
      throw new TypeError('RUN_STORE_BINDING_UNAVAILABLE');
    }
    const record = await findRun(intent.tenantRef, intent.runId);
    const identity = record?.applicationOwned.runIdentity;
    if (
      !record ||
      !identity ||
      record.applicationOwned.tenantRef !== intent.tenantRef ||
      record.applicationOwned.runId !== intent.runId ||
      !matchesPrincipalRef(record.applicationOwned.principalRef, intent.principal) ||
      identity.tenantRef !== intent.tenantRef ||
      (!samePrincipal(identity.initiator, intent.principal) &&
        !samePrincipal(identity.attributedActor ?? identity.initiator, intent.principal))
    ) {
      throw new TypeError('RUN_STORE_BINDING_MISMATCH');
    }
  }

  private resolveOrigin(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): string {
    const origin = this.options?.resolveOrigin?.(descriptor, intent, args) ??
      (descriptor.allowedOrigins.length === 1 ? descriptor.allowedOrigins[0] : undefined);
    if (!origin) {
      throw new TypeError('CAPABILITY_DESTINATION_AMBIGUOUS');
    }
    return origin;
  }

  private digest(args: unknown): string {
    return `sha256:${sha256Hex(canonicalJsonStringify(args))}`;
  }

  private operationKey(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    payloadDigest: string,
  ): string {
    return canonicalJsonStringify({
      tenantRef: intent.tenantRef,
      principal: intent.principal,
      capabilityId: descriptor.capabilityId,
      operationKey: intent.operationKey,
      payloadDigest,
    });
  }

  private async dispatch(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
    origin: string,
    action: 'invoke' | 'commit',
    payloadDigest: string,
  ): Promise<CapabilityReceipt> {
    await this.authorize(action, descriptor, intent, args, origin);
    const key = this.operationKey(descriptor, intent, payloadDigest);
    const ledgerKey = {
      tenantId: intent.tenantRef,
      logicalRunId: intent.runId,
      operationKey: key,
    };
    const ledger = this.options?.effectLedgerStore;
    if (ledger) {
      const persisted = await ledger.get(ledgerKey);
      if (persisted?.status === 'committed') {
        return Object.freeze({
          receiptId: persisted.receiptId ?? `receipt-${intent.operationKey}`,
          capabilityId: descriptor.capabilityId,
          intent,
          payloadDigest,
          outcome: 'already_committed',
          committedAt: new Date((this.options?.now ?? Date.now)()).toISOString(),
        });
      }
      if (persisted?.status === 'effect_outcome_unknown') {
        throw new CapabilityEffectOutcomeUnknownError();
      }
    }
    const prior = this.committed.get(key);
    if (prior) {
      return Object.freeze({ ...prior, outcome: 'already_committed' });
    }
    if (this.uncertain.has(key)) {
      throw new CapabilityEffectOutcomeUnknownError();
    }
    const pending = this.inFlight.get(key);
    if (pending) {
      return pending;
    }
    const dispatchPromise = (async (): Promise<CapabilityReceipt> => {
      let pendingVersion = 0;
      if (ledger && descriptor.effectClass !== 'read') {
        const persisted = await ledger.get(ledgerKey);
        pendingVersion = persisted?.version ?? 0;
        await ledger.settle({
          ...ledgerKey,
          status: 'pending',
          payloadDigest,
          outcome: {},
          attempt: intent.attempt,
          version: pendingVersion + 1,
          expectedVersion: pendingVersion,
        });
      }
      let externalDispatchStarted = false;
      try {
        const invokeDriver = await this.prepareDriverInvocation(
          descriptor,
          intent,
          args,
          origin,
        );
        externalDispatchStarted = true;
        const result = await invokeDriver();
        assertCredentialFreePayload(result, 'capability driver result');
      } catch (error) {
        const safeError = sanitizeCapabilityExecutionError(error);
        if (descriptor.effectClass !== 'read') {
          if (externalDispatchStarted) {
            this.uncertain.add(key);
          }
          if (ledger && externalDispatchStarted) {
            await ledger.settle({
              ...ledgerKey,
              status: 'effect_outcome_unknown',
              payloadDigest,
              outcome: { uncertain: true },
              attempt: intent.attempt,
              version: pendingVersion + 2,
              expectedVersion: pendingVersion + 1,
            });
          }
          if (ledger && !externalDispatchStarted) {
            await ledger.settle({
              ...ledgerKey,
              status: 'failed',
              payloadDigest,
              outcome: { failed: true },
              attempt: intent.attempt,
              version: pendingVersion + 2,
              expectedVersion: pendingVersion + 1,
            });
          }
          if (externalDispatchStarted) {
            throw new CapabilityEffectOutcomeUnknownError();
          }
        }
        throw safeError;
      }
      const receipt: CapabilityReceipt = Object.freeze({
        receiptId: `receipt-${intent.operationKey}`,
        capabilityId: descriptor.capabilityId,
        intent,
        payloadDigest,
        outcome: 'committed',
        committedAt: new Date((this.options?.now ?? Date.now)()).toISOString(),
      });
      if (ledger && descriptor.effectClass !== 'read') {
        await ledger.settle({
          ...ledgerKey,
          status: 'committed',
          payloadDigest,
          receiptId: receipt.receiptId,
          outcome: { committed: true },
          attempt: intent.attempt,
          version: pendingVersion + 2,
          expectedVersion: pendingVersion + 1,
        });
      }
      this.committed.set(key, receipt);
      return receipt;
    })();
    this.inFlight.set(key, dispatchPromise);
    try {
      return await dispatchPromise;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async prepareDriverInvocation(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
    origin: string,
  ): Promise<() => Promise<unknown>> {
    const driverKind = this.options?.resolveDriverKind?.(
      descriptor,
      intent,
      args,
    ) ?? 'in-process';
    if (driverKind !== 'http') {
      if (this.options?.resolveCredentialIntent !== undefined) {
        this.options.resolveCredentialIntent(descriptor, intent, args, origin);
        throw new TypeError('CAPABILITY_CREDENTIAL_INTENT_MISMATCH');
      }
      return () => this.invoker(descriptor, intent, args);
    }
    const broker = this.options?.tokenBroker;
    const resolveCredentialIntent = this.options?.resolveCredentialIntent;
    const authenticatedHttpInvoker = this.options?.authenticatedHttpInvoker;
    if (!broker || !resolveCredentialIntent || !authenticatedHttpInvoker) {
      throw new TypeError('CAPABILITY_HTTP_WIRING_UNAVAILABLE');
    }
    const credentialIntent = resolveCredentialIntent(
      descriptor,
      intent,
      args,
      origin,
    );
    this.assertCredentialIntentBinding(
      descriptor,
      intent,
      origin,
      credentialIntent,
    );
    const signal = this.options?.operationAbortSignal?.(intent) ??
      new AbortController().signal;
    const lease = await broker.acquire(credentialIntent, signal);
    this.assertLeaseOutcome(lease, origin);
    return () => authenticatedHttpInvoker(
      descriptor,
      intent,
      args,
      {
        origin,
        credential: lease.credential,
        signal,
      },
    );
  }

  private assertCredentialIntentBinding(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    origin: string,
    credentialIntent: CredentialIntent,
  ): void {
    try {
      assertValidCredentialIntent(credentialIntent, {
        boundOrigin: origin,
      });
    } catch {
      throw new TypeError('CAPABILITY_CREDENTIAL_INTENT_MISMATCH');
    }
    const bound =
      credentialIntent.capabilityId === descriptor.capabilityId &&
      credentialIntent.tenantRef === intent.tenantRef &&
      samePrincipal(credentialIntent.principal, intent.principal) &&
      canonicalJsonStringify(credentialIntent.standing) ===
        canonicalJsonStringify(intent.standing) &&
      credentialIntent.runId === intent.runId &&
      credentialIntent.operationKey === intent.operationKey &&
      credentialIntent.attempt === intent.attempt &&
      credentialIntent.destination.origin === origin &&
      descriptor.allowedOrigins.includes(origin) &&
      (
        credentialIntent.allowedOrigins === undefined ||
        (
          credentialIntent.allowedOrigins.includes(origin) &&
          credentialIntent.allowedOrigins.every(candidate =>
            descriptor.allowedOrigins.includes(candidate),
          )
        )
      );
    if (!bound) {
      throw new TypeError('CAPABILITY_CREDENTIAL_INTENT_MISMATCH');
    }
  }

  private assertLeaseOutcome(
    lease: CredentialLease,
    origin: string,
  ): asserts lease is Extract<CredentialLease, { readonly status: 'granted' }> {
    if (lease.status === 'access_lost') {
      if (!ACCESS_LOSS_REASONS.has(lease.reason)) {
        throw new TypeError('TOKEN_BROKER_PROTOCOL_MISMATCH');
      }
      throw new PlatformError('AWAITING_REAUTH');
    }
    if (lease.status === 'denied') {
      if (!isCapabilityCredentialDenialReason(lease.reason)) {
        throw new TypeError('TOKEN_BROKER_PROTOCOL_MISMATCH');
      }
      throw new CapabilityCredentialDeniedError(lease.reason);
    }
    if (lease.status !== 'granted') {
      throw new TypeError('TOKEN_BROKER_PROTOCOL_MISMATCH');
    }
    const credentialExpiresAt = lease.credential.expiresAt.getTime();
    const leaseExpiresAt = lease.expiresAt.getTime();
    if (
      lease.credential.boundOrigin !== origin ||
      !Number.isFinite(credentialExpiresAt) ||
      !Number.isFinite(leaseExpiresAt) ||
      credentialExpiresAt !== leaseExpiresAt ||
      credentialExpiresAt <= Date.now()
    ) {
      throw new TypeError('CAPABILITY_CREDENTIAL_LEASE_MISMATCH');
    }
  }

  /** Stages a mutating capability without dispatching side effects. */
  public async stage(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<StagedCapabilityPreview> {
    if (descriptor.effectClass === 'read') {
      throw new TypeError('READ_CAPABILITY_CANNOT_BE_STAGED');
    }
    const canonicalArgs = validateCapabilityArguments(descriptor, args);
    const origin = this.resolveOrigin(descriptor, intent, args);
    await this.authorize('stage', descriptor, intent, args, origin);
    const payloadDigest = `sha256:${sha256Hex(canonicalArgs)}`;
    const baselineToken = await this.options?.readBaseline?.(descriptor, intent, args);
    if (descriptor.requiresBaselineToken && baselineToken === undefined) {
      throw new TypeError('OCC_BASELINE_UNAVAILABLE');
    }
    if (
      descriptor.requiresBaselineToken &&
      intent.baselineToken !== undefined &&
      intent.baselineToken !== baselineToken
    ) {
      throw new TypeError('OCC_BASELINE_MISMATCH');
    }
    const stageId = `stage-${randomUUID()}`;
    const expiresAtMs = (this.options?.now ?? Date.now)() +
      (this.options?.stageTtlMs ?? 5 * 60 * 1000);
    const actionDigest = this.digest({
      capabilityId: descriptor.capabilityId,
      payloadDigest,
      origin,
      ...(baselineToken === undefined ? {} : { baselineToken }),
    });
    const stage: StagedCapabilityPreview = Object.freeze({
      stageId,
      capabilityId: descriptor.capabilityId,
      intent: deepFreeze(structuredClone(intent)),
      payloadDigest,
      preview: deepFreeze(structuredClone(args)),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
    this.staged.set(stageId, {
      stage,
      descriptor: this.registry.get(descriptor.capabilityId)!,
      args: deepFreeze(structuredClone(args)),
      origin,
      ...(baselineToken === undefined ? {} : { baselineToken }),
      actionDigest,
      expiresAtMs,
    });
    return stage;
  }

  /** Invokes a capability after exact registry, tenant, standing, and origin checks. */
  public async invoke(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<CapabilityReceipt> {
    if (
      descriptor.effectClass !== 'read' &&
      !this.options?.singleShotWrites?.has(descriptor.capabilityId)
    ) {
      throw new TypeError('MUTATING_CAPABILITY_REQUIRES_STAGE');
    }
    const canonicalArgs = validateCapabilityArguments(descriptor, args);
    const origin = this.resolveOrigin(descriptor, intent, args);
    return this.dispatch(
      descriptor,
      intent,
      deepFreeze(structuredClone(args)),
      origin,
      'invoke',
      `sha256:${sha256Hex(canonicalArgs)}`,
    );
  }

  /** Commits an exact staged preview, preventing argument substitution. */
  public async commit(stage: StagedCapabilityPreview): Promise<CapabilityReceipt> {
    const stored = this.staged.get(stage.stageId);
    if (
      !stored ||
      stored.stage.payloadDigest !== stage.payloadDigest ||
      stored.stage.capabilityId !== stage.capabilityId ||
      stored.stage.expiresAt !== stage.expiresAt ||
      canonicalJsonStringify(stored.stage.intent) !== canonicalJsonStringify(stage.intent) ||
      canonicalJsonStringify(stored.stage.preview) !== canonicalJsonStringify(stage.preview)
    ) {
      throw new TypeError('STAGE_BINDING_MISMATCH');
    }
    if (stored.expiresAtMs <= (this.options?.now ?? Date.now)()) {
      throw new TypeError('STAGE_EXPIRED');
    }
    await this.authorize('commit', stored.descriptor, stage.intent, stored.args, stored.origin);
    if (stored.descriptor.requiresBaselineToken) {
      const currentBaseline = await this.options?.readBaseline?.(
        stored.descriptor,
        stage.intent,
        stored.args,
      );
      if (currentBaseline !== stored.baselineToken) {
        throw new TypeError('OCC_BASELINE_MISMATCH');
      }
    }
    if (stored.descriptor.approvalRequired) {
      if (
        !stage.intent.approvalDigest ||
        !this.options?.verifyApproval ||
        !await this.options.verifyApproval(stage.intent, stage.intent.approvalDigest, stored.actionDigest)
      ) {
        throw new TypeError('APPROVAL_CAS_DIGEST_MISMATCH');
      }
    }
    return this.dispatch(
      stored.descriptor,
      stage.intent,
      stored.args,
      stored.origin,
      'commit',
      stored.stage.payloadDigest,
    );
  }
}

function principalRef(principal: PrincipalRef): string {
  return principal.kind === 'user'
    ? `user:${principal.entityRef}`
    : `service:${principal.servicePrincipalId}`;
}

function matchesPrincipalRef(reference: string, principal: PrincipalRef): boolean {
  const identifier = principal.kind === 'user'
    ? principal.entityRef
    : principal.servicePrincipalId;
  return reference === identifier || reference === principalRef(principal);
}
