# Phase P11 Implementation Plan: Package, Clean Up, Document, and Release-Assure

## 1. Purpose and scope

This is the standalone implementation specification for the live
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md` section
`### Phase P11: Package, Clean Up, Document, and Release-Assure`.

Phase P11 is the terminal refactor phase. It removes the P0-P10 migration
surfaces that are still present in the live repository, converts transition
architecture fixtures into permanent enforcement, adds the local broker
container/Compose and PostgreSQL preflight paths, and verifies the complete
P0-P11 release posture.

This document is grounded in the repository state inspected on 2026-12-21. It
does not authorize implementation by itself. The later implementation change
must modify only files named here or directly required by a named deliverable;
it must not change `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md` or amend ADR-022,
ADR-026, or another settled architecture decision.

Phase P11 must:

- remove every remaining token-broker migration shim, deprecated declaration,
  temporary allowlist, and legacy configuration key that is no longer required;
- preserve only the intentionally permanent broker/client/runtime/provider/
  storage boundaries;
- migrate all callers before deleting compatibility APIs;
- close `@ai-crew-suite/capability-adapter` to its root export;
- keep `PostgresCredentialStore` at
  `@ai-crew-suite/storage-postgres/broker`, exclusively for
  `apps/token-broker`;
- keep broker custody migrations in `apps/token-broker/migrations/`;
- add a hardened, non-published, internal-network local broker composition;
- add migration/role and operational readiness preflights;
- complete KEK, audit-key, offboarding, erasure, DR, and shared-responsibility
  documentation against implemented behavior; and
- pass the full architecture, SQL/RLS, secret-redaction, type-safety, package,
  container, and documentation exit gate.

## 2. Requirements precedence and non-negotiable invariants

1. The P0-P10 protocol and package ownership already implemented must remain
   stable unless this plan explicitly identifies a compatibility surface for
   removal.
2. P11 does not move `PostgresCredentialStore` or amend ADR-022. The broker
   storage implementation remains in
   `packages/storage-postgres/src/broker.ts`, its package subpath remains
   `@ai-crew-suite/storage-postgres/broker`, and its only production consumer
   remains `apps/token-broker`.
3. P11 does not move the broker-only custody migrations from
   `apps/token-broker/migrations/`. The migration directory continues to own
   `credential_payloads`, `connector_generation_fences`,
   `credential_refresh_lease`, and broker-only grants.
4. `@ai-crew-suite/capability-adapter` is closed to `"."` only. It may use the
   public `workflow-core` and `token-broker-client` roots, but it must no longer
   contain, export, test, or depend on broker runtime/provider implementation.
5. `consumeSecretEnvelope` remains implemented and exported by
   `@ai-crew-suite/workflow-core` only. After P11, the only production consumers
   are:
   - `packages/capability-adapter/src/safe-execution.ts` for synchronous runtime
     egress; and
   - `apps/token-broker/src/wire-lease.ts` for
     `/internal/v1/tokens/exchange` wire-lease serialization.
6. Raw secret material must not cross into package testkits, release-gate
   fixtures, logs, snapshots, API types, or documentation. Tests outside the
   two approved production consumers must assert metadata, redaction, and
   denial behavior without opening a `SecretEnvelope`.
7. `stateHash` remains a persisted anti-forgery field and a valid cryptographic
   concept. P11 removes only the deprecated `OAuthConsentFlowStore.get`,
   `claim`, `complete`, and `fail` compatibility methods and their legacy
   state-hash-based call paths. It does not remove `oauth_consents.state_hash`
   or the invariant that raw OAuth state is not persisted.
8. The supported custody-mode set remains exactly
   `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`.
   P11 may not introduce, document, accept, or preserve an `'ephemeral'` alias.
9. A healthy listener is not exchange readiness. The Compose healthcheck,
   `/readyz`, `/healthz`, and startup gates must reject a broker without at
   least one usable `ProviderInstanceConfig`.
10. Documentation must describe only routes, flags, and response shapes
    verified by the P11 suite. Planned controls must be labeled planned and
    must not appear as operator instructions.
11. All applicable release and compliance documentation must use the exact
    framing **Designed-For Regulated Deployments**. It must never claim SOC-2,
    HIPAA, or FINRA certification.
12. Exact-origin and regional/sovereignty controls are software
    routing-boundary controls. They do not attest to infrastructure placement,
    contractual coverage, upstream deletion, or data residency.

## 3. Live P0-P10 compatibility and transition inventory

P11 must explicitly account for every item in this inventory. A deletion step
is complete only after all callers, type tests, package checks, architecture
fixtures, and documentation references are migrated.

### 3.1 Capability-adapter compatibility surfaces

Live compatibility code includes:

- `packages/capability-adapter/src/broker/index.ts`, which only re-exports
  runtime ownership from `@ai-crew-suite/token-broker-runtime`;
- `packages/capability-adapter/package.json`, which exports `./broker` and
  depends on `@ai-crew-suite/token-broker-runtime`;
- `packages/capability-adapter/src/broker-client.ts`, a P1 compatibility
  re-export of `HttpTokenBrokerClient` and `TokenBrokerClientConfig`;
- `packages/capability-adapter/src/index.ts`, which re-exports
  `./broker-client.js`;
- `packages/capability-adapter/src/__tests__/broker.test.ts`, which proves the
  obsolete `/broker` shim;
- `packages/capability-adapter/src/__tests__/broker-client.test.ts`, which
  proves the obsolete root client re-export;
- `tests/architecture/token-broker/valid/broker-shim-imports-runtime.ts`;
- the `capability-broker-shim` and `capability-broker-compat-tests` boundary
  elements in `eslint.config.mjs`;
- the `capabilityBrokerP11ShimRules` exception in `eslint.config.mjs`;
- the unused `capabilityBrokerPrivateRestriction` compatibility constant in
  `eslint.config.mjs`;
- the `/broker/index.ts` `pathNot` exception in the
  `capability-adapter-no-broker-private` dependency-cruiser rule;
- the `checkCapabilityShimBoundary(...)` special case in
  `scripts/check-token-broker-package-boundaries.mjs`;
- the `/broker` expected export and transitive dependency allowance in the
  boundary script and package-boundary tests;
- the stale package README entrypoint table;
- the import from `@ai-crew-suite/capability-adapter/broker` in
  `tests/release-gates/behavioral-gates.test.mjs`; and
- documentation references in worker, plugin, and broker READMEs that still
  describe the subpath as compatibility-owned or available through P11.

### 3.2 Workflow-core P0/P1/P3 compatibility declarations

`packages/workflow-core/src/governance/broker-contracts.ts` currently contains
the following declarations marked for P11 removal:

- P0/P1 compatibility:
  - `TokenBrokerWireLease`;
  - the deprecated string overload for `createSecretEnvelope(...)`; and
  - its `p0-legacy-synthetic` secret construction branch.
- P3 broker-private compatibility moved to `token-broker-runtime`:
  - `ConnectionStatus`;
  - `ConnectionBindingMetadata`;
  - `ConnectionMetadata`;
  - `EncryptedCredentialRecord`;
  - `CredentialStore`;
  - `CredentialExchangeAdapter`;
  - `KeyContext`;
  - `KekWrapAlgorithm`;
  - `KeyReference`;
  - `WrapKeyInput`;
  - `UnwrapKeyInput`;
  - `RewrapKeyInput`;
  - `KeyHealthRequest`;
  - `KeyHealth`; and
  - `KeyProtectionProvider`.
- P1 external-client compatibility:
  - `ExternalSecretResolver`;
  - `ConnectionBindingPort`;
  - `ConnectionManagementPort`;
  - `ExternalConsentPort`; and
  - `ExternalBrokerBundleV1`.

The file must retain the consumer-facing contract:

- `TokenBroker`;
- `CredentialIntent`;
- `CredentialLease`;
- `SecretEnvelope`;
- `SecretEnvelopeSecret`;
- `SecretEnvelopeSecretProjection`;
- `CustodyMode`;
- `createSecretEnvelope`;
- `consumeSecretEnvelope`;
- non-enumerating denial/results (`ConnectionUnavailableResult`,
  `ConnectionListResult`, `ConnectionSummary`, and `RevocationResult`);
- `AccessLossReason`; and
- non-secret callback/reauth contracts, including
  `OAuthCallbackExchangeResult` and any closed type required by the client
  package without exposing broker custody internals.

`packages/token-broker-client/src/contracts.ts` is already the canonical P1
owner for the wire lease and external-broker ports. If the client needs a
public non-secret connection binding shape, define that public shape in the
client package rather than importing a broker-private workflow-core type.
The runtime/storage packages continue to use runtime-owned custody types.

The workflow compatibility test
`packages/workflow-core/src/__tests__/broker-contracts.test.ts` currently
asserts that deprecated declarations remain. It is itself a P11 transition
test and must be inverted or replaced.
`packages/workflow-core/src/__tests__/broker-contracts.type-test.ts` also
imports P1/P3 compatibility types and must be rewritten around the retained
consumer surface.

### 3.3 Client export and `consumeSecretEnvelope` compatibility

`packages/token-broker-client/src/index.ts` temporarily re-exports
`consumeSecretEnvelope` from workflow-core. P11 must remove that re-export.

Live consumers outside the canonical locations are:

- `packages/capability-adapter/src/safe-execution.ts` currently imports from
  the client and must import from workflow-core;
- `apps/token-broker/src/wire-lease.ts` already uses the workflow-core
  implementation, but currently also imports `TokenBrokerWireLease` from
  workflow-core and must take that type from token-broker-client;
