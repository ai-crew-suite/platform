# Requirements: 03 — Agent Reasoning & Inference Runtime

**Status:** Draft
**ID Blocks:** REQ-300–REQ-399 (overflow REQ-900–REQ-929); RFC-300–RFC-399
**Primary Source:** `docs/discovery/03-agent-reasoning-runtime.md`
**Governing ADRs:** ADR-001, ADR-002, ADR-003, ADR-004, ADR-005, ADR-006, ADR-007, ADR-008, ADR-009, ADR-010, ADR-012, ADR-013, ADR-014, ADR-016, ADR-018, ADR-019, ADR-020, ADR-021
**Active RFCs:** RFC-001, RFC-002, RFC-003, RFC-004, RFC-005, RFC-006, RFC-007, RFC-008, RFC-200, RFC-201, RFC-400, RFC-500, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** The portable reasoning-runtime contract; `ModelExecutor` single-step inference and provider-neutral resolution; mandatory model-policy application and curated controls; deterministic prompt rendering and model-input projections; reasoning-loop and completion guards; provider-schema adaptation and deterministic tool-call repair; reasoning-side `AgentStreamPart` translation; runtime-side usage reservation, settlement, and inference telemetry; and the runtime behavior of clarification, voice summaries, follow-up suggestions, contextual reference resolution, intent routing, and diagnostic profiles.
- **Consumes From Others:** Deterministic workflow/activity execution and cancellation ([CONTRACT-STUB: 02-durable-execution-engine]); capability descriptors, live authorization, tool dispatch, approval, and evidence receipts ([CONTRACT-STUB: 04-tool-and-capability-registry]); durable session/run history, memory retrieval, compaction checkpoints, artifact claims, and immutable usage ledger storage ([CONTRACT-STUB: 05-context-memory-and-rag]); clarification/voice/run-inspector surfaces and presentation of runtime provenance ([CONTRACT-STUB: 06-backstage-control-plane]); canonical identity, error, redaction, audit, FinOps, and OTel guarantees in 07 (REQ-001, REQ-002, REQ-004, REQ-007–REQ-018, REQ-039–REQ-046).
- **Out of Scope:** Workstation-local model inference (`OOS-08`), workstation/browser execution (`OOS-07`–`OOS-09`), MCP in either direction (`OOS-03`), reversible PII/PHI tokenization (`DF-10`), formal compliance certification and customer-managed BYOK rotation (`DF-11`, `DF-13`), online LLM-as-a-judge and downstream outcome polling (`DF-17`), concrete voice transport adapters (`DF-20`, `DF-21`), runtime prompt CMS / Langfuse prompt fetching (`OOS-05`), and Langfuse-hosted evaluations (`OOS-06`).

## 2. Requirements

This subsystem delivers the launch model-execution, logical-tier routing, per-node usage and budget enforcement, egress redaction, prompt/context assembly, compaction, loop/completion guards, tool-schema normalization, clarification, checklist, isolated sub-agent, canonical streaming, abort, and fault-injection contracts in 3.3.PL-01–3.3.PL-20. Resolved capabilities covered below include 3.3.UR-01, 3.3.UR-02, 3.3.UR-03, 3.3.UR-04.2, 3.3.UR-05, 3.3.UR-06.1–3.3.UR-06.3, and 3.3.UR-07. 3.3.UR-04.1 is permanently out of scope (OOS-08).

### 2.1 Inference, model policy, and execution boundaries

### REQ-300: Single-Step Model Execution and Tool Handoff

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `ModelExecutor` shall complete exactly one model-generation step per invocation and return proposed tool calls to the durable workflow without executing them inline.
- **Verification:**
  - **Scenario:** Invoke generation with one or more proposed capability calls and a final-text response.
  - **Expected Result:** The invocation returns validated tool-call or final-response data and usage attribution; tool definitions have no inline `execute`; the Temporal-owned loop performs policy/approval checks and invokes tools through the durable Activity boundary. Read-only calls in a turn may execute concurrently up to the default `maxConcurrentReads = 8`, with results restored to model-issued `toolCallId` order; mutating calls execute sequentially.
  - **Failure Behavior:** An SDK-local multi-step loop, direct provider call outside `ModelExecutor`, or inline tool execution is rejected before a side effect can occur.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Single-Step `ModelExecutor` Contract (`maxSteps: 1`); §Vercel AI SDK `tool()` Contract: Omitted `execute` & `toModelOutput` Separation; §Temporal-Driven Step Hooks (`prepareStep` / `onStepFinish`) & Deterministic `repairToolCall`; §Read-Only vs. Mutating Tool Batch Partitioning
- **Links:** ADR-007, ADR-014, ADR-020, RFC-002, RFC-005, RFC-200, RFC-400, 3.3.PL-01, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** SDK stream primitives may be used for one turn; they do not own durable workflow control, approval, retry, or tool execution.

### REQ-301: Logical Model Resolution and Compliance-Safe Failover

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `ModelExecutor` shall resolve logical model roles to server-side provider candidates using a verified, non-empty opaque `tenantId` and satisfying the active model, capability, data-classification, residency, ZDR, and evaluation policies.
- **Verification:**
  - **Scenario:** Resolve primary and fallback candidates across eligible, ineligible, cooling, unsupported, unavailable, and strictly pinned models, including a regulated run and an auxiliary model task; submit missing, empty, spoofed, and cross-boundary tenant values.
  - **Expected Result:** `tenantId` is resolved server-side from verified identity and remains a required opaque boundary; raw client/model-supplied values never establish tenancy. Resolution uses the ordered, policy-approved candidate chain and checks provider capabilities such as tool calling, structured output, vision, and supported parameters; custom model IDs remain untrusted candidates until they pass the required `3.7.PL-16` / `SD-21` Stage 1 and Stage 2 regression, held-out quality, and security gates; `strictModelPin` forbids silent downgrade; existing context is not sent to a lower-classification endpoint; local cooldowns are worker-local and keyed by provider endpoint/profile, never tenant, with a `[5s, 60s]` interval and `15s` default; an L0 attempt redirects only and never sleeps/retries the same target. Provider throttling is `RATE_LIMITED` / `retryable_backoff`; hard quota exhaustion is `QUOTA_EXCEEDED` / `non_retryable` and stops failover; credential loss is `reauth_required`; context overflow remains on the active model and irreducible overflow is `CONTEXT_LIMIT_IRREDUCIBLE`.
  - **Failure Behavior:** Missing, empty, or unresolved tenant identity fails closed and never falls back to an unverified caller value. No eligible destination fails closed with `NO_ELIGIBLE_MODEL`; a pin violation fails closed with `STRICT_MODEL_PIN_VIOLATION`; a lower-classification handoff fails with `CONTEXT_CLASSIFICATION_MISMATCH`. No global-default, workstation, browser, or non-compliant fallback is permitted.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Abstract Model Tiers & Turn-Level Tool Interception; §Model-Agnostic Failover Router, Redis Circuit Breakers & Transcript Normalization; §Hierarchical Model Resolution, Cross-Provider Context Handoff & Cluster Cooldowns; §Catalog-Annotation-Driven Sovereign & ZDR Model Routing; §ModelExecutor Throttling Failover vs. Terminal Quota Fast-Fail
- **Links:** ADR-001, ADR-005, ADR-008, ADR-009, ADR-013, ADR-014, ADR-021, RFC-002, RFC-004, RFC-005, RFC-201, REQ-221, SD-21, 3.3.PL-02, 3.3.UR-02, 3.3.UR-04.2, 3.7.PL-16, [CONTRACT-STUB: 06-backstage-control-plane], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Redis circuit-breaker proposals and same-target in-process sleep retries are superseded by ADR-014. Discovery's provider-specific exponential cooldown schedules are not adopted; the worker-local bound and default are owned by the shared resilience contract.

### REQ-302: Mandatory Policy and Configurable Defaults

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The inference runtime shall apply a fail-closed `mandatoryPolicy` independently of precedence-merged `configurableDefaults` on every inference entry point.
- **Verification:**
  - **Scenario:** Exercise UI, REST, schedule, webhook, sub-agent, and auxiliary calls with conflicting defaults, invalid policy fields, contradictory allow/deny rules, invalid provider/region/ZDR gates, and policy updates.
  - **Expected Result:** Defaults resolve in deterministic precedence order (request/turn, workflow/agent revision, tenant/organization, platform), fill omitted preferences only, and may narrow but never weaken policy. Mandatory policy bounds eligible providers/regions and regulated ZDR, capability kill switches/denylists, minimum approval elevation, and token/spend/call/step/time ceilings. The effective access is the intersection of caller policy, manifest, kill switch, and model eligibility; UI visibility uses `lockedByPolicy`, not exposure of raw policy.
  - **Failure Behavior:** Invalid, unknown, contradictory, or weakening configuration fails boot/preflight with an explicit typed configuration error; a bad live re-parse blocks affected runs. The runtime never substitutes an empty or unrestricted policy or applies a partial policy.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Two Distinct Configuration Mechanisms: `configurableDefaults` vs. `mandatoryPolicy`
- **Links:** ADR-007, ADR-008, ADR-009, RFC-004, RFC-005, RFC-400, 3.3.PL-02, 3.3.PL-03, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Cross-cutting configuration-error envelopes are owned by 07 (REQ-001, REQ-011).

