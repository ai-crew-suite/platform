# Release Scope - First Public Release

**Status:** Draft (KICKOFF pass, 2026-11-19). Nothing in this document is approved until the product owner signs off on the relevant item.

## 1. Overview

This document records what the first public release of AI Crew Suite must deliver, what is explicitly deferred, and what is still undecided.

See [00-INDEX.md](./00-INDEX.md) for scope labels, the requirement template, and ID blocks.

Citation shorthand: `01 §Heading` means `docs/discovery/01-workflow-authoring-sdk.md`, section `### Heading` (likewise `02`-`07`).

## 2. Confirmed Direction (`CD-xx`)

Each item below comes either from the kickoff Project Direction or from a constraint that discovery states repeatedly with no contrary note. Requirements that trace to these items may use `Scope Basis: Confirmed`.

| ID | Direction | Basis |
| :-- | :-- | :-- |
| CD-01 | Greenfield platform. LangGraph was used only in V1; the refactor has no LangGraph compatibility, integration, or dependency relationship. V1 notes are historical learning material only and imply no API, data, or workflow compatibility. | Kickoff Project Direction |
| CD-02 | The first public release delivers the agreed launch scope. Internal layers are for sequencing and validation, not releases. | Kickoff Project Direction |
| CD-03 | Plugin and package layout is provisional. Requirements specify contracts and ownership, not packages. | Kickoff Project Direction; 06 §Reference Monorepo Package & Dual-Runtime Topology (self-declared non-normative) |
| CD-04 | Temporal is the durable execution engine. Workflow code is deterministic orchestration, and all non-deterministic I/O (LLM, tools, memory, DB, network) runs in Activities. | 02 §Standalone Temporal Worker Microservice & Determinism Boundary; 02 §Temporal Bridge Architecture; 01 §Stale `ONBOARDING.md` API Reconciliation (preserved invariants) |
| CD-05 | Workflows are authored with a typed fluent builder that compiles to a portable, serializable Graph IR, which a generic interpreter workflow executes. | 01 §Fluent `WorkflowBuilder` DSL; 02 §Single Generic Workflow Interpreter; 02 §Temporal Bridge: Mapping Compiled Graph IR |
| CD-06 | The Vercel AI SDK (`ai` + `@ai-sdk/*`) is the only runtime for platform-owned agent reasoning and user-facing model/message execution; there is no parallel `pi-ai` or second platform agent model / message hierarchy. This does not prohibit Mem0's internal model operations: OSS may use its configured LLM / embedder drivers, while the managed Platform API runs its own provider stack. These operations remain within Mem0's memory pipeline and are not a second platform agent runtime. | 03 §Single-Runtime Standardization; 05 §Mem0 Integration Architecture; 05 §Model Tier Separation: Reasoning LLM vs. Mem0 Extraction LLM |
| CD-07 | The control plane is the Backstage New Backend System, with mandatory `httpAuth` identity resolution, `PermissionsService` authorization, no anonymous fallback, and fail-closed denials. | 06 §Mandatory `httpAuth` Identity Resolution; 06 §Modern Backstage `PermissionsService` DI; 01 §Stale `ONBOARDING.md` (ban on `onUnauthorized: 'skip'`) |
| CD-08 | No raw secrets or live credentials in workflow state, Temporal history, checkpoints, or telemetry. Only opaque references cross the boundary. | 02 §Zero Token Persistence in History (P14); 01 §Stale `ONBOARDING.md`; 02 §Checkpoint & State-Patch Secret Rejection Guard |
| CD-09 | Tracing uses the standard OpenTelemetry SDK with W3C propagation. Core packages define no bespoke tracing or APM extension points. | 06 §No Custom APM/Tracing Extension Points; 07 §OpenTelemetry Standardization |
| CD-10 | Dependencies use permissive licenses only (no copyleft), so commercial white-label distribution stays possible. | 06 §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture |
| CD-11 | Mem0 is a core platform dependency at launch (resolved SD-03). Both self-hosted OSS and the managed Mem0 Platform API are supported backend modes, selected through validated configuration and tenant/data-class policy. Platform-only features are optional and are not implied by the shared contract. | 05 §Mem0 API Modes, Shared Contract & Platform-Only Capabilities; [Mem0 Platform vs. Open Source](https://docs.mem0.ai/platform/platform-vs-oss) |
| CD-12 | New providers for an existing capability category require zero core changes. Core never switches on provider identity, and provider IDs are open strings. | 06 §Capability Category Extensibility |
| CD-13 | Prohibitions: no runtime "define your own extension point" escape hatch; no config-driven (YAML/JSON) tool generation; no legacy Temporal `cronSchedule`; no in-memory `SimpleVectorStore` outside dev/test. | 06 §Capability Category Extensibility (Non-Goals); 02 §Pull-Based Worker Polling; 05 §Database-Agnostic RAG Abstraction Layer |
| CD-14 | Startup fails on invalid configuration or registrations ("fail boot, not first run"), and the tool/capability registry freezes after boot. | 07 §"Fail Boot, Not First Run"; 07 §Post-Boot Tool Registry Immutability Gate; 06 §Strict `config.d.ts` Schema |
| CD-15 | Before first release, decide which surfaces are public and stable. Show that a representative upgrade from the first release to the next preserves workflow definitions and in-flight Temporal runs. | `docs/PLANNING.md` (post-migration revision) |
| CD-16 | The canonical capability category IDs are `scm`, `incidents`, and `scorecards`. The former labels `vcs`, `incident-management`, and `quality-scorecards` are historical names, not aliases; they must not be used as category values, category requirements, or category-prefixed capability IDs. | `docs/incoming/TOOLS_CATEGORIES.md` (Koine-to-Crew Suite mapping and category standardization) |
| CD-17 | At launch, all agent tools and external integrations are authored and executed through the platform's native tool/capability registry, driver abstractions, and Temporal Activity model (resolved SD-09). | 04 §Provider-Independent Tool IDs & Effect Classification; 04 §Recommended Tool Architecture; 02 §Temporal Execution Authority |

## 3. Proposed Launch Scope - Capability Map by Subsystem

Unless something is listed in §4 (Deferred) or §5 (Undecided), every capability outlined in discovery is a **launch candidate** (`Scope: Launch`, `Scope Basis: Proposed`). This section groups the main capability clusters so each SUBSYSTEM pass has a starting frame. It is not exhaustive. The Source Coverage Table in each requirements file is the authoritative mapping.

### 3.1 Subsystem 01 - Workflow Authoring & Graph Definition SDK

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-04, CD-05, CD-13, CD-16 (typed fluent builder → serializable IR; determinism invariants in authored code; standardized category IDs) |
| Explicit Deferrals | None stated in discovery. |

**Proposed Launch**

- **3.1.PL-01 Core builder primitives: `.addStep`, `.addChoice`, `.repeatUntil` (explicit exit predicates), `.addParallelForEach`, `.requireApproval`, `.waitForSignal`, `.checkpoint`, `.setTerminalOutcome`, `.compile` with static Depth-First Search topology validation.** Router and predicate placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). `.compile` output split (manifest vs. handlers): see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.1.PL-02 Deterministic code nodes as first-class primitives.** Execution placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.1.PL-03 Sub-agent / child-workflow delegation primitives.**

- **3.1.PL-04 Zod input/state schemas with end-to-end type propagation (`z.any()` banned).**

- **3.1.PL-05 Immutable revision identity on agent and workflow definitions.**

- **3.1.PL-06 `AgentDefinition` provider restrictions, logical `modelRef` / tier slots, data-sensitivity routing.** Tenant context for routing: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.1.PL-07 Declarative guardrail configuration (`.configureFinOps`, `.configureThrottling`, `.configureResilience`, `.configureStorage`, `.configureCompliance`).** `.configureResilience` semantics: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.1.PL-08 Declarative schedules and triggers.**

- **3.1.PL-09 `AgentContext` (`ctx.*`) facade.**

- **3.1.PL-10 Isolated test harness (`createTestHarness`) with trajectory record / replay.**

- **3.1.PL-11 Capability-pack contract (`defineAgentCapabilityPack`).**

**Unresolved**

