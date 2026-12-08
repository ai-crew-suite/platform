# ADR-018: Public Stable Surfaces and Upgrade-Evidence Bar

- **Status:** Accepted
- **Date:** 2026-12-04
- **Originating Subsystem:** 01 Workflow Authoring SDK
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-19; CD-15; RFC-001 (Q2, Q10), RFC-002, RFC-006, RFC-200 (Q5), RFC-400, RFC-501; CF-10; `3.1.PL-05`, `3.2.PL-08`
- **Dependent REQ IDs:** REQ-049, REQ-101–REQ-102, REQ-107–REQ-108, REQ-115, REQ-131–REQ-133, REQ-135–REQ-136, REQ-203–REQ-205, REQ-234, REQ-303–REQ-305, REQ-309, REQ-524, REQ-601, REQ-603–REQ-604, REQ-616–REQ-619, REQ-631, REQ-638–REQ-639
- **Supersedes:** None

## Context

SD-19 (Public stable surface) was the final open Scope Decision and the release-readiness blocker (CD-15): before the first public release, the platform must decide which surfaces are public and semver-stable, and must show — through a representative upgrade — that workflow definitions and in-flight Temporal runs survive the next release. Three boundaries had deferred this call to SD-19 without deciding it:

- **RFC-001** records "Which surfaces are semver-stable → SD-19" as out of scope, and leaves **Q2** (is Zod the sanctioned schema library for public contracts, and how do its major versions affect SD-19 stability?) and **Q10** (do extension manifest `name + version` entries participate in workflow definition revision identity and the CD-15 upgrade evidence?) open. Its §4 Stability note warns that if SD-19 marks the extension contract semver-stable, hook semantics become part of that contract.
- **RFC-002** settles the mechanics — Graph IR pinned at run start, all attempts of an Activity run the same pinned handler revision (Q15 → ADR-014), interpreter logic versioned with `patched` / `getVersion` (§2.7), Activity-hosted upcasters — but records no tiering of which surfaces those mechanics make public.

- **RFC-200** proposes the CD-15 upgrade path (Worker Versioning with Pinned behavior, invariants V1/V2, upgrade-on-`continueAsNew`, draining old versions) but leaves **Q5** (revision identity: is `handlersDigest` part of revision identity or a separate code identity? bundle vs source digest?) open, and lists as a consumed contract *"SD-19: whether `DefinitionManifest` and `RunEnvelope` are public stable surfaces"* (line 548). No RFC defines an `irVersion` field; the token `irVersion` appears only in the SD-19 open section of release scope.

`SD-19` and `CD-15` together require: a V1 SemVer-Stable Surface Matrix (`v1.0.0` vs `@alpha` vs `@internal`); the `irVersion: 1` / `manifestVersion: 1` and canonical revision-identity rules; and a concrete three-part pre-release Upgrade-Evidence Bar that CI must pass before cutting `v1.0.0` and every `v1.x`. This ADR locks those decisions on the existing contracts — no new RFC. Product scope resolution on existing contracts (cf. resolved SD-04/SD-20/SD-21 pattern).

RFC-400, RFC-501, and RFC-006 each already encode a piece of the versioning story this ADR classifies, rather than redesigning it: RFC-400 mints an immutable `CapabilityDescriptor.version` on every change and binds approval digests to it; RFC-501 §2.10 requires boot-validated, total upcaster chains over `schemaVersion` per persisted record family; RFC-006 versions the `AgentStreamPart` wire union (`schemaVersion: 1`, additive-only, breaking changes bump with upcasters).

## Decision

### 1. V1 SemVer-Stable Surface Matrix

**Tier 1 — `v1.0.0` Public SemVer-Stable SDK & Extension Points (01, 04, 06).**

