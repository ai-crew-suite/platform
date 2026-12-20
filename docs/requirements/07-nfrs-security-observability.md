# Requirements: 07 - NFRs, Security, Observability & Testing

**Status:** Draft
**ID Blocks:** REQ-001-REQ-099 (overflow REQ-700-REQ-779); RFC-001-RFC-099
**Primary Source:** `docs/discovery/07-nfrs-security-observability.md`
**Governing ADRs:** ADR-001, ADR-003, ADR-004, ADR-006, ADR-007, ADR-008, ADR-009, ADR-011, ADR-012, ADR-013, ADR-014, ADR-019, ADR-020, ADR-021
**Active RFCs:** RFC-001, RFC-002, RFC-004, RFC-005, RFC-006, RFC-201, RFC-400, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** Platform-wide `PlatformError` and `FailureDisposition` contracts, redaction and audit guarantees, OTel/GenAI observability, FinOps accounting and budget invariants, security assurance gates, tenant/principal enforcement, offline and deterministic evaluation gates, retention and purge policy, and cross-cutting test acceptance.
- **Consumes From Others:** Identity and run binding from Subsystem 02 ([CONTRACT-STUB: 02-durable-execution-engine]), capability-policy and HITL decisions from Subsystem 04 ([CONTRACT-STUB: 04-tool-and-capability-registry]), state/store custody from Subsystem 05 ([CONTRACT-STUB: 05-context-memory-and-rag]), and REST/SSE/control-plane surfaces from Subsystem 06 ([CONTRACT-STUB: 06-backstage-control-plane]).
- **Out of Scope:** Reversible PII tokenization (`DF-10`), DSSE attestation (`DF-11`), automated PITR/DR orchestration (`DF-12`), customer-managed BYOK rotation (`DF-13`), multi-currency FX (`DF-14`), online LLM-as-a-judge and downstream outcome polling (`DF-17`), MCP (`OOS-03`), direct Langfuse SDK prompt/eval hosting (`OOS-05`, `OOS-06`), WASM/plugin microVM sandboxes (`OOS-10`, `OOS-11`), and workstation/browser execution (`OOS-07`, `OOS-08`, `OOS-09`).

## 2. Requirements

### 2.1 Canonical Errors and Transport Behavior

### REQ-001: Canonical Platform Error Envelope

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Subsystem 07 shall expose a single strongly typed `PlatformError` envelope with stable `code`, `disposition`, `httpStatus`, optional `retryAfterMs`, `messageKey`, and optional `params`.
- **Verification:**
  - **Scenario:** Trigger each registered domain failure at Model, capability, run, and persistence boundaries.
  - **Expected Result:** Every failure is normalized once to the registered code/disposition/HTTP mapping with no subsystem-specific code or raw upstream error crossing the boundary.
  - **Failure Behavior:** Unregistered or ambiguous failures fail as sanitized `UPSTREAM_UNAVAILABLE` or `VALIDATION_FAILED` values rather than raw exceptions.
  - **Method:** Contract Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Canonical PlatformError Envelope & Quota-vs-Throttling Contract
- **Links:** ADR-009, ADR-014, RFC-002, RFC-005, RFC-400, 3.7.PL-01
- **Notes:** Legacy `ErrorCode` names are superseded. No subsystem may mint an unregistered code.

### REQ-002: Throttling and Quota Disposition

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Subsystem 07 shall distinguish transient throttling from quota or budget exhaustion without counting throttling retries against logical failure budgets.
- **Verification:**
  - **Scenario:** Return HTTP 429 with and without exhausted entitlement/budget state.
  - **Expected Result:** Throttling maps to `RATE_LIMITED`/`retryable_backoff`/HTTP 429 and honors `Retry-After`; quota/budget exhaustion maps immediately to `QUOTA_EXCEEDED` or `FINOPS_BUDGET_EXCEEDED` with `non_retryable` or `budget_exhausted` and HTTP 429 or 402/403.
  - **Failure Behavior:** No auto-downgrade or retry occurs after hard quota/budget exhaustion.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Quota vs. Throttling — disposition rules
- **Links:** ADR-009, ADR-012, ADR-014, RFC-002, RFC-005, RFC-400, 3.7.PL-01
- **Notes:** There is no `QUOTA_EXHAUSTED` synonym.

### REQ-003: Session Busy Guard

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The persistence boundary shall reject a concurrent follow-up against a session with an active run using `SESSION_BUSY`.
- **Verification:**
  - **Scenario:** Two tabs submit follow-ups or a duplicate run against one session concurrently.
  - **Expected Result:** Exactly one run is created; the loser receives HTTP 409 `SESSION_BUSY` with `activeRunId` after anti-IDOR verification.
  - **Failure Behavior:** The guard is never represented as retryable backoff, and duplicate delivery is not interleaved.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Session concurrency / race acceptance test matrix
- **Links:** ADR-001, ADR-010, ADR-021, RFC-201, RFC-501, 3.7.PL-01, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** The sanctioned mid-run mechanisms remain steer and server-authoritative follow-up queue endpoints.

### REQ-004: Client Error Sanitization

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** HTTP, SSE, and webhook transport boundaries shall route unexpected exceptions through centralized sanitization so that raw exception text and stack traces are never serialized.
- **Verification:**
  - **Scenario:** Inject exceptions containing secrets, provider payloads, and internal paths.
  - **Expected Result:** Callers receive registered sanitized error metadata only.
  - **Failure Behavior:** Telemetry retains an internal diagnostic, but transport output remains redacted.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Client-Facing Error Sanitization Standard
- **Links:** ADR-008, RFC-004, ADR-010, RFC-006, 3.7.PL-01
- **Notes:** This guarantee covers all 01-06 boundaries.

### REQ-005: i18n and Localization Isolation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Product-owned UI text shall be localized under a display-only contract:
  - UI strings use BCP 47/Backstage i18next translation resources; and
  - locale selection alters only display, never routing, policy, identity, audit, schedule, or currency semantics.
- **Verification:**
  - **Scenario:** Run core journeys with missing translations, pseudo-localization, RTL locale, and different languages.
  - **Expected Result:** Missing keys never render raw key paths; layout and placeholders remain usable; all policy and business decisions remain identical.
  - **Failure Behavior:** Translation load failure falls back to default English text.
  - **Method:** E2E Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Honest Accessibility & i18n Quality Gates
- **Links:** ADR-009, RFC-005, 3.7.PL-01, 3.7.UR-01
- **Notes:** Authored metadata translations require separate review and versioning where approval meaning or model instructions change.

### REQ-006: Accessibility Quality Gate

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Core chat, run inspection, HITL, memory/artifact, settings, and administration journeys shall meet a launch verification target of WCAG 2.2 Level AA without blanket conformance claims.
- **Verification:**
  - **Scenario:** Automated scan, keyboard-only traversal, and representative screen-reader testing across core journeys.
  - **Expected Result:** Known gaps are tracked transparently and no automated result is presented as blanket legal conformance.
  - **Failure Behavior:** A release gate fails on blocking accessibility regressions; representative manual findings remain explicitly tracked.
  - **Method:** E2E Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Honest Accessibility & i18n Quality Gates
- **Links:** 3.7.UR-01
- **Notes:** UI capability ownership is with Subsystem 06.

### 2.2 Redaction, Secrets, and Payload Safety

### REQ-007: Irreversible Redaction Mode

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The launch `RedactionEngine` shall enforce irreversible `STRICT_REDACT` behavior, rejecting every non-`STRICT_REDACT` mode at boot and call time.
- **Verification:**
  - **Scenario:** Configure `EPHEMERAL_TOKENIZE` or call the engine in any unsupported mode.
  - **Expected Result:** Boot or call fails closed with no plaintext transformation or re-identification mapping.
  - **Failure Behavior:** No egress, persistence, stream, or telemetry payload is emitted.
  - **Method:** Type Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Irreversible Egress Redaction & Ban on Re-Identification Vaults
- **Links:** ADR-008, RFC-004, DF-10
- **Notes:** Typed placeholders use `[REDACTED:SECRET]`, `[REDACTED:PII]`, `[REDACTED:TOPOLOGY]`, or `[REDACTED:<RULE_ID>]`.

### REQ-008: Centralized Boundary Redaction

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The centralized `RedactionEngine` shall run before model egress/ingress, capability arguments/results, persistence, SSE serialization, and OTel span serialization.
- **Verification:**
  - **Scenario:** Inject secrets or PII across each boundary, including opaque/provider-signed parts.
  - **Expected Result:** Findings are masked, writes are rejected, or egress is blocked according to destination policy; opaque uninspectable parts are stripped or blocked.
  - **Failure Behavior:** Enforcement fails closed and emits no unredacted payload.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Configurable Redaction Policy & Credential Value Scanning
- **Links:** ADR-008, RFC-004, 3.7.PL-04, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 06-backstage-control-plane]
- **Notes:** Operator and driver rules may add restrictions but may never weaken the mandatory baseline.

### REQ-009: Secret-Free Workflow and Telemetry State

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Workflow state, Temporal history, checkpoints, PostgreSQL governed memory, vectors, logs, telemetry, and streams shall contain no raw credentials or live secret values.
- **Verification:**
  - **Scenario:** Execute a workflow with canary secrets across model, tool, persistence, and telemetry seams.
  - **Expected Result:** Canary plaintext appears in none of the controlled stores, histories, SSE frames, or logger arguments.
  - **Failure Behavior:** A boundary validator rejects credential-shaped values before persistence or serialization.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Production Compliance & Cluster Transport Security Standards
- **Links:** ADR-008, ADR-021, RFC-004, RFC-201, RFC-501, 3.7.PL-04
- **Notes:** Only opaque references cross execution boundaries.

### REQ-010: Prototype-Key Rejection

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** JSON ingresses shall apply the following guards before schema parsing:
  - prototype-pollution keys `__proto__`, `prototype`, and `constructor` are rejected iteratively; and
  - payload depth, node count, and byte limits are enforced.
- **Verification:**
  - **Scenario:** Submit nested JSON and repeated prototype-shaped keys, including in streamed tool/model payloads.
  - **Expected Result:** Payload is rejected non-leakingly before parsing or storage.
  - **Failure Behavior:** Raw revisions remain unchanged; no default injection or prototype mutation occurs.
  - **Method:** Contract Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Schema Sanitization Security & Compatibility Telemetry
- **Links:** ADR-008, RFC-004
- **Notes:** External string lookups shall use `Object.hasOwn` or `Map`, not prototype-less assumptions.

### REQ-011: Boot-Time Invalid Policy Rejection

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Invalid redaction configuration, rule manifests, audit policy, or transport TLS configuration shall fail process boot.
- **Verification:**
  - **Scenario:** Provide contradictory TLS settings or a manifest that weakens the mandatory redaction baseline.
  - **Expected Result:** Both control-plane and worker boot fail before readiness is reported.
  - **Failure Behavior:** No lazy validation or first-run failure is allowed.
  - **Method:** Inspection
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §"Fail Boot, Not First Run" Operational Readiness Standard
- **Links:** ADR-008, ADR-020, RFC-004, RFC-200
- **Notes:** This is a fail-boot invariant for 01-06 configuration surfaces.

### 2.3 Audit, Identity, and Authorization

### REQ-012: Append-Only Audit Sink

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `AuditLogSink` shall be an append-only sink that rejects unattributed writes lacking a cryptographically verified non-null `UserRef` or service principal.
- **Verification:**
  - **Scenario:** Attempt an anonymous write and a write/update/delete operation.
  - **Expected Result:** Anonymous and mutation operations are rejected; append produces a durable audit record.
  - **Failure Behavior:** Mandatory event classes fail closed when required audit intake or acknowledgment fails.
  - **Method:** Contract Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Immutable Append-Only Audit Logging Standard
