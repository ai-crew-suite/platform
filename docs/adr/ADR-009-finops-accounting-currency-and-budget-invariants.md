# ADR-009: FinOps Accounting, Currency, and Budget Invariants

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 07 Cross-Cutting NFRs / Security / Observability
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md)
- **Related Candidates:** **OWN-02** (resolves); **OWN-06** (resolves the budget roll-up & child lifecycle portion; the authority/security portion was resolved by [ADR-007](./ADR-007-capability-governance-and-approval-authority.md)); adds **DF-14** (multi-currency FX rate-card conversion). Consumes the retry/settlement identity contract of [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) (BD-01), the identity contract of [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) (BD-05), [ADR-001](./ADR-001-single-organization-tenancy.md) tenancy, and the storage ownership of [ADR-006](./ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md). SD-20 (online evaluations) remains a separate scope decision.
- **Dependent REQ IDs:** REQ-001–REQ-002, REQ-005, REQ-028–REQ-033, REQ-101, REQ-118, REQ-127, REQ-130, REQ-229–REQ-231, REQ-237, REQ-301–REQ-302, REQ-309, REQ-311, REQ-314, REQ-317–REQ-318, REQ-321–REQ-322, REQ-327–REQ-328, REQ-330, REQ-604, REQ-615, REQ-625, REQ-630, REQ-636
- **Supersedes:** None

## Context

OWN-02 recorded that budgets and FinOps accounting span six subsystems with a real duplication risk: the authoring SDK declares budgets (`.configureFinOps`), the Temporal engine tracks spend durably across retries and `continueAsNew`, `ModelExecutor` meters token usage against rate cards, subsystem 05 persists the ledger, the control plane serves usage/cost reads, and subsystem 07 owns accounting invariants. Without one contract, each subsystem would invent its own money representation, retry accounting, and unknown-usage handling. OWN-06's remaining budget portion asked how child workflow spend rolls up to the logical parent run.

Discovery also contained concrete hazards that this decision must close: the prototype ledger accumulated cost as IEEE-754 JavaScript `number` / SQL `FLOAT` (rounding drift across millions of micro-charges — 07 §Immutable Multi-Tenant FinOps Accounting Ledger), retried ledger Activities double-billed tenants without idempotency keys (02 §Idempotent FinOps Ledger Activity Execution), authoring sketches hard-coded `amount: number; currency: 'USD'` (01 §.configureFinOps(config)), one note proposed query-time-only repricing (07 §Query-Time Cost Computation & Pricing Map Design) which conflicts with budget enforcement needing execution-time prices, and external analyses warn that coercing missing provider usage to zero lets unreporting endpoints bypass budget limits.

## Decision

1. **Decimal-safe, currency-aware `Money`; no IEEE-754 anywhere in financial math.** All budget, rate-card, and ledger amounts use a canonical `Money` value object: integer micro-units (`amountMicros: bigint | string` at 10⁻⁶ minor-unit precision, so sub-cent LLM token prices compute without rounding drift) paired with an explicit ISO 4217 `currency` code (`'USD'`, `'EUR'`, …). JavaScript/TypeScript `number` (float), SQL `FLOAT`/`DOUBLE`, and locale-formatted strings are prohibited for financial storage, accumulation, or comparison. Storage uses `BIGINT` micros (or `NUMERIC`), never float columns.

2. **Single-currency V1 enforcement; live FX conversion deferred as DF-14 with the `ExchangeRateProvider` seam preserved.** At launch, a run's configured budget currency and all active model rate-card currencies must match, validated at startup/preflight with the stable error code `FINOPS_CURRENCY_MISMATCH`. Live multi-currency exchange-rate conversion is deferred (**DF-14**) while the optional `ExchangeRateProvider` interface seam is preserved so conversion can be added post-launch without rewriting metering, ledger, or budget contracts. Budget currency is always an explicit configuration value: user locale or language never implicitly overrides it, and prompt/response language selection is a separate concern from currency accounting.

3. **Two-phase reservation and idempotent settlement across Temporal retries.** Before each LLM call, `ModelExecutor` executes `reserve(reservationKey, maxEstimatedCost, maxTokens)` keyed deterministically by `(tenantId, workflowId, runId, stepId, logicalAttemptId)`, where `logicalAttemptId` increments only when an external provider call is actually dispatched — failed local pre-checks never leak budget, while every executed model attempt is accounted. Upon completion, error, or mid-stream cutoff, `settle(reservationKey, settledUsage)` atomically writes the immutable `FinOpsLedgerEntry` and releases any unconsumed reservation delta. Activity retries reusing the same `reservationKey` are idempotent (`ON CONFLICT DO NOTHING` semantics): they never double-charge and never reset accumulated run spend. This consumes the `AttemptSettlement` identity contract from RFC-002 §2.9.

