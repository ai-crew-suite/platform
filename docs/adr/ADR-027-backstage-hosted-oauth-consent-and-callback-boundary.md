# ADR-027: Backstage-Hosted OAuth Consent Front Door and Broker Callback Exchange Boundary

- **Status:** Accepted
- **Date:** 2026-12-18
- **Originating Subsystem:** 04 Tool & Capability Registry
- **Impacted Subsystems:** 04 Tool & Capability Registry, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** ADR-008; ADR-015; ADR-021; ADR-024; ADR-025; ADR-026
- **Dependent REQ IDs:** REQ-400, REQ-417, REQ-432, REQ-437, REQ-642
- **Supersedes:** None

## Context

OAuth 2.0 user-delegated connection flows with `standing: 'user'` cross a trust boundary that is easy to blur: the browser-facing control plane owns the interactive consent session, while the credential-custody workload owns the OAuth application secret and refresh-token lifecycle.

1. `plugins/platform-backend` owns the user-facing browser session through Backstage `httpAuth`, exposes the Backstage HTTP routes, and manages durable consent records in `oauth_consents`. It is the natural public control-plane ingress for a user to begin or complete connection authorization.
2. `apps/token-broker` owns the OAuth `clientSecret`, exchanges authorization codes for access and refresh tokens, validates granted scopes and `providerAccountId`, and encrypts refresh tokens into `credential_payloads` under `ADR-015` and `ADR-021`. It is an internal credential-custody workload, not a browser-facing application.

Three standard enterprise patterns span this boundary:

| Pattern | Security | Network Exposure | Cookie & Session Behavior | Multi-Client Behavior |
| --- | --- | --- | --- | --- |
| **Option A: Backstage-Hosted Front Door** | Keeps `clientSecret` and refresh-token custody in `apps/token-broker`; the public callback belongs to Backstage, and the broker receives only an authenticated internal exchange request. | Broker remains private (`ClusterIP` / loopback); only the Backstage backend needs public HTTPS and browser routing. | Backstage owns the browser session and a short-lived, single-use OAuth `state` nonce; PKCE is portable across browser and non-browser initiators. | A single pinned callback route supports Backstage UI, CLI, and ChatOps starts as long as the broker receives the same tenant/principal/instance binding. |
| **Option B: Broker-Hosted Public Callback** | Publicly exposing the callback increases broker ingress and requires the custody daemon to manage browser identity, CSRF, cookies, redirects, TLS, and authorization state. | Broker requires public or corporate ingress, public TLS termination, browser egress, and public callback rate limiting. | Browser identity and OAuth state become broker responsibilities, duplicating Backstage session semantics and increasing `SameSite`/callback-cookie failure handling. | A public callback can support multiple clients, but broker discovery and multi-tenant callback routing become additional public contracts. |
| **Option C: External IdP Identity Brokering (`external-broker` mode)** | The enterprise identity or OAuth portal owns consent and often performs OIDC/RFC 8693 or Vault/KMS exchange outside AI Crew Suite. | `apps/token-broker` is not deployed; public exposure belongs to the operator-selected enterprise broker or identity portal. | Platform code delegates browser consent and provider-session behavior to the configured external portal rather than creating Backstage callback state. | The external broker can centralize policy across applications and tenants, but operator-specific portal contracts and unsupported consent-start behavior must remain explicit. |

The decision therefore must preserve a public Backstage authorization callback for the built-in custody mode without making the broker public or placing raw OAuth secrets in `platform-backend`, while also retaining a defined fallback when external brokerage is configured.

## Decision

AI Crew Suite adopts **Option A (Backstage-Hosted Front Door)** for `kms-envelope-custody` mode and pairs it with **Option C (External IdP / Broker Consent)** for `external-broker` mode.

### 1. Four-Step Handshake in `kms-envelope-custody` Mode

