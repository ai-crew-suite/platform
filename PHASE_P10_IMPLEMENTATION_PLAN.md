# Phase P10 Implementation Plan: External Broker Adapters and UI

## 1. Purpose and scope

This is the standalone implementation specification for the live
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md` section
`### Phase P10: Prove External-Broker Conformance and Implement Tier 1 Adapters`.
The section is titled that way in the current repository even though its work
also includes the external-broker Backstage UI and startup wiring.

Phase P10 implements `ADR-021`, `ADR-024`, `ADR-026`, `ADR-027`, `REQ-431`,
and `REQ-642` on top of the P0-P9 artifacts that are already present. The
frozen protocol remains in
`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`.

Phase P10 must:

- ship one shared external-broker conformance testkit;
- ship the five P10 Tier 1 external adapter implementations:
  - OIDC / RFC 8693;
  - Vault / OpenBao KV v2 and dynamic secrets;
  - AWS Secrets Manager;
  - GCP Secret Manager;
  - Azure Key Vault Secrets;
- preserve the exact `ExternalBrokerBundleV1` protocol-v1 shape with
  `protocolVersion: 1`;
- make external-broker startup and worker composition fail closed without the
  built-in `apps/token-broker`, broker-only migrations, or local broker
  fallback;
- make optional `binding`, `management`, and `consent` capabilities explicit;
- keep raw external credentials inside in-memory `SecretEnvelope` values
  produced only through the validated client contract;
- harden every external endpoint and SDK call; and
- project external-broker mode and unsupported operations honestly in the
  Backstage UI.

This plan does not authorize implementation. The implementation change must
limit itself to the files named in this plan and any directly required package
lockfile update. In particular, Phase P10 must not perform the P11 deletion or
cleanup work, and it must not rewrite the P0 protocol merely to accommodate an
adapter.

## 2. Requirements precedence and P10 invariants

The following rules are mandatory throughout P10:

1. `ExternalBrokerBundleV1` remains exactly:

   ```ts
   interface ExternalBrokerBundleV1 {
     readonly protocolVersion: 1;
     readonly acquire: TokenBroker & ExternalSecretResolver;
     readonly binding?: ConnectionBindingPort;
     readonly management?: ConnectionManagementPort;
     readonly consent?: ExternalConsentPort;
   }
   ```

   Do not add `externalProvider`, package identity, SDK options, secrets, or
   diagnostic data as enumerable bundle fields. P10 metadata must be associated
   with the bundle through a typed `WeakMap`-backed helper in
   `token-broker-client`.

2. P0 wire protocol version `1` is a string in `TokenBrokerWireLease` and P1
   bundle protocol version `1` is a number in `ExternalBrokerBundleV1`. These
   are deliberately different shapes and must both be checked exactly.

3. Every granted adapter result must pass through
   `rehydrateCredentialLease(...)`, which is the current sole conversion from
   `TokenBrokerWireLease` to `CredentialLease` and `SecretEnvelope`. Direct
   `createSecretEnvelope(...)` construction is prohibited in external adapters
   unless P10 exposes a validated client helper that itself performs the same
   closed checks and calls `createSecretEnvelope(...)`.

4. Every adapter must call `assertValidCredentialIntent(...)` before dispatching
   to an upstream token, secret, or vault API. The adapter must additionally
   assert its adapter-specific provider, account, region, issuer, and exact
   destination bindings.

5. Missing, unauthorized, denied, hidden, or not-found upstream targets map to:

   ```ts
   { status: 'denied', reason: 'connection_unavailable' }
   ```

   For HTTP-like contracts this is the P0 `404`/denied projection. Do not
   distinguish `does not exist` from `not authorized` in returned data.

6. Revoked, expired, mismatched, or otherwise no-longer-usable credentials map
   to `access_lost` with one of the existing `AccessLossReason` values. The
   existing capability gateway already converts access loss to an
   `AWAITING_REAUTH` suspension. Do not invent a second suspension reason.

7. Omitted optional ports remain omitted. Never synthesize an
   `HttpTokenBrokerClient`, `ConnectionBindingClient`,
   `ConnectionManagementClient`, local broker URL, local service token, or
   local OAuth callback implementation when a port is absent.

8. `apps/token-broker`, broker-only custody migrations, local KMS
   initialization, `KeyProtectionProvider` initialization, and
   `PostgresCredentialStore` are absent from an `external-broker` composition.
   `credential_payloads` may not be queried, migrated, seeded, or assumed.

9. All external outbound calls use HTTPS except an explicitly enabled,
   canonical loopback test endpoint. Calls must pin the exact endpoint/origin,
   reject redirects (`redirect: 'error'`), merge caller cancellation with a
   bounded timeout, bound streaming response bytes, and reject userinfo,
   origin/issuer drift, account/region drift, DNS rebinding, and private/link
   local destinations unless there is an explicit operator allowlist.

10. Diagnostics are structured, secret-free, and startup-frozen. Exact P10
    classifications are:

    - `EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH`;
    - `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING`;
    - `EXTERNAL_BROKER_FALLBACK_PROHIBITED`.

11. P10 production code and P10 tests contain zero explicit `any` and zero
    TypeScript assertion expressions (`as` expressions, including `as const`,
    `as X`, and `as unknown as X`). Boundary values must be narrowed with type
    guards and closed-object validation.

## 3. Live P0-P9 baseline to preserve

### 3.1 Public client and secret boundary

The current public client is `packages/token-broker-client`:

- `src/contracts.ts` owns `TokenBrokerWireLease`,
  `ExternalSecretResolver`, `ConnectionBindingPort`,
  `ConnectionManagementPort`, `ExternalConsentPort`, and
  `ExternalBrokerBundleV1`;
- `src/lease-rehydration.ts` exports
  `rehydrateCredentialLease(wireLease: TokenBrokerWireLease): CredentialLease`;
- `src/http-token-broker-client.ts` calls
  `assertValidCredentialIntent(...)`, then converts a granted wire lease only
  through `rehydrateCredentialLease(...)`;
- `src/outbound-http.ts` already provides redirect-free, timeout-bounded,
  caller-abort-aware, streaming-byte-bounded JSON transport for fixed P1
  routes;
- `src/index.ts` is the only public root used by external consumers; and
- `package.json` currently depends only on
  `@ai-crew-suite/workflow-core`.

The current `CredentialIntent` in
`packages/workflow-core/src/governance/broker-contracts.ts` contains:

- `runId`, `operationKey`, and `attempt`;
- `tenantRef` and `principal`;
- `capabilityId`, `standing`, optional `connectionId`, and optional
  `providerAccountId`;
- `destination.providerInstanceId` and `destination.origin`;
- `requiredPermissions`; and
- optional `allowedOrigins`.

`CredentialLease` has only `granted`, `access_lost`, and `denied` variants.
Granted leases expose a `SecretEnvelope`; raw secrets remain module-private in
`workflow-core`.

### 3.2 Backstage composition

The live backend extension point is in
`plugins/platform-backend/src/plugin.ts`:

```ts
interface TokenBrokerClientExtensionPoint {
  readonly setClient: (bundle: ExternalBrokerBundleV1) => void;
}
```

and:

```ts
const tokenBrokerClientExtensionPoint =
  createExtensionPoint<TokenBrokerClientExtensionPoint>({
    id: 'ai-crew-suite.token-broker-client',
  });
```

The implementation currently accepts exactly one bundle and validates:

- exact own string keys;
- `protocolVersion === 1`;
- `acquire.acquire` and `acquire.resolve`;
- complete `binding`, `management`, or `consent` method sets when those ports
  are present.

`parseTokenBrokerClientConfig(...)` in
`plugins/platform-backend/src/token-broker-config.ts` already:

- accepts only `kms-envelope-custody`, `external-broker`, and
  `ephemeral-interactive`;
