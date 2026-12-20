# Phase P1 Implementation Plan: Extract and Harden the Safe Client Package

## 1. Purpose

This document is the standalone implementation specification for
**Phase P1: Extract and Harden the Safe Client Package** from
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P1 moves client-side Token Broker HTTP and extension behavior into
`@ai-crew-suite/token-broker-client`, hardens its trust boundaries, and wires
that package into the consumers that actually use it. P1 does not implement
broker custody, provider exchange, worker egress acquisition, broker persistence,
browser OAuth routes, or the broker server's remaining route migrations.

The implementation shall follow the normative P0 protocol and frozen fixtures in:

- `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`
- `packages/token-broker-client/test-fixtures/v1/`
- `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`
- `packages/workflow-core/src/governance/broker-contracts.ts`

## 2. P1 scope and non-goals

### In scope

1. Move `HttpTokenBrokerClient` out of `packages/capability-adapter/src/broker-client.ts`.
2. Add one wire-to-runtime conversion boundary:
   `rehydrateCredentialLease(wireLease: TokenBrokerWireLease)`.
3. Add a reusable hardened outbound JSON HTTP helper.
4. Add three responsibility-specific transports:
   - `ConnectionBindingClient`
   - `ConnectionManagementClient`
   - `OAuthCallbackExchangeClient`
5. Add protocol-generic `OAuth2AuthorizationBuilder`.
6. Expose the versioned `ExternalBrokerBundleV1` extension contract.
7. Parse and wire `aiCrewSuite.tokenBroker` client configuration in
   `plugins/platform-backend`.
8. Expose `tokenBrokerClientExtensionPoint` from `plugins/platform-backend`.
9. Add the `createExecutionWorker({ tokenBroker })` composition seam without
   changing existing `startExecutionWorker(config, ports)` callers.
10. Add exact unit and type-level tests for all P1 security and compatibility
    boundaries.
11. Add only real downstream package dependency and TypeScript project-reference
    edges.

### Explicitly out of scope

- P2 worker-to-`CapabilityGateway` lease acquisition wiring.
- P2 authenticated egress DNS-rebinding and redirect handling in
  `packages/capability-adapter/src/safe-execution.ts`.
- P3 movement of broker-private contracts and `TokenBrokerEngine`.
- P5 provider discovery, refresh, and OAuth provider implementation.
- P7 broker server route completion and migration to the new runtime packages.
- P9 Backstage OAuth browser start/callback route implementation and UI.
- P10 external AWS/GCP/Azure/OIDC/Vault adapters.
- P11 compatibility-removal cleanup.

P1 shall not implement a second broker runtime or duplicate broker-private
custody behavior in the client package.

## 3. Live P0 baseline that P1 must preserve or deliberately replace

### 3.1 `packages/workflow-core/src/governance/broker-contracts.ts`

The live consumer contracts are:

```ts
interface CredentialIntent {
  readonly runId: string;
  readonly operationKey: string;
  readonly attempt: number;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly capabilityId: string;
  readonly standing: StandingMode;
  readonly connectionId?: string;
  readonly providerAccountId?: string;
  readonly destination: {
    readonly providerInstanceId: string;
    readonly origin: string;
  };
  readonly requiredPermissions: readonly string[];
  readonly allowedOrigins?: readonly string[];
}

type CredentialLease =
  | {
      readonly status: 'granted';
      readonly credential: SecretEnvelope;
      readonly expiresAt: Date;
    }
  | {
      readonly status: 'access_lost';
      readonly reason: AccessLossReason;
      readonly connectionId: string;
    }
  | {
      readonly status: 'denied';
      readonly reason:
        | 'tenant_mismatch'
        | 'binding_mismatch'
        | 'standing_not_permitted'
        | 'destination_not_bound';
    };

interface TokenBroker {
  acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
```

The frozen-but-temporarily-resident P0 wire type is:

```ts
interface TokenBrokerWireLease {
  readonly protocolVersion: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: string[];
}
```

The live in-memory envelope surface is:

```ts
interface SecretEnvelope {
  readonly referenceId: string;
  readonly boundOrigin: string;
  readonly expiresAt: Date;
  toJSON(): {
    readonly referenceId: string;
    readonly boundOrigin: string;
    readonly expiresAt: string;
    readonly redacted: true;
  };
  toString(): string;
}
```

The live privileged factory and consumer are:

```ts
createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: SecretEnvelopeSecret,
): SecretEnvelope;

consumeSecretEnvelope<T>(
  envelope: SecretEnvelope,
  destinationOrigin: string,
  consumer: (secret: SecretEnvelopeSecretProjection) => T,
): T;
```

P0 already stores `SecretEnvelopeSecret` in a module-private `WeakMap`. The
envelope class has no enumerable token field, its `toJSON()` excludes the token,
and both `toString()` and the custom inspection symbol return
`[REDACTED SecretEnvelope]`.

P1 shall reuse this implementation rather than introduce another secret carrier.
The one permitted low-level construction call is the `createSecretEnvelope(...)`
call inside `rehydrateCredentialLease(...)`; production P1 consumers shall not
construct an envelope directly from a wire DTO.

The P0 compatibility contracts currently also include:

```ts
interface ExternalSecretResolver {
  resolve(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}

interface ConnectionBindingPort {
  lookupConnection(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly connectionIds: readonly string[];
  }, signal: AbortSignal): Promise<
    ConnectionBindingMetadata | ConnectionUnavailableResult
  >;

  verifyReauth(input: {
    readonly runId: string;
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly connectionId: string;
    readonly consentRef: string;
    readonly providerInstanceId: string;
  }, signal: AbortSignal): Promise<{
    readonly outcome:
      | 'verified'
      | 'not_completed'
      | 'access_revoked'
      | 'account_mismatch';
  }>;
}

interface ConnectionManagementPort {
  listConnections(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
  }, signal: AbortSignal): Promise<ConnectionListResult>;

  revokeConnection(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly connectionId: string;
  }, signal: AbortSignal): Promise<RevocationResult>;
}

interface ExternalConsentPort {
  createAuthorizationUrl(input: {
    readonly tenantRef: TenantRef;
    readonly principal: PrincipalRef;
    readonly providerInstanceId: string;
    readonly postConnectRedirectUri?: string;
  }, signal: AbortSignal): Promise<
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

P1 shall make the client package the authoritative public home of
`ExternalSecretResolver`, `ConnectionBindingPort`, `ConnectionManagementPort`,
`ExternalConsentPort`, and `ExternalBrokerBundleV1`. The same-named definitions
in `workflow-core` shall remain only as P0 compatibility exports, marked
`@deprecated` and explicitly removed in P11.

The frozen exchange fixture uses the denial reason
`connection_unavailable`. P1 shall align the client-owned parser with that P0
result without an unsafe cast. Update the compatibility `CredentialLease`
denial reason in `workflow-core` to include `connection_unavailable`, because it
is a structured, non-enumerating credential denial rather than an error-shaped
fallback. Add a focused workflow-core contract test for that exact reason.

### 3.2 `packages/token-broker-client`

The package, root reference, root `exports` map, scripts, and P0 tests already
exist:

- `packages/token-broker-client/package.json`
- `packages/token-broker-client/tsconfig.json`
- `packages/token-broker-client/src/index.ts`
- `packages/token-broker-client/src/__tests__/boundary-fixtures.test.ts`
- `packages/token-broker-client/src/__tests__/golden-protocol-fixtures.test.ts`
- `packages/token-broker-client/src/__tests__/package-boundaries.test.ts`
- `packages/token-broker-client/src/__tests__/wire-lease.type-test.ts`
- `packages/token-broker-client/test-fixtures/v1/`

The current `src/index.ts` only re-exports P0 types and envelope functions from
`@ai-crew-suite/workflow-core`. P1 shall replace the wire/client capability
re-exports with concrete client-owned contracts and implementations while
retaining only the required workflow-core runtime imports.

The package shall continue to have a closed root-only export map:

```json
{
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  }
}
```

It shall continue to depend only on `@ai-crew-suite/workflow-core`. No
Backstage, Express, PostgreSQL, capability-adapter, token-broker-runtime,
token-broker-providers, or broker composition-root dependency is allowed.

### 3.3 `packages/capability-adapter/src/broker-client.ts`

The current public class is:

```ts
interface TokenBrokerClientConfig {
  readonly baseUrl: string;
  readonly internalServiceToken: string;
  readonly timeoutMs?: number;
}