- **Links:** ADR-006, ADR-008, ADR-021, RFC-004, RFC-501, 3.7.PL-05
- **Notes:** The audit taxonomy covers Authorization, Approvals, External Effects, Credentials, Administration, and Audit-System Health.

### REQ-013: WORM Audit Acknowledgment Separation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Audit ingestion shall expose distinct `durably_recorded` and `worm_protected` acknowledgment states, never reporting durable intake as WORM-complete.
- **Verification:**
  - **Scenario:** Drain PostgreSQL intake while WORM archive delivery is unavailable, then restore delivery.
  - **Expected Result:** Outbox retains the event and state remains explicitly pending/unknown until archive receipt is reconciled.
  - **Failure Behavior:** Privileged writes fail closed or remain uncertain and reconciliation is visible; events are never silently dropped.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Write-Segregated Compliance Ledger & WORM Retention Governance
- **Links:** ADR-008, RFC-004, 3.7.PL-05
- **Notes:** Automated PITR/DR drill orchestration is deferred as DF-12.

### REQ-014: Tenant-First Anti-IDOR

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every API, SSE subscription, artifact, memory, vector, and capability target shall verify server-resolved non-empty `tenantId` and resource authorization before returning or streaming payloads.
- **Verification:**
  - **Scenario:** Submit caller-supplied tenant IDs, cross-tenant run/checkpoint/artifact IDs, and spoofed direct-object references.
  - **Expected Result:** Cross-boundary resources are denied; the server uses the verified run/resolver binding.
  - **Failure Behavior:** Empty or unresolved tenant context fails closed with a typed non-leaking denial.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Anti-IDOR Resource-Scoped Access Control Standard
- **Links:** ADR-001, ADR-007, ADR-021, RFC-201, RFC-400, 3.7.PL-06
- **Notes:** Standard installations use `"default"` but may not omit `tenantId`.

### REQ-015: Separation of Duties

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Where policy requires separation of duties, the approval decision shall reject an approver when `approverPrincipalId === requesterPrincipalId`.
- **Verification:**
  - **Scenario:** Initiator approves a high-impact gate under a policy requiring dual control.
  - **Expected Result:** Approval is denied and remains unauditedly unsettled.
  - **Failure Behavior:** Decision fails closed and writes an authorization/approval audit event.
  - **Method:** Contract Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Separation of Duties & Anti-Self-Approval Compliance Control
- **Links:** ADR-007, RFC-400, 3.7.PL-07
- **Notes:** Exactly one launch responder settles each gate; quorum chains remain DF-09.

### REQ-016: Gateway Re-Verification

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `CapabilityGateway` shall re-evaluate tenant, principal, standing, RBAC, kill switches, and resource authorization immediately before every capability commit or invoke.
- **Verification:**
  - **Scenario:** Revoke or tighten policy while a run is paused or a stream is active, then resume or invoke.
  - **Expected Result:** Subsequent access is denied or reauthorized from authoritative state; cached prompt/group labels grant no authority.
  - **Failure Behavior:** Revocation maps to denial or suspension as policy dictates and is audited.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Auth & Access Acceptance Checks
- **Links:** ADR-007, ADR-021, RFC-201, RFC-400, 3.7.PL-06
- **Notes:** No author, profile, or shared-profile privilege inheritance may widen execution authority.

### REQ-017: Credential and Standing Fail-Closed

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Credential resolution shall preserve declared standing, never substituting broader service credentials or author credentials after user standing, grant, or credential expiry.
- **Verification:**
  - **Scenario:** Approve a capability, revoke or expire delegated OAuth, and resume or retry.
  - **Expected Result:** Execution fails as `reauth_required` or `blocked_missing_required` and no fallback dispatch occurs.
  - **Failure Behavior:** A 7-day default reauthentication suspension is enforced; elapsed suspension ends with `reauth_expired`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Binding, Credential & Non-Use Provenance Acceptance Checks
- **Links:** ADR-015, ADR-021, RFC-201, 3.7.PL-12
- **Notes:** Standing is orthogonal to custody mode and may be `user`, `service:<scope>`, or `service+actor`.

### REQ-018: Static and Runtime Credential Separation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Credential storage shall separate static and runtime credentials:
  - static deployment credentials use environment/plugin configuration; and
  - runtime per-user credentials are held by `CredentialStore` and a pluggable `KeyProtectionProvider`.
- **Verification:**
  - **Scenario:** Configure development, local-production, or KMS-backed custody.
  - **Expected Result:** Local key use defaults only in dev/test; production requires explicit opt-in; custody and artifact encryption use distinct keys and purposes.
  - **Failure Behavior:** Invalid production key policy or `kms-envelope-custody` without broker isolation fails boot.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Environment-Driven Credentials Policy & Pluggable Envelope Encryption
- **Links:** ADR-015, ADR-021, RFC-201, 3.7.PL-12
- **Notes:** Core shall contain no vendor KMS SDK or hardcoded provider OAuth exchange.

### REQ-019: Artifact Payload Encryption

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The `ArtifactSink` write path shall apply tenant-scoped envelope encryption with key-version metadata while preserving queryable operational metadata and separating credential custody contexts.
- **Verification:**
  - **Scenario:** Rotate key versions and read active plus historical artifacts.
  - **Expected Result:** Existing ciphertext remains decryptable during overlap and new writes use the active key; metadata indexes remain in plaintext.
  - **Failure Behavior:** Missing key or post-retirement key use fails closed.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Field-Level Checkpoint Payload Encryption Policy
- **Links:** ADR-008, ADR-015, RFC-004, RFC-501, 3.7.PL-13
- **Notes:** Customer-managed key rotation orchestration is deferred as DF-13.

### REQ-020: Compliance Posture Claim

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Launch documentation and UI shall describe the compliance posture only as "Designed-For Regulated Deployments", without any claim of platform certification.
- **Verification:**
  - **Scenario:** Scan release docs/UI for regulatory certification language.
  - **Expected Result:** No formal certification claim is emitted; technical control status is deployment-specific.
  - **Failure Behavior:** A posture lint fails the release.
  - **Method:** Inspection
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §FINRA / SOC-2 Non-Repudiation Audit Standard
- **Links:** ADR-008, RFC-004, 3.7.UR-01
- **Notes:** Certification depends on hosting, KMS, BAAs/DPAs, and governance.

### 2.4 Observability and Telemetry

### REQ-021: Structured Key-Value Logging

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Operational logs shall carry `runId`, `nodeId`, `workflowId`, and `tenantId` as structured metadata fields rather than interpolated message strings.
- **Verification:**
  - **Scenario:** Emit node lifecycle and failure logs with canary correlation IDs.
  - **Expected Result:** Correlation values are top-level indexed fields and no IDs are concatenated into message text.
  - **Failure Behavior:** Logger contract validation rejects interpolated-ID calls.
  - **Method:** Inspection
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Structured Key-Value Logging Standard
- **Links:** ADR-003, 3.7.PL-02
- **Notes:** Telemetry values shall remain redacted.

### REQ-022: OTel GenAI Span Contract

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** LLM and tool executions shall emit W3C-propagated OTel GenAI spans with root/tool hierarchy and platform/usage attributes.
- **Verification:**
  - **Scenario:** Execute an agent, chat, and capability call with trace context.
  - **Expected Result:** One `invoke_agent`/`chat`/`execute_tool` hierarchy contains tenant, principal, run, model, token, prompt-version, and skill-bundle attributes where applicable.
  - **Failure Behavior:** Missing propagation is visible as a tracing defect and never recreated from Temporal workflow IDs.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Native GenAI OpenTelemetry Span Trees
- **Links:** ADR-003, RFC-001, 3.7.PL-03
- **Notes:** The explicit OTel `traceId` is correlation authority.

### REQ-023: Langfuse Optional Export

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Langfuse shall be an optional OTLP/OTel exporter target with zero core runtime SDK dependency, whose outage neither blocks nor retries Temporal activities.
- **Verification:**
  - **Scenario:** Stop a configured collector/Langfuse endpoint during active runs.
  - **Expected Result:** Runs continue; export uses bounded queues and records dropped-span metrics; UI falls back to trace ID or Temporal UI.
  - **Failure Behavior:** No telemetry outage becomes an Activity failure or workflow retry.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Unified Observability
- **Links:** ADR-003, RFC-001, 3.7.UR-02, OOS-05, OOS-06
- **Notes:** Runtime prompt fetching and Langfuse-hosted evaluations are prohibited.

### REQ-024: Pre-Serialization Telemetry Redaction

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** OTel span processors and log processors shall redact secrets, PII/PHI, URLs, query strings, DB/Redis arguments, prompts, tool outputs, and exceptions before OTLP export.
- **Verification:**
  - **Scenario:** Emit spans with canary secrets and structured payloads.
  - **Expected Result:** Collector receives no canary plaintext and only approved low-cardinality/attributed fields.
  - **Failure Behavior:** Export queues are bounded and drops are observable.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Deploy Anywhere Finding #8 Acceptance Checks
- **Links:** ADR-003, ADR-008, RFC-004, 3.7.PL-03, 3.7.PL-05
- **Notes:** OTel traces/logs never substitute for audit or FinOps ledgers.

### REQ-025: Metric Cardinality Hygiene

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Prometheus/OTel metric labels shall exclude `userId`, `runId`, `sessionId`, `traceId`, raw prompts/content, and full URLs.
- **Verification:**
  - **Scenario:** Register and emit high-cardinality metric candidates.
  - **Expected Result:** Metrics expose bounded labels only; overflow is counted and surfaced by `otel.metric.overflow`.
  - **Failure Behavior:** Restricted attributes are routed to RBAC-scoped traces/stores rather than unrestricted labels.
  - **Method:** Inspection
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Roadmap Finding #4 Acceptance Checks
- **Links:** ADR-003, 3.7.PL-11
- **Notes:** Exact overflow threshold is `[TBD: threshold]`.

### REQ-026: Worker-Fleet Health and Queue Metrics

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Worker-fleet telemetry shall include DB pool waits, queue age/backlog, provider throttling, schedule health, and live liveness/readiness/degraded capacity signals.
- **Verification:**
  - **Scenario:** Saturate a queue, exhaust DB connections, or take an optional provider offline.
  - **Expected Result:** `/healthz` remains live for process health; `/readyz`/functional health reports degraded capacity accurately without crash-looping.
  - **Failure Behavior:** Admission sheds excess work with typed errors and bounded retries.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Worker-Fleet Telemetry, Saturation Alerts & Recovery Runbooks
- **Links:** ADR-020, RFC-200, 3.7.PL-11
- **Notes:** `/readyz` excludes optional provider or collector outages from process restart decisions.

### REQ-027: Independent SRE Alerting

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Break-glass operations, kill-switch trips, and dead-man-switch misses shall use an independently routed SRE alert channel and append an audit record.
- **Verification:**
  - **Scenario:** Trigger a FinOps trip, scheduled-job miss, or emergency credential revocation.
  - **Expected Result:** Independent PagerDuty/notification channel receives the alert and `AuditLogSink` records actor, scope, reason, and time.
  - **Failure Behavior:** Agent notification workflow outage does not suppress the independent alert.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Independent Out-of-Band SRE Alerting & Break-Glass Audit Trail
- **Links:** ADR-008, RFC-004, 3.7.PL-05
- **Notes:** Routine workflow notifications are not a substitute.

### 2.5 FinOps Accounting

### REQ-028: Decimal-Safe Money

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Budget, rate-card, and ledger arithmetic shall use only integer micro-unit `Money` with an explicit ISO 4217 currency, excluding float/locale money forms.
- **Verification:**
  - **Scenario:** Import or author a float amount or mismatched currency.
  - **Expected Result:** Type or boot validation rejects the value; persisted/serialized values remain exact.
  - **Failure Behavior:** Run preflight returns `FINOPS_CURRENCY_MISMATCH` for mismatched rate/budget currencies.
  - **Method:** Type Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Structured Token Usage & Cost Observability
