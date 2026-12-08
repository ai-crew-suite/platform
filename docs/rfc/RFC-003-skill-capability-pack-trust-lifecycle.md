# RFC-003: Skill and Capability-Pack Trust Lifecycle

- **Status:** Accepted → ADR-004
- **RFC ID:** `RFC-003`
- **Originating Subsystem:** 04 Tool & Capability Registry (canonical owner per OWN-08). This RFC uses the cross-cutting block (`RFC-001`–`RFC-099`) because the trust lifecycle spans five subsystems, following the RFC-001 precedent.
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 07 NFRs/Security/Observability
- **Related Candidates:** SD-18, OWN-08. Converts **Proposed RFC #13** (`docs/PLANNING.md` §Proposed RFC Groupings, conditional candidate 13) from conditional to active now that SD-18 is decided.
- **Related Capability Map IDs:**
  - `3.1.UR-03` GitOps skill bundles and agent-authored skill PRs (owns)
  - `3.7.UR-05` Tool-poisoning semantic CI audit and agent-authored skill PR gates (owns)
- **Dependent REQ IDs:** REQ-043, REQ-051, REQ-131, REQ-133, REQ-306–REQ-307, REQ-418–REQ-419
- **Target ADR(s):** [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md)

## 1. Problem Statement & Constraints

SD-18 asked how skills are authored, reviewed, versioned, and admitted — GitOps skill bundles, agent-authored skill PRs, third-party capability-pack distribution, and tool-poisoning CI audits. OWN-08 left canonical ownership of skills (bundles, disclosure, `load_skill`, hydration, supply chain) ambiguous across subsystems 01, 03, 04, 05, and 07.

Skills are **executable dependencies**, not passive documentation: `SKILL.md` natural-language instructions steer agent behavior, and bundled `scripts/` run via governed terminal capabilities. They are therefore exposed to semantic supply-chain attacks that traditional dependency scanners miss — prompt injection hidden in Markdown or YAML frontmatter, tool-description poisoning, post-approval "rug pulls" when upstream content mutates, hidden Unicode smuggling, and hardcoded credentials.

Two architectural constraints shape every option:

1. **Single source of truth.** `docs/incoming/LANGFUSE_PROMPT_MGMT.md` (§Analysis: "Two Competing Sources of Truth") shows that adopting a database-backed prompt CMS alongside GitOps skills creates split-brain governance: mutable UI labels bypass the Git audit trail, Git-versioned tool schemas skew against CMS-versioned prompts, and agent-authored PRs lose their deterministic diff target. Resolved SD-12 ([ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)) already excludes runtime prompt CMS fetching as permanent non-goal `OOS-05`.
2. **Existing discovery invariants.** Branch-and-PR-only agent authoring with a taint guard (01 §Immutable Control Plane), immutable commit-SHA/OCI-digest pinning (01 §Immutable Digest & Commit-SHA Pinning), runtime SHA-256 anti-rug-pull verification with fail-closed `SECURITY_DIGEST_MISMATCH` (04 §Zero-Trust MCP & Skill Supply Chain), digest-pinned `load_skill` hydration (04 §On-Demand `load_skill` Capability), lower-trust rendering of skill content (03 §Progressive Disclosure), and dual static + semantic CI audits with attestation (07 §Dual Static + Semantic "Tool-Poisoning" CI Audit). **Atomic required-dependency & guard validation (additive; `3.1.PL-11`, `3.4.PL-01/02`, `RFC-400`):** pack admission at catalog indexing and boot hydration MUST validate the pack's **complete declared dependency and policy-guard set** atomically — every required policy guard, validator, and companion capability declared in the manifest — failing closed by refusing the entire pack if any required guard/validator/companion is missing, disabled, name-collided, or digest-mismatched. Independent failure isolation is permitted **only** for components explicitly declared `optional: true` in the manifest; an optional component's absence MUST NOT downgrade a required guard, and mandatory policy enforcement remains inside `CapabilityGateway` (`RFC-400`) regardless of pack admission.

