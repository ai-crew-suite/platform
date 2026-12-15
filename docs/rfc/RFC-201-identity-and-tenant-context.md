# RFC-201: Tenant/Principal Identity and Credential Delegation

- **Status:** Accepted → [ADR-021](../adr/ADR-021-tenant-principal-identity-and-delegation.md)
- **RFC ID:** `RFC-201`
- **Originating Subsystem:** 02 Durable Execution Engine (BD-05 lists 02 as its expected first pass)
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs/Security/Observability. 01 (data-sensitivity routing inputs) and 03 (per-tenant model routing inputs) consume the tenant reference but don't define it.
- **Related Candidates:** BD-05 (resolves). OWN-12 (proposes the owner split). CF-05 (resolved by [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)). SD-08 (resolved by [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md); day-one providers GitHub and Atlassian (Jira/Confluence) for `user` standing). SD-01 (resolved by ADR-001; this RFC implements its tenancy contract rather than comparing tenancy models). SD-03 (resolved: PostgreSQL governed memory is a core launch dependency; this RFC supplies its verified tenant/principal scope inputs). Fills the `RunEnvelope` identity slot and answers Q13 of RFC-200. Supplies the re-consent vs. revocation inputs that RFC-002 classifies. Consumes CD-04, CD-07, CD-08, CD-09, CD-12, CD-13, CD-14, CD-17. Coordinates with BD-02 (authoritative run record and PostgreSQL governed memory/state lifecycle), BD-06 (stream authorization), BD-07 / SD-13 (policy and approval authority — **not decided here**), BD-09 (redaction), OWN-05 (audit schema), OWN-06 (child-run narrowing), SD-04 (resolved 2026-12-04: Backstage UI + headless REST/SSE + `AgentWebhookExtensionPoint`; `DF-19` / `OOS-15`), SD-09 (resolved: MCP is excluded in both directions as a permanent non-goal, §9 `OOS-03`; no MCP identity-forwarding contract is required), SD-10 (local execution), SD-14 (compliance posture, BYOK).
- **Related Capability Map IDs:** `3.1.PL-06` (tenant context only), `3.2.PL-17`, `3.4.PL-02` (tenant and run-binding checks only), `3.4.PL-08`, `3.4.UR-03` (options only), `3.5.PL-07` (scope keys only), `3.6.PL-07`, `3.6.PL-20`, `3.6.UR-07` (tenant reference only), `3.7.PL-06`, `3.7.PL-12`
- **Dependent REQ IDs:** REQ-003, REQ-009, REQ-014, REQ-016–REQ-018, REQ-100, REQ-103–REQ-105, REQ-111–REQ-112, REQ-124–REQ-127, REQ-129, REQ-131, REQ-210, REQ-215, REQ-217, REQ-225, REQ-235, REQ-240, REQ-301, REQ-306, REQ-308, REQ-315, REQ-317, REQ-322, REQ-325, REQ-327–REQ-330, REQ-402, REQ-404, REQ-406, REQ-412–REQ-417, REQ-426, REQ-503, REQ-505–REQ-506, REQ-510, REQ-515, REQ-517, REQ-523–REQ-524, REQ-527, REQ-601–REQ-603, REQ-605–REQ-609, REQ-613–REQ-615, REQ-617–REQ-635, REQ-638, REQ-640–REQ-641
- **Target ADR(s):** [ADR-001](../adr/ADR-001-single-organization-tenancy.md) (tenancy only); [ADR-015](../adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md) (Token Broker custody, `KeyProtectionProvider`, `CredentialExchangeAdapter`, custody modes; resolves SD-08, CF-05, `3.4.UR-03`); [ADR-021](../adr/ADR-021-tenant-principal-identity-and-delegation.md) (identity carrier, run-record binding, standing/anti-substitution, access-loss classification, unattended authority, and internal service authentication; resolves BD-05, OWN-12, Q1–Q17)

## 1. Problem Statement & Constraints

### 1.1 Why decide this now

Every subsystem assumes a `tenantId` and a verified principal, and most long-running work eventually calls an external system on someone's behalf. Discovery agrees on the headline rule (CD-08: no live credentials in Temporal) but leaves the contract around it undefined:

1. **What identity context crosses Temporal**, in which carrier (start args, headers, memo, search attributes, signals), and whether a worker may trust it.
2. **How an Activity attempt gets fresh, narrowly scoped authority** for a capability call, and what the Token Broker returns to whom.
3. **What happens when access changes mid-run**: expiry, upstream revocation, offboarding, RBAC loss, admin revocation.
4. **Where per-user provider credentials live**, if anywhere, and how that fits the "no vendor KMS SDKs in core" policy (CF-05 — resolved by ADR-015: pluggable `KeyProtectionProvider`, zero vendor KMS SDKs in core).
5. **Whose authority unattended work uses**: schedules, webhooks, child runs.

RFC-200 reserves a `RunEnvelope` slot for identity and an internal worker → control-plane API, and defers both to BD-05. RFC-002 defines `suspend` and `terminal` dispositions but needs BD-05 to say which access failures map to each. Passes 02, 04, 06 and 07 can't write stable requirements for runs, the gateway, consent, or audit until these are settled. Reversing them later would touch persisted workflow histories, credential stores, and public APIs.

### 1.2 Contradictions and gaps in discovery

