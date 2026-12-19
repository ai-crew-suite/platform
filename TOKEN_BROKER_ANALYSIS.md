# Token Broker Architecture Analysis

## SQL Migrations

- Your `migrate(pool, migrationsDir)` function in `packages/storage-postgres/src/migrate.ts` **already accepts a custom directory path** (`migrationsDir`).
- You can move `005_broker_custody.sql` (the `credential_payloads` table) and `008_broker_runtime_grants.sql` into `apps/token-broker/migrations/` and run `migrate(pool, brokerMigrationsDir)` only when provisioning or starting `apps/token-broker`—with zero changes to the migration runner itself.

**How to Split the SQL Migrations Cleanly**

1. **Keep `app_runtime` core table grants in `packages/storage-postgres/migrations/`:**
   - Notice that `005_broker_custody.sql` currently bundles `GRANT SELECT, INSERT, UPDATE ON public.runs, public.sessions, ... TO app_runtime` alongside the broker tables. Keep those core `app_runtime` grants in `packages/storage-postgres/migrations/`.
2. **Move custody-only tables and `token_broker` grants into `apps/token-broker/migrations/`:**
   - Move `credential_payloads`, `connector_generation_fences`, `credential_refresh_lease`, and the custody-specific `GRANT ... TO token_broker` statements. Keep core/platform persistence, including the connection metadata and OAuth-consent schema needed by the control plane, independent of custody.
   - External-broker deployments then skip the broker app's custody migrations and never create its encrypted payload, refresh lease, or generation-fence tables or role grants. `kms-envelope-custody` deployments run `migrate(pool, brokerMigrationsDir)` at startup/provisioning.

## Executive Summary

The repository has the beginnings of the Token Broker architecture described by `ADR-015` and `ADR-021`, but the implemented runtime is currently much narrower than the documented architecture:

- The isolated `apps/token-broker` HTTP process exists and enforces useful run / connection checks for exchange, lookup, re-authentication, revocation, and rewrap routes.
- PostgreSQL custody tables, tenant RLS, role separation, refresh leases, and a broker-only `PostgresCredentialStore` exist.
- A provider-neutral `TokenBrokerEngine` and a local envelope-key provider exist, but broker-side code and client-side code are combined in `packages/capability-adapter`.
- The local broker starts with an exchange adapter that always fails. It does not configure GitHub, Atlassian, `LocalNodeCryptoKeyProvider`, or a complete custody refresh path.
- The only production runtime callers currently wired to the broker are:
  - `platform-backend` -> `/internal/v1/connections/lookup`;
  - `execution-worker` -> `/internal/v1/connections/verify-reauth`.
- No production caller uses `HttpTokenBrokerClient` or the `/internal/v1/tokens/exchange` endpoint.
- Legacy GitHub and Atlassian OAuth exchange classes exist only in `capability-adapter` tests. Their `exchange()` methods always deny, while their secret-bearing `exchangeCode`, `refreshToken`, and `revoke` methods are not wired into a route, engine, composition root, or persistence flow. They must not become vendor `BrokerCredentialProvider` implementations or vendor `providerType` values in the target architecture.
- `external-broker` is present as a type and architectural mode, but there is no implementation, configuration discriminator, external-broker adapter, or conformance suite.
- The repository contains no OAuth authorization-URL builder or Backstage-hosted OAuth authorize/callback flow. The durable consent store and re-auth verification end of the flow exist, but the flow's creation and completion paths do not.

**Recommendation:** adopt both hypotheses, with one important security qualification. A client package should own broker RPC clients and safe, non-secret OAuth front-door helpers. It must not contain client-secret-bearing code exchange, refresh-token handling, upstream revocation, secret decryption, or database custody code. Those responsibilities should move behind a broker-only runtime / provider layer and be composed only by the isolated broker. GitHub and Atlassian should be declarative dialect presets (`'json-basic-auth'` and `'rotating-refresh-discovery'`) in vendor-specific conformance directories, layered on the one configurable `OAuth2BrokerProvider` with `providerType: 'oauth2'`; they must not become separate hardcoded protocol classes or vendor `providerType` unions.

## 1. Current State Inventory

### 1.1 `apps/token-broker/src`

| File | Current responsibility | Runtime status / observations |
| :--- | :--- | :--- |
| `src/main.ts` | Express broker service, route authentication, intent validation, engine composition, lookup, re-auth verification, administrative revocation, and rewrap. | Used by `start.ts` and package tests. The built app is a real HTTP composition surface, but most credential issuance behavior depends on injected ports that local startup does not configure. |
| `src/start.ts` | Development-only process bootstrap. Creates a PostgreSQL pool, verifies the `token_broker` role and required grants, binds to loopback, and starts the broker. | Runtime-wired only for local development. It installs an `unconfigured` adapter whose `exchange()` always throws, so `/tokens/exchange` cannot grant a credential even while `/healthz` is healthy. |
| `src/index.ts` | Re-exports `main.ts`. | Package entrypoint. No additional runtime logic. |
| `src/__tests__/main.test.ts` | Tests config validation, lookup, and re-auth verification. | Exercises the HTTP routes with injected stores/engine. Does not test a real token exchange, provider exchange, key unwrap, encrypted refresh, or admin rewrap. |
| `src/__tests__/start.test.ts` | Tests local environment validation, privilege preflight, loopback startup, and fail-closed exchange. | Explicitly confirms that local startup has no usable exchange provider. |

#### HTTP surface

`main.ts` exposes:

- `GET /healthz`: unauthenticated readiness.
- `POST /internal/v1/tokens/exchange`: bearer/workload-authenticated exchange.
- `POST /internal/v1/connections/lookup`: bearer/workload-authenticated safe
  metadata projection for run admission.
- `POST /internal/v1/connections/verify-reauth`: broker-side run, metadata,
  consent, account, and scope checks used by the worker.
- `POST /internal/v1/admin/credentials/revoke`: break-glass authenticated
  metadata revocation.
- `POST /internal/v1/admin/credentials/rewrap`: break-glass authenticated KEK
  rewrap.

#### Current security properties

The app correctly:

- disables `x-powered-by`;
- limits JSON bodies to 64 KB;
- provides timing-safe comparison for static bearer tokens;
- supports injected workload and break-glass authenticators;
- validates tenant and principal shapes;
- returns only a safe connection projection from lookup;
- verifies run, initiator/principal, connection binding, standing, provider instance, status, consent completion, account pin, and scopes for re-auth;
- creates no Temporal worker or poller.

Current limitations:

1. **Token exchange is not operational in the local composition root.** `start.ts` intentionally passes an always-failing adapter.
2. **No custody mode is selected or enforced at runtime.** The `CustodyMode` type exists, but the broker does not read or validate an `ephemeral`, `kms-envelope-custody`, or `external-broker` setting.
3. **mTLS is represented as an injected authenticator, not implemented by the app.** `mtlsRequired` checks only that an authenticator exists. The local app falls back to a shared static bearer token.
4. **The app's error handler returns a stable 500 but does not log/audit the failure.** This avoids secret leakage but provides weak operational evidence.
5. **Admin revocation does not call an upstream provider and does not purge.** It sets metadata status and appends an audit event.
6. **Rewrap is not wired to a key provider in local startup.** Also, the current store passes an incomplete key context, discussed below.
7. **README claims broader readiness than code implements.** The README acknowledges the unconfigured local exchange, but also describes OAuth exchange, local key-provider custody, metrics, and audit events as broker responsibilities without a corresponding complete runtime composition.

### 1.2 `packages/storage-postgres/src/broker.ts`

`PostgresCredentialStore`) implements the broker-private `CredentialStore` behind the `@ai-crew-suite/storage-postgres/broker` export.

It provides:

| Operation | Behavior |
| :--- | :--- |
| `listBindingMetadata` | Lists tenant/principal/provider/status fields without ciphertext or account pins. |
| `getMetadata` | Reads connection metadata including provider account, generation, status, and granted permissions. |
| `readSecret` | Serializes ciphertext, nonce, auth tag, wrapped DEK, KEK identity/version, and generation into opaque JSON envelopes. |
| `compareAndSwapSecret` | Updates/initializes ciphertext and advances `connections.generation` under a transaction and row lock. |
| `advanceCredentialGenerationFence` | Maintains a connector-generation fence for stale connector/refresh protection. |
| `acquireRefreshLease` / `releaseRefreshLease` | Implements a cross-replica lease on `(tenant, connection)` with generation-aware takeover. |
| `setStatus` | Marks a connection as connected, expired, revoked, reconnect-required, or insufficient permission. |
| `purge` | Deletes payload then connection metadata. |
| `rewrapSecret` | Rewraps the persisted DEK while leaving payload ciphertext unchanged. |
| `rewrapCredentialSecret` | Alias for composition code that uses the explicit credential-oriented name. |

Every operation uses `inTenantTransaction`, which sets the transaction-local tenant RLS context.

Important implementation findings:

- `readSecret`, `compareAndSwapSecret`, connector fences, and purge currently have no runtime caller in the broker engine.
- `TokenBrokerEngine` coordinates only a refresh **lease**; it never reads or decrypts the refresh secret and never calls the key provider.
- `rewrapSecret` passes a `KeyContext` containing only `tenantRef` and `purpose: 'provider-credential'`. `LocalNodeCryptoKeyProvider` requires a complete credential context containing connection ID, principal, provider instance, and generation. A real local-provider rewrap therefore fails.
- The key record returns `kekVersion`, but `LocalNodeCryptoKeyProvider`'s wrapped-key ID itself carries the version. The persisted schema and runtime representation should use one canonical definition to avoid drift.
- `purge` is broker-only but unused by normal administrative revocation.
- The generated ciphertext format is a generic JSON transport over binary fields; it is not itself usable by a provider adapter without a broker-owned encrypt/decrypt orchestration layer.

### 1.3 Broker migrations in `packages/storage-postgres/migrations`

`005_broker_custody.sql` creates:

- `connections`
- `credential_payloads`
- `connector_generation_fences`
- tenant-leading indexes
- tenant RLS policies

It revokes public table privileges, allows `app_runtime` to select/insert/update `connections`, and grants the broker full custody-table privileges. `credential_payloads` is explicitly revoked from `app_runtime`.

`007_w04_effects_and_approvals.sql` creates `oauth_consents` and `credential_refresh_lease`. The app runtime can create and update consent rows; only the broker can mutate refresh leases.

`008_broker_runtime_grants.sql` adds broker read access to `runs` and `oauth_consents`, plus audit insert/read access. This matches the current broker's re-auth verifier.

Privilege observations:

- The secret-bearing `credential_payloads` table has the intended asymmetric access: the application role has no grant and the broker role has full CRUD.
- The `connections` table is not exclusively broker-written in the schema. `app_runtime` can select, insert, and update metadata. That is compatible with a control-plane-owned connection-management flow, but it contradicts any stronger claim that all connection mutations are broker-exclusive.
- OAuth consent pins are control-plane-writable and broker-readable, matching the absence of an OAuth callback implementation in the broker.
- `start.ts` correctly fails if it cannot inspect the privileged role and the required table grants, but it does not detect the custody mode or provider configuration.

### 1.4 `packages/capability-adapter/src/broker`

#### `broker/index.ts`

Contains the provider-neutral `TokenBrokerEngine`, deterministic fake adapter, and re-exports for local crypto and OAuth adapters.

`TokenBrokerEngine.acquire()` currently verifies:

- valid intent shape;
- run existence and immutable run/tenant ID;
- run principal/initiator/attributed actor;
- connection binding and standing;
- connection metadata tenant/principal/provider/status/scopes;
- optional provider-account reconnect pin;
- destination origin allowlist;
- refresh lease generation.

It then calls exactly one injected `CredentialExchangeAdapter.exchange()`.

Critical gaps:

- There is no provider-instance registry. The engine receives one adapter and has no catalog mapping for `providerInstanceId`, `providerType`, or the frozen OAuth2 dialect.
- The legacy GitHub and Atlassian adapter classes implement this `exchange()` method by always denying with `standing_not_permitted`; the target architecture replaces them with provider-instance configuration on the protocol-generic OAuth2 provider.
- The engine does not use `readSecret`, `compareAndSwapSecret`, `KeyProtectionProvider`, a plaintext provider access token, or a refresh-token rotation result.
- `LocalNodeCryptoKeyProvider` is never injected into the engine.
- If `acquireRefreshLease` returns `held`, the engine rechecks generation and continues even when another holder still owns the lease. The lease therefore does not prevent concurrent refresh/exchange for the current generation.
- The resulting `SecretEnvelope` intentionally discards the exchange adapter's optional source secret. Any real caller must resolve an opaque reference through a separate mechanism that does not exist in this repository.
- Audit events are emitted for revocation only. No token use, refresh, exchange failure, or connection acquisition audit is wired into the engine.

The deterministic adapter is useful for contract tests, but it produces only a synthetic envelope and is not a production implementation.

#### `broker/adapters.ts`

This monolithic file combines:

- an in-memory `OAuthRevisionPinStore`;
- common types for exchanged credentials and OAuth options;
- GitHub code exchange, refresh, account lookup, scope checking, and revocation;
- Atlassian code exchange, refresh, account lookup, scope checking, and unsupported revocation;
- implementations of the core `CredentialExchangeAdapter.exchange()` method.

This is exactly the provider modularity problem identified in Hypothesis B.

Secret and network custody:

| Method | Holds `clientSecret` | Holds token/refresh token | Intended boundary |
| :--- | :---: | :---: | :--- |
| GitHub `exchangeCode` | Yes | authorization code, access token, optional refresh token | Broker only |
| GitHub `refreshToken` | Yes | refresh and rotated access/refresh tokens | Broker only |
| GitHub `lookupAccount` | No | access token | Broker-side during callback/refresh |
| GitHub `revoke` | Yes | access token and Basic client credentials | Broker only |
| Atlassian `exchangeCode` | Yes | authorization code, access/refresh tokens | Broker only |
| Atlassian `refreshToken` | Yes | refresh and rotated access/refresh tokens | Broker only |
| Atlassian `lookupAccount` | No | access token | Broker-side during callback/refresh |
| Atlassian `revoke` | No implementation | unsupported | Broker-only contract; explicit unsupported result is preferable to a throwing side channel |

Specific issues:

- `OAuthAdapterOptions.clientSecret` is retained in the legacy monolithic adapter classes, so constructing or using those classes in the Backstage or worker process would move the secret outside the intended custody workload.
- `exchange()` on both legacy classes always denies. `TokenBrokerEngine` calls only this method, not any of the OAuth lifecycle methods.
- GitHub `exchangeCode` calls `verifyScopes(..., ['repo'], false)` but ignores the boolean. Scope enforcement is therefore ineffective in that method.
- Atlassian performs no explicit scope requirement check during exchange.
- `OAuthAdapterOptions.clock` is declared but unused.
- The adapter fetch type and calls have no request timeout or `AbortSignal`.
- GitHub revocation does not inspect the upstream HTTP response.
- `OAuthRevisionPinStore` keys by tenant, principal **kind**, and nonce. It does not compare the full pinned principal to the completing principal. For an in-memory production fallback, this should be treated as a boundary risk even if a cryptographically random nonce is expected.
- The state store is not wired into the PostgreSQL consent store and has no runtime caller.

#### `broker/local-node-crypto-key-provider.ts`

This file is cryptographic custody code, not capability execution code. It:

- holds a 32-byte local master key in process memory;
- supports previous key versions;
- generates random DEKs;
- derives wrapping keys with HKDF;
- wraps DEKs with AES-256-GCM;
- binds AAD to tenant, connection, principal, provider instance, purpose, and generation for credential contexts;
- emits secret-free audit evidence after every unwrap;
- gates local master-key use in production behind an explicit flag.

The primitive is tested and is a reasonable local / single-instance convenience. However:

- no broker composition root configures it;
- no engine call unwraps a persisted DEK;
- `PostgresCredentialStore.rewrapSecret` supplies an incomplete AAD context;
- keeping it in `capability-adapter` broadens the package's security and native crypto surface even though it is never needed by capability workers.

#### Broker tests

- `oauth-adapters.test.ts` tests one combined revision-pin sequence plus basic GitHub/Atlassian code exchange. It does not verify refresh, failure handling, revocation, request bodies, aborts, redaction, or scope rejection.
- `local-node-crypto-key-provider.test.ts` tests AAD isolation, audit, production gating, and rewrap.
- `broker.test.ts` tests synthetic grants and status mapping, not a stored-secret flow.
- `w04-acceptance.test.ts`(packages/capability-adapter/src/__tests__/w04-acceptance.test.ts)
  proves only that legacy GitHub and Atlassian test doubles can be constructed and have expected provider IDs. It is not evidence of ADR-025 runtime wiring or provider conformance.

### 1.5 `packages/capability-adapter/src/broker-client.ts`

`HttpTokenBrokerClient` implements `TokenBroker.acquire()` over `POST /internal/v1/tokens/exchange`.

Findings:

- It is exported from the root `capability-adapter` entrypoint, but not from the broker-only subpath.
- No production source file imports or instantiates it.
- It returns a JSON response cast directly as `CredentialLease`.
  - `expiresAt` becomes a string rather than a `Date`.
  - `credential` no longer has the `SecretEnvelope.toJSON()` and `toString()` methods.
  - If the server continues to serialize a redacted `SecretEnvelope`, the client receives an unusable metadata object with no raw token.
- It forwards the broker service token to the configured URL.
- It does not reject non-HTTP URLs, embedded credentials, query/fragment, unsafe redirects, or a base URL containing a path.
- It has no explicit `redirect: 'error'` setting, unlike the platform connection-lookup client and the worker re-auth client.
- It maps `503` and other statuses to generic errors without preserving the broker's denial/access-loss result contract.
- It merges caller and timeout abort signals, but no tests exist for it.

This client can be moved cleanly into a dedicated client package, but its wire contract must first be decided:

1. an in-memory raw lease delivered over a trusted internal transport, or
2. an opaque handle consumed by a separately authorized egress / unwrap operation.

The existing `SecretEnvelope` redaction contract and HTTP endpoint currently do
not provide both behaviors.

### 1.6 `plugins/platform-backend` call sites

#### `auth/connection-bindings.ts`

This is the actual control-plane broker client today. It duplicates the RPC plumbing that belongs in a dedicated broker client package:

- constructs and validates a broker lookup URL;
- sends a separate broker bearer token;
- disables redirects;
- validates returned safe metadata;
- binds requested IDs to the authenticated tenant/principal;
- converts reconnectable statuses into immutable `RunIdentity` bindings.

`plugin.ts` reads `aiCrewSuite.tokenBroker.connectionLookupUrl` and `aiCrewSuite.tokenBroker.internalServiceToken`, creates the lookup client, and injects it into public routes.

`routes/public-routes.ts` uses the lookup client:

- during capability preflight readiness;
- during server-side run admission.

It also owns the public `POST /runs/:runId/reauth/:waitId` route. That route only signals `reauthCompleted` into Temporal with `connectionId` and `consentRef`. The worker later performs authoritative broker and authorization verification; the signal itself is not trusted.

#### Missing control-plane OAuth flow

No runtime code in `plugins/platform-backend/src`:

- builds a GitHub or Atlassian authorization URL;
- creates a state / nonce / PKCE flow;
- persists a pending `oauth_consents` row;
- accepts a provider callback;
- calls an OAuth code-exchange endpoint on the broker;
- completes the durable consent row with provider account data;
- creates or rotates a `connections` record and encrypted payload.

`PostgresOAuthConsentFlowStore` exists in `storage-postgres`, and `app_runtime` has the relevant SQL grants, but the backend plugin never instantiates it. Therefore the durable callback pinning infrastructure is currently an unwired storage seam, not an end-to-end connection-management feature.

### 1.7 `apps/execution-worker` call sites

The worker does not use `HttpTokenBrokerClient` and does not call token exchange. Its broker interaction is re-authentication verification:

- `apps/execution-worker/src/start.ts` derives the broker verify endpoint from a local broker port and injects a broker bearer token.
- `packages/temporal-adapter/src/activities/reauth-activity.ts` finds the admission-bound connection, calls the broker, then calls the Backstage authorization-evaluation endpoint after broker verification.
- `apps/execution-worker/src/main.ts` composes that activity unless a test/deployment port overrides it.

This is a sound two-authority flow: the broker verifies the credential / consent binding, and Backstage verifies current permission to resume. It is distinct from token acquisition and should remain available through a client-package interface rather than being folded into `HttpTokenBrokerClient`.

### 1.8 Actual production call graph

```text
Backstage public run admission/preflight
  -> platform-backend connection-binding client
  -> Token Broker /internal/v1/connections/lookup
  -> PostgresCredentialStore.get/list metadata
  -> immutable RunIdentity.connectionBindings

Backstage public re-auth route
  -> Temporal reauthCompleted signal
  -> workflow resumes verification Activity
  -> worker re-auth HTTP client
  -> Token Broker /internal/v1/connections/verify-reauth
       -> PostgresRunStore
       -> PostgresCredentialStore metadata
       -> PostgresOAuthConsentFlowStore
  -> Backstage /internal/v1/authorize/evaluate

Token exchange
  -> HttpTokenBrokerClient [implemented, no production caller]
  -> /internal/v1/tokens/exchange [implemented]
  -> TokenBrokerEngine [implemented partially]
  -> one exchange adapter
       -> local startup: always throws
       -> legacy GitHub/Atlassian classes: always deny if instantiated
```

## 2. Evaluation of Hypothesis A

> **Hypothesis A:** separate client-side broker/OAuth front-door code from an optional, self-contained broker application.

### 2.1 Assessment

**Conditionally recommended.** The separation is directionally correct and aligns with the security intent of both ADRs, but “client package” must be defined by secret exposure, not by whether a function is called from an OAuth flow.

The repository currently combines three different trust domains inside `capability-adapter`:

1. governed capability execution used by workers;
2. network RPC clients used by workers/backends;
3. KEK custody and secret-bearing provider exchange used only by brokers.

The third category should not remain in the same package as normal worker code. Even with subpath exports, the package manifest, transitive dependencies, developer experience, and static analysis become harder to reason about.

### 2.2 Recommended trust split

#### `token-broker-client` - safe for `platform-backend` and `execution-worker`

Allowed:

- `HttpTokenBrokerClient` for intent-bound acquisition;
- broker connection lookup client;
- re-auth verification client;
- typed wire request/response validation;
- public OAuth authorization URL builders that receive only:
  - provider public configuration;
  - `clientId`;
  - redirect URI;
  - scopes;
  - generated `state`/nonce handle;
  - PKCE challenge;
- callback request decoding and one-time state reference extraction, provided the helper contains no state-signing/custody key;
- external-broker client composition and health probes.

Forbidden:

- OAuth `clientSecret`;
- provider private keys;
- authorization codes beyond the shortest callback handoff;
- PKCE verifiers if a broker flow handle can store/resolve them instead;
- refresh tokens;
- access tokens that are intended to be custody-bearing;
- KEKs, DEKs, wrapped credentials, or `PostgresCredentialStore`;
- GitHub/Atlassian legacy `exchangeCode`, `refreshToken`, or `revoke` methods.

#### `token-broker-runtime` and broker-only provider packages

Allowed:

- `TokenBrokerEngine`;
- custody-mode orchestration;
- encrypted store coordination;
- KMS/KEK/DEK providers;
- OAuth code exchange and refresh;
- provider account lookup;
- upstream revocation;
- encrypted refresh-token persistence;
- audit for unwrap/use/refresh/revocation;
- concurrency fencing and refresh rotation.

Only `apps/token-broker` should compose these packages for built-in custody.
The runtime package must not import `express` or `pg`; HTTP transport and
PostgreSQL wiring stay exclusively in `apps/token-broker`.

#### `apps/token-broker`

The application remains:

- an optional deployable for local development and approved lightweight single-instance custody;
- a Zone D composition root with HTTP authentication and process lifecycle;
- the only runtime that imports broker-only storage and custody packages;
- absent when an enterprise deployment selects an external broker implementation.

“Self-contained” should mean the container/image has no dependency on Backstage or the execution worker, not that every security primitive must be duplicated in the app directory.

### 2.3 GitHub and Atlassian boundary

#### Safe to place in the client package

- constructing `https://github.com/login/oauth/authorize`;
- constructing Atlassian's public authorization endpoint through the protocol-generic OAuth2 authorization builder;
- mapping requested public scope names;
- carrying public `clientId`, redirect URI, state reference, and PKCE challenge;
- parsing public callback parameters into a typed result.

These operations do not require `clientSecret` or a refresh token. They still need CSRF / state protection owned by the control plane or broker, and their inputs must not be caller-authoritative.

#### Must remain inside the broker boundary

- exchanging authorization code with `clientSecret`;
- exchanging a refresh token;
- storing or rotating a returned refresh token;
- resolving provider account ID with an access token;
- revoking an upstream grant when it requires app credentials;
- constructing Basic-auth GitHub app credentials through the `'json-basic-auth'` dialect preset only inside the broker;
- decrypting a DEK or stored credential;
- issuing a credential lease to a driver.

Calling these methods from a Backstage plugin, even through a helper, would give the control-plane process custody it should not have.

### 2.4 How callback state should cross the boundary

The ADR says the control plane owns the consent route and callback but the broker owns encrypted credential persistence. A safe target shape is:

1. Backend builds the public authorize URL or asks the broker to do so through a safe client request.
2. Broker creates a short-lived opaque flow record and holds any PKCE verifier and encrypted state material.
3. Backend returns the authorize URL to the user and receives the callback.
4. Backend forwards only tenant/principal-bound callback data and the opaque flow reference to an internal broker callback-exchange route.
5. Broker validates nonce/revision/scopes/account, exchanges the code, encrypts and persists the grant, and returns non-secret connection metadata.

If a stateless signed callback state is used instead, the signing key must not be placed in worker processes or in a public browser bundle. A full flow contract test must prove replay, tenant/principal substitution, provider substitution, and connector revision-change rejection.

### 2.5 External-broker mode

`external-broker` should change deployment composition, not the caller contract:

```text
platform-backend / execution-worker
        |
        | @ai-crew-suite/token-broker-client
        v
configured broker base URL + workload authentication
        |
        +--> built-in optional apps/token-broker
        |      (Postgres custody + local/KMS crypto + bundled providers)
        |
        +--> enterprise/external broker
               (OpenBao/Vault/Keycloak/OIDC/token exchange)
```

For a real external mode:

- callers use the same intent, lookup, and verification endpoints or a formal client protocol version;
- the external broker supplies the custody, exchange, refresh, and audit implementation;
- the built-in app and broker-only storage role are not deployed;
- the platform never receives `clientSecret`, refresh tokens, or wrapped DEKs merely because an external broker is selected;
- external products do not need to implement the provider's JavaScript class unless the deployment chooses that plugin mechanism.

The current repository does not yet enforce this. `external-broker` is only a `CustodyMode` union value, and no config parser, broker URL abstraction, external token exchange adapter, or conformance test exists.

### 2.6 Pros and security benefits

- Shrinks the dependency and trust surface of capability execution.
- Gives Backstage and workers one validated implementation for broker calls.
- Prevents accidental KEK / database / provider-secret imports in client runtimes.
- Makes broker deployment genuinely optional.
- Supports an external broker without changing capability or workflow code.
- Makes client protocol validation and timeout behavior testable once.
- Removes duplicate `ConnectionLookupPort` HTTP code from the backend.
- Allows broker / provider tests to run with privileged test fixtures without loading the capability gateway.

### 2.7 Costs and risks

- More packages and dependency rules add release and test-surface overhead.
- A client package can create a false sense of safety if OAuth secret-bearing functions are moved with public URL helpers.
- Splitting the wire protocol may expose a transport / versioning burden that is currently hidden by TypeScript package types.
- If `SecretEnvelope` contains only an opaque reference, a trusted egress consumer still needs a real resolution path.
- If it contains the access token, delivering it from broker to worker must be a deliberate, short-lived internal-transport design; the current redacted JSON representation is not that design.
- External brokers broaden protocol compatibility risk and must not be assumed equivalent merely because they accept `/tokens/exchange`.

### 2.8 Security invariants to preserve

1. **No long-lived credentials in workflow state, search attributes, memo, events, signals, logs, or results.**
2. **Only broker-side processes hold provider `clientSecret` and provider private keys.**
3. **Only broker custody code can unwrap a credential DEK or read `credential_payloads`.**
4. **The app runtime may own non-secret flow metadata, but not encrypted provider grants.**
5. **Refresh tokens remain in the broker's custody store or in an external broker; they never return to Backstage, workers, or the new client package.**
6. **Connection, tenant, principal, standing, provider account, destination, run, and required permissions are verified in the broker before exchange.**
7. **External-broker mode changes the remote implementation, not caller trust assumptions.**
8. **Static bearer tokens are development / bootstrap compatibility only. Production workload calls use mTLS or short-lived signed service identity.**
9. **Client helpers may fail closed only; a broker outage, malformed response, state mismatch, or unsupported custody operation must never fall back to broader service credentials.**

