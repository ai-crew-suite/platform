# RFC-001: Portable Core Boundary and Controlled Middleware Model

- **Status:** Accepted
- **RFC ID:** `RFC-001`
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing). BD-08 and BD-11 list 01 as their expected first pass; this RFC uses the cross-cutting block because the boundary spans five subsystems.
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 06 Backstage Control Plane, 07 NFRs/Security/Observability
- **Related Candidates:** BD-08, BD-11, CF-04. Consumes the confirmed CD-03, CD-04, CD-05, CD-06, CD-08, CD-09, CD-13, and CD-14. Consumes resolved SD-12 ([ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)): the tracing-hook portion of CF-04 is settled (no parallel proprietary APM/tracing callback API in core; standard OTel instrumentation, domain child spans, Temporal OTel interceptors, and behavioral middleware are permitted), and this RFC's Decision C is answered (C1 adopted, C2 as fallback). SD-19 resolved → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md) (2026-12-04): Tier 1 `v1.0.0` extension contract, Standard Schema boundary (Q2), extension entries in revision identity (Q10). CF-12 (package naming) is explicitly out of scope.
- **Related Capability Map IDs:**
  - `3.1.UR-06` `.addInterceptor` / `.extend` vs. the tracing-hook ban (owns)
  - `3.3.UR-07` Framework-agnostic core ports-and-adapters boundary (owns)
  - `3.6.PL-12` `AuditLogSink` and `runtimeStoreExtensionPoint` extension points (constrains where port contracts live; does not define store semantics)
  - `3.7.PL-17` Data-retention purge standard. Architecture lint gates - core package boundary, driver network imports (owns the architecture lint gate portion only; retention purge is out of scope)
  - `3.7.UR-02` Langfuse as a launch dependency (constrains how Langfuse integrates: OTel-only and outside the core; launch role resolved by SD-12 → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md))
- **Dependent REQ IDs:** REQ-022–REQ-023, REQ-106–REQ-107, REQ-116–REQ-117, REQ-132, REQ-134–REQ-135, REQ-305, REQ-323, REQ-330–REQ-331, REQ-639
- **Target ADR(s):** [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) (Decision C), [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md)

## 1. Problem Statement & Constraints

### 1.1 Why decide this now

Two unresolved boundaries share one underlying question: **which code may know about which frameworks, and through what sanctioned seams can behavior be added?**

- **BD-08 (portable core):** Discovery proposes a core free of Backstage, Temporal, databases, and direct I/O (07 §Zero-Framework Core Package Boundary; 03 §Framework-Agnostic Reasoning Core). It also proposes a three-tier split for worker portability (01 §Three-Tier Monorepo Package Split). Resolved SD-02 fixes execution in dedicated out-of-process workers, so this portability boundary must not introduce an embedded Backstage execution path. Discovery doesn't say whether AI SDK types are allowed, which contracts belong inside the core, or what lint gates must enforce. If AI SDK types were banned everywhere, we would rebuild the AI SDK message model, which CD-06 rejects.
- **BD-11 / CF-04 (middleware vs. tracing ban):** 01 proposes two overlapping lifecycle APIs: `.extend()` (with `onExtend`, `onStepAdded`, and `onStepRun`) and `.addInterceptor()` (with `onStepEnter`, `onStepExit`, and `transformEvent`). `.extend()` lists **telemetry wrappers** as an intended use. CD-09, 06 §No Custom APM/Tracing Extension Points, and 07 §OpenTelemetry Standardization forbid bespoke tracing or APM hooks. 07 §Unified Observability and §Self-Hosted Langfuse Trace Anatomy also propose a Langfuse "bridge" without saying how it is packaged.

Each subsystem builds on both decisions: the first 01 requirements pass, the worker-side interpreter (02), the reasoning core (03), and Backstage extension points (06). If we leave them open, 01 will draft its `Undecided` extension API on top of an `Undecided` package boundary.

### 1.2 Non-negotiable invariants (inputs, not decided here)

| Ref | Invariant |
| :-- | :-- |
| CD-03 | Requirements name contracts and ownership, not packages. |
| CD-04 | Workflow code is deterministic orchestration. All non-deterministic I/O runs in Activities. |
| CD-05 | Authoring compiles to a serializable Graph IR. Live functions are never serialized into the IR. |
| CD-06 | The Vercel AI SDK is the only platform reasoning runtime. There is no second platform model/message hierarchy. |
| CD-07 | Authorization is mandatory and fail-closed. It can never be opt-in. |
| CD-08 | No raw secrets or live credentials in workflow state, history, checkpoints, or telemetry. |
| CD-09 | Tracing uses the standard OpenTelemetry (OTel) SDK with W3C propagation. Core packages define no bespoke tracing or APM extension points. |
| CD-13 | No runtime "define your own extension point" escape hatch. |
| CD-14 | Invalid registrations fail boot. Registries freeze after boot. |

