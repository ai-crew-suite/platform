# Requirements: 05 - Context, Memory & Knowledge Retrieval

**Status:** Draft
**ID Blocks:** REQ-500-REQ-599 (overflow REQ-930-REQ-949); RFC-500-RFC-599
**Primary Source:** `docs/discovery/05-context-memory-and-rag.md`
**Governing ADRs:** ADR-001, ADR-002, ADR-006, ADR-008, ADR-009, ADR-018, ADR-020, ADR-021
**Active RFCs:** RFC-500, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** Session, run projection, artifact, memory, compaction, and vector retrieval persistence contracts; PostgreSQL governed memory and `@vectorstores` scope and lifecycle rules; claim-checked large-output recovery; pre-persistence memory/vector/artifact redaction; memory write-gates, feedback/suppression, erasure, retention, and upcaster registries.
- **Consumes From Others:** Verified tenant/principal/run identity and authorization (`01`, `02`, `04`, `06`, `07`); Temporal replay and worker scheduling (`02`); model, redaction, and data-class routing (`03`, `07`); canonical capability/error/audit contracts (`04`, `07`); Backstage Catalog and control-plane APIs (`06`).
- **Out of Scope:** Standalone `CheckpointStore`; PostgreSQL governed memory Platform-only features (`OOS-02`); semantic/embedding tool clustering (`OOS-04`); Catalog/TechDocs semantic indexing and RAG (`DF-07`); repository/AST/code-graph indexing (`DF-08`); automated memory promotion/consolidation (`DF-23`); autonomous memory repair/consolidation (`DF-24`); learned clarification preferences (`DF-25`); live sandbox preview and live iframe artifacts (`DF-27`); global ambient UI scraping (`OOS-16`).

## 2. Requirements

### 2.1 Persistence, sessions, and execution authority

### REQ-500: Canonical Persistence Contract Set

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The launch runtime shall expose exactly `SessionStore`, `RunStore`, `ArtifactSink`, and `AuditLogSink` as its canonical persistence contracts, rejecting any standalone `CheckpointStore` registration at boot.
- **Verification:**
  - **Scenario:** Register the four canonical contracts and attempt to register a legacy `CheckpointStore`.
  - **Expected Result:** The canonical contracts boot successfully and the legacy registration fails as an unsupported contract.
  - **Failure Behavior:** A missing required store, failed connectivity probe, or `CheckpointStore` registration shall fail boot or reject registration without accepting runs.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Decoupled Runtime Persistence Contracts & Dedicated Redis Isolation
- **Links:** ADR-006, RFC-501, 3.5.PL-01
- **Notes:** PostgreSQL is the durable system of record; Redis cannot be a second durable state authority.

### REQ-501: Temporal Sole Resume Authority

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Temporal workflow state and event history shall be the sole execution and resume cursor, with no session, run, Redis, or memory row used to reconstruct or fork workflow position.
- **Verification:**
  - **Scenario:** Suspend a run, restart workers, and reconcile divergent SQL projection data.
  - **Expected Result:** Resume, steer, cancel, and approval resolution dispatch through Temporal; SQL reconciliation changes only Temporal-reconcilable projection columns.
  - **Failure Behavior:** An attempted resume or rewind from SQL/cache/memory state shall be rejected as a contract violation.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Short-Term Checkpoint Store Schema & Composite Key Invariant
- **Links:** ADR-006, RFC-501, 3.2.UR-01, 3.5.PL-01
- **Notes:** Retired prototype `CheckpointStore` semantics are not a compatibility obligation.

### REQ-502: Hybrid RunStore Authority

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `RunStore` shall classify every column as either Temporal-reconcilable projection data or application-owned product data, permitting reconciliation writes only to projection columns.
- **Verification:**
  - **Scenario:** Reconcile a run whose Temporal state conflicts with SQL status and whose SQL initiator/session/milestone values differ.
  - **Expected Result:** Temporal wins only on projection fields; PostgreSQL application-owned fields remain intact and every new column has an explicit authority classification.
  - **Failure Behavior:** A reconciler write to an application-owned column shall fail the typed write path and emit a contract/diagnostic failure.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Inference vs. Retrieval Storage Ownership
- **Links:** ADR-006, RFC-501, 3.5.PL-01
- **Notes:** `RunStore` survives Temporal namespace retention expiry for application-owned lineage.

### REQ-503: Durable Session Entity and Relational Lineage

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `SessionStore` shall persist a tenant/principal-scoped durable `Session` entity with bidirectional lineage to sequential runs, append-only transcript entries, approvals, queued turns, and artifacts.
- **Verification:**
  - **Scenario:** Create a session, execute and complete runs, add a follow-up turn, approval, and artifact, and reopen the session from another authorized client.
  - **Expected Result:** All authorized lineage records are retained and reconstructable in chronological/branch order.
  - **Failure Behavior:** Missing tenant/principal scope or unauthorized cross-session lineage shall return a non-enumerating denial.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §First-Class Durable `Session` Entity & Relational Lineage (P7)
- **Links:** ADR-006, ADR-021, RFC-501, RFC-201, 3.5.PL-11
- **Notes:** Canonical sessions are PostgreSQL-authoritative and are not browser-local records.

### REQ-504: Append-Only Transcript and Directed-Tree History

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `SessionStore` shall append provider-neutral transcript entries in a directed-tree structure keyed by `entryId`, `parentEntryId`, branch, run, node, sequence, and schema version.
- **Verification:**
  - **Scenario:** Append user, tool, ReAct, compaction, and final-response entries to a branched session.
  - **Expected Result:** Existing entries remain immutable; corrections and compaction append linked nodes and preserve branch and run provenance.
  - **Failure Behavior:** An in-place mutation or unknown/invalid schema version shall be rejected.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Unified Append-Only Session & ReAct Step Transcript Model
- **Links:** ADR-006, RFC-501, 3.5.PL-02, 3.5.PL-11
- **Notes:** Raw chain-of-thought is not retained; only sanitized trace evidence is stored.

### REQ-505: Single-Active-Run Session Guard

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `SessionStore` and `RunStore` shall permit at most one active run in the canonical hierarchical session-key tuple, rejecting a concurrent second run with `SESSION_BUSY`.
- **Verification:**
  - **Scenario:** Start two follow-up submissions from separate tabs against the same tenant, entity, channel, thread, principal, and session.
  - **Expected Result:** One run becomes active and the loser receives canonical `SESSION_BUSY` (`httpStatus: 409`, `disposition: non_retryable`).
  - **Failure Behavior:** No interleaved run is created; the loser receives no cross-tenant active-run metadata.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §First-Class Durable `Session` Entity & Relational Lineage (P7)
- **Links:** ADR-006, RFC-501, RFC-201, 3.5.PL-11
- **Notes:** The PostgreSQL partial unique index and atomic active-run lock are the concurrency backstop.

### REQ-506: Server-Authoritative Follow-Up Queue

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A session shall persist follow-up messages and attachment references in PostgreSQL with client idempotency and atomic queued, withdrawn, started, and failed transitions.
- **Verification:**
  - **Scenario:** Submit, edit, withdraw, dequeue, and retry a queued follow-up with attachment references while permissions change.
  - **Expected Result:** Duplicate submissions deduplicate; individual message and attachment identities survive batching; dequeue re-verifies caller authorization and attachment validity.
  - **Failure Behavior:** A revoked attachment fails only that queued message; a CAS race resolves exactly once; direct concurrent run creation rejects with `SESSION_BUSY`.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §First-Class Durable `Session` Entity & Relational Lineage (P7)
- **Links:** ADR-006, ADR-021, RFC-201, RFC-400, RFC-501, 3.5.PL-11
- **Notes:** Queue state is never browser-authoritative.