| # | Contradiction or gap | Where |
| :-- | :-- | :-- |
| I1 | **Carrier.** Identity is propagated in Temporal headers, in the start-args envelope, and in `memo` / `searchAttributes`. None is named authoritative. Headers and memo are recorded in workflow history just like args, so "headers instead of args" doesn't reduce exposure. Search attributes are indexed for visibility queries and aren't protected by the payload codec. | 02 §Decoupled Worker Interceptors (§1); RFC-200 §2.5 `RunEnvelope`; 06 §Hardened `/execute` Flow (invariant 4); 06 §Ingress Principal Extraction |
| I2 | **References treated as proof.** Workers bind "verified identity claims" from headers. But anyone who can start or signal a workflow in the namespace can supply any header, and a reference alone doesn't prove the principal owns the run. | 02 §Decoupled Worker Interceptors vs. 04 §Trusted Run-Record Binding Against Reference Substitution |
| I3 | **Three names, three lifetimes for the grant reference.** `sessionGrantRef` (propagated per call), `oboGrantRef` (minted at start and re-minted on every resume), and `grantId` (stable connection identity). Re-minting a reference on resume means mutating durable workflow state on every wake-up. | 02 §Decoupled Worker Interceptors; 04 §Post-Pause Credential Re-Minting; 06 §OBO Identity Extraction vs. 02 §Mid-Run Access Revocation Policy |
| I4 | **Who holds the live token.** (a) The broker performs the upstream call (`executeWithGrant`); (b) the broker returns a `SecretEnvelope` that the gateway egress executor unwraps; (c) an external egress proxy injects credentials outside worker memory. | 04 §Narrow Capability-Scoped Broker Contract vs. 04 §In-Memory `SecretEnvelope` vs. 04 §Zero-Knowledge Credential Broker |
| I5 | **Who persists grants.** The Backstage control plane "owns OAuth consent flows, callback validation, and encrypted grant persistence". But decrypt rights and secret-table access are reserved for the Token Broker principal, "never Backstage frontend/API controllers or general reasoning workers". | 06 §Backstage Auth Provider Delegation; 06 §Token Broker OAuth / GitHub App Consent vs. 04 §`CredentialStore` Interface; 07 §Credential IAM Boundaries |
| I6 | **CF-05.** Environment-injected secrets only, no vendor KMS SDKs in core, vs. a KMS envelope-encrypted `CredentialStore` for runtime-created OAuth tokens. | 07 §Environment-Driven Credentials Policy vs. 04 §`CredentialStore` Interface; 04 §Open Architectural Decisions #1 |
| I7 | **Unattended refresh.** Backstage's documented provider-refresh flow keeps the provider refresh token in a browser cookie. A workflow that wakes with no browser can't use it. Discovery proposes platform custody without first establishing which delegation modes the selected providers support. | RELEASE-SCOPE `3.4.UR-03` analysis; 04 §Token Broker Delegation Precedence |
| I8 | **Access-loss state names.** `reauth_required`, `reconnect_required`, `AWAITING_REAUTH`, `AWAITING_USER_ACTION`, `TERMINATED_ACCESS_REVOKED`, `EXPIRED` describe overlapping states with different triggers. | 02 §Zero Token Persistence (P14); 02 §Non-Retryable `AuthenticationRequiredError`; 02 §Paused-Run Connection Recovery; 02 §Mid-Run Access Revocation Policy |
| I9 | **Resume trust.** Resume needs a "Token Broker-signed `reauthCompleted` signal". Temporal authorizes signals per namespace, not per run principal, so a signal can't by itself be trusted. A signing key adds a new secret without removing the need to re-check state. | 02 §Mid-Run Access Revocation Policy (item 3); 02 §Paused-Run Connection Recovery |
| I10 | **Schedule authority.** Scheduled runs use "an explicit, verified Service Principal" vs. "run under a verified `UserRef` or Service Principal" with the creator attributed. Attribution and authority are conflated. | 02 §Non-Nullable Principal Propagation; 06 §Mandatory `httpAuth` Identity Resolution vs. 07 §Autonomous Schedule Governance (P11); 07 §Principal Attribution for Scheduled Agent Runs |
| I11 | **Backstage tokens from out-of-process workers.** `ctx.auth.getPluginRequestToken()` is served by the Token Broker, an internal minting endpoint, or workload OIDC. An internal permission bridge accepts "Token Broker service tokens" and evaluates permissions "on behalf of" the run's actor. It isn't established that Backstage supports evaluating a user's permissions without that user's credentials. | 02 §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`; 06 §Internal Backstage Policy Evaluation Bridge; 06 §Ingress Principal Extraction |
| I12 | **Key-version binding.** The credential record binds `kmsKeyVersion` into AEAD associated data while also promising re-wrapping without re-authentication. Re-wrapping changes the key version, which would invalidate the binding. | 04 §`CredentialStore` Interface (item 2); RELEASE-SCOPE `3.4.UR-03` analysis |
| I13 | **Tenant was undefined (resolved).** Backstage has no native tenant concept, and the original proposals carried `tenantId` without defining it. ADR-001 now fixes the single-organization administrative-boundary model and this RFC's resolver obligations. | RELEASE-SCOPE §5 SD-01; ADR-001; 04 §Strict Logical Tenant Boundary Enforcement; 07 §Regulatory Data Governance, Cryptographic Tenant Isolation |

### 1.3 Non-negotiable invariants (inputs, not decided here)

| Ref | Invariant |
| :-- | :-- |
| CD-04 | All non-deterministic I/O, including credential acquisition and permission checks, runs in Activities. |
| CD-07 | The control plane uses `httpAuth`, `PermissionsService`, no anonymous fallback, and fail-closed denials. |
| CD-08 | No raw secrets or live credentials in workflow state, Temporal history, checkpoints, or telemetry. Only opaque references cross. |
| CD-09 | Standard OpenTelemetry; no bespoke tracing hooks. |
| CD-12 | Provider IDs are open strings; core never switches on provider identity. Provider-specific auth lives in adapters. |
| CD-13 / CD-14 | Fixed extension points; invalid configuration or registration fails boot. |
| CD-17 | Launch tools and external integrations use the platform-native tool/capability registry, driver abstractions, and Temporal Activity model; MCP is excluded in both directions as a permanent non-goal (resolved SD-09 / RELEASE-SCOPE §9 `OOS-03`). |
| ADR-001 | One installation represents one organization by default. `TenantRef` is a required, non-empty opaque administrative boundary resolved server-side; multi-organization SaaS is out of scope. |
| SD-03 (resolved) | PostgreSQL governed memory is a core platform dependency at launch. Its governed cross-run long-term memory ships alongside session/checkpoint state and stateless RAG; all PostgreSQL governed memory operations and storage partitions enforce the verified tenant and applicable principal/scope boundaries. |
| P14 (§5 table) | Just-in-time credential resolution, a `reauth_required` pause with verified resume, **no fallback to broader credentials**, and separate audit facts for actor, credential standing, and approval. |
| RFC-001 (Accepted → [ADR-019](../adr/ADR-019-portable-core-and-controlled-middleware.md)) | Identity-reference propagation is a Lane 3 infrastructure interceptor from a closed platform list. Lane 1 (author middleware) can't obtain credentials. |
| RFC-002 (Accepted → [ADR-014](../adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md)) | Each attempt re-mints credentials and re-checks standing and RBAC; a retry never reuses a token. Principal-specific auth failures are `suspend` or `terminal`, never failover or cooldown. |
| RFC-200 (Accepted → [ADR-020](../adr/ADR-020-control-plane-and-worker-topology.md)) | The control plane and workers are separate composition roots. Workers reach the control plane only through a service-authenticated internal API, called from Activities, that authorizes the **run's** principal and tenant, not the worker's identity alone. |

RFC-001 (Accepted → ADR-019), RFC-002 (Accepted → ADR-014) and RFC-200 (Accepted → ADR-020) are accepted; §2.5, §2.6 and §2.12 are aligned with their contracts, and any future contract change requires re-checking those sections.

### 1.4 Scope

| In scope (this RFC defines) | Out of scope (owner) |
| :-- | :-- |
| Identity vocabulary: tenant reference, principal, initiator, attributed actor, standing, connection | Canonical tenancy model and administrative-boundary meaning (ADR-001, resolved SD-01) |
| Which identity fields may cross Temporal, in which carrier, and how workers verify them | Run-state enum and the authoritative run record's storage (BD-02) |
| Ingress resolution and admission-time identity binding | Which permissions exist and who authors approval policy (SD-13, governance RFC / BD-07) |
| Token Broker port, standing modes, anti-substitution, custody modes, account pinning | Day-one providers and refresh-token custody approval — resolved by ADR-015 |
| `CredentialStore` / `KeyProtectionProvider` ports, the CF-05 reconciliation (resolved by ADR-015), and the `CredentialExchangeAdapter` extension contract | Workflow payload and checkpoint encryption policy (`3.7.PL-13`, BD-09) — this RFC only keeps the seams distinct |
| Access-loss classification, revocation semantics, and verified re-consent | Stream framing and replay (BD-06); approval state machine (OWN-04) |
| Unattended authority for schedules, webhooks, and child runs | Child-run capability narrowing (OWN-06 / governance) |
| Internal service authentication for worker → control plane and worker → broker | Audit record schema (OWN-05); this RFC lists the identity facts it must carry |
| The identity half of anti-IDOR checks | Redaction of identity data in payloads (BD-09) |
| — | Channel account linking (resolved SD-04 via `AgentWebhookExtensionPoint` + headless REST/SSE; `DF-19` / `OOS-15`); MCP identity forwarding is permanently excluded under resolved SD-09 / RELEASE-SCOPE §9 `OOS-03` (not a post-launch commitment); local companion credentials (SD-10) |

## 2. Proposed Architecture & Shared Contracts

Everything in this section is accepted by [ADR-021](../adr/ADR-021-tenant-principal-identity-and-delegation.md), incorporating the accepted tenancy invariants imported from ADR-001 and the Token Broker custody / credential-exchange contracts accepted by ADR-015 (§2.6–§2.10, §2.14: `TokenBroker`, `CredentialExchangeAdapter`, `CredentialStore`, `KeyProtectionProvider`, custody modes). Recommended options in §3 are normative; rejected options are recorded for traceability.

### 2.1 Vocabulary

| Term | Meaning | Example |
| :-- | :-- | :-- |
| **Tenant reference** (`TenantRef`) | Required, non-empty, opaque identifier of the administrative isolation boundary a run belongs to within one organization's installation (ADR-001). | `default` |
| **Principal** | A verified identity the platform recognizes: a Backstage **user** entity, or a registered, tenant-scoped **service principal**. | `user:default/alice`; `service:catalog-hygiene` |
| **Initiator** | The principal that caused the run. Immutable for the run's lifetime. Used for attribution and as the default authority. | Alice clicking "Run" |
| **Attributed actor** | A human recorded alongside a service principal when the service acts for them (`service+actor`). Attribution, not authority. | Schedule owner |
| **Standing** | The authority a single capability call executes under: `user`, `service:<scope>`, or `service+actor`. Declared by the capability and selected by policy, per call. | `scm.pullRequest.create` under `user` |
| **Connection** | A non-secret, durable record of one delegated grant: tenant, principal, provider instance, pinned provider account, granted permissions, custody mode, status. Identified by a stable `connectionId`. | Alice's GitHub Enterprise account |
| **Credential** | Live secret material (access token, refresh token, signed request). Exists only inside the broker or, briefly, inside one Activity attempt. Never a reference. | `ghu_…` |

Three distinctions run through the rest of this RFC:

- **Attribution vs. authority.** Recording who caused something never grants authority. Authority is re-evaluated at each use.
- **Reference vs. proof.** A reference in history or a header says which run, principal, or connection is meant. It never proves the caller may use it (§2.5).
- **Connection vs. credential.** Workflows bind to stable connections. They never hold or re-mint credential handles (resolves I3).

### 2.2 Tenant reference and ADR-001

[ADR-001](../adr/ADR-001-single-organization-tenancy.md) resolves SD-01: a single Backstage installation represents a single organization by default. `tenantId` / `TenantRef` is nevertheless mandatory and is a non-empty, opaque string identifying an administrative isolation boundary within that deployment. Standard installations resolve it to `"default"`; enterprise configurations may map it to a business unit, subsidiary, or regulated-domain namespace. Multi-organization SaaS and multiple mutually untrusted organizations with separate IdPs are explicitly out of scope.

The control plane resolves `TenantRef` at ingress through a `TenantResolver` port, using only verified Backstage identity/context: verified user entity claims, group membership, or Catalog namespace mapping. Caller-supplied tenant or user IDs in bodies, raw headers, or query strings are ignored for authority (`ANALYSIS_ANYTHING_LLM.md` §5 and §9 make the same point). The `"default"` boundary comes from trusted server configuration, not from a missing or forged client value. Resolution failure or an empty result is a denial, not a default.

The same resolved value keys every run, connection, store, cache, and audit record. Every PostgreSQL governed memory memory namespace, vector partition, and retrieval/extraction operation enforces `tenantId` and applicable `principalId` / scope boundaries through PostgreSQL RLS or composite partition keys; unscoped or cross-boundary access is denied. Token Broker encryption and connection scopes use `(tenantId, principalId)`; Temporal carries `tenantId` as an indexed search attribute and derived context header for quotas, rate limiting, and provider/driver routing. These carriers propagate claims and references only—the authoritative run-record binding in §2.5 remains the proof.

### 2.3 What may cross Temporal

This table is the core of the contract. It extends CD-08 with explicit per-carrier rules.

| Field | Start args (`RunEnvelope`) | Activity / workflow headers | Signals | Search attributes | Memo | Activity results / state | Logs and spans |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| `runId`, `TenantRef` | ✅ authoritative | ✅ derived copy | ✅ | ✅ | ✅ | ✅ | ✅ |
| Initiator / attributed actor (entity refs) | ✅ authoritative | ✅ derived copy | — | ❌ (Q12 resolved: entity refs excluded) | ❌ (Q12 resolved: same minimization as search attributes) | ✅ refs only | ✅ refs only |
| Trigger (kind, `scheduleId`, `integrationId`, `deliveryId`) | ✅ | ✅ | — | ✅ | ✅ | ✅ | ✅ |
| Connection bindings (`connectionId`, `providerInstanceId`, standing) | ✅ | ✅ derived copy | ✅ (`connectionId` only) | ❌ | ❌ | ✅ | ✅ |
| Pinned `providerAccountId`, account login | ❌ (broker metadata only) | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Display name, email, group membership | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ as authority; ✅ as a dated attribution snapshot if 07 allows | ❌ (entity refs only) |
| Backstage user or service tokens | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Provider access / refresh tokens, auth codes, PKCE verifiers, OAuth `state` nonces, client secrets | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| DEKs, wrapped keys, `SecretEnvelope` instances, per-attempt attestation tokens | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

Rules:

1. **One authoritative carrier.** `RunEnvelope.identity` (start args) is authoritative. Headers carry a derived copy so the Lane 3 interceptor (RFC-001) can bind context without parsing args. Headers are recorded in history too, so they get exactly the same content rules (resolves I1).
2. **Immutable for the run.** `RunIdentity` never changes after admission, including across `continueAsNew` and child runs (§2.11). Reconnecting an account doesn't change the binding (§2.10), so no state mutation is needed on resume.
3. **Search attributes are the most exposed carrier.** They're readable by anyone with namespace visibility access and aren't codec-encoded. Restrict them to `runId`, `TenantRef`, trigger, and definition fields only (Q12 resolved: entity refs, connection IDs, and other identity data are excluded from search attributes and memo; they appear only in `RunEnvelope.identity` and the authoritative run record).
4. **Codec server access reveals identity references.** Operators decoding payloads see entity refs and connection IDs. That's acceptable only because no credential is present; codec-server access controls stay with 07 §Temporal Codec Server Access Controls.
5. **Enforced, not just documented.** A boundary validator rejects any `Partial<TState>` delta, signal, or Activity result containing a `SecretEnvelope` or a value matching credential detectors (02 §Checkpoint & State-Patch Secret Rejection Guard; 07 §Ephemeral Secret Envelopes & Zero-Token Serialization Guardrails). Detection rules come from BD-09.

### 2.4 Ingress resolution and admission binding (06)

On every run start, signal, approval, resume, and stream subscription:

1. `httpAuth.credentials(req)` yields a verified user or service principal. No anonymous fallback (CD-07).
2. `userInfo` supplies `userEntityRef` (and ownership refs, used only for attribution and for the immediate authorization decision).
3. `TenantResolver` yields `TenantRef` (§2.2).
4. The control plane authorizes the action through the policy port. Which policy engine answers is SD-13's decision.
5. **For starts:** the control plane writes the authoritative **run record** with `RunIdentity` *before* calling `startWorkflow`, using the same `runId` (idempotent). Storage belongs to BD-02. This record is the anchor that workers verify against (§2.5).
6. The control plane starts the workflow with `RunEnvelope.identity` set from the same values.

Service principals for schedules and webhooks are provisioned objects (configuration or an admin API), scoped to a tenant and to declared capability scopes. A missing or unregistered service principal fails boot or fails admission (CD-14), never defaults.

### 2.5 Propagation and per-attempt binding (02)

```text
Workflow (deterministic)
  └─ holds RunEnvelope.identity (references only); never calls the broker
