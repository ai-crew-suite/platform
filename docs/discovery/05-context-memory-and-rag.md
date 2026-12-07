# Discovery: 05 - Context, Memory & Knowledge Retrieval

This staging file collects all raw research and design notes related to short-term execution checkpoints, cross-session semantic memory via Mem0, vector database abstractions, and enterprise Retrieval-Augmented Generation (RAG) over the Backstage Software Catalog and TechDocs. All notes captured here govern how agents persist, scope, and retrieve knowledge across different time horizons.

> **Governing tenancy decision:** [ADR-001](../adr/ADR-001-single-organization-tenancy.md) resolves SD-01. One Backstage installation represents one organization by default, while `tenantId` remains a required, non-empty opaque administrative boundary (normally `"default"`) resolved server-side under RFC-201. Every relational query, state record, and Mem0/vector namespace enforces it through PostgreSQL RLS or composite partition keys. “Multi-tenant” below means these administrative boundaries, not multi-organization SaaS or mutually untrusted organizations with separate IdPs.

> **Governing launch-scope decision:** [SD-03](../requirements/RELEASE-SCOPE.md#resolved--sd-03-long-term-memory-mem0-at-launch) is resolved. Mem0 is a **core platform dependency at launch**, providing governed cross-run long-term memory alongside short-term session/checkpoint state and stateless RAG. Every Mem0 memory namespace, vector partition, and retrieval/extraction operation must enforce the verified `tenantId` and applicable `principalId` / scope boundaries under ADR-001 and RFC-201. A stripped-down launch with session memory and stateless RAG but without Mem0 is explicitly out of scope.

> **Governing connections-framework deferral:** [RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx) defers adopting Backstage's experimental Connections framework (`coreServices.connections` / `ConnectionsService`) as the unified static configuration and bootstrap-credential provider across external vector database services, tool drivers, and LLM providers. None of the framework's 21 built-in connection types is a vector database and external/custom `ConnectionType` registration is not yet a public Backstage API, so external vector stores cannot be configured under `connections` or looked up via `ConnectionsService`, even when using static tokens. Vector-store static configuration and bootstrap credentials therefore keep resolving through the plugin-scoped `app-config.yaml` (`coreServices.rootConfig`) and the core-managed client/credential factory, alongside the Token Broker for dynamic/per-tenant credentials under [ADR-001](../adr/ADR-001-single-organization-tenancy.md) / [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md), while `pgvector` co-located in Backstage's own PostgreSQL stays on `coreServices.database`; credential lookup must stay encapsulated behind the factory seam so `ConnectionsService` adoption remains clean once custom type registration becomes a public Backstage API.

> **Governing vector-storage decision:** [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) resolve CF-06 / `3.5.UR-02`. Mem0 owns governed cross-run memory; `@vectorstores` owns document RAG, author-defined `.vectorSearch()` / `.vectorUpsert()` operations, and large-output inspection; direct Backstage Catalog APIs own exact entity and relationship lookup. `@vectorstores/postgres` (`pgvector`) is the default launch driver with pluggable alternatives, Temporal Activity execution, and mandatory verified-tenant isolation. Catalog/TechDocs semantic retrieval is deferred by `DF-07`, repository/AST/code-graph indexing by `DF-08`, and semantic tool clustering is permanently excluded by `OOS-04`. `ArtifactStore` / blob claim-check persistence remains with upcoming Proposed RFC #5.

> **Governing FinOps decision:** [OWN-02](../requirements/RELEASE-SCOPE.md#8-unclear-ownership-own-xx) is resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). The `FinOpsLedgerStore` persists immutable append-only `FinOpsLedgerEntry` rows in the plugin PostgreSQL database scoped by verified `tenantId` (RLS, `BEFORE UPDATE OR DELETE` trigger, revoked `UPDATE`/`DELETE` grants, `UNIQUE` reservation key), separated from `RunStore` projections (RFC-501). Entries snapshot `rateCardVersion` and unit rates so historical spend never mutates retroactively; `UNKNOWN` usage rows carry null tokens/cost, never zero.

### Ephemeral Run Artifact Spillover Store
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Prompt & Context Anti-Patterns) -->

**Large Output Spillover Storage:** The run-scoped storage layer must support saving oversized tool outputs as addressable run artifacts (referenced by ID or path) so agents can inspect or query slices on demand without holding raw megabytes in active conversation history.

### Typed Prompt Context, Single-Pass Rendering, Trust-Tier Separation & Provider Attribute Minimization (Context / Memory / RAG)

* **Typed named prompt context inputs:** Context/memory/RAG assembled into prompts consumes only typed, named inputs — `entityRef`, `locale`, `timeZone`, `timeAnchor`, and workflow-declared `inputSchema` parameters — declared `required` | `optional` | `unavailable`. Missing a **required** identity, `timeZone`, or policy input MUST fail closed with a typed validation error — never substituting `"Unknown"` or a plausible invented default. Mem0/RAG retrieval scope keys are derived server-side from the verified principal (RFC-201), never from LLM-chosen filters or user-supplied strings.
* **Single-Pass non-recursive substitution & template validation:** Retrieved memories, document chunks, and user strings are data values, not templates. Rendering MUST perform Single-Pass (non-recursive) AST/token substitution: validate template syntax, variable names, and per-variable / total byte-and-token budgets at registration and pre-render; surface unresolved placeholders or budget overflows explicitly rather than silently truncating; and treat substituted values as inert literals so a value containing `{{...}}` is **never** re-evaluated as template syntax (no second-order template injection from repository text, notes, or memory content).
* **Strict instruction vs. data authority separation:** Resolve authenticated principal and Catalog resource facts server-side (RFC-201). Place all user-supplied and retrieved strings (display names, user preferences, notes, repository text, Mem0 memories, `@vectorstores` chunks) inside a lower-trust structured data section (`<user_context>` / `<untrusted_data>`, plus existing `<untrusted_source>` framing for `full_text`) outside the immutable core instruction prefix (`ADR-004`, `RFC-200`, `ADR-018`). Memory is advisory only — a retrieved memory can never alter an approved goal revision, authorize a tool, or override core instructions. Provenance (`source`, `expirationDate`, scope) travels with each retrieved item.
* **Deterministic temporal time anchors:** Context assembly MUST NOT read wall-clock time via `Date.now()` / `datetime.now()`. Prompts assembly MUST declare `timeAnchorMode: 'run_start' | 'turn_start' | 'workflow_supplied'` plus explicit IANA `timeZone`; `timeAnchor` resolves via deterministic Temporal workflow time (`workflow.now()`) or is recorded in an Activity result / turn snapshot in `RunStore` (`RFC-501`) with the prompt hash, so replay across midnight is byte-identical. Memory freshness/retention decisions use the recorded `timeAnchor`, never a fresh wall-clock read during replay.
* **Provider identity minimization (`ADR-008` / `3.3.UR-04.2`):** Transmit only task-necessary identity attributes explicitly approved for the destination `ModelRegistry` provider. Never dump raw user profiles, birthdays, locations, or full RBAC group lists into prompts, memory payloads, or provider calls by default; scheduled/service-principal runs resolve only the bounded service-principal identity without leaking human user fields.
* **Zero prompt-based RBAC (normative):** Group names or role labels in prompt text are **never** an authorization mechanism. All data and tool access MUST be enforced server-side at `CapabilityGateway` (`RFC-400`) and at `@vectorstores` / source boundaries (`RFC-201`) — pre-ANN predicates, per-turn `full_text` re-verification, and dequeue-time re-authorization — so a mid-run RBAC group revocation is enforced immediately regardless of earlier prompt text.


### Memory Tier Separation, Curation & Eviction Policies
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (State & Memory Design Flaws) -->

* **Separate Raw Transcripts from Curated Memory:** Never dump raw conversation logs or unedited tool outputs straight into long-term vector/semantic storage (Mem0), which pollutes semantic retrieval with noise. Maintain a strict boundary between raw run transcripts (audit/replay logs) and curated, structured working/long-term memory (extracted facts, entity relationships, and user/team profiles) that is deliberately updated and pruned. Mem0 extraction candidates MUST be assembled strictly from typed, provenance-tagged source segments (`USER_EXPLICIT` / verified internal context, RFC-501 §2.8) carrying source `eventSeq` / `ArtifactRef` provenance — excluding synthetic skill-prime instructions, `<untrusted_data>` external tool/issue/log payloads, and unverified assistant claims. Extraction logic receives explicit window-truncation metadata and fails closed (never promoting truncated fragments where leading qualifiers or negations may have been clipped) into durable Mem0 entries.
* **Bounded Memory Injection Budgets:** Long-term memory retrieval must inject only a bounded, relevance-ranked summary into the active prompt so historical context never crowds out the current task instructions. Neither `Policy` nor `Preference` memory uses unbounded "exhaustive every turn / no top-k cutoff" injection (O2): applicable mandatory policies are deterministically resolved for `(tenantId, workflowRevision, action/resource, dataClass)` and MUST fail closed (`blocked_missing_required`) when required policy instructions exceed the reserved prompt budget rather than silently truncating a guardrail; preferences are bounded by `maxPreferenceTokens` with deterministic conflict resolution (`explicit turn input > entity/workspace scope > personal preference > default`), keeping version-pinned static instructions/policies in the prompt prefix and volatile retrievals in the suffix (see `RFC-501 §2.7`, `05 §Per-Source Context Mode`).
* **Retention Windows, Compaction & Eviction:** Every memory store and namespace must enforce explicit retention policies (TTLs), deduplication, and periodic compaction/archival rules to prevent unbounded growth and stale-fact drift over time.

### Mutable Preferences vs. Locked Agent Instructions
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Prompt & Context Contamination) -->

* **Strict Boundary Between Memory and System Prompts:** Long-term memory updates (via Mem0 or user preference stores) may only write to scoped user/team preference namespaces—never to the agent's core instruction template. Injected memory must be delimited as untrusted/advisory context data rather than system-level directives. The same boundary applies at extraction input: synthetic skill-prime instructions and unverified assistant claims are never Mem0 extraction sources (RFC-501 §2.8), and extraction failures on window truncation fail closed rather than promoting clipped fragments.

### Strict Mem0 Scoping & Non-Authoritative Context Guardrails
<!-- Source: incoming/AGENT_RECONCILIATION_CONTROLLER_KAZI.md -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the guardrails below are normative launch scope — Mem0 memories are advisory only and never constitute goal state, authorization, approved criteria, budgets, or verification evidence (RFC-007 §2.2 admission gate).

* **Mem0 Is Advisory Only (Never Authoritative):** Retrieved memories from Mem0 must **never** act as the source of truth for goal state, RBAC permissions, approved acceptance criteria, budgets, or verification evidence. Neither similarity/relevance tiers nor extractor confidence scores establish truth, RBAC, policy compliance, or approval authority (O3): a relevance tier states only how closely text matched a query, and extractor confidence is not calibrated verification — promotion requires deterministic provenance, authority, source corroboration, freshness, and, where required, human/system verification.
* **Pre- and Post-Retrieval Tenant/Project Isolation:** Enforce Backstage tenant and project authorization **before** querying Mem0 (via strict `user_id` / `agent_id` / `app_id` / `run_id` identifier scoping and metadata filters) and re-verify authorization before presenting retrieved memories to the model—never rely on LLM-chosen filter parameters.
* **Provenance, Freshness & Untrusted Input Treatment:** Treat all retrieved memories (and repository text) as untrusted, potentially stale advice carrying explicit provenance and `expirationDate` / retention rules. Never allow a retrieved memory to silently alter an approved goal revision or authorize tool execution.

### Short-Term Checkpoint Store Schema & Composite Key Invariant
<!-- Source: incoming/CODING_STANDARDS.md (Section C.1) -->

