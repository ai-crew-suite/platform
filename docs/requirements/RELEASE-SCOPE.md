# Release Scope - First Public Release

**Status:** Draft (KICKOFF pass, 2026-11-19). Nothing in this document is approved until the product owner signs off on the relevant item.

## 1. Overview

This document records what the first public release of AI Crew Suite must deliver, what is explicitly deferred, what is permanently out of scope, and what is still undecided.

See [00-INDEX.md](./00-INDEX.md) for scope labels, the requirement template, and ID blocks.

Citation shorthand: `01 §Heading` means `docs/discovery/01-workflow-authoring-sdk.md`, section `### Heading` (likewise `02`-`07`).

## 2. Confirmed Direction (`CD-xx`)

Each item below comes either from the kickoff Project Direction or from a constraint that discovery states repeatedly with no contrary note. Requirements that trace to these items may use `Scope Basis: Confirmed`.

| ID | Direction | Basis |
| :-- | :-- | :-- |
| CD-01 | Greenfield platform. LangGraph was used only in V1; the refactor has no LangGraph compatibility, integration, or dependency relationship. V1 notes are historical learning material only and imply no API, data, or workflow compatibility. This permanent non-goal is recorded in §9 as `OOS-01`. | Kickoff Project Direction |
| CD-02 | The first public release delivers the agreed launch scope. Internal layers are for sequencing and validation, not releases. | Kickoff Project Direction |
| CD-03 | Plugin and package layout is provisional. Requirements specify contracts and ownership, not packages. | Kickoff Project Direction; 06 §Reference Monorepo Package & Dual-Runtime Topology (self-declared non-normative) |
| CD-04 | Temporal is the durable execution engine. Workflow code is deterministic orchestration, and all non-deterministic I/O (LLM, tools, memory, DB, network) runs in Activities. | 02 §Standalone Temporal Worker Microservice & Determinism Boundary; 02 §Temporal Bridge Architecture; 01 §Stale `ONBOARDING.md` API Reconciliation (preserved invariants) |
| CD-05 | Workflows are authored with a typed fluent builder that compiles to a portable, serializable Graph IR, which a generic interpreter workflow executes. | 01 §Fluent `WorkflowBuilder` DSL; 02 §Single Generic Workflow Interpreter; 02 §Temporal Bridge: Mapping Compiled Graph IR |
| CD-06 | The Vercel AI SDK (`ai` + `@ai-sdk/*`) is the only runtime for platform-owned agent reasoning and user-facing model/message execution; there is no parallel `pi-ai` or second platform agent model / message hierarchy. This does not prohibit Mem0's internal model operations: OSS may use its configured LLM / embedder drivers, while the managed Platform API runs its own provider stack. These operations remain within Mem0's memory pipeline and are not a second platform agent runtime. | 03 §Single-Runtime Standardization; 05 §Mem0 Integration Architecture; 05 §Model Tier Separation: Reasoning LLM vs. Mem0 Extraction LLM |
| CD-07 | The control plane is the Backstage New Backend System, with mandatory `httpAuth` identity resolution, `PermissionsService` authorization, no anonymous fallback, and fail-closed denials. | 06 §Mandatory `httpAuth` Identity Resolution; 06 §Modern Backstage `PermissionsService` DI; 01 §Stale `ONBOARDING.md` (ban on `onUnauthorized: 'skip'`) |
| CD-08 | No raw secrets or live credentials in workflow state, Temporal history, checkpoints, or telemetry. Only opaque references cross the boundary. | 02 §Zero Token Persistence in History (P14); 01 §Stale `ONBOARDING.md`; 02 §Checkpoint & State-Patch Secret Rejection Guard |
| CD-09 | Tracing uses the standard OpenTelemetry SDK with W3C propagation. Core packages define no bespoke tracing or APM extension points. | 06 §No Custom APM/Tracing Extension Points; 07 §OpenTelemetry Standardization |
| CD-10 | Dependencies use permissive licenses only (no copyleft), so commercial white-label distribution stays possible. | 06 §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture |
| CD-11 | Mem0 is a core platform dependency at launch (resolved SD-03). Both self-hosted OSS and the managed Mem0 Platform API are supported backend modes, selected through validated configuration and tenant/data-class policy. Platform-only features are permanently out of scope (§9, `OOS-02`), not optional extensions, and are not implied by the shared contract. | 05 §Mem0 API Modes, Shared Contract & Platform-Only Capabilities; [Mem0 Platform vs. Open Source](https://docs.mem0.ai/platform/platform-vs-oss) |
| CD-12 | New providers for an existing capability (tool) category require zero core changes. Core never switches on provider identity, and provider IDs are open strings. | 06 §Capability Category Extensibility |
| CD-13 | Prohibitions: no runtime "define your own extension point" escape hatch; no config-driven (YAML/JSON) tool generation; no legacy Temporal `cronSchedule`; no in-memory `SimpleVectorStore` outside dev/test. | 06 §Capability Category Extensibility (Non-Goals); 02 §Pull-Based Worker Polling; 05 §Database-Agnostic RAG Abstraction Layer |
| CD-14 | Startup fails on invalid configuration or registrations ("fail boot, not first run"), and the tool/capability registry freezes after boot. | 07 §"Fail Boot, Not First Run"; 07 §Post-Boot Tool Registry Immutability Gate; 06 §Strict `config.d.ts` Schema |
| CD-15 | Before first release, decide which surfaces are public and stable. Show that a representative upgrade from the first release to the next preserves workflow definitions and in-flight Temporal runs. | `docs/PLANNING.md` (post-migration revision) |
| CD-16 | The canonical capability category IDs are `scm`, `incidents`, and `scorecards`. The former labels `vcs`, `incident-management`, and `quality-scorecards` are historical names, not aliases; they must not be used as category values, category requirements, or category-prefixed capability IDs. | `docs/incoming/TOOLS_CATEGORIES.md` (Koine-to-Crew Suite mapping and category standardization) |
| CD-17 | At launch, all agent tools and external integrations are authored and executed through the platform's native tool / capability registry, driver abstractions, and Temporal Activity model (resolved SD-09; MCP support in both directions is permanently out of scope, §9 `OOS-03`). | 04 §Provider-Independent Tool IDs & Effect Classification; 04 §Recommended Tool Architecture; 02 §Temporal Execution Authority |

## 3. Proposed Launch Scope - Capability Map by Subsystem

Unless something is listed in §4 (Deferred), §5 (Undecided), or §9 (Out of Scope / Explicit Non-Goals), every capability outlined in discovery is a **launch candidate** (`Scope: Launch`, `Scope Basis: Proposed`). This section groups the main capability clusters so each SUBSYSTEM pass has a starting frame. It is not exhaustive. The Source Coverage Table in each requirements file is the authoritative mapping.

### 3.1 Subsystem 01 - Workflow Authoring & Graph Definition SDK

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-04, CD-05, CD-13, CD-16 (typed fluent builder → serializable IR; determinism invariants in authored code; standardized category IDs) |
| Explicit Deferrals | DF-16 (policy auto-approved goal revisions and autonomous recurring operational goals), added with resolved SD-06 per [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md). |

**Proposed Launch**

- **3.1.PL-01 Core builder primitives: `.addStep`, `.addChoice`, `.repeatUntil` (explicit exit predicates), `.addParallelForEach`, `.requireApproval`, `.waitForSignal`, `.checkpoint`, `.setTerminalOutcome`, `.compile` with static Depth-First Search topology validation.** Router and predicate placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). `.compile` output split (manifest vs. handlers): see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). `.requireApproval` HITL contract (digest-bound, single-responder settlement): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.1.PL-02 Deterministic code nodes as first-class primitives.** Execution placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.1.PL-03 Sub-agent / child-workflow delegation primitives.** Monotonic child-run authority, depth, and budget narrowing (`ChildWorkflowDelegationSpec`): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.1.PL-04 Zod input/state schemas with end-to-end type propagation (`z.any()` banned).**

- **3.1.PL-05 Immutable revision identity on agent and workflow definitions.**

- **3.1.PL-06 `AgentDefinition` provider restrictions, logical `modelRef` / tier slots, data-sensitivity routing.** Tenant context for routing: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.1.PL-07 Declarative guardrail configuration (`.configureFinOps`, `.configureThrottling`, `.configureResilience`, `.configureStorage`, `.configureCompliance`).** `.configureResilience` semantics: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). `.configureFinOps` budget semantics (decimal-safe `Money`, four hard run-limit dimensions, optional warning thresholds, compiled `FinOpsBudgetConfig`): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.1.PL-08 Declarative schedules and triggers.**

- **3.1.PL-09 `AgentContext` (`ctx.*`) facade.** Governance primitives (`ctx.tools.invoke`, `ctx.permissions.authorize`, `ctx.notifications.requestAction`) as Temporal Activity stubs bridging to Backstage services: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.1.PL-10 Isolated test harness (`createTestHarness`) with trajectory record / replay.**

- **3.1.PL-11 Capability-pack contract (`defineAgentCapabilityPack`).**

- **3.1.UR-03 GitOps skill bundles and agent-authored skill PRs (resolved SD-18).** Git-managed bundles are the single source of truth with immutable pinning, SHA-256 verification, mandatory `SKILL.md` metadata, branch-and-PR agent authoring, and an inline one-line prompt escape hatch: see [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) and [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md). This ID is retained for traceability although SD-18 no longer blocks the capability.

- **3.1.UR-02 Goal-reconciliation opt-in mode at launch (resolved SD-06).** The `.withGoalReconciliation({ contract, repairEntry })` opt-in wrapper over ordinary fluent workflows with one serial repair entry, `defineGoalContract` proposal authoring, and the immutable, canonicalized, SHA-256-digested `GoalRevision` approved through the Backstage control plane before execution: see [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md); detailed scope map in §5.1. Policy auto-approved/recurring goals are deferred by `DF-16` (§4). This ID is retained for traceability although SD-06 no longer blocks the capability.

**Unresolved**

- **3.1.UR-01 `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight state migrations (SD-15).**

- **3.1.UR-04 Type guarantees at branch joins (BD-03 ).**

- **3.1.UR-05 Whether `ctx.*` primitives stay a separate facade or become governed capabilities (OWN-07; 04 §Reconciling `AgentContext` Primitives into Governed Capabilities).**

- **3.1.UR-06 `.addInterceptor` / `.extend` vs. the tracing-hook ban (CF-04).** The tracing-hook portion is **resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)**: the rule prohibits a parallel proprietary APM/tracing callback API in core while permitting standard OTel instrumentation, domain child spans, Temporal OTel interceptors, and behavioral workflow middleware. The `.extend()` vs. `.addInterceptor()` consolidation mechanics remain open (BD-11): see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

### 3.2 Subsystem 02 - Durable Execution & Orchestration Engine

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-04, CD-08. **Resolved worker topology (SD-02):** dedicated out-of-process Temporal worker pools connect only to an external Temporal cluster; the Backstage backend is a Temporal client and never executes workflows or Activities. Temporal Schedules for user and workflow runs, with no second fleet scheduler (02 §Single-Scheduler Discipline; reconciled with 06 §Schedule Management & Static Control-Plane Housekeeping Split). |
| Explicit Deferrals | DF-15 (parallel goal repairs, multi-goal orchestration, and distributed resource leases / fencing tokens), added with resolved SD-06 per [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md). |
| Out of Scope | Hybrid cloud/local routing, workstation companion daemons, and local-node heartbeat failover (resolved SD-10; see §9, `OOS-07`), covering `3.2.UR-02`; a permanent non-goal per [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md), not a deferral. |

**Proposed Launch**

- **3.2.PL-01 Generic graph interpreter workflow with per-node Activity decomposition.** Determinism boundary: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). Worker placement and version routing: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-02 Single-turn LLM stepping (`maxSteps: 1`).**

- **3.2.PL-03 Durable HITL suspension with TTL and approve / reject / modify signals.** Approval state machine, payload-digest binding, queue routing, and atomic single-responder settlement: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.2.PL-04 Durable external wait (`awaitOperation`, callbacks).**

- **3.2.PL-05 Steering, abort, and cancel signals with cooperative cancellation.**

- **3.2.PL-06 Child workflows with depth caps and budget roll-up.** Monotonic authority narrowing contract (OWN-06 authority/security portion): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). Bounded sub-allocation (`reservedFromParent`) and hierarchical budget roll-up to `rootRunId` with unspent return (OWN-02 / OWN-06 budget portion resolved): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.2.PL-07 `continueAsNew` compaction and history-size protection.**

- **3.2.PL-08 Replay-safe versioning (`patched` / `getVersion`) and state upcasting.** Version-marker and upcaster placement: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.2.PL-09 Error taxonomy split between retryable Activity failures and non-retryable tool errors (`AuthenticationRequiredError`, `context_length_exceeded`).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.2.PL-10 Idempotency keys and saga compensation.** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). Declarative idempotency strategies and stable logical keys for capability writes: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.2.PL-11 Payload codec encryption and claim-check payloads.** Large-output vector inspection consumes only bounded inline text or an opaque `ArtifactRef` and returns bounded top-k chunks under [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md); `ArtifactSink` issue/resolution, storage, thresholds, TTL/retention, and cleanup are owned by [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) / [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md).

- **3.2.PL-12 Temporal as execution authority, with SQL run projections reconcilable from history.** Temporal as sole execution/resume authority and the `RunStore` hybrid per-column ownership model (Temporal-reconcilable projection columns vs. application-owned product columns): see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.2.PL-13 Worker graceful shutdown and abandoned-run recovery.** Drain and version retirement by topology: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-14 Replay testing in CI. Durable spend ledger and budget exhaustion.** Two-phase `reserve` / `settle` protocol idempotent across Activity retries and `continueAsNew`, and non-retryable budget exhaustion (`FINOPS_BUDGET_EXCEEDED`) with saga unwind: see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.2.PL-15 Trace-context propagation across Temporal boundaries.** Baseline OTel GenAI semantic conventions and W3C propagation: see [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md).

- **3.2.PL-16 Tenant admission quotas and per-task-queue capacity limits (P6, P16).** Task-queue taxonomy and capacity placement: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.2.PL-17 Durable `reauth_required` pause that resumes only after verified re-consent, with no fallback to broader credentials (P14).** Access-loss classification and verified resume: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.2.PL-18 Explicit schedule overlap, timezone and jitter, bounded catch-up, and pause-on-failure policies (P17).**

- **3.2.UR-04 Goal-reconciliation outer loop at launch (resolved SD-06).** The Temporal outer loop is the sole loop owner when `.withGoalReconciliation()` is active (inner step-level stop-hook repair loops disabled), with the Temporal admission gate on the approved `GoalRevision` digest at start and on resume, full-vector re-observation after every repair, hard budget caps (`maxIterations`, `maxDispatches`, `maxElapsedMs`, `maxCostMicros`) separated from deterministic no-progress stuck detection, and the honest stop taxonomy (`converged`, `stuck`, `over_budget`, `error`, `cancelled`): see [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md); detailed scope map in §5.1. Parallel repairs and distributed leases/fencing tokens are deferred by `DF-15` (§4). The other P0–P17 items are general capabilities mapped in §5.1. This ID is retained for traceability although SD-06 no longer blocks the capability.

**Out of Scope**

- **3.2.UR-02 Hybrid cloud / local routing and local-node heartbeat failover (resolved SD-10; see §9, `OOS-07`).** The ID is retained for traceability as a permanent non-goal, not a deferral: under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) there are no user-scoped `local-node:*` task queues, workstation companion daemons, workstation presence/heartbeat registries, or local-to-cloud task failover in any environment. Workstation-local tasks are served by local IDE coding agents, not remote IDP workflows.

**Resolved — retained for traceability**

- **3.2.UR-01 Checkpoint authority vs. `CheckpointStore` (CF-11 / BD-02 — both resolved).** The worker-topology portion of this capability ID was resolved by SD-02: dedicated out-of-process workers and an external Temporal service in every environment (see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)). The checkpoint-authority portion is resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md): Temporal is the sole execution and resume authority, the standalone `CheckpointStore` contract is retired, and `.checkpoint(name, data?)` is retained as an author-declared business-milestone / evidence-snapshot primitive recorded in `RunStore` with optional `ArtifactSink` payloads. This ID is retained for traceability.

**Unresolved**

- **3.2.UR-03 Voice-to-Temporal barge-in bridging (SD-05).**

- **3.2.UR-05 Cross-team sibling workflow collision detection, alert aggregator / quiet-hours workflows, and monthly knowledge-promotion consolidation (SD-17, SD-22).**

### 3.3 Subsystem 03 - Agent Reasoning & Inference Runtime

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-06. |
| Explicit Deferrals | None stated. |
| Out of Scope | Hybrid `local-private` workstation model tier (resolved SD-10; see §9, `OOS-08`), covering `3.3.UR-04.1`; a permanent non-goal per [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md), not a deferral. |

**Proposed Launch**

- **3.3.PL-01 `ModelExecutor` single-step contract over the AI SDK provider registry.**

- **3.3.PL-02 Logical model tiers with failover.**

- **3.3.PL-03 Per-node token usage emission and run budget enforcement.** Explicit `UNKNOWN` usage accounting (null tokens/cost, never coerced to zero) with the per-run `maxUnknownCallsPerRun` cap (`FINOPS_UNKNOWN_USAGE_LIMIT`): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.3.PL-04 Rate-card metering with mid-stream budget cutoff.** Execution-time rate-card metering with immutable `rateCardVersion` / unit-rate snapshots and mid-stream `AbortSignal` cutoff; same-currency V1 enforcement (`FINOPS_CURRENCY_MISMATCH`) with FX conversion deferred by `DF-14` (§4): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.3.PL-05 Egress redaction gate before provider calls.** The same redaction policy gates apply to telemetry: span attributes are redacted before span serialization per [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md). Model egress/ingress gate via `wrapLanguageModel` middleware over the shared `RedactionEngine` (irreversible-only at launch): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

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

- **3.3.PL-16 Typed stream-part mapping.** AI SDK 7 → canonical `AgentStreamPart` translation inside the worker (raw UI Message Stream Protocol never on the wire; reasoning stripped): see [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md).

- **3.3.PL-17 `AbortSignal` threading.**

- **3.3.PL-18 Fault-injection seams.**

- **3.3.PL-19 Gateway readiness ping.**

- **3.3.PL-20 Live progress reported as operational milestones, never raw chain-of-thought (P8).**

**Out of Scope**

- **3.3.UR-04.1 Hybrid `local-private` tier (resolved SD-10; see §9, `OOS-08`).** The ID is retained for traceability as a permanent non-goal, not a deferral: under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) workflow model calls are never routed to end-user developer machines; `ModelRegistry` tiers and failover chains resolve only to server-side, centrally governed endpoints. On-device analysis of sensitive local content belongs to local IDE coding agents.

**Resolved — retained for traceability**

- **3.3.UR-01 Reversible vs. irreversible PII tokenization (CF-02 resolved).** V1 redaction is irreversible-only (`STRICT_REDACT`) through the shared `RedactionEngine`; reversible tokenization (`EPHEMERAL_TOKENIZE`) is deferred by `DF-10` (§4) with the mode seam and placeholder grammar preserved: see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md). This ID is retained for traceability.

**Unresolved**

- **3.3.UR-02 Distributed vs. local breakers (CF-03).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.3.UR-03 Voice input pipeline and voice output mode (SD-05).**

- **3.3.UR-04.2 Sovereign / ZDR routing depth (SD-14).**

- **3.3.UR-05 Read-only diagnostic meta-agent `/ troubleshoot` (SD-22).**

- **3.3.UR-06.1 Speculative follow-ups (SD-22).**

- **3.3.UR-06.2 `#`/`@` mention expansion (SD-22).**