- `packages/token-broker-external-testkit/src/index.ts` opens envelopes to
  inspect `tokenType` and scopes and must stop doing so;
- `packages/token-broker-external-vault/src/__tests__/kv-v2.test.ts`;
- `packages/token-broker-external-vault/src/__tests__/dynamic-secrets.test.ts`;
  and
- `packages/token-broker-external-aws/src/__tests__/secrets-manager-client.test.ts`.

The external adapter testkit and tests must validate redaction, origin, expiry,
lease type, and externally observable results without consuming the private
carrier. The P11 invariant permits no third consumer, including testkit code.

### 3.4 Storage and broker-app compatibility methods

`packages/storage-postgres/src/w04.ts` retains:

- `OAuthConsentFlowStore.get(...)`;
- `OAuthConsentFlowStore.claim(...)`;
- `OAuthConsentFlowStore.complete(...)`;
- `OAuthConsentFlowStore.fail(...)`; and
- `PostgresOAuthConsentFlowStore` implementations of the same four methods.

Live legacy callers include:

- `plugins/platform-backend/src/routes/connections-routes.ts`, which calls
  `consentStore.get(...)` using a callback `stateHash`;
- `apps/token-broker/src/main.ts`, which calls `oauthConsentFlowStore.get(...)`
  with `verify.consentRef`;
- storage and app integration tests that explicitly test the old methods; and
- test doubles implementing both canonical and compatibility methods.

`apps/token-broker/src/main.ts` reauth must use `getByConsentId`.
The browser callback path must be migrated to a canonical callback lookup that
uses a consent identifier and then verifies the SHA-256 state hash against the
returned flow. If an opaque callback locator is introduced, it must not reveal
or persist raw OAuth state, it must be tenant/principal scoped, and its exact
shape must be tested before the old method is deleted.

`packages/token-broker-runtime/src/contracts/storage.ts` and
`packages/storage-postgres/src/broker.ts` retain:

- `CredentialStore.rewrapSecret(...)`;
- `PostgresCredentialStore.rewrapSecret(...)`; and
- `PostgresCredentialStore.rewrapCredentialSecret(...)`, an alias used only by
  compatibility-oriented composition.

The live canonical P11 rewrap implementation is the candidate +
`compareAndSwapRewrappedSecret(...)` path used by
`apps/token-broker/src/credential-rewrap.ts`. Production code does not call
`rewrapSecret` directly, but `apps/token-broker/src/main.ts` still uses the
presence of `rewrapSecret` to require a bounded KMS provider, and storage unit
tests still exercise it.

P11 must move the bounded-provider precondition to the canonical rewrap
capability, update tests to the canonical candidate/CAS path, and remove both
legacy storage methods from the runtime interface and PostgreSQL class if the
final caller scan confirms no production caller.

### 3.5 App and Backstage aliases

Live aliases include:

- `createTokenBrokerApp(...)` in `apps/token-broker/src/main.ts`, with live
  callers in `apps/token-broker/src/__tests__/main.test.ts` and
  `tests/release-gates/behavioral-gates.test.mjs`;
- the P1 `connectionLookupUrl` parser path, warning, and `baseFromLookupUrl`
  helper in `plugins/platform-backend/src/token-broker-config.ts`;
- `connectionLookupUrl` in `plugins/platform-backend/config.d.ts`; and
- compatibility tests in
  `plugins/platform-backend/src/__tests__/token-broker-config.test.ts`.

All callers must move to `createTokenBrokerHttpApp(...)`, and all configuration
must require canonical `mode`, `baseUrl`, and `internalServiceToken` as
appropriate. Unknown `connectionLookupUrl` must fail closed after migration; it
must not be silently ignored.

### 3.6 Remaining P10 adapter aliases

The live P10 adapter packages contain two compatibility-oriented aliases that
must not be overlooked:

- `packages/token-broker-external-aws/src/config.ts` accepts
  `cloudAccountScope` as an alias for `accountId` and accepts `loadSdk` as an
  alternate spelling for `sdkLoader`;
- `packages/token-broker-external-gcp/src/config.ts` accepts `loadSdk` as an
  alternate spelling for `sdkLoader`; and
- `packages/token-broker-external-gcp/src/bundle.ts` exports
  `GcpExternalBrokerBundleOptions` as a backwards-compatible alias for
  `GcpExternalBrokerOptions`.

Before removing any of them, run the repository caller scan in Section 12. If
no production caller or published usage remains, P11 removes the aliases and
tests exact rejection of the obsolete spelling. If a live caller exists, it
must be migrated in the same change; P11 may not carry an untracked P10
compatibility tail into the final release.

### 3.7 Transition architecture/configuration exemptions

P11 transition machinery currently exists in:

- `eslint.config.mjs`:
  - `capability-broker-shim`;
  - `capability-broker-compat-tests`;
  - `capabilityBrokerP11ShimRules`;
  - the dependency exceptions around `src/broker/index.ts`;
  - the unused `capabilityBrokerPrivateRestriction`; and
  - boundary messages that call the client route a compatibility port.
- `.dependency-cruiser.cjs`:
  - the `capability-adapter-no-broker-private` `pathNot` for
    `src/broker/index.ts`; and
  - references to the removed capability `/broker/private` concept in the
    deep-path rule.
- `scripts/check-token-broker-package-boundaries.mjs`:
  - the capability `./broker` expected export;
  - runtime as an allowed capability-adapter dependency;
  - `checkCapabilityShimBoundary(...)`; and
  - exact P11 shim diagnostics.
- `tests/architecture/token-broker/valid/broker-shim-imports-runtime.ts`;
- compatibility-oriented exact package expectations in
  `packages/token-broker-client/src/__tests__/package-boundaries.test.ts`; and
- the compatibility language in
  `tests/architecture/token-broker/README.md`.

There is no live `.dependency-cruiser.cjs` rule literally named
`storage-postgres-broker-private-compatibility`; that former transition
allowlist is already absent. P11 must preserve that absence and must not
reintroduce a similarly named exception. The permanent
`broker-storage-subpath-allowlist` rule is not a transition exemption: it
enforces ADR-022 and remains.

## 4. Final package and ownership model

The final model must be:

| Package/application | Permanent owner and dependency direction |
| --- | --- |
| `workflow-core` | Consumer-facing credential/denial/wire-adjacent contracts, `SecretEnvelope` factory/consumer, and no runtime upward edge |
| `token-broker-client` | Local/external client transports, wire DTOs, external-broker ports, registration, and public OAuth configuration |
| `token-broker-runtime` | Broker-private storage/KMS/provider contracts and runtime composition |
| `token-broker-providers` | Broker-provider implementation depending on runtime and workflow-core only |
| `token-broker-kms-*` | KMS implementation adapters depending on runtime only |
| `token-broker-external-*` | External broker adapters depending on client/workflow public surfaces and owning their SDK peers |
| `capability-adapter` | Capability execution and safe egress depending on client/workflow only |
| `storage-postgres` root | General application storage |
| `storage-postgres/broker` | Broker custody store used only by `apps/token-broker` |
| `apps/execution-worker` | Capability/client composition; never broker runtime/custody/storage broker |
| `plugins/platform-backend` | Public client composition and browser/control-plane routes; never broker runtime/custody |
| `apps/token-broker` | Isolated broker-only composition root and sole custody-runtime consumer |

## 5. File-by-file compatibility cleanup

### 5.1 Capability adapter

#### `packages/capability-adapter/src/broker/index.ts`

Delete the file and the now-empty `src/broker/` directory.

#### `packages/capability-adapter/src/broker-client.ts`

Delete it after verifying no root consumer imports
`HttpTokenBrokerClient` or `TokenBrokerClientConfig` from
`@ai-crew-suite/capability-adapter`. `HttpTokenBrokerClient` remains available
only from `@ai-crew-suite/token-broker-client`.

#### `packages/capability-adapter/src/index.ts`

Remove `export * from './broker-client.js'`. Do not replace it with direct
re-exports from token-broker-client; the package must retain only its own
capability-adapter API.

#### `packages/capability-adapter/package.json`

- remove the `./broker` export;
- retain only the `"."` export;
- remove `@ai-crew-suite/token-broker-runtime`;
- retain `@ai-crew-suite/token-broker-client` and
  `@ai-crew-suite/workflow-core`; and
- make no unrelated dependency or version change.

#### `packages/capability-adapter/src/__tests__/broker.test.ts`

Delete the compatibility-instantiation-only test.

#### `packages/capability-adapter/src/__tests__/broker-client.test.ts`

Delete the compatibility constructor-identity test.

Replace neither test with a shim-existence test. Add or retain focused tests
for behavior already owned by capability-adapter, such as safe execution and
egress secret redaction.

#### `packages/capability-adapter/src/safe-execution.ts`

Move the `consumeSecretEnvelope` value import from token-broker-client to
workflow-core. Keep the `SecretEnvelope` type in workflow-core or the canonical
public package contract; no duplicate implementation or export is permitted.

#### `packages/capability-adapter/README.md`

Remove the broker-only subpath and P11 compatibility language. State that the
root entrypoint owns capability execution only, token-broker-client RPC remains
directly owned by `@ai-crew-suite/token-broker-client`, and no custody or KMS
surface is exposed.

### 5.2 Workflow core

#### `packages/workflow-core/src/governance/broker-contracts.ts`

Apply the removals in this order:

1. Remove `TokenBrokerWireLease`; `apps/token-broker/src/wire-lease.ts` and all
   external clients must use the token-broker-client type.
2. Remove the string overload of `createSecretEnvelope(...)`, simplify the
   implementation signature to `secret?: SecretEnvelopeSecret`, and remove the
   `p0-legacy-synthetic` branch.
