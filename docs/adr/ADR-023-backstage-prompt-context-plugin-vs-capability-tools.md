# ADR-023: Dedicated Backstage `prompt-context` Plugin for Deterministic Context Assembly vs. Capability Tools

- **Status:** Accepted
- **Date:** 2026-12-15
- **Originating Subsystem:** 06 Backstage Control Plane
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane
- **Source RFCs:** None (direct decision)
- **Related Candidates:** ADR-005; ADR-006; ADR-007; ADR-015; ADR-019; ADR-020; ADR-021
- **Dependent REQ IDs:** REQ-400, REQ-500
- **Supersedes:** None

## Context

**AI Crew Suite** retrieves context from Backstage's built-in plugins (`catalog`, `techdocs`, `scaffolder`, and `kubernetes`) to ground agent reasoning turns, while also exposing a governed `CapabilityGateway` (`@ai-crew-suite/capability-adapter`, `ADR-007`) for external and internal tool execution across 30+ categories (`catalog`, `documentation`, `runtime`, `scm`, `ticketing`, etc.).

Early implementation placed `GroundingService` inside `@ai-crew-suite/memory-manager` and split Backstage HTTP retrieval across `plugins/platform-backend` (`BackstageGroundingAdapter`) and `apps/execution-worker` (`loadGroundingSource`). This created three architectural problems:

1. **Conflation of deterministic pre-turn context assembly with dynamic mid-turn tool invocation:** Pre-turn context assembly (`@catalog:...` / `@techdocs:...` mentions and workflow-pinned sources) requires strict character budgets, slice ranges, explicit degradation reporting (`partial_degraded`), and source-provenance lifecycle tracking (`available → selected → retrieved → included → cited`), whereas `CapabilityGateway` is designed for model-proposed tool calls (`read`, `stage`, `invoke`, `commit`) with optimistic concurrency and human approvals.
2. **Incompatible authentication and service discovery models:** Reading from the host Backstage instance's plugins relies on Backstage `DiscoveryService` and on-behalf-of plugin request tokens (`auth.getPluginRequestToken({ onBehalfOf, targetPluginId })`), whereas `CapabilityGateway` acquires destination-bound `SecretEnvelope` leases from the isolated `B2` Token Broker (`ADR-015` / `ADR-021`).
3. **Duplicated retrieval logic and inconsistent projections:** Having `execution-worker` call Backstage Catalog and TechDocs endpoints directly bypassed `BackstageGroundingAdapter`'s entity projection formatter and forced out-of-process workers to understand Backstage plugin URL conventions and optional-plugin availability (`404`/`405` when `techdocs`, `scaffolder`, or `kubernetes` are not installed).

## Decision

**AI Crew Suite** separates **deterministic Backstage prompt-context assembly** from **governed capability tool execution** into two distinct architectural mechanisms:

1. **Dedicated Backstage `prompt-context` Plugin Pair (`@ai-crew-suite/plugin-prompt-context-common` and `@ai-crew-suite/plugin-prompt-context-backend`):**
   - `@ai-crew-suite/plugin-prompt-context-common` defines isomorphic DTOs (`PromptContextRequest`, `AssembledPromptContext`, `ContextSourceRequest`, `ContextSourceKind`, `MentionResult`) and Backstage permission definitions consumable by React frontends, Backstage backends, and `execution-worker`.
   - `@ai-crew-suite/plugin-prompt-context-backend` (`pluginId: 'prompt-context'`) owns `PromptContextAssembler`, `BackstageSourceLoader` (modular handlers for `catalog`, `techdocs`, `scaffolder`, and `kubernetes`), mention resolution, `RedactionEngine` scrubbing, and `PostgresRunSourceProvenanceStore` persistence.
2. **Graceful Degradation for Optional Backstage Plugins:**
   - `BackstageSourceLoader` supports explicit enablement configuration (`aiCrewSuite.promptContext.enabledSources`) and treats `404`/`405` responses from optional Backstage plugins (`techdocs`, `scaffolder`, `kubernetes`) as `{ available: false, unavailableReason: 'plugin_not_installed' }`, degrading optional sources (`partial_degraded`) while failing closed on `required: true` sources.
3. **Unified HTTP Boundary for `execution-worker`:**
   - Out-of-process Temporal workers (`apps/execution-worker`) never call Backstage Catalog, TechDocs, Scaffolder, or Kubernetes endpoints directly. Instead, they call `prompt-context-backend`'s authenticated `POST /runs/:runId/context/assemble` endpoint so interactive Backstage requests and background worker turns share identical authorization, projection formatting, redaction, and provenance records.
4. **Retention of Write-Capable & External Variants in `CapabilityGateway` (`ADR-007`):**
   - `catalog`, `documentation`, `runtime` (Kubernetes), and `templates` (Scaffolder) remain valid categories in the `CapabilityRegistry` for **model-initiated actions**—specifically mutating operations against Backstage (e.g., executing a Scaffolder template or updating Catalog metadata via `stage`/`commit` approvals) and read/write operations against external equivalents (e.g., Cortex, Port, Confluence, external Kubernetes clusters) mediated by the Token Broker.

## Alternatives Considered

1. **Expose Backstage Catalog, TechDocs, Scaffolder, and Kubernetes exclusively as `CapabilityGateway` tools** — Rejected. Routing pre-turn mention/context assembly through `CapabilityGateway` would force deterministic context attachments through `B2` Token Broker credential exchange instead of Backstage's native `onBehalfOf` plugin token exchange, lose per-turn character budgeting and `partial_degraded` omission reporting, and mix read-only prompt context with quarantined external tool observations.
2. **Keep `GroundingService` inside `@ai-crew-suite/memory-manager` and `plugins/platform-backend`** — Rejected. `memory-manager` is responsible for durable cross-run governed memory (`GovernedMemoryStore`) and `pgvector` retrieval (`ADR-002` / `ADR-006`), whereas Backstage plugin context assembly is a Backstage-coupled HTTP/DI adapter concern that benefits from its own independent plugin lifecycle and clear platform-engineering naming.

## Consequences

- **Deployment & Configuration:** Operators deploying **AI Crew Suite** mount `@ai-crew-suite/plugin-prompt-context-backend` alongside `@ai-crew-suite/plugin-platform-backend` in their Backstage backend and supply `AI_CREW_SUITE_PROMPT_CONTEXT_URL` to `execution-worker`.
- **Clear Extension Boundary:** Adding new Backstage-native read context sources (such as `scaffolder` templates/tasks and `kubernetes` workload diagnostics) happens exclusively inside `plugins/prompt-context-backend` without modifying `@ai-crew-suite/memory-manager`, `@ai-crew-suite/workflow-core`, or `apps/execution-worker`.
- **Dual-Mode Tooling Clarity:** Platform engineers and plugin authors have a crisp rule: deterministic read-only Backstage context goes into `prompt-context-backend`; model-driven actions, mutations, and external integrations go into `CapabilityGateway`.

## Sources

- `plugins/prompt-context-common/README.md` — Isomorphic prompt-context DTOs and permissions
- `plugins/prompt-context-backend/README.md` — `PromptContextAssembler` and `BackstageSourceLoader`
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — `CapabilityGateway` `stage`/`invoke`/`commit` governance
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — B2 Token Broker credential isolation
- `docs/adr/ADR-020-control-plane-and-worker-topology.md` — Out-of-process worker HTTP boundary (`SD-02`)