- **3.3.UR-06.3 Pre-loop intent routing (SD-22).**

- **3.3.UR-07 Framework-agnostic core ports-and-adapters boundary (BD-08).** See [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

### 3.4 Subsystem 04 - Tool & Capability Registry

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-12, CD-13, CD-14, CD-16, CD-17. |
| Explicit Deferrals | Option D standalone Driver Gateway service (04 §Recommended Tool Architecture: "Future Deployment Topology"). **Constraint:** the gateway must stay separable. The WASM sandbox tier is a permanent non-goal (resolved SD-11; see §9, `OOS-10`), not a deferral — `DF-03` is retired by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md). |
| Out of Scope | MCP support in both directions (resolved SD-09; see §9, `OOS-03`), covering `3.4.PL-14` and `3.4.UR-09`; semantic/embedding-based tool clustering and vector pre-filtering of tool registries (see §9, `OOS-04`), covering `3.4.UR-10`; workstation companion capabilities, workstation consent, and browser automation (resolved SD-10; see §9, `OOS-07` and `OOS-09`), covering `3.4.UR-06` per [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md); WASM third-party driver sandbox runtime (resolved SD-11; see §9, `OOS-10`) and platform-managed microVM orchestration (see §9, `OOS-11`), covering the sandbox-depth dimension of `3.4.UR-07` per [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md). All are permanent non-goals, not deferrals. |

**Proposed Launch**

- **3.4.PL-01 Immutable capability catalog with single-source `CapabilityDescriptor` (effect, mode, slot provenance, standing, idempotency, cache, dataClass, approval, `trustTier`).** Orthogonal base classification fields (BD-07 / CF-09 resolved: `effect`, `reversibility`, `mode`, `riskFloor`, `standing`, `slotProvenance`, `dataClass`, `trustTier`): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.4.PL-02 `CapabilityGateway` as the uniform dispatch point (`ctx.tools.invoke`) with allow-lists, tenant / RBAC enforcement, rate-limit normalization, output projection and redaction, and `ArtifactSink` offload.** Tenant and run-binding checks before credential use: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). Central-first policy cascade and `PolicyEvaluator` seam (SD-13 / CF-13 resolved): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). Output/argument redaction gate (driver `RedactionRuleManifest` + shared engine): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

- **3.4.PL-03 Drivers with zero network imports, plus a central `HttpConnector` with SSRF (Server-Side Request Forgery) guard and a `NativeAdapter` escape hatch.**

- **3.4.PL-04 Requirement algebra and preflight matrix.**

- **3.4.PL-05 Risk-tiered approval policies with dry-run previews.** Dry-run fallback (mandatory `"No dry-run preview available"` badge; org-configurable hard block) and SHA-256 approval payload-digest binding: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.4.PL-06 Two-phase `stage`/`commit`/`compensate` contracts.** Two-phase semantics and declarative idempotency strategies: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.4.PL-07 Write idempotency keys, with external-outcome reconciliation before retrying uncertain side effects (P4).** See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md).

- **3.4.PL-08 Token Broker (OBO, standing modes, no privilege-escalation fallback, post-pause re-minting, account-pinned reconnection).** Broker contract and custody options: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.4.PL-09 Kill switches at the top of the policy cascade.** Non-overridable top-of-cascade evaluation, re-checked live before every `commit` / `invoke` and overriding cached permissions and prior approvals: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.4.PL-10 Backstage extension points for drivers.**

- **3.4.PL-11 Contract test suite per category.**

- **3.4.PL-12 Catalog graph hydration.**

- **3.4.PL-13 AI SDK `tool()` projection.**

- **3.4.UR-08 Predicate provider contract, grader protection, and publication separation at launch (resolved SD-06).** Predicate providers are approved, typed verification adapters layered over existing capabilities (`scm`, `ci`, `scorecards`, Backstage Catalog, isolated command/test runners) — no third extension point in V1 — returning `pass | fail | error | unknown` with evidence bound to `candidateDigest`, `verifierVersion`, `environmentProfile`, and observation timestamp via `ArtifactSink`; guard and held-out checks execute outside the repair agent's write access per the delegated hardened-runner + immutable `EnvironmentProfile` contract from [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (resolved SD-11); publication is a separate, explicitly authorized capability invocation: see [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md); detailed scope map in §5.1. This ID is retained for traceability although SD-06 no longer blocks the capability.

**Out of Scope**

- **3.4.PL-14 MCP server integration with digest pinning (resolved SD-09; see §9, `OOS-03`).** External MCP servers are not consumed as launch tool providers; MCP support is permanently excluded, not deferred.

- **3.4.UR-09 Custom write-capability MCP server authoring (resolved SD-09; see §9, `OOS-03`).** The ID is retained for traceability although SD-09 no longer blocks this capability's launch disposition; platform workflows, agents, and capability registries are not exposed as an MCP server, at launch or post-launch.

- **3.4.UR-10 Embedding-guided virtual tool clustering (see §9, `OOS-04`).** The ID is retained for traceability as a permanent non-goal. `@vectorstores` must not embed capability descriptors, form semantic tool clusters, expand virtual tool groups, or vector-pre-filter the tool registry; deterministic capability requirements, authorization, allow-lists, and registry negotiation remain the launch boundary.