- **Authoring SDK (RFC-001):** `defineWorkflow()`, `.addStep()`, `.addChoice()`, `.addParallelForEach()`, `.addStreamingStep()`, `.addHypothesisFork()`, `.configureVersion()`, `AgentContext` (`ctx.*`), and behavioral middleware (`WorkflowExtension` — single `.extend()` entry point per RFC-001 Decision B1). ADR-017 primitives (`.addStreamingStep`, `.addHypothesisFork`, `.configureVersion`) are in this tier by virtue of their launch inclusion.
- **Plugin & Driver Extension Points:** `CapabilityDescriptor` (RFC-400 — `effect × reversibility × mode × riskFloor × standing × slotProvenance × dataClass × trustTier` fields plus immutable `version`), the 30 canonical category intent interfaces (`CF-10`), `CredentialExchangeAdapter` (ADR-015), `RedactionRuleManifest` (RFC-004), `AgentWebhookExtensionPoint` (resolved SD-04), and `VoiceProviderExtensionPoint` / `VoiceClientExtensionPoint` (RFC-008).
- **Schema-boundary rule (RFC-001 Q2, resolved):** Public TypeScript packages accept **Standard Schema (`@standard-schema/spec`) / JSON Schema** at public contract boundaries rather than exposing raw Zod internal types, insulating downstream plugins from Zod major-version churn. Zod remains an internal authoring/validation implementation detail (e.g., `z.any()` ban, state-schema validation); plugin-facing contracts must not leak Zod-specific types whose major versions would force downstream breaking changes.
**Tier 2 — `v1.0.0` Schema-Versioned Serialization (`irVersion: 1`, `manifestVersion: 1` — 01, 02, RFC-200).**

- `DefinitionManifest` and `graphIR` include explicit integer version fields (`irVersion: 1`, `manifestVersion: 1`) persisted in PostgreSQL and pinned at Temporal workflow start (RFC-002 §2.1). The manifest shape already sketched in RFC-200 §2.12 (`manifestSchemaVersion: 1`) is `manifestVersion: 1` under this ADR; `graphIR` carries its own `irVersion: 1`.
- **Canonical Revision Identity (RFC-200 Q5 and RFC-001 Q10, resolved):** A workflow revision is identified by the triple **`(definitionId, manifestDigest, handlersDigest)`**, recorded together on the run and in the Revision Catalog:
  - `manifestDigest` hashes canonical `graphIR` + JSON Schema projections + `ExtensionManifestEntry[]` (`name` + `version` — so extension manifest entries **do** participate in revision identity and in the CD-15 upgrade evidence, answering RFC-001 Q10 *yes*).
  - `handlersDigest` hashes the compiled worker handler bundle (reproducible bundle digest, not source digest) and is **part of** the revision identity, not a separate code identity (answering RFC-200 Q5). `handlersDigest` is carried on every handler-executing Activity input per RFC-200 invariant V2.
  - Two builds producing the same IR with different handler code therefore mint different revisions; two builds with identical IR + identical handlers mint the same revision (no digest drift on unchanged definitions — relied on by evidence suite §1 below).

**Tier 3 — `v1.0.0` Control-Plane HTTP & SSE Wire Contracts (06, RFC-006, ADR-010).**

- Versioned REST endpoints (`/api/agent-orchestrator/v1/...`) and the `AgentStreamPart` SSE discriminated union (`schemaVersion: 1` per RFC-006). Additive-only changes under `v1` / `schemaVersion: 1`; breaking wire changes require `/v2` or `schemaVersion: 2` with boot-validated upcasters (RFC-006 §2.1 discipline).

**Tier 4 — `v1.0.0` Internal-Engine / Upcaster-Governed Seam (02, 05, RFC-002, RFC-501).**

- Platform interpreter changes use `patched` / `getVersion` (`3.2.PL-08`, RFC-002 §2.7) + Temporal Worker Versioning (`buildId` pinning, draining old versions per RFC-200 §2.5). Author handler changes need no version markers — they need revision pinning (Tier 2).
- Persisted PostgreSQL record families (`RunStore`, `SessionStore`, `ArtifactSink` metadata) carry `schemaVersion` with boot-validated total upcaster chains (RFC-501 §2.10, CD-14). This registry is strictly separate from Temporal workflow versioning (payload shape vs. workflow-code replay compatibility — RFC-501 §2.10).