class HttpTokenBrokerClient implements TokenBroker {
  constructor(private readonly config: TokenBrokerClientConfig);
  acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
```

Its live implementation has two P1 defects:

1. It constructs a URL using string concatenation rather than a validated
   origin/path join.
2. It executes `const lease = await response.json() as CredentialLease`, which
   bypasses the frozen wire/runtime split.

It also performs local timeout/signal composition and `fetch` without response
byte limits. P1 removes this implementation ownership from capability-adapter.

### 3.4 `plugins/platform-backend`

`plugins/platform-backend/src/plugin.ts` currently declares:

- `runtimeStoreExtensionPoint`
- `auditLogSinkExtensionPoint`
- no Token Broker extension point
- legacy config reads for
  `aiCrewSuite.tokenBroker.connectionLookupUrl` and
  `aiCrewSuite.tokenBroker.internalServiceToken`

The current `createTokenBrokerConnectionLookup(...)` in
`plugins/platform-backend/src/auth/connection-bindings.ts` owns both transport
and run-admission orchestration support. Its transport:

- accepts a full `url`
- validates protocol, userinfo, query, and fragment
- sets `redirect: 'error'`
- has no timeout or response cap
- parses `{ connections: [...] }` with type assertions
- maps every `404` to `CONNECTION_NOT_FOUND`
- is not reusable by other clients

P1 moves only the HTTP transport and DTO parsing into
`@ai-crew-suite/token-broker-client`. The current
`parseConnectionIds(...)`, `resolveRunConnectionBindings(...)`, binding
consistency checks, capability standing rules, and run-admission decisions shall
remain in `plugins/platform-backend`.

No `plugins/platform-backend/config.d.ts` or Backstage package config schema is
present in the live repository. P1 shall add a package-local declaration
schema if Backstage strict config validation is enabled for this package, and
shall ensure the package manifest points to it through Backstage's
`configSchema` field. This is a config-schema change only; it is not a new
frontend or backend plugin.

### 3.5 `apps/execution-worker`

`apps/execution-worker/src/main.ts` currently exposes:

```ts
interface WorkerRuntimePorts {
  readonly inferenceReadiness?: InferenceReadinessProbe;
  readonly reauthVerification?: ReauthVerificationService;
  // existing non-broker ports...
}

interface WorkerRuntimeConfig {
  // existing worker configuration...
  readonly tokenBrokerInternalServiceToken?: string;
  readonly tokenBrokerVerificationUrl: string;
  // existing configuration...
}

function startExecutionWorker(
  rawConfig: WorkerRuntimeConfig,
  ports: WorkerRuntimePorts = {},
): Promise<{
  readonly worker: Worker;
  readonly workers: readonly Worker[];
  readonly health: WorkerHealth;
}>;
```

There is no `createExecutionWorker(...)` yet. When no `reauthVerification` port
is supplied, `startExecutionWorker(...)` directly calls
`packages/temporal-adapter/src/activities/reauth-activity.ts`'
`createReauthVerificationActivity(...)`, which performs its own broker
`fetch` call.

P1 adds a composition seam and moves the broker reauth transport choice, but it
does not move the separate Backstage authorization-evaluation orchestration out
of the worker/temporal-adapter caller. It also does not yet pass an acquired
lease into `CapabilityGateway`; that is P2.

`apps/execution-worker/src/start.ts` is only the local development bootstrap.
It currently constructs `tokenBrokerVerificationUrl` from `TOKEN_BROKER_PORT`.
It shall continue to work with the same environment variables after the
client-side factory is introduced.

### 3.6 `apps/token-broker`

The live broker app route still emits this legacy exchange response:

```ts
response.status(200).json({
  status: 'granted',
  credential: lease.credential,
  expiresAt: lease.expiresAt.toISOString(),
});
```

The frozen P0 fixture instead requires:

```ts
{
  status: 'granted',
  lease: TokenBrokerWireLease
}
```

The route therefore cannot produce a consumable P1 lease yet. Correcting this
server producer is a P7 concern together with full route and runtime extraction.
P1 clients shall validate only the frozen P0 response and shall fail closed on
the current legacy response, not silently accept it.

`apps/token-broker` currently has no legitimate import edge to
`@ai-crew-suite/token-broker-client`: it does not consume a client, and P1 does
not change the broker runtime into a client consumer. Do **not** add that
dependency, a TypeScript reference, or a source import in P1 solely because the
package is listed in the blast radius. A P1 dependency edge here would violate
the requirement to add only real edges.

### 3.7 Root architecture configuration

The following P0 artifacts already contain the P1 package:

- root `tsconfig.json` has `./packages/token-broker-client`
- root `package.json` already has the `typecheck`, `test:unit`, `lint`, and
  `depcruise` scripts, and `depcruise` includes the client and all named
  consumers
- `.dependency-cruiser.cjs` has `token-broker-client-dag`
- `eslint.config.mjs` defines the `token-broker-client` boundary and forbids
  `node:crypto`, Express, PostgreSQL, runtime/providers, and broker app imports
- `scripts/check-token-broker-package-boundaries.mjs` already requires a
  closed root-only client export map and a client-to-workflow-core-only internal
  dependency graph

Do not duplicate or broaden these P0 rules. Update them only if a new P1
production import, fixture, or downstream consumer exposes a verified gap.

## 4. Authoritative P1 public contracts

### 4.1 Wire DTO and rehydration

Create the client-owned type:

```ts
interface TokenBrokerWireLease {
  readonly protocolVersion: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: string[];
}
```

Export exactly one public rehydrator:

```ts
function rehydrateCredentialLease(
  wireLease: TokenBrokerWireLease,
): CredentialLease;
```

The result is the granted variant:

```ts
{
  status: 'granted',
  credential: SecretEnvelope,
  expiresAt: Date
}
```

`rehydrateCredentialLease(...)` is the sole JSON-wire-to-runtime conversion
boundary in P1. P1 code shall not:

- assign a wire object to `CredentialLease`;
- spread a wire DTO and rename `expiresAtUtc` inline at a caller;
- parse `Date` values in a client transport outside the rehydrator;
- cast the result of `response.json()` to any runtime contract;
- pass `TokenBrokerWireLease` to `CapabilityGateway` or envelope consumers.

`rehydrateCredentialLease(...)` shall validate:

1. Exact seven-key closedness, with no unknown or symbol-visible fields.
2. `protocolVersion === '1'`.
3. Canonical UTC timestamps:
   - `new Date(value).toISOString() === value`;
   - `issuedAtUtc` is strictly earlier than `expiresAtUtc`.
4. `destinationOrigin`:
   - absolute `http:` or `https:` URL;
   - no username or password;
   - no query or fragment;
   - pathname is `/`;
   - `parsed.origin === input`;
   - HTTPS is required except literal loopback hosts.
5. `accessToken`: trimmed, non-empty, 1 to 16,384 UTF-8 bytes.
6. `tokenType`: trimmed, non-empty, 1 to 64 UTF-8 bytes, and no C0/DEL
   characters.
7. `grantedScopes`:
   - 1 to 64 entries;
   - each scope 1 to 256 UTF-8 bytes;
   - trimmed and non-empty;
   - no C0/DEL characters;
   - unique after exact string comparison.
8. The input token is not embedded in `referenceId`, diagnostics, or error
   messages.

The envelope shall be created by:

```ts
createSecretEnvelope(
  deterministicNonSecretReferenceId,
  wireLease.destinationOrigin,
  expiresAt,
  {
    accessToken: wireLease.accessToken,
    tokenType: wireLease.tokenType,
    grantedScopes: wireLease.grantedScopes,
    issuedAt,
  },
);
```

The reference ID shall be deterministic, bounded, non-secret, and derived only
from protocol/timestamp/origin metadata. Do not import `node:crypto`; the live
ESLint rule intentionally forbids that in this package.

The returned envelope must retain all existing redaction invariants:

- `Object.keys(envelope)` exposes no `accessToken`, `secret`, or token carrier;
- `JSON.stringify(envelope)` emits only the redacted P0 fixture shape;
- `envelope.toString()` returns `[REDACTED SecretEnvelope]`;
- `util.inspect(envelope)` returns the same redaction marker;
- `expiresAt instanceof Date` is true;
- `expiresAt` is a copied `Date`.

### 4.2 Hardened outbound HTTP helper

Create a framework-neutral helper with public types and a narrow request
surface, for example:

```ts
interface HardenedHttpClientConfig {
  readonly baseUrl: string;
  readonly internalServiceToken: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
  readonly allowInsecureHttpInDev?: boolean;
}

interface HardenedJsonRequest {
  readonly path: string;
  readonly method: 'POST';
  readonly body: unknown;
  readonly signal: AbortSignal;
}

interface HardenedJsonResponse {
  readonly status: number;
  readonly value: unknown;
}
```

The concrete public name may be `HardenedHttpClient` or an internal
`requestJson(...)` helper, but every P1 broker transport shall use it. Do not
create independent `fetch` implementations in each class.

Defaults and bounds:

- default timeout: `10_000` ms;
- timeout range: 1 through 30,000 ms;
- default response cap: 256 KiB;
- response-cap range: 1 through 1 MiB;
- token: non-empty and bounded at 16,384 UTF-8 bytes.

The helper shall:

1. Parse `baseUrl` once at construction.
2. Require a canonical origin: `url.origin === input` after allowing one
   trailing slash for convenience, with no userinfo, query, fragment, or
   non-root path.
3. Require `https:` for non-loopback targets.
4. Permit `http:` only for `localhost`, `127.0.0.1`, or `[::1]`, and only when
   `allowInsecureHttpInDev` is true for a non-local-development target policy.
   Current loopback defaults shall remain usable.
5. Reject literal `@`, encoded userinfo tricks, and every parsed `username` or
   `password`.
6. Join only an exact allowlisted P0 route constant; callers shall not provide
   arbitrary full URLs.
7. Set `redirect: 'error'`.
8. Combine the caller's `AbortSignal` with a bounded timeout signal.
9. Recheck `combinedSignal.aborted` before dispatch and cleanup the timeout
   controller/timer in `finally`.
10. Read the JSON body as a stream, not with an unbounded `response.json()`.
11. Check `Content-Length` before reading when present.
12. Count actual UTF-8 bytes across every stream chunk, cancel/reject when the
    cap is exceeded, and close/cancel the reader on failure.
13. Parse JSON only after the complete bounded body is read.
14. Convert malformed JSON, unsupported/missing body, timeout, and over-limit
    response failures to client-specific sanitized errors without embedding
    body bytes, tokens, URLs with credentials, or header values.
15. Never log the response body or authorization header.

Timeout/caller signal merging shall preserve abort semantics: a pre-aborted
caller signal aborts without dispatch; a caller abort wins while a request is
in flight; and the timeout abort is distinguishable for stable P1 diagnostics.

### 4.3 Transport ownership and routes

#### `HttpTokenBrokerClient`

Public signature:

```ts
class HttpTokenBrokerClient implements TokenBroker {
  constructor(config: HardenedHttpClientConfig);
  acquire(
    intent: CredentialIntent,
    signal: AbortSignal,
  ): Promise<CredentialLease>;
}
```

Route:

```text
POST /internal/v1/tokens/exchange
```

Strict result handling:

| HTTP status | Required body | Returned value |
| --- | --- | --- |
| `200` | exact `{ status: 'granted', lease: TokenBrokerWireLease }` | `rehydrateCredentialLease(lease)` |
| `404` | exact `{ status: 'denied', reason: 'connection_unavailable' }` | `{ status: 'denied', reason: 'connection_unavailable' }` |
| `409` | exact access-loss object (`refresh_rejected`, etc.) | validated `CredentialLease` access-loss variant |
| `401`, `403` unexpected, `5xx`, malformed/unknown | no caller-visible raw body | sanitized client/protocol error |
| `503` | any closed error body | stable unavailable error |

Validate the outbound `CredentialIntent` with the existing workflow-core
`validateCredentialIntent(...)` before calling the network.

#### `ConnectionBindingClient`

Public port implementation:

```ts
class ConnectionBindingClient implements ConnectionBindingPort {
  constructor(config: HardenedHttpClientConfig);

  lookupConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionIds: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ConnectionBindingMetadata | ConnectionUnavailableResult>;

  verifyReauth(
    input: {
      readonly runId: string;
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
      readonly consentRef: string;
      readonly providerInstanceId: string;
    },
    signal: AbortSignal,
  ): Promise<{
    readonly outcome:
      | 'verified'
      | 'not_completed'
      | 'access_revoked'
      | 'account_mismatch';
  }>;
}
```

Routes:

```text
POST /internal/v1/connections/lookup
POST /internal/v1/connections/verify-reauth
```

Rules:

- This client shall expose no `listConnections` or `revokeConnection`.
- Lookup shall validate only the run-admission projection:
  `connectionId`, `tenantRef`, `principal`, `providerInstanceId`, `status`.
- `lookup` must reject cross-tenant/principal results and duplicate IDs in the
  caller input.
- The frozen singular lookup fixture is authoritative. If compatibility with
  the live broker's legacy `{ connections: [...] }` shape is retained, it shall
  live in the `plugins/platform-backend` adapter behind an explicit
  `P11_LEGACY_LOOKUP_RESPONSE` marker and test; the client package itself shall
  accept only the P0 singular response.
- `404` lookup denial maps uniformly to:
  `{ status: 'denied', reason: 'connection_unavailable' }`.
- Verify outcomes map the frozen HTTP behavior: `403` requires
  `access_revoked`, while `200` permits the other closed outcomes.
- Malformed `200`, `403`, or `404` bodies fail closed as protocol errors.

#### `ConnectionManagementClient`

Public port implementation:

```ts
class ConnectionManagementClient implements ConnectionManagementPort {
  constructor(config: HardenedHttpClientConfig);

  listConnections(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
    },
    signal: AbortSignal,
  ): Promise<ConnectionListResult>;

  revokeConnection(
    input: {
      readonly tenantRef: TenantRef;
      readonly principal: PrincipalRef;
      readonly connectionId: string;
    },
    signal: AbortSignal,
  ): Promise<RevocationResult>;
}
```

Routes:

```text
POST /internal/v1/connections/list
POST /internal/v1/connections/revoke
```

The `listConnections` success validator shall require the complete exact
`ConnectionSummary` shape:

```ts
{
  connectionId: string;
  providerInstanceId: string;
  standing: 'user' | 'service' | 'service+actor';
  status: ConnectionStatus;
  providerAccountDisplay: string;
  grantedScopes: readonly string[];
  lastUsedAtUtc: string;
}
```

For both methods, a `404` body shall be mapped to the same
non-enumerating:

```ts
{ status: 'denied', reason: 'connection_unavailable' }
```

`revokeConnection` shall preserve the honest completion distinction:

- `200` + `status: 'revoked'`
- `202` + `status: 'revocation_pending'` + `retryable: true`
- never normalize pending to revoked
- never expose existence through the `404` result

#### `OAuthCallbackExchangeClient`

Public transport:

```ts
interface OAuthCallbackExchangeRequest {
  readonly tenantId: string;
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly consentId: string;
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly expectedProviderAccountId: string;
}

class OAuthCallbackExchangeClient {
  constructor(config: HardenedHttpClientConfig);

  exchangeCallback(
    input: OAuthCallbackExchangeRequest,
    signal: AbortSignal,
  ): Promise<OAuthCallbackExchangeResult>;
}
```

Route:

```text
POST /internal/v1/oauth/exchange-callback
```

Map `200` completed and `403` denied only after exact DTO validation. `409`
`exchange_in_progress` remains a sanitized, typed protocol error, not a
completed/denied result and not a silent retry.

Export a pure validation function for the browser-facing callback parameter
shape so the owning platform route can validate fields before state hashing or
database access:

```ts
interface OAuthCallbackParameters {
  readonly state: string;
  readonly code: string;
  readonly codeVerifier: string;
  readonly providerAccountId: string;
  readonly iss?: string;
  readonly error?: string;
  readonly errorDescription?: string;
  readonly postConnectRedirectUri?: string;
}

