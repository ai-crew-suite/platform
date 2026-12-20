# Requirements: 06 — Backstage Control Plane & Surface Layer

**Status:** Draft
**ID Blocks:** REQ-600–REQ-699 (overflow REQ-970–REQ-989); RFC-600–RFC-699
**Primary Source:** `docs/discovery/06-backstage-control-plane.md`
**Governing ADRs:** ADR-001, ADR-003, ADR-004, ADR-006, ADR-007, ADR-008, ADR-009, ADR-010, ADR-011, ADR-012, ADR-013, ADR-014, ADR-015, ADR-016, ADR-017, ADR-018, ADR-019, ADR-020, ADR-021
**Active RFCs:** RFC-001, RFC-002, RFC-004, RFC-005, RFC-006, RFC-007, RFC-008, RFC-200, RFC-201, RFC-400, RFC-500, RFC-501

## 1. Scope & Ownership

- **Canonically Owns:** Backstage REST/SSE and user/operator surfaces; server-side admission and control requests; workflow and revision discovery; session/history presentation and handoff; schedule, webhook, provider-callback and voice ingress surfaces; approval/clarification interaction; operator policy and fleet-health controls; usage/cost read views.
- **Consumes From Others:** Immutable workflow manifests and revision policy from 01; Temporal dispatch, run lifecycle and schedule occurrence authority from 02; model/runtime provenance and typed stream events from 03; capability preflight, live authorization and approval settlement from 04; durable session/run/artifact/memory records from 05; canonical identity, redaction, audit, errors, FinOps, accessibility and observability guarantees from 07. These are explicit contracts, not implementations owned by this subsystem.
- **Out of Scope:** Workflow/Activity execution and Temporal service ownership; authoring SDK contracts; capability execution; durable store custody and memory lifecycle mechanics; generic cross-vendor vector-store federation; Catalog/TechDocs semantic re-indexing (`DF-07`); first-party bundled Slack/Teams bots (`DF-19`); automated canary rollout (`DF-26`); advanced visualizer widgets (`DF-22`); Connections framework (`DF-06`); and permanent exclusions including MCP (`OOS-03`), email ingress (`OOS-15`), ambient global UI context collection (`OOS-16`), platform alert aggregation/quiet hours (`OOS-18`), and admin announcement CMS (`OOS-24`).

## 2. Requirements

### 2.1 Control-plane boundary, run admission & lifecycle

Subsystem 06 delivers the control-plane contracts in RELEASE-SCOPE §3.6: **3.6.PL-01** run lifecycle APIs; **PL-02** authenticated SSE; **PL-03** approval surfaces; **PL-04** clarification; **PL-05** read-only run inspection; **PL-06** schedules; **PL-07** capability preflight and connection settings; **PL-08** memory management; **PL-09.1/09.2** fleet health and governed administration; **PL-10/11** usage reads and typed configuration; **PL-12** audit/store extension contracts; **PL-13** Backstage error mapping; **PL-14** frontend error handling; **PL-15** safe artifact/Markdown previews; **PL-16** trace deep-links; **PL-18** webhook triggers; **PL-19** session/history/attachment surfaces; **PL-20** reauthorization and the built-in read-only assistant. It also exposes **3.6.UR-01–UR-08**: canonical streams, supported headless/webhook channels, voice ingress, lightweight run banners, run-linked feedback and revision rollback, workflow/model discovery and handoff, model routing controls, and goal-review/timeline surfaces. PL-17 is explicitly deferred.

### REQ-600: Client-Only Backstage Control Plane

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The Backstage control plane shall use Temporal client operations for workflow dispatch and control without executing workflow handlers or Activities.
- **Verification:**
  - **Scenario:** Start Backstage API and worker processes with the accepted external Temporal topology.
  - **Expected Result:** Backstage validates data-only manifests and schemas, dispatches through the Temporal client, and returns `202 Accepted`; all workflow and Activity execution occurs in dedicated external workers using organization-approved isolated execution environments with no ambient credentials and immutable environment provenance.
  - **Failure Behavior:** Missing external Temporal connectivity fails readiness or the request explicitly; there is no local execution fallback.
  - **Method:** Inspection
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Lightweight Backstage `@temporalio/client` Gateway Configuration
- **Links:** REQ-200, ADR-020, RFC-200, CD-03, CD-09, CD-12, 3.6.PL-01, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** Dedicated workers and an external Temporal service apply in development and production. Where command/build execution is delegated, the environment uses hermetic allowlists and immutable `EnvironmentProfile` evidence.

### REQ-601: Authenticated Idempotent Run Admission

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The run-admission endpoint shall validate the caller, tenant, pinned workflow revision, input schema, worker compatibility, required capability availability, and preflight policy before starting a Temporal workflow.
- **Verification:**
  - **Scenario:** Submit valid, malformed, unauthorized, unavailable-worker, and incompatible-revision requests, including repeated idempotency keys.
  - **Expected Result:** Valid admission returns `202 Accepted` and a stable `runId`; identical `(tenantId, principalId, idempotencyKey)` replays return the original `runId`; conflicting payload reuse returns `IDEMPOTENCY_KEY_CONFLICT` / HTTP `409`. Pre-dispatch rejection is typed and includes `failedCheck`, `activeRevisionId`, `nodeId` when applicable, and `runStarted: false`.
  - **Failure Behavior:** Reject before Temporal start on any failed preflight. A timeout or dropped `startWorkflow` response records `dispatch_outcome_unknown`, not `failed`, and reconciles by deterministic workflow identity against Temporal Visibility before terminal classification.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Governed Task Session APIs & Cross-Surface Re-Authorization (P7)
