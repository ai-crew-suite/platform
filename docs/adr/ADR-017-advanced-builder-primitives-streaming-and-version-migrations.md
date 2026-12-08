# ADR-017: Advanced Builder Primitives — Hypothesis Fork, Streaming Steps, and Mid-Flight Version Migrations

- **Status:** Accepted
- **Date:** 2026-12-04
- **Originating Subsystem:** 01 Workflow Authoring & Graph Definition SDK
- **Impacted Subsystems:** 01 Workflow Authoring & Graph Definition SDK, 02 Durable Execution Engine, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-15; `3.1.UR-01`; BD-03; RFC-001, RFC-002, RFC-004, RFC-006, RFC-400; ADR-007, ADR-008, ADR-010
- **Dependent REQ IDs:** REQ-037, REQ-108, REQ-110, REQ-114–REQ-115, REQ-137, REQ-205, REQ-318, REQ-610–REQ-611, REQ-616
- **Supersedes:** None

## Context

SD-15 (`3.1.UR-01`) grouped three advanced builder primitives whose launch inclusion was undecided: `.addHypothesisFork(name, config)`, `.addStreamingStep(name, handler, options?)`, and `.configureVersion(config)` mid-flight state migrations. The discovery notes (01, 02, 06) sketched how each might work but left the product-scope call open: which of the three are needed at launch, and which can wait? Each primitive also crosses subsystem boundaries — authoring surface (01), deterministic Temporal execution (02), and the Backstage control plane / SSE surface (06) — with non-obvious trade-offs around isolation, streaming delivery, and replay safety that future engineers would otherwise re-litigate. This ADR records the launch inclusion of all three primitives and the governing execution/safety guardrails for each.

BD-03 (type guarantees at branch joins) is already resolved in Subsystem 01 (structured path-aware type inference: dual state type parameters, scoped branch builders returning exit types, discriminated-union joins, compile-pass / compile-fail proof standard). ADR-017 consumes BD-03 as a resolved input; it does not reopen it.

## Decision

All three primitives are **In Scope at Launch**. Their launch semantics are normative as specified below, each aligned with the cited RFCs/ADRs.

### 1. `.addHypothesisFork(name, config)` — In Scope at Launch

- **Isolated Read-Only Exploration + Deterministic Merge:** Executes named simulation branches concurrently over isolated state clones (`read`-effect capabilities only; irreversible mutating capabilities are forbidden inside hypothesis branches before `merge()` selects a winner per RFC-400 / ADR-007). Branches receive a completely isolated, decoupled clone of the master state at fork time; mutations inside one branch are invisible to sibling branches, ensuring zero cross-talk or race conditions during the simulation phase.
- **Type-Safe Merge Gate (BD-03 & RFC-002 §2.1):** Each branch builder returns its exit state type (BD-03), passing a strongly-typed `branchResults` record into `merge()`, which executes as an Activity/Local Activity (RFC-002 §2.1) and commits only the winning delta to workflow state. The `merge` callback is a pure evaluation function that returns a `Partial<TState>` delta; the core engine merges and validates that delta against `stateSchema`, concluding the simulation fork deterministically. Irreversible external side effects (e.g., merging a production pull request, provisioning infrastructure) must not execute inside branch steps, because every branch fires before the merge gate can select a winner (RFC-400 / ADR-007).

### 2. `.addStreamingStep(name, handler, options?)` — In Scope at Launch (Hybrid Delivery)

- **Options Considered & Why Hybrid Was Chosen:**
  1. *Live-only relay (Pub/Sub → SSE):* Rejected as default because transient client disconnects or page refreshes lose in-flight deltas permanently. Low latency and little storage do not compensate for a UI that cannot recover a stream it missed.
  2. *Unbounded durable replay log:* Rejected due to storage bloat and prolonged exposure of transient token streams. Persisting every delta indefinitely grows storage without bound and extends the window in which sensitive in-flight text is retained.
  3. *Hybrid delivery (Selected Default):* Streams `AgentStreamPart` deltas (RFC-006) live over SSE while buffering `RedactionEngine`-scrubbed (ADR-008), monotonic-sequenced deltas in a bounded, cursorable event log (`Last-Event-ID` replay-to-live per RFC-006), committing only the completed final result to durable Temporal workflow state (CD-04). Authors may opt into `delivery: 'live-only'` when replay is unneeded.
- **Interruption, Partial-Output & Policy Guardrails:**
  * *Failed/cancelled partial output:* `partialOnFailure: 'discard'` by default (never committed to workflow state; optional `'expose-incomplete'` renders an explicitly incomplete draft subject to redaction policy). Retry attempts carry distinct `(attempt, seq)` identifiers so failed chunks never bleed into a successful stream.
  * *Disconnect != cancellation:* A dropped SSE viewer connection keeps generation running; stopping work requires an explicit user `cancel` / `abort` action.
  * *Operator policy authority:* Retention ceilings, `RedactionEngine` boundary scrubbing (ADR-008), and persistence permissions remain governed by operator `app-config.yaml` policy (`3.6.PL-11`) and cannot be overridden by workflow authors.

