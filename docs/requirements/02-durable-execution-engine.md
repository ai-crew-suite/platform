# Requirements: 02 — Durable Execution & Orchestration Engine

**Status:** Draft
**ID Blocks:** REQ-200–REQ-299 (overflow REQ-780–REQ-849); RFC-200–RFC-299
**Primary Source:** `docs/discovery/02-durable-execution-engine.md`
**Governing ADRs:** ADR-001, ADR-006, ADR-009, ADR-012, ADR-014, ADR-016, ADR-018, ADR-020, ADR-021
**Active RFCs:** RFC-002, RFC-007, RFC-200, RFC-201, RFC-400, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** dedicated Temporal execution topology, deterministic Graph IR interpretation, workflow and Activity retry/compensation execution, suspension and signal/resume state machines, schedule lifecycle semantics, worker version and queue routing, run projections, cancellation and steering, child-run lifecycle, replay-safe migration, and durable wait operations.
- **Consumes From Others:** identity and standing resolution; capability governance and approval state; decimal-safe FinOps ledger settlement; state/artifact/store contracts; canonical SSE/run-event protocol; redaction and payload protection; model execution and memory operations.
- **Out of Scope:** hybrid cloud/local routing and `local-node:*` queues (`OOS-07`), browser automation (`OOS-09`), MCP execution/server exposure (`OOS-03`), embedded/Bundled Temporal workers or servers, and parallel goal repairs/distributed reconciliation leases (`DF-15`). Standalone voice transports are deferred (`DF-20`, `DF-21`).

## 2. Requirements

### 2.1 Execution Topology and Replay

Plain-English capability context: The engine executes compiled workflows in dedicated Temporal worker pools, while Backstage remains a Temporal client and never executes workflows or Activities.

### REQ-200: Dedicated External Temporal Topology

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The durable execution engine shall run workflow and Activity code only in dedicated out-of-process Temporal worker pools connected to an external Temporal service, with the Backstage backend acting solely as a Temporal client.
- **Verification:**
  - **Scenario:** Inspect composition roots and deploy Backstage, worker, and Temporal processes separately.
  - **Expected Result:** Backstage exposes no worker module or in-process execution path, and workflows/Activities execute only in dedicated workers against the external Temporal service.
  - **Failure Behavior:** Boot or deployment must fail closed if any embedded/co-located worker or alternate in-process Temporal-server configuration is present.
  - **Method:** Inspection
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Standalone Temporal Worker Microservice & Determinism Boundary
- **Links:** ADR-020, RFC-200, CD-04, 3.2.PL-01, 3.2.PL-13
- **Notes:** This rejects the embedded-worker and in-process Temporal alternatives as launch fallbacks.

### REQ-201: Deterministic Graph Interpreter

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A workflow execution shall traverse the pinned data-only Graph IR through one deterministic Temporal workflow interpreter that dispatches each LLM, memory, catalog, capability, or other I/O operation through a discrete Temporal Activity.
- **Verification:**
  - **Scenario:** Replay a representative graph with steps, choices, approvals, retries, child runs, and `continueAsNew`.
  - **Expected Result:** Replay reconstructs the same orchestration decisions without I/O or wall-clock reads in workflow code.
  - **Failure Behavior:** Any workflow-code I/O or nondeterminism must fail replay validation and deployment promotion.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Generic Graph Workflow, Activity Interceptors & Isolated Worker Sandboxes
- **Links:** ADR-020, ADR-019, RFC-002, RFC-200, 3.2.PL-01, 3.2.PL-07
- **Notes:** `@temporalio/worker` and activity implementation code stay in dedicated worker composition roots.

### REQ-202: Single-Turn Step Execution

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The interpreter shall execute model-driven workflows one reasoning/tool turn at a time with `maxSteps: 1`.
- **Verification:**
  - **Scenario:** Start a run whose model proposes multiple tool calls.
  - **Expected Result:** The workflow inspects proposed calls, applies policy/HITL gates, records ledger entries, and executes each approved side-effect before a later turn.
  - **Failure Behavior:** An opaque SDK multi-step tool loop must not execute or bypass the workflow gate.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Bridge Architecture & Single-Turn Deterministic Stepping
- **Links:** ADR-007, ADR-014, RFC-400, 3.2.PL-02
- **Notes:** Serializable tool IDs and capability metadata cross the boundary; live tool functions and credentials do not.

### REQ-203: Immutable Revision Pinning

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Each run shall pin `(definitionId, manifestDigest, handlersDigest)` immutably for the lifetime of the run, including across `continueAsNew` and child runs.
- **Verification:**
  - **Scenario:** Start a run, change the live active revision, and resume or spawn a child.
  - **Expected Result:** The existing run continues on its pinned manifest and handler bundle; only future runs use the changed active revision unless explicitly migrated.
  - **Failure Behavior:** `MISSING_PINNED_DEPENDENCY` shall fail closed; a live revision must never silently substitute.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Revision Dependency Provenance & Non-Rewind Rollback Semantics
- **Links:** ADR-018, ADR-020, RFC-200, RFC-501, 3.1.PL-05, 3.2.PL-12
- **Notes:** Rollback is a new authorized change for future runs, never a Temporal rewind or external side-effect undo.

### REQ-204: Temporal History Compaction

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The interpreter shall initiate `continueAsNew` before Temporal history payload limits are reached, after first draining pending signal handlers.
- **Verification:**
  - **Scenario:** Run a graph that approaches configured history length or byte ceilings and has a pending signal.
  - **Expected Result:** The current segment drains handlers, proactively rolls over at the default `8 MiB` history-byte or `8,000` history-event watermark, and never exceeds the `10 MiB` / `10,240` warn limits or `50 MiB` / `51,200` hard limits.
  - **Failure Behavior:** Rollover must abort rather than wedge a Workflow Task or drop in-flight signals, and single payloads at or above `512 KiB` shall be offloaded while payloads exceeding `2 MiB` shall be hard-rejected or offloaded before Temporal scheduling.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal `continueAsNew` Compaction Mechanics for `.configureStorage()`
- **Links:** ADR-018, ADR-020, RFC-501, 3.2.PL-07
- **Notes:** The accepted history byte/event defaults are `8 MiB` / `8,000`; the Temporal warn/hard limits are `10 MiB` / `10,240` and `50 MiB` / `51,200`.

### REQ-205: Replay-Safe State and Workflow Versioning

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Workflow evolution shall follow a two-lane versioning contract:
  - behavioral workflow changes use `patched()` / `getVersion()` markers or compatible Worker Versioning; and
  - persisted JSON state migrations execute only through Activity-hosted, boot-validated upcasters.
- **Verification:**
  - **Scenario:** Replay archived histories, then roll a worker upgrade through draining and current versions.
  - **Expected Result:** Replay has zero determinism violations and state payloads migrate deterministically without mutating pinned workflow semantics.
  - **Failure Behavior:** A replay determinism violation or missing upcaster chain must block promotion.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Workflow Replay Compatibility & Safe Versioning (`Workflow.patched`)
- **Links:** ADR-017, ADR-018, ADR-020, RFC-002, RFC-501, 3.2.PL-08
- **Notes:** JSON upcasting does not substitute for workflow replay versioning.

### REQ-206: Bounded Graph Iteration

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The interpreter shall bound graph control flow as follows:
  - cyclic transitions require an explicit bounded primitive clamped to a maximum of `50` iterations per loop node (`10` default); and
  - an exclusive choice with no matching branch and no explicit `otherwise` branch fails closed.
- **Verification:**
  - **Scenario:** Compile a graph containing `.repeatUntil()` without a cap or an exclusive choice with no matching branch.
  - **Expected Result:** Compilation fails; at runtime, bounded loops return a terminal limit outcome rather than grow history indefinitely.
  - **Failure Behavior:** Unbounded cycles and `errorPolicy: 'continue'` on decision/human nodes must be rejected.
  - **Method:** Type Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Bounded Iteration (`.repeatUntil()`) & Temporal History Protection
- **Links:** ADR-012, RFC-002, RFC-007, 3.2.PL-01
- **Notes:** The loop ceiling default is `10` iterations; author configuration shall not exceed `50` iterations per loop node.

### 2.2 State, Checkpoints, and Payloads

Plain-English capability context: Temporal owns execution/resume authority, while PostgreSQL projections and append-only business milestones preserve run lineage and artifacts.

### REQ-207: Temporal Sole Resume Authority

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Temporal workflow state and event history shall be the sole execution/resume cursor, with no SQL, Redis, or memory record used to reconstruct or fork workflow position.
- **Verification:**
  - **Scenario:** Suspend and resume a run after a worker restart and after SQL projection divergence.
  - **Expected Result:** Resume dispatches only through Temporal; the reconciler updates SQL projection columns without changing execution position.
  - **Failure Behavior:** `RunStore`-from-SQL resume or checkpoint rewind shall be rejected as a contract violation.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation
- **Links:** ADR-006, RFC-501, 3.2.PL-12, 3.2.UR-01
- **Notes:** Redis is ephemeral and cannot retain resumable orchestration state.

### REQ-208: Append-Only Checkpoint Milestones

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The `.checkpoint(name, data?)` primitive shall append an evidence milestone to `RunStore` without ever rewinding Temporal execution or undoing external mutations.
- **Verification:**
  - **Scenario:** Append two checkpoint milestones and supply optional payload data.
  - **Expected Result:** The engine records monotonically sequenced `(runId, seq)` milestones and offloads optional serialized payload data to `ArtifactSink`.
  - **Failure Behavior:** A checkpoint with no run or invalid payload schema must fail; any standalone `CheckpointStore` registration must fail boot.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Append-Only Checkpoints & Resume Version Validation
- **Links:** ADR-006, RFC-501, 3.2.UR-01, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Compensation is explicit workflow logic, not checkpoint restoration.

### REQ-209: Monotonic Run State Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `RunStore` reconciliation shall atomically reject terminal-state regression, stale physical `runId` writes, and late unreconciled writes with `already_terminal`, `stale_physical_run`, or `late_unreconciled_fact`.
- **Verification:**
  - **Scenario:** Submit a stale or late physical-run update after a logical run reaches terminal state.
  - **Expected Result:** Zero rows change and the structured diagnostic surfaces in the run inspector.
  - **Failure Behavior:** The reconciler must not silently swallow conditional-update conflicts.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — top-level monotonic run-state guard
- **Links:** ADR-006, ADR-010, RFC-501, RFC-006, 3.2.PL-12
- **Notes:** Terminal run states are immutable.

### REQ-210: Secret-Free Payload and Failure Boundaries

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every Temporal payload boundary shall be secret-free and codec-protected:
  - Temporal inputs, state, outputs, and signals contain no raw credentials or live secrets; and
  - every Temporal client and worker uses a fail-closed KMS-backed PayloadCodec with a DefaultFailureConverter.
- **Verification:**
  - **Scenario:** Execute a step using a refresh token, API key, and a failure containing a secret-bearing stack.
  - **Expected Result:** Temporal history contains only opaque references and encrypted or redacted payload/error metadata.
  - **Failure Behavior:** Secret-shaped state or unreachable codec key protection must block serialization/dispatch and emit no plaintext history.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Payload Codec Encryption, Failure Converter & Codec Server Governance
- **Links:** ADR-008, ADR-021, RFC-201, RFC-004, 3.2.PL-11
- **Notes:** `DefaultFailureConverter({ encodeCommonAttributes: true })` shall encode common failure attributes and SSE `run.error` shall not expose raw stacks/secrets.

### REQ-211: Claim-Checked Large Payloads

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Oversized or binary step payloads shall cross Temporal as a bounded, scope-verifying `ArtifactSink` `ArtifactRef`, with a `512 KiB` warn threshold and `2 MiB` hard single-payload offload limit.
- **Verification:**
  - **Scenario:** Return a 1 MB binary and an oversized JSON response from an Activity.
  - **Expected Result:** Temporal state contains only a validated artifact reference; resolution re-verifies tenant, principal, digest, retention, and lifecycle.
  - **Failure Behavior:** Unauthorized or unavailable artifacts return a sanitized denial; unresolved oversize payloads fail before scheduling.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Pre-Serialization State Scrubber (`deepSanitizeStateDelta`)
- **Links:** ADR-006, RFC-500, RFC-501, 3.2.PL-11, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Payload warn/offload boundaries are `512 KiB` and `2 MiB`; the exact 64 KB discovery note is superseded.

### REQ-212: Safe State Serialization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Pre-serialization state sanitization shall eliminate cycles and unsupported primitives, respect custom `toJSON()` methods, and preserve true DAG shared references without treating them as cycles.
- **Verification:**
  - **Scenario:** Serialize cyclic objects, sibling-shared DAG objects, `SecretEnvelope`, `Date`, `URL`, functions, symbols, and binary values.
  - **Expected Result:** Cycles become an explicit stripped marker, custom JSON transforms execute, shared references remain intact, and binaries are offloaded.
  - **Failure Behavior:** Serialization must fail closed rather than emit live objects or corrupt binary content.
  - **Method:** Unit Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Pre-Serialization State Scrubber (`deepSanitizeStateDelta`)
- **Links:** ADR-006, ADR-020, RFC-501, 3.2.PL-11
- **Notes:** Binary payloads exceeding `2 MiB` or failing UTF-8/binary classification shall be offloaded rather than embedded in workflow state.

### 2.3 Interruption, Signals, and Human-in-the-Loop

Plain-English capability context: Mid-run control, approval, clarification, and cancellation are durable Temporal signal/update workflows with typed, monotonic lifecycle states.

### REQ-213: Steering and Follow-Up Separation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The engine shall keep steering signals, follow-up queue entries, and cancellation requests as distinct durable actions with their own lifecycle, never converting a follow-up into a steer or a steer acceptance into execution.
- **Verification:**
  - **Scenario:** Submit a follow-up, a steer, and a stop while a run is active or terminal.
  - **Expected Result:** Follow-up reaches `queued/started/withdrawn/failed`; steer reaches `applied/rejected_too_late`; cancel reaches `requested → stopping → cancelled|completed|unknown`.
  - **Failure Behavior:** Unconsumed steers must be drained to bounded review; terminal runs must offer follow-up fallback.
  - **Method:** E2E Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Dual-Mode Message Queues (`steering` vs. `followUp`) & Source-Ordered Parallel Tool Execution
- **Links:** ADR-010, ADR-014, RFC-002, RFC-006, 3.2.PL-05
- **Notes:** A disconnected client does not imply cancellation.

### REQ-214: Cooperative Cancellation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The engine shall propagate cancellation through `CancellationScope` to Activity cancellation, `AbortSignal`, upstream streams, and child processes, reporting the run as `unknown/reconciliation_required` whenever cleanup or external outcome cannot be confirmed.
- **Verification:**
  - **Scenario:** Cancel during an LLM stream, a tool call, and a just-dispatched write.
  - **Expected Result:** Cleanups drain within the grace window; pending tool calls receive synthetic cancelled tool results; committed side effects reconcile before final status.
  - **Failure Behavior:** Drain timeout or late uncertain outcome shall never be reported as confirmed `cancelled`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Graceful Run Interruption: `steerSignal`, `abortSignal`, `CancellationScope` & Transcript Repair
- **Links:** ADR-014, ADR-010, RFC-002, 3.2.PL-05
- **Notes:** `WA_CANCELLATION_COMPLETED` semantics shall be used for activities requiring cleanup completion.

### REQ-215: Durable Approval Suspension

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Approval gates shall persist the request and suspend via Temporal signals or updates until an authorized, digest-bound decision is atomically settled or a policy TTL expires.
- **Verification:**
  - **Scenario:** Request approval, submit duplicate, stale, or conflicting decisions before and after TTL.
  - **Expected Result:** Exactly one responder settles via CAS; resume re-validates approval digest, generation, approver standing, and expiry.
  - **Failure Behavior:** Timeout yields a typed timeout/denial outcome and no mutation; stale updates receive deterministic conflicts.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Durable HITL Approval Suspension & TTL Enforcement
- **Links:** ADR-007, ADR-021, RFC-400, RFC-201, 3.2.PL-03
- **Notes:** Approval payloads carry identifiers and a SHA-256 payload digest, never raw credentials.

### REQ-216: Clarification Suspension

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The `ask_questions` built-in clarification path shall persist a typed question set, suspend with zero worker or LLM compute, and resume only for an atomic, validated response matching the active checkpoint.
- **Verification:**
  - **Scenario:** Submit answered, skipped, partial, duplicate, stale, unknown-ID, and expired responses.
  - **Expected Result:** The tool result records answered/skipped/expired status; unknown IDs fail closed; only the CAS winner resumes Temporal.
  - **Failure Behavior:** Timeout shall resolve to `TIMED_OUT_AWAITING_INPUT`; a partial response is accepted only for optional unanswered fields.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Mid-Turn Interactive Clarification Pause & Temporal Signal Resumption (`ask_questions`) — CF-14 resolved
- **Links:** ADR-010, RFC-002, RFC-006, 3.2.PL-03
- **Notes:** Free-text answers remain free-text; no silent preference writes are performed in V1.

### REQ-217: Verified Reauthorization Pause

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Expired or revoked delegated authorization shall produce a durable `reauth_required` pause that resumes only after verified account-pinned re-consent and standing/RBAC revalidation.
- **Verification:**
  - **Scenario:** Attempt resume with a mismatched provider account, revoked principal, or disconnected connection.
  - **Expected Result:** Mismatch returns `ACCOUNT_MISMATCH_ON_RECONNECT`; revocation returns terminal access loss or `AWAITING_REAUTH` according to security/admin classification.
  - **Failure Behavior:** The default TTL is 7 days, configurable from 1 hour to 30 days; elapse returns `reauth_expired`.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Zero Token Persistence in History & Durable `reauth_required` Pause