function validateOAuthCallbackParameters(
  input: unknown,
): OAuthCallbackParameters;
```

Bounds and character classes:

| Field | Validation |
| --- | --- |
| `state` | 32-256 and `^[A-Za-z0-9._~-]+$` |
| `code` | 1-2048 printable ASCII (`0x20`-`0x7E`) |
| `code_verifier` / `codeVerifier` | 43-128 and `^[A-Za-z0-9._~-]+$` |
| `providerAccountId` / `expectedProviderAccountId` | trimmed 1-256, no C0/DEL |
| `iss` | at most 512 |
| `error` | at most 128 |
| `error_description` / `errorDescription` | at most 512 |
| `postConnectRedirectUri` | at most 2048 and independently validated by the owning route |

All validation failures shall throw a typed client validation error with HTTP
classification `400`, but no raw secret field or value. The P1 client cannot
perform hashing or database access itself; tests shall prove the pure validator
is called before a mocked hash/lookup in the platform-facing adapter sequence.

### 4.4 `OAuth2AuthorizationBuilder`

Define and export exactly:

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
```

The builder shall accept only this public config:

```ts
class OAuth2AuthorizationBuilder {
  constructor(config: PublicOAuth2ProviderInstanceConfig);

  build(input: {
    readonly state: string;
    readonly codeChallenge: string;
    readonly requestedScopes?: readonly string[];
  }): URL;
}
```

Behavior:

1. Exact runtime key validation before URL construction. Reject:
   - `clientSecret`, `clientSecretRef`
   - `tokenUrl`, `revocationUrl`, `jwksUrl`
   - `accountDiscovery`, `allowedApiOrigins`
   - every KMS/KEK/key identifier field (`kms*`, `kek*`, `keyId`,
     `keyProvider`, wrapping/provider-key fields)
   - every Vault resolver/secret field (`vault*`, `secretPath`,
     `secretKey`, `secretRef`)
   - any unknown key, not just a known secret denylist.
2. Compile-time direct object literals with those properties shall fail.
3. Fail with a sanitized `TOKEN_BROKER_PUBLIC_OAUTH_CONFIG_INVALID` error.
4. Require `pkceMethod: 'S256'`.
5. Always set `code_challenge_method=S256`.
6. Reject `plain`, omitted, or arbitrary PKCE method values before URL output.
7. Require a valid S256 challenge string and never accept a verifier in place of
   a challenge.
8. Requested scopes default to `defaultScopes`; every requested/default scope
   must be unique and in `allowedScopes`.
9. Reject duplicate/empty scopes.
10. Pin `redirect_uri` to `config.redirectUri`. The method accepts no
    host/request-header input and never derives a URL from `Host`,
    `X-Forwarded-Host`, or proxy data.
11. `authorizationUrl`, `issuer`, and `redirectUri` follow the hardened URL
    policy; non-loopback URLs require HTTPS and all URLs reject userinfo,
    username/password, and unsafe fragments.
12. Return a URL whose exact `redirect_uri` preserves scheme, host, port,
    path, and trailing slash from `config.redirectUri`.

The platform route that persists consent shall store this exact built value
and reject callback drift by exact string equality. That persistence route is
P9; P1 provides the deterministic builder and test hook.

### 4.5 `ExternalBrokerBundleV1`

Define the client-owned bundle:

```ts
interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}
```

No optional capability may silently fall back to the built-in client. P1
composition shall behave as follows:

- `acquire` is always required.
- `binding` is used only for lookup/verify-reauth when present; otherwise an
  attempted binding operation fails explicitly as unsupported/unavailable.
- `management` is used only for list/revoke when present; `404` denial is a
  valid protocol response, not an unsupported capability.
- `consent` may return a validated external authorization URL or exact
  `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`; it shall never fabricate a
  broker-internal OAuth URL.
- `protocolVersion` mismatch fails closed before startup.

## 5. File-by-file implementation specification

### 5.1 `packages/token-broker-client`

#### `packages/token-broker-client/package.json`

- Preserve name, private status, ESM type, scripts, and closed exports.
- Preserve `@ai-crew-suite/workflow-core` as the only internal dependency.
- Add no external HTTP, OAuth, cloud SDK, Backstage, Express, or database
  dependency.
- Do not add subpath exports. All new classes and types are exposed from `.`.

#### `packages/token-broker-client/tsconfig.json`

- Preserve reference to `../workflow-core`.
- Keep `rootDir: src`, strict base config, and current build output.
- Do not reference consumers, runtime, providers, or apps.

#### `packages/token-broker-client/src/contracts.ts` (new)

- Own `TokenBrokerWireLease`.
- Own `PublicOAuth2ProviderInstanceConfig`.
- Own `ExternalSecretResolver`, `ConnectionBindingPort`,
  `ConnectionManagementPort`, `ExternalConsentPort`, and
  `ExternalBrokerBundleV1` definitions.
- Import `TokenBroker`, `CredentialLease`, `CredentialIntent`, identity and
  result types from `@ai-crew-suite/workflow-core`.
- Keep these as interfaces/types with JSDoc; do not add runtime classes.
- Do not expose broker-only `tokenUrl`, KMS, Vault, or secret config.

#### `packages/token-broker-client/src/errors.ts` (new)

- Add closed, sanitized error classes/codes for:
  - invalid URL/configuration;
  - timeout;
  - abort;
  - response too large;
  - malformed JSON;
  - invalid protocol DTO;
  - upstream unavailable;
  - external protocol mismatch;
  - OAuth config/input validation.
- Error messages shall never include request bodies, response bodies, bearer
  tokens, OAuth code/verifier, or URL userinfo.

#### `packages/token-broker-client/src/outbound-http.ts` (new)

- Implement the one hardened helper specified in Section 4.2.
- Export only the types/classes needed by client constructors and tests.
- Keep exact route constants local to the client transports.
- Implement stream byte counting without `any` or type assertions.

#### `packages/token-broker-client/src/lease-rehydration.ts` (new)

- Implement `rehydrateCredentialLease(...)`.
- Keep it synchronous.
- Accept `TokenBrokerWireLease` at the signature boundary, but runtime-validate
  its full shape because TypeScript types disappear at HTTP/JSON boundaries.
- Call the workflow-core `createSecretEnvelope(...)` exactly once.
- Return only a `CredentialLease` granted variant.

#### `packages/token-broker-client/src/http-token-broker-client.ts` (new)

- Move the class out of capability-adapter.
- Preserve `HttpTokenBrokerClient` and `TokenBrokerClientConfig` public names if
  possible (`TokenBrokerClientConfig` may alias the shared hardened config).
- Implement the exact exchange status matrix from Section 4.3.
- Call `rehydrateCredentialLease(...)` for every granted lease.
- Never implement an inline wire conversion or envelope factory call.

#### `packages/token-broker-client/src/connection-binding-client.ts` (new)

- Implement lookup and verify-reauth only.
- Share principal, metadata, URL, and response validators with small private
  helpers rather than duplicating `as`-based parsers.
- Keep run-admission ownership in the backend caller.

#### `packages/token-broker-client/src/connection-management-client.ts` (new)

- Implement list and revoke only.
- Validate the complete `ConnectionSummary`.
- Preserve revoked/pending differences and uniform 404 denial.

#### `packages/token-broker-client/src/oauth-callback-validation.ts` (new)

- Implement the exact bounded callback validators.
- Normalize only fields whose contract requires trimming, and return a frozen
  copy.
- Do not hash, store, fetch, or log.

#### `packages/token-broker-client/src/oauth-callback-exchange-client.ts` (new)

- Implement `OAuthCallbackExchangeClient`.
- Reuse the common bounded HTTP helper and OAuth field validators.
- Do not expose state-hash or database behavior.

#### `packages/token-broker-client/src/oauth2-authorization-builder.ts` (new)

- Implement the exact public config and builder.
- Validate exact keys and scope ceiling before constructing any URL.
- Keep the built URL deterministic for a fixed config/input.

#### `packages/token-broker-client/src/index.ts` (modify)

Export:

- `HttpTokenBrokerClient`
- `TokenBrokerClientConfig`
- `rehydrateCredentialLease`
- `HardenedHttpClientConfig` / helper
- `TokenBrokerWireLease`
- `PublicOAuth2ProviderInstanceConfig`
- `OAuth2AuthorizationBuilder`
- `ConnectionBindingClient`
- `ConnectionManagementClient`
- `OAuthCallbackExchangeClient`
- callback validator/types
- `ExternalBrokerBundleV1`
- `ExternalSecretResolver`
- binding/management/consent ports
- existing runtime types/function re-exports that runtime consumers require:
  `TokenBroker`, `CredentialIntent`, `CredentialLease`, `SecretEnvelope`,
  `createSecretEnvelope`, `consumeSecretEnvelope`, protocol results.

Do not export a raw response parser, private route constants, broker-private
custody types, or deep paths.

### 5.2 P1 tests in `packages/token-broker-client`

Every new test file shall be under a sibling `__tests__/` directory, use
Vitest, and use `unknown` + type guards. P1 test code shall contain:

- zero `any`;
- zero `as`;
- zero `as unknown as`;
- zero direct response-object assertions;
- zero disabled type errors except intentional `@ts-expect-error` type checks.

#### `src/__tests__/outbound-http.test.ts` (new)

Exact cases:

1. rejects non-HTTP schemes;
2. accepts HTTPS for non-loopback;
3. accepts explicit loopback HTTP only under the documented flag;
4. rejects non-loopback HTTP;
5. rejects `https://user:pass@example.test`;
6. rejects `https://example.test@evil.test`, encoded username/password tricks,
   and URL values containing `@` userinfo;
7. rejects query, fragment, and non-root `baseUrl` paths;
8. builds only the exact fixed route and cannot accept a caller-controlled host;
9. observes `redirect: 'error'` in the injected fetch request;
10. rejects any fetch implementation that follows a redirect by surfacing the
    fetch error without retry;
11. caller-aborted signal prevents network dispatch;
12. in-flight caller abort reaches the fetch implementation;
13. timeout abort reaches fetch and cleanup occurs;
14. caller and timeout signals are merged rather than overwriting one another;
15. `Content-Length` above the cap fails before stream reads;
16. chunked bytes above the cap fail at the exact boundary;
17. malformed JSON fails with a sanitized protocol error;
18. missing/null stream fails closed;
19. allowed JSON parses as `unknown`, with byte cap respected;
20. no token/body appears in the resulting error string.

#### `src/__tests__/lease-rehydration.test.ts` (new)

Exact cases:

1. fixture lease rehydrates successfully;
2. `expiresAt` is a copied `Date`;
3. `issuedAtUtc < expiresAtUtc` is required;
4. equal/reversed timestamps fail;
5. non-canonical timestamp syntax fails;
6. protocol version other than exactly `"1"` fails;
7. unknown/missing/extra wire fields fail;
8. wrong scalar/array field types fail;
9. non-canonical origin fails;
10. userinfo, `@`, query, fragment, and non-root paths fail;
11. token/token-type empty and oversized cases fail;
12. scope count, scope byte length, empty scope, control character, and
    duplicates fail;
13. `Object.keys(envelope)` contains only public metadata methods/fields and no
    secret;
14. `JSON.stringify(envelope)` equals the redacted P0 fixture;
15. `toString()` and `util.inspect(...)` are `[REDACTED SecretEnvelope]`;
16. serializing the envelope cannot reveal a canary token;
17. `consumeSecretEnvelope(...)` succeeds for the exact origin only;
18. origin mismatch and expiry mismatch fail;
19. malformed input does not leak the access token in thrown text.

#### `src/__tests__/http-token-broker-client.test.ts` (new)

Use the existing `test-fixtures/v1/exchange` files. Cases:

1. POSTs the exact route and no alternate route;
2. validates `CredentialIntent` before dispatch;
3. granted `200` calls rehydration and returns a `Date`;
4. `404 connection_unavailable` maps to a denied lease;
5. `409 access_lost` preserves reason/connection;
6. malformed `200` fails protocol validation;
7. legacy `{ credential, expiresAt }` response fails closed;
8. wrong HTTP/status/body combinations fail;
9. 503 maps to unavailable;
10. response with a raw token in a malformed shape is not echoed;
11. caller abort and timeout cases are inherited from the shared helper.

#### `src/__tests__/connection-binding-client.test.ts` (new)

Cases:

1. exact lookup and verify routes;
2. exact P0 request body key sets;
3. exact connected lookup projection;
4. `404 connection_unavailable`;
5. all four verify outcomes;
6. `403` only accepts `access_revoked`;
7. tenant/principal mismatch fails;
8. duplicate/malformed metadata fails;
9. unknown summary/secret fields fail exact-key validation;
10. no `listConnections` or `revokeConnection` is present in the client
    type/runtime.

#### `src/__tests__/connection-management-client.test.ts` (new)

Cases:

1. exact list/revoke routes;
2. validates every `ConnectionSummary` key and enum;
3. rejects missing/unknown/secret fields;
4. list `404` becomes uniform `connection_unavailable`;
5. revoke `200 revoked` remains revoked;
6. revoke `202 revocation_pending` remains pending with `retryable: true`;
7. revoke `404` becomes uniform `connection_unavailable`;
8. wrong status/body combinations fail;
9. principal ownership fields are sent exactly and never inferred.

#### `src/__tests__/oauth-callback-exchange-client.test.ts` (new)

Cases:

1. exact `/oauth/exchange-callback` route;
2. completed response;
3. denied `403`;
4. `409 exchange_in_progress` structured error;
5. malformed metadata and unknown fields;
6. lower and upper bounds for state/code/verifier/provider account and optional
   callback parameters;
7. one-byte/character below and above every bound fails;
8. invalid character sets fail;
9. state, code, verifier, provider account, and redirect values are never in
   errors;
10. validate-before-hash/lookup spy ordering for callback parameters.

#### `src/__tests__/oauth2-authorization-builder.test.ts` (new)

Compile-time and runtime cases:

1. exact public config succeeds;
2. `clientSecret`, KMS/KEK, Vault, token/revocation/JWKS/account-discovery keys
   fail exact-key runtime validation;
3. `pkceMethod` is exactly `S256`;
4. generated URL always contains
   `code_challenge_method=S256`;
5. requested scopes outside `allowedScopes` fail;
6. default scopes outside `allowedScopes` fail;
7. duplicate/empty scopes fail;
8. `redirect_uri` equals the configured value byte-for-byte;
9. scheme, host, port, path, and trailing-slash mismatches produce distinct
   exact values and are never normalized from request headers;
10. no Host or `X-Forwarded-Host` input exists in the builder API;
11. plain/missing PKCE fails before URL construction;
12. userinfo/unsafe base URLs fail;
13. conflicting or drifted persisted callback redirect is rejected by the
    helper used by the P9 caller.

#### `src/__tests__/wire-lease.type-test.ts` (modify)

Add:

```ts
declare const wireLease: TokenBrokerWireLease;

// @ts-expect-error - raw wire DTO: rehydrate before gateway use
gateway.execute(wireLease);

// @ts-expect-error - raw wire DTO: rehydrate before envelope fetch
fetchWithEnvelope(wireLease);
```

Add positive:

```ts
const hydrated = rehydrateCredentialLease(wireLease);
gateway.execute(hydrated);
fetchWithEnvelope(hydrated.credential);
```

The declared gateway and envelope helpers are local type-test stand-ins until
P2 owns the production gateway/egress interface. They shall not add a
capability-adapter dependency to the client.

#### `src/__tests__/public-config.type-test.ts` (new)

Include `@ts-expect-error` direct object literals with:

- `clientSecret`
- `clientSecretRef`
- `kmsKeyId`
- `keyProvider`
- `vaultResolver`
- `vaultSecretPath`
- `tokenUrl`
- `revocationUrl`
- `jwksUrl`
- `accountDiscovery`
- `allowedApiOrigins`
- `pkceMethod: 'plain'`

Also prove `BrokerOAuth2ProviderInstanceConfig` is not accepted by the builder
without a type assertion; create a local structural broker-shaped declaration
for the test so the client never imports runtime/provider config.

#### `src/__tests__/external-bundle.type-test.ts` (new)

Compile-time coverage:

1. missing `acquire` fails;
2. `protocolVersion: '1'` fails;
3. `protocolVersion: 2` fails;
4. partial/unknown bundle shapes fail;
5. valid acquire-only bundle succeeds;
6. each optional binding/management/consent port succeeds;
7. `setClient(bundle)` and `createExecutionWorker({ tokenBroker: bundle })`
   are accepted by declaration-only test ports without importing Backstage or
   the worker package.

#### Existing P0 tests

- Keep `golden-protocol-fixtures.test.ts` exact and hash-locked.
- Keep `package-boundaries.test.ts`; update only if the client dependency
  policy or closed export list legitimately changes.
- Keep `boundary-fixtures.test.ts`; add P1 positive import fixtures for the
  downstream consumers, if needed.

### 5.3 `packages/workflow-core`

#### `packages/workflow-core/src/governance/broker-contracts.ts`

Perform only P1 compatibility edits:

1. Add `'connection_unavailable'` to the `CredentialLease` denied reason union.
2. Mark `TokenBrokerWireLease` and the external-broker port definitions with
   exact P11 removal language.
3. Do not move `SecretEnvelope` or its WeakMap factory out of workflow-core in
   P1.
4. Do not add imports from token-broker-client; that would invert the required
   DAG.
5. Do not remove the legacy `createSecretEnvelope(..., secret?: string)`
   overload in P1; retain only as a P11-gated synthetic compatibility surface.

#### `packages/workflow-core/src/__tests__/broker-contracts.test.ts`

Add focused `connection_unavailable` acceptance and secret-redaction coverage
if existing tests do not already assert the new union member.

#### `packages/workflow-core/src/__tests__/broker-contracts.type-test.ts`

Keep the raw-wire negative checks. Add positive rehydration coverage in the
client package rather than adding a workflow-core dependency on the client.

### 5.4 `packages/capability-adapter`

#### `packages/capability-adapter/src/broker-client.ts`

Replace the class implementation with a compatibility re-export:

```ts
export {
  HttpTokenBrokerClient,
  type TokenBrokerClientConfig,
} from '@ai-crew-suite/token-broker-client';
```

Add `@deprecated` commentary with:

```text
P1 compatibility entrypoint; import from @ai-crew-suite/token-broker-client.
Remove in P11.
```

Do not retain any local `fetch`, URL, timeout, or JSON parsing.

#### `packages/capability-adapter/src/index.ts`

- Preserve `export * from './broker-client.js'` for compatibility.
- Do not export client internals from the broker engine subpath.

#### `packages/capability-adapter/package.json`

Add:

```json
"@ai-crew-suite/token-broker-client": "workspace:*"
```

`@ai-crew-suite/workflow-core` remains because the rest of capability-adapter
still imports it directly. This is a real P1 edge: `broker-client.ts` consumes
the extracted package.

#### `packages/capability-adapter/tsconfig.json`

Add:

```json
{ "path": "../token-broker-client" }
```

Retain the workflow-core reference. This creates:

```text
workflow-core -> token-broker-client -> capability-adapter
```

#### Capability-adapter tests

Add or update a small compatibility test proving that importing the legacy
entrypoint produces the same class constructor identity/public behavior as the
client package. Do not duplicate the full client security suite here.

### 5.5 `plugins/platform-backend`

#### `plugins/platform-backend/package.json`

Add:

```json
"@ai-crew-suite/token-broker-client": "workspace:*"
```

If the new config declaration is registered, add the package's Backstage
`configSchema` manifest field pointing to `config.d.ts`. Do not add any new
runtime HTTP dependency.

#### `plugins/platform-backend/tsconfig.json`

Add:

```json
{ "path": "../../packages/token-broker-client" }
```

Retain all existing references.

#### `plugins/platform-backend/config.d.ts` (new if required by strict validation)

Declare the `aiCrewSuite.tokenBroker` public shape as additive:

```ts
mode?: 'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive';
baseUrl?: string;
externalProvider?: string;
externalConsentUrl?: string;
providerInstances?: readonly PublicOAuth2ProviderInstanceConfig[];
connectionLookupUrl?: string;
internalServiceToken?: string;
```

`connectionLookupUrl` and `internalServiceToken` are explicitly legacy entries
for current development callers. The declaration shall not contain `clientSecret`,
KMS/KEK, Vault, refresh-token, or broker database fields.

If the schema tooling cannot merge with `PublicOAuth2ProviderInstanceConfig`,
declare the ten exact provider fields individually so strict validation is not
weakened to `unknown` or an open record.

#### `plugins/platform-backend/src/token-broker-config.ts` (new)

Create a parser:

```ts
interface TokenBrokerClientRuntimeConfig {
  readonly mode: CustodyMode;
  readonly baseUrl?: string;
  readonly internalServiceToken?: string;
  readonly externalProvider?: string;
  readonly externalConsentUrl?: string;
  readonly providerInstances: readonly PublicOAuth2ProviderInstanceConfig[];
}

function parseTokenBrokerClientConfig(config: Config): TokenBrokerClientRuntimeConfig;
```

Rules:

- `mode` defaults only when the legacy local configuration is complete; do not
  silently infer external-broker fallback.
- `connectionLookupUrl`, if used, must be exactly
  `<base>/internal/v1/connections/lookup`; derive and validate `<base>`.
- If `baseUrl` and `connectionLookupUrl` are both present, they must resolve to
  the same base origin; otherwise startup fails.
- `kms-envelope-custody` requires `baseUrl` and a non-empty internal service
  token.
- `external-broker` requires a non-empty `externalProvider` and an extension
  bundle; local broker `baseUrl` is not a fallback.
- `externalConsentUrl`, when present, is URL-validated but does not silently
  synthesize an internal consent URL.
- `providerInstances` entries are exact-key parsed with
  `PublicOAuth2ProviderInstanceConfig`; duplicate IDs fail.
- Unknown token-broker config keys fail closed. Known legacy keys are the only
  exception.
- Every forbidden public secret/KMS/Vault key causes startup failure with a
  sanitized error.

#### `plugins/platform-backend/src/auth/connection-bindings.ts`

- Keep `ConnectionLookupPort`, `ConnectionBindingResolutionError`,
  `parseConnectionIds(...)`, and `resolveRunConnectionBindings(...)`.
- Remove the local `TokenBrokerConnectionLookupOptions` fetch/timeout/DTO
  implementation.
- Add an adapter that receives `ConnectionBindingClient` (or implements the
  local port from a supplied client) and preserves `listForPrincipal(...)`.
- Perform domain-specific caller mapping and multi-connection run-admission
  decisions here, not in the client package.
- Map the client's uniform `connection_unavailable` to current
  `ConnectionBindingResolutionError(404, 'CONNECTION_NOT_FOUND')` only inside
  the admission boundary if that is required for current API compatibility.
- Do not duplicate client HTTP validation or parse JSON.

#### `plugins/platform-backend/src/plugin.ts`

Add:

```ts
interface TokenBrokerClientExtensionPoint {
  setClient(bundle: ExternalBrokerBundleV1): void;
}
```

Export:

```ts
tokenBrokerClientExtensionPoint = createExtensionPoint<TokenBrokerClientExtensionPoint>({
  id: 'ai-crew-suite.token-broker-client',
});
```

Register the extension point during `createBackendPlugin.register(env)`.
Validate:

- exact `protocolVersion: 1`;
- no more than one extension bundle;
- acquire exists at runtime;
- optional methods match expected callable ports;
- no mixing of external bundle capabilities with local defaults.

During init:

1. parse `aiCrewSuite.tokenBroker`;
2. in local custody mode, construct the default bundle from
   `HttpTokenBrokerClient`, `ConnectionBindingClient`,
   `ConnectionManagementClient`, and the callback client where the backend route
   requires it;
3. in `external-broker` mode, use only the registered bundle whose
   `externalProvider` selection matches config;
4. if a required external capability is absent, fail explicitly;
5. preserve the current no-broker callers by leaving connection lookup absent
   only where P1's existing optional behavior permits it.

Pass only the selected bundle capability into each router/orchestrator. The
plugin shall not make the raw bundle available globally.

#### `plugins/platform-backend/src/index.ts`

Export:

- `tokenBrokerClientExtensionPoint`
- `TokenBrokerClientExtensionPoint`
- config parser/types only if they are intended as public integration surfaces.

Do not export route/parser internals that bypass validation.

#### `plugins/platform-backend/src/__tests__`