- **3.4.UR-06 Browser automation, local companion capabilities, and workstation consent (resolved SD-10; see §9, `OOS-07` and `OOS-09`).** The ID is retained for traceability as a permanent non-goal, not a deferral: under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) the capability registry admits no workstation-scoped local capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`, or equivalents) and no headless/sandboxed browser automation surface (Playwright/Stagehand-style adapters, per-user browser profiles or persisted `storageState`, browser ingestion fallbacks). Integrations use typed API drivers, Backstage Catalog/TechDocs, and allowlisted HTTP fetch with in-process extraction; auth walls resolve through durable `AuthenticationRequiredError` suspension with user-driven re-consent or paste/upload content fallback.

**Resolved — retained for traceability**

- **3.4.UR-01 Side-effect taxonomy (CF-09 resolved).** The competing single-dimension enums are reconciled into orthogonal `CapabilityDescriptor` base fields (`effect`, `reversibility`, `mode`, `riskFloor`, `standing`, `slotProvenance`, `dataClass`, `trustTier`) with policy-derived dispositions and safe governed extensibility: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). This ID is retained for traceability.

- **3.4.UR-05.1 Approval-policy authority (CF-13 / SD-13 — both resolved).** Central platform policy is the launch authority, evaluated through the `PolicyEvaluator` seam backed natively by `PermissionsService` + `app-config` rules; external engines (OPA / Cedar / OpenFGA) plug in post-launch: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). This ID is retained for traceability.

- **3.4.UR-07 Sandboxed container/microVM execution depth (SD-11 resolved).** Explicitly Out of Scope for WASM plugin sandboxing (§9, `OOS-10`) and platform-managed microVM orchestration (§9, `OOS-11`) per [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): third-party workflow and driver authors distribute capabilities as standard Backstage plugins/packages installed and vetted by the deploying organization, and the platform does not sandbox malicious plugin code at the language/VM level. The isolated candidate workspace and reproducible execution-environment profile dimension (P4, P9) is resolved by delegation: command/build/test execution never runs inside the Backstage control-plane process, never relies on a bare Git worktree as a security boundary, and runs in standard hardened containers or organization-approved isolated CI/execution runners with no ambient credentials, recording an immutable `EnvironmentProfile` (container image digest, resource limits, network policy, base revision). This ID is retained for traceability.

**Unresolved**

- **3.4.UR-02 Canonical category list and which categories ship drivers (CF-10, SD-07).**

- **3.4.UR-03 Token Broker day-one providers and refresh-token storage (SD-08, CF-05).** Custody options and CF-05 reconciliation: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.4.UR-04 Multi-instance provider binding and per-user selection (04 §Open Architectural Decisions #2).**

- **3.4.UR-05.2 `regulated` data-class caching rule (04 §Open Architectural Decisions #4).**

### 3.5 Subsystem 05 - Context, Memory & Knowledge Retrieval

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-11. PostgreSQL is the system of record for `SessionStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`, and the FinOps ledger (05 §Decoupled Runtime Persistence Contracts; 05 §Persistence Split; `CheckpointStore` retired by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md)). `coreServices.cache` is a best-effort ephemeral cache, never a system of record (05 §Backstage CacheService Backing Store). |
| Explicit Deferrals | DF-07 (Catalog/TechDocs semantic indexing and RAG) and DF-08 (repository/AST/code-graph indexing), both resolved from CF-06 by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). |
| Out of Scope | Mem0 Platform-only capabilities beyond the shared memory operations (see §9, `OOS-02`); a permanent non-goal, not a deferral. The managed Platform API mode itself is supported, not excluded (CD-11). |


**Proposed Launch**

- **3.5.PL-01 Persistence contracts: `SessionStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`, with a pluggable `StateSerializer` on the artifact/milestone write path.** The standalone `CheckpointStore` contract is retired (OWN-01 / CF-11 resolved): Temporal is the sole resume authority, and `.checkpoint(name, data?)` milestone events persist through `RunStore` with optional `ArtifactSink` snapshots — see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.PL-02 Append-only session / step transcript with schema versioning and forward upcasters.** Startup-validated upcaster registry (pure deterministic version chains per record family, separate from Temporal workflow versioning): see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.PL-03 Ephemeral run artifact spillover with windowed reads.** Large-output semantic inspection consumes bounded inline text or an opaque `ArtifactRef`, chunks and ranks only inside a Temporal Activity, and returns bounded top-k chunks under [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). `ArtifactSink` bytes, claim-check issuance, offload thresholds, TTL/retention, and cleanup are owned by [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) / [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md).

- **3.5.PL-04 Collection-level separation of memory, vector retrieval, and structured Catalog lookup.** Governed cross-run user/agent memory uses Mem0 (SD-03); document RAG, author-defined vector operations, and large-output inspection use the dedicated `@vectorstores` abstraction with `@vectorstores/postgres` (`pgvector`) as the default launch driver; exact entity and relationship lookups use direct Backstage Catalog APIs. See [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md).

- **3.5.PL-06 Deterministic pre-loop hydration through direct Catalog entity/relationship lookups and explicitly referenced bounded document reads.** Semantic indexing or vector RAG over Catalog/TechDocs is deferred by `DF-07`; this launch capability does not create a semantic Catalog/TechDocs index.

- **3.5.PL-07 Tenant / principal-scoped memory with poisoning write-gates.** Source of tenant/principal scope keys: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). Write-gate design (mandatory redaction + provenance tagging, policy-configurable approval for external-data and shared-scope candidates): see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.PL-08 User memory CRUD and right-to-forget erasure.**

- **3.5.PL-09 Retention sweepers and TTL.** Scheduled Temporal sweeper workflows enforcing per-class TTLs across `ArtifactSink`, `SessionStore`, and `RunStore` while respecting legal holds: see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.PL-10 Pre-persistence redaction gate.** Mandatory, non-overridable gate over the shared `RedactionEngine` before any text reaches `SessionStore`, Mem0, embeddings, or `ArtifactSink` (raw credentials strictly forbidden): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

- **3.5.PL-11 First-class durable `Session` entity linking runs, transcripts, approvals, and artifacts (P7).** Durable PostgreSQL `SessionStore` contract: see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.PL-12 Versioned session compaction checkpoints, separate from Mem0 and `continueAsNew` (P15).** Compaction-summary versioning and the three-way boundary (`SessionStore` compaction vs. Mem0 cross-run memory vs. Temporal `continueAsNew`): see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.5.UR-01 Governed cross-run long-term memory powered by Mem0 at launch (resolved SD-03).** Mem0 is a core platform dependency alongside short-term session/checkpoint state and stateless RAG. This ID is retained for traceability although SD-03 no longer blocks the capability.

**Resolved — retained for traceability**

- **3.5.UR-02 Vector backend(s) (CF-06 resolved).** `@vectorstores` is a core launch abstraction for document RAG, fluent `.vectorSearch()` / `.vectorUpsert()` operations, and large-output inspection; `@vectorstores/postgres` (`pgvector`) is the default launch driver with Qdrant and other drivers pluggable behind the same contract. All operations enforce verified `tenantId` isolation and execute in Temporal Activities. The large-output inspection Activity accepts bounded inline text or an opaque `ArtifactRef` and returns only bounded top-k chunks. See [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md).

- **3.5.UR-03 Memory taxonomy (CF-07 resolved).** Memory is reconciled into three orthogonal axes: dataflow horizon (Temporal working state → durable `SessionStore` → Mem0 / `AuditLogSink`), the structural scope tuple `(tenantId, principalId, agentId, entityRef?, sessionId?, runId?)` as hard pre-ranking predicates, and memory type with prompt eligibility (`Policy`, `Preference`, `Fact`, `Episodic`, `Trace` — with `Trace` strictly forbidden from raw prompt injection). See [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md). This ID is retained for traceability.

- **3.5.UR-04 Redis vs. SQL for `SessionStore` / `CheckpointStore` (BD-02 resolved).** PostgreSQL is the durable system of record for `SessionStore` (and the standalone `CheckpointStore` is retired by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)); Redis/cache is confined to ephemeral, TTL-bound, rebuildable data with hierarchical tenant/principal/session key namespacing and degrade-to-PostgreSQL behavior on miss. This ID is retained for traceability.

**Explicitly Deferred**

- **3.5.PL-05 Stateless semantic RAG over Catalog and TechDocs (DF-07).** Catalog/TechDocs indexing, hybrid vector retrieval, Merkle synchronization, and re-index hooks are post-launch; `@vectorstores` preserves collection and metadata seams. Direct Catalog APIs and explicitly referenced bounded document reads remain in launch scope under `3.5.PL-06`.

- **3.5.UR-06 Asynchronous AST Indexing / Code-Graph Weaver (DF-08).** Repository-wide source-code embeddings, AST/code-graph semantic indexing, and code-vector weaving are post-launch. This resolves only that dimension of SD-17 and does not close SD-17's other advanced-memory items.

**Unresolved**

- **3.5.UR-05.1 Three-stage organizational knowledge promotion (SD-17).**

- **3.5.UR-05.2 Self-healing memory loop (SD-17).**

- **3.5.UR-05.3 Learning user defaults from clarifications (SD-17).**

### 3.6 Subsystem 06 - Backstage Control Plane & Surface Layer

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-03, CD-07, CD-09, CD-12, CD-14. A thin control plane with `@temporalio/client` only for workflow operations, plus cross-process event streaming, that returns `202 Accepted` and never executes workflows or Activities (06 §Lightweight Backstage `@temporalio/client` Gateway; resolved SD-02). The agent host owns sessions independently of UI clients (06 §Transport-Agnostic Client / Agent Host Architecture). |
| Explicit Deferrals | DF-07 (Catalog/TechDocs semantic re-index hooks), resolved from CF-06 by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). |

**Proposed Launch**

- **3.6.PL-01 Launch Run lifecycle APIs: start, cancel / stop, steer, signal, resume, rollback step.** Control-plane dispatch boundary: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.6.PL-02 Authenticated SSE run stream with anti-IDOR checks, `Last-Event-ID` resume, and structured error events.** Stream payload treatment (`fast-redact` fast path + `RedactionEngine` before any workflow transformer hooks): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md). Event framing, cursor model, and replay-to-live (CF-08 / BD-06 resolved): see [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md).

- **3.6.PL-03 HITL approval surfaces with separation of duties and idempotent single-responder resolution.** Shared eligible-queue routing, atomic compare-and-swap settlement, and digest-verified execution: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). Multi-approver / multi-stage quorum chains are deferred by `DF-09` (§4).

- **3.6.PL-04 Clarification card and resume endpoint.**

- **3.6.PL-05 Run inspector and DAG visualizer (core).**

- **3.6.PL-06 Schedule management UI / API bound to approved definitions, with run history, overlap and catch-up policy, skipped / recovered occurrences, and per-tenant schedule quotas (P11, P17).**

- **3.6.PL-07 Capability preflight and connection-settings (OAuth consent / callback) UI with CSRF binding.** Callback binding and consent hand-off to the broker: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). `CapabilityGateway.preflight()` contract (standing and grant availability, non-executing): see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.6.PL-08 "Manage My Memory" UI / API for the launch Mem0 memory capability (SD-03 resolved).** Tiered provenance write-gates and Temporal-backed asynchronous erasure (`PENDING_DELETION` prompt exclusion plus `deleteUserMemoryWorkflow` with read-back verification): see [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md).

- **3.6.PL-09.1 Operator fleet health and background-jobs dashboard.** Fleet-health data sources: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.6.PL-09.2 Admin kill switch and break-glass endpoints**

- **3.6.PL-10 Usage / cost read API.** Anti-IDOR query filters, recorded `estimatedCost` by default with an optional read-only simulated `repriceWithCurrentRates` mode, and honest `UNKNOWN` usage surfacing (never summed as zero): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.6.PL-11 Typed `config.d.ts` for redaction, retention, pricing, and provider-policy overrides.** Redaction policy schema (operator rules, widen-never-weaken against the mandatory baseline): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md). Rate-card and FinOps budget configuration schema (decimal-safe `Money` prices, same-currency V1 validation, stable `FINOPS_*` error codes): see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md); multi-currency FX conversion deferred by `DF-14` (§4).

- **3.6.PL-12 `AuditLogSink` and `runtimeStoreExtensionPoint` extension points.** Port placement: see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

- **3.6.PL-13 `@backstage/errors` mapping.**

- **3.6.PL-14 Frontend `ErrorApi` discipline.**

- **3.6.PL-15 UI Markdown exfiltration hardening.**

- **3.6.PL-16 Trace deep-links.** Correlate via explicit OTel `traceId` metadata (never assume Temporal `workflowId` equals a Langfuse `traceId`); deep-links are gated behind backend configuration with graceful fallback to copying the OTel `traceId` or linking to the Temporal UI: see [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md).

- **3.6.PL-18 Webhook / event trigger ingress with provenance gatekeeping.**

- **3.6.PL-19 Session list, history, reopen, and follow-up-run APIs, re-checking authorization on every action and surface handoff (P7).**

- **3.6.PL-20 Mid-run re-consent flow for runs paused in `reauth_required` (P14).** Re-consent verification semantics: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.6.UR-07 Pluggable model provider registry and administrative-boundary routing overrides.** Tenancy is resolved by [ADR-001](../adr/ADR-001-single-organization-tenancy.md); tenant reference and server-side resolution follow [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). The `3.6.UR-07` ID is retained for traceability although SD-01 no longer blocks this capability.

- **3.6.UR-08 Goal review and approval UI and the reconciliation iteration timeline at launch (resolved SD-06).** Goal revision review/approval UI with digest-bound provenance (`approvedBy`, `approvedAt`, `approvalPolicy`, `contractDigest`), the operator iteration timeline (baseline and per-iteration predicate vectors, repair dispatches, FinOps spend including `UNKNOWN` usage, `ArtifactRef` evidence, terminal stop reason), auditable `stuck`/escalation notifications, and reconciliation projection fields on `RunStore` (`goalRevisionId`, `phase`, `iteration`, `stopReason`, `candidateDigest`, `evidenceRefs`) — with `converged` always presented as *"declared checks passed"*, never as accepted or landed work: see [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md); detailed scope map in §5.1. This ID is retained for traceability although SD-06 no longer blocks the capability.

**Explicitly Deferred**

- **3.6.PL-17 Catalog / TechDocs re-index hooks (DF-07).** Control-plane re-index surfaces ship with the post-launch Catalog/TechDocs ingestion pipeline; launch `@vectorstores` registrations preserve the required collection and metadata seams without implementing semantic Catalog/TechDocs indexing. See [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md).

**Resolved — retained for traceability**

- **3.6.UR-01 Stream wire protocol (CF-08 / BD-06 — both resolved).** The canonical wire format is the versioned, Zod-validated `AgentStreamPart` discriminated union over standard SSE, with PostgreSQL `run_events` (monotonic `seq`) for durable replay, ephemeral composite-cursor deltas over best-effort Redis/in-memory fan-out, race-free `Last-Event-ID` replay-to-live, typed `run.error` frames, and the mandatory ADR-008 redaction gate: see [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md). This ID is retained for traceability.

**Unresolved**

- **3.6.UR-02 Non-Backstage channels (Slack, CLI, CI webhook clients, email) (SD-04).**

- **3.6.UR-03 Voice ingress (SD-05).**

- **3.6.UR-04 Advanced visualizer widgets: comparative simulation lanes, billing tracker, quota monitor, upgrade banner, emergency triage banner, etc. (SD-16).**

- **3.6.UR-05 Staged agent release rollouts and operator feedback API (SD-21).**

- **3.6.UR-06 Mention autocomplete, follow-up chips, context collector (SD-22).**

### 3.7 Cross-Cutting 07 - NFRs, Security, Observability & Testing

| Category | Capabilities |
| :-- | :-- |
| Confirmed Direction | CD-08, CD-09, CD-10, CD-14. |
| Explicit Deferrals | Reversible re-identification vaults and reversible tokenization are deferred by `DF-10` (CF-02 resolved: irreversible-only redaction at launch, per [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md)); DSSE attestation by `DF-11`; automated PITR/DR drill orchestration by `DF-12`; customer-managed BYOK key-rotation workflows by `DF-13`. |

**Proposed Launch**

- **3.7.PL-01 Canonical `ErrorCode` taxonomy and client-facing error sanitization.**

- **3.7.PL-02 Structured key-value logging.**

- **3.7.PL-03 OTel span conventions, including GenAI span trees.** Baseline attribute set and enrichment: see [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md).

- **3.7.PL-04 Configurable redaction policy and credential scanning.** Central `RedactionEngine` (re2 baseline + operator rules + driver manifests; irreversible-only `STRICT_REDACT` at launch): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

- **3.7.PL-05 Append-only `AuditLogSink` standard covering HITL decisions, authorization decisions, credential usage, and capability invocations.** Governance audit event schemas emitted by `CapabilityGateway` and the HITL state machine: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md). Policy-driven WORM pipeline (intake → WORM archive → SQL operational view) with two acknowledgment states (`durably_recorded` vs. `worm_protected`), event taxonomy, and completeness verification: see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

- **3.7.PL-06 Anti-IDOR resource-scoped access.** Tenant-first resource check (identity half): see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). Gateway-side `(tenantId, principalId)` re-verification before capability execution: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.7.PL-07 Separation of duties.** `approverPrincipalId !== requesterPrincipalId` enforcement at decision time when required by policy: see [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md).

- **3.7.PL-08 Token usage and query-time cost computation.** Dual-mode pricing: execution-time metering with immutable rate-card snapshots is authoritative; query-time repricing is a read-only simulated mode (`repriceWithCurrentRates`), and platform `estimatedCost` stays distinct from provider invoices. See [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md); FX conversion deferred by `DF-14` (§4).

- **3.7.PL-09 Per-run multi-dimensional budgets and runaway-loop kill switch, recording unknown provider usage as unknown, never zero (P4).** The four hard dimensions (monetary `Money`, total tokens, step/LLM-call count, wall-clock), warning thresholds, `UNKNOWN`-usage cap, and mid-stream cutoff contract: see [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md).

- **3.7.PL-10 Run projections correlated with traces and metrics (P5).**

- **3.7.PL-11 Worker-fleet and task-queue health metrics and alerts (P16).** Topology dimensions: see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md).

- **3.7.PL-12 Environment-driven credentials.** CF-05 reconciliation proposal: see [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md).

- **3.7.PL-13 Field-level checkpoint encryption.** `tenantId`-scoped envelope encryption on the `ArtifactSink` write path, distinct from Temporal's payload codec and complementary to redaction (encryption protects what redaction permits to persist); key-version metadata preserves the BYOK rotation seam (`DF-13`): see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md).

- **3.7.PL-14 Outbound-only worker perimeter.**

- **3.7.PL-15 Deterministic test fixtures, byte-identical replay, boundary fault-injection standard, secret-leak assertions in harnesses, and driver contract tests.** Replay and retry fault-injection checks: see [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md). Per resolved SD-11 / [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md), driver contract tests and canary secret-leak assertions validate **interface conformance and egress hygiene** of trusted, organization-installed drivers; they do not act as a malicious-code sandbox and are no substitute for organizational plugin vetting.

- **3.7.PL-16 Offline CI evaluation with trajectory replay and golden datasets (resolved SD-20).** Golden datasets + deterministic trajectory replay (`Worker.runReplayHistory()`) in CI against scrubbed fixtures and/or live model endpoints before release: see [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md).

- **3.7.PL-17 Data-retention purge standard. Architecture lint gates (core package boundary, driver network imports).** Core-boundary lint gates: see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).

**Resolved — retained for traceability**

- **3.7.UR-01 Compliance regimes claimed at launch (SD-14 resolved).** Launch posture is "Designed-For Regulated Deployments": operationally complete, policy-configurable technical controls (irreversible boundary redaction, WORM audit pipeline with two acknowledgment states, separation of duties, tenant isolation, envelope encryption, ZDR configuration) with no formal certification claims. DSSE attestation (`DF-11`), automated PITR/DR drills (`DF-12`), and customer-managed BYOK rotation (`DF-13`) are deferred with seams preserved: see [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md). This ID is retained for traceability.

- **3.7.UR-02 Langfuse as a launch dependency (resolved SD-12).** Langfuse is an optional OTel exporter target with zero runtime dependency in core; runtime SDK prompt fetching and Langfuse-hosted evals are permanent non-goals (§9 `OOS-05`, `OOS-06`): see [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md). This ID is retained for traceability although SD-12 no longer blocks the capability. Integration mechanics for the OTel-only path: see [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) (Decision C, consumed by ADR-003).

- **3.7.UR-05 Tool-poisoning semantic CI audit and agent-authored skill PR gates (resolved SD-18).** Scanner-neutral CI policy gates with SARIF/JSON blocking output and branch-and-PR agent authoring: see [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) and [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md). This ID is retained for traceability although SD-18 no longer blocks the capability.

**Unresolved**

- **3.7.UR-03 Online production evals and developer-trust KPIs (resolved SD-20).** Resolved as Launch (V1 baseline) per [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md): offline CI evals (`3.7.PL-16`) plus explicit thumbs up/down feedback (PostgreSQL keyed by `(tenantId, runId, traceId)`, optionally forwarded as `Score` via the control-plane adapter, ADR-003) and deterministic `RunStore`/OTel KPIs (HITL approval/rejection, ADR-012 stop-reason distributions, retry/escalation, token/cost). Sampled online LLM-as-a-judge evals and downstream PR-merge outcome polling are deferred by `DF-17` (§4). This ID is retained for traceability.

- **3.7.UR-04 Four-stage model rollout protocol (SD-21).** SD-20 is resolved via ADR-013; SD-21 staged rollout/rollback remains a separate open scope decision.

- **3.7.UR-06 Online evaluation pipeline and continuous eval KPIs (resolved SD-20; pre-scale gate portion locked by SD-06).** The reconciliation acceptance-test matrix and preregistered pre-scale comparative gate are locked by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md)/[RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md) (distinct from continuous production eval). Continuous production evals: see [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md) (`DF-17`). This ID is retained for traceability.

## 4. Explicit Deferrals (`DF-xx`)

Only items recorded here may carry `Scope: Deferred`. Each still constrains architecture where noted. Capabilities that are permanently excluded rather than postponed are recorded in §9 as explicit non-goals (`OOS-##`), never here. `DF-15` and `DF-16` were added on 2026-12-03 with resolved SD-06 ([ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) / [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md)); `DF-17` was added on 2026-12-03 with resolved SD-20 ([ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md)); retired IDs `DF-01`, `DF-03`, `DF-04`, and `DF-05` are not reused.

