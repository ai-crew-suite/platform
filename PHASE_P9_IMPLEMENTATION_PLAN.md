# Phase P9 Implementation Plan: Backstage OAuth Browser Flows and Connected Accounts

## 1. Purpose and scope

This document is the standalone implementation specification for
`### Phase P9: Deliver Backstage Connected Accounts and OAuth Consent` in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P9 implements `ADR-027`, `REQ-430`, `REQ-432`, and `REQ-642` on top of the
live P0-P8 contracts. The frozen protocol and package boundaries are defined by
`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`.

Phase P9 must:

- make `plugins/platform-backend` the browser-facing OAuth front door;
- keep OAuth client secrets, access tokens, refresh tokens, DEKs, KEKs, KMS
  adapters, and broker custody storage private to `apps/token-broker`;
- add self-service connection listing and revocation;
- add connected-account and `AWAITING_REAUTH` user interfaces;
- use `PostgresOAuthConsentFlowStore` for the durable consent state machine;
- delegate external consent and management to the optional P1
  `ExternalBrokerBundleV1` capabilities without synthesizing local broker OAuth
  URLs in external mode;
- complete PostgreSQL concurrency scenarios 6 and 7 in the P8/P9 custody suite;
- add strict route, client, UI, accessibility, configuration, race, and
  architecture verification; and
- stay within P9, without changing broker-owned OAuth or credential custody
  implementations in `apps/token-broker`.

This plan does not authorize implementation now. The implementation change must
create or edit only the P9 files identified in this plan.

## 2. Requirements precedence and route canonicalization

The implementation follows the current P0 protocol as the frozen boundary, but
uses the explicit P9 endpoint shapes supplied for this work:

| P9 operation | Canonical Backstage route for this implementation |
| --- | --- |
| Start OAuth | `POST /api/ai-crew-suite/connections/oauth/start` |
| Callback arrival and confirmation | `GET \| POST /api/ai-crew-suite/connections/oauth/callback` |
| List owned connections | `GET /api/ai-crew-suite/connections` |
| Revoke an owned connection | `POST /api/ai-crew-suite/connections/:connectionId/revoke` |
| Resume after reauthorization | `POST /api/ai-crew-suite/runs/:runId/reauth/resume` |

The start request carries `providerInstanceId` and optional
`postConnectRedirectUri` in a closed JSON body. The implementation must not add
a `GET` start alias because a GET can be triggered by prefetch or crawlers and
would mutate `oauth_consents`.

The existing phasing-plan text still contains the older
`POST /connections/:providerInstanceId/oauth/start` and `DELETE
/connections/:connectionId` examples. Do not implement parallel route
semantics merely to match those examples. The browser client and route tests in
this P9 work must use the table above. A later documentation amendment can
reconcile the older phasing-plan examples without changing the implemented
security contract.

## 3. Live P0-P8 baseline

### 3.1 Backstage composition

The current backend has the following live ownership points:

- `plugins/platform-backend/src/plugin.ts` registers
  `tokenBrokerClientExtensionPoint` and validates a single
  `ExternalBrokerBundleV1`.
- Local `kms-envelope-custody` composition currently creates:
  - `HttpTokenBrokerClient`;
  - `ConnectionBindingClient`; and
  - `ConnectionManagementClient`.
- External mode consumes the registered
  `ExternalBrokerBundleV1`, whose optional capabilities are currently
  `binding`, `management`, and `consent`.
- `plugins/platform-backend/src/routes/public-routes.ts` owns all existing
  authenticated browser-facing routes. Existing run reauthorization is the
  narrower `POST /runs/:runId/reauth/:waitId`; it signals
  `reauthCompleted` and returns `verification_pending`.
- `plugins/platform-backend/src/auth/connection-bindings.ts` is run-admission
  lookup code. It must not be reused for self-service list/revoke.
- `plugins/platform-backend/src/token-broker-config.ts` parses and freezes
  `TokenBrokerClientRuntimeConfig`, validates S256 public provider
  configuration through `new OAuth2AuthorizationBuilder(provider)`, and retains
  the paired legacy `connectionLookupUrl`/`internalServiceToken` migration
  path.
- `plugins/platform-backend/config.d.ts` is the only current Backstage package
  schema for the token-broker section.

P9 must mount the new browser route module in
`plugins/platform-backend/src/plugin.ts`. It must receive already-validated
identity, selected broker capabilities, startup-frozen provider instances, and
the application-role PostgreSQL pool. It must not receive broker ciphertext,
KMS, provider implementation, or broker-storage dependencies.

### 3.2 Frozen public client contracts

`packages/token-broker-client/src/contracts.ts` already exposes:

```ts
interface PublicOAuth2ProviderInstanceConfig {
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly dialectId: string;
  readonly clientId: string;
  readonly authorizationUrl: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly defaultScopes: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly pkceMethod: 'S256';
}

interface ExternalConsentPort {
  createAuthorizationUrl(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly providerInstanceId: string;
      readonly postConnectRedirectUri?: string;
    },
    signal: AbortSignal,
  ): Promise<
    | {
        readonly status: 'external_consent';
        readonly authorizationUrl: string;
      }
    | {
        readonly status: 'unsupported';
        readonly reason: 'UNSUPPORTED_IN_EXTERNAL_BROKER_MODE';
      }
  >;
}

interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}
```

P9 consumes these contracts. It does not add a provider secret, token exchange,
or KMS capability to them.

`OAuth2AuthorizationBuilder` in
`packages/token-broker-client/src/oauth2-authorization-builder.ts` has:

- constructor `new OAuth2AuthorizationBuilder(provider)`;
- method `build({ state, codeChallenge, requestedScopes? }): URL`; and
- `assertOAuthRedirectUriMatch(persisted, built): void`.

The builder already validates S256, state length/characters, a 43-character
base64url challenge, canonical HTTP(S) URLs, unique scopes, and the allowed
scope ceiling. It always pins `redirect_uri` and emits
`code_challenge_method=S256`.

`OAuthCallbackExchangeClient` in
`packages/token-broker-client/src/oauth-callback-exchange-client.ts` has:

```ts
exchangeCallback(
  input: OAuthCallbackExchangeRequest,
  signal: AbortSignal,
): Promise<OAuthCallbackExchangeResult>
```

where `OAuthCallbackExchangeRequest` has exactly:

```ts
{
  readonly tenantId: string;
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly consentId: string;
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expectedProviderAccountId: string;
}
```

It calls only workload-private
`POST /internal/v1/oauth/exchange-callback` and accepts only non-secret
completion/denial metadata.

`ConnectionManagementClient` in
`packages/token-broker-client/src/connection-management-client.ts` has:

```ts
listConnections(
  { tenantRef, principal },
  signal,
): Promise<ConnectionListResult>

revokeConnection(
  { tenantRef, principal, connectionId },
  signal,
): Promise<RevocationResult>
```

The list calls `POST /internal/v1/connections/list`. The revoke calls
`POST /internal/v1/connections/revoke` and preserves:

- `200` -> `{ status: 'revoked', connectionId }`; and
- `202` -> `{ status: 'revocation_pending', connectionId, retryable: true }`.

