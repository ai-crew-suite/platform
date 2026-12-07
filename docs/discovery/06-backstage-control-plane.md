# Discovery: 06 - Backstage Control Plane & Surface Layer

This staging file collects all raw research and design notes related to the Backstage backend plugin lifecycle, plugin extension points, identity resolution (`BackstageCredentials`), RBAC policy evaluation via the Backstage Permission Framework, and REST/SSE APIs exposed to frontend clients. All notes captured here govern how the core platform integrates into Spotify Backstage as a native, multi-tenant service.

> **Governing tenancy decision:** [ADR-001](../adr/ADR-001-single-organization-tenancy.md) resolves SD-01 and narrows “multi-tenant” in this note to administrative boundaries within one organization's installation. `tenantId` is a required, non-empty opaque string (normally `"default"`), resolved strictly server-side by the Backstage auth/context resolver from verified user entity claims, group membership, or Catalog namespace mapping—never raw client headers. Business-unit, subsidiary, and regulated-domain mappings are allowed; multi-organization SaaS and mutually untrusted organizations with separate IdPs are out of scope.

> **Governing MCP scope decision:** [SD-09](../requirements/RELEASE-SCOPE.md#resolved--sd-09-mcp-at-launch) excludes Model Context Protocol (MCP) support in both directions as a permanent non-goal ([§9 `OOS-03`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), not a deferral. At launch, agent tools and external integrations are authored and executed through the platform-native tool/capability registry, driver abstractions, and Temporal Activity model. MCP references below are historical design exploration only and create no launch or post-launch requirements: the platform neither consumes external MCP servers nor exposes its workflows, agents, or capability registries as an MCP server.

> **Governing connections-framework deferral:** [RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx) defers adopting Backstage's experimental Connections framework (`coreServices.connections` / `ConnectionsService`) — Backstage's shared connection-configuration service, distinct from the user-facing Agent Connections settings surface described in this file — as the unified static configuration and bootstrap-credential provider across tool drivers, LLM providers, and external vector database services. Its registry hard-codes 21 built-in connection types and external/custom `ConnectionType` registration is not yet a public Backstage API, so LLM providers, vector databases, and custom tools cannot be configured under `connections` or looked up via `ConnectionsService`, even when using static tokens. At launch, Backstage's own PostgreSQL (`pgvector`) stays on `coreServices.database` (`backend.database`), and external drivers, LLM providers, and vector stores resolve static configuration and bootstrap credentials through `coreServices.rootConfig` (unified, plugin-scoped `app-config.yaml`) and a client/credential factory interface, alongside the Token Broker for dynamic/per-tenant credentials under [ADR-001](../adr/ADR-001-single-organization-tenancy.md) / [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md); credential lookup must stay encapsulated behind that factory seam so `ConnectionsService` can be adopted cleanly once custom type registration becomes a public Backstage API.

> **Governing observability decision:** [SD-12](../requirements/RELEASE-SCOPE.md#resolved--sd-12-langfuse) is resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md). Langfuse is an **optional OTel exporter target** with zero runtime dependency in core. Trace deep-links correlate via **explicit OTel `traceId` metadata** — the note below (§Backstage Trace Deep-Linking for Workflow Runs) that assumes the Temporal `workflowId` serves directly as the root Langfuse `traceId` is superseded — and are gated behind backend configuration (`observability.langfuse.baseUrl` or a configured trace viewer URL) with graceful fallback to copying the OTel `traceId` or linking to the Temporal UI. Explicit user feedback (thumbs up/down) is recorded as a first-class `Score` attached to a `traceId` via a backend feedback adapter that enforces Backstage RBAC/audit and degrades to local feedback persistence without failing when Langfuse is unconfigured. Where notes below conflict, the ADR governs.

> **Governing FinOps decision:** [OWN-02](../requirements/RELEASE-SCOPE.md#8-unclear-ownership-own-xx) is resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). The Usage/Cost Read API (`3.6.PL-10`) is anti-IDOR (server-verified `tenantId` + `PermissionsService`), returns recorded `estimatedCost` by default with an optional read-only simulated `repriceWithCurrentRates` mode, and surfaces `UNKNOWN` usage honestly (never summed as zero). Rate-card/budget configuration lives in typed `config.d.ts` (`3.6.PL-11`) with same-currency V1 validation and stable i18next-ready error codes (`FINOPS_BUDGET_EXCEEDED`, `FINOPS_CURRENCY_MISMATCH`, `FINOPS_UNKNOWN_USAGE_LIMIT`); UI strings translate from codes, and user locale/language never implicitly overrides budget currency.

> **Governing interaction-channels decision:** [SD-04](../requirements/RELEASE-SCOPE.md#resolved--sd-04-interaction-channels-at-launch) is resolved (2026-12-04): Backstage UI (control-plane REST + `AgentStreamPart` SSE, [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md); Backstage identity, [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)), the headless control-plane REST/SSE API (`/v1/runs`, `/v1/sessions`, `/v1/approvals` via `httpAuth` user/service tokens bound to `(tenantId, principalId)`, no proprietary CLI wire protocol), and the generic `AgentWebhookExtensionPoint` (`POST /api/agent/webhooks/:sourceId`, pluggable `WebhookVerifierAdapter`s with constant-time signature/OIDC verification, `<= 5m` skew window, PostgreSQL `deliveryId` deduplication, explicit `(tenantId, principalId)` attribution and `PolicyEvaluator` authorization per [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md), Temporal dispatch per [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)) are in scope at launch; organizations may build/install third-party Slack/Teams Backstage plugins against the same API/extension point ([ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md)). First-party bundled Slack/Teams bot UI is deferred as `DF-19`; email ingress / reply-by-email workflow interaction is permanently out of scope as `OOS-15`. Notes below describing first-party Slack/Teams bot endpoints, email ingress, or a proprietary CLI protocol are historical design exploration only.

> **Governing shared-channel governance (Open WebUI Channels review, Findings #1–#10; no new ADR/RFC, no renumbering):** The normative sections `06 §Shared Workspace Scope & Non-Goals`, `06 §Shared-Channel Control-Plane Surface (`3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`)`, and `06 §Notification & Attention Management` specify governance implemented once in the core backend Node plugin (core `communication` runtime + this control plane + Temporal layer `02`). External chat drivers (`Slack`, `Microsoft Teams`, `Google Chat`, `Webex`, `Discord`, `Mattermost`, `Rocket.Chat`, `Telegram`, `Email`, `PagerDuty`, `Opsgenie`) remain thin, stateless transport adapters. Launch scope is unchanged: Backstage UI + REST/SSE + `AgentWebhookExtensionPoint` only; first-party bundled chat UI stays deferred (`DF-19`), email ingress stays out of scope (`OOS-15`), and third-party org plugins may implement chat surfaces against the same API/extension point (`ADR-011`).

> **Governing stream-protocol decision:** [BD-06](../requirements/RELEASE-SCOPE.md#7-architectural-boundary-decisions-bd-xx), CF-08, and `3.6.UR-01` are resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md). The public wire format is the versioned, Zod-validated `AgentStreamPart` discriminated union over standard SSE (`id`/`event`/`data` frames) — never the raw Vercel AI SDK UI Message Stream Protocol. The stream endpoint authorizes anti-IDOR before any emission, replays durable PostgreSQL `run_events` by monotonic `seq` with race-free `Last-Event-ID` resume, emits typed `run.error` frames for mid-stream failures, and passes every part through the ADR-008 redaction gate before serialization.

> **Governing decision (SD-15 resolved):** Resolved as Launch by [ADR-017](../adr/ADR-017-advanced-builder-primitives-streaming-and-version-migrations.md): hypothesis lanes are isolated read-only branches whose `merge()` runs as an Activity (RFC-002 §2.1) committing only the winning delta; streaming cards render hybrid-delivered `AgentStreamPart` deltas (RFC-006) with failed partial output discarded by default.

### Two Distinct Configuration Mechanisms, Run-Lifecycle Re-Evaluation & Effective-Configuration View (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`, `RFC-400`, `RFC-501`)

> **Normative — the control plane surfaces, but never overrides, policy:** `configurableDefaults` (precedence-merged preferences) and `mandatoryPolicy` (non-overridable server bounds) are defined in `03 §Two Distinct Configuration Mechanisms` and `04 §Two Distinct Configuration Mechanisms`; this section governs how `06` displays their resolution and how policy changes propagate to live runs. UI controls edit only `configurableDefaults` preferences; `mandatoryPolicy` values are read-only in the UI and are enforced server-side at every entry point (Backstage UI, REST API, schedules, webhooks, sub-agents, auxiliary calls).

* **`configurableDefaults` (precedence-merged preferences):** `temperature`, default model role preference, default visible tools, starter suggestions — resolved by the deterministic precedence `Request/Turn Override` -> `Workflow/Agent Revision` -> `Tenant/Org Default` -> `Platform Default`, strictly clamped/bounded by the active `mandatoryPolicy`. A composer/launch control may set a preference only within the mandatory bound; out-of-bound input is rejected/clamped with a typed error, never silently accepted.
* **`mandatoryPolicy` (non-overridable server bounds):** allowed `ModelRegistry` providers/regions and `regulated` ZDR gates (`ADR-008`, `3.3.UR-04.2`), central capability/tool kill-switches and deny lists (`04`), minimum HITL approval elevation (`RFC-400`), and hard maximum token, spend, call-count, and duration ceilings (`3.3.PL-02`, `3.3.PL-03`, `RFC-005`). Lower-level preferences may **narrow** a ceiling but never weaken/exceed it. Conflicting or invalid `mandatoryPolicy` fails closed with an explicit configuration error — never `{}` / unrestricted fallback.
* **Run-lifecycle policy change semantics:** immutable historical revision records are kept in `RunStore` (`RFC-501`) for attribution, while live `mandatoryPolicy` is re-evaluated at every subsequent step/action boundary (model call, tool invocation, HITL resume, or retry) so emergency tool revocations, tightened HITL approvals, or disabled providers take effect immediately on new, running, and paused runs. The Run Inspector / approval surfaces must therefore re-check policy on resume/retry rather than trusting the pinned launch-time snapshot.
* **Effective-Configuration View (`3.6.PL-05` / `3.6.PL-19`, normative):** Backstage surfaces the resolved effective settings for a run (and, at launch, for a profile/revision) as one row per setting with exactly `{ effectiveValue, sourceLayer, lockedByPolicy, lockReason }`:
  * `effectiveValue` — the value actually enforced for that setting on that run/turn (post-clamp, post-kill-switch);
  * `sourceLayer` — which layer supplied it, one of `Request/Turn Override` | `Workflow/Agent Revision` | `Tenant/Org Default` | `Platform Default` | `mandatoryPolicy` (when the value is the mandatory bound itself);
  * `lockedByPolicy` — `true` when the effective value is pinned by `mandatoryPolicy` and cannot be overridden by any lower layer (including `Request/Turn Override`);
  * `lockReason` — a short, non-sensitive reason naming the governing bound (e.g. `mandatoryPolicy: maxOutputTokens ceiling (3.3.PL-03 / RFC-005)`, `mandatoryPolicy: tool kill-switch (04)`, `mandatoryPolicy: regulated ZDR gate (ADR-008 / 3.3.UR-04.2)`), never a secret or raw policy secret.
  * **Visibility gate:** the view (including `lockReason` detail and any private parameter values) requires `profile:inspect_config`; callers without it receive only the minimized/redacted view (effective values that are not sensitive, without internal wiring or secret-adjacent detail). The view MUST NOT expose secrets or restricted configuration — no credentials, tokens, `secretRef` targets, or unredacted prompt/private-parameter content — and every value passes the `RedactionEngine` (`ADR-008`) before serialization. `RunStore` (`RFC-501`) turn provenance and this view agree field-for-field.
* **Preference Inheritance, Nested Merges & Policy Boundaries (`Administration Finding #6`; `3.6.PL-11`, `CD-14`):**
  * **Tri-State Provenance & Reset:** Each row of the Effective-Configuration View carries provenance `inherited | user-selected | locked-by-policy` alongside `effectiveValue`, `sourceLayer`, `lockedByPolicy`, and `lockReason`. `inherited` means the value comes from the highest applicable default layer (`Tenant/Org Default` or `Platform Default`); `user-selected` means an explicit `Request/Turn Override` or profile preference supplies it; `locked-by-policy` means `mandatoryPolicy` pins it. An explicit **reset-to-inherited** action removes the user's override key so the setting returns to `inherited` and tracks subsequent default updates.
  * **Former-Default Preservation & Nested Merges:** A value explicitly saved by a user — even when equal to the then-current default — is recorded as `user-selected` and MUST NOT be silently overwritten when an administrator later updates `configurableDefaults`; only untouched (`inherited`) keys track subsequent default updates. Nested objects merge deterministically by key: omitted keys inherit from lower layers, explicit `false` or `null` overrides lower-layer defaults, and schema-version migrations validate strictly, failing closed (`CD-14`) on unknown keys or invalid values.
  * **No Hidden-Control or Unreviewed-Prompt Bypass:** Hidden UI controls or translated labels are NEVER authorization checks. UI-hidden form fields MUST be stripped/redacted server-side for unauthorized viewers (a UI-hidden field is never an ACL). Server-side schema validation rejects unknown keys and ensures defaults cannot inject unreviewed system prompts, bypass redaction (`3.3.PL-05`), or relax `3.6.PL-15` preview/sandbox constraints. Visual (presentation-only) preferences update UI presentation immediately, whereas `mandatoryPolicy` updates enforce live at every run step boundary (`03 §Run-Lifecycle Policy Change Semantics`).


### Curated Model Controls, Scope Pinning & Honest Dispatch Provenance in Run Inspector (`3.6.PL-05`, `RFC-200`, `ADR-008`, `RFC-501`)

> **Normative — UI selects option IDs, server resolves:** Backstage UI (and direct API callers) select only stable, versioned **option IDs** declared in `DefinitionManifest` (`RFC-200`, see `01`) — never raw provider JSON blobs. `ModelExecutor` (`03`) resolves IDs server-side via the versioned `ModelRegistry` capability mapping (`ADR-008`), validating every mapped parameter and any direct API override against the target model's `ModelRegistry.supportedParameters` allowlist, `mandatoryPolicy`, and cost/token ceilings (`3.3.PL-02`, `3.3.PL-03`, `RFC-005`) before dispatch. UI hiding/ordering never authorizes or resolves a parameter (see Granular Profile Permissions above).

* **Launch & composer surface:** Controls render from the pinned revision's curated definitions with their declared scope `turn | run | session | schedule`. A removed/invalidated option surfaces `INVALID_CONTROL_OPTION` and requires an explicit valid replacement — the composer never silently substitutes another option or default. Conflicting controls targeting the same underlying provider parameter are rejected at manifest validation/preflight, so the UI never has to disambiguate them.
* **Run Inspector honest provenance (`3.6.PL-05`):** For each model call, the Run Inspector displays the per-call `RunStore` (`RFC-501`) record `{ requestedOptionId, resolvedProviderParams, supportStatus: 'applied' | 'unsupported_by_model' | 'downgraded_on_failover' | 'rejected_by_provider' }` exactly as recorded by `ModelExecutor` (`03`) during `ModelRegistry` failover (`3.1.PL-06`) or provider dispatch — including the candidate model and whether failover degraded it. The Inspector MUST NOT claim a control took effect merely because it was selected in the UI; `applied` is shown only when `supportStatus` is `applied`, and `unsupported_by_model` / `downgraded_on_failover` / `rejected_by_provider` are surfaced honestly (subject to `profile:inspect_config` / redaction for `resolvedProviderParams` detail).
* **Chronological activity tree & non-masking collapse rules (normative, additive; `3.6.PL-05`):** alongside the pinned `graphIR` DAG, the Run Inspector pairs an expandable chronological activity tree `workflow run → node attempt → child workflow/subagent → tool call → result/artifact`, each node carrying a stable ID, timestamps, outcome state (`running` / `completed` / `skipped` / `failed` / `cancelled` / `awaiting_approval`), retry counts, and `PermissionsService`-gated deep links to child runs and OTel traces. Invariants: (a) collapsed/grouped summaries MUST never hide failures, retries, or pending human approvals — such nodes stay badged at the collapsed level; (b) a child run MUST be explicitly badged when it is still active, its output was truncated, or its result was not incorporated into the parent; (c) model-generated intent labels are strictly untrusted display descriptions, never verified evidence that a tool executed (`3.3.PL-20`).
* **Run-pinned sanitized visualization IR projection (`3.6.PL-05`, normative, additive; WB1):** alongside the run-pinned `graphIR` digest (`manifestDigest`, `handlersDigest`, `activeRevisionId`, `3.1.PL-05` / `RFC-200`), `RunStore` (`RFC-501`) MUST retain a sanitized visualization `graphIR` projection carrying stable node/edge IDs, labels, and worker/build identity (`WorkerDeploymentIdentity`, `RFC-200`) without executable code or secrets, so historical runs remain inspectable even after old deployment code is retired. The Run Inspector renders this retained projection for historical runs — NOT the latest workflow registration — and displays any permitted mid-run migration marker (e.g. the ADR-017 upgrade banner `"Workflow state upgraded from vX to vY"`) pinned to the `graphIR` actually executed.
* **Occurrence-keyed DAG projections, skip reasons & edge-taken provenance (normative, additive; `3.6.PL-05`; WB2):** DAG node/edge runtime projections MUST be keyed by composite occurrence identity `(logicalRunId, activeRevisionId, nodeId, executionPath, iteration, attempt)`, supporting bounded loops, retries, parallel branches, child workflows, and `continueAsNew`. Node projection states explicitly distinguish `not_reached`, `running`, `waiting`, `completed`, `failed`, `skipped` (with explicit skip reason `branch_not_taken` | `upstream_skipped` | `error_route_not_taken`), and `unknown_incomplete_projection`. An edge is highlighted as taken ONLY when the runtime recorded that outgoing route/port (`nextPort`); engine completion status is rendered separately from business outcome, and timeline ↔ graph selection is bidirectional (selecting a timeline event highlights the occurrence-keyed node/edge, and vice versa).
* **Expandable loop/child containers & OSS layout stability (normative, additive; `3.6.PL-05`; WB6/WB8):** the DAG visualizer renders bounded-loop containers (`.repeatUntil()`) and child workflows as expandable sub-views rather than flattening every iteration by default. Graph layout uses an open-source layout engine (`ELKjs` or `Dagre`, zero proprietary Enterprise plugin dependencies) decoupled from React Flow rendering, preserves stable node coordinates as live SSE events arrive (no layout thrash), and supports fit-to-view, node search, and collapsed groups alongside the keyboard/tabular accessibility view below (large-graph virtualization remains deferred by `DF-22`).
* **Pinning across HITL resume & schedules:** The Inspector shows the pinned option ID/mapping from the run/turn snapshot. Changing a workflow's default while a run is paused at HITL (`RFC-400`) does not alter resumed steps — the Inspector continues to show the pinned choice after resume. Unattended schedules (`3.1.PL-08`) show their explicit schedule-configured option, never an interactive user's preferences.

### Auxiliary Egress, Failover & Reopened-Context Isolation Surfacing (normative, `3.6.PL-05`, `3.1.PL-06`, `3.3.PL-02`, `ADR-008`, `3.3.PL-05`, `RFC-201`, `RFC-501`)

> **Normative — the control plane surfaces governance truth, never overrides it:** the Run Inspector (`3.6.PL-05`) and Effective-Configuration View display the same durable `RunStore` (`RFC-501`) provenance that `ModelExecutor` (`03`) recorded for **every** auxiliary inference path (title/summary generation, retrieval-query rewriting, context compaction, embeddings/reranking, safety/guardrail classifiers, sub-agent delegations, evaluation judges), not only primary turns. UI presets and filter toggles are presentation conveniences and never the egress enforcement point.

* **Visible degradation and blocked work:** every omitted optional auxiliary task (no policy-eligible model or denied `capability_or_model:invoke` under `RFC-201`) appears in the Inspector as its `omittedAuxiliaryTasks[]` record (deterministic fallback used, attempted destination, reason code); every failover destination, blocked run (`NO_ELIGIBLE_MODEL` / `CONTEXT_CLASSIFICATION_MISMATCH`), and required-step failure appears as an explicit run/error notice — never a silent substitution. Values shown pass the `RedactionEngine` (`ADR-008`) and the `profile:inspect_config` visibility gate (see Effective-Configuration View above).
* **Reopened-session / resumed-run isolation:** reopening an existing conversation or resuming a run whose original model became unavailable surfaces any blocked replay (`CONTEXT_CLASSIFICATION_MISMATCH` when the fallback destination's policy/classification ceiling is below the existing context, `NO_ELIGIBLE_MODEL` when no eligible destination can carry the full context) with the attempted destination and the `RunStore` record. Interactive user confirmation (e.g. accepting a suggested fallback in the composer) cannot override organizational `mandatoryPolicy` — the control plane offers only destinations the server-side policy already permits, and `strictPinning: true` keeps the pinned model pinned.

### Revision Promotion/Rollback — Pre-Activation Validation, Optimistic Concurrency & Non-Rewind Semantics (`3.6.UR-05`, `SD-21`, `RFC-200`, `RFC-201`, `RFC-002`, `RFC-501`)

> **Normative — release/rollback surfaces (no new ADR/RFC, no renumbering):** Staged rollout and rollback governance boundaries stay open under `3.6.UR-05` / `SD-21` (Stage 3/4 deferred as `DF-26`). This section governs only invariants any revision promotion or rollback (`activeRevisionId` switch, e.g. `POST /api/agent/workflows/:id/rollback`) MUST satisfy. The immutable `DefinitionManifest` / `AgentDefinition` revision (`3.1.PL-05`, `RFC-200`) is distinct from mutable live references (`production` alias / `activeRevisionId`, logical `ModelRegistry` role `ADR-008`, live knowledge corpora, live `mandatoryPolicy`).
>
> **Release/validation readiness gate:** Backstage Run Inspector (`3.6.PL-05`) and profile catalog/editor surfaces must pass the compound Models & Agents parity scenario `E2E-MA-01` (see `07` §Cross-Cutting Integration Scenario: Models & Agents Governance (`E2E-MA-01`)) before launch — the pinned-revision, live-revocation, stale-control, required-dependency, governed-fallback, and auxiliary-egress invariants must hold identically via Backstage UI, direct REST API, and unattended triggers. A surface that has not passed `E2E-MA-01` end-to-end is not release-ready; partial pass on one entry surface does not satisfy another.

* **Pre-activation validation (fail-safe, live revision preserved):** Before any `activeRevisionId` switch, validate referenced dependencies resolve (required prompts/skills/tools present, pinned digests verified — a deleted/missing required tool fails validation), current live `mandatoryPolicy` permits the revision, `ModelRegistry` eligibility holds, compatibility holds, and required evaluation gates passed. On failure: reject the switch and preserve the existing live revision unchanged.
* **Optimistic concurrency (`expectedActiveRevisionId` / ETag, `409 Conflict`):** Promote/rollback requests MUST carry `expectedActiveRevisionId` (or `If-Match`/ETag over `activeRevisionId`); the control plane compare-and-swaps. On stale `expectedActiveRevisionId`, return `409 Conflict` (mapped to `ConflictError` per §HTTP Boundary Error Mapping) without overwriting newer production changes. Surfaces expose the current `activeRevisionId`/ETag for safe retry.
* **Promoter access ≠ caller access (`RFC-201`):** Holding `profile:promote` during promotion/rollback does not grant or prove caller access — every eventual caller is still authorized independently at execution time (`RFC-201`, `capability_or_model:invoke`, `RFC-400`, `ADR-008`). A promoter readable bound source never authorizes a caller to read it.
* **Non-rewind rollback semantics:** Rolling back `activeRevisionId` governs **future runs** (or explicitly migrated runs under `3.6.UR-05`); it is **not** a Temporal workflow rewind (`RFC-002`) and does **not** undo external side effects already executed. In-flight and paused runs continue under their pinned revision while still enforcing live `RFC-201` permissions, kill switches (`04`), `mandatoryPolicy`, and HITL approvals (`RFC-400`) at every subsequent step (including on resume from a HITL pause).
* **Per-run provenance surfaced, retention & erasure:** The Run Inspector / provenance surfaces display the per-run/call `RunStore` (`RFC-501`) resolution record (prompt/skill hashes, tool descriptor/schema versions, logical role + resolved `ModelRegistry` deployment ID, effective parameter/control choices, approved context references). Revision history and `RunStore` provenance are subject to retention/erasure governance: erased user/context references may be redacted/tombstoned without breaking structural audit logs or revision digests. A pinned required dependency that was deleted fails closed (`MISSING_PINNED_DEPENDENCY`) — never substitute the current version and claim the historical revision ran; a revoked tool / active kill switch (`04`) blocks use even on a run pinned to an older revision.


### Catalog & Inspector History Separation — Configuration History vs. Run Audit Evidence (`3.1.PL-05`, `RFC-200`, `RFC-501`)

> **Normative — three histories, visually distinct (Extensibility Finding #3; no new ADR/RFC, no renumbering; launch scope unchanged):** Backstage catalog and inspector views MUST NOT collapse the three distinct histories below into a single undifferentiated timeline. Each history answers a different question, is stored in a different authority, and carries different guarantees — conflating them invites the false conclusion that viewing or restoring a version reproduces or reverses a run.

* **Three visually distinguished histories (normative):**
  1. **Artifact/text version history** — the immutable revision snapshots of the artifact text (agent/workflow definition, prompt pack, skill bundle, capability pack) under their Release Identity (`3.1.PL-05`, `RFC-200`; see `04 §Composite Release Identity & Release Snapshots`).
  2. **Configuration & access-grant change history** — changes to `configurableDefaults`, `mandatoryPolicy` version references, sharing audience / access grants (`profile:manage_policy`, `RFC-201` / `RFC-400`), and `secretRef` / secret-version reference pins (references only — never secret values).
  3. **Immutable run audit evidence** — the per-run/call `RunStore` (`RFC-501`) record of what actually executed: pinned revision, resolved model deployment ID, effective runtime configuration, tool/skill/schema versions actually used, approvals, and side-effect records.
  Surfaces MUST present these as visibly distinct views — separate tabs/panels, headings, and provenance labels (e.g. "Artifact versions", "Configuration & access changes", "Run audit evidence") — so a viewer can tell at a glance which authority a given entry comes from.
* **Version history is not execution replay or side-effect rollback (normative):** version-history and configuration-history views MUST NOT be presented as a complete execution replay or as a side-effect rollback mechanism. Every version-history / restore surface MUST carry an explicit, operator-visible notice that (a) restoring an earlier version is a new authorized change governing **new runs** (see `02 §Rollback as a New Authorized Change`), (b) it does not undo external side effects, recall disclosed credentials, or guarantee identical LLM outputs, and (c) actual execution evidence for any past run is available only in the immutable `RunStore` audit evidence (history 3), linked from the revision entry where a run is referenced.
* **Cross-linking, not merging (normative):** revision and configuration entries MAY link to the runs that executed under them (and run evidence MAY link back to the Release Identity and configuration versions in force), but the linked views remain separate: following a link never rewrites, re-labels, or completes the version history with run outcomes, and a run's `RunStore` evidence is never edited retroactively to match a restored version. Visibility of all three histories respects the existing gates — `profile:inspect_config` for unredacted configuration detail and `RedactionEngine` (`ADR-008`) scrubbing — and none of them may expose plaintext secret values (only `secretRef` / secret-version references, per `04 §Composite Release Identity`).


### Working Draft Editor & Proposal Surfacing (Backstage UI, `3.6.PL-05`)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Findings #2–#7); builds on 05 §Run-Linked Working Drafts -->

> **Normative — UI surfaces verified server state, never model claims:** the editor renders only server-authoritative draft revision state (`05`); a model's description of an edit is not shown as success.

* **Markdown-first editor:** Markdown with preview as canonical view (rich-text rendering is a projection); safe rendering/link/image policies, keyboard/assistive-technology editing and error feedback, and explicit lossy-conversion warnings (never present a degraded conversion as full fidelity).
* **Proposal-with-Diff approval card:** AI proposals render as a diff bound to `(draftId, pageId, baseRevision, targetAnchor/rangeHash, expectedText)` with **Apply/Discard**; out-of-selection/multi-section proposals are held for explicit confirmation. The card shows which document changed and the verified outcome after apply.
* **Conflict & lifecycle states:** stale-revision/mismatched-target writes surface a `409`-mapped conflict state with refresh/review or explicit rebase options and untouched-content confirmation — never silent overwrite. If live collaboration is later enabled, surface `connected / saving / saved / conflicted / offline` with server acknowledgements; unsaved/conflicting work is never reported as saved.
* **Honest context & attachment surfacing:** the composer/response card distinguishes `attached` vs. `tool-read` vs. `actually included`, shows `(draftId, pageId, revision)` and handling mode (`full`/`excerpt`/`on-demand tool read`/`omitted`), token-budget/truncation warnings, and `restricted/unavailable` placeholders for attachments the viewer cannot access (no leaked title/snippet). Drafts are labelled `unverified` with ownership/source/lifecycle, never promoted silently to canonical docs or memory.

### Observability Plugin Surface & Usage Read API
<!-- Source: incoming/_AGENT_Q_AND_A.md (Question 1) -->

* **Dedicated Observability Plugin Support:** The control plane must expose a clean, queryable read surface over the structured `UsageSink` (`usage_records`) so a dedicated Backstage frontend/backend plugin (e.g., `plugin-ai-observability`) can render org-wide spend, token efficiency ratios, and budget-burn alerts without scraping raw run-step logs.
* **Multi-Dimensional Aggregation:** The control plane API must support filtering and aggregating usage records by `agentId`, `workflowRef`, `node`, `modelRef`, `purpose` / `model_tier`, team/ownership, and time window, returning recorded `estimatedCost` by default (ADR-009 / RFC-005) with an optional read-only simulated `repriceWithCurrentRates` mode. The historical phrase "applying the config-driven pricing map at query time" in this bullet is reconciled by ADR-009: query-time pricing is simulation only; execution-time metering with immutable `rateCardVersion` snapshots is authoritative (`3.7.PL-08`).

### Metering Population, Coverage States, Point-in-Time Attribution & Role-Tiered Views (`Administration Finding #1`; `3.6.PL-10`, `3.6.PL-09.1`, `3.7.PL-08`, `3.7.PL-09`; normative, no renumbering)

> **Normative — logical-attempt metering, honest coverage, point-in-time attribution, tiered views:** the Usage/Cost Read API (`3.6.PL-10`) queries the canonical `FinOpsLedgerEntry` (`agent_finops_ledger`) and its `usage_records` read projection (ADR-009 / RFC-005; `07` owns the canonical schema). `agent_finops_ledger` is durable across both `RunStore` and `SessionStore` retention/deletion: deleting or expiring a session/conversation MUST NEVER delete, mutate, or retroactively alter historical FinOps token/cost totals, including detached subagent runs (`rootRunId`) and failed/aborted compaction attempts. All four subsections below apply to every aggregate and UI rollup returned by this surface; no surface may re-derive cost from raw run-step logs.

* **Attempt-Level Population & Stream Reconciliation:** `usage_records` is a read projection over the canonical `FinOpsLedgerEntry`, metered per **logical provider-call attempt** (`logicalAttemptId` / `step_execution_id`; dedupe key `(tenantId, workflowId, runId, stepId, logicalAttemptId)`, `ON CONFLICT DO NOTHING`) across interactive turns, stateless calls, background tasks (`purpose`, `model_tier`), retries, and failed/cancelled calls — never once per saved assistant message. Within a streamed attempt, repeated or cumulative usage chunks MUST reconcile idempotently (final provider usage overwrites interim chunk estimates; repeated chunks never double-count; failed/cancelled calls lacking usage settle as `UNKNOWN`, never `0`).
* **Three-State Coverage (`known` / `partial` / `unknown`) & Disclosure:** Aggregations and UI rollups MUST propagate `known`, `partial` (e.g., partial token fields, or multi-call runs where a subset of attempts is `UNKNOWN`), and `unknown` coverage states plus `unknownAttemptCount` / `partialAttemptCount` alongside observed totals — never coercing missing usage to `0` — and MUST surface data lag, retention window, time zone, and excluded traffic scope on every aggregate.
* **Point-in-Time Team & Cost-Center Attribution:** Settle records MUST snapshot `ownerGroupRefAtSettle`, `catalogEntityOwnerAtSettle`, and `costCenterIdAtSettle` at execution time. Read-API team/cost-center filters MUST default to **point-in-time attribution** (and explicitly label any optional current-membership filter) so team moves or Catalog `spec.owner` changes never silently rewrite historical spend.
* **Scope Labeling (`visibleBranchCost` vs. `totalRunCost`):** Usage/Cost Read API responses MUST distinguish `visibleBranchCost` (selected active branch only) from `totalRunCost` (all billable logical attempts across retries, discarded/regenerated branches, child workflows `3.2.PL-06`, and background embeddings/compaction) alongside `known`/`partial`/`unknown` coverage.
* **Trusted Server Attribution, Late-Arrival Windows & Small-Group Suppression Disclosure:** Attribution (`tenantId`, `userId`, `ownerGroupRef`, `catalogEntityOwner`, `costCenterId`) MUST be bound at trusted server boundaries (`ModelExecutor` / `CapabilityGateway`, ignoring client headers) and snapshotted immutably; late-arriving usage reports (`reportedAt > windowEnd`) MUST anchor to `occurredAt` with an explicit `lateArrivalAdjustment` flag; suppressed team aggregates MUST return `COHORT_BELOW_THRESHOLD` when `minCohortSize` (`>= 5`) applies.
* **Role-Tiered Views & Anti-Leaderboard / Small-Cohort Privacy:** Gate views under distinct permissions: `usage:read:self` (personal usage), `usage:read:team` / `usage:read:org` (aggregate usage — the group filter parameter is NEVER authorization alone), `3.6.PL-09.1` operator fleet health (worker/queue health + `UNKNOWN`-rate/burn alerts without prompt/transcript access), and bounded admin transcript inspection (`06` §Granular Profile Permissions, L269 — explicit elevated audit/support permission, `RedactionEngine`, `AuditLogSink`; does not imply usage-aggregate access). Prohibit individual employee usage rankings/leaderboards in V1 and enforce a configurable minimum-cohort suppression threshold (`minCohortSize`, default `≥ 5` active principals) on group-filtered aggregates.
### Analytics Grain, Duration & Saved-View Guardrails (`3.6.PL-10`, `DF-22`; `Roadmap Finding #4`, normative, no renumbering)

> **Normative — aggregate at grain, decompose wall-clock, never inherit view authority:** the rules below apply to every usage/cost and operational aggregate and UI rollup returned by this surface; they complement the preceding section and do not change any requirement ID.

* **Pre-Join Grain Aggregation & Grand-Total Deduplication:** every read query MUST aggregate each fact at its canonical grain before joining — `run`, `logicalAttemptId`, `toolCall`, or `EvalScore` — so a `1:N` join across tool calls or quality scores never multiplies recorded model cost, and a grand total never double-counts across overlapping group memberships (deduplicated at the `logicalAttemptId` grain). Each measure MUST report its own population with per-measure `known` / `partial` / `unknown` / `unscored` coverage disclosure, never coercing missing or unscored observations to `0` or `pass`.
* **Wall-Clock Decomposition & Mergeable Percentiles:** end-to-end `runWallMs` MUST decompose into `activeExecutionMs` vs. `queueWaitMs` / `hitlApprovalWaitMs`, computed with monotonic bounds (`max(end) − min(start)` across parallel branches) and never by summing parallel child/step durations (`3.2.PL-06`). Percentiles (`p50` / `p95` / `p99`) MUST be computed from underlying observations or mergeable approximations, never by averaging per-group percentiles.
* **Non-Authoritative Cached Reporting & Bounded Queries:** cached reporting rollups are non-authoritative relative to the canonical `FinOpsLedgerStore` (`3.7.PL-09`) — budget enforcement always reads the ledger — and high-cardinality drill-down MUST run bounded PostgreSQL queries (`LIMIT` / keyset pagination), never unbounded metric scans.
* **Post-Launch Saved Views & Exports (`DF-22`):** custom/configurable analytics builders, saved/shared views, and CSV/JSON exports are deferred with `DF-22`. If enabled post-launch, saved views persist filter/dimension definitions only (never author authority), display effective per-widget filter overrides, and re-evaluate the **current viewer's** `usage:read:*` RBAC and `minCohortSize >= 5` at query, drill-down, and export time (`3.7.PL-06`) with privileged exports recorded in `AuditLogSink` (`3.7.PL-05`). Acceptance checks: `07 §Roadmap Finding #4 Acceptance Checks`.


### Backstage Configuration Surface for Redaction (`ai.redaction.*`)
<!-- Source: incoming/_AGENT_Q_AND_A.md (Question 2) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 / OWN-03 are resolved. Operator-supplied `keyPatterns` / `valuePatterns` compile into the shared `RedactionEngine` under the widen-never-weaken rule: they may only add restrictions on top of the mandatory non-overridable baseline, and any weakening rule fails boot validation (CD-14).

* **App-Config Schema (`config.d.ts`):** Expose `ai.redaction` in the Backstage backend plugin's configuration schema so operators can supply additional `keyPatterns` and `valuePatterns` via `app-config.yaml` without modifying code, while enforcing the immutable built-in pattern floor at startup.

### Capability Category Extensibility (The Module Contract Pattern)
<!-- Source: incoming/_AGENT_Q_AND_A.md (Section 4) -->

* **Core Extensibility Invariant:** Modules self-register through typed Backstage extension points in `core-node`, and core never switches on provider identity at runtime. Adding a new provider for an existing category (e.g., a Grafana driver for observability or feature flags) must require **zero core PRs** and zero core config knowledge; third-party modules read their own config namespace (e.g., `ai.featureFlags.grafana.*`) via `coreServices.rootConfig`.
* **v1 Shortcoming (Closed Provider ID Unions):** Closed union types like `VcsProviderId = 'github' | 'gitlab' | 'bitbucket' | 'azuredevops'` block third-party providers. All driver `providerId` fields in `core-node` must be widened to open `string` (or `string & {}` for autocomplete) with runtime map lookups.
* **Five-Artifact Anatomy per Capability Category:**
  1. **Driver Contract (`core-node/src/@types/<category>.ts`):** Provider-neutral I/O using shared primitives (`ServiceActor`, `TimeRange`, `EntityFilterShape`) and open `providerId: string`. Unsupported operations must surface as typed `limitations` in results rather than optional methods or silent empty arrays.
  2. **Extension Point (`core-node/src/extensions.ts`):** Typed `registerDriver(driver)` interface registered via `createExtensionPoint`.
  3. **Capability Module (`plugin-ai-core-backend-module-<category>`):** Translates registered drivers into uniform tools and pushes them to `toolExtensionPoint.addTool()`.
  4. **Driver Module (`plugin-ai-<category>-<provider>`):** External or internal Backstage backend module that instantiates and registers the concrete driver.
  5. **Contract Test Suite (`core-node` `test-utils`):** Reusable Vitest suite verifying every driver against the category contract.
* **Explicit Non-Goals (Guardrails):**
  * **No Runtime Extension Point Escape Hatches:** Do not expose a generic "define your own extension point" API; arbitrary dynamism breaks audit, allow-list, and effect-gating guarantees.
  * **No Config-Driven Tool Generation:** Do not generate tools dynamically from YAML/JSON schemas, as this moves type safety out of the TypeScript compiler and into runtime config validation.

### Inert Drafts, Isolated Validation & Digest-Bound Admission in the Control Plane (`3.1.PL-11`, `SD-18`, `SD-11`, `CD-14`)

> **Normative — authoring is inert, activation is frozen (Extensibility Finding #2; no new ADR/RFC, no renumbering):** this section binds the `04` registry rules to the Backstage control-plane surface. The control plane MUST NOT execute user- or admin-supplied code (`exec()`, dynamic module evaluation, runtime package installation) inside the Backstage backend or Temporal worker processes — including during save, schema inspection, or when an item is marked `inactive` — and MUST NOT mutate the executable registry after the `CD-14` startup freeze. All executable drivers and Backstage plugins are compiled, dependency-locked, code-reviewed, and registered during startup prior to that freeze.

* **Inert draft/admission separation (`3.1.PL-11`, `SD-18`):** saving or importing a declarative capability pack (`3.1.PL-11`) or skill bundle (`SD-18`) via Backstage UI or REST stores inert data only (draft revisions / metadata inventory), never executes top-level hooks, never installs dependencies, and never grants production authority. Drafts are labelled `unverified` and are never promoted silently to canonical or runtime state.
* **Isolated validation, digest-bound evidence (`SD-11`):** any test or verification execution of candidate code/packs runs only in an isolated environment (`SD-11` — delegated hardened container / organization-approved isolated runner per ADR-011, never inside the Backstage control-plane process), with review/test evidence bound to the exact immutable artifact digest and configuration before promotion/activation.
* **Controlled admission reconciled with `CD-14`:** any future design that admits versioned declarative definitions or pre-registered adapters after boot MUST reconcile explicitly with `CD-14` via controlled admission (pre-activation validation, digest-bound evidence, `SD-18`/`RFC-003` gates, redeploy/restart of the frozen registry as the activation path) — never by mutating shared runtime state or leaving un-reverted hooks active upon disable/rollback. Disabling or rolling back an extension removes its enablement metadata only and leaves no lingering background tasks, route registrations, or runtime state mutations; the Run Inspector surfaces enablement/disablement state honestly without implying runtime code load/unload occurred.

### Skill Bundle Visibility in Backstage (normative, Extensibility Finding #8; `SD-18`, `3.1.PL-11`; no new ADR/RFC, no renumbering; launch scope unchanged)

> **Normative — the control plane surfaces skill provenance and trust, never upgrades it:** at launch, skills remain workflow-authoring primitives bound in code/agent definitions; this section does not resolve `SD-18`'s open distribution/executable-profile questions. Backstage MUST display each skill bundle's governance metadata so a reviewer can distinguish centrally curated/reviewed bundles from local/unreviewed or personal draft skills at a glance. Visibility is subject to the existing `profile:inspect_config` gate and `RedactionEngine` (`ADR-008`) scrubbing.

* **Required visibility fields:** for each skill bundle, Backstage MUST display its source/provenance, owner, purpose, revision/digest, trust tier, declared capability requirements, and execution compatibility — exactly as recorded at admission, never upgraded or inferred from a colliding name.
* **Provenance & namespace isolation:** a local/unreviewed repository skill MUST be displayed with its own provenance/trust tier and MUST NOT be presented as shadowing, overriding, or inheriting the trust level of a centrally curated/reviewed bundle with the same name; personal/agent-authored drafts (`SD-18`) are labelled `unverified` with their `expected_version_id` concurrency state and are never shown as shared/organizationally activated before `SD-18` review-gate admission.
* **Declarative-only surfacing:** Backstage MUST surface that skill metadata, descriptions, and bundled scripts are inert declarative files — never overriding system/platform policy and never granting tool/execution permissions (tool authorization remains exclusively with `CapabilityGateway`, `3.4.PL-02` / `RFC-400`) — including the pinned snapshot digest and per-read re-authorization status recorded in `RunStore` (`RFC-501`) for the selected/loaded/unavailable-revoked states.

### Operator Config Overrides for Agent Provider Policies
<!-- Source: incoming/_AGENT_Q_AND_A.md (Section 6) -->

* **Installation-Level Provider Overrides (`ai.agents.<id>.providers`):** Expose a Backstage `app-config.yaml` surface allowing platform operators to restrict or override the allowed provider IDs per category for any registered agent without modifying workflow code.

### Backstage App-Config Surface for Model Pricing
<!-- Source: incoming/_AGENT_Q_AND_A.md (Usage Table Add) -->

* **Config-Driven Pricing Map (`ai.pricing.*`):** Expose a model pricing map (`modelRef -> $/1K input/output tokens`) in the Backstage `app-config.yaml` schema so operators can update provider token rates without database migrations or code deployments.

### Non-Blocking Webhook/API Gateway & Duplicate Ingestion Guard
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Concurrency & Lifecycle Flaws) -->

* **Immediate Acknowledge (`202 Accepted`):** Incoming workflow triggers (REST endpoints, Backstage UI actions, Slack/chat webhooks) must immediately validate, enqueue/start the Temporal workflow, and return a `runId` without waiting for LLM completion.
* **Webhook Deduplication:** Gateway endpoints must enforce delivery-ID / idempotency-key deduplication so upstream webhook retries (e.g., Slack or GitHub retries on slow responses) never spawn duplicate workflow runs.

### Transparent Execution Streaming & Approval APIs
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Autonomy & UX Design Flaws) -->

* **Live Progress & Trace Visibility:** The control plane's SSE/REST run-status endpoints must expose lightweight, structured execution summaries—including active step status, tools invoked, and resources/files touched—so Backstage UI consumers can render transparent progress timelines instead of silent loading spinners.
* **Approval Resolution Endpoints:** Expose authenticated Backstage API endpoints allowing authorized users to inspect pending tool-approval payloads and submit approve/reject decisions that signal the waiting workflow.

### Backstage Governance, Approval UI & Catalog Resolution
<!-- Source: incoming/AGENT_RECONCILIATION_CONTROLLER_KAZI.md -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the approval UI, digest-stamped approval recording, iteration inspection, and separate publication authorization below are normative launch scope per RFC-007 §2.8; Catalog context is never an authorization grant.

* **Catalog Context Without Implicit Authorization:** Use the Backstage Software Catalog to resolve repository URLs, entity metadata, and team ownership for a goal, but never treat catalog metadata alone as an authorization grant.
* **Human-in-the-Loop Contract Approval & Audit UI:** Expose Backstage backend APIs and frontend views for:
  * Reviewing drafted `GoalRevision` proposals, unresolved specification gaps, estimated cost budgets, and dangerous commands.
  * Recording explicit cryptographic/identity-stamped approvals (`approvedBy`, `approvedAt`, `contractDigest`) before execution begins.
  * Inspecting iteration history, predicate verdicts, evidence artifacts, degraded-isolation warnings, and terminal stop reasons (`converged`, `stuck`, `over_budget`, `error`, `cancelled`).
* **Separate Publication Authorization:** Require independent Backstage permission checks and/or human approval gates before promoting a verified candidate patch to a PR merge or production deployment.

### HTTP Boundary Error Mapping (`@backstage/errors`)
<!-- Source: incoming/CODING_STANDARDS.md (Section A.1) -->

* **Centralized Controller Error Translation:** All REST and SSE controller endpoints in the Backstage backend plugin must translate internal domain `ErrorCode` values into typed `@backstage/errors` classes via a single explicit mapping utility/switch at the HTTP boundary so status codes and error serialization stay uniform:
  * `invalid_input` -> `InputError` (HTTP 400)
  * Missing resource / missing checkpoint -> `NotFoundError` (HTTP 404)
  * Stale approval state / optimistic concurrency race condition -> `ConflictError` (HTTP 409)
  * Permission rejection / RBAC policy block -> `NotAllowedError` (HTTP 403)
* **No Raw HTTP Coupling Inside Core:** Core domain packages must never import `@backstage/errors` or hardcode HTTP status codes; translation happens strictly at the Backstage control-plane API boundary.

### Backstage Error Middleware Integrity (`MiddlewareFactory`)
<!-- Source: incoming/CODING_STANDARDS.md (Section A.2) -->

* **Centralized Error Middleware:** The Backstage backend router must mount `MiddlewareFactory.create({ config, logger }).error()` as its sole terminal error handler.
* **No Manual `500` Responses in Controllers:** Express route handlers and controllers must **never** catch unhandled system exceptions to manually construct or return `500` JSON status objects. After mapping expected domain `ErrorCode` values to `@backstage/errors` classes (per Section A.1), all unexpected errors must bubble directly to Backstage's centralized error middleware so stack traces and internal diagnostics are safely sanitized.

### SSE Asynchronous Error Propagation (`AgentEvent` v2)
<!-- Source: incoming/CODING_STANDARDS.md (Section A.3) -->

> **Governing decision (ADR-010 / RFC-006):** The `AgentEvent` v2 error semantics below are absorbed into the canonical `run.error` `AgentStreamPart` variant (`{ code, messageKey, retryable, details }`, i18next-ready codes including `FINOPS_*`) — emitted before any mid-stream close or state transition; `AgentEvent` v2 is not itself the wire format.

* **Structured SSE Error Events:** Because HTTP status codes cannot be changed once a Server-Sent Events (SSE) stream has opened, runtime failures occurring mid-stream must be emitted as structured `AgentEvent` v2 frames with `type: 'error'`.
* **Required Error Event Payload:** Every SSE `type: 'error'` event must include the canonical `ErrorCode`, a sanitized client-safe message, and an explicit `retryable: boolean` flag so frontend clients know whether to reconnect/retry or surface a terminal failure.

### Backstage Frontend `ErrorApi` Discipline & Stream Drop Handling
<!-- Source: incoming/CODING_STANDARDS.md (Section A.4) -->

* **Never Abuse `ErrorApi` as a Logging Sink:** Backstage frontend components must **not** forward telemetry events, background diagnostics, or transient stream hiccups into Backstage's global `ErrorApi` (which triggers disruptive global toast banners).
* **Regional Status Components for Connection Drops:** Handle transient SSE/network connection drops locally within the workflow/chat UI using regional status alert components (with automatic reconnection/backoff state) rather than global fatal error modals.

### SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover
<!-- Source: incoming/CODING_STANDARDS.md (Section B.2) -->

* **`Last-Event-ID` Replay Handshake:** When an SSE client reconnects with a `Last-Event-ID` header (or cursor), the Backstage controller must query the durable run store and replay every persisted event recorded after that sequence ID.
* **Atomic snapshot+cursor reconciliation (normative, additive; `3.6.PL-02` / `RFC-006 §2.3–2.4`):** expired-cursor recovery (`CURSOR_EXPIRED` / `run.resync`; HTTP `410 Gone` on the stream endpoint) MUST return an atomic `(snapshotSeq, snapshotState)` pair — `snapshotSeq` is the durable sequence at which the snapshot was taken — together with monotonic tail events `seq > snapshotSeq`. Reconnecting clients deduplicate by `(runId, seq)` and MUST never miss or duplicate a terminal state; the snapshot and its tail are delivered as one atomic unit, never as a snapshot without its tail or a tail without its snapshot anchor. Stable event identity is `(runId, seq)` / `cursor`; stream snapshots are bounded in size, keeping ephemeral token deltas (`text.delta`) separate from durable operational records (see `06 §Real-Time SSE Event Broker` item 4).
* **Distinct transport vs. projection UI states (normative, additive; `3.6.PL-02`; WB3):** the UI distinguishes `disconnected` (transport lost), `reconnecting` (transport recovering), `projection_incomplete` (durable projection incomplete/unavailable), and `run_still_executing` (server run continues) — closing a browser tab or SSE viewer never cancels a server run. Best-effort SSE/UI stream events are NEVER a substitute for durable `AuditLogSink` records (`3.7.PL-05` / `RFC-400 §2.9`).
* **Seamless Replay-to-Live Transition:** Upon completing historical event playback, if the run's status is still `running`, the controller must immediately attach the open HTTP response stream to the active live-tail event hub without dropping or duplicating boundary events. If the run has already reached a terminal state (`completed`, `failed`, `cancelled`), close the stream cleanly after the final event.
* **Expired-Cursor Resync (Deploy Anywhere Finding #2):** Replay retention is bounded. If `Last-Event-ID` falls outside the retention window, the endpoint must not silently skip the missing span: it emits an explicit `CURSOR_EXPIRED` / `run.resync` boundary disclosure (RFC-006) carrying the earliest retained `seq` (or a canonical snapshot marker) and resumes from that boundary, so the client can render a declared discontinuity rather than a fabricated continuous history.
* **Ephemeral-Delta Gap Disclosure (Deploy Anywhere Finding #2):** If a Temporal worker crashed mid-token before committing a step, uncommitted ephemeral deltas were discarded (`partialOnFailure: 'discard'`, ADR-017); the reconnecting stream emits an explicit `run.resync` / step-boundary-reset disclosure for the skipped delta range anchored to the last committed `baseSeq`. The stream must never claim gapless recovery of uncommitted tokens.

### Mandatory `httpAuth` Identity Resolution & Zero Anonymous Fallbacks
<!-- Source: incoming/CODING_STANDARDS.md (Section E.1) -->

* **Eliminate All `'anonymous'` Identity Fallbacks:** Delete every hardcoded `'anonymous'` user fallback across the codebase. Every incoming API request must undergo strict, non-nullable identity evaluation via Backstage's `coreServices.httpAuth`.
* **Cryptographically Verified Principal Extraction:** Extract a verified human `UserRef` (e.g., `user:default/alice`) or system Service Principal token at the gateway boundary before admitting any workflow run, approval, or query.
* **Explicit Service Principal Labeling for Automation:** Scheduled jobs, webhook handlers, and event-driven pipeline triggers must execute under an explicitly provisioned, cryptographically verified Service Principal designation rather than an ambiguous or unauthenticated default identity.

### Backstage `PermissionsService` Integration & Separation of Duties
<!-- Source: incoming/CODING_STANDARDS.md (Section E.2) -->

> **Governing decision (ADR-007 / RFC-400):** SD-13 and OWN-04 are resolved. `PermissionsService` backs the native `PolicyEvaluator` (central platform policy authority at launch); separation of duties is enforced deterministically at decision time as `approverPrincipalId !== requesterPrincipalId` when policy requires it.

* **Controller Entry-Boundary Authorization:** Inject Backstage's `PermissionsService` (`coreServices.permissions`) into the HTTP controller layer and enforce explicit authorization checks **before** invoking any execution or state-mutating action (`startRun`, `approveRun`, `streamRunEvents`).
* **Standardized Permission Asset Namespacing:** Register all AI platform permission definitions under the plugin's structural identity prefix (e.g., `kernel.agent.run`, `kernel.agent.approve`, `kernel.run.read`) so Backstage permission policies can target resources predictably.
* **Separation of Duties (Anti-Self-Approval Enforcement):** Enforce explicit organizational separation-of-duties rules at the API routing/approval boundary—preventing the initiating principal (`UserRef`) from self-approving their own generated deployment or mutating workflow iterations.

### Five-Layer Auth Separation & Host Identity Reuse (`CD-07`, `RFC-201`; Auth & Access Finding #1)

> **Normative — five layers, strictly separate (no new ADR/RFC, no renumbering; `SD-01`/`SD-08`/`SD-13`/`BD-05` remain open where unresolved; no built-in SCIM server is implied):** identity, provisioning, authorization, downstream authority, and assurance MUST NOT be conflated. The plugin reuses the host Backstage identity stack; it creates no parallel product login, no standalone user directory, and no independent RBAC universe.
>
> 1. **Authentication:** the host Backstage auth provider + sign-in resolver (`CD-07`) is the sole sign-in path; the plugin consumes the verified `BackstageCredentials` / `principalId` it yields.
> 2. **Provisioning & Membership:** membership comes from the customer-authoritative directory / Catalog org ingestion. A Catalog `User`/`Group` entity is descriptive metadata only — never proof of active employment, current sign-in, platform authorization, or downstream access. Deactivation/removal in the authoritative source, not Catalog presence, governs standing.
> 3. **Platform Authorization:** typed plugin resource/action permissions enforced via Backstage `PermissionsService` (`coreServices.permissions`, `RFC-201`) at **every** HTTP route, worker entry, and query. Installing an auth provider or permission backend never by itself protects custom endpoints — each enforcement point MUST evaluate explicitly; middleware presence alone is never assumed sufficient.
> 4. **Downstream Authority:** `CapabilityGateway` + Token Broker bind execution to delegated user credentials or explicitly authorized service standing per `SD-08` (see `04 §Downstream Authoritativeness`). A platform `ALLOW` never substitutes for downstream standing.
> 5. **Assurance:** verifiable IdP/policy evidence (authentication method/assurance and recency where the host exposes them). A `principalId` alone never proves recent MFA; human-only approvals MUST require the deployment's declared assurance evidence, not mere signed-in state.

### Deployment Auth Contract & Fail-Closed Policy Guard (`CD-07`, `RFC-201`; Auth & Access Finding #1)

> **Normative — every deployment MUST declare an explicit Deployment Auth Contract** identifying: (a) active auth provider(s) and sign-in resolver; (b) authoritative user/group source; (c) permission policy owner; (d) downstream provider grant mechanism (`SD-08`); and (e) revocation propagation path. The contract is deployment configuration/evidence, not code inference — an absent or incomplete contract is a failed deployment check, not a default posture.
>
> * **Fail-closed guard (normative):** plugin routes, `CapabilityGateway`, and approval endpoints MUST fail closed if `PermissionsService` is unconfigured or resolves to an unauthenticated/default-allow posture in non-dev environments (typed `NotAllowedError` / configuration error; zero dispatch, zero side effects). Dev-only permissive postures MUST NOT reach non-dev. This guard does not close `SD-01`, `SD-08`, `SD-13`, or `BD-05`.
>
> **Host-boundary note (Auth & Access Finding #3; `CD-07`)**: SSO, OIDC/LDAP, and account linking are host Backstage responsibilities, out of scope for the agent plugin itself; the deployment contract MUST verify the host sign-in resolver maps trusted `(issuer, subject)` claims (never unverified email merging or `dangerouslyAllowSignInWithoutUserInCatalog` in production) and strips untrusted client identity headers at the ingress proxy.
>
> **Plugin boundary invariant**: plugin endpoints and workers MUST consume **only** the Backstage-verified canonical `principalId` (`user:<namespace>/<name>`) — never inferring identity from raw email headers, query/body parameters, group names, or model-generated text — and MUST fail closed when the host directory/auth service is unreachable.

### Step-Up Authentication Assurance & Recency (Auth & Access Finding #5; `CD-07`, `3.6.PL-03`, `SD-13`, `OOS-20`)

> **Normative — delegated MFA, verifiable step-up (no new ADR/RFC, no renumbering; `OOS-20`):** interactive MFA enrollment, phishing-resistant factors, rate limiting, and account recovery are owned by the customer IdP and the host Backstage auth stack (`CD-07`); the plugin builds no MFA/TOTP factor or recovery engine (`OOS-20`). It consumes verified assurance/recency evidence where the host stack exposes it and enforces step-up policy gates at approval/admin boundaries (`SD-13`), including the HITL approval UI/control-plane surfaces (`3.6.PL-03`).
>
> * **Sign-in ≠ verified MFA:** an active Backstage `principalId` or OIDC session alone does NOT prove recent MFA. Every Deployment Auth Contract MUST document which sign-in paths (including proxy and break-glass paths) enforce IdP MFA and whether the host auth layer propagates trustworthy assurance (`acr`/`amr`) and `auth_time` claims.
>
> * **Action- and approver-bound step-up policy (`3.6.PL-03`, `SD-13`):** high-risk approvals (`sendApprovalRequest`) and privileged administrative mutations (`agent.policy.admin`, `profile:promote`) may require verified step-up assurance and a maximum `auth_time` recency bound to the specific approver and action. Step-up assurance complements — and NEVER replaces — RBAC authorization, separation of duties, and action-bound approval.
>
> * **Fail-closed missing evidence & human-only floor:** if a policy requires step-up assurance and the host identity stack omits, cannot verify, or reports stale `auth_time`/assurance evidence, the approval or admin action MUST **fail closed**, requiring fresh interactive re-authentication rather than silently proceeding. Non-interactive API keys or service credentials MUST NEVER satisfy a human step-up MFA requirement.

### Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy (`3.6.UR-05`, `SD-21`, `SD-13`, `ADR-008`, `RFC-201`, `RFC-400`)

> **Normative — Six server-enforced permission actions across every entry point:** The control plane enforces six distinct permission checks — never a binary `read`/`write` flag — server-side at **all** entry points: Backstage UI, REST API, schedules, webhooks (`AgentWebhookExtensionPoint`), and sub-agent delegations. Each check is evaluated independently via `coreServices.permissions` (`PermissionsService` / native `PolicyEvaluator`, `RFC-201`, `RFC-400`) against the verified `(tenantId, principalId)`; approval-policy authority (who may approve) stays open under `SD-13`, but the checks themselves are always evaluated:
>
> 1. `profile:use` — discover and launch the agent/workflow profile (list/discover subject to preflight, and start a run). Required at the `POST /runs`, schedule-activation, webhook-dispatch, and delegation entry points.
> 2. `profile:inspect_config` — inspect internal prompt text, private parameters, and internal wiring. Required for any endpoint or UI view returning unredacted system instructions, preset/private parameter values, or internal wiring; callers without it receive only the minimized/redacted view.
> 3. `profile:edit_draft` — create or modify draft revisions (`SD-21`). Required for draft create/update endpoints; never promotes and never mutates a pinned `activeRevisionId`.
> 4. `profile:promote` — promote a validated revision to active production (`3.6.UR-05` / `SD-21`), subject to `SD-13`. Required for the promote endpoint; an editor with only `profile:edit_draft` is denied here, and policy/HITL approval may be additionally required.
> 5. `profile:manage_policy` — modify sharing audience or policy bindings. Required for audience/policy change endpoints; distinct from content editing.
> 6. `capability_or_model:invoke` — independently authorize the resolved `ModelRegistry` deployment (`ADR-008`) and each invoked tool or source (`RFC-201`, `RFC-400`). Re-evaluated per model, per tool, and per source at launch, per invocation, and on resume; `profile:use` never satisfies it.

> **Normative — UI visibility is not authorization:** Hiding or delisting a model or workflow from the composer selector, `/model` autocomplete, or workflow picker (`§Policy-Constrained /model Autocomplete, Composer Selector & Mid-Run / Follow-Up Switching`) is UX-only. Direct API requests, slash commands, or sub-agent calls targeting a hidden or disabled model/profile must still enforce full server-side `RFC-201` and `ModelRegistry` allowlist checks. Picker/discovery responses are server-filtered for convenience; the server-side checks at launch/invocation are authoritative. **Hidden-field stripping (WB9):** UI-hidden form fields MUST be stripped/redacted server-side for unauthorized viewers — a UI-hidden field is never an ACL — and never accepted as evidence of authorization.

> **Normative — Monotonic narrowing only:** A shared `AgentDefinition` / workflow profile can only narrow the executing principal's effective access. Launch, schedule, webhook, and delegation entry points must compute the intersection of the caller's independently evaluated grants with the profile's bindings and `ModelRegistry` eligibility; a profile can never elevate privileges or grant access to a restricted model, tool, or source the caller (interactive user or unattended service principal) is not independently authorized to use.

> **Normative — Best-effort prompt secrecy & secret ban:** Responses to callers lacking `profile:inspect_config` omit/minimize internal prompt text, private parameters, and internal wiring — access minimization only, because LLMs can paraphrase or disclose system instructions. Credentials, API tokens, or authorization secrets must never be stored in prompts or preset parameters; only opaque `secretRef` references are permitted, and any endpoint that would return prompt/preset content must enforce `profile:inspect_config` and `RedactionEngine` (`ADR-008`) scrubbing.

> **Normative — Mid-run & unattended re-verification:** On resume of a paused/HITL run (`RFC-400`), the control plane rechecks current `RFC-201` permissions and `ModelRegistry` eligibility before dispatching further steps; at unattended schedule/webhook execution time it evaluates under the execution-time service principal only, failing closed without inheriting an interactive author's grants.

> **Normative — Deny-precedence & tenant-scope invariant (Auth & Access Finding #2; `CD-07`, `SD-01` / `ADR-001`, `SD-13`):** Regardless of whether an upstream IdP or RBAC provider merges group memberships additively, an explicit `DENY` rule, the tenant boundary (`SD-01` / `ADR-001`), `adminKillSwitch`, or the deterministic approval floor (`SD-13`) MUST ALWAYS take precedence over any `ALLOW` grant from any direct or inherited parent group. `PermissionsService` decision parsing MUST treat any non-allow outcome — including an explicit `DENY` from a child or inherited group — as authoritative denial (typed `NotAllowedError`, zero dispatch, zero side effects); a parent-group `ALLOW` never resurrects a resource the executing principal is denied. Effective group memberships MUST be re-computed dynamically on every parent-group membership or policy change so that a revocation, nested-group edit, or `DENY` assignment propagates immediately to inherited members; cached memberships MUST NOT survive such changes. Any broad sharing scope ("tenant-wide" / all authenticated tenant users) is strictly bounded by `tenantId` (`SD-01` / `ADR-001`) and NEVER permits anonymous or unauthenticated access (`CD-07`) — no anonymous fallback exists at any sharing scope.

> **Normative — Bounded admin inspection of cross-user sessions & sensitive runs (Auth & Access Finding #2):** An administrative role alone does NOT grant unrestricted silent access to another user's private chat sessions, personal memory, or sensitive run transcripts. Cross-user inspection requires an explicit elevated audit/support permission (distinct from ordinary administrative role membership), passes through `RedactionEngine` (`BD-09` / `ADR-008`) before serialization, and writes an immutable `AuditLogSink` record capturing `actorId`, `targetUserId` / `runId`, and `reason`. Inspection is read-only and least-privilege; it never confers authority to resume, steer, cancel, or mutate another user's session on the inspector's behalf — any such action requires the owning principal's standing under `RFC-201` / `RFC-400`.

> **Normative — Advisory effective-access explanation endpoint & preview UI (`DF-30`; Auth & Access Finding #2):** Any effective-access explanation endpoint or `DF-30` preview UI MUST: (a) surface the viewer's direct and inherited group memberships, resource owner, active grants, `mandatoryPolicy` / kill-switch constraints, and denial or unavailability reasons for the target resource; (b) filter out private group/resource identifiers the viewer lacks permission to see, so the preview itself cannot leak metadata about restricted groups or resources; (c) be strictly a read-only, point-in-time advisory explanation — NEVER cached and NEVER accepted as a reusable authorization token. `CapabilityGateway` and `PermissionsService` MUST re-evaluate live at execution time; a preview generated before a revocation is stale and confers no authority. The `DF-30` preview UI itself is deferred post-launch (`RELEASE-SCOPE.md §4`, `DF-30`); launch scope is unchanged.

### PostgreSQL Migration Serialization & Expand/Migrate/Contract (Deploy Anywhere Finding #6; `CD-14`, `CD-15`, `ADR-018`)

> **Normative — serialized migrations, N/N+1 compatibility, and failed-migration readiness gate (no new ADR/RFC, no renumbering):** PostgreSQL migrations MUST serialize via `pg_advisory_lock` so concurrent replica starts never race on DDL — exactly one migrator holds the lock while others wait or fail closed without schema corruption or duplicate-migration errors. Zero-downtime rolling upgrades MUST follow **expand/migrate/contract** compatibility across the supported `N` / `N+1` mixed-version window: expand adds compatible schema, migrate moves data, contract removes old schema only after both versions no longer serve it (noting application rollback does not automatically roll back SQL DDL — a separate, audited DB rollback/recovery path is required). `/readyz` MUST fail closed (`fail boot, not first run`, `CD-14`) whenever a migration is failed, partial, or at an incompatible schema version — a replica on an incompatible or partially migrated schema is never ready.

### Directory Sync Freshness, Outage Semantics & Deprovisioning Lifecycle (Auth & Access Finding #4; `CD-07`, `BD-05`, `ADR-015`, `3.2.PL-18`, `3.5.PL-08`, `3.5.PL-09`, `3.5.PL-11`, `OOS-19`)

> **Normative — no built-in SCIM server; freshness is a bounded, declared contract (no new ADR/RFC, no renumbering; `OOS-19`):** user/group lifecycle ingestion belongs to the customer IdP and the host Backstage Catalog org providers (`CD-07`); the plugin builds no SCIM 2.0 server or directory sync engine (`OOS-19`). The plugin consumes verified Backstage identity/membership claims and is responsible for freshness, outage, and deprovisioning enforcement at its own boundaries only.

> * **Freshness & Claim-State Distinction:** Every Deployment Auth Contract MUST declare a bounded identity/group claim freshness TTL (`maxIdentityClaimTtlSeconds`, configurable by action risk class) and a reconciliation path. The platform MUST treat an **absent group claim**, an **empty group list**, a **directory/sync outage**, and an **authoritative removal** as four distinct states — never silently extending stale cached group permissions past `maxIdentityClaimTtlSeconds`. An empty group list is authoritative (grant nothing); an absent/malformed claim is a different signal from a valid empty list and MUST fail closed rather than being read as an authoritative removal.
>
> * **Outage Fail-Closed Across Active & Paused Runs (`02` & `04`):** If the host identity/group backend is unreachable or cached membership exceeds `maxIdentityClaimTtlSeconds` during ingress, step execution, or resume, `PermissionsService` / `CapabilityGateway` MUST fail closed (`AUTH_UNAVAILABLE` / `AUTH_REVOKED`) rather than executing under unverified cached claims. This applies identically to new, active, and HITL-paused/resuming runs; no run executes past the freshness bound on the strength of last-known claims.
>
> * **Multi-System Principal Deprovisioning (`Access Disablement ≠ Data Deletion`):** Upon receiving or detecting a host principal disable/delete event, the platform MUST immediately and totally disable execution/session authority while governing stored data separately under retention and legal-hold policy (`ADR-006` / `RFC-501`):
>
>   1. *Credentials (`ADR-015` / `SD-08`):* Purge/revoke all stored OAuth refresh tokens, DEKs, and delegated credentials for the principal in `CredentialStore` and emit an `AuditLogSink` event so no offline or queued job can mint/refresh downstream tokens.
>   2. *In-Flight Runs & Schedules (`02` & `3.2.PL-18`):* Transition active or HITL-paused runs owned by the deactivated principal to terminal `AUTH_REVOKED` cancellation, and transition their owned schedules to `disabled_auth_revoked` so future occurrences do not fire until an administrator explicitly reassigns ownership.
>   3. *Audit, Runs, Memory & Artifacts (`3.5.PL-08`, `3.5.PL-09`, `3.5.PL-11`):* Preserve immutable `RunStore` history, WORM `AuditLogSink` records (`3.5.PL-11`, exempt from TTL deletion), and legal-hold artifacts (`3.5.PL-09`) across principal deactivation/deletion; route Mem0 principal memory (`3.5.PL-08`) and non-held private artifacts to governed retention/erasure sweepers (`3.5.PL-09`) rather than ad-hoc sync deletion. These two dimensions are independent: access disablement is immediate and total; data deletion/retention follows retention and legal-hold policy. Where a temporary/ephemeral session visibility option is configured (`3.5.PL-11` / `RFC-501:122, 128`), **history visibility**, **session retention TTL**, **memory reads/writes**, **`ArtifactSink` retention**, and **mandatory audit (`AuditLogSink`)** operate as orthogonal controls — an ephemeral/hidden-history setting MUST NEVER disable `AuditLogSink`, `RFC-005` FinOps ledgers, or `legalHold` retention, and the UI MUST disclose what records persist (`AuditLogSink`, `Mem0` entries if permitted, `legalHold` exceptions) and for how long.
>
> * **Break-Glass Governance:** Any emergency break-glass principal MUST have an explicitly governed, time-bounded, audited lifecycle in the Deployment Auth Contract — never an undocumented permanent exemption from offboarding or `AuditLogSink` logging.

### Service Principals, External Caller Credentials & Revocation Windows (`Auth & Access Finding #6`; `CD-07`, `3.2.PL-18`, `3.4.PL-08`, `ADR-015`, `OOS-21`)

> **Normative — distinct service identities, defense-in-depth only, independent revocation domains (no new ADR/RFC, no renumbering; `OOS-21`):** external and unattended callers authenticate through the host Backstage identity stack (`CD-07`); the plugin never issues or stores personal API keys (`OOS-21`).
>
> * **Distinct Service Principals & Defense-in-Depth (`CD-07`, `3.2.PL-18`):** Every unattended integration, schedule, or webhook trigger MUST execute under an explicitly provisioned, least-privilege Service Principal with a declared owner, purpose, and scope ceiling — never sharing a human principal's credentials. Webhook origin authentication (`AgentWebhookExtensionPoint`) is evaluated separately from the Service Principal's workflow/capability permissions. Route-level allowlists (`externalAccess` `accessRestrictions`) are defense-in-depth only and NEVER bypass `(tenantId, principalId)` resource-level RBAC/ACL (`PermissionsService` / `PolicyEvaluator`) or human-only approval/step-up gates (`SD-13`).
>
> * **Controlled Rotation & Secret-Free Audit:** External caller credentials and webhook verifier secrets MUST support controlled dual-credential overlap windows so rotating one integration does not disrupt sibling integrations, and MUST log credential subject/ID and authorization outcomes in `AuditLogSink` without logging raw secrets (`CD-08`). **Key-rotation overlap (Deploy Anywhere Finding #6; `CD-14`):** encryption and signing key rotations (`CredentialStore` DEKs/KEKs, webhook/callback signing keys) MUST maintain an active `[currentKeyVersion, previousKeyVersion]` decrypt/verify overlap window before retiring old keys — existing ciphertexts/signatures under `previousKeyVersion` decrypt/verify during the window, new writes use `currentKeyVersion`, and retired keys are rejected post-retirement — never logging raw keys or embedding them in workflow history. Non-secret configuration/schema/policy fingerprints MUST be exposed at startup and `/readyz` to detect mixed-mode replica drift (`CD-14`).
>
> * **Independent Revocation Domains & Honest Token Windows (`3.4.PL-08`, `ADR-015`):** Treat (a) interactive browser logout, (b) Backstage offline-session / refresh-token revocation, (c) external service credential revocation, (d) upstream provider OAuth disconnection in `CredentialStore` (`ADR-015`), and (e) queued/in-flight run cancellation as distinct revocation domains (revoking a Backstage offline session does NOT automatically revoke downstream provider grants unless explicitly disconnected or deprovisioned).
>   * *Control-plane JWT window:* Because an already-issued short-lived Backstage user/caller JWT remains cryptographically valid until `exp` after offline-session revocation, **sensitive mutations (`sendApprovalRequest`, `agent.policy.admin`, `profile:promote`, `CredentialStore` changes) and queued/resuming run execution boundaries MUST re-verify live principal standing and revocation state** rather than trusting JWT `exp` alone.
>   * *Downstream token & in-flight Activity honesty:* Revocation immediately stops new token minting/refreshing and blocks subsequent step boundaries (`AUTH_REVOKED`), **but** already-minted short-lived downstream access tokens and already-dispatched in-flight external Activities cannot be recalled if the downstream provider lacks token revocation — keep downstream tokens short-lived (`ADR-015`) and record honest execution/audit provenance in `RunStore` and `AuditLogSink`.


### Modern Backstage `PermissionsService` DI & Decision Parsing
<!-- Source: incoming/CODING_STANDARDS.md (Section E.2 - Modern Backstage Permissions Service Architecture) -->

* **Ban Legacy Permission Routers:** Do **not** use legacy `@backstage/plugin-permission-node` orchestration routers or old-style backend environment blocks.
* **New Backend System DI (`coreServices.permissions`):** Declare a strict dependency on `coreServices.permissions` (`PermissionsService` from `@backstage/backend-plugin-api`) inside the backend plugin's `createBackendPlugin` / service factory registration.
* **Pluggable External Policy Engine Support:** Invoke `permissions.authorize(...)` with typed permission payloads and `BackstageCredentials` so external enterprise policy backends (e.g., Open Policy Agent / OPA or custom RBAC modules) can evaluate decisions without internal plugin code changes.
* **Explicit `AuthorizeResult` Evaluation:** Always inspect the returned authorization decision array explicitly (e.g., checking `decision[0].result === AuthorizeResult.DENY`) and immediately throw a typed `NotAllowedError` on any non-allow decision.

### SSE Stream Authorization & Anti-IDOR Control (`streamRunEvents`)
<!-- Source: incoming/CODING_STANDARDS.md (Section E.3) -->

* **Pre-Stream Resource Lookup & Authorization:** Inside `streamRunEvents`, **never** open an SSE response stream or subscribe to the live event hub using an unverified `runId` URL parameter alone.
* **Mandatory Execution Sequence:** Before writing SSE headers or replaying historical events:
  1. Look up the target run record to verify existence (`NotFoundError` if absent) and resolve its owner/tenant resource attributes.
  2. Authorize the `kernel.run.read` permission via `permissions.authorize(...)` against the caller's verified `BackstageCredentials` and the resolved run resource context, throwing `NotAllowedError` on denial.
  3. On `TERMINATED_ACCESS_REVOKED` (or principal deactivation / tenant removal / RBAC loss), emit a terminal `run.terminated` event and immediately terminate/deny active SSE stream subscriptions for the revoked principal across all replicas (via the distributed pub/sub transport, `06 §Real-Time SSE Event Broker`), rather than letting unauthorized streams drain or serve further live/replayed events.

### Per-Action Session/Stream Authorization, Bounded SSE Re-Checks & Shared Provenance (`Auth & Access Finding #8`; `3.6.PL-02`, `3.6.PL-15`, `3.6.PL-19`, `DF-31`)

> **Normative — per-action authorization, bounded live-stream re-checks, and per-recipient shared provenance (no new ADR/RFC, no renumbering; `CD-07`, `SD-13`):** session, stream, and artifact operations are distinct authorizations — never a single session-level grant. V1 `SessionStore` sessions remain strictly single-principal scoped (`3.6.PL-19`); multi-user collaboration is governed exclusively via `Shared-Channel` threads (`06 §Shared-Channel Control-Plane Surface`, `3.5.PL-11` / `3.6.PL-19` / `3.6.UR-02` / `SD-04`), with multi-user co-owned Backstage sessions deferred by `DF-31`.

* **Branched run / new-session-from-turn lineage (normative, additive; `3.6.PL-19`):** starting a new run/session from a prior turn records explicit lineage (`parentTurnId`, `branchedFromRunId`, `branchedAtEventSeq`), supports `leaveOutFiles: true` to omit attachments from the branch, and re-verifies `PermissionsService` (`RFC-201`) on every carried-over `ArtifactRef` and entity reference at branch time — unauthorized references are stripped, never carried. A branched run inherits zero pending approvals, zero Temporal execution state, and zero credentials of another principal; it never replays side effects, implies undo, or reuses another user's credentials.

* **Separate Action Authorization:** Session list (`GET /sessions`), transcript/history read, live SSE subscription, `Last-Event-ID` stream replay, artifact download (`3.6.PL-15`), follow-up enqueue/dequeue, steering (`3.2.PL-05`), cancellation (`3.6.PL-01`), and approval settlement (`SD-13`) MUST each be authorized as distinct operations via `PermissionsService` / `PolicyEvaluator` (`RFC-201` / `RFC-400`) against the verified `(tenantId, principalId)`. Possession of a `runId`, `sessionId`, `artifactId`, or `Last-Event-ID` cursor is NEVER a grant, and read/stream visibility NEVER authorizes write, steer, cancel, or approval actions. Artifact download remains per-fetch authorized (`3.6.PL-15`); follow-up dequeue re-verifies permissions and `ArtifactRef` validity (see `06 §Governed Task Session APIs & Cross-Surface Re-Authorization (P7)`).
* **Read-Only Authorized Trace/Run Handoff Links (`3.6.PL-05`, `3.6.PL-19`, `3.7.PL-06`, `OOS-23`, `OOS-26`; normative):** authenticated Backstage deep-links to completed or in-flight runs (`/agent-workflows/runs/:id`) are the sanctioned teammate handoff for incident triage/debugging; opening or streaming a handoff link re-verifies RBAC/ACLs on every open and stream tick (`3.7.PL-06`), is strictly read-only and never confers steer, cancel, resume, or HITL approval authority (`3.6.PL-01` / `3.6.PL-03`), and never clones or copies unredacted transcripts into the recipient's private session history (`SessionStore` single-principal isolation; `OOS-23`). Unauthenticated or public "open links" are banned (`OOS-26`). **Live-view & revocation cascade (normative, additive):** sanctioned deep-links are live, view-time `PermissionsService`-filtered projections over canonical `SessionStore` state — not mutable cloned snapshots; every embedded `ArtifactRef` / entity reference is re-authorized at view time (unauthorized items are masked/omitted). Revoking access, or executing retention erasure (`RFC-501 §2.9`), immediately revokes deep-link access and cascades to any cached projections; cached read-only projections are never served after revocation/erasure.
* **Bounded SSE Re-Authorization & Participant Removal:** Open SSE streams (`streamRunEvents`, see `06 §SSE Stream Authorization & Anti-IDOR Control`) MUST terminate immediately on distributed revocation signals (principal deactivation, group/RBAC revocation, `TERMINATED_ACCESS_REVOKED`, or removal of a participant from a shared channel/thread) **AND MUST periodically re-verify principal standing and resource/thread membership at a bounded interval (`≤ maxIdentityClaimTtlSeconds`)** so stale streams cannot remain open if a pub/sub event is delayed. Every `Last-Event-ID` reconnect re-runs full pre-stream authorization before any replay frame is emitted (see `06 §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline` item 6). Reusable bearer tokens MUST NOT be accepted in SSE query-string URLs: the stream uses `fetch`-based SSE with an `Authorization` header, or a short-lived single-use SSE ticket/cookie with Origin/CSRF checks.
* **SSE Closure vs. External Credential Revocation (Deploy Anywhere Finding #4; `BD-05`, `BD-06`, `3.6.PL-02`, `3.2.PL-05`, `3.4.PL-07`, `ADR-015`):** closing an SSE stream terminates live stream delivery only and **does NOT revoke already-issued short-lived external OBO/provider tokens** (`BD-05` / `ADR-015`). Stream closure never masks or substitutes for the external credential revocation boundary: revocation halts new token minting/refreshing, blocks subsequent step boundaries at `CapabilityGateway`, and triggers upstream provider revocation where the provider supports it, while in-flight Activities settle honestly as `committed | cancelled | unknown` (`3.2.PL-05`, `3.4.PL-07`) rather than being reported as recalled.
* **Shared-Channel Recipient Isolation:** In shared threads, each recipient's visibility and data provenance are evaluated separately (per-turn speaker identity, turn-scoped OBO credentials, four-check audience gate re-verified at publication). Seeing an assistant reply NEVER grants access to underlying private sources, credentials, or unshared `ArtifactRef` attachments used to produce it; per-recipient `restricted/unavailable` placeholders MUST NOT leak title/snippet/content of unshared attachments.

### Backstage `LoggerService` Structured Metadata Usage
<!-- Source: incoming/CODING_STANDARDS.md (Section F.1) -->

* **Native `coreServices.logger` Structured Calls:** All Backstage plugin controllers, modules, and extension adapters must use the injected `LoggerService` (`coreServices.logger`) with structured metadata second-arguments (`this.logger.info(msg, { runId, nodeId, workflowId })`) rather than flat string formatting.

### No Custom APM/Tracing Extension Points
<!-- Source: incoming/CODING_STANDARDS.md (Section F.2) -->

* **Exclude Tracing Hooks from Plugin Extension Points:** Do **not** define custom tracing or APM lifecycle extension points on the Backstage backend plugin (`core-node`). External observability integrations consume standard OpenTelemetry spans emitted by the runtime rather than registering in-process callbacks.

### Strict `config.d.ts` Schema & Boot-Blocking Initialization Probes
<!-- Source: incoming/CODING_STANDARDS.md (Section G.1) -->

* **Strict `config.d.ts` Validation:** Every plugin and capability module configuration option must be strictly defined and validated via `config.d.ts` schemas—no unvalidated runtime `config.getOptional()` fallbacks for critical settings.
* **Deployment-Owned Config Read-Only Enforcement (`3.6.PL-11`; normative):** deployment-owned settings are read-only through UI/API — no ephemeral in-memory overrides that vanish on restart or diverge across replicas; changing them requires an explicit deployment/config change (GitOps `app-config.yaml` per `CD-14` / `SD-21`); the control plane exposes effective non-secret config source and revision (`configSource`, `configRevision`) to operators for drift detection.
* **Fail-Fast Boot Probes in `registerInit` (`CD-14`, `SD-02`, `CD-13`, `BD-02`, `BD-04`, `BD-06`; Deploy Anywhere Finding #1):** During Backstage backend plugin initialization (`env.registerInit`), execute proactive connectivity and topology probes **before** opening routes to traffic:
  1. Execute a lightweight database connectivity check (e.g., `SELECT 1`) against PostgreSQL (`SessionStore` / `RunStore`); the pre-`BD-02` `CheckpointStore` probe is retired.
  2. Verify Temporal **client** reachability (status/auth inquiry against the external Temporal cluster; the control plane never hosts a worker per `SD-02` / `BD-04`) and, where configured, Redis `PING` over TLS (`rediss://`).
  3. Send a lightweight status/auth inquiry ping to the configured LLM gateway provider (Deploy Anywhere Finding #7 reconciliation; non-fatal degraded-capability probe: failure marks the provider capability degraded and is reflected in `/readyz` / functional health, never as a fatal `/healthz` failure; applies equally to Mem0, optional Redis, and telemetry exporter probes).
  4. **Topology gate (production / multi-replica):** fail startup if production or multi-replica mode configures in-memory/SQLite stores (`store: memory`, `SimpleVectorStore` per `CD-13`, or a SQLite/in-memory durable store), an embedded/co-located Temporal worker or bundled Temporal server (per `SD-02`), or runs `replicas > 1` without a distributed pub/sub transport (Redis Pub/Sub or PostgreSQL `LISTEN/NOTIFY`) for SSE fan-out and policy invalidation (per `BD-06`). Single-instance/dev mode may use local ephemeral caches only where every authoritative record remains PostgreSQL-backed and no multi-replica surface is exposed.
* **Migration serialization & readiness gate (Deploy Anywhere Finding #6; `CD-14`, `CD-15`, `ADR-018`):** PostgreSQL migrations MUST serialize via `pg_advisory_lock` (no DDL race on concurrent replica starts), rolling upgrades MUST follow expand/migrate/contract N/N+1 compatibility (application rollback does not automatically roll back SQL DDL), and `/readyz` MUST fail closed whenever a migration is failed, partial, or at an incompatible schema version.
* **Non-secret fingerprints (Deploy Anywhere Finding #6; `CD-14`):** expose non-secret configuration/schema/policy fingerprints at startup and `/readyz` so mixed-mode replica drift is detectable before traffic is served.
* **Block Startup on Probe Failure (Deploy Anywhere Finding #7 reconciliation):** If any *core* probe (PostgreSQL, Temporal client, schema/`policyVersion`) or the topology gate fails or times out, immediately throw an unrecoverable startup exception to abort process boot ("fail boot, not first run"). External LLM/Mem0/optional-Redis/telemetry probes are non-fatal degraded-capability probes (see three-tier health below), never fatal boot blockers.
* **Liveness vs. readiness vs. functional degraded mode (Deploy Anywhere Finding #7; `3.7.PL-11`, `3.6.PL-09.1`):** `/healthz` reports process liveness only (event loop responsive) and MUST never fail on external LLM, Mem0, Redis, or telemetry outages, preventing Kubernetes crash loops. `/readyz` reports traffic readiness and MUST refuse new mutating/dispatch traffic (non-2xx) until core control-plane dependencies (PostgreSQL, the Temporal client, the initial `policyVersion` load, valid schema) are healthy. A replica whose `policyVersion` is stale or whose authoritative stores are unreachable is not-ready, never silently serving under a stale policy snapshot. **Functional degraded mode:** when an upstream LLM provider, Mem0, optional Redis, or telemetry exporter is degraded/unavailable, authorized read-only surfaces (`RunStore` history, `3.6.PL-05` Run Inspector DAG, `AuditLogSink` views, `3.6.PL-10` usage reports) remain available under live RBAC (`(tenantId, principalId)` — never falling back to stale authorization or broader credentials), while affected execution/enrichment paths reject or degrade explicitly (`PROVIDER_UNAVAILABLE` / `MEM0_UNAVAILABLE`).

### Backstage App-Config Surface for Data Retention
<!-- Source: incoming/CODING_STANDARDS.md (Section G.2) -->

* **`retention` Schema Configuration (`config.d.ts`):** Expose explicit `retention` duration parameters in the backend plugin/runtime-store `config.d.ts` schema so operators can configure retention thresholds in `app-config.yaml`.

### Pluggable `AuditLogSink` Extension Point & Identity Binding
<!-- Source: incoming/CODING_STANDARDS.md (Section H.1) -->

* **Modular Audit Sink Registration:** Expose a typed Backstage extension point in `core-node` allowing operators to plug in compliance storage modules (e.g., S3 Object Lock or enterprise SIEM forwarders) without modifying core plugin code.
* **`httpAuth` Principal Injection:** Bind the `UserRef` or Service Principal resolved via `coreServices.httpAuth` into the execution context so every downstream `AuditLogSink` emission carries verified caller identity.

### v1 Operational Gaps: Run Lifecycle Control & Dispatcher APIs
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (What Exists Today) -->

* **v1 Gap — Fire-and-Forget HTTP Surface:** Currently, `routes.ts` (`POST /execute`) and `temporal-dispatcher.ts` only start a Temporal workflow and provide no endpoints or client methods to query run state, deliver human-approval/resume signals, cancel in-flight runs, or reconcile terminal outcomes.
* **Required Full-Lifecycle Control API:** The Backstage backend router and Temporal dispatcher must expose authenticated operations for the complete run lifecycle: start, inspect/query status & evidence, submit approval/rejection signals, cancel execution, and reconcile stuck or uncertain runs.

### Goal Revision Approval Provenance & Mid-Run Change Governance (P0)

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): persisted approval provenance (`approvedBy`, `approvedAt`, `approvalPolicy`, `contractDigest`) and mandatory re-approval on material change are normative launch scope per RFC-007 §2.2; policy auto-approval of revisions is deferred by `DF-16`.

* **Persist Approval Provenance:** When a goal revision is approved, the control plane must persist the canonical contract digest alongside non-repudiable approval metadata: `approvedBy` (`UserRef` or policy principal), `approvedAt` timestamp, and the governing `approvalPolicy`.
* **Require Re-Approval on Material Changes:** Enforce that any mid-run or post-approval modification to acceptance predicates, regression guards, or repository scope requires creating and approving a new goal revision rather than silently redefining "done" during execution.

### Post-`202 Accepted` Run Lifecycle Control Plane & Notifications (P3)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P3 - Durable lifecycle controls and status) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the full-lifecycle control surface, anti-IDOR scoping, and auditable `stuck`/escalation notifications below are normative launch scope per RFC-007 §2.8.

* **Complete Authenticated Run Control Surface:** Extend the HTTP router and Temporal dispatcher beyond `POST /execute` to expose authenticated, run-scoped operations for:
  * Querying live run status, phase/iteration progress, stop reason, candidate identity, evidence references, and event history.
  * Submitting a decision (`approve` / `reject`) bound to a specific pending approval ID.
  * Cancelling an in-flight run.
  * Resuming or retrying a run strictly when its current lifecycle state permits.
* **Tenant & Entity Scope Enforcement (Anti-IDOR):** Never authorize control operations on a caller-supplied `runId` alone; resolve the run's tenant and Backstage `entityRef` scope and verify caller permissions prior to executing any query, signal, cancellation, or retry.
* **Auditable Escalation Notifications:** Transitioning into a `stuck` or human-escalation state must trigger a deliberate, auditable operator notification or actionable Backstage task/alert rather than silently updating a status string.

### Operator-Visible Iteration Timeline & Evidence Inspection Surface (P5)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P5 - Operator-visible run history and outcome quality) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the ordered iteration timeline and the strict `converged`-vs-landed-work distinction below are normative launch scope per RFC-007 §2.8.

* **Ordered Iteration Timeline API & UI:** Expose a chronological, operator-inspectable timeline for every reconciliation run containing:
  * Approved `GoalRevision` and contract digest.
  * Initial baseline and subsequent per-iteration predicate vectors (`pass`, `fail`, `error`, `unknown`).
  * Individual repair dispatch attempts and candidate snapshots.
  * Human/policy approval decisions and reviewer identities.
  * Cumulative token/monetary budget consumption (explicitly surfacing any `'unknown'` usage).
  * Bound `evidenceRef` artifacts and final terminal stop reason.
* **Distinguish `converged` from Landed/Accepted Work:** UI views and API payloads must present `converged` strictly as "all declared checks passed for the observed candidate"—never conflating it with independent human acceptance, merged PRs, or safely deployed production state.

### Governed Reactive Event & Webhook Triggers (P6)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P6 - Reactive triggers and capacity policy) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): reactive triggers bind only to pre-approved `GoalRevision`s under scoped service principals with signature verification and delivery deduplication (RFC-007 §2.8); unattended recurring autonomous goals are deferred by `DF-16`.

* **Separate Trigger Entry Path:** Model reactive triggers (from CI pipelines, deployment events, or incident alerts) as an explicit, governed ingress adapter separate from the core reconciliation loop.
* **Trusted Source Verification & Goal Binding:** Validate webhook signatures/authenticity, bind incoming events strictly to pre-approved agent definitions or approved `GoalRevision` contracts, and execute under an explicitly scoped Service Principal.
* **Webhook Delivery Deduplication:** Deduplicate repeated event deliveries (via provider delivery IDs or deterministic idempotency keys) at the gateway boundary so retried webhooks never spawn duplicate workflow executions.
* **Inbound event admission vs. verified outcome (`3.6.PL-18`; normative):** the adapter verifies signature/authenticity first and binds `(tenantId, sourceId, eventId, idempotencyKey, canonicalPayloadDigest)` (`409 Conflict` on reuse with a different payload). **Event admission (`202 Accepted`)** is strictly separate from workflow dispatch, tool execution, and independently verified external outcomes — never treating `202` admission or model text as proof of external state change. Ordering keys are scoped per target `entityRef` so unrelated workflows run concurrently; if observation coalescing is enabled, individual event receipts/provenance/audit records are preserved, and commands, approvals, cancellations, or security events are never coalesced.

### Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`, `3.6.PL-05` / `3.6.PL-15`)

* **Viewing active/executable content is not equivalent to reading text:** V1 `ArtifactSink` previews default to escaped text, syntax-highlighted code/diff viewers, safe Markdown (`3.6.PL-15`, external `<img>` blocked), and sanitized static Mermaid diagrams (`securityLevel: 'strict'`, no `foreignObject` scripts) — zero external bundler/Tailwind CDN dependencies ([ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md)). Live executable React/HTML iframe sandboxes (Sandpack-style) are deferred (`DF-27` in `RELEASE-SCOPE §4`, requiring isolated origin, `sandbox` without `allow-same-origin`, strict CSP `connect-src 'none'`, self-hosted bundler, explicit operator opt-in). **DF-27 host-bridge invariant (normative, additive; P3; stays deferred — no V1 scope change):** any future interactive preview or widget host bridge MUST cryptographically/authoritatively bind every bridge request to `(tenantId, principalId, sessionId, runId, artifactRevisionDigest)`, treat bridge-submitted messages strictly as untrusted user input — never as system instructions — and enforce full server-side `PermissionsService` + `CapabilityGateway` (`RFC-400`) policy and separation-of-duties approval checks before any state change; an iframe/host click alone is never organizational approval.
* **Format-specific renderer & download isolation:** Raw `HTML` and `SVG` artifacts render as escaped source in V1. Artifact download endpoints enforce per-fetch `(tenantId, principalId)` + `PermissionsService` authorization ([RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)), size/MIME limits, `Content-Disposition: attachment`, and `Content-Security-Policy: sandbox; default-src 'none'` so downloaded active files cannot execute scripts in the Backstage origin.
* **Edited Preview = New Immutable Revision (`ArtifactSink` + `RFC-400`):** Editing an artifact or proposed patch in the UI never overwrites the original verified evidence or approved diff; it creates a new `ArtifactRef` revision (`parentArtifactRef`, `editedBy`, `editedAt`, new `contentHash`, `provenance: 'user_edited'`) and requires fresh `PolicyEvaluator` / HITL approval ([RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)) before any mutating capability can execute it.

### Manual Context Compaction Endpoint (P15)

* **User-initiated manual compaction:** `POST /api/agent-orchestrator/v1/sessions/:sessionId/compact` (idle sessions only) writes a non-destructive `compaction_summary` checkpoint ([RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)) plus a configurable `retainRecent` verbatim tail; the full original transcript stays visible in the UI and summarizer spend is metered under [RFC-005](../rfc/RFC-005-budgets-and-finops-accounting.md). If the summarizer Activity fails or returns empty output, prior session context is left unchanged and the failure is reported cleanly. `compaction_summary` promotion executes as an atomic compare-and-swap (CAS) checkpoint boundary pinned to `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)` (RFC-501): only a completed, schema-validated summary advances the boundary — never a streamed partial, aborted, or failed draft; events appended after `coveredThroughEventSeq` are preserved intact; and all summarizer attempts, including failed/aborted attempts, are metered under `RFC-005`.
* **Compaction boundary marker & occupancy vs. spend (normative, additive):** the Backstage session timeline MUST render an explicit compaction boundary marker at each `compaction_summary` node — showing when compaction occurred and whether the full pre-compaction history remains accessible via `SessionStore` / `ArtifactRef` (linked, not merely summarised). The UI MUST separate active prompt occupancy (`currentContextTokens / maxPromptTokens`, from the context-diff snapshot per `05`) from cumulative `RFC-005` run token/cost spend; the two are never merged into one figure.

### Governed Task Session APIs & Cross-Surface Re-Authorization (P7)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P7 - Resumable, steerable task sessions) -->

* **v1 Gap — Missing Session Discovery & Continuation Endpoints:** While the existing persistence layer stores session messages, the HTTP router exposes no endpoints to list, inspect, reopen, or continue sessions.
* **First-Class Session Control API:** Expose authenticated REST/SSE operations to:
  * List and search user/team sessions and inspect full session history.
  * Reopen a session and launch a follow-up run inheriting accumulated task context.
  * Send steering instructions to an active in-flight run without spawning duplicate work.
* **Zero-Trust Re-Authorization Across Surface Handoffs:** When a session is resumed or handed off across surfaces (e.g., Backstage UI -> IDE extension -> ChatOps/Slack), re-evaluate the acting user's current `BackstageCredentials` and RBAC permissions on every action. Prior session participation or read visibility must **never** implicitly authorize new runs, approvals, or tool executions. **Idempotent submission & disconnect-safe execution (`3.6.PL-01` / `3.6.PL-19`; normative):** run submission requires a scoped idempotency key (`(tenantId, principalId, idempotencyKey)`); reuse with a conflicting payload returns `IDEMPOTENCY_KEY_CONFLICT` (HTTP `409`) without creating a second workflow, and identical replay returns the original `runId`. An HTTP/SSE connection close never cancels an in-flight Temporal workflow — cancellation requires an explicit authorized `POST /runs/:runId/cancel` (see `06 §Explicit Stop Endpoint`).
* **Single-Active-Run-Per-Session Multi-Tab Concurrency Guard (`SESSION_BUSY` / HTTP `409 Conflict`):** When `POST /api/agent-orchestrator/v1/sessions/:sessionId/runs` encounters an already-active `activeRunId` on `sessionId`, reject the duplicate run creation with HTTP `409 Conflict` (`code: 'SESSION_BUSY'`, including the active `activeRunId` in safe response metadata) — after verifying `(tenantId, principalId)` anti-IDOR ownership per [RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md), so the metadata never leaks a cross-tenant run ID. The guard is enforced at the PostgreSQL `SessionStore`/`RunStore` persistence boundary (`05 §First-Class Durable Session Entity & Relational Lineage (P7) — Single-Active-Run-Per-Session Guard`, [RFC-501 §2.3](../../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)); `SESSION_BUSY` is registered in the canonical `PlatformErrorCode` registry (`07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`, `httpStatus: 409`, `disposition: 'non_retryable'`).
* **Multi-Tab UI Behavior on `SESSION_BUSY`:** Backstage UI surfaces a non-destructive notice (*"Another turn is already active in this session"*) via a regional status component — never the global `ErrorApi` toast bus (§Backstage Frontend `ErrorApi` Discipline & Stream Drop Handling) — preserves the tab's draft message, and attaches the tab's SSE viewer to the active run stream using the `Last-Event-ID` replay handshake (§SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover, [RFC-006](../../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)) rather than losing the user's input.
* **Server-Authoritative Follow-Up Queue Endpoint (P7):** `POST /api/agent-orchestrator/v1/sessions/:sessionId/follow-ups` is the sanctioned path for next-turn messages while `activeRunId` is active (direct `POST /runs` → `SESSION_BUSY` 409). Messages persist server-side in PostgreSQL `SessionStore` keyed `(tenantId, sessionId, messageId)` with `clientMessageId` idempotency — no browser-only queue, so a second tab/device sees the same queue. Supports atomic CAS edit and withdrawal (`queued` → `withdrawn`) before dequeue; `messageId` and `attachmentRefs[]` identities survive batching into a turn; permissions and `ArtifactRef` validity are re-verified at dequeue (RFC-201/RFC-400). Every transition is a typed `AgentStreamPart` event ([RFC-006](../../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)): follow-up `accepted` → `queued` → (`withdrawn` | `started` with linked `runId` | `failed`).
* **Explicit Steer & Stop/Cancel Lifecycle (P7, `3.2.PL-05`):** `POST /runs/:runId/steer` returns `submitted` → `accepted`, then the Temporal workflow emits `applied` (drained at a safe tool-batch boundary — never `applied`/`steered` on HTTP dispatch) or `rejected_too_late` / `too_late_or_terminal` (run terminal first — UI offers explicit "send as follow-up" fallback; unconsumed steers atomically drained into a bounded user-review queue). Steer idempotency binds `(runId, generationId, principalId, mode, canonicalPayloadDigest)` (`409 Conflict` on mismatch); `PermissionsService` (`RFC-201`) is re-verified on attached `ArtifactRef` IDs at both steer admission and dequeue; unsupported mid-stream interrupts downgrade transparently to `steer`. Stop/Cancel flows `requested` → `stopping` → terminal (`cancelled` vs. `completed`, with ADR-014 committed-side-effect disclosure). The UI must never silently convert a follow-up into a `steer`, nor treat `steer` acceptance as execution — both are rendered from the typed lifecycle events, not inferred from HTTP 202s.
* **Cancel vs. reset, cancel-time re-authorization & compensation display (normative, additive; `3.6.PL-01` / `3.6.PL-05`; WB5):** the Run Inspector explicitly distinguishes `cancelling` ("Stop requested") vs. `cancelled` ("Stopped"), `close/reset view` vs. `cancel run`, and `disconnected` vs. `failed`. Cancellation re-verifies `PermissionsService` authorization at cancel-request time; if cancellation is refused or uncertain the Inspector surfaces an actionable error (`reconciliation_required`) rather than claiming stop. It displays whether side-effecting capabilities already committed and whether compensation is `separate`, `pending`, or `failed` (see `06 §Control-Plane Step Rollback Endpoint & UI Trigger`).
* **Full-Text History Search (`?q=...`, P7, `3.6.PL-19`):** `GET /api/agent-orchestrator/v1/sessions?q=...` and `GET /api/agent-orchestrator/v1/runs?q=...` accept an optional `q` query parameter for PostgreSQL full-text search over the tenant-scoped `search_tsv` `tsvector` column (`05 §First-Class Durable Session Entity & Relational Lineage (P7)`, `3.5.PL-11`). **Safe query parsing:** `q` is parsed with `websearch_to_tsquery('english', $q)` (or `plainto_tsquery` where web syntax is not desired) as a bound parameter — never string-interpolated into SQL — with input bounded to `<= 256` characters, so unescaped punctuation (`:`, `&`, `|`, `(`, `)`, quotes) is treated as literal text and never throws SQL syntax errors; a blank or absent `q` degrades cleanly to standard cursor pagination over the unfiltered (anti-IDOR-scoped) result set. **Anti-IDOR before ranking:** the `(tenantId, principalId)` predicates ([RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md) / `3.7.PL-06`) are applied in the `WHERE` clause **before** any `websearch_to_tsquery` matching, `ts_rank` ranking, match counting, or `ts_headline` snippet generation, so cross-tenant/cross-user content can never affect counts, ordering, or snippets; authorized admin cross-user audit searches require explicit admin RBAC and emit a WORM `AuditLogSink` record per [RFC-004](../../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md). **Snippets & UI:** responses carry `ts_headline` match snippets generated strictly from redacted text (the same `RedactionEngine`-scrubbed source that feeds `search_tsv`, [ADR-008](../../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)), rendered with XSS-safe highlighting (escaped text with `<b>`/`<mark>` wrappers only, executed through the existing Markdown/sanitization pipeline — never raw HTML injection) in the Backstage Session History sidebar search box alongside structured filters (status, `definitionId`, `entityRef`, date range), which compose with `q` as additional `WHERE` predicates.
* **All-State Live Session History, Concurrent Multi-Session Workflows & Cumulative Cost (`3.6.PL-19`, P7):** the Session History sidebar lists all viewer-authorized sessions in every lifecycle state — run sub-states `request_accepted`, `execution_admitted`, `running`, `waiting_for_human_or_reauth`, `result_produced`, `result_committed`, `reconciliation_required` (RFC-501 §2.4; `AWAITING_RECONCILIATION`), `suspended` awaiting approval/clarification/reauth, and terminal `completed`/`failed`/`cancelled`/`timed_out` — with live status indicators (an API timeout after admission, a post-provider SQL/storage outage, or an expired/lost OAuth/sign-in handler transitions to `reconciliation_required`, never falsely claiming completion or blindly re-running completed Activities, recovering SQL projection publication from Temporal history); clicking any session switches the main pane via replay-to-live (`Last-Event-ID` per RFC-006) while background Temporal workflows continue executing uninterrupted. True concurrent multi-workflow execution: multiple workflows can run simultaneously across separate sessions (one tab via sidebar switching or multiple browser tabs), each isolated in its own `SessionStore` / Temporal run (RFC-200, RFC-501) while sharing atomic `FinOpsLedgerStore` budget accounting (RFC-005) and `SESSION_BUSY` single-active-run protection within each session. Cumulative session & run cost (RFC-005 / SD-16): every sidebar row and the active session/run header display `$spent`, flagging `+ UNKNOWN` when any turn lacks provider usage metadata per ADR-009 / RFC-005, alongside the `$spent / $cap` budget pill (3.6.UR-04).
* **Per-Viewer "Needs My Attention" Queue & Personal Organization (`pinned`, `archive`, `tags`, `3.6.PL-19`, P7):** the sidebar provides a **Needs My Attention** filter and badge count for sessions/runs strictly authorized for the viewing `(tenantId, principalId)` (RFC-201) that are `awaiting_approval` (RFC-400), `awaiting_clarification` (CF-14), `reauth_required` (RFC-201), or newly `completed`/`failed` since that viewer's `lastViewedAt` (persisted per viewer in `SessionStore`, RFC-501); viewing a session or settling an approval in one tab updates the badge across open tabs via RFC-006 stream events. Personal per-session `pinned: boolean`, `archived: boolean`, and `tags: string[]` (RFC-501) integrate with `?q=...` and `tag:<name>` sidebar filtering; archiving is rejected with `409 Conflict` (disabled UI control) while `activeRunId` is active (`pending`/`running`/`suspended`).

* **Immutable Completed Run History — UI Side-Effect Disclosure & Edit/Regenerate-as-New-Follow-Up-Run (P7, `3.6.PL-19` / `3.5.PL-11`):** Editing/resubmitting an earlier prompt or regenerating a response on an idle session (`SESSION_BUSY` if `activeRunId` active) creates a **new follow-up run** (RFC-501) with `parentTurnId` / `branchedFromRunId` lineage to the branch point — it never overwrites/deletes the prior `RunStore` record, mutates Temporal history (RFC-002), or rewrites WORM audit logs (RFC-004). If the superseded/branched run recorded committed external side effects in the ADR-014 outcome ledger (RFC-400), the Backstage UI explicitly notifies the user before/upon resubmission that editing/regenerating starts a new run and does **not** undo already-committed external actions.

### Policy-Constrained `/model` Autocomplete, Composer Selector & Mid-Run / Follow-Up Switching (`3.6.UR-06` / `3.6.UR-07`)

* **Server-Filtered Intersection (no client-side guessing):** When a workflow's `DefinitionManifest` (`inputSchema`) and administrative policy permit multiple models/tiers, the composer exposes both a model selector pill and `/model` slash-command autocomplete populated from the **server-filtered intersection** of: (a) workflow-allowed models/tiers, (b) enabled `ModelRegistry` entries, and (c) caller `(tenantId, principalId)` permissions, data-sensitivity (`regulated` ZDR per `3.3.UR-04.2`), and FinOps budget constraints (`RFC-005`). The client never fabricates the list; it renders only what the control plane returns for the verified caller.
* **No Credential Leakage & Policy-Locked Indication:** Each autocomplete/pill entry displays model name, logical tier (`fast` / `reasoning`), and relative cost tier (`$` / `$$` / `$$$`) without leaking internal credentials/URLs. If workflow/admin policy locks selection to one model, the UI clearly indicates model selection is policy-locked (disabled pill / locked badge) rather than offering a fake choice.
* **Switching Semantics:** Switching before a follow-up turn pins the new `modelId`/`tier` on the new run (`RFC-501`). Issuing `/model <modelId>` mid-run dispatches a typed `steer` signal (`RFC-002`) taking effect on the **next** `ModelExecutor` Activity, keeping already-completed steps pinned to their original `resolvedModelId` for replay determinism. Lifecycle is explicit typed `AgentStreamPart` (`RFC-006`): `accepted` → `applied` (or `rejected_too_late` with follow-up fallback) — never silent. Server-side ingress re-validates every model selection against policy and `ModelRegistry` (fail closed on revoked/disallowed models).
* **Cross-Provider Handoff Transparency (UI):** When the target model has incompatible reasoning history, smaller `maxContextTokens` (triggering `RFC-501` compaction), or missing modality support (e.g., `supportsVision: false` with image `ArtifactRef`s), the UI renders the runtime's explicit `AgentStreamPart` omission notice (`omissions[]`) and blocks selection if required attachments cannot be represented — there is no promise of identical raw context across providers.
* **Per-Response Resolved Provenance (UI):** Every assistant response card surfaces what actually executed: `resolvedModelId`, `resolvedProviderId`, `modelTier`, effective parameters, `attachmentArtifactRefs[]` (versions/digests), `permittedToolIds[]`, `contextCompactionVersion`, and `omissions[]` (as permitted by `ADR-008`), sourced from the `RunStore` turn record (`RFC-501`) so the card always matches what ran — including after a mid-run `/model` steer or cross-provider handoff.

### Workflow Discovery & Multi-Surface Workflow Selection (`3.6.UR-06` / `3.5.PL-06` / `3.6.PL-20`)

* **Control-Plane Workflow Discovery Endpoint (`GET /api/agent-orchestrator/v1/workflows`):** The control plane queries the `RFC-200` Revision Catalog (§2.4) for approved workflows with an `activeRevisionId` (`SD-21`), defaulting to `default-general-assistant` (`3.6.PL-20`) when no specialized workflow is installed or selected. Results are filtered by caller `(tenantId, principalId)` and `PolicyEvaluator` permissions (`RFC-201` / `RFC-400`), support optional `?entityRef=...` compatibility filtering (`inputSchema` match), and surface worker polling availability (`RFC-200` §2.5) so unavailable definitions are flagged (`workerAvailable: false`) rather than failing post-submit. Each entry returns lightweight metadata (`definitionId`, `title`, `description`, `category`, `activeRevisionId`, `inputSchema`, `allowedModelTiers`, `workerAvailable`) — never handler code, `graphIR` internals, or credentials. **Required/optional partition & preflight (normative, `3.1.PL-06`):** each entry also returns `requiredCapabilities` and `optionalCapabilities` (disjoint, from the pinned `DefinitionManifest`), each entry annotated with `effectClass: 'read' | 'write'` and the caller's resolved principal authorization status (`RFC-201`: `authorized | denied | connect_account | not_served`), plus `preflightStatus: 'ready' | 'degraded_optional' | 'blocked_missing_required'` with `missingDependencies[]` diagnostics (exact capability/worker/model-deployment IDs and reason). `blocked_missing_required` (a required capability, its `RFC-200` §2.5 backing worker, or an eligible `ModelRegistry` deployment under `ADR-008` is unavailable/unauthorized) blocks launch server-side on `POST /runs` as well as in the picker; `degraded_optional` (only an optional capability is unavailable/unauthorized) permits launch with the degradation disclosed in the launch response and run provenance before/at run start.
* **Backstage Agent/Workflow Catalog Cards (`3.5.PL-06` / `3.6.UR-06`, normative):** every agent/workflow catalog card — Hub (`/agent-orchestrator`), Catalog entity-page cards, and the chat composer workflow pill/autocomplete detail view — shows: purpose (`title`/`description`), owner (`spec.owner` / owning team), active `(definitionId, activeRevisionId)`, `requiredCapabilities` vs. `optionalCapabilities` as separate groups each with `read` vs. `write` badges (`effectClass`) and per-entry authorization status, eligible data destinations (resolved `ModelRegistry` deployments / tiers permitted for the caller's data class, `ADR-008` / `3.3.UR-04.2` — e.g. ZDR/residency-eligible endpoints only for `regulated`), the card's `preflightStatus` (`ready` / `degraded_optional` with the unavailable optional capability named / `blocked_missing_required` with exact diagnostics and a disabled launch action), and accessible starter actions (schema-driven launch form from `DefinitionManifest` `inputSchema`, starter prompts/chips, and explicit `{ agentId, input: { entityRef } }` entity handoff). Cards never render handler code, `graphIR` internals, credentials, or unauthorized capability details; `blocked_missing_required` cards are visible with diagnostics but their launch action is disabled rather than hidden.
* **Central Agent / Workflow Hub (`/agent-orchestrator`):** A browsable, permission-filtered catalog of installed workflows (backed by the endpoint above) with search, category filters, and per-workflow `title`/`description`/`allowedModelTiers`/`workerAvailable` badges, plus explicit unavailable warnings rather than hidden entries.
* **Catalog Entity Page Cards & Actions (`3.5.PL-06`):** Explicit handoff (`{ agentId, input: { entityRef } }`) into an embedded entity panel or central session pre-bound to that workflow and entity (with zero global ambient UI scraping per `OOS-16`). The entity context is carried only as the explicit `entityRef` payload — never inferred from ambient page state — and the handoff retains the `(tenantId, principalId)` anti-IDOR and `PermissionsService` re-authorization of `RFC-201` / `RFC-400` on every launch.
* **Chat Composer Workflow Combo Pill & `/workflow` Autocomplete:** The active workflow displays in the chat header/composer as a combo pill. `/workflow` (plus `/` / `/agent` aliases) slash-command autocomplete is populated from the same permission-filtered discovery list, alongside `/model` and `/troubleshoot` (`3.6.UR-06`), returning only caller-authorized entries with the same lightweight metadata shape.
* **Pinned-Run & Mid-Session Switch Guardrails (`RFC-200` & `RFC-501`):** Each Temporal run remains immutably pinned to one `(definitionId, activeRevisionId)` (`RFC-200` §2.5). Switching workflows via the combo pill or `/workflow` is disabled while a run is actively executing in the session (offering to open a new session instead); on an idle session, switching updates the target workflow for the next follow-up run (`RFC-501`), re-renders required `inputSchema` fields, and carries forward only canonical `SessionStore` conversational context (never incompatible workflow-specific state). Server-side ingress re-validates the selected `(definitionId, activeRevisionId)` against the Revision Catalog, `PolicyEvaluator` permissions, and worker availability before pinning it on the next run (fail closed on revoked/unavailable definitions).
### Session History Sidebar & Multi-Run Session Thread UI (`list`, `reopen`, `replay-to-live`, `follow-up turn`) (P7, `3.6.PL-19`)

* **Paginated, Auto-Titled Session History Sidebar:** backed by `GET /api/agent-orchestrator/v1/sessions` over PostgreSQL `SessionStore` ([RFC-501](../../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)), strictly scoped to `(tenantId, principalId)` ([RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md) anti-IDOR), cursor-paginated. Each row shows the auto-titled session title (deterministic server-generated title from first user turn, stored in `SessionStore`), active/terminal status badge (`pending`/`running`/`suspended` vs `completed`/`failed`/`cancelled`), bound workflow `definitionId`, and last updated timestamp, integrating structured filters (status, `definitionId`, date range, `pinned`/`archived`/`tags`) with `?q=...` full-text search over the `search_tsv` column (`3.5.PL-11`, `05 §First-Class Durable Session Entity & Relational Lineage (P7)`). Persistence and cross-link: `SessionStore` (canonical transcript) and `RunStore` (turn/run records) per `05 §First-Class Durable Session Entity & Relational Lineage (P7)` and `RFC-501`.
* **Reopen & Full Multi-Run Timeline Replay (`list`, `reopen`):** clicking any session loads its ordered sequence of runs (`run_1`, `run_2`, …) from `RunStore`, historical `AgentStreamPart` events (`run_events` per [RFC-006](../../rfc/RFC-006-canonical-run-event-and-stream-protocol.md)), HITL approval decisions ([RFC-400](../../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)), per-response resolved provenance (`resolvedModelId`, `resolvedProviderId`, `contextCompactionVersion`, `omissions[]` from `RunStore` turn records), and direct links to the read-only DAG Run Inspector (`3.6.PL-05`) for each run.
* **Seamless Replay-to-Live Attachment (`replay-to-live`):** if the reopened session has an active run (`pending`, `running`, or `suspended`), the UI transitions seamlessly from historical `run_events` replay to live SSE streaming (`Last-Event-ID` per `RFC-006`), enabling mid-run `steer`, `abort`, or follow-up queuing (`3.2.PL-05`).
* **Follow-Up Turn Continuation (`follow-up turn`):** when the session is idle/completed, submitting a message in the composer starts a new follow-up run bound to the same `sessionId` (`RFC-501`), carrying forward durable session context and enforcing single-active-run `SESSION_BUSY` concurrency protection (see `05 §First-Class Durable Session Entity & Relational Lineage (P7)` and `3.5.PL-11`).

### Schema-Driven Launch & Composer Parameter Controls (P7, `3.6.PL-19`)

* **Schema-Driven Launch & Composer Parameter Controls:** render typed launch forms and composer controls from `DefinitionManifest` `inputSchema` JSON Schema projections ([RFC-200](../../rfc/RFC-200-control-plane-worker-topology.md), [ADR-018](../adr/ADR-018-public-stable-surfaces-and-upgrade-evidence-bar.md)), including policy-filtered model/tier selection (`3.6.UR-07`) when declared by the workflow and permitted by caller `(tenantId, principalId)` and data-sensitivity rules (`3.3.UR-04.2`), with mandatory server-side re-validation on `POST /runs` (`POST /api/agent-orchestrator/v1/runs`) against the pinned `DefinitionManifest` `inputSchema` — client-rendered form values are never trusted. Reviewed JSON Schemas also drive forms for structured artifacts and approval/clarification payloads (`3.6.PL-03` / `3.6.PL-04`), with mandatory server-side re-validation including cross-field and authorization rules; JSON Schema is never security policy.
### Plugin Slash Prompts — Form Rendering, Pre-Submission Preview & Server-Side Enforcement (`defineSlashPrompt`, Extensibility Finding #9; `3.1.PL-12`/`3.6.UR-06.1`)

* **Autocomplete & RBAC filtering:** Backstage composer autocomplete surfaces admitted plugin slash commands (`/<command>` and `/<pluginId>:<command>` alias) filtered by the invoking principal's RBAC/ACL — unadmitted, revoked, or unauthorized commands never appear; direct invocation of a hidden command still fails server-side.
* **Typed form rendering:** selecting a command renders a typed form from the compiled JSON Schema, including `@` entity and `#run:` pickers (permission-filtered, `3.3.UR-06.2`); form fields are UI convenience only.
* **Pre-submission preview:** `.confirmation('preview')` shows a rendered preview (resolved target, inputs, rendered template) allowing the user to inspect, edit, or cancel before dispatch; cancelling dispatches nothing.
* **Server-side validation & principal-scoped resolution:** on submit or direct API call the backend re-validates against the compiled schema, resolves `entityRef`/`runRef` under the invoking principal, and fails explicitly on unavailable/unauthorized variables, templates, or targets — never raw placeholders/sentinels (see `04`). Dispatch `.bindsWorkflow()` launches the admitted workflow; `.populatesChat()` populates a structured turn for the admitted `AgentDefinition`. `RunStore` provenance `(pluginId, slashPromptId, manifestDigest, renderedInputDigest)` per `04`; scope isolation/non-escalation per `04` (`OOS-05`/`OOS-16`).




### Live Run Supervision Feed & Durable Intervention API (P8)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P8 - Live supervision and durable intervention points) -->

* **v1 Gap — Post-Dispatch Blind Spot:** The existing execution endpoint returns a workflow ID at dispatch time but lacks a live activity subscription or generalized mid-run intervention protocol, making approvals and status inspection unusable until after a long-running workflow finishes.
* **Live Run Activity Feed:** Expose a real-time SSE/streaming activity feed alongside persisted event history reporting structured operational milestones: current workflow phase, completed tool/step operations, pending approvals or clarification prompts, predicate verification progress, and user-visible artifacts/results.
* **Mid-Run Operator Intervention Surface:** Expose authenticated endpoints allowing authorized users to interact with a live run by:
  * Pausing or cancelling execution.
  * Answering an agent clarification request.
  * Approving or rejecting a specific pending side-effect (`effect: 'write'`).
  * Submitting steering instructions at a durable checkpoint and resuming the same logical run.

### User-Managed Schedules & Automation History Surface (P11)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P11 - User-managed schedules and automation history) -->

* **v1 Gap — Incomplete Schedule Lifecycle:** While earlier notes cover inbound event/webhook triggers, the control plane lacks a user-manageable schedule resource with editable job definitions, delivery policies, and execution history.
* **First-Class Automation / Schedule Resource API (OWN-11 resolved — Subsystem 06 control-plane surface, `P11`):** Expose authenticated Backstage REST endpoints and UI management views for one-shot and recurring automations supporting:
  * Per-job instructions, target `entityRef`/context, and explicit delivery/notification policies (e.g., Backstage notification, Slack channel, or silent audit-only).
  * Binding each schedule strictly to a pre-approved `AgentDefinition` or immutable `GoalRevision` digest.
  * Inspecting `lastRunAt`, `nextRunAt`, schedule state (`active` / `paused`), and linked historical `runId` executions.
  * Full lifecycle mutations: `create`, `edit`, `pause`, `resume`, and `delete`.
  * **Authorization gates (OWN-11 resolved):** Every create/update/resume enforces `(tenantId, principalId)` anti-IDOR ([RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md), `3.7.PL-06`) and verifies caller/standing authorization ([RFC-400](../../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)). **Ownership split:** Subsystem 06 owns this REST/UI surface bound to approved workflow revisions; Subsystem 02 owns Temporal Schedule lifecycle semantics (overlap, timezone/jitter, catch-up, pause-on-failure, skipped/recovered occurrences in `RunStore`); Subsystem 01 owns declarative templates/defaults only (compiling never activates a live schedule); Subsystem 07 owns per-tenant/per-principal quotas, recurrence floors, and `AuditLogSink` records (`P11`/`P17`).

### Staged Agent Release Rollouts, Rollbacks & Operator Feedback API (P12)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P12 - Continuous evaluation and safe agent releases) -->

> **Governing decision (SD-21 resolved, 2026-12-04):** Operator feedback tied to `runId` + immutable `revisionId` / `skillBundleVersion` is **In Scope at Launch** via the `Score` adapter and UI (`ADR-013`, `OWN-09`) under `(tenantId, principalId)` anti-IDOR (`RFC-201`). At launch the control plane tracks `activeRevisionId` per workflow/tenant and provides instant audited one-click rollback (`POST /api/agent/workflows/:id/rollback`, `RFC-400` + `RFC-004` `AuditLogSink`) for new runs while in-flight Temporal runs complete on their pinned `graphIR` revision (`RFC-200`); controlled group validation uses explicit revision targeting or standard `feature-flags` / `cd` drivers. Automated canary traffic-splitting, shadow replay, and consecutive-failure auto-rollback are deferred as `DF-26` — see RELEASE-SCOPE §5 `### Resolved — SD-21`.

* **Staged Rollout & Instant Rollback Controls (V1, as resolved):** Promote tested revisions only after Stage 1/2 gates, track `activeRevisionId`, and roll back immediately to a known-good revision via the audited one-click endpoint.
* **Run-Linked User & Operator Feedback Capture (In Scope at Launch):** Expose an authenticated Backstage API and UI control allowing users and operators to submit structured outcome feedback linked directly to a specific `runId` and immutable `revisionId` / `agentRevision`.

### Authenticated Provider Callback Ingress for Async Operations (P13)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P13 - Durable waiting for external operations) -->

* **Callback Webhook-to-Signal Bridge:** Expose authenticated ingress endpoints to receive asynchronous completion callbacks from external providers (CI systems, deployment controllers, VCS webhooks), verify provider signatures, deduplicate delivery IDs, and signal the corresponding waiting Temporal workflow with the `OperationHandle` correlation key.

### Mid-Run User Reauthorization Flow & Distinct Audit Facts (P14)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P14 - Reauthorization and credential renewal during a run) -->

* **Re-Consent & Reauthorization Endpoint:** When a run enters `reauth_required`, surface the prompt in the Backstage UI/API so the user can refresh delegated consent, trigger a fresh Backstage RBAC check, and signal the paused workflow to resume.
* **Separate Auditable Governance Facts:** Record the initiating actor (`UserRef`), mid-run credential standing/reauthorization event, and human approval decision as three distinct, non-conflated records in the audit ledger.

### Operator Fleet Health & Administrative Recovery Controls (P16)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P16 - Worker-fleet operational controls) -->

* **Admin Fleet Health & Stalled-Run Surface:** Expose authenticated operator endpoints/views summarizing task-queue backlog age, active worker versions, and stalled/abandoned runs, alongside admin-authorized actions to trigger recovery or safe termination.

### Schedule Occurrence Transparency & Policy Configuration API (P17)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P17 - Schedule overlap and missed-run semantics) -->

* **Expose Full Schedule Policy Controls:** Extend the schedule create/update REST API and UI to accept and validate `overlapPolicy`, `timezone`, `jitter`, `catchupWindow`, and `pauseOnFailure` settings.
* **Auto-pause reasons, credential expiry & drift (normative, additive; `3.6.PL-06`):** the Schedule UI MUST display, for each paused/failed schedule, the consecutive-failure auto-pause reason (`pauseOnFailure` threshold + `consecutiveFailures`, from the `RunStore` ledger), the credential/delegation expiry state (`RFC-400` / `TokenBroker`), and remediation controls (re-consent, edit policy, pause/resume, `Run now`). Unauthorized workflow-revision, group-membership, or policy drift between scheduling and dispatch auto-pauses / fails closed (`AUTH_REVOKED` / `POLICY_DENIED`) — never silently continuing under stale privileges.
* **Surface Skipped & Recovered Occurrences in Job History:** Job history views and API responses must display the computed `nextRunAt` timestamp as well as explicit audit entries for ticks that were `skipped` (due to overlap), `coalesced`, `recovered` (after an outage), or `paused_on_failure`.

### Built-In Read-Only Default General Assistant / Triage Workflow (`default-general-assistant`)

> **V1 launch baseline — built-in reference workflow.** The Platform ships a built-in, zero-external-driver reference workflow, `default-general-assistant` (`@backstage-agent/plugin-agent-general-assistant`), so a fresh Backstage installation has an immediately functional, helpful chat experience out of the box when no specialized workflow plugins are installed or no other workflow has been selected. It is the **default fallback**: every chat surface resolves to it when the caller has not selected (or not been permitted to select) a specialized workflow. This section is the authoritative **registry/discovery surface** for that workflow (the `RFC-200` Revision Catalog entry plus the discovery API it is listed through); its authoring contract lives in `01 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)`, its reasoning-runtime behaviour in `03 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)`, and its release-scope baseline in `RELEASE-SCOPE §3.6` (`3.6.PL-20`).

* **SD-07 / `OOS-14` boundary — zero external vendor capability drivers:** The General Assistant bundles **zero** external vendor capability drivers. Its core Day-1 capabilities rely exclusively on Backstage's built-in `platform.*` capabilities (`OWN-07` resolved: `platform.catalog.*`, `platform.search.*`, `platform.urlReader.*`), platform `RunStore` / `ArtifactSink` (`RFC-501`), and `ask_questions` (`CF-14`). Registration adds exactly one data-only `DefinitionManifest` (`irVersion: 1` per `ADR-018`) to the Revision Catalog — no vendor drivers, adapters, or category bundles of any kind.
* **Registry / discovery surface:** The `RFC-200` Revision Catalog carries the immutable `DefinitionManifest` for `default-general-assistant` (canonical identity `(definitionId, manifestDigest, handlersDigest)` per `ADR-018`). The control plane lists it — permission-filtered for the caller — through `GET /api/agent-orchestrator/v1/workflows` alongside installed specialized workflows, so Workflow Discovery & Smart Handoff (`RFC-200` Revision Catalog + `3.3.UR-06.1`) always has a concrete, user-permitted list to explain and hand off to (one-click follow-up chip carrying `entityRef` + context).
* **Default fallback role:** When no specialized workflow plugin is installed or no other workflow has been selected, chat surfaces resolve to `default-general-assistant` as the fallback target; it is never hidden from discovery merely because it is the default. Its Day-1 capabilities (Catalog Q&A with fast-path owner lookups `3.3.UR-06.3`, TechDocs/runbook search with citations `3.5.PL-06`, allowlisted URL/attachment summarization, workflow discovery & smart handoff, and `/troubleshoot` delegation `3.3.UR-05` / `SD-22`) are specified in `01 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)` and `03 §Built-In Read-Only Default General Assistant / Triage Workflow (default-general-assistant)`.
* **Pre-loop intent ambiguity fallback:** When pre-loop `IIntentService` classification (`@catalog`, `@scaffolder`, `@ops`, `@finops` / `/diagnose`, `/scaffold`, `/drift-check`; reasoning-runtime behaviour in `03 §Pre-Loop Context-Aware Intent Routing`) is ambiguous or low-confidence, the control plane/user surface MUST resolve to this read-only `default-general-assistant` (`effect: 'read'`) rather than launching a `write`-capable specialized workflow on a guess; the General Assistant clarifies via `ask_questions` (`CF-14`) or hands off with a one-click follow-up chip.

* **Mandatory guardrails (control plane):** Strictly `effect: 'read'` only (`ADR-007` / `RFC-400`) — zero `write`, `destructive`, or `admin` capabilities — safe to enable by default for authenticated Backstage users (`RFC-201`), while remaining toggleable/configurable via operator `app-config.yaml` (`3.6.PL-11`). Runs execute on Temporal (`RFC-200`), stream via `.addStreamingStep()` (`ADR-017`, `RFC-006`), enforce `(tenantId, principalId)` anti-IDOR (`RFC-201`) and `PermissionsService` checks on all Catalog/TechDocs/Run lookups, scrub all inputs/outputs via `RedactionEngine` (`ADR-008` / `RFC-004`), and meter spend under `RFC-005`. Optional read-only driver progressive enhancement (`CF-10`: `scm`, `ci`, `observability`, `incidents`) applies only when an operator configures such drivers and strictly under `RFC-400` authorization for the caller.

### Backstage `rootConfig` Secret Resolution & Router Factory DI Wiring
<!-- Source: incoming/SECRETS_MANAGEMENT.md -->

* **Consume Secrets Exclusively via `coreServices.rootConfig`:** Because Backstage provides no native `coreServices.secrets` API, all backend plugins and capability modules must read credentials through `coreServices.rootConfig` (e.g., `config.getString(...)`) backed by `${ENV_VAR}` substitution in `app-config.yaml` rather than reading `process.env` directly inside business logic.
* **Centralized Factory Dependency Wiring (`createRouter` / Factory):** Wire both `StateSerializer` (cryptographic checkpoint guard) and `ToolRegistry` (tool pack registry, functional executors, and Zod parameter schemas) at the backend plugin/router factory boundary so core execution modules remain decoupled from concrete encryption and tool implementations.
* **Connections Framework Deferred (`DF-06`):** Backstage's experimental Connections framework (`coreServices.connections` / `ConnectionsService`) is not the launch seam for static credentials ([RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx)): its registry hard-codes 21 built-in connection types, external/custom `ConnectionType` registration is not yet a public Backstage API, and LLM providers, external vector databases, and custom tools therefore cannot be configured under `connections` entries or looked up via `ConnectionsService`, even when using static tokens. Keep static configuration and bootstrap-credential resolution behind `coreServices.rootConfig` and this factory-wiring pattern — with the Token Broker for dynamic/per-tenant credentials (per ADR-001 / RFC-201) — and keep Backstage's own PostgreSQL (`pgvector`) on `coreServices.database` (`backend.database`), so `ConnectionsService` can be adopted cleanly once custom type registration becomes a public Backstage API.

### `runtimeStoreExtensionPoint` & Per-Contract Registration Guards
<!-- Source: incoming/STORAGE_RUNTIME_README_PERSISTENT_STATE.md -->

* **Storage-Agnostic Core Plugin via `runtimeStoreExtensionPoint`:** The core backend plugin must not depend directly on any storage implementation. Expose `runtimeStoreExtensionPoint` in `core-node` with granular per-contract setters (`SessionStore`, `CheckpointStore`, `RunStore`, `ArtifactSink`, `AuditLogSink`) so alternative backends (SQL, Redis, DynamoDB) can register modularly.
* **Reject Duplicate Store Registrations at Boot:** `runtimeStoreExtensionPoint` setters must throw an immediate startup error if two modules attempt to register the same persistence contract.
* **Default Core Database & Startup Schema Migrations:** Default all five contracts to Backstage's `coreServices.database` (supporting Postgres, MySQL, and SQLite) with automatic migration execution on startup, and validate at boot that `ai.runtime.stores.redis.connection` is present whenever any store selects the `redis` backend.

### Stateless `BackstageTemporalBridge` & Commercial Licensing Posture
<!-- Source: incoming/TEMPORAL_BRIDGE.md -->

* **Stateless Request-to-Workflow Bridge:** Keep Backstage backend singleton services completely stateless. At the HTTP router boundary, resolve request-scoped `BackstageCredentials` (`httpAuth.credentials(req)`) and pass serializable `tenantId` and `initiatedBy` principal identifiers into `BackstageTemporalBridge.startAgentThread(...)` so multi-tenant runs never leak request state across concurrent requests.
* **Permissive Commercial Licensing Invariant:** Maintain strict dependency hygiene around permissive open-source licenses (MIT-licensed Temporal SDK + Apache 2.0-licensed Vercel AI SDK) with zero copyleft dependencies so the platform can be white-labeled and distributed in commercial managed Backstage deployments.

### Lightweight Backstage `@temporalio/client` Gateway Configuration
<!-- Source: incoming/TEMPORAL_WORKER.md -->

* **Thin Pass-Through Client Role:** Keep the Backstage backend plugin lightweight by depending solely on `@temporalio/client` (gRPC) for workflow operations against the configured external Temporal cluster (`temporal.address`, `temporal.taskQueue`) and immediately return `202 Accepted` with `{ workflowId, runId }`. All workflow and Activity execution remains isolated in the dedicated out-of-process worker fleet; local development uses the standard Temporal container in Docker Compose with the same separation.

### Schedule Backfill, Immediate Trigger & Visibility Consistency Handling
<!-- Source: incoming/TEMPORAL_WORKERS_AND_SCHEDULES.md -->

* **Manual Trigger & Historical Backfill Actions:** In addition to CRUD and pause/resume controls, expose admin/authorized endpoints for triggering an immediate ad-hoc execution (`schedule.trigger`) and executing bounded historical backfills (`schedule.backfill` with explicit overlap policy).
* **Handle Visibility Eventual Consistency in UI/API:** Because Temporal's schedule listing APIs are eventually consistent, persist authoritative schedule metadata in the control-plane database (or handle read-after-write lag gracefully) so newly created or deleted schedules reflect immediately in Backstage UI lists.

### Non-Circular Extension Collection & Boot Freezing (`plugin.ts`)
<!-- Source: incoming/TOOL_REGISTRY_AND_STATE_SERIALIZER_IMPLEMENTATION_PLAN.md -->

* **Two-Phase Staging & Freeze Boot Pattern:** Eliminate circular dependency loops during Backstage backend startup by:
  1. **Collection Phase (`register(env)`):** Register `toolExtensionPoint` against a stateless in-memory staging array so capability modules can register tools before database or logger services initialize.
  2. **Initialization Phase (`registerInit`):** Once `coreServices.database` and `coreServices.logger` resolve, synchronize staged tool schemas into persistent inventory, seal the active `InMemoryToolRegistry` via `.freeze()`, and inject it into `createAiBackendServices` and `createRouter`.

### Backstage Frontend Capability Preflight Endpoint
<!-- Source: incoming/TOOLS_EXPLANATIONS.md (Section 1.5) -->

* **Pre-Run Readiness & Account-Connection Check:** Expose an authenticated Backstage REST endpoint returning the per-caller capability preflight report (`ready`, `needs_consent`, `expired`, `unreachable`, `denied`) — where `needs_consent` covers the former `connect_account` prompt — so frontend task wizards can prompt users to connect missing OAuth accounts or select valid providers before launching a run. Preflight payloads MUST NEVER expose secret values or OAuth tokens (opaque status + remediation hint only). **Multi-axis connector readiness (normative, additive; `3.6.PL-07`, `RFC-400`):** the report MUST structure connector readiness across four distinct axes rather than collapsing stored authorization into live transport health: (1) **Configuration** — principal visibility & a valid binding (connector configured, bound to the calling principal, and visible to them); (2) **Authorization** — `authorized` | `needs_consent` | `expired` | `denied` (stored grant state only); (3) **Transport/Probe** — `reachable` | `unreachable` | `unobserved`, carrying an `observedAt` timestamp and replica scope, derived only from an actual probe observed by that replica — a replica MUST NEVER infer reachability on replica B solely from a stored OAuth token or from another replica's idle connection; if that replica has not probed, the axis is `unobserved`; (4) **Operation Readiness** — required capability/scope readiness for the intended operation. The four axes are reported independently: `Authorization: authorized` never implies `Transport/Probe: reachable`. **Operation Readiness is still re-verified at actual `CapabilityGateway` invocation/resume time** (`RFC-400:132`; `04 §Four-Way Binding Enforcement & Zero Author-Privilege Inheritance`) — preflight is advisory to the UI, the gateway check at invocation is authoritative.
* **Caller-Provided Tool Isolation & Fail-Fast Capability Check (`3.4.PL-04`; normative):** caller-supplied tool schemas in API requests are strictly client-executed proposals (or rejected if unsupported); they are never promoted into `CapabilityGateway`-executed platform actions without explicit authorization (`RFC-201` / `RFC-400`); unsupported required capabilities fail fast (`blocked_missing_required`) rather than being silently dropped.

### OAuth Callback Binding & CSRF / Substitution Protection
<!-- Source: incoming/TOOLS_EXPLANATIONS.md (Section 5) -->

* **Bind OAuth State to Initiating User & Provider Instance:** At the Backstage HTTP OAuth callback endpoint, cryptographically bind the single-use `state` nonce and PKCE `code_verifier` to both the initiating Backstage `UserRef` (`coreServices.httpAuth`) and the target `providerId` instance—rejecting mismatched callers, replayed states, or callback-substitution attempts.

### Two-Sided Backstage RBAC, Capability Report API & Token Broker Endpoints
<!-- Source: incoming/TOOLS_INTERFACE_OPTIONS.md (Sections 2.3 - 2.5, 3) -->

* **Conditional `driver-capability` Permissions & Two-Sided Authorization:** Register a `driver-capability` resource type with `driver.capability.invoke` and `driver.capability.read` permissions, evaluating conditional rules (`capabilityIs`, `capabilityLayerIs`, `categoryIs`, `providerIs`, `providerInstanceIs`, `effectIs`, `standingIs`, `serviceScopeIs`, `targetOwnedBy`, `dataClassAtMost`, `invokedByAgent`). Enforce two-sided authorization on every call:
  `effective = userPolicy(user, capability, standing, target) ∩ agentManifest(agent) ∩ adminKillSwitch` (an agent's declared manifest acts as a strict ceiling).
* **Per-Caller Capability Report Endpoint (`GET /capabilities?agent=<id>`):** Expose the solver's preflight matrix (`ready`, `needs_consent`, `expired`, `unreachable`, `denied`, `unbound`, `not_served`, `not_permitted`, `disabled`, `degraded`, `not_declared`) so Backstage UI wizards can render targeted prompts (e.g., "Connect GitHub to enable Publish"). The matrix carries no secret values or OAuth tokens; whenever a required capability is not `ready`, launch FAILS CLOSED (`blocked_missing_required`) with an explicit blocked/remediation state — the model MUST NOT answer as if the tool executed. **Multi-axis structure (normative, additive; see Pre-Run Readiness above):** each matrix row reports the four axes independently — Configuration, Authorization (`authorized` | `needs_consent` | `expired` | `denied`), Transport/Probe (`reachable` | `unreachable` | `unobserved` with `observedAt` + replica scope, never inferred from a stored token on another replica), and Operation Readiness — and Operation Readiness is re-verified at actual `CapabilityGateway` invocation/resume time (`RFC-400:132`).
* **Server-Side Token Broker Consent & Account Management Endpoints:** Expose Backstage frontend/backend OAuth 2.0 + PKCE consent endpoints (`github-prod`, `jira-corp`, etc.) and user/admin connected-account revocation views backed by the KMS-encrypted Token Broker.
* **Exact-Intent Write Approval UX:** For `write` / `destructive` capabilities using pure `HttpIntent` drivers, render the exact resolved HTTP method, path, and redacted body on Backstage human-approval screens.

### Backstage RBAC Permissions, OBO Identity Extraction & HITL Approval Surfaces
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 3: Unintended Actions and Permissions) -->

The Backstage control-plane plugin binds every workflow run and tool invocation directly to Backstage's native identity and permission framework:

- **Authenticated Caller Extraction (`HttpAuthService` / `AuthService`):**
  - Every API request and SSE subscription validates the caller via `HttpAuthService` (no `'anonymous'` fallbacks). SSE transport MUST NOT accept reusable bearer tokens in query-string URLs: it uses `fetch`-based SSE with an `Authorization` header, or a short-lived single-use SSE ticket/cookie with Origin/CSRF checks. The control plane extracts the canonical `userEntityRef` and initiates an OBO credential grant via `AuthService` / Token Broker, passing only an opaque `oboGrantRef`—never raw bearer tokens—to Temporal.
- **Granular RBAC (`@backstage/plugin-permission-node`):**
  - Register fine-grained permission rules per capability and risk tier (e.g., `agent.workflow.execute`, `agent.tool.scaffolder.execute`, `agent.tool.k8s.delete`) evaluated via `PermissionsService` against user group membership and target Backstage Catalog entity ownership (`spec.owner`).
- **HITL Approval Dispatch & Callback Endpoints:**
  - When a workflow enters a `WRITE_HIGH` gate, the control plane publishes the `dryRun` diff preview, target `catalogEntityRef`, and expiration deadline to Backstage Notifications (and optional Slack webhook integrations) and exposes an RBAC-protected `/runs/:runId/approvals/:approvalId` endpoint that validates approver authority before signaling Temporal.

### UI Markdown Exfiltration Hardening
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 4: Prompt Injection) -->

To prevent indirect prompt injections from leaking sensitive catalog or repository context via rendered chat responses:

- **Blocked External Image Beacons:** The Backstage UI chat and run-detail Markdown renderer must disable rendering of external `<img>` / Markdown image embeds (`![alt](https://...)`) and enforce a strict Content Security Policy (`img-src 'self' data:`) so crafted URLs cannot trigger automatic browser GET requests to attacker-controlled servers.
- **Link Domain Allowlisting:** Render outbound hyperlinks with `rel="noopener noreferrer"` and restrict auto-linked URLs to approved enterprise domains (e.g., internal Backstage, GitHub Enterprise, observability portals), displaying explicit visual warnings on unverified external links.
- **Uniform application to admin/operator-authored content (`3.6.PL-15`, `Administration Finding #5`):** operator/admin-authored banners, operational notices, notification/inbox cards, and schedule headers use the exact same `3.6.PL-15` safe-Markdown and strict CSP (`img-src 'self' data:`) pipeline as user/assistant content — external images blocked, raw inline HTML escaped, and outbound links allowlisted, regardless of author role.

### SSE Step-Progress Streaming & Speculative Context Pre-Fetching
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 5: Latency and Token Costs) -->

To eliminate perceived latency during multi-step agent runs, the Backstage control plane pairs real-time progress streaming with parallel context warming:

- **Granular SSE Step Events:** Stream structured progress events (`step.started`, `tool.executing`, `approval.required`, `step.completed`) with human-readable status labels (e.g., *"Querying Software Catalog..."*, *"Validating Scaffolder parameters..."*) over the authenticated SSE stream rather than holding the UI silent until final completion.
- **Speculative Pre-Fetching on Session Open:** Upon authenticated drawer or workflow launch (`HttpAuthService`), asynchronously pre-fetch the caller's `userEntityRef`, group memberships, and owned Backstage Catalog components in parallel so initial prompt assembly starts with warm context.

### Unified Multi-Channel Ingress Gateway, Identity Resolution & Egress Renderers
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 6: Gateway and Channel Routing) -->

> **SD-04-resolved scope:** the first-party Slack/Teams bot ingress/egress renderers and proprietary CLI RPC described in this section are deferred as `DF-19` — launch ships Backstage UI, headless REST/SSE, and `AgentWebhookExtensionPoint` only; third-party org plugins may implement chat renderers against the same envelope.

To avoid duplicating agent logic across the Backstage Web UI, Slack/Microsoft Teams, GitHub/GitLab webhooks, and CLI clients, the Backstage control plane implements a channel-agnostic ingress and egress gateway (historical design exploration; see `DF-19`):

1. **Canonical `NormalizedEventEnvelope`:**
   - Thin ingress routers (Backstage React UI HTTP/SSE, Slack/Teams bot endpoints, GitHub/PagerDuty webhook receivers, CLI RPC) validate transport signatures and translate platform-specific payloads into a single internal envelope:
     - `source` (`backstage-ui` | `slack` | `teams` | `github-webhook` | `cli`)
     - `actorUserRef` (canonical Backstage `user:<namespace>/<name>` or verified automation principal)
     - `sessionKey` (deterministic composite routing key)
     - `targetEntityRef` (optional Backstage Catalog entity context)
     - `idempotencyKey` (platform event/delivery ID)
     - `payload` & `attachmentRefs` (oversized files/images offloaded to `ArtifactSink` at ingress)
2. **Cross-Channel Identity Resolver (Zero `'anonymous'` Fallbacks):**
   - External channel adapters verify webhook/signing secrets and resolve external handles (Slack user IDs, Teams AAD OIDs, GitHub logins) to a verified Backstage Catalog `User` entity via Backstage's identity/OAuth bindings *before* dispatching to Temporal.
   - Unresolved external identities are rejected with `PERMISSION_DENIED`; the gateway never falls back to `'anonymous'` or shared default identities.
3. **Deterministic Entity-Scoped Composite Session Keys:**
   - Interactive sessions use `tenant:<tenantId>:user:<userEntityRef>:entity:<catalogEntityRef>:thread:<threadId>`.
   - Event-driven automations use `tenant:<tenantId>:webhook:<provider>:<repoOrService>:<eventSubjectId>`.
   - Sharing the same composite key across surfaces allows a developer to start an incident triage in a Slack thread and continue the exact same session inside the Backstage entity drawer.
4. **Channel-Aware Egress Formatters:**
   - The reasoning runtime emits standard GitHub-Flavored Markdown paired with structured metadata blocks (HITL approval cards, catalog entity refs, trace links).
   - Lightweight egress adapters render surface-appropriate views (Backstage MUI components over SSE, Slack Block Kit cards with character chunking, or GitHub PR Markdown comments) and enforce channel rate-limit backoff.

### Event Broker Debouncing, Cooldowns & Notification Hand-Off
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 7: Proactive Triggers and Scheduling) -->

The Backstage control plane coordinates inbound infrastructure events, alert storm suppression, and asynchronous user hand-offs:

- **Event Ingress & Redis Debounce / Cooldown Windows:**
  - Subscribe to GitHub, PagerDuty, CI/CD, and Software Catalog mutations via `@backstage/plugin-events-node`.
  - Apply a configurable Redis debounce window (e.g., 60 seconds) and per-entity cooldown TTL so correlated multi-service alert bursts are batched into a single root-cause workflow run rather than spawning duplicate investigations.
- **Quiet Hours & `@backstage/plugin-notifications` Hand-Off:**
  - Enforce configurable active-hour windows for low/medium-severity proactive findings so routine checks do not page developers off-hours.
  - When a background run produces an actionable finding or reaches a `WRITE_HIGH` HITL gate, emit a structured notification via `@backstage/plugin-notifications` (in-app Backstage UI + Slack DM) containing a deep link that transitions the isolated trigger session into an interactive user session.

### Stateless SSE Reconnection & Mid-Stream Recovery
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 14: Crash Recovery and State Durability) -->

When a user refreshes their browser tab or a Backstage web pod restarts mid-generation, the control plane recovers live streaming state seamlessly:

- **Temporal Query + Redis Stream Replay:** `llmStepActivity` publishes scrubbed token and step-status deltas to a short-TTL, tenant-scoped Redis Stream (`tenant:<tenantId>:run:<runId>:stream`), while Temporal maintains the authoritative checkpoint state via `getWorkflowProgress`.
- **Authenticated Reconnect (`Last-Event-ID`):** On SSE reconnect, the Backstage endpoint authenticates the caller via `HttpAuthService`, verifies run ownership/RBAC via `PermissionsService`, snapshots current state from `getWorkflowProgress`, and replays missed Redis Stream events from `Last-Event-ID` without interrupting the active Temporal workflow.

### Auth-Wall Notification Hand-Off & Manual Unblock Endpoints
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 16: Bot Detection and Authentication Walls) -->

When a workflow suspends on `AuthenticationRequiredError`, the Backstage control plane provides two RBAC-verified unblock paths via `@backstage/plugin-notifications`:

- **User-Scoped Remote Browser Session:** Dispatches a deep link to an ephemeral, single-user remote browser view bound strictly to the triggering `userEntityRef` so the user can complete corporate SSO/MFA once and signal Temporal to resume.
- **"Paste Content / Upload Document" Fallback:** Provides an inline Backstage drawer action allowing the user to paste the relevant runbook text or upload a file directly into `ArtifactSink`, unblocking the suspended Temporal workflow without browser automation.

### Interactive Memory Citations & User "Forget / Mark Outdated" Controls
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 19: Stale and Conflicting Facts) -->

To keep engineers in direct control of stored context and prevent stale assumptions from persisting across runs:

- **Expandable Memory Attribution Chips:** Surface retrieved Mem0 memories in the Backstage UI drawer as subtle, expandable citations (e.g., *"Using 2 saved preferences · 1 service note"*) showing provenance (`sourceType`) and last-verified timestamp.
- **Forget / Mark Outdated Endpoints:** Expose RBAC- and ownership-verified endpoints (`DELETE /memories/:memoryId`, `PATCH /memories/:memoryId/outdated`). A Forget request revokes the canonical record, writes an `AuditLogSink` entry, and queues backend erasure; report completion only after the selected backend confirms deletion.

### Background Jobs Health Dashboard & One-Click Retry Endpoint
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 21: Silent Failures in Background Tasks) -->

The Backstage control plane exposes operational visibility and recovery controls over all scheduled and event-triggered background executions:

- **"Background Jobs & Health" UI Tab (`RunStore` Ledger):** Query `RunStore` (`scheduleId`, `temporalWorkflowId`, `targetEntityRef`, `status`, `consecutiveFailures`, `diagnosticSummary`, `tokenCost`, `traceUrl`) to render an auditable health view in the Backstage plugin UI.
- **Actionable Failure Cards & RBAC-Protected "Retry Now" Endpoint:** Escalated notifications include deep links to the Temporal Web UI and OTel/Langfuse trace alongside a **Retry Now** action backed by an `HttpAuthService` + `PermissionsService` (`agent.schedule.trigger`) endpoint that records an `AuditLogSink` entry on manual re-trigger.

### Real-Time Streaming Bridge, `<500ms` Acknowledgment & Channel Egress Chunking
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 23: Streaming and Latency Perception) -->

To keep multi-step Temporal executions responsive across the Backstage Web UI and messaging channels without hitting HTTP gateway timeouts or chat API rate limits:

1. **Optimistic `<500ms` First Acknowledgment:**
   - Upon authenticating the caller (`HttpAuthService`) and dispatching the run to Temporal, return an immediate `202 Accepted` / optimistic UI stream acknowledgment within `<500ms`—before Mem0 retrieval, skill hydration, or the first LLM turn begins.
2. **Tenant-Isolated Redis Stream -> Backstage SSE (`createUIMessageStream`):**
   - Temporal Activities publish scrubbed, typed delta events (`step_started`, `tool_status`, `text_delta`, `approval_required`, `done`) to a short-lived Redis Stream (`tenant:${tenantId}:run:${runId}:stream`, `15-minute` TTL).
   - The RBAC-verified Backstage SSE endpoint (`/api/agent/runs/:runId/stream`) tails this stream and adapts events to Vercel AI SDK's UI Message Stream protocol (`useChat`), supporting seamless `Last-Event-ID` replay across browser refreshes and pod restarts.
3. **Surface-Specific Egress Adapters:**
   - **Backstage React Drawer:** Renders live token-by-token `text_delta` streams paired with collapsible Material-UI step accordions (`Reasoning -> Queried Catalog -> Inspected Logs`) that collapse automatically on completion.
   - **Slack & Microsoft Teams:** Suppresses token-by-token streaming (avoiding `429` throttling) in favor of an immediate thread status reply updated in place (`chat.update`) at major step transitions. Final responses are split at paragraph or code-fence boundaries (preserving balanced ```` ``` ```` tags) to stay strictly under platform limits (`< 3,000` characters for Slack Block Kit).

### Active View Context Forwarding & Interactive Clarification Chips
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 24: Ambiguity and Over-Eagerness) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** Explicit entity-page launch handoff In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22: launches pass `{ agentId, input: { entityRef } }` explicitly with visible target confirmation (never silent navigation inference or ambient credentials); author-declared step hydration per `3.5.PL-06`; global ambient `UIContextCollector` excluded by §9 `OOS-16`.

- **UI View Context in Ingress Envelope:** The Backstage React drawer attaches the user's current route context (`currentEntityRef`, `kind`, `namespace`, active plugin tab) to the `NormalizedEventEnvelope` so agents resolve implicit targets automatically.
- **Quick-Reply Option Rendering (CF-14 resolved):** When a workflow enters `AWAITING_CLARIFICATION`, render `ask_questions.options` (`ask_clarification.options` retired in favor of canonical `ask_questions`) as clickable quick-reply chips in the Backstage drawer and interactive buttons in Slack Block Kit, routing selections through the authenticated `/runs/:runId/clarify` endpoint.

### Notification Triage Engine, Alert Deduplication & Quiet-Hours Governance
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 28: Notification Fatigue and False Alarms) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** Platform-side Temporal alert aggregation & quiet-hours workflows permanently excluded by §9 `OOS-18` (RELEASE-SCOPE §5 Resolved — SD-22). Duplicates authoritative `incidents`, `observability`, `communication`, and Backstage `notifications` systems while lacking visibility into external alerts and risking delayed escalations. Workflows emit notifications directly to configured `incidents` / `observability` / `communication` / `notifications` capabilities (CF-10, OWN-07). The Temporal aggregator / `sleepUntil` holding design below is historical exploration only; per-user quiet-hours delivery preferences, if any, are owned by the downstream `notifications` / `communication` drivers, not by Temporal workflows.

To prevent proactive workflows from spamming engineers and causing alert blindness, all outbound notifications route through a deterministic triage and suppression layer atop `@backstage/plugin-notifications`:

1. **Four-Tier Urgency Routing (`SILENT` | `DIGEST` | `ACTIONABLE` | `CRITICAL`):**
   - **`SILENT`:** Expected transient noise or self-healed state; recorded in `AuditLogSink` / OTel telemetry with zero user notification.
   - **`DIGEST`:** Low-urgency hygiene items batched into a per-user / per-team 24-hour digest queue.
   - **`ACTIONABLE`:** Requires engineer review during configured active hours; delivered to Backstage in-app notifications immediately and held for external Slack/Teams delivery until `nextWorkingHourStart` if outside quiet hours.
   - **`CRITICAL`:** Production outage, security alert, or blocked deployment; bypasses quiet hours and pages immediately via Slack/PagerDuty.
2. **Tenant-Scoped Alert Deduplication Fingerprints:**
   - Compute `sha256(tenantId + ruleId + catalogEntityRef + normalizedErrorType)` and store active alert fingerprints in Redis (`tenant:${tenantId}:alert:fp:${hash}`) with a cooldown TTL (default `6h`), suppressing duplicate pings unless severity escalates to `CRITICAL`.
3. **Audited Quiet Hours, Snooze (24h) & Mute Controls:**
   - Store user/team working-hour schedules, **Snooze (24h)** timers, and **Mute Rule for This Service** suppressions in an audited PostgreSQL/Redis policy store (never in Mem0), enforcing RBAC (`PermissionsService`) before allowing team-wide rule muting.

### Notification & Attention Management (normative, `3.2.PL-05`)

> **Normative — previews are disclosure destinations; assigned approvals are never suppressed by mute/quiet-hours (Open WebUI Channels review, Finding #6; no new ADR/RFC, no renumbering):** `notifyUser` push/webhook previews are separate disclosure destinations — restricted snippets are stripped from previews (see `04 §Shared-Channel Core Governance`). Muting a channel or enabling quiet hours suppresses timeline noise only, **never** assigned approvals (`sendApprovalRequest`), which follow explicit SLA escalation rules. SLA escalation itself is emitted through the durable outbox path (bounded retries, `delivery_unknown` on timeout), never as a best-effort progress update.

### Shared Workspace Scope & Non-Goals (normative, `3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`)

> **Normative — no first-party general-purpose team chat in Backstage at launch (Open WebUI Channels review, Finding #1; no new ADR/RFC, no renumbering):** Backstage is focused on task/session/run views, approvals, and artifact inspection. Existing enterprise team chat (`Slack`, `Teams`, `Google Chat`, etc.) is integrated via the core `communication` adapter layer (`SD-04`, `3.6.UR-02`); no first-party general-purpose team-chat system is built inside Backstage for launch — consistent with `DF-19` (first-party bundled chat UI deferred) and `OOS-15` (email ingress permanently out of scope).

* **Explicit non-goal — ephemeral E2EE chat:** Browser/MLS end-to-end-encrypted chat is excluded from Backstage, and TLS in transit, DB encryption at rest, and private channel membership are never presented as E2EE. Any future integration with an E2EE messenger requires explicit opt-in consent and disclosure of what plaintext leaves the encrypted boundary (LLM egress + immutable workflow audit logs).

### Shared-Channel Control-Plane Surface (`3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`) (normative)

> **Normative — the control plane owns session binding, per-turn identity, and disclosure gating for shared channels (Open WebUI Channels review, Findings #2–#6; no new ADR/RFC, no renumbering):** Enforcement lives once in core (`04 §Shared-Channel Core Governance`, `02 §Shared-Channel Thread-to-Session Mapping`, `05 §Shared-Channel Context Snapshots`); this section governs what the control plane surfaces and guarantees. Drivers remain thin, stateless transport adapters.

* **Thread-to-session mapping & passive triggering:** `(tenantId, adapterId, workspaceId, channelId, threadId)` maps to one durable `sessionId` (`3.5.PL-11`, `RFC-501`); each turn/invoked agent spawns an isolated child/branch `runId` so concurrent `@agentA`/`@agentB` invocations in one thread never overwrite each other. Agents respond only to explicit `@mention`, slash/command invocation, or deterministic policy triggers — never ambiently (see `06 §Multi-Party Visibility Scopes`).
* **Immutable context snapshots & edit/delete semantics:** Each turn freezes a bounded snapshot (`N` messages / token budget, `actorType` + speaker identity per message, attachment provenance) anchored to its `runId`; post-start edits/deletes are audit deltas, never silent in-flight mutations; attachment ACLs are re-verified before delayed dispatch/handoff.
* **Per-turn identity & four-check audience gate (`3.6.PL-05`):** Resolve the current speaker every turn with fresh turn-scoped OBO credentials — never the thread creator's (`RFC-201`). Before any `postMessage`/`replyInThread`/`updateMessage`, core enforces source-read, invocation, destination-write, and audience-equivalence checks, re-verified at publication time; on failure it posts a non-leaking status stub and routes details via `notifyUser` (ephemeral/DM) or an authenticated Backstage deep-link re-verifying RBAC/ACLs on open. Audit/UI states that recall after delivery to an external vendor (`Slack`/`Teams`) cannot be guaranteed.
* **Interactive cards, approvals & durable delivery (`3.6.PL-03`, `SD-13`):** `sendApprovalRequest` callbacks bind to `(tenantId, runId, checkpointId, expectedRevision, messageRef, expiresAt)`; vendor signatures are transport integrity only — the control plane resolves the clicker to a platform principal, re-checks live `SD-13` policy and separation of duties (blocking self-approval), and atomically settles `pending → approved | rejected`, syncing resolved/expired/superseded states via `updateMessage` and rejecting duplicate/stale callbacks server-side. Ingress persists `(tenantId, adapterId, eventId)` dedupe keys before HTTP 200 ACK and surfaces `delivery_unknown` / reconciliation states rather than false success.
* **Out-of-Band Collaboration & Non-Projection Rule (`SD-04`, `SD-22`, `3.6.PL-03`; normative):** unstructured team discussion and incident coordination happen out-of-band in external channels (Slack/Teams via third-party adapters calling our REST/SSE/webhook APIs per `SD-04`, consistent with `OOS-16`–`OOS-18`); unstructured chat replies, thread messages, or emoji reactions in external channels **never** approve, steer, resume, or cancel a run — state mutations occur only through authenticated, atomic settlement/control endpoints bound to `(tenantId, runId, checkpointId, expectedRevision)`.
* **Four distinct actions, delayed-dispatch re-checks & attention (`3.2.PL-05`):** **Send to conversation**, **Queue workflow follow-up** (server-persisted per `(threadId, runId)`, own `messageId` + delivery status, surviving reload), **Steer active run** (Temporal signal), and **Stop** stay visibly distinct and never silently convert. Queued follow-ups re-verify speaker permissions, attachment ACLs, and destination audience before dispatch, and editing/cancelling a queued entry never mutates an accepted approval or running execution.

### Multi-Party Visibility Scopes, Deterministic Trigger Gates & Per-Turn Speaker Auth
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 29: Multi-Party and Group Chat Etiquette) -->

Shared collaboration surfaces (Slack `#team-*` / `#incident-*` channels, GitHub PR/Issue threads, multi-user Backstage entity discussions) are treated as untrusted multi-party security zones distinct from 1:1 sessions:

1. **Explicit `visibilityScope` Classification (`DIRECT_PRIVATE` | `SHARED_CHANNEL`):**
   - Every `NormalizedEventEnvelope` declares `visibilityScope`:
     - **`DIRECT_PRIVATE`:** 1:1 Backstage drawer, personal Slack DM, or single-user CLI session.
     - **`SHARED_CHANNEL`:** Multi-user Slack channels, GitHub PR/Issue threads, and shared entity discussions.
2. **Deterministic Pre-LLM Ingress Trigger Gate:**
   - In `SHARED_CHANNEL` contexts, webhook ingress drops general channel chatter deterministically at zero LLM cost unless the agent is explicitly `@mentioned`, invoked via slash command (`/backstage`), or addressed inside an active bot-owned thread.
3. **Per-Turn Speaker Identity Resolution (Never Cache Thread Creator):**
   - Never reuse a thread starter's identity or `oboGrantRef` for subsequent participants. On **every turn** in a shared thread, resolve the exact speaking participant's `actorUserRef` via the Cross-Channel Identity Resolver (rejecting unmapped users with `PERMISSION_DENIED`; zero `'anonymous'` fallbacks) and mint a turn-scoped `oboGrantRef`.
4. **Shared-Channel Output Sanitization & Attribution:**
   - Pass all outbound `SHARED_CHANNEL` replies through a strict egress sanitizer stripping internal-only URLs, private user mentions, and secret patterns, and stamp actions with explicit speaker attribution (e.g., *"Triggered by `user:default/alice` via Backstage Agent"*).

### Dual Local + UTC Timestamp Echo in Schedule & HITL Confirmations
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 30: Time, Timezone, and Recurrence Math) -->

- **Unambiguous Time Display:** Whenever the Backstage UI or Slack card displays a scheduled workflow, maintenance window, or HITL expiration deadline, render both the user's resolved IANA local time and `UTC` side by side (e.g., *"Every Monday at 9:00 AM America/New_York (14:00 UTC)"*).

### Deterministic UI Verification Proof Cards
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 31: Sycophancy and Hallucinated Completion) -->

- **Activity-Sourced Proof Cards:** Alongside the agent's final summary, render deterministic Material-UI **Verification Proof Cards** populated strictly from verified Temporal activity outputs (`entityRef` links, GitHub PR URLs, commit SHAs, CI run links, and verified diff checksums) rather than trusting unverified LLM prose. **SCM proof-card tuple & drift (normative, additive; P5):** PR/CI proof cards bind to `(provider, repository, prId, candidateHeadSha, baseBranch, observedAt)` — never matching by branch name alone — distinguish `pr_found`, `checks_passed`, `approved`, `merged`, `deployed`, and surface `stale` (`headSha !== candidateHeadSha` or changed `baseBranch`) and `refresh_failed` separately from `no_checks`; lookups execute strictly under the viewing principal's SCM credentials (`RFC-201`) with non-enumerating denials.

### Authenticated `/stop` & `/steer` Control Endpoints with `<100ms` SSE Feedback
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 35: Interrupting an Active Run Safely) -->

- **RBAC-Verified Run Control:** Expose `/api/agent/runs/:runId/stop` and `/api/agent/runs/:runId/steer` endpoints protected by `HttpAuthService` and `PermissionsService` (verifying session ownership or admin override) and audited in `AuditLogSink`.
- **Optimistic `<100ms` UI Feedback:** Immediately upon dispatching `abortSignal` or `steerSignal` to Temporal, publish a `cancelling` / `steered` status delta to the run's Redis Stream (`tenant:${tenantId}:run:${runId}:stream`) so the Backstage drawer's **Stop** button and input controls respond in `<100ms`.

### Idempotent Approval Card Lifecycle & Expired-Link UX
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 36: Resuming Paused Workflows Across Days) -->

> **Governing decision (ADR-007 / RFC-400):** OWN-04 is resolved. Card settlement is atomic single-responder via compare-and-swap on `status`/`version` in PostgreSQL; approval signals carry the SHA-256 payload digest recomputed at execution; multi-approver quorum cards are deferred by DF-09.

* **Clarification CAS lifecycle (normative, additive; `ask_questions` / `3.6.PL-04`, matching `RFC-400 §2.6`):** clarification suspensions enforce the same atomic compare-and-swap lifecycle as approval settlement — `pending → resolved | expired | cancelled | superseded` via CAS on `status`/`version` in PostgreSQL. Concurrent or stale-tab submissions against an already-settled clarification MUST receive a deterministic conflict / already-settled response (carrying the settled state) without double-signaling Temporal; the UI card, notification records, and all open tabs MUST update in place immediately to the settled state. Clarification CAS is single-responder only — multi-approver quorum chains remain deferred by `DF-09` and are not pulled into V1 scope.
* **Approval settlement contract (normative, additive; `3.6.PL-03` / `RFC-400 §2.6`; WB4):** `ApprovalDecision` binds to `(tenantId, runId, checkpointId, attempt, payloadDigest, approverPrincipalId)` — never bare `'human'`. The server validates `modifiedArgs` against the full canonical JSON Schema and materializes a **settled approved payload** (never leaving edits as unapplied patches). Caller idempotent retry returns the caller's own settled receipt, while a competing approver winning the CAS race receives `409` already-settled conflict. Approval-signal delivery timeouts are reconciled before reporting failure, and stale approval forms are invalidated across all open viewers via SSE.

* **Deferred preference-save invariant (`DF-25` / `3.5.UR-05.3`, normative):** `DF-25` stays deferred — no standing user-preference writes from clarifications in V1. The preserved schema hook (`preferenceKey?`, `remember?: boolean` on clarification definitions/responses, with preference storage cleanly separated from Mem0 semantic recall) MUST be honoured as follows whenever a future release enables it: (a) the optional preference write is non-blocking and fail-closed — the workflow run resumes with the user's answer regardless of write outcome; (b) the UI renders an independent inline memory-action status (`saved` / `pending` / `not_saved`) linked to "Manage My Memory", claiming `saved` only after confirmed persistence; (c) a saved default NEVER bypasses RBAC or HITL approval (`RFC-400`). In V1, `ask_questions` answers apply strictly to the active run with zero silent preference writes — the hook is metadata-preserved only.

- **Control-Plane Fresh Grant Minting on Approval:** When an authorized reviewer clicks **Approve** on a delayed notification card, the `/runs/:runId/approvals/:checkpointId` endpoint validates caller identity (`HttpAuthService`) and RBAC (`PermissionsService`), mints a fresh `oboGrantRef`, and signals Temporal with `(checkpointId, decision, oboGrantRef)`.
- **Card State Synchronization (`Pending` -> `Approved` | `Expired` | `Drifted`):** Update Backstage Notification records and Slack Block Kit messages in place whenever a checkpoint settles or expires after `7 days`, ensuring double-clicks or days-old links return clear status feedback rather than silent errors.

### Stateless Multi-Surface Thin Clients & Cross-Tab UI Synchronization
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 37: Split-Brain State Across Devices) -->

- **Zero Client-Side State Ownership:** Backstage Web UI drawers, Slack/Teams threads, and CLI clients operate strictly as stateless thin clients—never storing conversation history, workflow checkpoints, or tokens in browser `localStorage` or local CLI files. Every surface binds to the same canonical `sessionKey` and renders authoritative state from Temporal (`getWorkflowProgress`) and Redis Streams.
- **Cross-Tab Synchronization (`SSE` + `BroadcastChannel`):** Multiple open Backstage browser tabs subscribe to `/api/agent/runs/:runId/stream` and coordinate lightweight UI state notifications (`{ type: 'RUN_STATE_CHANGED', runId, checkpointId }`) via `BroadcastChannel` so an approval click or message in one tab updates all open tabs immediately without duplicate submissions.

### Passive Connectivity Banner & Chat Error-Spam Suppression
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 40: Network Offline and Captive Portal Handling) -->

- **Suppress Raw Transport Errors in Chat Transcripts:** Never inject `ENOTFOUND`, `ECONNRESET`, or `ConnectivityDegradedError` messages into `SessionStore` transcripts or Slack threads during transient outages. Surface a passive connection-status indicator (`Offline — Queued, will resume automatically` / `Workstation offline — waiting for reconnect or run in cloud?`) in the Backstage UI drawer and escalate alerts only if an outage exceeds `15 minutes`.

### Streaming Attachment Quarantine Ingress
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 44: Malicious File & Media Payloads) -->

- **Zero Pod-Memory Buffering:** Backstage UI and Slack/Teams ingress endpoints stream binary attachments directly into KMS-encrypted, tenant-prefixed quarantine storage (`tenants/${tenantId}/quarantine/${runId}/${artifactId}`) with `25 MB` size enforcement—never buffering raw user uploads in Backstage backend pod memory or passing raw bytes through Temporal payloads.
- **Attachment upload ingress (`POST /api/agent-orchestrator/v1/attachments`):** the chat composer uploads files (`.txt`, `.md`, `.json`, `.yaml`, `.log`, source-code files, PDFs, raster images `image/png`, `image/jpeg`, `image/webp`, `image/gif`), pasted screenshots, and large pasted code blocks — the Backstage UI auto-collapses code blocks above N lines into a named code attachment chip (user-editable name) rather than dumping raw lines into the composer. Ingress enforces a MIME allow-list and magic-byte validation, and pre-storage streaming byte-size limits *before* committing to `ArtifactSink` (`RFC-501`) — never post-storage size checks: an oversized stream is aborted mid-flight and nothing is committed. After commit, `RedactionEngine` (`STRICT_REDACT`, `ADR-008` / `RFC-004`) scans text/code/extracted document text before the attachment becomes usable.
- **Per-attachment composer lifecycle:** the chat composer surfaces explicit per-attachment states `uploading` → `scanning_and_extracting` → `ready` | `partial` | `failed` (with `omissions[]` such as `truncated_at_bytes`, `unavailable_pages`, `ocr_unavailable_or_failed`, `model_vision_unsupported` on `partial`/`failed`), and blocks turn submission until in-flight `scanning_and_extracting` scans finish. Turn submission propagates any `requireCompleteExtraction: true` declaration to the runtime (`03 §Quarantined Attachment Extraction & Mandatory Taint Promotion`); image attachments additionally require `ModelRegistry` `supportsVision: true` and provider egress / `dataClass: 'regulated'` policy (`3.3.UR-04.2`, `ADR-008`) before original images are sent to `ModelExecutor`.
- **Cross-turn reauthorization:** the control plane re-verifies caller `(tenantId, principalId)` and `PermissionsService` authorization (`RFC-201` / `RFC-400`) on every `ArtifactRef` (and derivative chunks) at turn submission, queued follow-up dequeue (P7 — a file revoked before dequeue fails that message `failed` without leaking content, per `05 §First-Class Durable Session Entity & Relational Lineage (P7)`), and subsequent retrieval/replay. Referencing a prior session/run (`#run:<id>`) includes only the caller-authorized branch/summary and re-authorizes each linked artifact individually.

- **Two-Phase Object + Metadata Commit & Orphan Sweeper (Deploy Anywhere Finding #5; normative):** (1) stream into the KMS-encrypted quarantine key (`tenants/${tenantId}/quarantine/${runId}/${artifactId}`) under bounded streaming quotas; (2) verify SHA-256 checksum, byte size, MIME/magic bytes, and the `ADR-008` redaction scan; (3) atomically publish `status = 'READY'` in PostgreSQL `ArtifactSink` metadata (readers ignore `QUARANTINED` / unverified rows — readers never see partially uploaded or unscanned objects); (4) run a background orphan sweeper that reclaims staged objects lacking a `READY` metadata row (including after unclean `SIGKILL` crashes) and flags metadata rows whose backing blob is missing (`MISSING_BLOB`).

### Break-Glass Admin Endpoints, Slack Freeze Command & Safe-Boot Flags
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 45: Out-of-Band Disaster Recovery ("Break Glass")) -->

- **Out-of-Band Admin Break-Glass API & Slack Command:** Expose a dedicated mTLS/OIDC-protected `POST /api/agent/admin/break-glass` endpoint (authenticated via a dedicated SRE IAM/RBAC role distinct from agent OBO flows) and a `/backstage-agent-freeze` Slack slash command restricted to `@platform-oncall`.
- **Safe-Boot & GitOps Pin Overrides (`BACKSTAGE_AGENT_SAFE_BOOT=true`):** Support startup environment toggles (`BACKSTAGE_AGENT_SAFE_BOOT=true`, `AGENT_DISABLE_DYNAMIC_SKILLS=true`, `AGENT_PINNED_SKILL_SHA=<sha>`) alongside `@backstage/plugin-feature-flags` so SREs can recover from a broken prompt or skill merge via a single Helm/ArgoCD rollback.

### Two-Plane Voice Architecture, Sub-Second Barge-In & Visual Offloading
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 46: Voice, Audio, and Real-Time Interruption) -->
<!-- Resolved SD-05 (2026-12-04): see docs/requirements/RELEASE-SCOPE.md `3.6.UR-03` and `3.2.UR-03`, ADR-016, and RFC-008. The media edge is the out-of-process Voice Worker; barge-in flushes client playback instantly and forwards redacted `steer`/`abort` signals through the control plane. -->

Real-time voice interactions (on-call hands-free triage, incident war rooms, pair-debugging) split the **Sub-Second Media Edge** from the **Durable Temporal Control Plane**:

1. **WebRTC Media Edge (LiveKit / Pipecat) vs. Temporal Action Plane:**
   - Run a dedicated WebRTC voice edge service handling browser/OS Acoustic Echo Cancellation (`echoCancellation: true`), noise suppression, jitter buffers, and transformer-based semantic endpointing at `< 250ms` latency.
   - Delegate actual Backstage queries and infrastructure actions asynchronously to Temporal Workflows while speaking an immediate status acknowledgment.
2. **Sub-Second Barge-In (`< 50ms` Local Flush + Temporal Signal Bridge):**
   - When speech onset is detected during TTS playback, the WebAudio client flushes its local playback buffer in `< 50ms`, cancels the active TTS stream, and forwards a `steerSignal` or `abortSignal` to any in-flight Temporal Workflow.
3. **Out-of-Band Visual Offloading & Authenticated UI Approval:**
   - Push verbose stack traces, diffs, and `WRITE_HIGH` HITL approval cards silently to the caller's Backstage Web Drawer or Slack DM via Redis Streams rather than reading tables/SHAs aloud or accepting voice-only approvals for high-risk mutations.
4. **Multi-Party War-Room Acoustic Privacy:**
   - Require explicit Push-to-Talk, wake-phrase activation (*"Hey Backstage"*), or an explicit `/join-war-room` invite with a visible active-listening indicator—never leaving an unmuted always-listening bot in shared war rooms.

### "Save to Service Runbook" UI Confirmation Action
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 52: Organizational Memory vs. Personal Memory Governance (Who Owns Learned Knowledge?)) -->

- **One-Click Stage-2 Promotion Chip:** When an untainted incident triage or debugging run uncovers a reusable operational finding for an active `catalogEntityRef`, render an interactive **"Save note for ``"** action chip in the Backstage drawer backed by an RBAC-checked (`PermissionsService`) endpoint that promotes the DLP-scrubbed fact into `entityRef`-scoped Mem0 (`verifiedBy: 'user'`).

### Per-Turn Developer Feedback Endpoint & PR Outcome Webhook Ingestion
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 53: Developer Feedback Loops, Calibration & Trust Metrics (Beyond Technical Telemetry)) -->

- **Inline Drawer Feedback Controls (`POST /api/agent/runs/:runId/turns/:turnId/feedback`):** Render Thumbs Up/Down buttons with structured `"Why?"` category chips (`Incorrect Entity/Context`, `Hallucinated Tool/Fact`, `Too Verbose`, `Wrong Environment`, `Other`) on every assistant turn in the Backstage drawer, authenticated via `HttpAuthService` and scrubbed before telemetry ingestion.
  - **Ownership gate & idempotent storage (normative, `3.7.UR-03` / Administration Finding #3):** The endpoint MUST enforce explicit `(tenantId, principalId)` ownership/participant authorization on `:runId` / `:turnId` before any read or write (RFC-201 anti-IDOR; cross-user read/write fails closed with `404`/`403` and zero content leak) and MUST persist each vote keyed by `UNIQUE (tenantId, principalId, runId, turnId)`, carrying `traceId` plus the immutable `revisionId` / `modelId` of the turn per `SD-21`. Duplicate or conflicting submissions SHALL apply idempotent latest-vote update semantics (single-row upsert): a repeated vote updates the stored vote in place, never inflating counts and never fabricating pairwise wins from standalone ratings (`OOS-22`; see `07` §Evaluation Separation, Side-by-Side Agent Safety & Non-Gating Subjective Feedback).
  - **Reference-only storage, redacted comment & triage inspection (normative, `3.7.UR-03` / Administration Finding #4; `OOS-23`):** per-turn feedback is **reference-only** — it MUST NOT persist an unredacted full-transcript copy (attachments/transcripts are reached only via `(runId, turnId, traceId)` in `SessionStore`/`RunStore`) and MUST NOT authorize model fine-tuning/training (`OOS-23`). Any optional free-text comment is DLP-redacted (`ADR-008`) before persistence and before telemetry ingestion. Opening the linked originating run from a triage queue requires live **bounded admin inspection** authorization (`06 §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy`, L278 elevated audit/support permission, `RedactionEngine` pre-serialization) and an immutable `AuditLogSink` record; it never confers resume/steer/cancel/mutate authority.

- **PR Outcome Event Subscription (`@backstage/plugin-events-node`):** Subscribe to repository `pull_request.closed` webhook events matching agent branch prefixes to record merge vs. close-without-merge outcomes against the originating `RunStore` record. **Tuple binding (normative, additive; P5):** outcome records bind to `(provider, repository, prId, candidateHeadSha, baseBranch, observedAt)` (branch-prefix correlation only as a lookup hint, never as the identity match), distinguish `pr_found`/`checks_passed`/`approved`/`merged`/`deployed`, and surface `stale` and `refresh_failed` separately from `no_checks`, strictly under the executing principal's SCM credentials (`RFC-201`) with non-enumerating denials.

#### Expert Review Queue & Adjudication Architecture (DF-17 Post-Launch Extension)

> **Normative — no new ADR/RFC, no renumbering; additive post-launch contract (`DF-17`, `3.6.PL-03`, `3.6.UR-05`, `3.7.PL-05`, `3.7.PL-06`, `3.7.PL-16`, `3.7.PL-17`, `3.7.UR-03`, `SD-12`, `SD-14`, `SD-20`, `SD-21`, `OOS-06`, `OOS-23`, `ADR-003`, `ADR-008`, `ADR-013`).** This subsection reconciles the per-turn feedback endpoint above with the deferred online-evaluation contract (`RELEASE-SCOPE §4 DF-17`) and the `DF-17` Continuous Quality Monitoring Guardrails (`07 §Continuous Quality Monitoring Guardrails (DF-17 Post-Launch Contract)`). V1 launch scope is unchanged (offline CI `3.7.PL-16` + thumbs/KPIs `3.7.UR-03` only, `SD-20`); the rules below are binding whenever `DF-17` post-launch Expert Review queues are enabled, and govern over any conflicting sketch above. Where this subsection conflicts with a deferred sketch, this subsection governs.

* **Workflow Boundary:** Expert Review is a strictly asynchronous quality-assessment queue. It is distinct from runtime HITL approvals (`3.6.PL-03` — digest-bound, single-responder settlement of an in-flight run), from operator feedback capture (`3.6.UR-05` — single-author `Score` tied to `runId` + immutable `revisionId`), from release/prompt promotion (`SD-21` non-gating rule — ratings and reviews NEVER trigger automated rollout or promotion), and from fine-tuning authorization (`OOS-23` — feedback never authorizes model fine-tuning/training). Submitting, adjudicating, or correcting a review case MUST NOT approve, reject, resume, cancel, or mutate any in-flight run, and MUST NOT alter `activeRevisionId` or any Governor-gated `DefinitionManifest`.
* **Multi-Reviewer Blind Isolation & Non-Destructive Adjudication:** A case MAY be assigned to multiple independent reviewers. Peer reviewer scores and automated judge scores MUST be masked from each reviewer until that reviewer submits. Reviewers MAY select explicit `not applicable | insufficient evidence | unable to judge` verdicts — never force a guess. When reviewers disagree, an adjudicator records a verdict and rationale without erasing, overwriting, or de-identifying away either reviewer's original judgment; every original judgment is preserved immutably in `RunStore` per `3.7.PL-05`/`AuditLogSink`, and disagreement, agreement, and adjudication are recorded as separate facts (`ADR-013` / `ADR-003`). Corrected-output proposals are versioned additions (`proposalVersion`, `authorPrincipalId`) that preserve the original output alongside the proposal — never in-place mutation of the original.
* **Access-Time Authz, Redaction & Revocation Lifecycle:** Tenant/resource/purpose RBAC (`3.7.PL-06`) MUST be re-verified on case open and again on submission; a failed re-check fails closed (`404`/`403`, zero content leak) with an `AuditLogSink` denial record. Evidence MUST be gathered strictly through authorized redacted boundaries (`ADR-008` / `RFC-004` — never disabling OTel scrubbing); reviewer-authored corrections MUST pass `ADR-008` redaction/safe rendering before persistence, and unredacted secrets/PII MUST be scrubbed or blocked — never persisted unredacted and never promoted to `3.7.PL-16` golden datasets. Source deletion/revocation/legal holds (`3.7.PL-17`, `3.5.PL-11`) MUST transition affected open or pending cases to `blocked` / `insufficient evidence`, propagating forward exclusion and backward tombstone/purge (legal-hold freeze surfaced to maintainers, Finding #4 above) rather than retaining unredacted copies.
* **Calibration Cohorts & Selection-Bias Disclosure:** Human-vs-judge agreement metrics MUST pair strictly on matched `(occurrence, criterion, evidence, rubricVersion)` cohorts. Targeted failure/disagreement queues MUST be reported separately from representative baseline samples: unmatched, skipped, and `insufficient evidence` cases are excluded from clean agreement denominators and their counts, cohort selection criteria, and selection-bias caveats MUST be disclosed alongside any reported agreement metric. Promoting any reviewed case to `3.7.PL-16` golden datasets requires separate approval/provenance (`approverPrincipalId`, row lineage, immutable `evalDatasetVersion`, `AuditLogSink` per `3.7.PL-05`); reviews alone MUST NEVER trigger promotion (`SD-21`, `OOS-23`).

### Token Broker OAuth / GitHub App Consent & Callback Endpoints
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section A: Provider and authorization design) -->

- **Authenticated Consent Initiation & Callback Routes:** Expose `GET /api/agent/auth/:provider/authorize` and `GET /api/agent/auth/:provider/callback` protected by `HttpAuthService`, CSRF `state` nonces bound to `(tenantId, userEntityRef)`, and PKCE verifiers.
- **KMS-Encrypted Grant Storage & Opaque Handle Issuance:** Store exchanged access/refresh token pairs exclusively inside the Token Broker's KMS-encrypted database table (`agent_oauth_grants`) and return only an opaque `oboGrantRef` handle to the workflow control plane.

### Connection Settings UI, OAuth Callback Binding & Recovery State Machine
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section B: Connection and consent UX) -->

The Backstage control plane provides a dedicated **Agent Connections** settings surface and hardened OAuth lifecycle endpoints:

1. **Connection Lifecycle State Machine:**
   - Track and surface five explicit states per `(tenantId, userEntityRef, providerId, providerInstanceId)`:
     - `connected` (valid grant with required permissions)
     - `insufficient_permission` (connected account lacks scopes/permissions needed by requested capabilities)
     - `expired` (access token expired and refresh unavailable/failed)
     - `revoked` (upstream grant revoked by user or org admin)
     - `reconnect_required` (active run paused awaiting re-authentication)
2. **Connection Settings UI & Endpoints:**
   - Render connected upstream account identity (`providerAccountLogin` / ID), provider instance URL (e.g., `github.com` vs. GHES instance), granted permissions summary, and current state.
   - Expose `HttpAuthService`-authenticated endpoints:
     - `GET /api/agent/connections` (list connections and status)
     - `POST /api/agent/connections/:providerInstanceId/connect` (initiates consent with human-readable permission breakdown)
     - `GET /api/agent/connections/:providerInstanceId/callback` (exchanges code, updates grant, and signals paused runs if applicable)
     - `DELETE /api/agent/connections/:providerInstanceId` (invokes upstream provider token/grant revocation where supported, purges encrypted grant, and logs `AuditLogSink` event)
3. **CSRF, PKCE & Callback-Substitution Protection:**
   - Store a single-use, `10-minute` TTL state record in Redis binding `(stateNonce, pkceCodeVerifier, tenantId, initiatingUserEntityRef, providerId, providerInstanceId, pausedRunId?)`.
   - At callback time, verify the active `HttpAuthService` caller matches `initiatingUserEntityRef` and consume `stateNonce` atomically—preventing CSRF and cross-user callback substitution.

### Backstage Module Extension Points, Package Exports & Principal-Filtered Discovery
<!-- Source: incoming/TOOLS_REGISTRY.md (Sections: Fit with B/C and the possible D deployment, Lifecycle and governance requirements, Recommended implementation sequence) -->

- **Public Package Boundary (`@ai-crew-suite/plugin-platform-node`):** Export canonical `CapabilityDescriptor`, `CapabilityCatalogReader`, and `CapabilityGatewayClient` contracts exclusively from the public `plugins/platform-node/src/index.ts` barrel (removing internal `plugins/_node` cross-imports) and require structured `LoggerService` injection.
- **Boot-Time Snapshot Freeze:** Collect extension-point registrations during Backstage backend module initialization and freeze the compiled `CapabilityCatalog` snapshot before mounting HTTP/SSE routes.
- **Principal-Aware Discovery Endpoint:** Expose `GET /api/agent/capabilities` authenticated via `HttpAuthService` and filtered by `PermissionsService` + active user connection state, returning deterministic availability reasons (`available`, `connect_account`, `not_permitted`, `disabled`, `unbound`) without leaking cross-tenant or unauthorized capability bindings.

### Backstage New Backend System RBAC Wiring (`coreServices.httpAuth` & `coreServices.permissions`)
<!-- Source: incoming/TOOLS_PERMISSIONS_RBAC.md (Sections: What you must write in your plugin code, Core Crew Suite Backend Plugin Router Implementation of RBAC) -->

- **Standard Backstage Permission Exports:** Export canonical `@backstage/plugin-permission-common` definitions (`agentWorkflowExecutePermission`, `agentToolExecutePermission`) from the shared common package so Backstage administrators and external policy wrappers can reference them directly.
- **New Backend System Credential & Permission Wiring:** Backend routes depend on `coreServices.httpAuth` and `coreServices.permissions` (never legacy `coreServices.identity` or `'anonymous'` fallbacks). Every request extracts `credentials = await httpAuth.credentials(req)` and evaluates `permissions.authorize([...], { credentials })` with structured `resourceContext` attributes before dispatching to Temporal or `CapabilityGateway`.

### Backstage Kubernetes & `API` Entity Capability Wiring
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem — Part 2) -->

- **First-Party Kubernetes & API Entity Resolution:** Route `runtime` read queries (`getPodStatus`, `getClusterEvents`) through `@backstage/plugin-kubernetes-backend` using entity-bound annotations (`backstage.io/kubernetes-id`, `backstage.io/kubernetes-label-selector`) and forwarded `BackstageCredentials`, and bind `api-management` actions to Backstage `kind: API` entities (`spec.definition`) so permissions and ownership resolve natively from the Software Catalog.

### Backstage React Drawer Typed UI Stream Parts (`useChat` / SSE Adapter)
<!-- Source: incoming/PI_AGENT.md (Section: How Vercel AI SDK Compares to Pi for a Backstage Plugin) -->

- **Typed UI Event Stream Protocol:** Backstage's React drawer consumes typed SSE stream parts (`text-delta`, `tool-call`, `tool-approval-request`, `tool-result` carrying `uiDetails`) bridged from Redis Streams, enabling native React card rendering for catalog lookups, diff previews, and interactive HITL approval prompts.

### Frontend/Backend AI SDK Package Split & UI Message Stream Protocol
<!-- Source: incoming/PI_AGENT.md (Section: Are Vercel AI SDK's React Hooks a Separate Package from the Backend?) -->

> **Governing decision (ADR-010 / RFC-006):** The package split below survives as a **packaging rule only**. The raw UI Message Stream Protocol is rejected as the wire format: `ModelExecutor` translates AI SDK 7 parts into the canonical `AgentStreamPart` union in the worker, and Redis Streams may serve only as an ephemeral fan-out buffer — never a durable authority (ADR-006).

- **Zero Server-SDK Leakage in Frontend Bundles:** Install `@ai-crew-suite/ai-sdk-react` (`@ai-sdk/react` `useChat`) exclusively in Backstage frontend plugins (`packages/app` / UI plugins) and restrict `ai` + `@ai-sdk/*` provider packages strictly to backend/worker packages.
- **UI Message Stream Protocol Over SSE:** Format the Backstage SSE endpoint (`GET /api/agent/runs/:runId/stream`, backed by Redis Streams) using Vercel AI SDK's **UI Message Stream Protocol** so `@ai-sdk/react` (`useChat`) natively renders streamed text deltas, tool execution states, `uiDetails` cards, and `tool-approval-request` prompts across page reloads.

### Backstage Frontend `ContextCollectorProvider` & Reactive Event Router
<!-- Source: incoming/OVERALL_BLUEPRINT.md (Sections: Strategic Flow: Launching a Backstage Agent, Similarities Between Desktop Agents and AI Crew Suite, Semantic Event Bus & Reactive Triggers) -->

- **Frontend `ContextCollectorProvider` (Non-Secret UI Telemetry Only):** A Backstage React provider captures active UI context (`catalogEntityRef`, active tab/route, selected `environment` filter, `sessionId`) and attaches it to agent launch requests. It **never** reads or serializes raw OAuth/access tokens into JSON payloads; user identity is extracted exclusively server-side via `coreServices.httpAuth`.
- **Reactive Event Bus & Webhook `AgentRouter`:** Ingests signed webhooks and broker events (GitHub/GitLab CI failures, PR events, ArgoCD sync failures, PagerDuty alerts) via Kafka/EventBridge/HTTP ingress, normalizes them into typed `TriggerEvent` envelopes, resolves owning Backstage `Component` entities and authorized agent definitions, and starts deduplicated Temporal workflows.
  - **Anti-Loop & Flood Guards:** Verify webhook HMAC/OIDC signatures, deduplicate by `tenantId:source:eventId` in Redis, ignore self-authored agent commits/PRs/comments to prevent feedback loops, and enforce per-entity concurrency caps.

### "Manage My Memory" Backstage UI & Control Plane API
<!-- Source: incoming/MEM0.md (Sections: "Manage My Memory" UI Layout) -->

To satisfy enterprise transparency, GDPR data-subject access/rectification/erasure rights, and human-in-the-loop correction requirements, the Backstage frontend plugin provides a self-service **"Manage My Memory"** settings view backed by authenticated plugin REST endpoints.

#### 1. Backstage UI/UX Structure
* **Category Grouping Tabs:** Group discrete memory items by metadata `category` tags (e.g., *Preferences, Facts, Work Context, Tech Stack*) rather than displaying an unorganized list.
* **Reverse-Chronological / Importance Sort:** Display most recently extracted or updated records first.
* **Inline Edit & One-Click Delete:** Support inline text editing and immediate single-click deletion without page navigation, plus an **Add Custom Memory** modal/input for explicit user seeding.
* **Provenance Tooltips:** Render a metadata pill/tooltip on hover showing creation/update timestamps and origin lineage (e.g., *"Extracted from Workflow Run #... on Oct 14"* or *"Manually added by user"*).

#### 2. Control Plane REST Endpoints & Security Enforcement
Frontend components must never talk to Mem0 or PostgreSQL directly; all operations route through the Backstage backend plugin (`core-backend`):
* `GET /api/<plugin>/memories` — Lists active memories scoped strictly to `(tenant_id, user_id)` resolved from `httpAuth` + `UserInfoService`, grouped by category metadata. Reads re-apply current `RedactionEngine` / classification policy: when a previously stored entry violates tightened policy, its text fields are masked and tagged `content_restricted` while the opaque `memoryId` is preserved for authorized owner/admin metadata inspection and `PATCH`/`DELETE` by `memoryId` (re-verified via `(tenantId, principalId)` + `PermissionsService`); `content_restricted` text never leaks in list snippets, search matches, notifications, logs, or error payloads, and `memoryId` is never a bearer credential.
* `POST /api/<plugin>/memories` — Manually seeds a user memory (`infer: false` in Mem0 so exact user phrasing is preserved without LLM re-interpretation), tagged with `provenance: 'user_manual'`. **Async write consistency (O18; normative):** explicit user saves (`POST`/`PATCH /memories`) MUST provide synchronous read-your-writes at the canonical PostgreSQL layer — `pending_write` → `active` only after confirmed persistence, or `failed_write` / `reconciliation_required` on uncertain remote Mem0 timeout (never reporting "saved" before confirmation). Asynchronous background extraction jobs MUST carry `(operationId, scopeTuple, subjectKey, writeGeneration)` and check canonical erasure tombstones and current `writeGeneration` immediately before commit, so a stale or retried job can NEVER resurrect a deleted memory or overwrite a newer user edit.
* `PATCH /api/<plugin>/memories/:memoryId` — Verifies record ownership against `(tenant_id, user_id)` and routes the edit through the Memory Manager. The request MUST carry `expectedRevision` (the revision the caller read); the edit is an optimistic version CAS on the immutable `memoryId` — on a stale `expectedRevision` the endpoint returns `409 Conflict` without overwriting the newer revision. If the backing Mem0 replacement is multi-step, reconciliation is idempotent: a retry with the same `expectedRevision` and idempotency key re-reads the canonical PostgreSQL record, completes or no-ops the replacement exactly once, and never double-applies the quota replacement delta (`newUsage - priorEntryUsage`).
* `DELETE /api/<plugin>/memories/:memoryId` — Verifies ownership, transactionally revokes the canonical record and queues backend erasure, emitting an immutable audit entry. Return an accepted/pending result while remote erasure is outstanding.
* **Auth & RBAC:** Every endpoint enforces `httpAuth` credential extraction (no `'anonymous'` fallbacks) and `PermissionsService` checks so users can only view/mutate their own user-scoped memories (while tenant-scoped policies require elevated admin permissions).
* **UI/API presentation states (normative, additive; distinct from internal write status):** along-side the `RFC-501 §2.8` internal write statuses (`active` / `provisional` / `quarantined`, computed by the Memory Manager and never caller-supplied), the "Manage My Memory" UI/API MUST surface exactly these presentation states for an item: `disabled_opt_out`, `active`, `pending_write`, `failed_write`, `pending_deletion`, `deleted`, `held_exception`. `pending_deletion` / `deleted` map to the `RFC-501 §2.9` erasure lifecycle (`PENDING_DELETION` rows excluded from prompt assembly immediately, `COMPLETE` only on verified backend deletion — never report a failed remote erasure as complete); `pending_write` / `failed_write` are client-visible only while the governed write-gate is outstanding/failed (carrying the `PlatformError` code), never presented as `active`. Display uses natural-language memory text with Mem0 ID, owner/scope, provenance class (`USER_EXPLICIT` / `AGENT_SYNTHESIZED_INTERNAL` / `UNTRUSTED_EXTERNAL_DATA`), and timestamps — lowercase internal keys are never required for display.
* **Scoped capacity indicators (normative):** every capacity indicator MUST label its exact partition and unit — at minimum distinguishing active prompt occupancy (`injectedContextTokens` for the current assembled prompt, against `maxPromptTokens`) from storage quota (e.g. bytes/records for the Mem0/PostgreSQL memory partition). A single unlabelled global quota MUST NOT be shown. Both indicators are advisory UI; neither widens authority. **Cross-path atomic quota enforcement (normative, additive):** the configured per-scope memory quota/capacity bound behind the storage-quota indicator is not advisory — it MUST be enforced uniformly across **every** write path (manual UI create/update, model-proposed writes, background extraction, retries, and repair) using replacement deltas (`newUsage - priorEntryUsage`) and serialized per-scope admission (`(tenantId, scopeId)` advisory lock / atomic PostgreSQL quota ledger), never unsynchronized read-then-write checks. Any external provider-side cap without cross-replica atomicity MUST be labelled advisory where surfaced.
* **Independent memory permissions (normative):** `read`, `create`, `update`, `delete`, `opt_out`, and `admin` are six independent server-side `PermissionsService` checks evaluated per call against the verified `(tenantId, principalId)` and the item's scope tuple (`RFC-501 §2.7`). An agent partition is never treated as a shared service-owner ACL: access to an agent-scoped memory confers no rights over user- or organization-scoped memories. One action's grant never implies another (e.g. `read` ≠ `delete`, `opt_out` ≠ `delete`).
* **Feedback guard (normative, `3.5.UR-05.2` / `RFC-501 §2.8`):** user quality feedback/flags (`helpful` / `irrelevant` / `inaccurate` with optional reason, `POST /memories/:memoryId/feedback`) record advisory review signals and per-principal read-time suppression only — an `inaccurate` flag suppresses injection for the flagging principal's reads until reviewed (PostgreSQL suppression metadata is the authoritative gate over Mem0 retrieval). Feedback NEVER grants an unprivileged user unilateral write or delete authority over shared/organizational memories; shared-scope correction/deletion still requires the `update`/`delete` permission (and, for `UNTRUSTED_EXTERNAL_DATA` or shared/organizational scope candidates, the `RFC-501 §2.8` human-approval/quarantine gate). The deferred automated half (`DF-24`) is unchanged.

### Mem0 Governance UI Across Backend Modes
<!-- Source: incoming/MEM0.md (Sections: OSS vs. Platform Versions) -->

The Backstage frontend is the platform's governed memory surface in both backend modes. Mem0 Platform also supplies its own dashboard; treat it as an optional provider administration surface, not a replacement for Backstage identity checks, permissions, or audit records. Self-hosted OSS has no bundled administrative dashboard.

* **End-User View ("Manage My Memory"):** Self-service inspection, inline editing, custom memory seeding, and one-click GDPR deletion requests scoped to the authenticated user, with completion state for asynchronous backend erasure.
* **Tenant Admin View (Policy & Audit):** Governance interface for authoring non-auto-promoted `Policy` records, reviewing `provisional` tenant-scoped facts before activation, and triggering compliant tenant/user data exports.

### Memory Feedback Endpoint (`POST /api/<plugin>/memories/:memoryId/feedback`)
<!-- Source: incoming/MEM0.md (Sections: Implementing Platform Features in Open Source Version) -->

The Backstage control plane exposes an authenticated feedback endpoint wired to the chat UI's thumbs-down / correction drawer:

* **Identity & Ownership Verification:** Resolves `(tenant_id, user_id)` from `httpAuth` / `UserInfoService` (rejecting unauthenticated calls) and verifies via `PermissionsService` that the caller has read/feedback access to `memoryId` within their tenant.
* **Immediate Penalty + Workflow Trigger:** Atomically persists the canonical down-ranking penalty (`feedback_score`), audit record, and any Mem0 synchronization job in platform storage, then triggers the asynchronous Temporal `memoryRepairWorkflow`. Return `202 Accepted` without blocking the user's UI session; mirror feedback to Mem0 only when the selected backend supports it.

### Backstage Auth Provider Delegation for Downstream Capabilities
<!-- Source: incoming/MCP.md (Sections: Auth Brokering for External Service MCPs) -->

The Backstage backend plugin leverages Backstage's native Authentication Provider subsystem to broker downstream user-delegated OAuth access without exposing raw tokens to the workflow engine:

* **Control Plane vs. Execution Plane Split:** The Backstage backend plugin owns OAuth consent flows, callback validation (`callbackIssuer`), and encrypted grant persistence, issuing opaque credential references to the Token Broker rather than acting as a stateful workflow graph executor.

### Backstage Trace Deep-Linking for Workflow Runs
<!-- Source: incoming/LLM_OBSERVABILITY_WITH_LANGFUSE.md (Sections: What Your Dashboard Looks Like) -->

> **Normative — in-Backstage drill-down is core, external waterfall is optional (`3.6.PL-16`, `3.6.PL-05`, `3.6.PL-10`, `3.7.PL-10`, `SD-12` resolved by [ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md); no new ADR/RFC, no renumbering):** the reconciled boundary supersedes any note below (or in `07`) that assumes the Temporal `workflowId` serves directly as the root Langfuse `traceId`. Where notes conflict, the ADR governs.

* **In-Backstage drill-downs are always available in core with zero external dependency:** the Run Inspector DAG, step detail drawer, and durable `RunStore` provenance (`3.6.PL-05`), plus the Usage/Cost Read API rollups (`3.6.PL-10`) and run-projection-to-telemetry correlation (`3.7.PL-10`), render entirely from Backstage/Temporal/PostgreSQL. No Langfuse deployment, OTLP exporter, or `observability.langfuse.baseUrl` configuration is required to inspect a run, its step timeline, or its metering.

### Cross-Cutting UI Accessibility & Interaction Standards (`WCAG 2.2 AA`, `3.7.UR-01`, `3.6.PL-02/03/05`)

> **Normative — Roadmap Finding #2 (additive; no new ADR/RFC, no renumbering):** every Backstage plugin surface in this file targets **WCAG 2.2 Level AA** across all core user and operator journeys (chat/composer, run inspection, HITL approvals/clarifications, memory/artifact review, settings, and administration), as required by `RELEASE-SCOPE.md` `3.7.UR-01` and refined per-surface in `3.6.PL-02`, `3.6.PL-03`, and `3.6.PL-05`.

* **Semantic structure:** surfaces MUST use semantic landmarks (`<main>`, `<nav>`, `<header>`, `<aside>`) with a logical heading order; visible `:focus-visible` rings on every interactive element; explicit `<label>` / `aria-label` names on all inputs and icon-only buttons; and focus/touch parity for hover-revealed controls.
* **WAI-ARIA APG lifecycles:** modal dialogs MUST use `role="dialog"` + `aria-modal="true"` with `Escape` dismissal and focus restoration to the invoking trigger; portaled menus and tabs MUST follow the APG patterns (roving `tabindex`, arrow-key navigation) and MUST never trap focus when non-modal.
* **Live announcements (`3.6.PL-02`):** streaming run surfaces MUST use debounced `aria-live="polite"` status regions for meaningful state transitions (`generating`, `approval required`, `failed`, `stopped`, `completed`) — never token-by-token speech flooding, and never focus theft on background run updates.
* **Equivalent textual/tabular views (`3.6.PL-05`):** the Run Inspector DAG and analytics/usage charts (`3.6.PL-09.1`, `3.6.PL-10`) MUST expose a keyboard-navigable textual/tabular step/attempt tree or table alongside the visual DAG — node/attempt relationships, status, errors, values, and accessible actions — with non-color/non-motion status cues, `prefers-reduced-motion` support, high-contrast support, and 200%–400% zoom reflow. Graph layout uses an open-source layout engine (`ELKjs` or `Dagre`, zero proprietary Enterprise plugin dependencies) decoupled from React Flow rendering, preserves stable node coordinates as live SSE events arrive (no layout thrash), and supports fit-to-view, node search, and collapsed groups alongside keyboard/tabular accessibility (large-graph virtualization remains deferred by `DF-22`).
* **Accessible HITL forms (`3.6.PL-03`):** approval and clarification forms (`3.6.PL-04`) MUST provide `aria-describedby` action-consequence summaries, inline/announced validation errors, and accessible dual local+UTC deadlines (§Dual Local + UTC Timestamp Echo in Schedule & HITL Confirmations); after a security-sensitive TTL expires the only renewal path is an explicit policy-gated `Re-request Approval` flow — TTLs are never silently extended or weakened.

### Internationalization (i18n) & BiDi Architecture (`3.7.PL-01`, `3.2.PL-18`, `3.3.PL-04`)

> **Normative — additive refinement of `3.7.PL-01` and §Localization & Currency Readiness (no new ADR/RFC, no renumbering):** frontend plugins MUST host Backstage translation infrastructure via `createTranslationRef` / `createTranslationResource` (`i18next`) with contextual nested keys, plural forms, and reorderable placeholders, covering product-owned UI strings, accessible names, live-region announcements, and notification templates.

* **Preference precedence & fallback:** UI language follows BCP 47 precedence (`user choice > Backstage host preference > browser negotiation > English default`) with script/region-aware fallback (e.g. `es-MX` → `es` → English) and cross-device persistence of the persisted user preference; on a missing regional translation or a failed catalog load the UI degrades to default English text — never rendering raw semantic key paths.
* **Strict separation & display-only:** UI language, formatting locale, IANA timezone (`3.2.PL-18`), and recorded `Money` currency (`3.3.PL-04`, `DF-14`) are independent axes — a EUR cost renders explicitly as EUR in an English UI without unapproved FX conversion. Localization MUST NEVER alter tool routing, resource resolution, RBAC/policy decisions, user/model/tool content, `AuditLogSink` records, or schedule execution; authored metadata translations, if enabled, require separate review and versioning whenever an approval meaning or model instruction changes.
* **Notification language policy (§Control-Plane Notification Relay & Tenant Target Fencing):** notification language resolves to the recipient's current persisted language preference at delivery time, falling back to the preference captured when the notification was created, then the tenant default; notifications carry the stable `code` + `messageKey` + safe `params?` from `PlatformError` (`3.7.PL-01`) with a safe unknown-code fallback (generic text, never a raw key).
* **RTL / BiDi isolation:** document/fragment `lang` and `dir` (`ltr`/`rtl`) MUST be set per active language; `dir="auto"` / `unicode-bidi: isolate` MUST wrap LTR resource IDs (`entityRef`), code, timestamps, and monetary amounts embedded inside RTL layouts; text expansion, zoom/reflow, and screen-reader labels MUST be validated in both directions.
* **Optional external Langfuse waterfall deep-links correlate strictly via explicit OTel `traceId` metadata — never `workflowId` (`3.6.PL-16`):** when a trace viewer URL is configured, the run detail UI renders the deep-link keyed on the OTel `traceId` recorded in `RunStore` / span metadata (`tenantId` / `principalId` / `workflowRunId` enriched, `ADR-008` redacted before serialization), gated behind backend configuration (`observability.langfuse.baseUrl` or a configured trace viewer URL) and authorized run/trace visibility (Backstage RBAC / `PermissionsService`, `(tenantId, principalId)` anti-IDOR; `profile:inspect_config` + `RedactionEngine` for unredacted provenance detail). Langfuse remains an optional OTel exporter target with zero core runtime dependency (`SD-12` / `ADR-003`); telemetry exports asynchronously out-of-band via OTLP and never blocks, fails, or retries Temporal activities.
* **Graceful fallback when the external tool is unconfigured:** with no Langfuse / trace-viewer URL configured, the Run Inspector falls back to copying the OTel `traceId` or linking to the Temporal UI, with zero impact on run execution, approval settlement, ledger settlement, or feedback persistence. Explicit user feedback (thumbs up/down) is recorded as a first-class `Score` attached to the `traceId` and degrades to local feedback persistence without failing when Langfuse is unconfigured.

### Core Orchestrator Plugin Registry & Unified Control Plane Routes
<!-- Source: incoming/GRAPH_ORCHESTRATOR_INTEGRATION.md (Sections: The Plugin Architecture & Route Registry) -->

Rather than having each domain agent plugin stand up bespoke execution routes and Temporal client wiring, the **Core Orchestrator Backend Plugin** (`plugins-agent-orchestrator-backend`) exposes a singleton workflow registry and a unified REST API surface.

#### 1. Backstage New Backend System Workflow Registration
* **Root-Scoped Registry (`agentWorkflowRegistryRef`):** The core orchestrator exposes a root-scoped service reference (`scope: 'root'`)—or paired `createExtensionPoint`—holding registered `WorkflowBuilder` definitions (`registerWorkflow`, `getWorkflow`, `listWorkflows`) so every domain plugin registers into the same singleton registry instance during `env.registerInit(...)`.
* **Domain Agent Plugin Registration:** Domain backend plugins (e.g., `plugins-alert-tuner-backend`) declare `agentWorkflowRegistryRef` in `deps`, register their compiled workflow definitions at startup, and only mount custom Express routers if domain-specific non-execution endpoints are needed:

```typescript
import { coreServices, createBackendPlugin } from '@backstage/backend-plugin-api';
import {
  agentWorkflowRegistryRef,
  type WorkflowBuilder,
} from '@backstage/plugin-agent-orchestrator-backend';
import { alertTunerWorkflow } from './workflows/alertTuner';

export interface AgentWorkflowRegistry {
  registerWorkflow(workflow: WorkflowBuilder<unknown, unknown>): void;
  getWorkflow(id: string): WorkflowBuilder<unknown, unknown> | undefined;
}

export const alertTunerPlugin = createBackendPlugin({
  id: 'alert-tuner',
  register(env) {
    env.registerInit({
      deps: {
        registry: agentWorkflowRegistryRef,
        httpRouter: coreServices.httpRouter,
      },
      async init({ registry }) {
        registry.registerWorkflow(alertTunerWorkflow);
      },
    });
  },
});
```

#### 2. Standardized Orchestrator HTTP Routes (`/api/agent-orchestrator/v1`)
All Backstage frontend views and external triggers interact with the platform through four unified, `httpAuth`- and `PermissionsService`-protected routes:

| Method | Route                                                        | Description & Governance Enforcement                         |
| :----- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| `POST` | `/api/agent-orchestrator/v1/workflows/:workflowId/execute`   | Validates input against the workflow's Zod schema, verifies tenant/RBAC permissions, resolves caller identity (`tenantId`, `userId`), and starts a Temporal execution. |
| `GET`  | `/api/agent-orchestrator/v1/instances/:instanceId`           | Verifies tenant/owner read access and returns current Temporal execution state, step history, and Langfuse trace deep-link metadata. |
| `GET`  | `/api/agent-orchestrator/v1/instances/:instanceId/artifacts` | Retrieves typed UI artifacts emitted during execution (`ctx.emitArtifact`), scoped strictly to authorized callers. |
| `POST` | `/api/agent-orchestrator/v1/instances/:instanceId/signal`    | Validates HITL approval or external event payloads and dispatches a Temporal Signal to the suspended workflow instance. |

### Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow
<!-- Source: incoming/GRAPH_ORCHESTRATOR_INTEGRATION.md (Sections: Core Engine Execution Flow, The Core Plugin Defines an Extension Point) -->

#### 1. Canonical Plugin & Module Topology
To guarantee deterministic startup ordering in Backstage's New Backend System, the Core Orchestrator exposes an **Extension Point** from its `-node` library package (`@backstage/plugin-agent-orchestrator-backend-node`), and each domain agent workflow is packaged as a targeted **Backend Module** (`createBackendModule`):

```typescript
// plugins/agent-orchestrator-backend-node/src/extensions.ts
import { createExtensionPoint } from '@backstage/backend-plugin-api';
import type { WorkflowBuilder } from './builder';

export interface AgentWorkflowExtensionPoint {
  registerWorkflow(workflow: WorkflowBuilder<unknown, unknown>): void;
}

export const agentWorkflowExtensionPointRef =
  createExtensionPoint<AgentWorkflowExtensionPoint>({
    id: 'agent.orchestrator.workflows',
  });
```

```typescript
// plugins/alert-tuner-backend-module/src/module.ts
import { createBackendModule } from '@backstage/backend-plugin-api';
import { agentWorkflowExtensionPointRef } from '@backstage/plugin-agent-orchestrator-backend-node';
import { alertTunerWorkflow } from './workflows/alertTuner';

export const alertTunerBackendModule = createBackendModule({
  pluginId: 'agent-orchestrator',
  moduleId: 'alert-tuner-workflow',
  register(reg) {
    reg.registerInit({
      deps: { orchestrator: agentWorkflowExtensionPointRef },
      async init({ orchestrator }) {
        orchestrator.registerWorkflow(alertTunerWorkflow);
      },
    });
  },
});
```

Host applications compose the core plugin and any number of domain workflow modules in `packages/backend/src/index.ts` via `backend.add(...)`.

#### 2. Hardened `POST /v1/workflows/:workflowId/execute` Handler
Before dispatching a workflow start request to Temporal, the control-plane route enforces four invariants:
1. **Identity & RBAC Verification:** Extract authenticated credentials via `httpAuth` / `UserInfoService` (resolving `tenantId` and `userId`) and verify `workflow.execute` permission via `PermissionsService`.
2. **Schema Validation (`safeParse`):** Validate `req.body` against `workflowDef.meta.inputSchema.safeParse(input)`, returning a structured `400 Bad Request` on validation failure rather than leaking unhandled exceptions.
3. **Collision-Free Instance IDs:** Generate workflow execution IDs using `agent-${tenantId}-${workflowId}-${crypto.randomUUID()}` (or a tenant-scoped idempotency key) rather than `Date.now()`.
4. **Scoped Metadata Propagation:** Attach `tenantId`, `userId`, and `workflowId` to Temporal `searchAttributes` / `memo` (never raw secrets or unredacted PII) and return `202 Accepted` with `{ instanceId }`.

### Control-Plane Isolation & Dedicated Worker Configuration
<!-- Source: incoming/GRAPH_ORCHESTRATOR_INTEGRATION.md (Sections: Embedded vs. Pooled Temporal Workers) -->

To protect core Backstage IDP responsiveness (Software Catalog, Scaffolder, TechDocs) from CPU- and memory-intensive agent workloads, **SD-02 resolves the earlier embedded-versus-dedicated conflict in favor of one dedicated-only topology**:

* **Client-Only Control Plane in Every Environment:** Backstage backend pods register only data-only workflow manifests and input/output schemas to power API validation and UI discovery. They start, signal, query, and control workflows through `temporalClient` and stream run events, but never import handler code or execute workflows or Activities.
* **Dedicated Workers and External Temporal Only:** All workflow and Activity execution runs in dedicated out-of-process `agent-workflows` Temporal worker pools connected to an external Temporal cluster. There is no `agentOrchestrator.worker.embedded` toggle or alternative co-located worker path.
* **Local Development Parity:** Local development runs the standard Temporal container in the existing Docker Compose stack alongside other infrastructure dependencies, with separate dedicated worker processes. No Temporal server or worker is embedded inside or bundled alongside the Backstage runtime.

### Authenticated SSE Stream Endpoint & Live Markdown UI Card
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addStreamingStep(name, handler, options?)) -->

* **Control-Plane Stream Endpoint (`GET /api/agent-orchestrator/v1/instances/:instanceId/stream`):** Verifies caller identity (`httpAuth`) and tenant/instance read permissions (`PermissionsService`) before subscribing to the instance's `agent:stream_chunk` relay channel and forwarding SSE events to the browser.
* **Dynamic Frontend Rendering:** When an execution enters a node marked as a streaming step in the compiled Graph IR, the Backstage run inspector automatically transitions that node's panel from a standard progress spinner into a **Live Markdown Typing Card** rendering incremental chunks in real time.

### Dynamic Branch Highlighting in the Backstage DAG Visualizer
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addChoice(name, router)) -->

> **Governing visualizer-depth decision (SD-16 resolved):** Resolved as a strictly read-only execution inspector (React Flow, `nodesDraggable={false}`, `nodesConnectable={false}`); see RELEASE-SCOPE §5 `### Resolved — SD-16`. Where notes below conflict, the release scope governs.

* **Deferred dedicated simulation lanes (`DF-22`):** Dedicated side-by-side Comparative Simulation Lanes for `.addHypothesisFork` are deferred post-launch by `DF-22`; at V1, hypothesis branches render as standard parallel DAG nodes with the winning branch highlighted at `merge()` (ADR-017).

* **Multi-Directional Split Rendering:** The Backstage frontend DAG visualizer renders `.addChoice()` nodes as multi-directional decision diamonds.
* **Live Path Telemetry:** As `evaluateChoiceActivity` records the chosen target edge in run history, the UI dynamically highlights the active execution path while dimming bypassed branches for immediate auditability.

### Loop Container & Iteration Telemetry in the Backstage DAG UI
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .repeatUntil(name, config)) -->

* **Grouped Loop Container:** The Backstage frontend DAG visualizer renders `.repeatUntil()` blocks inside a distinct bounding-box container enclosing its nested sub-pipeline steps.
* **Live Iteration Counter:** While execution is active inside a loop block, the UI displays a rotating sync indicator alongside a live iteration badge (e.g., `Turn 2 of 3`) driven by workflow progress telemetry.

### Concurrent Track Grid Visualization in the Backstage UI
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addParallelForEach(name, config)) -->

