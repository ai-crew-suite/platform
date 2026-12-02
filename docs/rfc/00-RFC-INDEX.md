# RFCs - Design Proposal Index & Staging Log

**Status:** Active design index

This directory (`docs/rfc/`) holds deep-dive **Request for Comments (`RFC-###-<slug>.md`)** documents for architectural boundaries, cross-subsystem contracts, or conflicting discovery notes. An `RFC-###` is a **working design sandbox** used to compare architectures, draft TypeScript contracts / schemas, and align subsystem boundaries before graduating into one or more immutable `ADR-###` files during an `ADR_BATCH` pass.

## How Subsystem Passes Use `docs/rfc/`

1. **Check first.** Search `docs/adr/ADR-*.md`, the **Registry** table below, and [00-ADR-INDEX.md](../adr/00-ADR-INDEX.md) before creating a new RFC.
2. **Confirm it belongs here.** Use an RFC for a material architectural boundary, cross-subsystem contract, or technical trade-off. Product scope calls belong in `SD-##`; simple, low-risk local choices can be resolved during the relevant SUBSYSTEM pass.
3. **Allocate from your subsystem block.** Claim the next free `RFC-###` ID from the block table below and register it in the **Registry** table in the same pass.
4. **Link back.** Reference `RFC-###` in affected `REQ-###` **Links** fields (marking them `Scope: Undecided` while `Draft` or `In-Review`) and in [RELEASE-SCOPE.md](../requirements/RELEASE-SCOPE.md).
5. **Never** assign `ADR-###` numbers inside an RFC; `ADR-###` files are minted strictly during `ADR_BATCH` passes once an RFC reaches `Accepted`.

### RFC ID Blocks

| Block                 | Owner                         |
| :-------------------- | :---------------------------- |
| `RFC-001` - `RFC-099` | Cross-Cutting (`07`)          |
| `RFC-100` - `RFC-199` | 01 Workflow Authoring SDK     |
| `RFC-200` - `RFC-299` | 02 Durable Execution Engine   |
| `RFC-300` - `RFC-399` | 03 Agent Reasoning Runtime    |
| `RFC-400` - `RFC-499` | 04 Tool & Capability Registry |
| `RFC-500` - `RFC-599` | 05 Context, Memory & RAG      |
| `RFC-600` - `RFC-699` | 06 Backstage Control Plane    |

### RFC Lifecycle (`Status` field)

| Status | Meaning |
| :--- | :--- |
| `Draft` | Authoring in progress; open questions or trade-offs still being explored |
| `In-Review` | Complete technical pitch ready for cross-subsystem or PO sign-off |
| `Accepted → ADR-###` | Approved; distilled into `docs/adr/ADR-###-<slug>.md` during `ADR_BATCH` |
| `Rejected / Shelved` | Not pursued; retained for historical context on why the approach failed |
| `Superseded → RFC-###` | Replaced by a newer RFC before an ADR was finalized |

## Individual RFC File Template (`docs/rfc/RFC-###-<slug>.md`)

Copy this structure when creating a new file in `docs/rfc/`.

```markdown
# RFC-###: <Title>

- **Status:** Draft
- **RFC ID:** `RFC-###`
- **Originating Subsystem:** <NN subsystem-name>
- **Impacted Subsystems:** <NN subsystem-name, NN subsystem-name>
- **Related Candidates:** <BD-##, OWN-##, CF-##, SD-##, or `None`>
- **Related Capability Map IDs:** <3.x.UR-##, 3.x.PL-##, or `None`>
- **Dependent REQ IDs:** <REQ-###, REQ-###, or `TBD`>
- **Target ADR(s):** <`TBD` until `ADR_BATCH`, `ADR-###`, or `None (REQ-Only)`>

## 1. Problem Statement & Constraints

<Why this decision is needed now, what discovery notes/conflicts motivate it, and non-negotiable invariants.>

## 2. Proposed Architecture & Shared Contracts

<End-to-end flow, sequence diagram (if multi-subsystem), subsystem boundaries, and shared TypeScript interfaces/schemas.>

## 3. Alternatives Considered & Trade-offs

### Option A: <Name> (Recommended)

- **Pros:** ...
- **Cons / Risks:** ...

### Option B: <Name>

- **Pros:** ...
- **Cons / Risks:** ...