### REQ-303: Curated Controls, Effort Levels, and Dispatch Provenance

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The inference runtime shall resolve versioned curated option IDs and reasoning effort levels server-side against the active model's supported-parameter allowlist.
- **Verification:**
  - **Scenario:** Submit valid, forged, unsupported, removed, conflicting, required, and optional option IDs and effort levels through UI and direct API, including paused runs and cross-provider failover.
  - **Expected Result:** Raw provider JSON is never passed through; conflicting mappings fail manifest validation/preflight; each control declares `turn | run | session | schedule` scope; run/turn snapshots pin selected IDs and resolved mappings; schedules use explicit schedule values, not interactive preferences. The per-call receipt records requested/resolved controls and `applied | unsupported_by_model | downgraded_on_failover | rejected_by_provider`; `applied` means the provider accepted the dispatched value. Effort is distinct from model identity and the resolved provider/model/effort stays pinned across a human turn and established stateful continuation chain.
  - **Failure Behavior:** Invalid or removed options fail with `INVALID_CONTROL_OPTION`; an unsupported required option or effort level fails with a typed `PlatformError` and zero provider calls. No guessed effort level, silent downgrade for a required control, or mid-turn destination switch is allowed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Server-Resolved Curated Controls, Parameter Allowlist Validation, Scope Pinning & Honest Dispatch Provenance
- **Links:** ADR-008, ADR-018, ADR-020, RFC-002, RFC-200, RFC-400, RFC-501, 3.3.PL-02, 3.3.PL-03, 3.1.PL-06, 3.6.PL-05, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** `RunStore`/Run Inspector surfaces must agree on the effective configuration field-for-field.

### REQ-304: Live Policy Re-Evaluation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The inference runtime shall re-evaluate the active mandatory policy at every model-call, tool-call, approval-resume, and retry boundary.
- **Verification:**
  - **Scenario:** Tighten or revoke provider eligibility, a capability, approval floor, or hard ceiling while a run is new, running, or paused.
  - **Expected Result:** The next boundary observes the live restriction; historical revision and starting-policy snapshots remain immutable; policy tightening supersedes pinned preferences; policy loosening does not widen an already-running run without a new revision.
  - **Failure Behavior:** Revoked/disabled destinations are blocked rather than retried or silently replaced; restoring an old revision never restores revoked authority.
  - **Method:** Replay Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Run-Lifecycle Policy Change Semantics; §Mid-Run Policy Re-Evaluation in Lifecycle Hooks
- **Links:** ADR-007, ADR-008, ADR-014, ADR-018, RFC-002, RFC-400, RFC-501, 3.3.PL-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Authorization decisions and durable run identity remain owned by subsystems 02, 04, and 07.

### 2.2 Prompt construction, context, and trust boundaries

### REQ-305: Typed and Deterministic Prompt Rendering

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Prompt rendering shall consume only declared typed inputs and produce a deterministic, non-recursively substituted prompt with an immutable instruction prefix and dynamic per-turn suffix.
- **Verification:**
  - **Scenario:** Render with required, optional, and unavailable `entityRef`, locale, timezone, time anchor, and workflow inputs; include unknown placeholders, injected `{{...}}` strings, individual injected documents above `20,000` characters, total injected context above `60,000` characters, remaining byte/token overflows, and a replay crossing midnight.
  - **Expected Result:** Required identity, timezone, or policy omissions fail before provider dispatch; optional values are absent and unavailable values are disclosed in provenance. Individual injected context documents are capped at `20,000` characters and total injected context at `60,000` characters; clipped material carries an explicit truncation notice. Template syntax/names/budgets are validated, substitutions are single-pass inert literals, time-dependent prompts use explicit `run_start | turn_start | workflow_supplied` anchors and an IANA timezone, and replay reproduces identical bytes. Static prefix has no dynamic timestamps/nonces; response-concision preferences affect conversational prose only, never prompts, safety details, instructions, or persisted/external artifacts.
  - **Failure Behavior:** Unresolved variables, malformed templates, or irreducible mandatory-budget overflow produce typed errors; capped optional context is never truncated without its explicit notice. No wall-clock read or fabricated identity/timezone is allowed.
  - **Method:** Replay Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Typed Input Contract, Single-Pass Prompt Composition & Deterministic Time Anchors; §Programmatic Three-Layer Prompt Builder & Cache-Boundary Architecture; §Zero-Mental-Date-Math Policy: Temporal Anchors & Deterministic Date Utilities
- **Links:** ADR-018, ADR-019, ADR-020, RFC-001, RFC-002, RFC-200, RFC-501, 3.3.PL-06
- **Notes:** The accepted character ceilings are `20,000` per injected context document and `60,000` total injected context. Other prompt byte/token ceilings and the automatic-compaction trigger remain `[TBD: threshold]`.

### REQ-306: Provenance Isolation and Prompt-Injection Containment

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The prompt compiler shall render all user-supplied, retrieved, tool-produced, and external content as lower-trust data that cannot alter system instructions or authorize a capability.
- **Verification:**
  - **Scenario:** Supply prompt-injection text, spoofed delimiters, hidden Unicode, HTML comments, untrusted attachments, and values containing apparent role/system messages.
  - **Expected Result:** Authenticated principal, tenant, and Catalog facts are resolved server-side; data is normalized and source-tagged, wrapped in escaped per-turn boundaries where applicable, and kept out of privileged instructions. External readers/extractors receive isolated tool-free contexts with schema-validated output; attachment provenance records artifact reference, digest/version, processing path, completeness, and omissions. Required complete extraction cannot be satisfied by partial content. Every consumed artifact is reauthorized for `(tenantId, principalId)` and classification before inference.
  - **Failure Behavior:** Missing, revoked, incomplete-required, untrusted, or uninspectable content is blocked, quarantined, or explicitly omitted; it is never promoted to trusted instructions or silently treated as complete. Prompt text or group labels never grant RBAC.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Typed Input Contract, Single-Pass Prompt Composition & Deterministic Time Anchors; §Indirect Prompt Injection Containment: Dual-LLM Quarantine & Boundary Sanitization; §Quarantined Attachment Extraction & Mandatory Taint Promotion; §Explicit Provenance Trust Boundaries & Untrusted External Data Wrapping
- **Links:** ADR-001, ADR-004, ADR-007, ADR-008, ADR-021, RFC-003, RFC-004, RFC-201, RFC-400, RFC-501, 3.3.PL-10, 3.3.UR-04.2, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Capability authorization and approval are enforced by `CapabilityGateway`, not by prompt wording.

### REQ-307: Digest-Verified Progressive Skill Disclosure

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall disclose only eligible skill metadata initially and hydrate skill instructions on demand from immutable, digest-verified skill bundles.
- **Verification:**
  - **Scenario:** Load eligible and ineligible skills, a floating reference, a digest mismatch, missing companion files, and mandatory/optional skills that exceed the available prompt budget.
  - **Expected Result:** The compact index is deterministically ordered and RBAC-filtered; `load_skill` hydrates a pinned `SKILL.md` as lower-trust content, never exposes filesystem paths, and re-verifies required instructions and companion files for each dependent step. Optional skill material may be omitted only with visible status.
  - **Failure Behavior:** Floating references, mismatch, missing/denied required files, missing/inaccessible pinned prompt or skill revisions, or mandatory skill content that cannot fit fail closed as `blocked_missing_required`; incomplete mandatory instructions are never silently truncated or evicted, and the runtime never executes with empty system instructions.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Progressive Skill Disclosure, Cache-Safe Hydration & Sub-Agent Encapsulation; §Progressive `<available_skills>` Disclosure & 70/20 Head/Tail Context Truncation; §Progressive Disclosure: Lazy Agent Skills (`SKILL.md`) & Entity-Scoped Instructions
- **Links:** ADR-004, ADR-008, RFC-003, RFC-200, RFC-501, 3.3.PL-06, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Git remains the sole source of truth; skills are not mutable runtime prompts or memory authority.

### REQ-308: Bounded Per-Turn Context Reconstruction

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall rebuild each model request from authorized, typed current-turn sources rather than monotonically appending the full transcript.
- **Verification:**
  - **Scenario:** Assemble a long session with policies, preferences, memories, entity context, recent turns, repeated resource reads, and multiple repositories.
  - **Expected Result:** Policy and preference slots are reserved; ranked facts/episodes and recent activity fill only configured budgets; recent context is placed last; canonical entity/repository references prevent cross-entity bleed; live state slots replace stale snapshots in the outbound projection; duplicate/superseded read results use recoverable `ArtifactRef` stubs. Explicit required evidence remains complete or is projected losslessly.
  - **Failure Behavior:** Unauthorized or incomplete required context fails closed; no raw transcript accumulation, unscoped retrieval, or lossy required-evidence projection is permitted.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Per-Turn Deterministic Prompt Reassembly (`MemoryManager`); §Turn Context Assembly & Token-Budgeted Slot Allocation; §Stateless Per-Turn Prompt Reassembly; §Pre-Inference Memory Context Injection & Guardrail Sequence; §Per-Turn Tool Result Deduplication & Superseded Reference Handles; §Multi-Entity & Cross-Repository Context Disambiguation (`entityRef` Tagging); §Per-Turn Prompt Rebuilding & Live State Slot Deduplication; §Multi-Turn Prompt Compression via Pinned Entity Working Set
- **Links:** ADR-001, ADR-002, ADR-006, ADR-008, ADR-021, RFC-002, RFC-201, RFC-500, RFC-501, 3.3.PL-06, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** PostgreSQL governed memory scope, ranking, durable history, and artifact resolution are owned by subsystem 05; `Trace` memory is never directly injected as prompt context.