### 1.3 Scope

**In scope:**

1. The dependency zones for platform contracts and code, including what each zone may import.
2. Where AI SDK types are allowed.
3. What the architecture lint gates enforce.
4. The set of sanctioned extension and middleware lanes, with their execution placement, ordering, and limits.
5. How observability integrations (including Langfuse under resolved SD-12) attach without custom tracing hooks.

**Out of scope (consumed from other decisions):**

| Topic | Owner |
| :-- | :-- |
| Package names and count | CF-12 / implementation plan |
| Langfuse launch role | SD-12 (resolved → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)) |
| Which surfaces are semver-stable | SD-19 (resolved → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)) |
| Retry, idempotency, and uncertain outcomes | BD-01 |
| Store semantics and state authority | BD-02, OWN-01, OWN-05 |
| Fluent type inference | BD-03 |
| Worker deployment topology (dedicated out-of-process only, fixed by SD-02) and version routing | BD-04 / RFC-200 |
| Identity header contents | BD-05 |
| Run-stream wire format | BD-06 / CF-08 |
| Redaction policy and reversibility | BD-09 |
| Error taxonomy | OWN-10 |

## 2. Proposed Architecture & Shared Contracts

> Approved as Accepted by [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md).

### 2.1 Terms

Discovery uses three properties interchangeably. This RFC keeps them separate:

- **Portable:** No runtime *or* type import of Backstage, Temporal, the AI SDK, web / UI frameworks, storage drivers, or vendor telemetry SDKs. Zone A is fully portable. Zone B is portable except for the type-only AI SDK allowance proposed in §2.2.
- **Pure:** No I/O and no ambient non-determinism (clock, randomness, environment). This applies to selected logic such as structural graph validation, not to an entire zone.
- **Dependency-free:** No third-party libraries at all. This is **not** a goal. A portable zone may use a schema library or the OTel API.

### 2.2 Dependency zones

Zones are **contract zones**, not packages (CD-03). Zone membership is declared per source root in lint configuration, so CF-12 renames don't change the rules.

![image 1](/home/kevin/Repos/ai-crew-suite/platform/docs/rfc/images/RFC-001-portable-core-and-middleware-1.jpg)

Dependencies point **downward only**. Zones A and B never import Zone C or D. Domain workflow definitions import only Zone A plus their own helpers.

| Dependency | Zone A: Portable contracts | Zone B: Reasoning core | Zone C: Adapters | Zone D: Composition roots |
| :-- | :-- | :-- | :-- | :-- |
| `@backstage/*`, `express`, React | ✗ | ✗ | Backstage adapter only | ✓ |
| `@temporalio/*` | ✗ | ✗ | Temporal adapter only | ✓ |
| `ai`, `@ai-sdk/provider` (provider-neutral) | ✗ | **Type-only** (approved, see Q1) | ✓ | ✓ |
| `@ai-sdk/<vendor>` provider packages | ✗ | ✗ | Model adapter only | ✓ |
| Storage/cache drivers (`knex`, `pg`, `ioredis`, …) | ✗ | ✗ | Store adapters only | ✓ |
| `@opentelemetry/api` | ✓ (approved, see Q3) | ✓ | ✓ | ✓ |
| `@opentelemetry/sdk-*`, exporters, vendor APM/LLM-observability SDKs (including Langfuse) | ✗ | ✗ | ✗ | ✓ (bootstrap only) |
| Schema library (Zod, see Q2) | ✓ | ✓ | ✓ | ✓ |
| Direct I/O globals (`fetch`, `fs`, `net`, `process.env`) | ✗ | ✗ | ✓ | ✓ |

**Notes on the table:**

