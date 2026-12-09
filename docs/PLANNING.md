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



```markdown
MODE: IMPLEMENT (LAYER 0 — STEP L0.1)
WRITE FILES: YES

You are implementing **Layer 0, Step L0.1** of **AI Crew Suite** (`docs/implementation/00-IMPLEMENTATION-PLAN.md` §1 & §2 `L0.1`), grounded strictly in:
- `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1 Workspace layout & dependency gates; §2 `L0.1`)
- `docs/adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md`
- `docs/adr/ADR-019-portable-core-and-controlled-middleware.md`
- `docs/adr/ADR-020-control-plane-and-worker-topology.md`
- `docs/requirements/01-workflow-authoring-sdk.md` (`REQ-108`, `REQ-109`, `REQ-135`, `REQ-136`) and `07-nfrs-security-observability.md` (`REQ-001`, `REQ-010`, `REQ-028`)

Do NOT modify any files under `docs/`.

### 1. Inspect Existing Repo Root & Scaffold `CF-12` Workspace + Composite TypeScript References
- First inspect the existing root `package.json`, `tsconfig.json`, and lockfile in this checkout so existing scripts/conventions are preserved.
- Register the `CF-12` workspaces (`packages/*`, `plugins/*`, `apps/*`) and composite TypeScript project references (`tsconfig.base.json` + root `tsconfig.json` with `verbatimModuleSyntax: true`, `strict: true`, `noUncheckedIndexedAccess: true`), scaffolding minimal valid `package.json` / `tsconfig.json` / `src/index.ts` stubs for the workspace targets (`packages/workflow-core`, `packages/reasoning-core`, `packages/temporal-adapter`, `packages/storage-postgres`, `packages/memory-adapter`, `packages/model-adapter`, `packages/capability-adapter`, `plugins/platform-backend`, `plugins/platform`, `apps/execution-worker`, `apps/token-broker`) so `yarn install` / `tsc --build` resolves cleanly.
- Configure Vitest (`vitest.config.ts`) at the workspace root so unit/contract tests run deterministically in milliseconds with zero network/DB/Temporal dependencies.

### 2. Implement `3.7.PL-17` Architecture Zone Lint Gates (`ADR-019` & `REQ-010`)
- Configure `eslint.config.mjs` (`eslint-plugin-boundaries`, `@typescript-eslint/consistent-type-imports`, `no-restricted-globals` / `no-restricted-imports` banning `fetch`, `fs`, `net`, `child_process`, `process.env` in Zones A & B) and `.dependency-cruiser.cjs` enforcing:
  - **Zone A (`packages/workflow-core`):** Allows ONLY `@opentelemetry/api` and internal schema validation (Zod kept internal, Standard Schema / JSON Schema at public `.d.ts` boundaries per `ADR-018`); forbids all runtime AND `import type` imports of `@backstage/*`, `@temporalio/*`, `ai`, `@ai-sdk/*`, `express`, React, and storage drivers, plus upward imports to Zones B/C/D.
  - **Zone B (`packages/reasoning-core`):** Imports Zone A plus provider-neutral `import type` from `ai` and `@ai-sdk/provider` ONLY; forbids runtime value imports of `ai`/`@ai-sdk/*`, vendor provider SDKs, frameworks, and upward imports to Zones C/D.
  - **Zone C (`packages/*-adapter`, `plugins/*`):** Downward imports only; `plugins/platform-backend` may import only the Temporal client surface (`@temporalio/client`), never `@temporalio/worker` or handler bundles (`WB30`).
  - **Zone D (`apps/execution-worker`, `apps/token-broker`):** Composition roots; no D-to-D code imports.
- Add automated lint/boundary fixture tests (both **must-fail** invalid import/global fixtures and **must-pass** legitimate adapter fixtures) verifying that violations fail with diagnostics naming the allowed destination.

### 3. Implement `L0.1` Portable Contracts & Pure Structural Validation in `packages/workflow-core`
- **`src/ports/determinism.ts`:** Portable `Clock` (`nowMs()`, `nowIso()`) and `IdGenerator` (`nextId()`) ports (`ADR-019` Q12); ambient `Date.now()` / `Math.random()` / `crypto.randomUUID()` must never write into `graphIR` or `manifestDigest`.
- **`src/ir/schema.ts` & `src/ir/canonical.ts`:**
  - Versioned `SerializedGraphIR` (`irVersion: 1`), node types (`step`, `choice`, `parallel_for_each`, `approval`, `subflow`), closed exclusive branch descriptors (`otherwise` explicit; `no_branch_matched` semantics), `ExtensionManifestEntry` (`name`, `version`, `hookCategories`, `uiBadge?`), `DefinitionManifest` (`manifestVersion: 1`, `definitionId`, `revision` / `manifestDigest`, `handlersDigest`, `graphIR`, `inputJsonSchema`, `outputJsonSchema?`, `stateSchemaVersion`, `requiredCapabilities`, `extensions`, `ui`), and `DefinitionRef`.
  - Iterative (non-recursive) pre-parse prototype-key rejection (`Object.hasOwn` check rejecting `__proto__`, `prototype`, `constructor` at any depth per `WB29` / `REQ-010`) and deterministic canonical JSON serialization (`canonicalJsonStringify`) + SHA-256 `computeManifestDigest` / `verifyDefinitionManifestDigest`.
  - Ensure public exports in `packages/workflow-core/src/index.ts` expose Standard Schema / JSON Schema interfaces rather than raw Zod types (`ADR-018`).
