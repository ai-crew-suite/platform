# ADR-021: Tenant/Principal Identity and Credential Delegation

- **Status:** Accepted
- **Date:** 2026-12-07
- **Originating Subsystem:** 02 Durable Execution Engine
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)
- **Related Candidates:** `BD-05` (resolves); `OWN-12` (resolves); `CF-05`, `SD-08`, `3.4.UR-03` (resolved by [ADR-015](./ADR-015-token-broker-custody-and-pluggable-credential-exchange.md)); `SD-01` (tenancy by [ADR-001](./ADR-001-single-organization-tenancy.md)); `3.6.UR-07`; `3.2.PL-17`; `3.6.PL-20`; `3.4.PL-08`; `3.7.PL-06`; `3.7.PL-12`; `3.6.PL-07`; `3.6.PL-11`; P14
- **Dependent REQ IDs:** REQ-003, REQ-009, REQ-012, REQ-014, REQ-016–REQ-018, REQ-047, REQ-054–REQ-055, REQ-100, REQ-102–REQ-105, REQ-111–REQ-112, REQ-124–REQ-125, REQ-129, REQ-131, REQ-210, REQ-215, REQ-217–REQ-218, REQ-220, REQ-225–REQ-226, REQ-240, REQ-301, REQ-306, REQ-308, REQ-315, REQ-317, REQ-322, REQ-325, REQ-327–REQ-330, REQ-402, REQ-406, REQ-412–REQ-415, REQ-417, REQ-437, REQ-439, REQ-503, REQ-506, REQ-510, REQ-515, REQ-523–REQ-524, REQ-527, REQ-601–REQ-602, REQ-605–REQ-608, REQ-613, REQ-617–REQ-618, REQ-620–REQ-621, REQ-623–REQ-624, REQ-626, REQ-628–REQ-631, REQ-633, REQ-635, REQ-641
- **Supersedes:** None

## Context

Every subsystem assumes a verified `tenantId` and principal, and every long-running run eventually calls an external system on someone's behalf. Discovery agreed on the headline rule (CD-08: no live credentials in Temporal) but left the contract undefined: which carrier is authoritative (I1), whether references prove anything (I2), who holds the live token (I4), whose authority unattended work uses (I10), and how Backstage tokens are obtained from out-of-process workers (I11). RFC-200 reserves a `RunEnvelope` identity slot and an internal worker-to-control-plane API and defers both to BD-05; RFC-002 defines `suspend`/`terminal` dispositions but needs BD-05 to classify access failures. ADR-001 already fixed the tenancy meaning of `TenantRef`, and ADR-015 already fixed Token Broker custody modes and the `KeyProtectionProvider` / `CredentialExchangeAdapter` seams (resolving CF-05 / SD-08 / `3.4.UR-03`). This ADR locks the remaining identity and delegation contracts (RFC-201 Q1–Q17 resolved), binding them to ADR-001, ADR-015, ADR-007 (governance), ADR-014 (resilience), and ADR-020 (worker topology).

## Decision

### 1. Authoritative Identity Carrier & Run-Record Binding

- **`RunEnvelope.identity` (start args) is the sole authoritative carrier** (RFC-201 §2.3/§2.5). Temporal headers carry a derived copy for the Lane 3 infrastructure interceptor (ADR-019); headers get exactly the same content rules because they are likewise recorded in workflow history. Identity is immutable for the run's lifetime, including across `continueAsNew` and child runs (child runs record `parentRunId` and inherit `TenantRef`/initiator/attributed actor unchanged).
- **Search attributes and memo are minimized (Q12, Q17 resolved).** They carry only `runId`, `TenantRef`, trigger, and definition fields. Entity refs, connection IDs, display names, emails, and group membership are excluded from search attributes, memo, spans, and logs (PII exclusion from `RunIdentity`); ownership refs may be kept only as a dated attribution snapshot in the run record, never as authority.
- **References are claims; the run record is the proof.** The control plane writes the authoritative run record (`RunStore`, BD-02) with `RunIdentity` before `startWorkflow`, idempotently on the same `runId`. Before any credential is resolved, the capability gateway verifies `(runId, TenantRef, initiator, connectionId)` against that record; a workflow started directly against Temporal without a run record fails closed (`terminal`, security audit). Run-record reads may be cached only for one attempt, never across attempts.
- **Ingress resolution** (06) is server-side only: `httpAuth` (no anonymous fallback), `userInfo`, `TenantResolver` (ADR-001), policy-port authorization, run-record write, then `startWorkflow` with `RunEnvelope.identity` from the same values. Caller-supplied tenant/user IDs are ignored for authority. All checks and credential acquisitions run in Activities (CD-04); replay never re-acquires a credential.