3. Migrate every remaining `createSecretEnvelope` string caller. A raw token
   must never be supplied to the factory by a public caller; typed synthetic
   fixtures must construct a complete `SecretEnvelopeSecret`.
4. Remove every P3 broker-private declaration listed in Section 3.2. Replace
   `ConnectionStatus` uses in retained non-secret response types with a
   consumer-safe local union or a client-owned non-secret type, not a runtime
   import.
5. Remove the duplicated P1 external-broker ports; they remain in
   token-broker-client.
6. Retain `TokenBroker`, intent/lease/envelope types, `CustodyMode`,
   denial/management/callback result types, validation, and redaction helpers.
7. Ensure `consumeSecretEnvelope` stays value-exported and is the only
   supported secret-opening primitive.

The file must contain no `@deprecated` P0/P1/P3 broker compatibility JSDoc
after the change.

#### `packages/workflow-core/src/__tests__/broker-contracts.test.ts`

Delete the test that proves deprecated declarations remain. Add a source-level
or type-level final-surface test that proves:

- private broker custody/KMS/storage names are absent from the root package;
- `TokenBrokerWireLease` is absent;
- `createSecretEnvelope` has no string-only overload;
- retained consumer contracts still compile;
- `SecretEnvelope` remains redacted in `JSON.stringify`, `toString`, and
  Node inspection; and
- a retained `consumeSecretEnvelope` remains origin- and expiry-bound.

#### `packages/workflow-core/src/__tests__/broker-contracts.type-test.ts`

Remove imports of deprecated private or client types. Keep the test for:

- exact supported custody modes;
- no `'ephemeral'`;
- redacted envelope shape;
- raw wire lease not assignable to `CredentialLease`; and
- retained public consumer denial/reauth behavior.

Type ownership tests for external bundles and runtime key contracts belong in
`token-broker-client` and `token-broker-runtime`, respectively.

### 5.3 Token broker client and external packages

#### `packages/token-broker-client/src/index.ts`

Remove only the `consumeSecretEnvelope` re-export. Continue to export
`createSecretEnvelope` only if the retained P0 public factory policy requires
it; do not expose a replacement raw-secret projection helper.

#### `packages/token-broker-client/src/contracts.ts`

Confirm this file is the only owner of:

- `TokenBrokerWireLease`;
- `ExternalSecretResolver`;
- `ConnectionBindingPort`;
- `ConnectionManagementPort`;
- `ExternalConsentPort`; and
- `ExternalBrokerBundleV1`.

If `ConnectionBindingPort.lookupConnection` needs a result metadata shape,
declare a client-owned non-secret shape here. It must not import the runtime
`ConnectionBindingMetadata`.

#### Client tests

Update `packages/token-broker-client/src/__tests__/wire-lease.type-test.ts` and
any other test that imports `consumeSecretEnvelope` from the client. The wire
lease type test may prove rehydration and redaction but must not open the
private carrier.

#### `packages/token-broker-external-testkit/src/index.ts`

Remove `consumeSecretEnvelope`. The conformance report may assert:

- granted lease status;
- exact origin and expiry;
- redacted serialization;
- no token canary in `JSON.stringify(grant)`; and
- upstream dispatch/error counts.

Do not move token-value verification into another general helper. That would
violate the two-consumer boundary.

#### External adapter tests

Update:

- `packages/token-broker-external-vault/src/__tests__/kv-v2.test.ts`;
- `packages/token-broker-external-vault/src/__tests__/dynamic-secrets.test.ts`;
  and
- `packages/token-broker-external-aws/src/__tests__/secrets-manager-client.test.ts`.

Replace direct envelope consumption with redacted envelope assertions and
adapter-observable token transport behavior. If the adapter test must prove
the raw value was used, use a closed test transport that records only a
constant boolean/canary match and never exposes the value outside the egress
construction callback.

#### P10 adapter alias cleanup

After the Section 12 caller scan:

- remove `cloudAccountScope` and the `loadSdk`/`sdkLoader` dual spelling from
  `packages/token-broker-external-aws/src/config.ts`;
- remove `loadSdk` from `packages/token-broker-external-gcp/src/config.ts` and
  its normalization in `packages/token-broker-external-gcp/src/bundle.ts`;
- remove `GcpExternalBrokerBundleOptions`;
- update each package's index export and its exact-key tests; and
- add negative tests proving obsolete spellings are rejected as unknown/invalid
  configuration.

### 5.4 Runtime and PostgreSQL compatibility cleanup

#### `packages/token-broker-runtime/src/contracts/storage.ts`

Remove `rewrapSecret?(...)` only after
`apps/token-broker/src/credential-rewrap.ts`,
`apps/token-broker/src/main.ts`, and every test use the canonical
candidate/CAS API. Do not remove:

- `listDeprecatedCredentialCandidates`;
- `compareAndSwapRewrappedSecret`;
- `getKekReferenceEvidence`; or
- canonical lifecycle, refresh, generation-fence, or purge operations.

#### `packages/storage-postgres/src/broker.ts`

- remove `PostgresCredentialStore.rewrapSecret(...)`;
- remove `PostgresCredentialStore.rewrapCredentialSecret(...)`;
- retain the complete candidate and CAS implementation;
- preserve canonical AAD reconstruction, envelope validation, exact generation
  fencing, and metadata-only rewrap; and
- keep `PostgresCredentialStore` and the `/broker` export unchanged.

#### `packages/storage-postgres/src/__tests__/broker-envelope.test.ts`

Replace compatibility `rewrapSecret` tests with direct tests of:

- candidate selection;
- canonical rewrapped envelope validation;
- complete key context AAD;
- payload ciphertext/IV/tag immutability;
- exact generation mismatch behavior; and
- `compareAndSwapRewrappedSecret` convergence.

#### `apps/token-broker/src/credential-rewrap.ts`

Continue using `listDeprecatedCredentialCandidates` and
`compareAndSwapRewrappedSecret`. Add no call to the removed methods. If a helper
is extracted, keep it inside the broker application.

#### `apps/token-broker/src/main.ts` and `apps/token-broker/src/__tests__/main.test.ts`

Replace the `credentialStore.rewrapSecret` feature check with the canonical
`compareAndSwapRewrappedSecret` and `listDeprecatedCredentialCandidates`
capabilities required by admin rewrap. Remove the `createTokenBrokerApp`
wrapper and update the test import/caller to
`createTokenBrokerHttpApp`.

#### `packages/storage-postgres/src/w04.ts`

After all callers migrate:

- remove `OAuthConsentFlowStore.get`;
- remove `OAuthConsentFlowStore.claim`;
- remove `OAuthConsentFlowStore.complete`;
- remove `OAuthConsentFlowStore.fail`;
- remove the matching four `PostgresOAuthConsentFlowStore` methods; and
- simplify the private identifier helpers to consent-ID-only operations when
  no legitimate state-hash lookup remains.

If callback state resolution requires a final state-hash index lookup, create
and name that operation explicitly for validated callback resolution; do not
leave the ambiguous legacy `get(...)`. It must be tested for tenant/principal
scope, exact hash matching, non-enumeration, and zero raw-state persistence.
All mutation/finalization remains consent-ID-only.

The P11 target caller behavior is:

- `apps/token-broker/src/main.ts` uses `getByConsentId(...)` for reauth;
- `plugins/platform-backend/src/routes/connections-routes.ts` resolves a
  canonical consent locator, then validates the returned `stateHash` against
  the callback state before `claimByConsentId`, `completeByConsentId`, or
  `failByConsentId`; and
- no production caller uses `.get(...)`, `.claim(...)`, `.complete(...)`, or
  `.fail(...)` on `OAuthConsentFlowStore`.

#### Storage and route tests

Update:

- `packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts`;
- `apps/token-broker/src/__tests__/postgres-custody.integration.test.ts`;
- `plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts`;
- `apps/token-broker/src/__tests__/main.test.ts`; and
- all in-memory stores used by route/admin/offboarding tests.

Delete tests of the old method names and retain the corresponding security
properties under canonical consent-ID operations. Test fixtures must not
implement methods that do not exist in the final interface.

### 5.5 Config and release-gate aliases

#### `plugins/platform-backend/src/token-broker-config.ts`

Remove:

- `LOOKUP_SUFFIX`;
- `connectionLookupUrl` from `KNOWN_KEYS`;
- `legacyWarningEmitted`;
- `baseFromLookupUrl`;
- lookup/token compatibility validation;
- the inferred legacy mode path; and
- the legacy deprecation warning.

Canonical local mode requires `baseUrl` plus `internalServiceToken`.
`connectionLookupUrl` becomes an unknown key and fails closed. Preserve the
canonical external-broker and ephemeral-interactive behavior.

#### `plugins/platform-backend/config.d.ts`

Delete the deprecated `connectionLookupUrl` property and its comment.

#### `plugins/platform-backend/src/__tests__/token-broker-config.test.ts`

Delete legacy-preservation cases. Add:

- `connectionLookupUrl` rejection with `unknown key`;
- canonical local acceptance;
- all three supported modes;
- no mode inference from incomplete/legacy input; and
- no secret or token in diagnostics.

#### `tests/release-gates/behavioral-gates.test.mjs`

Replace:

- `createTokenBrokerApp` with `createTokenBrokerHttpApp`; and
- `TokenBrokerEngine` from capability-adapter `/broker` with
  `TokenBrokerEngine` from `@ai-crew-suite/token-broker-runtime` if the test
  genuinely exercises runtime behavior.

