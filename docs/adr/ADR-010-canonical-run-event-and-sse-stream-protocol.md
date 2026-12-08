# ADR-010: Canonical Run-Event and SSE Stream Protocol

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 06 Backstage Control Plane
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)
- **Related Candidates:** **BD-06** (resolves); **CF-08** (resolves); `3.6.UR-01` (resolves). Consumes [ADR-006](./ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md) (PostgreSQL system of record; Redis ephemeral-only), [ADR-008](./ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md) (`EventBroker` SSE stream gate), [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) (verified identity), [ADR-001](./ADR-001-single-organization-tenancy.md) (tenancy), and [ADR-009](./ADR-009-finops-accounting-currency-and-budget-invariants.md) (typed FinOps error codes).
- **Dependent REQ IDs:** REQ-003–REQ-004, REQ-038, REQ-114, REQ-209, REQ-213–REQ-214, REQ-216, REQ-224, REQ-228, REQ-318–REQ-319, REQ-324, REQ-326, REQ-328, REQ-610–REQ-612, REQ-614–REQ-615, REQ-617, REQ-632–REQ-633, REQ-637
- **Supersedes:** None

## Context

CF-08 recorded three competing wire formats for the run event stream: `AgentEvent` v2 frames (06 §SSE Asynchronous Error Propagation; 03 §Node-Level Token Usage), the raw Vercel AI SDK UI Message Stream Protocol over Redis Streams (06 §Frontend/Backend AI SDK Package Split), and a Zod-validated `AgentStreamPart` discriminated union (06 §Typed Discriminated-Union SSE Protocol; 03 §Mapping AI SDK 7 Stream Events). BD-06 generalized this: one canonical event schema, sequence cursors, replay-to-live persistence, and the frontend mapping must be settled once, because the choice affects both durable event delivery and every UI surface. Discovery also recorded hard requirements the decision must honor: strictly monotonic per-run cursors with race-free replay-to-live handover (02 §Monotonic Event Cursors), anti-IDOR stream authorization before subscribing (06 §SSE Stream Authorization & Anti-IDOR Control), structured in-stream errors because HTTP status cannot change after the stream opens (06 §SSE Asynchronous Error Propagation), the mandatory `RedactionEngine` SSE gate (ADR-008), and the ADR-006 rule that Redis is ephemeral-only and never a durable authority.

## Decision

1. **Canonical wire protocol: versioned, Zod-validated `AgentStreamPart` discriminated union over standard SSE.** Every run event is a platform-owned `AgentStreamPart` (`schemaVersion`-stamped, Zod-validated) serialized as standard SSE frames: `id: <cursor>`, `event: <part.type>`, `data: <JSON>`, with periodic `: keepalive` comments and an optional `retry:` hint. The union absorbs the `AgentEvent` v2 structured error semantics as a typed `run.error` variant (`{ code, messageKey, retryable, details }` with i18next-ready codes) and node-level usage metadata as `usage.recorded`.

2. **Raw AI SDK UI Message Stream Protocol is rejected on the wire.** Frontend clients never consume Vercel AI SDK stream framing directly. `ModelExecutor` (`3.3.PL-16`) translates AI SDK 7 stream parts (`text-delta`, `tool-call`, `tool-result`, `reasoning`, `error`, `finish`) into canonical `AgentStreamPart` variants inside the worker runtime, stripping or redacting raw private reasoning/thinking blocks before emission. The frontend/backend AI SDK package split (06 §Frontend/Backend AI SDK Package Split) survives as a *packaging* rule only, not a wire format.

3. **Storage/transport split: PostgreSQL durable event log + best-effort live fan-out.** Durable milestone events (`run.started`, `step.started`, `step.completed`, `tool.call`, `tool.result`, `checkpoint.recorded`, `approval.requested`, `approval.resolved`, `message.completed`, `usage.recorded`, `run.error`, `run.terminal`) persist in PostgreSQL (`run_events`, aligned with the RFC-501 `RunStore`) with an atomic, strictly monotonic per-`runId` integer `seq` (`1, 2, 3…`). Ephemeral token deltas (`text-delta`-class) carry a composite cursor `<baseSeq>.<deltaIndex>` and are never durable rows. Live fan-out uses Redis Pub/Sub (or Redis Streams as an ephemeral buffer) when Redis is configured, falling back to an in-process event bus in single-node/dev deployments; loss of Redis state never loses durable events or breaks `Last-Event-ID` recovery (ADR-006: Redis is best-effort only). **WB24 (additive):** sequence assignment order, commit-visibility order, and post-commit `NOTIFY` order are distinct — `pg_notify` MUST never fire before commit and `MAX(seq) + 1` MUST never generate sequences. Committed sequences are contiguous per logical-run cursor scope across `continueAsNew` segments or persisted as explicit `sequence_abandoned` records; wall-clock `timestamp` is retained separately from deterministic `seq` with `parentOccurrenceId` / `causeEventSeq` (RFC-006:38).


