# RFC-007: Goal-Reconciliation Architecture

- **Status:** Accepted → ADR-012
- **RFC ID:** `RFC-007`
- **Originating Subsystem:** 02 Durable Execution Engine (the Temporal outer loop is the sole loop owner). This RFC uses the cross-cutting block because the goal contract, predicate providers, budgets, isolation, control-plane surfaces, and evaluation gate span all seven subsystems, and splitting them would risk contradictory verification and loop semantics.
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Related Candidates:** **SD-06** (resolves as Launch, narrow opt-in first slice). Registers planning **Proposed RFC #10** from `docs/PLANNING.md` (grouping number, not an RFC ID). Consumes [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (tenancy), [RFC-201](./RFC-201-identity-and-tenant-context.md) (verified identity and scoped authorization), [RFC-200](./RFC-200-control-plane-worker-topology.md) (dedicated out-of-process worker pools), [RFC-002](./RFC-002-determinism-retries-and-resilience.md) (retry/idempotency and uncertain-outcome reconciliation), [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) / [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) (`RunStore` hybrid projection ownership, `ArtifactSink` / `ArtifactRef` claim-check envelope), [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md) (policy cascade, digest-bound approvals, separation of duties), [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](./RFC-004-shared-redaction-policy-and-boundary-enforcement.md) (redaction gates, WORM `AuditLogSink`), [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md) (`Money` budgets, `UNKNOWN` usage accounting), and [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (delegated hardened-runner isolation, immutable `EnvironmentProfile`). Keeps SD-20 (online evaluations) separate.
- **Related Capability Map IDs:** `3.1.UR-02`, `3.2.UR-04`, `3.4.UR-08`, `3.6.UR-08` (resolve); `3.7.UR-06` (reconciliation pre-scale comparative evaluation gate portion only)
- **Dependent REQ IDs:** REQ-050, REQ-118, REQ-127–REQ-130, REQ-206, REQ-235–REQ-237, REQ-311–REQ-312, REQ-317, REQ-333, REQ-425, REQ-630
- **Target ADR(s):** [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md)

## 1. Problem Statement & Constraints

SD-06 asks whether launch includes the opt-in, predicate-driven reconciliation controller — an approved goal contract, independent predicate verification, a bounded outer repair loop, honest stop reasons, and publication held separate from verification — and, if so, its first slice and scale gate. The decision is resolved as **Launch, narrow opt-in first slice**; this RFC is the normative contract for that slice.

Non-negotiable constraints from already-accepted decisions and discovery:

- **ADR-006 / RFC-501:** Temporal is the sole execution/resume authority; `RunStore` projection columns are Temporal-reconcilable; evidence bytes live in `ArtifactSink` behind opaque `ArtifactRef` claim-checks, never in workflow history.
- **ADR-007 / RFC-400:** every capability invocation and every publication step traverses the `CapabilityGateway` policy cascade; approvals are SHA-256 payload-digest bound; separation of duties applies.
- **ADR-008 / RFC-004:** all persisted or streamed evidence passes the shared `RedactionEngine`; degraded isolation is recorded to `AuditLogSink`.
- **ADR-009 / RFC-005:** budgets are decimal-safe micro-unit `Money`; `UNKNOWN` usage is recorded, never coerced to zero, and counted in cost reporting.
- **ADR-011:** guard/held-out verification executes in delegated hardened containers or organization-approved isolated CI/execution runners with no ambient credentials and an immutable `EnvironmentProfile`; no platform sandbox tier (`OOS-10`, `OOS-11`).
- **RFC-002:** external side effects carry stable operation/idempotency keys and reconcile uncertain external outcomes before retry.
- **RFC-201 / ADR-001:** tenant/principal identity is server-verified; prompts, PostgreSQL governed memory memories, and catalog metadata never constitute authorization.
- **Discovery:** strict four-state verdicts and full-vector convergence (01 §Goal Reconciliation Contracts & Predicate Vectors; 02 §Predicate Convergence Semantics (P1)); repair dispatch receives only actionable failure evidence (03 §Scoped Repair Dispatch Inputs (P2)); an agent's self-report is never the verdict (03 §Two-Tier Drafting); honest stop taxonomy (02 §Bounded Outer Reconciliation Loop (P2)); verification/publication separation (04 §Predicate Providers; 06 §Backstage Governance); operator-visible iteration timeline distinguishing `converged` from landed work (06 §Operator-Visible Iteration Timeline (P5)).