Do not import the broker app from the worker/control-plane package graph as a
new production dependency; this is a root release-gate fixture only.

## 6. Permanent architecture enforcement

### 6.1 `eslint.config.mjs`

Remove the following transition machinery:

- the `capability-broker-shim` boundary element;
- the `capability-broker-compat-tests` boundary element;
- any allow rule for either removed element;
- `capabilityBrokerPrivateRestriction`, which is currently unused;
- `brokerPrivateWorkflowImports` if no permanent rule consumes it;
- `capabilityBrokerP11ShimRules` and its array registration; and
- messages describing compatibility-only P11 behavior.

Keep and harden permanent restrictions:

- capability-adapter cannot import runtime/providers/broker app/storage broker;
- execution-worker cannot import runtime/providers/broker app/storage broker;
- platform-backend cannot import runtime/providers/KMS/storage broker;
- only `apps/token-broker` may consume `@ai-crew-suite/storage-postgres/broker`;
- only `apps/token-broker` may compose provider and KMS adapter roots;
- all package implementation, `src`, `dist`, migration, private-route, and
  broker-app deep paths remain forbidden; and
- the two approved `consumeSecretEnvelope` consumers are explicit in
  `no-restricted-imports` scope.

Expand the secret-consumer rule to include:

- all package, app, plugin, test, and release-gate TypeScript/JavaScript
  surfaces that can import workflow-core; and
- the exact ignores for
  `packages/capability-adapter/src/safe-execution.ts` and
  `apps/token-broker/src/wire-lease.ts`.

Add or extend P11 type-safety rules for every token-broker production and test
surface to enforce:

- `@typescript-eslint/no-explicit-any: 'error'`; and
- zero `TSAsExpression` and zero `TSTypeAssertion`.

Do not disable these rules for a fixture. Negative boundary fixtures test
imports, not type unsafety.

### 6.2 `.dependency-cruiser.cjs`

- Remove the `pathNot` for
  `packages/capability-adapter/src/broker/index.ts` from
  `capability-adapter-no-broker-private`.
- Remove capability `/broker/private` from
  `broker-implementation-deep-paths`, and add the complete now-nonexistent
  `/broker` package subpath as a forbidden/unresolvable import.
- Rename comments that refer to a compatibility shim.
- Preserve `broker-storage-subpath-allowlist` unchanged in meaning: only the
  token-broker app may import the ADR-022 broker entrypoint.
- Confirm there is no
  `storage-postgres-broker-private-compatibility` exception or equivalent
  path-specific storage allowlist outside the permanent ADR-022 rule.
- Extend fixture coverage for imports from
  `@ai-crew-suite/capability-adapter/broker` and runtime/provider private
  paths.

### 6.3 `scripts/check-token-broker-package-boundaries.mjs`

- Change the expected capability-adapter export map to `rootExport` only.
- Remove runtime from the capability-adapter allowed dependency set.
- Delete `checkCapabilityShimBoundary(...)` and its invocation.
- Keep exact closed export checks for all packages.
- Add an explicit failure for any discovered runtime/provider import under
  `packages/capability-adapter/src`, with no shim exception.
- Preserve broker-storage checks and the current transitive-DAG validation.
- Update the pass-count test if the number of checked manifests changes; do not
  weaken the exact expected count.

### 6.4 `packages/token-broker-client/src/__tests__/package-boundaries.test.ts`

- Change capability-adapter's exact expected exports to the root only.
- Add a manifest failure fixture for capability-adapter depending on runtime.
- Replace the P11 shim-only allowlist-removal proof with a direct permanent
  failure proof for runtime imports anywhere in capability-adapter.
- Preserve the production-only broker storage consumer assertion.
- Update the exact script pass count only if necessary.

### 6.5 `tests/architecture/token-broker/`

Update every directory:

#### `valid/`

- Delete `broker-shim-imports-runtime.ts`.
- Add `capability-imports-client-and-workflow.ts` if needed to make the final
  positive capability edge explicit.
- Keep token-broker app imports for storage `/broker`, runtime providers, and
  KMS adapters because those are permanent composition-root edges.
- Keep the public-root positive fixtures for client, runtime, provider, KMS,
  external, storage, worker, and plugin packages.
- Add a valid fixture that proves `consumeSecretEnvelope` imports from
  workflow-core only in the exact wire-lease/capability-egress roles, using
  fixture paths classified into those roles if ESLint cannot express them
  otherwise.

#### `forbidden-imports/`

- Retain the existing capability runtime/provider forbidden fixtures.
- Add or retain a fixture proving capability-adapter broker subpath use is
  forbidden.
- Add fixtures proving workflow-core does not expose broker runtime types and
  token-broker-client does not expose `consumeSecretEnvelope`.

#### `forbidden-deep-paths/`

- Add a fixture for a consumer importing
  `@ai-crew-suite/capability-adapter/broker` or a source/dist equivalent.
- Retain all package deep-path and broker composition-root fixtures.

#### `forbidden-manifests/`

Add:

- capability-adapter with `./broker` in `exports`;
- capability-adapter with runtime as a dependency;
- capability-adapter with non-root-only exports; and
- any manifest that exports `consumeSecretEnvelope` cannot be represented in a
  manifest fixture, so assert the value surface through the package type/source
  test instead.

#### `expected-failures.json`

- Remove deleted compatibility-positive fixtures.
- Add exact ESLint/dependency-cruiser rule names for every new negative source
  fixture.
- Add every new manifest fixture.
- Permit no duplicate path and no missing negative fixture.

#### `README.md`

Replace transition language with the final graph. It must state:

- capability-adapter has root-only exports and no runtime/provider ownership;
- `storage-postgres/broker` is an ADR-022 broker-app-only entrypoint;
- `consumeSecretEnvelope` has exactly two production consumers;
- the negative fixture set is permanent enforcement, not temporary expected
  compatibility;
- no P0-P10 transition exemptions remain; and
- every negative fixture must fail by named ESLint and dependency-cruiser
  rules, with no skip, xfail, timeout allowance, or broad ignore.

### 6.6 `packages/token-broker-client/src/__tests__/boundary-fixtures.test.ts`

Keep the exhaustive fixture runner. Add assertions that:

- every negative fixture is exactly represented;
- every valid fixture passes both tools;
- no fixture file is named for a P11 shim; and
- an intentional source under `forbidden-*` is never treated as an expected
  success.

## 7. Local container, Compose, migration, and readiness packaging

### 7.1 Hardened broker image

Create `apps/token-broker/Dockerfile` with a root repository build context.
Do not create a package-local build context that cannot resolve Yarn workspace
dependencies.

Requirements:

- multi-stage build;
- unprivileged numeric UID/GID in the final stage;
- minimal Node runtime image;
- no shell, package manager, compiler, debugger, source map upload tool, or
  development dependency in the final image;
- final filesystem owned for only the minimum read/write paths;
- `NODE_ENV=production`;
- no `CAP_SYS_PTRACE`;
- `PR_SET_DUMPABLE=0` set before Node starts;
- drop Linux capabilities in the image/Compose contract; and
- `no-new-privileges`.

Add `apps/token-broker/container-entrypoint.c` (or an equivalently named
minimal static helper) if the selected runtime image has no shell-capable
tooling that can set `PR_SET_DUMPABLE=0`. Build it in the builder stage, copy
only the static binary and runtime JavaScript into the final image, and make
it `execve` the Node process without spawning a shell.

Add `apps/token-broker/container-healthcheck.mjs` that:

- performs a bounded local request to `/readyz`;
- emits only a fixed, secret-free success/failure result;
- exits nonzero on transport failure or a non-2xx readiness response;
- does not require `curl`, `wget`, or a shell; and
- is the exact image `HEALTHCHECK` command.

Add `apps/token-broker/package.json`:

```json
"container:build": "docker build --file apps/token-broker/Dockerfile --tag ai-crew-suite/token-broker:local ../.."
```

Adjust the shell working-directory form if required so the command always
executes from the app workspace while Docker still receives the repository
root. The accepted exit gate remains
`yarn workspace @ai-crew-suite/token-broker container:build`.

Add `.dockerignore` at the repository root or prove the existing root ignore
policy is equivalent. It must exclude VCS metadata, coverage, dist caches,
session state, local secrets, environment files, and unrelated build output
without excluding workspace manifests or required PnP/build inputs.

Add an image contract test that inspects the Dockerfile and final image:

- running as non-root;
- `CapEff` has no `CAP_SYS_PTRACE`;
- no shell binary in the final image;
- `NoNewPrivileges` where supported;
- dumpability is zero for the running process;
- no source secrets or host files are copied; and
- the healthcheck command is the Node script.

### 7.2 Broker startup readiness

#### `apps/token-broker/src/main.ts`

Add deterministic:

- `/healthz`: service/process health;
- `/readyz`: exchange readiness.

The readiness decision must inspect:

- a nonempty usable provider-instance registry;
- the completed KMS startup probe;
- database/role preflight success already completed before listen;
- valid runtime composition; and
- any irreversible degraded startup condition.

For the Phase P11 gate, both routes must return a non-ready status when no
usable `ProviderInstanceConfig` exists; a healthy empty listener is prohibited.
Document the exact response shape and keep it secret-free.

Do not start listening before these checks pass. Composition tests must replace
empty registries with one valid synthetic provider instead of treating an
empty broker as ready.

#### `apps/token-broker/src/start.ts`

- retain loopback-only host as the direct local default;
- permit an explicit trusted internal bind host for the container (for example
  `TOKEN_BROKER_HOST=0.0.0.0`);
- reject wildcards outside the explicit container/development configuration;
- make readiness state immutable after successful startup unless there is a
  documented failure transition;
