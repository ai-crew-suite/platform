# Requirements: 01 — Workflow Authoring & Graph Definition SDK

**Status:** Draft
**ID Blocks:** REQ-100–REQ-199 (overflow REQ-950–REQ-969); RFC-100–RFC-199
**Primary Source:** `docs/discovery/01-workflow-authoring-sdk.md`
**Governing ADRs:** ADR-001, ADR-002, ADR-003, ADR-004, ADR-006, ADR-007, ADR-008, ADR-009, ADR-012, ADR-014, ADR-017, ADR-018, ADR-019, ADR-020, ADR-021
**Active RFCs:** RFC-001, RFC-002, RFC-003, RFC-004, RFC-005, RFC-006, RFC-007, RFC-200, RFC-201, RFC-400, RFC-500, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** The public workflow-authoring contracts; typed fluent graph construction; schema and path-aware type propagation; deterministic, data-only Graph IR and `DefinitionManifest` compilation; author-facing `AgentDefinition`, `AgentContext`, builder-extension, versioning, scheduling-template, capability-pack, skill-binding, and test-harness contracts.
- **Consumes From Others:** Dedicated-worker Activity execution and run admission ([CONTRACT-STUB: 02-durable-execution-engine]); model-role resolution and curated provider mappings ([CONTRACT-STUB: 03-agent-reasoning-runtime]); capability descriptors, gateway policy, and approval execution ([CONTRACT-STUB: 04-tool-and-capability-registry]); artifact and milestone persistence ([CONTRACT-STUB: 05-context-memory-and-rag]); Revision Catalog, profile permissions, promotion, and schedule lifecycle ([CONTRACT-STUB: 06-backstage-control-plane]); canonical redaction, error, identity, prototype-key, secret, and verification guarantees in 07 (REQ-001, REQ-004, REQ-007–REQ-011, REQ-014–REQ-018, REQ-039–REQ-046).
- **Out of Scope:** Policy auto-approved goal revisions and autonomous recurring operational goals (`DF-16`); non-developer no-code profile/revision authoring and publishing (`SD-21`, not a launch capability); multi-currency conversion (`DF-14`); prompt CMS and end-user-created slash-prompt libraries (`OOS-05`); MCP in either direction (`OOS-03`); embedded Backstage workers and bundled SQLite Temporal servers (superseded by ADR-020); author-controlled global APM/tracing hooks (ADR-019 / ADR-003).

## 2. Requirements

### 2.1 Definitions, profiles, model controls, and authorization boundaries

This area delivers provider-scoped agent profiles; logical model roles and data-sensitive routing; immutable revisions; curated user-facing controls; required/optional capability preflight; and declarative binding and permission contracts (3.1.PL-05, PL-06).

### REQ-100: Provider Scope and Logical Model Roles

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** An `AgentDefinition` shall declare optional per-category provider allow-lists and logical model-role references without naming or authorizing a concrete provider deployment.
- **Verification:**
  - **Scenario:** Compile profiles with an omitted provider map, an omitted category, and explicit category allow-lists and model roles.
  - **Expected Result:** Omitted categories remain eligible subject to operator configuration; explicit lists restrict eligible drivers; model roles remain logical references resolved under the verified run tenant and data-class policy.
  - **Failure Behavior:** Unknown, unauthorized, or policy-ineligible model/provider targets fail closed at preflight or dispatch; profile declarations never grant authority.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Agent-Level Provider Restriction Policy (`AgentDefinition`); §Agent Profile vs. Workflow Revision — Five-Layer Separation (`3.1.PL-05` / `3.1.PL-06`)
