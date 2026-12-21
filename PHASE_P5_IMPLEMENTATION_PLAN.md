# Phase P5 Implementation Plan: Stateless OAuth2 Provider Package

## 1. Purpose

This document is the standalone implementation specification for
**`### Phase P5: Build the Stateless OAuth2 Provider Package`** in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P5 replaces the placeholder/legacy OAuth exchange path with one
stateless, protocol-generic `OAuth2BrokerProvider`. The implementation must
satisfy:

- `docs/adr/ADR-025-protocol-generic-provider-instance-registry-and-oauth2-dialects.md`;
- `REQ-430: Protocol-Generic Provider Instance and Scope Ceiling Enforcement`;
- `REQ-435: Upstream Refresh Failure Connection Status Transition`;
- the OAuth, redaction, endpoint, and package-boundary controls frozen by
  `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`; and
- the complete Phase P5 checklist in
  `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

This plan is an implementation specification only. The planning change does
not authorize TypeScript, package-manifest, lockfile, root-configuration, or
existing-documentation edits.

## 2. Scope and non-goals

### 2.1 In scope

1. Replace the legacy vendor adapter exports in
   `packages/token-broker-providers/src/` with one
   `OAuth2BrokerProvider implements BrokerCredentialProvider`.
2. Add six immutable, declarative OAuth2/OIDC dialect presets:
   `rfc6749-oidc`, `github-oauth2`, `google-oidc`,
   `microsoft-entra-oidc`, `slack-oauth2-v2`, and
   `atlassian-oauth2-3lo`.
3. Implement:
   - `exchangeCode(...)`;
   - `refreshCredential(...)`;
   - `revokeGrant(...)`;
   - configured service credentials through `resolveServiceCredential(...)`;
     and
   - `exchangeIntent(...)`.
4. Use only frozen, exact `BrokerOAuth2ProviderInstanceConfig` values resolved
   from `ProviderInstanceRegistry`. Public authorization metadata remains a
   different, non-interchangeable type.
5. Make provider-instance registry policy authoritative for:
   - exact endpoint pinning;
   - scope ceilings;
   - `requestTimeoutMs` / `totalOperationTimeoutMs`; and
   - one fail-fast per-`providerInstanceId` upstream concurrency semaphore.
6. Add a shared hardened outbound HTTP path for `tokenUrl`, `revocationUrl`,
   `jwksUrl`, and `accountDiscovery.url`, including DNS-pinned SSRF protection,
   `redirect: 'error'`, origin pinning, abort composition, and bounded streaming
   reads.
7. Add OIDC `id_token` signature and claim verification for the descriptors
   that use `id-token-claims`.
8. Add all P5 unit, conformance, type, startup, and architecture tests, with
   zero explicit `any` and zero TypeScript type assertions (`as`) in new or
   P5-modified test code.
9. Register the provider only at the `apps/token-broker` composition root and
   remove provider implementation reachability from `capability-adapter`,
   Backstage, and the execution worker.
10. Update the package DAG, ESLint, dependency-cruiser, manifest checker, and
    negative architecture fixtures needed to make the P5 boundary permanent.

### 2.2 Explicit non-goals

- Database access, `pg`, Express, credential custody, refresh-token storage,
  KMS calls, or envelope encryption in `token-broker-providers`.
- Any import or dependency on `@ai-crew-suite/token-broker-client` or
  `apps/token-broker`.
- Vendor SDK use. OAuth requests are zero-SDK HTTP and, for OIDC verification,
  platform-standard cryptography only.
- A `GitHubBrokerProvider`, `GoogleBrokerProvider`, or other vendor-specific
  provider class. All vendor behavior must be data in an `OAuth2Dialect`.
- Browser OAuth consent state, callback claiming, route ownership, or
  persistence; those are later P7 work.
- Public `clientSecret` or broker endpoint fields in
  `PublicOAuth2ProviderInstanceConfig`.
- Revocation persistence/status transitions beyond returning the provider's
  revocation disposition. Custody/store behavior belongs in later broker
  route/storage phases.
- A plaintext, guessed-endpoint, redirect-following, retrying, or
  success-shaped fallback.

## 3. Authoritative requirements and P5 conflict resolution

### 3.1 Six dialect identifiers are P5 normative

The Phase P5 text contains the older conceptual descriptors
`rfc6749-standard`, `json-basic-auth`, `rotating-refresh-discovery`, and
`nested-user-token`. For this requested P5 implementation, the authoritative
built-in IDs are:

```ts
type OAuth2DialectId =
  | 'rfc6749-oidc'
  | 'github-oauth2'
  | 'google-oidc'
  | 'microsoft-entra-oidc'
  | 'slack-oauth2-v2'
  | 'atlassian-oauth2-3lo';
```

The four older concepts become composition choices inside the six
declarative descriptors. They must not remain exported vendor/provider classes
or `providerType` values. All six presets are dispatched through:

```ts
readonly providerType = 'oauth2';
```

### 3.2 Response limits

The shared streaming reader's default `maxBytes` is `256 KiB`, and the absolute
maximum accepted configuration is `1 MiB`. P5 must preserve the older Phase
P5 endpoint-specific strictness by using:

- `64 KiB` for token and revocation response profiles;
- `256 KiB` for account discovery and JWKS; and
- `256 KiB` for any caller that does not explicitly select a profile.

No endpoint profile may raise its ceiling above `1 MiB`.

### 3.3 One semaphore and one total deadline

`ProviderInstanceRegistry` must become the owner of the per-instance
`UpstreamRequestSemaphore`. There must not be a separate runtime-owned
semaphore and provider-owned semaphore for the same instance.

The built-in OAuth2 provider must declare that it coordinates its upstream
operations itself, so `TokenBrokerEngine` passes the caller's operation signal
without first installing a request-level timeout. The OAuth2 provider then:

1. creates exactly one `ProviderOperationDeadline` per lifecycle method;
2. creates one fresh per-request signal for each token/discovery/JWKS/revocation
   call through `deadline.requestSignal()`;
3. composes caller, operation, and request abort sources; and
4. never restarts the operation timer after a sub-step.

Custom providers that do not opt into provider-owned coordination continue to
use `ProviderInstanceRegistry.runUpstream(...)` and an engine-created
`ProviderOperationDeadline` around their whole operation.

## 4. Live P0-P4 baseline P5 must consume

### 4.1 Provider package baseline

`packages/token-broker-providers/src/index.ts` currently exports:

- `GitHubCredentialExchangeAdapter`;
- `AtlassianCredentialExchangeAdapter`;
- `OAuthRevisionPinStore`;
- `ExchangedCredential`;
- `OAuthAdapterOptions`;
- `OAuthRevisionPin`;
- `PermissionsReverifier`; and
- selected runtime provider types.

`packages/token-broker-providers/src/legacy-oauth-adapters.ts` currently owns
vendor-specific classes. Those classes use raw `fetch`, hard-coded GitHub and
Atlassian endpoints, direct `response.json()`, direct client secrets, and
vendor-specific token/account logic. This is not P5 conformance code.

`packages/token-broker-providers/package.json` already:

- is named `@ai-crew-suite/token-broker-providers`;
- has a closed root-only export map;
- depends only on `@ai-crew-suite/token-broker-runtime` and
  `@ai-crew-suite/workflow-core`; and
- has `build`, `typecheck`, `lint`, and `test:unit` scripts.

P5 changes the source/exported API but should not need additional runtime
dependencies.

### 4.2 Runtime provider contract

`packages/token-broker-runtime/src/contracts/provider.ts` currently defines:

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

P5 must preserve these result unions. It must not force raw upstream response
data into `workflow-core` or add a public error shape outside the provider
package.

### 4.3 Frozen provider-instance contract

`packages/token-broker-runtime/src/provider-instance/config.ts` currently
defines:

```ts
interface BrokerOAuth2ProviderInstanceConfig {
  readonly configKind: 'broker-oauth2';
  readonly providerInstanceId: string;
  readonly displayName: string;
  readonly dialectId: string;
  readonly providerType: string;
  readonly clientId: string;
  readonly authorizationUrl: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly tokenUrl: string;
  readonly revocationUrl?: string;
  readonly jwksUrl?: string;
  readonly accountDiscovery?: BrokerAccountDiscoveryConfig;
  readonly clientSecretRef: string;
  readonly defaultScopes: readonly string[];
  readonly allowedScopes: readonly string[];
  readonly allowedApiOrigins: readonly string[];
  readonly pkceMethod: 'S256';
  readonly requestTimeoutMs?: number;
  readonly totalOperationTimeoutMs?: number;
  readonly maxConcurrentUpstreamRequests?: number;
}