- keep all provider, database, KMS, and role failures before listener creation;
  and
- preserve graceful SIGINT/SIGTERM shutdown.

#### `apps/token-broker/src/__tests__/start.test.ts` and route tests

Add:

- empty provider registry fails before listen;
- `/readyz` and `/healthz` reject empty configuration;
- one usable provider produces ready 200 responses;
- canonical config failures occur before listen or any I/O beyond the
  expected validation boundary;
- container bind host is accepted only through explicit config; and
- responses contain no secret or provider credential.

#### `apps/token-broker/src/__tests__/http-startup-config.test.ts`

Create a focused parser matrix for `TOKEN_BROKER_EXPIRY_SKEW_SECONDS`:

- absent -> 30;
- 0 -> accepted;
- 1 -> accepted;
- 300 -> accepted; and
- 301, negative, fractional, signed, blank, and non-decimal -> rejected before
  readiness.

Keep the existing `packages/token-broker-runtime/src/__tests__/expiry-skew.test.ts`
runtime guard as independent defense.

### 7.3 Compose profile

Update `compose.yml` to add an optional `token-broker` service under
`profiles: [broker]`.

The broker service must:

- depend on healthy `pgvector`;
- use the hardened local image;
- use `kms-envelope-custody`;
- use the local-node provider only for this local-development profile;
- include at least one non-secret synthetic `ProviderInstanceConfig`;
- use a development-only deterministic local master key or secret-free setup
  explicitly marked non-production;
- load no real OAuth/client secret;
- not publish a host port;
- attach to an internal-only broker network;
- use only the internal DNS name `token-broker`;
- run with `no-new-privileges`;
- drop all capabilities and add none back;
- set a read-only root filesystem if the broker requires no runtime writes;
- set the Node healthcheck; and
- wait for PostgreSQL health before starting.

The `broker-network` network must be `internal: true`. In Compose, the services
that need broker access must attach to that internal network. The Compose
service broker DNS examples for `platform-backend` and `execution-worker` must
use:

```text
http://token-broker:8085
allowInsecureHttpInDev: true
```

Use 8085 consistently in container/listener, healthcheck, examples, and docs.
If the host-level direct start remains 7010, the distinction must be explicit
and tested.

P11 requires `compose.yml` to omit `ports:` from every service. Remove the
existing host publishing for Grafana, OpenTelemetry, PostgreSQL, Prometheus,
Temporal, and WireMock. Update local operator documentation and tests to use
the internal network or explicit one-off `docker compose run`/debug commands
instead of default host publication.

No default Compose service may mount a real host secret file. The only
permitted development seed reference is inline non-secret content or an
environment variable placeholder whose value is not committed.

### 7.4 One-command startup

Update root `package.json` with:

- `"broker:dev-up": "docker compose --profile broker up"`; and
- optionally `"broker:dev-down": "docker compose --profile broker down"`.

Do not add a startup script that bypasses the broker profile or starts a second
broker implementation. Verify both:

```sh
docker compose --profile broker up
yarn broker:dev-up
```

resolve to the same service definition.

### 7.5 Non-secret seed examples

Add:

- `apps/token-broker/examples/service-credential-seed.env-var.example.json`;
  and
- `apps/token-broker/examples/service-credential-seed.secret-file.example.json`.

Use the exact runtime schema. If the current `kind: 'environment'` and
`kind: 'file'` spellings do not satisfy the P11 requirement literally, update
`apps/token-broker/src/service-credential-seed.ts` and its tests to canonical
`kind: 'envVar'` and `kind: 'secretFile'` spellings. Migrate all internal
callers in the same change and reject obsolete spellings; do not silently
support both indefinitely.

Requirements for both examples:

- side by side and complete;
- obvious non-secret placeholder values;
- valid tenant/provider/destination/scope shapes;
- no actual credential, client secret, OAuth token, database URL, or private
  key;
- `secretFile` points to a mounted operator path in the example but Compose
  mounts no host file by default; and
- tests verify examples parse with no real secret and are not mounted by
  `compose.yml`.

### 7.6 Migration and PostgreSQL-role preflight

Create `scripts/token-broker-postgres-preflight.mjs`.

The script must:

- accept explicit admin, `app_runtime`, and `token_broker` connection
  references;
- refuse ambiguous/default credential-bearing URLs in non-test automation;
- apply or inspect the storage migrations separately from
  `apps/token-broker/migrations/`;
- prove the storage-only/external mode has no broker custody tables;
- prove the broker-custody mode has the required broker tables, forced RLS,
  migration ledger, functions, and grants;
- verify `app_runtime` has no custody-table privilege;
- verify `token_broker` has the exact required read/write/delete matrix;
- verify inherited role membership cannot smuggle a forbidden grant;
- verify the broker role is not superuser, bypass-RLS, createdb, createrole,
  replication, or inherited-role privileged;
- emit actionable, secret-free diagnostics naming the missing migration,
  relation, role, grant, or scope;
- direct the operator to the exact migration or role-repair command; and
- exit nonzero on any mismatch.

Add root package scripts:

```json
"broker:db-preflight": "node scripts/token-broker-postgres-preflight.mjs"
```

Tests for the script must cover:

- healthy two-role state;
- missing `app_runtime`;
- missing `token_broker`;
- mis-scoped custody grant;
- inherited privilege;
- missing broker migration;
- broker migration applied in storage-only mode;
- missing/disabled RLS;
- actionable remediation text; and
- secret-bearing URL redaction.

Add a test-only fresh-database harness rather than relying on a developer's
preexisting database state.

### 7.7 PostgreSQL/SQL/RLS integration coverage

Extend
`apps/token-broker/src/__tests__/postgres-custody.integration.test.ts` and any
focused `packages/storage-postgres` integration suite to cover:

- storage-only fresh database migrated twice and no custody tables;
- custody fresh database migrated twice and exact broker tables;
- encrypted write/read with tenant RLS;
- refresh concurrency and generation fencing;
- KEK rotation candidate selection;
- canonical rewrap convergence and partial rewrap recovery;
- revoke and pending upstream-revocation recovery;
- offboarding/deletion;
- encrypted restore/PITR simulation;
- no cross-tenant read/update/delete; and
- `app_runtime` denied while `token_broker` succeeds.

The final PG commands must set `RUN_PG_TESTS=1`; a skipped PG gate is not a
passing release gate. Do not count a `describe.skipIf` as evidence unless the
P11 command explicitly supplies the required URLs and the suite reports all
PG tests executed.

### 7.8 Compose/readiness validation test

Add one Phase P11 composition test, for example
`apps/token-broker/src/__tests__/p11-compose-readiness.test.ts`, that:

- parses the committed `compose.yml`;
- asserts zero `ports:` entries globally;
- asserts no real host secret file mount;
- asserts the broker profile and `internal: true` network;
- asserts `pgvector` healthy dependency;
- asserts dropped capabilities and `no-new-privileges`;
- asserts the container healthcheck calls `/readyz` through Node;
- asserts zero empty-provider ready responses;
- asserts `http://token-broker:8085` and
  `allowInsecureHttpInDev: true` examples for both control plane and worker;
- asserts `envVar` and `secretFile` examples;
- invokes the preflight script's validation contract for both roles; and
- reads only committed fixtures, never developer environment secrets.

## 8. Startup diagnostics and operator behavior

P11 must add or retain tests for actionable startup diagnostics:

- missing optional external SDK peer:
  - include the exact package name;
  - include a focused install command;
  - never leak a raw stack or module path as the only guidance.
- invalid KMS configuration:
  - identify the exact key/provider/version/algorithm field;
  - identify the validation or preflight action;
  - never include key material.
- missing/mis-scoped PostgreSQL role grant:
  - identify `app_runtime` or `token_broker`, relation, and grant direction;
  - point to the migration/preflight command;
  - never contain the database URL or password.

Update the relevant package/app README and the central P11 operations document
to use the exact diagnostic classifications asserted by tests.

## 9. P11 documentation and compliance work

### 9.1 Package and application READMEs

Update:

- `packages/capability-adapter/README.md`;
- `packages/workflow-core/README.md`;
- `packages/token-broker-client/README.md`;
- `packages/storage-postgres/README.md`;
- every existing `packages/token-broker-external-*/README.md`;
- `apps/token-broker/README.md`;
- `apps/execution-worker/README.md`;
- `plugins/platform-backend/README.md`; and
- `plugins/platform/README.md`.

Create missing package READMEs:

- `packages/token-broker-runtime/README.md`;
- `packages/token-broker-providers/README.md`;
- `packages/token-broker-kms-testkit/README.md`;
- `packages/token-broker-kms-aws/README.md`;
- `packages/token-broker-kms-gcp/README.md`; and
- `packages/token-broker-kms-azure/README.md`.

Each applicable README must distinguish:

- client, runtime, provider, KMS, external adapter, storage, app, worker, and
  plugin ownership;
- supported custody modes;
- implemented route/feature behavior;
- planned behavior, if mentioned at all;
- package export roots;
- operator-required configuration/deployment responsibilities; and
- exact startup diagnostics and installation/preflight actions.

Remove outdated claims that P5/P9/P10 behavior is still later or planned.
No README may present an unimplemented endpoint or response as operational.

### 9.2 Central KEK rotation, rewrap, and DR runbook

Create
`docs/guides/TOKEN_BROKER_KEK_ROTATION_REWRAP_AND_DR.md`.

It must document only verified behavior for:

- activation and provider/version checks;
- startup KEK probe;
- authenticated
  `POST /internal/v1/admin/credentials/rewrap`;