**Tier 5 — `@alpha` & `@internal` Surfaces (excluded from the `v1.0.0` SemVer lock).**

### 2. CD-15 Pre-Release Upgrade-Evidence Bar (Mandatory CI Gate)

Before cutting `v1.0.0` and every `v1.x` release, CI must execute and pass all three suites:

1. **Definition & `irVersion: 1` Compatibility Suite.** Compiles V1 workflow definitions and loads golden `DefinitionManifest` / `irVersion: 1` fixtures on `v1.x` without breaking changes or digest drift on unchanged definitions (Tier 2 identity — `(definitionId, manifestDigest, handlersDigest)` must be stable for unchanged inputs).
2. **In-Flight Temporal Run Survival Suite (`Worker.runReplayHistories()` + Rolling Worker Rollout).**
   - Replays recorded `v1.0` Temporal workflow histories — covering runs suspended across **HITL approvals (`RFC-400`)**, **`reauth_required` pauses (`RFC-201`)**, **`ask_questions` clarifications (`CF-14`)**, **`.configureVersion` mid-flight state migrations (`ADR-017`)**, and **`continueAsNew` boundaries (`RFC-501`)** — against the `v1.x` interpreter plus `patched`/`getVersion` (RFC-002 §2.7) and `RFC-501` upcasters, with **zero `DeterminismViolationError`s**.
   - Verifies multi-version worker deployment (`buildId` `v1.0` draining alongside `v1.x` Current, RFC-200 §2.5) completes pinned in-flight `v1.0` runs cleanly (invariants V1/V2; upgrade-on-`continueAsNew` only onto a version serving the same `(revision, handlersDigest)`).
3. **Control-Plane HTTP & SSE Wire Compatibility Suite.** Automated contract tests verifying `v1.0` REST and `AgentStreamPart` (`schemaVersion: 1`) SSE clients against `v1.x` responses (Tier 3 — additive-only under `v1`/`schemaVersion: 1`).

## Alternatives Considered

1. **Lock only the SDK, leave serialization/wire internal** — Rejected. Persisted `DefinitionManifest`/`graphIR` and the `AgentStreamPart` union are consumed across processes and by downstream plugins; without `v1.0.0` version fields and an upgrade-evidence bar, any `v1.1` change could silently break stored definitions, in-flight runs, or third-party SSE clients — exactly what CD-15 forbids.
2. **Expose raw Zod types at public contract boundaries (RFC-001 Q2 as originally framed)** — Rejected. Zod major-version churn would leak into every downstream plugin's public signatures, forcing breaking changes outside the platform's control. Standard Schema / JSON Schema at the boundary keeps Zod an internal implementation choice. Zod internally stays banned from `z.any()` and state schemas are validated at runtime.
3. **Revision = IR only; `handlersDigest` as a separate code identity (RFC-200 Q5 alternative)** — Rejected. Two builds with the same IR but different handler code would collide on one revision, breaking replay pinning ("all attempts run the same pinned handler revision", RFC-002 Q15) and CD-15 evidence. The `(definitionId, manifestDigest, handlersDigest)` triple is the canonical identity; `handlersDigest` is part of it.
4. **Exclude extension manifest entries from revision identity (RFC-001 Q10 alternative)** — Rejected. Changing an extension `name`/`version` changes compiled behavior the same way changing a capability would; excluding it would let a silent behavior change ride an unchanged revision past the CD-15 compatibility suite. Entries participate in `manifestDigest`.
5. **Fold Goal Reconciliation into `v1.0.0` stable** — Rejected. ADR-012 ships it as a narrow opt-in slice gated behind its own preregistered pre-scale comparative evaluation; marking it semver-stable before that gate passes would freeze an unproven surface. It stays `@alpha` until that gate passes.

