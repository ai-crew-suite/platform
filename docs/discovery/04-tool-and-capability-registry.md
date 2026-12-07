# Discovery: 04 - Tool & Capability Registry

This staging file collects all raw research and design notes related to the unified tool interface, tool discovery and categorization, Model Context Protocol (MCP) server adapters, native Backstage capability wrappers, per-tool permission metadata, and downstream credential exchange via the token broker. Except where a governing scope decision marks material as deferred, post-launch, or permanently out of scope, all notes captured here govern how external actions are registered, authorized, and safely invoked by agents.

> **Governing interaction-channels decision:** [SD-04](../requirements/RELEASE-SCOPE.md#resolved--sd-04-interaction-channels-at-launch) is resolved (2026-12-04): launch interaction is Backstage UI + headless control-plane REST/SSE + the generic `AgentWebhookExtensionPoint` (`POST /api/agent/webhooks/:sourceId`, pluggable `WebhookVerifierAdapter`s; see discovery 06 governing note). First-party bundled Slack/Teams bot UI is deferred as `DF-19`; email ingress / reply-by-email workflow interaction is permanently out of scope as `OOS-15` (outbound send via the `email` capability drivers through `CapabilityGateway` remains in scope). Capability drivers for chat/email are outbound adapters only and create no inbound channel surface.

> **Governing tenancy decision:** [ADR-001](../adr/ADR-001-single-organization-tenancy.md) resolves SD-01. One Backstage installation represents one organization by default, while `tenantId` remains a required, non-empty opaque administrative boundary (normally `"default"`) resolved server-side under RFC-201. Token Broker KMS contexts, DEKs, and OAuth/PAT connection IDs are scoped to `(tenantId, principalId)`, and driver routing uses the verified boundary. “Multi-tenant” below does not imply multi-organization SaaS or mutually untrusted organizations with separate IdPs.

> **Governing MCP scope decision:** [SD-09](../requirements/RELEASE-SCOPE.md#resolved--sd-09-mcp-at-launch) excludes Model Context Protocol (MCP) support in both directions as a permanent non-goal ([§9 `OOS-03`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), not a deferral. At launch, agent tools and external integrations are authored and executed through the platform-native tool/capability registry, driver abstractions, and Temporal Activity model. MCP references below—including adapters, server deployment, identity forwarding, and custom write-capability servers—are historical design exploration only and create no launch or post-launch requirements: the platform neither consumes external MCP servers nor exposes its workflows, agents, or capability registries as an MCP server.

> **Governing connections-framework deferral:** [RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx) defers adopting Backstage's experimental Connections framework (`coreServices.connections` / `ConnectionsService`) as the unified static configuration and bootstrap-credential provider across tool drivers, LLM providers, and external vector database services. `ConnectionsService` supports only a hard-coded registry of 21 built-in connection types, and external/custom `ConnectionType` registration is not yet a public Backstage API, so unregistered providers — including LLM providers, vector databases, and custom tools — cannot be configured under `connections` or looked up via `ConnectionsService`, even when using static tokens. Tool drivers therefore resolve static configuration and bootstrap credentials through the unified, plugin-scoped `app-config.yaml` (`coreServices.rootConfig`) and a client/credential factory interface, alongside the Token Broker for dynamic/per-tenant credentials under [ADR-001](../adr/ADR-001-single-organization-tenancy.md) / [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md); driver credential lookup must stay encapsulated behind that factory seam so `ConnectionsService` can be adopted cleanly once custom type registration becomes a public Backstage API.

> **Governing Token Broker custody decision:** [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md) (with [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)) resolves **SD-08**, **CF-05**, and `3.4.UR-03`, closing **BD-05** and `OWN-12` alongside [ADR-001](../adr/ADR-001-single-organization-tenancy.md). Core `TokenBroker` is provider-agnostic (open `providerId: string`, CD-12) and never embeds vendor OAuth/STS exchange logic; each driver plugin registers a `CredentialExchangeAdapter` via Backstage backend DI. Day-one bundled `user`-standing adapters ship for **GitHub** and **Atlassian (Jira/Confluence)** only; all other V1 categories use `service` standing or interactive short-lived tokens until additional adapters are registered. `CredentialStore` (PostgreSQL refresh tokens) uses a pluggable `KeyProtectionProvider` with zero vendor KMS SDKs in core; built-in `LocalNodeCryptoKeyProvider` is dev/test default, prod behind `allowLocalMasterKeyInProduction`; cloud KMS (AWS KMS, GCP KMS, Azure Key Vault, HashiCorp Vault / OpenBao Transit) ships only as optional backend infra modules. Three custody modes: `ephemeral-interactive` (default), `kms-envelope-custody` (opt-in, B2 isolation required), `external-broker`. `CredentialStore` is strictly separate from `ArtifactSink` checkpoint encryption (`3.7.PL-13`, **DF-13** seam — separate tables, access controls, AAD contexts `(tenantId, principalId, providerId, kekId)`); every DEK unwrap emits `AuditLogSink` `token.dek.unwrapped` (**P14**). `service`-standing bootstrap stays behind the **DF-06** `app-config.yaml` / `coreServices.rootConfig` factory seam inside adapters. Where notes below conflict, ADR-015 governs.

> **Governing semantic-tool-clustering exclusion:** [RELEASE-SCOPE §9 `OOS-04`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals), [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md), and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) permanently exclude embedding-based tool clustering, semantic virtual tool groups, and vector pre-filtering of the capability registry. Those notes below are historical design exploration only. Tool selection remains governed by deterministic capability requirements, `PermissionsService`/policy, allow-lists, registry negotiation, and the native Temporal Activity model.

> **Governing skills supply-chain decision:** [SD-18](../requirements/RELEASE-SCOPE.md#resolved--sd-18-skills-supply-chain) and [OWN-08](../requirements/RELEASE-SCOPE.md#8-unclear-ownership-own-xx) are resolved by [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md) and [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md). This subsystem canonically owns the skill as a governed capability artifact: Entity Provider immutable pinning (Git commit SHA / OCI digest only — floating branches and tags are rejected), SHA-256 content-hash annotations at discovery, runtime hash verification before mounting (`load_skill`, fail-closed on mismatch), and deterministic `allowed-tools` envelope enforcement. CI admission gates are scanner-neutral policy checks emitting SARIF/JSON blocking reports; no specific third-party scanner product is mandated. Where notes below conflict, the ADR governs.

> **Governing execution-boundary decision:** [SD-10](../requirements/RELEASE-SCOPE.md#resolved--sd-10-local-and-browser-execution) is resolved by [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md): workstation companion capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`, or equivalents), workstation consent machinery, and headless/sandboxed browser automation (Playwright/Stagehand adapters, ARIA-snapshot browser tooling, per-user browser profiles or persisted `storageState`, browser ingestion fallbacks) are permanent non-goals ([§9 `OOS-07`, `OOS-09`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), never planned and not deferred. Integrations use typed API drivers, Backstage Catalog/TechDocs, and allowlisted HTTP fetch with in-process extraction; auth walls resolve through durable `AuthenticationRequiredError` suspension with user-driven re-consent or paste/upload content fallback. Notes below describing Local Companion CLIs, browser ingestion waterfalls, browser guardrails, or browser execution equivalents are historical design exploration only.

> **Governing trusted-plugin execution-boundary decision:** [SD-11](../requirements/RELEASE-SCOPE.md#resolved--sd-11-sandbox-tier-at-launch) is resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): third-party workflow and driver authors distribute capabilities as standard Backstage plugins/packages installed and vetted by the deploying organization, and the platform does not sandbox malicious plugin code at the language/VM level. A WASM `prepare`/`fill` driver sandbox tier (`host_egress` mediation) and platform-managed microVM orchestration (Firecracker/gVisor/custom hypervisors as a platform component) are permanent non-goals ([§9 `OOS-10`, `OOS-11`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals)), never planned and not deferred — the conditional deferral `DF-03` is retired. Repository builds, tests, and scripts never execute inside the Backstage control-plane process and never rely on a bare Git worktree as a security boundary; deployments delegate command/build execution to standard hardened containers or organization-approved isolated CI/execution runners with no ambient credentials, recording an immutable `EnvironmentProfile` (container image digest, resource limits, network policy, base revision). Notes below describing WASM guest tiers or platform-run microVM fleets are historical design exploration only; hardening properties (read-only rootfs, dropped capabilities, non-root UID, cgroup limits, zero ambient credentials) survive as deployment guidance for the delegated runners.

### Two Distinct Configuration Mechanisms: `configurableDefaults` vs. `mandatoryPolicy` (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`, `RFC-400`)

> **Normative — two mechanisms, never conflated (capability/tool side):** `configurableDefaults` are precedence-merged *preferences*; `mandatoryPolicy` is a non-overridable server-side *invariant*. This section is the tool/capability counterpart of `03 §Two Distinct Configuration Mechanisms` — the same `mandatoryPolicy` document bounds both model calls (`03`) and tool invocations (`04`), and a `lockedByPolicy` resolution in `06`/`07` refers to this single policy. No entry point (Backstage UI, REST API, schedules, webhooks, sub-agents, auxiliary calls) may bypass it.

* **`configurableDefaults` (precedence-merged preferences):** fills omitted parameters — `temperature`, default model role preference, default visible tools (`defaultVisible` bindings, `3.1.PL-11`), starter suggestions — using the published deterministic precedence `Request/Turn Override` -> `Workflow/Agent Revision` -> `Tenant/Org Default` -> `Platform Default`. The first layer supplying a value wins; lower layers fill only omissions. `configurableDefaults` are strictly clamped/bounded by the active `mandatoryPolicy`: a preference for a default-visible tool that is kill-switched, or a default model role whose eligible deployments are all outside the allowed providers/regions, resolves to nothing (hidden/denied), never to an unbounded fallback.
* **`mandatoryPolicy` (non-overridable server bounds):** enforced server-side at `CapabilityGateway` / `ToolExecutor` (the single choke point, `RFC-400`) across all entry points: (a) allowed `ModelRegistry` providers/regions and `regulated` ZDR gates (`ADR-008`, `3.3.UR-04.2`) for the resolved model deployment (`capability_or_model:invoke`); (b) **central capability/tool kill-switches and deny lists** — the operator `adminKillSwitch` / deny-list layer of `effective = callerPolicy ∩ agentManifest ∩ adminKillSwitch ∩ ModelRegistry eligibility`, which overrides any profile, workflow, or request declaration (a globally prohibited tool stays prohibited via workflow profile, direct API request, or restored historical revision alike); (c) minimum HITL approval elevation (`RFC-400` — overrides may only elevate, never lower, the mandatory floor); and (d) hard maximum token, spend, call-count, and duration ceilings (`3.3.PL-02`, `3.3.PL-03`, `RFC-005`). Lower-level preferences may **narrow** a mandatory ceiling (e.g. smaller `maxOutputTokens`) but must **never** weaken or exceed it.
* **Fail-closed policy parsing (normative):** conflicting or invalid `mandatoryPolicy` configuration (contradictory kill-switch/allow entries, out-of-range ceilings, unparseable gates) MUST fail closed with an explicit typed configuration error at boot/preflight and at every live re-parse — never silently falling back to `{}` or an unrestricted default, and never partially applying the policy. A kill-switch/deny-list entry is likewise fail-closed: unknown or malformed entries block the affected capability rather than being ignored.
* **Run-lifecycle re-evaluation:** immutable historical revision records stay in `RunStore` (`RFC-501`) for attribution, while live `mandatoryPolicy` is re-evaluated at every step/action boundary (model call, tool invocation, HITL resume, retry) so emergency tool revocations, tightened HITL approvals, or disabled providers take effect immediately on running and paused runs (see `03 §Run-Lifecycle Policy Change Semantics`). Effective resolutions surface in Backstage with `lockedByPolicy` (see `06`).

### Provider-Independent Tool IDs & Effect Classification
<!-- Source: incoming/_AGENT_Q_AND_A.md (Section 4) -->

> **Governing decision (ADR-007 / RFC-400):** CF-09 / BD-07 are resolved. The `effect: 'read' | 'write'` split below is one of the orthogonal `CapabilityDescriptor` base fields; the former `destructive` tier maps to `effect: 'write'` + `reversibility: 'irreversible' | 'unknown'` + `riskFloor`, with approval disposition derived by policy.

* **Provider-Neutral Tool Naming:** Capability modules must register tools under provider-independent IDs (e.g., `feature_flags.flag.list`, `feature_flags.flag.get`) rather than vendor-specific IDs (`launchdarkly.list_flags`). Active driver selection happens inside the tool via configuration or per-call arguments so agent `toolIds` allow-lists remain portable across providers.
* **Read vs. Write Effect Separation:** Every tool definition must explicitly classify its side-effect tier (`effect: 'read'` vs. `effect: 'write'`). Read operations form the baseline contract; write operations require deliberate review and approval-policy integration.
* **Typed Limitations Over Silent Failures:** When a concrete driver does not support a capability defined on the category contract, the tool must return a structured `limitations` field rather than throwing an unhandled error or returning empty arrays (`[]`).

### Per-Call Provider Routing & `ToolExecutor` Allow-List Enforcement
<!-- Source: incoming/_AGENT_Q_AND_A.md (Section 6) -->

* **v1 Shortcoming (Installation-Wide Driver Resolution):** In v1, tool inputs lack a `providerId` field, forcing capability modules to resolve a single driver installation-wide. Two different workflow plugins cannot target different backends (e.g., Plugin A using Slack while Plugin B uses an internal messaging tool) without forking provider-specific tool IDs.
* **Standardized `providerId?: string` on Driver Inputs:** All category driver input types must include an optional `providerId?: string` field, and returned entities must be tagged with their resolved `providerId`. Never fork tool IDs per vendor (e.g., keep `communication.message.post`, not `slack.message.post`).
* **Deterministic Provider Resolution Chain:** When executing a category tool, resolve the target driver in strict priority order:
  1. Explicit `providerId` argument on the tool call.
  2. Agent-level configuration default.
  3. Module-level default driver.
  4. Return a structured `limitations` response if multiple drivers exist and selection is ambiguous (never silently pick an arbitrary driver).
* **Policy Enforcement in `ToolExecutor`:** `ToolExecutor` acts as the single enforcement choke point for provider restrictions. Before dispatching to a driver, it checks the resolved `providerId` against the agent's category allow-list (`providers?: Record<string, readonly string[]>`). Any mismatch must emit an audited `tool_denied` error event, matching `toolIds` and write-gating enforcement.

### Scoped Tool Exposure & Dynamic Skill Loading
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Over-Engineering & Framework Traps) -->

* **Scoped Tool Filtering:** The tool registry must support filtering and resolving small, targeted subsets of tools (by explicit `toolIds`, category, or dynamic skill activation) rather than exposing all registered tools globally to an agent.

### Tool Schema Rigor, Output Bounding & Deterministic Validation
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Prompt & Context Anti-Patterns) -->

* **Bounded Tool Outputs (Anti-Context Poisoning):** `ToolExecutor` must enforce a maximum inline output size threshold. When a tool returns a massive payload (e.g., large logs or scrapes), `ToolExecutor` must truncate, summarize, or spill the full output to an ephemeral run artifact and return only a bounded preview plus an artifact reference/path to the LLM.
* **LLM-First Tool Descriptions & Schemas:** Every tool definition must provide explicit, unambiguous descriptions covering parameter formats, edge cases, constraints, and empty-result behavior—treating the schema as the LLM's primary user manual to prevent hallucinated arguments.
* **Deterministic Input/Output Guards Over Prompt Patching:** Enforce strict Zod schema validation and clear, actionable validation error messages at the tool boundary so malformed arguments fail deterministically in code rather than relying on negative prompt rules (`"NEVER do X"`).

### Actionable Tool Error Payloads for LLM Self-Correction
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Control Loop & Error Handling Mistakes) -->

* **Never Swallow Diagnostic Context:** When a tool fails, `ToolExecutor` and tool implementations must return structured, actionable error messages (including root cause, invalid field details, or valid alternatives—e.g., `"File not found at /tmp/x; existing files are /tmp/y"`) rather than generic `"Command failed"` strings, enabling the LLM to self-correct on its next turn while still respecting redaction rules.

### Hard Approval Gates & Sandboxed Execution
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Security & Evaluation Blind Spots) -->

* **Deterministic Enforcement at Tool Dispatch:** `ToolExecutor` must enforce RBAC checks, `effect: 'write'` human-approval gates, and execution sandboxing (OS/container/filesystem boundaries) in code before invoking any driver, treating LLM tool-call arguments as untrusted input.

### Dry-Run Patterns, Stateful Tool Sessions & Structured Observations
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Tool & Environment Interface Flaws) -->

* **Two-Phase Preview/Dry-Run & Commit for Destructive Tools:** Tools with `effect: 'write'` that perform high-blast-radius mutations (e.g., database updates, bulk notifications, infrastructure changes) must support a non-mutating preview/dry-run mode (or be split into explicit `plan`/`preview` and `commit` operations) so agents and human approvers can inspect the impact before execution.
* **Explicit State Modeling for Stateful Tools:** Tool contracts must never assume a stateless environment when wrapping stateful backends (e.g., shell working directories, environment variables, browser sessions, or open transactions). Stateful tools must either pass explicit session/cursor state in and out of every tool invocation or bind to an explicit scoped session handle tracked across turns.
* **Structured Observations Over Raw Text Blobs:** Tools must return concise, schema-validated JSON objects (or structured Markdown summaries) containing explicit status fields, key identifiers, and normalized results rather than raw unformatted text dumps, minimizing token waste and parsing hallucinations in downstream turns.

### Idempotency Key Contract for Write Tools
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Concurrency & Lifecycle Flaws) -->

* **Deterministic Idempotency Tokens on `effect: 'write'` Tools:** `ToolExecutor` must pass a deterministic idempotency key from the execution context into mutating tool invocations so downstream drivers (e.g., messaging, ticketing, cloud APIs) can deduplicate retried calls safely.

### Tiered Autonomy by Reversibility & Blast Radius
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Autonomy & UX Design Flaws) -->

> **Governing decision (ADR-007 / RFC-400):** CF-09 is resolved. The three autonomy tiers below are preserved as policy-derived dispositions computed from the orthogonal fields (`effect` × `reversibility` × `riskFloor` × context), not as a normative enum; tier overrides may only elevate, never lower, the mandatory floor.

* **Replace Binary Autonomy with Reversibility Tiers:** Avoid forcing an all-or-nothing choice between approving every trivial read or granting unrestricted write access. Every tool definition must declare its side-effect and reversibility tier:
  1. **Read-Only (`effect: 'read'`):** Executes automatically without interruption.
  2. **Reversible / Local Write (`effect: 'write'`, `reversibility: 'reversible'`):** Executes automatically (when permitted by RBAC) with mandatory structured audit logging and rollback metadata.
  3. **External / Irreversible Mutation (`effect: 'write'`, `reversibility: 'irreversible'`):** Automatically suspends execution and requires explicit human-in-the-loop confirmation before dispatch.
* **Policy-Configurable Tier Overrides:** Allow workflow definitions or operators to elevate a tool's approval threshold (e.g., requiring confirmation on reversible writes in production environments).

### Middle-Out Truncation, Headless Subprocess Guards & TOCTOU Concurrency
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Tool & Execution Blind Spots) -->

* **Middle-Out Output Truncation:** When `ToolExecutor` caps oversized tool outputs (e.g., command logs), it must truncate from the **middle**—preserving both the head (command context/headers) and the tail (stack traces and final exit errors)—while writing the complete unclipped stdout/stderr to an addressable run artifact.
* **Non-Interactive CLI Execution & Process-Group Cleanup:** Shell/CLI tools must execute in strictly headless mode: close `stdin` (`/dev/null`), inject non-interactive environment variables (`DEBIAN_FRONTEND=noninteractive`, `GIT_EDITOR=true`, `CI=true`), enforce a hard execution timeout, and kill the entire OS process group on timeout so backgrounded child processes never hang workers.
* **TOCTOU Race Condition Protection:** Mutating tools (`effect: 'write'`) must not assume external state remained unchanged during LLM reasoning latency. File tools must use atomic write-and-rename operations, and external API drivers (e.g., GitHub, Jira, Backstage Catalog) must pass ETags, resource versions, or optimistic concurrency preconditions when updating resources.

### Hard Blocker Signals on Missing Capabilities
<!-- Source: incoming/AGENT_COMMON_DESIGN_FLAWS.md (Cognitive & Planning Traps) -->

* **Distinguish Recoverable Errors from Terminal Blockers:** Tool error responses and capability `limitations` must explicitly flag whether a failure is transient/recoverable (e.g., validation error the LLM can fix) or a terminal capability blocker (e.g., missing tool, unconfigured driver, or denied RBAC permission) so the reasoning runtime escalates immediately instead of retrying or hallucinating alternatives.

### Predicate Providers, Isolated Harnesses & Scoped Publication Tools
<!-- Source: incoming/AGENT_RECONCILIATION_CONTROLLER_KAZI.md -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): pluggable predicate providers ship as approved, typed adapters over existing capabilities (no third extension point in V1, RFC-007 §2.3); grader/held-out isolation consumes the [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) delegated hardened-runner contract; publication is a separate, explicitly authorized capability invocation with pre-retry reconciliation (RFC-007 §2.7). The MCP bullet below is historical design exploration only per resolved SD-09 (`OOS-03`).

* **Pluggable Predicate Providers:** Model verification checks (unit/integration test runners, static policy scripts, HTTP probes, deployment verifiers) as typed predicate providers that validate their own config schemas and emit structured `Observation` verdicts (`pass`, `fail`, `error`, `unknown`) plus immutable `evidenceRef` pointers.
* **Anti-Gaming & Held-Out Grader Isolation:** Execute repair harnesses inside ephemeral, isolated workspaces/containers pinned to a `baseCommit` and pinned tool image with resource/network limits. Protected `guard` checks and `held-out` grader inputs must run in detached clean environments outside the repair agent's read/write reach so the agent cannot weaken tests, edit graders, or hardcode held-out cases.
* **Dedicated Publication Identity & Reconciliation:** Gate PR creation, merges, and deployments behind a dedicated publication service/tool using least-privilege credentials separate from the repair harness. On uncertain outcomes (e.g., worker crash mid-PR/deploy), reconcile external state before retrying rather than blindly re-publishing.
* **Stateless/Activity-Scoped MCP Clients:** When integrating MCP servers with Temporal (e.g., via `TemporalMCPClient` / `mcpClientFactories`), ensure tool discovery and execution run inside Activities with bounded process lifecycles.

### Local Failure-Count Cooldowns in `ToolExecutor`
<!-- Source: incoming/CODING_STANDARDS.md (Section B.1) -->

> **Governing decision (ADR-014 / RFC-002):** CF-03 / BD-10 are resolved. Local failure-count cooldowns are ratified (Option E1 — behind the `CooldownRegistry` port, keyed by provider endpoint and credential profile, never per-tenant), but `hardening.*` values are **reinterpreted** as operator defaults for the Temporal L1 retry policy and cooldown thresholds (Q3); in-process same-target sleep-retry loops are banned (Option B1), and a cooling dependency is `retry_after`, not terminal (Q4).

* **Per-Tool & Category Cooldown Windows:** Implement retry classification, exponential backoff, and local failure-count-throttled cooldown windows directly inside `ToolExecutor` (configured via `hardening.maxRetries` and `hardening.retryBackoffMs`) so repeatedly failing tools or capability categories shed load locally without distributed state coordination.

### `ToolExecutor` Fault-Injection Seams
<!-- Source: incoming/CODING_STANDARDS.md (Section D.2) -->

* **Injectable Failure Modes:** `ToolExecutor` must support clean dependency injection/mock seams in tests to simulate `429` rate limits, `timeoutMs` expirations, and malformed tool return payloads so cooldown windows, cancellation propagation, and budget counters can be verified in fast integration tests.

### Independent Predicate Verifier Contract & Bound Evidence Metadata (P1)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P1 - Predicate evaluation and evidence) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the agent-independent verifier contract, four-state verdict taxonomy, and cryptographically/temporally bound evidence below are normative launch scope per RFC-007 §2.3 (`PredicateProvider` / `PredicateVerdict` / `BoundEvidence`).

* **Agent-Independent Verifier Contract:** Define a typed predicate verifier/provider contract that evaluates acceptance checks and regression guards independently of the executing agent's completion claims.
* **Four-State Verdict Taxonomy:** Every predicate evaluation must return one of four explicit verdicts: `'pass' | 'fail' | 'error' | 'unknown'`.
* **Cryptographically & Temporally Bound Evidence:** Every `Observation` record must bind its verdict to:
  * Exact `candidateDigest` (e.g., commit SHA or artifact hash).
  * `verifierVersion` and target execution environment identifier.
  * `observedAt` timestamp.
  * Compact `evidenceRef` pointing to sanitized external evidence (never embedding raw secrets or oversized logs directly in the observation payload).

### Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P4 - Recovery-safe side effects, budgets, and provenance) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): stable operation keys with pre-retry reconciliation, write-isolated verifier configs, and the verification/publication split below are normative launch scope (RFC-007 §2.3, §2.7); candidate workspace isolation consumes the [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) delegated-runner contract.

* **Stable Operation Keys & External Outcome Reconciliation:** Because Temporal activities can execute more than once if a worker crashes right after an external call succeeds, all external side effects (LLM calls, verifier jobs, workspace mutations, PR creation, deployments) must pass stable operation/idempotency keys where supported and query/reconcile external state before retrying uncertain operations.
* **Isolated Candidate Workspace & Provenance Tracking:** For code/patch remediation runs, provision an isolated candidate workspace and artifact lifecycle pinned to an immutable `baseCommit` digest, recording the resulting `candidateDigest` on every snapshot.
* **Write-Isolate Verifier Config & Protected Checks:** Verifier definitions, checker scripts, and held-out test inputs must reside strictly outside the repair agent's write permissions so the agent cannot weaken tests or alter graders.
* **Separate Verification from Publication:** Return a verified candidate patch plus its bound evidence first; perform PR creation, merges, and deployments as separate, independently authorized operations.

### Reproducible Execution Environment Profiles & Sandbox Provisioning (P9)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P9 - Reproducible execution environment profiles) -->

> **Governing decision (SD-06 resolved):** Resolved as Launch by [ADR-012](../adr/ADR-012-opt-in-goal-reconciliation-architecture.md) and [RFC-007](../rfc/RFC-007-goal-reconciliation-architecture.md): the versioned environment profile and environment-digest binding below are launch scope per RFC-007 §2.4 (`EnvironmentProfile`); the `WorkspaceProvider` abstraction is realized as [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md)'s delegated hardened-container / isolated-runner contract — never a platform-managed sandbox vendor (`OOS-10`, `OOS-11`).

* **Versioned `ExecutionEnvironmentProfile` Contract:** For code- or environment-mutating agents, define a versioned, vendor-neutral workspace provisioning profile specifying:
  * Base repository revision(s) (`baseCommit` / ref).
  * Pinned runtime or container image digest.
  * Deterministic setup/bootstrap commands (executed and verified prior to agent dispatch).
  * Permitted network and egress rules.
  * Compute resource caps (CPU, memory, disk, wall-clock TTL) and post-run cleanup policy.
* **Bind Environment Digest to Every Observation:** Compute a canonical digest over the resolved profile and provisioned environment, recording both the profile version and environment digest on every `Observation` so verification evidence is reproducible and auditable.
* **Sandbox-Vendor Neutrality:** Model workspace provisioning behind an abstract `WorkspaceProvider` contract so local containers, remote cloud runners, or CI-based sandboxes can plug in without coupling core execution to a single sandbox vendor.

### Async External Operation Handles & Status Verification Contract (P13)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P13 - Durable waiting for external operations) -->

* **Async Operation Tool Pattern (`TOOLS_INTERFACE_OPTIONS.md`):** Tools wrapping long-running external systems (CI, deployments, provisioning, PR checks) must implement an asynchronous operation contract that:
  * Initiates the remote job idempotently and returns a stable `OperationHandle` (`operationId`, `providerId`, `correlationKey`) plus an explicit lifecycle state (`pending`, `running`, `succeeded`, `failed`, `cancelled`).
  * Exposes a corresponding `getOperationStatus(handle)` verification method used both for bounded fallback polling and final state confirmation prior to workflow continuation.

### Four-Way Binding Enforcement & Zero Author-Privilege Inheritance (`CapabilityGateway`, `RFC-400`)

> **Normative — Bindings Are Declared Requirements, Never Grants:** Every tool, skill (`3.1.PL-11`), and knowledge-source binding declared on an `AgentDefinition` / `DefinitionManifest` carries exactly one of four roles — **`allowed`**, **`defaultVisible`**, **`requiredDependency`**, **`requiredActionOrEvidence`** (authored per `01 §Four-Way Binding Semantics on AgentDefinition / DefinitionManifest (3.1.PL-11, RFC-400)`). The `CapabilityGateway` (`RFC-400`) enforces each binding at **both preflight and execution time** against the **executing principal's live permissions**, never against the profile author's or promoter's grants.

* **`allowed`:** The model may request the tool/skill/source only if `(tenantId, principalId)` ACLs (`RFC-201`), `PolicyEvaluator` (`RFC-400`), data classification (`ADR-008`), and credential health permit it at preflight *and* at invocation. Denial is a typed `RFC-201` / `RFC-400` denial (audited `tool_denied` where applicable), not a silent omission.
* **`defaultVisible`:** Pre-selected/visible in the UI or initial tool catalog as convenience only. `defaultVisible` never grants authorization and never bypasses `RFC-201` / `RFC-400` — an unauthorized `defaultVisible` tool is hidden from the effective LLM tool catalog or denied at the gateway on first use.
* **`requiredDependency`:** The run/step cannot safely proceed without it. If missing, unauthorized for the executing principal, expired-credential, or over context budget, preflight returns `blocked_missing_required` with explicit diagnostics (binding role, capability/skill/source ID, failed check) and blocks launch; the gateway MUST NOT invoke a substitute or fall back to author credentials.
* **`requiredActionOrEvidence`:** The workflow MUST deterministically invoke/read it via an explicit deterministic workflow node (`RFC-200`) — never via optional LLM tool selection. The node carries its own Zod input/output schema, deterministic idempotency key, and evidence record; if the node cannot run, the step/run fails closed with typed diagnostics.

* **Zero author-credential & zero author-ACL inheritance (normative):** The `CapabilityGateway` / `ToolExecutor` MUST NOT copy, cache, or inherit the profile author's or promoter's credentials, OAuth grants, or resource ACLs onto runs started by another principal. Every tool invocation and skill load evaluates the **executing principal's** live permissions (`RFC-201`) and valid credentials at that moment, plus full input schema (Zod) validation, deterministic idempotency-key handling for `effect: 'write'` tools, and `RFC-400` approval/HITL gates. An expired backing credential fails cleanly at preflight/gateway with `reauth_required` — never by falling back to author or installation-wide service credentials.
* **Skill/source preflight bounds (`3.1.PL-11`):** Skills loaded via progressive disclosure carry declared per-skill token/byte bounds. If a required skill/source is unavailable or exceeds its bound or the prompt context budget, preflight returns `blocked_missing_required` with diagnostics rather than silently truncating — progressive disclosure never degrades a `requiredDependency` / `requiredActionOrEvidence` binding into an optional one.
### Downstream Authoritativeness: Platform `ALLOW` ≠ Downstream Access (`RFC-201`, `SD-08`; Auth & Access Finding #1)

> **Normative — two independent gates, both authoritative (no new ADR/RFC, no renumbering; `SD-08`/`BD-05` remain open where unresolved):** a Backstage `PermissionsService` `ALLOW` authorizes only the platform invocation attempt. It never grants, implies, or substitutes for downstream access.
>
> * **`CapabilityGateway` MUST still enforce downstream credential/standing rules (`SD-08`)** at execution time — delegated user credentials or explicitly authorized service standing only, resolved just-in-time via the Token Broker (see `04 §Just-In-Time Credential Resolution`). No downstream type, tenant, or resource is reachable on platform `ALLOW` alone.
> * **Faithful downstream denials, no silent privilege fallback:** downstream `401`/`403` denials MUST be surfaced faithfully (typed denial surfaced to the caller and recorded in `RunStore`/audit as the downstream outcome) — the gateway MUST NOT silently fall back to, retry under, or upgrade to a privileged service credential, and MUST NOT retry as a different principal to evade the denial. Only an explicitly authorized service standing declared for that capability/deployment (`SD-08`, Deployment Auth Contract in `06`) may execute as service standing in the first place; a downstream denial under user standing never auto-converts to it.

### Layered Access, Monotonic Narrowing, UI Visibility ≠ Security & Prompt Secrecy (`RFC-201`, `RFC-400`, `ADR-008`)

> **Normative — Cross-reference to the six granular profile permissions:** The `CapabilityGateway` / `ToolExecutor` enforces `capability_or_model:invoke` **independently** of profile permissions (`profile:use`, `profile:inspect_config`, `profile:edit_draft`, `profile:promote`, `profile:manage_policy` — defined in `01 §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy Boundaries` and enforced across all entry points in `06`). Specifically: (a) `profile:use` never implies `capability_or_model:invoke`; (b) prompt/config disclosure to the LLM or to a caller is gated by `profile:inspect_config` for human callers and is never a substitute for tool authorization; (c) authoring/promotion rights (`profile:edit_draft`, `profile:promote`) never grant invocation rights to the tools/models a profile declares. Approval-policy authority for each action remains open under `SD-13`; the gateway always evaluates the executing principal's live grants.

