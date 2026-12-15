# W03 — Reasoning Runtime Implementation Plan

## 1. Scope and requirement coverage

W03 owns logical model routing, prompt and context projection, the reasoning rules used by W02's durable loop, structured clarification and auxiliary inference, canonical stream translation, call-level usage and telemetry, and offline inference evaluation. The [parent plan](./00-IMPLEMENTATION-PLAN.md) determines ownership and package layout (CF-12); the [reasoning requirements](../requirements/03-agent-reasoning-runtime.md) and [cross-cutting requirements](../requirements/07-nfrs-security-observability.md) determine acceptance. This plan covers **40/40 assigned Launch requirements (100%)**: 33 reasoning and seven cross-cutting. Coverage means planned tasks and verification, not passing implementation evidence.

Use the accepted decisions: [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md), [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md), [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md), [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md); [RFC-001](../rfc/RFC-001-portable-core-and-middleware.md), [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md), [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md), [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md), [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md), and [RFC-008](../rfc/RFC-008-voice-ingress-barge-in-and-worker-architecture.md). The corresponding redaction, FinOps, and event invariants are in [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md), [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md), and [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md).

### Coverage table

Package keys below expand to `@ai-crew-suite/<package>` unless noted. A handoff or test target does not transfer ownership of another workstream's implementation.

| Key | CF-12 package / source root | Zone |
| --- | --- | --- |
| WF | `@ai-crew-suite/workflow-core` / `packages/workflow-core` | A |
| RC | `@ai-crew-suite/reasoning-core` / `packages/reasoning-core` | B |
| MA | `@ai-crew-suite/model-adapter` / `packages/model-adapter` | C |
| TA | `@ai-crew-suite/temporal-adapter` / `packages/temporal-adapter` | C |
| UI | `@ai-crew-suite/plugin-platform` / `plugins/platform` | C |
| WK | `@ai-crew-suite/execution-worker` / `apps/execution-worker` | D |

| Requirement | Target package(s) and zone(s) | Task(s) | Test |
| --- | --- | --- | --- |
| REQ-022 | MA (C), WK (D) | W03-18 | W03-T022 |
| REQ-023 | WK (D), UI (C) | W03-19 | W03-T023 |
| REQ-024 | WK (D) | W03-18 | W03-T024 |
| REQ-025 | MA (C), WK (D) | W03-18 | W03-T025 |
| REQ-032 | MA (C) | W03-08 | W03-T032 |
| REQ-041 | WK (D), MA (C) | W03-20 | W03-T041 |
| REQ-049 | WK (D), MA (C) | W03-21 | W03-T049 |
| REQ-300 | MA (C), TA (C), WK (D) | W03-10, W03-12 | W03-T300 |
| REQ-301 | RC (B), MA (C) | W03-02, W03-03 | W03-T301 |
| REQ-302 | RC (B), WK (D) | W03-01 | W03-T302 |
| REQ-303 | RC (B), MA (C), UI (C) | W03-02 | W03-T303 |
| REQ-304 | RC (B), WK (D) | W03-01 | W03-T304 |
| REQ-305 | RC (B), WK (D) | W03-04 | W03-T305 |
| REQ-306 | RC (B), MA (C), WK (D) | W03-05, W03-07 | W03-T306 |
| REQ-307 | RC (B), WK (D) | W03-06 | W03-T307 |
| REQ-308 | RC (B) | W03-07 | W03-T308 |
| REQ-309 | RC (B), MA (C), WK (D) | W03-14 | W03-T309 |
| REQ-310 | RC (B) | W03-07 | W03-T310 |
| REQ-311 | RC (B), TA (C) | W03-12 | W03-T311 |
| REQ-312 | RC (B), TA (C) | W03-12 | W03-T312 |
| REQ-313 | RC (B), MA (C) | W03-09 | W03-T313 |
| REQ-314 | RC (B), TA (C) | W03-09 | W03-T314 |
| REQ-315 | WF (A), RC (B), TA (C), UI (C) | W03-13a | W03-T315 |
| REQ-316 | RC (B), WK (D) | W03-13b | W03-T316 |
| REQ-317 | RC (B), WK (D) | W03-15 | W03-T317 |
| REQ-318 | WF (A), MA (C), UI (C) | W03-11 | W03-T318 |
| REQ-319 | MA (C) | W03-11 | W03-T319 |
| REQ-320 | MA (C) | W03-05 | W03-T320 |
| REQ-321 | MA (C), WK (D) | W03-08 | W03-T321 |
| REQ-322 | RC (B), MA (C) | W03-15 | W03-T322 |
| REQ-323 | MA (C), WK (D) | W03-18, W03-20 | W03-T323 |
| REQ-324 | MA (C), TA (C), WK (D) | W03-10 | W03-T324 |
| REQ-325 | RC (B), WK (D) | W03-07 | W03-T325 |
| REQ-326 | WF (A), RC (B), MA (C), WK (D), UI (C) | W03-16 | W03-T326 |
| REQ-327 | RC (B), WK (D) | W03-17c | W03-T327 |
| REQ-328 | WF (A), RC (B), MA (C), UI (C) | W03-17d | W03-T328 |
| REQ-329 | RC (B), WK (D) | W03-17a | W03-T329 |
| REQ-330 | RC (B), WK (D) | W03-17b | W03-T330 |
| REQ-332 | MA (C), WK (D) | W03-03 | W03-T332 |
| REQ-333 | RC (B), MA (C) | W03-15 | W03-T333 |

**Exclusions:** `REQ-331` is a Layer 0 dependency gate, not a W03 assignment. No deferred `DF-*` or `SD-*`, `OOS-*`, or `3.3.UR-04.1` deliverables. Specifically: no global provider fallback, distributed dependency breaker, reversible tokenization, FX, browser automation, concrete voice transports, standing-preference writes from clarification, speculative execution from suggestions, online judges, or percentage-canary rollout. Do not migrate LangGraph artifacts or add compatibility shims. Source questions marked `[TBD: threshold]` remain open; require validated configuration for necessary finite bounds rather than borrowing numbers from discovery.

## 2. Prerequisites and consumed contracts

### Layer 0 and dependency gates

