# ADR-007: Capability Governance and Approval Authority

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)
- **Related Candidates:** **BD-07** (resolves); **CF-09** (resolves); **CF-13** (resolves); **SD-13** (resolves); **OWN-04** (resolves); **OWN-06** (authority/security portion only — lifecycle orchestration and budget roll-up resolved by [ADR-009](./ADR-009-finops-accounting-currency-and-budget-invariants.md) / RFC-005); `3.4.UR-01` (resolves); adds **DF-09** (multi-approver / multi-stage quorum chains)
- **Dependent REQ IDs:** REQ-014–REQ-016, REQ-033, REQ-103–REQ-105, REQ-110–REQ-111, REQ-120, REQ-125, REQ-127, REQ-129–REQ-130, REQ-133, REQ-202, REQ-215, REQ-218, REQ-223, REQ-229, REQ-300, REQ-302, REQ-304, REQ-306, REQ-312–REQ-314, REQ-316–REQ-317, REQ-327, REQ-330, REQ-333, REQ-400–REQ-403, REQ-405–REQ-410, REQ-419–REQ-421, REQ-425, REQ-428–REQ-429, REQ-606–REQ-607, REQ-609, REQ-613–REQ-614, REQ-626, REQ-630, REQ-635
- **Supersedes:** None

## Context

Four unresolved questions converged on one governance contract. CF-09 recorded four competing side-effect/autonomy taxonomies (`effect: read | write | destructive`, `READ | REVERSIBLE_STAGE | DESTRUCTIVE_MUTATION`, `READ | WRITE_LOW | WRITE_HIGH`, four-tier autonomy), each overloading one enum with several independent questions. SD-13 asked who holds approval-policy authority — Backstage Permission Policy, `AgentDefinition` manifests, or an external engine — while CF-13 recorded the tension between `PermissionsService`-only and mandatory OPA/Cedar/OpenFGA. OWN-04 left HITL approval ownership split across subsystems 01, 02, 04, 06, and 07. OWN-06 left child-run authority narrowing ambiguous between the execution engine and the capability registry.

Settled inputs constrain the decision: identity and tenancy are resolved (ADR-001 / RFC-201); workers are dedicated out-of-process pools (SD-02 / RFC-200); all non-deterministic I/O runs in Temporal Activities (CD-04 / RFC-002); artifact claim-checks and `RunStore` authority are settled (ADR-006 / RFC-501); tooling is native-only (CD-17 / OOS-03).

## Decision

1. **Orthogonal capability classification replaces every single-dimension risk enum.** `CapabilityDescriptor` carries fixed base fields — `effect` (`'read' | 'write'`), `reversibility` (`'reversible' | 'irreversible' | 'unknown'`), `mode` (`'sync' | 'async'`, describing external operation semantics, independent of Temporal Activity execution), `riskFloor` (`'low' | 'medium' | 'high'`), `standing` (`'user' | 'service:<scope>' | 'service+actor'`), `slotProvenance` (argument `source` `'runContext' | 'user' | 'model'` separate from validation `constraints`), `dataClass`, and `trustTier` (defaulting unknown external content to `untrusted_external`) — and policy derives the execution disposition (autonomous vs. approval-gated) from those fields plus invocation context. Organizations may register governed policy attributes and invocation-time context facts through a closed-world, boot-validated registry; capability/plugin authors MUST NOT lower mandatory risk floors, and unknown security-relevant attributes are treated as elevated risk. Expired or insufficient user credentials NEVER silently fall back to broader service credentials; the durable re-consent path applies (RFC-201).

2. **Central platform policy is the launch approval-policy authority, behind a pluggable `PolicyEvaluator` seam (SD-13, CF-13).** The native evaluator is backed by Backstage `PermissionsService` + validated `app-config` policy rules and sets mandatory organization-wide baselines. Team and workflow definitions sit in a layered cascade where they may **only add stricter restrictions/approvals**, never weaken or bypass mandatory platform gates. External policy engines (OPA / Cedar / OpenFGA) plug into the same async seam post-launch without rewriting `CapabilityGateway`; none is required at launch. Administrator kill switches sit at the absolute top of `CapabilityGateway` evaluation, are re-evaluated immediately before every `commit` / `invoke`, override cached permissions and prior HITL approvals, and fail closed.

