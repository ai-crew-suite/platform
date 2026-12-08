# ADR-004: GitOps Skill Packs as Single Source of Truth and Supply-Chain Governance

- **Status:** Accepted
- **Date:** 2026-12-02
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 07 NFRs/Security/Observability
- **Source RFCs:** [RFC-003](../rfc/RFC-003-skill-capability-pack-trust-lifecycle.md)
- **Related Candidates:** SD-18 (resolved by this ADR); OWN-08 (ownership assigned by this ADR); governs `3.1.UR-03` and `3.7.UR-05`
- **Dependent REQ IDs:** REQ-043, REQ-051, REQ-102, REQ-104, REQ-131, REQ-133, REQ-306–REQ-307, REQ-418–REQ-419, REQ-603
- **Supersedes:** None

## Context

SD-18 asked how skills are authored, reviewed, versioned, and admitted: GitOps skill bundles, agent-authored skill PRs, third-party capability-pack distribution, and tool-poisoning CI audits. OWN-08 left canonical ownership of skills (bundles, disclosure, `load_skill`, hydration, supply chain) split ambiguously across subsystems 01, 03, 04, 05, and 07.

Skills are not passive documentation: they steer agent behavior through natural-language instructions and may bundle executable helper scripts (`scripts/*.sh`, `*.py`, `*.ts`). That makes them **executable dependencies** subject to semantic supply-chain attacks — prompt injection hidden in Markdown, tool-description poisoning, post-approval "rug pulls" when upstream content changes, hidden Unicode smuggling, and hardcoded credentials. Two competing sources of truth were also on the table: Git-managed workspace files/bundles versus a database-backed prompt CMS (for example, Langfuse Prompt Management). Adopting a prompt CMS would split prompt ownership across two systems, bypass the Git audit trail through mutable UI labels, create version skew between Git-versioned tool schemas and CMS-versioned prompts, and break the deterministic text representation that agent-authored skill PRs need to diff and patch.

## Decision

### 1. Git Is the Single Source of Truth

Git-managed workspace files and GitOps skill bundles are the **authoritative source of truth for prompts and skills** — not a database CMS. All skill content changes flow through branches, pull requests, CI gates, and GitOps promotion. Per-version analytics in observability backends (for example, version-over-version cost, latency, and thumbs-up/down score comparisons in Langfuse) are achieved with **zero SDK coupling** by stamping the Git commit SHA / bundle version onto OTel span attributes (`gen_ai.prompt.version`, `langfuse.trace.metadata.skillBundleVersion`) per [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md). Runtime prompt registries fetched through a vendor SDK are a permanent non-goal (§9 `OOS-05`).

### 2. Immutable Pinning & SHA-256 Integrity

- The Backstage Entity Provider discovering `SKILL.md` or `catalog-info.yaml` resources **must require external skill references to resolve to an immutable Git commit SHA or OCI digest**, rejecting floating branches and tags (`main`, `latest`, `^1.0.0`) at discovery time.
- The provider computes and stores a **SHA-256 content hash** of the skill directory (and any linked tool schemas) in entity metadata/annotations at discovery time. The agent runtime **verifies that hash before mounting the skill into context** (`load_skill` hydration), failing closed on mismatch and recording the drift in `AuditLogSink`.

### 3. Standard Skill Pack Structure & Mandatory `SKILL.md` Metadata

- **Canonical layout:** A skill pack is a directory containing `SKILL.md` at its root plus optional `scripts/`, `references/`, and `assets/` subdirectories:
  - `SKILL.md` — YAML frontmatter (indexing/routing) plus a concise Markdown procedural body.
  - `scripts/` — executable helpers the agent runs via a governed terminal capability. Subject to **Dependency & Runtime Isolation** (document runtime prerequisites in `compatibility`; per-skill dependency isolation) and **Security & Supply Chain Hygiene** rules (no hardcoded credentials; static analysis; pinned external content).
  - `references/` — bulky `.md` / `.json` / `.yaml` specifications read on demand only.
  - `assets/` — raw copy-pasteable templates and configs, never parsed as instructions.
  - **Licensing & Evaluation:** packs may split licensing per folder and should carry an `evals/` directory (or equivalent) with automated regression checks run before merge.
- **Mandatory frontmatter:** `name`, `description`, `compatibility`, `metadata`, and `allowed-tools` are required fields, enforced via automated linting in CI. (`license` remains recommended; `testedModels` remains optional metadata.)
- **Scanner-neutral policy gates:** CI admission gates enforce normative policy checks — static analysis of `scripts/`, secret/credential scanning across the pack, prompt-injection and tool-poisoning semantic checks, hidden-Unicode/obfuscation linting, and frontmatter schema validation — and every gate must emit **SARIF or JSON reports** so failed checks block merges automatically. This ADR mandates the checks and the report contract, **not** any specific third-party scanner product; scanner selection is a deployment choice made in the CLI follow-up (see RFC-003 §8).

### 4. Ownership Assignment (OWN-08 Resolved)

| Subsystem | Canonical ownership |
| :-- | :-- |
| 01 Workflow Authoring SDK | Authoring surface: GitOps bundle conventions, branch-and-PR agent-authored skill changes, the inline-prompt escape hatch on the fluent LLM call API, and skill-pack layout conventions shipped with workflow packages. |
| 03 Agent Reasoning Runtime | Progressive skill disclosure in the prompt (compact index → just-in-time hydration) and lower-trust rendering of skill content. |
| 04 Tool & Capability Registry | The skill as a governed capability artifact: Entity Provider pinning rules, digest storage, runtime hash verification, and the `load_skill` capability envelope. |
| 05 Context, Memory & RAG | No canonical skill ownership; skill content is never persisted into memory stores as an authority — Git remains the only source of truth. |
| 07 NFRs/Security/Observability | Supply-chain CI gates, attestation, audit guarantees, and the SARIF/JSON report contract. |