### REQ-507: Session Compaction Checkpoint

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Session compaction shall produce bounded, schema-validated, lineage-preserving `compaction_summary` entries, promoting only a completed summary at an atomic compare-and-swap checkpoint.
- **Verification:**
  - **Scenario:** Compact a session, append a concurrent approval or turn, and retry an empty or failed summarizer result.
  - **Expected Result:** The summary advances `coveredThroughEventSeq` atomically, preserves later events, and leaves prior context unchanged on failure.
  - **Failure Behavior:** Streamed partial, aborted, empty, or invalid summaries shall not alter the active compaction boundary.
  - **Method:** Replay Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Long-Session Context Compaction & Traceable Checkpoints (P15)
- **Links:** ADR-006, RFC-501, RFC-005, 3.5.PL-12
- **Notes:** Session compaction is distinct from PostgreSQL governed memory extraction and Temporal `continueAsNew`.

### REQ-508: Monotonic Run and Compaction State

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `RunStore` shall atomically guard monotonic status transitions, surfacing stale physical-run, terminal-state, and unreconciled-fact conflicts through structured diagnostics.
- **Verification:**
  - **Scenario:** Submit late `running`/`waiting` writes after cancellation or terminal completion.
  - **Expected Result:** Zero rows change and the run inspector receives `already_terminal`, `stale_physical_run`, or `late_unreconciled_fact`.
  - **Failure Behavior:** Conditional update conflicts shall never be silently swallowed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §First-Class Durable `Session` Entity & Relational Lineage (P7)
- **Links:** ADR-006, RFC-501, 3.5.PL-11
- **Notes:** Temporal-reconcilable status remains authoritative for execution projection.

### 2.2 Artifact and checkpoint claim-check contracts

### REQ-509: Checkpoint Milestone Evidence Snapshot

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `.checkpoint(name, data?)` shall append a versioned append-only milestone to `RunStore`, persisting optional snapshot data only through a redacted, encrypted `ArtifactSink` reference.
- **Verification:**
  - **Scenario:** Execute a checkpoint with and without snapshot data and retry the Activity.
  - **Expected Result:** `(runId, seq)` milestones are unique and optional snapshots produce one stable `ArtifactRef` with no secret-shaped content.
  - **Failure Behavior:** Schema, redaction, encryption, or artifact-write failure shall create no milestone or partial artifact.
  - **Method:** Replay Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Short-Term Checkpoint Store Schema & Composite Key Invariant
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-01
- **Notes:** `.checkpoint()` is not rewind or restore-point semantics.

### REQ-510: ArtifactRef Lifecycle and Resolution

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `ArtifactSink` shall issue opaque `ArtifactRef` handles under the following lifecycle contract:
  - handle metadata remains staged until explicit publication; and
  - scope, digest, retention, hold, and lifecycle are reauthorized before every byte read.
- **Verification:**
  - **Scenario:** Resolve a staged, published, expired, missing, cross-tenant, digest-mismatched, or legal-held artifact.
  - **Expected Result:** Authorized callers see only `provisional`, `published`, `expired`, or `unavailable`; byte reads occur only for valid published or otherwise permitted resolved metadata.
  - **Failure Behavior:** Unauthorized, expired, held, missing, or mismatched artifacts shall return a sanitized non-enumerating non-retryable denial.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Ephemeral Run Artifact Spillover Store
- **Links:** ADR-006, ADR-021, RFC-500, RFC-501, RFC-201, 3.5.PL-03
- **Notes:** `ArtifactRef` carries no authoritative tenant/principal claim.

### REQ-511: Artifact Claim-Check Offload

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Producers shall offload oversized or binary payloads before Temporal scheduling so that no oversized inline payload enters workflow or Activity history.
- **Verification:**
  - **Scenario:** Return an oversized capability/tool result and a binary snapshot.
  - **Expected Result:** Temporal history contains a bounded `ArtifactRef` with tenant, digest, and provenance metadata; object or inline bytes follow the configured threshold.
  - **Failure Behavior:** Unresolved oversized inline payload or artifact-write failure shall fail before recording unbounded Temporal history.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Oversized Tool Output Offloading (`ArtifactSink` + 70% Head / 20% Tail Excerpts)
- **Links:** ADR-006, RFC-500, RFC-501, 3.5.PL-03
- **Notes:** Inline SQL byte storage and offload thresholds `[TBD: threshold]` must be operator-configured; the accepted 512 KiB warn and 2 MiB hard payload boundaries from subsystem 02 remain binding.

### REQ-512: Lossless and Protected Payload Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A lossy context projection shall preserve exact original bytes as follows:
  - original bytes are persisted to `ArtifactSink` before a shortened replacement is emitted; and
  - protected payload classes use only lossless `ArtifactRef` projection or fail closed.
- **Verification:**
  - **Scenario:** Slice oversized tool output and inspect error, binary, executable-argument, approval, and `requireCompleteEvidence: true` payloads.
  - **Expected Result:** Protected payloads remain unmodified or are recovered through a digest-bound handle; lossy output carries a valid recovery reference.
  - **Failure Behavior:** Artifact persistence or authorized recovery-tool failure shall preserve the original or reject the projection.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Oversized Tool Output Offloading (`ArtifactSink` + 70% Head / 20% Tail Excerpts)
- **Links:** ADR-006, ADR-008, RFC-500, RFC-501, 3.5.PL-03
- **Notes:** The previous 70%/20% discovery excerpt is a compatibility illustration, not a rule overriding source retention or fail-closed evidence behavior.

### REQ-513: Artifact and Capture State Separation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Live sandbox files, immutable `ArtifactSink` captures, and published repository commits shall remain distinct lifecycle states, with an ephemeral path never presented as a reproducible snapshot.
- **Verification:**
  - **Scenario:** Capture a sandbox file, mutate the live workspace, and fetch the captured and original revisions.
  - **Expected Result:** Reproducibility binds to an immutable digest-backed `ArtifactRef` and an edited artifact creates a new revision.
  - **Failure Behavior:** Editing, workspace expiry, or mutation shall not overwrite canonical evidence or return a live file reference as immutable.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Sandbox Files, Quarantine & Artifact Capture (normative)
- **Links:** ADR-006, ADR-008, RFC-501, RFC-400, 3.5.PL-03, 3.6.PL-15
- **Notes:** Live executable artifact preview remains excluded at launch.

### 2.3 Memory model, write-gates, and retrieval

### REQ-514: Orthogonal Memory Taxonomy

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Memory shall be classified across dataflow horizon, structural scope tuple, and type, with `Policy`, `Preference`, `Fact`, `Episodic`, and `Trace` eligibility enforced as accepted by RFC-501.
- **Verification:**
  - **Scenario:** Query and promote records of every memory type across session, principal, entity, and run scopes.
  - **Expected Result:** `Trace` is never prompt-injected; policy exact lookup is deterministic; other promoted types follow bounded prompt eligibility.
  - **Failure Behavior:** Unknown type, scope, or provenance shall be rejected or quarantined rather than defaulting to broad visibility.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Three-Tier Memory Hierarchy, Multi-Tenant PostgreSQL governed memory Scoping & Poisoning Write-Gates
- **Links:** ADR-006, RFC-501, 3.5.UR-03
- **Notes:** Similarity and extractor confidence do not establish truth or authorization.

### REQ-515: Hard Memory Scope Predicates

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every memory read and write shall apply the verified `tenantId` and applicable structural scope as hard pre-ranking predicates, never accepting scope from model output or client parameters.
- **Verification:**
  - **Scenario:** Query memory with two tenants, a caller-supplied scope, a shared-channel audience, and an unauthorized entity.
  - **Expected Result:** Only resources passing server-side scope and authorization predicates are eligible; a null user ID is never treated as public tenant scope.
  - **Failure Behavior:** Missing, empty, spoofed, or cross-boundary scope shall fail closed or return a non-enumerating denial.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Strict PostgreSQL governed memory Scoping & Non-Authoritative Context Guardrails
