# Phase P7 Implementation Plan: Complete Broker Credential and Connection Routes

## 1. Purpose and scope

This is the standalone implementation specification for
**`### Phase P7: Complete Broker Credential and Connection Routes`** in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P7 completes the workload-private HTTP broker surface without changing the
frozen P0 protocol. It must satisfy:

- `ADR-021`: verified tenant/principal binding, anti-substitution, and isolated
  broker composition;
- `ADR-024`: the short-lived `TokenBrokerWireLease` returned by
  `POST /internal/v1/tokens/exchange` and its secret-envelope boundary;
- `ADR-027`: Backstage-hosted consent with broker-only callback exchange and
  credential custody;
- `REQ-008`: centralized secret-free redaction and fail-closed boundary behavior;
- `REQ-012`: append-only, attributed, fail-closed audit intake;
- `REQ-432`: consent binding and callback validation;
- `REQ-642`: self-service owned-connection listing and honest disconnect state;
  and
- every P7 checklist item in `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

This planning change authorizes **only** creation of this file. The P7
implementation is a later change. It must not amend:

- `packages/token-broker-client/test-fixtures/v1`;
- the P0 wire response schemas;
- `@ai-crew-suite/token-broker-client` package exports;
- the package ownership boundaries established by P0-P6; or
- existing P8 admin, P9 browser OAuth, P10 UI, or P11 compatibility work.

P7 may add internal implementation and test files, may add narrowly scoped
runtime storage contracts, and may add a broker-owned migration needed for
pending revocation. It must not move Express, PostgreSQL, or provider behavior
into portable runtime/client packages.

## 2. Frozen route contract

The implementation shall treat
`packages/token-broker-client/test-fixtures/v1/fixture-manifest.json` and the
golden fixture files beneath that directory as immutable protocol evidence.
Fixture SHA-256 values must not be recomputed by implementation code or changed
as a convenience to make route tests pass.

| Route | Success | Denial/partial result | Frozen fixtures |
| --- | --- | --- | --- |
| `POST /internal/v1/tokens/exchange` | `200 { status: 'granted', lease: TokenBrokerWireLease }` | `404 connection_unavailable`; `409 access_lost` | `exchange/granted.response.json`, `exchange/denied-binding.response.json`, `exchange/access-lost.response.json` |
| `POST /internal/v1/connections/lookup` | singular five-field binding projection | `404 connection_unavailable` | `lookup/owned.response.json`, `lookup/denied.response.json` |
| `POST /internal/v1/connections/verify-reauth` | `200 verified/not_completed/account_mismatch`; `403 access_revoked` | `404 connection_unavailable` for nonexistent/unauthorized/unavailable custody | all four `verify-reauth/*.response.json` fixtures |
| `POST /internal/v1/connections/list` | `200 { connections: ConnectionSummary[] }` | `404 connection_unavailable` | `list/response.json`, `list/denied.response.json` |
| `POST /internal/v1/connections/revoke` | `200 revoked`; `202 revocation_pending` | `404 connection_unavailable` | `revoke/revoked.response.json`, `revoke/revocation-pending.response.json`, `revoke/denied.response.json` |
| `POST /internal/v1/oauth/exchange-callback` | `200 completed metadata` | `403 oauth_callback_denied`; `409 exchange_in_progress` | all `oauth-exchange-callback/*.response.json` fixtures |

The exact granted response is:

```json
{
  "status": "granted",
  "lease": {
    "protocolVersion": "1",
    "issuedAtUtc": "...",
    "expiresAtUtc": "...",
    "accessToken": "...",
    "tokenType": "...",
    "destinationOrigin": "...",
    "grantedScopes": ["..."]
  }
}
```

The lookup success response is not a list and contains exactly:

```ts
{
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status: ConnectionStatus;
}
```

It must never contain `providerAccountId`, custody, token, scope, generation,
KEK, or other secret/state fields.

The list summary is the closed
`ConnectionSummary` shape already exported through
`packages/workflow-core/src/governance/broker-contracts.ts`:

```ts
{
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly standing: 'user' | 'service' | 'service+actor';
  readonly status: ConnectionStatus;
  readonly providerAccountDisplay: string;
  readonly grantedScopes: readonly string[];
  readonly lastUsedAtUtc: string;
}
```

## 3. Live P0-P6 baseline

### 3.1 Broker composition and routes

`apps/token-broker/src/main.ts` currently exports:

- `TokenBrokerRuntimeConfig`;
- `TokenBrokerWorkloadAuthenticator`;
- `classifyTokenBrokerRouteFailure(...)`;
- `validateTokenBrokerRuntimeConfig(...)`;
- `createTokenBrokerApp(...)`; and
- `startTokenBroker(...)`.

`apps/token-broker/src/index.ts` currently re-exports `./main.js`.

`createTokenBrokerApp(...)` currently:

1. validates server tokens and optional mTLS authenticator composition;
2. derives `PostgresCredentialStore` from
   `@ai-crew-suite/storage-postgres/broker` or injected `CredentialStore`;
3. accepts either an already-composed `BrokerRuntime` or `runtimeOptions`;
4. installs `express.json({ limit: '64kb' })` globally;
5. registers `/healthz`;
6. registers:
   - `POST /internal/v1/tokens/exchange`;
   - `POST /internal/v1/connections/lookup`;
   - `POST /internal/v1/connections/verify-reauth`;
   - `POST /internal/v1/admin/credentials/revoke`; and
   - `POST /internal/v1/admin/credentials/rewrap`; and
7. finishes with one untyped secret-free error mapper.

Live route gaps are:

- exchange returns the legacy `{ status: 'granted', credential, expiresAt }`
  shape and serializes `lease.credential`, which is a redacted envelope rather
  than the P0 wire lease;
- lookup returns `{ connections }` and uses `404 CONNECTION_NOT_FOUND`;
- verify-reauth has no uniform 404 for the full unavailable matrix and can
  return `404 not_completed`;
- list, self-service revoke, and callback exchange are absent;
- route middleware does not set `Cache-Control: no-store` consistently;
- there is no global P7 route admission guard, timing floor, or correlation
  mapper; and
- `startTokenBroker(...)` calls `createTokenBrokerApp(...)`.

P7 must rename the canonical helper to `createTokenBrokerHttpApp(...)`. A
backward-compatible `createTokenBrokerApp(...)` wrapper may remain, but it must
carry an explicit `@deprecated` JSDoc tag stating that P11 removes it. All
production code, including `startTokenBroker(...)`, must use the new name.

### 3.2 Runtime exports and engine

`packages/token-broker-runtime/src/composition.ts` currently exports:

```ts
export interface BrokerRuntimeOptions
export interface BrokerRuntime
export function createBrokerRuntime(options: BrokerRuntimeOptions): BrokerRuntime
```

The returned runtime is exactly `{ engine, tokenBroker }` and the engine is an
instance of `TokenBrokerEngine`.

`TokenBrokerEngine` currently exports:

```ts
public async acquire(
  intent: CredentialIntent,
  signal: AbortSignal,
): Promise<CredentialLease>
```

and:

```ts
public async revokeConnection(input: {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly reason: 'security_revoked' | 'admin_revoked';
}): Promise<void>
```

The second method is the P8 break-glass path, not the P7 self-service
upstream-revocation route. It must not be reused as though it performed
`BrokerCredentialProvider.revokeGrant(...)`; it currently only changes local
status and emits an audit event.

`TokenBrokerEngine` already owns:

- run-record, tenant, principal, standing, provider-instance, destination, and
  scope verification;
- `CredentialLease` creation with a private `SecretEnvelope`;
- generation-fenced refresh and custody decryption; and
- terminal `access_lost` classification.

P7 route code must call `engine.acquire(...)` rather than duplicate that logic.

The runtime root already exports the following P7 primitives:

- `encryptCredentialPayload(...)`;
- `decryptCredentialPayload(...)`;
- `encodeCanonicalEnvelopeAad(...)`;
- `ProviderInstanceRegistry`;
- `BrokerCredentialProvider`;
- `ProviderGrant`;
- `CredentialStore`;
- `connectionUnavailable(...)`;
- `appendBrokerDiagnostic(...)`;
- `SanitizedBrokerError`; and
- `AuditLogSink`.

### 3.3 Provider contracts

`packages/token-broker-runtime/src/contracts/provider.ts` already exposes:

```ts
export interface ProviderGrant
export interface AuthorizationCodeExchangeRequest
export interface RevokeGrantRequest
```

and the provider lifecycle methods:

```ts
exchangeCode(
  input: AuthorizationCodeExchangeRequest,
  signal: AbortSignal,
): Promise<ProviderGrant>
```

```ts
revokeGrant(
  input: RevokeGrantRequest,
  signal: AbortSignal,
): Promise<'revoked' | 'already_revoked' | 'unsupported'>
```

`packages/token-broker-providers/src/oauth2/provider.ts` implements
`OAuth2BrokerProvider.exchangeCode(...)` and `.revokeGrant(...)`. In particular:

- `exchangeCode(...)` already checks exact redirect equality, the `S256` PKCE
  policy, and requested-scope ceilings;
- provider HTTP requests already use the frozen provider-instance config and
  bounded operation deadlines; and
- `revokeGrant(...)` returns `unsupported` when no frozen revocation URL exists
  and throws for upstream timeout/failure.

P7 must compose these existing methods. It must not implement a second OAuth or
revocation client.

### 3.4 Current storage port

`packages/token-broker-runtime/src/contracts/storage.ts` currently defines:

```ts
export interface CredentialStore {
  upsertConnection(input: UpsertConnectionInput): Promise<UpsertConnectionResult>;
  getMetadata(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<ConnectionMetadata | undefined>;
  listBindingMetadata?(
    tenantRef: TenantRef,
    principal: PrincipalRef,
  ): Promise<readonly ConnectionBindingMetadata[]>;
  readSecret(
    tenantRef: TenantRef,
    connectionId: string,
  ): Promise<EncryptedCredentialRecord | undefined>;
  compareAndSwapSecret(
    record: EncryptedCredentialRecord,
    expectedGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  advanceCredentialGenerationFence?(
    tenantRef: TenantRef,
    connectorId: string,
    fenceGeneration: number,
  ): Promise<'ok' | 'conflict'>;
  setStatus(...): Promise<void>;
  purge(...): Promise<void>;
  acquireRefreshLease?(...): Promise<'acquired' | 'held'>;
  releaseRefreshLease?(...): Promise<void>;
  rewrapSecret?(...): Promise<'ok' | 'not_found'>;
}
```

`packages/storage-postgres/src/broker.ts` implements each current method. Its
`upsertConnection(...)`, `compareAndSwapSecret(...)`,
`advanceCredentialGenerationFence(...)`, and `purge(...)` each open their own
tenant transaction. Therefore the existing methods cannot atomically provide
the P7 callback or pending-revocation commits.

The P6 `connections` table has:

- `principal_kind`, `principal_id`;
- `provider_instance_id`;
- `provider_account_id`;
- `status`, `granted_permissions`, `generation`;
- `created_at_utc`; and
- `updated_at_utc`.

It does not currently have `last_used_at_utc`. For P7, the list projection
shall use `updated_at_utc` as the P6 fallback for `lastUsedAtUtc`; do not invent
an unsupported usage timestamp column in P7.

### 3.5 OAuth consent store

`packages/storage-postgres/src/w04.ts` exports
`OAuthConsentFlow`, `OAuthConsentFlowStore`, and
`PostgresOAuthConsentFlowStore`.

Its live methods are:

```ts
create(flow)
get(tenantId, principalId, stateHash)
claim({ tenantId, principalId, stateHash, leaseMs })
complete(flow, providerAccountId, resultingConnectionId?)
fail({ tenantId, principalId, stateHash, failureCode })
```

The PostgreSQL schema has `state_hash`, `claim_lease_expires_at_utc`,
`completed_at_utc`, `resulting_connection_id`, and `failure_code`. It does
not contain a P0 fixture `consentId` field or a pinned `redirect_uri`.

P7 must make the callback request and durable consent identity agree before the
route can be production-complete. The canonical change is:

1. add an opaque bounded `consent_id` to `OAuthConsentFlow`;
2. add the nullable/terminal-encryption `code_verifier_ciphertext` handling
   required by the P0 consent state contract, without ever adding raw verifier
   plaintext to `oauth_consents`;
3. add `redirect_uri`;
4. add exact store methods that accept `consentId`, not raw callback state, and
5. keep `state_hash` lookup only for platform-owned start/callback validation.

The broker's callback request is
`OAuthCallbackExchangeRequest` from
`packages/token-broker-client/src/oauth-callback-exchange-client.ts`; it has:

```ts
readonly tenantId: string;
readonly principalId: string;
readonly providerInstanceId: string;
readonly consentId: string;
readonly authorizationCode: string;
readonly codeVerifier: string;
readonly redirectUri: string;
readonly expectedProviderAccountId: string;
```

### 3.6 P1 client and platform lookup adapter

The P1 client already treats lookup as singular:

- `ConnectionBindingClient.lookupConnection(...)` parses the exact five-field
  projection from
  `packages/token-broker-client/src/connection-binding-client.ts`;
- `ConnectionManagementClient` already parses the P0 list/revoke result shapes;
- `OAuthCallbackExchangeClient` already targets the exact callback path and
  parses `completed`, `oauth_callback_denied`, and `exchange_in_progress`;
  and
- `HttpTokenBrokerClient` and `rehydrateCredentialLease(...)` already consume the
  exact nested `{ status: 'granted', lease }` response.

`plugins/platform-backend/src/auth/connection-bindings.ts` exports
`createTokenBrokerConnectionLookup(...)`. This is the current singular-client
adapter into the plugin's plural `ConnectionLookupPort`; it is not a raw
multi-row broker response adapter and must continue to require exact singular
results.

`plugins/platform-backend/src/token-broker-config.ts` still accepts
`connectionLookupUrl` with the explicit `P1 legacy ... remove ... in P11`
comment. P7 must not remove that compatibility key early. It is superseded as
the primary source of transport routing by canonical `baseUrl`, but remains a
P11-owned compatibility input.

## 4. P7 target composition API

### 4.1 Canonical helper

Add this canonical public signature in
`apps/token-broker/src/main.ts`:

```ts
export function createTokenBrokerHttpApp(
  options: TokenBrokerHttpAppOptions,
): express.Express
```

`TokenBrokerHttpAppOptions` shall contain, directly or through one nested typed
composition object:

- `config: TokenBrokerRuntimeConfig`;
- `pool` or an injected `CredentialStore`;
- `runStore`;
- `oauthConsentFlowStore`;
- `keyProtectionProvider`;
- `providers: BrokerCredentialProviderRegistry`;
- `providerInstances: ProviderInstanceRegistry`;
- `auditLogSink: AuditLogSink`;
- `clock: BrokerClock`;
- `runtimeOptions?: BrokerRuntimeOptions`;
- `runtime?: BrokerRuntime` only for compatibility injection;
- workload and break-glass authenticators; and
- P7 route policy values.

Canonical production composition shall pass `runtimeOptions` and let
`createTokenBrokerHttpApp(...)` call `createBrokerRuntime(...)`. Direct `runtime`
injection remains for typed unit tests but the helper must reject ambiguous
composition when both are supplied.

Retain:

```ts
/**
 * @deprecated Use createTokenBrokerHttpApp(...). Remove in Phase P11.
 */