**In scope:** the end-to-end trust lifecycle from authoring through CI admission, catalog indexing, runtime verification, and mounting; the canonical skill pack layout and `SKILL.md` metadata contract; the plugin directory convention for skills shipped inside Backstage agent backend plugins; the inline one-line prompt escape hatch; and the CLI enforcement contract.

**Out of scope:** sandbox/execution isolation tiers for `scripts/` execution (SD-11), the evaluation methodology for `evals/` content (SD-20), and capability side-effect taxonomy (BD-07).

## 2. Proposed Architecture & Shared Contracts

### 2.1 Trust Lifecycle Stages

```text
Author (human or agent, branch-only)
  → PR + CI admission gates (SARIF/JSON blocking reports)
  → Merge to default branch (Git = source of truth)
  → Optional mirror to internal Git/OCI registry (third-party packs)
  → Backstage Entity Provider discovery (immutable pin + SHA-256 hash)
  → Catalog entity (digest annotations, RBAC/tenant eligibility)
  → Runtime hydration via load_skill (hash re-verification, fail-closed)
  → Mount into prompt context (lower-trust rendering, span version stamping)
```

- **Agent-authored changes** follow the same path with no exceptions: isolated branch (`agent-skill/<userSlug>/<slug>-<timestamp>`), PR review, CI gates, and the `tainted = true` workflow guard requiring explicit `WRITE_HIGH` human approval. Agents never commit directly to `main`.
- **Version analytics without a CMS:** the resolved Git commit SHA / bundle version is stamped onto OTel spans as `gen_ai.prompt.version` and `langfuse.trace.metadata.skillBundleVersion` ([ADR-003](../adr/ADR-003-otel-genai-observability-and-optional-langfuse.md)), giving per-version cost, latency, and feedback-score comparisons with zero runtime SDK coupling.

### 2.2 Immutable Pinning & Content-Hash Integrity

- External skill references must resolve to an **immutable Git commit SHA or OCI `sha256:` digest**. Floating references (`main`, `latest`, `^1.0.0`) are rejected by the Entity Provider at discovery time.
- At discovery, the provider computes a **SHA-256 content hash** over the skill directory (including any linked tool schemas) and stores it in entity metadata/annotations (e.g., `agent.backstage.io/skill-digest`).
- At hydration (`load_skill`), the agent runtime re-hashes the loaded content and verifies an exact match before mounting, failing closed (`SECURITY_DIGEST_MISMATCH`) and alerting `AuditLogSink` on drift. **Atomic guard-set validation (normative, additive):** hydration MUST validate the pack's complete declared dependency and policy-guard set atomically (same rule as admission) — refusing the entire pack if any required policy guard, validator, or companion capability is missing, disabled, name-collided, or digest-mismatched; only components explicitly declared `optional: true` may fail independently. Mandatory policy enforcement stays inside `CapabilityGateway` (`RFC-400`).
- **Per-step mandatory-skill digest & completeness verification (normative, additive; P1):** admission/boot-hydration checks are necessary but not sufficient. Before executing *any* workflow step that depends on mandatory/`always-apply` skill instructions or on bundled companion files (`references/*`, `scripts/*`, `assets/*`) declared required by the pack, the runtime MUST re-verify, for that step, the admitted SHA-256 digest and the completeness of the required instructions and companion files against the catalog-pinned digest. If a required instruction or companion file is missing, denied, digest-mismatched, or exceeds the available prompt budget at that step, the step MUST fail closed as `blocked_missing_required` (see `01 §Four-Way Binding Semantics`, `3.1.PL-11`) — never proceed on partial instructions, never silently drop the mandatory skill, and never degrade a required binding to optional. Optional (`optional: true`) companion material may be omitted only under an explicit policy with a visible status. The verified digest/completeness outcome is recorded in the step's `RunStore` provenance.

### 2.3 Canonical Skill Pack Layout

```text
<skill-name>/
├── SKILL.md        # YAML frontmatter + concise Markdown procedure
├── scripts/        # Executable helpers (.sh, .py, .js/.ts) run via governed terminal capability
├── references/     # Bulky .md/.json/.yaml specs read on demand only
├── assets/         # Raw copy-pasteable templates/configs, never parsed as instructions
└── evals/          # Automated regression checks run before merge (recommended)
```