- **Links:** ADR-001, ADR-006, ADR-021, RFC-501, RFC-201, 3.5.PL-07
- **Notes:** Entity relevance metadata is not a substitute for Catalog RBAC. REQ-542 mandates SQL pre-ranking ACL, lifecycle, and expiry enforcement for every retrieval channel.

### REQ-516: Tiered PostgreSQL governed memory Provenance Write-Gates

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every PostgreSQL governed memory candidate shall pass a pre-persistence write-gate in which:
  - redaction and trusted provenance tagging complete before persistence; and
  - shared or untrusted-external candidates require policy approval or quarantine rather than auto-promotion.
- **Verification:**
  - **Scenario:** Submit `USER_EXPLICIT`, `AGENT_SYNTHESIZED_INTERNAL`, and `UNTRUSTED_EXTERNAL_DATA` candidates to principal, entity, and tenant scopes.
  - **Expected Result:** Redaction and provenance are enforced; principal `USER_EXPLICIT` may auto-admit after redaction; shared/external candidates are quarantined or await approval.
  - **Failure Behavior:** Redaction failure shall drop or quarantine the candidate; no role or user toggle shall disable the gate.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Three-Tier Memory Hierarchy, Multi-Tenant PostgreSQL governed memory Scoping & Poisoning Write-Gates
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-07
- **Notes:** Truncated extraction windows fail closed and synthetic instructions/unverified assistant claims are not extraction sources.

### REQ-517: PostgreSQL governed memory Backend Capability and Scope Adapter

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The MemoryStore adapter shall support only normalized shared operations across approved OSS and managed PostgreSQL governed memory modes, admitted for use only after scope filtering, deterministic CRUD, suppression, and reconciliation are verified.
- **Verification:**
  - **Scenario:** Configure each backend, execute add/search/update/delete and require an unsupported Platform-only operation.
  - **Expected Result:** Supported operations are normalized; backend-only capabilities return explicit unsupported preflight and no silent backend fallback occurs.
  - **Failure Behavior:** Unsupported scope, data-class, region, retention, or direct-internal-storage mutation shall fail closed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §PostgreSQL governed memory API Modes, Shared Contract & Platform-Only Capabilities
- **Links:** ADR-006, ADR-008, RFC-501, RFC-201, 3.5.UR-01, OOS-02
- **Notes:** Graph Memory, Dream, Memory Decay, Temporal Reasoning, and dashboard/product surfaces are permanently out of scope.

### REQ-518: Advisory Memory Read Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Retrieved memory shall be bounded, provenance-tagged, freshness-tagged, and treated as untrusted advisory context that cannot establish authorization or override approved contracts.
- **Verification:**
  - **Scenario:** Inject memories into prompt assembly after policy, redaction, RBAC, retention, and scope evaluation.
  - **Expected Result:** The prompt includes only eligible bounded items in a lower-trust context section with provenance and explicit omissions.
  - **Failure Behavior:** Required policy budget overflow or unavailable policy lookup shall block as `blocked_missing_required`; unavailable optional enrichment shall be disclosed.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Typed Prompt Context, Single-Pass Rendering, Trust-Tier Separation & Provider Attribute Minimization
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.UR-03
- **Notes:** `Trace` records and `PENDING_DELETION` records shall be excluded by construction.

### REQ-519: Memory Quota and Stable-ID Reconciliation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Memory writes shall preserve quota and identity integrity:
  - per-scope memory quota admission serializes across manual, model-proposed, extraction, retry, and repair write paths; and
  - edits use stable memory IDs with optimistic revision CAS.
- **Verification:**
  - **Scenario:** Concurrently write and replace memories and exceed a configured per-scope quota.
  - **Expected Result:** Admission charges replacement delta usage, stale revisions return `409 Conflict`, and quota exhaustion fails with a typed error.
  - **Failure Behavior:** Unsynchronized read-then-write admission or stale replacement shall not commit; remote uncertainty shall reconcile as `pending`/`failed_write`/`reconciliation_required`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Memory Privacy Primitives, Atomic Erasure & Retention Sweepers
- **Links:** ADR-006, RFC-501, RFC-005, 3.5.PL-07
- **Notes:** Exact quota thresholds `[TBD: threshold]` are deployment-configurable.

### REQ-520: Memory Feedback and Immediate Suppression

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The platform shall accept `helpful`, `irrelevant`, or `inaccurate` memory feedback, persisting authoritative PostgreSQL suppression for `inaccurate` memories so they are excluded immediately across concurrent and backend retrieval paths.
- **Verification:**
  - **Scenario:** Flag an active memory inaccurate while cached, OSS, and managed-backend retrieval requests are concurrently active.
  - **Expected Result:** The memory is excluded immediately and the feedback action is audited with before/after provenance.
  - **Failure Behavior:** Cache or backend lag shall not reintroduce a suppressed memory into prompt assembly.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Two-Stage Memory Feedback and Repair (OSS-Compatible Pattern)
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-08, 3.5.UR-05.2
- **Notes:** Autonomous repair, rewriting, Dream, background consolidation, and learned defaults remain deferred.

### REQ-521: Canonical Memory CRUD and Audit

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Authorized memory create, patch, inspect, and delete operations shall pass through a canonical PostgreSQL Memory Manager that emits audit and synchronization evidence for every mutation.
- **Verification:**
  - **Scenario:** Create a user memory, edit it, inspect it under tightened policy, and delete it.
  - **Expected Result:** Direct seeding preserves exact text with redaction and provenance, edits are CAS-bound and idempotently synchronized, and deletion starts erasure.
  - **Failure Behavior:** `PENDING_DELETION` or write uncertainty shall never be reported as completed remote destruction.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §User-Initiated Memory CRUD & Governance Reconciliation
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-08
- **Notes:** Managed and OSS PostgreSQL governed memory operations are reconciled per destination, not atomically with PostgreSQL.

### REQ-522: Memory Forget and Cascading Erasure

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Memory erasure shall immediately mark the canonical PostgreSQL row `PENDING_DELETION`, launch paginated verified remote deletion, and propagate erasure across full memory versions, derived vector/lexical indexes, caches, artifacts, and secondary writes.
- **Verification:**
  - **Scenario:** Forget a memory with historical versions and derived indexes while remote PostgreSQL governed memory deletion fails once and then succeeds.
  - **Expected Result:** Prompt retrieval excludes the memory immediately; retries verify read-back; all destinations converge or remain tracked; legal holds block purge and emit provenance.
  - **Failure Behavior:** Failed remote erasure remains `PENDING_DELETION`, is never reported complete, and emits operator alerting.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Memory Privacy Primitives, Atomic Erasure & Retention Sweepers
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-08, 3.5.PL-09
- **Notes:** Deletion status is tracked per destination with `pending/completed/failed/unsupported/held_exception`.

### REQ-523: Catalog and Entity Grounding

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Pre-loop context shall hydrate only explicitly declared, tenant/principal-authorized Backstage Catalog entities and explicitly referenced bounded documents or TechDocs slices.
- **Verification:**
  - **Scenario:** Declare required and optional Catalog/TechDocs steps, revoke one resource during hydration, and exceed a source budget.
  - **Expected Result:** Eligible entity summaries are projected as compact untrusted data with lineage; optional unavailable sources are disclosed and required sources fail closed.
  - **Failure Behavior:** Missing required identity, resource access, or a policy-compliant model shall fail with a typed error and shall not invent Catalog facts.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Lazy Catalog Runbook & Skill Hydration (`backstage.io/techdocs-ref` & `agent.io/skills`)