export function createTokenBrokerApp(
  options: TokenBrokerHttpAppOptions,
): express.Express {
  return createTokenBrokerHttpApp(options);
}
```

`startTokenBroker(...)` and its test must call and assert
`createTokenBrokerHttpApp(...)`, never the compatibility name.

### 4.2 HTTP startup configuration

Keep the existing `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` behavior in
`apps/token-broker/src/start.ts`:

- absent: `30`;
- canonical decimal integer;
- `0..300`;
- reject malformed/out-of-range values before pool/provider I/O; and
- propagate the exact value to `createBrokerRuntime(...)`.

Add the following typed resolved startup values:

| Variable | Default | Closed range |
| --- | --- | --- |
| `TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES` | `64` | `1..1024` |
| `TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS` | `25` | `5..500` |
| `TOKEN_BROKER_OAUTH_CLAIM_LEASE_MS` | `30000` | `1..300000`, and no greater than consent expiry |
| `TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION` | required | bounded operator key version |
| `TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64` or resolved secret-store equivalent | required in broker custody mode | canonical 32-byte key |

Parsing must occur before database, provider, KMS, or listener readiness. The
audit HMAC key is a broker secret-boundary value only. It must never be read
from `app-config.yaml`, written to a package manifest, persisted in plaintext,
or echoed by validation errors.

Put env parsing in a new
`apps/token-broker/src/http-startup-config.ts` file so Express construction is
not responsible for raw `process.env` access. Add no new external dependency.

### 4.3 Internal route middleware

Use an internal-route router mounted at `/internal/v1`. The router, in order,
shall:

1. set `Cache-Control: no-store` for every response, including middleware
   failures;
2. parse only `application/json` with the existing `<= 64 KiB` ceiling and
   prototype-key/unknown-field validation delegated to route-specific parsers;
3. authenticate workload identity before tenant or principal-dependent work;
4. acquire one shared in-flight permit for every token, connection, or
   callback-exchange route; and
5. release the permit in `finally`.

Recommended source seam:

```ts
export interface InternalRouteGuardOptions {
  readonly authenticateWorkload: TokenBrokerWorkloadAuthenticator;
  readonly maxConcurrentExchanges: number;
  readonly retryAfterSeconds: number;
}

