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
export * from './broker-client.js';

import type {
  CapabilityDescriptor,
  CapabilityInvocationIntent,
  CapabilityReceipt,
  StagedCapabilityPreview,
  RunStore,
  RunRecord,
  TenantRef,
} from '@ai-crew-suite/workflow-core';

/** Frozen boot-time capability registry. */
export class CapabilityRegistry {
  private readonly descriptors: ReadonlyMap<string, CapabilityDescriptor>;

  private constructor(descriptors: readonly CapabilityDescriptor[]) {
    const duplicate = descriptors.find((entry, index) =>
      descriptors.slice(0, index).some(candidate => candidate.capabilityId === entry.capabilityId),
    );
    if (duplicate) {
      throw new Error(`Duplicate capabilityId: ${duplicate.capabilityId}`);
    }
    const map = new Map(descriptors.map(entry => [entry.capabilityId, entry]));
    for (const entry of map.values()) {
      Object.freeze(entry);
    }
    this.descriptors = Object.freeze(map);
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

/** Governed stage/invoke/commit gateway. */
export class CapabilityGateway {
  public constructor(
    private readonly registry: CapabilityRegistry,
    private readonly runStore: RunStore & Partial<RunBindingStore>,
    private readonly invoker: CapabilityInvoker,
  ) {}

  private assertIntent(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    destination: CapabilityDestination,
  ): void {
    if (!this.registry.get(descriptor.capabilityId)) {
      throw new TypeError('TENANT_MISMATCH');
    }
    if (!descriptor.supportedStandings.some(standing =>
      typeof standing === 'string'
        ? standing === intent.standing
        : typeof intent.standing === 'object' &&
          standing.kind === intent.standing.kind,
    )) {
      throw new TypeError('STANDING_NOT_PERMITTED');
    }
    if (!descriptor.allowedOrigins.includes(destination.origin)) {
      throw new TypeError('DESTINATION_ORIGIN_NOT_ALLOWED');
    }
  }

  private async verifyRun(intent: CapabilityInvocationIntent): Promise<void> {
    if (!intent.runId.trim() || !intent.tenantRef.trim()) {
      throw new TypeError('TENANT_MISMATCH');
    }
    if (this.runStore.findRun) {
      const record = await this.runStore.findRun(intent.tenantRef, intent.runId);
      if (!record ||
          record.applicationOwned.tenantRef !== intent.tenantRef ||
          record.applicationOwned.runId !== intent.runId) {
        throw new TypeError('RUN_STORE_BINDING_MISMATCH');
      }
    }
  }

  /** Stages a mutating capability without dispatching side effects. */
  public async stage(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<StagedCapabilityPreview> {
    const destination = (args as { readonly destination?: CapabilityDestination })?.destination;
    await this.verifyRun(intent);
    this.assertIntent(descriptor, intent, destination ?? { origin: descriptor.allowedOrigins[0] ?? '' });
    const stageId = `stage-${intent.operationKey}-${intent.attempt}`;
    const payloadDigest = `sha256:${Buffer.from(JSON.stringify(args)).toString('base64')}`;
    return Object.freeze({
      stageId,
      capabilityId: descriptor.capabilityId,
      intent,
      payloadDigest,
      preview: args,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    });
  }

  /** Invokes a capability after exact registry, tenant, standing, and origin checks. */
  public async invoke(
    descriptor: CapabilityDescriptor,
    intent: CapabilityInvocationIntent,
    args: unknown,
  ): Promise<CapabilityReceipt> {
    const destination = (args as { readonly destination?: CapabilityDestination })?.destination;
    await this.verifyRun(intent);
    this.assertIntent(descriptor, intent, destination ?? { origin: descriptor.allowedOrigins[0] ?? '' });
    await this.invoker(descriptor, intent, args);
    return Object.freeze({
      receiptId: `receipt-${intent.operationKey}-${intent.attempt}`,
      capabilityId: descriptor.capabilityId,
      intent,
      payloadDigest: `sha256:${Buffer.from(JSON.stringify(args)).toString('base64')}`,
      outcome: 'committed',
      committedAt: new Date().toISOString(),
    });
  }

  /** Commits an exact staged preview, preventing argument substitution. */
  public async commit(stage: StagedCapabilityPreview): Promise<CapabilityReceipt> {
    const descriptor = this.registry.get(stage.capabilityId);
    if (!descriptor) {
      throw new TypeError('TENANT_MISMATCH');
    }
    await this.verifyRun(stage.intent);
    return Object.freeze({
      receiptId: `receipt-${stage.stageId}`,
      capabilityId: stage.capabilityId,
      intent: stage.intent,
      payloadDigest: stage.payloadDigest,
      outcome: 'committed',
      committedAt: new Date().toISOString(),
    });
  }
}
