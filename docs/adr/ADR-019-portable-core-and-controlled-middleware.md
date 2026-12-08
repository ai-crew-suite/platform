# ADR-019: Portable Core and Controlled Middleware

- **Status:** Accepted
- **Date:** 2026-12-07
- **Originating Subsystem:** 07 Cross-Cutting NFRs/Security/Observability
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md)
- **Related Candidates:** `BD-08`, `BD-11`, `CF-04` (remaining middleware/extension portion of `3.1.UR-06`; tracing-hook portion resolved by `ADR-003`), `3.3.UR-07`, `3.6.PL-12` (zone placement constraint), `3.7.PL-17` (architecture lint gate rules)
- **Dependent REQ IDs:** REQ-106, REQ-116, REQ-132, REQ-134–REQ-135, REQ-137, REQ-201, REQ-305, REQ-323, REQ-331
- **Supersedes:** None

## Context

BD-08 (portable core) and BD-11 / CF-04 (middleware vs. tracing ban) share one underlying question: **which code may know about which frameworks, and through what sanctioned seams can behavior be added?** 01 proposed two overlapping lifecycle APIs — `.extend()` and `.addInterceptor()` — while CD-09, 06 §No Custom APM/Tracing Extension Points, and 07 §OpenTelemetry Standardization forbid bespoke tracing or APM hooks. Discovery did not say whether AI SDK types are allowed, which contracts belong inside the core, or what lint gates must enforce. If AI SDK types were banned everywhere, we would rebuild the AI SDK message model, which CD-06 rejects. The tracing-hook portion of CF-04 and Decision C (Langfuse path) are already resolved by [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md); Q2 (schema boundary) and Q10 (revision identity) are already resolved by [ADR-018](./ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md). This ADR resolves the remaining boundary and middleware questions of RFC-001 (Q1, Q3–Q8, Q11, Q12).

## Decision

### 1. Four-Zone Dependency Architecture (Zones A–D)

Zones are **contract zones**, not packages (CD-03). Zone membership is declared per source root in lint configuration, so CF-12 renames don't change the rules. Dependencies point **downward only**. Zones A and B never import Zone C or D. Domain workflow definitions import only Zone A plus their own helpers.

- **Zone A: Portable contracts.** No runtime *or* type import of Backstage (`@backstage/*`), Temporal (`@temporalio/*`), the AI SDK (`ai`, `@ai-sdk/*`), web / UI frameworks (React, `express`), storage drivers, or vendor telemetry SDKs — including `import type`. Public Zone A contracts must keep `.d.ts` surfaces insulated from vendor churn (Q11). The sole exception is `@opentelemetry/api`, approved in Zone A as the sole vendor-neutral telemetry port (Q3); no custom `TelemetrySink` interface exists (`AuditLogSink`, `RunStore` events, and `FinOpsLedgerStore` remain separate business/compliance ports). Standard Schema / JSON Schema at public boundaries; Zod internal (Q2, resolved by ADR-018).
- **Zone B: Reasoning core.** Type-only (`import type`) from provider-neutral `ai` and `@ai-sdk/provider` allowed in Zone B (`03`) only; zero runtime value imports of `ai` or `@ai-sdk/*` in Zones A & B (Q1). Vendor provider packages (`@ai-sdk/<vendor>`) and runtime model calls stay in the model adapter (Zone C). Platform-owned, versioned schemas for Graph IR, persisted workflow state (`TState`), and checkpoint/run records — never AI SDK types — so an SDK upgrade doesn't silently change persisted data (CD-15).
- **Zone C: Adapters.** Backstage, Temporal, store, and model adapters only. Ports live in Zone A; `runtimeStoreExtensionPoint` and the `AuditLogSink` extension point are Zone C registration adapters for those ports in the Backstage process (`3.6.PL-12` zone placement constraint).
- **Zone D: Composition roots.** The Backstage backend and each worker process; SDK, processors, and exporters in Zone D only. Workers bind the same Zone A ports without Backstage (dedicated out-of-process workers per SD-02 / RFC-200).

**Determinism (Q12):** Injected `Clock` and `IdGenerator` ports are required for runtime logic. Ambient clock/IDs are strictly prohibited from writing into `graphIR` or `manifestDigest` (allowed only in non-IR compile-time diagnostic/log metadata). Structural graph validation is pure; environment-dependent preflight receives a snapshot from an adapter.