| Baseline | What W03 consumes and verifies at the boundary |
| --- | --- |
| L0.1 | Versioned `graphIR` (`irVersion: 1`), `DefinitionManifest` (`manifestVersion: 1`), platform-owned serializable state and JSON Schema projections; exact `(definitionId, manifestDigest, handlersDigest)` revision, including pinned prompt/skill/extension inputs and reproducible compiled handlers. Reject missing or incompatible pinned data; never resolve to latest. |
| L0.2 | Sealed `.compile()` output, path-aware `.addStep`, `.addChoice`, `.addParallelForEach` with typed joins, explicit loop exits and `.extend({ authoring?, execution?, events? })` declarations. Worker-only handler map; no author closure in replay and no `.addInterceptor()`. |
| L0.3 | Registered `PlatformError` fields: `code`, `disposition`, `httpStatus`, `messageKey`, optional `retryAfterMs`, safe `params`. `NodeErrorEnvelope` is the versioned, brand/shape-validated node DTO, not a second taxonomy; use RFC-002 `ClassifiedFailure`/`EffectOutcome` at the Activity boundary and W02 transport mapping. Preserve registered throttling (`RATE_LIMITED` / `retryable_backoff` → Temporal `retry_after`), quota (`QUOTA_EXCEEDED` / `non_retryable` → terminal), budget/unknown usage, reauth/suspension, reconcile and cancellation distinctions. Validate by shape, bound cause traversal, reject malformed/unsupported envelopes, and never put raw errors, provider bodies or stacks into history, SSE or logs. |
| L0.4 | Platform-owned Reasoning/Model boundary and schema projections with port doubles; `CapabilityDescriptor`, `CapabilityGateway.stage/invoke/commit`, operation/approval digest binding, opaque `RunIdentity` references. `TokenBroker.acquire(CredentialIntent)` remains behind W04's governed path; `CredentialStore`, `CredentialExchangeAdapter`, and `KeyProtectionProvider` are broker-only contracts, not model or prompt dependencies. |
| L0.5 | `RunStore` app-owned provenance vs. Temporal-reconcilable state; `SessionStore` history/compaction; `ArtifactSink` scoped claim checks; `AuditLogSink` protected attempt evidence; `FinOpsLedgerStore` deterministic decimal-safe reservations/settlements; `RevisionCatalogStore` pinned revision data at admission; versioned `AgentStreamPart`/`run_events` with tenant-scoped `(runId, seq)`. Business milestones and compaction records are not resume checkpoints. |
| L0.6 | W05 PostgreSQL migrations for run, session/lineage, event, artifact metadata, revision, ledger, audit and broker custody. Consume through ports only. Require non-default `tenant_id`, tenant-scoped constraints/indexes and RLS, append-only event/audit/ledger writes and monotonic run/compaction projections. Exercise application-role writes on clean migrated DB, not owner bypass; no W03 DDL or second resume authority. |

Declare zones by source root and gate direct/transitive imports and re-exports with `eslint-plugin-boundaries` and `dependency-cruiser`. Zone A may not import SDK types; Zone B may use only provider-neutral `import type` from `ai` and `@ai-sdk/provider` (`verbatimModuleSyntax`, `consistent-type-imports`); no runtime SDK or vendor imports, framework imports, I/O, ambient time/ID or runtime-client re-exports. SDK/vendor runtime inference stays in MA. Use injected `Clock`/`IdGenerator` and recorded snapshots; keep SDK types out of public and durable schemas. Author extensions are behavioral only; mandatory policy, budget, redaction, audit and validation cannot be bypassed. Temporal interceptors and OTel SDK installation belong at composition roots, not in a new tracing hook. Run import fail/pass fixtures, declaration inspection and the packaged-worker/sandbox checks from CF-12 and WB30 before rollout.

### Layer 1 fixture and Layer 2 handoffs

Use the external `workbench` walking skeleton unchanged as baseline: Backstage client-only host, external Temporal, clean migrated PostgreSQL, separate pinned worker and B2 broker, deterministic two-step definition (author step then synthetic governed read), reproducible data-only manifest and matching sandbox/Activity artifact, fake B2 exchange and rejected mismatched intent, and packaged `activityInfo()` smoke. Clone the fixture scenario for W03 using a deterministic model stub that proposes the synthetic read and returns final text on the next Activity. Assert stable idempotent `POST /runs`, `409` on conflicting admission, verified tenant/principal, pinned digest rejection, ordered persisted events and Inspector reconnect, and no host execution when the worker is stopped. Use the existing internal revision registration, authorization and token exchange endpoints; add neither another stack nor another execution API.

| Handoff | Contract and ownership |
| --- | --- |
| W01 → W03 | Consume sealed manifests and canonical input/output/capability schemas, typed prompt inputs and versioned prompt/skill fixtures, declared profile/controls and policy bounds, evidence/stop-hook declarations and pinned handler references. W01 owns authoring and compilation, not dispatch eligibility. |
| W04 → W03 | Require canonical descriptors with effect/risk, schema, policy and recovery observations; stage/invoke/commit with live authorization/kill switches and exact operation/approval digest, verified receipts and bounded delegated authority. W04 owns consent, authorization, credential exchange and effect reconciliation. A model proposal or prompt label never confers authority. |
| W05 → W03 | Bind scoped `RunStore`/`SessionStore` projections, immutable attempts, compaction CAS `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)`, `ArtifactRef` resolution, processed attachment completeness, authorized retrieval/ranking and context provenance, audit intake, `FinOpsLedgerStore` and canonical event append. W05 handles durable indexes, retention and replay; W03 never writes PostgreSQL governed memory directly or mutates canonical history. |
| W03 ↔ W02 | W02 owns the Temporal loop, ordering, suspension/TTL and authenticated resume, retry timers, cancellation/steering, reconciliation and terminal state. Bind one-generation model and separate governed tool Activities; pass pinned revision, sanitized model-input snapshot or claim check, verified identity refs, stable attempt/operation IDs and cancellation. Activity returns validated proposal/text/usage or typed suspension/failure; replay does no provider, policy or store I/O. |
| W03 → W06 | Publish validated `AgentStreamPart` and turn provenance: effective model/effort/control receipts, omissions and attachment/reference lineage, clarification, voice `spokenSummary`, follow-up chips, trace ID and usage status/evidence basis. W06 owns authorized SSE replay/reconnect, presentation and voice session/client control; use W05 persisted facts, never import the worker or an SDK stream protocol into UI. |

## 3. Ordered implementation tasks

Paths below are implementation targets within the package roots above, not existing API/file claims. Co-locate focused Vitest fixtures in sibling `__tests__/` directories. Start on port doubles, then substitute the published bindings in `workbench`. Within each phase land tasks in order; do not enable dispatch until the live policy, egress, validation and settlement gates are wired.

### Phase A — Policy, routing and trusted inputs

#### W03-01 — Validate and re-evaluate inference policy

**Targets:** RC `src/policy/effectivePolicy.ts`; WK `src/activities/inferencePolicy.ts`. **Coverage:** REQ-302, REQ-304; ADR-019 / RFC-001, RFC-002, RFC-004.