### 2. Dedicated `TokenBroker` Architecture

- **Option B2 is required for platform custody; B1 at launch without M4 (Q5 resolved).** The `TokenBroker` is a provider-agnostic, intent-bound port (`acquire(CredentialIntent)`) with no `get user token` API; it verifies tenant, run binding, connection status/permissions, destination binding, and standing before decrypting or refreshing anything. Where `kms-envelope-custody` (M4) is enabled the broker is an isolated service reached over **`POST /internal/v1/tokens/exchange`** (one of ADR-020's closed 3-endpoint internal APIs), holding its own workload identity and exclusive `CredentialStore` decrypt rights. B1 (broker in the capability-worker pool) is sufficient when no M4 is enabled; improving to B2 requires no caller change. B3 (credential-injecting egress proxy) is a later high-compliance seam, not a launch requirement.
- **Custody defaults (per ADR-015):** `ephemeral-interactive` is the launch default — short-lived access tokens only, expiry suspends for re-consent with zero silent fallback to broader service credentials. `kms-envelope-custody` is an approved opt-in (PostgreSQL `generation` CAS refresh fencing, account pinning, revocation, and `AuditLogSink` in the built-in broker) and is gated on B2. The built-in broker is primarily for development and lightweight single-instance deployments. `external-broker` (for example OpenBao/Vault or an external OAuth/OIDC token exchange provider) is expected for horizontal scaling, high availability, and compliance-grade custody, delegating custody without changing the gateway.
- **Key protection:** zero vendor KMS SDKs in core; pluggable `KeyProtectionProvider` with built-in `LocalNodeCryptoKeyProvider` (`node:crypto` AES-256-GCM + HKDF, default in `dev`/`test`, explicit opt-in for production). `CredentialStore` and `ArtifactSink` encryption never share keys, purposes, or decrypt permissions. AEAD associated data binds `(TenantRef, connectionId, principal, providerInstanceId, purpose, generation)` — never the KEK version (I12 resolved). Per-tenant keys are optional (BYOK, DF-13 alignment; Q13 resolved); `(tenantId, principalId)`-scoped contexts and DEKs are mandatory per ADR-001. Consent/callback ownership sits with the broker (06 owns routes, never persists/decrypts credentials), with revision pinning `(tenantId, principalId, connectorId, connectorRevisionDigest, requestedScopes, callbackNonce, expiresAt)` and `flow_mismatch` / `connector_changed` / `expired` rejection.
- **Model credentials (Q15 resolved):** platform model provider keys are deployment credentials selected by credential profile (RFC-002 §2.8) and are not standing. Tenant-supplied model/API keys (`3.6.UR-07`) are runtime-managed secrets under this broker with service standing, scoped to the ADR-001 administrative boundary and principal.

### 3. Standing, Anti-Substitution, Access-Loss Classification & Verified Resume

- **Standing is declared per call and never substituted (P14).** `user`, `service:<scope>`, or `service+actor`; the capability declares, policy narrows, and failure never falls back to a broader standing. Standing participates in cache identity and model routing eligibility.
- **`AWAITING_REAUTH` TTL (Q7 resolved): default 7 days (`168h`), configurable 1 hour–30 days** (the human-suspension ceiling), within ADR-020's `maxSuspensionTtl + 5d` (35-day) version retention. Elapse ends the run with `reauth_expired`.
- **Revocation classification (Q8 resolved):** `security_revoked` → `terminal` (`access_revoked`, pending approvals cancelled); `admin_revoked` (routine admin disconnect) → `suspend` in `AWAITING_REAUTH`. Both are audited. Break-glass revocation marks connections `revoked`, invokes provider revocation where supported, and blocks new acquisitions immediately; in-flight attempts finish bounded by attempt timeout/token lifetime.
- **Standing/RBAC freshness (Q14 resolved):** `write`/`destructive` capabilities use `0s` TTL (fresh evaluation every attempt); `read` capabilities use a bounded `30s` TTL (configurable `0s`–`60s`), keyed strictly by `(tenantId, principalId, capabilityId, standing, connectionId)`, never shared across tenants, and invalidated immediately on revocation or offboarding.
- **Verified resume.** The resume signal is untrusted input — it only means "go and check". Reconnect must resolve to the same tenant, principal, `providerInstanceId`, and pinned `providerAccountId` (else `ACCOUNT_MISMATCH_ON_RECONNECT`); the broker updates the connection in place (`generation + 1`, `connectionId` unchanged); a verification Activity re-reads the connection and re-checks standing/run authorization before execution resumes. No broker signing key is needed.
- **Approval continuity (Q16 resolved via RFC-400 / ADR-007):** an approval granted before a pause still applies after resume only if it passes a CAS (compare-and-swap) validation on the approval digest and generation — unchanged, unexpired, approver still holding standing. Any mismatch requires fresh approval.

### 4. Unattended Run Authority & Internal Service Authentication

- **Explicit execution principal (Q9 resolved).** Every schedule declares an `executionPrincipal`: the owner (initiator = owner; re-validated at each fire and each attempt; `user`-standing works only under M1/M4) or a registered service principal (owner recorded as attributed actor via `service+actor`; `user`-standing unavailable). Webhooks resolve via verified provider signature (P13) with service-principal initiator; upstream actors map to attribution only. Child runs inherit identity and may only use bindings the parent holds. **Offboarding the owner pauses the schedule** — it never silently continues or transfers; resuming or transferring requires explicit re-authorization by the new execution principal.
- **Internal service authentication (Q11 resolved).** Worker to control plane and gateway to broker calls use workload authentication (mTLS or short-lived signed service JWT), plus run-record binding on every call: the callee authorizes the run's tenant and principal, not the worker's identity alone. Only the capability-execution pool identity may call the broker. Per-attempt attestation tokens are not added. Every internal call is audited with workload identity, `runId`, tenant, principal, and decision. Outage maps to a `503` retryable dependency failure, never to "allow".
- **Backstage bridge (Q10 resolved).** Workers call internal Backstage capabilities (Catalog, Scaffolder, TechDocs) through the control-plane internal API, which calls the target plugin with its own service credentials, records the run's principal as attributed actor, and applies any evaluable user-level filtering. Backstage offers no supported per-user permission evaluation without user credentials at launch, so user-filtered internal reads run under service standing and are disclosed as such in the run inspector and audit. No Backstage user/refresh tokens are persisted for workers and no impersonation tokens are minted; closing the user-filtered gap is an SD-13 follow-up.

## Alternatives Considered

1. **Headers or memo as the authoritative carrier** — Rejected. Headers and memo are recorded in history like args; search attributes are additionally visible to namespace readers and not codec-encoded. A single authoritative `RunEnvelope.identity` plus run-record verification is the only design that makes "reference vs. proof" enforceable.
2. **Standing fallback on `user` failure (fallback to `service`)** — Rejected (P14). It silently escalates privilege whenever a user's grant is insufficient, violating least-privilege and making audit attribution false.
3. **Trusting the resume signal (or signing it with a broker key)** — Rejected. Temporal authorizes signals per namespace, not per run principal; a signature adds a new secret without removing the need to re-check state, and is fragile against forged/replayed signals.
4. **Implicit schedule identity ("run as creator") without an execution principal** — Rejected. It conflates attribution with authority, fails silently on offboarding, and cannot express service-principal execution.
5. **Per-attempt attestation tokens for internal calls** — Rejected (Q11). Worker-minted tokens prove nothing against a compromised worker; control-plane-minted tokens would be bearer tokens in workflow history (CD-08).
6. **`executeWithGrant` (broker performs the upstream call)** — Rejected at launch. SDK-bound protocols (SigV4, Kubernetes, gRPC) are hard to proxy; kept as the B3 / Option D seam.
7. **Embedding `SecretEnvelope` in workflow history / state** — Rejected (CD-08). Envelopes are in-memory only, redacted on serialization/inspection, and a boundary validator rejects any credential-shaped value in state, signals, or results.
8. **Emulating user-filtered Backstage reads with impersonation tokens** — Rejected. Minting impersonation tokens for workers stores user credentials where they do not exist and hides the SD-13 gap instead of disclosing it.

## Consequences

- **01:** No author API may set or override identity; any `ctx` identity view is read-only, non-secret, and derived from `RunIdentity`.
- **02:** `RunIdentity` in `RunEnvelope`; Lane 3 interceptor and per-attempt binding; immutability across `continueAsNew`/child runs; `AWAITING_REAUTH` with 7d default TTL and verification Activity; execution-principal stamping and per-fire re-validation; boundary validator.
- **03:** Model routing eligibility evaluated against the run's verified `TenantRef`; tenant-supplied keys (`3.6.UR-07`) under broker service standing.
- **04:** `TokenBroker` port (dedicated `POST /internal/v1/tokens/exchange` under B2), standing declarations, anti-substitution, run-binding/destination checks, `CredentialStore`/`KeyProtectionProvider`, account pinning, refresh coordination, and revocation all broker-internal.
- **05:** Memory, vector, and cache scope keys derive from the verified `TenantRef`/principal; read-time authorization re-check.
- **06:** Ingress resolution, service-principal registration, admission-time run-record binding, consent routes with revision pinning, connections/re-consent UI, internal API authentication and run binding (with ADR-020), tenant-first anti-IDOR checks. Consent persistence moved from 06 to 04.
- **07:** Carrier rules extending CD-08, no-fallback guarantee, secret-leak/canary test standard, required identity facts in audit (actor / credential standing / approval separate per P14), CF-05 credential policy, key-protection properties and production gate, broker assurance gates and alerts.
- Resolves **BD-05** and **OWN-12**, Q1–Q17. Ratifies [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md) as `Accepted → ADR-021`. CF-05 / SD-08 / `3.4.UR-03` remain resolved by ADR-015; SD-01 remains resolved by ADR-001.

## Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Long `AWAITING_REAUTH` pauses keep old worker versions alive | Cost of draining pollers | 7d default TTL sits within ADR-020's 35d retention ceiling; `1h`-`30d` configurable bounds the worst case |
| `read` cache (30s) delays revocation visibility | Stale permission used for up to 30s | `0s` for `write`/`destructive`; strict cache key; immediate invalidation on revocation/offboarding |
| Compromised capability worker acts for active runs | Credential use within administrative boundaries | Pool separation, short attempts, B2 broker isolation, run-record binding, audit |
| B2 broker is an extra service and network hop | Latency and deployment complexity | Port is B-tier-independent; B1 suffices without M4; hop is bounded to per-attempt acquisition |
| Schedule pause on offboarding surprises operators | Scheduled runs stop if unnoticed | Paused state is explicit in UI/audit; resume requires re-authorization, never silent transfer |
| User-filtered Backstage reads run under service standing | Broader-than-user visibility | Disclosure in run inspector/audit; no impersonation; SD-13 follow-up |
| Broker / KEK compromise | Tenant credential exposure | Separate seams, per-`(tenantId, principalId)` contexts, break-glass revocation, key-compromise runbook, `token.dek.unwrapped` audit |

## Sources

- `docs/rfc/RFC-201-identity-and-tenant-context.md` — S2.1-S2.14 normative contracts; S3 Decisions A-G; S5 Q1-Q17 resolutions
- `docs/adr/ADR-001-single-organization-tenancy.md` — `TenantRef` meaning and server-side resolution (SD-01)
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — custody modes, `KeyProtectionProvider`, `CredentialExchangeAdapter` (SD-08, CF-05, `3.4.UR-03`)
- `docs/adr/ADR-007-capability-governance-and-approval-authority.md` / RFC-400 — approval authority and CAS continuity (Q16)
- `docs/adr/ADR-014-resilience-retry-ownership-and-local-cooldowns.md` / RFC-002 — `suspend`/`terminal` dispositions
- `docs/adr/ADR-019-portable-core-and-controlled-middleware.md` / RFC-001 — Lane 3 identity interceptor
- `docs/adr/ADR-020-control-plane-and-worker-topology.md` / RFC-200 — closed 3-endpoint internal API, version retention ceiling
- `docs/requirements/RELEASE-SCOPE.md` — BD-05, OWN-12, P14, SD-04, SD-09, SD-10, SD-13, SD-14; `3.6.UR-07`
