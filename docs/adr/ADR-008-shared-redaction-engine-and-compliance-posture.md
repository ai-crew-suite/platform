# ADR-008: Shared Redaction Engine and Compliance Posture

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 07 Cross-Cutting NFRs / Security / Observability
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)
- **Related Candidates:** **BD-09** (resolves); **CF-02** (resolves); **OWN-03** (resolves); **SD-14** (resolves); adds **DF-10** (reversible/ephemeral tokenization), **DF-11** (DSSE attestation), **DF-12** (automated PITR/DR drill orchestration), **DF-13** (customer-managed BYOK key-rotation workflows)
- **Dependent REQ IDs:** REQ-004, REQ-007–REQ-013, REQ-019–REQ-020, REQ-024, REQ-027, REQ-045, REQ-051, REQ-056, REQ-100–REQ-105, REQ-114, REQ-119, REQ-125, REQ-127–REQ-128, REQ-131, REQ-134, REQ-210, REQ-238, REQ-301–REQ-304, REQ-306–REQ-310, REQ-316–REQ-320, REQ-322–REQ-323, REQ-325–REQ-330, REQ-333, REQ-405, REQ-411–REQ-412, REQ-416, REQ-426–REQ-427, REQ-509, REQ-512–REQ-513, REQ-516–REQ-518, REQ-520–REQ-523, REQ-533–REQ-534, REQ-540, REQ-604, REQ-606, REQ-610, REQ-616, REQ-621, REQ-623–REQ-624, REQ-626, REQ-628, REQ-630–REQ-633, REQ-635
- **Supersedes:** None

## Context

CF-02 recorded a direct conflict: 03 §Reversible PII / PHI Tokenization Proxy proposes a reversible session-scoped tokenization proxy in `ModelExecutor`, while 07 §Irreversible Egress Redaction & Ban on Re-Identification Vaults explicitly bans reversible vaults. BD-09 generalized this: where does redaction live across `ModelExecutor`, `CapabilityGateway` outputs, SSE egress, telemetry, and persistence — and is it one engine or one scanner per boundary? OWN-03 recorded the ownership split: "07: policy and guarantees. Each subsystem: its own enforcement point." SD-14 asked which compliance regimes (SOC-2, HIPAA, FINRA) are launch claims versus designed-for, including WORM archival, DSSE attestation, PITR/DR drills, and BYOK. ADR-006 and ADR-007 explicitly deferred WORM/ack-mode/compliance posture and redaction-policy internals to this decision.

Settled inputs: no secrets cross any boundary (CD-08); invalid configuration fails boot (CD-14); span redaction before serialization is already decided (ADR-003); the gateway redaction handoff and governance audit events are defined (ADR-007); the `AuditLogSink` append-only interface boundary and the mandatory pre-persistence gate are defined (ADR-006).

## Decision

1. **V1 redaction is irreversible-only (`STRICT_REDACT`), with the tokenization seam preserved.** Matched secrets, PII/PHI, and sensitive topology are masked in place with deterministic typed placeholders (`[REDACTED:SECRET]`, `[REDACTED:PII]`, `[REDACTED:TOPOLOGY]`, `[REDACTED:<RULE_ID>]`). There are zero restoration vaults or mapping tables in V1. Reversible tokenization (`EPHEMERAL_TOKENIZE`) is **deferred as DF-10** because its edge cases — Temporal retry/worker-restart map loss versus persisting a sensitive re-identification vault, SSE chunk-split placeholders, and LLM alteration of placeholders — are disproportionate to day-one value; irreversible mode solves the overwhelming majority of real-world leakage with zero vault liability. `RedactionEngine` retains the `mode` parameter (any non-`STRICT_REDACT` value fails closed at boot and call time) and the structured placeholder grammar so tokenization can be added post-launch without rewriting boundary adapters.