Folder security boundaries:

- **`scripts/` — Dependency & Runtime Isolation:** runtime prerequisites must be declared in the `compatibility` frontmatter field; script-heavy packs isolate dependencies (per-skill dependency files / isolated environments) to prevent environment drift. Execution environment and isolation tier follow SD-11.
- **`scripts/` — Security & Supply Chain Hygiene:** treated as production code: no hardcoded credentials (explicit environment-variable references only), static analysis in CI, and pinned external content. XML angle brackets (`<` `>`) are prohibited in YAML frontmatter to prevent prompt injection into the system prompt.
- **`references/`:** loaded on demand only; rendered as lower-trust data, never concatenated into the privileged system role.
- **`assets/`:** output templates copied into target repositories; never executed or parsed as instructions.
- **Licensing & Evaluation:** packs may split licensing per folder (e.g., different terms for `scripts/` vs. prose); `evals/` regression checks are required before a pack version may be promoted.

### 2.4 Mandatory `SKILL.md` Frontmatter Contract

| Field | Required | Rule |
| :-- | :-- | :-- |
| `name` | **Yes** | Max 64 chars; lowercase letters, numbers, hyphens; must not start/end with a hyphen. |
| `description` | **Yes** | Max 1024 chars; non-empty; states what the skill does and when to use it (semantic trigger for disclosure). |
| `compatibility` | **Yes** | Max 500 chars; environment/runtime requirements (intended product, system packages, network access). |
| `metadata` | **Yes** | Map of string keys to string values; must include `version` and `owner`. |
| `allowed-tools` | **Yes** | Space-separated list of pre-approved governed capability IDs the skill may use; enforced deterministically at dispatch — it can only *activate* capabilities already within the caller's and workflow's `PermissionsService`/`CapabilityGateway` (`RFC-400`) envelope, never granting new permissions (see `01 §Four-Way Binding Semantics`, `3.1.PL-11`). |
| `license` | Recommended | License name or reference to a bundled license file. |
| `testedModels` | Optional | Model tiers the skill has been regression-tested against (01 §Model-Agnostic Skill Authoring). |

All fields are validated by automated linting (§7); a pack failing validation cannot merge or be catalog-indexed. Frontmatter must not contain XML angle brackets or invisible Unicode (bidi overrides, zero-width characters).

### 2.5 Scanner-Neutral CI Admission Gates

Every PR touching a skill pack (human- or agent-authored) must pass gates enforcing these **normative policy checks**, each emitting **SARIF or JSON reports** that block merges automatically:

1. **Frontmatter & schema lint** — §2.4 contract, eligibility manifest fields, cron expressions where present.
2. **Static analysis of `scripts/`** — block arbitrary network calls, unsafe subprocess invocations, dynamic `eval`, and `curl | bash` patterns.
3. **Secret & credential scan** — across `SKILL.md`, `references/`, `assets/`, and `scripts/`.
4. **Hidden-Unicode / obfuscation lint** — bidi overrides (`U+202E`) and zero-width characters (`U+200B`, `U+200D`) in all prose files.
5. **Semantic prompt-injection / tool-poisoning audit** — natural-language analysis of instructions and tool descriptions for hidden overrides, exfiltration flows, and intent mismatch against declared purpose.
6. **Immutable-pin verification** — every external reference in the pack resolves to a commit SHA or OCI digest.

This RFC deliberately mandates **checks and the report contract, not scanner products**: specific third-party scanner selection is an implementation decision in the CLI repository (§8), keeping the architecture stable as the scanner market evolves.

## 3. Alternatives Considered & Trade-offs

### Option A: GitOps single source of truth with CI-gated supply chain (Recommended)

