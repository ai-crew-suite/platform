# RFC-004: Shared Redaction Policy and Boundary Enforcement

- **Status:** Accepted → ADR-008
- **RFC ID:** `RFC-004`
- **Originating Subsystem:** 07 Cross-Cutting (NFRs, Security, Observability & Testing) — canonical owner of redaction policy and guarantees per OWN-03
- **Impacted Subsystems:** 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs/Security/Observability. 01 (authoring surface) consumes the compiled policy but doesn't define it.
- **Related Candidates:** **BD-09** (resolves); **CF-02** (resolves); **OWN-03** (resolves); **SD-14** (resolves). Registers planning **Proposed RFC #7** from `docs/PLANNING.md` (grouping number, not an RFC ID). Adds **DF-10** (reversible/ephemeral tokenization), **DF-11** (DSSE attestation), **DF-12** (automated PITR/DR drill orchestration), **DF-13** (customer-managed BYOK key-rotation workflows). Consumes **ADR-003** (span-redaction gate already decided), **ADR-006 / RFC-501** (pre-persistence gate consumer, `AuditLogSink` interface boundary), and **ADR-007 / RFC-400** (output redaction handoff, governance audit events).
- **Related Capability Map IDs:** `3.3.PL-05`, `3.3.UR-01`; `3.4.PL-02`; `3.5.PL-10`; `3.6.PL-02`, `3.6.PL-11`; `3.7.PL-04`, `3.7.PL-05`, `3.7.PL-13`, `3.7.UR-01`.
- **Dependent REQ IDs:** REQ-004, REQ-007–REQ-013, REQ-019–REQ-020, REQ-024, REQ-027, REQ-045, REQ-051, REQ-115, REQ-119, REQ-210, REQ-301–REQ-302, REQ-306, REQ-309–REQ-310, REQ-316–REQ-320, REQ-322–REQ-323, REQ-325–REQ-330, REQ-333, REQ-405, REQ-411, REQ-426–REQ-427, REQ-509, REQ-516, REQ-518, REQ-520–REQ-522, REQ-533–REQ-534, REQ-540, REQ-610, REQ-621, REQ-623–REQ-624, REQ-626, REQ-628, REQ-632–REQ-633, REQ-635
- **Target ADR(s):** [ADR-008](../adr/ADR-008-shared-redaction-engine-and-compliance-posture.md)

## 1. Problem Statement & Constraints

### 1.1 Resolution

BD-09, CF-02, OWN-03, and SD-14 are resolved by ADR-008 and this RFC. This document is the registered form of planning **Proposed RFC #7** (*Shared redaction policy and boundary enforcement*). The platform launches with **irreversible-only redaction** through one centralized `RedactionEngine` consumed by five thin boundary adapters, defers reversible tokenization behind a preserved seam, adopts a **"Designed-For Regulated Deployments"** compliance posture (no formal certification claims at launch), and defines the policy-driven WORM `AuditLogSink` pipeline with two distinct acknowledgment states. This RFC is normative for the contracts it specifies.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** in this document are normative. TypeScript blocks define contract shape; concrete source-file layout remains an implementation concern under CD-03.

### 1.2 Non-negotiable invariants

| Reference | Required constraint |
| :-- | :-- |
| CD-08 | No raw secrets or live credentials in workflow state, Temporal history, checkpoints, telemetry, artifacts, memory, or streams. Only opaque references cross those boundaries. |
| CD-14 | Invalid redaction configuration, rule manifests, or audit policy fails boot, not first run. |
| CD-07, ADR-001, RFC-201 | `tenantId` is verified server-side; redaction and audit never trust caller-supplied scope; authorization failures fail closed. |
| CD-04, RFC-002, RFC-200 | Redaction inside workflow runs executes in Temporal Activities on dedicated workers; deterministic workflow code performs no scanning I/O. |
| ADR-003 | Span attributes are redacted before span serialization and OTLP export; telemetry export never blocks or fails Activities. |
| ADR-006 / RFC-501 | The pre-persistence gate (mandatory, non-overridable) runs before any text reaches PostgreSQL governed memory or embeddings; `AuditLogSink`'s append-only interface and correlation boundary are consumed, with WORM/ack-mode/compliance details owned here. |
| ADR-007 / RFC-400 | `CapabilityGateway` hands outputs to the redaction gate before history/offload; governance audit event schemas are consumed; approval payloads carry digests, never sensitive echoes. |
| Widen-never-weaken | Operator and driver rules may only add restrictions to the mandatory baseline; no configuration may remove or loosen baseline protections. |

### 1.3 Ownership boundary (OWN-03 resolved)