## 2. Proposed Architecture & Shared Contracts

### 2.0 End-to-End Flow

```text
author/propose ──▶ defineGoalContract (proposal; human-authored or agent-drafted)
                 ──▶ canonicalize + SHA-256 digest ──▶ GoalRevision
                 ──▶ Backstage control-plane review & approval (digest-bound provenance)
                 ──▶ workflow start/resume: Temporal ADMISSION GATE
                       (digest match + caller/policy authorization; fail-closed)
                 ──▶ outer loop [sole loop owner]:
                       observe full predicate vector (delegated isolated verifiers)
                       → converged? terminate 'converged' with verified candidate + evidence
                       → fail? dispatch ONE serial repairEntry with actionable failure evidence only
                       → candidate changes ⇒ invalidate evidence, full-vector re-run
                       → caps hit: 'over_budget' | no progress window: 'stuck'
                       → checker/config fault: 'error' | operator: 'cancelled'
                 ──▶ verified candidate + bound evidence bundle (ArtifactRef)
publication    ──▶ SEPARATE explicitly authorized capability invocation (ADR-007 / RFC-400),
                   with pre-retry reconciliation of uncertain external outcomes
```

### 2.1 Authoring Surface — Opt-In Wrapper (`3.1.UR-02`)

```typescript
const workflow = defineWorkflow('dependency-upgrade')
  .addStep('repair', repairHandler) // one serial repair entry
  .withGoalReconciliation({
    contract: goalContract,   // GoalContract proposal; admission resolves the approved GoalRevision
    repairEntry: 'repair',    // exactly one serial repair entry at launch (parallel repairs: DF-15)
  })
  .compile();
```

- Without `.withGoalReconciliation()`, the workflow executes its authored graph normally; the wrapper adds the outer loop, admission gate, and observation context. It is not a separate workflow engine or rules DSL.
- The wrapper is the only way to activate reconciliation; workflow compilation alone never approves or activates a goal. When the wrapper is active, step-level stop-hook repair loops inside the wrapped workflow are disabled (single loop owner, §2.6).

### 2.2 `GoalContract`, `GoalRevision`, and the Canonical Digest (`§5.1` items 1–2)

```typescript
/** Authoring-time proposal. Never executable until approved into a GoalRevision. */
export interface GoalContract {
  schemaVersion: 1;
  goalId: string;
  tenantId: string;                 // ADR-001 administrative boundary; server-verified
  title: string;
  desiredOutcome: string;
  target: GoalTarget;
  predicates: PredicateDefinition[]; // non-empty; unique ids; empty vector fails validation
  verifierPins: VerifierPin[];       // pinned provider versions for every used provider
  environmentProfile: EnvironmentProfile;
  budgets: ReconciliationBudgets;
}

export interface GoalTarget {
  entityRef: string;                 // Backstage Catalog entity; context only, never an auth grant
  repositoryUrl: string;
  baseCommit: string;                // pinned immutable base revision
  allowedPaths: string[];            // non-empty edit scope boundary
}

export interface PredicateDefinition {
  id: string;                        // unique within the contract
  description: string;
  provider: string;                  // approved PredicateProvider id (§2.3)
  config: unknown;                   // validated against the provider's configSchema
  role: 'acceptance' | 'guard';
  visibility: 'worker' | 'held-out'; // held-out config/inputs never enter the repair workspace
}

export interface VerifierPin { provider: string; version: string; }

/** Immutable, approved instance. Any material change = new revision + fresh approval. */
export interface GoalRevision {
  goalId: string;
  revision: string;                  // monotonic per goalId
  contractDigest: string;            // lowercase hex SHA-256 over canonicalContract
  canonicalContract: GoalContract;   // frozen, canonicalized
  approval: GoalRevisionApproval;
}

export interface GoalRevisionApproval {
  approvedBy: string;                // Backstage UserRef or policy principal
  approvedAt: string;                // ISO-8601
  approvalPolicy: string;
  contractDigest: string;            // must equal GoalRevision.contractDigest
}
```