2. **One centralized `RedactionEngine` (owned by subsystem 07) consumed by five thin boundary adapters (OWN-03).** The engine compiles at startup: a mandatory non-overridable baseline (curated Gitleaks rules in linear-time `re2` form, `@redactpii/node` baseline PII patterns, entropy detection), operator `app-config.yaml` / `config.d.ts` rules (widen-never-weaken — they may only add restrictions), and declarative driver `RedactionRuleManifest`s (`globalPatterns`, `structuredPaths` via `jsonpath-plus`, `entropyAllowlist`). Policy actions are destination-specific: `REDACT`, `REJECT_WRITE`, `BLOCK_EGRESS`; opaque/provider-signed parts that cannot be inspected are stripped or blocked, never forwarded on assumption. The five mandatory adapters — each owned by its own subsystem, none re-implementing detection — are: **(1)** `CapabilityGateway` output & argument gate, **(2)** `ModelExecutor` egress & ingress gate (`wrapLanguageModel` `transformParams` / `wrapStream`), **(3)** pre-persistence & embedding gate (`SessionStore`, PostgreSQL governed memory, `@vectorstores`, `ArtifactSink`, plus `tenantId`-scoped envelope encryption per `3.7.PL-13`, distinct from Temporal's payload codec), **(4)** `EventBroker` SSE stream gate (`fast-redact` fast path + engine, before any workflow transformer hooks), and **(5)** the OTel `SpanProcessor` & log gate (`onEnd(span)`, per ADR-003).

3. **Compliance posture at launch: "Designed-For Regulated Deployments" (SD-14).** V1 ships operationally complete, policy-configurable technical controls designed for SOC-2 / HIPAA / FINRA *environments* — irreversible boundary redaction, the WORM audit pipeline, separation of duties, tenant isolation, envelope encryption, ZDR/sovereign routing configuration, retention, and erasure — while making **no formal regulatory certification claims**. Certification is a property of a deployment (hosting, KMS, BAAs/DPAs, governance), not of the platform artifact. Requirements, docs, and UI MUST use "designed for regulated deployments" phrasing and MUST NOT assert certification. ZDR routing depth (`3.3.UR-04.2`) remains a subsystem-03 design item informed by this posture.

4. **The `AuditLogSink` is a policy-driven WORM pipeline with two distinct acknowledgment states.** Architecture: `Security Event → Durable Audit Ingestion (PostgreSQL append-only + transactional outbox) → Protected WORM Archive (e.g., S3 Object Lock) → Queryable SQL Operational View`. The acknowledgment tiers `durably_recorded` and `worm_protected` are never conflated; a durable intake write is never reported as WORM-complete. The event taxonomy covers **Authorization**, **Approvals** (ADR-007 lifecycle), **External Effects** (separate intent and outcome/uncertain-outcome records), **Credentials** (usage/changes only — never token values), **Administration**, and **Audit-System Health**. Failure handling is risk-based: mandatory intent classes fail closed when intake or required WORM acknowledgment fails; post-effect recording failures surface uncertain/pending outcomes for reconciliation rather than blind-retried effects; completeness is verified via producer sequence IDs, transactional outbox handoff, archive receipts, and scheduled gap reconciliation. Compliance-grade WORM implementations live in provider modules, never in core packages.

5. **Three heavyweight assurance automations are deferred with seams preserved.** **DF-11** DSSE attestation (beyond ADR-004's SHA-256 skill-pack pinning; the audit envelope accommodates a later signature field), **DF-12** automated PITR/DR drill orchestration (archive layout and key-version retention stay drill-compatible), and **DF-13** customer-managed BYOK key-rotation workflows (beyond standard `tenantId`-scoped KMS envelope keys; the `3.7.PL-13` seam carries key-version metadata).

The normative interfaces, failure modes, and verification requirements are defined by RFC-004.

## Alternatives Considered

1. **Reversible session-scoped tokenization at launch (03 §Reversible PII / PHI Tokenization Proxy)** — Preserves round-trip fidelity for follow-up turns. Rejected for launch: in-memory maps die with workers (Temporal retries break detokenization), persisting maps creates a sensitive re-identification vault, SSE chunk boundaries split placeholders, and LLMs alter placeholders, breaking round trips or cross-mapping entities. Deferred as DF-10 with the mode seam and placeholder grammar preserved.

2. **Per-subsystem independent scanners** — No cross-subsystem dependency. Rejected: five drifting rule sets, duplicated maintenance, and inconsistent guarantees — exactly the duplication OWN-03 flags. One engine with thin adapters keeps policy singular while enforcement stays local.

3. **Single egress proxy as the only enforcement point** — One choke point. Rejected: it cannot see pre-persistence, in-cluster, or telemetry flows, cannot apply driver manifests or structured paths, and a proxy bypass is a total bypass. Boundary adapters provide the required defense-in-depth.

4. **Claim formal compliance certification at launch** — Marketing simplicity. Rejected: certification is a property of a deployment (hosting, KMS, BAAs/DPAs, procedures), not of the platform artifact; claiming it would be false for most deployments and would force heavyweight per-release audit scope.

5. **Exclude regulated data entirely at launch** — No compliance surface. Rejected: contradicts the `regulated` data class already in the capability taxonomy and the IDP use cases the platform serves.

6. **SQL-only append-only audit store (no WORM tier), or WORM-first with no operational view** — Rejected: SQL-only lets a compromised or rogue admin tamper with the only copy; WORM-first makes object-lock storage the query path and puts archive latency on every hot-path event. The two-store pipeline with two acknowledgment states gets fast queries and verifiable non-repudiation.

## Consequences

- Subsystem 07 owns `RedactionEngine` (rules, baseline, policy semantics) and the WORM audit standard; 03/04/05/06 own exactly their boundary adapter; 05 owns the audit intake store; 06 owns the policy `config.d.ts` surface and operator views. OWN-03 is closed with "07: policy and guarantees; each subsystem: its own enforcement point" made contractual.
- Any `EPHEMERAL_TOKENIZE` configuration or call path fails closed until DF-10 is lifted; the reversible proxy design in discovery 03 is historical context only at launch.
- Drivers MAY ship `RedactionRuleManifest`s; manifests and operator rules are boot-validated and may never weaken the baseline (CD-14).
- The ADR-006/RFC-501 "Proposed RFC #7" deferrals (WORM durability, acknowledgment modes, compliance posture) and the ADR-007/RFC-400 redaction-policy internals are now settled here; `3.7.PL-05` requirements must implement the two-acknowledgment pipeline.
- No requirement, document, or UI may assert regulatory certification; "designed for regulated deployments" is the only approved posture phrasing, enforced by posture lint in the verification suite.
- DF-10–DF-13 are the only valid bases for `Scope: Deferred` on tokenization, DSSE attestation, PITR/DR drill automation, and BYOK rotation; their preserved seams (mode parameter, envelope signature field, drill-compatible archive layout, key-version metadata) are launch constraints.
- SD-08 (Token Broker custody — resolved by [ADR-015](./ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)) is closed; `3.4.UR-05.2` (`regulated` cache rule) remains open with its own owner; SD-14 no longer blocks subsystem 07 or any redaction/audit requirement.

## Sources

- `docs/rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md` — normative contracts, trade-off analyses, and verification requirements
- `docs/requirements/RELEASE-SCOPE.md` — BD-09, CF-02, OWN-03, SD-14, DF-10–DF-13
- `docs/PLANNING.md` — Proposed RFC #7 grouping
- `docs/discovery/03-agent-reasoning-runtime.md` — §`ModelExecutor` Outbound Egress Redaction Gate; §Reversible PII / PHI Tokenization Proxy in `ModelExecutor`; §Multi-Pass Secret, Credential & PII Egress Redaction Pipeline
- `docs/discovery/04-tool-and-capability-registry.md` — §`CapabilityGateway` Post-Execution Output Redaction Gate
- `docs/discovery/05-context-memory-and-rag.md` — §Pre-Persistence Vector & Checkpoint Redaction Gate
- `docs/discovery/06-backstage-control-plane.md` — §Backstage Configuration Surface for Redaction (`ai.redaction.*`); §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`)
- `docs/discovery/07-nfrs-security-observability.md` — §Configurable Redaction Policy & Credential Value Scanning; §Irreversible Egress Redaction & Ban on Re-Identification Vaults; §Immutable Append-Only Audit Logging Standard (`AuditLogSink`); §FINRA / SOC-2 Non-Repudiation Audit Standard; §Write-Segregated Compliance Ledger & WORM Retention Governance; §Cross-Store Point-in-Time Recovery (PITR), WORM Backups & Monthly DR Restore Drills; §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation; §Data-Sensitivity Model Routing & BYOK Enclave Enforcement; §Capability Invocation Audit Schema & Catalog Skew Alerting
- `docs/adr/ADR-003-otel-genai-observability-and-optional-langfuse.md` — span redaction before serialization
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — `AuditLogSink` boundary and the SD-14 deferral
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — gateway redaction handoff and governance audit events
