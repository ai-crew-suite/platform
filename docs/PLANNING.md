# Planning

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

```markdown
MODE: WORKSTREAM_PLAN
WORKSTREAM: W01
OUTPUT: docs/implementation/01-authoring-sdk.md
WRITE FILES: YES

You are authoring the detailed **Layer 2 Workstream Implementation Plan** for **W01 (`docs/implementation/01-authoring-sdk.md`)** in **AI Crew Suite**, grounded strictly in:
- `docs/implementation/00-IMPLEMENTATION-PLAN.md` (`CF-12` package layout, Layer 0 `L0.1`–`L0.6` contracts/DDL, Layer 1 `workbench` walking skeleton, and the `W01` row and `REQ-###` Coverage Matrix)
- Every `REQ-###` assigned to `W01` in `00-IMPLEMENTATION-PLAN.md` (`REQ-100`–`REQ-107`, `REQ-110`–`REQ-134`, `REQ-137`, and `REQ-051` — 35 Launch requirements total)
- The governing Accepted ADRs (`ADR-004`, `ADR-017`, `ADR-018`, `ADR-019`) and Accepted RFCs (`RFC-001`, `RFC-003`)

Do NOT modify `docs/implementation/00-IMPLEMENTATION-PLAN.md`, `docs/requirements/*`, `docs/adr/*`, `docs/rfc/*`, or `docs/discovery/*`. Create/update **ONLY** `docs/implementation/01-authoring-sdk.md`.

### Deliverables in `docs/implementation/01-authoring-sdk.md`
1. **Workstream Scope & `REQ-###` Coverage Table:**
   - List all 35 `REQ-###` IDs assigned to `W01` in `00-IMPLEMENTATION-PLAN.md` (`REQ-100`–`REQ-107`, `REQ-110`–`REQ-134`, `REQ-137`, `REQ-051`), confirming 100% coverage and mapping each to its target workspace package(s) (`@ai-crew-suite/workflow-core`, etc.) and `ADR-019` Zone (`A`/`B`/`C`/`D`).
2. **Prerequisites & Consumed Layer 0 / Layer 1 Contracts:**
   - Exact Layer 0 interfaces, schemas, error codes, and Layer 1 `workbench` fixtures consumed by `W01`, plus downstream integration handoffs to `W02` and `W06`.
3. **Ordered Implementation Tasks (Phased & Atomic):**
   - Break `W01` into small, ordered, single-responsibility engineering tasks. For each task specify:
     - **Task ID & Title**
     - **Target Package & File Paths** (enforcing `ADR-019` Zone A zero-framework boundaries, `Clock`/`IdGenerator` injection, and no `.addInterceptor()`)
     - **Covered `REQ-###` IDs & Governing `ADR-###`/`RFC-###` Rules**
     - **Implementation Details & Edge-Case Guards** (path-aware state inference, explicit loop exits, `no_branch_matched` closed exclusive routing, `.extend({ authoring?, execution?, events? })` validate/annotate-only authoring rules, `.configureVersion` migration declarations, human gates, helpers, streaming, schedule declarations, typed prompts/packs, and offline author test harness)
4. **Verification & Acceptance Test Matrix:**
   - Carry forward the `Verification` scenario, expected result, failure behavior, and method for **every** assigned `REQ-###` (`35/35`), including negative type-level and compile-time fixture tests (`Unit`, `Contract`, and `workbench` `Integration` where applicable).

### Verification
Verify that all 35 `REQ-###` IDs assigned to `W01` in `00-IMPLEMENTATION-PLAN.md` appear in both the Coverage Table and at least one Task + Test case, and that no `DF-*` / `SD-*` (deferred) / `OOS-*` scope was pulled in.
```

Now you are ready to generate the **six Layer 2 workstream files** in fresh Cline sessions on **Standard** effort, using the exact filenames defined in `00-IMPLEMENTATION-PLAN.md §4`:

1. `docs/implementation/01-authoring-sdk.md` (**W01**)
2. `docs/implementation/02-durable-execution.md` (**W02**)
3. `docs/implementation/03-reasoning-runtime.md` (**W03**)
4. `docs/implementation/04-capability-and-broker.md` (**W04**)
5. `docs/implementation/05-persistence-memory-rag.md` (**W05**)
6. `docs/implementation/06-backstage-control-plane.md` (**W06**)

Here is the exact Pass B (`MODE: WORKSTREAM_PLAN`) prompt pre-configured for **W01 (`docs/implementation/01-authoring-sdk.md`)**—and for W02–W06 you just swap the `WORKSTREAM:` and `OUTPUT:` lines.

## Codes

| Code         | Name                    | State Type                                     | What It Means                                                | What It Is Intended To Do (Action & Resolution)              |
| ------------ | ----------------------- | ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **`CD-##`**  | **Confirmed Direction** | **Frozen** *(In Scope)*                        | A foundational mandate from project kickoff or repeated discovery notes with zero contradictions. | Anchors release scope. Allows any `REQ-###` tracing to it to be marked **`Scope: Launch`** + **`Scope Basis: Confirmed`** without further approval. |
| **`DF-##`**  | **Explicit Deferral**   | **Frozen** *(Out of Scope)*                    | A capability explicitly cut or postponed from the first public release. | Prevents scope creep. Serves as the **only** valid justification for marking a requirement **`Scope: Deferred`**, while reminding engineers not to paint the release architecture into a corner that blocks it later. |
| **`SD-##`**  | **Scope Decision**      | **Transient** *(Needs Product Owner Sign-Off)* | A product-level ambiguity over whether a capability belongs in v1 (`Launch`) or v2 (`Deferred`). | Queues a binary decision for the Product Owner. Blocks dependent requirements as **`Scope: Undecided`** until signed off and promoted to either **`CD-##`** or **`DF-##`**. |
| **`CF-##`**  | **Conflicting Notes**   | **Transient** *(Needs Reconciliation)*         | Two or more discovery notes contradict each other on behavior, constraints, or design. | Flags an internal contradiction so an LLM doesn't silently guess or generate conflicting `REQ-###`s. Resolved by reconciling the notes into a single **`CD-##`** (if factual), an **`SD-##`** (if product scope), or an **`RFC-###`** (if technical trade-off). |
| **`BD-##`**  | **Boundary Decision**   | **Transient** *(Needs Architecture)*           | An unsettled technical interface, data flow, or invariant spanning subsystems. | Seeds an **`RFC-###`** (and eventually an **`ADR-###`**). Marks blocked requirements **`Scope: Undecided`** until the architectural contract is agreed upon in an `ADR_BATCH` pass. |
| **`OWN-##`** | **Unclear Ownership**   | **Transient** *(Needs Assignment)*             | Ambiguity over which of the 7 subsystems canonically owns a piece of state, logic, or enforcement. | Prevents duplicate or missing requirements across subsystem passes. Resolved by assigning canonical ownership (often bundled into an **`RFC-###` / `ADR-###`**) so one subsystem writes the `REQ-###` and others use `[CONTRACT-STUB]`. |