* **Multi-Column Track Grid:** When execution enters an `.addParallelForEach()` node, the Backstage run inspector expands from a vertical step list into a multi-column **Concurrent Dashboard Track Grid**, rendering each active item as an independent progress lane.
* **Per-Lane Drill-Down:** Expanding any lane displays that specific branch's activity status, retry attempts, and scrubbed execution logs in real time.

### Comparative Simulation Lanes in the Backstage DAG Visualizer
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addHypothesisFork(name, config)) -->

> **Governing visualizer-depth decision (SD-16 resolved):** Dedicated side-by-side Comparative Simulation Lanes are deferred post-launch by `DF-22`; at V1, hypothesis branches render as standard parallel DAG nodes with the winning branch highlighted at `merge()` (ADR-017). Where notes below conflict, the release scope governs.

* **Side-by-Side Hypothesis Lanes:** When execution enters an `.addHypothesisFork()` node, the Backstage run inspector splits into parallel **Comparative Simulation Lanes** showing real-time step progress and intermediate metrics per hypothesis.
* **Winner Highlighting:** Once `merge` resolves, the UI highlights the selected winning branch with a confirmation badge while dimming discarded hypothesis tracks for clear operator auditability.

### Backstage HITL Action Hub Panel & Signed Signal Validation
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .requireApproval(name, config)) -->

