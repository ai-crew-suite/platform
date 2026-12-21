# Phase P3 Implementation Plan: Runtime Engine and Frozen Registry

## 1. Purpose

This is the standalone implementation specification for
**Phase P3: Implement the Runtime Engine and Frozen Registry** in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

P3 makes `@ai-crew-suite/token-broker-runtime` the sole production owner of:

- the broker-private custody, key-protection, provider, callback, and
  generation-fencing contracts;
- the frozen provider-instance registry;
- the refresh/custody coordination performed by `TokenBrokerEngine`; and
- the framework-neutral composition helper `createBrokerRuntime(...)`.

It leaves HTTP transport in `apps/token-broker`, public OAuth authorization
metadata in `@ai-crew-suite/token-broker-client`, and stateless provider
implementations in `@ai-crew-suite/token-broker-providers`.

P3 implements the applicable controls from:

- `docs/adr/ADR-021-tenant-principal-identity-and-delegation.md`
- `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md`
- `docs/requirements/04-tool-and-capability-registry.md`
  - `REQ-430: Protocol-Generic Provider Instance and Scope Ceiling Enforcement`
  - `REQ-433: Monotonic Credential Generation and Non-Enumerating Denial`
  - `REQ-435: Upstream Refresh Failure Connection Status Transition`
- `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`
- `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`, `### Phase P3`

This plan does not authorize TypeScript, package-manifest, or existing-doc
changes by itself. It is the change specification to be followed in a later
implementation step.

## 2. Scope and non-goals

### 2.1 In scope

1. Make `packages/token-broker-runtime/src/` own the canonical broker-private
   contracts currently split between:
   - `packages/capability-adapter/src/broker/index.ts`;
   - `packages/capability-adapter/src/broker/adapters.ts`;
   - `packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts`;
     and
   - the deprecated compatibility declarations in
     `packages/workflow-core/src/governance/broker-contracts.ts`.
2. Replace `CredentialExchangeAdapter.exchange(...)` as the production engine
   seam with the broker lifecycle port `BrokerCredentialProvider`.
3. Move `TokenBrokerEngine` into `token-broker-runtime`.
4. Add `createBrokerRuntime(...)`, which must be framework-neutral and must not
   import Express, PostgreSQL, the client package, the provider package, or
   cloud/vendor SDKs.
5. Add a two-layer, startup-frozen `ProviderInstanceRegistry` for the P1 public
   catalog and the broker-only runtime catalog.
6. Enforce exact normalized `allowedApiOrigins`, `requiredScopes` /
   `allowedScopes`, sovereignty ceilings, request/operation timeouts, and
   per-instance upstream concurrency limits.
7. Complete the single-flight refresh lease, generation fencing, CAS,
   encryption, access-loss, audit, and non-enumeration behavior.
8. Update the PostgreSQL store and broker app imports to consume runtime-owned
   broker-private types.
9. Reduce `@ai-crew-suite/capability-adapter/broker` to a compatibility
   re-export shim, with an explicit P11 removal gate.
10. Tighten package, ESLint, dependency-cruiser, and project-reference policy
    around the moved ownership.
11. Add focused runtime, route, architecture, and type-level tests with zero
    `any` and zero type assertions (`as`) in all new or P3-modified test code.

### 2.2 Explicitly out of scope

- Changing P0/P1 wire DTOs or `rehydrateCredentialLease(...)`.
- Implementing the P4 cloud KMS/Vault adapters or the canonical P4
  `CredentialEnvelopeV1` conformance suite.
- Implementing the P5 `OAuth2BrokerProvider`, its dialect presets, DNS
  hardening, or vendor conformance fixtures.
- Adding P6/P7/P8 routes, callback claiming, management APIs, or
  break-glass custody workflows.
- Moving `PostgresCredentialStore` out of
  `@ai-crew-suite/storage-postgres/broker`; ADR-022 remains authoritative.
- Removing the deprecated `workflow-core` compatibility declarations before
  P11. Runtime and all production consumers stop importing them in P3, but
  the package-level compatibility shapes remain through the P11 gate.
- Removing `@ai-crew-suite/capability-adapter/broker` before P11.
- Adding Express, `pg`, client, provider, or cloud-SDK imports to
  `token-broker-runtime`.

## 3. Live baseline that P3 must consume

### 3.1 `packages/capability-adapter/src/broker/index.ts`

The live file currently owns `TokenBrokerEngine`:

```ts
interface TokenBrokerEngineOptions {
  readonly runStore: RunStore & Partial<RunBindingStore>;
  readonly credentialStore: CredentialStore;
  readonly exchangeAdapter: CredentialExchangeAdapter;
  readonly auditLogSink?: AuditLogSink;
  readonly leaseMs?: number;
}

class TokenBrokerEngine implements TokenBroker {
  constructor(private readonly options: TokenBrokerEngineOptions);
  revokeConnection(input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly reason: 'security_revoked' | 'admin_revoked';
  }): Promise<void>;
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}
```

Its live `acquire(...)` implementation:

- validates the run, tenant, principal, standing, connection binding, granted
  permissions, and bound destination;
- obtains a refresh lease only for user standing;
- incorrectly permits work to continue after `acquireRefreshLease(...)`
  returns `held`;
- still calls the legacy `CredentialExchangeAdapter.exchange(...)`; and
- wraps a grant in `SecretEnvelope` without owning refresh/custody rotation.

The same entrypoint currently exports:

```ts
export * from './local-node-crypto-key-provider.js';
export * from './adapters.js';
```

P3 must remove production ownership from this file. It may retain only
explicit compatibility re-exports and the P11 deprecation note.

### 3.2 `packages/capability-adapter/src/broker/adapters.ts`

The live provider-facing types and implementations are:

- `ExchangedCredential`;
- `OAuthRevisionPin`;
- `PermissionsReverifier`;
- `OAuthRevisionPinStore`;
- `GitHubCredentialExchangeAdapter`;
- `AtlassianCredentialExchangeAdapter`; and
- `OAuthAdapterOptions`.

The vendor adapters expose `exchangeCode(...)`, `refreshToken(...)`,
`lookupAccount(...)`, `verifyScopes(...)`, and `revoke(...)`, but their
`CredentialExchangeAdapter.exchange(...)` method always returns a denial.
They are therefore not valid production implementations of the engine's
actual operation.

P3 must not leave those secret-bearing provider operations owned by
`capability-adapter`. Contract ownership moves to runtime. Any compatibility
code retained solely so the old subpath compiles must be moved to
`token-broker-providers` as explicitly deprecated provider-side compatibility
code. P3 does not implement the P5 `OAuth2BrokerProvider`; the legacy classes
must not be treated as the replacement for that provider.

### 3.3 `packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts`

The live broker-owned implementation is:

```ts
class LocalNodeCryptoKeyProvider implements KeyProtectionProvider {
  readonly providerId = 'local-node-crypto';
  generateDataKey(
    ctx: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}
```

It uses `node:crypto`, audits every unwrap, and currently accepts the legacy
optional `KeyContext` tuple plus `tenantRef` / `principal` aliases. P3 moves
this zero-vendor-SDK implementation to runtime, changes it to the exact
seven-field `KeyContext`, and updates its tests without `any` or `as`.

### 3.4 `packages/workflow-core/src/governance/broker-contracts.ts`

The consumer-facing contracts that remain owned by `workflow-core` are:

```ts
interface TokenBroker {
  acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
}
```

plus `CredentialIntent`, `CredentialLease`, `SecretEnvelope`,
`SecretEnvelopeSecret`, `SecretEnvelopeSecretProjection`, `CustodyMode`, and
the structured denial/reauth result types including
`ConnectionUnavailableResult`, `OAuthCallbackExchangeResult`,
`ConnectionListResult`, and `RevocationResult`.

`AccessLossReason` currently contains:

- `expired_no_refresh`
- `refresh_rejected`
- `grant_revoked`
- `consent_expired`
- `provider_account_mismatch`
- `upstream_revoked`
- `scopes_downgraded`
- `insufficient_permission`
- `user_disconnected`
- `admin_revoked`
- `security_revoked`

P3 shall use the first six terminal causes in the applicable refresh/connect
transitions and must preserve the public result unions.

The following broker-private declarations are currently deprecated P0
compatibility declarations in this file:

- `ConnectionStatus`;
- `ConnectionBindingMetadata`;
- `ConnectionMetadata`;
- `EncryptedCredentialRecord`;
- `CredentialStore`;
- `CredentialExchangeAdapter`;
- `KeyContext`;
- `WrappedKey`; and
- `KeyProtectionProvider`.

`CredentialStore` currently exposes the exact methods:

```ts
getMetadata(tenantRef, connectionId): Promise<ConnectionMetadata | undefined>;
listBindingMetadata?(tenantRef, principal): Promise<readonly ConnectionBindingMetadata[]>;
readSecret(tenantRef, connectionId): Promise<EncryptedCredentialRecord | undefined>;
compareAndSwapSecret(
  record: EncryptedCredentialRecord,
  expectedGeneration: number,
): Promise<'ok' | 'conflict'>;
advanceCredentialGenerationFence?(
  tenantRef: TenantRef,
  connectorId: string,
  fenceGeneration: number,
): Promise<'ok' | 'conflict'>;
setStatus(
  tenantRef: TenantRef,
  connectionId: string,
  status: ConnectionStatus,
): Promise<void>;
purge(tenantRef: TenantRef, connectionId: string): Promise<void>;
acquireRefreshLease?(
  tenantRef: TenantRef,
  connectionId: string,
  holderId: string,
  generation: number,
  leaseMs: number,
): Promise<'acquired' | 'held'>;
releaseRefreshLease?(
  tenantRef: TenantRef,
  connectionId: string,
  holderId: string,
): Promise<void>;
rewrapSecret?(
  tenantRef: TenantRef,
  connectionId: string,
  keyProvider: KeyProtectionProvider,
): Promise<'ok' | 'not_found'>;
```