- **Links:** ADR-001, ADR-008, ADR-021, RFC-201, RFC-500, RFC-501, 3.5.PL-06
- **Notes:** Direct entity lookup is launch scope; semantic Catalog/TechDocs indexing is deferred by DF-07.

### REQ-524: Prompt Context Determinism and Trust Separation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Prompt assembly shall use typed named inputs, one-pass literal substitution, deterministic run/turn time anchors, and lower-trust data framing with an integer `projectionVersion` for every retrieved memory, chunk, document, and repository instruction.
- **Verification:**
  - **Scenario:** Render a prompt with unresolved variables, recursive template text, retrieval content, and a provider handoff across midnight.
  - **Expected Result:** Required missing inputs fail closed; substituted values remain inert; replay uses the recorded time anchor and provider-neutral history; every untrusted/recalled context wrapper's `projectionVersion` is recorded in `RunStore` turn provenance; omissions are explicit.
  - **Failure Behavior:** Template or budget overflow shall be surfaced rather than silently truncated or recursively evaluated.
  - **Method:** Replay Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Typed Prompt Context, Single-Pass Rendering, Trust-Tier Separation & Provider Attribute Minimization
- **Links:** ADR-001, ADR-006, ADR-018, ADR-021, RFC-501, RFC-201, 3.5.PL-06
- **Notes:** Repository instructions and retrieved context never become system instructions or authorization.

### 2.4 Vector retrieval and large-output inspection

### REQ-525: Separate Vector, Memory, and Catalog Collections

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Retrieval sources shall remain separated as follows:
  - document RAG, author-defined vector operations, and large-output inspection use `@vectorstores` collections distinct from PostgreSQL governed memory collections; and
  - exact entity and relationship truth comes from direct Catalog APIs.
- **Verification:**
  - **Scenario:** Index a document, mutate PostgreSQL governed memory memory, and perform exact and approximate Catalog lookups.
  - **Expected Result:** Each subsystem reads/writes only its owned collection; no `@vectorstores` operation mutates or reindexes PostgreSQL governed memory data.
  - **Failure Behavior:** A collection binding that aliases PostgreSQL governed memory or an exact-lookup route that relies on vector guesswork shall fail configuration or preflight.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Vector Store Connection Sharing & Collection Isolation (PostgreSQL governed memory vs. RAG)
- **Links:** ADR-002, RFC-500, 3.5.PL-04
- **Notes:** Semantic tool clustering is permanently excluded.

### REQ-526: PostgreSQL pgvector Launch Default and Pluggability

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `@vectorstores/postgres` shall be the launch-default pgvector driver, with any alternative driver implementing the same tenant-scoped application and driver contracts without workflow vendor imports.
- **Verification:**
  - **Scenario:** Run contract tests through the PostgreSQL driver and a fake alternative driver.
  - **Expected Result:** Both drivers pass search/upsert/idempotency/dimension/migration contract tests and workflow code names only logical store/profile references.
  - **Failure Behavior:** Unknown binding or concrete driver/credential import by workflow code shall fail boot or architecture verification.
  - **Method:** Type Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`)
- **Links:** ADR-002, RFC-500, 3.5.UR-02
- **Notes:** The historical `@vectorstores/core` and `@vectorstores/pgvector` names are superseded.

### REQ-527: Vector Tenant Isolation and Reserved Metadata

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every vector query and write shall bind a verified non-empty `tenantId`, whose database column is `NOT NULL` with no default, tenant-first scope, RLS or equivalent partition enforcement, and an explicit tenant predicate, rejecting reserved scope keys in author metadata.
- **Verification:**
  - **Scenario:** Query identical IDs across two tenants with missing settings, spoofed metadata, and a worker role lacking RLS bypass resistance.
  - **Expected Result:** No cross-tenant row is returned or written; a write omitting tenant identity fails at the database layer, and the operation fails at boot or closed at runtime.
  - **Failure Behavior:** Missing tenant setting, `BYPASSRLS`, unprovisioned partition, or reserved key shall fail closed.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`)
- **Links:** ADR-001, ADR-002, ADR-021, RFC-500, RFC-201, 3.5.UR-02
- **Notes:** RLS is defense in depth and never replaces explicit tenant predicates.

### REQ-528: Vector Operations Execute in Temporal Activities

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `.vectorSearch()` and `.vectorUpsert()` shall compile to serializable Graph IR nodes and execute embedding, authorization, redaction, and vector I/O only inside dedicated-worker Temporal Activities.
- **Verification:**
  - **Scenario:** Compile and replay workflows containing both vector operations, including retry and cancellation.
  - **Expected Result:** Workflow replay performs no I/O; results are bounded and stable attempts use pinned handlers/profiles.
  - **Failure Behavior:** Vendor SDK/client import or inline vector I/O in workflow code shall fail type/architecture validation.
  - **Method:** Replay Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`)
- **Links:** ADR-002, ADR-020, RFC-500, RFC-200, 3.5.UR-02
- **Notes:** Activity retry and operation identity follow RFC-002.

### REQ-529: Bounded Vector Search and Idempotent Upsert

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Vector operations shall be bounded and idempotent:
  - vector search returns at most the configured bounded top-k chunks; and
  - vector upsert replaces document chunks atomically under a stable operation key.
- **Verification:**
  - **Scenario:** Retry upsert after uncertain outcome, mismatched dimensions, duplicate chunk IDs, or an over-limit search result.
  - **Expected Result:** Logical writes reconcile rather than duplicate; stale ordinals are removed; mismatches reject before I/O; search output satisfies bounds.
  - **Failure Behavior:** Oversized/unbounded input or result shall be a non-retryable bounds/configuration error.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`)
- **Links:** ADR-002, RFC-500, RFC-002, 3.5.UR-02
- **Notes:** Per-query, per-chunk, aggregate, and top-k thresholds `[TBD: threshold]` are operator-configured. The bounded `top_k` shall be applied only after the SQL predicates required by REQ-542.

### REQ-530: Embedding Profile Compatibility

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A vector collection shall bind to an immutable embedding profile and dimensions, so that changing the embedding space requires a new collection/version and rebuild.
- **Verification:**
  - **Scenario:** Store vectors under profile A, query with profile B, or change dimensions.
  - **Expected Result:** Mismatched profile/dimension input is rejected before vector I/O; rebuild preserves canonical text/provenance.
  - **Failure Behavior:** In-place embedding-profile/dimension mutation shall be rejected.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Vector Store Connection Sharing & Collection Isolation (PostgreSQL governed memory vs. RAG)
- **Links:** ADR-002, RFC-500, 3.5.UR-02
- **Notes:** Canonical source truth and deletion lineage are never lost by derived-index rebuild.

### REQ-531: Large-Output Inspection Activity

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Large-output inspection shall accept only bounded inline text or an authorized `ArtifactRef`, returning only bounded top-k chunks with provenance.
- **Verification:**
  - **Scenario:** Inspect inline text and an artifact, including missing, expired, cross-tenant, digest-mismatched, or oversized artifacts.
  - **Expected Result:** The Activity resolves and reauthorizes artifacts, chunks inside the Activity, and returns compact provenance/chunks only.
  - **Failure Behavior:** Oversized inline input, unauthorized artifact, or infeasible bounds shall reject non-retryably with no full source in Temporal history.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Oversized Tool Output Offloading (`ArtifactSink` + 70% Head / 20% Tail Excerpts)
- **Links:** ADR-002, ADR-006, RFC-500, RFC-501, 3.5.PL-03
- **Notes:** Inline text, task, top-k, chunk, and aggregate thresholds `[TBD: threshold]` are operator-configured.