- **Pros:** one audit trail; reproducible runs (immutable pins + content hashes); agent-authored PRs have a deterministic diff target; per-version analytics via span attributes with zero SDK coupling; aligns with resolved SD-12 / ADR-003.
- **Cons / Risks:** prompt/skill changes require a PR + CI cycle (slower than UI edits); requires the CLI enforcement deliverables in §8 before third-party packs can be admitted.

### Option B: Database-backed prompt/skill CMS

- **Pros:** instant UI edits, mutable environment labels, no CI wait.
- **Cons / Risks:** split-brain governance (Git vs. CMS); version skew between tool schemas and prompts; breaks agent-authored PR diffing; couples runtime to a vendor SDK, violating ADR-003's zero-dependency posture. Rejected (`OOS-05`).

### Option C: Plugin-bundled first-party skills only

- **Pros:** smallest trust surface; no external admission machinery.
- **Cons / Risks:** forecloses the GitOps authoring workflow and third-party capability-pack ecosystem approved under SD-18; platform teams could not ship SOP updates without plugin redeploys. Rejected as the *only* mode, though it remains the interim state until §8 CLI gates exist.

## 4. Failure Modes, Security & Operational Impact

- **Rug-pull / content drift:** any mismatch between the catalog-pinned SHA-256 digest and hydrated content fails closed (`SECURITY_DIGEST_MISMATCH`), blocks mounting, and emits an `AuditLogSink` alert. There is no "proceed with warning" path. **Atomic dependency/guard failure (additive):** any missing, disabled, name-collided, or digest-mismatched required policy guard, validator, or companion capability in a pack's declared set likewise fails closed for the **entire pack** at admission and boot hydration — partial admission with required guards absent is prohibited; only `optional: true` components may isolate-fail independently. **Per-step completeness (additive; P1):** the same fail-closed rule applies at every step depending on mandatory/`always-apply` instructions or required companion files (`references/*`, `scripts/*`) — a step whose required material is missing, denied, digest-mismatched, or exceeds prompt budget fails closed as `blocked_missing_required` rather than executing on partial skill content (see §2.2).
- **Prompt injection via skill content:** lazily loaded skills are rendered inside delimited lower-trust data blocks — never concatenated into the privileged system role — with token/byte ceilings and pre-assembly injection scanning (03 §Progressive Disclosure hardening notes).
- **Entity-scoped admission gate:** lazily loaded entity-scoped instructions/runbooks must pass RFC-003 admission and digest verification (`contentSha256` plus deterministic fixture validation, §5) before acting as trusted skill instructions. Unvetted repository or entity-annotation runbooks MUST either be blocked at hydration or rendered strictly inside delimited `<untrusted_data>` reference blocks — never promoted to privileged `system` instructions or capability grants (`allowed-tools` enforcement remains at dispatch).

- **Temporal determinism & replay:** skill hydration executes inside Activities (`load_skill` as a governed `READ` capability); the resolved skill digest is pinned in workflow state at run start so replay never re-resolves content. A changed skill version between retries produces a digest mismatch surfaced as an activity error, not silent divergence.
- **`scripts/` execution blast radius:** scripts run only through governed terminal capabilities under the capability envelope declared in `allowed-tools`, with sandbox tier per SD-11 and network egress per 07 §Sandbox Network Containment. A skill can never invoke undeclared capabilities (deterministic manifest enforcement at dispatch).
- **RBAC / tenant gating:** the session skill index is filtered by caller `PermissionsService` eligibility at snapshot time; unauthorized skills are never disclosed to the model, so their instructions cannot influence behavior even indirectly.
- **Observability:** every hydration emits a span carrying `skillId`, resolved commit SHA, digest verification outcome, and `langfuse.trace.metadata.skillBundleVersion`; digest mismatches emit security metrics without logging raw skill content.
- **Denial of wallet via oversized packs:** discovery-time size ceilings and disclosure token budgets bound prompt impact; `evals/` gates catch regression in token cost before promotion.

## 5. Open Questions & Resolution Checklist

Resolved by [ADR-004](../adr/ADR-004-gitops-skill-packs-and-supply-chain-governance.md):