P3 makes runtime’s versions canonical. The duplicate `workflow-core` shapes
remain deprecated only through P11 because a `workflow-core -> runtime`
re-export would violate the required runtime DAG. No P3 production consumer
may import broker-private types from `workflow-core`.

### 3.5 `packages/token-broker-runtime`

The live package is already a package shell:

- `package.json` exports only `"."`;
- the only dependency is `@ai-crew-suite/workflow-core`;
- `tsconfig.json` references only `../workflow-core`;
- root `tsconfig.json` already references
  `./packages/token-broker-runtime`; and
- `src/index.ts` currently re-exports the following types from
  `workflow-core`:
  `ConnectionBindingMetadata`, `ConnectionMetadata`, `ConnectionStatus`,
  `CredentialExchangeAdapter`, `CredentialStore`,
  `EncryptedCredentialRecord`, `KeyContext`, `KeyProtectionProvider`, and
  `WrappedKey`.

P3 replaces those forwards with local canonical declarations and actual
runtime implementation exports. Do not add another internal dependency.

### 3.6 `packages/token-broker-client/src/contracts.ts`

P1 has already frozen the public exact-key shape:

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

`OAuth2AuthorizationBuilder` already:

- exact-key validates the public config;
- enforces `pkceMethod: 'S256'`;
- rejects invalid/missing scopes; and
- prevents `requestedScopes` outside `allowedScopes`.

P3 must preserve this shape unchanged and add the engine-side runtime checks;
it must not widen this type to broker-only fields.

### 3.7 `packages/storage-postgres/src/broker.ts`

`PostgresCredentialStore` currently implements the store port and owns:

- `credential_refresh_lease` single-flight acquisition/release;
- `connector_generation_fences` advancement;
- payload read and encrypted-record decode;
- `compareAndSwapSecret(...)`; and
- status, purge, and rewrap operations.

It imports all broker-private types from `@ai-crew-suite/workflow-core`, uses
the old optional `KeyContext`, and uses `as` type assertions in existing
source. P3 changes its type imports and the `KeyContext` construction. It does
not move the class or its SQL into another package.

### 3.8 `apps/token-broker/src`

`apps/token-broker/src/main.ts` is the Express composition root. Its live
signatures include:

```ts
function createTokenBrokerApp(options: {
  readonly config: TokenBrokerRuntimeConfig;
  readonly pool?: PgPool;
  readonly runStore: RunStore & {
    readonly findRun?: (...) => Promise<RunRecord | undefined>;
  };
  readonly credentialStore?: CredentialStore;
  readonly oauthConsentFlowStore?: OAuthConsentFlowStore;
  readonly exchangeAdapter: CredentialExchangeAdapter;
  readonly auditLogSink?: AuditLogSink;
  readonly keyProtectionProvider?: KeyProtectionProvider;
  readonly authenticateWorkload?: TokenBrokerWorkloadAuthenticator;
  readonly authenticateBreakGlass?: TokenBrokerWorkloadAuthenticator;
  readonly engine?: TokenBrokerEngine;
}): express.Express;
```

It currently imports `TokenBrokerEngine` from
`@ai-crew-suite/capability-adapter/broker` and imports `CredentialStore`,
`CredentialExchangeAdapter`, and `KeyProtectionProvider` from
`workflow-core`.

`apps/token-broker/src/start.ts` currently passes an unconfigured
`CredentialExchangeAdapter` that throws “No credential exchange provider is
configured.” P3 preserves fail-closed startup behavior until P5 supplies a
real provider, but replaces the old adapter seam and composes the runtime
through `createBrokerRuntime(...)`.

The app package currently has dependencies on `capability-adapter`,
`storage-postgres`, and `workflow-core`, and its TypeScript references match
those three packages. P3 replaces the capability runtime dependency with a
real runtime dependency and adds only additional package references that the
composition root actually uses.

### 3.9 Lint and architecture state

`eslint.config.mjs` already:

- permits `token-broker-runtime` to depend only on `workflow-core`;
- forbids client/provider/app imports from runtime;
- forbids capability-adapter production ownership of runtime/providers; and
- contains `capabilityAdapterLegacyP0Allowlist`, a three-file exception for
  `broker/index.ts`, `broker/adapters.ts`, and
  `broker/local-node-crypto-key-provider.ts`.

`.dependency-cruiser.cjs` similarly contains the
`capability-adapter-broker-private-compatibility` exception with the
`index`, `adapters`, and `local-node-crypto-key-provider` paths.

P3 removes those P0 legacy ownership allowlists. Because the public broker
subpath remains for P11 compatibility, the replacement policy is much
narrower:

- only `packages/capability-adapter/src/broker/index.ts` may re-export from
  runtime/provider public package roots;
- that file may contain no local classes, interfaces, crypto, or provider
  behavior;
- no other capability-adapter file may depend on runtime/provider packages;
  and
- any exception explicitly says `P11 removal owner`.

The manifest checker in
`scripts/check-token-broker-package-boundaries.mjs` is invoked by
`yarn depcruise`. Its live allowed internal dependencies must be updated for
actual P3 graph changes; it is part of the P3 boundary implementation, not a
documentation-only no-op.

## 4. Target package ownership and DAG

The P3 ownership graph is:

```text
workflow-core
  <- token-broker-client
  <- token-broker-runtime
       <- token-broker-providers
       <- storage-postgres
       <- apps/token-broker
```

`capability-adapter` is a compatibility exception only at its broker index:

```text
capability-adapter/src/broker/index.ts
  -> token-broker-runtime
  -> token-broker-providers (only for temporary legacy provider re-exports,
                              if retained through P11)
```

No runtime file may import:

- `@ai-crew-suite/token-broker-client`;
- `@ai-crew-suite/token-broker-providers`;
- `@ai-crew-suite/capability-adapter` or its `/broker` subpath;
- `express`;
- `pg`;
- `apps/token-broker`;
- any vendor cloud SDK; or
- any Backstage framework package.

`token-broker-runtime` may import Node’s framework-neutral cryptographic
primitive `node:crypto` because the package is responsible for fresh CSPRNG
DEK/IV generation and the built-in local key provider. This does not authorize
filesystem, network, process-state, or framework imports.

## 5. Canonical runtime contracts

### 5.1 `CredentialStore` and persistence records

Create the canonical runtime definitions with the following semantic shape.
Use parameter names and readonly behavior consistently:

```ts
type ConnectionStatus =
  | 'connected'
  | 'insufficient_permission'
  | 'expired'
  | 'revoked'
  | 'reconnect_required';

interface ConnectionBindingMetadata {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly status: ConnectionStatus;
}

interface ConnectionMetadata extends ConnectionBindingMetadata {
  readonly providerAccountId: string;
  readonly generation: number;
  readonly grantedPermissions: readonly string[];
}

interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly ciphertext: string;
  readonly generation: number;
  readonly wrappedKeyRef: string;
}

interface ConnectorGenerationFenceRecord {
  readonly tenantRef: TenantRef;
  readonly connectorId: string;
  readonly fenceGeneration: number;
}

interface CredentialRefreshLeaseRecord {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly holderId: string;
  readonly generation: number;
  readonly expiresAt: Date;
}
```

`CredentialStore` remains the persistence port, but in runtime:

```ts
interface CredentialStore {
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
  setStatus(
    tenantRef: TenantRef,
    connectionId: string,
    status: ConnectionStatus,
  ): Promise<void>;
  purge(tenantRef: TenantRef, connectionId: string): Promise<void>;
  acquireRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
    generation: number,
    leaseMs: number,
  ): Promise<'acquired' | 'held'>;
  releaseRefreshLease?(
    tenantRef: TenantRef,
    connectionId: string,
    holderId: string,
  ): Promise<void>;
  rewrapSecret?(
    tenantRef: TenantRef,
    connectionId: string,
    keyProvider: KeyProtectionProvider,
  ): Promise<'ok' | 'not_found'>;
}
```

P3 may make refresh lease/fence methods required only if every production
runtime path enables them. If they remain optional for compatibility fixtures,
the engine must fail closed when refresh custody requires a missing operation;
it must never silently proceed as if exclusive custody were acquired.

### 5.2 Exact seven-field `KeyContext`

The runtime `KeyContext` is exact and contains no optional aliases:

```ts
interface KeyContext {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly principalKind: 'user' | 'service';
  readonly principalId: string;
  readonly providerInstanceId: string;
  readonly purpose:
    | 'provider-credential'
    | 'workflow-payload'
    | 'checkpoint'
    | 'oauth-pkce-verifier';
  readonly generation: number;
}
```

Do not include `tenantRef`, `principal`, or optional versions of the seven
canonical fields in the runtime declaration.

Keep:

```ts
interface WrappedKey {
  readonly keyId: string;
  readonly ciphertext: string;
}

interface KeyProtectionProvider {
  readonly providerId: string;
  generateDataKey(
    ctx: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}
```