- **Links:** ADR-009, RFC-005, DF-14, 3.7.PL-08
- **Notes:** Live FX conversion is deferred as DF-14.

### REQ-029: Idempotent FinOps Reservation and Settlement

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every dispatched provider call shall reserve and settle once using deterministic reservation identity across Temporal retries and `continueAsNew`.
- **Verification:**
  - **Scenario:** Retry completion, reconnect, or replay after an uncertain provider call.
  - **Expected Result:** One reservation settles once; retries reuse `reservationKey` and never double-charge or reset spend.
  - **Failure Behavior:** If the ledger is unavailable for a write, execution stops rather than proceeding unmetered.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Hard FinOps Budget Guardrails & Temporal Payload Protection
- **Links:** ADR-009, ADR-014, RFC-002, RFC-005, 3.7.PL-09
- **Notes:** Multiplicative logical-run accounting includes nested loops, failovers, parallel calls, child runs, and resumed runs.

### REQ-030: Unknown Usage Never Zero

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Missing provider usage shall be recorded as `usageStatus: 'UNKNOWN'` with null token/cost fields that count toward a hard policy-configurable unknown-use cap.
- **Verification:**
  - **Scenario:** Provider omits usage or aborts mid-stream.
  - **Expected Result:** Ledger reports unknown values, never zero; unknown count increments and UI/API exposes partial coverage.
  - **Failure Behavior:** Reaching `maxUnknownCallsPerRun` halts with `FINOPS_UNKNOWN_USAGE_LIMIT`.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Structured Token Usage & Cost Observability
- **Links:** ADR-009, RFC-005, 3.7.PL-09
- **Notes:** ADR-009 sets default `maxUnknownCallsPerRun` to 1.

### REQ-031: Four-Dimensional Run Budgets

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Runs shall enforce independent hard limits for monetary spend, total tokens, step/LLM-call count, and wall-clock duration.
- **Verification:**
  - **Scenario:** Reach each dimension independently and while streaming.
  - **Expected Result:** Warning thresholds remain non-blocking; any hard limit stops with `FINOPS_BUDGET_EXCEEDED` and honest stop reason.
  - **Failure Behavior:** Mid-stream execution is aborted at the allowance boundary and settlement records actual usage.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Logical-Run Multi-Dimensional Budget Accounting
- **Links:** ADR-009, ADR-012, RFC-005, 3.7.PL-09
- **Notes:** Per-user/team pool widgets and shared budgets are deferred as DF-22.

### REQ-032: Execution-Time Pricing and Simulated Repricing

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Ledger costing shall follow an immutable pricing contract:
  - cost is settled against an immutable execution-time rate-card snapshot; and
  - query-time repricing is read-only and explicitly simulated.
- **Verification:**
  - **Scenario:** Change rate cards after a run and query historical usage.
  - **Expected Result:** Recorded cost remains unchanged; `repriceWithCurrentRates` produces a simulated response only.
  - **Failure Behavior:** Repricing never mutates historical ledger entries or provider invoice distinctions.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Query-Time Cost Computation & Pricing Map Design
- **Links:** ADR-009, RFC-005, 3.7.PL-08
- **Notes:** Missing usage/rate entries settle as `UNKNOWN`/partial, never zero.

### REQ-033: Monotonic Child Budget Roll-Up

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Parent workflows shall reserve monotonic narrower child sub-allocations and roll all consumption and unspent budget back to the root run.
- **Verification:**
  - **Scenario:** Start child runs within parallel and nested delegation.
  - **Expected Result:** Child cannot exceed its parent sub-allocation and ledger rolls up to `rootRunId`.
  - **Failure Behavior:** Widening is terminal contract violation; child overrun raises budget exhaustion.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Logical-Run Multi-Dimensional Budget Accounting
- **Links:** ADR-009, ADR-007, RFC-005, RFC-400, 3.7.PL-09
- **Notes:** Parallel fan-out reserves atomically for all participants.

### 2.6 Resilience and Replay

### REQ-034: Temporal-Owned Retry Policy

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Temporal shall be the sole owner of same-target retries, with L0 executor logic limited to redirecting to eligible targets or releasing slots rather than sleeping and retrying the same target.
- **Verification:**
  - **Scenario:** Inject 429, timeout, malformed response, and provider failover.
  - **Expected Result:** Bound retries use Temporal backoff; upstream `429` honors `Retry-After`; the worst upstream call count remains bounded by maximum attempts times candidate limit.
  - **Failure Behavior:** Quota, RBAC, and policy failures are non-retryable.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Lightweight Local Cooldowns Over Distributed Circuit Breakers
- **Links:** ADR-014, RFC-002, 3.7.PL-15
- **Notes:** Declarative graph IR expressions and shared cooldown hints remain DF-18.

### REQ-035: Worker-Local Cooldowns

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Dependency cooldown state shall be worker-local behind `CooldownRegistry`, keyed by provider endpoint and credential profile, not tenant.
- **Verification:**
  - **Scenario:** Multiple tenants encounter provider throttling and then recovery.
  - **Expected Result:** Cooldown is fail-open/failover-safe and a single jittered probe recovers the dependency; tenant quota failures are not dependency cooldowns.
  - **Failure Behavior:** Distributed/open/half-open circuit breaker state is not introduced.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Lightweight Local Cooldowns Over Distributed Circuit Breakers
- **Links:** ADR-014, RFC-002
- **Notes:** The shared health-hint variant is deferred as DF-18.

### REQ-036: Pre-Retry Outcome Reconciliation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Write capabilities shall reconcile uncertain external outcomes from the `OperationLedgerEntry` before retry so that a write is never blindly duplicated.
- **Verification:**
  - **Scenario:** Crash after provider commit but before ledger finalization; make the reconciliation probe unavailable.
  - **Expected Result:** Unavailable reconciliation suspends as uncertain; queryable commit reconciles to applied/not-applied and then retries or compensates correctly.
  - **Failure Behavior:** No blind re-execution of an unknown write.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Deploy Anywhere Finding #3 Acceptance Checks
- **Links:** ADR-014, RFC-002, RFC-400, 3.7.PL-15
- **Notes:** Linearizable outcome records require PostgreSQL/CAS rather than Redis.

### REQ-037: Byte-Identical Deterministic Replay

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Core replay suites shall execute only deterministic fixtures/fakes and reproduce byte-identical state and events for a recorded baseline before continuation.
- **Verification:**
  - **Scenario:** Replay Temporal histories across midnight, RBAC changes, and attachment revocation.
  - **Expected Result:** State/event bytes match baseline and replay does not read wall-clock or live provider state.
  - **Failure Behavior:** Replay reports `NonDeterminismError` or fixture mismatch and blocks the change.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Deterministic Test Fixtures & Byte-Identical Replay Verification
- **Links:** ADR-013, ADR-014, ADR-017, RFC-002, 3.7.PL-15
- **Notes:** Live external dependencies are prohibited from core execution suites.

### REQ-038: SSE Replay Continuity

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** SSE subscribers shall reconnect across replicas with ordered durable events, with cursor or delivery gaps disclosed explicitly.
- **Verification:**
  - **Scenario:** Replay/live handover, cross-replica reconnect, expired cursor, fan-out loss, or mid-token worker kill.
  - **Expected Result:** Received events have monotonic `seq`, zero duplicates/drops within retained window, and `CURSOR_EXPIRED`/`run.resync` for unavailable spans.
  - **Failure Behavior:** Access revocation terminates replay immediately or within `maxIdentityClaimTtlSeconds`.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Deploy Anywhere Finding #2 Acceptance Checks
- **Links:** ADR-010, ADR-014, RFC-006, 3.7.PL-10
- **Notes:** Live fan-out is best-effort; PostgreSQL run events are authoritative.

### 2.7 Testing, Evaluation, and Supply Chain

### REQ-039: Boundary Fault-Injection Matrix

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Resilience suites shall inject 429, timeout, malformed payload, and uncertain write faults directly at Model and capability seams.
- **Verification:**
  - **Scenario:** Inject each fault at executor boundaries and verify retry state, budget, checkpoint, and terminal outcome.
  - **Expected Result:** Cancellation and replay remain accurate; budgets remain intact; uncertain writes reconcile rather than duplicate.
  - **Failure Behavior:** Malformed payload or provider uncertainty produces typed terminal/suspension state.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Lightweight Boundary Fault-Injection Testing Standard
- **Links:** ADR-014, RFC-002, 3.7.PL-15
- **Notes:** No heavy external cluster is required for the injected seam itself.

### REQ-040: Hermetic CI Environments

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Hermetic CI/E2E suites shall execute the production bundles under an allowlist-only environment that strips inherited credentials and live provider endpoints.
- **Verification:**
  - **Scenario:** Run integration/E2E with inherited credentials/provider variables.
  - **Expected Result:** Variables and live endpoints are stripped; suites reach only stubs/approved test identities.
  - **Failure Behavior:** An environment leak or live-side-effect attempt fails the suite.
  - **Method:** E2E Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Governing trusted-plugin execution-boundary decision
- **Links:** ADR-011, ADR-020, RFC-200, 3.7.PL-15
- **Notes:** Suites assert UI and authoritative RunStore/Temporal state, never UI state alone.

### REQ-041: Offline CI Evaluation Gate

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Prompt, skill, model, graph, and execution-environment changes shall pass deterministic replay and golden-dataset offline evaluation before promotion.
- **Verification:**
  - **Scenario:** Run Temporal replay, scripted fixture replay, and live-model offline evaluation in isolated identities.
  - **Expected Result:** Every run has a pinned manifest and per-case verdict; critical required regression or missing grader blocks promotion.
  - **Failure Behavior:** Unexpected model fallback marks the comparison incomplete; source revocation marks dependent cases blocked/incomplete.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Offline CI Regression Gate, Manifest & Isolation Standards
- **Links:** ADR-013, 3.7.PL-16
- **Notes:** Pre-specified trial counts are enforced; baseline/candidate/judge costs are attributed separately.

### REQ-042: Deterministic Developer Trust Feedback

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** A user shall be able to persist one owned thumbs up/down vote per `(tenantId, principalId, runId, turnId)` and update it idempotently.
- **Verification:**
  - **Scenario:** Duplicate or change a vote with and without caller ownership.
  - **Expected Result:** One stored vote is updated, not duplicated; Langfuse forwarding is optional and local persistence is unaffected.
  - **Failure Behavior:** Unowned run/turn access returns an anti-IDOR denial.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Outcome-Based Developer Trust KPIs
- **Links:** ADR-003, ADR-013, 3.7.UR-03
- **Notes:** Sampled online LLM judging and downstream polling remain DF-17.

### REQ-043: Skill Supply-Chain CI Gates

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Skill bundles shall be immutable, Git/OCI-pinned artifacts admitted only through scanner-neutral blocking CI policy reports and branch/PR-only agent authoring.
- **Verification:**
  - **Scenario:** Commit content without SHA pin, mismatch digest, alter frontmatter, or include secret/prompt-injection pattern.
  - **Expected Result:** Discovery/runtime mount fails closed and merge/indexing emits blocking SARIF/JSON.
  - **Failure Behavior:** No floating tag or mismatched bundle reaches worker mount.
  - **Method:** Contract Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §CI Validation & Security Gates for Agent-Authored Skill PRs
- **Links:** ADR-004, RFC-003, 3.7.UR-05
- **Notes:** DSSE attestation is deferred as DF-11.

