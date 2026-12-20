# ADR-026: Pluggable Enterprise Token Brokers, v1 Custody Roster, and Service-Credential Seeding

- **Status:** Accepted
- **Date:** 2026-12-18
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** ADR-015; ADR-021; ADR-022; ADR-024; ADR-025
- **Dependent REQ IDs:** REQ-400, REQ-417, REQ-434, REQ-436–REQ-437, REQ-440, REQ-642, REQ-052–REQ-056
- **Supersedes:** None

## Context

Enterprises adopting AI Crew Suite already standardize credential custody on existing Identity Providers (Keycloak, Microsoft Entra ID, Okta), Secrets Managers (AWS Secrets Manager, GCP Secret Manager, Azure Key Vault, HashiCorp Vault / OpenBao), or Cloud KMS services. Requiring every deployment to run `apps/token-broker` and provision PostgreSQL custody tables (`credential_payloads`) adds unnecessary operational overhead when an external broker or vault already owns exchange and secret custody. The built-in broker remains useful for local development and lightweight single-instance deployments, but it must be optional rather than a mandatory platform dependency.

Conversely, adding bespoke SDK adapters for every niche vault or secret manager to the v1 core creates maintenance drag, transitive dependency weight, and a release process that blocks enterprise self-service. External teams must be able to ship custom brokers, vaults, and KMS providers as separate npm packages without opening pull requests against core repositories.

Deployments using the built-in `apps/token-broker` also need a secret-safe way to seed and rotate static organization-level service credentials (`standing: 'service'`). Raw secret values must not pass through Backstage or be flattened into worker environment variables.

## Decision

### 1. Optional `apps/token-broker` and Conditional Custody Schema

AI Crew Suite supports two deployment-configured custody modes:

- **`external-broker`:** `apps/token-broker` is omitted entirely. Standard OIDC/RFC 8693 exchange, external Vault/Secret Manager resolution, or an enterprise broker performs credential custody outside the AI Crew Suite workload. Broker-only custody migrations are not applied.
- **`kms-envelope-custody`:** `apps/token-broker` runs as the isolated custody workload and applies its broker-only migrations.

In both modes, core platform persistence remains independent of credential custody:

- `storage-postgres` provides the core application schema and remains independent of broker custody tables.
- Broker-only migrations for `credential_payloads`, `connector_generation_fences`, `credential_refresh_lease`, and `token_broker` database role grants live under `apps/token-broker/migrations/`.
- These broker-only migrations and role grants are applied only when `kms-envelope-custody` is configured.
- In `external-broker` mode, those migrations are skipped and no `credential_payloads` table or `token_broker` custody role grant is provisioned for the platform.

The built-in broker is therefore an optional convenience workload for local development and lightweight single-instance custody, never a mandatory deployment dependency. This preserves the persistence separation established by ADR-022 and the broker custody boundaries established by ADR-015 and ADR-021.

### 2. Tier 1 v1 Enterprise Support Roster

V1 shall focus on four high-leverage standards and cloud primitives that cover the majority of enterprise deployments without heavy vendor SDK sprawl.

1. **Standard OIDC / RFC 8693 Token Exchange (`external-broker`)**
   - Keycloak, Microsoft Entra ID, Okta, Ping Identity, and Authentik shall be supported through standard RFC 8693 token exchange and client credentials.
   - This mode omits `apps/token-broker` and does not provision `credential_payloads`.
   - Token exchange remains provider-instance-specific through the declarative registry established by ADR-025.

2. **HashiCorp Vault and OpenBao (`external-broker` KV v2 / Dynamic Secrets and `kms-envelope-custody` Transit KMS)**
   - A single lightweight HTTP adapter shall support both Vault and OpenBao REST APIs.
   - KV v2 and Dynamic Secrets operate in `external-broker` mode for service and external-broker credentials.
   - Vault/OpenBao Transit implements `KeyProtectionProvider` for DEK wrapping and unwrapping only when `apps/token-broker` is running in `kms-envelope-custody` mode.

3. **Cloud KMS and Secret Managers (`AWS`, `GCP`, `Azure`)**
   - AWS Secrets Manager, GCP Secret Manager, and Azure Key Vault Secrets operate in `external-broker` mode for `standing: 'service'` credentials using cloud workload identity.
   - AWS KMS, GCP Cloud KMS, and Azure Key Vault Keys implement `KeyProtectionProvider` for envelope encryption when `apps/token-broker` runs in `kms-envelope-custody` mode.
   - Cloud provider implementation packages remain broker or infrastructure modules; core packages shall depend only on fixed ports.

4. **Built-In Development and Single-Instance Custody**
   - `LocalNodeCryptoKeyProvider` plus `OAuth2BrokerProvider` provides AES-256-GCM and HKDF envelope encryption with PostgreSQL `credential_payloads`.
   - This is the local-development and lightweight single-instance convenience mode described by ADR-015.

**Explicit v1 Deferrals:** Tier 2 secret/vault products—CyberArk Conjur, Delinea, Infisical, Akeyless, 1Password Connect, and Doppler—are deferred to post-v1. Workload transport authentication through SPIFFE/SPIRE is supported through standard mTLS or JWT-SVID verification and shall not require a dedicated SPIFFE SDK dependency.

### 3. Open Extension Seams for Custom Brokers, Vaults, and KMS

