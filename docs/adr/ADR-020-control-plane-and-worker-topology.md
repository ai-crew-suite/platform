# ADR-020: Control-Plane and Worker Topology

- **Status:** Accepted
- **Date:** 2026-12-07
- **Originating Subsystem:** 02 Durable Execution Engine
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)
- **Related Candidates:** `BD-04`, `CF-01` (with `SD-02`), `RFC-002` Q15 (revision pinning per attempt), `3.1.PL-01` (`.compile()` split), `3.2.PL-01`, `3.2.PL-13`, `3.2.PL-16`, `3.2.UR-01` (worker-topology half), `3.6.PL-01`, `3.6.PL-09.1`, `3.7.PL-11`
- **Dependent REQ IDs:** None yet (`TBD`)
- **Supersedes:** None

## Context

Discovery historically described two incompatible deployments of the same platform (CF-01): an embedded Backstage worker for local development and low-volume deployments, and a standalone worker that must never be embedded. SD-02 resolves that conflict directly: only dedicated out-of-process Temporal worker pools are supported, and they connect only to an external Temporal service. The Backstage backend is strictly a Temporal client and event-streaming control plane; it never executes workflows or Activities. The former embedded-worker and bundled SQLite-backed Temporal-server options are rejected in every environment (RFC-200 §2.1, Axes A–C).

What SD-02 does not fix is the contracts that make that topology work: what crosses the process boundary (`.compile()` produces `graphIR` data and `handlers` live closures), which code version runs a run (RFC-002 Q15: all attempts of one Activity execute the same pinned handler revision), how worker context is built without Backstage DI, and how capacity, drain, and fleet health operate in the dedicated-worker topology (`3.2.PL-13`, `3.2.PL-16`, `3.6.PL-09.1`, `3.7.PL-11`). These choices change deployment artifacts, scaling signals, failure blast radius, and the CD-15 upgrade story, and are expensive to reverse once passes 02 and 06 build on them. [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) proposes the contracts; this ADR locks them (Q1–Q14 resolved).

## Decision

### 1. Dedicated Out-of-Process Worker and External Temporal Topology (SD-02 / Option A2, D1)

- **Option A2 (dedicated only, everywhere) and Option D1 (external Temporal service) are adopted.** A2 fixes worker placement; D1 fixes Temporal service placement. Options A1, A3, and D2 are rejected and are not fallback paths.
- **Backstage is client-only.** The Backstage backend has no Temporal worker module and executes no workflow or Activity code. It starts, signals, queries, and controls workflows through `@temporalio/client` and streams run events over the cross-process event transport (ADR-010 / RFC-006).
- **Local development preserves parity.** The existing Docker Compose stack runs the standard Temporal container alongside other infrastructure dependencies, with separate dedicated worker processes connecting to it. There is no `worker.mode` / `worker.embedded` switch, profile-gated co-location, or alternate in-memory handler-registry path. An embedded Temporal server must not be bundled inside or alongside Backstage for local development or low-volume production (RFC-200 §2.8).
- **Shared Temporal connection/TLS validator (WB39).** One validated Temporal connection/TLS/mTLS/namespace configuration contract is consumed by both `@temporalio/client` (control plane) and `@temporalio/worker` (`NativeConnection`, workers). Boot fails on contradictory or incomplete TLS settings (address, TLS certificates, mTLS identity, namespace); silent TLS downgrade to plaintext is prohibited; failed connection attempts are closed cleanly; and the verification suite exercises real TLS/mTLS handshakes across both transports.