> **Normative — Monotonic narrowing only:** A shared `AgentDefinition` / `DefinitionManifest` binding (`allowed`, `defaultVisible`, `requiredDependency`, `requiredActionOrEvidence`) can only narrow the executing principal's effective access. Declaring a tool, model deployment, or knowledge source on a profile never elevates privileges and never grants access the caller (interactive user or unattended service principal) is not independently authorized to use. Effective access is the intersection of caller policy, manifest bindings, and admin kill switches; the gateway must fail closed when the intersection is empty for a required binding.

> **Normative — UI hiding is not authorization:** Hiding or delisting a tool, model, or workflow from a UI selector or LLM tool catalog is UX-only. Direct API requests, slash commands, or sub-agent calls targeting a hidden or disabled tool/model must still enforce full server-side `RFC-201` and `ModelRegistry` allowlist checks — i.e. an independent `capability_or_model:invoke` evaluation per resolved model deployment (`ADR-008`) and per invoked tool/source (`RFC-201`, `RFC-400`). RBAC-filtered discovery lists are a convenience; the gateway check at invocation is authoritative.

> **Normative — Best-effort prompt secrecy & secret ban:** Tool descriptions, skill bodies, and knowledge-source content shown to callers lacking `profile:inspect_config` must be minimized/redacted, but this is access minimization only — LLMs can paraphrase or disclose system instructions, so credentials, API tokens, or authorization secrets must **never** be stored inside prompts, skill bodies, preset parameters, or tool argument defaults. Credential resolution is just-in-time via the Token Broker from opaque references; the gateway must reject or redact credential-shaped values in prompt/preset surfaces and fail closed rather than forwarding them.

> **Normative — Mid-run & unattended re-verification:** The gateway re-evaluates `RFC-201` permissions, `ModelRegistry` eligibility, and credential health at every invocation — including upon resuming a paused/HITL run (`RFC-400`), where a knowledge or tool revocation while paused blocks subsequent access on resume — and at unattended schedule/webhook execution time under the execution-time service principal, without inheriting any interactive author's grants.

> **Normative — Deny-precedence & tenant-scope invariant enforced at the gateway (Auth & Access Finding #2; `CD-07`, `SD-01` / `ADR-001`, `SD-13`):** Regardless of whether an upstream IdP or RBAC provider merges group memberships additively, the gateway MUST treat an explicit `DENY` rule, the tenant boundary (`SD-01` / `ADR-001`), `adminKillSwitch`, or the deterministic approval floor (`SD-13`) as always taking precedence over any `ALLOW` grant from any direct or inherited parent group. Deny evaluation is authoritative at the `CapabilityGateway` choke point (`3.4.PL-02`): any non-allow decision (including a deny from an inherited group) denies invocation with a typed denial, zero driver dispatch, and an audited record — a parent-group `ALLOW` never resurrects a denied capability. Effective group memberships MUST be re-computed dynamically on parent-group membership or policy changes; the gateway MUST NOT dispatch on cached memberships that predate such a change. Broad sharing scopes ("tenant-wide") remain strictly bounded by `tenantId` (`SD-01` / `ADR-001`) and NEVER permit anonymous or unauthenticated invocation (`CD-07`) — no anonymous fallback exists at any sharing scope.
### Freshness, Outage & Deprovisioning Cross-Reference (`CD-07`, `BD-05`, `ADR-015`; Auth & Access Finding #4)

> **Normative — freshness bound, outage fail-closed, and deprovisioning (no new ADR/RFC, no renumbering; `OOS-19`):** the gateway enforces the Deployment Auth Contract's `maxIdentityClaimTtlSeconds` at every step boundary and resume-time recheck — an absent group claim, an empty group list, a directory/sync outage, and an authoritative removal are four distinct states, and cached group permissions MUST NOT be extended past `maxIdentityClaimTtlSeconds`; on directory/identity outage past that bound the gateway fails closed (`AUTH_UNAVAILABLE` / `AUTH_REVOKED`) rather than dispatching under unverified cached claims (see `06 §Directory Sync Freshness, Outage Semantics & Deprovisioning Lifecycle`). On principal deprovisioning, `CredentialStore` purges/revokes all stored OAuth refresh tokens, DEKs, and delegated credentials for the principal with an `AuditLogSink` event (so no offline or queued job can mint/refresh downstream tokens), while immutable `RunStore` history and WORM `AuditLogSink` records are preserved (`3.5.PL-11`) and Mem0 principal memory plus non-held private artifacts go to the governed retention/erasure sweepers (`3.5.PL-08` / `3.5.PL-09`) — access disablement never triggers ad-hoc data deletion.

### Service Principals, External Caller Credentials & Revocation Windows (`Auth & Access Finding #6`; `CD-07`, `3.2.PL-18`, `3.4.PL-08`, `ADR-015`, `OOS-21`)

> **Normative — distinct service identities, defense-in-depth only, independent revocation domains (no new ADR/RFC, no renumbering; `OOS-21`):** external and unattended callers authenticate through the host Backstage identity stack (`CD-07`); the plugin never issues or stores personal API keys (`OOS-21`). At the `CapabilityGateway` / Token Broker boundary, these rules govern how service-standing and user-standing credentials are resolved, rotated, and revoked (`3.4.PL-08`, `ADR-015`).
>
> * **Distinct Service Principals & Defense-in-Depth (`CD-07`, `3.2.PL-18`):** Every unattended integration, schedule, or webhook trigger MUST execute under an explicitly provisioned, least-privilege Service Principal with a declared owner, purpose, and scope ceiling — never sharing a human principal's credentials. Webhook origin authentication (`AgentWebhookExtensionPoint`) is evaluated separately from the Service Principal's workflow/capability permissions. Route-level allowlists (`externalAccess` `accessRestrictions`) are defense-in-depth only and NEVER bypass `(tenantId, principalId)` resource-level RBAC/ACL (`PermissionsService` / `PolicyEvaluator`) or human-only approval/step-up gates (`SD-13`).
>
> * **Controlled Rotation & Secret-Free Audit:** External caller credentials and webhook verifier secrets MUST support controlled dual-credential overlap windows so rotating one integration does not disrupt sibling integrations, and MUST log credential subject/ID and authorization outcomes in `AuditLogSink` without logging raw secrets (`CD-08`).
>
> * **Independent Revocation Domains & Honest Token Windows (`3.4.PL-08`, `ADR-015`):** Treat (a) interactive browser logout, (b) Backstage offline-session / refresh-token revocation, (c) external service credential revocation, (d) upstream provider OAuth disconnection in `CredentialStore` (`ADR-015`), and (e) queued/in-flight run cancellation as distinct revocation domains (revoking a Backstage offline session does NOT automatically revoke downstream provider grants unless explicitly disconnected or deprovisioned).
>   * *Control-plane JWT window:* Because an already-issued short-lived Backstage user/caller JWT remains cryptographically valid until `exp` after offline-session revocation, **sensitive mutations (`sendApprovalRequest`, `agent.policy.admin`, `profile:promote`, `CredentialStore` changes) and queued/resuming run execution boundaries MUST re-verify live principal standing and revocation state** rather than trusting JWT `exp` alone.
>   * *Downstream token & in-flight Activity honesty:* Revocation immediately stops new token minting/refreshing and blocks subsequent step boundaries (`AUTH_REVOKED`), **but** already-minted short-lived downstream access tokens and already-dispatched in-flight external Activities cannot be recalled if the downstream provider lacks token revocation — keep downstream tokens short-lived (`ADR-015`) and record honest execution/audit provenance in `RunStore` and `AuditLogSink`. The in-flight outcome is reconciled as `cancelled` / `committed` / `unknown` per `02 §Mid-Run Access Revocation Policy` (best-effort `CancellationScope` cancellation where supported, external-state reconciliation before retry, ADR-014 outcome ledger), and on `TERMINATED_ACCESS_REVOKED` any already-granted-but-unexecuted approvals are invalidated (`APPROVAL_INVALIDATED_AUTH_REVOKED`) so queued tool calls cannot execute after standing/RBAC loss.
>   * *Cross-replica credential generation fence (normative, additive; `RFC-201`, `3.4.PL-08`):* credential rotation/revocation MUST advance a cross-replica connector credential generation fence (durable PostgreSQL-backed generation, `RFC-201` `CredentialStore`) with durable retry on fence-publication failure — a failed fence publication MUST NOT be silently dropped. Every replica checks the fence before minting/refreshing: **immediate local refusal of use** (this replica will not mint from a stale generation) is distinct from **confirmed upstream token revocation** (the provider has actually revoked the token, verified by a later upstream response/reconciliation) and the two MUST never be conflated in `RunStore`/`AuditLogSink` provenance. Pending OAuth/re-consent callbacks are bound to `(tenantId, principalId, connectorId, connectorRevisionDigest, requestedScopes, callbackNonce, expiresAt)` and re-verified on callback/resume (`RFC-201` §2.10), rejecting with `flow_mismatch` / `connector_changed` / `expired` on mid-flow change.

### Server-Side Validation & Principal-Scoped Resolution for Plugin Slash Prompts (`defineSlashPrompt`, Extensibility Finding #9)

> **Normative — client form is UI convenience only (`3.1.PL-12`, `3.3.UR-06.2`, `3.5.PL-06`/`3.5.PL-11`):** the backend MUST re-validate all slash-prompt inputs against the compiled JSON Schema on submission or direct API call, resolve `entityRef` (`@<kind>:<namespace>/<name>`) and `runRef` (`#run:<runId>`) strictly under the **invoking principal's** RBAC/ACL, and fail explicitly if any required variable, template, or target is unavailable or unauthorized — never substituting raw placeholder tokens or sentinel text.

* **Server-side re-validation:** every invocation (UI form, direct REST API, sub-agent) passes Zod/JSON-Schema validation server-side before any dispatch; forged/missing fields fail with typed `VALIDATION_FAILED` (see `07` checks).
* **Principal-scoped resolution:** `entityRef`/`runRef` resolution, target workflow/agent authorization (`profile:use`, `capability_or_model:invoke`), and `CapabilityGateway`/`sendApprovalRequest` gates are evaluated for the invoking principal only; author/promoter grants never inherit (monotonic narrowing, `RFC-201`/`RFC-400`).
* **Scope isolation & non-escalation:** personal drafts, shared workflow templates, and privileged system/workflow prompts remain distinct scopes/authority levels (`OOS-05`); invoking a slash prompt MUST NOT modify system policy, bypass approvals, or confer author privileges. Production workflow prompts (`3.1.PL-05`) are evaluated together with model, tools, and output contract.
* **Provenance:** record `(pluginId, slashPromptId, manifestDigest, renderedInputDigest)` in `RunStore` (`RFC-501`) subject to retention and `RedactionEngine` (`BD-09`).




### Just-In-Time Credential Resolution & Zero Privilege-Escalation Fallback (P14)
<!-- Source: incoming/PLATFORM_MISSING_FEATURES.md (P14 - Reauthorization and credential renewal during a run) -->

* **Resolve Credentials Just-In-Time at Activity Execution:** The token broker and `ToolExecutor` must resolve short-lived downstream credentials dynamically at the exact moment an activity executes using an opaque principal/session reference—never reading pre-baked tokens from workflow inputs or serialized state.
* **Never Silently Fall Back to Broader Service Credentials:** If a user's delegated OAuth token or authorization has expired or been revoked mid-run, the token broker must fail with a typed `reauth_required` signal/error—**never** silently falling back to a broader installation-wide or service-principal credential.

### Pluggable `ToolRegistry`, Post-Boot Freeze & RBAC-Filtered Discovery
<!-- Source: incoming/TOOL_REGISTRY_AND_STATE_SERIALIZER_IMPLEMENTATION_PLAN.md -->

* **Decoupled `ToolRegistry` Contract:** Isolate tool collection, schema lookup, and listing behind a clean `ToolRegistry` interface (`register`, `get`, `list`, `freeze`) so `ToolExecutor` remains decoupled from underlying storage or caching implementations.
* **Hybrid Executable Registry + SQL Metadata Inventory:** Keep executable tool handlers in a boot-frozen `InMemoryToolRegistry` (rejecting duplicate tool IDs with `ConflictError`), paired with a SQL `ToolRegistryStore` (`kernel_tool_inventory`) that persists tool schemas, descriptions, audit history, and operator enable/disable toggles without requiring backend redeploys.
* **RBAC-Filtered Tool Discovery:** Wrap tool discovery lookups with an authorization filter (Backstage `PermissionsService` / OPA) so unauthorized tools are hidden from both API discovery and LLM tool definitions before invocation is even attempted.

### No Runtime Code Evaluation, Frozen Startup Registry (`CD-14`) & Inert Draft / Digest-Bound Admission (`3.1.PL-11`, `SD-18`, `SD-11`)

> **Normative — no runtime dynamic code execution (Extensibility Finding #2; no new ADR/RFC, no renumbering):** the executable capability registry is a frozen startup artifact under `CD-14`, and authoring is inert data — never code execution and never production authority. Within a single step/attempt, the provider-normalized tool descriptors rendered for that attempt are frozen as an immutable per-attempt snapshot of the `CD-14` frozen registry (see `03 §Provider-Specific Tool JSON Schema Sanitization`); that snapshot is a model-facing formatting adaptation only and never grants runtime authority on its own, since `CapabilityGateway` re-evaluates live policy (`PermissionsService` / `PolicyEvaluator`) on every invocation.

* **No runtime code evaluation or dynamic dependency installation (normative):** the Backstage backend and Temporal worker processes MUST NOT execute user- or admin-supplied code at runtime — no `exec()` / dynamic module evaluation (`import()` of supplied code, `eval`, `vm` evaluation) and no runtime package installation — including during save, schema inspection, or when an item is marked `inactive`. Schema inspection validates declarative definitions only; marking `inactive` flips metadata in `ToolRegistryStore` only and triggers no code load/unload. All executable drivers and Backstage plugins are compiled, dependency-locked, code-reviewed, and registered during startup prior to the `CD-14` registry freeze (`.freeze()`); post-boot mutation of the executable registry is rejected (see `07` verification checks).
* **Inert drafts, isolated validation & digest-bound admission (`3.1.PL-11`, `SD-18`, `SD-11`, normative):** saving or importing a declarative capability pack (`3.1.PL-11`) or skill bundle (`SD-18`) persists inert data only in the metadata inventory — it never executes top-level hooks, never installs dependencies, and never grants production authority. Any test or verification execution of candidate code/packs runs only in an isolated environment (`SD-11` — delegated hardened container / organization-approved isolated runner per ADR-011, never inside the Backstage backend or Temporal worker), with review/test evidence bound to the exact immutable artifact digest and configuration (`candidateDigest` + `EnvironmentProfile` identity / digest) before any promotion.
* **Controlled admission reconciled with `CD-14` (normative):** any future design that admits versioned declarative definitions or pre-registered adapters after boot MUST reconcile explicitly with `CD-14` via controlled admission (pre-activation validation, digest-bound evidence, `SD-18`/`RFC-003` gates, redeploy/restart of the frozen registry as the activation path) — never by mutating shared runtime state, dynamically loading code, or leaving un-reverted hooks active upon disable/rollback. Disabling or rolling back an extension removes its enablement metadata only and leaves no lingering background tasks, route registrations, or runtime state mutations.

### Composite Release Identity & Release Snapshots (`3.1.PL-05`, `SD-18`, `CD-14`)

> **Normative — composite release identity (Extensibility Finding #3; no new ADR/RFC, no renumbering; launch scope unchanged):** every versioned agent, capability pack (`3.1.PL-11`), skill bundle (`SD-18`), and prompt pack is released under a **Release Identity** — a single immutable snapshot that binds together the complete set of inputs that determine what was admitted and what may run, rather than versioning artifact text alone. A version number or content hash by itself never identifies a release.

* **Release Identity binds (normative):** the admitted artifact digest; the configuration/parameter schema (versioned option IDs / `DefinitionManifest` parameter contract); the tool/skill bindings (the four-role partition — `allowed` / `defaultVisible` / `requiredDependency` / `requiredActionOrEvidence` — pinned to their immutable digests); the policy version (`mandatoryPolicy` version / ceiling set in force at admission); the driver/runtime version (frozen `CD-14` registry / driver plugin versions and `EnvironmentProfile` identity); and the approval/evaluation evidence bound to that exact digest and configuration (review/test evidence per `SD-18` / `SD-11`, evaluation gates per `ADR-013`). Any change to any bound component creates a new Release Identity (a new immutable revision per `3.1.PL-05`) — never a silent in-place mutation of an admitted release.
* **Secrets in release snapshots (normative):** a release snapshot stores only **secret references or secret versions** (opaque `secretRef` / Token Broker binding identifiers and their version pins) — **never plaintext secret values**. Credential-shaped values must be rejected at admission/compile time (fail closed, consistent with the secret ban in `01` / `04 §Layered Access`); the Token Broker resolves short-lived credentials just-in-time at execution from the reference.
* **Per-run resolved truth (normative):** the release snapshot records what was *admitted*; the run's audit record records what *actually ran*. Each run's `RunStore` (`RFC-501`) audit record MUST separately capture the actually resolved model ID (logical role + resolved `ModelRegistry` deployment ID) and the effective runtime configuration (post-clamp, post-kill-switch resolution), so upstream provider updates or policy drift are detectable even though the pinned Release Identity is unchanged.

### Rollback / Promotion as a New Authorized Change (`3.1.PL-05`, `SD-18`, `CD-14`)

> **Normative — rollback is a forward release action, not a rewind (Extensibility Finding #3; no new ADR/RFC, no renumbering; launch scope unchanged):** promoting or restoring a previous version is an **authorized forward release action** — a new, audited change that makes an older Release Identity active again — never a silent state rewind, in-place revision mutation, or un-reverted hook/registry change (consistent with `CD-14` controlled admission above).

* **Re-validation before activation (normative):** before the restored release is activated, it MUST re-validate against *current* state — current policy (`mandatoryPolicy`, kill-switches, `RFC-201` permissions), schema/configuration compatibility (parameter schema, tool/skill binding digests still present and unrevoked), and revocation status (revoked tools, credentials, deployments, or skills fail validation and block activation). On failure: reject the switch and preserve the live release unchanged (fail-safe, same pre-activation validation contract as `06 §Revision Promotion/Rollback` and `02 §Revision Dependency Provenance`).
* **Run-scope semantics (normative):** promotion/rollback applies to **new runs by default**, preserving Temporal workflow determinism — in-flight runs continue on their pinned `graphIR` / `DefinitionManifest` revision and are never mutated by the release switch (`RFC-002`, `RFC-200`, `SD-21`). Mid-run revocation or cancellation is handled explicitly via **run cancellation / revocation signals** (typed Temporal signals and `RFC-400` approval/revocation paths), not by switching `activeRevisionId` under a running workflow. Live `RFC-201` / `mandatoryPolicy` re-evaluation at each step boundary (including HITL resume) still applies independently, as already specified in `04 §Two Distinct Configuration Mechanisms`.
* **What rollback does not do (normative — must be documented and surfaced):** restoring an earlier definition **does not** undo external side effects already executed, recall credentials already disclosed, or guarantee identical LLM outputs (upstream models, live corpora, and provider behavior may have changed). This limitation must be stated in operator-facing release/rollback surfaces and audit records — the platform must never promise that version-history restore reproduces a run or rolls back its consequences (see `06 §Catalog & Inspector History Separation`).


### Category-Grouped `ToolRegistry`, `ToolExecutionContext` & Concurrent Fan-Out
<!-- Source: incoming/TOOLS.md -->

* **Domain Category Aggregator (`getByCategory`):** Extend `ToolRegistry` beyond flat `get(id)` lookups by indexing tools under domain categories (e.g., `cloud-providers`, `communication`, `compliance`, `incidents`, `kubernetes`, `observability`, `project-management`, `scorecards`, `scm`, widened via `string & {}` so new third-party capability categories do not require core union edits).
* **Deterministic Registration Ordering:** `ToolRegistry.list()` and `getByCategory()` must return read-only collections in deterministic registration order and reject duplicate IDs at registration time.
* **Mandatory `ToolExecutionContext` Frame:** Every tool invocation must receive a structured `ToolExecutionContext` carrying non-nullable `identity` (`UserRef`/Service Principal), `runId`, `logger`, `signal: AbortSignal` (for cooperative timeout/cancellation), and scoped `credentials`.
* **Standardized `ToolInvocationResult` Envelope:** Normalize all tool outcomes into a uniform result envelope (`toolId`, `category`, `output`, `summary`, `executedAt`) so concurrent multi-tool fan-out results can be aggregated cleanly.
* **Reconciliation Note on Fan-Out Dispatch:** Multi-tool category broadcasts must still dispatch through `ToolExecutor` (filtered by the agent's `toolIds` and `providers` allow-lists) rather than calling `tool.invoke()` directly, ensuring RBAC, cooldowns, redaction, and audit logging apply to every fanned-out call.

### Semantic Equivalence, Brand Namespace Isolation & Centralized Outbound Gateway
<!-- Source: incoming/TOOLS_EXPLANATIONS.md -->

* **Semantic Contract Equivalence Across Providers:** Common category capabilities (e.g., `scm.pr.create`) must guarantee identical semantic behavior and normalized I/O schemas across every implementing driver (GitHub, GitLab, Bitbucket) so switching `providerId` never changes how an agent reasons about or invokes the capability.
* **Strict Brand Namespace Isolation at Boot:** Any vendor-specific capability exposed outside a shared category contract must be strictly prefixed with its own `providerId` namespace (e.g., `github.workflow.dispatch`, `gitlab.pipeline.trigger`). Registration validation must reject cross-brand namespace collisions at startup ("fail boot, not first run").
* **Centralized Outbound Credential & Policy Gateway:** Like Conduit's centralized Connector gateway, individual drivers must never hold ambient credentials or make unmediated outbound calls; all invocations route through the central `ToolExecutor` + Token Broker gateway for uniform auth injection, RBAC, and auditing.
* **Design Scope Boundary (Reject Console-Declared Tools):** Unlike Conduit's "Author" console feature, do **not** allow administrators to define new tool schemas dynamically via UI/config at runtime; preserve compile-time TypeScript contract safety via the Module Contract Pattern (`_AGENT_Q_AND_A.md` §4).

### Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes
<!-- Source: incoming/TOOLS_EXPLANATIONS.md (Section 1.5) -->

> **Governing decision (SD-22 resolved, 2026-12-04):** Basic requirement-algebra / preflight checks (`3.4.PL-04`) remain deterministic and LLM-free at launch; the `/troubleshoot` diagnostic meta-agent (`3.3.UR-05`) is an explicit operator-invoked helper (`"Diagnose Workflow"` button in Run Inspector `3.6.PL-05` or `/troubleshoot <runId>`) layered on top (RFC-400 / ADR-007 read-only; RFC-201 anti-IDOR; ADR-008 / RFC-004 redaction; RFC-005 separate diagnostic metering). See RELEASE-SCOPE §5 Resolved — SD-22.

* **Argument Slot Provenance (Prompt-Injection Defense):** Tool parameter schemas must support declaring per-argument **provenance rules** enforced deterministically by `ToolExecutor` (complementing, not replacing, RBAC):
  * `context`: Supplied exclusively by the trusted execution gateway from run/entity context (e.g., `repo`, `baseBranch`, `tenantId`); any model-generated value for this slot is ignored or rejected so indirect prompt injection cannot redirect target resources.
  * `constrained`: Model may propose a value (e.g., `reviewer`, `channelId`), but `ToolExecutor` validates it against a trusted allow-list/policy before dispatch.
  * `model`: Free-form model-authored input (e.g., `title`, `body`), subject to standard Zod schema and content validation.
* **Per-Caller Capability Preflight Report:** Provide a non-executing discovery/preflight check returning determinate per-caller availability statuses for requested capabilities (e.g., `ready`, `connect_account`, `not_served` with `servedBy` hints, or `denied`) before workflow execution starts.
* **Bounded Multi-Step Driver HTTP Handshakes (`maxSubRequests = 4`):** Allow drivers whose underlying protocol requires multi-request handshakes (e.g., fetching a CSRF crumb or pagination/session token before mutating) to execute a capped `Fill -> next Intent` loop (strictly capped at 4 steps per tool invocation) mediated through the outbound credential gateway.

### Capability Promotion Rules, Adapter Mappings & OAuth PKCE Token Broker
<!-- Source: incoming/TOOLS_EXPLANATIONS.md (Sections 2.1 & 5) -->

* **Second-Provider Rule for Core Capability Promotion:** Promote a vendor capability into the provider-neutral core category contract (e.g., `ci.pipeline.trigger`) only when at least two providers support it with shared, meaningful semantics. Retain the original vendor-namespaced capability (e.g., `github.actions.dispatchWorkflow`) alongside the common capability so existing callers do not break and vendor-unique features remain accessible.
* **Pure Argument-Translation Adapters & Explicit `not_served` Status:** Driver mappings act strictly as argument/shape translators between the neutral category schema and the provider's native operation—never executing I/O inside the mapping layer. When a selected driver has no mapping for a requested common capability, return a determinate `not_served` status rather than guessing or falling back silently.
* **Server-Side Token Broker with OAuth 2.1 PKCE (`S256`):** Implement OAuth 2.0 authorization code flows in the server-side token broker using **PKCE (`code_verifier` + SHA-256 `code_challenge`)** in addition to confidential `client_secret` authentication where supported or required, protecting against authorization code interception and injection attacks.

### Declarative Capability Requirements, Credential Scopes & Credential-Tier RBAC
<!-- Source: incoming/TOOLS_INTERFACE.md -->

* **Expressive Agent Capability Prerequisites:** Beyond simple `toolIds` allow-lists, agents and workflows must be able to declare structured capability dependencies evaluated at preflight and boot:
  * **Mandatory vs. Optional Categories:** Distinguish hard requirements (e.g., `scm` required) from optional progressive-enhancement categories (e.g., use `finops` if registered, degrade gracefully if absent).
  * **Extended Contract Features:** Require specific extended capabilities beyond a category's minimal base contract (e.g., requiring extended SCM PR-review features that a basic Git driver cannot satisfy).
  * **Specific Provider & Co-Dependency Constraints:** Express constraints requiring a specific vendor (`scm` must be `github`), one-of-a-set (`github` or `gitlab`), or co-installed categories (`finops` AND `project-management` both active).
* **Explicit Credential Scope Taxonomy (`user` | `org` | `either` | `both`):** Every tool/driver operation must explicitly declare its supported credential scope:
  * *User-delegated credentials* passed via the Backstage user session (e.g., GitHub user OAuth).
  * *Organization / sub-organization credentials* configured at the Backstage installation level (e.g., Datadog API key).
  * *Hybrid (`either` or `both`)* where both user identity and org-level tokens are required or selectable.
* **RBAC Gating on Credential Scope per Action:** Backstage `PermissionsService` checks must evaluate not only *whether* a caller can invoke a tool action, but *which credential scope* is permitted for that action (e.g., allowing a write action when backed by individual user credentials while denying the same action under shared org-wide credentials).

### Open Architectural Decisions to Resolve Before Build
<!-- Source: incoming/TOOLS_INTERFACE_OPTIONS.md (Open Questions) -->

1. **Token Broker Day-One Scope & KMS Refresh-Token Storage:** Confirm which providers require `user` standing on day one (e.g., GitHub, Jira) and whether enterprise security/compliance approves server-side KMS-envelope-encrypted storage of user OAuth refresh tokens. **(Resolved — SD-08 / CF-05 / `3.4.UR-03` / [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md):** day-one bundled `user`-standing `CredentialExchangeAdapter`s ship for GitHub and Atlassian (Jira/Confluence) only; three custody modes (`ephemeral-interactive` default, `kms-envelope-custody` opt-in, `external-broker`); CF-05 reconciled via pluggable `KeyProtectionProvider` with zero vendor KMS SDKs in core. See [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) §2.6–§2.10, §2.14.)
2. **Multi-Instance Provider Binding & Per-User Selection:** Confirm whether a single Backstage installation must bind multiple instances of the same provider simultaneously (e.g., `github.com` alongside `GHES`) and whether individual users can select between them (which determines whether Conduit's Rung 2 per-user selection is needed in the resolution ladder). **(Resolved — `3.4.UR-04` / [RELEASE-SCOPE §3.4](../requirements/RELEASE-SCOPE.md#34-subsystem-04---tool--capability-registry):** resolved for launch via deterministic target binding — `DF-06` unified plugin-scoped `app-config.yaml` / `coreServices.rootConfig` instance registry plus explicit workflow/step `instanceId` or host-URL target parameter, validated by `PolicyEvaluator` per [RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md) and per-instance `TokenBroker` credential resolution per [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md); ambiguous multi-instance targets never fall back to silent model guessing.)
3. **Authoritative Source for Write-Approval Policies:** Decide whether conditional write-approval rules (`approval: 'policy'`) are authored inside Backstage's Permission Policy, inside `AgentDefinition` manifests, or delegated to an external policy engine (OPA / Cedar).
4. **Data Classification Ownership & `regulated` Caching Rules:** Establish who assigns `dataClass` (`public` | `internal` | `confidential` | `regulated`) on vendor and org capabilities, and decide whether `regulated` strictly forbids L2 Redis caching or enforces a short TTL cap. **(Resolved — `3.4.UR-05.2` / [RELEASE-SCOPE §3.4](../requirements/RELEASE-SCOPE.md#34-subsystem-04---tool--capability-registry):** resolved for launch as `no-store` by default at `CapabilityGateway` ([RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md), [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md), and [RFC-501](../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)): capability responses tagged `dataClass: 'regulated'` MUST NOT be written to shared or unencrypted ephemeral caches (Redis or in-memory), persisting only through `RedactionEngine`-scrubbed `RunStore` projections or tenant-scoped encrypted `ArtifactSink` claim-check envelopes (`3.7.PL-13`).)
5. **Third-Party Driver Distribution (WASM Tier Trigger):** Confirm whether enterprise customers will ever install untrusted/third-party drivers not authored in-house; if not, defer the WASM sandbox tier indefinitely. **(Resolved — SD-11 / [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md):** third-party drivers are distributed as standard Backstage plugins/packages vetted by the deploying organization; the WASM sandbox tier is a permanent non-goal, `OOS-10`, and `DF-03` is retired.)

### Recommended Tool Architecture: Option B Contract + Option C Temporal Plane (-> Option D Topology)
<!-- Source: incoming/TOOLS_INTERFACE_OPTIONS.md (Sections 1.5 - 4) -->

* **Core Architectural Decision (Option B + Option C, Growing into Option D):**
  * **Contract & Gateway Model (Option B):** Build the tool layer as a Capability Catalog + Describe/Execute Gateway library with a pluggable stage-8 `execute` seam. Drivers are pure TypeScript transformers (`prepare(call) -> HttpIntent`, `fill(call, sent, answer) -> { result } | { next: Intent } | { error }`, capped at `MaxSteps = 4`) with **zero network imports** (enforced by architecture/lint tests). A single central `HttpConnector` executes every `HttpIntent`, injects credentials last, enforces host allow-lists, refuses redirects, and confines paths.
  * **Controlled `NativeAdapter` Escape Hatch:** Support SDK-bound protocols (`cloud-providers` using AWS SigV4, GCP gRPC, Kubernetes clients) via `native` adapters that receive a gateway-injected signer/client rather than raw secrets.
  * **Execution Plane (Option C):** Route synchronous, cacheable interactive reads through an in-process gateway fast path for low P95 latency, while routing writes, `async` operations, and background reads onto Temporal activities running on **per-provider-instance task queues** (e.g., `drivers.github-ghes-prod`). Both paths run the exact same gateway policy pipeline with only stage 8 swapped.
  * **Future Deployment Topology (Option D):** Keep the gateway cleanly separable so high-compliance deployments can later extract it into a standalone Driver Gateway service (with on-behalf-of user tokens, network egress isolation, an MCP facade, and an optional signed WASM `prepare`/`fill` tier via `host_egress`) without rewriting drivers or workflows. *(The WASM `prepare`/`fill` tier is a permanent non-goal under `OOS-10` / [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) — resolved SD-11; the gateway-separability constraint stands on its own merits, and the MCP facade remains governed by `OOS-03`.)*
* **Three-Layer Capability Identity & Explicit Owner Metadata:**
  * `core` (`<category>.<noun>.<verb>`, e.g., `scm.pullRequest.create`): Platform-owned common contract; vendor capabilities promote to `core` once a second provider serves them meaningfully, while keeping the original vendor ID intact.
  * `vendor` (`<provider>.<noun>.<verb>`, e.g., `github.actions.dispatchWorkflow`): Driver-owned extension; drivers declaring IDs outside their registered namespace fail boot.
  * `org` (`<orgns>.<provider|category>.<verb>`, e.g., `acme.github.fileSecurityException`): Installation-specific capability or instance-level mapping override; ownership is authoritative via explicit descriptor metadata (`owner: { kind, id }`), not segment counting.
* **Single-Source-of-Truth `CapabilityDescriptor` & Slot Provenance:** Drive LLM tool schemas, requirement solvers, RBAC, cache invalidation, and docs from one declarative descriptor carrying `effect` (`'read' | 'write' | 'destructive'`), `mode` (`'sync' | 'async'`), `slots[].provenance` (`'context' | 'user' | 'constrained' | 'model'`), `standing`, `idempotency`, `cache`, `invalidates`, `dataClass`, and `approval`.
* **Boolean Requirement Algebra & 8-State Preflight Matrix:** Support `requires` (`unavailable` if unmet) and `optional` (`degraded` if unmet) across `category`, `provider`, `capability`, `allOf`, `anyOf`, `exactlyOne`, and `not(...)` evaluated at **boot**, **run start**, and **call time** into determinate states (`ready`, `connect_account`, `unbound`, `not_served` with `servedBy`, `not_permitted`, `disabled`, `degraded`, `not_declared`).
* **Server-Side Token Broker & Three-Mode Standing (`user` | `service:<scope>` | `service+actor`):** Store credentials only under the ADR-015 custody modes — `ephemeral-interactive` (default: short-lived access tokens for immediate execution only), `kms-envelope-custody` (opt-in server-side `CredentialStore` via `KeyProtectionProvider`), or `external-broker` — per `(userRef, providerInstanceId)`, and mint short-lived access tokens at activity call time. Enforce explicit fallback rules (`fallback: 'deny' | 'service'`)—never silently escalating from an expired `user` token to a broader `service` credential. **(Governing decision — ADR-015 / RFC-201; SD-08 resolved. See governing Token Broker custody decision at the top of this file.)**
* **Two-Tier Caching (L1 LRU + L2 Redis), Singleflight & Adaptive Rate Limiting:** Partition cache keys by standing identity (`userRef` vs. `service:<scope>:<credId>`), support `none`/`ttl`/`swr`/`conditional` (`ETag`/`If-None-Match` 304s), write-triggered `invalidates` tags, negative caching, cross-pod Redis singleflight locks, and header-adaptive Redis token buckets (`X-RateLimit-Remaining`, `Retry-After`) with priority classes (`interactive > agent-foreground > background`), bulkheads, and circuit breakers.

### Domain-Grounded Pre-Execution Validation

<!-- Source: incoming/WRITING_AN_AGENT.md (Section 1: Cascading Errors and Infinite Loops) -->

Static Zod schema validation is necessary but insufficient when agent arguments reference enterprise entities.

- **Live Catalog Grounding:** Pair Zod input schemas with pre-execution lookups against the Backstage Software Catalog (`CatalogApi`) to verify that referenced `entityRefs`, owner groups, systems, and resource targets exist and are active *before* dispatching external mutations.
- **Constructive Validation Errors:** When a Zod check or catalog existence check fails, return a structured validation error payload describing the invalid field or missing `entityRef` so the reasoning runtime can self-correct without tripping infrastructure side effects.

### Risk-Tiered Tool Policies, OBO Token Broker & Dry-Run Approval Previews
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 3: Unintended Actions and Permissions) -->

> **Governing decision (ADR-007 / RFC-400):** CF-09 and OWN-04 are resolved. `WRITE_LOW` / `WRITE_HIGH` become policy-derived dispositions from the orthogonal fields; dry-run previews follow the two-phase `stage` contract, and high-risk writes lacking a preview are approval-eligible only with the mandatory `"No dry-run preview available"` badge (org-configurable to hard-block). Approvals are bound to the exact action by SHA-256 digest.

To eliminate "confused deputy" vulnerabilities and prevent unreviewed infrastructure mutations, every capability registered in `CapabilityGateway` enforces least-privilege scoping and risk-tiered execution gates:

1. **Three-Tier Cascading Tool Policy Filtering:**
   - Effective tool visibility for any reasoning turn is computed as the strict intersection of:
     1. **Global Platform Profile** (e.g., `minimal`, `readonly`, `coding`, `standard`),
     2. **Agent / Workflow Manifest Allowlist** (declared capability requirements), and
     3. **Runtime Context & Sub-Agent Policy** (spawned sub-agents inherit a narrowed toolset by default, stripped of control-plane, session-management, and destructive capabilities).
2. **Risk-Tiered Action Classification (`READ`, `WRITE_LOW`, `WRITE_HIGH`):**
   - Every `CapabilityDescriptor` declares an explicit risk tier:
     - **`READ`:** Auto-executes after RBAC and catalog validation.
     - **`WRITE_LOW`:** Requires lightweight interactive UI confirmation (optionally scoped to the current `runId`).
     - **`WRITE_HIGH`:** Mandatory async Human-in-the-Loop (HITL) approval before execution. Per-action approval is required; blanket session-wide `allow-always` overrides are prohibited for `WRITE_HIGH` actions in regulated environments.
3. **Mandatory `dryRun` Diff Previews:**
   - All `WRITE_HIGH` capabilities must implement a pre-execution `dryRun` phase that produces a human-verifiable artifact (e.g., unified Git diff, Terraform plan summary, Kubernetes manifest patch, or parameterized SQL preview) rendered inside the HITL approval card to prevent blind approval fatigue.
4. **On-Behalf-Of (OBO) Token Broker Resolution (No Shared Admin Tokens):**
   - `CapabilityGateway` never uses static "super-admin" service credentials for user-initiated mutations. At execution time inside the activity worker, the Token Broker exchanges the run's opaque `oboGrantRef` for a short-lived, minimum-scope user token (e.g., GitHub User-to-Server token or scoped OIDC token), enforcing downstream repository and cluster ACLs natively.
5. **Ephemeral Sandboxed Workspaces:**
   - Capabilities that clone repositories, execute CLI binaries, or modify files must run inside isolated, network-restricted ephemeral containers with `workspaceOnly` path confinement (blocking access to host credentials or environment files) and immediate teardown on completion.

### Deterministic Approval Floor, Action-Bound Approval Tokens & Surface-Agnostic Enforcement (`3.4.PL-02`, `RFC-400`, `SD-13`)

> **Normative — deterministic approval floor; action-bound approvals; execution-time recheck; surface-agnostic enforcement (Extensibility Finding #7; no new ADR/RFC, no renumbering; launch scope unchanged; `SD-13`'s unresolved policy details remain open):** this section locks down only the invariants below. It does not define who may approve what, approval thresholds, or per-organization policy content — those remain open under `SD-13` (`ADR-007` / `RFC-400` central-first cascade). What is normative here is that whatever policy computes the required approval level, it does so deterministically at the gateway, cannot be lowered by model- or prompt-supplied signals, and every approval is bound to one exact action, re-verified at execution.

* **Deterministic approval floor — monotonic escalation only (normative, `3.4.PL-02`, `RFC-400`, `SD-13`):** `CapabilityGateway` determines the minimum required approval level deterministically from the admitted capability's risk tier (`READ` / `WRITE_LOW` / `WRITE_HIGH`, or the policy-derived disposition from `effect` × `reversibility` × `riskFloor` × context), the validated arguments, the target resource, the executing principal, the `tenantId`, and the active policy (`mandatoryPolicy` / `PolicyEvaluator`). Model self-judgments (e.g. model-supplied approval flags, `safe: true`, or "no approval needed" assertions), probabilistic classifiers, and user/session mode switches ("full access", "auto-approve", "unattended") may **only escalate** review requirements — never lower, waive, or bypass the deterministic policy floor. Tool descriptions, tool arguments, and tool outputs are untrusted data and cannot waive approval; a prompt-injected value in any of them is inert for approval purposes.
* **Action-bound approval tokens, expiration & post-approval recheck (normative, `3.4.PL-02`, `RFC-400`):** every `sendApprovalRequest` grant is bound to the exact tuple `(runId, stepId, capabilityId, version, normalizedArgumentsDigest, targetResource)` — the normalized-arguments digest is the SHA-256 over canonicalized, validated arguments — and carries a bounded expiration (`TTL`). Upon approval resumption and immediately prior to driver execution, `CapabilityGateway` MUST re-verify: (a) current principal authorization (`RFC-201`), (b) current policy / kill-switch state (`RFC-400`), (c) `TTL` validity, and (d) exact digest match on both arguments and target resource. Any mismatch fails closed with a typed denial (`tool_denied` / `POLICY_DENIED`) and zero driver dispatch. In particular: arguments mutated after approval invalidate the grant (a fresh approval is required), and an earlier `READ` approval can never be reused for a subsequent `WRITE` call (different `capabilityId` / risk tier and digest — the `READ` token is not a `WRITE` token).
* **Surface-agnostic enforcement across all entry points (normative, `3.4.PL-02`, `RFC-400`):** channels (chat/webhook surfaces), scheduled automations, direct API requests, UI actions, and nested sub-agents MUST enforce the exact same deterministic approval floor as interactive chat, via the durable `sendApprovalRequest` pause/resume path (see `02 §Human-in-the-Loop Approval Suspension`) or an explicit fail-closed denial when the action cannot be approved on that surface (e.g. an unattended schedule with no approver present fails closed rather than auto-approving). No surface may downgrade a gated action to unapproved "full access" merely because its UI lacks an approval card, and no sub-agent inherits a broader floor than the gateway computes for its own invocation.

### Step-Up Authentication Assurance & Recency (Auth & Access Finding #5; `CD-07`, `SD-13`, `OOS-20`)

> **Normative — delegated MFA, verifiable step-up at the gateway (no new ADR/RFC, no renumbering; `OOS-20`):** interactive MFA enrollment, phishing-resistant factors, rate limiting, and account recovery are owned by the customer IdP and the host Backstage auth stack (`CD-07`); the plugin builds no MFA/TOTP factor or recovery engine (`OOS-20`). The gateway consumes verified assurance/recency evidence where the host stack exposes it and enforces step-up policy gates (`SD-13`) alongside the deterministic approval floor above.
>
> * **Sign-in ≠ verified MFA:** an active Backstage `principalId` or OIDC session alone does NOT prove recent MFA. The Deployment Auth Contract MUST document which sign-in paths (including proxy and break-glass paths) enforce IdP MFA and whether the host auth layer propagates trustworthy assurance (`acr`/`amr`) and `auth_time` claims.
>
> * **Action- and approver-bound step-up policy (`SD-13`):** high-risk approvals (`sendApprovalRequest`) may require verified step-up assurance and a maximum `auth_time` recency bound to the specific approver and action; the gateway MUST re-verify step-up assurance and recency at approval resumption and immediately prior to driver execution, as part of the post-approval recheck in `§Deterministic Approval Floor, Action-Bound Approval Tokens & Surface-Agnostic Enforcement` above. Step-up assurance complements — and NEVER replaces — RBAC authorization, separation of duties, and action-bound approval.
>
> * **Fail-closed missing evidence & human-only floor:** if a policy requires step-up assurance and the host identity stack omits, cannot verify, or reports stale `auth_time`/assurance evidence, the approval MUST **fail closed**, requiring fresh interactive re-authentication rather than silently proceeding. Non-interactive API keys or service credentials MUST NEVER satisfy a human step-up MFA requirement.

### Outbound Egress Domain Allowlists & Taint-Aware Gate Enforcement
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 4: Prompt Injection) -->

Even if an indirect prompt injection compromises LLM reasoning, `CapabilityGateway` enforces deterministic containment outside the model context window:

- **Strict Egress Domain Allowlists:** All `HttpIntent` and web-fetch capabilities must declare explicit domain/CIDR allowlists in their `CapabilityDescriptor` (validated against platform security policy). Requests to arbitrary external hosts are rejected deterministically before network dispatch.
- **Taint-Driven Risk Tier Promotion:** `CapabilityGateway` inspects the run's durable taint state prior to execution; if `tainted === true`, any capability normally classified as `WRITE_LOW` is promoted to `WRITE_HIGH` and routed through the async HITL approval gate.

### Tool Output Projection, `ArtifactSink` Offloading & RBAC-Scoped Caching
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 5: Latency and Token Costs) -->

To keep LLM context windows lean and avoid re-fetching expensive enterprise APIs, `CapabilityGateway` standardizes payload shaping and caching:

- **Schema-Driven Response Projection:** Capability adapters strip noisy Backstage and Kubernetes boilerplate (`managedByLocation`, verbose annotations, redundant `relations` graphs) before returning results to the reasoning loop.
- **Token-Capped Truncation & `ArtifactSink` Cursor Offloading:** When a tool output exceeds a configured token/byte cap (e.g., Kubernetes pod logs, CI build logs, large OpenAPI specs), `CapabilityGateway` persists the full payload to the encrypted **`ArtifactSink`** (scoped to `runId`) and returns only a bounded slice (e.g., last 50 lines) alongside an `artifactId` and cursor tool (`readArtifactSlice`) for targeted inspection.
- **Claim-Check Semantic Inspection:** When ranked evidence rather than a line window is needed, the large-output inspection Activity defined by [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) accepts either bounded inline text or an opaque `ArtifactRef`, performs chunking/ranking inside the Temporal Activity, and returns only bounded top-k chunks. Artifact bytes, claim-check issuance, thresholds, TTL/retention, and cleanup remain with the `ArtifactStore` contract in upcoming Proposed RFC #5.
- **RBAC-Scoped Plan & Lookup Caching:** Cache deterministic read-only lookups and validated execution plans in Redis/PostgreSQL keyed by `(tenantId, rbacScopeHash, capabilityVersion, normalizedArgsHash)` with short TTLs—strictly isolated by tenant and caller permissions to prevent cross-user leakage.

### Optimistic Concurrency Control (OCC) for State-Mutating Capabilities
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 8: Concurrency and Lane Locking) -->

Because multi-step reasoning and async HITL approvals introduce time gaps between reading infrastructure state and mutating it, `CapabilityGateway` enforces compare-and-swap version checks on write operations:

- **Version Stamp Capture & Verification:** Capabilities classified as `WRITE_LOW` or `WRITE_HIGH` must capture and verify the target resource's concurrency token from the prior `READ` / `dryRun` phase—specifically Backstage Catalog `metadata.etag`, Git `HEAD` commit SHA, or Kubernetes `resourceVersion`.
- **Safe Conflict Recovery:** If the upstream resource changed before execution, `CapabilityGateway` aborts the write without mutating state and returns a structured `CONFLICT_STALE_VERSION` observation so the reasoning loop re-reads current state and regenerates an updated `dryRun` diff.

### Context-Aware Tool & Skill Pre-Filtering and Dynamic Schema Binding
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 9: On-Demand Skill Loading) -->

Rather than exposing every registered capability on turn one, `CapabilityGateway` filters and binds tool schemas dynamically based on Backstage context, RBAC, and active skills:

- **Entity-Context & RBAC Pre-Filtering:**
  - Before the initial LLM call, filter available skills and baseline tools against the active Backstage view (`kind`, `spec.type`, entity annotations such as `kubernetes.io/app-id`) and `@backstage/plugin-permission-node` RBAC rules. Unauthorized or irrelevant skills/tools are omitted from the prompt entirely.
- **Dynamic Tool-Schema Binding on Skill Activation:**
  - Non-baseline capability schemas remain unbound until their owning skill is activated via `activate_skill(skillId)`. Upon activation, `CapabilityGateway` re-validates caller RBAC permissions and binds only that skill's declared `CapabilityDescriptor` JSON schemas into the active Vercel AI SDK tool map.

### Ephemeral Container / MicroVM Sandboxing & Zero-Credential Execution
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 11: System-Level Blast Radius) -->

> **Partially out of scope (`OOS-11`):** Platform-managed microVM orchestration (platform-built gVisor/Firecracker fleets, image pipelines, hypervisor lifecycle machinery) is a permanent non-goal under [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md) (resolved SD-11). The hardening properties and zero-credential discipline below survive as **deployment guidance** for the delegated standard hardened containers or organization-approved isolated CI/execution runners that execute repository builds, tests, and scripts with an immutable `EnvironmentProfile` — they are not platform-built machinery.

Capabilities requiring shell execution, repository manipulation, or file synthesis execute inside hardened, single-use sandboxes scoped to `temporalWorkflowId`:

- **Kernel & Filesystem Hardening:** Run sandboxed capabilities inside ephemeral **gVisor**, **Firecracker**, or rootless Kubernetes Jobs configured with `readOnlyRootFilesystem: true`, `cap_drop: ["ALL"]`, non-root UIDs, strict CPU/memory/PID cgroup limits, and an ephemeral `tmpfs` `/workspace` volume (`workspaceOnly` symlink-escape protection).
- **Deterministic Teardown:** Destroy the sandbox container/microVM and wipe `/workspace` inside a `finally` block immediately upon activity completion or failure.
- **Zero Ambient Credentials:** Never mount cloud IAM roles, Kubernetes service-account tokens (`automountServiceAccountToken: false`), or static API keys into sandbox pods. If a sandboxed CLI explicitly requires an authenticated endpoint, inject a short-lived, single-scope token resolved directly from the Token Broker into process memory—never via Temporal payloads or disk files.

### Zero-Knowledge Credential Broker, Destination Binding & Ephemeral Credentials
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 12: Secret Isolation) -->

Neither the LLM context window, worker `process.env`, nor sandboxed subprocesses ever hold raw downstream API keys or OAuth tokens. `CapabilityGateway` enforces zero-knowledge credential isolation:

1. **Credential-Injecting Egress Proxy (`HttpIntent` -> Token Broker):**
   - Tools declare declarative `HttpIntent` descriptors referencing an opaque `secretRef` (e.g., `vault://secret/data/teams/<team>#github-app`) or `oboGrantRef`.
   - `CapabilityGateway` dispatches the request through an internal credential-injecting egress proxy (Envoy / Backstage Token Broker) authenticated via a short-lived, single-use Temporal Task Token / internal mTLS JWT. The broker resolves the credential from Vault / AWS Secrets Manager, injects the `Authorization` header outside worker/sandbox memory, and forwards the upstream call.
2. **Strict Destination Host Binding (Anti-Replay) & Redirect-Hop Re-Verification (normative, additive; P6):**
   - Every `SecretRef` policy binds the credential strictly to an allowlisted target origin/domain (e.g., `github-token` may only be injected on requests targeting `https://github.com`). Attempts to pair a `SecretRef` with an unapproved URL are rejected immediately with `PERMISSION_DENIED`. If any bounded HTTP redirect hop is ever permitted on a connector, each redirect hop MUST re-verify SSRF/domain allowlists against the redirect target and MUST NOT forward `SecretRef` credentials across origins (a new origin requires its own destination-bound grant or the request fails closed).
3. **Short-Lived Dynamic Credentials (`<= 5m` TTL):**
   - Configure Vault Dynamic Secrets, AWS STS, and GitHub App Installation Tokens to issue ephemeral, single-scope credentials (`<= 5 minute` TTL) bound to `(temporalWorkflowId, catalogEntityRef)` so leaked or replayed tokens expire automatically.

### Four-Tier Progressive Autonomy, Blast-Radius Budgets & Reversible-First Design
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 13: Approval Fatigue vs. Autonomy) -->

> **Governing decision (ADR-007 / RFC-400):** CF-09 is resolved. The four-tier autonomy ladder below is superseded as a normative taxonomy by the orthogonal `CapabilityDescriptor` fields plus policy-derived dispositions; it remains useful product guidance for reversible-first capability design.

To prevent approval fatigue without exposing enterprise infrastructure to unreviewed mutations, `CapabilityGateway` enforces a four-tier progressive autonomy model paired with reversible-first capability design:

1. **Tier 1 — Auto-Execute (`READ` & Reversible Drafts):**
   - Read-only capabilities (Catalog queries, TechDocs reads, log slices, `git diff`) and strictly reversible, branch-isolated drafts (opening a *Draft* PR or creating a backlog issue, where downstream branch protection enforces peer review) execute immediately once RBAC passes.
2. **Tier 2 — LLM-as-a-Judge Supervisor Gate (`WRITE_LOW` in Untainted Runs):**
   - Medium-risk non-destructive mutations (e.g., staging deployments, `catalog-info.yaml` annotation updates) route through an isolated Supervisor/Guardrail check before execution.
   - **Taint Override:** If the workflow run is marked `tainted = true`, Tier 2 auto-approval is disabled and the action escalates directly to Tier 3 human HITL approval.
3. **Tier 3 — Mandatory Durable Human-in-the-Loop (`WRITE_HIGH`):**
   - High-stakes mutations (production rollbacks, database migrations, secret rotations, infrastructure deletion) always suspend for explicit human approval backed by a `dryRun` diff preview and `Approve / Reject / Modify` controls.
4. **Tier 4 — TTL-Bounded Trust Rules & Numeric Blast-Radius Caps:**
   - **Time-Bounded `WRITE_LOW` Trust Rules:** Users may grant scoped temporary approval for `WRITE_LOW` patterns (e.g., *"Allow staging restarts for `component:default/payments-api` for 1 hour"*), persisted in an audited, TTL-bounded policy store (`<= 1 hour`, keyed by `tenantId`, `userEntityRef`, `catalogEntityRef`, `capabilityId`)—never in Mem0 or permanent un-expiring allowlists. `WRITE_HIGH` never permits blanket `allow-always` overrides.
   - **Per-Run Blast-Radius Budgets:** Enforce numeric mutation ceilings per workflow run (e.g., max `3` non-production catalog updates auto-approved per run; the `4th` escalates to human HITL) to halt runaway loops before widespread drift occurs.
5. **Reversible-First Capability Design:**
   - Prefer capabilities that emit reviewable artifacts (feature branch commits + Draft PRs, Terraform plan files, Kubernetes manifest diffs) over direct destructive mutations (`push` to `main`, `terraform apply`).

### API-First Ingestion Waterfall, Accessibility Snapshots & User-Isolated Browser Contexts
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 16: Bot Detection and Authentication Walls) -->

