# RFC-002: Determinism Boundary, Retry Ownership, and Dependency Resilience

- **Status:** Accepted → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md)
- **RFC ID:** `RFC-002`
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing). BD-01 lists 01 and BD-10 lists 03 as their expected first passes. This RFC uses the cross-cutting block because a single failure contract spans five subsystems, and splitting it would risk contradictory retry rules.
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 07 NFRs/Security/Observability. 05 (store persistence) and 06 (error surfacing) consume the contracts but don't define them.
- **Related Candidates:** BD-01, BD-10, CF-03 (resolves). OWN-10 (defines only the retryability/disposition dimension; 07 keeps the `ErrorCode` names). Consumes CD-04, CD-05, CD-08, CD-14 and ADR-001 (required tenant scoping). Coordinates with BD-04 (worker topology) and BD-05 (identity and per-attempt authority). Feeds OWN-02 (budget ledger) through a settlement record but does not design the ledger. Constrains BD-07 (effect taxonomy) and BD-06 (run events) without deciding them.
- **Related Capability Map IDs:**
  - `3.1.PL-01` Core builder primitives
  - `3.1.PL-02` Deterministic code nodes as first-class primitives
  - `3.1.PL-07` Declarative guardrail configuration (`.configureResilience` only)` 
  - `3.2.PL-01` Generic graph interpreter workflow with per-node Activity decomposition
  - `3.2.PL-08` Replay-safe versioning (`patched` / `getVersion`) and state upcasting
  - `3.2.PL-09` Error taxonomy split between retryable Activity failures and non-retryable tool errors (`AuthenticationRequiredError`, `context_length_exceeded`)
  - `3.2.PL-10` Idempotency keys and saga compensation
  - `3.2.UR-02` Hybrid cloud / local routing and local-node heartbeat failover (SD-10 — resolved as a permanent non-goal by [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) / `OOS-07`; removed from this RFC's scope, no local retry/failover contract is needed)
  - `3.4.PL-07 `Write idempotency keys, with external-outcome reconciliation before retrying uncertain side effects (P4)
  - `3.7.PL-15` Deterministic test fixtures, byte-identical replay, boundary fault-injection standard, secret-leak assertions in harnesses, and driver contract tests (replay and fault-injection portions only)
- **Dependent REQ IDs:** REQ-001–REQ-002, REQ-029, REQ-034–REQ-037, REQ-039, REQ-106–REQ-115, REQ-122–REQ-123, REQ-126, REQ-130, REQ-135–REQ-137, REQ-201, REQ-205–REQ-206, REQ-213–REQ-214, REQ-216, REQ-219–REQ-222, REQ-227–REQ-228, REQ-230, REQ-234, REQ-238, REQ-300–REQ-301, REQ-303–REQ-305, REQ-308–REQ-311, REQ-313–REQ-317, REQ-321, REQ-324, REQ-329–REQ-330, REQ-332, REQ-407, REQ-428, REQ-529, REQ-601–REQ-602, REQ-615–REQ-616, REQ-621–REQ-622, REQ-631, REQ-633
- **Target ADR(s):** [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md)

## 1. Problem Statement & Constraints

### 1.1 Why decide this now

CD-04 already establishes that workflow code is deterministic orchestration and that all non-deterministic I/O runs in Activities. That rule is necessary but not sufficient. **Replay-safe does not mean exactly-once.** Temporal can execute an Activity more than once, and discovery proposes at least four retry layers that can multiply each other:

1. **In-call retries and failover inside executors:** `ModelExecutor` endpoint rotation and model failover (03 §Model-Agnostic Failover Router; 03 §Hierarchical Model Resolution); `hardening.maxRetries` / `retryBackoffMs` in `ModelExecutor` and `ToolExecutor` (07 §Lightweight Local Cooldowns; 03 §Local Per-Model Cooldowns; 04 §Local Failure-Count Cooldowns).
2. **Temporal Activity retries:** compiled from `.configureResilience` (01 §`.configureResilience`; 02 §Temporal `RetryPolicy` Compilation).
3. **Reasoning-loop retries:** the model sees an `isError: true` tool result and tries again (02 §Transient Activity Retries vs. Non-Retryable `isError: true`; 02 §Separating Recoverable LLM Tool-Call Errors).
4. **Workflow and operator retries:** repair loops, `onMaxRetriesExceeded` routes, saga compensation, and "Resume from Failed Step" (02 §Header-Aware Backoff, LIFO Saga Compensation; 02 §Bounded Outer Reconciliation Loop).

Each subsystem pass will write retry and error requirements. Without one contract, those passes will encode contradictions that discovery already contains:

| # | Contradiction in discovery | Where |
| :-- | :-- | :-- |
| C1 | Idempotency keys include `attempt` (defeats deduplication) vs. keys that are stable across retries | 02 §Asynchronous Dispatch, Replay Idempotency vs. 02 §Error Taxonomy, Idempotency Keys |
| C2 | Keys use Temporal `runId`, which changes on every `continueAsNew`. Keys also use provider `toolCallId`, which 03's transcript normalizer may rewrite. | 02 §Error Taxonomy; 02 §Step-Granular ReAct Loop; 03 §Model-Agnostic Failover Router (transcript sanitizer) |
| C3 | `CircuitBreakerOpenError` is a mandatory non-retryable error vs. cooldowns that represent a *temporary* dependency condition | 01 §`.configureResilience` (Mandatory Security Non-Retryables) vs. 03 §Endpoint Cooldown |
| C4 | Distributed Redis three-state breakers vs. a ban on distributed breakers in favor of local cooldowns (**CF-03**) | 04 §Distributed Capability Circuit Breakers; 03 §Model-Agnostic Failover Router vs. 07 §Lightweight Local Cooldowns |
| C5 | In-process retry and backoff (`hardening.*`) vs. "delegate `Retry-After` to Temporal's server-side timers, never sleep in-process" | 07 §Lightweight Local Cooldowns vs. 07 §Multi-Tenant Worker Protection Against Retry Storms; 02 §Rate-Limit Velocity vs. Quota Exhaustion |
| C6 | `401/403` is failover-eligible with multi-hour disablement vs. `401/403` is a non-retryable `FORBIDDEN` | 03 §Hierarchical Model Resolution vs. 02 §Rate-Limit Velocity vs. Quota Exhaustion |
| C7 | 24-hour idempotency store TTL vs. runs that suspend for days on approval or re-consent and then resume the same write | 04 §Per-Provider Rate-Limit Smoothing, 24h Idempotency Store vs. 02 §Mid-Run Access Revocation (`24h`–`7d` TTL) |
| C8 | `.addChoice` routers and `.repeatUntil` predicates are author closures. Discovery says they are "evaluated in `evaluateChoiceActivity` *or* recorded in history," and leaves placement open. | 02 §Temporal Replay Determinism for `.addChoice()` Routing; 01 §First-Class Deterministic Code Nodes |

### 1.2 Non-negotiable invariants (inputs, not decided here)

| Ref | Invariant |
| :-- | :-- |
| CD-04 | Workflow code is deterministic orchestration. All non-deterministic I/O runs in Activities. |
| CD-05 | Authoring compiles to a serializable Graph IR. Live functions are never serialized into the IR. |
| CD-08 | No raw secrets or live credentials in workflow state, history, checkpoints, or telemetry. This includes idempotency keys, ledger records, and failure messages. |
| CD-14 | Invalid configuration fails boot. |
| CD-07 | Authorization is fail-closed. A retry never bypasses a fresh authorization check. |
| 02 §Temporal Execution Authority (P3) | Temporal is the execution authority. SQL projections are rebuildable. |
| 02 §Temporal Production Safeguards (P4) | Every Activity has explicit timeouts, heartbeats where long-running, and explicit non-retryable classifications. Budgets settle against the logical run, and missing usage is `unknown`, never `0`. |

### 1.3 Scope

**In scope:**

1. What may execute in workflow (replay) code vs. Activities, including author closures (code nodes, choice routers, loop predicates, state upcasters).
2. Which layer owns each kind of retry, and the bound on total attempts.
3. A single failure **disposition** contract at the Activity boundary and its mapping to Temporal.
4. Operation identity (idempotency keys), the operation outcome ledger, and handling of uncertain external outcomes.
5. When saga compensation may run relative to classification and reconciliation.
6. Dependency health: cooldowns vs. breakers (CF-03), and how they interact with Temporal retries and model failover.
7. The settlement record that the budget ledger consumes.
8. The replay and fault-injection verification bar for this contract.

**Out of scope (consumed from other decisions):**

| Topic | Owner |
| :-- | :-- |
| `ErrorCode` names and HTTP/SSE mapping | OWN-10 (07 taxonomy); this RFC adds only the disposition dimension |
| Dedicated out-of-process worker topology (fixed by SD-02) and version-pinned task queues | BD-04 / RFC-200 |
| Per-attempt credential minting, revocation, re-consent | BD-05 |
| Effect and reversibility taxonomy and approval triggers | BD-07 / CF-09, OWN-04 |
| Budget reservation, spend ledger, and enforcement | OWN-02 (consumes §2.9) |
| Run event schema and attempt rendering | BD-06 |
| Store placement and retention of the operation ledger | BD-02, OWN-01 (this RFC states the required semantics only) |
| Distributed rate limiting and token buckets (`.configureThrottling`, `3.2.PL-16`) | Throttling and capacity requirements (02, 04). This RFC defines only how a throttle wait interacts with retries. |
| Redaction policy for failure text and ledger results | BD-09 |
| Loop and thrashing guards, budget "breakers", and the run kill switch | 03 / OWN-02 (see the terminology note in §2.8) |
| Extension middleware per-attempt behavior | RFC-001 (it consumes `isFinalAttempt` and this contract) |

## 2. Proposed Architecture & Shared Contracts

> Everything in this section was a **proposal** at drafting time; it is now **accepted** into [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md) (2026-12-03), with all Q1–Q15 resolutions recorded in §5.

### 2.1 Determinism boundary: what runs where (BD-01, `3.1.PL-01/02`, `3.2.PL-01`)

**Rule:** Workflow (replay) code runs **only platform-owned interpreter logic** over the pinned Graph IR. **No author closure executes in the workflow isolate.**

| Concern | Placement | Notes |
| :-- | :-- | :-- |
| Graph traversal, cursors, fan-out bookkeeping, signal/query handlers, timers, saga stack, attempt/step counters | Workflow | Platform code, versioned with `patched` / `getVersion` (§2.7) |
| Deterministic time and IDs | Workflow | Only `workflow`-provided clock and `uuid4()`. Never `Date.now()` / `Math.random()` outside the sandbox's deterministic replacements. |
| Operation keys and call ordinals (§2.5) | Workflow | Computed deterministically and passed **into** Activities, so they're recorded in history |
| Deterministic code nodes (`3.1.PL-02`) | Activity (local Activity eligible, see Q1) | Result delta recorded in history; replay never re-executes author code |
| `.addChoice` routers, `.repeatUntil` exit predicates | Activity (local Activity eligible) | Resolves C8. The chosen branch or predicate verdict is recorded, so replay follows the original path even if config or code changed. |
| State upcasters (`3.2.PL-08`) | Activity (local Activity eligible) | Must still be pure (01 §`.configureVersion`), but run outside the isolate so author code never enters the workflow bundle |
| Model calls, capability calls, memory, DB, cache, network | Activity | CD-04 |
| Execution middleware (RFC-001 Lane 1) | Inside the step Activity, per attempt | RFC-001 |

Consequences:

- **The workflow bundle contains no author code.** This matches the `graphIR` vs. `handlers` split (02 §Blueprint Split) and removes the need for author code to be replay-compatible across deployments. Which handler *revision* executes a new attempt is a routing question for BD-04 and `3.1.PL-05`. This RFC requires only that **all attempts of one Activity execute the same pinned handler revision** (§4).
- **The Graph IR is pinned at run start** (by value or by digest fetched through an Activity) and never re-read live during replay.
- **Cost:** Each router or predicate adds Activity round-trips and history events. Local Activities record a single marker and avoid a task-queue hop. Q1 (resolved, §5) makes Local Activities the default for code nodes, routers, and predicates up to a configurable `5s` ceiling.

### 2.2 Retry ownership layers

Each failure class has **exactly one** owning retry layer. Lower layers may *redirect* (fail over to a different target), but they may not *repeat* the same target after a delay.

| Layer | Owner | May do | May **not** do |
| :-- | :-- | :-- | :-- |
| **L0 In-call** | `ModelExecutor`, `CapabilityGateway` / `ToolExecutor` inside one Activity attempt | Skip cooling-down targets. Fail over to the next **compliance-eligible** endpoint or model. When `strictModelPin: true` is active on the run/workflow, L0 MUST forbid silent model downgrade on `429` or provider outage and fail closed with `NO_ELIGIBLE_MODEL` / `STRICT_MODEL_PIN_VIOLATION`; for unpinned runs, every fallback candidate MUST re-verify `(tenantId, dataClass)` egress policy (`RFC-004 §2.4.2`) immediately prior to dispatch. Run bounded context-shrink passes on `context_length_exceeded` (03 §Deterministic Emergency Truncation). | Sleep and retry the *same* target. Exceed the in-call candidate bound. Fail over across compliance boundaries. On a `strictModelPin: true` run, silently downgrade the pinned model on `429` or provider outage — fail closed (`NO_ELIGIBLE_MODEL` / `STRICT_MODEL_PIN_VIOLATION`) instead. |
| **L1 Activity retry** | Temporal `RetryPolicy` compiled from IR | Same-target retries with backoff and jitter. Honor upstream delay through `nextRetryDelay`. | Retry `terminal`, `tool_error`, `suspend`, or `reconcile` dispositions. Run without explicit `maximumAttempts` **and** `scheduleToCloseTimeout` bounds (Temporal's default Activity policy is unlimited). |
| **L2 Reasoning / workflow** | Reasoning loop (03), interpreter routes (02) | React to `tool_error` with a new model turn. Follow `onRetriesExhausted` routes. Run compensation. | Re-issue a write whose prior outcome is `unknown` without reconciliation (§2.6). |
| **L3 Human / operator** | 02 lifecycle and 06 surfaces | Resume a suspended run, reconcile an uncertain write, or resume from a failed step | Bypass reconciliation or authorization |

**Attempt bound:** The worst-case upstream calls for one step are `maximumAttempts × inCallCandidateLimit`. Both factors are explicit and bounded per deployment `[TBD: threshold]`. This resolves **C5**:

- `hardening.maxRetries` / `retryBackoffMs` stop meaning in-process sleep-and-retry loops.
- They become operator defaults for (a) the L1 policy and (b) cooldown thresholds (§2.8). See Q3.

**Throttle waits:**

- A **short, local pacing wait** (for example, a token-bucket lease) may block inside the Activity while heartbeating (02 §Temporal Queue Throttling).
- An **upstream `429` with `Retry-After`** is never slept on in-process. It becomes `retry_after` and releases the worker slot (07 §Multi-Tenant Worker Protection Against Retry Storms).
- The cutoff between the two cases is `[TBD: threshold]`.

### 2.3 Failure disposition contract (`3.2.PL-09`, OWN-10 retryability dimension)

Every failure is classified **once**, at the Activity boundary, into a `ClassifiedFailure`. Transport mappings (Temporal, SSE, HTTP) derive from it. No layer re-classifies a failure. **WB26 (additive):** failures are transported as a **versioned plain-data error envelope** (`{ version, brand, code, disposition, … }`) and classified by shape — never by `instanceof` alone, which is unreliable across V8 bundles or duplicate package copies. `Error.cause` chains are traversed with a strict depth bound (`MAX_CAUSE_DEPTH`) so a cyclic chain cannot spin deterministic workflow replay; only the bounded, deepest useful message is surfaced via `safeMessage`.

```typescript
/** What the platform should do next. Orthogonal to the ErrorCode name, which OWN-10 owns. */
export type FailureDisposition =
  | 'retry'        // Transient; the same target may succeed later (5xx, timeout, connection reset)
  | 'retry_after'  // Transient with an explicit delay (upstream Retry-After, dependency cooling down)
  | 'tool_error'   // Domain error the model can act on; returned as an isError tool result, not thrown
  | 'suspend'      // Needs principal/human action: re-consent, clarification, approval
  | 'reconcile'    // A side effect may have been applied; outcome must be resolved before any retry
  | 'terminal'     // Retrying cannot help: policy, RBAC, quota, budget, tenant isolation, irreducible context
  | 'cancelled';   // Caller or workflow cancellation; never retried, never failed over