| ID | Deferred Item | Source | Architectural Constraint at Launch |
| :-- | :-- | :-- | :-- |
| DF-02 | Option D standalone Driver Gateway service (extracted gateway, MCP facade, network-isolated OBO) | 04 §Recommended Tool Architecture | The gateway must be extractable without rewriting drivers or workflows. The optional MCP facade is post-launch only and additionally governed by the permanent MCP exclusion in §9 (`OOS-03`). |
| DF-06 | Adopting Backstage's experimental Connections framework (`coreServices.connections` / `ConnectionsService`) as the unified static configuration and bootstrap-credential provider across tool drivers, LLM providers, and external vector database services | `docs/incoming/BACKSTAGE_CONNECTIONS.md` (§Registry Restriction; §LLMs and PostgreSQL; §Vector Databases) | **Blocker:** `ConnectionsService` supports only a hard-coded registry of 21 built-in connection types, and external/custom `ConnectionType` registration is not yet a public Backstage API; unregistered providers — including LLM providers, vector databases, and custom tools — cannot be configured under `connections` or looked up via `ConnectionsService`, even when using static tokens. **Launch baseline & seam:** Backstage's own PostgreSQL (`pgvector`) stays on `coreServices.database` (`backend.database`; 06 §Backstage `rootConfig` Secret Resolution & Router Factory DI Wiring), while all external tool drivers, LLM providers, and external vector stores resolve static configuration and bootstrap credentials through the unified, plugin-scoped `app-config.yaml` (`coreServices.rootConfig`) and a client/credential factory interface, alongside the Token Broker for dynamic/per-tenant credentials per [ADR-001](../adr/ADR-001-single-organization-tenancy.md) / [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). Drivers must keep credential lookup encapsulated behind this factory seam so `ConnectionsService` can be adopted cleanly across tool drivers, LLM providers, and vector stores once custom type registration becomes a public Backstage API. |
| DF-07 | Catalog and TechDocs semantic indexing and RAG, including hybrid vector retrieval, Merkle/content-addressed synchronization, and Catalog-triggered re-index hooks (`3.5.PL-05`, `3.6.PL-17`) | 05 §Backstage Search Integration as Enterprise Document RAG Tier; 05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync; 05 §Deterministic Pre-Loop Entity & TechDocs Hydration; CF-06; [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md); [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) | `@vectorstores` must preserve tenant-scoped logical collections, versioned embedding/chunker metadata, source provenance, content hashes, metadata filters, and trusted deletion/tombstone/rebuild seams for a post-launch ingestion pipeline. Direct Catalog entity/relationship APIs and explicitly referenced bounded document reads remain launch capabilities; they are not a semantic Catalog/TechDocs index. |
| DF-08 | Repository-wide source-code embeddings, asynchronous AST indexing, and code-graph/vector weaving (`3.5.UR-06`; AST/code-graph indexing dimension of SD-17 only) | 05 §Hybrid Catalog Graph Weaver, Asynchronous AST Indexing & Run-Scoped Workspace Store; SD-17; CF-06; [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md); [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) | `@vectorstores` must preserve source, repository, path, blob/content hash, chunker/embedding version, collection, and metadata seams so source-code indexing can be introduced without replacing the core API. No launch requirement may build repository AST embeddings or a code graph. SD-17 remains open for organizational knowledge promotion, self-healing memory, consolidation workflows, and learned defaults. |
| DF-09 | **Multi-approver / multi-stage quorum approval chains** (e.g., requiring both service owner AND security reviewer, staged sequential approvals, or n-of-m quorum settlement for a single gate) | 06 §Backstage Governance, Approval UI & Catalog Resolution; 07 §Regulated Change-Control & Non-Bypassable Approval Policies; [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md); [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md) | Launch HITL policy produces exactly one `ApprovalRequirement` per gate with atomic single-responder settlement (`3.6.PL-03`). The `ApprovalRequest.approvals: ApprovalRequirement[]` array and `minApprovals` field preserve the schema seam so quorum chains can be introduced post-launch without migrating approval records; no launch requirement may assume multi-stage evaluation semantics. |
| DF-10 | **Reversible / ephemeral PII tokenization (`EPHEMERAL_TOKENIZE`)** — reversible session-scoped placeholder substitution with detokenization of model responses | 03 §Reversible PII / PHI Tokenization Proxy in `ModelExecutor`; 07 §Irreversible Egress Redaction & Ban on Re-Identification Vaults; CF-02; [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md); [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) | V1 redaction is irreversible-only (`STRICT_REDACT`) with zero restoration vaults or mapping tables. The `RedactionEngine` `mode` parameter (any non-`STRICT_REDACT` value fails closed at boot and call time) and the structured placeholder grammar preserve the seam so tokenization can be added post-launch without rewriting boundary adapters. Deferral rationale: Temporal retry/worker-restart map loss vs. persisting a sensitive re-identification vault, SSE chunk-split placeholders, and LLM alteration of placeholders. |
| DF-11 | **DSSE attestation** on audit and release artifacts (signed attestations beyond the SHA-256 skill-pack pinning and CI admission gates in ADR-004) | 07 §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation; 07 §Tamper-Evident Audit Records, PHI Data-Class Rules & Multi-Tenant Isolation; SD-14; [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md); [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) | The `AuditRecord` envelope shape and producer identity fields accommodate a later signature field without migration. Launch audit integrity comes from the WORM archive and completeness reconciliation, not signed attestations. |
| DF-12 | **Automated PITR / DR drill orchestration** (clean-room restore verification pipelines, synchronized cross-store recovery targets, RTO/RPO metric publication) | 07 §Cross-Store Point-in-Time Recovery (PITR), WORM Backups & Monthly DR Restore Drills; SD-14; [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md); [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) | Retention/WORM archive layout and encryption key-version retention must stay drill-compatible (restored Temporal histories and encrypted artifacts remain decryptable). No drill automation, clean-room environment, or RTO/RPO reporting is built at launch. |
| DF-13 | **Customer-managed BYOK key-rotation workflows** (beyond standard `tenantId`-scoped KMS envelope encryption keys) | 07 §Data-Sensitivity Model Routing & BYOK Enclave Enforcement; 07 §Environment-Driven Credentials Policy & Pluggable Envelope Encryption; SD-14; [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md); [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) | The `3.7.PL-13` envelope-encryption seam carries `tenantId`-scoped keys with key-version metadata so customer-managed rotation workflows can be layered on post-launch without re-encrypting data at rest. No rotation orchestration ships at launch. |
| DF-14 | **Multi-currency FX rate-card conversion** (live exchange-rate conversion between a run's budget currency and heterogeneous model rate-card currencies) | OWN-02; [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md); [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md) | V1 enforces same-currency budgets and rate cards at startup/preflight (`FINOPS_CURRENCY_MISMATCH`); all amounts are decimal-safe micro-unit `Money` with an explicit ISO 4217 currency. The optional `ExchangeRateProvider` interface seam and the reserved `ai.finops.exchangeRateProvider` config namespace are preserved so conversion can be layered on post-launch without rewriting metering, ledger, or budget contracts; user locale/language never implicitly overrides budget currency (see §4 Localization & Currency Readiness). |
| DF-15 | **Parallel goal repairs, multi-goal orchestration, and distributed resource leases / fencing tokens** (resolved SD-06, §5.1 item 12) | 01 §Goal Reconciliation Contracts & Predicate Vectors; 02 §Durable Reconciliation Loop, Temporal Isolation & Recovery; [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md); [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md) | Launch goal reconciliation runs one serial `repairEntry` per loop against a single target without distributed lease contention; parallel repair branches, multi-goal orchestration, and concurrent goals touching the same repository/entity with lease ownership, expiry, renewal, and fencing tokens are post-launch. The `PredicateProvider` seam and the `RunStore` reconciliation projection fields keep the post-launch path open. |
| DF-16 | **Policy auto-approved goal revisions and autonomous recurring operational goals** (resolved SD-06, §5.1 item 12) | 06 §Backstage Governance, Approval UI & Catalog Resolution; 06 §Goal Revision Approval Provenance & Mid-Run Change Governance (P0); [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md); [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md) | Launch requires explicit human/control-plane approval of every concrete `GoalRevision` before execution; policy-based auto-approval of low-risk revisions and unattended recurring/scheduled autonomous operational goals are post-launch, informed by the preregistered pre-scale comparative evaluation (§5.1 item 11). The digest-bound approval provenance seam is preserved. |
| DF-17 | **Platform-owned sampled online production LLM-as-a-judge evaluations and asynchronous downstream outcome polling (e.g. PR merge/revert)** (resolved SD-20; `3.7.UR-03`) | 07 §Continuous Agent Evaluation Loop; 07 §Outcome-Based Developer Trust KPIs; [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md); [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md); OOS-06 | Post-launch async Temporal eval workflows sample live traffic strictly post-redaction (RFC-004/ADR-008), never via Langfuse-hosted eval workers, plus cross-system polling of downstream outcomes (e.g. agent-created PR merged/reverted). Preserved seams: `EvalScore`/control-plane `Score` adapter, OTel `traceId`, `skillBundleVersion`, `gen_ai.prompt.version` (ADR-003), so Langfuse can aggregate eval scores when configured without runtime SDK coupling. |

### Localization & Currency Readiness (Cross-Cutting Note)

FinOps error surfaces and budget/usage UI strings are externalized through **i18next UI keys** backed by stable machine-readable backend error codes (`FINOPS_BUDGET_EXCEEDED`, `FINOPS_CURRENCY_MISMATCH`, `FINOPS_UNKNOWN_USAGE_LIMIT`), so localized frontends translate from codes and never parse prose messages. Budget currency is always an explicit ISO 4217 configuration value ([ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md)): user locale or language never implicitly overrides budget currency, and prompt/response language selection remains a separate concern from currency accounting. Multi-currency FX conversion is deferred by `DF-14` above.

## 5. Scope Decisions (`SD-xx`)

Requirements that depend on open decisions are marked `Scope: Undecided` and link the `SD-##`. Items marked **Blocking** must be decided before the named SUBSYSTEM pass can draft stable requirements. Resolved decisions remain recorded here with their governing ADR or RFC where one exists.

### Resolved — SD-01: Tenancy Model

- **Status:** **Resolved → [ADR-001](../adr/ADR-001-single-organization-tenancy.md)** (2026-11-30). The all-subsystem blocker is closed.
- **Decision:** A single Backstage installation represents a **single organization by default**. `tenantId` remains a **non-empty, opaque, required string** representing an administrative isolation boundary within that deployment. Standard installations use `"default"`; enterprise configurations may map it to a business unit, subsidiary, or regulated-domain namespace.
- **Identity contract:** [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) resolves `tenantId` strictly server-side through the Backstage backend auth/context resolver, using verified user entity claims, group membership, or Catalog namespace mapping. Raw client headers never establish tenancy.
- **Subsystem guarantees:** PostgreSQL/Mem0 queries, state, and vector namespaces enforce `tenantId` through RLS or composite partition keys. Token Broker KMS contexts, DEKs, and OAuth/PAT connection IDs are scoped to `(tenantId, principalId)`. Temporal propagates `tenantId` as an indexed search attribute and derived context header for admission quotas, rate limiting, and provider/driver routing overrides.
- **Rejected alternatives:** Multiple organizations per installation are rejected because core Backstage plugins lack cross-organization isolation and separate-IdP webhook/token demultiplexing is brittle. SaaS-hosted multi-tenancy is rejected because onboarding, billing, and multi-tenant control planes would create a standalone SaaS product and add heavy first-release risk.
- **Explicit non-goal:** Multi-organization SaaS hosting and multiple mutually untrusted organizations with separate IdPs inside one Backstage instance are out of scope.

### Resolved — SD-02: Temporal Worker Topology at Launch

- **Status:** **Resolved** (2026-11-30). The subsystem 02 blocker is closed, and **CF-01** is reconciled in favor of dedicated workers only. This product-scope decision is recorded directly here; no ADR is created for SD-02.
- **Decision:** At launch, the platform supports **dedicated out-of-process Temporal worker pools connecting to an external Temporal cluster only**. All workflow and Activity execution runs in those worker pools. The Backstage backend plugin operates strictly as a Temporal **client**, starting, signaling, querying, and otherwise controlling workflows through Temporal and streaming run events; it never hosts a worker or executes workflow or Activity code.
- **Local development parity:** Local development uses the existing Docker Compose stack to run the standard Temporal container alongside the other infrastructure dependencies, with dedicated worker processes connecting to that external service. Local development uses the same client/control-plane/worker separation as production.
- **Architecture contract:** [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) defines the dedicated-worker process boundary, artifact distribution, version routing, context hydration, lifecycle, and observability contracts. It contains no embedded or co-located fallback path.
- **Explicit non-goal:** Embedded Temporal mode—bundling a lightweight, single-process, SQLite-backed Temporal server inside or alongside the Backstage runtime for local development or low-volume production—is explicitly out of scope. Co-locating a Temporal worker inside the Backstage backend is also out of scope in every environment. The standard Temporal container in Docker Compose is an external service, not embedded mode.

### Resolved — SD-03: Long-Term Memory (Mem0) Dependency at Launch

- **Status:** **Resolved** (2026-11-30). The subsystem 05 launch-scope blocker is closed. This product-scope decision is recorded directly here; no ADR is created for SD-03.
- **Decision:** Mem0 is a **core platform dependency at launch**. The platform ships governed cross-run long-term memory powered by Mem0 alongside short-term session/checkpoint state and stateless RAG. These are complementary launch capabilities, not alternative memory modes.
- **Tenancy and governance:** Under [ADR-001](../adr/ADR-001-single-organization-tenancy.md) and [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md), every Mem0 memory namespace, vector partition, and retrieval/extraction operation must enforce the verified `tenantId` and applicable `principalId` / scope boundaries. Long-term memories are strictly isolated per administrative tenant; unscoped or cross-boundary access is denied.
- **Architecture contract:** [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) / [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) (Execution state, resume, and memory lifecycle; formerly planning "Proposed RFC #5") specifies the remaining Mem0 integration, execution/checkpoint/session lifecycle, cache placement, and `ArtifactSink` / blob claim-check persistence. Vector storage is separately resolved by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md): `@vectorstores` (default `@vectorstores/postgres`) owns document RAG, author vector operations, and large-output inspection, while Mem0 retains governed cross-run memory. This does not reopen the Mem0 launch decision.
- **Explicit non-goal:** A stripped-down launch mode without Mem0—session memory plus stateless RAG only—is explicitly out of scope.

### Resolved — SD-06: Goal-Reconciliation Mode

- **Status:** **Resolved → [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md)** (2026-12-03). The goal-reconciliation mode scope question is closed as **Launch (narrow opt-in first slice)**.
- **Decision:** Goal-reconciliation mode ships at launch as an **opt-in `.withGoalReconciliation()` wrapper** over ordinary workflows rather than a mandatory default execution mode. It enforces the approved immutable `GoalRevision` contract with a Temporal admission gate and independent predicate evaluation *(verify against truncated table text)*.
- **Scope boundary:** Broad autonomous loop behaviors beyond the narrow opt-in wrapper remain out of the launch slice and are governed by ADR-012 / RFC-007.
- **Traceability:** *(Add affected `Affects` column IDs here—e.g., `3.x.UR-xx` / `DF-xx` - as your table snippet cut off before the `Affects` and `Blocking?` columns).*

### Resolved — SD-09: MCP Support at Launch (Both Directions)

- **Status:** **Resolved → §9 `OOS-03`** (2026-11-30). The subsystem 04 and 07 MCP scope question is closed. This product-scope decision is recorded directly here; no ADR is created for SD-09. The exclusion is permanent: it is recorded in §9 (Out of Scope / Explicit Non-Goals), not as a deferral.
- **Decision:** Model Context Protocol (MCP) support is **permanently excluded in both directions** (§9, `OOS-03`). The platform neither consumes external MCP servers as tool providers nor exposes its own workflows, agents, tool registries, or capabilities as an MCP server.
- **Canonical tooling scope:** At launch, all agent tools and external integrations are authored and executed through the platform's native tool/capability registry, driver abstractions, and Temporal Activity model (CD-17). `CapabilityGateway` remains the governed dispatch point for those native capabilities.
- **Explicit non-goals (recorded in §9 as `OOS-03`):**
  - Consuming external MCP servers (local/stdio or remote/SSE/HTTP) as tool providers.
  - Exposing platform workflows, agents, tool registries, or capabilities as an MCP server, for either read or write capability.
- **Traceability:** `3.4.PL-14` (MCP server integration with digest pinning) and `3.4.UR-09` (custom write-capability MCP server authoring) are retained as stable capability IDs and excluded from launch scope by §9 `OOS-03`. MCP discovery material is retained only as historical design exploration, not an open launch question or launch requirement, and is not a post-launch commitment.

### Resolved — SD-10: Local and Browser Execution

- **Status:** **Resolved → [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md)** (2026-12-02). The local and browser execution scope question is closed, and **Conditional Proposed RFC #12** (*Hybrid cloud / local execution*) is **dropped** — no RFC is drafted for this excluded scope. The exclusion is permanent: it is recorded in §9 (Out of Scope / Explicit Non-Goals) as `OOS-07`–`OOS-09`, never planned and not a deferral.
- **Decision:** The Backstage IDP agentic workflow platform is strictly a **server-side / cloud-executed orchestration platform**, running on dedicated out-of-process Temporal worker pools per resolved SD-02 and [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). Workstation-local execution, local companion daemons, hybrid cloud/local Temporal task queues, `local-private` workstation model tiers, and browser automation are explicitly out of scope.
- **IDP vs. IDE division of responsibility:** the IDP (this platform) is purpose-built for durable, multi-step workflows operating across external/shared enterprise systems (VCS APIs, CI/CD, cloud infrastructure, observability, ticketing) with centralized RBAC, Token Broker credentials, and auditability. Developer-local tasks — inspecting uncommitted Git diffs, tailing local Docker container logs, running local shell commands, or using workstation-hosted local models — are naturally served by local IDE coding agents rather than remote IDP workflows.
- **Explicit non-goals (recorded in §9):**
  - `OOS-07` — Hybrid cloud/local Temporal routing and workstation companion processes (`3.2.UR-02`, `3.4.UR-06`): no local worker daemons, workstation heartbeats, workstation consent prompts, or local-to-cloud task failover.
  - `OOS-08` — Hybrid `local-private` workstation model tier (`3.3.UR-04.1`): no routing of workflow model calls to end-user developer machines.
  - `OOS-09` — Sandboxed browser automation capabilities (`3.4.UR-06`): no headless/sandboxed browser execution surface for scraping or driving legacy web UIs; integrations must use APIs/drivers.
- **Unaffected scope:** this resolution excludes workstation-attached execution and browser automation only. The separate server-side sandboxed container/microVM execution tier question (SD-11) is since resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): WASM driver sandboxing and platform-managed microVM orchestration are permanent non-goals (§9, `OOS-10` / `OOS-11`), and server-side command/build execution delegates to hardened containers or organization-approved isolated CI/execution runners.