### 5. Inline One-Line Prompt Escape Hatch

The fluent LLM call API supports an explicit **inline fallback option** (an explicit `default` / inline prompt option alongside `skillRef`) for simple one-line prompts that do not warrant full skill-pack packaging or evals. Inline prompts are first-class authored input — they are stamped onto spans like any prompt — but carry CLI-enforced guardrails (length ceiling, no tool-schema or multi-step content) so they cannot become a shadow skill system. Full rules are specified in RFC-003 §7.

### 6. Cross-Repository CLI Follow-Up

The platform CLI that enforces `SKILL.md` metadata linting, immutable pinning, and inline-prompt guardrails lives in a **separate repository** in the organization. The exact commands, SARIF/JSON output contract, and CI gate checks that must be implemented there are specified in RFC-003 §8 (Explicit Cross-Repository Follow-Up) and are a launch-blocking deliverable for the skill supply chain.

## Alternatives Considered

1. **Database/CMS prompt registry (e.g., Langfuse Prompt Management)** — Instant UI-driven prompt edits and environment labels, but creates a split-brain governance problem: mutable UI labels bypass the Git audit trail, tool schemas in Git skew against prompts in the CMS, and agent-authored PRs lose their deterministic diff target. It also couples Temporal activities to a vendor SDK (`getPrompt()`), breaking the zero-dependency OTel posture of [ADR-003](./ADR-003-otel-genai-observability-and-optional-langfuse.md). Rejected; recorded as permanent non-goal `OOS-05`.
2. **Floating branch/tag references with runtime re-fetch** — Convenient, always-fresh content, but silently admits post-approval "rug pulls" and makes runs non-reproducible. Rejected in favor of immutable SHA/digest pinning plus SHA-256 content-hash verification.
3. **Mandating specific third-party scanner products in the architecture** — Concrete but brittle: scanner products rename, merge, and license-change frequently, and a product mandate would age immediately. Rejected; the normative contract is the set of policy checks plus SARIF/JSON blocking output, with scanner selection delegated to the CLI repository.
4. **Plugin-bundled-only skills (no external packs)** — Simplest trust story, but forecloses the GitOps authoring workflow and third-party capability-pack ecosystem that SD-18 approved. Rejected; external packs are admitted under the pinning, hashing, and CI-gate regime above.

## Consequences

- `3.1.UR-03` (GitOps skill bundles and agent-authored skill PRs) and `3.7.UR-05` (tool-poisoning semantic CI audit and agent-authored skill PR gates) are resolved as launch capabilities governed by this ADR; the IDs are retained for traceability.
- Agent-authored skill changes remain branch-and-PR only (never direct `main` commits), with the taint guard from 01 §Immutable Control Plane unchanged.
- The recommended convention for where skills live inside a Backstage agent backend plugin is **top-level package `skills/<skill-name>/` exported as package assets** (RFC-003 §6 trade-off analysis); centralized `src/skills/` and workflow-colocated layouts are evaluated there with their trade-offs.
- Skill version metadata flows into telemetry only as span attributes (ADR-003); no runtime component may treat an observability backend as a prompt or skill store.
- The CLI deliverables in RFC-003 §8 are required before skill packs can be admitted; until then, only first-party, platform-bundled skills verified by the same checks may ship. **Atomic required-dependency & guard validation (additive refinement; ID and scope unchanged):** pack admission and boot hydration validate the pack's complete declared dependency and policy-guard set atomically — failing closed (refusing the entire pack) if any required policy guard, validator, or companion capability is missing, disabled, name-collided, or digest-mismatched — with independent failure isolation only for components explicitly declared `optional: true` in the manifest; mandatory policy enforcement remains inside `CapabilityGateway` (`RFC-400`).
- Any future adoption of a runtime prompt CMS requires a recorded product-owner decision replacing `OOS-05`.

## Sources

- `docs/incoming/SKILL_PACKS.md` — §Example File Layout; §Core Entrypoint: `SKILL.md`; §Normal Packaging Considerations; §Supply-Chain Controls (including §Architectural Enforcement in Backstage)
- `docs/incoming/LANGFUSE_PROMPT_MGMT.md` — §Analysis: "Two Competing Sources of Truth" vs. Your Skills Supply Chain Scope
- `docs/rfc/RFC-003-skill-capability-pack-trust-lifecycle.md` — full trust-lifecycle design, plugin directory trade-off analysis, inline escape hatch, and CLI follow-up contract
- `docs/discovery/01-workflow-authoring-sdk.md` — §GitOps-Managed Modular Skill Bundles & Eligibility Manifests; §Immutable Control Plane, Branch-and-PR Skill Authoring & Revision Pinning; §Immutable Digest & Commit-SHA Pinning for External Skills and MCP Servers; §Model-Agnostic Skill Authoring & `testedModels` Frontmatter
- `docs/discovery/03-agent-reasoning-runtime.md` — §Progressive Skill Disclosure, Cache-Safe Hydration & Sub-Agent Encapsulation; §Progressive Disclosure: Lazy Agent Skills (`SKILL.md`) & Entity-Scoped Instructions
- `docs/discovery/04-tool-and-capability-registry.md` — §Zero-Trust MCP & Skill Supply Chain; §On-Demand `load_skill` Capability (GitOps Digest-Pinned)
- `docs/discovery/07-nfrs-security-observability.md` — §Sandbox Network Containment & Skill Supply-Chain Security Gates; §CI Validation & Security Gates for Agent-Authored Skill PRs; §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation; §Agent Capability Pack Supply-Chain & Tenant Enablement Governance
- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-18; §8 OWN-08; `3.1.UR-03`, `3.7.UR-05`