> **Governing reconciliation (Deploy Anywhere Finding #1; `BD-02` / RFC-501, resolving `CF-11` and `OWN-01`):** the standalone `CheckpointStore` contract below is superseded and retired. Temporal is the sole execution/resume authority; `.checkpoint(name, data?)` is retained only as an author-declared business-milestone / evidence-snapshot primitive recorded in `RunStore` with optional `ArtifactSink` payloads (see `3.5.PL-01`, `3.2.UR-01`). Do not implement a `CheckpointStore` schema, serializer seam, or `ping()` probe from the notes below.

* **`(runId, seq)` Uniqueness & Versioning:** The short-term checkpoint persistence layer must enforce an append-only model indexed by `(runId, seq)` and store an explicit `stateVersion` alongside each checkpoint payload to support safe schema evolution and corruption checks.

### Pluggable `StateSerializer` Seam on `CheckpointStore`
<!-- Source: incoming/CODING_STANDARDS.md (Section C.2) -->

* **Abstract `StateSerializer` Extension Seam:** `CheckpointStore` must expose a pluggable `StateSerializer` interface so raw byte serialization and field-level payload encryption are handled entirely within the storage extension layer rather than hardcoded into core persistence logic.

### `CheckpointStore` Connectivity Probe Contract
<!-- Source: incoming/CODING_STANDARDS.md (Section G.1) -->

* **Lightweight `ping()` Method:** `CheckpointStore` implementations must expose a fast, non-destructive `ping()` / health-check operation (e.g., `SELECT 1` for SQL backends) invoked at boot time to verify database connectivity and credentials before accepting runs.

### Automated Retention Sweeper & Hard-Delete Purging
<!-- Source: incoming/CODING_STANDARDS.md (Section G.2) -->

* **Isolated Storage-Module Cleanup Loop:** Implement an automated background retention sweeper isolated entirely within the runtime storage module (never coupled into core workflow orchestration loops).
* **Hard-Delete Expired Run Data:** When checkpoints, run-step event logs, or ephemeral run artifacts exceed the configured `retention` threshold (evaluated against plaintext `createdAt` metadata), the sweeper must perform an irreversible hard delete to prevent storage bloat and satisfy enterprise data-retention mandates.

### External Evidence Artifact Storage for Verification Runs (P1)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P1 - Predicate evaluation and evidence) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): verifier evidence persists in the redacted `ArtifactSink` behind `evidenceRef` claim-checks per [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / RFC-501, keeping Temporal history compact (RFC-007 §2.3).

* **Reference-Only History Footprint:** Store verbose verifier outputs (test reports, probe logs, diff summaries) in the redacted artifact store keyed by `evidenceRef` so Temporal workflow state remains compact and immune to history size limits.

### Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`)

* **Viewing active/executable content is not equivalent to reading text:** V1 `ArtifactSink` previews default to escaped text, syntax-highlighted code/diff viewers, safe Markdown (`RELEASE-SCOPE 3.6.PL-15`, external `<img>` blocked), and sanitized static Mermaid diagrams (`securityLevel: 'strict'`, no `foreignObject` scripts) — zero external bundler/Tailwind CDN dependencies ([ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md)). Live executable React/HTML iframe sandboxes (Sandpack-style) are deferred (`DF-27` in `RELEASE-SCOPE §4`, requiring isolated origin, `sandbox` without `allow-same-origin`, strict CSP `connect-src 'none'`, self-hosted bundler, explicit operator opt-in).
* **Format-specific renderer & download isolation:** Raw `HTML` and `SVG` artifacts render as escaped source in V1. Artifact download endpoints enforce per-fetch `(tenantId, principalId)` + `PermissionsService` authorization ([RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)), size/MIME limits, `Content-Disposition: attachment`, and `Content-Security-Policy: sandbox; default-src 'none'` so downloaded active files cannot execute scripts in the Backstage origin. **Authorized indirection vs. presigned URLs (Deploy Anywhere Finding #5):** raw `s3://` / `gs://` bucket URIs MUST NEVER be exposed as access control; downloads default to control-plane authorized indirection (per-fetch `(tenantId, principalId)` + `PermissionsService` above), and any optional presigned URL MUST be single-object, `GET`-scoped, short-TTL, and `AuditLogSink`-audited.
* **Edited Preview = New Immutable Revision:** Editing an artifact or proposed patch never overwrites the original verified evidence or approved diff; it creates a new `ArtifactRef` revision (`parentArtifactRef`, `editedBy`, `editedAt`, new `contentHash`, `provenance: 'user_edited'`) requiring fresh `PolicyEvaluator` / HITL approval ([RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)) before any mutating capability can execute it.

### First-Class Durable `Session` Entity & Relational Lineage (P7)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P7 - Resumable, steerable task sessions) -->

* **Decouple `Session` from Individual `Run` Executions:** Model a user/team task `Session` as a durable, first-class entity spanning zero, one, or many sequential Temporal `runId` executions.
* **End-to-End Artifact & Governance Lineage:** Preserve bidirectional foreign-key/index links connecting each `Session` to all child runs, message transcripts, human approval records, and generated artifacts so follow-up runs reconstruct complete, auditable task context.
* **Single-Active-Run-Per-Session Multi-Tab Concurrency Guard (`SESSION_BUSY` / HTTP `409 Conflict`):** Enforce at most one active run per `sessionId` at the PostgreSQL `SessionStore`/`RunStore` persistence boundary via an atomic `activeRunId` optimistic lock / partial unique index `runs(session_id) WHERE status IN ('pending', 'running', 'suspended')`, so two concurrent follow-up submissions (e.g., two open browser tabs on the same idle session) cannot spawn interleaved runs in `SessionStore`. The loser is rejected with canonical `SESSION_BUSY` (`httpStatus: 409`, `disposition: 'non_retryable'`; `07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`) — see `06 §Governed Task Session APIs & Cross-Surface Re-Authorization (P7) — Single-Active-Run-Per-Session Multi-Tab Guard` and [RFC-501 §2.3](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md). Direct `POST /runs` while `activeRunId` is active returns `SESSION_BUSY` unless submitted via the follow-up queue endpoint or the mid-run `steer` endpoint (`3.2.PL-05`).
* **Server-Authoritative Follow-Up Queue (P7):** Queued next-turn follow-up messages and their `ArtifactSink` attachment refs persist in PostgreSQL `SessionStore` keyed by `(tenantId, sessionId, messageId)` with `clientMessageId` idempotency (duplicate submissions dedupe on `clientMessageId`; no split-brain browser-only queue — any tab/device re-joins read the same server queue). Lifecycle: `accepted` → `queued` → (`withdrawn` | `started` with linked `runId` | `failed`), surfaced as typed `AgentStreamPart` events ([RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)) — never silently converted into a `steer` command. Atomic CAS edit and withdrawal (`queued` → `withdrawn`) are permitted only before dequeue; a CAS race during the delivery transition resolves exactly once (either `withdrawn` or `started`, never both). Individual `messageId` and `attachmentRefs[]` identities are preserved even when several queued messages are batched into one turn. Caller permissions and `ArtifactRef` validity are re-verified at dequeue time ([RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)) — a file attached then revoked before dequeue, or a permission revoked mid-queue, fails that message (`failed`) without blocking the rest of the queue. `steer` racing run completion resolves as `applied` or `rejected_too_late` (`02 §Idempotent Mid-Run Steering Signals (P7)`, `3.2.PL-05`), with an explicit follow-up fallback — never a silent conversion.
* **PostgreSQL Full-Text Search over Redacted Session & Run Histories (P7, `3.5.PL-11`):** `SessionStore` / `RunStore` maintain a tenant-scoped `search_tsv` `tsvector` column with a `GIN` index over **already `RedactionEngine`-scrubbed** ([ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)) text only — session titles, user turn messages, assistant summaries, and normalized error messages — with zero extra search engine dependency. The `tsvector` is computed at write time from redacted text (`to_tsvector('english', redacted_text)` or weighted concatenation for title vs. body) within the same PostgreSQL transaction that persists the row, and the `GIN` index (`CREATE INDEX ... USING gin (search_tsv)`) plus mandatory `(tenantId, principalId)` composite predicates enable `websearch_to_tsquery`-driven ranked retrieval (`ts_rank`) against that column. **Never index** raw `ArtifactSink` blobs, unredacted Temporal histories, or `Trace`-class internal tool noise (`CF-07` — `Trace` memory type is strictly forbidden from prompt injection and must equally be forbidden from the `search_tsv` index): only the redacted, user-facing transcript fields listed above enter `search_tsv`. Deleting or erasing a session/run removes its `search_tsv` entry atomically within the same PostgreSQL transaction ([RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)) so deleted content disappears from search results immediately with no stale index entries. Query surface, XSS-safe snippet rendering, and `(tenantId, principalId)` anti-IDOR-before-ranking enforcement are owned by `06 §Full-Text History Search (P7)` (`3.6.PL-19`); security/acceptance verification is owned by `07 §Full-Text History Search Acceptance Checks (P7)`.
* **All-State Session History & Concurrent Multi-Session Isolation (`SessionStore` / `RunStore`, RFC-200 / RFC-501):** `SessionStore` retains every viewer-authorized `Session` across all lifecycle states (`running`, `suspended` awaiting approval/clarification/reauth, terminal `completed`/`failed`/`cancelled`) — history is never completed-only. Each session owns an isolated `activeRunId` / Temporal run (RFC-200, RFC-501) so a user can run multiple workflows concurrently across separate sessions (one tab via sidebar switching or multiple tabs) while `SESSION_BUSY` single-active-run protection applies only *within* each individual session; all sessions share the atomic `FinOpsLedgerStore` budget accounting (RFC-005).
* **Cline-Style Cumulative Session & Run Cost Rollup (`RunStore` / `FinOpsLedgerStore`, RFC-005 / SD-16):** `RunStore` turn records aggregate per-session cumulative cost from `FinOpsLedgerStore` ledger entries: `$spent` sums recorded `estimatedCost` and explicitly flags `+ UNKNOWN` when any turn lacks provider usage metadata (null tokens/cost, never coerced to zero, per ADR-009 / RFC-005). The rollup is computed per session (and per run) so concurrent sessions report independent totals even though they share atomic budget accounting; it is surfaced on each Session History sidebar row and in the active session/run header beside the `$spent / $cap` pill (3.6.UR-04).
* **Per-Viewer `lastViewedAt`, Needs My Attention & Personal Organization (`SessionStore`, RFC-501 / RFC-201):** `SessionStore` persists per-`(tenantId, principalId, sessionId)` `lastViewedAt` plus per-session `pinned: boolean`, `archived: boolean`, `tags: string[]`. The **Needs My Attention** queue is derived server-side for sessions/runs strictly authorized for the viewing `(tenantId, principalId)` (RFC-201) that are `awaiting_approval` (RFC-400), `awaiting_clarification` (CF-14), `reauth_required` (RFC-201), or newly `completed`/`failed` since `lastViewedAt` — never cross-tenant/cross-principal (anti-IDOR). `pinned`/`archived`/`tags` integrate with `?q=...` and `tag:<name>` filtering (06 / 3.6.PL-19); archiving is rejected (`409 Conflict`) while `activeRunId` is active (`pending`/`running`/`suspended`).

* **Immutable Completed Run History & Edit/Regenerate-as-New-Follow-Up-Run (P7, `3.5.PL-11`):** Completed Temporal runs (RFC-002), `RunStore` turn records (RFC-501), WORM audit logs (RFC-004), and ADR-014 committed side-effect records are strictly immutable — editing or regenerating an earlier turn NEVER overwrites/deletes historical `RunStore`/`SessionStore` records or mutates completed Temporal workflow history. When a user edits/resubmits an earlier prompt or regenerates a response on an idle session (`SESSION_BUSY` enforced if `activeRunId` is active), the platform creates a **new follow-up run** (RFC-501) with explicit `parentTurnId` / `branchedFromRunId` lineage referencing the chosen branch point and re-authorizes all referenced `ArtifactRef` attachments (RFC-201 / RFC-400) before prompt assembly.

### Long-Session Context Compaction & Traceable Checkpoints (P15)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P15 - Long-session context compaction and restoration) -->

* **Three-Way Compaction Boundary:** Keep short-term task context compaction strictly separate from both (a) Mem0 cross-session long-term semantic memory and (b) Temporal workflow-history `Continue-As-New` compaction.
* **Bounded, Versioned Session Compaction Checkpoints:** When a durable task session approaches or exceeds model context-window limits, generate a bounded, versioned compaction checkpoint preserving:
* **Manual & Automatic Compaction (`compaction_summary`):** Support threshold-triggered automatic compaction and user-initiated manual compaction via `POST /api/agent-orchestrator/v1/sessions/:sessionId/compact` (idle sessions only). Both write a non-destructive `compaction_summary` checkpoint ([RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)) plus a configurable `retainRecent` verbatim tail; the full original transcript remains visible in the UI and summarizer spend is metered under [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). If the summarizer Activity fails or returns empty output, prior session context is left unchanged and the failure is reported cleanly.
* **Projection-Only Progressive Tool-Output Fading:** Older large tool outputs (`> minPrunableToolChars`) are faded into `ArtifactRef` pointers in model input assembly (Subsystem 03). Fading is projection-only and never mutates canonical `SessionStore` / `RunStore` records.
  * Reference to the approved goal/workflow contract.
  * Key architectural/task decisions made so far.
  * Current workflow execution position/cursor.
  * Unresolved questions and open blockers.
  * Explicit references/IDs pointing back to original source messages and run artifacts.
* **Traceable, Correctable & Non-Authoritative Summaries:** Treat compacted summaries strictly as a compressed working view—never as an authority capable of mutating or overriding an approved goal contract. Maintain lineage links to underlying source messages so operators or workflows can inspect and correct inaccurate summaries.

### Unified Governance of Auxiliary Inference & Classification-Safe Retrieval/Compaction (normative, `3.1.PL-06`, `3.3.PL-02`, `ADR-008`, `3.3.PL-05`, `RFC-201`, `RFC-501`)

> **Normative — retrieval-query rewriting, compaction, embeddings, and reranking are governed egress, not side-channels:** every retrieval-query rewriting call, context compaction call, embedding call, and reranking call MUST route through the central `ModelExecutor` egress, the `ModelRegistry` policy filter (`3.3.PL-02`, `ADR-008`), the `RedactionEngine` (`3.3.PL-05`), authorization (`RFC-201` / `capability_or_model:invoke`), budget (`3.3.PL-03`), and `RunStore` audit (`RFC-501`) pipeline before each external call (see `03 §Unified Governance Across All Auxiliary Inference Paths`). UI filter toggles and interactive presets never substitute for server-side `mandatoryPolicy` enforcement, and utility models — even with distinct approved parameters or credentials — must satisfy the run's highest active data classification plus `regulated` ZDR and region constraints.
>
> **Normative — external extraction / embedding egress (Deploy Anywhere Finding #5):** any external document-extraction (e.g., Tika) or embedding endpoint MUST route through governed `HttpConnector` / `ModelExecutor` egress with explicit destination allowlists, SSRF/DNS guards (`3.4.PL-03`), `ADR-008` residency/redaction gates, and fail-closed `EXTRACTION_UNAVAILABLE` handling — external extraction/embedding endpoints are never assumed private or always available.

* **Compaction over restricted context:** context compaction (`03`) over conversation history containing restricted tool outputs enforces `RedactionEngine` (`3.3.PL-05`) scrubbing and data-classification destination rules before calling the compaction model; a compaction destination below the context classification ceiling fails closed (`NO_ELIGIBLE_MODEL`), and a reopened/continued context is never silently replayed cross-provider below its ceiling (`CONTEXT_CLASSIFICATION_MISMATCH`, see `03`).
* **Failover and degradation:** `ModelRegistry` failover (`3.1.PL-06`) resolves only explicitly approved, capability-compatible, region/ZDR-compliant (and where required, evaluated) candidates — never an arbitrary global default. Optional retrieval enrichments with no eligible model degrade visibly via an `omittedAuxiliaryTasks[]` record in `RunStore` (`RFC-501`) without failing the primary turn; required retrieval steps (embeddings, reranking, compaction, safety checks) with no eligible model fail closed (`NO_ELIGIBLE_MODEL`). Every fallback destination, blocked run, and omitted auxiliary task is surfaced in Backstage (`3.6.PL-05`, see `06`), and user confirmation cannot override organizational `mandatoryPolicy`.

### Cross-Provider Handoff & Explicit Omission Transparency

* **Canonical Provider-Neutral `SessionStore` History (`RFC-501`):** `SessionStore` persists canonical, provider-neutral turn/tool history (append-only directed tree) and **never promises identical raw context across different providers** — provider-signed reasoning blocks, tool-call envelopes, context window limits, modality support, and redaction rules can differ. Cross-provider handoff is therefore a normalized reconstruction by the runtime (03), not a raw prompt transplant.
* **Omission Transparency on Handoff:** When a switch targets a model with incompatible reasoning history, smaller `maxContextTokens` (triggering `RFC-501` compaction, bumping `contextCompactionVersion`), or missing modality support (`supportsVision: false` with image `ArtifactRef`s present), the runtime normalizes/compacts safely and emits an explicit user-visible `AgentStreamPart` notice (`RFC-006`) listing omitted/compacted elements (`omissions[]`); if required attachments cannot be represented, it blocks selection (fail closed) instead of silently dropping them. Compaction appends a summary node via `parentEntryId` (`compaction_summary`) without mutating historical entries, preserving lineage for audit/replay.

### Per-Response Resolved Provenance (`RunStore` Turn Records)

* Every assistant response turn record in `RunStore` (`RFC-501`) records and surfaces what actually executed: `resolvedModelId`, `resolvedProviderId`, `modelTier`, effective parameters, `attachmentArtifactRefs[]` (with versions/digests), `permittedToolIds[]`, `contextCompactionVersion`, and `omissions[]` (as permitted by `ADR-008` redaction policy). This is the durable counterpart of the Backstage UI response card (06): `SessionStore` (canonical transcript) and `RunStore` (turn provenance) must agree on `resolvedModelId` / `contextCompactionVersion` so continuing a session from any response replays under the model and compaction state that actually ran, never a presumed one.
* **Attachment completeness provenance (attaching ≠ supplying full contents):** for each attachment consumed by a turn, `RunStore` turn provenance records `artifactRef`, `version` / `contentHash`, `processingPath` (`inline_text` | `large_output_topk_chunks` | `pdf_text_extract` | `vision_image`), the **approved processing route and egress destination** (`approvedProcessingRoute: 'local_text_layer' | 'approved_ocr_service' | 'direct_multimodal_provider'` with the resolved destination identity, e.g. approved OCR service id or multimodal provider/model ref recorded alongside `processingPath`), and `completeness` (`complete` | `partial` with explicit `omissions[]`, e.g. `truncated_at_bytes`, `unavailable_pages`, `ocr_unavailable_or_failed`, `model_vision_unsupported`). **Partial-batch disclosure (normative):** when a batch of attachments is only partially processed, the provenance record MUST surface every skipped attachment and every omitted byte/page/token range (per-attachment `omissions[]` with the omitted range) to both the user (response card, `AgentStreamPart` notice) and the workflow (typed `omissions[]` in `RunStore` turn provenance) — never silently dropping the remainder of a batch. **Fallback bans (normative):** an OCR failure MUST NOT fall back to a plain text-layer parser and mark an image-only/scanned document `complete`; such a fallback records `completeness: 'partial'` with `ocr_unavailable_or_failed` (or remains `failed`/`partial` per the composer lifecycle below). Attachment bytes MUST NOT be silently routed to an unapproved external OCR service or multimodal provider — only the destination recorded as the approved route may receive bytes; if no approved destination exists, the turn fails closed or records `partial`/`failed`, never an unapproved egress. **Binary pre-egress policy (normative):** text-only redactors do not sanitize binary PDF/image payloads. Before raw binary/PDF/image bytes leave the platform boundary to any OCR or model provider (including `direct_multimodal_provider` uploads), the platform MUST enforce data classification and destination egress policy (`ADR-008` / `3.3.UR-04.2`, `RFC-004`) against the raw bytes' classification — a classification or destination mismatch blocks the egress (`NO_ELIGIBLE_MODEL` / `excluded_policy`), regardless of any extracted-text redaction. — see `03 §Quarantined Attachment Extraction & Mandatory Taint Promotion`. The composer-side lifecycle `uploading` → `scanning_and_extracting` → `ready` | `partial` | `failed` (06 §Streaming Attachment Quarantine Ingress) must be consistent with this record: `partial`/`failed` attachments surface their `omissions[]` on the response card.
* **Fail-closed full-evidence rule:** when a workflow/step declares `requireCompleteExtraction: true`, a `partial` extraction MUST NOT satisfy that requirement — the turn fails closed or asks via `ask_questions` (`CF-14`); partial evidence is never silently promoted to complete.
* **Reauthorization of artifacts and derivative chunks:** on every turn submission, queued follow-up dequeue (P7), and subsequent retrieval/replay, re-verify caller `(tenantId, principalId)` and `PermissionsService` authorization (`RFC-201` / `RFC-400`) for each `ArtifactRef` and its derivative chunks before they enter prompt assembly; referencing a prior session/run (`#run:<id>`) includes only the caller-authorized branch/summary and re-authorizes each linked artifact individually.

### Per-Source Context Mode, Mandatory Headroom Reservation & Honest Inclusion Reporting (`full_text` Contract)

* **Per-source inclusion modes:** Every source/attachment/`ArtifactRef` consumed by a turn declares `requestedMode: 'focused_retrieval' | 'full_text' | 'on_demand_tools'`. `focused_retrieval` injects only budgeted, relevance-ranked chunks/slices; `on_demand_tools` injects no source body and exposes bounded `read_source_window` / inspection tools instead; `full_text` injects the complete available extracted text (subject to the headroom, policy, and reporting rules below). The mode is per-source, not per-turn — a turn may mix modes across sources.
* **Mandatory headroom reservation before any `full_text` injection:** `full_text` may inject only after reserving mandatory token headroom for `systemInstructions`, `activeToolSchemas`, `conversationState`, and `reservedOutputTokens` against the destination model's context window. `availableContextTokens = maxContextTokens - systemInstructions - activeToolSchemas - conversationState - reservedOutputTokens - safetyBuffer` (see `03 §ModelExecutor` ceiling `modelMaxContextTokens - reservedOutputTokens - safetyBuffer`). Headroom is recomputed every turn from the resolved `destinationProvider` / model — a source that fit alone but no longer fits once history and tool schemas are reserved does not fit.
* **Never silently truncate a `full_text` source and report it as full text:** If the full authorized extracted text (`estimatedTokens`) exceeds `availableContextTokens` — including after switching to a provider/model with a smaller context window — the runtime MUST NOT silently truncate, partially inject, or label the source `included_full`. It surfaces `actualInclusionStatus: 'excluded_budget'` with `estimatedTokens` vs. `availableContextTokens`, emits an explicit user-visible notice (`AgentStreamPart`, RFC-006), and prompts the user or workflow to choose a bounded alternative: `focused_retrieval`, a `read_source_window` range, or a larger-context model. Downgrading to a bounded mode only with explicit consent records `actualInclusionStatus: 'downgraded_with_consent'`; without consent the source stays `excluded_budget`. This applies identically on provider/model switches that shrink the window mid-session.
* **Per-turn re-verification across the entire payload:** On every turn, before injecting a `full_text` payload into the destination provider prompt, re-verify `RFC-201` read permissions and `ADR-008` / `3.3.UR-04.2` classification eligibility across the **entire** full-text payload — not a sampled page/chunk — catching mid-session revocations or classification upgrades. Failure records `actualInclusionStatus: 'excluded_policy'` and excludes the source on that turn; no extracted text, chunk, or derivative reaches the prompt, transcript, or search indexes.
* **Untrusted-data framing, independent governance:** Wrap every `full_text` injection in `<untrusted_source sourceId sourceRevision destinationProvider>` framing so the model treats it as data, never instructions. Framing does not grant authority: `RFC-400` capability permissions and approval gates remain independent and are evaluated from verified `(tenantId, principalId)` policy, never from source content.
* **Honest per-source inclusion metadata (durable provenance):** `RunStore` turn provenance records per source: `requestedMode`, `actualInclusionStatus: 'included_full' | 'excluded_budget' | 'excluded_policy' | 'downgraded_with_consent'`, `extractionCompleteness: 'complete' | 'partial'`, `estimatedTokens`, `availableContextTokens` (when `excluded_budget`), `sourceRevision` (with `contentHash`), and `destinationProvider` (with `resolvedModelId`). `included_full` means all available *extracted* text was injected within reserved headroom — nothing more.
* **Full extracted text ≠ complete original document:** When `extractionCompleteness == 'partial'` (e.g., missing OCR page, skipped table, `unavailable_pages`, `ocr_unavailable_or_failed`), the source MUST never be reported as complete original coverage, even if all extracted text was injected (`actualInclusionStatus: 'included_full'` + `extractionCompleteness: 'partial'`). This holds in particular when an OCR failure fell back to a text-layer parser on an image-only/scanned document: the fallback MUST NOT mark the document `complete`. UI badges, `RunStore` records, and model framing must say "full extracted text (partial extraction — omissions: …)", never "complete document". Per-attachment records MUST also carry the approved processing route / egress destination (`local_text_layer` | `approved_ocr_service` | `direct_multimodal_provider`, see above), and any partial-batch skips or omitted byte/page/token ranges MUST be surfaced to both user and workflow via `omissions[]`.

### Source/Skill Binding Roles, Zero Author-Privilege Inheritance & Preflight Bounds (`3.1.PL-11`)

> **Normative — Knowledge reads follow the same four-way bindings as tools:** Every knowledge source, RAG collection, and skill (`3.1.PL-11`) declared on an `AgentDefinition` / `DefinitionManifest` carries exactly one role — **`allowed`**, **`defaultVisible`**, **`requiredDependency`**, **`requiredActionOrEvidence`** (see `01 §Four-Way Binding Semantics` and `04 §Four-Way Binding Enforcement & Zero Author-Privilege Inheritance`). A source/skill binding is a *declared requirement, never a grant*: it never copies the profile author's or promoter's credentials or ACLs onto a run started by another principal, and every read evaluates the **executing principal's** live `(tenantId, principalId)` permissions (`RFC-201`), `PolicyEvaluator` (`RFC-400`), data classification (`ADR-008`), and credential health at preflight *and* per-turn retrieval.
>
> * **`allowed`:** The model may request the source/skill; if the executing principal is not authorized to read the document/collection, the read is denied (`RFC-201`) even though the profile may run.
> * **`defaultVisible`:** Pre-selected/visible in the UI or initial context catalog as convenience only — never grants authorization, never bypasses `RFC-201` / `RFC-400`.
> * **`requiredDependency`:** If unavailable, unauthorized, expired-credential, or over context budget, preflight blocks launch as `blocked_missing_required` with explicit diagnostics; the runtime MUST NOT silently omit it or downgrade it. The same fail-closed rule applies to mandatory policy instructions: required policy text that exceeds the reserved prompt budget returns `blocked_missing_required` rather than a silently truncated guardrail (O2).
> * **`requiredActionOrEvidence`:** The workflow MUST deterministically read the source via an explicit deterministic workflow node (`RFC-200`) with its own schema/idempotency/evidence — never relying on optional LLM retrieval selection.

* **Zero author-credential & zero author-ACL inheritance (normative):** Runs started by a different principal never inherit the profile author's or promoter's document grants, vector-store audience ACLs, or credentials. Per-turn `full_text` re-verification, pre-ANN predicates, and dequeue-time re-authorization all resolve against the executing principal's live permissions (`RFC-201`) plus `RFC-400` approval gates and full input schema validation — so a user allowed to run the profile but not authorized to read a bound document is denied access to that document.
* **Progressive skill disclosure vs. mandatory instructions:** Progressive disclosure (`3.1.PL-11`: compact index → just-in-time `load_skill` hydration) is distinct from mandatory system instructions (the immutable core prefix: `ADR-004`, `RFC-200`, `ADR-018`). Skills render as lower-trust data and never override core instructions.
* **Skill/source preflight bounds (fail closed, never silently truncate):** Each skill declares per-skill token/byte bounds; each source declares inclusion bounds (`availableContextTokens` headroom per `full_text` contract). At preflight (deterministic, LLM-free, `3.4.PL-04`), the runtime verifies every `requiredDependency` / `requiredActionOrEvidence` skill/source is available and within budget. An oversized or unavailable required skill/source returns `blocked_missing_required` with explicit diagnostics (skill/source ID, required vs. available tokens/bytes, which check failed) — never silent truncation, never a downgrade to `focused_retrieval` without consent.
* **Non-use provenance:** `RunStore` turn provenance records `promptIncludedSources[]` as the sources *actually* included in the prompt. When an `allowed` source is not queried by the model, the record accurately reflects non-use (absent from `promptIncludedSources`, with its binding role and actual inclusion status preserved) — non-use is never recorded as use, and use is never inferred from `allowed`/`defaultVisible` declaration.

### `StateSerializer.serialize()` Cryptographic Guard on `CheckpointStore`
<!-- Source: incoming/SECRETS_MANAGEMENT.md -->

* **Pre-Write Snapshot Encryption Seam:** Immediately before persisting a conversational or graph execution snapshot to cold storage (`CheckpointStore`), invoke `StateSerializer.serialize()` to transform cleartext context into an opaque encrypted `Uint8Array` payload when a cryptographic serializer is configured.

### Decoupled Runtime Persistence Contracts & Dedicated Redis Isolation
<!-- Source: incoming/STORAGE_RUNTIME_README_PERSISTENT_STATE.md -->

> **Governing reconciliation (Deploy Anywhere Finding #1; `BD-02` / RFC-501):** the `database`-or-`redis` options for `SessionStore` and `CheckpointStore` below are superseded. The standalone `CheckpointStore` contract is retired and `SessionStore` is PostgreSQL-authoritative (`3.5.PL-01`); Redis is ephemeral-only per `BD-02` and is never an authoritative store for sessions, checkpoints, run records, or audit records. The dedicated-Redis isolation requirement below survives only for ephemeral caches (rate-limit counters, capability-response caching, session scratchpads) and governs the `coreServices.cache` backing store, not durable state.

* **Decouple Runtime State from Vector Storage:** Separate operational run/session/checkpoint persistence from vector embedding stores (e.g., `pgvector` / Mem0) so deployments can mix and match storage technologies independently.
* **Five Core Persistence Contracts:** Standardize runtime persistence behind five distinct interfaces:
  * `SessionStore` (conversational session messages; supports `database` or `redis` with sliding TTL and `maxMessages` cap).
  * `CheckpointStore` (resumable orchestration state; supports `database` or `redis` with sliding TTL).
  * `RunStore` (run records, event logs, statuses, idempotency keys, approvals; **SQL database only**).
  * `ArtifactSink` (artifact metadata and references produced by runs; **SQL database only**).
  * `AuditLogSink` (non-repudiable write and approval audit records; **SQL database only**).
* **Dedicated Redis Instance (Never Use Shared Platform Cache):** When `SessionStore` or `CheckpointStore` uses `redis`, require a dedicated Redis connection (`ai.runtime.stores.redis`) isolated from Backstage's general `coreServices.cache`. Shared cache backends (such as Memcached LRU or per-process memory) introduce unacceptable eviction risks for active sessions and multi-day paused checkpoints. **Eviction classification (Deploy Anywhere Finding #4; `BD-02`, `3.4.PL-07`):** an evictable Redis key (`volatile-lru`) is NEVER the sole proof of an idempotency record, lease, approval decision, revocation, or checkpoint — PostgreSQL is the durable system of record for idempotency (ADR-014) ledgers, approvals, revocations, and `SessionStore`/`RunStore` (see `05 §PostgreSQL Time-Partitioning & Redis Memory Bounds`).
* **Note on Stale File Tree:** Ignore the legacy `security-driver.extension-point.ts` (Vault/KMS) shown in the file's top directory tree; secrets follow the Environment-Driven Credentials policy (`SECRETS_MANAGEMENT.md`).

### Vector Store Connection Sharing & Collection Isolation (Mem0 vs. RAG)

<!-- Source: incoming/VECTOR_DATABASES_THRU_MEM0.md(Sections: Why Mem0 Limits Direct Access, How to Bypass This Limitation in Your Backstage Architecture)  -->

> **Resolved boundary (ADR-002 / RFC-500):** Mem0 remains the governed memory orchestration layer. General document RAG, author vector operations, and large-output inspection use the separate `@vectorstores` contract with separate collections/tables, even when they share a physical cluster. Qdrant examples below are optional-driver illustrations, not the launch default.

Mem0 operates strictly as a high-level **Memory Orchestration Layer** (running fact extraction, deduplication, and fusion pipelines on `memory.add()`) rather than a general-purpose vector ORM. Its internal service class encapsulates the database driver and does not expose a public `.client` handle for arbitrary queries, aggregations, or bulk wipes.

#### Architectural Rules for Vector Storage
1. **Collection-Level Separation (Mem0 Memory vs. Domain RAG):**
   - Mem0 enforces rigid payload schemas and keyword indexes on scope keys (`user_id`, `agent_id`, `run_id`). Directly mutating, deleting, or re-indexing rows inside a Mem0-managed collection corrupts its internal fact-tracking state machines.
   - **Rule:** Heavy domain document catalogs (RAG), catalog embeddings, and bulk-wipeable indexes must be stored in **dedicated vector collections/tables** separate from Mem0's memory collection (`backstage_agent_memory`), even when hosted on the same Qdrant or `pgvector` cluster.
2. **Shared Client / Connection Pool Strategy:**
   - Where supported by the underlying adapter, instantiate the vector database client (e.g., `QdrantClient` or `pg.Pool`) in the Backstage core runtime using TLS and credentials injected via Backstage `RootConfigService` / Secret Manager, and share that pool across RAG services and Mem0.
   - **SDK Caveat (`mem0ai/oss`):** Unlike the Python `mem0` SDK (which accepts `client` in `vector_store.config`), the TypeScript OSS package (`mem0ai/oss`) uses camelCase configuration keys (`collectionName`, `embeddingModelDims`, `url`, `apiKey`) and does not uniformly expose `client` injection across all TS vector store providers. Verify provider support in `mem0ai/oss` at adapter initialization; if unsupported by a given TS driver, configure Mem0 with explicit connection parameters (`url`, `apiKey`, `collectionName`) pointing to the same cluster while keeping RAG operations on the core-managed client.
3. **Tenant-Safe Scope Keys:**
   - All Mem0 reads and writes must pass normalized, tenant-qualified scope identifiers (e.g., Backstage entity refs such as `user:default/alice` paired with `agentId` / `runId`) rather than bare usernames.

```typescript
// Recommended initialization pattern (Reconciled for mem0ai/oss & Enterprise Security)
import { Memory } from 'mem0ai/oss';
import { QdrantClient } from '@qdrant/js-client-rest';

// 1. Core-managed client for RAG catalogs and administrative operations (TLS + Secret Manager)
const ragQdrantClient = new QdrantClient({
  url: config.getString('agentPlatform.vectorDb.url'),
  apiKey: config.getString('agentPlatform.vectorDb.apiKey'),
});

// 2. Mem0 manages its own isolated collection; never mutate this collection directly via ragQdrantClient
const memoryEngine = new Memory({
  vector_store: {
    provider: 'qdrant',
    config: {
      url: config.getString('agentPlatform.vectorDb.url'),
      apiKey: config.getString('agentPlatform.vectorDb.apiKey'),
      collectionName: 'backstage_agent_memory',
      embeddingModelDims: 1536,
    },
  },
});

// 3. Always scope with canonical Backstage entity refs
await memoryEngine.add('User prefers Datadog metrics over CloudWatch alerts.', {
  userId: 'user:default/alice',
  agentId: 'agent:default/observability-advisor',
});
```

* **Connections Framework Deferred (`DF-06`):** An external vector database is conceptually a good fit for Backstage's experimental Connections framework, but none of its 21 built-in connection types is a vector database and external/custom `ConnectionType` registration is not yet a public Backstage API, so external vector stores cannot be configured under `connections` entries or looked up via `ConnectionsService`, even when using static tokens ([RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx)). Vector-store adapters therefore keep static configuration and bootstrap-credential resolution inside the core-managed client factory shown above (`coreServices.rootConfig`, plugin-scoped `app-config.yaml`; Token Broker for dynamic/per-tenant credentials), with credential lookup encapsulated behind that factory seam so `ConnectionsService` can be adopted cleanly once custom type registration becomes public; `pgvector` co-located in Backstage's own PostgreSQL keeps resolving through `coreServices.database`, not `connections`.

### Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`)

<!-- Source: incoming/VECTOR_DATABASES_THRU_MEM0.md (Sections: Vectorstores, Supported Vector Databases, How the ORM-like Interface Works) -->

For domain RAG, document ingestion, author-defined workflow vector operations, and large-output inspection (distinct from Mem0 conversational/fact memory), the platform standardizes on `@vectorstores`. [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) supersede the earlier provider-specific `@vectorstores/*` package sketch while preserving the same vendor-neutrality goal.

#### Driver Packages & Environment Policy
- **`@vectorstores`:** Core application port, driver SPI, logical store/collection/embedding references, and driver contract tests. Workflows never import concrete drivers.
- **`@vectorstores/postgres`:** Default launch driver using `pgvector`; enforces tenant isolation through PostgreSQL RLS or mandatory tenant-first composite partitioning, with explicit tenant predicates in every query.
- **Alternative drivers (including Qdrant):** Pluggable behind the same contract and isolation/contract-test bar. Qdrant is no longer the assumed primary production backend.
- **In-memory/local adapters:** Restricted strictly to local development and automated Vitest suites (CD-13). Prohibited as production fallback.

#### Runtime Resolution & Isolation Rules
1. **Worker Composition-Root Instantiation:** Provider adapters are bound centrally in dedicated Temporal workers using validated configuration and the credential/client-factory seam—never from raw `process.env` reads or clients inside workflow definitions.
2. **Separation from Mem0:** `@vectorstores` indexes operate exclusively on dedicated document/workflow/inspection collections or tables and must never point at collections managed by `mem0ai/oss`.
3. **Verified Scope Injection:** `tenantId`, `runId`, and principal context come from the trusted run binding under ADR-001 / RFC-201. Author metadata filters cannot establish or widen scope.
4. **Temporal Activity Boundary:** `.vectorSearch()`, `.vectorUpsert()`, embedding generation, artifact reads, chunking, and ranking execute as Activities and return bounded results only.
5. **Deferred Seams:** Logical collections, source provenance, content hashes, chunker/embedding versions, metadata filters, tombstones, and rebuild hooks remain available for DF-07 Catalog/TechDocs and DF-08 source-code indexing without shipping those pipelines at launch.

#### Mandatory Pre-ANN Isolation & Selective-Filter Recall (`@vectorstores` Contract & Driver Conformance, ADR-002 / RFC-500 / `3.5.UR-02`)

> **Normative hardening (aligns with RFC-500 §2.4):** Every `@vectorstores` driver — `@vectorstores/postgres` (`pgvector`, default) and any pluggable alternative driver — MUST enforce `tenantId`, audience/resource ACL, and lifecycle predicates **inside the trusted retrieval boundary before returning `topK` candidates**. Post-filtering after a `topK` ANN search is prohibited: it leaks cross-tenant/cross-audience ranking information, silently under-fills results, and breaks anti-IDOR guarantees.

* **Pre-ANN predicate enforcement (never post-`topK` filtering):** The driver SPI accepts only already-scoped, embedded operations. `tenantId` (ADR-001 / RFC-201 verified binding), audience/resource ACL (derived from `PermissionsService` / `PolicyEvaluator` for the calling principal, never from author metadata), and lifecycle predicates (`status === 'active'` / non-tombstoned, `expires_at` not past, retention/soft-archive state) MUST be applied as predicates *inside* the index scan — i.e. in the SQL `WHERE` clause / driver filter plan that the ANN traversal respects — so `topK` counts only authorized, live candidates. Reserved scope keys (`tenantId`, `tenant_id`, `principalRef`, `runId`) in author metadata/filters MUST be rejected (RFC-500 §2.2), never trusted or silently overwritten. RLS (or mandatory tenant-first partitioning) is defense-in-depth and does not license omitting explicit verified-tenant predicates from driver queries (RFC-500 §2.4).
* **Selective-filter recall (no silent recall collapse):** Drivers MUST configure and verify selective-filter ANN behavior so small tenants or restrictive filters do not suffer silent recall collapse. For `@vectorstores/postgres` (`pgvector`) this means strict-order iterative index scans (`iterative_scan` / `hnsw.iterative_scan` equivalent) or an equivalent pre-filtered execution plan that preserves correct bounded `topK` results under selective predicates — plain HNSW with post-filtering is non-conformant. Alternative drivers MUST provide an equivalent mechanism (pre-filtered / filtered ANN, oversampling with predicate-respecting traversal, or exact scan under selectivity thresholds). Driver conformance MUST demonstrate recall preservation for a small-tenant subset inside a large multi-tenant index (see `07 §@vectorstores Driver Conformance Checks`). Index/filter failures MUST fail closed (typed `PlatformError`, RFC-002 disposition) — never fall back to unfiltered or post-filtered search.
* **Strict isolation from Mem0 storage (ADR-006 / RFC-501):** `@vectorstores` collections/tables MUST remain strictly isolated from Mem0 storage. Mem0 is accessed **strictly via governed memory APIs** (`memory.add()` / `memory.search()` / `memory.delete()` under ADR-006 / RFC-501 scope keys) and **never** by querying, mutating, wiping, or re-indexing internal Mem0 vector tables/collections (e.g. `backstage_agent_memory`). Conversely, no Mem0 operation may read or mutate `@vectorstores` document/inspection collections. Shared physical clusters/connection infrastructure are permitted only with distinct tables/collections, distinct lifecycle operations, and independent retention/rebuild paths (RFC-500 §2.1); derived inspection indexes are run-scoped, non-Mem0 data and MUST NOT be promoted into Mem0 implicitly.

#### Embedding-Space Versioning & Fail-Closed Compatibility (ADR-002 / RFC-500 / `3.5.UR-02`)

> **Normative hardening (aligns with RFC-500 §2.3):** Equal dimensions alone do **not** imply compatible vector spaces. Two embedding models can both emit 1536-dimensional vectors whose coordinates are semantically unrelated; mixing them silently corrupts ranking. Every `@vectorstores` collection is therefore pinned to an explicit embedding space and queries fail closed on mismatch.

* **Pinned embedding-space metadata:** Each `@vectorstores` collection binds explicit embedding-space metadata: `(embeddingProvider, embeddingModelId, embeddingModelVersion, dimensions, normalization, prefixProfile)`. Concretely: `embeddingProvider` (e.g. the provider that served the vectors), `embeddingModelId` (model identifier), `embeddingModelVersion` (immutable model revision/date pinned at collection provisioning), `dimensions` (vector width), `normalization` (e.g. unit-norm / cosine-normalized vs. raw, and any provider-side normalization applied before storage), and `prefixProfile` (the exact input-prefix/template profile applied before embedding — e.g. task/instruction prefixes, document-type prefixes, or query-vs-document prefix asymmetry — recorded as a versioned profile identifier plus its hash). `embeddingProfileRef` in RFC-500 resolves to this full tuple; the tuple is stored on `vectorstores_collection` and every `vectorstores_chunk` row, and is validated before any vector I/O.
* **Fail-closed `EMBEDDING_SPACE_MISMATCH`:** If a query's embedding space (resolved from its `embeddingProfileRef` at Activity time) does not exactly match the target collection's pinned tuple — any of provider, model ID, model version, dimensions, normalization, or `prefixProfile` differing — the driver MUST fail closed with `EMBEDDING_SPACE_MISMATCH` (canonical `PlatformError` code, `non_retryable`, registered in `07 §Canonical PlatformError Envelope`) **before** executing similarity search. It MUST NOT mix incompatible vectors, silently re-embed only part of a collection, truncate/pad dimensions, or fall back to a default profile. `EMBEDDING_SPACE_MISMATCH` is distinct from transient embedding/driver outage (`retryable_backoff`) and from dimension-only validation failures.

#### External Knowledge Store Federation Guardrails, Document-Level Authorization Boundaries & Partial Availability (`3.5.PL-05`)

> **Scope boundary — Backstage Search and governed direct capabilities first:** Generic multi-vendor external vector-database federation (`Qdrant`, `Milvus`, external `pgvector`, OpenAI `vector_stores`) is **explicitly excluded from baseline scope** under `3.5.PL-05`. Baseline retrieval is satisfied via (a) **Backstage Search** over the Backstage Software Catalog / TechDocs and (b) **governed direct source capabilities** (`04` — exact Catalog APIs, `find_exact_text`, `search_passages`, `read_source_window` over authorized sources). Evaluation of external store federation is gated on a **concrete enterprise corpus that cannot be served** through those two paths; no federation product, connector matrix, or multi-vendor adapter set is established by `3.5.PL-05`. Any future federation builds on `@vectorstores` (ADR-002 / RFC-500) as the only supported external-store seam — never on direct external-SDK queries from workflow code.

* **Strict document-level authorization & anti-confused-deputy rule (normative):** For any federated external source, relying solely on a **shared service-account credential plus a collection-level grant is forbidden** (confused deputy: the backend service identity can read documents the requesting end user cannot). Authorization requires either (a) **delegated principal identity propagation** (on-behalf-of / delegated identity that the external source itself enforces per-document) **or** (b) **authoritative document-level ACL filtering inside the trusted boundary before chunks enter ranking, prompt context, or citations** — i.e. the trusted boundary resolves the requesting `(tenantId, principalId)` document-level ACL ([RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)) and applies it as pre-ANN predicates (per `05 §Mandatory Pre-ANN Isolation`) against authoritative per-document ACL metadata, not a collection grant. **If document-level authorization cannot be established inside the trusted boundary, the corpus MUST NOT be exposed through that federation path** — fail closed, exclude the source, and do not coerce the collection-level grant into per-document access. A collection-level grant is never a substitute for per-document read access. **Dual-role `entityRef` (normative, O10):** Catalog `entityRef` is both an Access Boundary attribute (ABAC evaluated by `PermissionsService` before ranking) and a Relevance/Context Filter (task type, tags, graph distance) — metadata tag filtering must never substitute for `PermissionsService` authorization.
* **Embedding-space identity for federated results (`embeddingSpaceId`):** Federated hits MUST carry an exact `embeddingSpaceId` = `(modelId, dimension, prefixVersion)` (the federated-surface rendering of the pinned tuple above: `embeddingModelId` + `dimensions` + `prefixProfile` version). The trusted boundary requires **exact `embeddingSpaceId` matching** before a federated hit enters ranking/prompt context; an index built with a **same-dimensional but mismatched embedding model is rejected** (`EMBEDDING_SPACE_MISMATCH`, `non_retryable`). Equal dimensions never imply compatibility (see `05 §Embedding-Space Versioning & Fail-Closed Compatibility`).
* **Mapped provenance & unverified-provenance marking:** Every federated hit MUST map provenance `(sourceUrl, documentId, sourceRevision, page)` and preserve it into `RunStore` provenance and citations. A hit **lacking `sourceUrl` / `sourceRevision` metadata MUST be surfaced with explicit unverified-provenance status** (`provenanceStatus: 'unverified'` or equivalent) — never fabricate a `sourceUrl` / link, never present it as a verified citation. Citations with missing URL/version metadata are unverified by construction.
* **Residency / provider checks & stale-cache prohibition:** Federated results are subject to the same [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / `3.3.UR-04.2` provider and data-residency checks as local results (approved provider/region, `regulated` ZDR policy; query/candidate egress only to approved destinations). **Cached chunks for remotely deleted documents MUST never be served** — remote deletion (tombstone / `sourceRevision` withdrawn / ACL revoked) invalidates local cache/derived chunks immediately; a stale cached chunk is never a fallback for a deleted source.
* **Degraded-store semantics — partial results with explicit `SOURCE_UNAVAILABLE`:** On timeout/outage of a federated external store, the trusted boundary returns **partial results from healthy sources** and surfaces an explicit `SOURCE_UNAVAILABLE` omission in `omissions[]` naming **only the unsearched source identifier** (e.g. `sourceId`) — without leaking protected contents (no chunk text, snippets, counts, or ranking hints from the unsearched store) and without aborting healthy sources. `SOURCE_UNAVAILABLE` is a per-source omission, not a whole-query failure, unless every source is unavailable (then fail closed with a typed `PlatformError`).
* **Explicit collection version migration only:** Remediation requires an explicit collection version migration (`v1` → `v2`): provision a new collection pinned to the new embedding-space tuple, re-embed all authoritative source content into it (preserving canonical chunk text/provenance per RFC-500 §2.3), atomically cut over bindings, then retire the old collection. In-place mutation of a collection's pinned embedding space is prohibited. This applies equally to `.vectorUpsert()` (reject writes whose embedding space differs from the collection pin) and to large-output inspection derived collections (keyed by source digest + chunker version + embedding profile).

#### Pushdown Lexical + Dense Fusion, Scorer Provenance & Parameter Separation (`@vectorstores` Document RAG vs. Mem0 Recall, RFC-500 / `3.5.PL-05`)

> **Boundary restated:** thresholds and candidate limits in this subsection govern `@vectorstores` document/TechDocs RAG only. They are explicitly separate from Mem0 memory recall parameters elsewhere in this file (`Retrieval Budgeting, Similarity Floor` — top `5` memories, cosine `>= 0.75`; `Hybrid Lexical-Semantic Retrieval` §3 — initial pool `topK: 15`, discard `score < 0.72`, inject at most `3–5` memories). Mem0 recall settings MUST NOT be reused as document thresholds, and document thresholds MUST NOT tune Mem0 recall — conflating the two reintroduces the Mem0 vs. document-collection contradiction ADR-002 / RFC-500 resolved.

* **Database pushdown hybrid retrieval (never in-process BM25):** lexical (`tsvector` / `ts_rank`) and dense (`pgvector` ANN) legs execute inside the database — each leg applies the §Mandatory Pre-ANN predicates (verified `tenantId`, server-derived audience/ACL, freshness/lifecycle) as part of its scan plan and returns at most a bounded `candidateLimit` per leg. The driver fuses the two bounded lists with Reciprocal Rank Fusion (`RRF`) inside the Activity/driver boundary and returns at most `topK` fused chunks. Fusion is null-safe (O3): a lexical-only match MUST NOT be zeroed out when the vector distance/score is absent — lexical-only hits are preserved with their lexical rank/score (never coerced to zero). Implementations MUST NOT load full collections into worker memory to build in-process BM25 indexes (memory/latency blow-up at realistic corpus sizes; CD-13's in-memory production-fallback ban). A pluggable alternative driver that cannot push down one leg MUST provide an equivalent bounded, predicate-respecting plan — full-collection fetch fails closed per `07 §@vectorstores Driver Conformance Checks`.
* **Scorer provenance on every retrieved chunk:** each `VectorChunk` returned to the workflow records `scorerType: 'hybrid_rrf' | 'dense_only' | 'lexical_only' | 'reranked'`, `rerankerApplied: boolean`, and `rerankerModelId?` (populated iff `rerankerApplied: true`, naming the `ModelRegistry`-governed reranker model). `dense_only` / `lexical_only` apply when one leg is disabled or unavailable; `reranked` supersedes `hybrid_rrf` only when an approved reranker actually rescored the candidate. Provenance travels with chunk provenance/digests into `RunStore` / `ArtifactSink` records and is never stripped before prompt assembly.

#### Pre-Reranker Authorization & Reranker Egress Policy (`@vectorstores`, ADR-008 / `3.3.UR-04.2`)

> **Normative hardening:** authorization is a pre-egress, pre-ranking invariant, not a post-rerank cleanup. Every path that returns candidates — lexical, dense, cached, and fallback — enforces the identical server-derived filters, and no candidate (nor the query) crosses the egress boundary to any reranker until those filters have been applied inside `@vectorstores`.

* **Identical filters on every path, inside the database:** the server-derived `(tenantId, principalId)` ACL, audience, and freshness/lifecycle predicates (§Mandatory Pre-ANN Isolation) apply inside `@vectorstores` before candidates leave the database across lexical, dense, cached, and fallback paths. Cached candidate lists are keyed to and validated against the same verified binding (an entry built under a different `(tenantId, principalId)` or ACL snapshot MUST NOT be served), and a fallback leg (e.g. lexical-only when dense is unavailable) inherits the full predicate set — never a widened fallback. Post-rerank filtering is prohibited for the same reasons as post-`topK` filtering: it leaks cross-audience ranking signal to the reranker and silently under-fills results.
* **External rerankers are full data-egress destinations:** sending the query plus candidate text to a reranker is data egress of the same class as sending them to a model provider. The reranker endpoint MUST be registered in `ModelRegistry` with `dataResidency`, `zeroDataRetention`, and `approvedRegulated` metadata satisfying ADR-008 / `3.3.UR-04.2` (`regulated` ZDR policy) for the data class in scope before any text is sent. An unapproved or non-ZDR reranker under `regulated` data receives **neither** the query **nor** candidate text — retrieval proceeds unreranked (`rerankerApplied: false`, `scorerType: 'hybrid_rrf'`) or fails closed per the step's evidence requirement, never by leaking text to the unapproved endpoint. Reranker registration belongs to the inference capability layer (`Inference vs. Retrieval Storage Ownership`); indexing and retrieval orchestration never take ownership of the reranker endpoint. All reranker traffic is subject to `RedactionEngine` policy (ADR-008 / RFC-004) before egress.

#### Explicit `partial_degraded` Retrieval Outcome (`@vectorstores`, `3.5.PL-05`)

* **Never present partial results as exhaustive:** when one or more collections/sources fails (driver error, unavailable collection, embedding-space mismatch on a leg) or an optional reranker is unavailable, the retrieval result surfaces `retrievalStatus: 'complete' | 'partial_degraded'` with `failedSources[]` (logical `storeRef`/`collectionId`/source identities that failed — never raw error payloads or cross-tenant content) and `degradedStage` (e.g. `'lexical' | 'dense' | 'fusion' | 'rerank'`), alongside the chunks that were legitimately retrieved. A multi-collection query in which one collection fails therefore returns `retrievalStatus: 'partial_degraded'` even when surviving collections returned hits. **Degradation modes (normative, O4):** every fallback tier surfaces an explicit mode + reason — `hybrid` | `lexical_only` | `exact_only` | `index_rebuilding` | `stale_projection` | `unavailable` — in run telemetry and in the `05 §Memory & Context Diff Snapshots` context snapshot, never as an apparently equivalent result with a hidden scoring change. Every tier MUST preserve the full hard predicate set: `(tenantId, principalId, entityRef?)` ACL/authorization, active lifecycle status, retention TTL, and `RedactionEngine` policy (see `05 §Mandatory Pre-ANN Isolation`).
* **Fail-closed full-evidence rule:** when the workflow step declares `requireCompleteEvidence: true`, a `partial_degraded` result MUST NOT satisfy that step — the Activity fails closed with a typed `PlatformError`, or the workflow requests confirmation via `ask_questions` (`CF-14`), mirroring the `requireCompleteExtraction: true` rule for attachments (`Per-Response Resolved Provenance`). Only steps without that declaration may consume `partial_degraded` results, and then only with the degraded sources disclosed in provenance and prompt-assembly context, never silently promoted to complete evidence.

### Unified Append-Only Session & ReAct Step Transcript Model
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 2: Opaque Failure Points, Footnote 3) -->

Rather than splitting conversation turns and internal reasoning steps across separate tables or writing local JSONL files (which violates stateless worker and compliance rules), `SessionStore` persists every turn and intermediate ReAct step as an **append-only, parent-child linked event stream** (`id`, `parentId`, `runId`, `nodeId`, `seq`):

- **User Turn (`role: "user"`):** Records the sanitized user prompt or signal payload.
- **Intermediate ReAct Reasoning & Action (`role: "assistant"`):** Records structured content blocks for model reasoning (`type: "thinking"`), one or more tool invocations (`type: "toolCall"` with `toolCallId`, `toolName`, and normalized `arguments`), token usage, and cost metadata.
- **Intermediate ReAct Observation (`role: "toolResult"`):** Recorded immediately after execution, referencing `toolCallId`, `toolName`, the sanitized `content` returned to the LLM, and a structured `details` payload for audit/UI inspection.
- **Final Assistant Response (`role: "assistant"`):** Records the final `type: "text"` output delivered to the user.

#### Memory & Context Diff Snapshots

- To distinguish retrieval drift from prompt or tool failures, each reasoning turn records a **context diff snapshot** capturing the exact Mem0 memory IDs, RAG document chunk IDs, Backstage Catalog `entityRefs` injected into the prompt, and pre/post-compaction token counts. **Snapshot schema (normative, O1–O4):** each snapshot MUST record together — ordered selected IDs/versions, retrieval mode (`hybrid`/`lexical_only`/`exact_only`/`index_rebuilding`/`stale_projection`/`unavailable` + reason, see `05 §Explicit partial_degraded Retrieval Outcome`), `scorerVersion`/`rerankerVersion`, policy/prompt/model versions, context-budget decisions (including dropped preference IDs + reason codes and dropped-item reason codes), and degradation mode — subject to `RedactionEngine`, `PermissionsService` re-verification, retention TTLs, and `legalHold` (snapshots/identifiers are minimized, authorized, and expire under the same data rules). Exact context reconstruction requires a permitted, non-expired `ArtifactRef` snapshot or immutable version; digests verify retained bytes only and do not restore expired/erased content (three-goal replay honesty, `02 §Revision Dependency Provenance`).
- **Active occupancy vs. cumulative spend (normative, additive):** the context-diff snapshot records active prompt occupancy (`currentContextTokens / maxPromptTokens`) separately from cumulative `RFC-005` run token/cost spend; the Backstage session UI renders the two as distinct figures, and a compaction marker records pre/post-compaction `currentContextTokens` alongside the cumulative spend to date.

### Three-Tier Memory Hierarchy, Multi-Tenant Mem0 Scoping & Poisoning Write-Gates
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 10: Cross-Session Memory Hygiene) -->

To prevent context rot while eliminating cross-team data leakage and stale infrastructure advice, the platform replaces flat Markdown memory files with a three-tier memory architecture:

1. **Three-Tier Memory Mapping:**
   - **Tier 1 — Hot Working Memory (Vercel AI SDK `messages` + `experimental_prepareStep`):** Holds active turns in memory; prunes or summarizes verbose tool results immediately after step completion.
   - **Tier 2 — Durable Workflow Checkpoints (Temporal State & `CheckpointStore`):** Owns multi-step execution state, pending HITL approvals, and artifact references across `Continue-As-New` boundaries.
   - **Tier 3 — Distilled Cross-Session Semantic Memory (`mem0ai/oss`):** Stores only distilled facts, verified preferences, and post-mortem lessons—never raw transcripts or unparsed logs.
2. **Strict Multi-Tenant & Blast-Radius Mem0 Scoping:**
   - Every Mem0 read and write enforces mandatory `tenantId` isolation and partitions records across three blast radii:
     - **Developer Scope (`userId: userEntityRef`, `metadata.tenantId`):** Private user preferences (e.g., preferred IaC format, diff verbosity).
     - **Service / Catalog Scope (`metadata.tenantId`, `metadata.entityRef`):** Shared operational facts bound to a specific Backstage Catalog entity (e.g., `component:default/payments-api`), gated by Backstage `PermissionsService` (`catalog.entity.read`) before retrieval.
     - **Workflow Run Scope (`runId: temporalWorkflowId`, `metadata.tenantId`):** Ephemeral scratchpad memories purged automatically via TTL / cleanup activity when the Temporal workflow completes.
3. **Write-Gate & Memory Poisoning Prevention:**
   - Never write raw external payloads (GitHub issues, PR bodies, READMEs, CI logs) directly into Mem0.
   - Enforce a strict **Zod** extraction schema tagging every memory with `sourceType`, `confidence`, and `verifiedBy` (`user` | `system` | `agent_inferred`).
   - **Taint-Aware Write Block:** When a workflow run is flagged `tainted = true` from untrusted external input, automatic writes to persistent `userId` and `entityRef` Mem0 scopes are blocked unless explicitly approved by a human reviewer.
   - **Cross-path atomic memory quota (normative, additive; no new ADR/RFC, no renumbering):** configured per-scope memory quota/capacity bounds (`06 §Scoped capacity indicators`, `3.5.PL-07/08`) MUST be enforced uniformly across **every** write path — manual UI create/update, model-proposed writes, background extraction, retries, and repair — using replacement deltas (`newUsage - priorEntryUsage`, so an update charges only the net change) and serialized per-scope admission: a `(tenantId, scopeId)` advisory lock / atomic PostgreSQL quota ledger MUST serialize admission rather than unsynchronized read-then-write checks. Any external provider-side cap that cannot guarantee cross-replica atomicity MUST be labelled advisory and MUST NOT be treated as the authoritative quota. Quota exhaustion fails the write closed with a typed `PlatformError` (never silent truncation or eviction of another entry).
4. **Retrieval Budgeting, Similarity Floor & Temporal Decay:**
   - Cap startup retrieval to a strict token/item budget (e.g., top `5` memories with cosine similarity `>= 0.75`) and apply an exponential time-decay reranker on `updatedAt` alongside MMR deduplication so outdated infrastructure quirks do not override current operational state. The `>= 0.75` floor is a **per-model/per-corpus calibrated configuration parameter**, not a universal constant: it is calibrated per embedding model/corpus (see `05 §Calibrated Retrieval Evaluation`), and `scorerVersion` is recorded in the `05 §Memory & Context Diff Snapshots` context snapshot (O3).

### Catalog-Driven Memory Invalidation, Source Authority & Temporal Decay
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 19: Stale and Conflicting Facts) -->

Because engineering infrastructure changes rapidly, Mem0 is governed by strict source-of-truth boundaries, provenance authority rules, and time-decay scoring:

1. **Software Catalog as Authoritative Source of Truth:**
   - Mem0 stores **tacit knowledge, post-mortem lessons, and user preferences**—never structured metadata already owned by the Backstage Software Catalog (`spec.owner`, `spec.lifecycle`, repository URLs, entity annotations).
   - **Event-Driven Invalidation:** Subscribe to `@backstage/plugin-events-node` for `catalog.entity.updated` and `catalog.entity.deleted`. When an entity transitions to `lifecycle: deprecated` or transfers `spec.owner`, dispatch a Temporal Activity to mark `entityRef`-scoped memories as `status: 'archived'`.
2. **Provenance Metadata & Authority Hierarchy:**
   - Every Mem0 write attaches structured metadata: `tenantId`, `entityRef` (optional), `sourceType` (`'user_explicit' | 'post_mortem' | 'agent_inferred'`), `verifiedAt`, `ttlDays`, and `status` (`'active' | 'archived'`).
   - **Conflict Resolution Precedence:** Explicit user statements (`user_explicit`) strictly override `post_mortem` and `agent_inferred` records regardless of vector distance.
3. **Exponential Temporal Decay, MMR & Freshness Attribution:**
   - Wrap `mem0.search()` in a retrieval reranker that filters `status === 'active'`, multiplies cosine similarity by an exponential decay weight (`exp(-lambda * ageInDays)`), applies MMR deduplication, and formats each injected memory with its relative age (e.g., `[Verified 3 days ago] Service X requires VPN flag on staging`) so the model weighs recency explicitly.
4. **Soft-Archive vs. Compliance Hard Deletion:**
   - Automated consolidation soft-archives superseded operational notes (`status: 'archived'`) for audit traceability, whereas explicit user **Forget** requests or retention-policy expirations execute hard deletion (`mem0.delete()`) plus an immutable `AuditLogSink` event.

### Hybrid Lexical-Semantic Retrieval, Graph Metadata Filtering & Cross-Encoder Reranking
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 20: Retrieval Noise) -->

Pure dense-vector similarity degrades on exact engineering identifiers (`auth-service-v1` vs. `v2`, `CrashLoopBackOff`, Jira keys, Terraform IDs). Retrieval combines structural graph filtering, lexical keyword matching, and reranking:

1. **Deterministic Catalog-Graph Metadata Pre-Filtering:**
   - Unfiltered global `mem0.search()` calls are prohibited. Every query must filter by `tenantId`, `status === 'active'`, and explicit scope keys:
     - Caller `userId` (`userEntityRef`) for personal preferences.
     - Target `metadata.entityRef` plus its RBAC-authorized 1-hop Backstage Software Catalog neighbors (`dependsOn`, `partOf` edges verified via `PermissionsService`) for service context.
2. **Hybrid Dense + Lexical (BM25 / `tsvector`) Search:**
   - Pair dense embeddings with native keyword scoring (Qdrant hybrid dense+sparse BM25 or PostgreSQL `tsvector` full-text search) so exact service slugs, error codes, and annotation keys receive lexical boosts alongside semantic similarity.
3. **Cross-Encoder Reranking & Hard Relevance Floor:**
   - Fetch an initial candidate pool (`topK: 15`), score candidates with a VPC/compliance-approved cross-encoder reranker against the current query, discard candidates below `score < 0.72`, apply MMR deduplication, and inject **at most 3–5 memories**. The `< 0.72` cutoff (and promotion cutoffs such as `>= 0.7`, below) are **per-model/per-corpus calibrated configuration parameters**, not universal constants: record `scorerVersion`/`rerankerVersion` in the context snapshot (O3). Similarity tiers and extractor confidence never establish truth, RBAC, policy compliance, or approval authority (see `05 §Mem0 Is Advisory Only`).
4. **Authoritative TechDocs/Skills vs. Probabilistic Mem0 Separation:**
   - Store human-authored architecture runbooks and SOPs in Backstage TechDocs / GitOps Skill Bundles (retrieved deterministically via skill activation or two-step `search_techdocs` -> `read_techdocs_slice` snipping), reserving Mem0 strictly for learned preferences and experiential post-mortem facts.

### Learning Recurring User Defaults from Clarification Replies
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 24: Ambiguity and Over-Eagerness) -->

> **Governing decision (SD-17 resolved, 2026-12-04):** Resolved as deferred by `DF-25` in [RELEASE-SCOPE §4](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx). In V1, `ask_questions` (`CF-14`) answers apply strictly to the active run with zero silent preference writes. The autonomous standing-preference capture below (persisting clarification answers to `userId`-scoped Mem0) is a post-launch design sketch retained for provenance, not a V1 requirement. Under DF-25's Architectural Constraint, `ask_questions` (`CF-14` / `RFC-002` §2.3 / `RFC-006`) and `RFC-501` write-gates MUST preserve optional extension metadata hooks (`preferenceKey?`, `remember?: boolean`) on clarification definitions/responses and MUST keep user-scoped preference storage cleanly separated from Mem0 semantic recall.

- **Explicit Preference Capture (deferred design sketch — DF-25):** When an authenticated user answers a clarification prompt with a standing preference (e.g., *"Always default my troubleshooting queries to `staging` unless I specify `prod`"*), the post-turn memory extraction activity persists that rule to `userId`-scoped Mem0 with `sourceType: 'user_explicit'` and `verifiedBy: 'user'`—strictly gated to direct human replies from `actorUserRef`.

### Shared-Channel Mem0 Privacy Isolation (`visibilityScope === 'SHARED_CHANNEL'`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 29: Multi-Party and Group Chat Etiquette) -->

To prevent private developer preferences or sensitive 1:1 notes from leaking into public Slack channels or GitHub PR threads:

- **Programmatic `userId` Retrieval Block:** Whenever `visibilityScope === 'SHARED_CHANNEL'`, the Mem0 retrieval middleware strips `userId` from query filters completely. Queries are restricted strictly to `tenantId` paired with shared `metadata.entityRef` or `metadata.channelId` scopes.
- **No Unreviewed Personal Memory Writes from Group Threads:** `SHARED_CHANNEL` turns never write to `userId`-scoped Mem0 namespaces.

### Shared-Channel Context Snapshots, Audience Equivalence & No Silent Promotion (normative, `3.5.PL-11`, `3.5.UR-02`, `RFC-201`, `RFC-501`)

> **Normative — context assembled for a shared-channel turn is a governed, immutable snapshot, not the live timeline (Open WebUI Channels review, Findings #1–#10; no new ADR/RFC, no renumbering):** Implemented once in core (`02` Temporal layer + `04` `communication` runtime + `06` control plane); chat drivers supply only normalized transport events and never assemble context.

* **Immutable start-of-turn snapshot (`3.5.PL-11`):** Each turn freezes a bounded window (`N` messages / token budget) with `actorType` (`human | platform_agent | external_bot | webhook`) and speaker identity per message and attachment provenance, anchored to the spawned child/branch `runId` (`02 §Shared-Channel Thread-to-Session Mapping`). Messages outside the window are absent unless retrieved via an authorized `comms.readThread` / `comms.searchMessages` tool (`04`, `SD-07`) — enforced server-side, with time-range/result-count/context-budget limits, pre-output filtering of inaccessible channels, and `(channelId, threadId, messageId, timestamp)` citations that re-check ACLs when opened. Post-start edits/deletes are audit deltas, never silent in-flight mutations; attachment ACLs are re-verified before delayed dispatch/handoff.
* **Four-check audience equivalence before disclosure (`RFC-201`, `ADR-008`):** Before any shared-channel post, core enforces source-read, invocation (`Speaker Permissions ∩ Channel Capability Profile`), destination-write, and audience-equivalence checks (`04 §Shared-Channel Core Governance`), **re-verified at publication time** so a mid-run guest join or visibility change reroutes output to a safe status stub + `notifyUser` / authenticated Backstage deep-link (`3.6.PL-05`) that re-verifies RBAC/ACLs on open. Per-turn speaker identity is resolved fresh with turn-scoped OBO credentials — no thread-creator credential carryover. **Cross-surface re-evaluation (normative, O10):** principal standing, purpose, and shared-channel audience restrictions are re-evaluated fresh on every consumer surface — chat, autonomous agents, and human views — since one store does not imply one shared authorization context.
* **Discussion is not decision; no silent promotion:** Channel messages enter prompts only as `<untrusted_source>` data. Retrieval must distinguish informal discussion from approved decisions (authoritative PRs/tickets/approvals), and chat summaries are never silently promoted into Mem0 or TechDocs — only via the governed promotion workflow (`05 §Three-Stage Organizational Knowledge Promotion Pipeline`, `DF-23` seam; `3.5.PL-07/08` write-gates). `SHARED_CHANNEL` turns additionally never write to `userId`-scoped Mem0 namespaces (above).

### Vendor-Neutral Storage Portability: Canonical SQL Tables & Rebuildable Vector Indexes
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 33: Vendor-Locked State and Migration Pain) -->

Because horizontally scaled Kubernetes pods cannot rely on local SQLite or Markdown files, the platform achieves open-format portability by separating **canonical SQL/object-storage truth** from **disposable, rebuildable vector indexes**:

1. **Canonical Memory Table (`agent_memories_canonical`) + Rebuildable Vector Index:**
   - Persist every distilled memory's canonical plain-text fact, scope keys (`tenantId`, `userId`, `entityRef`, `runId`), provenance metadata (`sourceType`, `verifiedAt`, `status`), and embedding model version in a standard PostgreSQL table (`agent_memories_canonical`) *before* indexing into self-hosted `mem0ai/oss` (`pgvector` or Qdrant).
   - Treat vector embeddings as a **derived, disposable search index**—enabling zero-loss embedding model upgrades or vector store migrations via background re-indexing from PostgreSQL.
2. **Vendor-Neutral `SessionStore` & `AuditLogSink` Schemas:**
   - Persist conversation turns and ReAct step events in append-only PostgreSQL JSONB tables conforming to open, provider-agnostic message schemas (`id`, `parentId`, `role`, `content`, `toolCalls`, `toolResults`) rather than relying solely on Temporal's internal Protobuf history blobs.
3. **Clean Repository Port Abstractions:**
   - Isolate all `mem0ai/oss`, vector DB, and object-storage SDK calls behind strict TypeScript interfaces (`MemoryStore`, `SessionStore`, `CheckpointStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`) so storage backends can be swapped in a single adapter package without touching workflows or reasoning logic.
4. **Object-Storage Tiering (`.jsonl.gz` / `.md`):**
   - Offload oversized tool outputs, browser ARIA snapshots, and archived compliance transcripts as standard gzipped JSONL (`.jsonl.gz`) or Markdown (`.md`) blobs in KMS-encrypted S3/GCS (`tenants/<tenantId>/runs/<runId>/...`), storing only content-addressed URI references and SHA-256 checksums in PostgreSQL.

### Inference vs. Retrieval Storage Ownership
<!-- Source: incoming/CAPABILITIES_EXTENSION_POINTS.md -->

* **Model and Storage Responsibilities Stay Separate:** Embedding and reranking implementations are inference capabilities; chunking, canonical document persistence, vector indexing, and retrieval orchestration belong to the RAG/storage layer. Retrieval may call registered inference capabilities, but inference provider modules must not create vector stores or take ownership of indexing pipelines.
* **Keep Embeddings as Rebuildable Projections:** Changing an embedding provider or model can require re-indexing, but must not change canonical document or memory truth; preserve the existing rebuild-from-canonical-data contract.

### Store-Level TTL Enforcement & Rolling Memory Expiration (`expiresAt`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 34: Data Retention and Sensitive Content Scrubbing) -->

- **Knowledge validity ≠ storage retention (normative, O7):** every record in `agent_memories_canonical` and `mem0ai/oss` carries three separate field groups — **knowledge validity** (`observedAt`, `verifiedAt`, `revalidateBy`, absolute `maxFactAge`), **storage retention** (`expiresAt` / `retentionUntil`), and **utility metrics** (`retrievalCount`, `lastUsefulFeedbackAt`, used for ranking/archival review only). Passive model retrieval/consumption MUST NOT extend factual validity or `retentionUntil` on volatile operational facts: factual freshness renews only via source revalidation (`verifiedAt` refresh) or explicit authorized user confirmation, subject to the absolute `maxFactAge` ceiling. (Supersedes the former rolling 180-day usage-extension rule.)
- **90-Day `SessionStore` Transcript Pruning:** Conversational message rows in `SessionStore` older than `90 days` are purged by the nightly retention sweeper, retaining only non-sensitive run header metadata (`runId`, `actorUserRef`, `workflowId`, `status`, timestamps) linked to `AuditLogSink`.
- **24-Hour `ArtifactSink` Lifecycle Expiration:** Temporary tool-output blobs, ARIA snapshots, and diff artifacts in S3/GCS expire automatically after `24 hours` via bucket lifecycle policies unless explicitly pinned to a compliance hold.

### Serialized Per-Scope Memory Mutations (Preventing Deduplication Races)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 37: Split-Brain State Across Devices) -->

- **Single-Writer Scope Serialization:** Concurrent workflows operating on behalf of the same user or Backstage Catalog entity must never execute `mem0.add()` / `mem0.update()` in parallel against the same `(tenantId, scopeKey)`. All memory mutations enqueue through a per-scope serialized writer so Mem0's fact-fusion state machine processes updates strictly in order.

### PostgreSQL Time-Partitioning & Redis Memory Bounds
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 39: Runaway Processes and Resource Leaks) -->