### Resolved — SD-11: Sandbox Tier at Launch

- **Decision:** Explicitly Out of Scope for WASM plugin sandboxing and platform-managed microVMs. Third-party workflow authors and driver authors distribute capabilities as **standard Backstage plugins/packages** installed by the deploying organization into its Backstage backend and dedicated Temporal worker pools (resolved SD-02 / [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)). Because installed Node.js packages execute within the organization's worker runtime, the platform does **not** sandbox malicious plugin code at the language/VM level; vetting, reviewing, and approving installed plugins is explicitly the **deploying organization's responsibility**.
- **Resolution:** [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (trusted plugin distribution and execution boundary; direct decision, no RFC). Supporting guardrails: [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) immutable SHA/digest pinning for skill packs, `CapabilityGateway` policy/allow-list guardrails per [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md), and the `3.7.PL-15` driver contract & canary secret-leak test suites (interface conformance and egress hygiene, not a malicious-code sandbox).
- **Permanent non-goals:** §9 `OOS-10` (WASM third-party driver sandbox runtime) and `OOS-11` (platform-managed microVM orchestration — Firecracker/gVisor/custom hypervisors as a platform component). The conditional deferral `DF-03` is retired without renumbering the remaining `DF-*` rows.
- **Candidate workspaces (`3.4.UR-07` resolved):** repository builds, tests, and scripts never execute inside the Backstage control-plane process and never rely on a bare Git worktree as a security boundary; deployments delegate command/build execution to standard hardened containers or organization-approved isolated CI/execution runners with no ambient credentials, recording an immutable `EnvironmentProfile` (container image digest, resource limits, network policy, base revision).
- **Dropped RFC grouping:** Conditional Proposed RFC #11 (*Sandbox and verification isolation*) is dropped in `docs/PLANNING.md` and `docs/rfc/00-RFC-INDEX.md`. `3.4.UR-08` (grader protection & publication separation) remains linked exclusively to SD-06 (see §5.1).
- **Traceability:** `3.2.UR-02`, `3.3.UR-04.1`, and `3.4.UR-06` are retained as stable capability IDs and excluded from launch scope by §9 `OOS-07`–`OOS-09`. Local/browser execution material in discovery is retained only as historical design exploration, not an open launch question or launch requirement, and is not a post-launch commitment.

### Resolved — SD-12: Langfuse

- **Status:** **Resolved → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)** (2026-12-02). The Langfuse launch-role question is closed, and the tracing-hook portion of **CF-04** (`3.1.UR-06`) is reconciled with it; **BD-11 remains open** for the `.extend()` / `.addInterceptor()` consolidation mechanics under [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md).
- **Decision:** Langfuse is an **optional OTel exporter target (progressive enhancement)**. The core platform runs on Backstage, Temporal, and PostgreSQL with zero runtime dependency on Langfuse. Telemetry exports asynchronously out-of-band via standard OTLP HTTP/protobuf (`OTEL_EXPORTER_OTLP_ENDPOINT` → `/api/public/otel` when targeting Langfuse); Langfuse outages never block, fail, or retry Temporal activities.
- **Baseline telemetry contract:** All Temporal activities executing LLM calls or tool invocations emit W3C-propagated OpenTelemetry spans adhering to the OTel GenAI Semantic Conventions (`gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.prompt.version`), enriched with `tenantId`, `principalId`, `workflowRunId`, and `langfuse.trace.metadata.skillBundleVersion`. Egress/span redaction (`3.3.PL-05`) applies before span serialization. Trace deep-links (`3.6.PL-16`) correlate via explicit OTel `traceId` metadata — never assuming Temporal `workflowId` equals a Langfuse `traceId` — and are gated behind backend configuration (`observability.langfuse.baseUrl` or a configured trace viewer URL) with graceful fallback to copying the OTel `traceId` or linking to the Temporal UI. Explicit user feedback (thumbs up/down) is recorded as a first-class `Score` attached to a `traceId` (optional `observationId` / `sessionId`) via a backend feedback adapter that forwards to Langfuse when enabled and degrades to local audit/product feedback without failing when unconfigured.
- **CF-04 clarification:** the tracing-hook ban prohibits introducing a parallel proprietary APM/tracing callback API in core; it permits standard OTel instrumentation, domain child spans, Temporal OTel interceptors, and behavioral workflow lifecycle middleware.
- **Explicit non-goals (recorded in §9):** runtime Langfuse SDK prompt fetching (`langfuse.getPrompt()`) and Langfuse Prompt Management as a prompt CMS (`OOS-05`); Langfuse-hosted LLM-as-a-judge evaluation pipelines (`OOS-06`). SD-20 is resolved via [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md): platform-owned online evals deferred as `DF-17`, preserving the `EvalScore`/`Score` adapter seam.
- **Traceability:** `3.7.UR-02` is retained as a stable capability ID, resolved by ADR-003.

### Resolved — SD-13: Approval-Policy Authority

- **Status:** **Resolved → [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)** (2026-12-02). The approval-policy authority question and **CF-13** (policy engine) are closed.
- **Decision:** **Central platform policy** is the launch approval-policy authority, evaluated through a dedicated `PolicyEvaluator` interface backed natively by Backstage `PermissionsService` + validated `app-config` policy rules. Team and workflow definitions sit in a layered cascade where they may **only add stricter restrictions/approvals**, never weaken or bypass mandatory platform gates. Administrator kill switches sit at the absolute top of the cascade and override cached permissions and prior approvals.
- **External engines (CF-13):** OPA / Cedar / OpenFGA are **not required at launch**; they plug into the same async `PolicyEvaluator` seam post-launch without rewriting `CapabilityGateway`. This resolves 07 §Pending Compliance Sign-Offs item (b) (external policy engine vs. Backstage Permission Framework ownership for write approvals) in favor of the Backstage Permission Framework at launch with the external-engine seam preserved.
- **Traceability:** `3.4.UR-05.1` is retained as a stable capability ID, resolved by ADR-007 / RFC-400.

### Resolved — SD-14: Compliance Posture at Launch

- **Status:** **Resolved → [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)** (2026-12-02). The compliance-posture question is closed, together with **BD-09** (egress redaction model), **CF-02** (redaction reversibility), and **OWN-03** (redaction ownership). This converts Proposed RFC #7 (*Shared redaction policy and boundary enforcement*) to registered [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) in the cross-cutting block.
- **Decision:** **"Designed-For Regulated Deployments."** V1 ships operationally complete, policy-configurable technical controls designed for SOC-2 / HIPAA / FINRA *environments* — irreversible boundary redaction via the shared `RedactionEngine`, the WORM `AuditLogSink` pipeline with two acknowledgment states (`durably_recorded` vs. `worm_protected`), separation of duties, tenant isolation with RLS, `tenantId`-scoped envelope encryption, ZDR/sovereign routing configuration, retention sweepers, and erasure workflows — while making **no formal regulatory certification claims**. Certification is a property of a deployment (hosting, KMS, BAAs/DPAs, governance), not of the platform artifact. Requirements, docs, and UI use "designed for regulated deployments" phrasing only.
- **Deferrals:** reversible/ephemeral tokenization (`DF-10`), DSSE attestation (`DF-11`), automated PITR/DR drill orchestration (`DF-12`), and customer-managed BYOK key-rotation workflows (`DF-13`) are deferred with preserved seams. The `regulated` data class is honored by the redaction and routing controls; ZDR routing depth (`3.3.UR-04.2`) remains a subsystem-03 design item, not a compliance-claims blocker.
- **Traceability:** `3.7.UR-01` is retained as a stable capability ID, resolved by ADR-008 / RFC-004. The WORM/ack-mode deferrals recorded by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and the redaction-policy internals deferred by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) are now settled here.

### Resolved — SD-18: Skills Supply Chain

- **Status:** **Resolved → [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) and [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md)** (2026-12-02). The skills supply-chain scope question and the **OWN-08** ownership ambiguity are closed. This converts Proposed RFC #13 (*Skill and capability-pack trust lifecycle*) from conditional to active; the RFC is accepted into ADR-004.
- **Decision:** Git-managed workspace files and GitOps skill bundles are the **single source of truth for prompts and skills** (not a database CMS). Launch scope includes GitOps skill bundles, agent-authored skill PRs (branch-and-PR only, never direct `main` commits, with the taint guard), third-party capability-pack distribution under supply-chain governance, and tool-poisoning CI audits. Per-version observability analytics are achieved by stamping Git commit SHA / bundle version onto OTel span attributes (`gen_ai.prompt.version`, `langfuse.trace.metadata.skillBundleVersion`) with zero SDK coupling.
- **Supply-chain contract:** the Backstage Entity Provider requires external skill references to resolve to an immutable Git commit SHA or OCI digest (rejecting floating branches/tags), computes a SHA-256 content hash of the skill directory (and linked tool schemas) at discovery, and the agent runtime verifies that hash before mounting the skill into context. Skill packs follow the canonical `SKILL.md` + `scripts/` + `references/` + `assets/` layout with mandatory frontmatter (`name`, `description`, `compatibility`, `metadata`, `allowed-tools`) enforced by automated linting. CI admission gates enforce scanner-neutral policy checks (static script analysis, secret scanning, hidden-Unicode linting, semantic prompt-injection / tool-poisoning audit, immutable-pin verification) emitting SARIF/JSON reports that block merges automatically; no specific third-party scanner product is mandated in the architecture.
- **Ownership (OWN-08 resolved):** 01 owns the authoring surface (GitOps conventions, branch-and-PR authoring, inline-prompt escape hatch, plugin `skills/` layout); 03 owns progressive disclosure in the prompt; 04 owns the skill as a governed capability artifact (Entity Provider pinning, digest storage, runtime hash verification, `load_skill`); 05 owns nothing for skills (Git is the only authority); 07 owns the supply-chain CI gates, attestation, and SARIF/JSON report contract.
- **Fluent API escape hatch:** the fluent LLM call API supports an explicit inline prompt option (`default`) alongside `skillRef` for simple one-line prompts, with CLI-enforced guardrails (mutual exclusion, length ceiling, no tool schemas). The recommended plugin convention is top-level package `skills/<skill-name>/` exported as package assets (RFC-003 §6).
- **Cross-repository follow-up:** the platform CLI lives in a separate repository; the exact commands, SARIF/JSON output contract, and CI gate checks it must implement are specified in [RFC-003 §8](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md) and are a launch-blocking deliverable.
- **Traceability:** `3.1.UR-03` and `3.7.UR-05` are retained as stable capability IDs, resolved by ADR-004 / RFC-003.

### Resolved — SD-20: Evaluations

- **Status:** **Resolved → [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md)** (2026-12-03). The evaluations scope question is closed as **Launch (V1 baseline)** (formerly non-blocking).
- **Decision:** Evaluations ship at launch with a **V1 baseline** covering offline CI evals (`3.7.PL-16`), explicit user thumbs up/down feedback, and deterministic developer-trust KPIs (`3.7.UR-03`).
- **Deferred scope (`DF-17`):** Sampled online production LLM-as-a-judge evaluations and downstream PR-merge polling are **not required at launch** and are deferred to `DF-17` under ADR-013.
- **Traceability:** Affects sections `03`, `06`, and `07`; retains `3.7.PL-16` and `3.7.UR-03` as launch capabilities with post-launch items tracked under `DF-17`, resolved by ADR-013.

### Unresolved Scope Decisions

| ID | Decision | Affects | Blocking? |
| :-- | :-- | :-- | :-- |
| SD-04 | **Interaction channels at launch.** Backstage UI only, or also Slack, CLI, CI webhook clients, and email. | 06, 07, 04 | Blocking (06) |
| SD-05 | **Voice** (STT ingress, barge-in, voice output mode). | 02, 03, 06, 07 | No (likely isolated) |
| SD-07 | **Launch integrations and test fixtures.** Which of the default tool driver candidates and base intents in 04 §Default Driver Candidates & Base Intent Catalog ship, and what minimal non-production test-agent or workflow fixtures are needed to validate the Platform. Production Crew Suite agents belong to a separate project and are out of scope. Candidate defaults alone do not set launch scope. | 04, 06, release readiness | **Blocking** for release readiness; non-blocking for contract passes |
| SD-08 | **Token Broker day-one scope.** Providers that need `user` standing, and approval of KMS-encrypted server-side refresh-token storage. Custody options: [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md). | 04, 07 | Blocking (04) |
| SD-15 | **Advanced builder primitives:** `.addHypothesisFork`, `.addStreamingStep`, `.configureVersion` mid-flight migrations. | 01, 02, 06 | No |
| SD-16 | **Visualizer depth.** Which run-inspector and DAG widgets ship (06 §Dynamic Branch Highlighting through §Emergency Triage Alert Banner). | 06 | No |
| SD-17 | **Advanced memory.** Organizational knowledge promotion, self-healing memory, consolidation workflows, and learned user defaults. Repository/AST/code-graph indexing is no longer part of this decision: it is deferred by `DF-08` through [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). | 05, 02 | No (SD-03 is resolved; the remaining advanced features are separate scope decisions) |
| SD-19 | **Public stable surface.** Which SDK / IR (workflow intermediate representation) / API surfaces are semver-stable at first release, and the upgrade-evidence bar (CD-15). | 01, 02, 06 | Blocking for release readiness |
| SD-21 | **Release and rollout governance.** Staged agent rollouts and rollback, the four-stage model migration protocol, consecutive-failure auto-rollback. | 02, 06, 07 | No |
| SD-22 | **UX accelerators.** Speculative follow-ups, mention autocomplete, context collector, `/troubleshoot` meta-agent, intent routing, alert aggregation / quiet hours. Semantic virtual tool clustering is no longer part of this decision: it is permanently excluded by §9 `OOS-04` through [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). | 03, 04, 06 | No |

### 5.1 SD-06 Goal-Reconciliation Detailed Scope Map (Resolved → ADR-012 / RFC-007)

> **Resolution (2026-12-03):** SD-06 is resolved as **Launch — narrow opt-in first slice**, governed by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md) (registering planning Proposed RFC #10). The settled 12-item scope map below records the launch boundary; the historical decision list and source tables are retained for context.

Two incoming notes feed SD-06, and they cover different ground:

- `AGENT_RECONCILIATION_CONTROLLER_KAZI.md` analyzes Kazi, an external outer-loop reconciliation controller. It recommends adding a narrow goal-reconciliation capability inside the platform, not reproducing Kazi.
- `PLATFORM_MISSING_FEATURES.md` is a gap analysis of the V1 rough-in, numbered P0–P17. Only P0–P2, plus the reconciliation-specific parts of P3–P5, describe the reconciliation controller. The other items are general platform capabilities that ordinary workflows need whether or not reconciliation ships.

SD-06 therefore decides only the reconciliation-specific work below. The general items are mapped to the subsystem lists and other `SD-xx` entries that own their scope.

**Decisions SD-06 must settle**

1. **Ship or not.** Does the first release include the opt-in reconciliation mode, or only standard authored workflows?
2. **First slice, if shipped.** The Kazi analysis recommends starting narrow: one class of repository change with independently executable checks; a human-authored or reviewed contract; one serial goal workflow with a single test/command verifier; and a verified candidate patch as the result, with no automatic merge or deployment. Remote/live predicates, governed publication, parallel goals, and resource leases would follow only when needed.
3. **Scale gate.** Must broad use or automated publication first pass a preregistered comparison against the direct-agent path? Kazi's own small evaluation showed no cost or acceptance advantage, and one converged candidate failed independent review. `converged` means the declared checks passed; it does not prove correctness.

If SD-06 is still undecided during passes 01 and 02, those passes must not preclude it: reconciliation is an opt-in wrapper over ordinary workflows, not a separate engine (01 §Opt-In Goal Reconciliation Mode Over Fluent Workflows).

**Settled scope map (items 1–12, resolved 2026-12-03 → ADR-012 / RFC-007):**

1. **Runtime-validated goal contract & canonical revision digests (P0).** `defineGoalContract` proposals (human-authored or agent-drafted) are validated at runtime and instantiated into immutable `GoalRevision`s carrying a canonical SHA-256 digest over target identity (`entityRef`, `baseCommit`, `allowedPaths`), non-empty acceptance and guard predicate definitions, pinned verifier versions, the `EnvironmentProfile`, and FinOps/iteration budgets (RFC-005); any material change creates a new revision requiring fresh approval. Sources: 01 §Runtime-Validated Goal Contract & Canonical Revision Digests (P0); 06 §Goal Revision Approval Provenance & Mid-Run Change Governance (P0).
2. **Temporal admission gate on the approved digest (P0).** Temporal verifies the approved `GoalRevision` digest and current caller/policy authorization (RFC-201, RFC-400) at workflow start and on every resume, failing closed; prompts, Mem0 memories (SD-03 / RFC-501), and workflow compilation never constitute approval. Source: 02 §Reconciliation Admission Gate on Approved Contract Digest (P0).
3. **Predicate providers over existing capabilities (P1).** Approved, typed verification adapters layered over existing platform capabilities (`scm`, `ci`, `scorecards`, Backstage Catalog, isolated command/test runners) — no third extension point in V1 — returning `pass | fail | error | unknown` with evidence bound to `candidateDigest`, `verifierVersion`, `environmentProfile`, and observation timestamp, stored via `ArtifactSink` (RFC-501). Sources: 04 §Independent Predicate Verifier Contract & Bound Evidence Metadata (P1); 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 05 §External Evidence Artifact Storage for Verification Runs (P1).
4. **Full-vector convergence & staleness invalidation (P1).** Convergence requires a non-empty predicate vector where every acceptance and guard predicate passes against the exact same `candidateDigest` and `EnvironmentProfile`; `error` and `unknown` never count as `pass`; every repair invalidates prior evidence and triggers a full-vector re-run; the shared `PredicateEvaluator` / `ctx.observations` contract explicitly rejects empty result sets. Sources: 02 §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules (P1); 01 §Goal Reconciliation Contracts & Predicate Vectors.
5. **Bounded outer loop, single loop owner & honest stop taxonomy (P2).** The Temporal outer loop is the sole loop owner (inner step-level stop-hook repair loops disabled); repair dispatch receives only the approved `GoalRevision` plus actionable failure evidence — never raw full-run transcripts; hard caps (`maxIterations`, `maxDispatches`, `maxElapsedMs`, `maxCostMicros` per RFC-005) are separate from deterministic no-progress stuck detection; terminal outcomes are strictly `converged` (*"declared checks passed"*, never accepted/landed work), `stuck`, `over_budget`, `error`, or `cancelled`. Sources: 02 §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2); 03 §Scoped Repair Dispatch Inputs (P2); 03 §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails; 07 §Logical-Run Multi-Dimensional Budget Accounting (P2).
6. **Grader & workspace isolation (P4, P9).** Guard predicates and held-out checks execute outside the repair agent's write access in ADR-011 delegated hardened containers or organization-approved isolated CI/execution runners with no ambient credentials and an immutable `EnvironmentProfile`; degraded isolation is recorded to `AuditLogSink` (RFC-004). Sources: 04 §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4); 04 §Reproducible Execution Environment Profiles & Sandbox Provisioning (P9); 07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4); 01 §Explicit Environment Profile & Multi-Repo Scope Declaration (P9).

