# ADR-013: Evaluation Architecture and Developer-Trust KPIs

- **Status:** Accepted
- **Date:** 2026-12-03
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing)
- **Impacted Subsystems:** 03 Agent Reasoning Runtime, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-20 (resolved); OWN-09 (resolved); `3.7.PL-16`, `3.7.UR-03` (resolved); `3.7.UR-06` (pre-scale gate distinguished); OOS-06 (honored); adds DF-17. Consumes [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md), [ADR-006](./ADR-006-state-resume-and-memory-lifecycle.md)/RFC-501, [ADR-007](./ADR-007-capability-governance-and-approval-authority.md)/RFC-400, [ADR-008](./ADR-008-shared-redaction-engine-and-compliance-posture.md)/RFC-004, [ADR-012](./ADR-012-opt-in-goal-reconciliation-architecture.md)/RFC-007
- **Dependent REQ IDs:** REQ-037, REQ-041–REQ-042, REQ-049–REQ-050, REQ-301, REQ-322–REQ-323, REQ-629
- **Supersedes:** None

## Context

`SD-20` asked whether launch includes only offline CI evaluations, or also online production evaluations, a continuous eval loop, and developer-trust KPIs. `OWN-09` asked which subsystem owns evaluation standards. Discovery 07 §Continuous Agent Evaluation Loop, §Two-Tier CI/CD Regression & Evaluation Pipeline, §Outcome-Based Developer Trust KPIs, and P12, plus discovery 03 §Synchronous Guardrails vs. Asynchronous Evals, describe both loops, but without scoping would imply a runtime Langfuse-hosted eval pipeline — permanently excluded by `OOS-06` under ADR-003. The platform must ship measurable trust signals at launch while keeping runtime strictly OTel-only.

## Decision

### 1. Two-phase split (`3.7.PL-16`, `3.7.UR-03`)

**In scope at launch (V1):**

1. **Offline CI evaluations (`3.7.PL-16`):** Golden datasets + deterministic trajectory replay (`Worker.runReplayHistory()`) in CI against scrubbed fixtures and/or live model endpoints before release, gating prompt/skill/`modelRef`/graph/`ExecutionEnvironmentProfile` changes. Failure-trace promotion follows redaction (ADR-008).
2. **Explicit & deterministic developer-trust KPIs (`3.7.UR-03` V1 baseline):** thumbs up/down persisted in PostgreSQL keyed by `(tenantId, runId, traceId)`, optionally forwarded as `Score` via the control-plane adapter (ADR-003), silently degrading when Langfuse is unconfigured; plus deterministic metrics in `RunStore` (RFC-501) and OTel spans (ADR-003): HITL approval/rejection rates (RFC-400), honest stop-reason distributions (ADR-012), retry/escalation counts, token/cost per run (RFC-005).

**Deferred (DF-17):** platform-owned sampled online production LLM-as-a-judge evals + async downstream outcome polling (e.g. PR merge/revert).

### 2. Ownership (`OWN-09`)

- **07:** canonical `EvalScore` schema, offline CI gates, pre-scale benchmark rules (ADR-012), sampling/privacy policy, KPI definitions.
- **03:** trajectory capture, scrubbed replay fixtures, redaction-compliant payload extraction (RFC-004).
- **06:** control-plane `Score` persistence/adapter (PostgreSQL + optional Langfuse forwarding, ADR-003), Backstage trust-KPI/feedback UI.

### 3. OOS-06 compliance

Runtime stays OTel-only and exporter-portable; Langfuse is an optional analytics/score-aggregation sink, never a required runtime eval runner. The `EvalScore`/`Score` adapter and OTel `traceId`, `skillBundleVersion`/`gen_ai.prompt.version` seams (ADR-003) are preserved so post-launch evaluators emit through the same adapter. Post-launch evals run strictly post-redaction (RFC-004/ADR-008), never outsourced to Langfuse-hosted workers.


### 4. Relationship to SD-06 / ADR-012 (`3.7.UR-06`)

The SD-06/ADR-012 preregistered pre-scale comparative gate is a controlled rollout benchmark for goal-reconciliation workflows (RFC-007 §2.9), required before scaling reconciliation or enabling automated publication. `SD-20` governs continuous production traffic evaluation. Resolving `SD-20` does not change the `3.7.UR-06` gate.

### 5. Deferred capability (DF-17)

Platform-owned sampled online production LLM-as-a-judge evaluations and asynchronous downstream outcome polling are deferred as `DF-17`, preserving the `EvalScore`/`Score` adapter and OTel `traceId`/`skillBundleVersion`/`gen_ai.prompt.version` seams.

## Alternatives Considered

1. **Offline CI evals only** — Rejected: explicit feedback + deterministic `RunStore`/OTel KPIs already exist under ADR-003/006/007/009/012 and need only surfacing.
2. **Ship online LLM-as-a-judge evals at launch** — Rejected: sampling/privacy/cost machinery with no launch consumer; risks hot-path latency and `OOS-06` coupling; the seam keeps it additive post-launch.
3. **Outsource online evals to Langfuse-hosted pipelines** — Rejected: excluded by `OOS-06`; platform-owned post-redaction sampling preserves residency/redaction guarantees (RFC-004/ADR-008).

## Consequences

- `SD-20` and `OWN-09` resolved; `3.7.UR-03` resolved (V1 baseline); `3.7.PL-16` remains launch with ADR-013 cross-references.
- `DF-17` added to RELEASE-SCOPE §4 without renumbering or reusing retired `DF-*` IDs.
- Requirements passes draft 07 `EvalScore`/KPI, 03 trajectory/replay, and 06 adapter/UI requirements per the ownership split; no runtime Langfuse SDK coupling, no redaction bypass.
- `3.7.UR-06` gate unchanged; SD-21 staged rollout/rollback (P12 remainder) remains separate.

## Sources

- `docs/discovery/07-nfrs-security-observability.md` — §Continuous Agent Evaluation Loop; §Two-Tier CI/CD Regression & Evaluation Pipeline; §Outcome-Based Developer Trust KPIs; §Continuous Versioned Evaluation Suites & Revision Telemetry (P12)
- `docs/discovery/03-agent-reasoning-runtime.md` — §Synchronous Guardrails vs. Asynchronous Evals
- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-20; §8 OWN-09; §3.7 `3.7.PL-16`/`3.7.UR-03`/`3.7.UR-06`; §9 OOS-06
- `docs/adr/ADR-003-otel-genai-observability-and-optional-langfuse.md`; `docs/adr/ADR-012-opt-in-goal-reconciliation-architecture.md`