- **Links:** ADR-015, ADR-021, RFC-201, 3.2.PL-17
- **Notes:** No fallback to broader standing or stored service credentials is permitted.

### REQ-218: Pause Wake-Up Reverification

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A workflow resumed after a pause longer than 15 minutes shall reverify live preconditions and workspace availability before executing an approved mutation.
- **Verification:**
  - **Scenario:** Pause for over 15 minutes, then change the Catalog ETag, Git HEAD, Kubernetes resource version, or destroy the sandbox workspace.
  - **Expected Result:** Drift aborts mutation and requires a fresh preview/approval; lost workspace is rehydrated or returns `reconciliation_required`.
  - **Failure Behavior:** Missing pinned inputs or unverifiable state shall fail closed.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Multi-Day Stateless Workflow Suspension, Escalation Timers & Wake-Up Drift Checks
- **Links:** ADR-006, ADR-007, ADR-021, RFC-400, RFC-501, 3.2.PL-03
- **Notes:** Browser automation references are superseded by `OOS-09`.

### 2.4 Retry, Idempotency, and Outcome Reconciliation

Plain-English capability context: Temporal owns Activity retry, capability writes reconcile uncertain outcomes, and worker-local cooldowns prevent retry storms.

### REQ-219: Single-Layer Activity Retry Ownership

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Temporal `L1` Activity retry policy shall be the sole owner of same-target retries, within these bounds:
  - `maximumAttempts` `[1, 5]` (default `2`, or `3` for transient model/provider failures);
  - `backoffCoefficient` `[1.0, 4.0]` (default `2.0`);
  - `maximumInterval` `60s` (or `300s` for rate-limited connectors);
  - positive `startToCloseTimeout` and `scheduleToCloseTimeout` values capped at `24h`; and
  - in-call execution only redirects or fails over and never sleeps and retries the same target.
- **Verification:**
  - **Scenario:** Inject repeated rate limits and retryable provider failures.
  - **Expected Result:** Temporal or `nextRetryDelay` releases worker slots; retries use clamped limits, default `10m` `startToCloseTimeout` (or `30m` reasoning), and honor `300s` maximum intervals for rate-limited connectors.
  - **Failure Behavior:** In-process same-target sleeping, negative/zero timeout values, or retry policy values outside the accepted clamps must fail validation.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal `RetryPolicy` Compilation & Fast-Fail Circuit Breaking
- **Links:** ADR-014, RFC-002, 3.2.PL-09
- **Notes:** Exact defaults are `maximumAttempts: 2` generally / `3` transient model/provider, `backoffCoefficient: 2.0`, `maximumInterval: 60s` generally / `300s` rate limited, `startToCloseTimeout: 10m` generally / `30m` reasoning, and `scheduleToCloseTimeout <= 24h`.

### REQ-220: Canonical Failure Classification

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every Activity failure shall be classified once as `retry`, `retry_after`, `tool_error`, `suspend`, `reconcile`, `terminal`, or `cancel` and mapped consistently to Temporal, SSE, and HTTP outcomes.
- **Verification:**
  - **Scenario:** Feed 429, 503, auth failure, policy denial, validation failure, and unknown write outcomes.
  - **Expected Result:** 429/velocity uses retry-after; quota/budget/rbac uses terminal or pause; unclassified write outcome uses reconcile.
  - **Failure Behavior:** Unknown mutating failures must reconcile or suspend, never blind-retry.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Error Taxonomy, Idempotency Keys & Saga Compensation
- **Links:** ADR-014, ADR-021, RFC-002, RFC-400, 3.2.PL-09
- **Notes:** Subsystem 07 owns canonical `PlatformError` codes and default disposition mapping.

### REQ-221: Worker-Local Cooldowns

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Dependency cooldown health shall be tracked only per worker behind a `CooldownRegistry` port, bounded to `[5s, 60s]` (default `15s`), keyed by provider endpoint and credential profile, and never per tenant or applied to principal authentication/policy failures.
- **Verification:**
  - **Scenario:** Detect retryable dependency failures on one worker and attempt failover.
  - **Expected Result:** The dependency cools down for the bounded/default interval, one jittered probe recovers it, and failover preserves tenant/data compliance boundaries.
  - **Failure Behavior:** Distributed three-state circuit breakers, principal/policy cooldown application, or cooldown values outside `[5s, 60s]` must be rejected.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Zero-LLM Out-of-Band Kill Switch & Temporal Activity Interceptors
- **Links:** ADR-014, RFC-002, 3.2.PL-16
- **Notes:** The cooldown default is `15s`; advisory shared health hints and declarative cooldown expressions are deferred.

### REQ-222: Stable Operation Ledger Keys

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every capability write shall derive `operationKey = H(tenantId, logicalRunId, stepPath, callOrdinal, capabilityId)` and persist or reconcile its outcome in PostgreSQL before retrying uncertain external state.
- **Verification:**
  - **Scenario:** Crash after dispatch, retry an Activity, resume after approval, and `continueAsNew`.
  - **Expected Result:** The same logical key reconciles exactly once and modified arguments cannot reuse an existing key.
  - **Failure Behavior:** Ledger outage fails side-effect writes closed; uncertain outcomes suspend in reconciliation.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Crash-After-Commit Reconciliation
- **Links:** ADR-014, ADR-006, RFC-002, RFC-400, 3.2.PL-10
- **Notes:** `attempt` and raw arguments are excluded from the key; `argsFingerprint` carries argument-change evidence separately.

### REQ-223: Saga Compensation LIFO

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Downstream terminal failure shall execute registered compensations in reverse completion order only after every prior write in scope is definitively `applied` or `not_applied`.
- **Verification:**
  - **Scenario:** Complete three mutations, fail the fourth, and inject an uncertain prior outcome.
  - **Expected Result:** Compensation starts in LIFO order only after ledger reconciliation; uncertain state suspends rather than compensating speculatively.
  - **Failure Behavior:** Missing ledger or uncertain outcome prevents unsafe rollback.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Header-Aware Backoff, LIFO Saga Compensation & Partial-Success State Ledger
- **Links:** ADR-007, ADR-014, RFC-400, 3.2.PL-10
- **Notes:** Compensation is an explicit capability action; checkpoints do not imply automatic rewind.

### REQ-224: Honest Cancellation and Interrupted Node Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A run that terminates with a node lacking a terminal outcome shall project the node as `interrupted` / `unknown_disposition`, never reset it to idle or imply successful cancellation.
- **Verification:**
  - **Scenario:** Worker dies after dispatch but before a node return and cancellation cleanup cannot finish.
  - **Expected Result:** Run enters `unknown/reconciliation_required`, and the run inspector identifies the interrupted node.
  - **Failure Behavior:** Confirmed `cancelled` is emitted only after cancellation cleanup and outcome reconciliation complete.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Graceful Run Interruption: `steerSignal`, `abortSignal`, `CancellationScope` & Transcript Repair
- **Links:** ADR-014, ADR-010, RFC-006, 3.2.PL-05
- **Notes:** This rule prevents terminal status from laundering an uncertain external write.

### 2.5 Scheduling and External Operations

Plain-English capability context: Temporal Schedules are the sole fleet scheduler; external operations wait durably by signal plus bounded timer polling.

### REQ-225: Native Temporal Schedule Lifecycle

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** User and workflow recurrence shall use native Temporal Schedule APIs under the following contract:
  - every schedule declares explicit IANA timezone, overlap, jitter, catch-up, and pause-on-failure policies; and
  - every scheduled run carries non-null `maxSpend`, `maxTotalTokens`, `maxSteps`, `maxWallClockMs`, `maxFanOutWidth`, `maxConcurrentCalls`, and `maxTotalAttempts` logical-run limits.
- **Verification:**
  - **Scenario:** Create, pause, resume, update, delete, overlap, and fail a recurring schedule across DST and worker outage.
  - **Expected Result:** Native schedule state drives future triggers exactly once per deterministic occurrence ID; occurrence status records scheduled/queued/running/completed/failed/skipped correctly, and default limits are `maxSteps: 50`, `maxWallClockMs: 15m`, `maxFanOutWidth: 10`, `maxConcurrentCalls: 8`, and `maxTotalAttempts: 100` with mandatory configured `maxSpend` and `maxTotalTokens`.
  - **Failure Behavior:** Missing mandatory limits or trigger-time authorization/revocation returns `400`/typed `AUTH_REVOKED`/`POLICY_DENIED`, never silent stale-privilege execution.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Schedule Integration & Overlap Policies (P11)
- **Links:** ADR-020, ADR-021, RFC-201, RFC-400, 3.2.PL-18
- **Notes:** Temporal Schedules own the fleet scheduler; no second cron/fleet scheduler is allowed. Scheduled `maxSpend` and `maxTotalTokens` are mandatory non-null values; the remaining defaults are `50`, `15m`, `10`, `8`, and `100`.