Parse complete `mandatoryPolicy` fail-closed at boot/preflight and on live updates; separately merge `configurableDefaults` request/turn > workflow/agent revision > tenant/org > platform to fill omissions. Intersect caller policy, pinned manifest/starting authority, kill switches and model eligibility; apply provider/region/ZDR, approval floors and token/spend/call/step/time ceilings across all triggers. Recheck at each model/tool call, approval resume and retry. Tightening takes effect immediately at the next boundary; loosening never widens a running revision. Emit safe `lockedByPolicy` provenance, not raw policy. Reject contradictory/unknown settings and never substitute an unrestricted policy on parse failure.

#### W03-02 — Resolve logical models and curated controls

**Targets:** RC `src/models/resolveCandidates.ts`, `src/models/resolveControls.ts`; MA `src/dispatch/controlReceipt.ts`; UI `src/run-inspector/effectiveModel.ts` (W06). **Coverage:** REQ-301, REQ-303; ADR-014/019 / RFC-001, RFC-002, RFC-004.

Resolve from verified non-empty opaque tenant and current data classification, region, ZDR, evaluation admission, modality and required parameters/tool/structured-output support. An external/custom ID is not admitted until required Stage 1/2 regression, held-out quality and security evidence passes. Never hand existing context to a lower-classification endpoint. Validate versioned option IDs and `turn | run | session | schedule` scope; schedules use explicit schedule controls. Pin requested/resolved controls and the established provider/model/effort for the human turn/stateful chain; no silent destination switch on an established chain. Where pre-establishment failover is allowed, re-resolve mappings and disclose optional degradation. Reject invalid IDs or unsupported required effort/options before dispatch; raw provider JSON never passes through. Record `applied` only after acceptance; otherwise report `unsupported_by_model`, `downgraded_on_failover` or `rejected_by_provider` as applicable.

#### W03-03 — Redirect, track local cooldowns and probe readiness

**Targets:** MA `src/dispatch/candidateDispatch.ts`, `src/dispatch/cooldownRegistry.ts`, `src/readiness.ts`; WK `src/bootstrap/inferenceReadiness.ts`. **Coverage:** REQ-301, REQ-332; ADR-014 / RFC-002, RFC-005.

Traverse each eligible candidate at most once per Activity attempt within `inCallCandidateLimit`: approved same-provider endpoint/profile rotation before configured cross-provider fallback, subject to pin, capability, live policy and data classification checks. Use worker-local `CooldownRegistry`/`DependencyRef` keyed by endpoint and credential profile, never tenant; clamp the local interval to `[5s, 60s]` (default `15s`), preserve upstream `Retry-After` for L1 scheduling and never redispatch earlier than the applicable provider delay. Skip cooling targets; all eligible cooling returns `retry_after` with earliest compliant delay, not `NO_ELIGIBLE_MODEL`. Admit one jittered recovery probe. No SDK retries or L0 sleep/same-target retry. Distinguish rotatable platform-profile auth failures from principal grant loss (`reauth_required`, no rotation); hard quota, policy revocation, cancellation and irreducible overflow stop rather than redirect. Check connectivity/auth without generation or credential exposure; failed required probes prevent readiness. Inject faults at the adapter seam, not through a production bypass.

#### W03-04 — Render a typed, deterministic system prompt (OC4/OC5)

**Targets:** WK `src/activities/gatherPromptContext.ts`; RC `src/prompt/buildConfiguredAgentSystemPrompt.ts`, `src/prompt/buildAgentSystemPrompt.ts`. **Coverage:** REQ-305; ADR-019 / RFC-001, RFC-004.

Three layers: Activity gathers authorized, typed facts and a recorded time anchor; pure configuration facade resolves mode and settings; pure `buildAgentSystemPrompt` composes deterministic section builders. `full` is interactive; `minimal` removes persona/style, personal recall and channel extras while retaining identity, safety, tools, sandbox and scoped task; `none` is tool-free single-step utility identity/schema only, not an opt-out from mandatory controls. Keep revision-stable instructions, safety and stable sorted declarations above the cache boundary; keep live availability, retrieved context, timezone/time and channel facts below it. Changes to stable inputs may change the prefix; per-turn facts may not. Validate templates and substitute once, literally. Use explicit `run_start | turn_start | workflow_supplied` and IANA timezone. Cap each injected bootstrap/context document at 20,000 characters and total at 60,000, including truncation notices in the budget; disclose clipped ranges and unavailable optional inputs in a section budget/provenance report. Do not clip mandatory content; fail typed on malformed/missing required inputs or irreducible byte/token overflow. Conversational concision does not rewrite instructions, safety details or artifacts.

#### W03-05 — Enforce trust framing and model redaction

**Targets:** RC `src/prompt/frameUntrustedContent.ts`; MA `src/middleware/modelRedaction.ts`. **Coverage:** REQ-306, REQ-320; ADR-008/019 / RFC-001, RFC-004 §§2.2, 2.4.2.

Take authenticated facts only from server-side bindings. Normalize untrusted content and escape both payload delimiters and header values; test fake role boundaries, Unicode and comments. Render it as lower-trust data with per-turn boundary derived from recorded inputs and header `sourceId`, `sourceRevision`, integer `projectionVersion`; record each injected wrapper version in turn provenance. Never concatenate untrusted text into privileged instructions or infer grants from content. In MA use `wrapLanguageModel` egress/ingress middleware and shared `RedactionEngine` with irreversible `STRICT_REDACT`. Inspect final model-bound params for each candidate with a fresh tenant/class policy check immediately before dispatch; inspect responses before routing, with rolling redaction across chunk boundaries. Use typed replacement or block per destination policy; reject failed policy evaluation, unsupported modes or uninspectable content. No plaintext escape on errors.

#### W03-06 — Disclose pinned skill content progressively

**Targets:** RC `src/prompt/skillIndex.ts`; WK `src/activities/loadSkill.ts`. **Coverage:** REQ-307; ADR-004/019 / RFC-001, RFC-004.

Sort and filter compact metadata; `load_skill` resolves pinned immutable `SKILL.md` and companions through the governed binding as lower-trust data, without exposing filesystem paths. Re-verify digests and access for each dependent step. Make optional omissions visible; missing required prompt/skill revision, floating ref, denial, mismatch, or mandatory material over budget yields `blocked_missing_required`, not empty or clipped instructions.

#### W03-07 — Project current-turn context and attachment evidence (CDF2)

**Targets:** RC `src/context/projectTurn.ts`, `src/context/projectToolResults.ts`, `src/context/attachmentEligibility.ts`; WK `src/activities/resolveTurnArtifacts.ts`. **Coverage:** REQ-306, REQ-308, REQ-310, REQ-325; ADR-006/008/019 / RFC-001, RFC-004.

