# RFC-006: Canonical Run-Event and Stream Protocol

- **Status:** Accepted → ADR-010
- **RFC ID:** `RFC-006`
- **Originating Subsystem:** 06 Backstage Control Plane (BD-06 lists 03 as its expected first pass). This RFC uses the cross-cutting block because the canonical event schema, cursor model, and replay-to-live contract span the worker runtime (03), the Temporal engine (02), persistence (05), and the control plane (06), and splitting them would risk contradictory stream contracts.
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Related Candidates:** **BD-06** (resolves); **CF-08** (resolves); `3.6.UR-01` (resolves). Registers planning **Proposed RFC #9** from `docs/PLANNING.md` (grouping number, not an RFC ID). Consumes [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) (PostgreSQL system of record; Redis ephemeral-only), [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](./RFC-004-shared-redaction-policy-and-boundary-enforcement.md) (`EventBroker` SSE stream gate), [RFC-201](./RFC-201-identity-and-tenant-context.md) (verified identity), [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (tenancy), and [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) (typed FinOps error codes).
- **Related Capability Map IDs:** `3.3.PL-16`, `3.6.PL-02`, `3.6.UR-01` (resolves); `3.7.PL-06` (anti-IDOR authorization consumed)
- **Dependent REQ IDs:** REQ-004, REQ-038, REQ-114–REQ-116, REQ-137, REQ-209, REQ-213, REQ-216, REQ-224, REQ-239, REQ-315, REQ-318–REQ-319, REQ-323–REQ-324, REQ-326, REQ-328, REQ-610–REQ-612, REQ-614–REQ-617, REQ-632–REQ-633, REQ-637
- **Target ADR(s):** [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md)

## 1. Problem Statement & Constraints

CF-08 records three competing run-stream wire formats: (A) `AgentEvent` v2 frames (06 §SSE Asynchronous Error Propagation; 03 §Node-Level Token Usage), (B) the raw Vercel AI SDK UI Message Stream Protocol over Redis Streams (06 §Frontend/Backend AI SDK Package Split), and (C) a Zod-validated `AgentStreamPart` discriminated union (06 §Typed Discriminated-Union SSE Protocol; 03 §Mapping AI SDK 7 Stream Events). BD-06 requires settling one canonical contract covering the event schema, sequence cursors, replay-to-live persistence, and frontend mapping, because the choice shapes both durable delivery and every UI surface (`3.3.PL-16`, `3.6.PL-02`).

Non-negotiable constraints from already-accepted decisions and discovery:

- **ADR-006 / RFC-501:** PostgreSQL is the durable system of record; Redis is ephemeral, TTL-bound, and rebuildable — never a durable authority.
- **ADR-008 / RFC-004:** every outbound SSE payload passes the centralized `RedactionEngine` `EventBroker` stream gate before any workflow transformer hook and before serialization.
- **CD-07 / RFC-201 / `3.7.PL-06`:** stream access requires verified identity and anti-IDOR resource authorization before any event is emitted.
- **02 §Monotonic Event Cursors:** strictly monotonic per-run sequence IDs with race-free replay-to-live handover.
- **06 §SSE Asynchronous Error Propagation:** HTTP status cannot change after the stream opens, so mid-stream failures must surface as structured in-stream error events.
- **ADR-009:** FinOps failures surface with stable `FINOPS_*` machine codes, never prose.


## 2. Proposed Architecture & Shared Contracts

### 2.1 Canonical `AgentStreamPart` schema (Zod discriminated union)