`validateOAuthCallbackParameters(input)` in
`packages/token-broker-client/src/oauth-callback-validation.ts` is the mandatory
callback boundary parser. P9 must invoke it before hashing `state`, opening an
RLS transaction, looking up a consent, or calling the broker.

It currently accepts the closed browser projection:

- `state`: 32-256 and `[A-Za-z0-9._~-]+`;
- `code`: 1-2048 printable ASCII characters;
- exactly one of `codeVerifier` and `code_verifier`, 43-128 and
  `[A-Za-z0-9._~-]+`;
- trimmed `providerAccountId`: 1-256, no C0 controls or DEL;
- optional `iss <= 512`;
- optional `error <= 128`;
- optional `errorDescription`/`error_description <= 512`; and
- optional `postConnectRedirectUri <= 2048`.

For the cookie-less callback confirmation hop, P9 must carry this projection
through an opaque, bounded continuation value. It must not introduce a second
permissive parser.

### 3.3 Live consent persistence

`packages/storage-postgres/src/w04.ts` already exports:

- `OAuthConsentFlow`;
- `OAuthConsentFlowStore`;
- `PostgresOAuthConsentFlowStore`;

and implements:

- `create(flow)`;
- `getByConsentId(tenantId, principalId, consentId)`;
- deprecated `get(tenantId, principalId, stateHash)`;
- `claimByConsentId({ tenantId, principalId, consentId, leaseMs })`;
- deprecated `claim({ tenantId, principalId, stateHash, leaseMs })`;
- `completeByConsentId(flow, providerAccountId, resultingConnectionId?)`;
- `failByConsentId({ tenantId, principalId, consentId, failureCode })`;
- expiration and principal-pruning methods; and
- deprecated completion/failure equivalents.

The SQL already has the required one-winner transition:

```text
pending --UPDATE ... status='pending' AND expires_at_utc > now()-->
exchanging
```

and terminal SQL purges `code_verifier_ciphertext`.
`packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql`
already defines a bounded `BYTEA` `code_verifier_ciphertext` column, so P9
requires no new schema migration.

The current TypeScript record and `INSERT` do not expose or insert
`codeVerifierCiphertext`, and the read methods do not select it. P9 must close
that live contract gap in `w04.ts` without moving the cipher or any KMS code
into the storage package.

### 3.4 Frontend baseline

`plugins/platform/src/api/platform-client.ts` is the existing typed
`DiscoveryApi`/`FetchApi` client. Its P9 additions must use the existing
`request`, `postJson`, `parseError`, and `PlatformApiError` paths.

`plugins/platform/src/components/PlatformPage.tsx` is the current main page and
`RunInspector.tsx` owns run-specific state and SSE events. There is no current
connected-account component or `AWAITING_REAUTH` banner. The plugin currently
registers the `/ai-crew-suite/runs` page only.

P9 must add a second page route and component for connected accounts and must
put the reauthorization prompt inside the existing run inspection surface.

## 4. Frozen P9 outcomes

### 4.1 OAuth start route

`POST /api/ai-crew-suite/connections/oauth/start` must:

1. Parse a closed JSON body with `providerInstanceId` and optional requested
   scopes/post-connect return. Reject unknown keys and invalid lengths.
2. Authenticate the Backstage session and derive
   `(tenantRef, principal)` only from Backstage `httpAuth`; never accept tenant
   or principal identity from JSON, query parameters, cookies owned by the
   broker, or forwarded identity headers.
3. Apply anti-CSRF/origin admission before any provider lookup or durable
   mutation:
   - same-origin `Origin`, or a Backstage bearer request policy already proven
     by startup wiring;
   - reject cross-origin `Origin`;
   - reject invalid `Sec-Fetch-Site`;
   - reject unauthenticated and method-confused requests.
4. Resolve `providerInstanceId` only in the startup-frozen
   `readonly PublicOAuth2ProviderInstanceConfig[]`. Unknown IDs fail without
   fallback.
5. Use `OAuth2AuthorizationBuilder` for local mode. Generate:
   - 32 random bytes encoded as base64url for `state`; and
   - 32 random bytes encoded as base64url for `code_verifier`;
6. Build the PKCE challenge as
   `base64url(SHA-256(ASCII(code_verifier)))` and prove the emitted URL contains
   `code_challenge_method=S256`.
7. Encrypt the raw verifier with a dedicated, process-composed Backstage
   verifier-custody AEAD cipher. The cipher:
   - is not a KMS envelope;
   - never imports or calls `@ai-crew-suite/storage-postgres/broker`,
     `@ai-crew-suite/token-broker-runtime`,
     `@ai-crew-suite/token-broker-providers`, or any KMS package;
   - uses a dedicated Backstage environment key, not broker DEK/KEK material
     and not `AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY`;
   - authenticates tenant, principal, consent ID, provider instance, and state
     hash as associated data; and
   - returns only an opaque, bounded `codeVerifierCiphertext`.
8. Persist a short-lived flow containing:
   - `consentId`;
   - `stateHash = sha256(state)` only, never raw state;
   - `codeVerifierCiphertext`;
   - exact startup-frozen `providerInstanceId`/connector revision;
   - requested scopes;
   - exact `config.redirectUri`;
   - optional expected provider account ID for reconnect; and
   - `expiresAtUtc`.
9. Enforce `maxPendingConsentsPerPrincipal` (default 10, range 1-100) with one
   atomic expire/prune/check/insert operation. Return `429` when capacity is
   exhausted.
10. Return exactly the public JSON projection
    `{ authorizationUrl, consentId }`.
11. Set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
12. Never return or log raw `state`, raw `code_verifier`, ciphertext, OAuth
    authorization code, access token, refresh token, client secret, or KMS data.

Local-mode URL construction must not use request `Host`, `X-Forwarded-Host`, a
caller endpoint, or `externalConsentUrl`.

### 4.2 External-broker OAuth start

In `external-broker` mode:

- call only `ExternalBrokerBundleV1.consent.createAuthorizationUrl(...)`;
- pass the server-derived tenant/principal, validated provider ID, and an
  already-validated post-connect redirect;
- validate the returned `external_consent` URL as a safe absolute HTTP(S) URL,
  with no credentials, fragment, unsupported scheme, or unbounded length;
- expose `unsupported` as
  `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` with a stable user-safe message;
- never instantiate `OAuth2AuthorizationBuilder` from the local broker
  catalog as a fallback;
- never persist broker-callback consent state or ciphertext as though the
  local callback exchange will occur;
- return the delegated external URL and an opaque P9 response `consentId` for
  operation correlation, clearly typed in code as external mode and not used
  by the local `oauth_consents` claim API; and
- never call `OAuthCallbackExchangeClient` for an external callback.

If `selectedBundle.management` or `selectedBundle.consent` is absent, fail the
corresponding operation explicitly as
`UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`; do not silently use a local client.

### 4.3 Callback route and SameSite resume hop

`GET /api/ai-crew-suite/connections/oauth/callback` is a recovery boundary:

1. Validate the callback projection with `validateOAuthCallbackParameters(...)`
   before hashing, DB lookup, or upstream work. Invalid length/charset returns
   `400`; do not call a hash spy, `OAuthConsentFlowStore`, or exchange client.
