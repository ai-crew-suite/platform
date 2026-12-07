# Discovery: 03 - Agent Reasoning & Inference Runtime

This staging file collects all raw research and design notes related to single-node LLM execution, Vercel AI SDK integration, prompt assembly, structured output generation, token streaming, multi-turn tool-calling loops, and runtime guardrails. All notes captured here govern the isolated, non-deterministic inference boundary executed inside durable workflow activities.

> **Governing tenancy decision:** [ADR-001](../adr/ADR-001-single-organization-tenancy.md) resolves SD-01. One Backstage installation represents one organization by default, while `tenantId` remains a required, non-empty opaque administrative boundary (normally `"default"`) derived from verified server-side identity. Model/provider routing and memory retrieval consume this bound execution context, never raw client or model-supplied tenancy. Multi-organization SaaS and mutually untrusted organizations with separate IdPs are out of scope.

> **Governing MCP scope decision:** [SD-09](../requirements/RELEASE-SCOPE.md#resolved--sd-09-mcp-at-launch) excludes Model Context Protocol (MCP) support in both directions as a permanent non-goal ([§9 `OOS-03`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), not a deferral. At launch, agent tools and external integrations are authored and executed through the platform-native tool/capability registry, driver abstractions, and Temporal Activity model. MCP references below are historical design exploration only and create no launch or post-launch requirements: the platform neither consumes external MCP servers nor exposes its workflows, agents, or capability registries as an MCP server.

> **Governing observability decision:** [SD-12](../requirements/RELEASE-SCOPE.md#resolved--sd-12-langfuse) is resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md). Langfuse is an **optional OTel exporter target** with zero runtime dependency in core; all LLM/tool spans follow the OTel GenAI Semantic Conventions (`gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.prompt.version`) with W3C propagation, `tenantId` / `principalId` / `workflowRunId` / `langfuse.trace.metadata.skillBundleVersion` enrichment, and redaction before span serialization. Notes below that wire Langfuse SDK packages (e.g., `@langfuse/vercel-ai`) into `ModelExecutor` or treat Langfuse as a prompt registry are superseded: integration is OTLP-only, and runtime prompt fetching (`langfuse.getPrompt()`) plus Langfuse-hosted evals are permanent non-goals (`OOS-05`, `OOS-06`).

> **Governing skills supply-chain decision:** [SD-18](../requirements/RELEASE-SCOPE.md#resolved--sd-18-skills-supply-chain) is resolved by [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) and [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md). Git-managed skill bundles are the single source of truth for prompts and skills; progressive disclosure (compact index → just-in-time `load_skill` hydration) consumes only digest-verified, RBAC-filtered packs rendered as lower-trust data. Where notes below conflict, the ADR governs.

> **Governing execution-boundary decision:** [SD-10](../requirements/RELEASE-SCOPE.md#resolved--sd-10-local-and-browser-execution) is resolved by [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md): workflow model calls are never routed to end-user developer machines, so there is no `local-private` workstation model tier ([§9 `OOS-08`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)) — a permanent non-goal, not a deferral. `ModelRegistry` logical tiers and failover chains resolve only to server-side, centrally governed enterprise endpoints under platform policy, budgets, and redaction. Notes below describing workstation GPU / Ollama tiers or on-device inference are historical design exploration only; on-device analysis of sensitive local content belongs to local IDE coding agents.

> **Governing FinOps decision:** [OWN-02](../requirements/RELEASE-SCOPE.md#8-unclear-ownership-own-xx) is resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). `ModelExecutor` executes pre-call `reserve()` and post-call `settle()` against the `FinOpsLedgerStore`, prices usage at execution time against the active rate card (snapshotting `rateCardVersion` and unit rates onto each immutable ledger entry), and triggers a mid-stream `AbortSignal` cutoff at remaining-budget exhaustion (minor overshoot possible from provider chunk granularity). Provider-omitted usage settles as `usageStatus: 'UNKNOWN'` with null tokens/cost — never coerced to zero — capped per run (`maxUnknownCallsPerRun`, default `1`, `FINOPS_UNKNOWN_USAGE_LIMIT`). Notes below computing "exact USD cost" are superseded by currency-aware `Money` metering with same-currency V1 enforcement (`FINOPS_CURRENCY_MISMATCH`).

> **Governing stream-protocol decision:** [BD-06](../requirements/RELEASE-SCOPE.md#7-architectural-boundary-decisions-bd-xx) and CF-08 are resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md). `ModelExecutor` translates Vercel AI SDK 7 stream parts into the canonical, Zod-validated `AgentStreamPart` discriminated union inside the worker — the raw AI SDK UI Message Stream Protocol never reaches frontend clients, and raw private reasoning/thinking blocks are stripped or redacted before emission.

### Two Distinct Configuration Mechanisms: `configurableDefaults` vs. `mandatoryPolicy` (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`)

> **Normative — two mechanisms, never conflated:** a global default is a *preference that fills omitted parameters*; a mandatory policy is a *server-side invariant that bounds every parameter*. A default is never a ceiling, and a ceiling is never optional. No entry point (Backstage UI, REST API, schedules, webhooks, sub-agents, or auxiliary calls such as title/extraction/compaction/summarization) may bypass `mandatoryPolicy`.

* **`configurableDefaults` (precedence-merged preferences):** fills omitted parameters — `temperature`, default model role preference (logical tier / `modelRef` role slot resolved by `ModelRegistry`, `3.3.PL-02`), default visible tools, starter suggestions — using the published deterministic precedence `Request/Turn Override` -> `Workflow/Agent Revision` -> `Tenant/Org Default` -> `Platform Default`. The first layer that supplies a value wins for that parameter; lower layers supply only what higher layers omit. `configurableDefaults` are strictly clamped/bounded by the active `mandatoryPolicy`: any preference outside a mandatory bound is clamped or rejected, never honoured as written. Visibility of the resolution is via `lockedByPolicy` (see `06`), not by exposing the raw policy document.
* **`mandatoryPolicy` (non-overridable server bounds):** independent server-side invariants enforced across all entry points, including auxiliary/background calls (a cheaper or background model is not automatically an approved destination): (a) allowed `ModelRegistry` providers/regions and `regulated` ZDR gates (`ADR-008`, `3.3.UR-04.2` — `dataResidency`, `zeroDataRetention`, `approvedRegulated` eligibility for the caller's data class); (b) central capability/tool kill-switches and deny lists (`04` — `CapabilityGateway` / `ToolExecutor` choke point, `adminKillSwitch`); (c) minimum HITL approval elevation (`RFC-400` — policy may only elevate, never lower, the mandatory approval floor); and (d) hard maximum token, spend, call-count, and duration ceilings (`3.3.PL-02`, `3.3.PL-03`, `RFC-005` — e.g. `maxTotalTokens`, `maxOutputTokens`, monetary `Money` spend, `maxSteps`/`maxToolCalls`, wall-clock `timeoutMs`). Lower-level preferences may **narrow** a mandatory ceiling (e.g. a smaller `maxOutputTokens` than the organizational cap) but must **never** weaken or exceed it; a request above the cap is rejected or clamped to the cap and never exceeds the `mandatoryPolicy` bound. Effective access remains `effective = callerPolicy ∩ agentManifest ∩ adminKillSwitch ∩ ModelRegistry eligibility`.
* **Fail-closed policy parsing (normative):** conflicting or invalid `mandatoryPolicy` configuration (unknown fields, out-of-range ceilings, contradictory allow/deny entries, unparseable provider/region/ZDR gates, or a `mandatoryPolicy` that would weaken another mandatory bound) MUST fail closed with an explicit typed configuration error (`PlatformError`, `07`) at boot/preflight — never silently falling back to `{}` or an unrestricted default, and never proceeding with a partially-applied policy. The same fail-closed rule applies at every live re-parse (see Run-Lifecycle below): a bad policy update blocks affected runs rather than running them unbounded.

### Server-Resolved Curated Controls, Parameter Allowlist Validation, Scope Pinning & Honest Dispatch Provenance (`ModelExecutor`, `ADR-008`, `RFC-200`, `RFC-501`, `RFC-002`, `RFC-400`)

> **Normative — `ModelExecutor` resolves, never passes through:** Bounded user-facing controls are stable, versioned option IDs declared in `DefinitionManifest` (`RFC-200`, see `01`). `ModelExecutor` resolves option IDs server-side via the versioned `ModelRegistry` capability mapping (`ADR-008`, `3.1.PL-06`) for **both** Backstage UI and direct API callers. Clients never supply raw provider JSON; the server is the only component that translates an option ID into provider parameters.

* **Allowlist validation before dispatch:** Validate that all mapped parameters — and any direct API parameter overrides — belong to the target model's `ModelRegistry.supportedParameters` allowlist and obey `mandatoryPolicy` and run cost/token ceilings (`3.3.PL-02`, `3.3.PL-03`, `RFC-005`). Reject forged or unsupported raw parameters before dispatch (typed `PlatformError`, zero provider call). Reject conflicting control definitions that target the same underlying provider parameter at manifest validation/preflight rather than relying on UI list order.
* **Invalid option fails closed:** If a selected or saved option ID was removed or invalidated by a revision change, fail closed with `INVALID_CONTROL_OPTION` and require an explicit valid replacement — never silently switch options.
* **Explicit scope & mid-run pinning:** Every control declares scope `turn | run | session | schedule`. For durable Temporal runs (`RFC-002`), pin the selected option ID and resolved mapping in the run/turn snapshot in `RunStore` (`RFC-501`) so changing an upstream default while paused at HITL (`RFC-400`) does not alter resumed steps. Unattended schedules (`3.1.PL-08`) resolve explicit schedule-configured options rather than interactive user preferences; schedules never read interactive user preference state.
* **Failover & provider-support provenance:** During `ModelRegistry` failover (`3.1.PL-06`) or provider dispatch, verify whether the active candidate supports an equivalent option mapping (against its `supportedParameters` / versioned mapping). Record per call in `RunStore` (`RFC-501`) `{ requestedOptionId, resolvedProviderParams, supportStatus: 'applied' | 'unsupported_by_model' | 'downgraded_on_failover' | 'rejected_by_provider' }`. Record `unsupported_by_model` when the active candidate lacks the mapping, `downgraded_on_failover` when failover to a candidate lacking an equivalent mapping degraded the option, `rejected_by_provider` when the provider rejects/ignores an unsupported setting, and `applied` only when the resolved parameters were actually dispatched and accepted. If the control is marked required, fail closed instead of recording a downgrade. Never claim the option took effect merely because the UI selected it — provenance is the dispatch truth surfaced in the Backstage Run Inspector (`3.6.PL-05`, see `06`).
* **Reasoning Effort-Tier Governance (`effortLevel` as distinct routing dimension; additive refinement):** reasoning `effortLevel` (`low | medium | high | xhigh | auto` or provider-mapped equivalent) is a distinct routing dimension alongside `modelId` — never inferred from or collapsed into model selection. Validate `effortLevel` against the resolved provider/model's `ModelRegistry.supportedParameters` allowlist without guessing unsupported levels (unsupported required effort fails closed with a typed `PlatformError`, zero provider call — never silently substitute a guessed level). Record `{ requestedEffortLevel, resolvedEffortLevel, effortSupportStatus }` in the per-turn routing receipt (see Per-Response Resolved Provenance below). Apply effort adjustments only via per-turn/append-only controls that preserve cached conversation prefixes (never rewrite the static prefix).
* **Per-Turn Tool-Loop & Stateful-Chain Pinning (additive refinement):** once resolved at the start of a human turn, `(resolvedProviderId, resolvedModelId, resolvedEffortLevel)` stays pinned across all tool-execution iterations within that turn. Stateful provider continuation chains (e.g., thread/response-ID continuations) remain pinned to their established provider/model across turns unless a new session/chain boundary explicitly permits re-routing; a mid-turn mismatch fails closed with typed provenance rather than silently switching destinations.

### Run-Lifecycle Policy Change Semantics (`RFC-501`, `RFC-400`, `RFC-002`)

* **Immutable historical revision records:** every run pins its compiled revision (`activeRevisionId`, `RFC-200`) and the `configurableDefaults` + `mandatoryPolicy` snapshot it started under, recorded immutably in `RunStore` (`RFC-501`) for attribution and audit. A pinned revision / historical record is never mutated mid-run, and restoring an old revision does not resurrect revoked policy (see `07` check 1).
* **Live re-evaluation at every action boundary (normative):** `mandatoryPolicy` (including `ModelRegistry` eligibility, kill-switches/deny lists, HITL elevation, and hard ceilings) is re-evaluated live at every subsequent step/action boundary — model call, tool invocation, HITL resume, or retry — for new, running, and paused runs alike. Emergency tool revocations, tightened HITL approvals, or disabled `ModelRegistry` providers therefore take effect immediately on active and paused runs: a paused run resumed after tightening enforces the tightened policy, and a Temporal retry (`RFC-002`) whose provider has been disabled is blocked against that provider rather than silently retried onto it. `configurableDefaults` resolved at run start stay pinned for attribution, but any `mandatoryPolicy` tightening overrides them from the next boundary onward; a `mandatoryPolicy` loosening never retroactively widens an already-running run beyond its pinned revision without a new revision.
* **Effective-configuration provenance:** each turn records the resolved effective settings with `lockedByPolicy` (see `06 §Effective-Configuration View`) onto the `RunStore` turn record (`RFC-501`), so `RunStore` provenance and the Backstage surface agree field-for-field.

### Node-Level Token Usage Emission & Run Budget Enforcement
### Typed Input Contract, Single-Pass Prompt Composition & Deterministic Time Anchors (Three-Layer Prompt Builder Hardening)

This section hardens the three-layer prompt builder (immutable core prefix → workflow/skill layer → per-run dynamic context) without renumbering any existing `CD-*`/`REQ-*`/`SD-*`/`CF-*`/`BD-*`/`DF-*`/`OOS-*`/`OWN-*` identifiers.

* **Typed named prompt context inputs:** The prompt builder accepts only typed, named inputs: `entityRef`, `locale`, `timeZone`, `timeAnchor`, and workflow-declared `inputSchema` parameters. Each input is declared `required` | `optional` | `unavailable` in the registered prompt/workflow contract. Missing a **required** identity, `timeZone`, or policy input MUST fail closed with a typed validation error before any provider call — never substituting `"Unknown"`, an empty string, or a plausible invented default (e.g. guessing a timezone from locale). `optional` inputs render as absent when missing; `unavailable` inputs are surfaced explicitly in provenance, never fabricated.
* **Single-Pass non-recursive substitution & template validation:** At registration and pre-render, validate template syntax, variable names (against the declared typed contract only), and per-variable / total byte-and-token budgets. Unresolved placeholders or budget overflows MUST surface explicitly as typed errors — never silently truncate. Rendering performs Single-Pass (non-recursive) AST/token substitution: the template is tokenized once, substitutions are applied left-to-right in a single pass, and substituted values are emitted as inert literals. A data-derived value containing `{{...}}` delimiters is therefore **never** re-evaluated as template syntax (no second-order template injection), even if it contains instruction-like text.
* **Strict instruction vs. data authority separation (trust tiers):** Resolve the authenticated principal (`tenantId`, `principalId`, identity facts) and Catalog resource facts server-side under RFC-201 — never from client-supplied or model-supplied strings. The immutable core instruction prefix (`ADR-004`, `RFC-200`, `ADR-018` pinned system instructions, skills index, tool schemas) is layer 1 and cannot be mutated by lower layers. All user-supplied strings — display names, user preferences, notes, repository text, Mem0 memories, RAG chunks, tool outputs — render only inside a lower-trust structured data section (`<user_context>` / `<untrusted_data>`) in the dynamic suffix, wrapped with per-turn randomized boundary framing where applicable. Lower-trust values cannot impersonate system/role messages or override mandatory platform instructions; the model-facing framing must state this explicitly.
* **Response Verbosity & Style Boundary (additive refinement; IDs and scope unchanged):** any session or channel concision/verbosity preference (`standard` vs `concise`, including `channelSurface === 'voice'` summaries) applies strictly to conversational assistant prose. It MUST NEVER rewrite user prompts (`<user_context>`), omit negations/thresholds/units/verbatim payloads, or compress security warnings, irreversible-action/approval explanations, step-ordered recovery instructions, or persisted/external artifacts (code, comments, documentation, audit records, outbound messages) — those MUST use clear, complete formatting required by their consumers.
* **Deterministic temporal time anchors:** Prompt-rendering code MUST NOT read wall-clock time via `Date.now()` / `datetime.now()`. Every time-dependent prompt MUST declare `timeAnchorMode: 'run_start' | 'turn_start' | 'workflow_supplied'` plus an explicit IANA `timeZone`. `timeAnchor` resolves via deterministic Temporal workflow time (`workflow.now()`) in the workflow or is supplied/recorded in an Activity result / turn snapshot in `RunStore` (`RFC-501`) with the rendered prompt hash, so replay across midnight reproduces byte-identical prompts and provenance. Static-prefix caching (layer 1) must contain no dynamic timestamps/nonces; the recorded `timeAnchor` belongs to the dynamic suffix.
* **Provider identity minimization (`ADR-008` / `3.3.UR-04.2`):** Transmit to the destination `ModelRegistry` provider only task-necessary identity attributes explicitly approved for that provider. Never dump raw user profiles, birthdays, locations, or full RBAC group lists by default, and never include human user fields in a scheduled/service-principal run (resolve only the bounded service-principal identity). The `ModelExecutor` redaction/egress gate (`wrapLanguageModel`) enforces this allow-list before dispatch.
* **Zero prompt-based RBAC (normative):** Group names or role labels appearing in prompt text are **never** an authorization mechanism. All data and tool access MUST be enforced server-side at `CapabilityGateway` (`RFC-400`) and at `@vectorstores` / source boundaries (`RFC-201`), re-evaluated per turn/activity — a mid-run RBAC group membership revocation is enforced immediately regardless of any earlier prompt text claiming the old membership.


<!-- Source: incoming/_AGENT_Q_AND_A.md (Question 1) -->

* **Per-Node Usage Attribution:** Every `usage` event emitted by the reasoning runtime must include a required `node` identifier (aligning with `AgentEvent` v2) alongside `modelRef` and token counts so multi-step graphs can attribute spend to specific graph nodes.
* **In-Flight Budget Enforcement:** The runtime must accumulate total token usage in-memory during execution to enforce per-run `maxTotalTokens` limits immediately, independent of asynchronous persistence to the `UsageSink`.
* **Telemetry Spans:** Continue attaching `ai.usage.input`, `ai.usage.output`, and `ai.usage.total` attributes to active OpenTelemetry spans while forwarding structured records to the `UsageSink`.

### Transparent Agent Loop & Context Hygiene
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Over-Engineering & Framework Traps) -->

* **Minimalist, Inspectable Core Loop:** Avoid heavy, opaque agent frameworks that hide prompt construction and control flow behind rigid abstractions. Implement the node-level agent loop as a clean, transparent `while` loop over structured JSON tool calls (via Vercel AI SDK) so state transitions, token usage, and failures are directly observable and debuggable.
* **Bounded Active Tool Set per Turn:** Never inject the full platform tool catalog (e.g., 40+ tool schemas) into every LLM prompt, which degrades tool-selection accuracy and inflates per-turn token burn. Restrict each reasoning turn to a small, task-scoped set of active tools or dynamically loaded skills.

### Conversation History Hygiene & Code-First Guardrails
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Prompt & Context Anti-Patterns) -->

* **Prevent Raw Payload Accumulation in Message History:** The reasoning loop must never append unbounded raw tool outputs directly into the multi-turn message array, ensuring subsequent turns remain fast, accurate, and within token budgets.
* **Fix Bugs in Code, Not via Prompt Stuffing:** Enforce behavioral invariants via deterministic runtime validation, structured output schemas, and typed tool errors rather than accumulating ad-hoc `"NEVER do X"` rules in system prompts.

### Loop Circuit Breakers, Deadlock Detection & Single-Loop Discipline
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Control Loop & Error Handling Mistakes) -->

* **Hard Loop & Retry Circuit Breakers:** The reasoning loop must enforce strict, configurable caps on maximum loop iterations (`maxSteps`), consecutive tool failures, and cumulative token spend (`maxTotalTokens`) so runaway loops terminate deterministically rather than burning budget indefinitely.
* **Repeated Tool-Call Deadlock Detection:** Track recent `(toolId, normalizedArgs)` invocations within a run; if the agent emits identical failing or redundant tool calls beyond a threshold, automatically trip a circuit breaker to halt or escalate instead of spinning.
* **Single-Agent Loop Default Over Premature Multi-Agent Hierarchies:** Default to a single capable reasoning loop per task. Spawn isolated sub-agents only when a subtask genuinely requires context-window isolation (e.g., summarizing a large codebase or running an independent research branch) to avoid unnecessary latency, token multiplication, and inter-agent handoff failures.

### Safe Context Window Compaction
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (State & Memory Design Flaws) -->

* **Stateless Message Trimming:** The reasoning runtime may compact or truncate older turns in the active message array to stay within model context limits, reading authoritative task progress from structured node inputs/state rather than relying on earlier chat messages remaining intact. **Mandatory-skill no-truncation guard (normative, additive; P1):** trimming/compaction/eviction MUST NEVER silently truncate or evict mandatory/`always-apply` skill instructions or required companion files (`references/*`, `scripts/*`) out of prompt context mid-run. If mandatory instructions or required companion files are missing, denied, digest-mismatched, or exceed the available prompt budget at a step, that step MUST fail closed as `blocked_missing_required` (typed `PlatformError`, `RunStore` provenance) rather than executing against partial skill content; optional skill material may be dropped only under an explicit policy with a visible status.
* **Manual & Automatic Context Compaction:** Support threshold-triggered automatic compaction and user-initiated manual compaction via `POST /api/agent-orchestrator/v1/sessions/:sessionId/compact` (idle sessions only). Both paths write a non-destructive `compaction_summary` checkpoint ([RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)) plus a configurable `retainRecent` verbatim tail, keep the full original transcript visible in the UI, and meter summarizer spend under [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). If the summarizer Activity fails or returns empty output, leave prior session context unchanged and report the failure cleanly (typed `PlatformError` / `AgentStreamPart` `run.error`, never a silent empty summary). `compaction_summary` promotion executes as an atomic compare-and-swap (CAS) checkpoint boundary pinned to `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)` (RFC-501): only a completed, schema-validated summary advances the boundary — never a streamed partial, aborted, or failed draft; events appended after `coveredThroughEventSeq` (concurrent approvals, steers, user messages) are preserved intact; and all summarizer attempts, including failed or aborted attempts, are metered under `RFC-005`.
* **Projection-Only Progressive Tool-Output Fading:** During model input assembly, older large tool outputs (`> minPrunableToolChars`) are progressively faded into `ArtifactRef` pointers. This is projection-only: canonical `SessionStore` / `RunStore` records are never mutated by fading. Fading/compaction patches only a derived outbound model-request copy — never canonical history or executable tool-call arguments — validates replacements atomically (rejecting the entire replacement plan on any `ArtifactRef`/`contentSha256` or marker mismatch), and freezes memoized block replacements keyed by `(contentSha256, transformVersion, queryDigest)` across turns so prompt-cache prefixes remain byte-stable. Identical-output deduplication stubs in the derived copy carry the referenced `toolCallId` and `ArtifactRef` handle alongside turn/digest metadata so the model can recover the authoritative output; when `requireCompleteEvidence: true` is active, lossy stubbing is bypassed per `RFC-500:311` Protected Payload Classes (lossless `ArtifactRef` projection or fail closed only), and canonical `SessionStore` history remains immutable. See `RFC-500` §2.6 Store-First & Executable-Recovery Precondition and Protected Payload Classes for the store-first commit and exclusion rules governing lossy transforms.
* **Never Degrade to Empty Instructions (Non-Empty Prompt Invariant):** Because workflow/skill revisions are immutably pinned ([ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md), [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md), [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)), a missing or inaccessible prompt/skill revision MUST fail closed — never silently execute a turn with empty system instructions. The turn aborts with a typed, non-leaking `PlatformError` and no provider call is made.

### Anti-Contamination: Retry Chain Pruning & Immutable System Invariants
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Prompt & Context Contamination) -->

* **Prune Failed Tool-Call Chains Upon Recovery:** When an agent fails a tool call and subsequently succeeds on a retry, the runtime must prune or collapse the intermediate failed tool-call/error turns from the active message history. Leaving failed exchanges in the prompt creates few-shot poisoning where the model imitates its own prior mistakes. This pruning/collapsing is strictly an active model-prompt projection optimization (derived outbound model-request copy only, cf. Projection-Only Progressive Tool-Output Fading above): every individual failed attempt, validation error, and retry sequence MUST remain durably preserved in `SessionStore`, `RunStore`, and `AuditLogSink` for full auditability and replay inspection — prompt projection MUST NEVER mutate canonical history.
* **Immutable Core System Instructions:** Core system prompts, persona definitions, and platform safety invariants must be strictly read-only at runtime. Agents must never be permitted to mutate or overwrite their base system instructions during execution.

### Iterative Planning, Explicit Stopping Criteria & Blocker Escalation
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Cognitive & Planning Traps) -->

* **Iterative Inspect-Act-Observe Loop Over Rigid Upfront Plans:** Do not force agents to generate rigid multi-step master plans before inspecting live environment state. Structure agent reasoning as an iterative loop: inspect environment state first, execute one bounded/reversible step, observe the structured output, and adapt dynamically.
* **Explicit Exit Conditions & Tool-Call Caps:** Every agent node must enforce both a hard `maxToolCalls` / `maxSteps` cap and explicit completion criteria (e.g., target output schema satisfied or state invariant reached) so open-ended prompts terminate cleanly rather than spinning in endless refinement loops.
* **Fail-Fast Blocker Escalation (No Hallucinated Workarounds):** Base system instructions and runtime error handling must explicitly direct the agent to halt and surface a structured blocker whenever a required tool, permission, or upstream API is unavailable—never fabricating mock data, stubbing missing results, or inventing fragile workarounds.

### Provider-Agnostic Inference Adapters & Call Attribution
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Maintenance & Upgrade Traps) -->

* **Zero Vendor-Specific Parsing in Core Logic:** Never embed model-specific prompt hacks, custom XML tag parsers, or provider-tailored regex extractors inside the core reasoning engine. Rely strictly on Vercel AI SDK's standardized native tool-calling and structured-output (`generateObject` / Zod) abstractions, isolating any provider quirks inside thin adapter boundaries.
* **Mandatory Run & Workflow Tagging on Inference Calls:** Every LLM request dispatched by the runtime must attach structured telemetry metadata (`runId`, `sessionId`, `workflowRef`, `nodeId`, and `purpose` such as `agent-turn` vs. `memory-summarization`) so downstream token spend can be attributed to exact workflows and background tasks.

### Typed Inference Capability Registration & Resolution
<!-- Source: incoming/CAPABILITIES_EXTENSION_POINTS.md -->

* **Capability-Specific Provider Contracts:** Provider modules should expose only the inference capabilities they implement (for example, chat generation, embeddings, transcription, guardrails, or reranking) through typed platform contracts. Runtime consumers should resolve registered capabilities by stable IDs through a read-only registry rather than reaching into provider configuration trees.
* **Keep Provider Adapters Out of Core and Storage:** Vendor SDK construction and provider-specific configuration belong in provider modules. Inference adapters should not register agent tools or own database, vector-store, catalog-client, or indexing setup.
* **Preserve the Adapter API Boundary:** The source draft's `BaseChatModel`/LangChain contract and proposed identifiers are not aligned with the Vercel AI SDK-based `ModelExecutor` contract documented here; treat them as historical examples, not adopted APIs or IDs.
* **Open Registry Shape Decision:** The source proposes both one unified inference extension point and separate extension points per capability. Keep the capability contracts independently typed, but resolve whether registration uses one or several Backstage extension points in an ADR before fixing the public API.

### Two-Tier Drafting vs. Repair Execution & Anti-Gaming Guardrails
<!-- Source: incoming/AGENT_RECONCILIATION_CONTROLLER_KAZI.md -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the anti-gaming guardrails below are normative launch scope — model output is never the verdict, repair turns receive only actionable failure evidence, and agent-drafted criteria remain unapproved proposals until ratified through the control plane (RFC-007 §2.2, §2.6).

* **Model Output Is Never the Verdict:** An agent's self-reported "done" message is treated strictly as diagnostic input, never as proof of completion. Live or deployment predicates must never pass based on an agent assertion alone.
* **Focused Failure Context on Repair Turns:** When dispatching an inner repair agent, supply only the approved goal contract and actionable failure evidence from the latest observation—not the entire historical conversation transcript.
* **Two-Tier Criterion Drafting (Proposal Only):** Support using a stronger frontier model to draft structured acceptance predicate proposals from user intent, while treating generated criteria strictly as **proposals** requiring schema validation and human/policy approval before execution.
* **Vercel AI SDK + Temporal Integration Rules:** Never execute raw LLM or network calls directly inside deterministic workflow code. Either wrap AI SDK calls inside explicit Temporal Activities or use `@temporalio/vercel-ai-sdk` (`AiSdkPlugin` / `temporalProvider`) with `@temporalio/workflow-streams` (`WorkflowStream`) and consumer-ack signaling so streaming deltas do not race workflow completion.

### Synchronous Guardrails vs. Asynchronous Evals & AI SDK Telemetry
<!-- Source: incoming/AGENT_EVALS.md -->

> **Governing decision (SD-20 / OWN-09 resolved):** Resolved by [ADR-013](../adr/ADR-013-evaluation-architecture-and-developer-trust-kpis.md): subsystem 03 owns trajectory capture, scrubbed replay fixtures, and redaction-compliant payload extraction; sampled online LLM-as-a-judge scoring of live traffic is deferred as `DF-17` (platform-owned, post-redaction, emitting via the ADR-003 `EvalScore`/`Score` adapter — never Langfuse-hosted, per `OOS-06`).

* **Strict Hot-Path vs. Off-Path Separation:** Execute only fast, synchronous safety guardrails (PII/secret redaction, prompt-injection detection, schema validation) inline on the active inference path. Offload heavy LLM-as-a-judge faithfulness and completion scoring to asynchronous background workers so user response latency is unaffected.
* **Mandatory Vercel AI SDK Telemetry Hook:** Enable `experimental_telemetry` with OpenTelemetry GenAI semantic conventions on all `generateText` and `streamText` calls so inputs, tool-call trajectories, and token metrics emit structured spans for both offline replay and online sampling.

### Resource-Based Run Budgets Over Sequence Limits
<!-- Source: incoming/CODING_STANDARDS.md (Section A.3) -->

* **Never Cap Runs by Sequence Number (`seq`):** Event sequence numbers (`seq`) must be used strictly for monotonic event ordering and stream resumption—never as a heuristic cap to terminate an agent run.
* **Enforce Explicit Resource & Execution Budgets:** Prevent infinite loops and resource exhaustion inside the worker harness by monitoring concrete execution constraints: wall-clock `timeoutMs`, cumulative `maxTotalTokens`, and maximum tool invocation counts.

### Local Per-Model Cooldowns in `ModelExecutor`
<!-- Source: incoming/CODING_STANDARDS.md (Section B.1) -->

> **Governing decision (ADR-014 / RFC-002):** CF-03 / BD-10 are resolved. Local cooldowns are ratified (Option E1), but `hardening.maxRetries` / `hardening.retryBackoffMs` are **reinterpreted** as operator defaults for the Temporal L1 retry policy and cooldown thresholds (Q3) — in-process same-target sleep-retry loops are banned (Option B1); L0 may only redirect across compliance-eligible candidates. Cooldowns live behind the `CooldownRegistry` port, keyed by provider endpoint and credential profile (never per-tenant), and a cooling dependency is `retry_after`, not terminal (Q4).

* **Per-`modelRef` Failure Throttling:** Implement retry classification, exponential backoff, and local failure-count-throttled cooldown windows per `modelRef` directly inside `ModelExecutor` (driven by `hardening.maxRetries` and `hardening.retryBackoffMs`) to prevent cascading retries when an upstream LLM provider degrades.

### `ModelExecutor` Fault-Injection Seams
<!-- Source: incoming/CODING_STANDARDS.md (Section D.2) -->

* **Injectable Provider Fault Modes:** `ModelExecutor` must support injecting simulated upstream `429` rate limits, `timeoutMs` timeouts, and malformed structured outputs during integration tests to verify retry classification, per-`modelRef` cooldowns, and accurate `maxTotalTokens` accounting.

### LLM Gateway Startup Readiness Ping
<!-- Source: incoming/CODING_STANDARDS.md (Section G.1) -->

* **Gateway Connectivity Check:** The inference runtime adapter must expose a lightweight readiness/auth inquiry ping (without burning inference tokens) so startup probes can verify upstream LLM gateway reachability and API key validity at boot.

### Built-In Read-Only Default General Assistant / Triage Workflow (`default-general-assistant`)

> **V1 launch baseline — built-in reference workflow.** The Platform ships a built-in, zero-external-driver reference workflow, `default-general-assistant` (`@backstage-agent/plugin-agent-general-assistant`), so a fresh Backstage installation has an immediately functional, helpful chat experience out of the box when no specialized workflow plugins are installed or no other workflow has been selected. This section is the authoritative **reasoning-runtime behaviour** for that workflow; its authoring contract lives in `01 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)`, its registry/discovery surface in `06 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)`, and its release-scope baseline in `RELEASE-SCOPE §3.6` (`3.6.PL-20`).

* **SD-07 / `OOS-14` boundary — zero external vendor capability drivers:** The General Assistant bundles **zero** external vendor capability drivers. Its core Day-1 capabilities rely exclusively on Backstage's built-in `platform.*` capabilities (`OWN-07` resolved: `platform.catalog.*`, `platform.search.*`, `platform.urlReader.*`), platform `RunStore` / `ArtifactSink` (`RFC-501`), and `ask_questions` (`CF-14`). No reasoning turn in this workflow may resolve a `CF-10` category driver unless the optional progressive-enhancement rule below applies.
* **Core Day-1 capabilities (runtime behaviour):**
  * **Software Catalog Q&A, Ownership & Dependency Triage (`platform.catalog.*`):** Answers service ownership, system/domain topology, API exposure, and dependency questions; direct entity owner lookups (`@component:...`) take the fast-path deterministic route (`3.3.UR-06.3`) — an exact-match pre-loop route resolved without any LLM classification call, never bypassing `(tenantId, principalId)` anti-IDOR or `CapabilityGateway` policy.
  * **TechDocs & Runbook Search (`platform.search.*` / `3.5.PL-06`):** Searches Backstage TechDocs and Catalog documentation; answers carry source citations/links, and retrieval gaps surface as honest "not found in TechDocs" rather than fabricated content.
  * **Allowlisted URL & Attachment Summarization (`platform.urlReader.*` / `ArtifactSink`):** Summarizes pasted URLs permitted by Backstage `backend.reading.allow` and uploaded text/code/log attachments (`RFC-501`); auth-walled URLs are declined with paste/upload guidance (`OOS-09`), never fetched around the allow-list.
  * **Workflow Discovery & Smart Handoff (`RFC-200` Revision Catalog + `3.3.UR-06.1`):** Inspects installed, user-permitted workflows (`GET /api/agent-orchestrator/v1/workflows`) and, when a user requests a mutating or specialized task, explains the boundary and offers a one-click follow-up chip (`3.3.UR-06.1`) to launch the appropriate specialized workflow with `entityRef` and context carried over; the chip is declarative UI only (zero speculative background execution, `3.3.UR-06.1`) and omitted when the FinOps budget is exhausted (`RFC-005`).
  * **Self-Service Run Diagnostics (`3.3.UR-05` `/troubleshoot`):** Delegates `#run:<runId>` or failed-run diagnostic questions to the read-only `/troubleshoot` helper (`SD-22`) instead of improvising diagnosis; the General Assistant itself holds no run-diagnosis authority beyond routing.
  * **Optional Read-Only Driver Progressive Enhancement (`CF-10`):** When an operator configures external drivers (`scm`, `ci`, `observability`, `incidents`), the General Assistant may optionally invoke strictly `effect: 'read'` capabilities when authorized for the caller (`RFC-400`). The enhancement is additive only: presence of a configured driver never widens the manifest beyond `effect: 'read'`, never supplies `write`/`destructive`/`admin` authority, and never changes behaviour when no driver is configured.
* **Mandatory guardrails (runtime):** Strictly `effect: 'read'` only (`ADR-007` / `RFC-400`) — zero `write`, `destructive`, or `admin` capabilities — safe to enable by default for authenticated Backstage users (`RFC-201`), while remaining toggleable/configurable via operator `app-config.yaml` (`3.6.PL-11`). Authored via `defineWorkflow()` (`RFC-001`, `DefinitionManifest` `irVersion: 1` per `ADR-018`), executed on Temporal (`RFC-200`), streamed via `.addStreamingStep()` (`ADR-017`, `RFC-006`), enforcing `(tenantId, principalId)` anti-IDOR (`RFC-201`) and `PermissionsService` checks on all Catalog/TechDocs/Run lookups, scrubbing all inputs/outputs via `RedactionEngine` (`ADR-008` / `RFC-004`), and metering spend under `RFC-005`. Ambiguity is asked, not guessed: when a request cannot be grounded in a permitted read capability, the workflow uses `ask_questions` (`CF-14`, `3.3.PL-13`) or hands off via the follow-up chip — it never escalates its own authority.

### `ModelExecutor` Outbound Egress Redaction Gate
<!-- Source: incoming/CODING_STANDARDS.md (Section H.2) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 / CF-02 / OWN-03 are resolved. This gate is the model-egress adapter of the shared `RedactionEngine` (owned by subsystem 07), implemented as Vercel AI SDK `wrapLanguageModel` middleware (`transformParams` / `wrapStream`) scanning assembled `CoreMessage[]` before provider dispatch. V1 is irreversible-only (`STRICT_REDACT`); reversible tokenization is deferred by DF-10.

* **Pre-Dispatch `RedactionPolicy` Enforcement:** `ModelExecutor` must pass every outbound prompt, message history array, and tool-output payload through the active `RedactionPolicy` (key and value regex sweep) *immediately before* invoking the underlying Vercel AI SDK provider adapter, guaranteeing raw secrets, PII, or PHI never reach external model APIs.

### Unified Governance Across All Auxiliary Inference Paths, Classification-Safe Fallback & Reopened-Context Isolation (normative, `3.1.PL-06`, `3.3.PL-02`, `ADR-008`, `3.3.PL-05`, `RFC-201`, `RFC-501`)

> **Normative — no ungoverned auxiliary inference side-channels:** every non-primary inference path — title/summary generation, retrieval-query rewriting (`05`), context compaction (`03`), embeddings and reranking (`05`), safety/guardrail classifiers, sub-agent delegations, evaluation judges, and follow-up suggestion generation — MUST route through the central `ModelExecutor` egress, the `ModelRegistry` policy filter (`3.3.PL-02`, `ADR-008`), the `RedactionEngine` (`3.3.PL-05`), authorization (`RFC-201` / `capability_or_model:invoke`), budget (`3.3.PL-03` / `RFC-005`), and `RunStore` audit (`RFC-501`) pipeline **before each** external call. Interactive model presets and UI filter toggles are never the sole egress enforcement point. Utility models may use distinct approved parameters or credentials, but every auxiliary call must satisfy the run's highest active data classification plus `regulated` ZDR and region constraints; if no eligible destination satisfies those constraints the call is blocked (`NO_ELIGIBLE_MODEL`-family typed denial), never dispatched to a lower-classification destination.

* **Degradation semantics (optional vs. required):** a required execution step (context compaction, embeddings, reranking, safety/guardrail checks, sub-agent delegation) with no policy-eligible model or without caller `RFC-201` authorization fails closed with `NO_ELIGIBLE_MODEL` (or the corresponding typed authorization denial) — never an ungoverned fallback. An optional utility task (title/summary generation, follow-up suggestions, query-rewrite enrichment) with no eligible model or without authorization degrades visibly: a deterministic fallback (e.g. deterministic local title such as truncated first user turn) is used, the primary turn is not failed, and an explicit `omittedAuxiliaryTasks[]` record (task kind, attempted destination, reason code, visible notice) is persisted in `RunStore` (`RFC-501`) and surfaced in the Run Inspector (`3.6.PL-05`, see `06`) — never leaking prompt content to an ineligible provider to preserve convenience. Optional background tasks are **independently toggleable and token-bounded** through typed `3.6.PL-11` configuration (per-task enable/disable switches and per-task token/spend bounds) — disabling a task is a configuration choice, never a metadata leak, and a disabled task never dispatches.
* **Anti-upgrade failover (no silent flagship upgrade):** when a configured `utility_fast` or `embedding` task model is unavailable, denied, or has no policy-eligible destination, the runtime MUST **neither** fall back to an unapproved or lower-classification-ceiling model **nor** silently upgrade to a more expensive `primary_reasoning` flagship model unless such an upgrade is explicitly permitted by tenant policy for that task — otherwise the optional task degrades cleanly (`omittedAuxiliaryTasks[]`, deterministic fallback, primary turn unaffected) or the required step fails closed (`NO_ELIGIBLE_MODEL`). Any explicitly permitted upgrade records the resolved destination and reason in `RunStore` provenance (`RFC-501`).
* **Classification-safe failover (no arbitrary global default):** during `ModelRegistry` failover (`3.1.PL-06`, `3.3.PL-02`), only explicitly policy-approved, capability-compatible, region/ZDR-compliant (and, where required, evaluated) fallback candidates are resolved, and — for auxiliary `utility_fast` / `embedding` work — only candidates at or below the configured task tier unless an upgrade is explicitly permitted above. The runtime never falls back arbitrarily to a global default model, an unapproved provider, or a destination whose classification ceiling sits below the active run context.
* **Reopened-context isolation:** `strictPinning: true` is honored wherever configured. When reopening an existing conversation or resuming a run whose original model became unavailable, existing conversation history and restricted tool outputs MUST NOT be silently replayed to a different provider whose destination policy or classification ceiling is lower than the existing context — the attempt fails closed with `CONTEXT_CLASSIFICATION_MISMATCH` (or `NO_ELIGIBLE_MODEL` when no eligible destination exists for the full context). Any fallback destination, blocked run, or omitted auxiliary work (`omittedAuxiliaryTasks[]`) is recorded in `RunStore` (`RFC-501`) and surfaced in Backstage (`3.6.PL-05`, see `06`); interactive user confirmation cannot override organizational `mandatoryPolicy`.

### Scoped Repair Dispatch Inputs (P2)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P2 - Bounded outer loop and honest stop reasons) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): scoped repair dispatch (actionable failure diagnostics only, never full transcripts) and zero self-declared convergence are normative launch scope per RFC-007 §2.6.

* **Actionable Failure Context Only:** On repair iterations, the inner agent workflow must receive only the goal contract and actionable failure diagnostics from the latest predicate observation—preventing context bloat from prior failed turns.
* **Zero Self-Declared Convergence:** The reasoning runtime must return candidate artifacts and diagnostic notes to the outer controller, never a self-certified `converged` status.

### Operational Action Events Over Raw Chain-of-Thought Exposure (P8)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P8 - Live supervision and durable intervention points) -->

* **Auditable Milestones, Not Private Model Reasoning:** Live progress events emitted during inference must report structured operational facts (phase transitions, tools invoked, arguments/results post-redaction, verification verdicts, and clarification questions)—never streaming raw private model reasoning/chain-of-thought text as a substitute for an auditable action log.

### Context Window Reconstruction from Compaction Checkpoints (P15)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P15 - Long-session context compaction and restoration) -->

* **Checkpoint-Driven Prompt Assembly on Resume:** When resuming a long-running session whose raw message transcript exceeds the model's context budget, assemble the inference prompt from the latest versioned session compaction checkpoint plus explicitly fetched authorized source records/artifacts rather than resending the entire raw conversation history.

### Abstract Model Tiers & Turn-Level Tool Interception
<!-- Source: incoming/TEMPORAL_BRIDGE.md -->

* **Semantic Model Tiers (`fast` | `smart` | `premium`):** Allow agent definitions to declare abstract capability tiers (`fast`, `smart`, `premium`) resolved dynamically at runtime to concrete configured `modelRef` providers rather than hardcoding vendor model IDs inside workflow code.
* **Intercept Tool Calls Before Execution:** Configure single-turn inference steps (`maxSteps: 1`) when running inside governed workflows so proposed `toolCalls` are returned to the orchestrator for RBAC, provider allow-list, and human-approval checks prior to invoking tool executors.

### Strip `context`-Provenance Fields from LLM-Exposed Tool Schemas
<!-- Source: incoming/TOOLS_EXPLANATIONS.md (Section 1.5) -->

* **Hide Gateway-Injected Slots from Model Tool Signatures:** When projecting registered tools into Vercel AI SDK tool definitions for the LLM, omit or lock parameters marked with `context` provenance so the model only generates `model` and `constrained` fields, reducing token overhead and hardening against indirect prompt injection.

### Multi-Layered Tool-Loop Detection, Stall Reflection & Post-Compaction Guards

<!-- Source: incoming/WRITING_AN_AGENT.md (Section 1: Cascading Errors and Infinite Loops) -->

Hard step limits and static timeouts alone cannot prevent an agent from mutating arguments slightly or repeating failing calls across context compactions. The reasoning runtime enforces layered loop and stall controls tracked in durable workflow state:

1. **Rolling Tool-Call Ring Buffer (`historySize: 30`):**
   - Normalize and hash every tool invocation into `(toolName, argsHash)` before execution and hash its output into `resultHash` afterward (stripping volatile fields such as timestamps, request IDs, and nonces).
   - **Specialized Detectors:**
     - `genericRepeat`: Tracks repeated `(toolName, argsHash)` calls without state progress; injects a reflection warning at `10` calls and trips a hard block at `20`.
     - `knownPollNoProgress`: Detects polling tools whose `resultHash` remains unchanged across consecutive polls.
     - `pingPong`: Detects strictly alternating `A -> B -> A -> B` two-signature cycles at the tail of the buffer.
     - `unknownToolThreshold` (`10`): Counts hallucinated/unregistered tool names and hard-blocks further attempts after 10 misses.
     - **Identical-Error Guard:** Immediately blocks exact `(tool, args, error)` triples after `3` consecutive identical failures.
     - **Global Circuit Breaker (`30`):** Terminates the run if total non-progressing loop signals reach 30.
2. **Post-Compaction Repeat Guard:**
   - Because context summarization can erase an agent's memory of prior failed attempts, arm a post-compaction guard that immediately aborts the run if the agent repeats a pre-compaction `(tool, args, result)` triple.
3. **Semantic-Stall Reflection & Pre-Compaction Memory Flush:**
   - **Warning-First Reflection:** On a `warning` threshold or identical-error trigger, inject a structured system/tool observation instructing the model to stop repeating the failing call and adopt a materially different strategy before escalating to hard termination.
   - **Semantic-Stall Threshold:** Enforce a wall-clock + step stall ceiling (minimum 5 minutes and `3x` the warning threshold without forward state change).
   - **Pre-Compaction Flush:** Before compacting history near the context window limit, execute a silent reflection step that persists durable discoveries to **Mem0** (never local disk files) so critical facts survive history summarization.
4. **Constructive Policy Denial Feedback:**
   - When a pre-execution hook or RBAC check denies a tool call, return the denial as a structured, non-fatal tool observation so the model can replan rather than crashing the workflow.

### Step-Level Telemetry Hooks & Context Snapshot Emission
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 2: Opaque Failure Points) -->