### REQ-532: Retrieval Degradation Disclosure

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A hybrid or reranked retrieval leg failure shall return explicit `partial_degraded` status, failing closed when complete evidence is required.
- **Verification:**
  - **Scenario:** Fail reranking or a retrieval leg while some authorized candidates remain and repeat with `requireCompleteEvidence: true`.
  - **Expected Result:** Normal mode discloses `partial_degraded`/degraded stage alongside authorized candidates; complete-evidence mode does not satisfy the evidence requirement.
  - **Failure Behavior:** A degraded leg shall never become indistinguishable from authoritative no-evidence.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Explicit `partial_degraded` Retrieval Outcome
- **Links:** ADR-002, RFC-500, 3.5.PL-05
- **Notes:** Hybrids and reranking are launch seams only where explicitly configured; Catalog/TechDocs semantic RAG itself is deferred.

### REQ-533: Context Diff and Attachment Provenance

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Each reasoning turn shall record bounded context-diff provenance, including selected memory/chunk IDs, retrieval mode and versions, integer `projectionVersion` values for injected context wrappers, prompt budget decisions, and per-attachment processing/completeness lineage.
- **Verification:**
  - **Scenario:** Process complete and partial attachment batches and compact a turn.
  - **Expected Result:** `RunStore` and `SessionStore` agree on model/resolution/compaction state; `RunStore` records each injected wrapper's `projectionVersion`; every omitted byte/page/token range and source stage is disclosed.
  - **Failure Behavior:** Missing or unauthorized source provenance shall mark content unavailable or partial, never complete.
  - **Method:** Replay Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Per-Response Resolved Provenance (`RunStore` Turn Records)
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-11
- **Notes:** Snapshots are reauthorization- and retention-bound and never restore expired/erased content.

### REQ-534: Pre-Persistence Redaction for Session, Memory, Vector, and Artifact

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The shared `RedactionEngine` shall run mandatory, irreversible redaction before text reaches `SessionStore`, PostgreSQL governed memory, embeddings, or `ArtifactSink`, rejecting raw credentials.
- **Verification:**
  - **Scenario:** Persist a secret-bearing session, memory, vector, or snapshot payload.
  - **Expected Result:** Text is redacted or write-rejected consistently and any non-`STRICT_REDACT` mode fails closed.
  - **Failure Behavior:** Redaction/encryption failure shall block persistence and emit no plaintext history or payload.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Pre-Persistence Vector & Checkpoint Redaction Gate
- **Links:** ADR-008, RFC-004, RFC-501, 3.5.PL-10
- **Notes:** Centralized policy is owned by subsystem 07; subsystem 05 owns this adapter boundary.

### 2.5 Lifecycle, retention, and rebuildability

### REQ-535: Startup Upcaster Registry

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `SessionStore`, `RunStore`, and `ArtifactSink` records shall carry explicit schema versions, with boot permitted only when complete pure deterministic upcast chains to the current version exist.
- **Verification:**
  - **Scenario:** Boot with missing, cyclic, or partial upcaster chains and read a golden prior-version record.
  - **Expected Result:** Boot fails for incomplete chains; valid records upcast at the store boundary and writes persist only the current version.
  - **Failure Behavior:** Unknown schema or failed upcast shall fail closed and be treated as a corruption signal.
  - **Method:** Type Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Versioned Session Transcript Serialization & Forward Upcasters (`schemaVersion`)
- **Links:** ADR-006, RFC-501, 3.5.PL-02
- **Notes:** The upcaster registry is separate from Temporal workflow `patched`/`getVersion`.

### REQ-536: Retention Sweepers and Fail-Closed Purging

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Scheduled Temporal sweeper workflows shall enforce per-class retention across artifacts, sessions, runs, and secondary writes, halting or quarantining purges unless the authoritative reference inventory scan completes without truncation or error.
- **Verification:**
  - **Scenario:** Sweep expired records with legal holds, active sessions, staged active-run artifacts, and an incomplete inventory scan.
  - **Expected Result:** Holds/staged active-run artifacts/active sessions are exempted; complete authoritative candidates purge hard and emit audit evidence.
  - **Failure Behavior:** Incomplete, degraded, unavailable, timed-out, or truncated scans shall never result in deletion.
  - **Method:** Drill
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Automated Retention Sweeper & Hard-Delete Purging
- **Links:** ADR-006, RFC-501, 3.5.PL-09
- **Notes:** Retention TTLs `[TBD: threshold]` are policy-configured; staged active/suspended run protection is mandatory.

### REQ-537: Policy Migration and Staged Artifact Protection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Retention policy changes shall declare prospective or retroactively audited recalculation behavior without ever bypassing legal holds or minimum-retention floors.
- **Verification:**
  - **Scenario:** Apply a shortening or extension policy to held, staged, expired, and active-run records.
  - **Expected Result:** Floors and holds win; recalculation events record policy version and before/after deadlines; staged active-run artifacts remain protected.
  - **Failure Behavior:** Silent retroactive recalculation or purge beneath a floor/hold shall be rejected.
  - **Method:** Contract Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Store-Level TTL Enforcement & Rolling Memory Expiration (`expiresAt`)
- **Links:** ADR-006, RFC-501, 3.5.PL-09
- **Notes:** Regulatory maximums and policy migration thresholds `[TBD: threshold]` are deployment-defined.

### REQ-538: Redis Ephemeral-Only Cache Behavior

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Redis/cache entries shall be TTL-bound, rebuildable, hierarchically namespaced, and degraded to PostgreSQL reads on miss or outage.
- **Verification:**
  - **Scenario:** Evict a session cache entry or stop Redis while sessions and runs remain active.
  - **Expected Result:** Reads fall back to PostgreSQL and durable facts remain available; run/session memory is not reconstructed from cache.
  - **Failure Behavior:** Cache loss shall never fail a run or become a resume cursor.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Backstage CacheService Backing Store & Redis Isolation
- **Links:** ADR-006, RFC-501, 3.5.UR-04
- **Notes:** Production Redis must use TLS/ACLs; memory store mode is development/test only.

### REQ-539: Canonical Memory and Vector Rebuildability

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Canonical memory and document content shall remain PostgreSQL-backed truth from which every vector index is derived, rebuildable, tenant-scoped, and re-indexable without loss of canonical source, provenance, or deletion lineage.
- **Verification:**
  - **Scenario:** Drop and rebuild derived embeddings and migrate an embedding model.
  - **Expected Result:** 100% of eligible canonical records re-index with validated recall/nDCG and current ACL/retention/tombstone eligibility; no cross-tenant row appears.
  - **Failure Behavior:** Rebuild degradation, stale snapshots, or erasure-tombstone conflict shall fail cutover and retain `index_rebuilding` status.
  - **Method:** Drill
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Vendor-Neutral Storage Portability: Canonical SQL Tables & Rebuildable Vector Indexes
- **Links:** ADR-002, ADR-006, RFC-500, RFC-501, 3.5.UR-02
- **Notes:** Ranking need not remain byte-identical after an embedding upgrade; 100% eligible recall and zero cross-tenant leakage are the rebuild bar.

### REQ-540: Full-Text Search over Redacted Histories

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `SessionStore` and `RunStore` shall maintain tenant/principal-scoped `search_tsv` indexes only for redacted user-facing session and run text, deleting index entries atomically with session/run erasure.
- **Verification:**
  - **Scenario:** Index titles/messages/summaries/errors, search as one of two principals, and delete or erase the record.
  - **Expected Result:** Ranked search returns only authorized redacted text and the deleted index entry disappears atomically.
  - **Failure Behavior:** Raw artifact blobs, Temporal histories, or `Trace` content shall never enter `search_tsv`.
  - **Method:** Integration Test
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §First-Class Durable `Session` Entity & Relational Lineage (P7)
- **Links:** ADR-006, ADR-008, RFC-501, RFC-004, 3.5.PL-11
- **Notes:** Snippet rendering and UI query behavior are owned by subsystem 06.

### REQ-541: Deferred Memory and RAG Feature Guard