- **`@opentelemetry/api` is the port.** 07 §Zero-Framework lists "telemetry sinks" among injected interfaces. Reading that as a platform-defined telemetry sink interface would recreate the bespoke tracing hook that CD-09 forbids. The OTel API package is vendor-neutral and does nothing until a composition root installs an SDK, so it already fills the port role. **Q3 resolved:** `@opentelemetry/api` is approved in Zone A as the sole vendor-neutral telemetry port; no platform tracing interface exists, and no custom `TelemetrySink` interface is defined. Audit (`AuditLogSink`), run events, and the FinOps ledger are separate business contracts, not telemetry sinks (§2.6).
- **Zone B and the AI SDK.** Prompt assembly and model-facing logic exist to manipulate messages and tool calls. **Q1 resolved:** type-only imports (`import type`) from provider-neutral `ai` and `@ai-sdk/provider` are allowed in Zone B only; zero runtime value imports of `ai` or `@ai-sdk/*` are permitted in Zones A and B. Type-only imports avoid a parallel hierarchy (CD-06) without adding runtime or vendor coupling. Vendor provider packages and runtime model calls stay in the model adapter.
- **Platform-owned durable and public schemas.** The Graph IR, persisted workflow state (`TState`), and checkpoint/run records use platform-owned, versioned schemas, not AI SDK types. That way an SDK upgrade doesn't silently change persisted data or in-flight runs (CD-15). If BD-02 persists model message history, that persisted form must be versioned and must round-trip provider-required parts (tool-call IDs, opaque reasoning parts). It must not use a lossy simplification. The run-stream wire format is left to BD-06; it may adopt an AI SDK UI protocol **at the adapter edge** without affecting Zone A.
- **Structural graph validation is pure.** Environment-dependent preflight (registered capabilities, configuration snapshots) receives a snapshot from an adapter. Runtime authorization is never replaced by compile-time validation.

### 2.3 Architecture lint gates (`3.7.PL-17`, lint portion)

The gates enforce only the zone rules above. They are not a blanket "no dependencies" rule.

1. **Direct import rule:** Restricted imports per zone, including a type-only allowance where §2.2 permits it (for example, `allowTypeImports` with `consistent-type-imports`).
2. **Transitive rule:** A dependency-graph check that catches forbidden frameworks reached through re-exports or intermediate modules.
3. **I/O globals rule:** Zone A and Zone B may not reference `fetch`, `fs`, `net`, `child_process`, or `process.env`.
4. **Fixture tests:** For each rule, one fixture that must fail and one legitimate adapter import that must pass.
5. **Diagnostics name the fix.** For example: `"Zone A cannot import @temporalio/workflow; move this into the Temporal adapter."`

These gates complement, and don't replace, the driver network-import rule in the same capability item, which 04 and 07 own. Static checks are guardrails, not a security boundary.

**Q11 resolved:** Zone A forbids all imports (including `import type`) of forbidden frameworks (`@backstage/*`, `@temporalio/*`, `ai`, `@ai-sdk/*`, `express`, React, storage drivers) in public Zone A contracts so `.d.ts` surfaces stay insulated from vendor churn. Zone B allows `import type` for provider-neutral `ai` and `@ai-sdk/provider` enforced via `verbatimModuleSyntax` + `@typescript-eslint/consistent-type-imports`. Zone rules are enforced via `eslint-plugin-boundaries` + `dependency-cruiser` + positive/negative fixture tests. Extracting/standardizing the shared lint config in the separate lint-tooling repository is recorded as a deferred roadmap item.

**Q12 resolved:** Injected `Clock` and `IdGenerator` ports are required for runtime logic. Ambient clock/IDs are strictly prohibited from writing into `graphIR` or `manifestDigest`; allowed only in non-IR compile-time diagnostic/log metadata.

### 2.4 Sanctioned extension and middleware lanes (BD-11, CF-04)

There are exactly **four** lanes. No other lane exists (CD-13). Behavior that fits none of them requires a new RFC, not a new hook.

| Lane | Who registers | Where it runs | Purpose | Not allowed |
| :-- | :-- | :-- | :-- | :-- |
| **1. Author extensions** (`.extend()`) | Workflow authors and reusable extension libraries deployed with the workflow | Authoring hooks: compile time (Zone A). Execution hooks: inside the step Activity, per attempt. Event hooks: before platform egress. | Behavioral composition: authoring policy checks, failure notification via governed capabilities, caching, and state annotations | Tracing/APM export, privileged enforcement, bypassing governed capabilities, running in workflow (replay) code |
| **2. Platform mandatory chain** | Platform only (set defined by the owning RFCs) | Wraps every step attempt and every outbound event. Always outermost. | Authorization and tenant binding, budget gates, audit, result and egress redaction, state and event schema validation | Author or third-party registration, opt-out |
| **3. Infrastructure interceptors** | Composition roots (Zone D) from a closed platform list | Temporal client/worker interceptors and Backstage middleware (Zone C) | OTel context propagation (`@temporalio/interceptors-opentelemetry`), identity-reference propagation (BD-05), payload codec | Exposure to workflow authors, business logic |
| **4. Observability** | Nobody "registers" code. Composition roots configure the OTel SDK. | Ambient `@opentelemetry/api` in every zone. SDK, processors, and exporters in Zone D only. | Platform auto-instrumentation (step, extension, helper, model, and capability spans). Domain code may add policy-compliant spans and attributes. Vendor destinations are configuration. | Any platform `TracingPluginHook`, vendor SDK in Zones A–C, or telemetry export affecting workflow outcome |