Rebuild using reserved policy/preference slots, bounded scoped ranked facts/episodes and recent context last; no Trace-memory or raw transcript accumulation. Canonical entity/repository refs prevent bleed; replace stale live slots and dedup superseded reads with losslessly resolvable `ArtifactRef` stubs carrying call/turn/digest/transform metadata. After recovery prune failed call/result pairs from the active prompt only; retain every attempt in durable stores and audit. Reject the entire projection replacement on reference/hash/marker mismatch. Reauthorize scoped attachments before use; record `artifactRef`, version/digest, processing path, completeness and omissions. Only ready/partial artifacts are eligible; require complete extraction when declared, quarantine through a tool-free structured extractor when needed, and check modality/vision, classification, region and ZDR before original content egress. Block revoked/in-flight, incomplete-required and unredactable regulated images; disclose unsupported modality.

### Phase B — Metered single-step execution and durable control

#### W03-08 — Reserve and settle every upstream call

**Targets:** MA `src/usage/meterCall.ts`, `src/usage/normalizeUsage.ts`, `src/usage/rateCardSnapshot.ts`; WK `src/activities/inferenceSettlement.ts`. **Coverage:** REQ-032, REQ-321; ADR-009/014 / RFC-005 §§2.2–2.8, RFC-002 §2.9.

Use `reserve` before dispatch and `settle` once on success, failure, abort or unknown usage; `reserveMany` for concurrent model/child allocations through W02. Bind `(tenantId, workflowId, runId, stepId, logicalAttemptId)` to durable operation/attempt/sub-attempt identity: replay/recovery of the same dispatch reuses its key; a new actual dispatch gets a distinct key. No reset across retry, failover or rollover; no blind redispatch on ambiguous post-provider storage failure. Enforce same-currency decimal-safe money and immutable execution-time rate-card version/unit rates; query-time `repriceWithCurrentRates` is read-only simulated output via W05/W06. Normalize provider cache-subset vs. cache-additive usage and reasoning reconciliation per RFC-005 §2.3a without double charging. `UNKNOWN` means null tokens/cost, default `maxUnknownCallsPerRun = 1`, typed limit on further reservation when exhausted; estimates are non-billable. Abort streams at headroom exhaustion and settle actual reported overshoot (or unknown, not invented). Defaults: network/model `maximumAttempts = 3`, clamp `[1, 5]`; bound upstream work by `maximumAttempts × inCallCandidateLimit`. Pair usage with `provider_reported | local_inferred | benchmark_counterfactual | billing_verified | needs_eval`; label counterfactuals, require invoices for verified savings and paired task evaluation for quality claims.

#### W03-09 — Freeze tool contracts, validate and repair proposals (OC6)

**Targets:** MA `src/tools/projectToolSchema.ts`; RC `src/tools/validateToolProposal.ts`, `src/tools/repairToolJson.ts`, `src/tools/refusalObservation.ts`; TA `src/activities/toolValidationResult.ts`. **Coverage:** REQ-313, REQ-314; ADR-019 / RFC-001, RFC-002, RFC-004.

Freeze schema-only descriptors per attempt, deterministic provider dialect projection for objects, optional fields, refs/combinators and supported keywords; regenerate for another provider, never mutate canonical schema. Iteratively scan bounded untrusted JSON before schema validation for own prototype keys and byte/depth/node-edge/string limits. Gateway revalidates the original schema, injects provenance outside model control and rechecks live authority. Repair syntax only; sanitized `ValidationError` can guide retry, with a schema-validation circuit breaker of **three total attempts** per logical invocation (initial + two), then terminal `TOOL_SCHEMA_UNRECOVERABLE`. No semantic write/approval edits or unbudgeted repair model. Report actual denials and only policy-verified recovery paths; no model-invented remedies or shell/alternate-tool workarounds. No recovery observation grants authority.

#### W03-10 — Execute one cancellable generation step

**Targets:** MA `src/modelExecutor.ts`; TA `src/activities/modelStepContract.ts`; WK `src/activities/modelStep.ts`. **Coverage:** REQ-300, REQ-324; ADR-014/019 / RFC-001, RFC-002, RFC-005, RFC-008.

Wrap one generation step (text/stream or structured call); only eligible redirect before an accepted result, no SDK-local multi-step/tool execution or retries. Return validated platform data and usage, never native provider handles. Forward Activity `AbortSignal` to active generation and delegated/voice inference seams; retain cancellation-safe settlement, do not fail over on abort, and never mark partial output complete. W02 inserts accepted steer as the next user turn at a durable boundary with valid `toolCallId` pairing. SSE disconnect is not cancellation.

#### W03-11 — Translate and sanitize canonical stream parts

**Targets:** MA `src/stream/mapProviderPart.ts`, `src/stream/suppressPrivateReasoning.ts`; WF `src/events/agentStreamPart.ts`; UI `src/run-inspector/streamProjection.ts` (W06). **Coverage:** REQ-318, REQ-319; ADR-008/010 / RFC-004, RFC-006 §§2.1, 2.3, 2.6–2.7.

Use `schemaVersion: 1` envelope (verified tenant/run, cursor, timestamp, optional step/causality). Map `text-delta` to ephemeral `text.delta`, progress to ephemeral `status.progress`, calls/results to durable `tool.call`/`tool.result` with safe summaries, finish to `message.completed` and `usage.recorded` from settled usage, and errors to `run.error`; W02 owns `run.terminal`, including after cutoff. W05 owns durable seq; ephemeral cursors are `<baseSeq>.<deltaIndex>`. Keep bounded, redacted `llmContent` separate from `uiDetails`, neither raw args nor artifacts on the wire. Use shared schema additions only for typed clarification/omission/provenance fields or parts required by source requirements; use additive extensions or the canonical version/upcast procedure, not private event names. Strip private reasoning (including split inline markers) before text, persistence, PostgreSQL governed memory, audit, telemetry or trajectory extraction; operational progress reports only verified phase/action/status facts. Reject unknown/malformed input or emit normalized error, never forward raw parts. W06 reapplies SSE redaction for live and replay; generic UI fallback for unknown projection segments never relaxes wire validation.

#### W03-12 — Bound the durable reasoning loop and verify completion

**Targets:** RC `src/loop/progressGuard.ts`, `src/loop/verifyCompletion.ts`; TA `src/workflow/reasoningTransitions.ts` (W02, platform-only transitions). **Coverage:** REQ-300, REQ-311, REQ-312; ADR-007/012/014 / RFC-002, RFC-005.

