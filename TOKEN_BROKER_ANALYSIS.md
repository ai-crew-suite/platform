# Token Broker Architecture Analysis

## SQL Migrations

- Your `migrate(pool, migrationsDir)` function in `packages/storage-postgres/src/migrate.ts` **already accepts a custom directory path** (`migrationsDir`).
- You can move `005_broker_custody.sql` (the `credential_payloads` table) and `008_broker_runtime_grants.sql` into `apps/token-broker/migrations/` and run `migrate(pool, brokerMigrationsDir)` only when provisioning or starting `apps/token-broker`—with zero changes to the migration runner itself.

**How to Split the SQL Migrations Cleanly**

1. **Keep `app_runtime` core table grants in `packages/storage-postgres/migrations/`:**
   - Notice that `005_broker_custody.sql` currently bundles `GRANT SELECT, INSERT, UPDATE ON public.runs, public.sessions, ... TO app_runtime` alongside the broker tables. Keep those core `app_runtime` grants in `packages/storage-postgres/migrations/`.
2. **Move broker-only tables (`connections`, `credential_payloads`, `connector_generation_fences`) and `token_broker` grants into `apps/token-broker/migrations/`:**
   - Notice that **`app_runtime` has zero `SELECT`, `INSERT`, or `UPDATE` grants on `connections`, `credential_payloads`, or `connector_generation_fences`**—only `token_broker` touches them! (`platform-backend` uses `oauth_consents` in core migrations for OAuth callback pinning, while `connections` + `credential_payloads` + `connector_generation_fences` belong 100% to `apps/token-broker`).
   - Moving those three tables and the `GRANT ... TO token_broker` statements into `apps/token-broker/migrations/` means deployments using an external KMS/broker never create unused custody tables or grants, while deployments running `apps/token-broker` run `migrate(pool, brokerMigrationsDir)` at startup/provisioning.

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
- GitHub and Atlassian OAuth exchange classes exist only in `capability-adapter` tests. Their `exchange()` methods always deny, while their secret-bearing `exchangeCode`, `refreshToken`, and `revoke` methods are not wired into a route, engine, composition root, or persistence flow.
- `external-broker` is present as a type and architectural mode, but there is no implementation, configuration discriminator, external-broker adapter, or conformance suite.
- The repository contains no OAuth authorization-URL builder or Backstage-hosted OAuth authorize/callback flow. The durable consent store and re-auth verification end of the flow exist, but the flow's creation and completion paths do not.

**Recommendation:** adopt both hypotheses, with one important security qualification. A client package should own broker RPC clients and safe, non-secret OAuth front-door helpers. It must not contain client-secret-bearing code exchange, refresh-token handling, upstream revocation, secret decryption, or database custody code. Those responsibilities should move behind a broker-only runtime / provider layer and be composed only by the isolated broker. The GitHub and Atlassian adapters should be split into per-provider directories, with separate public authorize helpers and broker-only exchange adapters.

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

- There is no adapter registry. The engine receives one adapter and never verifies `exchangeAdapter.providerId` against the intent's provider instance.
- The GitHub and Atlassian adapters implement this `exchange()` method by always denying with `standing_not_permitted`.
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

- `OAuthAdapterOptions.clientSecret` is retained as an adapter field, so constructing these classes in the Backstage or worker process would move the secret outside the intended custody workload.
- `exchange()` on both classes always denies. `TokenBrokerEngine` calls only this method, not any of the OAuth lifecycle methods.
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
  proves only that GitHub and Atlassian classes can be constructed and have expected provider IDs. It is not evidence of runtime wiring.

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
       -> GitHub/Atlassian: always denies if instantiated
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
- GitHub/Atlassian `exchangeCode`, `refreshToken`, or `revoke`.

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
- constructing Atlassian's public authorization endpoint;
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
- constructing Basic-auth GitHub app credentials;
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

Keeping them in `adapters.ts` obscures these differences, makes test coverage provider-agnostic, and places OAuth grant handling beside a local pin store.

### 3.2 Recommended contract shape

Avoid one interface that mixes public browser flow helpers and secret-bearing custody operations. Use two explicit interfaces.