**Q7 resolved (Option B1):** adopt `.extend({ authoring?, execution?, events? })` as the sole author-facing extension API and retire `.addInterceptor()`.

Illustrative contract only. Names, generics, and exact signatures belong to the 01/02 requirements and the BD-03 prototype.

```typescript
// Zone A - illustrative, not an existing API.
export interface WorkflowExtension<TState, TInput, THelpers> {
  readonly name: string;
  readonly version: string;
  readonly uiBadge?: string;

  /**
   * Compile time only. Pure and deterministic: the same definition yields the same IR. 
   */
  readonly authoring?: {
    onStepAdded?(step: Readonly<StepDescriptor<TState>>): AuthoringDiagnostic[] | void;
  };

  /**
   * Runs inside the step Activity, once per attempt. Never runs in workflow replay code. 
   */
  readonly execution?: {
    wrapStep?(
      next: StepHandler<TState, TInput, THelpers>,
      step: Readonly<StepDescriptor<TState>>,
    ): StepHandler<TState, TInput, THelpers>;
  };

  /**
   * Author-emitted events only. The output is re-validated and redacted
   * by platform egress.
   */
  readonly events?: {
    transformEvent?(event: AuthorEvent): AuthorEvent | null;
  };
}

/**
 * Portable attempt metadata, so extensions never import Temporal's Activity Info.
 */
export interface StepAttemptInfo {
  readonly attempt: number;            // 1-based
  readonly isFinalAttempt: boolean;    // derived from the compiled retry policy (BD-01)
  readonly stepId: string;
  readonly runRef: string;             // opaque reference, not a credential
}

/**
 * Recorded in the Graph IR. Contains no functions (CD-05).
 */
export interface ExtensionManifestEntry {
  readonly name: string;
  readonly version: string;
  readonly hookCategories: ReadonlyArray<'authoring' | 'execution' | 'events'>;
  readonly uiBadge?: string;
}
```

**Rules per hook category:**

- **Authoring hooks** run only during `.compile()` and are subject to Zone A rules. They may return diagnostics that fail compilation. **Q4 resolved:** authoring hooks validate and annotate only (`AuthoringDiagnostic` + safe bounded metadata); injecting sidecar steps, removing edges, or mutating graph topology is forbidden. The resulting IR must remain deterministic.
- **Execution hooks** run in the same Activity as the handler (02 §Temporal Retry & Determinism Guardrails for `.extend()`; 02 §Activity-Scoped Execution of `.extend()`).
  - They receive the same governed step context, with **no added authority**. Any external effect (for example, a Slack alert) goes through governed capabilities, never raw network access.
  - They run **once per attempt**, so "after step" does not mean "after logical completion." Use `StepAttemptInfo` to gate final-attempt-only behavior. Idempotency and retry semantics are owned by BD-01.
  - Returned state deltas pass the platform's state-schema validation.
  - **Q6 resolved:** silent error-to-success swallowing is forbidden; governance/security denials (`POLICY_DENIED`, `APPROVAL_REJECTED`, `BUDGET_EXCEEDED`, `TENANT_MISMATCH`, `CANCELLED`) cannot be caught or overridden; `execution.wrapStep` may enrich error metadata within `OWN-10`, narrow retryability (`transient → permanent`), or implement an explicit fallback that emits an audited fallback marker (`AuditLogSink` + `failed_but_handled` facet).
- **Event hooks** may enrich or suppress only **author-emitted** event classes. **Q5 resolved:** `events.transformEvent` is scoped strictly to author-emitted custom events (`author.*` namespace in `RFC-006`, enrich or suppress via `null`); platform canonical lifecycle, approval, error, budget, security, and terminal events are invisible/immutable to Lane 1. Lane 2 egress (`RedactionEngine`, schema validation, tenant/sequence stamping) always runs last. Event classes and framing are owned by BD-06.
- **Scope:** **Q8 resolved:** "Global" means *all applicable steps of this workflow*. Deployment-wide author extensions are deferred out of V1; explicit per-workflow `.extend(...)` only. Deployment-wide enforcement lives in Lane 2 platform mandatory chains and Lane 3 composition-root interceptors.
- **Manifest:** `.compile()` records `ExtensionManifestEntry` values in the IR. This feeds run-inspector badges (06 §Middleware Extension Badges) and definition revision identity (Q10). Extension code deploys with handlers. The IR never carries live functions.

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

### 2.5 Observability integration and Langfuse packaging

**The pipeline is:**