export function createInternalRouteMiddleware(
  options: InternalRouteGuardOptions,
): readonly express.RequestHandler[]
```

If no permit is available, return `429`, a bounded `Retry-After` header, and a
closed `{ code: 'BROKER_CAPACITY_SATURATED' }` body. No SQL, provider, or KMS
call may occur. A not-yet-ready guard/runtime may return `503` with a distinct
closed body, but must not be used for ordinary saturation. Test permit release
on success, validation rejection, thrown provider error, client disconnect,
and audit failure.

`express.json(...)` must be mounted on the internal router, not as an unrelated
global policy. The health endpoint does not require a JSON body.

## 5. Central error, denial, and redaction policy

### 5.1 Route result mapper

Create a typed central mapper in a new
`apps/token-broker/src/route-errors.ts`. It must handle:

1. `connection_unavailable` for lookup, exchange, verify-reauth, and revoke;
2. exchange `access_lost`;
3. callback `oauth_callback_denied` and `exchange_in_progress`;
4. KMS queue saturation and upstream capacity saturation;
5. invalid request bodies;
6. unauthenticated workload calls;
7. audit intake failure; and
8. all unclassified errors.

The public uniform denial is exactly:

```json
{ "status": "denied", "reason": "connection_unavailable" }
```

and its status is `404`.

The route layer shall never return:

- SQL text;
- exception text;
- stack traces;
- key IDs/versions;
- provider response bodies;
- provider account IDs;
- tokens, verifier, code, or ciphertext; or
- diagnostic class names beyond the intentionally closed HTTP error body.

For an unclassified error, allocate a `randomUUID()` `errorRef`, emit one
sanitized audit/error record containing only the bounded classification and
reference, and return:

```json
{ "code": "INTERNAL_ERROR", "errorRef": "..." }
```

with status `500`. If the mandatory diagnostic sink itself fails, the response
still remains closed and secret-free. Do not log the original error through
`console`, Express, a provider logger, or an error middleware default.

### 5.2 Constant timing floor

The mapper must enforce
`TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS` (default `25ms`, range `5..500ms`) from
the beginning of each complete denied route path, not just immediately before
`response.json(...)`.

Use a monotonic source:

```ts
export interface UniformDenialTimer {
  readonly startedAtMs: number;
  readonly floorMs: number;
}
```

with a helper:

```ts
export async function waitForUniformDenialFloor(
  startedAtMs: number,
  floorMs: number,
  now: () => number = performance.now,
): Promise<void>
```

Do not vary the floor based on missing, cross-tenant, cross-principal, key
unavailable, or malformed-secret outcome. The floor is applied only to the
four route denials. Compare timed outcomes by a bounded test tolerance, not by
requiring equal sub-millisecond durations.

### 5.3 Keyed non-PII audit attribution

Create `apps/token-broker/src/audit-attribution.ts` with explicit typed
helpers:

```ts
export interface BrokerAuditHmacConfig {
  readonly key: Uint8Array;
  readonly keyVersion: string;
}

export interface BrokerPrincipalAuditEvidence {
  readonly principalHash: string;
  readonly auditHmacKeyVersion: string;
}