- exact implemented request/response shape;
- idempotent repeated rewrap;
- partial rewrap convergence;
- zero `remainingDeprecatedCount` before deletion scheduling;
- PITR restore drill;
- PITR and KMS key-version retention alignment;
- `safeToDeleteAfterUtc`;
- rollback and outage behavior;
- unavailable/disabled/scheduled-for-deletion key behavior;
- recovery without enabling unsafe historical keys; and
- evidence retained for the operation.

The runbook must state that it does not describe a planned endpoint and must
not mention a route, flag, or response shape not exercised by a P11 test.

### 9.3 Audit HMAC key rotation runbook

Create
`docs/guides/TOKEN_BROKER_AUDIT_HMAC_KEY_ROTATION.md`.

It must:

- call out the operator-owned `tenantAuditHmacKey` concept and the implemented
  `TOKEN_BROKER_AUDIT_HMAC_KEY_VERSION`/
  `TOKEN_BROKER_AUDIT_HMAC_KEY_BASE64` injection boundary;
- activate a new key version in the operator secret store/KMS;
- atomically freeze the matching explicit `auditHmacKeyVersion` on new audit
  events;
- retain old key verification only for historical verification/reconciliation;
- verify new principal attribution and audit records use the active version;
- retire old material only after the documented retention/drill window;
- prohibit raw `tenantAuditHmacKey` and key material in `app-config.yaml`;
- require keyed
  `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)`;
- require non-PII canonical principal attribution;
- require scrubbing of raw `providerAccountId`, email, raw `entityRef`,
  sensitive ticket descriptions, and operator PII; and
- trace rotation, fail-closed audit, append-only intake, and WORM
  acknowledgment only to ADR-008, RFC-004, REQ-012, and REQ-013. RFC-007 is
  not an audit authority.

### 9.4 Six-layer erasure and offboarding model

Create or update
`docs/implementation/TOKEN_BROKER_OPERATIONS_AND_COMPLIANCE.md`.

It must explicitly distinguish all six layers:

1. hard deletion of live custody-store rows, including
   `credential_payloads`, `connections`, and `oauth_consents`;
2. upstream provider grant revocation for every grant;
3. short-lived access-token TTL expiry;
4. recoverable PostgreSQL PITR copies within the operator retention window;
5. cryptographic erasure after KEK retirement/deletion and only after
   `safeToDeleteAfterUtc`; and
6. retained non-PII audit records under ADR-008.

Every offboarding, revoke, erasure, compliance, API-response, README, and
runbook statement must say that live deletion is not complete erasure. No
statement may claim complete erasure while recoverable PITR copies remain or
an upstream grant is unrevoked/unresolved.

Add documentation-consistency tests that fail on:

- `complete erasure` used as a success claim;
- live-row deletion presented as complete deletion;
- operator retention/deletion omitted;
- obsolete custody modes; or
- a P11 runbook response shape that differs from the implemented route test.

### 9.5 Shared-responsibility matrix

The central operations/compliance document must contain a matrix covering:

- RLS;
- HSM/KMS custody;
- FIPS-capable HSM/KMS operation;
- key administration;
- key availability;
- regulated mode;
- workload identity;
- redaction;
- non-PII audit;
- scope ceilings;
- offboarding;
- vendor revocation;
- BAAs/DPAs;
- retention;
- WORM/SIEM;
- PITR; and
- regional deployment.

Every row must carry one or more explicit statuses:

1. **currently implemented**;
2. **planned**;
3. **operator-required**; or
4. **dependent on the deployed hosting/KMS/governance environment**.

The matrix must:

- assign FIPS-capable HSM/KMS operation, key administration, and key
  availability to the operator;
- distinguish software exact-origin and region-ceiling enforcement at broker
  routing boundaries from operator responsibility for infrastructure region
  placement, residency, DPAs/BAAs, and upstream deletion/retention;
- say routing controls cannot attest to or substitute for infrastructure or
  contractual guarantees; and
- retain the exact **Designed-For Regulated Deployments** framing without a
  certification claim.

### 9.6 ADR and protocol documentation preservation

Do not amend ADR-022 or ADR-026. Update references where needed to:

- point to `@ai-crew-suite/storage-postgres/broker`;
- name `apps/token-broker/migrations/` as custody-migration owner;
- use only supported custody modes; and
- remove capability-adapter broker compatibility references.

`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md` is a frozen
protocol reference. It may be updated only for correction/cleanup that does not
change settled wire semantics; otherwise leave it unchanged and place P11
operations guidance in the new documents.

## 10. File-by-file implementation inventory

### 10.1 Existing files to edit

| File | P11 action |
| --- | --- |
| `packages/capability-adapter/package.json` | Root-only export, remove runtime dependency |
| `packages/capability-adapter/src/index.ts` | Remove compatibility client re-export |
| `packages/capability-adapter/src/safe-execution.ts` | Consume envelope from workflow-core |
| `packages/capability-adapter/README.md` | Remove broker compatibility ownership |
| `packages/workflow-core/src/governance/broker-contracts.ts` | Remove P0/P1/P3 compatibility and preserve consumer contracts |
| `packages/workflow-core/src/__tests__/broker-contracts.test.ts` | Replace compatibility-retention test with final-surface test |
| `packages/workflow-core/src/__tests__/broker-contracts.type-test.ts` | Move client/runtime types to owners |
| `packages/token-broker-client/src/index.ts` | Remove `consumeSecretEnvelope` re-export |
| `packages/token-broker-client/src/contracts.ts` | Own public client wire/port/binding types |
| `packages/token-broker-client/src/__tests__/package-boundaries.test.ts` | Final root-only/manifest/DAG assertions |
| `packages/token-broker-client/src/__tests__/boundary-fixtures.test.ts` | Final permanent fixture enforcement |
| `packages/token-broker-client/src/__tests__/wire-lease.type-test.ts` | Remove client secret consumption |
| `packages/token-broker-external-testkit/src/index.ts` | Remove direct envelope consumption |
| `packages/token-broker-external-aws/src/config.ts` | Remove P10 config aliases if caller-free |
| `packages/token-broker-external-gcp/src/config.ts` | Remove P10 loader alias if caller-free |
| `packages/token-broker-external-gcp/src/bundle.ts` | Remove P10 options alias |
| `packages/token-broker-external-aws/src/__tests__/*.ts` | Remove compatibility config/envelope paths |
| `packages/token-broker-external-gcp/src/__tests__/*.ts` | Remove obsolete alias acceptance |
| `packages/token-broker-external-vault/src/__tests__/*.ts` | Stop direct secret projection |
| `packages/token-broker-runtime/src/contracts/storage.ts` | Remove compatibility rewrap method |
| `packages/storage-postgres/src/broker.ts` | Remove compatibility rewrap methods |
| `packages/storage-postgres/src/w04.ts` | Remove legacy consent methods |
| `packages/storage-postgres/src/__tests__/broker-envelope.test.ts` | Test canonical candidate/CAS rewrap |
| `packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts` | Remove legacy consent method tests |
| `apps/token-broker/package.json` | Add `container:build` |
| `apps/token-broker/src/main.ts` | Remove app alias; canonical consent and readiness |
| `apps/token-broker/src/wire-lease.ts` | Client-owned wire type, workflow-owned consumer |
| `apps/token-broker/src/start.ts` | Explicit container host/readiness/startup behavior |
| `apps/token-broker/src/credential-rewrap.ts` | Verify canonical CAS only |
| `apps/token-broker/src/service-credential-seed.ts` | Canonical env-var/secret-file references |
| `apps/token-broker/src/__tests__/main.test.ts` | Canonical app factory and consent fake |
| `apps/token-broker/src/__tests__/start.test.ts` | Readiness/expiry/empty-provider/startup diagnostics |
| `apps/token-broker/src/__tests__/postgres-custody.integration.test.ts` | Final fresh-DB/SQL/RLS/recovery coverage |
| `apps/token-broker/src/__tests__/service-credential-seed.test.ts` | Env-var/secret-file schema and no-secret checks |
| `apps/token-broker/README.md` | Container, readiness, preflight, runbooks, compliance framing |
| `apps/execution-worker/README.md` | Remove compatibility-subpath references |
| `plugins/platform-backend/src/token-broker-config.ts` | Remove `connectionLookupUrl` |
| `plugins/platform-backend/config.d.ts` | Remove legacy key |
| `plugins/platform-backend/src/__tests__/token-broker-config.test.ts` | Legacy key rejection |
| `plugins/platform-backend/src/routes/connections-routes.ts` | Canonical callback consent flow |
| `plugins/platform-backend/src/routes/__tests__/connections-routes.test.ts` | Canonical callback behavior |
| `plugins/platform-backend/README.md` | Final internal client boundary |
| `plugins/platform/README.md` | Final implemented status/controls |
| `tests/release-gates/behavioral-gates.test.mjs` | Canonical app/runtime imports |
| `eslint.config.mjs` | Remove P11 exceptions, enforce final graph/type safety |
| `.dependency-cruiser.cjs` | Remove shim allow, harden permanent graph |
| `scripts/check-token-broker-package-boundaries.mjs` | Close capability export/dependency |
| `tests/architecture/token-broker/` | Permanent positive/negative package graph |
| `compose.yml` | Broker profile, internal network, zero ports/mounts, healthcheck |
| `package.json` | Broker startup/preflight scripts and unchanged canonical depcruise |
| `tsconfig.json` | Verify all live workspaces remain referenced; no P11-only reference |

Root `tsconfig.json` should require no deletion because P11 removes files
inside the still-live capability-adapter project. If an implementation adds a
new workspace, add its reference and evidence; P11 does not otherwise create a
new package.