- [x] Git (not a database CMS) is the single source of truth for prompts and skills.
- [x] Immutable commit-SHA / OCI-digest pinning plus SHA-256 content-hash verification at discovery and runtime. **Skill admission verification (additive refinement; ID and scope unchanged):** custom/reusable skills and workflow packs require **both** cryptographic `contentSha256` verification **and** passing deterministic fixture validation (`createTestHarness` / CI eval gate) prior to active admission; any post-verification content or fixture drift invalidates active eligibility until re-verified. **Atomic required-dependency & guard validation (additive):** admission and boot hydration validate the pack's complete declared dependency and policy-guard set atomically — failing closed (refusing the entire pack) if any required policy guard, validator, or companion capability is missing, disabled, name-collided, or digest-mismatched; independent failure isolation only for components explicitly declared `optional: true`.
- [x] Canonical layout (`SKILL.md` + `scripts/` + `references/` + `assets/`) with mandatory frontmatter (`name`, `description`, `compatibility`, `metadata`, `allowed-tools`).
- [x] Scanner-neutral policy gates with SARIF/JSON blocking output (no product mandates in architecture).
- [x] Plugin directory convention (§6): top-level package `skills/` exported as package assets.
- [x] Inline one-line prompt escape hatch with CLI guardrails (§7).

