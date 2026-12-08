# Planning

You should **generate structured requirements and architectural decision records (ADRs) first** before attempting an implementation plan.

## ~~Phase 1: Triage & Normalize Raw Notes~~

## ~~Phase 2: Resolve Scope, RFCs, Requirements & ADRs (The "Contract" Layer)~~

## Phase 3: Build a Layered Implementation Plan

With requirements and ADRs saved in your repository, Copilot can reference them deterministically via `#file` attachments without needing your hundreds of pages of raw notes.

- **Layer 0: Core Contracts & Types:** Plan the shared interfaces, Zod schemas, error taxonomy, and the fluent builder's public TypeScript signature first. Do not plan Temporal or LLM wiring yet.
- **Layer 1: Vertical Slice (Walking Skeleton):** Plan a minimal end-to-end execution path—one fluent workflow definition, one Temporal workflow/activity wrapper, one mock tool, and one Backstage backend route.
- **Layer 2: Subsystem Expansion:** Generate separate, focused implementation plans for each subsystem (Mem0 integration, Vercel AI SDK streaming bridge, tool layer extension points, guardrails/timeouts) referencing the `REQ-xxx` IDs from Phase 2.
- **Layer 3: Migration & Parity Verification:** Plan how your existing workflows will port to the new fluent API and map your v1 failure modes to integration test cases.

## Proposed layout

I’d keep the existing `PLANNING.md` as the guide to the process. In `requirements/`, put the template and ID rules in the index, and give release scope its own short `BASELINE.md`. Keep one requirements file per subsystem, one file per decision in `adr/`, and one file per implementation layer in `plans/`.

```bash
docs/
├── PLANNING.md
├── requirements/
│   ├── RELEASE-SCOPE.md  # Cutover scope, deferrals, open scope decisions
│   ├── 00-INDEX.md  # Navigation, ID rules, requirement template
│   ├── 01-workflow-authoring-sdk.md
│   ├── 02-durable-execution-engine.md
│   ├── 03-agent-reasoning-runtime.md
│   ├── 04-tool-and-capability-registry.md
│   ├── 05-context-memory-and-rag.md
│   ├── 06-backstage-control-plane.md
│   └── 07-cross-cutting-requirements.md  # Security, observability, reliability
├── adr/
│   ├── 0001-determinism-boundary.md
│   ├── 0002-state-and-memory-lifecycle.md
│   ├── 0003-fluent-api-type-inference.md
│   └── 0004-auth-and-tenant-context.md
└── plans/
    ├── 00-INDEX.md  # Layer dependencies and REQ-to-plan coverage
    ├── 01-core-contracts-and-types.md # Layer 0
    ├── 02-walking-skeleton.md         # Layer 1
    ├── 03-subsystem-expansion.md      # Layer 2; split later if needed
    └── 04-migration-and-parity.md     # Layer 3
```

- **`07-nfrs-security-observability.md`** (cross-cutting invariants, redaction, lint gates, telemetry, tenant isolation matrix, hermetic test/TLS standards)
- **`01-workflow-authoring-sdk.md`** (Zones, `.extend()`, `graphIR`, `DefinitionManifest`, routing/no-match semantics)
- **`02-durable-execution-engine.md`** (Temporal interpreter, Worker Versioning, Activity profiles, dispatch reconciliation, `continueAsNew`)
- **`03-agent-reasoning-runtime.md`** (Zone B reasoning core, 3-layer prompt renderer, cache boundary, retry-chain pruning, multiplicative step/turn budgets)
- **`04-tool-and-capability-registry.md`** (`CapabilityGateway` `stage/invoke/commit`, OCC baseline tokens, `TokenBroker` `B2`, `CredentialStore`/`KeyProtectionProvider`)
- **`05-context-memory-and-rag.md`** (`SessionStore`, `CheckpointStore`, `Mem0` lifecycle, pre-compaction staging, `projectionVersion`)
- **`06-backstage-control-plane.md`** (Client-only control plane, Revision Catalog, `POST /runs` & keyset `GET /runs`, SSE protocol, Run Inspector UI projections, closed 3-endpoint internal API)

## Implementation Plan Prompts

### `00-IMPLEMENTATION-PLAN.md`

