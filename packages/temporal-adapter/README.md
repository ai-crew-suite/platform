# `@ai-crew-suite/temporal-adapter`

> **Architectural Zone:** Zone C (Adapters) — `ADR-019` / `ADR-020`
> **Workstream Owner:** W02 (`docs/implementation/02-durable-execution.md`)

`@ai-crew-suite/temporal-adapter` implements the Temporal integration layer for **AI Crew Suite**, strictly separating the **control-plane client surface**, the **V8-sandbox-safe deterministic workflow interpreter**, and the **Activity execution wrappers**.

It guarantees deterministic replay across workflow upgrades, isolates native worker binaries from the Backstage control plane (`SD-02` / `ADR-020`), and enforces pinned revision execution (`RFC-002` / `ADR-014`).

## Responsibilities

- **Backstage-Safe Temporal Client & Dispatch State Machine (`src/client.ts` — `ADR-020` / `WB33`):**
  - Wraps `@temporalio/client` for starting, signaling, updating, querying, and canceling workflows from the client-only Backstage control plane.
  - Derives deterministic `workflowId`s from `(tenantId, idempotencyKey)` (`RFC-501`) and handles uncertain dispatch acknowledgements (`accepted_locally → dispatching → dispatch_outcome_unknown → dispatch_confirmed / running`) via Temporal Visibility reconciliation without inferring execution failure from client timeouts (`WB33`).
- **Shared Connection & TLS/mTLS Validator (`src/connection.ts` — `WB39`):**
  - Provides one validated Temporal connection, namespace, TLS, and mTLS configuration contract consumed identically by both `@temporalio/client` (Backstage backend) and `NativeConnection` (`apps/execution-worker`), failing boot on contradictory/incomplete TLS settings and prohibiting silent plaintext downgrade.
- **V8-Sandbox-Safe Deterministic Workflow Interpreter (`src/workflow/interpreter.ts` — `CD-04` / `CD-05` / `WB30`):**
  - Executes compiled, immutable `graphIR` definitions inside Temporal's deterministic V8 workflow isolate using `VersioningBehavior.PINNED` (`ADR-020`).
  - Handles loops (clamped `<= 50` iterations), exclusive choice routing (`no_branch_matched`), bounded parallel fan-out/join, human approval/clarification/re-consent suspension timers (`AWAITING_REAUTH` `7d` default / `30d` ceiling), LIFO compensation, opt-in goal reconciliation (`ADR-012`), and proactive `continueAsNew` history rollovers (`8 MiB` / `8,000` events watermark, `WB23`) with same-revision version handoff and `.configureVersion` mid-flight migrations (`ADR-017` / `WB28`).
- **Activity Wrappers, Worker Versioning & Lane 3 Interceptors (`src/activities/` — `ADR-014` / `ADR-019` / `ADR-020`):**
  - Executes all author step handlers, reasoning turns, capability calls, and re-consent verification checks inside Activities with frozen boot-validated `NodeActivityProfile` timeouts (`WB25`), heartbeats, cooperative cancellation, and Invariant V2 `(definitionRef, handlersDigest)` verification (`revision_unavailable` non-retryable rejection on mismatch).
  - Wires closed Lane 3 infrastructure interceptors (`@temporalio/interceptors-opentelemetry` + secret-free `RunIdentity` header propagation) and wraps Lane 1 `.extend({ execution })` hooks inside the Activity attempt (`ADR-019`).

## Package Entrypoints & Boundary Rules

Per `ADR-019`, `ADR-020`, `WB30`, and `3.7.PL-17`:

| Entrypoint | Consumer | Boundary & Bundle Rules |
| :--- | :--- | :--- |
| `@ai-crew-suite/temporal-adapter/client` | `plugins/platform-backend` (Zone C) | Imports `@temporalio/client` ONLY. Must **never** resolve `@temporalio/worker`, native Rust core binaries, or author handler bundles (`WB30`). |
| `@ai-crew-suite/temporal-adapter/workflow` | Temporal Webpack workflow bundler (`apps/execution-worker`) | Pure deterministic V8 sandbox bundle ONLY. Must **never** import Node.js I/O (`fs`, `net`, `crypto`, `process.env`), database drivers, secret resolvers, or provider SDKs; gated by `activityInfo()` smoke test before promotion (`WB30`). |
| `@ai-crew-suite/temporal-adapter/worker` | `apps/execution-worker` (Zone D) | Activity wrappers, Lane 3 interceptors, and worker runtime helpers. |

## Temporal SDK Dependencies

This package supplies Temporal 1.28's runtime peer dependencies: `long ^5.3.2`
and `protobufjs ^8.7.1`. Keep these compatible when upgrading the SDK.
Without them, client imports can resolve an unrelated protobufjs 7 installation
and fail with `Cannot find module 'protobufjs/ext/protojson'` before tests run.

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 1, Workstream `W02`, Layer 3 `S2` & `WB18`)
- **Workstream Plan:** `docs/implementation/02-durable-execution.md`
- **Requirements:** `docs/requirements/02-durable-execution-engine.md` (`REQ-200`-`REQ-240`) and `07-nfrs-security-observability.md` (`REQ-002`, `REQ-026`-`REQ-027`, `REQ-031`, `REQ-033`-`REQ-037`, `REQ-039`-`REQ-040`, `REQ-046`, `REQ-050`)
- **ADRs & RFCs:** `ADR-012`, `ADR-014`, `ADR-016`, `ADR-017`, `ADR-019`, `ADR-020`; `RFC-002`, `RFC-005`, `RFC-007`, `RFC-008`, `RFC-200`