## 3. Evaluation of Hypothesis B

> **Hypothesis B:** use a uniform provider contract / entrypoint and isolate each external provider in its own directory and tests.

### 3.1 Assessment

**Recommended.** GitHub and Atlassian currently share common network and credential concepts but differ in:

- authorize / token / account / revoke endpoints;
- scope syntax;
- account ID shape;
- error payloads;
- token lifetime behavior;
- refresh-token rotation requirements;
- revocation support.

Keeping the implementations in `adapters.ts` obscures these differences, makes test coverage provider-agnostic, and places OAuth grant handling beside a local pin store. Under ADR-025, the target represents these differences as declarative dialect configuration and dedicated conformance suites; it does not create GitHub or Atlassian `BrokerCredentialProvider` classes or vendor `providerType` values.

### 3.2 Recommended contract shape

Keep public browser-flow helpers separate from secret-bearing broker operations,
and keep provider dispatch protocol-generic. GitHub and Atlassian do not implement
`BrokerCredentialProvider` subclasses.

```ts
interface OAuth2AuthorizationBuilder {
  buildAuthorizationUrl(input: OAuthAuthorizationRequest): URL;
  parseCallback(input: OAuthCallbackRequest): OAuthCallback;
  validateRequestedScopes(scopes: readonly string[]): void;
}

interface BrokerCredentialProvider {
  readonly providerType: 'oauth2' | 'client-credentials' | 'custom';

  resolveServiceCredential?(
    input: ServiceCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;

  exchangeAuthorizationCode(
    input: AuthorizationCodeExchangeRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrant>;

  refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrant>;

  revokeGrant(
    input: RevokeGrantRequest,
    signal: AbortSignal,
  ): Promise<'revoked' | 'already_revoked' | 'unsupported'>;

  exchangeIntent(
    input: CredentialIntent,
    context: BrokerExchangeContext,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;
}
```

`ProviderGrant` contains access token, optional refresh token, account ID, expiry, and granted scopes and is restricted to broker-only imports. It must not be exported from `token-broker-client`.

`OAuth2BrokerProvider` implements `BrokerCredentialProvider` with
`providerType: 'oauth2'` and selects the effective dialect from the frozen
provider-instance catalog. Vendor directories supply dialect presets and
conformance fixtures; they do not define provider instances or vendor protocol
classes.

The existing `CredentialExchangeAdapter` should either:

- be replaced with `BrokerCredentialProvider`, or
- become a broker-only interface with the methods above.

Do not keep an `exchange()` implementation whose only purpose is TypeScript compatibility while the real OAuth methods remain outside the interface.

### 3.3 Provider registry

Use a keyed provider-instance registry and one protocol-generic OAuth2 provider rather than a switch or vendor-specific provider classes:

```ts
const providers = new ProviderRegistry<BrokerCredentialProvider>();
providers.register(new OAuth2BrokerProvider(config.oauth2));

const instance = providerInstances.resolve('github-cloud');
providers.resolve(instance.providerType); // 'oauth2'
```

The engine should:

1. extract the provider instance mapping from a trusted deployment catalog;
2. resolve the protocol `providerType` from that mapping;
3. pass the frozen `OAuth2DialectConfig` and instance endpoints to `OAuth2BrokerProvider`;
4. pass custody services and abort signal;
5. reject unknown / disabled providers.

Core must never branch on `"github"` or `"atlassian"`.

### 3.4 Recommended directory layout

```text
packages/token-broker-client/
  src/
    http-token-broker-client.ts
    connection-lookup-client.ts
    reauth-client.ts
    oauth-callback-exchange-client.ts
    protocol.ts
    oauth/
      authorization-builder.ts
    external/
      oidc-rfc8693-client.ts
      vault-kv-resolver.ts
      aws-secrets-manager-resolver.ts
      gcp-secret-manager-resolver.ts
      azure-key-vault-secrets-resolver.ts
    __tests__/
      http-token-broker-client.test.ts
      connection-lookup-client.test.ts
      reauth-client.test.ts
      oauth-callback-exchange-client.test.ts
      oauth/
        authorization-builder.test.ts
      external/
        oidc-rfc8693-client.test.ts
        vault-kv-resolver.test.ts
        aws-secrets-manager-resolver.test.ts
        gcp-secret-manager-resolver.test.ts
        azure-key-vault-secrets-resolver.test.ts

packages/token-broker-runtime/
  src/
    engine.ts
    provider-registry.ts
    custody-mode.ts
    consent-policy.ts
    refresh-coordinator.ts
    key-protection/
      contracts.ts
      local-node-crypto-key-provider.ts
      vault-transit-key-provider.ts
      aws-kms-key-provider.ts
      gcp-kms-key-provider.ts
      azure-key-vault-key-provider.ts
    __tests__/
      engine.test.ts
      provider-registry.test.ts
      refresh-coordinator.test.ts
      key-protection/
        local-node-crypto-key-provider.test.ts
        vault-transit-key-provider.test.ts
        aws-kms-key-provider.test.ts
        gcp-kms-key-provider.test.ts
        azure-key-vault-key-provider.test.ts

packages/token-broker-providers/
  src/
    oauth2/
      index.ts
      broker-provider.ts
    github/
      index.ts
      dialect-preset.ts
      conformance-fixtures.ts
    atlassian/
      index.ts
      dialect-preset.ts
      conformance-fixtures.ts
    __tests__/
      oauth2/
      github/
      atlassian/

apps/token-broker/
  src/
    credential-store.ts
  migrations/
```

The single `@ai-crew-suite/token-broker-providers` package owns the configurable
`OAuth2BrokerProvider` and protocol-generic OAuth2 behavior. `github/` is a
declarative preset module for `'json-basic-auth'` plus dedicated endpoint and
response conformance tests. `atlassian/` is a declarative preset module for
`'rotating-refresh-discovery'` plus dedicated endpoint and response conformance
tests. Neither directory defines a separate provider class or vendor
`providerType`; both are layered onto `OAuth2BrokerProvider`
(`providerType: 'oauth2'`). Browser-safe authorization construction remains in
`token-broker-client`; secret-bearing exchange behavior remains broker-only.
Custody-specific PostgreSQL storage and DDL belong to `apps/token-broker`, not
`storage-postgres`.

### 3.5 Dedicated provider test suites

For each dialect preset and vendor conformance module, cover:

- exact authorize URL, redirect URI, PKCE, and scope encoding;
- authorization-code request body and headers;
- provider error payload and non-2xx behavior;
- missing token / account / expiry fields;
- requested-scope versus granted-scope enforcement;
- refresh rotation, including omitted replacement refresh token;
- account pin mismatch;
- revocation success, already-revoked, unsupported, and upstream failure;
- timeout and caller abort;
- no secret/token appears in errors or audit events;
- no fallback to service standing;
- protocol version fields and provider-specific parsing.

Shared contract tests should execute against every registered provider, while provider suites hold endpoint-specific assertions.

## 4. Recommended Target Architecture and File-Move Plan

### 4.1 Package dependency model

```text
workflow-core
  ^ ports/contracts only
  |
  +-- token-broker-client
  |     public RPC, SecretEnvelope rehydration, OAuth authorization helpers
  |     external-broker ports and Tier 1 v1 external client adapters
  |     (OIDC/RFC 8693, Vault/OpenBao, AWS, GCP, Azure);
  |     src/external/ owns oidc-rfc8693, vault-kv, aws-secrets-manager,
  |     gcp-secret-manager, and azure-keyvault-secrets
  |     extension interfaces; no custody, pg, runtime, or node:crypto dependency
  |
  +-- token-broker-runtime
  |     framework-agnostic composition factory, BrokerCredentialProvider contracts,
  |     TokenBrokerEngine, refresh/crypto ports, and KeyProtectionProvider
  |     adapters (local-node, Vault/OpenBao Transit, AWS KMS, GCP KMS,
  |     Azure Key Vault); src/key-protection/ owns the five v1 implementations
  |
  +-- token-broker-providers
        oauth2/ (single configurable OAuth2BrokerProvider)
        github/ (json-basic-auth preset + conformance suite)
        atlassian/ (rotating-refresh-discovery preset + conformance suite)
        used only by apps/token-broker

platform-backend --tokenBrokerClientExtensionPoint--> token-broker-client
execution-worker --createExecutionWorker({ tokenBroker })--> token-broker-client

apps/token-broker
  |--createTokenBrokerApp({ store, keyProvider, providers, instanceRegistry,
  |   custodyMode, auditSink })--> token-broker-runtime
  |--composes-------------------------------> token-broker-providers
  |--owns Express HTTP transport, workload/admin auth, credential-store.ts,
  |   PostgreSQL persistence, and custody-only migrations
  `--uses public inTenantTransaction from storage-postgres