- **`src/ir/validate.ts`:**
  - Pure structural graph validator (`validateGraphIR(ir, options?)`) returning structured diagnostics (`PlatformDiagnostic[]` with stable codes & JSON-pointer paths) that deterministically rejects:
    - Unsupported `irVersion` or unimplemented V1 features (`WB28`),
    - Duplicate node IDs, missing entry node, or dangling edge source/target IDs,
    - Unreachable nodes or cycles lacking an explicit bounded exit condition,
    - Exclusive `choice` nodes configured with `errorPolicy: 'continue'` when no explicit error route is declared (`WB27`),
    - Non-serializable/function values or invalid prototype keys inside `graphIR` / `DefinitionManifest`,
    - `DefinitionManifest` digest mismatches (`verifyDefinitionManifestDigest`).

### 4. Verification & Exit Evidence (`L0.1`)
- Run `yarn install` (if dependencies were added), `yarn typecheck`, `yarn lint`, `yarn depcruise` (or equivalent script), and `yarn test` in `packages/workflow-core`.
- Verify with unit and fixture tests that:
  1. Identical definitions + extension entries produce byte-identical canonical JSON and identical `manifestDigest`, while changing a handler digest, extension version, or node structure mints a new `(definitionId, manifestDigest, handlersDigest)` identity.
  2. Public `.d.ts` output of `packages/workflow-core` contains zero leaked framework, vendor, or raw Zod types.
  3. All structural negative cases (duplicate nodes, dangling edges, unguarded cycles, prototype keys, unsupported features, digest mismatch) and zone-boundary lint fixtures pass as expected.

```

Look at how honest and clear that report is—and how useful those exact gap findings are! Notice that running Layer 3 Part 2 uncovered real integration gaps across the runtime and control plane (`no workflow transition to AWAITING_REAUTH`, `missing parked-run migration`, `incomplete isolation seams`, `test-local rather than production budget ledger`, and `snapshot-only replay histories`), which is the **exact** reason Layer 3 exists.

Let's close those remaining gaps cleanly in one focused **Layer 3 (Part 3 — Close Remaining Runtime Gaps & Full `WB36` / `S1`–`S3` Behavioral Gates)** session (without running `yarn install`, since all dependencies are already installed in `.yarn/cache` and `@rspack/binding` is an unrelated optional binary):

1. **`AWAITING_REAUTH` Workflow Transition & Verified Resume (`S3` / `ADR-021` §2.10):**
   - Wire `AWAITING_REAUTH` suspension in `packages/temporal-adapter/src/workflow/interpreter.ts` when an Activity returns `NodeErrorEnvelope` with code `AWAITING_REAUTH` (`7d` / `168h` default TTL, `30d` ceiling, `reauth_expired` terminal timeout), plus the post-signal verification Activity (`verifyReauthActivity`) checking `TokenBroker` / `PermissionsService` before resuming.
2. **Parked-Run Forward-Only `.configureVersion` Migration (`WB28` / `ADR-017`):**
   - Wire Activity-hosted forward-only `.configureVersion` state migration in `packages/temporal-adapter/src/workflow/interpreter.ts` when resuming a parked run whose snapshot `schemaVersion` matches a declared migration path, rejecting invalid migrated state terminally.
3. **Production Budget Ledger & Remaining Isolation Seams (`WB40` & `WB38`):**
   - Wire the production `FinOpsLedgerStore` (`PostgresFinOpsLedgerStore` / in-memory SQL-compatible test adapter) into `WB40` so nested fan-out/loops × failover/retry × child runs × `continueAsNew` rollovers exercise the real `reserveMany` / `settle` / `release` ledger implementation rather than a test-local stub.
   - Complete all 9 seams in `WB38` (`admission`, `snapshot/listing`, `event append`, `live/replayed SSE`, `artifacts/memory/vector/targets`, `approval/cancel`, `child workflow`, `background reconciliation`, `post-continueAsNew segments`).
4. **Full `Worker.runReplayHistories` Execution (`WB18`) & Live `workbench` E2E Hook (`RUN_WB36_E2E=1`):**
   - Execute real Temporal `History` payloads through `Worker.runReplayHistories` (warm + `maxCachedWorkflows: 0`) across all 8 scenarios, and wire `RUN_WB36_E2E=1` to run `S2`, `S3`, `WB28`, `WB33`, `WB38`, and `WB40` end-to-end against your `workbench` PostgreSQL + Temporal stack.

Commit Layer 3 Part 2, and run **Layer 3 (Part 3)** in a fresh Cline session on **Standard** effort using the prompt below:

markdown

```
MODE: IMPLEMENT (LAYER 3, PART 3 — CLOSE REMAINING RUNTIME GAPS & COMPLETE WB36 / S1–S3 GATES)
WRITE FILES: YES