W02 dispatches proposed tools in Activities through W04; cap reads at `maxConcurrentReads = 8` and remaining run allowance, restoring model-issued call order keyed by `toolCallId`. Serialize mutations with approval and reconciliation gates; no read batching that bypasses causal dependencies. Track deterministic progress and repeated-call signatures across compaction, never via event seq. Enforce configured token/tool/time/step/no-progress limits, warning/reflection when configured, and logical defaults `maxSteps: 50`, `maxConcurrentCalls: 8`, `maxFanOutWidth: 10`, `maxTotalAttempts: 100`; scheduled wall clock `15m`; reasoning Activity start-to-close `30m`, at most `24h`. Treat completion claims as diagnostic; only server `GATEWAY_VERIFIED_RECEIPT` satisfies mutating postconditions, and all predicates must pass for the same candidate digest/environment. Repair uses approved goal and latest actionable failure; no inner repair under W02 goal reconciliation. Return exact failed predicate/guard and honest non-completion, not fabricated success.

#### W03-13a — Suspend for structured clarification

**Targets:** WF `src/events/clarification.ts`; RC `src/loop/clarification.ts`; TA `src/activities/clarificationResult.ts`; UI `src/run-inspector/clarification.ts` (W06). **Coverage:** REQ-315; ADR-008/010/014 / RFC-002, RFC-004, RFC-006.

Ground via authorized reads first; Zod-validate `ask_questions`, yield typed suspension, and validate answers against active pending IDs/types. Partial answers only for optional questions; explicit skipped/expired status (`TIMED_OUT_AWAITING_INPUT`), no enum coercion or standing writes.

#### W03-13b — Project advisory checklist state

**Targets:** RC `src/loop/checklist.ts`; WK `src/activities/checklist.ts`. **Coverage:** REQ-316; ADR-008/019 / RFC-002, RFC-004.

Checklist statuses `not-started | in-progress | completed | blocked` are advisory; at most one in-progress per runtime-derived scope. Append redacted monotonic revisions idempotently; only supporting evidence makes an item evidenced. Preserve through compaction; never change Temporal/approval/convergence state or an approved payload digest.

### Phase C — Context maintenance and specialized turns

#### W03-14 — Commit compaction only on valid completed summaries

**Targets:** RC `src/context/compaction.ts`, `src/context/emergencyShrink.ts`; MA `src/auxiliary/compactionModel.ts`; WK `src/activities/compactSession.ts`. **Coverage:** REQ-309; ADR-006/008/014 / RFC-002, RFC-004, RFC-005.

Use metered structured summarization and W05 CAS for completed, non-empty schema-valid summaries with exact required IDs, refs, constraints and pending approvals; keep verbatim tail, original transcript and concurrent append events. Reject manual compaction while active; abort/invalid output leaves prior context unchanged. Provider overflow uses bounded projection-only shrinking on the active model (no cooldown, mid-turn compaction CAS or failover), preserves latest user turn, instructions, policy, active tools and required evidence, and terminates `CONTEXT_LIMIT_IRREDUCIBLE` if still too large. Any further actual generation is metered and uses the W02 dispatch boundary, not a hidden same-target retry.

#### W03-15 — Govern auxiliary outputs and isolate delegates

**Targets:** RC `src/auxiliary/taskPolicy.ts`, `src/auxiliary/outputContracts.ts`, `src/delegation/scopedBrief.ts`; MA `src/auxiliary/executeAuxiliary.ts`; WK `src/activities/delegatedInference.ts`. **Coverage:** REQ-317, REQ-322, REQ-333; ADR-007/008/009/019 / RFC-001, RFC-004, RFC-005.

Route summaries/titles, rewrites, compaction, embedding/reranking, classifiers, extractors, repair, sub-agents and follow-ups through the same independently checked eligibility, policy, redaction, budgeting and attribution. Require explicit schema for structured outputs before parent context; triage is typed before notification, extraction tool-free, memory candidates not writes, and supervisor output not authority. Disabled means no dispatch; optional unavailable tasks report `omittedAuxiliaryTasks[]` with deterministic degradation, required work fails typed or returns a typed repair observation for invalid output. No silent upgrade to expensive/default/lower-classification tiers. Child gets only a scoped task brief and authorized capabilities, no parent transcript/preferences; strictly less remaining delegation depth, no greater authority, deadline or budget. Return compact schema-validated data and propagate cancellation.

#### W03-16 — Bridge transcript input and speech-friendly output

**Targets:** WF `src/events/voiceParts.ts`; RC `src/prompt/voiceResponse.ts`; MA `src/auxiliary/voiceInference.ts`; WK `src/activities/voiceTurn.ts`; UI `src/voice/useVoiceSession.ts` (W06). **Coverage:** REQ-326; ADR-008/010/016 / RFC-004, RFC-006, RFC-008 §§2.2–2.6.

Accept only finalized authorized scrubbed text via W06 voice-session signals and W02 durable ordering, then standard grounding/metering. Audio stays between client and out-of-process Voice Worker, not core/Temporal, local files or direct provider instantiation. Any platform-managed transcription inference uses the governed/cancellable adapter boundary, with raw audio outside the durable contract. Emit validated concise `spokenSummary` alongside the full structured/visual response; W06 speaks via the existing client session and cancels local speech immediately on barge-in without waiting for durable steer/abort. No worker-to-worker speech routing or concrete transport.

#### W03-17a — Resolve authorized ingress references

**Targets:** RC `src/ingress/referenceTypes.ts`; WK `src/activities/resolveReferences.ts`. **Coverage:** REQ-329; ADR-008/021 / RFC-002, RFC-004.

Resolve supported Catalog `@` and `#run:<runId>` references once at ingress or an ingress Activity, authorize before fetch, and emit compact redacted data or a uniform non-leaking error. External live data stays on-demand behind W04.

#### W03-17b — Resolve intent before the reasoning loop

**Targets:** RC `src/ingress/routeIntent.ts`; WK `src/activities/classifyIntent.ts`. **Coverage:** REQ-330; ADR-007/008/009/021 / RFC-002, RFC-004, RFC-005.

Default to `explicit`; exact full-request `rule` and opt-in metered `model-classifier` shortcuts are read-only. Ambiguity goes to read-only `general-loop` or `ask_questions`. Surface authorization denial immediately rather than falling through.

#### W03-17c — Constrain the diagnostic profile

**Targets:** RC `src/profiles/diagnostic.ts`; WK `src/activities/diagnosticEvidence.ts`. **Coverage:** REQ-327; ADR-007/008/009/021 / RFC-004, RFC-005.

`/troubleshoot` uses a distinct metered run ID and caller-scoped redacted evidence; deny recursion and mutation. Separate observed facts and missing evidence from recommendations.

#### W03-17d — Emit declarative follow-up suggestions

**Targets:** WF `src/events/followUpParts.ts`; RC `src/auxiliary/followUpSuggestions.ts`; MA `src/auxiliary/executeAuxiliary.ts`; UI `src/run-inspector/followUps.ts` (W06). **Coverage:** REQ-328; ADR-008/009/010/021 / RFC-004, RFC-005, RFC-006.

