# Planning

- **Layer 0: Core Contracts & Types:** Plan the shared interfaces, Zod schemas, error taxonomy, and the fluent builder's public TypeScript signature first. Do not plan Temporal or LLM wiring yet.
- **Layer 1: Vertical Slice (Walking Skeleton):** Plan a minimal end-to-end execution path—one fluent workflow definition, one Temporal workflow/activity wrapper, one mock tool, and one Backstage backend route.
- **Layer 2: Subsystem Expansion:** Generate separate, focused implementation plans for each subsystem (Mem0 integration, Vercel AI SDK streaming bridge, tool layer extension points, guardrails/timeouts) referencing the `REQ-xxx` IDs from Phase 2.
- **Layer 3: Migration & Parity Verification:** Plan how your existing workflows will port to the new fluent API and map your v1 failure modes to integration test cases.

## Proposed Implementation Process

Now you are ready to generate the **six Layer 2 workstream files** in fresh Cline sessions on **Standard** effort, using the exact filenames defined in `00-IMPLEMENTATION-PLAN.md §4`:

1. `docs/implementation/01-authoring-sdk.md` (**W01**)
2. `docs/implementation/02-durable-execution.md` (**W02**)
3. `docs/implementation/03-reasoning-runtime.md` (**W03**)
4. `docs/implementation/04-capability-and-broker.md` (**W04**)
5. `docs/implementation/05-persistence-memory-rag.md` (**W05**)
6. `docs/implementation/06-backstage-control-plane.md` (**W06**)

Here is the exact Pass B (`MODE: WORKSTREAM_PLAN`) prompt pre-configured for **W01 (`docs/implementation/01-authoring-sdk.md`)**—and for W02–W06 you just swap the `WORKSTREAM:` and `OUTPUT:` lines. Whenever you're ready to start building **Layer 0 (`L0.1`–`L0.6`)**, we can:

- Scaffold the **monorepo workspace & `CF-12` packages** (`packages/workflow-core`, `packages/reasoning-core`, `packages/temporal-adapter`, `packages/storage-postgres`, etc.) with `eslint-plugin-boundaries` + `dependency-cruiser` zone gates (`L0.1`)
- Generate the **Zone A / Zone B core TypeScript interfaces, Zod/Standard Schema contracts, `PlatformError` / `NodeErrorEnvelope`, and fluent builder surface** (`L0.1`–`L0.5`)
- Generate the **greenfield PostgreSQL DDL migrations** (`L0.6` — `tenant_id NOT NULL`, RLS policies, monotonic triggers, append-only audit/ledger/events, and composite indexes)

## How We Execute Actual Implementation (Step-by-Step Workflow)

You already have **every task, file path, and acceptance test written down** in `docs/implementation/00-IMPLEMENTATION-PLAN.md` and `01`–`06`. Here is the exact playbook to build it cleanly without burning credits or losing coherence:

1. **Follow the 4-Layer Build Order Strictly (`L0 → L1 → L2 → L3`):**
   - **Phase A — Layer 0 (`L0.1` through `L0.6` in `00-IMPLEMENTATION-PLAN.md`):**
     - Implement **one `L0.x` row per fresh Cline session** (6 focused coding sessions total).
     - After each `L0.x` row, run `yarn typecheck`, `yarn lint` (zone boundary rules), and that package's unit / contract tests (`vitest`) before moving to the next row.
     - By the end of `L0.6`, you have all TypeScript contracts, Zod/Standard Schemas, error taxonomy, fluent builder, and PostgreSQL DDL migrations tested and passing.
   - **Phase B — Layer 1 (`Walking Skeleton on workbench` in `00-IMPLEMENTATION-PLAN.md §3`):**
     - Wire `workbench` to load `plugin-platform-backend`, `plugin-platform`, `execution-worker`, and `token-broker`, apply `L0.6` migrations, and run the 2-step synthetic workflow end-to-end (`POST /runs` → Temporal `PINNED` execution → B2 fake exchange → SSE → Run Inspector).
     - Do not move to Layer 2 until Layer 1's end-to-end walking skeleton passes green on `workbench`.
   - **Phase C — Layer 2 (`Workstreams W01 → W05 → W04 → W03 → W02 → W06`):**
     - Notice the natural dependency flow from `00-IMPLEMENTATION-PLAN.md §4`:
       1. **`W01`** (`01-authoring-sdk.md`) & **`W05`** (`05-persistence-memory-rag.md`) first (they have no upstream Layer 2 dependencies),
       2. **`W04`** (`04-capability-and-broker.md`) next (builds on `W05` audit/credential persistence),
       3. **`W03`** (`03-reasoning-runtime.md`) & **`W02`** (`02-durable-execution.md`) next (consume `W01`, `W04`, `W05`),
       4. **`W06`** (`06-backstage-control-plane.md`) last (wires UI, SSE, approvals, and operator APIs onto `W01`–`W05`).
     - Within each workstream file, execute **2–4 closely related tasks per Cline session** (using the task IDs already defined in `docs/implementation/01`–`06`), running that workstream's acceptance tests (`Verification & Acceptance Test Matrix`) as each batch finishes.
   - **Phase D — Layer 3 (`Pre-GA Spikes S1–S3 & Hermetic E2E Gates WB18/28/33/38/40`):**
     - Run Spikes `S1` (OTLP → Langfuse), `S2` (Temporal Worker Versioning `PINNED` + `continueAsNew`), and `S3` (Backstage OAuth refresh + plugin filtering) as soon as their Layer 2 prerequisites land, and lock in the `WB36` hermetic E2E suite as your release gate.