/** Knowledge about the external side effect at the time of failure. */
export type EffectOutcome = 'not_applied' | 'applied' | 'unknown';

export interface ClassifiedFailure {
  readonly code: ErrorCode;                 // OWN-10 taxonomy
  readonly disposition: FailureDisposition;
  readonly outcome: EffectOutcome;          // 'not_applied' for reads and pre-dispatch failures
  readonly retryAfterMs?: number;           // only with 'retry_after'; clamped [TBD: threshold]
  readonly dependency?: DependencyRef;      // feeds cooldowns (§2.8); absent for principal-specific failures
  readonly safeMessage: string;             // redacted per BD-09; never raw upstream text or stack traces
}
```

**Temporal mapping (single table, owned here):**

| Disposition | Activity result | Temporal behavior |
| :-- | :-- | :-- |
| `retry` | Throws retryable `ApplicationFailure` (`type = code`) | L1 backoff |
| `retry_after` | Throws retryable `ApplicationFailure` with `nextRetryDelay` | L1, worker slot released |
| `tool_error` | **Completes** with `ToolResult { isError: true }` | No Temporal retry. The model decides (L2). |
| `suspend` | **Completes** with a typed suspension envelope (Q9) | Workflow waits on a signal with TTL |
| `reconcile` | **Completes** with `UncertainOutcome` after in-Activity reconciliation fails (§2.6) | No Temporal retry. The workflow applies the reconcile policy. |
| `terminal` | Throws `ApplicationFailure.nonRetryable` (`type = code`) | Step fails, and the `onRetriesExhausted` route or compensation runs |
| `cancelled` | `CancelledFailure` | Cancellation scope semantics |

**Classification rules:**

1. **Default disposition per `ErrorCode`.** OWN-10 publishes a static table. Subsystems map raw errors into codes and don't choose dispositions ad hoc.
2. **Unknown errors.** An unclassified error **before dispatch**, or on a read, is `retry` (bounded by L1). An unclassified error **after a write may have reached the provider** is `reconcile`, never `retry`. This is the only effect-aware override. **WB26 (additive):** an unclassified failure on any capability-bearing (mutating) step MUST NOT default to automatic retry — it is `reconcile` or `terminal` under this rule, never `retry`.
3. **Principal vs. platform credentials (resolves C6):**
   - `401/403` on a **platform-owned model credential profile** is a dependency failure. L0 rotates to another profile, and the profile enters cooldown.
   - `401/403` or revoked standing on a **principal's delegated grant** is `suspend` (re-consent) or `terminal` (revoked/offboarded), per BD-05. It never triggers failover or a cooldown, because it says nothing about dependency health.
4. **Context overflow.** Provider `400` prompt-too-long / `context_length_exceeded` is classified as a bounded in-process context shrink/truncation pass on the active model (03 §Context-Overflow Distinction): L0 MUST NOT switch models, MUST NOT mutate `compaction_summary` CAS mid-turn (03 §Manual & Automatic Context Compaction), and MUST NOT trip a provider cooldown. If the shrink is irreducible, the result is `terminal` (`CONTEXT_LIMIT_IRREDUCIBLE`).
5. **Velocity vs. quota.** Short-window `429` is `retry_after`. Billing, quota, or budget exhaustion is `terminal` (02 §Rate-Limit Velocity vs. Quota Exhaustion).
6. **Mandatory platform non-retryables.** Authors can add non-retryable codes but can't remove platform ones (RBAC denial, tenant isolation, budget exhaustion). Per C3, **dependency cooldown is not on this list** (§2.8).

### 2.4 Author-facing resilience configuration (`3.1.PL-07`, `.configureResilience` only)

```typescript
export interface StepRetryPolicy {
  maximumAttempts?: number;            // clamped to platform ceiling [TBD: threshold]
  initialIntervalMs?: number;
  backoffCoefficient?: number;
  maximumIntervalMs?: number;
  scheduleToCloseTimeoutMs?: number;   // required to be finite after clamping
  additionalNonRetryable?: readonly ErrorCode[]; // may only add, never remove platform codes
}

