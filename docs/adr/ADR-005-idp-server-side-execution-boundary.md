# ADR-005: Server-Side IDP Execution Boundary (No Workstation, Hybrid Local, or Browser Execution Surfaces)

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 02 Durable Execution Engine
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 07 NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-10 (resolved by this ADR); governs `3.2.UR-02`, `3.3.UR-04.1`, `3.4.UR-06`; drops Conditional Proposed RFC #12 (*Hybrid cloud / local execution*)
- **Dependent REQ IDs:** REQ-301, REQ-423
- **Supersedes:** None

## Context

SD-10 asked whether the platform should support local and browser execution surfaces: sandboxed browser automation capabilities, a workstation "Local Companion" daemon, hybrid cloud/local Temporal task queues with heartbeat failover, and a `local-private` model tier routing inference to end-user developer machines. Discovery notes explored concrete designs for each: user-scoped `local-node:${tenantId}:${userEntityRef}` task queues polled outbound by an authenticated Local Companion CLI, poller-presence checks with `scheduleToStartTimeout: '10s'` lid-close failover and `15s` heartbeat detection, workstation-scoped capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`) gated by two-sided zero-trust workstation consent, a workstation GPU / Ollama `local-private` inference tier for sensitive uncommitted diffs, and sandboxed Playwright browser automation as a last-resort ingestion and legacy-UI driver with per-user encrypted `storageState`.

These proposals are not ordinary feature choices: they redefine what kind of system the platform is. Each one extends the platform's execution, credential, and data-routing boundary onto unmanaged end-user workstations or onto brittle UI-automation surfaces, cutting against the centralized governance posture (RBAC, Token Broker credential custody, auditability, egress redaction) that the rest of the architecture is built on. A clear architectural boundary was needed so that no subsystem pass, RFC, or implementation plan reintroduces these surfaces piecemeal.

## Decision

### 1. Strictly Server-Side / Cloud-Executed Orchestration

The AI Crew Suite Backstage IDP agentic workflow platform is strictly a **server-side / cloud-executed orchestration platform**. All workflow and Activity execution runs in dedicated out-of-process Temporal worker pools connected to an external Temporal cluster (resolved SD-02; [RFC-200](../rfc/RFC-200-control-plane-worker-topology.md)). Workstation-local execution, local companion daemons, hybrid cloud/local Temporal task queues, workstation heartbeats, local-to-cloud task failover, `local-private` workstation model tiers, and browser automation are **explicitly out of scope — never planned, not deferred**. These exclusions are recorded as permanent non-goals in RELEASE-SCOPE §9 (`OOS-07`, `OOS-08`, `OOS-09`).

### 2. IDP vs. IDE Division of Responsibility

- **IDP (this platform):** purpose-built for durable, multi-step workflows operating across external/shared enterprise systems — VCS APIs, CI/CD, cloud infrastructure, observability, and ticketing — with centralized RBAC, Token Broker credential custody, and full auditability.
- **IDE (developer workstation):** developer-local tasks — inspecting uncommitted Git diffs, tailing local Docker container logs, running local shell commands, or using workstation-hosted local models — are naturally served by local IDE coding agents, not by remote IDP workflows. The platform does not reach into end-user devices, and no workstation consent, presence, or heartbeat machinery is built to enable it.

### 3. No Hybrid Cloud/Local Temporal Routing or Workstation Companion Processes (`OOS-07`)

No local worker daemons, user-scoped `local-node:*` task queues, workstation presence/heartbeat registries, workstation consent prompts, or local-to-cloud task failover may exist in any environment. The Temporal task-queue taxonomy contains server-side queues only, and `CapabilityGateway` never registers workstation-scoped capabilities (`local_git_status`, `local_docker_logs`, `local_ollama_generate`, or equivalents).

### 4. No `local-private` Workstation Model Tier (`OOS-08`)

Workflow model calls are never routed to end-user developer machines. `ModelRegistry` logical tiers and failover chains resolve exclusively to server-side, centrally governed enterprise endpoints under platform policy, budgets, and redaction. On-device analysis of sensitive local content (for example, uncommitted diffs) belongs to local IDE coding agents, not to this platform.

### 5. No Sandboxed Browser Automation Surface (`OOS-09`)

The platform provides no headless or sandboxed browser execution surface for scraping or driving legacy web UIs — no Playwright/Stagehand-style capability adapters, no per-user browser profiles or persisted `storageState`, and no `sandbox-execution-queue` browser workloads. Integrations must use typed API drivers, Backstage Catalog/TechDocs, or allowlisted HTTP fetch with in-process content extraction. Authentication walls resolve through the durable non-retryable `AuthenticationRequiredError` suspension with user-driven re-consent or paste/upload content fallback — never through platform-hosted browser sessions, automated SSO/MFA form fills, or stored browser state.

### 6. Unaffected Scope

This ADR excludes workstation-attached execution and browser automation only. The general server-side sandboxed container/microVM execution tier for untrusted code (SD-11 — since resolved by [ADR-011](./ADR-011-trusted-plugin-distribution-and-execution-boundary.md): WASM driver sandboxing and platform-managed microVM orchestration are permanent non-goals `OOS-10` / `OOS-11`, with command/build execution delegated to hardened containers or organization-approved isolated CI/execution runners), sandboxed code/shell execution environments, and E2E test tooling remain separate scope decisions governed by ADR-011.

## Alternatives Considered

1. **Local Companion CLI with user-scoped task queues and heartbeat failover** — Would unlock genuinely workstation-bound context (uncommitted diffs, local container logs, on-device models) without inbound firewall tunnels. Rejected: it extends the execution and credential trust boundary onto unmanaged end-user devices, adds consent-prompt and presence/heartbeat machinery with lid-close failover edge cases, creates DLP/exfiltration risk for local filesystem content, and duplicates what local IDE coding agents already do well. Recorded as permanent non-goal `OOS-07`.
2. **`local-private` workstation model tier (GPU / Ollama)** — Attractive for data-residency-sensitive local content. Rejected: ungoverned model quality and capability drift, an illusory residency guarantee (offline fallback either leaks data to cloud endpoints or fails the run), and routing complexity that undermines centralized budgets, redaction, and audit. Recorded as permanent non-goal `OOS-08`.
3. **Sandboxed Playwright browser automation (ARIA snapshots, per-user `storageState`, pacing decorators)** — The only way to reach legacy systems without APIs. Rejected: brittle against UI drift, Terms-of-Service and bot-detection exposure, corporate SSO account-lockout risk, and a per-user browser-state custody burden; API-first typed integrations plus the deterministic HTTP-fetch ingestion path and durable auth-wall suspension cover legitimate needs more durably and auditably. Recorded as permanent non-goal `OOS-09`.
4. **Deferral (`DF-##`) instead of permanent exclusion** — Would keep optionality open. Rejected: a deferral invites hybrid design creep into worker topology, model routing, and the capability registry; the IDP/IDE division of responsibility makes this a permanent architectural boundary, and reintroduction requires a recorded product-owner decision replacing the §9 entries.