```text
Runtime code → @opentelemetry/api → OTel SDK (Zone D) → mandatory redaction span processor → exporter
  → OTel Collector (operator-owned routing/scrubbing) → Tempo / Jaeger / Datadog / Langfuse / …
```

- **Composition roots install the SDK.** The Backstage backend and each worker process are composition roots. Each installs the OTel SDK once, registers the Temporal OTel interceptors (Lane 3), and installs a **mandatory redaction span processor** whose policy is owned by BD-09. AI SDK telemetry is enabled in the model adapter. Recording raw inputs and outputs is off unless redaction policy permits it.
- **Telemetry can never control outcome.** Exporter or Collector failures may drop spans, but they must never fail, retry, or alter a run.
- **Langfuse "ships separately" (dependency question resolved by SD-12 → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)):** SD-12 is resolved: Langfuse is an **optional OTel exporter target**. Langfuse is never a dependency of Zones A–C or of the authoring surface, and traces reach Langfuse only through OTel:
  - **C1 (adopted by ADR-003):** Collector or OTLP exporter configuration that targets Langfuse's OTLP ingestion (`/api/public/otel`). This is deployment configuration with no platform code. Endpoint and attribute-mapping compatibility still needs verification in a spike.
  - **C2 (fallback, retained):** An optional, separately installable adapter that a composition root registers as an additional OTel span processor or exporter. This is still no custom hook: it uses the OTel SDK's own extension seam.
- **Not covered here.** Langfuse prompt management and Langfuse-hosted evaluation features are **not** tracing; they are permanent non-goals (`OOS-05`, `OOS-06` under ADR-003) and must never enter through this RFC's lanes. The trace deep-link mapping (`3.6.PL-16`) is settled by ADR-003: correlate via explicit OTel `traceId` metadata — never assume the Temporal `workflowId` equals a Langfuse `traceId` — with config-gated links and graceful fallback.

### 2.6 Backstage extension points and port contracts (`3.6.PL-12`)

- **Ports live in Zone A.** The store and sink interfaces (`SessionStore`, `CheckpointStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`) are Zone A port contracts. `runtimeStoreExtensionPoint` and the `AuditLogSink` extension point are **Zone C registration adapters** for those ports in the Backstage process.
- **Workers bind the same ports.** If BD-04 selects dedicated workers, the worker composition root binds the same ports without Backstage.
- **Registration rules.** Duplicate registration fails boot (CD-14). The set of extension points is fixed (CD-13).
- **Audit is not tracing.** `AuditLogSink`, run events, and the FinOps ledger are business and compliance contracts. CD-09 does not prohibit them, and they do not substitute for tracing. Their record schemas and semantics belong to OWN-05, BD-06, and OWN-02 respectively.

## 3. Alternatives Considered & Trade-offs

### Decision A - Portable core boundary (BD-08)

#### Option A1: Tiered zones with type-only AI SDK in the reasoning core (Recommended)

- **Pros:**
  - Pure logic (graph validation, budgeting, prompt assembly) is testable headlessly in milliseconds.
  - Workflow definitions are portable across worker topologies.
  - No parallel message model (CD-06).
  - Persisted and public schemas stay insulated from SDK churn.
  - Lint rules match real coupling.
- **Cons / Risks:**
  - Two zone rule sets to maintain.
  - Type-only imports still couple Zone B to AI SDK major versions at compile time.
  - Platform-owned persisted schemas need mapping code with round-trip tests.

#### Option A2: Literal zero-framework core, including the AI SDK (07 §Zero-Framework as written)

- **Pros:**
  - Maximum isolation.
  - A single simple lint rule.