1. **Start:** `GET /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` is served by `platform-backend`. It authenticates the caller as `(tenantId, principalId)`, generates a cryptographically random single-use `state` nonce and PKCE `code_verifier` / `code_challenge`, persists a short-lived pending `oauth_consents` record binding `tenantId`, `principalId`, `providerInstanceId`, `requestedScopes`, `connectorRevision`, `expiresAt`, and any validated optional `postConnectRedirectUri`, and returns the pinned HTTPS `authorizationUrl` as JSON. `OAuth2AuthorizationBuilder` in `token-broker-client` shall construct the URL only from the frozen provider-instance catalog. The JSON result enables future CLI and ChatOps flows without hardcoding a Run Inspector redirect or requiring browser coupling.
2. **Browser Authorization:** The caller directs the user to the returned `authorizationUrl`. The upstream OAuth provider authenticates the user and asks for consent, then redirects to the pinned platform callback URL.
3. **Callback:** `GET /api/ai-crew-suite/connections/oauth/callback` is served by `platform-backend`. It atomically consumes the single-use `state` nonce in `oauth_consents`, verifies expiration and the `(tenantId, principalId)` binding, and asserts a matching session cookie when present. A short-lived `state` plus an optional post-callback confirmation shall keep the flow resilient to `SameSite=Strict` cross-site redirect cookie drops. Query parameters `code` and `state` shall be scrubbed from all HTTP request logs under `ADR-008`. The callback forwards `{ tenantId, principalId, providerInstanceId, consentId, authorizationCode, codeVerifier, redirectUri, expectedProviderAccountId? }` over workload-authenticated transport to `POST /internal/v1/oauth/exchange-callback` on `apps/token-broker`.
4. **Broker Custody Exchange:** `POST /internal/v1/oauth/exchange-callback` independently queries `oauth_consents` through the `token_broker` `SELECT` grant and verifies `tenantId`, `principalId`, `providerInstanceId`, and unexpired pending status. It exchanges the authorization code using the broker-only `clientSecret`, enforces requested-vs.-granted scopes, resolves `providerAccountId`, and applies `ACCOUNT_MATCH_ON_RECONNECT` under `REQ-417`. It encrypts and atomically upserts `connections` and `credential_payloads`, incrementing `generation` in place on reconnect under `ADR-021`, then returns only non-secret connection metadata: `connectionId`, `status`, `providerAccountId`, `generation`, and `grantedScopes`.

The authorization code, PKCE verifier, refresh token, OAuth `clientSecret`, and encrypted refresh-token payload shall cross only the boundaries explicitly required by this four-step handshake. The callback shall never accept caller-supplied OAuth endpoints or return secret material to Backstage or the browser.

### 2. `external-broker` Mode Behavior

When `external-broker` mode is active, for example with Keycloak Identity Brokering, Entra ID, or an enterprise OAuth portal, `apps/token-broker` is not deployed. `platform-backend`'s `/oauth/start` shall either redirect or return the operator-configured external consent portal URL, or shall return an explicit `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` response when that deployment does not provide a browser-consent start endpoint. This behavior shall not alter or bypass external-broker policy.

`/connections/lookup` and `/connections/verify-reauth` shall continue operating unchanged through `@ai-crew-suite/token-broker-client`. External-broker deployments shall retain the existing lookup and reauthentication contracts while omitting the built-in OAuth callback and custody exchange route.

## Alternatives Considered

1. **Option B — Broker-Hosted Public Callback:** Rejected because exposing `apps/token-broker` to public or corporate browser ingress widens the attack surface of the credential-custody daemon. It would require public TLS termination, CSRF and cookie management, browser rate limiting, and public callback routing instead of keeping the broker on an internal private network (`ClusterIP` / loopback).
2. **Exchanging Authorization Codes Directly Inside `platform-backend`:** Rejected because it would require placing OAuth `clientSecret`s and raw refresh tokens inside the Backstage backend process, violating `ADR-015`, `ADR-021`, and `ADR-024`.
3. **Option C as the Only `kms-envelope-custody` Mode:** Rejected because built-in deployments require a locally defined browser consent and callback contract for local development and lightweight single-instance custody. External-broker mode remains available for operators that already provide it.

## Consequences

- `plugins/platform-backend` shall scrub `code` and `state` query parameters from HTTP request logs under `ADR-008`, wire `PostgresOAuthConsentFlowStore` to the `/oauth/start` and `/oauth/callback` routes, and return a pinned HTTPS `authorizationUrl` from `/oauth/start` as JSON.
- `@ai-crew-suite/token-broker-client` shall gain an `exchangeCallback` client method for workload-authenticated calls to `POST /internal/v1/oauth/exchange-callback` and shall continue to expose the existing lookup and reauthentication methods.
- `apps/token-broker` shall expose `POST /internal/v1/oauth/exchange-callback`, independently verify the consent record and binding, perform code exchange and granted-scope validation, custody account metadata and credential payloads, and return only non-secret connection metadata.
- Callback state shall remain short-lived and single-use. Replay, expiration, connector/instance mismatch, tenant/principal mismatch, scope mismatch, account mismatch, and uncompleted consent shall fail closed with no credential persistence or secret response.
- KMS envelope custody remains broker-owned and private-networked. The public browser-facing callback does not grant Backstage access to OAuth client secrets or refresh tokens.
- External-broker deployments shall omit `apps/token-broker` and its custody migrations while retaining operator-configured external consent and the existing lookup/reauth verification APIs.
- This decision preserves the custody, identity, and account-pinning boundaries established by `ADR-015`, `ADR-021`, `ADR-024`, `ADR-025`, and `ADR-026`.

## Sources

- `docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md` — Redaction and HTTP compliance posture
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — Broker custody and pluggable credential exchange
- `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md` — Tenant/principal identity and delegation
- `docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md` — Short-lived credential wire grants and secret-envelope isolation
- `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md` — Provider-instance registry and OAuth 2.0 authorization construction
- `docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md` — Custody modes and external-broker behavior
- `TOKEN_BROKER_ANALYSIS.md` — Missing control-plane OAuth flow and broker callback custody analysis