Follow-up chips are typed, budgeted, permission-filtered and redacted; no preauthorization or execution. Selection submits a normal authenticated turn with fresh policy and approval checks.

### Phase D — Observability and promotion evidence

#### W03-18 — Attribute and redact traces, logs and metrics

**Targets:** MA `src/telemetry/inferenceSpans.ts`; WK `src/observability/bootstrap.ts`, `src/observability/redactingSpanProcessor.ts`, `src/observability/metricViews.ts`. **Coverage:** REQ-022, REQ-024, REQ-025, REQ-323; ADR-003/008/019 / RFC-001 §2.5, RFC-004 §2.4.5.

Use W3C context via standard Temporal interceptors and `invoke_agent`/`chat`/`execute_tool` hierarchy including context/auxiliary spans as applicable. Attribute `gen_ai.system`, `gen_ai.request.model`, input/output usage, `gen_ai.prompt.version`, approved `tenantId`, `principalId`, `workflowRunId` and `langfuse.trace.metadata.skillBundleVersion`; persist actual OTel `traceId`, never synthesize it from workflow ID. Disable raw content recording by default; mandatory Zone D `onEnd` processor and log gate scrub approved fields with shared rules **before** enqueue/serialization to any exporter. Exclude identity IDs, raw content and full URLs from metrics; route permitted attribution to scoped traces/stores and expose `otel.metric.overflow`. Traces are not audit or FinOps evidence.

#### W03-19 — Prove optional export and UI fallback (S1)

**Targets:** WK `src/observability/exportConfig.ts`; UI `src/run-inspector/traceLink.ts` (W06). **Coverage:** REQ-023; ADR-003/019 / RFC-001 Decision C.

After Layer 1 trace path, before rollout, verify synthetic trace hierarchy, approved attributes (model, usage, prompt, tenant/principal/run, bundle), and stored trace correlation over OTLP HTTP/protobuf. Export asynchronously with bounded queues and dropped-span metrics; disable/saturate exporter without blocking, failing or retrying Activities. UI falls back to copying trace ID or Temporal UI. Use configured collector/OTLP target first; only if S1 shows mapping gaps validate a separately installable Zone D OTel processor. No Langfuse dependency in runtime inference, prompt fetching, or hosted judging.

#### W03-20 — Capture scrubbed trajectories and run offline evaluation

**Targets:** MA `src/eval/extractTrajectory.ts`; WK `src/eval/__tests__/offlineEvaluation.test.ts`, `src/eval/fixtures/`. **Coverage:** REQ-323, REQ-041; ADR-013/008/019 / RFC-001, RFC-004, RFC-005.

Capture only policy-approved, provenance-bound payloads after redaction; fixture promotion checks canaries and requires permitted source lineage. Run W02 `Worker.runReplayHistory()`, scripted trajectories on deterministic stubs, and separate isolated offline live-model evaluation with approved identities. Pin prompt/skill/model/graph/environment, manifests and grader versions, datasets, required case thresholds and trial counts; separate baseline/candidate/judge cost attribution. Keep graders/held-out data outside candidate write access. Per-case verdicts are mandatory; unexpected fallback or source revocation means incomplete/blocked, never a passing substitute. W03 supplies trajectories and fixtures; 07 owns `EvalScore`/gate policy, W06 score persistence.

#### W03-21 — Gate Stage 1/2 promotion on reviewed evidence

**Targets:** WK `src/eval/promotionEvidence.ts`, `src/eval/__tests__/promotionEvidence.test.ts`; MA `src/models/modelAdmission.ts` (consume evidence in W03-02). **Coverage:** REQ-049; ADR-013/018 / RFC-001, RFC-004.

Bind baseline/candidate comparison to exact revisions, environment and artifact digests. Require offline golden regression and held-out quality/security gates and reviewed GitOps PR removal of obsolete prompt workarounds before promotion. Block missing manifests/graders/safeguards or critical regressions, regardless of aggregate averages. Stage 1/2 evidence does not activate or imply later rollout stages. Retain signed-off S1 findings and W03 per-requirement results for the parent Layer 3 release gate.

## 4. Verification and acceptance matrix

Run unit and contract cases offline with scripted provider/gateway/store doubles, fixed clock/IDs, bounded scripts and captured dispatch counts. Use fake time for cooldowns, retry and cancellation faults; use synthetic canaries only. Run **Integration Test** rows on the existing `workbench` artifact path against real Temporal, migrated PostgreSQL and the Backstage UI with deterministic provider, broker and voice-session doubles. Run rollout replay and isolated live offline evaluation as separate evidence: a mocked passing run is not a substitute for required evaluation. Capture sanitized artifact digests, receipts, errors, redaction/export output, provider-call counts and approval/authorization denials as applicable.