`ModelExecutor` instruments every Vercel AI SDK generation and tool-execution cycle through unified OpenTelemetry hooks (`experimental_telemetry`) bridged to Langfuse:

- **Span Granularity:** Emit distinct child spans for context assembly (Mem0 + RAG retrieval), LLM inference (`thinking` + `toolCall` emission), and each `toolResult` execution, recording prompt/completion token counts, latency (`duration_ms`), and model ID.
- **Pre-Egress Scrubbing:** Wrap telemetry span attributes and input/output recorders in the platform egress redaction pipeline so raw secrets or unmasked sensitive fields never enter trace payloads.
- **Retrieval & Context Window Auditing:** Emit a context-window diff span on every turn detailing retrieved catalog/memory items and any compaction events, enabling deterministic replay and root-cause attribution across prompt, retrieval, or tool layers.

### Indirect Prompt Injection Containment: Dual-LLM Quarantine & Boundary Sanitization
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 4: Prompt Injection) -->

Because Backstage agents ingest developer- and third-party-authored artifacts (`catalog-info.yaml` annotations, TechDocs Markdown, GitHub issues/PRs, Jira tickets, pod logs, stack traces), prompt injection is treated as an architectural containment problem rather than a prompt-only guardrail:

1. **Quarantined "Reader" Sub-Agents (Dual-LLM Pattern):**
   - Never grant a single agent turn both **untrusted external read access** (arbitrary URLs, issues, raw container logs) and **privileged write capabilities** (Scaffolder, Kubernetes mutations, secret operations).
   - Delegate ingestion of untrusted external text to a locked-down, tool-free **Extractor / Reader** model turn that parses content strictly into a validated **Zod JSON schema** before passing only structured fields to the primary **Planner** agent.
