# Requirements: 04 — Tool & Capability Registry

**Status:** Draft
**ID Blocks:** REQ-400–REQ-499 (overflow REQ-850–REQ-899); RFC-400–RFC-499
**Primary Source:** `docs/discovery/04-tool-and-capability-registry.md`
**Governing ADRs:** ADR-001, ADR-004, ADR-005, ADR-007, ADR-008, ADR-011, ADR-015, ADR-021
**Active RFCs:** RFC-003, RFC-004, RFC-201, RFC-400, RFC-500

## 1. Scope & Ownership

- **Canonically Owns:** The immutable capability catalog and orthogonal `CapabilityDescriptor` classification; `CapabilityGateway` uniform dispatch, policy/kill-switch, approval, credential, redaction, output, and egress enforcement; capability preflight and registry negotiation; provider-neutral category contracts and driver registration; digest-pinned skill admission and hydration; the `ToolRegistry`/`ToolExecutor`-equivalent launch contracts; and the provider-agnostic `TokenBroker`, `CredentialExchangeAdapter`, `CredentialStore`, and `KeyProtectionProvider` seams.
- **Consumes From Others:** Verified tenant/principal/run binding and Temporal worker execution from Subsystem 02 ([CONTRACT-STUB: 02-durable-execution-engine]); model-facing tool projection and turn assembly from Subsystem 03 ([CONTRACT-STUB: 03-agent-reasoning-runtime]); `ArtifactSink`/`ArtifactRef`, redacted run state, and memory scope guarantees from Subsystem 05 ([CONTRACT-STUB: 05-context-memory-and-rag]); approval surfaces, catalog target resolution, and operator kill-switch APIs from Subsystem 06 ([CONTRACT-STUB: 06-backstage-control-plane]); canonical redaction, audit, error, secret, and cross-cutting verification guarantees from Subsystem 07 ([CONTRACT-STUB: 07-nfrs-security-observability]).
- **Out of Scope:** MCP consumption or publication (`OOS-03`); embedding-based tool clustering and vector registry pre-filtering (`OOS-04`); workstation-local capabilities and browser automation (`OOS-07`, `OOS-09`); workstation model routing (`OOS-08`); WASM third-party driver sandboxing (`OOS-10`) and platform-managed microVM orchestration (`OOS-11`); first-party bundled vendor capability drivers (`OOS-14`); email ingress (`OOS-15`); standalone Driver Gateway deployment (`DF-02`); adopting `coreServices.connections` at launch (`DF-06`); multi-approver quorum chains (`DF-09`); and customer-managed BYOK key-rotation workflows (`DF-13`).

## 2. Requirements

This subsystem delivers the launch capabilities in 3.4.PL-01 through 3.4.PL-13 and the resolved retained IDs 3.4.UR-01 through 3.4.UR-08. The platform-native registry, gateway, approval, idempotency, Token Broker, skill, and driver contracts are mandatory launch capabilities.

### 2.1 Capability Catalog and Dispatch

### REQ-400: Orthogonal Capability Classification

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every registered `CapabilityDescriptor` shall declare the orthogonal immutable fields `effect`, `reversibility`, `mode`, `riskFloor`, `standing`, `slotProvenance`, `dataClass`, `trustTier`, `idempotency`, and `inputSchema`/`outputSchema` as the sole descriptor inputs from which policy, together with verified invocation context, derives execution disposition.
- **Verification:**
  - **Scenario:** Register descriptors for read, reversible write, irreversible write, unknown-reversibility write, and external-trust operations; attempt to omit, lower, or incorrectly type a mandatory field or extension attribute.
  - **Expected Result:** The catalog validates at boot, `effect: 'write'` with irreversible or unknown reversibility is policy-elevatable but never lowers a mandatory floor, and the legacy labels `READ`/`REVERSIBLE_STAGE`/`DESTRUCTIVE_MUTATION` resolve only to derived dispositions.
  - **Failure Behavior:** Invalid descriptors, unknown security-relevant attributes, or extension attempts to lower `riskFloor`, `dataClass`, or `trustTier` fail boot and cannot enter discovery or dispatch.
  - **Method:** Type Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Provider-Independent Tool IDs & Effect Classification
- **Links:** ADR-007, RFC-400, 3.4.PL-01, 3.4.UR-01
- **Notes:** Provider-neutral `capabilityId`s and orthogonal fields replace prototype single-dimension risk enums.

### REQ-401: Immutable Catalog and Private Driver Bindings

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The capability catalog shall compile and deep-freeze once before workers or HTTP discovery start, reject duplicate or malformed registrations, and keep provider/driver bindings private to the gateway implementation.
- **Verification:**
  - **Scenario:** Start with duplicate capability IDs, unresolved requirements, malformed schemas, or a post-boot registration attempt; compare catalog digests across replicas.
  - **Expected Result:** Boot fails for invalid registrations, duplicate IDs never overwrite, and replicas expose the same immutable `catalogDigest`.
  - **Failure Behavior:** Post-boot executable registry mutation, dynamic code evaluation, or silent catalog substitution is rejected; version skew is reported.
  - **Method:** Integration Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §No Runtime Code Evaluation, Frozen Startup Registry; §Immutable Capability Catalog, Driver Binding Registry & Gateway Mediation
- **Links:** ADR-007, ADR-011, RFC-400, CD-14, 3.4.PL-01, 3.4.PL-10
- **Notes:** Declarative capability packs remain inert until boot-compiled, digest-bound, and promoted through an authorized change.

### REQ-402: Uniform Capability Gateway Dispatch

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every capability invocation shall traverse `CapabilityGateway` in an ordered pipeline of live kill-switch evaluation, policy cascade, capability allow-list check, anti-IDOR resource check, standing/credential resolution, execution, output projection/redaction, and optional artifact offload.
- **Verification:**
  - **Scenario:** Invoke reads and writes through chat, REST, schedule, webhook, and sub-agent entry points with valid and invalid tenant, principal, target, standing, and cache state.
  - **Expected Result:** All entry points reach the same gateway pipeline and return a normalized result or typed denial with no direct driver bypass.
  - **Failure Behavior:** A policy, tenant, resource, standing, or redaction dependency failure denies dispatch or fails closed with the required typed outcome.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Per-Call Provider Routing & `ToolExecutor` Allow-List Enforcement; §Uniform `ctx.tools.invoke` Dispatch via `CapabilityGateway`
- **Links:** ADR-001, ADR-007, ADR-021, RFC-201, RFC-400, 3.4.PL-02
- **Notes:** Capability allow-lists and network egress allow-lists are separate mandatory dimensions.

### REQ-403: Provider-Neutral Capability IDs and Semantic Contracts

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Capability modules shall register provider-neutral capability IDs and normalized category contracts, with:
  - vendor-specific operations kept namespaced; and
  - provider adaptation limited to argument/shape translation.
- **Verification:**
  - **Scenario:** Bind the same capability contract to two provider installations and to a provider with no mapped operation.
  - **Expected Result:** Agent-facing capability IDs remain unchanged, resolved entities carry `providerId`, and unmapped provider operations return determinate `not_served`.
  - **Failure Behavior:** Cross-brand namespace collisions fail boot; ambiguous or missing provider targets never silently select a provider.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Provider-Independent Tool IDs & Effect Classification; §Semantic Equivalence, Brand Namespace Isolation & Centralized Outbound Gateway
- **Links:** ADR-007, ADR-015, RFC-400, CD-12, 3.4.PL-12, 3.4.UR-02, 3.4.UR-04
- **Notes:** Provider IDs are open strings; core must not switch on vendor identity.

### REQ-404: Deterministic Provider and Target Resolution

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** A capability invocation shall resolve its target provider instance deterministically:
  - by explicit call `providerId`, then agent default, then module default, in that order;
  - with the resolved target validated through policy; and
  - never by guessing among ambiguous instances.
- **Verification:**
  - **Scenario:** Exercise explicit, defaulted, module-defaulted, ambiguous, and revoked provider targets, including GitHub.com and GHES-style hostnames.
  - **Expected Result:** The first explicit valid target wins; otherwise the documented lower precedence is used deterministically and target readiness is reported without provider guessing.
  - **Failure Behavior:** Ambiguous targets return a structured availability/limitation result and deny dispatch; mismatched policy or credentials fail closed.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Per-Call Provider Routing & `ToolExecutor` Allow-List Enforcement
- **Links:** ADR-015, RFC-201, RFC-400, 3.4.UR-04
- **Notes:** Static provider instance configuration uses the launch `app-config.yaml` / root-config seam because `ConnectionsService` adoption is deferred by DF-06.

### REQ-405: Canonical Argument and Result Validation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `CapabilityGateway` shall validate every invocation against the canonical, un-relaxed descriptor input schema, returning structured, redacted schema-diff feedback for validation failures.
- **Verification:**
  - **Scenario:** Submit malformed nested objects, prototype-key payloads, unknown fields, invalid enums, missing required fields, and provider-normalized schemas.
  - **Expected Result:** The gateway rejects invalid payloads with stable field paths and domain diagnostics, permits only the retry/correction behavior configured by policy, and never exposes raw secret values.
  - **Failure Behavior:** Provider normalization that cannot preserve canonical required/format constraints fails at adapter registration; prototype keys `__proto__`, `prototype`, and `constructor` are rejected before schema parsing.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Tool Schema Rigor, Output Bounding & Deterministic Validation; §Provider-Aware JSON Schema Sanitization
- **Links:** ADR-007, ADR-008, RFC-400, RFC-004, 3.4.PL-13
- **Notes:** Provider wire schemas are model-facing projections only; canonical Zod validation always remains the server-side authority.