- requires `externalProvider` in external-broker mode;
- rejects local `baseUrl` or `internalServiceToken` mixed with external mode;
- canonicalizes `externalConsentUrl`; and
- validates the public provider-instance catalog.

Startup currently:

- constructs `HttpTokenBrokerClient`, `ConnectionBindingClient`, and
  `ConnectionManagementClient` only for `kms-envelope-custody`;
- requires a registered bundle for `external-broker`;
- rejects a registered external bundle in any non-external mode; and
- permits `database-privileges.ts` to accept absent custody relations.

`verifyPlatformBackendDatabasePrivileges(...)` names
`credential_payloads`, `connector_generation_fences`, and
`credential_refresh_lease`, but intentionally accepts them when absent. The
P10 test must prove the absence path, not remove the privilege boundary that
still protects local-custody installations.

### 3.3 Backstage connection and reauthorization routes

`plugins/platform-backend/src/routes/connections-routes.ts` currently owns:

- `POST /api/ai-crew-suite/connections/oauth/start`;
- `GET | POST /api/ai-crew-suite/connections/oauth/callback`;
- `GET /api/ai-crew-suite/connections`;
- `POST /api/ai-crew-suite/connections/:connectionId/revoke`; and
- `POST /api/ai-crew-suite/runs/:runId/reauth/resume`.

In external mode the start route already delegates to `bundle.consent` and
returns `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` without local persistence when
the port is absent. The list/revoke routes currently return the unsupported
error when `management` is absent. The external callback routes are explicitly
unsupported.

The current `ConnectionsBrowserRuntimeConfig` signature is:

```ts
interface ConnectionsBrowserRuntimeConfig {
  readonly mode:
    | 'kms-envelope-custody'
    | 'external-broker'
    | 'ephemeral-interactive';
  readonly providerInstances: readonly PublicOAuth2ProviderInstanceConfig[];
  readonly allowedPostConnectOrigins: readonly string[];
  readonly allowLoopbackPostConnectRedirect: boolean;
  readonly maxPendingConsentsPerPrincipal: number;
}
```

The current list response contains `connections` and optional `providers`.
Provider entries use:

```ts
type consentMode = 'available' | 'external_managed' | 'unsupported';
```

The current resume route is intentionally local-consent-aware: it verifies a
completed `oauth_consents` flow before signaling a Temporal run. P10 must add a
closed external-resume branch rather than pretending that an external portal
created a local `oauth_consents` row.

### 3.4 Execution worker composition

`apps/execution-worker/src/main.ts` currently accepts:

```ts
interface WorkerRuntimePorts {
  readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
  // ...
}
```

and exports:

```ts
createExecutionWorker(
  options?: {
    readonly tokenBroker?: TokenBroker | ExternalBrokerBundleV1;
  },
): (rawConfig, ports?) => Promise<...>
```

It validates `protocolVersion: 1`, resolves `bundle.acquire` for capability
dispatch, and calls `bundle.binding.verifyReauth(...)` when a binding is
provided. The current `resolveWorkerBrokerBinding(...)` throws
`TOKEN_BROKER_BINDING_UNAVAILABLE` immediately for an external bundle without
`binding`; P10 must change the reauth path to an explicit unsupported operation
without manufacturing a local broker client or local verification URL.

The local development composition in `apps/execution-worker/src/start.ts`
still constructs `HttpTokenBrokerClient` and requires
`TOKEN_BROKER_INTERNAL_SERVICE_TOKEN` and
`tokenBrokerVerificationUrl`. That branch is the concrete place to add
mode-selected adapter composition and prove the external branch requires
neither value.

### 3.5 Frontend signatures

The live `ConnectionsPage` signature is:

```ts
interface ConnectionsPageProps {
  readonly client: Pick<
    PlatformClient,
    'listConnections' | 'startOAuthConsent' | 'revokeConnection'
  >;
  readonly navigate?: (authorizationUrl: string) => void;
  readonly locale?: string;
}
```

`ConnectionsPage.tsx` currently suppresses Connect for unsupported consent and
still renders Disconnect for listed connections whenever the status is not
revoked. It therefore needs a broker capability/status projection to disable
Disconnect when external `management` is absent.

The live `AwaitingReauthBanner` signature is:

```ts
interface AwaitingReauthBannerProps {
  readonly runId: string;
  readonly context: ReauthContext;
  readonly client: Pick<
    PlatformClient,
    'startOAuthConsent' | 'resumeRunAfterReauth'
  >;
  readonly navigate?: (authorizationUrl: string) => void;
  readonly locale?: string;
  readonly postConnectRedirectUri?: string;
}
```

P10 should extend the backend response consumed by the existing `client` rather
than adding ad hoc fetch calls to either component. Any new component props
must represent authoritative server metadata, not a workflow-supplied mode
switch.

### 3.6 Existing architecture and test conventions

- `packages/token-broker-kms-testkit` is the model for a shared private
  conformance package: it exports a harness factory and an adapter package
  imports it from `devDependencies`.
- Root `tsconfig.json` explicitly references each existing broker package.
- `eslint.config.mjs` defines package boundary elements, package-specific
  dependency policies, architecture fixture coverage, and P8/P9 zero-`any`
  / zero-assertion rules.
- `.dependency-cruiser.cjs` is the independent architecture gate and
  `scripts/check-token-broker-package-boundaries.mjs` is the manifest/export
  policy gate.
- Root `package.json` explicitly enumerates broker package source roots in the
  `depcruise` script.
- `tests/architecture/token-broker/` already contains `valid`,
  `forbidden-imports`, `forbidden-deep-paths`, `forbidden-manifests`, and
  `expected-failures.json`.
- Source tests live under sibling `__tests__/` directories.

## 4. P10 package roster and dependency DAG

Create the following packages. The OIDC and Vault packages are dedicated
zero-SDK packages rather than being placed in core; this keeps all five
adapter implementations independently composable while preserving the P10
permission for dedicated zero-SDK packages.

| Package | Adapter | Internal dependency allowlist | External dependencies |
| --- | --- | --- | --- |
| `packages/token-broker-external-testkit` | Shared conformance harness only | `token-broker-client`, `workflow-core` | `vitest` in dev dependencies |
| `packages/token-broker-external-oidc` | OIDC / RFC 8693 | `token-broker-client`, `workflow-core` | None; use the client hardened transport |
| `packages/token-broker-external-vault` | Vault/OpenBao KV v2 and dynamic secrets | `token-broker-client`, `workflow-core` | None; use the client hardened transport |
| `packages/token-broker-external-aws` | AWS Secrets Manager | `token-broker-client`, `workflow-core` | Optional peer `@aws-sdk/client-secrets-manager` |
| `packages/token-broker-external-gcp` | GCP Secret Manager | `token-broker-client`, `workflow-core` | Optional peer `@google-cloud/secret-manager` |
| `packages/token-broker-external-azure` | Azure Key Vault Secrets | `token-broker-client`, `workflow-core` | Optional peers `@azure/keyvault-secrets` and `@azure/identity` |

Each package must:

- publish only a closed root export;
- use `private: true` consistently with the current workspace packages;
- expose a deterministic factory that returns `ExternalBrokerBundleV1`;
- associate startup metadata with that bundle through the client helper; and
- have a `backstage.role` only if the repository's package scaffolding
  conventions require one for this node-library role.

All six packages must have zero direct or transitive internal dependencies on:

- `@ai-crew-suite/token-broker-runtime`;
- `@ai-crew-suite/token-broker-providers`;
- `@ai-crew-suite/storage-postgres/broker`;
- `@ai-crew-suite/storage-postgres`;
- `@ai-crew-suite/token-broker-kms-*`;
- `@ai-crew-suite/token-broker`; and
- `apps/token-broker`.