**Canonical digest rules.** `contractDigest` is the lowercase hex SHA-256 of the contract serialized as canonical JSON (RFC 8785 JCS semantics: recursively sorted object keys, no insignificant whitespace, UTF-8, normalized numbers). The digest covers: `schemaVersion`, `goalId`, `tenantId`, `title`, `desiredOutcome`, full `target` (`entityRef`, `repositoryUrl`, `baseCommit`, `allowedPaths`), the complete non-empty predicate definitions (including `config`, `role`, `visibility`), all `verifierPins`, the full `environmentProfile`, and all `budgets`. Approval metadata is **excluded** from the digest (it binds to the digest, not vice versa). Any material change to predicates, guards, scope, verifiers, environment, or budgets produces a new revision and digest rather than mutating an approved contract in place.

**Admission gate.** At workflow start and on every resume, the Temporal reconciliation workflow verifies fail-closed that (a) a persisted approval exists whose `contractDigest` equals the presented revision's digest, (b) the predicate vector is non-empty, and (c) the current caller/policy authorization (RFC-201 identity, ADR-007 / RFC-400 policy cascade) permits the run. Raw prompts, PostgreSQL governed memory memories (SD-03 / RFC-501), TypeScript types, LLM-drafted criteria, and workflow compilation never satisfy the gate.

### 2.3 Predicate Providers, Verdicts, and Bound Evidence (`§5.1` item 3, `3.4.UR-08`)

Predicate providers are **approved, typed verification adapters layered over existing platform capabilities** (`scm`, `ci`, `scorecards`, Backstage Catalog, isolated command/test runners) — no third Backstage extension point in V1. Providers are registered in the frozen post-boot registry (CD-14) and are selected by policy, never by the repair agent.

```typescript
export type PredicateVerdictKind = 'pass' | 'fail' | 'error' | 'unknown';

export interface PredicateVerdict {
  predicateId: string;
  verdict: PredicateVerdictKind;
  summary: string;                 // bounded, redacted per ADR-008
  score?: number;                  // optional comparable score for stuck detection (§2.6)
  evidence: BoundEvidence;
}

/** Cryptographically & temporally bound evidence pointer. Never embeds raw logs/secrets. */
export interface BoundEvidence {
  candidateDigest: string;         // exact candidate observed (commit SHA / artifact hash)
  verifierVersion: string;         // pinned provider version that produced the verdict
  environmentProfileDigest: string;// digest of the EnvironmentProfile observed under
  observedAt: string;              // ISO-8601 observation timestamp
  evidenceRef: ArtifactRef;        // RFC-501 claim-check to sanitized verifier output
}

export interface PredicateEvaluationInput {
  revision: GoalRevision;          // approved revision (read-only)
  candidateDigest: string;
  candidateWorkspaceRef: ArtifactRef; // isolated workspace snapshot handle
  predicate: PredicateDefinition;  // config already validated against configSchema
  attempt: number;
}

export interface PredicateProvider {
  id: string;                      // e.g. 'ci.workflow-status', 'scorecards.check'
  version: string;                 // pinned; recorded on every verdict
  configSchema: ZodType<unknown>;  // provider-validated predicate config
  evaluate(
    input: PredicateEvaluationInput,
    ctx: PredicateExecutionContext,
  ): Promise<PredicateVerdict>;
}
```