| Dependency | Zone A: Portable contracts | Zone B: Reasoning core | Zone C: Adapters | Zone D: Composition roots |
| :-- | :-- | :-- | :-- | :-- |
| `@backstage/*`, `express`, React | ✗ (incl. `import type`) | ✗ | Backstage adapter only | ✓ |
| `@temporalio/*` | ✗ (incl. `import type`) | ✗ | Temporal adapter only | ✓ |
| `ai`, `@ai-sdk/provider` (provider-neutral) | ✗ (incl. `import type`) | **Type-only** (`import type`) | ✓ | ✓ |
| `@ai-sdk/<vendor>` provider packages | ✗ | ✗ | Model adapter only | ✓ |
| Storage/cache drivers | ✗ | ✗ | Store adapters only | ✓ |
| `@opentelemetry/api` | ✓ (telemetry port) | ✓ | ✓ | ✓ |
| `@opentelemetry/sdk-*`, exporters, vendor SDKs | ✗ | ✗ | ✗ | ✓ (bootstrap only) |
| Schema library (Zod, Standard Schema) | ✓ | ✓ | ✓ | ✓ |
| Direct I/O globals | ✗ | ✗ | ✓ | ✓ |

### 2. Four-Lane Middleware & Extension Architecture

There are exactly **four** lanes. No other lane exists (CD-13). Behavior that fits none of them requires a new RFC, not a new hook.

| Lane | Who registers | Where it runs | Purpose | Not allowed |
| :-- | :-- | :-- | :-- | :-- |
| **1. Author extensions** (`.extend({ authoring?, execution?, events? })`) | Workflow authors and reusable extension libraries deployed with the workflow | Authoring hooks: compile time (Zone A). Execution hooks: inside the step Activity, per attempt. Event hooks: before platform egress. | Behavioral composition: authoring policy checks, failure notification via governed capabilities, caching, and state annotations | Tracing/APM export, privileged enforcement, bypassing governed capabilities, running in workflow (replay) code |
| **2. Platform mandatory chain** | Platform only | Wraps every step attempt and every outbound event. Always outermost. | Authorization and tenant binding, budget gates, audit, result and egress redaction, state and event schema validation | Author or third-party registration, opt-out |
| **3. Infrastructure interceptors** | Composition roots (Zone D) from a closed platform list | Temporal client/worker interceptors and Backstage middleware (Zone C) | OTel context propagation, identity-reference propagation (BD-05), payload codec | Exposure to workflow authors, business logic |
| **4. Observability** | Nobody "registers" code. Composition roots configure the OTel SDK. | Ambient `@opentelemetry/api` in every zone. SDK, processors, and exporters in Zone D only. | Platform auto-instrumentation (step, extension, helper, model, and capability spans). Domain code may add policy-compliant spans and attributes. | Any platform `TracingPluginHook`, vendor SDK in Zones A–C, or telemetry export affecting workflow outcome |

**Q7 resolved (Option B1):** adopt `.extend({ authoring?, execution?, events? })` as the sole author-facing extension API and retire `.addInterceptor()`.

**Hook rules:**

- **Authoring (`onStepAdded`) — Q4:** validate and annotate only (`AuthoringDiagnostic` + safe bounded metadata). Injecting sidecar steps, removing edges, or mutating graph topology is forbidden. Authoring hooks run only during `.compile()`, are subject to Zone A rules, may return diagnostics that fail compilation, and the resulting IR must remain deterministic.
- **Execution (`wrapStep`):** runs in the same Activity as the handler, once per attempt, with the same governed step context and **no added authority**. Any external effect goes through governed capabilities, never raw network access. Returned state deltas pass platform state-schema validation. **Q6:** silent error-to-success swallowing is forbidden; governance/security denials (`POLICY_DENIED`, `APPROVAL_REJECTED`, `BUDGET_EXCEEDED`, `TENANT_MISMATCH`, `CANCELLED`) cannot be caught or overridden; `execution.wrapStep` may enrich error metadata within `OWN-10`, narrow retryability (`transient → permanent`), or implement an explicit fallback that emits an audited fallback marker (`AuditLogSink` + `failed_but_handled` facet).
- **Events (`transformEvent`) — Q5:** scoped strictly to author-emitted custom events (`author.*` namespace in `RFC-006`, enrich or suppress via `null`). Platform canonical lifecycle, approval, error, budget, security, and terminal events are invisible/immutable to Lane 1. Lane 2 egress (`RedactionEngine`, schema validation, tenant/sequence stamping) always runs last. Event classes and framing are owned by BD-06.
- **Scope — Q8:** "Global" means *all applicable steps of this workflow*. Deployment-wide author extensions are deferred out of V1; explicit per-workflow `.extend(...)` only. Deployment-wide enforcement lives in Lane 2 platform mandatory chains and Lane 3 composition-root interceptors.
- **Manifest:** `.compile()` records `ExtensionManifestEntry` values in the IR. This feeds run-inspector badges and definition revision identity (Q10, resolved by ADR-018: `ExtensionManifestEntry[]` (`name` + `version`) hash into `manifestDigest`). Extension code deploys with handlers. The IR never carries live functions (CD-05).