Activity attempt
  ├─ Lane 3 interceptor: read header copy → compare with envelope fields passed in input → bind to StepExecutionContext
  ├─ Gateway pre-check (Activity): load run record for runId → verify tenant, initiator, connection bindings match
  ├─ Standing + RBAC + tenant/target checks (policy port; SD-13 decides the engine)
  ├─ TokenBroker.acquire(intent) → in-memory SecretEnvelope bound to one destination
  └─ attempt ends → envelope discarded; nothing credential-shaped returned
```

**References are claims; the run record is the proof (resolves I2).** Before any credential is resolved, the gateway loads the run record and checks that `runId`, `TenantRef`, initiator, and the requested `connectionId` all match what the control plane recorded at admission (04 §Trusted Run-Record Binding). A workflow started directly against Temporal, without a run record, can't obtain credentials: the check fails closed with a `terminal` disposition and a security audit event.

The check also confirms the run is in a state where a capability attempt is plausible (not terminal, not cancelled). Run-record reads may be cached for the life of one attempt, never across attempts.

**Determinism.** All identity checks, permission evaluations, and credential acquisitions run in Activities (CD-04). Replay never re-acquires a credential; it replays the attempt's recorded, credential-free result. Router and predicate code never sees identity beyond the immutable envelope.

### 2.6 Per-attempt authority: the Token Broker contract (04)

```mermaid
sequenceDiagram
    autonumber
    participant U as User (browser)
    participant CP as Control plane (06)
    participant RR as Run record (BD-02)
    participant T as Temporal
    participant W as Activity attempt (02)
    participant G as CapabilityGateway (04)
    participant B as Token Broker (04)
    participant P as Provider
    U->>CP: POST /execute (Backstage token)
    CP->>CP: httpAuth → principal · TenantResolver → TenantRef · authorize start
    CP->>RR: write run record (RunIdentity)
    CP->>T: startWorkflow(RunEnvelope{identity}) — references only
    T->>W: Activity task (header copy of identity refs + traceparent)
    W->>W: Lane 3 interceptor binds identity
    W->>G: invoke(capabilityId, args)
    G->>RR: verify run binding (tenant, initiator, connectionId)
    G->>G: standing · RBAC (policy port) · tenant/target checks
    G->>B: acquire(CredentialIntent)
    B->>B: connection status · account pin · permissions · destination binding
    B-->>G: SecretEnvelope (in memory, short-lived)
    G->>P: request; credential injected at egress
    G-->>W: shaped, redacted result (no credential)
    Note over W,G: SecretEnvelope discarded when the attempt ends