Root `package.json` must continue to include every P0-P10 package source in
`depcruise`; P11 removes no package, so the package list should not shrink.

### 10.2 Existing files to delete

- `packages/capability-adapter/src/broker/index.ts`;
- `packages/capability-adapter/src/broker-client.ts`;
- `packages/capability-adapter/src/__tests__/broker.test.ts`;
- `packages/capability-adapter/src/__tests__/broker-client.test.ts`; and
- `tests/architecture/token-broker/valid/broker-shim-imports-runtime.ts`.

Delete no broker storage implementation, broker migration, runtime contract, or
ADR-022/ADR-026 artifact.

### 10.3 New files

P11 adds only the implementation, packaging, tests, and documentation below:

- `apps/token-broker/Dockerfile`;
- `apps/token-broker/container-entrypoint.c` (or the equivalent minimal
  dumpability helper);
- `apps/token-broker/container-healthcheck.mjs`;
- `apps/token-broker/examples/service-credential-seed.env-var.example.json`;
- `apps/token-broker/examples/service-credential-seed.secret-file.example.json`;
- `apps/token-broker/src/__tests__/p11-compose-readiness.test.ts`;
- `apps/token-broker/src/__tests__/http-startup-config.test.ts`;
- `apps/token-broker/src/__tests__/p11-container-contract.test.ts`;
- `scripts/token-broker-postgres-preflight.mjs`;
- `scripts/__tests__/token-broker-postgres-preflight.test.mjs`;
- `docs/guides/TOKEN_BROKER_KEK_ROTATION_REWRAP_AND_DR.md`;
- `docs/guides/TOKEN_BROKER_AUDIT_HMAC_KEY_ROTATION.md`;
- `docs/implementation/TOKEN_BROKER_OPERATIONS_AND_COMPLIANCE.md`;
- package READMEs listed in Section 9.1; and
- all exact new architecture fixtures listed in Section 6.5.

If the repository's test runner requires TypeScript rather than `.mjs` for the
preflight script test, use the existing test convention, but keep the
production preflight command as Node JavaScript.

## 11. Step-by-step execution order

### Step 1: Freeze the final consumer ownership

1. Inventory all callers with the searches in Section 12.
2. Migrate `safe-execution.ts` and `wire-lease.ts` imports.
3. Remove external/testkit envelope consumers.
4. Add final consumer-isolation lint/architecture fixtures.
5. Run focused workflow/client/capability/client-external tests.

### Step 2: Remove capability-adapter compatibility

1. Remove the broker-client root re-export and test.
2. Remove the broker directory and test.
3. Close the manifest export and remove runtime dependency.
4. Update release-gate import.
5. Remove capability shim exceptions from ESLint, dependency-cruiser, and the
   boundary script.
6. Update architecture fixtures and run the package-boundary suite.

### Step 3: Remove workflow-core and client compatibility types

1. Migrate client/public callers to token-broker-client-owned types.
2. Migrate runtime/storage callers to token-broker-runtime-owned private types.
3. Remove P0 string factory overload and P1/P3 declarations.
4. Invert workflow-core compatibility-retention tests.
5. Run workflow/client/runtime type tests.

### Step 4: Remove storage and app aliases

1. Migrate reauth and callback consent lookup to canonical consent behavior.
2. Remove legacy `OAuthConsentFlowStore` methods and test doubles.
3. Move rewrap tests to candidate/CAS.
4. Remove storage rewrap aliases and runtime interface member.
5. Remove `createTokenBrokerApp`.
6. Remove `connectionLookupUrl`.
7. Remove caller-free P10 alias spellings.
8. Run focused storage, broker app, and backend tests.

### Step 5: Convert architecture policy to permanent enforcement

1. Update ESLint, dependency-cruiser, and boundary checker.
2. Update manifests and package-boundary tests.
3. Rewrite valid/forbidden fixtures and `expected-failures.json`.
4. Rewrite architecture README.
5. Run the architecture fixture suite, lint, and depcruise.

### Step 6: Add readiness and startup validation

1. Add provider-aware `/readyz`/`/healthz` behavior.
2. Add explicit container host configuration.
3. Add startup expiry-skew matrix.
4. Add diagnostics tests.
5. Run broker app tests.

### Step 7: Add container and Compose packaging

1. Build the hardened Dockerfile/entrypoint/healthcheck.
2. Add package `container:build`.
3. Add the broker profile/internal network.
4. Remove all host `ports:` and default secret mounts.
5. Add seed examples and root startup scripts.
6. Run the image-contract and Compose/readiness tests.

### Step 8: Add PostgreSQL preflight and full integration

1. Add the two-mode preflight script and tests.
2. Add/extend fresh-database migration tests.
3. Extend SQL/RLS encrypted/recovery/rewrap/offboarding tests.
4. Run the PG suite with explicit `RUN_PG_TESTS=1`.
5. Run the preflight against fresh role databases.

### Step 9: Complete operations and compliance documentation

1. Update all token-broker package/app/plugin READMEs.
2. Add KEK/rewrap/DR and audit-HMAC rotation runbooks.
3. Add the six-layer erasure and shared-responsibility matrix.
4. Reconcile every documented route, flag, response, and status with tests.
5. Add documentation consistency checks.

### Step 10: Run the complete P11 exit gate

Run all focused commands first, then Section 13 exactly. Do not release if a
negative fixture is skipped, a PG suite is skipped, a healthcheck is ignored,
or a documentation claim is untested.

## 12. Exact search-and-removal checks

Run these from the repository root after implementation. Every command that
expects zero output must produce zero output; intentional negative fixture hits
must be listed separately and must never be accepted in production roots.

### 12.1 Removed capability compatibility

```sh
rg -n \
  "@ai-crew-suite/capability-adapter/broker|capability-adapter/src/broker|dist/broker/index|broker-client\\.js" \
  . \
  --glob '!PHASE_*.md' \
  --glob '!TOKEN_BROKER_ANALYSIS*.md' \
  --glob '!TOKEN_BROKER_REFACTOR_PHASING_PLAN.md' \
  --glob '!yarn.lock'
```

Expected zero hits outside intentionally named forbidden fixtures. The
forbidden fixture must be in `forbidden-deep-paths/` or
`forbidden-imports/`, registered in `expected-failures.json`.

### 12.2 Closed capability manifest and dependency

```sh
rg -n '"./broker"|@ai-crew-suite/token-broker-runtime' \
  packages/capability-adapter/package.json \
  packages/capability-adapter/src
```

Expected zero.

### 12.3 Removed workflow private compatibility

```sh
rg -n \
  "TokenBrokerWireLease|ConnectionBindingMetadata|ConnectionMetadata|EncryptedCredentialRecord|CredentialStore|CredentialExchangeAdapter|KeyContext|KekWrapAlgorithm|KeyReference|WrapKeyInput|UnwrapKeyInput|RewrapKeyInput|KeyHealthRequest|KeyHealth|KeyProtectionProvider|ExternalSecretResolver|ConnectionBindingPort|ConnectionManagementPort|ExternalConsentPort|ExternalBrokerBundleV1" \
  packages/workflow-core/src/governance/broker-contracts.ts
```

Only a consumer-safe `ConnectionStatus` shape, if retained inline for public
summaries, may legitimately prevent a literal zero match for that one name.
All private/client names in the command must otherwise be absent.

```sh
rg -n "@deprecated|p0-legacy-synthetic|Phase P11|P11|compatib" \
  packages/workflow-core/src/governance/broker-contracts.ts
```

Expected zero.

### 12.4 Secret-envelope consumer isolation

```sh
rg -l "consumeSecretEnvelope" \
  packages apps plugins tests \
  --glob '*.{ts,tsx,mjs,js}' \
  --glob '!**/dist/**' \
  | sort
```

Expected:

```text
apps/token-broker/src/wire-lease.ts
packages/capability-adapter/src/safe-execution.ts
```

The workflow-core implementation itself is outside this expected consumer list
only because it is the owner; if this command is run on `packages` without
exclusion it returns
`packages/workflow-core/src/governance/broker-contracts.ts` as the third file.
No adapter testkit, external adapter, release gate, workflow, client, plugin,
or worker is permitted.

```sh
rg -n "consumeSecretEnvelope" packages/token-broker-client
```

Expected zero.

### 12.5 Removed app/config/storage compatibility

```sh
rg -n \
  "createTokenBrokerApp|connectionLookupUrl|baseFromLookupUrl|legacyWarningEmitted" \
  apps packages plugins tests \
  --glob '!**/dist/**'
```

Expected zero outside planning/history documents and intentional forbidden
fixtures.

```sh
rg -n \
  "\\.(get|claim|complete|fail)\\(|\\b(get|claim|complete|fail)\\??\\(" \
  packages/storage-postgres/src/w04.ts \
  plugins/platform-backend/src/routes/connections-routes.ts \
  apps/token-broker/src \
  packages/storage-postgres/src/__tests__/oauth-consent-state.test.ts \
  apps/token-broker/src/__tests__/postgres-custody.integration.test.ts
```

Inspect every hit and ensure it is not an `OAuthConsentFlowStore` legacy
method. Canonical names must be `getByConsentId`, `claimByConsentId`,
`completeByConsentId`, and `failByConsentId`.

```sh
rg -n "rewrapCredentialSecret|rewrapSecret" \
  packages apps plugins tests \
  --glob '!**/dist/**' \
  --glob '!PHASE_*.md' \
  --glob '!TOKEN_BROKER_*.md'
```