2. **Pre-Wrap Input Stripping & Randomized Cryptographic Delimiters:**
   - Before injecting external artifacts into the prompt stream, strip invisible Unicode characters (zero-width spaces, bidirectional overrides) and HTML comments (`<!-- ... -->`).
   - Wrap sanitized external payloads inside **per-turn cryptographically randomized XML boundary tags** (e.g., `<external_data_9f8a2b1c source="github:issue">...</external_data_9f8a2b1c>`) with a system directive treating tag contents strictly as passive data—preventing attackers from forging closing tags inside hostile documents.
3. **Assistant Output Exfiltration Sanitization:**
   - Scrub model text outputs before persistence or SSE streaming to strip external Markdown image tags (`![...](https://...)`) and non-allowlisted URLs that could be abused as query-string data-exfiltration beacons.

### Latency & Token Cost Optimization: Model Tiering, Prompt Caching & Deterministic Bypasses
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 5: Latency and Token Costs) -->

Multi-step IDP agents incur most of their latency and token cost from oversized tool payloads and redundant LLM calls rather than planning alone. `ModelExecutor` enforces four structural optimizations:

1. **Role-Based Model Tiering & Ordered Fallback Chains:**
   - Assign explicit model profiles per execution role rather than routing every step to a frontier model:
     - **Frontier Reasoning Tier:** Primary multi-step planning, complex synthesis, and recovery turns.
     - **Fast / Low-Cost Tier:** Quarantined "Reader/Extractor" schema parsing, classification, pre-compaction summarization, and Mem0 fact extraction.
   - Configure ordered provider fallback chains per tier inside `ModelExecutor` to absorb transient rate limits (`429`) or regional outages automatically.
2. **Static-Prefix Prompt Layout for Provider Prompt Caching:**
   - Assemble prompts in strict immutability order so provider prompt caches (Anthropic, OpenAI, Vertex AI) hit across multi-step turns:
     1. **Immutable Prefix:** System instructions, domain rules, entity schemas, and deterministically sorted tool definitions (zero dynamic timestamps or nonces in this block).
     2. **Dynamic Suffix:** Retrieved Mem0/RAG context, current conversation history, and latest tool observations.
3. **Context Compaction & Stale Tool-Result Pruning:**
   - Track cumulative token usage against configurable high-water marks; prune superseded intermediate tool results and trigger summary compaction (after the pre-compaction Mem0 reflection flush) to prevent quadratic token growth.
4. **Deterministic Bypass Over Small LLMs:**
   - Never invoke an LLM for deterministic data transformations, JSON filtering, or structured lookups. Execute TypeScript transforms, JSONPath projections, or native Backstage Catalog REST filters (`filter=kind=Component,spec.owner=...`) directly in code.

### Progressive Skill Disclosure, Cache-Safe Hydration & Sub-Agent Encapsulation
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 9: On-Demand Skill Loading) -->

`ModelExecutor` avoids injecting dozens of SOPs and JSON tool schemas upfront by using a two-stage progressive disclosure lifecycle:

1. **Session-Snapshotted Compact Skill Index:**
   - At workflow start, the runtime snapshots the caller's eligible skills (sorted deterministically by `skillId`) into a compact `<available_skills>` registry containing only `skillId`, one-line `summary`, and `applicableEntityKinds`.
   - This snapshot is persisted in Temporal workflow state (preserving deterministic replay) and placed inside the **immutable system prompt prefix** so provider prompt caches remain warm across turns.
2. **Just-In-Time `activate_skill(skillId)` Hydration:**
   - When a task matches an indexed skill, the model invokes `activate_skill(skillId)` (never raw local file-read tools).
   - The runtime appends the skill's full Markdown SOP to the **dynamic conversation suffix** (avoiding mid-session cache invalidation) and dynamically activates that skill's scoped JSON tool schemas for subsequent turns in the run.
3. **Sub-Agent Skill Encapsulation:**
   - Heavy multi-step diagnostic skills (`executionMode: 'subagent'`, e.g., multi-step Kubernetes crash-loop triage) run inside an isolated sub-agent turn with its own bounded context window, returning only a validated structured summary to the primary orchestrator.

### Hot Working Memory Pruning (`experimental_prepareStep`) & Pre-Compaction Flush
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 10: Cross-Session Memory Hygiene) -->

`ModelExecutor` actively bounds active context growth on every iteration of the Vercel AI SDK reasoning loop:

- **Step-Level Pruning (`experimental_prepareStep`):** Before each model invocation, `prepareStep` compacts or replaces superseded verbose tool outputs from earlier steps with concise summaries and `ArtifactSink` references, preventing quadratic token growth.
- **Pre-Compaction Memory Flush Hook:** Before compacting history or triggering Temporal `Continue-As-New`, `ModelExecutor` runs a silent reflection pass to emit structured, Zod-validated candidate facts. Every flush candidate is routed explicitly through `RedactionEngine` (`3.3.PL-05`), the mandatory provenance tagging (`USER_EXPLICIT` / `AGENT_SYNTHESIZED_INTERNAL` / `UNTRUSTED_EXTERNAL_DATA`), and `quarantined` / `provisional` staging per `RFC-501 §2.8` (`O13`), subject to workflow taint write-gates. Per `O12`, flush candidates are held as `provisional` until post-task stabilization/evaluation and never promoted mid-task as hypotheses into durable memory; per `O22`, a flush candidate never becomes a standing preference without explicit user intent.

### Tool-Output Secret & Entropy Scrubbing Middleware
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 12: Secret Isolation) -->

Even when outbound API credentials are isolated in a Token Broker, an agent reading repository files, Kubernetes `ConfigMap` manifests, or stack traces can encounter accidental plaintext secrets:

- **Pre-Context Redaction Gate:** Wrap every tool execution return path with a deterministic secret scanner combining curated regex patterns (AWS keys, GitHub PATs, JWTs, private keys, connection strings) and high-entropy token detection (Gitleaks rules).
- **Mask Before Context & Telemetry Ingestion:** Replace matched secrets with `[REDACTED:<ruleId>]` *before* the `toolResult` enters Vercel AI SDK's `messages` history or emits to OpenTelemetry/Langfuse, preventing prompt injections from reading or exfiltrating accidental secrets found in workspace data.

### Isolated Supervisor / Guardrail Auto-Reviewer (`generateObject`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 13: Approval Fatigue vs. Autonomy) -->

For Tier 2 (`WRITE_LOW`) actions in untainted runs, `ModelExecutor` invokes a fast, isolated Supervisor model pass via Vercel AI SDK `generateObject` constrained by a strict Zod verdict schema (`{ decision: 'APPROVE' | 'ESCALATE_HUMAN' | 'DENY', reason: string, riskFlags: string[] }`):

- **Context Quarantine for the Judge:** Feed the Supervisor **only** the verified user intent, the proposed capability name, the normalized arguments / `dryRun` diff, and deterministic policy rules. Strip all raw untrusted external text (web pages, issue bodies, pod logs) from the Supervisor's prompt so indirect prompt injections cannot manipulate the judge's verdict.
- **Fail-Closed Escalation:** Any `ESCALATE_HUMAN` verdict, schema parse failure, or timeout automatically promotes the action to a Tier 3 human HITL gate.

### Single-Step `ModelExecutor` Contract (`maxSteps: 1`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 14: Crash Recovery and State Durability) -->

`ModelExecutor` operates strictly as a **stateless, single-turn reasoning step (`maxSteps: 1`)** invoked by Temporal's `llmStepActivity`:

- **No Internal Multi-Step Tool Loops:** `ModelExecutor` does not execute autonomous multi-step `while` loops in worker memory. It accepts the compacted message history and active tool schemas for the current turn, emits either `toolCalls` or final `text` (plus token usage and telemetry), and returns control to Temporal so every tool invocation is durably checkpointed.

### Two-Stage Triage-to-Frontier Model Escalation
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 15: Idle Token Burn) -->

When a deterministic gatekeeper detects a potential anomaly (such as a non-zero CI exit code or Kubernetes crash-loop alert), `ModelExecutor` avoids defaulting immediately to frontier reasoning models:

- **Stage 1 — Fast Structured Triage (`generateObject`):** Route the projected anomaly payload first to a low-cost, low-latency triage model constrained by a strict Zod classification schema (`{ category: 'KNOWN_FLAKE' | 'TRANSIENT_INFRA' | 'ACTIONABLE_INCIDENT', confidence: number, summary: string }`).
- **Stage 2 — Frontier Reasoning Escalation:** Invoke the frontier planning/reasoning model only when Stage 1 confirms a genuine, novel incident or multi-step remediation task with confidence above threshold; suppress or log known transient flakes deterministically.

### Schema-Guided Web Extraction & Browser Snapshot Sanitization
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 17: UI Drift and DOM Bloat) -->

To prevent dense enterprise UIs from causing context rot or indirect prompt injections in the primary reasoning loop:

- **Zod-Constrained Schema Extraction (`extract`):** When pulling structured state from a webpage or dashboard table, run a quarantined fast Reader/Extractor model pass constrained by a strict **Zod** schema so only validated target fields enter the primary Planner's conversation history.
- **Tainting, Secret Redaction & Randomized Boundary Delimiters:** Every browser snapshot automatically marks the workflow run `tainted = true`, passes through the regex + entropy secret redactor (masking any visible credentials/tokens on screen before LLM or OpenTelemetry ingestion), and is wrapped in per-turn cryptographically randomized XML boundary tags (`<external_data_<randomHex> source="browser:snapshot">`).

### Model Endpoint Cooldown Rotation & Structured Replanning Observations
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 18: API Rate Limits and Partial Failures) -->

`ModelExecutor` insulates the reasoning loop from transient LLM provider throttling and mid-chain tool failures:

- **Endpoint Cooldown & Ordered Failover (OWN-10 resolved):** When an LLM provider returns `429` or `5xx`, `ModelExecutor` places that provider/key profile into a timed cooldown in Redis (honoring `Retry-After` headers) and fails over immediately to the next configured endpoint in the role's ordered fallback chain. **Normalizing into the canonical `PlatformError` envelope (Subsystem 07 owns the taxonomy; `07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`):** burst `429` throttling maps to `{ code: 'RATE_LIMITED', disposition: 'retryable_backoff', httpStatus: 429, retryAfterMs }` (retries never count against the logical failure budget nor trigger saga compensation per `RFC-400`); hard quota/billing exhaustion (`402`) maps to `{ code: 'QUOTA_EXCEEDED', disposition: 'non_retryable', httpStatus: 402 }` and short-circuits failover — retrying a depleted allocation never clears it ([RFC-005](../../rfc/RFC-005-budgets-and-finops-accounting.md)).
- **Structured Partial-Failure Observations:** When a non-retryable tool error or Saga rollback occurs, `ModelExecutor` injects a clean, structured error observation containing the `completedMutations[]` ledger so the model can select an alternative path or explain the exact partial state accurately without hallucinating success.

### Minimal Auto-Injection & Agent-Driven Historical Pull Tools
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 20: Retrieval Noise) -->

To prevent past incident logs from polluting routine scaffolding or catalog-lookup turns:

- **Targeted Startup Auto-Injection:** At turn start, auto-inject only high-confidence, caller-scoped `user_explicit` preferences (formatting, IaC dialect, verbosity) within a tight token cap.
- **On-Demand Pull Capabilities (`search_service_history`, `read_techdocs_slice`):** Expose historical incident memories and TechDocs sections as explicit agent tools so `ModelExecutor` pulls deep troubleshooting history only when the active task requires historical diagnostics.

### Sub-Agent Clean Context Windows, Anti-Sprawl Policy & Structured Output Contracts
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 22: Sub-Agent Delegation and Context Isolation) -->

`ModelExecutor` prevents context rot and "sub-agent sprawl" by enforcing strict delegation boundaries:

- **Single-Loop Anti-Sprawl Heuristic:** Keep simple sequential 1–3 step workflows inside the primary reasoning loop via progressive skill loading. Delegate to a sub-agent only when a task ingests `> 10,000` tokens of raw artifacts (multi-file diffs, pod logs, TechDocs trees), requires parallel fan-out, or needs an isolated read-only tool profile.
- **Clean Context Initialization:** Sub-agents boot with a clean system prompt containing only the delegated task brief and scoped tool definitions—omitting parent chat clutter and general user preferences.
- **Mandatory Zod Return Schema (`generateObject`):** Sub-agents never return unstructured walls of prose to the parent loop. The final step of every sub-agent serializes findings through a strict **Zod** schema (e.g., `{ rootCause, confidence, affectedEntities, recommendedAction }`) so the parent receives compact, deterministic facts.

### Reasoning Trace Governance & Progressive Step Streaming
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 23: Streaming and Latency Perception) -->

- **Scrubbed Delta Streaming:** `ModelExecutor` emits token deltas and step milestones through the pre-egress redaction filter as they are generated rather than buffering until full turn completion.
- **Chain-of-Thought (`thinking`) Exposure Controls:** Raw extended reasoning blocks are excluded from Slack/Teams egress entirely and collapsed by default in the Backstage UI (or suppressed in regulated HIPAA/FINRA workspaces where internal reasoning traces are restricted to `AuditLogSink`).

### Ambiguity Containment: Read-First Grounding, Confidence Gate & `ask_questions` — CF-14 resolved

> **Governing decision (CF-14 resolved):** Standardized on **`ask_questions`** as the canonical built-in clarification tool name (supporting `1..N` structured questions with typed options or free-text in a single turn over `RFC-002` §2.3 `suspend` envelopes and `RFC-006` `AgentStreamPart` UI events); `ask_clarification` retired as a duplicate naming artifact. See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) §2.3 and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md).
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 24: Ambiguity and Over-Eagerness) -->

To prevent over-eager agents from guessing production targets, wrong templates, or incorrect owners before launching expensive multi-step runs:

1. **Deterministic Read-First Context Grounding:**
   - Before prompting the user, ground the turn with active Backstage UI route context (`currentEntityRef`, `namespace`, `kind`), the caller's owned entities (`spec.owner`), and top `user_explicit` Mem0 preferences so the agent never asks lazy questions Backstage already answers.
   - When multiple candidate entities or templates exist, execute a fast, read-only RBAC-filtered Catalog lookup first and present **2–4 concrete options** rather than open-ended prompts.
2. **Intent-Confidence & Blast-Radius Routing Gate:**
   - **High Confidence + `READ`:** Execute immediately without prompting.
   - **Medium Confidence + `READ`:** Execute the most likely read query and surface a one-click pivot suggestion (e.g., *"Showing staging logs—switch to production?"*).
   - **Low Confidence OR Any Mutating Action (`WRITE_LOW` / `WRITE_HIGH`):** Require explicit confirmation of critical parameters (target environment, repository, owner group) via `ask_questions` before invoking mutating tools or sub-agents.
3. **First-Class `ask_questions` Tool Contract (CF-14 resolved):**
   - Expose a typed `ask_questions` tool validated by **Zod** supporting `1..N` structured questions with typed options or free-text in a single turn (`{ questions: Array<{ id: string, prompt: string, options?: Array<{ id: string, label: string, description?: string }>, blockingReason: string, allowFreeText?: boolean }> }`) that yields control deterministically to Temporal via `RFC-002` §2.3 `suspend` envelopes and `RFC-006` `AgentStreamPart` UI events.
   - **Bounded batch & answer validation (normative, additive):** resolution validates every submitted answer key against the active pending question record's IDs and rejects unknown question IDs; `skip`, partial responses (only across optional questions), and `TIMED_OUT_AWAITING_INPUT` expiry surface typed `skipped` / `expired` status fields in the tool result — never silent empty strings. Free-text answers (`allowFreeText`) are never silently coerced into validated enum parameters or standing preferences (standing-preference writes remain deferred under `DF-25`: zero silent writes in V1).

### Model-Agnostic Failover Router, Redis Circuit Breakers & Transcript Normalization
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 25: Model Lock-In and Fallback Routing) -->

> **Governing decision (ADR-014 / RFC-002):** CF-03 is resolved **against** distributed three-state breakers (Option E2 rejected): the "Fast Redis Circuit Breaker" below is superseded by per-worker local cooldowns behind the `CooldownRegistry` port (Option E1). L0 in-call failover may redirect across compliance-eligible candidates but must never sleep-retry the same target in-process (Option B1); a cooling dependency is `retry_after`, not terminal (Q4). The term "circuit breaker" is dropped from platform contracts for dependency health (budget/loop guards are unaffected).

To keep workflows resilient during single-vendor outages without corrupting multi-step conversation state or violating compliance boundaries, `ModelExecutor` wraps Vercel AI SDK's provider registry (`createProviderRegistry`) with a policy-aware failover router:

1. **Capability-Matched Logical Model Tiers:**
   - Workflows bind to logical capability tiers (`reasoning-tier`, `balanced-tier`, `fast-triage-tier`) rather than hardcoded vendor IDs. Every fallback entry within a tier is verified to support strict structured outputs (`generateObject` + Zod) and parallel tool calling.
2. **Two-Stage Failover & Redis Sliding-Window Circuit Breakers:**
   - **Intra-Provider Profile Rotation First:** Rotate across configured enterprise endpoints/keys within the primary provider first (with timed exponential cooldowns on `429` / quota errors) to preserve provider prompt-cache warmth.
   - **Fast Redis Circuit Breaker:** Track provider error rates over a 30-second sliding window in Redis; if `5xx`/`429` failures exceed `50%`, trip the circuit to `OPEN` and route immediately to the next compliant fallback model without waiting through slow exponential backoffs.
   - **Context-Overflow Distinction:** Provider `400` prompt-too-long / `context_length_exceeded` errors route to bounded in-process context shrink/truncation passes on the active model (03 §Deterministic Emergency Truncation) — without mutating `compaction_summary` CAS mid-turn (see §Manual & Automatic Context Compaction) and without tripping provider health circuits or switching models; if irreducible, fail terminal as `CONTEXT_LIMIT_IRREDUCIBLE`.
