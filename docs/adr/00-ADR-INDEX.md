# ADRs — Architecture Decision Index

This directory (`docs/adr/`) holds **accepted, immutable Architecture Decision Records (`ADR-###-<slug>.md`)**.

An `ADR-###` captures the final architectural choice, rationale, rejected alternatives, and system-wide consequences for high-impact structural boundaries. Exploratory comparisons, interface prototypes, and multi-subsystem investigations happen first in [`docs/rfc/`](../rfc/00-RFC-INDEX.md) (`RFC-###`) and graduate here only once resolved.

## Log

| ADR ID | Slug | Owner | Status | Source RFC | Resolves (`BD`/`OWN`/`CF`/`SD`) | Impacted Subsystems |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| [ADR-001](./ADR-001-single-organization-tenancy.md) | `single-organization-tenancy` | 02 Durable Execution Engine | Accepted | RFC-201 (tenancy dimension only) | SD-01 | 01, 02, 03, 04, 05, 06, 07 |
| [ADR-002](./ADR-002-vector-storage-and-rag-architecture.md) | `vector-storage-and-rag-architecture` | 05 Context, Memory & RAG | Accepted | RFC-500 | CF-06; BD-02 (vector-backend dimension only); SD-17 (AST/code-graph indexing dimension only → DF-08) | 01, 02, 03, 04, 05, 06, 07 |
| [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md) | `otel-genai-observability-and-optional-langfuse` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | RFC-001 (Decision C — Langfuse integration path only; RFC-001 is Accepted; BD-08 / BD-11 are resolved by ADR-019) | SD-12; CF-04 (tracing-hook portion of `3.1.UR-06` only; BD-11 remains open) | 01, 02, 03, 06, 07 |
| [ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md) | `gitops-skill-packs-and-supply-chain-governance` | 04 Tool & Capability Registry | Accepted | RFC-003 | SD-18; OWN-08 | 01, 03, 04, 05, 07 |
| [ADR-005](./ADR-005-idp-server-side-execution-boundary.md) | `idp-server-side-execution-boundary` | 02 Durable Execution Engine | Accepted | None (direct decision) | SD-10 (→ OOS-07, OOS-08, OOS-09; drops Conditional Proposed RFC #12) | 02, 03, 04, 07 |
| [ADR-006](./ADR-006-state-resume-and-memory-lifecycle.md) | `state-resume-and-memory-lifecycle` | 05 Context, Memory & RAG | Accepted | RFC-501 | BD-02 (remaining state/memory lifecycle); CF-11; CF-07; OWN-01; `3.2.UR-01` (checkpoint-authority half); `3.5.UR-03`; `3.5.UR-04`; SD-14 (WORM/audit-archival dimension deferred to Proposed RFC #7) | 01, 02, 03, 04, 05, 06, 07 |
| [ADR-007](./ADR-007-capability-governance-and-approval-authority.md) | `capability-governance-and-approval-authority` | 04 Tool & Capability Registry | Accepted | RFC-400 | BD-07; CF-09; CF-13; SD-13; OWN-04; OWN-06 (authority/security portion); `3.4.UR-01`; adds DF-09 | 01, 02, 03, 04, 06, 07 |
| [ADR-008](./ADR-008-shared-redaction-engine-and-compliance-posture.md) | `shared-redaction-engine-and-compliance-posture` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | RFC-004 | BD-09; CF-02; OWN-03; SD-14; adds DF-10, DF-11, DF-12, DF-13 | 02, 03, 04, 05, 06, 07 |
| [ADR-009](./ADR-009-finops-accounting-currency-and-budget-invariants.md) | `finops-accounting-currency-and-budget-invariants` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | RFC-005 | OWN-02; OWN-06 (budget roll-up & child lifecycle portion); adds DF-14 | 01, 02, 03, 05, 06, 07 |
| [ADR-010](./ADR-010-canonical-run-event-and-sse-stream-protocol.md) | `canonical-run-event-and-sse-stream-protocol` | 06 Backstage Control Plane | Accepted | RFC-006 | BD-06; CF-08; `3.6.UR-01` | 02, 03, 05, 06, 07 |
| [ADR-011](./ADR-011-trusted-plugin-distribution-and-execution-boundary.md) | `trusted-plugin-distribution-and-execution-boundary` | 04 Tool & Capability Registry | Accepted | None (direct decision) | SD-11 (→ OOS-10, OOS-11; retires DF-03; drops Conditional Proposed RFC #11); `3.4.UR-07` | 02, 04, 07 |
| [ADR-012](./ADR-012-opt-in-goal-reconciliation-architecture.md) | `opt-in-goal-reconciliation-architecture` | 02 Durable Execution Engine | Accepted | RFC-007 | SD-06; `3.1.UR-02`; `3.2.UR-04`; `3.4.UR-08`; `3.6.UR-08`; `3.7.UR-06` (pre-scale comparative gate portion only; SD-20 remains separate); registers Proposed RFC #10; adds DF-15, DF-16 | 01, 02, 03, 04, 05, 06, 07 |
| [ADR-013](./ADR-013-evaluation-architecture-and-developer-trust-kpis.md) | `evaluation-architecture-and-developer-trust-kpis` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | None (direct decision) | SD-20; OWN-09; `3.7.PL-16`; `3.7.UR-03`; `3.7.UR-06` (distinguished from continuous production eval); OOS-06 (honored); adds DF-17 | 03, 06, 07 |
| [ADR-014](./ADR-014-resilience-retry-ownership-and-local-cooldowns.md) | `resilience-retry-ownership-and-local-cooldowns` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | RFC-002 | BD-10; CF-03; `3.3.UR-02`; BD-01 (consumed as resolved); OWN-10 (retryability/disposition dimension only); adds DF-18 | 01, 02, 03, 04, 07 (05, 06 consumers) |
| [ADR-015](./ADR-015-token-broker-custody-and-pluggable-credential-exchange.md) | `token-broker-custody-and-pluggable-credential-exchange` | 04 Tool & Capability Registry | Accepted | RFC-201 | SD-08; CF-05; `3.4.UR-03`; BD-05 (credential-delegation dimension); aligns DF-06, DF-13; P14 | 02, 04, 06, 07 |
| [ADR-016](./ADR-016-out-of-process-voice-worker-and-extension-points.md) | `out-of-process-voice-worker-and-extension-points` | 06 Backstage Control Plane | Accepted | RFC-008 | SD-05; `3.2.UR-03`; `3.3.UR-03`; `3.6.UR-03`; adds DF-20, DF-21 | 02, 03, 06, 07 |
| [ADR-017](./ADR-017-advanced-builder-primitives-streaming-and-version-migrations.md) | `advanced-builder-primitives-streaming-and-version-migrations` | 01 Workflow Authoring & Graph Definition SDK | Accepted | None (direct decision) | SD-15; `3.1.UR-01`; BD-03 (consumed as resolved) | 01, 02, 06, 07 |
| [ADR-018](./ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md) | `public-stable-surfaces-and-upgrade-evidence-bar` | 01 Workflow Authoring SDK | Accepted | None (direct decision) | SD-19; CD-15; `3.1.PL-05`; `3.2.PL-08` (resolves RFC-001 Q2/Q10 and RFC-200 Q5) | 01, 02, 04, 05, 06, 07 |
| [ADR-019](./ADR-019-portable-core-and-controlled-middleware.md) | `portable-core-and-controlled-middleware` | 07 Cross-Cutting NFRs/Security/Observability | Accepted | RFC-001 | BD-08; BD-11; CF-04 (remaining middleware/extension portion of `3.1.UR-06`; tracing-hook portion resolved by ADR-003); `3.3.UR-07`; `3.6.PL-12` (zone placement constraint); `3.7.PL-17` (architecture lint gate rules) | 01, 02, 03, 06, 07 |
| [ADR-020](./ADR-020-control-plane-and-worker-topology.md) | `control-plane-and-worker-topology` | 02 Durable Execution Engine | Accepted | RFC-200 | BD-04; CF-01 (with SD-02); RFC-002 Q15 (revision pinning per attempt); `3.1.PL-01` (`.compile()` split); `3.2.PL-01`; `3.2.PL-13`; `3.2.PL-16`; `3.2.UR-01` (worker-topology half); `3.6.PL-01`; `3.6.PL-09.1`; `3.7.PL-11` | 01, 02, 04, 05, 06, 07 |
| [ADR-021](./ADR-021-tenant-principal-identity-and-delegation.md) | `tenant-principal-identity-and-delegation` | 02 Durable Execution Engine | Accepted | RFC-201 | BD-05; OWN-12; Q1–Q17; `3.2.PL-17`; `3.6.PL-20`; `3.4.PL-08`; `3.6.PL-07`; `3.6.PL-11`; `3.6.UR-07`; `3.7.PL-06`; `3.7.PL-12` | 01, 02, 03, 04, 05, 06, 07 |
| [ADR-022](./ADR-022-direct-postgres-driver-over-backstage-database-manager.md) | `direct-postgres-driver-over-backstage-database-manager` | 05 Context, Memory & RAG | Accepted | None (direct decision) | SD-02 (persistence driver & role-isolation dimension) | 02, 04, 05, 06, 07 |
| [ADR-023](./ADR-023-backstage-prompt-context-plugin-vs-capability-tools.md) | `backstage-prompt-context-plugin-vs-capability-tools` | 06 Backstage Control Plane | Accepted | None (direct decision) | ADR-007; ADR-015; ADR-020 | 02, 03, 04, 05, 06 |
| [ADR-024](./ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md) | `token-broker-wire-grant-semantics-and-secret-envelope-isolation` | 04 Tool & Capability Registry | Accepted | None (direct decision) | ADR-015; ADR-021 | 02, 04, 07 |
| [ADR-025](./ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md) | `protocol-generic-provider-instance-registry-and-oauth2-dialects` | 04 Tool & Capability Registry | Accepted | None (direct decision) | ADR-015; ADR-021; ADR-024 | 02, 04, 06, 07 |
| [ADR-026](./ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md) | `pluggable-enterprise-token-brokers-v1-roster-and-service-seeding` | 04 Tool & Capability Registry | Accepted | None (direct decision) | ADR-015; ADR-021; ADR-025 | 02, 04, 05, 06, 07 |
| [ADR-027](./ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md) | `backstage-hosted-oauth-consent-and-callback-boundary` | 04 Tool & Capability Registry | Accepted | None (direct decision) | ADR-015; ADR-021; ADR-026 | 04, 06, 07 |

## What Belongs in an ADR

 If a decision satisfies **two or more** of the criteria below, it belongs in an `ADR-###`:

- **High Cost of Reversal:** Changing your mind six months from now requires rewriting multiple subsystems, migrating persisted Temporal workflow histories/PostgreSQL governed memory schemas, or breaking Backstage plugin contracts.
- **Cross-Subsystem Coupling (`BD-##` / `OWN-##`):** Two or more of the 7 subsystems must agree on a runtime contract, data format, or source of truth.
- **Non-Obvious Trade-offs Rejected:** There were multiple viable architectural options, and future engineers will otherwise ask *"Why didn't we just do X?"* and accidentally re-introduce a flaw.
- **Security, Compliance, or Determinism Invariants:** The choice enforces a platform-wide guarantee (e.g., Temporal replay determinism, ZDR routing rules, or never persisting ephemeral tokens into PostgreSQL governed memory).

### ADR Lifecycle (`Status` field)

| Status | Meaning |
| :--- | :--- |
| `Accepted` | Binding architectural decision; active across all subsystem specs |
| `Superseded → ADR-###` | Replaced by a newer ADR; retained for historical context |
| `Deprecated` | No longer applicable due to scope removal (`DF-##`) |

## Entry Template

Copy this structure for each accepted decision. Keep fields in this order.

```markdown
# ADR-###: <Decision title>

- **Status:** Accepted
- **Date:** <YYYY-MM-DD>
- **Originating Subsystem:** <NN subsystem-name>
- **Impacted Subsystems:** <NN subsystem-name, NN subsystem-name, or `None`>
- **Source RFCs:** <RFC-###, RFC-###, or `None (direct decision)`>
- **Related Candidates:** <BD-##, OWN-##, CF-##, SD-##, or `None`>
- **Dependent REQ IDs:** <REQ-###, REQ-###, or `None yet`>
- **Supersedes:** <ADR-### or `None`>

## Context

<The architectural boundary, constraints, and why a decision was needed.>

## Decision

<The chosen approach, stated clearly enough to govern dependent requirements.>

## Alternatives Considered

1. **<Option A>** — <Benefits and costs/risks; why it was not selected.>
2. **<Option B>** — <Benefits and costs/risks; why it was not selected.>

## Consequences

<System-wide consequences, constraints, and follow-up requirements.>

## Sources

- `docs/discovery/<file>.md` — §<Heading>
```