- **Cons / Risks:**
  - Forces a platform-owned message, tool-call, and part hierarchy, effectively a second AI SDK (conflicts with CD-06's intent).
  - Conversion layers risk losing provider-required parts (tool-call IDs, signed reasoning).
  - Larger maintenance surface.

#### Option A3: Convention only, no enforced boundary

- **Pros:**
  - No upfront cost.
- **Cons / Risks:**
  - Boundaries erode quickly. Backstage `coreServices` or Temporal imports leak into handlers.
  - Dedicated workers can't load workflow packages without bundling Backstage (01 §Three-Tier).
  - Headless evals require booting infrastructure.

### Decision B - Extension and middleware model (BD-11, CF-04)

#### Option B1: One `.extend()` entry point with categorized hooks, plus separate platform, infrastructure, and observability lanes (Recommended)

- **Pros:**
  - Resolves the overlap: one way to add behavior, with explicit per-category semantics.
  - Mandatory enforcement can't be bypassed or omitted.
  - Tracing has exactly one path (OTel), satisfying CD-09.
  - The extension manifest supports inspector badges and revision identity.
- **Cons / Risks:**
  - Discards the `.addInterceptor()` spelling from discovery (no compatibility cost, per CD-01).
  - Event-hook limits depend on the BD-06 event taxonomy.
  - A single object with three categories can still invite overreach unless the per-category rules are enforced by types and tests.

#### Option B2: Keep both APIs with narrowed roles (`.extend()` = authoring only; `.addInterceptor()` = execution and events only)

- **Pros:**
  - The API name signals the phase (compile vs. run).
  - Close to discovery naming.
- **Cons / Risks:**
  - Two registration paths, ordering rules, and manifest entries.
  - Reusable libraries that need both phases must register twice.
  - "Plugin developer vs. platform engineer" audiences are not an enforceable boundary.

#### Option B3: Both APIs as discovered (overlapping), with telemetry wrappers allowed in `.extend()`

- **Pros:**
  - No design work.
- **Cons / Risks:**
  - Directly conflicts with CD-09: `workflow.extend(vendorTracing)` becomes a de facto tracing API.
  - Overlapping execution hooks have undefined relative ordering.
  - Telemetry failures could alter outcomes.

#### Option B4: Add a platform `TracingPluginHook` / APM extension point alongside OTel

- **Pros:**
  - Convenient for vendors without OTel support.
- **Cons / Risks:**
  - Prohibited by confirmed CD-09.
  - Recreates span lifecycle, parenting, propagation, and sampling.
  - Fragments cross-process correlation.
  - Listed only so the rejection is recorded.

### Decision C - Langfuse integration path (resolved by SD-12 → ADR-003: C1 adopted; does not reopen launch role)

#### Option C1: OTel Collector / OTLP exporter configuration only (Adopted by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md))

- **Pros:**
  - Zero platform code.
  - Swappable backend.
  - Redaction applies before export.
  - Self-hosting for regulated tenants is a deployment choice.
- **Cons / Risks:**
  - Langfuse-specific trace semantics (generations, prompt version linking) depend on attribute mapping. OTLP compatibility needs a spike.

#### Option C2: Optional separately-installed span-processor adapter registered at the composition root

- **Pros:**
  - Richer Langfuse mapping if OTLP alone is insufficient.
  - Still uses the OTel SDK's native seam.
- **Cons / Risks:**
  - Adds an optional package to maintain and version.
  - Risk of scope creep into prompt management and evals.

#### Option C3: Langfuse SDK used directly by runtime or core code

- **Pros:**
  - Fastest initial integration.
- **Cons / Risks:**
  - Violates CD-09 and the Zone rules.
  - Vendor lock-in inside workflow and reasoning code.
  - Makes Langfuse a de facto required dependency regardless of SD-12.

## 4. Failure Modes, Security & Operational Impact

- **Replay determinism:**
  - No Lane 1 code runs in workflow (replay) code.
  - Authoring hooks run only at compile time. Execution and event hooks run in Activities or at egress.
  - Workflow-side tracing comes only from Temporal's OTel interceptors (Lane 3).
  - Changing an extension's version or hook set changes the compiled manifest. Whether that changes the definition revision for in-flight runs is Q10 (CD-15, SD-19).
- **Retries:**
  - Execution middleware runs per attempt, so a side effect in middleware can repeat.
  - `StepAttemptInfo.isFinalAttempt` and BD-01's idempotency contract govern this. Middleware gets no exemption.
  - Failure-notification extensions must not alert on every transient attempt.
- **Error semantics:**
  - An extension that swallows an error could turn a failing step into a false success. The proposal forbids this unless Q6 approves an explicit, audited pattern.
  - Extension exceptions are attributed in spans (`extension.<name>`) and in the error taxonomy.
- **Authorization and authority:**
  - Lane 1 executes under the step's principal and capability grants. It can't obtain credentials (CD-08), can't call the network directly, and can't register capabilities.
  - Lane 2 is outermost, so author code can't run before authorization or after redaction.
  - Extension code has the same trust level as handler code because it deploys with it. Third-party extension distribution follows the resolved supply-chain governance of SD-18 ([ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) / [RFC-003](./RFC-003-skill-capability-pack-trust-lifecycle.md)).
- **Redaction and ZDR:**
  - The mandatory span processor and egress redaction stage are hookup points. Their policy belongs to BD-09.
  - Event transforms can't produce unredacted output because egress runs after them.
  - AI SDK input and output recording in spans is off by default.
- **Telemetry isolation:**
  - Batch export, bounded queues, and drop-on-overflow mean export failures don't fail runs.
  - Dropped-span counts are exported as metrics so silent loss is visible.
- **Latency and token budgets:**
  - Onion wrapping adds negligible overhead per extension.
  - Any model call made by an extension must go through `ModelExecutor` and is metered like any other call (OWN-02). Extensions get no unmetered model access.
- **Boundary drift:**
  - Lint gates can miss dynamic imports or code generation. Fixture tests and the transitive rule reduce this risk.
  - Gates catch accidental coupling. They are not a sandbox.
- **Stability:**
  - Resolved by [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md): the Tier 1 extension contract is `v1.0.0` semver-stable; hook semantics (ordering, per-attempt execution, event visibility) are part of that contract.

## 5. Open Questions & Resolution Checklist

- [x] **Q1 - AI SDK in Zone B:** **Resolved:** Type-only (`import type`) from provider-neutral `ai` and `@ai-sdk/provider` allowed in Zone B (`03`) only; zero runtime value imports of `ai` or `@ai-sdk/*` in Zones A & B.
- [x] **Q2 - Schema dependency in Zone A:** **Resolved by [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md):** public packages accept Standard Schema / JSON Schema at public contract boundaries; Zod stays internal, insulating downstream plugins from Zod major-version churn.
- [x] **Q3 - `@opentelemetry/api` in Zone A:** **Resolved:** Approved in Zone A as the sole vendor-neutral telemetry port; no custom `TelemetrySink` interface exists (`AuditLogSink`, `RunStore` events, and `FinOpsLedgerStore` remain separate business/compliance ports).
- [x] **Q4 - Authoring hook power:** **Resolved:** Authoring hooks (`onStepAdded`) validate and annotate only (`AuthoringDiagnostic` + safe bounded metadata); injecting sidecar steps, removing edges, or mutating graph topology is forbidden.
- [x] **Q5 - Event hook reach:** **Resolved:** `events.transformEvent` scoped strictly to author-emitted custom events (`author.*` namespace in `RFC-006`, enrich or suppress via `null`); platform canonical lifecycle, approval, error, budget, security, and terminal events are invisible/immutable to Lane 1; Lane 2 egress (`RedactionEngine`, schema validation, tenant/sequence stamping) always runs last.
- [x] **Q6 - Failure translation:** **Resolved:** Silent error-to-success swallowing is forbidden; governance/security denials (`POLICY_DENIED`, `APPROVAL_REJECTED`, `BUDGET_EXCEEDED`, `TENANT_MISMATCH`, `CANCELLED`) cannot be caught or overridden; `execution.wrapStep` may enrich error metadata within `OWN-10`, narrow retryability (`transient → permanent`), or implement an explicit fallback that emits an audited fallback marker (`AuditLogSink` + `failed_but_handled` facet).
- [x] **Q7 - Remove `.addInterceptor()`:** **Resolved (Option B1):** adopt `.extend({ authoring?, execution?, events? })` as the sole author-facing extension API and retire `.addInterceptor()`.
- [x] **Q8 - Deployment-wide author extensions:** **Resolved:** Deferred out of V1; explicit per-workflow `.extend(...)` only (deployment-wide enforcement lives in Lane 2 platform mandatory chains and Lane 3 composition-root interceptors).
- [x] **Q9 - Langfuse path:** **Resolved by SD-12 → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md):** Langfuse is an optional OTel exporter target; C1 (OTLP) is adopted with C2 retained as fallback pending an OTLP attribute-mapping spike. Prompt management and hosted evals are permanent non-goals (`OOS-05`, `OOS-06`) and stay out of this RFC.
- [x] **Q10 - Revision identity:** **Resolved by [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md):** yes — `ExtensionManifestEntry[]` (`name` + `version`) hash into `manifestDigest` under the canonical `(definitionId, manifestDigest, handlersDigest)` identity and participate in CD-15 upgrade evidence.
- [x] **Q11 - Lint tooling & type-import strictness:** **Resolved:** Zone A forbids all imports (including `import type`) of forbidden frameworks (`@backstage/*`, `@temporalio/*`, `ai`, `@ai-sdk/*`, `express`, React, storage drivers) in public Zone A contracts so `.d.ts` surfaces stay insulated from vendor churn; Zone B allows `import type` for provider-neutral `ai` and `@ai-sdk/provider` enforced via `verbatimModuleSyntax` + `@typescript-eslint/consistent-type-imports`. Enforce zone rules via `eslint-plugin-boundaries` + `dependency-cruiser` + positive/negative fixture tests; record extracting/standardizing the shared lint config in the separate lint-tooling repository as a deferred roadmap item.
- [x] **Q12 - Clock & randomness in Zone A:** **Resolved:** Require injected `Clock` and `IdGenerator` ports for runtime logic; ambient clock/IDs are strictly prohibited from writing into `graphIR` or `manifestDigest` (allowed only in non-IR compile-time diagnostic/log metadata).