* **Dynamic Zod Form Projection:** When a workflow enters a `.requireApproval()` gate, the Backstage frontend run inspector locks forward progress and renders a **Prominent Action Hub Panel** displaying the markdown prompt and dynamically generating validated form inputs from the gate's Zod/JSON Schema.
* **Control-Plane RBAC & Schema Enforcement (`POST /api/agent-orchestrator/v1/instances/:instanceId/signal`):** Before forwarding an approval signal to Temporal:
  1. Authenticate the caller via `httpAuth` / `UserInfoService` and verify tenant membership + required role/permission clearance (`assignedRole` / `PermissionsService`).
  2. Parse and validate the submitted form body against the gate's `schema.safeParse(payload)` on the backend (never trusting client-side validation alone).
  3. Attach the verified `approverEntityRef` and timestamp to the Temporal Signal envelope.

### Dynamic Webhook Callback Ingress & Listening Pulse UI State
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .waitForSignal(name, config)) -->

* **Signed Callback Receiver (`POST /api/agent-orchestrator/v1/webhooks/callback/:tokenId`):** Configured with a dedicated Backstage `httpRouter` auth policy for external webhook ingress. Before signaling Temporal, the endpoint atomically validates:
  1. Cryptographic signature / HMAC verification and `allowedSource` origin checks.
  2. Token expiration (`expiresAt > now`) and single-use consumption (`consumed_at IS NULL`) in PostgreSQL to prevent replay attacks.
  3. Resolution of `(tenantId, instanceId, gateName)` strictly from the server-side token record—never from untrusted URL query parameters or body fields.
