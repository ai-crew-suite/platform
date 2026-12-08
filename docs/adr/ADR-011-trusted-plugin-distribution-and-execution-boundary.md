# ADR-011: Trusted Plugin Distribution and Execution Boundary

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-11 (resolved); `3.4.UR-07` (resolved); retires `DF-03`; drops Conditional Proposed RFC #11 (*Sandbox and verification isolation*); constrains `3.7.PL-15` (test-harness interpretation only)
- **Dependent REQ IDs:** REQ-040, REQ-044, REQ-129, REQ-401, REQ-420–REQ-421, REQ-423–REQ-425, REQ-621, REQ-635
- **Supersedes:** None

## Context

SD-11 asked two coupled questions: (1) whether the first release ships an ephemeral container/microVM sandbox tier for untrusted execution, and (2) whether enterprise customers will ever install untrusted third-party drivers — the trigger for the proposed WASM `prepare`/`fill` sandbox tier recorded as the conditional deferral `DF-03` (04 §Open Architectural Decisions #5). A related capability item, `3.4.UR-07`, covered sandboxed container/microVM execution depth, isolated candidate workspaces, and reproducible execution-environment profiles (P4, P9), and SD-06's goal-reconciliation design (item 6) assumed grader/verifier isolation "outside the repair agent's write access."

Discovery contains two competing isolation answers: a WASM host runtime that would execute untrusted third-party driver `prepare`/`fill` guests with capability-mediated `host_egress` (04 §Recommended Tool Architecture: "Future Deployment Topology"), and platform-managed microVM infrastructure (ephemeral gVisor, Firecracker, or rootless Kubernetes Jobs) that the platform itself would provision, orchestrate, and tear down (04 §Ephemeral Container / MicroVM Sandboxing & Zero-Credential Execution). Both imply the platform becomes a multi-tenant compute-isolation vendor: a WASM host with a complete guest ABI and egress mediation, or a hypervisor fleet with image management, pooling, and escape-response obligations. Discovery also warns that a bare Git worktree or separate OS process is workspace separation only, not a security boundary (07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing), so simply doing nothing is not a defensible answer for candidate workspaces and verifier execution either.

Meanwhile the platform's actual distribution model is already settled elsewhere: third-party workflow authors and driver authors distribute capabilities as **standard Backstage plugins/packages** that the deploying organization installs into its own Backstage backend and dedicated Temporal worker pools (resolved SD-02 / RFC-200), and executable skill packs are Git-managed, SHA/digest-pinned, CI-admitted artifacts ([ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md) / RFC-003). A decision was needed on who owns the risk of installed plugin code, and what — if anything — the platform owes for sandbox runtimes.

## Decision

### 1. Plugin Distribution & Shared-Responsibility Trust Model

Third-party workflow authors and driver authors distribute capabilities as **standard Backstage plugins/packages**, installed by the deploying organization into its Backstage backend and dedicated Temporal worker pools (SD-02 / RFC-200). Because installed Node.js packages execute inside the organization's own worker runtime, the platform does **not** attempt to sandbox malicious plugin code at the language/VM level. Vetting, reviewing, and approving installed plugins is explicitly the **deploying organization's responsibility**, supported by:

- [ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md) immutable Git commit-SHA / OCI-digest pinning, SHA-256 content-hash verification, and scanner-neutral CI admission gates for skill packs;
- `CapabilityGateway` policy-cascade and allow-list guardrails on every capability invocation per [ADR-007](./ADR-007-capability-governance-and-approval-authority.md) / RFC-400;
- the `3.7.PL-15` driver contract-test and canary secret-leak assertion suites, which validate **interface conformance and egress hygiene** of installed drivers — they are conformance and hygiene checks, not a malicious-code sandbox.

### 2. Explicit Non-Goals (RELEASE-SCOPE §9 — Never Planned)

- **WASM Driver Sandbox Tier (`OOS-10`):** Building or embedding a WebAssembly host runtime (`prepare`/`fill` guest isolation, `host_egress` mediation) for untrusted marketplace drivers is permanently out of scope, at launch and post-launch. The conditional deferral `DF-03` is retired (not renumbered): the WASM tier is not "later," it is "never," because the shared-responsibility trust model above removes the requirement it was conditional on.
- **Platform-Managed MicroVM Infrastructure (`OOS-11`):** Building, orchestrating, or mandating Firecracker, gVisor, or custom hypervisor microVM sandboxes **as a platform component** is permanently out of scope. The platform ships no microVM fleet, image pipeline, or hypervisor lifecycle machinery.

### 3. Candidate Workspaces & External Execution Environments (`3.4.UR-07`)

When workflows or executable skills ([ADR-004](./ADR-004-gitops-skill-packs-and-supply-chain-governance.md)) run repository builds, tests, or scripts:

- They must **never execute inside the Backstage control-plane process** (SD-02 / RFC-200).
- They must **not rely on a bare Git worktree alone as a security boundary** (07 §Sandbox Isolation Threat Model).
- Deployments **delegate command/build execution to standard hardened containers or organization-approved isolated CI/execution runners** with no ambient credentials.
- Every delegated execution records an **immutable `EnvironmentProfile`** — container image digest, resource limits, network policy, and base revision — for reproducibility and auditability, so verification evidence can always be traced to the exact environment that produced it.

Grader/verifier isolation for goal reconciliation (SD-06 item 6, `3.4.UR-08`) consumes this same delegation contract; it needs no platform-managed sandbox tier, and `3.4.UR-08` remains scoped exclusively to SD-06.

## Alternatives Considered

1. **Platform-embedded WASM driver sandbox tier (`DF-03` as designed)** — A signed WASM `prepare`/`fill` guest tier with `host_egress` mediation would let organizations install unaudited marketplace drivers safely. Rejected: it commits the platform to building and securing a WASM host runtime, a guest ABI, and an egress-mediation protocol whose escape CVEs become our incident queue; it duplicates what organizational plugin vetting, ADR-004 supply-chain gates, and `CapabilityGateway` policy already provide for code the organization chose to install; and no discovery note establishes a launch customer requirement for untrusted marketplace drivers. Recorded as permanent non-goal `OOS-10`; `DF-03` retired.
2. **Platform-managed Firecracker/gVisor microVM fleet** — Strong kernel-level isolation for arbitrary untrusted compute. Rejected: it makes the platform a hypervisor operator (image pipelines, snapshot pooling, cold-start budgets, escape response) far outside an IDP orchestration product's mandate, duplicates infrastructure that organizations already operate as hardened CI/execution runners, and its absence does not weaken the plugin trust model (installed plugins are trusted by definition). Recorded as permanent non-goal `OOS-11`; the hardening *properties* (read-only rootfs, dropped capabilities, non-root UID, cgroup limits, zero ambient credentials) survive as deployment guidance for the delegated runners, not as platform-built machinery.
3. **Bare Git worktree / separate OS process as the candidate-workspace boundary** — Cheapest possible isolation. Rejected: discovery explicitly establishes that a worktree provides workspace separation only, with no process, credential, filesystem, or network sandboxing; builds and tests run arbitrary repository-controlled code and need the delegated hardened-container contract above.
4. **Keep `DF-03` as an open deferral and draft Conditional Proposed RFC #11** — Would preserve optionality. Rejected: a live deferral keeps WASM-shaped constraints (guest-compatible driver contracts, `host_egress` seams) baked into the driver architecture for a tier we never intend to build, and an isolation RFC would design a boundary the trust model makes unnecessary. The RFC grouping number 11 is retained without reassignment, mirroring the dropped grouping #12 precedent.

## Consequences

- **SD-11 is resolved** as Explicitly Out of Scope for WASM plugin sandboxing and platform-managed microVMs; `3.4.UR-07` is resolved: the sandbox-depth dimension is excluded (`OOS-10`, `OOS-11`) and the candidate-workspace / reproducible-environment dimension is satisfied by the delegated hardened-runner + immutable `EnvironmentProfile` contract above.
- **`DF-03` is retired** from RELEASE-SCOPE §4 without renumbering the remaining `DF-*` rows; the driver contract (`prepare`/`fill`, zero network imports, central `HttpConnector`) is freed of WASM-guest compatibility constraints, though its existing purity and gateway-separation invariants stand on their own merits and are unaffected.
- **Conditional Proposed RFC #11** (*Sandbox and verification isolation*, a planning grouping number never registered as an `RFC-###`) is **dropped** in `docs/PLANNING.md` and `docs/rfc/00-RFC-INDEX.md`; no RFC is drafted for this excluded scope. `3.4.UR-08` (grader protection and publication separation) remains linked exclusively to SD-06.
- **`3.7.PL-15` interpretation is fixed:** driver contract tests and canary secret-leak assertions validate interface conformance and egress hygiene of trusted, organization-installed drivers. No requirement may cite them as a malicious-code sandbox or as a substitute for organizational plugin vetting.
- **Requirements passes** must not draft launch requirements for WASM host runtimes, `host_egress` mediation, or platform-managed microVM orchestration; discovery sections describing them are historical design exploration. Command/build/script execution requirements must reference the delegated-runner + `EnvironmentProfile` contract and the no-ambient-credentials invariant.
- **Degraded-isolation auditing survives:** when a deployment's delegated environment cannot provide the hardened-container baseline, the platform records degraded isolation in run evidence and audit metadata (07 §Sandbox Isolation Threat Model & Degraded-Isolation Auditing) — this is an auditing obligation on evidence, not a mandate to build isolation machinery.
- This ADR complements [ADR-005](./ADR-005-idp-server-side-execution-boundary.md): ADR-005 excludes workstation-attached and browser execution; ADR-011 excludes platform-built sandbox runtimes and fixes the shared-responsibility trust model for server-side plugin execution. ADR-005's "unaffected scope" note on SD-11 is thereby consumed.

## Sources

- `docs/requirements/RELEASE-SCOPE.md` — §3.4 (`3.4.UR-07`, `3.4.UR-08`), §4 `DF-03`, §5 SD-11, §5.1 (SD-06 breakdown item 6), §9 `OOS-10`, `OOS-11`
- `docs/PLANNING.md` — Conditional Proposed RFC #11 grouping
- `docs/discovery/02-durable-execution-engine.md` — §Isolated Sandbox Worker Fleet & Split Untrusted/Trusted Execution
- `docs/discovery/04-tool-and-capability-registry.md` — §Open Architectural Decisions to Resolve Before Build (#5); §Recommended Tool Architecture: Option B Contract + Option C Temporal Plane (-> Option D Topology); §Ephemeral Container / MicroVM Sandboxing & Zero-Credential Execution; §Reproducible Execution Environment Profiles & Sandbox Provisioning (P9)
- `docs/discovery/07-nfrs-security-observability.md` — §Sandbox Isolation Threat Model & Degraded-Isolation Auditing (P4); §Environment Provenance & Multi-Repository Authorization Controls (P9)
- `docs/adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md` — skill-pack supply-chain trust gates
- `docs/adr/ADR-005-idp-server-side-execution-boundary.md` — adjacent execution-boundary exclusion (SD-10)
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — `CapabilityGateway` policy cascade and allow-list guardrails
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated worker pools; nothing executes in the control plane