## 6. Subsystem Responsibility & Target REQ Mapping

To be finalized once the RFC converges. All REQ IDs are `TBD` until the SUBSYSTEM passes assign them.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | Zone A authoring contracts; the `.extend()` contract and authoring-hook semantics; extension manifest in the Graph IR; port interface placement for the author-facing context. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Placement of execution hooks inside step Activities; `StepAttemptInfo`; ordering relative to the platform chain; Lane 3 Temporal interceptor set (OTel and identity-reference propagation per BD-05). | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | Zone B reasoning core rules; the model adapter as the only runtime AI SDK and provider import site; AI SDK telemetry settings. | `REQ-3xx` (TBD) |
| `06 backstage-control-plane` | Backstage adapter and extension points as Zone C registration adapters (`3.6.PL-12`); final egress stage for events; inspector badges from the extension manifest. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Zone definitions and architecture lint gates (`3.7.PL-17`, lint portion); OTel standard and composition-root SDK bootstrap; mandatory redaction span processor hookup; Langfuse integration path per resolved SD-12 / [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md). | `REQ-0xx` (TBD) |

**Capability-map responsibilities:**

| ID | This RFC | Relies on |
| :-- | :-- | :-- |
| `3.1.UR-06` | **Owns** the middleware-vs-tracing resolution | - |
| `3.3.UR-07` | **Owns** the portable-core boundary | - |
| `3.6.PL-12` | **Constrains**: ports are Zone A, extension points are Zone C | Store semantics from BD-02 / OWN-05 |
| `3.7.PL-17` | **Owns** the lint-gate rules for zones | Retention purge and the driver network rule are owned elsewhere |
| `3.7.UR-02` | **Constrains**: any Langfuse integration is OTel-only and outside the core | Launch role resolved by SD-12 → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) |

