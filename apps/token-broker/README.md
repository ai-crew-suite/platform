# `@ai-crew-suite/token-broker`

> **Architectural Zone:** Zone D (Composition Root — Isolated Token Broker Workload) — `ADR-015` / `ADR-019` / `ADR-021`
> **Workstream Owner:** W04 (`docs/implementation/04-capability-and-broker.md`)

`@ai-crew-suite/token-broker` is the isolated **Token Broker** service executable for **AI Crew Suite** (`ADR-015` / `ADR-021` Q5). It serves as the sole workload authorized to hold OAuth client secrets, Key Encryption Key (KEK) unwrap privileges, and optional encrypted user refresh-token custody—ensuring long-lived credentials and decryption rights never enter general capability-execution worker pods or the Backstage control plane.

## Bootstrap and KMS selection

`yarn workspace @ai-crew-suite/token-broker start` requires
`TOKEN_BROKER_DATABASE_URL`, `TOKEN_BROKER_INTERNAL_SERVICE_TOKEN`, a distinct
`TOKEN_BROKER_BREAK_GLASS_TOKEN`, and `TOKEN_BROKER_KEY_ID`. Development and
test select `local-node` only when `TOKEN_BROKER_KMS_PROVIDER` is omitted or
explicitly set and require `TOKEN_BROKER_LOCAL_MASTER_KEY_BASE64` to decode to
exactly 32 bytes. Production and regulated deployments must explicitly select
`vault-transit`, `aws-kms`, `gcp-kms`, or `azure-keyvault`; they cannot select
the local provider.
It listens on `127.0.0.1:7010` by default;
set `TOKEN_BROKER_PORT` to choose another port. The database must already be
migrated and the broker role must have access to its required tables. Startup
uses `TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS=16`,
`TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH=64`,
`TOKEN_BROKER_MAX_STARTUP_KEK_PROBES=32`, and
`TOKEN_BROKER_PITR_RETENTION_DAYS=35` by default and fails before listening
if those ceilings or the active and historical KEK probes are invalid.
When `TOKEN_BROKER_ALLOWED_KEK_IDS` contains historical IDs,
`TOKEN_BROKER_KNOWN_KEK_VERSIONS` must declare exact per-ID values as
`kek-active=v2;kek-legacy=v1|v0`; versions are never inferred across KEK IDs.
The connection must use the non-superuser `token_broker` PostgreSQL role
without row-level-security bypass; an owner connection is not accepted.

This bootstrap does **not** configure a credential provider: the frozen provider
registry remains empty and unresolved provider instances fail closed. Do not
use it as a production broker or assume that a healthy listener can issue
credentials.

## Responsibilities

- **Authenticated Token Exchange API (`POST /internal/v1/tokens/exchange` — `ADR-020` Q13 / `ADR-021`):**
  - Accepts destination-bound `CredentialIntent` requests from authorized capability-execution worker pools (`act.capability` / `act.provider.*`), authenticated via workload mTLS or short-lived signed service JWTs.
  - Verifies the run's authoritative binding (`runId`, `tenantRef`, `initiator`, `connectionId`, non-terminal run status) against `RunStore` before decrypting or refreshing any credential (`I2` / `ADR-021`).
  - Returns short-lived, single-origin `SecretEnvelope` leases bound to the current Activity attempt—never returning long-lived refresh tokens or raw KEK/DEK material.
- **Resume Verification API (`POST /internal/v1/connections/verify-reauth` — `ADR-021` §2.10):**
  - Confirms the run/principal binding, current connection status and provider account, completed consent flow, connector revision digest, and requested scopes against broker-owned metadata. Revoked access, account changes, missing flows, or pin mismatches fail closed.
- **Layered Custody Modes & Zero-External-KMS Default (`ADR-015` / `ADR-021` Q5):**
  - Supports `ephemeral-interactive` (default when server-side refresh storage is disabled; suspends runs to `AWAITING_REAUTH` on expiry), `external-broker` (enterprise OIDC / RFC 8693 token exchange), and opt-in `kms-envelope-custody` (`M4`).
  - Ships with a zero-SDK **`LocalNodeCryptoKeyProvider`** for `development` and `test` only. Production and regulated deployments must compose Vault Transit or an independently installable AWS, GCP, or Azure KMS adapter; the local provider has no production opt-in.
  - Emits secret-free `AuditLogSink` events (`token.dek.unwrapped`, `TOKEN_CONNECT`, `TOKEN_USE`, `TOKEN_REFRESH_FAILED`, `TOKEN_GRANT_REVOKED`) on every custody operation (`ADR-008` / `ADR-015`).