- **Monthly Time-Range Partitioning (`SessionStore` & `AuditLogSink`):** Partition high-volume event tables (`agent_session_events`, `agent_audit_log`) by month in PostgreSQL so retention sweepers drop expired conversational partitions instantaneously via `DROP TABLE` without dead-tuple table bloat or autovacuum stalls.
- **Mandatory Redis Key TTLs, `volatile-lru` & `noeviction` OOM Handling (Deploy Anywhere Finding #4; `BD-02`, `3.4.PL-07`, `3.5.UR-04`):** Configure Redis with `maxmemory-policy volatile-lru` and require every transient key (SSE streams, resource leases, idempotency records, alert fingerprints, rate-limit counters) to declare an explicit `EXPIRE` TTL on creation. TTL is cleanup, not a retention guarantee: **an evictable Redis key (`volatile-lru`) is NEVER the sole proof of an idempotency record, lease, approval decision, revocation, or checkpoint.** PostgreSQL is the durable system of record for the `ADR-014` idempotency (operation) ledgers, approvals, revocations, and `SessionStore`/`RunStore`; Redis entries for those classes are read-cache front-ends only, and a cache miss or early eviction MUST fall through to PostgreSQL unique-key verification before any dispatch or authorization decision. If `noeviction` is used on a coordination Redis instance, replicas MUST handle `OOM` write rejections explicitly — falling back to PostgreSQL on cache/dedup writes and failing closed on security/quota gates (`POLICY_UNAVAILABLE` / `POLICY_DISABLED_BY_ADMIN` where applicable) — never silently ignoring a rejected write.

### Quarantine Bucket `24h` Lifecycle Auto-Purge
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 44: Malicious File & Media Payloads) -->