4. **`UNKNOWN` usage is never coerced to zero.** When a provider omits usage metrics (mid-stream abort, unreporting endpoint), the ledger records `usageStatus: 'UNKNOWN'` with `inputTokens: null`, `outputTokens: null`, and `estimatedCost: null` — never `0`. Each run tracks `unknownUsageCount` and enforces a policy-configurable cap (`maxUnknownCallsPerRun`, default `1`, with stable error code `FINOPS_UNKNOWN_USAGE_LIMIT`, plus an optional conservative fallback reservation deduction) so unreporting endpoints cannot bypass run budget limits.

5. **Execution-time rate-card metering with immutable snapshots; query-time repricing is simulated-only.** `ModelExecutor` prices usage against the active rate card during execution to drive budget enforcement and mid-stream cutoffs, snapshotting `rateCardVersion` and unit rates onto each immutable `FinOpsLedgerEntry` so historical spend never mutates retroactively. The Usage Read API returns recorded `estimatedCost` by default; the optional `repriceWithCurrentRates` query mode is read-only and clearly flagged as a simulated recalculation. Platform-computed `estimatedCost` is explicitly distinct from external provider billing invoices.

6. **Four hard run-limit dimensions, warning thresholds, mid-stream cutoff, and hierarchical child roll-up.** Runs enforce independent ceilings across monetary spend (`Money`), total tokens, step / LLM-call count, and wall-clock elapsed duration, with optional configurable warning/downgrade thresholds (e.g., 80% warning before 100% hard stop; hard stop raises `FINOPS_BUDGET_EXCEEDED`). During `streamText`, `ModelExecutor` monitors incremental token/cost estimates against remaining budget and triggers an `AbortSignal` mid-stream at the allowance boundary (minor overshoot is possible due to provider chunk/buffering granularity and is settled honestly). Parent workflows carve a bounded sub-allocation (`reservedFromParent`) when spawning a child workflow; child consumption decrements its sub-allocation and rolls up to `rootRunId` / `parentRunId` in the ledger, and unspent budget returns to the parent upon child completion. Child budget narrowing is monotonic, consistent with ADR-007's authority narrowing.

7. **Ownership split (OWN-02 closed).** Subsystem **07** canonically owns the `FinOpsLedgerEntry` schema, `Money` micro-unit math, `UNKNOWN` usage invariants, and multi-dimensional budget rules. Subsystem **03** (`ModelExecutor`) owns pre-call `reserve()`, streaming token/cost estimation with `AbortSignal` cutoff, and post-call `settle()`. Subsystem **02** (Temporal) owns durable run-level budget tracking and parent-child budget sub-allocation / roll-up across replays. Subsystem **05** owns the immutable append-only `FinOpsLedgerStore` in PostgreSQL, tenant-scoped per ADR-001 / RFC-201, separated from `RunStore` projections (RFC-501). Subsystem **06** owns the anti-IDOR Usage/Cost Read API and the typed `config.d.ts` rate-card/budget configuration surface emitting stable, i18next-ready error codes (`FINOPS_BUDGET_EXCEEDED`, `FINOPS_CURRENCY_MISMATCH`, `FINOPS_UNKNOWN_USAGE_LIMIT`).

The normative interfaces, schemas, and verification requirements are defined by RFC-005.

## Alternatives Considered