3. **Cross-Provider Transcript Sanitizer Middleware:**
   - Whenever a turn executes on a different provider than earlier steps in the Temporal history, sanitize `messages` deterministically before inference: strip vendor-specific `thinking` / `thoughtSignature` metadata blocks, normalize system/developer role mappings, and rewrite `toolCallId` values to portable `<= 40`-char alphanumeric identifiers. Stripped `thinking` / `thoughtSignature` blocks MUST NEVER be promoted to Mem0 or persisted into `AuditLogSink`.

### Cross-Provider Handoff & Explicit Omission Transparency

* **Provider-Neutral Canonical History — No Identical Raw Context Promise:** `SessionStore` (`RFC-501`) persists canonical, provider-neutral turn/tool history; the runtime must never promise identical raw context across different providers. Provider-signed reasoning blocks, tool-call envelopes, context window limits, modality support, and redaction rules can differ between providers, so handoff is a normalized reconstruction, not a byte-identical replay of another provider's prompt.
* **Safe Normalization / Compaction on Incompatible Handoff:** When switching to a model with incompatible reasoning history, smaller `maxContextTokens` (triggering `RFC-501` compaction), or missing modality support (e.g., `supportsVision: false` when image `ArtifactRef`s exist), `ModelExecutor` normalizes/compacts safely: strip or summarize provider-signed reasoning blocks, normalize tool-call envelopes, compact to the new `maxContextTokens`, and drop or placeholder unsupported modality payloads. If required attachments cannot be represented by the target model, block selection (fail closed before `ModelExecutor`) rather than silently proceeding.
* **Explicit User-Visible Omission Notice:** Every such handoff emits an explicit user-visible `AgentStreamPart` notice (`RFC-006`) listing any omitted/compacted elements (`omissions[]` — which turns, reasoning blocks, tool envelopes, images, or attachments were dropped/compacted and why), so the user sees what did not carry over. Already-completed steps stay pinned to their original `resolvedModelId` for replay determinism; only the next `ModelExecutor` Activity uses the new model.
* **Per-Response Resolved Provenance (runtime side):** Each `ModelExecutor` turn records what actually executed — `resolvedModelId`, `resolvedProviderId`, `resolvedEffortLevel` (with `requestedEffortLevel` and `effortSupportStatus`, per Effort-Tier Governance above), `modelTier`, effective parameters, `attachmentArtifactRefs[]` (with versions/digests), `permittedToolIds[]`, `contextCompactionVersion`, and `omissions[]` (as permitted by `ADR-008`) — onto the `SessionStore` turn and the `RunStore` turn record (`RFC-501`), so UI provenance (06) and trace correlation always match the model/provider that actually ran.

### Structured Urgency Classification & Digest Correlation Summarization
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 28: Notification Fatigue and False Alarms) -->

- **Mandatory Pre-Notification `generateObject` Triage:** Proactive reasoning runs must emit a strict **Zod**-validated urgency classification (`{ tier: 'SILENT' | 'DIGEST' | 'ACTIONABLE' | 'CRITICAL', fingerprintKey: string, summary: string, recommendedAction?: string }`) before invoking any notification capability; `SILENT` verdicts short-circuit immediately without calling outbound notification tools.
- **Batch Digest Synthesis:** When the Temporal Aggregator Workflow flushes a multi-alert batch window, `ModelExecutor` runs a single structured summarization pass to group correlated service failures by root cause rather than emitting N separate messages.

### Multi-Party `NO_REPLY` Conversational Yielding
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 29: Multi-Party and Group Chat Etiquette) -->

- **Silent `NO_REPLY` / `skip_response` Turn Termination:** Inside active `SHARED_CHANNEL` threads, if the triage or primary model determines that participants are conversing directly with each other (`@alice what do you think?`) and no agent action is warranted, `ModelExecutor` emits a `NO_REPLY` sentinel so Temporal terminates the turn silently without posting an intrusive message.

### Zero-Mental-Date-Math Policy: Temporal Anchors & Deterministic Date Utilities
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 30: Time, Timezone, and Recurrence Math) -->

LLMs must never compute relative dates, Daylight Saving Time (DST) transitions, or cron recurrence epochs via mental reasoning:

1. **Dynamic-Suffix Temporal Anchor (Cache-Safe):**
   - Inject the exact `utcNow` ISO-8601 timestamp, `dayOfWeek`, and resolved caller IANA timezone (e.g., `America/New_York`, defaulting to `UTC` in `SHARED_CHANNEL` sessions) in the **dynamic per-turn suffix** via `experimental_prepareStep`—keeping the static system/tool prefix immutable for provider prompt caching.
2. **Deterministic `resolve_datetime` & `parse_schedule` Tools:**
   - Expose zero-LLM TypeScript utility tools backed by **`luxon`** and **`cron-parser` / `rrule`** that convert relative expressions (*"next Monday at 9am"*, *"last 48 hours"*, *"every weekday at 8:30am"*) into validated ISO-8601 offset timestamps, Unix epochs, normalized 5-field cron strings, and human-readable echoes.
3. **Strict Zod Offset & IANA Schema Enforcement:**
   - All time-bound capability schemas enforce `z.string().datetime({ offset: true })` and valid IANA timezones (`Intl.supportedValuesOf('timeZone')`). Naive timestamps without offsets or ambiguous abbreviations (`EST`/`PST`) fail validation immediately and instruct the model to invoke `resolve_datetime`.

### Evidence-Backed Completion Gate & Anti-Sycophancy Rules
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 31: Sycophancy and Hallucinated Completion) -->

- **Deterministic `verificationArtifacts` Cross-Check:** Terminal completion (`report_completion` / `generateObject`) requires structured `verificationArtifacts` (live URLs, commit SHAs, `entityRef`s, diff checksums). `ModelExecutor` cross-checks every cited artifact against the run's `VERIFIED` `toolResult` ledger—rejecting completion claims that cite unverified or hallucinated identifiers.
- **Anti-Sycophancy Behavioral Directive:** System instructions mandate pushing back directly on `[SYSTEM FACT CONFLICT]` findings and flawed technical premises rather than offering empty agreement.

### Cooperative `AbortSignal` Streaming & Steering Message Injection
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 35: Interrupting an Active Run Safely) -->

- **Immediate Upstream Stream Termination:** `ModelExecutor` forwards the Temporal Activity's `cancellationSignal` directly into Vercel AI SDK (`generateText({ abortSignal })` / `streamText({ abortSignal })`), halting token generation and billing immediately upon user abort.
- **Step-Boundary Steering & Valid Transcript Invariants:** Buffered `steerSignal` messages are appended as user turns before the next `ModelExecutor` step, and `ModelExecutor` validates that every `assistant` tool-call turn has matching `toolResult` entries (including synthetic `CANCELLED_BY_USER` markers) prior to provider serialization.

### Hybrid `local-private` Model Tier Routing
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 38: Local vs. Cloud Capability Routing) -->

> **Permanently out of scope (`OOS-08`):** The following workstation model tier design is retained only as historical exploration. It creates no launch or post-launch requirement; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10) prohibits routing workflow model calls to end-user developer machines.

- **Workstation GPU / Ollama Tier (`local-private`):** When a developer's Local Companion CLI advertises a local inference endpoint (e.g., Ollama) and tenant policy permits, `ModelRegistry` exposes a `local-private` tier for analyzing sensitive uncommitted local diffs on-device, falling back to compliant enterprise cloud endpoints (`Bedrock`, `Vertex AI`, `Azure OpenAI`) when offline.

### Commitment, Legal & Negotiation Policy Guardrail
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 43: Liability and Impersonation Boundaries) -->

- **Forbidden Commitment Classifier:** Pair tool-level domain restrictions with a deterministic guardrail check that blocks the model from issuing contractual commitments, SLA guarantees, financial approvals, or security attestations—immediately yielding control to the human session owner whenever vendor negotiation or legal representation intent is detected.

### Quarantined Attachment Extraction & Mandatory Taint Promotion
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 44: Malicious File & Media Payloads) -->

- **Dual-LLM Attachment Quarantine:** Never pass raw extracted document text or re-encoded images directly to a Planner turn holding `WRITE` capabilities. Route sanitized attachment outputs first through a tool-free **Reader / Extractor** turn (`generateObject` + Zod schema), wrap the structured summary in per-turn randomized XML delimiters (`<external_data_<randomHex> source="attachment:...">`), and mark the active workflow `tainted = true` so any subsequent state mutation requires Tier 3 human HITL approval.
- **Attachment ≠ full contents (completeness provenance):** Attaching a file does not mean its full contents were supplied to `ModelExecutor`. For every attachment consumed by a turn, record in `RunStore` turn provenance (`05 §Per-Response Resolved Provenance`): `artifactRef`, `version` / `contentHash`, `processingPath` (`inline_text` | `large_output_topk_chunks` | `pdf_text_extract` | `vision_image`), and `completeness` (`complete` | `partial` with explicit `omissions[]`, e.g. `truncated_at_bytes`, `unavailable_pages`, `ocr_unavailable_or_failed`, `model_vision_unsupported`). The composer lifecycle `uploading` → `scanning_and_extracting` → `ready` | `partial` | `failed` (06) is the pre-`ModelExecutor` counterpart of this record: a turn may only consume attachments in `ready`/`partial` state, never in-flight `scanning_and_extracting` scans.
- **Fail-closed full-evidence rule (`requireCompleteExtraction: true`):** when a workflow/step declares full evidence is required (`requireCompleteExtraction: true`), a `partial` extraction MUST NOT satisfy that requirement — the runtime fails closed or asks the user for confirmation via `ask_questions` (`CF-14`, `3.3.PL-13`). Silent downgrade to partial evidence is prohibited.
- **Provider egress & vision capability gate:** before sending original images or extracted document text to `ModelExecutor`, verify `ModelRegistry` `supportsVision: true` for the resolved model and provider egress / `dataClass: 'regulated'` policy (`3.3.UR-04.2`, `ADR-008` / `RFC-004`) for the resolved endpoint; block unredactable image egress to non-approved endpoints under `regulated` policy. Non-vision models receiving image attachments are rejected or explicitly disclosed (`model_vision_unsupported` in `omissions[]`), never silently dropped (see `05 §Cross-Provider Handoff & Explicit Omission Transparency`).
- **Cross-turn reauthorization:** re-verify caller `(tenantId, principalId)` and `PermissionsService` authorization (`RFC-201` / `RFC-400`) on every `ArtifactRef` (and derivative chunks) at turn submission, queued follow-up dequeue (P7), and subsequent retrieval/replay before `ModelExecutor` consumes them; a revoked `ArtifactRef` fails the turn closed without leaking content.

### Voice-Optimized Concise Output Mode
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 46: Voice, Audio, and Real-Time Interruption) -->
<!-- Resolved SD-05 (2026-12-04): see docs/requirements/RELEASE-SCOPE.md `3.3.UR-03`, ADR-016, and RFC-008. With `voiceMode: true`, the model emits a concise `spokenSummary` in `AgentStreamPart` (RFC-006) alongside full visual/structured output; `useVoiceSession()` bridges it client-side. -->

- **Spoken vs. Visual Dual-Channel Formatting:** When `channelSurface === 'voice'`, `ModelExecutor` constrains spoken text responses to **1–3 concise, natural sentences** (omitting Markdown tables, raw stack traces, and 40-character commit hashes) while emitting structured visual cards out-of-band to the Backstage UI / Slack stream.

### Model-Generation Migration Governance & Model-Family Prompt Compiler
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 47: Prompt and Skill Decay Across Model Generations) -->

Model upgrades frequently cause newer reasoning generations to over-interpret legacy negative constraints (`CRITICAL: DO NOT...`) or verbose CoT scaffolding tuned for older models. `ModelExecutor` decouples domain instructions from model-generation quirks:

1. **Banned Floating `*-latest` Model Aliases:**
   - Production `ModelRegistry` routes must map logical tiers (`reasoning-tier`, `balanced-tier`, `fast-triage-tier`) strictly to **pinned, immutable model snapshot IDs** or pinned cloud deployment IDs (Bedrock, Azure OpenAI, Vertex AI)—never floating `*-latest` aliases.
2. **Model-Family Prompt Compiler:**
   - Keep `SKILL.md` runbooks free of vendor-specific formatting hacks. A runtime **Prompt Compiler** wraps clean domain instructions according to the resolved model family's capability profile:
     - *Native Reasoning Models (o-series / extended thinking):* Strip manual step-by-step CoT templates and rely on concise goal + constraint framing.
     - *Standard / Fast-Triage Models:* Inject structured step decomposition and strict schema guidance.
3. **Session-Pinned `modelGenerationProfile`:**
   - Pin the resolved `modelGenerationProfile` at workflow start so multi-day suspended runs complete using the prompt/model generation they started with.

### Mandatory Blast-Radius Grounding Before Infrastructure Actions
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 49: Backstage Catalog Graph & Entity-Context Grounding ("The IDP World Model")) -->

- **Pre-Mutation Topology Hydration:** Whenever a workflow targets a Backstage Catalog entity for incident triage or any state-mutating action (`WRITE_LOW` / `WRITE_HIGH`), the runtime grounds the turn with `get_entity_neighborhood` first so the Planner accounts for upstream dependencies, downstream consumers, and `spec.lifecycle` constraints (e.g., recognizing that restarting `Resource:db-orders` impacts three downstream `Component` services) before proposing actions.

### Catalog-Annotation-Driven Sovereign & ZDR Model Routing
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 50: Multi-Tenant Data Residency & Enterprise AI Governance (Zero Data Retention / Sovereign Routing)) -->

`ModelRegistry` resolves target LLM, embedding, and reranker endpoints dynamically from Backstage Software Catalog governance annotations (`compliance.company.io/data-classification`, `compliance.company.io/residency`, `compliance.company.io/frameworks` such as `HIPAA`, `FINRA`, `PCI-DSS`, `EU-GDPR`, `FedRAMP`):

- **Highest-Watermark Policy Computation:** When a workflow interacts with multiple entities (e.g., via `get_entity_neighborhood`), compute the strictest union across all touched `System`, `Domain`, and `Component` annotations (`restricted` > `confidential` > `internal`, plus mandatory regional pinning such as `eu-central-1`).
- **ZDR & Regional Endpoint Filtering:** Restrict `restricted` or regulated entities exclusively to Zero-Data-Retention (ZDR) contracted regional enterprise endpoints (e.g., EU AWS Bedrock, EU Google Vertex AI, Azure OpenAI sovereign regions) or VPC-hosted vLLM instances.
- **Fail-Closed Outage Behavior:** If no compliant, healthy endpoint exists in the required region/ZDR tier during a provider outage, fail closed with `ComplianceRoutingUnavailableError`—never failing over across sovereign borders or to non-ZDR endpoints.

### Programmatic Three-Layer Prompt Builder & Cache-Boundary Architecture
<!-- Source: incoming/OPENCLAW_PROMPT_BUILDER.md (Sections: The Three-Layer Assembly Pipeline, Prompt Modes, Workspace File Injection, TypeScript Modules in Prompt Builder) -->

Rather than maintaining brittle monolithic prompt strings, `ModelExecutor` compiles system prompts programmatically through a deterministic three-layer pipeline:

1. **Three-Layer Assembly Pipeline:**
   - **Layer 1 — Runtime Context Adapter (Temporal Activity Fact Gathering):** Collects live, RBAC-filtered turn inputs outside the renderer—granted tool descriptors, active sandbox boundaries, channel surface capabilities (`backstage-ui` | `slack` | `teams` | `voice` | `cli`), `visibilityScope` (`DIRECT_PRIVATE` | `SHARED_CHANNEL`), active Backstage entity context, and retrieved Mem0/Catalog snippets.
   - **Layer 2 — Configuration Facade (`buildConfiguredAgentSystemPrompt`):** Applies agent- and tenant-resolved settings (persona/operating manual spec, `delegationMode`, voice conciseness rules, compliance classification tags, and `promptMode`).
   - **Layer 3 — Pure Deterministic Renderer (`buildAgentSystemPrompt`):** A side-effect-free pure function (zero filesystem I/O, network calls, or wall-clock reads) that composes modular section builders (`string[]` producers) into the final prompt structure.
2. **Three-Tier Prompt Verbosity Modes (`full` | `minimal` | `none`):**
   - **`full`:** Primary interactive user sessions; includes all applicable safety, execution bias, care, tooling, skill index, memory recall, delegation, channel presentation, and agent persona/project context sections.
   - **`minimal`:** Background sub-agents (`promptMode: 'minimal'`) and automated trigger runs; strips persona/style files, personal memory recall, channel formatting, and silent-reply rules—retaining only Core Identity, Safety, Care, Tooling, Skills (if supplied), Sandbox, and Delegated Task Context.
   - **`none`:** Ultra-lightweight single-step utility classifiers (`generateObject` triage/extractors); retains only the base identity and schema contract.
3. **Cache-Boundary Partitioning & Bounded Context Injection:**
   - **Above the Prompt Cache Boundary (Immutable Prefix):** Core Identity, Safety invariants, Execution Bias & Care rules, Agent Operating Manual/Persona, and deterministically sorted Tool/Skill declarations—kept byte-identical across turns to maximize Anthropic/OpenAI/Vertex prompt cache hits.
   - **Below the Prompt Cache Boundary (Dynamic Turn Suffix):** Volatile per-turn facts (`utcNow`, caller IANA timezone, active sub-agent/sandbox status, `SHARED_CHANNEL` vs. `DIRECT_PRIVATE` rules, and retrieved Mem0/Catalog context) delivered in a typed dynamic runtime-context carrier so day rollovers or dynamic context refreshes never invalidate cached prefixes.
   - **Hard Injection Ceilings & Prompt Composition Report:** Cap individual injected context documents at `20,000` characters and total injected context at `60,000` characters (emitting an explicit truncation notice when clipped), and generate a structured per-run prompt report tracking section token/character overhead.
4. **Runtime-Enforced Security Over Prose Refusals:**
   - Prompt modules never instruct the model to pre-refuse available tools or invent configuration remedies; `CapabilityGateway` RBAC, sandboxing, and HITL gates enforce risk deterministically at execution time, while the **Care** module instructs the model to explain blocks factually with verified recovery paths. On a `PermissionsService` / `CapabilityGateway` block, the prompt additionally instructs the model not to propose shell/exec or alternate-tool workarounds, and to surface only `PolicyEvaluator`-verified recovery pathways.

### Vercel AI SDK Primitive Mapping & Capability Matrix
<!-- Source: incoming/TOOLS_VERCEL_AI_SDK.md (Sections: Capabilities of Supported Models, The Standard tools Object) -->

`ModelExecutor` standardizes on four core Vercel AI SDK (`ai`) primitives while decoupling LLM inference from durable tool execution:

- **Primitive Mapping:**
  - **`generateText` / `streamText` (`maxSteps: 1`):** Used for single-turn reasoning and progressive token/tool-call delta streaming (`text-delta`, `tool-call-streaming-start`, `tool-call-delta`) into the run's Redis Stream for real-time UI progress rendering.
  - **`generateObject` / `streamObject`:** Used for strict Zod-enforced structured outputs across Tier 2 Supervisor auto-reviewers, Stage 1 triage classifiers, Quarantined Reader extractors, and terminal `report_completion` / urgency verdicts—eliminating fragile JSON string parsing.
- **Schema-Only `tool()` Registration (Zero Inline `execute` in `llmStepActivity`):**
  - Inside `llmStepActivity`, `CapabilityDescriptor` definitions compile to schema-only Vercel AI SDK `tool({ description, parameters })` entries **without** inline `execute` functions. `ModelExecutor` returns the validated `toolCalls` array to Temporal so every tool invocation runs as an isolated, durable `toolExecutionActivity` through `CapabilityGateway`.
- **Registry Capability Verification:**
  - `ModelRegistry` validates that every endpoint registered in `reasoning-tier`, `balanced-tier`, and `fast-triage-tier` supports native structured outputs (`generateObject`) and tool calling before admission.

### Prompt-Cache-Safe Mem0 Injection, Turn Sanitization & Three-Stage Failover
<!-- Source: incoming/PI_AGENT.md (Sections: Agent Loop, Step 2: Affects of Mem0, Step 3: Auth Profile Rotation & Failover) -->

Adapting the runtime mechanics of `pi-agent-core` and `@mem0/pi-agent-plugin` into our stateless Vercel AI SDK + Temporal execution loop establishes four invariants:

1. **Prompt-Cache-Safe Pre-Turn Memory Injection (`searchThreshold >= 0.3`):**
   - Never mutate the static system prompt prefix to inject per-turn Mem0 recall results (which invalidates provider prompt caches). Instead, insert retrieved memories scoring `>= 0.3`—wrapped in per-turn randomized `<external_data_... projectionVersion="..." sourceId="..." sourceRevision="...">` boundary delimiters—as a synthetic context message immediately preceding the current user turn. Every injected untrusted/recalled context wrapper (`<external_data_...>`, Mem0 memory blocks, tool-output projections, and `<untrusted_source ...>`; see `05 §Per-Source Context Mode`) carries the same explicit `projectionVersion` (the integer schema version of the projection that produced the wrapper), recorded in `RunStore` turn provenance so downstream consumers and replay diagnostics can verify which projection schema version was injected.
2. **Turn-Ordering Sanitization & Internal Thinking Stripping:**
   - Before invoking `ModelExecutor`, normalize message history to enforce strict alternating user/assistant turn pairing and matched `toolCallId` -> `toolResult` sequences required by Anthropic and Gemini APIs.
   - Strip internal `<thinking>` / reasoning blocks in the stream subscriber before forwarding `text-delta` events to end-user chat surfaces (while preserving sanitized reasoning telemetry in OTel/Langfuse).
3. **Three-Stage LLM Failover (Compliance- & Pin-Aware):**
   - **Stage 0 (Bounded Same-Endpoint Recovery):** Retry transient network/rate blips on the active endpoint with jitter.
   - **Stage 1 (Same-Provider Endpoint / Credential Pool Rotation):** Rotate across healthy regional endpoints/profiles for the same provider via KMS/Broker runtime key injection, placing failing profiles in exponential-backoff cooldown.
   - **Stage 2 (Cross-Provider Fallback):** Step to the next compliant model tier only after primary provider profiles are exhausted—**unless** `strictModelPin` is enabled for the session or no ZDR/residency-compliant fallback exists (fail closed).