* **Listening Pulse UI Component:** When a workflow suspends on `.waitForSignal()`, the Backstage run inspector renders a **Listening Pulse** badge with a live countdown timer (`timeout` remaining) and, for authorized operators, masked diagnostic metadata for the active callback registration (never exposing raw signing secrets).

### Milestone Progress Bar in the Backstage Workflow Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .checkpoint(name)) -->

* **Macro Phase Stepper:** The Backstage frontend run inspector projects `.checkpoint()` nodes from the compiled Graph IR onto a top-level **Workflow Progress Bar**, grouping intermediate micro-steps beneath each milestone.
* **Live Completion Locking:** As execution passes each `.checkpoint(name)`, its milestone indicator transitions to a locked completed state with timestamp and state-digest metadata, giving operators an immediate phase-level summary during multi-hour runs.

### Middleware Extension Badges in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .extend(extensionPlugin)) -->

* **Compiled Middleware Manifest:** `.compile()` records active extension names and `uiBadgeIcon` metadata in the Graph IR manifest.
* **Step Log Panel Decorators:** The Backstage frontend run inspector renders active extension badges (e.g., OpenTelemetry or Slack alert indicators) on wrapped step cards so operators immediately see which cross-cutting policies govern each node.

### Live Billing Tracker Widget & Cost-Center Attribution
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureFinOps(config)) -->