```

**Intent-bound port.** The broker exposes no "get user token" API. Callers submit a `CredentialIntent` naming the run, operation, capability, standing, connection, destination, and required permissions (§2.14). Before decrypting or refreshing anything, the broker checks:

1. The intent's tenant matches the connection's tenant (cross-tenant → `denied`, security audit).
2. The connection belongs to the intent's principal and is bound to this run (run-record check, §2.5).
3. The connection's status is usable and its granted permissions cover the capability's declared minimum (04 §Server-Side Token Broker: Provider Adapter Contract & Supported-Auth Matrix, item 3).
4. The destination matches the connection's `providerInstanceId` and the capability's allowed origins (04 §Zero-Knowledge Credential Broker, Destination Binding & Ephemeral Credentials, item 2).
5. Standing is permitted for this capability and caller (policy port; the rule source is SD-13's decision).

**What the broker returns.** A `SecretEnvelope` usable only by the gateway's egress executor (`HttpConnector` or a governed `NativeAdapter`) for the bound origin, until it expires or the attempt ends, whichever is first. It serializes and inspects to a redacted marker; it uses true private fields rather than global symbols (04 §In-Memory `SecretEnvelope`, reconciliation notes). Who physically holds the token is Decision B (§3).

**Refresh coordination stays inside the broker.** Proactive refresh before expiry, PostgreSQL `generation` CAS fencing, crash handling for single-use rotating refresh tokens, and transient vs. terminal classification follow 04 §Token Refresh Coordination. None of this is visible to workflows. The built-in broker's CAS and `LocalNodeCryptoKeyProvider` path is intended for development and single-instance deployments; horizontally scaled or compliance-sensitive deployments use `external-broker` mode.

**Broker vs. idempotency.** A fresh credential never deduplicates a write. Idempotency stays with RFC-002's operation key and ledger (04 §Per-Invocation Standing Verification & Orthogonal Write Idempotency).

### 2.7 Standing modes and anti-substitution

| Standing | Authority | Typical use | Required declarations |
| :-- | :-- | :-- | :-- |
| `user` | The principal's own delegated grant on a connection | Writes that must be limited by the user's provider permissions | Capability declares `user` support; connection exists and is bound to the run |
| `service:<scope>` | A registered service identity (for example a GitHub App installation) | Background reads, catalog hygiene | Capability declares `service` support; policy explicitly authorizes this caller for this service-backed action |
| `service+actor` | Service identity, with the human recorded as attributed actor | Actions the org wants performed as the app but attributable to a person | Both of the above, plus actor attribution in audit |

Rules:

- **Standing is chosen per call by declaration and policy, never by failure.** If `user` standing fails for any reason, the result is an access-loss outcome (§2.10). It never becomes `service` (P14; 04 §Just-In-Time Credential Resolution; 04 §Token Broker Delegation Precedence).
- **The capability declares; policy narrows.** A descriptor's `standing` lists what it supports; policy decides what this caller may use. The effective set can only shrink (governance RFC).
- **Standing is part of cache identity.** Capability response caches key on tenant, principal or service scope, and connection (04 §Recommended Tool Architecture, two-tier caching; 04 §Capability Response Caching via Backstage `CacheService`).
- **Platform model credentials are not standing.** Model provider keys are deployment credentials selected by credential profile (RFC-002 §2.8). Tenant-supplied provider keys (`3.6.UR-07`) are runtime-managed secrets under §2.9 with service standing, scoped to the ADR-001 administrative boundary and principal (Q15 resolved).

### 2.8 Custody modes (resolved by ADR-015)

How a long-running, browser-less attempt gets a fresh user credential depends on the provider and the deployment. The broker supports these modes per **provider instance**, declared by the provider adapter (04 §Server-Side Token Broker: Provider Adapter Contract) and enabled by operator configuration:

| Mode | Who holds long-lived material | Works unattended? | Discovery |
| :-- | :-- | :-- | :-- |
| **M1 — External broker (`external-broker`)** | Customer's IdP / broker (for example RFC 8693 token exchange) | Yes, if the broker supports it | 04 §Token Broker Delegation Precedence (Mode 1) |
| **M2 — Ephemeral interactive (`ephemeral-interactive`, default)** | Nobody; only short-lived tokens from an active session | No. On expiry the run suspends for re-consent. | Same section (Mode 2) |
| **M3 — Service identity (orthogonal standing axis, not a custody mode)** | Deployment (static secret, for example a GitHub App private key) | Yes, but only for `service` / `service+actor` standing | Same section (Mode 3) |
| **M4 — KMS envelope custody (`kms-envelope-custody`, opt-in)** | Platform `CredentialStore`, KMS envelope-encrypted | Yes | 04 §`CredentialStore` Interface |

**Decision (ADR-015; SD-08 resolved):** the three deployment-configured custody modes are `ephemeral-interactive` (default when server-side refresh storage is disabled), `kms-envelope-custody` (approved opt-in server-side custody), and `external-broker` (optional enterprise OIDC / token-vault adapter), configured via `app-config.yaml` / `config.d.ts` (`3.6.PL-11`). Discovery §2.8 modes M1–M4 map as shown above; `service` standing (M3) is an orthogonal axis. The original recommendation, retained for traceability:

1. Launch default: **M2 + M3.** No platform custody of user refresh tokens unless explicitly enabled.
2. **M1** where a launch customer already has a broker that supports the selected providers.
3. **M4** only as an explicit operator opt-in per provider instance, after SD-08 approves it, and only with the isolation tier from Decision B.
4. Before committing to M4, run the spike in RELEASE-SCOPE `3.4.UR-03`: one GitHub user-credential flow on our Backstage version, paused past token expiry and resumed with the browser closed (Q4).

The cost of this default is real: with M2, any run that waits longer than the provider's access-token lifetime (for example across a multi-day approval) suspends for re-consent before its next user-standing write. That's honest but adds friction. Decision C (§3) records the alternatives.

### 2.9 Credential storage and key protection (CF-05 — resolved by ADR-015)

CF-05 compresses three different seams. This RFC keeps them separate:

| Seam | Material | Mechanism | Who may decrypt |
| :-- | :-- | :-- | :-- |
| **Static deployment secrets** | OAuth client secrets, GitHub App private keys, model API keys, local root keys | Environment / `rootConfig` injection (07 §Environment-Driven Credentials Policy; 06 §Backstage `rootConfig` Secret Resolution). Never in the database. | The process they're injected into |
| **Runtime-created provider credentials** (M4 only) | Per-user refresh and access tokens | `CredentialStore` (metadata and ciphertext separated) + `KeyProtectionProvider` envelope encryption | The broker's custody workload only |
| **Workflow payloads and checkpoints** | Encrypted Temporal payloads, checkpoint fields | Payload codec / `StateSerializer` (`3.7.PL-13`) | Workers and authorized codec servers |

**Reconciliation of CF-05 (ADR-015):**

- Keep "no vendor KMS or secret-manager SDKs in **core** packages". Vendor SDKs (AWS KMS, Vault/OpenBao Transit, GCP KMS, Azure Key Vault) live only in adapter modules registered through a fixed security-driver extension point (CD-13).
- Narrow "environment injection is the only mechanism" to static deployment secrets. Runtime-created per-user credentials can't reasonably be deployment-injected. This amends a 07 standard and needs 07 sign-off (Q6).
- Payload/checkpoint encryption and credential encryption may share the `KeyProtectionProvider` **port**, but never keys, key purposes, or decrypt permissions (RELEASE-SCOPE `3.4.UR-03` recommendation 1).
- Built-in `LocalNodeCryptoKeyProvider` (`node:crypto` AES-256-GCM + HKDF, zero external dependencies) is enabled by default in `development`/`test` and gated behind explicit opt-in (`allowLocalMasterKeyInProduction: true`) for single-node / air-gapped Kubernetes Secret deployments. Production use requires the flag and is disclosed as weaker isolation, because the KEK sits in process memory; otherwise boot fails (CD-14). Cloud/enterprise KMS implementations (AWS KMS, GCP KMS, Azure Key Vault, HashiCorp Vault / OpenBao Transit) ship strictly as optional Backstage backend infrastructure modules, never as Subsystem 04 agent tools. Every DEK unwrap emits a secret-free `AuditLogSink` event (`token.dek.unwrapped`, RFC-004).

**Record layout (M4).**

- `connections` (metadata): `connectionId`, `TenantRef`, principal, `providerId`, `providerInstanceId`, pinned `providerAccountId`, custody mode, granted permissions, status, `generation`, timestamps. Readable by the control plane for status UIs; still access-controlled.
- `credential_payloads` (ciphertext): AES-256-GCM ciphertext, nonce, tag, wrapped DEK, KEK identifier and version **as metadata**. Readable only by the custody workload.

**Associated data (resolves I12).** Bind `(TenantRef, connectionId, principal, providerInstanceId, purpose, generation)` into the payload's AEAD associated data. Do **not** bind the KEK version there. Re-wrapping replaces only the wrapped DEK; the DEK and therefore the payload ciphertext stay valid. The key provider binds its own KEK identifier into the wrapped-key envelope.

**Per-tenant key domains.** `KeyContext` always carries `TenantRef`, and KMS encryption contexts, DEKs, and OAuth/PAT connection IDs are scoped to `(tenantId, principalId)` as required by ADR-001. Adapters may map the boundary to a per-tenant key (BYOK, if SD-14 includes it) or derive per-tenant keys from a shared root. Q13 resolved: distinct physical per-tenant keys are optional (BYOK seam aligned with DF-13 / ADR-008), not mandatory at launch. Encryption complements, never replaces, query-level tenant predicates (07 §Regulatory Data Governance, Cryptographic Tenant Isolation).

**Consent and persistence ownership (resolves I5).** The control plane (06) owns the consent UI, the authorize and callback routes, and callback binding (§2.10). At callback it hands the authorization code and PKCE verifier to the broker over the internal API and never persists or decrypts credentials itself. The broker exchanges the code, pins the account, and stores the result. "Encrypted grant persistence" moves from 06 to 04. **OAuth/re-consent callback revision pinning (normative, additive; ID and scope unchanged):** every pending OAuth/re-consent flow MUST be bound to `(tenantId, principalId, connectorId, connectorRevisionDigest, requestedScopes, callbackNonce, expiresAt)`. On callback — and again on workflow resume — the broker/control plane MUST re-verify current `PermissionsService` access for that principal against that connector, and reject the callback/resume with `flow_mismatch` (nonce/principal binding no longer matches the pending flow), `connector_changed` (the connector definition or endpoint changed mid-flow, i.e. `connectorRevisionDigest` no longer matches), or `expired` (`expiresAt` passed) if the connector definition/endpoint or principal access changed mid-flow. A rejected callback/resume MUST NOT mint or refresh credentials and MUST NOT resume the suspended run.

### 2.10 Access loss, revocation, and re-consent (`3.2.PL-17`, `3.6.PL-20`)

**Classification.** The broker or gateway reports access problems as typed outcomes. RFC-002 maps them to dispositions. State names are proposals; the run-status enum belongs to BD-02 / BD-06 (resolves I8 by giving one name per meaning).

| Condition | Detected by | Outcome | RFC-002 disposition | Run effect |
| :-- | :-- | :-- | :-- | :-- |
| Access token near expiry, refresh succeeds | Broker | Transparent | — | None |
| Broker, KMS, credential store, or policy service unavailable | Broker / gateway | Dependency failure | `retry` (with dependency) | Retries per policy; **never** "allow", never fallback |
| Refresh rejected (`invalid_grant`), upstream grant revoked, scopes downgraded, M2 token expired, or user disconnected the account | Broker | `access_lost` (recoverable) | `suspend` | `AWAITING_REAUTH` with TTL **7 days (`168h`)** default, configurable `1h`–`30d` (human-suspension ceiling; within ADR-020's `35d` version retention); user notified |
| Connection lacks permissions the capability needs | Broker | `access_lost` (`insufficient_permission`) | `suspend` | `AWAITING_REAUTH`; consent asks only for the missing permissions |
| Principal disabled or offboarded; principal loses permission to continue this run | Gateway (standing / RBAC check) | `terminal` (`access_revoked`) | `terminal` | Run ends; pending approvals cancelled; audit record |
| Tenant disabled | Gateway | `terminal` | `terminal` | Same |
| Admin or security revocation of a connection | Broker | `access_lost` (`admin_revoked`) / `terminal` (`security_revoked`) | `suspend` / `terminal` | Q8 resolved: `security_revoked` → `terminal` (`access_revoked`, pending approvals cancelled); `admin_revoked` (routine admin disconnect) → `suspend` in `AWAITING_REAUTH` |
| Run binding or tenant mismatch | Gateway / broker | `denied` | `terminal` | Security audit event; never retried |
| `AWAITING_REAUTH` TTL elapses | Workflow timer | — | — | Run ends with `reauth_expired`; UI cards updated |

**Verified resume (resolves I9).** The resume signal is untrusted input; it only says "go and check".

1. The user reconnects through the connection flow (06). The broker verifies the callback resolves to the **same tenant, principal, `providerInstanceId`, and pinned `providerAccountId`**, and that the pending flow's revision pin `(tenantId, principalId, connectorId, connectorRevisionDigest, requestedScopes, callbackNonce, expiresAt)` still matches the current connector definition and the principal's current `PermissionsService` access — rejecting with `flow_mismatch`, `connector_changed`, or `expired` otherwise. A different account is rejected with `ACCOUNT_MISMATCH_ON_RECONNECT` and the run stays suspended (04 §Account-Pinned Reconnection Guard).
2. The broker updates the existing connection in place (`generation` + 1). The `connectionId` doesn't change, so the run's binding doesn't change.
3. The control plane signals the run with `{ connectionId, consentRef }` — references only.
4. The workflow runs a **verification Activity** that re-reads the connection from the broker and re-checks the principal's standing and run-level authorization. Only `verified` resumes execution. Any other result keeps the run suspended or ends it per the table above.

This removes the need for a broker signing key and is robust to forged or replayed signals. Decision E (§3) records the signed-signal alternative.

**Re-check after resume.** The next capability attempt acquires a fresh credential and re-checks pre-conditions as usual (04 §Post-Pause Credential Re-Minting & Pre-Condition Re-Verification). Whether an approval granted before the pause still applies is validated under RFC-400 / ADR-007 by a CAS (compare-and-swap) check on the approval digest and generation: resume proceeds only if the approval record is unchanged, unexpired, and the approver still holds standing; any mismatch requires fresh approval (Q16 resolved).

**Revocation latency, stated honestly.** Revocation takes effect at the next broker call or standing check, which happens on every attempt. An attempt that already holds a credential can finish its in-flight request, bounded by the attempt timeout and the token's lifetime. Cutting off an in-flight request needs either provider-side revocation or an egress proxy that holds the credential (Decision B, option B3). The "Revoke Agent Credentials" break-glass control (04 §Capability-Level Kill Switches & Token Broker Emergency Revocation) therefore: marks affected connections `revoked`, invokes provider revocation where the adapter supports it, and blocks new acquisitions immediately. Kill switches that stop dispatch belong to `3.4.PL-09`.

**Standing and RBAC freshness (Q14 resolved).** `write`/`destructive` capabilities use a `0s` cache TTL (fresh evaluation on every attempt). `read` capabilities may use a bounded `30s` cache TTL, configurable `0s`–`60s`, keyed strictly by `(tenantId, principalId, capabilityId, standing, connectionId)`, never shared across tenants, and invalidated immediately on revocation or offboarding.

### 2.11 Non-interactive runs: schedules, webhooks, child runs, channels

Every run has an explicit initiator. Unattended runs never get an implicit identity (resolves I10).

- **Schedules.** Each schedule declares an `executionPrincipal`, recorded with the schedule's creator (07 §Principal Attribution for Scheduled Agent Runs):
  - *Owner:* the run's initiator is the schedule owner. The owner's standing and run-level permission are re-checked **at each fire** (admission) and each attempt. User-standing capabilities work only if the owner's connections support unattended use (M1 or M4). Under M2 the run suspends for re-consent.
  - *Service principal:* a registered service principal the owner is authorized to use. The owner is the attributed actor (`service+actor`). User-standing capabilities are unavailable.
  - Q9 resolved: offboarding the owner **pauses** the schedule; it never silently continues or transfers under another identity. Resuming or transferring to an admin-selected principal requires explicit re-authorization by the (new) execution principal.
- **Webhooks and provider callbacks.** The control plane verifies the provider signature and deduplicates the delivery (06 §Authenticated Provider Callback Ingress for Async Operations (P13)). A webhook-started run's initiator is the integration's service principal. Mapping an upstream actor to a platform user is attribution only, unless an explicit account link (resolved SD-04) and policy allow `service+actor`. A webhook payload never supplies a user ID that becomes authority.
- **Child runs.** A child inherits `TenantRef`, initiator, and attributed actor unchanged and records `parentRunId`. It may use only connection bindings that the parent already holds; it can't start new consent flows on its own. Its capability set can only narrow; how it narrows is OWN-06 / governance (07 §Child-Run Zero-Trust Authorization & Provenance Audit (P10)).
- **Other channels (resolved SD-04).** Headless REST/SSE clients authenticate via Backstage `httpAuth` tokens bound to `(tenantId, principalId)`; webhook ingress resolves via `AgentWebhookExtensionPoint` verified OIDC/adapter claims or a configured least-privilege service principal; third-party chat plugins call the same APIs. A channel identity, bot token, or message ID is never itself authority (`ANALYSIS_ANYTHING_LLM.md` Pass 3 §3; 07 §Multi-Client Identity Normalization & Steering Auditability). First-party Slack/Teams bot UI is deferred (`DF-19`); email ingress is excluded (`OOS-15`).

### 2.12 Internal service authentication (answers RFC-200 Q13)

Two internal paths need authentication: worker → control-plane internal API, and gateway → broker (when the broker is a separate workload, Decision B).

**Adopted rule (Q11 resolved):** *workload authentication + run-record binding* — workload authentication via mTLS or short-lived signed service JWT; no per-attempt attestation tokens (see §3 Decision G).

1. **Workload authentication.** The caller proves it's a platform workload using a mechanism the deployment provides: Backstage external-access service tokens (static or JWKS-verified), or mTLS workload identity where available. The mechanism is configuration, not core code.
2. **Run-record binding on every call.** Each request names a `runId`. The callee authorizes the **run's** tenant and principal from the run record, not the workload's identity (RFC-200 §4).
3. **Scope by pool.** Where RFC-200 pools are separated, only the capability-execution pool's identity may call the broker; reasoning pools can't.
4. **Audit.** Every internal call records workload identity, `runId`, tenant, principal, and decision.

Residual risk, stated plainly: a compromised capability worker can act for any **active** run's connections in the administrative boundaries it serves. Pool separation, optional per-boundary pools chosen as deployment hardening under ADR-001, short attempt lifetimes, and Decision B's isolation tiers reduce this; per-attempt attestation tokens minted by the same worker wouldn't (Q11 resolved: attestation tokens are not added — worker-minted tokens add nothing against a compromised worker, and control-plane-minted tokens would be bearer tokens in history, violating CD-08; run-record binding is sufficient). Separate worker pools are not a claim of multi-organization isolation.

**Backstage plugin calls from workers (I11 resolved via Q10).** `AuthService.getPluginRequestToken({ onBehalfOf })` needs the user's credentials, which an out-of-process worker doesn't have and must not store. Adopted launch approach (Q10 resolved; spike recorded):

- Workers call internal Backstage capabilities (Catalog, Scaffolder, TechDocs) through the control-plane internal API, which calls the target plugin with its **own service credentials**, with the run's principal recorded as attributed actor, and applies any user-level filtering it can evaluate for that principal.
- Never persist Backstage user tokens or Backstage offline-access refresh tokens for workers.
- Backstage offers no supported way to evaluate a named user's permissions without their credentials at launch; user-filtered internal reads therefore run under the internal call's **service standing**, disclosed as such in the run inspector and audit records (actor, credential standing, and approval remain three separate facts per P14). No impersonation tokens are minted; closing this user-filtered gap is an SD-13 follow-up, not something emulated here.

### 2.13 Resource-scoped access: the identity half of anti-IDOR (`3.7.PL-06`)

For every request that names a `runId`, `checkpointId`, `artifactRef`, `evidenceRef`, `connectionId`, approval, or schedule (07 §Anti-IDOR Resource-Scoped Access Control Standard; 06 §SSE Stream Authorization & Anti-IDOR Control):

1. Resolve the resource's `TenantRef` and owner from its authoritative record, never from the request.
2. **Tenant check first.** A cross-tenant reference is denied before any policy evaluation. Recommended: respond as "not found" so tenant membership can't be probed.
3. Then the permission decision through the policy port (rules are SD-13's and 06's).
4. Stream subscriptions re-check on reconnect, not only on first connect. Stream framing is BD-06's.
5. Memory, vector, and cache scopes (`3.5.PL-07`) take `TenantRef` and principal from the bound `RunIdentity` or verified caller, never from model output or capability arguments (04 §Argument Slot Provenance: `context` slots). Poisoning write-gates and memory lifecycle belong to the state/memory RFC (BD-02).

### 2.14 Shared contracts (illustrative TypeScript)

These shapes show the boundary. Names and packaging are provisional (CD-03).

```typescript
/** Required, non-empty, opaque administrative boundary under ADR-001. Never taken from caller input. */
export type TenantRef = string & { readonly __brand: 'TenantRef' };