| Case / requirement | Scenario | Expected result | Failure behavior | Source method |
| --- | --- | --- | --- | --- |
| W03-T022 / REQ-022 | Execute agent, chat and capability calls with W3C context. | One `invoke_agent`/`chat`/`execute_tool` hierarchy with applicable tenant/principal/run, model, tokens, prompt and bundle attributes. | Missing propagation is a defect; no workflow-ID-derived trace. | Integration Test |
| W03-T023 / REQ-023 | Stop configured collector/Langfuse during runs and saturate queue. | Execution continues; bounded export, observable drops, trace-ID/Temporal UI fallback. | No Activity failure or retry from exporter outage. | Fault-Injection Test |
| W03-T024 / REQ-024 | Emit span/log canaries in prompts, tool output, URL/query, DB/Redis args, exceptions, secrets and PII/PHI. | No plaintext in serialized OTLP/logs; only approved attributed fields. | Scrub/drop before export; queues bounded and drops visible. | Fault-Injection Test |
| W03-T025 / REQ-025 | Register/emit identity IDs, prompts/content, URLs and excess label candidates. | Only bounded labels; `otel.metric.overflow` observable. | Restricted attributes only in permitted RBAC-scoped traces/stores. | Inspection |
| W03-T032 / REQ-032 | Change rate card after run; read history and simulate repricing. | Original settled cost unchanged; `repriceWithCurrentRates` explicitly simulated. | No ledger mutation or change to provider invoice distinctions. | Replay Test |
| W03-T041 / REQ-041 | Temporal history replay, scripted replay and isolated live-model offline evaluation. | Pinned manifests, required trial counts, case verdicts and separate baseline/candidate/judge costs; critical regression or missing grader blocks promotion. | Unexpected fallback incomplete; revoked source blocks dependent cases. | Replay Test |
| W03-T049 / REQ-049 | Compare baseline/candidate and attempt promotion by PR. | Missing safeguards, incomplete manifests and critical-case regressions block; obsolete workarounds removed by reviewed GitOps PR. | Stages 3/4 inactive; no rollout claim from aggregate Stage 1 results. | Inspection |
| W03-T300 / REQ-300 | Propose multiple reads/writes, then return final text; force reads to finish out of order. | One generation per step, typed calls/text/usage, W02/W04 check policy and approval; at most 8 concurrent reads, restored call order, sequential writes. | No SDK-local loop, direct provider path or inline execute before side effect. | Contract Test |
| W03-T301 / REQ-301 | Resolve eligible/ineligible/cooling/unavailable/unsupported/pinned primary and auxiliary targets, regulated context and missing/empty/spoofed/cross-boundary tenant. | Verified tenant, ordered eligible chain, capability/parameter and external-model gates, cooldown by endpoint/profile at 5/15/60s bounds; throttle backoff, quota terminal, principal-grant loss reauth, overflow stays on model. | No global fallback; `NO_ELIGIBLE_MODEL`, `STRICT_MODEL_PIN_VIOLATION`, `CONTEXT_CLASSIFICATION_MISMATCH` or `CONTEXT_LIMIT_IRREDUCIBLE` as applicable; no same-target in-call retry. | Contract Test |
| W03-T302 / REQ-302 | UI/REST/schedule/webhook/child/auxiliary calls with conflicting defaults, invalid/contradictory policy and bad live updates. | Deterministic four-tier defaults only fill omissions; live policy intersection and `lockedByPolicy`, with provider/region/ZDR, effects, approval and limits intact. | Typed boot/preflight or live denial, no partial or permissive policy. | Fault-Injection Test |
| W03-T303 / REQ-303 | Valid, forged, removed, conflicting, unsupported required/optional controls and effort via UI/API, pause and cross-provider failover. | Versioned scope and immutable snapshots; schedule values explicit; pinned established destination, dispatch receipt with actual applied/unsupported/downgraded/rejected status matches Inspector. | `INVALID_CONTROL_OPTION` or typed rejection with zero calls for unsupported required controls; no raw JSON or guessed effort. | Contract Test |
| W03-T304 / REQ-304 | Tighten/loosen provider, capability, approval or ceiling during new/running/paused turns and replay an old revision. | Next model/tool/resume/retry boundary observes restriction; snapshots unchanged, no widening on loosen. | No retry/replacement of a revoked destination and no regained authority by restoring revision. | Replay Test |
| W03-T305 / REQ-305 | Required/optional/unavailable inputs, unknown and nested placeholders, 20,000/60,000 limits and overflows, byte/token overflow, time anchor across midnight; compare modes and prefix/suffix. | Replay byte equality, inert substitutions, explicit omission/clipping, stable cache prefix and IANA anchor; concision only affects conversational output. | Typed error for malformed/missing mandatory values or irreducible overflow; no fabricated time/identity or silent clipping. | Replay Test |
| W03-T306 / REQ-306 | Fake role/delimiter text, hidden Unicode, HTML comments, untrusted attachment and retrieved/tool text. | Server-authenticated facts, escaped lower-trust data with integer `projectionVersion` and source provenance; tool-free schema-validated extraction, scoped reauthorization and explicit completeness. | Revoke/block/quarantine/explicitly omit invalid material; no RBAC or instruction elevation. | Contract Test |
| W03-T307 / REQ-307 | Eligible/ineligible skill, floating revision, mismatch, missing companion and mandatory/optional budget overflow. | Ordered filtered index; pinned skill and companion verification per dependent step, visible optional omissions, no filesystem disclosure. | `blocked_missing_required` for missing/denied/mismatched required data or budget failure, no empty instructions. | Contract Test |
| W03-T308 / REQ-308 | Long multi-repo session with policy/preferences, memory, entity context, repeated reads and changing state. | Scoped budgeted projection with recent context last, live slot replacement and recoverable duplicate stubs; complete or lossless required evidence. | No unscoped retrieval, cumulative transcript or lossy required context. | Contract Test |
| W03-T309 / REQ-309 | Automatic/manual compaction idle/active, concurrent append, invalid/empty/aborted summary, overflow and huge prior tool result. | Meter summary; exact IDs/refs/constraints/pending approvals; preserve verbatim tail, immutable original and concurrent events. Only valid CAS advances; atomic projection and same-model emergency shrink preserve required content. | Reject active manual compaction; failed CAS/summary leaves previous context, typed failure or `CONTEXT_LIMIT_IRREDUCIBLE`, no dropped mandatory evidence. | Fault-Injection Test |
| W03-T310 / REQ-310 | Stale/duplicate reads, fail then recover, same-version repeat projection, tampered stub and strict evidence mode. | Stable stubs carry tool/turn/digest/ref; failed pairs removed only from active prompt; all attempts persist in session/run/audit. | Reject entire mismatched replacement; lossless required evidence or fail closed. | Contract Test |
| W03-T311 / REQ-311 | Identical, polling, ping-pong, fabricated and post-compaction calls, semantic stall, exhausted stop-hook repair. | Deterministic progress across compaction, independently enforced caps and configured warning first; verified observations and exact stop reason. | No success at limits and no sequence-derived budget; no competing repair loop under reconciliation. | Fault-Injection Test |
| W03-T312 / REQ-312 | Invent completion IDs, unverified tool results, failed predicates and repair attempts. | Only verified receipts prove mutations, all predicates on same digest/environment, repair uses approved goal and latest evidence; criteria proposals not approvals. | Invented evidence cannot pass; `STOP_HOOK_UNSATISFIED`/`REPAIR_BUDGET_EXHAUSTED` with failing evidence. | Contract Test |
| W03-T313 / REQ-313 | Project nested/optional/ref/combinator/unsupported schemas per provider; valid, malformed, oversized/deep/prototype-keyed args; policy denial and purported workaround. | Deterministic frozen attempt schema; canonical validation and gateway provenance injection; bounded pre-parse checks; only policy-verified recovery. | Invalid schema/args prevent dispatch; no relaxed authority or alternate-tool/shell bypass. | Contract Test |
| W03-T314 / REQ-314 | Fences, trailing commas, stringified primitives, malformed JSON and invalid semantic write args; attempt fourth validation. | Syntax-only normalization, canonical validation, sanitized `ValidationError`, at most three total attempts. | Non-retryable `TOOL_SCHEMA_UNRECOVERABLE`; no invented args or extra inference. | Unit Test |
| W03-T315 / REQ-315 | One/many questions, known/unknown IDs, optional partial/skipped, free-text enum and expiry. | Read-first grounding, typed `ask_questions` suspension/stream, active record validation, explicit skipped/expired. | Reject unknown IDs, no coercion or standing writes; `TIMED_OUT_AWAITING_INPUT` with `expired`, no second operation alias. | Contract Test |
| W03-T316 / REQ-316 | Sequential/parallel checklist updates, completion with/without evidence, replay, compact, edit after approval. | Four states, one active per scope, evidence markers only with support, redacted idempotent monotonic history surviving compaction. | Reject invalid focus/duplicate effects; no authoritative status or digest mutation. | Contract Test |
| W03-T317 / REQ-317 | Delegate read-only extraction/diagnosis from a broader parent. | Clean scoped brief, redacted delimited data, smaller depth, bounded budget/deadline and validated compact result. | Missing required policy/model fails closed; widened authority/depth/budget/deadline non-retryable, no raw parent history. | Contract Test |
| W03-T318 / REQ-318 | Stream text, tool call/result, reasoning, finish, usage, omissions, clarification, cancel and error. | Schema-validated canonical ephemeral/durable parts only; bounded redacted `llmContent`, `uiDetails` outside history, resolved provenance and omissions. | Unknown/malformed part rejected or typed `run.error`; no SDK wire or private reasoning. | Contract Test |
| W03-T319 / REQ-319 | Stream reasoning and progress to Backstage and enabled external surfaces, including regulated, with split markers. | Redacted phase/action/result/verdict/clarification only; no private content in clients, PostgreSQL governed memory or audit. | Block uninspectable/unredacted parts without leaking in errors. | Fault-Injection Test |
| W03-T320 / REQ-320 | Canary credentials, structured secret fields, high entropy, PII/PHI/MNPI and topology across prompt, retrieved, tool and split stream inputs. | Irreversible `STRICT_REDACT` on every candidate and ingress/rolling boundary; typed placeholders or destination denial. | Reject unsupported mode, failed policy or opaque content; no plaintext dispatch or reversible mapping. | Fault-Injection Test |
| W03-T321 / REQ-321 | Success/fail/retry/failover/abort/no usage, budget cutoff, storage fault, rate-card and currency variants. | One settlement per actual dispatch, stable replay keys, normalized token categories, immutable rates, retry multiplication bound and honest streamed overshoot; usage status paired with non-promotable evidence basis. | `UNKNOWN` null never zero, default one unknown allowance, typed `FINOPS_UNKNOWN_USAGE_LIMIT`, `FINOPS_CURRENCY_MISMATCH`, `FINOPS_BUDGET_EXCEEDED`; no FX or blind redispatch. | Fault-Injection Test |
| W03-T322 / REQ-322 | Exercise every auxiliary role with eligible/ineligible provider and enabled/disabled/required/optional settings. | Independently authorized, classified, redacted, metered and attributed; optional omission recorded with deterministic fallback, no utility-tier upgrade. | Disabled never dispatched; required `NO_ELIGIBLE_MODEL` or typed denial; no unapproved/global fallback. | Contract Test |
| W03-T323 / REQ-323 | Run generation, tool, context and auxiliary stages plus scrubbed fixture replay, with and without exporter. | W3C GenAI attribution, explicit trace ID, redacted serialized spans, scrubbed payload fixtures. | Export outage has no effect on execution/retry; no proprietary hook, runtime Langfuse SDK, prompt fetch or hosted judge. | Integration Test |
| W03-T324 / REQ-324 | Cancel during generation, transcription or delegation; deliver steer before next turn; disconnect SSE separately. | Upstream abort, durable cancel boundary, accepted steer as user turn with valid call/result pairing. | No provider-failure failover, disconnect cancel or falsely completed partial output. | Fault-Injection Test |
| W03-T325 / REQ-325 | Ready/partial/in-flight/revoked/image/text/unsupported attachments in ordinary and regulated runs. | Ready/partial only, authorized lineage and omissions; quarantine when required; vision, regional/ZDR checks before original egress. | Reject or clarify incomplete required extraction; block revoked/in-flight or unredactable regulated images; disclose unsupported modality. | Contract Test |
| W03-T326 / REQ-326 | Finalized transcript, voice response and barge-in through voice session contract. | No raw audio in core/history; scrubbed text uses normal pipeline; canonical concise `spokenSummary` alongside visual/structured output, immediate local speech cancel. | Reject routing bypass, direct provider/filesystem audio or raw-audio state; no concrete voice transport dependency. | Integration Test |
| W03-T327 / REQ-327 | Diagnose authorized/unauthorized run from records, normalized errors and artifact pointers. | Tenant/principal-bound redacted reads, distinct metered run, no recursion, facts separate from advice. | Mutations absent/denied, no cross-boundary disclosure and missing evidence reported honestly. | Integration Test |
| W03-T328 / REQ-328 | Complete turn with available/exhausted budget, authorized/unauthorized targets and optional task on/off. | Typed redacted filtered chips; omit when disabled or exhausted; click is normal authenticated turn with fresh checks. | No preauthorized tokens/background work/target leak; optional model outage visible without failing primary turn. | Contract Test |
| W03-T329 / REQ-329 | Valid/invalid/unauthorized/cross-tenant/external `@` and `#` references. | Supported Catalog and run metadata compact/redacted, authorized before retrieval, resolved once, live external data via gateway only. | Uniform non-leaking errors; no unrestricted fetch or unbounded expansion. | Integration Test |
| W03-T330 / REQ-330 | Explicit mentions, full exact rules, ambiguous requests and model classification with live/revoked authorization. | Four declared strategies with `explicit` default; rules/classifier automatic read-only; classifier metered/redacted Activity, ambiguity read-only or clarify. | Surface denial immediately, never guess a mutating route; no implicit confidence threshold. | Contract Test |
| W03-T332 / REQ-332 | Probe available/unavailable gateway; inject throttling, timeout, malformed output and usage faults. | Token-free connectivity/auth probe; classification, cooldown/failover, cancellation and exact settlement observed in integration fixture. | Failed required probe prevents readiness, no generation or credential exposure. | Fault-Injection Test |
| W03-T333 / REQ-333 | Valid/malformed/incomplete/incompatible triage, extraction or summary output. | Normalize only schema-valid typed result; tool-isolated extractor, candidate-only memory, structured triage before notification. | Required invalid output fails closed or typed repair; never approval/completion or unvalidated memory write. | Contract Test |

**Exit:** Compare the parent W03 assignment set with all three sections: exact 40 IDs in the coverage table, at least one task and one acceptance row per ID, with matching references and source verification methods. Run the unchanged Layer 1 fixture and W03 extension on the packaged worker; verify no provider imports in the sandbox, no redaction canary or private reasoning at any sink, and no duplicate settlement or blind redispatch after injected failures. Record W03 results and S1 evidence separately from the parent release sign-off. Missing required evidence blocks promotion.
