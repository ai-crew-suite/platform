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
import type { PgPool } from './database.js';

/** Required canonical record families whose upcaster path is validated at boot. */
export const REQUIRED_RECORD_FAMILIES = Object.freeze([
  'run',
  'session',
  'transcript',
  'compaction',
  'artifact',
  'memory',
  'vector',
  'audit',
] as const);

type RecordFamily = (typeof REQUIRED_RECORD_FAMILIES)[number];

/** One deterministic upcaster edge. */
export interface SchemaUpcasterEdge {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly upcast: (value: unknown) => unknown;
}

/** Pure schema upcaster registry with complete-path and cycle validation. */
export class SchemaUpcasterRegistry {
  private readonly edges = new Map<RecordFamily, readonly SchemaUpcasterEdge[]>();
  private readonly currentVersions = new Map<RecordFamily, number>();

  register(
    family: string,
    currentVersion: number,
    chain: Readonly<Record<number, (value: unknown) => unknown>>,
  ): void {
    const edges = Object.entries(chain).map(([version, upcast]) => ({
      fromVersion: Number(version),
      toVersion: Number(version) + 1,
      upcast,
    }));
    this.registerEdges(family, currentVersion, edges);
  }

  /** Registers an explicit edge list and rejects unknown or cyclic families. */
  registerEdges(
    family: string,
    currentVersion: number,
    edges: readonly SchemaUpcasterEdge[],
  ): void {
    if (!REQUIRED_RECORD_FAMILIES.includes(family as RecordFamily)) {
      throw new Error(`Unknown persisted schema family ${family}`);
    }
    const typedFamily = family as RecordFamily;
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 1) {
      throw new TypeError(`Invalid current schema version for ${family}`);
    }
    if (this.edges.has(typedFamily)) {
      throw new Error(`Duplicate schema upcaster family ${family}`);
    }
    const reachable = new Set([1]);
    for (let pass = 0; pass <= currentVersion; pass += 1) {
      let changed = false;
      for (const edge of edges) {
        if (
          !Number.isSafeInteger(edge.fromVersion) ||
          !Number.isSafeInteger(edge.toVersion) ||
          edge.fromVersion < 1 ||
          edge.toVersion <= edge.fromVersion ||
          typeof edge.upcast !== 'function'
        ) {
          throw new Error(`Invalid schema upcaster edge for ${family}`);
        }
        if (edge.toVersion > currentVersion) {
          throw new Error(`Upcaster edge exceeds current version for ${family}`);
        }
        if (reachable.has(edge.fromVersion)) {
          const size = reachable.size;
          reachable.add(edge.toVersion);
          changed ||= reachable.size !== size;
        }
      }
      const nextSteps = edges.filter(edge => edge.toVersion === edge.fromVersion);
      if (nextSteps.length > 0) {
        throw new Error(`Cyclic schema upcaster chain for ${family}`);
      }
      if (!changed) {
        break;
      }
    }
    if (!reachable.has(currentVersion)) {
      throw new Error(`Incomplete schema upcaster chain for ${family}`);
    }
    const edgeByFrom = new Map(edges.map(edge => [edge.fromVersion, edge]));
    for (let version = 1; version < currentVersion; version += 1) {
      const edge = edgeByFrom.get(version);
      if (edge === undefined || edge.toVersion !== version + 1) {
        throw new Error(`Incomplete schema upcaster chain for ${family} at v${version}`);
      }
    }
    this.edges.set(typedFamily, edges);
    this.currentVersions.set(typedFamily, currentVersion);
  }

  /** Upcasts a prior-version record or fails closed for an unknown family. */
  upcast(
    family: string,
    fromVersion: number,
    value: unknown,
  ): { value: unknown; toVersion: number } {
    if (!REQUIRED_RECORD_FAMILIES.includes(family as RecordFamily)) {
      throw new Error(`Unknown persisted schema family ${family}`);
    }
    const typedFamily = family as RecordFamily;
    const currentVersion = this.currentVersions.get(typedFamily);
    const edges = this.edges.get(typedFamily);
    if (currentVersion === undefined || edges === undefined) {
      throw new Error(`Unregistered persisted schema family ${family}`);
    }
    let current = value;
    let version = fromVersion;
    const seen = new Set<number>();
    while (version < currentVersion) {
      if (seen.has(version)) {
        throw new Error(`Cyclic schema upcaster chain for ${family}`);
      }
      seen.add(version);
      const edge = edges.find(candidate => candidate.fromVersion === version);
      if (edge === undefined) {
        throw new Error(`No schema upcaster path for ${family} v${version}`);
      }
      current = edge.upcast(current);
      version = edge.toVersion;
    }
    if (version !== currentVersion) {
      throw new Error(`Unknown schema version for ${family}: v${fromVersion}`);
    }
    return { value: current, toVersion: version };
  }

  /** Requires every canonical record family to have a boot-validated chain. */
  validateAtBoot(): void {
    for (const family of REQUIRED_RECORD_FAMILIES) {
      if (!this.edges.has(family)) {
        throw new Error(`Missing schema upcaster family ${family}`);
      }
    }
  }
}