> **Governing decision (ADR-009 / RFC-005):** Tracker values come from the ledger's reserved/settled `Money` snapshots in the run's configured ISO 4217 currency (locale formats display only — it never selects the budget currency); threshold badges map to `warningThresholdPercent`, and exhausted runs surface `FINOPS_BUDGET_EXCEEDED` through i18next UI keys.

* **Live Billing Tracker UI:** When a workflow includes `.configureFinOps()`, the Backstage run inspector renders a real-time **Live Billing Tracker** progress bar displaying accrued spend vs. `maxWorkflowBudget`, soft-threshold warning indicators (`thresholdPercent`), and per-step cost breakdowns.
* **Tenant & Department Cost-Center Stamping:** Global platform interceptors automatically attach corporate department billing codes and `tenant_id` metadata onto workflow execution records and final compliance attestations (`agent:attestation_signed`) for enterprise chargeback reporting.

### Security Compliance Hub & Redaction Counter Badge in Backstage UI
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureCompliance(config)) -->

* **Security Compliance Hub Widget:** When a workflow runs with `.configureCompliance()`, the Backstage run inspector displays an active **Security Compliance Hub** banner indicating active regulatory rule sets (`HIPAA_PHI`, `FINRA_MNPI`, `GDPR_PII`) and retention classification.
* **Live Masking Counter (Zero Plaintext Exposure):** Each `ModelExecutor` call emits redaction counts by category (`{ phiMasked: 3, ssnMasked: 1 }`), allowing the UI to display live confirmation (*"Security Shield Active: 3 PHI elements automatically masked before processing"*) without ever exposing masked values or plaintext PHI to browser logs.