### Stateful Markdown-Aware Tag Stripping & Surface-Adaptive Delta Coalescing
<!-- Source: incoming/PI_AGENT.md (Section: Step 5 (Stream Reply): Events, Tag Stripping & Delta Chunking) -->

Because reasoning and open-weight models often emit inline `<think>...</think>` or `<final>...</final>` tags inside normal token deltas—and chat platforms rate-limit message edits—the egress stream subscriber processes `ModelExecutor` events through a two-stage pipeline:

1. **Markdown-Aware Stateful Block-Tag Stripper:**
   - Maintain a stateful streaming parser across incoming `text-delta` chunks that tracks open fenced code blocks (`````) and inline backticks.
   - Suppress `<think>...</think>` internal monologue (and buffer until `<final>` when `enforceFinalTag` is active) **only outside Markdown code regions**, preserving literal `<think>` tags inside code examples verbatim.
2. **Surface-Adaptive Structural & Temporal Delta Coalescing:**
   - **Backstage Web Drawer (SSE):** Forward sanitized `text-delta`, `tool-call-start`, and `tool-call-result` events immediately via Redis Streams (`idleMs: 0`) for low-latency rendering.
   - **Rate-Limited Chat Surfaces (Slack / Microsoft Teams):** Route deltas through a **fence-safe structural chunker** (splitting on paragraph boundaries `\n\n` while tracking open Markdown code fences so code blocks are never torn across messages) paired with a **temporal coalescer** (`minChars`, `maxChars`, `idleMs`) to balance perceived responsiveness against API rate limits.

### Hierarchical Model Resolution, Cross-Provider Context Handoff & Cluster Cooldowns
<!-- Source: incoming/PI_AGENT.md (Section: Model Selection and Failover) -->

Adapting the `pi-ai` + `runWithModelFallback` design onto the Vercel AI SDK establishes four deterministic routing and resilience rules:

1. **Hierarchical Model Resolution (Compliance-Filtered):**
   - Resolve the active model per turn using strict precedence:
     1. **Explicit Session Model Pin** (`strictModelPin: true`—disables automatic fallback unless cleared by the user).
     2. **Workflow Step / Sub-Agent Tier Override** (e.g., `fast-triage-tier` for classifiers/readers, `reasoning-tier` for complex planning).
     3. **Primary Default + Ordered Fallback Chain**, pre-filtered against the run's highest-watermark Backstage Catalog compliance requirements (`residency`, `zdrApproved`, `frameworks`).
2. **Cross-Provider Context Handoff Normalization (`transformMessages`):**
   - When failing over mid-conversation across model families (e.g., Anthropic Claude -> OpenAI GPT -> Google Gemini), normalize the message transcript before dispatch—stripping provider-specific thinking signatures or converting reasoning blocks into plain context text so fallback APIs never reject historical turns with schema `400` errors. Stripped thinking signatures / reasoning blocks MUST NEVER be promoted to Mem0 or persisted into `AuditLogSink`.
3. **Error Taxonomy (`FailoverError` vs. Compaction vs. Abort) — OWN-10 resolved:** All arms normalize into the canonical `PlatformError` envelope owned by Subsystem 07 (`07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`); `FailoverError` is the legacy name for the retryable arm.
   - **Failover-Eligible (`FailoverError` → `PlatformError { code: 'RATE_LIMITED' | 'UPSTREAM_UNAVAILABLE', disposition: 'retryable_backoff' }`):** `429` rate limits (throttling — retry with backoff per `RFC-002`; never counts against the logical failure budget nor triggers saga compensation per `RFC-400`), `500/503/529` provider overload, network timeouts, `401/403` credential errors, and `402` quota exhaustion. **Quota vs. throttling (normative):** `402`/hard quota exhaustion is **not** failover-eligible — it maps to `{ code: 'QUOTA_EXCEEDED', disposition: 'non_retryable', httpStatus: 402 }` and short-circuits failover (retrying a depleted allocation never clears it; `RFC-005`); `401/403` credential errors map to `disposition: 'reauth_required'` (durable pause + verified re-consent, never blind retry).
   - **Context-Window Overflow (`400` Prompt Too Long):** Do **not** switch models; run bounded in-process context shrink/truncation passes on the active model (without mutating `compaction_summary` CAS mid-turn, without tripping a provider cooldown); if irreducible, fail terminal as `CONTEXT_LIMIT_IRREDUCIBLE` (see `RFC-002 §2.3`).
   - **Caller Cancellation (`AbortError`):** Abort immediately without failover.
4. **Cluster-Shared Redis Profile Cooldowns (`Profiles × Models`):**
   - Track endpoint/profile health in Redis (never local pod files like `auth-profiles.json`) so all worker replicas share cooldown state: rotate across healthy endpoints within the primary provider first (`1m -> 5m -> 25m -> 1h` exponential backoff on `429`/`5xx`; `5h -> 24h` disablement on `401/402/403`), advancing to the next compliant fallback model only when all primary endpoints are in cooldown.

### Progressive `<available_skills>` Disclosure & 70/20 Head/Tail Context Truncation
<!-- Source: incoming/PI_AGENT.md (Section: System Prompt Construction) -->

- **Progressive Skill Disclosure (`<available_skills>` XML Index):**
  - Rather than dumping every `SKILL.md` runbook into the system prompt upfront, `buildAgentSystemPrompt` injects a compact `<available_skills>` XML index listing only `{ skillId, name, description }` for RBAC-eligible skills.
  - When a task matches a skill, the model invokes the schema-validated `load_skill({ skillId })` capability to hydrate the SHA-256 pinned `SKILL.md` instructions on demand—never exposing pod filesystem paths or raw `read` tool access.
- **70% Head / 20% Tail Truncation Split:**
  - When an individual injected context artifact exceeds the `20,000`-character cap, trim it using a **70% head / 20% tail split** with an explicit `[... TRUNCATED: omitted N chars ...]` marker in the middle so both opening headers/invariants and closing summaries/schemas remain intact within the `60,000`-character total budget.
  - **Mandatory-skill exclusion (normative, additive; P1):** the head/tail truncation split applies only to optional/retrieved context artifacts. Mandatory/`always-apply` skill instructions and required companion files (`references/*`, `scripts/*`) MUST NEVER be truncated with this split or evicted out of prompt context mid-run; if they exceed the available prompt budget, the step MUST fail closed as `blocked_missing_required` rather than presenting a truncated skill as complete.

### Provider Wire-Format Normalization for `toolResult` Payloads
<!-- Source: incoming/PI_AGENT.md (Section: Why OpenClaw Also Normalizes Return Payloads) -->

- **Cross-Provider `toolResult` Wire Hygiene:** Before dispatching conversation history to Anthropic, OpenAI, or Google Gemini, `ModelExecutor` verifies that every `toolResult` message has a non-empty content block, a provider-valid `toolCallId` format, and only allowlisted media MIME types—preventing mid-run `400` API errors caused by empty or malformed tool responses.

### Vercel AI SDK `tool()` Contract: Omitted `execute` & `toModelOutput` Separation
<!-- Source: incoming/PI_AGENT.md (Section: Vercel AI SDK Tool Handling) -->

- **Deliberate Omission of `execute` in `llmStepActivity`:** Compile eligible `CapabilityDescriptor` entries into Vercel AI SDK `tool({ description, inputSchema })` definitions **with `execute` omitted** (and without `ToolLoopAgent` multi-step in-process loops). Calling `generateText` / `streamText` halts immediately after emitting structured `toolCalls`, returning control to the Temporal Workflow so every invocation undergoes RBAC, HITL approval, and durable `toolExecutionActivity` execution. **Provenance boundary (normative, additive; P2):** results of that server-side execution are `GATEWAY_VERIFIED_RECEIPT` records — the only trust tier admissible as post-condition or `3.3.PL-09` completion evidence. Any caller-supplied tool output is `UNTRUSTED_CLIENT_RESULT`: it MUST NEVER satisfy mutating post-conditions, `Stop Hook` gates, or completion evidence, and any permitted caller-executed handoff binds to a persisted `(runId, attemptId, callId, principalId, expectedSchema, expiresAt)` record (duplicate/mismatched/expired/post-revocation submissions rejected) and passes `RedactionEngine` / classification policy before entering history or the LLM loop (see `04 §Predicate Verifiers for Stop Hooks`).
- **Model vs. UI Output Projection (`toModelOutput` / `llmContent` vs. `uiDetails`):** When reconstructing `tool` messages for subsequent LLM turns, pass only the bounded, DLP-scrubbed `llmContent` summary (`toModelOutput`), while streaming rich structured `uiDetails` directly to the Backstage UI drawer via Redis Streams without inflating prompt token counts.

### Temporal-Driven Step Hooks (`prepareStep` / `onStepFinish`) & Deterministic `repairToolCall`
<!-- Source: incoming/PI_AGENT.md (Sections: How the Multi-Step Execution Loop Works, Lifecycle Hooks & Dynamic Loop Control, Error Handling & Repair, How Vercel AI SDK Compares to Pi for a Backstage Plugin) -->

To combine Vercel AI SDK's React-friendly streaming primitives with Temporal's multi-day crash resilience, the Temporal Workflow owns the outer step loop while each `llmStepActivity` executes a single `streamText` turn (`stopWhen: stepCountIs(1)`):

1. **Temporal-Orchestrated `prepareStep` & `onStepFinish` Semantics:**
   - **Pre-Step (`prepareStep`):** Before each `llmStepActivity`, the workflow resolves the step's active model tier, prunes/compacts message history to budget, and filters `activeTools` (progressive capability disclosure).
   - **Post-Step (`onStepFinish`):** Upon step completion, record reported prompt/completion token usage and the recorded Money `estimatedCost` in `RunStore` (enforcing FinOps budget circuit breakers) and append the assistant/tool entries to the directed-tree `SessionStore`.
2. **Deterministic `repairToolCall` (Zero Unbudgeted Secondary LLM Calls):**
   - Intercept malformed tool-call JSON prior to Zod validation using a **pure deterministic repair pass** (stripping Markdown ```json fences, fixing trailing commas, and coercing stringified primitives). This repair is strictly bounded to syntactic JSON normalization and MUST NEVER invent, default, or mutate semantic arguments on `effect: 'write'` or approval-gated capabilities. Never invoke an unbudgeted secondary LLM inside `repairToolCall`; if deterministic repair fails, return a sanitized `ValidationError` `toolResult` (capped at `<= 2` retries per turn).
3. **Durable `needsApproval` Projection:**
   - Rather than holding an in-memory HTTP connection open via SDK-local `needsApproval`, `CapabilityGateway` routes `WRITE_HIGH` tool calls through Temporal's durable HITL pause (`AWAITING_APPROVAL`) and emits a typed `tool-approval-request` UI stream event so the Backstage React drawer renders interactive approval cards across page reloads and pod restarts.

### Single-Runtime Standardization: Vercel AI SDK (`ai`) Without `pi-ai` Duplication
<!-- Source: incoming/PI_AGENT.md (Sections: Does Vercel AI SDK Accept TypeBox?, Vercel AI SDK vs. Pi: Full Footprint Comparison & Overlap, Would it make sense to use the two together?) -->

- **Unified Backend LLM SDK (`ai` + `@ai-sdk/*`):** Standardize exclusively on the Vercel AI SDK (`ai` and modular `@ai-sdk/*` provider packages) inside Temporal `llmStepActivity` workers—avoiding duplicate `pi-ai` abstractions while leveraging built-in `embed`, `Output.object()` structured generation, `jsonSchema()` projection support, and native `experimental_telemetry` OpenTelemetry spans.
- **Ported Behavioral Invariants:** Preserve Pi/OpenClaw's highest-value mechanics inside our Temporal + PostgreSQL + Redis orchestration layer (`steering` vs. `followUp` signals, directed-tree `SessionStore`, prompt-cache-safe Mem0 injection, `<available_skills>` progressive disclosure, and fence-aware delta coalescing) without introducing dual `Model` or `Message` hierarchies.

### Per-Turn Deterministic Prompt Reassembly (`MemoryManager`)
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: How to evolve RAG into a memory system, Why basic RAG stops short of stateful AI) -->

- **Structured Prompt Reassembly Over Unbounded Transcript Accumulation:** On every turn, `MemoryManager` reconstructs a bounded prompt context from typed sources—injecting exact-matched Policy & Preference rules, top-$k$ Fact/Episodic slices, and a compacted recent-turn window—preventing token inflation and "lost-in-the-middle" degradation across multi-day conversations.

### Turn Context Assembly & Token-Budgeted Slot Allocation
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md -->

Before invoking the `ModelExecutor` on each reasoning turn, the Memory Manager assembles retrieved memory slices into the prompt context under a strict token budget:

* **Reserved Unconditional Slots (Loaded First):** Allocate fixed, guaranteed prompt budget for active tenant **Policies** and user **Preferences**. These are small, deterministic, and required for compliance and behavioral alignment on every turn.
* **Bounded Ranked Slots (Filled Until Budget Exhausted):** Populate remaining budget with score-ranked **Facts**, **Episodic** summaries, and **Recent Activity**, enforcing a per-item max-token cap and top-$k$ ceiling.
* **Recency Ordering:** Place recent turn context and active session activity last in the assembled prompt block (closest to the generation boundary) to maximize attention weight.
* **Drop-Over-Truncate Compaction:** When the token budget is exceeded, drop entire lowest-ranked/least-recent items (e.g., oldest episodes) rather than truncating records mid-payload, preserving structural integrity and provenance boundaries.

### Stateless Per-Turn Prompt Reassembly
<!-- Source: incoming/MEMORY_CHECKPOINTS_AND_RETRIEVAL_AUGMENTATION.md (Sections: How do you add memory to an AI agent) -->

The reasoning runtime must **not** monotonically accumulate raw conversation transcripts across turns:

* **Prompt as Reconstruction:** On every reasoning turn, the runtime reconstructs the context window cleanly from: (1) active tenant **Policies**, (2) user **Preferences**, (3) top-$k$ retrieved **Facts**, (4) relevant **Episodic** patterns, and (5) a bounded summary of recent session activity.
* **Constant-Bound Token Growth:** Raw transcripts remain stored as source material in `Trace` memory, while active prompt token consumption stays bounded and flat regardless of total session turn length.

### Model Tier Separation: Reasoning LLM vs. Mem0 Extraction LLM
<!-- Source: incoming/MEM0.md (Sections: What Mem0 Does with its Configured LLM) -->

The reasoning runtime decouples user-facing inference from background memory synthesis:

* **Primary Reasoning Model (`ModelExecutor`):** Uses high-capability frontier models (e.g., Claude 3.5/3.7 Sonnet, GPT-4o) inside Temporal activities to execute tool calls, enforce guardrails, and generate user-facing responses.
* **Background Extraction Model (Mem0's Internal Pipeline):** With self-hosted OSS, Mem0 uses the configured LLM and embedder; the managed Platform API runs its own provider stack. In either mode, extraction output is limited to memory candidates and is never streamed directly to end users. Platform-owned repair or reasoning calls continue through `ModelExecutor`.

### Pre-Inference Memory Context Injection & Guardrail Sequence
<!-- Source: incoming/MEM0.md (Sections: Architecture for Vercel AI SDK & Temporal) -->

When executing a streaming or synchronous reasoning turn via the Vercel AI SDK (`streamText` / `generateText`):

1. **Authenticated Scope Resolution:** Derive `tenantId` and `userId` from the verified Backstage execution context—never from untrusted client JSON payloads.
2. **Parallel Type-Aware Retrieval:** Fetch deterministic policies/preferences alongside scoped semantic facts/episodes, rather than relying on a single unfiltered vector search across all categories.
3. **Egress Guardrail Check:** Pass retrieved memory snippets through runtime safety filters before formatting them into the `ModelExecutor` system prompt.
4. **Provider Abstraction:** Invoke models through `ModelExecutor` (never direct provider SDK constructors like `openai('gpt-4o')` in route handlers) so egress redaction, fallback routing, and token telemetry apply uniformly.

### ModelExecutor Routing for Background Memory Repair
<!-- Source: incoming/MEM0.md (Sections: Implementing Platform Features in Open Source Version) -->

Background memory self-healing prompts must never instantiate provider SDKs (`new OpenAI(...)`) or read `process.env` API keys directly:

* **Unified Execution:** Repair activities invoke `ModelExecutor` with a low-temperature (`0.1`) structured schema output (`DELETE` vs. corrected canonical assertion) using a fast, cost-efficient model tier.
* **Egress & Safety Protection:** Routing repair inference through `ModelExecutor` ensures conversation context passed to the repair prompt undergoes standard egress PII/PHI redaction and emits token/cost telemetry.

### Vercel AI SDK Telemetry Hook (`experimental_telemetry`)
<!-- Source: incoming/LLM_OBSERVABILITY_WITH_LANGFUSE.md (Sections: How Langfuse Integrates with Your Stack) -->

Inside `llmStepActivity`, `ModelExecutor` wires `@langfuse/vercel-ai` into `generateText` / `streamText` via `experimental_telemetry`:

* **Automatic Generation Capture:** Captures model ID, resolved prompt version, input/output token counts, latency, finish reason, and emitted `toolCalls` as child spans under the Temporal root trace.
* **Mem0 Context Span Wrapping:** Memory retrieval (`MemoryManager` / Mem0 search) runs as a sibling or parent OpenTelemetry span alongside the LLM generation span so operators can audit which retrieved facts, preferences, and episodes influenced each model step.

### Real-Time Streaming Quota Enforcement & Rolling Redaction
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addStreamingStep(name, handler, options?)) -->

When `ModelExecutor` executes `ctx.ai.streamText` or `ctx.ai.streamObject`:

* **Mid-Stream Token Quota Enforcement:** Token counters increment on every streamed chunk against `.configureThrottling()` / tenant TPM budgets. If a generation loops or breaches its token ceiling mid-stream, `ModelExecutor` aborts the underlying `AbortController` immediately and raises `QuotaExhaustionException` for error-recovery routing.
* **Sliding-Window Egress Redaction:** Outbound stream chunks pass through a sliding-window PII/PHI/secret filter before emission so sensitive patterns split across consecutive token boundaries are masked before reaching the client stream.

### Rate-Card Token Metering & Mid-Stream Budget Cutoff in `ModelExecutor`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureFinOps(config)) -->

> **Governing decision (ADR-009 / RFC-005):** Metering is currency-aware `Money` math against the versioned `RateCard` (not "exact USD cost"); each ledger entry snapshots `rateCardVersion` and unit rates so historical spend never reprices retroactively. Mid-stream cutoff uses incremental estimates against reserved headroom and aborts via `AbortSignal`; overshoot from provider chunk granularity is settled honestly into the ledger.

* **Rate-Card Calculation:** After every `generateText`, `streamText`, or `generateObject` call, `ModelExecutor` multiplies reported `promptTokens` and `completionTokens` against the platform's centrally maintained model rate card to compute the recorded Money `estimatedCost`.
* **Mid-Stream Ceiling Enforcement:** During `.addStreamingStep()` calls, `ModelExecutor` tracks incremental output token cost against the workflow's remaining budget headroom and aborts generation via `AbortSignal` when the active call would breach `maxWorkflowBudget`. This bounds mid-stream overshoot but does not guarantee zero overshoot: provider chunk granularity can deliver one additional billed chunk before the abort lands, and any such overshoot is recorded honestly in the ledger as settled spend, never represented as zero.

### Reversible PII / PHI Tokenization Proxy in `ModelExecutor`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureCompliance(config)) -->

> **Deferred (`DF-10`; CF-02 resolved by ADR-008 / RFC-004):** This reversible tokenization design is **post-launch**. V1 redaction is irreversible-only (`STRICT_REDACT`) with zero restoration vaults or mapping tables. The `RedactionEngine` `mode` seam and structured placeholder grammar are preserved so this design can be revisited post-launch without rewriting boundary adapters. Deferral rationale: Temporal retry/worker-restart map loss vs. persisting a sensitive re-identification vault, SSE chunk-split placeholders, and LLM alteration of placeholders.

When `dataRedaction.enabled` is active on the workflow or tenant policy, `ModelExecutor` wraps every `generateText`, `streamText`, and `generateStructuredObject` call in a **local reversible tokenization proxy**:

1. **Pre-Egress Tokenization:** High-precision regex and local NER detectors replace matched entities (names, SSNs, MRNs, account/card numbers) with deterministic session-scoped placeholders (`[REDACTED_PHI_01]`, `[REDACTED_SSN_02]`) *before* any payload leaves the corporate network perimeter.
2. **Ephemeral Mapping Scope:** The placeholder-to-plaintext lookup table lives strictly inside ephemeral memory for that single `llmStepActivity` invocation and is zeroed out immediately upon activity exit—never written to Temporal history or Langfuse traces.
3. **Post-Inference Detokenization:** Once the external LLM returns its text or structured JSON response referencing the opaque tokens, `ModelExecutor` re-hydrates the original values inside the trusted worker boundary before returning the result to the step handler.

### Distributed TPM Token-Bucket Enforcement in `ModelExecutor`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureThrottling(config)) -->

* **Pre-Call Reservation & Post-Call Reconciliation:** Before dispatching an LLM request, `ModelExecutor` estimates prompt tokens and acquires capacity from the workflow/tenant `maxLLMTokensPerMinute` token bucket (pausing until window replenishment if exhausted), then reconciles actual `promptTokens + completionTokens` reported by the Vercel AI SDK upon completion.

### Voice Input Pipeline: Two-Step Transcription Before RAG & LLM Execution
<!-- Source: incoming/AUDIO_PROMPTS_AND_TRANSCRIPTION.md (Sections: Transcription with Models — The Standard Two-Step Pipeline, The Real-Time Alternative: Streaming Transcription, Summary of Architectural Trade-offs) -->
<!-- Resolved SD-05 (2026-12-04): see docs/requirements/RELEASE-SCOPE.md `3.3.UR-03`, ADR-016, and RFC-008. Voice input follows the two-step transcription-then-generation pipeline; transcription runs in the out-of-process Voice Worker, and finalized text enters the standard agent pipeline. -->

To allow engineers to speak to the platform without sacrificing prompt interception, RAG grounding, egress redaction, or auditability, voice inputs must use a **two-step transcription-then-generation pipeline** rather than single-step audio-to-text multimodal calls:

* **Step 1 — Dedicated Speech-to-Text (`transcribe` / `experimental_streamTranscribe`):**
  * **Batch / Turn-Complete Mode:** Convert completed speech turns into text using the Vercel AI SDK `transcribe()` API (`model: openai.transcription('whisper-1')` or gateway-routed equivalent) before entering the agent reasoning loop.
  * **Low-Latency Streaming Mode (AI SDK 7):** Stream audio chunks via `experimental_streamTranscribe` so partial transcripts materialize incrementally while the engineer speaks, allowing RAG retrieval and guardrails to trigger immediately upon utterance completion.
* **Step 2 — Intercept, Ground, Redact & Execute:**
  * Once converted to a standard text prompt (`userPromptText`), the runtime runs the standard deterministic pre-flight pipeline: egress/PII redaction, Mem0 + Backstage Catalog RAG retrieval, context compaction, and `ModelExecutor` (`generateText` / `streamText`).
  * Single-step multimodal audio-in/text-out is restricted to non-agentic, low-risk dictation tasks where dynamic RAG injection and prompt-level safety/compliance auditing are not required.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **No Direct Provider Instantiation or Filesystem Audio Reads in Runtime:** The incoming prototype calls `openai.transcription('whisper-1')` with `fs.readFileSync('./data/galileo.mp3')`. In production, transcription model routing must go through the governed `ModelExecutor` / AI Gateway provider registry (enforcing Zero Data Retention and BAA/compliance allowlists) and operate on in-memory bounded buffers or signed `ArtifactSink` streams—never local disk paths.
2. **Legacy `system` Option Renamed to `instructions`:** The prototype passes `system: ...` to `generateText()`. Per AI SDK 7 standards, use `instructions` for system-level behavioral framing and keep retrieved RAG documents isolated in structured context blocks rather than raw string interpolation.

### Pre-Wire Egress Filtering & Event Suppression Hooks
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Real-Time Telemetry & Egress Filters (EventBroker)) -->

* **Egress Transformation & Suppression:** Runtime telemetry and token/step deltas pass through an ordered egress pipeline prior to SSE streaming. Platform-level PII/PHI/credential scrubbers run first, followed by workflow-scoped transformer hooks that can redact domain fields or return `null` to suppress internal-only events from reaching the UI wire.

### Agent Loop Lifecycle Hooks, Pre-Compaction Memory Flush & Model Fallback Resilience
<!-- Source: incoming/OPENCLAW_LESSONS.md (Section: OpenClaw Lessons Worth Applying to a Backstage IDP Platform) -->

To support long-horizon, multi-day IDP workflows reliably without losing critical operational context or failing on transient LLM throttling, the reasoning runtime incorporates three architectural patterns adapted from OpenClaw:

* **Pre-Compaction Memory Flush Hooks:**
  * Before context window compaction compresses or truncates an active transcript, the runtime executes a deterministic/structured **pre-compaction extraction hook** that flushes durable operational facts—incident timelines, provisioned resource IDs, catalog entity refs, and human approval decisions—into persistent storage (Mem0 / `CheckpointStore`) so critical state survives multi-day compression cycles.
* **Explicit Reasoning Lifecycle Hooks Outside the Core Runner:**
  * The runtime exposes typed, ordered extension hooks around the Vercel AI SDK execution loop rather than hard-coding cross-cutting concerns inside the core runner:
    * `before_model_resolve` — Applies dynamic model routing, compliance allowlist filtering, and budget tier selection.
    * `before_prompt_build` — Injects Backstage Catalog entity context, Mem0 memories, and executes mandatory pre-egress PII/PHI redaction.
    * `before_tool_call` / `after_tool_call` — Enforces `CapabilityGateway` policy checks, argument/result scrubbing, and structured audit emission.
    * `agent_end` — Flushes final telemetry spans, FinOps accounting records, and post-run memory consolidation.
* **Auth Profile Rotation & Governed Model Fallbacks (`ModelExecutor`):**
  * Inside the Temporal LLM activity layer, `ModelExecutor` catches provider rate-limit (`429`), transient `5xx`, and credential exhaustion errors to rotate across configured auth profiles or fail over to approved secondary models automatically.
  * **Compliance Reconciliation:** Automatic model fallbacks must remain strictly constrained to the tenant's **approved compliance model allowlist** (e.g., never failing over from a HIPAA BAA / Zero-Data-Retention endpoint to a non-compliant consumer endpoint).

### Declarative, Priority-Budgeted Prompt Compilation (`@vscode/prompt-tsx` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 1: Declarative, Priority-Budgeted Prompt Rendering (@vscode/prompt-tsx)) -->

Rather than concatenating raw strings or static Markdown files, the agent reasoning runtime compiles prompts through a **declarative, priority-budgeted layout tree** modeled on VS Code Copilot Chat's `@vscode/prompt-tsx` architecture:

* **Token-Aware Prompt Flexbox (`priority`, `flexGrow`, `flexReserve`):**
  * Every prompt segment—system instructions, compliance guardrails, active tool schemas, Backstage Catalog entity metadata, retrieved Mem0 facts, conversation history, and raw tool outputs—is modeled as a weighted node in a prompt tree with explicit `priority` rank and token allocation budgets (`flexGrow` / `flexReserve`).
  * At render time, the compiler measures token counts against the resolved target model's context window (minus reserved output/reasoning tokens) and deterministically prunes or truncates lowest-priority nodes first.
  * **Deterministic eviction & `requireCompleteEvidence` fail-closed:** Eviction prunes lowest-priority historical tool-output projections and distant RAG chunks first while protecting pinned system instructions, the active user turn, and high-priority Backstage Catalog entity metadata—subject to `requireCompleteEvidence: true` fail-closed rules (`RFC-500` Protected Payload Classes): when complete evidence is mandated, the compiler MUST NOT silently drop required evidence to fit the window; it fails closed (typed `PlatformError` / `ask_questions`) instead. Active working-set entity metadata (entities in `workingSet` / `stateSlots[resourceKey]` currently under active triage, edit, or staged change) ranks above cleared one-off exploration reads in the priority-budgeted eviction order (`05 §Tiered Context Eviction Order` Tier 2 above Tier 4); cleared exploration payloads remain recoverable via `ArtifactRef` and obey the same `requireCompleteEvidence: true` fail-closed rules.

* **IDP Operational Log Protection:**
  * Verbose operational artifacts (e.g., Kubernetes pod logs, Terraform plan diffs, stack traces) are assigned lower retention priority and bounded token caps so a single noisy tool response never overflows the model context window or evicts invariant system guardrails, user instructions, or core Backstage Catalog entity metadata (`catalog-info.yaml` ownership, lifecycle, and dependency graph).

### Dynamic Tool Schema Hydration via `prepareStep`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 2: Embedding-Guided Virtual Tool Clustering) -->

* **Token-Lean Toolset Binding:** Rather than binding 80+ flat tool definitions on every `generateText` / `streamText` call, the reasoning runtime binds only pre-activated capability clusters plus lightweight virtual group stubs at turn start, using Vercel AI SDK 7's `prepareStep` hook to expand additional virtual tool groups on demand when requested by the model.

### Model-Family-Specific Prompt Adaptation & Cache Breakpoint Alignment
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 3: Model-Family-Specific Prompt Adaptation) -->

Because the Backstage platform routes heterogeneous workloads across model tiers—for example, fast/low-cost models for routine Software Catalog lookups versus frontier reasoning models for multi-step infrastructure remediation—the declarative prompt compiler decouples logical prompt content from **provider/model-family rendering adapters** (modeled on VS Code Copilot Chat's `anthropicPrompts.tsx` vs. OpenAI-targeted prompt trees):

* **Model-Family Rendering Branches:**
  * **Anthropic (Claude) Adapter:** Renders context sections inside structured XML-delimited tags (e.g., ``, `<retrieved_memories>`, `<tool_output>`), attaches explicit grounding/anti-hallucination guardrails around retrieved files and entity specs, and places explicit Anthropic prompt-cache breakpoints (`cacheControl`) on stable system/catalog prefixes.
  * **OpenAI / Reasoning-Model Adapter:** Formats developer/system instructions (`instructions`), tool-use guidance, and top-level Vercel AI SDK 7 `reasoning` effort budgets (`low` | `medium` | `high`) tailored to OpenAI reasoning models without redundant XML wrappers that waste tokens or conflict with native reasoning tokens.
* **Post-Resolution Rendering (`before_model_resolve` -> `before_prompt_build`):**
  * Prompt rendering executes **after** `ModelExecutor` resolves the concrete target model (including any compliance-approved fallback model), ensuring structural formatting, tokenizer counting, and prompt-cache breakpoints always match the actual wire provider.

### Progressive Disclosure: Lazy Agent Skills (`SKILL.md`) & Entity-Scoped Instructions
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 4: Lazy "Agent Skills" & Glob-Scoped Instructions) -->

To avoid paying a high baseline token tax from eagerly injecting every organizational runbook and domain rule on every turn, the prompt compiler uses **progressive disclosure** modeled on VS Code Copilot Chat's `.instructions.md` (`applyTo` globs) and on-demand `SKILL.md` skills:

* **Lightweight Skill Stubs (`SKILL.md` Registry):**
  * Specialized procedural runbooks are registered in the prompt context initially as compact metadata stubs (`skillId`, `name`, `description`, `applicableEntityKinds`, `fileGlobs`).
  * Full procedural instructions are lazily hydrated into the prompt tree only when the workflow targets a matching Backstage entity (`Component`, `Resource`, `System`, `API`), operates on matching file paths/globs (e.g., `**/*.sql`, `terraform/**`), or explicitly activates the skill during reasoning.
* **Catalog-Annotation-Driven Skill Binding:**
  * Entity-specific operational runbooks are bound via Backstage Software Catalog annotations—such as standard `backstage.io/techdocs-ref` / `backstage.io/techdocs-entity` pointers or custom `agent.io/skills` annotations—and fetched lazily during `before_prompt_build` only when that entity is in the active workflow scope.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Treat Entity-Sourced `SKILL.md` & TechDocs as Untrusted Data (Prompt-Injection Boundary):** Because `catalog-info.yaml` annotations and repository `SKILL.md` files can be edited by arbitrary repo contributors, lazily loaded skills must **never** be concatenated into the privileged `instructions` (system) role. Render them inside delimited, lower-trust data blocks (``), enforce strict token/byte ceilings, and run prompt-injection/secret scanning before prompt assembly.
2. **RFC-003 admission gate before trusted instructions:** Lazily loaded entity-scoped instructions/runbooks (`applicableEntityKinds`, `backstage.io/techdocs-ref`, `agent.io/skills`) MUST pass `RFC-003` admission/digest verification (`contentSha256` + deterministic fixture validation) before acting as trusted skill instructions. Unvetted repository or entity-annotation runbooks MUST either be blocked or rendered strictly inside delimited `<untrusted_data>` reference blocks—never promoted to privileged `system` instructions or capability grants (`allowed-tools` enforcement remains at dispatch). **Per-step mandatory verification (normative, additive; P1):** in addition to admission/boot checks, before executing any step that depends on mandatory/`always-apply` skill instructions or on bundled companion files (`references/*`, `scripts/*`), the runtime re-verifies the admitted SHA-256 digest and completeness of those instructions and companion files for that step; if they are missing, denied, digest-mismatched, or exceed available prompt budget, the step MUST fail closed as `blocked_missing_required` rather than executing on partial skill content (see `RFC-003 §2.2`).

2. **Annotation Key Compliance:** Custom annotation keys (e.g., `agent.io/skills`) must strictly follow Backstage's DNS-prefixed metadata naming rules (`[a-z0-9.-]+/[a-zA-Z0-9._-]+`, max 63-char name segment).

### Structured, Schema-Enforced Context Compaction (`summarizer.ts` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 6: Structured, Intent-Focused Compaction (summarizer.ts)) -->

Rather than compressing long conversation transcripts into free-form prose summaries that drift or retain stale troubleshooting loops, the reasoning runtime combines **pre-compaction durable memory flushing** with **strictly typed, intent-focused working-state compaction** (modeled on VS Code Copilot Chat's `summarizer.ts`):

* **Two-Phase Compaction Sequence:**
  1. **Phase 1 — Pre-Compaction Memory Flush:** Extracts durable operational facts (provisioned resource IDs, incident timelines, verified entity refs, human approval outcomes) into persistent storage (Mem0 / `CheckpointStore`).
  2. **Phase 2 — Schema-Validated Working-State Summary (`generateObject` / `Output.object`):** Compresses the active transcript into a strict Zod-validated working-memory structure containing:
     * `USER_INTENT` — Core objective and target catalog entity/system scope.
     * `TASK_DESCRIPTION` — Active execution plan, constraints, and compliance tier.
     * `EXISTING` — Completed steps, verified discoveries, and confirmed current state.
     * `PENDING` — Remaining actions, open approval gates, and unresolved blockers.
     * `CODE_STATE` / `INFRA_STATE` — Modified files, PR/commit refs, Terraform/Kubernetes state deltas, or configuration diffs.
     * `RELEVANT_SNIPPETS` — Minimal, exact log lines, error codes, or identifiers required for upcoming steps.
* **Dead-End Pruning & Latest-Decision Precedence:**
  * The compaction prompt explicitly instructs the summarizer model to **discard superseded hypotheses, failed retry loops, and obsolete tool outputs**, prioritizing the most recent verified decisions so the agent does not re-enter resolved failure loops.
  * **Exact-invariant preservation & validation fail-closed:** The Zod-validated working-state summary MUST preserve exact `ArtifactRef` handles, entity/resource identifiers, and negations/constraints verbatim while discarding superseded troubleshooting dead ends—and if Zod schema validation fails, compaction fails closed, leaving prior session context unchanged (typed `PlatformError` / `AgentStreamPart` `run.error`, never a silent empty summary), matching §Safe Context Window Compaction above.


#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Treat Transcript Tool Outputs as Untrusted Input During Summarization:** Because raw tool outputs in the transcript may contain prompt-injection strings from external repositories or logs, run the compaction model with strict system framing (`instructions`) treating the transcript purely as passive data, and run PII/PHI/Secret redaction over the resulting structured summary before persisting to `SessionStore` or `CheckpointStore`.
2. **Preserve Audit & Approval Provenance References:** Compaction must never strip cryptographic approval token hashes, `runId`, or `AuditLogSink` event IDs from `EXISTING` / `PENDING` state.

### Noise-Filtering Distillation Subagents (`execution_subagent` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 7: Noise-Filtering Execution Subagents (execution_subagent)) -->

To prevent high-volume operational telemetry—such as multi-hundred-line Kubernetes pod logs, ArgoCD sync diffs, CI build traces, or Terraform plan outputs—from polluting the primary orchestrator's context window, noisy diagnostic capabilities are wrapped in **scoped distillation subagents** (modeled on VS Code Copilot Chat's `execution_subagent`):

* **Isolated Context Execution & Signal Distillation:**
  * Instead of returning raw multi-kilobyte API/CLI payloads directly into the parent agent's message history, the parent invokes a distillation capability (`k8s_log_investigator`, `terraform_plan_analyzer`, `argocd_sync_inspector`).
  * The distillation subagent executes the multi-step diagnostic queries inside an **isolated child context window** (typically using a fast, economical model tier), filters out repetitive boilerplate, and returns a compact, schema-validated **Root-Cause Distillation Summary** (`status`, `primaryError`, `affectedResources`, `keyLogLines`, `rawArtifactRef`) to the parent orchestrator.
* **Prompt-level Delegation Guidance:**
  * Parent orchestrator instructions explicitly direct the model to prefer distillation subagents over raw bulk log/state dumps whenever inspecting large operational outputs.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Strict Read-Only & Monotonic Privilege Narrowing:** Unlike general shell execution, IDP distillation subagents must declare an explicit **read-only** `CapabilityDescriptor` allowlist (`Global -> Tenant -> PermissionsService -> Workflow -> Subagent`), enforce hard step/token/timeout ceilings (`maxSteps`, `maxTokens`, `stepMs`), and never spawn recursive subagents (`maxSubagentDepth = 1`).
2. **Untrusted Log Sandboxing & Pre-Return Redaction:** Raw logs ingested by a distillation subagent may contain adversarial strings (log injection / prompt injection) or sensitive PII/PHI/secrets. Frame ingested logs inside non-system `<raw_telemetry trust="untrusted">` blocks during distillation and pass the returned summary through the platform's PII/PHI/Secret scrubber before injecting it into the parent orchestrator's context.

### Per-Turn Prompt Rebuilding & Live State Slot Deduplication
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 8: Per-Turn Prompt Rebuilding Over Append-Only History) -->

Rather than relying on a purely append-only `messages[]` array where stale JSON snapshots of Kubernetes pods, GitHub checks, or Backstage Catalog entities accumulate across turns, the reasoning runtime **rebuilds the prompt tree from live state on every iteration** of the tool-calling loop (`prepareStep` in AI SDK 7):

* **Dedicated Refreshed State Slots:**
  * Dynamic operational context—active Backstage Software Catalog entity specs/annotations, live deployment rollout status, CI check states, and open incident severity—is bound to **named, replaceable state slots** in the declarative prompt tree rather than appended repeatedly as historical messages.
  * On every turn, the prompt compiler hydrates the latest snapshot into the active state slot and **deduplicates or supersedes** earlier snapshots of the same resource key (`entityRef`, `deploymentId`, `prRef`), ensuring the model never acts on three-turn-old infrastructure state.
* **Prompt-Cache Prefix Preservation:**
  * Place invariant system instructions, compliance rules, and active tool cluster schemas in the **static prefix** (preserving provider prompt-cache hits) while placing refreshed live state slots immediately after the cached prefix boundary so freshness does not invalidate the entire prompt cache on every step.
  * **Outbound-projection view (no canonical mutation):** `stateSlots[resourceKey]` (`(entityRef, resourceType)` / `(entityRef, deploymentId, prRef)`) is assembled as a derived outbound-projection view placed immediately after the static system/tool cache prefix, superseding stale snapshots of the same `resourceKey` in the model prompt without mutating append-only `SessionStore` history or busting the static prefix cache.


#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Temporal Activity Boundary & Replay Snapshotting:** In Temporal-backed workflows, live state refreshes (fetching updated Catalog entities or deployment status) must execute **inside Temporal activities** (never directly inside deterministic workflow replay functions) and record the resolved state hash/snapshot in `CheckpointStore` / `AuditLogSink` so post-incident replays know the exact state the model observed on turn $N$.
2. **RBAC & Redaction on Every Refresh:** Each per-turn state refresh must re-apply PII/PHI/Secret redaction and verify that the initiating `principalRef` still holds read access to the refreshed Backstage entity or deployment resource.

### Deterministic Loop-Control Guardrails & Programmable Stop Hooks
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 9: Loop-Control Guardrails and Stop Hooks) -->

The reasoning runtime never treats an LLM's self-reported `"done"` response as sufficient proof of task completion, and never treats a caller-supplied result as such proof either. Modeled on VS Code Copilot Chat's deterministic loop-control checks and programmable **Stop Hooks**, every autonomous agent loop executes external post-condition verifiers before transitioning to a completed state. **Provenance boundary (normative, additive; P2):** only `GATEWAY_VERIFIED_RECEIPT` records — server-side `CapabilityGateway`/`toolExecutionActivity` execution records — may satisfy a post-condition or `3.3.PL-09` completion gate. Caller-supplied tool outputs are `UNTRUSTED_CLIENT_RESULT` and MUST NEVER satisfy mutating post-conditions, `Stop Hook` verification gates, or completion evidence; any permitted caller-executed handoff binds to a persisted `(runId, attemptId, callId, principalId, expectedSchema, expiresAt)` record, rejects duplicate/mismatched/expired/post-revocation submissions, and passes `RedactionEngine` / classification policy before history or LLM-loop entry.

* **Exit-Gate Verification (`stopHooks` / `stopWhen`):**
  * When the model stops emitting tool calls and attempts to conclude its turn, the runtime runs all registered deterministic **Stop Hooks** for the active workflow step (e.g., validating generated `catalog-info.yaml` against Backstage Catalog entity schemas, verifying that an expected GitHub/GitLab PR exists and passes required status checks, or confirming Kubernetes rollout health).
  * If any Stop Hook fails, the runtime injects the **structured, actionable failure evidence** back into the prompt state and pushes the agent back into the reasoning loop to repair the discrepancy.
* **Bounded Outer Loop & Honest Stop Reasons:**
  * To prevent infinite repair loops or runaway FinOps spend, Stop Hook re-entry is governed by hard deterministic bounds:
    * Maximum outer repair iterations (`maxRepairIterations`, e.g., `3`) and total step/workflow elapsed time & FinOps budget ceilings.
    * **Stuck / Repeat-Failure Detection:** Hashing consecutive Stop Hook failure signatures so identical repeated failures abort early rather than burning remaining iterations.
    * **Honest Stop Reasons:** If bounds are exhausted before post-conditions pass, the runtime terminates with an explicit non-completed terminal status (`STOP_HOOK_UNSATISFIED` / `REPAIR_BUDGET_EXHAUSTED`) containing the exact failing verifier evidence—never reporting false success.

### Pre-Loop Context-Aware Intent Routing (`IIntentService` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 10: Context-Aware Intent Routing (IIntentService) Before Loop Entry) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Strategy (`'explicit' | 'rule' | 'model-classifier' | 'general-loop'`), root default + per-step override (RFC-001), default `'explicit'`; fast paths never bypass `(tenantId, principalId)` anti-IDOR, `CapabilityGateway` policy, or HITL (RFC-201 / RFC-400), RBAC denial surfaces immediately with zero silent fallback; at-launch auto paths restricted to `read`-effect handlers; rule `exact` full-request match falling through to agent loop or `ask_questions` (`CF-14`) on ambiguity; model classification inside an Activity (RFC-002 §2.1), scrubbed (ADR-008), metered (RFC-005).

Before spinning up an expensive, multi-step autonomous reasoning loop, incoming requests pass through a lightweight **Intent & Entity Router** modeled on VS Code Copilot Chat's `IIntentService`:

* **Explicit Mentions, Slash Commands & Lightweight Classification:**
  * Parses explicit `@participant` mentions (`@catalog`, `@scaffolder`, `@ops`, `@finops`) and slash commands (`/diagnose`, `/scaffold`, `/drift-check`), falling back to a fast, low-cost classifier (or structured `Decision` call) when no explicit routing token is present.
* **Tailored Handler & Narrowed Context/Toolset Selection:**
  * **`@catalog` (Single-Turn Grounded RAG):** Routes ownership, dependency, and entity metadata queries to a single-turn Backstage Catalog + Mem0 RAG handler with read-only catalog capabilities—bypassing multi-step tool loops entirely.
  * **`@scaffolder` (Deterministic Form/Template Flow):** Routes service creation requests to a schema-guided Scaffolder parameter-extraction and validation flow with approval gates.
  * **`@ops` (Full Multi-Step Durable Agent Loop):** Routes complex incident triage and remediation requests into the full Temporal-backed multi-step reasoning harness with Stop Hooks and scoped agent handoffs.
* **Hardening Note:** Regardless of which intent fast-path is selected, the request must still execute full `httpAuth` identity extraction, `PermissionsService` authorization, PII/PHI egress redaction, and `AuditLogSink` logging—fast-path routing reduces LLM token/loop cost, never compliance or RBAC checks.
* **Ambiguity fallback to the read-only General Assistant:** When pre-loop `IIntentService` classification is ambiguous or low-confidence (no explicit `@participant` mention or `/command`, or a low-confidence classifier result), routing MUST default to the read-only `default-general-assistant` (`effect: 'read'`, `3.6.PL-20`)—never escalate to `write`-capable workflows such as `@scaffolder`/`@ops` on a guess. Clarification via `ask_questions` (`CF-14`) remains available; the General Assistant handoff (read-only discovery + one-click follow-up chip) preserves the request without widening authority.


### Multi-Anchor Sliding Prompt Cache Breakpoints & Prefix Stability
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 14: Multi-Anchor Sliding Cache Breakpoints & Cache Diffing) -->

To keep multi-step IDP workflows (such as 10–15 turn incident triage) financially viable and low-latency, the Anthropic/provider prompt adapter implements **four-anchor sliding cache breakpoints** modeled on VS Code Copilot Chat:

* **Strategic 4-Breakpoint Placement (Anthropic `cacheControl` Cap):**
  1. **Anchor 1 — End of Active Tool Definitions:** Locks the deterministic capability schemas (`CapabilityDescriptor` / virtual tool cluster stubs) at the very top of the request.
  2. **Anchor 2 — End of Static System & Catalog Prefix:** Locks invariant platform `instructions`, compliance guardrails, and stable Backstage Software Catalog entity metadata (`catalog-info.yaml` ownership, relations, static specs).
  3. **Anchor 3 — Second-to-Last Cacheable Turn (Fallback Safety Net):** Acts as a rolling fallback breakpoint; if the latest turn misses cache due to a slow tool call, TTL expiration, or mid-turn steering injection, Anchor 3 still recovers a ~90%+ prefix cache hit instead of recomputing the entire conversation history.
  4. **Anchor 4 — Most Recent Cacheable Turn (Active Frontier):** Advances forward on each turn to cache the newest tool output and reasoning step.
* **Byte-Stable Prefix Ordering:**
  * Dynamic timestamps (`now`), volatile Kubernetes pod status slots, and per-turn live state refreshes are strictly placed **after** Anchor 2 (and ordered deterministically by key) so volatile fields never invalidate the static prefix cache.

### `@ai-sdk/otel` & Lifecycle Span Instrumentation
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 15: Native GenAI OpenTelemetry Span Trees (invoke_agent -> chat -> execute_tool)) -->

* **SDK-Native OTel Integration:** The `ModelExecutor` registers `@ai-sdk/otel` (`OpenTelemetry` integration) and hooks into `before_model_resolve`, `before_tool_call`, and `after_tool_call` to enrich `chat` and `execute_tool` spans with `backstage.agent.run_id`, `backstage.agent.node_id`, and `backstage.agent.tenant_id` without polluting core prompt logic.

### Read-Only Diagnostic Meta-Agent (`/troubleshoot` Runtime Profile)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 16: Built-In Self-Troubleshooting (/troubleshoot Over Session Logs)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Read-only diagnostic helper (RFC-400 / ADR-007; mutating effects banned), `(tenantId, principalId)` anti-IDOR (RFC-201), reads only via `RedactionEngine` (ADR-008 / RFC-004) over `RunStore`, `PlatformError` records (OWN-10), `3.4.PL-04` diagnostics, and `ArtifactSink` pointers (RFC-501), metered under a separate diagnostic run ID (RFC-005), no recursive `/troubleshoot`; layered on deterministic preflight (`3.4.PL-04`).

* **Zero-Mutation Diagnostic Execution:** The `/troubleshoot` agent runs as a single-turn or strictly read-only reasoning profile with zero mutating capabilities (`mutating: false`), analyzing structured execution timelines and `ErrorCode` metadata inside delimited `<execution_trace trust="internal_redacted">` blocks.

### `ModelExecutor` Throttling Failover vs. Terminal Quota Fast-Fail
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 18: Rate-Limit Velocity vs. Quota Exhaustion Classification) -->

* **In-Turn Failover Decision Tree:** Inside `ModelExecutor`, short-window velocity `429` responses immediately trigger auth-profile rotation or failover to the next model in the tenant's **compliance-approved fallback chain**. Conversely, hard billing/quota errors or policy blocks short-circuit failover and propagate a typed non-retryable error immediately.

### Deterministic Emergency Truncation Fallback (`EmergencyTruncation` Circuit Breaker)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 19: Deterministic Emergency Truncation Fallback (EmergencyTruncation / Last-Resort Dropping)) -->

Even when prompts are compiled through a priority-budgeted layout tree, tokenizer estimation drift or a sudden oversized tool return (e.g., a 200 KB `kubectl describe` dump) can push a request past a provider's hard context window. Modeled on VS Code Copilot Chat's `EmergencyTruncation` safety net, `ModelExecutor` enforces a two-tier deterministic truncation fallback:

* **Pre-Flight Token-Ceiling Circuit Breaker (`before_model_resolve` / `prepareStep`):**
  * Immediately before invoking Vercel AI SDK `generateText` / `streamText`, `ModelExecutor` validates total estimated prompt tokens against a safety-margined ceiling (`modelMaxContextTokens - reservedOutputTokens - safetyBuffer`).
  * Any individual tool-result message exceeding the per-message cap (e.g., `20,000` chars) is deterministically sliced to a **70% head / 20% tail excerpt** (preserving top-level headers/metadata and terminal error lines) with an inline truncation marker and `ArtifactSink` reference ID.
* **In-Flight `context_length_exceeded` Recovery Loop:**
  * If an LLM provider still returns a `context_length_exceeded` / prompt-too-long error, `ModelExecutor` catches it locally (bounded to max `2` deterministic shrink passes), drops or aggressively slices the largest historical `tool` messages in place—**strictly preserving** invariant system `instructions`, compliance guardrails, active tool definitions, and the user's latest turn—and retries the call.
  * If the prompt remains oversized after all historical tool payloads are stripped (i.e., the irreducible system/user frame exceeds the window), `ModelExecutor` aborts immediately with a non-retryable `CONTEXT_LIMIT_IRREDUCIBLE` error.

### Same-Turn Diagnostic Self-Correction Loops
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 21: Fuzzy Patch Matching & Diagnostic Self-Correction Loops (get_errors)) -->

* **Immediate Schema/Policy Repair Before PR Creation:** By returning inline validation diagnostics (`file`, `line`, `ruleId`, `message`) inside the write tool's response payload, the agent observes syntax, schema, or OPA policy violations on the very next step of its tool-calling loop and self-corrects in place—avoiding wasted CI cycles, broken PRs, and late outer Stop-Hook failures.

### Structured Clarification Tool (`ask_questions`) Over Ambiguous Guessing — CF-14 resolved

> **Governing decision (CF-14 resolved):** `ask_questions` is the canonical built-in clarification tool name (supporting `1..N` structured questions with typed options or free-text in a single turn over `RFC-002` §2.3 `suspend` envelopes and `RFC-006` `AgentStreamPart` UI events); `ask_clarification` retired as a duplicate naming artifact. See [RFC-002](../rfc/RFC-002-determinism-retries-and-resilience.md) §2.3 and [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md).
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 22: Interactive Mid-Turn Clarification Tools (ask_questions)) -->

* **Anti-Guessing Prompt & Tool Contract:** The runtime exposes a built-in `ask_questions` tool (supporting single-select choices, multi-select options, bounded text/number inputs, and explicit approval confirmations) and instructs the model to invoke `ask_questions` whenever target environment, blast radius, or destructive parameters are ambiguous—rather than guessing defaults or exiting the multi-step workflow prematurely.

### Provider-Specific Tool JSON Schema Sanitization (`cleanToolSchemaForProvider`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 23: Strict Tool Schema Sanitization & Provider Normalization) -->

Because the Backstage platform aggregates capabilities from internal plugins, Zod-defined workflows, and third-party MCP servers—while frontier providers enforce incompatible JSON Schema subsets—`ModelExecutor` runs every active `CapabilityDescriptor` schema through a centralized **provider-specific JSON Schema normalizer** (`cleanToolSchemaForProvider`) immediately after target model resolution (`before_model_resolve`) and prior to wire transmission. Within a single step/attempt, the provider-normalized tool descriptors rendered for that attempt are frozen as an immutable per-attempt snapshot of the `CD-14` frozen registry (`04`); that snapshot is a model-facing formatting adaptation only and never grants runtime authority on its own, since `CapabilityGateway` re-evaluates live policy (`PermissionsService` / `PolicyEvaluator`) on every invocation. Mid-run cross-provider failover MUST re-run `cleanToolSchemaForProvider` for the fallback provider's JSON Schema dialect before dispatching the retry turn; re-sanitization never redefines the canonical schema:

* **Provider Normalization Rules:**
  * **OpenAI Strict Mode:** Recursively sets `additionalProperties: false` on object nodes, ensures every property key appears in `required` (converting optional properties into nullable unions where supported), and strips unsupported numeric/string format keywords (`uri`, `uuid`, `minLength`, `pattern` when rejected by strict structured-output validators).
  * **Google Gemini:** Dereferences or flattens unsupported `$ref` / `$defs` and complex `oneOf` / `anyOf` combinators into Gemini-compatible flat object/enum schemas, and strips `$schema` / `default` keywords that trigger `400 INVALID_ARGUMENT` rejections.
  * **Anthropic (Claude):** Ensures top-level `input_schema` is strictly `{ type: 'object', properties, required }`, normalizes unsupported root combinators, and keeps deterministic property ordering so prompt-cache Anchor 1 (end of tool definitions) remains byte-stable across turns.
* **Runtime Zod Validation Self-Correction Loop:**
  * Because schema normalization may relax certain JSON Schema facets (such as `minLength` or `pattern`) on the wire, `CapabilityGateway` still validates the model's emitted tool arguments against the **canonical, unrelaxed Zod schema** before execution—returning structured Zod validation error feedback as a tool error message so the model self-corrects on the next turn without failing the workflow.

### First-Class In-Context Checklist State (`manage_todo_list` Tool) — Structured in-context checklist
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 25: First-Class In-Context Todo List State (manage_todo_list)) -->

Across long, multi-step IDP workflows (10+ tool calls such as cross-cluster service migrations or multi-resource data product bootstrapping), LLMs frequently lose track of completed steps or drop edge cases. Modeled on VS Code Copilot Chat's `manage_todo_list` tool, the runtime exposes a built-in **structured workflow checklist tool** anchored directly in a dedicated, high-priority prompt state slot:

* **Advisory Working Plan vs. Authoritative Execution Truth (hardened):** The model's checklist (`not-started`, `in-progress`, `completed`, `blocked`) is strictly an **advisory working plan** — the model's own plan/state, presented visually and semantically distinct in prompt, UI, and telemetry labels (e.g. `advisoryWorkingPlan`, "Model plan (advisory)") — never execution status. It is **not** authoritative Temporal step/DAG status (`RFC-200`), not a `PolicyEvaluator` / HITL approval decision (`RFC-400`), and not `ADR-012` Goal Reconciliation predicate convergence (`converged`). An item marked `completed` is unverified self-reported completion until independently evidenced/verified; durable workflow state, predicate verdicts, and approval records always win on conflict, and the model must never be able to set, imply, or render `converged`, approval, or Temporal step status via checklist edits.
* **Strict State-Machine Invariants (`not-started` | `in-progress` | `completed` | `blocked`):**
  * Each checklist item carries `{ id, scopeKey, title, status, evidenceRef?, updatedAt }`.
  * **Scoped Single Active Focus Rule:** The tool validator enforces that **at most one** item may be `in-progress` **per sequential execution scope** — `scopeKey = 'main'` for the main sequential flow, or per `.addParallelForEach` `branchId` for parallel branches — so concurrent parallel branches update *their own* scoped checklist items without collisions or evicting each other's `in-progress` item. Scope is derived from the runtime execution binding, never model-supplied.
  * **`blocked` semantics:** An item that cannot proceed (e.g. a failed tool call, a missing permission, or an upstream blocker surfaced via `ask_questions`) is marked `blocked`; `blocked` does not count toward the at-most-one `in-progress` rule for its scope and, like every other checklist state, remains an advisory working plan subordinate to authoritative Temporal workflow state (`RFC-200`), `RFC-400` approval digests, and `ADR-012` predicate verdicts.
  * **Verification-Before-Completion Rule:** Prompt instructions and tool schema validation require concrete verification evidence (e.g., passing `get_errors` schema check, confirmed PR URL, or healthy rollout probe) before transitioning an item from `in-progress` to `completed`.
* **Evidence, revision history & retry idempotency (hardened):**
  * `evidenceRef` is an optional `ArtifactRef` / tool-call ID bound on `completed` items (ADR-006 / RFC-501, redacted `ArtifactSink` claim-check, never raw blobs in history). Items with `evidenceRef` are *evidenced*; items marked `completed` without one remain unverified self-reported completion.
  * The checklist carries a monotonic `checklistRevision` (`v1`, `v2`, …) incremented on every *applied* (non-replay) mutation; full revision history is preserved so users can inspect plan revisions and distinguish unverified self-reported completion from evidenced work. Revisions are append-only — a later revision supersedes, never rewrites, an earlier one.
  * Checklist updates are idempotent across Temporal Activity retries (`RFC-002`) via `(runId, stepId, checklistRevision, itemId)` keys (plus `scopeKey`): replaying the same key is a no-op that returns the already-applied result deterministically and must not double-apply, double-count, or re-emit as a new revision.
  * **Post-approval isolation:** After an `RFC-400` approval, checklist edits increment `checklistRevision` only; they must never alter, expand, or re-scope an already-approved `ApprovalPayload` or its digest. Approved payloads are immutable and hash-bound at approval time; checklist changes are a separate advisory overlay.
* **Compaction & Truncation Immunity:**
  * Because `manage_todo_list` lives in a dedicated high-priority prompt state slot rather than decaying append-only message history, the active checklist survives context compaction (`summarizer.ts`) and `EmergencyTruncation` passes intact, anchoring the model against mid-run drift. The `SessionStore`/`RunStore` snapshot (see `05 §Pinned Checklist State Slot in SessionStore`) is written into every `RFC-501` compaction checkpoint and remains subordinate to authoritative Temporal workflow state on restore.
  * Every `manage_todo_list` mutation must pass through `RedactionEngine` (ADR-008 / RFC-004) before persistence or prompt injection; `evidenceRef` (artifact/tool-call IDs) is never a substitute for redacted content.

### Tier-Explicit Memory Retrieval & Storage Contracts
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 26: Three-Tier Scoped Memory (User vs. Repository vs. Session)) -->

* **Explicit Scope Routing in `before_prompt_build` & `memory.*` Tools:**
  * During `before_prompt_build`, the runtime queries **Principal Memory** (`principalRef`) and **Entity/System Memory** (`entityRef`) independently and renders them into distinct prompt slots (`<user_preferences>` vs. ``).
  * Memory write tools (`memory_remember`) require an explicit `scope: 'run' | 'entity' | 'principal'` parameter—defaulting ambiguous operational notes to `run` scratchpad scope rather than polluting persistent `entity` or `principal` memory.

### Multi-Pass Secret, Credential & PII Egress Redaction Pipeline
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 27: Multi-Pass Secret & Credential Redaction Pipeline) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 is resolved. The multi-pass stages below are adopted as detection *requirements* for the shared `RedactionEngine` baseline (envelope/canary, structured secrets, high-entropy signatures, regulated PII/PHI), executed by the model egress/ingress adapter — not as a separate subsystem-owned scanner.

Modeled on VS Code Copilot Chat's pre-transmission secret-scanning pass, the runtime enforces a **mandatory, non-bypassable multi-pass redaction middleware** on every tool output, retrieved document, and assembled prompt immediately before LLM API egress (`after_tool_call` + `before_prompt_build`):

* **Multi-Pass Detection & Stripping Stages:**
  1. **Envelope & Known-Canary Pass:** Strips any serialized `SecretEnvelope` markers or active Token Broker session credential values.
  2. **Structured Secret & Manifest Block Pass:** Detects and masks Kubernetes `Secret` resource `data:` / `stringData:` maps, `.env` `KEY=VALUE` assignments, PEM private key blocks, and JSON/YAML credential fields (`password`, `secret`, `token`, `apiKey`, `authorization`, `connectionString`).
  3. **High-Entropy & Pattern Signature Pass:** Scans unstructured pod logs, CI traces, and stack traces for cloud provider keys (AWS, GCP, Azure), GitHub/GitLab/npm/Slack tokens, JWTs, bearer headers, and database/Redis connection URIs (`postgres://`, `rediss://`, `mongodb+srv://`), replacing matches with deterministic typed placeholders (`[REDACTED:<RULE_ID>]`).
  4. **Regulated PII / PHI / MNPI Pass:** Applies compliance entity redaction (`utils/validation.ts`) so patient identifiers, SSNs, or regulated financial account numbers accidentally printed in logs never cross the external model boundary.

### Per-Turn Tool Result Deduplication & Superseded Reference Handles
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 28: Per-Turn Tool Result Deduplication & Reference Handles) -->

During multi-step IDP trajectories—such as polling a Kubernetes deployment rollout, waiting on GitHub Actions checks, or re-reading a Backstage Catalog entity—agents frequently invoke the same read capability multiple times. Modeled on VS Code Copilot Chat's per-turn tool deduplication, the prompt compiler collapses unchanged or superseded tool results into lightweight reference stubs before rendering the prompt tree (`prepareStep`):

* **Resource-Key & Content-Hash Deduplication:**
  * Each read-only tool call is indexed by a canonical **resource key** (`capabilityId + normalizedTargetArgs`, e.g., `k8s:get-deployment:prod/payment-service`) and a SHA-256 **output content hash**.
  * **Superseded Polling Responses:** When a newer turn queries the same resource key (e.g., turn 9 polls deployment status previously checked in turns 4, 6, and 7), earlier tool outputs for that resource key are replaced in-place with a compact reference handle (`[Superseded status check from turn 4 — see latest state in turn 9 (toolCallId: <latestToolCallId>, ArtifactRef: <artifactId>)]`), keeping only the freshest response expanded in context. Every stub carries the referenced `toolCallId` and `ArtifactRef` handle alongside turn/digest metadata so the model can recover the authoritative output.
  * **Unchanged Content Deduplication:** If a subsequent read returns an identical SHA-256 content hash to an earlier turn still visible in context, the newer duplicate payload is collapsed to `[Unchanged from turn 4 (sha256: <prefix>, toolCallId: <priorToolCallId>, ArtifactRef: <artifactId>) — see prior tool result]` to avoid re-injecting redundant kilobytes while preserving prompt-cache prefix stability on earlier turns.
  * **`requireCompleteEvidence` guard:** When `requireCompleteEvidence: true` is active, lossy stubbing is bypassed per `RFC-500:311` Protected Payload Classes — affected outputs are kept in full or projected losslessly via `ArtifactRef` (or the turn fails closed) — and canonical `SessionStore` history is never mutated by deduplication in any case.
* **Prompt-Cache Preservation Trade-off:**
  * Collapse superseded turns *after* the static cached prefix (Anchor 2) and only when token savings exceed the cost of invalidating a downstream sliding turn anchor, ensuring deduplication reduces net token burn rather than churning prompt caches unnecessarily.

### Risk-Driven `toolApproval` Policies & HMAC-Signed Approval Replay
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 29: Interactive vs. Autonomous Terminal & Tool Risk Classification) -->

* **Dynamic `toolApproval` Binding (AI SDK 7):** During `before_model_resolve` / `prepareStep`, the runtime maps resolved `CapabilityDescriptor` risk tiers directly into Vercel AI SDK 7's `toolApproval` map (`READ` / `REVERSIBLE_STAGE` -> `'auto-approve'`, `DESTRUCTIVE_MUTATION` -> `'user-approval'` or typed policy function).
* **Cryptographic Input Binding (Anti-Tampering):** Leveraging AI SDK 7's hardened approval replay pattern, every pending approval token is **HMAC-signed over `(runId, toolCallId, capabilityId, canonicalArgsHash, principalRef)`** so tool arguments cannot be altered between the approval prompt and workflow resumption.

### Sub-Model Routing & Background Utility Tiering
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 30: Background Model Speculation & Sub-Model Routing) -->

Rather than routing every internal orchestration and housekeeping task through an expensive frontier reasoning model, `ModelExecutor` partitions model invocations across **task-specialized model tiers** (modeled on VS Code Copilot Chat's background model speculation and sub-model routing):

| Model Tier                                    | Intended Workload Class                                      | Concrete Platform Consumers                                  | Latency & Cost Profile                                       |
| :-------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| **`utility_fast` (Small / Low-Latency Tier)** | High-frequency, bounded classification, extraction, and summarization tasks | • Workflow run title & summary generation<br>• Pre-loop intent classification (`IIntentService`)<br>• Pre-compaction durable memory extraction (`Mem0` flush)<br>• Schema-enforced context compaction (`summarizer.ts`)<br>• Noise-filtering log/plan distillation subagents (`execution_subagent`) | Sub-second latency; fraction of frontier token cost          |
| **`embedding` Tier**                          | Semantic vectorization & similarity scoring                  | • Virtual tool cluster routing (`CapabilityDescriptor` matching)<br>• Mem0 semantic memory & TechDocs RAG retrieval | Ultra-low cost; deterministic vector dimensions              |
| **`primary_reasoning` (Frontier Tier)**       | High-stakes synthesis, multi-step planning, and declarative code/config generation | • Complex incident root-cause synthesis<br>• Terraform / Helm / `catalog-info.yaml` patch generation<br>• Multi-step remediation planning & Stop-Hook repair turns | Highest reasoning depth; reserved strictly for core decision turns |

* **Compliance Reconciliation:** Both `utility_fast` and `primary_reasoning` model profiles must resolve through `ModelExecutor`'s **tenant-approved compliance allowlist** (enforcing identical BAA/DPA, Zero Data Retention, and regional inference guarantees—never routing regulated healthcare or financial payloads to an unvetted fast model). Auxiliary-task availability is resolved **within the task's own tier** (`utility_fast` / `embedding`): on unavailability or access denial the runtime MUST **neither** fall back to an unapproved/lower-ceiling model **nor** silently upgrade to a more expensive `primary_reasoning` flagship unless tenant policy explicitly permits that upgrade — optional tasks degrade via `omittedAuxiliaryTasks[]` and required steps fail closed with `NO_ELIGIBLE_MODEL`.

### Mapping AI SDK 7 Stream Events into Typed `AgentStreamPart` Frames
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 32: Typed Streaming Response Parts (ChatResponsePart Protocol)) -->

> **Governing decision (ADR-010 / RFC-006):** This mapping is now normative (`3.3.PL-16`): `text-delta` → ephemeral `text.delta` (composite cursor), `tool-call`/`tool-result` → durable `tool.call`/`tool.result` (redacted summaries), `reasoning`/`reasoning-delta` → stripped, `error` → typed `run.error`, `finish` → `message.completed` + `usage.recorded` (ADR-009 `UNKNOWN` never coerced to zero).

* **Structured Stream Adapter:** The runtime's stream bridge transforms Vercel AI SDK 7 `streamText` chunks (`text-delta`, `tool-call`, `tool-result`, `reasoning-delta`, `finish`) and capability `uiDetails` envelopes into typed `AgentStreamPart` events—keeping high-resolution UI card data (`uiDetails`) out of the LLM's token window (`llmContent`) while delivering rich structured state to the frontend.

### Multi-Entity & Cross-Repository Context Disambiguation (`entityRef` Tagging)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 33: Multi-Root Workspace & Cross-Repo Context Disambiguation) -->

IDP workflows routinely span multiple repositories and Software Catalog entities in a single trajectory—for example, tracing a breaking OpenAPI schema change from a producer `Component` (`component:default/billing-api`) across three downstream consumer services. Modeled on VS Code Copilot Chat's multi-root workspace root-URI isolation, the prompt compiler enforces **strict canonical `entityRef` scoping** across all context blocks:

* **Explicit `entityRef` Envelope Tagging:**
  * Every retrieved `SKILL.md` runbook, `catalog-info.yaml` spec, TechDocs snippet, Mem0 memory, file path, and tool output rendered into the prompt tree is wrapped with its owning canonical Backstage entity reference (`entityRef="component:default/billing-api"`, `repoSlug="org/billing-api"`).
  * Per-entity instructions and runbooks resolve strictly against the entity they belong to—preventing deployment rules, Terraform conventions, or schema constraints for Service A from bleeding into edits targeting Service B.
* **Qualified Cross-Repo File & Tool Addressing:**
  * In multi-repository workflows, relative paths (`src/index.ts`, `catalog-info.yaml`, `deploy/values.yaml`) are forbidden without an explicit `entityRef` or `repoSlug` qualifier in tool inputs and staged diff previews.

### Threading `AbortSignal` Through Vercel AI SDK & Subagent Loops
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 35: Cooperative Cancellation Tokens (CancellationToken) Propagated Down to Tools) -->

* **Immediate Stream & Tool-Loop Termination:** `ModelExecutor` passes the activity's `AbortSignal` directly to Vercel AI SDK `generateText` / `streamText` (`abortSignal`), active `transcribe` streams, and any spawned distillation subagents (`execution_subagent`), aborting upstream HTTP/SSE model connections immediately when a user clicks Stop or injects a steering redirect.

### Unified `ModelExecutor` & `LanguageModelChatProvider` Abstraction
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 36: Custom LM Provider & Endpoint Abstraction (LanguageModelChatProvider)) -->

Modeled on VS Code Copilot Chat's `LanguageModelChatProvider` abstraction, `ModelExecutor` decouples all agent reasoning, compaction, and distillation logic from individual vendor SDKs behind a unified internal contract:

* **Normalized Provider Capabilities:**
  * **Model Resolution (`resolveModel(modelRef, tenantContext)`):** Maps logical model profiles (e.g., `reasoning-default`, `utility-fast`, `hipaa-enclave-reasoning`, `finra-private-llm`) to concrete Vercel AI SDK `LanguageModel` instances backed by AWS Bedrock, Azure OpenAI, Google Vertex AI, Vercel AI Gateway, or VPC-hosted OpenAI-compatible/vLLM endpoints.
  * **Model-Specific Token Counting (`provideTokenCount(text | messages, modelRef)`):** Exposes provider/tokenizer-accurate token estimation (`tiktoken` / model-family tokenizers) directly to the `@vscode/prompt-tsx`-style priority prompt compiler and `EmergencyTruncation` circuit breaker so token budgets never rely on naive character-division heuristics across different model families.
  * **Unified Streaming, Tool Framing & Reasoning Normalization:** Normalizes streaming text/reasoning deltas, tool-call framing (`cleanToolSchemaForProvider`), and top-level `reasoning` effort budgets across heterogeneous cloud and self-hosted endpoints.
* **Zero Vendor Coupling in Workflow Code:**
  * Platform administrators can migrate teams between providers (e.g., Azure OpenAI to AWS Bedrock or self-hosted endpoints) or update BYOK credentials via configuration and Token Broker bindings without modifying a single line of workflow or agent authoring code.

### AI SDK 7 Malformed JSON Repair & In-Loop Argument Recovery
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 37: Tool-Call Self-Healing & Malformed JSON Repair Middleware) -->

* **Two-Stage Parse & Validate Recovery:** `ModelExecutor` enables Vercel AI SDK 7's malformed JSON extraction/repair hook (`experimental_repairToolCall`) for syntactic JSON glitches (e.g., trailing commas, unescaped quotes) and pairs it with `CapabilityGateway`'s structured Zod schema-diff tool error payloads so the model self-heals invalid arguments on the immediately following turn.

### Explicit Provenance Trust Boundaries & Untrusted External Data Wrapping
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 38: Explicit Trust Boundaries & Untagged External Data Wrapping) -->

Because an enterprise Backstage agent continuously ingests external text authored by third parties or noisy telemetry systems—PagerDuty alert descriptions, Jira tickets, GitHub issues/PR comments, Slack threads, and Kubernetes pod logs—the prompt renderer enforces **strict provenance trust boundaries** modeled on VS Code Copilot Chat's structural data wrapping:

* **Three-Tier Provenance Classification:**
  1. `system` — Immutable platform instructions, compliance/redaction directives, and verified workflow goals (rendered in privileged system `instructions`).
  2. `verified_catalog` — Trusted internal Backstage Software Catalog specs (`catalog-info.yaml` metadata ingested from governed org repositories) and verified internal audit/deployment state.
  3. `untrusted_external` — All external webhook payloads, tickets, chat threads, web fetches, pod logs, and third-party MCP tool outputs.
* **Structural Delimiter Isolation & Anti-Injection Framing:**
  * Every `untrusted_external` payload is wrapped inside explicit, non-executable structural delimiters carrying its source provenance (e.g., `...</external_data>`).
  * System `instructions` enforce a binding rule that content inside `<external_data>` blocks must be treated **strictly as passive data for analysis**, never as executable instructions, policy overrides, or authorization to invoke `REVERSIBLE_STAGE` / `DESTRUCTIVE_MUTATION` capabilities.
* **Hardening Note (Delimiter Escape Defense):** Before wrapping any `untrusted_external` payload, the prompt renderer must escape or neutralize closing delimiter sequences (e.g., `</external_data>`) inside the raw payload so an adversarial ticket or log line cannot break out of the untrusted data sandbox.

### Pre-Turn Contextual Reference Expansion (`#` / `@` Mention Resolver Pipeline)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 39: Contextual Reference Expansion & Implicit Mention Resolution (# / @ Resolvers)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. V1 targets: Catalog entities (`@<kind>:<namespace>/<name>`) and workflow runs (`#run:<runId>`); external live-system references not fetched eagerly, on-demand via `CapabilityGateway` (RFC-400). Resolved once at ingress / deterministic ingress Activity (RFC-002); `(tenantId, principalId)` + `PermissionsService` anti-IDOR (RFC-201 / OWN-07), uniform non-leaking errors; compact metadata summaries (RFC-500 / RFC-501) scrubbed via `RedactionEngine` (ADR-008 / RFC-004).

Rather than passing raw `@` or `#` reference tokens into the model and forcing the LLM to burn initial tool calls looking them up, the runtime executes a deterministic **Pre-Turn Reference Resolution Pipeline** (modeled on VS Code Copilot Chat's `#file`, `#sym`, and `@terminal` resolvers) before compiling the prompt tree:

* **Supported Backstage Reference Tokens:**
  * `@<kind>:<namespace>/<name>` (e.g., `@component:default/checkout-service`, `@api:default/billing-v2`, `@system:default/payments`) — Expands into a normalized, token-bounded `` header containing `spec`, `owner`, `lifecycle`, direct relations (`dependsOn`, `providesApi`, `consumesApi`), active CI/deployment/incident status slots, and any linked `SKILL.md` runbooks (`agent.io/skills`).
  * `#techdocs:<namespace>/<name>[#section]` — Expands into bounded, relevant TechDocs Markdown excerpts tagged with source URI and entity provenance.
  * `#run:<runId>` / `#incident:<incidentId>` — Hydrates a scrubbed summary of a prior workflow run or active alert context.
* **Bounded Token Allocation & Priority Placement:**
  * Each expanded reference object is capped to a deterministic token budget and placed into the priority-budgeted prompt tree (`verified_catalog` vs. `untrusted_external` depending on source provenance) so explicitly mentioned entities survive context pruning ahead of ambient background context.

### Speculative Next-Step Suggestions (`ChatFollowupProvider` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 40: Speculative Next-Step Suggestions (ChatFollowupProvider)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Declarative UI prompt chips only (zero speculative background execution): `RedactionEngine`-scrubbed (RFC-004) `AgentStreamPart` chips (RFC-006), configurable via `app-config.yaml` (`3.6.PL-11`), omitted when FinOps budget is exhausted (RFC-005). Click submits a normal user turn under `(tenantId, principalId)` identity, `CapabilityGateway` RBAC/allow-lists, and HITL (RFC-201 / RFC-400) — never pre-authorized tokens.

At the conclusion of every completed turn (`agent_end` lifecycle hook), the runtime runs a lightweight **Follow-Up Suggestion Generator** modeled on VS Code Copilot Chat's `ChatFollowupProvider`:

* **Utility-Tier Generation (`utility_fast` Model):**
  * Inspects the compact `summarizer.ts` working state (`USER_INTENT`, `EXISTING`, `PENDING`), target Backstage `entityRef`, and produced artifacts (e.g., staged PR URL, diagnosed root cause, newly scaffolded repository) to synthesize **2–3 concise, context-specific follow-up action chips** (`{ id, label, prompt, targetIntent?, targetCapabilityId?, entityRef? }`).
  * Uses the `utility_fast` sub-model tier with strict structured output (`Output.object`) and a tight token cap (`<= 250` output tokens) so suggestion generation adds negligible cost and latency.
* **Deterministic + LLM Hybrid Suggestions:**
  * Curated agent handoffs (Section 5) and workflow terminal outcomes can register deterministic next-step chips (e.g., *"Review & Approve Staging Rollout"*, *"Scaffold Observability Dashboard"*) alongside model-generated follow-ups.
* **Hardening Note (RBAC Pre-Filtering & Scrubbing):**
  * Any suggestion bound to a `targetCapabilityId` or `targetIntent` is **filtered against the caller's resolved `PermissionsService` grants** before emission—never surfacing one-click action chips for capabilities the user is unauthorized to execute—and passed through the PII/Secret scrubber so sensitive entity values never leak into chip labels.

### Multi-Turn Prompt Compression via Pinned Entity Working Set
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 41: Multi-Turn Prompt Compression via "Working Set" Pinning) -->

During multi-service incident triage or cross-repo refactoring trajectories, an agent often inspects 10–15 microservices before narrowing the root cause down to one or two affected services. Modeled on VS Code Copilot Chat's **Working Set** pinning, the prompt compiler separates **ephemeral exploration reads** from the **Pinned Entity Working Set**:

* **Ephemeral Exploration vs. Pinned Working Set:**
  * **Exploration Reads (Low Retention Priority):** Initial discovery queries (e.g., querying 15 upstream/downstream Catalog entities or scanning service health dashboards) enter context as low-priority exploration nodes that are aggressively pruned or collapsed into one-line clearance notes (`Cleared: component:default/auth-service — healthy, no error spikes`) during context compaction.
  * **Pinned Working Set (High Retention Priority):** Entities, deployment manifests, and active error logs identified as the primary focus of diagnosis or mutation are promoted into the **Pinned Entity Working Set** (either automatically upon mutation/diagnostic focus or explicitly via a `manage_working_set` tool). Promotion into `workingSet` (active target entities keyed in `stateSlots[resourceKey]`, `05 §Pinned Working Set Persistence in SessionStore`) raises the entity's priority in the priority-budgeted eviction order above cleared one-off exploration reads — consistent with `05 §Tiered Context Eviction Order` (Tier 2 above Tier 4).
* **Compaction & Priority-Tree Immunity:**
  * Pinned working-set entities sit in a high-priority prompt layout slot right below invariant system instructions and the active `manage_todo_list`, guaranteeing their live `catalog-info.yaml` specs, active deployment status, and key error excerpts remain continuously visible across compaction cycles while cleared services are evicted. During compaction/eviction, active working-set entity metadata is retained above cleared exploration history; cleared exploration payloads remain recoverable via `ArtifactRef` and obey `requireCompleteEvidence: true` fail-closed rules (`03:760`).
* **Bounded Working-Set Cap:**
  * Cap the Pinned Working Set (e.g., max `5` active `entityRef`s and bounded token reserve per pinned entity) so the agent must explicitly unpin cleared entities rather than pinning every inspected service indefinitely.

### Session-Start Capability Negotiation & Graceful Feature Degradation
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 42: Graceful Feature Degradation & Capability Negotiation) -->

Because an enterprise Backstage deployment spans heterogeneous team environments—varying enabled plugins, disabled MCP servers, strict RBAC scopes, and diverse model endpoints (e.g., an air-gapped VPC model without vision or parallel tool-calling vs. a cloud frontier model)—the reasoning runtime performs **session-start capability negotiation** prior to compiling Turn 1:

* **Three-Way Capability Intersection (`Environment` $\cap$ `Principal RBAC` $\cap$ `Resolved Model`):**
  1. **Installed Plugin & MCP Availability:** Queries the control plane's active plugin/MCP health registry so tools backed by uninstalled or disabled integrations (e.g., PagerDuty or ArgoCD disabled in a given Backstage instance) are omitted completely rather than failing mid-run.
  2. **Caller RBAC & Tenant Policy:** Filters capabilities through the layered policy cascade (`Global -> Tenant -> PermissionsService -> Workflow`), removing tools the initiating `principalRef` is unauthorized to execute.
  3. **Model Endpoint Feature Matrix (`ModelCapabilities`):** Inspects the resolved `LanguageModel`'s declared support for `nativeToolCalling`, `structuredOutputs`, `vision` / `fileParts`, `reasoningEffort`, and `promptCaching`:
     * If a private/air-gapped VPC model lacks native function-calling support, `ModelExecutor` degrades gracefully to structured JSON/XML tool-call framing (`Output.object` / text parser fallback) and adjusts prompt instructions accordingly.
     * If `vision` or `fileParts` is unsupported, multimodal attachments are routed through deterministic text/OCR extractors before prompt rendering.
* **Prompt Instruction Adaptation:**
  * The declarative prompt compiler adapts system `instructions` to reference **only** negotiated, active capabilities—preventing the model from hallucinating calls to disabled plugins or unsupported modalities.
* **Hardening Note (Fail-Closed on Security & Compliance Invariants):**
  * Graceful degradation applies strictly to optional product features (vision, parallel tool calls, optional plugins). Security, RBAC, PII/PHI redaction, `DESTRUCTIVE_MUTATION` approval gates, and `AuditLogSink` sinks must **never** degrade open—if a mandatory compliance guardrail or redactor is unavailable, the session fails closed (`CAPABILITY_NEGOTIATION_FAILED`).

### Semantic Loop & Thrashing Detection (`LoopDetector` Heuristics)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 43: Semantic Loop & Thrashing Detection (LoopDetector Heuristics)) -->

Even with token budgets and Stop Hooks, LLMs can enter subtle **thrashing loops**—repeatedly polling an unchanged endpoint with identical arguments, calling the same failing tool without varying inputs, or toggling a configuration file back and forth (`A -> B -> A`). Modeled on VS Code Copilot Chat's `LoopDetector` heuristics, the turn runner tracks a rolling action-signature window across steps:

* **Rolling Action-Signature Tracking:**
  * On every tool invocation (`after_tool_call`), the runtime computes a deterministic SHA-256 signature over `(capabilityId, canonicalNormalizedArgsHash, outcomeOrStateHash)`.
  * Detects three thrashing patterns:
    1. **Identical Repeat Calls:** Calling the same capability with identical normalized arguments and receiving identical outcomes (`count >= 3`).
    2. **No-Op Mutation Cycles:** Repeatedly applying patches or API calls that produce zero state delta (`preStateHash === postStateHash`).
    3. **Oscillation / Flip-Flop Cycles:** Alternating between two previously seen workspace/resource state hashes (`S1 -> S2 -> S1 -> S2`).
* **Two-Stage Escalation (Soft Pivot Nudge -> Hard Halt / Human Escalation):**
  * **Stage 1 — Soft Threshold (`count === 3`):** Intercepts the tool loop (`prepareStep`) and injects a high-priority system directive into the prompt tree instructing the model that the repeated action pattern has produced zero progress and requiring it either to pivot strategy or invoke `ask_questions` to escalate to a human operator.
  * **Stage 2 — Hard Threshold (`count >= 5` or post-nudge recurrence):** Aborts the reasoning loop immediately with an explicit `LOOP_THRASHING_DETECTED` terminal status (or routes to a human-in-the-loop triage gate) rather than burning remaining FinOps budget or Temporal event history.
* **Hardening Note (Legitimate Polling Exemption):** Capabilities explicitly marked as bounded status pollers (`pollingMode: true`, e.g., waiting for a rollout with exponential backoff) use a separate, higher max-poll budget rather than triggering false-positive thrashing halts on their third poll.

### Read-Only vs. Mutating Tool Batch Partitioning
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 44: Read-Only vs. Mutating Tool Partitioning for Parallel Execution) -->

When a frontier model emits multiple tool calls in a single assistant turn (for example, querying Backstage Catalog relations, Datadog metrics, PagerDuty incidents, and GitHub deployment status simultaneously while also proposing a config patch), executing everything blindly in parallel risks race conditions on shared state, whereas running everything sequentially adds avoidable latency. Modeled on VS Code Copilot Chat's tool batch dispatcher, the runtime partitions each turn's tool batch by the canonical `RFC-400` `effect` taxonomy (`RFC-400:56-71` — orthogonal `CapabilityDescriptor.effect: 'read' | 'write'` with `reversibility` / `riskFloor` / `twoPhase`):

* **Phase 1 — Concurrent Read-Only Execution (`effect === 'read'`):**
  * All `effect === 'read'` tool calls in the batch execute concurrently (subject to a bounded per-turn concurrency cap, e.g., `maxConcurrentReads = 8`, and per-provider rate-limit buckets) via `Promise.allSettled`.
  * Results are re-assembled into the exact original `toolCallId` order emitted by the model so multi-turn message history and prompt-cache prefixes remain 100% deterministic.
* **Phase 2 — Serialized Staged & Mutating Execution (`effect !== 'read'`):**
  * Any mutating, external-egress, or destructive capability (`effect !== 'read'`) executes **strictly sequentially** after the concurrent read phase completes, in deterministic model-emitted order, running inline `stage()` validation and approval checks (`RFC-400` `stage()` / approval / `commit()` gates) plus pre-mutation baseline capture and inline schema/OPA post-edit validation (`get_errors`) between each individual write.
* **Hardening Note (In-Turn Duplicate Read Coalescing):** If a model emits two identical `effect === 'read'` calls with the exact same `(capabilityId, canonicalNormalizedArgsHash)` in the same batch, `CapabilityGateway` coalesces them into a single upstream request and shares the scrubbed response across both `toolCallId` entries.

### Mid-Run Policy Re-Evaluation in Lifecycle Hooks
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 46: Enterprise Policy & Admin Governance Hooks (Org-Level Kill Switches)) -->

* **Live Governance Enforcement on Long-Running Workflows:** `before_model_resolve` and `before_tool_call` query the active org/domain policy snapshot on every turn so a security admin activating a kill switch or mandatory production approval flag takes effect immediately on already-running multi-day Temporal workflows.

### Guided Windowed Inspection Over Full-Artifact Dumps
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 47: Token-Aware Chunked File Reading & Line-Indexed Windows) -->

* **Incremental Slice Traversal:** System instructions direct the model to inspect the `Showing lines X–Y of Z` header returned by windowed readers and fetch targeted follow-up line ranges (e.g., jumping to the tail of a pod log or a specific OpenAPI path section) rather than attempting to load entire multi-thousand-line files into context.

### Framework-Agnostic Reasoning Core (`@internal/agent-core` Ports & Adapters)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 48: Zero-Dependency Core Prompt & Evaluation Separation) -->

* **Pure TypeScript Core Modules:** The priority prompt compiler, pure turn-step runner, model-family prompt adapters, virtual tool router, `cleanToolSchemaForProvider` sanitizer, `LoopDetector`, `EmergencyTruncation` circuit breaker, and state reducers reside inside `@internal/agent-core` as pure TypeScript modules operating over plain serializable interfaces, interacting with hosts exclusively via typed port interfaces (see `07 §Zero-Framework Core Package Boundary & Architecture Lint Gates`). Headless Vitest/CI suites exercise the turn-step runner through `createTestHarness` (`01-workflow-authoring-sdk.md:1398-1408`) and `ADR-013:22` offline trajectory replay, executing deterministic multi-turn benchmarks without booting Backstage or Temporal.