Expected zero for storage method definitions/callers. Descriptive documentation
may continue to use the verb "rewrap", but not the removed API name.

### 12.6 P10 alias cleanup

```sh
rg -n \
  "cloudAccountScope|GcpExternalBrokerBundleOptions|\\bloadSdk\\b" \
  packages/token-broker-external-aws packages/token-broker-external-gcp \
  apps plugins tests \
  --glob '!**/dist/**'
```

Expected zero outside an intentional rejection test or documentation of the
removed spelling.

### 12.7 Removed P11 transition exemptions

```sh
rg -n \
  "capabilityBrokerP11ShimRules|capability-broker-shim|capability-broker-compat-tests|P11 shim|exact P11 shim|pathNot:.*capability-adapter/src/broker|storage-postgres-broker-private-compatibility" \
  eslint.config.mjs \
  .dependency-cruiser.cjs \
  scripts/check-token-broker-package-boundaries.mjs \
  packages/token-broker-client/src/__tests__/package-boundaries.test.ts \
  tests/architecture/token-broker
```

Expected zero. Permanent `broker-storage-subpath-allowlist` hits are expected
in a separate search and must remain.

```sh
rg -n "broker-storage-subpath-allowlist" \
  .dependency-cruiser.cjs tests/architecture/token-broker
```

Expected only the permanent ADR-022 rule and its exact negative-fixture
expectations.

### 12.8 Deprecated/legacy scan for token-broker code

```sh
rg -n "@deprecated|Remove in P11|P11 compatibility|P1 legacy|P3 compatibility" \
  packages/capability-adapter \
  packages/workflow-core \
  packages/token-broker-client \
  packages/token-broker-runtime \
  packages/token-broker-providers \
  packages/token-broker-kms-* \
  packages/token-broker-external-* \
  packages/storage-postgres \
  apps/token-broker \
  apps/execution-worker \
  plugins/platform-backend \
  plugins/platform \
  tests/architecture/token-broker \
  tests/release-gates \
  eslint.config.mjs \
  .dependency-cruiser.cjs \
  scripts/check-token-broker-package-boundaries.mjs \
  --glob '!**/dist/**'
```

Expected zero for P11-bound compatibility. Review any unrelated token-broker
result; do not delete unrelated deprecations without a P11 trace.

### 12.9 Custody modes, secret redaction, and docs

```sh
rg -n \
  "'ephemeral'|\"ephemeral\"|SOC-2|HIPAA|FINRA|complete erasure" \
  apps packages plugins docs README.md app-config*.yaml compose.yml \
  --glob '!**/dist/**' \
  --glob '!PHASE_*.md' \
  --glob '!TOKEN_BROKER_REFACTOR_PHASING_PLAN.md'
```

Review rather than blindly require zero:

- HIPAA/FINRA/SOC-2 may appear only to state that no certification is claimed;
- `'ephemeral'` may appear only in negative tests; and
- "complete erasure" may appear only in prohibited-claim warnings and tests.

```sh
rg -n \
  "accessToken|refreshToken|authorizationCode|clientSecret|privateKey|BEGIN .*PRIVATE KEY" \
  apps/token-broker/examples \
  apps/token-broker/README.md \
  docs/implementation/TOKEN_BROKER_OPERATIONS_AND_COMPLIANCE.md \
  docs/guides/TOKEN_BROKER_*.md \
  compose.yml
```

Any hit in an example must be a symbol name or placeholder without a real
value. Add canary/entropy tests; visual inspection alone is insufficient.

### 12.10 Zero type assertions and `any`

Use ESLint as authoritative for the exact AST:

```sh
yarn lint --force
```

Also run diagnostic scans:

```sh
rg -n "(:|<)\\s*any\\b|\\bas\\s+any\\b|\\bas\\s+unknown\\s+as\\b" \
  packages/capability-adapter/src \
  packages/workflow-core/src/governance \
  packages/token-broker-client/src \
  packages/token-broker-runtime/src \
  packages/token-broker-providers/src \
  packages/token-broker-kms-*/src \
  packages/token-broker-external-*/src \
  packages/storage-postgres/src/broker.ts \
  packages/storage-postgres/src/w04.ts \
  apps/token-broker/src \
  apps/execution-worker/src \
  plugins/platform-backend/src/token-broker-config.ts \
  tests/architecture/token-broker \
  --glob '*.{ts,tsx}'
```

Expected zero in the P0-P11 token-broker deliverable scope. Because `as`
expressions in comments can include prose, do not use a broad literal `rg`
alone to infer an AST failure; the ESLint restricted-syntax rules are the
release authority.

## 13. Exact test and exit verification commands

Run focused checks in implementation order, including:

```sh
yarn workspace @ai-crew-suite/workflow-core test:unit
yarn workspace @ai-crew-suite/token-broker-client test:unit
yarn workspace @ai-crew-suite/capability-adapter test:unit
yarn workspace @ai-crew-suite/token-broker-runtime test:unit
yarn workspace @ai-crew-suite/token-broker-providers test:unit
yarn workspace @ai-crew-suite/token-broker-external-testkit test:unit
yarn workspace @ai-crew-suite/token-broker-external-oidc test:unit
yarn workspace @ai-crew-suite/token-broker-external-vault test:unit
yarn workspace @ai-crew-suite/token-broker-external-aws test:unit
yarn workspace @ai-crew-suite/token-broker-external-gcp test:unit
yarn workspace @ai-crew-suite/token-broker-external-azure test:unit
yarn workspace @ai-crew-suite/storage-postgres test:unit
yarn workspace @ai-crew-suite/token-broker test:unit
yarn workspace @ai-crew-suite/plugin-platform-backend test:unit
yarn workspace @ai-crew-suite/execution-worker test:unit
```

Run the fresh PostgreSQL suites with explicit role URLs:

```sh
RUN_PG_TESTS=1 \
PG_TEST_ADMIN_URL='postgres://...' \
PG_TEST_APP_URL='postgres://app_runtime:...' \
PG_TEST_BROKER_URL='postgres://token_broker:...' \
yarn workspace @ai-crew-suite/storage-postgres test:unit

RUN_PG_TESTS=1 \
PG_TEST_ADMIN_URL='postgres://...' \
PG_TEST_APP_URL='postgres://app_runtime:...' \
PG_TEST_BROKER_URL='postgres://token_broker:...' \
yarn workspace @ai-crew-suite/token-broker test:unit
```

The URLs above are command placeholders only and must not be committed.
The implementing engineer must supply ephemeral test database credentials.
The final command output must show that the PG suites ran, not that they were
skipped.

Run preflight:

```sh
yarn broker:db-preflight
```

Run container and Compose validation:

```sh
yarn workspace @ai-crew-suite/token-broker container:build
docker compose --profile broker config
docker compose --profile broker up --wait
docker compose --profile broker ps
docker compose --profile broker down
```

Verify the equivalent root startup script:

```sh
yarn broker:dev-up
```

For the final gate, stop the local profile after verification.

Run the full repository exit gate in this order:

```sh
yarn typecheck --force
yarn test:unit --force
yarn lint --force
yarn depcruise
node scripts/check-token-broker-package-boundaries.mjs
git diff --check
```

The `depcruise` root script must run both dependency-cruiser and the package
boundary script. Running the boundary script independently after
`yarn depcruise` is intentional final evidence.

Additional P11 exit assertions:

- the hardened image builds with the exact root-context script;
- Compose has zero `ports:` entries and zero real host secret mounts;
- the broker profile becomes ready only with a usable provider;
- `/readyz` and `/healthz` reject an empty provider registry;
- internal DNS examples resolve `http://token-broker:8085` with
  `allowInsecureHttpInDev: true` for platform-backend and execution-worker;
- both storage-only and broker-custody fresh-database migration suites pass;
- app/broker role preflight passes and all negative role/migration cases fail;
- the P11 encrypted read, refresh, rotation, rewrap, revoke, recovery, and
  RLS matrix runs;
- `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` accepts the default/0-300 range and
  rejects 301 and malformed values before readiness;
- no P0-P10 transition exemption remains;
- every architecture negative fixture fails with the named rules;
- no negative fixture is skipped/xfailed/timeout-exempt;
- no final API/readme/runbook mismatch remains;
- no unsupported certification claim remains;
- every shared-responsibility row has an explicit status; and
- every final search in Section 12 has only its stated result.

## 14. Definition of done

Phase P11 is complete only when:

1. `@ai-crew-suite/capability-adapter` is root-only and has no runtime
   dependency, source, shim, or compatibility test;
2. workflow-core exports only the retained consumer/secret redaction surface;
3. client-owned public types live only in token-broker-client and runtime-owned
   broker-private types live only in token-broker-runtime;
4. `consumeSecretEnvelope` is exported only by workflow-core and used in
   exactly the two approved production files;
5. all app/config/storage aliases and stale class-instantiation compatibility
   tests are gone;
6. ADR-022 storage and ADR-026 migration ownership remain unchanged;
7. all P11 architecture fixtures enforce the final graph with zero transition
   exemptions;
8. the hardened broker image and optional Compose profile are operational,
   internal-only, non-published, and secret-free by default;
9. both migration modes, both PostgreSQL roles, and the SQL/RLS lifecycle are
   verified against fresh databases;
10. readiness cannot falsely succeed without a provider;
11. package and operator documentation accurately reflects implemented
    controls, six-layer erasure, KEK/audit-key rotation, DR, and shared
    responsibility;
12. the complete repository has zero release-relevant `any`/assertion/type
    boundary violations and zero leaked secret redaction regressions; and
13. every command in Section 13 exits successfully, including
    `git diff --check`.
