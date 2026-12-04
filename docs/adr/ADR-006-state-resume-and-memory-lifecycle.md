# ADR-006: State, Resume, and Memory Lifecycle

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 05 Context, Memory & RAG
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)
- **Related Candidates:** **BD-02** (resolves the remaining state/memory lifecycle boundary; the vector-backend dimension was resolved separately by ADR-002 / RFC-500); **CF-11** (resolves); **CF-07** (resolves); **OWN-01** (resolves); `3.2.UR-01` (checkpoint-authority half; the worker-topology half was resolved by SD-02 / RFC-200); `3.5.UR-03`; `3.5.UR-04`; **SD-03** (consumed as resolved Mem0 launch scope); **SD-14** (WORM archival, acknowledgement modes, and launch compliance posture explicitly deferred to Proposed RFC #7)
- **Dependent REQ IDs:** None yet
- **Supersedes:** None

## Context

BD-02 recorded one unsettled state-lifecycle boundary spanning subsystems 02, 05, and 06: who owns execution state versus projections, where sessions, checkpoints, artifacts, memory, cache, and audit live, and how they are retained and erased. CF-11 recorded a direct conflict between Temporal's execution authority and a standalone `CheckpointStore` holding "resumable orchestration state" — two stores claiming to be the resume cursor. CF-07 recorded competing memory taxonomies (three-tier hierarchy, five typed stores, Mem0 scopes) that needed reconciliation into one vocabulary. OWN-01 recorded unclear ownership of checkpoints between the execution engine and the memory subsystem. `3.5.UR-04` recorded the open Redis-vs-SQL placement question for `SessionStore` / `CheckpointStore`.

Settled inputs constrain the decision: Temporal is the durable execution engine (CD-04) on dedicated out-of-process workers (SD-02 / RFC-200); Mem0 is a core launch dependency for governed cross-run memory (CD-11 / SD-03); vector storage and the large-output inspection consumer contract are resolved (ADR-002 / RFC-500), with artifact claim-check persistence explicitly delegated here; tenancy and identity are resolved (ADR-001 / RFC-201); no secrets may cross into state or history (CD-08).

## Decision

1. **Temporal is the sole execution and resume authority.** Temporal workflow state and event history are the only resume cursor. `RunStore`, `SessionStore`, and Redis MUST NOT act as resume cursors, and no component may reconstruct execution position from SQL or cache rows. Control-plane resume/steer/cancel operations dispatch through the Temporal client only. No store may fork or rewind execution.

2. **PostgreSQL is the durable system of record; Redis is ephemeral only.** `SessionStore`, `RunStore`, `ArtifactSink` metadata, `AuditLogSink`, and the canonical memory index live in PostgreSQL with tenant-first composite keys and RLS. The prototype's `redis` backend option for `SessionStore` / `CheckpointStore` is removed. Redis (via `coreServices.cache` or a dedicated isolated connection) holds only TTL-bound, rebuildable data — hot session/compaction read caches, rate-limit counters, transient scratch — with hierarchical tenant/principal/session key namespacing and degrade-to-PostgreSQL behavior on miss.

3. **`RunStore` uses hybrid per-column ownership.** Columns are classified by authority: *Temporal-reconcilable projection* columns (`status`, `temporalWorkflowId`, `temporalRunId`, `startedAt`, `completedAt`, `stepOutcomes`, `errorSummary`) are rebuilt from Temporal Visibility/History and Temporal wins on conflict; *application-owned product* columns (`runId`, `tenantId`, `initiatedByPrincipalId`, `sessionId`, `catalogEntityRef`, `skillBundleVersion`, `.checkpoint()` milestone events, `artifactRefs`, `feedbackScoreId`) are authoritative in PostgreSQL, survive Temporal retention expiry, and are never overwritten by reconciliation. The reconciler writes only projection columns; every new column must be classified at schema review.

4. **The standalone `CheckpointStore` contract is retired.** The launch persistence contracts are exactly four: `SessionStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`; a `CheckpointStore` registration fails boot. The author-facing `.checkpoint(name, data?)` primitive is retained as a business milestone / evidence snapshot: it compiles to a Graph IR node, executes via an idempotent Temporal Activity that appends a milestone event to `RunStore` (append-only `(runId, seq)`, `schemaVersion`), and — when optional `data` is supplied — validates, serializes with versioned schema metadata, encrypts per deployment policy through the pluggable `StateSerializer` seam (distinct from Temporal's payload codec), and persists the payload to `ArtifactSink`. `.checkpoint()` NEVER rewinds Temporal execution or undoes external mutations; compensation requires explicit workflow logic. A dedicated `RestorePointStore` is reserved only if a future multi-resource rollback feature proves `RunStore` + `ArtifactSink` insufficient.

5. **`ArtifactSink` owns the canonical `ArtifactRef` claim-check envelope.** PostgreSQL stores artifact metadata (`artifactId`, `tenantId`, `runId`, `sessionId`, `sha256`, `contentType`, `byteSize`, `classification`, `retentionUntil`, `legalHold`, `storageUri`); a pluggable bytes driver stores large payloads in object storage (S3 / GCS / Azure Blob), with a local filesystem/PostgreSQL dev driver for development/test only and configurable inline SQL storage for small artifacts below a configured byte threshold. The RFC-500 `ArtifactRef` handle is canonical and carries no tenant claim; resolution re-verifies scope, digest, retention, and legal hold before any bytes are read. Producers MUST offload oversized values before scheduling Temporal Activities.

6. **Memory is reconciled into three orthogonal axes.** (a) *Dataflow horizon:* ephemeral working context (Temporal workflow state) → durable session & compaction (`SessionStore`) → cross-run governed memory (Mem0) / audit (`AuditLogSink`), with explicit gated promotion between horizons. (b) *Scope hierarchy:* the structural tuple `(tenantId, principalId, agentId, entityRef?, sessionId?, runId?)` applied as hard pre-ranking predicates; relevance signals stay in metadata. (c) *Memory type & prompt eligibility:* `Policy` (admin rules, exact lookup, injected), `Preference` (user defaults, injected & editable), `Fact` (verified knowledge, semantic via Mem0), `Episodic` (past run outcomes, semantic via Mem0), and `Trace` (audit/telemetry only — strictly forbidden from raw prompt injection). Raw transcripts are never embedded into semantic memory.

7. **Mem0 writes pass tiered provenance gates, and erasure is Temporal-backed and asynchronous.** Two mandatory, non-overridable platform gates — pre-persistence redaction (`3.5.PL-10`) and source provenance tagging (`USER_EXPLICIT`, `AGENT_SYNTHESIZED_INTERNAL`, `UNTRUSTED_EXTERNAL_DATA`) — run before any text reaches Mem0 or embeddings. Candidates derived from `UNTRUSTED_EXTERNAL_DATA` or targeting shared/organizational scope are blocked from auto-promotion by default and require policy-configured human approval or quarantine; `USER_EXPLICIT` → principal-scope candidates auto-admit after redaction. User memory deletions immediately mark the local PostgreSQL index row `PENDING_DELETION` (excluding it from prompt assembly) and launch a `deleteUserMemoryWorkflow` performing paginated Mem0 deletion plus read-back verification before transitioning to `COMPLETE`; failed erasure is never reported as complete.

8. **Schema evolution, retention, and audit boundaries are fixed; SD-14 stays deferred.** A startup-validated registry of pure, deterministic upcaster chains (`v1 → v2 → v3`) per record family (`SessionStore`, `RunStore`, `ArtifactSink`) handles payload versioning, strictly separate from Temporal workflow versioning (`patched` / `getVersion`). Scheduled Temporal sweeper workflows enforce per-class TTLs across `ArtifactSink`, `SessionStore`, and `RunStore` while respecting legal holds, emitting audit events per purge. `AuditLogSink` is an append-only PostgreSQL sink correlated to runs/sessions by identifiers; WORM archival guarantees, acknowledgement modes, and compliance posture claims (SD-14) are deferred to Proposed RFC #7 (*Shared redaction policy and boundary enforcement*).

The normative contracts, failure modes, and verification requirements are defined by RFC-501.

## Alternatives Considered

1. **Pure Temporal-reconcilable projection for `RunStore`** — One authority and trivial conflict rules. Rejected because Temporal namespace retention expiry would erase product lineage (initiator, session linkage, milestones, artifact references), and reconciliation could clobber appended product data.

2. **Pure application-owned SQL `RunStore`** — Simple ownership with no reconciler. Rejected because SQL status would drift from Temporal truth after crashes and abandoned runs, re-introducing a second execution authority (the CF-11 ambiguity).

3. **Keep `CheckpointStore` (Redis or SQL) as resumable orchestration state alongside Temporal** — Preserves the prototype contract. Rejected because two resume authorities can diverge (split-brain resume), sliding-TTL eviction threatens "durable" state, and resume semantics lose Temporal's replay verification.

4. **Redis as the primary store for sessions/checkpoints** — Low-latency key access. Rejected because eviction silently destroys durable sessions, there is no RLS/transactional lineage to runs/approvals/artifacts, and a second stateful service duplicates retention and isolation machinery.

5. **Blunt run-wide taint blocking for memory writes** — Simple and safe. Rejected as the sole mechanism because any run touching external data could never produce durable learnings; it remains available as a strict admin policy configuration of the tiered gates.

6. **User-toggled memory write-gates** — Maximum end-user control. Rejected because safety screening must not be a preference; prompt injection or social engineering could loosen it, and governance would no longer be organization-enforceable.

7. **All-inline SQL artifact blobs** — One store, transactional simplicity. Rejected because it bloats the operational database and backups and weakens lifecycle/encryption tiering; only small bounded artifacts may be stored inline under the claim-check split.

## Consequences

- The prototype's `RedisCheckpointStore`, `CheckpointStore` type, and its `runtimeStoreExtensionPoint` registration are removed (greenfield; no migration obligation under CD-01). The extension point exposes exactly four store contracts.
- Subsystem 01 owns the `.checkpoint()` DSL semantics (milestone, not restore point); subsystem 02 owns resume dispatch, the reconciler's column classification, and sweeper/erasure workflow scheduling; subsystem 05 owns the four store contracts, upcaster registry, memory taxonomy, write-gates, erasure Activities, sweepers, and artifact bytes drivers; subsystem 06 owns session/memory APIs and UI; subsystem 07 owns redaction/encryption seams and verification standards.
- Every new `RunStore` column requires an authority classification at schema review; contract tests enforce that reconciliation writes only projection columns.
- Resume endpoints and run-state UIs must treat SQL state as projection/product data only; any "resume from SQL" behavior is a contract violation.
- Memory write paths must compute provenance in trusted Activity code (never from model output) and pass redaction before any Mem0 or embedding call; prompt assembly must exclude `Trace` records and `PENDING_DELETION` rows by construction.
- Deployments provision an object-storage bucket for artifact bytes, optional Redis, and sweeper schedules; boot validates connectivity, RLS, and upcaster-chain completeness (CD-14).
- SD-14 (WORM archival, audit acknowledgement modes, compliance posture) remains open and is owned by Proposed RFC #7; no requirement may claim WORM or named-regime compliance from this ADR. SD-17 was open at ADR drafting; it was resolved 2026-12-04 as a V1 governed feedback/suppression baseline plus DF-23 / DF-24 / DF-25.

## Sources

- `docs/rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md` — normative contracts, trade-off analyses, and verification requirements
- `docs/requirements/RELEASE-SCOPE.md` — BD-02, CF-07, CF-11, OWN-01, SD-03, SD-14, `3.2.UR-01`, `3.5.UR-03`, `3.5.UR-04`
- `docs/PLANNING.md` — Proposed RFC #5 grouping (execution state, resume, and memory lifecycle)
- `docs/discovery/02-durable-execution-engine.md` — §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3); §Authoritative Workflow State vs. Conversation History; §Append-Only Checkpoints & Resume Version Validation
- `docs/discovery/05-context-memory-and-rag.md` — §Decoupled Runtime Persistence Contracts & Dedicated Redis Isolation; §First-Class Durable `Session` Entity & Relational Lineage (P7); §Long-Session Context Compaction & Traceable Checkpoints (P15); §Three-Tier Memory Hierarchy, Multi-Tenant Mem0 Scoping & Poisoning Write-Gates; §Five-Type Memory Architecture, Pre-Ranking Scope Predicates & Promotion Gates; §Memory Manager Architecture & Write-Path Governance; §Memory Privacy Primitives, Atomic Erasure & Retention Sweepers; §Mem0 Integration Architecture & Taxonomy Mapping; §Converged Storage Substrate; §Persistence Split: PostgreSQL State Logs & Mem0 + Vector Store
- `docs/discovery/06-backstage-control-plane.md` — §`runtimeStoreExtensionPoint` & Per-Contract Registration Guards; §"Manage My Memory" Backstage UI & Control Plane API; §Control-Plane Outcome Webhook Reconciliation (`RunStore` Survival Updates)
- `docs/adr/ADR-001-single-organization-tenancy.md` — tenant boundary and storage isolation
- `docs/adr/ADR-002-vector-storage-and-rag-architecture.md` — vector separation and claim-check inspection decision
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — Activity boundary, retry ownership, operation identity
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated workers and control-plane dispatch
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted tenant/principal binding
- `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md` — `ArtifactRef` consumer contract and inspection boundary