Runtime code must validate `generation` as a non-negative safe integer and the
plaintext DEK as exactly 32 bytes before payload encryption.

### 5.3 Provider lifecycle and grant contracts

Remove `CredentialExchangeAdapter` as the production engine dependency.
Define broker-private provider types in runtime with the lifecycle from
ADR-025:

```ts
interface BrokerCredentialProvider {
  readonly providerType: string;
  resolveServiceCredential?(
    input: ServiceCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;
  exchangeCode(
    input: AuthorizationCodeExchangeRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrant>;
  refreshCredential(
    input: RefreshCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderGrantRefreshResult>;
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

Use an exact protocol result, not a thrown vendor-specific error switch, for
refresh/access-loss classification:

```ts
type ProviderGrantRefreshResult =
  | { readonly status: 'rotated'; readonly grant: ProviderGrant }
  | {
      readonly status: 'access_lost';
      readonly cause:
        | 'refresh_rejected'
        | 'grant_revoked'
        | 'consent_expired'
        | 'provider_account_mismatch'
        | 'expired_no_refresh'
        | 'scopes_downgraded';
    }
  | {
      readonly status: 'insufficient_permission';
      readonly missingScopes: readonly string[];
    }
  | {
      readonly status: 'transient_failure';
      readonly retryAfterSeconds?: number;
    };
```

`ProviderGrant` is broker-only and contains:

```ts
interface ProviderGrant {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly tokenType: string;
  readonly providerAccountId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly grantedScopes: readonly string[];
}
```

`ProviderCredentialLease` is the broker-private secret projection used
between provider dispatch and envelope construction. It must never be
exported from `token-broker-client`.

Use separate exact request types rather than loose objects:

- `ServiceCredentialRequest`;
- `AuthorizationCodeExchangeRequest`;
- `RefreshCredentialRequest`;
- `RevokeGrantRequest`; and
- `BrokerExchangeContext`.

Every request that carries a provider instance must carry the frozen
`BrokerOAuth2ProviderInstanceConfig` or exact custom-provider config chosen by
the registry, never caller-supplied endpoints.

### 5.4 Callback custody contracts

Move secret-bearing callback custody types out of capability/workflow
compatibility ownership into runtime:

- `OAuthCallbackCustodyInput`;
- `OAuthCallbackCustodyReceipt`;
- `OAuthRevisionPin`;
- `PermissionsReverifier`; and
- the internal encrypted callback/custody material type used by the future
  callback exchange route.

The public `OAuthCallbackExchangeResult` remains in
`workflow-core`/`token-broker-client` because it is a non-secret protocol
result. The runtime callback input may carry a code verifier or authorization
code only inside the broker boundary; it must not be exported from the client
package or placed in workflow DTOs.

Exact callback request fields include the verified tenant/principal,
provider instance, connector/revision pin, callback code/verifier, redirect
URI, requested scopes, and optional expected provider account. The receipt
contains only:

```ts
connectionId
providerInstanceId
generation
grantedScopes
```

or a closed denied/expired result; it never contains provider tokens.

## 6. Two-layer provider-instance registry

### 6.1 Public and broker-only exact-key types

Keep P1’s `PublicOAuth2ProviderInstanceConfig` exactly unchanged.

Define `BrokerOAuth2ProviderInstanceConfig` in runtime as a distinct,
broker-only exact-key type. It contains the public identity/authorization
fields plus:

- `providerType`;
- `tokenUrl`;
- optional `revocationUrl`;
- optional `jwksUrl`;
- optional exact `accountDiscovery` declaration;
- `clientSecretRef` and/or injected secret material;
- `allowedApiOrigins`;
- `requestTimeoutMs`;
- `totalOperationTimeoutMs`;
- `maxConcurrentUpstreamRequests`;
- optional `approvedIssuers`;
- optional `cloudAccountScope`;
- optional `allowedRegions`;
- optional `pinnedKmsEndpoint`;
- optional `pinnedSecretManagerEndpoint`; and
- any exact provider/account destination-origin pins needed by the configured
  account-discovery protocol.

Do not declare the broker type as a structural alias of the public type and do
not pass either layer as `Record<string, unknown>`. A broker value must require
a broker-only discriminant/brand at the type level, and runtime validation
must use closed key lists. A dedicated projection function creates a public
catalog value explicitly; object spread from broker config is prohibited.

`ProviderInstanceConfig` is the closed broker-layer union for OAuth2 and
custom provider instances. Unknown provider types/dialects fail startup.

### 6.2 Startup validation and deep freeze

`ProviderInstanceRegistry` must:

```ts
class ProviderInstanceRegistry {
  constructor(configs: readonly ProviderInstanceConfig[]);
  resolve(providerInstanceId: string): ProviderInstanceConfig | undefined;
  resolveRequired(providerInstanceId: string): ProviderInstanceConfig;
  publicCatalog(): readonly PublicOAuth2ProviderInstanceConfig[];
}
```

Startup behavior:

1. Reject duplicate `providerInstanceId` values.
2. Exact-key validate every broker config and every public projection.
3. Reject unknown/malformed secret, KMS, Vault, endpoint, and sovereignty keys.
4. Reject cross-layer mixing, including any public input carrying token,
   secret, custody, KMS, or Vault fields.
5. Require HTTPS for non-loopback endpoints.
6. Require exact scheme/host/port/path pinning where the configured field is a
   full endpoint, and canonical origin pinning where the field is an origin.
7. Validate the public projection independently and deep-freeze nested arrays
   and objects.
8. Deep-freeze the broker config and expose no mutable map, array, or object.
9. Fail readiness/startup on any invalid declaration; never defer validation
   until a workflow operation.

`publicCatalog()` may return only the ten P1 public fields and may not expose
`tokenUrl`, revocation/JWKS/account discovery, secret material, KMS/Vault
fields, timeout/concurrency state, or sovereignty ceilings.

### 6.3 Exact origin, scope, and dispatch enforcement

Normalize each `allowedApiOrigins` declaration to its exact URL origin. The
stored value must equal the normalized origin, and path/query/hash/userinfo
values are invalid for origin entries.

Before dispatch, the registry/engine must require:

- the exact `providerInstanceId`;
- `intent.destination.origin` exactly equal to one frozen normalized
  `allowedApiOrigins` entry;
- the requested `requiredScopes` to be unique and bounded;
- every `requiredScopes` entry to exist in the instance’s
  `allowedScopes`/ceiling;
- `defaultScopes` to be a subset of `allowedScopes`;
- returned `grantedScopes` to include all `requiredScopes`; and
- a returned account ID to match any pinned reconnect/provider account.

The P1 `OAuth2AuthorizationBuilder` continues to enforce the public
authorization-side `allowedScopes` ceiling. `TokenBrokerEngine` must repeat the
closed check at the trusted broker exchange boundary; it must not trust the
client-side check as authorization.

No fallback to another provider instance or dialect is permitted.

### 6.4 Sovereignty ceilings

At startup and immediately before each outbound dispatch:

- require any upstream issuer to match one frozen `approvedIssuers` exactly;
- require the provider account to satisfy `cloudAccountScope`;
- require account/region/residency evidence to be inside `allowedRegions`;
- require KMS calls to use exact `pinnedKmsEndpoint` equality, when present;
- require secret-manager calls to use exact
  `pinnedSecretManagerEndpoint` equality, when present;
- require the exact provider endpoint and account-discovery destination origins
  from the frozen config; and
- reject mixed schemes, malformed values, cross-account, cross-region,
  issuer mismatch, and endpoint-origin mismatch before any outbound call.

The runtime itself does not implement provider/KMS network calls. It passes a
validated, frozen config and an AbortSignal to injected ports. Provider and
KMS implementations in later phases must call the same dispatch assertions
immediately before their outbound calls. The P3 tests prove the runtime
assertions cannot be bypassed by a changed/mutated source config.

### 6.5 Timeout budgets

Add:

```ts
interface ProviderInstanceTimeoutConfig {
  readonly requestTimeoutMs: number;
  readonly totalOperationTimeoutMs: number;
}
```

Defaults and bounds:

- `requestTimeoutMs`: default `10_000`, integer `500..30_000`;
- `totalOperationTimeoutMs`: default `20_000`, integer
  `1_000..60_000`; and
- `totalOperationTimeoutMs >= requestTimeoutMs`.

The validated values are deep-frozen in the registry.

For each `exchangeCode`, `refreshCredential`, and `revokeGrant` operation,
create one operation deadline. Every HTTP sub-step must use
`AbortSignal.any(operationDeadlineSignal, perRequestTimeoutSignal, callerSignal)`.
Subsequent sub-steps inherit the remaining total budget; they must not create
a fresh full operation deadline.

P3 owns the registry validation and the runtime signal composition contract.
P5 owns the actual OAuth HTTP calls, but must consume this contract rather than
recreate independent timeout policy.

### 6.6 Per-instance concurrency semaphore

Add `maxConcurrentUpstreamRequests`:

- default `16`;
- integer range `1..256`;
- one in-flight permit map keyed only by `providerInstanceId`; and
- no global semaphore and no queue.

The `acquire` attempt is fail-fast. On saturation, return a sanitized transient
failure represented internally as `UPSTREAM_CONCURRENCY_LIMITED`, with HTTP
composition adding `503` and `Retry-After`. Permit acquisition/release must
cover token exchange, refresh, revocation, JWKS, and account discovery calls.
Unrelated provider instances retain independent capacity.

P3 supplies the semaphore and registry dispatch wrapper. P5 must route all
upstream OAuth requests through it rather than creating a package-local
semaphore.

## 7. `TokenBrokerEngine` and `createBrokerRuntime(...)`

### 7.1 Composition API

Define:

```ts
interface BrokerRuntimeOptions {
  readonly runStore: RunStore & Partial<RunBindingStore>;
  readonly credentialStore: CredentialStore;
  readonly keyProtectionProvider: KeyProtectionProvider;
  readonly providers: BrokerCredentialProviderRegistry;
  readonly providerInstances: ProviderInstanceRegistry;
  readonly custodyMode: CustodyMode;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
  readonly expirySkewSeconds?: number;
  readonly refreshLeaseMs?: number;
}

