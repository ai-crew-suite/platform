# RFC Notes

**Write one cohesive, cross-cutting RFC (`RFC-0xx`) that covers the end-to-end artifact spillover orchestration across all four layers**, rather than splitting it into four separate per-subsystem RFCs.

Because those four behaviors are tightly coupled parts of a single producer-to-consumer lifecycle, splitting them into separate RFCs creates artificial boundaries and makes it harder to verify that the contracts match at each handoff.

## Why One End-to-End RFC Works Better Here

1. **Single Contract & Sequence Flow:**
   An `ArtifactReference` produced by `CapabilityGateway` (`04`) must carry the exact fields (`artifactId`, `byteSize`, `lineCount`, `redactionState`, `retentionPolicy`) that `ArtifactSink` (`05`) persists, `Temporal` (`02`) passes as a claim-check pointer, `ModelExecutor` (`03`) exposes to `read_artifact_lines` / `grep_artifact`, and `Security` (`07`) authorizes on read. Designing that shared payload contract in one RFC guarantees all four layers align.
2. **Avoids Circular Blockers:**
   If `RFC-402` (spillover trigger) depends on `RFC-501` (`ArtifactSink`), which depends on `RFC-003` (redaction/RBAC policy), you have to read three files just to evaluate one design trade-off. One cross-cutting `RFC-0xx` (allocated from the `07` Cross-Cutting `RFC-001`–`RFC-099` block) holds all open questions in one place.
3. **Clean Fan-Out to Subsystem Requirements:**
   Once that single `RFC-0xx` is `Accepted` (and distilled into one or two `ADR-###` records), each `SUBSYSTEM` pass simply reads that same `RFC-0xx` / `ADR-###` and writes only its slice of the requirements (`REQ-0xx`, `REQ-3xx`, `REQ-4xx`, `REQ-5xx`).

## How to Structure That Single Cross-Cutting RFC

To keep a multi-layer RFC scannable without losing detail, organize its sections by **shared contract first, layer-by-layer responsibilities second**:

- **Header Metadata:**
  - `RFC ID`: `RFC-002` (from Cross-Cutting `001–099` block)
  - `Impacted Subsystems`: `01`, `02`, `03`, `04`, `05`, `06`, `07`
  - `Resolves`: Lists all related `BD-##`, `OWN-##`, `CF-##`, and `SD-##` items across those layers
- **Section 1 — End-to-End Flow & Shared `ArtifactRef` Contract:**
  - One sequence diagram from `CapabilityGateway` → `RedactionEngine` → `ArtifactSink` → `Temporal` → `ModelExecutor` → `Run Inspector`, plus the shared TypeScript `ArtifactRef` schema.
- **Section 2 — Layer-by-Layer Open Decisions & Options:**
  - Dedicated subsections for each layer's unresolved questions (`07` Redaction/RBAC on stored artifacts, `05` `ArtifactSink` storage/windowing/retention, `04` `CapabilityGateway` spillover thresholds, `03` `ModelExecutor` preview & inspection tools, `01` `ctx.*` author SDK exposure).
- **Section 3 — Resolution Checklist & Target `REQ-###` Mapping:**
  - A table mapping each resolved decision to the exact subsystem file (`01`–`07`) that will own the resulting `REQ-###`.

Note: The only time you would split a sub-topic out into its own separate RFC is if one piece turns out to be a massive, independent design problem—for instance, if `ctx.*` workflow authoring ergonomics in `01` needs a deep TypeScript generic design spike that shouldn't block finalizing `ArtifactSink` storage.

## What That End-to-End RFC Actually Does

In your `3.5.PL-03` artifact spillover example, `RFC-002` earns its existence by doing **four concrete pieces of design work**:

1. **Resolves the Active Design Conflicts (`BD` / `CF` / `OWN` / `SD`):**
   - *Storage Security (`07` vs. `05`):* Does `ArtifactSink` store raw encrypted blobs (requiring redaction every time `ModelExecutor` or `Run Inspector` reads a slice) or must `RedactionEngine` scrub payloads *before* persistence (and what happens when reversible tokens expire across runs)?
   - *Author SDK Boundary (`01` vs. `05`):* Does `ctx.artifacts.*` expose raw `ArtifactSink` writes to workflow authors, or are artifacts strictly managed behind `CapabilityGateway` and `Temporal` claim-checks?
   - *Dual-Threshold Alignment (`02` vs. `03` vs. `04`):* How does `CapabilityGateway`'s spillover threshold interact with Temporal's payload size limit (claim-check) vs. `ModelExecutor`'s context token budget?
2. **Defines the Shared Wire Contracts (TypeScript Schemas):**
   - Specifies the exact `ArtifactRef` pointer passed through Temporal workflow history (`{ artifactId, contentType, byteSize, lineCount, redactionMode, sha256, expiresAt }`) and the `ArtifactSink` interface (`put`, `readLines`, `grep`, `delete`) so `02`, `03`, `04`, `05`, and `06` compile against the exact same contract.
3. **Establishes Failure Modes & Security Invariants:**
   - Defines what happens when an artifact expires mid-run (e.g., during a multi-day Temporal human-approval pause), how per-read RBAC checks verify the requesting principal against the workflow's session lineage, and how `grep_artifact` prevents ReDoS or context flooding.
4. **Fans Out Ownership into `REQ-###`s (The Exit Checklist):**
   - Once you sign off on `RFC-002` (and distill the core architectural rules into an `ADR-###`), the final section tells each `SUBSYSTEM` pass which `REQ-###`s to write—and then `RFC-002` is done (archived or marked `Accepted → ADR-###`).

## Quick Rule of Thumb

- **All layers agree on the contract, and zero trade-offs remain?** → **Skip the RFC.** Just write `REQ-###`s in `03`, `04`, `05`, and `07` and connect them via `Links:`.
- **Layers have open trade-offs, competing options, or shared data structures that need design work?** → **Write one cross-cutting `RFC-0xx`** to hammer out the shared contract, resolve the open questions, and hand clean specs off to each subsystem.