- **Type:** FR
- **Scope:** Deferred
- **Scope Basis:** Proposed
- **Statement:** The platform shall preserve metadata and collection seams for Catalog/TechDocs indexing, AST/code-graph indexing, organizational promotion, autonomous repair, and learned defaults without shipping them as launch features.
- **Verification:**
  - **Scenario:** Audit launch configuration and APIs for the deferred capabilities.
  - **Expected Result:** No launch ingestion workers, promotion scheduler, repair engine, or clarification preference capture is enabled.
  - **Failure Behavior:** Attempted launch enablement shall remain unsupported or fail preflight with an explicit deferred scope result.
  - **Method:** Inspection
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Subsystem 05 Architectural Decision Matrix - Consolidated Summary
- **Links:** ADR-002, ADR-006, RFC-500, RFC-501, 3.5.UR-05.1, 3.5.UR-05.3, 3.5.UR-06, DF-07, DF-08, DF-23, DF-24, DF-25
- **Notes:** This guard preserves post-launch seams without promoting them to launch scope.

### REQ-542: Strict Pre-Ranking SQL ACL, Lifecycle, and Expiry Predicates

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Priority:** P0
- **Statement:** Every retrieval channel—including dense `pgvector` ANN search, sparse `tsvector` lexical search, and metadata lookups—shall enforce tenant, workspace/scope ACL, active lifecycle status (`status = 'active'`, `superseded_by IS NULL`), and expiration (`expires_at IS NULL OR expires_at > $now`) predicates inside the SQL query (`WHERE` clauses backed by composite/partial indexes and/or PostgreSQL Row-Level Security) prior to similarity ranking, `LIMIT top_k` truncation, and Reciprocal Rank Fusion (RRF).
- **Verification:**
  - **Scenario:** Integration tests contain authorized, active records plus higher-similarity unauthorized, expired, or superseded records across dense, sparse, metadata, and fused retrieval paths.
  - **Expected Result:** `top_k` authorized, active records are returned at full cardinality for every retrieval channel; query plans confirm scope, lifecycle, and expiry predicates filter candidate sets before or during index evaluation.
  - **Failure Behavior:** Post-retrieval or post-fusion application-layer filtering, including hydration of global candidates followed by TypeScript pruning, shall fail validation because it risks cross-tenant exposure and `top_k` recall starvation.
  - **Method:** Integration Test and `EXPLAIN`