2. If the Backstage session is absent because a cross-site top-level GET did not
   carry a `SameSite=Strict` cookie:
   - perform no consent query, no RLS transaction, and no hash;
   - encrypt/sign and bind a short-lived, same-origin continuation value, or
     store it behind an opaque one-time ID;
   - render an HTML document with:
     - `Content-Security-Policy: default-src 'none'; script-src 'self'`, or a
       narrowly CSP-hashed inline auto-submit script;
     - `Cache-Control: no-store`;
     - `Referrer-Policy: no-referrer`;
     - a manual Continue button;
     - a form method `POST` targeting the exact same callback path; and
     - no raw `state`, code, verifier, provider account ID, or error text in
       hidden fields, DOM text, logs, or URL.
   - The form may auto-submit, but manual submission must remain functional
     without JavaScript.
3. The same-origin callback POST:
   - validates `Origin`/CSRF;
   - authenticates Backstage and recovers server-derived tenant/principal;
   - validates the opaque continuation;
   - only then calls `inTenantTransaction(tenantId, ...)` through the consent
     store;
   - if the session expired, redirects to Backstage login with only
     `?oauthError=session_expired`.
4. Hash validated `state` with SHA-256 and look up exactly
   `(tenantId, principalId, stateHash)`.
5. Resolve `providerInstanceId` only from the claimed consent row. Reject any
   callback/provider override and reject RFC 9207 `iss` mismatch before broker
   exchange.
6. Check persisted `redirectUri === config.redirectUri` with exact string
   equality, including scheme, host, port, path, and trailing slash. Never
   derive or repair the callback URL from `Host` or `X-Forwarded-Host`.
7. Atomically claim the flow. A winner becomes `pending -> exchanging` with a
   bounded lease. A loser receives conflict semantics and no upstream call:
   - active `exchanging`: `409 exchange_in_progress`;
   - already completed/failed: `409 already-completed`/terminal conflict.
8. Decrypt `codeVerifierCiphertext` only after the claim and only for in-process
   use. Wipe mutable plaintext verifier buffers in `finally` when possible.
9. Call:

```ts
OAuthCallbackExchangeClient.exchangeCallback({
  tenantId,
  principalId,
  providerInstanceId,
  consentId,
  authorizationCode,
  codeVerifier,
  redirectUri,
  expectedProviderAccountId,
}, signal)
```

10. On completed broker exchange, call `completeByConsentId(...)` in
    transaction 2, store the resulting connection ID, set `completed_at_utc`,
    and purge the verifier.
11. On sanitized terminal denial/rejection, scope ceiling failure, connector
    change, or `ACCOUNT_MATCH_ON_RECONNECT` mismatch, call
    `failByConsentId(...)`, persist only the allowlisted sanitized
    `failure_code`, and purge the verifier. Never transition back to `pending`.
12. On expired or stale lease, return a clean conflict/expired result; never
    retry the one-time code.
13. Set `Cache-Control: no-store` and `Referrer-Policy: no-referrer` on every
    callback response, including resume HTML, errors, login redirects, and
    completed redirects.
14. Redirect only to a validated, single-slash relative
    `postConnectRedirectUri`; reject:
    - `https://evil.test`;
    - `//evil.test`;
    - `javascript:...`;
    - credentialed URLs;
    - backslashes and ambiguous parser forms;
    - wildcard allowlist entries; and
    - loopback unless startup policy explicitly allows it.
15. The final `Location` must never contain `code`, `state`, verifier, ciphertext,
    provider account ID, raw upstream error, or broker diagnostic. Failures use
    bounded indicators such as `?oauthError=consent_expired` or
    `?oauthError=session_expired`.

Backstage must never receive access tokens or refresh tokens in the callback
exchange result. Any unexpected secret-bearing response is a protocol error and
is redacted before diagnostics.

### 4.4 Connection list and revoke

`GET /api/ai-crew-suite/connections` must:

- authenticate and derive identity from the Backstage session;
- call `ConnectionManagementClient.listConnections(...)`, or
  `ExternalBrokerBundleV1.management.listConnections(...)`;
- never call `ConnectionBindingClient` or the run-admission lookup port;
- accept and project only `ConnectionSummary`; and
- preserve redacted/masked `providerAccountDisplay`.

`POST /api/ai-crew-suite/connections/:connectionId/revoke` must:

- use server-derived identity and a bounded non-empty `connectionId`;
- call `ConnectionManagementClient.revokeConnection(...)`, or external
  `bundle.management.revokeConnection(...)`;
- preserve response semantics exactly:
  - `200 { status: 'revoked', connectionId }`; and
  - `202 { status: 'revocation_pending', connectionId, retryable: true }`;
- return a non-enumerating denial for nonexistent, cross-tenant, and
  cross-principal IDs; and
- never render or return `revoked` when the upstream/local purge state is only
  `revocation_pending`.

### 4.5 Frontend connected accounts

Add a Connected Accounts management page showing:

- `displayName` resolved from the frozen provider catalog, plus the provider
  instance ID;
- masked `providerAccountDisplay`;
- `standing`;
- `status`;
- `grantedScopes`;
- formatted `lastUsedAtUtc`;
- a Connect Provider action when a local or supported external consent
  capability is available;
- a Disconnect action behind a confirmation dialog;
- a Retry action for retryable/transient failures; and
- explicit non-secret empty, loading, 429, unsupported, upstream, and unexpected
  error states.

Action state must be per connection/action. Disable Connect, Reconnect, and
Disconnect controls while the corresponding action is in flight.

When revoke returns `revocation_pending`, render `Revocation Pending`, retain
the retry affordance because `retryable: true`, and do not display `Disconnected`.
Only the exact `revoked` result may display `Disconnected`/completion.

### 4.6 `AWAITING_REAUTH`

The run inspector must recognize authoritative `AWAITING_REAUTH` projections
from either run/snapshot status, run events, or the existing sanitized
`PlatformErrorEnvelope`. Do not infer reauthorization from arbitrary text.

The `AWAITING_REAUTH` banner must:

- identify the suspended provider/connection from a bounded non-secret
  projection;
- offer Reauthorize and Retry;
- call the typed OAuth start API for the provider instance;
- preserve a validated post-connect return to the same run;
- after callback completion, call
  `POST /runs/:runId/reauth/resume`;
- submit only `connectionId`/authorized `consentId` metadata, never OAuth code,
  state, verifier, or token material;
- signal or queue the existing Temporal `reauthCompleted` boundary; and
- announce success, pending, retry, and error with `aria-live` and managed
  focus.

The existing `POST /runs/:runId/reauth/:waitId` route remains for its current
interaction contract unless P9 testing proves it should delegate. The new
`/reauth/resume` endpoint must own the browser-connected-account resume action
and return a typed `resumed`/`verification_pending` response.

## 5. Configuration contract

### 5.1 Allowed Backstage keys

P9 extends `aiCrewSuite.tokenBroker` with:

```ts
mode: 'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive';
baseUrl?: string;
externalProvider?: string;
externalConsentUrl?: string;
providerInstances?: PublicOAuth2ProviderInstanceConfig[];
allowedPostConnectOrigins?: string[];
allowLoopbackPostConnectRedirect?: boolean;
maxPendingConsentsPerPrincipal?: number;
connectionLookupUrl?: string;       // legacy pair
internalServiceToken?: string;      // legacy pair
```