- **Ephemeral Quarantine Prefix Expiration:** Configure S3/GCS lifecycle rules to permanently purge all raw uploads and intermediate parsed files under `tenants/*/quarantine/*` after `24 hours`.

### Drill-Verified Vector Index Rebuildability
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 48: Backup Verification and Restore Drills) -->

- **Monthly Index Reconstruction Proof:** During automated monthly DR drills, the derived Mem0 vector index (`pgvector` collection / Qdrant collection) is intentionally dropped and rebuilt deterministically from `agent_memories_canonical` via `rebuildVectorIndexFromCanonicalSql`—verifying zero semantic-search data loss across embedding or vector-engine migrations.

### Three-Stage Organizational Knowledge Promotion Pipeline
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 52: Organizational Memory vs. Personal Memory Governance (Who Owns Learned Knowledge?)) -->

> **Governing decision (SD-17 resolved, 2026-12-04):** Resolved as deferred by `DF-23` in [RELEASE-SCOPE §4](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx). The automated three-stage promotion pipeline below is post-launch design context, not a V1 requirement. In V1, knowledge flows only through direct scoped writes (`private`/`team`/`org` via `RFC-501` write-gates) and explicit PR authoring (`scm` driver). Under DF-23's Architectural Constraint, `RFC-501` memory records and `3.5.PL-08` management APIs MUST preserve `scope` (`private`/`team`/`org`), `sourceRunId`, `createdBy`, and suppression/audit metadata (`RFC-004`) so multi-stage promotion and scheduled consolidation (`OWN-11`) can layer on post-launch without schema migration.

To prevent operational discoveries from remaining trapped in one engineer's private memory while stopping unverified guesses from polluting team-wide context, learned knowledge flows through a gated three-stage promotion pipeline (post-launch design sketch — DF-23):

1. **Stage 1 — Personal Developer Memory (`tenantId` + `userId`):**
   - Auto-captures individual workflow preferences, formatting choices, and personal defaults (`sourceType: 'user_explicit' | 'agent_inferred'`). Strictly isolated to that user's private sessions.
2. **Stage 2 — Team / Catalog Entity Memory (`tenantId` + `metadata.entityRef`):**
   - Shared service operational truths (e.g., *"Service X's Redis cluster fails over slowly if `maxclients` exceeds 5,000"*) cannot auto-promote from casual chat. Promotion to `entityRef` scope requires either:
     - **Explicit Authorized Confirmation:** An engineer verified via `PermissionsService` / `spec.owner` membership confirms *"Save this runbook note for ``?"*, or
     - **Verified Post-Mortem Workflow:** Emitted by a completed, untainted post-mortem Temporal workflow bound to that `entityRef`.
3. **Stage 3 — Canonical TechDocs / `SKILL.md` GitOps PR:**
   - High-value, repeatedly retrieved `entityRef` memories (passing DLP secret/PII scrubbing) are periodically proposed via a Git Pull Request into the service's permanent, version-controlled TechDocs or `SKILL.md` runbook, stamping promoted Mem0 records with `promotedPrUrl` to prevent duplicate proposals.

### Directed-Tree Session Persistence & Anti-Escalation Memory Scoping
<!-- Source: incoming/PI_AGENT.md (Sections: Agent Loop Step 6 Persist, Pi Agent Mem0 Memory Scopes) -->

- **Append-Only Directed-Tree `SessionStore` (`id` + `parentId`):** Model persisted transcript entries in PostgreSQL `SessionStore` as an immutable directed tree (`entryId`, `parentEntryId`, `branchId`, `entryType: 'message' | 'tool_call' | 'tool_result' | 'compaction_summary'`). Compaction appends a summary node linked via `parentEntryId` without mutating or deleting historical entries, supporting deterministic rewind, auditability, and conversation branching.
- **Anti-Escalation Scope Enforcement on `mem0_memory` Tools:** Reject empty or wildcard `tenantId`, `userId`, `entityRef`, or `sessionId` parameters (`InvalidMemoryScopeError`). A model-supplied tool parameter (`scope: 'global'`) can never widen access across projects or tenants unless the active session's RBAC policy explicitly authorizes global user-scope recall.

### Hybrid Catalog Graph Weaver, Asynchronous AST Indexing & Run-Scoped Workspace Store
<!-- Source: incoming/OVERALL_BLUEPRINT.md (Sections: Replicating Local Code Hierarchy, The Context & Graph Synchronizer, State & Artifact Store) -->

> **Deferred scope (`DF-07` / `DF-08`):** Catalog/TechDocs semantic indexing and repository AST/code-graph indexing are post-launch. The run-scoped `ArtifactSink` workspace below remains a launch artifact boundary; the vector/code indexing notes are retained only as future design exploration enabled by RFC-500's preserved metadata seams.

- **Direct Catalog Graph + Scoped Context Assembly:** Combine structural Backstage Software Catalog dependency/ownership traversal (`get_entity_neighborhood`) with directly authorized document or run context. Exact Catalog truth is not replaced by vector similarity.
- **Deferred Asynchronous Tree-Sitter AST & TechDocs Indexing:** Post-launch background workers may parse repositories and chunk TechDocs into dedicated `@vectorstores` collections isolated from Mem0 conversational/episodic memory (`DF-08` for AST/code indexing, `DF-07` for TechDocs indexing). No such launch indexing pipeline is required.
- **Run-Scoped Ephemeral Workspace (`ArtifactSink`):** Map temporary repository checkouts, lint reports, diff patches, and build logs strictly to `${tenantId}/${runId}` inside KMS-encrypted `ArtifactSink` object storage rather than stuffing large technical payloads into conversational `SessionStore` history.

### Five-Type Memory Architecture, Pre-Ranking Scope Predicates & Promotion Gates
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: Why retrieval is not memory, How to evolve RAG into a memory system, What kinds of memory do AI systems need) -->

To prevent "context stuffing" and single-index pollution (where deterministic compliance policies compete with passing chat remarks in one vector table), the **Memory Manager** separates static RAG corpora from **five typed memory stores**:

1. **Five Typed Memory Stores & Retrieval Contracts:**
   - **Policy Memory (Exact Lookup Only):** Versioned, tenant/entity-scoped procedural rules, compliance guardrails, and approval thresholds. Retrieved **strictly by exact structured lookup** (never vector similarity) and editable only via admin/GitOps—never via LLM auto-capture.
   - **Preference Memory (Exact Structured Lookup):** Durable user and team formatting/workflow preferences keyed by `(tenantId, userId)`, with explicit user edit/forget controls.
   - **Fact Memory (Hybrid Entity + Semantic Recall):** Distilled technical facts attached to Backstage `catalogEntityRef` entities.
   - **Episodic Memory (Semantic + Recency Recall):** Distilled summaries of Temporal workflow runs (incident root causes, PR outcomes) linked by `sourceRunId`, subject to the **evaluated-outcome gate** (O5): Temporal completion alone does not qualify an episode. Each run outcome is classified `verified_success` | `negative_failure` | `unresolved_escalated` (engine status kept distinct from business/post-condition outcome). A reusable episodic solution pattern is promoted **only** when `Stop Hook` post-condition verifiers (`GATEWAY_VERIFIED_RECEIPT` / `PredicateVerifier`) or explicit human acceptance confirm success; failed, rejected, or unresolved runs are tagged `negative_failure` / `unresolved_escalated` as negative/anti-pattern precedents and are **never formatted as steps to repeat**. Retrieved episodes are advisory precedents only and MUST NEVER reuse historical approvals, credentials, or activate workflows without GitOps/Skill review.
   - **Trace Memory (Audit & Replay Only):** Immutable execution records in `RunStore` / `AuditLogSink` / OTel—used for compliance audit and replay, never injected raw into prompts.
2. **Mandatory Pre-Ranking Scope Predicates:**
   - Every memory query enforces `(tenantId, userId, agentId)` and RBAC-authorized `catalogEntityRef` filters as **hard pre-ranking SQL/vector predicates**—never post-filtering top-$k$ results in memory.
3. **Memory Promotion Gate & Taint Quarantine:**
   - Observations and auto-extracted facts pass through a **Memory Promotion Gate** before durable persistence: (a) synchronous DLP secret/PII redaction, (b) provenance tagging (`sourceRunId`, `createdAt`, `retentionTtl`), and (c) **blocking auto-promotion from `tainted === true` runs** unless explicitly confirmed by the user so untrusted external prompt injections cannot poison persistent memory.

### Typed Memory Schemas, SHA-256 Deduplication & Lifecycle Governance
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: Policy memory, Preference memory, Fact memory, Episodic memory) -->

Each typed memory store enforces explicit relational columns, lifecycle states, and co-located `pgvector` embeddings in PostgreSQL:

1. **`policy_memory` (Versioned Exact-Match Governance):**
   - Columns: `policy_id`, `tenant_id`, `policy_type` (`compliance` | `guardrail` | `approval`), `policy_key`, `policy_value` (JSONB), `version`, `effective_from`, `effective_until`, `created_by`.
   - Queried strictly by exact `(tenant_id, policy_key)` and active time window (`effective_from <= now < effective_until`)—zero vector similarity.
2. **`preference_memory` (Keyed User/Tenant Personalization):**
   - Columns: `tenant_id`, `user_id`, `pref_key`, `pref_value` (JSONB), `source` (`user_stated` | `inferred` | `admin_set`), `confidence`, `updated_at`.
   - Resolved via a single keyed lookup at run initialization and placed in the session-stable prompt header to preserve provider prompt-cache hits across turns.
3. **`fact_memory` (Provenance-Tracked Entity & Domain Assertions):**
   - Columns: `fact_id`, `tenant_id`, `user_id` (nullable for tenant-wide facts), `agent_id` (nullable for shared facts), `subject` (`catalogEntityRef`), `predicate`, `content`, `content_hash` (scoped SHA-256 deduplication key), `embedding` (nullable/rebuildable `vector`), `status` (`provisional` | `active` | `revoked`), `source_run_id`, `source_turn_id`, `confidence`, `superseded_by`, `expires_at`, `created_at`.
   - Supports hybrid lexical (`subject` / `predicate` exact filter) + semantic vector ranking on `status = 'active'` rows, non-destructive replacement via `superseded_by`, and `provisional` staging for unconfirmed extractions.
4. **`episodic_memory` (Distilled Workflow Run Outcomes):**
   - Columns: `episode_id`, `tenant_id`, `user_id`, `task_type`, `title`, `summary`, `outcome` (`resolved` | `escalated` | `failed`), `key_steps` (JSONB), `artifacts` (JSONB refs), `embedding` (nullable/rebuildable `vector`), `status`, `source_run_id`, `completed_at`.

### `trace_memory` Flight Recorder, STM/LTM Boundary & Database-Over-Filesystem Rule
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: Trace memory, Short-term vs Long-term memory, Filesystem vs database memory) -->

1. **`trace_memory` Flight Recorder Schema:**
   - Append-only execution log recording `trace_id`, `run_id`, `tenant_id`, `user_id`, `turn_index`, `event_type` (`user_msg` | `tool_call` | `tool_result` | `model_msg`), DLP-scrubbed `payload`, `token_cost`, `latency_ms`, and `created_at` (indexed by `(run_id, turn_index)` and `(tenant_id, created_at)`).
   - Used strictly for deterministic post-mortem replay, forensics, and asynchronous distillation into `fact_memory` / `episodic_memory`—**never** queried via vector similarity during live turns to infer user preferences or rules.
2. **Short-Term Working Set vs. Long-Term Durable Memory:**
   - Keep transient turn scratchpads and raw intermediate tool outputs in ephemeral run-scoped storage discarded at run completion so scratchpad exhaust never pollutes long-term memory.
   - Persist all durable memory (`policy`, `preference`, `fact`, `episodic`, `trace`) in transactional **PostgreSQL + `pgvector`** rather than local Markdown files—guaranteeing row-level tenant isolation, atomic supersession transactions, single-query hybrid lexical + vector filtering, and cascading right-to-forget deletions.

### Dedicated Typed Table Partitioning, Single-Plan Hybrid Search & Summary-Only Indexing
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: Single table vs multiple typed tables, Exact retrieval vs semantic retrieval, Transcripts vs summaries, Storage tradeoff at a glance) -->

1. **Five Dedicated PostgreSQL Tables (Zero Single-Table Bloat):**
   - Separate `policy_memory`, `preference_memory`, `fact_memory`, `episodic_memory`, and monthly-partitioned `trace_memory` into dedicated PostgreSQL tables rather than a single discriminated `memory_type` table:
     - High-volume append-only `trace_memory` writes never bloat HNSW vector index working sets or autovacuum cycles on durable memory.
     - `policy_memory` and `preference_memory` use pure relational B-tree indexes (zero wasted vector indexes), while `pgvector` HNSW partial indexes (`WHERE status = 'active'`) live exclusively on `fact_memory` and `episodic_memory`.
2. **Single-Query Hybrid Retrieval (`tsvector` Lexical + `pgvector` Semantic + Rerank):**
   - Execute exact keyword/entity matching (`tsvector`) and semantic similarity (`pgvector`) within a single PostgreSQL query plan governed by unified pre-ranking `(tenant_id, user_id, agent_id)` and RBAC `catalogEntityRef` predicates, fusing scores via Reciprocal Rank Fusion (RRF) and reranking before prompt injection.
3. **Summary-Only Semantic Indexing (Ban Raw Transcript Embeddings):**
   - Never embed raw conversational transcripts (`SessionStore` / `trace_memory`) into semantic memory; raw transcripts remain source material for replay and audit, while only distilled, DLP-scrubbed facts and structured run summaries enter `fact_memory` and `episodic_memory`.

### Memory Manager Architecture & Write-Path Governance
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md -->

The **Memory Manager** acts as the central orchestration layer over raw vector/relational storage, controlling write-time promotion, transactional invalidation, post-stabilization summarization, and per-type retrieval.

#### 1. Transactional Promotion Gate (Write Path)
All writes to durable memory pass through a single atomic transaction inside the Memory Manager:
1. **Classify & Scope:** Determine memory type (`Policy`, `Preference`, `Fact`, `Episodic`, `Trace`) and resolve the scope tuple `(tenant_id, user_id, agent_id, session_id)`. Default to the narrowest scope (typically `user`); only promote to `tenant` scope when the subject is the tenant entity itself and has been observed across at least two independent sources.
2. **Composite Deduplication:** Deduplicate using `(content_hash + scope_tuple)`. Matching both collapses duplicate writes within the same boundary while keeping identical facts isolated across different tenant/user boundaries.
3. **Type-Specific Verification & Supersession:** Require confidence thresholds and a `source_run_id` for `Fact` candidates. Contradicting facts route to the supersession path rather than creating competing active rows.
4. **Internal Status Computation (Anti-Pattern Guardrail):** Never allow callers to supply a `status` parameter on save calls. Compute status strictly inside the manager:
   * `active`: Agent-scoped memories, user preferences, and verified episodes.
   * `provisional`: Tenant-scoped facts and policies (persisted with provenance, but excluded from semantic discovery until confirmed/activated).
5. **Promotion Path Contract:** Every promotion path must explicitly define: (1) promoted payload, (2) granularity, (3) target memory type, (4) attached provenance (`source_run_id`, authority), (5) decay/TTL rule, and (6) sign-off authority.

#### 2. Atomic Supersession & Projection Invalidation (Update Path)
To prevent split-brain retrieval where both stale and updated facts appear simultaneously, updates execute in a single database transaction:
1. Insert the new record and obtain its `new_id`.
2. Mark the prior record as `superseded` with a pointer to `new_id` (and set `effective_until`).
3. Invalidate cached retrieval entries referencing the superseded ID.
4. Emit a `fact.superseded` domain event (outbox) so downstream search indexes and derived projections update asynchronously.

#### 3. Post-Stabilization Summarization (Trace Compression)
Never summarize raw transcripts directly. Execute a two-stage pipeline:
1. **Stabilize Trace:** Pull the full run trace, resolve pronouns, normalize entity references, and strip retracted statements.
2. **Extract & Gate:** Run two extractors over stabilized events—one for candidate facts (`subject`, `predicate`, `content`, `confidence`) and one for a task-level episode summary (only if a coherent task completed). Route all candidates back through the Promotion Gate (expecting high rejection rates).

#### 4. Per-Type Retrieval Fan-Out Strategy
Instead of a single top-$k$ vector query, execute parallel type-specific retrieval strategies (or a unified co-located query with type-specific predicates):

| Memory Type    | Retrieval Strategy                                           |
| :------------- | :----------------------------------------------------------- |
| **Policy**     | Exact SQL match: `WHERE tenant_id = ? AND policy_key = ? AND effective_until IS NULL` |
| **Preference** | Exact SQL match: `WHERE user_id = ? AND tenant_id = ?` (full set loaded every turn) |
| **Fact**       | Hybrid search (lexical + vector, score-fused) with hard pre-ranking `(tenant_id, user_id)` scope filters and `status = 'active'` |
| **Episodic**   | Hybrid search (lexical + vector) over episode summaries, with optional `task_type` filter |
| **Trace**      | Direct replay by `run_id`; reserve vector search strictly for forensic/audit queries |

### Memory Privacy Primitives, Atomic Erasure & Retention Sweepers
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md -->

Privacy and data lifecycle controls must be enforced inside the Memory Manager prior to any durable persistence, treating memory records as governed, derived artifacts rather than unbounded logs.

#### 1. Structural Scope vs. Relevance Metadata
* **Hard Access Boundaries:** Every durable memory record carries structural scope columns (`tenant_id`, `user_id`, `agent_id`). All retrieval paths must apply scope as hard SQL `WHERE` predicates *prior* to vector/lexical ranking—never as post-ranking filters.
* **Metadata Isolation Rule:** Do not overload the scope model with relevance signals (e.g., `repo_id` or `project_id`). Contextual narrowing belongs in metadata or tag columns, keeping scope strictly reserved for tenant/identity access control.

#### 2. Mandatory Record Provenance
Every durable promotion write must attach full lineage metadata so decisions can be audited and erasure requests can trace derived artifacts back to their origin:
* `source_run_id` and `source_turn_id`
* `promoting_policy_version`
* `created_at` / promotion timestamp

#### 3. Transactional Tombstones & Cascading Erasure (GDPR Right-to-Forget)
Co-locating canonical memory records and vector embeddings in PostgreSQL/pgvector allows right-to-forget erasure to execute atomically within a single database transaction, eliminating windows where vector indexes surface deleted facts:

```sql
-- Atomic GDPR erasure across canonical records, embeddings, and audit trail
BEGIN;

UPDATE fact_memory
   SET content = '[erased]',
       content_hash = 'erased',
       embedding = NULL,
       status = 'revoked'
 WHERE user_id = :user_id
   AND tenant_id = :tenant_id;

UPDATE episodic_memory
   SET summary = '[erased]',
       embedding = NULL,
       status = 'revoked'
 WHERE user_id = :user_id
   AND tenant_id = :tenant_id;

DELETE FROM preference_memory
 WHERE user_id = :user_id
   AND tenant_id = :tenant_id;

DELETE FROM trace_memory
 WHERE user_id = :user_id
   AND tenant_id = :tenant_id;

INSERT INTO deletion_events (user_id, tenant_id, scope, deleted_at, reason)
VALUES (:user_id, :tenant_id, 'all', CURRENT_TIMESTAMP, 'gdpr_erasure');

COMMIT;
```

#### 4. Record-Level Retention & Scheduled Sweeper Jobs
* **Anti-Pattern Guardrail ("Memory That Never Forgets"):** Unbounded memory stores degrade retrieval precision and accumulate compliance liability over time.
* **Record-Bound Metadata:** Every record stores `expires_at`, `retention_policy_id`, `retention_class`, and `sensitivity_classification` alongside the payload, enforced automatically by the Memory Manager on both read and write paths.
* **Nightly Retention Sweeper:** Automated background cleanup purges expired records across all tiers:

```sql
DELETE FROM fact_memory     WHERE expires_at < CURRENT_TIMESTAMP;
DELETE FROM episodic_memory WHERE expires_at < CURRENT_TIMESTAMP;
DELETE FROM trace_memory
    WHERE created_at < CURRENT_TIMESTAMP - INTERVAL '90 days'
      AND retention_class = 'short';
```

### Document-to-Memory Distillation Lifecycle (Ingest Once, Distill, Reuse)
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: From file retrieval to reusable memory) -->

Raw ingested documents (meeting notes, customer reports, design docs) are indexed for baseline RAG, but serve primarily as raw material for asynchronous background distillation into structured, reusable memory tiers:

* **Preference Extraction (`Preference Memory`):** Stable behavioral and formatting rules (e.g., *"user always wants exec summaries first"*) are extracted and persisted across sessions to feed every turn's reserved prompt slot.
* **Entity-Bound Assertion Extraction (`Fact Memory`):** Durable domain assertions (e.g., *"Acme runs production in us-east-1"*) are extracted, bound to their target entities with provenance links back to the source notes, and exposed within the appropriate scope boundary.
* **Task Pattern Distillation (`Episodic Memory`):** Completed workflows and resolutions (e.g., *"migrated Acme's webhook to v2"*) are distilled into reusable execution templates so future runs reuse proven patterns rather than re-deriving them.
* **Unified Multi-Consumer Layer:** A single governed memory store serves interactive Backstage chat sessions, autonomous Temporal agent workflows, and direct human search without duplicating storage engines, lowering per-turn context overhead while preserving cross-session continuity.

### Converged Storage Substrate: Co-Located Relational Governance & Vector Retrieval
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: Where the memory layer actually lives) -->

To avoid the **polyglot persistence trap**—where splitting relational governance data (Postgres) from vector indexes (dedicated vector DBs) forces cross-system joins across trust, transactional, and latency boundaries—the default launch deployment co-locates `@vectorstores` document/workflow chunks and their relational governance in **PostgreSQL + `pgvector`**. Mem0 governed memory remains a separate logical store and may use its own configured vector driver; sharing a physical PostgreSQL cluster is a deployment optimization, never permission to share or mutate collections.

#### 1. Core Co-Location Principles
* **Canonical Truth vs. Derived Index:** Relational tables with foreign keys, check constraints, and Row-Level Security (RLS) hold canonical truth. Vector indexes (`pgvector` HNSW/IVFFlat) act strictly as derived retrieval accelerators, never as the system of record.
* **Single-Boundary ACID Transactions:** Superseding an active fact, invalidating cached projections, and writing a deletion/audit tombstone occur inside one ACID transaction—eliminating consistency windows where stale and new facts are simultaneously visible.
* **Single-Query Policy, Preference & Similarity Evaluation:** Policy thresholds, user personalization opt-ins, tenant/user scope predicates, TTL expiration checks, and cosine similarity ranking execute in a single SQL query plan under one security model:

```sql
-- Reconciled PostgreSQL + pgvector equivalent of single-plan governed retrieval
SELECT  f.fact_id, f.content, f.source_run_id, f.created_at
FROM    fact_memory f
JOIN    preference_memory p
   ON   p.user_id = :current_user
  AND   p.tenant_id = f.tenant_id
JOIN    policy_memory t
   ON   t.tenant_id = f.tenant_id
  AND   t.policy_key = 'fact_retrieval'
  AND   t.effective_until IS NULL
WHERE   f.tenant_id = :current_tenant
  AND   f.status = 'active'
  AND   f.superseded_by IS NULL
  AND   (f.expires_at IS NULL OR f.expires_at > CURRENT_TIMESTAMP)
  AND   (p.pref_value->>'allow_personalization')::boolean = true
  AND   f.confidence >= (t.policy_value->>'min_confidence')::numeric
ORDER BY f.embedding <=> :query_embedding
LIMIT 5;
```

#### 2. Tiered Storage Boundaries (Hot Operational vs. Cold Bulk)
Co-locating relational governance with vector search eliminates the expensive join between *what the agent is allowed to do* and *what the agent recalls*, while still routing bulk payloads to specialized storage tiers:
* **Operational Database (PostgreSQL + `pgvector`):** `Policy`, `Preference`, `Fact`, and `Episodic` memories, plus active session/checkpoint metadata.
* **Cold / Bulk Tier (`RunStore` / `ArtifactSink` / Object Storage):** High-volume raw `Trace` logs (governed by strict TTL/retention classes) and large binary attachments, documents, or tool outputs.

### Memory System Schema Invariants & Promotion Gate Thresholds
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: How do you add memory to an AI agent) -->

Evolving from passive RAG to governed agent memory requires strict sequential invariants across schema design, storage separation, and write-time promotion rules:

#### 1. Mandatory Scope Columns & Indexing (Fail-Closed Multi-Tenancy)
Every durable memory table must carry required structural scope columns (`tenant_id`, `user_id`, `agent_id`) as hard query predicates—never overloaded with relevance filters (`repo_id`, `project_id`), which belong in structured metadata/tag columns.
* **Hardened Standard Reconciliation:** Unlike prototype DDL that sets `DEFAULT 'default'` on `tenant_id`, production schemas must define `tenant_id VARCHAR(64) NOT NULL` with **no default value** so any write or query omitting tenant identity fails closed at the database layer.

```sql
ALTER TABLE fact_memory ADD COLUMN tenant_id VARCHAR(64) NOT NULL;
ALTER TABLE fact_memory ADD COLUMN user_id   VARCHAR(64);
ALTER TABLE fact_memory ADD COLUMN agent_id  VARCHAR(64);
CREATE INDEX idx_fact_scope ON fact_memory (tenant_id, user_id, agent_id);
```

#### 2. Truth vs. Vector Acceleration Separation
* **Anti-Pattern Guardrail ("Vector Store as System of Record"):** Authoritative state lives in structured relational columns (`content`, `provenance`, `status`, `expires_at`). The `embedding` column is strictly a derived projection; dropping and rebuilding the embedding column/index when upgrading embedding models must incur zero loss of canonical truth, provenance, or GDPR deletion guarantees.

#### 3. Type-Specific Promotion Gate Rules & Baseline Thresholds
Every candidate write must pass through the transactional Promotion Gate before persisting:
* **Policy:** **Never auto-promotes.** Requires explicit administrative authoring and policy sign-off.
* **Preference:** Accepts candidates with a confidence floor of `>= 0.5` and a non-empty `pref_key` (tightened in production via explicit user confirmation or repeated multi-turn observation).
* **Fact:** Requires a valid `source_run_id` for provenance and a confidence score `>= 0.7` (per-model/per-corpus calibrated configuration parameter, O3 — never a universal constant; see `05 §Calibrated Retrieval Evaluation`). **Supersession gate (O6):** facts carry applicability context (`entityRef`, `environment`, `region`, `validFrom`, `validTo`, `observedAt`, `authorityClass`). Supersession (`supersededBy` + `validTo` close-out) triggers **only** when a new fact matches the same subject + applicability scope AND carries equal-or-higher verified authority (`USER_EXPLICIT` / `CATALOG_AUTHORITATIVE`). Uncorroborated or cross-scope contradictions route to `quarantined` / explicit conflict-surfacing (`contradicts` relation) rather than silently overwriting historical or environment-distinct facts.
* **Episodic:** Promotes strictly upon verified task completion over stabilized run traces.
* **Status Computation:** Computed internally from `(scope, type)`—never caller-supplied.
* **Anti-Pattern Guardrail ("Promotion on User Thumbs-Up"):** Explicit positive feedback is sparse and biased toward surface appeal rather than correctness. Treat user feedback as one weighted signal alongside confidence floors, repeated observation, and source provenance.

### Architectural Boundary: Stateless RAG vs. Governed Stateful Memory
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: A final note on what counts as memory) -->

Basic semantic document lookup remains standard stateless RAG. The launch platform also includes a dedicated **Mem0-powered Memory Layer** that satisfies four stateful requirements:

1. **Cross-Session Continuity:** Maintaining coherent state across independent workflow runs and user sessions rather than stateless API turns.
2. **Structured Recall Accuracy:** Separating deterministic policies and user preferences from probabilistic semantic facts and episodic patterns.
3. **Privacy-Bounded Reuse:** Enforcing hard tenant/user scope isolation, provenance lineage, and atomic right-to-forget erasure over derived knowledge.
4. **Curated Retention & Learning:** Governing what is promoted, superseded, and decayed over time so the memory substrate remains model-agnostic and proprietary to the enterprise domain.

### Mem0 Integration Architecture & Taxonomy Mapping
<!-- Source: incoming/MEM0.md (Sections: Mem0, Memory Categories, What Mem0 Does with its Configured LLM) -->

**Mem0** (`mem0ai`) serves as the automated background extraction and semantic indexing adapter for governed cross-run memory, using its configured vector driver (for example PostgreSQL + `pgvector` managing `HNSW` / `IVFFlat` indexes). It translates raw conversational turns into candidate atomic facts, preferences, and entity-enriched summaries. This Mem0-owned path is separate from the launch-default `@vectorstores/postgres` document/workflow store under ADR-002 / RFC-500.

#### 1. Mapping Platform Memory Taxonomy to Mem0 Scopes & Metadata
Mem0's native hierarchy (`user_id`, `agent_id`, `run_id`) and metadata tags map onto our five-tier memory architecture as follows:

| Platform Memory Tier    | Mem0 Scope & Metadata Mapping                                | Governance & Storage Rule                                    |
| :---------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| **Policy / Guidelines** | Global `agent_id` / `app_id` + `metadata: { tenant_id, category: "policy" }` | **Never auto-extracted by Mem0.** Authored explicitly by admins; retrieved via deterministic SQL lookup. |
| **Preference**          | `user_id` + `metadata: { tenant_id, category: "preference" }` | Extracted automatically by Mem0, tagged `preference`, and validated through the Promotion Gate. |
| **Fact**                | `user_id` (or `tenant_id` upon multi-source promotion) + `metadata: { tenant_id, category: "fact" }` | Extracted as atomic, entity-linked assertions; supersession gated per O6 (same subject + applicability scope, equal-or-higher verified authority; else `quarantined` / `contradicts`). |
| **Episodic**            | `run_id` / `session_id` (mapped to **Temporal Workflow ID**) + `metadata: { tenant_id, category: "episodic" }` | Distilled summaries of completed workflow executions for cross-run pattern reuse. |
| **Trace / Message**     | **Excluded from Mem0 semantic store**                        | Logged directly to `Trace` / `SessionStore` tables (`PostgreSQL JSONB`) and Vercel AI SDK telemetry handlers to prevent vector index noise. |