- **OAuth Exchange, Account Pinning, Coordinated Refresh & Revocation (`ADR-015` / `ADR-021` §2.9-§2.10):**
  - Composes `@ai-crew-suite/token-broker-runtime` lifecycle providers through the frozen provider-instance registry. P3 retains deprecated P11 compatibility providers for **GitHub** and **Atlassian (Jira/Confluence)**, but the canonical P5 OAuth2 implementation remains a later phase.
  - Uses PostgreSQL `generation` CAS fencing for single-instance refresh correctness, rechecks connection state, rejects stale generations, and supports immediate break-glass revocation (`security_revoked` → `terminal` vs. `admin_revoked` → `suspend`).
  - This workload is a zero-external-dependency convenience default for local development and lightweight single-instance deployments. Deployments requiring horizontal scaling, high availability, or enterprise KMS/vault replication should use `external-broker` mode with an external token broker, KMS, vault, or OAuth/OIDC token-exchange provider rather than horizontally scaling this built-in broker.
- **OpenTelemetry & Cluster-Internal Health (`src/health.ts` — `ADR-003` / `ADR-008`):**
  - Installs the OTel SDK with mandatory `RedactionEngine` span processing and exposes a cluster-internal `/healthz` and `/metrics` endpoint with zero public ingress.

## KEK Rotation / Rewrap & Disaster Recovery Runbook

> **Disaster recovery control:** This runbook operationalizes HIPAA
> `164.308(a)(7)` contingency planning and SOC-2 `A1.2` recovery/resilience
> requirements. It is not a certification claim; the complete deployed
> environment, governance, tested recovery procedures, and retained evidence
> determine compliance.

1. Confirm that the PostgreSQL PITR retention window and
   `TOKEN_BROKER_PITR_RETENTION_DAYS` agree. The broker default is `35` days;
   configure the environment variable explicitly when the deployed PITR window
   differs. PITR and KEK retention settings must use the same recovery horizon.
2. Activate the new KEK or KEK version in the approved KMS/Vault provider.
   Verify that both the current key version and every key version still
   referenced by `credential_payloads` are present and enabled.
3. Call the authenticated break-glass operation
   `POST /internal/v1/admin/credentials/rewrap` with the required ticket and
   reason. Repeat it as needed; the operation is idempotent and returns
   `{ rewrappedCount, remainingDeprecatedCount, safeKeyDeletionAfterUtc }`.
   Record the full secret-free response in the incident/change record.
4. Do not schedule or approve old-KEK/key-version destruction until
   `remainingDeprecatedCount === 0`. The returned `safeKeyDeletionAfterUtc`
   is the exact PITR-safe UTC timestamp for the current configured recovery
   window. Never destroy the old key before that timestamp.
5. Enforce KMS/Vault key-version retention and scheduled-deletion windows that
   are **strictly greater than or equal to** the PostgreSQL Point-in-Time
   Recovery (PITR) backup retention window. For example, use at least `35`
   days for both the KMS/Vault key-version/deletion window and PostgreSQL PITR
   retention. A scheduled deletion occurring before the PITR-safe horizon is
   a fail-closed recovery violation.
6. Before old-KEK destruction, perform and retain evidence for a PITR restore
   drill covering credential rewrap and decrypt/read recovery. Verify that the
   startup KEK health probe succeeds, that no disabled/missing key version is
   referenced, and that the broker can recover without secret-bearing
   overrides or unsafe key re-enablement.

If rewrap is partial or fails, stop scheduling destruction, keep the old KEK
version active and restorable, rerun the idempotent rewrap operation, and
escalate any startup probe finding that reports a missing, disabled, or
scheduled-for-imminent-deletion key version. Do not bypass fail-closed startup
checks or destroy an old KEK while deprecated payload references remain.

## Boundary Rules

Per `ADR-015`, `ADR-019`, `ADR-020`, `ADR-021`, and `3.7.PL-17`:

- **Exclusive Custody & Broker Entrypoint Consumer:** The **only** workload permitted to import `@ai-crew-suite/storage-postgres/broker` and hold database grants to `credential_payloads`. Broker runtime ownership comes from `@ai-crew-suite/token-broker-runtime`; `@ai-crew-suite/capability-adapter/broker` is compatibility-only through P11.
- **No Temporal Polling (`00-IMPLEMENTATION-PLAN.md §1`):** Serves the internal HTTP/mTLS exchange API only; must **never** instantiate a Temporal worker or poll Temporal task queues.
- **No Zone D-to-D Imports (`3.7.PL-17`):** Must **never** import directly from `apps/execution-worker`.

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 1, Workstream `W04`, Layer 3 `S3`)
- **Workstream Plan:** `docs/implementation/04-capability-and-broker.md`
- **Requirements:** `docs/requirements/04-tool-and-capability-registry.md` (`REQ-410`, `REQ-413`-`REQ-417`, `REQ-426`) and `07-nfrs-security-observability.md` (`REQ-014`-`REQ-018`)
- **ADRs & RFCs:** `ADR-001`, `ADR-008`, `ADR-015`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-004`, `RFC-201`, `RFC-400`