- **3.1.UR-01 `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight state migrations (SD-15).**

- **3.1.UR-02 Goal-reconciliation opt-in mode: the `GoalRevision` contract, approval provenance, and the authoring surface for opting a workflow into reconciliation (SD-06; see §5.1).**

- **3.1.UR-03 GitOps skill bundles and agent-authored skill PRs (SD-18).**

- **3.1.UR-04 Type guarantees at branch joins (BD-03 ).**

- **3.1.UR-05 Whether `ctx.*` primitives stay a separate facade or become governed capabilities (OWN-07; 04 §Reconciling `AgentContext` Primitives into Governed Capabilities).**

- **3.1.UR-06 `.addInterceptor` / `.extend` vs. the tracing-hook ban (CF-04).** See [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

### 3.2 Subsystem 02 - Durable Execution & Orchestration Engine

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-04, CD-08. **Resolved worker topology (SD-02):** dedicated out-of-process Temporal worker pools connect only to an external Temporal cluster; the Backstage backend is a Temporal client and never executes workflows or Activities. Temporal Schedules for user and workflow runs, with no second fleet scheduler (02 §Single-Scheduler Discipline; reconciled with 06 §Schedule Management & Static Control-Plane Housekeeping Split). |
| Explicit Deferrals | None stated. |

**Proposed Launch**

- **3.2.PL-01 Generic graph interpreter workflow with per-node Activity decomposition.** Determinism boundary: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). Worker placement and version routing: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-02 Single-turn LLM stepping (`maxSteps: 1`).**

- **3.2.PL-03 Durable HITL suspension with TTL and approve / reject / modify signals.**

- **3.2.PL-04 Durable external wait (`awaitOperation`, callbacks).**

- **3.2.PL-05 Steering, abort, and cancel signals with cooperative cancellation.**

- **3.2.PL-06 Child workflows with depth caps and budget roll-up.**

- **3.2.PL-07 `continueAsNew` compaction and history-size protection.**

- **3.2.PL-08 Replay-safe versioning (`patched` / `getVersion`) and state upcasting.** Version-marker and upcaster placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.2.PL-09 Error taxonomy split between retryable Activity failures and non-retryable tool errors (`AuthenticationRequiredError`, `context_length_exceeded`).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.2.PL-10 Idempotency keys and saga compensation.** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.2.PL-11 Payload codec encryption and claim-check payloads.**

- **3.2.PL-12 Temporal as execution authority, with SQL run projections reconcilable from history.**

- **3.2.PL-13 Worker graceful shutdown and abandoned-run recovery.** Drain and version retirement by topology: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-14 Replay testing in CI. Durable spend ledger and budget exhaustion.**

- **3.2.PL-15 Trace-context propagation across Temporal boundaries.**

- **3.2.PL-16 Tenant admission quotas and per-task-queue capacity limits (P6, P16).** Task-queue taxonomy and capacity placement: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-17 Durable `reauth_required` pause that resumes only after verified re-consent, with no fallback to broader credentials (P14).** Access-loss classification and verified resume: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.2.PL-18 Explicit schedule overlap, timezone and jitter, bounded catch-up, and pause-on-failure policies (P17).**

**Unresolved**

- **3.2.UR-01 Checkpoint authority vs. `CheckpointStore` (CF-11 / BD-02).** The worker-topology portion of this capability ID is resolved by SD-02: dedicated out-of-process workers and an external Temporal service in every environment (see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)). The ID is retained for the unresolved checkpoint-authority half.

- **3.2.UR-02 Hybrid cloud / local routing and local-node heartbeat failover (SD-10).**

- **3.2.UR-03 Voice-to-Temporal barge-in bridging (SD-05).**

- **3.2.UR-04 Goal-reconciliation outer loop: admission gate on the approved digest, full-vector re-observation, stuck detection, and the honest stop taxonomy (SD-06; see §5.1). The other P0–P17 items are general capabilities mapped in §5.1.**

- **3.2.UR-05 Cross-team sibling workflow collision detection, alert aggregator / quiet-hours workflows, and monthly knowledge-promotion consolidation (SD-17, SD-22).**

### 3.3 Subsystem 03 - Agent Reasoning & Inference Runtime

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-06. |
| Explicit Deferrals | None stated. |

**Proposed Launch**

- **3.3.PL-01 `ModelExecutor` single-step contract over the AI SDK provider registry.**

- **3.3.PL-02 Logical model tiers with failover.**

- **3.3.PL-03 Per-node token usage emission and run budget enforcement.**

- **3.3.PL-04 Rate-card metering with mid-stream budget cutoff.**

- **3.3.PL-05 Egress redaction gate before provider calls.**

- **3.3.PL-06 Prompt assembly with per-turn deterministic reassembly, cache-boundary architecture, and token-budgeted slots.**

- **3.3.PL-07 Safe context compaction with schema-enforced summaries and emergency truncation fallback.**

- **3.3.PL-08 Loop, stall, and thrashing detection with programmable stop hooks.**

- **3.3.PL-09 Evidence-backed completion gate.**

- **3.3.PL-10 Indirect prompt-injection containment (provenance wrapping, quarantine).**

- **3.3.PL-11 Tool-schema sanitization per provider.**

- **3.3.PL-12 Malformed-JSON repair.**

- **3.3.PL-13 `ask_clarification` / `ask_questions`.**

- **3.3.PL-14 In-context checklist state.**

- **3.3.PL-15 Sub-agent clean context windows.**

- **3.3.PL-16 Typed stream-part mapping.**

- **3.3.PL-17 `AbortSignal` threading.**

- **3.3.PL-18 Fault-injection seams.**

- **3.3.PL-19 Gateway readiness ping.**

- **3.3.PL-20 Live progress reported as operational milestones, never raw chain-of-thought (P8).**

**Unresolved**

- **3.3.UR-01 Reversible vs. irreversible PII tokenization (CF-02).**

- **3.3.UR-02 Distributed vs. local breakers (CF-03).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.3.UR-03 Voice input pipeline and voice output mode (SD-05).**

- **3.3.UR-04.1 Hybrid `local-private` tier (SD-10).**

- **3.3.UR-04.2 Sovereign / ZDR routing depth (SD-14).**

- **3.3.UR-05 Read-only diagnostic meta-agent `/ troubleshoot` (SD-22).**

- **3.3.UR-06.1 Speculative follow-ups (SD-22).**

- **3.3.UR-06.2 `#`/`@` mention expansion (SD-22).**

- **3.3.UR-06 Pre-loop intent routing (SD-22).**