### REQ-406: Scoped Discovery and Capability Negotiation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Discovery shall return only capabilities eligible for the verified tenant, principal, active policy, workflow allow-list, channel, and model tool limit, presented with determinate availability rather than as an unfiltered catalog.
- **Verification:**
  - **Scenario:** Negotiate capabilities for authorized, unauthorized, kill-switched, disconnected, degraded, and model-limited callers.
  - **Expected Result:** Unauthorized capabilities are omitted, statuses are `ready`, `connect_account`, `not_served`, `denied`, or the equivalent normative availability set, and the negotiated set is pinned for the session or attempt as applicable.
  - **Failure Behavior:** Discovery never presents a capability as executable solely because it is visible; cache/dependency probe failures preserve stale status with freshness metadata or return degraded/denied.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Scoped Tool Exposure & Dynamic Skill Loading; §Session-Start `CapabilityNegotiation` Handshake
- **Links:** ADR-007, ADR-021, RFC-400, RFC-201, 3.4.PL-04
- **Notes:** Cached preflight may include `source`, `observedAt`, and freshness/TTL metadata; stale data is never presented as live connectivity.

### REQ-407: Two-Phase Mutation and Idempotency

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Mutating capabilities shall expose `stage`/`commit`/`compensate` contracts as applicable, keyed by a stable logical operation key derived from workflow/run/step/arguments rather than a retry attempt number.
- **Verification:**
  - **Scenario:** Stage a write, change state or arguments, retry an uncertain external result, and compensate a partially successful staged sequence.
  - **Expected Result:** Only `commit` performs external mutation, baseline concurrency state is captured, uncertain outcomes reconcile by the declared idempotency strategy, and compensation executes reverse-order with durable partial-success records.
  - **Failure Behavior:** Stale targets, mismatched digests, or uncertain outcomes never blindly mutate twice; compensation failure keeps the remaining compensation queued and surfaces partial success.
  - **Method:** Replay Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Dry-Run Patterns, Stateful Tool Sessions & Structured Observations; §Optimistic Concurrency Control
- **Links:** ADR-007, ADR-014, RFC-002, RFC-400, 3.4.PL-06, 3.4.PL-07
- **Notes:** The logical key and reconciliation strategy are separate from credential refresh and broker state.

### REQ-408: Dry-Run and Approval Payload Binding

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Risk-gated writes shall execute only under an approval grant that is:
  - bound to canonical arguments, target resource, capability version, run/step, and a bounded TTL; and
  - re-verified against the exact action immediately before execution.
- **Verification:**
  - **Scenario:** Approve an action, mutate arguments or target, let TTL expire, activate a kill switch, change policy, or attempt to reuse a read approval for a write.
  - **Expected Result:** The approval remains valid only for the exact unchanged action before TTL expiry and only after live authorization/policy re-check.
  - **Failure Behavior:** Digest mismatch, target/version drift, expiry, kill-switch activation, or cross-type reuse denies with `APPROVAL_DIGEST_MISMATCH`, `POLICY_DISABLED_BY_ADMIN`, or the corresponding typed denial and dispatches zero drivers.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Deterministic Approval Floor, Action-Bound Approval Tokens & Surface-Agnostic Enforcement
- **Links:** ADR-007, RFC-400, 3.4.PL-05, 3.4.PL-09
- **Notes:** Approval grants may be configured per workflow/policy up to the 30-day maximum human-suspension ceiling; the default `AWAITING_REAUTH` TTL is 7 days (`168h`) per ADR-021, within ADR-020's 35-day version-retention ceiling. Approval risk thresholds remain `[TBD: threshold]`; model-provided approval claims cannot waive the deterministic floor.

### REQ-409: Live Policy and Kill-Switch Enforcement

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `CapabilityGateway` shall evaluate the central-first narrowing policy and top-of-cascade kill switches immediately before every commit or invoke, failing closed on unreadable policy or kill-switch sources.
- **Verification:**
  - **Scenario:** Grant approval and permission, then revoke policy/kill-switch state before commit; submit conflicting lower-level policy and malformed unknown attribute data.
  - **Expected Result:** The live check wins, a kill switch overrides cached permission and prior approval, and lower layers may only add restrictions.
  - **Failure Behavior:** Evaluation or flag-source failure denies or elevates as policy requires and emits `POLICY_DISABLED_BY_ADMIN`/typed policy-denied audit data.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Two Distinct Configuration Mechanisms
- **Links:** ADR-007, RFC-400, 3.4.PL-09, 3.4.UR-05.1
- **Notes:** All entry points and restored historical revisions use the live policy rather than admitted historical permission state.

### REQ-410: Deterministic Preflight and Missing-Requirement Failure

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Preflight shall deterministically report capability readiness across configuration, authorization, transport/probe, and standing for each requested capability, failing fast for unsupported required capabilities.
- **Verification:**
  - **Scenario:** Preflight ready, missing credential, missing provider, denied, stale probe, and unsupported-required capability combinations.
  - **Expected Result:** The report is LLM-free, non-executing, status-bearing, and required missing capabilities use `blocked_missing_required` rather than silent omission.
  - **Failure Behavior:** Probe failure preserves the last-known status with stale/degraded metadata or denies when no safe status exists.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes
- **Links:** ADR-007, ADR-015, RFC-400, 3.4.PL-04
- **Notes:** Any required capability or standing remains blocking even if the model has a fallback text response.

### REQ-411: Bounded and Structured Capability Outcomes

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every capability result shall use a normalized dual-channel envelope containing bounded model-visible content, structured UI details, status, identifiers, provenance, and redacted actionable errors.
- **Verification:**
  - **Scenario:** Return an undersized success, 10,000-line log, binary blob, malformed third-party response, and secret-bearing error.
  - **Expected Result:** Model content is bounded at a configured threshold, full payloads become redacted `ArtifactRef` claims, UI details preserve structured rendering data, and driver failures provide field/root-cause alternatives.
  - **Failure Behavior:** Oversize or malformed output is not emitted as raw text or base64; unavailable artifacts produce a sanitized denial.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Tool Output Projection, `ArtifactSink` Offloading & RBAC-Scoped Caching
- **Links:** ADR-006, ADR-008, RFC-004, RFC-501, 3.4.PL-02
- **Notes:** Discovery proposes `<= 4,000` model tokens and `250`-line window examples; these are launch thresholds in primary and must be preserved where not contradicted.

### REQ-412: Argument Provenance and Run-Context Slot Protection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `CapabilityDescriptor` slot provenance shall govern every argument as follows:
  - each argument is classified as `runContext`, `user`, or `model`;
  - model-supplied `runContext` values are ignored or rejected; and
  - trusted constraints are applied before dispatch.
- **Verification:**
  - **Scenario:** Call a capability with a model-supplied repository/tenant/target value for a `runContext` slot and a user-suggested constrained slot.
  - **Expected Result:** Trusted context supplies `runContext`; constrained values validate against trusted allow-lists; model-only values remain ordinary free-form data.
  - **Failure Behavior:** Model control of a run-context target rejects before dispatch and records the taint/prompt-injection signal.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes
- **Links:** ADR-008, ADR-021, RFC-201, RFC-400, 3.4.PL-02
- **Notes:** Provenance complements RBAC and approval; prompt framing or tool descriptions never change slot authority.

### 2.2 Credential and Identity Enforcement

### REQ-413: Just-in-Time Intent-Bound Credential Acquisition

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The `TokenBroker` shall acquire live credentials just in time from a verified run, capability, tenant, principal, standing, connection, and destination intent, with:
  - no raw credential ever exposed or serialized; and
  - no raw-token retrieval API offered.
- **Verification:**
  - **Scenario:** Acquire credentials for a matching run, mismatched tenant/principal, missing connection, wrong origin, revoked standing, and replayed stale activity input.
  - **Expected Result:** Only an in-memory, origin-bound, short-lived credential envelope is usable by the gateway egress executor for the matching attempt.
  - **Failure Behavior:** Cross-tenant, run-binding, standing, permission, or destination mismatch fails closed with a typed denial and audit event; transient broker failures follow retry policy.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Just-In-Time Credential Resolution & Zero Privilege-Escalation Fallback
- **Links:** ADR-015, ADR-021, RFC-201, 3.4.PL-08
- **Notes:** Live credentials are never workflow state, activity results, approval payloads, prompts, logs, spans, or telemetry.

### REQ-414: Standing Non-Substitution and Verified Reauthorization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Credential standing shall be selected per capability and policy without privilege substitution, so that expired or revoked user standing suspends for verified reauthorization rather than falling back to service credentials.
- **Verification:**
  - **Scenario:** Exercise expired, revoked, insufficient-scope, insufficient-permission, and reconnect-required user-standing operations; attempt service fallback.
  - **Expected Result:** The run suspends on `reauth_required` or denies with access-loss classification and requires the same tenant, principal, provider instance, and pinned provider account on verified resume.
  - **Failure Behavior:** Silent service fallback is prohibited; security revocation ends terminally while routine admin revocation can enter `AWAITING_REAUTH` for the configured TTL.
  - **Method:** Replay Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Just-In-Time Credential Resolution & Zero Privilege-Escalation Fallback
- **Links:** ADR-021, ADR-015, RFC-201, 3.4.PL-08, 3.2.PL-17
- **Notes:** `AWAITING_REAUTH` defaults to 7 days and is configurable from 1 hour to 30 days.