export function brokerPrincipalAuditEvidence(
  config: BrokerAuditHmacConfig,
  canonicalPrincipalRef: string,
): BrokerPrincipalAuditEvidence
```

`principalHash` must be the lowercase hex of
`HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)`. Do not include the
raw principal, `providerAccountId`, email, entity ref, access token, refresh
token, code, verifier, client secret, or ciphertext in audit payloads.

Mandatory exchange, unwrap, refresh, revoke, callback, and route-denial events
must be accepted by `AuditLogSink` before the mutation can complete or a `2xx`
response can be sent. A sink failure is an error, never a downgraded warning or
success-shaped fallback.

## 6. Route-by-route implementation

### 6.1 `POST /internal/v1/tokens/exchange`

Keep the existing input validator and `engine.acquire(intent, signal)` call.
After a granted result:

1. synchronously consume the private `SecretEnvelope` projection through the
   approved `consumeSecretEnvelope(...)` API, using `lease.credential.boundOrigin`;
2. construct the P0 closed `TokenBrokerWireLease`;
3. use `protocolVersion: '1'`;
4. use the broker clock at the successful transport grant as `issuedAtUtc`;
5. use `lease.expiresAt.toISOString()` as `expiresAtUtc`;
6. copy access token, token type, and scopes from the synchronous projection;
   ensure the projection never escapes the serializer; and
7. send exactly:

```json
{ "status": "granted", "lease": "TokenBrokerWireLease" }
```

Any `CredentialLease.status === 'denied'` result maps to the single `404`
`connection_unavailable` fixture. `access_lost` maps to `409` with exactly the
existing reason and `connectionId`. Invalid intent remains `400`, and workload
authentication remains `401`.

The serializer must live in a small `apps/token-broker/src/wire-lease.ts`
helper with an explicit grant input, not in the client package or the
portable runtime:

```ts
export function serializeTokenBrokerWireLease(
  lease: Extract<CredentialLease, { readonly status: 'granted' }>,
  destinationOrigin: string,
  issuedAt: Date,
): TokenBrokerWireLease
```

This helper must reject mismatched bound origins and never return the
`SecretEnvelope` object.

### 6.2 `POST /internal/v1/connections/lookup`

Validate one exact object with:

- `tenantRef`;
- `principal`; and
- `connectionIds: string[]`.

Keep the current tenant and principal validation before database access. The
array must be non-empty, unique, and bounded. The P0 fixture contains one ID.
The canonical P0 contract is singular; if more than one ID is admitted, the
route must select exactly one only after proving every requested ID resolves to
the same authorized owner. Safer P7 behavior is to require exactly one ID for
protocol v1 and return `400` for more than one. The client port currently uses
the field as an array but must continue to send one authoritative ID in normal
run admission.

Use `CredentialStore.listBindingMetadata(tenantRef, principal)`, assert every
returned row's `tenantRef` and `principal`, find the requested ID, and return
the exact singular projection. Never return `{ connections }`.

Missing, cross-tenant, cross-principal, provider mismatch, and unavailable
metadata all use the central `404` denial and timing floor. A missing optional
`listBindingMetadata` capability is a `503` server/readiness failure, not a
successful empty list and not an existence signal.

### 6.3 `POST /internal/v1/connections/verify-reauth`

Retain the current run-binding checks but normalize the route result matrix:

- `200 { outcome: 'verified' }`;
- `200 { outcome: 'not_completed' }`;
- `200 { outcome: 'account_mismatch' }`; and
- `403 { outcome: 'access_revoked' }`.

The following are `404 connection_unavailable`, after the uniform floor:

- current run missing;
- run tenant/principal mismatch;
- connection metadata absent;
- metadata tenant/principal mismatch;
- DEK/KEK/secret-record unavailable; and
- the requested connection is not owner-visible.

The following remain a valid `not_completed` result only after owner
visibility is proved:

- binding/provider standing incomplete;
- consent flow incomplete/expired;
- scope ceiling not met; or
- a completed consent is not yet reflected in metadata.

The flow/provider-account comparison must happen only after the run and
connection ownership checks. Never emit `providerAccountId` into the HTTP
response or route diagnostic.

### 6.4 `POST /internal/v1/connections/list`

Add a `listOwnedConnectionSummaries(...)` storage operation rather than reading
broker rows with route-owned SQL. The runtime contract should use the
following exact type:

```ts
export interface OwnedConnectionSummaryMetadata {
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly principalKind: 'user' | 'service';
  readonly status: ConnectionStatus;
  readonly providerAccountId: string | undefined;
  readonly grantedPermissions: readonly string[];
  readonly lastUsedAtUtc: string;
}
```

and:

```ts
listOwnedConnectionSummaries?(
  tenantRef: TenantRef,
  principal: PrincipalRef,
): Promise<readonly OwnedConnectionSummaryMetadata[]>;
```

`PostgresCredentialStore` maps `updated_at_utc` to `lastUsedAtUtc` until a
later phase explicitly adds `last_used_at_utc`. It must select only the owner
scope and only metadata needed for the projection.

The route derives:

- `standing = principal.kind` (`'user'` or `'service'`);
- `grantedScopes = grantedPermissions`;
- a masked `providerAccountDisplay`; and
- canonical UTC `lastUsedAtUtc`.

For parity with `list/response.json`, implement a deterministic
`maskProviderAccountId(...)` helper. It may retain at most the first 17
display-safe ASCII characters and append U+2026 (`…`); it must never retain or
return the complete raw value. If the raw value is too short to mask safely,
return only `…`. The raw value may be used only inside the storage-to-mask
helper call and must never be included in a serialized object, closure,
error, or log.

The response contains only `{ connections }`. A storage identity mismatch is a
sanitized `503` configuration failure. No owned rows is a valid `200` empty
list, because P0 self-service listing is collection enumeration for the
authenticated owner. The frozen `404 list` fixture is retained for the
malformed/unauthorized owner context outcome required by the uniform client
contract.

### 6.5 `POST /internal/v1/connections/revoke`

Validate `{ tenantRef, principal, connectionId }`, authenticate the workload,
and reject blank/overlong/untrimmed fields before I/O.

The exact self-service algorithm is:

1. read `getMetadata(tenantRef, connectionId)`;
2. require an exact tenant and principal match; otherwise send the uniform 404;
3. resolve the frozen `ProviderInstanceRegistry` config and provider;
4. read and validate the encrypted secret;
5. decrypt only the access token inside a bounded callback/operation scope;
6. invoke `revokeGrant(...)` with the exact `tenantRef`, `principal`,
   provider instance, access token, and `connectionId`;
7. treat `revoked` and `already_revoked` as verified upstream success;
8. treat `unsupported`, thrown provider error, abort, or timeout as pending;
9. append the mandatory HMAC-attributed, non-PII audit event and fail if intake
   does not durably accept it;
10. atomically purge `credential_refresh_lease`, `credential_payloads`, and the
    owner-verified `connections` row;
11. for pending upstream work, atomically insert durable retry state;
12. return `200 { status: 'revoked', connectionId }` only for verified upstream
    revocation plus purge commit; and
13. return
    `202 { status: 'revocation_pending', connectionId, retryable: true }`
    for every unresolved upstream result after local custody purge commit.

Add this runtime-store contract:

```ts
export type ConnectionRevocationFinalState =
  | { readonly outcome: 'revoked' }
  | {
      readonly outcome: 'revocation_pending';
      readonly pendingReason:
        | 'upstream_failed'
        | 'upstream_timeout'
        | 'unsupported';
      readonly principalHash: string;
      readonly auditHmacKeyVersion: string;
    };

export interface ConnectionRevocationFinalizationInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly state: ConnectionRevocationFinalState;
}