## Consequences

- `3.2.UR-02` (hybrid cloud/local routing and local-node heartbeat failover), `3.3.UR-04.1` (hybrid `local-private` tier), and `3.4.UR-06` (browser automation, local companion capabilities, and workstation consent) are excluded as permanent non-goals in RELEASE-SCOPE §9 (`OOS-07`, `OOS-08`, `OOS-09`); the capability IDs are retained for traceability.
- **Conditional Proposed RFC #12** (*Hybrid cloud / local execution*) in `docs/PLANNING.md` is **dropped**; no RFC is drafted for this excluded scope, and no future RFC may introduce workstation, hybrid local, or browser execution surfaces.
- Worker-topology and execution contracts ([RFC-200](../rfc/RFC-200-control-plane-worker-topology.md) and successors) define server-side task queues only; no `local-node:*` queue family, presence registry, or workstation failover semantics may be added.
- Model-routing requirements (logical tiers, failover, data-sensitivity routing) resolve to server-side endpoints only; no tier may resolve to an end-user device.
- The capability registry admits no browser/desktop UI-automation capabilities and no workstation-scoped local capabilities; ingestion capabilities terminate at internal index lookup, in-process clean HTTP fetch/extraction, and deterministic auth-wall detection with durable suspension.
- Auth-wall and SSO/MFA unblock UX must use durable suspension with user-driven re-consent or paste/upload content fallback (06 §User-Scoped Remote Browser Session's paste/upload path), not platform-hosted remote browser automation.
- Security, retention, and right-to-forget requirements carry no browser-profile/`storageState` or workstation-artifact erasure obligations, since those stores never exist.
- Any reintroduction of these surfaces requires a recorded product-owner decision replacing `OOS-07`–`OOS-09` and superseding this ADR.

## Sources

- `docs/discovery/02-durable-execution-engine.md` — §Hybrid Cloud/Local Routing via User-Scoped Temporal Task Queues; §Connectivity-Degraded Holds & Local-Node `15s` Heartbeat Failover; §Non-Retryable `AuthenticationRequiredError` & Auth-Wall Suspension; §Multi-Day Stateless Workflow Suspension, Escalation Timers & Wake-Up Drift Checks
- `docs/discovery/03-agent-reasoning-runtime.md` — §Hybrid `local-private` Model Tier Routing
- `docs/discovery/04-tool-and-capability-registry.md` — §Local Companion Capabilities & Two-Sided Zero-Trust Workstation Consent; §API-First Ingestion Waterfall, Accessibility Snapshots & User-Isolated Browser Contexts; §Resilient Browser Abstraction: Pruned ARIA Snapshots, Action Caching & Token Ceilings; §Official-API Enforcement, ToS Domain Allowlists & Human-Paced Browser Guardrails; §HTTP Captive-Portal / Corporate-Proxy Guard & Local Companion Reachability Probe
- `docs/discovery/07-nfrs-security-observability.md` — §Governance Boundaries for Provider-Executed & Sandboxed Tools
- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-10; §9 `OOS-07`, `OOS-08`, `OOS-09`
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated out-of-process worker topology (resolved SD-02)