### REQ-226: Schedule Trigger Isolation and Idempotency

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every schedule occurrence shall create an isolated background session and use deterministic `occurrenceId = sha256(tenantId:scheduleId:scheduledTimeIso)` and workflow ID reuse rejection.
- **Verification:**
  - **Scenario:** Duplicate a trigger delivery and attempt to dispatch while the prior occurrence is active.
  - **Expected Result:** Duplicate delivery is deduplicated and overlap policy governs at most one dispatch according to `SKIP`, `BUFFER_ONE`, or bounded allow policy.
  - **Failure Behavior:** Reuse with changed payload returns a conflict; stale authority fails closed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Schedule Integration & Overlap Policies (P11)
- **Links:** ADR-001, ADR-006, ADR-021, RFC-200, 3.2.PL-10, 3.2.PL-18
- **Notes:** Scheduled occurrences never append to an active interactive chat session.

### REQ-227: Zero-LLM Scheduled Gatekeeper

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every scheduled or proactive workflow shall execute a deterministic zero-LLM gatekeeper before model inference that terminates the run before any LLM cost when no actionable anomaly or state change exists.
- **Verification:**
  - **Scenario:** Run a schedule against an unchanged external state and against a changed state.
  - **Expected Result:** Unchanged state terminates at zero LLM cost; changed state proceeds with a fresh isolated session.
  - **Failure Behavior:** Gatekeeper dependency failure shall follow retry/suspend/terminal policy rather than invoking the model.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Zero-LLM Gatekeeper Activities & Cursor Watermarking
- **Links:** ADR-014, RFC-002, 3.2.PL-18
- **Notes:** State hashes/cursors shall not leak cross-tenant data.

### REQ-228: Durable External-Operation Wait

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Long-running external operations shall use a short start Activity, a stable operation handle, push signals plus bounded timer/status polling, and final provider verification.
- **Verification:**
  - **Scenario:** Start CI or deployment, deliver duplicate callbacks, delay callback, and exceed the overall deadline.
  - **Expected Result:** Repeated callbacks deduplicate; fallback polling verifies provider state; terminal provider failure or deadline produces a deterministic outcome.
  - **Failure Behavior:** A webhook alone shall not prove completion.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Durable Waiting for Long-Running External Operations (P13)
- **Links:** ADR-014, ADR-010, RFC-002, RFC-400, 3.2.PL-04
- **Notes:** The workflow shall not hold a worker Activity open for the provider's entire lifecycle.

### 2.6 Child Runs, Budgets, and Worker Capacity

Plain-English capability context: Child workflows are bounded, isolated, monotonically narrowed, and roll spend and cancellation to the logical parent.

### REQ-229: Bounded Monotonic Child Runs

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Parent workflows shall spawn isolated child workflows only with narrowed authority, bounded concurrent/total children and nesting depth, and a parent remaining deadline/budget.
- **Verification:**
  - **Scenario:** Start children at depth, fan-out, and budget boundaries.
  - **Expected Result:** Every child can inspect its narrowed bindings and budget; parent can cancel, inspect, and await children.
  - **Failure Behavior:** Excess depth/fan-out or authority expansion fails closed; child over-budget cannot exceed the parent allocation.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup (P10)
- **Links:** ADR-007, ADR-009, RFC-400, RFC-005, 3.2.PL-06
- **Notes:** Concurrent/total caps and nesting depth remain configurable; no threshold is invented here.

### REQ-230: Child Budget Roll-Up

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A parent shall carve a bounded sub-allocation for each child and roll child spend up to `rootRunId`, returning unspent budget only on definitive child completion.
- **Verification:**
  - **Scenario:** Run a child with partial spend and Activity retries, then complete or cancel it.
  - **Expected Result:** Each executed attempt settles once; child spend decrements its sub-allocation and rolls up to the logical root; remaining sub-allocation returns.
  - **Failure Behavior:** Attempts or child retries must not double-charge or reset spend.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Hierarchical Sub-Agent Budget Slicing & Run Spend Enforcement
- **Links:** ADR-009, RFC-005, RFC-002, 3.2.PL-06
- **Notes:** `UNKNOWN` usage shall not be coerced to zero.

### REQ-231: FinOps Run-Limit Enforcement

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The workflow engine shall durably enforce monetary, token, step/call, and wall-clock run limits, surfacing breaches as non-retryable `FINOPS_BUDGET_EXCEEDED`.
- **Verification:**
  - **Scenario:** Retry Activities across worker restart and `continueAsNew` while approaching and exceeding each hard limit.
  - **Expected Result:** Logical counters survive; hard limits halt with typed budget exhaustion and LIFO compensation.
  - **Failure Behavior:** Replay or retry shall not reset accumulated spend or multiply logical-run budget consumption.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Durable Spend Ledger & Saga Unwind on `BudgetExhaustionException`
- **Links:** ADR-009, RFC-005, ADR-014, 3.2.PL-14
- **Notes:** Multiplicative retry budgets are bounded by logical-run accounting.

### REQ-232: Worker Fleet Queue Capacity

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Worker fleet capacity shall scale by Temporal task-queue backlog and schedule-to-start latency while enforcing separate tenant admission, task-queue concurrency, and per-destination connection budgets.
- **Verification:**
  - **Scenario:** Saturate interactive and background queues and scale API/worker replicas across an `N/N+1` rollout.
  - **Expected Result:** Tenant fair admission and queue-specific limits remain enforced without connection exhaustion or interactive starvation.
  - **Failure Behavior:** PostgreSQL, Redis, or vector pool exhaustion shall fail within bounded acquire timeouts and surface fleet pressure.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Worker-Fleet Deployment Lifecycle, Queue Capacity & Abandoned-Run Recovery (P16)
- **Links:** ADR-020, ADR-014, RFC-200, 3.2.PL-16
- **Notes:** Worker autoscaling shall not rely only on API CPU utilization.

### REQ-233: Graceful Worker Drain

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Worker draining and shutdown shall follow this contract:
  - draining workers retain at least `1` poller replica per required queue class while `drainageStatus !== 'DRAINED'`;
  - shutdown stops polling and drains in-flight Activities within a `25s` default grace strictly less than a `30s` pod `terminationGracePeriodSeconds`; and
  - recovery after a hard kill relies only on durable state.
- **Verification:**
  - **Scenario:** Send SIGTERM and SIGKILL at grace boundaries while Activities hold writes or heartbeats.
  - **Expected Result:** Draining versions keep one poller per required queue class, SIGTERM queues no new tasks and completes/bounds cleanup within `25s`, and SIGKILL recovers via Temporal/PostgreSQL ledgers without shutdown-hook-only state.
  - **Failure Behavior:** Hard-killed undispatched side effects enter reconciliation; poison-pill work is quarantined.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Preventing Poison-Pill Pod Eviction Storms on `flagLivenessFailure()`
- **Links:** ADR-020, ADR-014, RFC-200, 3.2.PL-13
- **Notes:** Default version retention is `35 days` (`maxSuspensionTtl + 5d`) and is configurable up to `95 days`; the default worker grace is `25s` inside `30s` pod termination grace.

### REQ-234: Worker Revision Pinning and Queue Versions

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Pinned workflows and every attempt of an Activity shall route to the same `definitionRef` / `handlersDigest` deployment version, rejecting missing or mismatched handler bundles without fallback.
- **Verification:**
  - **Scenario:** Start a Pinned workflow, roll a deployment, and omit a handler on a draining/pinned version.
  - **Expected Result:** The workflow and all attempts remain on the pinned deployment; mismatches terminate as `revision_unavailable`.
  - **Failure Behavior:** `revision_unavailable` is audited and alerts an operator; fallback to a nearby revision is prohibited.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only
- **Links:** ADR-020, ADR-018, RFC-200, RFC-002, 3.2.PL-08
- **Notes:** Version-suffixed task queues are retained only as the legacy server fallback.

### 2.7 Goal Reconciliation

Plain-English capability context: Opt-in reconciliation is a bounded Temporal outer loop with approved contract digests and full-vector verification.

### REQ-235: Opt-In Goal Reconciliation Loop

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** When `.withGoalReconciliation()` is active, the Temporal outer loop shall be the sole repair-loop owner, enforcing an approved immutable `GoalRevision` digest at start and resume.
- **Verification:**
  - **Scenario:** Start reconciliation, edit the goal contract mid-run, and resume from pause.
  - **Expected Result:** Material goal changes mint a new revision requiring fresh approval; inner stop-hook repair loops remain disabled.
  - **Failure Behavior:** Missing/changed approval digest fails the admission gate and no repair dispatch occurs.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Durable Reconciliation Loop, Temporal Isolation & Recovery
- **Links:** ADR-012, RFC-007, RFC-400, RFC-201, 3.2.UR-04
- **Notes:** Parallel repairs and distributed leases are deferred by `DF-15`.