purgeOwnedConnectionAfterRevocation(
  input: ConnectionRevocationFinalizationInput,
): Promise<'ok' | 'not_found' | 'owner_mismatch'>;
```

`purgeOwnedConnectionAfterRevocation(...)` must perform the owner check, custody
deletes, connection delete, and pending-state insert in one tenant transaction.
No `providerAccountId`, token, scope, or raw principal may be copied into the
pending state. The durable pending row must hold only:

- tenant;
- `connectionId`;
- `providerInstanceId`;
- bounded pending reason;
- non-PII `principalHash`;
- `auditHmacKeyVersion`;
- bounded timestamps/attempt metadata; and
- retryability.

Do not use `TokenBrokerEngine.revokeConnection(...)` for this route.

### 6.6 `POST /internal/v1/oauth/exchange-callback`

The P7 callback is a broker-internal custody exchange, not a browser route.
Implement the following exact order:

1. **Authenticate and bound the request.**
   - workload authentication first;
   - exact eight-field key set matching
     `OAuthCallbackExchangeRequest`;
   - request body `<= 64 KiB`;
   - `tenantId` and `principalId` nonblank, trimmed, bounded, and control-free;
   - `providerInstanceId` and `consentId` nonblank, trimmed, and bounded;
   - `authorizationCode` 1-2048 printable ASCII (`0x20..0x7e`);
   - `codeVerifier` 43-128 `[A-Za-z0-9._~-]+`;
   - `redirectUri` parsed as a canonical non-loopback-safe HTTP(S) URL with no
     userinfo; and
   - `expectedProviderAccountId` 1-256 after trim and with no C0/DEL control
     characters.
2. **Perform no hash, SQL, KMS, or provider call until validation succeeds.**
3. **Resolve and verify consent.**
   - look up the exact `(tenantId, principalId, consentId)` row through
     `OAuthConsentFlowStore`;
   - require `pending`, unexpired, exact `providerInstanceId`, exact
     `redirectUri`, exact requested identity binding, and expected account match;
   - atomically claim only `pending -> exchanging` with a bounded lease;
   - a live concurrent holder returns `409 { code: 'exchange_in_progress' }`;
   - no claim winner may be manufactured after an expired or stale
     `exchanging` lease; terminalize as `failed` with
     `exchange_lease_expired` and perform no upstream exchange.
4. **Resolve the frozen provider config.**
   - use `ProviderInstanceRegistry.resolveRequired(providerInstanceId)`;
   - require `configKind === 'broker-oauth2'`;
   - require `redirectUri === config.redirectUri` with exact JavaScript
     `===`, including scheme, host, port, path, and trailing slash;
   - require that the consent row's pinned redirect also equals the config;
   - reject Host and `X-Forwarded-Host` drift by never consulting those
     headers.
5. **Exchange upstream.**
   - resolve exactly the provider instance's `providerType`;
   - call `OAuth2BrokerProvider.exchangeCode(...)` with:
     `tenantRef`, principal, resolved provider config, `authorizationCode`,
     `codeVerifier`, the pinned `redirectUri`, requested consent scopes, and
     the expected provider account;
   - keep the token, verifier, code, and any provider body bounded to the
     provider package's existing operations.
6. **Fail closed on account/scope mismatch.**
   - if `grant.providerAccountId !== expectedProviderAccountId`, or the
     consent's pinned account is not equal, complete the flow as failed and
     return `403 { status: 'denied', reason: 'oauth_callback_denied' }`
     before any connection, payload, fence, or audit-success mutation;
   - reject granted scopes outside the frozen allowed/requested ceiling before
     encryption.
7. **Encrypt custody.**
   - look up the exact existing owner/provider/account identity;
   - generate a new connection ID only if none exists;
   - calculate `generation + 1`;
   - call `encryptCredentialPayload(...)`, which already generates a fresh
     32-byte CSPRNG DEK and 12-byte CSPRNG `payloadIv`, uses the canonical
     seven-field `KeyContext`, and zeroes plaintext buffers in `finally`.
8. **Append the mandatory HMAC audit event.**
   - it must be durable before the custody transaction;
   - it must contain only operation, connection/provider instance, generation,
     keyed principal attribution, and explicit key version;
   - an audit intake failure marks the flow failed where possible, performs no
     custody write, and returns a sanitized failure.
9. **Commit custody atomically.**
   - upsert/reconnect `connections` at `generation + 1`;
   - upsert `credential_payloads` at the same generation;
   - advance `connector_generation_fences` to the same generation; and
   - require all three to succeed in one tenant transaction with generation
     CAS.
10. **Finalize consent.**
    - `exchanging -> completed`;
    - set `completed_at_utc` and `resulting_connection_id`;
    - clear verifier custody, including
      `code_verifier_ciphertext = NULL`;
    - on upstream rejection, scope or account mismatch, mark
      `exchanging -> failed`, set a bounded sanitized failure code, and clear
      verifier custody;
    - never transition a consumed code back to `pending`.
11. **Return only:**

```json
{
  "status": "completed",
  "connectionId": "...",
  "providerInstanceId": "...",
  "generation": 2,
  "grantedScopes": ["repo:read"]
}
```

The completed response must contain none of:

- `accessToken`;
- `refreshToken`;
- `authorizationCode`;
- `codeVerifier`;
- `expectedProviderAccountId`;
- ciphertext;
- wrapped DEK;
- KEK metadata; or
- provider response payload.

Add this exact storage contract:

```ts
export interface OAuthCallbackCustodyCommit {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
  readonly grantedPermissions: readonly string[];
  readonly status: 'connected';
  readonly expectedGeneration: number;
  readonly encryptedCredential: EncryptedCredentialRecord;
}

commitOAuthCallbackCustody(
  input: OAuthCallbackCustodyCommit,
): Promise<
  | { readonly status: 'committed'; readonly generation: number }
  | { readonly status: 'conflict' }
>;
```

`expectedGeneration` is the persisted generation before the callback; the
encrypted record and committed connection must both use exactly
`expectedGeneration + 1`.

Also add a non-mutating exact-identity read:

```ts
getConnectionMetadataByIdentity(input: {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly providerAccountId: string;
}): Promise<ConnectionMetadata | undefined>;
```

Do not construct these inputs with type assertions in app or tests.

## 7. P7 storage and migration requirements

### 7.1 Shared OAuth consent metadata

Update `packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql`
and `PostgresOAuthConsentFlowStore` so the frozen callback request has a stable
durable identity:

- bounded `consent_id`;
- bounded canonical `redirect_uri`;
- terminal-safe verifier ciphertext/clear operation; and
- exact tenant/principal/consent lookup indexes.

The schema must keep `state_hash` and raw verifier custody separate. It must not
store raw `state`, authorization code, access token, refresh token, OAuth
client secret, or raw PKCE verifier.

Extend `OAuthConsentFlow` and `OAuthConsentFlowStore` with typed consent-ID
variants. Keep old state-hash methods as P1/P11 compatibility only if the
platform start route still calls them; mark those seams for P11 removal rather
than deleting them in P7.

Change atomic claim semantics so the SQL winner is:

```sql
UPDATE oauth_consents
SET status = 'exchanging',
    claim_lease_expires_at_utc = now() + bounded_lease
WHERE tenant_id = $1
  AND principal_id = $2
  AND consent_id = $3
  AND status = 'pending'
  AND expires_at_utc > now()