3. **`CapabilityGateway` is the uniform dispatch point with two-phase guarded execution.** Every capability call (`ctx.tools.invoke`) traverses one pipeline: kill switches → cascade evaluation → capability allow-list (distinct from network egress domain allow-lists) → `(tenantId, principalId)` anti-IDOR resource check → standing/credential resolution → execution → output projection/redaction handoff → `ArtifactSink` offload. Mutating capabilities use `stage` / `commit` / `compensate` with declarative idempotency strategies (`naturally-idempotent`, `provider-key`, `reconcile-before-retry`, `manual-on-uncertainty`), stable logical keys derived from `(workflowId, runId, stepId, argsHash)` (never attempt numbers), and best-effort reverse-order saga compensation.

4. **Approvals are cryptographically bound and settle through a single-responder state machine.** At approval request time the gateway computes a SHA-256 digest over canonicalized arguments + target resource ID + `CapabilityDescriptor` version; at signal time it recomputes and rejects execution on any material change or TTL expiry (`modify` requires re-`stage` and a fresh digest). High-risk writes lacking a dry-run preview default to **approval allowed with a mandatory `"No dry-run preview available"` warning badge** (org-configurable to hard-block). Requests route to an eligible group/owner queue resolved via Backstage Catalog ownership claims and settle atomically by compare-and-swap on `status`/`version` in PostgreSQL: exactly one responder wins, double-clicks settle idempotently, and separation of duties (`approverPrincipalId !== requesterPrincipalId`) and responder permissions are verified at decision time. **Multi-approver / multi-stage quorum chains are deferred as `DF-09`**, preserving the `approvals: ApprovalRequirement[]` array seam in the HITL schema.

5. **Child runs inherit identity and can only narrow authority (OWN-06 authority/security portion).** A `ChildWorkflowDelegationSpec` must be validated before child start: the child's capability allow-list is a subset of the parent's effective post-cascade set, its permission ceiling, delegation depth cap, remaining budget allocation, and deadline are monotonically narrower than the parent's, and a tainted parent's child inherits `tainted = true`. Widening is a non-retryable contract violation. Budget roll-up accounting is resolved by [ADR-009](./ADR-009-finops-accounting-currency-and-budget-invariants.md) / RFC-005 (`reservedFromParent` sub-allocation, `rootRunId` roll-up, unspent return).

6. **`ctx.*` governance primitives are Activity stubs; audit schemas are fixed, WORM stays deferred.** `ctx.tools.invoke`, `ctx.permissions.authorize`, and `ctx.notifications.requestAction` execute as Temporal Activity stubs on out-of-process workers and bridge to Backstage services via `ctx.auth.getPluginRequestToken()` — never via shared in-memory process state. `CapabilityGateway.preflight()` reports standing and Token Broker grant availability for UI preflight (OAuth callback/CSRF mechanics remain with RFC-201; SD-08 resolved by [ADR-015](./ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)). Governance audit event schemas (denials, kill-switch interventions, approval lifecycle, invocations, digest mismatches, delegations) are emitted to `AuditLogSink` with identifiers and outcomes only; WORM durability, acknowledgement modes, and SD-14 compliance posture remain with Proposed RFC #7 (per ADR-006).

The normative interfaces, cascade semantics, failure modes, and verification requirements are defined by RFC-400.

## Alternatives Considered

1. **Adopt one legacy risk enum as canonical (e.g., `READ | WRITE_LOW | WRITE_HIGH`)** — Simple and close to the prototype. Rejected because it collapses reversibility, standing, and data class into one label and forces environment elevation and taint promotion into out-of-band special cases; that defect is exactly what CF-09 recorded.

2. **Free-form policy tags with no fixed classification fields** — Maximum flexibility. Rejected because unknown tags would silently mean "no constraint" (a low-risk default), there are no boot-validatable invariants, and drivers could rely on no field.

3. **Manifest/decentralized policy authority (workflow/agent definitions own their policy)** — Team autonomy. Rejected because a workflow could weaken organization change control and there would be no single accountable authority for mandatory baselines — the SD-13 hazard.

4. **External policy engine (OPA / Cedar / OpenFGA) required at launch** — One expressive policy language from day one. Rejected as mandatory because it adds a stateful policy service to every launch deployment and duplicates `PermissionsService` for the common case; retained as the first-class plug-in behind the `PolicyEvaluator` seam.

5. **Trust the approval signal payload as re-authorized state (no digest)** — No digest machinery. Rejected because the approved payload may drift from upstream reality across multi-day suspensions and `modify` would silently mutate beyond the reviewed action; the SHA-256 recompute binds the approval to the exact action.

6. **Fresh independent grant evaluation per child run, or inherit-all parent scope** — Rejected: a fresh grant could exceed the parent's narrowed scope and breaks the attribution chain; inherit-all hands sub-agents handling untrusted data full destructive authority (the confused-deputy scenario discovery warns against).