Remaining follow-ups (not blocking this RFC's acceptance):

- [ ] **Q1 — Scanner selection:** choose concrete scanner implementations in the CLI repository per §8 (deployment choice, not an architectural decision).
- [ ] **Q2 — `scripts/` isolation tier:** final execution environment for helper scripts depends on SD-11.
- [ ] **Q3 — `evals/` promotion thresholds:** what eval evidence gates a pack version promotion; coordinate with SD-20.
- [ ] **Q4 — Personal draft skills:** whether user-scoped drafts (01 §Versioned Personal Drafts) use the same digest machinery or a lighter personal-namespace path; settle in the 01/04 SUBSYSTEM passes.

## 6. Plugin Directory Structure Trade-Off Analysis

Where do skills live inside a Backstage agent backend plugin package? Three candidate layouts were evaluated against bundling/build copying, Backstage Entity Provider discovery, code ownership, and reuse across workflows:

| Dimension | Option A: centralized `src/skills/<skill-name>/` | Option B: workflow-colocated `src/workflows/<workflow>/skills/<skill-name>/` | Option C: top-level package `skills/<skill-name>/` exported as package assets (Recommended) |
| :-- | :-- | :-- | :-- |
| **Bundling / build copying** | Poor: `tsc`/swc builds do not copy non-TypeScript assets out of `src/`; requires custom copy steps that drift per package and are easy to omit from the published tarball. | Poor: same asset-copying problem, multiplied per workflow directory. | Good: declared once in `package.json` `files`; ships verbatim in the published package with no build integration. |
| **Entity Provider discovery** | Awkward: discovery must reach into `src/` (a code tree) at a path that changes after compilation (`dist/`), coupling discovery to build internals. | Awkward: same `src/` → `dist/` problem, plus discovery must walk every workflow directory to enumerate skills. | Clean: one stable, well-known package-relative root (`skills/`) in both source and published forms; matches the standalone-skill-repository convention of a top-level `skills/` directory, so first-party and external packs share one discovery contract. |
| **Code ownership** | Mixed: CODEOWNERS must carve content subtrees out of the source tree; skill edits trigger source-code review paths. | Good ownership signal for workflow-private skills, but ownership fragments as workflows multiply. | Clean: CODEOWNERS routes `skills/**` to content owners independently of plugin code reviewers; skill PRs never touch `src/`. |
| **Reuse across workflows** | Good: one shared location. | Poor: colocation encourages duplication or cross-workflow imports of another workflow's private directory. | Good: any workflow in the package references skills by ID; shared skills have exactly one home. |
| **Versioning / hashing fit** | Hash inputs vary with build output layout. | Hash inputs vary and duplicate. | The package `skills/` tree is the canonical hash input at discovery time, identical in source and published package. |

**Recommended convention (adopted in ADR-004 §3 / Consequences):** skills shipped inside a Backstage agent backend plugin live in a **top-level package `skills/<skill-name>/` directory exported as package assets** (Option C). Workflow-private helper content that is genuinely never shared may remain colocated with its workflow (Option B) as a documented exception, but it is then ineligible for cross-workflow disclosure and catalog indexing as a reusable skill. Option A is rejected: it buries content in the source tree, breaks asset copying, and couples discovery to build internals.

## 7. Inline One-Line Prompt Escape Hatch & CLI Validation Rules

### 7.1 Fluent API surface

The fluent LLM call API accepts **either** a `skillRef` **or** an explicit inline prompt option (for example, `default` / `prompt`) — never both:

```typescript
// Packaged skill (normal path): resolved, digest-verified, disclosed via load_skill
ctx.ai.generateText({ skillRef: { skillId: 'docker-service-scaffold', pin: '<commit-sha>' }, input });

// Explicit inline escape hatch: for genuinely trivial one-line prompts only
ctx.ai.generateText({ default: 'Summarize this build log in one sentence.', input });
```

Guardrails on the inline option:

1. **Mutual exclusion:** `skillRef` and `default` are mutually exclusive at the type level and at compile time.
2. **Triviality ceiling:** inline prompts are single-string, length-capped `[TBD: threshold]`, and may not declare tool schemas, multi-step instructions, or `allowed-tools` — anything needing those must become a skill pack.
3. **No system-role elevation:** inline prompts enter the same prompt-assembly path as skill content and never write to the privileged system instructions directly.
4. **Full telemetry parity:** inline prompts are stamped onto spans (`gen_ai.prompt.version` records the workflow definition revision instead of a bundle version) so analytics do not develop a blind spot.
5. **CLI visibility:** the CLI reports every inline-prompt call site (§8) so reviewers can spot escape-hatch overuse during PR review.

### 7.2 CLI validation rules (contract for the CLI repository)

The CLI must enforce, for any repository containing skill packs or fluent workflow code:

- **`SKILL.md` metadata:** the §2.4 frontmatter contract (required fields, length and character rules, no angle brackets, no invisible Unicode).
- **Immutable pinning:** every external skill/tool reference resolves to a full-length Git commit SHA or OCI `sha256:` digest; floating branches/tags fail validation.
- **Inline-prompt guardrails:** every `default` / inline call site satisfies §7.1 (mutual exclusion, length ceiling, no tool schemas); violations are errors, and all call sites are listed in the report for reviewer visibility.
- **Layout conformance:** pack directories match §2.3; `scripts/` files declare runtime prerequisites in `compatibility`; no credentials or network-exfiltration patterns in `scripts/`; `references/` and `assets/` contain no executable instructions masquerading as data.

## 8. Explicit Cross-Repository Follow-Up

> **The platform CLI lives in a separate repository in the organization.** The items below are the exact deliverables that must be implemented there; they are normative for launch (ADR-004 §6) but are **not** implemented in this repository.

### 8.1 CLI commands to implement

| Command | Behavior |
| :-- | :-- |
| `ai-crew skill lint <path...>` | Validates pack layout (§2.3) and `SKILL.md` frontmatter (§2.4); exits non-zero on any violation. |
| `ai-crew skill scan <path...>` | Runs the §2.5 policy checks (static script analysis, secret scan, hidden-Unicode lint, semantic prompt-injection / tool-poisoning audit). |
| `ai-crew skill verify-pins <path...>` | Validates that all external references are immutable commit SHAs / OCI digests and recomputes directory SHA-256 hashes for comparison against catalog annotations. |
| `ai-crew skill digest <path>` | Emits the canonical SHA-256 content hash of a skill directory (and linked tool schemas) for Entity Provider annotation. |
| `ai-crew workflow lint <path...>` | Validates fluent workflow source: inline-prompt guardrails (§7.1) and `skillRef` pin presence; lists all inline call sites. |

### 8.2 SARIF / JSON output contract

- Every command supports `--format sarif` and `--format json`; SARIF output must be valid SARIF v2.1.0 so results integrate with GitHub Code Scanning and Backstage security plugins.
- Rule IDs are stable, namespaced (`ai-crew/skill/*`, `ai-crew/workflow/*`), and versioned; each result carries `skillId` or call-site location, severity, and a remediation message.
- JSON output is a machine-readable superset used by the Entity Provider and CI bots (digest values, pin resolutions, inline call-site inventory).

### 8.3 CI gate checks to implement

- A reusable CI workflow (GitHub Actions / GitLab CI) that runs `lint`, `scan`, and `verify-pins` on every PR touching `**/SKILL.md`, `**/skills/**`, or fluent workflow source, uploads SARIF results, and **blocks merge on any failing check**.
- A scheduled re-verification job that recomputes digests of merged packs and opens an alert issue on upstream drift (defense-in-depth behind runtime fail-closed verification).
- Provenance/attestation emission for packs passing all gates (build attestation referencing the commit SHA), consumable by the Entity Provider.

## 9. Subsystem Responsibility & Target REQ Mapping

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-- | :-- | :-- |
| `01 workflow-authoring-sdk` | GitOps bundle authoring conventions; branch-and-PR agent authoring with taint guard; inline-prompt escape hatch on the fluent LLM call API; plugin `skills/` package layout convention (§6). | `REQ-1xx` (TBD) |
| `03 agent-reasoning-runtime` | Progressive disclosure (compact index → just-in-time hydration); lower-trust rendering of skill content; disclosure token budgets. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | Skill as a governed capability artifact: Entity Provider pinning and digest annotations, runtime hash verification, `load_skill` capability envelope, `allowed-tools` dispatch enforcement. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` | None — consumes the guarantee that Git is the only skill/prompt authority; no skill content is persisted to memory stores as an authority. | N/A |
| `07 nfrs-security-observability` | CI admission gates (§2.5), SARIF/JSON report contract, attestation, audit guarantees, span version stamping contract with ADR-003. | `REQ-0xx` (TBD) |

## 10. Sources

- `docs/incoming/SKILL_PACKS.md` — full note (layout, frontmatter fields, packaging considerations, supply-chain controls, Backstage enforcement gates)
- `docs/incoming/LANGFUSE_PROMPT_MGMT.md` — §Analysis: "Two Competing Sources of Truth" vs. Your Skills Supply Chain Scope; §How to Resolve Both Decisions Cleanly
- `docs/PLANNING.md` — §Proposed RFC Groupings, conditional candidate 13
- `docs/discovery/01-workflow-authoring-sdk.md` — §GitOps-Managed Modular Skill Bundles & Eligibility Manifests; §Immutable Control Plane, Branch-and-PR Skill Authoring & Revision Pinning; §Immutable Digest & Commit-SHA Pinning for External Skills and MCP Servers; §Model-Agnostic Skill Authoring & `testedModels` Frontmatter
- `docs/discovery/03-agent-reasoning-runtime.md` — §Progressive Skill Disclosure, Cache-Safe Hydration & Sub-Agent Encapsulation; §Progressive `<available_skills>` Disclosure; §Progressive Disclosure: Lazy Agent Skills (`SKILL.md`) & Entity-Scoped Instructions
- `docs/discovery/04-tool-and-capability-registry.md` — §Zero-Trust MCP & Skill Supply Chain: Digest Pinning, Anti-Rug-Pull Verification & Pod Isolation; §On-Demand `load_skill` Capability (GitOps Digest-Pinned); §Scoped Tool Exposure & Dynamic Skill Loading
- `docs/discovery/07-nfrs-security-observability.md` — §Sandbox Network Containment & Skill Supply-Chain Security Gates; §CI Validation & Security Gates for Agent-Authored Skill PRs; §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation; §Agent Capability Pack Supply-Chain & Tenant Enablement Governance
- `docs/requirements/RELEASE-SCOPE.md` — §5 SD-18; §8 OWN-08; `3.1.UR-03`, `3.7.UR-05`
- `docs/adr/ADR-003-otel-genai-observability-and-optional-langfuse.md` — span version-stamping contract consumed by §2.1