4. **Race-free replay-to-live with `Last-Event-ID` resume.** The stream endpoint: (1) authenticates the caller and enforces `(tenantId, principalId)` anti-IDOR resource authorization (RFC-201, `3.6.PL-02`, `3.7.PL-06`) *before* subscribing or querying — returning `404`/`403` for an unauthorized `runId`; (2) subscribes to the live fan-out channel for the run *first*, buffering incoming live events in memory; (3) queries `run_events WHERE tenant_id = $1 AND run_id = $2 AND seq > $lastDurableSeq ORDER BY seq ASC`; (4) flushes the replay rows, deduplicates overlapping `seq` values from the live buffer, verifies gapless sequence continuity, and switches to live streaming with periodic `: keepalive` comments. `Last-Event-ID` cursors parse as either a durable integer `seq` or a composite `<baseSeq>.<deltaIndex>` (resume from `baseSeq`, replaying that anchor message's deltas idempotently). **WB24 (additive):** contiguity is per logical-run cursor scope across `continueAsNew` segments; persisted `sequence_abandoned` records discharge the gap check, and post-commit `NOTIFY` fires only after commit visibility (RFC-006:113).

5. **Structured asynchronous errors and the mandatory redaction gate.** Once an SSE stream opens (`HTTP 200`), any runtime, activity, FinOps budget (ADR-009 `FINOPS_*` codes), or policy failure emits a typed `run.error` `AgentStreamPart` before closing or transitioning state — never a silent disconnect. Every outbound `AgentStreamPart` passes through the centralized `RedactionEngine` `EventBroker` SSE stream gate (`fast-redact` hot path + full engine, before any workflow transformer hooks, per ADR-008) *before* serialization, so secrets and prohibited PII never reach browser clients.

The normative schemas, cursor algorithm, and mapping tables are defined by RFC-006.

## Alternatives Considered

1. **Raw `AgentEvent` v2 frames as the wire format (CF-08 Side A)** — Simple; already carries structured errors. Rejected as the sole format: it is an event-log shape, not a rendering protocol, so every frontend card would re-derive UI semantics; its structured error and node-usage semantics are instead absorbed into `run.error` / `usage.recorded` variants.

2. **Raw AI SDK UI Message Stream Protocol over Redis Streams (CF-08 Side B)** — Zero translation and native `@ai-sdk/react` rendering. Rejected: it couples the public wire contract to a vendor library's framing, leaks private reasoning blocks and provider-specific part shapes to clients, gives no place for platform governance (anti-IDOR cursors, redaction, FinOps/approval events), and makes Redis Streams look like a durable authority — violating ADR-006. The AI SDK split remains a packaging rule; translation happens in the worker.

3. **WebSocket / Socket.IO bidirectional transport** — Native duplex and rooms. Rejected: run streaming is server→client only (control actions already have REST endpoints), SSE gives automatic `Last-Event-ID` reconnection through standard proxies with no extra protocol stack, and a second channel would double the authorization/redaction surface.

4. **PostgreSQL `LISTEN/NOTIFY` or polling as the only live transport** — One less moving part. Rejected as the primary fan-out: NOTIFY payload limits and per-connection scaling are poor fits for high-frequency token deltas, and polling adds avoidable read load; PostgreSQL remains the durable log while Redis/in-memory handles ephemeral fan-out.

5. **Persisting every token delta as a durable row** — Perfect replay fidelity. Rejected: delta-volume writes would dominate the database for zero audit value; composite `<baseSeq>.<deltaIndex>` cursors give equivalent client continuity with deltas staying ephemeral.


## Consequences

- BD-06, CF-08, and `3.6.UR-01` are closed; the wire contract is owned as: 03 translates AI SDK parts into `AgentStreamPart` (`3.3.PL-16`), 06 owns the SSE endpoint, authorization, broker, and frontend mapping (`3.6.PL-02`), 02 owns monotonic `seq` assignment at emission, 05 owns `run_events` persistence aligned with `RunStore` (RFC-501), 07 owns the stream schema versioning and redaction-gate invariants (ADR-008).
- Any new stream event type must extend the versioned `AgentStreamPart` union (Zod-validated, `schemaVersion`-stamped); unrecognized or invalid parts fail closed and are never forwarded to clients.
- Redis (or the in-memory bus) may be lost or flushed at any time without data loss: clients resume from PostgreSQL via `Last-Event-ID`; deployments without Redis behave identically except for cross-replica fan-out.
- Mid-stream failures always terminate with a typed `run.error` frame carrying stable, i18next-ready codes (including `FINOPS_*` codes from ADR-009); silent connection drops are a contract violation.
- Raw reasoning/thinking content is never serialized to clients; only redacted, platform-approved summaries may appear in stream parts.
- The `HardenedEventBroker` prototype's flaws (06 §Real-Time SSE Event Broker) are settled: channels key by `tenant:{tenantId}:run:{runId}`, distributed pub/sub replaces the process-local singleton, and platform redaction precedes any custom transformer.

## Sources

- `docs/rfc/RFC-006-canonical-run-event-and-stream-protocol.md` — normative schemas, cursor algorithm, and verification requirements
- `docs/requirements/RELEASE-SCOPE.md` — BD-06, CF-08, `3.3.PL-16`, `3.6.PL-02`, `3.6.UR-01`
- `docs/PLANNING.md` — Proposed RFC #9 grouping
- `docs/discovery/02-durable-execution-engine.md` — §Monotonic Event Cursors for Gapless Replay-to-Live Streaming; §Out-of-Band Stream Relay for `.addStreamingStep()` Activities
- `docs/discovery/03-agent-reasoning-runtime.md` — §Mapping AI SDK 7 Stream Events into Typed `AgentStreamPart` Frames; §Node-Level Token Usage Emission & Run Budget Enforcement
- `docs/discovery/06-backstage-control-plane.md` — §SSE Asynchronous Error Propagation (`AgentEvent` v2); §SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover; §SSE Stream Authorization & Anti-IDOR Control (`streamRunEvents`); §Frontend/Backend AI SDK Package Split & UI Message Stream Protocol; §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`); §Typed Discriminated-Union SSE Protocol (`AgentStreamPart` / `ChatResponsePart` Pattern)
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — PostgreSQL system of record; Redis ephemeral-only
- `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — `EventBroker` SSE stream gate
- `docs/adr/ADR-009-finops-accounting-currency-and-budget-invariants.md` — stable `FINOPS_*` error codes