**Execution order for one step attempt:**

```text
Temporal Activity attempt N
└─ Lane 3: infrastructure interceptors (OTel context extract, identity-reference binding)
   └─ Lane 2: platform pre-chain (authorization/tenant check, budget gate)       ← always outermost
      └─ Lane 1: extension[0].wrapStep            (registration order = onion order)
         └─ Lane 1: extension[1].wrapStep
            └─ step handler
      ← state delta → state-schema validation
   ← Lane 2: platform post-chain (result redaction, audit)
Lane 4 spans: activity › platform.step › extension.<name> › helper.<name> / model / capability
```

**Outbound event path:**

```text
step/handler emits author event
  → Lane 1 transformEvent (registration order; null drops)
  → Lane 2 platform egress (schema validation, tenant stamp, redaction)   ← final, cannot be bypassed
  → stream transport (BD-06)
```

### 3. Architecture Lint Gates (`3.7.PL-17`)

The gates enforce only the zone rules above. They are not a blanket "no dependencies" rule.

1. **Direct import rule:** Restricted imports per zone, including a type-only allowance where §2.2 permits it (for example, `allowTypeImports` with `consistent-type-imports`).
2. **Transitive rule:** A dependency-graph check that catches forbidden frameworks reached through re-exports or intermediate modules.
3. **I/O globals rule:** Zone A and Zone B may not reference `fetch`, `fs`, `net`, `child_process`, or `process.env`.
4. **Fixture tests:** For each rule, one fixture that must fail and one legitimate adapter import that must pass.
5. **Diagnostics name the fix.** For example: `"Zone A cannot import @temporalio/workflow; move this into the Temporal adapter."`

**Q11 tooling:** Enforce zone rules via `eslint-plugin-boundaries` + `dependency-cruiser` + positive/negative fixture tests; `verbatimModuleSyntax` + `@typescript-eslint/consistent-type-imports` enforce Zone B `import type` strictness; Zone A forbids all imports (including `import type`) of forbidden frameworks in public Zone A contracts so `.d.ts` surfaces stay insulated from vendor churn. Extracting/standardizing the shared lint config in the separate lint-tooling repository is recorded as a deferred roadmap item. These gates complement, and don't replace, the driver network-import rule in the same capability item, which 04 and 07 own. Static checks are guardrails, not a security boundary.
## Alternatives Considered