interface BrokerRuntime {
  readonly engine: TokenBrokerEngine;
  readonly tokenBroker: TokenBroker;
}

function createBrokerRuntime(options: BrokerRuntimeOptions): BrokerRuntime;
```

The exact public factory name is `createBrokerRuntime(...)`. Do not name the
runtime helper `createTokenBrokerApp(...)`.

`BrokerClock` must expose an injectable deterministic now value. `clock` is
required so the tests do not use real time. A default implementation may be
created only in `apps/token-broker`, not by a hidden `Date.now()` fallback in
the engine.

`createBrokerRuntime(...)` must not import:

- `express`;
- `pg`;
- `@ai-crew-suite/token-broker-client`;
- `@ai-crew-suite/token-broker-providers`; or
- any cloud/vendor SDK.

`apps/token-broker` remains responsible for Express, `pg`, process environment,
workload auth, and constructing concrete/injected provider adapters.

### 7.2 Engine options and public method

`TokenBrokerEngine` implements `TokenBroker` and retains:

```ts
acquire(intent: CredentialIntent, signal: AbortSignal): Promise<CredentialLease>;
```

Its options no longer include `exchangeAdapter`. They include the canonical
runtime contracts from `BrokerRuntimeOptions`.

Keep `revokeConnection(...)` with the live signature, but map and audit it
through the same centralized failure/redaction helpers. P3 does not add the
later self-service revocation route.

### 7.3 Deterministic access-token expiry skew

Configuration:

- `expirySkewSeconds` default `30`;
- startup validation: non-negative safe integer;
- hard ceiling `300`; and
- effective skew per token:
  `Math.min(configuredSkewMs, Math.floor(issuedTtlMs / 2))`.

Use the injected clock and the persisted `issuedAt`/`expiresAt` values. A
newly minted 1-second token must not refresh immediately merely because the
default skew is 30 seconds; its effective skew is bounded to 500 ms.

If a token is still outside the effective refresh window, use it without a
refresh lease. Enter refresh only when:

```text
now >= expiresAt - effectiveSkew
```

This check must not extend a caller token’s TTL or create a fresh operation
deadline.

### 7.4 Refresh single-flight algorithm

For a user standing with custody refresh:

1. Verify the intent, run record, principal, tenant, standing, connection
   binding, provider instance, destination, scope, and account pin.
2. Read the connection metadata and stop with the uniform
   `connection_unavailable` denial for missing/cross-tenant/cross-principal/
   crypto-unavailable cases.
3. Return a terminal `access_lost` result immediately for a terminal persisted
   status:
   - expired -> `expired_no_refresh`;
   - revoked -> `grant_revoked` (or the more specific public revocation reason
     already present in metadata, if that classification is added later);
   - reconnect-required -> `refresh_rejected`; and
   - insufficient permission -> `scopes_downgraded` /
     `insufficient_permission` classification as applicable.
4. Read/decrypt the encrypted record only after every public binding and
   origin/scope assertion passes.
5. If the access token is outside the effective refresh window, produce the
   short-lived envelope without rotating custody state.
6. Inside the refresh window:
   - acquire `credential_refresh_lease` with the current metadata generation
     and a unique holder ID;
   - if `acquireRefreshLease(...)` returns `held`, do not read a new refresh
     token, call the provider, encrypt, CAS, set status, or release another
     holder’s lease; optionally perform one bounded metadata/record re-read
     only after the holder lease is known to have completed;
   - after acquisition, re-read metadata and require the generation still
     equals the leased generation;
   - advance/validate the `connector_generation_fences` record through
     `advanceCredentialGenerationFence(...)`, using a deterministic connector
     key that does not reveal a token;
   - read the same-generation secret, unwrap the DEK, decrypt, call
     `refreshCredential(...)`, and validate scopes/account/issuer/region;
   - generate a fresh 32-byte DEK and 12-byte `payloadIv`;
   - encrypt, then CAS the new encrypted record at `generation + 1`;
   - update/audit only after CAS success; and
   - release the lease in `finally` only with the acquired holder ID.

A lease `held` result is a stop condition, never the start of another
concurrent refresh. There is no unbounded retry loop.

### 7.5 Generation fencing and CAS

Every successful persisted credential replacement must:

- increment `generation` strictly by one;
- use `connector_generation_fences` / CAS to prevent a stale worker from
  overwriting newer custody state;
- preserve `connectionId`; and
- reject stale, equal, skipped, or decreasing generations.

`PostgresCredentialStore.compareAndSwapSecret(...)` already enforces payload
and connection generation CAS in one transaction. P3 must not bypass it. The
runtime additionally uses the generation fence port before refresh and maps a
CAS conflict to sanitized failure while auditing only a `generation_conflict`
reason.

No `TokenBrokerEngine` API accepts a generation supplied by workflow input.
The only generation used is broker-owned persisted metadata.

### 7.6 Fresh encryption randomness

For every connect, refresh rotation, reconnect, and service credential
upsert, centralize encryption behind one runtime helper, for example:

```ts
encryptCredentialPayload(
  plaintext: ProviderGrantCustodyPayload,
  context: KeyContext,
  keyProtectionProvider: KeyProtectionProvider,
): Promise<EncryptedCredentialRecord>;
```

The production input type must not contain a `plaintextDek`, `wrappedKey`,
`payloadIv`, `nonce`, or caller-chosen randomness override.

Each call must:

- call CSPRNG-backed key generation and validate exactly 32 plaintext DEK
  bytes;
- generate a fresh 12-byte `payloadIv` with
  `node:crypto.randomBytes(12)`;
- never reuse a DEK or IV from a previous operation;
- use generation in the AAD/context;
- fill plaintext DEK/work buffers with zeroes in `finally`; and
- produce a record only after the key wrapper and payload encryption both
  succeed.

P3 connect/upsert routes may not yet exist, but the shared runtime helper and
contract must be used by every P3 test and later route added before P11. Tests
assert two consecutive encryptions produce distinct 32-byte DEK sources and
12-byte IVs.

### 7.7 Refresh failure status transitions

Normalize upstream failure before the engine:

- `invalid_grant` or HTTP 401:
  persist `reconnect_required`, audit, and return
  `{ status: 'access_lost', reason: 'refresh_rejected', connectionId }`.
- 403 or missing required scope:
  persist `insufficient_permission`, audit, and return an
  `access_lost` scope-related result.
- `grant_revoked`, consent expiry, account mismatch, expired/no-refresh, and
  scopes downgraded:
  transition to the corresponding terminal persisted status and return the
  corresponding public `AccessLossReason`.

Order is mandatory:

1. conservatively transition persisted connection status;
2. durably append redacted audit evidence; and
3. only then return the result.

If status persistence or audit fails, do not emit a successful grant and do
not return a success-shaped response. Audit payloads must never include
access/refresh tokens, auth codes, verifiers, raw provider bodies, DEK/KEK
material, or raw account PII.

### 7.8 Centralized non-enumeration and error/audit split

Create one runtime failure normalizer, for example
`connectionUnavailable(...)`, that maps:

- missing connection;
- cross-tenant;
- cross-principal;
- mismatched standing/provider instance;
- missing encrypted record;
- DEK unwrap failure;
- KEK unwrap failure; and
- generation/CAS unavailable state

to exactly:

```ts
{ status: 'denied', reason: 'connection_unavailable' }
```

Do not expose the granular source reason in a thrown message, response,
`CredentialLease`, `console` log, or HTTP middleware error. Granular internal
diagnostics such as:

- `connection_missing`;
- `tenant_mismatch`;
- `principal_mismatch`;
- `secret_record_missing`;
- `dek_unwrap_failed`;
- `kek_unwrap_failed`; and
- `generation_conflict`

are sent only to `AuditLogSink` after redaction. Audit delivery failure must
still prevent a success-shaped result.

The Express error middleware in `apps/token-broker` delegates to this
normalizer for all unknown/unauthorized/crypto-unavailable connection cases.
It must not serialize the original error.

## 8. File-by-file implementation specification

### 8.1 `packages/token-broker-runtime/package.json`

- Retain the closed root-only export map.
- Retain the dependency on `@ai-crew-suite/workflow-core`.
- Do not add `express`, `pg`, `token-broker-client`,
  `token-broker-providers`, `capability-adapter`, or any cloud SDK.
- Keep `build`, `typecheck`, `lint`, and `test:unit`.

### 8.2 `packages/token-broker-runtime/tsconfig.json`

- Keep `../workflow-core` as the only package reference.
- Keep `"include": ["src/**/*.ts"]`.
- Do not reference storage, client, providers, capability adapter, or app.

### 8.3 `packages/token-broker-runtime/src/contracts/storage.ts`

- Add canonical `ConnectionStatus`, `ConnectionBindingMetadata`,
  `ConnectionMetadata`, `EncryptedCredentialRecord`,
  `ConnectorGenerationFenceRecord`, `CredentialRefreshLeaseRecord`, and
  `CredentialStore`.
- Use workflow-owned `TenantRef`, `PrincipalRef`, `AuditLogSink`, `CustodyMode`,
  intent, and lease types only.
- Add JSDoc to every exported declaration.
- Do not export persistence implementations.

### 8.4 `packages/token-broker-runtime/src/contracts/key-protection.ts`

- Add the exact seven-field `KeyContext`, `WrappedKey`, and
  `KeyProtectionProvider`.
- Remove all aliases and optional fields from the runtime version.
- Validate non-negative safe-integer generations at use sites.

### 8.5 `packages/token-broker-runtime/src/contracts/provider.ts`

- Add `BrokerCredentialProvider`, `ProviderGrant`,
  `ProviderGrantRefreshResult`, `ProviderCredentialLease`,
  `ServiceCredentialRequest`, `AuthorizationCodeExchangeRequest`,
  `RefreshCredentialRequest`, `RevokeGrantRequest`, and
  `BrokerExchangeContext`.
- Do not declare `CredentialExchangeAdapter` in the canonical surface.
- Make provider configuration passed to every method frozen and broker-only.
- Do not include raw wire DTOs from `token-broker-client`.

### 8.6 `packages/token-broker-runtime/src/contracts/callback-custody.ts`

- Add `OAuthCallbackCustodyInput`, `OAuthCallbackCustodyReceipt`,
  `OAuthRevisionPin`, `PermissionsReverifier`, and any exact encrypted
  callback custody type required for the future callback route.
- Keep `OAuthCallbackExchangeResult` in workflow/client ownership.
- Verify no callback type enters a workflow DTO or public client export.

### 8.7 `packages/token-broker-runtime/src/provider-instance/`

Add:

- `config.ts`: `BrokerOAuth2ProviderInstanceConfig`,
  `BrokerCustomProviderInstanceConfig`, `ProviderInstanceConfig`, timeout,
  sovereignty, account-discovery, and region exact-key definitions.
- `validation.ts`: exact-key, URL/origin, scope, timeout, concurrency, and
  sovereignty startup validators.
- `registry.ts`: `ProviderInstanceRegistry`, immutable storage, exact
  resolution, and explicit public projection.
- `dispatch-guards.ts`: immediate-before-dispatch issuer/account/region/origin
  checks.
- `timeout.ts`: request/operation signal composition.
- `upstream-semaphore.ts`: per-`providerInstanceId` fail-fast permit manager.

All returned config values are deeply frozen. No exported mutable registry map
is allowed.

### 8.8 `packages/token-broker-runtime/src/token-broker-engine.ts`

- Move `TokenBrokerEngine` and `TokenBrokerEngineOptions` here.
- Replace `exchangeAdapter` with the provider registry and all P3 injected
  ports.
- Implement run/binding verification from the live engine without weakening
  any check.
- Enforce instance, exact origin, scopes, account, sovereignty, skew,
  single-flight lease, read/decrypt/refresh/encrypt/CAS/audit order.
- Use the centralized failure mapper for non-enumeration.
- Treat `held` as a stop condition.
- Use the injected clock in every timing decision.
- Preserve `revokeConnection(...)` and audit-before-result behavior.

### 8.9 `packages/token-broker-runtime/src/composition.ts`

- Add `BrokerRuntimeOptions`, `BrokerRuntime`, and
  `createBrokerRuntime(options)`.
- Construct `TokenBrokerEngine` and return it both directly and as the
  `TokenBroker` port.
- Perform startup invariant checks that do not belong to Express/`pg`.
- Do not name any helper `createTokenBrokerApp`.
- Do not read `process.env`.

### 8.10 `packages/token-broker-runtime/src/credential-encryption.ts`

- Add the shared payload encryption helper used by refresh/connect/upsert.
- Generate and validate a fresh 32-byte CSPRNG DEK through the key provider.
- Generate a fresh 12-byte CSPRNG `payloadIv` with `randomBytes(12)`.
- Do not accept DEK/IV/wrapped-key overrides in production inputs.
- Zero plaintext work buffers in `finally`.
- Keep canonical P4 envelope validation out of P3 unless already required to
  compile the live PostgreSQL opaque envelope fields.

### 8.11 `packages/token-broker-runtime/src/key-protection/local-node-crypto-key-provider.ts`

- Move the current local provider here.
- Retain `node:crypto` AES-256-GCM/HKDF and the production opt-in gate.
- Change `LocalNodeCryptoContext` to the exact seven-field context or remove
  the redundant subtype.
- Update AAD construction to use all seven fields without old `tenantRef` /
  `principal` aliases.
- Preserve audit-on-unwrap and secret-free audit output.
- Do not add cloud SDKs.

### 8.12 `packages/token-broker-runtime/src/failures.ts`

- Add the internal granular diagnostic union.
- Add one public `connection_unavailable` mapper.
- Add the redacted audit helper used by engine and route composition.
- Ensure `Error.message`, `cause`, JSON, `toString`, and audit payload never
  retain provider body, token, authorization code, verifier, DEK, KEK, or raw
  account PII.

### 8.13 `packages/token-broker-runtime/src/index.ts`

Stop forwarding P0 types from workflow-core. Export only:

- runtime-owned contracts;
- `ProviderInstanceRegistry` and startup/dispatch helpers;
- `TokenBrokerEngine`;
- `createBrokerRuntime`;
- the local key provider;
- the deterministic test provider only if it remains part of the public
  compatibility API; and
- no callback secret, wire lease, client, provider implementation, or app type.

If a deterministic provider remains for P0 tests, mark it test/development
compatibility and implement `BrokerCredentialProvider`, never the removed
`CredentialExchangeAdapter.exchange(...)` shape.

### 8.14 `packages/capability-adapter/src/broker/index.ts`

Reduce this to imports from public roots and re-exports only. It must:

- export runtime-owned engine/contracts/key provider from
  `@ai-crew-suite/token-broker-runtime`;
- export any retained legacy provider compatibility from
  `@ai-crew-suite/token-broker-providers`;
- contain no function/class/interface implementation;
- contain no `node:crypto`, HTTP, OAuth, custody, or storage logic; and
- carry a file-level JSDoc/deprecation statement: compatibility only, remove
  in P11.

Do not add deep source/dist imports.

### 8.15 `packages/capability-adapter/src/broker/adapters.ts`

- Remove secret-bearing provider implementation ownership from this package.
- If legacy exports are retained for P11, move the code to a deprecated
  compatibility module under `packages/token-broker-providers/src/`.
- Adapt the moved runtime contract to `BrokerCredentialProvider`; do not keep a
  production `exchange(...)` whose real secret-bearing methods live outside
  the interface.
- Update only the affected compatibility tests; this is not the P5 OAuth2
  provider implementation.

### 8.16 `packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts`

- Delete the production implementation after moving it to runtime.
- Do not leave a forwarding file under the broker directory if it would
  qualify as broker-private production ownership.
- The only compatibility entrypoint is `broker/index.ts`.

### 8.17 `packages/capability-adapter/package.json` and `tsconfig.json`

- Add only actual dependencies/references required by the compatibility shim.
- If the shim re-exports both runtime and providers, add both package
  dependencies and project references.
- Do not add runtime/provider use to any other capability-adapter source.
- Keep `./broker` as the closed compatibility export with a P11 comment in the
  change rationale.

### 8.18 `packages/token-broker-providers/src/index.ts` and provider package config

- Replace any `CredentialExchangeAdapter` re-export with
  `BrokerCredentialProvider` and P3 provider grant/refresh types as needed.
- Import broker-private contracts from runtime, never workflow-core.
- Keep runtime as a dependency/reference.
- Retain workflow-core for provider-neutral `CredentialIntent`/identity types
  only.
- If moved legacy compatibility adapters are retained, export them as
  deprecated P11 compatibility symbols from provider-owned source and do not
  use them as P5 conformance implementations.

### 8.19 `packages/storage-postgres/package.json`

- Add `@ai-crew-suite/token-broker-runtime: "workspace:*"`.
- Retain workflow-core for the actual public identity/transaction/audit
  contracts.
- Do not add client/providers/cloud dependencies.

### 8.20 `packages/storage-postgres/tsconfig.json`

- Add `{ "path": "../token-broker-runtime" }`.
- Retain `{ "path": "../workflow-core" }`.

### 8.21 `packages/storage-postgres/src/broker.ts`

- Import `ConnectionBindingMetadata`, `ConnectionMetadata`,
  `ConnectionStatus`, `CredentialStore`, `EncryptedCredentialRecord`,
  `KeyProtectionProvider`, and `KeyContext` from
  `@ai-crew-suite/token-broker-runtime`.
- Keep `PrincipalRef`, `createTenantRef`, and unrelated public helpers from
  `workflow-core`.
- Preserve the exact SQL table ownership and ADR-022 broker subpath.
- Build the exact seven-field `KeyContext` during rewrap after loading
  tenant, principal kind/id, provider instance, connection, generation, and
  purpose.
- Keep refresh lease SQL and generation-fence SQL atomic; do not add
  application-side substitutes.
- Ensure status and CAS persistence methods do not log ciphertext, wrapped
  DEK, KEK identifiers, or principal PII.

### 8.22 `apps/token-broker/package.json`

- Remove `@ai-crew-suite/capability-adapter` if no remaining app source uses
  the package.
- Add `@ai-crew-suite/token-broker-runtime: "workspace:*"`.
- Add provider package only if P3 app composition imports an actual provider
  implementation. Do not add it merely for type availability.
- Retain Express, `pg`, storage, and workflow dependencies.

### 8.23 `apps/token-broker/tsconfig.json`

- Replace the capability-adapter reference with
  `../../packages/token-broker-runtime` when no capability code remains used.
- Keep storage and workflow references.
- Add providers only when the manifest/source actually uses it.

### 8.24 `apps/token-broker/src/main.ts`

- Import `TokenBrokerEngine`, broker-private types, and
  `createBrokerRuntime(...)` from
  `@ai-crew-suite/token-broker-runtime`.
- Remove runtime construction from
  `@ai-crew-suite/capability-adapter/broker`.
- Replace `exchangeAdapter: CredentialExchangeAdapter` with:
  - the concrete runtime option object returned from injected providers,
  registry, custody, clock, and key provider; or
  - an explicitly injected `BrokerRuntime` for isolated route tests.
- Keep Express JSON parsing, authentication, and HTTP route mapping in this
  file.
- Use the centralized runtime denial/error mapper for route responses.
- Ensure nonexistent, cross-tenant, cross-principal, and crypto-unavailable
  cases produce the same sanitized status/payload.
- Keep `startTokenBroker(...)` a server/listener wrapper, not a second runtime
  composition API.

### 8.25 `apps/token-broker/src/start.ts`

- Compose `ProviderInstanceRegistry` and `createBrokerRuntime(...)` before
  accepting traffic.
- Apply and validate `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` with default 30 and
  hard maximum 300.
- Supply an explicit clock implementation.
- Keep PostgreSQL privilege checks before listening.
- Replace the old throwing `CredentialExchangeAdapter` with an injected
  provider registry that is empty/fail-closed until P5 or with a real provider
  registration; in either case, no upstream call is permitted for an
  unresolved provider.
- Continue to use `PostgresCredentialStore` only through
  `@ai-crew-suite/storage-postgres/broker`.

### 8.26 `apps/token-broker/src/index.ts`

- Continue exporting the app-owned public helpers from `main.ts`.
- Do not re-export broker-private runtime contracts through the server app.

### 8.27 `packages/workflow-core/src/governance/broker-contracts.ts`

- Keep only the consumer-facing canonical types.
- Retain existing broker-private compatibility declarations with
  `@deprecated ... P3 moved to @ai-crew-suite/token-broker-runtime; remove in
  P11` where they must remain for P11 compatibility.
- Do not add runtime imports; do not create a cycle.
- Do not import or re-export `ProviderInstanceRegistry`,
  `BrokerCredentialProvider`, encrypted custody records, or key contexts into
  this package.

### 8.28 `eslint.config.mjs`

- Remove `capabilityAdapterLegacyP0Allowlist` and the
  `brokerPrivateWorkflowImports` path-based compatibility policy associated
  with the old three-file ownership.
- For general capability-adapter source, forbid runtime/provider app imports.
- Add one exact-file compatibility exception only for
  `packages/capability-adapter/src/broker/index.ts`, allowing it to
  re-export from the two public package roots and forbidding every other
  import of those roots elsewhere in capability-adapter.
- Preserve a clear `P11 removal owner` comment on that single-file exception.
- Keep the runtime rule strict: it may depend only on workflow-core and Node
  crypto; no client/provider/app/storage/Express/`pg`.
- Prevent runtime-local imports of cloud SDKs and test or deep subpaths.
- Keep `storage-postgres/src/broker.ts` allowed to import runtime types and
  keep the broker-storage consumer allowlist restricted to apps/token-broker.
- Avoid weakening the existing closed package-root checks.

### 8.29 `.dependency-cruiser.cjs`

- Delete `capability-adapter-broker-private-compatibility`.
- Update `capability-adapter-no-broker-private` to allow only the exact
  compatibility shim path to resolve runtime/provider public roots, while
  denying runtime/provider ownership from every other capability file.
- Keep `token-broker-runtime-dag` strict and verify it contains no client,
  providers, capability adapter, storage, app, Express, or PostgreSQL edge.
- Preserve `storage-postgres-broker-private-compatibility` only until the
  workflow imports are removed; update it to reject any new broker-private
  workflow import in P3.
- Ensure the P11 shim exception is explicit and cannot be generalized with
  a directory glob.

### 8.30 `scripts/check-token-broker-package-boundaries.mjs`

- Update `allowedInternalDependencies` to match the real P3 graph:
  - runtime -> workflow-core only;
  - providers -> runtime and workflow-core;
  - storage -> runtime and workflow-core;
  - capability -> client/workflow plus only the runtime/provider dependencies
    required by its exact broker compatibility shim; and
  - the app -> its actual storage/workflow/runtime/provider roots.
- Keep closed root exports, forbidden vendor-SDK checks for client/runtime,
  and transitive graph validation.
- If exact source-level package allowances cannot express the
  compatibility-shim exception, make the package manifest check validate the
  source exception through a dedicated narrow check rather than removing the
  boundary.

### 8.31 Root `tsconfig.json` and root `package.json`

- Root `tsconfig.json` already includes
  `./packages/token-broker-runtime`; do not duplicate it.
- Verify downstream references only where a real runtime dependency exists:
  capability compatibility shim, storage, providers, and broker app.
- Root `package.json` already includes runtime in `yarn depcruise` and Turbo
  picks up runtime `test:unit`/`typecheck`. Do not add redundant commands.
- If a changed app/package gains a true direct dependency, its workspace
  manifest and project reference must be updated together.

### 8.32 `packages/capability-adapter/src/__tests__/broker.test.ts`

- Move/replace engine tests with `packages/token-broker-runtime/src/__tests__/`
  tests.
- Keep only a small capability-adapter compatibility-export test if needed to
  prove the old subpath resolves the runtime exports.
- Remove test construction of `CredentialExchangeAdapter`.
- Do not use `any` or `as` in the replacement test.

## 9. Exact P3 test specification

All new and modified P3 test files must:

- use Vitest;
- live in a sibling `__tests__/` directory;
- contain zero `any`; and
- contain zero type assertions (`as`, including `as const`, `as never`, and
  double assertions).

Use typed fixtures with `satisfies`, user-defined type guards, classes
implementing ports, and explicit discriminant narrowing instead.

### 9.1 `packages/token-broker-runtime/src/__tests__/composition.test.ts`

Cover:

1. `createBrokerRuntime(options)` returns an engine implementing `TokenBroker`.
2. Injected store, key provider, registry, provider, audit sink, custody mode,
   and clock are the exact instances used.
3. Missing required ports reject synchronously with sanitized configuration
   errors.
4. Unknown provider instance and unknown provider type fail closed with no
   provider call.
5. The runtime composition module has no Express/`pg`/client/provider imports
   by both implementation and architecture checks.

### 9.2 `packages/token-broker-runtime/src/__tests__/provider-instance-registry.test.ts`

Cover:

1. Startup defaults `requestTimeoutMs = 10_000`,
   `totalOperationTimeoutMs = 20_000`, and
   `maxConcurrentUpstreamRequests = 16`.
2. Request timeout bounds reject 499 and 30,001 and accept 500 and 30,000.
3. Total timeout bounds reject 999 and 60,001, accept 1,000 and 60,000, and
   reject total less than request.
4. Duplicate provider-instance IDs fail.
5. Exact origin normalization accepts a canonical HTTPS origin once and
   rejects paths, query/hash, userinfo, mixed schemes, and noncanonical
   origin strings.
6. Unknown config keys, mixed public/broker fields, raw secret/KMS/Vault
   fields, malformed endpoints, invalid dialect, and `pkceMethod !== 'S256'`
   fail at startup.
7. Both broker and public values are deeply frozen, including nested scopes,
   account-discovery data, endpoint arrays, and sovereignty arrays.
8. Mutation of the source config after construction cannot change dispatch.
9. `publicCatalog()` contains exactly the ten P1 public keys and no secret,
   token endpoint, account-discovery, custody, KMS, Vault, timeout,
   concurrency, or sovereignty fields.

### 9.3 `packages/token-broker-runtime/src/__tests__/provider-dispatch-guards.test.ts`

Cover scope, origin, and sovereignty enforcement:

1. Exact pinned API origin succeeds; protocol, host, port, path-bearing
   origin, trailing-slash drift, and cross-origin destination fail before
   provider invocation.
2. Required scopes inside the ceiling succeed; one unknown scope, duplicate
   scope, empty scope, or missing ceiling member fails before provider
   invocation.
3. Returned granted scopes that omit a required scope produce access loss and
   no lease.
4. Issuer, cloud account, region/residency, provider destination, account
   destination, KMS endpoint, and secret-manager endpoint mismatches all fail
   before outbound dispatch.
5. A source config that is mutated after registry construction cannot alter
   frozen pins.
6. No provider call occurs on any mismatch.

### 9.4 `packages/token-broker-runtime/src/__tests__/upstream-semaphore.test.ts`

Cover:

1. Exactly `maxConcurrentUpstreamRequests` permits can be held for one
   instance.
2. The next permit fails immediately with the sanitized
   `UPSTREAM_CONCURRENCY_LIMITED` diagnostic/result and retry-after metadata.
3. No queue/promise waits are created for the rejected caller.
4. Releasing a permit makes the next acquisition available.
5. A saturated instance A does not consume instance B’s capacity.
6. A rejected request cannot call the provider.

### 9.5 `packages/token-broker-runtime/src/__tests__/operation-timeout.test.ts`

Use controlled `AbortController` instances and injected timers:

1. Per-request timeout aborts only the current sub-step.
2. A caller abort composes with request/operation signals.
3. The total deadline is created once for exchange, refresh, and revoke.
4. Subsequent sub-steps inherit the remaining total budget.
5. A sub-step cannot extend or restart the total operation budget.
6. `AbortSignal.any(...)` propagation is observable without real network I/O.

### 9.6 `packages/token-broker-runtime/src/__tests__/token-broker-engine.test.ts`

Preserve and expand the live capability-adapter engine invariants:

1. Bound synthetic grant succeeds and serializes to a redacted envelope.
2. Wrong run, tenant, principal, connection binding, standing, provider
   instance, origin, and required permission deny.
3. Account mismatch does not produce a grant.
4. Service/user fallback is never attempted.
5. Runtime `ConnectionMetadata` and all exact seven `KeyContext` fields drive
   encryption/audit.
6. Revocation status and audit behavior remain correct.

### 9.7 `packages/token-broker-runtime/src/__tests__/refresh-single-flight.test.ts`

Cover:

1. Two concurrent acquisitions of the same generation produce only one
   provider refresh.
2. The losing `held` result performs no secret read/decrypt/provider call/CAS
   and never releases the winner’s lease.
3. Lease release occurs in `finally`, including provider, decrypt, encryption,
   CAS, and audit failures.
4. A stale generation after lease acquisition produces
   `generation_conflict`/sanitized failure and no provider call.
5. Generation fence `conflict` stops before decrypt/refresh/CAS.
6. CAS success advances from `n` to `n + 1` exactly once.
7. CAS conflict never overwrites a newer record and emits only redacted audit
   evidence.
8. A winner’s audit precedes the granted/terminal result.

### 9.8 `packages/token-broker-runtime/src/__tests__/generation-fencing.test.ts`

Cover repeated `connector_generation_fences`:

1. same fence generation is idempotent;
2. larger generation succeeds;
3. stale/equal overwrite attempts fail according to store CAS semantics;
4. connection generation never skips/decreases; and
5. no generation value is accepted from `CredentialIntent`.

### 9.9 `packages/token-broker-runtime/src/__tests__/expiry-skew.test.ts`

Use an injected clock:

1. Default skew is 30 seconds.
2. 301 seconds rejects startup.
3. Negative and non-integer values reject startup.
4. A token within the configured effective window refreshes.
5. A token outside the window does not refresh.
6. A newly issued 1-second token uses a maximum 500 ms effective skew and is
   not immediately refreshed.
7. Two calls at the same injected instant are deterministic.

### 9.10 `packages/token-broker-runtime/src/__tests__/refresh-status-transition.test.ts`

For each upstream response:

| Upstream result | Persisted status | Public result |
| --- | --- | --- |
| `invalid_grant` | `reconnect_required` | `access_lost/refresh_rejected` |
| 401 | `reconnect_required` | `access_lost/refresh_rejected` |
| 403/missing scope | `insufficient_permission` | access loss with scope-related reason |
| grant revoked | terminal revoked state | `access_lost/grant_revoked` |
| consent expired | reconnect-required/terminal unavailable | `access_lost/consent_expired` |
| account mismatch | reconnect-required/terminal unavailable | `access_lost/provider_account_mismatch` |
| expired/no refresh | expired | `access_lost/expired_no_refresh` |
| scopes downgraded | insufficient permission | scope-related access loss |

For each row assert:

- the provider refresh result is classified once;
- status persistence happens;
- durable audit happens after status persistence;
- audit precedes the returned result;
- no encrypted payload is overwritten on failure; and
- raw upstream response text/secrets never appear in result or audit.

### 9.11 `packages/token-broker-runtime/src/__tests__/credential-encryption.test.ts`

Cover:

1. Two consecutive encryptions have distinct 32-byte plaintext DEKs and
   distinct 12-byte IVs.
2. Rotation, connect, and service-upsert code paths all call the same helper.
3. A 31- or 33-byte DEK is rejected.
4. A 11- or 13-byte IV is rejected at the helper boundary.
5. A caller cannot provide `plaintextDek`, `payloadIv`, `nonce`, or wrapped-key
   override through the production input type.
6. Plaintext buffers are zeroed on success and every failure.
7. Encrypted output/audit/error serialization contains no token, refresh
   token, DEK, or IV.

P3 may use a deterministic CSPRNG injection only in a package-private test
seam that cannot accept a production override. If cryptographic fakes are
used, type-level production APIs still omit randomness fields.

### 9.12 `packages/token-broker-runtime/src/__tests__/non-enumeration.test.ts`

Build one matrix over:

- missing ID;
- cross-tenant;
- cross-principal;
- mismatched standing;
- secret-record missing;
- DEK unwrap failure; and
- KEK unwrap failure.

For every case assert identical:

```ts
{ status: 'denied', reason: 'connection_unavailable' }
```

and no provider call. Separately assert the audit sink receives the
corresponding redacted granular diagnostic and no error object/raw secret.

### 9.13 `packages/token-broker-runtime/src/__tests__/redaction.test.ts`

Inject canary values for access token, refresh token, client secret,
authorization code, verifier, raw provider response, provider account PII,
DEK, wrapped DEK, and KEK ID. Exercise:

- provider success/failure;
- unwrap failure;
- CAS conflict;
- audit failure;
- abort/timeout; and
- status-transition failure.

Assert:

- public result has no canary;
- thrown errors have no canary;
- `JSON.stringify`, `toString()`, and `util.inspect.custom` output have no
  canary; and
- audit entries contain no canary and only the closed diagnostic reason.

### 9.14 Runtime type tests

Add `packages/token-broker-runtime/src/__tests__/runtime-contracts.type-test.ts`
with `@ts-expect-error` checks proving:

1. `KeyContext` requires all seven fields and rejects `tenantRef`,
   `principal`, and optional-key construction.
2. `PublicOAuth2ProviderInstanceConfig` rejects `tokenUrl`,
   `clientSecretRef`, `allowedApiOrigins`, `requestTimeoutMs`, KMS, or Vault
   fields.
3. A broker config is not accepted as a public config at the public builder
   boundary.
4. A public config is not accepted as `BrokerOAuth2ProviderInstanceConfig`.
5. `createBrokerRuntime(...)` rejects client/provider implementations passed
   as package-level concrete imports and rejects missing audit/key/provider/
   registry/clock fields.
6. `CredentialEncryptionInput` rejects `plaintextDek`, `payloadIv`, `nonce`,
   and `wrappedKey`.
7. `CredentialExchangeAdapter` is no longer part of runtime’s canonical
   source surface.
8. A raw token or provider grant cannot be passed directly to
   `fetchWithEnvelope(...)` or used as `CredentialLease`.
9. Caller-supplied `generation` is rejected on `CredentialIntent`.

The type-test file must compile under the runtime `tsconfig`. Every
`@ts-expect-error` must be immediately followed by the intended failing
expression.

### 9.15 Local key provider tests

Move
`packages/capability-adapter/src/broker/__tests__/local-node-crypto-key-provider.test.ts`
to
`packages/token-broker-runtime/src/key-protection/__tests__/local-node-crypto-key-provider.test.ts`.

Update fixtures to:

- exact seven-field `KeyContext`;
- no `as`/`any`;
- connection-bound AAD using tenant/principal kind/principal ID/provider
  instance/generation;
- failure on old alias-only contexts at compile time;
- redacted unwrap audit; and
- production opt-in and rewrap behavior.

### 9.16 Provider compatibility tests

If legacy GitHub/Atlassian code moves to providers, move
`oauth-adapters.test.ts` with it and:

- remove any `as`;
- update the adapter to implement `BrokerCredentialProvider` lifecycle;
- assert scope/endpoint/secret handling;
- keep those tests clearly named compatibility tests; and
- do not claim they satisfy P5 `OAuth2BrokerProvider` conformance.

### 9.17 `apps/token-broker/src/__tests__`

Update tests only as required for the new runtime import/composition:

- `main.test.ts`: route/runtime error matrix for missing, cross-tenant,
  cross-principal, unwrap failure, and audit failure; all yield identical
  sanitized HTTP status/payload for connection-unavailable cases.
- `start.test.ts`: verify `createBrokerRuntime(...)` is called with validated
  skew, frozen registry, provider map, store, key provider, custody, audit,
  and clock before listener startup.
- Assert 401/403 refresh status transitions and audit-before-response at route
  level without exposing internal causes.
- Refactor all P3-modified tests to zero `any` and zero `as`; the existing
  `as never` fixtures must be replaced with explicit typed stubs.

### 9.18 Architecture tests

Update `tests/architecture/token-broker/` only if the source/package graph
changes:

- keep negative runtime fixtures for client, providers, app, Express, `pg`,
  and now vendor cloud SDKs;
- add a positive valid fixture for runtime -> workflow-core;
- add a positive valid fixture for storage -> runtime;
- add a narrow valid fixture for the exact capability broker shim;
- keep a negative fixture for a non-shim capability-adapter runtime import;
- update `expected-failures.json` only to add/remove exact named fixtures; do
  not weaken the named-rule expectations.

## 10. Step-by-step implementation order

P3 implementation should use this order so each move has a compiling boundary.

1. **Add runtime contracts first.**
   - Create storage, key-protection, provider, callback custody, and config
     declarations in runtime.
   - Make them canonical, JSDoc-covered, and workflow-core-dependent only.
   - Add type tests and run runtime typecheck; expected failures due to the
     missing engine implementation are acceptable only until step 2.

2. **Implement registry and policy primitives.**
   - Add exact validation, deep freeze, public projection, origin/scope
     guards, sovereignty guards, timeout defaults/signals, and semaphore.
   - Run registry/dispatch unit tests in isolation.

3. **Move and adapt the local key provider.**
   - Move its implementation and tests to runtime.
   - Change all contexts to the exact seven fields.
   - Validate zero `any`/`as` in moved P3 tests.

4. **Move the engine.**
   - Copy/adapt the run/binding validation logic.
   - Replace `CredentialExchangeAdapter` with
     `BrokerCredentialProvider`.
   - Add skew, single-flight, fence/CAS, refresh encryption, terminal status,
     audit, and centralized denial behavior.

5. **Add `createBrokerRuntime(...)`.**
   - Keep the helper framework-neutral.
   - Add composition tests and verify import restrictions.

6. **Move legacy provider compatibility.**
   - Move the capability-owned OAuth adapter source only to
     `token-broker-providers` if the compatibility export is retained.
   - Update it to the provider lifecycle or remove it from the compatibility
     surface with an explicitly documented P11 compatibility decision.

7. **Reduce capability-adapter to a shim.**
   - Replace `src/broker/index.ts` with exact root re-exports.
   - Delete/move other broker production files and tests.
   - Add runtime/providers only to manifests/references that the shim truly
     requires.

8. **Migrate storage types.**
   - Add runtime dependency/reference.
   - Switch `broker.ts` private type imports and build the exact seven-field
     key context.
   - Run storage typecheck/unit tests.

9. **Migrate app composition.**
   - Switch app imports and references.
   - Replace old adapter construction with `createBrokerRuntime(...)`.
   - Keep Express and `pg` in app only.
   - Add route error-matrix tests and startup skew/clock/registry tests.

10. **Tighten boundaries.**
    - Remove P0 capability allowlists.
    - Add exact P11 shim exception only.
    - Update dependency-cruiser and manifest checker.
    - Update architecture fixtures/expected failures.

11. **Run focused package checks.**
    - Runtime, storage, capability, providers, and broker app
      typecheck/tests.
    - Fix only failures introduced by P3.

12. **Run repository gates.**
    - Run lint, dependency-cruiser, full P3 typecheck gates, and
      `git diff --check`.

## 11. Search, removal, and leak checks

Run these checks after implementation. Each command is expected to produce no
matches unless noted.

### 11.1 Removed production ownership from capability-adapter

```sh
rg -n "class TokenBrokerEngine|interface TokenBrokerEngineOptions|class LocalNodeCryptoKeyProvider|class GitHubCredentialExchangeAdapter|class AtlassianCredentialExchangeAdapter" \
  packages/capability-adapter/src