Cloud SDK names are allowed only in the matching external cloud package as
optional peer dependencies. They are forbidden in `token-broker-client`,
`token-broker-runtime`, the testkit, and every other package.

## 5. Shared external-broker contract and metadata

### 5.1 `packages/token-broker-client`

#### `src/external-broker-registration.ts` (new)

Add:

- `ExternalBrokerBundleMetadataV1` with:
  - `externalProvider`;
  - `implementationPackage`;
  - `implementationVersion`;
  - `protocolVersion: 1`;
  - workload-identity kind and a bounded assumptions string;
  - `consent: 'configured' | 'unsupported'`; and
  - frozen optional-capability availability for `binding`, `management`, and
    `consent`;
- `ExternalBrokerStartupDiagnosticV1` with a closed, secret-free `code`,
  mode, provider/package/version, protocol compatibility, workload identity,
  consent state, fallback state, and optional missing peer/install guidance;
- `registerExternalBrokerBundle(bundle, metadata)` returning the same bundle
  and recording metadata in a module-private `WeakMap`;
- `externalBrokerBundleMetadata(bundle)` with a closed fail result when
  metadata is absent; and
- `validateExternalBrokerBundle(bundle, expectedExternalProvider)` that:
  - validates exact bundle keys and complete exposed ports;
  - checks numeric protocol version `1`;
  - requires metadata;
  - requires metadata `protocolVersion: 1`;
  - requires `metadata.externalProvider === expectedExternalProvider`;
  - fails with `EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH` for bundle or
    metadata version mismatches; and
  - never mutates or augments the bundle.

Keep the function name and exact type stable across all adapters. Custom
external packages can comply by calling the helper; raw unregistered bundles
must fail startup because provider identity cannot otherwise be verified.

#### `src/outbound-http.ts` and `src/validation.ts`

Extract or add a generic external JSON transport beside the fixed-route P1
transport. It must support:

- an operator-provided exact `pinnedEndpoint` or exact endpoint allowlist;
- canonical `https:` validation, with explicit loopback-only development
  override;
- userinfo/hash rejection and query restrictions where the protocol is
  origin-only;
- injected DNS/IP policy so tests can reject private/link-local/metadata
  addresses and DNS changes;
- `redirect: 'error'`;
- merged caller and timeout `AbortSignal`;
- bounded `Content-Length` and streaming response bytes;
- closed method/header/body inputs; and
- sanitized error categories for timeout, abort, malformed response,
  oversized response, and upstream unavailable.

Do not weaken the current `TokenBrokerP1Route` union or allow arbitrary paths
through the P1 broker client. The external helper is a separate export and must
not itself know a vendor.

#### `src/index.ts`

Export only the new client-side types and helpers needed by official and third
party adapters. Do not export the DNS resolver implementation, raw secrets, or
deep paths.

#### `src/__tests__/external-broker-registration.test.ts` (new)

Cover:

- exact `ExternalBrokerBundleV1` acceptance;
- missing metadata;
- bundle and metadata protocol mismatch;
- `externalProvider` mismatch;
- duplicate or incomplete optional-port shapes;
- no added enumerable keys;
- secret-free diagnostic serialization; and
- no fallback function invocation.

#### `src/__tests__/outbound-external-http.test.ts` (new)

Cover:

- non-loopback HTTP rejection;
- explicit loopback test allowance;
- pinned exact URL/origin rejection;
- userinfo, hash, redirect, private/DNS-rebinding, malformed JSON, timeout,
  caller abort, declared oversize, and streaming oversize cases;
- no dispatch for an already-aborted caller; and
- no retry/follow on redirects.

Preserve existing
`src/__tests__/external-bundle.type-test.ts` and expand it with the metadata
helper without assertions.

### 5.2 `packages/token-broker-external-testkit`

#### `package.json` and `tsconfig.json` (new)

Depend only on `@ai-crew-suite/token-broker-client` and
`@ai-crew-suite/workflow-core`; put Vitest in `devDependencies`; reference both
workspaces in `tsconfig.json`.

#### `src/index.ts` (new)

Export:

- `ExternalBrokerHarnessFactory`;
- `ExternalBrokerHarness` with observable upstream call counters, metadata,
  provider/account fixtures, and an `assertNoFallback` boundary; and
- `runExternalBrokerConformanceSuite(adapterName, factory)`.

The suite must run fresh per case and prove:

1. the result is `ExternalBrokerBundleV1` with numeric
   `protocolVersion: 1`;
2. `acquire.acquire` and `acquire.resolve` both exist;
3. a valid intent is validated and reaches exactly one upstream operation;
4. invalid intents are rejected before dispatch;
5. granted data has no enumerable token and is consumed only through the
   client secret-envelope boundary;
6. granted `destinationOrigin`, expiry, token type, and scopes are exact;
7. hidden/denied/not-found targets map uniformly to `connection_unavailable`;
8. revoked/expired/mismatched data maps to the expected `access_lost` reason;
9. every exposed `binding`, `management`, or `consent` method matches its
   port contract;