type ResolvedProviderInstanceConfig =
  | (BrokerOAuth2ProviderInstanceConfig & ProviderInstanceTimeoutConfig & {
      readonly maxConcurrentUpstreamRequests: number;
    })
  | (BrokerCustomProviderInstanceConfig & ProviderInstanceTimeoutConfig & {
      readonly maxConcurrentUpstreamRequests: number;
    });
```

The live account-discovery shape is a flat
`{ endpoint, apiOrigin, accountIdPath }` object and does not encode an
operation mode.

`packages/token-broker-runtime/src/provider-instance/validation.ts` already:

- validates exact keys;
- rejects raw `clientSecret`;
- validates canonical allowed origins;
- enforces HTTPS except loopback;
- applies timeout defaults `10_000` and `20_000`;
- requires `totalOperationTimeoutMs >= requestTimeoutMs`;
- applies concurrency default `16`; and
- deep-freezes resolved configs.

P5 extends rather than replaces these rules.

### 4.4 Registry and dispatch baseline

`packages/token-broker-runtime/src/provider-instance/registry.ts` exports:

```ts
class ProviderInstanceRegistry {
  constructor(configs: readonly ProviderInstanceConfig[]);
  resolve(providerInstanceId: string): ResolvedProviderInstanceConfig | undefined;
  resolveRequired(providerInstanceId: string): ResolvedProviderInstanceConfig;
  publicCatalog(): readonly PublicOAuth2ProviderInstanceProjection[];
  validateProviderTypes(providers: BrokerCredentialProviderRegistry): void;
}
```

`ProviderOperationDeadline` already provides:

```ts
constructor(
  timeout: ProviderInstanceTimeoutConfig,
  callerSignal: AbortSignal,
  scheduler?: TimeoutScheduler,
);
operationSignal(): AbortSignal;
requestSignal(): {
  readonly signal: AbortSignal;
  readonly dispose: () => void;
};
dispose(): void;
```

`UpstreamRequestSemaphore` already provides the exact fail-fast behavior
needed by P5:

```ts
tryAcquire(
  providerInstanceId: string,
  maximum: number,
): UpstreamRequestPermit;
run<T>(
  providerInstanceId: string,
  maximum: number,
  operation: () => Promise<T>,
): Promise<T>;
```

P5 must move ownership of the semaphore instance from
`TokenBrokerEngine`'s private field into `ProviderInstanceRegistry`, retaining
`UpstreamConcurrencyLimitedError` with:

- `code: 'UPSTREAM_CONCURRENCY_LIMITED'`;
- `retryAfterSeconds: 1`; and
- secret-free `toJSON()`/inspection.

### 4.5 Runtime engine baseline

`packages/token-broker-runtime/src/token-broker-engine.ts` currently creates a
`ProviderOperationDeadline` and a single `requestSignal()` for service
credential exchange and refresh. It owns a private
`new UpstreamRequestSemaphore()` and wraps the provider operation in one
permit.

For a provider that performs token + JWKS/account discovery, this outer
request signal can expire before the provider has consumed the intended total
operation budget. P5 must switch the OAuth2 path to provider-owned operation
coordination while preserving runtime-coordinated behavior for other provider
implementations.

The refresh engine already validates the scope ceiling and maps:

- `access_lost` to `transitionAccessLoss(...)`;
- `insufficient_permission` to `scopes_downgraded`;
- `transient_failure` to `connectionUnavailable()`; and
- a refreshed `providerAccountId` mismatch to
  `provider_account_mismatch`.

P5 supplies the correctly classified closed refresh results; it does not
weaken these transitions.

### 4.6 Composition and compatibility baseline

`apps/token-broker/src/start.ts` currently constructs:

```ts
new ProviderInstanceRegistry([]);
new InMemoryBrokerCredentialProviderRegistry([]);
```

and logs:

```text
Token broker started without a credential exchange provider
```

This is the P5 placeholder to replace.

`apps/token-broker/package.json` and `apps/token-broker/tsconfig.json` do not
currently reference `@ai-crew-suite/token-broker-providers`.

`packages/capability-adapter/src/broker/index.ts` is the P11 compatibility
shim, but it currently re-exports `GitHubCredentialExchangeAdapter`,
`AtlassianCredentialExchangeAdapter`, and `OAuthRevisionPinStore` from the
provider package. That makes secret-bearing provider code reachable from a
capability package even though production capability code must never use it.
P5 removes these provider exports from the shim and removes the provider
manifest edge from `capability-adapter`.

### 4.7 Boundary baseline

The provider package, root TypeScript reference, root `depcruise` scan, and
ESLint boundary element already exist. The current controls do not enforce:

- no `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` imports in the provider
  package;
- no provider implementation dependency from `capability-adapter`;
- provider dependency from `apps/token-broker` in the manifest checker; or
- removal of secret-bearing legacy provider exports.

`apps/token-broker` is also missing from the provider allowlist in
`scripts/check-token-broker-package-boundaries.mjs`.

## 5. Frozen P5 target contracts

### 5.1 Resolved OAuth2 config identity

Add a named resolved OAuth2 type in
`packages/token-broker-runtime/src/provider-instance/config.ts`:

```ts
export type ResolvedBrokerOAuth2ProviderInstanceConfig =
  BrokerOAuth2ProviderInstanceConfig &
  ProviderInstanceTimeoutConfig & {
    readonly maxConcurrentUpstreamRequests: number;
  };

export type ResolvedProviderInstanceConfig =
  | ResolvedBrokerOAuth2ProviderInstanceConfig
  | (BrokerCustomProviderInstanceConfig & ProviderInstanceTimeoutConfig & {
      readonly maxConcurrentUpstreamRequests: number;
    });
```

Provider lifecycle inputs that carry a broker OAuth2 instance must be typed as
`ResolvedBrokerOAuth2ProviderInstanceConfig`, not the unresolved public or
broker input type:

- `AuthorizationCodeExchangeRequest.providerInstance`;
- OAuth2 branches of `RefreshCredentialRequest.providerInstance`;
- OAuth2 branches of `RevokeGrantRequest.providerInstance`;
- OAuth2 branches of `BrokerExchangeContext.providerInstance`;
- `OAuthCallbackCustodyInput.providerInstance`; and
- OAuth2 `ServiceCredentialRequest.providerInstance`.

Do not use a broad `Record<string, unknown>` replacement for these types.

### 5.2 Broker OAuth2 config additions

Extend `BrokerOAuth2ProviderInstanceConfig` with only the following P5 fields:

```ts
readonly dialectOverrides?: OAuth2DialectOverrideConfig;
readonly allowPrivateEndpoints?: boolean;
readonly serviceCredential?: {
  readonly grantType: 'client_credentials';
  readonly providerAccountId: string;
};
```

The service object is optional and is the only configuration that makes
`resolveServiceCredential(...)` valid for that instance. It must be exact-key
validated and deep-frozen.

The exact client-secret field remains:

```ts
readonly clientSecretRef: string;
```

Raw `clientSecret` must remain a compile-time and startup-validation error.

`OAuth2DialectOverrideConfig` is a broker-owned, JSON-serializable descriptor
of only protocol fields:

```ts
interface OAuth2DialectOverrideConfig {
  readonly tokenAuthMethod?: 'basic' | 'body';
  readonly revocationAuthMethod?: 'basic' | 'body' | 'none';
  readonly acceptJson?: boolean;
  readonly scopeDelimiter?: ' ' | ',';
  readonly refreshTokenRotation?: 'required' | 'optional';
  readonly tokenPaths?: {
    readonly accessToken: readonly string[];
    readonly refreshToken: readonly string[];
    readonly expiresIn: readonly string[];
    readonly scope: readonly string[];
    readonly idToken: readonly string[];
  };
}
```

The runtime owns validation of this bounded declarative shape; the provider
package owns effective merge semantics. Any unsafe, unknown, conflicting, or
empty path fails before outbound work.

`pkceMethod` remains exactly `'S256'`. P5 must reject:

- `plain`;
- `disabled`;
- a missing `pkceMethod`; and
- a dialect override that attempts to disable PKCE.

### 5.3 Account discovery

Replace the live flat account-discovery shape with the closed union:

```ts
type BrokerAccountDiscoveryConfig =
  | {
      readonly mode: 'none';
    }
  | {
      readonly mode: 'oidc-userinfo' | 'json-endpoint';
      readonly url: string;
      readonly accountIdPath: readonly string[];
    }
  | {
      readonly mode: 'id-token-claims';
      readonly accountIdPath: readonly string[];
      readonly idTokenPath: readonly string[];
    };