### REQ-415: Pluggable Credential Custody and Day-One Adapters

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The core `TokenBroker` shall remain provider-agnostic and integrate vendor credential exchange only through registered `CredentialExchangeAdapter` implementations, with launch `user`-standing adapters for GitHub and Atlassian and service-standing bootstrap behind the launch configuration factory seam.
- **Verification:**
  - **Scenario:** Register a vendor adapter, start the platform with static bootstrap configuration, and attempt to enable an unsupported or unregistered provider.
  - **Expected Result:** GitHub and Atlassian user-standing adapters exchange and refresh credentials; all other providers use service standing or short-lived interactive credentials until adapters are registered.
  - **Failure Behavior:** Vendor SDK logic or provider switches in core fail architecture validation; unregistered providers fail preflight or boot according to contract.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Server-Side Token Broker: Provider Adapter Contract & Supported-Auth Matrix
- **Links:** ADR-015, ADR-021, RFC-201, 3.4.UR-03, 3.4.PL-08
- **Notes:** `coreServices.connections` adoption remains deferred as DF-06; static app-config/root-config lookup is the launch seam.

### REQ-416: Isolated Credential Storage and Key Protection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Runtime-created refresh credentials shall use `CredentialStore` plus a pluggable `KeyProtectionProvider` with AEAD contexts binding tenant, principal, provider instance, connection, and purpose, strictly isolated from `ArtifactSink` encryption.
- **Verification:**
  - **Scenario:** Store and restore credentials across tenants/connections, rewrap a DEK, fail a KMS unwrap, and attempt to transplant ciphertext or decrypt artifact payloads with credential custody rights.
  - **Expected Result:** Per-record AEAD decryption succeeds only in its original scope, credential and artifact encryption use different tables/keys/purposes/decrypt rights, and every DEK unwrap emits `token.dek.unwrapped`.
  - **Failure Behavior:** Cross-scope reuse, shared decrypt rights, or missing key protection fail closed and trigger secret-free audit evidence.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §`CredentialStore` Interface & KMS Envelope-Encrypted Secret Isolation
- **Links:** ADR-015, ADR-008, RFC-201, 3.4.PL-08, 3.7.PL-13
- **Notes:** LocalNodeCryptoKeyProvider is development/test default and is opt-in in production; cloud KMS implementations are optional modules.

### REQ-417: Linearizable Refresh Coordination and Account Pinning

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Rotating refresh credentials for the built-in `apps/token-broker` shall follow a linearizable refresh contract on a single broker instance:
  - refreshes serialize through PostgreSQL `generation` compare-and-swap (CAS) fencing;
  - current connection state is rechecked after waiting; and
  - reconnection to a different provider account or instance is rejected with `ACCOUNT_MATCH_ON_RECONNECT`.
- **Verification:**
  - **Scenario:** Refresh concurrently within the built-in broker, crash after provider rotation before local commit, encounter `invalid_grant`, revoke upstream authorization, and reconnect under a different account.
  - **Expected Result:** Only the current generation rotates, persisted state remains authoritative, and reconnect remains pinned to the original `providerAccountId` and `providerInstanceId`.
  - **Failure Behavior:** A lost/uncertain rotation enters reconnect-required or a bounded terminal access-loss outcome rather than retrying a consumed refresh token; stale-generation requests refuse minting.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Token Refresh Coordination & Non-Atomic Rotation Recovery
- **Links:** ADR-014, ADR-015, ADR-021, RFC-201, 3.4.PL-07, 3.4.PL-08
- **Notes:** The built-in Token Broker is a convenience default for local development and lightweight single-instance deployments, with `LocalNodeCryptoKeyProvider` and PostgreSQL `generation` CAS as its no-external-dependency path. Deployments requiring horizontal scaling, high availability, or enterprise KMS/vault replication shall configure `external-broker` mode with an external token broker / KMS provider.

### 2.3 Security, Skills, and Execution Boundaries

### REQ-418: GitOps Skill Admission and Immutable Hydration

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Skill-pack admission shall accept only skill packs that:
  - are discovered from immutable Git commit SHAs or OCI digests;
  - carry SHA-256 directory hashes and mandatory frontmatter; and
  - pass hash and required-dependency completeness checks, failing closed otherwise.
- **Verification:**
  - **Scenario:** Admit a valid pack, mutate a linked file or companion, add a missing guard, use a floating branch/tag, or attempt a direct agent commit to the main branch.
  - **Expected Result:** Valid packs pass scanner-neutral CI gates and catalog admission; runtime hydration verifies the exact pinned digest and required dependency/guard set before mounting.
  - **Failure Behavior:** Floating pins, drift, missing/digest-mismatched required companion files, or failed policy guards produce `SECURITY_DIGEST_MISMATCH` or `blocked_missing_required`; partial admission is prohibited.
  - **Method:** Integration Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §On-Demand `load_skill` Capability
- **Links:** ADR-004, RFC-003, 3.1.UR-03, 3.1.PL-11
- **Notes:** Agent-authored changes remain branch-and-PR only; runtime prompt CMSs are excluded.

### REQ-419: Skill Capability Envelope and Per-Read Reauthorization

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** `load_skill` shall load bounded digest-pinned skill slices only for an authorized caller, revalidating tenant/principal authorization and revocation before every read.
- **Verification:**
  - **Scenario:** Load a skill, revoke RBAC, change tenant scope, request a large slice, search references, and execute a capability requested by `allowed-tools`.
  - **Expected Result:** Each slice is bounded and paged, the admitted digest stays pinned for the run, `allowed-tools` activates no undeclared capability, and each tool call independently passes `CapabilityGateway`.
  - **Failure Behavior:** Revocation blocks later reads, oversized packs fail or page safely, and any script or requested capability outside the intersection is denied.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Scoped Tool Exposure & Dynamic Skill Loading; §On-Demand `load_skill` Capability
- **Links:** ADR-004, ADR-007, RFC-003, RFC-400, 3.1.PL-11
- **Notes:** Skill metadata and scripts are inert data; they never confer execution authority or elevate policy.

### REQ-420: Canonical 30-Category Taxonomy and Contract Suites

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Capability catalogs shall use the canonical 30-category taxonomy, exposing category contracts and intents for which every registered provider or synthetic/fake adapter passes deterministic contract tests.
- **Verification:**
  - **Scenario:** Register each of the 30 categories and run contract, replay, and canary-secret tests against fake/in-memory and external driver implementations.
  - **Expected Result:** Categories and common intents are provider-neutral, vendor-specific capabilities remain namespaced, and contract/egress hygiene tests pass before registration.
  - **Failure Behavior:** Unknown canonical IDs, namespace collisions, or contract/egress-hygiene failures reject registration and emit boot diagnostics.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Canonical Capability Category Taxonomy & `approval` Category Contract
- **Links:** ADR-007, ADR-011, RFC-400, CD-16, 3.4.PL-11, 3.4.UR-02
- **Notes:** Platform repositories ship no concrete first-party vendor drivers at launch; external vendor drivers live in the separate drivers repository.

### REQ-421: Boot-Frozen CapabilityRegistry Driver Registration

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Capability driver packages shall register their capability descriptors, `CredentialExchangeAdapter`s, and redaction rule manifests only through the typed `CapabilityRegistry` registration contract bound in the worker composition root (Zone D), which validates every registration at boot and freezes the registry before any worker polls or HTTP discovery starts, with:
  - no additional Backstage backend extension point beyond the fixed `runtimeStoreExtensionPoint` and `AuditLogSink` set; and
  - no runtime code, UI, or configuration path that defines, adds, or mutates registrations after boot.
- **Verification:**
  - **Scenario:** Bind valid and invalid descriptors/adapters/manifests in a worker composition root at startup, then attempt post-boot registration, runtime UI/config mutation, unresolved namespace registration, and a module that declares a new driver extension point.
  - **Expected Result:** Valid registrations compile into an immutable mapping before polling begins; post-boot and config-driven mutations are rejected; the Backstage backend exposes only `runtimeStoreExtensionPoint` and `AuditLogSink` as extension points.
  - **Failure Behavior:** Invalid registration fails boot ("fail boot, not first run"); post-boot mutation fails closed and no ambient credentials or executable closure are exposed.
  - **Method:** Integration Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Backstage Extension Points & Blueprints for Pluggable Drivers
- **Links:** REQ-401, ADR-007, ADR-011, ADR-015, ADR-019, ADR-020, RFC-001, RFC-200, RFC-400, CD-13, CD-14, 3.4.PL-10
- **Notes:** Discovery's per-driver Backstage extension points/blueprints are superseded by ADR-019 / ADR-020, which keep the Backstage extension-point set fixed to `runtimeStoreExtensionPoint` and `AuditLogSink` (CD-13); drivers execute in dedicated out-of-process workers, so registration happens in the worker composition root. Installed plugins are organization-vetted; the platform does not sandbox malicious plugin code.

### REQ-423: Server-Side and Hosted Execution Boundary

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** The capability registry shall admit only server-side typed operations, rejecting workstation, local companion, browser automation, and local-private-model capabilities.
- **Verification:**
  - **Scenario:** Register or invoke workstation, Playwright, local Ollama, local-node queue, or browser profile capabilities.
  - **Expected Result:** Descriptors are absent or registration fails; HTTP/API/catalog/typed operations remain available.
  - **Failure Behavior:** Any workstation or browser execution request is denied as out of scope with no fallback to unmanaged endpoints.
  - **Method:** Inspection
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Workstation Exclusion & Hosted Execution Boundary
- **Links:** ADR-005, ADR-011, OOS-07, OOS-08, OOS-09, 3.4.UR-06
- **Notes:** Auth walls use durable suspension, re-consent, or paste/upload fallback rather than browser sessions.