Rules: verdicts are strictly four-state — `'fail'` means actionable code/product failure, `'error'`/`'unknown'` mean checker/infrastructure failure and **never** count as `pass`. Verifier outputs (test reports, probe logs, diff summaries) persist in `ArtifactSink` behind `evidenceRef` so Temporal history carries compact references only. Any modification to the candidate invalidates all prior observations (staleness rule).

### 2.4 `EnvironmentProfile` (`§5.1` item 6; ADR-011)

```typescript
export interface EnvironmentProfile {
  schemaVersion: 1;
  baseCommit: string;
  containerImageDigest: string;    // pinned image digest of the delegated runner
  resourceLimits: { cpu: string; memory: string; disk: string; wallClockTtlMs: number };
  networkPolicy: 'none' | 'allowlist';
  networkAllowlist?: string[];     // required when networkPolicy === 'allowlist'
  setupCommands: string[];         // deterministic bootstrap, verified before dispatch
  profileDigest: string;           // SHA-256 over the canonical profile (same JCS rules)
}
```

Guard predicates and held-out checks execute **outside the repair agent's write access** in delegated hardened containers or organization-approved isolated CI/execution runners with no ambient credentials (ADR-011); verifier definitions, checker scripts, and held-out inputs are write-isolated from the repair workspace. Degraded isolation is recorded to `AuditLogSink` (ADR-008 / RFC-004) and surfaced in the operator timeline.

### 2.5 Observation Contract — `ctx.observations` and Full-Vector Convergence (`§5.1` item 4)

One shared `PredicateEvaluator` / observation contract serves every verification surface (reconciliation loop, evidence-backed completion gates, capability postconditions), so verdicts and evidence semantics can never drift apart.

```typescript
export interface ObservationVector {
  candidateDigest: string;
  environmentProfileDigest: string;
  observedAt: string;                  // ISO-8601; vector-level observation time
  verdicts: ReadonlyMap<string, PredicateVerdict>; // non-empty; keyed by predicateId
}

export interface ObservationContext {
  /** Latest vectors, newest first. MUST reject/throw on an empty result set —
   *  an empty vector is a contract violation, never convergence. */
  list(filter?: { iteration?: number }): Promise<ObservationVector[]>;
  /** Verdict for one predicate in the active vector. Throws if absent. */
  get(predicateId: string): Promise<PredicateVerdict>;
  /** Bound evidence for one predicate in the active vector. Throws if absent. */
  getEvidence(predicateId: string): Promise<BoundEvidence>;
}

/** Convergence: every acceptance AND guard predicate passed against the same
 *  candidateDigest and EnvironmentProfile. error/unknown never count as pass. */
export function isConverged(v: ObservationVector, revision: GoalRevision): boolean;
```

- The loop re-observes the **entire** predicate vector after every repair dispatch, including previously passing `guard` predicates, against the exact same `candidateDigest` and `EnvironmentProfile`.
- Observations whose `candidateDigest` or `environmentProfileDigest` no longer matches the active candidate are invalid and ignored.
- Transient observation errors (`error`/`unknown`) retry within configured bounded backoff; permanent checker or configuration errors halt with `error`.

### 2.6 The Bounded Outer Loop, Single Loop Owner, and Honest Stop Taxonomy (`§5.1` item 5, `3.2.UR-04`)

```typescript
export interface ReconciliationBudgets {
  maxIterations: number;
  maxDispatches: number;
  maxElapsedMs: number;
  maxCost: Money;              // ADR-009 decimal-safe micro-unit Money (maxCostMicros)
  stuckWindow: number;         // consecutive no-progress iterations that terminate 'stuck'
}

export type ReconciliationStopReason =
  | 'converged'    // declared checks passed — NEVER presented as accepted/landed work
  | 'stuck'        // deterministic no-progress window tripped
  | 'over_budget'  // any hard cap (iterations, dispatches, elapsed, cost) reached
  | 'error'        // terminal checker, policy, or configuration fault
  | 'cancelled';   // operator cancellation (cascades to child processes/remote jobs)

export type ReconciliationPhase =
  | 'admitted' | 'observing' | 'repairing' | 'verifying' | 'publishing_candidate' | 'terminal';
```