`clientSecret`, `refreshToken`, `accessToken`, `dek`, `kek`, `kmsKeyId`,
`kmsProvider`, wrapping algorithm, KMS key IDs, and all similarly named secret
or KMS keys must be unknown and must fail strict startup validation.

The dedicated verifier-custody key is process secret material loaded from a
dedicated Backstage environment variable by composition code. It is not a
Backstage config field and is never copied from broker key configuration.

### 5.2 Startup validation

`parseTokenBrokerClientConfig(...)` must:

- freeze all arrays and provider objects at startup;
- default `maxPendingConsentsPerPrincipal` to 10 and accept only integer 1-100;
- canonicalize exact allowed post-connect origins, reject wildcards, reject
  credentials/query/fragment, and reject non-HTTPS except explicitly enabled
  loopback;
- default `allowLoopbackPostConnectRedirect` according to the documented
  regulated-mode policy, with regulated external/custody deployments
  preferring `false`;
- reject duplicate provider instance IDs;
- reject a `pkceMethod` other than `S256`;
- reject `'ephemeral'`; only the exact three-value `CustodyMode` union is
  accepted;
- preserve legacy compatibility only when both legacy keys are present;
- give valid `baseUrl` plus new workload authentication precedence over the
  legacy pair; legacy values must not override the new path;
- emit at most one process-level, value-free deprecation warning when the
  legacy pair is actually used; and
- fail before readiness when required verifier-custody configuration is absent
  in local mode.

No warning, validation error, or diagnostic may print configuration values,
tokens, verifier keys, database URLs, or provider secrets.

## 6. File-by-file implementation specification

### 6.1 `plugins/platform-backend/config.d.ts`

- Add the three P9 redirect/capacity fields:
  `allowedPostConnectOrigins`, `allowLoopbackPostConnectRedirect`, and
  `maxPendingConsentsPerPrincipal`.
- Keep provider instances closed to public S256 fields.
- Do not declare `clientSecret`, KMS, DEK, KEK, access-token, refresh-token, or
  ciphertext fields.
- Keep all three exact custody-mode literals and no `ephemeral` alias.

### 6.2 `plugins/platform-backend/src/token-broker-config.ts`

- Extend `KNOWN_KEYS` and `TokenBrokerClientRuntimeConfig`.
- Add narrow parsers for origin strings and pending-capacity integer bounds.
- Return an immutable config containing the new policy values.
- Preserve `baseUrl`/workload-auth precedence and one redacted legacy warning.
- Do not return `internalServiceToken` to routes or log it.
- Keep `OAuth2AuthorizationBuilder` as the public provider-config validator.
- Add startup tests for default, lower/upper valid bounds, below/above bounds,
  unknown secret/KMS keys, bad origins, bad mode, malformed PKCE, and
  legacy/new precedence.

### 6.3 `plugins/platform-backend/src/oauth/oauth-verifier-custody.ts` (new)

Add a Backstage-owned helper with no broker/KMS imports:

- an exported typed `OAuthVerifierCustody` interface;
- `encrypt({ tenantId, principalId, consentId, providerInstanceId, stateHash, verifier }): Promise<Uint8Array>`;
- `decrypt(...) : Promise<string>`;
- closed AEAD envelope validation and bounded ciphertext size;
- dedicated AAD binding;
- random 12-byte nonce per encryption;
- no raw verifier in errors, logs, JSON, or inspect output; and
- validation that the configured key is a dedicated Backstage key of the
  required byte length.

Use guarded parsers rather than `as` or `any`. The storage package must receive
only opaque `Uint8Array`/database bytes, not the cipher key or plaintext.

### 6.4 `plugins/platform-backend/src/oauth/oauth-redirect-policy.ts` (new)

- Validate start `postConnectRedirectUri`.
- Accept a safe single-slash relative path and the exact startup allowlist;
  permit an explicitly configured loopback URL only when enabled.
- Reject protocol-relative, external, credentialed, `javascript:`, backslash,
  control-character, wildcard, fragment-bearing, and overlong values.
- Build final callback redirects without copying raw provider query
  parameters.
- Do not derive an origin from Express request headers.

### 6.5 `plugins/platform-backend/src/oauth/oauth-callback-resume.ts` (new)

- Validate and seal the bounded callback projection for GET-to-POST recovery.
- Ensure the continuation cannot be replayed after a short TTL.
- Render CSP-locked, no-store/no-referrer, same-origin POST HTML with a manual
  button.
- Use text-safe HTML encoding and no interpolation of raw OAuth values into
  markup or script.
- Expose a guarded result from continuation parsing; no assertions.

### 6.6 `plugins/platform-backend/src/routes/connections-routes.ts` (new)

Add the authenticated P9 router and the five route handlers. Keep it separate
from the 100-KB existing `public-routes.ts` so P9 assertions and redaction can
be audited cleanly.

Define a typed dependency object containing:

- `resolveIngress`;
- `authorize` or an exact P9 permission adapter;
- `TokenBrokerClientRuntimeConfig`;
- `OAuthConsentFlowStore`;
- `OAuthVerifierCustody`;
- local `ConnectionManagementClient` and callback client when local mode is
  active;
- `ExternalBrokerBundleV1`/selected capabilities for external mode;
- an injected clock/random/abort policy only where deterministic tests need
  it;
- the redacted audit/error sink; and
- the logger and rate limiter.

Each handler must use the existing Backstage `PlatformError` and error
middleware conventions and must not broaden the public error shape.

The file must implement:

- start local/external branching;
- start capacity/rate limiting;
- callback GET resume rendering;
- callback POST anti-CSRF and session recovery;
- state lookup/claim, decrypt, broker exchange, and terminal finalization;
- connection list;
- connection revoke;
- reauth resume; and
- `Cache-Control: no-store` plus `Referrer-Policy: no-referrer` on OAuth start
  and callback responses.

Use `POST /runs/:runId/reauth/resume` at the same authenticated router level.

### 6.7 `plugins/platform-backend/src/plugin.ts`

- Instantiate `PostgresOAuthConsentFlowStore` from the root
  `@ai-crew-suite/storage-postgres` export and the application pool.
- Instantiate `OAuthVerifierCustody` from dedicated non-KMS Backstage secret
  material.
- In local custody mode instantiate `OAuthCallbackExchangeClient` with the same
  hardened `clientConfig` used by the management client.
- Pass `selectedBundle.consent`/`management` in external mode and require an
  explicit unsupported result when absent.
- Mount `connections-routes.ts` before generic 404 behavior.
- Never pass the broker token or verifier key into request locals or response
  objects.
- Preserve the existing lifecycle shutdown and startup-fail-before-ready
  semantics.
- Extend audit/error-sink composition so P9 unexpected failures can emit a
  redacted correlation `errorRef` without exposing the root error.

### 6.8 `plugins/platform-backend/src/auth/rate-limit.ts`

- Confirm route-scoped tenant/principal rate keys can be used for OAuth start
  and callback in addition to the existing generic policy.
- Add no process-memory fallback when the configured distributed/shared policy
  is required.