## Consequences

- `SD-19` and `CD-15` resolved; this is the **final open Scope Decision** — the Unresolved Scope Decisions table in `RELEASE-SCOPE.md` becomes empty.
- RFC-001 Q2 and Q10 resolved by this ADR (Tier 1 schema-boundary rule; extension entries in `manifestDigest`). RFC-001 remains Draft for its remaining open questions (Q1, Q3–Q8, Q11–Q12), but hook semantics are now part of the `v1.0.0` contract per its §4 Stability note.
- RFC-200 Q5 resolved by this ADR (Tier 2 triple identity, bundle digest). Remaining RFC-200 open questions (Q4, Q6–Q8, Q10, Q12–Q14) are unaffected; the retention-ceiling `[TBD: threshold]` (Q7) and Worker Versioning readiness spike (Q8) still gate acceptance of RFC-200 but no longer block the stability decision.
- Subsystem passes that draft `REQ-###` must implement suites §1–§3 as pre-release CI gates (Owner: 02 for §2, 01 for §1, 06 for §3; consolidated in 07 per `3.7.PL-15`/`3.7.PL-16` harness discipline). All thresholds that remain `[TBD: threshold]` (e.g., RFC-200 Q7 retention ceiling, minimal draining pollers) must be fixed before the bar can be executed — they do not reopen this ADR's tiering.
- `@alpha`/`@internal` surfaces may change without a major-version bump; promoting any Tier 5 surface into Tiers 1–4 requires a new ADR and passing §1–§3 against its promotion candidate.

## Sources

- `docs/requirements/RELEASE-SCOPE.md` — §5 `### SD-19 (Open)` historical section (five boundaries + audit prompt, superseded by Resolved — SD-19); §2 CD-15; §10 Release Readiness item 6; `3.1.PL-05`; `3.2.PL-08`
- RFC-001 (portable core / middleware) — §1.3 scope row "Which surfaces are semver-stable → SD-19"; §2.2 public-schema insulation (CD-15); §4 Stability; Q2 and Q10; §6 contracts-consumed "SD-19: stability tier"
- RFC-002 (determinism, retries, resilience) — §2.1 pinned IR + Q15 same-revision attempts; §2.7 interpreter versioning / upcasting placement
- RFC-200 (control-plane / worker topology) — §2.3–§2.5 manifest, Revision Catalog, version routing, CD-15 upgrade path; §2.12 contracts; Q5; §6 contracts-consumed "SD-19: whether `DefinitionManifest` and `RunEnvelope` are public stable surfaces"
- RFC-400 (capability governance) — `CapabilityDescriptor.version`, approval digest binding
- RFC-501 (state, resume, memory lifecycle) — §2.10 boot-validated upcaster registry; separation from `patched`/`getVersion`
- RFC-006 (stream protocol) / ADR-010 — `schemaVersion: 1`, additive-only rule
- ADR-012 / RFC-007 (Goal Reconciliation α gate); ADR-017 (`.configureVersion` migrations in the survival suite); ADR-015 (Token Broker); RFC-004 (redaction manifest); RFC-008 (voice extension points); SD-04 (webhook extension point); CF-10 (30 category intents)
- **`@alpha`:** Opt-in Goal Reconciliation (ADR-012 — gated behind its SD-06 preregistered pre-scale comparative evaluation gate; its own pre-scale gate in RFC-007 §2.9 remains distinct from the CD-15 bar below).
- **`@internal`:** Internal PostgreSQL projection tables (`RunStore` / `FinOpsLedgerStore` rebuildable projections per RFC-501), worker-internal RPC envelopes (`RunEnvelope` per RFC-200), and synthetic CI fixtures (`3.7.PL-15`). The `DefinitionManifest` content itself is a Tier 2 versioned artifact (consumed by the control plane and workers) even though the *internal envelopes* that carry it in-process are `@internal`.