10. every omitted port produces an explicit
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` result at the consumer boundary and
    calls no fallback;
11. protocol mismatch fails closed with
    `EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH`;
12. missing optional SDK peer fails with
    `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING`, exact peer package, and install
    guidance;
13. redirect, origin drift, account/region drift, timeout, malformed response,
    and oversized response cases dispatch zero unsafe follow-up requests;
14. caller abort and timeout are distinct;
15. diagnostics round-trip without tokens, secret values, authorization
    headers, Vault paths, ARNs, cloud object names, or workload credentials;
16. an attempted fallback to local, KMS, ephemeral, or another port yields
    `EXTERNAL_BROKER_FALLBACK_PROHIBITED`; and
17. all fixtures and helpers use no `any` or type assertions.

The testkit must not depend on Vitest from production exports indirectly.

#### `src/__tests__/builtin-client-conformance.test.ts` (new)

Build a local bundle from `HttpTokenBrokerClient`,
`ConnectionBindingClient`, and `ConnectionManagementClient` with bounded
in-process fetch fixtures, then run the same conformance suite as a built-in
baseline. Because that bundle has no `consent`, the host-side unsupported
assertion is still mandatory and must call no local substitute.

## 6. Adapter package specifications

All official adapter factories must follow this order:

1. parse and freeze adapter-specific configuration;
2. validate startup-only sovereignty ceilings;
3. perform an injectable optional-peer load for cloud adapters;
4. construct the `acquire` implementation;
5. construct only the optional ports intentionally supported by that adapter;
6. create a frozen `ExternalBrokerBundleV1` with exact keys;
7. call `registerExternalBrokerBundle(bundle, metadata)`;
8. emit or return the structured, secret-free startup diagnostic; and
9. return the bundle, never a direct `TokenBroker`.

All factories must return fail-closed classified diagnostics before an
upstream call for invalid configuration. No factory may catch a known
classification and replace it with a generic error.

### 6.1 `packages/token-broker-external-oidc`

#### Files

- `package.json`, `tsconfig.json`, `README.md`;
- `src/index.ts`;
- `src/config.ts`;
- `src/rfc8693-client.ts`;
- `src/bundle.ts`;
- `src/__tests__/oidc-conformance.test.ts`;
- `src/__tests__/rfc8693-client.test.ts`; and
- `src/__tests__/startup-diagnostics.test.ts`.

#### Behavior

Support standard token exchange for Keycloak, Microsoft Entra ID, Okta, Ping
Identity, and Authentik without vendor or JWT SDKs.

Startup configuration must include:

- `externalProvider`;
- exact `issuer` and exact `tokenEndpoint`;
- optional exact `jwksUri` only if discovery/introspection is implemented;
- `audience`/resource ceiling and `requestedTokenType`;
- `approvedIssuers`;
- exact destination/provider origins;
- workload identity mechanism (`kubernetes-jwt`, `oidc-subject-token`, or
  another explicitly enumerated mechanism);
- timeout and response-byte caps;
- optional `externalConsentUrl`; and
- DNS/IP policy and loopback-development opt-in.

The acquire path must:

- assert the intent;
- ensure `providerInstanceId`, issuer-derived provider, audience, and
  destination origin are exact matches;
- send one RFC 8693 token exchange request with no redirects;
- parse a closed JSON response;
- reject unknown token types, invalid canonical expiry, malformed or oversized
  scope/token values, and issuer/origin drift;
- construct a `TokenBrokerWireLease` in protocol version `"1"`; and
- call `rehydrateCredentialLease(...)`.

Map upstream `invalid_grant`, revoked grant, expired subject token, and account
mismatch to the closed `access_lost` reason set. Map missing authorization,
unknown subject, or inaccessible external target to
`connection_unavailable`.

Expose `consent` only when `externalConsentUrl` is configured and pinned;
otherwise omit it. Omit `management` unless an RFC extension is separately
specified. Omit `binding` rather than emulating connection ownership through
arbitrary provider claims.

### 6.2 `packages/token-broker-external-vault`

#### Files

- `package.json`, `tsconfig.json`, `README.md`;
- `src/index.ts`;
- `src/config.ts`;
- `src/vault-rest-client.ts`;
- `src/kv-v2-resolver.ts`;
- `src/dynamic-secret-resolver.ts`;
- `src/bundle.ts`;
- `src/__tests__/vault-conformance.test.ts`;
- `src/__tests__/kv-v2.test.ts`;
- `src/__tests__/dynamic-secrets.test.ts`; and
- `src/__tests__/startup-diagnostics.test.ts`.

#### Behavior

Support Vault and OpenBao over REST with zero vendor SDK.

Configuration must pin:

- Vault/OpenBao origin and namespace;
- auth mode (`token`, `AppRole`, or explicitly injected workload-token
  exchange);
- KV v2 mount/path-to-provider mappings and dynamic-secret role/path mappings;
- `pinnedSecretManagerEndpoint`;
- approved account/cluster scope;
- exact allowed destination origins;
- timeout/response cap; and
- optional `externalConsentUrl`.

The adapter must:

- validate the intent and provider/path mapping before constructing the URL;
- prevent workflow input from selecting an arbitrary Vault path;
- reject userinfo, redirects, origin/mount drift, and dynamic-secret lease
  responses without bounded expiry;
- support KV v2 data projection without leaking unrelated fields;
- support dynamic-secret credentials without returning lease metadata as
  runtime credential data;
- map Vault/OpenBao `404`, permission denied, and sealed/unavailable target to
  the contract-safe result categories;
- create one protocol-v1 wire lease and call
  `rehydrateCredentialLease(...)`; and
- never reuse `VaultTransitKeyProtectionProvider`, because Transit is the
  separate `kms-envelope-custody` KMS concern from P4.

Expose only `acquire`, plus `consent` when explicitly configured. Omit
`binding` and `management` unless a later reviewed contract exists.

### 6.3 `packages/token-broker-external-aws`

#### Files

- `package.json`, `tsconfig.json`, `README.md`;
- `src/index.ts`;
- `src/config.ts`;
- `src/optional-sdk.ts`;
- `src/secrets-manager-client.ts`;
- `src/bundle.ts`;
- `src/__tests__/aws-conformance.test.ts`;
- `src/__tests__/secrets-manager-client.test.ts`; and
- `src/__tests__/startup-diagnostics.test.ts`.

#### Behavior

Use an optional peer `@aws-sdk/client-secrets-manager`. The factory first
attempts an injected transport for tests, otherwise dynamically loads the
optional peer. Missing peer diagnostics must name exactly
`@aws-sdk/client-secrets-manager` and include a usable workspace/package add
command.

Freeze and revalidate:

- AWS account scope;
- region and `allowedRegions`;
- exact Secrets Manager endpoint override;
- secret ARN/name-to-provider mapping;
- exact provider/destination origin; and
- workload identity assumptions (`IRSA`, web identity, or default chain).

Reject region, account, endpoint, and secret-destination drift before SDK
dispatch. Configure the SDK with no redirect follow-through at the transport
level where the SDK permits it, bounded retries/timeouts, and injected
middleware/counters for tests. Parse only `SecretString`/allowed binary
projection; never return the full AWS response. Rehydrate through the client
contract.

Expose only `acquire` and the optional consent port. Omit `binding` and
`management`.

### 6.4 `packages/token-broker-external-gcp`

Follow the AWS package file shape, replacing provider-specific names with:

- optional peer `@google-cloud/secret-manager`;
- pinned Google Cloud project and optional location/residency scope;
- exact `SecretVersion` resource and endpoint;
- `ADC`, workload identity federation, or other explicit identity mechanism;
- `allowedRegions`/residency ceiling; and
- no cross-project, cross-location, endpoint, or provider/destination drift.

Map not found/permission denied to `connection_unavailable`; map disabled,
destroyed, expired, or destination-mismatched material to `access_lost`.
Expose only `acquire` and optional `consent`.

Tests mirror the AWS matrix and add project/location escape and regional
mismatch cases.

### 6.5 `packages/token-broker-external-azure`

Follow the AWS package file shape, replacing provider-specific names with:

- optional peers `@azure/keyvault-secrets` and `@azure/identity`;
- pinned Key Vault origin;
- pinned vault/account/subscription scope and allowed regions/residency;
- secret name/version mapping;
- Azure Workload Identity/default-chain assumptions; and
- exact provider/destination binding.

Missing either optional peer must identify that exact package. Never default to
a broad tenant, subscription, vault, or management endpoint. Map vault
missing/denied, disabled secret, expired secret, and account/vault drift to the
uniform contract categories. Expose only `acquire` and optional `consent`.

## 7. Backend end-to-end wiring

### 7.1 `plugins/platform-backend/src/plugin.ts`

Keep the public signature
`tokenBrokerClientExtensionPoint.setClient(bundle)` unchanged.

During registration:

- store one bundle only;
- validate the exact bundle immediately with client helpers;
- obtain provider/package/version metadata from the sidecar registration; and
- emit no secret-bearing value.

During startup, when `mode === 'external-broker'`:

1. reject missing `externalBundle`;
2. validate numeric bundle `protocolVersion === 1`;
3. reject a metadata `externalProvider` different from
   `brokerRuntime.externalProvider`;
4. reject absent metadata or unknown implementation package;
5. select the registered `bundle` directly;
6. initialize no `HttpTokenBrokerClient`,
   `ConnectionBindingClient`, `ConnectionManagementClient`,
   `OAuthCallbackExchangeClient`, OAuth verifier custody, or callback resume
   state;
7. require no `baseUrl` or `internalServiceToken`;
8. instantiate no KMS, `KeyProtectionProvider`, `PostgresCredentialStore`, or
   custody migration path; and
9. expose a startup diagnostic that says fallback to `kms-envelope-custody`
   and `ephemeral-interactive` is disabled.

Version and provider mismatch must use the exact P10 classifications and must
occur before Temporal, broker, provider, or database contact. Preserve the
existing one-bundle and wrong-mode rejection.

### 7.2 `plugins/platform-backend/src/token-broker-config.ts`

Extend `KNOWN_KEYS` and `TokenBrokerClientRuntimeConfig` only with P10
public-safe adapter configuration needed for status and provider matching.
Allowed additions may include a closed `externalAdapter` declaration or
sovereignty ceilings, but no workload secret, SDK credential, Vault token, or
broker database value.

The adapter implementation package must remain the owner of secret/workload
identity configuration. Backstage parsing must:

- require a nonblank `externalProvider`;
- reject local broker URL/token in external mode;
- reject mismatched provider metadata against the registered bundle at startup;
- validate `externalConsentUrl` as a pinned safe HTTPS endpoint; and
- freeze provider and ceiling values.

### 7.3 `plugins/platform-backend/config.d.ts`

Add the exact public-safe shape used by the examples and parser. Do not add
cloud access keys, service account JSON, Vault tokens, token files,
client secrets, secret ARNs, or broker database configuration.

### 7.4 `plugins/platform-backend/src/database-privileges.ts`

Preserve the current rule that absent custody relations are valid for
external-broker deployments and that present but reachable custody relations
are forbidden. Add a startup assertion that external-broker mode does not
request broker DDL. Do not make `credential_payloads` presence a requirement.

### 7.5 `plugins/platform-backend/src/routes/connections-routes.ts`

Add a closed capability projection to the list/status response:

```ts
interface ConnectionBrokerStatus {
  readonly mode:
    | 'kms-envelope-custody'
    | 'external-broker'
    | 'ephemeral-interactive';
  readonly label: 'Local Token Broker' | 'External Credential Provider';
  readonly externalProvider?: string;
  readonly capabilities: {
    readonly binding: 'available' | 'unsupported';
    readonly management: 'available' | 'unsupported';
    readonly consent: 'available' | 'unsupported';
  };
}
```

For external mode:

- `GET /connections` returns `200` with this status and public provider
  metadata even when `management` is omitted;
- if management is available, return its connection list;
- if management is absent, return `connections: []` plus
  `management: 'unsupported'`; this is not a claim that the principal owns no
  external accounts, so the UI must display operator guidance rather than a
  misleading "No connected accounts" state;
- start consent uses `bundle.consent` or an exact unsupported result;
- list/revoke direct operations never instantiate local clients;
- revoke remains `501 UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` if `management`
  was omitted and a stale/direct request arrives;
- external callbacks remain unsupported; no local OAuth state may be written;
- external resume does not query `oauth_consents`;
- if `bundle.binding` exists, external resume validates the run ownership,
  calls `verifyReauth(...)` with the run/tenant/principal/connection/provider
  binding, and only signals after `outcome: 'verified'`;
- `not_completed` returns `202 verification_pending`; `access_revoked` and
  `account_mismatch` are denied without a signal; and
- missing `binding` returns an explicit unsupported error and no local
  verification URL call.

Add `externalProvider` and capability status to
`ConnectionsRouteDependencies` or the already public-safe
`ConnectionsBrowserRuntimeConfig`; do not pass a broker bundle to the
frontend.

### 7.6 Backend tests

Extend:

- `src/__tests__/token-broker-config.test.ts`;
- `src/__tests__/startup.test.ts`;
- `src/__tests__/database-privileges.test.ts`;
- `src/routes/__tests__/connections-routes.test.ts`; and
- add `src/__tests__/external-broker-startup.test.ts`.

Required cases include:

- missing bundle fails;
- protocol version `2` fails with the exact classification;
- `externalProvider` mismatch fails;
- external mode rejects local URL/token;
- external mode starts with no local broker, KMS, custody store, broker DDL, or
  `credential_payloads` relation;
- a bundle with only `acquire` projects all optional ports as unsupported;
- `management` omission makes the list/status projection available without
  listing or fallback;
- stale revoke returns unsupported;
- consent omission returns unsupported with no consent row/hash;
- external resume with binding verified/not-completed/revoked/mismatched;
- external resume without binding is explicit unsupported; and
- diagnostics contain no configured secret.

## 8. Execution-worker end-to-end wiring

### 8.1 `apps/execution-worker/src/main.ts`

Keep:

```ts
createExecutionWorker({ tokenBroker: bundle })
```

as the operator override and public composition seam.

Change validation/composition so:

- bundle acquire is always resolved for capability egress from `bundle.acquire`;
- an external bundle never falls back to a direct `HttpTokenBrokerClient`;
- protocol mismatch is classified before Temporal registration;
- if `binding` exists, all reauth verification uses
  `binding.verifyReauth(...)`;
- if `binding` is omitted, capability acquisition remains usable, but the
  reauth verification Activity returns/throws the explicit
  `TOKEN_BROKER_BINDING_UNAVAILABLE` unsupported classification;
- missing binding must not fall through to `tokenBrokerVerificationUrl`,
  `tokenBrokerInternalServiceToken`, Backstage, or `apps/token-broker`; and
- external `access_lost` still becomes the existing `AWAITING_REAUTH` result.

Adjust `WorkerRuntimeConfig` validation so local verification endpoint/token
requirements are conditional on direct/local composition. Validate the URL only
when the local verification path is actually selected; external mode must
accept zero local broker URL and zero local broker token.

### 8.2 `apps/execution-worker/src/start.ts`

Refactor this composition root to select:

- local `HttpTokenBrokerClient` only for
  `AI_CREW_SUITE_TOKEN_BROKER_MODE=kms-envelope-custody`; or
- exactly one official or operator-supplied external adapter factory for
  `external-broker`.

The external branch must:

- read `externalProvider`;
- load the matching installed official package through composition code;
- validate startup diagnostics and metadata;
- pass the bundle to `createExecutionWorker({ tokenBroker: bundle })`;
- require neither `TOKEN_BROKER_INTERNAL_SERVICE_TOKEN` nor
  `TOKEN_BROKER_PORT`;
- set no local verification URL; and
- emit `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING` with install guidance rather
  than a stack trace when a cloud peer is absent.

The default local development behavior may remain unchanged when mode is
local; the external branch must not silently switch modes after a failure.

### 8.3 Worker tests

Extend `apps/execution-worker/src/__tests__/token-broker-wiring.test.ts` and
add/update `start.test.ts` to prove:

- acquisition uses `bundle.acquire`;
- no `resolve`-based or SDK-direct shortcut bypasses `acquire`;
- protocol mismatch fails closed;
- binding missing is explicit only for the reauth operation;
- binding present verifies externally with no local URL/token;
- external binding `access_revoked`, account mismatch, and pending states are
  preserved;
- external access loss produces `AWAITING_REAUTH`;
- external startup works with zero `apps/token-broker` and no local URL/token;
- local environment is not used as fallback after external adapter failure;
  and
- the startup composition registers the selected provider/package/version
  diagnostic.

## 9. Backstage UI and status projection

### 9.1 `plugins/platform/src/api/platform-client.ts`

Extend the closed list response types with:

- `ConnectionBrokerStatus`;
- `mode`;
- external `providerLabel`;
- `externalProvider`;
- capability availability; and
- exact external management/consent/binding unsupported metadata.

Update `isConnectionListResponse` without assertions. Keep
`OAuthStartResponse`'s explicit unsupported variant and the exact revoke
`200/202` semantics.

### 9.2 `plugins/platform/src/components/ConnectionsPage.tsx`

Preserve the current `ConnectionsPageProps` signature unless a new
server-derived status prop is passed as part of the client's response.

The page must:

- show an explicit `External Credential Provider` mode indicator whenever
  backend status is external;
- show the configured `externalProvider` only if it is safe bounded display
  metadata;
- keep local-mode behavior unchanged;
- hide or disable Connect when `consent === 'unsupported'` and explain that
  the operator must use the external identity/credential portal;
- hide or disable Disconnect when `management === 'unsupported'`;
- not render "No connected accounts" as a definitive state when management is
  unsupported;
- handle a direct `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` error without retry
  or misleading local action;
- preserve `revocation_pending` as partial/awaiting-retry, never “Disconnected”;
  and
- maintain accessible focus/live-region behavior.

No Vault path, ARN, secret ID, or workload identity data may be rendered.

### 9.3 `plugins/platform/src/components/AwaitingReauthBanner.tsx`

Preserve the current `AwaitingReauthBannerProps` signature unless authoritative
broker status must be added for an explicit mode indication.

The banner must:

- show an external-provider mode note for external reauthorization;
- navigate only to the validated external authorization URL when consent is
  supported;
- show actionable operator guidance and no navigation when consent is
  unsupported;
- after operator-directed external completion, permit a server-authoritative
  resume/verification retry;
- distinguish `verification_pending`, `access_revoked`, account mismatch, and
  unsupported binding without claiming success;
- prevent duplicate in-flight starts/resumes; and
- retain the current session-storage callback behavior only as bounded
  non-authoritative UI state.

### 9.4 `plugins/platform/src/i18n/platform-messages.ts`

Add localized entries for:

- `External Credential Provider`;
- missing external consent guidance;
- missing external management guidance;
- external verification unavailable;
- external verification pending;
- access revoked; and
- account mismatch.

### 9.5 UI tests

Extend:

- `src/api/__tests__/platform-client.test.ts`;
- `src/components/__tests__/ConnectionsPage.test.tsx`;
- `src/components/__tests__/AwaitingReauthBanner.test.tsx`; and
- affected `RunInspector` tests.

Cover:

- exact response validator acceptance/rejection;
- external mode badge;
- no local Connect action with unsupported consent;
- no local Disconnect action with unsupported management;
- unsupported capability direct error;
- successful external portal navigation;
- external `verification_pending` retry;
- revoked/mismatched verification failure;
- missing binding guidance; and
- axe accessibility for each new visible state.

## 10. Architecture and tooling updates

### 10.1 `eslint.config.mjs`

Add:

- all `packages/token-broker-external-*` source globs to the boundary files;
- six explicit `boundaries/elements` package types;
- policies allowing official adapter packages only `workflow-core` and
  `token-broker-client`;
- policies allowing the three cloud SDK ecosystems only in the matching
  external package;
- no import of runtime, providers, KMS packages, storage, or broker app from
  any external package;
- the new testkit as a test-only allowed dependency for adapter tests; and
- architecture fixture glob entries for `external-aws`, `external-gcp`,
  `external-azure`, `external-oidc`, `external-vault`, and
  `external-testkit`.

Add a P10 type-safety rule for:

- every new package's production and test files;
- external-broker client registration/helper files;
- touched backend startup/config/route files and tests;
- touched worker startup/wiring files and tests; and
- touched platform API/UI files and tests.

The rule must enable:

- `@typescript-eslint/no-explicit-any: error`;
- `TSAsExpression` rejection; and
- `TSTypeAssertion` rejection.

Do not relax the existing P8/P9 rules.

### 10.2 `.dependency-cruiser.cjs`

Add rules for:

- external adapter DAG;
- external testkit DAG;
- vendor SDK owner matching;
- no client/runtime vendor SDK;
- no external adapter import of runtime/providers/storage/broker app;
- no cross-adapter import;
- composition-root-only registration where required; and
- no deep source/dist path into any external package.

Include architecture test fixture paths in each rule, not only production
package paths.

### 10.3 `scripts/check-token-broker-package-boundaries.mjs`

Update:

- `defaultManifestPaths`;
- expected exact root exports for all six packages;
- `allowedInternalDependencies`;
- cloud vendor owner mapping from KMS package names to external Secrets
  Manager package names for the new SDKs;
- forbidden vendor SDK checks for client/runtime/testkit; and
- transitive-graph checks for all adapter packages.

Require cloud SDK dependencies to be optional peer dependencies with
`peerDependenciesMeta.<name>.optional === true`; missing peer diagnostics are
runtime-tested, but manifest shape is architecture-tested.

### 10.4 `tests/architecture/token-broker/`

Add valid fixtures:

- `external-oidc-imports-client-and-workflow.ts`;
- `external-vault-imports-client-and-workflow.ts`;
- `external-aws-imports-client-and-workflow.ts`;
- `external-gcp-imports-client-and-workflow.ts`;
- `external-azure-imports-client-and-workflow.ts`; and
- `external-testkit-imports-public-contracts.ts`.

Add forbidden import fixtures for each package importing:

- runtime;
- providers;
- storage;
- storage `/broker`;
- KMS adapter packages;
- `apps/token-broker`; and
- another external adapter.

Add forbidden deep-path fixtures for source/dist/private routes in every
external package and for composition roots importing adapter source files.

Add forbidden manifest fixtures for:

- external adapters depending on runtime/providers/storage/broker;
- external client depending on cloud SDK;
- cloud adapter missing an optional peer;
- wrong cloud SDK in the wrong adapter;
- non-closed export maps; and
- optional peer declared as an unconditional dependency.

Update `expected-failures.json` and the architecture README with the exact
P10 fixture matrix and package allowlist.

### 10.5 `tsconfig.json`

Add project references for:

- `packages/token-broker-external-testkit`;
- `packages/token-broker-external-oidc`;
- `packages/token-broker-external-vault`;
- `packages/token-broker-external-aws`;
- `packages/token-broker-external-gcp`; and
- `packages/token-broker-external-azure`.

Place them beside the existing token-broker projects. Each package's own
`tsconfig.json` must reference only its declared internal dependencies and the
testkit from a test-only mechanism consistent with existing workspace
behavior.

### 10.6 Root `package.json`

Update `depcruise` to include every new package source directory and then the
boundary script. Do not add vendor SDKs to root dependencies.

If a focused root script is added for the P10 suite, it must enumerate the six
new workspaces plus client, backend, worker, and frontend; ordinary workspace
discovery must remain the primary `typecheck`, `lint`, and `test:unit` path.

### 10.7 Configuration examples

Update `app-config.yaml` and `app-config.modern.yaml` with commented, secret-free
external-broker examples. Every example must show:

- `mode: external-broker`;
- `externalProvider`;
- no `baseUrl`;
- no `internalServiceToken`;
- optional pinned `externalConsentUrl`;
- provider public metadata;
- endpoint/region/account ceilings in the adapter-owned configuration
  section; and
- operator guidance for registering the bundle and installing an optional
  cloud peer.

Do not put access keys, account secrets, Vault tokens, cloud credentials, JWTs,
secret ARNs, or secret names that expose sensitive identifiers in the
examples.

## 11. File-by-file implementation inventory

### 11.1 Existing files to edit

| File | P10 change |
| --- | --- |
| `packages/token-broker-client/src/contracts.ts` | Add only sidecar/diagnostic types if needed; preserve exact `ExternalBrokerBundleV1` |
| `packages/token-broker-client/src/outbound-http.ts` | Extract/export external pinned bounded JSON transport without widening P1 routes |
| `packages/token-broker-client/src/validation.ts` | Add reusable canonical endpoint and DNS/IP policy validation |
| `packages/token-broker-client/src/index.ts` | Export external registration/transport diagnostics through the closed root |
| `packages/token-broker-client/src/__tests__/external-bundle.type-test.ts` | Add metadata/type cases without assertions |
| `packages/token-broker-client/README.md` | Document adapter registration, modes, diagnostics, optional ports, and no vendor SDKs |
| `plugins/platform-backend/src/plugin.ts` | Validate registered metadata/provider/protocol and external startup omissions |
| `plugins/platform-backend/src/token-broker-config.ts` | Parse/freeze P10 external public-safe metadata and ceilings |
| `plugins/platform-backend/config.d.ts` | Declare the new public-safe config |
| `plugins/platform-backend/src/routes/connections-routes.ts` | Project capability status and implement explicit external resume behavior |
| `plugins/platform-backend/src/database-privileges.ts` | Preserve/test absence of broker custody DDL in external mode |
| `plugins/platform-backend/src/__tests__/startup.test.ts` | Prove external startup fail-closed and zero local custody |
| `plugins/platform-backend/src/__tests__/token-broker-config.test.ts` | Cover P10 external config and mismatch inputs |
| `plugins/platform-backend/src/__tests__/database-privileges.test.ts` | Prove absent relation acceptance |
| `plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts` | Cover capability projection, unsupported operations, and external resume |
| `apps/execution-worker/src/main.ts` | Use `bundle.acquire`, external `binding`, and explicit omitted-binding behavior |
| `apps/execution-worker/src/start.ts` | Add official external adapter composition branch |
| `apps/execution-worker/src/__tests__/token-broker-wiring.test.ts` | Cover external acquire/binding/no fallback |
| `apps/execution-worker/src/__tests__/start.test.ts` | Cover zero local broker URL/token in external mode |
| `plugins/platform/src/api/platform-client.ts` | Add closed status/capability types and guards |
| `plugins/platform/src/api/__tests__/platform-client.test.ts` | Validate exact status shape |
| `plugins/platform/src/components/ConnectionsPage.tsx` | Render external mode and disable unsupported actions |
| `plugins/platform/src/components/AwaitingReauthBanner.tsx` | Render and retry external reauthorization honestly |
| `plugins/platform/src/i18n/platform-messages.ts` | Add external mode/operator guidance strings |
| `plugins/platform/src/components/__tests__/ConnectionsPage.test.tsx` | Add external mode and unsupported action cases |
| `plugins/platform/src/components/__tests__/AwaitingReauthBanner.test.tsx` | Add external unsupported/pending/retry cases |
| `plugins/platform/src/components/__tests__/RunInspector.test.tsx` | Verify authoritative external reauth projection |
| `eslint.config.mjs` | Add package DAGs, fixture coverage, and P10 no-any/no-assertion rules |
| `.dependency-cruiser.cjs` | Add independent P10 graph rules |
| `scripts/check-token-broker-package-boundaries.mjs` | Register manifests, exports, DAG, and optional peer policy |
| `tests/architecture/token-broker/README.md` | Document P10 fixtures |
| `tests/architecture/token-broker/expected-failures.json` | Add exact expected P10 failures |
| `tsconfig.json` | Reference the six new workspaces |
| `package.json` | Include new package roots in `depcruise` |
| `app-config.yaml` | Add a secret-free external example |
| `app-config.modern.yaml` | Add a secret-free external example |

### 11.2 New files

In addition to each new package's `package.json`, `tsconfig.json`, README, and
source/test files listed in Sections 5 and 6, add:

- `packages/token-broker-client/src/external-broker-registration.ts`;
- `packages/token-broker-client/src/__tests__/external-broker-registration.test.ts`;
- `packages/token-broker-client/src/__tests__/outbound-external-http.test.ts`;
- `plugins/platform-backend/src/__tests__/external-broker-startup.test.ts`; and
- all P10 architecture fixtures listed in Section 10.4.

No `apps/token-broker` source, manifest, or migration file should be edited for
P10. No TypeScript source is to be changed when producing this planning
document; the inventory is for the later implementation task.

## 12. Exact conformance and verification test matrix

Run the same shared `ExternalBrokerBundleV1` suite against:

1. built-in `HttpTokenBrokerClient` bundle;
2. OIDC/RFC 8693;
3. Vault/OpenBao KV v2;
4. Vault/OpenBao dynamic secrets;
5. AWS Secrets Manager;
6. GCP Secret Manager; and
7. Azure Key Vault Secrets.

Vault is one adapter package but exercises two resolver modes. The shared
matrix must include:

### 12.1 Contract and type tests

- exact bundle key acceptance;
- numeric `protocolVersion: 1`;
- wrong bundle or metadata version classification;
- required `acquire.acquire` and `acquire.resolve`;
- every exposed optional port;
- every omitted optional port;
- no extra bundle fields;
- no direct `SecretEnvelope` construction in adapter source;
- no `any`; and
- no `as` expressions.

### 12.2 Acquisition/error matrix

For every adapter:

- valid intent dispatches exactly once;
- invalid tenant, run, standing, provider, destination, scope, or attempt input
  dispatches zero times;
- hidden/not found/unauthorized target -> `connection_unavailable`;
- revoked, expired, disabled, or mismatched credential -> `access_lost`;
- unavailable/upstream -> retryable dependency failure without fallback;
- malformed response -> protocol failure;
- caller abort -> aborted, not timeout;
- timeout -> exact timeout category;
- redirect -> zero follow-up dispatch;
- oversize -> bounded failure; and
- diagnostic serialization -> no credential canary.

### 12.3 Endpoint/sovereignty matrix

For all applicable adapters:

- `http:` fails except explicit loopback test mode;
- userinfo/hash fails;
- endpoint origin drift fails;
- issuer mismatch fails for OIDC;
- account/project/subscription mismatch fails for cloud;
- region/residency mismatch fails;
- secret-manager path/ARN/name mapping mismatch fails;
- Vault mount/namespace/path mismatch fails;
- approved-issuer/approved-account list mismatch fails;
- DNS/private/link-local/metadata-target mismatch fails;
- redirect fails; and
- all failures happen before or at the exact first unsafe dispatch, never
  after fallback.

### 12.4 Optional peer matrix

For each cloud adapter:

- peer present loads;
- peer absent returns `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING`;
- diagnostic includes exact package name and actionable install command;
- no generic `MODULE_NOT_FOUND` escapes;
- type-only imports do not force a runtime peer load; and
- the package manifest marks the peer optional.

### 12.5 Startup omission matrix

At backend and worker composition:

- no `apps/token-broker` process;
- no `TOKEN_BROKER_BASE_URL` requirement;
- no `TOKEN_BROKER_INTERNAL_SERVICE_TOKEN` requirement;
- no local verification URL requirement for an external bundle;
- no `credential_payloads` DDL/application;
- no `PostgresCredentialStore`;
- no `KeyProtectionProvider`;
- no local KMS initialization;
- no OAuth verifier/callback exchange initialization; and
- any attempted fallback yields `EXTERNAL_BROKER_FALLBACK_PROHIBITED`.

### 12.6 UI matrix

`ConnectionsPage`:

- local mode is unchanged;
- external indicator is visible;
- external consent available enables portal action;
- unsupported consent disables local Connect;
- unsupported management disables local Disconnect;
- unsupported direct response is visible and non-retryable;
- absent management is not rendered as an authoritative empty account list;
- and partial revocation remains pending.

`AwaitingReauthBanner`:

- external portal start and callback-return metadata;
- unsupported consent guidance;
- binding missing guidance;
- verification pending with retry;
- verified resume;
- access revoked;
- account mismatch; and
- no success-shaped fallback.

## 13. Step-by-step execution order

Implement P10 in this order so each later change builds on a verified seam.

### Step 1: Freeze P10 contract and testkit

1. Add external bundle metadata/diagnostics and its no-assertion tests in
   `token-broker-client`.
2. Extract/add the generic hardened external transport and its negative
   tests.
3. Create `token-broker-external-testkit`.
4. Run the client and testkit tests before creating adapters.

### Step 2: Implement zero-SDK adapters

1. Implement `token-broker-external-oidc`.
2. Run its shared conformance and provider-specific tests.
3. Implement `token-broker-external-vault`.
4. Run KV v2, dynamic-secret, and shared conformance tests.

### Step 3: Implement optional-peer cloud adapters

1. Implement AWS, then run conformance and missing-peer tests.
2. Implement GCP, then run conformance and missing-peer tests.
3. Implement Azure, then run conformance and both missing-peer cases.
4. Re-run the same suite after every package to prevent adapter-specific
   conformance drift.

### Step 4: Wire Backstage startup and status

1. Update metadata/provider/protocol validation in `plugin.ts`.
2. Extend public-safe external configuration.
3. Add external capability/status projection and external resume branch.
4. Update routes and startup tests.
5. Verify external mode with zero local broker/custody requirements.

### Step 5: Wire execution-worker composition

1. Resolve `bundle.acquire` for capability dispatch.
2. Replace startup-time missing-binding failure with explicit reauth
   unsupported behavior.
3. Add external mode selection in `start.ts`.
4. Verify no local URL/token/verification fallback.

### Step 6: Update the Backstage UI

1. Extend the API validators.
2. Add mode/capability status to `ConnectionsPage`.
3. Add external reauth behavior to `AwaitingReauthBanner`.
4. Add localized messages and UI/a11y tests.

### Step 7: Register architecture/package gates

1. Update `eslint.config.mjs`.
2. Update `.dependency-cruiser.cjs`.
3. Update `scripts/check-token-broker-package-boundaries.mjs`.
4. Add architecture fixtures and expected failures.
5. Register root TypeScript references.
6. Update the root depcruise command.

### Step 8: Update examples and package documentation

1. Update `app-config.yaml` and `app-config.modern.yaml`.
2. Update the client README.
3. Add each adapter README with supported provider IDs, configuration,
   workload identity assumptions, optional peer install guidance, optional
   ports, and unsupported behavior.
4. Keep normative P0 text unchanged unless an independently reviewed
   amendment is required.

### Step 9: Run focused and global exit verification

Run focused checks as each package and composition surface is completed, then
run the complete exit gate in Section 15.

## 14. Search-and-removal checks

Run these checks after implementation. Remove every failing production hit
unless it is an explicitly approved test fixture.

### 14.1 Forbidden internal dependencies

```sh
rg -n \
  '@ai-crew-suite/(token-broker-runtime|token-broker-providers|storage-postgres(/broker)?)|apps/token-broker' \
  packages/token-broker-external-testkit \
  packages/token-broker-external-oidc \
  packages/token-broker-external-vault \
  packages/token-broker-external-aws \
  packages/token-broker-external-gcp \
  packages/token-broker-external-azure