### Quota Optimization Monitor Widget in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureThrottling(config)) -->

* **Live Throttle Telemetry:** When a workflow includes `.configureThrottling()`, the Backstage run inspector displays a **Quota Optimization Monitor** widget showing active tenant concurrency slots, rolling TPM utilization, and per-capability pacing.
* **Self-Stabilizing Wait Banner:** Whenever `CapabilityGateway` or `ModelExecutor` delays an invocation to honor a rate ceiling, the active step node displays an amber status banner (e.g., *"Rate Limit Enforced: GitHub requests temporarily throttled for 12s to prevent rate exhaustion"*) so operators know the workflow is pacing intentionally rather than stalled.

### History Compaction Timeline Marker in the Backstage UI
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureStorage(config)) -->

* **Seamless `instanceId` Continuity:** Because `continueAsNew` preserves the workflow's `workflowId` (`instanceId`), Backstage's instance inspector, SSE stream, and signal endpoints remain bound to the same `instanceId` across compactions.
* **Performance Optimization Badge (`agent:history_compacted`):** When a compaction rollover occurs, the orchestrator emits an `agent:history_compacted` event rendered in the Backstage timeline as an informational marker (*"Performance Optimization: Workflow history compressed and continued natively"*), explaining the reset event counter while keeping macro `.checkpoint()` milestones intact.