export interface WorkflowResilienceConfig {
  defaultRetry?: StepRetryPolicy;
  /** What the interpreter does once L1 is exhausted or a terminal failure occurs. */
  onRetriesExhausted?: 'fail' | 'compensate' | { readonly routeTo: string };
}
```

- Compiled into the Graph IR. Invalid or unclampable values fail `.compile()` (CD-14 spirit). **WB25 (additive):** `StepRetryPolicy` values derive only from the whole, frozen, boot-validated Activity profile (complete timeout suite + finite `maximumAttempts` + `nonRetryableErrorTypes`) shared via a single constant between worker setup (`Worker.create`) and the workflow sandbox; partial overrides, zero/sub-nanosecond durations, and unknown keys are rejected at worker boot.
- **The discovered `circuitBreakers` field is removed** from author config (Q12). Cooldown thresholds govern **shared** dependencies across all workflows on a worker, so they are operator/deployment configuration validated at boot. One workflow author can't loosen or tighten them for everyone else.
- Per-step overrides (`StepOptions.retryPolicy`) use the same `StepRetryPolicy` shape and clamping.

### 2.5 Operation identity (`3.2.PL-10`, `3.4.PL-07`; resolves C1, C2)

```typescript
export interface OperationRef {
  /** Stable logical identity. Identical across Activity attempts, worker crashes, replays,
   *  continueAsNew, approval pauses, and re-consent. Never contains secrets. */
  readonly operationKey: string;
  /** Hash of canonicalized, secret-free arguments. Detects key reuse with different args. */
  readonly argsFingerprint: string;
  /** Temporal attempt number. Telemetry and settlement only; never part of the key. */
  readonly attempt: number;
}
```

**Key derivation:** `operationKey = H(tenantId, logicalRunId, stepPath, callOrdinal, capabilityId)`

| Input | Why | Excluded alternative |
| :-- | :-- | :-- |
| `logicalRunId` | Stable for the whole logical run | Temporal `runId`, which changes on `continueAsNew` (C2) |
| `stepPath` | Node ID plus loop iteration, fan-out index, and child-workflow path (OWN-06) | Flat `stepIndex`, which is ambiguous across branches and loops |
| `callOrdinal` | Assigned by the workflow when recording the model's proposed calls | Provider `toolCallId`, which cross-provider normalization may rewrite (C2) |
| `capabilityId` | Separates fan-out destinations (02 §Parallel Multi-Destination Fan-Out) | — |
| *(not included)* `attempt` | — | Including it defeats deduplication (C1) |
| *(not included)* `argsHash` | Carried separately as `argsFingerprint` | Inside the key, a changed argument silently becomes a new operation instead of a detectable conflict |

- The workflow computes the key and passes it into the Activity. That way it's in history and identical on every attempt.
- If the same `operationKey` arrives with a different `argsFingerprint`, the result is `terminal` (`idempotency_conflict`). This also supports approvals: an approval binds to `(operationKey, argsFingerprint)`, so modified arguments require a new approval (OWN-04 / BD-07 decide the policy).
- Compensation operations derive their own keys (`stepPath` + `compensate` suffix), so they are idempotent as well.

### 2.6 Outcome ledger and uncertain external outcomes (`3.4.PL-07`, `3.2.PL-10`)

A provider idempotency key alone is insufficient: not every provider supports one, and a crash can happen after provider success but before Temporal records completion. Every **write-effect** capability declares how a repeat can be made safe:

```typescript
export type IdempotencyMode =
  | 'native-key'    // provider deduplicates on Idempotency-Key
  | 'lookup'        // platform can find a prior result by a deterministic marker (e.g., branch name, run trailer)
  | 'precondition'  // OCC / ETag / expected version makes a repeat fail safely
  | 'none';         // no safe repeat; an unknown outcome requires human reconciliation