- **Source:** `docs/discovery/05-context-memory-and-rag.md` - §Mandatory Pre-ANN Isolation & Selective-Filter Recall
- **Links:** ADR-001, ADR-002, ADR-006, ADR-021, RFC-500, RFC-501, 3.5.UR-02
- **Notes:** This is a mandatory P0 Launch requirement. SQL filtering is required before ranking, `LIMIT top_k`, and RRF; RLS or other database isolation is defense in depth and does not replace explicit scope predicates.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved`) |
| :-- | :-- | :-- | :-- |
| `01-workflow-authoring-sdk` | Vector nodes, `.checkpoint()`, declarative context hydration, and session/attachment references shall compile as serializable Graph IR with no live storage/SDK closure. | REQ-509, REQ-523, REQ-528 | Resolved → REQ-113, REQ-126, REQ-135 |
| `02-durable-execution-engine` | Temporal shall schedule all vector/artifact/memory Activities and sweeper/erasure workflows without using SQL/cache records as resume state. | REQ-501, REQ-502, REQ-505, REQ-507, REQ-536 | Resolved → REQ-207, REQ-208, REQ-225 |
| `03-agent-reasoning-runtime` | Prompt assembly shall consume bounded memory/chunk/context provenance and emit explicit omissions, attachment completeness, and provider handoff notices. | REQ-518, REQ-524, REQ-533 | Resolved → REQ-308, REQ-325 |
| `04-tool-and-capability-registry` | Capability outputs shall offload large/binary payloads and return opaque `ArtifactRef`/window handles with digest and authorization metadata. | REQ-510, REQ-511, REQ-512, REQ-531 | Resolved → REQ-411 |
| `06-backstage-control-plane` | Session, memory, artifact, queue, and history APIs shall enforce anti-IDOR, CAS, follow-up, and user-visible lifecycle/disclosure behavior. | REQ-503, REQ-506, REQ-520, REQ-540 | Resolved → REQ-617, REQ-624, REQ-628 |
| `07-nfrs-security-observability` | Central redaction, audit, encryption, tenant isolation, canonical errors, telemetry cardinality, and verification standards shall be available to every persistence and retrieval boundary. | REQ-534, REQ-522, REQ-527 | Resolved → REQ-001, REQ-008, REQ-012, REQ-014, REQ-019, REQ-025 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :-- | :-- | :-- | :-- |
| `OQ-05-01` | What operator-configured thresholds should bound vector top-k, chunk count/text, aggregate result size, and large-output inline input? | PO | 3.5.UR-02 |
| `OQ-05-02` | What operator-configured retention, cache TTL, inline-artifact, quota, and derived-vector index thresholds should be defaults for first-release deployments? | PO | 3.5.PL-09 |

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Discovery: 05 - Context, Memory & Knowledge Retrieval | L1 | ADR | ADR-001, ADR-002, ADR-006 | Governing scope and tenancy decisions. |
| 2 | §Ephemeral Run Artifact Spillover Store | L16 | REQ | REQ-510, REQ-511 | — |
| 3 | §Typed Prompt Context, Single-Pass Rendering, Trust-Tier Separation & Provider Attribute Minimization | L21 | REQ | REQ-524, REQ-518 | — |
| 4 | §Memory Tier Separation, Curation & Eviction Policies | L31 | REQ | REQ-514, REQ-516, REQ-518 | — |
| 5 | §Mutable Preferences vs. Locked Agent Instructions | L38 | REQ | REQ-518, REQ-524 | — |
| 6 | §Strict PostgreSQL governed memory Scoping & Non-Authoritative Context Guardrails | L43 | REQ | REQ-515, REQ-516 | — |
| 7 | §Short-Term Checkpoint Store Schema & Composite Key Invariant | L52 | REQ | REQ-501, REQ-509 | — |
| 8 | §Pluggable `StateSerializer` Seam on `CheckpointStore` | L59 | REQ | REQ-509 | Standalone contract retired; seam retained on milestone/ArtifactSink writes. |
| 9 | §`CheckpointStore` Connectivity Probe Contract | L64 | Non-Normative Note | — | Replaced by canonical four-store boot connectivity contract in REQ-500. |
| 10 | §Automated Retention Sweeper & Hard-Delete Purging | L69 | REQ | REQ-536 | — |
| 11 | §External Evidence Artifact Storage for Verification Runs (P1) | L75 | REQ | REQ-510 | — |
| 12 | §Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`) | L82 | REQ | REQ-513 | — |
| 13 | §First-Class Durable `Session` Entity & Relational Lineage (P7) | L88 | REQ | REQ-503, REQ-505, REQ-506, REQ-540 | — |
| 14 | §Long-Session Context Compaction & Traceable Checkpoints (P15) | L102 | REQ | REQ-507, REQ-508 | — |
| 15 | §Unified Governance of Auxiliary Inference & Classification-Safe Retrieval/Compaction | L116 | REQ | REQ-518, REQ-524, REQ-534 | — |
| 16 | §Cross-Provider Handoff & Explicit Omission Transparency | L125 | REQ | REQ-524, REQ-533 | — |
| 17 | §Per-Response Resolved Provenance (`RunStore` Turn Records) | L130 | REQ | REQ-533 | — |
| 18 | §Per-Source Context Mode, Mandatory Headroom Reservation & Honest Inclusion Reporting (`full_text` Contract) | L137 | REQ | REQ-518, REQ-524 | — |
| 19 | §Source/Skill Binding Roles, Zero Author-Privilege Inheritance & Preflight Bounds | L147 | Duplicate | REQ-523 | Governed by authoring/capability contracts and this context boundary. |
| 20 | §`StateSerializer.serialize()` Cryptographic Guard on `CheckpointStore` | L161 | REQ | REQ-509 | Standalone checkpoint contract retired; crypto seam retained for snapshot artifacts. |
| 21 | §Decoupled Runtime Persistence Contracts & Dedicated Redis Isolation | L166 | REQ | REQ-500, REQ-538 | — |
| 22 | §Vector Store Connection Sharing & Collection Isolation (PostgreSQL governed memory vs. RAG) | L181 | REQ | REQ-525, REQ-530 | — |
| 23 | ↳ §Architectural Rules for Vector Storage | L189 | REQ | REQ-525, REQ-527 | — |
| 24 | §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`) | L232 | REQ | REQ-526, REQ-528 | — |
| 25 | ↳ §Driver Packages & Environment Policy | L238 | REQ | REQ-526 | — |
| 26 | ↳ §Runtime Resolution & Isolation Rules | L244 | REQ | REQ-527 | — |
| 27 | ↳ §Mandatory Pre-ANN Isolation & Selective-Filter Recall | L251 | REQ | REQ-527, REQ-529 | — |
| 28 | ↳ §Embedding-Space Versioning & Fail-Closed Compatibility | L259 | REQ | REQ-530 | — |
| 29 | ↳ §External Knowledge Store Federation Guardrails | L266 | REQ | REQ-523, REQ-532 | — |
| 30 | ↳ §Pushdown Lexical + Dense Fusion, Scorer Provenance & Parameter Separation | L277 | REQ | REQ-529, REQ-532 | — |
| 31 | ↳ §Pre-Reranker Authorization & Reranker Egress Policy | L284 | REQ | REQ-532, REQ-534 | — |
| 32 | ↳ §Explicit `partial_degraded` Retrieval Outcome | L291 | REQ | REQ-532 | — |
| 33 | §Unified Append-Only Session & ReAct Step Transcript Model | L296 | REQ | REQ-504 | — |
| 34 | ↳ §Memory & Context Diff Snapshots | L306 | REQ | REQ-533 | — |
| 35 | §Three-Tier Memory Hierarchy, Multi-Tenant PostgreSQL governed memory Scoping & Poisoning Write-Gates | L311 | REQ | REQ-514, REQ-515, REQ-516 | — |
| 36 | §Catalog-Driven Memory Invalidation, Source Authority & Temporal Decay | L333 | REQ | REQ-514, REQ-522 | — |
| 37 | §Hybrid Lexical-Semantic Retrieval, Graph Metadata Filtering & Cross-Encoder Reranking | L349 | REQ | REQ-529, REQ-532 | — |
| 38 | §Learning Recurring User Defaults from Clarification Replies | L365 | Explicitly Deferred | DF-25 | Clarification answers are active-run-only at launch. |
| 39 | §Shared-Channel PostgreSQL governed memory Privacy Isolation (`visibilityScope === 'SHARED_CHANNEL'`) | L372 | REQ | REQ-515, REQ-520 | — |
| 40 | §Shared-Channel Context Snapshots, Audience Equivalence & No Silent Promotion | L380 | REQ | REQ-515, REQ-524 | — |
| 41 | §Vendor-Neutral Storage Portability: Canonical SQL Tables & Rebuildable Vector Indexes | L388 | REQ | REQ-539 | — |
| 42 | §Inference vs. Retrieval Storage Ownership | L403 | REQ | REQ-525 | — |
| 43 | §Store-Level TTL Enforcement & Rolling Memory Expiration (`expiresAt`) | L409 | REQ | REQ-536, REQ-537 | — |
| 44 | §Serialized Per-Scope Memory Mutations | L416 | REQ | REQ-519 | — |
| 45 | §PostgreSQL Time-Partitioning & Redis Memory Bounds | L421 | REQ | REQ-500, REQ-538 | — |
| 46 | §Quarantine Bucket `24h` Lifecycle Auto-Purge | L427 | REQ | REQ-536 | Exact 24h lifecycle is discovery detail; accepted retention thresholds remain `[TBD: threshold]`. |
| 47 | §Drill-Verified Vector Index Rebuildability | L432 | REQ | REQ-539 | — |
| 48 | §Three-Stage Organizational Knowledge Promotion Pipeline | L437 | Explicitly Deferred | DF-23 | Launch must preserve seams only. |
| 49 | §Directed-Tree Session Persistence & Anti-Escalation Memory Scoping | L453 | REQ | REQ-504, REQ-515 | — |
| 50 | §Hybrid Catalog Graph Weaver, Asynchronous AST Indexing & Run-Scoped Workspace Store | L459 | Explicitly Deferred | DF-08 | Repository/AST/code-graph indexing deferred. |
| 51 | §Five-Type Memory Architecture, Pre-Ranking Scope Predicates & Promotion Gates | L468 | REQ | REQ-514, REQ-515, REQ-516 | — |
| 52 | §Typed Memory Schemas, SHA-256 Deduplication & Lifecycle Governance | L484 | REQ | REQ-514, REQ-519, REQ-521 | — |
| 53 | §`trace_memory` Flight Recorder, STM/LTM Boundary & Database-Over-Filesystem Rule | L501 | REQ | REQ-504, REQ-514 | — |
| 54 | §Dedicated Typed Table Partitioning, Single-Plan Hybrid Search & Summary-Only Indexing | L511 | REQ | REQ-514, REQ-529 | — |
| 55 | §Memory Manager Architecture & Write-Path Governance | L523 | REQ | REQ-516, REQ-519, REQ-521 | — |
| 56 | ↳ §1. Transactional Promotion Gate (Write Path) | L528 | REQ | REQ-516, REQ-519 | — |
| 57 | ↳ §2. Atomic Supersession & Projection Invalidation (Update Path) | L545 | REQ | REQ-521, REQ-539 | — |
| 58 | ↳ §3. Post-Stabilization Summarization (Trace Compression) | L550 | REQ | REQ-507, REQ-516 | — |
| 59 | ↳ §4. Per-Type Retrieval Fan-Out Strategy | L561 | REQ | REQ-514, REQ-529 | — |
| 60 | §Memory Privacy Primitives, Atomic Erasure & Retention Sweepers | L561 | REQ | REQ-522, REQ-536 | — |
| 61 | ↳ §1. Structural Scope vs. Relevance Metadata | L566 | REQ | REQ-515 | — |
| 62 | ↳ §2. Mandatory Record Provenance | L570 | REQ | REQ-516, REQ-533 | — |
| 63 | ↳ §3. Transactional Tombstones & Cascading Erasure | L578 | REQ | REQ-522 | — |
| 64 | ↳ §4. Record-Level Retention & Scheduled Sweeper Jobs | L614 | REQ | REQ-536, REQ-537 | — |
| 65 | §Document-to-Memory Distillation Lifecycle (Ingest Once, Distill, Reuse) | L627 | REQ | REQ-516, REQ-521 | — |
| 66 | §Converged Storage Substrate: Co-Located Relational Governance & Vector Retrieval | L637 | ADR | ADR-006, ADR-002 | PostgreSQL canonical truth and derived vector separation. |
| 67 | ↳ §1. Core Co-Location Principles | L642 | ADR | ADR-006 | — |
| 68 | ↳ §2. Tiered Storage Boundaries | L668 | REQ | REQ-500, REQ-538 | — |
| 69 | §Memory System Schema Invariants & Promotion Gate Thresholds | L673 | REQ | REQ-515, REQ-516, REQ-539 | — |
| 70 | ↳ §1. Mandatory Scope Columns & Indexing | L678 | REQ | REQ-515 | — |
| 71 | ↳ §2. Truth vs. Vector Acceleration Separation | L689 | REQ | REQ-539 | — |
| 72 | ↳ §3. Type-Specific Promotion Gate Rules & Baseline Thresholds | L692 | REQ | REQ-516 | — |
| 73 | §Architectural Boundary: Stateless RAG vs. Governed Stateful Memory | L701 | Duplicate | REQ-525 | Covered by vector/memory ownership split. |
| 74 | §PostgreSQL governed memory Integration Architecture & Taxonomy Mapping | L711 | REQ | REQ-517 | — |
| 75 | ↳ §1. Mapping Platform Memory Taxonomy to PostgreSQL governed memory Scopes & Metadata | L716 | REQ | REQ-514, REQ-517 | — |
| 76 | ↳ §2. PostgreSQL governed memory Internal Extraction Pipeline & Hardened Constraints | L727 | REQ | REQ-516 | — |
| 77 | ↳ §3. Hardened Adapter Configuration | L733 | REQ | REQ-517, REQ-534 | — |
| 78 | §PostgreSQL governed memory Compiler Boundaries, Safety Gating & Categorical Configuration | L737 | REQ | REQ-517, REQ-534 | — |
| 79 | ↳ §1. PostgreSQL governed memory as a Single-Stack Memory Compiler | L740 | REQ | REQ-517 | — |
| 80 | ↳ §2. Mandatory Client-Side Safety Gating | L743 | REQ | REQ-516, REQ-534 | — |
| 81 | ↳ §3. Reconciled PostgreSQL governed memory `customCategories` & Scope Configuration | L748 | REQ | REQ-517 | — |
| 82 | §User-Initiated Memory CRUD & Governance Reconciliation | L752 | REQ | REQ-521, REQ-522 | — |
| 83 | §PostgreSQL governed memory API Modes, Shared Contract & Platform-Only Capabilities | L761 | REQ | REQ-517 | — |
| 84 | §Two-Stage Memory Feedback and Repair | L781 | REQ | REQ-520 | — |
| 85 | ↳ §1. Stage 1 Immediate Platform-Enforced Suppression | L788 | REQ | REQ-520 | — |
| 86 | ↳ §2. Stage 2 Asynchronous Transactional Repair | L793 | Explicitly Deferred | DF-24 | Autonomous repair and consolidation deferred. |
| 87 | §Backstage Search Integration as Enterprise Document RAG Tier | L799 | Explicitly Deferred | DF-07 | Semantic Catalog/TechDocs RAG deferred; direct APIs remain launch scope. |
| 88 | §Backstage CacheService Backing Store & Redis Isolation | L807 | REQ | REQ-538 | — |
| 89 | ↳ §Reconciliations & Hardening Notes | L815 | ADR | ADR-006 | Redis and RAG/memory architecture reconciled by accepted ADRs. |
| 90 | §Persistence Split: PostgreSQL State Logs & PostgreSQL governed memory + Vector Store | L820 | ADR | ADR-002, ADR-006 | — |
| 91 | §`AgentContext.memory` & Ephemeral `cache` Interface Contract | L829 | REQ | REQ-515, REQ-538 | — |
| 92 | §FinOps Ledger Persistence & PostgreSQL Governance | L835 | Duplicate | REQ-500 | Ledger ownership stays cross-cutting; co-location does not create state authority. |
| 93 | §Hierarchical Session Keys as Isolation, Routing & Concurrency Primitives | L842 | REQ | REQ-503, REQ-505, REQ-538 | — |
| 94 | §Prompt Assembly Precedence: Catalog Entity Grounding vs. Ephemeral Tool Outputs | L853 | REQ | REQ-524 | — |
| 95 | §Lazy Catalog Runbook & Skill Hydration | L863 | REQ | REQ-523 | — |
| 96 | §Two-Stage Compaction Persistence (PostgreSQL governed memory Flush + SessionStore Working Summary) | L868 | REQ | REQ-507, REQ-516 | — |
| 97 | §Live Entity State Slots vs. Append-Only Turn History | L879 | REQ | REQ-504, REQ-524 | — |
| 98 | §Paired State & Artifact Baseline Snapshots in `CheckpointStore` | L886 | REQ | REQ-509 | Standalone checkpoint rewind superseded. |
| 99 | §Transport-Agnostic `SessionStore` & `RunStore` Ownership | L895 | REQ | REQ-503 | — |
| 100 | §Structured Run Diagnostic Trace Retention | L900 | REQ | REQ-504, REQ-533 | — |
| 101 | §Oversized Tool Output Offloading | L905 | REQ | REQ-511, REQ-531 | — |
| 102 | §Structured Catalog Graph Queries vs. Unstructured Vector RAG | L911 | REQ | REQ-523, REQ-525 | — |
| 103 | §Pinned Checklist State Slot in `SessionStore` | L916 | REQ | REQ-504, REQ-507 | — |
| 104 | §Three-Tier Scoped Memory Hierarchy (Principal vs. Entity/System vs. Run) | L922 | REQ | REQ-514, REQ-515 | — |
| 105 | ↳ §Reconciliations & Hardening Notes | L933 | REQ | REQ-514, REQ-515, REQ-534 | — |
| 106 | §Pre-Persistence Vector & Checkpoint Redaction Gate | L938 | REQ | REQ-534 | — |
| 107 | §Content-Addressed Tool Output Handles in `SessionStore` | L945 | REQ | REQ-511, REQ-512 | — |
| 108 | §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync | L950 | Explicitly Deferred | DF-07 | Catalog/TechDocs content-addressed indexing is deferred. |
| 109 | §Entity-Tagged RAG Chunks & Multi-Entity State Slots | L982 | REQ | REQ-527, REQ-523 | — |
| 110 | §Deterministic Pre-Loop Entity & TechDocs Hydration | L987 | REQ | REQ-523 | — |
| 111 | §Pinned Working Set Persistence in `SessionStore` | L994 | REQ | REQ-504, REQ-507 | — |
| 112 | §Versioned Session Transcript Serialization & Forward Upcasters | L999 | REQ | REQ-535 | — |
| 113 | §Windowed Slice Retrieval on Offloaded `ArtifactSink` Blobs | L1011 | REQ | REQ-510, REQ-531 | — |
| 114 | §Agentic Retrieval Scope Intersection & Provider Egress Gate | L1015 | REQ | REQ-515, REQ-532, REQ-534 | — |
| 115 | §Four-State Source Provenance (`RunStore`, RFC-501) | L1024 | REQ | REQ-533 | — |
| 116 | §Run-Linked Working Drafts: Product Boundary vs. Canonical Docs, Memory & Transcripts | L1031 | REQ | REQ-503, REQ-510 | — |
| 117 | §Working Draft Canonical Representation & Deterministic Editing Contract | L1039 | REQ | REQ-510, REQ-513 | — |
| 118 | §Working Draft Single-Writer Revisioning, Durable History & Optional Collaboration | L1047 | REQ | REQ-503, REQ-510 | — |
| 119 | §Working Draft Explicit Context Injection, Token Budgeting & Untrusted Data | L1055 | REQ | REQ-524, REQ-533 | — |
| 120 | §Working Draft Attachment ACLs, Derived Sensitivity, Sanitization & Deletion Cascade | L1062 | REQ | REQ-522, REQ-534 | — |
| 121 | §Subsystem 05 Architectural Decision Matrix - Consolidated Summary | L1069 | ADR | ADR-002, ADR-006 | Consolidated accepted boundaries. |
| 122 | §Sandbox Files, Quarantine & Artifact Capture | L1081 | REQ | REQ-512, REQ-513, REQ-534 | — |
| 123 | §Untrusted Repo Instructions in Context Assembly | L1089 | REQ | REQ-524 | — |