### REQ-309: Safe Compaction and Emergency Truncation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Context compaction shall update only a complete, schema-validated, compare-and-swap checkpoint that preserves mandatory instructions, the latest user turn, and required evidence.
- **Verification:**
  - **Scenario:** Trigger automatic compaction and user-initiated compaction for idle and active sessions, concurrent message appends, schema-invalid or empty summarizer output, aborted generation, provider context overflow, and an oversized historical tool result.
  - **Expected Result:** A compaction summary includes exact required identifiers, references, constraints, and pending approvals; manual compaction is accepted only for an idle session and retains the configured verbatim tail; the full original transcript remains visible and immutable; summarize attempts are metered; only a completed summary advances `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)`; concurrent events remain; prompt projection/fading is atomic and never mutates canonical stores. Emergency shrinking stays on the active model and preserves system instructions, compliance rules, active tools, and the latest user turn.
  - **Failure Behavior:** Manual compaction of an active session is rejected. Failed/empty/partial summaries leave prior context unchanged and surface a typed error; required content is never dropped; irreducible overflow terminates with `CONTEXT_LIMIT_IRREDUCIBLE`. Shrink-pass count and compaction trigger are `[TBD: threshold]`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Safe Context Window Compaction; §Context Window Reconstruction from Compaction Checkpoints; §Structured, Schema-Enforced Context Compaction (`summarizer.ts` Pattern); §Deterministic Emergency Truncation Fallback (`EmergencyTruncation` Circuit Breaker)
- **Links:** ADR-006, ADR-008, ADR-009, ADR-018, RFC-002, RFC-004, RFC-005, RFC-200, RFC-501, 3.3.PL-07, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Discovery examples of fixed character sizes, head/tail ratios, and shrink counts are not accepted thresholds; values remain `[TBD: threshold]` unless adopted by an accepted contract.

### REQ-310: Immutable History and Safe Tool-Result Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The runtime shall apply pruning, deduplication, retry-chain cleanup, and live-state replacement only to a derived model-request projection.
- **Verification:**
  - **Scenario:** Prune stale tool results, collapse identical reads, remove failed attempts after recovery, and rebuild a turn under `requireCompleteEvidence`.
  - **Expected Result:** `SessionStore`, `RunStore`, and `AuditLogSink` retain every attempt and result; projection stubs include the referenced tool call, turn/digest metadata, and `ArtifactRef`; repeat projections remain stable for the same content and transform version.
  - **Failure Behavior:** Canonical history is never rewritten by prompt optimization; any reference/hash/marker mismatch rejects the entire replacement plan; complete-evidence mode retains full or losslessly addressable evidence or fails closed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Conversation History Hygiene & Code-First Guardrails; §Anti-Contamination: Retry Chain Pruning & Immutable System Invariants; §Hot Working Memory Pruning (`experimental_prepareStep`) & Pre-Compaction Flush; §Per-Turn Tool Result Deduplication & Superseded Reference Handles
- **Links:** ADR-006, ADR-008, RFC-002, RFC-004, RFC-500, RFC-501, 3.3.PL-06, 3.3.PL-07, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Canonical attempt history remains available for replay and audit even when the active prompt omits intermediate errors.

### REQ-311: Bounded Reasoning Loops and Stall Detection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall enforce finite policy-configured step, tool-call, token, timeout, and no-progress limits independently of event sequence numbers.
- **Verification:**
  - **Scenario:** Exercise repeated identical calls, unchanged polling results, ping-pong calls, hallucinated tools, post-compaction repeats, semantic stalls, and exhausted stop-hook repairs.
  - **Expected Result:** Deterministic loop signatures and forward-progress state are tracked across compaction; logical-run defaults are `maxSteps: 50`, `maxConcurrentCalls: 8`, `maxFanOutWidth: 10`, and `maxTotalAttempts: 100`; scheduled runs default to `maxWallClockMs: 15m`; reasoning Activity `startToCloseTimeout` defaults to `30m` and is clamped to at most `24h`. Warning/reflection precedes any configured hard stop where policy defines a warning stage; terminal results identify the specific guard or unsatisfied stop hook. Stop hooks use external verified observations, and their failure evidence is available for bounded repair.
  - **Failure Behavior:** Limits terminate or escalate without claiming success; sequence numbers are used only for ordering/resume. Unspecified max spend/token budgets, max tool calls, non-scheduled logical-run wall-clock limits, and repeated-call/stall thresholds remain `[TBD: threshold]`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Loop Circuit Breakers, Deadlock Detection & Single-Loop Discipline; §Multi-Layered Tool-Loop Detection, Stall Reflection & Post-Compaction Guards; §Deterministic Loop-Control Guardrails & Programmable Stop Hooks; §Semantic Loop & Thrashing Detection (`LoopDetector` Heuristics); §Resource-Based Run Budgets Over Sequence Limits
- **Links:** ADR-009, ADR-012, ADR-014, RFC-002, RFC-005, RFC-007, RFC-400, REQ-219, REQ-225, 3.3.PL-08, 3.3.PL-09, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Reconciliation loops have one owner in Temporal; when goal reconciliation is active, inner repair loops are disabled. Rejected dependency-health circuit-breaker designs do not affect business loop guards. Scheduled-run defaults are sourced from the confirmed durable-execution schedule contract (REQ-225).

### REQ-312: Evidence-Backed Completion and Repair

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A reasoning turn shall treat model-reported completion as diagnostic input and require server-verified evidence before satisfying a completion or stop-hook condition.
- **Verification:**
  - **Scenario:** Submit a self-declared completion with invented identifiers, unverified tool results, a failed predicate, or a repair attempt.
  - **Expected Result:** Only `GATEWAY_VERIFIED_RECEIPT` evidence from server-side capability execution can satisfy mutating postconditions; repair input contains only the approved goal contract and actionable latest failure evidence; candidate criteria remain proposals until approved; all required predicates pass against the same candidate digest and environment profile before convergence.
  - **Failure Behavior:** Caller-supplied results and agent claims never satisfy verification; exhausted repairs yield an honest non-completed outcome such as `STOP_HOOK_UNSATISFIED` or `REPAIR_BUDGET_EXHAUSTED`, with exact failing evidence.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails; §Scoped Repair Dispatch Inputs (P2); §Evidence-Backed Completion Gate & Anti-Sycophancy Rules; §Deterministic Loop-Control Guardrails & Programmable Stop Hooks
- **Links:** ADR-007, ADR-012, RFC-007, RFC-400, RFC-501, 3.3.PL-09, 3.1.UR-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Goal reconciliation remains opt-in and its pre-scale comparative gate is not the online-evaluation scope.

### 2.3 Tool schemas, clarification, and delegated reasoning

### REQ-313: Provider-Specific Schema Projection and Canonical Validation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The runtime shall normalize active tool schemas to the resolved provider dialect without changing the canonical capability schema or granting execution authority.
- **Verification:**
  - **Scenario:** Normalize nested objects, optional fields, refs/combinators, unsupported keywords, and deterministic property ordering for each admitted provider; submit valid, invalid, oversized, deeply nested, and prototype-keyed model arguments.
  - **Expected Result:** Provider-facing schemas are frozen for the attempt and regenerated for a different provider; gateway validation still uses the canonical, unrelaxed schema; gateway-injected context-provenance fields are not model-controlled; an iterative pre-parse scan rejects own `__proto__`, `prototype`, and `constructor` keys and enforces byte, depth, node-edge, and string bounds; invalid arguments return structured schema errors for recovery.
  - **Failure Behavior:** Normalization or bounded pre-parse validation failures block dispatch; a provider-normalized schema never authorizes invocation, weakens gateway validation, or changes the canonical schema.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Strip `context`-Provenance Fields from LLM-Exposed Tool Schemas; §Dynamic Tool Schema Hydration via `prepareStep`; §Provider-Specific Tool JSON Schema Sanitization (`cleanToolSchemaForProvider`)
- **Links:** ADR-007, ADR-014, ADR-020, RFC-002, RFC-200, RFC-400, 3.3.PL-11, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** The provider projection is a wire-format adaptation only. Canonical schema and live policy remain authoritative at dispatch. Numeric byte, depth, node-edge, and string bounds are `[TBD: threshold]`.

### REQ-314: Deterministic Malformed Tool-Call Repair

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The runtime shall repair malformed tool-call JSON using only bounded deterministic syntax normalization before canonical schema validation.
- **Verification:**
  - **Scenario:** Submit fenced JSON, trailing commas, stringified primitives, malformed syntax, and semantically invalid write arguments.
  - **Expected Result:** Repair removes only syntactic defects and the repaired value is validated against the canonical schema; validation/argument repair allows at most `3` total attempts (`1` initial attempt plus up to `2` retries) per logical tool invocation; invalid results return a sanitized structured `ValidationError` tool result.
  - **Failure Behavior:** After the third unsuccessful attempt, the invocation fails closed with non-retryable `TOOL_SCHEMA_UNRECOVERABLE`; repair never invents, defaults, or mutates semantic write/approval-gated arguments and never invokes an unbudgeted secondary LLM.
  - **Method:** Unit Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Temporal-Driven Step Hooks (`prepareStep` / `onStepFinish`) & Deterministic `repairToolCall`; §AI SDK 7 Malformed JSON Repair & In-Loop Argument Recovery; `docs/discovery/04-tool-and-capability-registry.md` — §Consecutive Validation Failure Circuit Breaker
- **Links:** ADR-007, ADR-009, ADR-014, RFC-002, RFC-005, RFC-400, 3.3.PL-12, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** The three-attempt validation ceiling follows the schema-validation circuit breaker contract; it is a total-attempt count, not three retries after the initial call.

### REQ-315: Structured Clarification and Answer Validation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The runtime shall expose `ask_questions` as the canonical typed clarification operation and suspend the workflow rather than guessing unresolved critical inputs.
- **Verification:**
  - **Scenario:** Ask one or more typed questions, answer valid/unknown IDs, submit partial or skipped answers, provide free text for an enum field, and expire the pending request.
  - **Expected Result:** Questions are Zod-validated and yield through RFC-002 suspension and RFC-006 stream events; resolution validates answer IDs against the active pending record; partial responses apply only to optional questions; skipped and expired results have explicit status fields; read-first grounding is used to avoid asking for already-known facts.
  - **Failure Behavior:** Unknown IDs are rejected; expiry is represented as `TIMED_OUT_AWAITING_INPUT` with an `expired` result, never an empty string; free text is not silently coerced to enum values or standing preferences. `ask_clarification` is not emitted as a separate name.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Ambiguity Containment: Read-First Grounding, Confidence Gate & `ask_questions`; §Structured Clarification Tool (`ask_questions`) Over Ambiguous Guessing