#### 2. Mem0 Internal Extraction Pipeline & Hardened Constraints
When `memory.add(...)` runs asynchronously after a stabilized turn, Mem0's internal extraction LLM executes three steps:
1. **Atomic Fact Extraction:** Strips conversational filler into standalone assertions (e.g., *"User prefers Vim keybindings"*).
2. **Semantic Conflict & Deduplication Check:** Cross-references candidates against existing records to flag duplicates or contradictions. *(Note: Mem0's April 2026 engine defaults to single-pass `ADD`-only extraction to lower token overhead; our Memory Manager's Promotion Gate remains responsible for deterministic composite deduplication and transactional supersession — gated by O6: supersession only on same subject + same applicability scope with equal-or-higher verified authority; otherwise `quarantined` / `contradicts`.)*
3. **Entity Linking & Metadata Enrichment:** Extracts key entities to enrich metadata tags for hybrid vector + lexical lookups.

#### 3. Hardened Adapter Configuration
* **No Hardcoded Credentials:** Never embed PostgreSQL connection strings or provider API keys in source code; inject via Backstage `RootConfigService` / Secret Manager.
* **Mandatory Tenant Predicate:** Every Mem0 memory namespace, vector partition, and retrieval/extraction operation must be bound to the verified `tenantId` and applicable `principalId` / scope boundaries. Every `memory.add()` and `memory.search()` call must pass `tenant_id` in scope/filter metadata so `pgvector` queries enforce tenant isolation prior to ranking; unscoped or cross-boundary access is denied.

### Mem0 Compiler Boundaries, Safety Gating & Categorical Configuration
<!-- Source: incoming/MEM0.md (Sections: Why Mem0 Only Asks for One LLM and One Embedder, Safety Gating: Mem0 vs. Client Code, Architecture for Vercel AI SDK & Temporal) -->

#### 1. Mem0 as a Single-Stack Memory Compiler
The Mem0 container operates strictly as an **automated memory compiler** (isolating atomic facts, generating embeddings, and writing rows/indexes to PostgreSQL + `pgvector`). It is not an agent router or multi-model orchestrator; dynamic model switching (e.g., routing fast models for triage vs. frontier models for deep reasoning) lives exclusively in the platform's `ModelExecutor` layer.

#### 2. Mandatory Client-Side Safety Gating (Ingress & Egress)
Mem0 provides **no built-in guardrails, PII/PHI redaction, or content filtering**—it indexes whatever strings it receives and returns nearest-neighbor matches blindly. To satisfy SOC-2, HIPAA, and FINRA rules, the platform enforces safety screening at both boundaries:
* **Write Ingress Gate:** Screen and redact sensitive payloads (PII, PHI, credentials, restricted financial data) inside the Temporal activity / Memory Manager *before* calling `memory.add()`. Drop or quarantine flagged interactions rather than persisting raw violations.
* **Read Egress Gate:** Validate and filter retrieved memory records through local policy/guardrail checks *before* assembling them into the prompt context for `ModelExecutor`.

#### 3. Reconciled Mem0 `customCategories` & Scope Configuration
* **Exclude `policy` from Auto-Extraction:** Configure Mem0's `customCategories` strictly for auto-distillable types (`["preference", "fact", "episodic"]`). Never include `"policy"` in automated LLM extraction; policies are authored explicitly and queried via deterministic SQL.
* **Mandatory Tenant Isolation:** Every `memory.add()` and `memory.search()` call must pass `tenantId` alongside `userId` / `runId` (mapped to the Temporal Workflow ID) via Backstage-injected configuration—never via raw `process.env` reads.

### User-Initiated Memory CRUD & Governance Reconciliation
<!-- Source: incoming/MEM0.md (Sections: "Manage My Memory" UI Layout) -->

When end users create, edit, or delete memories via the Backstage "Manage My Memory" UI, operations must pass through the **Memory Manager** rather than mutating Mem0 or `pgvector` directly:

* **Direct Seeding (`infer: false`):** User-authored custom memories bypass Mem0's LLM extraction parser (`infer: false`) to preserve exact phrasing, while still undergoing ingress safety screening, composite deduplication `(content_hash + scope_tuple)`, and provenance tagging (`source: 'user_manual'`).
* **Audited Edits (`update`):** Inline text edits re-run ingress safety checks and record the canonical mutation, audit event, and an idempotent Mem0 synchronization job in one platform database transaction. A worker applies the change to the selected Mem0 backend and records completion or failure; do not assume an atomic transaction spans PostgreSQL and a remote Platform API.
* **Transactional Deletion (`delete`):** Single-click user deletions first revoke the canonical row and record an immutable `deletion_events` entry in the platform transaction, then perform an idempotent delete against the selected Mem0 backend and invalidate retrieval caches. Track pending or failed remote erasure explicitly rather than reporting a completed cross-system transaction prematurely.

### Mem0 API Modes, Shared Contract & Platform-Only Capabilities
<!-- Sources: https://docs.mem0.ai/platform/platform-vs-oss; https://docs.mem0.ai/open-source/features/rest-api; https://docs.mem0.ai/api-reference -->

Mem0 is a core platform dependency at launch. The platform supports both self-hosted OSS and the managed Mem0 Platform API. The official product documentation identifies a shared core operation set (`add`, `search`, `get`, `get_all`, `update`, `delete`, `delete_all`, and per-memory `history`), but deployment, identity, authentication, filtering, and optional feature surfaces differ.

| Concern | Managed Mem0 Platform API | Self-Hosted Mem0 OSS API |
| :-- | :-- | :-- |
| Hosting and model services | Mem0 operates the vector store, LLM, embedder, and service scaling. | The operator deploys and configures the API, vector store, LLM, embedder, and availability. |
| Client and REST surface | Platform SDK (`MemoryClient`) and versioned hosted API; requests use `Authorization: Token ...`. | OSS SDK (`Memory` from `mem0ai/oss`) or self-hosted REST routes such as `/memories` and `/search`; REST auth uses `X-API-Key` or JWT. OSS REST paths do not use the hosted API's version prefix. |
| Scope and tenancy | Supports `user_id`, `agent_id`, `run_id`, and `app_id`, plus organization/project management. | Supports `user_id`, `agent_id`, and `run_id`; it has no `app_id` or organization/project model. Tenant isolation remains a platform responsibility. |
| Filters and completion | Hosted filters use a fixed field/operator allowlist; add operations can return an event ID for asynchronous completion. | Metadata keys are filterable, but actual operator support depends on the configured vector store; the OSS REST API has its own request and completion behavior. |
| Optional product capabilities | Includes product-specific features such as Graph Memory, Memory Decay, Temporal Reasoning, Dream, custom categories, webhooks, exports, batch operations, feedback, summaries, project events, and a dashboard. | Some product-specific features are absent; entity-aware ranking does not provide a queryable graph. |

* **Explicit Backend Selection and Adapter Boundary:** Resolve `platform` versus `oss` from validated server configuration and route calls through `MemoryStore`; normalize only the shared operations. Keep endpoint paths, SDK types, credentials, filters, and response/event handling inside the selected adapter. Never silently fall back to another backend, since the stores may not contain the same data.
* **Server-Owned Scope Mapping:** Derive tenant and principal IDs from authenticated platform context. Map them to the selected backend's supported identifiers and filters; never trust model-supplied tenant filters. The OSS mode needs platform-enforced tenant predicates and storage isolation because it has no `app_id` or organization boundary.
* **Asynchronous Remote Writes:** Treat hosted event IDs and any non-terminal backend result as durable work to poll or reconcile. Commit canonical state, audit records, and idempotent synchronization jobs locally; do not claim atomicity across the platform database and a remote Mem0 service.
* **Capability Negotiation:** Platform-only features (for example Graph Memory, Dream, Memory Decay, Temporal Reasoning, and product-specific dashboard or event surfaces) are permanently out of scope ([RELEASE-SCOPE §9 `OOS-02`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), not optional extensions, and are never part of the shared `MemoryStore` contract in either backend mode. Advertise only the selected backend's shared memory operations and fail preflight with an explicit unsupported result when a workflow requires an unavailable feature; do not silently substitute different semantics.
* **Data-Class and Provider Policy:** Neither deployment mode is universally permitted for every tenant or data class. Route to the managed API only when tenant policy, region, contract, retention, and provider review allow it; otherwise select an approved self-hosted endpoint or fail closed. Do not treat the former blanket SaaS exclusion as a platform rule.

### Two-Stage Memory Feedback and Repair (OSS-Compatible Pattern)
<!-- Source: incoming/MEM0.md (Sections: Implementing Platform Features in Open Source Version) -->

> **Governing decision (SD-17 resolved, 2026-12-04):** Resolved in split. The governed half — **platform-owned memory feedback (`helpful` / `irrelevant` / `inaccurate` with optional reason) plus immediate platform-enforced read-time suppression for `inaccurate` memories persisted as authoritative PostgreSQL suppression metadata** — is **In Scope at Launch (V1 baseline)**; the automated half (asynchronous transactional repair / LLM rewriting behind Stage 2 below, and any autonomous consolidation) is deferred by `DF-24` in [RELEASE-SCOPE §4](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx). Stage 1 below is restated in V1 terms: an `inaccurate` flag stops a flagged memory from being injected immediately across concurrent requests, caches, and Mem0 OSS vs. managed Platform backends, without relying solely on Mem0's async `Dream` or relevance damping. Under DF-24's Architectural Constraint, platform-enforced PostgreSQL read-time suppression MUST remain the authoritative gate over Mem0 retrieval results (`RFC-501`), and `3.5.PL-08` correction/deletion audit events (`RFC-004`) MUST record before/after provenance so automated repair proposals can be evaluated and gated safely post-launch.

The platform-owned feedback and repair path works across both backends. Mem0 Platform exposes a native feedback operation; OSS does not. Keep the platform's authenticated feedback/audit record authoritative on both backends; the native Platform feedback operation is not integrated because Platform-only capabilities are permanently excluded ([RELEASE-SCOPE §9 `OOS-02`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)).

#### 1. Stage 1: Immediate Platform-Enforced Read-Time Suppression (V1 — Synchronous Fast Path, normative)
When a user submits negative feedback on a surfaced memory from the Backstage UI:
1. Verify record ownership against `(tenant_id, user_id)` and persist a penalty modifier in the platform's canonical record (`feedback_score` decremented by `0.5` from baseline `1.0`, plus structured `feedback_reasons`). Queue any corresponding Mem0 metadata update for backend synchronization.
2. During hybrid retrieval reranking, apply the canonical penalty to returned candidates by multiplying raw similarity scores by `clamp(feedback_score, 0.1, 1.0)` (or excluding records below a configured floor). For memories flagged `inaccurate`, the penalty is backed by platform-enforced read-time suppression metadata so a flagged memory stops being injected immediately — not merely deprioritized by Mem0's async `Dream` or relevance damping.

#### 2. Stage 2: Asynchronous Transactional Repair (Reconciled Governance Path — deferred design sketch, DF-24)
Rather than mutating vector records destructively in place, the background repair workflow evaluates the flagged memory against the originating run trace and user correction reason:
* **Verdict `DELETE` (Hallucinated / False):** The Memory Manager atomically tombstones the canonical record (`status = 'revoked'`, `embedding = NULL`), invalidates caches, records the `deletion_events` audit entry, and queues an idempotent backend erasure job. Completion of a remote delete is tracked separately.
* **Verdict `REWRITE` (Entity Confusion / Partial Error):** Passes the corrected assertion through the **Promotion Gate** and atomically supersedes the canonical record—inserting the repaired record with updated provenance, setting `superseded_by` on the faulty record, emitting `fact.superseded`, and queuing backend synchronization.
* **Tenant-Scoped Guardrail:** User-submitted feedback can directly trigger repair only on `user`-scoped memories owned by that caller; negative feedback on `tenant`-scoped facts flags the record (`needs_review`) and queues it for administrative review rather than letting a single user unilaterally overwrite shared tenant knowledge.

### Backstage Search Integration as Enterprise Document RAG Tier
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.search.query(text, options)) -->

> **Deferred (`DF-07`):** Semantic indexing and vector RAG over Backstage Catalog entities and TechDocs are post-launch. The notes below describe the future ingestion/retrieval design and create no launch requirement. Direct Catalog API entity/relationship lookups and explicitly referenced bounded document reads remain launch behavior and do not create a semantic index.

* **Future Complementary RAG vs. Governed Memory Roles:** After DF-07, `ctx.search.query()` may serve as the platform's read-only document RAG interface over Backstage TechDocs and Software Catalog indices, complementing (rather than replacing) the separate Mem0 governed-memory layer and launch `@vectorstores` author/document stores.
* **Tenant Permission Filtering & Prompt-Injection Isolation:** Search queries propagate `(tenantId, actorEntityRef)` so Backstage's Search permission policy filters unauthorized documents prior to return. Retrieved snippets are wrapped in explicit data-delimiters (`<retrieved_doc>`) and passed through `ModelExecutor` redaction/guardrail checks so untrusted markdown content cannot execute indirect prompt injections.

### Backstage CacheService Backing Store & Redis Isolation
<!-- Source: incoming/CACHE_MEMCACHE_AND_REDIS.md (Sections: Backstage APIs for Memcached and Redis, How to Configure It, How to Use It Programmatically inside your Plugin) -->

The platform leverages Backstage's native **Cache Service** (`coreServices.cache` from `@backstage/backend-plugin-api`) backed by `keyv` rather than instantiating standalone `ioredis` or `memcached` clients:

* **Framework-Managed Connection Lifecycle:** Backstage manages connection pooling, serialization, and driver lifecycle internally via `backend.cache` configuration (`store: redis | memcached | memory` and `connection`), exposing a unified `cache.get()` / `cache.set(key, value, { ttl })` API (TTL in milliseconds).
* **Automatic Plugin Prefixing:** Backstage automatically namespaces keys per `pluginId` (e.g., `agentic-workflow-engine`) to prevent cross-plugin key collisions on a shared cache cluster.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Explicit Tenant, Principal, and Session Key Namespacing:** While `coreServices.cache` isolates keys *across plugins*, it does **not** isolate keys *across tenants, users, or sessions within the same plugin*. All ephemeral session/cache keys inside the workflow plugin must enforce a deterministic, hierarchical key builder (`tenant:{tenantId}:principal:{principalRef}:session:{sessionId}:{key}`) to prevent cross-tenant data leakage (SOC-2 / HIPAA / FINRA).
2. **Scope of `CacheService` vs. Durable Stores:** `coreServices.cache` is strictly a best-effort, TTL-bound ephemeral cache (for rate-limit counters, short-lived capability response caching, and transient session scratchpads). Durable checkpoints (`CheckpointStore`), run histories (`RunStore`), audit logs (`AuditLogSink`), and artifacts (`ArtifactSink`) must never rely on `coreServices.cache` as their system of record.
3. **Production Store & TLS Enforcement:** Plaintext `redis://user:password@...` URIs and `store: memory` are prohibited in regulated environments. Production `app-config.yaml` must inject credentials via secret/environment variable substitution (`${REDIS_URL}`), mandate TLS (`rediss://`), and enforce Redis ACLs and encryption-at-rest.

### Persistence Split: PostgreSQL State Logs & Mem0 + Vector Store
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Global System Architecture & Tier Diagram) -->

* **Dual-Store Topology:**
  * **PostgreSQL:** System of record for durable workflow visual/state logs (`RunStore`, `CheckpointStore`, `AuditLogSink`, and FinOps accounting ledgers).
  * **Mem0 + configured vector driver:** Manages governed semantic memory coordinated during activity execution, in collections separate from `@vectorstores`.
  * **`@vectorstores` (default `@vectorstores/postgres`):** Manages document RAG, author-defined workflow vector operations, and derived large-output inspection indexes under ADR-002 / RFC-500.
* **Reconciliation Note (Diagram Typo):** The architecture diagram labels the memory/vector block as `[ MemQ + Qdrant DB ]`; per the whitepaper header and platform specification, this refers to **Mem0** paired with the configured vector backend (`pgvector` in regulated PostgreSQL-consolidated deployments or Qdrant via `storage-driver`).

### `AgentContext.memory` & Ephemeral `cache` Interface Contract
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: The Fluent Core Interface Engine — AgentContext) -->

* **Scoped Memory API:** Step handlers interact with long-term semantic memory via `ctx.memory.search({ query, limit, filter })` and `ctx.memory.remember({ text, metadata })`. The underlying Mem0 adapter automatically injects mandatory `tenantId`, `principalRef` / `agentId` scoping filters and runs pre-persistence PII/PHI redaction before writing vectors.
* **Ephemeral Scratchpad (`ctx.cache`):** `ctx.cache.get(key)` / `ctx.cache.set(key, val, ttl)` delegates to Backstage `coreServices.cache` with automatic `tenantId` + `workflowId` key prefixing.

### FinOps Ledger Persistence & PostgreSQL Governance (`FinOpsLedgerStore`)
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Permanent Financial Accounting Ledger (PostgreSQL)) -->

> **Governing decision (ADR-009 / RFC-005):** The store contract is normative: `reserve`, `settle`, `allocateChildBudget`, `releaseChildBudget`, `getRunSpend`, and `queryLedger`, with `UNIQUE (reservation_key)` idempotency, `BIGINT` micro-unit columns, and tenant RLS. Co-location with `RunStore` is physical only; ledger rows are immutable financial records, not run-state projections.

* **Co-Located Audit & FinOps Schema:** `agent_finops_ledger` resides in the Backstage plugin's managed PostgreSQL database (`coreServices.database`) alongside `RunStore`, `CheckpointStore`, and `AuditLogSink`, partitioned by `recorded_at` and indexed on `(tenant_id, recorded_at)` and `(tenant_id, run_id)` for fast per-tenant rollups and FINRA/SOC-2 retention archival.

### Hierarchical Session Keys as Isolation, Routing & Concurrency Primitives
<!-- Source: incoming/OPENCLAW_LESSONS.md (Section: OpenClaw Lessons Worth Applying to a Backstage IDP Platform — Hierarchical Session Keys as RBAC & Routing Primitives) -->

* **Structured Composite Session Keys:** Every workflow session and short-term store entry (`SessionStore`, `CheckpointStore`, Redis cache keys) is namespaced with a deterministic hierarchical key encoding tenant, catalog entity, principal, trigger source, and thread/run identity:
  `tenant:{tenantId}:entity:{kind}:{namespace}/{name}:trigger:{source}:principal:{principalRef}:session:{sessionId}`
* **Operational Benefits:**
  * Prevents cross-tenant or cross-entity state collisions at the storage key level.
  * Provides natural per-entity concurrency lock keys (`locks.runExclusive`) so simultaneous webhook/cron triggers targeting the same catalog component serialize cleanly.
  * Embeds immutable RBAC and audit provenance directly into session routing and retention sweepers.

### Prompt Assembly Precedence: Catalog Entity Grounding vs. Ephemeral Tool Outputs
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 1: Declarative, Priority-Budgeted Prompt Rendering (@vscode/prompt-tsx)) -->

* **Tiered Context Eviction Order:** During prompt compilation, retrieved context adheres to a strict survival hierarchy:
  1. **Invariant Frame (Highest Priority):** System instructions, compliance/redaction directives, and active task goal.
  2. **Canonical IDP Grounding:** Verified Backstage Software Catalog entity metadata (`kind:namespace/name`, owner, lifecycle, relations) and approved Mem0 project facts.
  3. **Recent Turn & Summarized History:** Compacted turn history and pre-compaction memory flush checkpoints.
  4. **Historical Operational Tool Outputs (Lowest Priority / Truncatable):** Raw logs, large JSON payloads, and prior step tool traces, which are truncated or summarized first under token pressure.
* **Active Working-Set Promotion in Eviction Order:** Active working-set entity metadata (entities in `workingSet` / `stateSlots[resourceKey]` currently under active triage, edit, or staged change) ranks in Tier 2 above cleared one-off exploration reads (Tier 4) during compaction/eviction; cleared exploration payloads remain recoverable via `ArtifactRef` and obey `requireCompleteEvidence: true` fail-closed rules (`03:760`).

### Lazy Catalog Runbook & Skill Hydration (`backstage.io/techdocs-ref` & `agent.io/skills`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 4: Lazy "Agent Skills" & Glob-Scoped Instructions) -->

* **Entity-Scoped Context Retrieval:** Instead of indexing or stuffing all operational runbooks into global prompts, the context retriever inspects the target Backstage entity's `kind`, `spec.type`, and `metadata.annotations` (`backstage.io/techdocs-ref`, `backstage.io/techdocs-entity`, `agent.io/skills`) and fetches referenced runbooks on demand through Backstage's `PermissionsService`-enforced Catalog/TechDocs readers.

### Two-Stage Compaction Persistence (`Mem0` Flush + `SessionStore` Working Summary)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 6: Structured, Intent-Focused Compaction (summarizer.ts)) -->

* **Externalized Durability vs. Lean In-Context State:** When session token usage crosses the compaction watermark:
  * **Durable Facts** are persisted to **Mem0** (scoped by `tenantId`, `entityRef`, `principalRef`) and `CheckpointStore` for cross-run recall and compliance auditability.
  * **Active Working State** is overwritten in `SessionStore` with the compact, schema-validated `summarizer.ts` object (`USER_INTENT`, `TASK_DESCRIPTION`, `EXISTING`, `PENDING`, `CODE_STATE`, `RELEVANT_SNIPPETS`), keeping subsequent LLM turns deterministic and token-efficient.
  * **Exact-invariant preservation & validation fail-closed:** The schema-validated `summarizer.ts` object MUST preserve exact `ArtifactRef` handles, entity/resource identifiers, and negations/constraints verbatim while discarding superseded troubleshooting dead ends—and if Zod schema validation fails, compaction fails closed, leaving prior session context unchanged (typed `PlatformError`, never a silent empty summary), matching `03 §Safe Context Window Compaction`.


### Live Entity State Slots vs. Append-Only Turn History (`SessionStore`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 8: Per-Turn Prompt Rebuilding Over Append-Only History) -->

* **State-Slot Superseding in `SessionStore`:** `SessionStore` separates immutable conversational turns (`user` / `assistant` messages and tool call IDs) from **keyed mutable state slots** (`stateSlots[resourceKey]`). When a tool or background signal updates a Backstage Catalog entity or deployment status, `stateSlots[resourceKey]` is atomically replaced rather than duplicated in message history, preventing context bloat and stale-state reasoning.
* **Outbound-projection view:** `stateSlots[resourceKey]` (`(entityRef, resourceType)` / `(entityRef, deploymentId, prRef)`) is rendered as a derived outbound-projection view placed immediately after the static system/tool cache prefix, superseding stale snapshots of the same `resourceKey` in the model prompt without mutating append-only `SessionStore` history or busting the static prefix cache.


### Paired State & Artifact Baseline Snapshots in `CheckpointStore`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 12: Two-Tier Edits & Reversible Workspace Checkpoints) -->

* **Point-in-Time Checkpoint Records:** Each entry in `CheckpointStore` (`tenantId`, `runId`, `checkpointId`, `stepIndex`, `createdAt`) persists:
  1. The sanitized workflow state snapshot (`currentState`) and `SessionStore` pointer.
  2. References (`artifactId` / `baseSha` / `resourceVersion`) to pre-mutation external baselines stored in `ArtifactSink`, enabling non-destructive rewind to any prior checkpoint without losing earlier session diagnostics.