export type PrincipalRef =
  | { readonly kind: 'user'; readonly entityRef: string }            // e.g. user:default/alice
  | { readonly kind: 'service'; readonly servicePrincipalId: string }; // registered, tenant-scoped

export type StandingMode =
  | { readonly kind: 'user' }
  | { readonly kind: 'service'; readonly scope: string }
  | { readonly kind: 'service+actor'; readonly scope: string };

/** Non-secret binding of a run to a durable connection. */
export interface ConnectionBinding {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly standing: StandingMode;
}

/**
 * Fills RFC-200 `RunEnvelope` identity slot, replacing its `tenantRef`,
 * `initiatorRef` and `grantRef` placeholders. Immutable for the run,
 * including continue-as-new and child runs.
 */
export interface RunIdentity {
  readonly identityVersion: 1;
  readonly tenantRef: TenantRef;
  readonly initiator: PrincipalRef;
  readonly attributedActor?: PrincipalRef;
  /** Schedule / webhook detail; RFC-200 `trigger` keeps the kind. */
  readonly triggerRef?: { readonly scheduleId?: string; readonly integrationId?: string; readonly deliveryId?: string };
  readonly connectionBindings: readonly ConnectionBinding[];
}

/** Control plane (06). Fails closed. */
export interface TenantResolver {
  resolve(caller: VerifiedCaller): Promise<TenantRef>;
}

/** What a gateway asks for. Never "give me Alice's token". */
export interface CredentialIntent {
  readonly runId: string;
  readonly operationKey: string;           // RFC-002 §2.5
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly capabilityId: string;
  readonly standing: StandingMode;
  readonly connectionId?: string;          // required for `user` standing
  readonly destination: { readonly providerInstanceId: string; readonly origin: string };
  readonly requiredPermissions: readonly string[];
}

export type AccessLossReason =
  | 'expired_no_refresh' | 'refresh_rejected' | 'upstream_revoked' | 'scopes_downgraded'
  | 'insufficient_permission' | 'user_disconnected' | 'admin_revoked' | 'security_revoked';

export type CredentialLease =
  | { readonly status: 'granted'; readonly credential: SecretEnvelope; readonly expiresAt: Date }
  | { readonly status: 'access_lost'; readonly reason: AccessLossReason; readonly connectionId: string }
  | { readonly status: 'denied'; readonly reason: 'tenant_mismatch' | 'binding_mismatch' | 'standing_not_permitted' | 'destination_not_bound' };

