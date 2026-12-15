# ADR-015: Token Broker Custody and Pluggable Credential Exchange

- **Status:** Accepted
- **Date:** 2026-12-03
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-201](../rfc/RFC-201-identity-and-tenant-context.md)
- **Related Candidates:** **SD-08** (resolves); **CF-05** (resolves); `3.4.UR-03` (resolves); **BD-05** (credential-delegation dimension; tenancy resolved by [ADR-001](./ADR-001-single-organization-tenancy.md)); aligns **DF-06** and **DF-13**; **P14**; **CD-08**, **CD-12**
- **Dependent REQ IDs:** REQ-017–REQ-019, REQ-217, REQ-403–REQ-404, REQ-410, REQ-413–REQ-417, REQ-421, REQ-426, REQ-607–REQ-609, REQ-638, REQ-640
- **Supersedes:** None

## Context

RFC-201 left two coupled questions open as inputs to SD-08. First, where vendor-specific OAuth refresh / STS / GitHub App token exchange lives: discovery 04 scattered `TokenBrokerProviderAdapter` logic across broker, gateway, and drivers, risking hardcoded provider switches in core (against CD-12: provider IDs are open strings; core never switches on provider identity). Second, where runtime-created refresh tokens live: 07 §Environment-Driven Credentials Policy ("no vendor KMS SDKs in core; environment-injected secrets only") conflicts with 04 §`CredentialStore` Interface (KMS envelope-encrypted per-user OAuth tokens) — CF-05. Release-scope `3.4.UR-03` asked for day-one providers and refresh-token storage together. DF-06 separately defers Backstage's experimental `coreServices.connections` framework (hard-coded 21-type registry; custom `ConnectionType` registration not yet public), so static bootstrap credentials need a launch seam that can adopt `ConnectionsService` later without changing drivers. DF-13 defers customer-managed BYOK key-rotation workflows (ADR-008), so envelope keys need key-version metadata preserved without launching BYOK.

## Decision

### 1. Provider-agnostic core `TokenBroker`; driver-contributed `CredentialExchangeAdapter`s (SD-08, DF-06)

Core owns custody, not exchange. The platform `TokenBroker` is provider-agnostic: it exposes an intent-bound `acquire(CredentialIntent)` port (RFC-201 §2.6) keyed by an open `providerId: string` (CD-12 spirit) and never embeds vendor-specific OAuth or STS exchange logic, provider SDKs, or provider switches. It owns, for every standing: encrypted storage coordination, PostgreSQL `generation` CAS refresh fencing, revocation, and `AuditLogSink` records. RFC-201 §2.14 defines `CredentialExchangeAdapter`:

```typescript
export interface CredentialExchangeAdapter {
  readonly providerId: string; // open string; core never switches on it
  /** service standing: static bootstrap lookup + exchange (DF-06 seam) */
  resolveServiceCredential(ctx: ServiceCredentialContext): Promise<CredentialLease>;
  /** user standing: OAuth authorization-code exchange */
  exchangeCode(ctx: ExchangeCodeContext): Promise<ExchangedCredential>;
  /** user standing: refresh-token rotation (delegates custody to TokenBroker) */
  refreshToken(ctx: RefreshTokenContext): Promise<ExchangedCredential>;
}
```

Each driver plugin registers one `CredentialExchangeAdapter` alongside its capability drivers into `TokenBroker` via Backstage backend DI (`createBackendModule` extension points). By standing:

- **`service` standing (DF-06 alignment):** the adapter encapsulates static bootstrap credential lookup and exchange (`app-config.yaml` / `integrations` / `coreServices.rootConfig` at launch). This preserves the factory seam: when custom `ConnectionType` registration becomes a public Backstage API, adapters swap lookup internals to `coreServices.connections` without changing driver or `TokenBroker` contracts. Backstage PostgreSQL (`pgvector`) stays on `coreServices.database`.
- **`user` standing (SD-08):** the adapter implements vendor-specific OAuth authorization-code exchange and refresh-token rotation (`exchangeCode()`, `refreshToken()`), reusing Backstage `auth-backend` consent flows, and delegates all encrypted storage, generation/CAS refresh fencing, revocation, and audit logging to `TokenBroker`. No adapter persists a raw refresh token itself.