External teams and enterprise platform engineers shall integrate custom brokers, vaults, or KMS providers through separate npm packages without modifying core repositories.

- **Client / External Broker Seam (`@ai-crew-suite/token-broker-client`)**
  - Exposes pluggable `TokenBroker` and `ExternalSecretResolver` ports.
  - Accepts `tokenBroker` through `createExecutionWorker({ tokenBroker })`.
  - Provides a Backstage New Backend System extension point named `tokenBrokerClientExtensionPoint` on `plugins/platform-backend`.

- **Runtime KMS Seam (`@ai-crew-suite/token-broker-runtime`)**
  - Exposes `KeyProtectionProvider` with `wrapKey` / `unwrapKey`.
  - Exposes `createTokenBrokerApp({ keyProvider, ... })` as a composition helper for custom HSM/KMS providers behind a thin broker entrypoint.

There shall be no Backstage Admin UI for Vault paths or secret bindings. Infrastructure bindings from `providerInstanceId` to Vault paths or cloud secret ARNs remain declarative in `app-config.yaml` or GitOps configuration. Backstage UI surfaces remain focused on developer self-service, including `Connected Accounts` and `AWAITING_REAUTH` reconnection.

### 4. Service-Credential Seeding and Live Rotation

The built-in `apps/token-broker` shall support two broker-local mechanisms for `standing: 'service'` credentials. Both shall share one internal `upsertServiceCredential()` path.

`upsertServiceCredential()` shall:

1. Validate that `standing === 'service'`.
2. Reject user-standing payloads.
3. Wrap a fresh DEK through `KeyProtectionProvider`.
4. Atomically update `connections` and `credential_payloads` using `compareAndSwapSecret`.
5. Record a structured audit event for the credential update.

The supported mechanisms are:

1. **Declarative Startup Seed File (`TOKEN_BROKER_SEED_FILE`)**
   - Reads secret references on startup to bootstrap service credentials.
   - Each entry shall use `secretFile` or `envVar`; JSON/YAML seed files shall never contain plaintext tokens.
   - This mechanism is suitable for local development and lightweight single-instance setup.

2. **Break-Glass Broker Admin API (`POST /internal/v1/admin/credentials/service`)**
   - Requires break-glass admin authentication through mTLS or `TOKEN_BROKER_ADMIN_TOKEN`.
   - Allows live runtime rotation without restarting `apps/token-broker`.
   - Strictly rejects payloads whose `principal_kind` is `user`.

**Deferred CLI Convenience:** `ai-crew-suite broker set-service-token --instance <providerInstanceId> --token-file <path> [--broker-url <url>]` on `@ai-crew-suite/cli` is deferred to post-v1. If added later, it shall read secrets only from `--token-file` or `stdin` and shall never accept secret values in CLI flags.

## Alternatives Considered

1. **Mandatory `apps/token-broker` Deployment for All Environments** — Rejected because enterprises with Keycloak, Entra ID, Vault, or Cloud Secret Managers should not operate an extra custody daemon or provision unused database tables.
2. **Building All Tier 2 Vault SDKs into Core Before v1** — Rejected due to heavy transitive dependency weight, complex test matrices, and unvalidated maintenance overhead before customer demand.
3. **Backstage Admin UI for Secret/Vault Bindings** — Rejected because secret path mappings belong in GitOps/infrastructure configuration, and exposing secret management in Backstage weakens the custody isolation established by ADR-015 and ADR-021.

## Consequences

- `apps/token-broker/migrations/` owns broker-only tables and the `token_broker` database role grants. External-broker deployments do not apply these migrations.
- `packages/storage-postgres` and core platform persistence remain independent of credential custody; external-broker deployments require no broker storage schema.
- `token-broker-client` becomes the public client/seam for external broker resolution and broker transport, while preserving the short-lived credential behavior in ADR-024.
- `token-broker-runtime` becomes the runtime/KMS composition seam for `KeyProtectionProvider` implementations and thin broker applications.
- `plugins/platform-backend` exposes `tokenBrokerClientExtensionPoint` so separate npm packages may register external broker clients without core pull requests.
- `@ai-crew-suite/cli` does not add `set-service-token` in v1; secret seeding and rotation remain broker-local and configuration/GitOps-operated.
- Service credential updates use the same atomic custody, CAS, fresh-DEK, and audit path regardless of whether the secret originated from a startup seed file or the break-glass admin API.
- Backstage does not gain Vault path or Cloud secret ARN administration; declarative configuration remains the source of truth, while Backstage UI continues to govern connections and reauthentication.
- This decision strengthens the mode separation of ADR-015, the direct PostgreSQL role isolation of ADR-022, the short-lived grant boundary of ADR-024, and the provider-instance registry of ADR-025.

## Sources

- `TOKEN_BROKER_ANALYSIS.md` — broker split, migration isolation, provider-neutral runtime, and service credential custody analysis
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — custody modes and pluggable credential exchange
- `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md` — tenant/principal identity and service standing
- `docs/adr/ADR-022-direct-postgres-driver-over-backstage-database-manager.md` — direct PostgreSQL persistence and asymmetric role isolation
- `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md` — short-lived credential wire grants and secret-envelope isolation
- `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — provider-instance registry and protocol-generic broker routing
