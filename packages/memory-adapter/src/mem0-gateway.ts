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

import type { RedactionEngine } from './redaction-engine.js';

/** Verified hierarchical scope used for every Mem0 operation. */
export interface GovernedMemoryScope {
  readonly tenantId: string;
  readonly entityRef: string;
  readonly channel: string;
  readonly threadId: string;
  readonly principalId: string;
  readonly sessionId: string;
}

export type MemoryType = 'Policy' | 'Preference' | 'Fact' | 'Episodic' | 'Trace';
export type MemoryProvenance =
  | 'USER_EXPLICIT'
  | 'AGENT_SYNTHESIZED_INTERNAL'
  | 'UNTRUSTED_EXTERNAL_DATA';
export type MemoryStatus =
  | 'quarantined'
  | 'provisional'
  | 'promoted'
  | 'suppressed'
  | 'pending_deletion';

/** Pre-persistence candidate carrying verified provenance and ACL lineage. */
export interface MemoryCandidate {
  readonly candidateId: string;
  readonly scope: GovernedMemoryScope;
  readonly type: MemoryType;
  readonly provenance: MemoryProvenance;
  readonly text: string;
  readonly standingPreferenceIntent?: boolean;
  readonly acl?: readonly string[];
  readonly sourceIds: readonly string[];
}

/** Stable admitted or staged memory record. */
export interface GovernedMemoryRecord {
  readonly memoryId: string;
  readonly scopeKey: string;
  readonly type: MemoryType;
  readonly provenance: MemoryProvenance;
  readonly status: MemoryStatus;
  readonly redactedText: string;
  readonly revision: number;
  readonly policyVersion: string;
}

/** Governance adapter for approved OSS/managed Mem0 modes. */
export class GovernedMem0Gateway {
  private readonly records = new Map<string, GovernedMemoryRecord>();

  constructor(
    private readonly redaction: RedactionEngine,
    private readonly policyVersion = 'v1',
  ) {}

  /** Stages a candidate and auto-admits only eligible explicit principal facts. */
  stage(candidate: MemoryCandidate): GovernedMemoryRecord {
    this.assertScope(candidate.scope);
    if (candidate.type === 'Trace') {
      throw new Error('Trace memory is never eligible for prompt or remote persistence');
    }
    if (candidate.type === 'Unknown' as MemoryType) {
      throw new Error('Unknown memory type is rejected');
    }
    const redacted = this.redaction.redact(candidate.text);
    if (redacted.canaryDetected) {
      throw new Error('Redaction canary remains in memory candidate');
    }
    const scopeKey = this.scopeKey(candidate.scope);
    const eligible =
      candidate.provenance === 'USER_EXPLICIT' &&
      candidate.scope.principalId.trim().length > 0 &&
      (candidate.type !== 'Preference' || candidate.standingPreferenceIntent === true);
    const status: MemoryStatus =
      candidate.provenance === 'USER_EXPLICIT' && eligible
        ? 'promoted'
        : candidate.provenance === 'AGENT_SYNTHESIZED_INTERNAL'
          ? 'provisional'
          : 'quarantined';
    const record: GovernedMemoryRecord = {
      memoryId: candidate.candidateId,
      scopeKey,
      type: candidate.type,
      provenance: candidate.provenance,
      status,
      redactedText: String(redacted.value),
      revision: 1,
      policyVersion: this.policyVersion,
    };
    this.records.set(`${scopeKey}:${candidate.candidateId}`, record);
    return record;
  }

  /** Searches only promoted records with exact verified scope predicates. */
  search(scope: GovernedMemoryScope, query: string): readonly GovernedMemoryRecord[] {
    this.assertScope(scope);
    const scopeKey = this.scopeKey(scope);
    const needle = query.trim().toLowerCase();
    return [...this.records.values()].filter(record =>
      record.scopeKey === scopeKey &&
      record.status === 'promoted' &&
      record.type !== 'Trace' &&
      (needle.length === 0 || record.redactedText.toLowerCase().includes(needle)),
    );
  }

  /** Applies feedback suppression and immediate local exclusion. */
  suppress(scope: GovernedMemoryScope, memoryId: string): boolean {
    this.assertScope(scope);
    const scopeKey = this.scopeKey(scope);
    const key = `${scopeKey}:${memoryId}`;
    const record = this.records.get(key);
    if (record === undefined) {
      return false;
    }
    this.records.set(key, { ...record, status: 'suppressed', revision: record.revision + 1 });
    return true;
  }

  /** Excludes the canonical row immediately and returns a pending-deletion state. */
  erase(scope: GovernedMemoryScope, memoryId: string): boolean {
    this.assertScope(scope);
    const scopeKey = this.scopeKey(scope);
    const key = `${scopeKey}:${memoryId}`;
    const record = this.records.get(key);
    if (record === undefined) {
      return false;
    }
    this.records.set(key, {
      ...record,
      status: 'pending_deletion',
      revision: record.revision + 1,
    });
    return true;
  }

  private assertScope(scope: GovernedMemoryScope): void {
    for (const value of [
      scope.tenantId,
      scope.entityRef,
      scope.channel,
      scope.threadId,
      scope.principalId,
      scope.sessionId,
    ]) {
      if (value.trim().length === 0) {
        throw new Error('Governed memory scope requires verified non-empty fields');
      }
    }
  }

  private scopeKey(scope: GovernedMemoryScope): string {
    return `tenant:${scope.tenantId}:entity:${scope.entityRef}:channel:${scope.channel}:thread:${scope.threadId}:principal:${scope.principalId}:session:${scope.sessionId}`;
  }
}