**Day-one bundled `user`-standing adapters (V1 launch):** first-party `CredentialExchangeAdapter` implementations ship for **GitHub** and **Atlassian (Jira/Confluence)** only. All other V1 categories use `service` standing or interactive short-lived tokens until additional adapters are registered. Adding a provider means registering a new adapter — zero core changes (CD-12).

### 2. Pluggable `KeyProtectionProvider` and isolated `CredentialStore` (CF-05, DF-13)

Core depends only on the `KeyProtectionProvider` interface (`generateDataKey`, `decryptDataKey`). **Zero vendor KMS SDKs in core** — CF-05 is resolved by narrowing "environment injection is the only mechanism" to static deployment secrets (07 sign-off recorded in RFC-201 Q6), while runtime-created per-user credentials go through `CredentialStore` + this port.

- **Seams stay distinct.** `CredentialStore` (user OAuth refresh tokens in PostgreSQL) is strictly separate from `ArtifactSink` checkpoint-payload encryption (`3.7.PL-13`, RFC-004 / ADR-008): separate tables, separate access controls (decrypt rights reserved for the broker custody workload, never Backstage API controllers or reasoning workers), and separate AAD-bound encryption contexts binding `(tenantId, principalId, providerId, kekId)` (aligning with DF-13's key-version metadata seam). The two may share the `KeyProtectionProvider` port, never keys, key purposes, or decrypt permissions. AEAD associated data binds `(TenantRef, connectionId, principal, providerInstanceId, purpose, generation)` — never the KEK version, so re-wrapping replaces only the wrapped DEK (RFC-201 I12).
- **Built-in `LocalNodeCryptoKeyProvider`** (`node:crypto` `AES-256-GCM` + `HKDF`, zero external dependencies) is enabled by default in `development`/`test` and gated behind explicit opt-in (`allowLocalMasterKeyInProduction: true`) for lightweight single-instance or air-gapped Kubernetes Secret deployments. This built-in `apps/token-broker` workload is a zero-external-dependency convenience default, primarily intended for development and single-instance deployments. It is not the custody architecture for horizontally scaled high-availability or compliance workloads. Production use of the local provider without the flag fails boot (CD-14).
- **Cloud/enterprise KMS implementations** (AWS KMS, GCP KMS, Azure Key Vault, HashiCorp Vault / OpenBao Transit) ship strictly as optional Backstage backend infrastructure modules (`-node` + `createBackendModule`), never as Subsystem 04 agent tools and never in core packages.
- **Every DEK unwrap emits a secret-free `AuditLogSink` event** (`token.dek.unwrapped`, RFC-004) for parity with cloud KMS audit trails.

### 3. Explicit refresh-token custody modes (SD-08 part 2)

`TokenBroker` supports three deployment-configured custody modes (`app-config.yaml` / `config.d.ts`, `3.6.PL-11` per RFC-201 §2.8). `service` standing is an orthogonal axis, not a custody mode:

| Mode | Meaning | Unattended `user` standing |
| :--- | :--- | :--- |
| `ephemeral-interactive` (default when server-side refresh storage is disabled) | Caches only short-lived access tokens for immediate execution. Multi-day resumption past token expiry cleanly triggers `reauth_required` suspension (RFC-201, RFC-002, P14) with zero silent fallback to broader service credentials. | No — suspends for re-consent |
| `kms-envelope-custody` (approved opt-in server-side custody) | Stores encrypted refresh tokens in `CredentialStore` wrapped via `KeyProtectionProvider`, uses PostgreSQL `generation` CAS fencing for refresh correctness on a single built-in broker instance, and provides explicit user/admin revocation endpoints and `AuditLogSink` records. Requires RFC-201 Decision B tier B2 (separate broker workload) before enablement. | Yes |
| `external-broker` (optional enterprise OIDC / token-vault adapter) | Delegates refresh custody to an external KMS, secret-custody, or token-exchange service (for example OpenBao/Vault or an external OAuth/OIDC token exchange provider) without changing `CredentialExchangeAdapter` or `CapabilityGateway` contracts. | Yes, if the broker supports it |

The normative interfaces, failure classifications, and verification requirements are defined by RFC-201 (§2.6-§2.10, §2.14).

## Alternatives Considered

1. **Hardcoded provider exchange inside `TokenBroker`** — Rejected: violates CD-12, couples core to vendor SDKs and OAuth quirks; every new provider becomes a core change.
2. **Platform custody for every user-standing provider by default** — Rejected: makes the platform a high-value token vault by default, forcing B2 isolation, KMS operations, and security review onto every deployment.
3. **No user standing at launch; service identities only** — Rejected: writes lose least-privilege scoping to the user's provider permissions; conflicts with `3.4.PL-08` OBO direction.
4. **Environment-injected secrets only (CF-05 other note)** — Rejected: rules out per-tenant runtime credentials entirely.
5. **One universal encryption service for credentials, payloads, and checkpoints** — Rejected: workers decrypting payloads would gain credential decrypt rights.
6. **Broker as credential-injecting egress (`executeWithGrant` / egress proxy)** — Rejected at launch: SDK-bound protocols (SigV4, Kubernetes, gRPC) are hard to proxy; kept as a later Option D seam.
7. **Adopt `coreServices.connections` now for bootstrap credentials** — Rejected per DF-06: unregistered providers cannot be configured until custom `ConnectionType` registration is public; the factory seam preserves clean adoption.

## Consequences

- Subsystem 04 owns `TokenBroker`, `CredentialStore`, and the `CredentialExchangeAdapter` registration contract; driver plugins own their adapters. Subsystem 07 owns the CF-05 credential policy, `KeyProtectionProvider` security properties, and the `token.dek.unwrapped` audit requirement. Subsystem 06 owns consent authorize/callback routes and the consent-to-broker hand-off. Subsystem 02 owns `reauth_required` suspension and verified resume (P14).
- No requirement may add a vendor KMS SDK, OAuth provider SDK, or provider switch to a core package; KMS and exchange implementations live in driver / infrastructure modules registered through fixed extension points (CD-13).
- `CredentialStore` and `ArtifactSink` encryption must never share keys, purposes, or decrypt permissions; a shared-key implementation fails the contract tests.
- Organizations requiring multi-replica scalability, high availability, or compliance-grade KMS/vault replication shall use `external-broker` mode instead of horizontally scaling the built-in broker. Enabling `kms-envelope-custody` in production requires B2 broker isolation, and `allowLocalMasterKeyInProduction` if the local provider is used; otherwise boot fails.
- SD-08, CF-05, and `3.4.UR-03` are closed; `3.4.UR-05.2` (`regulated` cache rule) and SD-10 remains separately open (SD-04 resolved 2026-12-04).

## Sources

- `docs/rfc/RFC-201-identity-and-tenant-context.md` — normative contracts
- `docs/requirements/RELEASE-SCOPE.md` — SD-08, CF-05, `3.4.UR-03`, DF-06, DF-13, P14
- `docs/discovery/04-tool-and-capability-registry.md` — `CredentialStore` Interface; Server-Side Token Broker: Provider Adapter Contract; Token Broker Delegation Precedence; Token Refresh Coordination
- `docs/discovery/07-nfrs-security-observability.md` — Environment-Driven Credentials Policy & Pluggable Envelope Encryption; Credential IAM Boundaries; Secret-Free Credential Usage Audit Events (`AuditLogSink`)
- `docs/adr/ADR-001-single-organization-tenancy.md` — tenant/principal scope for encryption contexts and connections
- `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — `AuditLogSink` event taxonomy; DF-13 BYOK deferral