- Ensure the `(N + 1)`th start and repeated callbacks are rate limited without
  mutating consent capacity.

### 6.9 `plugins/platform-backend/src/database-privileges.ts`

- Verify the application role has only the exact `oauth_consents` privileges
  needed by P9, including the new typed verifier read/write path.
- Continue to prove no access to broker-only custody tables and no
  `@ai-crew-suite/storage-postgres/broker` import.
- Do not grant application-role access to `connections` custody ciphertext.

### 6.10 `packages/storage-postgres/src/w04.ts`

Close the P8/P9 consent contract gap:

- add `readonly codeVerifierCiphertext: Uint8Array | Buffer` only for pending
  and claimed flow projections that need custody, using a precise package type
  compatible with PostgreSQL `BYTEA`;
- add a bounded creation method for start, for example
  `createWithinPrincipalLimit(flow, maxPendingConsentsPerPrincipal)` returning
  `'created' | 'capacity_exhausted'`;
- make the bounded operation run one tenant transaction, prune expired rows,
  take a deterministic tenant/principal advisory lock, count pending rows,
  and insert only if below the cap;
- keep existing `create(...)` behavior for P8 callers to avoid unrelated
  breakage;
- insert and select `code_verifier_ciphertext`;
- return the ciphertext only to `PostgresOAuthConsentFlowStore` callers that
  need it; never serialize it in logs;
- preserve `get`, `claim`, complete/fail, expiry, and verifier purge semantics;
- ensure `claim`/`claimByConsentId` continue the real-PostgreSQL one-winner
  semantics and stale-lease purge;
- keep raw state and plaintext verifier out of the store interface.

No new migration is required because the `BYTEA` column exists.

### 6.11 `packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts`

Extend unit SQL tests for:

- ciphertext insert and guarded read;
- bounded creation success/capacity exhausted;
- pruning before the atomic count;
- hash-only lookup and absence of raw state;
- claim winner/loser, expired lease, completion purge, and failure purge; and
- no addition of broker/KMS imports.

Add new tests without `any` or `as`.

### 6.12 `apps/token-broker/src/__tests__/postgres-custody.integration.test.ts`

Preserve scenarios 1-5 and 8, and fill the reserved P9 scenarios:

- **Scenario 6 - callback claim winner/loser race:** create one consent with
  ciphertext and the same state hash; concurrently call the store claim method
  under real PostgreSQL/RLS; assert exactly `claimed` plus `in_progress`, one
  simulated upstream exchange invocation, and a loser result equivalent to
  `409` with zero second exchange.
- **Scenario 7 - terminal failed verifier purge:** claim a flow, simulate
  rejected broker exchange, call the failure finalization, and assert terminal
  `failed`, sanitized failure code, `NULL code_verifier_ciphertext`, cleared
  claim lease, and no retry to `pending`.

Do not move scenarios 6-7 into a different suite; they must pass with the
existing compound PostgreSQL integration suite under real RLS.

The new cases must have explicit fixtures, no `any`, and no type assertions.

### 6.13 `plugins/platform/src/api/platform-client.ts`

Add closed exported P9 types:

- `ConnectionSummary` browser projection;
- `ConnectionListResponse`;
- `OAuthStartInput`;
- `OAuthStartResponse`;
- `RevokeConnectionResponse`;
- `ReauthResumeResponse`; and
- sanitized P9 error/unsupported types using the existing error envelope.

Add:

```ts
listConnections(): Promise<ConnectionListResponse>
startOAuthConsent(input: OAuthStartInput): Promise<OAuthStartResponse>
revokeConnection(connectionId: string): Promise<RevokeConnectionResponse>
resumeRunAfterReauth(runId: string, input): Promise<ReauthResumeResponse>
```

The method names are exact. Do not name the management API after
`ConnectionLookupClient`.

The OAuth method must:

- validate the response JSON through a guard;
- reject a missing/malformed/non-HTTPS authorization URL;
- reject `javascript:`, credentialed URLs, protocol-relative URLs, fragments,
  and overlong URLs;
- expose unsupported mode without assigning `window.location`; and
- preserve an already-validated relative post-connect route in the body.

Browser navigation belongs in the UI action after validation, not inside a
generic response parser. The client must use the Backstage `fetchApi` and
Backstage discovery base URL, not ad hoc global `fetch`.

### 6.14 `plugins/platform/src/components/ConnectionsPage.tsx` (new)

- Build with `Page`, `Header`, `Content`, `InfoCard`/standard Backstage and MUI
  v4 primitives.
- Render all connection display fields listed in section 4.5.
- Resolve a friendly display name from backend-returned provider metadata and
  never display raw `providerAccountId`.
- Implement loading, empty, 429, unsupported, upstream, network, and unexpected
  states.
- Confirm before Disconnect.
- Disable duplicate actions and expose Retry only for retryable failures.
- Use `aria-live` for operation outcomes and focus the dialog/status after state
  transitions.
- Render `Revocation Pending` exactly and do not render `Disconnected` for
  pending results.

### 6.15 `plugins/platform/src/components/AwaitingReauthBanner.tsx` (new)

- Accept a typed, non-secret reauth context and `PlatformClient`.
- Trigger validated OAuth navigation.
- Resume through `resumeRunAfterReauth(...)` after the user returns from a
  completed consent.
- Keep in-flight/unsupported/error/success states visible.
- Announce state updates and restore focus to the banner action or run heading.

### 6.16 `plugins/platform/src/components/RunInspector.tsx`

- Integrate `AwaitingReauthBanner` only for authoritative
  `AWAITING_REAUTH`.
- Stop treating the run as an ordinary terminal error solely because the stream
  emitted a reauth suspension.
- Preserve `error` handling for all other sanitized `run.error` values.
- Do not parse raw event strings to infer credentials, provider IDs, or
  connection ownership.

### 6.17 `plugins/platform/src/components/PlatformPage.tsx`

- Add a clear route/link to Connected Accounts, without duplicating management
  state in the workflow page.
- Preserve current workflow/run behavior.
- Keep the OAuth return error announcement separate and bounded.

### 6.18 `plugins/platform/src/i18n/platform-messages.ts`

- Add English message keys for connected accounts, provider account, standing,
  status, scopes, last used, Connect Provider, Disconnect, Revocation Pending,
  external consent managed externally, unsupported mode, retry, and all reauth
  banner outcomes.
- Keep these message values free of raw provider diagnostics or secret data.

### 6.19 `plugins/platform/src/index.ts`

- Register the Connected Accounts page at `/ai-crew-suite/connections`.
- Export the P9 client types and components needed by consumers/tests.
- Keep the existing API factory and `/ai-crew-suite/runs` page.

### 6.20 `plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts` (new)

Add exact route tests for:

- authenticated start only;
- cross-origin and unauthenticated start fail closed before a consent insert;
- unknown provider, S256 URL, frozen endpoint, pinned redirect, and scope
  ceiling;
- exact 32-byte state/verifier generation and no raw values in response/log;
- ciphertext persistence and no raw verifier in DB input;
- pending-cap 429 and expired-row capacity recovery;
- cookie-less cross-site callback GET produces the CSP/no-store/no-referrer form
  with zero hash/store/transaction/exchange calls;