7. **Kill switches evaluated only at session negotiation** — Zero per-dispatch cost. Rejected because a kill switch must stop in-flight runs, including against cached permissions and already-granted approvals.

## Consequences

- The launch persistence and schema surface gains approval records (`ApprovalRequest` with `version` CAS, digest, queue, `approvals` array) and the governed policy-attribute registry; boot compiles and validates the capability catalog and policy schema (CD-14).
- Subsystem 01 owns the `.requireApproval()` DSL and delegation authoring surface; 02 owns suspension/resume, delegation validation, and saga/idempotency execution; 04 owns descriptors, the gateway pipeline, `PolicyEvaluator`, kill switches, and preflight; 06 owns approval queues/surfaces, CAS settlement, and admin policy APIs; 07 owns the SoD standard, audit verification, and anti-IDOR standard.
- The legacy taxonomies (`READ | REVERSIBLE_STAGE | DESTRUCTIVE_MUTATION`, `READ | WRITE_LOW | WRITE_HIGH`, four-tier autonomy) become derived dispositions, not normative enums; discovery sections using them are annotated accordingly.
- Every new provider or category registers descriptors against the orthogonal fields with zero core changes (CD-12); policy attributes extend only through the closed-world registry.
- `DF-09` defers multi-approver quorum chains; the `approvals: ApprovalRequirement[]` seam keeps the schema forward-compatible without launch implementation.
- OWN-06 is closed for its authority/security portion; lifecycle orchestration and budget roll-up accounting are resolved by [ADR-009](./ADR-009-finops-accounting-currency-and-budget-invariants.md) / RFC-005. SD-08 (Token Broker providers/custody — resolved by [ADR-015](./ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)), SD-11 (sandbox tier — resolved by [ADR-011](./ADR-011-trusted-plugin-distribution-and-execution-boundary.md)), and SD-14 (compliance posture, WORM) are closed with their current owners.

## Sources

- `docs/rfc/RFC-400-capability-governance-effects-and-delegated-authority.md` — normative contracts, trade-off analyses, and verification requirements
- `docs/requirements/RELEASE-SCOPE.md` — BD-07, CF-09, CF-13, SD-13, OWN-04, OWN-06, `3.4.UR-01`, DF-09
- `docs/PLANNING.md` — Proposed RFC #6 grouping
- `docs/discovery/01-workflow-authoring-sdk.md` — §`.requireApproval(name, config)` — Durable Human-in-the-Loop (HITL) Gate; §Explicit Child-Agent Delegation Primitives (P10)
- `docs/discovery/02-durable-execution-engine.md` — §Automatic Temporal Suspension on `DESTRUCTIVE_MUTATION` Capabilities; §Durable HITL Approval Suspension & TTL Enforcement; §Workflow Taint Tracking & Dynamic Risk Escalation; §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup (P10)
- `docs/discovery/04-tool-and-capability-registry.md` — §Provider-Independent Tool IDs & Effect Classification; §Tiered Autonomy by Reversibility & Blast Radius; §Four-Tier Progressive Autonomy; §Risk-Tiered Tool Policies, OBO Token Broker & Dry-Run Approval Previews; §Three-Tier Capability Side-Effect Risk Classification; §Layered Capability Policy Resolution Cascade; §Hybrid Auth Matrix & Two-Layer Provider-Agnostic Authorization; §Two-Phase Mutating `CapabilityDescriptor` Contracts; §Non-Overridable Top-of-Cascade Kill-Switch Evaluation; §Argument Slot Provenance
- `docs/discovery/06-backstage-control-plane.md` — §Backstage `PermissionsService` Integration & Separation of Duties; §Dynamic Enterprise Policy & Admin Kill-Switch Hooks; §Idempotent Approval Card Lifecycle & Expired-Link UX
- `docs/discovery/07-nfrs-security-observability.md` — §Separation of Duties & Anti-Self-Approval Compliance Control; §Anti-IDOR Resource-Scoped Access Control Standard; §Child-Run Zero-Trust Authorization & Provenance Audit (P10); §Shift-Left Policy-as-Code (`OPA` / `Conftest`); §Pending Compliance Sign-Offs
- `docs/adr/ADR-001-single-organization-tenancy.md` — tenant boundary
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — `ArtifactSink` authority and the SD-14 deferral
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — retry, idempotency, and saga semantics
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated workers and Activity boundary
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted identity, standing, and re-consent