## 4. Failure Modes, Security & Operational Impact

<Temporal replay determinism, redaction/ZDR impact, RBAC/authorization, token/latency budgets, observability.>

## 5. Open Questions & Resolution Checklist

- [ ] <Specific question requiring PO or cross-subsystem sign-off before moving to `In-Review` / `Accepted`>

## 6. Subsystem Responsibility & Target REQ Mapping

<Completed once converged so downstream `SUBSYSTEM` passes know exactly which `REQ-###` contracts to write.>

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `<NN subsystem-name>` | <Single-sentence ownership boundary> | `REQ-xxx` |

## 7. Sources

- `docs/discovery/<file>.md` — §Heading
```

## Registry

| RFC ID | Slug | Owner | Status | Resolves (`BD`/`OWN`/`CF`/`SD`) | Target ADR |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [RFC-001](./RFC-001-portable-core-and-middleware.md) | `portable-core-and-middleware` | 07 Cross-Cutting | Draft | BD-08, BD-11, CF-04 (tracing-hook portion resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md), which also consumes this RFC's Decision C and resolved SD-12; `.extend()` / `.addInterceptor()` mechanics remain open; excludes CF-12) | [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) (Decision C only); further ADR TBD |
| [RFC-002](./RFC-002-determinism-retries-and-resilience.md) | `determinism-retries-and-resilience` | 07 Cross-Cutting | Draft | BD-01, BD-10, CF-03; OWN-10 (retryability dimension only). Coordinates BD-04, BD-05; feeds OWN-02 (resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / RFC-005) | TBD |
| [RFC-003](./RFC-003-skill-capability-pack-trust-lifecycle.md) | `skill-capability-pack-trust-lifecycle` | 04 Tool & Capability Registry (cross-cutting block; lifecycle spans 01, 03, 04, 05, 07) | Accepted → ADR-004 | SD-18; OWN-08; `3.1.UR-03`; `3.7.UR-05`. Converts Proposed RFC #13 from conditional to active | [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) |
| [RFC-004](./RFC-004-shared-redaction-policy-and-boundary-enforcement.md) | `shared-redaction-policy-and-boundary-enforcement` | 07 Cross-Cutting | Accepted → ADR-008 | BD-09; CF-02; OWN-03; SD-14. Registers planning Proposed RFC #7; adds DF-10 (reversible tokenization), DF-11 (DSSE attestation), DF-12 (PITR/DR drills), DF-13 (BYOK rotation); consumes ADR-003, ADR-006 / RFC-501, ADR-007 / RFC-400 | [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) |
| [RFC-005](./RFC-005-budgets-and-finops-accounting.md) | `budgets-and-finops-accounting` | 07 Cross-Cutting | Accepted → ADR-009 | OWN-02; OWN-06 (budget roll-up & child lifecycle portion only; authority portion resolved by ADR-007 / RFC-400). Registers planning Proposed RFC #8; adds DF-14 (multi-currency FX conversion via `ExchangeRateProvider`); consumes RFC-002 (§2.9 settlement record), RFC-201, ADR-001, ADR-006 / RFC-501; keeps SD-20 (online evaluations) separate | [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) |
| [RFC-006](./RFC-006-canonical-run-event-and-stream-protocol.md) | `canonical-run-event-and-stream-protocol` | 06 Backstage Control Plane (cross-cutting block; contract spans 02, 03, 05, 06, 07) | Accepted → ADR-010 | BD-06; CF-08; `3.6.UR-01`. Registers planning Proposed RFC #9; consumes ADR-006 / RFC-501 (Redis ephemeral-only), ADR-008 / RFC-004 (SSE redaction gate), RFC-201, ADR-001, ADR-009 (typed `FINOPS_*` stream errors) | [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) |
| [RFC-200](./RFC-200-control-plane-worker-topology.md) | `control-plane-worker-topology` | 02 Durable Execution Engine | Draft | BD-04; CF-01 and SD-02 (resolved: dedicated out-of-process workers with an external Temporal service only). Answers RFC-002 Q15. Coordinates BD-02, BD-05, BD-06 (resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / RFC-006) | TBD |
| [RFC-201](./RFC-201-identity-and-tenant-context.md) | `identity-and-tenant-context` | 02 Durable Execution Engine | Draft | BD-05; OWN-12 (proposed owner split); CF-05 (architectural reconciliation; storage approval stays with SD-08). Options for SD-08; implements SD-01 through ADR-001; consumes resolved SD-03 for Mem0 tenant/principal scope isolation and resolved SD-09 for the native-only launch tooling boundary. Fills RFC-200 `RunEnvelope` identity slot and answers RFC-200 Q13. Excludes SD-13 policy authority | [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (tenancy only); further ADR TBD |
| [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md) | `capability-governance-effects-and-delegated-authority` | 04 Tool & Capability Registry | Accepted → ADR-007 | BD-07; CF-09; CF-13; SD-13; OWN-04; OWN-06 (authority/security portion only; budget roll-up resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / RFC-005); `3.4.UR-01`. Registers planning Proposed RFC #6; adds DF-09 (multi-approver quorum chains); consumes ADR-001, RFC-200, RFC-201, RFC-002, ADR-006 / RFC-501 | [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) |
| [RFC-500](./RFC-500-vector-stores-and-large-output-inspection.md) | `vector-stores-and-large-output-inspection` | 05 Context, Memory & RAG | Accepted → ADR-002 | CF-06 / `3.5.UR-02`; BD-02 (vector-backend dimension only); SD-17 (AST/code-graph indexing only → DF-08); SD-22 (semantic tool clustering only → OOS-04). Consumes resolved SD-03; adds DF-07; leaves BD-02, CF-07, and all other SD-17/SD-22 dimensions open | [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) |
| [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) | `execution-state-resume-and-memory-lifecycle` | 05 Context, Memory & RAG | Accepted → ADR-006 | BD-02 (remaining state/memory lifecycle); CF-11; CF-07; OWN-01; `3.5.UR-03`; `3.5.UR-04`; `3.2.UR-01` (checkpoint-authority half; worker-topology half resolved by SD-02 / RFC-200). Registers planning Proposed RFC #5; consumes resolved SD-03, ADR-001, ADR-002 / RFC-500, RFC-200, RFC-201; defers SD-14 (WORM archival, acknowledgement modes, compliance posture) to Proposed RFC #7 | [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md) |

**Governing tenancy invariant:** All current and upcoming RFCs must honor [ADR-001](../adr/ADR-001-single-organization-tenancy.md). In particular, RFC-001's mandatory identity/tenant middleware, RFC-002's tenant-scoped operation and ledger keys, RFC-200's admission/routing propagation, and RFC-201's resolver and credential contracts consume the accepted single-organization administrative-boundary model. This does not otherwise change their Draft status.

**Governing memory-launch invariant:** Resolved [SD-03](../requirements/RELEASE-SCOPE.md#resolved--sd-03-long-term-memory-mem0-at-launch) makes Mem0 a core platform dependency at launch, shipping governed cross-run long-term memory alongside short-term session/checkpoint state and stateless RAG. [RFC-501](./RFC-501-execution-state-resume-and-memory-lifecycle.md) (*Execution state, resume, and memory lifecycle*; formerly planning "Proposed RFC #5", a grouping number never used as an RFC ID) is registered and accepted into [ADR-006](../adr/ADR-006-state-resume-and-memory-lifecycle.md): it specifies Temporal as the sole execution/resume authority, the `RunStore` hybrid per-column ownership model, the retirement of `CheckpointStore` in favor of the `.checkpoint(name, data?)` milestone primitive, PostgreSQL as the durable system of record with Redis confined to ephemeral caching, the `ArtifactSink` / `ArtifactRef` claim-check envelope (no separate Blob/Artifact RFC is needed), the orthogonal memory taxonomy, tiered provenance write-gates, Temporal-backed asynchronous erasure, the upcaster registry, and retention sweepers — without reopening SD-03. WORM archival, audit acknowledgement modes, and compliance posture (SD-14) are settled by [RFC-004](./RFC-004-shared-redaction-policy-and-boundary-enforcement.md) (*Shared redaction policy and boundary enforcement*; formerly planning "Proposed RFC #7", a grouping number never used as an RFC ID), accepted into [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md). RFC-201 supplies the verified tenant/principal identity inputs. Every Mem0 memory namespace, vector partition, and retrieval/extraction operation must enforce `tenantId` and applicable `principalId` / scope boundaries under ADR-001 and RFC-201. A launch mode without Mem0 is explicitly out of scope.

**Governing vector-storage invariant:** [RFC-500](./RFC-500-vector-stores-and-large-output-inspection.md) is accepted into [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and resolves CF-06 / `3.5.UR-02`. `@vectorstores` is a core launch abstraction with `@vectorstores/postgres` (`pgvector`) as the default launch driver and pluggable alternative drivers; it is separate from Mem0's governed-memory collections and direct Backstage Catalog APIs. `.vectorSearch()`, `.vectorUpsert()`, embedding generation, artifact reads, chunking, and ranking execute in Temporal Activities, and every operation enforces verified `tenantId` isolation. Catalog/TechDocs semantic retrieval is DF-07, source-code/AST/code-graph indexing is DF-08, and semantic tool clustering is permanent non-goal OOS-04.

**Governing MCP-scope invariant:** Resolved [SD-09](../requirements/RELEASE-SCOPE.md#resolved--sd-09-mcp-at-launch) excludes Model Context Protocol (MCP) support in both directions as a permanent non-goal ([RELEASE-SCOPE §9 `OOS-03`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), not a deferral. All launch agent tools and external integrations are authored and executed through the platform-native tool/capability registry, driver abstractions, and Temporal Activity model. No RFC may add consumption of external MCP servers (local/stdio or remote/SSE/HTTP) or expose platform workflows, agents, tool registries, or capabilities as an MCP server, at launch or post-launch. [RFC-400](./RFC-400-capability-governance-effects-and-delegated-authority.md) (capability governance; formerly planning "Proposed RFC #6", accepted into [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md)) encodes this native-only tooling boundary: every capability call traverses `CapabilityGateway`'s policy cascade, and no MCP path may bypass gateway evaluation.

**Governing worker-topology invariant:** All current and upcoming RFCs must honor resolved **SD-02** and [RFC-200](./RFC-200-control-plane-worker-topology.md): the Backstage backend is a Temporal client only; all workflows and Activities execute in dedicated out-of-process worker pools connected to an external Temporal service. Local development uses the standard Temporal container in Docker Compose with the same separation. RFC-001 must preserve this composition-root and package boundary, RFC-002 must define retry/versioning behavior for dedicated workers, and RFC-201 must keep identity and credential exchanges across the process boundary. No RFC may introduce an embedded/co-located worker or bundled SQLite-backed Temporal-server fallback.

**Governing observability invariant:** Resolved [SD-12](../requirements/RELEASE-SCOPE.md#resolved--sd-12-langfuse) and [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md) make Langfuse an **optional OTel exporter target** with zero runtime dependency in the core platform. All current and upcoming RFCs must emit LLM/tool telemetry as W3C-propagated OpenTelemetry spans following the OTel GenAI Semantic Conventions (enriched with `tenantId`, `principalId`, `workflowRunId`, and `langfuse.trace.metadata.skillBundleVersion`), apply egress/span redaction before span serialization, correlate runs to traces via explicit OTel `traceId` metadata (never assuming Temporal `workflowId` equals a Langfuse `traceId`), and keep telemetry export from ever blocking, failing, or retrying Temporal activities. Runtime Langfuse SDK prompt fetching (`langfuse.getPrompt()`) and Langfuse-hosted LLM-as-a-judge evaluation pipelines are permanent non-goals (`OOS-05`, `OOS-06`). No RFC may introduce a parallel proprietary APM/tracing callback API in core; standard OTel instrumentation, domain child spans, Temporal OTel interceptors, and behavioral workflow middleware are permitted.

**Governing skill-supply-chain invariant:** Resolved [SD-18](../requirements/RELEASE-SCOPE.md#resolved--sd-18-skills-supply-chain), [RFC-003](./RFC-003-skill-capability-pack-trust-lifecycle.md), and [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) make Git-managed workspace files and GitOps skill bundles the **single source of truth for prompts and skills**. All current and upcoming RFCs must treat skill packs as executable dependencies: immutable Git commit-SHA / OCI-digest pinning (no floating branches or tags), SHA-256 content-hash verification at discovery and before runtime mounting (fail-closed on mismatch), the canonical `SKILL.md` + `scripts/` + `references/` + `assets/` layout with mandatory frontmatter (`name`, `description`, `compatibility`, `metadata`, `allowed-tools`), and scanner-neutral CI policy gates emitting SARIF/JSON blocking reports. Agent-authored skill changes are branch-and-PR only. Skill/prompt version analytics ride on OTel span attributes (`gen_ai.prompt.version`, `langfuse.trace.metadata.skillBundleVersion`) — never on a runtime prompt CMS.

**Governing server-side execution-boundary invariant:** Resolved [SD-10](../requirements/RELEASE-SCOPE.md#resolved--sd-10-local-and-browser-execution) and [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) make the platform strictly a **server-side / cloud-executed orchestration platform**. Workstation companion processes/daemons, hybrid cloud/local Temporal task queues (`local-node:*`), workstation presence/heartbeat registries and consent prompts, local-to-cloud task failover, `local-private` workstation model tiers, and headless/sandboxed browser automation capabilities are permanent non-goals ([RELEASE-SCOPE §9 `OOS-07`–`OOS-09`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), never planned and not deferred. **Conditional Proposed RFC #12** (*Hybrid cloud / local execution*, planning grouping number; never registered or assigned an RFC ID) is **dropped**: no RFC is drafted for this excluded scope. All current and upcoming RFCs must keep the task-queue taxonomy server-side only (RFC-200), resolve model routing to server-side centrally governed endpoints only, and use typed API drivers / allowlisted HTTP fetch — never browser automation — for external integrations; workstation-local tasks are served by local IDE coding agents. The server-side sandboxed container/microVM execution tier (SD-11) is a separate, unaffected scope decision.

**Governing FinOps invariant:** [RFC-005](./RFC-005-budgets-and-finops-accounting.md) (*Budgets and FinOps accounting*; formerly planning "Proposed RFC #8", a grouping number never used as an RFC ID) is accepted into [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) and resolves **OWN-02** and the budget roll-up / child lifecycle portion of **OWN-06**. All current and upcoming RFCs must honor its accounting invariants: decimal-safe integer micro-unit `Money` with an explicit ISO 4217 currency (never IEEE-754 `number`); same-currency V1 enforcement (`FINOPS_CURRENCY_MISMATCH`) with live FX conversion deferred as `DF-14` behind the preserved `ExchangeRateProvider` seam; two-phase `reserve` / `settle` keyed by `(tenantId, workflowId, runId, stepId, logicalAttemptId)` and idempotent across Temporal retries; `UNKNOWN` usage recorded with null tokens/cost, never coerced to zero, capped per run (`maxUnknownCallsPerRun`, `FINOPS_UNKNOWN_USAGE_LIMIT`); execution-time rate-card metering with immutable `rateCardVersion` snapshots and query-time `repriceWithCurrentRates` as a simulated read mode only; four hard run-limit dimensions (spend, tokens, steps, wall-clock) with mid-stream `AbortSignal` cutoff and `FINOPS_BUDGET_EXCEEDED`; and hierarchical child-workflow budget sub-allocation (`reservedFromParent`) with roll-up to `rootRunId`. SD-20 (online evaluations) remains a separate product scope decision, untouched by this RFC.

**Governing stream-protocol invariant:** [RFC-006](./RFC-006-canonical-run-event-and-stream-protocol.md) (*Canonical run-event and stream protocol*; formerly planning "Proposed RFC #9", a grouping number never used as an RFC ID) is accepted into [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) and resolves **BD-06**, **CF-08**, and `3.6.UR-01`. All current and upcoming RFCs must honor its stream contract: the public wire format is the versioned, Zod-validated `AgentStreamPart` discriminated union over standard SSE (`id: <cursor>`, `event: <part.type>`, `data: <JSON>`) — never the raw Vercel AI SDK UI Message Stream Protocol, which `ModelExecutor` translates inside the worker (stripping raw reasoning blocks); durable milestone events persist in PostgreSQL `run_events` with a strictly monotonic per-`runId` integer `seq`, while ephemeral deltas carry composite `<baseSeq>.<deltaIndex>` cursors and fan out over Redis Pub/Sub (or an in-process bus) as best-effort transport only (ADR-006); replay-to-live follows the subscribe-first, replay, dedupe, gapless-verify handover with `Last-Event-ID` resume; authorization is anti-IDOR before any emission; mid-stream failures surface as typed `run.error` frames with stable machine codes (including `FINOPS_*`); and every outbound part passes the ADR-008 `EventBroker` SSE redaction gate before serialization.