```

Expected result: no production source or package manifest hit.

### 14.2 Forbidden vendor SDK ownership

```sh
rg -n '@aws-sdk/client-secrets-manager|@google-cloud/secret-manager|@azure/(keyvault-secrets|identity)' \
  packages/token-broker-client packages/token-broker-runtime \
  packages/token-broker-external-testkit

rg -n '@aws-sdk/client-secrets-manager' packages/token-broker-external-aws/package.json
rg -n '@google-cloud/secret-manager' packages/token-broker-external-gcp/package.json
rg -n '@azure/(keyvault-secrets|identity)' packages/token-broker-external-azure/package.json
```

The first command must have zero results. The remaining commands must show
only the matching package's optional peer declarations.

### 14.3 Direct secret-envelope construction

```sh
rg -n 'createSecretEnvelope|consumeSecretEnvelope|WeakMap' \
  packages/token-broker-external-testkit \
  packages/token-broker-external-oidc \
  packages/token-broker-external-vault \
  packages/token-broker-external-aws \
  packages/token-broker-external-gcp \
  packages/token-broker-external-azure
```

Expected result: no direct `createSecretEnvelope` or `consumeSecretEnvelope`
use. `rehydrateCredentialLease` must be the only successful grant conversion.

### 14.4 Explicit assertion and `any` ban

Use lint as the authoritative gate, with this supplementary search:

```sh
rg -n '\bany\b|\bas[[:space:]]+(const|unknown|[A-Za-z_{[])' \
  packages/token-broker-external-testkit/src \
  packages/token-broker-external-oidc/src \
  packages/token-broker-external-vault/src \
  packages/token-broker-external-aws/src \
  packages/token-broker-external-gcp/src \
  packages/token-broker-external-azure/src \
  packages/token-broker-client/src/external-broker-registration.ts