### REQ-424: Delegated Hardened Execution Environment

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Repository build, test, and script execution shall run outside the Backstage control plane in delegated hardened containers or organization-approved isolated runners that record an immutable `EnvironmentProfile`.
- **Verification:**
  - **Scenario:** Execute repository code, mutate candidate files, run a verifier, and attempt to access host credentials or uncontrolled egress.
  - **Expected Result:** Execution receives a no-ambient-credential profile, hardened filesystem/cgroup/network properties, candidate/verified digests, and an immutable image/resource/network/base-revision profile.
  - **Failure Behavior:** Bare worktree or control-plane execution is rejected; degraded isolation is audited rather than falsely presented as verified.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Run-Scoped Ephemeral Isolation, Zero Ambient Secrets & Tamper-Resistant Verification
- **Links:** ADR-011, 3.4.UR-07
- **Notes:** Platform-managed WASM/microVM fleets are out of scope; these hardening properties guide delegated runners.

### REQ-425: Predicate and Publication Separation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Predicate verification shall return typed evidence bound to candidate and verifier digests/environment that never, even when passing, authorizes publication or mutation of external state.
- **Verification:**
  - **Scenario:** Verify a candidate in an isolated runner, then attempt to publish or merge through a separate capability.
  - **Expected Result:** Evidence contains `pass|fail|error|unknown`, candidate digest, verifier version, environment profile, and observation; publication requires separately authorized gateway dispatch.
  - **Failure Behavior:** `error` or `unknown` cannot pass convergence; an agent lacking publication authority cannot publish despite passing verification.
  - **Method:** Integration Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Predicate Providers, Isolated Harnesses & Scoped Publication Tools
- **Links:** ADR-007, ADR-011, ADR-012, RFC-007, RFC-400, 3.4.UR-08
- **Notes:** Predicate providers are approved typed adapters over existing capabilities, not a new launch extension mechanism.

### REQ-426: Strict Egress, SSRF, and Destination Binding

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** HTTP capabilities shall declare explicit domain/CIDR allowlists, route through the central outbound gateway, reject taint-escalated or credential/destination mismatches, and recheck every redirect target without forwarding credentials across origins.
- **Verification:**
  - **Scenario:** Fetch allowlisted, private, DNS-rebinding, redirect-cross-origin, tainted-run, and mismatched-secret destinations.
  - **Expected Result:** Destination, SSRF, data-class, and taint policy pass before network dispatch; a tainted write promotes to mandatory approval.
  - **Failure Behavior:** Arbitrary/private/disallowed destinations and secret/destination mismatches return typed denials and emit audit evidence; no credential crosses origins.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Outbound Egress Domain Allowlists & Taint-Aware Gate Enforcement
- **Links:** ADR-008, ADR-015, RFC-004, RFC-201, 3.4.PL-03, 3.4.PL-12
- **Notes:** Drivers have zero ambient credentials and perform no unmediated network calls.

### REQ-427: Output Redaction and RBAC-Scoped Caching

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Capability data handling shall enforce redaction and RBAC-scoped caching:
  - capability arguments and results pass the shared redaction engine; and
  - capability caches key on tenant, caller RBAC scope, capability version, and normalized arguments with a bounded TTL.
- **Verification:**
  - **Scenario:** Cache a lookup for user A, attempt it as user B and tenant B, change capability version or data class, and return regulated or secret-bearing output.
  - **Expected Result:** Cross-scope cache hits are absent, `regulated` responses use no shared/insecure cache, and raw tool responses are redacted before history or LLM delivery.
  - **Failure Behavior:** Cache or redaction dependency failure fails closed for regulated content or returns a typed deny rather than a data disclosure.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §`CapabilityGateway` Post-Execution Output Redaction Gate
- **Links:** ADR-008, RFC-004, RFC-501, 3.4.UR-05.2
- **Notes:** `regulated` capability responses use scrubbed run projections or encrypted artifacts, never Redis/shared/in-memory caches.

### REQ-428: Cooperative Invocation Cancellation

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Every capability execution context shall carry a non-null `AbortSignal` that propagates cancellation to HTTP and process transports and triggers bounded teardown and cleanup.
- **Verification:**
  - **Scenario:** Cancel an HTTP operation, delegated process, streamed operation, and capability waiting for approval.
  - **Expected Result:** In-flight work receives abort promptly, HTTP/process transport tears down cooperatively, and sandbox cleanup remains deterministic.
  - **Failure Behavior:** Repeated or missing signal support fails contract validation; process escalation and cleanup complete with typed cancellation or timeout evidence.
  - **Method:** Fault-Injection Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Mandatory `AbortSignal` Contract Across `CapabilityGateway` Executors
- **Links:** ADR-007, ADR-014, RFC-002, RFC-400, 3.4.PL-02
- **Notes:** SIGTERM is sent to the child process group; SIGKILL follows after 5s (`5,000ms`) and remains bounded by the step Activity's `startToCloseTimeout`.

### REQ-429: AI SDK Schema-Only Tool Projection

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Proposed
- **Statement:** Model-facing tool assembly shall project only schema-only, policy-eligible capability descriptors with description and canonical input schema, omitting executable closures and vendor clients.
- **Verification:**
  - **Scenario:** Assemble tools for one turn and compare provider-normalized schemas against the canonical catalog input schema.
  - **Expected Result:** Only eligible capabilities appear, provider wire normalization preserves required semantics, and no executable closure or raw credential travels into model inputs.
  - **Failure Behavior:** Unsupported or lossy normalization fails provider registration or turn assembly; dispatch still validates canonical arguments.
  - **Method:** Contract Test
- **Source:** `docs/discovery/04-tool-and-capability-registry.md` — §Compiling `CapabilityDescriptor` Schemas to Vercel AI SDK `tool()` Definitions
- **Links:** ADR-007, RFC-400, 3.4.PL-13
- **Notes:** Mid-run fallback re-runs provider sanitization without replacing canonical server validation.

### REQ-430: Protocol-Generic Provider Instance and Scope Ceiling Enforcement

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The provider-instance registry shall resolve protocol-generic instances only from an operator-frozen catalog and shall enforce the instance destination ceiling, enabled state, and requested credential scope before capability dispatch or OAuth broker exchange.
- **Verification:**
  - **Scenario:** Invoke a capability or begin credential exchange with an unknown, disabled, mismatched, unconfigured, or scope-beyond-ceiling provider instance.
  - **Expected Result:** Resolution uses the verified `providerInstanceId` and frozen catalog, rejects unapproved endpoint or account targets, and passes only the catalog-approved destination and scope ceiling to dispatch or exchange.
  - **Failure Behavior:** Unknown, disabled, mismatched, or scope-expanded instances are denied with typed non-leaking evidence and never fall back to another instance or provider.
  - **Method:** Contract Test
- **Source:** `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — §2. Two-Layer `ProviderInstanceRegistry`
- **Links:** REQ-400, REQ-417, ADR-025
- **Notes:** Provider protocol dialects and custody/KMS providers remain separate from capability execution and instance-specific API destinations.

### REQ-431: Egress SecretEnvelope Isolation and Redirect Prohibition

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** `SecretEnvelope` values shall remain in execution-worker memory and shall be attachable only to trusted in-process HTTP capability drivers with a destination origin equal to the envelope destination.
- **Verification:**
  - **Scenario:** Attach an envelope to HTTP, subprocess, or mismatched-origin egress, including a redirect, SDK retry, and error-propagation path.
  - **Expected Result:** HTTP attachment succeeds only for the exact pinned origin; no envelope is serialized, passed to a subprocess, or forwarded across an origin or redirect.
  - **Failure Behavior:** Mismatched or redirected destinations fail closed and the shared redaction boundary strips credential and error details before logs, history, or model results.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md` — §Mandatory `capability-adapter` Driver Restriction
- **Links:** REQ-400, ADR-024
- **Notes:** Launch Option 1 intentionally retains short-lived raw credentials in worker memory; opaque lease and broker-mediated egress remain reserved future seams.

### REQ-432: OAuth Consent Binding and Open-Redirect Allowlist

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** OAuth consent state shall bind tenant, principal, provider instance, requested scopes, and expiration to a cryptographically random single-use nonce and shall allow post-connect return only through an operator-approved callback allowlist.
- **Verification:**
  - **Scenario:** Start consent, replay or alter state, expire it, change the tenant/principal/instance binding, or submit an external or wildcard post-connect redirect.
  - **Expected Result:** Only the matching unexpired single-use consent record is consumed, authorization endpoints come exclusively from the frozen instance catalog, and approved returns remain within the allowlisted callback set.
  - **Failure Behavior:** Replay, mismatch, expiry, or unallowlisted redirect is denied and leaves no authorization code or secret material in browser-facing logs or state.
  - **Method:** Integration Test
- **Source:** `docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md` — §1. Four-Step Handshake in `kms-envelope-custody` Mode
- **Links:** REQ-400, REQ-417, ADR-025, ADR-027
- **Notes:** Optional post-connect confirmation may improve cookie resilience but does not expand the callback allowlist or weaken state binding.

### REQ-433: Monotonic Credential Generation and Non-Enumerating Denial

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Reconnect and credential rotation shall increment a persisted connection credential generation monotonically and shall return the same sanitized denial shape for unknown and unauthorized credential identifiers.
- **Verification:**
  - **Scenario:** Rotate or reconnect a credential repeatedly, retry a stale generation, and query known and unknown connection or credential identifiers across tenants.
  - **Expected Result:** Each successful atomic rotation produces a strictly greater generation and stale or mismatched generations cannot overwrite newer custody state.
  - **Failure Behavior:** Known and unknown identifiers produce non-enumerating denials; stale CAS values and mismatched standing or tenant bindings fail closed without metadata disclosure.
  - **Method:** Replay Test