### REQ-044: Delegated Hardened Execution Evidence

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Repository/build/test execution shall use organization-approved isolated runners with no ambient credentials that record an immutable `EnvironmentProfile`.
- **Verification:**
  - **Scenario:** Run candidate code with an attempted network, credential, or verifier tampering action.
  - **Expected Result:** Network/credential escalation is denied; evidence records image digest, resource/network policy, base revision, and degraded-isolation status.
  - **Failure Behavior:** Publication is separate and requires a separately authorized capability after verification.
  - **Method:** E2E Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Ephemeral Hosted Sandbox Isolation & Verification
- **Links:** ADR-011, RFC-200, 3.7.PL-14, 3.7.PL-15
- **Notes:** Platform-managed WASM/microVM sandboxes are prohibited as OOS-10/OOS-11.

### 2.8 Retention, Recovery, and Deployment

### REQ-045: Retention Purge Enforcement

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every persisted execution artifact shall have a bounded, config-driven retention policy and automated hard-delete enforcement with legal-hold precedence.
- **Verification:**
  - **Scenario:** Expire artifacts, delete a user, revoke source access, or encounter an active legal hold.
  - **Expected Result:** Platform-controlled stores cascade erasure; legal hold blocks purge and is surfaced explicitly; audit metadata is retained without raw payloads.
  - **Failure Behavior:** Deletion/retention failure marks affected state pending and never falsely reports complete purge.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Enterprise Data-Retention & Compliance Purge Standard
- **Links:** ADR-006, ADR-008, RFC-004, RFC-501, 3.7.PL-17
- **Notes:** Exact category TTLs in the discovery matrix are source guidance; accepted contracts govern authority and legal-hold behavior.

### REQ-046: Temporal TLS and Shared Connection Contract

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Control-plane and worker Temporal transports shall consume one validated namespace/TLS/mTLS contract that prohibits silent plaintext downgrade.
- **Verification:**
  - **Scenario:** Configure conflicting addresses, incomplete certificates, or incompatible namespace settings.
  - **Expected Result:** Real client/worker TLS/mTLS handshakes succeed only with validated settings and both processes fail boot on contradiction.
  - **Failure Behavior:** Failed connection attempts close cleanly and never fall back to plaintext.
  - **Method:** Integration Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Production Compliance & Cluster Transport Security Standards
- **Links:** ADR-020, RFC-200
- **Notes:** External Temporal service and dedicated workers are launch topology.

### REQ-047: Redis Ephemeral-Only Authority

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Redis/cache shall never be the sole proof of authorization, revocation, idempotency, approval, checkpoint, or ledger state.
- **Verification:**
  - **Scenario:** Evict or fail Redis during policy, cache, or ledger operations.
  - **Expected Result:** Authoritative state is re-fetched from PostgreSQL/Temporal or security operations fail closed; SSE replay remains available.
  - **Failure Behavior:** Redis OOM or outage never permits unbounded execution or stale authorization.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Deploy Anywhere Finding #4 Acceptance Checks
- **Links:** ADR-006, ADR-014, ADR-021, RFC-501
- **Notes:** Linearizable guarantees remain PostgreSQL transactional/CAS guarantees.

### REQ-048: Fail-Ready and Optional Dependency Degradation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Boot and readiness shall distinguish critical from optional dependencies:
  - critical PostgreSQL, Temporal, and persistence readiness is verified at boot, and replica readiness fails closed when it is not met; and
  - optional providers and collectors degrade without crash-looping.
- **Verification:**
  - **Scenario:** Restart Redis, PostgreSQL, object storage, model provider, or collector independently.
  - **Expected Result:** Critical mutation dependencies make `/readyz` not-ready; Redis/model/collector outage degrades function safely and preserves authorized read-only views.
  - **Failure Behavior:** PostgreSQL outage blocks mutations/audit intake; object-store outage prevents claim-check publication.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §"Fail Boot, Not First Run" Operational Readiness Standard
- **Links:** ADR-006, ADR-020, RFC-200, RFC-501
- **Notes:** `/healthz` liveness remains separate from `/readyz` readiness.

### REQ-049: Release Rollout and Go/No-Go Evidence

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Stages 1-2 of model/prompt rollout shall require offline golden-dataset gates and GitOps/PR removal of obsolete prompt workarounds before release, while later percentage-canary stages remain deferred.
- **Verification:**
  - **Scenario:** Compare baseline/candidate revisions and attempt PR promotion.
  - **Expected Result:** Critical-case regressions, incomplete manifests, or missing safeguards block promotion; obsolete workarounds require reviewed GitOps PR cleanup.
  - **Failure Behavior:** Stages 3-4 are not activated and no rollout claim is inferred from stage-1 aggregate averages.
  - **Method:** Inspection
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Four-Stage "OS Migration" Model Rollout Protocol
- **Links:** ADR-013, ADR-018, DF-26, 3.7.UR-04
- **Notes:** DF-26 defers stages 3-4.

### REQ-050: Goal-Reconciliation Pre-Scale Evaluation Gate

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Goal reconciliation shall pass a preregistered comparative evaluation before scaling or enabling automated publication.
- **Verification:**
  - **Scenario:** Compare reconciliation against the direct-agent baseline with identical models, tools, isolation, and verifiers.
  - **Expected Result:** The gate reports landed outcome acceptance, false success, cost, elapsed/human time, and recovery behavior; broad scaling remains blocked if evidence is missing or fails.
  - **Failure Behavior:** Pre-scale scaling and automated publication fail closed pending approved evidence.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking
- **Links:** ADR-012, ADR-013, RFC-007, 3.7.UR-06
- **Notes:** This gate is distinct from online continuous evaluation.

### REQ-051: Prompt and Skill Revision Evidence

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Prompt and skill composition telemetry shall pin `promptVersion`, `skillBundleVersion`, and rendered prompt/provenance evidence without retaining raw secrets or PII.
- **Verification:**
  - **Scenario:** Replay a historical run and inspect prompt snapshot/telemetry.
  - **Expected Result:** Recorded prompt hash and resolved versions match, and raw sensitive prompt text is absent unless separately authorized.
  - **Failure Behavior:** Missing or mismatched provenance marks replay/evaluation incomplete.
  - **Method:** Replay Test
- **Source:** `docs/discovery/07-nfrs-security-observability.md` - §Prompt Snapshot CI Drift Gates & Composition Telemetry
- **Links:** ADR-003, ADR-004, ADR-008, RFC-003, RFC-004
- **Notes:** Git commit or immutable bundle digest is the source of truth for skill/prompt versions.

### REQ-052: Regulated-Mode Key Custody and PITR Key-Retention Guardrail

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Regulated deployments shall retain PITR decryption keys and their key versions for the full recoverable-data window and shall fail PITR or custody readiness when a required key version is retired or unavailable.
- **Verification:**
  - **Scenario:** Recover a database snapshot or artifact at each supported PITR interval and make a required active, historical, or retired key unavailable.
  - **Expected Result:** Recovery succeeds while retained key coverage spans the recoverable window, and all decryption paths report the exact required key-version state without exposing key material.
  - **Failure Behavior:** PITR readiness fails closed or remains explicitly degraded when key retention gaps, missing versions, or key custody failures would prevent complete recovery.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` — §Cross-Store Point-in-Time Recovery (PITR), WORM Backups & Monthly DR Drills
- **Links:** REQ-008, ADR-008, ADR-015, ADR-026
- **Notes:** Customer-managed PITR orchestration and automated key restoration remain deployment responsibilities; the key-retention guardrail prevents false recovery readiness.

### REQ-053: Break-Glass Admin Attribution and Dual-Control Enforcement

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Break-glass administration shall require cryptographically attributed dual control and shall record a redacted audit event before an emergency privileged action becomes effective.
- **Verification:**
  - **Scenario:** Initiate and execute an emergency credential or policy action with one identity, two identities, missing attribution, or a stale or revoked approver.
  - **Expected Result:** The exact authorized emergency change executes only after two distinct verified principals participate and durable attribution identifies initiator and approver.
  - **Failure Behavior:** Missing, equal, stale, revoked, or unattributed control denies the action and emits no secret-bearing event or partial privileged state.
  - **Method:** Contract Test
- **Source:** `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md` — §4. Service-Credential Seeding and Live Rotation
- **Links:** REQ-008, ADR-008, ADR-026
- **Notes:** This requirement applies to break-glass paths even when ordinary separation-of-duties policy is suspended for an emergency.

### REQ-054: Principal Offboarding Erasure with Non-PII Audit Retention

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Principal offboarding shall erase or irreversibly revoke the principal's credentials and tenant-bound PII, while preserving only non-PII audit records required for security and compliance and preventing full completion while revocation or purge remains unresolved.
- **Verification:**
  - **Scenario:** Offboard a principal with active user credentials, sessions, artifacts, memory, and pending work, then inspect stores and audit records.
  - **Expected Result:** Active credentials and sessions are revoked, tenant-bound PII and principal-owned recoverable data are erased according to the retention policy, retained audit records contain only permitted non-PII attribution, and full completion requires both verified upstream revocation and local credential purge.
  - **Failure Behavior:** An unresolved store, credential, PII erasure, or upstream revocation dependency blocks offboarding completion and reports `offboarding_incomplete` or `revocation_pending` rather than claiming erasure or silently retaining access.
  - **Method:** Drill
- **Source:** `docs/discovery/07-nfrs-security-observability.md` — §Offboarding, Deprovisioning & Deletion Lifecycle
- **Links:** REQ-008, REQ-437, ADR-008, ADR-021, ADR-026
- **Notes:** Retention rules must distinguish operational PII deletion from append-only non-PII audit retention; exact purge timing is governed by the deployment retention policy.

### REQ-055: Fail-Closed Mandatory Security Audit Intake

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The token broker shall fail closed for privileged mutations whenever mandatory security or custody audit intake is unavailable or rejects a required audit record, without returning a successful completion or committing an unlogged mutation.
- **Verification:**
  - **Scenario:** Perform credential exchange, rotation, revocation, or custody mutation while the mandatory audit sink is unavailable, rejects a record, or becomes unavailable after the mutation begins.
  - **Expected Result:** The broker emits an audit-degradation telemetry signal and rolls back or refuses `2xx` completion until the mutation is durably logged or the operation is explicitly refused.
  - **Failure Behavior:** No privileged mutation is committed or success-confirmed while mandatory audit intake is failed or uncertain; the caller receives a retryable or explicit dependency-failure disposition.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md` — §Consequences
- **Links:** REQ-008, REQ-053, ADR-008, ADR-021, ADR-026
- **Notes:** Audit degradation telemetry must be emitted without duplicate secret-bearing content and must remain distinct from the durable custody or security audit record itself.

### REQ-056: Keyed Non-PII Audit Principal Attribution

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Security and lifecycle audit payloads shall omit raw `providerAccountId`, email, and raw `principalRef` values and shall attribute principal actions only through a versioned keyed `HMAC-SHA-256` digest derived from an operator-managed audit HMAC secret identified by `auditHmacKeyVersion`.
- **Verification:**
  - **Scenario:** Generate security and lifecycle audit events for principal actions with configured provider account IDs, emails, and principal references, then inspect the serialized payloads and exercise key-version rotation.
  - **Expected Result:** Payloads contain the versioned keyed digest and `auditHmacKeyVersion` but contain no raw `providerAccountId`, email, or raw `principalRef`; identical principal inputs produce consistent attribution under the same key version and new key versions remain distinguishable.
  - **Failure Behavior:** Missing, invalid, or unavailable operator audit HMAC key configuration prevents the audit payload from being issued and the mandatory audit intake fails closed.
  - **Method:** Integration Test