### In-Flight Workflow Upgrade Banner in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureVersion(config)) -->

* **Migration Diagnostic Event (`agent:workflow_migrated`):** Whenever an awakened workflow executes an on-the-fly state migration (`v1 -> v3`), the orchestrator emits an `agent:workflow_migrated` event.
* **Operator UI Banner:** The Backstage run inspector surfaces an informational banner (*"Workflow state upgraded from v1 to v3 dynamically by engine"*), giving engineers and auditors clear visibility into why the active state schema shifted mid-execution.

### Outbound SSE Event Shaping & Mandatory Platform Interceptors
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addInterceptor(interceptor)) -->

* **Platform-First Interceptor Precedence:** The Core Orchestrator prepends platform-managed interceptors ahead of workflow-authored `.addInterceptor()` hooks—guaranteeing that every outbound SSE envelope carries verified `tenantId` metadata and strips internal worker debug keys (`internalDebugMetadata`) before reaching the Backstage browser client.
* **Null-Drop Stream Suppression:** Events suppressed (`return null`) by `transformEvent` are dropped prior to Redis Pub/Sub / SSE broadcast, reducing browser noise and bandwidth overhead.

### Circuit Breaker Status Alerting in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureResilience(config)) -->

* **Circuit Breaker Tripped Event (`agent:circuit_breaker_tripped`):** When `CapabilityGateway` trips a capability circuit breaker, it emits an `agent:circuit_breaker_tripped` diagnostic event on the workflow's SSE stream.
* **Capability Health Badge:** The Backstage run inspector highlights the affected capability badge in red with an explanatory banner (*"Direct integration calls to Kubernetes temporarily paused by platform safety circuit breaker"*), distinguishing intentional circuit protection from unhandled worker crashes.

### Terminal Outcome Badges in the Backstage DAG Visualizer
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .setTerminalOutcome(name, handler)) -->

* **Semantic Exit Node Rendering:** The Backstage frontend DAG visualizer renders `.setTerminalOutcome()` declarations as distinct terminal end-caps on the workflow graph.
* **Status-Mapped Visual Indicators:** When a run concludes at a named outcome, the UI locks the run timeline and renders a semantic badge matching the outcome classification (green check for zero-action/success paths, amber shield for short-circuited/insufficient-evidence exits, or red cross for failure terminations).

### Registering & Introspecting `CompiledWorkflowBlueprint` in Backstage
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .compile()) -->

* **Fail-Fast Boot Validation:** Domain backend modules export the result of `.compile()` and pass it to `agentWorkflowExtensionPointRef.registerWorkflow(compiledBlueprint)`. Any topological defect throws immediately during Backstage backend startup (`backend.start()`) before serving traffic.
* **Control-Plane Discovery & UI DAG Rendering:** The Core Orchestrator Backend uses `blueprint.schemas.inputSchema` for `POST /v1/workflows/:workflowId/execute` request validation and serves `blueprint.graphIR` to the Backstage frontend to render the interactive DAG visualizer, RBAC badges, SLA timers, and milestone progress bar prior to execution.

### Dynamic Child-Node Expansion in the React Flow DAG Visualizer
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.catalog.getSystemDependencies(systemId)) -->

* **Live Topology Sub-Graph Rendering:** When an impact-analysis step emits discovered system dependencies (`targetReposForAuditing` / `discoveredComponentCount`) into `TState` or `ArtifactSink`, the Backstage **React Flow** DAG visualizer dynamically expands child component badges beneath the active step node so operators can inspect every downstream service under evaluation.

### Emergency Triage Alert Banner in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.health.flagLivenessFailure(reason)) -->

* **Emergency Triage Event (`agent:emergency_triage_active`):** When a worker flags a liveness failure, the control plane broadcasts `agent:emergency_triage_active` on the run's SSE stream.
* **Operator Lockout & Recovery Banner:** The Backstage run inspector locks forward step controls and displays a high-priority system alert banner (*"System Warning: Unrecoverable node deadlock encountered. Automated container recycling sequence initiated by agent"*), directing operators to the recorded compliance attestation and quarantine state.

### Control-Plane Notification Relay & Tenant Target Fencing
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.notifications.send(targetRef, content)) -->

* **Authenticated Notification Bridge:** The Backstage control plane exposes an internal service-authenticated bridge to `@backstage/plugin-notifications-node` that validates `targetRef` (`user:*` or `group:*`) against the caller's verified `tenantId` boundary—blocking cross-tenant notification routing with `TenantIsolationViolationError`.
* **Run Deep-Link Resolution:** Notification `link` fields route directly to the Backstage run inspector (`/agent-workflows/runs/${instanceId}`) so recipients land on the exact execution graph, approval prompt, or artifact output — Read-Only Authorized Trace/Run Handoff Links (`3.6.PL-05` / `3.6.PL-19` / `3.7.PL-06` / `OOS-23` / `OOS-26`): the link re-verifies RBAC/ACLs on every open and stream tick, is strictly read-only (never steer/cancel/resume/HITL approval), and never clones unredacted transcripts into the recipient's private session history.
* **Notification Language & Localization (`3.7.PL-01`):** notification language resolves to the recipient's current persisted language preference at delivery time, falling back to the preference captured when the notification was created, then the tenant default; each notification carries the stable `code` + `messageKey` + safe `params?` from `PlatformError`, with a safe unknown-code fallback that renders generic text — never a raw key path. All notification surfaces follow `06 §Internationalization (i18n) & BiDi Architecture` (RTL/BiDi isolation for embedded LTR IDs, code, timestamps, and amounts).

### Operational Notices, Live Service State & Audited Policy Acknowledgments (`Administration Finding #5`; `3.6.UR-04`, `3.6.PL-09.1`, `3.6.PL-09.2`, `3.6.PL-15`, `3.7.PL-05`, `OOS-24`)

> **Normative — no new ADR/RFC, no renumbering.** General organization-wide announcements reuse host Backstage announcements/notifications (`@backstage/plugin-notifications`); a built-in global announcement/banner CMS is permanently out of scope (`OOS-24`).

* **Authoritative Service State vs. Authored Notices:** Live kill-switch, circuit-breaker, and preflight degradation states (`3.4.PL-09`, `3.1.PL-06`, `3.6.PL-09.2`) MUST reflect authoritative runtime status — an authored notice is NEVER a kill switch, and sensitive incident details MUST stay scoped to authorized `(tenantId, principalId)` recipients.
* **Dismissible Notices vs. Audited Policy Acknowledgments (`3.7.PL-05`):** Browser-local dismissal of informational banners MUST NEVER be treated as proof of policy or outage acknowledgment; wherever deployment policy requires acknowledgment before action, it MUST be recorded as a server-side, version-bound receipt `(tenantId, principalId, policyVersion, noticeId, acknowledgedAt)` in `AuditLogSink`.
* **Uniform `3.6.PL-15` Sanitization:** All operator/admin-authored banners, notification payloads, and inbox cards render through the `3.6.PL-15` safe-Markdown/CSP pipeline (external images blocked under `img-src 'self' data:`, raw inline HTML escaped, outbound links allowlisted with `rel="noopener noreferrer"`), regardless of author role.

### Backstage Inbox Action Card Projection & Atomic Single-Responder Resolution
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.notifications.requestAction(targetRef, responseSchema)) -->

* **Dynamic Inbox Form Rendering:** The Backstage Notifications frontend renders `requestAction` items as interactive task cards in the user's central notification inbox, projecting form controls directly from `responseSchema`'s JSON Schema definition.
* **Identity/Group Membership Verification & Atomic Claim (`POST /api/agent-orchestrator/v1/tasks/:taskId/submit`):**
  1. Authenticate the caller via `httpAuth` / `UserInfoService` and verify tenant isolation + membership in `targetRef` (matching the exact `user:*` entity ref or resolving transitive group ownership via Backstage Catalog `group:*` relations).
  2. Validate the submitted payload server-side with `responseSchema.safeParse(body)`.
  3. Atomically claim the task (`UPDATE ... SET resolved_at = NOW(), resolved_by = :actor WHERE task_id = :id AND resolved_at IS NULL`) so group-targeted tasks resolve exactly once before signaling Temporal.

### Notifications, Webhooks & External Callback Boundaries (`Administration Finding #7`; `3.6.PL-18`, `3.1.PL-09`, `3.4.PL-03`, `3.4.PL-07`, `SD-04`, `OOS-25`)

> **Normative — no new ADR/RFC, no renumbering.** Additive reconciliation of inbound webhook triggers, interactive external callbacks, personal/group notifications, and governed outbound capability HTTP calls. A general-purpose admin-managed outbound event-webhook subscription/fan-out product is permanently out of scope (`OOS-25`); this section governs the four boundaries below and their shared egress/delivery semantics.

* **Four-Way Boundary:** Keep strictly distinct: (1) **inbound signed webhook triggers** (`3.6.PL-18` / `SD-04` `AgentWebhookExtensionPoint`: constant-time signature/OIDC verification, replay window + PostgreSQL `deliveryId` deduplication, execution under an explicitly scoped service principal, `PolicyEvaluator` authorization, and `untrusted_external` payload wrapping before any LLM prompt or memory write); (2) **interactive external callbacks** (shared-channel approval cards and inbox action cards above; `06 §Shared-Channel Control-Plane Surface`, `06 §Backstage Inbox Action Card Projection & Atomic Single-Responder Resolution`, `06 §Mediated UI Actions & Event-Driven Execution`): possessing or clicking a notification link **NEVER** authorizes an approval — the responder is re-authenticated and live `SD-13` policy and separation of duties are re-checked before atomic compare-and-swap settlement, with duplicate/stale callbacks rejected server-side. **Non-projection rule (`SD-04`, `3.6.PL-03`; normative):** unstructured chat replies and emoji reactions in external channels never trigger approvals or run control mutations (steer/cancel/resume) — only authenticated, atomic endpoints bound to `(tenantId, runId, checkpointId, expectedRevision)` do; (3) **personal/group notifications** (`3.1.PL-09` tenant-fenced `@backstage/plugin-notifications` relay via `ctx.notifications.*`, with sensitive snippets stripped from previews and authenticated deep links that re-verify RBAC/ACLs on open — Read-Only Authorized Trace/Run Handoff Links, `3.6.PL-05` / `3.6.PL-19` / `3.7.PL-06` / `OOS-23` / `OOS-26`); and (4) **governed outbound capability HTTP calls** (`3.4.PL-03` / `3.4.PL-07` via `HttpConnector` / `createGuardedFetch`), never a custom outbound event-webhook subscription engine (`OOS-25`).
* **Outbound Egress, SSRF/DNS & Delivery Semantics:** Any outbound notification preview or governed `HttpConnector` webhook delivery MUST enforce destination allowlisting, private-IP / link-local metadata (`169.254.169.254`) rejection, connect-time DNS pinning, redirect refusal (`redirect: 'error'`), `ADR-008` payload scrubbing, and redaction of destination URLs, query tokens, and signing headers in logs and audit records. Outbound payloads carry a stable `eventId` and `schemaVersion` so consumers can deduplicate. Delivery is honestly **at-least-once / timeout-`delivery_unknown`**: a timeout after receiver commit is recorded as `delivery_unknown` and reconciled before retry — never promised or reported as exactly-once delivery.


### Internal Backstage Policy Evaluation Bridge for Remote Workers
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.permissions.authorize(options)) -->

* **Service-Authenticated Principal Impersonation Endpoint:** The Core Orchestrator Backend exposes an internal endpoint (`POST /api/agent-orchestrator/v1/internal/permissions/authorize`) restricted strictly to Token Broker service tokens (`targetPluginId: 'agent-orchestrator'`), verifying `tenantId` scope and evaluating `PermissionsService.authorize(...)` on behalf of the workflow's verified `actorEntityRef`.

### Schedule Management & Static Control-Plane Housekeeping Split
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.scheduler.scheduleTask(config)) -->

* **Backstage `coreServices.scheduler` vs. Temporal Schedules:** Backstage's native `coreServices.scheduler` is used by `plugins-agent-orchestrator-backend` during `init()` for internal control-plane maintenance tasks (such as memory retention sweeps and expired webhook token cleanup), while user/workflow-registered recurring agent runs use **Temporal Schedules** visible and pausable from the Backstage orchestrator UI. Subsystem 02 owns lifecycle semantics (overlap, IANA timezone + jitter, `catchupWindow`, `pauseOnFailure`, `RunStore` occurrence recording per RFC-501, `02 P11/P17`); Subsystem 06 owns only this REST/UI activation surface; Subsystem 07 owns `AuditLogSink` records and quotas.
* **Schema & RBAC Verification on Schedule Creation:** Before creating a schedule targeting `targetWorkflowId`, the runtime validates `config.input` against `targetWorkflowId`'s Zod `inputSchema` and verifies that the creating principal holds `workflow.execute` permission for that target workflow within `tenantId`.
* **Schedule Editor Ergonomics (`3.6.PL-06`):** Approachable presets — `Once` (one-time future execution), `Hourly`, `Daily`, `Weekly`, `Monthly`, and validated `RRULE`/cron — bound to an explicit IANA timezone. Before saving, display the **next 3–5 computed `nextRuns` timestamps** so DST transitions and schedule cadence are transparent. Each scheduled occurrence creates an **isolated background session** (never silently appending into an active interactive chat; `02 §Trigger-Session Boundary & Isolated-Session Destination`, `3.2.PL-18`).
* **Schedule Header & Actions (`3.6.PL-06`):** Every schedule header displays: bound approved workflow `(definitionId, activeRevisionId)` (`RFC-200`, `SD-21`), execution principal / service identity (`RFC-201`), current authorization status, and configured notification destination (`CF-10`, `OWN-07`). Provide one-click **`Run now`**, **`Pause / Resume`**, and an **Occurrence History** distinguishing `scheduled`, `queued`, `running`, `completed`, `failed`, and `skipped` (e.g., skipped due to overlap policy or paused state) occurrences — each linking to its isolated run/session and DAG Run Inspector (`3.6.PL-05`). Trigger-time revocation surfaces as a `failed` occurrence (`AUTH_REVOKED` / `POLICY_DENIED`) with actionable alert (`3.2.PL-18`), never as a silent skip.

### Related Context Documents Sidebar in the Backstage Run Inspector
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.search.query(text, options)) -->

* **Automated Citation Drawer:** Whenever a step invokes `ctx.search.query()` (and records referenced locations in step telemetry or state), the Backstage run inspector populates a **"Related Context Documents"** sidebar panel with clickable links directly to the inspected TechDocs pages and catalog entities for operator auditability.

### Ingress Principal Extraction & Internal Identity Resolution Endpoint
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.userInfo.getUserInfo(token)) -->

* **Control-Plane Ingress Extraction:** On every authenticated workflow start (`/execute`) or signal (`/signal`) request, the Backstage backend invokes `httpAuth.credentials(req)` and `userInfo.getUserInfo(credentials)` at the HTTP boundary, attaching verified `actorEntityRef` and `ownershipEntityRefs` to the Temporal header envelope.
* **Ingress Header Trust (`3.7.PL-11`; normative):** untrusted inbound `X-Forwarded-*` / identity headers are stripped at ingress and trusted only from configured proxies (never from arbitrary clients); `/readyz` is scoped to local process/DB/Temporal readiness so an optional model provider or OTel collector outage degrades preflight (`3.4.PL-04`) without triggering cascading replica restarts.
* **Internal Profile Lookup Bridge:** For asynchronous webhook or scheduled runs needing profile metadata (`displayName`, `ownershipEntityRefs`) by `userEntityRef`, the control plane exposes a Token-Broker-authenticated internal lookup backed by Backstage's Software Catalog `User` entities.

### Control Plane `coreServices.cache` Dependency Wiring
<!-- Source: incoming/CACHE_MEMCACHE_AND_REDIS.md (Section: How to Use It Programmatically inside your Plugin) -->

* **New Backend System Injection:** The `agentic-workflow-engine` backend plugin registers `cache: coreServices.cache` alongside `logger: coreServices.logger` in `createBackendPlugin({ pluginId, deps, register })` and passes both into `env.registerInit({ deps, init })` to share the host Backstage instance's configured cache backend.

### Voice Ingress & Turn-Detection Architecture (Backstage Frontend to Control Plane)
<!-- Source: incoming/AUDIO_PROMPTS_AND_TRANSCRIPTION.md (Sections: Detecting When a User is Done Speaking, Processing Audio, Terminating Audio Stream, Cloud Infrastructure Topology) -->
<!-- Resolved SD-05 (2026-12-04): see docs/requirements/RELEASE-SCOPE.md `3.6.UR-03`, ADR-016, and RFC-008. Voice ingress ships at launch as `VoiceProviderExtensionPoint` session handshake plus redacted signal dispatch; concrete Micdrop/LiveKit adapters are deferred (`DF-20` / `DF-21`), and audio never terminates in the stateless control plane. -->

To keep the Backstage control plane stateless and horizontally scalable while supporting hands-free engineer voice prompts, audio capture and endpointing are split across a three-layer client/edge pipeline before invoking the standard authenticated Backstage workflow run API:

* **Layer 1 — Browser Acoustic Preprocessing (`getUserMedia` / Web Audio API):** The Backstage frontend captures microphone audio at `16000 Hz` with browser-native Acoustic Echo Cancellation (`echoCancellation: true`) and Noise Suppression (`noiseSuppression: true`) enabled to strip room hum and speaker feedback before transmission.
* **Layer 2 — Edge / Managed Turn Detection (Preferred Over Self-Hosted WebRTC):**
  * **Recommended Topology (Stateless Control Plane):** Terminate WebRTC/WebSocket audio streams at an approved managed edge media/voice gateway (e.g., self-hosted/VPC-isolated LiveKit or compliant ASR gateway) that executes Silero VAD (v5) + semantic turn detection and posts completed utterance events/transcripts to the Backstage plugin over authenticated HTTPS. This avoids opening UDP port ranges (`30000–40000`), operating `coturn` STUN/TURN infrastructure, or pinning stateful WebRTC peers (`werift` + `opusscript`) to control-plane pods.
  * **Self-Hosted Container Fallback:** If compliance mandates on-prem/VPC-only media termination without an external media fabric, isolate WebRTC termination (`werift` + Opus decoding to 16 kHz PCM + `avr-vad` Silero VAD v5 ONNX with ~800–1000 ms hangover time + semantic endpointing) into a dedicated, stateful media-gateway deployment with UDP ingress—never inside stateless Backstage control-plane replicas or serverless functions.
* **Layer 3 — Control-Plane Handoff:** Once an utterance is finalized and transcribed, the resulting text prompt enters the Backstage plugin via the standard `httpAuth`-authenticated, `PermissionsService`-authorized run submission endpoint, preserving identical RBAC, Temporal workflow execution, and SSE streaming semantics as typed prompts.

### Reference Monorepo Package & Dual-Runtime Topology (Non-Normative Iteration)
<!-- Source: incoming/ARCHITECTURE_FILE_LAYOUT.md (Section: Proposed File Architecture -- backstage-plugin-agent-node & backstage-plugin-agent-backend) -->

> **Status Note:** This directory tree represents an early architectural iteration and is a non-binding reference topology; package names and internal module boundaries may evolve in the greenfield rewrite.

The architecture splits the platform across a shared **Node contract package** (`core-node`) and a **Core Backend Orchestration package** (`core-backend`) supporting two execution runtimes from a shared engine core:

* **`backstage-plugin-agent-node` (`core-node` — Contracts, Extension Points & Blueprints):**
  * `extension-points/`: Declares Backstage New Backend System extension points (`platform-driver`, `storage-driver`, `security-driver`) so external driver modules can register capabilities cleanly.
  * `blueprints/`: Enforces strict driver interface contracts via Backstage blueprints.
  * `events/` & `api/`: Houses shared TypeScript contracts (`audit.types.ts`, `system.types.ts`, `workflow.types.ts`, `fluent-api.types.ts`, `context.types.ts`).
  * `utils/validation.ts`: Shared PII/PHI masking and schema validation primitives consumed by drivers.
* **`backstage-plugin-agent-backend` (`core-backend` — Dual-Runtime Orchestration Engine):**
  * **Shared Engine Core (`engine/`):** Hosts the fluent builder trait modules (`agent/`, `memory/`, `retrieval/`, `tools/`, `workflow/`) and `compiler/serialization.ts` (compiling builder state into a serializable JSON Graph IR), accessible to both runtimes.
  * **Runtime 1 — Synchronous HTTP Control Plane (`http/`):** Exposes Backstage HTTP routes (`routes.ts`), authentication/compliance/error middleware (`auth.ts`, `compliance-ctx.ts`, `error.ts`), and `temporal-dispatcher.ts` to validate requests and start/signal workflows.
  * **Runtime 2 — Asynchronous Temporal Worker Loop (`worker/temporal/`):** Runs the worker process (`worker.ts`), workflow interpreter (`workflows/`), side-effecting activities (`activities/`), and injected activity helpers (`context/`).
  * **Cross-Cutting Platform & Low-Level Services (`platform/`, `services/`):** Encapsulates Temporal/Mem0 config, compliance sinks (`audit-logger.ts`, `encryption.ts`, `retention.ts`), Vercel AI SDK clients/streams, RAG pipelines (`chunking.ts`, `embedding.ts`, `reranking.ts`), and Mem0 guardrails.

### Three-Tier Global System Architecture & Live SSE Control Plane
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Sections: Executive Summary & Design Philosophy, Global System Architecture & Tier Diagram) -->

The platform is segregated into three isolated tiers to decouple user-facing streaming UX, control-plane governance, and durable background execution:

1. **Backstage Frontend Tier:**
   * **Reactive Progress Stepper:** Subscribes to Server-Sent Events (SSE) telemetry from the control plane to render live step-by-step execution state, human-in-the-loop approval gates, and recovery progress.
   * **Live FinOps Planner Card:** Consumes real-time token, model, and capability cost telemetry over the SSE client to surface live spend allocation and budget guardrails during workflow runs.
2. **Backstage Node Core Backend Plugin (`core-backend`):**
   * **`WorkflowRegistry` Map:** Stores validated, compiled workflow definitions and ingests blueprint-registered definitions into Temporal (`genericAgenticGraphWorkflow`).
   * **Hardened Event Broker Engine:** Bridges activity/worker lifecycle events (`executeStepActivity` interceptor hooks) to connected clients via internal broadcast channels (with tenant/principal access checks before fan-out).
   * **Express SSE Router:** Exposes authenticated Server-Sent Events endpoints streaming real-time workflow progress and FinOps metrics to the Backstage frontend.
3. **Durable Execution & State Tier:**
   * **Temporal Workflow Engine (`genericAgenticGraphWorkflow`):** Executes compiled graph definitions deterministically and persists visual/run state logs to **PostgreSQL**.
   * **Temporal Worker Containers (Isolated Activity Sandboxes):** Poll Temporal over gRPC to execute side-effecting activities (`executeStepActivity` with interceptor hooks) and coordinate semantic memory and vector retrieval.

### Control-Plane RBAC Guard Activity & Event Emission Contract
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: The Master Deterministic Runtime (Temporal Loop)) -->

* **`evaluateRBACGuard` Activity:** Bridges Temporal workflow step authorization to Backstage's `PermissionsService` (`coreServices.permissions`), evaluating the caller's `BackstageCredentials` / resolved `principalRef` and `tenantId` against the step's required permission rule before allowing privileged capability or model execution.
* **`emitEvent` Activity:** Publishes sanitized, tenant-tagged lifecycle events (`agent:step_enter`, `agent:state_delta`, `agent:step_bypassed_by_permission`, `agent:history_compacted`, `agent:budget_exhausted`) into the Backstage control plane's Hardened Event Broker Engine for SSE delivery and `AuditLogSink` persistence.

### Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`)
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Real-Time Telemetry & Egress Filters (EventBroker) — plugins/agent-orchestrator-backend/src/service/EventBroker.ts) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 / OWN-03 are resolved. The stream gate runs a `fast-redact` hot path plus full `RedactionEngine` scanning unconditionally before any workflow-specific transformer hooks and before wire emission (including `Last-Event-ID` resume and structured error events). Payload treatment only — event framing, replay, and channel topology are resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](../rfc/RFC-006-canonical-run-event-and-stream-protocol.md).

`HardenedEventBroker` mediates outbound Server-Sent Events (SSE) between workflow execution activities and connected Backstage frontend clients through a staged pre-wire transformation and filtering pipeline:

* **SSE Reverse-Proxy Anti-Buffering & Jittered Reconnect Backoff (Deploy Anywhere Finding #7; `3.6.PL-02`, `BD-06`, `ADR-010`/`RFC-006`):** SSE responses MUST emit `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` (disabling reverse-proxy/ingress response buffering), periodic keepalive heartbeats below typical ingress idle timeouts, and client reconnection via bounded exponential backoff with full jitter (`Last-Event-ID` resume) to prevent reconnect storms after replica restarts or proxy drops.
* **Event Envelope Structure (`WorkflowEventEnvelope`):** Wraps outbound telemetry with `{ type, payload, timestamp, runId, tenantId, sequenceId }`.
* **Ordered Pre-Wire Transformer Pipeline (`publishAndTransform`):** Runs registered transformation/redaction hooks sequentially before wire emission. Returning `null` from any hook suppresses the event completely from SSE delivery.
* **Subscription Lifecycle (`subscribe`):** Registers stream listeners and returns an explicit unsubscribe closure (`() => void`) invoked when the HTTP/SSE client connection closes (`req.on('close')`).

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
The prototype `EventBroker.ts` contains five architectural and security flaws that **must be reconciled** in the greenfield control plane:

1. **Key Streams by `(tenantId, runId)` — Never Template `workflowId`:** The prototype emits on `stream:${workflowId}` where `workflowId` is the blueprint/agent definition ID. Multiple concurrent users running the same agent would receive each other's live events, violating tenant and principal isolation! Channel keys must be scoped to `tenant:${tenantId}:run:${runId}`, and the SSE HTTP route must verify caller ownership/RBAC via `PermissionsService` before subscribing.
2. **Replace Process-Local Singleton `EventEmitter` with Distributed Pub/Sub (Redis / PostgreSQL `LISTEN/NOTIFY`):** In a multi-replica Backstage deployment—and because Temporal workers run in separate containers from HTTP API pods—an in-memory `export const globalEventBroker = new HardenedEventBroker()` will drop events whenever the worker and SSE client hit different processes. Back the broker with a distributed pub/sub transport (Redis Pub/Sub or PostgreSQL `LISTEN/NOTIFY`) paired with a bounded replay buffer (`Last-Event-ID` support) for SSE reconnects.
3. **Mandatory Platform Redaction Before Custom Transformers:** `publishAndTransform` must execute `deepSanitizeStateDelta` and the platform's deterministic PII/PHI/Secret redactor **unconditionally** before invoking any workflow-specific `transformerHooks` or emitting to the wire—never relying solely on optional user-registered hooks for compliance safety.
4. **Prevent `MaxListenersExceededWarning` & Memory Leaks / Bounded Subscriber Backpressure (Deploy Anywhere Finding #2):** Node's default `EventEmitter` warns at 10 concurrent listeners per channel. Configure explicit listener limits, enforce per-run SSE subscriber caps, and clean up `transformerHooks` when a workflow blueprint is unregistered or a run terminates. Subscriber backpressure and concurrency invariants (normative): (a) bounded per-run **and** per-tenant SSE subscriber concurrency limits — subscribing beyond either cap is rejected with a typed `429`-class denial / `STREAM_SUBSCRIBER_LIMIT`, never by queueing unbounded listeners; (b) bounded per-subscriber buffer depth (`maxBufferedEvents` / `maxBufferedBytes`) — the subscribe-first replay buffer (`RFC-006 §2.4`) and live fan-out queue are hard-capped per subscriber; (c) max single SSE event payload size — oversized outputs are offloaded to `ArtifactSink` claim-checks (`3.5.PL-01`) and the stream carries only a bounded `ArtifactRef` summary, never an unbounded inline payload; (d) slow-consumer disconnect — when a subscriber's buffer exceeds `maxBufferedEvents`/`maxBufferedBytes`, the broker disconnects that subscriber with a typed `STREAM_BACKPRESSURE_DISCONNECT` frame so it reconnects via `Last-Event-ID` against PostgreSQL `run_events`; a slow viewer must never block Temporal workflow progress or exhaust API replica memory. **Backpressure shedding order (normative, additive):** bounded subscriber buffers shed non-durable ephemeral token deltas (`text.delta` / `status.progress`) first — durable state, approval, and terminal events are never dropped to make room; the disconnecting subscriber resumes cleanly via `Last-Event-ID` (or `snapshotSeq` + tail per `RFC-006 §2.4`) and replays the durable events it missed.
5. **Strict Typing & Deep Clone:** Replace `Function[]` and `any` with typed `EventTransformer<TState>` signatures and `structuredClone(rawPayload)` (since shallow `{ ...rawPayload }` leaves nested objects mutable across hooks).
6. **Revocation Closes Live Streams (Auth & Access Finding #7):** On `TERMINATED_ACCESS_REVOKED` (or principal deactivation / tenant removal / RBAC loss), the control plane emits a terminal `run.terminated` event and immediately terminates/denies active SSE stream subscriptions for the revoked principal across all replicas (via the distributed pub/sub transport in item 2), rather than letting unauthorized streams drain or serving further live/replayed events; reconnect attempts re-authorize via `streamRunEvents` (`06 §SSE Stream Authorization & Anti-IDOR Control`) and are denied.

### Mediated UI Actions & Event-Driven Execution (normative, Extensibility Finding #6; `3.6`, `RFC-400`, `RFC-200`; no new ADR/RFC, no renumbering; launch scope unchanged)

> **Normative — UI/event callbacks are never privileged executors (Extensibility Finding #6):** any Backstage UI message action (`3.6`, including follow-up chips, handoff triggers, and approval-card callbacks) or `HardenedEventBroker` / lifecycle handler that triggers work or side effects MUST route through the standard authentication, RBAC/ACL, `CapabilityGateway` (`3.4.PL-02`, `RFC-400`), Temporal durable execution (`RFC-200`), approval (`sendApprovalRequest`, `SD-13`), and audit pipeline — never executing privileged writes directly inside UI/event callbacks. The callback surface MAY acknowledge and enqueue (`202 Accepted`, `runId`); the side effect itself executes only as a governed, audited Temporal/ToolExecutor invocation under the resolved `(tenantId, principalId)` (or explicit service principal for unattended triggers), re-checked at execution time. Optional UI formatting transforms remain separate from mandatory controls: governed users MUST NOT toggle off mandatory checks, and a mandatory boundary failure MUST fail closed (block the crossing) rather than log and proceed (see `02 §Typed Extension Seams…`, `04 §Typed Extension Seams…`).

### Headless Control-Plane vs. Worker Pod Separation
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Production Deployment Topology Configuration) -->

* **Split Deployment Topology:** Backstage API/UI pods handle synchronous HTTP routing, `httpAuth` / `PermissionsService` checks, Temporal client dispatch, and outbound SSE streaming, while `agentWorker` pods run headless in worker-only mode (`worker.ts`) without exposing HTTP ingress routes.

### Frontend Curated Handoff Actions & Transition Authorization
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 5: First-Class Handoffs Between Scoped Agents (.agent.md)) -->

* **Interactive Handoff Controls:** Curated handoff transitions defined on an agent profile are surfaced in the Backstage Frontend Tier (Reactive Progress Stepper) as explicit human-in-the-loop transition triggers accompanied by the structured plan artifact.
* **Re-Authorization on Handoff Execution:** Triggering a handoff into a write-capable Execution Agent requires an authenticated Backstage POST endpoint that re-validates `PermissionsService` RBAC for the approving principal (`principalRef`) and signs a Temporal approval signal bound to the exact handoff plan hash (preventing plan tampering between review and execution).

### Control-Plane Pre-Dispatch Intent & Entity Routing
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 10: Context-Aware Intent Routing (IIntentService) Before Loop Entry) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Strategy (`'explicit' | 'rule' | 'model-classifier' | 'general-loop'`), root default + per-step override (RFC-001), default `'explicit'`; fast paths never bypass `(tenantId, principalId)` anti-IDOR, `CapabilityGateway` policy, or HITL (RFC-201 / RFC-400), RBAC denial surfaces immediately with zero silent fallback; at-launch auto paths restricted to `read`-effect handlers; rule `exact` full-request match falling through to agent loop or `ask_questions` (`CF-14`) on ambiguity; model classification inside an Activity (RFC-002 §2.1), scrubbed (ADR-008), metered (RFC-005). Entity context is the explicit `entityRef` launch handoff (see `Active View Context Forwarding` note) — never silent navigation inference.

* **Synchronous Fast-Path vs. Durable Temporal Dispatch:** At HTTP run submission, the control-plane router evaluates explicit `@participant` / `/command` prefixes and active Backstage Catalog entity context (`entityRef`) before enqueuing a heavy multi-step Temporal workflow:
  * Single-turn read-only `@catalog` queries can execute via a lightweight bounded activity/fast-path while still emitting standard SSE stream frames (`agent:step_enter`, `agent:state_delta`, `agent:completed`) so the Backstage frontend UX remains uniform.
  * Multi-step `@ops` / `@scaffolder` workflows dispatch directly to Temporal's version-isolated task queue with the resolved intent's narrowed capability profile.

### Webhook & External Event Provenance Gatekeeping
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 11: Workspace-Level Sandboxing & Untrusted Input Gates) -->

* **Ingress Trust Classification:** Backstage webhook and event-ingestion endpoints (GitHub, Jira, PagerDuty, Sentry) verify cryptographic webhook signatures and resolve the upstream actor's organizational identity and repository/entity write permissions via Backstage Catalog + `PermissionsService` before dispatching workflows. Events from unauthenticated or read-only external actors are either dropped, routed to a human triage queue, or restricted to zero-write diagnostic workflows.

### Control-Plane Step Rollback Endpoint & UI Trigger
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 12: Two-Tier Edits & Reversible Workspace Checkpoints) -->

* **One-Click Checkpoint Rollback API:** The Backstage control plane exposes an authenticated `POST /runs/:runId/checkpoints/:checkpointId/rollback` endpoint that verifies `PermissionsService` write/rollback authorization for the requesting `principalRef`, records an audit entry, and sends a signed `rollbackToCheckpoint` Temporal Signal to rewind workflow state and trigger compensating rollback activities. The Run Inspector displays whether side-effecting capabilities already committed and whether compensation is `separate`, `pending`, or `failed` (WB5).

### Transport-Agnostic Client / Agent Host Architecture
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 13: The Client / Agent Host Split (Transport-Agnostic Sessions)) -->

Modeled on VS Code's Agent Host architecture, the Backstage React frontend is completely decoupled from workflow execution and session ownership:

* **Agent Host (Backstage Control Plane + Temporal Execution Engine):**
  * Owns the canonical session lifecycle (`SessionStore`, `RunStore`, `CheckpointStore`), capability execution, and reasoning loop independently of any connected UI tab or chat thread.
  * Closing a browser tab or restarting a frontend pod never interrupts or orphans an active workflow run.
* **Thin, Attachable Multi-Channel Clients:**
  * Multiple clients—the **Backstage React UI**, **developer CLIs** (headless REST/SSE), **CI/CD webhooks** (via `AgentWebhookExtensionPoint`), and org-installed third-party chat plugins—attach to an active `runId` via standardized, transport-agnostic control-plane endpoints (first-party Slack bots deferred as `DF-19`):
    * **Read / Observe Stream (`GET /runs/:runId/events`):** Subscribes to live SSE telemetry (`HardenedEventBroker`) with `Last-Event-ID` catch-up replay.
    * **Mid-Run Steering & Signals (`POST /runs/:runId/steer`, `POST /runs/:runId/signals/:signalName`):** Injects user steering instructions, approval decisions, or cancellation requests into the running Temporal workflow.
* **Hardening Note:** Every attachable client channel (Web UI, CLI, CI webhook, third-party chat plugin; first-party Slack bot deferred as `DF-19`) must authenticate via Backstage `httpAuth` (or verified service/bot identity mapped to a canonical Backstage `principalRef` + `tenantId`) and pass `PermissionsService` authorization before reading stream events or injecting steering commands.

### Built-In Workflow Self-Troubleshooting (`Diagnose Workflow` / `/troubleshoot`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 16: Built-In Self-Troubleshooting (/troubleshoot Over Session Logs)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Read-only diagnostic helper (RFC-400 / ADR-007; mutating effects banned), `(tenantId, principalId)` anti-IDOR (RFC-201), reads only via `RedactionEngine` (ADR-008 / RFC-004) over `RunStore`, `PlatformError` records (OWN-10), `3.4.PL-04` diagnostics, and `ArtifactSink` pointers (RFC-501), metered under a separate diagnostic run ID (RFC-005), no recursive `/troubleshoot`; layered on deterministic preflight (`3.4.PL-04`).

Modeled on VS Code Copilot Chat's structured Agent Debug Logs and `/troubleshoot` slash command, the Backstage control plane exposes a one-click **"Diagnose Workflow"** action (and `/troubleshoot` chat command) for failed, timed-out, or Stop-Hook-blocked runs:

* **Diagnostic Endpoint & UI Action (`POST /runs/:runId/diagnose`):**
  * Triggered from the Backstage Frontend Tier (Reactive Progress Stepper failure banner) or chat command `/troubleshoot <runId>`.
  * Collects the target run's structured execution record from `RunStore` / `AuditLogSink`—including loaded skills/annotations, resolved capability cluster decisions, `PermissionsService` RBAC outcomes, Stop-Hook failure evidence, cache hit/divergence stats, and normalized `ErrorCode` records—and routes them to a dedicated **read-only Diagnostic Meta-Agent**.