```

The compatibility directory may exist only for `broker/index.ts` plus tests.

### 11.2 Removed legacy production exchange seam

```sh
rg -n "CredentialExchangeAdapter|exchangeAdapter|\\.exchange\\(intent" \
  packages/token-broker-runtime packages/storage-postgres apps/token-broker \
  packages/capability-adapter/src/broker packages/token-broker-providers
```

Only deprecated compatibility declarations/re-exports, with the P11 note,
may remain. There must be no engine option or production call to the old
`exchange(...)` operation.

### 11.3 Runtime import isolation

```sh
rg -n "token-broker-client|token-broker-providers|capability-adapter|express|from ['\"]pg['\"]|@aws-sdk|@google-cloud|@azure/" \
  packages/token-broker-runtime/src packages/token-broker-runtime/package.json
```

Expected: no matches.

### 11.4 Broker-private workflow imports removed

```sh
rg -n "ConnectionBindingMetadata|ConnectionMetadata|ConnectionStatus|CredentialStore|EncryptedCredentialRecord|KeyContext|KeyProtectionProvider|WrappedKey" \
  packages/storage-postgres/src/broker.ts apps/token-broker/src \
  packages/token-broker-providers/src packages/capability-adapter/src
```

Review every match and confirm broker-private type imports resolve from
`@ai-crew-suite/token-broker-runtime`, never from workflow-core. Names may
still appear in runtime imports and runtime-owned compatibility declarations.

### 11.5 Capability compatibility allowlists removed

```sh
rg -n "capabilityAdapterLegacyP0Allowlist|capability-adapter-broker-private-compatibility|packages/capability-adapter/src/broker/\\*\\*" \
  eslint.config.mjs .dependency-cruiser.cjs