- **Links:** ADR-014, ADR-016, ADR-021, RFC-002, RFC-006, RFC-201, RFC-400, RFC-501, 3.3.PL-13, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Standing-preference writes from clarification are deferred (`DF-25`); V1 answers apply only to the active run.

### REQ-316: Advisory Checklist State

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The in-context checklist shall remain an advisory plan distinct from authoritative workflow, approval, and goal-convergence state.
- **Verification:**
  - **Scenario:** Update checklist items in sequential and parallel scopes, mark work complete with/without evidence, replay an Activity mutation, compact context, and modify the checklist after approval.
  - **Expected Result:** States are `not-started | in-progress | completed | blocked`; at most one item is `in-progress` per runtime-derived scope; only evidence-bearing items are evidenced; checklist revisions are monotonic, append-only, and idempotent on replay; state survives compaction and is redacted before persistence/injection.
  - **Failure Behavior:** Checklist edits cannot set Temporal status, approval, or `converged`; they cannot mutate an approved payload/digest; invalid focus transitions or duplicate revision effects are rejected.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §First-Class In-Context Checklist State (`manage_todo_list` Tool) — Structured in-context checklist
- **Links:** ADR-006, ADR-007, ADR-008, ADR-012, ADR-014, RFC-002, RFC-004, RFC-200, RFC-400, RFC-501, 3.3.PL-14, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** The checklist is never execution truth, authorization, predicate verdict, or a substitute for verified completion.

### REQ-317: Isolated Sub-Agent Context and Authority

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A delegated reasoning task shall receive a clean context containing only its task brief and explicitly scoped capabilities.
- **Verification:**
  - **Scenario:** Delegate a read-only extraction or diagnostic task from a parent with broader tools and conversation history.
  - **Expected Result:** The child context excludes parent chat clutter and general user preferences; child authority, budget allocation, and deadline never exceed the parent; `maxDelegationDepth` is strictly less than the parent's remaining depth; untrusted source data is delimited and redacted; return data is schema-validated and compact.
  - **Failure Behavior:** Missing delegation policy or eligible model fails closed for required delegation; any widened capability, depth, budget, or deadline is rejected as a non-retryable contract violation; an untrusted/raw transcript is never forwarded merely for convenience. Configured child-workflow depth, token, and resource ceilings without a value in the accepted contracts remain `[TBD: threshold]`.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Sub-Agent Clean Context Windows, Anti-Sprawl Policy & Structured Output Contracts; §Noise-Filtering Distillation Subagents (`execution_subagent` Pattern); §Sub-Model Routing & Background Utility Tiering
- **Links:** ADR-007, ADR-008, ADR-009, ADR-012, ADR-021, RFC-002, RFC-004, RFC-005, RFC-007, RFC-200, RFC-201, RFC-400, 3.3.PL-15, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Delegated-workflow depth, token thresholds, and resource ceilings are governed by accepted policy/configuration. Discovery's proposed `maxSubagentDepth = 1` is not an accepted default; no numeric child-workflow depth cap is established in the governing RFCs.

### REQ-318: Canonical Stream-Part Translation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall translate provider stream output into the versioned canonical `AgentStreamPart` contract before emission.
- **Verification:**
  - **Scenario:** Stream text, tool calls/results, reasoning, finish, usage, omission, clarification, cancellation, and provider error events.
  - **Expected Result:** Text deltas use the canonical ephemeral delta variant; tool calls/results and usage map to typed canonical parts; `llmContent` is bounded and redacted while rich `uiDetails` remains outside model history; provider handoff omissions and resolved provenance are explicit; only the schema-validated canonical union reaches clients.
  - **Failure Behavior:** Malformed/unrecognized parts are rejected or mapped to typed `run.error`; raw AI SDK UI Message Stream Protocol and private reasoning blocks never reach the wire.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Mapping AI SDK 7 Stream Events into Typed `AgentStreamPart` Frames; §Cross-Provider Handoff & Explicit Omission Transparency; §Stateful Markdown-Aware Tag Stripping & Surface-Adaptive Delta Coalescing