* **Actionable Root-Cause Explanation:**
  * Synthesizes a developer-friendly explanation pinpointing exact failure classes (e.g., missing Backstage Catalog annotation, `PermissionsService` role denial, upstream `HttpIntent` timeout, FinOps budget exhaustion, or failing post-condition Stop Hook) along with concrete remediation steps.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Strict Run Ownership & Tenant RBAC Verification:** Before retrieving any trace or invoking `/troubleshoot`, `POST /runs/:runId/diagnose` must authenticate via `httpAuth` and verify via `PermissionsService` that the requesting `principalRef` is the initiating owner or an authorized tenant administrator for `(tenantId, runId)`.
2. **Pre-Diagnostic Trace Scrubbing & Safe RBAC Error Messaging:** Trace logs fed into the diagnostic model must be pre-scrubbed of `SecretEnvelope` markers, raw stack internals, and cross-user PII/PHI, and RBAC denial explanations must report only the missing user-facing permission/role requirement without leaking internal policy rule internals.

### Control-Plane Outcome Webhook Reconciliation (`RunStore` Survival Updates)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 17: Downstream "Survival" Metrics Over Simple Completion Counts) -->

* **Linking External Lifecycle Events to `runId`:** Agent-generated PRs, commits, and Catalog patches embed a deterministic correlation trailer/annotation (`backstage-agent-run-id: <runId>`). When GitHub/GitLab PR webhooks (`merged`, `closed`), Catalog entity processing events, or PagerDuty resolution/re-open webhooks arrive at the Backstage control plane, the event handler updates the corresponding `RunStore` survival record (scoped strictly by `tenantId`).

### Normalized `ErrorCode` Mapping for Quota vs. Throttling Failures
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 18: Rate-Limit Velocity vs. Quota Exhaustion Classification) -->

> **Governing resolution (OWN-10 — resolved; see `07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`):** This section is the Subsystem 06 transport mapping of the canonical `PlatformError` envelope. Codes match exactly — the legacy `QUOTA_EXHAUSTED` below is **renamed** `QUOTA_EXCEEDED` (no synonyms); `code` is the stable machine & i18next key per [ADR-009](../../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md), and `messageKey` drives localized UI.

* **Throttling (transient `429`):** `PlatformError { code: 'RATE_LIMITED', disposition: 'retryable_backoff', httpStatus: 429, retryAfterMs? }` — honour `Retry-After`/`retryAfterMs` via Temporal backoff ([RFC-002](../../rfc/RFC-002-determinism-retries-and-resilience.md)); retries must not count against the logical failure budget nor trigger saga compensation ([RFC-400](../../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)). REST returns `429`; mid-stream failures emit `AgentStreamPart` `run.error` with `{ code, messageKey, retryable: true }` ([ADR-010](../../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md)).
* **Quota / budget exhaustion (hard cap):** `PlatformError { code: 'QUOTA_EXCEEDED' | 'FINOPS_BUDGET_EXCEEDED', disposition: 'non_retryable' | 'budget_exhausted', httpStatus: 429 | 402 | 403 }` — retries halt immediately ([RFC-005](../../rfc/RFC-005-budgets-and-finops-accounting.md), [ADR-012](../../adr/ADR-012-opt-in-goal-reconciliation-architecture.md)).
* **Session concurrency guard (single-active-run-per-session):** `PlatformError { code: 'SESSION_BUSY', disposition: 'non_retryable', httpStatus: 409 }` — returned by `POST /api/agent-orchestrator/v1/sessions/:sessionId/runs` when `sessionId` already has an active `activeRunId`, after `(tenantId, principalId)` anti-IDOR verification per [RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md), with the active `activeRunId` in safe response metadata. Backstage UI renders the non-destructive notice *“Another turn is already active in this session”*, preserves the draft, and attaches the SSE viewer to the active run stream via `Last-Event-ID` (see `06 §Governed Task Session APIs & Cross-Surface Re-Authorization (P7) — Single-Active-Run-Per-Session Multi-Tab Guard`).
* **Actionable User Error Surfacing:** Non-retryable failures (`QUOTA_EXCEEDED`, `FINOPS_BUDGET_EXCEEDED`, `RBAC_DENIED`, `UPSTREAM_AUTH_INVALID`) map to canonical Backstage control-plane `ErrorCode` payloads streamed immediately over SSE (`HardenedEventBroker`) so the Backstage UI renders an actionable remediation banner instead of appearing hung while Temporal exhausts retries.

### Backstage UI Clarification Card & Authenticated Resume Endpoint
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 22: Interactive Mid-Turn Clarification Tools (ask_questions)) -->

* **Live SSE Clarification Card:** When the Backstage Frontend Tier (Reactive Progress Stepper) receives an `agent:clarification_requested` SSE frame from `HardenedEventBroker`, it renders an interactive JSON-Schema-driven choice/input card inline within the active run timeline.
* **Authenticated Clarification Submission (`POST /runs/:runId/clarifications/:questionId`):**
  * Authenticates the caller via `httpAuth`, verifies via `PermissionsService` that the caller owns `(tenantId, runId)` (or holds required approver RBAC when `isApprovalGate: true`), validates the submitted answers against the question's Zod/JSON Schema, and dispatches the `submitClarification` Temporal Signal.

### Versioned Agent Capability Packs (`@internal/agent-pack-*`) via New Backend System
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 24: Bundled "Agent Plugins" as Versioned Capability Packages) -->

Modeled on VS Code's self-contained, versioned **Agent Plugins** and aligned directly with Backstage's New Backend System (`createBackendModule`), domain teams publish **Agent Capability Packs** (e.g., `@internal/agent-pack-kubernetes`, `@internal/agent-pack-finops`, `@internal/agent-pack-scaffolder`) as versioned NPM packages that wire cohesively into the core orchestrator at startup:

* **Cohesive Pack Registration Surface (`AgentCapabilityPack`):**
  * Using `core-node` extension points (`platformDriverExtensionPoint`, `capabilityPackExtensionPoint`), a single Backstage backend module atomically registers:
    1. **Scoped Agent Personas & Handoff Definitions:** Domain-specific read-only triage and approval-gated execution agent profiles.
    2. **Entity-Scoped `SKILL.md` Playbooks & Glob Rules:** Procedural runbooks bound to Backstage entity kinds, annotations (`agent.io/skills`), or file globs.
    3. **Typed `CapabilityDescriptor` Sets:** Governed `HttpIntent` and `NativeAdapter` tools grouped under a dedicated virtual tool cluster (e.g., `k8s_diagnostics`, `finops_queries`).
    4. **Post-Edit Validators & Stop Hooks:** Domain-specific OPA/Conftest policies, schema checks, and predicate verifiers.
    5. **Ordered Lifecycle Hooks:** Domain telemetry enrichers or redaction rules attached to `before_prompt_build` / `after_tool_call`.
* **Fail-Fast Boot & Conflict Detection:** During `registerInit`, the control plane validates all registered packs—rejecting duplicate capability IDs, invalid schemas, or circular agent handoffs before opening HTTP routes or polling Temporal task queues.

### Live Checklist Progress Streaming to Backstage UI — Live UI updates
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 25: First-Class In-Context Todo List State (manage_todo_list)) -->

* **Real-Time UI Progress Synchronization:** Whenever `manage_todo_list` updates task states, `HardenedEventBroker` emits a sanitized `agent:todo_updated` SSE event (`tenantId`, `runId`, `items`, `checklistRevision`) so the Backstage Frontend Tier (Reactive Progress Stepper) displays live step-by-step checklist progress to engineers in real time.
* **Advisory Working Plan vs. Authoritative Execution Truth (hardened, Live UI updates):** The stepper renders the checklist strictly as an **advisory working plan** — visually and semantically distinct (separate "Model plan (advisory)" panel/label, advisory styling) from the authoritative Temporal step/DAG status view (`RFC-200`), `PolicyEvaluator` / HITL approval decisions (`RFC-400`), and `ADR-012` Goal Reconciliation convergence (`converged`). Checklist `completed` is never rendered as verified outcome, approval, or DAG/step success; the authoritative panels always win on conflict. Each item surfaces its optional `evidenceRef` (`ArtifactRef` / tool-call ID) via the existing `ArtifactViewer` when present, and unevidenced `completed` items are labelled unverified self-reported completion. A revision inspector exposes monotonic `checklistRevision` (`v1`, `v2`, …) history so users can inspect plan revisions and distinguish unverified self-reported completion from evidenced work.
* **Scoped rendering & post-approval isolation (hardened):** The UI groups items by `scopeKey` (`'main'` or per-`.addParallelForEach` `branchId`) so parallel branches' advisory items render in their own scoped lanes without implying shared `in_progress` ownership. Post-approval checklist edits (revision increments) render as new advisory revisions only; the bound `RFC-400` `ApprovalPayload` digest panel remains immutable and is never re-rendered, expanded, or re-scoped by checklist mutations. Checklist updates replayed after Temporal Activity retries (`RFC-002`, keyed `(runId, stepId, checklistRevision, itemId)`) are deduplicated in the UI — no flicker, double-count, or duplicate revision rows.
* **Durable replay on live-tail handover:** `agent:todo_updated` is persisted as a durable `run_event` (monotonic `seq`, `Last-Event-ID` replay, §SSE Reconnection) so reconnected clients replay checklist revisions in order and re-attach to the live tail without losing the advisory plan.

### Multi-Channel Approval Gates (Backstage UI & third-party chat plugins) with Owner RBAC
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 29: Interactive vs. Autonomous Terminal & Tool Risk Classification) -->

* **Consistent Approval Cards Across Channels:** Both the Backstage Frontend Tier (Reactive Progress Stepper) and org-installed third-party chat plugin clients (first-party Slack bot deferred as `DF-19`) render the staged diff, target Catalog entity owner, blast radius, and Approve/Reject actions for `DESTRUCTIVE_MUTATION` requests.
* **Authorized Approver Verification:** The `POST /runs/:runId/approvals/:approvalId` endpoint verifies via `PermissionsService` and Backstage Catalog ownership (`spec.owner`) that the approving `principalRef` is authorized to approve mutations on the target resource (enforcing four-eyes / non-self-approval when required by tenant policy) before signaling Temporal.

### Catalog & TechDocs Incremental Re-Index Event Hooks
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 31: Content-Addressed Workspace Indexing & Merkle Tree Sync) -->

* **Event-Driven Manifest Reconciliation:** The Backstage control plane subscribes to Catalog entity processing updates (`catalog.entity.updated` / `deleted`) and authenticated VCS push webhooks, passing the entity UID and Git blob/tree SHAs to the incremental indexer to trigger delta-only re-embedding. Webhook deliveries are deduplicated by `deliveryId` at ingress (`07 §Schedule Acceptance Checks` check 5) and additionally fenced by the monotonic `(sourceRevision, indexGeneration)` fencing token (`05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync`): an out-of-order or replayed delivery with an older token is recorded as `skipped` and never regresses the active generation or resurrects a `deleted` / `access_revoked` source. Client-supplied Git SHAs / content hashes are dedup hints only; the indexer re-verifies server-side digests of fetched bytes before trusting them.
* **Explicit Lifecycle State Machine & Structured Sync Reporting (normative):** Every source and collection reports an explicit state — `pending`, `processing`, `ready`, `partial`, `failed`, `stale`, `deleted`, `access_revoked` (`05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync`). The Backstage sync/reindex surface NEVER returns an unconditional "sync/reindex complete" success when individual items or collections failed. Every sync/reindex run response carries structured counts (`succeeded`, `failed`, `skipped`, `stale`), per-item and per-collection errors (source path, failing stage, sanitized `PlatformError` code — no raw content/credentials), `sourceRevision`, `indexGeneration` (active vs. latest), `lastSuccessfulSyncAt`, and an overall status of `ready` only when all items succeeded, otherwise `partial` or `failed` with per-collection diagnostics. `stale` citations are labelled `stale` (`activeIndexGeneration != latestSourceRevision`) whenever the policy-gated prior-generation fallback is in effect; workflows with `failClosedOnStaleOrPartial: true` surface a fail-closed outcome instead of stale/partial results.
* **Actionable Retry Controls in Backstage (normative):** The Backstage UI exposes per-source and per-collection retry controls (retry failed items only, retry collection, full reindex) that enqueue a new fenced ingestion job at the latest `sourceRevision` — never a blind replay of an old token, which fencing would skip. Retry availability respects current `RFC-201` permissions and `ADR-008` classification (a `deleted` / `access_revoked` source offers no retry that would resurrect it; re-adding a source requires a fresh authorized source event). Retries are idempotent: re-running a succeeded item is a zero-cost `skipped` no-op. Operators can inspect `sourceRevision`, `lastSuccessfulSyncAt`, per-item errors, and fencing skips from the same surface that drives the retry controls.
* **Immediate Suppression on `deleted` / `access_revoked`:** Catalog deletion or ACL revocation immediately suppresses the source at query time via authoritative metadata/ACL filtering (`RFC-201`) — the next retrieval returns zero chunks — while async multi-store physical cleanup (object storage, extracted text, chunks, vector/lexical indexes, caches, previews) proceeds under the same fencing token (`05 §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync`). A queued retry for a now-deleted/revoked source is cancelled/fenced at dequeue time and can never resurrect it.

### Typed Discriminated-Union SSE Protocol (`AgentStreamPart` / `ChatResponsePart` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 32: Typed Streaming Response Parts (ChatResponsePart Protocol)) -->

> **Governing decision (ADR-010 / RFC-006):** Adopted as the canonical wire protocol. The variant set is normative in RFC-006 §2.1 (lifecycle milestones + ephemeral deltas with `schemaVersion` and Zod validation); the illustrative variants below map onto it (`markdown_delta` → `text.delta`, `error_notice` → `run.error`, etc.), and unrecognized/invalid parts fail closed.

Modeled on VS Code Copilot Chat's typed `ChatResponsePart` discriminated union, the Backstage control plane never streams raw, unstructured text blobs alone over SSE. Instead, `HardenedEventBroker` and the Express SSE Router emit a **versioned, Zod-validated discriminated union** (`AgentStreamPart`) keyed by `(tenantId, runId, sequenceId)` so the Backstage React frontend renders rich, interactive IDP components inline while keeping the underlying run transcript cleanly structured:

* **Canonical `AgentStreamPart` Discriminated Union:**
  * `markdown_delta` — Incremental assistant narrative tokens (`chunk`, `messageId`).
  * `status_progress` — Live phase/spinner updates (`stepId`, `label`, `state: 'running' | 'completed' | 'failed'`).
  * `todo_list_update` — Live `manage_todo_list` checklist state (`items[]`).
  * `tool_execution_trace` — Collapsible capability invocation card (`toolCallId`, `capabilityId`, `riskTier`, `status`, `durationMs`, redacted `summary`).
  * `catalog_entity_card` — Embedded Backstage Software Catalog entity summary card (`entityRef`, `kind`, `owner`, `lifecycle`, `healthStatus`).
  * `staged_diff_preview` — Interactive unified diff / Terraform plan / `catalog-info.yaml` patch viewer (`artifactId`, `targetPath`, `diffSummary`).
  * `approval_gate` / `clarification_request` — Interactive human-in-the-loop approval or `ask_questions` choice card (`gateId`, `questionId`, `schema`, `expiresAt`).
  * `citation_reference` — Grounded source pointer linking claims to Backstage Catalog entities, TechDocs pages, or `AuditLogSink` records (`sourceType`, `uri`, `title`).
  * `final_report` / `error_notice` — Terminal outcome summary (including FinOps cost rollup) or normalized Backstage `ErrorCode` remediation banner.
* **Replayable `Last-Event-ID` Stream Semantics:** Every SSE frame includes an incrementing `id: <sequenceId>` header so browser reconnects resume seamlessly from `Last-Event-ID` without duplicating rendered UI cards.

### Explicit Stop Endpoint (`POST /runs/:runId/cancel`) vs. Browser Disconnect
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 35: Cooperative Cancellation Tokens (CancellationToken) Propagated Down to Tools) -->

* **Intentional Stop vs. Passive Tab Close:** Closing a browser SSE connection (`req.on('close')`) only unsubscribes the UI listener from `HardenedEventBroker`—preserving transport-agnostic background execution. Conversely, clicking **Stop** invokes `POST /runs/:runId/cancel`, which verifies `PermissionsService` ownership/admin RBAC for `(tenantId, runId)` and issues a Temporal workflow cancellation request, streaming an `agent:cancelled` confirmation frame once active activities unwind.

### Pluggable Model Provider Registry & Per-Tenant Routing Configuration
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 36: Custom LM Provider & Endpoint Abstraction (LanguageModelChatProvider)) -->

* **Extension-Point Provider Wiring:** Concrete LLM provider adapters (AWS Bedrock, Azure OpenAI, Google Vertex AI, private VPC inference endpoints) register against `core-node` model provider extension points and resolve endpoint URLs, regional routing, and Token Broker credentials from Backstage configuration (`app-config.yaml`).
* **Adapter Policy Parity & No Silent Substitution (`SD-04`; normative):** any optional OpenAI- or Anthropic-compatible adapter routes through the exact same `CapabilityGateway` policy, redaction (`ADR-008`/`RFC-004`), budget (`RFC-005`), and audit (`3.7.PL-05`) pipeline as the Backstage UI, and fails clearly rather than silently substituting models/modes or fabricating usage counts when a requested semantic is unsupported (`UNKNOWN` per `3.7.PL-08`).

### Backstage Mention Autocomplete & RBAC-Checked Reference Expansion
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 39: Contextual Reference Expansion & Implicit Mention Resolution (# / @ Resolvers)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. V1 targets: Catalog entities (`@<kind>:<namespace>/<name>`) and workflow runs (`#run:<runId>`); external live-system references not fetched eagerly, on-demand via `CapabilityGateway` (RFC-400). Resolved once at ingress / deterministic ingress Activity (RFC-002); `(tenantId, principalId)` + `PermissionsService` anti-IDOR (RFC-201 / OWN-07), uniform non-leaking errors; compact metadata summaries (RFC-500 / RFC-501) scrubbed via `RedactionEngine` (ADR-008 / RFC-004).

* **Frontend Mention Picker & Server-Side Verification:** The Backstage React chat input provides typeahead autocomplete for `@` and `#techdocs:` references via the Catalog Search API, while the backend run-submission pipeline re-verifies `PermissionsService` (`catalog.entity.read`) for the submitting `principalRef` on every parsed mention before hydrating entity metadata (preventing reference-injection probing of restricted entities).
* **Slash-prompt `@`/`#run:` pickers reuse this verification:** entities/runs picked inside a `defineSlashPrompt` form (`3.1.PL-12`) are filtered by the invoking principal and re-verified server-side at submission; a picked reference the invoking user cannot access fails closed (see `07` Finding #9 checks) — never hydrated from picker cache alone.


### Interactive Follow-Up Action Chips in Backstage UI (`followup_suggestions` SSE Part)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 40: Speculative Next-Step Suggestions (ChatFollowupProvider)) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** In Scope at Launch (V1) per RELEASE-SCOPE §5 Resolved — SD-22. Declarative UI prompt chips only (zero speculative background execution): `RedactionEngine`-scrubbed (RFC-004) `AgentStreamPart` chips (RFC-006), configurable via `app-config.yaml` (`3.6.PL-11`), omitted when FinOps budget is exhausted (RFC-005). Click submits a normal user turn under `(tenantId, principalId)` identity, `CapabilityGateway` RBAC/allow-lists, and HITL (RFC-201 / RFC-400) — never pre-authorized tokens.

* **One-Click Workflow Chaining:** `HardenedEventBroker` emits a typed `followup_suggestions` `AgentStreamPart` at turn completion containing the RBAC-filtered next-action chips. Clicking a chip in the Backstage React frontend either dispatches a follow-up turn in the active session or deep-links directly to the relevant Backstage plugin view (e.g., Scaffolder template, PR review, or Kubernetes/observability tab).

### Frontend Capability Manifest & Graceful UI Degradation
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 42: Graceful Feature Degradation & Capability Negotiation) -->

* **UI Feature Discovery (`GET /sessions/:sessionId/capabilities` / Init SSE Frame):** The control plane sends the negotiated `SessionCapabilities` summary (active plugins, supported input modalities such as audio/image attachments, and read-only vs. write-capable mode) to the Backstage React frontend so unsupported attachment buttons or disabled plugin actions render cleanly as disabled/unavailable with clear tooltips rather than failing on submission.

### Dynamic Enterprise Policy & Admin Kill-Switch Hooks
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 46: Enterprise Policy & Admin Governance Hooks (Org-Level Kill Switches)) -->

> **Governing decision (ADR-007 / RFC-400):** SD-13 is resolved. These governance hooks are adopted as the central platform policy surface and top-of-cascade kill switches: they override cached permissions and prior approvals, are re-evaluated live before every `commit` / `invoke`, and cannot be weakened by tenant, workflow, or agent layers.

Modeled on GitHub Copilot's organization-level enterprise policy flags, the Backstage control plane provides **zero-redeploy centralized governance hooks** backed by Backstage dynamic configuration (`ConfigService` hot-reload) and/or a feature-flag provider:

* **Org- & Domain-Scoped Governance Controls:**
  * **Monotonic `policyVersion` & Bounded Propagation Skew (`Administration Finding #6`; `3.6.PL-11`, `CD-14`):** Every policy update advances a monotonic `policyVersion`, propagated via Redis Pub/Sub within a bounded `maxPolicyPropagationSkewSeconds` window declared in `config.d.ts`. Replicas detecting a stale `policyVersion` (or a failed refresh) on protected operations MUST re-fetch synchronously or fail closed — a lagging replica never executes a newly forbidden action under a stale policy snapshot (see `07 §Administration Finding #6 Acceptance Checks`).

  * **Eager Pub/Sub Reconnect Synchronization (Deploy Anywhere Finding #4; `BD-02`, `BD-06`):** every replica whose Redis Pub/Sub subscription disconnects and reconnects — or that detects a missed invalidation window (e.g. a `policyVersion` gap, failed resubscribe, or failover) — MUST immediately re-fetch the authoritative `policyVersion`, kill switches, and active revocations from PostgreSQL before serving protected operations. A reconnected replica MUST NOT resume protected dispatch on its pre-disconnect cached policy/revocation snapshot (see `07 §Deploy Anywhere Finding #4 Acceptance Checks`).

  * **Global & Tenant Tool Kill Switches:** Security administrators can immediately disable specific capabilities (`fetch_external_url`, `k8s:scale-deployment`), entire capability categories (`external_mcp_servers`, `destructive_mutations`), or specific `@internal/agent-pack-*` modules without redeploying backend pods.
  * **Redis Outage & Plane Failure Matrix (Deploy Anywhere Finding #1; `BD-02`, `BD-04`, `BD-06`):** failure boundaries are per-plane, never fail-open. On Redis outage: (a) kill-switch/policy checks synchronously fall back to PostgreSQL or fail closed (`POLICY_UNAVAILABLE` / `POLICY_DISABLED_BY_ADMIN`) — never silently bypassed; (b) rate limiting enforces conservative local per-replica caps (never unbounded) until the distributed counters recover; (c) read caches degrade to PostgreSQL/origin; (d) durable SSE replay is preserved via PostgreSQL `run_events` with monotonic `seq` (`BD-06`), with Redis fan-out treated as best-effort only. PostgreSQL outage fails closed on mutations and `AuditLogSink` intake (zero state change, replicas report not-ready); object-store outage surfaces typed `ArtifactSink` errors with zero orphaned metadata.
  * **Dynamic Approval Elevation Rules:** Policy flags can force mandatory human-in-the-loop approval (`requireApproval: true`) across targeted Backstage `Domain`s, `System`s, or lifecycle tiers (`spec.lifecycle: production`) regardless of individual workflow or agent settings.
  * **Model & Telemetry Policy Locks:** Enforce org-wide model allowlists (blocking preview/non-ZDR models) and lock audit logging (`auditLevel: 'strict'`) against local workflow overrides.
* **Admin Policy Management API & RBAC:**
  * Any runtime policy mutation API (`PUT /admin/policies/:tenantId`) requires strict Backstage `PermissionsService` security-admin authorization (`agent.policy.admin`), validates policy schemas with Zod, broadcasts cache invalidation via Redis Pub/Sub, and records full before/after diffs in `AuditLogSink`.
  * **Step-up assurance on privileged mutations (Auth & Access Finding #5; `SD-13`, `OOS-20`):** where policy requires step-up assurance, `agent.policy.admin` (and `profile:promote`) mutations MUST additionally verify the acting principal's step-up assurance and `auth_time` recency bound to the specific action — missing, unverifiable, or stale evidence fails closed and requires fresh interactive re-authentication; non-interactive API keys or service credentials never satisfy the human step-up requirement (see `06 §Step-Up Authentication Assurance & Recency`; `04 §Step-Up Authentication Assurance & Recency`).

### Administrative Separation, Fail-Closed Audit & Operational Recovery (`Auth & Access Finding #9`; `3.6.PL-09.2`, `3.7.PL-05`, `3.7.PL-07`)

> **Normative — administrative separation, fail-closed audit, and operational recovery (no new ADR/RFC, no renumbering; `3.6.PL-09.2`, `3.7.PL-05`, `3.7.PL-07`):** the responsibilities below are separate authorities, and the recovery path MUST never introduce an unaudited bypass.

* **Role Separation & No Offboarding Exemption (`3.7.PL-07`):** Routine platform administration, host identity/directory administration (`OOS-19` — customer IdP and host Backstage Catalog org providers own user/group lifecycle ingestion; the plugin builds no SCIM server), access-policy mutation (`agent.policy.admin`), credential custody (`ADR-015`), approval settlement (`3.7.PL-07`), and sensitive transcript inspection (`06 §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy` — bounded admin inspection, distinct elevated audit/support permission) are separate, independently authorized responsibilities. Administrators MUST NOT self-approve consequential actions or self-grant restricted permissions where prohibited by policy (`approverPrincipalId !== requesterPrincipalId`, `3.7.PL-07`). No administrator or bootstrap account is exempt from offboarding or `AuditLogSink` logging: deprovisioning immediately revokes admin authority, and every break-glass/admin action is logged (see `06 §Directory Sync Freshness, Outage Semantics & Deprovisioning Lifecycle`).
* **Fail-Closed Audit & Multi-Replica Convergence (`3.7.PL-05`):** All administrative, policy (`PUT /admin/policies/:tenantId`), kill-switch, break-glass, and approval mutations MUST record `actor`, `target`, `action`, `tenantId`, `credentialClass`, `policyDecision`, `reason`, and `outcome` (plus `before`/`after` policy version digests; zero secrets per `CD-08`) in `AuditLogSink`, and MUST fail closed — aborting the mutation without state change — if `AuditLogSink` intake fails. No ephemeral/temporary session setting can disable this `AuditLogSink` intake, the `RFC-005` FinOps ledger, or `legalHold` retention (orthogonal controls, `3.5.PL-11`). Policy/kill-switch invalidations (Redis Pub/Sub cache invalidation) and idempotent audit outbox records MUST reconcile across all replicas.
* **Bootstrap, Break-Glass & Atomic Policy Rollback (`3.6.PL-09.2`):** Every Deployment Auth Contract MUST declare a named bootstrap/break-glass owner, strong authentication (mTLS/step-up OIDC), strict TTL expiration, independent out-of-band alerting (`07 §Independent Out-of-Band SRE Alerting & Break-Glass Audit Trail`), and post-incident review. Immutable versioned policy snapshots are persisted on every `agent.policy.admin` update so operators can execute an audited atomic rollback if a bad policy change causes lockout or misconfiguration — never introducing an unaudited bypass.

### Thin Host Adapter Layer Between Backstage and `@internal/agent-core`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 48: Zero-Dependency Core Prompt & Evaluation Separation) -->


### Four-State Source Provenance Visibility (`3.6.PL-05` / `3.6.PL-19`)
<!-- Hardening: Provenance Visibility (RFC-501 / RFC-006) -->

* The Backstage UI surfaces the four distinct source sets recorded per turn/run in `RunStore` (`RFC-501`): `availableSources`, `selectedSources`, `retrievedSources`, and `promptIncludedSources`, plus any `omissions[]` (including `PROVIDER_DATA_POLICY_EXCLUDED`). Render as a per-turn source provenance panel (attached vs. queried vs. excluded vs. injected into the prompt) in the run inspector / session history, fed by typed `AgentStreamPart` events (`RFC-006`) — never inferred by the client. Omitted sources display their omission reason so users and auditors can see exactly which sources were attached, queried, excluded, or injected. **Staged context provenance (O20; normative):** the panel MUST distinguish observable stages `candidate_retrieved`, `excluded_with_reason`, `included_in_prompt`, `cited_in_response`, `citation_verified`, `outcome_verified`. Prompt inclusion does **not** prove causal model reliance; generated citations MUST be validated against authorized/included source IDs, and promotion gates MUST be evaluated on useful-memory retention, false-admission rate, and downstream task outcomes — never on raw rejection percentage.
* **Per-source inclusion metadata (`3.6.PL-05` / `3.6.PL-19`):** The provenance panel and response card also surface, per source, the `05 §Per-Source Context Mode, Mandatory Headroom Reservation & Honest Inclusion Reporting` fields verbatim: `requestedMode` (`focused_retrieval` | `full_text` | `on_demand_tools`), `actualInclusionStatus` (`included_full` | `excluded_budget` | `excluded_policy` | `downgraded_with_consent`), `extractionCompleteness` (`complete` | `partial`), `estimatedTokens`, `sourceRevision`, and `destinationProvider` (plus `availableContextTokens` when `excluded_budget`, and `omissions[]` when `partial`). A `full_text` source that overflows reserved headroom (`systemInstructions`, `activeToolSchemas`, `conversationState`, `reservedOutputTokens`) renders an `excluded_budget` badge with `estimatedTokens` vs. `availableContextTokens` and bounded alternatives (`focused_retrieval`, `read_source_window` range, larger-context model) — never a silent truncation labelled full/`included_full`. When `extractionCompleteness == 'partial'`, even an `included_full` badge reads "full extracted text (partial extraction)", never "complete original document". `RunStore` turn provenance and the Backstage card must agree field-for-field on `requestedMode`, `actualInclusionStatus`, `extractionCompleteness`, `estimatedTokens`, `sourceRevision`, and `destinationProvider`. Every source/attachment badge in the composer and on the response card surfaces those fields, read from durable `RunStore` turn provenance — never inferred client-side.
* **Exact badge copy per `actualInclusionStatus`:** `included_full` + `extractionCompleteness: 'complete'` renders as full coverage; `included_full` + `extractionCompleteness: 'partial'` renders as "Full extracted text — partial extraction (`omissions[]`)", never "Complete document". `excluded_budget` renders as "Excluded — over context budget (`estimatedTokens` vs. `availableContextTokens`)"; `excluded_policy` as "Excluded — no longer authorized"; `downgraded_with_consent` as "Included as bounded excerpt (Consented downgrade from `full_text`)". No state is ever silently upgraded to `full`.
* **`excluded_budget` bounded-alternative prompt (trade-off display):** When a `full_text` source surfaces `actualInclusionStatus: 'excluded_budget'` — including after a mid-session switch to a smaller-context provider/model — the UI prompts the user to choose a bounded alternative: switch to `focused_retrieval`, request a `read_source_window` range, or switch to a larger-context model. The prompt shows `estimatedTokens` vs. `availableContextTokens` (after reserving `systemInstructions`, `activeToolSchemas`, `conversationState`, and `reservedOutputTokens`) so the trade-off is legible. Choosing a bounded alternative records `downgraded_with_consent`; dismissing leaves the source `excluded_budget` for that turn. The UI never auto-truncates and re-labels the source as full text.
* **Non-leaking mid-session revocation notice:** On the next turn after an ACL/classification revocation, a previously included `full_text` source flips to `excluded_policy` with a non-leaking "no longer authorized for this source" notice — no extracted content is shown in the notice, transcript, or search snippets.
* **Untrusted-source visual framing:** Injected `full_text` content is visually quarantined (distinct framing/label) so operators can tell model-visible source data from platform instructions; the badge never implies the source granted tool permissions — `RFC-400` approvals remain a separate, explicit gate. Rendering for the five `07 §Full-Text Context Mode Acceptance Checks` (silent-truncation ban, partial-extraction honesty, `excluded_policy` on revocation, `excluded_budget` on smaller-context switch, and prompt-injection containment inside `<untrusted_source>` content) is verified against the badges and prompts defined above.

### External Knowledge Store Federation — Surface Contract (`3.5.PL-05`)

> **Scope boundary (normative, matches `05 §External Knowledge Store Federation Guardrails`):** Generic multi-vendor external vector-database federation (`Qdrant`, `Milvus`, external `pgvector`, OpenAI `vector_stores`) is **explicitly excluded from baseline scope** under `3.5.PL-05`. Baseline retrieval is served via **Backstage Search** plus **governed direct source capabilities** (`04`); external store federation is evaluated only for a concrete enterprise corpus that cannot be served through those paths. This section is the control-plane surface contract for that gated path only.

* **Backstage Search / direct-capability-first routing:** The control plane routes document queries to Backstage Search and governed direct source capabilities (`04`) by default. A federated external source is admitted to the query plan only when an operator-authorized federation binding exists **and** document-level authorization can be established inside the trusted boundary (see below); otherwise the source is excluded from the plan and surfaced as an omission — never silently contacted with a shared credential.
* **Anti-confused-deputy surfacing:** The API never relies solely on a shared service-account credential plus a collection-level grant. Every federated source binding records its authorization mode — `delegated_principal` (delegated principal identity propagated to the external source) or `doc_acl_filter` (authoritative document-level ACL filtering ([RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)) inside the trusted boundary before chunks enter ranking, prompt context, or citations). A binding with neither mode is rejected at registration; if document-level authorization cannot be established for a corpus, the control plane **forbids exposing that corpus** through the federation path (fail closed, non-leaking error).
* **Federated-hit response shape:** Each federated hit carries exact `embeddingSpaceId` (`modelId` + `dimension` + `prefixVersion`) — validated for exact match before ranking (same-dimensional mismatched models rejected with `EMBEDDING_SPACE_MISMATCH`) — plus mapped provenance `(sourceUrl, documentId, sourceRevision, page)`. Hits lacking `sourceUrl`/`sourceRevision` are returned with explicit unverified-provenance status (`provenanceStatus: 'unverified'`); the UI MUST NOT render a fabricated link for them. Federated results pass [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / `3.3.UR-04.2` provider and data-residency checks before any egress to the model.
* **Partial-availability reporting:** When a federated store times out or is unreachable, the response returns **partial results from healthy sources** with an explicit `SOURCE_UNAVAILABLE` entry in `omissions[]` naming **only the unsearched source identifier** (e.g. `sourceId`), without leaking protected contents (no snippets/counts from the unsearched store) and without aborting healthy sources. The Backstage UI renders `SOURCE_UNAVAILABLE` as a regional, non-fatal status (per `06 §Backstage Frontend ErrorApi Discipline`) — never as a global `ErrorApi` toast and never as a silent empty result. Remotely deleted documents are never served from stale local cache: deletion/ACL-revocation signals purge cached chunks, and the UI never shows a cached chunk for a deleted source.

* **Adapter Inversion of Control:** `backstage-plugin-agent-backend` acts as a thin host adapter that implements `@internal/agent-core`'s pure TypeScript ports using Backstage `coreServices` (`permissions`, `httpAuth`, `catalog`, `cache`, `database`, `logger`) and Temporal activity/workflow bridges.

### Sandbox & Preview Surfacing: No Workstation Surface, Static Artifacts by Default (normative, `SD-10`, `SD-11`, `3.5.PL-03`, `3.6.PL-05`, `3.6.PL-15`)

> **Normative — the control plane surfaces hosted-sandbox truth, never workstation access (Open Terminal / Tether / Terminals review, Findings #1–#11; no new ADR/RFC, no renumbering):** there is no workstation-companion UI, no device-presence/heartbeat surface, no SSH host picker, and no local consent prompt anywhere in Backstage (`SD-10`, `3.4.UR-06`, ADR-005). Ephemeral hosted sandboxes (`SD-11`, `3.4.UR-07`) surface only as run-scoped status, logs, and captured artifacts on the Run Inspector (`3.6.PL-05`).

* **Honest sandbox state surfacing:** the Run Inspector displays the durable sandbox lifecycle (`02 §Durable Sandbox Process Lifecycle` — `admitted | starting | running | completed | failed | cancel_requested | confirmed_stopped | unknown`), the `(baseDigest, candidateDigest, environmentProfileId)` provenance triple, and honest `unknown` / detached-process outcomes. Raw logs render only after RBAC (`RFC-201`), `RedactionEngine` scrubbing (`ADR-008`), and bounded output; the UI never claims a cancelled run "did nothing" when external effects are unreversed.
* **Static artifacts by default:** sandbox outputs reach Backstage as immutable `ArtifactSink` artifacts (`3.5.PL-03`) — hardened Markdown (`3.6.PL-15`), unified diffs, captured reports/images — rendered with the existing escaped/static preview contract (`05 §Artifact Preview Execution & Data-Egress Boundary`). Live workspace paths are never rendered as reproducible snapshots; only digest-bound captured artifacts are.
* **Live preview boundaries (gated exception only):** if live preview is ever enabled for a workflow, it renders in an isolated unique-origin sandboxed iframe (`allow-scripts` only — no `allow-same-origin`, no Backstage cookie forwarding), is bound to `(tenantId, runId, explicitPort)`, blocks internal SSRF redirects, and terminates with the preview server on run expiry. Arbitrary port proxying and remote-desktop streaming are never offered as a general surface. **DF-27 host-bridge rule (normative, additive; P3; stays deferred):** strengthening the bound above, any future interactive preview or widget host bridge MUST bind every bridge request to `(tenantId, principalId, sessionId, runId, artifactRevisionDigest)`, treat bridge-submitted messages strictly as untrusted user input (never system instructions), and enforce full server-side `PermissionsService` + `CapabilityGateway` (`RFC-400`) policy and separation-of-duties approval checks — a client click is never organizational approval.