```

Expected: no P0 three-file ownership exception. A single exact
`src/broker/index.ts` P11 compatibility rule is allowed.

### 11.6 Expanded key-context aliases removed from runtime/storage

```sh
rg -n "tenantRef|principal:" \
  packages/token-broker-runtime/src \
  packages/storage-postgres/src/broker.ts
```

Review: runtime `KeyContext` construction must use `tenantId`,
`principalKind`, and `principalId`. Unrelated `TenantRef`/connection metadata
uses can remain, but the legacy key-context aliases cannot.

### 11.7 Runtime tests use zero `any` and zero assertions

```sh
if rg -n --glob "*test.ts" --glob "*type-test.ts" \
  "\\bany\\b|\\bas\\s+(const|never|unknown|[A-Za-z_<({[])|\\sas\\?" \
  packages/token-broker-runtime/src packages/capability-adapter/src/broker \
  apps/token-broker/src packages/token-broker-providers/src; then
  echo "P3 tests contain forbidden any/type assertions" >&2
  exit 1
fi
```

Refine the regex if a word in a legitimate test description is matched, but
do not narrow it in a way that misses `as` assertions.

### 11.8 Production secret output

```sh
rg -n "accessToken|refreshToken|clientSecret|authorizationCode|codeVerifier|wrappedDek|plaintextDek" \
  packages/token-broker-runtime/src apps/token-broker/src