```

Rules:

1. `none` has exactly one key.
2. Every URL form has exactly `mode`, `url`, and `accountIdPath`.
3. `id-token-claims` has exactly `mode`, `accountIdPath`, and `idTokenPath`.
4. `accountIdPath` and `idTokenPath` are non-empty, bounded segment arrays.
5. Every discovery URL is independently validated by the hardened HTTP
   policy, including exact origin membership in `allowedApiOrigins`.
6. `jwksUrl` is required at dispatch time for every `id-token-claims` result.
7. A configuration that selects `id-token-claims` without `jwksUrl` fails
   startup before any token call.
8. No path extraction can select inherited/prototype properties, dangerous
   keys (`__proto__`, `prototype`, `constructor`), an unconstrained object
   graph, or a missing `string`/finite-number account identifier.
9. The extracted account ID must trim to a non-empty value with a bounded
   canonical representation. Missing, blank, whitespace-only, object, or
   array values are identification failures.

The provider package must not retain the old `apiOrigin` field. Exact origin is
derived from the URL and checked immediately before dispatch.

### 5.4 Provider-instance registry coordination

Add these methods to `ProviderInstanceRegistry`:

```ts
all(): readonly ResolvedProviderInstanceConfig[];
oauth2Instances(): readonly ResolvedBrokerOAuth2ProviderInstanceConfig[];
runUpstream<T>(
  providerInstanceId: string,
  operation: () => Promise<T>,
): Promise<T>;
```

`runUpstream(...)` must:

1. resolve the exact frozen instance;
2. acquire immediately using
   `maxConcurrentUpstreamRequests`;
3. invoke `operation` exactly once;
4. never queue;
5. release in `finally`; and
6. throw only `UpstreamConcurrencyLimitedError` on saturation.

The registry may own one private `UpstreamRequestSemaphore`; it must not create
a semaphore per request or permit registry consumers to mutate one.

### 5.5 Provider lifecycle coordination marker

Extend `BrokerCredentialProvider` with:

```ts
readonly managesUpstreamOperations?: true;
```

`OAuth2BrokerProvider` sets this exact marker. `TokenBrokerEngine` uses it to
select:

- provider-managed timeout + per-request semaphore ownership; or
- registry-managed operation-level permit + engine operation deadline.

Do not branch on the values `'github'`, `'atlassian'`, or another vendor.

### 5.6 Client-secret boundary

Export a provider-owned injected secret resolver:

```ts
export interface OAuth2ClientSecretRequest {
  readonly providerInstanceId: string;
  readonly clientSecretRef: string;
}

export interface OAuth2ClientSecretResolver {
  resolve(
    input: OAuth2ClientSecretRequest,
    signal: AbortSignal,
  ): Promise<string>;
}
```

`resolve(...)`:

- must run only after the frozen instance has been validated;
- must reject empty secrets;
- must never resolve an identifier supplied outside the registry;
- must never be serialized into `ProviderGrant`, errors, logs, or metrics; and
- may be implemented by the broker composition root without adding KMS or a
  cloud SDK dependency to the provider package.

P5's app implementation may resolve only from broker-local startup secret
material. It must not query a database or instantiate a KMS adapter from the
provider package.

### 5.7 Dialect model

Add the provider-owned declarations:

```ts
export type OAuth2DialectId =
  | 'rfc6749-oidc'
  | 'github-oauth2'
  | 'google-oidc'
  | 'microsoft-entra-oidc'
  | 'slack-oauth2-v2'
  | 'atlassian-oauth2-3lo';

export interface OAuth2Dialect {
  readonly id: OAuth2DialectId;
  readonly tokenAuthMethod: 'basic' | 'body';
  readonly revocationAuthMethod: 'basic' | 'body' | 'none';
  readonly acceptJson: boolean;
  readonly scopeDelimiter: ' ' | ',';
  readonly refreshTokenRotation: 'required' | 'optional';
  readonly tokenPaths: {
    readonly accessToken: readonly string[];
    readonly refreshToken: readonly string[];
    readonly expiresIn: readonly string[];
    readonly scope: readonly string[];
    readonly idToken: readonly string[];
  };
  readonly accountDiscoveryDefault?:
    | 'oidc-userinfo'
    | 'id-token-claims'
    | 'json-endpoint';
}

export const OAUTH2_DIALECTS:
  Readonly<Record<OAuth2DialectId, OAuth2Dialect>>;
```

Every descriptor, nested path array, and top-level descriptor record must be
frozen. Runtime override merge must return a new frozen descriptor; it must
not mutate the preset.

Required built-in semantic mapping:

| Dialect | Declarative behavior |
| --- | --- |
| `rfc6749-oidc` | form/token body auth, space scopes, standard top-level token fields, OIDC verification when configured for `id-token-claims` |
| `github-oauth2` | JSON `Accept`, basic client auth, comma scope parsing, configured JSON account endpoint |
| `google-oidc` | standard form encoding, OIDC `id_token` JWKS verification and `sub` extraction |
| `microsoft-entra-oidc` | standard form encoding, exact configured issuer, OIDC JWKS verification and `sub` extraction |
| `slack-oauth2-v2` | nested token paths for Slack's token payload shape and configured JSON discovery |
| `atlassian-oauth2-3lo` | mandatory refresh rotation and configured rotating-refresh account discovery |

The descriptors may declare protocol mechanics and extraction paths. They must
not contain access tokens, client secrets, operator-specific endpoint URLs, or
provider-instance IDs.

### 5.8 `OAuth2BrokerProvider`

The exact provider surface is:

```ts
export interface OAuth2BrokerProviderOptions {
  readonly providerInstances: ProviderInstanceRegistry;
  readonly clientSecrets: OAuth2ClientSecretResolver;
  readonly clock?: BrokerClock;
  readonly httpClient?: OAuth2HttpClient;
  readonly scheduler?: TimeoutScheduler;
}

export class OAuth2BrokerProvider implements BrokerCredentialProvider {
  readonly providerType = 'oauth2';
  readonly managesUpstreamOperations = true;

  constructor(options: OAuth2BrokerProviderOptions);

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