- **Links:** ADR-006, ADR-008, ADR-009, ADR-010, ADR-017, RFC-004, RFC-005, RFC-006, RFC-501, 3.3.PL-16, [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** RFC-006 owns wire framing, persistence, cursors, and replay-to-live behavior.

### REQ-319: Operational Progress Without Private Reasoning

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall report progress as redacted operational events rather than raw private reasoning or chain-of-thought.
- **Verification:**
  - **Scenario:** Stream model reasoning and progress through Backstage and any enabled external surface, including a regulated workspace.
  - **Expected Result:** Progress describes phases, tool actions, redacted results, verification verdicts, and clarification status; private reasoning is stripped or suppressed before client emission and is not promoted into PostgreSQL governed memory or `AuditLogSink`.
  - **Failure Behavior:** An uninspectable or unredacted reasoning part is blocked; no client or external channel receives raw private reasoning.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Operational Action Events Over Raw Chain-of-Thought Exposure (P8); §Reasoning Trace Governance & Progressive Step Streaming
- **Links:** ADR-003, ADR-008, ADR-010, RFC-004, RFC-006, 3.3.PL-20, 3.3.PL-16
- **Notes:** Run lifecycle and durable audit event schemas are owned by 02, 06, and 07.

### 2.4 Redaction, budgets, telemetry, and runtime resilience

### REQ-320: Model Egress Redaction Gate

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every prompt, retrieved document, tool result, and model-bound stream payload shall pass through the shared irreversible `STRICT_REDACT` policy immediately before model dispatch.
- **Verification:**
  - **Scenario:** Inject canary credentials, structured secret manifests, high-entropy tokens, PII/PHI/MNPI, and sensitive topology across prompt inputs, tool results, retrieved context, and split stream chunks.
  - **Expected Result:** Shared `RedactionEngine` detection covers secret envelopes/canaries, structured credential fields, known signatures/high entropy, and regulated data; matches become typed placeholders or are blocked/rejected according to destination policy. Egress/ingress is enforced through the model adapter and streamed deltas through a rolling redaction boundary.
  - **Failure Behavior:** Unsupported redaction modes, failed policy evaluation, and opaque/uninspectable provider parts fail closed; no plaintext is dispatched. V1 creates no re-identification vault or reversible mapping.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §`ModelExecutor` Outbound Egress Redaction Gate; §Tool-Output Secret & Entropy Scrubbing Middleware; §Real-Time Streaming Quota Enforcement & Rolling Redaction; §Multi-Pass Secret, Credential & PII Egress Redaction Pipeline
- **Links:** ADR-003, ADR-008, RFC-004, 3.3.PL-05, 3.3.UR-01, 3.3.UR-04.2, REQ-007, REQ-008, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** The shared redaction engine and baseline rules are canonically owned by 07; DF-10 reversible tokenization remains deferred.

### REQ-321: Per-Call Usage Reservation and Settlement

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `ModelExecutor` shall reserve budget before every dispatched model call and settle its reported or unknown usage exactly once afterward.
- **Verification:**
  - **Scenario:** Exercise successful, failed, retried, failed-over, aborted, and unreported-usage calls, including a streaming call that exhausts headroom.
  - **Expected Result:** Reservations and settlements use stable idempotency keys; each dispatched upstream call is metered; provider token categories are normalized without double counting; preflight estimates are labeled non-billable; rate-card version and unit rates are snapshotted; V1 currencies match; model/network `maximumAttempts` defaults to `3` and is clamped to `[1, 5]`; retry and in-call candidate failover work is bounded per step by `maximumAttempts × inCallCandidateLimit`, without resetting logical-run usage or spend; usage/cost presentation pairs `UsageStatus` with `evidenceBasis` (`provider_reported | local_inferred | benchmark_counterfactual | billing_verified | needs_eval`), `benchmark_counterfactual` figures are labeled as counterfactual, and `needs_eval` remains until paired task evaluation; neither local estimates nor single-metric deltas are promoted to verified savings or answer-quality evidence without invoice reconciliation or paired task evaluation; streamed output triggers `AbortSignal` at remaining-budget exhaustion and any provider-chunk overshoot is settled honestly.
  - **Failure Behavior:** Unknown usage is `UNKNOWN` with null tokens/cost, never zero; the per-run default `maxUnknownCallsPerRun` is `1`, with `FINOPS_UNKNOWN_USAGE_LIMIT`; mismatched currency fails with `FINOPS_CURRENCY_MISMATCH`; hard budget breach is `FINOPS_BUDGET_EXCEEDED`; FX conversion is not used at launch.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Node-Level Token Usage Emission & Run Budget Enforcement; §Rate-Card Token Metering & Mid-Stream Budget Cutoff in `ModelExecutor`; §Distributed TPM Token-Bucket Enforcement in `ModelExecutor`
- **Links:** ADR-009, ADR-014, RFC-002, RFC-005, RFC-501, REQ-219, 3.3.PL-03, 3.3.PL-04, REQ-001, REQ-002, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** 07 owns Money, ledger schema, and hard-limit policy; 03 owns call-level reservation, streaming estimates/cutoff, and settlement invocation. The per-step `inCallCandidateLimit` remains `[TBD: threshold]` per RFC-002. Multi-currency FX is deferred (`DF-14`).

### REQ-322: Governed Auxiliary Inference

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every auxiliary inference call shall use the same model eligibility, authorization, redaction, budget, and provenance pipeline as a primary reasoning call.
- **Verification:**
  - **Scenario:** Invoke title/summary generation, query rewrite, compaction, embedding/reranking, classifiers, extraction, sub-agent work, or follow-up generation with eligible and ineligible destinations and enabled/disabled task settings.
  - **Expected Result:** Each call is independently authorized, classified, redacted, metered, and recorded before dispatch; optional unavailable work degrades visibly with `omittedAuxiliaryTasks[]` and deterministic fallback; required unavailable work fails closed; utility/embedding work does not silently upgrade to a more expensive tier; optional tasks are independently configurable and bounded.
  - **Failure Behavior:** No arbitrary global default, lower-classification endpoint, or unapproved provider is used; required work fails with `NO_ELIGIBLE_MODEL` or a typed authorization denial; disabled work never dispatches.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Unified Governance Across All Auxiliary Inference Paths, Classification-Safe Fallback & Reopened-Context Isolation; §Model Tier Separation: Reasoning LLM vs. PostgreSQL governed memory Extraction LLM; §ModelExecutor Routing for Background Memory Repair
- **Links:** ADR-008, ADR-009, ADR-013, ADR-021, RFC-004, RFC-005, RFC-201, RFC-501, 3.3.PL-02, 3.3.PL-03, 3.3.PL-05, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Optional-task UI configuration is owned by subsystem 06; online judge evaluation remains deferred as DF-17.

### REQ-323: OTel Inference Attribution and Offline Trajectory Capture

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall emit redacted, W3C-correlated OTel GenAI telemetry and capture scrubbed trajectories for offline deterministic evaluation.
- **Verification:**
  - **Scenario:** Run generation, tool calls, memory/context assembly, auxiliary inference, and offline replay with Langfuse configured and unconfigured.
  - **Expected Result:** Spans include applicable GenAI fields (`gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.prompt.version`) and `tenantId`, `principalId`, `workflowRunId`, and skill bundle version; run correlation uses explicit OTel `traceId`; span attributes are redacted before serialization. Trajectory fixtures and payload extraction are scrubbed before CI replay.
  - **Failure Behavior:** Telemetry export failure never blocks, fails, or retries a Temporal activity; no proprietary tracing hook, direct Langfuse runtime SDK, Langfuse prompt fetch, or Langfuse-hosted judge is required.
  - **Method:** Integration Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Synchronous Guardrails vs. Asynchronous Evals & AI SDK Telemetry; §Step-Level Telemetry Hooks & Context Snapshot Emission; §Vercel AI SDK Telemetry Hook (`experimental_telemetry`); §`@ai-sdk/otel` & Lifecycle Span Instrumentation
- **Links:** ADR-003, ADR-008, ADR-013, ADR-019, RFC-001, RFC-004, RFC-006, 3.3.PL-05, 3.7.PL-03, 3.7.PL-16, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Subsystem 03 owns trajectory capture and scrubbed replay fixtures; 07 owns evaluation policy and 06 owns score persistence. Online LLM-as-a-judge is deferred (`DF-17`).

### REQ-324: Cooperative Inference Cancellation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The reasoning runtime shall propagate the Activity cancellation signal to every active model stream and delegated inference operation.
- **Verification:**
  - **Scenario:** Cancel during text generation, transcription, or a delegated sub-agent call and supply a steer before the next turn.
  - **Expected Result:** The upstream generation is aborted; the run stops at the durable workflow boundary; accepted steering is inserted as a user turn before the next model step; provider transcript tool-call/result pairs remain valid.
  - **Failure Behavior:** Cancellation is not treated as provider failure or failover; disconnect alone does not cancel a run; incomplete output is not represented as a completed result.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Cooperative `AbortSignal` Streaming & Steering Message Injection; §Threading `AbortSignal` Through Vercel AI SDK & Subagent Loops
- **Links:** ADR-010, ADR-014, RFC-002, RFC-006, RFC-008, 3.3.PL-17, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** Temporal owns cancellation lifecycle, signal ordering, and final run status.

### REQ-325: Attachment Processing Provenance and Model Eligibility

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Before consuming an attachment, the reasoning runtime shall verify its authorization, completeness contract, and resolved-model modality and egress eligibility.
- **Verification:**
  - **Scenario:** Submit ready, partial, in-flight, revoked, image, extracted-text, and unsupported-modality attachments under ordinary and regulated data policies.
  - **Expected Result:** Only ready/partial artifacts are consumed; provenance records `artifactRef`, version/digest, processing path, completeness, and explicit omissions; an extractor quarantine is used where required; `supportsVision` and regional/ZDR eligibility are checked before original image/text egress.
  - **Failure Behavior:** `requireCompleteExtraction` rejects partial evidence or requests clarification; in-flight/revoked artifacts and unredactable regulated image egress are blocked; unsupported modalities are explicitly disclosed, never silently dropped.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Quarantined Attachment Extraction & Mandatory Taint Promotion; §Cross-Provider Handoff & Explicit Omission Transparency
- **Links:** ADR-006, ADR-008, ADR-021, RFC-004, RFC-201, RFC-501, 3.3.PL-10, 3.3.UR-04.2, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Artifact lifecycle and read authorization remain owned by subsystem 05 and 07.

### 2.5 Runtime profiles and ingress capabilities

### REQ-326: Two-Step Voice Input and Speech-Friendly Output

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Voice-mode reasoning shall convert finalized speech to text before entering the standard authorized, grounded, redacted, and metered agent pipeline.
- **Verification:**
  - **Scenario:** Submit a finalized transcript and a voice-mode response through the voice session contract.
  - **Expected Result:** Raw audio remains between client and out-of-process Voice Worker and never enters Temporal history; finalized text follows standard prompt grounding and safeguards; `voiceMode` produces a concise `spokenSummary` in canonical `AgentStreamPart` alongside the visual/structured response; client barge-in cancels local speech immediately.
  - **Failure Behavior:** Provider/model selection bypass, direct provider instantiation, local filesystem audio reads, or raw-audio workflow state is rejected; concrete Micdrop and LiveKit adapters remain deferred (`DF-20`, `DF-21`).
  - **Method:** Integration Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Voice Input Pipeline: Two-Step Transcription Before RAG & LLM Execution; §Voice-Optimized Concise Output Mode
- **Links:** ADR-008, ADR-010, ADR-016, RFC-004, RFC-006, RFC-008, 3.3.UR-03, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Out-of-process topology, session handshake, redacted signal dispatch, and concrete-provider deferrals are governed by ADR-016/RFC-008.

### REQ-327: Read-Only Diagnostic Profile

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The `/troubleshoot` reasoning profile shall operate with read-only authority over the caller-authorized, redacted execution evidence it diagnoses.
- **Verification:**
  - **Scenario:** Diagnose an authorized and unauthorized run using run records, normalized errors, diagnostics, and artifact pointers.
  - **Expected Result:** Reads are bound to `(tenantId, principalId)`, redacted, and metered under a distinct diagnostic run ID; the profile does not recursively invoke itself; output distinguishes observed facts from recommendations.
  - **Failure Behavior:** Any mutating capability is absent and denied; cross-principal/tenant evidence is not disclosed; unavailable evidence is reported rather than inferred.
  - **Method:** Integration Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Read-Only Diagnostic Meta-Agent (`/troubleshoot` Runtime Profile)
- **Links:** ADR-007, ADR-008, ADR-009, ADR-021, RFC-004, RFC-005, RFC-201, RFC-400, RFC-501, 3.3.UR-05, 3.4.PL-04, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** This runtime contract does not create a separate diagnostics API or grant broader administrative access.

### REQ-328: Declarative Follow-Up Suggestions

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Follow-up generation shall emit optional declarative UI suggestion chips without executing speculative work.
- **Verification:**
  - **Scenario:** Complete a turn with available and exhausted budget, authorized and unauthorized suggested targets, and auxiliary model enabled/disabled.
  - **Expected Result:** Suggestions are typed `AgentStreamPart` data, redacted, filtered by caller permissions, and omitted when budget is exhausted or the task is disabled; selecting a suggestion submits a normal authenticated user turn and re-runs policy and approval checks.
  - **Failure Behavior:** Suggestions never include pre-authorized tokens, start background work, or expose unauthorized targets; an unavailable optional model degrades visibly without failing the primary turn.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Speculative Next-Step Suggestions (`ChatFollowupProvider` Pattern)
- **Links:** ADR-008, ADR-009, ADR-010, ADR-021, RFC-004, RFC-005, RFC-006, RFC-201, RFC-400, RFC-501, 3.3.UR-06.1, 3.6.PL-11, [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Suggestions are prompt chips only; no speculative model/tool execution occurs.

### REQ-329: Contextual Reference Resolution

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The ingress resolver shall resolve supported Backstage entity and workflow-run references under the verified caller's authorization before prompt construction.
- **Verification:**
  - **Scenario:** Submit valid, invalid, unauthorized, cross-tenant, and external-system references using supported `@` and `#` forms.
  - **Expected Result:** Catalog entity and `#run:<runId>` references resolve to compact, redacted metadata; authorization is checked before retrieval; references are resolved once at ingress or a deterministic ingress Activity; external live-system data remains on-demand through governed capabilities.
  - **Failure Behavior:** Unauthorized, unresolved, or invalid targets return uniform non-leaking errors; no unrestricted external fetch or unbounded source expansion occurs.
  - **Method:** Integration Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Pre-Turn Contextual Reference Expansion (`#` / `@` Mention Resolver Pipeline)
- **Links:** ADR-001, ADR-008, ADR-021, RFC-002, RFC-004, RFC-201, RFC-400, RFC-500, RFC-501, 3.3.UR-06.2, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** V1 supports Catalog entities and workflow runs; broader references are not implied.

### REQ-330: Pre-Loop Intent Routing

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Pre-loop intent routing shall default to explicit routing, never selecting a mutating workflow through an ambiguous or low-confidence automatic classification.
- **Verification:**
  - **Scenario:** Route explicit mentions, exact rules, ambiguous requests, and model-classified requests under available and revoked authorization.
  - **Expected Result:** Strategy is one of `explicit | rule | model-classifier | general-loop`, with platform default `explicit`; automatic rule/model fast paths are restricted to `read` effects; rule match consumes the entire request; model classification runs in an Activity, is redacted and metered; ambiguity falls through to the read-only General Assistant or `ask_questions`.
  - **Failure Behavior:** Authorization/policy denial is surfaced immediately with no silent fallback; no mutating route is chosen on a guess. Any confidence cutoff is `[TBD: threshold]`.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Pre-Loop Context-Aware Intent Routing (`IIntentService` Pattern)
- **Links:** ADR-007, ADR-008, ADR-009, ADR-014, ADR-021, RFC-001, RFC-002, RFC-004, RFC-005, RFC-201, RFC-400, 3.3.UR-06.3, 3.3.PL-13, 3.6.PL-20, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** The accepted launch default is explicit routing; an automatic classifier is opt-in and cannot grant authority.

### REQ-331: Portable Reasoning Core Boundary

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The portable reasoning core shall depend only on its declared portable contracts and provider-neutral type surfaces, with framework and provider runtime adapters outside the core.
- **Verification:**
  - **Scenario:** Run architecture lint against reasoning-core source and provider-adapter composition roots.
  - **Expected Result:** Core contains no Backstage, Temporal, React, storage-driver, vendor-provider, or runtime AI-SDK imports; provider-neutral AI SDK type-only imports are allowed only where ADR-019 specifies; inference/model adapters are bound at composition roots; ambient clock and ID sources do not affect deterministic prompt or revision data.
  - **Failure Behavior:** Any forbidden dependency or ungoverned extension lane blocks the architecture gate; no `addInterceptor` or proprietary tracing hook is introduced.
  - **Method:** Inspection
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Typed Inference Capability Registration & Resolution; §Agent Loop Lifecycle Hooks, Pre-Compaction Memory Flush & Model Fallback Resilience; §Framework-Agnostic Reasoning Core (`@internal/agent-core` Ports & Adapters)
- **Links:** ADR-003, ADR-019, RFC-001, 3.3.UR-07, 3.3.PL-18
- **Notes:** Zone membership is a contract boundary, not a package/source-file requirement (CD-03).

### REQ-332: Inference Readiness and Fault-Injection Seams

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The inference adapter shall expose a token-free readiness/authentication check and injectable provider faults for runtime verification.
- **Verification:**
  - **Scenario:** Probe an available and unavailable gateway and inject throttling, timeout, malformed structured output, and usage-accounting faults in integration tests.
  - **Expected Result:** Readiness checks gateway connectivity/auth without generation; fault modes exercise error classification, failover/cooldowns, cancellation, and exact usage settlement.
  - **Failure Behavior:** A failed required readiness check prevents readiness; the probe does not consume inference tokens or expose credentials.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §`ModelExecutor` Fault-Injection Seams; §LLM Gateway Startup Readiness Ping
- **Links:** ADR-014, ADR-020, RFC-002, RFC-200, RFC-005, 3.3.PL-18, 3.3.PL-19, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** Global boot/readiness policy is shared with subsystems 02 and 07.

### REQ-333: Structured Auxiliary Output Contracts

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Structured classification, extraction, summarization, and repair calls shall validate model output against an explicit schema before the result enters a parent reasoning context.
- **Verification:**
  - **Scenario:** Return valid, malformed, incomplete, and schema-incompatible structured output from triage, extraction, or summarization.
  - **Expected Result:** Valid output is normalized into the declared result type; extractors are isolated from privileged parent tools; memory extraction yields candidate data only; operational triage uses a structured result before any notification workflow consumes it.
  - **Failure Behavior:** Invalid required output fails closed or returns a typed repair observation; it is never treated as approval, verified completion, or an unvalidated memory write.
  - **Method:** Contract Test
- **Source:** `docs/discovery/03-agent-reasoning-runtime.md` — §Isolated Supervisor / Guardrail Auto-Reviewer (`generateObject`); §Two-Stage Triage-to-Frontier Model Escalation; §Schema-Guided Web Extraction & Browser Snapshot Sanitization
- **Links:** ADR-007, ADR-008, ADR-012, RFC-004, RFC-007, RFC-400, 3.3.PL-02, 3.3.PL-10, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** A model-generated supervisor verdict does not replace the authority and approval state machine owned by 04. Browser automation and browser snapshots remain excluded by OOS-09.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `02-durable-execution-engine` | One model call per durable Activity; replay-safe model-input snapshots; Temporal-owned step loop, signal/resume/cancellation lifecycle, and retry boundary | `REQ-300`, `REQ-304`, `REQ-309`, `REQ-311`, `REQ-314`, `REQ-315`, `REQ-316`, `REQ-321`, `REQ-324`, `REQ-326`, `REQ-332` | Resolved → REQ-201, REQ-202, REQ-205, REQ-207, REQ-213, REQ-214, REQ-216, REQ-219 |
| `04-tool-and-capability-registry` | Canonical capability schema and effect descriptors; live authorization/kill-switch rechecks; gateway-verified receipts; clarification and delegated-call authority | `REQ-300`, `REQ-302`, `REQ-306`, `REQ-311`, `REQ-312`, `REQ-313`, `REQ-314`, `REQ-315`, `REQ-316`, `REQ-317`, `REQ-327`, `REQ-330`, `REQ-333` | Resolved → REQ-400, REQ-405, REQ-409, REQ-411, REQ-413, REQ-414, REQ-429 |
| `05-context-memory-and-rag` | Session/run history, redacted memory retrieval, compaction CAS, scoped artifact/attachment resolution, and immutable per-turn provenance | `REQ-303`, `REQ-304`, `REQ-306`, `REQ-308`, `REQ-309`, `REQ-310`, `REQ-312`, `REQ-316`, `REQ-321`, `REQ-322`, `REQ-325`, `REQ-329` | Resolved → REQ-503, REQ-504, REQ-507, REQ-510, REQ-518, REQ-533 |
| `06-backstage-control-plane` | Presentation of effective model provenance, omissions, canonical stream parts, clarification, voice summaries, follow-up chips, and resolved references | `REQ-303`, `REQ-315`, `REQ-318`, `REQ-326`, `REQ-328`, `REQ-329` | Resolved → REQ-610, REQ-614, REQ-631, REQ-632, REQ-633, REQ-634 |
| `07-nfrs-security-observability` | Canonical error codes, redaction engine and baseline rules, audit/identity, OTel semantics, and cross-cutting FinOps policy | `REQ-302`, `REQ-320`, `REQ-321`, `REQ-322`, `REQ-323` | Resolved → REQ-001, REQ-008, REQ-012, REQ-022, REQ-029 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :--- | :--- | :--- | :--- |
| `OQ-03-01` | What configured maximums and warning thresholds apply to reasoning steps, repeated tool calls, stall duration, repair iterations, and delegation depth? | `03` | `3.3.PL-08`, `3.3.PL-09`, `3.3.PL-15` |
| `OQ-03-02` | What launch prompt/context token budgets and automatic-compaction trigger should be configured by default? | `03` | `3.3.PL-06`, `3.3.PL-07` |
| `OQ-03-03` | What confidence threshold, if any, enables an explicitly configured model-classifier fast path? | `03` | `3.3.UR-06.3` |

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Two Distinct Configuration Mechanisms: `configurableDefaults` vs. `mandatoryPolicy` (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`) | L19 | REQ | REQ-302 | — |
| 2 | §Server-Resolved Curated Controls, Parameter Allowlist Validation, Scope Pinning & Honest Dispatch Provenance (`ModelExecutor`, `ADR-008`, `RFC-200`, `RFC-501`, `RFC-002`, `RFC-400`) | L27 | REQ | REQ-303 | — |
| 3 | §Run-Lifecycle Policy Change Semantics (`RFC-501`, `RFC-400`, `RFC-002`) | L38 | REQ | REQ-304 | — |
| 4 | §Node-Level Token Usage Emission & Run Budget Enforcement | L44 | REQ | REQ-321 | — |
| 5 | §Typed Input Contract, Single-Pass Prompt Composition & Deterministic Time Anchors (Three-Layer Prompt Builder Hardening) | L45 | REQ | REQ-305, REQ-306 | — |
| 6 | §Transparent Agent Loop & Context Hygiene | L64 | REQ | REQ-308, REQ-311 | — |
| 7 | §Conversation History Hygiene & Code-First Guardrails | L70 | REQ | REQ-310 | — |
| 8 | §Loop Circuit Breakers, Deadlock Detection & Single-Loop Discipline | L76 | REQ | REQ-311 | — |
| 9 | §Safe Context Window Compaction | L83 | REQ | REQ-307, REQ-309, REQ-310 | — |
| 10 | §Anti-Contamination: Retry Chain Pruning & Immutable System Invariants | L91 | REQ | REQ-310 | — |
| 11 | §Iterative Planning, Explicit Stopping Criteria & Blocker Escalation | L97 | REQ | REQ-311, REQ-312 | — |
| 12 | §Provider-Agnostic Inference Adapters & Call Attribution | L104 | REQ | REQ-301, REQ-323 | — |
| 13 | §Typed Inference Capability Registration & Resolution | L110 | Governed by ADR-019 / RFC-001 | ADR-019, RFC-001, REQ-331 | Capability contracts and adapter boundary govern; specific extension-point shape is not restated here. |
| 14 | §Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails | L118 | REQ | REQ-312, REQ-333 | — |
| 15 | §Synchronous Guardrails vs. Asynchronous Evals & AI SDK Telemetry | L128 | REQ | REQ-323 | Online judging is deferred by DF-17; offline capture is launch scope. |
| 16 | §Resource-Based Run Budgets Over Sequence Limits | L136 | REQ | REQ-311, REQ-321 | — |
| 17 | §Local Per-Model Cooldowns in `ModelExecutor` | L142 | Superseded by ADR-014 | ADR-014, RFC-002, REQ-301 | Worker-local cooldowns replace in-process same-target sleep retries and distributed circuit breakers. |
| 18 | §`ModelExecutor` Fault-Injection Seams | L149 | REQ | REQ-332 | — |
| 19 | §LLM Gateway Startup Readiness Ping | L154 | REQ | REQ-332 | — |
| 20 | §Built-In Read-Only Default General Assistant / Triage Workflow (`default-general-assistant`) | L159 | Duplicate | 3.6.PL-20, REQ-330 | Cross-subsystem reference workflow and discovery surface are owned by 01/06; routing security is covered by REQ-330. |
| 21 | §`ModelExecutor` Outbound Egress Redaction Gate | L173 | REQ | REQ-320 | — |
| 22 | §Unified Governance Across All Auxiliary Inference Paths, Classification-Safe Fallback & Reopened-Context Isolation (normative, `3.1.PL-06`, `3.3.PL-02`, `ADR-008`, `3.3.PL-05`, `RFC-201`, `RFC-501`) | L180 | REQ | REQ-301, REQ-302, REQ-304, REQ-322 | — |
| 23 | §Scoped Repair Dispatch Inputs (P2) | L189 | REQ | REQ-312 | — |
| 24 | §Operational Action Events Over Raw Chain-of-Thought Exposure (P8) | L197 | REQ | REQ-319 | — |
| 25 | §Context Window Reconstruction from Compaction Checkpoints (P15) | L202 | REQ | REQ-308, REQ-309 | — |
| 26 | §Abstract Model Tiers & Turn-Level Tool Interception | L207 | REQ | REQ-300, REQ-301 | — |
| 27 | §Strip `context`-Provenance Fields from LLM-Exposed Tool Schemas | L213 | REQ | REQ-313 | — |
| 28 | §Multi-Layered Tool-Loop Detection, Stall Reflection & Post-Compaction Guards | L218 | REQ | REQ-309, REQ-311 | — |
| 29 | §Step-Level Telemetry Hooks & Context Snapshot Emission | L242 | REQ | REQ-323 | — |
| 30 | §Indirect Prompt Injection Containment: Dual-LLM Quarantine & Boundary Sanitization | L251 | REQ | REQ-306, REQ-325 | — |
| 31 | §Latency & Token Cost Optimization: Model Tiering, Prompt Caching & Deterministic Bypasses | L265 | REQ | REQ-301, REQ-305, REQ-308 | — |
| 32 | §Progressive Skill Disclosure, Cache-Safe Hydration & Sub-Agent Encapsulation | L284 | REQ | REQ-307, REQ-317 | — |
| 33 | §Hot Working Memory Pruning (`experimental_prepareStep`) & Pre-Compaction Flush | L298 | REQ | REQ-308, REQ-309, REQ-310 | — |
| 34 | §Tool-Output Secret & Entropy Scrubbing Middleware | L306 | REQ | REQ-320 | — |
| 35 | §Isolated Supervisor / Guardrail Auto-Reviewer (`generateObject`) | L314 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-333 | A model verdict cannot substitute for capability authorization or the approval state machine. |
| 36 | §Single-Step `ModelExecutor` Contract (`maxSteps: 1`) | L322 | REQ | REQ-300 | — |
| 37 | §Two-Stage Triage-to-Frontier Model Escalation | L329 | REQ | REQ-301, REQ-333 | — |
| 38 | §Schema-Guided Web Extraction & Browser Snapshot Sanitization | L337 | Explicitly Deferred (OOS-09) | OOS-09, ADR-005 | Browser snapshot/automation paths are excluded; supported URL reading remains governed by platform capabilities. |
| 39 | §Model Endpoint Cooldown Rotation & Structured Replanning Observations | L345 | Superseded by ADR-014 | ADR-014, RFC-002, REQ-301 | Redis/distributed circuit-breaker and same-target retry proposals are rejected; typed failure and local-cooldown rules govern. |
| 40 | §Minimal Auto-Injection & Agent-Driven Historical Pull Tools | L353 | Duplicate | REQ-308, [CONTRACT-STUB: 04-tool-and-capability-registry] | Context selection is covered by REQ-308; historical retrieval tools are owned by the capability registry. |
| 41 | §Sub-Agent Clean Context Windows, Anti-Sprawl Policy & Structured Output Contracts | L361 | REQ | REQ-317, REQ-333 | — |
| 42 | §Reasoning Trace Governance & Progressive Step Streaming | L370 | REQ | REQ-318, REQ-319 | — |
| 43 | §Ambiguity Containment: Read-First Grounding, Confidence Gate & `ask_questions` — CF-14 resolved | L376 | REQ | REQ-315, REQ-330 | — |
| 44 | §Model-Agnostic Failover Router, Redis Circuit Breakers & Transcript Normalization | L394 | Superseded by ADR-014 | ADR-014, RFC-002, REQ-301, REQ-329 | Redis breaker, cooldown, failover, and canonical error behavior follow accepted retry/identity contracts. |
| 45 | §Cross-Provider Handoff & Explicit Omission Transparency | L410 | REQ | REQ-301, REQ-303, REQ-318 | — |
| 46 | §Structured Urgency Classification & Digest Correlation Summarization | L417 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-322, REQ-333 | Any notification remains a separately authorized capability; batch notification policy is not a 3.3 launch capability. |
| 47 | §Multi-Party `NO_REPLY` Conversational Yielding | L423 | Non-Normative Note | — | Shared-channel conversational behavior has no assigned 3.3 launch capability; no sentinel or channel-specific contract is adopted here. |
| 48 | §Zero-Mental-Date-Math Policy: Temporal Anchors & Deterministic Date Utilities | L428 | REQ | REQ-305 | — |
| 49 | §Evidence-Backed Completion Gate & Anti-Sycophancy Rules | L440 | REQ | REQ-312 | — |
| 50 | §Cooperative `AbortSignal` Streaming & Steering Message Injection | L446 | REQ | REQ-324 | — |
| 51 | §Hybrid `local-private` Model Tier Routing | L452 | Explicitly Deferred (OOS-08) | OOS-08, ADR-005 | Workflows never route inference to end-user machines; this is a permanent exclusion, not a launch requirement. |
| 52 | §Commitment, Legal & Negotiation Policy Guardrail | L459 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400 | Domain-specific effects and approvals remain policy/capability concerns; no separate model-side authority is created. |
| 53 | §Quarantined Attachment Extraction & Mandatory Taint Promotion | L464 | REQ | REQ-306, REQ-325 | — |
| 54 | §Voice-Optimized Concise Output Mode | L473 | REQ | REQ-305, REQ-326 | — |
| 55 | §Model-Generation Migration Governance & Model-Family Prompt Compiler | L479 | Governed by ADR-004 / ADR-018 | ADR-004, ADR-018, REQ-305, REQ-307 | Immutable skill/revision identity is binding; model-specific prompt-format details are not public stable API. |
| 56 | §Mandatory Blast-Radius Grounding Before Infrastructure Actions | L493 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-306 | Resource authorization and required reads precede mutations; exact Catalog helper behavior belongs to capability contracts. |
| 57 | §Catalog-Annotation-Driven Sovereign & ZDR Model Routing | L498 | REQ | REQ-301, REQ-306 | — |
| 58 | §Programmatic Three-Layer Prompt Builder & Cache-Boundary Architecture | L507 | REQ | REQ-305, REQ-308 | — |
| 59 | §Vercel AI SDK Primitive Mapping & Capability Matrix | L527 | REQ | REQ-300, REQ-301, REQ-333 | — |
| 60 | §Prompt-Cache-Safe PostgreSQL governed memory Injection, Turn Sanitization & Three-Stage Failover | L540 | REQ | REQ-301, REQ-305, REQ-308, REQ-318 | — |
| 61 | §Stateful Markdown-Aware Tag Stripping & Surface-Adaptive Delta Coalescing | L555 | Duplicate | REQ-318, REQ-319 | Canonical stream and private-reasoning rules govern; surface-specific chunking is not duplicated as a runtime contract. |
| 62 | §Hierarchical Model Resolution, Cross-Provider Context Handoff & Cluster Cooldowns | L567 | Superseded by ADR-014 | ADR-014, RFC-002, REQ-301 | Cross-provider eligibility is retained; cluster-shared Redis cooldowns and specific cooldown schedules are superseded. |
| 63 | §Progressive `<available_skills>` Disclosure & 70/20 Head/Tail Context Truncation | L586 | REQ | REQ-307, REQ-309 | — |
| 64 | §Provider Wire-Format Normalization for `toolResult` Payloads | L596 | REQ | REQ-313 | — |
| 65 | §Vercel AI SDK `tool()` Contract: Omitted `execute` & `toModelOutput` Separation | L601 | REQ | REQ-300, REQ-312, REQ-318 | — |
| 66 | §Temporal-Driven Step Hooks (`prepareStep` / `onStepFinish`) & Deterministic `repairToolCall` | L607 | REQ | REQ-300, REQ-314, REQ-321 | — |
| 67 | §Single-Runtime Standardization: Vercel AI SDK (`ai`) Without `pi-ai` Duplication | L620 | Governed by ADR-019 | ADR-019, REQ-300, REQ-331 | Provider/runtime boundary is governed by the portable-core decision; no second model/message hierarchy is prescribed. |
| 68 | §Per-Turn Deterministic Prompt Reassembly (`MemoryManager`) | L626 | REQ | REQ-308 | — |
| 69 | §Turn Context Assembly & Token-Budgeted Slot Allocation | L631 | REQ | REQ-308 | — |
| 70 | §Stateless Per-Turn Prompt Reassembly | L641 | REQ | REQ-308 | — |
| 71 | §Model Tier Separation: Reasoning LLM vs. PostgreSQL governed memory Extraction LLM | L649 | REQ | REQ-301, REQ-322 | — |
| 72 | §Pre-Inference Memory Context Injection & Guardrail Sequence | L657 | REQ | REQ-306, REQ-308, REQ-320 | — |
| 73 | §ModelExecutor Routing for Background Memory Repair | L667 | REQ | REQ-301, REQ-321, REQ-322 | — |
| 74 | §Vercel AI SDK Telemetry Hook (`experimental_telemetry`) | L675 | Superseded by ADR-003 | ADR-003, ADR-013, REQ-323 | OTel is required; direct `@langfuse/vercel-ai` runtime integration is not. |
| 75 | §Real-Time Streaming Quota Enforcement & Rolling Redaction | L683 | REQ | REQ-320, REQ-321 | — |
| 76 | §Rate-Card Token Metering & Mid-Stream Budget Cutoff in `ModelExecutor` | L691 | REQ | REQ-321 | — |
| 77 | §Reversible PII / PHI Tokenization Proxy in `ModelExecutor` | L699 | Explicitly Deferred (DF-10) | DF-10, ADR-008, RFC-004 | V1 is irreversible-only; no mapping vault or detokenization is permitted. |
| 78 | §Distributed TPM Token-Bucket Enforcement in `ModelExecutor` | L710 | Governed by ADR-009 / RFC-005 | ADR-009, RFC-005, REQ-321 | Usage and hard run budgets are governed; discovery's distributed token-bucket mechanism is not separately required. |
| 79 | §Voice Input Pipeline: Two-Step Transcription Before RAG & LLM Execution | L715 | REQ | REQ-326 | — |
| 80 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L728 | Governed by ADR-016 / RFC-008 | ADR-016, RFC-008, REQ-326 | Out-of-process voice and provider-gateway behavior supersede direct provider and filesystem examples. |
| 81 | §Pre-Wire Egress Filtering & Event Suppression Hooks | L732 | Governed by ADR-008 / ADR-019 | ADR-008, ADR-019, RFC-004, REQ-318, REQ-320 | Mandatory redaction is shared; workflow transformations cannot bypass final platform egress checks. |
| 82 | §Agent Loop Lifecycle Hooks, Pre-Compaction Memory Flush & Model Fallback Resilience | L737 | Governed by ADR-019 / RFC-001 | ADR-019, RFC-001, REQ-301, REQ-309, REQ-331 | Only the accepted middleware lanes apply; proprietary tracing or unrestricted hook APIs are not introduced. |
| 83 | §Declarative, Priority-Budgeted Prompt Compilation (`@vscode/prompt-tsx` Pattern) | L754 | REQ | REQ-305, REQ-308, REQ-309 | — |
| 84 | §Dynamic Tool Schema Hydration via `prepareStep` | L767 | REQ | REQ-313 | — |
| 85 | §Model-Family-Specific Prompt Adaptation & Cache Breakpoint Alignment | L772 | REQ | REQ-301, REQ-305 | — |
| 86 | §Progressive Disclosure: Lazy Agent Skills (`SKILL.md`) & Entity-Scoped Instructions | L783 | REQ | REQ-306, REQ-307 | — |
| 87 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L794 | Governed by ADR-004 / RFC-003 | ADR-004, RFC-003, REQ-306, REQ-307 | Digest admission and lower-trust rendering govern; repository-authored text is not privileged system instruction. |
| 88 | §Structured, Schema-Enforced Context Compaction (`summarizer.ts` Pattern) | L800 | REQ | REQ-309 | — |
| 89 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L819 | REQ | REQ-306, REQ-309 | — |
| 90 | §Noise-Filtering Distillation Subagents (`execution_subagent` Pattern) | L823 | REQ | REQ-317, REQ-320, REQ-333 | — |
| 91 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L834 | REQ | REQ-306, REQ-317 | — |
| 92 | §Per-Turn Prompt Rebuilding & Live State Slot Deduplication | L838 | REQ | REQ-308, REQ-310 | — |
| 93 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L851 | REQ | REQ-306, REQ-308 | — |
| 94 | §Deterministic Loop-Control Guardrails & Programmable Stop Hooks | L855 | REQ | REQ-311, REQ-312 | — |
| 95 | §Pre-Loop Context-Aware Intent Routing (`IIntentService` Pattern) | L869 | REQ | REQ-330 | — |
| 96 | §Multi-Anchor Sliding Prompt Cache Breakpoints & Prefix Stability | L886 | REQ | REQ-305 | — |
| 97 | §`@ai-sdk/otel` & Lifecycle Span Instrumentation | L899 | Superseded by ADR-003 | ADR-003, REQ-323 | Standard OTel instrumentation is retained; the Langfuse SDK hook is superseded by optional OTLP export. |
| 98 | §Read-Only Diagnostic Meta-Agent (`/troubleshoot` Runtime Profile) | L904 | REQ | REQ-327 | — |
| 99 | §`ModelExecutor` Throttling Failover vs. Terminal Quota Fast-Fail | L911 | REQ | REQ-301, REQ-321 | — |
| 100 | §Deterministic Emergency Truncation Fallback (`EmergencyTruncation` Circuit Breaker) | L916 | REQ | REQ-309 | — |
| 101 | §Same-Turn Diagnostic Self-Correction Loops | L928 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-312, REQ-313 | The response supplies feedback; write validation and authority stay at the gateway. |
| 102 | §Structured Clarification Tool (`ask_questions`) Over Ambiguous Guessing — CF-14 resolved | L933 | REQ | REQ-315 | — |
| 103 | §Provider-Specific Tool JSON Schema Sanitization (`cleanToolSchemaForProvider`) | L940 | REQ | REQ-313 | — |
| 104 | §First-Class In-Context Checklist State (`manage_todo_list` Tool) — Structured in-context checklist | L952 | REQ | REQ-316 | — |
| 105 | §Tier-Explicit Memory Retrieval & Storage Contracts | L972 | REQ | REQ-308 | — |
| 106 | §Multi-Pass Secret, Credential & PII Egress Redaction Pipeline | L979 | REQ | REQ-320 | — |
| 107 | §Per-Turn Tool Result Deduplication & Superseded Reference Handles | L992 | REQ | REQ-310 | — |
| 108 | §Risk-Driven `toolApproval` Policies & HMAC-Signed Approval Replay | L1005 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-300, REQ-303 | Approval binding/settlement is owned by the capability governance subsystem; AI SDK approval maps are not authority. |
| 109 | §Sub-Model Routing & Background Utility Tiering | L1011 | REQ | REQ-301, REQ-322 | — |
| 110 | §Mapping AI SDK 7 Stream Events into Typed `AgentStreamPart` Frames | L1024 | REQ | REQ-318, REQ-319, REQ-321 | — |
| 111 | §Multi-Entity & Cross-Repository Context Disambiguation (`entityRef` Tagging) | L1031 | REQ | REQ-305, REQ-308 | — |
| 112 | §Threading `AbortSignal` Through Vercel AI SDK & Subagent Loops | L1042 | REQ | REQ-324 | — |
| 113 | §Unified `ModelExecutor` & `LanguageModelChatProvider` Abstraction | L1047 | Governed by ADR-019 | ADR-019, REQ-301, REQ-331 | Provider adapters remain outside portable reasoning contracts; no vendor-specific core API is adopted. |
| 114 | §AI SDK 7 Malformed JSON Repair & In-Loop Argument Recovery | L1059 | REQ | REQ-314 | — |
| 115 | §Explicit Provenance Trust Boundaries & Untrusted External Data Wrapping | L1064 | REQ | REQ-306 | — |
| 116 | §Pre-Turn Contextual Reference Expansion (`#` / `@` Mention Resolver Pipeline) | L1078 | REQ | REQ-329 | — |
| 117 | §Speculative Next-Step Suggestions (`ChatFollowupProvider` Pattern) | L1092 | REQ | REQ-328 | — |
| 118 | §Multi-Turn Prompt Compression via Pinned Entity Working Set | L1107 | REQ | REQ-308 | — |
| 119 | §Session-Start Capability Negotiation & Graceful Feature Degradation | L1120 | REQ | REQ-301, REQ-320 | — |
| 120 | §Semantic Loop & Thrashing Detection (`LoopDetector` Heuristics) | L1136 | REQ | REQ-311 | — |
| 121 | §Read-Only vs. Mutating Tool Batch Partitioning | L1152 | REQ | ADR-007, RFC-400, RFC-005, REQ-300 | Read-only concurrency uses `maxConcurrentReads = 8`; effect, authorization, and staged mutation contracts remain governed by ADR-007 / RFC-400. |
| 122 | §Mid-Run Policy Re-Evaluation in Lifecycle Hooks | L1164 | REQ | REQ-304 | — |
| 123 | §Guided Windowed Inspection Over Full-Artifact Dumps | L1169 | Governed by RFC-500 / RFC-501 | RFC-500, RFC-501, REQ-308 | Inspection tools and artifact windowing are owned by context/memory and capability contracts. |
| 124 | §Framework-Agnostic Reasoning Core (`@internal/agent-core` Ports & Adapters) | L1174 | REQ | REQ-331 | — |