Modify `startup.test.ts` and add `token-broker-config.test.ts` to cover:

1. current legacy config still starts;
2. new `mode` + `baseUrl` config starts;
3. `externalProvider` config selects a registered bundle;
4. provider instance exact-key parsing;
5. unknown fields fail;
6. secret/KMS/Vault public config fails;
7. external mode cannot fall back to local broker;
8. mismatched legacy/new bases fail;
9. malformed URL/userinfo/non-canonical origin fails;
10. duplicate/malformed provider IDs fail;
11. strict Backstage schema validation accepts every P1 public field and legacy
    key;
12. extension protocol mismatch and duplicate registration fail;
13. missing optional management/consent capability reports an explicit
    unsupported result instead of silently using local HTTP.

Modify `auth/__tests__/connection-bindings.test.ts` if it exists after P0
changes so orchestration is tested with an injected binding port and no direct
fetch mock. Move wire/URL tests to token-broker-client.

### 5.6 `apps/execution-worker`

#### `apps/execution-worker/package.json`

Add:

```json
"@ai-crew-suite/token-broker-client": "workspace:*"
```

The worker uses client-owned `TokenBroker`/bundle types and the binding
transport. This is a real dependency, not a transitive package reference.

#### `apps/execution-worker/tsconfig.json`

Add:

```json
{ "path": "../../packages/token-broker-client" }
```

Keep existing workflow-core, capability-adapter, and temporal-adapter
references.

#### `apps/execution-worker/src/main.ts`

Add a token broker port to `WorkerRuntimePorts`:

```ts
readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
```

The bundle form is preferred for extension composition. A direct `TokenBroker`
value is a compatibility form for existing custom clients; if retained, wrap it
as a protocol-v1 bundle internally with no invented optional ports.

Add:

```ts
function createExecutionWorker(
  options: {
    readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
  } = {},
): typeof startExecutionWorker;
```

The exact overload/implementation may be:

```ts
function createExecutionWorker(
  options: {
    readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
  } = {},
): (
  rawConfig: WorkerRuntimeConfig,
  ports?: WorkerRuntimePorts,
) => ReturnType<typeof startExecutionWorker> {
  return (rawConfig, ports = {}) =>
    startExecutionWorker(rawConfig, {
      ...ports,
      ...(options.tokenBroker === undefined
        ? {}
        : { tokenBroker: options.tokenBroker }),
    });
}
```

Rules:

- Existing direct `startExecutionWorker(config, ports)` calls remain valid.
- If both `ports.tokenBroker` and the factory option are present, choose the
  explicit factory option or reject conflict; do not silently merge.
- The factory does not instantiate network services or start a worker until the
  returned function is called.
- P1 only carries/stores/validates the seam. P2 owns passing it into the
  capability gateway.

For reauth, replace the default broker transport inside the activity wiring with
a `ConnectionBindingClient.verifyReauth(...)` call while keeping the existing
Backstage `authorizationEvaluateUrl` check in the current worker/temporal
orchestration. If the supplied `ExternalBrokerBundleV1.binding` is present and
external mode is selected, use it; do not fall back to the local broker
client. This P1 wiring moves the transport only, not the domain orchestration.

Keep the existing `ReauthVerificationService` shape:

```ts
verify(input: {
  readonly runId: string;
  readonly identity: RunIdentity;
  readonly connectionId: string;
  readonly consentRef: string;
  readonly expectedConnectionId: string;
}): Promise<{ outcome: ... }>;
```

#### `apps/execution-worker/src/index.ts`

`main.ts` is already exported wholesale, so verify the new factory is included.
No special subpath is needed.

#### `apps/execution-worker/src/start.ts`

Preserve current local callers. Instantiate `HttpTokenBrokerClient` and/or
`ConnectionBindingClient` only when the actual P1/P2 route wiring needs it.
Do not require a new environment variable if normal local behavior can derive
from the current broker base URL/port.

If the file is changed to instantiate a client, derive a canonical broker
origin from `TOKEN_BROKER_PORT`, never append unvalidated URL strings.

#### `apps/execution-worker/src/__tests__`

Add/modify:

- `runtime-wiring.test.ts`: factory override is forwarded into worker ports;
- `start.test.ts`: existing environment-based local bootstrap remains
  backward-compatible;
- `worker.test.ts`: supplied reauth bundle uses its binding port and never
  falls through to local `fetch`;
- a no-override test proves default callers still invoke the same worker path;
- protocol-version mismatch at worker composition fails;
- external bundle with no binding reports unsupported rather than local
  fallback;
- all stubs are typed and use no `any` or assertions.

### 5.7 `packages/temporal-adapter`

P1 should minimize this package's changes. The existing
`src/activities/reauth-activity.ts` owns two orchestration steps: broker
verify and Backstage authorization. Move the first HTTP call behind an
injected callback/port rather than importing the client transitively:

- add a `ReauthVerificationActivityOptions.verifyBroker` optional function, or
  replace the broker URL/fetch options with an injected function from
  execution-worker;
- keep Backstage HTTP authorization orchestration in place for P1;
- do not add `@ai-crew-suite/token-broker-client` to temporal-adapter unless
  production code directly constructs a client.

The intended dependency direction is:

```text
execution-worker -> token-broker-client
execution-worker -> temporal-adapter
temporal-adapter -> workflow-core
```

not:

```text
temporal-adapter -> token-broker-client
```

Add an exact P11 removal gate for the old broker URL/fetch option only if it
must remain temporarily for direct callers.

### 5.8 `apps/token-broker`

P1 file disposition:

- No package dependency or TypeScript reference to token-broker-client.
- No P1 source rewrite.
- Existing route tests shall remain unchanged unless adding a focused test
  documenting that the current legacy exchange response is intentionally
  rejected by the extracted client.
- P7 shall replace the legacy exchange response with the frozen wire lease.

This explicit no-change decision prevents `apps/token-broker` from depending
on a client package merely to satisfy a phase checklist.

### 5.9 `.dependency-cruiser.cjs`

Preserve the P0 `token-broker-client-dag` rule:

- client may not reach token-broker-runtime/providers, broker app,
  broker storage, Express, or PostgreSQL.

Add/update only if verification reveals a missing edge:

- downstream packages may import the package's closed root export;
- temporal-adapter may not acquire a token-broker-client dependency through
  worker reauth extraction;
- execution-worker/platform-backend/capability-adapter may not deep-import
  client source/dist/private paths.

No architecture rule shall be relaxed to make a malformed consumer pass.

### 5.10 `eslint.config.mjs`

Preserve the existing `tokenBrokerClientRules` and boundary elements.

If a lint rule is needed for P1:

- enforce that `packages/capability-adapter/src/broker-client.ts` is a
  re-export-only compatibility file;
- forbid direct `fetch` from the four P1 transport files except
  `outbound-http.ts`;
- forbid `node:crypto`, cloud SDKs, and broker-private imports in the client;
- retain lint coverage for architecture fixtures and type-test files.

Do not add global `any`/assertion suppression. Fix violations structurally.

### 5.11 Root `tsconfig.json`

The client reference is already present. P1 shall:

- keep `./packages/token-broker-client` after workflow-core;
- keep consumer package references at their own package-level;
- not duplicate client references in unrelated projects;
- verify the build graph with `tsc -b`.

Do not add apps/token-broker -> token-broker-client because no P1 source edge
exists.

### 5.12 Root `package.json`

No P1 script is missing today:

- `typecheck`
- `test:unit`
- `lint`
- `depcruise`

Preserve them. The `depcruise` command already covers client, consumer, and app
source directories. Do not add a P1-only root command that duplicates workspace
scripts.

If the manifest dependency edges change, regenerate `yarn.lock` through Yarn;
do not hand-edit it.

### 5.13 README

Update `packages/token-broker-client/README.md` to match the implementation:

- correct redaction marker to the live `[REDACTED SecretEnvelope]`;
- list exact client classes and routes;
- show the versioned bundle extension rather than an unversioned client;
- show `setClient(bundle)`;
- show `createExecutionWorker({ tokenBroker: bundle })`;
- state that external adapter implementations are P10 and not implied by P1;
- state no silent fallback between local and external modes;
- keep P0/P10 deployment language explicit as implemented versus planned.

## 6. Step-by-step execution order