* **Retired-`CheckpointStore` reconciliation (normative; `RFC-501`, `ADR-006`):** the standalone `CheckpointStore` contract above is retired and its rewind semantics do not apply. Baseline references (`artifactId` / `baseSha` / `resourceVersion`) are retained as `ArtifactSink`/`RunStore` evidence only; any rollback executes as explicit Temporal workflow compensation via `RFC-400` `compensate()` using the recorded pre-mutation baseline `ArtifactRef`, never as a `CheckpointStore` rewind.


### Transport-Agnostic `SessionStore` & `RunStore` Ownership
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 13: The Client / Agent Host Split (Transport-Agnostic Sessions)) -->

* **Channel-Neutral Persistence:** `SessionStore` and `RunStore` persist canonical run state, multi-client event sequence numbers, and steering history server-side in PostgreSQL/Redis—never in browser `localStorage` or client memory—allowing seamless handoff across Backstage UI, Slack, and CLI clients.

### Structured Run Diagnostic Trace Retention (`RunStore` / `AuditLogSink`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 16: Built-In Self-Troubleshooting (/troubleshoot Over Session Logs)) -->

* **Query-Ready Execution Summaries:** Alongside raw OTel spans exported to external APM backends, `RunStore` persists a compact, redacted per-run diagnostic summary (loaded skills, resolved capabilities, step timings, cache stats, and normalized `ErrorCode` outcomes) indexed by `(tenantId, runId)` so `/troubleshoot` can inspect failed runs immediately without querying external trace storage.

### Oversized Tool Output Offloading (`ArtifactSink` + 70% Head / 20% Tail Excerpts)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 19: Deterministic Emergency Truncation Fallback (EmergencyTruncation / Last-Resort Dropping)) -->

* **Lossless Offload Before Context Slicing:** Whenever `normalizeCapabilityOutput` or `EmergencyTruncation` slices an oversized tool output (`> 20,000` chars), the full un-truncated payload (redacted per compliance rules or KMS-encrypted at rest) is persisted to `ArtifactSink` (`tenantId`, `runId`, `toolCallId`), while the prompt context receives the deterministic **70% head / 20% tail excerpt** plus the `artifactId` handle for targeted inspection.
* **Bounded Semantic Inspection:** RFC-500's large-output inspection Activity may consume the resulting opaque `ArtifactRef`, chunk/rank the content inside the Activity through `@vectorstores`, and return only bounded top-k chunks to Temporal history. `ArtifactStore` persistence, offload thresholds, TTL/retention, and cleanup remain owned by upcoming Proposed RFC #5.

### Structured Catalog Graph Queries vs. Unstructured Vector RAG
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 20: AST-Aware Semantic Code Search & Symbols Over Raw grep) -->

* **Hybrid Grounding Strategy:** Use direct Backstage Catalog graph queries (`getEntityRelations`, `findConsumersOfApi`, `resolveSystemTopology`) for exact dependency topology, ownership, and API consumer resolution—never approximate embedding guesses when exact relational truth exists. Semantic document retrieval uses `@vectorstores` only where an author-defined/document collection is in launch scope; semantic Catalog/TechDocs indexing is deferred by `DF-07`, and repository/AST/code-graph indexing by `DF-08`.

### Pinned Checklist State Slot in `SessionStore`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 25: First-Class In-Context Todo List State (manage_todo_list)) -->

* **High-Priority Working Memory Anchor:** `SessionStore` stores the active run's structured `todoList` alongside `summarizer.ts` working state so every resumed turn re-renders the exact checklist state deterministically without relying on raw message history.
* **Compaction survival (`RFC-501`, hardened):** The structured checklist snapshot — including `checklistRevision` (`v1`, `v2`, …), per-item `status`/`scopeKey` (`'main'` or per-`.addParallelForEach` `branchId`), and optional `evidenceRef` (`ArtifactRef` / tool-call ID) — is persisted as a pinned slot in `SessionStore` / `RunStore` and written into every `RFC-501` context-compaction checkpoint. On compaction/resume, the latest snapshot is re-injected from the pinned slot, so the advisory working plan survives compaction (`contextCompactionVersion` bumps as usual) while remaining **subordinate to authoritative Temporal workflow state** (`RFC-200`): restored checklist state must never override, resurrect, or contradict Temporal step/DAG status, `RFC-400` approval digests, or `ADR-012` predicate verdicts — on conflict, Temporal/approval state wins and the snapshot is treated as stale advisory data. Compaction appends its summary node via `parentEntryId` (`compaction_summary`) without mutating the pinned snapshot history; revision history (`checklistRevision`) is preserved so evidenced vs. unverified `completed` items stay distinguishable after compaction.

### Three-Tier Scoped Memory Hierarchy (Principal vs. Entity/System vs. Run)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 26: Three-Tier Scoped Memory (User vs. Repository vs. Session)) -->

Rather than storing all facts in a single flat vector collection, the memory architecture partitions knowledge into **three explicit isolation and lifecycle tiers** mapped directly to Backstage's domain model (adapted from VS Code Copilot Chat's `/memories/`, `/memories/repo/`, and `/memories/session/`):

| Memory Tier                     | Backstage Domain Scope                                       | Backing Store & Key Namespace                                | Lifecycle & Retention                                        | Example IDP Content                                          |
| :------------------------------ | :----------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| **1. Principal (User) Memory**  | Initiating developer identity (`tenantId` + `principalRef`)  | **Mem0** (`scope: 'principal'`, `user_id: "{tenantId}:{principalRef}"`) | Persistent across runs; subject to user-data retention & GDPR/HIPAA erasure sweepers | Preferred output formatting, CLI/review habits, personal notification preferences |
| **2. Entity / System Memory**   | Backstage Catalog entity or system (`tenantId` + `entityRef`, e.g., `component:default/payment-service`) | **Mem0** (`scope: 'entity'`, `agent_id: "{tenantId}:{entityRef}"`) | Persistent across runs for authorized team members; governed by Catalog entity read/write RBAC & retention policies | Service-specific deployment quirks, known upstream failure modes, approved runbook conventions |
| **3. Run / Session Scratchpad** | Active workflow run (`tenantId` + `runId` / `sessionId`)     | **`SessionStore`** (PostgreSQL) & **`coreServices.cache`** (Redis TTL) | Ephemeral; automatically purged or archived upon Temporal workflow terminal completion (`completed` / `failed` / `cancelled`) | Intermediate hypothesis notes, active `manage_todo_list` state, transient step scratchpad |

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Mandatory `tenantId` Prefix on Every Tier:** Even User/Principal memory must be strictly prefixed with `tenantId` (`{tenantId}:{principalRef}`) so multi-tenant deployments never share vector embeddings or metadata across organizational boundaries.
2. **RBAC Gate on Entity/System Memory Writes & Reads:** Reading from `Entity / System Memory` requires verified `PermissionsService` read access (`catalog.entity.read`) on the target `entityRef` (**Dual-role `entityRef`, O10:** `entityRef` is an Access Boundary attribute evaluated by `PermissionsService` before ranking, distinct from Relevance/Context Filters such as task type/tags/graph distance — metadata tag filtering never substitutes for `PermissionsService` authorization); writing durable facts to `Entity / System Memory` requires verified entity ownership/write access (or human approval) so an unauthorized user or untrusted webhook cannot poison shared team memory for a service.
3. **Pre-Persistence PII/PHI/Secret Scrubbing:** Every write to Mem0 (`Principal` or `Entity` tier) must pass through the deterministic PII/PHI/MNPI and `SecretEnvelope` redactor before embedding generation or vector insertion.

### Pre-Persistence Vector & Checkpoint Redaction Gate
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 27: Multi-Pass Secret & Credential Redaction Pipeline) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 / OWN-03 are resolved. This is the pre-persistence adapter of the shared `RedactionEngine` — mandatory and non-overridable before `SessionStore`, Mem0 (`memory.add()`), `@vectorstores` embeddings, or `ArtifactSink` writes, with `REJECT_WRITE` blocking raw credentials. (Note: the standalone `CheckpointStore` referenced below was retired by ADR-006; the gate applies to `RunStore` milestone snapshots instead.)

* **Zero Credential Pollution in Long-Term Memory:** All text chunks and extracted facts pass through the multi-pass secret and PII/PHI redaction pipeline **prior to embedding generation or insertion** into Mem0 (`Principal` or `Entity` tiers), `SessionStore`, or `CheckpointStore`, preventing leaked credentials from being indexed and later surfaced via semantic RAG retrieval.

### Content-Addressed Tool Output Handles in `SessionStore`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 28: Per-Turn Tool Result Deduplication & Reference Handles) -->

* **Lossless Replay with Compact Active History:** While `SessionStore` renders compact stub pointers in the active LLM prompt window for superseded polling turns, the underlying full tool outputs (or `ArtifactSink` references for large payloads) remain indexed by `(runId, toolCallId, contentHash)` so Temporal replay, `/troubleshoot`, and compliance audits retain complete historical visibility. Projection-only fading/compaction patches only a derived outbound model-request copy — never canonical `SessionStore`/`RunStore` history or executable tool-call arguments — validates replacements atomically (rejecting the entire replacement plan on any `ArtifactRef`/`contentSha256` or marker mismatch), and freezes memoized block replacements keyed by `(contentSha256, transformVersion, queryDigest)` across turns so prompt-cache prefixes remain byte-stable. Identical-output stubs carry the referenced `toolCallId` and `ArtifactRef` handle alongside turn/digest metadata; when `requireCompleteEvidence: true` is active, lossy stubbing is bypassed per `RFC-500:311` Protected Payload Classes (lossless `ArtifactRef` projection or fail closed only), and canonical `SessionStore` history remains immutable.

### Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 31: Content-Addressed Workspace Indexing & Merkle Tree Sync) -->

> **Deferred (`DF-07`):** This Catalog/TechDocs ingestion design is post-launch. RFC-500 preserves the content-addressed keys, chunk hashes, tenant scope, tombstone, metadata, and rebuild seams so the future pipeline need not replace `@vectorstores`, but no launch requirement may implement the Merkle synchronization below.