> **Partially out of scope (`OOS-09`):** The API-first hierarchy (typed API drivers before any scraping), internal index lookup, in-process clean HTTP fetch with local Readability/HTML-to-Markdown extraction, and deterministic auth-wall detection on HTTP responses remain valid. The sandboxed Playwright fallback, ARIA browser snapshots, and per-user encrypted `storageState` browser contexts are historical only under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10): the platform has no browser execution surface.

Headless browser automation is treated as a strictly governed last resort behind typed enterprise APIs and MCP servers:

1. **API & MCP First Capability Hierarchy:**
   - Never use browser scraping to access Jira, GitHub, Confluence, Datadog, or PagerDuty. Expose those systems via typed `HttpIntent` adapters, Backstage backend plugins, or MCP servers authenticated through the OBO Token Broker.
2. **Deterministic Ingestion Fallback Waterfall (normative, additive; P6):**
   - Research and document-retrieval capabilities execute a deterministic progression inside Temporal Activities:
     1. **Internal Index Lookup:** Query Backstage Software Catalog and TechDocs first.
     2. **In-Process Clean HTTP Fetch:** Fetch allowlisted URLs via `HttpIntent` and extract Markdown locally using in-process Readability/HTML-to-Markdown parsers (never forwarding internal URLs to external third-party reader SaaS APIs).
     3. **Sandboxed Playwright Fallback:** Escalate to an isolated Playwright worker (`sandbox-execution-queue`) only when step 2 encounters an empty SPA shell or requires user-authenticated legacy web UI rendering.
   - **Pre-egress query/URL redaction (normative, additive; P6):** outbound search queries and fetched URLs MUST pass `RedactionEngine` pre-egress scrubbing (`ADR-008`/`RFC-004`) before leaving the platform — preventing internal incident IDs, private identifiers, or other sensitive tokens from leaking to external search/scraper providers — and satisfy the destination data-class egress check for the resolved provider. If any bounded HTTP redirect hop is permitted on a connector, each hop re-verifies SSRF/domain allowlists without forwarding `SecretRef` credentials across origins (see §Zero-Knowledge Credential Broker, item 2).
3. **ARIA Accessibility Snapshots Over Raw DOM / Screenshots:**
   - Extract semantic accessibility-tree snapshots rather than raw HTML dumps or full-page screenshots to reduce token overhead and avoid brittle CSS selector failures.
4. **User-Isolated `storageState` & Deterministic Auth-Wall Detection:**
   - Never share browser profiles across users. Persist Playwright `storageState` encrypted via KMS envelope encryption partitioned strictly by `(tenantId, userEntityRef)` with bounded TTLs.
   - Run a deterministic page-state classifier before returning content to the LLM to detect SSO redirects (`okta.com`, `microsoftonline.com`), CAPTCHAs, Cloudflare interstitials, or `401/403` walls, immediately throwing a non-retryable `AuthenticationRequiredError` to prevent corporate SSO account lockouts.

### Resilient Browser Abstraction: Pruned ARIA Snapshots, Action Caching & Token Ceilings
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 17: UI Drift and DOM Bloat) -->

> **Permanently out of scope (`OOS-09`):** The following browser capability adapter design is retained only as historical exploration. It creates no launch or post-launch requirement; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10) prohibits any headless/sandboxed browser execution surface for scraping or driving web UIs.

When sandboxed browser automation is invoked as a last-resort fallback (`sandbox-execution-queue`), the browser capability adapter enforces strict DOM compression and drift resilience:

1. **Interactive-Only ARIA Snapshots & Element Refs (`@playwright/mcp` / `@browserbasehq/stagehand`):**
   - Never return raw HTML markup. Serialize only the pruned accessibility tree containing interactive and semantic nodes (`role`, `name`, `value`) assigned deterministic short reference IDs (`ref=e12`), stripping `aria-hidden="true"`, decorative SVGs, and empty layout wrappers.
   - Disable full-page PNG vision screenshots by default; permit screenshot capture only as an explicit, gated escape hatch for non-ARIA `<canvas>` / WebGL elements.
2. **Hard Snapshot Token Ceiling (`4,000` Tokens) & Scroll Pagination:**
   - Enforce a deterministic `4,000`-token cap on every serialized ARIA snapshot. If dense enterprise tables (Grafana, ArgoCD, Jira) exceed the budget, truncate below the fold and append an explicit pagination/filter hint (`[Truncated: N more rows. Use browser_scroll or filter input ref=...]`).
3. **Self-Healing UI Action Caching:**
   - Cache resolved selector/action mappings in Redis keyed by `(tenantId, domain, urlPath, actionIntent, capabilityVersion)` (storing structural action metadata only, never user inputs or credentials).
   - On repeat runs, execute cached actions deterministically at zero LLM cost; if UI drift causes a selector miss, invalidate the cache entry and fall back automatically to semantic ARIA discovery.

### Per-Provider Rate-Limit Smoothing, 24h Idempotency Store & Compensation Contracts
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 18: API Rate Limits and Partial Failures) -->

To protect shared organizational API quotas (such as GitHub GraphQL points or Jira rate limits) and guarantee exactly-once side effects across retries:

- **Global Per-Provider Rate-Limit Smoothing:** Enforce `CapabilityGateway` concurrency semaphores and a distributed Redis token bucket keyed by upstream `providerId` (e.g., `github-enterprise`, `jira`, `argocd`), paired with Temporal `taskQueueActivitiesPerSecond` caps so bursty agent runs smooth outbound traffic automatically.
- **24-Hour Deterministic Idempotency Store (Deploy Anywhere Finding #4; `BD-02`, `3.4.PL-07`, `ADR-014`):** Every `WRITE_LOW` and `WRITE_HIGH` capability propagates a deterministic `Idempotency-Key` (`${workflowId}:${stepIndex}:${toolCallId}`) to downstream APIs and records scrubbed, secret-free results in a tenant-prefixed deduplication store (`tenant:${tenantId}:idem:${capabilityId}:${key}`) with a 24-hour TTL. The **PostgreSQL `ADR-014` operation ledger is the sole authoritative idempotency store (`3.4.PL-07`)**; Redis `idem:` keys are an optional read-cache front-end only and are never the sole proof of an idempotency record. Early `volatile-lru` eviction of a Redis `idem:` key or any cache miss MUST fall through to PostgreSQL unique-key verification (pre-retry reconciliation) before dispatch — the TTL is cleanup, not a retention guarantee (see `05 §PostgreSQL Time-Partitioning & Redis Memory Bounds`).
- **Declarative `compensate` Handler in `CapabilityDescriptor`:** Mutating capabilities that create external resources declare an optional idempotent `compensate(input, output)` handler invoked automatically during Temporal Saga rollbacks.

### Human-Readable Tool Progress Templates (`statusMessage`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 23: Streaming and Latency Perception) -->

- **Declarative `statusMessage` Formatter:** Every `CapabilityDescriptor` defines a deterministic `statusMessage(sanitizedInput)` template (e.g., `"Inspecting Kubernetes pods for component:default/payments-api..."`).
- **Pre-Execution Progress Emission:** Immediately prior to invoking the underlying capability adapter, the Temporal Activity emits a `tool_status` event to the run's Redis Stream so users see plain-English progress badges rather than raw internal tool identifiers.

### Zero-Trust MCP & Skill Supply Chain: Digest Pinning, Anti-Rug-Pull Verification & Pod Isolation
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 27: Supply-Chain Risk in Third-Party Skills) -->

Third-party skills and Model Context Protocol (MCP) servers introduce "semantic supply-chain" attacks (tool-description poisoning and post-approval schema rug-pulls) that traditional dependency scanners miss. `CapabilityGateway` enforces five deterministic controls:

1. **Internal Registry Mirroring & Immutable Pinning (Zero `npx -y @latest`):**
   - Runtime execution of unpinned packages (`npx -y ...@latest`, `uvx`, or mutable `:latest` container tags) is strictly prohibited. All approved community skills and MCP servers are mirrored to internal Git / OCI registries and pinned by **immutable Git commit SHA** or **OCI `sha256:` image digest**.
2. **Runtime SHA-256 Anti-Rug-Pull Digest Check:**
   - Every approved skill and MCP server entity in Backstage carries a signed content/schema digest (`agent.backstage.io/skill-digest`).
   - At hydration time (`activate_skill` or MCP `tools/list` discovery), `CapabilityGateway` hashes the loaded Markdown and JSON tool/parameter schemas and verifies an exact match against the pinned digest—failing closed (`SECURITY_DIGEST_MISMATCH`) and alerting `AuditLogSink` on any drift.
3. **Isolated Rootless MCP Pods with Token Broker Egress:**
   - External/third-party MCP servers run as isolated, rootless Kubernetes pods (never inside the Backstage backend process) with `NetworkPolicy` egress restricted solely to their designated upstream API (e.g., `api.linear.app`) and authentication injected via the **Token Broker** rather than static container environment variables.
4. **Deterministic Skill Capability Manifest Enforcement:**
   - Every skill and MCP server declares `allowedTools`, `allowedDomains`, and `maxRiskTier` in its manifest. `CapabilityGateway` enforces this envelope deterministically at tool dispatch time so a compromised skill cannot invoke undeclared capabilities.

### `SHARED_CHANNEL` Capability Narrowing & Private HITL Routing
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 29: Multi-Party and Group Chat Etiquette) -->

- **Per-Turn Intersection Enforcement:** In `SHARED_CHANNEL` sessions, `CapabilityGateway` intersects the **current turn speaker's** Backstage RBAC and OBO token permissions with a tightened channel tool profile (permitting read-only diagnostics and draft PRs while blocking direct destructive mutations in public threads).
- **Private HITL Approval Escalation:** Any `WRITE_HIGH` action initiated from a `SHARED_CHANNEL` routes its `dryRun` diff and approval card privately to the Backstage UI / authorized `spec.owner` reviewers rather than exposing sensitive diffs or approval controls in a shared channel.

### Shared-Channel Core Governance (normative, `3.6.PL-03`, `3.6.PL-05`, `SD-07`, `SD-13`, `RFC-201`, `RFC-400`)