| Concern | Canonical owner |
| :-- | :-- |
| `RedactionEngine`: detection rulesets, policy semantics, placeholder grammar, compliance guarantees | **07 Cross-Cutting** (single owner of policy and guarantees) |
| `RedactionRuleManifest` export contract | 07 (contract); each driver/plugin supplies its own manifest |
| Boundary enforcement points (the five adapters) | Each subsystem owns **its own** adapter enforcement point (03 model gate, 04 gateway gate, 05 persistence gate, 06 stream gate, 07 telemetry gate) — thin interceptors over the shared engine |
| WORM `AuditLogSink` pipeline, event taxonomy, acknowledgment states, retention | 07 (standard and guarantees); 05 (PostgreSQL operational store); 06 (admin/operator surfaces) |
| Compliance posture claims and `config.d.ts` policy surface | 07 (posture), 06 (`3.6.PL-11` typed configuration) |
| KMS envelope encryption for artifacts/payloads (`3.7.PL-13`) | 07 (policy seam); 05 (ArtifactSink write path) |

### 1.4 Scope limits

This RFC owns payload treatment (detection, redaction, blocking) and the audit pipeline; it does not own the run-event wire protocol or SSE event framing (BD-06 — resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](./RFC-006-canonical-run-event-and-stream-protocol.md)), Temporal payload-codec encryption (02), approval digest mechanics (ADR-007), memory write-gate provenance policy (ADR-006), or budget accounting (OWN-02 — resolved by [ADR-009](../adr/ADR-009-finops-accounting-currency-and-budget-invariants.md) / [RFC-005](./RFC-005-budgets-and-finops-accounting.md)). The "Model response → runtime" ingress treatment is an ingress classification/scrubbing stage of the model gate (§2.4.2), not a separate engine. Reversible tokenization, DSSE attestation, automated PITR/DR drill orchestration, and customer-managed BYOK rotation are explicitly deferred (DF-10–DF-13) with seams preserved.

## 2. Proposed Architecture & Shared Contracts

> This section is normative following acceptance into ADR-008. The heading retains the standard RFC template name.

### 2.1 Irreversible-by-default redaction; deferred tokenization seam (CF-02 resolved, DF-10)

**CF-02 is resolved in favor of irreversible redaction at launch.** V1 ships exclusively with `STRICT_REDACT` mode: matched secrets, PII/PHI, and sensitive topology are masked in place with deterministic typed placeholders — `[REDACTED:SECRET]`, `[REDACTED:PII]`, `[REDACTED:TOPOLOGY]`, or `[REDACTED:<RULE_ID>]` — and there are **zero restoration vaults or mapping tables anywhere in V1**. This follows 07 §Irreversible Egress Redaction & Ban on Re-Identification Vaults and rejects the launch form of 03 §Reversible PII / PHI Tokenization Proxy.

**Deferral rationale (DF-10).** Reversible tokenization (`EPHEMERAL_TOKENIZE`) introduces edge cases that are disproportionate to its day-one value:

1. **Temporal retries:** the placeholder→plaintext map must either live in worker memory (lost on restart, breaking detokenization on retry) or persist as a sensitive re-identification vault (a new breach target that contradicts CD-08's spirit).
2. **Streaming SSE chunk splits:** placeholders can straddle chunk boundaries (`{{CLUST` + `ER_01}}`), corrupting both the wire protocol and any downstream detokenizer.
3. **LLM placeholder alteration:** models paraphrase, truncate, or hallucinate placeholders, silently breaking round-trip fidelity or — worse — mapping a placeholder to the wrong entity.

One centralized engine in irreversible mode solves the overwhelming majority of real-world secret/PII leakage on day one with zero vault liability. **Seam preserved:** `RedactionEngine` retains a `mode: 'STRICT_REDACT' | 'EPHEMERAL_TOKENIZE'` parameter — defaulting to and **enforcing** `'STRICT_REDACT'` in V1 (any other value fails closed at boot and at call time) — plus the structured placeholder grammar below, so reversible tokenization can be added post-launch without rewriting boundary adapters:

```typescript
export type RedactionMode = 'STRICT_REDACT' | 'EPHEMERAL_TOKENIZE';

/** V1: always STRICT_REDACT. EPHEMERAL_TOKENIZE is reserved by DF-10 and
    MUST be rejected at boot and call time until that deferral is lifted. */
export const LAUNCH_REDACTION_MODE: RedactionMode = 'STRICT_REDACT';

/** Structured placeholder grammar (V1 output, DF-10 input contract). */
export type RedactionPlaceholder =
  | '[REDACTED:SECRET]'
  | '[REDACTED:PII]'
  | '[REDACTED:TOPOLOGY]'
  | `[REDACTED:${string}]`; // RULE_ID form
```

### 2.2 Central `RedactionEngine` (OWN-03, `3.7.PL-04`)

One engine, compiled and validated at startup (CD-14), shared by every boundary adapter:

```typescript
export type RedactionAction =
  | 'REDACT'        // mask in place, continue
  | 'REJECT_WRITE'  // block persistence of the offending payload
  | 'BLOCK_EGRESS'; // abort the outbound call entirely

export interface RedactionFinding {
  readonly ruleId: string;
  readonly ruleSource: 'baseline' | 'operator' | 'driver';
  readonly action: RedactionAction;
  readonly placeholder: RedactionPlaceholder;
  readonly span: { readonly start: number; readonly end: number };
}

export interface RedactionResult {
  readonly text: string;               // redacted output (or unchanged)
  readonly findings: readonly RedactionFinding[];
  readonly blocked: boolean;           // true when any REJECT_WRITE/BLOCK_EGRESS fired
}

export interface RedactionEngine {
  /** Scan and redact free text. Pure and deterministic; no I/O. */
  redactText(
    text: string,
    options: { readonly destination: RedactionDestination },
  ): RedactionResult;

  /** Scan a structured payload: apply driver structuredPaths first,
      then global rules on serialized values. */
  redactStructured(
    payload: unknown,
    options: {
      readonly destination: RedactionDestination;
      readonly manifest?: RedactionRuleManifest;
    },
  ): { readonly payload: unknown; readonly findings: readonly RedactionFinding[]; readonly blocked: boolean };
}

export type RedactionDestination =
  | 'model-egress'      // outbound to LLM provider
  | 'model-ingress'     // inbound model response parts
  | 'tool-output'       // CapabilityGateway results → history/ArtifactSink
  | 'tool-argument'     // outbound tool arguments
  | 'persistence'       // SessionStore/PostgreSQL governed memory/@vectorstores/ArtifactSink writes
  | 'stream'            // SSE wire
  | 'telemetry';        // OTel spans/logs
```

The engine compiles three rule sources at startup, in strict precedence order:

1. **Mandatory non-overridable baseline:** curated Gitleaks rules compiled into linear-time `re2` instances (preventing ReDoS), `@redactpii/node` baseline PII patterns, and high-entropy detection. This floor cannot be disabled, removed, or weakened by any configuration ("widen, never weaken").
2. **Operator rules (`app-config.yaml` / `config.d.ts`, `3.6.PL-11`):** additional key/value patterns and per-destination action overrides that may only **add** restrictions. A rule that weakens a baseline action fails boot validation.
3. **Driver `RedactionRuleManifest`s** (§2.3): declarative per-driver rules for cross-tool leak protection and structured payload paths.

**Destination-specific actions** let policy express, per rule and destination, whether a finding masks (`REDACT`), blocks persistence (`REJECT_WRITE`), or aborts the call (`BLOCK_EGRESS`). **Opaque and provider-signed parts** (e.g., signed reasoning parts, encrypted tool-call metadata that cannot be inspected) are never silently bypassed: if a part cannot be inspected or redacted, policy either strips the part before egress or blocks the payload outright — it never forwards an uninspectable part on the assumption it is safe.

### 2.3 `RedactionRuleManifest` (driver-declared rules)

Every capability driver/plugin MAY export one manifest, boot-validated against the schema (CD-14); manifests never weaken the baseline:

```typescript
export interface RedactionRuleManifest {
  /** Stable manifest ID, namespaced per driver (e.g. 'kubernetes.core'). */
  readonly manifestId: string;
  /** Cross-tool leak protection applied to this driver's outputs regardless
      of shape (e.g. kube-env var patterns, CI header formats). */
  readonly globalPatterns: readonly {
    readonly ruleId: string;
    readonly pattern: string;        // re2-compatible; compiled at boot
    readonly action: RedactionAction;
  }[];
  /** jsonpath-plus selectors into structured responses whose values are
      masked without further scanning (e.g. '$.data.*', '$.stringData.*'). */
  readonly structuredPaths: readonly {
    readonly path: string;           // jsonpath-plus expression
    readonly action: RedactionAction;
  }[];
  /** Benign high-entropy identifiers exempt from entropy detection
      (e.g. Git SHAs, content hashes, UlIDs). */
  readonly entropyAllowlist: readonly {
    readonly ruleId: string;
    readonly pattern: string;
  }[];
}
```

### 2.4 The five mandatory boundary adapters

Adapters are thin, seam-specific interceptors that call the shared engine. Each subsystem owns exactly its own adapter; none re-implements detection.

#### 2.4.1 `CapabilityGateway` output & argument gate (`3.4.PL-02`)

Evaluates the driver's `structuredPaths` + global rules on raw tool responses **before** they enter Temporal workflow history or offload to `ArtifactSink`, and validates/scrubs outbound tool arguments (`tool-argument`) before dispatch — defense-in-depth against agents echoing secrets into external systems. Workflow inputs MUST be redacted/claim-checked **before** entering Temporal workflow start history (WB9). This is the redaction handoff named in ADR-007's gateway pipeline; the gateway supplies the manifest of the invoked driver. **WB29 (additive):** before any schema parsing, every untrusted JSON ingress boundary iteratively (non-recursively) rejects own `__proto__`, `prototype`, and `constructor` keys; external-string lookups use `Object.hasOwn` / `Map` (no prototype-less dictionaries); payload byte/depth/node-edge/string limits are enforced; raw stored revisions are preserved verbatim and read paths never silently inject unapproved defaults.

#### 2.4.2 `ModelExecutor` egress & ingress gate (`3.3.PL-05`)

Implemented as Vercel AI SDK `wrapLanguageModel` middleware:

- **Egress (`transformParams`):** scans the assembled `CoreMessage[]` — including PostgreSQL governed memory/RAG chunks and tool outputs — immediately before provider dispatch (`model-egress`). `BLOCK_EGRESS` findings abort the call as a non-retryable, sanitized error. On every L0 fallback candidate (`RFC-002 §2.2`), this gate MUST re-verify the run's `(tenantId, dataClass)` egress policy immediately prior to dispatch to that candidate; a candidate failing re-verification is skipped/blocked (`BLOCK_EGRESS`) and never dispatched to on the strength of an earlier candidate's checks.
- **Ingress (`wrapStream` / response wrap):** classifies and scrubs incoming model response parts — text, reasoning, tool calls, metadata — before routing downstream (`model-ingress`). Opaque or provider-signed parts that cannot be inspected are stripped or blocked per §2.2, never forwarded on assumption.

#### 2.4.3 Pre-persistence & embedding gate (`3.5.PL-10`)

Intercepts writes to `SessionStore`, PostgreSQL governed memory (`memory.add()`), `@vectorstores` embeddings, and `ArtifactSink` **before** persistence or embedding generation (`persistence`). This is the mandatory, non-overridable gate consumed by ADR-006's PostgreSQL governed memory write-gates. Raw credentials are strictly forbidden: `REJECT_WRITE` findings block the write and emit an audit event. Artifact payloads additionally pass `3.7.PL-13` field-level, `tenantId`-scoped envelope encryption on the write path — distinct from Temporal's payload codec and complementary to redaction (redaction shapes what may persist; encryption protects what does persist).

#### 2.4.4 `EventBroker` SSE stream gate (`3.6.PL-02`)

Applies a `fast-redact` fast path for hot streaming events plus full `RedactionEngine` scanning on the authenticated, anti-IDOR SSE pipeline (`stream`), unconditionally before any workflow-specific transformer hooks and before wire emission — covering `Last-Event-ID` resume and structured error events alike. Payload treatment only; event framing and replay are owned by the stream protocol (BD-06 — resolved by [ADR-010](../adr/ADR-010-canonical-run-event-and-sse-stream-protocol.md) / [RFC-006](./RFC-006-canonical-run-event-and-stream-protocol.md)).

#### 2.4.5 OpenTelemetry `SpanProcessor` & log gate (per ADR-003)

Scrubs span attributes (`gen_ai.*`, tool args/outputs) via `fast-redact` + `RedactionEngine` inside `onEnd(span)` before span serialization and OTLP export to Langfuse/Jaeger/Datadog (`telemetry`), and applies the same engine to structured log fields. Export failures never block or fail Activities (ADR-003).

### 2.5 Compliance posture at launch (SD-14 resolved)

**SD-14 is resolved: "Designed-For Regulated Deployments" — operationally complete, policy-configurable technical controls, with no formal compliance certification claims at launch.**

V1 ships the technical controls required to operate in SOC-2, HIPAA, and FINRA *environments*: irreversible redaction across all five boundaries, WORM-capable audit pipeline with completeness verification, separation of duties, tenant isolation with RLS, `tenantId`-scoped envelope encryption, ZDR/sovereign routing *configuration*, retention sweepers, and erasure workflows. These controls are real, testable, and policy-configurable per deployment.

V1 does **not** claim formal out-of-the-box regulatory certification (e.g., "SOC-2 compliant" or "HIPAA certified" as product statements). Certification is a property of a *deployment* — its hosting, KMS, organizational governance, BAAs/DPAs, and operating procedures — not of the platform artifact alone. Requirements and marketing-facing statements MUST phrase posture as "designed for regulated deployments" and MUST NOT assert certification. The `regulated` data class is honored by the redaction and routing controls above; the depth of ZDR/sovereign routing design (`3.3.UR-04.2`) remains a subsystem-03 design item informed by this posture, not a compliance-claims blocker. Three heavy supply-chain/DR items are deferred (§2.7): DSSE attestation (DF-11), automated PITR/DR drill orchestration (DF-12), customer-managed BYOK rotation (DF-13).

### 2.6 Policy-driven WORM `AuditLogSink` pipeline (`3.7.PL-05`)

ADR-006 fixed the `AuditLogSink` interface boundary (append-only, correlation by identifiers) and deferred WORM durability, acknowledgment modes, and compliance posture here. This section settles them.

#### 2.6.1 Pipeline architecture

```text
Security Event
  → Durable Audit Ingestion (PostgreSQL append-only intake + transactional outbox)
  → Protected WORM Archive (e.g., S3 Object Lock, Compliance mode)
  → Queryable SQL Operational View (projected from intake; never the WORM store)
```

The operational SQL view serves day-to-day queries and is rebuildable from intake; the WORM archive is the non-repudiable record. Compliance-grade WORM implementations live in provider modules, never in core packages (07 §Immutable Append-Only Audit Logging Standard).

#### 2.6.2 Two distinct acknowledgment states (never conflated)

```typescript
export type AuditAcknowledgement =
  | 'durably_recorded'   // intake committed to PostgreSQL + outbox handoff accepted
  | 'worm_protected';    // WORM archive receipt verified (object lock confirmed)

export interface AuditRecord {
  readonly auditId: string;
  readonly sequenceId: number;          // per-producer monotonic sequence
  readonly producerId: string;          // emitting component instance
  readonly tenantId: string;
  readonly principalId: string;         // non-nullable, verified attribution
  readonly category: AuditCategory;
  readonly correlation: {
    readonly runId?: string;
    readonly sessionId?: string;
    readonly stepId?: string;
    readonly traceId?: string;
  };
  readonly payload: Readonly<Record<string, unknown>>; // identifiers + outcomes only
  readonly recordedAt: string;
}

export type AuditCategory =
  | 'authorization'      // authN/authZ decisions (allow/deny with policy reference)
  | 'approval'           // HITL lifecycle (ADR-007): requested/decided/expired, SoD, digest
  | 'external-effect'    // capability intent AND separate outcome/uncertain-outcome records
  | 'credential'         // credential usage/changes — references and scopes only, NEVER values
  | 'administration'     // policy, kill-switch, configuration, and membership changes
  | 'audit-health';      // gaps, outbox lag, WORM failures, reconciliation results

export interface AuditLogSink {
  /** Append one record. Returns the acknowledgment tier actually achieved.
      Callers MUST NOT assume worm_protected from a durably_recorded result. */
  append(
    record: Omit<AuditRecord, 'auditId' | 'recordedAt'>,
    options: { readonly requireWorm: boolean },
  ): Promise<{ readonly auditId: string; readonly acknowledgement: AuditAcknowledgement }>;
}
```

- `durably_recorded` means the intake store and transactional outbox handoff committed. `worm_protected` means the archive receipt was verified. A `durably_recorded` result MUST NOT be presented to operators or workflows as WORM-complete.
- **External effects** are two linked records: the **intent** (recorded before dispatch, per the governed effect discipline) and a separate **outcome** (success, failure, or `uncertain` with reconciliation state) — so an uncertain external outcome is surfaced explicitly rather than hidden by a blind retry.
- **Credentials** records cover usage and changes with references/scopes only; token values are never written (CD-08).

#### 2.6.3 Risk-based failure handling and completeness verification

- **Fail-closed for mandatory intent:** when policy marks an event class as requiring audit-before-effect (e.g., `external-effect` intent for high-risk writes, approval decisions), a failed intake write blocks the effect; a failed mandatory `requireWorm` acknowledgment blocks or quarantines the operation per policy.
- **Post-action recording:** if outcome recording fails after the effect occurred, the system records and surfaces the `uncertain`/pending state for reconciliation — never silently blind-retries the effect to regenerate the outcome.
- **Completeness verification:** producers emit monotonic `sequenceId`s; the outbox hands off to the archiver transactionally; the archiver returns receipts; a scheduled reconciler detects sequence gaps, outbox lag, and missing receipts, emitting `audit-health` records and operator alerts. WORM retention classes map policy (`30-days` / `1-year` / `7-years`) onto archive lifecycle transitions, and legal holds block lifecycle deletion exactly as in the RFC-501 sweepers.

### 2.7 Deferred heavy items and preserved seams

| DF | Deferred item | Preserved launch seam |
| :-- | :-- | :-- |
| DF-10 | **Reversible / ephemeral tokenization** (`EPHEMERAL_TOKENIZE`) | `RedactionMode` parameter (V1 enforces `STRICT_REDACT`) and structured placeholder grammar; no adapter changes required later. |
| DF-11 | **DSSE attestation** (signed attestations on audit/release artifacts beyond ADR-004's SHA-256 skill-pack pinning) | `AuditRecord` envelope shape and producer identity fields accommodate an added signature field without migration. |
| DF-12 | **Automated PITR / DR drill orchestration** (clean-room restore verification pipelines, RTO/RPO publication) | Retention/WORM archive layout and key-version retention are drill-compatible; no drill automation is built at launch. |
| DF-13 | **Customer-managed BYOK key-rotation workflows** (beyond standard `tenantId`-scoped KMS envelope keys) | Envelope-encryption seam (`3.7.PL-13`) carries key-version metadata so rotation workflows can be layered on without re-encrypting at rest. |

Each deferral's rationale: DF-10 per §2.1 (retry/SSE/hallucination edge cases vs. vault liability); DF-11/12/13 are heavyweight assurance automations whose value depends on deployment-specific infrastructure (signing pipelines, clean-room environments, customer KMS governance) — the designed-for posture requires the *seams*, not the automation, at launch.

## 3. Alternatives Considered & Trade-offs

### Option set A — Reversibility model (CF-02)

#### Option A1: Irreversible-only at launch, tokenization deferred behind a preserved seam (Recommended)

- **Pros:** Zero re-identification vault liability; no retry/stream/hallucination edge cases; one engine behavior to test; covers the overwhelming majority of real-world leakage on day one; the `mode` seam keeps post-launch tokenization cheap to add.
- **Cons / Risks:** Downstream consumers never see original values, so debugging redacted prompts requires care. Mitigated by deterministic placeholders, rule-ID attribution, and audit telemetry (counts per rule, never values).

#### Option A2: Reversible session-scoped tokenization at launch (03 §Reversible PII / PHI Tokenization Proxy)

- **Pros:** Preserves round-trip fidelity for follow-up turns and structured outputs.
- **Cons / Risks:** In-memory maps die with workers (Temporal retries break detokenization); persisting maps creates a sensitive re-identification vault; SSE chunk boundaries split placeholders; LLMs alter placeholders, breaking round trips or cross-mapping entities. Rejected for launch; deferred as DF-10 with the seam preserved.

#### Option A3: Per-destination reversibility (reversible to models, irreversible elsewhere)

- **Pros:** Limits the vault to one boundary.
- **Cons / Risks:** Same vault and retry problems at the riskiest boundary (the external provider edge), plus split policy semantics across destinations. Rejected.

### Option set B — Engine architecture (OWN-03)

#### Option B1: One central `RedactionEngine` + thin subsystem adapters (Recommended)

- **Pros:** Single policy owner (07) with consistent detection everywhere; driver manifests give per-integration precision without core changes; adapters stay thin and testable; "widen never weaken" enforced at one compile point.
- **Cons / Risks:** Every boundary adds a synchronous scan cost. Mitigated by `re2` linear-time rules and the `fast-redact` hot path on stream/telemetry.

#### Option B2: Per-subsystem independent scanners

- **Pros:** No cross-subsystem dependency.
- **Cons / Risks:** Rule drift across five scanners, duplicated maintenance, inconsistent guarantees — the exact duplication OWN-03 flags. Rejected.

#### Option B3: Single egress proxy as the only enforcement point

- **Pros:** One choke point.
- **Cons / Risks:** Cannot see pre-persistence, in-cluster, or telemetry flows; cannot apply driver manifests or structured paths; a proxy bypass is a total bypass. Rejected — egress defense-in-depth requires boundary adapters.

### Option set C — Compliance posture (SD-14)

#### Option C1: "Designed-For Regulated Deployments" — controls complete, no certification claims (Recommended)

- **Pros:** Ships all technical controls day one; honest about what product artifacts can and cannot certify; customers can pursue certification on their own hosting/KMS/governance; avoids overclaiming that would create legal exposure and false operator confidence.
- **Cons / Risks:** Sales materials cannot say "compliant." Accepted — accuracy is the point.

#### Option C2: Claim formal certification at launch (e.g., "SOC-2 compliant out of the box")

- **Pros:** Marketing simplicity.
- **Cons / Risks:** Certification is a property of a deployment (hosting, KMS, BAAs, procedures), not of the platform artifact; claiming it would be false for most deployments and would force heavyweight per-release audit scope. Rejected.

#### Option C3: Exclude regulated data entirely at launch

- **Pros:** No compliance surface.
- **Cons / Risks:** Contradicts the `regulated` data class already in the capability taxonomy and the IDP use cases the platform serves; pushes customers to fork policy. Rejected.

### Option set D — Audit pipeline

#### Option D1: Intake + outbox → WORM archive + SQL operational view, two acknowledgment states (Recommended)

- **Pros:** Operators get fast SQL queries without touching the WORM store; non-repudiation comes from verified archive receipts; intent/outcome pairing surfaces uncertainty; gap reconciliation proves completeness; `requireWorm` policy lets high-risk classes fail closed without slowing the common path.
- **Cons / Risks:** Two stores to operate and reconcile. Accepted with the scheduled reconciler and `audit-health` records.

#### Option D2: SQL-only append-only store (no WORM tier)

- **Pros:** Simplest operations.
- **Cons / Risks:** A compromised or rogue admin can tamper with the only copy — fails the non-repudiation bar discovery sets for FINRA/SOC-2-style deployments. Rejected.

#### Option D3: WORM-first with no operational view

- **Pros:** One store, maximal immutability.
- **Cons / Risks:** Object-lock storage is a poor query target; every operational question (approvals, run history) would scan archive listings; acknowledgment latency lands on the hot path for all events. Rejected.

## 4. Failure Modes, Security & Operational Impact

### 4.1 Failure and retry behavior

| Condition | Required behavior |
| :-- | :-- |
| Baseline rule matches in any boundary payload | Masked with typed placeholder; finding recorded (rule ID + destination, never the matched value). |
| `REJECT_WRITE` finding on persistence path | Write blocked; audit event emitted; sanitized error to caller; no partial record. |
| `BLOCK_EGRESS` finding on model/tool egress | Call aborted as non-retryable sanitized error; no payload leaves the boundary. |
| Opaque/provider-signed part cannot be inspected | Stripped or blocked per destination policy; never forwarded on assumption. |
| Operator/driver rule weakens a baseline rule | Boot validation fails (CD-14). |
| Redaction engine itself errors at a boundary | Fail closed per destination: egress aborts, persistence rejects, stream/telemetry drops the event (never emits unredacted). |
| Audit intake write fails on mandatory intent class | Effect blocked (fail-closed); alert emitted. |
| Mandatory `requireWorm` acknowledgment fails | Operation blocked/quarantined per policy; `audit-health` record + alert. |
| Post-effect outcome recording fails | `uncertain`/pending outcome surfaced for reconciliation; no blind retry of the effect. |
| Reconciler finds sequence gap / outbox lag / missing receipt | `audit-health` record, operator alert; affected ranges flagged until reconciled. |
| WORM store unavailable | Intake continues (`durably_recorded`); backlog replays; operators see acknowledgment lag — never misreported as `worm_protected`. |

### 4.2 Security and data governance

- No matched values, token values, or unredacted PII in findings, telemetry, logs, or audit payloads — identifiers, rule IDs, counts, and outcomes only (CD-08).
- Redaction runs before persistence, embedding, PostgreSQL governed memory, provider egress, SSE emission, and span serialization; encryption (`3.7.PL-13`) protects what redaction permits to persist.
- External policy engines receive only sanitized `resourceContext` attributes (07 §External Policy Engine Schema Documentation).
- Telemetry export never blocks Activities; a redaction failure in telemetry drops the event rather than emitting it raw.

### 4.3 Operational and verification impact

Boot compiles baseline + operator + driver rules into `re2` and validates manifests (CD-14). Deployments provision the WORM archive (e.g., S3 Object Lock) and reconciler schedule for full audit posture; the SQL-only mode remains functional with degraded (non-WORM) acknowledgments. The launch verification suite MUST include:

1. **Engine contract tests:** baseline canary corpus (secrets, PII/PHI, topology) redacted with typed placeholders; ReDoS-resistant timing bounds; widen-never-weaken boot validation.
2. **Adapter tests per boundary:** tool outputs/arguments, model egress/ingress (including opaque-part strip/block), persistence + embedding, SSE (chunk-split safety, resume replay), OTel `onEnd` scrubbing.
3. **Mode enforcement tests:** any `EPHEMERAL_TOKENIZE` configuration or call fails closed at boot and call time.
4. **Secret-leak end-to-end assertions:** canary values injected at each boundary never appear in history, stores, streams, spans, or archives (links `3.7.PL-15`).
5. **Audit pipeline tests:** acknowledgment-tier truthfulness, intent/outcome pairing, uncertain-outcome surfacing, fail-closed mandatory classes, gap/outbox/receipt reconciliation.
6. **Posture lint:** no requirement, doc, or UI string asserts certification; "designed for regulated deployments" phrasing enforced.

## 5. Open Questions & Resolution Checklist

No architectural question remains open for BD-09, CF-02, OWN-03, or SD-14. Thresholds (entropy cutoffs, scan budgets, retention classes) are typed configuration `[TBD: threshold]`. DF-10–DF-13 remain open as recorded deferrals with preserved seams.

- [x] Resolve CF-02: irreversible-only V1 redaction; `EPHEMERAL_TOKENIZE` deferred as DF-10 with mode seam + placeholder grammar preserved.
- [x] Resolve OWN-03: subsystem 07 owns `RedactionEngine` policy/guarantees; each subsystem owns exactly its boundary adapter.
- [x] Define central engine: mandatory baseline (re2 Gitleaks + `@redactpii/node` + entropy), operator rules (widen-never-weaken), driver `RedactionRuleManifest`s; actions `REDACT` / `REJECT_WRITE` / `BLOCK_EGRESS`; opaque-part handling.
- [x] Define the five boundary adapters (gateway, model, persistence/embedding, SSE, OTel).
- [x] Resolve SD-14: "Designed-For Regulated Deployments" posture; no certification claims.
- [x] Define WORM `AuditLogSink` pipeline: intake → WORM archive → SQL view; `durably_recorded` vs. `worm_protected`; event taxonomy; risk-based failure handling; completeness verification.
- [x] Defer DSSE attestation (DF-11), automated PITR/DR drills (DF-12), and customer-managed BYOK rotation (DF-13) with seams preserved.

## 6. Subsystem Responsibility & Target REQ Mapping

All REQ IDs are `TBD` until their SUBSYSTEM passes assign IDs from the blocks in `docs/requirements/00-INDEX.md`.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `02 durable-execution-engine` | Invoke redaction inside Activities per adapter contracts; enforce fail-closed mandatory audit intent before high-risk effects; no scanning I/O in workflow code. | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | Own the `ModelExecutor` egress/ingress gate (`wrapLanguageModel` middleware) and ZDR routing design informed by the posture. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | Own the `CapabilityGateway` output/argument gate and driver `RedactionRuleManifest` supply. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` | Own the pre-persistence/embedding gate, `ArtifactSink` envelope-encryption write path, and the audit intake SQL store. | `REQ-5xx` (TBD) |
| `06 backstage-control-plane` | Own the SSE stream gate, `config.d.ts` policy surface (`3.6.PL-11`), and operator audit/acknowledgment surfaces. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Own `RedactionEngine`, rule sources and baseline, compliance posture, WORM pipeline standard and reconciler, telemetry gate, and all verification suites. | `REQ-0xx` (TBD) |

| Capability-map ID | This RFC | Remaining owner |
| :-- | :-- | :-- |
| `3.3.PL-05` | **Owns** model egress/ingress gate policy | 03 middleware mechanics |
| `3.3.UR-01` | **Owns and resolves** reversibility question (CF-02) | DF-10 post-launch |
| `3.4.PL-02` | **Owns** gateway output/argument redaction handoff | ADR-007 pipeline |
| `3.5.PL-10` | **Owns** pre-persistence gate policy | 05 write paths; ADR-006 write-gates |
| `3.6.PL-02` | **Owns** stream payload treatment | BD-06 (event framing/replay) |
| `3.6.PL-11` | **Owns** redaction policy schema in `config.d.ts` | 06 typed config surface |
| `3.7.PL-04` | **Owns** `RedactionEngine` + rule sources | ADR-008 |
| `3.7.PL-05` | **Owns** WORM audit pipeline + acknowledgment semantics | 05 intake store; 06 surfaces |
| `3.7.PL-13` | **Defines** redaction/encryption complementarity | 05 `ArtifactSink` write path |
| `3.7.UR-01` | **Owns and resolves** compliance posture (SD-14) | DF-11, DF-12, DF-13 deferrals |

**Contracts consumed, not redefined:** ADR-001 / RFC-201 (tenant/principal authority); ADR-003 (span-redaction gate and telemetry boundaries); ADR-006 / RFC-501 (`AuditLogSink` interface boundary, pre-persistence gate consumer, retention sweepers); ADR-007 / RFC-400 (gateway redaction handoff, governance audit events, approval digest discipline); RFC-002 / RFC-200 (Activity boundary and worker topology); CD-08 (no secrets across boundaries).

## 7. Sources

- `docs/PLANNING.md` — Proposed RFC #7 grouping (shared redaction policy and boundary enforcement)
- `docs/requirements/RELEASE-SCOPE.md` — BD-09, CF-02, OWN-03, SD-14, DF-10–DF-13, `3.3.UR-01`, `3.7.UR-01`
- `docs/discovery/03-agent-reasoning-runtime.md` — §`ModelExecutor` Outbound Egress Redaction Gate; §Reversible PII / PHI Tokenization Proxy in `ModelExecutor`; §Multi-Pass Secret, Credential & PII Egress Redaction Pipeline; §Real-Time Streaming Quota Enforcement & Rolling Redaction; §Pre-Wire Egress Filtering & Event Suppression Hooks
- `docs/discovery/04-tool-and-capability-registry.md` — §`CapabilityGateway` Post-Execution Output Redaction Gate
- `docs/discovery/05-context-memory-and-rag.md` — §Pre-Persistence Vector & Checkpoint Redaction Gate
- `docs/discovery/06-backstage-control-plane.md` — §Backstage Configuration Surface for Redaction (`ai.redaction.*`); §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`); §Outbound SSE Event Shaping & Mandatory Platform Interceptors
- `docs/discovery/07-nfrs-security-observability.md` — §Configurable Redaction Policy & Credential Value Scanning; §Irreversible Egress Redaction & Ban on Re-Identification Vaults; §Immutable Append-Only Audit Logging Standard (`AuditLogSink`); §FINRA / SOC-2 Non-Repudiation Audit Standard; §Write-Segregated Compliance Ledger & WORM Retention Governance; §Tamper-Evident Audit Records, PHI Data-Class Rules & Multi-Tenant Isolation; §Cross-Store Point-in-Time Recovery (PITR), WORM Backups & Monthly DR Restore Drills; §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation; §Data-Sensitivity Model Routing & BYOK Enclave Enforcement; §Capability Invocation Audit Schema & Catalog Skew Alerting; §External Policy Engine Schema Documentation & Sanitized `resourceContext`; §Defense-in-Depth Egress Redaction & Redaction Audit Telemetry; §Pending Compliance Sign-Offs
- `docs/adr/ADR-003-otel-genai-observability-and-optional-langfuse.md` — span redaction before serialization
- `docs/adr/ADR-006-state-resume-and-memory-lifecycle.md` — `AuditLogSink` boundary and the SD-14 deferral
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` — gateway redaction handoff and governance audit events
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted tenant/principal binding