1. **Floating-point money (`number`, SQL `FLOAT`) with careful rounding** — Simplest to code. Rejected: binary floating point cannot exactly represent decimal currency; drift accumulates across millions of micro-charges and makes ledger totals disagree with budget gates (07 §Immutable Multi-Tenant FinOps Accounting Ledger reconciliation #2). Integer micro-units are exact and portable.

2. **Integer minor units (whole cents) instead of micro-units** — Matches provider invoices. Rejected: LLM token prices are sub-cent per call; cent granularity forces per-call rounding that systematically over- or under-counts at scale. 10⁻⁶ minor-unit precision prices tokens exactly while remaining integer math.

3. **Live multi-currency FX conversion at launch** — Handles heterogeneous rate cards immediately. Rejected for launch: it requires a trusted rate source, effective-time semantics, and conversion-drift policy before any requirement can be tested deterministically; same-currency enforcement covers the launch deployments while the `ExchangeRateProvider` seam keeps the door open (DF-14).

4. **Coerce missing provider usage to zero or to a conservative estimate as the recorded cost** — Keeps arithmetic total. Rejected: zero lets unreporting endpoints run for free and silently corrupts chargeback; a fabricated estimate rewrites history. Recording `UNKNOWN` with null fields plus a hard per-run cap preserves honesty and safety simultaneously.


## Consequences

- OWN-02 is closed with the subsystem split in Decision 7 made contractual; OWN-06 is fully closed (budget roll-up joins the ADR-007 authority portion). DF-14 is the only valid basis for `Scope: Deferred` on multi-currency FX conversion; its preserved `ExchangeRateProvider` seam is a launch constraint.
- Any configuration, SDK surface, or driver that expresses money as a floating-point `number` or without an explicit ISO 4217 currency fails boot/type validation (CD-14). The `currency: 'USD'` literal and `amount: number` shapes in discovery 01 are superseded.
- Budget gates (`FINOPS_BUDGET_EXCEEDED`) are non-retryable Temporal errors; reservation and settlement writes are idempotent ledger operations, so replay and retry never double-charge or reset spend.
- `UNKNOWN` ledger entries must surface honestly in the Usage Read API and UI (counted, never silently summed as zero); exceeding `maxUnknownCallsPerRun` halts the run like a budget breach.
- Historical `FinOpsLedgerEntry` rows are immutable: rate-card changes apply only to new entries, and `repriceWithCurrentRates` responses must be flagged `simulated`.
- Child workflows can never exceed their `reservedFromParent` sub-allocation; unspent sub-allocations return to the parent on child completion, and all roll-ups attribute to `rootRunId`.
- Backend error responses carry stable `FINOPS_*` machine codes so localized frontends translate via i18next keys without parsing prose; user locale/language never changes budget currency semantics.
- SD-20 (online evaluations) is untouched by this decision and remains with the product owner.

## Sources

- `docs/rfc/RFC-005-budgets-and-finops-accounting.md` — normative contracts, trade-off analyses, and verification requirements
- `docs/requirements/RELEASE-SCOPE.md` — OWN-02, OWN-06, DF-14, `3.1.PL-07`, `3.2.PL-06`/`3.2.PL-14`, `3.3.PL-03`/`3.3.PL-04`, `3.6.PL-10`/`3.6.PL-11`, `3.7.PL-08`/`3.7.PL-09`
- `docs/PLANNING.md` — Proposed RFC #8 grouping
- `docs/discovery/01-workflow-authoring-sdk.md` — §.configureFinOps(config) — Declarative Budget & Cost-Ceiling Guardrails
- `docs/discovery/02-durable-execution-engine.md` — §Durable Spend Ledger & Saga Unwind on `BudgetExhaustionException`; §Idempotent FinOps Ledger Activity Execution; §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup (P10)
- `docs/discovery/03-agent-reasoning-runtime.md` — §Node-Level Token Usage Emission & Run Budget Enforcement; §Rate-Card Token Metering & Mid-Stream Budget Cutoff in `ModelExecutor`; §Distributed TPM Token-Bucket Enforcement in `ModelExecutor`
- `docs/discovery/05-context-memory-and-rag.md` — §FinOps Ledger Persistence & PostgreSQL Governance (`FinOpsLedgerStore`)
- `docs/discovery/06-backstage-control-plane.md` — §Observability Plugin Surface & Usage Read API; §Live Billing Tracker Widget & Cost-Center Attribution
- `docs/discovery/07-nfrs-security-observability.md` — §Structured Token Usage & Cost Observability; §Query-Time Cost Computation & Pricing Map Design; §FinOps Chargeback Telemetry & Budget Breach Auditing; §Hard FinOps Budget Guardrails & Temporal Payload Protection; §Immutable Multi-Tenant FinOps Accounting Ledger (`agent_finops_ledger`); §Enterprise Compliance Pillars & FinOps Accounting Ledgers
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — §2.9 Settlement record consumed by the budget ledger
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — monotonic child-run narrowing (OWN-06 authority portion)

5. **Query-time-only repricing (store raw tokens, price at read time, per 07 §Query-Time Cost Computation)** — Historical usage can be repriced when provider rates change. Rejected as the sole mode: budget enforcement and mid-stream cutoff need a price at execution time, and retroactively mutating historical spend breaks audit. The accepted dual-mode keeps execution-time snapshots authoritative and offers query-time repricing only as an explicitly simulated read mode.

6. **New reservation per Temporal Activity attempt (Temporal `activityId` keying)** — No logical attempt tracking needed. Rejected: retried activities would double-reserve or double-charge, and failed local pre-checks (before any provider dispatch) would leak budget. The deterministic `(tenantId, workflowId, runId, stepId, logicalAttemptId)` key aligned with RFC-002's logical operation identity makes retries idempotent and pre-check failures free.

