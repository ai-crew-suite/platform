# RFC-501: Execution State, Resume, and Memory Lifecycle

- **Status:** Accepted → ADR-006
- **RFC ID:** `RFC-501`
- **Originating Subsystem:** 05 Context, Memory & RAG
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs/Security/Observability
- **Related Candidates:** **BD-02** (resolves the remaining state/memory lifecycle boundary; the vector-backend dimension was resolved separately by ADR-002 / RFC-500); **CF-11** (resolves); **CF-07** (resolves); **OWN-01** (resolves); `3.5.UR-03` and `3.5.UR-04` (resolve); `3.2.UR-01` (checkpoint-authority half only; the worker-topology half was resolved by SD-02 / RFC-200); **SD-03** (consumed as resolved PostgreSQL governed memory launch scope); **SD-14** (WORM archival guarantees, acknowledgement modes, and launch compliance posture explicitly deferred to Proposed RFC #7). Registers planning **Proposed RFC #5** from `docs/PLANNING.md` (grouping number, not an RFC ID).
- **Related Capability Map IDs:** `3.2.PL-12`, `3.2.UR-01`; `3.5.PL-01`, `3.5.PL-02`, `3.5.PL-03`, `3.5.PL-07`, `3.5.PL-08`, `3.5.PL-09`, `3.5.PL-11`, `3.5.PL-12`, `3.5.UR-03`, `3.5.UR-04`; `3.6.PL-08`, `3.6.PL-19`; constrains `3.1.PL-01` (`.checkpoint`), `3.2.PL-07`, `3.2.PL-11`, `3.3.PL-07`, `3.4.PL-02`, `3.5.PL-10`, `3.6.PL-12`, `3.7.PL-13`, `3.7.PL-17`.
- **Dependent REQ IDs:** REQ-003, REQ-009, REQ-012, REQ-019, REQ-045, REQ-047–REQ-048, REQ-101–REQ-102, REQ-104, REQ-113, REQ-115, REQ-121, REQ-125–REQ-128, REQ-130–REQ-131, REQ-135, REQ-137, REQ-203–REQ-205, REQ-207–REQ-209, REQ-211–REQ-212, REQ-218, REQ-303–REQ-310, REQ-312, REQ-315–REQ-316, REQ-318, REQ-321–REQ-322, REQ-325, REQ-327–REQ-329, REQ-411, REQ-427, REQ-500–REQ-524, REQ-531, REQ-533–REQ-541, REQ-601–REQ-604, REQ-611, REQ-616–REQ-618, REQ-620, REQ-623–REQ-624, REQ-628, REQ-630–REQ-632, REQ-635–REQ-636, REQ-639
- **Target ADR(s):** [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md)

## 1. Problem Statement & Constraints

### 1.1 Resolution

BD-02, CF-11, CF-07, OWN-01, `3.5.UR-04`, and the checkpoint-authority half of `3.2.UR-01` are resolved by ADR-006 and this RFC. This document is the registered form of planning **Proposed RFC #5** (*Execution state, resume, and memory lifecycle*). The platform makes Temporal the sole execution and resume authority, keeps PostgreSQL as the durable system of record for `SessionStore` and `RunStore`, retires the standalone `CheckpointStore` storage contract, defines the `ArtifactSink` claim-check envelope consumed by RFC-500, reconciles the memory taxonomy into orthogonal axes, confines Redis to ephemeral caching, and fixes PostgreSQL governed memory write-governance and erasure mechanics. This RFC is normative for the contracts it specifies; it does not reopen resolved SD-03, CF-06, or SD-02 scope.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** in this document are normative. TypeScript and SQL blocks define contract shape; concrete source-file layout remains an implementation concern under CD-03.

### 1.2 Non-negotiable invariants

| Reference | Required constraint |
| :-- | :-- |
| CD-04, RFC-002 | Deterministic workflow code performs no database, cache, object-storage, memory, or network I/O. Every persistence operation executes inside Temporal Activities with explicit retry and idempotency behavior. |
| CD-05, RFC-200 | Fluent calls compile to serializable Graph IR plus pinned handlers executed on dedicated out-of-process workers. Live store clients and author closures are never serialized into Graph IR. |
| CD-08 | Raw secrets and live credentials never enter workflow state, Temporal history, milestone snapshots, artifacts, or telemetry. Only opaque references cross those boundaries. |
| ADR-001, RFC-201 | `tenantId` is required, non-empty, opaque, and resolved server-side from the trusted run/caller binding. Every store row, cache key, memory scope, and artifact enforces it fail-closed. |
| CD-11, SD-03 | PostgreSQL governed memory is a core launch dependency for governed cross-run memory. This RFC integrates and governs PostgreSQL governed memory; it does not make it optional. |
| ADR-002, RFC-500 | PostgreSQL governed memory governed memory, `@vectorstores` document/inspection workloads, and direct Catalog lookups stay separate. RFC-500's `ArtifactRef` consumer contract is preserved unchanged; this RFC owns its issuance and persistence. |
| CD-14 | Invalid store, cache, serializer, or upcaster configuration fails boot, not first run. |
| 02 §Temporal Execution Authority | Temporal workflow state and history are authoritative for execution lifecycle. SQL state is projection or product record, never a resume cursor. |

### 1.3 Ownership boundary

| State / data class | Canonical owner | System of record |
| :-- | :-- | :-- |
| Execution cursor, step progress, crash recovery, resumption | Temporal workflow state & history | Temporal service |
| Run product record & status projections | `RunStore` (hybrid per-column ownership, §2.4) | PostgreSQL |
| Sessions, transcripts, compaction summaries | `SessionStore` | PostgreSQL |
| `.checkpoint()` business milestones / evidence snapshots | `RunStore` milestone events + `ArtifactSink` payloads | PostgreSQL + object storage |
| Artifact metadata & bytes | `ArtifactSink` (metadata) + artifact-bytes driver | PostgreSQL + object storage |
| Cross-run governed memory | Memory Manager over PostgreSQL governed memory | PostgreSQL governed memory (OSS or Platform API) + PostgreSQL canonical index |
| Ephemeral cache / scratch | Redis via `coreServices.cache` or a dedicated isolated connection | None (best-effort, TTL-bound) |
| Audit records | `AuditLogSink` | PostgreSQL (WORM archival deferred to Proposed RFC #7) |

### 1.4 Scope limits

This RFC does not reopen vector storage (ADR-002 / RFC-500), worker topology (SD-02 / RFC-200), retry and determinism semantics (RFC-002), identity and credential contracts (RFC-201), or the run-event stream protocol (BD-06). It specifies the `AuditLogSink` interface boundary and correlation model, but WORM / immutable archival guarantees, acknowledgement and durability modes, and the launch compliance posture claims (SD-14) are **explicitly deferred to Proposed RFC #7** (*Shared redaction policy and boundary enforcement*), which also owns the redaction-policy internals consumed by `3.5.PL-10`. SD-17 is resolved (2026-12-04) as a V1 governed feedback/suppression baseline plus `DF-23` / `DF-24` / `DF-25` (see [RELEASE-SCOPE §4 and §5, Resolved — SD-17](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx)); its advanced memory features (organizational knowledge promotion, self-healing memory, consolidation workflows, learned defaults) are post-launch and are not implied by this state architecture.

## 2. Proposed Architecture & Shared Contracts

> This section is normative following acceptance into ADR-006. The heading retains the standard RFC template name.

### 2.1 Temporal as sole execution and resume authority (CF-11, `3.2.PL-12`, `3.2.UR-01`)

Temporal is the sole authority for workflow execution progress, crash recovery, and resumption. The only resume cursor is Temporal workflow state plus event history, addressed by `workflowId`:

- `RunStore`, `SessionStore`, Redis, and any other store **MUST NOT** act as a resume cursor, and no component may reconstruct execution position by replaying SQL or cache rows into a live workflow.
- Control-plane resume, steer, cancel, and approval-resolution operations dispatch through the Temporal client (signal/query/update against the running workflow) with state-validated continuation; they never mutate store rows to effect resumption.
- SQL run projections answer *"what is visible about this run"* for UI, audit, and reporting. They never answer *"where does execution resume from."*
- No store may fork or rewind execution. Restoring a prior business state requires explicit workflow logic (§2.5).

### 2.2 PostgreSQL as the durable system of record; Redis confined to ephemeral caching (`3.5.UR-04`)

PostgreSQL is the durable system of record for `SessionStore`, `RunStore`, `ArtifactSink` metadata, `AuditLogSink`, and the platform's canonical memory index, co-located with Backstage's `coreServices.database` under the DF-06 configuration seam. The prototype's `redis` backend option for `SessionStore` / `CheckpointStore` is removed: a cache cannot satisfy multi-day durability, transactional lineage, or RLS isolation requirements, and a second durable store would create a competing source of truth.

Redis (via `coreServices.cache`, or a dedicated isolated connection per 05 §Backstage CacheService Backing Store & Redis Isolation) MAY hold strictly ephemeral, TTL-bound data: hot read caches of session transcripts and compaction summaries, rate-limit counters, and transient scratch (`ctx.cache`). Every cache entry MUST be rebuildable from PostgreSQL; every cache read MUST degrade to a PostgreSQL read on miss; cache keys MUST be hierarchically namespaced with the canonical hierarchical session key `tenant:{tenantId}:entity:{kind}:{namespace}/{name}:channel:{channel}:thread:{threadId}:principal:{principalRef}:session:{sessionId}` (see `05 §Hierarchical Session Keys as Isolation, Routing & Concurrency Primitives`; `channel` / `threadId` default to `backstage` / `default` for direct Backstage sessions) plus the entry `{key}` — i.e. `tenant:{tenantId}:entity:{kind}:{namespace}/{name}:channel:{channel}:thread:{threadId}:principal:{principalRef}:session:{sessionId}:{key}` — to prevent cross-tenant or cross-session leakage; cache eviction MUST NOT lose any durable fact. Production deployments use TLS (`rediss://`), Redis ACLs, and boot-time connectivity probes; `store: memory` is development/test only.

### 2.3 `SessionStore`: durable sessions, transcripts, and compaction (`3.5.PL-11`, `3.5.PL-12`)

`SessionStore` persists first-class durable `Session` entities that span zero, one, or many sequential Temporal runs:

- **Session record:** `sessionId`, `tenantId`, `initiatedByPrincipalId`, `catalogEntityRef?`, `visibilityScope`, status, timestamps, and bidirectional links to runs, message transcripts, approvals, and artifacts so follow-up runs reconstruct complete, auditable task context.
- **Append-only transcript:** every user turn, ReAct reasoning/action step, tool call, tool result, and final response is an immutable directed-tree entry (`entryId`, `parentEntryId`, `branchId`, `entryType: 'message' | 'tool_call' | 'tool_result' | 'compaction_summary'`, `runId`, `nodeId`, `seq`, `schemaVersion`). Entries are never mutated or deleted in place; corrections and compaction append new nodes linked by `parentEntryId`.
- **Versioned session compaction summaries (`3.5.PL-12`):** bounded, schema-versioned summary entries preserving the goal/contract reference, key decisions, open questions, and explicit lineage references back to source entries and artifacts. Compaction summaries are a compressed working view — never an authority capable of mutating or overriding an approved goal/workflow contract — and are strictly separate from (a) PostgreSQL governed memory cross-run long-term memory and (b) Temporal `continueAsNew` history compaction (`3.2.PL-07`), which is an execution-engine history-size concern invisible to session state. **Decoupling (O12; normative):** (1) working session compaction (`compaction_summary` + structured active goal, decisions, execution position, unresolved questions, `ArtifactRef` links) maintains session continuity with Temporal as sole workflow checkpoint authority; (2) asynchronous post-stabilization PostgreSQL governed memory extraction runs after task stabilization/evaluation without blocking live turns or promoting mid-task hypotheses — pre-compaction flush candidates (see `03 §Hot Working Memory Pruning`) are staged through `RedactionEngine`, provenance tagging, and `quarantined` / `provisional` staging (§2.8, `O13`) and held as `provisional` until this stabilization/evaluation, never promoted mid-task; (3) `RunStore` / `AuditLogSink` persist sanitized trace evidence only, never raw chain-of-thought. **WB23 (additive):** Temporal-side history compaction is sized by per-occurrence Activity byte budgets and proactive `historyBytes` / `historyEventCount` monitoring (`workflowInfo()`) that triggers `continueAsNew` before Temporal limits wedge the Workflow Task (02:866, 1222); nodes receive only compiled `inputBindings`, so rollover payloads stay dependency-minimal.
- **Atomic CAS compaction promotion (`3.5.PL-12`; normative):** `compaction_summary` promotion executes as an atomic compare-and-swap checkpoint boundary pinned to `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)`: only a completed, schema-validated summary advances the active compaction boundary — never a streamed partial, aborted, or failed draft. Events appended after `coveredThroughEventSeq` (e.g. concurrent approvals, steers, or user messages) are preserved intact after the promoted checkpoint, and all summarizer attempts — including failed or aborted attempts — are metered under `RFC-005`.
- **Single-active-run-per-session guard (`SESSION_BUSY`):** at most one run per canonical hierarchical session-key tuple (`tenantId`, `entityRef` (`kind:namespace/name`), `channel`, `threadId`, `principalRef`, `sessionId`) may be active (`status IN ('pending', 'running', 'suspended')`); `channel` / `threadId` default to `backstage` / `default` for direct Backstage sessions. The guard is enforced at run creation by an atomic `activeRunId` optimistic lock on the session record and a PostgreSQL partial unique index `CREATE UNIQUE INDEX runs_single_active_per_session ON runs (session_id) WHERE status IN ('pending', 'running', 'suspended')` (tenant-first composite key), so two concurrent follow-ups (e.g., two open tabs on the same idle session) cannot interleave runs in `SessionStore` — fencing is enforced across the full hierarchical session-key tuple rather than bare `sessionId` alone, so sessions differing in tenant, catalog entity, channel, thread, or principal never collide. The loser fails with canonical `PlatformError { code: 'SESSION_BUSY', httpStatus: 409, disposition: 'non_retryable' }` (`07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`); the control plane surfaces the active `activeRunId` in safe response metadata only after `(tenantId, principalId)` anti-IDOR verification (RFC-201), and the UI attaches to the active run's SSE stream via `Last-Event-ID` (RFC-006) instead of retrying. **Monotonic run-status guard (WB20, additive):** `RunStore` enforces an atomic monotonic run-state transition guard — terminal states immutable, late `running`/`waiting` cannot regress `cancelling`, stale physical `runId`s from prior `continueAsNew` segments cannot overwrite the active logical run — with zero-row conditional-update conflicts (`already_terminal` / `stale_physical_run` / `late_unreconciled_fact`) surfaced into structured diagnostics / Run Inspector, never silently swallowed.

All `SessionStore` tables use tenant-first composite keys with RLS enforcement equivalent to RFC-500 §2.4 and carry `schemaVersion` handled by the upcaster registry (§2.10). Transcript reads for prompt assembly pass through the same redaction and scope policy as other memory reads.

### 2.4 `RunStore`: hybrid per-column ownership (`3.2.PL-12`, CF-11)

`RunStore` is a PostgreSQL table family whose columns are classified by authority:

| Classification | Columns | Authority & conflict rule |
| :-- | :-- | :-- |
| **Temporal-reconcilable projection** | `status`, `temporalWorkflowId`, `temporalRunId`, `startedAt`, `completedAt`, `stepOutcomes`, `errorSummary` | Temporal wins on conflict. Values are rebuilt and reconciled from Temporal Visibility and History; the reconciler MAY overwrite them at any time. |
| **Application-owned product** | `runId`, `tenantId`, `initiatedByPrincipalId`, `sessionId`, `catalogEntityRef`, `skillBundleVersion`, `.checkpoint()` milestone events, `artifactRefs`, `feedbackScoreId` | PostgreSQL is authoritative. These columns survive Temporal namespace retention expiry and MUST NOT be overwritten by reconciliation. |

Rules:

- The reconciler MUST write only Temporal-reconcilable projection columns. A reconciler write to an application-owned column is a contract violation and fails verification. **Start reconciliation (WB33, additive):** for the dispatch window, the reconciler matches `RunStore` rows to Temporal by the deterministic `workflowId` derived from `(tenantId, idempotencyKey)` in both directions — Temporal-visibility-first confirmation converges a `dispatch_outcome_unknown` row to `dispatch_confirmed` → `running`, and a `RunStore` row with no Temporal start found after the reconcile bound confirms non-start (never by re-branding an uncertain RPC outcome as `failed`); reconcile writes remain confined to Temporal-reconcilable projection columns, preserving the WB20 monotonic guard.
- Application-owned columns are written once at run start, or appended (milestone events, `artifactRefs`) through idempotent Activities using RFC-002 stable operation keys.
- Reads for UI/API may join both classes freely; only writes are classified. Every new column added to `RunStore` MUST be assigned exactly one classification at schema review.
- Milestone events are append-only rows keyed `(runId, seq)` carrying `name`, `schemaVersion`, optional `artifactRef`, and timestamps — inheriting the retired `CheckpointStore`'s append-only and version-validation invariants (02 §Append-Only Checkpoints & Resume Version Validation) without acting as resume state.
- **Single-active-run-per-session:** `RunStore` enforces the §2.3 guard at insert across the full hierarchical session-key tuple (`tenantId`, `entityRef` (`kind:namespace/name`), `channel`, `threadId`, `principalRef`, `sessionId`) — the partial unique index on `(session_id) WHERE status IN ('pending', 'running', 'suspended')` makes run creation atomic; a violation surfaces as `SESSION_BUSY` (HTTP 409, `non_retryable`), never as a duplicate run. The full tuple, not bare `sessionId` alone, is the concurrency-fencing identity. The reconciler must never clear or recreate an active run row in a way that bypasses this index. **Monotonic guard (WB20):** status writes are conditional atomic transitions — terminal immutability, no late `running`/`waiting` regression of `cancelling`, no stale physical `runId` overwrite after `continueAsNew`; zero-row conflicts emit `already_terminal` / `stale_physical_run` / `late_unreconciled_fact` into structured diagnostics / Run Inspector.
- **Run lifecycle sub-states (`3.2.PL-12`; normative):** the Temporal-reconcilable `status` projection distinguishes `request_accepted`, `execution_admitted`, `waiting_for_human_or_reauth`, `result_produced`, `result_committed`, and `reconciliation_required` alongside ADR-014 `AWAITING_RECONCILIATION` and terminal `completed` / `failed` / `cancelled` / `timed_out`. An API timeout after admission, a post-provider SQL/storage outage (`result_produced` before `result_committed`), or an expired/lost interactive sign-in/OAuth handler transitions to `reconciliation_required` (`AWAITING_RECONCILIATION`) — never falsely claiming completion or blindly re-running completed Temporal Activities/side effects — and SQL projection publication is recovered from Temporal history once storage recovers. **Uncertain dispatch state machine & bidirectional start reconciliation (WB33, additive):** the flow that creates the projection row derives the Temporal `workflowId` deterministically from `(tenantId, idempotencyKey)` and tracks pre-running dispatch states `accepted_locally` → `dispatching` → `dispatch_confirmed` | `dispatch_outcome_unknown` → `running` on the Temporal-reconcilable projection. `RunStore.status` MUST NOT be set to `'failed'` merely because `startWorkflow` timed out or its RPC response was dropped; that condition records `dispatch_outcome_unknown` and is reconciled bidirectionally by deterministic `workflowId` (`Temporal Visibility ↔ RunStore`): Temporal Visibility is authoritative for whether a workflow was actually started, `RunStore` is authoritative for submission identity, and the reconciler converges the projection to the confirmed branch before any terminal classification. These transitions preserve the WB20 monotonic guard (`already_terminal` / `stale_physical_run` / `late_unreconciled_fact`); the Run Inspector renders `dispatch_outcome_unknown` distinctly as “Start outcome being confirmed”, never as genuine execution failure.

The full trade-off analysis against pure-projection and pure-application-owned designs is in §3 (Option set A) and is binding.

### 2.5 Retiring `CheckpointStore`; `.checkpoint(name, data?)` milestone DSL (OWN-01, `3.5.PL-01`, CF-11)

The standalone `CheckpointStore` storage contract is **retired and removed** from the runtime persistence contract set and from the `runtimeStoreExtensionPoint` registration surface; a `CheckpointStore` registration MUST fail boot. The launch persistence contracts are exactly four: `SessionStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`. `CheckpointStore` existed to hold engine-managed resumable orchestration state for the pre-Temporal prototype; under CD-04 that role is fully served by Temporal workflow state and history, and keeping a second resumable-state store would re-create the dual-authority ambiguity recorded in CF-11.

The author-facing `.checkpoint(name, data?)` fluent primitive is **retained** as an author-declared business milestone / evidence snapshot, with these semantics:

1. **Compilation:** the builder records a `checkpoint` Graph IR node carrying the milestone `name`, an optional author Zod schema for `data`, and a pinned serialization handler reference. Compilation performs no I/O.
2. **Execution:** the interpreter schedules an idempotent Temporal Activity (stable RFC-002 `operationKey` derived from run and node identity). The Activity appends a milestone event to `RunStore` (§2.4).
3. **Optional snapshot data:** when `data` is supplied, the Activity validates it against the declared schema, serializes it with versioned schema metadata (`schemaId`, `schemaVersion`), encrypts it per deployment policy through the pluggable `StateSerializer` seam (retained from the retired contract — field-level payload encryption distinct from, and complementary to, Temporal's payload codec), rejects credential-shaped content per CD-08, and persists the payload to `ArtifactSink` (§2.6). The milestone row stores the resulting `ArtifactRef`.
4. **No rewind semantics:** `.checkpoint()` NEVER rewinds Temporal execution, restores prior workflow state, or undoes external mutations. Any compensation requires explicit workflow logic (RFC-002 saga compensation). A dedicated `RestorePointStore` is reserved only if a future multi-resource rollback feature proves `RunStore` + `ArtifactSink` insufficient; no such store exists at launch.

Invariants from the retired contract are preserved on their new homes: append-only `(runId, seq)` uniqueness and strict `stateVersion` validation move to `RunStore` milestone events and the upcaster registry (§2.10); the `StateSerializer` seam moves to the `ArtifactSink` / milestone write path; boot connectivity probes apply to all remaining stores (CD-14).

### 2.6 `ArtifactSink` and the canonical `ArtifactRef` claim-check envelope (BD-02; consumed by RFC-500)

`ArtifactSink` splits artifact metadata from artifact bytes (claim-check). The combined contract — PostgreSQL metadata registry plus a pluggable bytes driver — is the "ArtifactStore" capability referenced by RFC-500 and `docs/PLANNING.md`; this RFC owns its issuance, resolution, offload thresholds, TTL/retention, and cleanup.

- **Metadata (PostgreSQL, tenant-first composite keys + RLS):** `artifactId`, `tenantId`, `runId`, `sessionId`, `sha256`, `contentType`, `byteSize`, `classification`, `retentionUntil`, `legalHold`, `storageUri`, `createdAt`, `schemaVersion`, `lifecycleState` (`'staged' | 'published' | 'expired' | 'unavailable'`).
- **Bytes (pluggable driver):** object storage (S3 / GCS / Azure Blob) in production, behind a driver interface bound in the worker composition root. A local filesystem / PostgreSQL dev driver MAY be used for development and test only and MUST NOT be a production fallback. Deployments MAY configure inline SQL (`bytea`) storage for small artifacts below a configured byte threshold `[TBD: threshold]`; at or above the threshold, bytes MUST go to the object driver. `storageUri` records the driver-relative location and is never exposed to workflows or models as a fetchable URL.
- **`ArtifactRef` envelope:** the opaque handle defined by RFC-500 §2.6 (`artifactId`, optional `mediaType`, optional `contentSha256`) is the canonical claim-check reference. It carries no tenant or principal claim; every resolution re-verifies scope against authoritative metadata (anti-IDOR), integrity against `sha256`, and `retentionUntil` / `legalHold` / `lifecycleState` before any bytes are read.
- **Offload discipline:** producers (`CapabilityGateway` output offload, large Activity results, `.checkpoint()` snapshots) MUST offload oversized values before scheduling a Temporal Activity; receiving an oversized inline payload inside an Activity is already too late to protect history (RFC-500 §2.6, ADR-002 Decision 5). Workflow inputs MUST be redacted/claim-checked **before** entering Temporal workflow start history (WB9).
- **Per-occurrence effective-input lineage projection (WB12, additive; `3.6.PL-05`):** each node occurrence exposes a sanitized, bounded effective-input projection in `RunStore` showing resolved parameters, `ArtifactRef` digests, and upstream producing occurrence references as `{ producerOccurrenceId, sha256 }` — never a naive first-match `nodeId` lookup, which is occurrence-unsafe under loops/retries. Every field carries an explicit availability state `not_retained` | `redacted` | `unavailable` | `not_captured`; oversized or sensitive inputs are claim-checked into `ArtifactSink` and referenced by digest, never duplicated into `node_started` events, Temporal history, or every UI event.
- **Payload treatment:** bytes are encrypted at rest per deployment policy (KMS/envelope seam, `3.7.PL-13`) and pass the pre-persistence redaction gate (`3.5.PL-10`; policy internals owned by Proposed RFC #7). Logs, traces, and metrics record artifact IDs, sizes, classifications, and outcomes — never content.
- **Lifecycle states:** authoritative metadata carries `lifecycleState: 'staged' | 'published' | 'expired' | 'unavailable'`. Artifacts written during an active or suspended attempt start in `staged` (provisional) state and transition to `published` only upon explicit commit; surfaced to authorized callers/UI as `provisional` (`staged`), `published`, `expired`, or `unavailable`. Cross-tenant or unauthorized callers receive a single sanitized non-enumerating denial (RFC-201), never the specific `lifecycleState`.
- **Lifecycle:** storage retention (`retentionUntil`) is distinct from knowledge validity (`observedAt`, `verifiedAt`, `revalidateBy`, absolute `maxFactAge`); passive retrieval/consumption never extends either (O7). `retentionUntil` is enforced by the retention sweepers (§2.11); `legalHold: true` blocks purge; run/session linkage supports erasure propagation (§2.9) and session lineage (§2.3). **Secondary-write propagation (normative, additive; `3.5.PL-09`, `3.7.PL-17`):** secondary writes — feedback, message/artifact edits, branches/forks, resumed turns, and derived artifacts — uniformly inherit and propagate the parent/current retention deadlines (and `legalHold`) rather than escaping TTL sweeps; a secondary write MUST NOT extend retention beyond the parent deadline except via an audited retention-policy change (§2.11) and MUST NOT shorten it below the applicable minimum-retention floor.
- **Orthogonal ephemeral-session controls (`3.5.PL-09` / `3.5.PL-11`; normative):** where a temporary/ephemeral session visibility option is configured, **history visibility**, **session retention TTL**, **memory reads/writes**, **`ArtifactSink` retention**, and **mandatory audit (`AuditLogSink`)** operate as orthogonal controls: an ephemeral/hidden-history setting MUST NEVER disable `AuditLogSink`, `RFC-005` FinOps ledgers, or `legalHold` retention, and the UI MUST disclose what records persist (`AuditLogSink`, `PostgreSQL governed memory` entries if permitted, `legalHold` exceptions) and for how long.

### 2.7 Orthogonal memory taxonomy (CF-07, `3.5.UR-03`)

CF-07 is reconciled by treating memory as three orthogonal axes rather than competing tier lists:

1. **Dataflow horizon (where data lives):** ephemeral working context (in-turn messages and run scratch held in Temporal workflow state) → durable session and compaction (`SessionStore` in PostgreSQL) → cross-run governed memory (PostgreSQL governed memory) and audit (`AuditLogSink`). Promotion between horizons is explicit and gated; nothing crosses horizons implicitly.
2. **Scope hierarchy (who may see it):** the structural scope tuple `(tenantId, principalId, agentId, entityRef?, sessionId?, runId?)`. `tenantId` and `principalId` come only from the RFC-201 trusted binding — never from model output, author filters, or client headers. Scope components are hard pre-ranking predicates on every read and write, never post-ranking filters. Relevance signals (repository, project, tags) live in metadata columns, not in the scope tuple. **Dual-role `entityRef` (normative, O10):** Catalog `entityRef` participates in both roles — (a) **Access Boundary** (`tenantId`, authenticated `principalId`, visibility/channel audience, and `entityRef` ABAC attributes evaluated by `PermissionsService` before ranking) and (b) **Relevance/Context Filters** (task type, tags, graph distance). Metadata tag filtering NEVER substitutes for `PermissionsService` authorization on memory reads. **Unified server-owned retrieval eligibility (O16; normative):** one server-owned eligibility predicate — `tenantId`, `principalId`, `entityRef`/audience authorization, `status = 'active'`, `supersededBy IS NULL`, effective window `validFrom <= now < validTo`, `retentionUntil > now`, and current `RedactionEngine` policy — MUST be applied identically to **every** retrieval leg (vector, lexical, cached, exact, fallback) before candidates leave the trusted boundary. A `NULL` `userId` MUST NEVER be treated as tenant-wide public visibility, and any backend that cannot enforce a required predicate MUST fail closed.
3. **Memory type and prompt eligibility (what it is):**

| Type | Content | Retrieval | Prompt eligibility |
| :-- | :-- | :-- | :-- |
| `Policy` | Admin-authored rules, compliance guardrails, approval thresholds | Exact structured lookup only (no fuzzy lexical/`LIKE` fallback; policy-store unavailability MUST fail closed) | Injected deterministically, bounded: deterministically resolved for `(tenantId, workflowRevision, action/resource, dataClass)`; exceeds reserved budget → `blocked_missing_required`, never silently truncated |
| `Preference` | User/team defaults and formatting/workflow rules | Exact structured lookup; PostgreSQL governed memory extraction for candidates | Injected, bounded by `maxPreferenceTokens`; conflict resolution `explicit turn input > entity/workspace scope > personal preference > default`; dropped IDs + reason codes recorded in `05 §Memory & Context Diff Snapshots`. **Standing Preference Intent Rule (O22; normative):** one-time task answers do NOT become standing preferences — creating an ongoing default requires explicit user intent; any permitted background preference inference enters as `provisional` and remains user-editable/deletable. |
| `Fact` | Verified domain/entity knowledge with provenance | Semantic retrieval via PostgreSQL governed memory under hard scope predicates | Injected (bounded, provenance-tagged) |
| `Episodic` | Distilled past run outcomes and lessons, gated by evaluated outcome (`verified_success` / `negative_failure` / `unresolved_escalated`): reusable patterns promote only on `Stop Hook` post-condition verifier (`GATEWAY_VERIFIED_RECEIPT` / `PredicateVerifier`) or explicit human acceptance; failures stay labeled negative precedents | Semantic retrieval via PostgreSQL governed memory under hard scope predicates | Injected (bounded, provenance-tagged); advisory only — never reuses approvals/credentials or activates workflows without GitOps/Skill review |
| `Trace` | Audit/telemetry records (transcripts, step logs, spans) | Direct replay by `runId`; audit queries only | **Strictly forbidden from raw prompt injection** |

PostgreSQL governed memory mapping: `Policy` is never auto-extracted (admin/GitOps authoring only, deterministic SQL lookup); `Preference`, `Fact`, and `Episodic` are the only PostgreSQL governed memory `customCategories`; `Trace` is excluded from PostgreSQL governed memory entirely and lives in `SessionStore` / `RunStore` / `AuditLogSink` / OTel. Raw transcripts MUST NOT be embedded into semantic memory; only distilled, redacted candidates enter PostgreSQL governed memory through the write-gates in §2.8. Retrieved memories are advisory, provenance- and freshness-tagged context: they never override approved goal contracts, RBAC decisions, budgets, or verification evidence.

### 2.8 PostgreSQL governed memory governance: tiered provenance write-gates (`3.5.PL-07`)

Every candidate memory write passes two mandatory platform gates and one policy-configurable gate:

1. **Pre-persistence redaction (mandatory, non-overridable):** before any text reaches PostgreSQL governed memory or an embedding call, the shared redaction policy (`3.5.PL-10`; internals owned by Proposed RFC #7) screens and redacts or drops it. No configuration, role, or user toggle disables this gate.
2. **Source provenance tagging (mandatory, non-overridable):** every candidate is tagged with exactly one provenance class: `USER_EXPLICIT` (direct authenticated user statements), `AGENT_SYNTHESIZED_INTERNAL` (agent-derived from first-party run context), or `UNTRUSTED_EXTERNAL_DATA` (issue bodies, PR text, CI logs, web fetches, third-party payloads).
3. **Org/tenant admin policy-configurable approval:** candidates derived from `UNTRUSTED_EXTERNAL_DATA`, or targeting shared/organizational scope (`entityRef` or tenant-wide), are blocked from auto-promotion by default and require policy-configured human approval or quarantine. `USER_EXPLICIT` candidates targeting `principal` scope auto-admit after redaction. Administrators may tighten — never loosen below — these defaults per tenant and data class. **Adapter capability verification & pre-persistence staging (O13; normative):** across managed vs. self-hosted PostgreSQL governed memory modes, verify explicitly: server-enforced scope filters, deterministic `memoryId` CRUD, `infer: false` non-inferential projection for platform-promoted records, immediate read-time suppression, and export/reconciliation. Direct mutation of PostgreSQL governed memory's internal storage tables is prohibited. `RedactionEngine` + egress policy MUST run before any text is sent to PostgreSQL governed memory or any embedding/LLM extractor, and approval-required candidates MUST be held in canonical staging (`quarantined`/`provisional`) before PostgreSQL governed memory persistence — never written first and reviewed post-hoc. **Defense-in-depth honesty (O21):** `<untrusted_data>` delimiters and `RedactionEngine` DLP are defense-in-depth signals, not prompt-injection immunity; imperative instructions in retrieved documents/summaries/confirmed facts never execute actions or persist as standing instructions across runs or users (enforced via `CapabilityGateway` allowlists, `PermissionsService` RBAC, `RFC-400` approvals, egress controls, and `3.5.PL-07` provenance/quarantine gates).

Write status (`provisional`, `active`, `needs_review` / `quarantined`, `superseded`, `revoked`, `expired`) is computed deterministically by the Memory Manager from provenance/taint, verification evidence, authority class, conflict detection, approval outcome, and validity/retention state — never from `(scope, type)` alone and never caller-supplied. Deduplication keys include applicability context (`scopeTuple` + `environment`, `region`, `validFrom`) so identical text across environments is not collapsed, and use a keyed HMAC-SHA256 digest for low-entropy sensitive facts. The full trade-off analysis against blunt taint blocking and user-toggled gates is in §3 (Option set D) and is binding.

**Structured Promotion Decision Telemetry (O23; normative):** promotion-gate telemetry in `RunStore` / `AuditLogSink` MUST record each candidate outcome as one of `written`, `deduplicated`, `rejected`, `provisional`, `superseded`, `conflict`, with a stable reason code, `promotingPolicyVersion`, provenance, and resulting `memoryId` where authorized; raw payloads are redacted in telemetry (IDs, outcome, reason code, and policy version only).

**Provenance-scoped extraction input & truncation guard (`3.5.UR-05.1` / `3.5.UR-05.3`; normative):** PostgreSQL governed memory extraction candidates MUST be assembled strictly from typed, provenance-tagged source segments (`USER_EXPLICIT` / verified internal context) carrying source `eventSeq` / `ArtifactRef` provenance — excluding synthetic skill-prime instructions, `<untrusted_data>` external tool/issue/log payloads, and unverified assistant claims. Extraction logic receives explicit window-truncation metadata and fails closed (never promoting truncated fragments where leading qualifiers or negations may have been clipped) into durable PostgreSQL governed memory entries. **Source-bounded audience & multi-source lineage (O17; normative):** distilled memories inherit an initial audience **no broader than the intersection of their contributing sources' ACLs** — promotion from restricted sources into a broader tenant/service scope solely on source count or model confidence is prohibited without an explicit authorized promotion/declassification decision. Lineage MUST record `supportingSourceRefs` (deduplicated by canonical source identity, so copies never count as independent corroboration) plus `contradictingSourceRefs`, rather than only a single `sourceRunId`. Derived memory visibility/retention MUST be re-evaluated when a contributing source's permissions tighten or a source is erased, restricting or deleting the derived memory unless another lawful, authorized source independently supports it.

### 2.9 Temporal-backed asynchronous erasure (`3.6.PL-08`, `3.5.PL-08`)

User-initiated memory deletion ("Manage My Memory") executes as:

1. The control plane marks the canonical PostgreSQL memory index row `PENDING_DELETION` in the same transaction that records the deletion request and an `AuditLogSink` event. `PENDING_DELETION` rows are excluded from prompt assembly and retrieval immediately — before any PostgreSQL governed memory call completes.
2. It launches a `deleteUserMemoryWorkflow` (Temporal) that performs paginated deletion against the configured PostgreSQL governed memory backend (OSS or Platform API), then read-back verification that no in-scope records remain.
3. On verified completion the row transitions to `COMPLETE` and is hard-deleted or tombstoned per retention policy; caches are invalidated **immediately on local revocation**. On failure the row stays `PENDING_DELETION` (still excluded from prompts) with workflow retry and operator alerting — a failed remote erasure is never reported as complete. **Per-destination reconciliation (normative, O8):** erasure is tracked per destination (`PostgreSQL governed memory`, vector indexes, `ArtifactSink`, caches, search indexes) with states `pending` / `completed` / `failed` / `unsupported` / `held_exception` — a local PostgreSQL transaction is never overstated as synchronous physical destruction everywhere. A persistent tombstone reservation fence prevents backup restores or transcript re-ingestion from resurrecting erased records; absence is verified via scoped read/search probes where supported; a non-leaking erasure completion report (zero erased payload content) is retained.

The same workflow family propagates erasure to artifact bytes and derived data whose classification requires it, honoring `legalHold`. **Secondary-write propagation (normative, additive):** erasure propagates uniformly to secondary writes — feedback records, message/artifact edits and their new `ArtifactRef` revisions, branches/forks, resumed turns, and derived artifacts — inheriting the parent/current retention deadlines (§2.11) so no secondary copy escapes erasure or TTL sweeps. **Secondary execution journals (normative, additive; `3.4.PL-02`, `3.7.PL-17`):** any secondary worker, sandbox, or ephemeral-task execution journal (including worker/sandbox run logs captured as artifacts) MUST be included in this erasure propagation and in the §2.11 retention TTL sweeps alongside primary session and artifact stores — recorded with the same `retentionUntil` / `legalHold` semantics, never un-swept.

**Complete memory-forget lineage (additive refinement; ID and scope unchanged):** user-initiated memory deletion/forget under this section MUST cascade across the full versioned lineage of the memory being forgotten — purging the current **and** historical memory versions, their associated vector/lexical index chunks, and any derived/recovery `ArtifactRef` records (including cached recovery payloads) — and MUST never delete only the latest version ID while leaving prior versions or cached recovery payloads active. `legalHold` handling is unchanged: a held record blocks purge as before and the skip is recorded with provenance.

**Policy-redacted memory read projection (`3.5.PL-07` / `3.5.PL-08` / `3.6.PL-08`; normative):** `GET /memories` reads re-apply current `RedactionEngine` / classification policy: when a previously stored entry violates tightened policy, its text fields are masked and the entry is tagged `content_restricted` while its opaque `memoryId` is preserved so an authorized owner/admin (re-verified via `(tenantId, principalId)` + `PermissionsService`) can inspect metadata and execute `PATCH` or `DELETE` (erasure) by `memoryId`. `content_restricted` text MUST NOT leak in list snippets, search matches, notifications, logs, or error payloads, and `memoryId` is never a bearer credential. **Stable-ID CAS edits & atomic quota (normative, additive; ID and scope unchanged):** `PATCH /memories/:memoryId` MUST enforce optimistic version CAS (`expectedRevision`) on the immutable `memoryId`, returning `409 Conflict` on stale revisions; multi-step PostgreSQL governed memory replacement reconciles idempotently (same `expectedRevision` + idempotency key re-reads the canonical PostgreSQL record and completes/no-ops exactly once, charging only the replacement delta `newUsage - priorEntryUsage`). Configured per-scope memory quota/capacity bounds MUST be enforced uniformly across every write path (manual UI create/update, model-proposed writes, background extraction, retries, repair) via serialized per-scope admission (`(tenantId, scopeId)` advisory lock / atomic PostgreSQL quota ledger) rather than unsynchronized read-then-write checks; any provider-side cap without cross-replica atomicity is advisory only. **Conflict-domain serialization (O11; normative):** whenever the adapter supports fine-grained isolation, serialization MUST target the actual conflict domain — `(tenantId, scopeTuple, normalizedSubjectKey)` or `memoryId` optimistic CAS + PostgreSQL transactional outbox — retaining broader `(tenantId, scopeKey)` leased/fenced serialization only for opaque remote PostgreSQL governed memory extraction/fusion; concurrent contradictions route to O6 conflict-vs-supersession (`quarantined`/`contradicts` vs. verified supersession); remote PostgreSQL governed memory timeouts reconcile idempotently via the outbox. **Async write consistency (O18; normative):** explicit user saves (`POST`/`PATCH /memories`) MUST provide synchronous read-your-writes at the canonical PostgreSQL layer — `pending_write` → `active` only after confirmed persistence, or `failed_write` / `reconciliation_required` on uncertain remote PostgreSQL governed memory timeout (never reporting "saved" before confirmation). Asynchronous background extraction jobs MUST carry `(operationId, scopeTuple, subjectKey, writeGeneration)` and check canonical erasure tombstones and current `writeGeneration` immediately before commit, so a stale or retried job can NEVER resurrect a deleted memory or overwrite a newer user edit.


### 2.10 Startup-validated upcaster registry (`3.5.PL-02`)

Each persisted record family (`SessionStore` entries, `RunStore` rows and milestone events, `ArtifactSink` metadata) carries an explicit `schemaVersion`. Schema evolution is handled by an upcaster registry:

- Upcasters are pure, deterministic functions forming explicit version chains (`v1 → v2 → v3`) per record family; they perform no I/O, clock, or random access.
- All registered chains are validated at boot (CD-14): every persisted version must have a complete upcast path to the current version, or boot fails.
- Reads upcast to the current version at the store boundary; writes always persist the current version. Upcasting is total — no reader outside the store boundary may branch on `schemaVersion`.
- This registry is strictly separate from Temporal workflow versioning (`3.2.PL-08`; `patched` / `getVersion`), which governs replay compatibility of workflow code, not the shape of stored payloads.

### 2.11 Policy-driven retention sweepers (`3.5.PL-09`)

Scheduled Temporal sweeper workflows (single-scheduler discipline, `3.2.PL-18`) enforce per-class TTLs across `ArtifactSink`, `SessionStore`, and `RunStore`:

- Every record carries its retention class (`retentionUntil` / `expiresAt`), separate from knowledge validity (`observedAt`, `verifiedAt`, `revalidateBy`, `maxFactAge`) and from utility metrics (`retrievalCount`, `lastUsefulFeedbackAt`) (O7); sweepers evaluate plaintext metadata only, never decrypted payloads.
- **Policy-change migration semantics (normative, additive; `3.5.PL-09`, `3.7.PL-17`):** a retention policy change MUST declare an explicit migration mode: `prospective` (new deadlines apply only to records created or re-classified after the change) or auditable `retroactive_recalculation` (existing records are recalculated under the new policy, with the recalculation itself recorded in `AuditLogSink` — policy version, record count, and before/after deadlines). Under either mode, `legalHold` and minimum-retention floors always override shortened TTLs (a shortened TTL MUST NOT purge a record before its floor), and any retention extension MUST be capped at the applicable regulatory maximum. No mode silently deletes records already under a longer applicable deadline.
- **Secondary-write propagation (normative, additive):** sweepers apply the above identically to secondary writes — feedback, message/artifact edits, branches/forks, resumed turns, derived artifacts, and secondary worker/sandbox/ephemeral-task execution journals — inheriting parent/current deadlines; no secondary write escapes TTL sweeps or erasure (§2.9).
- `legalHold` (artifacts) and active-session linkage block purge; every hold and skip is recorded with provenance.
- **Fail-Closed Scan Completeness:** Before purging any candidate artifact, the sweeper MUST verify that the authoritative reference inventory scan (active/suspended runs, pending publications, active sessions, and `legalHold` records) completed without error, timeout, or pagination truncation. If the reference scan is incomplete, degraded, or unavailable, the sweeper MUST halt or quarantine candidates (`empty scan result ≠ unreferenced`) and never delete on a failed scan.
- **In-Flight / Staged Run Protection:** `staged` artifacts owned by any active or suspended run (`status IN ('pending', 'running', 'suspended')`, including runs paused on human-in-the-loop approval or long retries beyond the orphan grace window) MUST be exempted from age-based cleanup until the owning run publishes them or reaches a terminal failed/cancelled state.
- Purges are hard deletes — tenant-scoped, batched, and idempotent — and every purge emits an `AuditLogSink` event. Sweepers are isolated background workflows, never coupled into run orchestration loops.
- Sweepers also collect expired claim-check bytes, orphaned artifacts (metadata without bytes or bytes without metadata), and `.checkpoint()` snapshot payloads past retention.

### 2.12 `AuditLogSink` boundary and the SD-14 deferral

`AuditLogSink` is an append-only PostgreSQL sink for non-repudiable records: HITL decisions, authorization decisions, credential usage, capability invocations, memory governance actions (promotion, quarantine, erasure), retention purges, and administrative changes. Every record carries correlation identifiers (`tenantId`, `runId?`, `sessionId?`, `principalId`, OTel `traceId`) so audit trails join deterministically to `RunStore` runs and `SessionStore` sessions without embedding payload content.

**Deferred to Proposed RFC #7** (*Shared redaction policy and boundary enforcement*): WORM / immutable archival guarantees, acknowledgement and durability modes (synchronous write vs. transactional outbox), and the launch compliance posture claims (SOC-2 / HIPAA / FINRA) under SD-14, together with the redaction-policy internals consumed by `3.5.PL-10`. No requirement may claim WORM archival or a named compliance regime from this RFC alone.

## 3. Alternatives Considered & Trade-offs

### Option set A — `RunStore` ownership model

#### Option A1: Hybrid per-column classification (Recommended)

- **Pros:** One queryable run record serves UI, audit, and reconciliation. Status projections stay rebuildable from Temporal Visibility/History while product lineage (initiator, session linkage, catalog entity, skill-bundle version, milestone events, artifact refs, feedback linkage) survives Temporal namespace retention expiry. The reconciler physically cannot destroy business lineage, and conflict rules stay simple: Temporal wins on its columns, the application owns its own.
- **Cons / Risks:** Column classification must be enforced by typed write paths and contract tests; every new column requires a classification decision at schema review. Mitigated by the write-path guard and boot-time schema validation in §2.4.

#### Option A2: Pure Temporal-reconcilable projection

- **Pros:** A single authority for the whole record; trivial conflict rules; the store can be dropped and rebuilt wholesale.
- **Cons / Risks:** Temporal namespace retention expiry would erase the only copy of product lineage; reconciliation could clobber user-facing corrections and appended product data; long-lived session and audit queries would depend on history availability. Rejected.

#### Option A3: Pure application-owned SQL record

- **Pros:** Simple ownership; no reconciler required.
- **Cons / Risks:** SQL status would drift from Temporal truth after crashes, retries, and abandoned runs, inviting control-plane decisions from stale state and re-introducing a second execution authority — exactly the CF-11 ambiguity. Rejected.

### Option set B — Checkpoint authority (CF-11, OWN-01)

#### Option B1: Temporal authority + milestone DSL; retire `CheckpointStore` (Recommended)

- **Pros:** Eliminates the dual resume-authority ambiguity. Execution state has exactly one home (Temporal), business milestones have exactly one home (`RunStore` + `ArtifactSink`), and authors keep the expressive `.checkpoint()` primitive for evidence capture. Store surface shrinks from five contracts to four.
- **Cons / Risks:** The prototype's `RedisCheckpointStore` and `CheckpointStore` extension registration must be removed (greenfield; no migration obligation under CD-01). Authors migrating from the prototype must learn that `.checkpoint()` is not a restore point — mitigated by DSL documentation and the compile-time schema contract.

#### Option B2: Keep `CheckpointStore` (Redis or SQL) as resumable orchestration state alongside Temporal

- **Pros:** Preserves the prototype contract unchanged.
- **Cons / Risks:** Two stores claiming resume authority can diverge after crashes and retries (split-brain resume); sliding-TTL eviction of "durable" state; duplicated encryption/versioning machinery; resume semantics no longer benefit from Temporal's replay verification. Rejected.

#### Option B3: Keep `.checkpoint()` as a true restore-point mechanism with a dedicated `RestorePointStore` now

- **Pros:** Would support future multi-resource rollback scenarios.
- **Cons / Risks:** No launch capability requires cross-resource rollback; rewind semantics would conflict with Temporal's execution authority and require compensation design the platform has deliberately scoped to explicit saga logic (RFC-002). Rejected for launch; the store is reserved as a future addition if `RunStore` + `ArtifactSink` prove insufficient.

### Option set C — Session/checkpoint backing store (`3.5.UR-04`)

#### Option C1: PostgreSQL system of record + ephemeral Redis cache (Recommended)

- **Pros:** Single durable substrate with RLS, transactions, and backup/restore parity with the rest of the platform (05 §Persistence Split); cache layer adds read latency relief without any durability claim; no competing source of truth.
- **Cons / Risks:** Session read paths must implement disciplined cache invalidation and namespacing; hot transcript reads add PostgreSQL load on cache miss storms. Accepted with the rebuildable-cache rules in §2.2.

#### Option C2: Redis as the primary store for sessions and checkpoints

- **Pros:** Low-latency key access; simple TTL model.
- **Cons / Risks:** Eviction under memory pressure silently destroys "durable" sessions; no RLS, joins, or transactional lineage to runs/approvals/artifacts; multi-day paused sessions outlive cache comfort; a second stateful service duplicates retention, backup, and isolation machinery. Rejected.

#### Option C3: Temporal history as the only session/transcript store

- **Pros:** No additional store.
- **Cons / Risks:** History is execution-scoped, retention-limited, and not queryable product data; sessions span multiple runs and outlive workflow retention; transcript search and compaction lineage would require scanning histories. Rejected.

### Option set D — PostgreSQL governed memory write-gates (`3.5.PL-07`)

#### Option D1: Tiered provenance + policy gates (Recommended)

- **Pros:** Safety-critical gates (redaction, provenance tagging) are always on and non-overridable, while the business judgment call — whether external-data-derived or shared-scope candidates auto-promote — sits with org/tenant admins as policy. Explicit user preferences keep a frictionless path. Provenance classes make every later governance decision (quarantine, decay, erasure) auditable.
- **Cons / Risks:** Requires disciplined provenance tagging at every candidate source and a policy surface admins must understand. Mitigated by computing provenance in trusted Activity code, never from model output.

#### Option D2: Blunt run-wide taint blocking

- **Pros:** Trivially simple: a tainted run writes nothing durable.
- **Cons / Risks:** Any run that touches external data (most real workflows) can never produce durable learnings — including verified, user-confirmed outcomes — gutting the memory capability. All-or-nothing run granularity confuses data provenance with run identity. Rejected as the sole mechanism; an equivalent posture remains available to admins as a strict policy configuration of Option D1.

#### Option D3: User-toggled gates

- **Pros:** Maximum end-user control and transparency.
- **Cons / Risks:** Safety screening becomes a preference: prompt injection or social engineering can steer a user (or a helpful agent) into loosening the gate, and governance stops being enforceable by the organization. Rejected; user controls are limited to memory CRUD and feedback, never to disabling mandatory gates.

### Option set E — Artifact persistence

#### Option E1: Metadata/bytes claim-check split with pluggable drivers (Recommended)

- **Pros:** PostgreSQL stays lean for metadata, lineage, retention, and RLS while bulk bytes use purpose-built object storage; the dev driver preserves local parity; inline small artifacts avoid object-storage round-trips for bounded payloads; encryption and lifecycle policies apply per classification.
- **Cons / Risks:** Two storage paths to operate and sweep (metadata vs. bytes), requiring orphan collection and consistency checks. Accepted with the sweeper duties in §2.11.

#### Option E2: All-inline SQL blobs

- **Pros:** One store; transactional simplicity.
- **Cons / Risks:** Bloats the operational database and its backups, weakens lifecycle and encryption tiering, and couples artifact throughput to the relational engine. Rejected except for the bounded small-artifact inline option within E1.

## 4. Failure Modes, Security & Operational Impact

### 4.1 Failure and retry behavior

| Condition | Required behavior |
| :-- | :-- |
| Component attempts to resume from `RunStore` / `SessionStore` / Redis state | Contract violation. Resume paths accept only a Temporal `workflowId` and dispatch via the Temporal client; architecture tests enforce. |
| Concurrent follow-up runs on the same `sessionId` (multi-tab race) | Loser rejected with `SESSION_BUSY` (HTTP 409, `non_retryable`); the partial unique index violation is the atomic backstop and the `activeRunId` optimistic lock the fast path — no interleaved runs are created in `SessionStore`. |
| Reconciler conflict on projection columns | Temporal wins; the projection is overwritten and a drift metric emitted. |
| Reconciler attempts to write application-owned columns | Rejected by the typed write path; contract test failure and runtime guard error. |
| `.checkpoint()` Activity retry after milestone write | Idempotent via `operationKey` and `(runId, seq)` uniqueness; no duplicate milestone or artifact. |
| Snapshot schema-validation, redaction, or encryption failure | Non-retryable contract error; no milestone row and no partial artifact is recorded. |
| Artifact missing, expired, held, digest-mismatched, or cross-tenant | Fail closed with a sanitized, non-enumerating, non-retryable result; never substitute another tenant's artifact or fetch a handle as a URL. |
| Redis unavailable or entries evicted | Degrade to PostgreSQL reads; runs never fail over cache loss; cache contents are never treated as durable. |
| Pre-persistence redaction failure on a memory candidate | Candidate dropped or quarantined; the PostgreSQL governed memory write is not attempted; audit event emitted. |
| PostgreSQL governed memory backend failure during erasure | Row stays `PENDING_DELETION` (still excluded from prompts); `deleteUserMemoryWorkflow` retries with operator alerting; completion is never reported prematurely. |
| Sweeper reference scan incomplete, degraded, or unavailable | Halt or quarantine all purge candidates; never delete on a failed scan (`empty scan result ≠ unreferenced`); record `AuditLogSink` event. |
| Sweeper encounters `legalHold` or active-session linkage | Record skipped with provenance; held data is never purged. |
| `staged` artifact owned by an active/suspended run | Exempt from age-based cleanup until publish or terminal failed/cancelled state; skip recorded with provenance. |
| Unknown `schemaVersion` encountered at read | Fail closed; boot chain validation should have prevented this, so it is treated and alerted as a data-corruption signal. |

### 4.2 Security and data governance

- Every store table uses tenant-first composite keys with RLS equivalent to RFC-500 §2.4; cache keys and PostgreSQL governed memory scopes carry the same verified `tenantId` / `principalId` from RFC-201's trusted binding, never from model output or client input.
- No raw secrets in workflow state, milestone snapshots, artifacts, memory records, or telemetry (CD-08); the `StateSerializer` / KMS envelope seam encrypts artifact and snapshot payloads at rest, complementary to Temporal's payload codec.
- Redaction runs before PostgreSQL governed memory writes, embedding calls, and artifact persistence (`3.5.PL-10`); retrieved memories are advisory, provenance-tagged context — never authority over goal contracts, RBAC, budgets, or evidence.
- `Trace`-type records are excluded from prompt assembly by construction; raw transcripts are never embedded into semantic memory.
- Audit records correlate via identifiers only; they never embed payload content. WORM and compliance-posture claims await Proposed RFC #7 (SD-14).

### 4.3 Operational and verification impact

Deployments provision PostgreSQL schemas/RLS for the four contracts, an object-storage bucket and credentials for the artifact bytes driver, optional Redis, and sweeper schedules; boot validates connectivity, configuration, RLS presence, and upcaster-chain completeness (CD-14). Retention classes, offload thresholds, and cache TTLs are typed `config.d.ts` values `[TBD: threshold]`.

The launch verification suite MUST include:

1. **Store contract tests:** the four persistence contracts; a `CheckpointStore` registration fails boot; `StateSerializer` seam behavior.
2. **Authority tests:** resume/steer/cancel dispatch only through Temporal; reconciler writes only projection columns; conflict resolution favors Temporal.
3. **Temporal replay tests:** no store/cache/object I/O in workflow code; `.checkpoint()` Activity idempotence across retries; history contains no snapshot payloads — only `ArtifactRef` handles.
4. **Tenant-isolation tests:** RLS on all store tables, cache-key namespacing, PostgreSQL governed memory scope enforcement, artifact anti-IDOR and non-enumerating denial.
5. **Write-gate tests:** provenance-class assignment, mandatory redaction before PostgreSQL governed memory/embeddings, default approval blocking for `UNTRUSTED_EXTERNAL_DATA` and shared-scope candidates, auto-admit for `USER_EXPLICIT` principal-scope candidates, no user toggle disables mandatory gates.
6. **Erasure tests:** immediate `PENDING_DELETION` prompt exclusion, paginated PostgreSQL governed memory deletion, read-back verification, failure semantics, cache invalidation.
7. **Upcaster tests:** boot-time chain completeness validation, upcaster purity, golden `v1 → current` fixtures per record family; no interaction with Temporal `patched`/`getVersion` behavior.
8. **Sweeper drills:** TTL purges across `ArtifactSink` / `SessionStore` / `RunStore`, legal-hold blocking, orphan bytes/metadata collection, audit emission.
9. **Artifact tests:** threshold routing between inline SQL and object driver, digest verification, dev-driver rejected in production configuration.

## 5. Open Questions & Resolution Checklist

No architectural question remains open for BD-02, CF-11, CF-07, OWN-01, `3.5.UR-04`, or the checkpoint-authority half of `3.2.UR-01`. Numeric size, TTL, and retention values remain `[TBD: threshold]` for downstream requirements and configuration and do not reopen this decision. WORM archival, audit acknowledgement modes, and compliance posture (SD-14) are explicitly deferred to Proposed RFC #7 and remain open there.

- [x] Make Temporal the sole execution and resume authority; forbid store-based resume cursors.
- [x] Keep PostgreSQL as the durable system of record for `SessionStore` and `RunStore`; confine Redis to ephemeral, rebuildable caching.
- [x] Resolve `RunStore` authority with hybrid per-column classification (Temporal-reconcilable projection vs. application-owned product columns).
- [x] Retire the standalone `CheckpointStore`; retain `.checkpoint(name, data?)` as an idempotent milestone/evidence primitive with no rewind semantics.
- [x] Define the `ArtifactSink` metadata/bytes claim-check split and canonical `ArtifactRef` envelope consumed by RFC-500.
- [x] Reconcile the memory taxonomy into orthogonal dataflow-horizon, scope-hierarchy, and memory-type axes; forbid `Trace` prompt injection.
- [x] Fix PostgreSQL governed memory governance: mandatory redaction + provenance tagging, policy-configurable approval for external-data and shared-scope candidates.
- [x] Specify Temporal-backed asynchronous erasure with immediate prompt exclusion and read-back verification.
- [x] Define the startup-validated upcaster registry, policy-driven retention sweepers, and the `AuditLogSink` boundary with SD-14 deferred to Proposed RFC #7.

## 6. Subsystem Responsibility & Target REQ Mapping

All REQ IDs are `TBD` until their SUBSYSTEM passes assign IDs from the blocks in `docs/requirements/00-INDEX.md`.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | Own the `.checkpoint(name, data?)` DSL signature, its Graph IR node shape, author Zod schema binding, and compile-time documentation that milestones are not restore points. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Own Temporal resume/authority dispatch, interpreter Activity scheduling for milestones/reconciliation/erasure/sweepers, stable `operationKey` derivation, replay protection, and the reconciler honoring the `RunStore` column classification. | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | Own prompt assembly honoring memory-type eligibility (`Trace` never injected; bounded provenance-tagged memory injection) and session compaction triggers consumed from `SessionStore`. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | Own `CapabilityGateway` pre-dispatch offload of oversized outputs to `ArtifactSink` and bounded inline results; no semantic clustering (OOS-04). | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` | Own the `SessionStore` / `RunStore` / `ArtifactSink` / `AuditLogSink` contracts and PostgreSQL schemas/RLS, the upcaster registry, the memory taxonomy and Memory Manager write-gates, the erasure workflow Activities, the retention sweepers, and the artifact bytes drivers. | `REQ-5xx` (TBD) |
| `06 backstage-control-plane` | Own session/memory management APIs and UI (including "Manage My Memory"), resume endpoints that dispatch to Temporal, erasure launch endpoints, and validated store/cache/driver registration and configuration. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Own redaction/encryption seam standards, the data-retention purge standard, tenant-isolation and secret/payload-leak verification, and the audit-correlation standard. | `REQ-0xx` (TBD) |

| Capability-map ID | This RFC | Remaining owner |
| :-- | :-- | :-- |
| `3.2.PL-12` | **Owns** Temporal authority and the `RunStore` hybrid column classification | 02 reconciler implementation |
| `3.2.UR-01` | **Owns and resolves** the checkpoint-authority half (worker-topology half: SD-02 / RFC-200) | ADR-006 |
| `3.5.PL-01` | **Owns** the four-contract persistence surface; retires `CheckpointStore` | ADR-006 |
| `3.5.PL-02` | **Owns** the upcaster registry contract | ADR-006 |
| `3.5.PL-03` | **Owns** artifact spillover persistence, thresholds, and lifecycle | RFC-500 (inspection consumer only) |
| `3.5.PL-07` | **Owns** tiered provenance write-gates; consumes scope keys from RFC-201 | ADR-006 |
| `3.5.PL-08` | **Owns** erasure mechanics shared with `3.6.PL-08` | 06 control-plane surface |
| `3.5.PL-09` | **Owns** sweeper workflow policy and legal-hold handling | ADR-006 |
| `3.5.PL-11` / `3.5.PL-12` | **Owns** `SessionStore` session, transcript, and compaction contracts | ADR-006 |
| `3.5.UR-03` | **Owns and resolves** the memory taxonomy (CF-07) | ADR-006 |
| `3.5.UR-04` | **Owns and resolves** Redis-vs-SQL placement (BD-02) | ADR-006 |
| `3.6.PL-08` | **Owns** erasure/governance mechanics behind the UI | 06 UI/API surface |
| `3.6.PL-19` | **Constrains** session APIs to re-authorized `SessionStore` reads | 06 control plane |
| `3.5.PL-10` | **Consumes** the pre-persistence redaction gate | Proposed RFC #7 (policy internals) |
| `3.7.PL-05` / `3.6.PL-12` | **Defines** the `AuditLogSink` interface and correlation boundary | Proposed RFC #7 (WORM, ack modes, SD-14) |

**Contracts consumed, not redefined:** ADR-001 and RFC-201 (tenant/principal authority); RFC-001 (portable ports and composition roots); RFC-002 (Activity placement, retry ownership, stable operation identity); RFC-200 (dedicated workers, pinned handlers); ADR-002 / RFC-500 (`ArtifactRef` consumer contract, `@vectorstores` separation); CD-11 / SD-03 (PostgreSQL governed memory as a core launch dependency).

## 7. Sources

- `docs/PLANNING.md` — Proposed RFC #5 grouping (execution state, resume, and memory lifecycle)
- `docs/requirements/RELEASE-SCOPE.md` — BD-02, CF-07, CF-11, OWN-01, SD-03, SD-14, `3.2.UR-01`, `3.5.UR-03`, `3.5.UR-04`
- `docs/discovery/02-durable-execution-engine.md` — §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3); §Authoritative Workflow State vs. Conversation History; §Append-Only Checkpoints & Resume Version Validation; §Checkpoint & State-Patch Secret Rejection Guard; §Temporal `Continue-As-New` Compaction & Async Post-Turn PostgreSQL governed memory Extraction; §Single-Writer Temporal State Machine & Serialized PostgreSQL governed memory Writer Workflows; §Temporal Namespace Retention & Nightly Compliance Sweeper Workflow
- `docs/discovery/05-context-memory-and-rag.md` — §Decoupled Runtime Persistence Contracts & Dedicated Redis Isolation; §Short-Term Checkpoint Store Schema & Composite Key Invariant; §Pluggable `StateSerializer` Seam on `CheckpointStore`; §First-Class Durable `Session` Entity & Relational Lineage (P7); §Long-Session Context Compaction & Traceable Checkpoints (P15); §Unified Append-Only Session & ReAct Step Transcript Model; §Three-Tier Memory Hierarchy, Multi-Tenant PostgreSQL governed memory Scoping & Poisoning Write-Gates; §Five-Type Memory Architecture, Pre-Ranking Scope Predicates & Promotion Gates; §Memory Manager Architecture & Write-Path Governance; §Memory Privacy Primitives, Atomic Erasure & Retention Sweepers; §Converged Storage Substrate; §PostgreSQL governed memory Integration Architecture & Taxonomy Mapping; §PostgreSQL governed memory Compiler Boundaries, Safety Gating & Categorical Configuration; §User-Initiated Memory CRUD & Governance Reconciliation; §Backstage CacheService Backing Store & Redis Isolation; §Persistence Split: PostgreSQL State Logs & PostgreSQL governed memory + Vector Store; §Directed-Tree Session Persistence & Anti-Escalation Memory Scoping
- `docs/discovery/06-backstage-control-plane.md` — §`runtimeStoreExtensionPoint` & Per-Contract Registration Guards; §Governed Task Session APIs & Cross-Surface Re-Authorization (P7); §"Manage My Memory" Backstage UI & Control Plane API; §Control-Plane Outcome Webhook Reconciliation (`RunStore` Survival Updates); §Pluggable `AuditLogSink` Extension Point & Identity Binding
- `docs/adr/ADR-001-single-organization-tenancy.md` — tenant boundary and storage isolation
- `docs/adr/ADR-002-vector-storage-and-rag-architecture.md` — vector separation and claim-check inspection decision
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — Activity boundary, retry ownership, operation identity
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated workers and control-plane dispatch
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted tenant/principal binding
- `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md` — `ArtifactRef` consumer contract and inspection boundary