```

Do not accept suppressions, `any` aliases, or `unknown as` chains.

### 14.5 No endpoint-unsafe fetch configuration

```sh
rg -n "redirect:[[:space:]]*['\"](follow|manual)['\"]|new[[:space:]]+HttpTokenBrokerClient|new[[:space:]]+Connection(Binding|Management)Client" \
  packages/token-broker-external-*
```

Expected result: zero.

### 14.6 No local fallback in external paths

```sh
rg -n "kms-envelope-custody|ephemeral-interactive|TOKEN_BROKER_INTERNAL_SERVICE_TOKEN|tokenBrokerVerificationUrl" \
  packages/token-broker-external-* \
  plugins/platform-backend/src \
  apps/execution-worker/src
```

Review every hit. Allowed hits are explicit rejection/diagnostic/test cases
or the unchanged local composition branch. There must be no external failure
branch that constructs local clients.

### 14.7 No external custody schema dependency

```sh
rg -n 'credential_payloads|PostgresCredentialStore|KeyProtectionProvider' \
  packages/token-broker-external-* \
  plugins/platform-backend/src \
  apps/execution-worker/src
```

Allowed backend database-privilege test/source hits must only enforce
absence/inaccessibility. No external package or worker composition may depend
on those names.

### 14.8 Exact classifications

```sh
rg -n \
  'EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH|EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING|EXTERNAL_BROKER_FALLBACK_PROHIBITED|UNSUPPORTED_IN_EXTERNAL_BROKER_MODE' \
  packages/token-broker-client packages/token-broker-external-* \
  plugins/platform-backend apps/execution-worker plugins/platform