```typescript
import { z } from 'zod';

/** Envelope carried by every stream part. */
const streamPartBase = z.object({
  schemaVersion: z.literal(1),
  tenantId: z.string().min(1),
  runId: z.string().min(1),
  /** Durable integer seq for persisted events; composite "<baseSeq>.<deltaIndex>" for ephemeral deltas. */
  cursor: z.string().regex(/^\d+(\.\d+)?$/),
  stepId: z.string().optional(),
  timestamp: z.string(), // ISO-8601
  /** Causality metadata (WB24, additive): wall-clock `timestamp` and deterministic `seq` are retained separately; `parentOccurrenceId`/`causeEventSeq` record causal provenance and never feed the deterministic `seq` assignment. */
  parentOccurrenceId: z.string().optional(),
  causeEventSeq: z.number().int().positive().optional(),
});

export const agentStreamPartSchema = z.discriminatedUnion('type', [
  // --- Durable lifecycle milestones (persisted to run_events) ---
  streamPartBase.extend({ type: z.literal('run.started'),
    workflowRef: z.string(), principalRef: z.string() }),
  streamPartBase.extend({ type: z.literal('step.started'),
    stepId: z.string(), label: z.string() }),
  streamPartBase.extend({ type: z.literal('step.completed'),
    stepId: z.string(), outcome: z.enum(['success', 'failed', 'skipped']) }),
  streamPartBase.extend({ type: z.literal('tool.call'),
    toolCallId: z.string(), capabilityId: z.string(), riskTier: z.string(),
    redactedSummary: z.string() }),
  streamPartBase.extend({ type: z.literal('tool.result'),
    toolCallId: z.string(), status: z.enum(['success', 'error']),
    durationMs: z.number(), redactedSummary: z.string() }),
  streamPartBase.extend({ type: z.literal('checkpoint.recorded'),
    checkpointName: z.string(), stateHash: z.string() }),
  streamPartBase.extend({ type: z.literal('approval.requested'),
    gateId: z.string(), schema: z.unknown(), expiresAt: z.string().optional() }),
  streamPartBase.extend({ type: z.literal('approval.resolved'),
    gateId: z.string(), decision: z.enum(['approved', 'rejected', 'modified', 'expired']) }),
  streamPartBase.extend({ type: z.literal('message.completed'),
    messageId: z.string(), finishReason: z.string() }),
  streamPartBase.extend({ type: z.literal('usage.recorded'),
    stepId: z.string(), modelRef: z.string(),
    usageStatus: z.enum(['REPORTED', 'ESTIMATED', 'UNKNOWN']),
    inputTokens: z.number().nullable(), outputTokens: z.number().nullable(),
    estimatedCostMicros: z.string().nullable(), currency: z.string() }), // ADR-009 Money shape
  streamPartBase.extend({ type: z.literal('run.error'),
    code: z.string(),                       // stable machine code, e.g. FINOPS_BUDGET_EXCEEDED
    messageKey: z.string(),                 // i18next UI key
    retryable: z.boolean(),
    details: z.record(z.unknown()).optional() }),
  streamPartBase.extend({ type: z.literal('run.terminal'),
    outcome: z.enum(['completed', 'failed', 'cancelled']),
    terminalOutcome: z.string().optional() }),

  // --- Ephemeral live parts (fan-out only; never persisted) ---
  streamPartBase.extend({ type: z.literal('text.delta'),
    messageId: z.string(), delta: z.string() }),
  streamPartBase.extend({ type: z.literal('status.progress'),
    stepId: z.string(), label: z.string(),
    state: z.enum(['running', 'completed', 'failed']) }),
]);

export type AgentStreamPart = z.infer<typeof agentStreamPartSchema>;
```

Rules: producers validate against the union before emission; parts failing validation or carrying an unknown `type` fail closed and are never forwarded. New variants extend the union under the same `schemaVersion` (additive only); breaking changes bump `schemaVersion` with an upcaster per ADR-006's upcaster-registry discipline. Raw reasoning/thinking content has **no variant** — it can never be represented on the wire. **Forward-compatible unknown-segment fallback (WB15, additive; wire vs. projection split):** wire validation still rejects malformed or unauthorized envelopes and never forwards an unknown `type` as a trusted part; the *projection/UI* layer, however, MUST render an unknown additive future event/node/artifact segment as a safe generic fallback card carrying `type`, `schemaVersion`, and `"projection segment cannot be rendered"` (see `06 §Curated Model Controls`, WB15) rather than crashing the run view or dropping known facts — the fallback is a display concern only and never authorizes the unknown segment.