```ts
interface OAuthAuthorizationProvider {
  readonly providerId: string;
  buildAuthorizationUrl(input: OAuthAuthorizationRequest): URL;
  parseCallback(input: OAuthCallbackRequest): OAuthCallback;
  validateRequestedScopes(scopes: readonly string[]): void;
}

interface BrokerCredentialProvider {
  readonly providerId: string;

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

The existing `CredentialExchangeAdapter` should either:

- be replaced with `BrokerCredentialProvider`, or
- become a broker-only interface with the methods above.

Do not keep an `exchange()` implementation whose only purpose is TypeScript compatibility while the real OAuth methods remain outside the interface. That is the primary reason the current GitHub / Atlassian classes are “implemented” but not usable by `TokenBrokerEngine`.

### 3.3 Provider registry

Use a keyed registry rather than a switch:

```ts
const providers = new ProviderRegistry<BrokerCredentialProvider>()
  .register(new GitHubBrokerProvider(config.github))
  .register(new AtlassianBrokerProvider(config.atlassian));
```

The engine should:

1. extract the provider instance mapping from a trusted deployment catalog;
2. resolve an adapter by that mapping;
3. assert adapter `providerId`/instance identity;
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
    protocol.ts
    oauth/
      authorization.ts
      github.ts
      atlassian.ts
    __tests__/
      http-token-broker-client.test.ts
      connection-lookup-client.test.ts
      reauth-client.test.ts
      oauth/
        github.test.ts
        atlassian.test.ts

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
    __tests__/
      engine.test.ts
      provider-registry.test.ts
      refresh-coordinator.test.ts
      key-protection/
        local-node-crypto-key-provider.test.ts

packages/token-broker-provider-github/
  src/
    index.ts
    authorization.ts
    broker-provider.ts
    endpoints.ts
    __tests__/
      authorization.test.ts
      broker-provider.test.ts

packages/token-broker-provider-atlassian/
  src/
    index.ts
    authorization.ts
    broker-provider.ts
    endpoints.ts
    __tests__/
      authorization.test.ts
      broker-provider.test.ts
```

A single `token-broker-providers` package with `github/` and `atlassian/` subdirectories is also acceptable, but separate packages provide a stronger dependency and deployment boundary. The important rule is that browser / client authorization code cannot import the broker provider module accidentally.

### 3.5 Dedicated provider test suites

Per provider, cover:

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
  |     used by platform-backend and execution-worker
  |
  +-- token-broker-runtime
  |     used only by token-broker and provider packages
  |
  +-- token-broker-provider-github
  |     used only by token-broker composition
  |
  +-- token-broker-provider-atlassian
        used only by token-broker composition

storage-postgres
  /broker export -> token-broker-runtime/app only