7. **Strict verification vs. publication separation (P4).** Convergence produces a verified candidate plus bound evidence bundle (`ArtifactRef` per RFC-501) only; PR creation, merge, or deployment requires a separate, explicitly authorized capability invocation (RFC-400) with pre-retry reconciliation on uncertain external outcomes. Sources: 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 06 §Backstage Governance, Approval UI & Catalog Resolution; 01 §Opt-In Goal Reconciliation Mode Over Fluent Workflows.
8. **Durable lifecycle controls & run projections (P3, P6).** `RunStore` reconciliation projection fields (`goalRevisionId`, `phase`, `iteration`, `stopReason`, `candidateDigest`, `evidenceRefs` per RFC-501), full-lifecycle run control APIs, cascading cancellation to child processes/containers, and reactive triggers bound only to pre-approved `GoalRevision`s. Sources: 02 §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3); 06 §Post-`202 Accepted` Run Lifecycle Control Plane & Notifications (P3); 06 §Governed Reactive Event & Webhook Triggers (P6).
9. **Operator surfaces & supervision milestones (P5, P8).** Goal revision review/approval UI, operator iteration timeline (predicate vectors, repairs, FinOps spend including `UNKNOWN` usage, `ArtifactRef` evidence, stop reason), auditable `stuck`/escalation notifications, and progress reported as operational milestones — never raw chain-of-thought. Sources: 06 §Operator-Visible Iteration Timeline & Evidence Inspection Surface (P5); 03 §Operational Action Events Over Raw Chain-of-Thought Exposure (P8).
10. **Ten-point invariant acceptance-test matrix.** Empty predicate vectors cannot converge; `pass`/`fail`/`error`/`unknown` are strictly distinct; guard regressions are caught on later iterations; identical failing predicate sets stop `stuck`; retries/crashes never reset budgets or duplicate publication; candidate changes invalidate evidence; grader tampering cannot produce `pass`; cross-tenant memory/artifact access is denied; cancellation terminates all child processes/containers; self-assertion alone never passes. Source: 07 §Reconciliation Platform Invariants, Budgets & Comparative Evals.
11. **Preregistered pre-scale comparative evaluation gate.** Before scaling reconciliation to broad workloads or enabling automated publication, a preregistered comparative evaluation against single-pass direct-agent execution (identical models, tools, isolation, and graders) must measure landed acceptance rate, false-success rate, total cost including `UNKNOWN` usage, and elapsed/human-supervision time. SD-20 is resolved via [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md) (continuous production eval governed there; `DF-17`); this gate remains distinct. Sources: 07 §Reconciliation Platform Invariants, Budgets & Comparative Evals; 07 §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking (P5).
12. **Deferred scale dimensions.** Parallel goal repairs, multi-goal orchestration, and distributed resource leases / fencing tokens are deferred as `DF-15` (§4); policy auto-approved goal revisions and autonomous recurring operational goals are deferred as `DF-16` (§4) — launch requires explicit human/control-plane approval of every concrete `GoalRevision`. Sources: 02 §Durable Reconciliation Loop, Temporal Isolation & Recovery; the scope tables below.

**Reconciliation-specific work (scope follows SD-06)**

| # | Actionable item | Owner | Source |
| :-- | :-- | :-- | :-- |
| 1 | **Goal contract.** Runtime-validated `GoalRevision` with target and edit scope, a non-empty set of uniquely identified acceptance and guard predicates, and explicit budgets. It has a canonical digest; any material change creates a new revision. | 01 | 01 §Goal Reconciliation Contracts & Predicate Vectors; 01 §Runtime-Validated Goal Contract & Canonical Revision Digests (P0) |
| 2 | **Approval and admission.** Record approver, time, and policy with the digest. The workflow verifies an approved, untampered digest at start and on resume. Model-drafted criteria are proposals until approved; prompts, memories, and workflow definitions never authorize a contract. | 06 (approval), 02 (gate), 03 (drafting) | 06 §Goal Revision Approval Provenance & Mid-Run Change Governance (P0); 02 §Reconciliation Admission Gate on Approved Contract Digest (P0); 03 §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails |
| 3 | **Predicate provider contract.** Pluggable, schema-validated providers return `pass`, `fail`, `error`, or `unknown`, with evidence bound to the candidate digest, verifier version, environment, and observation time, and stored by reference. | 04 (contract), 05 (evidence storage) | 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 04 §Independent Predicate Verifier Contract & Bound Evidence Metadata (P1); 05 §External Evidence Artifact Storage for Verification Runs (P1) |
| 4 | **Convergence rules.** Converge only when the vector is non-empty and every acceptance and guard predicate passes for the same candidate and environment. `error` and `unknown` are never success. Re-run the full vector after each repair; a changed candidate invalidates prior evidence. | 02 | 02 §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules (P1) |
| 5 | **Bounded outer loop.** Baseline, then repair dispatch with only the contract and actionable failure evidence, then re-observation, repeated within budgets. Stop as `converged`, `stuck`, `over_budget`, `error`, or `cancelled`, never on the agent's own completion claim. Separate transient observation errors, actionable failures, and terminal configuration errors. | 02 (loop), 03 (repair inputs) | 02 §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2); 02 §Durable Reconciliation Loop, Temporal Isolation & Recovery; 03 §Scoped Repair Dispatch Inputs (P2) |
| 6 | **Grader protection.** Guards and held-out checks run outside the repair agent's write access, in an isolated environment. A worktree is not a sandbox; record any degraded isolation. SD-11 is resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): isolation is provided by delegated standard hardened containers or organization-approved isolated CI/execution runners with an immutable `EnvironmentProfile` — no platform-managed sandbox tier. | 04, 07 | 04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; 04 §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4); 07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4) |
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
| P4 / P9 | Isolated candidate workspaces and reproducible execution-environment profiles. | Resolved: SD-11 → [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (04). Workspaces delegate to standard hardened containers or organization-approved isolated CI/execution runners with no ambient credentials and an immutable `EnvironmentProfile`; platform-managed microVMs are permanently out of scope (§9, `OOS-11`). Needed by reconciliation item 6 if SD-06 includes code-repair goals. |
| P5 (general) | Run history in the inspector; run projections correlated with traces and metrics. | Proposed Launch: 06, 07. |
| P6 | Governed, deduplicated event triggers bound to approved definitions; tenant admission and queue capacity limits; no second fleet scheduler. | Proposed Launch: 01, 02, 06; single scheduler is Confirmed Direction (§3.2). |
| P7 | Durable sessions spanning runs; list, reopen, and follow-up runs; idempotent steering; re-authorization on every action and surface handoff. | Proposed Launch: 02, 05, 06. Non-Backstage channels: SD-04. |
| P8 | Live supervision feed and intervention at durable checkpoints; operational milestones rather than raw chain-of-thought. | Proposed Launch: 02, 03, 06. |
| P10 | Bounded child runs with depth, count, and budget limits; no inherited authority. | Proposed Launch: 01, 02 (OWN-06). |
| P11 | User-managed schedules bound to approved definitions, with run history and per-tenant quotas. | Proposed Launch: 01, 06 (OWN-11). |
| P12 | Immutable revision identity; offline regression replay; online evals; staged rollout and rollback. | Proposed Launch: 01, 07. Resolved: SD-20 ([ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md); online evals deferred `DF-17`). Unresolved: SD-21 (staged rollout/rollback, separate). |
| P13 | Durable waits for external operations with callbacks, bounded polling, and final status verification. | Proposed Launch: 02 (see also 04 §Async External Operation Handles & Status Verification Contract (P13); 06 §Authenticated Provider Callback Ingress for Async Operations (P13)). |
| P14 | Just-in-time credential resolution; a `reauth_required` pause with verified resume; no fallback to broader credentials; separate audit facts for actor, credential standing, and approval. | Proposed Launch: 02, 04, 06 (CD-08; BD-05; [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)). Token Broker providers: SD-08. |
| P15 | Versioned session compaction checkpoints, separate from Mem0 and `continueAsNew`. | Proposed Launch: 03, 05. |
| P16 | Worker drain and rollout, queue capacity limits, fleet-health visibility, and abandoned-run recovery. | Proposed Launch: 02, 06, 07. Dedicated-worker topology resolved by SD-02; see [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). |
| P17 | Explicit overlap, timezone and jitter, bounded catch-up, and pause-on-failure policies, with skipped and recovered occurrences in history. | Proposed Launch: 01, 02, 06. |

## 6. Conflicting Notes (`CF-xx`)

Each conflict must be resolved by a `RFC-###` / `ADR-###` (architectural) or an `SD-##` (scope) before dependent requirements can be `Launch`.

| ID | Conflict | Side A | Side B | Resolution path |
| :-- | :-- | :-- | :-- | :-- |
| CF-01 | **Worker placement (resolved)** | Historical, superseded proposal: embedded worker inside the Backstage backend for dev / low volume | Dedicated out-of-process worker pools only, connected to an external Temporal service: 02 §Standalone Temporal Worker Microservice; 02 §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only; 06 §Headless Control-Plane vs. Worker Pod Separation | **Resolved by SD-02** → BD-04; [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md). No embedded worker or bundled Temporal server fallback. |
| CF-02 | **PII / PHI redaction reversibility (resolved)** | Reversible session-scoped tokenization proxy in `ModelExecutor`: 03 §Reversible PII / PHI Tokenization Proxy | Explicit ban on reversible vaults: 07 §Irreversible Egress Redaction & Ban on Re-Identification Vaults | **Resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) and [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md):** irreversible-only redaction at launch (`STRICT_REDACT`, zero vaults); reversible tokenization deferred as DF-10 with the `mode` seam and placeholder grammar preserved. |
| CF-03 | **Circuit breakers** | Distributed three-state breakers in Redis/PostgreSQL: 04 §Distributed Capability Circuit Breakers; 03 §Model-Agnostic Failover Router, Redis Circuit Breakers; 01 §`.configureResilience`; 02 §Temporal `RetryPolicy` Compilation & Fast-Fail Circuit Breaking | Ban on distributed breakers in favor of local cooldowns: 07 §Lightweight Local Cooldowns; 03 §Local Per-Model Cooldowns; 04 §Local Failure-Count Cooldowns | BD-10; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| CF-04 | **Lifecycle hooks vs. tracing-hook ban (tracing-hook portion resolved)** | `.addInterceptor()` / `.extend()` lifecycle middleware (01); Langfuse bridge (07 §Unified Observability; §Self-Hosted Langfuse Trace Anatomy) | No custom tracing/APM hooks: 06 §No Custom APM/Tracing Extension Points; 07 §OpenTelemetry Standardization | **Tracing-hook portion resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) (with resolved SD-12):** the rule prohibits a parallel proprietary APM/tracing callback API in core while permitting standard OTel instrumentation, domain child spans, Temporal OTel interceptors, and behavioral workflow middleware; Langfuse integrates via the OTel exporter only. The `.extend()` vs. `.addInterceptor()` consolidation mechanics remain open → BD-11; [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |
| CF-05 | **Secret storage** | No vendor KMS SDKs in core; environment-injected secrets: 07 §Environment-Driven Credentials Policy | KMS envelope-encrypted `CredentialStore` for OAuth tokens: 04 §`CredentialStore` Interface; 04 §Open Architectural Decisions #1 | Reconcilable via a pluggable KMS port → SD-08 + BD-05; [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |
| CF-06 | **Vector backend (resolved)** | Qdrant as primary production backend via `@vectorstores/*`: 05 §Database-Agnostic RAG Abstraction Layer | Converged PostgreSQL + `pgvector` substrate: 05 §Converged Storage Substrate; 05 §Mem0 Integration Architecture | **Resolved by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md).** `@vectorstores` is separate from Mem0, `@vectorstores/postgres` (`pgvector`) is the default launch driver, Qdrant and other drivers remain pluggable, and every operation enforces verified `tenantId`. Fluent vector operations and large-output inspection execute in Temporal Activities. Catalog/TechDocs semantic retrieval is `DF-07`; source/AST/code-graph indexing is `DF-08`; semantic tool clustering is `OOS-04`. |
| CF-07 | **Memory taxonomy (resolved)** | Three-tier hierarchy: 05 §Three-Tier Memory Hierarchy; 05 §Three-Tier Scoped Memory Hierarchy | Five-type / five-tier architecture: 05 §Five-Type Memory Architecture; 05 §Mem0 Integration Architecture | **Resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md):** scope axis and type axis are orthogonal — three axes (dataflow horizon, scope-hierarchy tuple, memory type with prompt eligibility); `Trace` is never prompt-injected. |
| CF-08 | **Run stream wire protocol (resolved)** | `AgentEvent` v2 frames: 06 §SSE Asynchronous Error Propagation; 03 §Node-Level Token Usage | AI SDK UI Message Stream Protocol over Redis Streams: 06 §Frontend/Backend AI SDK Package Split. Zod `AgentStreamPart` union: 06 §Typed Discriminated-Union SSE Protocol; 03 §Mapping AI SDK 7 Stream Events | **Resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md):** the versioned, Zod-validated `AgentStreamPart` discriminated union over standard SSE is canonical; the raw AI SDK UI Message Stream Protocol is rejected on the wire (translated in-worker by `ModelExecutor`, reasoning stripped); `AgentEvent` v2 error semantics are absorbed as typed `run.error` / `usage.recorded` variants; PostgreSQL `run_events` is the durable log with monotonic `seq`, Redis/in-memory fan-out is best-effort only (ADR-006). |
| CF-09 | **Side-effect / autonomy taxonomy (resolved)** | `effect: read | write | destructive` + `reversibility`: 04 §Recommended Tool Architecture; 04 §Provider-Independent Tool IDs & Effect Classification | `READ | REVERSIBLE_STAGE | DESTRUCTIVE_MUTATION`: 04 §Three-Tier Capability Side-Effect Risk Classification; 02 §Automatic Temporal Suspension on `DESTRUCTIVE_MUTATION`. Four-tier autonomy: 04 §Four-Tier Progressive Autonomy; 04 §Tiered Autonomy by Reversibility | **Resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md):** orthogonal `CapabilityDescriptor` base fields (`effect`, `reversibility`, `mode`, `riskFloor`, `standing`, `slotProvenance`, `dataClass`, `trustTier`) with policy-derived dispositions; legacy enums become derived labels, not normative taxonomies. |
| CF-10 | **Capability category count** | 20 → 22 → 24 → 26 → 28 categories across successive 04 headings | - | CD-16 fixes the three standardized category IDs; the 04 SUBSYSTEM pass + SD-07 still resolve the total count and launch set. |
| CF-11 | **Checkpoint authority (resolved)** | Temporal is execution authority; SQL is a rebuildable projection: 02 §Temporal Execution Authority (P3) | `CheckpointStore` holds resumable orchestration state, optionally in Redis with sliding TTL: 05 §Decoupled Runtime Persistence Contracts; 05 §Short-Term Checkpoint Store Schema; 02 §Append-Only Checkpoints & Resume Version Validation; 02 §Two-Tier Mutations & Reversible Saga Checkpoints | **Resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md):** Temporal is the sole execution and resume authority; the standalone `CheckpointStore` contract is retired and `.checkpoint(name, data?)` survives as a `RunStore` + `ArtifactSink` milestone primitive with no rewind semantics. |
| CF-12 | **Package naming** | `plugin-agent-orchestrator-common` / `agent-drivers` (01); `@ai-crew-suite/plugin-platform-node` / `plugin-kernel-backend` (01 §Stale `ONBOARDING.md`); `core-node` / `core-backend` (06); `@internal/agent-core` (03, 07); `@ai-crew-suite/temporal-worker` (02) | `.ai-rules/prompts/general-instructions.md` describes `plugins/backend/` and `plugins/frontend/`, but the repository currently has `plugins/platform-backend/`, `plugins/platform-node/`, etc. | CD-03: requirements name contracts only. Package boundaries are decided in BD-08 and the implementation plan. |
| CF-13 | **Policy engine (resolved)** | Backstage `PermissionsService` only (06, 07 §Anti-IDOR) | External OPA / Cedar / OpenFGA: 04 §Hybrid Auth Matrix; 07 §Shift-Left Policy-as-Code; 06 §Dynamic Enterprise Policy | **Resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) and [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md) (with SD-13):** central platform policy via native `PermissionsService` + `app-config` rules at launch, behind a pluggable `PolicyEvaluator` seam; external engines plug in post-launch without gateway rewrites. |
| CF-14 | **Clarification primitive naming** | `ask_clarification`: 02 §Zero-Compute Clarification Suspension; 03 §Ambiguity Containment | `ask_questions`: 02 §Mid-Turn Interactive Clarification Pause; 03 §Structured Clarification Tool | 03 SUBSYSTEM pass (treat as duplicate; choose one contract) |

