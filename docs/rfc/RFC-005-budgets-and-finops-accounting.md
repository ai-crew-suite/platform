# RFC-005: Budgets and FinOps Accounting

- **Status:** Accepted → ADR-009
- **RFC ID:** `RFC-005`
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing). OWN-02 spans six subsystems; this RFC uses the cross-cutting block because the canonical ledger schema, `Money` math, `UNKNOWN` invariants, and budget rules are platform-wide guarantees owned by 07, and splitting them would risk contradictory accounting contracts.
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability. 04 (Tool & Capability Registry) consumes metered capability cost weights but does not define accounting contracts.
- **Related Candidates:** **OWN-02** (resolves); **OWN-06** (resolves the budget roll-up & child lifecycle portion; the authority/security portion was resolved by [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md)). Registers planning **Proposed RFC #8** from `docs/PLANNING.md` (grouping number, not an RFC ID). Adds **DF-14** (multi-currency FX rate-card conversion via the preserved `ExchangeRateProvider` seam). Consumes [RFC-002](./RFC-002-determinism-retries-and-resilience.md) §2.9 (`AttemptSettlement`; BD-01), [RFC-201](./RFC-201-identity-and-tenant-context.md) (BD-05), [ADR-001](../adr/ADR-001-single-organization-tenancy.md), and [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) (BD-02). Keeps **SD-20** (online evaluations) separate as a product scope decision.
- **Related Capability Map IDs:** `3.1.PL-07`; `3.2.PL-06`, `3.2.PL-14`; `3.3.PL-03`, `3.3.PL-04`; `3.6.PL-10`, `3.6.PL-11`; `3.7.PL-08`, `3.7.PL-09`.
- **Dependent REQ IDs:** REQ-001–REQ-002, REQ-005, REQ-028–REQ-033, REQ-101, REQ-118, REQ-120, REQ-130, REQ-229–REQ-231, REQ-237, REQ-300–REQ-302, REQ-309, REQ-311, REQ-314, REQ-317–REQ-318, REQ-321–REQ-322, REQ-327–REQ-328, REQ-330, REQ-332, REQ-507, REQ-519, REQ-604, REQ-615, REQ-625, REQ-630–REQ-631, REQ-636
- **Target ADR(s):** [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md)

## 1. Problem Statement & Constraints

OWN-02 flags a cross-subsystem accounting contract: budgets are declared in the authoring SDK (`.configureFinOps`, `3.1.PL-07`), enforced durably in Temporal (`3.2.PL-14`), metered in `ModelExecutor` (`3.3.PL-03`/`3.3.PL-04`), persisted in PostgreSQL (`FinOpsLedgerStore`), served by the control plane (`3.6.PL-10`/`3.6.PL-11`), and held to platform-wide invariants (`3.7.PL-08`/`3.7.PL-09`). Without a single normative contract, each subsystem invents its own money type, retry accounting, and missing-usage behavior — the duplication OWN-02 exists to prevent. OWN-06's remaining budget portion asks how child workflow spend is bounded and rolled up to the logical parent.

Concrete hazards recorded in discovery and analyses:

- **Float drift:** the prototype ledger accumulated `costUsd: number` / SQL `FLOAT`; IEEE-754 cannot represent decimal currency exactly and drifts across millions of micro-charges (07 §Immutable Multi-Tenant FinOps Accounting Ledger, reconciliation #2).
- **Double-billing on retry:** ledger Activities retried by Temporal re-inserted rows without idempotency keys (02 §Idempotent FinOps Ledger Activity Execution).
- **USD-only authoring sketches:** `WorkflowFinOpsConfig` hard-coded `amount: number; currency: 'USD'` (01 §.configureFinOps(config)).
- **Repricing conflict:** 07 §Query-Time Cost Computation proposes storing raw tokens and pricing at read time, which cannot drive execution-time budget enforcement or mid-stream cutoff and would mutate historical spend.
- **Silent-zero usage:** coercing missing provider usage to `0` lets unreporting endpoints bypass run budgets (AnythingLLM/Open WebUI analysis recommendations).

Non-negotiable invariants: decimal-safe money math; Temporal replay/retry never double-charges or resets spend; missing usage is explicit, never zero; historical ledger rows are immutable; tenant scoping follows ADR-001 / RFC-201; budget narrowing to children is monotonic per ADR-007.


## 2. Proposed Architecture & Shared Contracts

### 2.1 `Money` value object and the same-currency V1 rule (`3.3.PL-04`, ADR-009 Decisions 1–2)

```typescript
/** ISO 4217 alpha-3 currency code, e.g. 'USD', 'EUR'. Open string; validated, not enumerated. */
export type ISOCurrencyCode = string;

/**
 * Decimal-safe monetary amount in integer micro-units (10^-6 minor units).
 * 1 USD = 1_000_000 micros. `bigint` in process; `string` on the wire / in JSON
 * so values never pass through IEEE-754 `number`. All arithmetic is integer math.
 */
export interface Money {
  readonly amountMicros: bigint | string;
  readonly currency: ISOCurrencyCode;
}
```

- **No floats, ever.** `number`, SQL `FLOAT`/`DOUBLE`, and locale-formatted strings are prohibited for financial storage, accumulation, and comparison. PostgreSQL columns are `BIGINT` micros (or `NUMERIC`), per 07 §Immutable Multi-Tenant FinOps Accounting Ledger reconciliation #2.
- **Same-currency V1 enforcement.** A run's configured budget currency and every active model rate-card currency must match. Validation happens at backend startup (CD-14 fail-boot) and again at run preflight; mismatch fails with the stable error code **`FINOPS_CURRENCY_MISMATCH`**.
- **Deferred FX seam (DF-14).** Live multi-currency conversion is post-launch. The seam is preserved now so adding it requires no contract rewrite:

```typescript
/** DF-14 seam. Not wired at launch; V1 deployments never need an implementation. */
export interface ExchangeRateProvider {
  /** Micro-unit-denominated rate converting `from` into `to`, effective at `at`. */
  getRate(from: ISOCurrencyCode, to: ISOCurrencyCode, at: string /* ISO-8601 */): Promise<Money>;
}
```

- **Locale independence.** Budget currency is explicit configuration. User locale/language never implicitly overrides budget currency, and prompt/response language selection is a separate concern from currency accounting.

### 2.2 Rate cards and dual-mode pricing (`3.3.PL-04`, `3.7.PL-08`)

```typescript
export interface RateCardEntry {
  readonly modelRef: string;
  /** Price per 1M tokens, in `Money` micro-units. V1: all entries share `RateCard.currency`. */
  readonly inputTokenPricePerMillion: Money;
  readonly outputTokenPricePerMillion: Money;
  readonly cacheReadTokenPricePerMillion?: Money;
  readonly cacheWriteTokenPricePerMillion?: Money;
  readonly reasoningTokenPricePerMillion?: Money;
}

export interface RateCard {
  readonly rateCardId: string;
  /** Immutable, monotonically increasing version; snapshotted onto every ledger entry. */

### 2.3 Two-phase reservation & idempotent settlement (`3.2.PL-14`, OWN-02, BD-01)

Every dispatched LLM call passes through a deterministic two-phase protocol against `FinOpsLedgerStore`:

```typescript
/**
 * Deterministic reservation identity. `runId` is the LOGICAL run id (stable across
 * `continueAsNew`). `logicalAttemptId` increments only when an external provider
 * call is actually dispatched — failed local pre-checks never consume budget,
 * while every executed model attempt is accounted exactly once.
 */
export interface ReservationKey {
  readonly tenantId: string;
  readonly workflowId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly logicalAttemptId: number;
}

export type UsageStatus = 'REPORTED' | 'ESTIMATED' | 'UNKNOWN';

export interface SettledUsage {
  readonly status: UsageStatus;
  /** Null iff status is 'UNKNOWN' — never coerced to 0. */
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /**
   * Provider-aware cache/reasoning fields (additive refinement).
   * Null iff status is 'UNKNOWN' — never coerced to 0.
   * `cacheReadTokens`/`cacheCreationTokens` are the provider-reported
   * cache read/creation counts; `reasoningTokens` is the provider-reported
   * reasoning count when present; `totalTokens` is the provider-reported
   * total when present. Normalization uses the provider family (see §2.3a).
   */
  readonly cacheReadTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly totalTokens: number | null;
  readonly finishReason?: string;
}
```

1. **Reserve.** Before dispatching, `ModelExecutor` executes `reserve(reservationKey, maxEstimatedCost, maxTokens)`. The reservation decrements the run's available budget headroom and answers `allowed` or `denied` (`FINOPS_BUDGET_EXCEEDED`, non-retryable).
2. **Settle.** Upon completion, error, or mid-stream cutoff, `settle(reservationKey, settledUsage)` atomically (single transaction): (a) writes the immutable `FinOpsLedgerEntry`, and (b) releases the unconsumed reservation delta back to the run.
3. **Retry idempotency.** Temporal Activity retries reuse the same `reservationKey`. `reserve` on an already-reserved key returns the existing reservation; `settle` uses `ON CONFLICT (reservation_key) DO NOTHING` semantics, so retries never double-charge and never reset accumulated run spend. This is the concrete form of RFC-002 §2.9's `AttemptSettlement` contract (`operationKey` + `attempt` maps to `stepId` + `logicalAttemptId`). **Multiplicative logical-run budgeting (WB40, additive):** budgets account multiplicatively — every nested loop iteration, Activity attempt, provider retry/failover, parallel tool invocation, child workflow, compensation, and resumed run consumes against the **logical run** (`runId` stable across `continueAsNew`) via its own `ReservationKey`/`logicalAttemptId`; counters never reset on an Activity retry or `continueAsNew` rollover, so total logical-run spend is the sum across all multipliers, not any single segment.
4. **Parallel fan-out pre-reservation (normative, additive; `3.2.PL-06`):** before parallel child/model fan-out, the caller MUST atomically reserve bounded budget allocations keyed by `(runId, attemptId)` for every concurrent child/model call (via `FinOpsLedgerStore.reserveMany`, §2.5) — a single atomic PostgreSQL transaction that either reserves all allocations or denies the fan-out (`FINOPS_BUDGET_EXCEEDED`) — never dispatching parallel calls against unsynchronized headroom. Each parallel reservation settles against actual reported usage, including failed/cancelled calls; `UNKNOWN` usage is never collapsed into zero (§2.6).

### 2.3a Provider-aware cache/reasoning token normalization (normative, additive)

`ModelExecutor` MUST normalize provider-reported usage into `SettledUsage` / `FinOpsLedgerEntry` (`cacheReadTokens`, `cacheCreationTokens`, `reasoningTokens`, `totalTokens`) by provider family before pricing:

- **Cache-subset providers (Anthropic, OpenAI, Google):** `inputTokens` already includes cached tokens. Compute uncached `inputOnlyTokens = inputTokens - cacheReadTokens - cacheCreationTokens` (treating absent cache counts as `0`) so cache tokens are never double-counted in input pricing; `cacheReadTokens`/`cacheCreationTokens` are priced separately via `cacheReadTokenPricePerMillion` / `cacheWriteTokenPricePerMillion` (§2.2).
- **Cache-additive providers (AWS Bedrock):** cache tokens sit **outside** `inputTokens`. Keep `cacheReadTokens`/`cacheCreationTokens` additive — never subtract them from `inputTokens` and never add them into it.
- **Reasoning reconciliation:** when `reasoningTokens` is omitted but `totalTokens > inputTokens + outputTokens + cacheAdjustment` (where `cacheAdjustment` is `cacheReadTokens + cacheCreationTokens` for cache-subset providers and `0` for cache-additive providers), recover the omitted reasoning count as `totalTokens - inputTokens - outputTokens - cacheAdjustment`. Additive cache tokens MUST NOT be misclassified as reasoning (the `cacheAdjustment` term is applied first, on the correct family basis).
- All normalized fields are `null` iff `status` is `'UNKNOWN'` — never coerced to `0` (§2.6).

### 2.4 Immutable `FinOpsLedgerEntry` schema (owned by 07)

```typescript
export interface FinOpsLedgerEntry {
  readonly ledgerEntryId: string;
  readonly tenantId: string;               // ADR-001 / RFC-201 verified boundary
  readonly principalRef: string;           // never 'anonymous'
  readonly workflowId: string;
  readonly runId: string;                  // logical run (stable across continueAsNew)
  readonly rootRunId: string;              // hierarchy roll-up root
  readonly parentRunId: string | null;     // null for root runs
  readonly stepId: string;
  readonly logicalAttemptId: number;
  readonly reservationKey: string;         // serialized ReservationKey; UNIQUE dedupe
  readonly allocationType: 'llm_tokens' | 'capability_call' | 'embedding';
  readonly resourceTarget: string;         // modelRef or capabilityId
  readonly usageStatus: UsageStatus;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** Provider-aware normalized cache/reasoning fields (additive; §2.3a). Null iff usageStatus is 'UNKNOWN'. */
  readonly cacheReadTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly totalTokens: number | null;
  /** Null iff usageStatus is 'UNKNOWN'. Platform estimate; never the provider invoice. */
  readonly estimatedCost: Money | null;
  /** Execution-time pricing snapshot — historical rows never reprice. */
  readonly rateCardVersion: string;
  readonly unitRates: {
    readonly inputPerMillion: Money;
    readonly outputPerMillion: Money;
  } | null;
  readonly costCenterTags?: Readonly<Record<string, string>>;
  readonly recordedAt: string;             // ISO-8601
}
```

Persistence guarantees (subsystem 05): append-only `agent_finops_ledger` in the plugin PostgreSQL database, `BEFORE UPDATE OR DELETE` trigger raising an exception, `UPDATE`/`DELETE` revoked from the application role, `UNIQUE (reservation_key)`, Row-Level Security on `tenant_id`, indexes on `(tenant_id, recorded_at)` and `(tenant_id, run_id)`, and separation from `RunStore` projections (RFC-501) — the ledger is financial record, not a run-state column. **Ledger row completeness (WB40, additive):** a `FinOpsLedgerEntry` row is recorded for every accounted operation class — zero-cost, unknown-cost (`usageStatus: 'UNKNOWN'`, `estimatedCost: null`, §2.6), failed, duplicate (idempotent no-op settlement, `already_settled`), and late-completing — never dropped and never coalesced away, so the logical-run total can be recomputed from rows alone. The ledger is durable across both `RunStore` and `SessionStore` retention/deletion: deleting or expiring a session/conversation MUST NEVER delete, mutate, or retroactively alter historical FinOps token/cost totals, including detached subagent runs (`rootRunId`) and failed/aborted compaction attempts.

  readonly rateCardVersion: string;
  readonly currency: ISOCurrencyCode;
  readonly effectiveFrom: string; // ISO-8601
  readonly entries: readonly RateCardEntry[];
}
```

- **Execution-time metering (authoritative).** `ModelExecutor` prices usage against the active rate card during execution to drive budget gates and mid-stream cutoffs, and snapshots `rateCardVersion` + unit rates onto each immutable `FinOpsLedgerEntry`. Historical spend never mutates retroactively when rates change.
- **Query-time reporting.** The Usage Read API returns recorded `estimatedCost` by default. The optional `repriceWithCurrentRates` query mode recomputes against the current rate card as a **read-only, clearly flagged simulation** (`simulated: true` in the response); it never writes back. This reconciles 07 §Query-Time Cost Computation as an optional read mode, not the storage model.
- **`estimatedCost` ≠ invoice.** Platform-computed `estimatedCost` is an internal estimate for enforcement and chargeback reporting; external provider billing invoices are a separate reconciliation source and never overwrite ledger entries.

### 2.4a Evidence-Basis Taxonomy & Non-Promotion Invariant (`3.3.PL-03`, `3.7.PL-08`)

```typescript
export type EvidenceBasis =
  | 'provider_reported'
  | 'local_inferred'
  | 'benchmark_counterfactual'
  | 'billing_verified'
  | 'needs_eval';
```

- **Evidence-basis taxonomy (presentation/reporting, paired with `UsageStatus`).** Every usage/cost read response and UI surface MUST pair the settled `usageStatus` (`REPORTED` | `ESTIMATED` | `UNKNOWN`) with an explicit `evidenceBasis`: `provider_reported` (usage/cost as reported by the provider for that attempt), `local_inferred` (local tokenizer counts or list-price estimates computed by the platform), `benchmark_counterfactual` (what a baseline/counterfactual would have cost or reported, for comparison only), `billing_verified` (reconciled against an external provider billing invoice), and `needs_eval` (insufficient evidence to classify — never silently promoted). `UsageStatus` remains the ledger settlement truth; `evidenceBasis` is the non-promotable presentation label and MUST never rewrite a settled `FinOpsLedgerEntry`.
- **Non-Promotion Invariant (normative).** `local_inferred` estimates (local tokenizer counts, list-price calculations) or single-metric deltas MUST NEVER be promoted to `billing_verified` savings, and MUST NEVER be presented as proof of answer quality, without (a) invoice reconciliation for a savings claim, or (b) a paired task evaluation (`needs_eval` until such evaluation exists) for a quality claim. `benchmark_counterfactual` figures MUST be labeled as counterfactual wherever surfaced. This invariant is additive: it changes no `UsageStatus` values, ledger schemas, or `UNKNOWN` never-zero rules in §2.6.


### 2.5 `FinOpsLedgerStore` contract (owned by 05; consumed by 02, 03, 06)

```typescript
export interface RunRef {
  readonly tenantId: string;
  readonly workflowId: string;
  readonly runId: string;
}

export interface ReservationResult {
  readonly outcome: 'allowed' | 'denied';
  readonly reservationKey: string;
  /** Present on denial; maps to FINOPS_BUDGET_EXCEEDED. */
  readonly denialReason?: 'spend' | 'tokens' | 'steps' | 'wall_clock' | 'unknown_usage';
}

export interface SettleResult {
  readonly outcome: 'settled' | 'already_settled';
  readonly ledgerEntryId: string;
  /** Unconsumed reservation delta returned to the run. */
  readonly releasedDelta: Money;
}

export interface RunSpendSnapshot {
  readonly runId: string;
  readonly totalReserved: Money;
  readonly totalSettled: Money;
  readonly totalTokens: number;
  readonly stepCount: number;
  readonly unknownUsageCount: number;
  readonly startedAt: string;
}

export interface FinOpsLedgerStore {
  /** Idempotent per reservationKey. */
  reserve(key: ReservationKey, maxEstimatedCost: Money, maxTokens: number): Promise<ReservationResult>;
  /**
   * Atomic bounded pre-reservations for parallel fan-out (additive; §2.3 item 4).
   * Single transaction keyed by (runId, attemptId) per child/model call:
   * reserves all allocations or denies the entire fan-out — never partial.
   */
  reserveMany(keys: readonly ReservationKey[], maxEstimatedCostPerKey: Money, maxTokensPerKey: number): Promise<readonly ReservationResult[]>;
  /** Atomic ledger write + delta release; idempotent per reservationKey. */
  settle(key: ReservationKey, usage: SettledUsage, context: {
    readonly allocationType: FinOpsLedgerEntry['allocationType'];
    readonly resourceTarget: string;
    readonly rateCardVersion: string;
    readonly unitRates: FinOpsLedgerEntry['unitRates'];
    readonly rootRunId: string;
    readonly parentRunId: string | null;
    readonly principalRef: string;
    readonly costCenterTags?: Readonly<Record<string, string>>;
  }): Promise<SettleResult>;

  /** OWN-06: carve a bounded sub-allocation from the parent before child start. */
  allocateChildBudget(parent: RunRef, child: RunRef, allocation: BudgetSlice): Promise<void>;
  /** OWN-06: on child completion, return unspent sub-allocation to the parent. */
  releaseChildBudget(parent: RunRef, child: RunRef): Promise<{ readonly returned: Money }>;

  getRunSpend(run: RunRef): Promise<RunSpendSnapshot>;
  queryLedger(filter: UsageQueryFilter): Promise<UsageQueryResult>;
}
```

### 2.6 `UNKNOWN` usage accounting (`3.3.PL-03`, `3.6.PL-10`, `3.7.PL-09`)

- When a provider omits usage metrics (mid-stream abort, unreporting endpoint), settle with `status: 'UNKNOWN'`, `inputTokens: null`, `outputTokens: null`; the ledger entry's `estimatedCost` is `null` — **never `0`** and never a fabricated estimate.
- Each run tracks `unknownUsageCount`. Policy cap `maxUnknownCallsPerRun` (default `1`): exceeding it denies the next reservation with `FINOPS_UNKNOWN_USAGE_LIMIT`, halting the run like a budget breach, so unreporting endpoints cannot bypass limits.
- An optional conservative `unknownUsageFallbackReservation` (`Money`, policy-configured) may be deducted per `UNKNOWN` settlement as defense-in-depth; the ledger entry still records `estimatedCost: null` (the deduction is a reservation, not a fabricated measurement).
- The Usage Read API and UI surface `UNKNOWN` rows and counts honestly; aggregation never silently treats them as zero-cost.

### 2.7 Multi-dimensional run caps, thresholds & mid-stream cutoff (`3.2.PL-06`, `3.3.PL-04`, `3.7.PL-09`)

```typescript
/** Compiled from `.configureFinOps()` into the Graph IR (3.1.PL-07). */
export interface FinOpsBudgetConfig {
  readonly maxSpend: Money;                          // hard monetary ceiling
  readonly maxTotalTokens?: number;                  // hard token ceiling
  readonly maxSteps?: number;                        // hard step / LLM-call ceiling
  readonly maxWallClockMs?: number;                  // hard elapsed-time ceiling
  /** Optional warning/downgrade threshold (e.g. 80) before the 100% hard stop. */
  readonly warningThresholdPercent?: number;
  readonly onWarningThreshold?: 'warn' | 'downgrade-model' | 'require-approval';
  readonly maxUnknownCallsPerRun?: number;           // default 1
  readonly unknownUsageFallbackReservation?: Money;
  /** Flat metered weights for non-LLM capabilities (07 chargeback dimensions). */
  readonly capabilityCostWeights?: Readonly<Record<string, Money>>;
}
```

- The four hard dimensions are independent ceilings; the first breached dimension stops the run with `FINOPS_BUDGET_EXCEEDED` (non-retryable in Temporal; triggers LIFO saga compensation per 02 §Durable Spend Ledger). **Fan-out / concurrency / attempt caps (WB40, additive):** `FinOpsBudgetConfig` additionally enforces independent ledger caps on fan-out width (`maxFanOutWidth`), concurrent calls (`maxConcurrentCalls`), and total attempts (`maxTotalAttempts`) alongside `maxSpend` / `maxTotalTokens` / `maxSteps` / `maxWallClockMs`; `reserveMany` (§2.3 item 4) denies a fan-out that would breach any of them, and child `BudgetSlice` allocations (§2.8) inherit the same caps narrowed to the parent's remaining allowance. `ReservationResult.denialReason` extends to `'fan_out'` | `'concurrency'` | `'attempts'` mapping to `FINOPS_BUDGET_EXCEEDED`.
- **Mid-stream cutoff:** during `streamText`, `ModelExecutor` accumulates incremental token/cost estimates against remaining headroom and triggers an `AbortSignal` when the allowance is reached. Minor overshoot is possible due to provider chunk/buffering granularity; the overshoot is settled honestly into the ledger, and `finishReason` records the cutoff.


### 2.8 Hierarchical child-workflow budget sub-allocation & roll-up (OWN-06, `3.2.PL-06`)

```typescript
/** Bounded sub-budget carved from a parent run for one child workflow. */
export interface BudgetSlice {
  /** Monetary sub-allocation reserved out of the parent's remaining budget. */
  readonly reservedFromParent: Money;
  readonly maxTotalTokens?: number;   // <= parent's remaining allowance
  readonly maxSteps?: number;
  readonly maxWallClockMs?: number;   // <= parent's remaining deadline
}
```

- The parent workflow calls `allocateChildBudget(parent, child, slice)` (durable, replay-safe Activity) **before** starting the child. Monotonic narrowing (ADR-007): the slice must not exceed the parent's remaining budget or wall-clock deadline; a wider slice is a non-retryable contract violation.
- Child consumption settles against the child's own reservation keys but attributes to `rootRunId` / `parentRunId` on every `FinOpsLedgerEntry`, so the logical parent's ledger reflects all descendant spend.
- On child completion (success, failure, or cancellation), `releaseChildBudget(parent, child)` returns the unspent sub-allocation to the parent's available budget.
- Depth caps, child counts, cascading cancellation, and the delegation authoring surface remain per 02 §Bounded Child-Run Lifecycle and ADR-007; this RFC owns only the accounting mechanics.

### 2.9 Usage Read API query filters (anti-IDOR; `3.6.PL-10`, `3.7.PL-06`)

```typescript
export interface UsageQueryFilter {
  /** Server-verified from Backstage credentials (RFC-201); never trusted from the client. */
  readonly tenantId: string;
  readonly runId?: string;
  readonly rootRunId?: string;       // include full child roll-up
  readonly workflowRef?: string;
  readonly agentId?: string;
  readonly node?: string;
  readonly modelRef?: string;
  readonly usageStatus?: UsageStatus;
  readonly costCenter?: string;
  readonly timeWindow: { readonly from: string; readonly to: string };
  readonly groupBy?: readonly ('runId' | 'workflowRef' | 'agentId' | 'node' | 'modelRef' | 'costCenter')[];
  /** Default false. When true, response is a read-only simulated recalculation. */
  readonly repriceWithCurrentRates?: boolean;
}

export interface UsageQueryResult {
  readonly simulated: boolean;        // true iff repriceWithCurrentRates was applied
  readonly entries: readonly FinOpsLedgerEntry[];
  readonly aggregates: readonly {
    readonly groupKey: Readonly<Record<string, string>>;
    readonly totalEstimatedCost: Money | null;  // null when the group contains UNKNOWN rows
    readonly totalInputTokens: number;
    readonly totalOutputTokens: number;
    readonly unknownUsageCount: number;
  }[];
}
```

- Authorization follows CD-07: `httpAuth` identity resolution plus `PermissionsService` checks; callers may only read usage for runs/resources they are authorized to view (anti-IDOR), fail-closed.
- Aggregation rules: groups containing `UNKNOWN` rows report `totalEstimatedCost: null` (or an explicit partial-total flag) rather than silently treating unknown as zero.
- Stable backend error codes for FinOps surfaces: **`FINOPS_BUDGET_EXCEEDED`**, **`FINOPS_CURRENCY_MISMATCH`**, **`FINOPS_UNKNOWN_USAGE_LIMIT`**. Frontend strings are externalized through i18next UI keys that map from these machine codes; localized UIs never parse prose messages.

### 2.10 Configuration surface (`3.6.PL-11`, CD-14)

Typed `config.d.ts` schema covers: rate cards (`ai.finops.rateCards[]` with `rateCardVersion`, `currency`, per-model `Money` prices), default budget policy (`maxUnknownCallsPerRun`, warning thresholds, optional `unknownUsageFallbackReservation`), and the reserved `ai.finops.exchangeRateProvider` namespace (DF-14; configuring it at launch fails boot validation). Boot validation rejects float-typed prices, missing currencies, and budget/rate-card currency mismatches (`FINOPS_CURRENCY_MISMATCH`).


## 3. Alternatives Considered & Trade-offs

### Option A: Two-phase reserve/settle with execution-time snapshots and explicit `UNKNOWN` (Recommended)

- **Pros:** exact integer accounting; retry-safe by construction; budget gates enforce at execution time; historical rows immutable and audit-ready; unknown usage can never bypass limits; child roll-up composes with ADR-007 narrowing.
- **Cons / Risks:** reservation protocol adds two ledger round-trips per LLM call (mitigated: single-store transactions, idempotent keys); mid-stream cutoff can overshoot slightly by provider chunk granularity (accepted and documented; settled honestly).

### Option B: Post-hoc metered billing only (no reservations)

- **Pros:** simpler write path.
- **Cons / Risks:** runaway loops spend before anyone can stop them; no mid-stream cutoff is possible; parallel branches can collectively overshoot arbitrarily. Rejected — defeats the purpose of `3.2.PL-14` / `3.7.PL-09` hard ceilings.

### Option C: Query-time-only repricing (07 §Query-Time Cost Computation as the sole model)

- **Pros:** historical usage reprices when provider rates change.
- **Cons / Risks:** no execution-time price means no enforcement or cutoff; historical spend mutates retroactively, breaking audit. Accepted only as the optional simulated `repriceWithCurrentRates` read mode.

### Option D: Coerce unknown usage to zero / conservative synthetic cost

- **Pros:** totals always arithmetically complete.
- **Cons / Risks:** zero lets unreporting endpoints run free; synthetic costs fabricate financial records. Rejected in favor of `UNKNOWN` + null fields + `maxUnknownCallsPerRun` cap.

### Option E: Live multi-currency FX conversion at launch

- **Pros:** heterogeneous rate cards work day one.
- **Cons / Risks:** requires a trusted rate source, effective-time semantics, and drift policy before any REQ is testable. Deferred as DF-14 with the `ExchangeRateProvider` seam preserved; same-currency validation covers launch deployments.

## 4. Failure Modes, Security & Operational Impact

- **Temporal replay/retry:** all budget mutations live in idempotent ledger Activities keyed by `reservationKey`; workflow code reads only durable snapshots, so replay never double-charges or resets spend. `FINOPS_BUDGET_EXCEEDED` / `FINOPS_UNKNOWN_USAGE_LIMIT` are non-retryable Temporal errors and trigger LIFO saga compensation. **Non-resetting ledger (WB40, additive):** budget counters and `FinOpsLedgerEntry` rows accumulate multiplicatively across nested loops, Activity attempts, provider retries/failovers, parallel tool invocations, child workflows, compensations, and resumed runs against the logical run — no Activity retry, provider failover, or `continueAsNew` rollover resets or re-bases them.
- **`continueAsNew`:** the logical `runId` (not Temporal's rotating `runId`) keys all budget state; rollover carries cumulative totals per 02 §Temporal `continueAsNew` Compaction Mechanics. Budget state is never reset by rollover (WB40): post-rollover segments continue charging the same logical-run counters and `ReservationKey` sequence.
- **Tenant isolation:** ledger rows carry the RFC-201 verified `tenantId`/`principalRef`; RLS enforces `tenant_id = current_setting(...)`; missing/empty identity is rejected, never `'anonymous'` (CD-07, ADR-001).
- **Ledger tamper-resistance:** append-only trigger + revoked `UPDATE`/`DELETE` grants; optional hash-chain columns (`prev_row_hash`, `row_hash`) may be added per 07 §Immutable Multi-Tenant FinOps Accounting Ledger without contract change.
- **Observability:** threshold crossings, cutoffs, and exhaustion emit structured audit/OTel events (`instance_id`, `tenant_id`, accrued spend, budget limit) per 07 §FinOps Chargeback Telemetry; telemetry export never blocks settlement (ADR-003).
- **Redaction:** ledger entries contain identifiers, counts, and `Money` only — no prompt or response content — so they fall outside redaction scope (ADR-008).


## 5. Open Questions & Resolution Checklist

- [x] Money representation and precision — integer micro-units (`10^-6`), `bigint | string` (§2.1).
- [x] Multi-currency handling — same-currency V1 + `FINOPS_CURRENCY_MISMATCH`; FX deferred as DF-14 with `ExchangeRateProvider` seam (§2.1).
- [x] Retry-safe accounting — two-phase reserve/settle with deterministic `logicalAttemptId` keys (§2.3).
- [x] Missing provider usage — `UNKNOWN`, null fields, per-run cap (§2.6).
- [x] Execution-time vs query-time pricing — dual-mode with immutable snapshots + simulated repricing (§2.2).
- [x] Child budget roll-up — `BudgetSlice` sub-allocation, `rootRunId` attribution, unspent return (§2.8).
- [x] Ownership split — 07 schema/invariants; 03 reserve/settle/cutoff; 02 durable tracking/roll-up; 05 persistence; 06 read API + config (§6).

## 6. Subsystem Responsibility & Target REQ Mapping

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `07 Cross-Cutting` | Canonical `FinOpsLedgerEntry` schema, `Money` micro-unit math, `UNKNOWN` invariants, multi-dimensional budget rules, `FINOPS_*` error taxonomy | `REQ-0xx` (TBD) |
| `01 Workflow Authoring SDK` | `.configureFinOps()` fluent surface compiling `FinOpsBudgetConfig` into the Graph IR | `REQ-1xx` (TBD) |
| `02 Durable Execution Engine` | Durable run-level budget tracking across retries/`continueAsNew`; parent-child sub-allocation & roll-up; budget-exhaustion saga unwind | `REQ-2xx` (TBD) |
| `03 Agent Reasoning Runtime` | `ModelExecutor` pre-call `reserve()`, streaming estimation + `AbortSignal` cutoff, post-call `settle()`, `UNKNOWN` classification | `REQ-3xx` (TBD) |
| `05 Context, Memory & RAG` | Immutable append-only `FinOpsLedgerStore` (PostgreSQL, RLS, tenant-scoped), separate from `RunStore` projections | `REQ-5xx` (TBD) |
| `06 Backstage Control Plane` | Anti-IDOR Usage/Cost Read API, typed `config.d.ts` rate-card/budget schema, i18next-ready `FINOPS_*` error codes | `REQ-6xx` (TBD) |

## 7. Sources

- `docs/requirements/RELEASE-SCOPE.md` — OWN-02, OWN-06, DF-14, `3.1.PL-07`, `3.2.PL-06`/`3.2.PL-14`, `3.3.PL-03`/`3.3.PL-04`, `3.6.PL-10`/`3.6.PL-11`, `3.7.PL-08`/`3.7.PL-09`
- `docs/PLANNING.md` — Proposed RFC #8 grouping
- `docs/discovery/01-workflow-authoring-sdk.md` — §.configureFinOps(config) — Declarative Budget & Cost-Ceiling Guardrails
- `docs/discovery/02-durable-execution-engine.md` — §Durable Spend Ledger & Saga Unwind on `BudgetExhaustionException`; §Idempotent FinOps Ledger Activity Execution; §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup (P10)
- `docs/discovery/03-agent-reasoning-runtime.md` — §Node-Level Token Usage Emission & Run Budget Enforcement; §Rate-Card Token Metering & Mid-Stream Budget Cutoff in `ModelExecutor`; §Distributed TPM Token-Bucket Enforcement in `ModelExecutor`; §Real-Time Streaming Quota Enforcement & Rolling Redaction
- `docs/discovery/05-context-memory-and-rag.md` — §FinOps Ledger Persistence & PostgreSQL Governance (`FinOpsLedgerStore`); §Persistence Split: PostgreSQL State Logs & PostgreSQL governed memory + Vector Store
- `docs/discovery/06-backstage-control-plane.md` — §Observability Plugin Surface & Usage Read API; §Live Billing Tracker Widget & Cost-Center Attribution
- `docs/discovery/07-nfrs-security-observability.md` — §Structured Token Usage & Cost Observability; §Query-Time Cost Computation & Pricing Map Design; §Per-Workflow Token Economics & Runaway-Loop Kill Switches; §FinOps Chargeback Telemetry & Budget Breach Auditing; §Hard FinOps Budget Guardrails & Temporal Payload Protection; §Immutable Multi-Tenant FinOps Accounting Ledger (`agent_finops_ledger`); §Enterprise Compliance Pillars & FinOps Accounting Ledgers
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — §2.9 Settlement record consumed by the budget ledger
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — monotonic child-run narrowing (OWN-06 authority portion)

