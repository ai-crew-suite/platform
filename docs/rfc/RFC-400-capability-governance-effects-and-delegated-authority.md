# RFC-400: Capability Governance, Effects, and Delegated Authority

- **Status:** Accepted → ADR-007
- **RFC ID:** `RFC-400`
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 NFRs/Security/Observability. 05 (artifact persistence for staged previews and audit) consumes the contracts but doesn't define them.
- **Related Candidates:** **BD-07** (resolves); **CF-09** (resolves); **CF-13** (resolves); **SD-13** (resolves); **OWN-04** (resolves); **OWN-06** (authority/security portion only — child-run capability narrowing and zero-trust authorization; lifecycle orchestration and budget roll-up internals resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md)); `3.4.UR-01` (resolves). Registers planning **Proposed RFC #6** from `docs/PLANNING.md` (grouping number, not an RFC ID). Adds **DF-09** (multi-approver / multi-stage quorum chains).
- **Related Capability Map IDs:** `3.1.PL-01`, `3.1.PL-03`, `3.1.PL-09`; `3.2.PL-03`, `3.2.PL-06`, `3.2.PL-10`; `3.4.PL-01`, `3.4.PL-02`, `3.4.PL-05`, `3.4.PL-06`, `3.4.PL-09`, `3.4.UR-01`; `3.6.PL-03`, `3.6.PL-07`; `3.7.PL-05`, `3.7.PL-06`, `3.7.PL-07`.
- **Dependent REQ IDs:** REQ-001–REQ-002, REQ-014–REQ-016, REQ-033, REQ-036, REQ-103–REQ-105, REQ-107, REQ-110–REQ-111, REQ-120, REQ-125, REQ-127, REQ-129–REQ-131, REQ-133, REQ-135, REQ-137, REQ-202, REQ-215, REQ-218, REQ-220, REQ-222–REQ-223, REQ-225, REQ-228–REQ-229, REQ-235, REQ-300, REQ-302–REQ-304, REQ-306, REQ-311–REQ-317, REQ-327–REQ-330, REQ-333, REQ-400–REQ-410, REQ-412, REQ-419–REQ-421, REQ-425, REQ-428–REQ-429, REQ-506, REQ-513, REQ-601–REQ-604, REQ-606–REQ-607, REQ-609, REQ-613–REQ-624, REQ-626, REQ-628–REQ-635
- **Target ADR(s):** [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md)

## 1. Problem Statement & Constraints

### 1.1 Resolution

BD-07, CF-09, CF-13, SD-13, OWN-04, the authority/security portion of OWN-06, and `3.4.UR-01` are resolved by ADR-007 and this RFC. This document is the registered form of planning **Proposed RFC #6** (*Capability governance, effects, and delegated authority*). The platform adopts an orthogonal side-effect/risk classification on `CapabilityDescriptor`, a central-first layered policy cascade behind a pluggable `PolicyEvaluator` seam, two-phase guarded execution with cryptographically bound approvals, a single-responder HITL settlement state machine, and strictly monotonic child-run authority narrowing. This RFC is normative for the contracts it specifies.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** in this document are normative. TypeScript blocks define contract shape; concrete source-file layout remains an implementation concern under CD-03.

### 1.2 Non-negotiable invariants

| Reference | Required constraint |
| :-- | :-- |
| CD-04, RFC-002 | Deterministic workflow code performs no policy, credential, capability, or network I/O. Every gateway evaluation and execution executes inside Temporal Activities with RFC-002 retry and idempotency behavior. |
| CD-07, ADR-001, RFC-201 | `tenantId` / `principalId` are resolved server-side from the trusted run/caller binding; authorization uses `PermissionsService` with fail-closed denials and no anonymous fallback. |
| CD-08 | No raw secrets or live credentials in workflow state, approval payloads, or history. Approval payloads carry references and digests only. |
| CD-12 | New providers for an existing category require zero core changes; provider IDs are open strings. Policy must not switch on provider identity. |
| CD-13, CD-14 | No runtime "define your own extension point" escape hatch; invalid descriptors, policy configuration, or registrations fail boot. |
| SD-02, RFC-200 | `ctx.*` governance primitives execute as Activity stubs on out-of-process workers, bridging to Backstage services rather than shared process state. |
| CD-17, OOS-03 | All tools and integrations flow through the native capability registry and `CapabilityGateway`; no MCP path may bypass gateway evaluation. |
| ADR-006, RFC-501 | Staged previews and large capability outputs persist through `ArtifactSink` and cross workflow boundaries only as opaque `ArtifactRef` handles. |
| SD-09 | Kill switches override cached permissions and prior approvals; they are never weakened by any lower cascade layer. |

### 1.3 Ownership boundary

| Concern | Canonical owner |
| :-- | :-- |
| Static capability classification (`CapabilityDescriptor` base fields) | 04 Capability Catalog (immutable, boot-compiled) |
| Policy authority and evaluation (`PolicyEvaluator`, cascade, kill switches) | 04 `CapabilityGateway` (central platform policy), consuming 07 policy standards |
| When approval is required (risk evaluation from classification + context) | 04 `CapabilityGateway` via `PolicyEvaluator` |
| Approval suspension state machine (signal, TTL, resume) | 02 Temporal workflow + Activity boundary |
| Approval surfaces, queues, and settlement API | 06 Backstage control plane |
| Approval audit, separation-of-duties standard, compliance verification | 07 cross-cutting |
| Child-run capability narrowing contract | 04 (narrowing evaluation) with 02 (delegation mechanics) and 01 (authoring surface) |
| Credential standing / Token Broker mechanics | 04 Token Broker (RFC-201; day-one providers resolved by [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md): GitHub and Atlassian `user`-standing adapters) |
| Budget roll-up and child-run spend aggregation | Resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md) (consumed, not defined here) |

### 1.4 Scope limits