### 2.2 SSE wire framing (`text/event-stream`)

Each `AgentStreamPart` serializes as one standard SSE frame:

```text
id: <cursor>            # durable seq ("42") or composite ("42.7") — feeds Last-Event-ID
event: <part.type>      # e.g. "step.completed", "text.delta", "run.error"
data: <JSON part>       # the full Zod-validated AgentStreamPart

```

- **`retry: <ms>`** may be sent once at stream open to hint client reconnect backoff.
- **`: keepalive`** comment frames are emitted on an interval (`[TBD: threshold]`, suggested 15–30s) so proxies never idle-close the connection; they carry no cursor and are ignored by resume logic.
- Channels key by `tenant:{tenantId}:run:{runId}` — never by workflow/blueprint ID (06 §Real-Time SSE Event Broker reconciliation #1).
- The endpoint is `GET /api/agent-orchestrator/v1/runs/:runId/stream`; terminal runs close cleanly after the final durable event.

### 2.3 Durable vs. ephemeral event classes and the cursor model

| Class | Variants | Persistence | Cursor |
| :-- | :-- | :-- | :-- |
| **Durable milestones** | `run.started`, `step.started`, `step.completed`, `tool.call`, `tool.result`, `checkpoint.recorded`, `approval.requested`, `approval.resolved`, `message.completed`, `usage.recorded`, `run.error`, `run.terminal` | PostgreSQL `run_events` (RunStore-aligned, RFC-501) | Strictly monotonic per-`runId` integer `seq` (`1, 2, 3…`), assigned atomically at insert |
| **Ephemeral deltas** | `text.delta`, `status.progress` | None (live fan-out only) | Composite `<baseSeq>.<deltaIndex>` anchored to the enclosing step's durable `baseSeq` |

- `run_events` columns: `(tenant_id, run_id, seq, type, part_json, recorded_at)` with `UNIQUE (run_id, seq)` and RLS on `tenant_id` — writes are append-only and idempotent. Stable event identity is `(runId, seq)` / `cursor`; stream snapshots are bounded in size, keeping ephemeral token deltas (`text.delta`) separate from durable operational records. **Ordered commit visibility (WB24, additive):** sequence assignment order, database commit visibility order, and post-commit `NOTIFY` order are three distinct, separately ordered steps — `pg_notify` MUST never fire before transaction commit, and sequence generation MUST never use `MAX(seq) + 1`. Committed sequences are contiguous per logical-run cursor scope (including across `continueAsNew` segments); any unavoidable gap is persisted as an explicit `sequence_abandoned` record, never a silent hole. Wall-clock `recorded_at` / `timestamp` are retained separately from deterministic `seq`, alongside `parentOccurrenceId` and `causeEventSeq`.
- **Live fan-out transport:** Redis Pub/Sub (or Redis Streams used strictly as an ephemeral buffer) when Redis is configured; an in-process event bus in single-node/dev deployments. Loss of Redis never loses durable events and never breaks `Last-Event-ID` recovery (ADR-006: Redis is best-effort only). Temporal histories stay lean: only consolidated step outcomes cross the gRPC wire (02 §Out-of-Band Stream Relay).

### 2.4 Connection sequence: race-free replay-to-live & `Last-Event-ID` resume

1. **Authorize first (§2.5).** No subscription, query, or header is written before authorization succeeds.
2. **Subscribe live first.** Attach to the fan-out channel for `(tenantId, runId)` and buffer incoming parts in memory.
3. **Replay durable events.** Query `run_events WHERE tenant_id = $1 AND run_id = $2 AND seq > $lastDurableSeq ORDER BY seq ASC` and flush rows through the redaction gate to the client.
4. **Hand over.** Deduplicate buffered live parts whose `seq` ≤ the highest replayed `seq`, verify gapless continuity (`N+1` follows `N`; a gap fails the stream with a typed `run.error`, never silent skipping), then switch to live streaming with `: keepalive` frames. **WB24 (additive):** contiguity is evaluated per logical-run cursor scope across `continueAsNew` segments; persisted `sequence_abandoned` records satisfy the gap check (a declared abandonment is not an unaccounted gap), and post-commit `NOTIFY` carries `(runId, seq, parentOccurrenceId, causeEventSeq)` so consumers retain causality without re-deriving it from `seq` order.

**Cursor parsing (`Last-Event-ID`):**

```typescript
function parseCursor(header: string | undefined): { lastDurableSeq: number; fromDelta: number } {
  if (!header) return { lastDurableSeq: 0, fromDelta: 0 };
  const match = /^(\d+)(?:\.(\d+))?$/.exec(header.trim());
  if (!match) return { lastDurableSeq: 0, fromDelta: 0 }; // unknown cursor → full replay (fail safe)
  return {
    lastDurableSeq: Number(match[1]),
    // Composite cursor: resume at the anchor event; delta replay is idempotent
    // because clients re-apply deltas to the anchor message deterministically.
    fromDelta: match[2] ? Number(match[2]) : 0,
  };
}
```

A client reconnecting with a composite cursor replays from the anchor `baseSeq`; already-rendered deltas are deduplicated client-side by `cursor`. Reconnecting while the run is terminal flushes remaining durable events and closes.

**Atomic snapshot+cursor reconciliation (normative, additive):** when `Last-Event-ID` falls outside the retention window and the endpoint emits `CURSOR_EXPIRED` / `run.resync` (HTTP `410 Gone`), it MUST carry an atomic `(snapshotSeq, snapshotState)` pair plus monotonic tail events (`seq > snapshotSeq`). `snapshotSeq` anchors the snapshot so clients deduplicate by `(runId, seq)` across snapshot and tail — never missing or duplicating the terminal state. A snapshot MUST NOT be delivered without its tail, nor a tail without its anchoring `snapshotSeq`; the pair is one atomic unit. The UI distinguishes `disconnected`, `reconnecting`, `projection_incomplete`, and `run_still_executing` (closing a browser tab never cancels a server run). Best-effort SSE/UI stream events are NEVER a substitute for durable `AuditLogSink` records (`3.7.PL-05`).


### 2.5 Anti-IDOR stream authorization flow (`3.6.PL-02`, `3.7.PL-06`, CD-07)

```typescript
async function streamRunEvents(req: Request, res: Response): Promise<void> {
  // 1. Verified identity — never anonymous (CD-07, RFC-201).
  const credentials = await httpAuth.credentials(req);
  const { tenantId, principalId } = await identityResolver.resolve(credentials);

  // 2. Resource lookup scoped by tenant — 404 before any stream opens.
  const run = await runStore.getRun({ tenantId, runId: req.params.runId });
  if (!run) throw new NotFoundError('Run not found');

  // 3. Anti-IDOR authorization against the run's resource attributes — 403 on denial.
  const [decision] = await permissions.authorize(
    [{ permission: runReadPermission, resourceRef: run.resourceRef }],
    { credentials },
  );
  if (decision.result !== AuthorizeResult.ALLOW) throw new NotAllowedError();

  // 4. Only now: subscribe live → replay → hand over (§2.4).
}
```

### 2.6 AI SDK 7 stream-part mapping table (`3.3.PL-16`, owned by 03)

`ModelExecutor` translates AI SDK 7 stream parts into canonical variants inside the worker; the raw UI Message Stream Protocol never crosses to clients.

| AI SDK 7 part | Canonical `AgentStreamPart` | Class | Notes |
| :-- | :-- | :-- | :-- |
| `text-delta` | `text.delta` | Ephemeral | Composite cursor `<baseSeq>.<deltaIndex>` |
| `reasoning` / `reasoning-delta` | — (stripped) | — | Never serialized raw; optional redacted summary only |
| `tool-call` | `tool.call` | Durable | `redactedSummary` only; args stay off the wire |
| `tool-result` | `tool.result` | Durable | `redactedSummary`; oversized output → `ArtifactRef` (RFC-501) |
| `error` | `run.error` | Durable | Normalized `{ code, messageKey, retryable }` |
| `finish` | `message.completed` + `usage.recorded` | Durable | Usage per ADR-009 (`UNKNOWN` never coerced to zero) |
| Provider stream abort (budget cutoff) | `run.error` (`FINOPS_BUDGET_EXCEEDED`) → `run.terminal` | Durable | ADR-009 mid-stream cutoff surfaces as typed frames |

### 2.7 Asynchronous errors & the mandatory redaction gate

- Once the stream opens (`HTTP 200`), any runtime, activity, FinOps, or policy failure emits `run.error` before closing or state transition; silent disconnects violate the contract. `code` is a stable machine code (`FINOPS_*` per ADR-009, canonical `ErrorCode` taxonomy per RFC-002), `messageKey` an i18next UI key, `retryable` drives client reconnect-vs-terminal behavior.
- Every outbound part — replay rows and live parts alike — passes through the ADR-008 `EventBroker` SSE stream gate (`fast-redact` hot path + full `RedactionEngine`, before any workflow transformer hooks) **before** SSE serialization. Redaction applies on resume/replay too: stored parts are re-scanned at emission so policy tightening applies to history. **WB26 (additive):** `run.error` parts carry only the versioned shape-based error envelope (code/disposition/messageKey) — raw stacks and secrets are stripped before serialization, and the Temporal side encodes failures via `DefaultFailureConverter({ encodeCommonAttributes: true })` (02:754).


## 3. Alternatives Considered & Trade-offs

### Option A: Zod `AgentStreamPart` union over SSE, PostgreSQL durable log + ephemeral fan-out (Recommended)

- **Pros:** platform-owned, versioned, governance-ready contract; vendor-independent; replay-safe with automatic `Last-Event-ID` reconnection; honors ADR-006 (Redis ephemeral) and ADR-008 (redaction gate); rich typed UI rendering without leaking reasoning or provider shapes.
- **Cons / Risks:** translation layer in the worker must be maintained as AI SDK versions evolve (contained behind `3.3.PL-16` mapping); composite cursors add modest resume complexity (bounded, algorithm in §2.4).

### Option B: Raw `AgentEvent` v2 frames (CF-08 Side A)

- **Pros:** simplest; structured errors already defined.
- **Cons / Risks:** event-log shape, not a rendering protocol — every frontend card re-derives UI semantics; no variant discipline or schema versioning. Its error/usage semantics are absorbed into `run.error` / `usage.recorded`.

### Option C: Raw AI SDK UI Message Stream Protocol over Redis Streams (CF-08 Side B)

- **Pros:** zero translation; native `@ai-sdk/react` rendering.
- **Cons / Risks:** vendor-coupled public wire contract; leaks private reasoning blocks; no place for anti-IDOR cursors, redaction, approvals, or FinOps events; positions Redis Streams as a durable authority, violating ADR-006. The package split survives as a packaging rule only.

### Option D: WebSocket / Socket.IO transport

- **Pros:** native duplex; room semantics.
- **Cons / Risks:** run streaming is server→client only; SSE already provides standard `Last-Event-ID` reconnection through proxies with no extra stack; a second channel doubles the authz/redaction surface.

### Option E: Persist every token delta durably

- **Pros:** perfect replay fidelity.
- **Cons / Risks:** delta-volume writes dominate the database for zero audit value; composite cursors give equivalent continuity with deltas ephemeral.

## 4. Failure Modes, Security & Operational Impact

- **Replay gap:** if a durable `seq` gap is detected during handover, the stream fails with a typed `run.error` (`retryable: true`) rather than silently skipping events; the client reconnects and replays.
- **Redis loss/flush:** live parts in flight may be missed, but clients resume from PostgreSQL via `Last-Event-ID`; no durable event is ever lost (ADR-006).
- **Multi-replica fan-out:** without Redis, the in-process bus limits live delivery to the connected replica; correctness is unaffected because replay always comes from PostgreSQL — Redis is required only for cross-replica live fan-out.
- **Duplicate delivery after reconnect:** composite-cursor replay is idempotent; clients dedupe by `cursor`.
- **Authorization races:** authorization is evaluated before any event or header is emitted; `404` (unknown run in tenant) and `403` (denied) are indistinguishable information-wise from ordinary API denials — no run existence leaks cross-tenant.
- **Redaction drift:** replayed history is re-scanned at emission, so tightened redaction policy applies retroactively to stored parts (ADR-008).
- **Temporal history size:** only consolidated step outcomes enter workflow history (02 §Out-of-Band Stream Relay); token deltas never touch the gRPC wire or the 2 MB payload budget.


## 5. Open Questions & Resolution Checklist

- [x] Wire format — versioned Zod `AgentStreamPart` union over standard SSE (§2.1, §2.2); raw AI SDK UI Message Stream rejected on the wire (§3 Option C).
- [x] Durable vs. ephemeral split — PostgreSQL `run_events` with monotonic `seq`; ephemeral composite-cursor deltas; Redis/in-memory fan-out only (§2.3).
- [x] Replay-to-live race — subscribe-first buffering, dedupe, gapless verification (§2.4).
- [x] `Last-Event-ID` semantics — integer and composite cursor parsing, idempotent delta replay (§2.4).
- [x] Authorization — anti-IDOR flow before any emission (§2.5).
- [x] AI SDK 7 mapping — translation table owned by 03 (§2.6).
- [x] Mid-stream errors — typed `run.error` with stable codes; mandatory redaction gate (§2.7).

## 6. Subsystem Responsibility & Target REQ Mapping

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `06 Backstage Control Plane` | SSE endpoint, anti-IDOR authorization, replay-to-live handover, broker, frontend mapping (`3.6.PL-02`) | `REQ-6xx` (TBD) |
| `03 Agent Reasoning Runtime` | AI SDK 7 → `AgentStreamPart` translation (`3.3.PL-16`), reasoning stripping, delta emission | `REQ-3xx` (TBD) |
| `02 Durable Execution Engine` | Monotonic `seq` assignment at emission, milestone event production from workflow/activity boundaries | `REQ-2xx` (TBD) |
| `05 Context, Memory & RAG` | `run_events` append-only persistence (RunStore-aligned, RLS, `UNIQUE (run_id, seq)`) | `REQ-5xx` (TBD) |
| `07 Cross-Cutting` | Stream schema versioning/upcasters, redaction-gate invariants, keepalive/limits NFRs | `REQ-0xx` (TBD) |

## 7. Sources

- `docs/requirements/RELEASE-SCOPE.md` — BD-06, CF-08, `3.3.PL-16`, `3.6.PL-02`, `3.6.UR-01`
- `docs/PLANNING.md` — Proposed RFC #9 grouping
- `docs/discovery/02-durable-execution-engine.md` — §Monotonic Event Cursors for Gapless Replay-to-Live Streaming; §Out-of-Band Stream Relay for `.addStreamingStep()` Activities
- `docs/discovery/03-agent-reasoning-runtime.md` — §Mapping AI SDK 7 Stream Events into Typed `AgentStreamPart` Frames; §Node-Level Token Usage Emission & Run Budget Enforcement; §Real-Time Streaming Quota Enforcement & Rolling Redaction
- `docs/discovery/06-backstage-control-plane.md` — §SSE Asynchronous Error Propagation (`AgentEvent` v2); §SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover; §SSE Stream Authorization & Anti-IDOR Control (`streamRunEvents`); §Backstage React Drawer Typed UI Stream Parts (`useChat` / SSE Adapter); §Frontend/Backend AI SDK Package Split & UI Message Stream Protocol; §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`); §Typed Discriminated-Union SSE Protocol (`AgentStreamPart` / `ChatResponsePart` Pattern)
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — PostgreSQL system of record; Redis ephemeral-only
- `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — `EventBroker` SSE stream gate
- `docs/adr/ADR-009-finops-accounting-currency-and-budget-invariants.md` — stable `FINOPS_*` error codes