Loop rules:

1. **Single loop owner.** When `.withGoalReconciliation()` is active, the Temporal outer loop is the sole loop owner; inner step-level stop-hook repair loops are disabled. Normal workflows keep `.addChoice()`, `.repeatUntil()`, capability postconditions, and optional step-level checks — never nested inside a reconciliation loop.
2. **Serial repair dispatch.** Exactly one `repairEntry` per loop iteration. Dispatch input is only the approved `GoalRevision` plus **actionable failure evidence** from the latest observation (failing predicate IDs, bounded redacted summaries, evidence references) — never raw full-run transcripts. The repair agent returns a candidate and diagnostic notes; it can never self-declare `converged`.
3. **Logical-run budget enforcement.** Iterations, dispatches, elapsed wall time, and `Money` spend (including `UNKNOWN` usage, never coerced to zero) are tracked in durable Temporal workflow state at the logical run level, so Activity retries and worker restarts never reset counters or duplicate publication.
4. **Separated stuck detection.** Hard caps produce `over_budget`; a deterministic no-progress window — identical failing predicate ID sets and non-improving comparable scores across `stuckWindow` consecutive iterations — produces `stuck`. The heuristic is an operational circuit breaker, not a proof that no fix exists.
5. **Honest terminal outcomes.** Terminal status is always one of the five `ReconciliationStopReason` values, recorded with the final candidate and evidence in `RunStore` projections; success is never inferred from an agent's text response.

### 2.7 Verification vs. Publication Separation (`§5.1` item 7)

- Convergence produces a **verified candidate + bound evidence bundle** (`ArtifactRef` per RFC-501) only.
- PR creation, merge, or deployment is a **separate, explicitly authorized capability invocation** through the ADR-007 / RFC-400 policy cascade (with its own approval gates and separation of duties), using least-privilege credentials distinct from the repair harness.
- Publication side effects carry stable operation keys and **reconcile external state before retrying** on uncertain outcomes (e.g., worker crash mid-PR), per RFC-002.
- Automated publication is additionally gated by the preregistered pre-scale comparative evaluation (§2.9).

### 2.8 Control-Plane Surfaces and Run Projections (`§5.1` items 8–9, `3.6.UR-08`)

- **Goal revision review/approval UI:** review drafted `GoalRevision` proposals (unresolved spec gaps, estimated budgets, dangerous commands) and record identity-stamped approvals (`approvedBy`, `approvedAt`, `approvalPolicy`, `contractDigest`) before execution. Catalog metadata resolves repository/entity context but is never an authorization grant.
- **Operator iteration timeline:** chronological view of the approved revision and digest, baseline and per-iteration predicate vectors, repair dispatches and candidate snapshots, approval decisions, cumulative FinOps spend (explicitly surfacing `UNKNOWN` usage), bound evidence, and the terminal stop reason. UI and API present `converged` strictly as *"all declared checks passed for the observed candidate"* — never as human-accepted, merged, or deployed work.
- **Auditable notifications:** transitions into `stuck` or human-escalation states trigger deliberate, auditable operator notifications, never silent status flips.
- **`RunStore` projection fields** (Temporal-reconcilable columns per ADR-006): `goalRevisionId`, `phase`, `iteration`, `stopReason`, `candidateDigest`, `evidenceRefs`. Reactive triggers (CI/webhook events) bind only to pre-approved `GoalRevision`s under scoped service principals with signature verification and delivery deduplication.

### 2.9 Acceptance-Test Matrix and Pre-Scale Comparative Gate (`§5.1` items 10–11, `3.7.UR-06` portion)

**10-point invariant acceptance-test matrix** (launch test obligation):