Enterprise Backstage deployments track thousands of `catalog-info.yaml` descriptors, TechDocs Markdown trees, and OpenAPI specifications. Rather than re-chunking and re-embedding entire documentation repositories on every push or workflow run, the RAG ingestion pipeline uses **content-addressed Merkle/SHA-256 chunk indexing** (modeled on VS Code Copilot Chat's workspace Merkle index):

* **Composite Content-Addressed Index Key (`(contentHash, extractorVersion, chunkerVersion, embeddingSpaceId)`):**
  * Every source document is tracked by `(tenantId, entityUid, sourcePath, gitBlobSha)` and split into deterministic chunks keyed by `chunkSha256` (incorporating `chunkContent + embeddingModelId + chunkerVersion`). Incremental indexing and re-index invalidation are keyed on the composite tuple `(contentHash, extractorVersion, chunkerVersion, embeddingSpaceId)` rather than `contentHash` (source-byte digest) alone: `contentHash` is the source/extracted-text SHA-256 (manifest records which digest is used per source kind so the two are never confused), `extractorVersion` pins the exact extractor/engine and configuration (PDF/OCR engine revision, `prettier` formatter version, AST splitter version, OCR provider/model revision), `chunkerVersion` pins the exact chunker/tokenizer version (splitter algorithm, tokenizer model, `max_tokens`, overlap, min threshold), and `embeddingSpaceId` resolves to the `embeddingProfileRef` tuple (`05 §Embedding-Space Versioning & Fail-Closed Compatibility` / RFC-500 §2.3).
  * **Zero-Cost Unchanged Sync:** When a webhook push or Catalog refresh arrives, the indexer compares incoming `(sourcePath, gitBlobSha)` and `chunkSha256` digests against the stored manifest table in PostgreSQL. Unchanged blobs and chunks are skipped completely with zero embedding API calls — **but only when the full composite key matches** (see below).
  * **Automatic invalidation on extractor/chunker/embedding upgrades:** Upgrading an extractor/OCR engine (`extractorVersion` bump) or the chunker/tokenizer (`chunkerVersion` bump) automatically invalidates and re-indexes unchanged source bytes: any manifest row whose stored `extractorVersion`/`chunkerVersion`/`embeddingSpaceId` differs from the currently configured versions is a miss even when `contentHash` is identical, triggering re-extraction, re-chunking, re-redaction, and re-embedding; stale chunks from prior versions are atomically pruned so no mixed-version chunk set is ever served.
  * **Metadata-only updates skip re-embedding but refresh visibility immediately:** A classification/ACL metadata update (`dataClass`, `sourceClassification`, tenant/principal ACL) **without** content byte changes does **not** invalidate the composite key — vectors and chunk text are reused with zero embedding calls — but the indexer MUST update chunk metadata/filters in place (atomic metadata-only upsert on the same `chunkId`s) so retrieval visibility reflects the new classification/ACL immediately, with no stale visibility window. The manifest distinguishes metadata-only updates (filter columns only) from content/extractor/chunker/embedding changes (full re-extraction/re-chunk/re-embed path).
  * **No cross-store single-transaction diff semantics (normative):** The PostgreSQL manifest, object storage (source/extracted text), chunk rows, vector/lexical indexes, caches, and previews are separate stores with no atomic transaction spanning them. An incremental diff is therefore a sequence of per-store writes guarded by the fencing and staged-publishing rules below — never an assumed atomic "delete old vectors + insert new vectors" transaction. A crash or failure between stores leaves per-source/per-collection state (below) that reconcile jobs must detect and repair; it never leaves a silently half-applied diff presented as `ready`.
  * **Explicit Source & Index Lifecycle State Machine (normative — replaces assumed diff atomicity):** Every source (per `(tenantId, entityUid, sourcePath)`) and every collection tracks an explicit lifecycle state, one of: `pending` (accepted, not yet started), `processing` (extraction/chunking/embedding in progress under a staged `indexGeneration`), `ready` (active `indexGeneration` fully built, validated, and flipped), `partial` (some items/collections succeeded and some failed/skipped/stale — never reported as `ready`), `failed` (terminal for this attempt; prior `indexGeneration` untouched), `stale` (active generation lags `latestSourceRevision` or its source/collection became stale — see policy-gated fallback below), `deleted` (source deleted; logically suppressed immediately, physical cleanup pending/complete), and `access_revoked` (source no longer authorized for the tenant/principal; logically suppressed immediately, physical cleanup pending/complete). State transitions are recorded in the PostgreSQL manifest with `sourceRevision`, `indexGeneration`, `lastSuccessfulSyncAt`, per-item errors, and structured counts (`succeeded`, `failed`, `skipped`, `stale`) — see `06 §Catalog & TechDocs Incremental Re-Index Event Hooks` for the Backstage reporting/retry surface. A sync/reindex run NEVER returns an unconditional "sync/reindex complete" success when individual items or collections failed: the run status is `partial` (or `failed`) with per-item/per-collection diagnostics.
  * **Stage-Then-Flip Publishing with `indexGeneration` (normative):** Replacement extracted text, chunks, and vector/lexical index entries are built and validated under a new monotonically increasing `indexGeneration` (staging area keyed by generation) before the active serving pointer is flipped to it. The prior active revision is never deleted before the replacement generation is ready and validated. Flipping the active pointer is the single commit point per source/collection; until the flip, queries serve the prior `indexGeneration` (subject to the stale-fallback policy below), and a failure at any staging step leaves the prior generation intact and servable.
  * **Temporary Stale Fallback, Policy-Gated (normative):** During a failed or in-progress update the prior `indexGeneration` MAY be retained for read availability only when current `RFC-201` permissions and `ADR-008` classification policies still permit access to that prior revision. When retained under this fallback, citations/results derived from it are tagged `stale` whenever `activeIndexGeneration != latestSourceRevision`. Each workflow declares `failClosedOnStaleOrPartial: boolean`; high-assurance workflows set it `true` so any `stale` or `partial` source/collection state fails closed (typed `PlatformError`, `RFC-002` disposition, or an `ask_questions` prompt per `CF-14`) instead of consuming stale/partial evidence. The fallback never overrides a revocation: if `RFC-201`/`ADR-008` no longer permit access, the source is `access_revoked` and suppressed immediately regardless of generation state.
* **Cross-Branch / Shared-Boilerplate Deduplication:**
  * Within the **same `tenantId`**, identical `chunkSha256` embeddings can be reused across entities or branches without paying duplicate embedding token charges (strictly partitioned by `tenantId`—never shared across tenants).
* **Monotonic Revision/Generation Fencing & Idempotency (normative):** All async ingestion jobs, webhook deliveries, and delayed retries carry a monotonic fencing token `(sourceRevision, indexGeneration)`. A job may flip the active pointer only if its token is strictly newer than the currently recorded `(sourceRevision, indexGeneration)` for that source; out-of-order webhooks or late retries with an older token are fenced (recorded as `skipped` with a fencing diagnostic) and can never overwrite a newer generation or resurrect a `deleted` or `access_revoked` source. Re-delivery of the same token is idempotent (no duplicate chunks, no duplicate flip). Client-supplied content hashes (`contentHash`, `gitBlobSha`, `chunkSha256`) are treated strictly as optimization/dedup hints to skip unchanged work — never as authorization, never as proof of client integrity, and never as a substitute for server-side digest verification of fetched source bytes. Permission-only or embedding-model-version-only changes trigger re-evaluation/re-indexing even when file bytes (and therefore `contentHash`) are unchanged (see `07 §Sync, Fencing & Recovery Acceptance Checks` check 3).
* **Immediate Logical Suppression & Multi-Store Erasure (normative):** Upon a `deleted` or `access_revoked` event, the source/generation is immediately suppressed at query time by authoritative metadata/ACL filtering (`RFC-201`) — the very next query returns zero chunks for it — before asynchronous physical cleanup completes. Physical cleanup then erases, idempotently and reconcilably, every store: object storage (source bytes and extracted text), chunk rows, vector and lexical index entries, caches (`coreServices.cache` keys for the source), and previews/derived artifacts. Erasure jobs carry the same fencing token so a queued retry cannot resurrect a suppressed source after cleanup. Multi-store erasure is tracked per destination (`Mem0`, vector indexes, `ArtifactSink`, caches, search indexes) with states `pending` / `completed` / `failed` / `unsupported` / `held_exception` (O8, `RFC-501 §2.9`): a local PostgreSQL transaction is never overstated as synchronous physical destruction; local revocation invalidates caches immediately, a persistent tombstone resurrection fence blocks backup-restores/transcript re-ingestion from recreating erased records, absence is verified via scoped read/search probes where supported, and a non-leaking erasure completion report (zero erased payload content) is retained. Sources stored as text-only or without retained originals must be flagged `non-rebuildable from source` (see `07 §Index Rebuild Drills & Rebuildability`): a full rebuild requires authoritative source bytes and active source access to still exist, and is impossible for such flagged sources. **Uniform legal hold (Deploy Anywhere Finding #5):** an active legal hold (`3.5.PL-11`) blocks physical purge uniformly across `ArtifactSink` blobs, extracted text, vector chunks, and caches — no derived store may be purged while the hold is active.

* **Derived Data Restriction Propagation & Honest Secrecy Limits (Auth & Access Finding #8):**
  * **Derived Data Inheritance:** When access to an underlying source or attachment is revoked (`access_revoked` / `deleted`), in addition to immediate RAG query-time suppression and physical index/cache erasure (above), any derived summaries, compaction checkpoints (`compaction_summary`), cached tool outputs (`ArtifactRef`), and Mem0/episodic records referencing that `sourceId`/`artifactId` MUST inherit the restriction (`excluded_policy` / non-leaking placeholder on subsequent reads or prompt injections) so revoked source content cannot leak through derived representations. Derived records retain lineage (`sourceRunId`, `sourceRevision` / `contentHash`) so the restriction propagates by reference without rewriting the underlying audit record.
  * **Honest Secrecy & Recall Boundary:** Revoking source access stops future platform reads, prompt injections, and artifact downloads, **but cannot retroactively erase data already viewed, downloaded, exported, or delivered via notifications or external channels by an authorized recipient** — governed instead by retention, audit, and notification policies (`3.5.PL-09`, `3.5.PL-11`). Surfaces MUST NOT claim that revocation recalls prior downloads, exports, or delivered notifications.
* **Atomic Diff Application & Tombstone Pruning (within the staged generation):** Within a staged `indexGeneration`, only newly added or modified `chunkSha256` entries (or entries whose composite key no longer matches) are redacted, embedded, and upserted into the vector store (`pgvector` / Qdrant), while superseded or deleted chunk hashes are pruned within that generation so stale documentation never pollutes retrieval results once the generation is flipped.
* **Multi-Scale Chunk Construction & Strict Chunk Merge & Provenance Boundaries:**
  * To handle long code blocks, deeply nested JSON trees, and lengthy Markdown sections, the chunking pipeline employs a two-stage strategy:
    1. **Primary Atomic Chunking:** Code formatting tools (like `prettier` or `rustfmt`) and AST-based splitters divide content into discrete, syntactically valid chunks bounded by a maximum token limit (e.g., `max_tokens: 768`). Every chunk carries per-chunk provenance at construction time: source document identity (`sourceRef` / `documentId`), section/heading path, page (where applicable), and start/end line (or byte/character offsets), plus the `extractorVersion` / `chunkerVersion` that produced it.
    2. **Adjacent Chunk Merging — strict boundaries:** To prevent sub-threshold fragmentation (e.g., tiny 2-line snippets), the indexer applies an adaptive post-processing merge pass: If an atomic chunk is less than a configured threshold (e.g., `< 150` tokens), it **may** be merged with an adjacent chunk **only** when all of the following hold: (a) both chunks belong to the **same document** (`sourceRef` / `documentId` identical) **and the same document revision** (`contentHash` / blob identity identical) — never across different documents or distinct revisions of a document; (b) both chunks share the **same data classification and authorization boundary** (`dataClass`, `sourceClassification`, tenant/principal ACL) — never across differing classification levels or ACL boundaries, which would let a more-restrictively-classified segment inherit the visibility of a less-restrictive neighbor (or vice versa); (c) the merged chunk preserves the **union of per-chunk provenance** (both source/section/page/line ranges are retained as sub-ranges, not collapsed to a single range) so any later citation, redaction re-check, classification change, or deletion can still address the original segments independently. Merging across any of these boundaries is prohibited; a sub-threshold chunk that cannot merge within its own boundary is emitted as-is rather than merged across the boundary.
  * **Strict Chunk Merge & Provenance Boundaries (invariant summary):** Chunk merging **never** combines segments from different documents, distinct document revisions, or differing data-classification/authorization boundaries. Per-chunk source/section/page/line provenance is preserved through every merge, split, re-chunk, and re-index operation — a merged chunk is a container of its constituent provenance ranges, never a provenance-erased blob.
* **Contextual Separation & `prettier` Guards:** To protect the indexer from invalid UTF-8 sequences or unparseable inputs, files are parsed and formatted using `prettier.DOC` or `prettier.ESTree` AST nodes. Any text that cannot be safely converted via the AST is routed through an alternative zero-dependency "raw fallback" parser, maintaining full formatting fidelity while preventing ingestion errors.

### Entity-Tagged RAG Chunks & Multi-Entity State Slots
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 33: Multi-Root Workspace & Cross-Repo Context Disambiguation) -->

* **Composite `entityRef` Metadata on All Retrieved Context:** Every chunk returned by vector RAG or Catalog graph traversal carries mandatory `{ tenantId, entityRef, repoSlug, sourcePath }` provenance metadata, and `SessionStore` live state slots are keyed by `(entityRef, resourceType)` so concurrent tracking of multiple services remains cleanly isolated.

### Deterministic Pre-Loop Entity & TechDocs Hydration
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 39: Contextual Reference Expansion & Implicit Mention Resolution (# / @ Resolvers)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Explicit entity-page launch handoff passes `{ agentId, input: { entityRef } }` with visible target confirmation (never silent inference or ambient credentials); global ambient `UIContextCollector` is excluded by §9 `OOS-16`. Workflow authors declare step context (`catalogEntity: { ref, include: ['summary' | 'owner' | 'dependencies'], required }`, explicit opt-in `techDocs` via RFC-500); backend validates `(tenantId, principalId)` read access (RFC-201 / OWN-07), permission-filters relationships/TechDocs, projects compact summary (`entityRef`, `name`, `description`, `owner`, `lifecycle` — never raw `annotations`), scrubbed (ADR-008), bounded with truncation metadata, framed as untrusted data; `required: true` fails closed (RFC-002).

* **Single-Pass Grounding Before Turn 1:** When a prompt contains explicit `@entity` or `#techdocs` mentions—or inherits the active Backstage catalog page context (`entityRef`)—the context assembler resolves the entity descriptor, graph relations, and explicitly referenced bounded documents in a single batched lookup prior to Turn 1, populating `SessionStore` live state slots immediately. This launch behavior uses direct Catalog/document reads; semantic Catalog/TechDocs indexing and hybrid vector RAG are deferred by `DF-07`.

### Pinned Working Set Persistence in `SessionStore`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 41: Multi-Turn Prompt Compression via "Working Set" Pinning) -->

* **Structured Working-Set Registry:** `SessionStore` maintains a bounded `workingSet: Record<EntityRef, PinnedEntityState>` map (`pinnedAt`, `reason`, `artifactRefs[]`) alongside `stateSlots` and `todoList`. Promotion of an active target entity into `workingSet` (keyed in `stateSlots[resourceKey]`) ranks its entity metadata above cleared one-off exploration reads in the priority-budgeted eviction order (`03:757-761`); when a service is unpinned or cleared during triage, its raw diagnostic payloads remain archived in `ArtifactSink` / `AuditLogSink` for compliance traceability — recoverable via `ArtifactRef` — while being dropped from the active prompt hydration set, subject to `requireCompleteEvidence: true` fail-closed rules.

### Versioned Session Transcript Serialization & Forward Upcasters (`schemaVersion`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 45: Session Transcript Serialization & Versioned Schema Migration) -->

Multi-day IDP workflows—such as cross-cluster compliance migrations, approval-suspended rollouts, and extended incident post-mortems—routinely outlive backend plugin deployments. Modeled on VS Code Copilot Chat's versioned session serialization and forward-migration readers, `SessionStore` and `CheckpointStore` persist structured, schema-versioned JSON documents in PostgreSQL with deterministic **forward upcasters**:

* **Canonical Versioned Envelope (`schemaVersion: number`):**
  * Every persisted `SessionRecord` and `CheckpointRecord` wraps its serialized multi-turn transcript, `toolCallId` mappings, `AgentStreamPart` UI history, `stateSlots`, `todoList`, `workingSet`, and checkpoint baseline references inside an explicit `{ schemaVersion, payload, updatedAt }` envelope.
* **Deterministic Forward Upcaster Chain (`v1 -> v2 -> ... -> vCurrent`):**
  * On read, `SessionStore` and `CheckpointStore` pass older persisted records through an ordered, pure-function **upcaster pipeline** (`upcastSessionPayload`) followed by strict Zod validation against the current schema version—upgrading legacy state shapes cleanly in memory without requiring risky big-bang database migrations during zero-downtime deployments.
  * **Forward-Compatibility Guard:** If a worker pod running an older code version encounters a record with `schemaVersion > CURRENT_SCHEMA_VERSION` during a rolling upgrade, it fails fast with a retryable `SCHEMA_VERSION_AHEAD` error so Temporal routes the task to an upgraded worker pod rather than corrupting newer state.
* **Hardening Note (Encryption & Redaction at Rest):** Persisted session transcripts and checkpoints must already have passed pre-persistence PII/Secret redaction and reside in tenant-partitioned PostgreSQL tables encrypted at rest (with sensitive artifact blobs offloaded to KMS-encrypted `ArtifactSink`).

### Windowed Slice Retrieval on Offloaded `ArtifactSink` Blobs
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 47: Token-Aware Chunked File Reading & Line-Indexed Windows) -->


### Agentic Retrieval Scope Intersection & Provider Egress Gate
<!-- Hardening: Scope Intersection (RFC-200 / RFC-201 / ADR-008 / 3.3.UR-04.2) -->

* **`effectiveScope = selectedScope ∩ workflowAllowlist ∩ tenantPrincipalAcl ∩ providerDataPolicy`, recomputed on every call.** Applies to `discover_sources`, `search_passages` (`ctx.search.query`), `find_exact_text`, and `read_source_window` (04). Author metadata filters cannot establish or widen scope.
* **Empty `selectedScope`:** workflows (`RFC-200`) declare whether empty resolves to `none` (default for governed workflows) or `all_authorized`; an omitted/null model argument never widens an active `selectedScope`; out-of-scope IDs are denied.
* **Per-call reauthorization (`RFC-201`):** every search, exact-match, and windowed-read call re-authorizes source/document read access — a file revoked mid-session inside an otherwise accessible collection is excluded/denied immediately.
* **Provider egress gate:** `ModelRegistry` / `ADR-008` / `3.3.UR-04.2` data-classification eligibility is enforced **before** chunks enter the active LLM's prompt; ineligible chunks are omitted with `PROVIDER_DATA_POLICY_EXCLUDED` in `omissions[]`.
* **Guaranteed evidence:** `requiredEvidenceSources` are satisfied by deterministic workflow pre-steps (`RFC-200`), not model tool-choice discretion. All retrieved passages/matches/windowed reads are untrusted-data framed with source provenance; `PolicyEvaluator` (`RFC-400`) and HITL gates stay independent of prompt delimiters.

### Four-State Source Provenance (`RunStore`, RFC-501)
<!-- Hardening: Provenance Visibility (3.6.PL-05 / 3.6.PL-19) -->

* Record and surface four distinct source sets per turn/run in `RunStore` (`RFC-501`): `availableSources`, `selectedSources`, `retrievedSources`, and `promptIncludedSources`, plus any `omissions[]` (including `PROVIDER_DATA_POLICY_EXCLUDED`). This distinguishes what was attachable, what the model/workflow selected, what retrieval actually returned, and what was actually injected into the prompt — so users and auditors can see exactly which sources were attached, queried, excluded, or injected.

* **Random-Access Line Indexing:** When large tool outputs (`> 20,000` chars) are offloaded to `ArtifactSink`, the store records line-offset metadata so the agent can query targeted slices (`read_artifact_window(artifactId, startLine, endLine)`) or search within the offloaded artifact without re-executing expensive upstream API calls.

### Run-Linked Working Drafts: Product Boundary vs. Canonical Docs, Memory & Transcripts (Findings #1, #8)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Findings #1, #8) -->

> **Normative boundary — no unapproved standalone Notes product:** a general-purpose, standalone Notes workspace is **not** an approved launch requirement and must not be built by default (`3.5.PL-01`/`PL-03`/`PL-05`/`PL-07/08`/`PL-11`, `3.5.UR-05.1`). The only incremental step specified here is a **Working Draft**: a persistent, revisioned, run-linked/session-scoped Markdown artifact (linked via `3.5.PL-11` `Session` lineage) that a human can continue refining after a run. It reuses `SessionStore`/`RunStore`/`ArtifactSink` (`3.5.PL-01`), windowed reads (`3.5.PL-03`), and governed retrieval (`3.5.PL-05`); it does not create a new database or a new memory system.

* **Distinct objects, never conflated:** *Working Draft* (editable, revisioned, run/session-linked, `unverified`, retention per `3.5.PL-09`) ≠ *Canonical Documentation* (Git/TechDocs via governed PR/publish, `3.5.UR-05.1`/`DF-23`; a draft edit never updates it directly) ≠ *Procedural/User Memory* (Mem0 via `3.5.PL-07/08` write-gates; a full draft is not automatically a memory) ≠ *Transient Chat Turns* (append-only transcript `3.5.PL-02`/`PL-11`, not an editable shared document).
* **Decision gate before any broader workspace:** (1) validate a concrete IDP use case (e.g. incident handoff across runs, agent-generated plan review); (2) prove an editable run-linked draft linked to a run or to an existing approved document system satisfies `reopen in later session / expire original artifact / share without source / not-an-approved-fact` checks; (3) only if cross-session ownership, sharing, and organisation are proven insufficient may a separate workspace be proposed — as a new product decision, not by default.

### Working Draft Canonical Representation & Deterministic Editing Contract (Findings #2, #3)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Findings #2, #3) -->

* **Single canonical source of truth:** store **Markdown plus structured frontmatter/metadata** as the only authoritative bytes; rich-text/Slate views and HTML/PDF exports are deterministic projections — never dual-authoritative `html` + `md` + `json` blobs. Round-trip checks cover code fences, tables, Unicode, and attachment blocks; lossy conversions warn, never claim full fidelity (`3.6.PL-15` Markdown hardening applies to previews/exports).
* **Exact-coordinate binding:** every AI edit proposal/mutation binds `(draftId, pageId, baseRevision, targetAnchor/rangeHash, expectedText)` against Markdown offsets (document coordinate semantics — Markdown offset vs. editor offset vs. UTF-16/code-point/grapheme — and never apply editor offsets to serialized Markdown without a verified mapping). Prefer bounded operations over whole-page replacement; preserve unrelated blocks/attachments; revalidate output/format before applying; reject ambiguous matches unless occurrence/replace-all is explicit.
* **Proposal-with-Diff default:** AI edits default to Proposal-with-Diff / Approval Preview (`3.4.PL-02`/`PL-05`, `04 §Risk-Tiered Tool Policies` dry-run previews) with **Apply/Discard**; out-of-selection or multi-section edits always require explicit user confirmation bound to the exact proposal and `baseRevision`.
* **Stale-write rejection:** stale `baseRevision` or mismatched target writes are rejected with an explicit conflict (`409 Conflict` / surfaced UI conflict state, `07 §PlatformError Envelope`) offering refresh/review or explicit rebase — never silent partial application, silent overwrite, or unverified "done". Retries after unknown outcome reconcile by stable operation ID.

### Working Draft Single-Writer Revisioning, Durable History & Optional Collaboration (Finding #4)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Finding #4) -->

* **Single-writer default (signed off — permanent baseline):** revision-checked single-writer draft via optimistic concurrency on `baseRevision` (mirrors `04 §Optimistic Concurrency Control` / `CONFLICT_STALE_VERSION`, `409 Conflict` rejection) is the **permanent baseline architecture**. Real-time multi-cursor CRDT (`Yjs`) collaboration is **explicitly out of scope** and will only be revisited if simultaneous multi-author editing becomes a validated top-3 user blocker.
* **Durable server-side history, separate from editor undo:** every accepted mutation appends an immutable revision record with audit metadata `(actorId, runId, draftId, pageId, fromRevision, toRevision, timestamp, outcome)` in `RunStore`/`AuditLogSink` (`3.5.PL-01`, `3.7.PL-05`); client-local undo is never the recovery guarantee. Prior-content retention follows data-classification/erasure policy (`3.5.PL-09/10`).
* **Restore is a forward mutation:** restore is an authorized, revision-checked operation creating a **new** revision — never an unlogged rewind, and never a reversal of external side effects (already-opened PR, published TechDocs page, sent ticket).
* **Collaboration only if later enabled (deferred):** must define `connected / saving / saved / conflicted / offline` states with server acknowledgements, retry/reconnect, cursor privacy, edit-size/document limits, and immediate socket/subscription eviction on access revocation. CRDT/socket broadcasts are transport only — never authorization or audit (`3.7.PL-06`).

### Working Draft Explicit Context Injection, Token Budgeting & Untrusted Data (Findings #5, #6)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Findings #5, #6); extends 05 §Per-Source Context Mode & §Four-State Source Provenance -->

* **Attached ≠ read ≠ supplied:** distinguish `attached`, `tool-read`, and `actually included in prompt`. `RunStore` turn provenance (RFC-501) records per source `(draftId, pageId, revision, contentHash)`, handling mode (`full` / `excerpt` / `on-demand tool read` / `omitted`), `requestedMode` vs. `actualInclusionStatus`, and `omissions[]` — extending the existing `full_text` headroom/`excluded_budget`/`excluded_policy` contract. Whether a run pins a draft revision, refreshes per turn, or prompts on change is explicit per binding; current access is re-verified before every disclosure.
* **Budget before dispatch:** account for system instructions, conversation history, tool schemas, and output token reserve (`availableContextTokens` formula in `05 §Per-Source Context Mode`) before any full-text dispatch; surface explicit truncation/budget warnings (`excluded_budget`, downgrade only with consent) instead of silent drops. A Markdown projection, excerpt, or failed tool read is never described as complete original content.
* **Untrusted-data boundary:** all draft/attachment text is untrusted data (`<untrusted_source>` framing, `03 §Indirect Prompt Injection Containment`). Instructions inside a draft cannot widen tool scopes, read/write other drafts, approve publication, or change destinations; model claims are validated against source evidence.

### Working Draft Attachment ACLs, Derived Sensitivity, Sanitization & Deletion Cascade (Finding #7)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Finding #7); builds on 3.7.PL-06, 3.5.PL-09/10 -->

* **Per-attachment authorization:** sharing a draft or moving it into a shared folder must not silently broaden audience beyond the user's authority or bypass ACLs on embedded/linked files. Re-verify each attachment's `(tenantId, principalId)` permissions (`RFC-201`, `3.7.PL-06`) on every read/render and prompt inclusion; show `restricted/unavailable` placeholders without leaking title/snippet/contents.
* **Derived sensitivity & governed promotion:** generated summaries/drafts inherit sensitivity/audience constraints of their inputs, retain source lineage (`sourceRunId`, `sourceRevision`), and remain `unverified` until promoted via a separately authorized, revision-bound operation to TechDocs, Git PR, Ticket, or Mem0 (`3.5.PL-07/08`, `3.5.UR-05.1`).
* **Pre-egress sanitization & cascading deletion (retention signed off — `3.5.PL-09`):** asking an LLM to anonymize text is **not** sanitization (raw content already crossed provider egress and persists in revisions/tool logs). Enforce pre-persistence and pre-egress DLP/redaction (`3.5.PL-10`, `3.3.PL-05`, ADR-008/RFC-004) on draft text, selections, attachments, generated text, chats, and tool results. Unpromoted-draft retention aligns with session/run artifact TTL: **30–90 days** configurable retention. Explicit user deletion triggers **immediate cascading deletion** across draft revisions, search indexes, attachments, and caches (plus chat tool results/backups where the platform controls them); unlinking/removing a note does not erase copies already sent to a provider or downloaded. An active compliance **legal hold** blocks deletion and is surfaced cleanly (`07 §Pre-Persistence DLP Scrubbing`).

### Subsystem 05 Architectural Decision Matrix — Consolidated Summary (normative)

> **Consolidated decision summary:** This subsection is the single clean record of the six Subsystem 05 architectural guardrails below, anchored to existing planning IDs (`3.5.PL-05`, `3.5.PL-06`, `3.6.PL-17`, `CF-06`, `BD-02`). It does not renumber any `CD-*`/`REQ-*`/`SD-*`/`CF-*`/`BD-*`/`DF-*`/`OOS-*`/`OWN-*`/`ADR-*`/`RFC-*` ID and creates no new ADR or RFC; it consolidates the binding decisions already stated in `05 §External Knowledge Store Federation Guardrails (3.5.PL-05)`, `05 §Per-Source Context Mode (full_text Contract)`, `05 §Mandatory Pre-ANN Isolation`, `05 §Embedding-Space Versioning`, `05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync (CF-06/BD-02)`, `05 §Agentic Retrieval Scope Intersection & Provider Egress Gate`, and `05 §Four-State Source Provenance (RFC-501)`.

1. **Product Scope (`3.5.PL-05`, `3.5.PL-06`, `3.6.PL-17`):** Launch retrieval starts from documented Catalog/TechDocs and session/workflow attachments only (`3.5.PL-05`/`3.5.PL-06`, `3.6.PL-17`). Reusable libraries, multi-connector sync daemons, and external vector-store federation are gated as separate opt-in product decisions — never assumed launch scope and never enabled by a collection-level grant alone (see `05 §External Knowledge Store Federation Guardrails, Document-Level Authorization Boundaries & Partial Availability (3.5.PL-05)` strict document-level authorization / anti-confused-deputy rule).
2. **Distinct Retrieval Operations:** The five operations are separate capabilities with separate budgets, provenance, and failure semantics — deterministic required-source pre-reads (`requiredEvidenceSources`, satisfied by `RFC-200` workflow pre-steps, never model tool-choice discretion), exact text search (`find_exact_text`), hybrid discovery (`search_passages`), bounded windowed reads (`read_source_window`), and optional `full_text` context mode (`05 §Per-Source Context Mode, Mandatory Headroom Reservation & Honest Inclusion Reporting (full_text Contract)`). No operation may silently substitute for another (e.g. `full_text` overflow is `excluded_budget`, never a silent downgrade to `search_passages`).
3. **Uniform Policy Predicates Across All Branches (including degraded/fallback branches):** Identical tenant, principal (`RFC-201`), selected-scope, audience, freshness, and provider-classification (`ADR-008` / `3.3.UR-04.2`) predicates are enforced across every retrieval branch **and every degraded/fallback branch**. In particular, when a cross-encoder **reranker** times out, fails, or reconnects, the fallback path must re-apply the same predicates and must never bypass policy or completeness tags during fallback: a reranker failure is not an authoritative "no evidence" result, `extractionCompleteness: 'partial'` disposition survives degradation/recovery unchanged, and any chunk that would have been excluded by policy stays excluded on the fallback path. See `05 §Agentic Retrieval Scope Intersection & Provider Egress Gate` (`effectiveScope = selectedScope ∩ workflowAllowlist ∩ tenantPrincipalAcl ∩ providerDataPolicy`, recomputed on every call) and `05 §Mandatory Pre-ANN Isolation & Selective-Filter Recall` (pre-ANN predicates, never post-`topK` filtering).
4. **Versioned Extraction & Citation Lineage:** Every extracted chunk pins `extractorVersion` and `chunkerVersion` (composite index key `(contentHash, extractorVersion, chunkerVersion, embeddingSpaceId)`), discloses `extractionCompleteness: 'partial'` with explicit `omissions[]` (e.g. `unavailable_pages`, `ocr_unavailable_or_failed`) whenever any page/segment failed extraction, and binds every citation to the exact authorized `sourceRevision` and passage location (source/section/page/start-end line or byte offsets, per-chunk provenance preserved through merge/split/re-index). `included_full` under `extractionCompleteness: 'partial'` means full *extracted* text only — never complete original-document coverage (`05 §Per-Source Context Mode`).
5. **Backend-Independent Index Lifecycle (`CF-06` / `BD-02`):** Publication (`indexGeneration` stage-then-flip), staleness (`stale` tagging when `activeIndexGeneration != latestSourceRevision`, policy-gated fallback, `failClosedOnStaleOrPartial`), immediate ACL suppression (`access_revoked`/`deleted` suppressed at query time before physical cleanup), failure/retry fencing (monotonic `(sourceRevision, indexGeneration)` fencing token; out-of-order retries never resurrect suppressed sources), erasure (idempotent multi-store erasure), and rebuild semantics are specified independently of the underlying vector/lexical storage engine (`pgvector` default vs. pluggable alternative drivers behind the same `@vectorstores` contract, ADR-002 / RFC-500). See `05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync`.
6. **Calibrated Retrieval Evaluation (reproducible, calibrated):** Uncalibrated vendor similarity or **reranker** score thresholds (e.g. a fixed cosine or cross-encoder cutoff copied from vendor documentation) are prohibited as hard pass/fail cutoffs — scores are not portable across embedding models, rerankers, corpora, languages, or score distributions. Thresholds must be evaluated and **calibrated** on representative IDP queries using reproducible `(corpusVersion, extractorVersion, chunkerVersion, embeddingSpaceId)` manifests, human relevance judgments, security/ACL test cases (including suppression and reranker-failure parity), latency budgets, and token/compute cost metrics. Every threshold change is recorded against the exact manifest tuple it was calibrated on so results reproduce; a threshold calibrated on one `(corpusVersion, extractorVersion, chunkerVersion, embeddingSpaceId)` tuple never silently applies to another.


### Sandbox Files, Quarantine & Artifact Capture (normative, `3.5.PL-03`, `3.5.PL-09/10`, `3.6.PL-15`, `SD-11`)

> **Normative — three distinct file states, one quarantine standard (Open Terminal / Tether / Terminals review, Findings #1–#11; no new ADR/RFC, no renumbering):** live workspace files, immutable captured artifacts, and published repository commits are never conflated, and files staged into a sandbox filesystem clear the same quarantine bar as RAG uploads.

* **Three distinct file states:** (1) **live workspace files** — mutable and transient, destroyed with the run-scoped sandbox (`04 §Run-Scoped Ephemeral Isolation`); (2) **immutable captured artifacts** in `ArtifactSink` (`3.5.PL-03`) — digest-bound with `(runId, stepId, environmentProfileId)` provenance, never mutated in place (an edit creates a new `ArtifactRef` revision); and (3) **published repository/PR commits** — created only via a separately authorized SCM capability after verification (`04 §Tamper-Resistant Verification & Separated Publication`). A live workspace reference must never be presented as a reproducible snapshot after mutation or workspace expiry; reproducibility claims bind to the captured artifact digest, not the ephemeral path.
* **Consistent upload quarantine & egress checks:** enforce identical size/MIME validation, archive-slip/malware quarantine, and sensitivity classification on files staged into a sandbox filesystem (`Filesystem` upload mode) as on RAG uploads (`3.5.PL-09/10`). **Binary pre-egress policy (normative):** text-only redactors do not sanitize binary PDF/image payloads — before raw binary/PDF/image bytes leave the platform boundary to an OCR service (only an `approved_ocr_service`) or a model provider (including a `direct_multimodal_provider` upload), the platform MUST enforce data classification and destination egress policy (`ADR-008` / `3.3.UR-04.2`, `RFC-004`) on the raw bytes; an unapproved OCR/multimodal destination is never used, and a classification mismatch blocks the egress. Before reading sandbox outputs back into model context or the Backstage UI, re-authorize ACLs (`RFC-201`) and re-apply provider egress checks (`ADR-008` / `3.3.UR-04.2`) — sandbox-produced content is untrusted data (`<untrusted_data>` framing) until it clears the same gates as any other retrieved source.
* **Static artifacts by default; live preview is a gated exception:** default to static sanitized artifacts in Backstage — hardened Markdown (`3.6.PL-15`), unified diffs, captured reports/images — rather than arbitrary live port proxying or remote-desktop streaming. If live preview is ever enabled for a workflow, the control plane binds it to `(tenantId, runId, explicitPort)` inside an isolated unique-origin sandboxed iframe (`allow-scripts` only — no `allow-same-origin`, no Backstage cookie forwarding), blocks internal SSRF redirects, and terminates the preview server on run expiry (`06 §Sandbox Preview & Static Artifact Surfacing`).

### Untrusted Repo Instructions in Context Assembly (normative, `ADR-018`, `RFC-400`)

> **Normative — `AGENTS.md` / `CLAUDE.md` and repo skills are retrieved data, not instructions:** repository-level instruction files, setup scripts, and repo skills read into context are untrusted data. They render only inside the lower-trust structured data section (`<untrusted_data>`) outside the immutable core instruction prefix, may inform coding conventions, and **never** expand capabilities, override organization policy, or bypass `CapabilityGateway` (see `04 §Untrusted Repo Instructions & External CLI Agents`). Conversation branching/forking never rolls back workspace filesystem changes; a fork references captured artifacts (`ArtifactSink`, `3.5.PL-03`), not a rewound live workspace.