**Contracts consumed, not defined:**

- BD-01: retry and idempotency
- BD-04 / SD-02 / RFC-200: dedicated out-of-process worker topology and its composition-root boundary
- BD-05: identity propagation contents
- BD-06: event taxonomy and framing
- BD-09: redaction policy
- OWN-02: metering
- OWN-05: audit schema
- OWN-10: error taxonomy
- SD-12: Langfuse role (resolved → [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md); consumes this RFC's Decision C)
- SD-18: third-party extension distribution (resolved → [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) / [RFC-003](./RFC-003-skill-capability-pack-trust-lifecycle.md))
- SD-19: stability tier (resolved → [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md))

## 7. Sources

- `docs/discovery/01-workflow-authoring-sdk.md` - §Three-Tier Monorepo Package Split for Worker Portability; §`.extend(extensionPlugin)` - Composition-Based Middleware & Lifecycle Extensions; §`.addInterceptor(interceptor)` - Global Cross-Cutting Step & Stream Hooks
- `docs/discovery/02-durable-execution-engine.md` - §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry; §Temporal Retry & Determinism Guardrails for `.extend()` Middleware; §Activity-Scoped Execution of `.addInterceptor()` Lifecycle Hooks; §Blueprint Split Across Control Plane & Temporal Workers
- `docs/discovery/03-agent-reasoning-runtime.md` - §Framework-Agnostic Reasoning Core (`@internal/agent-core` Ports & Adapters)
- `docs/discovery/06-backstage-control-plane.md` - §No Custom APM/Tracing Extension Points; §`runtimeStoreExtensionPoint` & Per-Contract Registration Guards; §Middleware Extension Badges in the Backstage Run Inspector; §Outbound SSE Event Shaping & Mandatory Platform Interceptors
- `docs/discovery/07-nfrs-security-observability.md` - §OpenTelemetry Standardization & Ban on Custom Tracing Hooks; §Unified Observability: OpenTelemetry + Langfuse Bridge & Pre-Ingestion Redaction; §LLM Observability & Flight Recorder Architecture; §Self-Hosted Langfuse Trace Anatomy & Deployment Topology; §Cross-Service Trace Continuity & Secret-Free Header Propagation; §Automatic OpenTelemetry Child Spans for `ctx.helpers.*`; §Zero-Framework Core Package Boundary & Architecture Lint Gates
- `docs/requirements/RELEASE-SCOPE.md` - §2 (CD-03, CD-04, CD-05, CD-06, CD-08, CD-09, CD-13, CD-14); `3.1.UR-06`; `3.3.UR-07`; `3.6.PL-12`; `3.6.PL-16`; `3.7.PL-17`; `3.7.UR-02`; §5 SD-12 (resolved → ADR-003), SD-19; §6 CF-04 (tracing-hook portion resolved → ADR-003), CF-12; §7 BD-08, BD-11