1. Empty predicate vectors cannot converge.
2. `pass`, `fail`, `error`, and `unknown` are strictly distinct.
3. A formerly passing `guard` predicate detects regressions on later iterations.
4. Repeated identical failing predicate sets trigger `stuck` termination.
5. Activity retries and worker crashes do not reset budgets or duplicate publication.
6. Any change to the candidate artifact invalidates prior evidence.
7. Tampering with protected grader paths cannot produce a `pass`.
8. Cross-tenant memory and artifact access is denied.
9. Workflow cancellation deterministically terminates all child processes/containers.
10. A live/deployment predicate cannot pass on an agent's self-assertion alone.

**Preregistered pre-scale comparative gate.** Before scaling reconciliation to broad workloads or enabling automated publication, run a preregistered comparative evaluation against single-pass direct-agent execution on representative tasks using identical models, tools, isolation, and graders, measuring: (1) independently accepted landed outcomes; (2) false-success rate (runs marked `converged` that fail human/downstream review); (3) total cost including `UNKNOWN` usage and failed runs; (4) wall-clock elapsed time and human-supervision minutes. **SD-20 (online production evaluations and continuous eval KPIs) is a separate, open scope decision** and is not required by, or implied by, this gate.

### 2.10 Deferred Capabilities (`§5.1` item 12)

- **DF-15 — Parallel goal repairs, multi-goal orchestration, distributed resource leases / fencing tokens.** Launch runs one serial `repairEntry` per loop against a single target without distributed lease contention. Concurrent goals touching the same repository/entity will require leases with explicit ownership, expiry, renewal, and fencing tokens — post-launch.
- **DF-16 — Policy auto-approved goal revisions and autonomous recurring operational goals.** Launch requires explicit human/control-plane approval of every concrete `GoalRevision`. Policy-based auto-approval of low-risk revisions and unattended recurring goals are post-launch, informed by the pre-scale comparative evidence.

## 3. Alternatives Considered & Trade-offs

### Option A: Narrow opt-in wrapper over ordinary fluent workflows (Recommended)

- **Pros:** builds on settled primitives (Temporal durable loops, `ArtifactSink`, `CapabilityGateway`, FinOps caps, ADR-011 delegated runners); ordinary workflows are untouched; the loop, budgets, stuck detection, and stop taxonomy live in exactly one place (the Temporal outer loop); approval and admission reuse digest-bound governance.
- **Cons / Risks:** first slice is deliberately narrow (serial repairs, human-approved revisions, no automated publication); requires discipline to keep stop-hook repair disabled under the wrapper.

### Option B: Defer SD-06 entirely

- **Pros:** zero build cost now.
- **Cons / Risks:** leaves the stop-hook / completion-gate / postcondition / reconciliation overlap unresolved, risking four divergent verification semantics; the marginal cost over existing primitives is small, and the capability is a core differentiator for the IDP.

### Option C: Separate reconciliation engine or rules DSL

- **Pros:** maximal expressive power for goal-seeking behavior.
- **Cons / Risks:** duplicates the fluent builder, Graph IR, interpreter, and governance plane; forces simple workflows onto heavy machinery; a second authoring model to secure, version, and migrate.

### Option D: Step-level stop hooks own the loop

- **Pros:** reuses the reasoning runtime's existing repair loop.
- **Cons / Risks:** two nested loop owners multiply retries, budgets, and stuck detection; splits the stop taxonomy across layers; breaks logical-run budget accounting. Rejected in favor of single loop ownership (§2.6).

### Option E: Dedicated third Backstage extension point for arbitrary predicate plugins

- **Pros:** unbounded verifier extensibility.
- **Cons / Risks:** a new trust/registration surface before the provider contract hardens; every launch verifier need is met by approved typed adapters over existing capabilities. Deferred as a possible post-launch evolution behind the preserved `PredicateProvider` seam.

### Option F: Automatic publication on convergence