2. **Credit-Saving & Quality Rules for Coding Sessions:**
   - **Model & Effort:** Use **Standard** effort for individual `L0.x` and Layer 2 task batches (since all architecture and interfaces are already specified in your plan files), reserving **High** effort only if debugging a subtle Temporal replay or PostgreSQL RLS issue.
   - **Attach Only Relevant Context:** In each Cline coding prompt, attach `docs/implementation/00-IMPLEMENTATION-PLAN.md` plus the **single** relevant workstream file (`docs/implementation/0X-*.md`)—never the huge `docs/discovery/*` files.
   - **Test-First Gate per Task:** Require Cline to write and pass the unit/integration tests listed in the workstream's Acceptance Matrix before marking a task done.

Ready to start coding **Layer 0, Step `L0.1`** (scaffolding the Yarn workspace, `tsconfig.json` composite references, `eslint-plugin-boundaries` + `dependency-cruiser` zone lint gates, and `packages/workflow-core` `graphIR` / `DefinitionManifest` contracts)? I can generate the exact **`L0.1` coding prompt** for Cline right now!

```text
ai-crew-suite/platform/
├── package.json                        # Yarn workspaces: ["packages/*", "plugins/*", "apps/*"]
├── tsconfig.json                       # Composite TypeScript project references (Zone A → B → C → D)
├── .dependency-cruiser.cjs             # 3.7.PL-17 transitive import & upward-zone lint gate
├── eslint.config.mjs                   # eslint-plugin-boundaries + consistent-type-imports + verbatimModuleSyntax
│
├── packages/
│   ├── workflow-core/                  # [Zone A] @ai-crew-suite/workflow-core (Portable, zero framework imports)
│   │   ├── src/
│   │   │   ├── index.ts                # Public Tier 1/2 barrel (Standard Schema boundaries, no Zod leakage)
│   │   │   ├── ir/                     # graphIR (irVersion: 1), DefinitionManifest (manifestVersion: 1), canonical hashing
│   │   │   ├── builder/                # createWorkflow, .addStep, .addChoice, .addParallelForEach, .extend, .compile
│   │   │   ├── errors/                 # PlatformError, NodeErrorEnvelope, OWN-10 taxonomy codes
│   │   │   ├── identity/               # TenantRef, PrincipalRef, RunIdentity, StandingMode, ConnectionBinding
│   │   │   ├── governance/             # CapabilityDescriptor, CapabilityGateway port, ApprovalRequest/Decision
│   │   │   ├── ports/                  # RunStore, SessionStore, ArtifactSink, AuditLogSink, FinOpsLedgerStore, RevisionCatalogStore, Clock, IdGenerator
│   │   │   └── events/                 # run_events & AgentStreamPart canonical event schemas
│   │   └── test/                       # Pure millisecond unit/type/fixture tests (no DB, no Temporal, no LLM)
│   │
│   ├── reasoning-core/                 # [Zone B] @ai-crew-suite/reasoning-core (Type-only `ai` / `@ai-sdk/provider`)
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── prompt/                 # 3-layer pure buildAgentSystemPrompt renderer, cache boundary, full/minimal/none modes
│   │   │   ├── loop/                   # Bounded tool-call loop, 3-attempt validation breaker, retry-chain pruning
│   │   │   ├── routing/                # Logical model selector, endpoint cooldown state machine, failover policy
│   │   │   └── stream/                 # Provider-neutral stream part mapper & private-reasoning egress filter
│   │   └── test/                       # Pure deterministic unit/snapshot tests
│   │
│   ├── temporal-adapter/               # [Zone C] @ai-crew-suite/temporal-adapter (Strict client vs. sandbox split)
│   │   ├── src/
│   │   │   ├── client.ts               # Backstage-safe Temporal client wrapper & dispatch state machine (WB33)
│   │   │   ├── connection.ts           # Shared NativeConnection / Client TLS/mTLS/namespace validator (WB39)
│   │   │   ├── workflow/               # V8-sandbox-safe workflow entrypoint ONLY (zero Node I/O, DB, or provider SDKs)
│   │   │   │   └── interpreter.ts      # Deterministic graphIR interpreter, continueAsNew rollover, Pinned versioning
│   │   │   └── activities/             # Generic step/capability/reasoning/verification Activity wrappers + Activity profiles
│   │   └── test/                       # Replay history tests (Worker.runReplayHistories, WB18) & sandbox smoke test (WB30)
│   │
│   ├── storage-postgres/               # [Zone C] @ai-crew-suite/storage-postgres
│   │   ├── migrations/                 # Greenfield DDL: tenant_id NOT NULL, RLS policies, monotonic triggers, composite indexes
│   │   ├── src/
│   │   │   ├── index.ts                # App-role repositories (RunStore, SessionStore, AuditLogSink, FinOpsLedgerStore, RevisionCatalogStore)
│   │   │   ├── broker.ts               # Broker-only CredentialStore repository (separate DB grants/role)
│   │   │   └── events/                 # Transactional outbox + post-commit pg_notify + contiguous seq cursor queries
│   │   └── test/                       # Non-BYPASSRLS Postgres integration tests against workbench DB
│   │
│   ├── memory-adapter/                 # [Zone C] @ai-crew-suite/memory-adapter
│   │   ├── src/
│   │   │   ├── mem0-gateway.ts         # Tenant/principal/entity hierarchical key scoping, RedactionEngine & O12/O13/O22 gates
│   │   │   ├── pgvector-store.ts       # Launch default pgvector retrieval & provenance projectionVersion wrapper
│   │   │   └── artifact-sink.ts        # Content-addressed ArtifactSink claim-check offload (512 KiB warn / 2 MiB hard)
│   │   └── test/
│   │
│   ├── model-adapter/                  # [Zone C] @ai-crew-suite/model-adapter (Sole runtime `ai` & `@ai-sdk/*` import site)
│   │   ├── src/
│   │   │   ├── executor.ts             # ModelExecutor implementation, auth profile rotation, OTel GenAI spans
│   │   │   └── providers/              # Provider registry & schema sanitizer
│   │   └── test/
│   │
│   └── capability-adapter/             # [Zone C] @ai-crew-suite/capability-adapter
│       ├── src/
│       │   ├── index.ts                # CapabilityGateway (stage/invoke/commit), boot-frozen CapabilityRegistry, OCC checks
│       │   ├── broker-client.ts        # HTTP/mTLS client calling B2 POST /internal/v1/tokens/exchange
│       │   ├── drivers/                # Built-in safe drivers (HTTP connector, non-interactive process-group runner)
│       │   └── broker/                 # Broker-only entrypoint: TokenBroker, LocalNodeCryptoKeyProvider, GitHub/Atlassian exchange adapters
│       └── test/
│
├── plugins/
│   ├── platform-backend/               # [Zone C] @ai-crew-suite/plugin-platform-backend (Client-only Backstage backend)
│   │   └── src/
│   │       ├── plugin.ts               # Registers ONLY runtimeStoreExtensionPoint & AuditLogSink (no worker/handler imports)
│   │       ├── routes/                 # Public REST (POST /runs, keyset GET /runs, approvals, SSE) + internal API (/revisions/register, /authorize/evaluate)
│   │       └── auth/                   # Fail-fast production auth boot, TenantResolver, 401 vs 503 mapping, anti-IDOR guards
│   │
│   └── platform/                       # [Zone C] @ai-crew-suite/plugin-platform (Backstage React frontend)
│       └── src/
│           ├── api/                    # Typed HTTP + EventSource/SSE reconnect client (Last-Event-ID + sequence_abandoned)
│           └── components/             # Run Inspector (memoized graphIR DAG + per-occurrence overlays), Approval/Reauth cards, FinOps views
│
└── apps/
    ├── execution-worker/               # [Zone D] @ai-crew-suite/execution-worker (Dedicated Temporal worker pool)
    │   └── src/
    │       ├── main.ts                 # WorkerRuntimeConfig boot validation, OTel SDK + RedactionSpanProcessor, manifest register, Worker.create
    │       └── health.ts               # Cluster-internal /healthz & /metrics + graceful drain (25s < 30s)
    │
    └── token-broker/                   # [Zone D] @ai-crew-suite/token-broker (Isolated B2 Token Broker workload)
        └── src/
            ├── main.ts                 # POST /internal/v1/tokens/exchange, OAuth callback/re-consent handler, KEK/CredentialStore custody
            └── health.ts
```