- confirmation POST fails for cross-origin or missing identity;
- authenticated confirmation resumes and performs exactly one transaction and
  exchange;
- `validateOAuthCallbackParameters` boundary cases and every oversized field
  returning 400 before hashing or DB access;
- callback `state`, `code`, `iss`, and `providerAccountId` invalid cases;
- exact redirect drift for scheme, host, port, path, and trailing slash;
- Host/X-Forwarded-Host spoofing does not alter start or exchange redirect;
- issuer mismatch/provider override fails before exchange;
- replay, active exchange, completed, failed, and expired state conflict;
- success terminalization and every sanitized failure verifier purge;
- open redirects (`https://evil.test`, `//evil.test`, `javascript:`, credentialed
  and wildcard/policy bypasses);
- `Location` without `code`, `state`, or verifier;
- external consent delegation, returned external URL validation, and
  `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`;
- external absent management/consent fail unsupported;
- list/revoke identity binding and cross-principal non-enumeration;
- 200 `revoked` versus 202 `revocation_pending`;
- reauth resume ownership and sanitized request shape; and
- unexpected errors produce a stable `INTERNAL_ERROR` plus correlated
  redacted `errorRef`, never root-cause text.

Use spies/guards instead of `any` or `as`. Assert negative ordering with call
counts, not only the final status.

### 6.21 `plugins/platform-backend/src/__tests__/token-broker-config.test.ts`

Extend for all startup fields and security negatives:

- default 10 and valid bounds 1/100;
- invalid 0/101/non-integer;
- exact custody-mode union and rejection of `ephemeral`;
- allowed post-connect origins and loopback policy;
- unknown `clientSecret`, token, DB credential, DEK/KEK/KMS keys;
- new config takes precedence over legacy;
- old paired config remains valid;
- incomplete legacy pair fails;
- at most one redacted warning; and
- no secret or key value in thrown errors/warnings.

### 6.22 `plugins/platform/src/api/__tests__/platform-client.test.ts`

Add:

- list, start, revoke, and reauth-resume request paths/methods;
- closed response validation;
- malformed/missing authorization URL;
- unsupported external response with no navigation side effect;
- 200 versus 202 revoke mapping;
- 429/retry metadata preservation; and
- no leaked server diagnostic.

No P9 test may use `any` or an `as` type assertion.

### 6.23 `plugins/platform/src/components/__tests__/ConnectionsPage.test.tsx` (new)

Cover:

- loading and empty;
- provider display/account masking/scope/time fields;
- Connect Provider navigation for a validated URL;
- malformed/unsupported external URL without navigation;
- confirmation required before Disconnect;
- in-flight double-click prevention;
- 200 Disconnected;
- 202 Revocation Pending and no Disconnected text;
- 429, broker/upstream/network, unsupported, and unexpected errors;
- Retry;
- cross-principal/non-enumerating failure;
- `aria-live`;
- focus management; and
- axe checks for every stable UI state.

### 6.24 `plugins/platform/src/components/__tests__/AwaitingReauthBanner.test.tsx` (new)

Cover:

- authoritative `AWAITING_REAUTH` display;
- Reauthorize start and validated navigation;
- post-connect return preservation;
- `resumeRunAfterReauth` call after consent;
- unsupported external mode;
- error/retry/in-flight behavior;
- no duplicate resume;
- `aria-live` and focus; and
- axe accessibility.

### 6.25 `plugins/platform/src/components/__tests__/RunInspector.test.tsx`

Add a controlled `AWAITING_REAUTH` case proving the banner is present and ordinary
terminal-error UI is not used. Add an SSE `run.error` with
`AWAITING_REAUTH` only if the run stream contract supplies enough non-secret
reauth metadata; otherwise assert the server-projected snapshot shape.

### 6.26 `eslint.config.mjs`

Add P9 production/test type-safety rule scopes for:

- `plugins/platform-backend/src/oauth/**/*.ts`;
- `plugins/platform-backend/src/routes/connections-routes.ts`;
- its P9 route/config tests;
- `plugins/platform/src` P9 client/component/test files; and
- the new P9 additions in `packages/storage-postgres` and the custody
  integration test.

Rules:

- `@typescript-eslint/no-explicit-any: 'error'`;
- reject `TSAsExpression`;
- reject `TSTypeAssertion`;
- prefer type guards, schema guards, constructors, and typed helpers.

Do not apply a broad rule retroactively to unrelated existing files with known
legacy assertions. New/modified P9 production and test additions must contain
zero `any` and zero `as` assertions.

### 6.27 `.dependency-cruiser.cjs`

Add an explicit P9 forbidden rule for both Backstage plugins to block:

- `@ai-crew-suite/storage-postgres/broker`;
- `@ai-crew-suite/token-broker-runtime`;
- `@ai-crew-suite/token-broker-providers`;
- `@ai-crew-suite/token-broker-kms-*`;
- AWS/GCP/Azure KMS vendor SDKs; and
- direct `apps/token-broker` source imports.

Retain the permitted dependencies on
`@ai-crew-suite/token-broker-client`,
`@ai-crew-suite/workflow-core`, and the root
`@ai-crew-suite/storage-postgres` only for the backend.

### 6.28 `scripts/check-token-broker-package-boundaries.mjs`

Extend the production storage/KMS boundary check to verify both Backstage plugin
source trees contain no forbidden broker-runtime/provider/KMS/storage-broker
imports. Keep the exception that only `apps/token-broker/src` may import the
broker storage subpath.

### 6.29 `app-config.yaml` and `app-config.modern.yaml`

- Replace the only-legacy example as the primary documented P9 local setup with
  the new `mode`, `baseUrl`, public provider catalog, redirect policy, and
  pending-cap fields.
- Keep a clearly marked legacy compatibility example only if it is executable
  as a test fixture, not as the preferred configuration.
- Keep `internalServiceToken` only in the broker workload-auth transition
  location approved by P9; never add `clientSecret`, KMS, broker DEK/KEK, DB
  custody credentials, access token, or refresh token under Backstage config.
- Use the exact custody-mode union and remove any `ephemeral` alias.
- Ensure public provider metadata is sufficient for URL construction and UI
  display but contains no secret values.

### 6.30 Backstage strict schema fixture coverage

`plugins/platform-backend/package.json` points to
`plugins/platform-backend/config.d.ts`; no `app-config.schema.json` is currently
present.

Add `app-config.schema.json` only if the Backstage CLI version/config validation
path used by this repository consumes it. If added:

- make it authoritative for the P9 token-broker section;
- reject unknown secret/KMS keys and `ephemeral`;
- cover new and valid legacy examples; and
- add fixture tests proving unknown-key rejection.

Do not add a duplicate, unused schema merely to satisfy prose. `config.d.ts`
remains mandatory in either case.

### 6.31 Documentation files

P9 implementation may update directly related docs only after code is complete:

- `plugins/platform-backend/README.md`;
- `plugins/platform/README.md`;
- `packages/storage-postgres/README.md` if the public consent-store contract
  changes.

The docs must state the Backstage/browser, broker custody, and external-consent
boundaries and the final canonical routes. Do not edit the P0 frozen protocol,
ADR, requirement, or phasing-plan documents as part of code P9 unless a
separately reviewed amendment is requested.