- **Source:** `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md` — §Consequences
- **Links:** REQ-400, ADR-015, ADR-021, ADR-024
- **Notes:** Generation is persisted connection credential state, not a public identifier for credential enumeration or an authorization predicate.

### REQ-434: Automated Dormant Credential Sweeper

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The credential custody subsystem shall automatically sweep and revoke credentials that remain unused beyond the operator-configured dormant-credential threshold and shall preserve a non-secret audit outcome.
- **Verification:**
  - **Scenario:** Activate credentials, leave one or more dormant for the threshold interval, then retry use and inspect the sweep audit evidence.
  - **Expected Result:** Eligible dormant credentials are marked or revoked and no live credential is used after successful sweep; sweep status and generation remain observable without secret values.
  - **Failure Behavior:** Sweep dependency or custody failure leaves credentials conservatively unusable or visibly pending and emits sanitized audit evidence instead of silently retaining live access.
  - **Method:** Drill
- **Source:** `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md` — §Consequences
- **Links:** REQ-400, ADR-021, ADR-026
- **Notes:** The exact dormant threshold is `[TBD: threshold]`; it must be deployment-configurable and covered by operator evidence rather than inferred by the sweeper.

### REQ-435: Upstream Refresh Failure Connection Status Transition

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** When upstream credential refresh fails due to revoked or expired refresh credentials (`invalid_grant` / `401`) or missing scopes (`403`), `TokenBrokerEngine` shall atomically transition the connection's persisted status to `reconnect_required` or `insufficient_permission` and emit a redacted audit event before returning `AWAITING_REAUTH`.
- **Verification:**
  - **Scenario:** Attempt refresh with upstream responses for `invalid_grant`, `401`, and `403`, then inspect the persisted connection and emitted audit evidence.
  - **Expected Result:** Revoked or expired credentials persist `reconnect_required` and missing scopes persist `insufficient_permission`; the redacted audit event records the outcome before `AWAITING_REAUTH` is returned.
  - **Failure Behavior:** Any persistence or audit failure prevents a success-shaped refresh outcome and leaves the connection conservatively unusable until it is reauthenticated or reauthorized.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — §Consequences
- **Links:** REQ-400, REQ-417, ADR-021, ADR-025
- **Notes:** Redacted audit evidence shall never contain refresh credentials, authorization-code material, upstream secret values, or raw upstream response bodies.

### REQ-436: Custody-Optional External Broker Deployment Isolation

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** When configured in `external-broker` mode, `platform-backend` and `execution-worker` shall resolve credentials through `@ai-crew-suite/token-broker-client` without deploying `apps/token-broker` or applying broker-only custody DDL (`credential_payloads`, `connector_generation_fences`, `credential_refresh_lease`).
- **Verification:**
  - **Scenario:** Deploy an `external-broker` configuration and resolve credentials for control-plane and execution-worker operations while inspecting the deployed workloads and applied database migrations.
  - **Expected Result:** Both workloads use the external broker client successfully and `apps/token-broker` plus all broker-only custody tables and lease/fence DDL are absent.
  - **Failure Behavior:** Missing external-broker configuration or broker-client resolution failure is explicit; the deployment does not start `apps/token-broker` or provision the broker-only custody DDL as a fallback.
  - **Method:** Inspection
- **Source:** `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md` — §1. Optional `apps/token-broker` and Conditional Custody Schema
- **Links:** REQ-400, ADR-015, ADR-022, ADR-026
- **Notes:** External broker implementations may provide their own custody and are not permitted to make broker-only DDL mandatory for core platform deployments.

### REQ-437: Honest Partial Revocation and Incomplete Offboarding State