RETURNING *;
```

A stale `exchanging` lease is terminalized as failed
`exchange_lease_expired`; it is never reclaimed for a second upstream code
exchange.

### 7.2 Broker-owned pending revocation state

Add a broker-owned migration, for example
`apps/token-broker/migrations/002_route_lifecycle.sql`.

It shall:

1. create a tenant-RLS pending-revocation table with a primary key on
   `(tenant_id, connection_id)`;
2. allow only bounded reason/status/timestamps and non-PII keyed principal
   attribution;
3. forbid a raw provider account, token, or encrypted custody payload in the
   table;
4. grant the runtime broker role only the exact pending-row and OAuth consent
   transition privileges required by P7;
5. preserve P6's prohibition on application-role custody access; and
6. be replay-safe.

Do not add pending state to `connections` as a fake connected account. The
custody connection is intentionally purged while pending upstream evidence is
retained in a separate broker-owned table.

### 7.3 Database privilege verification

Update `apps/token-broker/src/database-privileges.ts` to:

- require P7 pending-state table privileges;
- require narrowly reviewed `UPDATE` privileges needed for OAuth consent
  terminal transitions; and
- retain the P6 prohibition on broad unrelated `oauth_consents` DML.

The previous assumption that the broker has only `SELECT` on `oauth_consents`
must be updated only to the exact required transition columns. A broad
`UPDATE`, `INSERT`, or `DELETE` grant is not acceptable. Update
`apps/token-broker/src/__tests__/database-privileges.test.ts` accordingly.

## 8. `plugins/platform-backend` P1 compatibility disposition

No P11 removal is allowed in P7.

Required checks/adjustments:

1. `plugins/platform-backend/src/auth/connection-bindings.ts`
   - keep `createTokenBrokerConnectionLookup(...)` as the singular-client to
     plugin-port adapter;
   - update its tests to prove it consumes a singular P0 projection and does
     not reinterpret `{ connections: [...] }`;
   - retain mapping of uniform denial to
     `ConnectionBindingResolutionError(404, 'CONNECTION_NOT_FOUND')` at the
     public run-admission boundary;
   - do not expose provider account or custody metadata.
2. `plugins/platform-backend/src/token-broker-config.ts`
   - retain `connectionLookupUrl` as the explicitly P11-marked compatibility
     key;
   - ensure canonical `baseUrl` remains preferred;
   - do not change the route suffix or create a second lookup endpoint.
3. `plugins/platform-backend/src/__tests__/token-broker-config.test.ts`
   and `auth/__tests__/connection-bindings.test.ts`
   - prove legacy config and canonical singular lookup still compose;
   - do not add a new P7 package dependency.

If an additional P1 adapter outside these two files is introduced by an
intervening change, it must be removed only if it has no remaining API seam
and its P11 comment explicitly identifies replacement by the P0 singular
lookup route. Do not perform P11 compatibility cleanup as opportunistic P7
work.

## 9. File-by-file implementation specification

### `apps/token-broker/src/main.ts`

- rename canonical helper to `createTokenBrokerHttpApp(...)`;
- define `TokenBrokerHttpAppOptions`;
- call `createBrokerRuntime(...)` from canonical `runtimeOptions`;
- retain a deprecated wrapper;
- mount the `internal/v1` guarded router;
- register all six P7 routes;
- keep admin routes separate and unchanged except for shared secret-free
  middleware;
- remove legacy exchange/lookup response construction;
- use `startTokenBroker(...)` with the canonical helper;
- pass `providers`, `providerInstances`, `keyProtectionProvider`, `auditLogSink`, `clock`, and `oauthConsentFlowStore` explicitly; and
- install the centralized error middleware last.

### `apps/token-broker/src/index.ts`

- continue exporting the main package entrypoint;
- prove both `createTokenBrokerHttpApp` and deprecated
  `createTokenBrokerApp` are present in the declaration output.

### `apps/token-broker/src/start.ts`

- parse P7 env values before opening the pool;
- retain expiry skew default/range;
- propagate concurrency and denial-floor values;
- resolve the audit HMAC key from broker secret configuration;
- construct `runtimeOptions` once and pass it to the HTTP helper through
  `startTokenBroker(...)`;
- close the pool on all startup failures; and
- keep loopback/private listener behavior.

### `apps/token-broker/src/http-startup-config.ts` (new)

- own P7 env parsing only;
- use canonical decimal syntax;
- enforce all closed ranges;
- reject/clear invalid audit key material;
- return frozen configuration objects; and
- contain no Express, SQL, or provider I/O.

### `apps/token-broker/src/internal-route-middleware.ts` (new)

- own auth, 64 KiB JSON, `no-store`, and the shared admission guard;
- return `429` plus bounded `Retry-After` with no downstream work;
- release permits in `finally`;
- expose no counters or permit details in responses.

### `apps/token-broker/src/route-errors.ts` (new)

- own exact route error mappings;
- own the floor timer helper and `errorRef`;
- use only typed, closed diagnostics;
- never include raw causes; and
- never silently swallow audit-diagnostic failure.

### `apps/token-broker/src/wire-lease.ts` (new)

- serialize the exact seven-field `TokenBrokerWireLease`;
- use the private envelope projection synchronously;
- assert destination binding;
- ensure `issuedAtUtc < expiresAtUtc`; and
- return only JSON-safe fields.

### `apps/token-broker/src/audit-attribution.ts` (new)

- own versioned keyed HMAC attribution;
- reject invalid key lengths/key versions before audit; and
- expose no key material after composition.

### `apps/token-broker/src/connection-list.ts` (new)

- validate list input;
- call `listOwnedConnectionSummaries(...)`;
- mask provider account values;
- map exact P0 summaries; and
- own no SQL.

### `apps/token-broker/src/connection-revocation.ts` (new)

- own self-service revoke orchestration;
- hold decrypted access-token bytes only for the provider call;
- normalize provider success/failure/timeout/unsupported;
- invoke mandatory audit before local finalization;
- invoke the atomic store finalization method; and
- return exact `200`/`202` fixture shapes.

### `apps/token-broker/src/oauth-callback-exchange.ts` (new)

- validate the exact eight-field P1 callback payload;
- verify consent/claim and pinned provider config;
- invoke `exchangeCode(...)`;
- enforce account and scope match;
- call `encryptCredentialPayload(...)`;
- commit callback custody and consent finalization;
- scrub all secret values in errors and audit; and
- return exact completed metadata.

### `apps/token-broker/migrations/002_route_lifecycle.sql` (new)

- create broker-owned pending-revocation state;
- grant only exact OAuth transition and pending-state privileges;
- enable/force tenant RLS;
- reject/omit raw account and credential fields; and
- replay cleanly after `001_broker_custody.sql`.

### `packages/token-broker-runtime/src/contracts/storage.ts`

Add exactly the P7 contract types and methods described above:

- `OwnedConnectionSummaryMetadata`;
- `listOwnedConnectionSummaries?`;
- `OAuthCallbackCustodyCommit`;
- `commitOAuthCallbackCustody`;
- `getConnectionMetadataByIdentity`;
- `ConnectionRevocationFinalState`;
- `ConnectionRevocationFinalizationInput`; and
- `purgeOwnedConnectionAfterRevocation`.

Do not add Express, PostgreSQL, or provider implementation imports.

### `packages/token-broker-runtime/src/index.ts`

Export only the new public types required by `apps/token-broker` and
`packages/storage-postgres`. Do not make route implementation details package
public.

### `packages/storage-postgres/src/broker.ts`

Implement:

- owner-scoped summary reads;
- exact identity reads;
- atomic OAuth callback custody commit; and
- atomic revoke purge/pending-state finalization.

Reuse `inTenantTransaction(...)`, P6 timeout options, tenant RLS, and existing
envelope validation. Do not call
`upsertConnection(...)`, `compareAndSwapSecret(...)`, and
`advanceCredentialGenerationFence(...)` sequentially from separate P7
transactions.

### `packages/storage-postgres/src/w04.ts`

- add consent ID and pinned redirect fields;
- expose consent-ID lookup/claim/finalization;
- add bounded verifier-clear behavior;
- prevent stale-lease reclaim;
- preserve sanitized terminal failure codes; and
- retain state-hash methods only for the P1/P11 compatibility seam.

### `packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql`

- add replay-safe consent metadata columns/indexes;
- pin redirect/consent identity;
- retain the state-hash primary/unique protection;
- store no raw secret callback material;
- preserve backward migration of existing rows or fail with a clear
  operator-verifiable migration error; and
- do not move broker-only custody DDL into shared storage.

### `apps/token-broker/src/database-privileges.ts`

- extend role verification for the exact P7 pending state and callback
  transition grants; and
- continue rejecting application-role custody or broad broker grant escalation.

### `apps/token-broker/src/__tests__/main.test.ts`

Replace legacy aggregate expectations and add route-level coverage for:

- exact exchange/lookup/verify/list/revoke/callback fixture parity;
- singular lookup;
- `Cache-Control: no-store`;
- 64 KiB body bound;
- workload auth;
- no downstream work on invalid callback input or admission saturation;
- all route denial timing floors; and
- secret-free error middleware.

Use typed helpers and explicit fixture parsers. Zero `any`; zero `as`.

### `apps/token-broker/src/__tests__/http-routes.test.ts` (new)

Make this the route table/golden fixture suite. Load every relevant JSON file
directly from
`packages/token-broker-client/test-fixtures/v1`; compare status and exact deep
equality.

### `apps/token-broker/src/__tests__/oauth-callback-route.test.ts` (new)

Cover positive callback, validation lower/upper bounds, redirect/config drift,
scope/account mismatch, claim race, stale lease, KMS failure, audit failure,
provider failure, and atomic commit conflict.

### `apps/token-broker/src/__tests__/revocation-route.test.ts` (new)

Cover:

- `revoked`;
- `already_revoked -> 200`;
- `unsupported -> 202`;
- provider failure -> 202;
- timeout/abort -> 202;
- local purge commit required in both final states;
- local purge failure never `2xx`;
- pending row durability; and
- audit failure never `2xx`.

### `apps/token-broker/src/__tests__/start.test.ts`

Add exact assertions for skew, concurrency, timing floor, audit HMAC key, and
`createTokenBrokerHttpApp` composition. Existing secret-canary startup tests
must remain.

### `packages/storage-postgres/src/__tests__/broker-custody.test.ts`

Extend typed scripted-SQL tests for:

- summary metadata only;
- masked-account input is not produced by storage;
- exact-identity read;
- callback connection/payload/fence in one transaction;
- all callback writes share expected `generation + 1`;
- owner/pending revoke purge in one transaction;
- pending row has no raw account/principal/token; and
- conflicts leave no partial row.

### `packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts`

Extend tests for:

- consent ID lookup and claim;
- redirect pin;
- one pending winner;
- `in_progress`;
- terminal stale-lease expiration;
- no stale `exchanging -> exchanging` re-claim;
- exact terminal state and verifier clear; and
- account/scope/connector mismatch before any custody call.

### `packages/token-broker-client/src/oauth-callback-exchange-client.ts`

Tighten client-side request validation to the same P1 closed bounds as the
server, especially all IDs and exact key count. Do not change the frozen
fixtures or route names.

### `eslint.config.mjs`

Extend the phase type-safety rule to all P7 production and test paths:

```text
apps/token-broker/src/__tests__/**/*.ts
apps/token-broker/src/**/*.ts
packages/storage-postgres/src/__tests__/**/*.ts
```

Configure production code under `src/**` so that `__tests__/**` are excluded and
the role override strictly forbids all `any` types and type assertions
(`TSAsExpression` and `TSTypeAssertion`, including `as` and angle-bracket
casts). Boundary parsing and narrowing must use `unknown` type guards.

Configure test code under `__tests__/**` to strictly forbid `any`, prefer
`satisfies`, typed fakes, and type guards, and allow explicit type assertions
only where strictly necessary and permitted by ESLint.

The rule must retain:

```js
'@typescript-eslint/no-explicit-any': 'error'
```

and reject both:

- `TSAsExpression`; and
- `TSTypeAssertion`.

Do not globally disable either rule or weaken the production or test policy.
Rename the P6-only configuration variable only if all existing file coverage
remains unchanged.

### `.dependency-cruiser.cjs`

No package dependency should be added. Preserve:

- runtime cannot import provider implementations, storage, Express, or
  PostgreSQL;
- providers cannot import app/storage/client;
- only `apps/token-broker` composes storage broker, providers, KMS, and Express;
  and
- `storage-postgres/broker` remains broker-app-only.

If the new migration file is inspected by a future rule, it must remain under
`apps/token-broker/migrations/`, not a package public export.

### `scripts/check-token-broker-package-boundaries.mjs`

Do not widen package exports or allowed dependencies. The existing app is
already allowed to depend on storage, runtime, providers, KMS, and
workflow-core. New relative source files must stay under
`apps/token-broker/src`.

### Root `package.json`, `apps/token-broker/package.json`, and `tsconfig.json`

No P7 manifest dependency, script, export-map, or project-reference change is
expected. If implementation finds a missing dependency, stop and update the
plan rather than importing an undeclared package.

## 10. Required test matrix

### 10.1 Golden fixture parity

Use
`packages/token-broker-client/test-fixtures/v1` directly, not a copy.

The route suite must compare:

- request fixture to the actual outbound/client shape where applicable;
- exact response body deep equality;
- exact HTTP status;
- exact absence of unknown fields; and
- fixture manifest status for each operation.

Required P0 response cases:

1. exchange `granted`;
2. exchange `connection_unavailable`;
3. exchange `access_lost`;
4. lookup owned singular projection;
5. lookup denial;
6. verify `verified`;
7. verify `not_completed`;
8. verify `access_revoked`;
9. verify `account_mismatch`;
10. list success;
11. list denial;
12. revoke `200 revoked`;
13. revoke `202 revocation_pending`;
14. revoke denial;
15. callback completed;
16. callback denied; and
17. callback in progress.

### 10.2 Non-enumeration and timing

For every denied operation, compare:

- a missing ID;
- cross-tenant ID;
- cross-principal ID;
- DEK/KMS unavailable; and
- provider/SQL classified unavailable.

Assertions:

- identical status `404`;
- identical serialized body;
- identical relevant headers except transport-generated headers;
- elapsed time not below `TOKEN_BROKER_UNIFORM_DENIAL_FLOOR_MS`;
- no duration classification in audit payloads that can expose the path; and
- body/audit JSON contains no provider, key, SQL, or account detail.

### 10.3 Admission and request hardening

Test:

- 65th request at the default max is rejected before downstream I/O;
- configured limit boundaries `1` and `1024`;
- invalid `0`, `1025`, fractional, signed, or noncanonical values fail
  startup;
- permits release on every exit path;
- `Retry-After` is present and bounded on `429`;
- body at 64 KiB is admitted;
- body above 64 KiB returns a closed `413`;
- malformed JSON is `400`;
- unauthenticated workload calls are `401`; and
- every `/internal/v1/*` response is `no-store`.

### 10.4 Revocation fault matrix

| Upstream result | Local purge | HTTP result |
| --- | --- | --- |
| `revoked` | commits | `200 revoked` |
| `already_revoked` | commits | `200 revoked` |
| `unsupported` | commits | `202 revocation_pending` |
| throws | commits | `202 revocation_pending` |
| times out/aborts | commits | `202 revocation_pending` |
| any pending/success | fails | no `2xx`; sanitized failure |
| nonexistent/cross-owner | no downstream work | `404 connection_unavailable` |

Verify `revocation_pending` has no raw credential and remains retryable in
durable state.

### 10.5 Callback validation and security matrix

Test exact lower/upper bounds and invalid characters for every request field.
Instrument dependencies and assert invalid input occurs before:

- state/consent hashing;
- `OAuthConsentFlowStore` lookup/claim;
- database/KMS;
- provider exchange; and
- audit mutation that describes success.

Test:

- scheme, host, port, path, and trailing-slash redirect drift;
- consent redirect differs from provider config;
- spoofed `Host` and `X-Forwarded-Host`;
- non-HTTPS non-loopback token/JWKS/revocation endpoint;
- issuer mismatch;
- origin mismatch;
- DNS/private/link-local/metadata destination rejection through the existing
  provider HTTP guard;
- redirect responses rejected;
- bounded response read and timeout;
- stale claim terminalization without upstream exchange;
- concurrent second callback -> `409 exchange_in_progress`;
- account mismatch before any custody write;
- allowed-scope ceiling failure;
- KMS wrap failure with no partial connection/payload/fence;
- audit intake failure with no custody write or `2xx`; and
- generation conflict with no partial custody state.

### 10.6 Secret-redaction tests

Place recognizable canaries in:

- access token;
- refresh token;
- OAuth client secret;
- authorization code;
- PKCE verifier;
- provider account ID;
- raw principal;
- ciphertext/wrapped DEK; and
- synthetic provider/SQL error strings.

Assert the canaries appear in no:

- response body;
- `console` spy argument;
- Express error output;
- audit event;
- thrown user-visible error;
- pending revocation row; or
- list projection.

The callback completed response and audit evidence must be tested against the
P0 redaction fixtures. The exchange route's `accessToken` is deliberately
present only in the `TokenBrokerWireLease`; its surrounding errors/logs must
remain redacted.

### 10.7 Zero-`any`, zero-assertion tests

Production code under `src/**`, excluding `__tests__/**`, must strictly forbid
all `any` types and type assertions (`TSAsExpression` and `TSTypeAssertion`,
including `as` and angle-bracket casts). All boundary parsing and narrowing
must use `unknown` type guards.

Every P7-added or P7-modified test under `__tests__/**` must:

- use explicit interfaces for fakes;
- use generic Vitest mocks such as `vi.fn<FnType>()`;
- use `satisfies` for closed literal fixtures where narrowing is needed;
- use type guards and `Reflect` wherever possible instead of assertions;
- strictly forbid `any` and prefer typed fakes and narrowing;
- allow explicit type assertions only where strictly necessary and permitted by
  ESLint, and avoid `as any`, `as unknown as`, angle-bracket assertions, and
  `as const` type assertions where a declared literal type is possible; and
- leave no P7 `TSAsExpression` or `TSTypeAssertion` unless the explicit
  assertion exception applies and ESLint permits it.

## 11. Step-by-step execution order

1. Run all P6 and focused token-broker/storage/provider tests to establish a
   green baseline.
2. Add/extend the P7 typed storage and consent contracts in
   `packages/token-broker-runtime/src/contracts/storage.ts` and export only
   those types.
3. Add the replay-safe broker lifecycle migration and OAuth consent metadata
   migration; update the broker privilege verifier and its SQL tests.
4. Implement `PostgresCredentialStore` list/identity/callback/revocation
   transaction methods with typed scripted-SQL tests.
5. Implement consent-ID lookup, atomic claim, terminalization, and stale-lease
   behavior in `PostgresOAuthConsentFlowStore`.
6. Add P7 startup parsing for concurrency, timing floor, callback lease, and
   audit HMAC configuration; extend `start.test.ts`.
7. Add internal middleware, typed route error mapping, no-store handling,
   shared concurrency guard, and denial timing floor.
8. Add wire-lease serialization and align exchange to the frozen fixture.
9. Convert lookup to the exact singular projection and normalize verify-reauth
   outcome/unavailability mapping.
10. Implement list with masked summaries and exact storage projection.
11. Implement upstream self-service revoke plus atomic local purge/pending
    finalization.
12. Implement callback validation, atomic claim, provider config/redirect
    verification, provider exchange, account/scope validation, encryption,
    mandatory audit, atomic custody commit, and terminal flow state.
13. Update P1 callback client-side validation to match server bounds without
    changing fixtures.
14. Add the `plugins/platform-backend` canonical singular compatibility tests;
    retain `connectionLookupUrl` for P11.
15. Extend ESLint P7 test rules, then run targeted tests while dependencies are
    stable.
16. Run all search-and-removal checks below.
17. Run the P7 exit gate commands in the listed order and record only
    successful output in the implementation handoff.

## 12. Search-and-removal checks

Run these checks after implementation and before the exit gate.

### Legacy route shapes

```sh
rg "credential: lease\\.credential|expiresAt: lease\\.expiresAt|CONNECTION_NOT_FOUND|\\{ connections \\}" apps/token-broker/src/main.ts apps/token-broker/src
```

Expected result:

- no exchange legacy `credential`/`expiresAt` response;
- no singular lookup `{ connections }` projection; and
- no lookup-specific `CONNECTION_NOT_FOUND` response leaking from the broker.

Public plugin code may still use its own admission-level
`ConnectionBindingResolutionError(..., 'CONNECTION_NOT_FOUND')`.

### Canonical helper

```sh
rg "createTokenBroker(HttpApp|App)" apps/token-broker/src
```

Expected result:

- `createTokenBrokerHttpApp(...)` is the production/startup call;
- `createTokenBrokerApp(...)` exists only in its exported deprecated wrapper
  and compatibility tests.

### Secret-bearing response/log paths

```sh
rg "authorizationCode|codeVerifier|accessToken|refreshToken|ciphertext|wrappedDek|providerAccountId" apps/token-broker/src --glob '!src/__tests__/**'
```

Expected result:

- matches only in typed internal processing, serialization, validation, or
  encryption boundaries;
- no route `json(...)`, `console.*`, `Error(...)`, or audit event serializes
  them.

### P7 test type assertions

```sh
rg "\\bany\\b|\\sas\\s|<[^>]+>\\s*[A-Za-z_(]" apps/token-broker/src/__tests__ packages/storage-postgres/src/__tests__ --glob '*test.ts'
```

Review every hit manually. Test code strictly forbids `any`, prefers
`satisfies`, typed fakes, and type guards, and permits explicit type assertions
only where strictly necessary and permitted by ESLint. Production code under
`src/**`, excluding `__tests__/**`, strictly forbids all `any` types and type
assertions (`TSAsExpression` and `TSTypeAssertion`, including `as` and
angle-bracket casts); boundary parsing and narrowing must use `unknown` type
guards.

Expected result:

- test code has zero explicit `any` and no unapproved assertions;
- production code has zero explicit `any`, `TSAsExpression`, or
  `TSTypeAssertion`;
- test exceptions, if any, are strictly necessary and ESLint-permitted;
- incidental English or matcher text removed/renamed if it creates noise.

### Package and deep-import boundaries

```sh
rg "@ai-crew-suite/storage-postgres/broker" packages plugins apps --glob '!apps/token-broker/src/**' --glob '!**/__tests__/**'
rg "apps/token-broker/src/(main|private|routes)\\.|@ai-crew-suite/.+/(src|dist|private|routes)" packages plugins apps/token-broker
```

Expected result:

- no new broker storage consumer;
- no app source deep-path dependency; and
- no new provider/runtime/client implementation path.

### P11 compatibility

```sh
rg "P11|P1 legacy|connectionLookupUrl" plugins/platform-backend/src/token-broker-config.ts plugins/platform-backend/src/auth/connection-bindings.ts
```

Expected result:

- `connectionLookupUrl` remains explicitly marked for P11;
- the canonical singular lookup adapter remains a normal plugin seam; and
- no P11 removal was accidentally performed.

## 13. Exit verification commands

Run in this exact order after the implementation:

```sh
yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/storage-postgres typecheck
yarn workspace @ai-crew-suite/token-broker-providers typecheck
yarn workspace @ai-crew-suite/token-broker-runtime typecheck
yarn workspace @ai-crew-suite/token-broker-client typecheck
yarn workspace @ai-crew-suite/token-broker test:unit
yarn workspace @ai-crew-suite/storage-postgres test:unit
yarn workspace @ai-crew-suite/token-broker-providers test:unit
yarn workspace @ai-crew-suite/token-broker-runtime test:unit
yarn workspace @ai-crew-suite/token-broker-client test:unit
yarn workspace @ai-crew-suite/token-broker lint
yarn workspace @ai-crew-suite/storage-postgres lint
yarn lint
yarn depcruise
git --no-pager diff --check
```

If P7 changes root lint/typecheck inputs, rerun root checks with `--force` as
required by repository instructions:

```sh
yarn typecheck --force
yarn lint --force
```

Route, SQL, crypto, callback-exchange, secret-redaction, timing-floor,
concurrency, pending-revocation, and audit-fault-injection tests are part of the
exit gate, not follow-up work.

## 14. P7 completion criteria

P7 is complete only when all of the following are true:

1. production calls `createTokenBrokerHttpApp(...)`; the old name is only a
   deprecated P11 wrapper;
2. every P0 fixture route response is exactly matched by a live Express test;
3. exchange emits the nested seven-field wire lease;
4. lookup is singular and has no custody/secret/account fields;
5. verify-reauth uses the exact four-outcome matrix;
6. list emits only redacted P0 `ConnectionSummary` values;
7. revoke returns `200` only for verified upstream success plus committed purge
   and `202` only for unresolved upstream success plus committed purge;
8. nonexistent/cross-owner P7 IDs receive identical 404 bodies at the configured
   constant response-time floor;
9. callback exchange validates before I/O, pins redirect/config, claims once,
   verifies account/scope, encrypts with generation-bound AAD, atomically
   persists connection/payload/fence, terminalizes consent, and returns no
   secret;
10. mandatory audit intake is fail closed and uses versioned keyed HMAC
    principal attribution with no raw PII/account;
11. all internal routes are workload-authenticated, no-store, <=64 KiB, and
    share one bounded admission guard;
12. no package boundary, export-map, or custody ownership rule is widened;
13. the P1 `connectionLookupUrl` compatibility key remains for P11; and
14. every exit command in Section 13 succeeds, including `git diff --check`.