**Resolved during kickoff (not a conflict):** Backstage `coreServices.scheduler` handles internal housekeeping, and Temporal Schedules handle user / workflow runs (06 §Schedule Management & Static Control-Plane Housekeeping Split is consistent with 02 §Single-Scheduler Discipline).

- **`CF-01`, worker placement (resolved by SD-02):** historical notes conflicted over running the Temporal worker inside Backstage. The launch topology is dedicated out-of-process workers only, connected to an external Temporal service; neither workers nor a Temporal server run inside Backstage.
- **`CF-06`, vector backend (resolved by ADR-002 / RFC-500):** Mem0 owns governed cross-run memory, `@vectorstores` owns document RAG, author-defined vector operations, and large-output inspection, and direct Catalog APIs own exact structured entity lookup. `@vectorstores/postgres` (`pgvector`) is the default launch driver with driver pluggability and mandatory tenant isolation. Artifact/blob claim-check lifecycle is owned by [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) / [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) (formerly "Proposed RFC #5"); BD-02 and CF-07 are now closed by that decision, while the remaining SD-17 items stay open.
- **`CF-02`, redaction (resolved by ADR-008 / RFC-004):** a reversible PII tokenization proxy was proposed while another note banned reversible vaults; V1 ships irreversible-only redaction and defers reversible tokenization as DF-10.
- **`CF-03`, failure handling:** distributed circuit breakers are proposed, while the coding standards ban them in favour of local cooldowns.
- **`CF-08`, stream format (resolved by ADR-010 / RFC-006):** three competing formats for the run event stream were reconciled into the canonical Zod `AgentStreamPart` discriminated-union SSE protocol; the raw AI SDK UI Message Stream Protocol is rejected on the wire, and `AgentEvent` v2 structured-error semantics are absorbed into typed `run.error` / `usage.recorded` variants.
- **`CF-09`, tool risk levels (resolved by ADR-007 / RFC-400):** four competing ways to classify tool side effects and autonomy were reconciled into orthogonal `CapabilityDescriptor` base fields with policy-derived dispositions rather than a single overloaded enum.
- **`CF-11`, resume state (resolved by ADR-006 / RFC-501):** the notes said Temporal is the source of truth for execution, but `CheckpointStore` (optionally in Redis) also held resumable state. Temporal is now the sole execution and resume authority; `CheckpointStore` is retired and `.checkpoint()` is a milestone primitive, not a resume cursor.

### CF-07 (Resolved → ADR-006 / RFC-501)

> **Resolution (2026-12-02):** CF-07 is resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md). The competing models below were reconciled as **orthogonal dimensions**, exactly the hypothesis recorded in the table: a *dataflow horizon* axis (the three-tier lifecycle), a *scope hierarchy* axis (the three scope tiers generalized to `(tenantId, principalId, agentId, entityRef?, sessionId?, runId?)`), and a *memory type & prompt eligibility* axis (the five types, with `Trace` strictly forbidden from raw prompt injection). The historical analysis is retained for context.

CF-07 is unresolved because the discovery documents describe **different memory classification systems**, and it has not yet been decided whether they are alternatives or orthogonal dimensions.

#### The competing models

1. **Three-tier lifecycle / storage hierarchy**
   Hot working memory → Temporal checkpoints → distilled cross-session Mem0 memory: `05-context-memory-and-rag.md:193-214`.
2. **Three scope tiers**
   Principal / user memory → entity / system memory → run / session scratchpad, with different access and retention rules: `05-context-memory-and-rag.md:767-790`.
3. **Five memory types**
   Policy, Preference, Fact, Episodic, and Trace, each with different retrieval, mutability, and persistence rules: `05-context-memory-and-rag.md:335-353`.

The requirements table captures this conflict as “three-tier hierarchy” versus “five-type / five-tier architecture,” with the proposed resolution that **scope and type may be orthogonal**: `RELEASE-SCOPE.md:602`.

#### What the actual issue is

The documents have not yet established the canonical contract for:

- whether “tier” means **storage / lifecycle**, **scope**, or **memory type**;
- which types may be retrieved into prompts;
- which types use Mem0 versus `SessionStore`, PostgreSQL, or audit storage;
- how `(tenant, user, agent, entity, run)` scope interacts with each type;
- promotion, retention, invalidation, and right-to-forget behavior.

For example, `Trace` memory is explicitly audit / replay-only and must not be injected raw into prompts, while `Fact` and `Episodic` memory can participate in semantic retrieval: `05-context-memory-and-rag.md:338-353`.

So CF-07 is not saying the platform lacks a memory design. It says the design has **multiple overlapping taxonomies whose relationship and normative API / storage model still need to be resolved**. The planning document identifies it as a likely direct reconciliation alongside execution state, session/checkpoint storage, and vector backend decisions: `PLANNING.md:449-451`.

## 7. Architectural Boundary Decisions (`BD-xx`)

These boundaries change subsystem contracts. The **first** SUBSYSTEM pass that depends on a boundary creates the `RFC-###` in its own RFC block, using the suggested slug. Later passes append their dependent `REQ-###` IDs to that existing entry. **Blocks drafting** means the named pass will produce mostly `Undecided` requirements until the boundary is proposed.

| ID | Boundary | Suggested Slug | Expected First Pass | Blocks Drafting Of | Related |
| :-- | :-- | :-- | :-- | :-- | :-- |
| BD-01 | **Determinism boundary and retry semantics.** What runs in workflow code vs. Activities, and how Activity retries, idempotency keys, and tool-level `isError` results interact. Replay-safe does not mean exactly-once external writes. | `determinism-boundary` | 01 | 01, 02, 03, 04 | CD-04; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| BD-02 | **State and memory lifecycle (resolved).** Execution authority (Temporal) vs. product records and projections (PostgreSQL) vs. `CheckpointStore` / `SessionStore` (which can drive resume?) vs. long-term memory (Mem0) vs. ephemeral cache (Redis) vs. `ArtifactStore` / blob claim-check persistence. Vector backend placement is resolved separately by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md). | `state-resume-and-memory-lifecycle` | 02 | 02, 05, 06 | **Resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)** (registers planning "Proposed RFC #5"): Temporal sole execution/resume authority, `RunStore` hybrid per-column ownership, `CheckpointStore` retired, `ArtifactSink` claim-check envelope, PostgreSQL system of record with ephemeral-only Redis, orthogonal memory taxonomy, Mem0 write-gates and async erasure, upcasters, sweepers. Closes CF-11, CF-07, OWN-01, `3.5.UR-03`, `3.5.UR-04`, and the checkpoint-authority half of `3.2.UR-01`; consumes resolved SD-03; defers SD-14 (WORM/audit archival) to Proposed RFC #7. |
| BD-03 | **Fluent API type inference.** What `.addStep()` carries forward, and what `.addChoice()` / `.addParallelForEach()` guarantee at branch joins. Proved with compile-pass and compile-fail examples. | `fluent-api-type-inference` | 01 | 01 | - |
| BD-04 | **Control-plane / worker deployment boundary.** SD-02 fixes dedicated out-of-process workers against an external Temporal service; the remaining boundary covers the `graphIR` vs. `handlers` split, revision routing, context hydration, and lifecycle across processes. | `control-plane-worker-topology` | 02 | 02, 06 | CF-01 and SD-02 (resolved); [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) |
| BD-05 | **Identity and tenant context across Temporal.** Which principal and tenant identifiers may enter workflow args and history, how the tool boundary gets fresh, narrowly scoped authority (Token Broker / OBO), and behavior on mid-run revocation. No live Backstage credentials in history. | `identity-and-tenant-context` | 02 | 02, 04, 06, 07 | SD-08, CF-05; [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (resolved tenancy); [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |
| BD-06 | **Run event / stream protocol (resolved).** Canonical event schema, sequence cursors, persistence for replay-to-live, and the mapping to the frontend rendering protocol. | `canonical-run-event-and-stream-protocol` | 03 | 03, 06 | **Resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)** (registers planning "Proposed RFC #9"): versioned Zod `AgentStreamPart` discriminated-union SSE wire protocol (raw AI SDK UI Message Stream rejected on the wire), PostgreSQL `run_events` with monotonic per-`runId` `seq` + ephemeral composite-cursor deltas over best-effort Redis/in-memory fan-out (ADR-006), race-free `Last-Event-ID` replay-to-live with anti-IDOR authorization, typed `run.error` frames, mandatory ADR-008 redaction gate. Closes CF-08 and `3.6.UR-01`. |
| BD-07 | **Capability side-effect and autonomy taxonomy (resolved).** One classification that drives approval, checkpointing, batching, and hypothesis-branch restrictions. | `capability-governance-effects-and-delegated-authority` | 04 | 02, 03, 04 | **Resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)** (registers planning "Proposed RFC #6"): orthogonal `CapabilityDescriptor` fields, central-first policy cascade with `PolicyEvaluator` seam, top-of-cascade kill switches, two-phase execution with digest-bound approvals, single-responder HITL settlement, monotonic child-run narrowing. Closes CF-09, CF-13, SD-13, OWN-04, the authority/security portion of OWN-06, and `3.4.UR-01`; adds DF-09. |
| BD-08 | **Framework-agnostic core boundary.** Which contracts must be free of Backstage, Temporal, and AI SDK imports (authoring SDK, reasoning core), enforced by architecture lint. | `framework-agnostic-core` | 01 | 01, 03, 06 | CF-12; 07 §Zero-Framework Core Package Boundary; [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |
| BD-09 | **Egress redaction model (resolved).** Reversible vs. irreversible, and its placement across `ModelExecutor`, `CapabilityGateway` output, SSE egress, telemetry, and persistence. | `shared-redaction-policy-and-boundary-enforcement` | 03 | 03, 04, 06 | **Resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)** (registers planning "Proposed RFC #7"): irreversible-only `STRICT_REDACT` at launch (CF-02 closed; tokenization deferred DF-10), one central `RedactionEngine` (07) plus five boundary adapters, "Designed-For Regulated Deployments" posture (SD-14 closed), policy-driven WORM `AuditLogSink` with two acknowledgment states. Closes OWN-03; adds DF-10, DF-11, DF-12, DF-13. |
| BD-10 | **Resilience model.** Local cooldowns vs. distributed breakers vs. Temporal retry policy, for model calls and capabilities. | `resilience-and-backpressure` | 03 | 03, 04 | CF-03; [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| BD-11 | **Extension and middleware model.** Builder `.extend()` / `.addInterceptor()`, Temporal interceptors, mandatory platform interceptors, and the no-custom-tracing rule. The no-custom-tracing rule itself is settled by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) (parallel proprietary APM/tracing callback APIs are banned; standard OTel instrumentation and behavioral middleware are permitted); this boundary remains open only for the `.extend()` vs. `.addInterceptor()` consolidation mechanics and the mandatory-interceptor set. | `workflow-middleware-model` | 01 | 01, 02, 06 | CF-04 (tracing-hook portion resolved by ADR-003); [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) |

---

## 8. Unclear Ownership (`OWN-xx`)

The SUBSYSTEM pass named under **Proposed Owner** holds the canonical requirements. Other passes link to them or raise `[CONTRACT-STUB]`s.