- **Pros:** fully hands-off remediation.
- **Cons / Risks:** launders verification into acceptance without an authorization boundary; violates separation of duties; bypasses the policy cascade. Publication stays a separate, explicitly authorized invocation, with automation additionally gated by the preregistered comparative evaluation (§2.9).

## 4. Failure Modes, Security & Operational Impact

- **Unapproved or tampered contract:** admission fails closed at start and on resume; a digest mismatch or missing approval is a non-retryable `error` admission failure, audited.
- **Checker/infrastructure faults:** `error`/`unknown` verdicts never converge; transient observation errors retry with bounded backoff, permanent faults halt with `error` and escalate.
- **Budget and retry storms:** caps are enforced at the logical run level in durable workflow state; Activity retries, worker restarts, and `continueAsNew` never reset spend or duplicate dispatches (RFC-002 settlement, ADR-009).
- **Gaming / grader tampering:** verifier configs and held-out inputs are write-isolated from the repair workspace; delegated runners have no ambient credentials; tampering cannot produce `pass` (acceptance matrix item 7); degraded isolation is audit-logged.
- **Context bloat / injection:** repair dispatch carries only actionable failure evidence; retrieved memories and repository text are untrusted advisory input and can never alter an approved revision or authorize tools (05 §Strict PostgreSQL governed memory Scoping).
- **Publication races:** publication uses stable operation keys and reconciles external state before retrying uncertain outcomes; publication credentials are least-privilege and separate from the repair harness.
- **Observability:** phases, iterations, verdicts, and stop reasons are projected to `RunStore` and correlated with OTel traces; progress events report operational milestones, never raw chain-of-thought; SSE/UI surfaces pass the ADR-008 redaction gate.


## 5. Open Questions & Resolution Checklist

- [x] Ship vs. defer — ship the narrow opt-in first slice at launch (§2.1; ADR-012 Decision 1).
- [x] Contract and approval — `defineGoalContract` proposals, immutable `GoalRevision`, canonical SHA-256 digest, Temporal admission gate at start and resume (§2.2).
- [x] Predicate providers — approved typed adapters over existing capabilities; no third extension point in V1 (§2.3).
- [x] Convergence — non-empty full vector, same `candidateDigest` + `EnvironmentProfile`; `error`/`unknown` never pass; full-vector re-run after every repair (§2.5).
- [x] Loop ownership — Temporal outer loop is the sole loop owner; stop-hook repair disabled under the wrapper (§2.6).
- [x] Limits — hard budget caps separated from deterministic no-progress stuck detection; honest five-state stop taxonomy (§2.6).
- [x] Isolation — ADR-011 delegated hardened runners; write-isolated graders; degraded-isolation auditing (§2.4).
- [x] Publication — separate explicitly authorized invocation; no automatic merge/deploy; automation gated by §2.9.
- [x] Evaluation — 10-point acceptance matrix at launch; preregistered pre-scale comparative gate; SD-20 kept separate (§2.9).
- [x] Deferrals — DF-15 (parallel repairs, leases/fencing), DF-16 (policy auto-approval, recurring goals) (§2.10).