export type ReconcileResult =
  | { readonly status: 'applied'; readonly result: CompactResult }
  | { readonly status: 'not_applied' }
  | { readonly status: 'unknown'; readonly reason: string };

export interface CapabilityIdempotencyProfile {
  readonly mode: IdempotencyMode;
  /** Required for 'lookup'; optional for others. Read-only; runs under the same principal. */
  reconcile?(op: OperationRef, args: unknown): Promise<ReconcileResult>;
}

export type OperationState = 'dispatching' | 'applied' | 'not_applied' | 'failed' | 'uncertain';

export interface OperationLedgerEntry {
  readonly tenantId: string;
  readonly operationKey: string;
  readonly argsFingerprint: string;
  readonly capabilityId: string;
  readonly state: OperationState;
  readonly result?: CompactResult | ArtifactRef; // secret-free, redacted (CD-08, BD-09)
  readonly lastAttempt: number;
  readonly expiresAt: string; // ≥ the run's maximum resume horizon (resolves C7): max suspension TTL + resume window, `7d` default per Q6 / ADR-014
}
```

**Write Activity protocol** (implemented once in the platform Activity wrapper, not per driver):

```mermaid
sequenceDiagram
  participant WF as Workflow (interpreter)
  participant ACT as Write Activity (attempt n)
  participant LED as Operation ledger
  participant CAP as CapabilityGateway / driver
  participant EXT as External system

  WF->>ACT: OperationRef{operationKey, argsFingerprint}, args
  ACT->>LED: read(operationKey)
  alt applied
    LED-->>ACT: recorded result
    ACT-->>WF: result (no dispatch)
  else dispatching (prior attempt died mid-call)
    ACT->>CAP: reconcile(op, args)
    CAP->>EXT: read-only lookup
    alt applied
      ACT->>LED: state=applied, result
      ACT-->>WF: result
    else not_applied
      Note over ACT: fall through to dispatch with the same key
    else unknown
      ACT->>LED: state=uncertain
      ACT-->>WF: UncertainOutcome (disposition=reconcile)
    end
  end
  ACT->>LED: state=dispatching (must succeed before dispatch)
  ACT->>CAP: invoke(args, Idempotency-Key=operationKey)
  CAP->>EXT: write
  EXT-->>CAP: response / failure
  ACT->>LED: applied | not_applied | failed (+ result)
  ACT-->>WF: result or ClassifiedFailure
```

- **Fail-closed intent recording.** If the ledger is unavailable, write Activities don't dispatch (`retry`). Reads are unaffected.
- **Workflow policy on `UncertainOutcome`.** The step **never** reports success. The proposal: the workflow suspends in `AWAITING_RECONCILIATION` for human or operator resolution (L3), and the model sees a structured "outcome uncertain" observation if the step is agentic. Whether reversible, low-effect writes may proceed differently depends on BD-07 (Q7).
- **Reads** need no ledger entry and retry under L1.
- **Model calls** have no external side effect and need no ledger deduplication. They are still at-least-once **billed**, so each attempt produces a settlement record (§2.9).
- **Provider key scope.** `operationKey` is forwarded as the provider idempotency key where `mode = 'native-key'`. Provider-side key retention may be shorter than the run's resume horizon. The ledger, not the provider, is the durable source of truth.

### 2.7 Compensation and versioning interactions

- **Compensation only after definitive outcomes.** A saga unwind (02 §LIFO Saga Compensation) may start only when every prior write in scope is `applied` or `not_applied`. `uncertain` writes block automatic compensation and escalate to L3, because compensating an operation that may not have happened (or skipping one that did) is unsafe.
- **Compensations follow the same protocol** (§2.6) under their own keys. The commit of each ledger/saga record runs in a non-cancellable scope (02 §Cooperative Cancellation, Non-Cancellable Atomic Commit Shield).
- **Interpreter versioning (`3.2.PL-08`).** Changes to platform interpreter logic use `patched` / `getVersion` markers. Because author code never runs in the workflow (§2.1), author handler changes don't need version markers. They need revision pinning (`3.1.PL-05`, BD-04).
- **Upcasting** runs as an Activity (§2.1). Its output is validated against the current state schema before the next step. Failure is `terminal` (`StateMigrationValidationError`).

### 2.8 Dependency health: local cooldowns, not distributed breakers (CF-03, BD-10, `3.3.UR-02`)

**Terminology:**

- **Cooldown:** a temporary, per-dependency "don't call this target right now" state driven by dependency failures.
- **Guard:** budget breakers, crash-loop spend breakers (07 §Per-Entity & Per-Team Token Budgets), and loop/thrashing breakers (02 §Temporal History & Thrashing Circuit Breaker). These are business limits, not dependency health, and this RFC doesn't govern them.

The term "circuit breaker" is dropped from platform contracts to avoid conflating the two.

```typescript
export interface DependencyRef {
  readonly kind: 'model-endpoint' | 'capability';
  readonly providerInstanceId: string;          // open string (CD-12)
  /** model-endpoint: `${modelRef}#${credentialProfileId}`; capability: capability namespace */
  readonly scope: string;
}

export type DependencyHealth =
  | { readonly state: 'available' }
  | { readonly state: 'cooling'; readonly remainingMs: number };

/** Port. Launch implementation is in-process per worker; see Option E1. */
export interface CooldownRegistry {
  check(dep: DependencyRef): DependencyHealth;
  record(dep: DependencyRef, result: 'success' | ClassifiedFailure): void;
}