/** Canonical contract registration for the four launch persistence ports. */
export type PersistenceContractName =
  | 'SessionStore'
  | 'RunStore'
  | 'ArtifactSink'
  | 'AuditLogSink';

const REQUIRED_CONTRACTS: readonly PersistenceContractName[] = [
  'SessionStore',
  'RunStore',
  'ArtifactSink',
  'AuditLogSink',
];

const REQUIRED_TABLES = [
  'runs',
  'sessions',
  'session_compactions',
  'session_transcript_entries',
  'artifacts',
  'audit_log',
  'memory_candidates',
  'vector_collections',
  'vector_chunks',
  'history_search',
  'control_plane_schedules',
  'control_plane_webhook_deliveries',
  'control_plane_clarifications',
  'control_plane_followups',
  'control_plane_workflow_promotions',
  'control_plane_policy_state',
  'control_plane_recoveries',
  'control_plane_stream_subscribers',
  'operator_feedback',
  'run_source_provenance',
  'memory_rebuild_runs',
  'memory_rebuild_items',
  'memory_erasure_tombstones',
  'control_plane_voice_sessions',
  'control_plane_voice_control_signals',
  'control_plane_notification_dispatches',
] as const;

/** Connectivity, migration, extension, contract, and upcaster boot gate. */
export class PersistenceBootRegistry {
  private registrations: ReadonlyArray<{
    readonly name: PersistenceContractName;
    readonly value: unknown;
  }> = [];

  constructor(
    private readonly pool: PgPool,
    private readonly upcasters: SchemaUpcasterRegistry,
  ) {}

  /** Registers only canonical stores and rejects legacy CheckpointStore names. */
  register(name: string, value: unknown): void {
    if (name === 'CheckpointStore' || /checkpointstore/i.test(name)) {
      throw new Error('CheckpointStore is an unsupported legacy persistence contract');
    }
    if (!REQUIRED_CONTRACTS.includes(name as PersistenceContractName)) {
      throw new Error(`Unknown persistence contract ${name}`);
    }
    if (value === null || value === undefined) {
      throw new Error(`Persistence contract ${name} is missing`);
    }
    if (this.registrations.some(registration => registration.name === name)) {
      throw new Error(`Duplicate persistence contract ${name}`);
    }
    this.registrations = [
      ...this.registrations,
      { name: name as PersistenceContractName, value },
    ];
  }

  /** Probes PostgreSQL and validates all required durability preconditions. */
  async boot(): Promise<void> {
    const connectivity = await this.pool.query<{ connected: number }>('SELECT 1 AS connected');
    if (connectivity.rows[0]?.connected !== 1) {
      throw new Error('PostgreSQL connectivity probe failed');
    }
    const extensions = await this.pool.query<{ extname: string }>(
      `SELECT extname FROM pg_extension WHERE extname = ANY($1::text[])`,
      [['pgcrypto', 'vector']],
    );
    const installed = new Set(extensions.rows.map(row => row.extname));
    for (const extension of ['pgcrypto', 'vector']) {
      if (!installed.has(extension)) {
        throw new Error(`Required PostgreSQL extension ${extension} is missing`);
      }
    }
    const tables = await this.pool.query<{
      table_name: string | null;
      relation: string | null;
    }>(
      `SELECT requested.table_name, to_regclass('public.' || requested.table_name) AS relation
       FROM unnest($1::text[]) AS requested(table_name)`,
      [[...REQUIRED_TABLES]],
    );
    for (const table of REQUIRED_TABLES) {
      if (
        !tables.rows.some(
          row => row.table_name === table && row.relation !== null,
        )
      ) {
        throw new Error(`Required PostgreSQL table ${table} is missing`);
      }
    }
    for (const name of REQUIRED_CONTRACTS) {
      if (!this.registrations.some(registration => registration.name === name)) {
        throw new Error(`Required persistence contract ${name} is missing`);
      }
    }
    this.upcasters.validateAtBoot();
  }
}

/** Convenience registry populated with current-version identity upcasters. */
export function createDefaultUpcasterRegistry(): SchemaUpcasterRegistry {
  const registry = new SchemaUpcasterRegistry();
  for (const family of REQUIRED_RECORD_FAMILIES) {
    registry.registerEdges(family, 1, []);
  }
  return registry;
}