```

Check that every implementation and test uses the exact spelling, and that
no synonymous code is introduced.

## 15. Exact exit verification gate

Activate the repository Node version first, then run focused P10 checks:

```sh
nvm use 22.21.1

yarn workspace @ai-crew-suite/token-broker-client typecheck
yarn workspace @ai-crew-suite/token-broker-client test:unit

yarn workspace @ai-crew-suite/token-broker-external-testkit typecheck
yarn workspace @ai-crew-suite/token-broker-external-testkit test:unit

yarn workspace @ai-crew-suite/token-broker-external-oidc typecheck
yarn workspace @ai-crew-suite/token-broker-external-oidc test:unit
yarn workspace @ai-crew-suite/token-broker-external-vault typecheck
yarn workspace @ai-crew-suite/token-broker-external-vault test:unit
yarn workspace @ai-crew-suite/token-broker-external-aws typecheck
yarn workspace @ai-crew-suite/token-broker-external-aws test:unit
yarn workspace @ai-crew-suite/token-broker-external-gcp typecheck
yarn workspace @ai-crew-suite/token-broker-external-gcp test:unit
yarn workspace @ai-crew-suite/token-broker-external-azure typecheck
yarn workspace @ai-crew-suite/token-broker-external-azure test:unit

yarn workspace @ai-crew-suite/plugin-platform-backend typecheck
yarn workspace @ai-crew-suite/plugin-platform-backend test:unit
yarn workspace @ai-crew-suite/execution-worker typecheck
yarn workspace @ai-crew-suite/execution-worker test:unit
yarn workspace @ai-crew-suite/plugin-platform typecheck
yarn workspace @ai-crew-suite/plugin-platform test:unit
```

Run global gates because root project/configuration files changed:

```sh
yarn typecheck --force
yarn test:unit
yarn lint --force
yarn depcruise
git diff --check
```

`git diff --check` must be run again after any final formatting or generated
lockfile edit. P10 is complete only when:

- every focused and global command exits `0`;
- all five adapters pass the one shared conformance suite;
- protocol/provider mismatch is fail-closed;
- absent optional ports return explicit unsupported behavior;
- no fallback to the built-in broker occurs;
- external startup succeeds with zero local broker/custody requirements;
- the UI renders and tests all external mode and unsupported states;
- dependency and manifest gates pass; and
- the implementation diff adds zero `any` or type assertions in the P10
  production/test scope.

## 16. Planning-document verification

Creating this plan is intentionally narrower than the implementation inventory
above. At plan-creation time:

1. create only `PHASE_P10_IMPLEMENTATION_PLAN.md`;
2. do not modify any TypeScript, TSX, package manifest, config, existing
   documentation, fixture, or source file; and
3. run:

   ```sh
   git diff --check
   ```