- **Source:** `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — §Decision
- **Links:** REQ-008, REQ-012, REQ-013, REQ-054, ADR-008, ADR-026
- **Notes:** The keyed digest is an attributed, non-PII audit identifier rather than a reversible principal mapping; operator key custody, rotation, and retention govern its lifecycle.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved -> REQ-###`) |
| :-- | :-- | :-- | :-- |
| `02-durable-execution-engine` | Identity/run binding, retry disposition mapping, typed suspension, and worker topology health | REQ-001, REQ-016, REQ-026, REQ-034, REQ-036 | Resolved → REQ-217, REQ-219, REQ-220, REQ-232, REQ-240 |
| `03-agent-reasoning-runtime` | Model ingress/egress redaction, usage normalization, and pre-call budget reserve/settle | REQ-008, REQ-028, REQ-029, REQ-034 | Resolved → REQ-320, REQ-321 |
| `04-tool-and-capability-registry` | Capability arg/result redaction, policy cascade, anti-IDOR, and uncertain-outcome reconciliation | REQ-008, REQ-015, REQ-016, REQ-036 | Resolved → REQ-402, REQ-407, REQ-409, REQ-427 |
| `05-context-memory-and-rag` | Pre-persistence redaction, append-only ledger/audit storage, retention, and authoritative replay state | REQ-012, REQ-029, REQ-045, REQ-047 | Resolved → REQ-501, REQ-534, REQ-536 |
| `06-backstage-control-plane` | REST/SSE error mapping, anti-IDOR stream authorization, and i18n/admin surfaces | REQ-001, REQ-003, REQ-005, REQ-038 | Resolved → REQ-610, REQ-611, REQ-615, REQ-637 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :-- | :-- | :-- | :-- |
| `OQ-07-01` | What operator threshold triggers the shared/deployment advisory cooldown health hint post-launch? | PO | DF-18 |
| `OQ-07-02` | What exact release thresholds govern StepRetryPolicy clamping and in-call candidate limits? | PO | ADR-014 |
| `OQ-07-03` | What metric overflow threshold triggers `otel.metric.overflow` under REQ-025? | PO | 3.7.PL-11 |

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Discovery: 07 - Cross-Cutting NFRs, Security, Observability & Testing | L1 | ADR | ADR-001, ADR-003, ADR-008, ADR-009, ADR-013, ADR-014, ADR-021 | Governing banners establish accepted cross-cutting precedence. |
| 2 | §Dynamic Prompt & Replay Acceptance Checks | L21 | REQ | REQ-037, REQ-051 | Prompt replay and provenance are launch verification obligations. |
| 3 | §Binding, Credential & Non-Use Provenance Acceptance Checks | L32 | REQ | REQ-014, REQ-017, REQ-042 | Binding, standing, and source provenance are enforced by separate owning subsystems. |
| 4 | §Layered Access & Narrowing Acceptance Checks | L41 | REQ | REQ-014, REQ-016 | Tenant/principal narrowing and resource checks are fail-closed. |
| 5 | §Auth & Access Acceptance Checks — Five-Layer Separation, Deployment Auth Contract & Downstream Authoritativeness | L51 | ADR | ADR-001, ADR-021 | Five-layer and identity authority are governed by the accepted tenancy and identity ADRs. |
| 6 | §Defaults vs. Mandatory Policy Acceptance Checks | L118 | REQ | REQ-015, REQ-016 | Mandatory platform policy and SoD checks supersede profile defaults. |
| 7 | §Administration Finding #6 Acceptance Checks | L127 | REQ | REQ-012, REQ-016 | Administrative mutations require audit and reauthorization. |
| 8 | §Curated Controls & Dispatch Provenance Acceptance Checks | L137 | REQ | REQ-012, REQ-016 | Dispatch provenance remains audit-bound and resource-scoped. |
| 9 | §Auxiliary Egress, Fallback & Context-Isolation Acceptance Checks | L151 | REQ | REQ-007, REQ-008 | Auxiliary egress uses the same redaction and fail-closed controls. |
| 10 | §Revision, Rollback & Provenance Acceptance Checks | L161 | REQ | REQ-012, REQ-036 | Rollback and external mutation outcome provenance remain auditable. |
| 11 | §Extensibility, Inert Draft & Frozen Registry Acceptance Checks | L173 | REQ | REQ-011, REQ-016 | Registry and policy configuration are boot validated and fail closed. |
| 12 | §Typed Extension Seams & Boundary Enforcement Acceptance Checks | L181 | ADR | ADR-019 | Typed seams are governed by portable-core controlled middleware. |
| 13 | §Deterministic Approval Floor & Action-Bound Approval Acceptance Checks | L191 | REQ | REQ-015, REQ-016 | Approval and single-responder invariants remain launch controls. |
| 14 | §Plugin Slash Prompt Acceptance Checks | L199 | REQ | REQ-014, REQ-016 | Hidden/model direct invocation is denied by server-side authorization. |
| 15 | §Extensibility End-to-End Acceptance Scenarios | L210 | REQ | REQ-040, REQ-044 | E2E isolation and hermetic execution satisfy extensibility scenarios. |
| 16 | §Author-Bound Skill Bundle Acceptance Checks | L226 | REQ | REQ-043 | Skills use immutable supply-chain admission. |
| 17 | §Cross-Cutting Integration Scenario: Models & Agents Governance | L237 | REQ | REQ-016, REQ-022 | Governance and telemetry are verified end to end. |
| 18 | §Cross-Cutting Integration Scenario: Shared Incident Thread | L260 | REQ | REQ-012, REQ-038 | Shared incident communication remains attributable and replayable. |
| 19 | §Structured Token Usage & Cost Observability | L271 | REQ | REQ-028, REQ-029, REQ-030, REQ-032 | Canonical FinOps entries and unknown usage are owned here. |
| 20 | §Configurable Redaction Policy & Credential Value Scanning | L280 | REQ | REQ-007, REQ-008, REQ-011 | Central redaction and boot validation are canonical. |
| 21 | §Driver Contract Testing, Scaffolding & Governance Gates | L293 | REQ | REQ-039, REQ-040, REQ-044 | Driver tests validate conformance and hygiene, not malicious-code isolation. |
| 22 | §Query-Time Cost Computation & Pricing Map Design | L303 | REQ | REQ-032 | Execution-time settlement is authoritative; repricing is simulated-only. |
| 23 | §Code-Enforced Security Boundaries & Trace-Driven Eval Suites | L312 | REQ | REQ-037, REQ-041 | Replay/eval suites enforce security and determinism. |
| 24 | §Subprocess Lifecycle & Orphan Process Prevention | L319 | Non-Normative Note | — | Execution process lifecycle is owned by Subsystem 02/04; no launch implementation boundary duplicated here. |
| 25 | §Per-Workflow Token Economics & Runaway-Loop Kill Switches | L324 | REQ | REQ-030, REQ-031 | Hard budget dimensions and loop protection are cross-cutting. |
| 26 | §Tiered Output Verification & Step-Granular Observability | L330 | REQ | REQ-022, REQ-031 | Step and output telemetry are linked to run outcomes and budgets. |
| 27 | §Reconciliation Platform Invariants, Budgets & Comparative Evals | L338 | REQ | REQ-050 | The preregistered reconciliation gate is launch scope. |
| 28 | §Continuous Agent Evaluation Loop (Offline CI/CD & Online Production Evals) | L369 | REQ | REQ-041, REQ-042 | Offline launch eval and feedback are distinguished from DF-17 online eval. |
| 29 | §Canonical `ErrorCode` Taxonomy Standard | L386 | REQ | REQ-001 | Legacy names are superseded by the canonical envelope. |
| 30 | §Canonical `PlatformError` Envelope & Quota-vs-Throttling Contract | L393 | REQ | REQ-001, REQ-002, REQ-003 | Canonical mapping, disposition, and session guard are normative. |
| 31 | ↳ §Ownership split | L423 | REQ | REQ-001, REQ-002 | Ownership is split across 07, 03/04, 02, and 06 through contract stubs. |
| 32 | ↳ §Quota vs. Throttling — disposition rules | L432 | REQ | REQ-002 | Throttling retries and quota/budget halts are exact. |
| 33 | ↳ §Concurrency / race acceptance test matrix | L444 | REQ | REQ-003, REQ-038 | Concurrent session and SSE cases are launch test obligations. |
| 34 | ↳ §Schedule Acceptance Checks | L455 | REQ | REQ-048 | Schedule health and worker dependencies are tested under deployment readiness. |
| 35 | ↳ §Cross-Model Acceptance Checks | L466 | REQ | REQ-022, REQ-023 | Resolved provider and exporter telemetry are compared honestly. |
| 36 | ↳ §Model-Maintained Working-Plan Checklist Acceptance Checks | L476 | Duplicate | REQ-037 | Covered by replay and deterministic workflow verification. |
| 37 | ↳ §Attachment & Ingestion Acceptance Checks | L486 | REQ | REQ-038, REQ-045 | Attachment lifecycle and revocation are cross-store test obligations. |
| 38 | ↳ §Full-Text Context Mode Acceptance Checks | L497 | REQ | REQ-008, REQ-014 | Full-text egress remains redacted and resource-authorized. |
| 39 | ↳ §`@vectorstores` Driver Conformance Checks | L507 | REQ | REQ-014, REQ-045 | Vector operations preserve tenant isolation and retention. |
| 40 | ↳ §Incremental Content-Addressed Indexing & Chunk Merge Acceptance Checks | L516 | Duplicate | REQ-045 | Index lifecycle follows source/deletion/retention purge invariants. |
| 41 | ↳ §Sync, Fencing & Recovery Acceptance Checks | L524 | REQ | REQ-036, REQ-047 | Stale owners and cache loss follow linearizable PostgreSQL/CAS rules. |
| 42 | ↳ §Index Rebuild Drills & Rebuildability | L535 | REQ | REQ-045 | Rebuild respects revocation, deletion, and legal hold. |
| 43 | ↳ §Hybrid & Reranker Acceptance Checks | L539 | REQ | REQ-008, REQ-014 | Reranker degradation cannot bypass policy or redaction. |
| 44 | ↳ §External Knowledge Store Federation & Partial-Availability Acceptance Checks | L550 | REQ | REQ-048 | External degradation is honest and fail-closed. |
| 45 | ↳ §Artifact Preview & Compaction Acceptance Checks | L562 | REQ | REQ-045 | Artifact/compaction failure preserves prior state and bounded retention. |
| 46 | ↳ §Agent Profile Preflight & Workflow Verification Acceptance Checks | L573 | REQ | REQ-016, REQ-017 | Required dependency and authorization preflight are launch gates. |
| 47 | §Client-Facing Error Sanitization Standard | L581 | REQ | REQ-004 | Raw exception/stack traces are prohibited. |
| 48 | §OpenTelemetry Span Conventions & Telemetry vs. UI Error Separation | L586 | REQ | REQ-021, REQ-022 | Structured span context and user error separation are required. |
| 49 | §Lightweight Local Cooldowns Over Distributed Circuit Breakers | L592 | REQ | REQ-034, REQ-035 | Local cooldown and Temporal retry ownership supersede distributed breakers. |
| 50 | §Field-Level Checkpoint Payload Encryption Policy | L600 | REQ | REQ-019 | Central payload encryption preserves plaintext metadata. |
| 51 | §Deterministic Test Fixtures & Byte-Identical Replay Verification | L606 | REQ | REQ-037 | Core tests are fixture-only and replay-identical. |
| 52 | §Lightweight Boundary Fault-Injection Testing Standard | L612 | REQ | REQ-039 | 429/timeout/malformed fault matrix is launch scope. |
| 53 | §FINRA / SOC-2 Non-Repudiation Audit Standard | L621 | REQ | REQ-012, REQ-020 | Non-null attribution and regulated posture are required. |
| 54 | §Honest Accessibility & i18n Quality Gates | L626 | REQ | REQ-005, REQ-006 | WCAG and i18n quality gates are launch obligations. |
| 55 | §Separation of Duties & Anti-Self-Approval Compliance Control | L635 | REQ | REQ-015 | Anti-self-approval is deterministic. |
| 56 | §Anti-IDOR Resource-Scoped Access Control Standard | L642 | REQ | REQ-014 | Direct-object references require ownership/tenant checks. |
| 57 | §Structured Key-Value Logging Standard | L647 | REQ | REQ-021 | Logs use top-level metadata objects. |
| 58 | §OpenTelemetry Standardization & Ban on Custom Tracing Hooks | L653 | REQ | REQ-022, REQ-023, REQ-024 | Standard OTel and W3C propagation replace proprietary hooks. |
| 59 | §"Fail Boot, Not First Run" Operational Readiness Standard | L660 | REQ | REQ-011, REQ-048 | Critical configuration and dependencies fail boot/readiness. |
| 60 | §Enterprise Data-Retention & Compliance Purge Standard | L665 | REQ | REQ-045 | All artifact categories require bounded lifespans. |
| 61 | §Immutable Append-Only Audit Logging Standard | L670 | REQ | REQ-012, REQ-013 | Append-only WORM pipeline and acknowledgment states are canonical. |
| 62 | §Irreversible Egress Redaction & Ban on Re-Identification Vaults | L679 | REQ | REQ-007, REQ-009 | Reversible vaults and ephemeral tokenization are rejected. |
| 63 | §Logical-Run Multi-Dimensional Budget Accounting | L687 | REQ | REQ-028, REQ-029, REQ-030, REQ-031 | Four dimensions and logical-run aggregation are launch scope. |
| 64 | §Sandbox Isolation Threat Model & Degraded-Isolation Auditing | L694 | REQ | REQ-044 | Delegated hardened execution and degraded evidence are auditable. |
| 65 | §Projection-to-Telemetry Correlation & Pre-Scale Comparative Benchmarking | L702 | REQ | REQ-050 | Comparative reconciliation gate precedes scaling. |
| 66 | §Environment Provenance & Multi-Repository Authorization Controls | L715 | REQ | REQ-044 | Environment digest and per-repository authorization are enforced. |
| 67 | §Child-Run Zero-Trust Authorization & Provenance Audit | L721 | REQ | REQ-016, REQ-033 | Children cannot inherit authority and remain provenanced. |
| 68 | §Autonomous Schedule Governance & Anti-Proliferation Guardrails | L727 | REQ | REQ-016, REQ-048 | Schedules require standing, quota, and explicit lifecycle audit. |
| 69 | §Continuous Versioned Evaluation Suites & Revision Telemetry | L735 | REQ | REQ-041, REQ-049 | Eval suites gate revisions and releases. |
| 70 | §Worker-Fleet Telemetry, Saturation Alerts & Recovery Runbooks | L749 | REQ | REQ-026, REQ-048 | Fleet, queue, and degraded-health telemetry are launch scope. |
| 71 | §Environment-Driven Credentials Policy & Pluggable Envelope Encryption | L761 | REQ | REQ-018, REQ-019 | Static/runtime custody and encryption seams are separated. |
| 72 | §Persistence Durability Tiers & Redis Startup Readiness Probes | L768 | REQ | REQ-047, REQ-048 | Redis is optional/ephemeral and readiness is fail-closed. |
| 73 | §Boot-First Worker OTel Instrumentation & Container Hardening | L775 | REQ | REQ-022, REQ-026 | Worker OTel is boot verified and fleet safe. |
| 74 | §Outbound-Only Worker Perimeter Isolation | L782 | ADR | ADR-020 | Outbound worker perimeter follows dedicated-worker topology. |
| 75 | §Post-Boot Tool Registry Immutability Gate | L787 | REQ | REQ-011, REQ-016 | Registry becomes immutable after boot and cannot bypass policy. |
| 76 | §High-Concurrency Scale & Upstream Rate-Limit Caching | L794 | REQ | REQ-034, REQ-047 | Retry and cache behavior remain bounded and authoritative. |
| 77 | §Pending Compliance Sign-Offs | L800 | ADR | ADR-008, ADR-015 | Token vault and approval posture are resolved by accepted ADRs. |
| 78 | §Tamper-Evident Audit Records, PHI Data-Class Rules & Multi-Tenant Isolation | L807 | REQ | REQ-012, REQ-014, REQ-020 | Audit, tenant, and data-class guarantees are combined. |
| 79 | §Unified Observability: OpenTelemetry + Langfuse Bridge & Pre-Ingestion Redaction | L816 | REQ | REQ-023, REQ-024 | Langfuse bridge is optional and redaction precedes export. |
| 80 | §Sandbox Network Containment & Skill Supply-Chain Security Gates | L831 | REQ | REQ-043, REQ-044 | Skill and runner isolation gates are launch controls. |
| 81 | §Per-Entity & Per-Team Token Budgets and Crash-Loop Circuit Breakers | L842 | REQ | REQ-031 | Only per-run launch budgets are authoritative; team pools are deferred. |
| 82 | §Threshold-Based Alert Escalation, Dead-Man's Switch & Scrubbed Failure Diagnostics | L850 | REQ | REQ-027 | Independent threshold escalation and scrubbed diagnostics are required. |
| 83 | §Distributed Parent-Child Span Correlation Across Sub-Agents | L863 | REQ | REQ-022 | Parent/child spans form one trace hierarchy. |
| 84 | §Model Data-Residency, Zero-Data-Retention & Resolved-Provider Telemetry | L868 | REQ | REQ-022, REQ-024 | Resolved providers are attributed and compliance-routed. |
| 85 | §CI Validation & Security Gates for Agent-Authored Skill PRs | L874 | REQ | REQ-043 | Skill PR CI gates block merge on policy findings. |
| 86 | §Dual Static + Semantic "Tool-Poisoning" CI Audit & DSSE Attestation | L883 | REQ | REQ-043 | Static/semantic gates launch; DSSE is explicit DF-11. |
| 87 | §Two-Tier CI/CD Regression & Evaluation Pipeline | L893 | REQ | REQ-037, REQ-041 | Replay and golden datasets gate changes. |
| 88 | ↳ §Offline CI Regression Gate, Manifest & Isolation Standards | L911 | REQ | REQ-040, REQ-041 | Pinned manifests and isolated live-model eval are normative. |
| 89 | §Regulated Data Routing, PostgreSQL governed memory Backend Policy & Architecture Import Lint Gates | L921 | ADR | ADR-002, ADR-008 | Managed/self-hosted memory and import boundaries are accepted elsewhere. |
| 90 | §Pre-Persistence DLP Scrubbing, Multi-Store Retention Matrix & Compliance Audit Separation | L928 | REQ | REQ-008, REQ-012, REQ-045 | Pre-persistence redaction, retention, and audit separation are required. |
| 91 | §Out-of-Band Financial Spend Caps, FinOps Velocity Breakers & Cost Chargeback | L950 | REQ | REQ-028, REQ-029, REQ-031 | V1 per-run/post-reserve ledgers supersede Redis-only legacy caps. |
| 92 | §ToS Compliance & Egress Proxy Domain Restrictions | L967 | REQ | REQ-008, REQ-016 | Domain allowlists and capability policy remain enforcement points. |
| 93 | §Non-Repudiable Communication Audit Records | L972 | REQ | REQ-012, REQ-014 | External communication records are tenant, principal, and outcome attributable. |
| 94 | §Independent Out-of-Band SRE Alerting & Break-Glass Audit Trail | L977 | REQ | REQ-027 | Independent alerts and audit trail are canonical. |
| 95 | §Ephemeral RAM-Only Audio Processing & STT Transcript DLP Scrubbing | L984 | REQ | REQ-008, REQ-045 | Audio handling follows redaction and retention guarantees. |
| 96 | §Four-Stage "OS Migration" Model Rollout Protocol | L990 | REQ | REQ-049 | Stages 1-2 launch; stages 3-4 deferred as DF-26. |
| 97 | §Cross-Store Point-in-Time Recovery (PITR), WORM Backups & Monthly DR Restore Drills | L1002 | Explicitly Deferred | DF-12 | DR drill automation is deferred; archive layouts remain drill-compatible. |
| 98 | §Multi-Tenant Sovereign Routing & End-to-End Pipeline Compliance | L1023 | ADR | ADR-001, ADR-008, ADR-021 | Tenant and governed routing are accepted by tenancy/redaction/identity ADRs. |
| 99 | §Outcome-Based Developer Trust KPIs & Feedback Calibration Loop | L1029 | REQ | REQ-042 | Feedback and deterministic KPIs launch; online judge/downstream polling is DF-17. |
| 100 | §Evaluation Separation, Side-by-Side Agent Safety & Non-Gating Subjective Feedback | L1041 | REQ | REQ-041, REQ-042 | Subjective feedback never replaces deterministic policy or approvals. |
| 101 | §Feedback Snapshots, Dataset Promotion & Revocation Propagation | L1055 | REQ | REQ-042, REQ-045 | Feedback/datasets inherit retention, redaction, and legal holds. |
| 102 | ↳ §Continuous Quality Monitoring Guardrails | L1069 | Explicitly Deferred | DF-17 | Post-launch monitoring contract only. |
| 103 | ↳ §Custom-Model Candidate & Fine-Tuning Governance Boundary | L1080 | Out of Scope | OOS-23 | Fine-tuning authorization is permanently excluded. |
| 104 | §Operational Notices, Live Service State & Audited Policy Acknowledgments | L1088 | REQ | REQ-012, REQ-027 | Live state/acknowledgment actions are attributable and auditable. |
| 105 | §Notifications, Webhooks & External Callback Boundaries | L1099 | REQ | REQ-004, REQ-012 | Webhook identity and callback payloads remain sanitized and audited. |
| 106 | §End-to-End Administration Integration Scenarios | L1111 | REQ | REQ-012, REQ-028, REQ-042 | Composite metering, trace, and feedback cases remain launch obligations. |
| 107 | ↳ §E2E-ADM-01 — Composite Metering, Attribution & Trace-Fallback | L1115 | REQ | REQ-028, REQ-032, REQ-042 | Metering, attribution, and trace fallback are recomposed consistently. |
| 108 | ↳ §E2E-ADM-02 — Composite Evaluation, Feedback & Notification/Callback | L1125 | REQ | REQ-041, REQ-042 | Evaluation/feedback notification behavior remains non-gating. |
| 109 | §Deploy Anywhere Finding #1 — State Authority & Dependency Failure | L1135 | REQ | REQ-047, REQ-048 | Cross-replica state and dependency outage behavior is fail-safe. |
| 110 | §Deploy Anywhere Finding #2 — Live Fan-Out, Reconnect & Cancellation | L1144 | REQ | REQ-038 | SSE replay and cancellation states are launch acceptance checks. |
| 111 | §Deploy Anywhere Finding #3 — Shared Coordination, Claims & Stale Owners | L1162 | REQ | REQ-036, REQ-047 | PostgreSQL linearizability and stale-owner rejection are required. |
| 112 | §Deploy Anywhere Finding #4 — Redis Roles, Eviction & Policy Freshness | L1176 | REQ | REQ-047 | Redis eviction/OOM cannot bypass policy or create duplicates. |
| 113 | §Deploy Anywhere Finding #5 — Shared Files, Indexes & Coordinated Recovery | L1188 | REQ | REQ-045, REQ-047 | Artifact and index recovery is integrity checked. |
| 114 | §Deploy Anywhere Finding #6 — Versioned Rollouts, Migrations & Worker Lifecycle | L1204 | REQ | REQ-011, REQ-046, REQ-048 | Upgrade/migration readiness and key lifecycle remain boot-safe. |
| 115 | §Deploy Anywhere Finding #7 — Capacity, Health & Degraded Operation | L1220 | REQ | REQ-026, REQ-048 | Capacity health and dependency degradation are auditable. |
| 116 | §Deploy Anywhere Finding #8 — OTel Propagation, Redaction & Collector Resilience | L1234 | REQ | REQ-023, REQ-024 | Collector resilience and telemetry redaction are launch controls. |
| 117 | §End-to-End Deploy Anywhere Integration Scenarios | L1248 | REQ | REQ-036, REQ-038, REQ-048 | Combined deployment failure scenarios preserve authority and recovery. |
| 118 | ↳ §E2E-DA-01 — Cross-Replica Failure, Broker Drop & Crash-After-Commit | L1252 | REQ | REQ-036, REQ-038 | Reconciliation and SSE continuity remain fail-safe. |
| 119 | ↳ §E2E-DA-02 — Rolling Upgrade Across HITL Pause, Upload & Redis Loss | L1261 | REQ | REQ-047, REQ-048 | Upgrade and lost-cache behavior preserve durable state. |
| 120 | §Roadmap Finding #1 — Usage Tracking, Scope Labeling & Budget Enforcement | L1268 | REQ | REQ-028, REQ-031 | Per-run budgets launch; per-user/team pools are deferred DF-22. |
| 121 | §Roadmap Finding #2 — Accessibility Across Core Journeys | L1282 | REQ | REQ-006 | Cross-journey WCAG 2.2 AA verification is launch scope. |
| 122 | §Internationalization Acceptance Checks | L1292 | REQ | REQ-005 | Key, plural, pseudo-locale, and BiDi gates are launch scope. |
| 123 | §Roadmap Finding #3 — Continuous Quality Monitoring & DF-17 Guardrails | L1303 | Explicitly Deferred | DF-17 | Online quality monitoring is post-launch. |
| 124 | §Roadmap Finding #4 — Configurable Analytics, Grain & Saved-View Authz | L1314 | REQ | REQ-025 | Metric and saved-view authorization are constrained. |
| 125 | §Roadmap Finding #5 — Expert Review, Blind Adjudication & Lifecycle | L1324 | Explicitly Deferred | DF-17 | Expert Review is a post-launch quality queue. |
| 126 | §Roadmap Finding #8 — Collaboration Primitives & Operational Guardrails | L1334 | REQ | REQ-015, REQ-016 | Unstructured channels never grant approval or steering authority. |
| 127 | §Roadmap Finding #6 — Offline CI Regression Gate, Manifests & Replay Isolation | L1354 | REQ | REQ-040, REQ-041 | Three replay/eval modes remain isolated and pinned. |
| 128 | §Roadmap Finding #7 — Custom-Model Gating & Fine-Tuning Boundary | L1360 | Out of Scope | OOS-23 | Custom-model/fine-tuning authorization is excluded. |
| 129 | §Five-Plane Unified Reference Architecture | L1380 | ADR | ADR-019, ADR-020 | Zone/topology architecture is accepted. |
| 130 | §Prompt Snapshot CI Drift Gates & Composition Telemetry | L1391 | REQ | REQ-051 | Prompt/skill revisions and composition telemetry are pinned. |
| 131 | §Credential IAM Boundaries, Key Compromise Runbook & Secret-Leakage Tests | L1397 | REQ | REQ-018, REQ-039 | Credential custody and leak tests are launch controls. |
| 132 | §Token Broker Concurrency & Rotation-Crash Test Suite | L1408 | REQ | REQ-017, REQ-018 | PostgreSQL refresh-fence and revoked grant behavior are verified. |
| 133 | §Secret-Free Credential Usage Audit Events | L1413 | REQ | REQ-012, REQ-018 | Credential usage audit is secret-free. |
| 134 | §Long-Running Auth Lifecycle & Re-Consent Test Matrix | L1418 | REQ | REQ-017 | Reauth TTL and verified resume are enforced. |
| 135 | §Token Broker Audit Taxonomy, Operational Alerts & Security Assurance Gates | L1423 | REQ | REQ-012, REQ-027 | Broker audit and alerts are canonical. |
| 136 | §Temporal Codec Server Access Controls & Payload Encryption Assurance | L1447 | Non-Normative Note | — | Temporal codec details are governed by 02/05 accepted architecture, not duplicated. |
| 137 | §Capability Invocation Audit Schema & Catalog Skew Alerting | L1453 | REQ | REQ-012, REQ-016 | Capability invocation remains attributed and policy checked. |
| 138 | §External Policy Engine Schema Documentation & Sanitized `resourceContext` | L1459 | REQ | REQ-010, REQ-016 | External engines, if added, consume sanitized context and cannot weaken policy. |
| 139 | §Provider Credential & Quota Exhaustion Alerting | L1465 | REQ | REQ-002, REQ-027 | Credential/quota exhaustion is independently alerted and typed. |
| 140 | §Synchronous Deterministic Guardrails vs. Asynchronous Quality Evaluators | L1470 | REQ | REQ-041, REQ-042 | Deterministic gates remain non-substitutable; online judge is deferred. |
| 141 | §GDPR Cascading Memory Deletion & Trace Payload Scrubbing | L1475 | REQ | REQ-009, REQ-045 | Erasure cascades and trace scrubbing are launch invariants. |
| 142 | §Regulatory Data Governance, Cryptographic Tenant Isolation & Erasure Auditing | L1481 | REQ | REQ-014, REQ-020, REQ-045 | Tenant isolation and erasure audit satisfy posture without certification claims. |
| 143 | §Turn-Level Memory & Promotion Telemetry Envelope | L1490 | REQ | REQ-022, REQ-045 | Memory telemetry remains attributable and retention bounded. |
| 144 | §Compliance Controls for External Memory Compilers | L1525 | ADR | ADR-006, ADR-008 | External compilers remain governed memory/audit boundaries. |
| 145 | §PostgreSQL governed memory Backend Resilience, OLTP vs. OLAP Telemetry & Offline Prompt Optimization | L1533 | ADR | ADR-002, ADR-006 | Memory backend behavior is owned by Subsystem 05 accepted architecture. |
| 146 | §Auditability & Structured Logging for Self-Healing Mutations | L1541 | REQ | REQ-012, REQ-021 | Mutations are attributable and structurally logged. |
| 147 | §Transport Header Redaction & Zero-Leakage Isolation in Stateless Tool Pools | L1549 | REQ | REQ-009, REQ-014 | Transport metadata remains secret-free and tenant isolated. |
| 148 | §Governance Boundaries for Provider-Executed & Sandboxed Tools | L1557 | REQ | REQ-044 | Trusted-plugin and delegated-runner boundaries are enforced. |
| 149 | §LLM Observability & Flight Recorder Architecture | L1563 | REQ | REQ-022, REQ-023 | OTel/Langfuse flight telemetry is optional and redacted. |
| 150 | ↳ §1. Four Operational Pillars & Platform Mapping | L1569 | REQ | REQ-022, REQ-024 | Pillars map to OTel and redaction guarantees. |
| 151 | ↳ §2. Compliance & Redaction Guardrails | L1575 | REQ | REQ-008, REQ-012 | Compliance guards remain egress and audit enforced. |
| 152 | §Self-Hosted Langfuse Trace Anatomy & Deployment Topology | L1579 | ADR | ADR-003 | Self-hosted detail is optional exporter topology. |
| 153 | ↳ §1. Canonical Agent Execution Trace Waterfall | L1582 | REQ | REQ-022 | Canonical OTel waterfall is retained. |
| 154 | ↳ §2. Self-Hosted Infrastructure Components & Kubernetes Scaling Pattern | L1591 | Non-Normative Note | — | Infrastructure footprint is deployment guidance, not core launch dependency. |
| 155 | §Cross-Service Trace Continuity & Secret-Free Header Propagation | L1603 | REQ | REQ-009, REQ-022 | W3C propagation and header secrecy are required. |
| 156 | §Immutable Audit Trail for HITL Approval & Rejection Decisions | L1609 | REQ | REQ-012, REQ-015 | Approval decisions are append-only and SoD checked. |
| 157 | §Webhook Replay Prevention & Compliance Attestation Recording | L1614 | REQ | REQ-003, REQ-012 | Webhook replay uses delivery identity/deduplication and audit. |
| 158 | §Checkpoint Integrity Digests & Telemetry Correlation | L1620 | REQ | REQ-019, REQ-022 | Checkpoint integrity and trace correlation remain distinct. |
| 159 | §Egress Scrubbing in Notification & Telemetry Extensions | L1625 | REQ | REQ-008, REQ-024 | Notification and telemetry egress are scrubbed. |
| 160 | §Automatic OpenTelemetry Child Spans for `ctx.helpers.*` | L1630 | REQ | REQ-022 | Domain helper calls emit child spans. |
| 161 | §FinOps Chargeback Telemetry & Budget Breach Auditing | L1636 | REQ | REQ-028, REQ-031 | Chargeback and breach evidence are separate from raw usage. |
| 162 | §Write-Segregated Compliance Ledger & WORM Retention Governance | L1642 | REQ | REQ-012, REQ-013 | WORM and operational view remain separate. |
| 163 | §Non-Destructive State Evolution & Regulatory Audit Continuity | L1650 | REQ | REQ-012, REQ-045 | State evolution remains auditable and purge-safe. |
| 164 | §Defense-in-Depth Egress Sanitization via `transformEvent` | L1655 | REQ | REQ-008 | SSE and event transforms apply the shared redaction engine. |
| 165 | §Terminal Outcome Attestation & Audit Closure | L1660 | REQ | REQ-012, REQ-036 | Terminal outcomes and uncertain writes close audit state honestly. |
| 166 | §Ephemeral Secret Envelopes & Zero-Token Serialization Guardrails | L1665 | REQ | REQ-009 | Secret envelopes never enter history/state. |
| 167 | §Distributed Cache Isolation & Sensitive Data Prohibition | L1670 | REQ | REQ-009, REQ-047 | Cache data is not sensitive state and is never authoritative. |
| 168 | §Write-Time Validation & Secret Rejection on `ctx.cache.set()` | L1676 | REQ | REQ-009 | Cache writes reject credential-shaped payloads. |
| 169 | §RBAC Gating & Audit Trail for Container Liveness Evictions | L1681 | REQ | REQ-012, REQ-044 | Eviction actions are gated and audited. |
| 170 | §Ephemeral Sandbox Hygiene & Zero-Residual-Artifact Rules | L1687 | REQ | REQ-044, REQ-045 | Runner teardown leaves no residual artifacts and evidence persists as authorized. |
| 171 | §Notification Egress Scrubbing & Audit Trail Attribution | L1693 | REQ | REQ-008, REQ-012 | Notifications are scrubbed and attributable. |
| 172 | §Security Fencing & Audit Attribution for Inbox Action Tasks | L1699 | REQ | REQ-012, REQ-014 | Inbox actions remain tenant/authz audited. |
| 173 | §Authorization Decision Auditing & Non-Repudiable Skip Attestations | L1705 | REQ | REQ-012, REQ-015 | Skip/allow decisions retain non-repudiable provenance. |
| 174 | §Plugin-Origin Telemetry Attribution & OLAP Metrics Hygiene | L1710 | REQ | REQ-022, REQ-025 | Plugin spans/metrics preserve origin and cardinality hygiene. |
| 175 | §Principal Attribution & Audit Logging for Scheduled Agent Runs | L1716 | REQ | REQ-012, REQ-017 | Scheduled runs carry verified execution principal and attribution. |
| 176 | §PII Minimization & Log Hygiene for Resolved User Profiles | L1721 | REQ | REQ-009, REQ-021 | Resolved profiles emit minimal operational fields. |
| 177 | §Authoring SDK Type-Safety & Immutability Standards | L1726 | ADR | ADR-018, ADR-019 | Public type/version boundaries are accepted by 01/ADR architecture. |
| 178 | §Cache Security, Logging & Configuration Standards | L1732 | REQ | REQ-047 | Cache configuration remains ephemeral and fail-safe. |
| 179 | §Voice Ingress Security, Compliance & Observability Standards | L1738 | REQ | REQ-008, REQ-022 | Voice data follows redaction and OTel guarantees; concrete adapter is deferred. |
| 180 | §Enterprise Compliance Pillars & FinOps Accounting Ledgers | L1748 | REQ | REQ-020, REQ-028 | Compliance posture and ledgers remain separate but complete. |
| 181 | §Fail-Fast Startup Compilation & Supply-Chain Isolation | L1757 | REQ | REQ-011, REQ-043 | Startup/config and skill supply-chain failures block deployment. |
| 182 | §Hard FinOps Budget Guardrails & Temporal Payload Protection | L1763 | REQ | REQ-028, REQ-029, REQ-031 | Financial payload and reservation invariants are launch controls. |
| 183 | §Credential Isolation & Egress Serialization Hardening | L1769 | REQ | REQ-009, REQ-018 | Credentials are isolated and opaque across boundaries. |
| 184 | §SSE Stream Isolation, Reconnect Durability & Egress Redaction | L1775 | REQ | REQ-008, REQ-038 | SSE redaction and replay continuity are required. |
| 185 | §Immutable Multi-Tenant FinOps Accounting Ledger | L1781 | REQ | REQ-028, REQ-029, REQ-030 | Append-only tenant-scoped ledger is canonical. |
| 186 | ↳ §Reconciliations & Hardening Notes | L1788 | REQ | REQ-029, REQ-036 | Prototype drift is reconciled to idempotent, uncertain-safe settlement. |
| 187 | §Administration Finding #1 Acceptance Checks | L1799 | REQ | REQ-028, REQ-032 | Missing usage/rates settle explicitly, never zero. |
| 188 | §Administration Finding #2 Acceptance Checks | L1808 | REQ | REQ-028, REQ-032 | Cost presentation distinguishes provider invoices and platform estimates. |
| 189 | §Automated Secret-Leak & Structured-Logging Assertions | L1820 | REQ | REQ-009, REQ-021 | Canary secrets never enter snapshots, history, SSE, or logs. |
| 190 | §Production Compliance & Cluster Transport Security Standards | L1825 | REQ | REQ-046 | TLS/mTLS and queue isolation are production gates. |
| 191 | §Deterministic Token Budget Enforcement & Prompt Truncation Telemetry | L1835 | REQ | REQ-031 | Prompt budgets and emergency truncation are observable. |
| 192 | §Virtual Tool Discovery RBAC & Telemetry Metrics | L1840 | REQ | REQ-014, REQ-022 | Tool schemas and telemetry remain authorization-filtered. |
| 193 | §Tiered Model Routing & Prompt-Cache FinOps Optimization | L1846 | REQ | REQ-022, REQ-028 | Routing and cache telemetry remain tenant/cost attributed. |
| 194 | §Untrusted Runbook & Skill Ingestion Guardrails | L1851 | REQ | REQ-008, REQ-043 | Ingested text is untrusted and caller-authorized. |
| 195 | §Separation-of-Duties Audit Gates Between Planning & Mutation | L1856 | REQ | REQ-015, REQ-016 | Planning never implicitly mutates and write transitions are approved/audited. |
| 196 | §Compaction Integrity, Redaction & Observability | L1862 | REQ | REQ-008, REQ-045 | Compaction redacts summaries and preserves prior state on failure. |
| 197 | §Forensic Raw Log Preservation vs. Distilled Context Hygiene | L1867 | REQ | REQ-012, REQ-045 | Forensic evidence is encrypted/authorized while context remains distilled. |
| 198 | §Verifiable Completion Evidence & Stop-Hook Audit Trail | L1873 | REQ | REQ-012 | Every stop-hook check is auditable. |
| 199 | §FinOps Latency & Token Optimization via Intent Routing | L1878 | REQ | REQ-022, REQ-031 | Intent routing telemetry remains cost and budget conscious. |
| 200 | §Indirect Prompt-Injection Quarantine & Sandbox Containment Controls | L1883 | REQ | REQ-008, REQ-044 | Untrusted input remains sandboxed and capability gated. |
| 201 | §Change-Control Provenance & Reversible Audit Trail | L1888 | REQ | REQ-012, REQ-015 | Mutation lineage links baseline, approval, and rollback. |
| 202 | §Multi-Client Identity Normalization & Steering Auditability | L1893 | REQ | REQ-012, REQ-017 | Channels resolve verified principals and do not grant bypass authority. |
| 203 | §Prompt Cache Hit & Prefix Divergence Diagnostics | L1898 | REQ | REQ-022, REQ-051 | Cache telemetry uses hashes and no raw prefixes. |
| 204 | §Native GenAI OpenTelemetry Span Trees | L1904 | REQ | REQ-022, REQ-024 | Canonical span hierarchy and payload omission/redaction are required. |
| 205 | §Self-Troubleshooting Data Minimization & Access Control | L1918 | REQ | REQ-014, REQ-024 | Troubleshooting has least-privilege trace access and audit. |
| 206 | §Downstream "Survival" Metrics Over Vanity Completion Counts | L1923 | REQ | REQ-042 | Downstream outcome metrics remain honest/evidence based; polling is DF-17. |
| 207 | §Multi-Tenant Worker Protection Against Retry Storms | L1938 | REQ | REQ-034 | Retry storms are prevented through bounded Temporal/L0 policy. |
| 208 | §Emergency Truncation Telemetry & Audit Completeness | L1943 | REQ | REQ-022, REQ-045 | Truncation telemetry is emitted and pre-truncated output preserved. |
| 209 | §Transitive RBAC Filtering & Step-Count Efficiency in Graph Queries | L1948 | REQ | REQ-014 | Origin and every traversed entity/edge are authorized. |
| 210 | §Shift-Left Policy-as-Code Gate on Generated Artifacts | L1953 | REQ | REQ-015, REQ-016 | CI policy gates complement runtime policy. |
| 211 | §Clarification Input Provenance, Schema Validation & Audit Logging | L1960 | REQ | REQ-010, REQ-012 | Clarification answers are sanitized, schema checked, and attributable. |
| 212 | §Schema Sanitization Security & Compatibility Telemetry | L1965 | REQ | REQ-010, REQ-039 | Tool schemas are sanitized and compatibility regressions are reported. |
| 213 | §Agent Capability Pack Supply-Chain & Tenant Enablement Governance | L1970 | REQ | REQ-043 | Capability packs require governed tenant enablement and immutable sources. |
| 214 | §Tiered Memory RBAC, Redaction & Retention Sweeper Enforcement | L1975 | REQ | REQ-008, REQ-014, REQ-045 | Memory enforces RBAC, redaction, and retention. |
| 215 | §Defense-in-Depth Egress Redaction & Redaction Audit Telemetry | L1982 | REQ | REQ-008, REQ-012 | Egress redaction is centralized and findings are auditable. |
| 216 | §Regulated Change-Control & Non-Bypassable Approval Policies | L1988 | REQ | REQ-015, REQ-016 | Approval policy and kill switches cannot be bypassed. |
| 217 | §Tier-Tagged FinOps Attribution & Multi-Tier Compliance Allowlists | L1993 | REQ | REQ-028, REQ-031 | Tier-attributed spend and compliance routing remain bounded. |
| 218 | §Content-Addressed Embedding FinOps & Tenant Vector Isolation | L1999 | REQ | REQ-028, REQ-029, REQ-014 | Embedding costs and tenant isolation are enforced. |
| 219 | §Egress Scrubbing & Frontend Rendering Safety for Typed SSE Cards | L2005 | REQ | REQ-004, REQ-008 | Typed cards are redacted before wire and safe to render. |
| 220 | §Per-Entity RBAC Verification in Cross-Service Workflows | L2010 | REQ | REQ-014, REQ-016 | Each target entity is independently reauthorized. |
| 221 | §Deterministic Trajectory Replay & CI Evaluation Harnesses | L2015 | REQ | REQ-037, REQ-041 | `*.stest.ts` trajectory replay is deterministic and scrubbed. |
| 222 | §Orphaned-Mutation Prevention & Cancellation Audit Telemetry | L2026 | REQ | REQ-012, REQ-036 | Cancellation reconciles side effects and records outcomes honestly. |
| 223 | §Data-Sensitivity Model Routing & BYOK Enclave Enforcement | L2032 | REQ | REQ-018, REQ-019 | Sensitivity routing and key custody remain governed. |
| 224 | §Tool Self-Healing Telemetry & Strict-Mode Safety Guardrails | L2039 | REQ | REQ-034, REQ-039 | Tool healing remains bounded and strict-mode safe. |
| 225 | §Indirect Prompt-Injection Delimiter Isolation & Provenance Auditing | L2044 | REQ | REQ-008, REQ-012 | Untrusted text is isolated and injection attempts remain attributable. |
| 226 | §Mention Expansion RBAC & Indirect Injection Guardrails | L2049 | REQ | REQ-014, REQ-016 | Mention expansion is permission-filtered and cannot authorize. |
| 227 | §Follow-Up Suggestion FinOps & Click-Through Telemetry | L2054 | REQ | REQ-031, REQ-042 | Suggestions are omitted at exhausted budget and follow-up clicks are normal turns. |
| 228 | §Working-Set Token Compression & Exploration Audit Trail | L2059 | REQ | REQ-022, REQ-045 | Compression metrics and audit trails remain bounded/redacted. |
| 229 | §Fail-Closed Compliance Invariant & Capability Matrix Auditing | L2064 | REQ | REQ-016, REQ-020 | Unknown/compliance policy state fails closed and capability matrix is auditable. |
| 230 | §Thrashing FinOps Protection & Loop-Breaker Telemetry | L2069 | REQ | REQ-031, REQ-033 | Loop breakers and child budgets prevent runaway spend. |
| 231 | §Schema Upcaster CI Verification & Transcript Retention Compliance | L2074 | REQ | REQ-037, REQ-045 | Upcaster chains and transcript retention are verified. |
| 232 | §Fail-Closed Policy Evaluation & Governance Audit Trail | L2080 | REQ | REQ-012, REQ-016 | Policy outages map to fail-closed and audit evidence. |
| 233 | §Zero-Framework Core Package Boundary & Architecture Lint Gates | L2086 | ADR | ADR-019 | Core stays framework-neutral and lint gates enforce imports/zones. |
| 234 | ↳ §Retrieval Tool & Scope Acceptance Checks | L2099 | REQ | REQ-014, REQ-016 | Retrieval scope, revocation, and omission provenance are enforced. |
| 235 | ↳ §Cross-Cutting RAG Acceptance Scenario | L2112 | REQ | REQ-014, REQ-045 | RAG paths assert authorization, extraction honesty, and exact citations. |
| 236 | ↳ §Cross-Cutting Working Draft Acceptance Scenario | L2131 | REQ | REQ-012, REQ-014, REQ-016 | Draft edits require stale-version checks, scope authorization, and audit. |
| 237 | §Ephemeral Hosted Sandbox Isolation & Verification | L2147 | REQ | REQ-044 | Hosted containers are run-scoped, credential-free, and evidence bound. |
| 238 | §Cross-Cutting Acceptance Scenario: Ephemeral Hosted Sandbox CI Triage & Patch Verification | L2155 | REQ | REQ-036, REQ-044 | Recovery, egress, verification, and publication are compound launch checks. |