| ID | Concern | Appears In | Proposed Owner | Rationale |
| :-- | :-- | :-- | :-- | :-- |
| OWN-01 | Checkpoints (resume state, saga baselines) — **resolved** | 02, 05 | 01: `.checkpoint(name, data?)` DSL semantics (milestone, not restore point). 02: idempotent milestone Activity execution and reconciler column classification. 05: `RunStore` milestone events and `ArtifactSink` snapshot persistence. | Resolved by BD-02 → [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md): standalone `CheckpointStore` retired; Temporal is the sole resume authority |
| OWN-02 | Budgets and FinOps ledger — **resolved** | 01 (`.configureFinOps`), 02 (spend ledger), 03 (metering), 05 (`FinOpsLedgerStore`), 06 (usage API), 07 (accounting) | 07: canonical `FinOpsLedgerEntry` schema, decimal-safe `Money` micro-unit math, `UNKNOWN` usage invariants, multi-dimensional budget rules. 03 (`ModelExecutor`): pre-call `reserve()`, streaming estimation + `AbortSignal` cutoff, post-call `settle()`. 02 (Temporal): durable run-level budget tracking and parent-child sub-allocation / roll-up. 05: immutable append-only `FinOpsLedgerStore` (PostgreSQL, tenant-scoped, separate from `RunStore`). 06: anti-IDOR Usage/Cost Read API and typed `config.d.ts` rate-card/budget config with stable `FINOPS_*` error codes. | Resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md) (registers planning "Proposed RFC #8"); adds DF-14 (multi-currency FX conversion) |
| OWN-03 | Redaction — **resolved** | 02, 03, 04, 05, 06, 07 | 07: policy and guarantees (`RedactionEngine`, rule sources, compliance posture, WORM audit standard). Each subsystem: its own boundary adapter (03 model gate, 04 gateway gate, 05 persistence gate, 06 stream gate, 07 telemetry gate). | Resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) |
| OWN-04 | HITL approvals — **resolved** | 01 (primitive), 02 (suspension), 04 (risk policy), 06 (UI/API), 07 (audit, SoD) | 02: approval state machine (suspension, TTL, signals). 04: when approval is required (cascade disposition, digest binding). 06: queues, surfaces, CAS settlement. 07: audit and SoD standard. | Resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md); multi-approver quorum chains deferred as DF-09 |
| OWN-05 | Audit (`AuditLogSink`) — **resolved** | 05 (store), 06 (extension point), 07 (standard) | 07: canonical `AuditLogSink` interface, event taxonomy, `durably_recorded` vs. `worm_protected` acknowledgments, and WORM compliance standard. 06: pluggable extension point and queryable operational view. 05: default PostgreSQL durable ledger and transactional outbox correlation. | Resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) (with governance event payloads in [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md) and store correlation in [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)) |
| OWN-06 | Sub-agents / child runs — **resolved** | 01, 02, 03, 04 (least-privilege cascade), 07 | 01: delegation authoring surface (`ChildWorkflowDelegationSpec`). 02: bounded child lifecycle, depth caps, cascading cancellation, and parent-child budget sub-allocation / roll-up (`allocateChildBudget` / `releaseChildBudget`, `reservedFromParent`, `rootRunId` attribution). 03: context isolation. 04: capability narrowing. | Authority/security portion (capability narrowing, monotonic delegation, zero-trust authorization) resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md); budget roll-up & child lifecycle portion resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md) |
| OWN-07 | `AgentContext` (`ctx.*`) primitives | 01 (API), 02 (execution semantics per primitive), 04 (§Reconciling `AgentContext` Primitives into Governed Capabilities) | 01: author-facing surface. 04: execution via `CapabilityGateway`. | Decide whether `ctx.catalog`, `ctx.search`, `ctx.urlReader`, etc. are capabilities. |
| OWN-08 | Skills (bundles, disclosure, `load_skill`, hydration, supply chain) — **resolved** | 01, 03, 04, 05, 07 | 01: authoring surface (GitOps conventions, branch-and-PR, inline escape hatch, plugin `skills/` layout). 03: disclosure in the prompt. 04: skill as a governed capability artifact (pinning, digests, `load_skill`). 05: no skill ownership (Git is the only authority). 07: supply-chain gates and SARIF/JSON report contract. | Resolved by SD-18 → [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) / [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md) |
| OWN-09 | Evaluations — **resolved** | 03, 06, 07 | 07: canonical `EvalScore` schema, offline CI gates (`3.7.PL-16`), KPI definitions, sampling/privacy policy. 03: trajectory capture, scrubbed replay fixtures, redaction-compliant payload extraction. 06: control-plane `Score` persistence/adapter and Backstage trust-KPI/feedback UI. | Resolved by [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md) |
| OWN-10 | Error taxonomy (`ErrorCode`, quota vs. throttling) | 02, 03, 06, 07 | 07: taxonomy. Others: mapping. | Retryability/disposition dimension: [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) |
| OWN-11 | Schedules | 01 (declaration), 02 (Temporal Schedules semantics), 06 (UI/API), 07 (anti-proliferation governance) | 02 | - |
| OWN-12 | Tenant / principal propagation | 02, 04, 06, 07 | 07: guarantee. 06: ingress resolution. 02: propagation. 04: enforcement. | BD-05; [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (resolved tenancy); [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) |

## 9. Out of Scope / Explicit Non-Goals

Unlike the §4 deferrals (`DF-##`), the items in this section are **permanently excluded** from the platform: they are explicit non-goals, not capabilities postponed to a later release. No requirement, RFC, ADR, or implementation plan may be drafted to deliver them, and they must not be reintroduced as launch or post-launch scope without a recorded product-owner decision that replaces the entry here. `OOS-01` through `OOS-03` moved here from the §4 deferral table on 2026-12-01; each entry preserves its source `DF-##` ID for traceability. `OOS-04` was added as a new permanent exclusion on 2026-12-01 and has no retired `DF-##` source. `OOS-05` and `OOS-06` were added as new permanent exclusions on 2026-12-02 with resolved SD-12 and have no retired `DF-##` source. `OOS-07` through `OOS-09` were added as new permanent exclusions on 2026-12-02 with resolved SD-10 and [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) and have no retired `DF-##` source.

| ID | Excluded Capability | Source / Related IDs | Rationale |
| :-- | :-- | :-- | :-- |
| OOS-01 | **LangGraph compatibility, integration, or dependency relationship.** No LangGraph APIs, data formats, workflow definitions, or adapters carry forward. | Formerly `DF-01`. Kickoff Project Direction; CD-01; CD-06 | LangGraph was used only in V1 (historical context only); there is no technical relationship to preserve. The platform-owned agent runtime uses the Vercel AI SDK (CD-06). |
| OOS-02 | **Mem0 Platform-only capabilities beyond the shared memory operations:** Graph Memory, Dream, Memory Decay, Temporal Reasoning, and product-specific dashboard or event surfaces. | Formerly `DF-04`. 05 §Mem0 API Modes, Shared Contract & Platform-Only Capabilities; CD-11; SD-03 (resolved) | Permanently excluded, not optional extensions. Both the managed Platform API and the self-hosted OSS API are supported strictly for the shared memory operations under CD-11. |
| OOS-03 | **Model Context Protocol (MCP) support in both directions:** consuming external MCP servers as tool providers, and exposing platform workflows, agents, tool registries, or capabilities as an MCP server (read or write). | Formerly `DF-05`. 04 §External MCP Server Integration; 04 §MCP as a Standardized Capability Protocol vs. Bespoke Drivers; 04 §Authoring & Composing Custom Write-Capability MCP Servers; SD-09 (resolved); `3.4.PL-14`; `3.4.UR-09`; CD-17 | All tools and integrations are authored and executed through the platform-native tool/capability registry, driver abstractions, and Temporal Activity model (CD-17). MCP material in discovery is retained only as historical design exploration and creates no launch or post-launch requirements. |
| OOS-04 | **Semantic or embedding-based tool clustering and vector pre-filtering of tool registries:** capability-descriptor embeddings, semantic cluster formation, virtual tool-group expansion, and pre-activating tool subsets through vector similarity. | 04 §Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling); 04 §Pack-Scoped Virtual Tool Cluster Registration; `3.4.UR-10`; SD-22 (tool-clustering dimension only); [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md); [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) | Permanently excluded, not deferred. Tool selection remains governed by deterministic capability requirements, `PermissionsService`/policy, allow-lists, registry negotiation, and the native capability registry. This exclusion does not affect document RAG, author-defined `@vectorstores` operations, or large-output inspection. |
| OOS-05 | **Runtime Langfuse SDK prompt fetching and Langfuse Prompt Management as a prompt CMS/registry:** `langfuse.getPrompt()` (including its hardcoded `fallback` pattern), Langfuse prompt environment labels as a deployment mechanism, and any bidirectional Git↔Langfuse prompt sync. | `docs/incoming/LANGFUSE_PROMPT_MGMT.md` (§Prompt Management; §Where Langfuse Persists Prompts; §How the Hardcoded Fallback Works; §Analysis: "Two Competing Sources of Truth"); 07 §LLM Observability & Flight Recorder Architecture (Versioned Prompt Management pillar); SD-12 (resolved); `3.7.UR-02`; [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md); [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) | Permanently excluded to preserve zero-dependency portability and single-source-of-truth GitOps governance. A runtime prompt CMS would couple Temporal activities to a vendor SDK, split prompt ownership across two systems (bypassing the Git audit trail via mutable UI labels), create version skew against Git-versioned tool schemas, and break agent-authored skill PR diffing. Per-version trace analytics are achieved instead by stamping `gen_ai.prompt.version` / `langfuse.trace.metadata.skillBundleVersion` onto OTel spans. |
| OOS-06 | **Langfuse-hosted LLM-as-a-judge evaluation pipelines:** Langfuse-managed eval runners, Langfuse dataset/LLM-judge pipelines hosted in the Langfuse deployment, and any platform runtime dependency on Langfuse evaluation APIs. | `docs/incoming/LANGFUSE_PROMPT_MGMT.md` (§Recommended Scope Decision Phrasing — Explicit Exclusions at Launch); 07 §Two-Tier CI/CD Regression & Evaluation Pipeline; SD-12 (resolved); [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md); [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md) | Permanently excluded to keep the observability integration OTel-only and exporter-portable. This excludes only Langfuse-*hosted* evaluation: offline CI evaluation (`3.7.PL-16`) and platform-owned online production evals (`DF-17`, resolved SD-20 via [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md)) remain in scope; harvested traces/feedback may still feed offline evaluation datasets. |
| OOS-07 | **Hybrid cloud/local Temporal routing and workstation companion processes:** user-scoped `local-node:*` task queues, Local Companion CLIs / worker daemons, workstation presence and heartbeat registries, workstation consent prompts, workstation-scoped capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`, or equivalents), and local-to-cloud task failover. | 02 §Hybrid Cloud/Local Routing via User-Scoped Temporal Task Queues; 02 §Connectivity-Degraded Holds & Local-Node `15s` Heartbeat Failover; 04 §Local Companion Capabilities & Two-Sided Zero-Trust Workstation Consent; 04 §HTTP Captive-Portal / Corporate-Proxy Guard & Local Companion Reachability Probe; SD-10 (resolved); `3.2.UR-02`; `3.4.UR-06`; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) | Permanently excluded, not deferred. The platform is a strictly server-side / cloud-executed orchestration platform on dedicated out-of-process Temporal worker pools (SD-02 / RFC-200). Extending execution onto unmanaged end-user workstations breaks the centralized RBAC, Token Broker credential custody, and audit boundary; workstation-local tasks (uncommitted diffs, local container logs, local shell commands) are served by local IDE coding agents, not remote IDP workflows. |
| OOS-08 | **Hybrid `local-private` workstation model tier:** routing workflow model calls to end-user developer machines (workstation GPU / Ollama inference endpoints), including any `ModelRegistry` tier or failover chain that resolves to a user device. | 03 §Hybrid `local-private` Model Tier Routing; SD-10 (resolved); `3.3.UR-04.1`; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) | Permanently excluded, not deferred. Model routing resolves only to server-side, centrally governed endpoints under platform policy, budgets, and redaction. On-device analysis of sensitive local content belongs to local IDE coding agents; a workstation tier would offer an illusory residency guarantee and ungoverned model quality. |
| OOS-09 | **Sandboxed browser automation capabilities:** headless/sandboxed browser execution surfaces for scraping or driving legacy web UIs — Playwright/Stagehand-style capability adapters, ARIA-snapshot browser tooling, per-user browser profiles or persisted `storageState`, browser ingestion fallbacks, and automated SSO/MFA form fills. | 04 §API-First Ingestion Waterfall, Accessibility Snapshots & User-Isolated Browser Contexts; 04 §Resilient Browser Abstraction: Pruned ARIA Snapshots, Action Caching & Token Ceilings; 04 §Official-API Enforcement, ToS Domain Allowlists & Human-Paced Browser Guardrails; SD-10 (resolved); `3.4.UR-06`; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) | Permanently excluded, not deferred. Integrations must use typed API drivers, Backstage Catalog/TechDocs, or allowlisted HTTP fetch with in-process extraction; auth walls resolve through durable `AuthenticationRequiredError` suspension with user-driven re-consent or paste/upload content fallback. The separate server-side sandboxed container/microVM execution tier question (SD-11) is since resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (`OOS-10` / `OOS-11`); E2E test tooling remains unaffected. |
| OOS-10 | **WASM third-party driver sandbox runtime:** building or embedding a WebAssembly host runtime (`prepare`/`fill` guest isolation, `host_egress` mediation) for untrusted marketplace drivers. Retires the conditional deferral `DF-03` (§4) without renumbering. | 04 §Open Architectural Decisions #5; 04 §Recommended Tool Architecture: Option B Contract + Option C Temporal Plane (-> Option D Topology) ("Future Deployment Topology"); SD-11 (resolved); `3.4.UR-07`; [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) | Permanently excluded, not deferred. Third-party workflow and driver authors distribute capabilities as standard Backstage plugins/packages installed by the deploying organization; vetting, reviewing, and approving installed plugins is the organization's responsibility, supported by [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) immutable SHA/digest pinning, `CapabilityGateway` policy/allow-list guardrails ([ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md)), and the `3.7.PL-15` driver contract & canary secret-leak test suites (interface conformance and egress hygiene, not a malicious-code sandbox). |
| OOS-11 | **Platform-managed microVM orchestration:** building, orchestrating, or mandating Firecracker, gVisor, or custom hypervisor microVM sandboxes as a platform component. | 04 §Ephemeral Container / MicroVM Sandboxing & Zero-Credential Execution; 07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4); SD-11 (resolved); `3.4.UR-07`; [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) | Permanently excluded, not deferred. Command/build/test execution delegates to standard hardened containers or organization-approved isolated CI/execution runners with no ambient credentials, recording an immutable `EnvironmentProfile` (container image digest, resource limits, network policy, base revision) — never inside the Backstage control-plane process and never relying on a bare Git worktree as a security boundary. Hardening properties (read-only rootfs, dropped capabilities, non-root UID, cgroup limits) are deployment guidance for the delegated runners, not platform-built machinery. |

**Related explicit non-goals recorded with their resolving decisions** (cross-referenced here for completeness; their canonical records remain with the decisions named below):

- **Multi-organization SaaS hosting**, including multiple mutually untrusted organizations with separate IdPs inside one Backstage instance — rejected with resolved SD-01 and [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (see §5, Resolved — SD-01).
- **Embedded Temporal mode** — a bundled, single-process, SQLite-backed Temporal server inside or alongside the Backstage runtime, or a co-located Temporal worker inside the Backstage backend in any environment — rejected with resolved SD-02 and [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) (see §5, Resolved — SD-02).
- **A stripped-down launch mode without Mem0** (session memory plus stateless RAG only) — rejected with resolved SD-03 (see §5, Resolved — SD-03); Mem0 is a core launch dependency (CD-11).
- **A WASM driver sandbox tier or platform-managed microVM infrastructure** — rejected with resolved SD-11 and [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (see §5, Resolved — SD-11; §9 `OOS-10` / `OOS-11`); command/build execution delegates to standard hardened containers or organization-approved isolated CI/execution runners with an immutable `EnvironmentProfile`.

## 10. Release Readiness (Draft Criteria)

The first public release is ready when all of the following hold. Final evidence is gathered in the last implementation layer, but checks should start earlier.

1. Every `Scope: Launch` requirement has passing verification by its stated Method.
2. No `Scope: Undecided` requirements remain. Each has been resolved to `Launch` or `Deferred`.
3. No unresolved `RFC-###` links remain in any requirements file.
4. The promised launch workflows and integrations (SD-07) run end to end from a clean installation, including recovery after a worker restart, fail-closed authorization, HITL suspension and resumption, and cancellation.
5. V1 failure modes cited in requirement Notes have corresponding acceptance tests where they still apply.
6. The public stable surface is documented, and a representative upgrade preserves workflow definitions and in-flight runs (CD-15, SD-19).

## 11. Recommended SUBSYSTEM Pass Order

| Order | Pass | Why this position | Prerequisites |
| :-- | :-- | :-- | :-- |
| 1 | **01 Workflow Authoring SDK** (pilot) | Defines the Graph IR and authoring contracts that every other subsystem consumes. It is the smallest file (74 sections), so it is a good test of the template. Raises BD-01, BD-03, BD-08, BD-11. | SD-01 resolved by [ADR-001](../adr/ADR-001-single-organization-tenancy.md); SD-06 answered (or explicitly left `Undecided`) |
| 2 | **02 Durable Execution Engine** | Consumes the IR. Settles the determinism, state authority, dedicated-worker topology, and identity-across-Temporal boundaries before any runtime subsystem builds on them. Raises BD-02, BD-04, BD-05. | 01 drafted; SD-02 resolved (dedicated out-of-process workers and external Temporal only) |
| 3 | **07 Cross-Cutting** | Establishes canonical platform-wide guarantees (errors, audit, redaction policy, identity, secrets, telemetry, budgets, test standards) so later passes link rather than duplicate. 01 and 02 will have raised cross-cutting stubs by then for this pass to absorb. | SD-14 resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) |
| 4 | **04 Tool & Capability Registry** | Defines `CapabilityGateway`, the effect taxonomy, and the Token Broker. 03 and 05 depend on these. | SD-13 and BD-07 resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md); SD-08 answered; SD-11 resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (§9 `OOS-10` / `OOS-11`) |
| 5 | **03 Agent Reasoning Runtime** | Builds on the determinism boundary, capability contracts, and redaction policy. | BD-09 resolved by [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md); 04 drafted; BD-06 resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md); BD-10 open |
| 6 | **05 Context, Memory & RAG** | Depends on the state-lifecycle boundary, prompt assembly (03), and store ownership. | SD-03 resolved (Mem0 required at launch); CF-06 resolved by [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) / [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md); BD-02 resolved by [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) |
| 7 | **06 Backstage Control Plane** | Surfaces every other subsystem's contracts (run APIs, streams, approvals, memory UI, settings). Doing it last resolves the most `[CONTRACT-STUB]`s against already-drafted contracts. | SD-04 answered; BD-06 resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md) |

After pass 3, run the ADR_BATCH mode once for BD-01 through BD-05 and BD-08 before passes 4-7. That way the remaining passes link to proposed ADRs instead of multiplying `RFC-###` entries. Run a final ADR_BATCH and then AUDIT after pass 7.