- **3.3.UR-07 Framework-agnostic core ports-and-adapters boundary (BD-08).** See [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

### 3.4 Subsystem 04 - Tool & Capability Registry

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-12, CD-13, CD-14, CD-16, CD-17. |
| Explicit Deferrals | Option D standalone Driver Gateway service (04 §Recommended Tool Architecture: "Future Deployment Topology"). **Constraint:** the gateway must stay separable. WASM sandbox tier, conditional on confirmation (SD-11; 04 §Open Architectural Decisions #5). MCP support in both directions (DF-05; resolved SD-09), covering `3.4.PL-14` and `3.4.UR-09`. |

**Proposed Launch**

- **3.4.PL-01 Immutable capability catalog with single-source `CapabilityDescriptor` (effect, mode, slot provenance, standing, idempotency, cache, dataClass, approval, `trustTier`).**

- **3.4.PL-02 `CapabilityGateway` as the uniform dispatch point (`ctx.tools.invoke`) with allow-lists, tenant / RBAC enforcement, rate-limit normalization, output projection and redaction, and `ArtifactSink` offload.** Tenant and run-binding checks before credential use: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.4.PL-03 Drivers with zero network imports, plus a central `HttpConnector` with SSRF (Server-Side Request Forgery) guard and a `NativeAdapter` escape hatch.**

- **3.4.PL-04 Requirement algebra and preflight matrix.**

- **3.4.PL-05 Risk-tiered approval policies with dry-run previews.**

- **3.4.PL-06 Two-phase `stage`/`commit`/`compensate` contracts.**

- **3.4.PL-07 Write idempotency keys, with external-outcome reconciliation before retrying uncertain side effects (P4).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.4.PL-08 Token Broker (OBO, standing modes, no privilege-escalation fallback, post-pause re-minting, account-pinned reconnection).** Broker contract and custody options: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.4.PL-09 Kill switches at the top of the policy cascade.**

- **3.4.PL-10 Backstage extension points for drivers.**

- **3.4.PL-11 Contract test suite per category.**

- **3.4.PL-12 Catalog graph hydration.**

- **3.4.PL-13 AI SDK `tool()` projection.**

**Explicitly Deferred**

- **3.4.PL-14 MCP server integration with digest pinning (DF-05; resolved SD-09).** External MCP servers are not consumed as launch tool providers.

- **3.4.UR-09 Custom write-capability MCP server authoring (DF-05; resolved SD-09).** The ID is retained for traceability although SD-09 no longer blocks this capability's launch disposition; platform workflows, agents, and capability registries are not exposed as an MCP server at launch.

**Unresolved**

- **3.4.UR-01 Side-effect taxonomy (CF-09).**

- **3.4.UR-02 Canonical category list and which categories ship drivers (CF-10, SD-07).**

- **3.4.UR-03 Token Broker day-one providers and refresh-token storage (SD-08, CF-05).** Custody options and CF-05 reconciliation: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.4.UR-04 Multi-instance provider binding and per-user selection (04 §Open Architectural Decisions #2).**

- **3.4.UR-05.1 Approval-policy authority (CF-13 / SD-13).**

- **3.4.UR-05.2 `regulated` data-class caching rule (04 §Open Architectural Decisions #4).**

- **3.4.UR-06 Browser automation, local companion capabilities, and workstation consent (SD-10).**

- **3.4.UR-07 Sandboxed container/microVM execution depth (SD-11), including isolated candidate workspaces and reproducible execution-environment profiles (P4, P9).**

- **3.4.UR-08 Predicate provider contract, grader protection, and publication separation for goal reconciliation (SD-06; see §5.1).**

- **3.4.UR-10 Embedding-guided virtual tool clustering (SD-22).**

### 3.5 Subsystem 05 - Context, Memory & Knowledge Retrieval

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-11. PostgreSQL is the system of record for `RunStore`, `ArtifactSink`, `AuditLogSink`, and the FinOps ledger (05 §Decoupled Runtime Persistence Contracts; 05 §Persistence Split). `coreServices.cache` is a best-effort ephemeral cache, never a system of record (05 §Backstage CacheService Backing Store). |
| Explicit Deferrals | Mem0 Platform-only capabilities beyond the shared API contract (DF-04); the managed API mode itself is not deferred or excluded. |


**Proposed Launch**

- **3.5.PL-01 Persistence contracts: `SessionStore`, `RunStore`, `CheckpointStore`, `ArtifactSink`, `AuditLogSink`, with a pluggable `StateSerializer`.**

- **3.5.PL-02 Append-only session / step transcript with schema versioning and forward upcasters.**

- **3.5.PL-03 Ephemeral run artifact spillover with windowed reads.**

- **3.5.PL-04 Collection-level separation of memory and RAG.**

- **3.5.PL-05 Stateless RAG over Catalog and TechDocs through Backstage Search, with hybrid retrieval.**

- **3.5.PL-06 Deterministic pre-loop entity / TechDocs hydration.**

- **3.5.PL-07 Tenant / principal-scoped memory with poisoning write-gates.** Source of tenant/principal scope keys: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.5.PL-08 User memory CRUD and right-to-forget erasure.**

- **3.5.PL-09 Retention sweepers and TTL.**

- **3.5.PL-10 Pre-persistence redaction gate.**

- **3.5.PL-11 First-class durable `Session` entity linking runs, transcripts, approvals, and artifacts (P7).**

- **3.5.PL-12 Versioned session compaction checkpoints, separate from Mem0 and `continueAsNew` (P15).**

- **3.5.UR-01 Governed cross-run long-term memory powered by Mem0 at launch (resolved SD-03).** Mem0 is a core platform dependency alongside short-term session/checkpoint state and stateless RAG. This ID is retained for traceability although SD-03 no longer blocks the capability.

**Unresolved**

- **3.5.UR-02 Vector backend(s) (CF-06).**

- **3.5.UR-03 Memory taxonomy (CF-07).**

- **3.5.UR-04 Redis vs. SQL for `SessionStore` / `CheckpointStore` (BD-02).**

- **3.5.UR-05.1 Three-stage organizational knowledge promotion (SD-17).**

- **3.5.UR-05.2 Self-healing memory loop (SD-17).**

- **3.5.UR-05.3 Learning user defaults from clarifications (SD-17).**

- **3.5.UR-06 Asynchronous AST Indexing / Code-Graph Weaver (SD-17).**

### 3.6 Subsystem 06 - Backstage Control Plane & Surface Layer

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-03, CD-07, CD-09, CD-12, CD-14. A thin control plane with `@temporalio/client` only for workflow operations, plus cross-process event streaming, that returns `202 Accepted` and never executes workflows or Activities (06 §Lightweight Backstage `@temporalio/client` Gateway; resolved SD-02). The agent host owns sessions independently of UI clients (06 §Transport-Agnostic Client / Agent Host Architecture). |
| Explicit Deferrals | None stated. |

**Proposed Launch**

- **3.6.PL-01 Launch Run lifecycle APIs: start, cancel / stop, steer, signal, resume, rollback step.** Control-plane dispatch boundary: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.6.PL-02 Authenticated SSE run stream with anti-IDOR checks, `Last-Event-ID` resume, and structured error events.**

- **3.6.PL-03 HITL approval surfaces with separation of duties and idempotent single-responder resolution.**

- **3.6.PL-04 Clarification card and resume endpoint.**

- **3.6.PL-05 Run inspector and DAG visualizer (core).**

- **3.6.PL-06 Schedule management UI / API bound to approved definitions, with run history, overlap and catch-up policy, skipped / recovered occurrences, and per-tenant schedule quotas (P11, P17).**

- **3.6.PL-07 Capability preflight and connection-settings (OAuth consent / callback) UI with CSRF binding.** Callback binding and consent hand-off to the broker: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.6.PL-08 "Manage My Memory" UI / API for the launch Mem0 memory capability (SD-03 resolved).**

- **3.6.PL-09.1 Operator fleet health and background-jobs dashboard.** Fleet-health data sources: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.6.PL-09.2 Admin kill switch and break-glass endpoints**

- **3.6.PL-10 Usage / cost read API.**

- **3.6.PL-11 Typed `config.d.ts` for redaction, retention, pricing, and provider-policy overrides.**

- **3.6.PL-12 `AuditLogSink` and `runtimeStoreExtensionPoint` extension points.** Port placement: see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

- **3.6.PL-13 `@backstage/errors` mapping.**

- **3.6.PL-14 Frontend `ErrorApi` discipline.**

- **3.6.PL-15 UI Markdown exfiltration hardening.**

- **3.6.PL-16 Trace deep-links.**

- **3.6.PL-17 Catalog / TechDocs re-index hooks.**

- **3.6.PL-18 Webhook / event trigger ingress with provenance gatekeeping.**

- **3.6.PL-19 Session list, history, reopen, and follow-up-run APIs, re-checking authorization on every action and surface handoff (P7).**

- **3.6.PL-20 Mid-run re-consent flow for runs paused in `reauth_required` (P14).** Re-consent verification semantics: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.6.UR-07 Pluggable model provider registry and administrative-boundary routing overrides.** Tenancy is resolved by [ADR-001](../adr/ADR-001-single-organization-tenancy.md); tenant reference and server-side resolution follow [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). The `3.6.UR-07` ID is retained for traceability although SD-01 no longer blocks this capability.

**Unresolved**

- **3.6.UR-01 Stream wire protocol (CF-08 / BD-06).**

- **3.6.UR-02 Non-Backstage channels (Slack, CLI, CI webhook clients, email) (SD-04).**

- **3.6.UR-03 Voice ingress (SD-05).**

- **3.6.UR-04 Advanced visualizer widgets: comparative simulation lanes, billing tracker, quota monitor, upgrade banner, emergency triage banner, etc. (SD-16).**

- **3.6.UR-05 Staged agent release rollouts and operator feedback API (SD-21).**

- **3.6.UR-06 Mention autocomplete, follow-up chips, context collector (SD-22).**

- **3.6.UR-08 Goal review and approval UI, and the reconciliation iteration timeline (SD-06; see §5.1).**

### 3.7 Cross-Cutting 07 - NFRs, Security, Observability & Testing

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-08, CD-09, CD-10, CD-14. |
| Explicit Deferrals | Reversible re-identification vaults are prohibited by 07 §Irreversible Egress Redaction (pending CF-02). |

**Proposed Launch**

- **3.7.PL-01 Canonical `ErrorCode` taxonomy and client-facing error sanitization.**

- **3.7.PL-02 Structured key-value logging.**

- **3.7.PL-03 OTel span conventions, including GenAI span trees.**

- **3.7.PL-04 Configurable redaction policy and credential scanning.**

- **3.7.PL-05 Append-only `AuditLogSink` standard covering HITL decisions, authorization decisions, credential usage, and capability invocations.**

- **3.7.PL-06 Anti-IDOR resource-scoped access.** Tenant-first resource check (identity half): see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.7.PL-07 Separation of duties.**

- **3.7.PL-08 Token usage and query-time cost computation.**

- **3.7.PL-09 Per-run multi-dimensional budgets and runaway-loop kill switch, recording unknown provider usage as unknown, never zero (P4).**

- **3.7.PL-10 Run projections correlated with traces and metrics (P5).**

- **3.7.PL-11 Worker-fleet and task-queue health metrics and alerts (P16).** Topology dimensions: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.7.PL-12 Environment-driven credentials.** CF-05 reconciliation proposal: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.7.PL-13 Field-level checkpoint encryption.**

- **3.7.PL-14 Outbound-only worker perimeter.**

- **3.7.PL-15 Deterministic test fixtures, byte-identical replay, boundary fault-injection standard, secret-leak assertions in harnesses, and driver contract tests.** Replay and retry fault-injection checks: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.7.PL-16 Offline CI evaluation with trajectory replay and golden datasets.**

- **3.7.PL-17 Data-retention purge standard. Architecture lint gates (core package boundary, driver network imports).** Core-boundary lint gates: see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

**Unresolved**

- **3.7.UR-01 Compliance regimes claimed at launch (SOC-2 / HIPAA / FINRA), WORM archival, DSSE attestation, PITR / DR drills, cryptographic per-tenant isolation (SD-14).**

- **3.7.UR-02 Langfuse as a launch dependency (SD-12).** Integration path (not launch role): see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

- **3.7.UR-03 Online production evals and developer-trust KPIs (SD-20).**

- **3.7.UR-04 Four-stage model rollout protocol (SD-21).**

- **3.7.UR-05 Tool-poisoning semantic CI audit and agent-authored skill PR gates (SD-18).**

- **3.7.UR-06 Reconciliation acceptance-test matrix and pre-scale comparative evaluation gate (SD-06, SD-20; see §5.1).**

## 4. Explicit Deferrals (`DF-xx`)

Only items recorded here may carry `Scope: Deferred`. Each still constrains architecture where noted.

| ID | Deferred Item | Source | Architectural Constraint at Launch |
| :-- | :-- | :-- | :-- |
| DF-01 | LangGraph compatibility, integration, or dependency relationship | Kickoff Project Direction | Explicitly out of scope, not deferred for later. LangGraph was used only in V1; that is historical context, not a technical relationship to preserve. No LangGraph APIs, data formats, workflow definitions, or adapters carry forward. Platform-owned agent runtime uses the Vercel AI SDK (CD-06). |
| DF-02 | Option D standalone Driver Gateway service (extracted gateway, MCP facade, network-isolated OBO) | 04 §Recommended Tool Architecture | The gateway must be extractable without rewriting drivers or workflows. The optional MCP facade is post-launch and additionally governed by DF-05. |
| DF-03 | *(Proposed, pending SD-11)* WASM `prepare`/`fill` sandbox tier for untrusted third-party drivers | 04 §Open Architectural Decisions #5 | Driver contract must not preclude a later sandboxed tier. |
| DF-04 | Mem0 Platform-only capabilities beyond the shared memory operations (for example Graph Memory, Dream, Memory Decay, Temporal Reasoning, and product-specific dashboard or event surfaces) | 05 §Mem0 API Modes, Shared Contract & Platform-Only Capabilities | Optional extensions; the managed Platform API and self-hosted OSS API are both supported modes under CD-11. |
| DF-05 | Model Context Protocol (MCP) support in both directions: consuming external MCP servers as tool providers and exposing platform workflows, agents, tool registries, or capabilities as an MCP server (resolved SD-09; covers `3.4.PL-14` and `3.4.UR-09`) | 04 §External MCP Server Integration; 04 §MCP as a Standardized Capability Protocol vs. Bespoke Drivers; 04 §Authoring & Composing Custom Write-Capability MCP Servers | All launch tools and external integrations use the platform-native tool/capability registry, driver abstractions, and Temporal Activity model (CD-17). MCP material in discovery is retained only as post-launch design exploration and does not create launch requirements. |

## 5. Scope Decisions (`SD-xx`)

Requirements that depend on open decisions are marked `Scope: Undecided` and link the `SD-##`. Items marked **Blocking** must be decided before the named SUBSYSTEM pass can draft stable requirements. Resolved decisions remain recorded here with their governing ADR or RFC where one exists.

### Resolved — SD-01: Tenancy Model

- **Status:** **Resolved → [ADR-001](../adr/ADR-001-single-organization-tenancy.md)** (2026-11-30). The all-subsystem blocker is closed.
- **Decision:** A single Backstage installation represents a **single organization by default**. `tenantId` remains a **non-empty, opaque, required string** representing an administrative isolation boundary within that deployment. Standard installations use `"default"`; enterprise configurations may map it to a business unit, subsidiary, or regulated-domain namespace.
- **Identity contract:** [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) resolves `tenantId` strictly server-side through the Backstage backend auth/context resolver, using verified user entity claims, group membership, or Catalog namespace mapping. Raw client headers never establish tenancy.
- **Subsystem guarantees:** PostgreSQL/Mem0 queries, state, and vector namespaces enforce `tenantId` through RLS or composite partition keys. Token Broker KMS contexts, DEKs, and OAuth/PAT connection IDs are scoped to `(tenantId, principalId)`. Temporal propagates `tenantId` as an indexed search attribute and derived context header for admission quotas, rate limiting, and provider/driver routing overrides.
- **Rejected alternatives:** Multiple organizations per installation are rejected because core Backstage plugins lack cross-organization isolation and separate-IdP webhook/token demultiplexing is brittle. SaaS-hosted multi-tenancy is rejected because onboarding, billing, and multi-tenant control planes would create a standalone SaaS product and add heavy first-release risk.
- **Explicit non-goal:** Multi-organization SaaS hosting and multiple mutually untrusted organizations with separate IdPs inside one Backstage instance are out of scope.

### Resolved — SD-02: Worker Topology at Launch

- **Status:** **Resolved** (2026-11-30). The subsystem 02 blocker is closed, and **CF-01** is reconciled in favor of dedicated workers only. This product-scope decision is recorded directly here; no ADR is created for SD-02.
- **Decision:** At launch, the platform supports **dedicated out-of-process Temporal worker pools connecting to an external Temporal cluster only**. All workflow and Activity execution runs in those worker pools. The Backstage backend plugin operates strictly as a Temporal **client**, starting, signaling, querying, and otherwise controlling workflows through Temporal and streaming run events; it never hosts a worker or executes workflow or Activity code.
- **Local development parity:** Local development uses the existing Docker Compose stack to run the standard Temporal container alongside the other infrastructure dependencies, with dedicated worker processes connecting to that external service. Local development uses the same client/control-plane/worker separation as production.
- **Architecture contract:** [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) defines the dedicated-worker process boundary, artifact distribution, version routing, context hydration, lifecycle, and observability contracts. It contains no embedded or co-located fallback path.
- **Explicit non-goal:** Embedded Temporal mode—bundling a lightweight, single-process, SQLite-backed Temporal server inside or alongside the Backstage runtime for local development or low-volume production—is explicitly out of scope. Co-locating a Temporal worker inside the Backstage backend is also out of scope in every environment. The standard Temporal container in Docker Compose is an external service, not embedded mode.

### Resolved — SD-03: Long-Term Memory (Mem0) at Launch

- **Status:** **Resolved** (2026-11-30). The subsystem 05 launch-scope blocker is closed. This product-scope decision is recorded directly here; no ADR is created for SD-03.
- **Decision:** Mem0 is a **core platform dependency at launch**. The platform ships governed cross-run long-term memory powered by Mem0 alongside short-term session/checkpoint state and stateless RAG. These are complementary launch capabilities, not alternative memory modes.
- **Tenancy and governance:** Under [ADR-001](../adr/ADR-001-single-organization-tenancy.md) and [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md), every Mem0 memory namespace, vector partition, and retrieval/extraction operation must enforce the verified `tenantId` and applicable `principalId` / scope boundaries. Long-term memories are strictly isolated per administrative tenant; unscoped or cross-boundary access is denied.
- **Architecture contract:** The upcoming BD-02 `state-and-memory-lifecycle` RFC will specify the Mem0 integration, state/vector lifecycle, and backend placement contracts. Vector-backend selection under CF-06 remains an architectural decision and does not reopen the Mem0 launch decision.
- **Explicit non-goal:** A stripped-down launch mode without Mem0—session memory plus stateless RAG only—is explicitly out of scope.

### Resolved — SD-09: MCP at Launch

- **Status:** **Resolved → DF-05** (2026-11-30). The subsystem 04 and 07 MCP scope question is closed. This product-scope decision is recorded directly here; no ADR is created for SD-09.
- **Decision:** Model Context Protocol (MCP) support is **excluded at launch in both directions**. The platform neither consumes external MCP servers as tool providers nor exposes its own workflows, agents, tool registries, or capabilities as an MCP server.
- **Canonical tooling scope:** At launch, all agent tools and external integrations are authored and executed through the platform's native tool/capability registry, driver abstractions, and Temporal Activity model (CD-17). `CapabilityGateway` remains the governed dispatch point for those native capabilities.
- **Explicit non-goals:**
  - Consuming external MCP servers (local/stdio or remote/SSE/HTTP) as tool providers.
  - Exposing platform workflows, agents, tool registries, or capabilities as an MCP server, for either read or write capability.
- **Traceability:** `3.4.PL-14` (MCP server integration with digest pinning) and `3.4.UR-09` (custom write-capability MCP server authoring) are retained as stable capability IDs and deferred by DF-05. MCP discovery material is post-launch design exploration, not an open launch question or launch requirement.

### Unresolved Scope Decisions

| ID | Decision | Affects | Blocking? |
| :-- | :-- | :-- | :-- |
| SD-04 | **Interaction channels at launch.** Backstage UI only, or also Slack, CLI, CI webhook clients, and email. | 06, 07, 04 | Blocking (06) |
| SD-05 | **Voice** (STT ingress, barge-in, voice output mode). | 02, 03, 06, 07 | No (likely isolated) |
| SD-06 | **Goal-reconciliation mode.** Whether launch includes the opt-in, predicate-driven reconciliation controller (approved goal contract, independent predicate verification, bounded outer repair loop, honest stop reasons, publication separate from verification), and if so, its first slice and scale gate. Scope is limited to the reconciliation-specific items in §5.1; the general P3–P17 capabilities from the same gap analysis are scoped by their subsystems and other `SD-xx` entries. | 01, 02, 03, 04, 06, 07 | **Blocking** (01, 02) |
| SD-07 | **Launch integrations and test fixtures.** Which of the default driver candidates and base intents in 04 §Default Driver Candidates & Base Intent Catalog ship, and what minimal non-production test-agent or workflow fixtures are needed to validate the Platform. Production Crew Suite agents belong to a separate project and are out of scope. Candidate defaults alone do not set launch scope. | 04, 06, release readiness | **Blocking** for release readiness; non-blocking for contract passes |
| SD-08 | **Token Broker day-one scope.** Providers that need `user` standing, and approval of KMS-encrypted server-side refresh-token storage. Custody options: [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). | 04, 07 | Blocking (04) |
| SD-10 | **Local and browser execution.** Browser automation capabilities, local companion / workstation capabilities, hybrid cloud/local task queues, and `local-private` model tier. | 02, 03, 04, 07 | No |
| SD-11 | **Sandbox tier at launch.** Ephemeral container / microVM sandbox for untrusted execution; whether third-party drivers are ever supported (triggers the WASM tier). | 02, 04, 07 | Blocking (04) |
| SD-12 | **Langfuse.** Required launch dependency, optional OTel exporter target, or deferred. | 03, 07 | No |
| SD-13 | **Approval-policy authority.** Backstage Permission Policy, `AgentDefinition` manifests, or an external engine (OPA / Cedar / OpenFGA). See CF-13. | 04, 06, 07 | Blocking (04) |
| SD-14 | **Compliance posture at launch.** Which regimes (SOC-2, HIPAA, FINRA) are launch claims vs. designed-for. Also the scope of `regulated` data class, WORM archival, DSSE attestation, PITR/DR drills, and BYOK. | 05, 07, 04 | Blocking (07) |
| SD-15 | **Advanced builder primitives:** `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight migrations. | 01, 02, 06 | No |
| SD-16 | **Visualizer depth.** Which run-inspector and DAG widgets ship (06 §Dynamic Branch Highlighting through §Emergency Triage Alert Banner). | 06 | No |
| SD-17 | **Advanced memory.** Organizational knowledge promotion, self-healing memory, consolidation workflows, AST / code-graph indexing, learned user defaults. | 05, 02 | No (SD-03 is resolved; these advanced features remain separate scope decisions) |
| SD-18 | **Skills supply chain.** GitOps skill bundles, agent-authored skill PRs, third-party capability-pack distribution, tool-poisoning CI audit. | 01, 04, 07 | No |
| SD-19 | **Public stable surface.** Which SDK / IR (workflow intermediate representation) / API surfaces are semver-stable at first release, and the upgrade-evidence bar (CD-15). | 01, 02, 06 | Blocking for release readiness |
| SD-20 | **Evaluations.** Offline CI evals only, or also online production evals, continuous eval loop, and trust KPIs. | 03, 07 | No |
| SD-21 | **Release and rollout governance.** Staged agent rollouts and rollback, the four-stage model migration protocol, consecutive-failure auto-rollback. | 02, 06, 07 | No |
| SD-22 | **UX accelerators.** Speculative follow-ups, mention autocomplete, context collector, `/troubleshoot` meta-agent, intent routing, virtual tool clustering, alert aggregation / quiet hours. | 03, 04, 06 | No |

**SD-06 Breakdown - Goal Reconciliation and the P0–P17 Gap Analysis**

Two incoming notes feed SD-06, and they cover different ground:

- `AGENT_RECONCILIATION_CONTROLLER_KAZI.md` analyzes Kazi, an external outer-loop reconciliation controller. It recommends adding a narrow goal-reconciliation capability inside the platform, not reproducing Kazi.
- `PLATFORM_MISSING_FEATURES.md` is a gap analysis of the V1 rough-in, numbered P0–P17. Only P0–P2, plus the reconciliation-specific parts of P3–P5, describe the reconciliation controller. The other items are general platform capabilities that ordinary workflows need whether or not reconciliation ships.

SD-06 therefore decides only the reconciliation-specific work below. The general items are mapped to the subsystem lists and other `SD-xx` entries that own their scope.

**Decisions SD-06 must settle**

1. **Ship or not.** Does the first release include the opt-in reconciliation mode, or only standard authored workflows?
2. **First slice, if shipped.** The Kazi analysis recommends starting narrow: one class of repository change with independently executable checks; a human-authored or reviewed contract; one serial goal workflow with a single test/command verifier; and a verified candidate patch as the result, with no automatic merge or deployment. Remote/live predicates, governed publication, parallel goals, and resource leases would follow only when needed.
3. **Scale gate.** Must broad use or automated publication first pass a preregistered comparison against the direct-agent path? Kazi's own small evaluation showed no cost or acceptance advantage, and one converged candidate failed independent review. `converged` means the declared checks passed; it does not prove correctness.

If SD-06 is still undecided during passes 01 and 02, those passes must not preclude it: reconciliation is an opt-in wrapper over ordinary workflows, not a separate engine (01 §Opt-In Goal Reconciliation Mode Over Fluent Workflows).

**Reconciliation-specific work (scope follows SD-06)**

| # | Actionable item | Owner | Source |
| :-- | :-- | :-- | :-- |
| 1 | **Goal contract.** Runtime-validated `GoalRevision` with target and edit scope, a non-empty set of uniquely identified acceptance and guard predicates, and explicit budgets. It has a canonical digest; any material change creates a new revision. | 01 | 01 §Goal Reconciliation Contracts & Predicate Vectors; 01 §Runtime-Validated Goal Contract & Canonical Revision Digests (P0) |
| 2 | **Approval and admission.** Record approver, time, and policy with the digest. The workflow verifies an approved, untampered digest at start and on resume. Model-drafted criteria are proposals until approved; prompts, memories, and workflow definitions never authorize a contract. | 06 (approval), 02 (gate), 03 (drafting) | 06 §Goal Revision Approval Provenance & Mid-Run Change Governance (P0); 02 §Reconciliation Admission Gate on Approved Contract Digest (P0); 03 §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails |
| 3 | **Predicate provider contract.** Pluggable, schema-validated providers return `pass`, `fail`, `error`, or `unknown`, with evidence bound to the candidate digest, verifier version, environment, and observation time, and stored by reference. | 04 (contract), 05 (evidence storage) | 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 04 §Independent Predicate Verifier Contract & Bound Evidence Metadata (P1); 05 §External Evidence Artifact Storage for Verification Runs (P1) |
| 4 | **Convergence rules.** Converge only when the vector is non-empty and every acceptance and guard predicate passes for the same candidate and environment. `error` and `unknown` are never success. Re-run the full vector after each repair; a changed candidate invalidates prior evidence. | 02 | 02 §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules (P1) |
| 5 | **Bounded outer loop.** Baseline, then repair dispatch with only the contract and actionable failure evidence, then re-observation, repeated within budgets. Stop as `converged`, `stuck`, `over_budget`, `error`, or `cancelled`, never on the agent's own completion claim. Separate transient observation errors, actionable failures, and terminal configuration errors. | 02 (loop), 03 (repair inputs) | 02 §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2); 02 §Durable Reconciliation Loop, Temporal Isolation & Recovery; 03 §Scoped Repair Dispatch Inputs (P2) |
| 6 | **Grader protection.** Guards and held-out checks run outside the repair agent's write access, in an isolated environment. A worktree is not a sandbox; record any degraded isolation. Depends on SD-11. | 04, 07 | 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 04 §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4); 07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4) |
| 7 | **Verification separate from publication.** Return a verified candidate plus evidence. PR, merge, or deployment is a separately authorized action using a dedicated identity; reconcile uncertain publication outcomes before retrying. | 04, 06 | 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 06 §Backstage Governance, Approval UI & Catalog Resolution |
| 8 | **Reconciliation surfaces.** Contract review and approval UI; an iteration timeline with predicate vectors, repairs, budget (including unknown usage), evidence, and stop reason; and an auditable notification on `stuck` or escalation. Present `converged` as "declared checks passed," never as accepted or landed work. | 06 | 06 §Backstage Governance, Approval UI & Catalog Resolution; 06 §Operator-Visible Iteration Timeline & Evidence Inspection Surface (P5); 06 §Post-`202 Accepted` Run Lifecycle Control Plane & Notifications (P3) |
| 9 | **Reconciliation run-projection fields.** Goal revision, phase and iteration, stop reason, candidate digest, and evidence references. | 02, 05 | 02 §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3) |
| 10 | **Acceptance-test matrix.** Tests that empty vectors cannot converge; verdicts stay distinct; guards catch regressions; repeated failures stop as `stuck`; retries and crashes neither reset budgets nor duplicate publication; changed candidates invalidate evidence; grader tampering cannot produce a pass; cross-tenant access is denied; cancellation stops child work; and agent assertions cannot pass live predicates. | 07 | 07 §Reconciliation Platform Invariants, Budgets & Comparative Evals |
| 11 | **Comparative evaluation gate.** A preregistered comparison against the direct-agent path before scaling, measuring accepted landed outcomes, false-success rate, total cost including unknown usage, elapsed and supervision time, and recovery. | 07 | 07 §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking (P5); related SD-20 |
| 12 | **Parallel goals and resource leases** with ownership, expiry, renewal, and fencing. Recommended outside the first slice. | 02 | 02 §Durable Reconciliation Loop, Temporal Isolation & Recovery |

**General capabilities from P0–P17 (not decided by SD-06)**

| Item | Lesson | Where it is scoped |
| :-- | :-- | :-- |
| P3 | Run status, approval decisions, cancellation, and resume after `202 Accepted`; anti-IDOR on every run operation; cancellation reaches child processes and remote jobs; Temporal is the execution authority. | Proposed Launch: 02, 06, 07. |
| P4 (general) | Stable operation keys and external-outcome reconciliation before retry; logical-run budget reservation and settlement; unknown usage is recorded as unknown, not zero; Temporal timeouts, heartbeats, retry classes, versioning, and `continueAsNew`. | Proposed Launch: 02, 04, 07. |
| P4 / P9 | Isolated candidate workspaces and reproducible execution-environment profiles. | Unresolved: SD-11 (04). Needed by reconciliation item 6 if SD-06 includes code-repair goals. |
| P5 (general) | Run history in the inspector; run projections correlated with traces and metrics. | Proposed Launch: 06, 07. |
| P6 | Governed, deduplicated event triggers bound to approved definitions; tenant admission and queue capacity limits; no second fleet scheduler. | Proposed Launch: 01, 02, 06; single scheduler is Confirmed Direction (§3.2). |
| P7 | Durable sessions spanning runs; list, reopen, and follow-up runs; idempotent steering; re-authorization on every action and surface handoff. | Proposed Launch: 02, 05, 06. Non-Backstage channels: SD-04. |
| P8 | Live supervision feed and intervention at durable checkpoints; operational milestones rather than raw chain-of-thought. | Proposed Launch: 02, 03, 06. |
| P10 | Bounded child runs with depth, count, and budget limits; no inherited authority. | Proposed Launch: 01, 02 (OWN-06). |
| P11 | User-managed schedules bound to approved definitions, with run history and per-tenant quotas. | Proposed Launch: 01, 06 (OWN-11). |
| P12 | Immutable revision identity; offline regression replay; online evals; staged rollout and rollback. | Proposed Launch: 01, 07. Unresolved: SD-20, SD-21. |
| P13 | Durable waits for external operations with callbacks, bounded polling, and final status verification. | Proposed Launch: 02 (see also 04 §Async External Operation Handles & Status Verification Contract (P13); 06 §Authenticated Provider Callback Ingress for Async Operations (P13)). |
| P14 | Just-in-time credential resolution; a `reauth_required` pause with verified resume; no fallback to broader credentials; separate audit facts for actor, credential standing, and approval. | Proposed Launch: 02, 04, 06 (CD-08; BD-05; [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)). Token Broker providers: SD-08. |
| P15 | Versioned session compaction checkpoints, separate from Mem0 and `continueAsNew`. | Proposed Launch: 03, 05. |
| P16 | Worker drain and rollout, queue capacity limits, fleet-health visibility, and abandoned-run recovery. | Proposed Launch: 02, 06, 07. Dedicated-worker topology resolved by SD-02; see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). |
| P17 | Explicit overlap, timezone and jitter, bounded catch-up, and pause-on-failure policies, with skipped and recovered occurrences in history. | Proposed Launch: 01, 02, 06. |

## 6. Conflicting Notes (`CF-xx`)

Each conflict must be resolved by a `RFC-###` / `ADR-###` (architectural) or an `SD-##` (scope) before dependent requirements can be `Launch`.

- **`CF-01`, worker placement (resolved by SD-02):** historical notes conflicted over running the Temporal worker inside Backstage. The launch topology is dedicated out-of-process workers only, connected to an external Temporal service; neither workers nor a Temporal server run inside Backstage.
- **`CF-02`, redaction:** a reversible PII tokenization proxy is proposed, while another note explicitly bans reversible vaults.
- **`CF-03`, failure handling:** distributed circuit breakers are proposed, while the coding standards ban them in favour of local cooldowns.
- **`CF-08`, stream format:** three competing formats for the run event stream.
- **`CF-09`, tool risk levels:** four competing ways to classify tool side effects and autonomy.
- **`CF-11`, resume state:** the notes say Temporal is the source of truth for execution, but `CheckpointStore` (optionally in Redis) also holds resumable state.

| ID | Conflict | Side A | Side B | Resolution path |
| :-- | :-- | :-- | :-- | :-- |
| CF-01 | **Worker placement (resolved)** | Historical, superseded proposal: embedded worker inside the Backstage backend for dev / low volume | Dedicated out-of-process worker pools only, connected to an external Temporal service: 02 §Standalone Temporal Worker Microservice; 02 §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only; 06 §Headless Control-Plane vs. Worker Pod Separation | **Resolved by SD-02** → BD-04; [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). No embedded worker or bundled Temporal server fallback. |
| CF-02 | **PII/PHI redaction reversibility** | Reversible session-scoped tokenization proxy in `ModelExecutor`: 03 §Reversible PII / PHI Tokenization Proxy | Explicit ban on reversible vaults: 07 §Irreversible Egress Redaction & Ban on Re-Identification Vaults | BD-09 |
| CF-03 | **Circuit breakers** | Distributed three-state breakers in Redis/PostgreSQL: 04 §Distributed Capability Circuit Breakers; 03 §Model-Agnostic Failover Router, Redis Circuit Breakers; 01 §`.configureResilience`; 02 §Temporal `RetryPolicy` Compilation & Fast-Fail Circuit Breaking | Ban on distributed breakers in favor of local cooldowns: 07 §Lightweight Local Cooldowns; 03 §Local Per-Model Cooldowns; 04 §Local Failure-Count Cooldowns | BD-10; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| CF-04 | **Lifecycle hooks vs. tracing-hook ban** | `.addInterceptor()` / `.extend()` lifecycle middleware (01); Langfuse bridge (07 §Unified Observability; §Self-Hosted Langfuse Trace Anatomy) | No custom tracing/APM hooks: 06 §No Custom APM/Tracing Extension Points; 07 §OpenTelemetry Standardization | Likely reconcilable (business middleware ≠ tracing hooks; Langfuse via OTel exporter) → BD-11 + SD-12; [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |
| CF-05 | **Secret storage** | No vendor KMS SDKs in core; environment-injected secrets: 07 §Environment-Driven Credentials Policy | KMS envelope-encrypted `CredentialStore` for OAuth tokens: 04 §`CredentialStore` Interface; 04 §Open Architectural Decisions #1 | Reconcilable via a pluggable KMS port → SD-08 + BD-05; [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |
| CF-06 | **Vector backend** | Qdrant as primary production backend via `@vectorstores/*`: 05 §Database-Agnostic RAG Abstraction Layer (source file missing) | Converged PostgreSQL + `pgvector` substrate: 05 §Converged Storage Substrate; 05 §Mem0 Integration Architecture | BD-02; Mem0 launch scope is resolved by SD-03, but vector-backend selection remains open |
| CF-07 | **Memory taxonomy** | Three-tier hierarchy: 05 §Three-Tier Memory Hierarchy; 05 §Three-Tier Scoped Memory Hierarchy | Five-type / five-tier architecture: 05 §Five-Type Memory Architecture; 05 §Mem0 Integration Architecture | 05 SUBSYSTEM pass (scope axis vs. type axis may be orthogonal) |
| CF-08 | **Run stream wire protocol** | `AgentEvent` v2 frames: 06 §SSE Asynchronous Error Propagation; 03 §Node-Level Token Usage | AI SDK UI Message Stream Protocol over Redis Streams: 06 §Frontend/Backend AI SDK Package Split. Zod `AgentStreamPart` union: 06 §Typed Discriminated-Union SSE Protocol; 03 §Mapping AI SDK 7 Stream Events | BD-06 |
| CF-09 | **Side-effect / autonomy taxonomy** | `effect: read | write | destructive` + `reversibility`: 04 §Recommended Tool Architecture; 04 §Provider-Independent Tool IDs & Effect Classification | `READ | REVERSIBLE_STAGE | DESTRUCTIVE_MUTATION`: 04 §Three-Tier Capability Side-Effect Risk Classification; 02 §Automatic Temporal Suspension on `DESTRUCTIVE_MUTATION`. Four-tier autonomy: 04 §Four-Tier Progressive Autonomy; 04 §Tiered Autonomy by Reversibility | BD-07 |
| CF-10 | **Capability category count** | 20 → 22 → 24 → 26 → 28 categories across successive 04 headings | - | CD-16 fixes the three standardized category IDs; the 04 SUBSYSTEM pass + SD-07 still resolve the total count and launch set. |
| CF-11 | **Checkpoint authority** | Temporal is execution authority; SQL is a rebuildable projection: 02 §Temporal Execution Authority (P3) | `CheckpointStore` holds resumable orchestration state, optionally in Redis with sliding TTL: 05 §Decoupled Runtime Persistence Contracts; 05 §Short-Term Checkpoint Store Schema; 02 §Append-Only Checkpoints & Resume Version Validation; 02 §Two-Tier Mutations & Reversible Saga Checkpoints | BD-02 |
| CF-12 | **Package naming** | `plugin-agent-orchestrator-common` / `agent-drivers` (01); `@ai-crew-suite/plugin-platform-node` / `plugin-kernel-backend` (01 §Stale `ONBOARDING.md`); `core-node` / `core-backend` (06); `@internal/agent-core` (03, 07); `@ai-crew-suite/temporal-worker` (02) | `.ai-rules/prompts/general-instructions.md` describes `plugins/backend/` and `plugins/frontend/`, but the repository currently has `plugins/platform-backend/`, `plugins/platform-node/`, etc. | CD-03: requirements name contracts only. Package boundaries are decided in BD-08 and the implementation plan. |
| CF-13 | **Policy engine** | Backstage `PermissionsService` only (06, 07 §Anti-IDOR) | External OPA / Cedar / OpenFGA: 04 §Hybrid Auth Matrix; 07 §Shift-Left Policy-as-Code; 06 §Dynamic Enterprise Policy | SD-13 |
| CF-14 | **Clarification primitive naming** | `ask_clarification`: 02 §Zero-Compute Clarification Suspension; 03 §Ambiguity Containment | `ask_questions`: 02 §Mid-Turn Interactive Clarification Pause; 03 §Structured Clarification Tool | 03 SUBSYSTEM pass (treat as duplicate; choose one contract) |

Resolved during kickoff (not a conflict): Backstage `coreServices.scheduler` handles internal housekeeping, and Temporal Schedules handle user / workflow runs (06 §Schedule Management & Static Control-Plane Housekeeping Split is consistent with 02 §Single-Scheduler Discipline).

## 7. Architectural Boundary Decisions (ADR Candidates, `BD-xx`)

These boundaries change subsystem contracts. The **first** SUBSYSTEM pass that depends on a boundary creates the `RFC-###` in its own RFC block, using the suggested slug. Later passes append their dependent `REQ-###` IDs to that existing entry. **Blocks drafting** means the named pass will produce mostly `Undecided` requirements until the boundary is proposed.

| ID | Boundary | Suggested Slug | Expected First Pass | Blocks Drafting Of | Related |
| :-- | :-- | :-- | :-- | :-- | :-- |
| BD-01 | **Determinism boundary and retry semantics.** What runs in workflow code vs. Activities, and how Activity retries, idempotency keys, and tool-level `isError` results interact. Replay-safe does not mean exactly-once external writes. | `determinism-boundary` | 01 | 01, 02, 03, 04 | CD-04; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| BD-02 | **State and memory lifecycle.** Execution authority (Temporal) vs. product records and projections (PostgreSQL) vs. `CheckpointStore` / `SessionStore` (which can drive resume?) vs. long-term memory (Mem0) vs. ephemeral cache (Redis). Includes vector backend placement and the required launch Mem0 integration contract. | `state-and-memory-lifecycle` | 02 | 02, 05, 06 | CF-06, CF-11, SD-03 (resolved launch scope; remaining integration and lifecycle contract only) |
| BD-03 | **Fluent API type inference.** What `.addStep()` carries forward, and what `.addChoice()` / `.addParallelForEach()` guarantee at branch joins. Proved with compile-pass and compile-fail examples. | `fluent-api-type-inference` | 01 | 01 | - |
| BD-04 | **Control-plane / worker deployment boundary.** SD-02 fixes dedicated out-of-process workers against an external Temporal service; the remaining boundary covers the `graphIR` vs. `handlers` split, revision routing, context hydration, and lifecycle across processes. | `control-plane-worker-topology` | 02 | 02, 06 | CF-01 and SD-02 (resolved); [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) |
| BD-05 | **Identity and tenant context across Temporal.** Which principal and tenant identifiers may enter workflow args and history, how the tool boundary gets fresh, narrowly scoped authority (Token Broker / OBO), and behavior on mid-run revocation. No live Backstage credentials in history. | `identity-and-tenant-context` | 02 | 02, 04, 06, 07 | SD-08, CF-05; [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (resolved tenancy); [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |
| BD-06 | **Run event / stream protocol.** Canonical event schema, sequence cursors, persistence for replay-to-live, and the mapping to the frontend rendering protocol. | `run-event-stream-protocol` | 03 | 03, 06 | CF-08 |
| BD-07 | **Capability side-effect and autonomy taxonomy.** One classification that drives approval, checkpointing, batching, and hypothesis-branch restrictions. | `capability-effect-taxonomy` | 04 | 02, 03, 04 | CF-09 |
| BD-08 | **Framework-agnostic core boundary.** Which contracts must be free of Backstage, Temporal, and AI SDK imports (authoring SDK, reasoning core), enforced by architecture lint. | `framework-agnostic-core` | 01 | 01, 03, 06 | CF-12; 07 §Zero-Framework Core Package Boundary; [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |
| BD-09 | **Egress redaction model.** Reversible vs. irreversible, and its placement across `ModelExecutor`, `CapabilityGateway` output, SSE egress, telemetry, and persistence. | `egress-redaction-model` | 03 | 03, 04, 06 | CF-02 |
| BD-10 | **Resilience model.** Local cooldowns vs. distributed breakers vs. Temporal retry policy, for model calls and capabilities. | `resilience-and-backpressure` | 03 | 03, 04 | CF-03; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| BD-11 | **Extension and middleware model.** Builder `.extend()` / `.addInterceptor()`, Temporal interceptors, mandatory platform interceptors, and the no-custom-tracing rule. | `workflow-middleware-model` | 01 | 01, 02, 06 | CF-04; [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |

---

## 8. Unclear Ownership (`OWN-xx`)

The SUBSYSTEM pass named under **Proposed Owner** holds the canonical requirements. Other passes link to them or raise `[CONTRACT-STUB]`s.

| ID | Concern | Appears In | Proposed Owner | Rationale |
| :-- | :-- | :-- | :-- | :-- |
| OWN-01 | Checkpoints (resume state, saga baselines) | 02, 05 | 02 owns semantics; 05 owns store contracts | Pending BD-02 |
| OWN-02 | Budgets and FinOps ledger | 01 (`.configureFinOps`), 02 (spend ledger), 03 (metering), 05 (`FinOpsLedgerStore`), 06 (usage API), 07 (accounting) | 07: platform guarantee and accounting model. 03: metering at the call site. 02: run-level enforcement and settlement. 05: persistence. | Classic duplication risk |
| OWN-03 | Redaction | 02, 03, 04, 05, 06, 07 | 07: policy and guarantees. Each subsystem: its own enforcement point. | BD-09 |
| OWN-04 | HITL approvals | 01 (primitive), 02 (suspension), 04 (risk policy), 06 (UI/API), 07 (audit, SoD) | 02: approval state machine. 04: when approval is required. 06: surfaces. 07: audit and SoD. | - |
| OWN-05 | Audit (`AuditLogSink`) | 05 (store), 06 (extension point), 07 (standard) | 07: record schema and guarantees. 06: extension point. 05: default store. | - |
| OWN-06 | Sub-agents / child runs | 01, 02, 03, 04 (least-privilege cascade), 07 | 02: lifecycle and budget roll-up. 03: context isolation. 04: capability narrowing. | - |
| OWN-07 | `AgentContext` (`ctx.*`) primitives | 01 (API), 02 (execution semantics per primitive), 04 (§Reconciling `AgentContext` Primitives into Governed Capabilities) | 01: author-facing surface. 04: execution via `CapabilityGateway`. | Decide whether `ctx.catalog`, `ctx.search`, `ctx.urlReader`, etc. are capabilities. |
| OWN-08 | Skills (bundles, disclosure, `load_skill`, hydration, supply chain) | 01, 03, 04, 05, 07 | 04: skill as a governed capability artifact. 03: disclosure in the prompt. 07: supply-chain gates. | SD-18 |
| OWN-09 | Evaluations | 03, 07 | 07 | Test and eval standards are cross-cutting. |
| OWN-10 | Error taxonomy (`ErrorCode`, quota vs. throttling) | 02, 03, 06, 07 | 07: taxonomy. Others: mapping. | Retryability/disposition dimension: [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| OWN-11 | Schedules | 01 (declaration), 02 (Temporal Schedules semantics), 06 (UI/API), 07 (anti-proliferation governance) | 02 | - |
| OWN-12 | Tenant / principal propagation | 02, 04, 06, 07 | 07: guarantee. 06: ingress resolution. 02: propagation. 04: enforcement. | BD-05; [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (resolved tenancy); [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |

## 9. Release Readiness (Draft Criteria)

The first public release is ready when all of the following hold. Final evidence is gathered in the last implementation layer, but checks should start earlier.

1. Every `Scope: Launch` requirement has passing verification by its stated Method.
2. No `Scope: Undecided` requirements remain. Each has been resolved to `Launch` or `Deferred`.
3. No unresolved `RFC-###` links remain in any requirements file.
4. The promised launch workflows and integrations (SD-07) run end to end from a clean installation, including recovery after a worker restart, fail-closed authorization, HITL suspension and resumption, and cancellation.
5. V1 failure modes cited in requirement Notes have corresponding acceptance tests where they still apply.
6. The public stable surface is documented, and a representative upgrade preserves workflow definitions and in-flight runs (CD-15, SD-19).

## 10. Recommended SUBSYSTEM Pass Order

| Order | Pass | Why this position | Prerequisites |
| :-- | :-- | :-- | :-- |
| 1 | **01 Workflow Authoring SDK** (pilot) | Defines the Graph IR and authoring contracts that every other subsystem consumes. It is the smallest file (74 sections), so it is a good test of the template. Raises BD-01, BD-03, BD-08, BD-11. | SD-01 resolved by [ADR-001](../adr/ADR-001-single-organization-tenancy.md); SD-06 answered (or explicitly left `Undecided`) |
| 2 | **02 Durable Execution Engine** | Consumes the IR. Settles the determinism, state authority, dedicated-worker topology, and identity-across-Temporal boundaries before any runtime subsystem builds on them. Raises BD-02, BD-04, BD-05. | 01 drafted; SD-02 resolved (dedicated out-of-process workers and external Temporal only) |
| 3 | **07 Cross-Cutting** | Establishes canonical platform-wide guarantees (errors, audit, redaction policy, identity, secrets, telemetry, budgets, test standards) so later passes link rather than duplicate. 01 and 02 will have raised cross-cutting stubs by then for this pass to absorb. | SD-14 answered |
| 4 | **04 Tool & Capability Registry** | Defines `CapabilityGateway`, the effect taxonomy, and the Token Broker. 03 and 05 depend on these. Raises BD-07. | SD-08, SD-11, SD-13 answered |
| 5 | **03 Agent Reasoning Runtime** | Builds on the determinism boundary, capability contracts, and redaction policy. Raises BD-06, BD-09, BD-10. | 04 drafted |
| 6 | **05 Context, Memory & RAG** | Depends on the state-lifecycle boundary, prompt assembly (03), and store ownership. | SD-03 resolved (Mem0 required at launch); BD-02 proposed |
| 7 | **06 Backstage Control Plane** | Surfaces every other subsystem's contracts (run APIs, streams, approvals, memory UI, settings). Doing it last resolves the most `[CONTRACT-STUB]`s against already-drafted contracts. | SD-04 answered; BD-06 proposed |

After pass 3, run the ADR_BATCH mode once for BD-01 through BD-05 and BD-08 before passes 4-7. That way the remaining passes link to proposed ADRs instead of multiplying `RFC-###` entries. Run a final ADR_BATCH and then AUDIT after pass 7.