1. **Option A2: Literal zero-framework core, including the AI SDK** — Maximum isolation and a single simple lint rule, but forces a platform-owned message / tool-call / part hierarchy — effectively a second AI SDK (conflicts with CD-06's intent) — with conversion layers risking loss of provider-required parts. Rejected.
2. **Option A3: Convention only, no enforced boundary** — No upfront cost, but boundaries erode quickly: Backstage `coreServices` or Temporal imports leak into handlers, dedicated workers can't load workflow packages without bundling Backstage, and headless evals require booting infrastructure. Rejected.
3. **Option B2: Keep both APIs with narrowed roles (`.extend()` = authoring only; `.addInterceptor()` = execution and events only)** — The API name signals the phase, but two registration paths, ordering rules, and manifest entries; reusable libraries needing both phases must register twice; the audience split is not enforceable. Rejected.
4. **Option B3: Both APIs as discovered (overlapping), with telemetry wrappers allowed in `.extend()`** — No design work, but directly conflicts with CD-09; overlapping execution hooks have undefined relative ordering; telemetry failures could alter outcomes. Rejected.
5. **Option B4: Add a platform `TracingPluginHook` / APM extension point alongside OTel** — Convenient for vendors without OTel support, but prohibited by confirmed CD-09; recreates span lifecycle, parenting, propagation, and sampling; fragments cross-process correlation. Rejected.
6. **Option C3: Langfuse SDK used directly by runtime or core code** — Fastest initial integration, but violates CD-09 and the zone rules; vendor lock-in inside workflow and reasoning code; makes Langfuse a de facto required dependency. Rejected (Decision C: C1 adopted, C2 fallback per ADR-003).

## Consequences

- **01 (Workflow Authoring SDK):** Zone A authoring contracts; the `.extend({ authoring?, execution?, events? })` contract and authoring-hook validate/annotate-only semantics; extension manifest in the Graph IR; port interface placement for the author-facing context. `.addInterceptor()` is retired.
- **02 (Durable Execution Engine):** Placement of execution hooks inside step Activities; `StepAttemptInfo`; ordering relative to the platform chain; Lane 3 Temporal interceptor set (OTel and identity-reference propagation per BD-05).
- **03 (Agent Reasoning Runtime):** Zone B reasoning core rules; the model adapter as the only runtime AI SDK and provider import site; AI SDK telemetry settings; Zone B `import type` allowance enforced via `verbatimModuleSyntax` + `@typescript-eslint/consistent-type-imports`.
- **06 (Backstage Control Plane):** Backstage adapter and extension points as Zone C registration adapters (`3.6.PL-12`); final egress stage for events; inspector badges from the extension manifest.
- **07 (Cross-Cutting):** Zone definitions and architecture lint gates (`3.7.PL-17`, lint portion); OTel standard and composition-root SDK bootstrap; mandatory redaction span processor hookup; Langfuse integration path per resolved SD-12 / ADR-003; injected `Clock` / `IdGenerator` ports enforcing IR determinism.
- Resolves **BD-08**, **BD-11**, and **CF-04** (remaining middleware/extension portion; excluding CF-12). Ratifies [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md) as `Accepted → ADR-019`.

## Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Type-only imports still couple Zone B to AI SDK major versions at compile time | Zone B breaks on AI SDK major bumps | Provider-neutral types only; vendor packages banned from Zone B; platform-owned persisted schemas insulated from SDK churn; mapping code with round-trip tests |
| Two zone rule sets to maintain | Rule drift between zones | Per-source-root zone declarations + fixture tests; CF-12 renames don't change rules |
| A single `.extend()` object with three categories can invite overreach | Authors exceed hook authority | Per-category rules enforced by types and tests; Q4/Q5/Q6 guardrails; Lane 2 egress and state-schema validation always run last/outermost; extension exceptions attributed in spans (`extension.<name>`) |
| Event-hook limits depend on the BD-06 event taxonomy | Taxonomy drift breaks transform visibility assumptions | `author.*` namespace scoping; platform canonical events invisible/immutable to Lane 1; coordination with RFC-006 / ADR-010 |
| Lint gates can miss dynamic imports or code generation | Accidental coupling leaks past static checks | Transitive dependency-graph rule (dependency-cruiser) + positive/negative fixture tests reduce risk; gates are guardrails, not a sandbox |
| Platform-owned persisted schemas need mapping code with round-trip tests | Lossy conversion of provider-required parts (tool-call IDs, signed reasoning) | Versioned persisted forms; round-trip tests; no lossy simplification |
| Shared lint config extraction deferred to separate repo | Cross-repo standardization lags | Recorded as deferred roadmap item; gates live in this repo until then |

## Sources

- `docs/rfc/RFC-001-portable-core-and-middleware.md` — §2.2 Dependency zones; §2.3 Architecture lint gates; §2.4 Sanctioned extension and middleware lanes; §2.5 Observability integration; §2.6 Backstage extension points; §3 Decisions A/B/C; §5 Q1–Q12 resolutions
- `docs/discovery/01-workflow-authoring-sdk.md` — §Three-Tier Monorepo Package Split; §`.extend(extensionPlugin)`; §`.addInterceptor(interceptor)`
- `docs/discovery/02-durable-execution-engine.md` — §Decoupled Worker Interceptors; §Temporal Retry & Determinism Guardrails for `.extend()` Middleware; §Activity-Scoped Execution of `.addInterceptor()` Lifecycle Hooks
- `docs/discovery/03-agent-reasoning-runtime.md` — §Framework-Agnostic Reasoning Core
- `docs/discovery/06-backstage-control-plane.md` — §No Custom APM/Tracing Extension Points; §`runtimeStoreExtensionPoint` & Per-Contract Registration Guards; §Middleware Extension Badges; §Outbound SSE Event Shaping & Mandatory Platform Interceptors
- `docs/discovery/07-nfrs-security-observability.md` — §OpenTelemetry Standardization & Ban on Custom Tracing Hooks; §Zero-Framework Core Package Boundary & Architecture Lint Gates
- `docs/requirements/RELEASE-SCOPE.md` — §2 (CD-03, CD-04, CD-05, CD-06, CD-08, CD-09, CD-13, CD-14); `3.1.UR-06`; `3.3.UR-07`; `3.6.PL-12`; `3.7.PL-17`; `3.7.UR-02`; §5 SD-12, SD-19; §6 CF-04; §7 BD-08, BD-11
- [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md) — §5 CF-04 Clarification; Decision C (C1 adopted, C2 fallback)
- [ADR-018](./ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md) — Q2 schema boundary; Q10 revision identity (`ExtensionManifestEntry[]` → `manifestDigest`)