> **Normative — enforced once in the core `communication` runtime, never in drivers (Open WebUI Channels review, Findings #1–#10; no new ADR/RFC, no renumbering):** External chat drivers (`Slack`, `Microsoft Teams`, `Google Chat`, `Webex`, `Discord`, `Mattermost`, `Rocket.Chat`, `Telegram`, `Email`, `PagerDuty`, `Opsgenie`) are thin, stateless transport adapters — vendor webhook verification, payload normalization, one outbound post/update call. The four-check audience gate, safe-status-stub fallback, split read capabilities, signed approval-card binding, and durable ingress below are implemented once in the core backend Node plugin (`communication` category runtime + Backstage Control Plane `06` + Temporal layer `02`), before any `postMessage` / `replyInThread` / `updateMessage` / `notifyUser` / `sendApprovalRequest` reaches a driver. Where this section conflicts with the per-provider intent lists in `04 §`communication` & `cd` Category Capability Contracts`, this section governs enforcement semantics; those lists remain the provider/risk-tier catalog (`SD-07`, `OOS-14` — contracts + extension points, no bundled vendor drivers).

* **No credential carryover — per-turn speaker identity & fresh OBO:** Resolve the **current speaker** on every turn and mint fresh, turn-scoped OBO/tool credentials (`RFC-201`, `ADR-015`). The thread creator's OBO token is never carried into another participant's follow-up turn; `CapabilityGateway` evaluates the executing (current) principal's live permissions per invocation. This extends zero author-privilege inheritance (`04 §Four-Way Binding Enforcement`) to the multi-speaker case.
* **Four-check audience-equivalence gate (before any shared-channel `postMessage` / `replyInThread` / `updateMessage`):** All four must pass, enforced server-side in core: (1) **Source read** — current speaker authorized to read the underlying source/log/artifact (`RFC-201`); (2) **Invocation** — `Speaker Permissions ∩ Channel Capability Profile` permits invoking the agent/tool (`RFC-400`); (3) **Destination write** — agent/speaker permitted to post to `(adapterId, channelId, threadId)`; (4) **Audience equivalence** — every current member of the destination, including external guests, synced groups, and broad-room readers, is eligible to view the output's classification and cited sources (`ADR-008`).
* **Safe status stub + private handoff (`3.6.PL-05`):** Re-verify audience equivalence at **publication time**, catching mid-run guest joins or channel visibility changes. If it fails, post only a **non-leaking status stub** in the shared thread (no restricted titles, snippets, or existence leaks) and route the sensitive result via **`notifyUser` (ephemeral/DM)** or an **authenticated Backstage deep-link** that re-verifies RBAC/ACLs on open — seeing a shared thread never grants access to the linked Backstage run or attachments. `notifyUser` push/webhook previews are separate disclosure destinations: restricted snippets are stripped from previews. Audit/UI must state clearly that once content is delivered to an external chat vendor (`Slack`/`Teams`), recall cannot be guaranteed. Never embed sensitive diffs, secrets, or broad tool outputs into public/shared channel cards — safe summaries + authenticated Backstage handoff only.
* **Split read capabilities & bounded, re-authorized citations (`SD-07`):** `comms.listChannels`, `comms.searchMessages`, and `comms.readThread` are distinct, resource-scoped capabilities — never one ambient read tool. Retrieval enforces time-range, result-count, and context-budget limits; filters inaccessible channel IDs/titles/excerpts before returning tool output (disclosing truncated results or unavailable providers); and requires `(channelId, threadId, messageId, timestamp)` citations that re-check ACLs when opened.
* **Discussion is not decision; no silent knowledge promotion:** Channel messages are untrusted data (prompt-injection defense — `<untrusted_source>` framing, `03`/`05`). Models must distinguish informal thread discussion from approved decisions by linking authoritative PRs/tickets/approvals, and chat summaries must never be silently promoted into Mem0 or TechDocs — promotion requires an explicit, governed promotion workflow (`05 §Three-Stage Organizational Knowledge Promotion Pipeline`, `DF-23` seam; `3.5.PL-07/08` write-gates).
* **Apps & bot-to-bot loop prevention:** Adding an external app/bot to a room requires explicit admin installation, least-privilege scopes (prefer mention-only over full channel history), and disclosure of history exposure. The core ingress normalizer tags `actorType` and ignores bot/webhook messages by default, with explicit hop/depth limits, preventing bot-to-bot feedback loops.
* **Signed, version-bound approval cards (`sendApprovalRequest`, `SD-13`, `3.6.PL-03`):** Every card callback binds to `(tenantId, runId, checkpointId, expectedRevision, messageRef, expiresAt)`. Vendor webhook signatures are transport integrity only: on callback, resolve the clicking vendor user to a platform principal, re-check live approval policy (`SD-13`) and **separation of duties** (`approverPrincipalId !== requesterPrincipalId`, blocking self-approval), and atomically settle the approval state machine (`pending → approved | rejected`). Resolved/expired/superseded states sync across active cards via `updateMessage`; duplicate or stale callbacks are rejected server-side regardless of UI state.
* **Durable ingress & honest unknown outcomes:** Persist accepted ingress commands/callbacks with a `(tenantId, adapterId, eventId)` deduplication key **before** the HTTP 200 ACK, so retries/restarts never drop or duplicate Temporal signals (extending the existing `AgentWebhookExtensionPoint` `deliveryId` dedupe). Distinguish best-effort UI progress updates from durable workflow notifications/approvals (outbox + bounded retries) and surface explicit `delivery_unknown` / reconciliation states on timeout rather than reporting false success.

### Structured Tool Outcome Envelopes, Predicate Verifiers & Catalog Reality Checks
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 31: Sycophancy and Hallucinated Completion) -->

To prevent the reasoning loop from misinterpreting empty CLI outputs, `202 Accepted` async receipts, or flawed user premises as completed actions, `CapabilityGateway` enforces three verification invariants:

1. **Canonical Tool Outcome Envelope:**
   - Capabilities never return raw empty strings (`""`) or ambiguous status codes. Every `CapabilityGateway` response is wrapped in a structured envelope:
     `{ status: 'VERIFIED' | 'PENDING_VERIFICATION' | 'PARTIAL' | 'WARNING_EMPTY_OUTPUT' | 'FAILED', data, evidence, warnings, rawOutputLength }`.
   - Zero-byte file/CLI outputs where content was expected are flagged `WARNING_EMPTY_OUTPUT` automatically.
2. **Declarative Predicate Verifiers (`verifyPostCondition`):**
   - Mutating `CapabilityDescriptor` definitions declare a deterministic `verifyPostCondition(input, mutationOutput)` predicate (e.g., querying `CatalogApi.getEntityByRef`, verifying non-empty file size via `git ls-files`, or checking Kubernetes rollout status) executed after the mutation fires.
3. **Pre-Flight Catalog & Infrastructure Reality Checks:**
   - Before planning mutations on a target `catalogEntityRef`, run a deterministic pre-flight check against the Backstage Software Catalog and live health metadata. Contradictions (e.g., `spec.lifecycle === 'deprecated'`, missing deployment annotations, or region mismatches) are injected as high-priority `[SYSTEM FACT CONFLICT]` observations so the model challenges flawed user assumptions upfront instead of agreeing sycophantically.

### Post-Pause Credential Re-Minting & Pre-Condition Re-Verification
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 36: Resuming Paused Workflows Across Days) -->

- **Fresh `oboGrantRef` Resolution on Wake-Up:** Short-lived OBO tokens (`<= 5 min` TTL) are never cached across multi-hour pauses. Upon receiving a human approval or resume signal, the control plane mints a fresh `oboGrantRef` and passes only that opaque handle into Temporal so `CapabilityGateway` resolves valid credentials from the Token Broker at execution time.
- **Deterministic Pre-Condition Re-Check:** Capabilities paused across a multi-minute/multi-day HITL gate re-verify target resource ETags, commit SHAs, and catalog `lifecycle` status immediately before mutating external systems.

### Local Companion Capabilities & Two-Sided Zero-Trust Workstation Consent
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 38: Local vs. Cloud Capability Routing) -->

> **Permanently out of scope (`OOS-07`):** The following workstation companion capability design is retained only as historical exploration. It creates no launch or post-launch requirement; [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10) prohibits workstation companion daemons, `local-node:*` queues, and workstation-scoped capabilities. Workstation-local tasks are served by local IDE coding agents, not remote IDP workflows.

When a developer's Local Companion CLI is online (and enabled by tenant compliance policy), `CapabilityGateway` dynamically exposes workstation-scoped capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`) under two-sided zero-trust controls:

1. **Dynamic Presence-Aware Registration:** Omit local workstation tools from the active tool map whenever the user's `local-node` queue has zero active pollers, automatically falling back to cloud GitHub/CI/Kubernetes equivalents.
2. **Client-Side Hardcoded Allowlist & Terminal Consent:** The Local Companion CLI enforces its own local allowlist of safe read-only workspace commands and prompts the engineer directly in their local terminal/OS dialog before executing any local write or shell command—preventing a compromised cloud prompt from silently mutating a developer's laptop.
3. **Workstation Git-Root Jail & DLP Scrubbing:** Confine all local file reads strictly to the active repository root (`process.cwd()`), blocking access to `~/.ssh`, `~/.aws`, and browser cookie stores, and scrub all returned diffs/logs through the DLP secret redactor before transmitting back to Temporal.

### Subprocess & Sandbox Resource Quotas, Zombie Reaping & Streaming Ring Buffers
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 39: Runaway Processes and Resource Leaks) -->

> **Partially out of scope (`OOS-09`):** The cgroup quota, zombie-reaping, and ring-buffer discipline below remains valid for server-side shell/repository sandbox workloads (SD-11 resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): these run in delegated hardened containers or organization-approved isolated CI/execution runners, not a platform-managed microVM tier — `OOS-11`). The headless-browser workload references are historical only under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10): no browser workloads run in any queue.

To prevent runaway `git clone` operations, hung headless browsers, or verbose test logs from causing `OOMKilled` pod evictions over months of continuous uptime:

1. **Ephemeral Sandbox Cgroup & Kubernetes Job Ceilings:**
   - Execute all shell, repository, and browser workloads inside single-use Kubernetes Jobs or rootless sandbox containers enforcing hard cgroup quotas: `memory: 1Gi`, `cpu: 1000m`, `ephemeral-storage: 2Gi`, `pidsLimit: 128`, `activeDeadlineSeconds: 300`, and `ttlSecondsAfterFinished: 60`.
2. **PID-1 Zombie Reaping & Process-Group Termination:**
   - Run sandbox and worker containers under **`tini`** (`--init`) as PID 1 to reap orphaned zombie processes.
   - Spawn child subprocesses in detached process groups (`detached: true`) and terminate the entire group via `process.kill(-child.pid, 'SIGKILL')` on timeout or `cancellationSignal` so grandchild processes never leak.
3. **Fixed-Size Streaming Ring Buffers (Zero Unbounded Buffering):**
   - Never call `execSync` or accumulate unbounded `stdout`/`stderr` buffers in V8 heap memory. Pipe subprocess streams through a fixed-size ring buffer (retaining `16 KB` head + `32 KB` tail) and immediately kill the process group if total emitted output exceeds a hard ceiling (`10 MB`).

### HTTP Captive-Portal / Corporate-Proxy Guard & Local Companion Reachability Probe
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 40: Network Offline and Captive Portal Handling) -->

> **Partially out of scope (`OOS-07`):** The pre-parse `Content-Type` / interstitial sniffing guard below remains valid for server-side HTTP capabilities. The Local Companion pre-poll probe is historical only under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10): no companion CLI or `local-node:*` queue exists.

To prevent corporate VPN drops, Zscaler/Netskope TLS interstitials, and captive portals from being misclassified as permanent JSON parsing errors or burning retry budgets:

- **Pre-Parse `Content-Type` & Interstitial Sniffing (`CapabilityGateway`):** Before calling `JSON.parse()` on any `HttpIntent` response—even HTTP `200 OK`—inspect `Content-Type` and sniff leading response bytes. If an API endpoint unexpectedly returns `text/html` containing a captive portal, Cloudflare interstitial, or corporate proxy block page, raise a retryable `ConnectivityDegradedError` (or `AuthenticationRequiredError` for interactive SSO login walls) rather than a terminal `SyntaxError`.
- **Local Companion Pre-Poll Network & VPN Probe:** Before polling `local-node:${tenantId}:${userEntityRef}`, the Local Companion CLI executes a lightweight corporate-VPN / control-plane reachability probe. If offline or trapped behind a captive portal, it suspends polling locally so Temporal never dispatches tasks into a black hole.

### Pre-Flight FinOps Cost Estimation & Cloud Spend HITL Gates
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 41: Financial Spend Caps and Runaway Loops) -->

- **Deterministic Infrastructure Cost Estimation:** Any capability or Scaffolder template that provisions cloud resources (Terraform, AWS, GCP, Kubernetes) must execute a pre-flight cost estimator (e.g., Infracost on Terraform plans or SKU lookup tables) during its `dryRun` phase.
- **Automated Spend-Threshold Escalation:**
  - Projected delta `>= $50/month` (or any GPU / high-IOPS resource): Automatically promotes the capability to Tier 3 `WRITE_HIGH` HITL approval, displaying the projected monthly USD delta on the approval card.
  - **Tainted-Run Override:** If `tainted === true`, *any* cloud-provisioning mutation—regardless of dollar estimate—escalates to Tier 3 human approval.

### Official-API Enforcement, ToS Domain Allowlists & Human-Paced Browser Guardrails
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 42: Third-Party Terms of Service and Bot Bans) -->

> **Partially out of scope (`OOS-09`):** The official-API-first principle, the ban on credential stuffing / automated SSO-MFA form fills, and the official `[Bot]` messaging identity rules below remain valid. The browser-specific guardrails (browser navigation allowlists, pacing decorators, per-run navigation budgets) are historical only under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10): with no browser capability surface they have no object to govern.

To prevent corporate Okta/Entra ID account lockouts, SaaS tenant API revocations, and Terms-of-Service violations, `CapabilityGateway` enforces strict transport and pacing policies:

1. **Hard "Official API / MCP Only" Browser Exclusion:**
   - Browser automation capabilities (`@playwright/mcp`, Stagehand) deterministically reject navigation to domains that expose official APIs or MCP servers (e.g., `github.com`, `gitlab.com`, `atlassian.net`, `slack.com`, `linear.app`, `://amazon.com`, `datadoghq.com`), returning a structured redirect instructing the model to invoke the typed API/MCP capability instead.
2. **Catalog-Backed ToS & UI-Automation Allowlist:**
   - Maintain an explicit registry of internal or partner web portals approved for UI automation (legacy portals lacking REST APIs) tagged with `maxActionsPerMinute` and `requiresHumanLogin`. Navigation to unapproved or ToS-restricted public websites (social networks, financial portals) is blocked deterministically.
3. **Human-Pacing Decorator & Per-Run Navigation Budget:**
   - Every browser `navigate`, `click`, and `type` step executes inside a pacing decorator injecting randomized inter-action delays (`800ms–2,500ms` jitter) and realistic typing cadences (`40–90ms/char`), capped at a strict **20 page navigations per workflow run** to prevent corporate NAT IP blacklisting.
4. **Zero Credential Stuffing & Official `[Bot]` Messaging Identities:**
   - Never store human passwords or automate corporate SSO/MFA form fills; rely exclusively on human-only login pauses (Section 16).
   - Route outbound PR comments, Jira updates, and Slack status messages through official **Backstage GitHub Apps / Slack Apps / Service Bot identities** badged as `[Bot]` with explicit triggering-user attribution (`Triggered by user:default/alice`) rather than impersonating personal OAuth sessions.

### Dual-Identity Attribution, External Recipient Draft-Only Downgrade & Templated Comms
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 43: Liability and Impersonation Boundaries) -->

To prevent agents from silently impersonating human engineers internally or binding the organization externally, `CapabilityGateway` enforces strict attribution and egress boundaries on all communication tools:

1. **Dual-Identity Attribution ("Bot Actor + Human Principal"):**
   - **Platform App Identities First:** Execute GitHub PR comments, Slack posts, and Jira updates using official **Backstage App / `[bot]` identities** while validating RBAC against the triggering human's `userEntityRef` and deterministically appending an egress middleware footer:
     `Automated via Backstage Agent • Requested by <userEntityRef> • Run <runId>`
   - **Personal OBO Token Fallback:** When a downstream API requires a personal OBO credential, `CapabilityGateway`'s egress wrapper deterministically prepends/appends an `[AI-Assisted]` disclosure banner—never relying on LLM prompt adherence.
2. **External Recipient Domain Boundary (`SEND` -> `CREATE_DRAFT` Auto-Downgrade):**
   - Validate all recipients against the tenant's verified internal corporate domain allowlist.
   - **Zero Autonomous External Sending:** Any communication targeting an external domain (vendors, customers, public mailing lists) automatically downgrades from `SEND` to **`CREATE_DRAFT`** (creating a draft in the user's mail/ticketing client) and suspends at a Tier 3 human HITL gate.
3. **Version-Controlled Templates Over Free-Form Outbound Prose:**
   - Standardized external or broadcast communications (incident updates, deprecation notices, vendor support tickets) prohibit free-form prose generation; the model populates validated variables via `generateObject` into a version-controlled Markdown/Handlebars template containing approved legal and compliance disclaimers.

### Zero-Trust Media & Document Quarantine Pipeline
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 44: Malicious File & Media Payloads) -->

Binary attachments (PDFs, architecture screenshots, spreadsheets, `.zip`/`.tar.gz` log dumps) carry both binary parser-exploit risks (XXE, zip bombs, `libpoppler`/`ImageMagick` CVEs) and multimodal prompt-injection risks (white-on-white PDF text, EXIF metadata, LSB steganography, spreadsheet formulas). All file/media ingestion executes through a hardened quarantine pipeline:

1. **Magic-Byte Validation & Zip-Bomb Guards:**
   - Validate file headers via magic-byte MIME inspection (never trusting file extensions), enforce a hard `25 MB` compressed upload cap, and abort archive extraction immediately if uncompressed expansion exceeds `100 MB` or a `10:1` expansion ratio.
2. **`--network none` Sandboxed Parsing (`sandbox-execution-queue`):**
   - Execute all PDF (`pdfplumber`/`poppler`), OCR, spreadsheet, and audio parsing inside single-use, rootless containers with `--network none`, `--read-only` root filesystem, and strict CPU/memory cgroups—destroying the container immediately after extraction.
3. **Image Re-Encoding & Hidden-Text / Formula Neutralization:**
   - **Images:** Reject raw SVGs (or rasterize inside the `--network none` sandbox) to eliminate XXE/XSS vectors. Re-encode raster images (PNG/JPEG/WebP) into clean stripped PNGs (`max 1568px` longest edge), wiping all EXIF/XMP metadata and neutralizing steganographic payloads.
   - **PDFs & Spreadsheets:** Extract only visible, standard-font text blocks (stripping zero-size/hidden text layers) and sanitize leading formula characters (`=`, `+`, `-`, `@`) in CSV/XLSX cells.
4. **DLP Redaction Before Model Ingestion:**
   - Run all extracted text through the pre-persistence DLP secret and PII/PHI scrubber before passing it to the reasoning runtime.

### Capability-Level Kill Switches & Token Broker Emergency Revocation
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 45: Out-of-Band Disaster Recovery ("Break Glass")) -->

- **Per-Capability & Safe-Mode Circuit Cutoff:** `CapabilityGateway` enforces `READ_ONLY_SAFE_MODE` and per-capability disable flags (`agent:killswitch:tool:${capabilityId}`) deterministically before dispatching any `HttpIntent` or `NativeAdapter`.
- **Token Broker Instant Credential Severing:** Expose an out-of-band **"Revoke Agent Credentials"** control on the Token Broker / Vault integration that immediately invalidates active OBO grants and suspends upstream app tokens at the egress proxy layer—cutting off all external GitHub, Kubernetes, and cloud mutations even if an orphaned sandbox container is still winding down.

### Backstage Catalog Graph Hydration (`get_entity_neighborhood`)
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 49: Backstage Catalog Graph & Entity-Context Grounding ("The IDP World Model")) -->

Rather than treating the Backstage Software Catalog as flat text blobs or relying on probabilistic vector search for service topology, the platform exposes a deterministic **Catalog Graph Hydration** capability (`get_entity_neighborhood(entityRef, depth = 2)`):

- **Typed Relation Traversal:** Traverses `System -> Component -> API -> Resource -> Group/User` edges (`ownedBy`, `dependsOn`, `dependencyOf`, `providesApi`, `consumesApi`, `partOf`) via `CatalogClient` into a compact, token-bounded ASCII/JSON dependency and blast-radius tree (capturing `kind`, `entityRef`, `spec.lifecycle`, `spec.owner`, and edge direction).
- **Per-Node RBAC Filtering & Hub Fan-Out Caps (normative, under `3.5.PL-06` Catalog direct APIs):**
  - Every bounded-depth graph/relation traversal (`get_entity_neighborhood`, `catalog:get-entity-relations`, `catalog:find-consumers-of-api`, `catalog:resolve-system-topology`) MUST verify Backstage `PermissionsService` (`catalog.entity.read` under `RFC-201`) on **both the origin entity and every traversed neighbor/edge** for the triggering `userEntityRef` / `(tenantId, principalId)`: if the origin entity is not readable, traversal returns a non-enumerating denial and no neighbor data; unauthorized neighbor nodes/edges are omitted entirely. Traversal enforces `RFC-201` / `RFC-400 §2.3` non-enumerating semantics (Anti-IDOR, `3.7.PL-06`) — unauthorized neighbors/edges MUST NOT leak existence, identity, or dependent counts of restricted entities (superseding any masked `[REDACTED_ENTITY]` placeholder that preserves counts).
  - Enforce hard traversal bounds (`depth <= 2`, max `25` nodes per hop with `+N additional dependents` summary) so high-fan-out hub resources (shared databases, message buses) never trigger prompt bloat. The `+N` summary counts only authorized neighbors.

### System-Level Blast-Radius Locks & Deployment Freeze Pre-Checks
<!-- Source: incoming/WRITING_AN_AGENT.md (Section 51: Multi-Agent & Cross-Team Workflow Coordination ("The Organizational Collision Problem")) -->

Single-entity or single-repository locks cannot prevent Team A's database schema migration from colliding with Team B's consumer service deployment. Before executing `WRITE_HIGH` mutations on a Backstage `Component` or `Resource`, `CapabilityGateway` enforces graph-aware collision controls:

1. **Deterministic Deployment Freeze & Active Incident Pre-Check:**
   - Query Backstage Catalog annotations (`backstage.io/change-freeze`, `://pagerduty.com`) and registered PagerDuty / CI-CD capability adapters to verify:
     - No active change-freeze window or in-progress CI/CD rollout is underway on the target entity or its parent `System`.
     - No active `SEV-1` / `SEV-2` PagerDuty incident blocks routine mutations (unless the run carries an explicit incident-remediation override linked to that incident ID and approved by an authorized responder).
2. **System-Level Blast-Radius Leases (Deadlock-Free Canonical Ordering):**
   - Resolve the target entity's parent `System` (`partOf`) and immediate `dependsOn` / `dependencyOf` neighbors via `get_entity_neighborhood`.
   - Sort all affected `entityRef` keys **lexicographically** before acquiring short-TTL Redis blast-radius leases (exclusive write lease on the mutated entity, shared dependency-lock on 1-hop neighbors), preventing cross-team race conditions and circular lock deadlocks.

### Compiling `CapabilityDescriptor` Schemas to Vercel AI SDK `tool()` Definitions
<!-- Source: incoming/TOOLS_VERCEL_AI_SDK.md (Section: The Standard tools Object) -->

- **Single Zod Schema Source of Truth:** Each `CapabilityDescriptor` defines its input contract once using **Zod** (with `.describe()` annotations on fields for LLM guidance). At turn assembly time, `CapabilityGateway` projects eligible capabilities into schema-only Vercel AI SDK `tool({ description, parameters })` descriptors for the LLM while retaining execution authority inside the Temporal Activity boundary.

### Server-Side Token Broker: Provider Adapter Contract & Supported-Auth Matrix
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section A: Provider and authorization design) -->

> **Governing decision (ADR-015 / RFC-201):** SD-08, CF-05, and `3.4.UR-03` are resolved — see the governing Token Broker custody decision at the top of this file. The historical `TokenBrokerProviderAdapter` below maps to the normative `CredentialExchangeAdapter` (`providerId`, `resolveServiceCredential`, `exchangeCode()`, `refreshToken()`), registered by each driver plugin via Backstage backend DI; core `TokenBroker` owns encrypted storage coordination, per-`(tenantId, principalId, providerId)` single-flight refresh locking, revocation, and `AuditLogSink` records, never vendor exchange logic. Day-one `user`-standing adapters: GitHub and Atlassian only.

Because OAuth and app-delegation semantics vary sharply across upstream providers, the Token Broker rejects a generic "one-size-fits-all OAuth" assumption in favor of an explicit **Provider Adapter Contract** and **Supported-Authentication Matrix**:

1. **Explicit Provider Adapter Contract (`TokenBrokerProviderAdapter`):**
   - Every integrated provider implements a typed adapter specifying:
     - `authModel`: `'github-app-user-to-server' | 'oauth2-pkce' | 'oidc-token-exchange' | 'enterprise-idp-broker'`
     - `supportsOfflineRefresh`: boolean (plus `singleUseRotatingRefresh`: boolean)
     - `permissionModel`: `'fine-grained-app-permissions' | 'oauth-scopes' | 'role-claims'`
     - `exchangeCode(code, pkceVerifier, redirectUri) -> EncryptedTokenBundle`
     - `refreshGrant(currentBundle) -> EncryptedTokenBundle`
     - `revokeGrant(currentBundle) -> void`
     - `validateNarrowedPermissions(grantedBundle, requiredCapabilities) -> AuthCheckResult`
2. **Supported-Authentication Matrix (GitHub Reference Standard):**
   - **Preferred — GitHub App User-to-Server Expiring Tokens (`ghu_*` / `ghr_*`):** Enforces fine-grained repository permissions intersected with the user's actual GitHub ACLs (`access_token` 8h TTL, `refresh_token` 6-month TTL).
   - **Single-Use Refresh Token Serialization:** Because rotating a GitHub App `ghr_*` refresh token returns a new `(ghu_*, ghr_*)` pair and immediately invalidates the prior pair, the Token Broker serializes refresh operations per `(tenantId, userEntityRef, providerId)` via a distributed Redis mutex + transactional CAS update so concurrent worker activities never collide and invalidate active grants.
   - **Legacy OAuth Apps (`repo` scope):** Disallowed by default for write capabilities due to overly broad repository blast radius.
   - **Enterprise IdP Token Broker Delegation:** Where an enterprise IdP (e.g., Okta / Entra ID RFC 8693 Token Exchange) already brokers downstream SaaS tokens, the adapter delegates directly to the enterprise IdP rather than storing duplicate refresh tokens.
3. **Capability-Narrowed Consent:**
   - Each `CapabilityDescriptor` declares its minimum required provider permissions/scopes so user consent flows request only the narrowest permissions needed for enabled capabilities rather than blanket write scopes.

### Account-Pinned Reconnection Guard on Paused Runs
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section B: Connection and consent UX) -->

- **Preventing Silent Account Substitution on Reconnect:** Every Token Broker grant records the immutable upstream `providerAccountId` (e.g., GitHub numeric user ID) and `providerInstanceId`. When a paused workflow triggers a `reconnect_required` flow, the Token Broker verifies that the newly completed OAuth callback resolves to the **exact same `providerAccountId` and `providerInstanceId`**—rejecting accidental logins to secondary or personal accounts with `ACCOUNT_MISMATCH_ON_RECONNECT`.

### `CredentialStore` Interface & KMS Envelope-Encrypted Secret Isolation
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section C: Secure credential storage) -->

> **Governing decision (CF-05 resolved by ADR-015 / RFC-201 §2.9):** Core depends only on the pluggable `KeyProtectionProvider` port (`generateDataKey`, `decryptDataKey`) — zero vendor KMS SDKs in core. `CredentialStore` (user OAuth refresh tokens in PostgreSQL) is strictly separate from `ArtifactSink` checkpoint-payload encryption (`3.7.PL-13`, RFC-004 / ADR-008): separate tables, separate access controls (decrypt rights reserved for the broker custody workload), and separate AAD-bound contexts `(tenantId, principalId, providerId, kekId)` aligning with **DF-13**; the two may share the port, never keys, key purposes, or decrypt permissions. Payload AEAD associated data binds `(TenantRef, connectionId, principal, providerInstanceId, purpose, generation)` — never the KEK version, so re-wrapping replaces only the wrapped DEK (RFC-201 I12); the key provider binds its own KEK identifier into the wrapped-key envelope. Built-in `LocalNodeCryptoKeyProvider` is dev/test default, prod behind `allowLocalMasterKeyInProduction`; cloud KMS ships only as optional backend infra modules; every DEK unwrap emits secret-free `AuditLogSink` `token.dek.unwrapped`.

To prevent credential exposure through database reads, backups, or cross-tenant row manipulation, the Token Broker isolates secret material behind a dedicated `CredentialStore` port interface:

1. **Physical & Schema Separation (Metadata vs. Secret Ciphertext):**
   - **`agent_oauth_connections` (Non-Secret Metadata):** Stores `grantId`, `tenantId`, `userEntityRef`, `providerId`, `providerInstanceId`, `providerAccountId`, `grantedPermissions`, `status`, `expiresAt`, and `updatedAt`. Readable by Backstage UI status endpoints.
   - **`agent_oauth_secret_payloads` (Encrypted Token Blobs):** Stores AES-256-GCM ciphertext (`encryptedAccessToken`, `encryptedRefreshToken`), IV/authTag, KMS-wrapped Data Encryption Key (`wrappedDek`), and `kmsKeyVersion`. Accessible **exclusively** by the Token Broker service role.
2. **KMS Envelope Encryption with AEAD Associated Data (AAD) Binding:**
   - Encrypt token payloads with per-record random Data Encryption Keys (DEKs) wrapped by an enterprise KMS Customer Managed Key (CMK), binding `(tenantId, grantId, userEntityRef, providerInstanceId, kmsKeyVersion)` as **AEAD Associated Data** so ciphertext cannot be transplanted across user or tenant rows.
   - Support non-disruptive CMK rotation via background DEK re-wrapping without forcing users to re-authenticate.
3. **Strict Zero-Leakage Invariant:**
   - Raw access tokens, refresh tokens, client secrets, and authorization codes must never appear in `LoggerService` metadata, `AuditLogSink` events, thrown error messages/stack traces, OTel/Langfuse spans, query-string URLs, or Temporal workflow/activity histories.

### Distributed Token Refresh Coordination & Non-Atomic Rotation Recovery
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section D: Token acquisition and refresh) -->

To prevent refresh-token replay collisions across horizontally scaled pods and handle provider outages cleanly, the Token Broker enforces four acquisition and refresh invariants:

1. **Usable-Lifetime Caching & Clock-Skew Proactive Refresh:**
   - Reuse cached access tokens (`ghu_*`) for their usable lifetime and trigger proactive refresh whenever `now >= expiresAt - clockSkewBuffer` (default `5 minutes` skew buffer) so requests never fail mid-flight at token boundary transitions.
2. **Cross-Instance Distributed Lock + Double-Checked Read:**
   - Serialize token refreshes across all pods using a short-TTL Redis distributed lock keyed by `tenant:${tenantId}:token-refresh:${grantId}` (with a process-local single-flight promise coalescer on top).
   - Immediately upon acquiring the Redis lock, **re-read `CredentialStore` from PostgreSQL**; if another pod already rotated the grant while waiting for the lock, return the newly persisted token without hitting the upstream provider.
   - **Deploy Anywhere Finding #3 — PostgreSQL-linearizable refresh (additive refinement; preserves `ADR-015`, `BD-05`, `3.4.PL-07`, `ADR-014`):** PostgreSQL row-level locking (`SELECT ... FOR UPDATE` on `CredentialStore` grant row) + monotonic `refreshGeneration` CAS is the authoritative linearizable lock; the Redis lock/singleflight is strictly an optional fast-path optimization in front of PostgreSQL, never the sole serialization authority. Best-effort `coreServices.cache` MUST NOT be used for linearizable locks or durable operation ledgers. **Cross-replica credential generation fence (normative, additive):** rotation/revocation MUST advance the connector-wide fence generation in PostgreSQL with durable retry on fence-publication failure; replicas refuse to mint from a stale fence generation immediately (local refusal), while confirmed upstream revocation remains a distinct later-verified outcome (`RFC-201` `CredentialStore.advanceCredentialGenerationFence`).
3. **Non-Atomic External Rotation & Crash Recovery:**
   - Because an external provider token rotation and a local database commit cannot be wrapped in a single atomic transaction, execute the `CredentialStore` write inside an uninterruptible critical section with immediate bounded DB retry.
   - If a pod crash or lost response causes a subsequent refresh attempt to fail with `invalid_grant` (indicating the single-use refresh token was already consumed upstream), transition the connection immediately to `reconnect_required` and raise a non-retryable `AuthenticationRequiredError` rather than retrying.
4. **Transient vs. Terminal Refresh Failure Classification:**
   - **Transient (`429`, `5xx`, socket timeout):** Raise retryable `TransientProviderError` (honoring `Retry-After`) without mutating the stored grant state.
   - **Terminal (`invalid_grant`, revoked app authorization, downgraded scopes):** Persist the updated connection state (`expired`, `revoked`, or `insufficient_permission`) in `agent_oauth_connections` and raise non-retryable `AuthenticationRequiredError` to pause the workflow for user recovery.

### Narrow Capability-Scoped Broker Contract & Service-to-Service Boundary
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section E: Gateway authorization and use) -->

To prevent arbitrary plugins or compromised workers from requesting raw user tokens (`getUserToken`), the Token Broker exposes a narrow, intent-bound execution interface rather than a credential retrieval API:

1. **Intent-Bound Broker Contract (`executeWithGrant`):**
   - Callers submit a structured invocation context—never requesting a raw token string:
     `{ tenantId, userEntityRef, agentId, workflowId, runId, capabilityId, providerInstanceId, targetResource, requestIntent }`
   - **Pre-Resolution Policy Gate:** Before decrypting or refreshing any credential in `CredentialStore`, the broker verifies:
     1. The capability is registered and permitted by RBAC (`PermissionsService`) and active workflow policy (including Tier 3 HITL approval state for `WRITE_HIGH` actions).
     2. The target host/resource matches the capability's allowlist and the grant's `providerInstanceId`.
     3. The grant possesses the narrowed permissions required by `capabilityId`.
   - Only after policy passes does the broker resolve the credential in memory, inject the `Authorization` header at the egress boundary, dispatch the upstream call, and return the DLP-scrubbed response.