### REQ-236: Full-Vector Convergence

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Goal convergence shall require a non-empty vector in which every acceptance and guard predicate passes against the same candidate digest and immutable environment profile.
- **Verification:**
  - **Scenario:** One acceptance passes while a guard returns `error`, `unknown`, or fails after a repair.
  - **Expected Result:** The loop is not converged; every repair triggers a full-vector re-run, including previously passing guards.
  - **Failure Behavior:** Empty predicate result sets, stale evidence, or mismatched candidate/environment values are rejected.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules (P1)
- **Links:** ADR-012, RFC-007, 3.2.UR-04
- **Notes:** `converged` means declared checks passed, never accepted, merged, or deployed.

### REQ-237: Honest Reconciliation Stop Taxonomy

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The reconciliation outer loop shall terminate only as `converged`, `stuck`, `over_budget`, `error`, or `cancelled`, with hard budgets evaluated separately from deterministic no-progress detection.
- **Verification:**
  - **Scenario:** Repeat identical predicate failures, exceed each hard cap, encounter provider error, and cancel.
  - **Expected Result:** Logical-run counters remain monotonic across retries/restarts and produce the exact honest stop reason.
  - **Failure Behavior:** Stuck detection shall never multiply retry or FinOps budgets.
  - **Method:** Replay Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2)
- **Links:** ADR-012, ADR-009, RFC-007, RFC-005, 3.2.UR-04
- **Notes:** The launch-specific iterative caps are defined by the `GoalRevision` and remain exact accepted thresholds only where documented.

### 2.8 Voice and Cross-Subsystem Control

### REQ-238: Voice Signal Bridging

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The execution engine shall accept only finalized, DLP-scrubbed voice text/control intents, mapped to idempotent Temporal `steer` or `abort` signals dispatched through the control plane.
- **Verification:**
  - **Scenario:** Send barge-in text and stop intent with a signed voice session.
  - **Expected Result:** Control plane authorization/redaction/audit complete before a `steer` or `abort` signal is dispatched.
  - **Failure Behavior:** Raw audio or direct Voice Worker Temporal dispatch shall fail closed.
  - **Method:** Integration Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Voice-to-Temporal Boundary & Barge-In Signal Bridging
- **Links:** ADR-016, ADR-008, RFC-008, RFC-002, 3.2.UR-03
- **Notes:** Concrete Micdrop/LiveKit adapters are deferred by `DF-20`/`DF-21`.

### 2.9 Trace and Identity

### REQ-239: Trace Correlation Across Temporal Boundaries

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The engine shall propagate W3C `traceparent`/`tracestate` context across control plane, workflow, Activity, capability, and storage boundaries, using OTel Span Links across HITL, retries, `continueAsNew`, and child runs.
- **Verification:**
  - **Scenario:** Trace one interactive run across pause, resumption, retry, and child-workflow completion.
  - **Expected Result:** No multi-day open span exists; each segment and link reconstructs the same run/tenant/principal trace lineage.
  - **Failure Behavior:** Missing mandatory identity or trace metadata shall block dispatch or emit an auditable failure.
  - **Method:** Contract Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Distributed Trace Context Propagation Across Temporal Boundaries
- **Links:** ADR-003, ADR-020, RFC-200, RFC-006, 3.2.PL-15
- **Notes:** Subsystem 07 owns cross-cutting observability invariants.