- **Links:** REQ-103, REQ-203, REQ-406, REQ-410, REQ-502, REQ-014, ADR-001, ADR-018, ADR-020, ADR-021, RFC-002, RFC-200, RFC-201, RFC-400, RFC-501, 3.6.PL-01, 3.6.PL-19, 3.6.UR-06, 3.6.UR-07, [CONTRACT-STUB: 01-workflow-authoring-sdk], [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Run identity is server-resolved; request-body IDs, client tenant fields, and client-supplied identity never establish execution identity.

### REQ-602: Authorized Run Controls

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every run query, signal, steer, cancel, resume, clarification, and rollback request shall resolve the run’s verified tenant and resource scope and authorize the caller before contacting Temporal.
- **Verification:**
  - **Scenario:** Exercise each operation with an authorized caller, a same-tenant unauthorized caller, and a cross-tenant `runId`.
  - **Expected Result:** Only authorized operations reach Temporal; control transitions are represented by typed lifecycle events, including `requested` → `stopping` → `cancelled` or `completed`, and steer `accepted` → `applied` or `rejected_too_late`.
  - **Failure Behavior:** Deny without exposing cross-tenant run metadata or causing a signal/cancel; uncertain cancellation is shown as `reconciliation_required`, not as stopped.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Post-`202 Accepted` Run Lifecycle Control Plane & Notifications
- **Links:** REQ-213, REQ-214, REQ-224, REQ-408, REQ-414, ADR-014, ADR-020, ADR-021, RFC-002, RFC-200, RFC-201, RFC-400, RFC-501, 3.6.PL-01, 3.6.PL-05, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Browser disconnect is not cancellation; cancellation requires a separate authorized operation. Rollback never implies external side effects were undone; committed effects and compensation state remain explicit.

### REQ-603: Immutable Workflow Revision and Promotion Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The workflow control surface shall pin every run to an approved immutable `(definitionId, activeRevisionId)` and require validated, authorized, audited promotion or rollback before changing the revision used by new runs.
- **Verification:**
  - **Scenario:** Promote and roll back revisions under concurrent updates while runs are active.
  - **Expected Result:** Optimistic concurrency rejects stale revision changes; existing runs remain pinned; rollback changes the active revision for new runs without rewinding in-flight execution; approval provenance and audit evidence identify the exact revision and digest.
  - **Failure Behavior:** Invalid, unauthorized, conflicting, or unaudited changes do not activate a revision.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Revision Promotion/Rollback — Pre-Activation Validation, Optimistic Concurrency & Non-Rewind Semantics
- **Links:** REQ-102, REQ-203, ADR-004, ADR-018, ADR-020, RFC-200, RFC-201, RFC-400, RFC-501, 3.6.UR-05, 3.6.UR-06, [CONTRACT-STUB: 01-workflow-authoring-sdk], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Automated canary traffic splitting and shadow replay remain Deferred (`DF-26`); they are not Launch requirements.

### REQ-604: Non-Overridable Effective Configuration

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The control plane shall display effective configuration provenance without allowing UI or API preferences to weaken the server-enforced `mandatoryPolicy`.
- **Verification:**
  - **Scenario:** Inspect and attempt to override a setting constrained by tenant defaults, workflow revision, request preferences, and mandatory policy.
  - **Expected Result:** The view identifies `effectiveValue`, `sourceLayer`, `lockedByPolicy`, `lockReason`, and provenance (`inherited`, `user-selected`, or `locked-by-policy`); reset-to-inherited removes the override; explicit false/null and nested merges follow schema semantics; private values are minimized/redacted without `profile:inspect_config`.
  - **Failure Behavior:** Invalid policy, unknown keys, untrusted prototype keys, invalid schema versions, or stale policy cause typed rejection/fail-closed behavior, never an unrestricted `{}` fallback.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Two Distinct Configuration Mechanisms, Run-Lifecycle Re-Evaluation & Effective-Configuration View (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`, `RFC-400`, `RFC-501`)
- **Links:** REQ-010, REQ-011, REQ-302, REQ-304, REQ-409, ADR-008, ADR-009, ADR-018, RFC-005, RFC-200, RFC-400, RFC-501, 3.6.PL-05, 3.6.PL-11, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Lower-level configuration may narrow but never widen ceilings. Every untrusted JSON ingress rejects own `__proto__`, `prototype`, and `constructor` keys before schema parsing.

### 2.2 Identity, authorization & credential surfaces

### REQ-605: Verified Identity and Tenant Resolution

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every control-plane request shall use a non-null verified principal and a non-empty opaque `tenantId` resolved server-side from trusted identity context.
- **Verification:**
  - **Scenario:** Submit requests with valid user/service credentials, missing credentials, anonymous credentials, forged tenant headers, and forged body/query identity.
  - **Expected Result:** Only verified principals and resolver-produced tenant IDs proceed; automated work is attributed to an explicitly verified service principal. Invalid or expired credentials return HTTP `401`; IdP, JWKS, or `PermissionsService` operational outages return HTTP `503`, never a swallowed anonymous `401`.
  - **Failure Behavior:** Missing, invalid, or unresolved identity fails closed with no anonymous fallback, run dispatch, or cross-tenant disclosure.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Mandatory `httpAuth` Identity Resolution & Zero Anonymous Fallbacks
- **Links:** REQ-014, REQ-017, REQ-240, ADR-001, ADR-021, RFC-201, CD-07, 3.6.PL-01, 3.6.PL-07, 3.6.PL-18, 3.6.PL-19, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Catalog membership metadata alone is not evidence of active standing or authorization.

### REQ-606: Per-Action Authorization and Monotonic Narrowing

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The control plane shall independently authorize profile use, profile inspection, draft editing, promotion, policy management, and model/capability invocation at each applicable entry point and action boundary.
- **Verification:**
  - **Scenario:** Exercise all six permission actions through UI, REST, schedule, webhook, worker entry, and delegated execution paths.
  - **Expected Result:** Authorization uses the verified `(tenantId, principalId)` and target resource; explicit deny, tenant boundary, kill switch, and required separation of duties take precedence; profile grants only narrow caller authority; live policy is re-evaluated at invocation and resume.
  - **Failure Behavior:** Any non-allow result, missing permission service, or stale policy denies with zero dispatch/side effects; UI hiding never serves as authorization.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy (`3.6.UR-05`, `SD-21`, `SD-13`, `ADR-008`, `RFC-201`, `RFC-400`)
- **Links:** REQ-014, REQ-015, REQ-016, REQ-105, REQ-409, ADR-007, ADR-008, ADR-021, RFC-201, RFC-400, CD-07, 3.6.PL-03, 3.6.PL-07, 3.6.PL-09.2, 3.6.UR-05, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** `profile:inspect_config` controls access to private configuration only; it is not an authorization substitute for executing a capability.

### REQ-607: Step-Up, Separation of Duties and Administrative Identity

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The control plane shall require action-bound, verifiable step-up assurance and separation-of-duties checks whenever deployment policy requires them for approval, promotion, or privileged administration.
- **Verification:**
  - **Scenario:** Attempt high-risk approval and policy mutation with fresh, stale, missing, unverifiable, and service-principal assurance evidence.
  - **Expected Result:** Verified assurance is bound to the approver and action; required non-self-approval enforces `approverPrincipalId !== requesterPrincipalId`; administrative duties remain separately authorized.
  - **Failure Behavior:** Missing/stale evidence fails closed and requires interactive reauthentication; service credentials do not satisfy human step-up; no bootstrap/admin exemption bypasses offboarding or audit.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Step-Up Authentication Assurance & Recency (Auth & Access Finding #5; `CD-07`, `3.6.PL-03`, `SD-13`, `OOS-20`)
- **Links:** REQ-015, REQ-017, ADR-007, ADR-015, ADR-021, RFC-201, RFC-400, 3.6.PL-03, 3.6.PL-09.2, 3.7.PL-07
- **Notes:** MFA enrollment, factors, and account recovery belong to the host Backstage/IdP; the plugin does not implement its own MFA system.

### REQ-608: Credential Consent, Callback Binding and Reauthorization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The control plane shall bind OAuth consent callbacks and mid-run reauthorization to the verified tenant, initiating principal, provider instance, and single-use state before issuing or refreshing an opaque credential reference.
- **Verification:**
  - **Scenario:** Complete valid consent; replay state; substitute caller/provider/instance; revoke a grant during a suspended run.
  - **Expected Result:** Valid callbacks update connection state and resume only the explicitly reauthorized run; connection status distinguishes connected, insufficient permission, expired, revoked, and reconnect-required.
  - **Failure Behavior:** Mismatch, replay, revoked consent, or broker failure is rejected; no raw token enters workflow history, browser payload, logs, or Temporal; no broader-credential fallback is permitted.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Connection Settings UI, OAuth Callback Binding & Recovery State Machine
- **Links:** REQ-217, REQ-218, REQ-414, REQ-416, ADR-015, ADR-021, RFC-201, 3.6.PL-07, 3.6.PL-20, 3.7.PL-12, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** `AWAITING_REAUTH` defaults to 7 days and may be configured from 1 hour to 30 days; permission freshness is 0 seconds for writes/destructive actions and defaults to 30 seconds for reads (configurable 0–60 seconds), with immediate revocation invalidation.

### REQ-609: Capability Preflight Disclosure

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The capability preflight surface shall report configuration, stored authorization, replica-observed transport/probe, and intended-operation readiness as independent axes.
- **Verification:**
  - **Scenario:** Query readiness for unbound, unauthorized, authorized-but-unprobed, unreachable, and fully ready connections on multiple replicas.
  - **Expected Result:** The response contains no secret/token values; transport includes `observedAt` and replica scope; `authorized` never implies `reachable`; operation readiness is advisory and rechecked by the gateway at invocation/resume.
  - **Failure Behavior:** Missing required capability blocks launch as `blocked_missing_required`; unavailable optional capabilities are disclosed as `degraded_optional`.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Backstage Frontend Capability Preflight Endpoint
- **Links:** REQ-103, REQ-104, REQ-406, REQ-410, ADR-007, ADR-015, RFC-201, RFC-400, 3.6.PL-07, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Capability status vocabularies are not collapsed into a single readiness boolean.

### 2.3 Durable streams, event protocol & error surfaces

### REQ-610: Canonical Typed SSE Parts and Redaction

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every public run stream shall emit versioned, schema-validated `AgentStreamPart` events through the mandatory redaction gate before serialization.
- **Verification:**
  - **Scenario:** Emit valid, invalid, unknown-version, secret-bearing, and transformer-modified parts on live and replay paths.
  - **Expected Result:** Valid parts use canonical SSE framing and `AgentStreamPart` variants; redaction precedes optional transformers; replay, errors, citations, snippets, and terminal events receive the same recipient/audience authorization and redaction.
  - **Failure Behavior:** Invalid/unknown parts fail closed; mid-stream failures emit typed `run.error` with stable error code and do not silently disappear.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Typed Discriminated-Union SSE Protocol (`AgentStreamPart` / `ChatResponsePart` Pattern)
- **Links:** REQ-007, REQ-008, REQ-318, ADR-008, ADR-010, ADR-017, RFC-004, RFC-006, 3.6.PL-02, 3.6.UR-01, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Raw Vercel AI SDK UI Message Stream Protocol and untyped raw text blobs are not public wire contracts.

### REQ-611: Durable Replay and Atomic Resynchronization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The stream endpoint shall provide monotonic durable replay and a race-free transition from `Last-Event-ID` replay to live delivery.
- **Verification:**
  - **Scenario:** Reconnect during concurrent event writes, after a terminal event, and with an expired cursor or worker-lost ephemeral deltas.
  - **Expected Result:** PostgreSQL `run_events` sequences are monotonic; stable event identity is `(runId, seq)`; expired cursors return HTTP `410` with `CURSOR_EXPIRED`/`run.resync` and an atomic `(snapshotSeq, snapshotState)` plus tail; ephemeral gaps are disclosed and uncommitted deltas are discarded by default.
  - **Failure Behavior:** No silent gap, duplicate terminal event, fabricated continuity, or snapshot without its anchored tail.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover
- **Links:** REQ-038, REQ-047, REQ-502, REQ-508, ADR-006, ADR-010, ADR-017, RFC-006, RFC-501, 3.6.PL-02, 3.6.UR-01, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Redis/in-process fan-out is ephemeral; PostgreSQL is the durable event authority.

### REQ-612: Bounded SSE Fan-Out and Recovery

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The SSE broker shall enforce bounded per-run and per-tenant subscriber concurrency, per-subscriber buffering, event size, and keepalive behavior.
- **Verification:**
  - **Scenario:** Exceed each configured bound, stall a subscriber, exceed the event payload limit, and disconnect Redis fan-out.
  - **Expected Result:** Excess subscriptions receive `STREAM_SUBSCRIBER_LIMIT` (429-class); oversized output is offloaded through `ArtifactSink`; ephemeral deltas are shed before durable approval/state/terminal events; a slow subscriber receives `STREAM_BACKPRESSURE_DISCONNECT` and can recover through durable replay; keepalives remain below ingress idle timeouts.
  - **Failure Behavior:** No unbounded queue, listener growth, blocked Temporal progress, or loss of durable events; Redis outage does not remove PostgreSQL replay.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`) — Reconciliations & Hardening Notes (Prototype vs. Target Standard)
- **Links:** REQ-038, REQ-047, REQ-538, ADR-006, ADR-010, RFC-006, RFC-200, 3.6.PL-02, 3.6.UR-01, [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** No accepted numeric values exist for subscriber caps, buffer depth, event size, replay retention, or keepalive; these remain `[TBD: threshold]` and must be configuration-backed and bounded.

### REQ-613: Approval Settlement Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The approval surface shall settle only one authenticated, currently authorized responder’s digest-bound decision through atomic compare-and-swap.
- **Verification:**
  - **Scenario:** Submit valid approval, modified arguments, stale/expired form, concurrent responders, and self-approval where prohibited.
  - **Expected Result:** Decision binds `(tenantId, runId, checkpointId, attempt, payloadDigest, approverPrincipalId)`; edited input is fully schema-validated and materialized as the settled payload; duplicate caller retries return their own receipt; competing/stale decisions receive deterministic `409` settled-state conflict; execution recomputes and checks the digest.
  - **Failure Behavior:** No stale, unauthorized, mismatched-digest, or duplicate decision signals Temporal; callback delivery timeout is reconciled before failure is reported.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Idempotent Approval Card Lifecycle & Expired-Link UX
- **Links:** REQ-015, REQ-408, ADR-007, ADR-021, RFC-201, RFC-400, 3.6.PL-03, 3.6.UR-02, 3.7.PL-07, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Multi-approver quorum chains remain Deferred (`DF-09`). External discussion, emoji, or notification-link possession is never approval authority.

### REQ-614: Clarification Lifecycle Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The clarification surface shall authenticate and authorize each answer, validate it against the server-owned schema, and settle the pending question atomically.
- **Verification:**
  - **Scenario:** Submit valid, malformed, unauthorized, duplicate, stale-tab, expired, and concurrently submitted answers.
  - **Expected Result:** A single compare-and-swap transition settles `pending` to `resolved`, `expired`, `cancelled`, or `superseded`; typed stream parts update all open cards; no duplicate Temporal signal is sent.
  - **Failure Behavior:** Stale or invalid submissions return a deterministic conflict/validation error with safe state; no answer silently writes persistent preference in V1.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Backstage UI Clarification Card & Authenticated Resume Endpoint
- **Links:** REQ-216, REQ-315, ADR-007, ADR-010, RFC-006, RFC-201, RFC-400, 3.6.PL-04, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** `ask_questions` is canonical; retired clarification names are not emitted.

### REQ-615: Canonical Error Mapping

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The REST/SSE boundary shall map canonical `PlatformError` codes and dispositions to stable HTTP responses and typed `run.error` events without exposing raw internals.
- **Verification:**
  - **Scenario:** Exercise validation, permission, retryable throttling, quota exhaustion, upstream failure, reauthentication, and session conflict errors.
  - **Expected Result:** `RATE_LIMITED` is retryable HTTP `429` and honors `Retry-After`/`retryAfterMs`; `QUOTA_EXCEEDED` and `FINOPS_BUDGET_EXCEEDED` halt immediately with their canonical non-retryable/budget dispositions; `SESSION_BUSY` is HTTP `409` and returned only after anti-IDOR verification.
  - **Failure Behavior:** No raw stack/credential/policy internals, English-string-dependent logic, or retryable/quota conflation; unknown codes render safe localized fallback text.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Normalized `ErrorCode` Mapping for Quota vs. Throttling Failures
- **Links:** REQ-001, REQ-002, REQ-003, REQ-004, REQ-220, ADR-009, ADR-010, RFC-002, RFC-005, RFC-006, RFC-201, RFC-400, 3.6.PL-02, 3.6.PL-13, 3.6.PL-14, 3.6.PL-19, 3.7.PL-01, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** The canonical error taxonomy is owned by 07; 06 owns HTTP/SSE projection and uses Backstage `DefaultFailureConverter` for unexpected failures. Currency and unknown-usage errors retain `FINOPS_CURRENCY_MISMATCH` and `FINOPS_UNKNOWN_USAGE_LIMIT`.

### 2.4 Operator, session & workflow surfaces

### REQ-616: Read-Only Run Inspector

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The run inspector shall render a read-only projection of the run-pinned workflow graph and authoritative execution evidence.
- **Verification:**
  - **Scenario:** Inspect completed, active, retried, branched, looped, suspended, migrated, incomplete-projection, and failed-but-handled runs, including initial-load success, failure, empty, not-found, and forbidden outcomes.
  - **Expected Result:** The view distinguishes `loading`, `error`, `empty`, `not_found`, and `forbidden`; a failed initial load never masquerades as an empty successful projection. It also distinguishes engine lifecycle, attempt history, skip reasons, routes actually taken, terminal outcome, pending approvals, business outcome, and interruption; preserves sanitized historical graph projection; correlates timeline and graph selection; provides textual/tabular access equivalent to the visual graph.
  - **Failure Behavior:** No false success, inferred edge, hidden failure, fabricated proof from model prose, editable graph, or executable code/secret in the projection.
  - **Method:** E2E Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Curated Model Controls, Scope Pinning & Honest Dispatch Provenance in Run Inspector (`3.6.PL-05`, `RFC-200`, `ADR-008`, `RFC-501`)
- **Links:** REQ-203, REQ-209, REQ-224, REQ-502, REQ-509, REQ-006, ADR-003, ADR-008, ADR-017, ADR-018, ADR-020, RFC-002, RFC-006, RFC-200, RFC-400, RFC-501, 3.6.PL-05, 3.6.PL-16, 3.6.UR-04, 3.6.UR-08, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Advanced comparison lanes, custom edge routing, and large-graph optimizations are Deferred (`DF-22`); React Flow is read-only and layout remains decoupled/open-source.

### REQ-617: Session History and Single-Run Concurrency

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The session surface shall list, inspect, reopen, search, and continue only caller-authorized sessions while enforcing one active run per session.
- **Verification:**
  - **Scenario:** Search punctuation and empty queries, open active and terminal sessions, submit two concurrent turns, and access a session across principals/tenants.
  - **Expected Result:** Queries are bounded and safely parsed; anti-IDOR applies before ranking/count/snippet generation; run-list keyset cursors are bound to `(tenantId, normalizedFilterHash, sortOrder, cursorVersion)` and a cursor used with another tenant or filter set is rejected with `cursor_scope_mismatch`, never silently re-scoped; `SESSION_BUSY` returns HTTP `409` with active run metadata only to the authorized caller; the UI preserves the draft and attaches through replay-to-live; follow-ups are server-stored, idempotent and CAS-editable/withdrawable.
  - **Failure Behavior:** Unauthorized results/snippets do not leak; an active run cannot be archived or duplicated; connection close does not stop background execution.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Governed Task Session APIs & Cross-Surface Re-Authorization (P7)
- **Links:** REQ-503, REQ-504, REQ-505, REQ-506, REQ-540, ADR-006, ADR-010, ADR-018, ADR-021, RFC-006, RFC-200, RFC-201, RFC-400, RFC-501, 3.6.PL-01, 3.6.PL-19, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Full-text search uses redacted text and bound query parameters; its maximum query length is `[TBD: threshold]`. Authorized cross-user audit search requires explicit permission and WORM audit evidence.

### REQ-618: Workflow Discovery and Explicit Handoff

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Workflow discovery shall return only lightweight, caller-permitted manifest data and require explicit, server-validated entity context for launch handoffs.
- **Verification:**
  - **Scenario:** Discover workflows with and without specialized definitions; request an entity-compatible workflow and submit an explicit entity handoff.
  - **Expected Result:** Results include active revision, schema, permitted tiers, capability readiness and worker availability, but never handlers, credentials or internal graph code; unavailable required dependencies block launch and optional degradation is disclosed; the default general assistant is available as fallback. It uses zero bundled external vendor drivers and permits only `effect: 'read'` capabilities.
  - **Failure Behavior:** Revoked, unauthorized or unavailable revisions fail closed at launch; the control plane never infers target entity from ambient UI state.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Workflow Discovery & Multi-Surface Workflow Selection (`3.6.UR-06` / `3.5.PL-06` / `3.6.PL-20`)
- **Links:** REQ-102, REQ-103, REQ-406, ADR-018, ADR-020, ADR-021, RFC-200, RFC-201, RFC-400, RFC-501, 3.5.PL-06, 3.6.PL-19, 3.6.PL-20, 3.6.UR-06, [CONTRACT-STUB: 01-workflow-authoring-sdk]
- **Notes:** The built-in `default-general-assistant` is strictly read-only, bundles zero external vendor capability drivers, uses authenticated Catalog/Search/URL-reader capabilities, redacts inputs/outputs, and meters usage. Operator configuration may toggle it.

### REQ-619: Schema-Driven Forms and Slash Prompts

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Launch, clarification, approval, and admitted slash-prompt forms shall be validated server-side against the pinned versioned schema and semantic rules before dispatch or settlement.
- **Verification:**
  - **Scenario:** Submit valid and invalid forms, unknown/prototype keys, hidden fields, invalid references, and a preview that is cancelled.
  - **Expected Result:** Browser/server validation agree; errors include stable domain codes and JSON-pointer paths; reference pickers and values are permission-filtered and re-authorized at submission; cancellation dispatches nothing.
  - **Failure Behavior:** Reject invalid or unauthorized values; schemas and UI presentation never function as authorization policy; no raw placeholders/sentinels reach execution.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Schema-Driven Launch & Composer Parameter Controls (P7, `3.6.PL-19`)
- **Links:** REQ-107, REQ-405, REQ-315, REQ-408, ADR-018, RFC-200, RFC-201, RFC-400, 3.1.PL-12, 3.6.PL-03, 3.6.PL-04, 3.6.PL-19, 3.6.UR-06.1, [CONTRACT-STUB: 01-workflow-authoring-sdk], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Custom semantic validation covers cross-field rules, `$ref`/composition, normalization and hidden/read-only invariants.

### REQ-620: Schedule Management Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The schedule surface shall manage authorized schedules bound to approved immutable revisions and expose their authoritative execution identity and occurrence history.
- **Verification:**
  - **Scenario:** Create, edit, pause, resume, trigger, and delete a schedule; inspect next runs and schedule history after visibility lag or authorization revocation.
  - **Expected Result:** UI previews the next 3–5 timestamps in the explicit IANA timezone; each header shows revision, execution principal, authorization and notification target; history distinguishes scheduled, queued, running, completed, failed and skipped, linking isolated background sessions/runs.
  - **Failure Behavior:** Invalid schema, denied principal, revoked authority, or Temporal visibility lag is explicit; revoked execution becomes `AUTH_REVOKED`/`POLICY_DENIED`, not a silent skip.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Schedule Management & Static Control-Plane Housekeeping Split
- **Links:** REQ-225, REQ-226, REQ-227, ADR-020, ADR-021, RFC-200, RFC-201, RFC-400, RFC-501, 3.2.PL-18, 3.6.PL-06, [CONTRACT-STUB: 01-workflow-authoring-sdk], [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** 06 owns REST/UI activation; 02 owns Temporal schedule semantics; 07 owns quotas and audit. Platform alert aggregation and quiet-hours workflows are OOS-18.

### 2.5 Trigger, callback & artifact surfaces

### REQ-621: Signed Webhook Admission and Deduplication

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The webhook ingress shall authenticate and bind each external delivery to an approved workflow revision and scoped service principal before admitting it for dispatch.
- **Verification:**
  - **Scenario:** Send valid, invalid-signature, stale-timestamp, duplicate, payload-conflict, unauthorized-principal, and out-of-order deliveries.
  - **Expected Result:** Verification uses constant-time signature comparison or configured OIDC validation, a maximum 5-minute timestamp-skew window, and PostgreSQL `deliveryId` deduplication; event admission is distinct from execution/outcome verification; ordering keys are scoped to entity; receipts and provenance are durable.
  - **Failure Behavior:** Invalid events are rejected without dispatch; conflicting reuse returns HTTP `409`; timeout-after-admission is reconciled and never represented as exactly-once delivery.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Notifications, Webhooks & External Callback Boundaries (`Administration Finding #7`; `3.6.PL-18`, `3.1.PL-09`, `3.4.PL-03`, `3.4.PL-07`, `SD-04`, `OOS-25`)
- **Links:** REQ-226, REQ-402, REQ-409, REQ-410, ADR-001, ADR-008, ADR-011, ADR-020, ADR-021, RFC-002, RFC-004, RFC-200, RFC-201, RFC-400, 3.6.PL-18, 3.6.UR-02, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Incoming payloads remain untrusted; commands, approvals, cancellations, and security events are never coalesced. General-purpose outbound webhook subscription/fan-out is OOS-25.

### REQ-622: External Callback-to-Run Binding

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** An external provider callback shall resolve its tenant, run, gate and correlation key exclusively from a verified server-side callback record before signaling Temporal.
- **Verification:**
  - **Scenario:** Exercise valid callback, invalid signature/origin, expired or consumed token, and caller-supplied run/tenant substitutions.
  - **Expected Result:** The callback record is atomically consumed once and delivery ID is deduplicated; typed operation outcome is reconciled before any retry.
  - **Failure Behavior:** Invalid, expired, replayed or mismatched callbacks do not signal Temporal and disclose no raw signing secret.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Dynamic Webhook Callback Ingress & Listening Pulse UI State
- **Links:** REQ-228, ADR-020, RFC-002, RFC-200, RFC-201, RFC-400, 3.6.PL-18, [CONTRACT-STUB: 02-durable-execution-engine]
- **Notes:** External callbacks do not authorize approval or other run-control mutations.

### REQ-623: Attachment Quarantine and Authorization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The attachment ingress shall stream only allowlisted, byte-validated files into quarantine under a finite pre-storage size bound and withhold usability until verification and redaction complete.
- **Verification:**
  - **Scenario:** Upload valid, oversized, MIME-spoofed, malformed, partially extracted, revoked, and unauthorized artifacts.
  - **Expected Result:** Enforce MIME allowlist, magic-byte validation and byte limits before storage; checksum and redaction complete before publishing `READY`; lifecycle is `uploading` → `scanning_and_extracting` → `ready`/`partial`/`failed`; every use, dequeue, preview and replay rechecks caller authorization and artifact digest.
  - **Failure Behavior:** Oversized streams abort without commit; partial extraction is disclosed and rejected when complete extraction is required; revoked references fail closed; no raw upload enters Temporal or is buffered unboundedly in API memory.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Streaming Attachment Quarantine Ingress
- **Links:** REQ-325, REQ-510, REQ-511, REQ-534, REQ-007, REQ-008, ADR-008, ADR-021, RFC-004, RFC-201, RFC-400, RFC-501, 3.5.PL-01, 3.6.PL-15, 3.6.PL-19, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** No accepted numeric upload limit is established; byte limit is `[TBD: threshold]`. Any future artifact preview host bridge remains Deferred under DF-27 and must bind tenant, principal, session, run, and artifact revision and must not treat clicks as approval.

### REQ-624: Safe Artifact Preview and Download

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The artifact surface shall render untrusted or active content through the declared, sanitized preview mode and enforce per-fetch authorization and download isolation.
- **Verification:**
  - **Scenario:** Preview and download Markdown, code, diffs, Mermaid, HTML, SVG, CSV, and artifacts with missing or untrusted metadata.
  - **Expected Result:** Preview uses producer-declared metadata, missing metadata falls back to escaped text, external images are blocked, HTML/SVG are escaped, Mermaid uses strict sanitization, and downloads use attachment disposition, MIME/size allowlists and sandbox CSP; CSV formula prefixes `=`, `+`, `-`, `@` are neutralized.
  - **Failure Behavior:** Never execute unreviewed content or permit cross-origin script execution; unauthorized artifact access returns no content.
  - **Method:** E2E Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`, `3.6.PL-05` / `3.6.PL-15`)
- **Links:** REQ-510, REQ-511, REQ-534, REQ-007, REQ-008, ADR-008, ADR-021, RFC-004, RFC-201, RFC-400, RFC-501, 3.6.PL-05, 3.6.PL-15, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Live executable sandboxes, chart/PNG export and interactive previews are Deferred (`DF-27`, `SD-16`).

### 2.6 Cost, memory, administration & operations

### REQ-625: Usage and Cost Read API

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The usage API shall return permission-scoped, ledger-derived cost and usage coverage at canonical logical-attempt grain.
- **Verification:**
  - **Scenario:** Query self/team/org scopes with known, partial, unknown, late, retried, failed, child-workflow and background usage.
  - **Expected Result:** Views distinguish `visibleBranchCost` and `totalRunCost`, report known/partial/unknown counts, preserve point-in-time owner/cost-center attribution, include late-arrival disclosures, and show `UNKNOWN` rather than zero; current-rate repricing is read-only simulation; small-cohort suppression defaults to at least 5 principals. `totalRunCost` includes each logical attempt across retries, nested loops, provider failover, parallel calls, child workflows, compensation, resumed runs and background work without resetting at `continueAsNew`.
  - **Failure Behavior:** Unauthorized scopes are denied; joins do not multiply attempts or double-count overlapping groups; missing usage/rates never imply zero.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Metering Population, Coverage States, Point-in-Time Attribution & Role-Tiered Views (`Administration Finding #1`; `3.6.PL-10`, `3.6.PL-09.1`, `3.7.PL-08`, `3.7.PL-09`; normative, no renumbering)
- **Links:** REQ-028, REQ-029, REQ-030, REQ-032, REQ-033, REQ-230, REQ-231, ADR-009, RFC-005, RFC-201, 3.6.PL-09.1, 3.6.PL-10, 3.6.UR-04, 3.7.PL-08, 3.7.PL-09, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Provider invoices, credits, infrastructure costs and FX conversion are not represented as platform-estimated cost; FX remains Deferred (`DF-14`). Analytics queries must use bounded pagination and avoid high-cardinality metric labels.

### REQ-626: Governed Policy, Kill Switch and Recovery

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Administrative policy changes shall advance a monotonic policy version and be audited before taking effect across control-plane replicas.
- **Verification:**
  - **Scenario:** Change policy while replicas are disconnected, stale, unable to refresh, or unable to write audit records; exercise an authorized rollback and break-glass action.
  - **Expected Result:** Protected actions re-fetch or fail closed on stale policy; reconnecting replicas reload authoritative policy/revocations; mutations persist immutable version snapshots and audit before/after state; break-glass is time-bounded, independently alerted, and reviewed.
  - **Failure Behavior:** Audit intake failure aborts mutation without state change; Redis outage falls back to PostgreSQL or `POLICY_UNAVAILABLE`/`POLICY_DISABLED_BY_ADMIN`; no unaudited bypass or permanent admin exemption.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Dynamic Enterprise Policy & Admin Kill-Switch Hooks
- **Links:** REQ-011, REQ-012, REQ-013, REQ-015, REQ-027, REQ-409, ADR-007, ADR-008, ADR-021, RFC-004, RFC-201, RFC-400, 3.6.PL-09.2, 3.6.PL-11, 3.6.PL-12, 3.7.PL-05, 3.7.PL-07, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Policy propagation skew has no accepted numeric bound and remains `[TBD: threshold]`; the configured bound must be explicit, and no lagging replica may execute newly forbidden actions.

### REQ-627: Fleet Health and Background-Job Operations

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The operator surface shall report fleet, queue, run and background-job health from authoritative Temporal and telemetry projections and expose authorized recovery actions.
- **Verification:**
  - **Scenario:** Inspect healthy, saturated, draining, unhealthy, partially unavailable, and failing workers and queues; request an authorized retry.
  - **Expected Result:** UI shows queue age/backlog, worker health, schedule/run status, safe diagnostics and trace links; retry records an audit event; readiness distinguishes local process/database/Temporal readiness from optional provider/collector degradation.
  - **Failure Behavior:** No direct worker probes or claims of health from unavailable data; provider/OTel outage does not trigger cascading restart or stale-authorization fallback.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Operator Fleet Health & Administrative Recovery Controls (P16)
- **Links:** REQ-026, REQ-032, REQ-232, REQ-233, ADR-003, ADR-020, RFC-200, RFC-201, 3.6.PL-09.1, 3.6.PL-16, 3.7.PL-03, 3.7.PL-11, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Drain default is 25 seconds within a 30-second pod termination grace; retention default is 35 days, with at least one poller per required draining queue. Worker health derives from Temporal APIs and worker OTel metrics.

### REQ-628: Memory Management Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Memory management actions shall be authenticated, owner/scope-authorized, revision-aware and visibly distinguish pending from confirmed persistence or erasure.
- **Verification:**
  - **Scenario:** List, create, edit, flag, and delete memory while backend persistence or erasure is delayed, fails, races with a newer edit, or is subject to a legal hold.
  - **Expected Result:** Reads reflect current redaction/classification; edits use expected-revision CAS; deletion immediately excludes memory from prompts and records audit before asynchronous erasure; UI shows pending/deleted/held/error states and marks completion only after verified deletion.
  - **Failure Behavior:** No unauthorized scope access, stale overwrite, false “saved/complete,” or resurrection by stale extraction/retry; feedback never grants shared-memory mutation authority.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §“Manage My Memory” Backstage UI & Control Plane API
- **Links:** REQ-516, REQ-520, REQ-521, REQ-522, REQ-534, ADR-006, ADR-008, ADR-021, RFC-004, RFC-201, RFC-400, RFC-501, 3.6.PL-08, [CONTRACT-STUB: 05-context-memory-and-rag], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Scope permissions (`read`, `create`, `update`, `delete`, `opt_out`, `admin`) are independent. Quotas apply atomically across every write path; displayed prompt occupancy and storage quota are separate measures.

### REQ-629: Run-Linked Operator Feedback

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The feedback API shall bind each authenticated feedback record to the immutable run and revision provenance without changing run state or promoting a revision.
- **Verification:**
  - **Scenario:** Submit, retry, and inspect feedback for a run under authorized and unauthorized principals.
  - **Expected Result:** Feedback is linked to `(tenantId, principalId, runId, revisionId/skillBundleVersion)` and audit/Score provenance; duplicate submissions are handled idempotently.
  - **Failure Behavior:** Feedback cannot approve/cancel/resume a run, activate a revision, trigger automated rollout, or authorize model fine-tuning.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Per-Turn Developer Feedback Endpoint & PR Outcome Webhook Ingestion
- **Links:** REQ-042, ADR-013, ADR-021, RFC-201, RFC-400, 3.6.UR-05, 3.7.PL-16, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Automated canary traffic splitting remains Deferred (`DF-26`); expert review queues remain Deferred (`DF-17`).

### REQ-630: Goal Revision Approval and Reconciliation Timeline

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The goal-review surface shall display and approve only immutable, digest-bound `GoalRevision` contracts with auditable provenance and iteration evidence.
- **Verification:**
  - **Scenario:** Review and approve a goal revision, change a material predicate/scope/budget field, and inspect a run that converges, stalls, exceeds budget, errors, or is cancelled.
  - **Expected Result:** Approval stores `approvedBy`, `approvedAt`, `approvalPolicy`, and matching `contractDigest`; material changes require a new revision and approval; timeline shows predicate vectors, repair attempts, candidate/evidence references, usage including `UNKNOWN`, and terminal stop reason.
  - **Failure Behavior:** Admission fails closed for absent/mismatched approval; `converged` means only declared checks passed for the observed candidate, never landed/accepted/deployed work; stuck/escalation transition generates an auditable notification.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Goal Revision Approval Provenance & Mid-Run Change Governance (P0)
- **Links:** REQ-050, REQ-235, REQ-236, REQ-237, ADR-001, ADR-006, ADR-007, ADR-008, ADR-009, ADR-012, ADR-021, RFC-005, RFC-007, RFC-201, RFC-400, RFC-501, 3.6.UR-08, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Automated approval of revisions and parallel repairs are Deferred (`DF-16`, `DF-15`); the UI does not claim outcome verification from agent self-report.

### 2.7 User-facing context, voice, notifications & platform integration

### REQ-631: Model and Workflow Selection Provenance

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The model/workflow selector shall expose only server-filtered choices and record the resolved execution provenance for each run and response.
- **Verification:**
  - **Scenario:** Choose, switch, revoke, or remove a model/workflow before launch, mid-run, and in follow-up; include incompatible modality/history.
  - **Expected Result:** Choices intersect manifest policy, registry availability, caller authority, data class and budget; policy-locked choice is explicit; mid-run switch applies only at the next model Activity; completed steps remain pinned; omissions/compaction and resolved provider/model/tier/effective parameters are disclosed.
  - **Failure Behavior:** Disallowed/revoked choice fails closed; no silent substitution, credential disclosure, or claim that a selected but unsupported option was applied.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Policy-Constrained `/model` Autocomplete, Composer Selector & Mid-Run / Follow-Up Switching (`3.6.UR-06` / `3.6.UR-07`)
- **Links:** REQ-100, REQ-101, REQ-301, REQ-303, REQ-304, ADR-008, ADR-018, ADR-021, RFC-002, RFC-005, RFC-200, RFC-201, RFC-400, RFC-501, 3.3.UR-04.2, 3.6.PL-11, 3.6.UR-06, 3.6.UR-07, [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** Selectors provide option IDs, not raw provider configuration. Provider adapters use the same policy/redaction/budget/audit pipeline.

### REQ-632: Source and Citation Provenance

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The run and session surfaces shall present source provenance from durable server records without inferring retrieval, prompt inclusion, citation, or verification from client text.
- **Verification:**
  - **Scenario:** Inspect candidates that were retrieved, excluded, included, cited, verified, revoked, partial, or over context budget.
  - **Expected Result:** UI distinguishes `availableSources`, `selectedSources`, `retrievedSources`, `promptIncludedSources`, omission reason and staged provenance; citations resolve only to authorized/included source IDs; partial extraction and budget/policy exclusions are explicitly labelled.
  - **Failure Behavior:** Revoked content is suppressed on subsequent access/replay; no silent truncation is represented as full inclusion; prompt inclusion is not presented as causal model reliance.
  - **Method:** E2E Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Four-State Source Provenance Visibility (`3.6.PL-05` / `3.6.PL-19`)
- **Links:** REQ-306, REQ-318, REQ-533, ADR-008, ADR-010, RFC-004, RFC-006, RFC-201, RFC-400, RFC-501, 3.6.PL-02, 3.6.PL-05, 3.6.PL-19, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Stage labels are `candidate_retrieved`, `excluded_with_reason`, `included_in_prompt`, `cited_in_response`, `citation_verified`, and `outcome_verified`.

### REQ-633: Mention Resolution and Follow-Up Suggestions

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Entity/run mentions and follow-up suggestions shall resolve through the authenticated control plane and become ordinary policy-governed user turns.
- **Verification:**
  - **Scenario:** Select an authorized or restricted entity/run and click a suggested next action with sufficient or exhausted budget.
  - **Expected Result:** `@`/`#run:` pickers are principal-filtered and references re-authorized at submission; suggestions are redacted typed stream parts, omitted when budget is exhausted, and dispatch as normal user turns.
  - **Failure Behavior:** Restricted references fail without probing/disclosure; suggestion chips carry no pre-authorized token or execution privilege.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Backstage Mention Autocomplete & RBAC-Checked Reference Expansion
- **Links:** REQ-328, REQ-329, ADR-008, ADR-010, ADR-021, RFC-002, RFC-004, RFC-006, RFC-201, RFC-400, RFC-500, 3.6.PL-11, 3.6.UR-06, [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** Global ambient UI context collection is OOS-16; entity-page launch passes explicit `{ agentId, input: { entityRef } }`.

### REQ-634: Voice Control-Plane Interface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The control plane shall expose the voice-session handshake and authenticated, redacted steer/abort controls without receiving raw audio in core or Temporal workflow payloads.
- **Verification:**
  - **Scenario:** Negotiate voice capabilities, open a session, issue authorized steer/abort, and attempt unsupported modality or invalid session access.
  - **Expected Result:** Session is bound to verified caller/run and returns only scoped session metadata; barge-in control uses redacted signals; UI progressively disables unsupported features.
  - **Failure Behavior:** Invalid session or unauthorized control is denied; no raw audio crosses core/Temporal; unsupported adapters are not represented as available.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Voice Ingress & Turn-Detection Architecture (Backstage Frontend to Control Plane)
- **Links:** REQ-238, REQ-326, ADR-016, RFC-008, RFC-201, RFC-400, 3.6.UR-03, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 03-agent-reasoning-runtime]
- **Notes:** Concrete voice adapters are Deferred (`DF-20`, `DF-21`).

### REQ-635: Notification and Shared-Channel Governance

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Notification, shared-channel and callback surfaces shall preserve per-turn verified speaker identity, recipient authorization, and explicit separation between notification and state-changing action.
- **Verification:**
  - **Scenario:** Deliver personal/group notifications, open a deep link, invoke an approval card, send shared-channel chatter, and attempt stale/duplicate callback action.
  - **Expected Result:** Tenant-fenced targets and read-only deep links reauthorize on every open/tick; source read, invocation, destination write and audience-equivalence checks apply at publication; approval callbacks bind expected revision and settle atomically; assigned approvals are not suppressed by mute/quiet-hours.
  - **Failure Behavior:** Unstructured replies/reactions or link possession never approve/steer/cancel/resume; restricted preview content is stripped and callback failure is non-leaking.
  - **Method:** Contract Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Shared-Channel Control-Plane Surface (`3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`) (normative)
- **Links:** REQ-012, REQ-402, REQ-409, REQ-503, ADR-007, ADR-008, ADR-011, ADR-021, RFC-004, RFC-201, RFC-400, RFC-501, 3.6.PL-03, 3.6.PL-18, 3.6.PL-19, 3.6.UR-02, [CONTRACT-STUB: 04-tool-and-capability-registry], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Approval authority remains the platform API and current authorization, not channel identity or message reactions.

### REQ-636: Manual Context Compaction Surface

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The manual compaction endpoint shall create a schema-validated summary checkpoint only for an idle session through an atomic compare-and-swap boundary.
- **Verification:**
  - **Scenario:** Compact idle and active sessions; append events during summarization; return empty, invalid, failed, aborted, and valid summaries.
  - **Expected Result:** Successful summary binds `(sessionId, coveredThroughEventSeq, expectedCompactionRevision)` and preserves later events and configured verbatim tail; original transcript remains accessible; all attempts are metered.
  - **Failure Behavior:** Failure or empty output leaves prior context unchanged and is reported; partial/aborted summaries never advance the boundary.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Manual Context Compaction Endpoint (P15)
- **Links:** REQ-204, REQ-507, REQ-508, ADR-006, ADR-009, RFC-005, RFC-501, 3.6.PL-19, [CONTRACT-STUB: 03-agent-reasoning-runtime], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** UI distinguishes active prompt occupancy from cumulative token/cost spend; `retainRecent` is configurable without an accepted numeric default.

### REQ-637: Accessibility and Localization

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every Backstage control-plane surface shall meet WCAG 2.2 AA interaction requirements and render localized, BiDi-safe presentation without changing authorization or execution semantics.
- **Verification:**
  - **Scenario:** Navigate core journeys by keyboard/screen reader at zoom and contrast settings; load missing translations and RTL locales; receive live run updates.
  - **Expected Result:** Semantic landmarks, labels, focus handling, accessible forms, throttled meaningful live announcements, textual/tabular inspector equivalent, reduced-motion support and 200%–400% reflow are present; localization falls back to safe English text and isolates embedded LTR identifiers.
  - **Failure Behavior:** No raw translation key paths, focus theft, token-by-token live flooding, or localized changes to IDs, policy, content, schedules, audit, or currency.
  - **Method:** E2E Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Cross-Cutting UI Accessibility & Interaction Standards (`WCAG 2.2 AA`, `3.7.UR-01`, `3.6.PL-02/03/05`)
- **Links:** REQ-005, REQ-006, ADR-010, RFC-006, 3.6.PL-02, 3.6.PL-03, 3.6.PL-05, 3.7.UR-01, 3.7.PL-01, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** RTL/BiDi handling and translation resources are presentation concerns only.

### 2.8 Error, configuration and source ownership boundaries

### REQ-638: Strict Configuration and Startup Readiness

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The control plane shall validate its declared configuration and required identity, permission, database, Temporal and TLS dependencies before serving protected requests.
- **Verification:**
  - **Scenario:** Boot with valid, missing, invalid, unknown-key, incompatible, and unavailable required configuration/dependencies.
  - **Expected Result:** Strict schema validation blocks invalid production boot; readiness reports local process/database/Temporal capability independently of optional provider/OTel status; static secrets resolve through `rootConfig`; Redis usage is required only where selected.
  - **Failure Behavior:** No implicit defaults that weaken policy, no business-logic `process.env` credential reads, and no TLS downgrade; client and worker share the same TLS validator.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Strict `config.d.ts` Schema & Boot-Blocking Initialization Probes
- **Links:** REQ-011, REQ-046, REQ-048, ADR-015, ADR-018, ADR-020, RFC-200, RFC-201, 3.6.PL-11, 3.7.PL-11, CD-14, [CONTRACT-STUB: 02-durable-execution-engine], [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** Deployment auth contract explicitly identifies auth providers/resolver, authoritative directory, permission owner, downstream grant mechanism, and revocation path.

### REQ-639: Storage and Extension Registration Boundaries

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Backstage startup shall collect and validate data-only workflow/store registrations before freezing the runtime catalog and exposing routes.
- **Verification:**
  - **Scenario:** Register valid manifests and duplicate, malformed, incompatible, or conflicting store contracts.
  - **Expected Result:** Catalog/revision metadata is frozen before routes; duplicate store registration or invalid manifest fails boot; Backstage receives no handler code and the control plane remains free of storage implementation ownership.
  - **Failure Behavior:** Startup fails explicitly without partially accepting registrations or silently selecting a conflicting store.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow
- **Links:** REQ-200, REQ-401, REQ-421, ADR-018, ADR-020, RFC-001, RFC-200, RFC-501, 3.1.PL-05, 3.1.PL-06, 3.6.PL-11, 3.6.PL-12, [CONTRACT-STUB: 01-workflow-authoring-sdk], [CONTRACT-STUB: 05-context-memory-and-rag]
- **Notes:** Contract names, not package layout, define ownership; startup fails explicitly on invalid registration.

### REQ-640: Platform Configuration and Credential Resolution

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Backstage configuration and credential resolution shall use `rootConfig` for static bootstrap values and the Token Broker for dynamic user/delegated grants.
- **Verification:**
  - **Scenario:** Resolve static provider/database settings and user-delegated connection credentials through their respective interfaces.
  - **Expected Result:** No raw credential is exposed to UI or Temporal; Backstage database remains on its host database service; control plane passes opaque references only.
  - **Failure Behavior:** Missing/invalid credential configuration fails explicitly; no fallback to experimental Connections API, direct environment access, or shared identity.
  - **Method:** Inspection
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Backstage `rootConfig` Secret Resolution & Router Factory DI Wiring
- **Links:** REQ-018, REQ-416, ADR-001, ADR-015, RFC-201, CD-03, CD-14, 3.6.PL-07, 3.6.PL-11, 3.7.PL-12, [CONTRACT-STUB: 04-tool-and-capability-registry]
- **Notes:** Adoption of Backstage Connections remains Deferred (`DF-06`).

### REQ-641: Transport and Identity Boundary

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The ingress boundary shall strip untrusted identity and forwarding headers and trust them only from explicitly configured proxies.
- **Verification:**
  - **Scenario:** Send forged `X-Forwarded-*` and identity headers directly and through trusted proxy configuration.
  - **Expected Result:** Only configured proxy-derived context reaches the verified identity resolver; `/readyz` excludes optional model-provider and telemetry health.
  - **Failure Behavior:** Untrusted headers never affect principal, tenant, audit or authorization; unavailable optional dependencies do not trigger restart loops.
  - **Method:** Integration Test
- **Source:** `docs/discovery/06-backstage-control-plane.md` — §Ingress Principal Extraction & Internal Identity Resolution Endpoint
- **Links:** REQ-014, REQ-017, ADR-001, ADR-021, RFC-201, 3.6.PL-01, 3.6.PL-18, 3.7.PL-11, [CONTRACT-STUB: 07-nfrs-security-observability]
- **Notes:** OTel, logs, or best-effort stream events are not substitutes for durable audit records.

### REQ-642: Self-Service Connected Accounts Listing, OAuth Initiation, and Disconnect

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The Backstage control plane (`platform-backend` and `plugins/platform`) shall expose user-scoped routes and UI actions to list non-secret connected account metadata, initiate OAuth consent flows, and disconnect owned connections while denying cross-principal requests and surfacing partial offboarding state.
- **Verification:**
  - **Scenario:** Authenticate multiple principals, list their connections, initiate OAuth, and attempt owned and cross-principal list, initiate, and disconnect operations with successful, failed, or unverified revocation and purge dependencies.
  - **Expected Result:** Each principal receives only non-secret metadata for owned connections, can initiate consent, and receives full completion only after verified upstream revocation and local purge; otherwise the UI shows `revocation_pending` or `offboarding_incomplete`.
  - **Failure Behavior:** Cross-principal requests are denied without metadata disclosure; revocation or credential-purge failures prevent full completion and return explicit partial state without a false-disconnected status.
  - **Method:** E2E Test
- **Source:** `docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md` — §1. Four-Step Handshake in `kms-envelope-custody` Mode
- **Links:** REQ-400, REQ-417, REQ-437, REQ-054, ADR-021, ADR-026, ADR-027
- **Notes:** External-broker deployments shall expose equivalent user-scoped actions while deferring provider-specific consent and revocation behavior to the configured external broker.

### 2.9 Capability Map Traceability and Thresholds

| RELEASE-SCOPE capability | Covering requirement(s) |
| :--- | :--- |
| 3.6.PL-01 | REQ-600–REQ-602 |
| 3.6.PL-02 | REQ-610–REQ-612 |
| 3.6.PL-03 | REQ-607, REQ-613 |
| 3.6.PL-04 | REQ-614 |
| 3.6.PL-05 | REQ-604, REQ-616, REQ-624 |
| 3.6.PL-06 | REQ-620 |
| 3.6.PL-07 | REQ-608–REQ-609 |
| 3.6.PL-08 | REQ-628 |
| 3.6.PL-09.1 | REQ-625, REQ-627 |
| 3.6.PL-09.2 | REQ-607, REQ-626 |
| 3.6.PL-10 | REQ-625 |
| 3.6.PL-11 | REQ-604, REQ-631, REQ-638 |
| 3.6.PL-12 | REQ-626, REQ-639 |
| 3.6.PL-13 | REQ-615 |
| 3.6.PL-14 | REQ-615 |
| 3.6.PL-15 | REQ-623–REQ-624 |
| 3.6.PL-16 | REQ-616, REQ-627 |
| 3.6.PL-17 | Explicitly Deferred (DF-07) |
| 3.6.PL-18 | REQ-621–REQ-622 |
| 3.6.PL-19 | REQ-601, REQ-617, REQ-619, REQ-623, REQ-636 |
| 3.6.PL-20 | REQ-608, REQ-618 |
| 3.6.UR-01 | REQ-610–REQ-612 |
| 3.6.UR-02 | REQ-621, REQ-635 |
| 3.6.UR-03 | REQ-634 |
| 3.6.UR-04 | REQ-616, REQ-625 |
| 3.6.UR-05 | REQ-603, REQ-629 |
| 3.6.UR-06 | REQ-618, REQ-631, REQ-633 |
| 3.6.UR-07 | REQ-631 |
| 3.6.UR-08 | REQ-630 |

- Operator-configured thresholds with no accepted numeric value remain `[TBD: threshold]`: SSE subscriber limits, per-subscriber buffer/event size, replay retention window, keepalive cadence, policy propagation skew, attachment byte limit, and maximum session/run search query length. RFC-006 specifies expired-cursor recovery but no numeric replay-retention window; it marks keepalive cadence TBD and gives 15–30 seconds only as a suggestion. Standing/RBAC cache freshness is already specified in REQ-608 (0 seconds for write/destructive actions; 30-second default for reads, configurable 0–60 seconds) and is not TBD. All unresolved limits still require bounded/fail-closed behavior; discovery-only suggestions do not become normative thresholds.
- Launch requirements are `Scope Basis: Proposed` unless directly traced to the Confirmed Directions listed in RELEASE-SCOPE §3.6.
- The single accepted control-plane topology is a Backstage Temporal client plus dedicated out-of-process workers; `agentWorkflowExtensionPointRef`, embedded workers, bundled SQLite Temporal, and `.addInterceptor()` are superseded and are not minted as Launch requirements.

### 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `01-workflow-authoring-sdk` | Immutable `DefinitionManifest`, revision identity, input schemas and admitted slash-prompt metadata used for discovery and launch. | REQ-601, REQ-603, REQ-618, REQ-619, REQ-620, REQ-639 | Resolved → REQ-102, REQ-103, REQ-107 |
| `02-durable-execution-engine` | Temporal-only workflow start/control, deterministic dispatch reconciliation, schedule lifecycle/occurrences and worker topology. | REQ-600, REQ-601, REQ-602, REQ-616, REQ-620, REQ-621, REQ-622, REQ-627, REQ-630, REQ-634, REQ-638 | Resolved → REQ-200, REQ-203, REQ-214, REQ-225 |
| `03-agent-reasoning-runtime` | Typed stream production, model selection/provenance, clarification/voice input and compaction boundaries. | REQ-610, REQ-614, REQ-623, REQ-631, REQ-632, REQ-634, REQ-636 | Resolved → REQ-315, REQ-318, REQ-326 |
| `04-tool-and-capability-registry` | Live capability authorization/preflight, approval decision execution, connector authority and governed egress. | REQ-601, REQ-602, REQ-606, REQ-608, REQ-609, REQ-613, REQ-619, REQ-624, REQ-635 | Resolved → REQ-406, REQ-408, REQ-409, REQ-410 |
| `05-context-memory-and-rag` | Durable sessions/runs/events/artifacts, memory writes/erasure and store-derived provenance. | REQ-611, REQ-612, REQ-616, REQ-617, REQ-623, REQ-624, REQ-628, REQ-630, REQ-632, REQ-636, REQ-639 | Resolved → REQ-503, REQ-510, REQ-516, REQ-522, REQ-533 |
| `07-nfrs-security-observability` | Canonical identity, redaction, audit, error, FinOps, policy and accessibility controls. | REQ-604–REQ-607, REQ-610, REQ-615, REQ-625–REQ-627, REQ-637–REQ-641 | Resolved → REQ-001, REQ-008, REQ-012, REQ-014, REQ-028, REQ-046 |

### 4. Source Coverage Table

Disposition rationale: a source heading is mapped to the requirement(s) that preserve its accepted Launch contract; any rejected mechanism is explicitly superseded; Deferred/OOS items are not promoted to Launch. Heading text is reproduced exactly as authored in `PRIMARY`.

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Discovery: 06 - Backstage Control Plane & Surface Layer | L1 | Non-Normative Note | — | Document title identifies the source subsystem; it does not state a normative contract. |
| 2 | §Two Distinct Configuration Mechanisms, Run-Lifecycle Re-Evaluation & Effective-Configuration View (`3.3.PL-02`, `3.3.PL-03`, `ADR-008`, `RFC-005`, `RFC-400`, `RFC-501`) | L23 | REQ | REQ-604 | Effective policy view and non-overridable bounds. |
| 3 | §Curated Model Controls, Scope Pinning & Honest Dispatch Provenance in Run Inspector (`3.6.PL-05`, `RFC-200`, `ADR-008`, `RFC-501`) | L42 | REQ | REQ-616, REQ-631 | Pinned execution and honest resolved model provenance. |
| 4 | §Auxiliary Egress, Failover & Reopened-Context Isolation Surfacing (normative, `3.6.PL-05`, `3.1.PL-06`, `3.3.PL-02`, `ADR-008`, `3.3.PL-05`, `RFC-201`, `RFC-501`) | L60 | ADR | ADR-008, RFC-201, RFC-501 | Egress, failover, and context isolation are owned by runtime/capability contracts; inspector displays their resolved provenance. |
| 5 | §Revision Promotion/Rollback — Pre-Activation Validation, Optimistic Concurrency & Non-Rewind Semantics (`3.6.UR-05`, `SD-21`, `RFC-200`, `RFC-201`, `RFC-002`, `RFC-501`) | L67 | REQ | REQ-603, REQ-629 | Immutable revision changes and feedback are explicit surfaces. |
| 6 | §Catalog & Inspector History Separation — Configuration History vs. Run Audit Evidence (`3.1.PL-05`, `RFC-200`, `RFC-501`) | L80 | REQ | REQ-603, REQ-616 | Catalog revision history remains separate from run evidence. |
| 7 | §Working Draft Editor & Proposal Surfacing (Backstage UI, `3.6.PL-05`) | L93 | Non-Normative Note | — | The concept does not define an accepted Launch capability; PL-05 is a read-only inspector, not an editor. |
| 8 | §Observability Plugin Surface & Usage Read API | L103 | REQ | REQ-625, REQ-627 | Usage reads and telemetry links are retained; canonical telemetry is owned by 07. |
| 9 | §Metering Population, Coverage States, Point-in-Time Attribution & Role-Tiered Views (`Administration Finding #1`; `3.6.PL-10`, `3.6.PL-09.1`, `3.7.PL-08`, `3.7.PL-09`; normative, no renumbering) | L109 | REQ | REQ-625 | Scope- and permission-aware ledger views preserve unknown coverage and attribution. |
| 10 | §Analytics Grain, Duration & Saved-View Guardrails (`3.6.PL-10`, `DF-22`; `Roadmap Finding #4`, normative, no renumbering) | L119 | REQ | REQ-625 | Canonical grain, bounded queries and no duplicated cost; advanced widgets remain deferred. |
| 11 | §Backstage Configuration Surface for Redaction (`ai.redaction.*`) | L129 | ADR | ADR-008, RFC-004 | Redaction policy is centrally owned by 07; UI does not weaken mandatory redaction. |
| 12 | §Capability Category Extensibility (The Module Contract Pattern) | L136 | ADR | ADR-011, RFC-400 | Driver registration and execution governance belong to capability/plugin contracts. |
| 13 | §Inert Drafts, Isolated Validation & Digest-Bound Admission in the Control Plane (`3.1.PL-11`, `SD-18`, `SD-11`, `CD-14`) | L151 | ADR | ADR-018, RFC-200 | The control plane exposes validation/admission; authored manifest semantics are owned by 01. |
| 14 | §Skill Bundle Visibility in Backstage (normative, Extensibility Finding #8; `SD-18`, `3.1.PL-11`; no new ADR/RFC, no renumbering; launch scope unchanged) | L159 | ADR | ADR-018, RFC-200 | Registry discovery is permission-filtered; skill authoring and integrity are owned elsewhere. |
| 15 | §Operator Config Overrides for Agent Provider Policies | L167 | REQ | REQ-604, REQ-631 | Preferences cannot override mandatory model/provider policy. |
| 16 | §Backstage App-Config Surface for Model Pricing | L172 | REQ | REQ-625 | Pricing reads use canonical ledger and immutable rate-card snapshots. |
| 17 | §Non-Blocking Webhook/API Gateway & Duplicate Ingestion Guard | L177 | REQ | REQ-621 | Signed ingress, delivery deduplication and dispatch separation. |
| 18 | §Transparent Execution Streaming & Approval APIs | L183 | REQ | REQ-610, REQ-613 | Typed stream and authorized approval projection. |
| 19 | §Backstage Governance, Approval UI & Catalog Resolution | L189 | REQ | REQ-606, REQ-613 | Permission and approval actions remain server-enforced. |
| 20 | §HTTP Boundary Error Mapping (`@backstage/errors`) | L201 | REQ | REQ-615 | Canonical error codes map to HTTP/API semantics. |
| 21 | §Backstage Error Middleware Integrity (`MiddlewareFactory`) | L212 | REQ | REQ-615 | No middleware swallow or success-shaped error response. |
| 22 | §SSE Asynchronous Error Propagation (`AgentEvent` v2) | L218 | Superseded by ADR-010 | — | `AgentEvent` v2 is superseded by canonical `AgentStreamPart`/RFC-006. |
| 23 | §Backstage Frontend `ErrorApi` Discipline & Stream Drop Handling | L226 | REQ | REQ-615 | Stream drops use regional status and reconnect, not fatal global error toasts. |
| 24 | §SSE Reconnection (`Last-Event-ID`) & Live-Tail Handover | L232 | REQ | REQ-611, REQ-612 | Durable replay, atomic resync, bounded fan-out. |
| 25 | §Mandatory `httpAuth` Identity Resolution & Zero Anonymous Fallbacks | L242 | REQ | REQ-605, ADR-001 | Rejected alternative superseded by ADR-001. Non-empty server-resolved `tenantId` replaces `tenant_id IS NULL`; anonymous and client-derived identity patterns are rejected. |
| 26 | §Backstage `PermissionsService` Integration & Separation of Duties | L249 | REQ | REQ-606, REQ-607 | Authorization and separation of duties are checked at the action boundary. |
| 27 | §Five-Layer Auth Separation & Host Identity Reuse (`CD-07`, `RFC-201`; Auth & Access Finding #1) | L258 | REQ | REQ-605, REQ-606, REQ-607 | Identity, provisioning, authorization, downstream authority and assurance remain distinct. |
| 28 | §Deployment Auth Contract & Fail-Closed Policy Guard (`CD-07`, `RFC-201`; Auth & Access Finding #1) | L268 | REQ | REQ-605, REQ-606, REQ-638 | Explicit deployment contract and fail-closed boot/request behavior. |
| 29 | §Step-Up Authentication Assurance & Recency (Auth & Access Finding #5; `CD-07`, `3.6.PL-03`, `SD-13`, `OOS-20`) | L278 | REQ | REQ-607 | Host IdP supplies evidence; protected operations fail closed when required evidence is absent. |
| 30 | §Granular Profile Permissions, Monotonic Narrowing & Prompt Secrecy (`3.6.UR-05`, `SD-21`, `SD-13`, `ADR-008`, `RFC-201`, `RFC-400`) | L288 | REQ | REQ-606, REQ-607 | Distinct permissions, deny precedence and non-escalation. |
| 31 | §PostgreSQL Migration Serialization & Expand/Migrate/Contract (Deploy Anywhere Finding #6; `CD-14`, `CD-15`, `ADR-018`) | L313 | ADR | ADR-018, RFC-501 | Schema migration mechanism and storage contract are owned by persistence subsystem. |
| 32 | §Directory Sync Freshness, Outage Semantics & Deprovisioning Lifecycle (Auth & Access Finding #4; `CD-07`, `BD-05`, `ADR-015`, `3.2.PL-18`, `3.5.PL-08`, `3.5.PL-09`, `3.5.PL-11`, `OOS-19`) | L317 | ADR | ADR-015, RFC-201 | Host identity/directory owns provisioning; control plane consumes verified current standing. |
| 33 | §Service Principals, External Caller Credentials & Revocation Windows (`Auth & Access Finding #6`; `CD-07`, `3.2.PL-18`, `3.4.PL-08`, `ADR-015`, `OOS-21`) | L333 | REQ | REQ-605, REQ-608 | Explicit service principal and credential revocation; no anonymous/shared default. |
| 34 | §Modern Backstage `PermissionsService` DI & Decision Parsing | L346 | REQ | REQ-606 | Permission service result is parsed as deny unless explicitly allowed. |
| 35 | §SSE Stream Authorization & Anti-IDOR Control (`streamRunEvents`) | L354 | REQ | REQ-610, REQ-611 | Authorization precedes subscription, replay and emission. |
| 36 | §Per-Action Session/Stream Authorization, Bounded SSE Re-Checks & Shared Provenance (`Auth & Access Finding #8`; `3.6.PL-02`, `3.6.PL-15`, `3.6.PL-19`, `DF-31`) | L363 | REQ | REQ-606, REQ-610, REQ-617 | Recheck access per action and stream; DF-31 not elevated to Launch scope. |
| 37 | §Backstage `LoggerService` Structured Metadata Usage | L375 | ADR | ADR-003 | Structured logging belongs to cross-cutting 07. |
| 38 | §No Custom APM/Tracing Extension Points | L380 | Superseded by ADR-003 | — | OTel is canonical; no custom tracing extension point is required. |
| 39 | §Strict `config.d.ts` Schema & Boot-Blocking Initialization Probes | L385 | REQ | REQ-638 | Strict declared configuration and fail-fast required-dependency checks. |
| 40 | §Backstage App-Config Surface for Data Retention | L400 | ADR | ADR-006, RFC-501 | Durable retention semantics are owned by store/execution contracts. |
| 41 | §Pluggable `AuditLogSink` Extension Point & Identity Binding | L405 | ADR | ADR-008, RFC-004 | Audit schema, custody and integrity are owned by 07. |
| 42 | §v1 Operational Gaps: Run Lifecycle Control & Dispatcher APIs | L411 | REQ | REQ-601, REQ-602 | Resolved through authenticated dispatch and control contracts. |
| 43 | §Goal Revision Approval Provenance & Mid-Run Change Governance (P0) | L417 | REQ | REQ-630 | Digest-bound review and fresh approval on material revision change. |
| 44 | §Post-`202 Accepted` Run Lifecycle Control Plane & Notifications (P3) | L424 | REQ | REQ-602, REQ-627 | Scoped status/control and auditable escalation surface. |
| 45 | §Operator-Visible Iteration Timeline & Evidence Inspection Surface (P5) | L437 | REQ | REQ-616, REQ-630 | Timeline separates convergence from landed/accepted work. |
| 46 | §Governed Reactive Event & Webhook Triggers (P6) | L451 | REQ | REQ-621 | Verified ingress, approved goal binding and idempotent admission. |
| 47 | §Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`, `3.6.PL-05` / `3.6.PL-15`) | L461 | REQ | REQ-623, REQ-624 | Safe static preview; executable previews remain DF-27. |
| 48 | §Manual Context Compaction Endpoint (P15) | L467 | REQ | REQ-636 | CAS compaction boundary and metering. |
| 49 | §Governed Task Session APIs & Cross-Surface Re-Authorization (P7) | L472 | REQ | REQ-601, REQ-602, REQ-617 | Idempotent admission, status, follow-up, and per-action authorization. |
| 50 | §Policy-Constrained `/model` Autocomplete, Composer Selector & Mid-Run / Follow-Up Switching (`3.6.UR-06` / `3.6.UR-07`) | L492 | REQ | REQ-631 | Server-filtered selection and honest run provenance. |
| 51 | §Workflow Discovery & Multi-Surface Workflow Selection (`3.6.UR-06` / `3.5.PL-06` / `3.6.PL-20`) | L500 | REQ | REQ-618 | Permission-filtered manifest discovery and explicit entity handoff. |
| 52 | §Session History Sidebar & Multi-Run Session Thread UI (`list`, `reopen`, `replay-to-live`, `follow-up turn`) (P7, `3.6.PL-19`) | L508 | REQ | REQ-617 | Session history, search and replay-to-live. |
| 53 | §Schema-Driven Launch & Composer Parameter Controls (P7, `3.6.PL-19`) | L515 | REQ | REQ-619 | Schema is projected for UI but validated semantically by server. |
| 54 | §Plugin Slash Prompts — Form Rendering, Pre-Submission Preview & Server-Side Enforcement (`defineSlashPrompt`, Extensibility Finding #9; `3.1.PL-12`/`3.6.UR-06.1`) | L518 | REQ | REQ-619 | Admitted commands, preview and server-side reference/field validation. |
| 55 | §Live Run Supervision Feed & Durable Intervention API (P8) | L528 | REQ | REQ-602, REQ-610, REQ-616 | Durable run feed and policy-protected interventions. |
| 56 | §User-Managed Schedules & Automation History Surface (P11) | L539 | REQ | REQ-620 | User-managed schedule activation; execution semantics remain with 02. |
| 57 | §Staged Agent Release Rollouts, Rollbacks & Operator Feedback API (P12) | L550 | REQ | REQ-603, REQ-629 | Audited revision rollback and run-linked feedback; auto-canary is DF-26. |
| 58 | §Authenticated Provider Callback Ingress for Async Operations (P13) | L558 | REQ | REQ-622 | Server-bound, signed callback-to-signal bridge. |
| 59 | §Mid-Run User Reauthorization Flow & Distinct Audit Facts (P14) | L563 | REQ | REQ-608 | Re-consent, current RBAC and distinct audit events. |
| 60 | §Operator Fleet Health & Administrative Recovery Controls (P16) | L569 | REQ | REQ-627 | Temporal/OTel health and audited recovery controls. |
| 61 | §Schedule Occurrence Transparency & Policy Configuration API (P17) | L574 | REQ | REQ-620 | Schedule surface exposes occurrence state and authorized policy. |
| 62 | §Built-In Read-Only Default General Assistant / Triage Workflow (`default-general-assistant`) | L581 | REQ | REQ-618 | Registry/discovery and fallback surface; authoring/runtime are owned by 01/03. |
| 63 | §Backstage `rootConfig` Secret Resolution & Router Factory DI Wiring | L592 | REQ | REQ-640 | Static config and brokered runtime credentials remain separate. |
| 64 | §`runtimeStoreExtensionPoint` & Per-Contract Registration Guards | L599 | ADR | ADR-006, RFC-501 | Store contracts and ownership are specified by 05; startup must reject duplicate registrations if an extension seam is used. |
| 65 | §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture | L606 | REQ | REQ-600, REQ-605 | Stateless request-scoped identity into the external Temporal client; licensing note is non-normative. |
| 66 | §Lightweight Backstage `@temporalio/client` Gateway Configuration | L612 | REQ | REQ-600 | Client-only control-plane boundary. |
| 67 | §Schedule Backfill, Immediate Trigger & Visibility Consistency Handling | L617 | REQ | REQ-620 | Authorized run-now/backfill UI where supported; metadata remains authoritative over visibility lag. |
| 68 | §Non-Circular Extension Collection & Boot Freezing (`plugin.ts`) | L623 | REQ | REQ-639 | Freeze validated registrations before serving routes; package-level implementation is not mandated. |
| 69 | §Backstage Frontend Capability Preflight Endpoint | L630 | REQ | REQ-609 | Four independent readiness axes and no secret disclosure. |
| 70 | §OAuth Callback Binding & CSRF / Substitution Protection | L636 | REQ | REQ-608 | Single-use state is bound to caller/provider instance. |
| 71 | §Two-Sided Backstage RBAC, Capability Report API & Token Broker Endpoints | L641 | REQ | REQ-606, REQ-608, REQ-609, REQ-613 | Permission intersection, broker custody and exact-intent approval are governed. |
| 72 | §Backstage RBAC Permissions, OBO Identity Extraction & HITL Approval Surfaces | L650 | REQ | REQ-605, REQ-606, REQ-613 | Verified caller and governed approval. |
| 73 | §UI Markdown Exfiltration Hardening | L662 | REQ | REQ-624, REQ-635 | Safe Markdown/links apply equally to user and admin-authored notices. |
| 74 | §SSE Step-Progress Streaming & Speculative Context Pre-Fetching | L671 | REQ | REQ-610 | Typed progress is retained; speculative prefetch is not authority and is not required. |
| 75 | §Unified Multi-Channel Ingress Gateway, Identity Resolution & Egress Renderers | L679 | Explicitly Deferred | DF-19, OOS-15 | First-party Slack/Teams bot UI is deferred; email ingress is excluded. Supported REST/SSE and signed webhook are covered by REQ-621/635. Deferred portion maps to DF-19; permanently excluded portion maps to OOS-15. |
| 76 | §Event Broker Debouncing, Cooldowns & Notification Hand-Off | L705 | Out of Scope | OOS-18 | Platform-side aggregation/quiet-hours orchestration is permanently excluded. |
| 77 | §Stateless SSE Reconnection & Mid-Stream Recovery | L717 | REQ | REQ-611 | Durable replay and authorized recovery. |
| 78 | §Auth-Wall Notification Hand-Off & Manual Unblock Endpoints | L725 | ADR | ADR-015, RFC-201 | No browser automation; credential reauthorization is covered by REQ-608. |
| 79 | §Interactive Memory Citations & User "Forget / Mark Outdated" Controls | L733 | REQ | REQ-628 | User-scoped memory inspection and erasure state. |
| 80 | §Background Jobs Health Dashboard & One-Click Retry Endpoint | L741 | REQ | REQ-627 | Operator health and audited authorized retry. |
| 81 | §Real-Time Streaming Bridge, `<500ms` Acknowledgment & Channel Egress Chunking | L749 | REQ | REQ-601, REQ-610 | `202` acknowledges admission only; discovery-only latency/channel-specific values not adopted. |
| 82 | §Active View Context Forwarding & Interactive Clarification Chips | L763 | REQ | REQ-614, REQ-633 | Explicit entity handoff and schema-validated clarification; ambient context is OOS-16. |
| 83 | §Notification Triage Engine, Alert Deduplication & Quiet-Hours Governance | L771 | Out of Scope | OOS-18 | Aggregator/cooldown and quiet-hour workflow is permanently excluded. |
| 84 | §Notification & Attention Management (normative, `3.2.PL-05`) | L788 | REQ | REQ-635 | Assigned approvals are never muted; previews are disclosure destinations. |
| 85 | §Shared Workspace Scope & Non-Goals (normative, `3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`) | L792 | REQ | REQ-635 | Backstage focuses on sessions/runs/approvals, not general-purpose team chat. |
| 86 | §Shared-Channel Control-Plane Surface (`3.5.PL-11`, `3.6.PL-19`, `3.6.UR-02`, `SD-04`) (normative) | L798 | REQ | REQ-635 | Shared-channel controls preserve identity, audience gates and durable callback state. |
| 87 | §Multi-Party Visibility Scopes, Deterministic Trigger Gates & Per-Turn Speaker Auth | L809 | REQ | REQ-635 | Shared-channel dispatch requires explicit trigger and per-turn identity. |
| 88 | §Dual Local + UTC Timestamp Echo in Schedule & HITL Confirmations | L825 | REQ | REQ-620, REQ-637 | Schedule/deadline display is accessible and unambiguous. |
| 89 | §Deterministic UI Verification Proof Cards | L830 | REQ | REQ-616 | Proof is sourced from verified activity outputs, not model prose. |
| 90 | §Authenticated `/stop` & `/steer` Control Endpoints with `<100ms` SSE Feedback | L835 | REQ | REQ-602 | Authorized control states are explicit; `<100ms` discovery target is not accepted. |
| 91 | §Idempotent Approval Card Lifecycle & Expired-Link UX | L841 | REQ | REQ-613, REQ-614 | Atomic approval and clarification lifecycle; quorum remains DF-09. |
| 92 | §Stateless Multi-Surface Thin Clients & Cross-Tab UI Synchronization | L854 | REQ | REQ-617 | Server-side session authority; no client history/token as canonical state. |
| 93 | §Passive Connectivity Banner & Chat Error-Spam Suppression | L860 | REQ | REQ-615 | Transient errors are regional status; 15-minute alert trigger is not adopted. |
| 94 | §Streaming Attachment Quarantine Ingress | L865 | REQ | REQ-623 | Pre-storage bounds, quarantine, scanning, digest and reauthorization. |
| 95 | §Break-Glass Admin Endpoints, Slack Freeze Command & Safe-Boot Flags | L875 | REQ | REQ-626 | Governed recovery is covered; Slack command and ad hoc environment flags are not promoted. |
| 96 | §Two-Plane Voice Architecture, Sub-Second Barge-In & Visual Offloading | L881 | REQ | REQ-634 | Control-plane voice interface ships; concrete adapter/media edge is DF-20/DF-21. |
| 97 | §"Save to Service Runbook" UI Confirmation Action | L897 | ADR | ADR-007, RFC-400 | This is a capability action; execution/approval belongs to capability governance. |
| 98 | §Per-Turn Developer Feedback Endpoint & PR Outcome Webhook Ingestion | L902 | REQ | REQ-629 | Feedback is run/revision linked; external outcomes are not assumed from model statements. |
| 99 | ↳ §Expert Review Queue & Adjudication Architecture (DF-17 Post-Launch Extension) | L911 | Explicitly Deferred | DF-17 | Expert-review queue remains post-launch and cannot affect approvals/revisions. |
| 100 | §Token Broker OAuth / GitHub App Consent & Callback Endpoints | L920 | REQ | REQ-608 | Consent endpoint is a UI/control-plane surface; token custody is ADR-015. |
| 101 | §Connection Settings UI, OAuth Callback Binding & Recovery State Machine | L926 | REQ | REQ-608, REQ-609 | Connection state and callback verification. |
| 102 | §Backstage Module Extension Points, Package Exports & Principal-Filtered Discovery | L949 | REQ | REQ-639, REQ-618 | Frozen data-only registrations and permission-filtered discovery; package path is not a requirement. |
| 103 | §Backstage New Backend System RBAC Wiring (`coreServices.httpAuth` & `coreServices.permissions`) | L956 | REQ | REQ-605, REQ-606 | Host identity and permission interfaces. |
| 104 | §Backstage Kubernetes & `API` Entity Capability Wiring | L962 | ADR | ADR-007, RFC-400 | Capability integration and entity authorization belong to Subsystem 04. |
| 105 | §Backstage React Drawer Typed UI Stream Parts (`useChat` / SSE Adapter) | L967 | REQ | REQ-610 | Public stream follows canonical RFC-006 parts, not a bespoke UI protocol. |
| 106 | §Frontend/Backend AI SDK Package Split & UI Message Stream Protocol | L972 | Superseded by ADR-010 | — | Raw UI Message Stream Protocol is not the public wire format. |
| 107 | §Backstage Frontend `ContextCollectorProvider` & Reactive Event Router | L980 | Superseded by ADR-001 | OOS-16 | Identity is server-derived; global ambient context collection is excluded. |
| 108 | §"Manage My Memory" Backstage UI & Control Plane API | L987 | REQ | REQ-628 | Owner/scope-authorized memory management. |
| 109 | ↳ §1. Backstage UI/UX Structure | L992 | REQ | REQ-628 | Category, ordering, edit/delete, add and provenance views. |
| 110 | ↳ §2. Control Plane REST Endpoints & Security Enforcement | L998 | REQ | REQ-628 | Server API enforces ownership, redaction, CAS and deletion semantics. |
| 111 | §PostgreSQL governed memory Governance UI Across Backend Modes | L1010 | REQ | REQ-628 | Backstage remains governed surface in OSS and hosted modes. |
| 112 | §Memory Feedback Endpoint (`POST /api/<plugin>/memories/:memoryId/feedback`) | L1018 | REQ | REQ-628 | Feedback remains advisory and principal-scoped. |
| 113 | §Backstage Auth Provider Delegation for Downstream Capabilities | L1026 | REQ | REQ-608, ADR-015 | Rejected alternative superseded by ADR-015. Brokered opaque references are used; the B1 in-process TokenBroker option is retired and raw tokens never enter workflow history. |
| 114 | §Backstage Trace Deep-Linking for Workflow Runs | L1033 | REQ | REQ-616, REQ-627 | In-Backstage inspector is core; external trace viewer is optional. |
| 115 | §Cross-Cutting UI Accessibility & Interaction Standards (`WCAG 2.2 AA`, `3.7.UR-01`, `3.6.PL-02/03/05`) | L1040 | REQ | REQ-637 | Accessibility and keyboard/text alternatives are required. |
| 116 | §Internationalization (i18n) & BiDi Architecture (`3.7.PL-01`, `3.2.PL-18`, `3.3.PL-04`) | L1050 | REQ | REQ-637 | Locale affects display only; RTL/BiDi boundaries are preserved. |
| 117 | §Core Orchestrator Plugin Registry & Unified Control Plane Routes | L1061 | REQ | REQ-639 | Route and registry surface; package boundaries remain provisional. |
| 118 | ↳ §1. Backstage New Backend System Workflow Registration | L1066 | REQ | REQ-639 | Workflow metadata registration only; handler execution is external. |
| 119 | ↳ §2. Standardized Orchestrator HTTP Routes (`/api/agent-orchestrator/v1`) | L1099 | REQ | REQ-601, REQ-602, REQ-617 | Stable REST surfaces for run/session operations. |
| 120 | §Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow | L1109 | Superseded by ADR-018 / ADR-020 | — | The proposed `agentWorkflowExtensionPointRef` and executable blueprint registration are retired; launch discovery uses data-only `DefinitionManifest` entries. |
| 121 | ↳ §1. Canonical Plugin & Module Topology | L1112 | Superseded by ADR-020 | — | Historical package topology does not override data-only client topology. |
| 122 | ↳ §2. Hardened `POST /v1/workflows/:workflowId/execute` Handler | L1152 | REQ | REQ-601 | Request boundary behavior is captured without prescribing ID generation implementation. |
| 123 | §Control-Plane Isolation & Dedicated Worker Configuration | L1159 | Superseded by ADR-020 | — | Embedded Backstage workers and bundled SQLite Temporal servers are rejected; REQ-600 records the accepted external client/worker topology. |
| 124 | §Authenticated SSE Stream Endpoint & Live Markdown UI Card | L1168 | REQ | REQ-610, REQ-611 | Authenticated stream projection and replay. |
| 125 | §Dynamic Branch Highlighting in the Backstage DAG Visualizer | L1174 | REQ | REQ-616 | Runtime-recorded branch routes only. |
| 126 | §Loop Container & Iteration Telemetry in the Backstage DAG UI | L1184 | REQ | REQ-616 | Loop projection is bounded and expandable. |
| 127 | §Concurrent Track Grid Visualization in the Backstage UI | L1190 | REQ | REQ-616 | Branch/activity data is displayed from authoritative execution records. |
| 128 | §Comparative Simulation Lanes in the Backstage DAG Visualizer | L1196 | Explicitly Deferred | DF-22 | Dedicated side-by-side simulation widget is deferred. |
| 129 | §Backstage HITL Action Hub Panel & Signed Signal Validation | L1204 | REQ | REQ-613 | Server validation and verified approver signal. |
| 130 | §Dynamic Webhook Callback Ingress & Listening Pulse UI State | L1213 | REQ | REQ-622 | Server-bound callback record before signal. |
| 131 | §Milestone Progress Bar in the Backstage Workflow Inspector | L1222 | REQ | REQ-616 | Milestone projection uses compiled graph/runtime records. |
| 132 | §Middleware Extension Badges in the Backstage Run Inspector | L1228 | ADR | ADR-018, RFC-200 | Only registered, non-secret manifest metadata can be presented. |
| 133 | §Live Billing Tracker Widget & Cost-Center Attribution | L1234 | Explicitly Deferred | DF-22 | Interactive breakdown widget is deferred; compact budget header is Launch under REQ-625. |
| 134 | §Security Compliance Hub & Redaction Counter Badge in Backstage UI | L1242 | ADR | ADR-008, RFC-004 | Redaction evidence display is permitted; plaintext is never exposed. |
| 135 | §Quota Optimization Monitor Widget in the Backstage Run Inspector | L1248 | Explicitly Deferred | DF-22 | Interactive provider quota/cooldown gauges are deferred. |
| 136 | §History Compaction Timeline Marker in the Backstage UI | L1254 | REQ | REQ-636 | Compaction marker and preserved source history are exposed. |
| 137 | §In-Flight Workflow Upgrade Banner in the Backstage Run Inspector | L1260 | REQ | REQ-616 | Permitted migration status is shown as informational provenance. |
| 138 | §Outbound SSE Event Shaping & Mandatory Platform Interceptors | L1266 | Superseded by ADR-008 / ADR-010 | — | `.addInterceptor()` and workflow-controlled mandatory redaction are rejected; redaction-before-transform and canonical event protocol apply. |
| 139 | §Circuit Breaker Status Alerting in the Backstage Run Inspector | L1272 | ADR | ADR-007, RFC-400 | Capability health and kill-switch state originate from the governed capability plane. |
| 140 | §Terminal Outcome Badges in the Backstage DAG Visualizer | L1278 | REQ | REQ-616 | Outcome is rendered distinctly from engine completion. |
| 141 | §Registering & Introspecting `CompiledWorkflowBlueprint` in Backstage | L1284 | Superseded by ADR-018 / ADR-020 | — | Runtime blueprint/handler registration is replaced by data-only `DefinitionManifest` catalog. |
| 142 | §Dynamic Child-Node Expansion in the React Flow DAG Visualizer | L1290 | Explicitly Deferred | DF-22 | Advanced dynamic graph expansion is not required for Launch. |
| 143 | §Emergency Triage Alert Banner in the Backstage Run Inspector | L1295 | REQ | REQ-616 | Lightweight intervention banners are Launch under UR-04; authored claim text is not trusted proof. |
| 144 | §Control-Plane Notification Relay & Tenant Target Fencing | L1301 | REQ | REQ-635 | Notification routing is tenant-fenced and deep links reauthorize. |
| 145 | §Operational Notices, Live Service State & Audited Policy Acknowledgments (`Administration Finding #5`; `3.6.UR-04`, `3.6.PL-09.1`, `3.6.PL-09.2`, `3.6.PL-15`, `3.7.PL-05`, `OOS-24`) | L1308 | REQ | REQ-626, REQ-635 | Runtime state is authoritative, acknowledgments are audited; announcement CMS is OOS-24. |
| 146 | §Backstage Inbox Action Card Projection & Atomic Single-Responder Resolution | L1316 | REQ | REQ-613 | Server-side schema validation and atomic single responder. |
| 147 | §Notifications, Webhooks & External Callback Boundaries (`Administration Finding #7`; `3.6.PL-18`, `3.1.PL-09`, `3.4.PL-03`, `3.4.PL-07`, `SD-04`, `OOS-25`) | L1325 | REQ | REQ-621, REQ-622, REQ-635 | Distinguishes inbound signed triggers, callbacks, notifications and governed egress. |
| 148 | §Internal Backstage Policy Evaluation Bridge for Remote Workers | L1333 | ADR | ADR-007, RFC-400 | Capability and remote-worker authorization interface belongs to policy/capability contracts. |
| 149 | §Schedule Management & Static Control-Plane Housekeeping Split | L1338 | REQ | REQ-620 | 06 owns activation UI; 02 owns Temporal lifecycle; 07 owns quotas/audit. |
| 150 | §Related Context Documents Sidebar in the Backstage Run Inspector | L1346 | REQ | REQ-632 | Links only authorized cited source records. |
| 151 | §Ingress Principal Extraction & Internal Identity Resolution Endpoint | L1351 | REQ | REQ-605, REQ-641 | Verified caller and trusted-proxy boundary. |
| 152 | §Control Plane `coreServices.cache` Dependency Wiring | L1358 | Non-Normative Note | — | Cache selection is an implementation detail; cache never becomes durable authority. |
| 153 | §Voice Ingress & Turn-Detection Architecture (Backstage Frontend to Control Plane) | L1363 | REQ | REQ-634 | Voice handshake/control interface is Launch; media adapters are deferred. |
| 154 | §Reference Monorepo Package & Dual-Runtime Topology (Non-Normative Iteration) | L1375 | Non-Normative Note | — | Provisional package layout is not a requirement under CD-03. |
| 155 | §Three-Tier Global System Architecture & Live SSE Control Plane | L1393 | REQ | REQ-600, REQ-610 | Control plane, workers and stream boundaries. |
| 156 | §Control-Plane RBAC Guard Activity & Event Emission Contract | L1409 | REQ | REQ-606, REQ-610 | Authorization results precede event emission. |
| 157 | §Real-Time SSE Event Broker & Pre-Wire Egress Pipeline (`HardenedEventBroker`) | L1415 | REQ | REQ-610, REQ-611, REQ-612 | Mandatory redaction, durable replay and bounded fanout supersede prototype assumptions. |
| 158 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L1427 | REQ | REQ-612 | Limits, shedding order and durable resume behavior retained; unsupported numeric limits are TBD. |
| 159 | §Mediated UI Actions & Event-Driven Execution (normative, Extensibility Finding #6; `3.6`, `RFC-400`, `RFC-200`; no new ADR/RFC, no renumbering; launch scope unchanged) | L1437 | REQ | REQ-602, REQ-606 | UI/event callbacks only admit work through governed Temporal/capability paths. |
| 160 | §Headless Control-Plane vs. Worker Pod Separation | L1441 | REQ | REQ-600 | Worker pods are external and have no HTTP ingress role. |
| 161 | §Frontend Curated Handoff Actions & Transition Authorization | L1446 | REQ | REQ-602 | Handoffs are explicit, authorized and bound to the reviewed plan. |
| 162 | §Control-Plane Pre-Dispatch Intent & Entity Routing | L1452 | ADR | ADR-007, RFC-400 | Fast-path intent remains subject to identity, policy, redaction and metering. |
| 163 | §Webhook & External Event Provenance Gatekeeping | L1461 | REQ | REQ-621 | Verified service identity and untrusted-event treatment. |
| 164 | §Control-Plane Step Rollback Endpoint & UI Trigger | L1466 | REQ | REQ-602 | Rollback is authorized/audited and exposes compensation state. |
| 165 | §Transport-Agnostic Client / Agent Host Architecture | L1471 | REQ | REQ-600, REQ-617 | Server-owned sessions persist independently of client connections. |
| 166 | §Built-In Workflow Self-Troubleshooting (`Diagnose Workflow` / `/troubleshoot`) | L1485 | REQ | REQ-618, REQ-616 | Read-only diagnostic discovery and run inspection; no mutating diagnostic authority. |
| 167 | ↳ §Reconciliations & Hardening Notes (Prototype vs. Target Standard) | L1498 | REQ | REQ-616 | Diagnostics are ownership-checked and redacted before any explanation. |
| 168 | §Control-Plane Outcome Webhook Reconciliation (`RunStore` Survival Updates) | L1502 | ADR | ADR-020, RFC-200 | External outcome projection requires verified provider event and is not a control-plane execution authority. |
| 169 | §Normalized `ErrorCode` Mapping for Quota vs. Throttling Failures | L1507 | REQ | REQ-615 | Canonical code/disposition mapping; no retry/quota conflation. |
| 170 | §Backstage UI Clarification Card & Authenticated Resume Endpoint | L1517 | REQ | REQ-614 | Clarification validates and resumes only through authorized signal. |
| 171 | §Versioned Agent Capability Packs (`@internal/agent-pack-*`) via New Backend System | L1524 | Superseded by ADR-011 / ADR-018 | — | Package-level agent-pack bundling is not the control-plane contract; accepted manifest/plugin boundary governs. |
| 172 | §Live Checklist Progress Streaming to Backstage UI — Live UI updates | L1538 | ADR | ADR-010, RFC-006 | Advisory checklist updates use typed events and never replace authoritative run state. |
| 173 | §Multi-Channel Approval Gates (Backstage UI & third-party chat plugins) with Owner RBAC | L1546 | REQ | REQ-613, REQ-635 | Authorized approver and atomic decision; third-party clients use the same API. |
| 174 | §Catalog & TechDocs Incremental Re-Index Event Hooks | L1552 | Explicitly Deferred | DF-07 | Semantic re-indexing is deferred; no Launch requirement. |
| 175 | §Typed Discriminated-Union SSE Protocol (`AgentStreamPart` / `ChatResponsePart` Pattern) | L1560 | REQ | REQ-610 | `AgentStreamPart` is canonical; illustrative older variants are not wire requirements. |
| 176 | §Explicit Stop Endpoint (`POST /runs/:runId/cancel`) vs. Browser Disconnect | L1579 | REQ | REQ-602 | Explicit cancellation is separate from passive disconnect. |
| 177 | §Pluggable Model Provider Registry & Per-Tenant Routing Configuration | L1584 | REQ | REQ-631 | Provider routes remain under common policy/redaction/budget/audit. |
| 178 | §Backstage Mention Autocomplete & RBAC-Checked Reference Expansion | L1590 | REQ | REQ-633 | Mention targets are validated per caller at ingress. |
| 179 | §Interactive Follow-Up Action Chips in Backstage UI (`followup_suggestions` SSE Part) | L1599 | REQ | REQ-633 | Suggestions are ordinary user turns, never speculative execution. |
| 180 | §Frontend Capability Manifest & Graceful UI Degradation | L1606 | REQ | REQ-609 | Unsupported features are explicit and cannot bypass server validation. |
| 181 | §Dynamic Enterprise Policy & Admin Kill-Switch Hooks | L1611 | REQ | REQ-626 | Monotonic, fail-closed and audited policy mutation. |
| 182 | §Administrative Separation, Fail-Closed Audit & Operational Recovery (`Auth & Access Finding #9`; `3.6.PL-09.2`, `3.7.PL-05`, `3.7.PL-07`) | L1631 | REQ | REQ-607, REQ-626 | Independent roles and audited recovery; no unaudited bypass. |
| 183 | §Thin Host Adapter Layer Between Backstage and `@internal/agent-core` | L1639 | Non-Normative Note | — | Package and adapter layout is provisional under CD-03. |
| 184 | §Four-State Source Provenance Visibility (`3.6.PL-05` / `3.6.PL-19`) | L1643 | REQ | REQ-632 | Durable stage/source details are rendered without client inference. |
| 185 | §External Knowledge Store Federation — Surface Contract (`3.5.PL-05`) | L1653 | Non-Normative Note | — | Not a Subsystem 06 Launch capability; baseline uses Backstage Search and governed direct capabilities. |
| 186 | §Sandbox & Preview Surfacing: No Workstation Surface, Static Artifacts by Default (normative, `SD-10`, `SD-11`, `3.5.PL-03`, `3.6.PL-05`, `3.6.PL-15`) | L1664 | ADR | ADR-011, ADR-008 | No workstation sandbox; static artifact preview is covered by REQ-624. |