```markdown
MODE: IMPLEMENTATION_PLAN (MASTER — LAYERS 0, 1, 3 & WORKSTREAM INDEX)
OUTPUT: docs/implementation/00-IMPLEMENTATION-PLAN.md
WRITE FILES: YES

You are designing the **Layered Implementation Plan** for **AI Crew Suite**, a greenfield agentic workflow platform for Backstage. Ground every task, package boundary, and verification gate strictly in our accepted specifications:
- `docs/requirements/RELEASE-SCOPE.md`
- `docs/requirements/01-workflow-authoring-sdk.md` through `07-nfrs-security-observability.md`
- `docs/adr/ADR-001` through `ADR-021`
- `docs/rfc/RFC-001` through `RFC-501`

Do NOT modify `docs/discovery/*`, `docs/requirements/*`, `docs/rfc/*`, or `docs/adr/*`.

## Project & Architectural Constraints
- **Greenfield:** Zero legacy LangGraph migrations or backwards-compatibility shims.
- **Locked Topology (`ADR-020` / `SD-02`):** Client-only Backstage control plane + dedicated out-of-process Temporal worker pools + external Temporal service (Docker Compose locally) + isolated `B2` Token Broker (`ADR-021`) + PostgreSQL (`RunStore`, `SessionStore`, `CheckpointStore`, `FinOpsLedgerStore`, `RevisionCatalogStore`, `AuditLogSink`) + `Mem0` (`ADR-006`).
- **Four-Zone Dependency Rule (`ADR-019`):** Enforce Zone A (`@opentelemetry/api` + Standard Schema/internal Zod only; zero framework `import type`), Zone B (`import type` from `ai`/`@ai-sdk/provider` only), Zone C (adapters), and Zone D (composition roots: Backstage backend, execution worker, token broker).
- **Scope Discipline:** Include ONLY `Scope: Launch` requirements (`3.*` Launch capabilities). Explicitly exclude `DF-*`, `SD-*` (deferred), and `OOS-*` items.

## Deliverables in `docs/implementation/00-IMPLEMENTATION-PLAN.md`

1. **Monorepo Package & Directory Layout (`CF-12` Resolution):**
   - Define concrete workspace packages mapped cleanly to `ADR-019` Zones A–D and `ADR-020` process roles (e.g., core portable contracts/SDK, reasoning core, storage/model/capability adapters, Backstage backend & frontend plugins, dedicated execution worker, B2 token broker), specifying allowed dependencies and architecture lint gates (`3.7.PL-17`, noting shared lint-repo standardization as a tracked follow-up).
2. **Layer 0 — Core Contracts, Schemas, Error Taxonomy & Fluent Builder Surface:**
   - Ordered implementation tasks for Zone A & Zone B pure contracts: `graphIR` & `DefinitionManifest` (`ADR-018`), fluent workflow builder (`.addStep`, `.addChoice`, `.addParallelForEach`, `.extend`, `.compile()` — `ADR-017`/`ADR-019`), `PlatformError` & versioned shape-based `NodeErrorEnvelope` (`ADR-014`), `CapabilityGateway` `stage/invoke/commit` & `TokenBroker` / `RunIdentity` ports (`ADR-007`/`ADR-015`/`ADR-021`), `RunStore` / `run_events` / `FinOpsLedgerStore` / `AuditLogSink` / `SessionStore` / `CheckpointStore` ports (`ADR-006`/`ADR-009`/`ADR-010`), and PostgreSQL DDL migrations (with `tenant_id NOT NULL`, RLS policies, monotonic triggers, and composite indexes).
   - Include unit/contract test gates (zero Temporal/LLM/DB runtime required for Zone A/B tests).
3. **Layer 1 — Out-of-Process Walking Skeleton (Vertical Slice on `workbench` Compose Stack):**
- Wire the minimal end-to-end vertical slice into the existing external **`workbench` repository** (which already provides the Docker Compose stack for PostgreSQL, external Temporal server, and Backstage server host—do not create a duplicate Compose stack):
  - Configure `workbench` to load the new Backstage backend and frontend plugins (`plugins/agent-orchestrator-backend`, `plugins/agent-orchestrator`) and add service definitions / dev-runner targets for the dedicated execution worker (`apps/execution-worker`) and `B2` Token Broker (`apps/token-broker`) connecting to `workbench`'s external Temporal and PostgreSQL instances.
  - Apply Layer 0 PostgreSQL DDL migrations (`RunStore`, `run_events`, `RevisionCatalogStore`, `AuditLogSink`, `FinOpsLedgerStore`, `CredentialStore`) against `workbench` PostgreSQL.
  - Build and run one 2-step fluent workflow (`author` step + `synthetic capability` step) compiled into `DefinitionManifest` + worker bundle (`activityInfo()` smoke test passing), executing worker boot manifest registration (`POST /internal/v1/revisions/register`) → `POST /runs` admission (`accepted_locally → dispatching → dispatch_confirmed → running`) → Pinned Worker Versioning execution → `run_events` SSE stream to Backstage Run Inspector.
4. **Layer 2 — Subsystem Expansion Index (Workstream Breakdown):**
   - Partition all remaining `Scope: Launch` `REQ-###` IDs across cohesive Layer 2 implementation workstream files (`01`–`06` or grouped workstream docs) with explicit dependency ordering and a **100% `REQ-###` Coverage Matrix** proving every `Scope: Launch` `REQ-###` in `docs/requirements/01`–`07` is assigned to Layer 0, Layer 1, or a specific Layer 2 workstream.
5. **Layer 3 — Pre-GA Verification Spikes & V1 Failure-Mode E2E Gates:**
   - Explicitly schedule and specify acceptance criteria for the 3 mandatory pre-GA spikes (`ADR-003` OTLP Langfuse attribute mapping, `ADR-020` Q8 Temporal Worker Versioning `PINNED` + `continueAsNew` upgrade, `ADR-021` Q4/Q10 Backstage OAuth refresh & internal plugin filtering) alongside hermetic compiled-bundle E2E verification (`WB36`: replay compatibility `WB18`, parked-snapshot deploy compatibility `WB28`, uncertain dispatch reconciliation `WB33`, cross-tenant isolation matrix `WB38`, and multiplicative budget caps `WB40`).
```



## Codes

| Code         | Name                    | State Type                                     | What It Means                                                | What It Is Intended To Do (Action & Resolution)              |
| ------------ | ----------------------- | ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **`CD-##`**  | **Confirmed Direction** | **Frozen** *(In Scope)*                        | A foundational mandate from project kickoff or repeated discovery notes with zero contradictions. | Anchors release scope. Allows any `REQ-###` tracing to it to be marked **`Scope: Launch`** + **`Scope Basis: Confirmed`** without further approval. |
| **`DF-##`**  | **Explicit Deferral**   | **Frozen** *(Out of Scope)*                    | A capability explicitly cut or postponed from the first public release. | Prevents scope creep. Serves as the **only** valid justification for marking a requirement **`Scope: Deferred`**, while reminding engineers not to paint the release architecture into a corner that blocks it later. |
| **`SD-##`**  | **Scope Decision**      | **Transient** *(Needs Product Owner Sign-Off)* | A product-level ambiguity over whether a capability belongs in v1 (`Launch`) or v2 (`Deferred`). | Queues a binary decision for the Product Owner. Blocks dependent requirements as **`Scope: Undecided`** until signed off and promoted to either **`CD-##`** or **`DF-##`**. |
| **`CF-##`**  | **Conflicting Notes**   | **Transient** *(Needs Reconciliation)*         | Two or more discovery notes contradict each other on behavior, constraints, or design. | Flags an internal contradiction so an LLM doesn't silently guess or generate conflicting `REQ-###`s. Resolved by reconciling the notes into a single **`CD-##`** (if factual), an **`SD-##`** (if product scope), or an **`RFC-###`** (if technical trade-off). |
| **`BD-##`**  | **Boundary Decision**   | **Transient** *(Needs Architecture)*           | An unsettled technical interface, data flow, or invariant spanning subsystems. | Seeds an **`RFC-###`** (and eventually an **`ADR-###`**). Marks blocked requirements **`Scope: Undecided`** until the architectural contract is agreed upon in an `ADR_BATCH` pass. |
| **`OWN-##`** | **Unclear Ownership**   | **Transient** *(Needs Assignment)*             | Ambiguity over which of the 7 subsystems canonically owns a piece of state, logic, or enforcement. | Prevents duplicate or missing requirements across subsystem passes. Resolved by assigning canonical ownership (often bundled into an **`RFC-###` / `ADR-###`**) so one subsystem writes the `REQ-###` and others use `[CONTRACT-STUB]`. |