### REQ-240: Non-Null Run Identity Propagation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every workflow start and child/scheduled run shall carry immutable non-null `tenantId`, verified principal/initiator identity, and logical `runId`, ignoring any caller-supplied authority fields.
- **Verification:**
  - **Scenario:** Start directly against Temporal, via a schedule, webhook, or child workflow with missing/spoofed identity.
  - **Expected Result:** Direct start without a run record fails closed; server-resolved identity binds to the run record; schedule/webhook identity revalidates trigger authority.
  - **Failure Behavior:** Empty, unresolved, or cross-boundary identity returns a typed security denial.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/02-durable-execution-engine.md` — §Non-Nullable Principal Propagation on Scheduled & Triggered Runs
- **Links:** ADR-001, ADR-021, ADR-020, RFC-201, RFC-200, 3.2.PL-18
- **Notes:** Search attributes and memo carry only minimal non-PII identity data.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `05-context-memory-and-rag` | `RunStore`, `ArtifactSink`, `ArtifactRef`, session and memory scope contracts usable by engine Activities | REQ-208, REQ-211 | Resolved → REQ-500, REQ-502, REQ-503, REQ-510, REQ-511, REQ-515 |
| `04-tool-and-capability-registry` | `CapabilityGateway`, capability write idempotency profiles, approvals, standing and credential references | REQ-202, REQ-220, REQ-222 | Resolved → REQ-402, REQ-407, REQ-408, REQ-413, REQ-414 |
| `06-backstage-control-plane` | Run/steer/cancel signal endpoints, schedule/UI lifecycle, and monotonic canonical event projection | REQ-213, REQ-225 | Resolved → REQ-601, REQ-602, REQ-610, REQ-611, REQ-620 |
| `03-agent-reasoning-runtime` | One-turn model Activity contract and deterministic prompt/state refresh seams | REQ-202, REQ-227 | Resolved → REQ-300, REQ-304, REQ-305, REQ-308 |
| `07-nfrs-security-observability` | Canonical `PlatformError` taxonomy, OTel resource/metric standards, redaction and PayloadCodec operational checks | REQ-210, REQ-220, REQ-239 | Resolved → REQ-001, REQ-008, REQ-009, REQ-022, REQ-025, REQ-026 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :--- | :--- | :--- | :--- |
No open threshold questions remain for this subsystem; accepted values are recorded in REQ-204, REQ-206, REQ-211, REQ-219, REQ-221, REQ-225, and REQ-233.

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| --: | :-- | --: | :-- | :-- | :-- |
| 1 | §Revision Dependency Provenance & Non-Rewind Rollback Semantics | L20 | REQ | REQ-203, REQ-210 | Immutable pinned revision and secret-free provenance are launch contracts. |
| 2 | §Rollback as a New Authorized Change — Run-Scope & Determinism Semantics | L30 | REQ | REQ-203, REQ-205 | Forward-only rollback and replay-safe in-flight runs. |
| 3 | §Typed Extension Seams, Mandatory Boundary Enforcement & Mediated Execution | L40 | ADR | ADR-019 | Governed by the four-lane middleware and mandatory-boundary decision. |
| 4 | §Deterministic Temporal Time Anchors, Typed Prompt Input Contract & Single-Pass Prompt Composition | L50 | REQ | REQ-201, REQ-202 | Covered by deterministic interpreter and single-turn execution. |
| 5 | §Checkpoint & State-Patch Secret Rejection Guard | L61 | REQ | REQ-210, REQ-212 | Secret-shaped and unsafe state serialization are fail closed. |
| 6 | §Authoritative Workflow State vs. Conversation History | L66 | REQ | REQ-207 | Temporal/workflow and projection authority is fixed. |
| 7 | §Stateful Tool Affinity & Activity Boundaries | L72 | REQ | REQ-201, REQ-202 | I/O and tool affinity execute in Activities. |
| 8 | §Asynchronous Dispatch, Replay Idempotency & Event-Driven Triggers | L77 | REQ | REQ-222, REQ-225 | Stable operation identities and native schedules. |
| 9 | §Human-in-the-Loop Approval Suspension & Structured Activity Audits | L84 | REQ | REQ-215 | Approval suspension and audit semantics. |
| 10 | §Action-Bound Approvals, Execution-Time Recheck & Surface-Agnostic Enforcement | L90 | ADR | ADR-007, ADR-021 | Approval authority and execution-time identity recheck. |
| 11 | §Durable Reconciliation Loop, Temporal Isolation & Recovery | L100 | REQ | REQ-235, REQ-236, REQ-237 | Launch goal-reconciliation outer loop. |
| 12 | §Monotonic Event Cursors for Gapless Replay-to-Live Streaming | L117 | ADR | ADR-010 | Canonical event sequence/cursor protocol owned by 06/ADR-010. |
| 13 | §Append-Only Checkpoints & Resume Version Validation | L125 | REQ | REQ-208, REQ-205 | Milestone-only checkpoints and upcaster/version compatibility. |
| 14 | §Decouple Core Orchestration Loops from Encryption & Byte Serialization | L131 | REQ | REQ-210, REQ-211, REQ-212 | Activities/adapters own codecs and serialization boundaries. |
| 15 | §Replay Determinism & Continuation Verification | L136 | REQ | REQ-205, REQ-234 | Replay and continuation verification. |
| 16 | §Non-Nullable Principal Propagation on Scheduled & Triggered Runs | L141 | REQ | REQ-240 | Required verified identity propagation. |
| 17 | §Infrastructure-Agnostic Audit Emission in Core Engine | L146 | ADR | ADR-008, ADR-020 | Audit sink/platform event ownership belongs to 07/06/02 seams. |
| 18 | §v1 Operational Gaps: Multi-Step Graph Traversal & Runtime Store Wiring | L151 | REQ | REQ-201, REQ-207 | Replaced by generic interpreter and retired store. |
| 19 | §Reconciliation Admission Gate on Approved Contract Digest | L157 | REQ | REQ-235 | Approved digest admission. |
| 20 | §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules | L163 | REQ | REQ-236 | Full-vector convergence. |
| 21 | §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy | L173 | REQ | REQ-237 | Honest bounded stop reasons. |
| 22 | §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation | L191 | REQ | REQ-207, REQ-209, REQ-214 | Temporal authority and monotonic projection. |
| 23 | §Temporal Production Safeguards, History Growth & Logical Budget Settlement | L201 | REQ | REQ-204, REQ-231 | History and logical budget safeguards. |
| 24 | §Single-Scheduler Discipline & Tenant Capacity Policies | L215 | REQ | REQ-225, REQ-232 | Native schedule and tenant capacity ownership. |
| 25 | §Idempotent Mid-Run Steering Signals | L221 | REQ | REQ-213 | Idempotent steering lifecycle. |
| 26 | §Shared-Channel Thread-to-Session Mapping, Passive Triggering & Immutable Context Snapshots | L229 | Duplicate | REQ-240, REQ-213 | Channel/session semantics owned jointly with 05/06; engine preserves snapshots and isolation. |
| 27 | §Queues, Steering & Delayed Dispatch in Shared Channels | L238 | REQ | REQ-213 | Separate follow-up and steer actions. |
| 28 | §Generalized Durable Intervention & Pause/Resume Checkpoints | L243 | REQ | REQ-215, REQ-216, REQ-218 | Unified durable intervention protocol. |
| 29 | §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup | L253 | REQ | REQ-229, REQ-230 | Child lifecycle and budget rollup. |
| 30 | §Temporal Schedule Integration & Overlap Policies | L263 | REQ | REQ-225, REQ-226 | Native schedule lifecycle and overlap. |
| 31 | §Durable Waiting for Long-Running External Operations | L273 | REQ | REQ-228 | Signal/timer/status durable wait. |
| 32 | §Zero Token Persistence in History & Durable `reauth_required` Pause | L284 | REQ | REQ-210, REQ-217 | Zero credential history and reauth suspension. |
| 33 | §Worker-Fleet Deployment Lifecycle, Queue Capacity & Abandoned-Run Recovery | L290 | REQ | REQ-232, REQ-233 | Worker drain and abandoned-run recovery. |
| 34 | §Recurring Schedule Overlap, Catch-Up & Failure-Pause Semantics | L298 | REQ | REQ-225, REQ-226 | Recurrence semantics. |
| 35 | §Temporal Bridge Architecture & Single-Turn Deterministic Stepping | L306 | REQ | REQ-201, REQ-202 | Bridge and one-turn step contract. |
| 36 | §Standalone Temporal Worker Microservice & Determinism Boundary | L314 | REQ | REQ-200, REQ-201 | Dedicated worker and replay boundary. |
| 37 | §Pull-Based Worker Polling & Temporal Scheduling Primitive Selection | L324 | ADR | ADR-020 | Pull polling and scheduling primitive selection. |
| 38 | §Decouple Active Workflow Control from Passive Event Reactions | L339 | ADR | ADR-010 | Event subscribers do not mutate active graphs. |
| 39 | §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads | L344 | REQ | REQ-228, REQ-211 | Provider queues and durable operations. |
| 40 | §Error Taxonomy, Idempotency Keys & Saga Compensation | L351 | REQ | REQ-219, REQ-220, REQ-222, REQ-223 | Classification and compensation invariants. |
| 41 | §Durable HITL Approval Suspension & TTL Enforcement | L365 | REQ | REQ-215 | Approval suspension. |
| 42 | §Workflow Taint Tracking & Dynamic Risk Escalation | L376 | ADR | ADR-007 | Taint policy escalation owned by capability governance. |
| 43 | §Per-Session FIFO Serialization & Multi-Lane Concurrency | L387 | REQ | REQ-213, REQ-226 | FIFO signals and lane isolation. |
| 44 | §Temporal Schedules, Isolated Trigger Sessions & Priority Task Queues | L396 | REQ | REQ-225, REQ-232 | Native schedules and queue lanes. |
| 45 | §Two-Dimensional Concurrency: Temporal Session Serialization, Steering & Resource Leases | L408 | REQ | REQ-213, REQ-222 | Session serialization and excluded distributed leases. |
| 46 | §Temporal `Continue-As-New` Compaction & Async Post-Turn PostgreSQL governed memory Extraction | L426 | REQ | REQ-204 | Compaction and activity-backed memory extraction. |
| 47 | §Isolated Sandbox Worker Fleet & Split Untrusted/Trusted Execution | L435 | Out of Scope | OOS-10, OOS-11 | Platform-managed microVM/WASM sandboxes are excluded; delegated CI runners remain. |
| 48 | §Temporal Payload Codec Encryption (`DataConverter`) & Opaque Secret Handles | L447 | REQ | REQ-210, REQ-211 | Payload codec and secret handles. |
| 49 | §HITL `Approve / Reject / Modify` Signals & Unattended Background Fail-Closed Policy | L455 | REQ | REQ-215, REQ-217 | Approval and unattended revocation behavior. |
| 50 | §Step-Granular ReAct Loop, Determinism Boundary & Crash Recovery | L468 | REQ | REQ-202, REQ-201 | Step-granular deterministic loop. |
| 51 | §Zero-LLM Gatekeeper Activities & Cursor Watermarking | L487 | REQ | REQ-227 | Scheduled zero-LLM gate. |
| 52 | §Non-Retryable `AuthenticationRequiredError` & Auth-Wall Suspension | L501 | REQ | REQ-217 | Auth walls suspend, never retry blindly. |
| 53 | §Header-Aware Backoff, LIFO Saga Compensation & Partial-Success State Ledger | L509 | REQ | REQ-219, REQ-223, REQ-222 | Retry/backoff and saga ledger. |
| 54 | §Scheduled Temporal "Memory Janitor" & Event-Driven Invalidation Workflows | L525 | Explicitly Deferred | DF-24 | Autonomous memory janitor deferred; invalidation remains governed memory activity. |
| 55 | §Background Failure Interceptors, Consecutive-Error Tracking & Dead-Man's Switch | L535 | REQ | REQ-225, REQ-233 | Background failure notification and schedule backoff. |
| 56 | §Sub-Agent Execution via Temporal Child Workflows & Budget Inheritance | L547 | REQ | REQ-229, REQ-230 | Child isolation and budget inheritance. |
| 57 | §Zero-Compute Clarification Suspension (`ask_questions`) — CF-14 resolved | L559 | REQ | REQ-216 | Canonical clarification suspension. |
| 58 | §Consecutive-Failure Auto-Rollback for Newly Edited Schedules & Skills | L567 | Superseded | ADR-018, ADR-021 | Automatic two-failure rollback is not a launch authority; immutable revision and one-click rollback govern. |
| 59 | §Temporal Alert Aggregator Workflows & Quiet-Hour `sleepUntil` Holding | L572 | Out of Scope | OOS-18 | Alert aggregation/quiet hours excluded. |
| 60 | §Native Temporal Schedule Timezone & DST Governance | L580 | REQ | REQ-225 | Native IANA/DST schedule behavior. |
| 61 | §Paired `Act -> Verify` Temporal Activities | L586 | REQ | REQ-228, REQ-222 | Mutation plus verification. |
| 62 | §Workflow Replay Compatibility & Safe Versioning (`Workflow.patched`) | L591 | REQ | REQ-205 | Replay compatibility CI. |
| 63 | §Temporal Namespace Retention & Nightly Compliance Sweeper Workflow | L597 | ADR | ADR-006 | Retention sweep is owned by state lifecycle and accepted 7-30d/compliance posture constraints. |
| 64 | §Graceful Run Interruption: `steerSignal`, `abortSignal`, `CancellationScope` & Transcript Repair | L603 | REQ | REQ-213, REQ-214, REQ-224 | Interruption lifecycle and transcript pairing. |
| 65 | §Multi-Day Stateless Workflow Suspension, Escalation Timers & Wake-Up Drift Checks | L619 | REQ | REQ-218 | Multi-day suspension and revalidation. |
| 66 | §Single-Writer Temporal State Machine & Serialized PostgreSQL governed memory Writer Workflows | L633 | ADR | ADR-006 | Temporal state and scope-serialized memory writes. |
| 67 | §Hybrid Cloud/Local Routing via User-Scoped Temporal Task Queues | L641 | Out of Scope | OOS-07 | User-scoped local queues permanently excluded. |
| 68 | §Temporal Worker Memory & Concurrency Governance | L651 | REQ | REQ-232, REQ-233 | Worker resource and concurrency bounds. |
| 69 | §Connectivity-Degraded Holds & Local-Node `15s` Heartbeat Failover | L656 | Out of Scope | OOS-07 | Local heartbeat failover excluded; server connectivity hold remains retry semantics. |
| 70 | §Hierarchical Sub-Agent Budget Slicing & Run Spend Enforcement | L666 | REQ | REQ-229, REQ-230, REQ-231 | Hierarchical budget slicing. |
| 71 | §Zero-LLM Out-of-Band Kill Switch & Temporal Activity Interceptors | L672 | ADR | ADR-007, ADR-014 | Mandatory kill/policy checks are cross-cutting and fail closed. |
| 72 | §Voice-to-Temporal Boundary & Barge-In Signal Bridging | L685 | REQ | REQ-238 | Voice signal bridge. |
| 73 | §Workflow-Pinned `modelGenerationProfile` Across Long-Lived Runs | L692 | ADR | ADR-018, ADR-006 | Profile/revision provenance per run. |
| 74 | §Post-Restore Temporal Schedule & Paused-Workflow Verification | L697 | ADR | ADR-018, ADR-020 | Upgrade/DR replay evidence bar. |
| 75 | §Cross-Team Sibling Workflow Collision Detection | L702 | Out of Scope | OOS-17 | Collision/lease detection excluded. |
| 76 | §Monthly Knowledge-Promotion Consolidation Workflow | L709 | Explicitly Deferred | DF-23 | Monthly memory promotion consolidation deferred. |
| 77 | §Paused-Run Connection Recovery (`reconnect_required`) | L716 | REQ | REQ-217 | Verified reconnect resume. |
| 78 | §Mid-Run Access Revocation Policy, Re-Consent State Transitions & Retry Idempotency | L721 | REQ | REQ-217 | Revocation classification and reconnect. |
| 79 | §Temporal Payload Codec Encryption, Failure Converter & Codec Server Governance | L745 | REQ | REQ-210 | AES-GCM fail-closed codec and failure scrub. |
| 80 | §Pinned `catalogDigest` & Deterministic Capability References in Workflows | L761 | REQ | REQ-203, REQ-240 | Pinned capability/catalog references and run binding. |
| 81 | §External Change-Management & HITL Approval State-Machine Integration | L767 | REQ | REQ-215 | Approval lifecycle integration. |
| 82 | §Parallel Multi-Destination Category Fan-Out Activities | L772 | REQ | REQ-222, REQ-223 | Independent dispatch and deterministic compensation. |
| 83 | §Dual-Mode Message Queues (`steering` vs. `followUp`) & Source-Ordered Parallel Tool Execution | L777 | REQ | REQ-213, REQ-202 | Dual control modes and source-ordered results. |
| 84 | §Temporal Child-Workflow Sub-Agent Orchestration & Session Isolation | L783 | REQ | REQ-229 | Isolated child sessions. |
| 85 | §Mid-Batch Steering Interruption & Synthetic `toolResult` Pairing | L789 | REQ | REQ-213, REQ-224 | Synthetic pairing on skipped/cancelled calls. |
| 86 | §Transient Activity Retries vs. Non-Retryable `isError: true` Tool Results | L795 | REQ | REQ-219, REQ-220 | Separate infrastructure retries and domain tool errors. |
| 87 | §Temporal + Vercel AI SDK Dual-Layer Execution Split | L800 | REQ | REQ-201, REQ-202 | Temporal control and Activity reasoning split. |
| 88 | §Temporal Determinism Boundary for Memory Persistence | L805 | ADR | ADR-006 | Memory side effects remain in Activities. |
| 89 | §Temporal Dispatch for Asynchronous Memory Repair | L813 | ADR | ADR-006 | Memory repair is Temporal-backed Activity work; implementation owned 05. |
| 90 | §Executing MCP Capabilities via Temporal Activities | L821 | Out of Scope | OOS-03 | MCP consumption permanently excluded. |
| 91 | §Preventing Worker Process Hoarding via Activity-Scoped MCP Calls | L829 | Out of Scope | OOS-03 | MCP worker lifecycle excluded. |
| 92 | §Multi-MCP Tool Orchestration Across Temporal Activities | L836 | Out of Scope | OOS-03 | MCP orchestration excluded. |
| 93 | §Temporal Trace Correlation & Activity-Scoped Telemetry Flush | L844 | REQ | REQ-239 | Trace and activity flush contract. |
| 94 | §Temporal Bridge: Mapping Compiled Graph IR to Generic Workflows & Activities | L852 | REQ | REQ-201, REQ-203 | Graph IR dispatch and pinning. |
| 95 | §GenericAgentOrchestrator Temporal Workflow Execution Loop | L860 | REQ | REQ-201 | Generic interpreter lifecycle. |
| 96 | ↳ §1. Execution Lifecycle | L865 | REQ | REQ-201, REQ-203 | Pinned resolution and step activity. |
| 97 | §Temporal Worker Deployment Topologies: Dedicated Worker Pools Only | L871 | REQ | REQ-200, REQ-234 | Dedicated worker topology. |
| 98 | ↳ §1. Canonical Dedicated Worker Pool | L876 | REQ | REQ-200 | Dedicated pool. |
| 99 | ↳ §2. External Temporal Service & Local Development Parity | L880 | REQ | REQ-200 | External service and local parity. |
| 100 | ↳ §3. Shared Monorepo Package Structure & Worker Bootstrapping | L893 | ADR | ADR-020 | Composition split is governed by topology ADR. |
| 101 | §Decoupled Worker Interceptors: Context Propagation, Logging & OTel | L897 | REQ | REQ-239, REQ-240 | Identity/trace/lifecycle interceptors. |
| 102 | ↳ §1. Identity & Grant Reference Propagation | L902 | REQ | REQ-240 | Immutable run identity propagation. |
| 103 | ↳ §2. Backstage-Consistent Worker Logging | L907 | ADR | ADR-020 | Worker logging/OTel topology. |
| 104 | ↳ §3. Distributed Trace Stitching | L910 | REQ | REQ-239 | W3C/OTel stitching. |
| 105 | §Out-of-Process Activity Context Hydration & Serialization Boundary | L913 | REQ | REQ-210, REQ-240 | No live identity/secret hydration leaks. |
| 106 | ↳ §1. In-Memory DI vs. Out-of-Process Worker Boundary | L918 | REQ | REQ-200 | DI only in composition roots. |
| 107 | ↳ §2. `executeStepActivity` Hydration Lifecycle | L927 | REQ | REQ-201, REQ-240 | Activity hydration by run binding. |
| 108 | §Compiling `.addStep()` Safeguards into Temporal Execution Semantics | L933 | Duplicate | REQ-201 | Step safeguards execute as graph activities. |
| 109 | §Out-of-Band Stream Relay for `.addStreamingStep()` Activities | L942 | Duplicate | REQ-202, REQ-211 | Streaming side of the execution boundary. |
| 110 | §Temporal Replay Determinism for `.addChoice()` Routing | L950 | REQ | REQ-201 | Choice routing in workflow/reducer logic. |
| 111 | §Temporal `continueAsNew` Compaction for `.repeatUntil()` Loops | L958 | REQ | REQ-204, REQ-206 | Loop compaction and bounds. |
| 112 | §Deterministic Temporal Fan-Out / Fan-In for `.addParallelForEach()` | L967 | REQ | REQ-201, REQ-229 | Parallel fan-out/fan-in. |
| 113 | §Deterministic Replay & Isolation for `.addHypothesisFork()` | L976 | Duplicate | REQ-201, REQ-222 | Fork activities and isolated merge. |
| 114 | §Temporal Signal Suspension & Activity Execution for `.requireApproval()` | L982 | REQ | REQ-215 | Approval node suspension. |
| 115 | §Temporal `condition()` Timeout Semantics & Signal Correlation for `.waitForSignal()` | L989 | REQ | REQ-216, REQ-218 | Timed signal waits and correlation. |
| 116 | §Deterministic Checkpoint Hashing & Search Attribute Indexing | L996 | REQ | REQ-208, REQ-209 | Checkpoint and visibility indexing. |
| 117 | §Temporal Retry & Determinism Guardrails for `.extend()` Middleware | L1005 | ADR | ADR-019, ADR-014 | Middleware execution is Activity-scoped and retry governed. |
| 118 | §Durable Spend Ledger & Saga Unwind on `BudgetExhaustionException` | L1011 | REQ | REQ-231, REQ-223 | Budget stop and compensation. |
| 119 | §Temporal History Hygiene & WORM Archival Export for `.configureCompliance()` | L1021 | ADR | ADR-006, ADR-008 | Sensitive payload and deferred WORM posture. |
| 120 | §Temporal Queue Throttling & Distributed Rate-Bucket Heartbeating | L1027 | REQ | REQ-232 | Queue pacing and heartbeat throttle waits. |
| 121 | §Temporal `continueAsNew` Compaction Mechanics for `.configureStorage()` | L1036 | REQ | REQ-204 | Storage compaction. |
| 122 | §Temporal Versioning (`patched` / `getVersion`) & State Upgrade Mechanics | L1044 | REQ | REQ-205 | Workflow/state version mechanics. |
| 123 | §Activity-Scoped Execution of `.addInterceptor()` Lifecycle Hooks | L1053 | ADR | ADR-019 | Superseded API; `.extend()` Activity execution governs. |
| 124 | §Temporal `RetryPolicy` Compilation & Fast-Fail Circuit Breaking | L1059 | REQ | REQ-219, REQ-220 | Retry policy compilation. |
| 125 | §Activity-Backed Terminal Outcome Execution & Visibility Indexing | L1067 | REQ | REQ-209 | Terminal side effects and indexing. |
| 126 | §Blueprint Split Across Control Plane & Temporal Workers (`graphIR` vs. `handlers`) | L1073 | REQ | REQ-200, REQ-203 | Build split and pinned handlers. |
| 127 | §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()` | L1081 | ADR | ADR-021 | Credential minting remains in broker/Activity boundary. |
| 128 | §Temporal Determinism & History Size Protection for `ctx.cache.get()` | L1089 | REQ | REQ-201 | Cache reads in Activities with compact deltas. |
| 129 | §Temporal Activity Side-Effect & Retry Semantics for `ctx.cache.set()` | L1095 | REQ | REQ-222 | Idempotent Activity cache writes. |
| 130 | §Temporal Activity Isolation & History Hygiene for `ctx.catalog.*` | L1101 | REQ | REQ-201 | Catalog I/O in Activities. |
| 131 | §Temporal Replay Determinism for `ctx.discovery.getBaseUrl()` | L1106 | REQ | REQ-201 | Discovery resolves in Activity and replay consumes delta. |
| 132 | §Preventing Poison-Pill Pod Eviction Storms on `flagLivenessFailure()` | L1111 | REQ | REQ-233 | Quarantine and bounded drain. |
| 133 | §Worker Graceful Shutdown & Cancellation Signal Wiring for `ctx.lifecycle` | L1120 | REQ | REQ-233 | Worker shutdown semantics. |
| 134 | §Temporal Replay & Activity-Retry Idempotency for `ctx.notifications.send()` | L1126 | REQ | REQ-222 | Notification retry key. |
| 135 | §Split-Execution & Workflow Suspension for `ctx.notifications.requestAction()` | L1132 | REQ | REQ-215 | Inbox action suspension. |
| 136 | §Temporal Replay Safety & Fail-Closed Evaluation for `ctx.permissions.authorize()` | L1140 | REQ | REQ-220, REQ-240 | Activity policy recheck and fail closed. |
| 137 | §Propagating `ownerPluginId` Across the Temporal Execution Envelope | L1146 | REQ | REQ-240 | Immutable owner metadata. |
| 138 | §Temporal Schedules Backing for `ctx.scheduler.scheduleTask()` | L1152 | REQ | REQ-225 | Scheduler bridge uses Temporal. |
| 139 | §Temporal Replay Determinism & Payload Bounds for `ctx.search.query()` | L1158 | REQ | REQ-201, REQ-211 | Search I/O and bounded results. |
| 140 | §Temporal Replay Determinism & Byte-Size Limits for `ctx.urlReader.readUrl()` | L1166 | REQ | REQ-211 | URL payload offloading. |
| 141 | §Activity-Scoped Profile Resolution & Zero-JWT History Rules for `ctx.userInfo` | L1172 | REQ | REQ-210, REQ-240 | Verified profile and zero-JWT history. |
| 142 | §Single Generic Workflow Interpreter & Discrete Activity Decomposition | L1178 | REQ | REQ-201, REQ-202 | Generic interpreter. |
| 143 | §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L1189 | Duplicate | REQ-201, REQ-222 | Prototype reconciliation captured by engine requirements. |
| 144 | §Generic Graph Workflow, Activity Interceptors & Isolated Worker Sandboxes | L1192 | REQ | REQ-200, REQ-201 | Repeats dedicated worker/interpreter architecture. |
| 145 | §Graph Node Execution Primitives (`step`, `choice`, `checkpoint`, `approval`) | L1201 | REQ | REQ-201, REQ-208, REQ-215 | Canonical node types. |
| 146 | §Bounded Iteration (`.repeatUntil()`) & Temporal History Protection | L1211 | REQ | REQ-206 | Bounded loop guard. |
| 147 | §Master Deterministic Workflow Loop (`genericAgenticGraphWorkflow`) | L1217 | REQ | REQ-201, REQ-204 | Master loop and compaction. |
| 148 | §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L1227 | Duplicate | REQ-209, REQ-210, REQ-219 | Prototype hardening reconciled. |
| 149 | §Pre-Serialization State Scrubber (`deepSanitizeStateDelta`) | L1237 | REQ | REQ-212 | State scrub. |
| 150 | §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L1245 | Duplicate | REQ-212 | Custom JSON and cycle handling. |
| 151 | §Idempotent FinOps Ledger Activity Execution | L1250 | REQ | REQ-230, REQ-231 | Idempotent reserve/settle logical identity. |
| 152 | §Virtual Time Advancement & Workflow Replay Testing | L1257 | REQ | REQ-205 | Replay/time-skipping tests. |
| 153 | §Headless Worker Deployment Topology & Version-Isolated Task Queues | L1262 | REQ | REQ-200, REQ-234 | Legacy-vs-dedicated topology. |
| 154 | §Durable Handoff State Transitions & Approval-Gated Agent Switching | L1273 | REQ | REQ-215 | Handoff approval checkpoint. |
| 155 | §Bounded Subagent Execution & Temporal Payload Size Protection | L1278 | REQ | REQ-229, REQ-211 | Bounded child and claim-check payloads. |
| 156 | §Deterministic Replay Compatibility for Per-Turn State Refreshes | L1283 | REQ | REQ-201 | State refresh Activity only. |
| 157 | §Stop-Hook Re-Entry & Bounded Repair Loop in Temporal Execution | L1288 | REQ | REQ-206, REQ-237 | Bounded repair loop. |
| 158 | §Ephemeral Activity Sandboxes & Trigger Provenance Propagation | L1293 | Out of Scope | OOS-09, OOS-11 | Platform browser/microVM sandboxes excluded. |
| 159 | §Two-Tier Mutations & Reversible Saga Checkpoints (`CheckpointStore`) | L1299 | REQ | REQ-208, REQ-223 | Retired rewind semantics; explicit staged mutation/compensation. |
| 160 | §Durable Session Ownership & Mid-Run Steering Signals | L1312 | REQ | REQ-213 | Client-independent durability. |
| 161 | §Distributed Trace Context Propagation Across Temporal Boundaries | L1317 | REQ | REQ-239 | Trace propagation. |
| 162 | §Delayed Outcome & Survival Reconciliation Checks | L1322 | REQ | REQ-222 | Post-completion external reconciliation. |
| 163 | §Rate-Limit Velocity vs. Quota Exhaustion Error Classification | L1327 | REQ | REQ-219, REQ-220 | Canonical throttling/quota disposition. |
| 164 | §Poison-Pill Protection Against `context_length_exceeded` Activity Retries | L1339 | REQ | REQ-219, REQ-220 | Irreducible context limit is non-retryable. |
| 165 | §Mid-Turn Interactive Clarification Pause & Temporal Signal Resumption (`ask_questions`) | L1344 | REQ | REQ-216 | Clarification CAS and timeout. |
| 166 | §Capability Pack Revision Pinning Across Long-Running Workflows | L1360 | REQ | REQ-203 | Pack revision pinned per run. |
| 167 | §Temporal-Backed Workflow Checklist Durability | L1365 | REQ | REQ-204, REQ-208 | Checklist/progress carries across compaction. |
| 168 | §Automatic Temporal Suspension on `DESTRUCTIVE_MUTATION` Capabilities | L1370 | REQ | REQ-215 | Effect-aware approval suspension. |
| 169 | §Incremental RAG Sync Temporal Activities & Backpressure Control | L1377 | Duplicate | REQ-201, REQ-232 | RAG activity and queue backpressure owned/consumed across 02/05. |
| 170 | §Cooperative Cancellation Propagation (`CancellationScope` -> `AbortSignal`) | L1382 | REQ | REQ-214 | End-to-end cancellation. |
| 171 | §Separating Recoverable LLM Tool-Call Errors from Temporal Activity Retries | L1395 | REQ | REQ-219, REQ-220 | Tool errors versus infrastructure retries. |
| 172 | §Temporal History & Thrashing Circuit Breaker | L1400 | ADR | ADR-014 | Cooling/backoff replaces distributed breakers; thrashing guard remains. |
| 173 | §Deterministic Ordering for Parallel Read Activities & Serialized Writes | L1405 | REQ | REQ-202, REQ-222 | Parallel reads and serialized writes. |
| 174 | §Deployment-Safe State Upcasting Across Temporal `ContinueAsNew` & Replays | L1410 | REQ | REQ-205, REQ-204 | Upcast and replay/compaction compatibility. |
| 175 | §Durable Sandbox Process Lifecycle, Handle Reconciliation & Log Governance | L1415 | Out of Scope | OOS-10, OOS-11 | Platform sandbox tier excluded; delegated runner boundary remains. |