capability-adapter -> token-broker-client + workflow-core
```

`platform-backend` and `execution-worker` depend only on the public
`@ai-crew-suite/token-broker-client` surface and their documented composition
seams. `apps/token-broker` is the composition root for
`@ai-crew-suite/token-broker-runtime` and
`@ai-crew-suite/token-broker-providers`; it also owns
`PostgresCredentialStore` and custody-only SQL rather than exposing a
`@ai-crew-suite/storage-postgres/broker` subpath. It may use the public
`inTenantTransaction` helper from `@ai-crew-suite/storage-postgres`.

`createTokenBrokerApp({ store, keyProvider, providers, instanceRegistry,
custodyMode, auditSink })` is a framework-agnostic runtime composition factory
exported from `@ai-crew-suite/token-broker-runtime`. It accepts injected
domain-facing ports and returns the runtime composition; it imports neither
`express` nor `pg`. `apps/token-broker` is the only application/deployment
layer: it wraps that runtime factory with Express HTTP routes and transport,
workload and administrative authentication, PostgreSQL-backed `store`
wiring, and custody-only migrations.

`capability-adapter` owns capability registry, gateway, policy, egress, and
safe driver concerns. It consumes the client-side `TokenBroker` surface but
must not import broker runtime or provider implementation packages.
`SecretEnvelope` unwrapping remains confined to its thin HTTP egress wrapper
for `kind: 'http'` drivers.

### 4.2 Exact moves

| Current path | Target path/action |
| :--- | :--- |
| `packages/capability-adapter/src/broker-client.ts` | Move to `packages/token-broker-client/src/http-token-broker-client.ts`; keep a temporary deprecated re-export in `capability-adapter` only during migration. |
| `plugins/platform-backend/src/auth/connection-bindings.ts` HTTP client portion | Move `createTokenBrokerConnectionLookup` and wire validators to `packages/token-broker-client/src/connection-lookup-client.ts`. Keep `ConnectionLookupPort` binding logic in `plugins/.../connection-bindings.ts` or move the provider-neutral domain interface to `workflow-core`. |
| `packages/temporal-adapter/src/activities/reauth-activity.ts` broker transport portion | Extract broker call into `packages/token-broker-client/src/reauth-client.ts`; retain the Temporal activity as orchestration that also calls Backstage authorization. |
| Broker callback transport in `plugins/platform-backend` | Add `OAuthCallbackExchangeClient` in `packages/token-broker-client/src/` for workload-authenticated `POST /internal/v1/oauth/exchange-callback`. |
| `packages/capability-adapter/src/broker/index.ts` engine | Move engine into `packages/token-broker-runtime/src/engine.ts`; leave the deterministic fake only in runtime test support. |
| `packages/capability-adapter/src/broker/index.ts` exports | Remove runtime/provider exports from `capability-adapter`. |
| `packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts` | Move to `packages/token-broker-runtime/src/key-protection/local-node-crypto-key-provider.ts`. |
| `packages/capability-adapter/src/broker/adapters.ts` common types/pin logic | Split shared grant/flow contracts into broker runtime or `workflow-core` only where portable. Delete `OAuthRevisionPinStore` as a production option or harden it and confine it to tests/local-only composition. |
| Protocol-generic OAuth provider logic | Implement `OAuth2BrokerProvider` and dialect handling in `packages/token-broker-providers/src/oauth2/`. |
| `packages/capability-adapter/src/broker/adapters.ts` GitHub behavior | Remove legacy vendor methods. Add `packages/token-broker-providers/src/github/dialect-preset.ts` as the `'json-basic-auth'` configuration module and `src/github/__tests__/` as its dedicated endpoint/response conformance suite, consumed by the single `OAuth2BrokerProvider`. |
| `packages/capability-adapter/src/broker/adapters.ts` Atlassian behavior | Remove legacy vendor methods. Add `packages/token-broker-providers/src/atlassian/dialect-preset.ts` as the `'rotating-refresh-discovery'` configuration module and `src/atlassian/__tests__/` as its dedicated endpoint/response conformance suite, consumed by the single `OAuth2BrokerProvider`. |
| `packages/capability-adapter/src/broker/__tests__/oauth-adapters.test.ts` | Replace legacy vendor classes with shared OAuth2 contract tests plus dedicated `github/` and `atlassian/` conformance suites and a runtime flow-pin suite. |
| `apps/token-broker/src/main.ts` | Keep as HTTP server composition, but split into `http/app.ts`, `routes/*.ts`, `auth/workload.ts`, and `composition.ts` if route growth continues. Do not move provider secret code into the generic route layer. |
| `apps/token-broker/src/start.ts` | Rename/decompose to `local-start.ts` after production composition supports selected custody/provider adapters. Local start should remain explicitly development-only. |
| `packages/storage-postgres/src/broker.ts` | Move `PostgresCredentialStore` into `apps/token-broker/src/credential-store.ts`, using `@ai-crew-suite/storage-postgres`'s public `inTenantTransaction` helper. Remove the `./broker` subpath export from `packages/storage-postgres/package.json`. |
| Broker/custody migration split in `005_broker_custody.sql`, `007_w04_effects_and_approvals.sql`, and `008_broker_runtime_grants.sql` | Under [ADR-022](docs/adr/ADR-022-direct-postgres-driver-over-backstage-database-manager.md) and [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md), keep `connections`, `oauth_consents`, and all core `app_runtime` table privileges (`GRANT SELECT, INSERT, UPDATE ON public.runs, public.sessions, ... TO app_runtime`) in `packages/storage-postgres/migrations/` so a fresh `storage-postgres` database is complete for `external-broker` mode. Split `005_broker_custody.sql`, `007_w04_effects_and_approvals.sql`, and `008_broker_runtime_grants.sql` so only broker-custody DDL—`credential_payloads`, `connector_generation_fences`, `credential_refresh_lease`, and every `GRANT ... TO token_broker` custody statement—moves to `apps/token-broker/migrations/` and is applied exclusively in `kms-envelope-custody` mode. Verify both modes with a fresh-database migration test: external-broker migrations must succeed with core connections/consents and app-runtime grants present and no broker-custody tables or token-broker role grants; custody migrations must then add the custody tables and grants. |
| `PostgresOAuthConsentFlowStore` in `src/w04.ts` | Keep in application persistence or move to a dedicated consent store file. Broker gets read-only methods or a separate read projection. |

### 4.3 Interface decisions that precede code moves

All six interface questions are resolved. Implementation must preserve the
linked decisions rather than reopen them during package extraction.

1. **Wire-level grant semantics
   ([ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md)).**
   `POST /internal/v1/tokens/exchange` returns a short-lived, scope-bound raw
   access token over authenticated internal transport (mTLS or signed workload
   auth). `@ai-crew-suite/token-broker-client` rehydrates it into an in-memory
   `SecretEnvelope` with `expiresAt: Date`, non-enumerable secret storage, and
   `[REDACTED:SECRET_ENVELOPE]` serialization/inspection hooks (`toJSON()`,
   `toString()`, and `util.inspect.custom`). The lease is restricted to
   `capability-adapter` `kind: 'http'` drivers and reaches a request only
   through the thin `fetch` wrapper, which checks `destinationOrigin` and
   scrubs HTTP/SDK errors through `RedactionEngine`.
2. **Runtime adapter contract
   ([ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md)).**
   Replace `CredentialExchangeAdapter` and its always-denying `exchange()`
   stubs with stateless `BrokerCredentialProvider` lifecycle methods:
   `exchangeAuthorizationCode`, `refreshCredential`, `revokeGrant`, and
   optional `resolveServiceCredential?`. `TokenBrokerEngine` alone owns
   persistence, refresh-lease fencing, envelope cryptography, and the
   resulting short-lived lease.
3. **Provider-instance registry and protocol-generic OAuth2 dialects
   ([ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md),
   [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
   [RFC-401](docs/rfc/RFC-401-standalone-capability-driver-packages-and-worker-shell.md)).**
   Use a two-layer, startup-frozen `ProviderInstanceRegistry`: an operator
   catalog pins `providerInstanceId`, while protocol dispatch uses
   `providerType: 'oauth2' | 'client-credentials' | 'custom'`. A configurable
   `OAuth2BrokerProvider` plus client-side `OAuth2AuthorizationBuilder` supports
   the immutable presets `'rfc6749-standard'`, `'json-basic-auth'`,
   `'rotating-refresh-discovery'`, and `'nested-user-token'`, with explicit
   overrides rather than vendor unions. Non-OAuth2 integrations use
   `authProtocol: 'custom'` plus a broker-side `dialectId`. V1's Tier 1 roster
   is standard OIDC/RFC 8693 token exchange; Vault/OpenBao; AWS, GCP, and Azure
   KMS/Secret Managers; and built-in local development/single-instance
   custody. The complete v1 roster is:
   (a) `oidc-rfc8693` for Keycloak, Microsoft Entra ID, Okta, Ping Identity,
   and Authentik; (b) `vault-kv` plus `vault-transit` for HashiCorp Vault and
   OpenBao KV v2, dynamic secrets, and Transit; (c) `aws-secrets-manager` and
   `aws-kms`; (d) `gcp-secret-manager` and `gcp-kms`; (e)
   `azure-keyvault-secrets` and `azure-keyvault`; and (f) `local-node` custody.
   It keeps the open extension seams:
   `tokenBrokerClientExtensionPoint`,
   `createExecutionWorker({ tokenBroker })`, and
   `createTokenBrokerApp({ store, keyProvider, providers, instanceRegistry,
   custodyMode, auditSink })`. The runtime factory is framework-agnostic:
   it composes the injected `store`, `keyProvider`, `providers`,
   `instanceRegistry`, `custodyMode`, and `auditSink` without importing
   `express` or `pg`. `apps/token-broker` wraps this runtime with Express HTTP
   transport, workload/admin authentication, and PostgreSQL persistence.
   Service credentials use one `upsertServiceCredential()` path behind `TOKEN_BROKER_SEED_FILE` and
   `POST /internal/v1/admin/credentials/service`; the CLI convenience command
   remains deferred by
   [DF-32](docs/requirements/RELEASE-SCOPE.md).
4. **Callback owner
   ([ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md)).**
   In `kms-envelope-custody` mode, the resolved four-step handshake is:
   (1) `platform-backend` `/oauth/start` authenticates the caller, creates
   single-use state/PKCE consent data, and returns JSON `authorizationUrl`;
   (2) the browser authorizes at the pinned provider; (3)
   `platform-backend` `/oauth/callback` atomically consumes `state`, remains
   resilient to cross-site cookie behavior, and scrubs `code` and `state`
   from HTTP logs; and (4) `OAuthCallbackExchangeClient` invokes private
   `POST /internal/v1/oauth/exchange-callback` on `apps/token-broker`, which
   verifies consent, exchanges the code, enforces account/scope checks, and
   returns only non-secret connection metadata. The broker keeps `clientSecret`
   and encrypted refresh-token custody. In `external-broker` mode,
   operator-provided IdP/portal consent owns this step and `apps/token-broker`
   is omitted.
5. **Custody mode
   ([ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md)).**
   Require and validate an explicit `CustodyMode`:
   `'kms-envelope-custody' | 'external-broker' | 'ephemeral'` across
   `platform-backend`, `execution-worker`, and `apps/token-broker`.
   `apps/token-broker` fails closed if booted as `external-broker`, and
   `ephemeral` is rejected in production. Its custody migrations run only for
   `kms-envelope-custody`; external-broker deployments omit the app and those
   migrations.
6. **Egress integration
   ([ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md)).**
   `SecretEnvelope` is unwrapped only inside `capability-adapter`'s thin
   `fetch` wrapper for `kind: 'http'` drivers, immediately after an exact
   `destinationOrigin` check. `kind: 'subprocess'` tools must never receive a
   `SecretEnvelope` lease and run as a separate unprivileged UID or sandboxed
   runner with `PR_SET_DUMPABLE=0`; all HTTP errors are redacted before
   persistence or presentation.

### 4.4 `eslint-plugin-boundaries` plan

Add explicit elements:

- `token-broker-client`;
- `token-broker-runtime`;
- `token-broker-provider` for the single
  `@ai-crew-suite/token-broker-providers` package;
- `broker-root` for `apps/token-broker`.

Allowed edges:

- `platform-backend` -> `token-broker-client`;
- `worker-root` -> `token-broker-client`;
- `token-broker-client` -> `workflow-core` public contracts;
- `capability-adapter` -> `token-broker-client` + `workflow-core`;
- `token-broker-provider` -> `token-broker-runtime` public contracts +
  `workflow-core`;
- `token-broker-runtime` -> `workflow-core`;
- `token-broker-client/src/external/**` may implement only the external
  client ports and may use optional cloud SDK peer dependencies or lightweight
  `fetch`;
- `token-broker-runtime/src/key-protection/**` may implement only
  `KeyProtectionProvider` custody adapters and may use optional cloud KMS SDK
  peer dependencies;
- `broker-root` -> `token-broker-client` only for shared public types if
  necessary, `token-broker-runtime`, `token-broker-provider`, and the public
  `storage-postgres` entrypoint.

Explicitly disallow:

- `platform-backend` or `execution-worker` -> broker runtime or broker provider
  packages;
- `capability-adapter` -> `token-broker-runtime` or
  `token-broker-provider`;
- `token-broker-client` -> `pg`, KEK primitives from `node:crypto`,
  `token-broker-runtime`, `token-broker-provider`, or `apps/token-broker`;
- `token-broker-client` external adapters -> broker runtime/provider packages,
  database custody, or `node:crypto` KEK primitives;
- `token-broker-runtime` KMS adapters -> Express transport, PostgreSQL, or
  `apps/token-broker` route modules;
- `token-broker-runtime` -> `express`, `pg`, or any HTTP-server/database
  implementation package. `store`, `keyProvider`, `providers`,
  `instanceRegistry`, `custodyMode`, and `auditSink` are injected ports/values;
  PostgreSQL and Express wiring belongs exclusively to `broker-root`
  (`apps/token-broker`);
- any package outside `broker-root` -> `apps/token-broker/**`, including
  `credential-store.ts`, `migrations/`, composition, and route modules;
- `apps/token-broker` custody code -> any legacy
  `@ai-crew-suite/storage-postgres/broker` subpath.

The current `adapter` element groups all `packages/*-adapter`; split broker-only trust domains into separate named boundary elements rather than relying solely on subpath conventions.

### 4.5 `dependency-cruiser` plan

Add corresponding forbidden rules:

1. `platform-backend` and `execution-worker` cannot import
   `token-broker-runtime` or `@ai-crew-suite/token-broker-providers`.
2. `capability-adapter` cannot import `token-broker-runtime` or
   `token-broker-providers`.
3. `token-broker-client` cannot import `pg`, `node:crypto` KEK primitives,
   `token-broker-runtime`, `token-broker-providers`, or any path below
   `apps/token-broker`.
   Its `src/external/**` directory is limited to `ExternalSecretResolver`,
   `TokenBroker`, and transport implementations; it cannot import custody
   stores or runtime KMS adapters.
4. `token-broker-runtime` cannot import `express`, `pg`,
   `capability-adapter`, `platform-backend`, `execution-worker`, or
   `apps/token-broker`. The runtime factory may compose only injected
   `store`, `keyProvider`, `providers`, `instanceRegistry`, `custodyMode`,
   and `auditSink` dependencies. HTTP server wiring and database wiring are
   exclusively implemented by `apps/token-broker`. Its
   `src/key-protection/**` directory may contain only `local-node`,
   `vault-transit`, `aws-kms`, `gcp-kms`, and `azure-keyvault` adapters
   behind the `KeyProtectionProvider` port.
5. Nothing outside `apps/token-broker` may import `apps/token-broker/**`;
   specifically protect `credential-store.ts`, `migrations/`, composition,
   and route-private modules.
6. The legacy `@ai-crew-suite/storage-postgres/broker` specifier is forbidden
   everywhere after its export is removed.
7. `packages/backend` remains unable to import broker runtime/providers or
   the broker app's custody modules.
8. External-broker clients remain independent of all built-in broker
   implementation packages.

Add negative fixtures for each forbidden edge; static rules are useful guardrails, not the security boundary.

### 4.6 Phased migration checklist

#### Phase 0: Freeze and observe — resolved interfaces

- [x] Adopt the raw short-lived token wire grant and `SecretEnvelope`
  rehydration contract in
  [ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md).
- [x] Adopt the `BrokerCredentialProvider` lifecycle and protocol-generic
  registry/dialects in
  [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md).
- [x] Adopt optional custody, Tier 1 enterprise roster, extension seams, and
  service seeding in
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md).
- [x] Adopt the Backstage-hosted callback boundary in
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [x] Align standalone driver manifests and worker composition with
  [RFC-401](docs/rfc/RFC-401-standalone-capability-driver-packages-and-worker-shell.md).
- [x] Record the post-v1 CLI deferral in
  [DF-32](docs/requirements/RELEASE-SCOPE.md).
- [ ] Write the protocol/version and route-ownership implementation document
  for exchange, lookup, re-auth, callback, revoke, rewrap, and service
  credential rotation.
- [ ] Capture golden request/response fixtures for the current lookup,
  re-auth, and exchange surfaces before moving them.

#### Phase 1: Extract and harden `token-broker-client`

- [ ] Create `@ai-crew-suite/token-broker-client`.
- [ ] Register `packages/token-broker-client` in the root `tsconfig.json`
  `references` array and in downstream consumer `tsconfig.json` `references`
  where applicable in `packages/capability-adapter`,
  `plugins/platform-backend`, `apps/execution-worker`, and
  `apps/token-broker`. Verify with `tsc -b` and Yarn/Turborepo that
  `workflow-core -> token-broker-client` builds in deterministic dependency
  order before the downstream consumers.
- [ ] Move/harden `HttpTokenBrokerClient` and rehydrate the broker DTO into a
  real, non-serializing `SecretEnvelope` with `expiresAt: Date`
  ([ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md)).
- [ ] Wire `@ai-crew-suite/token-broker-client` (`HttpTokenBrokerClient` in
  `kms-envelope-custody` mode, or the configured `externalProvider` /
  `createExecutionWorker({ tokenBroker })` override in `external-broker`
  mode) into `apps/execution-worker/src/start.ts` and pass it into
  `CapabilityGateway` so `kind: 'http'` capability executions acquire hydrated
  `SecretEnvelope` leases at runtime. Implement this under
  [ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md),
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
  and
  [RFC-401](docs/rfc/RFC-401-standalone-capability-driver-packages-and-worker-shell.md).
  Require a worker startup/capability-gateway wiring test for this path.
- [ ] Move the backend connection-lookup and worker re-auth HTTP clients.
- [ ] Add `ConnectionLookupClient.listConnections(request)` to
  `packages/token-broker-client/src/connection-lookup-client.ts`, calling
  `POST /internal/v1/connections/list` and validating the non-secret connection
  summary DTO array (`connectionId`, `providerInstanceId`, `standing`,
  `status`, `providerAccountId`, `grantedScopes`, `lastUsedAtUtc`) end to end.
- [ ] Add `revokeConnection(request)` to `ConnectionLookupClient`
  (`packages/token-broker-client/src/connection-lookup-client.ts`) for
  self-service user connection revocation. It shall call
  `POST /internal/v1/connections/revoke` with
  `{ tenantId, principalId, connectionId }`, preserving the caller's principal
  boundary and the non-enumerating denial contract in
  [ADR-021](docs/adr/ADR-021-operator-identity-and-workload-authentication.md)
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Add the protocol-generic `OAuth2AuthorizationBuilder`
  ([ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md)).
- [ ] Add `OAuthCallbackExchangeClient` for private
  `POST /internal/v1/oauth/exchange-callback`
  ([ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md)).
- [ ] Expose external-broker/extension interfaces: `TokenBroker`,
  `ExternalSecretResolver`, and the `aiCrewSuite.tokenBroker.externalProvider`
  configuration parser. Expose `tokenBrokerClientExtensionPoint` on
  `platform-backend` and the `createExecutionWorker({ tokenBroker })`
  contract on `execution-worker`; these seams must allow external adapters to
  plug in without changing caller code.
- [ ] Update `plugins/platform-backend/src/plugin.ts` configuration parsing for
  `aiCrewSuite.tokenBroker.mode`
  (`'kms-envelope-custody' | 'external-broker' | 'ephemeral'`), `baseUrl`,
  `externalProvider`, `externalConsentUrl`, `providerInstances`,
  `allowedPostConnectOrigins`, `allowLoopbackPostConnectRedirect`, and
  `maxPendingConsentsPerPrincipal`. Validate each value at startup under
  [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md),
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md),
  and update `app-config.yaml` and `app-config.modern.yaml` with valid examples.
  If `plugins/platform-backend` has `config.d.ts` or
  `app-config.schema.json`, include every key in that schema and do not reject
  valid configurations through strict Backstage config validation.
- [ ] If `plugins/platform-backend` defines a Backstage config schema
  (`config.d.ts` or `app-config.schema.json`), add
  `aiCrewSuite.tokenBroker.mode`
  (`'kms-envelope-custody' | 'external-broker' | 'ephemeral'`), `baseUrl`,
  `externalConsentUrl`, and `providerInstances` to the schema so Backstage's
  strict config validator accepts the token-broker configuration at startup.
- [ ] Validate URLs and response DTOs, merge timeout/
  caller abort signals, and preserve structured denial/access-loss results.
- [ ] Enforce in `capability-adapter`: `SecretEnvelope` only for
  `kind: 'http'`; its thin `fetch` wrapper (ADR-024) must parse
  `requestUrl` with `new URL(requestUrl)`, reject any URL containing userinfo
  (`url.username !== '' || url.password !== ''`), require exact normalized
  origin match (`url.origin === lease.destinationOrigin`) and HTTPS for
  non-loopback targets before attaching `Authorization`, and call `fetch()`
  with `redirect: 'error'` to fail closed on HTTP redirects. Before header
  attachment, reject mismatched protocols, hosts, ports, or origins and all
  userinfo URLs; never forward the `SecretEnvelope` token across a redirect or
  cross-origin hop. `RedactionEngine` must scrub every HTTP/SDK error.
- [ ] Add negative unit tests in `packages/capability-adapter` proving userinfo
  URLs (including `@` tricks), mismatched ports/origins, and HTTP `302`
  redirects fail closed without leaking the `SecretEnvelope` token.
- [ ] Keep deprecated compatibility re-exports only until consumers migrate,
  and install the boundary rules before moving them.

#### Phase 2: Make `token-broker-runtime` operational

- [ ] Register `packages/token-broker-runtime` in the root `tsconfig.json`
  `references` array and in downstream consumer `tsconfig.json` `references`
  where applicable in `packages/capability-adapter`,
  `plugins/platform-backend`, `apps/execution-worker`, and
  `apps/token-broker`. Verify with `tsc -b` and Yarn/Turborepo that
  `workflow-core -> token-broker-client -> token-broker-runtime` builds in
  deterministic dependency order before the downstream consumers.
- [ ] Replace `CredentialExchangeAdapter.exchange()` with the
  `BrokerCredentialProvider` lifecycle contract from
  [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md).
- [ ] Move `TokenBrokerEngine` into `token-broker-runtime`.
- [ ] Configure a deterministic access-token expiry safety skew in
  `TokenBrokerEngine`. Read `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` with a default
  of `30` seconds, validate it at startup as a non-negative integer with a
  hard ceiling of `300` seconds, and clamp the effective runtime skew for
  each issued token to `<= 50%` of that token's issued TTL. Use the resulting
  effective skew to refresh access tokens proactively as they enter the
  expiration window; this prevents short-lived tokens from entering a
  premature refresh loop.
- [ ] Add a two-layer, validated, startup-frozen `ProviderInstanceRegistry`.
- [ ] Enforce an optional operator-configured `allowedScopes` ceiling on every
  `ProviderInstanceConfig`. OAuth authorization URL construction and
  `TokenBrokerEngine` token exchange must both fail closed when any requested
  scope exceeds the ceiling approved for that provider instance, preserving
  HIPAA/SOC-2 minimum-necessary scope controls.
- [ ] Expose `createTokenBrokerApp({ store, keyProvider, providers,
  instanceRegistry, custodyMode, auditSink })` as the framework-agnostic
  runtime composition factory in `@ai-crew-suite/token-broker-runtime`,
  with no `express` or `pg` imports, from
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md).
- [ ] Keep `apps/token-broker` as the composition wrapper for the runtime
  factory: it owns Express HTTP transport and routes, workload/admin
  authentication, PostgreSQL-backed `store` wiring, and custody-only
  migrations. Do not move those concerns into the runtime package.
- [ ] Fix the `held` refresh-lease result so work cannot continue concurrently
  while another holder owns the current generation.
- [ ] Complete `readSecret` -> decrypt -> provider refresh -> encrypt ->
  `compareAndSwapSecret` -> audit -> short-lived lease end to end, with account
  mismatch, access-loss, generation fencing, and complete failure mapping.
- [ ] When `TokenBrokerEngine` invokes `provider.refreshCredential()` and the
  upstream provider returns `invalid_grant` / HTTP `401` (revoked or expired
  refresh token), or HTTP `403` / missing-scope insufficiency, atomically
  update `connections.status` through `CredentialStore.setStatus(...)` to
  `'reconnect_required'` or `'insufficient_permission'`, respectively, and
  emit the corresponding audit event before returning `AWAITING_REAUTH`.
  This ordering is required for [ADR-021](docs/adr/ADR-021-tenant-principal-identity-and-delegation.md),
  [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md),
  and `REQ-417`, so subsequent `/connections/lookup` and
  `/connections/list` calls immediately surface the degraded connection
  state rather than returning stale `'connected'` metadata.
- [ ] Add unit tests in `packages/token-broker-runtime` proving that an upstream
  `invalid_grant` / HTTP `401` refresh failure transitions
  `connections.status` from `'connected'` to `'reconnect_required'`, and that
  an upstream HTTP `403` / missing-scope refresh failure transitions it from
  `'connected'` to `'insufficient_permission'`.
- [ ] In `TokenBrokerEngine` and every runtime/transport path used by
  `/internal/v1/tokens/exchange`, `/internal/v1/connections/lookup`,
  `/internal/v1/connections/verify-reauth`, and
  `/internal/v1/connections/revoke`, map missing `connectionId`, cross-tenant
  `connectionId`, cross-principal `connectionId`, and DEK/KEK unwrap failures
  to one uniform, non-enumerating denial: HTTP `404 NOT_FOUND` /
  `connection_unavailable`. Every case must return the identical status code
  and sanitized payload shape. No wire response may distinguish nonexistent,
  cross-boundary, or cryptographically unavailable connections, expose an
  internal KEK/DEK key version, reveal SQL/provider details, or disclose
  cross-principal existence. Record only a granular diagnostic reason in the
  broker's `RedactionEngine`-scrubbed `AuditLogSink` event
  (for example, `connection_missing`, `tenant_mismatch`,
  `principal_mismatch`, `dek_unwrap_failed`, or `kek_unwrap_failed`);
  ADR-021 and ADR-024 require the operational audit trail to remain detailed
  while the external response remains constant and secret-free.
- [ ] Add injected-clock `TokenBrokerEngine` unit tests proving that tokens
  within the configured skew window trigger proactive refresh, while newly
  minted short-TTL tokens whose issued TTL makes the clamped skew expire
  beyond the immediate refresh threshold do not immediately re-trigger
  refresh.
- [ ] Add a matrix of `TokenBrokerEngine` and route tests proving that
  nonexistent, cross-principal, and cross-tenant `connectionId` requests use
  identical status codes and identical sanitized error payloads on all four
  routes. Assert that DEK/KEK unwrap failures also converge on the same HTTP
  `NOT_FOUND` / `connection_unavailable` wire denial while the
  `AuditLogSink` receives only its corresponding redacted, granular internal
  reason.
- [ ] Apply the Phase 2 `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` setting in
  `apps/token-broker` startup composition and validate it before traffic is
  accepted: default `30`, reject startup configuration above `300` seconds,
  and pass the validated value to `TokenBrokerEngine` so it can clamp each
  effective skew to no more than `50%` of the token-issued TTL before
  proactive refresh.
- [ ] Implement all five v1 `KeyProtectionProvider` adapters under
  `packages/token-broker-runtime/src/key-protection/`:
  `local-node-crypto-key-provider.ts` (`local-node`),
  `vault-transit-key-provider.ts` (`vault-transit`; HashiCorp Vault and
  OpenBao Transit REST), `aws-kms-key-provider.ts` (`aws-kms`),
  `gcp-kms-key-provider.ts` (`gcp-kms`), and
  `azure-key-vault-key-provider.ts` (`azure-keyvault`). Cloud KMS SDKs remain
  optional peer dependencies, with dedicated unit tests for every adapter.
  Every implementation must bind the complete custody identity
  `{ tenantId, connectionId, principalKind, principalId, providerInstanceId,
  purpose, generation }` into AEAD Additional Authenticated Data (AAD), using
  provider-native `EncryptionContext` or Vault Transit `context` as applicable
  (`local-node`, `vault-transit`, `aws-kms`, `gcp-kms`, and
  `azure-keyvault`), for both wrapping and unwrapping. Fail closed on missing,
  mismatched, or reordered binding fields; never permit a wrapped DEK or KEK
  context to be substituted across a tenant, connection, principal, provider
  instance, purpose, or generation. Before every `unwrapKey` call, verify
  `kekId` against the operator's startup-configured allowed KEK registry and
  reject unapproved or unknown KEK IDs before provider invocation. These
  fail-closed binding and registry checks enforce ADR-015 and ADR-021 and
  prevent KEK/wrapped-DEK downgrade and cross-tenant substitution.

#### Phase 3: Consolidate `token-broker-providers`

- [ ] Create the single `@ai-crew-suite/token-broker-providers` package with
  `src/oauth2/`; add `src/github/` and `src/atlassian/` only as declarative
  dialect preset modules and dedicated conformance suites.
- [ ] Register `packages/token-broker-providers` in the root `tsconfig.json`
  `references` array and in downstream consumer `tsconfig.json` `references`
  where applicable in `packages/capability-adapter`,
  `plugins/platform-backend`, `apps/execution-worker`, and
  `apps/token-broker`. Verify with `tsc -b` and Yarn/Turborepo that
  `workflow-core -> token-broker-client -> token-broker-runtime ->
  token-broker-providers -> apps/* / plugins/*` builds in deterministic
  dependency order.
- [ ] Implement `OAuth2BrokerProvider` with the four named presets and explicit
  dialect overrides, including `authProtocol: 'custom'` + `dialectId`.
- [ ] Require `OAuth2BrokerProvider` to fail closed for every configured
  account-identification path. Whenever `accountDiscovery` or `id_token`
  `sub` extraction is configured on a `ProviderInstanceConfig`, a successful
  exchange or refresh must extract a non-empty, trimmed `providerAccountId`;
  missing, blank, whitespace-only, or extraction-failed values must map to a
  sanitized provider-account-identification error and must not produce a grant,
  connection upsert, or fallback to an empty or instance-only identity. This
  fail-closed invariant prevents cross-instance `providerAccountId` collisions
  and preserves `REQ-417` under [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md).
- [ ] For every upstream OAuth2 `fetch()` response, read the body through a
  streaming byte-limited reader instead of buffering unbounded
  `response.text()`; cancel the response stream immediately when
  `Content-Length` or streamed bytes exceed the applicable limit. Enforce a
  strict 64 KiB (`65,536` bytes) limit for `tokenUrl` and `revocationUrl`
  responses. Enforce a 256 KiB (`262,144` bytes) default limit for
  `accountDiscovery` responses:
  ```ts
  // 256 KiB accommodates enterprise multi-site discovery payloads: Atlassian
  // accessible-resources across 100+ Jira/Confluence Cloud sites and large
  // OIDC /userinfo payloads routinely exceed 64 KiB.
  const DEFAULT_ACCOUNT_DISCOVERY_MAX_RESPONSE_BYTES = 262_144;
  ```
  Permit `ProviderInstanceConfig.accountDiscovery.maxResponseBytes` to
  override the default, but never allow the effective limit to exceed 1 MiB
  (`1,048,576` bytes). Oversized responses must be aborted mid-stream and
  mapped to the sanitized upstream provider error, never to an unbounded
  body-read failure or raw upstream payload.
- [ ] Configure GitHub instances with `'json-basic-auth'` and Atlassian instances
  with `'rotating-refresh-discovery'`; all instances dispatch with
  `providerType: 'oauth2'`, never vendor-specific provider types.
- [ ] Keep the OAuth2 provider stateless and free of database/KMS custody.
- [ ] Add dedicated `oauth2/`, `github/`, and `atlassian/` tests for request
  shapes, scope enforcement, refresh rotation, account discovery, error
  redaction, revocation, timeout/abort, and injected clocks.
- [ ] In the `packages/token-broker-providers` `oauth2/` suite, add unit tests
  that prove oversized token and discovery responses abort the upstream stream
  mid-stream (beyond 64 KiB and 256 KiB respectively) and are mapped to a
  sanitized upstream provider error.
- [ ] Keep all secret-bearing providers unreachable from Backstage, worker,
  and `capability-adapter`.

#### Phase 4: Complete `apps/token-broker` custody and migrations

- [ ] For every `POST /internal/v1/admin/*` break-glass route—credential
  revoke, credential rewrap, service-credential upsert, and
  `principals/:principalId/offboard`—require authenticated operator attribution
  extracted from the mTLS/JWT break-glass authenticator as `operatorId`, never
  from a caller-supplied identity field. These routes are invoked directly by
  the operator CLI, incident automation, or IAM offboarding hooks and must not
  be exposed as Backstage browser routes. Require a mandatory non-empty
  `reason` of 1..512 characters and a `ticketRef` of at most 128 characters
  matching configurable `TOKEN_BROKER_ADMIN_TICKET_PATTERN`, default
  `^[A-Za-z0-9._:/-]+$`; reject malformed or absent attribution input before
  executing custody mutations. Record `{ operatorId, reason, ticketRef,
  authMethod }` on every admin `AuditLogSink` event, including all
  `credential.revoke`, `credential.rewrap`, `credential.service_upsert`, and
  `principal.offboard` operations, so the audit trail satisfies SOC-2 CC6.1
  and FINRA break-glass reviewability and separation-of-duties expectations.
- [ ] When `regulatedMode: true` is enabled on `apps/token-broker`, forbid static
  shared `TOKEN_BROKER_ADMIN_TOKEN` authentication: the break-glass
  authenticator must require and extract an individual operator identity and
  authentication method. Where dual control is configured, require an
  independently authenticated `approverOperatorId` distinct from `operatorId`
  before mutation, and reject self-approval.
- [ ] Enforce the optional operator-configured `ProviderInstanceConfig.allowedScopes`
  ceiling at the `apps/token-broker` custody boundary and in runtime composition;
  authorization URL construction and `TokenBrokerEngine` token exchange must
  fail closed for any requested scope above the deployment-approved ceiling
  (HIPAA/SOC-2 minimum necessary).
- [ ] Move `PostgresCredentialStore` into
  `apps/token-broker/src/credential-store.ts`; consume only the public
  `inTenantTransaction` helper from `storage-postgres`.
- [ ] Expose `POST /internal/v1/connections/list` on `apps/token-broker`,
  backed by `PostgresCredentialStore.listBindingMetadata()` inside
  `inTenantTransaction(tenantId, ...)`. Scope every lookup strictly to the
  caller's `(tenantId, principalId)` and return only the non-secret connection
  summaries (`connectionId`, `providerInstanceId`, `standing`, `status`,
  `providerAccountId`, `grantedScopes`, `lastUsedAtUtc`), with zero secret
  fields on the wire.
- [ ] Expose `POST /internal/v1/connections/revoke` on `apps/token-broker` as a
  distinct self-service route, separate from the break-glass
  `POST /internal/v1/admin/credentials/revoke` route. Verify
  `(tenantId, principalId)` ownership inside
  `inTenantTransaction(tenantId, ...)`; perform best-effort upstream
  `provider.revokeGrant()`; mark `connections.status = 'revoked'`; and purge
  `credential_payloads` for that connection. Return a uniform, non-enumerating
  `NOT_FOUND` denial for cross-principal or nonexistent connection IDs. Emit a
  secret-free `credential.revoke` `AuditLogSink` event, aligned with
  [ADR-021](docs/adr/ADR-021-operator-identity-and-workload-authentication.md)
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Implement the four `apps/token-broker` custody routes
  `/internal/v1/tokens/exchange`, `/internal/v1/connections/lookup`,
  `/internal/v1/connections/verify-reauth`, and
  `/internal/v1/connections/revoke` with a shared, centralized
  connection-unavailable mapping. Return one uniform HTTP `404 NOT_FOUND` /
  `connection_unavailable` denial for nonexistent `connectionId`,
  cross-tenant `connectionId`, cross-principal `connectionId`, and DEK/KEK
  unwrap failures, with the identical status code and sanitized payload for
  every case. Never select or serialize an existence distinction,
  key version, SQL error, provider error, or cross-principal metadata into
  the response; emit the granular reason only to the broker's
  `RedactionEngine`-scrubbed `AuditLogSink`. This mapping is mandatory for
  [ADR-021](docs/adr/ADR-021-operator-identity-and-workload-authentication.md)
  and [ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md)
  and must suppress cryptographic and enumeration error oracles across both
  engine and HTTP boundaries.
- [ ] Add route integration tests and SQL/crypto tests covering nonexistent,
  cross-principal, and cross-tenant `connectionId` lookup plus DEK/KEK unwrap
  failures. Each case must produce the identical HTTP status and sanitized
  payload shape (`NOT_FOUND` / `connection_unavailable`) across all four
  routes, with no key version or database/provider diagnostic on the wire;
  the tests must prove that only the corresponding granular reason reaches
  the scrubbed `AuditLogSink`.
- [ ] Implement atomic connection upserts in `PostgresCredentialStore` using
  `INSERT INTO connections ... ON CONFLICT (tenant_id, principal_kind,
  principal_id, provider_instance_id, provider_account_id) DO UPDATE ...`.
  Every reconnect or concurrent callback must reuse the existing connection
  row and atomically increment its `generation` rather than inserting a
  duplicate row or allowing competing callbacks to skip or overwrite a
  monotonic generation increment.
- [ ] Add or verify a custody-migration `CHECK` constraint on `connections`
  enforcing `principal_kind <> 'user' OR (provider_account_id IS NOT NULL AND
  btrim(provider_account_id) <> '')`. Canonicalize `provider_account_id` to
  `NULL` for `principal_kind = 'service'` when no upstream user account exists,
  and require a non-empty, trimmed value for every user connection. Add or
  update migration validation to reject existing blank or null user
  `provider_account_id` values before the constraint is applied, so database
  enforcement prevents cross-instance identity collapse and `REQ-417` bypass
  through a blank user-account key.
- [ ] Enforce strict monotonic generation fencing in
  `PostgresCredentialStore.compareAndSwapSecret`: reject any
  `newGeneration !== expectedGeneration + 1` input before executing SQL,
  then execute the CAS with
  `WHERE tenant_id = $1 AND connection_id = $2 AND generation = $3`
  setting `generation = $3 + 1`. The SQL predicate and update must both use
  the exact tenant, connection, and expected-generation scope; replay,
  stale-generation, or concurrent rewrites must not decrement, skip, or
  overwrite the fenced generation.
- [ ] Split `packages/storage-postgres/migrations/005_broker_custody.sql`,
  `007_w04_effects_and_approvals.sql`, and
  `008_broker_runtime_grants.sql` under
  [ADR-022](docs/adr/ADR-022-direct-postgres-driver-over-backstage-database-manager.md)
  and
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md):
  keep `connections`, `oauth_consents`, and all core `app_runtime` table
  privileges (`GRANT SELECT, INSERT, UPDATE ON public.runs, public.sessions,
  ... TO app_runtime`) in `packages/storage-postgres/migrations/`, so a fresh
  `storage-postgres` database works cleanly in `external-broker` mode without
  running broker migrations. Move only broker-custody DDL—
  `credential_payloads`, `connector_generation_fences`,
  `credential_refresh_lease`, and all `GRANT ... TO token_broker` custody
  statements—into `apps/token-broker/migrations/`, applied exclusively in
  `kms-envelope-custody` mode. Remove the `storage-postgres/broker` export.
  Add a fresh-database migration test for both modes that proves external-broker
  migration succeeds with core tables and app-runtime grants and no
  broker-custody tables or token-broker role grants, while the custody migration
  then adds exactly the custody tables and grants required by the broker.
- [ ] Add a hardened local container build for `apps/token-broker` under
  [ADR-024](docs/adr/ADR-024-token-broker-wire-grant-semantics-and-secret-envelope-isolation.md):
  create `apps/token-broker/Dockerfile` that builds and runs the broker as an
  unprivileged UID, sets `PR_SET_DUMPABLE=0` before accepting traffic, and
  drops `CAP_SYS_PTRACE`; use a minimal runtime image and do not add an
  interactive shell, package-manager, or debug tooling to the final image.
  Add the workspace container script
  `"container:build": "docker build --file Dockerfile --tag ai-crew-suite/token-broker:local ../.."` to
  `apps/token-broker/package.json`, plus the matching root workspace entry
  `"container:build:token-broker": "yarn workspace @ai-crew-suite/token-broker container:build"` in root `package.json`, so local
  builds use the repository-root build context consistently.
- [ ] Add an optional `token-broker` service to `compose.yml` using
  `profiles: ["broker"]`, `apps/token-broker/Dockerfile`, and the local
  `ai-crew-suite/token-broker:local` image/build convention. Wire
  `depends_on.pgvector.condition: service_healthy` and Postgres variables
  (`POSTGRES_HOST=pgvector`, `POSTGRES_PORT=5432`, plus the existing
  `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` environment), and set
  `TOKEN_BROKER_CUSTODY_MODE=kms-envelope-custody`,
  `TOKEN_BROKER_KEY_PROVIDER=local-node`. Under
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
  set `TOKEN_BROKER_SEED_FILE=/run/config/token-broker.seed.json` and mount
  the sample non-secret
  `apps/token-broker/config/token-broker.seed.example.json` template as
  `/run/config/token-broker.seed.json:ro`; the template may describe provider
  instances and `envVar`/`secretFile` reference names but must contain no
  plaintext credential, private key, or other secret.
  Drop `CAP_SYS_PTRACE`, set `security_opt: ["no-new-privileges:true"]`, and
  run the service on the broker profile without exposing the broker port or
  seed mount outside the local Compose network.
- [ ] Update the core `storage-postgres` OAuth consent persistence migration
  for ADR-027: replace any plaintext `oauth_consents.state`/callback nonce
  column with a 64-character lowercase SHA-256 `state_hash` column, add a
  tenant/principal plus unique or indexed lookup key for `state_hash`, and
  remove plaintext nonce values from inserts and migrations. At consent
  creation, persist `SHA-256(rawState)` only; at callback, compute
  `SHA-256(incomingState)` and use that digest for the indexed tenant-bound
  lookup. The raw `state` nonce must never be written to PostgreSQL, SQL
  parameters, WAL, or database backups as an `oauth_consents` column value.
  Store `code_verifier` as application-encrypted ciphertext with bounded
  decryption only in the claiming callback transaction, or define it as
  purge-only (clear the column immediately when the atomic callback claim
  succeeds); in every case, zero/purge the stored verifier as soon as callback
  consumption completes or the claim fails.
- [ ] Verify that `oauth_consents` has `enable_tenant_rls` active and
  `FORCE ROW LEVEL SECURITY` enabled where applicable under
  [ADR-022](docs/adr/ADR-022-direct-postgres-driver-over-backstage-database-manager.md),
  with migration verification that the `token_broker` role cannot bypass the
  tenant context. Make the read-only consent lookup used by
  `apps/token-broker` run exclusively inside
  `inTenantTransaction(tenantId, ...)` (never through a tenant-unscoped
  client or direct pool query), and after loading a row explicitly assert
  `row.tenantId === request.tenantId && row.principalId ===
  request.principalId`; reject mismatched rows before any consent or custody
  operation. These checks preserve strict cross-tenant RLS isolation for
  consent reads under [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Fix `rewrapSecret` to build the complete `KeyContext` AAD from tenant,
  connection, principal, provider instance, purpose, and generation.
- [ ] Make `POST /internal/v1/admin/credentials/rewrap` idempotent and
  convergent: repeated requests for the same tenant/connection scope must
  return the same secret-free result shape, `{ rewrappedCount,
  remainingDeprecatedCount, safeKeyDeletionAfterUtc }`, and must not rewrap
  an already-current payload repeatedly. Count only successfully rewrapped
  deprecated payloads and count only payloads that still reference a
  deprecated KEK version. Compute `safeKeyDeletionAfterUtc` from the
  deployment-configured `TOKEN_BROKER_PITR_RETENTION_DAYS`, default `35`,
  with the exact ISO-8601 UTC timestamp at which the oldest PITR restore
  window has elapsed and old-KEK destruction is safe. Operators must verify
  `remainingDeprecatedCount === 0` before scheduling destruction of the old
  KEK version. Never permit a response to suppress or misrepresent
  remaining deprecated payloads. This rotation control supports HIPAA
  `164.308(a)(7)` disaster recovery and SOC-2 `A1.2` recovery/resilience
  evidence.
- [ ] Add an `apps/token-broker` startup KEK health and deprecation probe before
  accepting traffic. Query `SELECT DISTINCT kek_id, kek_version FROM
  credential_payloads`, and for every distinct referenced `(kek_id,
  kek_version)` call `KeyProtectionProvider` health/deprecation metadata to
  verify that the key version is present, enabled, and not scheduled for
  imminent deletion. Fail closed at startup if any referenced key version is
  missing, disabled, or has a deletion schedule inside the configured PITR
  retention window. Keep the probe secret-free and log one redacted
  key-reference diagnostic per unsafe reference; do not start the broker with
  a credential payload it cannot rewrap or decrypt.
- [ ] Implement the shared `upsertServiceCredential()` path backing
  `TOKEN_BROKER_SEED_FILE` and
  `POST /internal/v1/admin/credentials/service`, including service-standing
  validation, fresh DEK wrapping, atomic CAS, and audit. Under
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
  harden startup loading so both the seed manifest and every referenced
  `secretFile` are checked with `fs.stat()` before use: each must satisfy
  `stats.isFile()` and reject directories, FIFOs, sockets, and device nodes,
  and the manifest must be at most 64 KiB while each `secretFile` must be at
  most 16 KiB. Reject every inline plaintext secret field in JSON or YAML
  seed entries; seed entries may supply secret material only through
  `secretFile` or `envVar`. `envVar` resolution must fail closed when the
  named variable is missing or undefined, and the implementation must catch
  every manifest/file read, `stat`, JSON/YAML parse, and referenced-secret
  exception and wrap it in a sanitized startup error containing only the
  `providerInstanceId` and a stable error code—never raw file contents,
  parser snippets or context, environment variable values, or other secret
  material in startup logs.
- [ ] Add `apps/token-broker` unit tests for
  `TOKEN_BROKER_SEED_FILE` boot loading that prove malformed seed manifests,
  oversized `secretFile` values, directories and other non-regular file
  types, missing `envVar`s, and inline plaintext secret fields fail closed
  before traffic is accepted. Assert that every failure message and startup
  error is secret-free, including canary strings present in malformed JSON or
  YAML, oversized or non-regular `secretFile` fixtures, and missing or
  unset environment values.
- [ ] Add `apps/token-broker` SQL and crypto tamper tests proving that replayed
  `generation - 1` ciphertext and stale or mismatched generation CAS attempts
  fail closed, and that credential rows referencing an unapproved `kek_id`
  fail startup, rewrap, unwrap, and custody mutation checks. The tests must
  also prove that correct tenant/connection/principal/provider/purpose/
  generation AAD binding rejects cross-tenant or cross-context substitution
  and that no test path silently substitutes an operator-registry-unapproved
  KEK or stale ciphertext.
- [ ] Implement principal offboarding and right-to-erasure at
  `POST /internal/v1/admin/principals/:principalId/offboard` with break-glass
  admin authentication. The request is authenticated with an extracted
  `operatorId` and requires `reason` and `ticketRef`; it must not accept a
  caller-supplied operator identity. The handler must complete the following
  operations in order:
  1. Iterate through every user connection for `(tenantId, principalId)` and
     invoke upstream `provider.revokeGrant()` as a best-effort operation for
     each connection. Provider reachability failures and already-revoked grants
     must never block or roll back local erasure.
  2. Hard-delete (`purge()`) every `credential_payloads`, `connections`, and
     `oauth_consents` record belonging to that `(tenantId, principalId)` so
     all credential payloads, local connection metadata, and consent state are
     removed from the credential custody database.
  3. Emit a secret-free `principal.offboard` `AuditLogSink` event attributed with
     the one-way tenant-salted `principalRefHash` rather than raw principal PII.
     Preserve immutable `audit_log` retention for the audit record and must not
     store personal identifiers or secret values in that event or audit log.
  This end-to-end behavior is the documented Principal Offboarding &
  Right-to-Erasure control for GDPR erasure, HIPAA minimum-necessary and
  disposal expectations, FINRA reviewability, and SOC-2 CC6.2 logical-access
  removal and unauthorized-disclosure prevention.
- [ ] Implement an Automated Stale-Credential & Dormant-Account Sweeper
  (`SOC-2 CC6.2` / `HIPAA §164.308(a)(3)(ii)(C)`) as a self-contained
  periodic maintenance task inside `apps/token-broker`. Configure the idle
  threshold from `TOKEN_BROKER_MAX_IDLE_DAYS`, with a default of `90` days,
  and expose `POST /internal/v1/admin/credentials/sweep-idle` as an internal
  trigger for deterministic tests and cron runs. The sweeper must:
  1. For each tenant, query `principal_kind = 'user'` connections whose
     effective idle time is `last_used_at_utc`, or `updated_at_utc` when
     `last_used_at_utc` is never set, and select rows whose effective time
     exceeds `TOKEN_BROKER_MAX_IDLE_DAYS`.
  2. Invoke upstream `provider.revokeGrant()` as a best-effort operation for
     every selected connection; provider reachability failures and
     already-revoked grants must not block local custody cleanup. For that
     connection, hard-delete (`purge()`) its `credential_payloads` and
     `connections` rows inside `inTenantTransaction(tenantId, ...)`. Emit a
     secret-free `credential.idle_sweep` `AuditLogSink` event attributed via
     the one-way tenant-salted `principalRefHash`, never raw principal PII or
     secret values.
  3. Prune expired `oauth_consents` rows past their `expiresAt` TTL during
     the same maintenance cycle. The periodic task and internal route must
     execute the same deterministic sweep implementation, so manual and
     scheduled runs produce equivalent local cleanup and audit behavior.
  This end-to-end behavior is the documented dormant-account and stale-
  credential disposal control for least-privilege logical access removal,
  timely deauthorization of unused credentials, and HIPAA access
  termination/review evidence.
- [ ] Require `RedactionEngine`-scrubbed `AuditLogSink` events for all seven
  broker lifecycle operations: `token.exchange`, `token.refresh`,
  `token.unwrap`, `credential.revoke`, `credential.rewrap`,
  `credential.service_upsert`, and `principal.offboard`. Database hash-chaining
  and WORM/SIEM export remain explicitly deferred to the `RFC-007`
  `storage-postgres` audit refactor.
- [ ] Add explicit `CustodyMode` startup validation across all three
  runtimes; fail closed for broker boot under `external-broker` and for
  `ephemeral` in production.
- [ ] Wire `TOKEN_BROKER_KEY_PROVIDER`
  (`local-node | vault-transit | aws-kms | gcp-kms | azure-keyvault`) and the
  provider key IDs in `apps/token-broker` startup configuration. Keep this
  configuration strictly isolated from `platform-backend` and
  `execution-worker`; fail closed if `local-node` is selected while
  `regulatedMode: true`.
- [ ] Document and test the automated KEK rotation/rewrap runbook:
  authenticated `POST /internal/v1/admin/credentials/rewrap`.
- [ ] Add real local-development composition and SQL/RLS integration tests
  for encrypted read/refresh/rotation/rewrap and revoke semantics.
- [ ] Add startup configuration validation tests for
  `TOKEN_BROKER_EXPIRY_SKEW_SECONDS`, including the default `30` seconds,
  accepted values through `300` seconds, and rejection of values greater than
  `300` seconds; verify that startup cannot enter service with an invalid
  safety-skew setting.
- [ ] Add parallel `PostgresCredentialStore` connection-upsert integration
  tests that start concurrent connect/reconnect callbacks for the same
  `(tenantId, principalKind, principalId, providerInstanceId,
  providerAccountId)` scope and prove that exactly one connection row exists
  and that `generation` increments monotonically exactly once per successful
  upsert without lost updates or duplicate rows.

#### Phase 5: Implement the OAuth consent front door

- [ ] Implement startup parsing and validation in
  `plugins/platform-backend/src/plugin.ts` for
  `aiCrewSuite.tokenBroker.mode`
  (`'kms-envelope-custody' | 'external-broker' | 'ephemeral'`), `baseUrl`,
  `externalProvider`, `externalConsentUrl`, `providerInstances`,
  `allowedPostConnectOrigins`, `allowLoopbackPostConnectRedirect`, and
  `maxPendingConsentsPerPrincipal`; update any `config.d.ts` or
  `app-config.schema.json` for the keys and add valid examples to
  `app-config.yaml` and `app-config.modern.yaml`. The parsing must preserve
  ADR-025 provider-instance configuration, ADR-026 external-broker behavior,
  and ADR-027 consent redirect/limit behavior without strict-validator or
  startup rejection of valid configurations.
- [ ] Expose `GET /api/ai-crew-suite/connections` on `plugins/platform-backend`,
  authenticate the Backstage user session, and delegate to
  `ConnectionLookupClient.listConnections()`; add `PlatformClient.listConnections()`
  in `plugins/platform` and render the Connected Accounts view with standard
  `@backstage/core-components` (`<Table />` and status indicators) rather than
  third-party UI libraries. Add route and UI tests for the authenticated
  end-to-end Connected Accounts list surface, aligned with
  [ADR-021](docs/adr/ADR-021-operator-identity-and-workload-authentication.md),
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md),
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Expose `DELETE /api/ai-crew-suite/connections/:connectionId` on
  `plugins/platform-backend`. Authenticate the Backstage user session, derive
  `(tenantId, principalId)` from that session, and delegate to
  `ConnectionLookupClient.revokeConnection()`; add
  `PlatformClient.disconnectConnection(connectionId)` in `plugins/platform` and
  a **"Disconnect"** button in the Connected Accounts table. Add cross-principal
  ownership and route integration tests proving that one principal cannot
  revoke another principal's connection and that nonexistent/cross-principal
  IDs receive the same non-enumerating denial, aligned with
  [ADR-021](docs/adr/ADR-021-operator-identity-and-workload-authentication.md)
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Wire `/api/ai-crew-suite/connections/:providerInstanceId/oauth/start` to
  return JSON `{ authorizationUrl }` from the frozen catalog.
- [ ] In `plugins/platform`, add a typed `PlatformClient.startOAuthConsent`
  method for `providerInstanceId` and optional
  `{ postConnectRedirectUri?: string }` options. The method shall call
  `GET /api/ai-crew-suite/connections/:providerInstanceId/oauth/start`,
  receive `{ authorizationUrl }` JSON, and navigate the browser to
  `authorizationUrl`; it shall handle
  `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` gracefully when external-broker mode
  provides no portal redirect instead of attempting an invalid navigation,
  consistently with
  [ADR-026](docs/adr/ADR-026-pluggable-enterprise-token-brokers-v1-roster-and-service-seeding.md)
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] Wire "Connect / Reconnect Account" actions from Backstage
  `plugins/platform` in both the Connected Accounts view and
  `AWAITING_REAUTH` run banners. The actions shall initiate or resume the
  corresponding provider-instance OAuth connection through
  `PlatformClient.startOAuthConsent`, preserve an optional validated
  `postConnectRedirectUri` for the originating UI route, and provide a clear
  external-broker-mode fallback for deployments that do not expose a
  browser-consent portal.
- [ ] Add frontend client and React component tests in `plugins/platform` for
  `startOAuthConsent` request/response handling, browser navigation,
  external-broker unsupported mode, Connected Accounts connect/reconnect
  actions, and `AWAITING_REAUTH` run-banner reconnection; cover success,
  invalid or absent authorization URLs, and the external-broker fallback.
- [ ] Set `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on every
  response from both
  `/api/ai-crew-suite/connections/:providerInstanceId/oauth/start` and
  `/api/ai-crew-suite/connections/oauth/callback` to prevent browser history
  and `Referer` header leakage of OAuth callback `code` and `state` query
  parameters per
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md).
- [ ] For both
  `/api/ai-crew-suite/connections/:providerInstanceId/oauth/start` and
  `/api/ai-crew-suite/connections/oauth/callback`, permit
  `postConnectRedirectUri` only for (1) a single-slash relative path beginning
  with `/` and not `//` or `/\`, with no control characters; (2) an origin
  matching the configured Backstage `app.baseUrl`; (3) an explicit loopback CLI
  URL of the form `http://127.0.0.1:<port>/...` or
  `http://localhost:<port>/...` with a numeric port, only when
  `aiCrewSuite.tokenBroker.allowLoopbackPostConnectRedirect` is enabled;
  or (4) an exact `https://` origin in
  `aiCrewSuite.tokenBroker.allowedPostConnectOrigins`. Default
  `allowLoopbackPostConnectRedirect` to `true` in standard mode and `false`
  when `regulatedMode: true`; reject wildcard `*` entries in
  `allowedPostConnectOrigins` during startup.
- [ ] Persist short-lived, tenant/principal-bound, single-use PKCE consent state
  in `oauth_consents`. Generate a cryptographically random raw `state` only
  in callback URLs/ephemeral start-response memory, compute and persist its
  lowercase hexadecimal SHA-256 `state_hash`, and perform every callback lookup
  by `SHA-256(incomingState)` with an indexed tenant/principal-bound predicate.
  Do not insert, select for, or retain the raw state as an SQL value or a
  `oauth_consents` row. Store `code_verifier` only as ciphertext or in no
  durable plaintext form; decrypt it only after the atomic claim succeeds,
  return it only over the bounded broker exchange transport, and purge the
  ciphertext/verifier column immediately upon consumption or transaction
  completion.
- [ ] In `PostgresOAuthConsentFlowStore`, enforce a per-principal cap on active
  pending `oauth_consents` rows for ADR-027 to prevent database exhaustion
  denial of service: default to `10` pending consents per
  `(tenantId, principalId)`, allow operators to configure the limit with
  `aiCrewSuite.tokenBroker.maxPendingConsentsPerPrincipal`, and validate
  the startup value in `1..100` at `platform-backend` startup (rejecting values
  below `1` or above `100`). Before admission, prune expired pending consents
  and perform the pending-count check and insert atomically under the tenant
  transaction or with an equivalent PostgreSQL constraint/locking mechanism,
  so concurrent starts cannot exceed the cap. Fail closed with
  `429 Too Many Requests` when the `(tenantId, principalId)` cap is reached;
  never admit or retain an unbounded expired/pending set. Apply per-principal
  rate limiting to both
  `/api/ai-crew-suite/connections/:providerInstanceId/oauth/start` and
  `/api/ai-crew-suite/connections/oauth/callback`, keyed by
  `(tenantId, principalId)`, and make the routes fail closed with `429` under
  rate-limit or pending-cap exhaustion.
- [ ] Wire `/api/ai-crew-suite/connections/oauth/callback` to consume state
  atomically inside `inTenantTransaction(tenantId, ...)`, tolerate
  `SameSite=Strict` browser behavior, scrub `code` and `state` query
  parameters from all request logs, and forward bounded data to
  `OAuthCallbackExchangeClient`. Reject missing, malformed, tampered, expired,
  replayed, or mismatched state values through one secret-free callback
  result; do not expose row existence, status, tenant/principal, or consent
  metadata through the result or redirect. Bound no-match, wrong-status,
  expired, and replay paths to the same generic processing envelope and fixed
  minimum callback work as the valid-claim path (for example, one bounded
  dummy lookup/crypto operation and a common 400/409 response policy), and
  avoid token-dependent control-flow timing. Use constant SHA-256 input
  preprocessing for callbacks and do not log or redirect with any raw state.
- [ ] Conclude `/api/ai-crew-suite/connections/oauth/callback` with a `302` or
  `303` redirect to a clean, parameter-free UI route, or to a validated
  `postConnectRedirectUri` that does not forward `code` or `state`. Strip
  sensitive callback parameters immediately from the browser URL bar and never
  include them in the redirect `Location` URL.
- [ ] Harden `/api/ai-crew-suite/connections/oauth/callback` against OAuth
  Mix-Up attacks per
  [ADR-025](docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md)
  and
  [ADR-027](docs/adr/ADR-027-backstage-hosted-oauth-consent-and-callback-boundary.md):
  bind the callback to the server-side `oauth_consents` row claimed by
  `(tenantId, principalId, state_hash)` and read `providerInstanceId` exclusively
  from that claimed row's `providerInstanceId`; ignore or reject any
  `providerInstanceId` callback query parameter rather than trusting it.
  If the authorization server includes an RFC 9207 `iss` query parameter,
  validate it against the exact pinned `issuer` configured on that consent's
  `ProviderInstanceConfig`, or the exact origin of its `authorizationUrl`
  when no `issuer` is configured; fail closed with `400 Bad Request` on an
  issuer mismatch or malformed issuer value before
  `OAuthCallbackExchangeClient` is called.
- [ ] Consume `oauth_consents` single-use state with
  `UPDATE oauth_consents SET status = 'exchanging', consumed_at_utc = now()
  WHERE tenant_id = $1 AND principal_id = $2 AND state_hash = $3
  AND status = 'pending' AND expires_at_utc > now()
  RETURNING *` in the callback's tenant transaction. `UPDATE ... RETURNING`
  must be the atomic claim; a concurrent duplicate callback that loses the
  claim must return an explicit replay/already-consumed error (`409 Conflict`
  or a clean redirect if the original callback already completed) and must
  never attempt a second upstream authorization-code exchange. In the SQL
  application layer, pass only `SHA-256(incomingState)` as the indexed lookup
  parameter; do not pass or persist the raw incoming state. The claim update
  must clear/purge `code_verifier` (or decryptable ciphertext) in the same
  atomic callback transaction or complete consumption so it cannot remain
  available after callback consumption.
- [ ] Wire `POST /internal/v1/oauth/exchange-callback` to independently verify
  the claimed consent, exchange the code with broker-only secrets, enforce
  granted scopes and `ACCOUNT_MATCH_ON_RECONNECT`, then upsert in place with a
  `generation` increment and non-secret response. Never perform an upstream
  code exchange unless the atomic consent claim succeeded.
- [ ] Reject `/internal/v1/oauth/exchange-callback` with a structured, secret-free
  denial if a claimed `standing: 'user'` connection has a missing or blank
  `providerAccountId` (including whitespace-only values). Trim before
  validation and identity-key construction; return a stable machine-readable
  error such as `provider_account_id_required` with HTTP `400 Bad Request`, and
  perform no upstream authorization-code exchange, credential write,
  connection upsert, or `ACCOUNT_MATCH_ON_RECONNECT` fallback. This fail-closed
  check is mandatory for `REQ-417`, `ADR-025`, and `ADR-027`.
- [ ] Add unit and SQL constraint tests for blank account identities and
  `ACCOUNT_MATCH_ON_RECONNECT`: unit tests must cover missing, whitespace-only,
  and valid-but-untrimmed `providerAccountId` inputs and prove that only the
  trimmed non-empty value is accepted; SQL tests must prove a user connection
  with `NULL` or `btrim(...)= ''` is rejected by the `connections` `CHECK`
  constraint, service connections use canonical `NULL`, and reconnect attempts
  with mismatched, missing, or blank upstream account identities cannot bypass
  `ACCOUNT_MATCH_ON_RECONNECT` or reuse/create a cross-account connection.
- [ ] Add a negative SQL/RLS integration test under the `token_broker` role:
  seed a pending `oauth_consents` row belonging to Tenant B, execute
  `POST /internal/v1/oauth/exchange-callback` as Tenant A for that consent
  identifier, and prove that Tenant A cannot read or exchange Tenant B's
  pending row. The test must verify both RLS invisibility and a fail-closed
  callback result: no authorization-code exchange, no credential/connection
  upsert, and no non-secret response that reveals or accepts Tenant B consent
  metadata.
- [ ] Add unit and SQL integration tests for OAuth state storage and callback
  validation: the unit tests must prove that raw state values are never
  inserted or queried, that only `SHA-256(incomingState)` is used as the
  indexed lookup parameter, that mismatched, malformed, replayed, and expired
  state values share the same secret-free fail-closed outcome, and that timing
  measurements do not reveal whether a digest matched or reveal tenant/status
  differences beyond an agreed jitter bound. The SQL integration tests must
  seed `oauth_consents` rows with `state_hash` only, assert that representative
  raw state strings do not occur in any persisted `oauth_consents` column or
  text result, verify Tenant A cannot read or claim a Tenant B hash, and prove
  that tampered/mismatched state attempts produce no row update, authorization
  code exchange, credential/connection upsert, or state-dependent error
  disclosure. Use repeated, percentile-bounded timing assertions for a stable
  callback processing envelope rather than a brittle single-run threshold.
- [ ] Add startup configuration validation tests for
  `aiCrewSuite.tokenBroker.maxPendingConsentsPerPrincipal`, including the
  default `10`, accepted values within `1..100`, and rejection of values
  `< 1` or `> 100`; verify that `platform-backend` startup cannot enter
  service with an invalid pending-consent cap.
- [ ] Add `PostgresOAuthConsentFlowStore` and route tests proving that an
  `(N + 1)`th concurrent pending consent for the same
  `(tenantId, principalId)` is rejected with `429`, where `N` is the configured
  cap, and that expired pending consents are pruned before admission so a
  principal may create a replacement consent once expired rows are removed.
  Cover both OAuth routes and concurrent route/store calls without allowing
  the pending count to exceed `N`.
- [ ] Add replay, expiry, CSRF, connector-change, scope, account-substitution,
  reconnect, and log-scrubbing tests.
- [ ] Add route tests for both OAuth routes that assert
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, and (for callback
  redirects) absence of `code` and `state` in the redirect `Location` URL.
- [ ] Add negative callback route tests that prove cross-provider code replay
  is rejected: replay a `github-cloud` authorization code in a consent callback
  for `github-enterprise-prod` (and vice versa) and verify the callback fails
  before `OAuthCallbackExchangeClient` is called. Also add negative route tests
  for mismatched RFC 9207 `iss` callback parameters (including mismatches
  against both a pinned `issuer` and an `authorizationUrl` origin) and prove
  they return `400 Bad Request` before `OAuthCallbackExchangeClient` is called.
- [ ] Add concurrent duplicate-callback integration tests that submit the same
  OAuth callback state twice (and include a prefetch/double-click race) and
  prove that only one authorization-code exchange is attempted, a concurrent
  replay receives `409 Conflict` or a clean already-completed redirect, and
  no duplicate credential or connection is created.

#### Phase 6: Verify external-broker compatibility

- [ ] Build the fake external-broker conformance harness and prove
  `external-broker` mode omits `apps/token-broker`, its custody migrations,
  local KMS provider, `KeyProtectionProvider` initialization, and
  `PostgresCredentialStore`.
- [ ] Run the client conformance suite through the same public seam against
  built-in and external implementations.
- [ ] Verify standard OIDC/RFC 8693 token exchange, Vault/OpenBao KV v2 and
  dynamic secrets, and AWS/GCP/Azure Cloud Secret Managers.
- [ ] Verify operator-owned external IdP/portal consent either redirects/returns
  its consent URL or fails explicitly with
  `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`.
- [ ] Keep vendor SDK dependencies out of core client/runtime packages and
  register them through the documented extension seams.

#### Phase 7: Remove legacy surfaces and document

- [ ] Delete `capability-adapter/src/broker/` after consumers migrate.
- [ ] Delete `packages/storage-postgres/src/broker.ts` and its `./broker`
  package export.
- [ ] Remove compatibility exports and stale class-instantiation-only tests.
- [ ] Update or create the package READMEs
  `packages/token-broker-client/README.md`,
  `packages/token-broker-runtime/README.md`, and
  `apps/token-broker/README.md`, plus the implementation and compliance
  documentation, to distinguish the implemented client/runtime/provider/custody
  boundaries.
- [ ] Add a **KEK Rotation / Rewrap & Disaster Recovery Runbook** to
  `apps/token-broker/README.md` that documents the break-glass KEK-rotation
  procedure as a recovery control aligned with HIPAA
  `164.308(a)(7)` and SOC-2 `A1.2`. The runbook must require operators to:
  - verify the new KEK is active and the provider reports the old and new key
    versions as healthy;
  - call `POST /internal/v1/admin/credentials/rewrap` until
    `remainingDeprecatedCount === 0` and record the secret-free response,
    including `rewrappedCount`, `remainingDeprecatedCount`, and
    `safeKeyDeletionAfterUtc`;
  - confirm there are no remaining deprecated payload references before
    scheduling old-KEK or key-version destruction;
  - verify that KMS/Vault key-version retention and scheduled-deletion windows
    are strictly greater than or equal to the PostgreSQL PITR backup retention
    window (for example, `>= 35` days);
  - prohibit old-KEK deletion before
    `safeKeyDeletionAfterUtc` and require a tested PITR restore drill that
    proves credential custody and rewrap recovery remain operable; and
  - document rollback, key-provider outage, and partial-rewrap recovery:
    stop scheduling destruction, keep the old key active and restorable,
    rerun the idempotent rewrap operation, and escalate fail-closed startup
    health probe findings rather than overriding them.
- [ ] Frame the platform strictly as **"Designed-For Regulated Deployments
  (SOC-2, HIPAA, FINRA)"** in every package README and compliance document
  named above, consistent with [ADR-008](docs/adr/ADR-008-shared-redaction-engine-and-compliance-posture.md).
  Never describe the self-hosted software itself as SOC-2, HIPAA, or FINRA
  certified. Such certification is a property of the complete deployed
  environment, including hosting, KMS/HSM, governance, BAAs/DPAs, procedures,
  and evidence collection.
- [ ] Include a **Shared Responsibility Matrix** in the package and compliance
  documentation. Map the following platform-enforced controls to the
  corresponding operator-owned infrastructure controls:

  | Platform-enforced control | Operator-owned infrastructure responsibility |
  | :--- | :--- |
  | Tenant RLS isolates broker and control-plane records by tenant. | Operate the PostgreSQL roles, RLS context, database network, backup, and administrative access controls. |
  | AEAD envelope encryption protects credential payloads with a DEK and KEK. | Provide FIPS HSM-backed KMS keys, approved KMS/HSM high availability, key administration, and key-usage separation. |
  | `regulatedMode` rejects the `local-node` KEK in regulated deployments. | Provision and operate an approved external FIPS HSM/KMS KEK provider; retain PITR-compatible KEK and key-version coverage for disaster recovery. |
  | `SecretEnvelope` isolation uses `kind: 'http'` and keeps raw secrets outside other driver kinds and workflow/telemetry state. | Operate mTLS/SPIFFE workload identity, destination/network policy, and container or host isolation. |
  | `RedactionEngine` scrubs secret, PII/PHI, and topology evidence at broker and system boundaries. | Set and maintain approved redaction policy, classify destinations, monitor blocked exports, and retain evidence. |
  | `principalRefHash` audit attribution avoids raw principal PII in broker lifecycle events. | Operate external WORM/SIEM retention, immutable audit transport, retention schedules, and review procedures. |
  | `allowedScopes` ceilings cap provider authorization and exchange scopes. | Configure approved provider instances and ceilings, review scope changes, and enforce application-owner approval. |
  | `POST /internal/v1/admin/principals/:principalId/offboard` performs break-glass principal erasure and offboarding. | Operate authenticated operator/IAM controls, ticketing and dual authorization, vendor revocation dependencies, and data-removal verification. |
  | Broker custody and audit boundaries reduce credential and PII propagation. | Execute vendor BAAs/DPAs, configure vendor retention and deletion, and verify vendor security attestations. |

  The matrix is not a claim that the platform is certified. It documents which
  guarantees the platform enforces and which controls remain the deploying
  operator's responsibility.
- [ ] Run focused package tests, repository typecheck, lint,
  dependency-cruiser, route integration tests, and `git diff --check`.

#### Phase 8: Implement Tier 1 external-broker client adapters

- [ ] Implement the five v1 `external-broker` client adapters under
  `packages/token-broker-client/src/external/`, used when
  `aiCrewSuite.tokenBroker.mode: 'external-broker'` and `apps/token-broker`
  is omitted:
  - `oidc-rfc8693-client.ts` (`oidc-rfc8693`) for standard OAuth 2.0 / RFC
    8693 Token Exchange and Client Credentials covering Keycloak,
    Microsoft Entra ID, Okta, Ping Identity, and Authentik;
  - `vault-kv-resolver.ts` (`vault-kv`) for HashiCorp Vault and OpenBao KV v2
    and dynamic secrets;
  - `aws-secrets-manager-resolver.ts` (`aws-secrets-manager`) for AWS Secrets
    Manager resolution via AWS workload identity;
  - `gcp-secret-manager-resolver.ts` (`gcp-secret-manager`) for Google Cloud
    Secret Manager resolution via GCP workload identity;
  - `azure-key-vault-secrets-resolver.ts` (`azure-keyvault-secrets`) for Azure
    Key Vault Secrets resolution via Azure Managed Identity.
- [ ] Keep cloud vendor SDKs as optional peer dependencies on
  `@ai-crew-suite/token-broker-client`; use lightweight `fetch` for
  OIDC/RFC 8693 and Vault/OpenBao REST adapters.
- [ ] Wire `aiCrewSuite.tokenBroker.externalProvider` selection in
  `platform-backend` and `execution-worker`, while allowing operator overrides
  through `tokenBrokerClientExtensionPoint` and
  `createExecutionWorker({ tokenBroker })`.
- [ ] Run the Phase 6 client conformance suite and provider-specific unit/mock
  tests against all five external client adapters.
- [ ] Update `packages/token-broker-client/README.md` with supported modes,
  provider IDs, configuration, workload identity assumptions, and extension
  seam examples.

## 5. Highest-Priority Refactoring and Security Findings

1. **The token-exchange path is dead in production.** No caller uses the HTTP client and the local app's adapter always fails.
2. **Legacy GitHub/Atlassian classes do not implement the engine's actual operation.** They exchange secrets in separate, uncalled methods and deny the method the engine invokes. ADR-025 removes these classes and routes both targets through `OAuth2BrokerProvider(providerType: 'oauth2')`.
3. **No code decrypts or refreshes a persisted credential.** Storage and crypto primitives exist, but orchestration is absent.
4. **The refresh lease does not currently prevent work while a lease is held.**
5. **The client cannot reconstruct a usable `SecretEnvelope` from broker JSON.** Resolve the transport model before extraction.
6. **`PostgresCredentialStore.rewrapSecret` is incompatible with the local provider's required AAD.**
7. **OAuth authorize/callback and encrypted connection creation are absent.** Consent and re-auth verification data stores exist without their ingress
   path.
8. **External-broker mode is documentation / type-only.**
9. **Provider code, engine code, key custody, client RPC, and capability execution share one package.** The current subpath is a convention but not a strong trust-domain package.
10. **Scope enforcement and provider errors need hardening.** GitHub ignores its verification result, Atlassian does not enforce required scopes, and revocation / upstream failures are under-specified.
11. **The in-memory OAuth pin store should not become a production fallback without full principal comparison and durable replay protection.**
12. **Static bearer credentials and a redacted 500 are safer than leaking secrets, but production workload identity and audit should use mTLS or short-lived service JWTs as specified by `ADR-021`.**

## 6. Final Recommendation

Proceed with both hypotheses, but do not perform a mechanical “move all OAuth helpers into a client package” refactor. Split by **secret custody**:

- client-safe authorize / protocol / state-reference logic belongs in a new `token-broker-client`;
- broker-only lifecycle execution and `TokenBrokerEngine` belong in
  `token-broker-runtime`;
- the single configurable `OAuth2BrokerProvider` belongs in
  `@ai-crew-suite/token-broker-providers/src/oauth2/`; `github/` and
  `atlassian/` belong as declarative dialect preset modules plus dedicated
  conformance suites, not as separate protocol provider classes;
- custody-specific PostgreSQL storage and migrations belong directly in
  `apps/token-broker`, which composes runtime/providers through
  `createTokenBrokerApp({ store, keyProvider, providers, instanceRegistry,
  custodyMode, auditSink })`; the runtime factory is framework-agnostic and
  imports neither Express nor PostgreSQL, while the app owns HTTP transport,
  workload/admin authentication, and database wiring;
- external broker mode uses the same client contracts and replaces the remote implementation;
- `platform-backend` owns authenticated consent UI / routes but never owns provider grants;
- `execution-worker` owns neither OAuth secrets nor persistence and acquires only the short-lived, destination-bound capability needed for an attempt;
- GitHub and Atlassian are declarative preset modules behind one uniform
  `OAuth2BrokerProvider`; GitHub uses `'json-basic-auth'`, Atlassian uses
  `'rotating-refresh-discovery'`, and public authorization construction remains
  in `OAuth2AuthorizationBuilder` on the client side.

This preserves the ADR custody model and the useful current run / consent verification path while correcting the current package-boundary and implementation gaps.