You are closing the exact remaining implementation and gate gaps identified in Layer 3 Part 2 so that `yarn test:release-gates` executes complete behavioral verification for `WB18`, `WB28`, `WB33`, `WB38`, `WB40`, `S1`, `S2`, and `S3`. Do NOT run `yarn install` (all workspace dependencies are already installed). Do NOT modify any files under `docs/`.

### 1. Wire `AWAITING_REAUTH` Suspension & Verified Resume in Workflow Interpreter (`packages/temporal-adapter`)
- In `packages/temporal-adapter/src/workflow/interpreter.ts`:
  - When a step Activity returns a `NodeErrorEnvelope` with `code === 'AWAITING_REAUTH'` (`disposition === 'suspend'`), transition the workflow state to `AWAITING_REAUTH`, start a deterministic TTL timer (`7 days` / `168h` default, configurable up to `30 days`, expiring terminally with `reauth_expired`), and await the `reauthCompleted` signal (`{ connectionId, consentRef }`).
  - On signal receipt, invoke a mandatory `verifyReauthActivity` against `TokenBroker` / `PermissionsService` (`ADR-021` §2.10) before resuming execution—rejecting `account_mismatch` (`ACCOUNT_MISMATCH_ON_RECONNECT`), `connector_changed`, `flow_mismatch`, or `access_revoked` without trusting the raw signal alone.

### 2. Wire Parked-Run Forward-Only `.configureVersion` Migration (`packages/temporal-adapter`)
- In `packages/temporal-adapter/src/workflow/interpreter.ts`:
  - When a resumed run's state `schemaVersion` precedes the pinned `DefinitionManifest`'s `stateSchemaVersion`, execute the matching forward-only Activity-hosted `.configureVersion` migration (`ADR-017` / `WB28`), preserving historical decisions/evidence and failing terminally if migration validation fails.

### 3. Complete All 9 `WB38` Isolation Seams & Production `FinOpsLedgerStore` `WB40` Gate
- **`WB38` (All 9 Seams):** Complete behavioral tests across all 9 seams (`admission`, `snapshot/listing`, `event append`, `live/replayed SSE`, `artifacts/memory/vector/targets`, `approval/cancel`, `child workflow`, `background reconciliation`, `post-continueAsNew segments`) with two synthetic tenants (`tenant-alpha`, `tenant-beta`) and identical ID shapes.
- **`WB40` (Production Budget Ledger):** Wire `WB40` against the production `FinOpsLedgerStore` implementation (`packages/storage-postgres`) rather than a test-local stub, verifying `reserveMany` pre-flight rejection, nested fan-out/retry/child/`continueAsNew` cumulative accounting, `unknownUsage` caps, and `FINOPS_BUDGET_EXCEEDED` + LIFO compensation.

### 4. Complete `Worker.runReplayHistories` (`WB18`) & Live `workbench` Hook (`RUN_WB36_E2E=1`)
- Upgrade `WB18` replay history fixtures (`fixtures/replay-histories/*.json`) to complete Temporal `History` objects executed via `@temporalio/worker`'s `Worker.runReplayHistories` (both warm and `maxCachedWorkflows: 0` cold replay) across all 8 scenarios.
- Update `run-release-gates.mjs` and `collect-release-evidence.mjs` so:
  - In hermetic CI mode (no live Temporal/PostgreSQL server), all hermetic behavioral gates (`WB18`, `WB28`, `WB33`, `WB38`, `WB40`, `S1`, `S2`, `S3`) execute in full and report `PASS` (while `liveStackVerification` is explicitly marked `PENDING_WORKBENCH_RUN` until executed with `RUN_WB36_E2E=1` against `workbench`).
  - When `RUN_WB36_E2E=1` is set against `workbench` PostgreSQL + Temporal, `liveStackVerification` runs against the live stack and transitions the overall `CD-15` verdict to `GO`.

### 5. Verification
- Run `yarn typecheck --force`, `yarn lint --force`, `yarn depcruise`, `yarn test`, `yarn test:release-gates`, and `git diff --check` and confirm all checks pass.
```

Use code with caution.

Commit Layer 3 Part 2, run **Layer 3 (Part 3)** in a fresh Cline session on **Standard** effort, and paste Cline's summary here once it finishes—then we can run the final `RUN_WB36_E2E=1` verification against your `workbench` Compose stack!