2. **Service-to-Service Authentication + Run Attestation:**
   - When the Token Broker runs as a standalone service separate from `CapabilityGateway`, enforce mutual TLS / Backstage `AuthService` service authentication **plus** a signed, single-use run-attestation token binding `(workflowId, runId, userEntityRef, capabilityId)` so service identity alone cannot be abused to request arbitrary user grants.

### Per-Invocation Standing Verification & Orthogonal Write Idempotency
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section F: Temporal and long-running behavior) -->

- **Just-In-Time Standing & RBAC Recheck:** `CapabilityGateway` verifies active Backstage `User` existence/status and `PermissionsService` authorization on every individual tool invocation inside the activity worker, ensuring offboarded users cannot execute queued steps even if a workflow was started prior to deactivation.
- **Broker vs. Idempotency Separation:** Credential resolution in the Token Broker is strictly stateless with respect to mutation deduplication; every `WRITE_LOW` / `WRITE_HIGH` capability adapter remains responsible for propagating `Idempotency-Key` and verifying resource ETags/commit SHAs on retry.

### Token Broker Provider Onboarding & Runbook Gate
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section G: Operations and assurance) -->

- **Mandatory Onboarding Package:** Every new `TokenBrokerProviderAdapter` must ship with documented authorization/refresh semantics, capability-narrowed permission mappings, an incident revocation/rotation runbook, and passing concurrency + secret-scrubbing test suites before registration in production.

### Token Broker Delegation Precedence & Authority-Model Boundaries
<!-- Source: incoming/TOOLS_TOKEN_BROKER.md (Section: Alternatives worth evaluating first) -->

Before persisting long-lived user refresh tokens inside the platform database, deployments evaluate three explicit credential-delegation modes in priority order:

1. **Mode 1 — Existing Enterprise Token / Secret Broker (Preferred):**
   - Delegate credential exchange and header injection to a customer-approved enterprise broker (e.g., Okta/Entra ID RFC 8693 Token Exchange, HashiCorp Vault, or corporate egress proxy), eliminating platform custody of user refresh tokens.
2. **Mode 2 — Foreground-Only Short-Lived User Credentials (Zero Refresh-Token Custody):**
   - Accept short-lived user OBO access tokens bound to active interactive sessions without storing refresh tokens. If a long-running or multi-day Temporal workflow wakes after token expiry, it transitions cleanly to `AWAITING_REAUTH` and prompts the user to reconnect.
3. **Mode 3 — Explicitly Policy-Authorized Service Identities (Non-Substitutable):**
   - Shared service principals or GitHub App installation tokens may be used **only** for capabilities explicitly declaring `authAuthority: 'service-principal'` (e.g., background catalog hygiene or read-only metadata syncs) where `PermissionsService` RBAC explicitly authorizes the caller for that service-backed action.
   - **Strict Anti-Substitution Rule:** `CapabilityGateway` must **never** silently fall back to a service identity when a user's personal OBO grant is expired, revoked, or lacks repository permissions.

### Trusted Run-Record Binding Against Reference Substitution
<!-- Source: incoming/TOOLS_TEMPORAL_PAYLOAD_CODEC.md (Section: Illustrative activity) -->

- **Anti-Substitution Verification:** Passing `{ runId, principal, standingRef }` into a capability activity is a reference, not proof of authorization. Before resolving any credential, `CapabilityGateway` loads the authoritative `RunStore` record for `runId` and verifies that `principal` owns that run and is bound to `standingRef`, preventing an activity input tamper from substituting another user's connection.

### Immutable Capability Catalog, Driver Binding Registry & Gateway Mediation (Option B/C -> D)
<!-- Source: incoming/TOOLS_REGISTRY.md (Sections: Executive recommendation, What the registry should own, Fit with B/C and the possible D deployment, Assessment of the initial InMemoryToolRegistry, Lifecycle and governance requirements, Minimum acceptance tests) -->

The prototype `InMemoryToolRegistry` (which stored and returned callable `tool.invoke` objects) is retired because exposing executable closures lets callers bypass central policy enforcement. Instead, capability management is split into two boot-compiled registries mediated exclusively by a single **Capability Gateway**:

1. **Two-Part Registry Separation:**
   - **Capability Catalog (Declarative, Deep-Frozen Read Model):** Immutable `CapabilityDescriptor` metadata defining stable `capabilityId`s, runtime Zod schemas, layer/category, effect (`read` | `write` | `destructive`), sync/async execution mode, argument provenance, data classification, idempotency contract, required permissions/standing, and policy tags.
   - **Driver Binding Registry (Private Implementation Map):** Boot-time mapping from provider/driver IDs to reviewed driver implementations. Kept strictly private to the gateway—never exposed via lookup APIs, never serialized into Temporal payloads, and holding zero resolved credentials.
2. **Six-Stage Capability Lifecycle:**
   1. **Collect:** Backstage backend modules register descriptors and driver bindings via explicit extension points during module initialization, separating code registration from tenant/customer provider instance configuration.
   2. **Validate & Compile:** Fail startup immediately on malformed descriptors, undeclared namespaces, duplicate `capabilityId`s (`ConflictError`—never silent overwrite), incompatible schemas, unresolved mandatory requirements, or unsafe policy combinations.
   3. **Publish Immutable Version:** Compute a canonical `catalogDigest` (SHA-256) and deep-freeze the compiled snapshot before exposing HTTP routes or starting Temporal workers.
   4. **Discover (Principal & Agent Filtered):** Compute capability availability dynamically for `(tenantId, principal, agentId)`—never exposing unfiltered global lists as permission to invoke. Return metadata paired with a determinate availability status: `available` | `unbound` | `not_served` | `disabled` | `degraded` | `connect_account` | `not_permitted`.
   5. **Invoke (Single Gateway Pipeline):** Every execution routes through `CapabilityGateway.invoke(...)`, re-evaluating RBAC, user standing, target scope, HITL approval, and Redis kill switches at call time before resolving credentials by reference.
   6. **Observe & Upgrade:** Report `catalogDigest` across all API and worker replicas and alert on version skew rather than mixing incompatible mappings and executors.
3. **Transport-Neutral Option D Seam:**
   - Hide catalog reads behind `CapabilityCatalogReader` and invocations behind `CapabilityGatewayClient`. Under Option B/C, both run in-process across Backstage and Temporal workers; if Option D (standalone out-of-process gateway) is adopted later, only the client transport changes while `capabilityId`s and workflow definitions remain unchanged.

### Hybrid Auth Matrix & Two-Layer Provider-Agnostic Authorization (Backstage / OPA / OpenFGA)
<!-- Source: incoming/TOOLS_PERMISSIONS_RBAC.md (Sections: Service-Account Tokens, The Verdict: A Hybrid Strategy for AI Agents, Why the Tool Registry is the Wrong Enforcement Layer, The Recommended Architecture: Layered Access Control, Handling Layer 2 Without OPA, Other Authorization Systems Used with Backstage) -->

> **Governing decision (ADR-007 / RFC-400):** SD-13 and CF-13 are resolved. Central platform policy via native `PermissionsService` + `app-config` rules is the launch authority; OPA / OpenFGA / Cedar plug into the async `PolicyEvaluator` seam post-launch without gateway rewrites. The two-layer PEP split (ingress + pre-execution guardrail) is preserved as the enforcement model.

The capability layer separates **static policy metadata** (owned by `CapabilityCatalog`) from **active policy enforcement** (executed at Ingress and Pre-Execution Guardrail boundaries) while remaining completely agnostic to the customer's downstream policy engine (native Backstage RBAC, OPA Rego, OpenFGA ReBAC, Entra ID, or Okta):

1. **Hybrid Auth Strategy by Integration & Effect Type:**
   - **User-Delegated OBO / OAuth Flow:** Mandatory for user-attributed writes and private reads (e.g., Jira issue creation/assignment, GitHub PR creation/merges, PagerDuty incident ack/resolve/override, private Slack DMs) so downstream audit trails record the real human principal and enforce user-level ACLs.
   - **Policy-Authorized Service-Account Flow:** Permitted for read-only infrastructure telemetry (Datadog/Splunk metrics and logs), on-call schedule lookups, and background automated summaries—strictly gated by `PermissionsService` RBAC and explicitly declared `authAuthority: 'service-principal'` on the `CapabilityDescriptor`.
2. **Two-Layer Policy Enforcement Points (PEP):**
   - **Layer 1 — Ingress Access Control:** Evaluates `agent.workflow.execute` via `PermissionsService` at the Backstage API / event ingress boundary before starting a workflow.
   - **Layer 2 — Pre-Execution Guardrail (`CapabilityGateway`):** Immediately before invoking any driver, passes the caller's `BackstageCredentials` and structured capability/runtime attributes (`capabilityId`, `driver`, `riskTier`, `effect`, `targetEntityRef`, `environment`, `sanitizedPolicyArgs`) to `PermissionsService.authorize(...)`.
3. **Engine-Agnostic Policy Integration (OPA, OpenFGA, Entra ID, Okta):**
   - Plugin code never imports OPA or OpenFGA clients directly; it emits standard `@backstage/plugin-permission-common` definitions (`agentWorkflowExecutePermission`, `agentToolExecutePermission`). Customer deployments plug in native TypeScript `PermissionPolicy`, the Backstage OPA Permissions Wrapper (Rego), OpenFGA adapters, or Entra ID/Okta Catalog `Group` ingestion without modifying plugin code.

### Canonical Capability Category Taxonomy & `approval` Category Contract
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Mapping Koine to Crew Suite, Approval) -->

To prevent capability namespace drift across legacy Koine prototypes and Crew Suite packages, `CapabilityCatalog` enforces the canonical 30-category taxonomy (**CF-10 resolved**) defined in `docs/incoming/TOOLS_CATEGORIES.md`, beginning with the **`approval`** capability family. Use the category IDs below; `scm`, `incidents`, and `scorecards` are the standardized IDs for their domains. The prior category labels `vcs`, `incident-management`, and `quality-scorecards` are historical only, not runtime aliases. Adjacent work/governance domains are cleanly separated: `ticketing` covers engineering work items, `customer-ops` covers external support/CRM, `incidents` covers live paging/incident response, `approval` covers external approval gates, and `change-management` covers ITIL change records, freeze windows, CMDB impact, and compliance evidence:

> **Governing decision (CF-10 + SD-07 resolved):** The canonical 30-category taxonomy contract is resolved and preserves `CD-16` standardized IDs. External connectors in `change-management`, `approval`, `identity`, or `finops` act strictly as capability adapters invoked through `CapabilityGateway` ([RFC-400](../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)) — never as the platform Policy Enforcement Point (PEP) or authoritative audit store. Runtime PEP evaluation (`CapabilityGateway` + `PolicyEvaluator` per [ADR-007](../adr/ADR-007-capability-governance-and-approval-authority.md) / `RFC-400`) and tamper-evident WORM audit logging (`AuditLogSink` per [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)) remain platform-core primitives. **SD-07 resolved (zero bundled vendor drivers; §9 `OOS-14`):** the Platform repository implements and bundles zero concrete vendor capability drivers per category at V1 launch — concrete vendor drivers live in a separate drivers repository, and per-category integration test drivers live in the separate `foundry` testing repository (implemented against the Platform's published category/intent TypeScript contracts). The Platform repository owns strictly: (a) the typed contracts and intents for the canonical 30 categories (`CF-10`, `CD-16`), (b) the Backstage backend plugin extension points (`CapabilityGateway` / `CapabilityDescriptor` per `RFC-400`, `CredentialExchangeAdapter` per `ADR-015`, `RedactionRuleManifest` per `RFC-004`), and (c) synthetic/in-memory fake drivers + the `3.7.PL-15` driver contract test suite for deterministic CI replay and fault-injection testing (`RFC-002`, `3.7.PL-16`).

1. **Canonical 30-Category Capability Taxonomy:**
   - Standardize all `CapabilityDescriptor.category` values across the platform to the canonical 30 categories (alphabetical, per `docs/incoming/TOOLS_CATEGORIES.md`). Recognize only explicitly documented spelling aliases (currently `featureflags` for `feature-flags`); the former `vcs`, `incident-management`, and `quality-scorecards` labels are not category aliases:
     - `ai-engineering` (Langfuse, LangSmith, Braintrust, Promptfoo, LiteLLM, Portkey)
     - `api-management` (Kong, Apigee, AWS API Gateway, Postman, SwaggerHub, Gravitee, Tyk)
     - `approval` (ServiceNow Change Management, Jira Service Management Approvals, Harness CD, GitHub Environments, Opal/Veza, Temporal HITL)
     - `artifact` (Artifactory, Harbor)
     - `booking` (Exchange, Google Workspace resources, Robin, Envoy)
     - `catalog` (Backstage Software Catalog & Scaffolder, Cortex, OpsLevel, Port, Atlassian Compass)
     - `cd` (ArgoCD, Flux, Spinnaker)
     - `change-management` (ServiceNow, Jira Service Management, BMC Helix ITSM, Ivanti Neurons, Freshservice, Kosli, Sleuth, GLPI, Combodo iTop)
     - `ci` (GitHub Actions, Jenkins, CircleCI, Buildkite)
     - `communication` (Slack, Mattermost, Zulip)
     - `customer-ops` (Salesforce, Zendesk, Intercom, HubSpot, Freshdesk)
     - `databases` (Snowflake, Databricks, Neon, PlanetScale, AWS RDS, Pinecone, Weaviate, Qdrant, Liquibase / Flyway, DataHub / Amundsen)
     - `documentation` (Confluence, Notion, Quip)
     - `email` (Microsoft 365, Google Workspace, Amazon SES)
     - `event-brokers` (Apache Kafka, AWS SQS / SNS / EventBridge, RabbitMQ, Google Pub/Sub, NATS)
     - `feature-flags` (alias `featureflags`: Flagsmith, OpenFeature)
     - `finops` (CloudCost, Kubecost)
     - `identity` (Okta, Microsoft Entra ID, Auth0, Teleport, StrongDM, Opal, AWS IAM Identity Center)
     - `incidents` (PagerDuty, OpsGenie)
     - `infrastructure` (Terraform, Pulumi, Crossplane, Humanitec, Vault)
     - `mlops` (MLflow, Weights & Biases, Hugging Face Hub, AWS SageMaker, Google Cloud Vertex AI)
     - `networking` (Cloudflare, AWS Route 53, Akamai, Fastly, Let's Encrypt / cert-manager, HashiCorp Consul)
     - `observability` (Datadog, New Relic, Grafana)
     - `runtime` (Kubernetes, AWS ECS / Lambda, Google Cloud Run, HashiCorp Nomad, OpenShift, Rancher)
     - `scorecards` (Soundcheck, Cortex, OpsLevel, Lighthouse, Compass)
     - `scm` (GitHub, GitLab, Gitea)
     - `security` (Snyk, Trivy, SonarQube)
     - `storage` (AWS S3, Google Cloud Storage, Azure Blob Storage, MinIO, Cloudflare R2)
     - `testing` (TestRail, Codecov, Playwright)
     - `ticketing` (Jira, Linear, GitHub Issues, Asana)
### Default Driver Candidates & Base Intent Catalog (SD-07 resolved — zero bundled vendor drivers; `OOS-14`)

> **Governing decision (SD-07 resolved):** The Platform repository implements and bundles zero concrete vendor capability drivers per category at V1 launch — a permanent non-goal recorded in [RELEASE-SCOPE §9 `OOS-14`](../requirements/RELEASE-SCOPE.md#9-out-of-scope--explicit-non-goals). Concrete vendor drivers live in a separate drivers repository, and per-category integration test drivers live in the separate `foundry` testing repository (implemented against the Platform's published category/intent TypeScript contracts). The Platform repository owns strictly: (a) the typed contracts and intents for the canonical 30 categories (`CF-10`, `CD-16`), (b) the Backstage backend plugin extension points (`CapabilityGateway` / `CapabilityDescriptor` per `RFC-400`, `CredentialExchangeAdapter` per `ADR-015`, `RedactionRuleManifest` per `RFC-004`), and (c) synthetic/in-memory fake drivers + the `3.7.PL-15` driver contract test suite for deterministic CI replay and fault-injection testing (`RFC-002`, `3.7.PL-16`). The candidate table below is retained as historical design exploration only — candidates are not commitments, and no candidate is bundled in the Platform repository by default.
<!-- Source: incoming/TOOLS_DEFAULT_DRIVERS.md -->

The incoming catalog proposes default integration candidates and per-category base intents; these are not commitments about which providers ship at launch. Normalize the source's `featureflags` heading to the canonical `feature-flags` category. The source's overview table omits `artifact`, so its detailed `artifact` section supplies the Zot candidate below.

| Canonical Category | Default Integration Candidate(s) |
| :-- | :-- |
| `approval` | Gotify |
| `artifact` | Zot |
| `booking` | Cal.com or Radicale |
| `cd` | Argo CD |
| `ci` | Woodpecker CI or Drone CI |
| `communication` | Mattermost or Zulip |
| `documentation` | Outline or Wiki.js |
| `email` | Mailpit |
| `feature-flags` | Flagsmith or Flipt |
| `finops` | OpenCost |
| `incidents` | GoAlert or Grafana OnCall |
| `infrastructure` | OpenTofu via Atlantis or OpenBao |
| `observability` | Grafana with VictoriaMetrics or Prometheus |
| `scm` | Gitea or Forgejo |
| `scorecards` | Backstage Soundcheck / Tech Insights or OpenSSF Scorecard |
| `security` | Trivy with Dependency-Track |
| `testing` | Allure Docker Service or Kiwi TCMS |
| `ticketing` | Plane or Vikunja |

* **Method Catalog Shape:** The source records category methods (`Seat`), arguments (`Args`), an optional routing `Destination`, and slot-fill constraints (`FillNone`, `FillAny`, `FillSpecific`, `FillRange`). Treat these as candidate contract inputs; reconcile method names and argument shapes with the existing category-contract proposals before assigning stable requirements.
* **FinOps and Scorecards Are Platform-Specific Proposals:** Conduit does not define these categories. The suggested operations (for example, `getCostAllocation` / `setBudgetThreshold` and `getEntityScorecard` / `runRepoScorecard` / `recordCheckFact`) are best guesses that need contract validation, not Conduit-derived guarantees.
* **Launch and License Review (SD-07 resolved — `OOS-14`):** A default candidate is not a launch promise or an automatically bundled dependency. Under resolved SD-07, no candidate is bundled in the Platform repository at V1 launch — concrete vendor drivers live in the separate drivers repository, per-category integration test drivers in the separate `foundry` repository, and the Platform repository ships only the category contracts, extension points, and fake drivers + contract test suite. Review each provider's distribution model against the dependency-license constraint before introducing any driver outside the Platform repository.

2. **`approval` Category Contract & `communication` Decoupling:**
   - Standardize `approval` capability intents around formal authorization records (`requestId`, `workflowId`, `approverId`, `comment`/`reason`): `requestApproval`, `approveRequest`, `rejectRequest`, `reassignApprovalRequest`, `escalateApprovalRequest`, and `cancelApprovalRequest`.
   - **Strict State-vs-Channel Split:** The `approval` category owns the authoritative authorization state machine and audit trail; `communication` capabilities (`communication.sendApprovalRequest`) serve strictly as notification delivery surfaces that dispatch signed callbacks back to the approval state machine.
   - **Separation of Duties:** `CapabilityGateway` blocks self-approval by the initiating `actorUserRef` on `WRITE_HIGH` change requests unless tenant RBAC policy explicitly permits single-user sign-off.

### `artifact` & `booking` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Artifact Platforms, Booking) -->

1. **`artifact` Category Contract (Supply-Chain & Registry Governance):**
   - **Supported Providers:** JFrog Artifactory + Xray, Harbor, AWS ECR / CodeArtifact, Google Cloud Artifact Registry / Binary Authorization, Azure Container Registry / Artifacts, GitHub Container Registry (GHCR), Sonatype Nexus, Cloudsmith, and Red Hat Quay.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `listArtifacts`, `getArtifactMetadata`, `getArtifactVulnerabilities` (Xray/Trivy/Inspector/Artifact Analysis), `verifyArtifactSignature` (Cosign/Notary/Signer).
     - `WRITE_LOW` / `WRITE_HIGH`: `promoteArtifact` (`dev` -> `staging` -> `prod`), `signArtifact`, `attachArtifactEvidence` (OCI referrers / SBOM / SLSA provenance), and `pinArtifact` (tag immutability / retention lock).
   - **Pre-Promotion Supply-Chain Gate:** Promoting an artifact to a `prod` repository (`WRITE_HIGH`) requires deterministic verification of a valid cryptographic signature (`verifyArtifactSignature`) and policy-compliant vulnerability posture (`getArtifactVulnerabilities`) prior to HITL sign-off.
2. **`booking` Category Contract (Workplace, Calendar & Facility Scheduling):**
   - **Supported Providers:** Microsoft Exchange / 365 room mailboxes, Google Workspace calendar resources, Robin, Envoy, ServiceNow Workplace, Appspace, Eptura (Archibus / FM:Systems / Teem), Smartway2, Joan, Kadence, Deskbird, and 25Live / EMS.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `findAvailable` (filtered by `kind`, `capacity`, `location`, and strict ISO-8601 offset window).
     - `WRITE_LOW` (or `WRITE_HIGH` when `requestService` triggers paid catering/facility work orders): `bookResource`, `checkIn`, `releaseResource` (early checkout), and `requestService` (AV setup, room reconfiguration, catering).
   - **User OBO & Idempotency Invariant:** All mutating `booking` capabilities execute under **User-Delegated OBO standing** (so reservations and facility requests attribute to the requesting employee) and enforce deterministic `Idempotency-Key`s to prevent duplicate bookings or catering orders on retry.

### `communication` & `cd` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Communication, Continuous Deployment) -->

1. **`communication` Category Contract (Enterprise Messaging & Collaboration):**
   - **Supported Providers:** Slack, Microsoft Teams, Google Chat, Cisco Webex Messaging, Zoom Team Chat, Mattermost, Rocket.Chat, Zulip, and Discord.
   - **Standard Intents & Risk Tiers:**
     - `WRITE_LOW`: `postMessage`, `notifyUser` (DM), `replyInThread`, `updateMessage` (in-place progress updates), `reactToMessage`, and `sendApprovalRequest` (renders Block Kit / Adaptive Cards and posts signed callbacks to the `approval` category state machine).
     - `WRITE_HIGH`: `createChannel`, `inviteMembers`, `setChannelTopic`, and `archiveChannel` (preventing unapproved channel archival or external guest additions).
   - **Auth & Attribution Invariant:** Automated summaries and thread updates execute via official `[Bot]` identities with explicit human-requester attribution footers; private DM reads or user-authored messages require User-Delegated OBO standing and `[AI-Assisted]` disclosure.
2. **`cd` Category Contract (GitOps & Progressive Delivery Orchestration):**
   - **Supported Providers:** Argo CD + Argo Rollouts, Flux CD + Flagger, Harness CD, Spinnaker, Octopus Deploy, AWS CodeDeploy / ECS, Google Cloud Deploy, and Azure Pipelines / Container Apps.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getServiceHealth`, `getDeployedVersion`, `getDeploymentStatus`.
     - `WRITE_LOW` (non-prod `dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod`): `deployVersion`, `syncService`, `pauseDeployment`, `resumeDeployment`, `cancelDeployment`, and `rollbackService`.
   - **Production Deployment Guardrails:** Every `prod` `cd` mutation requires a `dryRun` revision/manifest diff, `get_entity_neighborhood` blast-radius check, system-level blast-radius lease + active PagerDuty/change-freeze pre-check, and post-execution rollout health verification (`verifyStateActivity`).

### `ci` & `documentation` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Continuous Integration, Documentation) -->

1. **`ci` Category Contract (Hosted & Self-Hosted Build Automation):**
   - **Supported Providers:** GitHub Actions, GitLab CI/CD, CircleCI, Buildkite, Travis CI, Bitbucket Pipelines, Jenkins, TeamCity, Azure Pipelines, Drone CI, Woodpecker CI, and Concourse CI.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getBuildStatus`, `getBuildLogs` (step-sliced), `getBuildArtifacts` (metadata/quarantined download).
     - `WRITE_LOW`: `triggerBuild` (parameterized `workflow_dispatch` / pipeline runs), `retryBuild`, `cancelBuild`.
     - `WRITE_LOW` (non-prod) / Mandatory `WRITE_HIGH` HITL (`prod`): `promoteBuild` across target environments.
   - **Log Scrubbing & Taint Rules:** `getBuildLogs` enforces strict tail/error window caps (`<= 4,000` tokens, offloading full traces to `ArtifactSink`), runs synchronous DLP secret/entropy redaction before returning output, and marks the workflow `tainted = true` when inspecting untrusted/forked PR builds.
2. **`documentation` Category Contract (Collaborative Wikis & Structured Knowledge Bases):**
   - **Supported Providers:** Confluence, Notion, Quip, Coda, Google Docs, Microsoft Loop / SharePoint Pages, Dropbox Paper, Outline, BookStack, Slite, Nuclino, and Slab.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `findDocument`, `getDocument` (wrapped in per-turn randomized `<external_data_...>` boundary delimiters).
     - `WRITE_LOW` (team spaces) / `WRITE_HIGH` (org-wide regulated or externally shared spaces): `createDocumentFromTemplate`, `replaceDocumentSection`, `setTableRow` (key-based structured table upserts), `attachToDocument`, and `addDocumentComment`.
   - **Auth & Concurrency Invariant:** All mutating `documentation` capabilities run under **User-Delegated OBO standing** (preserving native wiki revision authorship) and verify document version/ETag preconditions before applying `replaceDocumentSection` or `setTableRow` updates.

### `email` & `feature-flags` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Email, Feature Flags) -->

1. **`email` Category Contract (Enterprise Mail, Threading & Calendar Invites) — outbound only (`OOS-15`):** inbound email ingress / reply-by-email workflow interaction is permanently out of scope; `sendEmail` / `replyInMailThread` here are outbound notifications via `CapabilityGateway` only:
   - **Supported Providers:** Microsoft 365 (Graph API), Google Workspace (Gmail + Calendar APIs), Zoho Mail/Calendar, Fastmail (JMAP), Postmark, Twilio SendGrid, Amazon SES, Mailgun, Resend, Nylas, and Cronofy.
   - **Standard Intents & Risk Tiers:**
     - `WRITE_LOW` (internal `@company.com` recipients only): `sendEmail`, `replyInMailThread` (RFC-5322 `In-Reply-To` / `References` headers), `sendDigest`, `sendCalendarInvite`, and `cancelCalendarInvite`.
     - **External Recipient Guardrail (`WRITE_HIGH` + Draft Downgrade):** Any recipient or meeting attendee outside the tenant's verified internal domain allowlist automatically downgrades `sendEmail` / `replyInMailThread` to `CREATE_DRAFT` and requires Tier 3 human HITL approval.
   - **Calendar `.ics` Determinism:** Calendar invite capabilities enforce strict ISO-8601 offset timestamps (`startsAt`, `endsAt`) and deterministic iCalendar `UID` keys (`${workflowId}-${stepIndex}-${toolCallId}`) so activity retries never duplicate calendar invitations.
2. **`feature-flags` Category Contract (alias `featureflags` — Progressive Delivery & Kill Switches):**
   - **Supported Providers:** LaunchDarkly, Split (Harness FME), Statsig, Flagsmith, ConfigCat, Unleash, GrowthBook, Flipt, OpenFeature, AWS AppConfig, Azure App Configuration, GitLab Feature Flags, PostHog, and Sentry.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getFeatureStatus`.
     - `WRITE_LOW` (`dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod`): `enableFeature`, `disableFeature`, and `setFeatureRollout` (percentage targeting).
   - **Incident Emergency Kill-Switch Path:** Production `disableFeature` calls linked to an active `SEV-1` incident and authorized by an on-call responder execute under fast-path incident override with mandatory `AuditLogSink` attribution.

### `finops` & `infrastructure` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: FinOps, Infrastructure) -->

1. **`finops` Category Contract (Cloud Cost Visibility, Budgets & Optimization):**
   - **Supported Providers:** AWS Cost Explorer / Budgets, Google Cloud Billing & Cost Management, Microsoft Cost Management, CloudHealth, Apptio Cloudability, Vantage, Kubecost / OpenCost, Harness Cloud Cost Management, Finout, ProsperOps, Cast AI, and Spot by NetApp.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getCloudSpend`, `getCostForecast`, `getBudgetStatus`, `getCostAnomalies`, `getTagCompliance`, `listSavingsRecommendations`.
     - `WRITE_LOW`: `acknowledgeCostAnomaly`.
     - Mandatory `WRITE_HIGH` HITL: `createBudget` and `applySavingsRecommendation` (executing commitment purchases such as RIs/Savings Plans or live workload rightsizing).
2. **`infrastructure` Category Contract (IaC Orchestration, Environments & Secret Lifecycle):**
   - **Supported Providers:** HashiCorp Terraform / HCP Terraform / OpenTofu, Pulumi, Crossplane, AWS CloudFormation, Azure Bicep, GCP Infrastructure Manager, Humanitec / Score, Qovery, Porter, Coherence, Env0, Spacelift, Scalr, HashiCorp Vault, AWS Secrets Manager, GCP Secret Manager, Azure Key Vault, Doppler, and Infisical.
   - **Standard Intents & Risk Tiers:**
     - `READ` (metadata-only): `getInfrastructureStatus`, `getSecret` (returns metadata and an opaque `secretRef` handle—**never** raw secret plaintext).
     - Mandatory `WRITE_HIGH` HITL: `provisionInfrastructure`, `updateInfrastructure`, `destroyInfrastructure`, and `rotateSecret`.
   - **Zero-Secret & IaC Plan Invariants:**
     - `getSecret` and `rotateSecret` never return raw credential values into Temporal event history, logs, or LLM context windows; resolved secrets remain strictly inside the Token Broker / Vault boundary.
     - Mutating IaC intents require a pre-flight `dryRun` plan diff + Infracost monthly USD delta before Tier 3 human approval, and `destroyInfrastructure` enforces explicit target environment name verification.

### `incidents` & `observability` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Incidents Platforms, Observability) -->

1. **`incidents` Category Contract (On-Call & Incident Lifecycle):**
   - **Supported Providers:** PagerDuty, Opsgenie, Rootly, Incident.io, FireHydrant, Splunk On-Call (VictorOps), xMatters, Squadcast, Datadog Incident/On-Call, Grafana Incident/OnCall, Better Stack, PagerTree, and GoAlert.
   - **Standard Intents & Risk Tiers:**
     - `READ` (service-principal allowed): `getOnCall`, `listActiveIncidents`, `getIncidentStatus`.
     - `WRITE_LOW` (User OBO required): `acknowledgeIncident`, `addTimelineNote`.
     - `WRITE_HIGH` HITL (User OBO required): `pageOnCall` (unless authorized via pre-approved automated incident runbook with cooldown/dedup guards), `escalateIncident`, and `resolveIncident`.
2. **`observability` Category Contract (Metrics, Logs, Traces, Annotations & SLOs):**
   - **Supported Providers:** Datadog, New Relic, Dynatrace, Honeycomb, Splunk Observability Cloud, Grafana Stack (Prometheus/Mimir, Loki, Tempo, Alertmanager), SigNoz, Elastic Observability, AWS CloudWatch/X-Ray, Google Cloud Observability, and Azure Monitor.
   - **Standard Intents & Risk Tiers:**
     - `READ` (service-principal allowed): `getMetrics`, `getServiceLogs`, `getTraces`, `getSloStatus`.
     - `WRITE_LOW`: `markDeployment`, `createAnnotation`.
     - `WRITE_LOW` (`dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod`): `createAlertRule`, `silenceAlert`, and `muteAlerts` (requiring a bounded `duration` / `expiresAt` TTL so production alerts cannot be silenced indefinitely).
   - **Telemetry Scrubbing & Taint Invariant:** `getServiceLogs` and `getTraces` enforce bounded time-range/token caps (`<= 4,000` tokens), run synchronous DLP secret and PII/PHI redaction on all log/span attributes, and mark the workflow `tainted = true` whenever raw application logs or user-controlled request payloads are ingested.

### `scorecards`, `security` & `scm` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Quality Scorecards, Security, Source Control Management) -->

1. **`scorecards` Category Contract (Engineering Maturity & Readiness Checks):**
   - **Supported Providers:** Spotify Soundcheck, Cortex, OpsLevel, Lighthouse, and Atlassian Compass.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `evaluateScorecard`, `getServiceScore`, `listFailingChecks`.
     - `WRITE_LOW`: `recordCheckResult` (restricted via RBAC to agent-owned custom check IDs so automated runs cannot spoof passing security/compliance scorecard checks).
2. **`security` Category Contract (AppSec Scanning, Compliance Posture & SLSA Attestations):**
   - **Supported Providers:** Snyk, Wiz, Prisma Cloud, Orca Security, Chainguard / Sigstore (Cosign) / Witness / in-toto, Aqua Security (Trivy), GitHub Advanced Security (GHAS) / GitLab Ultimate Security, SonarQube, Checkmarx, and Veracode.
   - **Standard Intents & Risk Tiers:**
     - `READ` / `WRITE_LOW` (async scan trigger): `scanRepository`, `scanArtifact`, `getScanResults`, `getComplianceStatus`, `verifyAttestation`.
     - `WRITE_LOW` (authenticated CI pipeline context only): `attestBuild` (SLSA provenance generation).
     - Mandatory `WRITE_HIGH` HITL (User OBO + Security RBAC required): `createSecurityException` (waiving/ignoring vulnerabilities)—requires explicit justification `reason`, bounded `expiresAt` expiration, and non-repudiable `AuditLogSink` logging.
3. **`scm` Category Contract (Git Forges, Code Review & Releases):**
   - **Supported Providers:** GitHub, GitLab, Bitbucket (Cloud & Data Center), Azure Repos, Gitea / Forgejo, and AWS CodeCommit.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getFileContent`, `getPullRequest`, `listPullRequests`, `getCommitStatus` (wrapped in per-turn randomized `<external_data_...>` delimiters; sets `tainted = true` when reading external/forked PRs).
     - `WRITE_LOW` (feature branches only): `createBranch`, `commitFile` (blocked on protected default branches `main`/`master`/`release/*`), `createPullRequest` / `createMergeRequest`, `addPullRequestComment`, `setCommitStatus`.
     - Mandatory `WRITE_HIGH` HITL: `mergePullRequest`, `approvePullRequest`, `createReleaseTag`, and `deleteBranch` (never bypassing native forge branch-protection rules).
   - **`scm:verify-pull-request` binding & drift states (normative, additive; P5):** PR/CI verification and approval gates bind to `(provider, repository, prId, candidateHeadSha, baseBranch, observedAt)` — matching by branch name alone is prohibited (prevents reused-branch false matches). Verification, proof-card, and approval claims MUST distinguish `pr_found`, `checks_passed`, `approved`, `merged`, and `deployed` as separate states; `stale` (`headSha !== candidateHeadSha` or changed `baseBranch`) and `refresh_failed` MUST be surfaced separately from `no_checks`. All PR/CI lookups execute strictly under the viewing/executing principal's SCM credentials (`RFC-201` / Token Broker grant for the matched host) — never falling back to broader service-account tokens — and a denied lookup MUST be non-enumerating so private repository existence is not leaked.

### `testing` & `ticketing` Category Capability Contracts
<!-- Source: incoming/TOOLS_CATEGORIES.md (Sections: Testing, Ticketing Platforms) -->

1. **`testing` Category Contract (QA Suites, Synthetic/E2E Runners & Code Coverage):**
   - **Supported Providers:** TestRail, Qase, Zephyr Scale, Xray for Jira, Allure TestOps, ReportPortal, BrowserStack, Sauce Labs, LambdaTest, Rainforest QA, Checkly, Playwright, Cypress Cloud, Codecov, Coveralls, and SonarQube / SonarCloud.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getTestResults`, `compareTestResults` (`runId1` vs. `runId2`), `getCodeCoverage` (by `buildId`).
     - `WRITE_LOW` (`dev`/`staging`/`qa`) / Mandatory `WRITE_HIGH` HITL (`prod` target): `triggerTestSuite` (`suiteId` -> `runId`) and `createTestReport` (PDF/HTML/XML/CSV exports stored in `ArtifactSink` with `24h` TTL).
   - **Isolation Invariant:** In-cluster Playwright test execution runs strictly inside ephemeral `sandbox-execution-queue` containers with cgroup quotas; production synthetic runs require Tier 3 HITL approval.
2. **`ticketing` Category Contract (alias `project-management` — Issues, Boards, Sprints & ITSM):**
   - **Supported Providers:** Jira, Linear, GitHub Issues, Asana, GitLab Issues, Azure DevOps Boards, YouTrack, Shortcut, ServiceNow, Zendesk, Freshservice / Freshdesk, ClickUp, Trello, and Monday.com.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getTicket`, `searchTickets`, `getSprintStatus`, `getRoadmapProgress`, `getTeamWorkload` (wrapped in per-turn randomized `<external_data_...>` delimiters; sets `tainted = true` when reading external customer-support tickets from Zendesk/Freshdesk).
     - `WRITE_LOW` (User OBO required): `createTicket`, `updateTicket`, `transitionTicket`, `linkTickets`, `createBoard`, `createColumn`, `setColumnWipLimit`, `moveCard`, `createSprint`, `startSprint`, `assignToSprint`, `createMilestone`, `linkToMilestone`, `setEstimate`, `logWorkTime`.
     - Mandatory `WRITE_HIGH` HITL (User OBO required): `archiveBoard`, `closeSprint` (with ticket rollover), `updateProjectHealth` (executive stakeholder status updates), and closing external customer-facing support tickets.

### `catalog` & `identity` Category Capability Contracts (30-Category Canonical Taxonomy)
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem) -->

Expanding the canonical capability taxonomy to **30 kebab-case categories** adds native Internal Developer Portal (`catalog`) and Just-in-Time access governance (`identity`) primitives:

1. **`catalog` Category Contract (alias `idp` — Software Catalog, Scaffolder & Ownership):**
   - **Supported Providers:** Backstage Software Catalog, Backstage Scaffolder, Backstage TechDocs, Port, Cortex, OpsLevel, and Configure8.
   - **Standard Intents & Risk Tiers:**
     - `READ` (RBAC-filtered via `PermissionsService`): `getServiceMetadata`, `getServiceOwner`, `listServiceDependencies` (backed by `get_entity_neighborhood`), and `getComponentHealth`.
     - `WRITE_LOW` (non-prod templates) / Mandatory `WRITE_HIGH` HITL (prod templates or FinOps delta `>= $50/mo`): `scaffoldTemplate` and `registerEntity`.
2. **`identity` Category Contract (alias `access-management` — IAM, RBAC & Just-in-Time Access):**
   - **Supported Providers:** Okta, Microsoft Entra ID (Azure AD), Auth0, Teleport, StrongDM, Opal Security, Veza, and AWS IAM Identity Center.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getUser`, `getTeamMembers`, `listUserPermissions`.
     - Mandatory `WRITE_HIGH` HITL (paired with `approval` state machine): `grantTemporaryAccess`, `assignRole`, and `revokeAccess`.
   - **JIT Privilege & Anti-Self-Approval Invariants:**
     - `grantTemporaryAccess` requires a strict, bounded `expiresAt` TTL (default ceiling `<= 8 hours`) so elevated sessions auto-revoke deterministically.
     - `CapabilityGateway` blocks self-approval on all `identity` elevation intents and records non-repudiable `AuditLogSink` entries capturing grantor, target principal, role/entitlement, TTL, and approval ID.

### `runtime` & `api-management` Category Capability Contracts (30-Category Canonical Taxonomy)
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem — Part 2) -->

Adding day-2 container/serverless operations (`runtime`) and API gateway lifecycle management (`api-management`) completes part of the **30-category canonical capability taxonomy**:

1. **`runtime` Category Contract (alias `compute` — Day-2 Kubernetes, Serverless & Container Operations):**
   - **Supported Providers:** Kubernetes (`@backstage/plugin-kubernetes-backend`), AWS ECS / Lambda, Google Cloud Run, HashiCorp Nomad, Red Hat OpenShift, and Rancher.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getPodStatus`, `getClusterEvents` (DLP-scrubbed and token-capped).
     - `WRITE_LOW` (`dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod`): `scaleService` (replica bounds enforced), `restartPodOrService`, `invokeFunction`, and `execDiagnosticCommand`.
   - **Day-2 Runtime Safety Invariants:**
     - `execDiagnosticCommand` prohibits arbitrary shell strings—allowing only pre-approved, parameter-validated read-only diagnostic commands, running synchronous DLP scrubbing on stdout/stderr, and marking the workflow `tainted = true`.
     - Production `scaleService` and `restartPodOrService` mutations require `get_entity_neighborhood` blast-radius hydration, active PagerDuty/freeze checks, and post-mutation pod readiness verification (`verifyStateActivity`).
2. **`api-management` Category Contract (API Gateways, OpenAPI Specs & Consumer Governance):**
   - **Supported Providers:** Kong, Google Cloud Apigee, AWS API Gateway, Postman, SwaggerHub, Gravitee, and Tyk.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getApiConsumers`, `validateApiContract`.
     - `WRITE_LOW` (`dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod` or external gateways): `publishApiSpec`, `updateRateLimit`.
     - Mandatory `WRITE_HIGH` HITL: `createApiKey` and `revokeApiKey`.
   - **Zero-Plaintext Key Issuance Invariant:** `createApiKey` stores the generated secret directly into the enterprise secret store (Vault / Secrets Manager) and returns only `{ keyId, secretRef, scopes, expiresAt }` metadata—never exposing raw API key material to Temporal history or the LLM context window.

### `customer-ops` & `databases` Category Capability Contracts (30-Category Canonical Taxonomy)
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem — Part 3) -->

Adding external customer/SLA context (`customer-ops`) and database/schema lifecycle management (`databases`) completes part of the **30-category canonical capability taxonomy**:

1. **`customer-ops` Category Contract (Customer Account Context & Escalations):**
   - **Supported Providers:** Salesforce, Zendesk, Intercom, HubSpot, and Freshdesk (strictly separated from internal engineering `ticketing`).
   - **Standard Intents & Risk Tiers:**
     - `READ` (DLP-scrubbed + mandatory taint): `getCustomerAccount`, `getSupportTicket`, `getCustomerSla`.
     - `WRITE_LOW` (User OBO required): `linkSupportTicketToIssue`.
     - Mandatory `WRITE_HIGH` HITL (User OBO required): `updateSupportTicketStatus` (especially any status transition or comment visible to external customers).
   - **Untrusted Customer Input Invariant:** Because support tickets originate from external customers, `getSupportTicket` unconditionally sets `tainted = true` on the workflow state, scrubs customer PII/PHI via DLP middleware, and wraps content in per-turn randomized `<external_data_...>` boundary delimiters.
2. **`databases` Category Contract (Database Lifecycle, Migrations & Data Lineage):**
   - **Supported Providers:** Snowflake, Databricks, Neon, PlanetScale, AWS RDS, Liquibase / Flyway, and DataHub / Amundsen.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getSlowQueries` (literal-scrubbed SQL fingerprints), `getDatasetLineage`.
     - `WRITE_LOW` (`dev`/`staging` or non-destructive backup) / `WRITE_HIGH` (`prod`): `createDatabaseBranch`, `takeDatabaseSnapshot`.
     - Mandatory `WRITE_HIGH` HITL: `runSchemaMigration` and `restoreSnapshot`.
   - **Pre-Migration Safety Invariant:** Every `runSchemaMigration` or `restoreSnapshot` requires a pre-flight `dryRun` DDL/migration plan, `get_entity_neighborhood` downstream service blast-radius check, system-level blast-radius lease, and a verified pre-change `takeDatabaseSnapshot` recovery checkpoint.

### `storage` & `event-brokers` Category Capability Contracts (30-Category Canonical Taxonomy)
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem — Part 4) -->

Adding raw object/blob storage (`storage`) and asynchronous event-bus/queue operations (`event-brokers`) completes part of the **30-category canonical capability taxonomy**:

1. **`storage` Category Contract (Object, Blob & File Storage):**
   - **Supported Providers:** AWS S3, Google Cloud Storage, Azure Blob Storage, MinIO, and Cloudflare R2.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `listObjects`, `getObject` (UTF-8 text capped at `<= 4,000` tokens, DLP-scrubbed, and wrapped in `<external_data_...>` delimiters; binary/large objects stream directly to `ArtifactSink` quarantine without entering Temporal history).
     - `WRITE_LOW`: `putObject` (tenant-scoped scratch/output prefixes), `generatePresignedUrl` (read-only `GET` URLs capped at `<= 15 minutes` TTL, with query signatures stripped from logs/traces).
     - Mandatory `WRITE_HIGH` HITL: `putObject` (production/shared buckets), `deleteObject`, and `setBucketLifecycle`.
2. **`event-brokers` Category Contract (Event Buses, Queues & Topics):**
   - **Supported Providers:** Apache Kafka (Confluent, Strimzi), AWS SQS / SNS / EventBridge, RabbitMQ, Google Pub/Sub, and NATS.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getTopicLag`, `listDeadLetterMessages` (capped at `<= 25` sampled messages, DLP-scrubbed, wrapped in `<external_data_...>` delimiters, and unconditionally setting `tainted = true`).
     - `WRITE_LOW` (`dev`/`staging`) / Mandatory `WRITE_HIGH` HITL (`prod`): `publishEvent` and `registerEventSchema` (enforcing backward/full schema compatibility checks).
     - Mandatory `WRITE_HIGH` HITL: `replayDeadLetterQueue` (requires bounded `maxMessages` and `rateLimitPerSec` parameters to prevent downstream thundering herds) and `purgeQueue`.

### `networking` & `mlops` Category Capability Contracts (30-Category Canonical Taxonomy)
<!-- Source: incoming/TOOLS_CATEGORIES.md (Section: Major Missing Categories in the Backstage Ecosystem — Part 5) -->

Adding imperative edge/DNS operations (`networking`) and AI/MLOps lifecycle governance (`mlops`) completes part of the **30-category canonical capability taxonomy**:

1. **`networking` Category Contract (Domains, TLS Certificates & Traffic Edge):**
   - **Supported Providers:** Cloudflare, AWS Route 53, Akamai, Fastly, Let's Encrypt / cert-manager, and HashiCorp Consul.
   - **Standard Intents & Risk Tiers:**
     - `WRITE_LOW` (`dev`/`staging` or path-scoped): `issueCertificate`, `renewCertificate`, `purgeCdnCache` (path/surrogate-key scoped only).
     - Mandatory `WRITE_HIGH` HITL: `upsertDnsRecord`, `deleteDnsRecord`, `toggleMaintenanceMode`, and full-zone `purgeCdnCache` (`purgeEverything: true`).
   - **Edge Blast-Radius Invariant:** Production DNS/maintenance mutations require `get_entity_neighborhood` blast-radius hydration, a `dryRun` record diff, and post-mutation DNS/TLS health verification (`verifyStateActivity`).
2. **`mlops` Category Contract (Model Registries, Prompt Versions & Vector Stores):**
   - **Supported Providers:** Weights & Biases, MLflow, Hugging Face Hub, LangSmith / Braintrust, Pinecone, and Weaviate.
   - **Standard Intents & Risk Tiers:**
     - `READ`: `getModelMetrics`.
     - `WRITE_LOW` (offline evals or `dev`/`staging` targets): `runEvaluationSuite`, `reindexVectorStore` (non-prod).
     - Mandatory `WRITE_HIGH` HITL (`prod` targets): `promoteModel`, `updatePromptTemplate`, and production `reindexVectorStore`.
   - **Control-Plane Immutability Invariant:** `updatePromptTemplate` and `promoteModel` govern downstream tenant/application ML assets only; they are deterministically blocked from mutating the Backstage agent's own live system prompts or `ModelRegistry` production tiers outside GitOps PRs and Golden Dataset CI gates.

### Domain Category Aggregation & Multi-Destination Fan-Out (`listByCategory`)
<!-- Source: incoming/TOOLS.md (Sections: Architectural Diagnostics of the Tools Subsystem, Hardened Core Contracts, The Workflow Orchestrator Multi-Dispatch Execution Blueprint) -->

To support multi-destination orchestration (such as broadcasting incident alerts across Slack and PagerDuty concurrently without hardcoding vendor strings in workflows), `CapabilityCatalogReader` supports **category-grouped discovery** mediated by `CapabilityGateway`:

1. **Principal-Filtered Category Discovery (`listByCategory`):**
   - Expose `listByCategory(category: CapabilityCategory, principalContext)` returning deep-frozen, read-only `CapabilityDescriptor` metadata for all capabilities in that canonical 30-category namespace (normalizing legacy `TOOLS.md` category names: `kubernetes -> runtime`, `project-management -> ticketing`, `compliance -> security`, `cloud-providers -> infrastructure`).
   - Lookups **never** return executable `Tool.invoke` methods; every resolved capability executes exclusively through `CapabilityGatewayClient.invoke(...)` with zero `any` type assertions and zero raw credentials in `CapabilityInvocationContext`.
2. **Typed Invocation Envelope (`CapabilityInvocationResult`):**
   - Standardize gateway outputs around `{ capabilityId, category, providerInstanceId, output, summary, executedAt, auditEventId }` so multi-destination workflows receive uniform, DLP-scrubbed results across heterogeneous providers.

### Sandboxed Execution Equivalents for Host, Browser & Secret Tools
<!-- Source: incoming/PI_AGENT.md (Section: Step 4 (Execute Tools): The 20+ Tools OpenClaw Injects) -->

> **Partially out of scope (`OOS-07`, `OOS-09`):** The sandboxed code/shell and secret-handle mappings below remain directional (SD-11 resolved by [ADR-011](../adr/ADR-011-trusted-plugin-distribution-and-execution-boundary.md): execution delegates to hardened containers or organization-approved isolated CI/execution runners per `OOS-11`; no platform-managed sandbox tier). The browser automation equivalent and any workstation-local `exec` / `process` / `terminal` companion surface are historical only under [ADR-005](../adr/ADR-005-idp-server-side-execution-boundary.md) (resolved SD-10).

- **Zero Host Shell / Raw Secret Exposure:** OpenClaw's local `exec`, `process`, `terminal`, `browser`, and `secrets` tools map strictly to hardened enterprise capabilities:
  - Code and shell diagnostics execute inside ephemeral rootless containers (`sandbox-execution-queue`, `--network none`, cgroup CPU/memory/PID quotas).
  - Browser automation (`browser`) runs in sandboxed Playwright with ARIA accessibility-tree snapshots (`accessibility_tree` mode) and domain allowlists.
  - Credential injection (`secrets`) resolves opaque `secretRef` handles exclusively inside the Token Broker / egress proxy without ever exposing plaintext secret values to the LLM or tool outputs.

### On-Demand `load_skill` Capability (GitOps Digest-Pinned)
<!-- Source: incoming/PI_AGENT.md (Section: System Prompt Construction) -->

> **Normative — digest-pinned, per-read re-authorized, bounded progressive disclosure (Extensibility Finding #8; `SD-18`, `3.1.PL-05`, `3.4.PL-02`; no new ADR/RFC, no renumbering; launch scope unchanged):** at launch, skills remain workflow-authoring primitives bound in code/agent definitions; this section does not resolve `SD-18`'s open distribution/executable-profile questions. `load_skill` MUST pin the admitted immutable snapshot digest at bind/load, MUST re-verify principal/tenant authorization and revocation status on every read, and MUST serve only bounded, paged slices of that snapshot. Skill content never grants tool/execution permissions — `CapabilityGateway` (`3.4.PL-02`, `RFC-400`) authorizes every tool call independently.

- **Schema-Validated Skill Hydration (`load_skill`):** Expose a `READ` capability `load_skill({ skillId })` backed by the boot-compiled, SHA-256 digest-pinned GitOps Skill Registry (filtered by caller `PermissionsService` RBAC) so agents load full `SKILL.md` playbooks just-in-time without touching local container filesystems.
- **Immutable snapshot pinning + per-read re-authorization:** when a workflow step or agent binds/loads a skill bundle, `CapabilityGateway` MUST pin the admitted immutable snapshot digest so all subsequent reads of `SKILL.md` and supporting files resolve against that exact snapshot (preventing mid-run version skew), while re-verifying the executing principal's `(tenantId, principalId)` authorization and revocation status (`RFC-201`) on every read — a revocation after selection blocks later reads with a typed denial, even though the snapshot digest is unchanged.
- **Bounded progressive disclosure:** `load_skill` MUST support bounded file-tree listing, paged reads, and bounded search with explicit truncation/continuation markers for large bundles, honouring per-skill token/byte bounds (`3.1.PL-11`); `RunStore` (`RFC-501`) MUST record which skill states (`selected`, `available`, `loaded`, `unavailable/revoked`) and which slices actually entered model context.
- **Provenance, namespace isolation & declarative-only invariant:** every skill bundle MUST carry explicit provenance and trust-tier metadata; local/unreviewed repository skills MUST NOT shadow, override, or inherit the trust level of centrally curated/reviewed bundles. Skill metadata, descriptions, and bundled scripts remain inert declarative files — never overriding higher-priority system/platform policy and never granting tool or execution permissions; a skill requesting a disallowed tool is blocked by `CapabilityGateway` at dispatch.
- **Archive/bundle ingestion hygiene gate:** archive/bundle ingestion MUST reject path traversal, symlinks, and special files at admission (baseline hygiene gate, not a bypass of runtime policy — admitted content remains subject to per-read re-authorization and gateway enforcement).
- **Personal/agent-authored drafts (`SD-18`):** where personal or agent-authored skill drafts exist, edits MUST enforce optimistic concurrency (`expected_version_id`, `409 Conflict` on stale write) and shared/organizational activation is prohibited until the draft is admitted via the `SD-18` review gate.

### Provider-Aware JSON Schema Sanitization, Cascade Filtering & Self-Correcting Validation
<!-- Source: incoming/PI_AGENT.md (Section: Tool Management) -->

Adapting the `pi-agent-core` + `createOpenClawCodingTools` preparation pipeline onto our Zod + `CapabilityGateway` stack establishes three runtime guarantees:

1. **Provider-Specific JSON Schema Sanitization (`cleanToolSchemaForProvider`):**
   - When projecting Zod capability schemas into JSON Schemas for `ModelExecutor`, run a recursive provider-targeted sanitizer before calling the LLM API:
     - **Google Gemini:** Strip unsupported schema keywords (`default`, unsupported `anyOf`/`oneOf` unions, `additionalProperties`) that trigger `400` schema rejections.
     - **OpenAI Strict Mode:** Enforce `additionalProperties: false` and explicit `required` key arrays across all nested object schemas.
2. **Multi-Layer Capability Cascade Filtering:**
   - Before compiling tool schemas for a turn, filter `CapabilityCatalog` through a deterministic cascade: `Tenant Policy -> Backstage RBAC (PermissionsService) -> Active Kill-Switch Flags -> Sub-Agent Narrowed Ceiling -> Channel/Surface Policy`. Unauthorized capabilities are omitted from callable tool schemas so the model cannot invoke them.
3. **Self-Correcting Zod Argument Validation (`ValidationError` `toolResult`):**
   - `CapabilityGateway` validates every incoming tool-call payload against its canonical Zod schema before policy/driver execution. Malformed arguments return a structured, sanitized `ValidationError` `toolResult` back to the LLM (capped at `<= 2` consecutive validation retries per turn) so the model can self-correct without crashing the workflow.

#### How TypeBox Compares to Zod and Other TypeScript Schema Libraries

[`@sinclair/typebox`](https://thinkthroo.com/blog/typebox-a-json-schema-type-builder) is fundamentally different from **Zod**, **Yup**, or **Valibot**:

- **JSON Schema First (Zero Translation Overhead):** Zod defines a proprietary TypeScript validator object first and requires a separate converter (`zod-to-json-schema`) to generate the JSON Schema that LLM APIs require. **TypeBox objects \*are\* valid JSON Schema 7 objects at runtime** while simultaneously inferring static TypeScript types via `Static<typeof MySchema>`.
- **Performance:** Because TypeBox produces standard JSON Schemas, Pi compiles them with **AJV** (Another JSON Schema Validator), making runtime argument validation orders of magnitude faster than Zod's recursive parser.
- **Gotcha for LLM APIs:** Because TypeBox emits raw JSON Schema constructs (`anyOf`, `const`, `Type.Union`), providers like Google Gemini can reject complex unions—which is why Pi provides a `StringEnum` helper and OpenClaw runs a schema sanitizer over TypeBox outputs.

### UI `label` Metadata & Dual-Channel Result Envelope (`llmContent` vs. `uiDetails`)
<!-- Source: incoming/PI_AGENT.md (Section: What Pi's API for Adding New Tools Looks Like) -->

Adapting the ergonomics of Pi's `AgentToolResult` contract into our `CapabilityDescriptor` and `CapabilityInvocationResult` schemas improves both UI clarity and context-window efficiency:

1. **Human-Readable UI `label` on `CapabilityDescriptor`:**
   - Require a concise human-readable `label` (e.g., `"Lookup Catalog"`, `"Create Pull Request"`) on every `CapabilityDescriptor` alongside `capabilityId` and LLM `description` so the Backstage drawer, HITL approval cards, and audit views display clean titles rather than raw snake_case IDs.
2. **Dual-Channel Invocation Result (`llmContent` vs. `uiDetails`):**
   - **`llmContent` (Model-Visible):** Bounded (`<= 4,000` tokens), DLP-scrubbed summary text injected into the LLM's `toolResult` message (wrapped in per-turn randomized `<external_data_...>` delimiters when external).
   - **`uiDetails` (UI & Log Only):** Structured, DLP-scrubbed rendering metadata (entity links, diff stats, resource IDs, HTTP status) persisted in `SessionStore` and streamed to the Backstage UI drawer without inflating future LLM prompt token budgets.

### Pre-Execution Path Canonicalization & Post-Execution Return Normalization
<!-- Source: incoming/PI_AGENT.md (Section: How OpenClaw Enforces Runtime Path Guards & Normalizes Return Payloads) -->

To prevent symlink path-traversal attacks and protect downstream LLM turns from malformed or oversized MCP/driver outputs, `CapabilityGateway` enforces two deterministic boundary guards around every driver call:

1. **Canonical Path & Target Containment (`assertSandboxPath` Equivalent):**
   - For any sandboxed file or repository operation inside `sandbox-execution-queue`, resolve target paths (`path`, `filePath`, `cwd`) via `fs.realpath()` (resolving the nearest existing ancestor for newly created files) and verify that the canonical path remains strictly inside the ephemeral `/workspace` root before any disk I/O executes.
2. **Post-Execution Return-Payload Normalizer (`normalizeCapabilityOutput`):**
   - Before running DLP redaction or returning results to Temporal, coerce non-conforming outputs (`undefined`, `null`, empty strings, or raw objects) from third-party drivers or MCP servers into a valid, non-empty `{ llmContent, uiDetails }` envelope.
   - Strip raw base64/binary blobs and truncate oversized outputs exceeding `4,000` tokens—offloading full payloads to KMS-encrypted `ArtifactSink` storage and substituting a bounded summary with an `artifactRef` handle.

### Canonical Vercel AI SDK `inputSchema` Projection
<!-- Source: incoming/PI_AGENT.md (Section: Vercel AI SDK Tool Handling) -->

- **Schema-Only Tool Projection (`inputSchema`):** `CapabilityCatalog` projects each authorized capability into a pure schema descriptor `{ description, inputSchema }` matching the Vercel AI SDK `tool()` contract, ensuring zero executable closures or vendor SDK clients are ever bundled into reasoning step inputs.

### External MCP Server Integration (`@ai-sdk/mcp`) & Hardening Controls
<!-- Source: incoming/MCP.md (Sections: Model Context Protocol (MCP)) -->

External **Model Context Protocol (MCP)** servers (exposing JSON-RPC 2.0 `Tools`, `Resources`, and `Prompts`) integrate into the platform as governed capabilities behind the `CapabilityGateway` rather than unvalidated runtime plugins.

#### 1. Transport & Network Egress Security
* **Production HTTP Transport Only:** Production deployments must use Streamable HTTP (`transport: { type: 'http', ... }`, supporting stateless MCP `2026-07-28` or explicit session reattachment) or SSE. `stdio` transports (`StdioClientTransport`) are prohibited in production worker fleets and restricted strictly to local developer sandboxes.
* **SSRF & Redirect Protection:** All remote MCP HTTP/SSE transports and OAuth metadata/token requests on Node.js workers must route through `createGuardedFetch()` with `redirect: 'error'` and connect-time DNS pinning to block private-network SSRF.
* **Transient Retries:** Configure `maxRetries` on `createMCPClient` *only* for idempotent, read-only MCP capabilities (`408`, `409`, `429`, `5xx`); never enable automatic transport retries for non-idempotent mutating tools.

#### 2. Tool-Definition Pinning ("Rug Pull" Defense) & Schema Governance
* **Cryptographic Fingerprinting:** At capability registration/approval time, compute and persist a baseline digest via `fingerprintTools(tools)` (covering tool name, title, description, and resolved input schema).
* **Pre-Execution Drift Gate:** Before exposing MCP tools to a model turn or executing a tool call, run `detectToolDrift(current, baseline)`. If `changed` or `added` tools are detected, fail closed, block execution, emit a security alert, and require administrative re-approval.
* **Explicit Zod Schemas:** Prefer explicit `schemas` (`inputSchema` and `outputSchema` validating `structuredContent`) over open-ended dynamic schema discovery so capability contracts remain strongly typed and auditable.

#### 3. OAuth Binding & Token Broker Integration
* **Issuer & Origin Allowlisting:** Enforce `validateAuthorizationServerURL` against an explicit tenant/platform allowlist of trusted OAuth issuers, pin `issuer` on confidential `clientInformation()`, and validate `callbackIssuer` (`iss`) during OAuth callbacks.
* **Atomic Shared Token Rotation:** When multiple Temporal workers share MCP OAuth credentials, implement `OAuthClientProvider.invalidateCredentials` using conditional/transactional database deletes matching `context.tokens` so concurrent refresh-token rotations do not clobber newer tokens.

#### 4. Untrusted Annotations & Approval Classification
* MCP server hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) are **untrusted metadata**. Map them conservatively into `CapabilityDescriptor` risk tiers: any tool lacking `readOnlyHint: true` (or flagged `destructiveHint: true`) requires RBAC verification and Human-in-the-Loop (HITL) approval before execution.

### MCP as a Standardized Capability Protocol vs. Bespoke Drivers
<!-- Source: incoming/MCP.md (Sections: Using MCPs vs. API Calls for External Services) -->

External **Model Context Protocol (MCP)** servers eliminate the need to write and maintain bespoke per-vendor SDK translation layers (e.g., separate GitHub, GitLab, and Bitbucket adapter codebases) by standardizing tool discovery and invocation over JSON-RPC 2.0.

#### 1. Role in `CapabilityGateway` Architecture
* **Protocol-Level Uniformity:** Rather than building custom driver mappings for every SaaS tool, the `CapabilityGateway` treats MCP as a standardized transport/adapter option alongside `HttpIntent` and `NativeAdapter`. Swapping providers (e.g., GitHub MCP vs. GitLab MCP) requires rebinding the capability endpoint rather than rewriting workflow or adapter code.
* **Reconciled Discovery Rule (No Blind `listTools()` Pass-Through):** Workflows must **not** call `listTools()` dynamically at runtime and pass unverified schemas directly to the LLM. Instead, MCP server capabilities are onboarded into the **Capability Registry** as versioned `CapabilityDescriptor` entries with pinned tool fingerprints (`fingerprintTools`), explicit risk classifications, and RBAC permission mappings; runtime calls verify `detectToolDrift` before execution.

#### 2. Token Custody Boundary (Internal Token Broker vs. External MCP Gateways)
* **Anti-Pattern Guardrail:** Do not offload enterprise OAuth tokens or regulated payloads (SOC-2, HIPAA, FINRA) to multi-tenant third-party SaaS MCP auth gateways (such as hosted Arcade.dev or Composio) unless deployed strictly single-tenant within our VPC under full compliance attestations.
* **Canonical Auth Pattern:** Credential custody, refresh-token rotation, and issuer pinning remain owned by the platform's internal **Token Broker**, which injects scoped short-lived credentials into the MCP transport (`authProvider` / headers) inside `toolExecutionActivity`.

### MCP Server Deployment Model, Lifecycle & Auth Brokering
<!-- Source: incoming/MCP.md (Sections: Mapping External Services to their MCP Endpoints, Auth Brokering for External Service MCPs) -->

#### 1. Stateless Ephemeral MCP Servers (Modern MCP `2026-07-28` Spec)
Enterprise MCP servers deployed for the platform must be **completely stateless and ephemeral**:
* **No Protocol Session Affinity:** Following the stateless MCP `2026-07-28` specification (which removes mandatory `Mcp-Session-Id` handshake state), MCP servers operate as pure request/response translation workers with zero internal workflow or conversation memory. All durable execution state lives in Temporal and PostgreSQL.
* **Production HTTP vs. Local `stdio`:** Production deployments connect exclusively to horizontally scalable Streamable HTTP MCP endpoints via `createGuardedFetch()`. Spawning `npx` / `stdio` child processes is prohibited in production pods to avoid process hoarding, memory leaks, and supply-chain risks; local `stdio` usage (dev-only) must enforce strict idle timeouts (2–5 minutes) and an explicit minimal environment allowlist (never spreading `...process.env`).

#### 2. Lazy On-Demand Connection & Capability Coverage Trade-Offs
* **Lazy Per-Step Instantiation:** Never eagerly initialize all MCP servers at workflow or dashboard startup. Open the MCP client connection lazily inside `toolExecutionActivity` only when a specific workflow step invokes that capability, and close it immediately in a `finally` block.
* **Read-Only Bias & Custom Capability Fill-In:** Many vendor-maintained MCP servers (especially observability platforms) expose only read-only context tools. When registering capabilities in the **Capability Registry**, verify whether mutating actions exist; implement targeted `HttpIntent` / `NativeAdapter` capabilities or internal stateless MCP microservices for required write/remediation actions.

#### 3. Token Broker & Backstage OAuth Integration
* **Zero LLM / Payload Credential Exposure:** Credentials are never passed to the LLM prompt or serialized into Temporal workflow histories.
* **Just-In-Time Credential Exchange:** Backstage's built-in Auth Providers (GitHub, GitLab, AWS, etc.) manage user OAuth grants. At tool execution time inside `toolExecutionActivity`, the **Token Broker** resolves the opaque grant reference into a short-lived, scope-minimized bearer token and injects it into the MCP HTTP `Authorization` header (or `OAuthClientProvider`), accompanied by pre-execution RBAC and policy checks.

### Per-Request Credential Injection for Stateless MCP Pools
<!-- Source: incoming/MCP.md (Sections: Stateless MCPs) -->

Because stateless MCP server pools (Streamable HTTP / MCP `2026-07-28`, deployed on horizontally scaled pods or serverless workers) retain zero user state or sticky session affinity between requests, every outbound MCP tool invocation must carry user-scoped authorization on the transport layer.

#### 1. Canonical Pattern: Transport-Level `Authorization` Headers
* **Per-Request Header Injection:** Inside `toolExecutionActivity`, the **Token Broker** resolves the caller's opaque grant reference into a short-lived bearer token and attaches it via HTTP transport headers (`Authorization: Bearer <token>`) on a transient `createMCPClient` (`transport: { type: 'http', fetch: guardedFetch, headers: ... }`).
* **Stateless Server Execution:** The receiving MCP server instance validates/uses the bearer token for that single JSON-RPC request, returns the response, and discards all request context—preventing cross-user session leakage and allowing instant load-balanced failover across pods.

#### 2. Anti-Pattern Guardrail: Never Inject Credentials into JSON-RPC `arguments`
* **Strict Prohibition:** Do **not** inject raw tokens or `auth` objects into a tool's JSON-RPC `arguments` payload (even as a proxy workaround for third-party servers that ignore HTTP headers). Tool arguments are routinely echoed in JSON-RPC error messages, LLM self-correction loops, and structured telemetry traces.
* **Legacy Server Adapter Rule:** If a third-party MCP server cannot read HTTP `Authorization` headers natively, wrap it behind an internal sidecar/adapter at the MCP service boundary that reads the verified HTTP header and translates it into the downstream process requirement outside the JSON-RPC argument schema.

### Authoring & Composing Custom Write-Capability MCP Servers
<!-- Source: incoming/MCP.md (Sections: Writing MCP Servers) -->

When official vendor MCP servers expose only read-only observability or discovery tools (e.g., reading Datadog logs/monitors without remediation actions), the platform fills capability gaps using lightweight custom TypeScript MCP servers built with `@modelcontextprotocol/sdk` and **Zod**.

#### 1. Custom MCP Server Authoring Standards
* **Declarative Zod Contracts:** Every custom MCP tool defines an explicit tool name, clear behavioral description, strict **Zod** input schema (`z.object({ ... })`), and structured output schema (`structuredContent`).
* **Stateless Streamable HTTP Deployment:** While `StdioServerTransport` may be used for local CLI/unit testing, production internal MCP servers must use stateless HTTP transport (`StreamableHTTPServerTransport`), deployed as horizontally scalable services behind internal mTLS/network policies.
* **Per-Request Header Auth (No Static Shared `process.env` Keys):** Internal write-capability MCP servers must extract short-lived, user/tenant-scoped credentials from incoming HTTP `Authorization` headers (injected by `toolExecutionActivity` via the **Token Broker**) rather than relying on global static `process.env` API keys, preserving per-caller audit attribution and least privilege.
* **Strict Error Narrowing:** Tool handlers return structured MCP error envelopes (`{ isError: true, content: [...] }`) using `unknown` error narrowing (`error instanceof Error`) without leaking stack traces or upstream credentials.

#### 2. Composing Vendor Read MCPs with Internal Write MCPs
* **Unified Capability Surface, Split Governance:** During `llmStepActivity`, read-only tools from a vendor MCP server and mutating tools from a custom internal MCP server are presented together as pinned schemas (`fingerprintTools`) so the model can plan multi-step workflows (e.g., *inspect active alerts -> propose monitor mute*).
* **Mandatory Approval Gate on Mutations:** Vendor read-only tools (`readOnlyHint: true` + registry allowlist) execute automatically inside `toolExecutionActivity`, whereas custom write tools (`mutating` / `destructiveHint: true`) pause workflow execution for RBAC verification and Human-in-the-Loop (HITL) approval before firing.

### AI SDK Tool Execution Taxonomy & Provider-Native Capabilities
<!-- Source: incoming/MCP.md (Sections: Available External Provider MCPs) -->

The platform categorizes all tools exposed to `ModelExecutor` across the four Vercel AI SDK tool archetypes, enforcing distinct governance and runtime boundaries for each:

| AI SDK Tool Type                   | Schema Owner                                                 | Execution Runtime                                         | Platform Governance & Sandbox Rule                           |
| :--------------------------------- | :----------------------------------------------------------- | :-------------------------------------------------------- | :----------------------------------------------------------- |
| **Function Tools**                 | Platform (`CapabilityDescriptor` + Zod)                      | Platform (`toolExecutionActivity` -> `CapabilityGateway`) | Canonical default for internal capabilities, `HttpIntent`, and `NativeAdapter` bindings; portable across all LLM providers. |
| **Dynamic Tools**                  | Runtime MCP / Registry Schema                                | Platform (`toolExecutionActivity` -> MCP Client)          | Used for vetted external MCP servers; requires `fingerprintTools` baseline pinning and `detectToolDrift` verification before invocation. |
| **Provider-Defined Client Tools**  | LLM Provider (e.g., Anthropic `bash`, `text_editor`, `apply_patch`, `computer`) | Platform-managed Sandbox                                  | Leverages model-native schema training while keeping execution under platform control. Must run inside ephemeral, isolated containers/VMs (never on host worker processes) with HITL approval for mutating actions. |
| **Provider-Executed Server Tools** | LLM Provider (e.g., Native Web Search/Grounding, Code Interpreter, Image Gen) | LLM Provider Cloud                                        | Bypasses `CapabilityGateway` execution; gated strictly by tenant `CapabilityPolicy` allowlists, provider BAA/DPA eligibility, and egress redaction. |

#### Cross-Provider Input Normalization & Marketplace Vetting
* **Input Normalization (`experimental_refineToolInput`):** When third-party or provider-defined tool schemas exhibit cross-model variance (e.g., emitting `""` vs. `null` for optional fields), normalize inputs deterministically via `experimental_refineToolInput` before validation, telemetry recording, and execution.
* **No Unvetted Marketplace Loading:** Third-party npm tool packages and public MCP marketplaces (e.g., Smithery, Pipedream) must undergo offline security review, explicit capability registration, and schema pinning prior to enablement—never dynamic runtime discovery.

### Uniform `ctx.tools.invoke` Dispatch via `CapabilityGateway`
<!-- Source: incoming/GRAPH_ORCHESTRATOR_INTEGRATION.md (Sections: Shared Memory in Backstage Backend Modules vs. Temporal Workers) -->

Step handlers invoke external capabilities through a uniform `ctx.tools.invoke(capabilityId, input)` facade:

* **No Hardcoded Worker `if/else` Tool Switches:** `ctx.tools.invoke` delegates directly to `CapabilityGateway`, which resolves `capabilityId` from the Capability Registry, enforces RBAC and HITL approval rules, exchanges `sessionGrantRef` via the **Token Broker** for a downstream provider token, and executes the target `NativeAdapter`, `HttpIntent`, or MCP capability.
* **Scrubbed Telemetry:** Tool invocation logs record `capabilityId`, `tenantId`, `workflowId`, and latency—never raw input payloads or credentials.

### Read-Only / Sandboxed Capability Guardrail inside Hypothesis Branches
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .addHypothesisFork(name, config)) -->

* **No Irreversible External Mutations in Speculative Forks:** Because every branch in `.addHypothesisFork()` executes concurrently prior to `merge` selection, steps inside hypothesis branches must restrict capability calls to read-only inspection (`readOnlyHint: true`), dry-run estimators, or isolated ephemeral sandboxes. Irreversible mutations (e.g., merging PRs, applying cluster rollouts) must execute *after* `merge` commits the winning plan to master state.

### Strict Logical Tenant Boundary Enforcement in `CapabilityGateway`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureCompliance(config)) -->

* **Fail-Closed Cross-Tenant Guard (`tenantIsolation: 'strict-logical'`):** On every `ctx.capabilities.*` / `ctx.tools.invoke` call, `CapabilityGateway` verifies that target resource attributes, Backstage entity refs, and Token Broker credential grants match the workflow's verified `ctx.tenant.id`. Any cross-tenant mismatch immediately aborts execution with a `TenantIsolationViolationError` and emits a high-severity security audit event.

### Per-Capability Rate-Limit Proxying in `CapabilityGateway`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureThrottling(config)) -->

* **Prefix & Exact Capability Matching:** `CapabilityGateway` resolves `capabilityRateLimits` rules by exact capability ID (`backstage:scaffolder.executeTemplate`) or namespace prefix (`backstage:scaffolder`, `github`), acquiring a distributed rate-bucket lease before executing outbound HTTP/MCP calls—preventing downstream `429 Too Many Requests` cascades.

### Distributed Capability Circuit Breakers in `CapabilityGateway`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: .configureResilience(config)) -->

> **Governing decision (ADR-014 / RFC-002):** CF-03 is resolved **against** this section: distributed three-state breakers in Redis/PostgreSQL scoped to `(tenantId, capabilityNamespace)` (Option E2) are **rejected**. Dependency health uses per-worker local cooldowns behind the `CooldownRegistry` port (Option E1), keyed by provider endpoint and credential profile — never per-tenant shared state; a cooling capability namespace is `retry_after`, not a terminal `CircuitBreakerOpenError` (Q4 — that error type is retired from platform contracts). The namespace failure-tracking logic below survives only as E1 local-cooldown classification input; rate-limit smoothing remains a separate `.configureThrottling` concern.

* **Three-State Distributed Breaker (`CLOSED` / `OPEN` / `HALF_OPEN`):** `CapabilityGateway` tracks consecutive downstream failures per capability namespace (`backstage:kubernetes`, `github`) in shared distributed state (Redis/PostgreSQL) scoped to `(tenantId, capabilityNamespace)`.
* **Fast-Fail Protection & Half-Open Probes:** Once failures reach `maxFailures`, the breaker transitions to `OPEN` for `resetTimeoutMinutes`, immediately rejecting outbound calls with `CircuitBreakerOpenError` (preventing cascading HTTP timeout stalls) before allowing controlled `HALF_OPEN` recovery probes after cooldown.

### Encapsulating Internal Backstage Plugin Calls Behind `CapabilityGateway`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.auth.getPluginRequestToken(options)) -->

* **Unified Internal Service Pattern:** Calls to internal Backstage plugins (such as `sonarqube-backend`, `catalog`, or `scaffolder`) should be registered as `HttpIntent` or `NativeAdapter` entries in the **Capability Registry** (`authStrategy: 'backstage-plugin-token'`). `CapabilityGateway` resolves base URLs via service discovery and injects the Token Broker's signed `Authorization: Bearer <token>` header automatically, keeping auth plumbing out of workflow step code.

### Tenant & RBAC Enforcement on Backstage Catalog Capabilities
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.catalog.getSystemDependencies(systemId)) -->

* **Caller-Scoped Catalog Visibility:** Whether invoked via `ctx.catalog.getSystemDependencies()` or `CapabilityGateway`, catalog queries propagate the triggering user's identity and `tenantId` so Backstage's Catalog permission policy (`catalog.entity.read`) filters out restricted or cross-tenant entities before returning results to the worker.

### Allowlisted Internal Plugin Discovery & SSRF Guardrails
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.discovery.getBaseUrl(pluginId)) -->

* **Plugin Allowlist Enforcement:** `ctx.discovery.getBaseUrl(pluginId)` and `HttpIntent` internal plugin routes validate `pluginId` against an explicit platform allowlist of registered Backstage services (`catalog`, `scaffolder`, `search`, approved domain plugins), failing closed on unknown identifiers.
* **Guarded Internal Transport:** Outbound requests to discovered internal plugin endpoints execute through `createGuardedFetch()` (with `redirect: 'error'` and internal cluster DNS validation) alongside Token Broker service credentials (`targetPluginId`).

### SSRF Host Allowlisting & Tenant Credential Isolation for `UrlReader`
<!-- Source: incoming/FLUENT_GRAPH_BUILDER.md (Sections: ctx.urlReader.readUrl(url)) -->

* **Mandatory Host Allowlist (`reading.allow`):** Before issuing any outbound request for `ctx.urlReader.readUrl(url)`, `CapabilityGateway` parses the URL and verifies the hostname against the tenant's approved SCM/artifact host allowlist, rejecting private IP ranges, link-local metadata endpoints (`169.254.169.254`), and non-HTTPS schemes via `createGuardedFetch()` (`redirect: 'error'`).
* **Tenant-Scoped Token Injection:** Rather than falling back to a shared global SCM token across tenants, `CapabilityGateway` resolves the tenant's or caller's SCM grant from the **Token Broker** for the matched host provider. **Principal-scoped SCM lookup (normative, additive; P5):** PR/CI lookups for `scm:verify-pull-request` and proof-card rendering execute strictly under the viewing/executing principal's SCM credentials (`RFC-201`) — never falling back to broader service-account tokens — bind to `(provider, repository, prId, candidateHeadSha, baseBranch, observedAt)`, and return non-enumerating denials so private repository existence is not leaked.

### Capability Response Caching via Backstage `CacheService`
<!-- Source: incoming/CACHE_MEMCACHE_AND_REDIS.md (Sections: Backstage APIs for Memcached and Redis, How to Use It Programmatically inside your Plugin) -->

* **Driver-Free Cache Injection:** Capability caching and rate-limit state inside `CapabilityGateway` must consume Backstage's injected `coreServices.cache` interface rather than importing raw Redis/Memcached drivers (`ioredis`, `redis`, `memjs`) directly.
* **Principal-Scoped Cache Keys:** Cache keys for read-only/idempotent capabilities must incorporate the capability ID, normalized input hash, and caller `tenantId` / `principalRef` (plus permission scope hash) so cached capability responses are never served across unauthorized principals.

### Backstage Extension Points & Blueprints for Pluggable Drivers
<!-- Source: incoming/ARCHITECTURE_FILE_LAYOUT.md (Section: Proposed File Architecture -- backstage-plugin-agent-node/src/extension-points & blueprints) -->

* **Decoupled Driver Registration (`core-node`):** Separate backend driver modules register implementations against typed extension points and blueprints exported by `backstage-plugin-agent-node`:
  * `platform-driver.extension-point.ts` / `platform-driver.blueprint.ts` — Observability, SCM, and IDP platform integrations.
  * `storage-driver.extension-point.ts` / `storage-driver.blueprint.ts` — Vector/retrieval backends (e.g., `pgvector`, Qdrant).
  * `security-driver.extension-point.ts` / `security-driver.blueprint.ts` — Secret/KMS providers (e.g., HashiCorp Vault, AWS KMS) backing the Token Broker and payload encryption.
* **Reconciliation Note:** Driver implementations registered via these blueprints must adhere to the `CapabilityGateway` boundary (structured `HttpIntent` specs or governed `NativeAdapter` handlers with PII/PHI validation from `utils/validation.ts`), preventing direct unredacted network egress or raw credential exposure.
* **Connections Framework Deferred (`DF-06`):** Driver static configuration and bootstrap-credential resolution must not be wired to Backstage's experimental `ConnectionsService` ([RELEASE-SCOPE §4, `DF-06`](../requirements/RELEASE-SCOPE.md#4-explicit-deferrals-df-xx)): its registry hard-codes 21 built-in connection types and external/custom `ConnectionType` registration is not yet a public Backstage API, so custom tools, LLM providers, and external vector databases cannot be configured under `connections` entries or resolved through the service, even when using static tokens. Keep every driver's static configuration and bootstrap-credential lookup behind the plugin-scoped `app-config.yaml` (`coreServices.rootConfig`) and the client/credential factory interface — with the Token Broker for dynamic/per-tenant credentials (per ADR-001 / RFC-201) — so `ConnectionsService` can later replace the factory internals without changing driver contracts.

### Reconciling `AgentContext` Primitives into Governed Capabilities — **OWN-07 resolved (three-tier classification)**
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: The Fluent Core Interface Engine — AgentContext) -->

> **Governing resolution (OWN-07 — resolved; see `RELEASE-SCOPE 3.1.PL-09`):** The open question "decide whether `ctx.catalog`, `ctx.search`, `ctx.urlReader`, etc. are capabilities" is closed. Authors retain the ergonomic `ctx.<domain>.<method>()` TypeScript API (`3.1.PL-09`); the three tiers below define execution and ownership. Subsystem 04 (this file) owns `CapabilityGateway` governance and built-in `platform.*` `CapabilityDescriptor` contracts ([RFC-400](../../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)); Subsystem 01 owns the author-facing `AgentContext` surface; Subsystem 02 owns Temporal Activity stub & worker-local semantics ([RFC-200](../../rfc/RFC-200-control-plane-worker-topology.md)).

* **Tier 1 — Built-In Governed Platform Capabilities (`ctx.catalog.*`, `ctx.search.*`, `ctx.urlReader.*`, `ctx.notifications.*`):** Modeled and executed as built-in `platform.*` capabilities routed through `CapabilityGateway` ([RFC-400](../../rfc/RFC-400-capability-governance-effects-and-delegated-authority.md)) inside Temporal Activities ([RFC-200](../../rfc/RFC-200-control-plane-worker-topology.md)). Execution enforces `CapabilityDescriptor` policies, `(tenantId, principalId)` anti-IDOR authorization ([RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md)), `RedactionEngine` output scanning ([ADR-008](../../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md) / [RFC-004](../../rfc/RFC-004-shared-redaction-policy-and-boundary-enforcement.md)), and `ArtifactSink` offloading ([RFC-501](../../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md)). Low-level infrastructure primitives sketched on the prototype `AgentContext` (`catalog.getEntity`, `catalog.getOwner`, `urlReader.readUrl`, `secrets.getScopedVaultSecret`, `discovery.getBaseUrl`) must be exposed to agents exclusively as registered `CapabilityDescriptor` entries mediated by `CapabilityGateway`:
  * **Backstage Catalog & Service Discovery:** Exposed as read-only native capabilities (`catalog:get-entity`, `catalog:get-owner`) that enforce caller RBAC (`PermissionsService`) and redact sensitive annotations before returning entity metadata to the LLM context.
  * **Secret Isolation:** Step handlers and LLM tools never call `getScopedVaultSecret()` directly; the Token Broker resolves credentials just-in-time inside the `CapabilityGateway` egress boundary.

* **Tier 2 — Control-Plane & Runtime Facades (`ctx.tools.invoke`, `ctx.permissions`, `ctx.auth`, `ctx.userInfo`, `ctx.cache`, `ctx.discovery`, `ctx.scheduler`, `ctx.observations`):** Typed workflow/activity runtime bridges (**not** LLM-selectable tools). They execute via Temporal Activities calling Backstage Core Services over authenticated internal RPCs ([RFC-200](../../rfc/RFC-200-control-plane-worker-topology.md), [RFC-201](../../rfc/RFC-201-identity-and-tenant-context.md), [RFC-501](../../rfc/RFC-501-execution-state-resume-and-memory-lifecycle.md), [ADR-012](../../adr/ADR-012-opt-in-goal-reconciliation-architecture.md)). Per-primitive execution semantics (activity-scoping, replay-safety, cache/scheduler/observations backings) are owned by Subsystem 02 in `02-durable-execution-engine.md`; this subsystem governs only the capability-facing dispatch via `CapabilityGateway` where applicable.

* **Tier 3 — Worker-Local Process Hooks (`ctx.lifecycle.addShutdownHook`, `ctx.health.flagLivenessFailure`):** Execute locally within the dedicated out-of-process Temporal worker container (`SD-02` / [RFC-200](../../rfc/RFC-200-control-plane-worker-topology.md)) rather than invoking Backstage control-plane probes. Subsystem 02 owns the worker-local execution semantics; these hooks are never LLM-selectable tools and never routed through `CapabilityGateway`.

### In-Memory `SecretEnvelope` & Driver-Scoped Credential Unwrapping
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: The Hardened Egress & Serialization Boundaries — Cryptographic Envelope Proxy (SecretEnvelope)) -->

To guarantee that plaintext credentials never cross into Temporal event history, LLM prompts, or structured logs, the Token Broker returns resolved secrets wrapped in an opaque in-memory `SecretEnvelope` inside the activity execution boundary:

* **Serialization-Safe Redaction (`toJSON` / `toString`):** Any accidental `JSON.stringify()`, string interpolation, or error serialization of a `SecretEnvelope` emits `[REDACTED_SECRET_REF_${referenceId}]` instead of the underlying secret material.
* **Authorized Driver Unwrapping (`revealSecretInternal`):** Only the `CapabilityGateway` egress executor (`HttpIntent` dispatcher or authorized `NativeAdapter`) can unwrap the plaintext value at the moment of outbound request signing.

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **Replace `Symbol.for(...)` with ECMAScript `#private` Fields + Unforgeable Lexical `Symbol()`:** In the prototype, `Symbol.for('secretValue')` and `Symbol.for('frameworkCapabilityDriverKey')` use the **global symbol registry**, meaning any third-party dependency or untrusted plugin code in the same Node.js isolate can call `Symbol.for('frameworkCapabilityDriverKey')` or `Object.getOwnPropertySymbols(envelope)` to extract the secret. Use a true ECMAScript `#secretValue` private field paired with a module-private (non-global) `Symbol()` or `WeakMap` token shared strictly between the Token Broker and `CapabilityGateway` egress executor.
2. **Never Pass `SecretEnvelope` Across Temporal Workflow/Activity Boundaries:** Because `SecretEnvelope.toJSON()` serializes to a redacted placeholder string, `SecretEnvelope` instances must **only** exist in-memory inside the activity worker process (resolved via Token Broker right before outbound execution)—never passed from a workflow into an activity payload.
3. **Add `util.inspect.custom` Trap:** Implement `[Symbol.for('nodejs.util.inspect.custom')]()` on `SecretEnvelope` returning `[REDACTED_SECRET_REF_${this.referenceId}]` so `util.inspect` or debug formatters never expose internal state.

### Secret Resolution Reconciliation (Compliance Checklist Item #3)
<!-- Source: incoming/ARCHITECTURE_WHITE_PAPER.md (Section: Core System Compliance Checklist — Item 3: Secret Token Handshakes) -->

* **Reconciliation Note:** While the legacy checklist references extracting secrets via `ctx.secrets`, our hardened capability architecture forbids exposing raw secret-fetching APIs (`ctx.secrets`) directly to agent step logic. Instead, declarative capability requirements trigger **Token Broker** resolution inside `CapabilityGateway` (`HttpIntent` / `NativeAdapter`), keeping credentials wrapped in `#private` `SecretEnvelope` instances solely inside the egress driver boundary.

### Layered Capability Policy Resolution Cascade (Least-Privilege Subagent Delegation)
<!-- Source: incoming/OPENCLAW_LESSONS.md (Section: OpenClaw Lessons Worth Applying to a Backstage IDP Platform — Layered Policy Resolution Over Flat RBAC) -->

> **Governing decision (ADR-007 / RFC-400):** SD-13 and the authority/security portion of OWN-06 are resolved. The ordered intersection cascade below is adopted with two refinements: kill switches sit above it at the absolute top of evaluation (live pre-dispatch re-check), and central platform policy is the mandatory floor that lower layers may only tighten. Monotonic privilege narrowing for subagents is normative via `ChildWorkflowDelegationSpec`.

* **Ordered Intersection Cascade:** Rather than evaluating tool availability from a flat static list, `CapabilityGateway` resolves allowed capabilities through an ordered, strictly narrowing intersection cascade:
  `Global Platform Policy` $\cap$ `Tenant / Compliance Tier` $\cap$ `Backstage PermissionsService & Entity Ownership` $\cap$ `Workflow / Agent Declared Requirements` $\cap$ `Sandbox / Subagent Scope`
* **Monotonic Privilege Narrowing:** Delegated child workflows or subagents can only receive a **subset** of the parent run's resolved capability descriptors and RBAC scopes—never escalating privileges beyond the initiating principal (`principalRef`).

### Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 2: Embedding-Guided Virtual Tool Clustering) -->

> **Permanently out of scope (`OOS-04`):** The following clustering design is retained only as historical exploration. It creates no launch or post-launch requirement; [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md) and [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md) prohibit semantic tool clustering and vector pre-filtering of tool registries.

A historical design proposed adapting VS Code Copilot Chat's embedding-guided clustering to reduce tool-schema prompt pressure when many capabilities are registered:

* **Registration-Time Embedding & Cosine-Similarity Clustering:**
  * When `CapabilityDescriptor` definitions are registered or updated, the capability registry computes vector embeddings from each capability's name, description, and domain tags, groups semantically related capabilities via cosine similarity (e.g., `observability_tools`, `scaffolder_actions`, `k8s_diagnostics`, `finops_queries`), and synthesizes a concise group summary per cluster.
* **Runtime Query Pre-Activation & On-Demand Expansion:**
  * At turn initialization (`before_prompt_build`), the runtime embeds the active user/step intent to pre-activate the top-$k$ most relevant capability clusters with their full typed input schemas, while exposing remaining authorized clusters as lightweight **virtual group descriptors**.
  * If the model determines it needs a capability outside the pre-activated set, invoking the virtual group expansion tool dynamically hydrates that cluster's concrete `CapabilityDescriptor` schemas on the next step (`prepareStep` in AI SDK 7).

#### Reconciliations & Hardening Notes (Prototype vs. Target Standard)
1. **RBAC Filtering *Before* Cluster Rendering & Expansion:** Virtual tool clusters must be computed or filtered **after** resolving the caller's layered capability policy (`PermissionsService` + tenant/workflow allowlist). Never expose virtual group names, summaries, or schemas for capabilities the initiating `principalRef` is not authorized to inspect or invoke, and re-verify RBAC when a virtual cluster is expanded mid-run.
2. **Deterministic Cluster Caching & Prompt-Cache Stability:** Cache precomputed capability embeddings and cluster assignments keyed by `(capabilityRegistryVersionHash, tenantId)` so deterministic cluster ordering preserves LLM prompt prefix caching across turns.

### Distillation Subagent Capabilities & Raw Artifact Offloading
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 7: Noise-Filtering Execution Subagents (execution_subagent)) -->

* **Subagent-Backed `CapabilityDescriptor` Pattern:** High-verbosity diagnostic integrations (Kubernetes logs, Terraform plans, CI traces) expose a structured `CapabilityDescriptor` whose execution handler runs a bounded distillation loop, writes the full raw output to `ArtifactSink`, and returns only the compact summary + `artifactId` pointer to the calling workflow.
* **Semantic Inspection Consumer Boundary:** If a run needs relevance-ranked evidence from that raw artifact, it invokes the RFC-500 large-output inspection Activity with an opaque `ArtifactRef` (or separately bounded inline text). The Activity returns bounded top-k chunks only; it never returns the full artifact to Temporal history and never promotes the content to Mem0 implicitly.

### Predicate Verifiers for Stop Hooks (`CapabilityGateway` Post-Conditions)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 9: Loop-Control Guardrails and Stop Hooks) -->

* **Deterministic Read-Only Verifiers:** Stop Hooks execute through governed, read-only `CapabilityDescriptor` **predicate verifiers** (e.g., `catalog:validate-entity`, `scm:verify-pull-request`, `k8s:check-rollout-ready`) rather than ad-hoc network scripts, ensuring post-condition checks respect caller RBAC, emit structured pass/fail evidence, and never mutate state during verification. **`scm:verify-pull-request` tuple & drift (normative, additive; P5):** the verifier binds to `(provider, repository, prId, candidateHeadSha, baseBranch, observedAt)` — never matching by branch name alone — distinguishes `pr_found`, `checks_passed`, `approved`, `merged`, `deployed`, and surfaces `stale` (`headSha !== candidateHeadSha` or changed `baseBranch`) and `refresh_failed` separately from `no_checks`, under the executing principal's SCM credentials (`RFC-201`) with non-enumerating denials.
* **Caller-executed vs. gateway-executed provenance boundary (normative, additive; P2):** the provenance of every tool result is explicit. `GATEWAY_VERIFIED_RECEIPT` means the result was produced by server-side `CapabilityGateway`/`toolExecutionActivity` execution and is the only provenance trust tier admissible as evidence. `UNTRUSTED_CLIENT_RESULT` means a caller-executed tool output submitted by the client/caller. `UNTRUSTED_CLIENT_RESULT` values MUST NEVER satisfy mutating post-conditions, `Stop Hook` verification gates, or `3.3.PL-09` completion evidence — only `GATEWAY_VERIFIED_RECEIPT` records may do so. Any caller-executed tool handoff that is permitted at all (client-proposal results only, never a substitute for gateway execution) MUST bind to a persisted handoff record `(runId, attemptId, callId, principalId, expectedSchema, expiresAt)`; the server MUST reject duplicate, schema-mismatched, expired, or post-revocation (post `PermissionsService`/credential revocation) submissions, and every returned payload MUST pass `RedactionEngine` / data-classification policy (`ADR-008`/`RFC-004`) before entering history, `RunStore`, or the LLM loop.

### Intent-Scoped Capability Narrowing
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 10: Context-Aware Intent Routing (IIntentService) Before Loop Entry) -->

* **Profile-Bound Toolsets:** Each resolved intent handler (`@catalog`, `@scaffolder`, `@ops`) defines an explicit upper-bound list of allowed `CapabilityDescriptor` IDs, intersected with the caller's `PermissionsService` grants and layered capability policy cascade before prompt compilation.

### Untrusted External Input Gates & Ephemeral Workspace Sandboxing
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 11: Workspace-Level Sandboxing & Untrusted Input Gates) -->

Because an enterprise Backstage IDP continuously ingests external telemetry—Jira tickets, GitHub issues/PR comments, PagerDuty alerts, and Sentry stack traces—the capability layer enforces strict provenance gates and execution isolation modeled on VS Code Copilot's cloud/local sandboxing:

* **Write-Access Trigger Gatekeeping (Indirect Prompt-Injection Defense):**
  * External events authored by unauthenticated users or actors lacking verified write/maintainer access on the target Backstage Catalog entity or source repository are **quarantined or restricted strictly to read-only triage profiles** by default.
  * Never allow an external webhook or untrusted third-party payload to trigger a workflow holding write credentials (`CapabilityDescriptor` with `mutating: true`) without verified principal provenance and human approval.
* **Ephemeral Per-Workflow Execution Sandboxes (normative, additive; P4):**
  * Any capability performing code generation, repository checkout, patch application, or CLI/build execution runs inside an **ephemeral, per-run and per-attempt isolated `/workspace` sandbox** (container or isolated git worktree) — strict per-run/per-attempt filesystem isolation with no shared cross-run or cross-principal persistent workspaces in V1. Sandbox verification evidence records `sandboxImageDigest` (the container image digest pinned in the `EnvironmentProfile`), `baseRevisionDigest` (`baseCommit`), and `workspaceDiffDigest` (digest of the resulting workspace diff/candidate) alongside the existing `(baseDigest, candidateDigest, environmentProfileId)` provenance:
    * **Filesystem Containment:** Pre-execution `fs.realpath` symlink/path traversal validation (`assertSandboxPath`) strictly confining reads/writes to the ephemeral `/workspace`.
    * **Network Egress Control:** Outbound network access restricted to approved `CapabilityGateway` endpoints (no arbitrary internet egress).
    * **Short-Lived Scoped Credentials:** Token Broker mints minimal-scope, short-TTL credentials (e.g., single-repo GitHub installation tokens) solely at execution time inside the driver boundary, destroyed immediately upon sandbox teardown.

### Two-Phase Mutating `CapabilityDescriptor` Contracts (`stage` / `commit` / `compensate`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 12: Two-Tier Edits & Reversible Workspace Checkpoints) -->

* **Reversible Capability Metadata:** Mutating capabilities (`mutating: true`) declare whether they support:
  * **`preview` / `stage` mode:** Emits a structured diff/dry-run artifact into `ArtifactSink` for human or Stop-Hook inspection before mutation.
  * **`preMutationSnapshot` capture:** Returns deterministic baseline identifiers (`baseSha`, `resourceVersion`, `etag`, or snapshot `artifactId`) required to undo the mutation.
  * **`compensate` descriptor:** Optional idempotent rollback capability invoked during automated Stop-Hook failure recovery or human-triggered step rollback.

### `CapabilityGateway` Upstream Rate-Limit Normalization & Proactive Throttling
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 18: Rate-Limit Velocity vs. Quota Exhaustion Classification) -->

* **Header-Aware Error Normalization (OWN-10 resolved):** `HttpIntent` and `NativeAdapter` executors inspect upstream `429` responses, parse standard `Retry-After` / `X-RateLimit-*` headers to distinguish transient burst throttling from account/quota exhaustion, and update per-capability/per-tenant distributed rate-limit counters in `coreServices.cache` so concurrent workflows throttle proactively before hitting upstream bans. **Normalizing into the canonical `PlatformError` envelope (Subsystem 07 owns the taxonomy; `07 §Canonical PlatformError Envelope & Quota-vs-Throttling Contract (OWN-10 resolved)`; `code` = stable machine & i18next key per `ADR-009`):** throttling maps to `{ code: 'RATE_LIMITED', disposition: 'retryable_backoff', httpStatus: 429, retryAfterMs }` (honours `Retry-After`, retries never count against the logical failure budget nor trigger saga compensation per `RFC-400`); quota/budget exhaustion maps to `{ code: 'QUOTA_EXCEEDED' | 'FINOPS_BUDGET_EXCEEDED', disposition: 'non_retryable' | 'budget_exhausted', httpStatus: 429 | 402 | 403 }` (halts immediately per `RFC-005` / `ADR-012`). `TransientProviderError` is the legacy name for the retryable arm — emit `PlatformError` at this boundary, never raw provider errors.

### Graph-Aware Backstage Catalog & Symbol-Indexed Capabilities
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 20: AST-Aware Semantic Code Search & Symbols Over Raw grep) -->

Modeled on VS Code Copilot Chat's preference for LSP/Tree-sitter symbol indexes (`list_code_usages`, `get_document_symbols`) over blind multi-turn regex `grep` searches, the capability registry exposes **structured, graph-aware Backstage Catalog and symbol capabilities** as first-class read-only `NativeAdapter` tools:

* **Deterministic Catalog Graph Traversal Tools:**
  * `catalog:get-entity-relations` — Resolves direct upstream/downstream relations (`dependsOn`, `dependencyOf`, `providesApi`, `consumesApi`, `ownedBy`, `partOf`) for a target `entityRef` in a single query.
  * `catalog:find-consumers-of-api` — Identifies all `Component` and `System` consumers of a given `API` entity along with owner team metadata and lifecycle status.
  * `catalog:resolve-system-topology` — Returns a bounded subgraph (`maxDepth` capped, e.g., `3`) of components, APIs, and resources belonging to a `System` or `Domain`, eliminating dozens of exploratory repository searches.
* **AST / Symbol-Aware Code Navigation (When Repository Inspection Is Required):**
  * For repository-level workflows inside ephemeral `/workspace` sandboxes, expose structured symbol/AST lookup capabilities (definition/reference/signature queries) alongside bounded file reads so agents locate exact interfaces in one hop rather than burning turns on noisy full-repo regex scans.
* **Hardening Note (normative, under `3.5.PL-06` Catalog direct APIs):** Every node and edge returned by Catalog graph traversal tools (`catalog:get-entity-relations`, `catalog:find-consumers-of-api`, `catalog:resolve-system-topology`) must be verified through Backstage's `PermissionsService` (`catalog.entity.read` under `RFC-201`) on **both the origin entity and every traversed neighbor/edge** using the initiating `principalRef` and `tenantId` (`(tenantId, principalId)`), with `RFC-201` / `RFC-400 §2.3` (cited as `RFC-400:254`) non-enumerating semantics: unauthorized neighbors/edges are omitted (never leaked via transitive relation edges, existence, or counts) and an unreadable origin returns a non-enumerating denial. Returned nodes/edges are redacted of sensitive annotations before entering LLM context.

### Fuzzy Patch Matching & Inline Post-Edit Diagnostic Hooks (`get_errors` Pattern)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 21: Fuzzy Patch Matching & Diagnostic Self-Correction Loops (get_errors)) -->

Modeled on VS Code Copilot Chat's whitespace-tolerant file patching paired with immediate post-edit `get_errors` compiler/linter feedback, workspace file-editing capabilities attach **inline deterministic schema and policy validators** directly to the write tool's post-execution hook:

* **Whitespace-Tolerant Patch Application:**
  * File-mutation tools inside ephemeral `/workspace` sandboxes support normalized whitespace/indentation fuzzy matching (constrained to unique unambiguous match blocks with `fs.realpath` containment) so minor indentation drift does not fail patch application.
* **Synchronous Inline Schema & Policy Post-Hooks:**
  * Immediately after writing or patching declarative infrastructure artifacts inside the sandbox, the capability executes targeted deterministic validators and appends structured diagnostics directly to the tool return payload:
    * `catalog-info.yaml` — Backstage Software Catalog entity schema & well-known annotation validator.
    * Kubernetes manifests / Helm `values.yaml` — `kubeconform` / YAML schema validation.
    * Terraform HCL (`*.tf`) — `terraform fmt -check` / `terraform validate` (offline/no-network mode).
    * GitHub Actions / CI workflows & compliance policies — **OPA / Conftest** policy-as-code checks.
* **Hardening Note:** Post-edit validators must execute strictly offline inside the isolated `/workspace` sandbox with bounded CPU/time budgets and zero network egress or secret access, preventing maliciously crafted YAML/HCL templates from triggering external provider downloads or remote code execution during validation.

### Canonical `CapabilityDescriptor` Schema Ingestion & MCP Schema Hygiene
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 23: Strict Tool Schema Sanitization & Provider Normalization) -->

* **Registration-Time Schema Validation & Local `$ref` Resolution:** All internal `CapabilityDescriptor` definitions and externally discovered MCP tools are validated at registration time, resolving local `#/$defs/...` references purely in-memory (**strictly forbidding remote HTTP/file `$ref` fetching** to eliminate SSRF) and caching normalized per-provider schema variants keyed by `(capabilityId, schemaHash, providerFamily)`.

### Pack-Scoped Virtual Tool Cluster Registration
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 24: Bundled "Agent Plugins" as Versioned Capability Packages) -->

> **Permanently out of scope (`OOS-04`):** Virtual tool-cluster affinity and embedding-guided grouping are historical only. Capability packs may retain deterministic namespacing and authorization metadata, but no semantic tool router, vector cluster registry, or vector pre-filter may be built from them.

* **Namespaced Capability IDs & Deterministic Pack Metadata:** Capabilities contributed by an `AgentCapabilityPack` are automatically prefixed (`<packId>:<capabilityName>`) to prevent cross-pack collisions. Any former cluster-affinity hints are non-normative historical metadata under `OOS-04` and must not be consumed for embedding-based grouping.

### `CapabilityGateway` Post-Execution Output Redaction Gate
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 27: Multi-Pass Secret & Credential Redaction Pipeline) -->

> **Governing decision (ADR-008 / RFC-004):** BD-09 / OWN-03 are resolved. This gate is the tool-output adapter of the shared `RedactionEngine`: driver `RedactionRuleManifest` `structuredPaths` + global rules run on raw tool responses before Temporal history or `ArtifactSink` offload, and outbound tool arguments are validated/scrubbed before dispatch. Subsystem 04 owns the adapter; subsystem 07 owns detection policy.

* **Mandatory Egress Normalization:** Every `HttpIntent` and `NativeAdapter` result passes through `CapabilityGateway`'s output redactor before returning to Temporal workflow history or the LLM loop—ensuring Kubernetes Secrets metadata, CI environment dumps, and upstream error headers are scrubbed at the tool boundary.

### Typed Extension Seams, Optional UX vs. Mandatory Policy & Mediated Actions (normative, Extensibility Finding #6; `3.4.PL-02`, `RFC-400`; no new ADR/RFC, no renumbering; launch scope unchanged)

> **Normative — typed seams at the capability boundary, mandatory controls fail closed (Extensibility Finding #6; no new ADR/RFC, no renumbering):** tool/input/output extension seams at `CapabilityGateway` (`3.4.PL-02`) MUST be explicit typed seams declaring ordering, scope (per-turn vs. per-provider-call vs. per-completion), data visibility, version, concurrency, and failure semantics. Seam instances MUST remain stateless per request — no request-scoped state on shared module/singleton instances — and transforms invoked across tool-loop hops or retries MUST be idempotent. A completed-message outlet MUST NOT be treated as retroactive protection for already-streamed tool or model output (see `02 §Typed Extension Seams…` `BD-09` streaming egress rule); `BD-09`'s implementation choice remains open.

* **Optional UX vs. mandatory policy (normative):** optional UX/formatting transforms at the gateway are strictly separate from mandatory security/compliance controls. Governed subjects/users MUST NOT be able to toggle off mandatory controls, and mandatory hooks MUST **fail closed** (abort/block the tool invocation, typed non-retryable) when unavailable or throwing — never log and proceed.
* **Every-hop tool boundary enforcement (normative, `3.4.PL-02`):** `CapabilityGateway` MUST enforce mandatory checks on tool inputs *and* outputs at every invocation — including tool-loop continuations after tool results arrive, retries, and non-chat / API / automated entry points identically to interactive chat — before returning data to Temporal history (`RunStore`, `RFC-501`) or the LLM loop. No inlet-only or completion-only transform satisfies this invariant.
* **Mediated actions & events (normative, `RFC-400`):** any UI message action (`3.6`) or `EventBroker` / lifecycle handler that triggers a tool invocation or other side effect MUST route through `CapabilityGateway` and the full authentication, RBAC/ACL, Temporal durable execution, approval (`sendApprovalRequest`), and audit pipeline — privileged writes MUST never execute directly in UI/event callbacks bypassing the gateway.

### Canonical Resource-Key Metadata on Read Capabilities
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 28: Per-Turn Tool Result Deduplication & Reference Handles) -->

* **Deduplication Eligibility Hints:** Read-only `CapabilityDescriptor` definitions (`mutating: false`, `idempotentRead: true`) declare canonical resource-key parameters (e.g., `entityRef`, `namespace/deployment`, `repo/prNumber`) so `CapabilityGateway` emits deterministic deduplication keys alongside every tool execution result.

### Three-Tier Capability Side-Effect Risk Classification (`READ` | `REVERSIBLE_STAGE` | `DESTRUCTIVE_MUTATION`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 29: Interactive vs. Autonomous Terminal & Tool Risk Classification) -->

> **Governing decision (ADR-007 / RFC-400):** CF-09 / BD-07 are resolved. This three-tier enum is superseded as a normative taxonomy by the orthogonal `CapabilityDescriptor` base fields: `READ` → `effect: 'read'`; `REVERSIBLE_STAGE` → `effect: 'write'` + `reversibility: 'reversible'` + `twoPhase.stage`; `DESTRUCTIVE_MUTATION` → `effect: 'write'` + `reversibility: 'irreversible' | 'unknown'` + policy-evaluated `riskFloor`. Environment-aware elevation is a policy rule over governed context attributes, not a reclassification.

Rather than treating tool authorization as a binary all-allow or all-prompt toggle, every registered `CapabilityDescriptor` declares an explicit **side-effect risk classification** (modeled on VS Code Copilot Chat's command risk classification):

| Risk Tier                  | Side-Effect Profile                                          | Default Execution Policy                                     | Examples in Backstage IDP                                    |
| :------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| **`READ`**                 | Pure read-only inspection (`GET`, catalog/metric queries)    | **Autonomous** (runs immediately subject to `PermissionsService` read RBAC) | `catalog:get-entity`, `k8s:get-pod-logs`, `finops:query-spend` |
| **`REVERSIBLE_STAGE`**     | Ephemeral workspace edits, dry-runs, or non-destructive proposals (PRs, draft issues) | **Autonomous with Checkpoint** (captures pre-mutation baseline in `CheckpointStore` and runs inline schema/OPA validators) | `scm:open-pull-request`, `terraform:plan`, `catalog:stage-patch` |
| **`DESTRUCTIVE_MUTATION`** | Live infrastructure/production state mutation, secret/RBAC changes, or irreversible external writes | **Mandatory Approval Gate** (suspends execution until an authorized owner signs off) | `k8s:scale-deployment`, `terraform:apply`, `argocd:sync-prod`, `pagerduty:page-oncall` |

* **Environment-Aware Risk Elevation:** Capabilities targeting production entities (`spec.lifecycle: production` or `prod` environment tags) automatically elevate from `REVERSIBLE_STAGE` to `DESTRUCTIVE_MUTATION` when policy requires strict production change control.

### Dual-Channel Capability Output (`llmContent` vs. `uiDetails`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 32: Typed Streaming Response Parts (ChatResponsePart Protocol)) -->

* **Structured Card Payloads:** `CapabilityGateway` results separate bounded text/JSON for the model (`llmContent <= 4,000 tokens`) from strongly typed UI presentation payloads (`uiDetails`, e.g., Kubernetes pod health tables, Catalog entity metadata, staged diffs) routed directly into `AgentStreamPart` SSE frames.

### Multi-Repository Sandbox Isolation & Entity-Qualified Tool Inputs
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 33: Multi-Root Workspace & Cross-Repo Context Disambiguation) -->

* **Entity-Partitioned Workspace Roots (`/workspace//<namespace>/<name>/`):** When a single run checks out multiple repositories inside an ephemeral workflow sandbox, each repository is mounted under an entity-qualified subdirectory (`assertSandboxPath` enforced) and file/git capabilities require an explicit `entityRef` parameter—eliminating ambiguous relative path mutations across services.

### `CapabilityGateway` Record-and-Replay Interceptor Hook
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 34: Deterministic Trajectory Replay & Simulation Harnesses (*.stest.ts)) -->

* **Non-Invasive Egress Interception:** `CapabilityGateway` exposes a pluggable `CapabilityTransportInterceptor` used exclusively in test/eval environments to serve deterministic JSON fixture responses keyed by `(capabilityId, normalizedArgsHash)`—allowing full `PermissionsService` RBAC, Zod schema validation, and output redaction pipelines to execute identically in CI without live network egress.

### Mandatory `AbortSignal` Contract Across `CapabilityGateway` Executors
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 35: Cooperative Cancellation Tokens (CancellationToken) Propagated Down to Tools) -->

* **Cooperative Subprocess & Transport Teardown:** Every `HttpIntent` and `NativeAdapter` execution context receives a non-optional `signal: AbortSignal`:
  * **HTTP & MCP Transports:** Passes `signal` to `fetch()` and MCP HTTP/SSE/stdio client calls so in-flight upstream requests abort cleanly on cancellation.
  * **Sandboxed Child Processes (Terraform, CLI, Validators):** Attaches `signal.addEventListener('abort', ...)` to send `SIGTERM` to the child process group, escalating to `SIGKILL` after a bounded grace period (e.g., `5s`), followed by deterministic `/workspace` sandbox cleanup.

### Tool-Call Self-Healing & Zod Schema-Diff Feedback Middleware
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 37: Tool-Call Self-Healing & Malformed JSON Repair Middleware) -->

Modeled on VS Code Copilot Chat's tool-execution validation and self-healing layer, `CapabilityGateway` wraps every Backstage action and MCP tool invocation in a **deterministic coercion and structured schema-diff error-feedback middleware** before dispatching to `HttpIntent` or `NativeAdapter`:

* **Safe Coercion & Domain Normalization (Read & Reversible Capabilities):**
  * Performs deterministic, lossless coercion on safe primitive types (e.g., numeric strings `"3"` -> `3` for `z.number()`, boolean strings `"true"` -> `true`, single-element normalization where configured) and normalizes Backstage entity references (`Component:default/Foo` -> `component:default/foo`).
  * **Hardening Rule:** Silent coercion is **strictly disabled** for `DESTRUCTIVE_MUTATION` capabilities and cryptographic/approval identifiers (resource IDs, target environments, replica counts on production mutations)—requiring exact schema adherence or explicit LLM correction.
* **Actionable Schema-Diff Tool Error Payloads:**
  * When `zodSchema.safeParse(rawArgs)` fails, `CapabilityGateway` **does not throw an unhandled exception** that aborts the activity or triggers a Temporal retry. Instead, it returns a structured `isError: true` tool result containing:
    * Exact failing field paths (`issues[].path`), received type/value summary, and expected type/constraints (`expectedType`, `enumValues`, `formatHint`, `example`).
    * Redacted input echo (passing raw arguments through the PII/Secret scrubber first so malformed secret pastes are never reflected raw into tool history).
* **Consecutive Validation Failure Circuit Breaker:**
  * Tracks consecutive schema-validation failures per `(turn, capabilityId)` (capped at `3` attempts); if the model repeatedly fails to satisfy the schema, `CapabilityGateway` escalates to a non-retryable `TOOL_SCHEMA_UNRECOVERABLE` error so the loop cannot spin indefinitely.

### Mandatory Provenance `trustTier` Metadata on `CapabilityDescriptor`
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 38: Explicit Trust Boundaries & Untagged External Data Wrapping) -->

* **Capability-Level Trust Stamping:** Every `CapabilityDescriptor` declares a static `trustTier` (`'verified_catalog' | 'untrusted_external'`, defaulting to `'untrusted_external'` for all external HTTP intents, MCP servers, log readers, and ticket/chat integrations). `CapabilityGateway` attaches this verified provenance tag to every tool output envelope before handing it to the prompt renderer.

### Capability-Aware Follow-Up Eligibility Filtering
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 40: Speculative Next-Step Suggestions (ChatFollowupProvider)) -->

* **Permission-Checked Action Hints:** When `ChatFollowupProvider` proposes a next step tied to a registered `CapabilityDescriptor`, `CapabilityGateway` verifies that the capability passes the caller's layered policy cascade (`Global -> Tenant -> PermissionsService -> Workflow`) before including the chip in the outbound `AgentStreamPart`.

### Session-Start `CapabilityNegotiation` Handshake
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 42: Graceful Feature Degradation & Capability Negotiation) -->

* **Dynamic Active-Descriptor Resolution:** At session initialization, `CapabilityGateway.negotiateSessionCapabilities({ tenantId, principalRef, workflowRequirements, modelCapabilities })` evaluates plugin liveness, tenant allowlists, `PermissionsService` grants, and model tool-calling limits (e.g., max tools per request) to emit an immutable `NegotiatedCapabilitySet` pinned for the session.

### Capability Concurrency Partitioning & In-Batch Request Coalescing
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 44: Read-Only vs. Mutating Tool Partitioning for Parallel Execution) -->

* **Safe Parallelism Metadata:** `CapabilityDescriptor` classifies `READ` capabilities as concurrency-safe (`parallelSafe: true` by default, overridable to `false` for rate-sensitive legacy APIs), while `REVERSIBLE_STAGE` and `DESTRUCTIVE_MUTATION` descriptors default to `parallelSafe: false` and execute exclusively in serialized order.

### Non-Overridable Top-of-Cascade Kill-Switch Evaluation
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 46: Enterprise Policy & Admin Governance Hooks (Org-Level Kill Switches)) -->

* **Pre-Execution Policy Check (`CapabilityGateway`):** Even if a capability was allowed during session-start negotiation, `CapabilityGateway` re-evaluates active org/tenant kill-switch flags (via low-latency `coreServices.cache` with fail-closed fallback) immediately prior to executing every `HttpIntent` or `NativeAdapter`. Blocked calls return a non-retryable `POLICY_DISABLED_BY_ADMIN` error and emit an audit event.

### Token-Aware Chunked Reading & Line-Indexed Windows (`read_file` / `read_artifact_window`)
<!-- Source: incoming/COPILOT_CHAT_LESSONS.md (Section 47: Token-Aware Chunked File Reading & Line-Indexed Windows) -->

To prevent large artifacts—such as 5,000-line Kubernetes pod logs, Terraform state diffs, OpenAPI specifications, or multi-page TechDocs files—from exhausting context budgets while avoiding tiny 20-line reads that waste LLM turns, `CapabilityGateway` standardizes **token-aware line-indexed windowed pagination** (modeled on VS Code Copilot Chat's `read_file` tool):

* **Canonical Windowed Reader Parameters & Output Format:**
  * **Input Parameters:** `{ targetRef | artifactId | path, startLine?: number, endLine?: number, maxTokens?: number }` (with a default adaptive window of ~`250` lines capped at `<= 4,000` tokens).
  * **Metadata Header:** Every response begins with an explicit range summary (`Showing lines 100–350 of 1,420 (24.6% of document) — artifactId: art_98f2a`), giving the model exact total document bounds so it can jump directly to relevant sections.
  * **Line-Numbered Content Formatting:** Lines are prefixed deterministically (`142 | const router = ...`), enabling unambiguous line-range references for downstream fuzzy patch edits (`get_errors` pipeline) and root-cause citations.

### Typed Purpose-Specific Read Capabilities — No Shell-Shaped `kb_exec`
<!-- Hardening: Agentic Retrieval Tools (RFC-500 windowed reads, 04#L1407) -->

* **Standardize on typed, read-only, schema-validated retrieval capabilities only:** `discover_sources`, `search_passages` (author surface `ctx.search.query`), `find_exact_text`, and `read_source_window`. `read_source_window` supports character `offset`/`maxChars` and line-range `startLine`/`endLine` pagination over `04#L1407` / `RFC-500` (`ArtifactSink` windowed-read contract: bounded, line-numbered, redacted slices — never full-artifact returns). All four are `effect: 'read'`, `trustTier` untrusted-data framed, and routed through `CapabilityGateway` (`RFC-400`).
* **Explicitly reject shell-pipeline tools (`kb_exec`):** no generic shell/exec capability that requires custom shell parsers, regex pipelines, or `grep`/`cat`/`sed` composition. Shell-shaped tools blur capability boundaries, bypass schema validation, and cannot enforce per-call budgets or provenance. Equivalent needs are served by the four typed capabilities above.
* **Per-call and per-run budgets (normative):** every retrieval capability declares and enforces `maxScanFiles`, `maxMatches`, `maxChars`, a latency/wall-clock cap, and per-run call-count caps. Exceeding a budget fails cleanly with narrowing guidance (typed `PlatformError`, 07) — never silent truncation.
* **Bounded-result pagination fields (every bounded result):** return explicit `truncated: boolean`, `scannedCount: number`, and `nextCursor` / `nextStartLine` (whichever applies) so the model can page deterministically. `read_source_window` returns `nextStartLine`; `search_passages`/`find_exact_text` return `nextCursor`.
* **Untrusted-data framing & provenance:** wrap all retrieved passages, exact-text matches, and windowed reads in untrusted-data framing carrying source provenance (`sourceId`, `artifactRef`/`documentRef`, `contentHash`, line/char range). `PolicyEvaluator` (`RFC-400`) and HITL approval gates are strictly independent of prompt delimiters — delimiters/framing are presentation only and never constitute authorization.

### Strict Scope Intersection, Per-Call Reauthorization & Provider Egress Gate
<!-- Hardening: Scope Intersection (RFC-200 / RFC-201 / RFC-400 / ADR-008) -->

* **Effective retrieval scope computed on every call (normative):** `effectiveScope = selectedScope ∩ workflowAllowlist ∩ tenantPrincipalAcl ∩ providerDataPolicy`. No earlier snapshot may be reused across calls.
* **Empty `selectedScope` semantics are workflow-declared:** workflows (`RFC-200`) declare explicitly whether an empty `selectedScope` resolves to `none` (default for governed workflows) or `all_authorized`. An omitted/null model argument **never** widens an active `selectedScope`; out-of-scope IDs are denied (non-leaking error).
* **Per-call reauthorization:** re-authorize source/document read access (`RFC-201`) on **every** `search_passages`, `find_exact_text`, and `read_source_window` call — including excluding/denying a revoked file inside an otherwise accessible collection (mid-session revocation takes effect immediately).
* **Four-state provenance recording:** every retrieval call feeds the per-turn/run `RunStore` (`RFC-501`) source sets `availableSources`, `selectedSources`, `retrievedSources`, and `promptIncludedSources` (plus `omissions[]` such as `PROVIDER_DATA_POLICY_EXCLUDED`) — see 05 §Four-State Source Provenance and 06 §Four-State Source Provenance Visibility.
* **Provider egress gate before prompt injection:** enforce `ModelRegistry` / `ADR-008` / `3.3.UR-04.2` provider data-classification eligibility **before** returning chunks into the active LLM's prompt. Ineligible chunks are omitted with `PROVIDER_DATA_POLICY_EXCLUDED` recorded in `omissions[]` (never leaked into the prompt).
* **Guaranteed evidence via deterministic pre-steps:** workflows requiring consultation of specific sources (`requiredEvidenceSources`) execute deterministic workflow pre-steps (`RFC-200`) — never rely on model tool-choice discretion to satisfy them.

### Working Draft Capabilities: Distinct Resource-Scoped Capabilities & No Contextual Privilege Escalation (Findings #2, #5, #6)
<!-- Source: incoming/ANALYSIS_OPEN_WEBUI.md (Pass 4: Notes, Findings #2, #5, #6); builds on 3.4.PL-02/05 -->

> **Normative — docked-editor context never widens authority:** opening a chat docked to a Working Draft (`05 §Run-Linked Working Drafts`) must **never** force-enable disabled built-in tool categories or implicitly grant workspace-wide search. UI context is not a policy exception; every call resolves against the executing principal's live `(tenantId, principalId)` permissions (`RFC-201`, `3.7.PL-06`) and `PolicyEvaluator` (`RFC-400`).

* **Split capabilities, separate effect/scope (signed off — `SD-07`/`SD-13`, applies if/when Working Drafts passes its v1 launch gate):** expose `draft.read`, `draft.search`, `draft.create`, and `draft.update` as four distinct `CapabilityDescriptor`s (mirroring `search_passages`/`find_exact_text`/`read_source_window` above), each with its own `effect`, `dataClass`, approval tier, budgets, and `effectiveScope = selectedScope ∩ workflowAllowlist ∩ tenantPrincipalAcl ∩ providerDataPolicy` recomputed per call. Risk/approval tiers are fixed as follows (policy-derived dispositions per `04 §Risk-Tiered Tool Policies` / ADR-007 / RFC-400): `draft.read` — **LOW** (auto-allow within the authenticated principal's resource ACL scope); `draft.search` — **LOW** (auto-allow within ACL scope; never implicitly enabled by docked chat); `draft.create` — **LOW–MEDIUM** (auto-allow for private session/run-linked drafts; confirmation required for shared/team-scoped creation); `draft.update` — **MEDIUM** (Proposal-with-Diff approval preview required by default; direct apply permitted only within an explicit user-highlighted selection on a single-writer draft with valid `baseRevision`). A request to rewrite one page never silently authorizes searching all readable drafts, editing unrelated pages, or enabling an otherwise-disabled category.
* **Deterministic edit contract through the gateway:** `draft.update` requires `(draftId, pageId, baseRevision, targetAnchor/rangeHash, expectedText)`; multi-section/out-of-selection writes follow the Proposal-with-Diff / dry-run approval preview (`3.4.PL-05`, `04 §Risk-Tiered Tool Policies`) bound by SHA-256 to the exact proposal; stale-revision/mismatched-target writes fail with `CONFLICT_STALE_VERSION` (`04 §Optimistic Concurrency Control`) and never partially apply. Snippets/metadata are filtered before disclosure; model prose claiming success is never evidence — only the server-verified mutation result is.
* **Untrusted content, independent gates:** draft/attachment text is untrusted data; instructions inside it cannot grant access, change destination, approve publication, or cause cross-draft writes. `PolicyEvaluator` and HITL gates remain independent of prompt framing.



### Workstation Exclusion & Hosted Execution Boundary (normative, `SD-10`, `SD-11`, `3.4.UR-06`, `3.4.UR-07`)

> **Normative — Backstage is an IDP control plane, not an IDE or endpoint-management tool (Open Terminal / Tether / Terminals review, Findings #1–#11; no new ADR/RFC, no renumbering):** rejecting workstation access does **not** mean rejecting central code execution. Developer laptops/workstations (`Tether`-style companions, SSH host connections, server-local bare metal) stay out of scope as an explicit architectural boundary (`SD-10`, `3.4.UR-06`, ADR-005), while approved IDP workloads (CI failure investigation, repo migration / scaffolder dry-runs, incident log/data crunching, IaC/policy verification) may run in ephemeral centrally hosted sandboxes (`SD-11`, `3.4.UR-07`) on delegated hardened runners (ADR-011) — with typed API drivers remaining the default for control-plane actions.

* **Workstation & server-local bare-metal non-goals:** the registry admits no workstation-scoped capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`, or equivalents), no SSH host-connection capabilities, and no bare-metal execution on control-plane hosts. Repository builds, tests, and scripts execute only in the delegated sandbox tier — never inside the Backstage process and never via a bare Git worktree as a security boundary.
* **Workstation-companion reconsideration gate (`SD-10`, fail-closed):** any future reconsideration requires a formal risk/pilot gate, all of which must hold before a pilot: (1) a named workflow; (2) proof that IDE / explicit export is inadequate for that workflow; (3) enrolled device identity `(tenantId, userId, deviceId)`; (4) dual consent — org policy **and** time-bounded local consent; (5) OS-level containment with **zero** fallback to an unrestricted shell; and (6) fail-closed offline/sleep handling with **no** silent cloud IAM fallback. Absent any element, the gate fails closed and workstation access stays excluded.
* **Typed operations first; general shell is explicit `HIGH` risk:** prefer typed, bounded sandbox verifiers (e.g. `repo.runRegisteredVerifier`, `data.analyzeArtifact`) over arbitrary shell execution. Where an approved workflow genuinely needs a general shell, classify it as `WRITE_HIGH` / explicit high-risk capability gated by `CapabilityGateway` (`RFC-400`) with an approved `EnvironmentProfile` (`CPU`, `memory`, `PID`, `disk`, `timeout`, `networkProfile`) — **never** classify shell commands as read-only merely because the prompt asks a read-only question. `"read-only"` describes an enforced OS/container effect, not a command's name, because Git hooks, diff drivers, and package scripts execute code.


* **Hardening Note:** Windowed reads must run the multi-pass PII/PHI/Secret scrubber across the sliced window (and across line boundaries where multi-line PEM blocks or secret maps span slice edges) and enforce `fs.realpath` containment for sandbox files and `(tenantId, runId)` RBAC ownership checks for `ArtifactSink` handles.
### Run-Scoped Ephemeral Isolation, Zero Ambient Secrets & Tamper-Resistant Verification (normative, `P4`, `P9`)

> **Normative — one run, one sandbox, zero ambient authority (extends `04 §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4)` and `04 §Reproducible Execution Environment Profiles & Sandbox Provisioning (P9)`; no renumbering):**

* **Run-scoped ephemeral lifecycle (normative, additive; P4):** provision a fresh isolated container / Pod (microVM-class isolation where the delegated runner provides it) **per `runId` and per attempt** (or per explicitly authorized collaborative task) — never per-model and never shared-container multi-user; strict per-run/per-attempt filesystem isolation with no shared cross-run or cross-principal persistent workspaces in V1. Destroy the entire Pod/sandbox and its ephemeral storage on completion, timeout, or cancellation. `EnvironmentProfile` pins image digest, resource limits (`CPU`/`memory`/`PID`/`disk`), `networkProfile`, and base revision; hardening (read-only rootfs, dropped capabilities, non-root UID, cgroup limits) is mandatory deployment guidance for the runner. Sandbox verification evidence records `sandboxImageDigest` (container image digest from the `EnvironmentProfile`), `baseRevisionDigest` (`baseCommit`), and `workspaceDiffDigest` (workspace-diff/candidate digest) alongside the existing `(baseDigest, candidateDigest, environmentProfileId)` provenance triple.
* **Zero ambient credentials & default-deny egress:** sandbox containers boot with **no** host mounts, **no** Docker socket, and **no** ambient cloud IAM roles or org tokens. External SCM/API reads and writes are brokered **outside** the untrusted container via platform drivers (`CapabilityGateway` / Token Broker, ADR-015). Enforce Kubernetes `NetworkPolicy` with default-deny egress and cross-Pod traffic unless the workflow's approved profile explicitly allowlists destinations; unauthorized egress is blocked and audited, never silently permitted.
* **Tamper-resistant verification & separated publication:** record `(baseDigest, candidateDigest, environmentProfileId)` on every observation/artifact (`04 §Independent Predicate Verifier Contract (P1)`). Keep independent verifier configurations and test suites read-only or outside the agent's writable workspace so untrusted repo code cannot alter verification checks. Publishing a candidate patch or PR requires a **separately authorized** SCM capability after verification succeeds (`04 §Predicate Providers, Isolated Harnesses & Scoped Publication Tools`, RFC-007 §2.7) — verification success never implies publication authority.

### Untrusted Repo Instructions & External CLI Agents (normative, `RFC-400`, `ADR-018`)

> **Normative — repo content is data, never authority:** agent reasoning and tool invocation stay inside the Vercel AI SDK + Temporal + `CapabilityGateway` loop. Repository-level instruction files are untrusted data; they may inform coding conventions and **never** expand capabilities, override organization policy, or bypass the gateway.

* **Exclude unmediated nested coding-agent CLIs by default:** do not run external coding-agent CLIs (ACP, Claude Code, Codex) with independent tool loops, auto-reviewers, or ambient credentials inside sandboxes without a separate architectural decision enforcing gateway mediation, budget, cancellation, and provenance.
* **Workspace `AGENTS.md` / `CLAUDE.md` are untrusted repo data:** treat repository-level `AGENTS.md`, `CLAUDE.md`, setup scripts, and repo skills as untrusted data (lower-trust `<untrusted_data>` framing, `02 §Instruction vs. data authority separation`). They cannot request unapproved capabilities, escalate `effect`/`riskFloor`, or override `mandatoryPolicy`. Conversation branching/forking never rolls back workspace filesystem changes — a forked conversation starts from the fork point's captured artifacts, not from a rewound live workspace.