  resolveServiceCredential(
    input: ServiceCredentialRequest,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;

  exchangeIntent(
    input: CredentialIntent,
    context: BrokerExchangeContext,
    signal: AbortSignal,
  ): Promise<ProviderCredentialLease>;
}
```

Constructor validation must:

1. enumerate `providerInstances.oauth2Instances()`;
2. reject a dialect ID not present in `OAUTH2_DIALECTS`;
3. reject a provider type other than `'oauth2'`;
4. reject invalid effective overrides;
5. reject account-discovery/JWKS combinations before startup; and
6. reject missing `serviceCredential` support only when a service operation is
   actually requested, not merely because an OAuth user instance exists.

Every method must first resolve the exact frozen instance from its
`providerInstanceId`, verify it is the same resolved configuration, and reject
caller-copied/unfrozen endpoint or secret-bearing substitutes.

### 5.9 Outbound HTTP contract

Export no transport-specific implementation from the provider package's
public root. Tests that need injection may consume the exported minimal
`OAuth2HttpClient` abstraction, but all production calls use one shared
hardened implementation.

Target internal request shape:

```ts
export interface OAuth2HttpRequest {
  readonly providerInstance: ResolvedBrokerOAuth2ProviderInstanceConfig;
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly responseLimit:
    | 'token'
    | 'revocation'
    | 'account-discovery'
    | 'jwks';
  readonly deadline: ProviderOperationDeadline;
}

export interface OAuth2HttpResult {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface OAuth2HttpClient {
  request(input: OAuth2HttpRequest): Promise<OAuth2HttpResult>;
}
```

The public provider result must never contain this raw body type.

### 5.10 Exact outbound URL policy

Before DNS or I/O, every `tokenUrl`, `revocationUrl`, `jwksUrl`, and
`accountDiscovery.url` request must:

1. parse with `new URL(...)`;
2. reject username/password userinfo;
3. reject fragments;
4. require canonical origin equality with one exact member of
   `allowedApiOrigins`;
5. require the exact configured string rather than a caller replacement;
6. require HTTPS for all non-loopback targets;
7. reject loopback/private/link-local/multicast/metadata HTTP or HTTPS targets
   unless `allowPrivateEndpoints: true` is explicitly present; and
8. reject URL credential forms, encoded alternate hosts, and origin drift
   before constructing a request.

The private-address guard must include:

- IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`,
  `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`,
  `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, and
  `240.0.0.0/4`;
- metadata targets including AWS/GCP/Azure link-local families; and
- IPv6 loopback, unspecified, unique-local, link-local, multicast, and
  IPv4-mapped private IPv4 addresses.

For hostnames:

1. resolve all addresses for the pinned hostname;
2. validate every resolved address before opening a socket;
3. reject if one or more resolved addresses are disallowed;
4. bind the outbound socket's DNS `lookup` hook to that resolved set so a
   second DNS query cannot rebind the hostname; and
5. reject a DNS result that changes while the request is being opened.

For literal loopback/enterprise targets, the opt-in applies only to the
provider instance that sets `allowPrivateEndpoints: true`; exact
`allowedApiOrigins` checks still apply.

Every production transport must set `redirect: 'error'` or the equivalent
native-HTTP behavior that rejects the response as soon as a redirect status is
observed. It must never follow 301/302/303/307/308 and must never copy
`Authorization`, `client_secret`, authorization code, verifier, refresh
token, or access token to a new origin.

### 5.11 Bounded streaming response reader

Every response body from all four upstream URL categories must be consumed
through one internal reader:

```ts
readBoundedBody(
  body: ReadableStream<Uint8Array> | NodeJS.ReadableStream,
  limitBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array>;
```

Requirements:

- no `response.json()` or unbounded `response.text()` calls;
- cancel/destroy the source as soon as the next chunk would exceed the limit;
- combine multiple chunks without integer overflow;
- reject with one sanitized `upstream_response_too_large` diagnostic;
- cap token/revocation at 64 KiB by default;
- cap discovery/JWKS at 256 KiB by default;
- reject configured limits below 1 byte or above 1 MiB; and
- never attach the partial body to an error.

JSON parsing occurs only after the bounded read. A JSON parser failure maps to
a sanitized protocol error.

### 5.12 Authorization code exchange

`exchangeCode(...)` must:

1. validate the resolved registry config and the marker
   `configKind: 'broker-oauth2'`;
2. require `pkceMethod: 'S256'`;
3. require the input `redirectUri` to equal `config.redirectUri` exactly,
   including scheme, host, port, path, and trailing slash;
4. reject scope expansion using `assertRequiredScopeCeiling(...)`;
5. create one operation deadline;
6. resolve only `clientSecretRef` from the injected resolver;
7. POST to the exact `tokenUrl` with:
   - `grant_type=authorization_code`;
   - the bounded code;
   - `redirect_uri=config.redirectUri`;
   - `client_id`;
   - `code_verifier` only when supplied;
   - `client_secret` only by the dialect's `basic`/`body` rule; and
   - the dialect's scope delimiter;
8. parse and validate token fields through the dialect's bounded paths;
9. perform configured account discovery and OIDC verification in a later
   sub-step under the same operation deadline;
10. require the discovered provider account ID to match
    `expectedProviderAccountId` when one was supplied; and
11. return a valid `ProviderGrant`.

`Host`, `X-Forwarded-Host`, caller origin, or callback request metadata must
never participate in `redirect_uri` construction.

### 5.13 Refresh

`refreshCredential(...)` must:

1. create one operation deadline;
2. POST the exact `tokenUrl` with `grant_type=refresh_token`;
3. preserve the input refresh token only for a dialect whose
   `refreshTokenRotation` is `optional` and only when a response omits a new
   refresh token;
4. return `access_lost / refresh_rejected` for upstream `invalid_grant` or
   HTTP 401;
5. return `insufficient_permission` for HTTP 403 or a token response that
   omits required scopes, with only sanitized missing scope names;
6. return:

   ```ts
   {
     status: 'access_lost',
     cause: 'provider_account_mismatch',
   }
   ```

   if account discovery produces a different ID from the input
   `providerAccountId`; and
7. return `transient_failure` with bounded `retryAfterSeconds` for 429 or
   5xx.

The mandatory-rotation dialect `atlassian-oauth2-3lo` must fail closed if a
successful refresh response omits a refresh token; it must not reuse the old
single-use token.

### 5.14 Revocation

`revokeGrant(...)` must:

1. return `unsupported` only when the frozen config has no `revocationUrl`;
2. otherwise issue one bounded request to the exact revocation URL under the
   per-instance semaphore and one operation deadline;
3. use the dialect's `revocationAuthMethod`;
4. treat successful RFC 7009 responses as `revoked`;
5. treat an explicit already-revoked/unknown-token disposition as
   `already_revoked`; and
6. normalize 401/403/429/5xx to sanitized provider diagnostics without
   exposing a response body, access token, or client secret.

P5 does not add `ProviderGrantRefreshResult` fields to revocation.

### 5.15 Service credentials and `exchangeIntent`

`resolveServiceCredential(...)` is supported only when the resolved config has:

```ts
serviceCredential: {
  grantType: 'client_credentials',
  providerAccountId: string,
}
```

It must request the exact `requiredScopes`, require the configured account ID,
use the same hardened token HTTP path and account discovery policy, and return
only `ProviderCredentialLease`.

`exchangeIntent(...)` must be a narrow compatibility bridge:

- if `input.standing` is service and context/provider identity match exactly,
  call `resolveServiceCredential(...)`;
- otherwise throw a sanitized unsupported-operation provider error; and
- never use a user refresh token or authorization code from `CredentialIntent`.

### 5.16 OIDC and JWKS verification

For `id-token-claims`, the provider must:

1. bound the compact JWT and parse exactly three segments;
2. parse only a bounded, exact JSON header and claims object;
3. require a supported closed `alg` allowlist and non-empty `kid`;
4. fetch `jwksUrl` with the same origin, DNS, redirect, timeout, semaphore,
   and 256 KiB bounded response path;
5. select the exact matching `kid`;
6. reject duplicate matching `kid`, unsupported `kty`, malformed key
   coordinates, and ambiguous algorithms;
7. verify the signature before trusting any claim;
8. require:
   - `iss === config.issuer` exactly;
   - `aud === clientId` or an array containing exactly an allowed audience;
   - `exp` to be a finite integer in the future according to the injected
     clock;
   - a valid non-empty `sub`; and
   - all bounded OIDC claim structures declared by the path; and
9. extract the configured `accountIdPath`.

No unverified JWT claim may produce `providerAccountId`. The JWKS raw JSON must
never be included in a thrown error.

### 5.17 Sanitized upstream error normalization

Define a provider-private/public-sanitized error class:

```ts
class OAuth2ProviderError extends Error {
  readonly code:
    | 'provider_account_mismatch'
    | 'provider_identification_failed'
    | 'provider_configuration_error'
    | 'upstream_request_failed'
    | 'upstream_response_invalid'
    | 'upstream_response_too_large'
    | 'upstream_redirect_rejected'
    | 'upstream_timeout'
    | 'UPSTREAM_CONCURRENCY_LIMITED'
    | 'insufficient_permission';
  readonly retryAfterSeconds?: number;
  toJSON(): Readonly<Record<string, string | number>>;
}
```

`message`, `toJSON()`, `toString()`, and `util.inspect.custom` must contain only
the fixed code/retry metadata.

Closed refresh normalization:

| Upstream result | `ProviderGrantRefreshResult` |
| --- | --- |
| `invalid_grant` | `{ status: 'access_lost', cause: 'refresh_rejected' }` |
| HTTP 401 | `{ status: 'access_lost', cause: 'refresh_rejected' }` |
| HTTP 403 | `{ status: 'insufficient_permission', missingScopes: [...] }` |
| token granted but required scope absent/downgraded | `{ status: 'insufficient_permission', missingScopes: [...] }` |
| discovered account mismatch | `{ status: 'access_lost', cause: 'provider_account_mismatch' }` |
| HTTP 429 | `{ status: 'transient_failure', retryAfterSeconds }` |
| HTTP 5xx | `{ status: 'transient_failure', retryAfterSeconds? }` |
| abort/timeout/network/DNS/oversize/invalid JSON | `{ status: 'transient_failure' }` or a sanitized provider error, as appropriate to the existing runtime call site |

`retryAfterSeconds` must be an integer in `0..300`. Parse delta-seconds and
HTTP-date values with the injected clock; reject/ignore malformed or
unbounded values rather than echo them.

The provider must never throw or return values containing:

- raw upstream response bodies;
- access/refresh/ID tokens;
- `clientSecret`;
- `clientSecretRef` values;
- authorization codes;
- PKCE verifiers;
- raw JWKS material;
- full request/response objects; or
- `Authorization` headers.

## 6. File-by-file implementation specification

### 6.1 `packages/token-broker-runtime/src/provider-instance/config.ts`

1. Add:
   - `ResolvedBrokerOAuth2ProviderInstanceConfig`;
   - `OAuth2DialectOverrideConfig`;
   - the closed account-discovery union; and
   - `allowPrivateEndpoints` / `serviceCredential`.
2. Rename account discovery `endpoint` to `url`.
3. Preserve the public projection exact field set. Do not add account discovery,
   secret reference, endpoint, private-target opt-in, or service fields to it.
4. Add JSDoc to every new exported type and field where the semantic boundary
   is not obvious.

### 6.2 `packages/token-broker-runtime/src/provider-instance/validation.ts`

1. Add exact-key validation for:
   - dialect overrides;
   - nested `tokenPaths`;
   - every account-discovery variant;
   - `serviceCredential`; and
   - `allowPrivateEndpoints`.
2. Deep-freeze all new nested arrays/objects.
3. Validate:
   - path count and byte bounds;
   - dangerous path segments;
   - `id-token-claims` + `jwksUrl` compatibility;
   - `serviceCredential.grantType`;
   - trimmed provider account IDs; and
   - endpoint HTTPS/loopback policy.
4. Keep `dialectId` non-empty and opaque at runtime; do not import provider
   preset values into runtime.
5. Keep current default/range validation for request, operation, and
   concurrency values.

### 6.3 `packages/token-broker-runtime/src/provider-instance/registry.ts`

1. Own one private `UpstreamRequestSemaphore`.
2. Add `all()`, `oauth2Instances()`, and `runUpstream(...)`.
3. Return only immutable registry-owned objects.
4. Preserve `publicCatalog()` and `validateProviderTypes(...)`.
5. Keep duplicate-provider-instance rejection unchanged.

### 6.4 `packages/token-broker-runtime/src/provider-instance/dispatch-guards.ts`

1. Rename `accountDiscoveryEndpoint` to `accountDiscoveryUrl`.
2. Compare `accountDiscoveryUrl` to the exact URL in the frozen union.
3. Preserve exact destination origin and scope ceiling checks.
4. Add endpoint-origin pinning evidence only as a validation aid; the hardened
   provider HTTP client remains the mandatory dispatch guard.

### 6.5 `packages/token-broker-runtime/src/contracts/provider.ts`

1. Add the optional upstream-coordination marker.
2. Use the named resolved OAuth2 type for OAuth2 provider inputs.
3. Preserve all public method names, status strings, and result unions.
4. Add no raw upstream response, HTTP, secret, JWT, or OAuth descriptor types
   to runtime.

### 6.6 `packages/token-broker-runtime/src/token-broker-engine.ts`

1. Remove the engine's private `UpstreamRequestSemaphore`.
2. For a provider with `managesUpstreamOperations: true`:
   - pass the caller operation signal directly;
   - do not wrap the provider with an engine request timeout; and
   - do not acquire an engine-level permit.
3. For every other provider:
   - create one `ProviderOperationDeadline`;
   - call one request signal; and
   - use `providerInstances.runUpstream(...)`.
4. Preserve all REQ-435 refresh status transitions, persistence, CAS, and
   audit ordering.
5. Do not catch `OAuth2ProviderError` and stringify it. Existing audit paths
   use only fixed provider diagnostics.

### 6.7 `packages/token-broker-runtime/src/contracts/callback-custody.ts`

Change `OAuthCallbackCustodyInput.providerInstance` to the named resolved
OAuth2 type. Callback code that reaches a provider must obtain this value only
from `ProviderInstanceRegistry.resolveRequired(...)`.

### 6.8 `packages/token-broker-runtime/src/index.ts`

Export the added runtime types, including:

- `ResolvedBrokerOAuth2ProviderInstanceConfig`;
- the account-discovery union; and
- `OAuth2DialectOverrideConfig`.

Do not export `OAuth2BrokerProvider`, presets, HTTP types, or provider package
implementation details.

### 6.9 `packages/token-broker-runtime/src/__tests__/provider-instance-registry.test.ts`

Extend the existing registry suite to cover:

1. deep-freeze of dialect overrides, all discovery variants, and service config;
2. exact-key rejection for every nested object;
3. defaults and invalid bounds for timeout/concurrency;
4. `id-token-claims` without `jwksUrl`;
5. invalid discovery URLs and dangerous paths;
6. `allowPrivateEndpoints` false/default behavior;
7. registry `runUpstream(...)` saturation, release, and instance isolation; and
8. `oauth2Instances()` type/identity behavior.

### 6.10 `packages/token-broker-runtime/src/__tests__/provider-dispatch-guards.test.ts`

Update `accountDiscoveryUrl` cases and verify:

- exact URL match passes;
- origin-only/path-different URL fails;
- caller URL substitution fails; and
- required scopes remain an exact closed subset.

### 6.11 `packages/token-broker-runtime/src/__tests__/operation-timeout.test.ts`

Preserve the existing deterministic scheduler tests and add an explicit proof
that an OAuth2 provider-managed operation receives the operation signal while
runtime-coordinated custom providers still receive a single request signal.

### 6.12 `packages/token-broker-runtime/src/__tests__/runtime-contracts.type-test.ts`

Add `@ts-expect-error` cases proving:

- unresolved broker config cannot satisfy a resolved provider request;
- public config cannot satisfy a broker OAuth2 input;
- raw `clientSecret` is rejected;
- invalid service `grantType` is rejected;
- unsupported account discovery keys are rejected; and
- a provider not opting into coordination has no provider-private HTTP
  types.

### 6.13 `packages/token-broker-providers/src/oauth2/errors.ts`

Implement `OAuth2ProviderError` exactly around the fixed code union in
section 5.17.

Requirements:

- frozen safe diagnostic view;
- no stack formatting containing request material;
- no original `cause` export/serialization;
- sanitized `toJSON()`, `toString()`, and `util.inspect.custom`;
- bounded `retryAfterSeconds`; and
- no constructor parameter that accepts an upstream body/token.

### 6.14 `packages/token-broker-providers/src/oauth2/dialects.ts`

1. Define `OAuth2DialectId` and `OAuth2Dialect`.
2. Export all six frozen presets through `OAUTH2_DIALECTS`.
3. Implement immutable override merge for the exact runtime override fields.
4. Validate override compatibility, including:
   - S256 is not mutable;
   - path arrays are non-empty;
   - exactly one supported token auth mode exists;
   - `refreshTokenRotation` is closed; and
   - account-discovery mode is compatible with the resolved config.
5. Do not import or branch on app/provider instance vendor identifiers.
6. Do not contain endpoint URLs or client identifiers.

### 6.15 `packages/token-broker-providers/src/oauth2/path.ts`

Implement bounded own-property path extraction:

```ts
extractBoundedPath(
  root: Readonly<Record<string, unknown>>,
  path: readonly string[],
): unknown;
```

Requirements:

- own-property check only;
- no prototype traversal;
- reject dangerous segments;
- reject path depth/segment overrun;
- optionally permit decimal array-index segments only where the descriptor
  explicitly selects one; and
- return `undefined` only for a normal missing own property; callers translate
  it to a sanitized identification/protocol failure.

### 6.16 `packages/token-broker-providers/src/oauth2/bounded-reader.ts`

Implement one streaming `readBoundedBody(...)` helper. It must:

- incrementally read all chunks;
- abort/cancel before retaining a chunk that crosses the configured cap;
- dispose streams/timers in `finally`;
- reject `Content-Length` hints above the cap before reading; and
- never include partial bytes in an error.

Do not use a permissive `.text()`/`.json()` path anywhere in production OAuth
provider code.

### 6.17 `packages/token-broker-providers/src/oauth2/http-client.ts`

Implement `OAuth2HttpClient` and the hardened native HTTP transport.

Mandatory request flow:

1. resolve and validate the exact configured endpoint;
2. pin/validate DNS results;
3. acquire one registry permit for the exact provider instance;
4. create a fresh `deadline.requestSignal()`;
5. send with `redirect: 'error'` semantics;
6. reject any redirect status before reading the body;
7. stream through the bounded reader;
8. dispose the request signal; and
9. release the registry permit after body cancellation/completion.

Only static, validated request headers are sent. The transport must not log or
return raw body/header material.

### 6.18 `packages/token-broker-providers/src/oauth2/jwks.ts`

Implement bounded JWT/JWKS/OIDC verification as specified in section 5.16.

The module must:

- use platform-standard cryptography;
- verify signature before claim use;
- pin exact `kid` and closed algorithms;
- use injected clock for `exp`;
- reject token replay/ambiguity structures; and
- return only a validated claims record to `account-discovery.ts`.

No `jose`, vendor SDK, or cloud cryptographic package is added.

### 6.19 `packages/token-broker-providers/src/oauth2/account-discovery.ts`

Implement:

- `oidc-userinfo`;
- `id-token-claims`;
- `json-endpoint`; and
- `none`.

The module returns a trimmed bounded `providerAccountId`. It throws
`OAuth2ProviderError('provider_account_mismatch')` for a discovered mismatch
and `provider_identification_failed` for missing/blank/invalid extraction.

`oidc-userinfo` uses the access token as a one-use outbound bearer header. It
must not fall back to token claims if the configured endpoint fails.

### 6.20 `packages/token-broker-providers/src/oauth2/provider.ts`

Implement the exact `OAuth2BrokerProvider` surface from section 5.8.

Shared private operations must include:

- registry identity resolution;
- effective dialect validation;
- scope validation;
- redirect pin validation;
- client-secret resolution;
- safe form/body construction;
- grant conversion;
- expiration calculation with injected clock;
- required-scope verification;
- token/JWKS/discovery sequencing; and
- error normalization.

No method may mutate input arrays/objects or the frozen registry.

### 6.21 `packages/token-broker-providers/src/index.ts`

Remove the legacy vendor exports and export only:

- `OAuth2BrokerProvider`;
- `OAuth2BrokerProviderOptions`;
- `OAuth2ClientSecretRequest`;
- `OAuth2ClientSecretResolver`;
- `OAuth2HttpClient`, `OAuth2HttpRequest`, and `OAuth2HttpResult` if needed
  for deterministic conformance injection;
- `OAuth2Dialect`, `OAuth2DialectId`, and `OAUTH2_DIALECTS`;
- `OAuth2ProviderError`; and
- selected runtime contract re-exports only when needed for P5 composition
  compatibility.

Do not re-export `GitHubCredentialExchangeAdapter`,
`AtlassianCredentialExchangeAdapter`, or `OAuthRevisionPinStore`.

### 6.22 `packages/token-broker-providers/src/legacy-oauth-adapters.ts`

Delete the file after all tests and consumers are migrated. If an unrelated
consumer outside the listed directories still imports it, stop and resolve that
consumer before implementing this deletion; do not hide it through a
compatibility re-export.

### 6.23 `packages/token-broker-providers/src/__tests__/oauth2-provider.test.ts`

Add exact core lifecycle cases:

1. authorization code body and redirect pin;
2. basic versus body client authentication;
3. space versus comma scope encoding;
4. `code_verifier` forwarding;
5. refresh rotation and optional old-token preservation;
6. mandatory rotation failure when the new token is missing;
7. revocation and `unsupported`;
8. service client-credentials success and absence failure;
9. `exchangeIntent` service bridge and user rejection;
10. injected clock expiration;
11. granted-scope downgrade; and
12. `expectedProviderAccountId` mismatch before a grant is returned.

Use an injected fake `OAuth2HttpClient` and secret resolver. Every fixture must
use explicit types and `satisfies`; no `any` or assertions.

### 6.24 `packages/token-broker-providers/src/__tests__/oauth2-dialects.test.ts`

Run a data-driven conformance suite over all six presets. Every preset must
prove:

- immutable top-level descriptor;
- immutable nested token paths;
- `pkceMethod: 'S256'` behavior at authorization/config boundaries;
- exact redirect parity;
- correct request encoding/auth mode;
- scope extraction/serialization;
- supported refresh behavior;
- discovery mode;
- no token secret in thrown/returned diagnostics; and
- no vendor class or `providerType` other than `'oauth2'`.

### 6.25 `packages/token-broker-providers/src/__tests__/oidc-id-token.test.ts`

Cover:

1. valid `rfc6749-oidc`, `google-oidc`, and `microsoft-entra-oidc` JWT/JWKS
   validation;
2. wrong `iss`;
3. wrong/missing audience;
4. expired `exp`;
5. wrong signature;
6. missing/unknown/duplicate `kid`;
7. unsupported `alg`;
8. malformed `aud`, `sub`, or claims;
9. JWKS origin/redirect/SSRF/oversize rejection; and
10. no raw JWT/JWKS bytes in errors.

### 6.26 `packages/token-broker-providers/src/__tests__/account-discovery.test.ts`

Cover every mode:

- `oidc-userinfo`;
- `id-token-claims`;
- `json-endpoint`; and
- `none`.

Negative cases:

- missing, blank, whitespace-only, object, and array account IDs;
- path traversal through prototype/dangerous keys;
- deep/oversized paths;
- discovery URL origin drift;
- account mismatch returning `provider_account_mismatch`; and
- no fallback to another identity source.

### 6.27 `packages/token-broker-providers/src/__tests__/outbound-security.test.ts`

For every upstream category (`tokenUrl`, `revocationUrl`, `jwksUrl`, and
`accountDiscovery.url`) prove:

1. HTTP is rejected except explicitly allowed loopback/private test config;
2. userinfo is rejected;
3. exact allowed-origin mismatch is rejected before dispatch;
4. redirects 301/302/303/307/308 are rejected;
5. DNS rebinding to `169.254.169.254` is rejected;
6. DNS rebinding to `127.0.0.1` is rejected;
7. one forbidden address among multiple resolved addresses rejects the whole
   target;
8. IPv4-mapped IPv6 private values are rejected;
9. `allowPrivateEndpoints: true` permits only the exact configured private
   target; and
10. no secret-bearing request header/body is forwarded on a redirect.

### 6.28 `packages/token-broker-providers/src/__tests__/bounded-response.test.ts`

Add a streaming fake that fails if an implementation reads the stream
eagerly. Test:

- token body over 64 KiB is cancelled and rejected;
- revocation body over 64 KiB is cancelled and rejected;
- discovery body over 256 KiB is cancelled and rejected;
- JWKS body over 256 KiB is cancelled and rejected;
- 1 MiB is the hard maximum;
- malformed JSON is sanitized; and
- partial bytes canary values do not appear in thrown values.

### 6.29 `packages/token-broker-providers/src/__tests__/operation-deadline.test.ts`

Use the runtime `TimeoutScheduler` seam to prove:

1. token call has at most `requestTimeoutMs`;
2. account/JWKS call receives a fresh request timer;
3. a later sub-step receives only the remaining operation budget;
4. a first 700 ms step followed by a 700 ms step cannot extend a 1000 ms
   operation;
5. exchange, refresh, service exchange, and revocation each create one
   operation timer;
6. caller abort reaches all composed signals; and
7. all per-step and operation timers are disposed.

### 6.30 `packages/token-broker-providers/src/__tests__/upstream-concurrency.test.ts`

Use a real `ProviderInstanceRegistry` and blocked fake HTTP calls to prove:

1. saturation fails immediately with
   `UPSTREAM_CONCURRENCY_LIMITED` / retry `1`;
2. permits release after error, abort, and oversized body;
3. token then discovery consumes/releases permits separately;
4. provider instances have isolated capacity;
5. no request starts while the matching instance is saturated; and
6. errors serialize only fixed retry metadata.

### 6.31 `packages/token-broker-providers/src/__tests__/error-normalization.test.ts`

Use canary raw-body/token/secret/code/verifier strings and assert exact
sanitized outputs for:

- `invalid_grant`;
- HTTP 400;
- HTTP 401;
- HTTP 403;
- HTTP 429 with delta-seconds and HTTP-date;
- HTTP 500/502/503;
- malformed JSON;
- network and DNS failure;
- redirect;
- timeout/abort;
- oversized body; and
- account mismatch.

Assert `message`, `toJSON()`, `String(error)`, and `inspect(error, {
customInspect: true })` do not contain any canary value.

### 6.32 `packages/token-broker-providers/src/__tests__/provider-contracts.type-test.ts`

Add `@ts-expect-error` assertions for:

1. `OAuth2BrokerProvider` accepts only a `ProviderInstanceRegistry`;
2. a raw `clientSecret` option is rejected;
3. `clientSecretRef` is required in broker config;
4. `PublicOAuth2ProviderInstanceConfig` cannot satisfy provider lifecycle
   inputs;
5. invalid dialect IDs are rejected in `OAuth2DialectId`;
6. unknown dialect object keys are rejected;
7. an unsupported `tokenPaths` field is rejected;
8. `ProviderGrantRefreshResult` remains the closed runtime union;
9. `OAuth2BrokerProvider` implements `BrokerCredentialProvider`; and
10. no vendor-specific provider class or `providerType` union is exported.

Use `satisfies` for valid fixtures. Do not erase errors through a cast.

### 6.33 `packages/token-broker-providers/src/__tests__/oauth-adapters.test.ts`

Delete this legacy adapter suite after the new tests above are active. It must
not be converted into a passing compatibility alias suite.

### 6.34 `packages/token-broker-client/src/__tests__/oauth2-authorization-builder.test.ts`

Extend the existing authorization URL test to a table of all six dialect IDs.
For each, prove:

- `code_challenge_method=S256`;
- no `plain` mode;
- exact configured redirect URI;
- no endpoint derivation from Host/forwarded Host; and
- exact allowed scope behavior.

This is a cross-boundary verification of the already-frozen public config,
not a client-side import of provider implementation code.

### 6.35 `packages/token-broker-providers/package.json`

Expected final state:

- closed root export only;
- dependencies exactly runtime + workflow-core;
- no `@ai-crew-suite/token-broker-client`;
- no `pg`;
- no Express;
- no cloud vendor SDK; and
- no external OAuth/JWT package required.

No source subpath export may be added.

### 6.36 `apps/token-broker/src/provider-startup-config.ts`

Add the broker-only composition parser. Its exact exported helper shape is:

```ts
export interface TokenBrokerProviderStartupConfig {
  readonly providerInstances: readonly ProviderInstanceConfig[];
  readonly clientSecretResolver: OAuth2ClientSecretResolver;
}

export function parseTokenBrokerProviderStartupConfig(
  environment: Readonly<Record<string, string | undefined>>,
): TokenBrokerProviderStartupConfig;
```

P5 implementation inputs:

- `TOKEN_BROKER_PROVIDER_INSTANCES_JSON`: exact broker config array;
- `TOKEN_BROKER_OAUTH2_CLIENT_SECRETS_JSON`: exact secret-ref-to-secret map.

Rules:

1. both values are broker-local and never copied to `app-config.yaml`;
2. fail before database connection on missing/invalid/non-array config;
3. reject duplicate/unknown fields through `ProviderInstanceRegistry`;
4. require a matching secret for every OAuth2 `clientSecretRef`;
5. reject unused secret-map keys so typos cannot be ignored;
6. return a resolver that copies no additional objects into public state; and
7. never stringify or log the input, resolved secrets, or the ref map.

No raw secret is placed in `ProviderInstanceConfig`.

### 6.37 `apps/token-broker/src/start.ts`

1. Parse provider startup config before opening the database pool.
2. Construct `ProviderInstanceRegistry(providerInstances)`.
3. Construct one `OAuth2BrokerProvider` with the exact registry and resolver.
4. Construct:

   ```ts
   new InMemoryBrokerCredentialProviderRegistry([oauth2Provider])
   ```

5. Remove the empty provider registry and the
   "started without a credential exchange provider" log.
6. Call `createBrokerRuntime(...)` with the real registry/provider pair.
7. Keep KMS/custody composition unchanged.
8. Do not make provider implementation modules available to `main.ts` callers
   or route configuration.

The broker app may import the provider package only from this composition
root (or a startup helper imported by it), never from route internals.

### 6.38 `apps/token-broker/src/__tests__/start.test.ts`

Update startup fixtures to supply valid broker config and secret-map values.
Add:

1. provider registration assertion;
2. no empty-registry composition;
3. fail-before-database for malformed config;
4. fail for missing secret ref;
5. fail for unknown dialect;
6. fail for unknown key/raw `clientSecret`;
7. startup success with all six preset IDs (one table);
8. exact redirect URL retained; and
9. no secret or provider config value in thrown/logged output.

Do not assert a hard-coded secret in a diagnostic.

### 6.39 `apps/token-broker/package.json`

Add:

```json
"@ai-crew-suite/token-broker-providers": "workspace:*"
```

Keep the provider package out of all non-composition-root application and
package manifests.

### 6.40 `apps/token-broker/tsconfig.json`

Add project reference:

```json
{ "path": "../../packages/token-broker-providers" }
```

This preserves deterministic
`workflow-core -> runtime -> providers -> broker app` build ordering.

### 6.41 `packages/capability-adapter/src/broker/index.ts`

Remove all exports from `@ai-crew-suite/token-broker-providers`. Keep only the
explicit P11 compatibility runtime exports required by the existing shim.

Do not replace provider classes with aliases, placeholder methods, or a new
local adapter.

### 6.42 `packages/capability-adapter/src/__tests__/broker.test.ts`

Remove the `GitHubCredentialExchangeAdapter` expectation. Add a negative test
that reads the shim/package boundary and confirms the capability adapter does
not export or import `OAuth2BrokerProvider` or the legacy vendor adapters.

### 6.43 `packages/capability-adapter/package.json`

Remove:

```json
"@ai-crew-suite/token-broker-providers": "workspace:*"
```

Keep the client/workflow-core production dependency surface.

### 6.44 `packages/capability-adapter/tsconfig.json`

Remove its `token-broker-providers` project reference if present, while
retaining only actual required references. Inspect the live file during
implementation and do not remove runtime/client/workflow references that
remain necessary.

### 6.45 `tsconfig.json`

The provider reference already exists. Verify it remains present and ordered
after runtime and before broker consumers. Do not add a new project or
duplicate reference.

### 6.46 `eslint.config.mjs`

1. Keep the `token-broker-providers` boundary element.
2. Strengthen `tokenBrokerProvidersRules` to forbid:
   - token-broker-client;
   - `apps/token-broker`;
   - capability-adapter;
   - Express;
   - `pg`;
   - all KMS adapter packages;
   - `@aws-sdk/*`, `@google-cloud/*`, and `@azure/*`; and
   - OAuth/JWT SDKs unless an explicitly reviewed future amendment changes
     the zero-SDK decision.
3. Add a provider-only rule that makes `no-explicit-any` an error and forbids
   type assertions in all new/P5 provider test files. If the repository
   ESLint parser cannot enforce assertion style precisely, add an explicit
   AST/source test in the provider conformance suite.
4. Remove `token-broker-providers` from the capability broker shim's allowed
   boundary types.
5. Add app/provider edges only for `broker-root`.

### 6.47 `.dependency-cruiser.cjs`

1. Keep the provider DAG `runtime + workflow-core` only.
2. Extend `token-broker-providers-dag` to reject:
   - Express/`pg`;
   - cloud vendor SDKs;
   - KMS packages;
   - client package;
   - capability-adapter;
   - broker app; and
   - database/storage packages.
3. Add a rule that rejects provider imports from
   `packages/capability-adapter/src`, even its P11 shim.
4. Preserve `apps/token-broker -> token-broker-providers` as the only
   production composition edge.
5. Keep provider source/deep paths unresolvable except the closed root export.

### 6.48 `scripts/check-token-broker-package-boundaries.mjs`

1. Add `@ai-crew-suite/token-broker-providers` to the allowed internal
   dependencies for `@ai-crew-suite/token-broker`.
2. Remove it from `@ai-crew-suite/capability-adapter`'s allowed internal
   dependencies.
3. Extend provider manifest validation to reject:
   - client;
   - app;
   - KMS adapters;
   - `pg`, Express;
   - storage;
   - cloud SDKs; and
   - external OAuth/JWT provider SDKs prohibited by the zero-SDK decision.
4. Update `checkCapabilityShimBoundary(...)` to fail if the shim contains or
   references `token-broker-providers`.
5. Preserve exact root-only export validation.

### 6.49 `tests/architecture/token-broker/`

#### Positive fixtures

Update `valid/providers-imports-runtime-and-workflow.ts` to import:

- `OAuth2BrokerProvider` or its public type;
- `BrokerCredentialProvider` from runtime; and
- only consumer-facing workflow-core types.

Add:

- `valid/token-broker-app-imports-providers.ts`, proving the broker app's
  root provider import is permitted.

#### Negative fixtures

Add and list in `expected-failures.json`:

- `forbidden-imports/providers-imports-pg.ts`;
- `forbidden-imports/providers-imports-express.ts`;
- `forbidden-imports/providers-imports-vendor-sdk.ts`;
- `forbidden-imports/providers-imports-kms-adapters.ts`;
- `forbidden-imports/providers-imports-storage.ts`;
- `forbidden-imports/capability-imports-oauth2-provider.ts`; and
- the corresponding exact forbidden-manifest fixtures needed to prove the
  package checker catches provider DB/framework/client/vendor dependencies.

Every source fixture must be registered with the exact ESLint and
dependency-cruiser rule names. Every negative fixture must fail; none may be
ignored or skipped.

### 6.50 `tests/architecture/token-broker/README.md`

Update the P5 boundary inventory to state that:

- capability-adapter cannot reach provider implementation code, including the
  shim;
- apps/token-broker is the only provider composition root; and
- all provider package negative fixtures are exact expected failures.

### 6.51 `packages/token-broker-client/src/__tests__/boundary-fixtures.test.ts`

No production client import change is expected. Update only if the test's
expected architecture fixture counts or manifest list is hard-coded:

- the complete negative fixture inventory must equal
  `expected-failures.json`;
- positive provider/app composition fixtures must lint and depcruise cleanly;
  and
- tests must not suppress the new provider negative fixtures.

### 6.52 `packages/token-broker-client/src/__tests__/package-boundaries.test.ts`

Update only exact manifest expectations:

- the app manifest includes provider;
- capability-adapter no longer includes provider; and
- the provider remains root-only with exactly runtime/workflow-core
  dependencies.

### 6.53 `package.json`

The provider scan is already present in `depcruise`, and root `typecheck`,
`test:unit`, and `lint` already cover workspace packages. P5 must therefore:

- retain the provider in the depcruise scan;
- retain the final
  `&& node scripts/check-token-broker-package-boundaries.mjs`; and
- make no unrelated script or dependency change.

If no additional root test script is needed, `package.json` must remain
unchanged in the P5 implementation diff.

## 7. Detailed implementation sequence

Execute P5 in the following order. Do not interleave later OAuth route/storage
work.

### Step 1: Freeze target runtime shapes

1. Add resolved OAuth2, account-discovery, override, private-target, and
   service types.
2. Extend exact-key validation and deep freeze behavior.
3. Add registry-owned semaphore methods and exports.
4. Update runtime engine coordination and contract marker.
5. Run focused runtime typecheck/tests before writing provider HTTP logic.

### Step 2: Establish provider package transport primitives

1. Add `errors.ts`, `path.ts`, and `bounded-reader.ts`.
2. Add `http-client.ts` with registry semaphore and DNS/URL policy.
3. Add `operation-deadline.test.ts`, `outbound-security.test.ts`, and
   `bounded-response.test.ts`.
4. Do not proceed until every transport call rejects redirect/private/rebound
   endpoints and cancels over-limit streams.

### Step 3: Add declarative dialects and OAuth shapes

1. Add six frozen presets.
2. Add exact override merge.
3. Add request/form/basic/body/scope/token-path behavior.
4. Add all-six-preset conformance tests.

### Step 4: Add account discovery and OIDC

1. Add bounded extraction.
2. Add four account-discovery modes.
3. Add JWKS and OIDC verification.
4. Add mismatch, issuer, audience, expiry, signature, and negative extraction
   tests.

### Step 5: Implement provider lifecycle methods

1. Implement one `OAuth2BrokerProvider`.
2. Implement code exchange, refresh, revocation, service credentials, and
   intent bridge.
3. Add closed error normalization and retry handling.
4. Verify raw-body/token/code/verifier/client-secret redaction.

### Step 6: Migrate package exports and remove legacy adapters

1. Rewrite provider `index.ts`.
2. Delete `legacy-oauth-adapters.ts` and its old test.
3. Search for all legacy class and provider-specific class references.
4. Remove `token-broker-providers` from capability-adapter manifest/shim/test.
5. Run provider and capability focused tests.

### Step 7: Wire app startup

1. Add broker-only provider startup config parser and resolver.
2. Add provider dependency and TypeScript reference.
3. Replace empty instance/provider registries in `start.ts`.
4. Update startup tests.
5. Verify startup fails before DB I/O for invalid provider material.

### Step 8: Tighten architecture controls

1. Update ESLint, dependency-cruiser, and manifest-checker policy.
2. Add all positive/negative fixtures and exact expected failures.
3. Run architecture fixtures without exclusions/expected-success fallbacks.

### Step 9: Final P5 search/removal pass

Run the searches in section 8. Resolve every production match rather than
adding ignore comments, xfails, or broad exceptions.

### Step 10: Run all exit gates

Run focused checks first, then the exact repository gates in section 9.

## 8. Mandatory search-and-removal checks

Run from repository root after implementation. Manual inspection is required
where a command finds expected test canaries.

### 8.1 Legacy vendor classes and imports

```sh
rg -n \
  'GitHubCredentialExchangeAdapter|AtlassianCredentialExchangeAdapter|OAuthRevisionPinStore|legacy-oauth-adapters' \
  packages/token-broker-providers packages/capability-adapter apps/token-broker tests/architecture/token-broker
```

Expected: no production source/reference; documentation comments may be
removed, not retained as compatibility aliases.

```sh
rg -n '@ai-crew-suite/token-broker-providers' \
  packages/capability-adapter \
  apps/execution-worker \
  plugins \
  packages/token-broker-client
```

Expected: zero matches outside intentional negative architecture fixtures.

### 8.2 Forbidden provider dependencies

```sh
rg -n \
  "from ['\"](?:pg|express|@ai-crew-suite/token-broker-client|@ai-crew-suite/token-broker-kms-|@aws-sdk/|@google-cloud/|@azure/)" \
  packages/token-broker-providers/src
```

Expected: zero.

```sh
rg -n \
  '\"(?:pg|express|@ai-crew-suite/token-broker-client|@ai-crew-suite/token-broker-kms-aws|@ai-crew-suite/token-broker-kms-gcp|@ai-crew-suite/token-broker-kms-azure)\"' \
  packages/token-broker-providers/package.json
```

Expected: zero.

### 8.3 Hard-coded vendor behavior

```sh
rg -n \
  "providerType\\s*=.*(?:github|google|microsoft|slack|atlassian)|switch\\s*\\(.*dialect|case ['\"](?:github|google|microsoft|slack|atlassian)" \
  packages/token-broker-providers/src
```

Expected: zero outside declarative fixture data and immutable preset
definitions.

### 8.4 Unsafe HTTP/response use

```sh
rg -n \
  "redirect\\s*:\\s*['\"]follow['\"]|\\.json\\(\\)|\\.text\\(\\)|fetch\\(" \
  packages/token-broker-providers/src \
  --glob '!**/__tests__/**'
```

Expected:

- no `redirect: 'follow'`;
- no response `.json()`/`.text()` reads; and
- no ad hoc `fetch` outside the single hardened transport (a native HTTP
  implementation may replace `fetch` entirely).

### 8.5 Secret and raw-body leakage

```sh
rg -n \
  'responseBody|rawBody|authorizationCode|codeVerifier|clientSecret|accessToken|refreshToken' \
  packages/token-broker-providers/src/oauth2 \
  --glob '!**/__tests__/**'
```

Inspect every match. Expected occurrences are request construction and
in-memory temporary locals only; none may appear in error fields, `toJSON()`,
logs, metrics, or returned provider errors.

### 8.6 Type-assertion and `any` ban

```sh
rg -n '\\bany\\b|\\sas\\s' \
  packages/token-broker-providers/src/__tests__ \
  packages/token-broker-runtime/src/__tests__ \
  apps/token-broker/src/__tests__/start.test.ts
```

Expected: zero TypeScript type assertions and zero explicit `any`. English
prose in comments must be rewritten if it creates an ambiguous source match.
The scoped ESLint/test assertion remains authoritative.

### 8.7 Redirect URI pinning

```sh
rg -n 'redirectUri|redirect_uri|X-Forwarded-Host|headers\\[.host' \
  packages/token-broker-providers/src \
  apps/token-broker/src
```

Inspect every match. `redirect_uri` must be assigned only from the frozen
config's exact `redirectUri`.

### 8.8 Empty composition

```sh
rg -n \
  'new ProviderInstanceRegistry\\(\\[\\]\\)|new InMemoryBrokerCredentialProviderRegistry\\(\\[\\]\\)|started without a credential exchange provider' \
  apps/token-broker/src packages/token-broker-providers/src
```

Expected: zero production matches.

## 9. Exact exit verification

Run focused verification in order:

```sh
yarn workspace @ai-crew-suite/token-broker-runtime typecheck
yarn workspace @ai-crew-suite/token-broker-runtime test:unit

yarn workspace @ai-crew-suite/token-broker-providers typecheck
yarn workspace @ai-crew-suite/token-broker-providers test:unit
yarn workspace @ai-crew-suite/token-broker-providers lint

yarn workspace @ai-crew-suite/token-broker test:unit
yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/token-broker lint
```

Run architecture fixture coverage through the normal unit suite and the
standalone checker:

```sh
yarn workspace @ai-crew-suite/token-broker-client test:unit
node scripts/check-token-broker-package-boundaries.mjs
```

Then run the exact Phase P5 repository exit gates:

```sh
yarn typecheck
yarn test:unit
yarn lint
yarn depcruise
git diff --check
```

Exit criteria:

1. All six dialect presets execute through one provider type `'oauth2'`.
2. Every token/revocation/JWKS/discovery call shares exact origin, DNS/SSRF,
   redirect, timeout, semaphore, and bounded-reader protection.
3. Token + OIDC/discovery multi-step operations obey one shared operation
   deadline and only the remaining per-step budget.
4. Pinned-DNS rebinding cases for `169.254.169.254` and `127.0.0.1` are
   rejected for every URL category.
5. `invalid_grant`/401, 403/scope downgrade, 429, 5xx, account mismatch, and
   response limits produce only closed sanitized results.
6. No raw upstream body, secret, token, authorization code, PKCE verifier, or
   header is present in returned/thrown/logged diagnostics.
7. Provider package dependency validation shows only runtime + workflow-core.
8. Capability-adapter, Backstage, and execution-worker cannot import provider
   implementation modules.
9. `apps/token-broker` uses a real configured `OAuth2BrokerProvider`; the empty
   placeholder is gone.
10. Every negative architecture fixture has an exact failing rule, and no
    skipped/xfail behavior exists.
11. `git diff --check` is clean.

## 10. P5 completion boundary

Phase P5 is complete when the stateless provider is production-composed and all
P5 tests/gates pass. P5 does not move into:

- P6 custody schema relocation;
- P7 OAuth callback/claim route implementation;
- P8 connection management/admin routes;
- later package-removal cleanup that is unrelated to the legacy P5 provider
  implementation; or
- vendor KMS/external-secret-manager implementation work.