## 6. Subsystem Responsibility & Target REQ Mapping

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 Workflow Authoring SDK` | `defineGoalContract` / `GoalRevision` types and Zod schemas; `.withGoalReconciliation({ contract, repairEntry })` wrapper; single-`repairEntry` validation; stop-hook disabling under the wrapper (`3.1.UR-02`) | `REQ-1xx` (TBD) |
| `02 Durable Execution Engine` | Temporal outer loop as sole loop owner; admission gate at start/resume; full-vector re-observation; logical-run budget and stuck detection; honest stop taxonomy; cascading cancellation (`3.2.UR-04`) | `REQ-2xx` (TBD) |
| `03 Agent Reasoning Runtime` | Scoped repair dispatch inputs (actionable failure evidence only); no self-declared convergence; proposal-drafting treated as unapproved drafts; milestone-only progress events | `REQ-3xx` (TBD) |
| `04 Tool & Capability Registry` | `PredicateProvider` registration and config validation; write-isolated grader configs; delegated-runner dispatch with `EnvironmentProfile`; separately authorized publication capabilities with pre-retry reconciliation (`3.4.UR-08`) | `REQ-4xx` (TBD) |
| `05 Context, Memory & RAG` | `ArtifactSink` evidence persistence behind `evidenceRef`; `RunStore` reconciliation projection columns; PostgreSQL governed memory advisory-only guardrails | `REQ-5xx` (TBD) |
| `06 Backstage Control Plane` | Goal revision review/approval UI with digest-bound provenance; operator iteration timeline; `stuck`/escalation notifications; run lifecycle APIs; reactive-trigger binding to approved revisions (`3.6.UR-08`) | `REQ-6xx` (TBD) |
| `07 Cross-Cutting` | 10-point acceptance-test matrix; preregistered pre-scale comparative gate; cross-boundary budget/`UNKNOWN`-usage accounting invariants; degraded-isolation audit standard (`3.7.UR-06` gate portion) | `REQ-0xx` (TBD) |
## 7. Sources

- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-06; §5.1 detailed scope map (items 1–12); §3.1 `3.1.UR-02`; §3.2 `3.2.UR-04`; §3.4 `3.4.UR-08`; §3.6 `3.6.UR-08`; §3.7 `3.7.UR-06`; §4 `DF-15` / `DF-16`
- `docs/PLANNING.md` — Conditional Proposed RFC #10 grouping
- `docs/discovery/01-workflow-authoring-sdk.md` — §Goal Reconciliation Contracts & Predicate Vectors; §Opt-In Goal Reconciliation Mode Over Fluent Workflows; §Runtime-Validated Goal Contract & Canonical Revision Digests (P0); §Explicit Environment Profile & Multi-Repo Scope Declaration (P9)
- `docs/discovery/02-durable-execution-engine.md` — §Durable Reconciliation Loop, Temporal Isolation & Recovery; §Reconciliation Admission Gate on Approved Contract Digest (P0); §Predicate Convergence Semantics, Full-Vector Re-Runs & Staleness Rules (P1); §Bounded Outer Reconciliation Loop & Honest Stop Taxonomy (P2); §Temporal Execution Authority, Projection Reconciliation & Cascading Cancellation (P3)
- `docs/discovery/03-agent-reasoning-runtime.md` — §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails; §Scoped Repair Dispatch Inputs (P2); §Operational Action Events Over Raw Chain-of-Thought Exposure (P8)
- `docs/discovery/04-tool-and-capability-registry.md` — §Predicate Providers, Isolated Harnesses & Scoped Publication Tools; §Independent Predicate Verifier Contract & Bound Evidence Metadata (P1); §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4); §Reproducible Execution Environment Profiles & Sandbox Provisioning (P9)
- `docs/discovery/05-context-memory-and-rag.md` — §Strict PostgreSQL governed memory Scoping & Non-Authoritative Context Guardrails; §External Evidence Artifact Storage for Verification Runs (P1)
- `docs/discovery/06-backstage-control-plane.md` — §Backstage Governance, Approval UI & Catalog Resolution; §Goal Revision Approval Provenance & Mid-Run Change Governance (P0); §Post-`202 Accepted` Run Lifecycle Control Plane & Notifications (P3); §Operator-Visible Iteration Timeline & Evidence Inspection Surface (P5); §Governed Reactive Event & Webhook Triggers (P6)
- `docs/discovery/07-nfrs-security-observability.md` — §Reconciliation Platform Invariants, Budgets & Comparative Evals; §Logical-Run Multi-Dimensional Budget Accounting (P2); §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4); §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking (P5)
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md`; `docs/adr/ADR-007-capability-governance-and-approval-authority.md`; `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md`; `docs/adr/ADR-009-finops-accounting-currency-and-budget-invariants.md`; `docs/adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md` — consumed accepted decisions