- **Type:** FR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Credential custody shall prevent a disconnect or principal-offboarding result from reporting full completion until upstream grant revocation is verified and local credential purging succeeds, while persisting and surfacing explicit partial state for an unverified or failed upstream step.
- **Verification:**
  - **Scenario:** Exercise self-service disconnect, principal offboarding, and idle-credential sweeping when upstream revocation is successful, unverified, denied, timed out, or failed and when local credential purge succeeds or fails.
  - **Expected Result:** Successful upstream revocation plus successful local purge yields full completion; unverified or failed revocation persists `revocation_pending`, and unresolved local purge or incomplete offboarding persists `offboarding_incomplete` with a non-secret status reason.
  - **Failure Behavior:** Any unverified upstream revocation or failed local purge remains explicitly partial and never masquerades as disconnected or fully offboarded.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md` — §Consequences
- **Links:** REQ-054, REQ-400, REQ-642, ADR-021, ADR-026, ADR-027
- **Notes:** Self-service disconnect, principal offboarding, and idle sweeping share the same completion invariant while retaining operation-specific retry and audit evidence.

### REQ-438: Outbound Broker and OAuth Endpoint SSRF Protection

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** All credential-broker and OAuth provider HTTP requests for `tokenUrl`, `revocationUrl`, `jwksUrl`, `accountDiscovery`, and external adapters shall enforce HTTPS for non-loopback targets, exact origin or issuer pinning, `redirect: 'error'`, and pinned-DNS blocking of private, link-local, or metadata IP destinations unless explicitly operator-permitted.
- **Verification:**
  - **Scenario:** Exercise each outbound endpoint class with loopback and private targets, DNS rebinding, metadata/link-local addresses, cross-origin or issuer mismatch, redirects, and explicit private-endpoint operator configuration.
  - **Expected Result:** HTTPS and exact pinning checks pass, redirects are rejected, pinned-DNS resolution excludes prohibited addresses, and explicitly permitted private endpoints remain the only exception.
  - **Failure Behavior:** A scheme, origin, issuer, redirect, or DNS-IP-policy violation fails closed before credential or token material leaves the process.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — §Security
- **Links:** REQ-400, REQ-431, ADR-024, ADR-025
- **Notes:** Private and loopback exceptions must be explicit operator configuration rather than destination heuristics or caller-supplied workflow values.

### REQ-439: Workload-Authenticated Internal Broker Transport

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** Every `/internal/v1/*` credential-broker endpoint shall authenticate callers through a verified workload identity using mTLS or a signed short-lived workload JWT bound to an operator caller allowlist, audience, and issuer before tenant transaction entry.
- **Verification:**
  - **Scenario:** Call internal broker endpoints with a valid mTLS identity, valid workload JWT, missing or expired identity proof, unallowlisted caller, mismatched audience or issuer, and tenant-bound transaction input.
  - **Expected Result:** Only verified allowlisted workload identities may enter tenant transaction processing and valid mTLS or JWT credentials are bound to the broker's workload-authentication policy.
  - **Failure Behavior:** Missing, invalid, expired, unallowlisted, or mismatched workload identity returns a fail-closed denial before broker state or tenant mutation is accessed.
  - **Method:** Integration Test
- **Source:** `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md` — §4. Unattended Run Authority & Internal Service Authentication
- **Links:** REQ-400, ADR-021, ADR-024
- **Notes:** Broker endpoints must not accept tenant payload authority as a substitute for caller workload authentication.

### REQ-440: Regional and Sovereignty Ceiling Enforcement

- **Type:** NFR
- **Scope:** Launch
- **Scope Basis:** Confirmed
- **Statement:** The token broker and external adapters shall validate configured operator sovereignty ceilings — `allowedRegions`, `approvedIssuers`, `cloudAccountScope`, `pinnedKmsEndpoint`, and pinned provider destinations — before every outbound invocation.
- **Verification:**
  - **Scenario:** Invoke credential exchange, refresh, revocation, KMS, and external-adapter operations with matching and mismatching region, issuer, cloud-account, KMS-endpoint, and provider-destination configuration.
  - **Expected Result:** Every matching invocation remains bound to the configured ceiling and mismatched regional, issuer, account, KMS, or provider-destination values are identified before credentials or requests leave the process.
  - **Failure Behavior:** Any region, issuer, account, or endpoint mismatch fails closed and prevents outbound invocation.
  - **Method:** Fault-Injection Test
- **Source:** `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — §Security
- **Links:** REQ-400, REQ-430, REQ-436, ADR-025, ADR-026
- **Notes:** Configured ceilings must bind both the built-in broker and external adapters; runtime workflow or caller values cannot widen the operator-approved regional or destination boundary.

## 3. Contract Stubs Raised

| Stub Target (`NN subsystem-name`) | Expected Contract | Dependent REQ-### | Status (`Open` / `Resolved → REQ-###`) |
| :--- | :--- | :--- | :--- |
| `01-workflow-authoring-sdk` | Authoring shall map declared capabilities and `.requireApproval()` requirements to gateway preflight and the four-role skill/capability binding model without granting execution authority. | REQ-400, REQ-407, REQ-418 | Resolved → REQ-103, REQ-104, REQ-111 |
| `02-durable-execution-engine` | Workflow Activities shall execute gateway calls, suspend/resume approvals, re-mint credentials, apply idempotency, and carry only opaque references plus `AbortSignal` coordination. | REQ-402, REQ-407, REQ-413, REQ-428 | Resolved → REQ-202, REQ-214, REQ-215, REQ-218, REQ-222 |
| `03-agent-reasoning-runtime` | Model turn assembly shall consume schema-only projections and structured capability outcomes while performing no inline tool or policy execution. | REQ-405, REQ-406, REQ-429 | Resolved → REQ-300, REQ-310, REQ-313 |
| `05-context-memory-and-rag` | Oversize capability payloads shall claim-check to `ArtifactSink`, and capability caches/memory scope shall enforce tenant/principal/resource authorization and redaction. | REQ-411, REQ-427 | Resolved → REQ-511, REQ-515, REQ-534, REQ-538 |
| `06-backstage-control-plane` | Approval, queue, catalog-target, connection, and kill-switch surfaces shall call the gateway and CAS endpoints rather than dispatching drivers directly. | REQ-408, REQ-409, REQ-418 | Resolved → REQ-608, REQ-613, REQ-626 |
| `07-nfrs-security-observability` | Canonical `PlatformError`, audit, redaction, secret-leak, OTel, and verification guarantees shall be emitted for all gateway denials and credential/approval outcomes. | REQ-400–REQ-421, REQ-423–REQ-429 | Resolved → REQ-001, REQ-008, REQ-009, REQ-012, REQ-022, REQ-039 |

## 4. Open Questions

| ID | Question | Owner (`PO` / `NN`) | Related `SD-##` / Cap ID |
| :--- | :--- | :--- | :--- |
| `OQ-04-01` | What organization-specific approval risk thresholds should map to elevated or mandatory approval dispositions? | PO | 3.4.PL-05 |
| `OQ-04-02` | What exact inline skill-prompt length ceiling `[TBD: threshold]` should deployments configure? | PO | 3.1.PL-11 |
| `OQ-04-03` | Which tenant-configurable thresholds `[TBD: threshold]` apply to capability blast-radius budgets and per-run mutation ceilings beyond the mandatory organization policy? | PO | 3.4.UR-01 |

## 5. Source Coverage Table

| # | Discovery Heading | Line | Disposition | Mapped IDs | Rationale |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | §Discovery: 04 - Tool & Capability Registry | L1 | ADR | ADR-001, ADR-004, ADR-005, ADR-007, ADR-011, ADR-015, ADR-021 | Top-level scope is governed by the accepted tenancy, skill, execution-boundary, governance, sandbox, custody, and identity decisions. |
| 2 | §Two Distinct Configuration Mechanisms: `configurableDefaults` vs. `mandatoryPolicy` | L23 | REQ | REQ-409 | — |
| 3 | §Provider-Independent Tool IDs & Effect Classification | L32 | REQ | REQ-400, REQ-403 | — |
| 4 | §Per-Call Provider Routing & `ToolExecutor` Allow-List Enforcement | L41 | REQ | REQ-402, REQ-404 | — |
| 5 | §Scoped Tool Exposure & Dynamic Skill Loading | L53 | REQ | REQ-406, REQ-419 | — |
| 6 | §Tool Schema Rigor, Output Bounding & Deterministic Validation | L58 | REQ | REQ-405, REQ-411 | — |
| 7 | §Actionable Tool Error Payloads for LLM Self-Correction | L65 | REQ | REQ-405, REQ-411 | — |
| 8 | §Hard Approval Gates & Sandboxed Execution | L70 | REQ | REQ-402, REQ-408 | — |
| 9 | §Dry-Run Patterns, Stateful Tool Sessions & Structured Observations | L75 | REQ | REQ-407, REQ-411 | — |
| 10 | §Idempotency Key Contract for Write Tools | L82 | REQ | REQ-407 | — |
| 11 | §Tiered Autonomy by Reversibility & Blast Radius | L87 | Superseded by ADR-007 | ADR-007, RFC-400, REQ-400 | Replaced by orthogonal descriptor fields and policy-derived dispositions. |
| 12 | §Middle-Out Truncation, Headless Subprocess Guards & TOCTOU Concurrency | L98 | REQ | REQ-411, REQ-424, REQ-428 | — |
| 13 | §Hard Blocker Signals on Missing Capabilities | L105 | REQ | REQ-410 | — |
| 14 | §Predicate Providers, Isolated Harnesses & Scoped Publication Tools | L110 | REQ | REQ-425 | — |
| 15 | §Local Failure-Count Cooldowns in `ToolExecutor` | L120 | Superseded by ADR-014 | ADR-014, RFC-002 | Local Activity retry/cooldown ownership replaces gateway-only cooldown code; no direct gateway cooldown requirement is added. |
| 16 | §`ToolExecutor` Fault-Injection Seams | L127 | REQ | REQ-428 | — |
| 17 | §Independent Predicate Verifier Contract & Bound Evidence Metadata (P1) | L132 | REQ | REQ-425 | — |
| 18 | §Stable Operation Keys, Pre-Retry Reconciliation & Candidate Workspace Isolation (P4) | L145 | REQ | REQ-407, REQ-424 | — |
| 19 | §Reproducible Execution Environment Profiles & Sandbox Provisioning (P9) | L155 | REQ | REQ-424 | — |
| 20 | §Async External Operation Handles & Status Verification Contract (P13) | L169 | REQ | REQ-407 | — |
| 21 | §Four-Way Binding Enforcement & Zero Author-Privilege Inheritance | L176 | REQ | REQ-402, REQ-413 | — |
| 22 | §Downstream Authoritativeness: Platform `ALLOW` ≠ Downstream Access | L187 | REQ | REQ-402, REQ-413 | — |
| 23 | §Layered Access, Monotonic Narrowing, UI Visibility ≠ Security & Prompt Secrecy | L194 | REQ | REQ-402, REQ-412 | — |
| 24 | §Freshness, Outage & Deprovisioning Cross-Reference | L207 | REQ | REQ-414 | — |
| 25 | §Service Principals, External Caller Credentials & Revocation Windows | L211 | REQ | REQ-413, REQ-414 | — |
| 26 | §Server-Side Validation & Principal-Scoped Resolution for Plugin Slash Prompts | L224 | REQ | REQ-412 | — |
| 27 | §Just-In-Time Credential Resolution & Zero Privilege-Escalation Fallback (P14) | L236 | REQ | REQ-413, REQ-414 | — |
| 28 | §Pluggable `ToolRegistry`, Post-Boot Freeze & RBAC-Filtered Discovery | L242 | REQ | REQ-401, REQ-406 | — |
| 29 | §No Runtime Code Evaluation, Frozen Startup Registry (CD-14) | L249 | REQ | REQ-401 | — |
| 30 | §Composite Release Identity & Release Snapshots | L257 | Governed by ADR-004 / RFC-003 | ADR-004, RFC-003, REQ-418 | Release identity details also belong to Subsystem 01; capability binding is covered here by digest-pinned skills and the immutable catalog. |
| 31 | §Rollback / Promotion as a New Authorized Change | L265 | Governed by ADR-004 / ADR-007 / RFC-400 | ADR-004, ADR-007, RFC-400, REQ-401 | Promotion is a forward authorized change; execution remains governed live. |
| 32 | §Category-Grouped `ToolRegistry`, `ToolExecutionContext` & Concurrent Fan-Out | L274 | REQ | REQ-402, REQ-420 | — |
| 33 | §Semantic Equivalence, Brand Namespace Isolation & Centralized Outbound Gateway | L283 | REQ | REQ-403, REQ-426 | — |
| 34 | §Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes | L291 | REQ | REQ-410, REQ-412 | — |
| 35 | §Capability Promotion Rules, Adapter Mappings & OAuth PKCE Token Broker | L303 | REQ | REQ-403, REQ-415 | — |
| 36 | §Declarative Capability Requirements, Credential Scopes & Credential-Tier RBAC | L310 | REQ | REQ-400, REQ-412, REQ-413 | — |
| 37 | §Open Architectural Decisions to Resolve Before Build | L323 | ADR | ADR-015, ADR-021, REQ-413, REQ-414 | The questions are resolved by accepted custody and identity decisions. |
| 38 | §Recommended Tool Architecture: Option B Contract + Option C Temporal Plane | L332 | ADR | ADR-007, ADR-020, RFC-400 | The gateway architecture is accepted; standalone gateway extraction is deferred as DF-02. |
| 39 | §Domain-Grounded Pre-Execution Validation | L349 | REQ | REQ-405, REQ-410 | — |
| 40 | §Risk-Tiered Tool Policies, OBO Token Broker & Dry-Run Approval Previews | L358 | REQ | REQ-408, REQ-413 | — |
| 41 | §Deterministic Approval Floor, Action-Bound Approval Tokens & Surface-Agnostic Enforcement | L382 | REQ | REQ-408 | — |
| 42 | §Step-Up Authentication Assurance & Recency | L390 | REQ | REQ-408, REQ-414 | — |
| 43 | §Outbound Egress Domain Allowlists & Taint-Aware Gate Enforcement | L400 | REQ | REQ-426 | — |
| 44 | §Tool Output Projection, `ArtifactSink` Offloading & RBAC-Scoped Caching | L408 | REQ | REQ-411, REQ-427 | — |
| 45 | §Optimistic Concurrency Control (OCC) for State-Mutating Capabilities | L418 | REQ | REQ-407 | — |
| 46 | §Context-Aware Tool & Skill Pre-Filtering and Dynamic Schema Binding | L426 | REQ | REQ-406, REQ-419 | — |
| 47 | §Ephemeral Container / MicroVM Sandboxing & Zero-Credential Execution | L436 | Out of Scope | OOS-11, ADR-011 | Platform-managed microVM orchestration is permanently excluded; delegated hardened execution is covered by REQ-424. |
| 48 | §Zero-Knowledge Credential Broker, Destination Binding & Ephemeral Credentials | L447 | REQ | REQ-413, REQ-426 | — |
| 49 | §Four-Tier Progressive Autonomy, Blast-Radius Budgets & Reversible-First Design | L460 | Superseded by ADR-007 | ADR-007, RFC-400, REQ-400 | The four tiers are superseded by orthogonal fields and policy dispositions. |
| 50 | §API-First Ingestion Waterfall, Accessibility Snapshots & User-Isolated Browser Contexts | L480 | Out of Scope | OOS-09, ADR-005 | Browser automation is excluded; internal index, typed API, and clean HTTP fetch remain represented by REQ-426. |
| 51 | §Resilient Browser Abstraction: Pruned ARIA Snapshots, Action Caching & Token Ceilings | L501 | Out of Scope | OOS-09, ADR-005 | Historical browser abstraction only. |
| 52 | §Per-Provider Rate-Limit Smoothing, 24h Idempotency Store & Compensation Contracts | L517 | REQ | REQ-407, REQ-426 | — |
| 53 | §Human-Readable Tool Progress Templates (`statusMessage`) | L526 | REQ | REQ-411 | — |
| 54 | §Zero-Trust MCP & Skill Supply Chain: Digest Pinning, Anti-Rug-Pull Verification & Pod Isolation | L532 | REQ | REQ-418, REQ-419 | — |
| 55 | §`SHARED_CHANNEL` Capability Narrowing & Private HITL Routing | L547 | Governed by ADR-007 / ADR-021 | ADR-007, ADR-021, RFC-201, RFC-400 | Shared-channel narrowing is governed by policy and private routing; no extra 04 launch requirement is needed beyond REQ-408 and REQ-412. |
| 56 | §Shared-Channel Core Governance | L553 | Governed by ADR-007 / RFC-400 | ADR-007, RFC-400, REQ-408, REQ-412 | — |
| 57 | §Structured Tool Outcome Envelopes, Predicate Verifiers & Catalog Reality Checks | L566 | REQ | REQ-411, REQ-425 | — |
| 58 | §Post-Pause Credential Re-Minting & Pre-Condition Re-Verification | L580 | REQ | REQ-414 | — |
| 59 | §Local Companion Capabilities & Two-Sided Zero-Trust Workstation Consent | L586 | Out of Scope | OOS-07, ADR-005 | Workstation capabilities and consent machinery are never admitted. |
| 60 | §Subprocess & Sandbox Resource Quotas, Zombie Reaping & Streaming Ring Buffers | L597 | REQ | REQ-424, REQ-428 | — |
| 61 | §HTTP Captive-Portal / Corporate-Proxy Guard & Local Companion Reachability Probe | L612 | Out of Scope | OOS-07, ADR-005 | Local companion probing is excluded; HTTP auth-wall handling is centralized through the existing typed/API boundary. |
| 62 | §Pre-Flight FinOps Cost Estimation & Cloud Spend HITL Gates | L622 | Governed by ADR-009 / RFC-005 | ADR-009, RFC-005 | Cost estimation and budget enforcement are canonically owned by 07 and 02/03; capability gateway must consume their decisions. |
| 63 | §Official-API Enforcement, ToS Domain Allowlists & Human-Paced Browser Guardrails | L630 | Out of Scope | OOS-09, ADR-005 | Browser pace/automation is excluded; domain allowlists remain covered by REQ-426. |
| 64 | §Dual-Identity Attribution, External Recipient Draft-Only Downgrade & Templated Comms | L647 | REQ | REQ-402, REQ-413 | — |
| 65 | §Zero-Trust Media & Document Quarantine Pipeline | L662 | REQ | REQ-411, REQ-427 | — |
| 66 | §Capability-Level Kill Switches & Token Broker Emergency Revocation | L677 | REQ | REQ-409, REQ-413 | — |
| 67 | §Backstage Catalog Graph Hydration (`get_entity_neighborhood`) | L683 | REQ | REQ-403, REQ-426 | — |
| 68 | §System-Level Blast-Radius Locks & Deployment Freeze Pre-Checks | L693 | REQ | REQ-409, REQ-410 | — |
| 69 | §Compiling `CapabilityDescriptor` Schemas to Vercel AI SDK `tool()` Definitions | L706 | REQ | REQ-429 | — |
| 70 | §Server-Side Token Broker: Provider Adapter Contract & Supported-Auth Matrix | L711 | REQ | REQ-415 | — |
| 71 | §Account-Pinned Reconnection Guard on Paused Runs | L735 | REQ | REQ-414, REQ-417 | — |
| 72 | §`CredentialStore` Interface & KMS Envelope-Encrypted Secret Isolation | L740 | REQ | REQ-416 | — |
| 73 | §Token Refresh Coordination & Non-Atomic Rotation Recovery | L756 | REQ | REQ-417 | — |
| 74 | §Narrow Capability-Scoped Broker Contract & Service-to-Service Boundary | L774 | REQ | REQ-413 | — |
| 75 | §Per-Invocation Standing Verification & Orthogonal Write Idempotency | L790 | REQ | REQ-413, REQ-417 | — |
| 76 | §Token Broker Provider Onboarding & Runbook Gate | L796 | REQ | REQ-415 | — |
| 77 | §Token Broker Delegation Precedence & Authority-Model Boundaries | L801 | REQ | REQ-413, REQ-414 | — |
| 78 | §Trusted Run-Record Binding Against Reference Substitution | L814 | REQ | REQ-413 | — |
| 79 | §Immutable Capability Catalog, Driver Binding Registry & Gateway Mediation | L819 | REQ | REQ-401, REQ-402 | — |
| 80 | §Hybrid Auth Matrix & Two-Layer Provider-Agnostic Authorization | L837 | REQ | REQ-409 | — |
| 81 | §Canonical Capability Category Taxonomy & `approval` Category Contract | L853 | REQ | REQ-420 | — |
| 82 | §Default Driver Candidates & Base Intent Catalog | L892 | Out of Scope | OOS-14 | The Platform repository ships no concrete vendor capability drivers at V1. |
| 83 | §`artifact` & `booking` Category Capability Contracts | L929 | REQ | REQ-420 | — |
| 84 | §`communication` & `cd` Category Capability Contracts | L945 | REQ | REQ-420 | — |
| 85 | §`ci` & `documentation` Category Capability Contracts | L961 | REQ | REQ-420 | — |
| 86 | §`email` & `feature-flags` Category Capability Contracts | L978 | REQ | REQ-420 | Outbound email is gateway-mediated; inbound email is excluded by OOS-15. |
| 87 | §`finops` & `infrastructure` Category Capability Contracts | L994 | REQ | REQ-420 | FinOps arithmetic remains owned by 07/ADR-009. |
| 88 | §`incidents` & `observability` Category Capability Contracts | L1012 | REQ | REQ-420 | — |
| 89 | §`scorecards`, `security` & `scm` Category Capability Contracts | L1029 | REQ | REQ-420 | — |
| 90 | §`testing` & `ticketing` Category Capability Contracts | L1051 | REQ | REQ-420 | — |
| 91 | §`catalog` & `identity` Category Capability Contracts | L1067 | REQ | REQ-420 | — |
| 92 | §`runtime` & `api-management` Category Capability Contracts | L1086 | REQ | REQ-420 | — |
| 93 | §`customer-ops` & `databases` Category Capability Contracts | L1107 | REQ | REQ-420 | — |
| 94 | §`storage` & `event-brokers` Category Capability Contracts | L1127 | REQ | REQ-420 | — |
| 95 | §`networking` & `mlops` Category Capability Contracts | L1145 | REQ | REQ-420 | — |
| 96 | §Domain Category Aggregation & Multi-Destination Fan-Out | L1164 | REQ | REQ-420 | — |
| 97 | §Sandboxed Execution Equivalents for Host, Browser & Secret Tools | L1175 | Out of Scope | OOS-09, OOS-10, OOS-11 | Browser and platform sandbox runtimes are excluded; no host-shell-shaped launch tool is implied. |
| 98 | §On-Demand `load_skill` Capability | L1185 | REQ | REQ-418, REQ-419 | — |
| 99 | §Provider-Aware JSON Schema Sanitization, Cascade Filtering & Self-Correcting Validation | L1197 | REQ | REQ-405, REQ-406 | — |
| 100 | ↳ §How TypeBox Compares to Zod and Other TypeScript Schema Libraries | L1211 | Non-Normative Note | — | Comparative background only; RFC-400 normatively mandates the canonical Zod contract. |
| 101 | §UI `label` Metadata & Dual-Channel Result Envelope | L1219 | REQ | REQ-411 | — |
| 102 | §Pre-Execution Path Canonicalization & Post-Execution Return Normalization | L1230 | REQ | REQ-405, REQ-411, REQ-424 | — |
| 103 | §Canonical Vercel AI SDK `inputSchema` Projection | L1241 | REQ | REQ-429 | — |
| 104 | §External MCP Server Integration | L1246 | Out of Scope | OOS-03 | — |
| 105 | ↳ §1. Transport & Network Egress Security | L1251 | Out of Scope | OOS-03 | Historical MCP transport controls create no launch requirement. |
| 106 | ↳ §2. Tool-Definition Pinning and Schema Governance | L1256 | Out of Scope | OOS-03 | MCP rug-pull controls are excluded with MCP support itself. |
| 107 | ↳ §3. OAuth Binding & Token Broker Integration | L1261 | Out of Scope | OOS-03 | MCP credential forwarding is excluded. |
| 108 | ↳ §4. Untrusted Annotations & Approval Classification | L1265 | Out of Scope | OOS-03 | MCP hint trust is excluded. |
| 109 | §MCP as a Standardized Capability Protocol vs. Bespoke Drivers | L1268 | Out of Scope | OOS-03 | Native registry and bespoke typed drivers remain launch contracts. |
| 110 | ↳ §1. Role in `CapabilityGateway` Architecture | L1273 | Out of Scope | OOS-03 | No MCP protocol adapter is admitted. |
| 111 | ↳ §2. Token Custody Boundary | L1277 | Out of Scope | OOS-03 | Internal custody remains covered by REQ-413 and never by MCP gateways. |
| 112 | §MCP Server Deployment Model, Lifecycle & Auth Brokering | L1281 | Out of Scope | OOS-03 | — |
| 113 | ↳ §1. Stateless Ephemeral MCP Servers | L1284 | Out of Scope | OOS-03 | Historical deployment pattern only. |
| 114 | ↳ §2. Lazy On-Demand Connection & Capability Coverage Trade-Offs | L1289 | Out of Scope | OOS-03 | Historical MCP laziness only. |
| 115 | ↳ §3. Token Broker & Backstage OAuth Integration | L1293 | Out of Scope | OOS-03 | MCP OAuth forwarding is excluded. |
| 116 | §Per-Request Credential Injection for Stateless MCP Pools | L1297 | Out of Scope | OOS-03 | — |
| 117 | ↳ §1. Canonical Pattern: Transport-Level `Authorization` Headers | L1302 | Out of Scope | OOS-03 | MCP header injection creates no native launch contract. |
| 118 | ↳ §2. Anti-Pattern Guardrail: Never Inject Credentials into JSON-RPC `arguments` | L1306 | Out of Scope | OOS-03 | Credential secrecy is captured by REQ-413 regardless of MCP exclusion. |
| 119 | §Authoring & Composing Custom Write-Capability MCP Servers | L1310 | Out of Scope | OOS-03 | — |
| 120 | ↳ §1. Custom MCP Server Authoring Standards | L1315 | Out of Scope | OOS-03 | MCP server authoring is excluded. |
| 121 | ↳ §2. Composing Vendor Read MCPs with Internal Write MCPs | L1321 | Out of Scope | OOS-03 | MCP composition is excluded. |
| 122 | §AI SDK Tool Execution Taxonomy & Provider-Native Capabilities | L1325 | REQ | REQ-402, REQ-429 | — |
| 123 | ↳ §Cross-Provider Input Normalization & Marketplace Vetting | L1337 | REQ | REQ-405, REQ-429 | — |
| 124 | §Uniform `ctx.tools.invoke` Dispatch via `CapabilityGateway` | L1341 | REQ | REQ-402 | — |
| 125 | §Read-Only / Sandboxed Capability Guardrail inside Hypothesis Branches | L1349 | Duplicate | REQ-400, REQ-407 | Hypothesis branching policy is governed by the gateway descriptor and mutation lifecycle. |
| 126 | §Strict Logical Tenant Boundary Enforcement in `CapabilityGateway` | L1354 | REQ | REQ-402, REQ-413 | — |
| 127 | §Per-Capability Rate-Limit Proxying in `CapabilityGateway` | L1359 | Governed by ADR-009 / RFC-005 | ADR-009, RFC-005 | Rate limits, quotas, and budget semantics are consumed at gateway dispatch. |
| 128 | §Distributed Capability Circuit Breakers in `CapabilityGateway` | L1364 | Superseded by ADR-014 | ADR-014, RFC-002 | Distributed Redis breakers are rejected; gateway outcomes use canonical retry/resilience ownership. |
| 129 | §Encapsulating Internal Backstage Plugin Calls Behind `CapabilityGateway` | L1372 | REQ | REQ-402, REQ-426 | — |
| 130 | §Tenant & RBAC Enforcement on Backstage Catalog Capabilities | L1377 | REQ | REQ-402, REQ-412 | — |
| 131 | §Allowlisted Internal Plugin Discovery & SSRF Guardrails | L1382 | REQ | REQ-426 | — |
| 132 | §SSRF Host Allowlisting & Tenant Credential Isolation for `UrlReader` | L1388 | REQ | REQ-426, REQ-413 | — |
| 133 | §Capability Response Caching via Backstage `CacheService` | L1394 | REQ | REQ-427 | — |
| 134 | §Backstage Extension Points & Blueprints for Pluggable Drivers | L1400 | REQ | REQ-421 | Per-driver Backstage extension points/blueprints are superseded by ADR-019 / ADR-020; drivers register through the boot-frozen `CapabilityRegistry` in the worker composition root. |
| 135 | §Reconciling `AgentContext` Primitives into Governed Capabilities | L1410 | REQ | REQ-400, REQ-402 | — |
| 136 | §In-Memory `SecretEnvelope` & Driver-Scoped Credential Unwrapping | L1423 | REQ | REQ-413 | — |
| 137 | ↳ §Reconciliations & Hardening Notes | L1431 | Governed by ADR-015 / ADR-021 | ADR-015, ADR-021, REQ-413 | Prototype reconciliations are superseded by accepted custody and identity contracts. |
| 138 | §Secret Resolution Reconciliation | L1436 | REQ | REQ-416 | — |
| 139 | §Layered Capability Policy Resolution Cascade | L1441 | REQ | REQ-409 | — |
| 140 | §Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling) | L1450 | Out of Scope | OOS-04, ADR-002, RFC-500 | Semantic capability clustering is permanently excluded. |
| 141 | ↳ §Reconciliations & Hardening Notes | L1463 | Out of Scope | OOS-04 | Historical clustering hardening creates no requirement. |
| 142 | §Distillation Subagent Capabilities & Raw Artifact Offloading | L1467 | REQ | REQ-411, REQ-425 | — |
| 143 | §Predicate Verifiers for Stop Hooks | L1473 | REQ | REQ-425 | — |
| 144 | §Intent-Scoped Capability Narrowing | L1479 | REQ | REQ-406, REQ-412 | — |
| 145 | §Untrusted External Input Gates & Ephemeral Workspace Sandboxing | L1484 | REQ | REQ-424, REQ-426 | — |
| 146 | §Two-Phase Mutating `CapabilityDescriptor` Contracts | L1498 | REQ | REQ-407 | — |
| 147 | §`CapabilityGateway` Upstream Rate-Limit Normalization & Proactive Throttling | L1506 | Governed by ADR-014 / ADR-009 | ADR-014, ADR-009, RFC-002, RFC-005 | Canonical throttling vs. quota dispositions remain in 07 and 02. |
| 148 | §Graph-Aware Backstage Catalog & Symbol-Indexed Capabilities | L1511 | REQ | REQ-403, REQ-420 | — |
| 149 | §Fuzzy Patch Matching & Inline Post-Edit Diagnostic Hooks | L1524 | REQ | REQ-405, REQ-425 | — |
| 150 | §Canonical `CapabilityDescriptor` Schema Ingestion & MCP Schema Hygiene | L1539 | REQ | REQ-405 | MCP discovery/hygiene is excluded, but native schema registration remains governed here. |
| 151 | §Pack-Scoped Virtual Tool Cluster Registration | L1544 | Out of Scope | OOS-04 | Deterministic pack namespacing may remain, but vector clusters are excluded. |
| 152 | §`CapabilityGateway` Post-Execution Output Redaction Gate | L1551 | REQ | REQ-427 | — |
| 153 | §Typed Extension Seams, Optional UX vs. Mandatory Policy & Mediated Actions | L1558 | REQ | REQ-402, REQ-409 | — |
| 154 | §Canonical Resource-Key Metadata on Read Capabilities | L1566 | REQ | REQ-400, REQ-411 | — |
| 155 | §Three-Tier Capability Side-Effect Risk Classification | L1571 | Superseded by ADR-007 | ADR-007, RFC-400, REQ-400 | Historical enum is represented by orthogonal fields. |
| 156 | §Dual-Channel Capability Output | L1586 | REQ | REQ-411 | — |
| 157 | §Multi-Repository Sandbox Isolation & Entity-Qualified Tool Inputs | L1591 | REQ | REQ-424 | — |
| 158 | §`CapabilityGateway` Record-and-Replay Interceptor Hook | L1596 | REQ | REQ-401, REQ-402 | — |
| 159 | §Mandatory `AbortSignal` Contract Across `CapabilityGateway` Executors | L1601 | REQ | REQ-428 | — |
| 160 | §Tool-Call Self-Healing & Zod Schema-Diff Feedback Middleware | L1608 | REQ | REQ-405 | — |
| 161 | §Mandatory Provenance `trustTier` Metadata on `CapabilityDescriptor` | L1623 | REQ | REQ-400 | — |
| 162 | §Capability-Aware Follow-Up Eligibility Filtering | L1628 | REQ | REQ-406 | — |
| 163 | §Session-Start `CapabilityNegotiation` Handshake | L1633 | REQ | REQ-406 | — |
| 164 | §Capability Concurrency Partitioning & In-Batch Request Coalescing | L1638 | REQ | REQ-407 | — |
| 165 | §Non-Overridable Top-of-Cascade Kill-Switch Evaluation | L1643 | REQ | REQ-409 | — |
| 166 | §Token-Aware Chunked Reading & Line-Indexed Windows | L1648 | REQ | REQ-411 | — |
| 167 | §Typed Purpose-Specific Read Capabilities — No Shell-Shaped `kb_exec` | L1658 | REQ | REQ-405, REQ-411 | — |
| 168 | §Strict Scope Intersection, Per-Call Reauthorization & Provider Egress Gate | L1667 | REQ | REQ-412, REQ-426 | — |
| 169 | §Working Draft Capabilities: Distinct Resource-Scoped Capabilities | L1677 | Duplicate | REQ-400, REQ-402, REQ-412 | Working-Draft launch behavior is governed by Subsystem 05/06 boundaries; the registry must not confer contextual privilege. |
| 170 | §Workstation Exclusion & Hosted Execution Boundary | L1688 | Out of Scope | OOS-07, OOS-10, OOS-11, ADR-005, ADR-011 | — |
| 171 | §Run-Scoped Ephemeral Isolation, Zero Ambient Secrets & Tamper-Resistant Verification | L1698 | REQ | REQ-424, REQ-425 | — |
| 172 | §Untrusted Repo Instructions & External CLI Agents | L1706 | REQ | REQ-424, REQ-425 | — |