## 7. Data and protocol details

### 7.1 Consent identifiers

- `state`: 32 random bytes encoded as base64url, returned only to the OAuth
  provider/browser redirect and never persisted raw.
- `stateHash`: lowercase SHA-256 hex digest of validated ASCII state; this is
  the only state value persisted.
- `consentId`: random opaque server ID, safe in the start response and required
  by callback finalization. It is not an RLS identity.
- `code_verifier`: 32 random bytes encoded as base64url (43 characters), never
  persisted raw, logged, or returned.
- `code_challenge`: base64url SHA-256 over the verifier, persisted only through
  the provider authorization URL if needed for a test, not in consent storage.
- `codeVerifierCiphertext`: bounded opaque AEAD bytes, authenticated to the
  exact tenant/principal/consent/provider/state-hash tuple.

### 7.2 Consent state machine

P9 preserves the P0 exact terminal states:

```text
pending -> exchanging -> completed
                       -> failed
```

Expiration and stale claim leases transition to `failed`; they are not new
states.

Transaction 1:

```sql
UPDATE public.oauth_consents
SET status = 'exchanging',
    claim_lease_expires_at_utc = <bounded lease>
WHERE tenant_id = $tenant
  AND principal_id = $principal
  AND state_hash = $state_hash
  AND status = 'pending'
  AND expires_at_utc > now()
RETURNING *;
```

The winner retains verifier ciphertext durably and decrypts it in Backstage
memory only for the broker RPC.

Transaction 2:

- completed: set `completed`, `resulting_connection_id`, `completed_at_utc`,
  clear claim lease, and set ciphertext to `NULL`;
- failed: set `failed`, allowlisted `failure_code`, clear claim lease, and set
  ciphertext to `NULL`; or
- conflict: leave terminal row untouched and do not perform a second exchange.

### 7.3 Safe post-connect redirect

Resolve the requested redirect in this order:

1. Reject overlength/control characters and noncanonical parser forms.
2. Accept one leading slash only (`pathname` must not start `//` or `\`).
3. Accept an absolute URL only if its origin/path policy is explicitly
   allowlisted and it is HTTPS, except configured loopback.
4. Reconstruct the redirect from a validated `URL`/path parser rather than
   concatenate untrusted text into `Location`.
5. Strip all callback query values from the redirect.
6. Append only one approved `oauthError` enum for failure cases.

No wildcard allowlist entries are accepted.

### 7.4 Audit and diagnostic taxonomy

P9 emits redacted durable audit events using the existing audit sink for:

- `oauth.consent_start`;
- `oauth.consent_claim`;
- `oauth.consent_failure`;
- connection list/denial;
- connection revoke and `revocation_pending`;
- reauth resume; and
- `credential.exchange` / `credential.exchange_failed` only for the metadata
  projection owned by the existing broker/audit boundary.

Unexpected route failures are logged to the configured error/audit sink as a
structured redacted diagnostic with correlation `errorRef`. The client receives
only stable `INTERNAL_ERROR`; it never receives a stack, SQL error, provider
body, ciphertext, KMS detail, URL query secret, or verifier.

## 8. Step-by-step execution order

1. **Establish the config baseline**
   - Extend `config.d.ts`, `token-broker-config.ts`, and its tests.
   - Add strict app config policy and fixture coverage.
   - Run only backend config/startup tests.

2. **Close the consent-store contract gap**
   - Extend `w04.ts` to persist/read verifier ciphertext and atomically enforce
     the pending cap.
   - Extend store unit tests.
   - Run storage-postgres tests before adding routes.

3. **Add Backstage-owned OAuth helpers**
   - Add verifier custody, redirect validation, and callback resume helpers.
   - Unit-test them independently, including tampering, expiry, malformed URLs,
     and raw-secret omission.

4. **Add the connection route module**
   - Implement list and revoke first.
   - Add local-mode OAuth start and then callback.
   - Add external-mode delegation/unsupported branches.
   - Add reauth resume.
   - Mount it from `plugin.ts` only after all dependencies are composed.

5. **Wire database composition and startup**
   - Construct the root-export `PostgresOAuthConsentFlowStore`.
   - Construct `OAuthCallbackExchangeClient` only for local custody mode.
   - Fail startup for missing dedicated Backstage verifier-custody config in
     local mode.
   - Verify database privileges remain application-role scoped.

6. **Add backend route ordering/security tests**
   - Prove callback validation happens before hash/store exchange.
   - Prove cookie-less GET has zero consent/RLS work.
   - Prove one callback exchange under concurrency.
   - Prove no redirect/header/Host drift.

7. **Add typed frontend client APIs**
   - Add guarded response types and methods without changing existing client
     transport behavior.
   - Pass focused client tests.

8. **Add connected-account UI**
   - Add `ConnectionsPage.tsx`, route registration, and all state/action tests.
   - Add axe coverage.

9. **Add reauth UI**
   - Add the banner and integrate it in `RunInspector`.
   - Add controlled and live-client tests, then axe coverage.

10. **Complete PostgreSQL scenarios 6 and 7**
    - Extend the existing integration test in place.
    - Run with `RUN_PG_TESTS=1` against the repository's test PostgreSQL roles.

11. **Tighten architecture/lint gates**
    - Add P9-specific dependency-cruiser and package-boundary checks.
    - Add scoped ESLint zero-assertion/zero-any rules.
    - Run searches for forbidden imports and secret/config acceptance.

12. **Update directly related READMEs**
    - Document final routes and custody boundaries only after code/tests are
      stable.

13. **Run final P9 gates and review the complete diff**
    - Run the exact commands in section 11.
    - Do not finish with skipped or filtered-out P9 tests.

## 9. Search, removal, and negative verification checks

Run these checks after implementation and fail on any unexpected match.

### 9.1 Broker/KMS import boundary

```sh
rg -n \
  '@ai-crew-suite/(storage-postgres/broker|token-broker-runtime|token-broker-providers|token-broker-kms-(aws|gcp|azure|testkit))|(@aws-sdk/|@google-cloud/|@azure/)' \
  plugins/platform-backend/src plugins/platform/src
```

Expected: no output. The package-boundary and dependency-cruiser gates must
also enforce the same result so a future edit cannot regress it.

### 9.2 Forbidden Backstage secret/KMS configuration

```sh
rg -ni \
  'clientSecret|refreshToken|accessToken|\\bkek\\b|\\bdek\\b|kms(Key|Provider|Id)?|wrappedDek|privateKey' \
  plugins/platform-backend/config.d.ts \
  plugins/platform-backend/src/token-broker-config.ts \
  app-config.yaml app-config.modern.yaml
```

Expected: only unrelated explanatory text/comments, if any. There must be no
accepted config key, app-config value, parsed value, or request field.

### 9.3 Raw OAuth material in browser persistence/log/response paths

```sh
rg -n \
  'code_verifier|codeVerifier|authorizationCode|stateHash|oauthError' \
  plugins/platform-backend/src/oauth \
  plugins/platform-backend/src/routes/connections-routes.ts
```

Review every match. Expected:

- plaintext verifier exists only in local variables and the guarded broker
  request;
- raw state exists only in the transient start/callback local values;
- persisted/query projections use `stateHash`;
- responses never contain verifier/callback code; and
- no logger arguments contain OAuth material.

### 9.4 New P9 type assertions and `any`

```sh
if git diff --unified=0 -- \
  plugins/platform-backend/src/oauth \
  plugins/platform-backend/src/routes/connections-routes.ts \
  plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts \
  plugins/platform/src/api/platform-client.ts \
  plugins/platform/src/components/ConnectionsPage.tsx \
  plugins/platform/src/components/AwaitingReauthBanner.tsx \
  plugins/platform/src/components/__tests__/ConnectionsPage.test.tsx \
  plugins/platform/src/components/__tests__/AwaitingReauthBanner.test.tsx \
  packages/storage-postgres/src/w04.ts \
  apps/token-broker/src/__tests__/postgres-custody.integration.test.ts |
  rg '^\\+[^+].*(\\bany\\b|\\sas\\s+[^;,)]+)'; then
  echo 'P9 prohibited type assertion/any found' >&2
  exit 1
fi
```

The command intentionally inspects added lines only because existing untouched
repository files contain legacy assertions outside P9. A P9 change must not add
or perpetuate a new assertion in the scoped files; it must use guards and
typed constructors.

### 9.5 Old route/client ownership removal

```sh
rg -n \
  'ConnectionBindingClient|ConnectionLookupClient' \
  plugins/platform-backend/src/routes/connections-routes.ts \
  plugins/platform/src/api/platform-client.ts \
  plugins/platform/src/components/ConnectionsPage.tsx
```

Expected: no output in self-service connection code. It is allowed only in
existing run-admission `connectionLookup` wiring elsewhere.

### 9.6 No GET start alias

```sh
rg -n \
  \"router\\.(get|post)\\('/connections/.+oauth/start\" \
  plugins/platform-backend/src
```

Review the result: exactly the authenticated P9 POST handler must exist and no
GET start alias.

### 9.7 No raw state in consent storage tests

```sh
rg -n 'state_hash|callback_nonce|state:|code_verifier_ciphertext' \
  packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts \
  apps/token-broker/src/__tests__/postgres-custody.integration.test.ts
```

Review all matches. Raw state must be accepted only as an ephemeral test input
where a production hash helper is explicitly tested; database expectations
must contain the hash and ciphertext, never the plaintext.

## 10. Exact test matrix

| Area | Required cases |
| --- | --- |
| Start route | authenticated POST; CSRF/origin; unknown instance; provider catalog freeze; S256; exact 32-byte random values; scope ceiling; cap; 429; pinned redirect; no Host influence; local/external split |
| Callback admission | state/code/verifier/account/optional bound minima/maxima; chars; unknown keys; `400` before hash/store; error-first provider callback |
| Cookie recovery | cookie-less GET does no hash/store/RLS/exchange; CSP; manual button; same-origin POST reattaches auth; expired session login redirect |
| Callback state machine | one claim winner; active/inactive lease; replay; terminal row; 409; one upstream call; crash-safe terminalization |
| Redirects | exact callback URI drift; `//`, absolute, `javascript:`, credentials, wildcard, overlength, loopback policy, clean Location |
| Mix-Up/account | RFC 9207 issuer mismatch; provider override; connector revision; scope; reconnect account mismatch |
| Verifier custody | encrypt/decrypt, AAD tamper, ciphertext bound, purge on completed/failed/expired, never logged/returned |
| List/revoke | 200 vs 202, retryable pending, cross-principal denial, masked display, no binding-client use, external bundle/unsupported |
| Frontend client | request contracts; response guards; malformed URL; unsupported; 429/retry; 202 pending; no navigation on invalid response |
| Connections UI | all states; masking; connect/disconnect; confirmation; double-click; retry; pending is not disconnected; `aria-live`; focus; axe |
| Reauth UI | `AWAITING_REAUTH`; start; return; resume; unsupported; retry; no duplicate; `aria-live`; focus; axe |
| Config | default/range capacity; exact mode; public-only keys; legacy precedence; redacted warning; allowed origins and loopback |
| Architecture | no broker runtime/provider/KMS/storage-broker import in either Backstage plugin |
| PostgreSQL scenarios 6-7 | winner/loser race, zero second exchange, failed finalization, verifier purge under real RLS |

## 11. Exact exit verification commands

Run in the repository root with the repository's required Node/Yarn version.

### 11.1 Type checking

```sh
yarn workspace @ai-crew-suite/storage-postgres typecheck
yarn workspace @ai-crew-suite/plugin-platform-backend typecheck
yarn workspace @ai-crew-suite/plugin-platform typecheck
yarn typecheck
```

If root TypeScript/config references changed, rerun with `--force` as required by
the repository guardrail:

```sh
yarn typecheck --force
```

### 11.2 Unit, route, UI, and PostgreSQL tests

```sh
yarn workspace @ai-crew-suite/storage-postgres test:unit
yarn workspace @ai-crew-suite/plugin-platform-backend test:unit
yarn workspace @ai-crew-suite/plugin-platform test:unit
yarn test:unit
```

Run the compound custody integration suite with its real PostgreSQL test
environment:

```sh
RUN_PG_TESTS=1 yarn workspace @ai-crew-suite/token-broker test:unit
```

### 11.3 Lint

```sh
yarn workspace @ai-crew-suite/storage-postgres lint
yarn workspace @ai-crew-suite/plugin-platform-backend lint
yarn workspace @ai-crew-suite/plugin-platform lint
yarn workspace @ai-crew-suite/token-broker lint
yarn lint
```

If root lint configuration changes, also run:

```sh
yarn lint --force
```

### 11.4 Architecture and package boundaries

```sh
yarn depcruise
node scripts/check-token-broker-package-boundaries.mjs
```

The `yarn depcruise` command already invokes the package-boundary script; the
second command is retained as an explicit, isolated diagnostic gate.

### 11.5 Final diff hygiene

```sh
git diff --check
git --no-pager status --short
git --no-pager diff --stat
```

The phase is not complete while any relevant typecheck, test, lint,
dependency-cruiser, package-boundary, or diff check is failing.

## 12. Definition of done

Phase P9 is complete only when:

- every route in the canonical table is implemented and tested;
- local OAuth remains exclusively Backstage-front-door/broker-custody;
- external mode delegates without local broker URL synthesis;
- no Backstage plugin imports broker runtime/provider/storage-broker/KMS code;
- no Backstage config accepts OAuth, credential, DEK/KEK, or KMS secret
  material;
- state is hash-only in storage, verifier is encrypted and purged on terminal
  finalization, and raw code/verifier never reaches browser output or logs;
- cookie-less GET performs zero RLS/DB/upstream work before the session-backed
  POST hop;
- redirect URI and post-connect redirect checks fail closed;
- list/revoke and UI preserve `revoked` versus `revocation_pending`;
- `AWAITING_REAUTH` supports reauthorize and resume;
- all mandatory UI states, focus, live announcements, and axe checks pass;
- PostgreSQL custody scenarios 6 and 7 pass with scenarios 1-5 and 8;
- no P9 addition contains `any` or a type assertion; and
- all commands in section 11 pass, including `git diff --check`.