Execute P1 in this order so each step has a stable prerequisite.

1. **Freeze test inputs and target signatures.**
   - Read all P0 fixtures.
   - Add the P1 client tests as failing tests.
   - Update the P0 type test to reflect `connection_unavailable`.
   - Do not change fixture JSON or hashes.

2. **Establish client-owned contracts and errors.**
   - Add `contracts.ts` and `errors.ts`.
   - Move/duplicate only the public wire and extension contracts into the
     client package.
   - Keep workflow-core compatibility definitions deprecated.

3. **Implement strict DTO and URL primitives.**
   - Add private validators and exact-key helpers.
   - Add `outbound-http.ts`.
   - Make URL, origin, redirect, timeout, abort, and response-cap tests pass.

4. **Implement the sole rehydration boundary.**
   - Add `lease-rehydration.ts`.
   - Run all lease/redaction/negative type tests.
   - Search for casts/spreads from `TokenBrokerWireLease` before continuing.

5. **Implement the four transports.**
   - `HttpTokenBrokerClient`
   - `ConnectionBindingClient`
   - `ConnectionManagementClient`
   - `OAuthCallbackExchangeClient`
   - Make each consume the shared HTTP helper and exact P0 fixture matrix.

6. **Implement OAuth and public config isolation.**
   - Add `PublicOAuth2ProviderInstanceConfig`.
   - Add `OAuth2AuthorizationBuilder`.
   - Add callback parameter validation.
   - Pass runtime and `@ts-expect-error` type tests.

7. **Publish the client root surface.**
   - Update `src/index.ts` and verify the package's closed export map.
   - Update README to match the exact exports and P1 scope.

8. **Move capability-adapter ownership.**
   - Replace `broker-client.ts` with a compatibility re-export.
   - Add manifest dependency and project reference.
   - Run focused typecheck/test.

9. **Move platform-backend transport ownership.**
   - Add config parser and `tokenBrokerClientExtensionPoint`.
   - Convert `connection-bindings.ts` into transport-free orchestration.
   - Preserve existing local config and normal callers.
   - Add config schema only if strict Backstage validation requires the
     package-local declaration.

10. **Add worker composition seam.**
    - Add `WorkerRuntimePorts.tokenBroker`.
    - Add and export `createExecutionWorker(...)`.
    - Inject the broker binding transport into reauth orchestration without
      moving the Backstage authorization decision.
    - Leave lease-to-capability acquisition to P2.

11. **Tighten architecture tests only where necessary.**
    - Verify real dependency edges and project references.
    - Update ESLint/dependency-cruiser fixtures only for verified P1 gaps.
    - Keep the apps/token-broker no-edge decision explicit.

12. **Run final focused gates, then root gates.**
    - Run P1 workspaces in DAG order.
    - Run root typecheck/test/lint/depcruise.
    - Finish with `git diff --check`.

## 7. Search-and-removal acceptance checks

Before declaring P1 complete:

```sh
rg "response\\.json\\(\\) as CredentialLease" \
  packages/token-broker-client packages/capability-adapter
```

The command shall return no matches.

```sh
rg "TokenBrokerWireLease" \
  packages/token-broker-client packages/capability-adapter \
  plugins/platform-backend apps/execution-worker
```

Review every match. Raw wire DTO references are permitted only at:

- client wire contract;
- response validator;
- `rehydrateCredentialLease(...)`;
- fixture/type tests.

```sh
rg "\\bas\\b|\\bany\\b" packages/token-broker-client/src
```

Expected matches are allowed only in normal English comments or exact P0
phrases. There shall be no TypeScript `any` and no type assertions in the P1
client/tests. `@ts-expect-error` is the one intentional negative-type
mechanism.

```sh
rg "fetch\\(" packages/token-broker-client/src
```

The only production match shall be the hardened helper. If injected tests call
fetch stubs, they are not production fetch sites.

## 8. P1 exit verification commands

Run all commands from the repository root after activating the repository Node
version (`nvm use 22.21.1`).

### Focused client and consumer gates

```sh
yarn workspace @ai-crew-suite/workflow-core typecheck
yarn workspace @ai-crew-suite/workflow-core test:unit
yarn workspace @ai-crew-suite/token-broker-client typecheck
yarn workspace @ai-crew-suite/token-broker-client test:unit
yarn workspace @ai-crew-suite/token-broker-client lint
yarn workspace @ai-crew-suite/capability-adapter typecheck
yarn workspace @ai-crew-suite/capability-adapter test:unit
yarn workspace @ai-crew-suite/capability-adapter lint
yarn workspace @ai-crew-suite/plugin-platform-backend typecheck
yarn workspace @ai-crew-suite/plugin-platform-backend test:unit
yarn workspace @ai-crew-suite/plugin-platform-backend lint
yarn workspace @ai-crew-suite/execution-worker typecheck
yarn workspace @ai-crew-suite/execution-worker test:unit
yarn workspace @ai-crew-suite/execution-worker lint
yarn workspace @ai-crew-suite/temporal-adapter typecheck
yarn workspace @ai-crew-suite/temporal-adapter test:unit
yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/token-broker test:unit
```

### Build graph verification

```sh
node .yarn/sdks/typescript/bin/tsc -b --pretty false --force
```

The build order shall contain:

```text
workflow-core
  -> token-broker-client
     -> capability-adapter
     -> platform-backend
     -> execution-worker
```

`apps/token-broker` shall remain on its existing graph and shall not acquire a
P1 client edge.

### Architecture and boundary gates

```sh
yarn depcruise
node scripts/check-token-broker-package-boundaries.mjs
```

### Root gates

Root configuration inputs changed during manifest/reference edits require
forced Turbo execution:

```sh
yarn typecheck --force
yarn test:unit --force
yarn lint --force
yarn depcruise
```

If the P1 implementation did not alter root config or package manifests, focused
gates may be run first, but the final root gates are still required.

### Final whitespace/diff gate

```sh
git --no-pager diff --check
```

## 9. P1 completion criteria

P1 is complete only when all of the following are true:

1. There is exactly one production conversion from `TokenBrokerWireLease` to
   `CredentialLease`.
2. No response is cast to a runtime lease.
3. `SecretEnvelope` has a real `Date`, a private WeakMap carrier, zero
   enumerable secret fields, and redacted JSON/string/inspection output.
4. Every new client transport uses the hardened helper and rejects unsafe URL,
   redirect, timeout, and oversize cases.
5. Binding, management, and OAuth callback responsibilities are separated and
   cannot be mixed through the wrong class.
6. `OAuth2AuthorizationBuilder` cannot receive a broker secret, KMS, Vault, or
   runtime-provider key at compile time for direct literals, and rejects extra
   keys at runtime.
7. The built authorization URL always has S256, an allowed scope set, and the
   exact configured `redirect_uri`.
8. External bundle capabilities are versioned, typed, optional only where
   specified, and never silently fall back.
9. Backstage and worker extension seams preserve all existing normal callers.
10. Strict Backstage config accepts every listed P1 public/legacy field.
11. Package dependencies and TypeScript references exist only on real edges.
12. No `any` or type assertion is introduced in P1 client production code or
    tests.
13. All focused and root exit commands pass.
14. `git diff --check` passes.

## 10. P11 compatibility removal gates

Record these as explicit temporary exceptions:

| Temporary compatibility | P11 removal action |
| --- | --- |
| `workflow-core` `TokenBrokerWireLease` | Remove; `@ai-crew-suite/token-broker-client` is authoritative |
| `workflow-core` external bundle/ports | Remove; client package is authoritative |
| `workflow-core` string-only `createSecretEnvelope` overload | Remove after all synthetic legacy callers are gone |
| `capability-adapter/src/broker-client.ts` re-export | Delete file and remove its export from capability-adapter |
| platform `connectionLookupUrl` legacy config | Remove after configuration migration |
| platform legacy lookup response adapter, if needed | Remove when broker emits P0 singular lookup DTO |
| worker direct local broker URL/fetch reauth option, if temporarily retained | Remove when all worker callers inject the binding port |
| `apps/token-broker` legacy exchange producer | Replace in P7, then delete migration comments in P11 |

P11 shall not remove a compatibility path until all P1/P2/P7/P9/P10 consumers,
fixtures, and release docs have migrated.