```

Review every match. These names are permitted in broker-private ports and
crypto operations, but forbidden in public response JSON, generic
`console.*`, `Error.message`, and audit payload.

### 11.9 Manifest/deep-path graph

```sh
yarn depcruise
```

The root command must run dependency-cruiser and the manifest checker with the
same result. No manual bypass or excluded P3 file is permitted.

## 12. Exit acceptance matrix

P3 is complete only when all of the following are true:

1. `@ai-crew-suite/token-broker-runtime` owns all canonical broker-private
   contracts and `TokenBrokerEngine`.
2. `createBrokerRuntime(...)` exists and remains framework-neutral.
3. Runtime depends only on workflow-core among workspace packages and has no
   Express, PostgreSQL, client, provider, app, or vendor SDK edge.
4. Public and broker provider config remain exact, distinct, and non-convertible
   except through explicit public projection.
5. Startup freezes and validates origin, scope, sovereignty, timeout, and
   concurrency policy.
6. Every dispatch revalidates issuer/account/region/endpoint before outbound
   work.
7. A saturated provider instance fails fast without queueing and without
   consuming another instance’s capacity.
8. Refresh uses a winner-only lease, monotonic fence, and transactional
   generation CAS.
9. Every refresh/rotation encryption uses a fresh 32-byte DEK and fresh
   12-byte `payloadIv`.
10. Terminal refresh/access-loss outcomes persist and audit before returning.
11. Unknown, unauthorized, and crypto-unavailable connection cases expose the
    identical `connection_unavailable` result.
12. Only the audit sink receives granular redacted internal diagnostics.
13. Capability `/broker` is a P11-gated compatibility shim, not production
    ownership.
14. Storage and app consume runtime-owned broker-private types.
15. New/modified P3 tests contain zero `any` and zero type assertions.
16. No P0 capability legacy allowlist remains.

## 13. Exact exit verification commands

Run from the repository root after implementation. Use the repository Node
version from the project instructions before Yarn commands.

```sh
yarn workspace @ai-crew-suite/token-broker-runtime typecheck
yarn workspace @ai-crew-suite/token-broker-runtime test:unit

yarn workspace @ai-crew-suite/storage-postgres typecheck
yarn workspace @ai-crew-suite/storage-postgres test:unit

yarn workspace @ai-crew-suite/capability-adapter typecheck
yarn workspace @ai-crew-suite/capability-adapter test:unit

yarn workspace @ai-crew-suite/token-broker-providers typecheck
yarn workspace @ai-crew-suite/token-broker-providers test:unit

yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/token-broker test:unit

yarn typecheck --force
yarn test:unit
yarn lint --force
yarn depcruise
git diff --check
```

The required focused tests from §9 must pass; a broad green suite is not a
substitute for them.

## 14. Definition of done

P3 is done only when:

- every checklist item above has a corresponding implementation and test;
- the targeted runtime tests prove injected-clock skew, single-flight refresh,
  generation fence/CAS, CSPRNG uniqueness, terminal status transition,
  non-enumeration, sovereignty, timeouts, concurrency, and redaction;
- the route/runtime matrix proves secret-free, identical connection-unavailable
  responses;
- the compatibility shim is the only capability-adapter edge to runtime/
  providers;
- package manifests, TypeScript references, ESLint, dependency-cruiser, and
  the manifest checker all agree on the same DAG; and
- all commands in §13 succeed with `git diff --check` last.