/** Transient broker/KMS/store failures are thrown as dependency failures (RFC-002), never returned as `granted`. */
export interface TokenBroker {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

/** In memory only. toJSON / toString / inspect emit a redacted marker. Unwrappable only by the egress executor. */
export interface SecretEnvelope {
  readonly referenceId: string;
  readonly boundOrigin: string;
  readonly expiresAt: Date;
}

export type ConnectionStatus =
  | 'connected' | 'insufficient_permission' | 'expired' | 'revoked' | 'reconnect_required';

export type CustodyMode = 'ephemeral-interactive' | 'kms-envelope-custody' | 'external-broker'; // ADR-015; service standing is orthogonal

/** Broker-private (04). Metadata and ciphertext are separate records with separate access. */
export interface CredentialStore {
  getMetadata(tenantRef: TenantRef, connectionId: string): Promise<ConnectionMetadata | undefined>;
  readSecret(tenantRef: TenantRef, connectionId: string): Promise<EncryptedCredentialRecord | undefined>;
  /** Optimistic concurrency on `generation` for single-use refresh rotation. */
  compareAndSwapSecret(record: EncryptedCredentialRecord, expectedGeneration: number): Promise<'ok' | 'conflict'>;
  /**
   * PostgreSQL connector credential generation fence for the built-in broker.
   * Credential rotation/revocation MUST advance the generation before a
   * stale-generation request may mint from the new state. This CAS fence is
   * the single-instance correctness mechanism; confirmed upstream token
   * revocation is a distinct, later-verified outcome — never conflated.
   */
  advanceCredentialGenerationFence?(tenantRef: TenantRef, connectorId: string, fenceGeneration: number): Promise<'ok' | 'conflict'>;
  setStatus(tenantRef: TenantRef, connectionId: string, status: ConnectionStatus): Promise<void>;
  purge(tenantRef: TenantRef, connectionId: string): Promise<void>;
}

/** Shared port; separate keys and permissions per purpose. Zero vendor KMS SDKs in core (ADR-015): LocalNodeCryptoKeyProvider built-in (dev/test default; prod behind allowLocalMasterKeyInProduction); cloud KMS only as optional backend infra modules. Every unwrap emits AuditLogSink token.dek.unwrapped. */
export interface KeyProtectionProvider {
  readonly providerId: string;
  generateDataKey(ctx: KeyContext): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}

export interface KeyContext {
  readonly tenantRef: TenantRef;
  readonly purpose: 'provider-credential' | 'workflow-payload' | 'checkpoint';
}

/** Untrusted resume hint; the verification Activity decides (§2.10). */
export interface ReauthCompletedSignal {
  readonly connectionId: string;
  readonly consentRef: string;  // id of the completed consent record; not a token
}

export type ReauthVerification = 'verified' | 'account_mismatch' | 'not_completed' | 'access_revoked';
```

Types referenced but not shown (`VerifiedCaller`, `ConnectionMetadata`, `EncryptedCredentialRecord`, `WrappedKey`) follow the record layout in §2.9.

**Identity facts every audit record needs** (schema owned by OWN-05): `TenantRef`; initiator; attributed actor (if any); standing used; `connectionId` and `providerInstanceId` (for credential use); approver (separate fact, from governance); `runId`, `operationKey`, `capabilityId`; decision. Actor, credential standing, and approval stay three separate facts (P14; 06 §Mid-Run User Reauthorization Flow & Distinct Audit Facts). The broker's lifecycle events follow 07 §Token Broker Audit Taxonomy.

## 3. Alternatives Considered & Trade-offs

### Decision A — Where identity travels and how workers trust it

#### Option A1: Authoritative envelope in start args, header copy for binding, verified against the admission-time run record (Recommended)

- **Pros:** One authoritative carrier with one set of content rules. Forged starts or tampered headers can't obtain credentials, because the run record was written by the control plane. Fits RFC-200's `RunEnvelope` and RFC-001 Lane 3 without changes.
- **Cons / Risks:** Every credentialed attempt reads the run record (one store call). Run-record availability becomes a dependency of credential acquisition (fails closed as `retry`). Requires BD-02 to make the run record authoritative for identity.

#### Option A2: Verified claims in Temporal headers only (as in 02 §Decoupled Worker Interceptors)

- **Pros:** Simple; no store read per attempt.
- **Cons / Risks:** Headers are caller-controlled for anyone with namespace access, and recorded in history like args. "Verified" means verified only at the control plane, not at use. Doesn't satisfy 04 §Trusted Run-Record Binding.

#### Option A3: Signed identity token (JWT) in the envelope

- **Pros:** Workers verify signatures offline.
- **Cons / Risks:** A bearer-like artefact in history (CD-08). Expires during multi-day pauses, so it needs re-issue and mutation of durable state. Revocation still needs an online check, so it doesn't remove the store read.

### Decision B — Who holds the live credential during an attempt (resolves I4)

All options use the same intent-bound `TokenBroker` port (§2.6). They differ in deployment and in where the token lives.

#### Option B1: In-process broker library inside the capability-execution worker pool, returning a `SecretEnvelope`

- **Pros:** Lowest latency and operational cost. Works with `NativeAdapter` SDK clients. Adequate when the broker holds no long-lived user secrets (M2, M3, M1).
- **Cons / Risks:** If M4 is enabled, the worker workload holds KMS decrypt rights and refresh tokens. That contradicts 07 §Credential IAM Boundaries; an interface alone isn't isolation (RELEASE-SCOPE `3.4.UR-03` recommendation 5).

#### Option B2: Separate broker workload (own identity, own decrypt rights) returning short-lived access tokens to the gateway over the internal API (`POST /internal/v1/tokens/exchange`)

- **Pros:** Refresh tokens and decrypt rights never enter general workers. A compromised worker gets only short-lived, destination-bound access tokens for active runs.
- **Cons / Risks:** Another service to deploy, scale, and secure; an extra network hop per credentialed attempt; a new availability dependency.

#### Option B3: Broker as credential-injecting egress (`executeWithGrant` or egress proxy)

- **Pros:** Access tokens never reach worker memory. Enables immediate severing of in-flight access.
- **Cons / Risks:** The broker becomes the HTTP egress for every credentialed call, including response handling and DLP. SDK-bound `NativeAdapter` protocols (SigV4, Kubernetes clients, gRPC) are hard to proxy. Highest latency and blast radius if the broker fails.

**Recommendation (adopted by ADR-021; Q5 resolved):** Adopt the B-independent port now. Tie the launch tier to custody: **B1 when no platform custody (M4) is enabled; B2 is required before M4 can be enabled.** Keep B3 as a later option for high-compliance deployments (the Option D seam in 04 §Recommended Tool Architecture), not a launch requirement.

### Decision C — Custody of long-lived user credentials (resolved by ADR-015)

#### Option C1: Layered per provider instance — ephemeral-interactive default; external-broker where available; kms-envelope-custody only by explicit opt-in (Accepted by ADR-015)

- **Pros:** No platform custody of user refresh tokens by default. Uses customer brokers where they exist. Lets a regulated deployment refuse M4 entirely. Matches 04 §Token Broker Delegation Precedence.
- **Cons / Risks:** Long pauses force re-consent under M2. More adapter and configuration combinations to test. Operators must understand per-instance modes.

#### Option C2: Platform custody (M4) for every user-standing provider

- **Pros:** Smooth unattended operation; one code path.
- **Cons / Risks:** The platform becomes a high-value token vault. Needs B2, KMS operations, incident runbooks, concurrency tests, and security review before launch (07 §Token Broker Audit Taxonomy, Operational Alerts & Security Assurance Gates). Compliance sign-off is still pending (07 §Pending Compliance Sign-Offs).

#### Option C3: No user standing at launch; service identities only

- **Pros:** Simplest and smallest attack surface.
- **Cons / Risks:** Writes are no longer limited by the user's own provider permissions. Weakens least privilege for user-initiated actions and conflicts with the OBO direction in `3.4.PL-08`.

### Decision D — CF-05 secret storage (resolved by ADR-015)

#### Option D1: Three distinct seams; vendor SDKs only in adapters; env injection limited to static secrets (Accepted by ADR-015)

- **Pros:** Satisfies both notes' actual intents. Keeps checkpoint and credential keys and permissions separate. Lets deployments choose KMS, Vault Transit, or (dev only) local keys.
- **Cons / Risks:** Amends the 07 standard's wording. More adapters to maintain and certify.

#### Option D2: Environment-injected secrets only

- **Pros:** No runtime secret storage in the platform.
- **Cons / Risks:** Rules out M4 and per-tenant runtime secrets entirely. Equivalent to choosing C1 without M4, permanently.

#### Option D3: One universal encryption service for credentials, payloads, and checkpoints

- **Pros:** One implementation.
- **Cons / Risks:** Workers that decrypt payloads would gain credential decrypt rights. Conflicting lifecycles, rotation, and access rules.

### Decision E — Trusting a resume after re-consent (resolves I9)

#### Option E1: Untrusted resume signal + verification Activity against authoritative connection and standing (Recommended)

- **Pros:** No signing key to manage. Forged or replayed signals do nothing. Uses the same checks as any attempt.
- **Cons / Risks:** One extra Activity per resume.

#### Option E2: Broker-signed `reauthCompleted` signal (as in 02 §Mid-Run Access Revocation Policy)

- **Pros:** The workflow can verify locally.
- **Cons / Risks:** Adds a signing key and rotation. Signature verification in workflow code needs care for determinism. The state still has to be re-checked before use, so the signature adds little.

#### Option E3: End the run on access loss and require a restart

- **Pros:** Simplest.
- **Cons / Risks:** Discards durable progress and approvals; contradicts `3.2.PL-17`.

### Decision F — Authority for unattended runs (resolves I10)

#### Option F1: Each schedule or trigger declares an explicit execution principal: owner (re-validated per fire and attempt) or a registered service principal with the owner attributed (Recommended)

- **Pros:** Separates attribution from authority. Works under every custody mode, with honest suspension under M2. Offboarding is explicit.
- **Cons / Risks:** A schedule-creation decision for users and admins; UI and policy work in 06.

#### Option F2: Always a service principal

- **Pros:** No dependency on user connections; predictable.
- **Cons / Risks:** Schedules that need user-limited writes can't exist, or service scopes grow broad.

#### Option F3: Always the owner's user standing

- **Pros:** Least privilege tied to a person.
- **Cons / Risks:** Requires unattended custody (M1/M4) for every scheduled user-standing call. Breaks silently on offboarding unless re-validated.

### Decision G — Internal service authentication (answers RFC-200 Q13)

#### Option G1: Deployment-provided workload authentication + run-record binding on every call (Recommended)

- **Pros:** Uses Backstage external-access tokens or mTLS without new crypto. The authorization that matters (the run's tenant and principal) is checked from authoritative state.
- **Cons / Risks:** A compromised worker can still act for active runs in its tenants (§2.12).

#### Option G2: G1 plus a per-attempt attestation token

- **Pros:** Ties a call to one attempt.
- **Cons / Risks:** If the worker mints it, it adds nothing against a compromised worker. If the control plane mints it at admission, it's a bearer token in history (CD-08). Meaningful only if Temporal or a separate party can issue it per attempt (Q11).

#### Option G3: Shared static API key

- **Pros:** Trivial.
- **Cons / Risks:** No workload distinction, no rotation story, no per-pool scoping.

## 4. Failure Modes, Security & Operational Impact

**Temporal replay determinism.**

- Identity in workflow code is the immutable `RunIdentity`. Every check, permission evaluation, and credential acquisition runs in an Activity, so replay never re-evaluates live policy or re-acquires credentials.
- Resume verification is an Activity; its recorded result replays deterministically.
- `continueAsNew` and child starts copy `RunIdentity` unchanged. Nothing identity-related is re-minted into history on wake-up.

**Threats and mitigations.**

| Threat | Mitigation in this contract | Residual risk |
| :-- | :-- | :-- |
| Workflow started directly against Temporal with a forged envelope | No run record → run-binding check fails closed → `terminal` + security audit | Namespace access itself must be restricted (07) |
| Header or Activity-input tampering to substitute another user's connection | Gateway and broker verify `connectionId` against the run record and connection owner | — |
| OAuth callback substitution / CSRF | Single-use `state` bound to tenant, initiating user, provider instance, and optional paused `runId`; caller must match at callback; PKCE (06 §Connection Settings UI, OAuth Callback Binding & Recovery State Machine; 06 §OAuth Callback Binding & CSRF / Substitution Protection). **Revision pinning (additive):** pending flows are additionally bound to `(tenantId, principalId, connectorId, connectorRevisionDigest, requestedScopes, callbackNonce, expiresAt)` and re-verified on callback/resume — rejecting with `flow_mismatch` / `connector_changed` / `expired` on mid-flow connector-definition or principal-access change | — |
| Reconnect to a different upstream account | Pinned `providerAccountId`; `ACCOUNT_MATCH_ON_RECONNECT` | — |
| Silent escalation to service credentials | Standing chosen by declaration and policy only; access loss never falls back | Misconfigured policy granting service standing broadly (governance) |
| Concurrent refresh with single-use rotating tokens | Compare-and-swap on the broker-owned PostgreSQL `generation`; `invalid_grant` after a crash → `reconnect_required` | User must reconnect after a crash in the rotation window |
| Credential leakage into history, logs, spans, errors, URLs | §2.3 carrier rules; `SecretEnvelope` redaction; boundary validator; canary-token tests (07 §Credential IAM Boundaries, Key Compromise Runbook & Secret-Leakage Tests; 07 §Automated Secret-Leak & Structured-Logging Assertions in Test Harnesses) | Detector gaps (BD-09) |
| Compromised capability worker | Run binding limits use to active runs; pool scoping; B2 keeps refresh tokens and decrypt rights out of workers | Access tokens for active runs in that pool's tenants (B1/B2); only B3 removes this |
| Database-only compromise (M4) | Envelope encryption with associated data; decrypt only in the custody workload | Not protection against a compromised custody workload |
| Caller-supplied tenant or user IDs | Ignored for authority; resolved from verified credentials | — |
| Cross-tenant enumeration | Tenant check before policy; "not found" response | Timing side channels (not addressed) |

**Revocation and offboarding.** Effective at the next attempt (§2.10). In-flight requests complete within the attempt timeout and token lifetime unless the provider revokes upstream. Pending approvals are cancelled on `terminal` access loss. Schedules owned by an offboarded user follow Q9.

**Outages.**

- Broker, KMS, credential store, run record, or policy service unavailable → `retry` with a dependency (RFC-002). Never "allow", never fallback. Reads and writes that need no credential are unaffected.
- KMS decrypt error spikes and elevated `invalid_grant` rates are alerting signals (07 §Token Broker Audit Taxonomy, Operational Alerts & Security Assurance Gates).
- A long broker outage may push runs past retry bounds. Whether that becomes `suspend` rather than failure is an RFC-002 policy question; this RFC only requires that it never becomes success.

**Latency and cost.** Per credentialed attempt: one run-record read, one standing/RBAC check (cacheable within the freshness bound), one broker call (in-process under B1, one hop under B2), and occasionally a provider refresh. Cached access tokens are reused within their usable lifetime inside the broker, never across the history boundary.

**Observability.**

- Spans and logs carry `TenantRef`, entity refs, `runId`, `capabilityId`, standing, and `connectionId`. Never emails, display names, tokens, or headers (07 §PII Minimization & Log Hygiene for Resolved User Profiles).
- Broker lifecycle events (`TOKEN_CONNECT`, `TOKEN_USE`, `TOKEN_REFRESH_FAILED`, `TOKEN_GRANT_REVOKED`, …) and metrics follow 07 §Token Broker Audit Taxonomy.
- Access-loss suspensions, resumes, and verification outcomes are audit events. Their framing on the stream belongs to BD-06.

**Operations.**

- **Key rotation:** re-wrap DEKs in the background; payload ciphertext is unchanged (§2.9).
- **Compromise runbook:** revoke upstream grants, rotate the KEK and OAuth client secrets, purge affected ciphertext, mark connections `revoked`, and review access logs for the exposure window (07 §Credential IAM Boundaries, Key Compromise Runbook & Secret-Leakage Tests).
- **Provider onboarding gate:** each provider adapter ships its auth-model declaration, custody modes, permission mapping, revocation runbook, and concurrency and leak tests (04 §Token Broker Provider Onboarding & Runbook Gate).
- **Security review:** the five threat classes in 07 §Token Broker Audit Taxonomy, Operational Alerts & Security Assurance Gates apply before production and per new provider.

**Compliance.** Envelope encryption is a control, not a certification. Q12 and Q13 are resolved by ADR-021 (search-attribute minimization; BYOK optional); which regimes are claimed and whether BYOK is enabled remain SD-14 inputs.

## 5. Open Questions & Resolution Checklist

- [x] **Q1 — SD-01 (PO, resolved 2026-11-30):** ADR-001 selects a single organization per Backstage installation by default, with a required opaque `TenantRef` representing an administrative boundary and defaulting to `"default"`. Multi-organization SaaS is out of scope.
- [x] **Q2 — SD-08 providers (resolved by ADR-015):** Day-one bundled `user`-standing `CredentialExchangeAdapter`s ship for GitHub and Atlassian (Jira/Confluence) only; all other V1 categories use `service` standing or interactive short-lived tokens until additional adapters are registered.
- [x] **Q3 — SD-08 custody (resolved by ADR-015):** C1 accepted — `ephemeral-interactive` default, `external-broker` where available, `kms-envelope-custody` opt-in only; B2 isolation is a precondition for `kms-envelope-custody`.
- [x] **Q4 — Spike — resolved:** GitHub user-credential flow on our Backstage version: connect, pause past access-token expiry, resume with the browser closed. Backstage supplies no browser-less refresh token; an enterprise broker (external-broker, M1) or platform custody (M4) fills the gap. Unattended user-standing refresh supported only under M1/M4; M2 suspends for re-consent. Custody eligibility per provider is the three-row matrix in §2.8/ADR-015.
- [x] **Q5 — Broker tier — resolved:** Coupling confirmed: B1 without M4, B2 required for M4. B3 is not needed for any launch customer; B2 is the dedicated TokenBroker behind `POST /internal/v1/tokens/exchange` (Decision B in §3).
- [x] **Q6 — 07 standard amendment (resolved by ADR-015):** "environment-driven credentials" is narrowed to static deployment secrets; "no vendor KMS SDKs in core" is kept; runtime credentials go through `CredentialStore` + pluggable `KeyProtectionProvider`.
- [x] **Q7 — `AWAITING_REAUTH` TTL — resolved:** Default **7 days (`168h`)**, configurable `1h`–`30d` (the human-suspension ceiling), within ADR-020's `35d` version retention limit (`maxSuspensionTtl + 5d`). TTL elapse ends the run with `reauth_expired` (§2.10).
- [x] **Q8 — Admin revocation — resolved:** `security_revoked` ends affected runs (`terminal`, `access_revoked`); routine admin disconnect (`admin_revoked`) suspends them (`AWAITING_REAUTH`). Both are audited (§2.10).
- [x] **Q9 — Schedule owner offboarding — resolved:** Pause the schedule. It never silently continues or transfers; resumption or transfer to an admin-selected principal requires explicit re-authorization by the new execution principal (§2.11).
- [x] **Q10 — Spike: Backstage calls from workers — resolved:** No supported way at launch to evaluate a named user's permissions or make user-filtered internal plugin calls without that user's credentials. Internal reads run under service standing and are disclosed as such in the run inspector and audit, with the run's principal recorded as attributed actor; no impersonation tokens. Closing the user-filtered gap is an SD-13 follow-up (§2.12).
- [x] **Q11 — Attestation tokens — resolved:** Run-record binding is sufficient; per-attempt attestation tokens are not added. Worker-minted tokens add nothing against a compromised worker; control-plane-minted tokens would be bearer tokens in history (CD-08) (§2.12).
- [x] **Q12 — Indexed identity — resolved:** Only `TenantRef`, `runId`, trigger, and definition fields appear in search attributes and memo. Entity refs appear only in `RunEnvelope.identity` and the authoritative run record (§2.3).
- [x] **Q13 — Physical per-tenant keys — resolved:** Optional (BYOK seam aligned with DF-13 / ADR-008); tenant-scoped encryption contexts and DEKs remain mandatory per ADR-001 (§2.9). ADR-001 already requires tenant-scoped encryption contexts, DEKs, and `(tenantId, principalId)` connection IDs regardless of this answer.
- [x] **Q14 — Standing/RBAC freshness — resolved:** `0s` for `write`/`destructive` (fresh evaluation every attempt); `30s` default for `read`, configurable `0s`–`60s`, keyed strictly `(tenantId, principalId, capabilityId, standing, connectionId)`, invalidated on revocation/offboarding (§2.10).
- [x] **Q15 — Tenant-supplied model credentials (`3.6.UR-07`) — resolved:** Tenant-supplied provider keys are runtime-managed secrets under §2.9 with service standing, scoped to the ADR-001 administrative boundary and principal, whenever per-tenant routing ships (§2.7).
- [x] **Q16 — Re-approval after re-consent — resolved:** An approval granted before an `AWAITING_REAUTH` pause still applies after resume only if it passes a CAS (compare-and-swap) validation under RFC-400 / ADR-007 on the approval digest and generation — unchanged, unexpired, approver still holding standing; any mismatch requires fresh approval (§2.10).
- [x] **Q17 — Attribution snapshots — resolved:** Ownership refs / group membership may be recorded at admission only as a dated attribution snapshot (never authority); display names, emails, and other PII are omitted from `RunIdentity`, telemetry, spans, search attributes, and memo. Entity refs are sufficient for correlation (§2.3, §2.13).

## 6. Subsystem Responsibility & Target REQ Mapping

To be finalized once the RFC converges. All REQ IDs are `TBD` until the SUBSYSTEM passes assign them. The split follows OWN-12's proposal (07 guarantee, 06 ingress, 02 propagation, 04 enforcement), with consent persistence moved from 06 to 04 (§2.9).

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `07 nfrs-security-observability` | Platform guarantees: the §2.3 carrier rules (extending CD-08); no fallback to broader standing; secret-leak and canary test standard; required identity facts in audit; CF-05 credential policy (static vs. runtime secrets, adapters only); key-protection security properties and production gate for local keys; broker assurance gates and alerts. | `REQ-0xx` (TBD) |
| `06 backstage-control-plane` | Ingress resolution (`httpAuth`, `userInfo`, `TenantResolver`); service-principal registration; admission-time run-record identity binding; consent authorize/callback routes with state binding; connections UI and status; re-consent UI and resume signal; internal service API authentication and run binding (with RFC-200); tenant-first anti-IDOR checks on every resource-scoped route. | `REQ-6xx` (TBD) |
| `02 durable-execution-engine` | `RunIdentity` in `RunEnvelope`; Lane 3 identity interceptor and Activity binding; immutability across `continueAsNew` and child runs; `AWAITING_REAUTH` suspension, TTL, and verification Activity; schedule execution-principal stamping and per-fire re-validation; boundary validator for credential-shaped values in state, signals, and results. | `REQ-2xx` (TBD) |
| `04 tool-and-capability-registry` | `TokenBroker` port and provider adapter contract (auth model, custody modes, permission mapping); standing declarations and anti-substitution; run-binding, tenant, and destination checks in the gateway; `CredentialStore` and `KeyProtectionProvider` ports and adapters; code exchange, account pinning, refresh coordination, revocation; `SecretEnvelope` egress unwrapping. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` *(consumer)* | Memory, vector, and cache scope keys from verified `TenantRef` and principal; read-time authorization re-check. | `REQ-5xx` (TBD) |
| `01 workflow-authoring-sdk` *(consumer)* | No author API can set or override identity; any `ctx` identity view is read-only, non-secret, and derived from `RunIdentity`. | `REQ-1xx` (TBD) |
| `03 agent-reasoning-runtime` *(consumer)* | Model routing eligibility evaluated against the run's verified `TenantRef` and data-class policy. | `REQ-3xx` (TBD) |

**Capability-map responsibilities:**

| ID | This RFC | Relies on |
| :-- | :-- | :-- |
| `3.1.PL-06` | **Constrains**: data-sensitivity routing uses the run's verified `TenantRef`, never caller input | Provider restrictions and routing (01, 03); data classes (SD-14) |
| `3.2.PL-17` | **Owns** access-loss classification, `AWAITING_REAUTH` entry, verified resume, and no-fallback rule | Dispositions (RFC-002); run-status enum (BD-02 / BD-06); TTL (Q7) |
| `3.4.PL-02` | **Constrains**: gateway enforces run binding, tenant match, and destination binding before credentials | Allow-lists and policy authority (governance RFC, SD-13); redaction (BD-09) |
| `3.4.PL-08` | **Owns** the Token Broker contract, standing modes, anti-substitution, account pinning, re-acquisition per attempt | Resolved by ADR-015 (GitHub + Atlassian `user`-standing adapters at launch) |
| `3.4.UR-03` | **Provides options** (custody modes, CF-05 reconciliation) | Resolved by ADR-015 (SD-08, CF-05) |
| `3.5.PL-07` | **Constrains**: memory scope keys come from verified identity | Resolved PostgreSQL governed memory launch scope (SD-03); poisoning write-gates and memory lifecycle (BD-02 / state RFC) |
| `3.6.PL-07` | **Owns** callback binding and the consent → broker hand-off contract | Preflight states and UI (06); providers resolved by ADR-015 |
| `3.6.PL-20` | **Owns** re-consent verification semantics | UI and notification surfaces (06) |
| `3.6.UR-07` | **Constrains**: administrative-boundary routing keys on `TenantRef` | Tenancy (ADR-001); registry design (06); Q15 |
| `3.7.PL-06` | **Owns** the identity half: tenant-first check against the authoritative record | Permission rules (06, SD-13); stream framing (BD-06) |
| `3.7.PL-12` | **Owns** the CF-05 reconciliation (resolved by ADR-015) | Payload encryption (`3.7.PL-13`); DF-13 BYOK seam |

**Contracts consumed, not defined:**

- RFC-001: Lane 3 infrastructure interceptor slot; Lane 1 can't obtain credentials
- RFC-002: `suspend` / `terminal` / `retry` dispositions; per-attempt re-minting; `operationKey`
- RFC-200: `RunEnvelope` slot, internal service API, worker pools
- BD-02: authoritative run record and its availability; memory lifecycle and poisoning gates
- BD-06: stream framing for suspension, resume, and access-loss events
- BD-07 / SD-13 (governance RFC): which permissions and approvals apply, and whether they survive a pause
- BD-09: credential detectors and redaction
- OWN-05: audit record schema
- OWN-06: child-run capability narrowing
- ADR-001: resolved SD-01 tenancy model and mandatory administrative-boundary isolation
- SD-03: resolved PostgreSQL governed memory launch scope; this RFC supplies the verified identity and scope inputs
- SD-10, SD-14: open scope inputs named above (SD-04 resolved 2026-12-04; SD-08 resolved by ADR-015)
- SD-09: resolved MCP scope; MCP support and MCP identity forwarding are permanently excluded under RELEASE-SCOPE §9 `OOS-03` (not a post-launch commitment)

## 7. Sources

- `docs/discovery/02-durable-execution-engine.md` — §Checkpoint & State-Patch Secret Rejection Guard; §Non-Nullable Principal Propagation on Scheduled & Triggered Runs; §Zero Token Persistence in History & Durable `reauth_required` Pause (P14); §Temporal Payload Encryption (`DataConverter`) & Opaque Secret Handles; §Non-Retryable `AuthenticationRequiredError` & Auth-Wall Suspension; §Header-Aware Backoff, LIFO Saga Compensation & Partial-Success State Ledger (resume after re-authentication); §Paused-Run Connection Recovery (`reconnect_required`); §Mid-Run Access Revocation Policy, Re-Consent State Transitions & Retry Idempotency; §Decoupled Worker Interceptors: Context Propagation, Logging & OpenTelemetry; §Out-of-Process Worker Reconciliation for `ctx.auth.getPluginRequestToken()`; §Temporal Replay Safety & Fail-Closed Evaluation for `ctx.permissions.authorize()`; §Activity-Scoped Profile Resolution & Zero-JWT History Rules for `ctx.userInfo`
- `docs/discovery/04-tool-and-capability-registry.md` — §Just-In-Time Credential Resolution & Zero Privilege-Escalation Fallback (P14); §Category-Grouped `ToolRegistry`, `ToolExecutionContext` & Concurrent Fan-Out; §Argument Slot Provenance, Capability Preflight Reports & Capped Driver Handshakes; §Capability Promotion Rules, Adapter Mappings & OAuth PKCE Token Broker; §Declarative Capability Requirements, Credential Scopes & Credential-Tier RBAC; §Open Architectural Decisions to Resolve Before Build (#1, #2); §Recommended Tool Architecture: Option B Contract + Option C Temporal Plane; §Zero-Knowledge Credential Broker, Destination Binding & Ephemeral Credentials; §Post-Pause Credential Re-Minting & Pre-Condition Re-Verification; §Capability-Level Kill Switches & Token Broker Emergency Revocation; §Server-Side Token Broker: Provider Adapter Contract & Supported-Auth Matrix; §Account-Pinned Reconnection Guard on Paused Runs; §`CredentialStore` Interface & KMS Envelope-Encrypted Secret Isolation; §Token Refresh Coordination & Non-Atomic Rotation Recovery; §Narrow Capability-Scoped Broker Contract & Service-to-Service Boundary; §Per-Invocation Standing Verification & Orthogonal Write Idempotency; §Token Broker Provider Onboarding & Runbook Gate; §Token Broker Delegation Precedence & Authority-Model Boundaries; §Trusted Run-Record Binding Against Reference Substitution; §Strict Logical Tenant Boundary Enforcement in `CapabilityGateway`; §Tenant & RBAC Enforcement on Backstage Catalog Capabilities; §SSRF Host Allowlisting & Tenant Credential Isolation for `UrlReader`; §Capability Response Caching via Backstage `CacheService`; §Backstage Extension Points & Blueprints for Pluggable Drivers (security-driver); §In-Memory `SecretEnvelope` & Driver-Scoped Credential Unwrapping; §Secret Resolution Reconciliation (Compliance Checklist Item #3)
- `docs/discovery/05-context-memory-and-rag.md` — §Three-Tier Memory Hierarchy, Multi-Tenant PostgreSQL governed memory Scoping & Poisoning Write-Gates (scope keys only)
- `docs/discovery/06-backstage-control-plane.md` — §Mandatory `httpAuth` Identity Resolution & Zero Anonymous Fallbacks; §Modern Backstage `PermissionsService` DI & Decision Parsing; §SSE Stream Authorization & Anti-IDOR Control (`streamRunEvents`); §Authenticated Provider Callback Ingress for Async Operations (P13); §Mid-Run User Reauthorization Flow & Distinct Audit Facts (P14); §Backstage `rootConfig` Secret Resolution & Router Factory DI Wiring; §Stateless `BackstageTemporalBridge` & Commercial Licensing Posture; §Backstage Frontend Capability Preflight Endpoint; §OAuth Callback Binding & CSRF / Substitution Protection; §Two-Sided Backstage RBAC, Capability Report API & Token Broker Endpoints; §Backstage RBAC Permissions, OBO Identity Extraction & HITL Approval Surfaces; §Token Broker OAuth / GitHub App Consent & Callback Endpoints; §Connection Settings UI, OAuth Callback Binding & Recovery State Machine; §Backstage Auth Provider Delegation for Downstream Capabilities; §Backstage Extension Point Packaging (`-node` + `createBackendModule`) & Hardened `/execute` Flow; §Internal Backstage Policy Evaluation Bridge for Remote Workers; §Ingress Principal Extraction & Internal Identity Resolution Endpoint; §Pluggable Model Provider Registry & Per-Tenant Routing Configuration (tenant reference only)
- `docs/discovery/07-nfrs-security-observability.md` — §Anti-IDOR Resource-Scoped Access Control Standard; §Immutable Append-Only Audit Logging Standard (`AuditLogSink`); §Child-Run Zero-Trust Authorization & Provenance Audit (P10); §Autonomous Schedule Governance & Anti-Proliferation Guardrails (P11); §Environment-Driven Credentials Policy & Pluggable Envelope Encryption; §Pending Compliance Sign-Offs (Token Vault, Approval Policy & Regulated Cache); §Regulatory Data Governance, Cryptographic Tenant Isolation & Erasure Auditing; §Credential IAM Boundaries, Key Compromise Runbook & Secret-Leakage Tests; §Token Broker Concurrency & Rotation-Crash Test Suite; §Secret-Free Credential Usage Audit Events (`AuditLogSink`); §Long-Running Auth Lifecycle & Re-Consent Test Matrix; §Token Broker Audit Taxonomy, Operational Alerts & Security Assurance Gates; §Temporal Codec Server Access Controls & Payload Encryption Assurance; §Ephemeral Secret Envelopes & Zero-Token Serialization Guardrails; §Distributed Cache Isolation & Sensitive Data Prohibition; §Principal Attribution & Audit Logging for Scheduled Agent Runs; §PII Minimization & Log Hygiene for Resolved User Profiles; §Automated Secret-Leak & Structured-Logging Assertions in Test Harnesses; §Multi-Client Identity Normalization & Steering Auditability
- `docs/incoming/ANALYSIS_ANYTHING_LLM.md` — Executive summary item 4; §5 Agent skills, tool discovery and MCP identity; §9 Programmatic access and embedded chat; §12 Prioritized decisions (identity provenance and revocation); Pass 3 §3 External channels need identity and delivery contracts (corroborating: forwarded or caller-supplied identity is not authentication or delegation)
- `docs/requirements/RELEASE-SCOPE.md` — §2 (CD-04, CD-07, CD-08, CD-09, CD-12, CD-13, CD-14, CD-17); `3.1.PL-06`, `3.2.PL-17`, `3.4.PL-02`, `3.4.PL-08`, `3.4.UR-03` (CF-05 / SD-08 analysis and Backstage OAuth findings), `3.4.UR-04` (account and instance binding), `3.5.PL-07`, `3.6.PL-07`, `3.6.PL-20`, `3.6.UR-07`, `3.7.PL-06`, `3.7.PL-12`; §5 (resolved SD-01, SD-03, SD-08 (ADR-015), SD-09; open SD-10, SD-13, SD-14 (SD-04 resolved 2026-12-04)) and the P14 row; §6 CF-05 (resolved by ADR-015); §7 BD-05; §8 OWN-12; §9 `OOS-03` (permanent MCP exclusion)
- `docs/adr/ADR-001-single-organization-tenancy.md` — accepted tenancy definition, server-side resolution, and subsystem isolation guarantees
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — Lane 3 infrastructure interceptors; Lane 1 credential prohibition
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — dispositions; principal vs. platform credentials; per-attempt authorization (§4)
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — `RunEnvelope`; internal service API; worker pools; Q13

## Chat Notes

I've drafted `RFC-201-identity-and-tenant-context.md` at `Draft` status, added its row to the Registry in `00-RFC-INDEX.md`, and added 17 links to it in `RELEASE-SCOPE.md`. The links are on the 10 capability-map items you listed, plus 3.4.UR-03 and the SD-01, SD-08, P14, CF-05, BD-05 and OWN-12 rows. I checked the diffs and section structure only; the Mermaid diagram hasn't been rendered and no Markdown linter ran (`npx` isn't installed here).

**Overlap check:** there are no ADRs yet. RFC-001, RFC-002 and RFC-200 all pass identity questions to BD-05, so this RFC fills those gaps rather than duplicating them: the identity fields in RFC-200's `RunEnvelope`, RFC-200's open question about worker-to-Backstage authentication (Q13), and the inputs RFC-002 needs to decide whether an access failure pauses or ends a run. BD-05 belongs to subsystem 02, so the RFC is numbered RFC-201.

**Core contract:**

- **What crosses Temporal:** only references (tenant, initiator, and stable connection IDs). One field set in the start arguments is authoritative. Headers carry a copy and follow the same rules, because Temporal records headers in history too.
- **Trust:** a reference is a claim, not proof. Before any credential is issued, the gateway checks the request against the run record that Backstage wrote when it admitted the run. A workflow started directly against Temporal can't get credentials.
- **Fresh credentials:** each attempt asks the Token Broker for a credential tied to one specific call. There's no general "get a user's token" API, and a user credential that fails never falls back to a broader service credential.
- **Revocation:** takes effect at the next attempt. A request already in flight can finish unless the provider revokes the token upstream. The RFC says this explicitly.

**Main recommendations (proposals, not decisions):**

| Decision                               | Recommended                                                  | Main trade-off                                               |
| -------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| A. How workers trust identity          | Authoritative fields in the start arguments, checked against the run record | One extra store read per attempt                             |
| B. Who holds the live token            | One broker interface; the broker runs inside the worker pool unless the platform stores refresh tokens, in which case it must be a separate service | An extra service and network hop if refresh tokens are stored |
| C. Credential custody (input to SD-08) | By default, short-lived user sessions plus service identities; a customer's existing broker where available; platform-stored refresh tokens only by explicit opt-in | Runs paused longer than a token's lifetime must ask the user to reconnect |
| D. CF-05                               | Three separate cases: static secrets from the environment, runtime user credentials in an encrypted store, and workflow payloads; cloud KMS libraries only in adapters | Changes the wording of a 07 standard                         |
| E. Resuming after reconnect            | Treat the resume signal as untrusted and re-check the connection before continuing | One extra Activity per resume                                |
| F. Schedules and webhooks              | Each schedule names who it runs as; recording who created it never grants authority | Extra choices when creating a schedule                       |
| G. Worker-to-Backstage authentication  | Service authentication plus the run-record check on every call | A compromised worker can still act for active runs in its tenants |

The RFC also fixes a flaw in the encryption proposal: it bound the key version into the encrypted data while also promising key rotation without re-encrypting. And it moves encrypted grant storage from 06 to 04, so Backstage's API layer never decrypts user credentials.

**Decisions needed from you** (the full list is Q1–Q17 in §5):

- **Q1 (SD-01):** **Resolved by ADR-001 on 2026-11-30.** A single Backstage installation represents one organization by default; `TenantRef` remains a required opaque administrative boundary defaulting to `"default"`, with multi-organization SaaS explicitly out of scope.
- **Q2 and Q3 (SD-08):** which providers need users' own credentials at launch, and whether the platform may store refresh tokens.
- **Q4 (spike):** a GitHub flow on our Backstage version, paused past token expiry and resumed with the browser closed.
- **Q6:** 07 needs to agree to narrow its environment-only credentials rule.
- **Q8 and Q9:** whether an admin revocation ends affected runs or pauses them, and what happens to a schedule when its owner leaves.
- **Q10 (spike):** whether Backstage can check a named user's permissions without that user's credentials. If it can't, workers' internal Backstage calls have a gap that needs an answer with SD-13.
- **Q7 and Q14:** two time limits are marked `[TBD: threshold]`: how long a paused run waits for reconnection, and how long a cached permission check stays valid.

**Dependent requirements:** all REQ IDs are `TBD`. §6 assigns them to 07 (guarantees), 06 (Backstage entry points and consent), 02 (passing identity through and pausing), and 04 (broker, gateway checks and storage), with 05, 01 and 03 as consumers. Policy and approval authority (SD-13), the run record's storage (BD-02), stream format (BD-06) and redaction (BD-09) are relied on, not decided.

Unlike RFC-001, RFC-002 and RFC-200, I didn't add a "Chat Notes" section to the file. PLANNING.md and most of the RELEASE-SCOPE diff were already uncommitted before this pass; I didn't touch PLANNING.md.