platform-backend -> token-broker-client
execution-worker  -> token-broker-client
apps/token-broker -> runtime + broker-only providers + storage/broker
```

`capability-adapter` should return to capability registry, gateway, policy, egress, and safe driver concerns. It may depend on a `TokenBroker` port from `workflow-core`, but a normal capability package should not export custody or OAuth grant implementation.

### 4.2 Exact moves

| Current path | Target path/action |
| :--- | :--- |
| `packages/capability-adapter/src/broker-client.ts` | Move to `packages/token-broker-client/src/http-token-broker-client.ts`; keep a temporary deprecated re-export in `capability-adapter` only during migration. |
| `plugins/platform-backend/src/auth/connection-bindings.ts` HTTP client portion | Move `createTokenBrokerConnectionLookup` and wire validators to `packages/token-broker-client/src/connection-lookup-client.ts`. Keep `ConnectionLookupPort` binding logic in `plugins/.../connection-bindings.ts` or move the provider-neutral domain interface to `workflow-core`. |
| `packages/temporal-adapter/src/activities/reauth-activity.ts` broker transport portion | Extract broker call into `packages/token-broker-client/src/reauth-client.ts`; retain the Temporal activity as orchestration that also calls Backstage authorization. |
| `packages/capability-adapter/src/broker/index.ts` engine | Move engine into `packages/token-broker-runtime/src/engine.ts`; leave the deterministic fake only in runtime test support. |
| `packages/capability-adapter/src/broker/index.ts` exports | Remove runtime/provider exports from `capability-adapter`. |
| `packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts` | Move to `packages/token-broker-runtime/src/key-protection/local-node-crypto-key-provider.ts`. |
| `packages/capability-adapter/src/broker/adapters.ts` common types/pin logic | Split shared grant/flow contracts into broker runtime or `workflow-core` only where portable. Delete `OAuthRevisionPinStore` as a production option or harden it and confine it to tests/local-only composition. |
| `packages/capability-adapter/src/broker/adapters.ts` GitHub class | Move secret-bearing methods to `packages/token-broker-provider-github/src/broker-provider.ts`; move only public URL/scopes helpers to client OAuth files. |
| `packages/capability-adapter/src/broker/adapters.ts` Atlassian class | Move likewise to an Atlassian package. |
| `packages/capability-adapter/src/broker/__tests__/oauth-adapters.test.ts` | Split into GitHub and Atlassian provider suites plus a runtime flow-pin suite. |
| `apps/token-broker/src/main.ts` | Keep as HTTP server composition, but split into `http/app.ts`, `routes/*.ts`, `auth/workload.ts`, and `composition.ts` if route growth continues. Do not move provider secret code into the generic route layer. |
| `apps/token-broker/src/start.ts` | Rename/decompose to `local-start.ts` after production composition supports selected custody/provider adapters. Local start should remain explicitly development-only. |
| `packages/storage-postgres/src/broker.ts` | Keep at broker-only subpath. If the package is consolidated, preserve equivalent `./broker` access restriction and role checks. |
| `PostgresOAuthConsentFlowStore` in `src/w04.ts` | Keep in application persistence or move to a dedicated consent store file. Broker gets read-only methods or a separate read projection. |

### 4.3 Interface decisions that precede code moves

These must be resolved before moving code, otherwise the client package will inherit the current broken contract:

1. **Wire-level grant semantics:** choose an opaque lease reference plus a broker-aware egress consumer, or a raw short-lived token delivered only over authenticated mTLS. Do not return the current redacted `SecretEnvelope` JSON and call it a usable lease. See Resolved Decision for §4.3 #1 below and ADR-024.
2. **Runtime adapter contract:** replace the always-denying `exchange()` stubs with provider methods invoked by the engine or a unified method that accepts custody/refresh context. See Resolved Decision for §4.3 #2 below.
3. **Provider-instance registry:** define trusted mapping from destination provider instance to registered provider adapter. Provider IDs alone do not identify every configured instance.
4. **Callback owner:** choose broker-issued opaque flow handles or a control-plane state/PKCE persistence design. Do not put refresh tokens or long-lived verifier material in normal app-runtime state.
5. **Custody mode:** make one mode explicit at boot and disallow incompatible combinations and dependencies.
6. **Egress integration:** define where `SecretEnvelope` is unwrapped and prove it cannot reach Temporal or LLM context.

### Resolved Decision for §4.3 #1: Short-Lived Raw Access Token Wire Grant (`ADR-024`)

`POST /internal/v1/tokens/exchange` returns a short-lived, scope-bound raw access token over authenticated internal transport (mTLS or signed workload auth—never a refresh token or `clientSecret`), and `@ai-crew-suite/token-broker-client` rehydrates a real in-memory `SecretEnvelope` instance (with non-enumerable secret storage and `[REDACTED:SECRET_ENVELOPE]` `toJSON()`, `toString()`, and `util.inspect.custom` hooks) alongside `expiresAt: new Date(dto.expiresAtIso)`.

During refactoring and implementation, enforce these mandatory security guardrails:

1. **HTTP Capability Drivers Only (`capability-adapter`):** `SecretEnvelope` leases may **only** be passed to trusted in-process HTTP capability drivers (`kind: 'http'`). Reject any capability registration or dispatch that attempts to pass a `SecretEnvelope` lease to a `kind: 'subprocess'` capability, and never serialize `SecretEnvelope` values into subprocess environment variables, CLI arguments, or `stdin`.
2. **Subprocess Process/Memory Isolation:** Configure `kind: 'subprocess'` execution to run under a separate unprivileged UID or sandboxed container/runner (with `PR_SET_DUMPABLE=0` and `CAP_SYS_PTRACE` dropped on the worker container) so a child process cannot inspect parent `execution-worker` V8 heap memory via `/proc/<pid>/mem`.
3. **Single Thin `fetch` Unwrap & Mandatory Error Redaction:** Restrict `SecretEnvelope` unwrapping exclusively to our own thin HTTP `fetch` wrapper—which must verify `new URL(requestUrl).origin === lease.destinationOrigin` immediately before attaching the `Authorization` header—and wrap **all** HTTP driver errors through `RedactionEngine` (`STRICT_REDACT`) before logging, throwing to Temporal, or returning results.

### Resolved Decision for §4.3 #2: Explicit OAuth Lifecycle Methods on `BrokerCredentialProvider`

Replace the legacy `CredentialExchangeAdapter` interface—and delete the always-denying `exchange()` stubs on the GitHub and Atlassian adapters—with an explicit, stateless **`BrokerCredentialProvider`** contract (`exchangeAuthorizationCode`, `refreshCredential`, `revokeGrant`, and optional `resolveServiceCredential`) invoked directly by `TokenBrokerEngine`:

1. **Centralized Custody & Crypto in `TokenBrokerEngine` (`token-broker-runtime`):** `TokenBrokerEngine` owns all persistence, refresh-lease coordination, and envelope cryptography. During credential acquisition, the engine reads the encrypted record from `CredentialStore`, unwraps the DEK via `KeyProtectionProvider` (constructing the complete AAD context from connection metadata), passes the plaintext refresh token into `provider.refreshCredential(...)`, re-encrypts and persists any rotated refresh token via `compareAndSwapSecret` (incrementing `generation`), and returns a short-lived `SecretEnvelope` lease (`ADR-024`).
2. **Stateless HTTP Providers (`token-broker-providers`):** `GitHubBrokerProvider` and `AtlassianBrokerProvider` remain pure, stateless OAuth HTTP adapters with zero database or KMS/DEK dependencies. Every provider enforces requested-vs.-granted scopes, binds `AbortSignal` timeouts on upstream `fetch()` calls, and strips secrets from all error paths.

### Resolved Decision for §4.3 #3: Protocol-Generic `ProviderInstanceRegistry`, v1 Enterprise Roster, and Service Seeding (`ADR-025`, `ADR-026`, `RFC-401`)

This section consolidates all architectural decisions governing provider routing, enterprise vault/IdP extensibility, and service-credential seeding for the Token Broker refactor:

1. **Two-Layer `ProviderInstanceRegistry` (`providerInstanceId` vs. `providerType` — `ADR-025`):**
   - Separate operator-configured deployment instances (`providerInstanceId`, e.g., `'github-cloud'`, `'github-enterprise-prod'`, `'atlassian-eng'`) from protocol-level adapters (`providerType: 'oauth2' | 'client-credentials' | 'custom'`).
   - At startup, `apps/token-broker` loads and freezes a validated `ProviderInstanceConfig` catalog pinning `providerInstanceId`, `providerType`, HTTPS `authorizationUrl` / `tokenUrl` / `revocationUrl` endpoints, `allowedApiOrigins`, `clientId`, broker-only `clientSecret`, and declarative `OAuth2DialectConfig`.
   - Callers, workflow inputs, and external capability drivers can **never** supply or override OAuth endpoint URLs at runtime. `TokenBrokerEngine` validates `intent.providerInstanceId` and `intent.destinationOrigin` against the frozen catalog and fails closed on unknown, disabled, or origin-mismatched instances.
2. **Protocol-Generic OAuth 2.0 Dialects (`OAuth2DialectConfig` — `ADR-025`):**
   - Eliminate all vendor-specific `providerType` unions (`'github' | 'atlassian'`) in core packages.
   - Implement a single configurable `OAuth2BrokerProvider` (in `token-broker-providers`) and matching client-side `OAuth2AuthorizationBuilder` (in `token-broker-client`) supporting named `oauth2Dialect` presets plus explicit override fields:
     - `'rfc6749-standard'` *(default)*: Form-encoded body client auth (`tokenAuthMethod: 'body'`), space-delimited scopes, top-level `access_token` / `refresh_token`, and RFC 7009 revocation.
     - `'json-basic-auth'`: Sends `Accept: application/json` on token exchange and HTTP Basic auth (`tokenAuthMethod: 'basic'`, `revocationAuthMethod: 'basic'`); supports comma-delimited scopes (`scopeDelimiter: ','`).
     - `'rotating-refresh-discovery'`: Standard token exchange with mandatory single-use refresh-token rotation + post-exchange `accountDiscovery` lookup (`path`, `idPath`, `matchUrlField`) to resolve canonical tenant/cloud account IDs.
     - `'nested-user-token'`: Dot-path extraction (`tokenPaths: { accessToken, refreshToken, expiresIn, scope }`) for providers that nest user tokens inside wrapper objects (e.g., `authed_user.access_token`).
     - Explicit overrides (`tokenAuthMethod`, `revocationAuthMethod`, `acceptJson`, `scopeDelimiter`, `pkce`, `tokenPaths`, `accountDiscovery`) allow drivers to compose hybrid behaviors declaratively without broker code changes.
3. **Three-Layer Separation & Non-OAuth2 Escape Hatch (`ADR-025`, `RFC-401`):**
   - Maintain strict isolation between **(1) Capability Drivers** (standalone `@ai-crew-suite/driver-*` npm packages running in `execution-worker` via `createExecutionWorker()`, holding zero secrets), **(2) OAuth 2.0 Protocol Dialects** (stateless HTTP adapters in `token-broker-providers`), and **(3) Custody/KMS Providers** (`KeyProtectionProvider` / `CredentialStore` in `token-broker-runtime` or `external-broker`). Downstream SaaS connectors (GitHub, Atlassian, Slack, etc.) are OAuth2 protocol targets, never KMS/vault providers.
   - For non-OAuth2 protocols, capability driver manifests declare `authProtocol: 'custom'` and a `dialectId` string, while operators register a matching `BrokerCredentialProvider` inside `apps/token-broker`'s `ProviderRegistry` (or use `external-broker` mode).
4. **Optional `apps/token-broker` & Conditional Custody Migrations (`ADR-026`):**
   - `apps/token-broker` is an optional convenience workload for local development and single-instance custody—never a mandatory deployment dependency.
   - Move broker-only DDL (`credential_payloads`, `connector_generation_fences`, `credential_refresh_lease`, and `token_broker` database role grants) out of `packages/storage-postgres/migrations/` into `apps/token-broker/migrations/`. Apply them only when `kms-envelope-custody` is configured; omit both `apps/token-broker` and its custody migrations in `external-broker` mode.
5. **Tier 1 v1 Enterprise Roster & Open Extension Seams (`ADR-026`):**
   - Focus v1 built-in support on four standards/primitives: **(1) Standard OIDC / RFC 8693 Token Exchange** (covering Keycloak, Microsoft Entra ID, Okta, Ping Identity, Authentik in `external-broker` mode), **(2) HashiCorp Vault & OpenBao** (one HTTP adapter for KV v2 / Dynamic Secrets and Transit KMS), **(3) Cloud KMS & Secret Managers** (AWS KMS / Secrets Manager, GCP Cloud KMS / Secret Manager, Azure Key Vault), and **(4) Built-In Dev Custody** (`LocalNodeCryptoKeyProvider` + `OAuth2BrokerProvider`).
   - Defer Tier 2 vaults (`CyberArk Conjur`, `Delinea`, `Infisical`, `Akeyless`, `1Password Connect`, `Doppler`) to post-v1. Support **SPIFFE / SPIRE** via standard mTLS / JWT-SVID transport authentication without a SPIFFE SDK dependency.
   - Expose open extension points so external teams can add custom vaults/brokers via separate npm packages without core PRs: `TokenBroker` / `ExternalSecretResolver` in `token-broker-client` (accepted by `createExecutionWorker({ tokenBroker })` and `tokenBrokerClientExtensionPoint` on `plugins/platform-backend`), plus `KeyProtectionProvider` and `createTokenBrokerApp({ keyProvider, ... })` in `token-broker-runtime`. Do **not** build a Backstage Admin UI for Vault paths or cloud secret ARNs.
6. **Service-Credential Seeding & Live Rotation (`standing: 'service'` — `ADR-026`):**
   - Implement a shared `upsertServiceCredential()` path in `apps/token-broker` (validating `standing === 'service'`, wrapping a fresh DEK via `KeyProtectionProvider`, atomically updating `connections` and `credential_payloads` via `compareAndSwapSecret`, and recording an audit event) backing two broker-local mechanisms:
     1. **Declarative Startup Seed File (`TOKEN_BROKER_SEED_FILE`):** Reads `secretFile` or `envVar` references on boot (never plaintext tokens in JSON/YAML).
     2. **Break-Glass Broker Admin API (`POST /internal/v1/admin/credentials/service`):** Authenticated with break-glass admin auth (`mTLS` or `TOKEN_BROKER_ADMIN_TOKEN`) for live runtime rotation without restarting the broker, strictly rejecting `principal_kind = 'user'` payloads.
   - *(Deferred to post-v1 in `RELEASE-SCOPE.md`: `@ai-crew-suite/cli` `broker set-service-token --instance <id> --token-file <path>`.)*
7. **Out-of-Scope Boundary — Temporal `PayloadCodec` (`REQ-210` / `W02-03`):**
   - Keep Temporal workflow/activity payload encryption (`DataConverter` combining a KMS-backed `PayloadCodec` with `DefaultFailureConverter({ encodeCommonAttributes: true })`) strictly inside `@ai-crew-suite/temporal-adapter`. Never overload `apps/token-broker` to act as a Temporal Codec Server or hold Temporal history keys.

### Resolved Decision for §4.3 #4: Backstage-Hosted OAuth Consent Front Door & Broker Callback Exchange (`ADR-027`)

Adopt the **4-Step Backstage-Hosted Front Door** (`Option A`) when running `apps/token-broker` (`kms-envelope-custody` mode), paired with **External IdP / Broker Consent** (`Option C`) in `external-broker` mode, keeping `apps/token-broker` strictly off public/corporate browser ingress:

1. **Start (`GET /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` in `platform-backend`):**
   - Authenticates caller `(tenantId, principalId)`, generates a cryptographically random single-use `state` nonce and PKCE `code_verifier` / `code_challenge`, persists a short-lived pending `oauth_consents` row via `PostgresOAuthConsentFlowStore` (binding `tenantId`, `principalId`, `providerInstanceId`, `requestedScopes`, `connectorRevision`, `expiresAt`, and optional validated `postConnectRedirectUri`), and returns the pinned HTTPS `authorizationUrl` (built by `OAuth2AuthorizationBuilder` in `token-broker-client`) as JSON so future CLI and ChatOps flows can reuse the same endpoint.
2. **Callback (`GET /api/ai-crew-suite/connections/oauth/callback` in `platform-backend`):**
   - Atomically consumes the single-use `state` nonce in `oauth_consents`, verifies expiration and `(tenantId, principalId)` binding (asserting session cookie match when present while remaining resilient to `SameSite=Strict` cross-site redirect cookie drops), scrubs `code` and `state` query parameters from all HTTP logs (`ADR-008`), and forwards `{ tenantId, principalId, providerInstanceId, consentId, authorizationCode, codeVerifier, redirectUri, expectedProviderAccountId? }` over workload-authenticated transport to `POST /internal/v1/oauth/exchange-callback`.
3. **Broker Custody Exchange (`POST /internal/v1/oauth/exchange-callback` in `apps/token-broker`):**
   - Independently queries `oauth_consents` (via `token_broker`'s `SELECT` grant) to verify `tenantId`, `principalId`, `providerInstanceId`, and unexpired status; exchanges `authorizationCode` using its broker-only `clientSecret`; enforces requested-vs.-granted scopes; resolves `providerAccountId` and enforces `ACCOUNT_MATCH_ON_RECONNECT` (`REQ-417`); encrypts and upserts `connections` and `credential_payloads` (incrementing `generation` in place on reconnect per `ADR-021`); and returns **only non-secret connection metadata** (`connectionId`, `status`, `providerAccountId`, `generation`, `grantedScopes`).
4. **`external-broker` Mode (`Option C`):**
   - When `external-broker` mode is active, `apps/token-broker` is not deployed. `platform-backend`'s `/oauth/start` directs the user to an operator-configured external consent URL or returns an explicit `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` response, while `/connections/lookup` and `/connections/verify-reauth` operate identically via `@ai-crew-suite/token-broker-client`.

### 4.4 `eslint-plugin-boundaries` plan

Add explicit elements:

- `token-broker-client`;
- `token-broker-runtime`;
- `token-broker-provider`;
- `storage-broker`.

Allowed edges:

- `platform-backend` -> `token-broker-client`;
- `worker-root` -> `token-broker-client`;
- `token-broker-client` -> `workflow-core` public contracts;
- `token-broker-provider` -> broker runtime contracts + `workflow-core`;
- `token-broker-runtime` -> `workflow-core`;
- `broker-root` -> client contract types if needed, broker runtime, provider
  packages, and `storage-postgres/broker`;

Explicitly disallow:

- Backstage -> broker runtime or broker provider packages;
- worker -> broker runtime/provider/storage broker;
- client -> broker runtime/provider/storage broker;
- capability-adapter -> broker runtime/provider;
- broker client -> `pg`, `node:crypto`, or OAuth client-secret configuration;
- app-runtime storage entrypoint -> broker-only storage subpath.

The current `adapter` element groups all `packages/*-adapter`; split broker-only trust domains into separate named boundary elements rather than relying solely on subpath conventions.

### 4.5 `dependency-cruiser` plan

Add corresponding forbidden rules:

1. `platform-backend` cannot import `token-broker-runtime` or `token-broker-provider-*`.
2. `execution-worker` cannot import those packages or `storage-postgres/broker`.
3. `token-broker-client` cannot import `pg`, `node:crypto`, provider packages, storage broker, or `apps/token-broker`.
4. `token-broker-runtime` cannot import `capability-adapter`, `platform-backend`, or `execution-worker`.
5. Only `apps/token-broker` may import `storage-postgres/broker` and runtime provider composition entrypoints.
6. `packages/backend` remains unable to import broker runtime/storage.
7. External mode clients remain independent of built-in broker implementation packages.

Add negative fixtures for each forbidden edge; static rules are useful guardrails, not the security boundary.

### 4.6 Phased migration checklist

#### Phase 0: Freeze and observe

- [ ] Write protocol version and route ownership document for exchange, lookup, re-auth, callback, revoke, and rewrap.
- [ ] Record golden request/response fixtures from current lookup and re-auth paths.
- [ ] Add a test proving no production path instantiates secret-bearing OAuth adapters outside `apps/token-broker`.
- [ ] Decide raw-token versus opaque-reference `SecretEnvelope` semantics.
- [ ] Decide whether `oauth_consents` is control-plane-authoritative metadata, broker-owned metadata, or split by endpoint.

#### Phase 1: Extract the client safely

- [ ] Create `@ai-crew-suite/token-broker-client`.
- [ ] Move and harden `HttpTokenBrokerClient`.
- [ ] Move the backend connection-lookup HTTP client.
- [ ] Extract the broker portion of the worker re-auth activity.
- [ ] Validate URL schemes/credentials/query/fragment and disable redirects.
- [ ] Validate response shapes and Date/opaque-reference semantics at runtime.
- [ ] Keep compatibility re-exports temporarily, marked deprecated.
- [ ] Update boundary rules before moving consumers.

#### Phase 2: Make the runtime contract real

- [ ] Replace the current `CredentialExchangeAdapter` stub contract with a complete broker-only provider interface.
- [ ] Add a provider registry keyed by trusted provider-instance configuration.
- [ ] Move `TokenBrokerEngine` into a broker-only package.
- [ ] Add custody-mode validation and adapter registration at startup.
- [ ] Fix the `held` refresh-lease path so another holder is not allowed to exchange concurrently.
- [ ] Wire `readSecret`, decrypt, refresh, CAS, and audit behavior end to end.
- [ ] Define and implement account mismatch and access-loss mapping.

#### Phase 3: Split providers

- [ ] Extract GitHub into its own package/directory and tests.
- [ ] Extract Atlassian into its own package/directory and tests.
- [ ] Separate public authorization URL helpers from broker-only methods.
- [ ] Replace ignored scope checks with explicit failure.
- [ ] Add timeouts, aborts, structured upstream errors, and revocation handling.
- [ ] Use injected clocks in all expiry calculations.
- [ ] Do not import either broker provider in Backstage or worker packages.

#### Phase 4: Complete built-in custody

- [ ] Move the local crypto provider into broker runtime.
- [ ] Construct complete AAD context from persisted connection metadata during unwrap and rewrap.
- [ ] Reconcile `wrappedKeyRef`, `kekId`, and `kekVersion` as one canonical representation.
- [ ] Add real local-development exchange/custody composition without placing production secrets in config fixtures.
- [ ] Wire structured audit events for exchange, refresh, unwrap, revocation, and failure.
- [ ] Decide upstream revocation and purge semantics for security / admin revocation.
- [ ] Add integration tests using the `token_broker` SQL role, real RLS, and encrypted refresh rotation.

#### Phase 5: Complete OAuth consent and connection management

- [ ] Add an authenticated authorize/start endpoint.
- [ ] Add a callback endpoint that forwards only bounded callback data to the broker.
- [ ] Persist revision/scope/nonce/expiry pins.
- [ ] Compare full tenant and principal identity, not just principal kind.
- [ ] Pin provider account and connection provider instance.
- [ ] Add replay, expiry, CSRF, connector-change, and account-substitution tests.
- [ ] Implement in-place reconnect with generation increment and unchanged connection ID as specified by `ADR-021`.

#### Phase 6: External-broker compatibility

- [ ] Define an external-broker protocol version and OpenAPI/JSON contract.
- [ ] Add a fake external broker conformance harness.
- [ ] Run the same client suite against built-in and external implementations.
- [ ] Prove the platform can boot with no broker-only storage/provider packages.
- [ ] Prove external mode never initializes local KEK or `PostgresCredentialStore`.
- [ ] Document OpenBao/Vault/Keycloak/OIDC mapping without making a vendor SDK a core dependency.

#### Phase 7: Remove legacy surfaces

- [ ] Delete `capability-adapter/src/broker/`.
- [ ] Delete compatibility exports after downstream workspaces migrate.
- [ ] Update package READMEs and implementation docs to distinguish implemented behavior from planned architecture.
- [ ] Remove stale acceptance tests that only instantiate classes without testing runtime composition.
- [ ] Run focused package tests, repository typecheck, lint, dependency-cruiser, and route integration tests.

## 5. Highest-Priority Refactoring and Security Findings

1. **The token-exchange path is dead in production.** No caller uses the HTTP client and the local app's adapter always fails.
2. **GitHub/Atlassian “adapters” do not implement the engine's actual operation.** They exchange secrets in separate, uncalled methods and deny the method the engine invokes.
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
- broker-only code exchange, refresh, revoke, DEK unwrap, encrypted persistence, and runtime grant issuance belong in a broker runtime/provider layer;
- `apps/token-broker` becomes an optional composition root for the built-in custody implementation;

`§6` mentions separating a "broker runtime/provider layer" from `apps/token-broker` as an optional composition root. Consistent with your earlier goal to avoid premature package sprawl: **put all server-side custody code directly inside `apps/token-broker/src/`** (organized cleanly into `src/providers/github/`, `src/providers/atlassian/`, `src/custody/`, and `src/routes/`). Everything stays modular and easy to extract later if needed, without adding another workspace package right now.

- external broker mode uses the same client contracts and replaces the remote implementation;
- `platform-backend` owns authenticated consent UI / routes but never owns provider grants;
- `execution-worker` owns neither OAuth secrets nor persistence and acquires only the short-lived, destination-bound capability needed for an attempt;
- GitHub and Atlassian are split into dedicated provider suites behind a uniform broker interface, while their public authorization helpers remain client-safe.

This preserves the ADR custody model and the useful current run / consent verification path while correcting the current package-boundary and implementation gaps.