This RFC does not choose Token Broker day-one providers or refresh-token custody (resolved by [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md) for SD-08 / RFC-201), OAuth consent callback and CSRF mechanics (RFC-201), redaction-policy internals (Proposed RFC #7), WORM archival or launch compliance posture (SD-14 → Proposed RFC #7), budget ledger internals (OWN-02 → resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md)), sandbox isolation tiers (SD-11 — since resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md)), or the run-event stream protocol (BD-06). Multi-approver / multi-stage quorum chains are explicitly deferred as **DF-09** with a preserved schema seam (§2.7). It resolves SD-13 as a launch-authority decision (central platform policy) without mandating an external policy engine at launch (CF-13).

## 2. Proposed Architecture & Shared Contracts

> This section is normative following acceptance into ADR-007. The heading retains the standard RFC template name.

### 2.1 Orthogonal capability classification (BD-07, CF-09, `3.4.PL-01`, `3.4.UR-01`)

CF-09 recorded four competing single-dimension taxonomies (`effect: read | write | destructive`, `READ | REVERSIBLE_STAGE | DESTRUCTIVE_MUTATION`, `READ | WRITE_LOW | WRITE_HIGH`, four-tier autonomy). They conflict only because each overloads one enum with several independent questions. The platform instead separates static capability metadata into **orthogonal base fields** on `CapabilityDescriptor`, with policy (not the enum) combining them into execution dispositions:

```typescript
export interface CapabilityDescriptor {
  /** Provider-neutral stable ID (CD-12), e.g. 'scm:open-pull-request'. */
  readonly capabilityId: string;
  /** Immutable descriptor revision; changes mint a new version. */
  readonly version: string;
  /** Canonical category ID (CD-16). */
  readonly category: string;

  // ---- Orthogonal base dimensions (static, author-declared, boot-validated) ----
  /** Whether the capability mutates any state outside the run. */
  readonly effect: 'read' | 'write';
  /** Whether the mutation can be undone through a declared compensate path. */
  readonly reversibility: 'reversible' | 'irreversible' | 'unknown';
  /** External operation semantics, independent of Temporal Activity execution. */
  readonly mode: 'sync' | 'async';
  /** Minimum baseline risk; policy may only elevate, never lower. */
  readonly riskFloor: 'low' | 'medium' | 'high';
  /** Authority standing, decoupled from credential mechanism. */
  readonly standing: 'user' | `service:${string}` | 'service+actor';
  /** Per-argument provenance and validation, enforced deterministically. */
  readonly slotProvenance: Readonly<Record<string, ArgumentSlot>>;
  /** Data classification driving redaction, caching, and routing rules. */
  readonly dataClass: 'public' | 'internal' | 'confidential' | 'regulated';
  /** Provenance of the capability's output; unknown external content is untrusted. */
  readonly trustTier: 'verified_catalog' | 'untrusted_external';

  // ---- Execution contracts ----
  readonly idempotency: IdempotencyStrategy;
  readonly twoPhase?: TwoPhaseContract;
  /** Governed organization-registered extension attributes (§2.1.2). */
  readonly policyAttributes?: Readonly<Record<string, string>>;
  readonly inputSchema: unknown;   // Zod schema — canonical, un-relaxed (§2.1.4)
  readonly outputSchema: unknown;  // Zod schema
}

/** Canonical schema invariant (§2.1.4): `inputSchema` above is the canonical,
    un-relaxed Zod contract. Provider-specific wire normalization
    (`cleanToolSchemaForProvider`, `03 §Provider-Specific Tool JSON Schema
    Sanitization` and `04 §Provider-Specific JSON Schema Sanitization`) is
    strictly a model-facing formatting adaptation; `CapabilityGateway` MUST
    always validate incoming arguments against this canonical `inputSchema`
    (see §2.3). Any normalization that cannot preserve required semantic
    constraints fails closed at adapter registration. */

export interface ArgumentSlot {
  /** Who may supply the value. 'runContext' values come only from the trusted
      execution context; model-supplied values for these slots are rejected. */
  readonly source: 'runContext' | 'user' | 'model';
  /** Validation constraints (allow-lists, schemas) applied before dispatch. */
  readonly constraints?: unknown;
}

export type IdempotencyStrategy =
  | 'naturally-idempotent'
  | 'provider-key'
  | 'reconcile-before-retry'
  | 'manual-on-uncertainty';

export interface TwoPhaseContract {
  readonly stage: boolean;
  readonly commit: boolean;
  readonly compensateCapabilityId?: string;
}
```

#### 2.1.4 Canonical un-relaxed `inputSchema` & provider wire-normalization boundary (C14, additive)

`CapabilityDescriptor.inputSchema` is the canonical, un-relaxed Zod contract and the single validation authority for capability arguments. Provider-specific JSON Schema normalization (`cleanToolSchemaForProvider` — OpenAI Strict Mode, Anthropic, Gemini wire limits; see `03 §Provider-Specific Tool JSON Schema Sanitization (cleanToolSchemaForProvider)` and `04 §Provider-Specific JSON Schema Sanitization (cleanToolSchemaForProvider)`) is strictly a model-facing formatting adaptation inside the provider adapter boundary: it MUST NOT redefine, relax, or replace the canonical schema. `CapabilityGateway` (§2.3) MUST always validate incoming arguments against the canonical un-relaxed `inputSchema` before policy/driver execution, returning structured Zod validation error feedback so the model self-corrects without failing the workflow (existing `ValidationError` `toolResult` loop, `04`). Any provider wire normalization that cannot preserve required semantic constraints (e.g., `required`, `additionalProperties`, enum/format constraints the canonical schema mandates) MUST fail closed at adapter registration — the capability is not exposed to that provider family until a constraint-preserving normalization exists. This codifies, without changing, the existing `03`/`04` behaviour (e.g., normalization may relax wire facets such as `minLength`/`pattern`, but gateway validation against the canonical schema still applies) and adds the missing registration-time fail-closed gate. Mid-run cross-provider failover MUST re-run `cleanToolSchemaForProvider` for the fallback provider's JSON Schema dialect before dispatching the retry turn; re-sanitization never redefines the canonical schema. **WB29/WB32 (additive):** before schema parsing, untrusted JSON is pre-validated by an iterative (non-recursive) scan rejecting own `__proto__`/`prototype`/`constructor` keys, with `Object.hasOwn` / `Map` lookups for external-string registries and enforced byte/depth/node-edge/string limits; stored revisions are preserved verbatim with no silent read-time defaults. The same canonical contract is the versioned server-side semantic validator shared by launch, clarification, and approval forms (custom keywords, reference expressions, whitespace/blank normalization, cross-field rules, `$ref`/composition, hidden/read-only invariants), returning stable machine-readable domain error codes with JSON-pointer field paths.

#### 2.1.1 Standing and fallback rules

`standing` declares whose authority the capability acts with, independent of how credentials are minted (Token Broker concern, RFC-201): `'user'` requires a verified user grant; `'service:<scope>'` declares a policy-authorized service identity for a named scope; `'service+actor'` requires both a service identity and an attributed actor. When a user credential is expired, revoked, or insufficient, `CapabilityGateway` MUST NOT silently fall back to a broader service credential; the run transitions to the durable re-consent path (`3.2.PL-17`, RFC-201). Silent privilege substitution is a contract violation.

#### 2.1.2 Safe extensibility (governed context attributes)

Organizations MAY register recognized policy attributes (e.g., `changeClass: 'emergency'`, `dataClass: 'regulated'`) and invocation-time context facts (e.g., `environment: 'production'`, `target`) through validated configuration. Registration is closed-world and boot-validated (CD-14): attributes not registered in the deployment's policy schema are rejected, and unknown security-relevant attributes are treated as elevated risk, never as low-risk. Capability/plugin authors MUST NOT lower a mandatory `riskFloor`, `dataClass`, or `trustTier` through extension attributes; `riskFloor` is a floor — policy may only elevate the effective disposition.

#### 2.1.3 Legacy taxonomy mapping (CF-09 reconciliation)

The discovery taxonomies map onto the orthogonal fields as follows; none of them remains a normative enum:

| Legacy label | Orthogonal equivalent |
| :-- | :-- |
| `effect: 'read'` / `READ` | `effect: 'read'` |
| `effect: 'write'` (reversible) / `REVERSIBLE_STAGE` | `effect: 'write'` + `reversibility: 'reversible'` + `twoPhase.stage` |
| `effect: 'destructive'` / `DESTRUCTIVE_MUTATION` | `effect: 'write'` + `reversibility: 'irreversible' | 'unknown'` + policy-evaluated `riskFloor` |
| `WRITE_LOW` | `effect: 'write'` with `riskFloor` below the deployment's HITL threshold |
| `WRITE_HIGH` | `effect: 'write'` meeting the HITL threshold (floor, production elevation, or taint promotion) |
| Autonomy tiers 1–4 | Derived disposition: `effect` × `reversibility` × `riskFloor` × context, computed by policy |

The automatic Temporal suspension on `DESTRUCTIVE_MUTATION` (02 §Automatic Temporal Suspension) is preserved as a disposition: `effect: 'write'` + `reversibility: 'irreversible' | 'unknown'` defaults to mandatory HITL approval unless org policy explicitly lowers that specific capability's threshold (never below `riskFloor`). Taint-driven escalation (02 §Workflow Taint Tracking) is preserved: a `tainted` run promotes any write whose base disposition is autonomous to mandatory HITL approval.

### 2.2 Central-first layered policy cascade & `PolicyEvaluator` (SD-13, CF-13, `3.4.PL-02`, `3.4.PL-09`)

**SD-13 is resolved: central platform policy is the launch authority.** The platform evaluates capability policy through a dedicated `PolicyEvaluator` interface backed natively by Backstage `PermissionsService` plus validated `app-config` policy rules. Team and workflow definitions sit in a layered cascade in which they may only **add stricter restrictions or approvals** — never weaken or bypass mandatory platform gates. CF-13 is resolved by keeping `PolicyEvaluator` behind a clean async interface so external engines (OPA / Cedar / OpenFGA) can be plugged in post-launch without rewriting `CapabilityGateway`; no external engine is required at launch.

```typescript
export interface PolicyEvaluationContext {
  readonly tenantId: string;        // verified (RFC-201), never caller-supplied
  readonly principalId: string;     // verified (RFC-201)
  readonly runId: string;
  readonly capability: CapabilityDescriptor;
  readonly target?: {
    readonly entityRef?: string;
    readonly environment?: string;
  };
  /** Invocation-time facts (e.g. changeClass, source taint); unknown
      security-relevant facts are treated as elevated risk (§2.1.2). */
  readonly contextAttributes: Readonly<Record<string, string>>;
  readonly tainted: boolean;
}

export type PolicyVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string }
  | {
      readonly kind: 'requireApproval';
      readonly requirements: readonly ApprovalRequirement[];
      readonly reason: string;
    };

export interface PolicyEvaluator {
  /** Full cascade evaluation. Fail-closed: evaluation errors deny. */
  evaluate(context: PolicyEvaluationContext): Promise<PolicyVerdict>;
  /** Top-of-cascade kill-switch check; re-evaluated live before every
      commit/invoke, overriding cached permissions and prior approvals. */
  evaluateKillSwitches(
    context: Pick<PolicyEvaluationContext, 'tenantId' | 'capability'>,
  ): Promise<PolicyVerdict | undefined>;
}
```

The cascade evaluates in strict order; each layer may only narrow:

1. **Kill switches (top of cascade, `3.4.PL-09`)** — admin-controlled global/tenant/category/capability disable flags and safe-mode. Always re-evaluated immediately before every `commit` / `invoke`, overriding cached permissions and prior HITL approvals. Fail-closed when the flag source is unreadable.
2. **Central platform policy (mandatory floor)** — organization-wide baselines from `PermissionsService` + `app-config` rules (e.g., production change control, regulated data rules). Cannot be weakened by any lower layer.
3. **Tenant / data-class policy** — may only add restrictions or approvals.
4. **Catalog-entity policy** — entity-scoped policy bound to the target catalog entity (entity ownership, `kind`/`namespace`/`name` ABAC attributes, and entity-attached policy annotations), resolved via `PermissionsService` for the verified `(tenantId, principalId)`; may only add restrictions or approvals, and an entity-ownership or entity-annotation grant never widens the central platform or tenant/data-class floors above it.
5. **Workflow / agent manifest requirements** — declared capability allow-lists and policy tags; may only add restrictions.
6. **Run / sub-agent scope** — the monotonically narrowed delegation scope (§2.8).

A `requireApproval` verdict from any layer wins over `allow` from all lower layers; `deny` anywhere wins over everything except an earlier kill-switch `deny` (which short-circuits).

### 2.3 `CapabilityGateway` uniform dispatch (`3.4.PL-02`)

`CapabilityGateway` is the single dispatch point for all capability execution (`ctx.tools.invoke`). Every operation — reads included — flows through the same pipeline: kill switches → cascade evaluation → allow-list check → anti-IDOR resource check → standing/credential resolution → execution → output projection/redaction handoff → optional `ArtifactSink` offload. Capability allow-lists (which `capabilityId`s a workflow/agent may invoke) are distinct from network egress domain allow-lists (which hosts a driver may reach); both are enforced, and neither substitutes for the other.

```typescript
export interface GatewayContext {
  readonly tenantId: string;        // verified (RFC-201)
  readonly principalId: string;     // verified (RFC-201)
  readonly runId: string;
  readonly stepId: string;
  readonly tainted: boolean;
  readonly delegationScope?: DelegationScope; // narrowed set when in a child run (§2.8)
}

export interface CapabilityGateway {
  /** Non-executing availability/standing report for UI preflight (`3.6.PL-07`).
      Checks cascade eligibility, standing, and Token Broker grant availability.
      Returns determinate statuses; never executes the capability. */
  preflight(
    context: GatewayContext,
    request: { readonly capabilityIds: readonly string[] },
  ): Promise<PreflightReport>;

  /** Phase 1 of a two-phase write: validate args against slotProvenance,
      evaluate policy, and produce a preview/dry-run artifact (ArtifactRef)
      plus baseline concurrency token. Performs no external mutation.
      `stage()` also executes inline schema and policy pre-validation on
      staged declarative artifacts (`catalog-info.yaml`, GitOps manifests,
      Scaffolder outputs) and returns structured validation diagnostics in
      `StageResult` so the agent can self-correct invalid drafts before
      surfacing a human approval card or invoking `commit()`. */
  /** `stage()` records the baseline concurrency token (`etag` / Git `baseSha` / K8s `resourceVersion`) and, where reversible compensation is supported, a pre-mutation baseline snapshot `ArtifactRef` captured before mutation, so `compensate()` can execute deterministic workflow-level compensation on post-condition verification failure or reviewer rejection/revert — without rewinding Temporal execution (`RFC-501` / `ADR-006`: standalone `CheckpointStore` retired, `.checkpoint()` never rewinds). */

  stage(context: GatewayContext, request: StageRequest): Promise<StageResult>;

  /** Phase 2: re-evaluate kill switches + cascade immediately before mutation,
      verify the approval digest (§2.5) when approval was required, verify the
      baseline concurrency token, then execute with the declared idempotency
      strategy and logical key. */
  commit(context: GatewayContext, request: CommitRequest): Promise<CommitResult>;

  /** Best-effort reverse-order compensation using the declared compensate
      capability and recorded baseline. Idempotent; tracked in the saga ledger. */
  compensate(
    context: GatewayContext,
    request: CompensateRequest,
  ): Promise<CompensateResult>;

  /** Single-shot path for reads and writes that do not declare twoPhase.
      Writes still pass the same kill-switch/cascade/approval/digest gates. */
  invoke(context: GatewayContext, request: InvokeRequest): Promise<InvokeResult>;
}

export type PreflightStatus =
  | 'ready'
  | 'approval_required'
  | 'connect_account'   // standing requires a Token Broker grant the caller lacks
  | 'not_served'        // no bound driver serves this capability
  | 'disabled'          // kill switch or platform policy
  | 'not_permitted';    // cascade deny

export interface PreflightReport {
  readonly results: Readonly<Record<string, {
    readonly status: PreflightStatus;
    readonly reason?: string;
  }>>;
}
```

**Canonical schema validation (C14, additive):** Before policy/driver execution, `CapabilityGateway` MUST validate incoming arguments against the canonical un-relaxed `CapabilityDescriptor.inputSchema` (§2.1.4), never against a provider-normalized wire schema. Provider wire normalization (`cleanToolSchemaForProvider`, `03:938-948` / `04:1199-1206`) is a model-facing formatting adaptation only; malformed arguments return the existing structured, sanitized Zod `ValidationError` `toolResult` (capped consecutive validation retries per turn) so the model self-corrects. This invariant applies identically on the `stage()` pre-validation path (C13) and the `invoke()` / `commit()` paths — no path executes against a relaxed schema. `experimental_repairToolCall` (`03 §Deterministic repairToolCall`) is strictly bounded to syntactic JSON normalization and MUST NEVER invent, default, or mutate semantic arguments on `effect: 'write'` or approval-gated capabilities; a repair requiring any semantic change returns a `ValidationError` `toolResult` instead. **WB29/WB32 (additive):** pre-parse ingress rejects own `__proto__`/`prototype`/`constructor` keys iteratively with `Object.hasOwn`/`Map` lookups and enforced resource bounds, and the canonical contract serves as the one versioned server-side semantic validator for launch, clarification, and approval forms (custom keywords, reference expressions, whitespace/blank normalization, cross-field rules, `$ref`/composition, hidden/read-only invariants), shared with the Backstage frontend projection and returning stable domain error codes + JSON-pointer field paths.

Anti-IDOR (`3.7.PL-06`): before any execution, the gateway verifies the target resource belongs to the verified `(tenantId, principalId)` scope and that the run binding is authoritative (loading the `RunStore` record rather than trusting activity inputs), returning a non-enumerating denial on mismatch. Rate limits are normalized per capability/tenant with `Retry-After`-aware classification. Outputs pass the projection/redaction handoff (policy internals: Proposed RFC #7), and oversized outputs are offloaded to `ArtifactSink` before scheduling downstream Activities, crossing back only as `ArtifactRef` (ADR-006 / RFC-501; inspection consumer: RFC-500).

**Separate pre-egress read authorization for attachment preview:** Reading or previewing attachment bytes prior to staging or approving an outbound/egress capability requires a separate, explicit read/preview authorization check (RFC-201 / RFC-500). Approval of an egress/transmit capability is bound to the canonicalized `ArtifactRef` ID(s) and `contentSha256` digest(s) in the approval envelope (§2.5) — never granting implicit permission to read arbitrary unapproved files or modified artifact bytes.

### 2.4 Two-phase execution and declarative idempotency (`3.4.PL-06`, `3.2.PL-10`)

Mutating capabilities declare `twoPhase` and execute as `stage` → (optional approval) → `commit`, with `compensate` as the reverse path. Every write declares one `IdempotencyStrategy`:

| Strategy | Contract |
| :-- | :-- |
| `naturally-idempotent` | The upstream operation is safe to repeat unchanged (e.g., PUT by stable resource ID). |
| `provider-key` | The gateway supplies a stable logical key the provider deduplicates (`Idempotency-Key` header or equivalent). |
| `reconcile-before-retry` | After an uncertain outcome, the gateway queries upstream state and reconciles before retrying (RFC-002 reconcile-before-retry). |
| `manual-on-uncertainty` | Uncertain outcomes halt the step for operator decision; never blindly retried. |

**Stable logical keys** are derived from `(workflowId, runId, stepId, argsHash)` — never from attempt numbers — so Activity retries after crashes reuse the same key and cannot double-mutate. Compensation runs best-effort in reverse order of the saga's completed mutations, is itself idempotent, and is tracked in the saga ledger (RFC-002) with partial-success states recorded, never silently discarded.

### 2.5 Dry-run fallback and cryptographic approval binding (`3.4.PL-05`)

**Dry-run preview fallback:** when a write capability requires approval but implements no `stage` preview, policy defaults to **allowing human approval with a mandatory `"No dry-run preview available"` warning badge** rendered on the approval card. An organization MAY configure this to a hard block per policy; the default cannot be lowered below the badge requirement.

**Cryptographic payload integrity:** at approval request time, `CapabilityGateway` computes a SHA-256 digest over the canonicalized arguments + target resource ID + `CapabilityDescriptor` `version`:

```typescript
export function computeApprovalDigest(input: {
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly canonicalArgs: string;   // canonical JSON (sorted keys) of validated args
  readonly targetResourceId: string;
}): string; // 'sha256:'-prefixed hex digest
```

When the Temporal approval **Update** arrives (validated Temporal Update per WB17; synchronous request/response human decisions use `defineUpdate` + pre-acceptance validator, while Signals are retained strictly for fire-and-forget notifications), the gateway recomputes the digest over the payload it is about to execute and rejects execution (`APPROVAL_DIGEST_MISMATCH`, non-retryable) if any material parameter or target changed — including reviewer `modify` payloads, which require re-`stage` and a fresh digest — or if the approval TTL expired. The digest is what binds an approval to an exact action; the approval payload itself carries only `approvalId`, references, and the digest — never raw credentials or full argument echoes (CD-08). For egress/transmit capabilities, the approval envelope binds the canonicalized `ArtifactRef` ID(s) and `contentSha256` digest(s); approval does not implicitly authorize reading arbitrary unapproved files or modified artifact bytes — reading/previewing attachment bytes requires the separate read/preview authorization described in §2.3 (RFC-201 / RFC-500). **WB28/WB32 (additive):** parked in-flight approvals remain decidable via the `schemaVersion`-keyed historical parsers while new approvals undergo strict admission (unimplemented features, duplicate IDs, dangling references refused); approval-form submissions validate through the single versioned server-side semantic validator returning stable domain error codes + JSON-pointer field paths. **Human-interaction envelope & typed stage boundaries (WB35, additive):** every human decision travels a versioned envelope with explicit typed stage boundaries — **authored request** (typed `ApprovalRequest`, §2.6) → **raw submission** (unvalidated caller bytes) → **validated domain decision** (typed `ApprovalDecision` after canonical-schema validation and digest binding) → **Temporal Update resolution** (`defineUpdate` pre-acceptance validator + digest recompute against the payload about to execute) → **`AuditLogSink` record** (§2.9 governance event with requester, approver, queue, digest, SoD outcome). No stage may read a later stage's type: the gateway never executes from raw submission bytes, and only the resolved Update may produce the audit record. Proposal-source resolution is centralized in `PolicyEvaluator` / Catalog ownership (never per-callsite ad-hoc actor lookup), the engine effect is a closed enum (caller-supplied actor/effect strings are never trusted — `approverPrincipalId` is server-stamped from the verified identity at decision time, §2.6), and completion payloads MUST NOT duplicate routing ports (routing stays server-resolved and is not echoed back as caller-controlled data).

### 2.6 HITL approval state machine, routing, and single-responder settlement (OWN-04, `3.2.PL-03`, `3.6.PL-03`, `3.7.PL-07`)

```typescript
export interface ApprovalRequirement {
  /** Eligible approver queue, resolved via Backstage Catalog ownership /
      identity claims. */
  readonly approverGroupRef: string;
  /** Launch: always 1. Quorum chains (>1 or staged) are deferred by DF-09. */
  readonly minApprovals: 1;
  /** When true, approverPrincipalId must differ from requesterPrincipalId. */
  readonly separationOfDuties: boolean;
}

export interface ApprovalRequest {
  readonly approvalId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly requesterPrincipalId: string;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly payloadDigest: string;         // §2.5
  readonly dryRunArtifactRef?: ArtifactRef;
  /** True when the capability lacks a stage preview; UI must show the
      mandatory 'No dry-run preview available' warning badge (§2.5). */
  readonly dryRunUnavailable: boolean;
  /** Array seam for DF-09; launch policy produces exactly one requirement. */
  readonly approvals: readonly ApprovalRequirement[];
  readonly expiresAt: string;
  readonly status:
    | 'pending'
    | 'approved'
    | 'rejected'
    | 'expired'
    | 'superseded';
  /** Optimistic-concurrency version for atomic single-responder settlement. */
  readonly version: number;
}

export interface ApprovalDecision {
  readonly approvalId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly checkpointId: string;
  readonly attempt: string;
  readonly outcome: 'approve' | 'reject' | 'modify';
  readonly approverPrincipalId: string;
  readonly decidedAt: string;
  readonly reason?: string;
  /** Reviewer-edited parameters; forces re-stage and a fresh digest. */
  readonly modifiedArgs?: unknown;
  /** Materialized settled payload after full JSON Schema validation (WB4). */
  readonly settledApprovedPayload?: unknown;
}
```

- **Shared queue routing:** approval requests route to an eligible group/owner queue resolved via Backstage Catalog ownership and identity claims (never to a hard-coded individual).
- **Atomic single-responder settlement:** the decision endpoint transitions `pending → approved | rejected` via a compare-and-swap on `status`/`version` in PostgreSQL. Double-clicks and concurrent reviewers settle idempotently: exactly one decision wins, subsequent submissions receive the settled state, and UI/notifications update in place (pending → approved / expired / superseded). Caller idempotent retry returns the caller's own settled receipt, while a competing approver winning the CAS race receives `409` already-settled conflict. `ApprovalDecision` binds to `(tenantId, runId, checkpointId, attempt, payloadDigest, approverPrincipalId)` — never bare `'human'`; the server validates `modifiedArgs` against the full canonical JSON Schema and materializes a **settled approved payload** (never leaving edits as unapplied patches). **`approverPrincipalId` is server-stamped (WB35, additive):** it is derived by the control plane from the Backstage-verified identity at decision time (RFC-201), never accepted from the submitted body, and the submitted-decision → validated-domain-decision boundary re-verifies it before settlement. The engine effect on a re-`stage`d `modify` is the closed engine effect set (`approve` | `reject` | `modify` re-stage), never a caller-supplied effect string. Approval-Update delivery is validated (`defineUpdate` pre-acceptance validator rejects malformed, unknown-checkpoint, duplicate `verdict_already_delivered`, and non-waiting `node_not_waiting` deliveries); the Update handler never throws unhandled domain errors that retry the workflow task, and uncertain Update RPC timeouts are reconciled as `delivery_timeout` against canonical state before reporting failure (approval-signal timeouts), and stale approval forms are invalidated across all open viewers via SSE.
- **Decision-time re-verification:** the responder's permission and eligibility are verified at decision time (not queue-read time); when `separationOfDuties` is required, `approverPrincipalId !== requesterPrincipalId` is enforced deterministically (`3.7.PL-07`).
- **TTL:** expiry transitions the request to `expired` and the workflow step to a denied-timeout outcome, fail-closed, with a structured observation back to the reasoning loop; unattended background runs fail closed the same way.
- **Suspension mechanics** (02): the workflow persists the pending `approvalId` and digest, registers per-run wait state inside the workflow invocation (never module closures) *before* emitting the waiting event, suspends on `Workflow.condition`, and resumes on the verified Update (WB17; Signals only for fire-and-forget notifications) — zero raw credentials in workflow state.
- **DF-09 seam:** the `approvals: ApprovalRequirement[]` array and `minApprovals` field preserve the schema for multi-approver / multi-stage quorum chains without implementing them at launch; launch policy MUST produce exactly one requirement.

### 2.7 Monotonic child-run authority narrowing (OWN-06 authority/security portion, `3.1.PL-03`, `3.2.PL-06`)

Child workflows inherit the parent's verified `(tenantId, principalId)` identity (RFC-201) and can **only narrow** — never widen — the parent's effective authority:

```typescript
export interface ChildWorkflowDelegationSpec {
  readonly childWorkflowRef: string;
  /** Must be a subset of the parent's effective (post-cascade) capability set. */
  readonly capabilityAllowList: readonly string[];
  /** Must not exceed the parent's permission ceiling (evaluated via cascade). */
  readonly permissionCeilingRef?: string;
  /** Strictly less than the parent's remaining delegation depth. */
  readonly maxDelegationDepth: number;
  /** Must not exceed the parent's remaining budget and wall-clock deadline
      (roll-up accounting: ADR-009 / RFC-005). */
  readonly budgetAllocation: unknown; // BudgetSlice, owned by FinOps RFC
  readonly deadlineAt: string;
}

export interface DelegationScope {
  /** Resolved narrowed scope carried in GatewayContext for child runs. */
  readonly capabilityAllowList: ReadonlySet<string>;
  readonly maxDelegationDepth: number;
  readonly parentApprovalChain: readonly string[];
}
```

The delegation Activity validates the spec against the parent's resolved scope **before** starting the child: any widening (unknown capability, deeper depth, larger budget, later deadline) is a non-retryable contract violation. A tainted parent's child inherits `tainted = true` unconditionally. Child runs carry the full provenance chain (`parentApprovalChain`) for zero-trust audit (07 §Child-Run Zero-Trust Authorization). Depth caps, child counts, and budget roll-up mechanics follow 02 §Bounded Child-Run Lifecycle; this RFC owns only the authority-narrowing contract.

### 2.8 `ctx.*` governance bridge on out-of-process workers (`3.1.PL-09`)

`ctx.tools.invoke`, `ctx.permissions.authorize`, and `ctx.notifications.requestAction` are Temporal Activity stubs: they execute on dedicated out-of-process workers (SD-02 / RFC-200) and bridge back to Backstage backend services via `ctx.auth.getPluginRequestToken()` — never through shared in-memory process state. `ctx.tools.invoke` routes into `CapabilityGateway` (§2.3); `ctx.permissions.authorize` routes into the same `PolicyEvaluator` cascade used for capability policy; `ctx.notifications.requestAction` produces governed approval requests through the same HITL state machine (§2.6). No workflow code may call Backstage services directly, and no worker may hold a privileged in-memory Backstage session.

### 2.9 Governance audit events (`3.7.PL-05`)

`CapabilityGateway` and the HITL state machine emit `AuditLogSink` records for: policy denials (with cascade layer and reason), kill-switch interventions, approval requested / decided / expired (requester, approver, queue, digest, SoD check outcome), capability invocations (capabilityId, version, standing, idempotency key — never args echo or credentials), digest mismatches, dry-run-fallback approvals (badge shown), and child delegations (parent/child run IDs, narrowed set digest). Records correlate by `(tenantId, runId, stepId, principalId, traceId)` and contain identifiers and outcomes only. This is the terminal stage of the WB35 envelope: the record is emitted only from the validated domain decision after Temporal Update resolution (never from the raw submission), so the audit trail always reflects the resolved decision. WORM Object Lock durability, acknowledgement modes, and SD-14 compliance posture remain with Proposed RFC #7 (as settled by ADR-006); this RFC defines only the governance event schema and emission points.

## 3. Alternatives Considered & Trade-offs

### Option set A — Effect/risk classification

#### Option A1: Orthogonal base fields + policy-derived disposition (Recommended)

- **Pros:** Each field answers one question (effect, reversibility, mode, floor risk, standing, provenance, data class, trust); policy composes them contextually (production elevation, taint promotion, emergency change class) without authors reclassifying capabilities per environment. Extensible via governed attributes without weakening floors. Ends the CF-09 four-way enum conflict without picking a winner.
- **Cons / Risks:** More descriptor fields to validate at boot, and the disposition is computed rather than readable from one label. Mitigated by boot compilation/validation (CD-14) and deterministic policy snapshots in preflight reports.

#### Option A2: Adopt one legacy enum as canonical (e.g., `READ | WRITE_LOW | WRITE_HIGH`)

- **Pros:** Simple, close to the prototype.
- **Cons / Risks:** Collapses reversibility, standing, and data class into one label; environment-aware elevation and taint promotion become out-of-band special cases; every new dimension forces another enum or an override hack. Rejected — this is the CF-09 defect itself.

#### Option A3: Free-form policy tags, no fixed fields

- **Pros:** Maximum flexibility.
- **Cons / Risks:** No boot-validatable invariants; unknown tags silently mean "no constraint" (low-risk default); category drivers cannot rely on any field. Rejected — violates safe-extensibility and fail-closed principles.

### Option set B — Policy authority and engine

#### Option B1: Central-first cascade behind a `PolicyEvaluator` seam (Recommended)

- **Pros:** One accountable authority for mandatory baselines at launch (PermissionsService + app-config), a clean async seam for OPA/Cedar/OpenFGA later without gateway rewrites, and a monotonic cascade in which teams/workflows can only tighten. Matches Backstage idioms and CD-07.
- **Cons / Risks:** The native evaluator must express org baselines in `app-config` rules, which is less expressive than Rego/Cedar for complex policies. Accepted: complex deployments adopt an external engine behind the same seam post-launch.

#### Option B2: Manifest/decentralized authority (workflow/agent definitions own their policy)

- **Pros:** Teams move independently.
- **Cons / Risks:** A workflow could weaken org change-control; no single place to answer "what is mandatory." Rejected — this was the SD-13 hazard.

#### Option B3: External engine (OPA/Cedar/OpenFGA) required at launch

- **Pros:** One expressive policy language from day one.
- **Cons / Risks:** Adds a mandatory stateful policy service to every launch deployment, duplicates Backstage `PermissionsService` for the common case, and delays launch for engine operations. Rejected as mandatory; retained as the seam's first-class plug-in option.

### Option set C — Approval integrity

#### Option C1: SHA-256 digest recompute at execution (Recommended)

- **Pros:** Binds an approval to the exact canonical payload + target + descriptor version; catches drift, tampering, and stale previews; cheap and deterministic; works across multi-day suspensions.
- **Cons / Risks:** Requires canonical serialization discipline (sorted keys, normalized refs). Mitigated by boot-tested canonicalization shared by request and verify paths.

#### Option C2: Trust the approval signal payload as re-authorized state

- **Pros:** No digest machinery.
- **Cons / Risks:** The payload in Temporal history may no longer match upstream reality (target changed after approval); a `modify` path would silently mutate beyond the reviewed action. Rejected.

#### Option C3: Re-run the full dry-run at commit and diff artifacts semantically

- **Pros:** Catches upstream drift too.
- **Cons / Risks:** Doubles cost/latency per approval and requires semantic diffing per provider; still needs an identity binding for the args themselves. Rejected as the primary mechanism; the baseline concurrency token from `stage` covers upstream drift (OCC) while the digest covers payload integrity.

### Option set D — Child-run authority

#### Option D1: Strict monotonic narrowing of parent scope (Recommended)

- **Pros:** Delegation can never manufacture authority the parent lacked; taint propagates; audit chain is complete; simple to verify at one choke point before child start.
- **Cons / Risks:** Long delegation chains must carry remaining budget/depth explicitly. Accepted — the spec carries them.

#### Option D2: Fresh independent grant evaluation per child (child as new principal)

- **Pros:** Clean isolation.
- **Cons / Risks:** A child could exceed the parent's narrowed scope; breaks the attribution chain; requires new consent UX mid-run. Rejected.

#### Option D3: Inherit-all (child = parent scope)

- **Pros:** Zero delegation machinery.
- **Cons / Risks:** Sub-agents handling untrusted data would hold full destructive authority — the exact confused-deputy scenario discovery warns against. Rejected.

### Option set E — Kill-switch evaluation point

#### Option E1: Live re-evaluation at the top of every dispatch (Recommended)

- **Pros:** Break-glass controls take effect immediately, including against cached permissions and already-granted approvals; single predictable choke point.
- **Cons / Risks:** Requires a low-latency flag read per dispatch; mitigated by cache with fail-closed fallback.

#### Option E2: Session-negotiation-time evaluation only

- **Pros:** Zero per-dispatch cost.
- **Cons / Risks:** A kill switch would not stop in-flight runs — unacceptable for break-glass. Rejected.

## 4. Failure Modes, Security & Operational Impact

### 4.1 Failure and retry behavior

| Condition | Required behavior |
| :-- | :-- |
| Policy evaluation error, unreadable flag source, or unknown security-relevant attribute | Fail closed: treat as elevated risk / deny; never default to allow. |
| Kill switch activated after approval granted, before `commit` | Live re-check denies (`POLICY_DISABLED_BY_ADMIN`, non-retryable); approval is not honored; audit event emitted. |
| Approval digest mismatch, expired TTL, or `modify` without re-stage | Reject execution (`APPROVAL_DIGEST_MISMATCH` / denied-timeout, non-retryable); structured observation to the reasoning loop. |
| Concurrent approvers / double-click | Single CAS settlement wins; losers receive settled state; UI updates idempotently. |
| Self-approval under `separationOfDuties` | Decision rejected at decision time; audit event; request stays pending. |
| User credential expired/revoked on a `standing: 'user'` capability | No service-credential fallback; durable re-consent path (`reauth_required`, RFC-201). |
| Activity retry after uncertain write outcome | Reuse stable logical key; apply declared strategy (`reconcile-before-retry` or `manual-on-uncertainty`); never blind-retry a mutation. |
| Compensation failure during saga unwind | Record partial-success state, alert, keep remaining compensation queued; never silently discard. |
| Child delegation spec widening authority | Non-retryable contract violation before child start; audit event. |
| Model supplies a `runContext` slot value | Rejected before dispatch; treated as prompt-injection signal (taint). |
| Cross-tenant or unowned target resource | Non-enumerating denial; anti-IDOR audit event. |
| High-risk write without `stage` preview | Approval allowed with mandatory no-preview badge unless org policy hard-blocks; invocation records badge shown. |

### 4.2 Security and data governance

- All gateway inputs derive `tenantId` / `principalId` from the RFC-201 trusted binding; activity inputs are references, re-verified against the authoritative `RunStore` record before credential use.
- Approval payloads and workflow history carry IDs, references, and digests only (CD-08); args echoes in errors are redacted.
- `slotProvenance` keeps target/scoping arguments out of model control; unknown external content defaults to `untrusted_external` trust tier.
- Every governance event emits an audit record with identifiers and outcomes only; WORM/compliance posture is deferred to Proposed RFC #7 (SD-14).
- New categories/providers require zero core changes (CD-12); policy attributes extend only through the governed closed-world registry.

### 4.3 Operational and verification impact

Deployments provision `app-config` policy rules, kill-switch flags, and the governed attribute registry; boot compiles and validates the capability catalog, policy schema, and attribute registry (CD-14). The launch verification suite MUST include:

1. **Descriptor contract tests:** orthogonal fields boot-validated; floors cannot be lowered by extension attributes; unknown attributes rejected at boot.
2. **Cascade tests:** layer ordering; narrowing-only lower layers; `requireApproval` dominance; kill-switch short-circuit; fail-closed evaluation errors.
3. **Kill-switch tests:** live re-check overrides cached permission and a granted approval mid-flight; fail-closed flag-source outage.
4. **Digest tests:** canonicalization stability; mismatch on arg/target/version drift; `modify` forces re-stage; TTL expiry denies.
5. **Settlement tests:** concurrent approver CAS race; double-click idempotence; SoD rejection; decision-time re-verification.
6. **Two-phase/idempotency tests:** retry reuses logical keys; `reconcile-before-retry` converges; compensation runs reverse-order idempotently with partial-success ledger.
7. **Delegation tests:** widening rejected; depth/budget monotonicity; taint inheritance; provenance chain audit.
8. **Bridge tests:** `ctx.*` governance calls execute only as Activities on out-of-process workers; no direct Backstage calls from workflow code (replay test + architecture lint).

## 5. Open Questions & Resolution Checklist

No architectural question remains open for BD-07, CF-09, CF-13, SD-13, OWN-04, the authority/security portion of OWN-06, or `3.4.UR-01`. Multi-approver / multi-stage quorum chains are explicitly deferred as **DF-09** with the `approvals: ApprovalRequirement[]` seam preserved. Thresholds (TTLs, HITL risk thresholds, rate limits) are typed configuration `[TBD: threshold]`.

- [x] Reconcile CF-09 into orthogonal `CapabilityDescriptor` base fields with safe governed extensibility.
- [x] Resolve SD-13: central platform policy authority with narrowing-only cascade.
- [x] Resolve CF-13: native `PermissionsService` + `app-config` evaluator at launch; pluggable external-engine seam.
- [x] Place kill switches at the top of the cascade with live pre-dispatch re-evaluation.
- [x] Standardize two-phase `stage`/`commit`/`compensate` and declarative idempotency with stable logical keys.
- [x] Define dry-run fallback badge policy and SHA-256 approval payload binding.
- [x] Define HITL routing, atomic single-responder settlement, SoD, and TTL semantics.
- [x] Define monotonic child-run authority narrowing (`ChildWorkflowDelegationSpec`).
- [x] Define the `ctx.*` governance bridge, `preflight()` contract, and governance audit event schema.
- [x] Defer multi-approver quorum chains as DF-09 with a preserved schema seam.

## 6. Subsystem Responsibility & Target REQ Mapping

All REQ IDs are `TBD` until their SUBSYSTEM passes assign IDs from the blocks in `docs/requirements/00-INDEX.md`.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | Own `.requireApproval()` DSL mapping to the HITL contract, child-delegation authoring surface, and compile-time validation of declared capability requirements. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Own approval suspension/resume mechanics (`Workflow.condition`, TTL), delegation Activity and monotonic-scope validation, saga/idempotency-key execution, and replay protection. | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | Consume approval outcomes and policy denials as structured observations; own no policy evaluation. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | Own `CapabilityDescriptor` orthogonal fields, Capability Catalog boot compilation, `CapabilityGateway` pipeline, `PolicyEvaluator` native implementation and seam, kill switches, dry-run/digest mechanics, and preflight. | `REQ-4xx` (TBD) |
| `06 backstage-control-plane` | Own approval queues/surfaces, CAS settlement endpoint, preflight/OAuth UI boundary, admin policy and kill-switch APIs, and notification lifecycle. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Own SoD standard, governance audit schema verification, anti-IDOR standard, policy-attribute registry governance, and the verification suites in §4.3. | `REQ-0xx` (TBD) |

| Capability-map ID | This RFC | Remaining owner |
| :-- | :-- | :-- |
| `3.1.PL-01` | **Constrains** `.requireApproval()` to the §2.6 HITL contract | 01 DSL surface |
| `3.1.PL-03` | **Owns** delegation authority-narrowing semantics | 02 lifecycle mechanics |
| `3.1.PL-09` | **Owns** `ctx.*` governance bridge contract | 01 facade surface |
| `3.2.PL-03` | **Owns** approval state machine inputs (digest, TTL, outcomes) | 02 suspension mechanics |
| `3.2.PL-06` | **Owns** monotonic narrowing contract | 02 child lifecycle; budget roll-up → [RFC-005](./RFC-005-budgets-and-finops-accounting.md) / [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) |
| `3.2.PL-10` | **Owns** declarative idempotency strategies + logical keys for capability writes | RFC-002 retry semantics |
| `3.4.PL-01` | **Owns** orthogonal `CapabilityDescriptor` classification | ADR-007 |
| `3.4.PL-02` | **Owns** gateway pipeline and allow-list/anti-IDOR/offload gates | ADR-007 |
| `3.4.PL-05` | **Owns** dry-run fallback and digest binding | 06 card rendering |
| `3.4.PL-06` | **Owns** two-phase contracts | ADR-007 |
| `3.4.PL-09` | **Owns** top-of-cascade kill switches | 06 admin API |
| `3.4.UR-01` | **Owns and resolves** side-effect taxonomy (CF-09) | ADR-007 |
| `3.6.PL-03` | **Owns** queue routing + CAS settlement contract | 06 surfaces; quorum chains → DF-09 |
| `3.6.PL-07` | **Owns** `preflight()` contract — multi-axis connector readiness (Configuration / Authorization / Transport·Probe with `observedAt` / Operation Readiness, additive refinement; ID and scope unchanged) | 06 UI; OAuth/CSRF → RFC-201 (SD-08 resolved by ADR-015) |
| `3.7.PL-05` | **Owns** governance audit event schema + emission points | Proposed RFC #7 (WORM, SD-14) |
| `3.7.PL-06` | **Owns** gateway-side anti-IDOR re-check | 06 ingress (RFC-201) |
| `3.7.PL-07` | **Owns** SoD enforcement point and verification | 07 standard |

**Contracts consumed, not redefined:** ADR-001 and RFC-201 (tenant/principal identity and standing); RFC-002 (retry, idempotency, saga semantics); RFC-200 (worker topology and Activity boundary); ADR-006 / RFC-501 (`ArtifactSink` / `ArtifactRef`, `RunStore` authority); RFC-500 (`ArtifactRef` inspection consumer); CD-16 (category IDs); CD-17 / OOS-03 (native-only tooling).

## 7. Sources

- `docs/PLANNING.md` — Proposed RFC #6 grouping (capability governance, effects, and delegated authority)
- `docs/requirements/RELEASE-SCOPE.md` — BD-07, CF-09, CF-13, SD-13, OWN-04, OWN-06, `3.4.UR-01`, DF-09
- `docs/discovery/01-workflow-authoring-sdk.md` — §`.requireApproval(name, config)` — Durable Human-in-the-Loop (HITL) Gate; §Explicit Child-Agent Delegation Primitives (P10); §Sub-Agent Delegation Semantics in Graph Authoring
- `docs/discovery/02-durable-execution-engine.md` — §Automatic Temporal Suspension on `DESTRUCTIVE_MUTATION` Capabilities; §Durable HITL Approval Suspension & TTL Enforcement; §HITL `Approve / Reject / Modify` Signals & Unattended Background Fail-Closed Policy; §Workflow Taint Tracking & Dynamic Risk Escalation; §Bounded Child-Run Lifecycle, Depth Caps & Parent Budget Rollup (P10); §Error Taxonomy, Idempotency Keys & Saga Compensation; §Header-Aware Backoff, LIFO Saga Compensation & Partial-Success State Ledger
- `docs/discovery/04-tool-and-capability-registry.md` — §Provider-Independent Tool IDs & Effect Classification; §Tiered Autonomy by Reversibility & Blast Radius; §Four-Tier Progressive Autonomy, Blast-Radius Budgets & Reversible-First Design; §Risk-Tiered Tool Policies, OBO Token Broker & Dry-Run Approval Previews; §Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes; §Immutable Capability Catalog, Driver Binding Registry & Gateway Mediation; §Hybrid Auth Matrix & Two-Layer Provider-Agnostic Authorization; §Layered Capability Policy Resolution Cascade (Least-Privilege Subagent Delegation); §Two-Phase Mutating `CapabilityDescriptor` Contracts (`stage` / `commit` / `compensate`); §Three-Tier Capability Side-Effect Risk Classification; §Non-Overridable Top-of-Cascade Kill-Switch Evaluation; §Capability-Level Kill Switches & Token Broker Emergency Revocation; §Per-Invocation Standing Verification & Orthogonal Write Idempotency; §Mandatory Provenance `trustTier` Metadata on `CapabilityDescriptor`
- `docs/discovery/06-backstage-control-plane.md` — §Backstage `PermissionsService` Integration & Separation of Duties; §Dynamic Enterprise Policy & Admin Kill-Switch Hooks; §Idempotent Approval Card Lifecycle & Expired-Link UX; §Backstage HITL Action Hub Panel & Signed Signal Validation; §Multi-Channel Approval Gates (Backstage UI & Slack) with Owner RBAC
- `docs/discovery/07-nfrs-security-observability.md` — §Separation of Duties & Anti-Self-Approval Compliance Control; §Anti-IDOR Resource-Scoped Access Control Standard; §Child-Run Zero-Trust Authorization & Provenance Audit (P10); §Shift-Left Policy-as-Code (`OPA` / `Conftest`) Gate on Generated Artifacts; §Pending Compliance Sign-Offs (Token Vault, Approval Policy & Regulated Cache); §Immutable Audit Trail for HITL Approval & Rejection Decisions
- `docs/adr/ADR-001-single-organization-tenancy.md` — tenant boundary
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — `ArtifactSink` / `RunStore` authority and the SD-14 deferral
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — retry, idempotency, and saga semantics
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated workers and Activity boundary
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted identity, standing, and re-consent
- `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md` — `ArtifactRef` consumer contract