- **Links:** ADR-001, ADR-008, ADR-021, RFC-201, 3.1.PL-06, 3.1.PL-05, [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** Concrete deployment selection and eligibility belong to the server-side `ModelRegistry`; model IDs are not profile-level authorization.

### REQ-101: Curated Model Controls

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A definition exposing bounded model choices shall declare stable versioned option IDs and explicit `turn | run | session | schedule` scope, never provider-native parameter names or arbitrary provider JSON.
- **Verification:**
  - **Scenario:** Validate a manifest containing curated options, duplicate underlying parameter mappings, forged raw parameters, a removed option, and a paused run whose upstream defaults change.
  - **Expected Result:** Option mappings resolve server-side and are checked against `ModelRegistry.supportedParameters`, `mandatoryPolicy`, and run ceilings at preflight and dispatch; conflicting mappings fail validation; durable runs pin the selected option and resolved mapping; schedules use explicit schedule-configured options.
  - **Failure Behavior:** Invalid or removed options fail closed with `INVALID_CONTROL_OPTION`; unsupported/forged provider parameters are rejected before dispatch and never forwarded.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Server-Resolved Curated Model Controls, Parameter Allowlist & Scope Pinning (`RFC-200`, `ADR-008`, `3.3.PL-02`, `3.3.PL-03`, `RFC-005`)
- **Links:** REQ-100, ADR-008, ADR-018, ADR-009, RFC-200, RFC-005, RFC-501, 3.1.PL-05, 3.1.PL-06, [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** Option mapping/default changes require a new immutable definition revision; UI, REST, schedules, webhooks, and sub-agents cannot pass through arbitrary provider parameters.

### REQ-102: Immutable Profile and Revision Separation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Compilation shall produce an immutable revision identified by `(definitionId, manifestDigest, handlersDigest)` that keeps the agent profile, workflow program, model-role resolution, server authorization, and per-run context distinct.
- **Verification:**
  - **Scenario:** Compile the same manifest with changed handler code, change a profile, change a live model-role target, and start two runs with different contexts.
  - **Expected Result:** Changed handler code changes the revision identity; unchanged canonical manifest and handler inputs do not drift; live aliases/model roles do not mutate pinned revisions; run/session state, retrieved documents, attachments, and memory are not embedded into profiles or revisions.
  - **Failure Behavior:** A pinned revision is never mutated mid-run; missing pinned prompt, skill, or tool dependencies fail with `MISSING_PINNED_DEPENDENCY`, never substitute a current live version.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Agent Profile vs. Workflow Revision — Five-Layer Separation (`3.1.PL-05` / `3.1.PL-06`); §Immutable Revision Identity on Agent & Workflow Definitions (P12); §Revision Dependency Provenance — Immutable Revision Identity vs. Per-Run Dependency Resolution (`3.1.PL-05`, `RFC-200`, `SD-21`, `RFC-501`)
- **Links:** ADR-018, ADR-020, ADR-004, ADR-008, ADR-021, RFC-200, RFC-501, 3.1.PL-05, 3.1.PL-06, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Identity, authority, model eligibility, and per-run values are independent layers. Profile edits do not change `activeRevisionId` until the governed promotion path acts.

### REQ-103: Required and Optional Capability Preflight

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A definition manifest shall partition declared dependencies into disjoint `requiredCapabilities` and `optionalCapabilities`, annotate each with its `effectClass`, and expose deterministic caller-specific preflight status.
- **Verification:**
  - **Scenario:** Resolve required and optional tools, their backing workers, and eligible model deployments as available, unavailable, unauthorized, or not served.
  - **Expected Result:** The identical partition and authorization statuses (`authorized | denied | connect_account | not_served`) appear in workflow discovery and launch preflight; statuses are `ready`, `degraded_optional`, or `blocked_missing_required`.
  - **Failure Behavior:** An unavailable/unauthorized required dependency blocks launch with its exact diagnostic and is not presented as runnable; an unavailable optional dependency permits launch only with its effect class and reason disclosed before/at start and in run provenance, and it is not shown to the model as available.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Required vs. Optional Capabilities & Preflight Readiness (`3.1.PL-06`)
- **Links:** ADR-007, ADR-008, ADR-020, ADR-021, RFC-200, RFC-201, RFC-400, 3.1.PL-06, 3.4.PL-04, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Optional capability declaration never guarantees LLM invocation; guaranteed work is represented as a deterministic workflow node.

### REQ-104: Four-Way Capability and Context Binding Semantics

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every tool, skill, and knowledge-source binding in an `AgentDefinition` or `DefinitionManifest` shall use exactly one role: `allowed`, `defaultVisible`, `requiredDependency`, or `requiredActionOrEvidence`.
- **Verification:**
  - **Scenario:** Compile bindings with missing, duplicate, conflicting, inherited-author-privilege, unpinned-required, revoked, unauthorized, and over-budget dependencies.
  - **Expected Result:** `allowed` and `defaultVisible` remain requests/conveniences only; required roles are pinned and required-source limits are checked deterministically before launch; `requiredActionOrEvidence` compiles to an explicit deterministic node with schemas, idempotency key, and evidence record.
  - **Failure Behavior:** Invalid roles, inherited privileges, and missing/unauthorized/expired/oversized required dependencies fail closed with typed diagnostics / `blocked_missing_required`; required content is never silently omitted, truncated, or downgraded to optional. A model's textual claim never satisfies required evidence.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Four-Way Binding Semantics on `AgentDefinition` / `DefinitionManifest` (`3.1.PL-11`, `RFC-400`)
- **Links:** REQ-102, REQ-103, ADR-004, ADR-007, ADR-008, ADR-021, RFC-200, RFC-201, RFC-400, RFC-501, 3.1.PL-05, 3.1.PL-11, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Binding changes require a new revision. Execution-time authorization, credential health, data classification, revocation, and kill-switch enforcement remain live gateway checks.

### REQ-105: Profile Permissions, Prompt Secrecy, and Monotonic Narrowing

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Profile discovery, inspection, draft editing, promotion, policy management, and capability/model invocation shall be independently authorized as `profile:use`, `profile:inspect_config`, `profile:edit_draft`, `profile:promote`, `profile:manage_policy`, and `capability_or_model:invoke`.
- **Verification:**
  - **Scenario:** Exercise each action independently across UI, REST, schedules, webhooks, and sub-agent delegation, including a revoked grant, explicit deny, hidden target, and a profile containing credential-shaped prompt data.
  - **Expected Result:** Effective authority is the intersection of caller policy, manifest, admin kill switch, and model eligibility; live permissions are rechecked on resume and unattended execution uses only its execution principal. Effective group membership is recomputed after parent-group or policy changes. Redacted/minimized profile views omit internal prompts/wiring unless inspection is separately authorized.
  - **Failure Behavior:** Deny, tenant boundary, kill switch, approval floor, or ambiguous deny state wins over any allow; hidden UI targets still receive full server checks. Draft editors cannot promote; invalid promotion/policy actions fail closed. Compilation rejects raw credentials/secrets in prompts or presets (use `secretRef`/Token Broker bindings). Administrative access alone does not permit silent cross-user session, memory, or transcript inspection; explicit elevated audit/support permission, redaction, and immutable audit evidence are required.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy Boundaries (`3.6.UR-05`, `SD-21`, `SD-13`, `ADR-008`, `RFC-201`, `RFC-400`)
- **Links:** ADR-001, ADR-007, ADR-008, ADR-021, RFC-201, RFC-400, 3.1.PL-05, 3.6.UR-05, REQ-007, REQ-008, REQ-012, REQ-014, REQ-015, REQ-016, REQ-017, REQ-018, [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Launch profile/revision authoring and registration use the governed builder → manifest → Revision Catalog pipeline. This requirement does not authorize launch no-code publishing; `SD-21` remains outside launch scope.

### 2.2 Graph authoring, deterministic execution, and type safety

This area delivers typed Zod input/state contracts, deterministic code nodes, child-workflow delegation, core builder primitives, path-aware types, and graph validation (3.1.PL-01–PL-04, 3.1.UR-04).

### REQ-106: Deterministic Author Closures and Code Nodes

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Authored code nodes, routers, loop predicates, merge callbacks, and state upcasters shall execute outside the Temporal workflow isolate as bounded Activities or eligible Local Activities.
- **Verification:**
  - **Scenario:** Execute deterministic author closures, replay their recorded results, and statically inspect the sandbox-safe workflow bundle for author code or direct I/O.
  - **Expected Result:** The workflow isolate contains only platform interpreter logic over the pinned Graph IR; closure outputs/decisions are recorded; Local Activities are used by default for short pure closures up to the accepted `5s` ceiling, with longer operations using standard Activities.
  - **Failure Behavior:** Workflow definitions cannot access network/filesystem/database/cache I/O, ambient wall clock, random IDs, secrets, or framework/runtime clients; any attempted non-deterministic operation is rejected by the authoring lint/test gate.
  - **Method:** Replay Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §First-Class Deterministic Code Nodes; §Fluent `WorkflowBuilder` DSL: Design Philosophy & Core Contracts; §Stale `ONBOARDING.md` API Reconciliation & Canonical Authoring Invariants
- **Links:** ADR-014, ADR-019, ADR-020, RFC-001, RFC-002, RFC-200, CD-04, CD-05, CD-13, 3.1.PL-01, 3.1.PL-02, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** No author code enters workflow replay or the workflow bundle. The V1 prototype is not a compatibility target.

### REQ-107: Immutable State Reduction and Runtime Schema Validation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A step shall receive deeply immutable state and commit only a typed state delta validated against the declared state schema at every step boundary.
- **Verification:**
  - **Scenario:** Attempt in-place object/array mutation, return undeclared keys or invalid values, and exercise each step's declared input bindings.
  - **Expected Result:** Read-only state is enforced; deltas merge deterministically; each node receives only explicitly bound inputs rather than the full accumulated state; references to undeclared or cross-branch-absent state are compile-time data-contract errors.
  - **Failure Behavior:** Mutation throws; malformed/undeclared delta fails before downstream execution with typed data-contract diagnostics (including `template_unresolved` / `template_malformed` where applicable). Raw credentials/secret envelopes are rejected under REQ-009; untrusted JSON parsing uses the prototype-key contract in REQ-010.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent `WorkflowBuilder` DSL: Design Philosophy & Core Contracts; §`.addStep(name, handler, options?)` — Sequential State-Reducer Node; §Typed `WorkflowBuilder`, Graph IR (`WorkflowBlueprint`) & `AgentContext` Surface
- **Links:** REQ-009, REQ-010, ADR-006, ADR-018, RFC-001, RFC-002, RFC-400, 3.1.PL-01, 3.1.PL-04, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** Authoring-time TypeScript guarantees do not replace runtime validation. There is no `z.any()` escape hatch in workflow input/state contracts.

### REQ-108: Path-Aware Type Inference

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Builder generics shall propagate guaranteed state by path, using field-overwrite merges and discriminated unions at exclusive branch joins.
- **Verification:**
  - **Scenario:** Type-check compile-pass and `@ts-expect-error` compile-fail cases for branch-only fields, common fields, optional updates, recovery/skipped steps, arbitrary jumps, and empty/partial parallel results.
  - **Expected Result:** Branch-specific fields require discriminant narrowing; common guaranteed fields remain available; optional properties never become guaranteed; `results[0]` remains possibly undefined; recovery and arbitrary-jump paths conservatively fall back to declared state.
  - **Failure Behavior:** Type inference never widens branch-specific data into a guaranteed value or erases conflicting unions to `any`/a lossy intersection; runtime Zod validation still runs on every step.
  - **Method:** Type Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Structured Path-Aware Type Inference (BD-03 / 3.1.UR-04 — resolved)
- **Links:** REQ-107, ADR-017, ADR-018, RFC-002, 3.1.UR-04, 3.1.PL-04
- **Notes:** The compile-pass / compile-fail matrix in the Scenario is the required proof standard.

### REQ-109: Sequential Steps, Choices, and Explicit Loop Exits

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The graph builder shall express sequential steps, pure conditional choices, and bounded post-test loops with explicit exit predicates.
- **Verification:**
  - **Scenario:** Compile valid sequential and conditional flows, a bounded `.repeatUntil()` pipeline, a no-match exclusive choice, a dynamic invalid target, and an unguarded cycle.
  - **Expected Result:** Choice routers are pure and read-only; loop predicates are synchronous and pure; branch routes resolve to declared nodes; loop nodes have executable content and scoped targets; exclusive choices record predicate/default routing.
  - **Failure Behavior:** No implicit branch fallback is permitted: unmatched choices fail with `no_branch_matched` unless an explicit `otherwise` exists; invalid dynamic targets fail closed with `TopologyRoutingError`; unguarded cycles and `errorPolicy: 'continue'` without an explicit error route are rejected.
  - **Method:** Unit Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.addChoice(name, router)` — Conditional Routing Gateway; §`.repeatUntil(name, config)` — Iterative Cyclic Loop Block; §Explicit Loop Exit Predicates in Workflow Definitions; §Workflow-First Architecture with Bounded Autonomy
- **Links:** REQ-106, REQ-108, ADR-014, RFC-002, 3.1.PL-01, 3.1.PL-02
- **Notes:** Forward-compatible runtime routing errors do not authorize a fallback branch.

### REQ-110: Parallel Fan-Out and Hypothesis Fork Isolation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Parallel fan-out and hypothesis branches shall operate on isolated read-only snapshots and commit only a deterministic, schema-validated fan-in delta.
- **Verification:**
  - **Scenario:** Execute parallel item branches and multiple hypothesis branches with sibling mutations, partial failures, empty results, and attempted mutating capabilities before merge.
  - **Expected Result:** Parallel branches cannot mutate shared parent state; ordered results enter the reducer; type unions and failure results are preserved. Hypothesis forks contain at least two non-empty branches, each receives an isolated frozen state clone, and merge runs as an Activity/Local Activity that commits only its selected delta.
  - **Failure Behavior:** Cross-branch jumps and irreversible write capabilities in hypothesis branches fail closed; no branch side effect is committed before the merge gate selects a winner.
  - **Method:** Integration Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.addParallelForEach(name, config)` — Concurrent Fan-Out / Fan-In Node; §`.addHypothesisFork(name, config)` — Multi-Hypothesis Simulation Branching; §Sub-Agent Delegation Semantics in Graph Authoring
- **Links:** REQ-108, ADR-007, ADR-014, ADR-017, RFC-002, RFC-400, 3.1.PL-01, 3.1.UR-01
- **Notes:** `collect-errors` and failed-branch handling preserve failure unions; no non-empty-array assumption is permitted.

### REQ-111: Approval Gate Schema and Digest Binding

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** An authored approval gate shall validate its decision payload against a declared schema and bind the approval to the canonical action digest and capability version.
- **Verification:**
  - **Scenario:** Submit valid, malformed, modified, expired, duplicate-responder, and unauthorized approval decisions.
  - **Expected Result:** `approvalData` is inferred from the schema; valid approval/rejection/modify paths produce state deltas or declared routes; settlement is atomic and single-responder; the approval resolves against the same SHA-256-bound staged payload.
  - **Failure Behavior:** Digest mismatch or expired approval rejects execution; `modify` requires re-stage and a fresh digest; TTL expiry fails closed. Multi-approver quorum chains remain deferred as `DF-09`.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.requireApproval(name, config)` — Durable Human-in-the-Loop (HITL) Gate
- **Links:** ADR-007, ADR-021, RFC-002, RFC-201, RFC-400, 3.1.PL-01, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** The authoring API declares the gate; Subsystems 02, 04, and 06 own suspension, authorization, digest enforcement, and approval UI/settlement.

### REQ-112: Durable External Signal Gate

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A signal gate shall accept only schema-valid, cryptographically verified, single-use callbacks correlated to the server-bound tenant, run, and gate.
- **Verification:**
  - **Scenario:** Deliver matching, unmatched, replayed, expired, malformed, and unverified callback payloads before and after the configured wait timeout.
  - **Expected Result:** Only a verified matching signal wakes the workflow and commits a validated state delta; unmatched payloads do not wake it; timeout follows the deterministic `onTimeout` recovery path.
  - **Failure Behavior:** Invalid, replayed, or out-of-scope signals are rejected without waking execution; the gate remains a durable zero-compute wait until signal or timeout.
  - **Method:** Integration Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.waitForSignal(name, config)` — Durable External Webhook & Event Gateway
- **Links:** ADR-001, ADR-020, ADR-021, RFC-002, RFC-200, RFC-201, 3.1.PL-01, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Callback URL minting, verification, and signal lifecycle are execution/control-plane contracts, not author closure I/O.

### REQ-113: Checkpoint as Business Milestone

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A `.checkpoint()` node shall record an append-only, idempotent business milestone that is never used as a resume cursor or restore point.
- **Verification:**
  - **Scenario:** Execute a checkpoint with and without optional schema-validated data, retry its Activity, and attempt to resume/rewind from the checkpoint.
  - **Expected Result:** Compilation performs no I/O; unique checkpoint names are enforced; execution appends an idempotent `RunStore` milestone and optional encrypted, versioned `ArtifactRef` snapshot; only Temporal owns execution/resume position.
  - **Failure Behavior:** Credential-shaped snapshot content is rejected; checkpoint execution never rewinds state or undoes mutations; persistence failure is surfaced by the Activity contract.
  - **Method:** Integration Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.checkpoint(name)` — Declarative Business Milestone Anchor
- **Links:** ADR-006, RFC-002, RFC-501, 3.1.PL-01, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** The standalone `CheckpointStore`/second resume authority is retired; see 07 REQ-009 for secret exclusion.

### REQ-114: Streaming Step Delivery

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A streaming step shall emit out-of-band `AgentStreamPart` deltas and commit only its compact validated final state delta.
- **Verification:**
  - **Scenario:** Stream successfully, disconnect and reconnect using `Last-Event-ID`, fail/cancel an attempt after partial output, and retry.
  - **Expected Result:** Default delivery is hybrid live plus bounded, cursorable replay; only the completed result enters durable workflow state; each retry has distinct `(attempt, seq)` identifiers; the default failure policy discards partial output.
  - **Failure Behavior:** Disconnect is not cancellation; cancellation requires explicit action. Optional `expose-incomplete` is visibly incomplete and redacted. Retention and redaction policy cannot be weakened by an author.
  - **Method:** Integration Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.addStreamingStep(name, handler, options?)` — Real-Time Generative Streaming Node
- **Links:** ADR-003, ADR-008, ADR-010, ADR-017, RFC-002, RFC-006, 3.1.UR-01, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** `AgentStreamPart` wire validation and redaction are governed by RFC-006 and 07 REQ-024.

### REQ-115: Linear Activity-Hosted State Migrations

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A versioned workflow definition shall declare a complete, monotonic migration chain whose upcasters execute sequentially in Activities and validate against the current state schema.
- **Verification:**
  - **Scenario:** Compile contiguous and gapped migration chains; resume a parked older-version run; migrate valid and invalid historical state.
  - **Expected Result:** `currentVersion` is a positive, monotonically increasing integer; `.compile()` accepts complete `v1-to-v2` through `v(N-1)-to-vN` chains; pure synchronous upcasters execute outside the workflow isolate without network, wall-clock, or random-ID access; valid state passes `safeParse`; historical records remain immutable and operators receive a migration notice.
  - **Failure Behavior:** Missing links fail compilation; invalid migrated state fails terminally with `StateMigrationValidationError`; historical parsers accept supported parked shapes without relaxing new-run admission.
  - **Method:** Replay Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureVersion(config)` — Schema Evolution & Mid-Flight State Migrations
- **Links:** ADR-006, ADR-014, ADR-017, ADR-018, RFC-002, RFC-004, RFC-006, RFC-501, 3.1.UR-01, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** Interpreter changes use `patched`/`getVersion`; author handler changes use pinned revision identity.

### 2.3 Extensions, helpers, guardrails, and AgentContext

This area delivers declarative budget, throttling, resilience, storage, and compliance guardrails; schedules and the typed `AgentContext` facade; test harnesses; and lifecycle extensions (3.1.PL-07–PL-10, 3.1.UR-05–UR-06).

### REQ-116: Single Controlled Workflow Extension API

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Workflow authors shall extend behavior only through `.extend({ authoring?, execution?, events? })` within the four ADR-019 lanes.
- **Verification:**
  - **Scenario:** Register authoring, execution, and custom-event hooks; attempt graph mutation, raw I/O, security-policy override, telemetry export, platform-event mutation, and error swallowing.
  - **Expected Result:** Authoring hooks validate/annotate only and produce deterministic IR; execution wrappers run inside the step Activity once per attempt in registration order; only `author.*` events may be transformed before the mandatory platform egress chain.
  - **Failure Behavior:** Graph mutation, privileged enforcement, OTel/APM export, raw external effects, author modification/suppression of canonical platform events, and silent error-to-success conversion are rejected; governance/security denials cannot be caught or overridden.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.extend(extensionPlugin)` — Composition-Based Middleware & Lifecycle Extensions
- **Links:** ADR-003, ADR-019, RFC-001, RFC-006, 3.1.UR-06, CD-09, CD-13, REQ-022, REQ-024, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** No author extension can opt out of the mandatory platform chain.

### REQ-117: Typed Curried Helpers

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `.useHelpers()` shall add typed curried helpers to the builder without replacing previously accumulated helper types.
- **Verification:**
  - **Scenario:** Chain multiple helper dictionaries and call each helper from a step with inferred parameters and results.
  - **Expected Result:** The builder exposes the intersection of helper types and hides the leading context parameter at call sites; helper context is read-only and unit-testable.
  - **Failure Behavior:** Helpers cannot mutate state or invoke external effects outside governed step/capability interfaces; invalid helper signatures fail type checking.
  - **Method:** Type Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.useHelpers(helpers)` — Curried Domain Utility Facade; §Typed `WorkflowBuilder`, Graph IR (`WorkflowBlueprint`) & `AgentContext` Surface
- **Links:** REQ-107, RFC-001, 3.1.PL-04
- **Notes:** The helper type accumulator is `THelpers & TNewHelpers`; in-place builder mutation and type-erasing mixin reduction are not accepted designs.

### REQ-118: FinOps Guardrail Authoring

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `.configureFinOps()` shall compile explicit decimal-safe `Money` and independent hard run limits for spend, total tokens, steps/LLM calls, and wall-clock duration.
- **Verification:**
  - **Scenario:** Compile valid and invalid budgets, mismatched rate-card currencies, warning thresholds, and runs with provider usage missing.
  - **Expected Result:** `Money` uses integer micro-units and ISO 4217 currency; budget and active rate-card currencies match; warning thresholds are optional; unknown usage has a default `maxUnknownCallsPerRun` of `1`; logical-run budget counters do not reset across retries, fan-out, child runs, or restarts.
  - **Failure Behavior:** Currency mismatch fails with `FINOPS_CURRENCY_MISMATCH`; any hard limit fails with `FINOPS_BUDGET_EXCEEDED`; the unknown-usage cap fails with `FINOPS_UNKNOWN_USAGE_LIMIT`; usage is never coerced to zero.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureFinOps(config)` — Declarative Budget & Cost-Ceiling Guardrails
- **Links:** ADR-009, ADR-012, RFC-005, RFC-007, 3.1.PL-07, 3.2.PL-06, 3.3.PL-03, 3.3.PL-04, REQ-028, REQ-029, REQ-030, REQ-031, REQ-032, REQ-033, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** FX conversion is deferred as `DF-14`; locale/language never changes budget currency. See 07 REQ-028–REQ-033 for canonical accounting ownership.

### REQ-119: Monotonic Compliance Guardrails

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `.configureCompliance()` shall permit a workflow to add restrictions but never weaken the tenant/platform redaction, isolation, or retention policy floor.
- **Verification:**
  - **Scenario:** Compile stricter and weaker workflow settings against a stricter operator baseline and irreversible-only V1 redaction.
  - **Expected Result:** Stricter settings compose monotonically; policy floor and non-overridable redaction remain active at every boundary; compliance attestations use the governed audit interface.
  - **Failure Behavior:** Weakened policy, reversible tokenization, or invalid configuration fails closed/boot validation; no formal certification claim is inferred from configuration.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureCompliance(config)` — Declarative Regulatory & Privacy Guardrails
- **Links:** ADR-008, RFC-004, 3.1.PL-07, REQ-007, REQ-008, REQ-011
- **Notes:** Reversible tokenization is deferred as `DF-10`; compliance policy and redaction engine are owned by Subsystem 07.

### REQ-120: Throttling Guardrails

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `.configureThrottling()` shall compile author-declared concurrency and rate ceilings that can only tighten platform and tenant ceilings.
- **Verification:**
  - **Scenario:** Configure workflow limits below and above the platform maximum and exercise model/capability calls at the limit.
  - **Expected Result:** Compiled/started limits are clamped to the platform ceiling and enforced at the `ModelExecutor` and `CapabilityGateway` boundaries.
  - **Failure Behavior:** Invalid or unclampable configuration fails validation; author configuration cannot raise quotas or bypass governed pacing.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureThrottling(config)` — Declarative Concurrency & Rate-Limit Guardrails
- **Links:** ADR-001, ADR-007, RFC-005, RFC-400, 3.1.PL-07, REQ-031, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** This requirement defines authoring semantics only; exact tenant/platform ceilings belong to operator configuration and their owning subsystem.

### REQ-121: State-Schema-Based History Rollover

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `.configureStorage()` shall declare history and per-occurrence payload bounds while preserving all cross-rollover workflow data in validated state or opaque `ArtifactRef` values.
- **Verification:**
  - **Scenario:** Cross a configured history-size or byte-budget threshold with state in the schema, closure-local state, and oversized activity payloads.
  - **Expected Result:** Rollover occurs proactively while the workflow task has headroom; only validated state and interpreter cursors survive; oversized payloads are claim-checked before Activity scheduling.
  - **Failure Behavior:** Closure/module-local mutable state is not treated as durable; unbounded inline payloads are rejected/offloaded; no store becomes a second resume authority.
  - **Method:** Integration Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureStorage(config)` — Declarative History Compaction & Persistence Policy
- **Links:** ADR-006, ADR-020, RFC-200, RFC-501, 3.1.PL-07, REQ-009, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Any event/byte ceilings not fixed in accepted sources are operator-configured; this requirement does not adopt discovery-only sample thresholds.

### REQ-122: Resilience Policy Compilation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `.configureResilience()` shall compile bounded Temporal retry policies that may add non-retryable error codes but cannot remove platform non-retryables or configure author-level circuit breakers.
- **Verification:**
  - **Scenario:** Compile valid retry policies and boundary values; submit `maximumAttempts` values above `5`, `0`, below `1`, non-finite, and unbounded values; separately exercise partial/unknown/zero-duration overrides at worker boot; attempt security-code removal and a `circuitBreakers` field.
  - **Expected Result:** `maximumAttempts` uses the `[1, 5]` clamp ceiling (default `2` for general steps and `3` for transient model/provider steps), with authored values outside that interval rejected; `backoffCoefficient` is clamped to `[1.0, 4.0]` (default `2.0`); `maximumInterval` is clamped to `60s`, or `300s` for provider-rate-limited connectors. Finite `startToCloseTimeout` and `scheduleToCloseTimeout` values must be strictly greater than `0ms` and are clamped to a `24h` maximum; `startToCloseTimeout` defaults to `10m`. Finite retry bounds derive from the frozen, boot-validated Activity profile; same-target retries belong to Temporal; L0 may only redirect/fail over to compliant eligible targets.
  - **Failure Behavior:** `maximumAttempts` above `5`, below `1`, non-finite, or unbounded fails `.compile()` deterministically; non-positive/non-finite timeout values fail validation, and partial/unknown overrides plus zero/sub-nanosecond durations fail worker boot validation. Authors cannot remove platform non-retryables or configure shared cooldowns. Unclassified post-write failures reconcile rather than retry; `429`/`Retry-After` releases the worker slot. Failure envelopes use the shared `DefaultFailureConverter({ encodeCommonAttributes: true })` contract; ambiguous idempotent writes return `idempotency_conflict` rather than repeat a potentially committed effect.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.configureResilience(config)` — Declarative Retry Policies & Circuit Breakers
- **Links:** ADR-014, RFC-002, REQ-001, REQ-002, REQ-034, REQ-035, REQ-036, 3.1.PL-07, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** These author-facing ceilings resolve the retry-policy threshold for this requirement; RFC-002's in-call candidate bound and unrelated cooldown/`Retry-After` thresholds remain separately governed. Circuit-breaker author fields and `CircuitBreakerOpenError` as a mandatory non-retryable are superseded.

### REQ-123: Explicit Terminal Outcomes

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A terminal-outcome handler shall represent a named, statically reachable workflow exit that leaves final workflow state unmodified.
- **Verification:**
  - **Scenario:** Compile reachable and unreachable terminal outcomes and handlers returning `void` or a state delta.
  - **Expected Result:** Targets resolve to declared steps/gates/outcomes; terminal handlers receive immutable final state and may emit governed artifacts/notifications/attestations.
  - **Failure Behavior:** A handler returning a state delta or an unresolved target fails compilation; no terminal outcome is silently inferred from model text.
  - **Method:** Unit Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.setTerminalOutcome(name, handler, options?)` — Named Pipeline Exit Gates
- **Links:** ADR-014, RFC-002, 3.1.PL-01, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** A terminal outcome may be explicit or use the interpreter's declared implicit completion boundary.

### REQ-124: Declarative Schedule Templates and Pre-Filters

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A workflow schedule declaration shall compile a validated recurrence and pure deterministic pre-filter without activating a live schedule.
- **Verification:**
  - **Scenario:** Compile schedule presets and valid/invalid RRULE/cron values using explicit IANA timezones and evaluate actionable/no-op pre-filters.
  - **Expected Result:** `Once`, `Hourly`, `Daily`, `Weekly`, and `Monthly` presets plus validated RRULE/cron preview the next 3–5 computed run timestamps with DST effects visible; a deterministic, read-only pre-filter suppresses a non-actionable tick before Temporal start or LLM spend; automation principal and scoped capabilities are declared.
  - **Failure Behavior:** Invalid schedule/timezone or missing principal binding is rejected; unattended prompts are prohibited and approval/action gates require an accountable role/target; a pre-filter cannot invoke LLMs, tools, or external effects; compile-time templates never activate a Temporal Schedule; live schedule lifecycle remains with Subsystem 02.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Typed Schedule Policy Schema & Safe Defaults (P17); §Declarative Schedules, Event Triggers & Deterministic Pre-Filters
- **Links:** ADR-001, ADR-020, ADR-021, RFC-200, RFC-201, 3.1.PL-08, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** The authoring SDK compiles policy/templates only; activation, overlap, and schedule runtime belong to Subsystem 02.

### REQ-125: Author-Facing AgentContext and Verified Identity

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The author-facing `AgentContext` shall expose typed platform and runtime facades bound to a non-empty, server-verified `tenantId` and principal reference.
- **Verification:**
  - **Scenario:** Inspect generated context types and execute through platform capability, runtime bridge, and worker-local hook categories with missing, empty, spoofed, and cross-tenant identity values.
  - **Expected Result:** `catalog`, `search`, `urlReader`, and `notifications` are governed `platform.*` capabilities; `tools`, `permissions`, `auth`, `userInfo`, `cache`, `discovery`, `scheduler`, and `observations` are typed Activity/runtime bridges, not model-selectable tools; `lifecycle` and `health` are worker-local only. Search and catalog results are permission-filtered and projected to bounded summaries/citations; cache values are volatile and tenant-scoped; URL reads use explicit domain allowlists and large payloads use `ArtifactRef`.
  - **Failure Behavior:** No anonymous/null tenant fallback, caller-controlled identity, raw credential, direct DB/client, unfiltered URL reader, or Backstage in-memory DI access is exposed; unresolved/empty/spoofed identity fails closed. User-standing failure never falls back to broader service standing. Callback tokens are ephemeral and never enter state/cache; health eviction is worker-only and reserved for unrecoverable process corruption after required attestation, never transient failures.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent `WorkflowBuilder` DSL: Design Philosophy & Core Contracts; §`ctx.auth.getPluginRequestToken(options)` — Service-to-Service Backstage Plugin Auth; §`ctx.cache.get(key)` — Tenant-Isolated Distributed Cache Retrieval; §`ctx.cache.set(key, value, ttlMs?)` — Bounded Distributed Cache Offloading; §`ctx.catalog.getSystemDependencies(systemId)` — Software Catalog Impact Graph Lookup; §`ctx.discovery.getBaseUrl(pluginId)` — Internal Backstage Service Discovery; §`ctx.health.flagLivenessFailure(reason)` — Worker Container Eviction Escape Hatch; §`ctx.lifecycle.addShutdownHook(hookFn)` — Activity-Scoped Cleanup & Eviction Hook; §`ctx.notifications.send(targetRef, content)` — Multi-Channel Backstage Alerting; §`ctx.notifications.requestAction(targetRef, config)` — Interactive Inbox Task Gate; §`ctx.permissions.authorize(options)` — Granular Runtime RBAC Evaluation; §`ctx.plugin.getId()` — Immutable Workflow Origin Plugin Reflection; §`ctx.scheduler.scheduleTask(config)` — Declarative Recurring Workflow Scheduling; §`ctx.search.query(text, options)` — Backstage TechDocs & Catalog RAG Lookup; §`ctx.urlReader.readUrl(url, options?)` — Multi-Provider SCM & Artifact Fetching; §`ctx.userInfo.getUserInfo(credentialOrRef)` — Verified Principal Profile Resolution
- **Links:** ADR-001, ADR-006, ADR-007, ADR-008, ADR-020, ADR-021, RFC-200, RFC-201, RFC-400, RFC-501, CD-04, CD-07, CD-08, 3.1.PL-09, 3.1.UR-05, REQ-009, REQ-014, REQ-016, REQ-017, REQ-018, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Cache calls remain volatile and tenant-scoped; request-action suspends the workflow rather than holding an Activity thread; health eviction targets only the dedicated worker, never the Backstage control plane. High-risk permission denies are explicit, not hardcoded role checks. Tokens are ephemeral and never enter workflow state or cache; RFC-201/ADR-021 custody rules apply (B1 only without M4; M4 requires isolated B2).

### REQ-126: Declarative Vector Operations

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Fluent vector operations shall reference logical stores and embedding profiles and compile to tenant-bound Temporal Activity nodes.
- **Verification:**
  - **Scenario:** Compile and execute vector search/upsert using author filters and attempt to inject a driver/client, credentials, or tenant override.
  - **Expected Result:** Compilation emits the vector-store capability requirement; all input projection, embeddings, vector I/O, and search/upsert execute in Activities; results are bounded top-k values or opaque artifact references.
  - **Failure Behavior:** Workflow authors cannot select a concrete driver or set/widen tenant scope; missing, empty, spoofed, or cross-tenant scope is denied. Activity retries use stable idempotency identity for writes.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent API Vector Store & RAG Primitives
- **Links:** ADR-001, ADR-002, RFC-002, RFC-200, RFC-201, RFC-500, RFC-501, 3.1.PL-09, 3.5.UR-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Catalog relationship lookup remains distinct from vector similarity; PostgreSQL governed memory is not the author-facing general vector API.

### 2.4 Goal reconciliation authoring

This area delivers an opt-in goal-reconciliation wrapper over ordinary workflows, with approved immutable goals, predicate evidence, bounded serial repairs, isolated execution environments, and publication separated from verification (3.1.UR-02).

### REQ-127: Opt-In Goal-Reconciliation Contract

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A workflow shall enable goal reconciliation only through `.withGoalReconciliation({ contract, repairEntry })` over the ordinary fluent graph.
- **Verification:**
  - **Scenario:** Compile ordinary workflows and opt-in reconciled workflows with missing/empty predicates, duplicate predicate IDs, mutable contracts, and multiple repair entries.
  - **Expected Result:** Ordinary workflows retain ordinary behavior; reconciliation uses exactly one serial repair entry; runtime schema validation checks target/scope, predicates, verifier pins, environment, and budgets; approved `GoalRevision` is canonicalized and bound by lowercase SHA-256 digest.
  - **Failure Behavior:** Empty predicate vectors or invalid contract configuration fail validation; compilation/prompt/memory/LLM-drafted criteria never constitute approval; every material change requires a new revision and approval.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Goal Reconciliation Contracts & Predicate Vectors; §Opt-In Goal Reconciliation Mode Over Fluent Workflows; §Runtime-Validated Goal Contract & Canonical Revision Digests (P0)
- **Links:** ADR-001, ADR-006, ADR-007, ADR-008, ADR-009, ADR-012, RFC-007, RFC-201, RFC-400, RFC-501, 3.1.UR-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Approval is checked at workflow start and every resume. `DF-16` policy auto-approval and autonomous recurring goals are excluded; no ad-hoc approval authority is created here.

### REQ-128: Goal Observation and Honest Convergence

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Goal reconciliation shall converge only when every acceptance and guard predicate in a non-empty observation vector passes against the same candidate and environment-profile digests.
- **Verification:**
  - **Scenario:** Return each of `pass`, `fail`, `error`, and `unknown`; mutate a candidate after a prior pass; return an empty observation set; and retry a failed verifier.
  - **Expected Result:** The whole vector is rerun after every repair; changed candidate invalidates prior evidence; verdict/evidence pins include candidate digest, verifier version, environment-profile digest, observation time, and `ArtifactRef`; repair inputs contain only bounded actionable failure evidence.
  - **Failure Behavior:** Empty/missing vectors are contract failures, never success; `error`/`unknown` never count as pass; transient errors retry only within bounded policy, permanent checker/configuration errors halt with `error`; repair agents cannot self-declare convergence.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Goal Reconciliation Contracts & Predicate Vectors; §Runtime-Validated Goal Contract & Canonical Revision Digests (P0)
- **Links:** ADR-008, ADR-012, RFC-007, RFC-501, 3.1.UR-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** `converged` means only that declared checks passed for the observed candidate; it is not approval, merge, or deployment.

### REQ-129: Goal Environment and Delegation Bounds

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Goal-reconciliation definitions shall bind an immutable, digest-pinned execution environment and a child delegation whose scope, authority, depth, budget, and deadline are no wider than its parent.
- **Verification:**
  - **Scenario:** Define a pinned runner image, resource limits, network `none` or allowlist, deterministic setup commands, and a child with wider scope/authority; attempt to access undeclared repositories.
  - **Expected Result:** Environment configuration pins a container image digest, resource limits, network `none` or an explicit allowlist, and deterministic setup commands before dispatch; held-out checks and verifier inputs are isolated from repair write access; no ambient credentials are available; multi-repository targets are explicitly enumerated; child subgoal, bounded sub-budget/depth, narrow tool/provider scope, and structured return schema are declared.
  - **Failure Behavior:** Unlisted resources, non-allowlisted environment variables, invalid/widened delegation, and degraded isolation fail closed or are explicitly audited per the delegated-runner contract; ambient credentials are never inherited and child authority never widens parent authority.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Explicit Environment Profile & Multi-Repo Scope Declaration (P9); §Explicit Child-Agent Delegation Primitives (P10); §Sub-Agent Delegation Semantics in Graph Authoring; §Quarantine Sub-Agents for Untrusted Data Ingestion
- **Links:** ADR-007, ADR-011, ADR-012, ADR-021, RFC-007, RFC-201, RFC-400, 3.1.PL-03, 3.1.UR-02, REQ-014, REQ-044, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Repair loops are single-owner; parallel goal repairs and multi-goal orchestration are deferred as `DF-15`. No platform-managed WASM or microVM sandbox is implied.

### REQ-130: Goal Publication Separation and Logical-Run Budgets

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Goal-reconciliation execution shall account for iterations, dispatches, elapsed time, and cost across the entire logical run and separate verified-candidate production from publication.
- **Verification:**
  - **Scenario:** Retry Activities, restart workers, exhaust each budget dimension, produce a verified candidate, and request PR/merge/deployment publication.
  - **Expected Result:** Counters survive retry/restart; `maxCost` uses decimal-safe `Money`; a stuck window detects identical failing predicate IDs and non-improving comparable scores independently of hard caps; terminal reason is exactly `converged`, `stuck`, `over_budget`, `error`, or `cancelled`; verified candidate and evidence are retained as references.
  - **Failure Behavior:** Hard caps yield `over_budget`; uncertain writes reconcile before retry; publication requires a separate authorized capability and approval path; no self-assertion or “converged” status can publish automatically.
  - **Method:** Replay Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Goal Reconciliation Contracts & Predicate Vectors; §Opt-In Goal Reconciliation Mode Over Fluent Workflows
- **Links:** ADR-007, ADR-009, ADR-012, ADR-014, RFC-002, RFC-005, RFC-007, RFC-400, RFC-501, REQ-029, REQ-031, 3.1.UR-02, 3.7.UR-06, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Automated publication additionally waits for the preregistered comparative evaluation gate. Online production evaluations remain separate under SD-20.

### 2.5 Skills, slash prompts, capability packs, and portable definition contracts

This area delivers GitOps-managed skill bundles and agent-authored pull requests, manifest-admitted typed slash prompts, versioned capability packs, and deterministic portable definitions (3.1.PL-11–PL-12, 3.1.UR-03).

### REQ-131: GitOps Skill and Prompt Supply Chain

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Workflow-bound skills and prompts shall be immutable Git/OCI-pinned authored inputs admitted through the governed supply-chain path.
- **Verification:**
  - **Scenario:** Admit pinned and floating references; modify a skill after admission; load pinned and revoked skill files; submit human- and agent-authored changes; use an inline prompt.
  - **Expected Result:** Git is the sole prompt/skill source of truth; immutable commit SHA/OCI digest and SHA-256 content hashes are verified at discovery and before mounting; canonical `SKILL.md`, `scripts/`, `references/`, and `assets/` layout and required frontmatter are checked; every PR gate emits blocking SARIF/JSON; shared agent-authored changes use a branch and PR; the inline prompt escape hatch is one-line and constrained.
  - **Failure Behavior:** Floating refs, digest mismatch (`SECURITY_DIGEST_MISMATCH`), missing/disabled/collided required guards, invalid frontmatter, path traversal, symlinks, special files, and stale drafts fail closed; revocation is checked on every read; required skill content over budget is not silently omitted. Tainted workflows require explicit `WRITE_HIGH` human approval before authoring shared skills/schedules.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §GitOps-Managed Modular Skill Bundles & Eligibility Manifests; §Author-Bound Skill Bundles — Immutable Snapshot Pinning, Per-Read Re-Authorization & Bounded Progressive Disclosure (normative, Extensibility Finding #8; `3.1.PL-05`, `SD-18`; no new ADR/RFC, no renumbering; launch scope unchanged); §Skill Provenance, Namespace Isolation & Declarative-Only Invariant (normative, Extensibility Finding #8; `SD-18`; no new ADR/RFC, no renumbering; launch scope unchanged); §Immutable Control Plane, Branch-and-PR Skill Authoring & Revision Pinning; §Model-Agnostic Skill Authoring & `testedModels` Frontmatter
- **Links:** REQ-102, ADR-003, ADR-004, ADR-008, ADR-018, ADR-021, RFC-003, RFC-201, RFC-400, RFC-501, 3.1.PL-05, 3.1.PL-11, 3.1.UR-03, REQ-043, REQ-051, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Skill material is lower-trust declarative content, never authority; scripts execute only through governed capabilities. Runtime CMS, floating versions, and direct `main` commits are prohibited.

### REQ-132: Manifest-Admitted Typed Slash Prompts

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A plugin-contributed slash prompt shall compile into a typed, digest-bound `ExtensionManifestEntry` with exactly one admitted workflow or agent target.
- **Verification:**
  - **Scenario:** Compile slash prompts with valid input schemas, both/neither targets, dangling/cross-plugin targets, duplicate commands, and reserved command collisions.
  - **Expected Result:** Prompt metadata, input JSON Schema, target, primary `/<command>`, and canonical `/<pluginId>:<command>` alias enter the manifest digest and are frozen at boot; preview confirmation is required.
  - **Failure Behavior:** Compilation/admission/boot rejects collisions with `/model`, `/workflow`, `/`, `/agent`, `/troubleshoot` or another prompt; invalid target or target cardinality fails closed. No mutable prompt CMS, end-user command library, or ambient clipboard/location collector is introduced.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §GitOps/Manifest-Admitted Plugin Slash Prompts (`defineSlashPrompt`) — Authoring SDK Contract (normative, Extensibility Finding #9; `3.1.PL-12`/`3.1.PL-05`/`CD-14`; no new ADR/RFC, no renumbering; Launch)
- **Links:** REQ-102, ADR-018, ADR-019, ADR-020, RFC-001, RFC-200, 3.1.PL-05, 3.1.PL-12, 3.6.UR-06.1, 3.3.UR-06.2, 3.5.PL-06, 3.5.PL-11, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** `.input()` is the source for JSON Schema; `entityRef()`/`runRef()` validate shape but do not authorize. `OOS-05` and `OOS-16` remain exclusions.

### REQ-133: Versioned Agent Capability Packs

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `defineAgentCapabilityPack()` shall validate a declarative, semantically versioned pack manifest without embedding mutable builder state or executable runtime functions in Graph IR.
- **Verification:**
  - **Scenario:** Validate pack identity/version and agent, skill, capability, stop-hook, and lifecycle-hook declarations, then compile and replay-test the pack with the authoring harness.
  - **Expected Result:** Pack definitions are strict-schema validated, immutable, independently testable, and included in revision identity where their manifest entries affect behavior.
  - **Failure Behavior:** Invalid declarations or mutable/untyped config fail validation; capability execution remains separately governed through `CapabilityGateway`.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`defineAgentCapabilityPack` Contract & Semantic Versioning
- **Links:** ADR-004, ADR-007, ADR-018, RFC-003, RFC-400, 3.1.PL-11
- **Notes:** This requirement is about the public declarative contract, not implementation module boundaries.

### REQ-134: Portable Prompt and Model Authoring

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Workflow and agent definitions shall express logical instructions, prompt modes, model tiers, and data-sensitivity intent without provider-specific prompt syntax or provider SDK imports.
- **Verification:**
  - **Scenario:** Compile model-family-neutral definitions and route their logical roles to different eligible deployments.
  - **Expected Result:** Model/provider-specific formatting is deferred to the runtime prompt/model adapter; logical tiers and `modelRef` remain eligible for centralized policy routing.
  - **Failure Behavior:** Vendor-specific provider packages, raw provider model IDs as authorization, and provider prompt hacks are not part of portable authoring definitions.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Model-Agnostic Skill Authoring & `testedModels` Frontmatter; §Declarative Agent Persona, Operating Manual & Prompt Mode Configuration; §Provider-Neutral Authoring vs. Model-Specific Prompt Compilation; §Logical Model Tier Slots (`primary` vs. `utility`) in Agent Definitions; §Logical `modelRef` & Data-Sensitivity Routing in Agent Definitions
- **Links:** REQ-100, ADR-008, ADR-019, RFC-001, 3.1.PL-05, 3.1.PL-06, [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** `testedModels` is optional metadata; model resolution, failover provenance, and deployment eligibility belong to Subsystem 03.

### REQ-135: Data-Only Definition Manifest Compilation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `.compile()` shall seal the builder and emit deterministic, versioned, JSON-serializable `graphIR`/`DefinitionManifest` data separately from the worker handler bundle.
- **Verification:**
  - **Scenario:** Compile the same definition repeatedly and inspect manifest fields, digests, handler references, graph structure, extension entries, schemas, and worker artifacts.
  - **Expected Result:** The manifest carries `irVersion: 1` and `manifestVersion: 1`, canonical JSON Schema projections, required capability metadata, and stable `(definitionId, manifestDigest, handlersDigest)` identity; live closures and framework clients remain only in the worker artifact; public contracts expose Standard Schema/JSON Schema rather than Zod internals.
  - **Failure Behavior:** Empty graph, duplicate node IDs, dangling edges, unimplemented features, invalid schemas, nondeterministic IR, digest mismatch, or unsupported manifest shape fails compilation/admission/boot; a worker missing the pinned handler digest rejects with non-retryable `revision_unavailable`; there is no nearby-revision fallback. New-run admission is strict while historical parsers retain supported parked-run shapes.
  - **Method:** Contract Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent `WorkflowBuilder` DSL: Design Philosophy & Core Contracts; §`.compile()` — Static Topology Verification & Sealed Blueprint Finalizer; §Fluent Builder Architecture & Modular Trait Composition; §Fluent SDK Module Map & Compiler Serialization Boundary; §Compile-Time Validation vs. Runtime Execution Boundary; §Typed `WorkflowBuilder`, Graph IR (`WorkflowBlueprint`) & `AgentContext` Surface; §Pre-Flight Graph Validation Engine (`graphValidator`)
- **Links:** REQ-102, REQ-107, ADR-018, ADR-019, ADR-020, RFC-001, RFC-002, RFC-200, RFC-400, RFC-501, CD-03, CD-05, 3.1.PL-01, 3.1.PL-04, 3.1.PL-05, REQ-009, REQ-010, REQ-011, REQ-018, REQ-046, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Static compilation is pure and offline. At run admission, the control plane additionally validates the pinned graph/schema, executor/capability availability, worker compatibility, and caller preflight policy and returns typed `failedCheck`, `activeRevisionId`, `nodeId`, `runStarted: false`; worker-side drift validation remains. Those seams are owned by 02/06.

### REQ-136: Static Topology Safety

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Graph validation shall traverse sequential and explicit edges and reject empty, duplicate, dangling, unreachable, or unguarded cyclic topology before registration.
- **Verification:**
  - **Scenario:** Compile empty graphs, duplicate IDs, broken sequential/choice/jump edges, orphan nodes, invalid nested scopes, and bounded/unbounded loops.
  - **Expected Result:** Deterministic DFS traverses implicit fallthrough and declared edges; every node is reachable from the entry; every route resolves; cycles are guarded by a bounded loop or valid terminal exit; emitted IR is an isolated deep clone.
  - **Failure Behavior:** Compilation/boot stops with structural diagnostics; no silent node overwrite or implicit route to the first node occurs.
  - **Method:** Unit Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §`.compile()` — Static Topology Verification & Sealed Blueprint Finalizer; §`verifyGraphSafetyTopology(graph)` — Static DFS Graph Verification Engine; §Pre-Flight Graph Validation Engine (`graphValidator`)
- **Links:** ADR-018, ADR-020, RFC-002, RFC-200, 3.1.PL-01, CD-05, CD-14
- **Notes:** Architecture lint rules complement but do not replace runtime policy, worker-side validation, or control-plane admission.

### REQ-137: Isolated Authoring Test Harness

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The authoring test harness shall execute individual steps and recorded trajectories offline against the production-shaped `AgentContext` and capability contracts.
- **Verification:**
  - **Scenario:** Hydrate fixtures, step handlers, replay JSON trajectory tapes, exercise mocked capabilities, and capture state, logs, and stream events containing canary secrets.
  - **Expected Result:** Pre/post-state and history are inspectable; canary plaintext is absent from state/history, SSE events, and logger arguments; the canonical PII/secret scanner checks captured values; spies support Vitest/Jest-compatible use.
  - **Failure Behavior:** A secret leak or context/capability contract mismatch fails the test. Durable timers, approval timeouts, and ContinueAsNew use a separate Temporal virtual-time integration harness, not a fake promise-only clock.
  - **Method:** Unit Test
- **Source:** `docs/discovery/01-workflow-authoring-sdk.md` — §Isolated Authoring Verification Harness (`createTestHarness` / `TestHarness`); §Trajectory Fixture Record & Replay in `createTestHarness`
- **Links:** REQ-009, REQ-034, REQ-039, REQ-040, ADR-017, ADR-019, RFC-002, RFC-006, RFC-400, RFC-501, 3.1.PL-10, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Harness mocks must mirror production `AgentContext`, `SecretEnvelope`, and `CapabilityGateway` contracts; regex-only secret scanning is insufficient.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `02-durable-execution-engine` | Dedicated worker Activity execution for author closures; pinned revisions; run-admission and worker-drift validation; durable signal/approval suspension; logical-run budget and retry semantics; Temporal-only resume. | REQ-102, REQ-106–REQ-115, REQ-118, REQ-121–REQ-125, REQ-127–REQ-130, REQ-135 | Resolved → REQ-200, REQ-202, REQ-203, REQ-207, REQ-215, REQ-219, REQ-230, REQ-231, REQ-234 |
| `03-agent-reasoning-runtime` | Server resolution of logical model roles and curated option IDs; `supportedParameters` enforcement, data-class eligibility, and provider-neutral prompt compilation. | REQ-100, REQ-101, REQ-118, REQ-125, REQ-134 | Resolved → REQ-301, REQ-302, REQ-303, REQ-305 |
| `04-tool-and-capability-registry` | Canonical capability schema validation, binding roles, effect policy, gateway preflight/dispatch, approval digest, and vector/skill capabilities. | REQ-103–REQ-104, REQ-111, REQ-125–REQ-127, REQ-129–REQ-133, REQ-135, REQ-137 | Resolved → REQ-400, REQ-402, REQ-405, REQ-408, REQ-410, REQ-418, REQ-419 |
| `05-context-memory-and-rag` | `RunStore` milestone append, `ArtifactSink` claim-check and encrypted snapshot, skill/context provenance, and vector-store contracts. | REQ-102, REQ-104, REQ-113–REQ-114, REQ-121, REQ-125–REQ-131, REQ-135, REQ-137 | Resolved → REQ-502, REQ-509, REQ-511, REQ-528, REQ-529, REQ-533 |
| `06-backstage-control-plane` | Revision Catalog registration/servability, profile action permissions, promotion and review, schedule activation, and typed admission diagnostics. | REQ-102–REQ-105, REQ-111–REQ-112, REQ-124–REQ-125, REQ-127, REQ-132, REQ-135 | Resolved → REQ-603, REQ-606, REQ-619, REQ-620, REQ-639 |
| `07-nfrs-security-observability` | Canonical redaction/error/identity/prototype-key/secret guarantees and release verification, resolved by existing REQ-001, REQ-004, REQ-007–REQ-011, REQ-014–REQ-018, REQ-022, REQ-024, REQ-028–REQ-036, REQ-039–REQ-046, and REQ-050–REQ-051. | REQ-105–REQ-107, REQ-116, REQ-118–REQ-122, REQ-125, REQ-129, REQ-131, REQ-135, REQ-137 | Resolved → REQ-001, REQ-004, REQ-007–REQ-011, REQ-014–REQ-018, REQ-022, REQ-024, REQ-028–REQ-036, REQ-039–REQ-046, REQ-050–REQ-051 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :--- | :--- | :--- | :--- |
| `OQ-01-01` | What platform ceiling will clamp `StepRetryPolicy.maximumAttempts` and related retry bounds? | `PO` | `3.1.PL-07`, ADR-014 |
| `OQ-01-02` | Whether and how non-developer self-service profile authoring/publishing is in scope remains unresolved; no such launch requirement is created here. | `PO` | `SD-21`, `3.1.PL-05` |

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Agent-Level Provider Restriction Policy (`AgentDefinition`) | L13 | REQ | REQ-100 | Provider scoping is part of the launch profile contract. |
| 2 | §Server-Resolved Curated Model Controls, Parameter Allowlist & Scope Pinning (`RFC-200`, `ADR-008`, `3.3.PL-02`, `3.3.PL-03`, `RFC-005`) | L19 | REQ | REQ-101 | Stable controls, allowlists, pinning, and exact error are normative. |
| 3 | §Agent Profile vs. Workflow Revision — Five-Layer Separation (`3.1.PL-05` / `3.1.PL-06`) | L29 | REQ | REQ-100, REQ-102 | Profile/revision/model/authorization/context boundaries are launch contracts. |
| 4 | §Required vs. Optional Capabilities & Preflight Readiness (`3.1.PL-06`) | L40 | REQ | REQ-103 | Partition and readiness statuses are normative. |
| 5 | §Four-Way Binding Semantics on `AgentDefinition` / `DefinitionManifest` (`3.1.PL-11`, `RFC-400`) | L49 | REQ | REQ-104 | Four binding roles and fail-closed behavior are normative. |
| 6 | §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy Boundaries (`3.6.UR-05`, `SD-21`, `SD-13`, `ADR-008`, `RFC-201`, `RFC-400`) | L59 | REQ | REQ-105 | Six distinct actions, deny precedence, secrecy, and scope boundaries are carried. |
| 7 | §First-Class Deterministic Code Nodes | L84 | REQ | REQ-106 | Deterministic author code stays outside the workflow isolate. |
| 8 | §Sub-Agent Delegation Semantics in Graph Authoring | L89 | REQ | REQ-110, REQ-129 | Context isolation is represented in graph primitives and delegation constraints. |
| 9 | §Quarantine Sub-Agents for Untrusted Data Ingestion | L94 | REQ | REQ-129 | Read-only quarantine and structured validated return are preserved. |
| 10 | §Explicit Loop Exit Predicates in Workflow Definitions | L99 | REQ | REQ-109 | Iterations require explicit deterministic termination. |
| 11 | §Workflow-First Architecture with Bounded Autonomy | L104 | REQ | REQ-109 | Deterministic control flow bounds LLM reasoning. |
| 12 | §Goal Reconciliation Contracts & Predicate Vectors | L109 | REQ | REQ-127, REQ-128, REQ-130 | Goal contract, verdict, and publication boundaries map to launch requirements. |
| 13 | §Opt-In Goal Reconciliation Mode Over Fluent Workflows | L122 | REQ | REQ-127, REQ-130 | Opt-in wrapper and honest outcome wording are normative. |
| 14 | §Runtime-Validated Goal Contract & Canonical Revision Digests (P0) | L130 | REQ | REQ-127 | Runtime validation, digest, immutability, and approval are normative. |
| 15 | §Explicit Environment Profile & Multi-Repo Scope Declaration (P9) | L139 | REQ | REQ-129 | Approved runner/profile and explicit targets are launch constraints. |
| 16 | §Explicit Child-Agent Delegation Primitives (P10) | L147 | REQ | REQ-110, REQ-129 | Child authority and budget narrow monotonically. |
| 17 | §Immutable Revision Identity on Agent & Workflow Definitions (P12) | L155 | REQ | REQ-102, REQ-135 | Revision identity is governed by ADR-018. |
| 18 | §Revision Dependency Provenance — Immutable Revision Identity vs. Per-Run Dependency Resolution (`3.1.PL-05`, `RFC-200`, `SD-21`, `RFC-501`) | L160 | REQ | REQ-102 | Immutable revision identity and per-run resolved provenance are distinct. |
| 19 | §Pre-Activation Validation, Optimistic Concurrency & Non-Rewind Rollback (`3.6.UR-05`, `SD-21`) | L168 | Governed by ADR-018 / RFC-200 | — | Promotion/rollback authority and active-revision concurrency are control-plane/catalog contracts; this SDK pass covers only the compiled immutable revision. |
| 20 | §Typed Schedule Policy Schema & Safe Defaults (P17) | L177 | REQ | REQ-124 | Schedule templates validate recurrence and timezone without activating schedules. |
| 21 | §Category-Level Multi-Destination Fan-Out in Workflows | L182 | REQ | REQ-110 | Fan-out and fan-in use isolated branches and bounded execution contracts. |
| 22 | §Fluent API Capability Prerequisites & Progressive Enhancement | L187 | REQ | REQ-103, REQ-104 | Optional and required capability semantics are explicit. |
| 23 | §Fluent API Vector Store & RAG Primitives | L192 | REQ | REQ-126 | Logical references compile to tenant-bound Activities. |
| 24 | §Declarative Schedules, Event Triggers & Deterministic Pre-Filters | L225 | REQ | REQ-124 | Pre-filter runs before workflow start or LLM spend. |
| 25 | §GitOps-Managed Modular Skill Bundles & Eligibility Manifests | L236 | REQ | REQ-131 | GitOps bundles follow accepted pinning, hashing, and metadata rules. |
| 26 | §Author-Bound Skill Bundles — Immutable Snapshot Pinning, Per-Read Re-Authorization & Bounded Progressive Disclosure (normative, Extensibility Finding #8; `3.1.PL-05`, `SD-18`; no new ADR/RFC, no renumbering; launch scope unchanged) | L245 | REQ | REQ-104, REQ-131 | Snapshot pin, per-read authorization, bounded content, and disclosure provenance are carried. |
| 27 | §Skill Provenance, Namespace Isolation & Declarative-Only Invariant (normative, Extensibility Finding #8; `SD-18`; no new ADR/RFC, no renumbering; launch scope unchanged) | L253 | REQ | REQ-104, REQ-131 | Trust is not inherited; archive and draft hygiene are preserved. |
| 28 | §GitOps/Manifest-Admitted Plugin Slash Prompts (`defineSlashPrompt`) — Authoring SDK Contract (normative, Extensibility Finding #9; `3.1.PL-12`/`3.1.PL-05`/`CD-14`; no new ADR/RFC, no renumbering; Launch) | L261 | REQ | REQ-132 | Typed slash prompts are a launch capability with strict admission rules. |
| 29 | §Immutable Control Plane, Branch-and-PR Skill Authoring & Revision Pinning | L271 | REQ | REQ-131 | Agent-authored shared content remains branch-and-PR only. |
| 30 | §Immutable Digest & Commit-SHA Pinning for External Skills and MCP Servers | L285 | Superseded by ADR-004 | — | Immutable skill refs are governed by ADR-004; external MCP references are permanently excluded by ADR-007 / OOS-03. |
| 31 | §Model-Agnostic Skill Authoring & `testedModels` Frontmatter | L290 | REQ | REQ-131, REQ-134 | Model-agnostic skill content and optional tested-model metadata are retained. |
| 32 | §Declarative Agent Persona, Operating Manual & Prompt Mode Configuration | L296 | REQ | REQ-134 | Versioned declarative persona is a profile concern; prompt rendering is runtime-owned. |
| 33 | §Stale `ONBOARDING.md` API Reconciliation & Canonical Authoring Invariants | L302 | Superseded by ADR-019 / ADR-020 | — | Legacy direct proxies, package names, `z.any()`, anonymous fallback, raw I/O, and embedded assumptions are replaced by portable contracts and dedicated workers; preserved security invariants link to REQ-106/107/125 and 07 requirements. |
| 34 | §Provider-Agnostic Capability Requirements via MCP | L317 | Superseded by ADR-007 | — | Capability requirements remain provider-neutral, but MCP is excluded in both directions (`OOS-03`); native gateway/driver contracts govern. |
| 35 | §Built-In Read-Only Default General Assistant / Triage Workflow (`default-general-assistant`) | L325 | Governed by ADR-007 / ADR-008 / RFC-200 / RFC-400 / RFC-501 | — | This discovery section specifies the composed platform assistant, canonically owned by reasoning/control-plane/capability subsystems, not a new SDK primitive. |
| 36 | §Three-Tier Monorepo Package Split for Worker Portability | L341 | Superseded by ADR-019 / ADR-020 | — | Package topology is provisional (CD-03); dedicated out-of-process workers and manifest/handler split replace embedded workers and `agentWorkflowExtensionPointRef`. |
| 37 | §Fluent `WorkflowBuilder` DSL: Design Philosophy & Core Contracts | L350 | REQ | REQ-106, REQ-107, REQ-135 | DSL, immutable data flow, and portable compilation are canonical contracts. |
| 38 | §`.addStep(name, handler, options?)` — Sequential State-Reducer Node | L389 | REQ | REQ-106, REQ-107 | Step options are constrained by accepted execution, authorization, and schema boundaries. |
| 39 | §`.addStreamingStep(name, handler, options?)` — Real-Time Generative Streaming Node | L424 | REQ | REQ-114 | ADR-017 hybrid streaming semantics supersede obsolete live-only assumptions. |
| 40 | §`.addChoice(name, router)` — Conditional Routing Gateway | L446 | REQ | REQ-109 | Choice safety, routing, and no-match semantics are normative. |
| 41 | §`.repeatUntil(name, config)` — Iterative Cyclic Loop Block | L470 | REQ | REQ-109 | Structured bounded loop semantics are normative. |
| 42 | §`.addParallelForEach(name, config)` — Concurrent Fan-Out / Fan-In Node | L493 | REQ | REQ-108, REQ-110 | Fan-in result typing and branch isolation are normative. |
| 43 | §`.addHypothesisFork(name, config)` — Multi-Hypothesis Simulation Branching | L522 | REQ | REQ-110 | ADR-017 requires read-only isolated hypotheses and deterministic merge. |
| 44 | §Structured Path-Aware Type Inference (BD-03 / 3.1.UR-04 — resolved) | L549 | REQ | REQ-108 | Resolved type guarantees and compile-proof cases are normative. |
| 45 | §`.requireApproval(name, config)` — Durable Human-in-the-Loop (HITL) Gate | L597 | REQ | REQ-111 | Digest-bound single-responder approval is governed by ADR-007 / RFC-400. |
| 46 | §`.waitForSignal(name, config)` — Durable External Webhook & Event Gateway | L631 | REQ | REQ-112 | Correlation and verified signal contract are normative. |
| 47 | §`.checkpoint(name)` — Declarative Business Milestone Anchor | L665 | REQ | REQ-113 | ADR-006 retains milestone semantics and retires restore/resume semantics. |
| 48 | §`.extend(extensionPlugin)` — Composition-Based Middleware & Lifecycle Extensions | L680 | REQ | REQ-116 | ADR-019 defines the one author extension surface and three author-hook categories. |
| 49 | §`.useHelpers(helpers)` — Curried Domain Utility Facade | L714 | REQ | REQ-117 | Curried types accumulate without state mutation or type erasure. |
| 50 | §`.configureFinOps(config)` — Declarative Budget & Cost-Ceiling Guardrails | L758 | REQ | REQ-118 | ADR-009 / RFC-005 replace float money and define the hard limits/error codes. |
| 51 | §`.configureCompliance(config)` — Declarative Regulatory & Privacy Guardrails | L784 | REQ | REQ-119 | ADR-008 supersedes reversible redaction, WORM, and certification sketches where inconsistent. |
| 52 | §`.configureThrottling(config)` — Declarative Concurrency & Rate-Limit Guardrails | L820 | REQ | REQ-120 | Author ceilings may tighten only; runtime enforcement is delegated. |
| 53 | §`.configureStorage(config)` — Declarative History Compaction & Persistence Policy | L846 | REQ | REQ-121 | Schema persistence and claim-check boundaries are retained without adopting discovery-only ceilings. |
| 54 | §`.configureVersion(config)` — Schema Evolution & Mid-Flight State Migrations | L866 | REQ | REQ-115 | ADR-017 requires linear Activity-hosted migrations and immutable history. |
| 55 | §`.addInterceptor(interceptor)` — Global Cross-Cutting Step & Stream Hooks | L893 | Superseded by ADR-019 | REQ-116 | `.addInterceptor()` is retired; supported behavior is captured under the sole `.extend()` contract. |
| 56 | §`.configureResilience(config)` — Declarative Retry Policies & Circuit Breakers | L936 | REQ | REQ-122 | ADR-014 removes author circuit breakers and assigns retries to Temporal; the retry clamp ceilings are specified in REQ-122. |
| 57 | §`.setTerminalOutcome(name, handler, options?)` — Named Pipeline Exit Gates | L966 | REQ | REQ-123 | Terminal outcome and no-state-mutation contract is normative. |
| 58 | §`.compile()` — Static Topology Verification & Sealed Blueprint Finalizer | L992 | REQ | REQ-135, REQ-136 | Compilation emits sealed IR/manifest data and validates topology. |
| 59 | §`verifyGraphSafetyTopology(graph)` — Static DFS Graph Verification Engine | L1026 | REQ | REQ-136 | DFS safety checks include sequential edges, uniqueness, reachability, and terminal routing. |
| 60 | §`ctx.auth.getPluginRequestToken(options)` — Service-to-Service Backstage Plugin Auth | L1044 | Governed by ADR-020 / ADR-021 / RFC-201 | — | The authoring surface is only an authenticated Activity bridge for ephemeral tokens. ADR-021 permits B1 only without M4 and requires isolated B2 before M4; credentials never enter workflow history or state. |
| 61 | §`ctx.cache.get(key)` — Tenant-Isolated Distributed Cache Retrieval | L1060 | Governed by ADR-001 / ADR-006 / RFC-501 | — | Cache is ephemeral and scoped from verified identity; persistence/cache ownership belongs outside the SDK. |
| 62 | §`ctx.cache.set(key, value, ttlMs?)` — Bounded Distributed Cache Offloading | L1075 | Governed by ADR-001 / ADR-006 / RFC-501 | — | Cache TTL/size and claim-check behavior are owned by 05; discovery-only example ceilings are not adopted here. |
| 63 | §`ctx.catalog.getSystemDependencies(systemId)` — Software Catalog Impact Graph Lookup | L1090 | Governed by ADR-007 / ADR-021 / RFC-400 | — | Catalog access is a governed `platform.*` capability with scoped projection; detailed adapter contract belongs to 04/06. |
| 64 | §`ctx.discovery.getBaseUrl(pluginId)` — Internal Backstage Service Discovery | L1107 | Governed by ADR-020 / RFC-200 | — | Out-of-process service discovery is an adapter/runtime bridge; callers must not depend on Backstage in-process DI. |
| 65 | §`ctx.health.flagLivenessFailure(reason)` — Worker Container Eviction Escape Hatch | L1121 | Governed by ADR-020 / ADR-007 / RFC-200 | — | Worker-only health and authorization behavior is owned by runtime/control-plane contracts. |
| 66 | §`ctx.lifecycle.addShutdownHook(hookFn)` — Activity-Scoped Cleanup & Eviction Hook | L1135 | Governed by ADR-020 / RFC-200 | — | Worker drain lifecycle is execution topology, not Graph IR or Backstage liveness. |
| 67 | §`ctx.notifications.send(targetRef, content)` — Multi-Channel Backstage Alerting | L1151 | Governed by ADR-007 / ADR-021 / RFC-400 | — | Notification dispatch is a governed Activity/capability bridge, not direct worker DI access. |
| 68 | §`ctx.notifications.requestAction(targetRef, config)` — Interactive Inbox Task Gate | L1174 | Governed by ADR-007 / RFC-400 | — | Interactive actions use durable workflow suspension and single-responder settlement. |
| 69 | §`ctx.permissions.authorize(options)` — Granular Runtime RBAC Evaluation | L1196 | Governed by ADR-007 / ADR-021 / RFC-201 / RFC-400 | — | Permission evaluation is live, server-authoritative, and never replaced by hardcoded role checks. |
| 70 | §`ctx.plugin.getId()` — Immutable Workflow Origin Plugin Reflection | L1216 | Governed by ADR-020 / RFC-200 | — | Registration-time origin identity is data carried in manifest/run context; no runtime Backstage metadata dependency. |
| 71 | §`ctx.scheduler.scheduleTask(config)` — Declarative Recurring Workflow Scheduling | L1230 | REQ | REQ-124 | Serializable workflow target and explicit principal are preserved; live lifecycle is delegated. |
| 72 | §`ctx.search.query(text, options)` — Backstage TechDocs & Catalog RAG Lookup | L1256 | Governed by ADR-002 / ADR-008 / ADR-021 / RFC-500 | — | Search is a bounded, redacted, permission-filtered platform capability; semantic indexing deferrals remain in force. |
| 73 | §`ctx.urlReader.readUrl(url, options?)` — Multi-Provider SCM & Artifact Fetching | L1285 | Governed by ADR-007 / ADR-008 / ADR-015 | — | URL reading uses governed allowlisted capabilities and tenant-scoped credentials; no unfiltered raw reader is exposed. |
| 74 | §`ctx.userInfo.getUserInfo(credentialOrRef)` — Verified Principal Profile Resolution | L1305 | Governed by ADR-021 / RFC-201 | — | Verified identity references, not raw JWTs or email, cross the worker boundary. |
| 75 | §Fluent Builder Architecture & Modular Trait Composition | L1328 | Non-Normative Note | — | Trait/mixin decomposition and proposed source modules are implementation topology, not requirements under CD-03. |
| 76 | §Fluent SDK Module Map & Compiler Serialization Boundary | L1348 | REQ | REQ-135 | Contract-level deterministic serialization and governed capability declarations are required; proposed module paths are not. |
| 77 | §Compile-Time Validation vs. Runtime Execution Boundary | L1354 | REQ | REQ-135 | Compilation, strict new-run admission, and worker drift validation are separate seams. |
| 78 | §Typed `WorkflowBuilder`, Graph IR (`WorkflowBlueprint`) & `AgentContext` Surface | L1359 | REQ | REQ-107, REQ-125, REQ-135 | Typed portable contracts and context safety are required. |
| 79 | §Pre-Flight Graph Validation Engine (`graphValidator`) | L1381 | REQ | REQ-136 | Pure compile-time DFS validates graph topology and type paths. |
| 80 | §Isolated Authoring Verification Harness (`createTestHarness` / `TestHarness`) | L1400 | REQ | REQ-137 | Canary-secret verification and production-shaped mocks are required. |
| 81 | §Provider-Neutral Authoring vs. Model-Specific Prompt Compilation | L1422 | REQ | REQ-134 | Provider adaptation remains outside portable authored prompts. |
| 82 | §First-Class Scoped Agent Handoffs & Separation of Duties (`.agent.md` Pattern) | L1427 | REQ | REQ-110, REQ-129 | Explicit typed handoffs preserve separate authority and context. |
| 83 | §`defineAgentCapabilityPack` Contract & Semantic Versioning | L1438 | REQ | REQ-133 | Capability-pack declarations are strict, immutable, and testable. |
| 84 | §Logical Model Tier Slots (`primary` vs. `utility`) in Agent Definitions | L1443 | REQ | REQ-100, REQ-134 | Logical model roles are portable and centrally resolved. |
| 85 | §Trajectory Fixture Record & Replay in `createTestHarness` | L1448 | REQ | REQ-137 | Multi-turn recorded fixtures are exercised offline by the test kit. |
| 86 | §Logical `modelRef` & Data-Sensitivity Routing in Agent Definitions | L1453 | REQ | REQ-100, REQ-134 | Logical references and data sensitivity route through runtime policy. |