export interface CooldownPolicy {          // operator configuration, validated at boot
  readonly failureThreshold: number;       // [TBD: threshold]
  readonly windowMs: number;               // [TBD: threshold]
  readonly baseCooldownMs: number;         // exponential with jitter [TBD: threshold]
  readonly maxCooldownMs: number;          // [TBD: threshold]
}
```

**Rules:**

1. **Only dependency failures count.** That means `retry` or `retry_after` failures with a `dependency`. Principal auth, validation, `tool_error`, context overflow, cancellation, and quota exhaustion never count.
2. **Upstream `Retry-After` is honored directly.** It puts the dependency into cooldown for at least that period and becomes the Activity's `nextRetryDelay`. The provider's own signal is the cross-worker coordination mechanism, so no shared platform state is needed to respect it.
3. **A cooling dependency is `retry_after`, not `terminal` (resolves C3).**
   - L0 first skips the dependency and fails over to the next compliance-eligible candidate.
   - If every candidate is cooling, the Activity fails `retry_after` with `nextRetryDelay = min(remainingMs)`.
   - Only exhausting L1 (`maximumAttempts` / `scheduleToCloseTimeout`) makes the step fail.
   - This prevents a minute-long provider blip from terminally failing every in-flight step.
4. **Recovery probing.** After cooldown expiry, each worker admits a **single** probe call per dependency before reopening fully, with jitter, to avoid a synchronized thundering herd.
5. **Failover never crosses compliance boundaries.** The candidate list is pre-filtered by tenant/data-class policy (03 §Auth Profile Rotation & Governed Model Fallbacks). An empty eligible list is `retry_after` while candidates are cooling, and `terminal` if none are configured.
6. **Keying.** Dependency health is keyed per provider endpoint and credential profile, not per tenant, because a provider outage is shared. Tenant-specific conditions (quota, grants) are classified as principal/tenant failures, not dependency health.
7. **Topology coupling (BD-04).** If write/async capabilities run on per-provider-instance task queues (02 §Per-Provider Task Queues), each provider's traffic concentrates on a smaller worker pool. That makes local cooldowns closer to shared ones without shared state. This RFC doesn't require per-provider queues, but the effectiveness of local cooldowns should be evaluated against the BD-04 outcome.

### 2.9 Settlement record consumed by the budget ledger (OWN-02 interface only)

The budget ledger (`3.2.PL-14`, `3.7.PL-09`) **consumes** one record per Activity attempt that may incur cost. This RFC defines only the identity and outcome fields that retries affect. Usage shape, pricing, reservation, and enforcement belong to OWN-02 (resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md), whose `reservationKey` = `stepId` + `logicalAttemptId` is the concrete form of the `operationKey` + `attempt` identity below).

```typescript
export interface AttemptSettlement {
  readonly operationKey: string;            // logical identity (§2.5); dedupes ledger writes per attempt
  readonly attempt: number;
  readonly subAttemptOrdinal: number;       // per dispatched upstream call (Q10); meters L0 in-call failover
  readonly dependency?: DependencyRef;      // which endpoint/model actually served the attempt (after failover)
  readonly usage: UsageReport | { readonly status: 'unknown'; readonly reason: string }; // never coerced to 0
  readonly effectOutcome: EffectOutcome | 'failed';
}
```

- **One record per attempt, keyed by `(operationKey, attempt)`.** Retries of the ledger write are idempotent, and each billed retry is counted exactly once. This is the property that 02 §Idempotent FinOps Ledger Activity Execution was after, now keyed on logical identity rather than Temporal `activityId`.
- In-call failover within one attempt produces one record per dispatched upstream call, keyed by `(operationKey, attempt, subAttemptOrdinal)` (resolved Q10 / [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md)), so L0 in-call failovers are metered accurately.

### 2.10 Verification bar (`3.7.PL-15`, replay and fault-injection portions)

| Check | Proposed mechanism |
| :-- | :-- |
| Replay compatibility | CI replays the immutable, synthetic/sanitized per-release Temporal Event History corpus (`Worker.runReplayHistories`, WB18) covering every in-flight orchestration path (`loops`, `child workflows`, `retries`, `approval expiry/races`, `compensation`, `cancellation`, `continueAsNew`, `patched()` branches) against the current interpreter bundle — published baselines never overwritten, no unredacted production histories committed. Any nondeterminism fails the build. |
| Byte-identical replay | Scripted model and fake drivers. Deterministic clock and ID seeds. State and event output compared against the baseline (determinism including uncached `maxCachedWorkflows: 0`), AND semantic outcome equivalence asserted. Forward-compatible worker rollout ordering enforced by `minCompatibleWorkerVersion`. |
| Crash after external success | Fault injection kills the attempt after `EXT` succeeds but before ledger `applied`. Asserts exactly one external write and the reconciled result. |
| Unknown outcome | `reconcile` returns `unknown`. Asserts no automatic re-dispatch, `AWAITING_RECONCILIATION`, and no success-shaped event. |
| Retry multiplication bound | Persistent `5xx` across all candidates. Asserts total upstream calls ≤ `maximumAttempts × inCallCandidateLimit`. |
| `Retry-After` | Asserts the worker slot is released (no in-process sleep beyond the pacing cutoff) and the honored delay. |
| Classification table | Table-driven test that each `ErrorCode` maps to its declared disposition and Temporal behavior. |
| Settlement | Retried billed attempts produce one record each. Missing usage is `unknown`. |
| Cancellation | No failover and no retry after cancellation. The ledger commit isn't torn. |

Time-skipping test environments (02 §Virtual Time Advancement) cover backoff, cooldown, and suspension TTLs.

## 3. Alternatives Considered & Trade-offs

### Decision A — Where author closures execute (C8)

#### Option A1: All author closures run in Activities; local Activities allowed for short pure code (Recommended)

- **Pros:**
  - Workflow bundle has no author code. Replay safety doesn't depend on author discipline or lint.
  - Handler changes don't need version markers.
  - Branch decisions and predicate verdicts are recorded facts.
  - Fits the `graphIR` / `handlers` split.
- **Cons / Risks:**
  - Extra latency and history events per router or predicate.
  - Local Activities hold the workflow task while running and are unsuitable for anything slow.

#### Option A2: Pure author functions execute in the workflow isolate

- **Pros:**
  - Lowest latency.
  - No extra history events.
- **Cons / Risks:**
  - Author code must ship in the workflow bundle.
  - Every author change to a router becomes a potential nondeterminism error for in-flight runs and needs `patched` markers.
  - Purity can only be checked by lint, which is not a guarantee.
  - Conflicts with the worker-portable handler split.

#### Option A3: Declarative expression language in the IR, evaluated by the interpreter

- **Pros:**
  - Fully deterministic and serializable.
  - No author code in the workflow.
  - Inspectable in the visualizer.
- **Cons / Risks:**
  - A new DSL to design, version, and document.
  - Less expressive than TypeScript.
  - Duplicates what typed closures already give authors.
  - Could be added later as an optimization over A1 without changing this contract.

### Decision B — Retry ownership

#### Option B1: Temporal owns same-target retries; in-call layer only redirects (Recommended)

- **Pros:**
  - Bounded, visible attempt counts.
  - Backoff survives worker restarts.
  - No worker slots burned sleeping.
  - Removes retry multiplication.
- **Cons / Risks:**
  - Reinterprets 07's `hardening.*` standard.
  - Failover logic stays inside the Activity, so it's visible in telemetry but not in history.

#### Option B2: Executors retry in-process (`hardening.*`), Temporal retries on top

- **Pros:**
  - Matches the 07 coding standard as written.
  - Fast retries for very short blips.
- **Cons / Risks:**
  - Multiplicative attempts (in-process × Temporal).
  - In-process backoff is lost on crash.
  - Sleeping holds worker slots and amplifies retry storms (07 §Multi-Tenant Worker Protection).

#### Option B3: Temporal owns everything, including failover (each candidate is a new Activity attempt or workflow decision)

- **Pros:**
  - Every failover is recorded in history and deterministic.
  - Simplest executors.
- **Cons / Risks:**
  - Failover latency includes task scheduling.
  - More history per turn.
  - Candidate selection logic moves into the workflow and needs cooldown state that workflow code can't read deterministically.
  - Loses intra-provider prompt-cache-friendly rotation.

### Decision C — Failure classification location

#### Option C1: Classify once at the Activity boundary into a disposition (Recommended)

- **Pros:**
  - One mapping to Temporal, SSE, and HTTP.
  - Testable as a table.
  - Prevents double classification.
- **Cons / Risks:**
  - Requires OWN-10 to publish a default disposition per code.
  - Requires the effect-aware override for unknown post-dispatch errors.

#### Option C2: Each subsystem throws its own error types; Temporal `nonRetryableErrorTypes` lists decide

- **Pros:**
  - Closest to discovery snippets.
- **Cons / Risks:**
  - Retryability is scattered across per-workflow lists.
  - Unknown errors default to unlimited Temporal retries.
  - Writes with uncertain outcomes are retried blindly.

### Decision D — Idempotency and uncertain outcomes

#### Option D1: Workflow-derived stable key + platform outcome ledger + declared idempotency mode + reconcile-before-retry (Recommended)

- **Pros:**
  - Covers providers with and without native keys.
  - Durable across multi-day pauses.
  - Uncertain outcomes become explicit instead of silent duplicates.
- **Cons / Risks:**
  - Adds a ledger store on the write path, which fails closed.
  - Drivers must implement `reconcile` for `lookup` mode.
  - Store placement and retention depend on BD-02.

#### Option D2: Provider idempotency keys only

- **Pros:**
  - No platform store.
- **Cons / Risks:**
  - Many providers have no key support or short key retention.
  - A crash after success with no key support duplicates the write.
  - No uncertain state.

#### Option D3: Short-TTL deduplication cache (24h Redis, as discovered)

- **Pros:**
  - Simple.
  - Fast.
- **Cons / Risks:**
  - Expires before multi-day approval and re-consent resumes (C7).
  - Cache eviction silently re-enables duplicates.
  - Redis-only persistence conflicts with Temporal-as-authority recovery.

### Decision E — Dependency health (CF-03)

#### Option E1: Local per-worker cooldowns behind a `CooldownRegistry` port, cooldown = `retry_after` (Recommended for launch)

- **Pros:**
  - No shared infrastructure on the hot path.
  - Consistent with 07's ban on distributed breaker state.
  - Upstream `Retry-After` and Temporal backoff already give cross-worker damping.
  - The port leaves room for a shared implementation later without a contract change.
- **Cons / Risks:**
  - Each worker discovers an outage independently, so up to `failureThreshold × workerCount` calls fail before the fleet backs off.
  - Effectiveness depends on BD-04 topology.

#### Option E2: Distributed three-state breakers in Redis/PostgreSQL (04 / 03 proposal)

- **Pros:**
  - Fleet-wide fast-fail after a single detection.
  - Consistent health view.
- **Cons / Risks:**
  - Adds a hot-path dependency whose own outage needs a fail-open/fail-closed policy.
  - Directly conflicts with 07's standard.
  - Tenant scoping and key design are non-trivial.
  - Paired with 01's "breaker open = non-retryable," it turns blips into terminal failures.

#### Option E3: Local cooldowns plus an advisory shared health hint (best-effort, fail-open to local)

- **Pros:**
  - Faster fleet convergence than E1.
  - Shared-store loss degrades to E1 rather than blocking calls.
- **Cons / Risks:**
  - Still adds infrastructure and a second code path.
  - Advisory semantics are easy to misread as authoritative.
  - Not needed unless E1 measurements show excessive wasted calls.
  - Candidate follow-up after launch, enabled through the E1 port.

## 4. Failure Modes, Security & Operational Impact

- **Replay determinism:**
  - Only platform interpreter code runs in the workflow. Author closures are recorded Activity results.
  - Keys and call ordinals are workflow-computed and recorded.
  - CI replay tests (§2.10) gate interpreter changes — per-release immutable synthetic/sanitized corpus (WB18), semantic outcome equivalence in addition to determinism (`maxCachedWorkflows: 0`), and `minCompatibleWorkerVersion` rollout ordering.
  - Risk: a retried Activity routed to a worker with a different handler revision. BD-04 must guarantee attempt-level revision pinning (version-pinned queues or worker versioning).
- **Crash windows:**
  - *Before ledger `dispatching`:* safe retry.
  - *After `dispatching`, before external call:* reconcile finds `not_applied` and dispatches with the same key.
  - *After external success, before `applied`:* reconcile finds `applied`, or the provider key deduplicates. If neither works, the outcome is `uncertain`.
  - *After `applied`, before Activity completion:* the next attempt returns the recorded result.
- **Uncertain outcomes are visible, never silent.** No success-shaped event or terminal status is emitted for an `uncertain` step. BD-06 must carry an "outcome uncertain" event and status, and 06 must surface reconciliation to an authorized operator.
- **Retry storms:**
  - Bounded `maximumAttempts` and finite `scheduleToCloseTimeout` are mandatory. **WB25 (additive):** these derive only from the complete, frozen, boot-validated Activity profile (full timeout suite) shared between `Worker.create` and the workflow sandbox; partial overrides, zero durations, and unknown keys fail boot.
  - `Retry-After` delays use Temporal timers, not in-process sleep.
  - Recovery probes are jittered single probes.
  - Quota and budget exhaustion are terminal.
- **Authorization and identity (BD-05):**
  - Each attempt re-mints credentials and re-checks standing and RBAC. A retry never reuses a token from history.
  - Reconciliation lookups run under the same principal and capability grant as the write.
  - Authorization loss between attempts is `suspend` or `terminal`, never `retry`.
- **Secrets and redaction (CD-08, BD-09):**
  - Operation keys are hashes of non-secret identifiers.
  - `argsFingerprint` hashes canonical, secret-free arguments (secret references, not values).
  - Ledger results are compact and redacted, or claim-checked to `ArtifactSink`.
  - `safeMessage` and the Temporal `FailureConverter` scrub upstream text and stack traces. **WB26 (additive):** the converter is `DefaultFailureConverter({ encodeCommonAttributes: true })` configured alongside the Payload Codec, and `run.error` SSE events strip raw stacks/secrets.
- **Compliance and ZDR:** Failover candidates are pre-filtered by data class and tenant policy. Exhausting compliant candidates never falls back to a non-compliant model.
- **Tenancy:** Ledger entries are tenant-scoped. Dependency cooldowns are not, because provider outages are global. Tenant-specific throttling is a classification, not a cooldown. Under [ADR-001](../adr/ADR-001-single-organization-tenancy.md), tenant-scoped keys and policy use the verified administrative boundary even when its value is `"default"`; tenant-supplied provider credentials remain scoped to `(tenantId, principalId)` and do not imply multi-organization hosting.
- **Budgets (OWN-02):** Every billed attempt settles exactly once. `unknown` usage is never `0`. Uncertain write outcomes leave related reservations pending until reconciled. The policy belongs to OWN-02.
- **Latency and history size:**
  - Activity-hosted routers and predicates add round-trips. Local Activities mitigate this (Q1).
  - Ledger reads and writes add two store calls per write attempt.
  - Long pacing waits heartbeat. Long `Retry-After` waits release the slot.
- **Observability (CD-09):**
  - Each attempt is a span with `attempt`, `disposition`, `code`, and dependency attributes.
  - Cooldown transitions and probe outcomes are metrics.
  - Uncertain outcomes and reconciliation results are audit events (OWN-05).
  - Telemetry never drives retry decisions.
- **Store outage:** If the operation ledger is unavailable, writes stop (`retry`) and reads continue. This is deliberate fail-closed behavior for side effects. Operators need alerting on sustained ledger unavailability.

## 5. Open Questions & Resolution Checklist

- [x] **Q1 — Local Activities (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Local Activities are the default for short, pure author closures (code nodes, `.addChoice` routers, `.repeatUntil` predicates, state upcasters) up to a configurable duration ceiling (**`5s` default**); longer operations promote to standard Activities.
- [x] **Q2 — Declarative IR expressions (A3) (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Explicitly **deferred** as **DF-18** (Option A3); launch uses author TypeScript closures running as Activities (Option A1). A declarative expression DSL can be added later as an optimization over A1 without changing this contract.
- [x] **Q3 — `hardening.*` reinterpretation (C5) (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — `hardening.maxRetries` / `retryBackoffMs` are redefined as operator defaults for the Temporal L1 retry policy and local cooldown thresholds (Option B1); in-process same-target sleep-retry loops are banned. 07's coding standard is amended accordingly (07 §Lightweight Local Cooldowns).
- [x] **Q4 — Cooldown disposition (C3) (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — a cooling-down dependency maps to `retry_after` (not `terminal`); `CircuitBreakerOpenError` is removed from the mandatory non-retryables in 01's `.configureResilience`.
- [x] **Q5 — CF-03 resolution (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved **Option E1** for launch — per-worker local cooldowns behind the `CooldownRegistry` port (`cooldown = retry_after`, keyed by provider endpoint & credential profile, never per-tenant). **Option E3** (best-effort advisory shared health hint) is deferred as a measured post-launch follow-up under **DF-18** (trigger: wasted-call-rate evidence `[TBD: threshold]`). Effectiveness evaluated against the BD-04 per-provider-queue outcome ([RFC-200](./RFC-200-control-plane-worker-topology.md)).
- [x] **Q6 — Ledger store and retention (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Resolved via [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) / [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) — `OperationLedgerEntry` persists in **PostgreSQL** alongside `RunStore` / `ArtifactSink` claim-checks (no dedicated store), with retention `>=` maximum suspension TTL + resume horizon (**`7d` default**, enforced by `3.5.PL-09` retention sweepers).
- [x] **Q7 — Uncertain-outcome policy (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — uncertain writes **always** suspend in `AWAITING_RECONCILIATION` for operator/workflow reconciliation (never assumed successful, never blindly retried), with reconciliation results audited per [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md) and [RFC-004](./RFC-004-shared-redaction-policy-and-boundary-enforcement.md). No per-effect-class model discretion at launch.
- [x] **Q8 — Operator "Resume from Failed Step" (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — resume reuses the original `operationKey` when the prior ledger state is `uncertain`, `dispatching`, or `not_applied`; a successor `retryGeneration` key is minted only when explicitly retrying a definitively `failed` / `not_applied` step with modified inputs.
- [x] **Q9 — Suspension signalling (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — Activities **complete** with a typed suspension envelope (keeping Temporal failure metrics clean) while workflows wait on signals with TTL ([RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md)).
- [x] **Q10 — Settlement granularity (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Aligned with [RFC-005](./RFC-005-budgets-and-finops-accounting.md) / [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) — emit one `AttemptSettlement` / `FinOpsLedgerEntry` per **dispatched upstream call**, keyed `(operationKey, attempt, subAttemptOrdinal)`, so L0 in-call failovers are metered accurately.
- [x] **Q11 — OWN-10 shape (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Aligned with **OWN-10** — Subsystem 07 owns the canonical `PlatformError` / `ErrorCode` taxonomy and the static default disposition table (`07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`), with the single post-dispatch `reconcile` override.
- [x] **Q12 — `.configureResilience` surface (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — `circuitBreakers` is removed from author-facing `.configureResilience` (cooldown thresholds live in operator `app-config.yaml` / typed `config.d.ts` `3.6.PL-11`), with platform clamping ceilings `[TBD: threshold]` on author `StepRetryPolicy` values.
- [x] **Q13 — Plain (non-agentic) steps (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Approved — non-agentic code steps receive a domain `tool_error` (`isError: true`) as a typed discriminated **result object** rather than a thrown Activity failure.
- [x] **Q14 — Child workflows (OWN-06) (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Aligned with [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md) — `stepPath` embeds the full parent delegation path so child-run `operationKey`s never collide with parent or sibling keys, and child cancellation enforces the same non-cancellable ledger commit & reconcile rules.
- [x] **Q15 — Revision pinning per attempt (resolved → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), 2026-12-03):** Aligned with [RFC-200](./RFC-200-control-plane-worker-topology.md) (BD-04) — version-pinned task queues / worker build-ID routing guarantees all attempts of an Activity run the same pinned handler revision.

## 6. Subsystem Responsibility & Target REQ Mapping

To be finalized once the RFC converges. All REQ IDs are `TBD` until the SUBSYSTEM passes assign them.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | Author-closure placement rules as compiled into the IR (code nodes, routers, predicates, upcasters); `.configureResilience` / `StepRetryPolicy` shape, clamping, and compile-time validation; `onRetriesExhausted` routing. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Interpreter-only workflow code; deterministic `OperationRef` derivation; disposition → Temporal mapping; L1 policy bounds; write Activity protocol and `AWAITING_RECONCILIATION`; compensation gating on definitive outcomes; interpreter versioning; per-attempt settlement emission; replay CI gate. | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | L0 rules inside `ModelExecutor`: redirect-only failover, compliance-filtered candidates, context-shrink bound, model-endpoint cooldown keys; presenting `tool_error` and "outcome uncertain" observations to the model. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | `CapabilityIdempotencyProfile` on write descriptors; `reconcile` implementations for `lookup` mode; forwarding `operationKey` as provider key; capability-namespace cooldown keys; raw upstream error → `ErrorCode` normalization. | `REQ-4xx` (TBD) |
| `07 nfrs-security-observability` | `FailureDisposition` contract and the per-`ErrorCode` default disposition table (with OWN-10); cooldown policy standard (replacing the `hardening.*` in-process retry rule); attempt/cooldown telemetry conventions; replay and fault-injection test standard (`3.7.PL-15` portions). | `REQ-0xx` (TBD) |
| `05 context-memory-and-rag` *(consumer)* | Operation ledger store contract and retention, per BD-02 placement. | `REQ-5xx` (TBD) |
| `06 backstage-control-plane` *(consumer)* | Surfacing uncertain outcomes and reconciliation actions to authorized operators; HTTP/SSE mapping from the disposition table. | `REQ-6xx` (TBD) |

**Capability-map responsibilities:**

| ID | This RFC | Relies on |
| :-- | :-- | :-- |
| `3.1.PL-01` | **Constrains**: router and predicate evaluation placement for `.addChoice` / `.repeatUntil` | Primitive set and topology validation (01) |
| `3.1.PL-02` | **Owns**: code-node execution placement | — |
| `3.1.PL-07` | **Owns** `.configureResilience` semantics only | FinOps (OWN-02), throttling, storage, compliance configs owned elsewhere |
| `3.2.PL-01` | **Owns** the determinism boundary of the interpreter | Worker topology (BD-04) |
| `3.2.PL-08` | **Constrains**: interpreter-only version markers; upcasting runs in Activities | `.configureVersion` scope (SD-15 resolved / ADR-017) |
| `3.2.PL-09` | **Owns** the disposition contract and Temporal mapping | `ErrorCode` names (OWN-10) |
| `3.2.PL-10` | **Owns** key derivation and compensation gating | Compensation descriptor shape (`3.4.PL-06`) |
| `3.3.UR-02` | **Owns** the CF-03 resolution proposal | Topology (BD-04) for effectiveness |
| `3.4.PL-07` | **Owns** the ledger protocol and idempotency modes | Ledger store (BD-02), effect taxonomy (BD-07) |
| `3.7.PL-15` | **Owns** the replay and fault-injection checks for this contract | Secret-leak assertions and driver contract tests owned elsewhere |

**Contracts consumed, not defined:**

- BD-04: handler revision pinning per attempt; per-provider task queues
- BD-05: per-attempt credential minting; re-consent vs. revocation classification inputs
- BD-06: "outcome uncertain" and attempt events
- BD-07: effect and reversibility classes that select which writes require a ledger and which uncertain-outcome policy applies
- BD-02 / OWN-01: ledger store placement and retention
- BD-09: redaction of `safeMessage` and ledger results
- OWN-02: usage shape, reservation, and enforcement (consumes `AttemptSettlement`)
- OWN-10: `ErrorCode` names and transport mapping
- ADR-001: single-organization tenancy, required administrative-boundary keys, and `(tenantId, principalId)` credential scoping

## 7. Sources

- `docs/discovery/01-workflow-authoring-sdk.md` — §First-Class Deterministic Code Nodes; §`.configureThrottling(config)`; §`.configureVersion(config)`; §`.configureResilience(config)` — Declarative Retry Policies & Circuit Breakers
- `docs/discovery/02-durable-execution-engine.md` — §Asynchronous Dispatch, Replay Idempotency & Event-Driven Triggers; §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2); §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3); §Temporal Production Safeguards, History Growth & Logical Budget Settlement (P4); §Standalone Temporal Worker Microservice & Determinism Boundary; §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads; §Error Taxonomy, Idempotency Keys & Saga Compensation; §Step-Granular ReAct Loop, Determinism Boundary & Crash Recovery; §Non-Retryable `AuthenticationRequiredError` & Auth-Wall Suspension; §Header-Aware Backoff, LIFO Saga Compensation & Partial-Success State Ledger; §Mid-Run Access Revocation Policy, Re-Consent State Transitions & Retry Idempotency; §Parallel Multi-Destination Category Fan-Out Activities; §Transient Activity Retries vs. Non-Retryable `isError: true` Tool Results; §Temporal Replay Determinism for `.addChoice()` Routing; §Temporal Retry & Determinism Guardrails for `.extend()` Middleware; §Temporal Queue Throttling & Distributed Rate-Bucket Heartbeating; §Temporal Versioning (`patched` / `getVersion`) & State Upgrade Mechanics; §Temporal `RetryPolicy` Compilation & Fast-Fail Circuit Breaking; §Blueprint Split Across Control Plane & Temporal Workers; §Idempotent FinOps Ledger Activity Execution; §Virtual Time Advancement & Workflow Replay Testing; §Cooperative Cancellation Propagation; §Rate-Limit Velocity vs. Quota Exhaustion Error Classification; §Poison-Pill Protection Against `context_length_exceeded` Activity Retries; §Separating Recoverable LLM Tool-Call Errors from Temporal Activity Retries; §Temporal History & Thrashing Circuit Breaker
- `docs/discovery/03-agent-reasoning-runtime.md` — §Local Per-Model Cooldowns in `ModelExecutor`; §`ModelExecutor` Fault-Injection Seams; §Model Endpoint Cooldown Rotation & Structured Replanning Observations; §Model-Agnostic Failover Router, Redis Circuit Breakers & Transcript Normalization; §Hierarchical Model Resolution, Cross-Provider Context Handoff & Cluster Cooldowns; §Agent Loop Lifecycle Hooks, Pre-Compaction Memory Flush & Model Fallback Resilience; §`ModelExecutor` Throttling Failover vs. Terminal Quota Fast-Fail; §Deterministic Emergency Truncation Fallback
- `docs/discovery/04-tool-and-capability-registry.md` — §Idempotency Key Contract for Write Tools; §Hard Blocker Signals on Missing Capabilities; §Local Failure-Count Cooldowns in `ToolExecutor`; §`ToolExecutor` Fault-Injection Seams; §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4); §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; §Per-Provider Rate-Limit Smoothing, 24h Idempotency Store & Compensation Contracts; §Per-Invocation Standing Verification & Orthogonal Write Idempotency; §Distributed Capability Circuit Breakers in `CapabilityGateway`; §Two-Phase Mutating `CapabilityDescriptor` Contracts; §`CapabilityGateway` Upstream Rate-Limit Normalization & Proactive Throttling
- `docs/discovery/06-backstage-control-plane.md` — §Normalized `ErrorCode` Mapping for Quota vs. Throttling Failures (consumer boundary only)
- `docs/discovery/07-nfrs-security-observability.md` — §Canonical `ErrorCode` Taxonomy Standard; §Client-Facing Error Sanitization Standard; §Lightweight Local Cooldowns Over Distributed Circuit Breakers; §Deterministic Test Fixtures & Byte-Identical Replay Verification; §Lightweight Boundary Fault-Injection Testing Standard; §Per-Entity & Per-Team Token Budgets and Crash-Loop Circuit Breakers (guard terminology only); §Multi-Tenant Worker Protection Against Retry Storms
- `docs/incoming/ANALYSIS_ANYTHING_LLM.md` — "outcome uncertain" terminal state and reconcile-before-retry for potentially committed writes (corroborating source only)
- `docs/requirements/RELEASE-SCOPE.md` — §2 (CD-04, CD-05, CD-07, CD-08, CD-12, CD-14); `3.1.PL-01`, `3.1.PL-02`, `3.1.PL-07`, `3.2.PL-01`, `3.2.PL-08`, `3.2.PL-09`, `3.2.PL-10`, `3.3.UR-02`, `3.4.PL-07`, `3.7.PL-15`; §6 CF-03; §7 BD-01, BD-04, BD-05, BD-07, BD-10; §8 OWN-02, OWN-10
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — §1.3 (defers retry and idempotency to BD-01); §4 (per-attempt middleware)

## Chat Notes

**What drove the design:** discovery contradicts itself in eight places (listed as C1–C8 in §1.1). The ones that most affect the failure contract:

- Some idempotency keys include the attempt number, which defeats deduplication.
- Some keys use Temporal's `runId`, which changes on `continueAsNew`.
- A circuit-breaker-open error is a mandatory non-retryable, so a short provider blip would permanently fail every in-flight step.
- Executors retry in-process while Temporal also retries, so attempts multiply.
- The idempotency store keeps keys for 24 hours, but runs can wait up to 7 days for approval or re-consent before resuming the same write.

**Recommended options (proposals, not approved decisions):**

| Decision                          | Recommendation                                               | Main trade-off                                               |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| A. Where author code runs         | Only platform interpreter code runs in workflow (replay) code. Code nodes, routers, loop predicates and state upcasters run as Activities, possibly local Activities. | Safe to replay without version markers, but adds latency and history events. |
| B. Who retries                    | Temporal owns all retries of the same target. Inside one attempt, executors may only fail over to a different target. Total upstream calls per step are bounded by attempts × failover candidates. | Requires reinterpreting 07's `hardening.*` coding standard.  |
| C. Error classification           | Each failure is classified once at the Activity boundary into one of seven dispositions, with a single mapping to Temporal behaviour. | OWN-10 must publish a default disposition for each `ErrorCode`. |
| D. Idempotency                    | The workflow computes a stable key and passes it into the Activity. A platform outcome ledger and a declared idempotency mode on each write capability mean the platform checks the external outcome before retrying. An unknown outcome suspends the run for reconciliation rather than retrying. | Adds a store on the write path that blocks writes when it's unavailable; its placement depends on BD-02. |
| E. CF-03 (breakers vs. cooldowns) | Each worker keeps its own cooldowns behind a port, and a cooling dependency means "retry after a delay". A shared health hint is a possible follow-up if measurements justify it. | Each worker discovers an outage on its own until it backs off. |

**Contract handed to the budget ledger:** an `AttemptSettlement` record keyed by `(operationKey, attempt)`, with missing usage recorded as `unknown`. The ledger design itself stays with OWN-02.

**Decisions that needed sign-off (full list Q1–Q15 in §5 — all resolved 2026-12-03 → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md)):**

- **Q3 / Q4:** amending the 07 `hardening.*` standard, and removing the breaker-open error from 01's mandatory non-retryables.
- **Q5:** resolving CF-03 with local cooldowns for launch.
- **Q7:** what happens to an uncertain write. I propose always suspending for reconciliation; the alternative is a policy per effect class, which depends on BD-07.
- **Q12:** removing `circuitBreakers` from author-level `.configureResilience`, since cooldowns affect every workflow sharing a dependency and belong in operator config.
- **For BD-04 and BD-05:**
  - Q15: every attempt of an Activity must run the same handler revision.
  - Whether per-provider task queues ship at launch, which determines how well local cooldowns work.
  - Re-consent vs. revocation inputs for classifying auth failures.

**Dependent requirements:** all REQ IDs are `TBD`. §6 assigns the expected requirements to subsystems 01, 02, 03, 04 and 07, with 05 and 06 as consumers. Numeric limits (attempt caps, cooldown windows, ledger retention) are marked `[TBD: threshold]`.