Token deltas are out-of-band transport events: they bypass `stateSchema` storage during streaming, and only the compact final `Partial<TState>` delta (completion status, summary reference, token metrics) is merged and validated. `.addStreamingStep()` shares the full `StepOptions` contract of `.addStep()` (`timeout`, `retryPolicy`, `authorize`, `onUnauthorized`, `onRollback`, `onMaxRetriesExceeded`).

### 3. `.configureVersion(config)` Mid-Flight State Migrations — In Scope at Launch

- **Activity-Hosted Linear Upcasters (RFC-002 §2.1 & §2.7):** Declared version migrations (`v1-to-v2`, `v2-to-v3`) execute sequentially inside a Local Activity / Activity (never inside the Temporal workflow isolate so author code never enters the workflow bundle), followed by `safeParse` validation against the current Zod `stateSchema` (failing `terminal` with `StateMigrationValidationError` on invalid migrated state). The core engine injects Temporal version markers (`patched` / `getVersion`, RFC-002 §2.7) around step registration boundaries; when a workflow started under an older version awakens under a newer deployment, its stored state is piped sequentially through the declared `migrations` functions before the next step handler is invoked.
- **Audit Immutability & UI Notice:** Historical step records remain immutable for regulatory audit (RFC-004), while the control plane emits a diagnostic `AgentStreamPart` migration notice (RFC-006) so operators/users see that in-flight state was upgraded. A migration changes only the active runtime memory context; it does not retroactively rewrite raw database history logs generated by prior steps.

## Alternatives Considered

1. **Defer one or more primitives to post-launch (SD-15 split decision)** — Rejected. All three primitives are launch scope: `Tree-of-Thoughts` comparison is a core evaluation pattern for agentic decision-making, real-time generative streaming is expected UX for long-form outputs, and mid-flight migration is the safety mechanism that lets long-running workflows survive deployments. Deferring any one would force release-architecture workarounds (manual branching scaffolding, blocking waits, or deployment freezes).
2. **Live-only relay as streaming default** — Rejected (see Decision §2). Permanent delta loss on transient disconnects.
3. **Unbounded durable replay log as streaming default** — Rejected (see Decision §2). Storage bloat and prolonged exposure of transient token streams.
4. **Workflow-isolate-hosted migrations** — Rejected (see Decision §3). Author migration code inside the Temporal workflow isolate would enter the workflow bundle and break determinism/replay safety; Activity-hosted linear upcasters keep author code out of the isolate per RFC-002 §2.1.

## Consequences

- Requirements and implementation plans for Subsystems 01, 02, and 06 must implement all three primitives with the guardrails above; no primitive is deferred or optional at launch.
- Hypothesis branches are structurally read-only: irreversible mutating capabilities inside branches are forbidden before `merge()` (RFC-400 / ADR-007). Violations fail closed; they are not silently allowed.
- Streaming defaults are safe by construction: hybrid delivery, `partialOnFailure: 'discard'`, disconnect-is-not-cancellation, and operator policy authority (`3.6.PL-11`) cannot be overridden by workflow authors. The `delivery: 'live-only'` opt-in is the only author-controlled relaxation.
- Mid-flight migrations are linear and forward-only; invalid migrated state fails `terminal` with `StateMigrationValidationError`. Historical audit records are never rewritten (RFC-004); operators are notified via a diagnostic `AgentStreamPart` (RFC-006).
- `3.1.UR-01` is resolved by this ADR. `3.2.PL-08` cross-references RFC-002 §2.7 version markers and this ADR's Activity-hosted upcaster placement.
- RFC-001 alignment: builder primitives compile only to the portable Graph IR and never import Backstage, Temporal, or AI SDK dependencies into authoring code; the portable-core boundary is preserved.

## Sources

- `docs/discovery/01-workflow-authoring-sdk.md` — §`.addStreamingStep(name, handler, options?)`, §`.addHypothesisFork(name, config)`, §`.configureVersion(config)`
- `docs/discovery/02-durable-execution-engine.md` — §Monotonic Event Cursors for Gapless Replay-to-Live Streaming; §Temporal Production Safeguards (replay-safe versioning)
- `docs/discovery/06-backstage-control-plane.md` — §SSE Asynchronous Error Propagation; §Typed Discriminated-Union SSE Protocol
- `docs/incoming/BUILDER_PRIMITIVES.md` — SD-15 / `3.1.UR-01` builder primitive notes (authorized reference)
- RFC-001 (portable core / middleware), RFC-002 (determinism, retries, resilience), RFC-004 (redaction / audit), RFC-006 (stream protocol), RFC-400 (capability governance / effects)


