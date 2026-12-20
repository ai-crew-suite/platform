# Token Broker Refactor Phasing Plan

## Purpose

This document is the standalone, executable working plan for the Token Broker
refactor. It expands the 12-phase migration from
`TOKEN_BROKER_ANALYSIS_REVIEW.md` while preserving every checklist item from
`TOKEN_BROKER_ANALYSIS.md` §4.6.

No phase starts until its entry prerequisite and all earlier exit gates are
complete. No phase exits with skipped negative tests, expected failures, or a
success-shaped fallback.

## Target package dependency and boundary summary

- **`packages/workflow-core`**
  - May export only consumer-facing token-broker contracts:
    `TokenBroker`, `CredentialIntent`, `CredentialLease`, `SecretEnvelope`,
    `CustodyMode`, and structured denial/reauth result types.
  - Must not own or export broker-private storage, KMS, or provider contracts,
    including `CredentialStore`, encrypted credential/generation-fence record
    types, `KeyProtectionProvider`, the expanded `KeyContext`
    (`tenantId`, `connectionId`, `principalKind`, `principalId`,
    `providerInstanceId`, `purpose`, `generation`),
    `BrokerCredentialProvider`, provider grant/refresh types, or callback
    custody types (ADR-021, ADR-024, ADR-025).

- **`packages/token-broker-client`**
  - Owns public broker wire DTOs, HTTP transport clients, lease rehydration,
    safe public OAuth authorization helpers, external-broker ports, and
    Backstage/worker extension seams.
  - Must follow the strict package DAG: it depends only on
    `@ai-crew-suite/workflow-core`. It shall never depend on
    `@ai-crew-suite/token-broker-runtime`,
    `@ai-crew-suite/token-broker-providers`, or `apps/token-broker`.
    `.dependency-cruiser.cjs` and `eslint-plugin-boundaries` shall reject every
    forbidden source import and package-manifest edge.
  - Exports only fixed ports and contracts plus the zero-SDK implementations:
    `LocalNodeCryptoKeyProvider`, REST `VaultTransitKeyProtectionProvider`,
    the OIDC/RFC 8693 `fetch` client, and the Vault/OpenBao REST resolver.
    Vendor-SDK implementations are prohibited here.
  - Has no `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` packages in
    `dependencies` or `peerDependencies`.
  - May depend on `packages/workflow-core`.
  - Must not import `pg`, `node:crypto` KEK primitives, broker runtime/provider
    implementations, PostgreSQL custody code, Express routes, or
    `apps/token-broker`.

- **`packages/token-broker-runtime`**
  - Owns the framework-neutral broker engine, provider registry,
    `BrokerCredentialProvider` and custody ports, refresh coordination,
    generation fencing, envelope orchestration, and KMS adapter contracts.
  - Must follow the strict package DAG: it depends only on
    `@ai-crew-suite/workflow-core`. It shall never depend on
    `@ai-crew-suite/token-broker-client`,
    `@ai-crew-suite/token-broker-providers`, or `apps/token-broker`.
    `.dependency-cruiser.cjs` and `eslint-plugin-boundaries` shall reject every
    forbidden source import and package-manifest edge.
  - Owns broker-private contracts, including `CredentialStore`, encrypted
    credential/generation-fence record types, `KeyProtectionProvider`, the
    expanded `KeyContext` tuple, `BrokerCredentialProvider`, provider
    grant/refresh types, and callback custody types. Any temporary
    compatibility re-export from `workflow-core` must be explicitly deprecated
    and is removed in Phase P11.
  - Exports only fixed ports and contracts plus the zero-SDK implementations:
    `LocalNodeCryptoKeyProvider`, REST `VaultTransitKeyProtectionProvider`,
    the OIDC/RFC 8693 `fetch` client, and the Vault/OpenBao REST resolver.
    Vendor-SDK implementations are prohibited here.
  - Has no `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` packages in
    `dependencies` or `peerDependencies`.
  - Must not import `express`, `pg`, Backstage, `apps/execution-worker`, or
    `apps/token-broker`.

- **Vendor SDK adapter packages**
  - Package AWS, GCP, and Azure SDK-bearing KMS implementations as
    independently installable `packages/token-broker-kms-aws`,
    `packages/token-broker-kms-gcp`, and `packages/token-broker-kms-azure`
    packages (P4), and package AWS, GCP, and Azure SDK-bearing external
    secret-manager implementations as independently installable
    `packages/token-broker-external-aws`,
    `packages/token-broker-external-gcp`, and
    `packages/token-broker-external-azure` packages (P10).
  - Import vendor adapter packages exclusively at composition roots
    `apps/token-broker`, `plugins/platform-backend`, and
    `apps/execution-worker`; never from core client/runtime packages or shared
    provider packages.

- **`packages/token-broker-providers`**
  - Owns the single stateless `OAuth2BrokerProvider`, protocol dialects, and
    GitHub/Atlassian declarative presets and conformance suites.
  - Must follow the strict package DAG: it depends only on
    `@ai-crew-suite/token-broker-runtime` and
    `@ai-crew-suite/workflow-core`. It shall never depend on
    `@ai-crew-suite/token-broker-client` or `apps/token-broker`.
    `.dependency-cruiser.cjs` and `eslint-plugin-boundaries` shall reject every
    forbidden source import and package-manifest edge.
  - Imports broker-private provider and custody contracts from
    `@ai-crew-suite/token-broker-runtime`, and imports only consumer-facing
    broker contracts from `@ai-crew-suite/workflow-core`.
  - Must not own persistence, KMS custody, refresh-token storage, or database
    access.

- **`apps/token-broker`**
  - Is the only broker composition root.
  - Owns Express HTTP transport, workload/admin authentication, PostgreSQL
    credential-store wiring, custody-only migrations, startup validation,
    lifecycle maintenance, and deployment packaging.
  - Composes runtime, provider, key-protection, audit, and storage ports.

- **`packages/capability-adapter`**
  - Owns capability registry/gateway behavior and the trusted thin HTTP wrapper
    that alone consumes a `SecretEnvelope`.
  - May import the client package and consumer-facing contracts from
    `workflow-core`; it must not import broker-private runtime contracts.
  - Must never import broker runtime/provider or broker app internals.

- **`plugins/platform-backend`**
  - Owns authenticated connection list/disconnect APIs, OAuth start/callback
    browser routes, consent-state persistence wiring, and configuration
    parsing.
  - Uses `token-broker-client`; it must not hold provider `clientSecret`,
    refresh tokens, or wrapped credential payloads.

- **`plugins/platform`**
  - Owns the Connected Accounts UI and connect, reconnect, and disconnect
    interactions.
  - Uses only typed public platform API contracts and must never receive
    broker secrets.

- **`apps/execution-worker`**
  - Owns driver execution and receives a `TokenBroker` dependency through
    composition.
  - May acquire only a short-lived, destination-bound in-memory lease.
  - Must never import broker runtime/provider implementations, custody storage,
    or `apps/token-broker`.

The intended dependency direction is:

```text
workflow-core
  ^ ports and consumer contracts
  |
  +-- token-broker-client
  |
  +-- token-broker-runtime
  |
  `-- token-broker-providers -> token-broker-runtime

apps/token-broker -> token-broker-client
                  -> token-broker-runtime
                  -> token-broker-providers
                  -> storage-postgres public support

capability-adapter -> token-broker-client -> workflow-core
platform-backend   -> token-broker-client -> workflow-core
execution-worker   -> token-broker-client -> workflow-core
plugins/platform   -> typed Backstage platform APIs only
```

## Checklist inventory

The 126-item migration inventory is partitioned as follows:

| Phase | Number of tasks |
|---|---:|
| P0 | 9 |
| P1 | 11 |
| P2 | 3 |
| P3 | 14 |
| P4 | 4 |
| P5 | 10 |
| P6 | 10 |
| P7 | 9 |
| P8 | 11 |
| P9 | 22 |
| P10 | 10 |
| P11 | 13 |
| **Total** | **126** |

## Executable phases

### Phase P0: Contracts, Fixtures, and Boundary Gates

- **Blast Radius:** `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`; root
  `eslint.config.mjs` and `.dependency-cruiser.cjs`; root `package.json`;
  `tsconfig.json`; the protocol/route-ownership implementation document; golden
  wire fixtures under the relevant future package test-fixture location.

- **Entry Prerequisite:** Governing ADR, RFC, requirement, and review decisions
  are available for resolution; this is the first implementation phase.

- **Deliverables & Checklist:**
  - [ ] Define two non-interchangeable provider-instance configuration contracts
    under ADR-025 and ADR-027:
    `PublicOAuth2ProviderInstanceConfig` shall be exported by
    `@ai-crew-suite/token-broker-client` and shall contain only
    `providerInstanceId`, `displayName`, `dialectId`, `clientId`,
    `authorizationUrl`, `issuer`, `redirectUri`, `defaultScopes`,
    `allowedScopes`, and `pkceMethod: 'S256'`. It shall be the complete public
    catalog shape shared with browser-facing and worker-facing public clients;
    it shall not contain secret, KMS, Vault, refresh-token, custody, or runtime
    endpoint fields. `BrokerOAuth2ProviderInstanceConfig` shall be used
    exclusively in `@ai-crew-suite/token-broker-runtime`,
    `@ai-crew-suite/token-broker-providers`, and `apps/token-broker`, and shall
    add broker-only `tokenUrl`, `revocationUrl`, `jwksUrl`,
    `accountDiscovery`, `clientSecretRef` / secret material, and
    `allowedApiOrigins` to the public identity and authorization fields.
    Public and broker catalogs shall remain distinct TypeScript contracts, shall
    not be erased into a single `ProviderInstanceConfig` union or
    `Record<string, unknown>`, and shall be exact-key validated at startup.
    Broker composition shall load/merge only through the broker secret boundary;
    public config shall never receive broker-only keys or become an alternate
    copy of the broker catalog (ADR-025, ADR-027).
  - [ ] Establish and enforce the P0 core-package boundary:
    `@ai-crew-suite/workflow-core` shall contain only the consumer-facing
    `TokenBroker`, `CredentialIntent`, `CredentialLease`, `SecretEnvelope`,
    `CustodyMode`, and structured denial/reauth result contracts. Broker-private
    `CredentialStore`, encrypted credential/generation-fence record types,
    `KeyProtectionProvider`, expanded `KeyContext`
    (`{ tenantId, connectionId, principalKind, principalId,
    providerInstanceId, purpose, generation }`),
    `BrokerCredentialProvider`, provider grant/refresh types, and callback
    custody types shall live in `@ai-crew-suite/token-broker-runtime`. Temporary
    compatibility re-exports in `workflow-core` are deprecated and shall be
    removed in Phase P11 (ADR-021, ADR-024, ADR-025).
    `@ai-crew-suite/token-broker-client` and
    `@ai-crew-suite/token-broker-runtime` shall export only fixed ports,
    contracts, and zero-SDK implementations (`LocalNodeCryptoKeyProvider`, REST
    `VaultTransitKeyProtectionProvider`, the OIDC/RFC 8693 `fetch` client, and
    the Vault/OpenBao REST resolver). They shall have zero cloud/vendor SDK
    dependencies: no `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` package may
    appear in either package's `dependencies` or `peerDependencies`. P4
    vendor-SDK-bearing KMS implementations shall live only in independently
    installable `packages/token-broker-kms-aws`,
    `packages/token-broker-kms-gcp`, and `packages/token-broker-kms-azure`;
    P10 vendor-SDK-bearing external implementations shall live only in
    independently installable `packages/token-broker-external-aws`,
    `packages/token-broker-external-gcp`, and
    `packages/token-broker-external-azure`. Vendor adapters shall be imported
    exclusively at composition roots (`apps/token-broker`,
    `plugins/platform-backend`, and `apps/execution-worker`) and shall never
    be imported by core client/runtime or shared provider packages (ADR-015,
    ADR-021, ADR-026).
    In `@ai-crew-suite/token-broker-client`, define the versioned
    `ExternalBrokerBundleV1` seam for `protocolVersion: 1`:
    `acquire` is required and is the `TokenBroker` /
    `ExternalSecretResolver` port used for worker lease acquisition;
    `binding?` is optional and is the `ConnectionBindingPort` for
    `lookupConnection` and `verifyReauth`; `management?` is optional and is
    the `ConnectionManagementPort` for `listConnections` and
    `revokeConnection`; and `consent?` is optional and is the
    `ExternalConsentPort`, which shall return a validated external IdP/portal
    consent URL or the explicit `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`
    result. The bundle shall be composed through
    `tokenBrokerClientExtensionPoint`,
    `aiCrewSuite.tokenBroker.externalProvider`, and
    `createExecutionWorker({ tokenBroker })`, with no alternate
    unversioned capability shape and no hidden fallback (ADR-026).
  - [ ] Establish and enforce the strict package DAG across
    `token-broker-client`, `token-broker-runtime`, and
    `token-broker-providers` in `.dependency-cruiser.cjs` and
    `eslint-plugin-boundaries`. `@ai-crew-suite/token-broker-runtime` shall
    depend only on `@ai-crew-suite/workflow-core`, never on
    `@ai-crew-suite/token-broker-client`,
    `@ai-crew-suite/token-broker-providers`, or `apps/token-broker`.
    `@ai-crew-suite/token-broker-client` shall depend only on
    `@ai-crew-suite/workflow-core`, never on
    `@ai-crew-suite/token-broker-runtime`,
    `@ai-crew-suite/token-broker-providers`, or `apps/token-broker`.
    `@ai-crew-suite/token-broker-providers` shall depend only on
    `@ai-crew-suite/token-broker-runtime` and
    `@ai-crew-suite/workflow-core`, never on
    `@ai-crew-suite/token-broker-client` or `apps/token-broker`. The rules shall
    cover source imports, `package.json` dependencies and peer dependencies,
    transitive dependency edges, and package subpath exports; no forbidden edge
    shall be allowed through a transitive or compatibility exception.
  - [ ] Adopt the following normative four-surface Configuration
    Source-of-Truth Matrix across ADR-025, ADR-026, and ADR-027; duplicate
    ownership is prohibited and startup shall fail closed for conflicting
    secret or broker-custody declarations.

    | Configuration surface | Source of truth for | Must not own |
    | --- | --- | --- |
    | `app-config.yaml` | Public, operator-visible control-plane and deployment declarations: token-broker mode, public broker/consent and callback URLs, provider-instance public metadata (`providerInstanceId`, `displayName`, HTTPS authorization/token/revocation endpoints where applicable, `allowedApiOrigins`, `clientId`, allowed post-connect origins, and declarative dialect selections), and non-secret public deployment choices. | Raw or referenced secrets: `clientSecret`, KMS/KEK IDs or names, `token_broker` database credentials or DSNs containing credentials, seed secrets, refresh/access tokens, private keys, or broker admin tokens. These values belong only on the broker secret boundary. |
    | Broker environment and secret store | Broker-only custody and credential inputs: `clientSecret` values, KMS/KEK provider configuration and identifiers, `token_broker` database credentials and broker-only role inputs, broker admin credentials, and seed-secret resolution via `envVar` or mounted `secretFile` (seed files contain references or mounts, never plaintext secrets). | Public provider identity or instance metadata that is already authoritative in `app-config.yaml` or an external adapter package, and worker-facing public catalog data duplicated into broker-only environment variables. |
    | Worker composition | In-process wiring and private workload transport configuration: selecting `TokenBroker`/`ExternalSecretResolver`, peer base URL, workload authentication mechanism, and runtime composition of the execution worker. | OAuth `clientSecret`s, refresh tokens, custody payloads, KMS/KEK secrets or identifiers, `token_broker` DB credentials, seed secrets, provider OAuth endpoints, or provider-public display metadata that belongs in public configuration. |
    | External adapter package config | Package-owned implementation and public adapter declarations: registered OAuth/custom `BrokerCredentialProvider` implementations, named dialect presets and public defaults/override schema, external-broker adapter capabilities, and public package-level adapter metadata. | Instance-specific raw secrets or custody credentials, broker-only environment parsing, `token_broker` DB credentials, KMS key material or KEK identifiers, and private workload auth. Instance-specific public endpoints and `clientId` values remain operator configuration rather than being duplicated into worker composition or broker env vars. |

    The public provider catalog is authoritative only through public
    `app-config.yaml` declarations and the validated external-adapter
    registration surface; broker-only env vars are never an alternate copy.
    Public metadata is not secret and may be mirrored only in derived in-memory
    structures, never as a second configuration source. Secrets and KEK/KMS
    identifiers are broker-local and shall never be flattened into
    `app-config.yaml`, worker environment variables, worker composition
    manifests, or external capability-driver manifests (ADR-025, ADR-026).
    Broker composition and external-broker adapters shall enforce these
    boundaries at startup (ADR-027).
  - [ ] Define the normative non-PII principal-attribution contract for every
    audit event: compute `principalHash` as keyed
    `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)`, where
    `canonicalPrincipalRef` is the normalized, tenant-scoped canonical reference
    for the verified principal identity and is never raw PII. Carry an explicit
    `auditHmacKeyVersion` rotation identifier on every audit event. Source
    `tenantAuditHmacKey` only from the operator secret store/KMS secret boundary;
    it shall never be sourced from or duplicated in `app-config.yaml`. Audit
    payloads shall omit raw `providerAccountId`, email addresses, raw
    `entityRef`, sensitive ticket descriptions (retaining only a validated opaque
    `ticketRef` identifier), and raw operator PII. Centralize payload scrubbing
    before audit intake and contract-test the omission of these fields
    (ADR-008, RFC-004, REQ-012, REQ-013).
  - [ ] Trace tamper-evident audit evidence, append-only intake, and WORM
    acknowledgement exclusively to `ADR-008`, `RFC-004`, `REQ-012`, and
    `REQ-013`; RFC-007 is not an audit-authority reference for these controls.
    Require audit, outbox, and acknowledgment tests to prove unattributed writes
    are rejected, writes are append-only and durable, and WORM protection is
    reported separately from durable intake.
  - [ ] Upgrade the `KeyContext` contract before either
    `LocalNodeCryptoKeyProvider` or any KMS adapter moves in Phase P4. Replace
    the current tenant-and-purpose-only context with the complete required
    `{ tenantId, connectionId, principalKind, principalId, providerInstanceId,
    purpose, generation }` shape (ADR-015). Every implementation and call site
    must validate and pass all seven fields; tenant-only or partial contexts
    are not valid. This expanded `KeyContext` is a broker-private contract in
    `@ai-crew-suite/token-broker-runtime`, not `@ai-crew-suite/workflow-core`,
    and P4 provider movement must not begin until this contract upgrade is
    complete.
  - [ ] Define one normative, canonical envelope AAD specification for
    `KeyProtectionProvider` implementations (ADR-015 and ADR-021):
    `encodeCanonicalEnvelopeAad(context)` is the canonical envelope-v1
    encoder for the fixed ordered tuple
    `(envelopeVersion, tenantId, connectionId, principalKind, principalId,
    providerInstanceId, purpose, generation)`, with `envelopeVersion: 1`.
    Encode the tuple as length-prefixed UTF-8: for each field in tuple order,
    emit a 4-byte unsigned big-endian `uint32BE` byte length followed by the
    UTF-8 bytes of that field's canonical string representation, without
    separators or per-field names. The 4-byte length is for the UTF-8 byte
    count, not the character count. Encode `generation` as its canonical base-10
    integer string and encode `envelopeVersion` as the canonical base-10 integer
    string `1`; reject missing, non-canonical, or ambiguous field values before
    encoding. This fixed tuple and length-prefixing deliberately prevent
    delimiter-collision and reordered-field ambiguity; adapters must not define
    independent field orderings or alternate canonical forms.
  - [ ] Separate KEK version metadata from canonical payload AAD identity:
    `kekId`, `kekVersion`, `kekProvider`, and `kekWrapAlgorithm` are envelope
    wrapping metadata stored in `CredentialEnvelopeV1` and must not be passed
    to or included in `encodeCanonicalEnvelopeAad(context)`, whose canonical
    identity remains the ADR-015 fixed tuple only. KEK rotation via
    `rewrapKey` from `kekVersion: "v1"` to `"v2"` must re-wrap the DEK without
    changing payload ciphertext or payload AAD, and Phase P4 must prove this
    with a v1-to-v2 rotation, unwrap, and payload-decrypt test.
  - [ ] Freeze `CredentialEnvelopeV1` as the normative canonical credential
    envelope for ADR-015. The JSON/transport object has exactly these fields
    and types: `envelopeVersion: 1` (number literal, strictly integer `1`);
    `kekProvider: string` (provider identifier, UTF-8 1–128 bytes);
    `kekId: string` (allowlisted key identifier, UTF-8 1–512 bytes);
    `kekVersion: string` (provider key/version identifier, UTF-8 1–128 bytes);
    `kekWrapAlgorithm: string` (closed provider-scoped enum, UTF-8 1–128 bytes);
    `wrappedDek: string` (canonical base64 of a 1–4096-byte byte sequence);
    `payloadAlgorithm: 'AES-256-GCM'` (exact string literal);
    `payloadIv: string` (canonical base64 of exactly 12 bytes);
    `payloadAuthTag: string` (canonical base64 of exactly 16 bytes); and
    `payloadCiphertext: string` (canonical base64 of a 1–32768-byte byte
    sequence). Binary fields are encoded only as canonical base64 and must use
    the exact decoded byte lengths above; JSON must contain no extra fields.
    Validate the complete object, literal values, base64 canonicality, field
    byte lengths, and provider/key/algorithm allowlists before any KMS or AEAD
    invocation. A plaintext DEK is a 32-byte `Uint8Array`; every unwrap,
    wrapping, rewrap, and payload-AEAD use must run it in a `finally` block
    that executes `dek.fill(0)` after use (ADR-015). Validation is negative-
    testable and must never admit malformed or wrong-version envelopes.
  - [ ] Require one centralized, deterministic, fail-closed
    `parseAndValidateCredentialEnvelopeV1` pre-crypto envelope-validation gate
    (ADR-015). It must reject unknown keys and any missing or unknown
    `envelopeVersion` (`!== 1`), unapproved `kekId`, mismatched `kekProvider`,
    or unknown or missing `kekVersion`, and unknown or unapproved
    `payloadAlgorithm` or `kekWrapAlgorithm`. It must reject truncated,
    oversized, non-buffer, or malformed `wrappedDek`, `payloadIv`,
    `payloadAuthTag`, or `payloadCiphertext` fields, including
    `payloadIv !== 12` bytes and `payloadAuthTag !== 16` bytes. This gate must
    run before every KMS `unwrapKey`/`rewrapKey` and every AEAD `decrypt`;
    validation failure must never fall back to plaintext or default keys,
    external/provider responses must map to the non-enumerating
    `connection_unavailable` error, and all KMS/AEAD call paths must share the
    same non-enumerating denial behavior.
  - [ ] Pin the closed-enum algorithm identifiers on the canonical credential
    envelope for ADR-015: `payloadAlgorithm` is strictly
    `'AES-256-GCM'` (256-bit random DEK, 96-bit random IV, and 128-bit
    authentication tag bound to canonical AAD), and `kekWrapAlgorithm` is one
    of the provider-scoped identifiers `'HKDF-SHA256-AES-256-GCM'`,
    `'VAULT-TRANSIT-AES256-GCM96'`, `'AWS-KMS-SYMMETRIC-DEFAULT'`,
    `'GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION'`,
    `'AZURE-KV-RSA-OAEP-256'`, or `'AZURE-KV-A256KW'`. Every
    `KeyProtectionProvider` implementation must reject unknown or mismatched
    `payloadAlgorithm` and `kekWrapAlgorithm` identifiers before unwrapping;
    provider implementations must advertise and accept only the wrap identifier
    appropriate to their configured provider mechanism.
  - [ ] Enforce strict ADR-015 CSPRNG uniqueness for every payload envelope
    encryption operation: connect, refresh rotation, and service credential
    upsert must generate a fresh 32-byte DEK and a fresh 12-byte `payloadIv`
    with `crypto.randomBytes` for each operation. Production payload encryption
    APIs must not accept or honor caller-supplied DEK or IV overrides; DEK and
    IV generation must remain internal to the encryption path. KEK wrapping
    and rewrapping APIs must also generate fresh wrapping randomness internally
    rather than accepting production caller-supplied nonce/IV/salt material.
  - [ ] Adopt and freeze the raw short-lived access-token wire grant and
    rehydration contract from ADR-024 as two separate, non-interchangeable
    types. `TokenBrokerWireLease` is strictly the JSON-serializable HTTP wire
    DTO, with exactly the transport fields `expiresAtUtc: string`,
    `issuedAtUtc: string`, `accessToken: string`, `tokenType: string`,
    `destinationOrigin: string`, `grantedScopes: string[]`, and
    `protocolVersion: string`; it has no `Date`, `WeakMap`, secret-envelope,
    runtime-inspection, or capability-gateway behavior. `CredentialLease` /
    `SecretEnvelope` is strictly the in-memory runtime carrier, with
    `expiresAt: Date`, a private `WeakMap`-backed secret slot, no enumerable
    secret fields, and redacted `toJSON`, `toString`, and `inspect` output.
    The JSON form is transport-only, and a raw `TokenBrokerWireLease` may never
    be constructed or passed as a runtime credential lease.
  - [ ] Freeze `rehydrateCredentialLease(wireLease)` as the sole client
    conversion boundary from `TokenBrokerWireLease` to `CredentialLease` /
    `SecretEnvelope`. The HTTP client shall accept only the wire DTO at I/O
    boundaries and shall return only the hydrated in-memory carrier; no
    alternate parser, merge, type assertion, or direct-construction path may
    bypass it. Add a TypeScript negative type test with `@ts-expect-error`
    proving that raw `TokenBrokerWireLease` values cannot be passed directly
    to `CapabilityGateway` or `fetchWithEnvelope(...)`; only a value returned
    from `rehydrateCredentialLease(...)` may satisfy those runtime APIs
    (`ADR-024`).
  - [ ] Adopt and record the lifecycle contract for
    `BrokerCredentialProvider`, including protocol-generic registry and
    declarative OAuth2 dialect behavior from ADR-025.
  - [ ] Adopt and record optional custody modes, the Tier 1 enterprise roster,
    external extension seams, and service-credential seeding from ADR-026.
  - [ ] Adopt and record the Backstage-hosted OAuth start/callback boundary and
    broker-owned callback exchange from ADR-027.
  - [ ] Establish the settled persistence-ownership decision: preserve `ADR-022`
    without an ADR amendment by retaining
    `@ai-crew-suite/storage-postgres/broker` as the canonical broker-only
    persistence entrypoint. `PostgresCredentialStore` remains in
    `@ai-crew-suite/storage-postgres/broker`. Its broker implementation shall
    import
    broker-private `CredentialStore`, encrypted credential/generation-fence
    records, `KeyProtectionProvider`, expanded `KeyContext`,
    `BrokerCredentialProvider`, provider grant/refresh types, and callback
    custody types from `@ai-crew-suite/token-broker-runtime`, never from
    `workflow-core`. Enforce this in `.dependency-cruiser.cjs` and
    `eslint-plugin-boundaries` with an allowlist that permits only
    `apps/token-broker` to import `@ai-crew-suite/storage-postgres/broker`;
    imports from `platform-backend`, `execution-worker`, and
    `capability-adapter` are forbidden. Under `ADR-026`, move the broker-only
    custody migrations (`credential_payloads`,
    `connector_generation_fences`, `credential_refresh_lease`, and
    `GRANT ... TO token_broker`) to `apps/token-broker/migrations/`; the
    ADR-022 entrypoint decision does not change under ADR-026.
  - [ ] Standardize `CustodyMode` on exactly
    `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`
    across every `CustodyMode` type, `app-config.yaml` example,
    `app-config.modern.yaml` example, Backstage schema, and Backstage/worker/
    broker startup validator. Match ADR-015 and
    `packages/workflow-core`; do not accept or generate a legacy
    `'ephemeral'` alias. P6, P8, P9, P10, and P11 must use
    `ephemeral-interactive` consistently.
  - [ ] Adopt and record
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` as the
    consent-initiation route under ADR-027. The route must create a server-side
    `oauth_consents` row only after Backstage session authentication and must
    return JSON `{ authorizationUrl }`; anti-CSRF/header-origin validation must
    require an accepted same-origin `Origin` or `Sec-Fetch-Site: same-origin`
    signal, or a valid Backstage bearer token, so browser link-prefetching,
    crawlers, and cross-site `GET` triggers cannot mint consent rows or exhaust
    `maxPendingConsentsPerPrincipal`.
  - [ ] Freeze strict OAuth input bounds at every start, callback, and callback-
    exchange boundary under ADR-025 and ADR-027: validate and reject before
    hashing, database lookup, or upstream exchange. `state` must contain
    32–256 characters and match `^[A-Za-z0-9._~-]+$` (validate before
    computing its SHA-256 digest); `code` must contain 1–2048 printable ASCII
    characters (codes 0x20–0x7E); `code_verifier` must contain 43–128 characters
    and match `^[A-Za-z0-9._~-]+$` for RFC 7636 §4.1; `providerAccountId`
    must contain 1–256 trimmed characters and contain no control characters
    (`[\x00-\x1F\x7F]`); and `iss`, `error`, `error_description`, and
    `postConnectRedirectUri` must have upper bounds of 512, 128, 512, and
    2048 characters respectively.
  - [ ] Adopt and record a strict-PostgreSQL-RLS callback-session contract:
    `/oauth/callback` must never query `oauth_consents` or enter a tenant
    transaction without first recovering a verified, server-derived
    `(tenantId, principalId)` session context. Supporting `SameSite=Strict`
    Backstage session cookies may use either a same-origin top-level resume hop
    or a narrowly scoped `HttpOnly; Secure; SameSite=Lax;
    Path=/api/ai-crew-suite/connections/oauth` binding cookie set at
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start`,
    paired with a same-origin `POST` confirmation hop that
    re-attaches the browser's `SameSite=Strict` session cookie before entering
    `inTenantTransaction(tenantId, ...)`. The binding cookie must carry only
    opaque, single-use, short-lived callback state and must never be an
    identity or tenant/RLS bypass. If the Backstage session is genuinely
    expired upon return, redirect to Backstage login with the bounded,
    tenant-unrevealing `?oauthError=session_expired` indicator; never weaken or
    bypass PostgreSQL tenant RLS under ADR-027.
  - [ ] Adopt and record the authoritative `oauth_consents` transition protocol
    from ADR-027: `pending -> exchanging -> completed | failed | expired`.
    Define the PKCE verifier and claim-lease lifecycle as follows:
    1. **Transaction 1 (Atomic Claim: `pending -> exchanging`)** atomically
       claims a consent with
       `UPDATE ... WHERE state_hash = $1 AND status = 'pending' AND expires_at_utc > now() RETURNING *`,
       set a bounded `claim_lease_expires_at_utc` (for example, 30 seconds), and
       transition `pending -> exchanging`. A concurrent caller that observes
       `exchanging`, `completed`, `failed`, expired, mismatched, or otherwise
       non-`pending` consent must fail immediately with `409 Conflict` and must
       perform no upstream exchange. Transaction 1 must retain
       `code_verifier` in `oauth_consents` and return it in memory to
       `platform-backend`, so `OAuthCallbackExchangeClient.exchangeCallback(...)`
       can forward it to `apps/token-broker`.
    2. **Transaction 2 (Terminal Finalization:
       `exchanging -> completed | failed`)** runs only after the broker RPC
       completes. It sets `status = 'completed' | 'failed'` and purges
       `code_verifier` by setting it to `NULL` at that point; for success it
       also sets `completed_at_utc`, and for failure it sets a sanitized
       `failure_code`.
    3. Stale exchange-lease recovery: for an `oauth_consents` row in
       `exchanging`, compare `claim_lease_expires_at_utc <= now()` before reuse.
       Active, unexpired `exchanging` leases return `409 Conflict`
       (`exchange_in_progress`) to duplicate callers. Expired `exchanging`
       leases are deterministically transitioned to terminal `expired` with
       `failure_code = 'exchange_lease_expired'` and `code_verifier = NULL`;
       during sweep/cleanup; never re-attempt the single-use OAuth authorization
       code. If the
       underlying connection upsert already committed before a broker crash,
       recovery must deterministically link `resulting_connection_id` or surface
       the active connection cleanly without creating any duplicate connection.
  - [ ] Align standalone capability-driver manifests and worker composition
    with RFC-401. Disposition all six remaining RFC-401 open-item groups before
    P2 begins and record one launch decision for each:
    1. **(a) Driver package signatures:** promote for launch. Freeze a canonical
       manifest signature and digest format, ADR-011 trust anchors and key
       rotation, and offline verification behavior; reject missing, invalid,
       mismatched, or unverifiable digests at worker startup.
    2. **(b) Registry discovery:** promote for launch. Use a shared immutable
       admitted-capability and slash-prompt registry as the only preflight/UI
       discovery source; freeze its schema and version at startup and prohibit
       worker-reported or post-boot registry mutation.
    3. **(c) Template upgrades:** disposition: **defer to post-v1** unless P0
       records an explicit launch amendment. Do not silently promote
       workflow-bundle references or package/Dockerfile template synchronization
       into P2-P11.
    4. **(d) Sandboxing:** disposition: **launch as an organizational hardened-
       runner boundary**, with the portable candidate-workspace and immutable
       `EnvironmentProfile` policy from ADR-011; WASM or platform-managed
       microVM sandboxing remains explicitly out of scope.
    5. **(e) Destination-origin composition:** promote for launch. Compose the
       driver declaration and deployment/tenant policy as an intersection:
       neither a package nor a caller may weaken the strictest platform or tenant
       origin boundary, and exact-origin/SSRF validation occurs immediately
       before dispatch.
    6. **(f) Replica proof:** promote for launch. The control plane must prove
       the worker registry, capability/driver digests, and run pin agree before
       dispatch; a mismatch fails closed rather than relying on replica identity
       or an in-band worker claim.
    No unpromoted RFC-401 item may enter P2 or later implementation until P0
    records an explicit launch decision; this gate is binding for P2 entry.
  - [ ] Record the DF-32 post-v1 deferral for the `@ai-crew-suite/cli`
    break-glass command group; internal broker admin endpoints remain launch
    work.
  - [ ] Write the protocol/version and route-ownership implementation document
    for exchange, lookup, re-auth, callback, revoke, rewrap, service credential
    rotation, list, and self-service disconnect. Resolve the
    `SecretEnvelope` release primitive, OAuth claim state machine, admin
    dual-control/audit ordering, custody-mode spelling, and persistence
    ownership contradictions before implementation.
  - [ ] Capture golden request/response fixtures for the current lookup,
    re-auth, and exchange surfaces, including structured denial/access-loss
    and secret-redaction expectations.
  - [ ] Define temporary compatibility exports for the client extraction and
    install package-boundary rules before moves begin; every deprecated
    compatibility export must have a removal gate.
  - [ ] Strengthen static boundary enforcement in `.dependency-cruiser.cjs` and
    workspace lint rules beyond TypeScript AST imports: verify
    `package.json` `dependencies` and `peerDependenciesMeta` optional-peer
    declarations, transitive dependency edges, and package `exports` subpaths
    (including forbidden subpath imports). Add negative fixtures proving that
    declaring a forbidden dependency in `package.json` or importing a forbidden
    package subpath fails both `yarn depcruise` and `yarn lint`.
  - [ ] Require every workspace package (`token-broker-client`,
    `token-broker-runtime`, `token-broker-providers`, `capability-adapter`,
    `storage-postgres`) to declare an explicit, closed `package.json`
    `"exports"` map that exposes only approved public subpaths and forbids
    `"./*"` wildcard exports. Pair those manifests with
    `eslint-plugin-boundaries` / `.dependency-cruiser.cjs` rules and negative
    resolution fixtures proving that deep-path imports into broker-private
    route, migration, storage, KMS, or provider implementation files fail closed.
  - [ ] Configure `.dependency-cruiser.cjs` and `eslint-plugin-boundaries`
    rules, including any scoped ESLint overrides, to govern both production
    files under `src/**` and test files under `tests/**` or `__tests__/**`
    across packages. Do not categorically exclude test files or `tests/**`
    directories; exclusions for architecture enforcement may contain only
    explicitly named negative architecture fixture files whose sole purpose is
    to prove that forbidden imports/dependencies fail `yarn lint` and
    `yarn depcruise`. Document every such exact fixture path in the boundary
    configuration or a nearby explicit allowlist so normal test coverage
    remains enforced.

- **Exit Verification Gate:**
  - `yarn lint --force`
  - `yarn depcruise`
  - `.dependency-cruiser.cjs` and workspace lint rules reject forbidden
    TypeScript AST imports, `package.json` dependency and optional-peer
    declarations, transitive dependency edges, and package `exports` subpaths;
    negative fixtures prove that a forbidden manifest declaration or forbidden
    subpath import fails `yarn depcruise` / `yarn lint`.
  - Every workspace package (`token-broker-client`, `token-broker-runtime`,
    `token-broker-providers`, `capability-adapter`, `storage-postgres`) has
    an explicit, closed `package.json` `"exports"` map exposing only approved
    public subpaths, with no `"./*"` wildcard export. Resolution of deep-path
    imports into broker-private route, migration, storage, KMS, or provider
    implementation files is blocked and covered by negative resolution fixtures;
    `eslint-plugin-boundaries` and `.dependency-cruiser.cjs` enforce the same
    fail-closed boundary.
  - `.dependency-cruiser.cjs` and `eslint-plugin-boundaries` apply the package
    boundary rules to production (`src/**`) and test (`tests/**` /
    `__tests__/**`) files across packages. Test directories are not
    categorically excluded; only exact, explicitly named negative architecture
    fixture files whose sole purpose is to exercise forbidden
    imports/dependencies may be excluded, and those exclusions must be
    documented in the configuration or an adjacent allowlist.
  - Negative architecture fixtures for every forbidden edge pass.
  - `git diff --check`
  - The protocol implementation document and golden fixtures are reviewed and
    versioned before P1 begins.

### Phase P1: Extract and Harden the Safe Client Package

- **Blast Radius:** new `packages/token-broker-client`; root `tsconfig.json`;
  `packages/capability-adapter`; `plugins/platform-backend`;
  `apps/execution-worker`; `apps/token-broker`; the package dependency and
  architecture configuration.

- **Entry Prerequisite:** P0 exits with frozen wire DTOs, route ownership,
  extension ports, and package-boundary rules.

- **Deliverables & Checklist:**
  - [ ] Create `@ai-crew-suite/token-broker-client` with a framework-neutral
    public package surface and required scripts, exports, README, and
    TypeScript configuration.
  - [ ] Register `packages/token-broker-client` in the root TypeScript project
    references and only in downstream consumers that have a real dependency;
    verify deterministic
    `workflow-core -> token-broker-client -> consumer` build order with
    `tsc -b` and Yarn/Turborepo.
  - [ ] Move and harden `HttpTokenBrokerClient`; define
    `TokenBrokerWireLease` only as the JSON-serializable HTTP wire DTO
    (`expiresAtUtc: string`, `issuedAtUtc: string`, `accessToken: string`,
    `tokenType: string`, `destinationOrigin: string`,
    `grantedScopes: string[]`, `protocolVersion: string`) and
    `CredentialLease` / `SecretEnvelope` only as the in-memory runtime carrier
    (`expiresAt: Date`, private `WeakMap`-backed secret slot, zero enumerable
    secret fields, and redacted `toJSON`, `toString`, and `inspect` behavior).
    `HttpTokenBrokerClient` shall call `rehydrateCredentialLease(wireLease)`
    as the sole conversion boundary, and no API or fixture helper may cast or
    otherwise pass raw wire DTO fields directly into runtime lease consumers.
  - [ ] Add TypeScript negative coverage proving that raw
    `TokenBrokerWireLease` objects cannot reach runtime credential APIs:
    `declare const wireLease: TokenBrokerWireLease;`
    `// @ts-expect-error - raw wire DTO: rehydrate before gateway use`
    `gateway.execute(wireLease);`
    `// @ts-expect-error - raw wire DTO: rehydrate before envelope fetch`
    `fetchWithEnvelope(wireLease);`
    Add positive tests that `rehydrateCredentialLease(wireLease)` is accepted
    by `CapabilityGateway` and `fetchWithEnvelope(...)`, preserves
    `expiresAt` as a `Date`, has no enumerable secret fields, and exposes only
    redacted serialization and inspection output.
  - [ ] Split connection HTTP responsibilities into domain-specific clients:
    (1) `ConnectionBindingClient` (or `ConnectionLookupClient`) shall be scoped
    strictly to run-admission lookup
    `POST /internal/v1/connections/lookup` for execution-worker binding and
    re-auth orchestration; (2) `ConnectionManagementClient` shall own
    self-service connection discovery and revocation only; and (3)
    `OAuthCallbackExchangeClient` shall own the private callback handoff
    `POST /internal/v1/oauth/exchange-callback`. Do not reuse the run-admission
    lookup client for Backstage account management or OAuth callback exchange
    (ADR-021, ADR-026, ADR-027).
  - [ ] Add `ConnectionManagementClient.listConnections(request)` for
    `POST /internal/v1/connections/list` and strictly validate the complete
    non-secret summary DTO, including connection ID, provider instance,
    standing, status, provider account display projection, granted scopes, and
    last-used time.
  - [ ] Add `ConnectionManagementClient.revokeConnection(request)` for
    `POST /internal/v1/connections/revoke` with `{ tenantId, principalId,
    connectionId }`; preserve authenticated principal ownership and the uniform
    non-enumerating denial contract. Keep this self-service management client
    separate from run-admission connection lookup (ADR-021, ADR-026, ADR-027).
  - [ ] Retain domain-specific orchestration in its current caller while moving
    the lookup and re-auth transports into `@ai-crew-suite/token-broker-client`;
    `ConnectionBindingClient`/`ConnectionLookupClient` shall validate only the
    run-admission lookup DTO and shall not expose list or revoke methods.
  - [ ] Add the protocol-generic `OAuth2AuthorizationBuilder`, driven only by
    `PublicOAuth2ProviderInstanceConfig` exported by
    `@ai-crew-suite/token-broker-client`; this public type shall contain only
    `providerInstanceId`, `displayName`, `dialectId`, `clientId`,
    `authorizationUrl`, `issuer`, `redirectUri`, `defaultScopes`,
    `allowedScopes`, and `pkceMethod: 'S256'`. The builder constructor/factory
    shall accept only this public type and shall not accept
    `BrokerOAuth2ProviderInstanceConfig` or any object with broker-only keys,
    including `tokenUrl`, `revocationUrl`, `jwksUrl`, `accountDiscovery`,
    `allowedApiOrigins`, `clientSecretRef`, `clientSecret`, KMS, or Vault
    properties. It must reject unknown secret/KMS/Vault keys at runtime with
    exact-key validation and a sanitized configuration error before any URL is
    constructed. TypeScript negative coverage shall include
    `// @ts-expect-error - OAuth2AuthorizationBuilder accepts only public configuration`
    calls that pass `clientSecret`, KMS, or Vault properties; runtime unit
    coverage shall pass each of those properties and prove rejection, including
    `clientSecret`, KMS identifier/key fields, and Vault resolver fields.
    It must require `code_challenge_method=S256`
    (`RFC 7636`) on every user OAuth2 authorization flow under `ADR-025` and
    `ADR-027`, reject `code_challenge_method=plain` or disabled PKCE at config
    validation time, and verify `code_challenge_method=S256` in authorization
    URL tests. Derive `redirect_uri` strictly from operator-configured
    `app.baseUrl` or `ProviderInstanceConfig.redirectUri`, never from an
    untrusted request `Host` or `X-Forwarded-Host` header, and include the
    exact pinned value in the authorization request and consent binding.
    No OAuth2 authorization URL may substitute a caller, proxy, or forwarded
    host for the configured `redirect_uri`; `RFC 6749 §4.1.3` requires the
    callback and upstream token exchange to use the exact pinned value.
  - [ ] Add dedicated `OAuth2AuthorizationBuilder` unit tests proving
    `redirect_uri` is fixed to `app.baseUrl` /
    `ProviderInstanceConfig.redirectUri`, that conflicting `Host` and
    `X-Forwarded-Host` values cannot alter it, and that callback drift or
    a mismatch from the persisted pinned consent value is rejected before
    upstream token exchange. Add test coverage for exact string equality,
    including scheme, host, port, path, and trailing-slash differences.
  - [ ] Add `OAuthCallbackExchangeClient` for the private
    `POST /internal/v1/oauth/exchange-callback` workload-authenticated route.
  - [ ] Add client DTO validation for every OAuth input before any hash, database
    lookup, or upstream exchange: `state` is 32–256 characters matching
    `^[A-Za-z0-9._~-]+$` and is checked before SHA-256 hashing; `code` is
    1–2048 printable ASCII characters (0x20–0x7E); `code_verifier` is 43–128
    characters matching `^[A-Za-z0-9._~-]+$`; `providerAccountId` is trimmed
    and 1–256 characters with no control characters
    (`[\x00-\x1F\x7F]`); `iss`, `error`, `error_description`, and
    `postConnectRedirectUri` are at most 512, 128, 512, and 2048 characters.
  - [ ] Add negative client unit tests proving oversized `state`, `code`,
    `code_verifier`, `providerAccountId`, and callback parameters fail closed
    with `400 Bad Request` before hashing or DB access; cover invalid character
    sets and lower/upper boundaries for each bounded field.
  - [ ] Expose `TokenBroker`, `ExternalSecretResolver`, and the complete
    versioned `ExternalBrokerBundleV1` capability seam from
    `@ai-crew-suite/token-broker-client`. `ExternalBrokerBundleV1` shall require
    `protocolVersion: 1` and shall contain required `acquire` as the
    `TokenBroker` / `ExternalSecretResolver` port for worker lease acquisition,
    optional `binding?` as `ConnectionBindingPort`
    (`lookupConnection`, `verifyReauth`), optional `management?` as
    `ConnectionManagementPort` (`listConnections`, `revokeConnection`), and
    optional `consent?` as `ExternalConsentPort`. The consent port shall
    validate and return an external IdP/portal consent URL or explicitly return
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`; it shall never substitute a
    broker-internal consent route or silently fall back. Wire all supported
    bundle capabilities through `tokenBrokerClientExtensionPoint`,
    `aiCrewSuite.tokenBroker.externalProvider` parsing, and
    `createExecutionWorker({ tokenBroker })` extension behavior without
    changing normal callers (ADR-026).
  - [ ] If `plugins/platform-backend` defines `config.d.ts` or an app-config
    schema, add the client-compatible token-broker mode, `baseUrl`,
    `externalConsentUrl`, and `providerInstances` entries so strict Backstage
    config validation accepts them.
  - [ ] Validate every base URL and response DTO; reject non-HTTP schemes,
    userinfo, paths that violate the protocol contract, query/fragment, and
    unsafe redirects; merge caller and timeout abort signals; preserve
    structured denial and access-loss results.
  - [ ] Provide a shared, hardened outbound HTTP helper in
    `@ai-crew-suite/token-broker-client` for internal clients and
    external-broker adapters: enforce `https:` for non-loopback targets,
    reject URL userinfo, force `redirect: 'error'`, merge caller and
    bounded timeout `AbortSignal`s, pin exact operator-approved origins or
    issuers/regions where applicable, and cap response byte streams with
    streaming limits. Reuse this helper across `HttpTokenBrokerClient`,
    connection-lookup/re-auth transports, `OAuthCallbackExchangeClient`, and
    all external-broker HTTP REST adapters under `ADR-024`, `ADR-025`, and
    `ADR-026`.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker-client typecheck`
  - `yarn workspace @ai-crew-suite/token-broker-client test:unit`
  - `yarn workspace @ai-crew-suite/capability-adapter typecheck`
  - `yarn workspace @ai-crew-suite/plugin-platform-backend typecheck`
  - `yarn workspace @ai-crew-suite/execution-worker typecheck`
  - `yarn depcruise`
  - All client URL, DTO, timeout, abort, non-serializing envelope, malformed
    response, and extension-seam tests pass.

### Phase P2: Wire Worker Acquisition and Egress Isolation

- **Blast Radius:** `packages/capability-adapter` and
  `apps/execution-worker`.

- **Entry Prerequisite:** P1's client wire conformance, DTO rehydration, and
  external override ports pass.

- **Deliverables & Checklist:**
  - [ ] Wire the client `TokenBroker` into
    `apps/execution-worker/src/start.ts` and pass it through `CapabilityGateway`
    so `kind: 'http'` execution acquires a hydrated lease in
    `kms-envelope-custody` mode or uses the configured external override in
    `external-broker` mode; add a worker startup and gateway-wiring test.
  - [ ] Enforce in `capability-adapter` that a `SecretEnvelope` is accepted only
    by `kind: 'http'`; immediately before header attachment parse the URL with
    `new URL`, reject userinfo, require an exact normalized origin and HTTPS for
    non-loopback targets, reject mismatched protocol, host, port, or origin,
    and redact every HTTP/SDK error before it crosses a logging, persistence,
    or presentation boundary.
  - [ ] In the same P2 implementation as `SecretEnvelope` lease hydration,
    update `packages/capability-adapter/src/safe-execution.ts` so authenticated
    HTTP execution sets `redirect: 'error'` instead of following same-origin
    redirects and therefore cannot retain or forward `Authorization` across a
    redirect (`REQ-431`, `ADR-024`, `ADR-025`).
  - [ ] Add DNS-rebinding protection to authenticated HTTP egress with a pinned
    `lookup` hook (or `dns.lookup(..., { all: true })` bound directly to the
    outbound socket) that validates every resolved address and rejects private,
    loopback, link-local, multicast, and cloud-metadata IPv4/IPv6 addresses,
    including `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`,
    `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, and `fe80::/10`,
    unless the operator explicitly permits private endpoints on that target.
    Add unit tests proving DNS rebinding to `169.254.169.254` and `127.0.0.1`
    is rejected and same-origin redirects are rejected by
    `safe-execution.ts` without token forwarding or `Authorization` retention.
  - [ ] Add negative capability-adapter tests for userinfo and `@` tricks,
    mismatched origins, ports, schemes, DNS-rebinding addresses, and HTTP
    redirects, proving no token is attached, forwarded, serialized, or exposed.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/capability-adapter typecheck`
  - `yarn workspace @ai-crew-suite/capability-adapter test:unit`
  - `yarn workspace @ai-crew-suite/execution-worker typecheck`
  - `yarn workspace @ai-crew-suite/execution-worker test:unit`
  - `yarn depcruise`
  - Worker startup-to-gateway acquisition and all egress canary-secret tests
    pass, including DNS rebinding to `169.254.169.254` / `127.0.0.1`, private
    endpoint opt-in behavior, same-origin redirect rejection, and confirmation
    that no `Authorization` header is forwarded across redirects.

### Phase P3: Implement the Runtime Engine and Frozen Registry

- **Blast Radius:** new `packages/token-broker-runtime`; root TypeScript,
  package, lint, and dependency-cruiser configuration; downstream project
  references only where a real runtime dependency exists.

- **Entry Prerequisite:** P0 contracts and P1 wire types are frozen; P2 proves
  the client consumer path.

- **Deliverables & Checklist:**
  - [ ] Establish `@ai-crew-suite/token-broker-runtime` as the sole owner of
    broker-private `CredentialStore`, encrypted credential/generation-fence
    record types, `KeyProtectionProvider`, expanded `KeyContext`
    (`{ tenantId, connectionId, principalKind, principalId,
    providerInstanceId, purpose, generation }`),
    `BrokerCredentialProvider`, provider grant/refresh types, and callback
    custody types. Keep `@ai-crew-suite/workflow-core` limited to
    `TokenBroker`, `CredentialIntent`, `CredentialLease`, `SecretEnvelope`,
    `CustodyMode`, and structured denial/reauth result types. Update
    `@ai-crew-suite/storage-postgres/broker` and
    `@ai-crew-suite/token-broker-providers` to import these broker-private
    contracts from `@ai-crew-suite/token-broker-runtime`, not
    `@ai-crew-suite/workflow-core`. Temporary compatibility re-exports from
    `workflow-core` shall be deprecated and removed in Phase P11 (ADR-021,
    ADR-024, ADR-025).
  - [ ] Register `packages/token-broker-runtime` in root project references and
    only actual downstream consumers; verify deterministic
    `workflow-core -> token-broker-client/runtime` build ordering with
    `tsc -b` and Yarn/Turborepo.
  - [ ] Replace the legacy `CredentialExchangeAdapter.exchange()` operation with
    the `BrokerCredentialProvider` lifecycle from ADR-025.
  - [ ] Move `TokenBrokerEngine` into `token-broker-runtime` and remove its
    production ownership from `capability-adapter`.
  - [ ] Add deterministic access-token expiry skew configuration with default
    30 seconds, a hard ceiling of 300 seconds, non-negative integer validation,
    and a per-token effective clamp of no more than 50% of issued TTL.
  - [ ] Add a two-layer, startup-validated and deep-frozen
    `ProviderInstanceRegistry` for operator instance configuration and
    protocol dispatch. The public catalog layer shall expose only
    `PublicOAuth2ProviderInstanceConfig` values (strictly
    `providerInstanceId`, `displayName`, `dialectId`, `clientId`,
    `authorizationUrl`, `issuer`, `redirectUri`, `defaultScopes`,
    `allowedScopes`, and `pkceMethod: 'S256'`), while the broker-only runtime
    layer shall use `BrokerOAuth2ProviderInstanceConfig` exclusively in
    `@ai-crew-suite/token-broker-runtime`, with `tokenUrl`, `revocationUrl`,
    `jwksUrl`, `accountDiscovery`, `clientSecretRef` / secret material, and
    `allowedApiOrigins`. These shall be distinct exact-key TypeScript types;
    public catalog values shall never be widened to broker configuration and
    broker-only secret/custody fields shall never cross into client exports,
    workflow DTOs, worker manifests, or public registry projections. Startup
    shall deep-freeze and exact-key validate both layers and fail closed on
    unknown secret/KMS/Vault keys or cross-layer field mixing (ADR-025,
    ADR-027).
  - [ ] Configure and startup-validate a two-tier timeout budget on
    `ProviderInstanceConfig` under `ADR-025`: `requestTimeoutMs` defaults to
    `10_000` ms and is bounded to `500..30_000` ms for each individual upstream
    HTTP call (`tokenUrl`, `accountDiscovery.url`, `revocationUrl`, and
    `jwksUrl`); `totalOperationTimeoutMs` defaults to `20_000` ms and is bounded
    to `1_000..60_000` ms while also requiring
    `totalOperationTimeoutMs >= requestTimeoutMs`. Deep-frozen the validated
    values in the runtime registry. The runtime must bound each
    `exchangeCode`, `refreshCredential`, and `revokeGrant` operation by one
    overarching total deadline and compose each sub-step with
    `AbortSignal.any(...)` so the remaining total budget is inherited by
    subsequent calls rather than creating or extending separate deadlines.
  - [ ] Enforce a per-`providerInstanceId` in-flight upstream concurrency
    semaphore for every upstream OAuth token, refresh, revocation, and
    account-discovery request, configured by
    `ProviderInstanceConfig.maxConcurrentUpstreamRequests` (default `16`,
    startup validation range `1..256`). When the provider instance limit is
    reached, fail fast with a sanitized `UPSTREAM_CONCURRENCY_LIMITED` /
    `503` transient denial and `Retry-After`; do not queue upstream work or
    impose a global semaphore that exhausts sockets across unrelated provider
    instances. `ADR-025` requires this provider-instance isolation to apply
    consistently through runtime dispatch and the stateless provider package.
  - [ ] Enforce an optional operator `allowedScopes` ceiling in authorization
    construction and engine exchange so scope expansion fails closed.
  - [ ] Make the two-layer `ProviderInstanceRegistry` enforce optional operator
    sovereignty ceilings in both startup validation and every provider dispatch:
    `approvedIssuers`, `cloudAccountScope`, `allowedRegions` (or an equivalent
    residency ceiling), exact provider/account destination origins, and exact
    `pinnedKmsEndpoint` / `pinnedSecretManagerEndpoint` values where applicable.
    The frozen configuration must reject unknown, malformed, mixed-scheme,
    cross-account, cross-region, issuer mismatch, and endpoint-origin mismatch
    declarations before readiness, and each outbound OAuth, account-discovery,
    revocation, KMS, and secret-manager call must revalidate its target issuer,
    account, region/residence, and origin against the frozen ceilings immediately
    before dispatch. Fail closed with no outbound call on mismatch (`ADR-025`,
    `ADR-026`), backed by negative issuer, region, account, and exact-origin
    mismatch tests.
  - [ ] Expose the framework-neutral runtime composition helper
    `createBrokerRuntime(...)` in `packages/token-broker-runtime` with injected
    store, key provider, providers, instance registry, custody mode, audit sink,
    and clock (ADR-021). Keep the runtime helper free of `App` naming and
    Express/HTTP-app composition; it must import neither `express` nor `pg`.
  - [ ] Fix refresh lease handling so a `held` result never allows concurrent
    work to continue while another holder owns the current generation.
  - [ ] Implement the complete `readSecret -> decrypt -> provider refresh ->
    encrypt -> compareAndSwapSecret -> audit -> short-lived lease` lifecycle,
    including account mismatch, access loss, generation fencing, and complete
    failure mapping. Every refresh/rotation payload encryption must generate
    a fresh 32-byte CSPRNG DEK and fresh 12-byte CSPRNG `payloadIv` via
    `crypto.randomBytes`; connect-time and service-credential-upsert envelope
    encryption paths must apply the same uniqueness contract. Production
    `TokenBrokerEngine` APIs must reject or omit caller-supplied payload DEK
    and IV overrides, and must never reuse a DEK or payload IV for consecutive
    refresh, rotation, connect, or upsert operations.
  - [ ] Transition persisted connection status to `reconnect_required` for
    `invalid_grant`/401 refresh failure and `insufficient_permission` for
    403/missing-scope failure; emit redacted audit evidence before returning
    `AWAITING_REAUTH`.
  - [ ] Add runtime unit tests proving both upstream refresh-failure status
    transitions and audit-before-result behavior.
  - [ ] Map nonexistent, cross-tenant, cross-principal, and DEK/KEK unwrap
    failures to one non-enumerating runtime denial while retaining only
    redacted granular reasons for audit.
  - [ ] Add injected-clock tests proving configured skew refreshes tokens inside
    the effective window without immediately refreshing newly minted short-TTL
    tokens.
  - [ ] Add a route/runtime error-matrix test proving all unknown, unauthorized,
    and crypto-unavailable connection cases converge on identical status and
    sanitized payload while audit receives only the corresponding internal
    reason.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker-runtime typecheck`
  - `yarn workspace @ai-crew-suite/token-broker-runtime test:unit`
  - `yarn lint --force`
  - `yarn depcruise`
  - Injected-clock, refresh-lease, CAS, status-transition, non-enumeration,
    provider-instance concurrency, and failure-audit tests pass.

### Phase P4: Complete KMS and AAD Conformance

- **Blast Radius:** `packages/token-broker-runtime`;
  `packages/token-broker-kms-aws`, `packages/token-broker-kms-gcp`, and
  `packages/token-broker-kms-azure`;
  `apps/token-broker` startup health wiring.

- **Entry Prerequisite:** P0 resolves the canonical envelope/AAD schema and P3
  exposes stable key-provider and runtime ports.

- **Deliverables & Checklist:**
  - [ ] Implement the v1 KMS roster behind `KeyProtectionProvider` with strict
    package isolation: `@ai-crew-suite/token-broker-client` and
    `@ai-crew-suite/token-broker-runtime` shall export only fixed ports,
    contracts, and zero-SDK implementations (`LocalNodeCryptoKeyProvider`,
    REST `VaultTransitKeyProtectionProvider`, the OIDC/RFC 8693 `fetch` client,
    and the Vault/OpenBao REST resolver), and shall contain zero
    `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` entries in `dependencies`
    or `peerDependencies`. Package the AWS KMS SDK implementation in
    independently installable `packages/token-broker-kms-aws`, GCP KMS in
    independently installable `packages/token-broker-kms-gcp`, and Azure Key
    Vault Keys in independently installable `packages/token-broker-kms-azure`.
    Import these adapter packages exclusively at composition roots
    (`apps/token-broker`, `plugins/platform-backend`, and
    `apps/execution-worker`); never import vendor SDK implementations from
    core client/runtime or shared provider packages (ADR-015, ADR-021,
    ADR-026).
  - [ ] Wrap `KeyProtectionProvider` in a deterministic, startup-frozen
    bounded-concurrency and queue-depth limiter for every KMS and Vault Transit
    operation: `wrapKey`, `unwrapKey`, `rewrapKey`, and `getKeyHealth` (ADR-015,
    ADR-026). Load `TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS` with a default of `16`
    and `TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH` with a default of `64`; validate both
    at startup as integer strings, require concurrency to be at least `1`, and
    require queue depth to be at least `0`, fail startup for missing,
    malformed, or out-of-range values, and compose the limiter around all
    providers rather than exempting local-node or adding provider-specific
    bypasses. Admit calls deterministically up to the concurrency limit,
    queue only when capacity is available, and reject a caller as soon as
    `queued >= maxQueueDepth` with a sanitized `KMS_QUEUE_SATURATED` denial,
    HTTP `503`, and `Retry-After`. Queued callers must observe `AbortSignal`
    cancellation immediately: remove/evict the queued request before KMS
    invocation and reject it without calling `wrapKey`, `unwrapKey`, `rewrapKey`,
    or `getKeyHealth`; preserve the caller's cancellation result and do not
    leak queue/provider details. A permit must be released deterministically
    after success, error, or `AbortSignal` cancellation. Add focused Phase P4
    unit tests for queue saturation and `AbortSignal` eviction, proving that
    saturation fails fast with `KMS_QUEUE_SATURATED` / `503` / `Retry-After`
    and that cancelled queued callers are removed immediately and invoke no
    KMS or Vault Transit endpoint.
  - [ ] Harden every REST or SDK endpoint override used by Vault/OpenBao
    Transit and Cloud KMS adapters: require `https:` unless an explicit
    local-dev/test loopback opt-in is configured; force `redirect: 'error'`;
    apply bounded timeouts and streaming response-size limits; reject URL
    userinfo and DNS-rebinding/private destinations unless explicitly
    operator-permitted; and pin exact operator-configured endpoint origins
    plus AWS region, GCP project/location or endpoint, and Azure Key Vault
    origin. Add negative tests for redirects, origin drift, SSRF/private
    rebinding, timeout, and oversized responses across the P4 conformance
    matrix (`ADR-024`, `ADR-025`, `ADR-026`).
  - [ ] Support optional, startup-frozen, operator-configured sovereignty
    ceilings for every KMS and secret-manager adapter: `approvedIssuers`,
    `cloudAccountScope`, `allowedRegions` (or an explicit residency ceiling),
    exact `pinnedKmsEndpoint` / `pinnedSecretManagerEndpoint`, and exact
    provider/account destination origins. Validate these fields at startup and
    immediately before every wrap, unwrap, rewrap, health, KMS, and secret-manager
    call; reject or abort any target whose issuer, AWS/GCP/Azure account or
    project scope, region/residence, endpoint, or origin falls outside the
    configured ceilings. Failing closed means no REST/SDK invocation and no
    plaintext fallback on mismatch. Exact-origin pinning and region/account
    ceilings shall be independent of loopback opt-in and shall remain enforced
    for every in-scope call (`ADR-025`, `ADR-026`). Add negative endpoint,
    region/residency, issuer, account/project, and cross-provider origin
    mismatch tests.
  - [ ] Require every `KeyProtectionProvider` adapter—`local-node`,
    `vault-transit`, `aws-kms`, `gcp-kms`, and `azure-keyvault`—to bind the
    exact canonical bytes produced by `encodeCanonicalEnvelopeAad(context)`
    during both `wrapKey` and `unwrapKey`. A provider may expose those bytes
    only through a deterministic `EncryptionContext` or base64 `context`
    representation, but that representation must round-trip to, and be byte-
    identical with, the canonical tuple and must not use provider-specific field
    order, separators, normalization, or alternate encodings. Reject missing,
    mismatched, reordered, substituted, or extra binding fields before provider
    invocation.
  - [ ] Require `KeyProtectionProvider.unwrapKey(...)` to select the exact
    historical `(kekId, kekVersion)` pair recorded in the `CredentialEnvelopeV1`
    wrapping metadata (ADR-015), never assuming that the latest active
    `kekVersion` is the correct unwrap key. Historical rows restored by
    PostgreSQL PITR must decrypt seamlessly when they retain an older KEK
    version while newer rows use a newer KEK version. Add a Phase P4 multi-
    version unwrap test with both `v1` and `v2` envelopes, proving exact
    `kekVersion` selection and successful payload decrypt under the retained
    older KEK as well as the newer KEK.
  - [ ] Require `apps/token-broker` to load `TOKEN_BROKER_KEY_ID` as the active
    wrapping KEK and optional `TOKEN_BROKER_ALLOWED_KEK_IDS` as a
    comma-separated allowlist of legacy KEKs permitted during rotation windows,
    then freeze both inputs into a startup-frozen `ReadonlySet<string>` (ADR-015,
    ADR-026). Every `KeyProtectionProvider` wrapper must assert
    `allowedKekIds.has(envelope.kekId)` and
    `envelope.kekProvider === activeProvider` before invoking `unwrapKey` or
    `rewrapKey`; the checks must occur before any cloud KMS or Vault Transit
    SDK/HTTP endpoint call. This prevents unapproved KEKs and cross-account KMS
    confused-deputy invocations. Startup and provider tests must prove that
    legacy allowlist entries work only during the configured rotation window and
    that missing, unknown, decommissioned, or mismatched provider/KEK references
    fail closed before provider invocation.
  - [ ] Require the centralized, deterministic
    `parseAndValidateCredentialEnvelopeV1` validator to gate every credential
    envelope before any KMS `unwrapKey`/`rewrapKey` or AEAD `decrypt` operation
    (ADR-015). The validator must fail closed on unknown keys and unknown or
    missing `envelopeVersion` (`!== 1`); unapproved `kekId`, mismatched
    `kekProvider`, or unknown or missing `kekVersion`; unknown or unapproved
    `payloadAlgorithm`; and unknown or unapproved `kekWrapAlgorithm`, which
    must be exactly one of
    `'HKDF-SHA256-AES-256-GCM'` for `local-node`,
    `'VAULT-TRANSIT-AES256-GCM96'` for `vault-transit`,
    `'AWS-KMS-SYMMETRIC-DEFAULT'` for `aws-kms`,
    `'GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION'` for `gcp-kms`, and
    `'AZURE-KV-RSA-OAEP-256'` or `'AZURE-KV-A256KW'` for the configured
    `azure-keyvault` wrapping mechanism. `payloadAlgorithm` must be exactly
    `'AES-256-GCM'`. Reject provider-specific aliases or legacy names and
    cross-provider substitution before provider invocation. No validation
    failure may fall back to plaintext or a default key.
  - [ ] Implement and conformance-test the frozen `CredentialEnvelopeV1`
    schema (`envelopeVersion: 1`) before any provider or AEAD call. The strict
    object contract is: `envelopeVersion: 1` (number literal);
    `kekProvider: string` (UTF-8 1–128 bytes); `kekId: string` (UTF-8
    1–512 bytes); `kekVersion: string` (UTF-8 1–128 bytes);
    `kekWrapAlgorithm: string` (provider-scoped closed enum, UTF-8 1–128
    bytes); canonical-base64 `wrappedDek` (1–4096 decoded bytes);
    `payloadAlgorithm: 'AES-256-GCM'`; canonical-base64 `payloadIv` (exactly
    12 decoded bytes); canonical-base64 `payloadAuthTag` (exactly 16 decoded
    bytes); and canonical-base64 `payloadCiphertext` (1–32768 decoded bytes).
    Reject extra fields, wrong types, wrong versions, noncanonical base64,
    string byte-length violations, algorithm/key mismatches, truncated,
    oversized, non-buffer, or malformed binary fields, including
    `payloadIv !== 12` bytes and `payloadAuthTag !== 16` bytes, before
    KMS/AEAD invocation. Map external/provider and validation responses to
    the non-enumerating `connection_unavailable` external result; never expose
    unapproved KEK, provider, algorithm, version, or payload diagnostics.
    Add malformed-envelope and wrong-version negative tests across the adapter
    conformance matrix, including envelope-v1 rejection by all providers and
    a wrong-version envelope that must be rejected without a wrap or unwrap
    call. On every plaintext 32-byte DEK `Uint8Array` use, execute
    `dek.fill(0)` in a `finally` block after wrap, unwrap, rewrap, encrypt,
    or decrypt use (ADR-015), and add tests proving zeroization on success
    and failure.
  - [ ] Require strict CSPRNG uniqueness across all envelope encryption and KEK
    wrapping/rewrapping: every payload encryption for connect, refresh
    rotation, and service credential upsert must generate a fresh 32-byte DEK
    and fresh 12-byte `payloadIv` with `crypto.randomBytes`, and production
    APIs must prohibit caller-supplied DEK or IV overrides. `LocalNodeCryptoKeyProvider`
    `wrapKey` and `rewrapKey` must generate a fresh CSPRNG salt and fresh
    12-byte CSPRNG IV on every invocation, use them only once, and expose no
    production override for salt or IV. Add Phase P4 tests proving consecutive
    payload encryptions never reuse DEKs or IVs and consecutive `wrapKey`/
    `rewrapKey` operations never reuse salts or IVs.
  - [ ] Fix credential rewrap to construct `context` for the complete fixed tuple
    by calling the shared `encodeCanonicalEnvelopeAad(context)` specification,
    not adapter-local field assembly, tenant-only AAD, or partial `KeyContext`
    fields.
  - [ ] Keep KEK wrapping metadata separate from canonical payload AAD:
    `kekId`, `kekVersion`, `kekProvider`, and `kekWrapAlgorithm` are stored as
    envelope wrapping metadata in `CredentialEnvelopeV1`, not inside
    `encodeCanonicalEnvelopeAad(context)`. Implement `rewrapKey` so a
    `kekVersion` change from `v1` to `v2` re-wraps only the DEK and does not
    alter payload ciphertext or the ADR-015 canonical payload AAD. Add a Phase
    P4 v1-to-v2 rotation + unwrap + payload-decrypt test that proves the
    payload ciphertext is unchanged and the payload remains decryptable after
    rotation.
  - [ ] Add cross-adapter AAD byte-equality tests proving that identical
    canonical contexts produce the same canonical AAD bytes across `local-node`,
    `vault-transit`, `aws-kms`, `gcp-kms`, and `azure-keyvault`, including
    deterministic `EncryptionContext`/base64 `context` round trips. Add
    field-tamper tests for every one of `tenantId`, `connectionId`,
    `principalKind`, `principalId`, `providerInstanceId`, `purpose`, and
    `generation`; changing any field must change the canonical AAD bytes and
    fail wrap/unwrap across the adapter conformance matrix.
  - [ ] Add a broker startup KEK health and deprecation probe before readiness;
    explicitly configure `TOKEN_BROKER_PITR_RETENTION_DAYS` with a default of
    `35` and startup validation requiring an integer of at least `1`; freeze the
    validated value for startup and runtime PITR/deletion decisions. Verify both
    the configured active wrapping key from `TOKEN_BROKER_KEY_ID` and every
    distinct `(kek_id, kek_version)` pair present in `credential_payloads`;
    this set is required even for a fresh or empty database, so startup always
    validates active KEK health and that no configured active or historical KEK
    is scheduled for deletion sooner than `now + PITR retention`. Check
    `scheduledDeletionAtUtc` from provider metadata and, where applicable, the
    KMS deletion waiting period; fail closed when it is shorter than the
    configured PITR horizon.
    bound it to at most `TOKEN_BROKER_MAX_STARTUP_KEK_PROBES` distinct
    `(kek_id, kek_version)` pairs (default `32`, validated as an integer from
    `1..128` at startup). Query distinct KEK references with `LIMIT max + 1`.
    If more distinct pairs exist, or if any `kek_id` is outside the startup-
    frozen `allowedKekIds` set, fail closed immediately at boot before issuing
    any KMS network call. For valid bounded results, verify each pair is present,
    enabled, and not scheduled for deletion inside the PITR window and run the
    probes through the bounded KMS concurrency limiter (ADR-015, ADR-026). Emit
    only redacted key-reference diagnostics and back the startup fail-closed
    behavior with a Phase P4 excessive-KEK-references startup test.
  - [ ] Add SQL and cryptographic tamper tests proving generation rollback,
    stale CAS, mismatched AAD, cross-context ciphertext substitution, and
    unapproved KEK references fail at startup, unwrap, rewrap, and custody
    mutation boundaries. Add negative tamper tests for unknown and mismatched
    `payloadAlgorithm` and `kekWrapAlgorithm` identifiers, including cross-
    provider wrap/unwrap substitution and tampering from `'AES-256-GCM'` or
    from a provider's accepted identifier to another closed-enum value; every
    case must fail before unwrap/provider invocation.
  - [ ] Add four dedicated Phase P4 negative-test classes for the centralized
    `parseAndValidateCredentialEnvelopeV1` gate: (1) envelope identity and
    unknown-key rejection for missing/unknown `envelopeVersion`, extra or
    unknown keys, wrong types, and wrong-version envelopes; (2) KEK identity
    rejection for unapproved `kekId`, mismatched `kekProvider`, and unknown or
    missing `kekVersion`; (3) algorithm rejection for unknown or mismatched
    `payloadAlgorithm` and `kekWrapAlgorithm`, cross-provider substitution,
    aliases, and legacy names; and (4) binary/payload rejection for
    truncated, oversized, non-buffer, noncanonical-base64, or malformed
    `wrappedDek`, `payloadIv`, `payloadAuthTag`, and `payloadCiphertext`,
    with `payloadIv` and `payloadAuthTag` exact-length enforcement. Every
    negative test in all four classes must prove no `unwrapKey`, `rewrapKey`,
    or AEAD `decrypt` call occurs and that external responses are mapped to
    the non-enumerating `connection_unavailable` result with no plaintext,
    default-key, or diagnostic fallback.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker-runtime typecheck`
  - `yarn workspace @ai-crew-suite/token-broker-runtime test:unit`
  - `yarn workspace @ai-crew-suite/token-broker test:unit`
  - `yarn depcruise`
  - The key-provider conformance matrix, KEK startup probe, and tamper suite
    pass without live cloud credentials.

### Phase P5: Build the Stateless OAuth2 Provider Package

- **Blast Radius:** new `packages/token-broker-providers`; root TypeScript,
  package, lint, and dependency-cruiser configuration; `apps/token-broker` only
  as the eventual consumer reference.

- **Entry Prerequisite:** P3's `BrokerCredentialProvider` contract and P0's
  public dialect/provider-instance model are frozen.

- **Deliverables & Checklist:**
  - [ ] Create `@ai-crew-suite/token-broker-providers` with `src/oauth2/`;
    add GitHub and Atlassian only as declarative dialect presets and dedicated
    conformance suites, not as provider classes or vendor `providerType`
    values.
  - [ ] Register the provider package in root TypeScript and dependency
    configuration and only in actual consumers; verify
    `workflow-core -> runtime -> providers -> broker app` build order.
  - [ ] Implement one `OAuth2BrokerProvider` for
    `rfc6749-standard`, `json-basic-auth`, `rotating-refresh-discovery`, and
    `nested-user-token`, including explicit immutable-safe overrides and
    `authProtocol: 'custom'` plus `dialectId` for non-OAuth2 providers. Every
    provider operation shall accept only
    `BrokerOAuth2ProviderInstanceConfig`, used exclusively by
    `@ai-crew-suite/token-broker-providers` and `apps/token-broker` and adding
    broker-only `tokenUrl`, `revocationUrl`, `jwksUrl`, `accountDiscovery`,
    `clientSecretRef` / secret material, and `allowedApiOrigins` to the public
    provider identity fields. It shall never export or accept
    `PublicOAuth2ProviderInstanceConfig` as a substitute for the broker
    configuration: public-only configuration lacks the broker endpoints and
    secret/custody material required for exchange, refresh, and revocation.
    The two types shall remain compile-time distinct and startup/dispatch
    validation shall reject unknown or cross-boundary keys before any OAuth
    call (ADR-025, ADR-027). Every declarative OAuth2 preset, including GitHub
    and Atlassian, must require
    `code_challenge_method=S256` (`RFC 7636`) under `ADR-025` and `ADR-027`;
    reject `code_challenge_method=plain` or disabled PKCE at config validation
    time, and verify `code_challenge_method=S256` in authorization URL tests
    for every preset and vendor conformance suite.
  - [ ] Pin `redirect_uri` on every `OAuth2BrokerProvider` authorization and
    token-exchange request strictly from the operator-configured
    `ProviderInstanceConfig.redirectUri`; never derive or accept it from
    request `Host`, `X-Forwarded-Host`, or any other untrusted header. Persist
    and bind the pinned `redirect_uri` on the consent record, then require exact
    equality in callback exchange against the provider instance configuration
    before constructing or sending an upstream token request (`RFC 6749
    §4.1.3`, `ADR-025`, `ADR-027`).
  - [ ] Add dedicated provider unit/conformance tests for fixed redirect pinning:
    spoofed `Host` and `X-Forwarded-Host` values must not change the authorization
    or token-exchange `redirect_uri`; callback `redirect_uri` drift, including
    scheme/host/port/path/trailing-slash differences, must be rejected before
    the upstream token request; and every preset and vendor suite must prove
    exact `redirect_uri` parity across authorization and token exchange.
  - [ ] Require every upstream OAuth call made by `OAuth2BrokerProvider` for
    `tokenUrl`, `revocationUrl`, `jwksUrl`, and `accountDiscovery.url` to share
    a hardened outbound HTTP client wrapper under `ADR-024` and `ADR-025`:
    validate each URL with `new URL(...)`, reject URL userinfo (`@`), and enforce
    `https:` for non-loopback targets; require an exact origin match against
    `ProviderInstanceConfig.allowedApiOrigins`; reject private, loopback,
    link-local, multicast, and cloud-metadata IPv4/IPv6 ranges, including
    `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`,
    `169.254.0.0/16`, `::1`, `fc00::/7`, and `fe80::/10`, unless the operator
    explicitly sets `allowPrivateEndpoints: true` on that
    `ProviderInstanceConfig` for self-hosted enterprise IdPs, GitHub Enterprise,
    or test fixtures. Bind a pinned `lookup` hook (or
    `dns.lookup(..., { all: true })`) directly to the outbound socket and
    validate every resolved address before connection so DNS rebinding cannot
    replace a public hostname with private or metadata addresses. Back this
    with DNS-rebinding unit tests for `169.254.169.254` and `127.0.0.1`
    across `tokenUrl`, `revocationUrl`, `jwksUrl`, and
    `accountDiscovery.url`, plus opt-in coverage for
    `allowPrivateEndpoints: true`.
  - [ ] Apply a per-`providerInstanceId` in-flight upstream concurrency
    semaphore to token, refresh, revocation, JWKS, and account-discovery
    requests. The semaphore limit comes from
    `ProviderInstanceConfig.maxConcurrentUpstreamRequests`, defaults to `16`,
    and is startup-validated within `1..256` per ADR-025. At the limit, fail
    fast with a sanitized `UPSTREAM_CONCURRENCY_LIMITED` / `503` transient
    denial and `Retry-After` rather than queueing or opening additional
    upstream sockets; separate provider instances must not share or consume
    one another's concurrency budget. Add concurrency-limit unit tests covering
    saturation, release, isolation between provider instances, and the
    sanitized `503` / `Retry-After` fail-fast response.
  - [ ] Force `redirect: 'error'` on every hardened upstream OAuth HTTP request
    and enforce the two-tier timeout budget from
    `ProviderInstanceConfig` plus streaming byte-limited response reading:
    `requestTimeoutMs` defaults to `10_000` ms and is startup-validated within
    `500..30_000` ms to bound each individual upstream HTTP call to `tokenUrl`,
    `revocationUrl`, `jwksUrl`, and `accountDiscovery.url`;
    `totalOperationTimeoutMs` defaults to `20_000` ms and is startup-validated
    within `1_000..60_000` ms with
    `totalOperationTimeoutMs >= requestTimeoutMs` to bound the entire
    `exchangeCode`, `refreshCredential`, or `revokeGrant` operation. Create one
    operation-level deadline per provider lifecycle method and compose it with
    every per-call request timeout via `AbortSignal.any(...)`; pass that
    composed signal to each sub-step so subsequent sub-steps inherit the
    remaining total deadline budget and no sub-step can extend the operation
    beyond the overarching deadline (`ADR-025`). Token and revocation bodies
    default to `64 KiB`, account-discovery and JWKS bodies default to
    `256 KiB`, and all bounded readers enforce a `1 MiB` maximum ceiling. Add
    dedicated unit tests for SSRF, origin and userinfo rejection, redirect
    rejection, timeout/abort behavior, and bounded streaming reads across
    token, revocation, JWKS, and account-discovery calls. Add multi-step
    deadline-budget unit tests proving per-request timeout isolation, operation
    total-deadline expiry, remaining-budget inheritance across exchange,
    refresh, discovery, and revocation sub-steps, and validation of defaults
    and invalid/under-budget timeout configurations.
  - [ ] Require account discovery and `id_token sub` extraction paths to produce
    a non-empty trimmed provider account ID; reject missing, blank,
    whitespace-only, or failed extraction with a sanitized identification
    error and no grant, upsert, or fallback identity.
  - [ ] Read every OAuth token, revocation, JWKS, and account-discovery response
    through the hardened streaming byte-limited reader; cancel and translate
    oversized responses without exposing upstream payloads.
  - [ ] Configure GitHub through `json-basic-auth` and Atlassian through
    `rotating-refresh-discovery`; dispatch all configured instances through
    `providerType: 'oauth2'`.
  - [ ] Keep the OAuth2 provider stateless and free of database and KMS
    custody.
  - [ ] Add dedicated OAuth2, GitHub, and Atlassian suites for request shapes,
    scope enforcement, refresh rotation, account discovery, error redaction,
    revocation, timeout/abort, and injected clocks.
  - [ ] Add provider tests proving token and discovery streams are aborted
    mid-stream beyond 64 KiB and 256 KiB respectively and map to a sanitized
    upstream error.
  - [ ] Prove secret-bearing provider implementation modules are unreachable
    from Backstage, execution-worker, and `capability-adapter`.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker-providers typecheck`
  - `yarn workspace @ai-crew-suite/token-broker-providers test:unit`
  - `yarn depcruise`
  - `OAuth2BrokerProvider` outbound calls to `tokenUrl`, `revocationUrl`,
    `jwksUrl`, and `accountDiscovery.url` pass URL validation, exact
    `allowedApiOrigins` pinning, private-IP SSRF protection with the explicit
    `allowPrivateEndpoints: true` exception, pinned-DNS rebinding rejection
    for `169.254.169.254` / `127.0.0.1`, redirect rejection, timeout/abort,
    bounded streaming-read, and per-provider-instance concurrency unit and
    conformance tests across every outbound OAuth URL. Provider-instance
    saturation, release, isolation, sanitized `503` /
    `UPSTREAM_CONCURRENCY_LIMITED`, and `Retry-After` behavior must pass.
  - Shared provider, GitHub, Atlassian, bounded-stream, timeout, abort,
    revocation, SSRF, redirect, userinfo, and redaction conformance tests pass.

### Phase P6: Establish Custody Storage, Schema, and Migrations

- **Blast Radius:** `packages/storage-postgres`; `apps/token-broker`;
  custody and consent migrations; SQL/RLS integration tests; package exports and
  migration configuration.

- **Entry Prerequisite:** P0 decides the ADR-022 persistence ownership outcome,
  and P4 freezes the canonical credential-envelope/AAD schema.

- **Deliverables & Checklist:**
  - [ ] Preserve `ADR-022` without an ADR amendment: `PostgresCredentialStore`
    remains in `@ai-crew-suite/storage-postgres/broker`. Enforce
    `.dependency-cruiser.cjs` and `eslint-plugin-boundaries` so
    `@ai-crew-suite/storage-postgres/broker` imports are restricted exclusively
    to `apps/token-broker`, with `platform-backend`, `execution-worker`, and
    `capability-adapter` forbidden. Under `ADR-026`, move the broker-only custody
    migrations (`credential_payloads`, `connector_generation_fences`,
    `credential_refresh_lease`, and `GRANT ... TO token_broker`) to
    `apps/token-broker/migrations/`.
  - [ ] Validate and document `CustodyMode` as exactly
    `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`
    in storage startup and examples; never accept or persist an `'ephemeral'`
    alias, per ADR-015 and `packages/workflow-core`.
  - [ ] Implement atomic connection upsert and reconnect in place with
    `INSERT ... ON CONFLICT` on the complete tenant/principal/provider-instance/
    provider-account identity, exactly-once monotonic generation increment, and
    no duplicate/lost update.
  - [ ] Add and validate a `connections` constraint requiring every user
    connection to have a trimmed non-empty `provider_account_id`; canonicalize
    absent service account IDs to `NULL` and reject legacy invalid rows before
    applying the constraint.
  - [ ] Enforce monotonic secret CAS: reject
    `newGeneration !== expectedGeneration + 1` before SQL and update only where
    tenant, connection, and expected generation match; stale and replayed
    writes must not decrement, skip, or overwrite.
  - [ ] Configure bounded local PostgreSQL transaction timeouts for every broker
    custody transaction: run `SET LOCAL lock_timeout` with a default of
    `2000ms` and `SET LOCAL statement_timeout` with a default of `5000ms`,
    tunable at startup through `TOKEN_BROKER_DB_LOCK_TIMEOUT_MS` and
    `TOKEN_BROKER_DB_STATEMENT_TIMEOUT_MS`. Apply both settings within the
    transaction before custody SQL and keep no transaction open beyond the
    bounded custody operation. Add a lock-timeout integration test that holds
    a conflicting lock and proves lock contention fails fast instead of stalling
    the connection pool (ADR-015, ADR-021).
  - [ ] Split the core and custody migrations so `connections`, `oauth_consents`,
    and app-runtime grants remain in storage-postgres while
    `credential_payloads`, `connector_generation_fences`,
    `credential_refresh_lease`, and `GRANT ... TO token_broker` move to
    `apps/token-broker/migrations/` under ADR-026; add fresh-database tests for
    external-broker and custody modes.
  - [ ] Persist and migrate only the frozen `CredentialEnvelopeV1` custody
    schema (`envelopeVersion: 1`) in credential payload columns: exact number
    literal `1`; `kekProvider: string` (UTF-8 1–128 bytes);
    `kekId: string` (UTF-8 1–512 bytes); `kekVersion: string` (UTF-8
    1–128 bytes); `kekWrapAlgorithm: string` (closed provider-scoped enum,
    UTF-8 1–128 bytes); canonical-base64 `wrappedDek` (1–4096 decoded bytes);
    `payloadAlgorithm: 'AES-256-GCM'`; canonical-base64 `payloadIv` (exactly
    12 decoded bytes); canonical-base64 `payloadAuthTag` (exactly 16 decoded
    bytes); and canonical-base64 `payloadCiphertext` (1–32768 decoded bytes).
    Reject extra fields and strictly validate types, version, canonical base64,
    string byte bounds, algorithm, and decoded binary byte lengths before
    KMS/AEAD invocation or database deserialization use. Add migration,
    malformed-envelope, and wrong-version negative tests proving v0/unknown
    versions and malformed fields are rejected rather than coerced or migrated
    implicitly. Add a failed-read and failed-write test for plaintext DEK
    handling and require `dek.fill(0)` in a `finally` block after every use
    (ADR-015).
  - [ ] Replace plaintext OAuth callback state with a lowercase 64-character
    `state_hash`, persist only `SHA-256(rawState)`, index it by tenant/principal,
    encrypt or durably bound the verifier, and guarantee raw state is never
    written to rows, SQL parameters, WAL, or backups.
  - [ ] Verify `oauth_consents` tenant RLS and `FORCE ROW LEVEL SECURITY`; prove
    the broker role cannot bypass tenant context; route consent reads only
    through `inTenantTransaction(tenantId, ...)` and assert loaded tenant and
    principal match the request.
  - [ ] Add concurrent connection-upsert integration tests that create/reconnect
    the same identity in parallel and prove exactly one connection exists with
    one strictly increasing successful generation transition per upsert.
  - [ ] Add unit and SQL constraint tests for missing, whitespace-only,
    valid-but-untrimmed, and mismatched provider account IDs; prove blank user
    IDs are rejected, service IDs use `NULL`, and account mismatch cannot reuse
    or create a cross-account connection.
  - [ ] Add negative SQL/RLS tests for Tenant B consent reads/exchanges by
    Tenant A, raw-state persistence, state-hash lookup, replay, expiration,
    mismatch, cross-tenant digest invisibility, and timing-bounded state
    outcomes.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/storage-postgres typecheck`
  - `yarn workspace @ai-crew-suite/storage-postgres test:unit`
  - `yarn workspace @ai-crew-suite/token-broker typecheck`
  - `yarn workspace @ai-crew-suite/token-broker test:unit`
  - The fresh external-broker migration and fresh custody migration suites pass
    independently; all RLS, CAS, account-identity, raw-state, and consent-hash
    SQL tests pass.
  - `yarn depcruise`

### Phase P7: Complete Broker Credential and Connection Routes

- **Blast Radius:** `apps/token-broker` transport/composition, routes, and
  tests.

- **Entry Prerequisite:** P3 runtime, P4 key providers, P5 OAuth2 providers,
  and P6 storage/migrations are green.

- **Deliverables & Checklist:**
  - [ ] Implement `createTokenBrokerHttpApp(...)` in `apps/token-broker` as the
    Express HTTP-app composition wrapper around `createBrokerRuntime(...)`
    (ADR-021); it alone owns Express routes, workload/admin authentication,
    PostgreSQL wiring, and custody migrations.
  - [ ] Apply `TOKEN_BROKER_EXPIRY_SKEW_SECONDS` in broker startup with default
    30, max 300, and validated propagation into the runtime engine.
  - [ ] Enforce one configurable in-flight concurrency guard across broker
    exchange, connection, and callback-exchange routes. Add
    `TOKEN_BROKER_MAX_CONCURRENT_EXCHANGES` with a startup default of `64`;
    validate it as an integer from `1..1024` before readiness and reject startup
    for missing, malformed, or out-of-range values. Apply the guard to all
    exchange, connection, and callback-exchange admissions so a burst cannot
    exhaust the PostgreSQL pool or KMS limits. Fail saturated requests fast
    with `429 Too Many Requests` and a bounded `Retry-After` header; use
    `503 Service Unavailable` only for guard/runtime capacity not ready,
    with neither path performing downstream database, provider, or KMS work.
    Add a route concurrency saturation test that holds admitted work at the
    guard limit and proves excess requests are denied, `Retry-After` is
    present, and the admitted release closes without leaked permits.
  - [ ] Expose `POST /internal/v1/connections/list`, backed by tenant-principal
    scoped metadata reads, and return only the defined non-secret summary
    projection.
  - [ ] Expose `POST /internal/v1/connections/revoke` as a distinct
    self-service route; verify owner scope, initiate upstream revocation, mark
    local state, purge custody data, preserve uniform denial, and emit a
    secret-free event. Represent unresolved provider revocation as pending or
    incomplete rather than as a false success.
  - [ ] Implement exchange, lookup, verify-reauth, and revoke routes with one
    centralized `connection_unavailable` mapper for nonexistent, cross-tenant,
    cross-principal, and DEK/KEK unavailable cases, returning identical status,
    body, and bounded behavior without key, SQL, or provider diagnostics.
  - [ ] Enforce a common minimum response-time floor in the central typed error
    mapper for lookup, exchange, verify-reauth, and revoke denials (for example,
    15–25 ms of jitter-bounded delay) so missing `connectionId` and unauthorized
    `connectionId` paths cannot leak existence through response timing
    (ADR-021, REQ-053). Apply the floor to the complete denial path, not only
    the response body, and add timing-bound tests that compare missing,
    cross-tenant/cross-principal, and unavailable-key outcomes within the
    configured bound.
  - [ ] Require the central typed error mapper to handle every unexpected or
    unclassified error as a redacted, correlation-bound diagnostic: emit a
    redacted root-cause entry with a correlation `errorRef` to the structured
    audit/error sink, then return a stable `500` response containing
    `INTERNAL_ERROR` and the same `errorRef`, never logging or discarding the
    root cause outside the sink. The response must not expose secrets, stack
    traces, provider/key/SQL details, or raw exception text (ADR-008,
    ADR-021).
  - [ ] Require every mandatory audit event (exchange, refresh, unwrap, revoke,
    callback exchange, and route denial) to fail closed if `AuditLogSink`
    intake fails: never complete a durable mutation or return a `2xx` response
    unless mandatory audit recording is durably accepted, and never silently
    downgrade audit failure to success (ADR-008, ADR-021). Back this with an
    audit-intake fault-injection test that proves the sink failure returns a
    sanitized failure and no `2xx` durable completion.
  - [ ] Add route integration plus SQL/crypto tests for all four route mappings;
    prove identical non-enumerating output and verify only granular redacted
    reasons reach audit.
  - [ ] Implement `POST /internal/v1/oauth/exchange-callback` to independently
    verify claimed consent, exchange with broker-only secrets, enforce scope
    and `ACCOUNT_MATCH_ON_RECONNECT`, upsert generation in place, and return
    only non-secret metadata; never exchange without a valid atomic claim.
    Before any SHA-256 hashing, database lookup, or upstream exchange, strictly
    validate `state` as 32–256 characters matching
    `^[A-Za-z0-9._~-]+$`, `code` as 1–2048 printable ASCII characters
    (0x20–0x7E), `code_verifier` as 43–128 characters matching
    `^[A-Za-z0-9._~-]+$`, trimmed `providerAccountId` as 1–256 characters
    with no control characters (`[\x00-\x1F\x7F]`), and bounded callback
    parameters `iss <= 512`, `error <= 128`, and
    `error_description <= 512`; invalid or oversized input returns
    `400 Bad Request` and performs no hash, consent lookup, database write,
    or upstream exchange.
    Pin `redirect_uri` strictly from operator configuration:
    `/oauth/start` and the consent record derive it only from
    `app.baseUrl`/`ProviderInstanceConfig.redirectUri`, while callback exchange
    verifies exact equality with the provider instance configuration and never
    trusts `Host` or `X-Forwarded-Host`. Persist the pinned `redirect_uri` on
    the consent record and bind it to the authorization-code grant; before any
    upstream exchange, reject drift or a mismatch in the claimed consent,
    provider instance, and callback value (`RFC 6749 §4.1.3`, `ADR-025`,
    `ADR-027`). Return the same pinned value in the authorization and upstream
    token-exchange requests.
  - [ ] Harden callback validation HTTP: pin JWKS, OIDC issuer, and token-exchange
    origins against `ProviderInstanceConfig.allowedApiOrigins` and the
    consent/provider-instance configuration; require `https:` for non-loopback
    targets, reject URL userinfo and private/DNS-rebinding destinations unless
    explicitly permitted, force `redirect: 'error'`, merge caller and timeout
    `AbortSignal`s, and bound JWKS and token-response streams. Reject issuer,
    origin, redirect, or endpoint drift before exchange, and add unit and
    route tests for negative redirect, origin, issuer, timeout, bounded-read,
    and SSRF cases (`ADR-024`, `ADR-025`, `ADR-026`).
    Atomically claim only `pending -> exchanging` with
    `UPDATE ... WHERE state_hash = $1 AND status = 'pending' AND expires_at_utc > now() RETURNING *`
    and a bounded `claim_lease_expires_at_utc` (for example, 30 seconds);
    concurrent callers that see non-`pending` status return `409 Conflict`
    without upstream exchange.
  - [ ] Enforce ADR-027 terminal transitions: after `connections` and
    `credential_payloads` commit, transition `exchanging -> completed`, set
    `completed_at_utc`, and set `code_verifier = NULL`; on upstream code
    rejection, scope-ceiling violation, or `ACCOUNT_MATCH_ON_RECONNECT`
    mismatch, transition `exchanging -> failed`, set a sanitized `failure_code`,
    and set `code_verifier = NULL`; never revert a consumed authorization code
    to `pending`.
  - [ ] Implement stale-lease expiration cleanup: when
    `claim_lease_expires_at_utc <= now()` leaves an `exchanging` consent
    incomplete, treat it as expired/failed and purge `code_verifier`;
  - [ ] Add route integration tests proving `/oauth/start` and
    `/internal/v1/oauth/exchange-callback` never derive `redirect_uri` from
    `Host` or `X-Forwarded-Host`, and proving spoofed headers do not change the
    pinned authorization or upstream token-exchange value. Add callback drift
    tests for exact equality failures against both the consent record and
    provider instance configuration, including scheme, host, port, path, and
    trailing-slash differences; assert every rejection occurs before upstream
    token exchange.
    coordinate stale-lease recovery tests that require a clean
    `/oauth/start` restart.
  - [ ] Reject a claimed user-standing exchange when `providerAccountId` is
    missing, blank, or whitespace-only; trim before validation and identity
    construction, and perform no exchange, write, upsert, or fallback.
  - [ ] Add unit and SQL tests for provider-account extraction and reconnect:
    only trimmed non-empty user identities are accepted, service identity is
    canonicalized, and missing/blank/mismatched identities cannot bypass account
    matching or create cross-account reuse.
  - [ ] Add negative route/unit tests for
    `POST /internal/v1/oauth/exchange-callback` proving oversized `state`,
    `code`, `code_verifier`, `providerAccountId`, `iss`, `error`, and
    `error_description` fail with `400 Bad Request` before state hashing,
    consent/database lookup, or upstream exchange; cover invalid character sets
    and lower/upper boundaries.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker typecheck`
  - `yarn workspace @ai-crew-suite/token-broker lint`
  - `yarn workspace @ai-crew-suite/token-broker test:unit`
  - Route, SQL, crypto, callback-exchange, non-enumeration, and partial-revocation
    tests pass, including timing-bound denial and audit-intake fault-injection
    coverage.
  - `yarn depcruise`

### Phase P8: Harden Broker Administration and Regulated Lifecycle

- **Blast Radius:** `apps/token-broker` admin routes, startup configuration,
  service seeding, maintenance tasks, audit composition, and tests.

- **Entry Prerequisite:** P7 routes are operational and P0 has frozen the
  break-glass, dual-control, audit-ordering, and partial-state contracts.

- **Deliverables & Checklist:**
  - [ ] Enforce cryptographically attributed dual control unconditionally for
    every `/internal/v1/admin/*` break-glass mutation (`REQ-053`,
    `ADR-008`, `ADR-026`), rather than only in an optional or
    conditional mode: derive the initiating `operatorId` cryptographically
    from the verified mTLS/JWT identity and never accept operator identity
    from caller-supplied fields; require a distinct, cryptographically
    verified approver identity for every mutation, verify that
    `approverOperatorId !== operatorId`, validate the approver signature
    and approval-token freshness/revocation status, and reject self-approval,
    expired approval tokens, and revoked approvers. Require a mandatory,
    bounded `reason` and syntax-validated `ticketRef` on every break-glass
    mutation. Record only non-secret authorization/audit evidence containing
    the operator, approver, reason, ticket, auth method, and mutation outcome
    in a pre-mutation record written transactionally before the custody
    mutation commits; if audit intake fails, fail closed with
    `503 Service Unavailable` and `AUDIT_INTAKE_UNAVAILABLE` and do not
    commit or return `2xx`.
    Represent principal attribution as non-PII keyed
    `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)` and include an
    explicit `auditHmacKeyVersion` on every audit event. Source
    `tenantAuditHmacKey` only from the operator secret store/KMS secret boundary,
    never `app-config.yaml`. Scrub audit payloads before intake so they omit raw
    `providerAccountId`, email addresses, raw `entityRef`, sensitive ticket
    descriptions (retain only validated opaque `ticketRef`), and raw operator
    PII. The audit contract is governed exclusively by `ADR-008`, `RFC-004`,
    `REQ-012`, and `REQ-013`, never `RFC-007`.
  - [ ] Apply the P4 bounded KMS and Vault Transit concurrency/queue limiter
    to all `KeyProtectionProvider` operations used by regulated administration
    and lifecycle paths, including `rewrapKey`, `getKeyHealth`,
    `wrapKey`/`unwrapKey` for service-credential seed and live rotation, and
    maintenance sweeps (ADR-015, ADR-026). Preserve the startup-frozen
    `TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS` default `16` and
    `TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH` default `64`, startup validation,
    deterministic FIFO admission, immediate `AbortSignal` eviction from the
    queue, permit cleanup on every terminal outcome, and the sanitized
    `KMS_QUEUE_SATURATED` / `503` / `Retry-After` fail-fast response when
    `queued >= maxQueueDepth`. Admin and lifecycle code must not bypass the
    limiter or invoke a provider directly outside the wrapper. Add P8
    lifecycle/admission tests proving queue saturation and cancellation remain
    enforced across regulated rewrap, health, seed/rotation, and sweep paths
    while permit cleanup is preserved after success and failure.
  - [ ] Enforce a configurable concurrency limit across every
    `/internal/v1/admin/*` route. Add `TOKEN_BROKER_MAX_CONCURRENT_ADMIN_OPS`
    with a startup default of `2`; validate it as an integer from `1..16`
    before readiness and reject startup for missing, malformed, or
    out-of-range values. Fail admission saturation fast and release permits
    deterministically on success, error, and cancellation.
  - [ ] Enforce per-operator and global token-bucket rate limits across every
    `/internal/v1/admin/*` trigger (`POST /internal/v1/admin/credentials/revoke`,
    `/rewrap`, `/service`, `/principals/:principalId/offboard`, and
    `/credentials/sweep-idle`) for `SOC-2 CC6.1` and `ADR-026`. Load
    `TOKEN_BROKER_ADMIN_RATE_LIMIT_MAX` with a startup default of `10` and
    validate it as an integer from `1..120`; load
    `TOKEN_BROKER_ADMIN_RATE_LIMIT_WINDOW_MS` with a startup default of
    `60000` and validate it as an integer from `1000..300000`. Apply both
    per-`operatorId` and global admin ceilings to all listed admin triggers,
    reject exhausted-limit requests with `429 Too Many Requests` and
    `Retry-After`, and emit a redacted audit event on limit exhaustion.
    Add an admin rate-limit route test proving per-operator isolation,
    global exhaustion, `429`/`Retry-After`, and redacted exhaustion audit
    behavior across the admin routes.
  - [ ] Use single-flight guards for regulated `rewrap` and `sweep-idle`
    maintenance operations. Reject any overlapping invocation with
    `409 Conflict` instead of starting a duplicate run, and ensure the guard
    is cleared after every terminal outcome.
  - [ ] Add admin concurrency tests proving the aggregate
    `/internal/v1/admin/*` limit is enforced across route types and that
    overlapping `rewrap` or `sweep-idle` runs return `409 Conflict` while
    permit and single-flight cleanup are verified after success and failure.
  - [ ] Permit shared static admin bearer tokens only for local development
    when `NODE_ENV !== 'production'` and `regulatedMode !== true`; in every
    production or regulated deployment, prohibit shared static admin bearer
    authentication and fail startup if such a token is configured. Do not
    treat production or regulated status as an exemption from break-glass
    dual control: every `/internal/v1/admin/*` break-glass mutation requires
    the unconditional cryptographically attributed initiator/approver,
    reason/ticket, and pre-mutation audit controls above.
  - [ ] Enforce `ProviderInstanceConfig.allowedScopes` at the broker custody
    boundary and runtime composition, failing closed above the approved
    deployment scope ceiling.
  - [ ] Make credential rewrap idempotent and convergent; count only successful
    deprecated payload rewraps, report all remaining deprecated references,
    and derive `safeToDeleteAfterUtc` only from actual persisted last-reference
    or last-rewrap timestamps for that `(kek_id, kek_version)`: use
    `MAX(rewrapped_at_utc)` / `MAX(updated_at_utc)` as the evidence basis and
    add `TOKEN_BROKER_PITR_RETENTION_DAYS`; never infer safety from rotation
    state or the current time alone. For
    `POST /internal/v1/admin/credentials/rewrap`, return
    `safeToDeleteAfterUtc: null` when any live row still references that KEK
    version or when the persisted last-reference evidence is missing. Only
    return a timestamp when no live reference remains and actual persisted
    evidence is available. Derive this deletion evidence from actual
    retention/provider metadata plus the persisted timestamps and never permit
    repeated or false-safe completion.
    Load
    `TOKEN_BROKER_REWRAP_BATCH_SIZE` with a default of `100` and validate it at
    startup as an integer from `1..1000` before readiness. Cap every rewrap call
    at the startup-frozen batch size and enforce a strict absolute per-call
    maximum of `1000` rows, even if malformed or caller-supplied input requests
    a larger batch; continue convergently across calls and expose `hasMore`
    continuation. Read candidate rows through a short read query with no
    long-lived transaction, then execute each candidate KMS `rewrapKey` RPC
    outside every PostgreSQL transaction. Commit each rewrapped row only after
    the network call succeeds, in a separate fast single-row
    `compareAndSwapSecret` transaction bounded by the P6 local lock/statement
    timeouts; a CAS mismatch or row disappearance must fail closed for that row
    rather than clobber newer ciphertext. Never hold a database row lock across
    `rewrapKey`, refresh-provider rotation, or offboard revocation/network work
    (ADR-015, ADR-021).
  - [ ] Add and run one single compound PostgreSQL concurrency and fault-
    injection integration suite covering all eight broker race scenarios together
    against real PostgreSQL transactions/RLS (ADR-015, ADR-021, ADR-027): (1)
    provider refresh-token rotation succeeds, then local CAS commit fails or
    crashes; (2) local CAS commit succeeds, then the broker crashes before HTTP
    reply and a subsequent exchange reads the committed generation cleanly;
    (3) a refresh lease expires mid-provider-rotation while a second caller
    acquires the lease and stale overwrite is fenced; (4) concurrent reconnect
    callbacks target the same
    `(tenantId, principalKind, principalId, providerInstanceId,
    providerAccountId)` identity simultaneously; (5) a stale generation retry
    after a newer committed write fails closed without overwriting; (6) two
    concurrent callbacks race to claim the same `state_hash`, yielding one
    winner and a loser with `409 Conflict` and zero upstream calls; (7) a
    callback claim succeeds (`pending -> exchanging`) and is followed by
    upstream exchange failure, producing terminal `failed` with
    `code_verifier` purge; and (8) admin `rewrap` executes concurrently with live
    credential rotation and CAS detects the concurrent rotation without
    clobbering newly rotated ciphertext. P8 owns scenarios 1-5 and 8; P9
    extends this same compound suite with callback-claim scenarios 6-7 rather
    than replacing or duplicating the suite.
  - [ ] Implement one `upsertServiceCredential()` path for startup seed and live
    admin rotation, with service-standing validation, fresh DEK wrapping,
    atomic CAS, audit, non-regular file rejection, 64 KiB manifest and 16 KiB
    secret-file bounds, missing-env failure, no inline plaintext secret, and
    fully sanitized startup errors.
  - [ ] Add seed-loading tests for malformed and oversized manifests/files,
    directories/FIFOs/sockets/devices, missing env vars, inline secrets, and
    secret-canary redaction from every startup error.
  - [ ] Implement principal offboarding under `REQ-054` and `ADR-008` with
    break-glass attribution and durable partial/incomplete behavior:
    `POST /internal/v1/admin/principals/:principalId/offboard` must call
    `revokeGrant()` for every upstream provider grant, but if any call fails,
    times out, or reports an unsupported revocation operation, the route must
    never report complete erasure. Persist an explicit
    `offboarding_incomplete` status plus unresolved dependency tracking for
    each failed, timed-out, or unsupported provider grant and make that state
    retryable/continuable rather than dropping the dependency. Independently
    hard-delete live local custody rows (`credential_payloads`, `connections`,
    and `oauth_consents`) even when upstream revocation remains unresolved,
    then emit a non-PII keyed
    `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)` audit event
    with explicit `auditHmacKeyVersion`, preserving retained audit records
    only as permitted by `ADR-008` and never logging raw principal or grant
    identifiers in the payload. Omit raw `providerAccountId`, email addresses,
    raw `entityRef`, sensitive ticket descriptions, and raw operator PII,
    retaining only the validated opaque `ticketRef` and non-PII status/dependency
    evidence. Never claim complete erasure while any upstream grant remains
    unrevoked or unresolved. For
    `SOC-2 CC6.2`, GDPR, and HIPAA-regulated lifecycle handling, load
    `TOKEN_BROKER_OFFBOARD_MAX_CONNECTIONS` with a default of `200` and validate
    it at startup as an integer from `1..1000` before readiness. Process
    offboarding in bounded per-batch chunks and cap per-request volume at this
    startup-frozen ceiling; if more connections remain, stop before exceeding
    the ceiling and return explicit continuation/partial status
    `offboarding_incomplete` with `hasMore: true` rather than claiming complete
    erasure.
  - [ ] Implement an idle/dormant-credential sweeper with configurable 90-day
    default threshold, shared deterministic scheduled/manual path, paged
    tenant-scoped selection, provider revocation and local purge, expired
    consent pruning, pending/incomplete evidence, and secret-free audit. Sweep
    expired `exchanging` rows alongside expired `pending` rows: deterministically
    transition expired `exchanging` leases to terminal `expired` with
    `failure_code = 'exchange_lease_expired'` and purge `code_verifier`; do not
    re-attempt the consumed authorization code. Recover any connection upsert
    that committed before a crash by linking `resulting_connection_id` or
    surfacing the active connection without duplicate creation. For
    `SOC-2 CC6.2`, GDPR, and HIPAA bulk-lifecycle safety, load
    `TOKEN_BROKER_SWEEP_BATCH_SIZE` with a default of `100` and validate it at
    startup as an integer from `1..1000` before readiness. Cap each sweep
    execution to at most `batchSize` dormant connections and at most `batchSize`
    expired `oauth_consents`, with bounded PostgreSQL transactions/locks and
    bounded upstream revocation bursts. Return
    `{ sweptConnectionsCount, prunedConsentsCount, hasMore }` and set `hasMore`
    only when an additional bounded batch remains, so large backlogs drain safely
    through continuation.
  - [ ] Require the complete mandatory, redacted audit event taxonomy for every
    OAuth and regulated lifecycle outcome (`ADR-008`, `RFC-004`, `REQ-012`,
    `REQ-013`):
    OAuth consent initiation (`oauth.consent_start`), atomic callback state claim
    (`oauth.consent_claim`), and consent verification/callback failure
    (`oauth.consent_failure`); credential exchange
    (`credential.exchange`/`credential.exchange_failed`), refresh
    (`credential.refresh`/`credential.refresh_failed`), and unwrap
    (`credential.unwrap`/`credential.unwrap_failed`); connection lookup
    (`connection.lookup`), reauth verification
    (`connection.reauth_verify`), list/revoke denial
    (`connection.list_denied`/`connection.revoke_denied`), and self-service/admin
    revocation (`connection.revoke`) including the durable
    `revocation_pending` partial state; lifecycle maintenance
    (`credential.rewrap`, `service_credential.upsert`,
    `principal.offboard`) including the durable
    `offboarding_incomplete` partial state, and `credential.idle_sweep`.
    When primary audit intake fails closed, emit
    `audit.intake_failed` / `audit.system_degraded` to secondary emergency
    telemetry and record degradation/recovery, rather than returning success or
    silently retrying/downgrading the durable audit requirement. Distinguish
    durable intake from WORM-protected acknowledgement and govern WORM/SIEM
    behavior exclusively under `ADR-008`, `RFC-004`, `REQ-012`, and `REQ-013`;
    RFC-007 is never an audit-authority reference.
  - [ ] Require every `/internal/v1/admin/*` break-glass mutation and every
    `offboard` / `sweep-idle` lifecycle operation to write a non-secret,
    attributable pre-mutation authorization and audit record transactionally
    or through a transactional outbox before the custody mutation commits and
    before any `2xx` completion is returned (`ADR-008`, `RFC-004`, `REQ-012`,
    `REQ-013`). The record
    shall bind the cryptographically verified initiator and distinct approver
    identities, bounded reason, syntax-valid ticket reference, auth method,
    and mutation action. If audit intake fails, fail closed with
    `503 Service Unavailable` and `AUDIT_INTAKE_UNAVAILABLE`; do not commit
    or return a success response, and do not silently retry or downgrade the
    durable audit requirement.
    Add fault-injection coverage for every admin mutation class and lifecycle
    path proving transaction/outbox rollback or durable delayed intake leaves
    no `2xx` success and no silently committed state.
  - [ ] Validate `CustodyMode` in Backstage, worker, and broker startup; reject
    broker boot in `external-broker`, reject production
    `'ephemeral-interactive'` unless the deployment explicitly requires its
    documented interactive-only behavior, and reject invalid combinations before
    readiness. Use exactly
    `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`;
    do not accept an `'ephemeral'` alias. Keep
    `@ai-crew-suite/storage-postgres/broker` as the P0-frozen ADR-022 broker-only
    entrypoint and prohibit imports outside `apps/token-broker`.
  - [ ] Wire broker-only `TOKEN_BROKER_KEY_PROVIDER` selection and provider
    credentials for local, Vault Transit, AWS KMS, GCP KMS, and Azure Key Vault;
    keep the config absent from Backstage and worker; reject local-node in
    regulated mode. In `apps/token-broker`, load `TOKEN_BROKER_KEY_ID` as the
    active wrapping KEK and optional `TOKEN_BROKER_ALLOWED_KEK_IDS` as a
    comma-separated list of legacy KEKs permitted during rotation windows, and
    freeze both inputs into a startup-frozen `ReadonlySet<string>` (ADR-015,
    ADR-026). Before every `unwrapKey` or `rewrapKey` call, every
    `KeyProtectionProvider` wrapper must assert
    `allowedKekIds.has(envelope.kekId)` and
    `envelope.kekProvider === activeProvider`; both checks must happen before
    invoking any cloud KMS or Vault Transit SDK/HTTP endpoint, preventing
    unapproved-KEK use and cross-account KMS confused-deputy invocations.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker typecheck`
  - `yarn workspace @ai-crew-suite/token-broker lint`
  - `yarn workspace @ai-crew-suite/token-broker test:unit`
  - Every `/internal/v1/admin/*` break-glass mutation passes
    cryptographically attributed dual-control tests proving that
    `operatorId` comes only from verified mTLS/JWT identity, caller-supplied
    identity is ignored or rejected, approver identity is distinct and
    cryptographically verified, self-approval and expired/revoked approval
    signatures or tokens are rejected, reason bounds and ticket syntax are
    enforced, and the non-secret authorization/audit record is written
    transactionally before mutation commits (`REQ-053`, `ADR-008`,
    `ADR-026`). Break-glass audit-before-mutation fault-injection tests
    pass for every admin mutation class and prove `503
    AUDIT_INTAKE_UNAVAILABLE` prevents any custody mutation and `2xx`
    response.
  - Audit payload contract tests prove keyed HMAC-SHA-256 non-PII principal
    attribution, explicit `auditHmacKeyVersion` propagation, operator-secret-store
    key sourcing (never `app-config.yaml`), and omission of raw
    `providerAccountId`, email addresses, raw `entityRef`, ticket descriptions,
    and raw operator PII. Tamper-evident audit, append-only intake, and
    WORM-acknowledgment tests trace exclusively to `ADR-008`, `RFC-004`,
    `REQ-012`, and `REQ-013`, never `RFC-007`.
  - Shared static admin bearer tokens are present only in local development
    configurations where `NODE_ENV !== 'production'` and `regulatedMode !== true`;
    startup tests prove configuration in production or regulated mode fails
    startup before readiness. Rewrap, seed redaction, offboard, sweep,
    custody-mode, and partial-state tests pass.
  - Startup configuration is frozen and validated for
    `TOKEN_BROKER_SWEEP_BATCH_SIZE` (default `100`, integer `1..1000`),
    `TOKEN_BROKER_OFFBOARD_MAX_CONNECTIONS` (default `200`, integer `1..1000`),
    and `TOKEN_BROKER_REWRAP_BATCH_SIZE` (default `100`, integer `1..1000`);
    missing, malformed, and out-of-range values fail startup before readiness.
    `TOKEN_BROKER_ADMIN_RATE_LIMIT_MAX` is frozen at startup with a default of
    `10` and integer validation `1..120`, and
    `TOKEN_BROKER_ADMIN_RATE_LIMIT_WINDOW_MS` is frozen at startup with a
    default of `60000` and integer validation `1000..300000`; missing,
    malformed, and out-of-range values fail startup before readiness.
    The admin rate-limit route test passes for both per-operator and global
    ceilings across every `/internal/v1/admin/*` trigger.
  - Phase P8 batch-limit and continuation tests prove: an idle sweep never
    exceeds `batchSize` for either dormant connections or expired
    `oauth_consents` and returns
    `{ sweptConnectionsCount, prunedConsentsCount, hasMore }`; principal
    offboarding caps per-request connection volume, returns
    `offboarding_incomplete` / `hasMore` when continuation is required, and
    never claims complete erasure for unresolved work; and KEK rewrap caps every
    call below or at `1000` rows and provides `hasMore` continuation for remaining
    deprecated payloads. These ceilings are verified for
    `SOC-2 CC6.2`, GDPR, and HIPAA-regulated lifecycle behavior.
  - The one compound PostgreSQL concurrency and fault-injection integration
    suite passes for real-transaction/RLS scenarios 1-5 and 8 above (the P9
    callback-claim scenarios 6-7 are required in the same suite).
  - `yarn depcruise`

### Phase P9: Deliver Backstage Connected Accounts and OAuth Consent

- **Blast Radius:** `plugins/platform-backend`; `plugins/platform`;
  `app-config.yaml`; `app-config.modern.yaml`; optional Backstage config schema;
  route, client, component, and accessibility tests.

- **Entry Prerequisite:** P1 public clients, P6 consent schema/RLS, P7 broker
  routes, and P8 lifecycle semantics pass.

- **Deliverables & Checklist:**
  - [ ] Replace the legacy paired `connectionLookupUrl`/static-token parser with
    explicit `mode`, `baseUrl`, `externalProvider`, `externalConsentUrl`,
    `providerInstances`, `allowedPostConnectOrigins`,
    `allowLoopbackPostConnectRedirect`, and
    `maxPendingConsentsPerPrincipal` configuration. Preserve legacy compatibility
    with `aiCrewSuite.tokenBroker.connectionLookupUrl` plus
    `aiCrewSuite.tokenBroker.internalServiceToken`, but apply deterministic
    precedence: when both configurations are present,
    `aiCrewSuite.tokenBroker.baseUrl` plus workload authentication take
    precedence over `connectionLookupUrl` plus `internalServiceToken`; legacy
    keys shall never override the new path. Emit at most one redacted startup
    deprecation warning per process when legacy keys are used, state that they
    are deprecated, omit all key values and tokens, and do not log or expose
    secret-bearing configuration. Update both app-config examples and strict
    Backstage schemas. Verify legacy and new configurations pass strict
    Backstage config validation through both `config.d.ts` and
    `app-config.schema.json`, including unknown-key rejection and valid
    legacy/new fixture coverage.
  - [ ] Preserve the P0 ADR-022 boundary in Backstage composition: no
    `platform-backend` import may use
    `@ai-crew-suite/storage-postgres/broker`; broker custody remains imported
    and composed only by `apps/token-broker`.
  - [ ] Standardize both app-config examples and Backstage startup validation on
    the exact `CustodyMode` union
    `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`
    (ADR-015 and `packages/workflow-core`). Reject `'ephemeral'` rather than
    accepting an alias or silently falling back.
  - [ ] Expose authenticated
    `GET /api/ai-crew-suite/connections` on the backend, add
    `PlatformClient.listConnections()`, and render the Connected Accounts table
    with standard Backstage components. Wire this route in
    `plugins/platform-backend` to `ConnectionManagementClient.listConnections`
    for `POST /internal/v1/connections/list`; do not use the run-admission
    `ConnectionBindingClient`/`ConnectionLookupClient` for this self-service
    endpoint (ADR-021, ADR-026, ADR-027). In `plugins/platform-backend` and
    `plugins/platform`, expose and render non-secret account metadata that
    combines operator-configured provider-instance `displayName` with a
    user-friendly account display label, plus granted `scopes` and
    `lastUsedAtUtc`; keep raw upstream `providerAccountId` values masked or
    hidden by default, with optional support-only reveal. Implement explicit
    UI states and API handling for `loading`, `empty`, HTTP `429` consent/rate
    exhaustion, `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`, upstream/broker failures,
    and unexpected errors, with no secret or provider-internal diagnostic
    leakage.
  - [ ] Expose authenticated
    `DELETE /api/ai-crew-suite/connections/:connectionId`, derive identity from
    the Backstage session, delegate to `ConnectionManagementClient.revokeConnection`,
    add `PlatformClient.disconnectConnection(connectionId)`, and render
    Disconnect behind a confirmation dialog before the API call. Wire
    `plugins/platform-backend` to `POST /internal/v1/connections/revoke` through
    `ConnectionManagementClient` rather than the run-admission lookup client
    (ADR-021, ADR-026, ADR-027). Disable Disconnect, OAuth
    Connect, and Reconnect buttons while their actions are in flight so
    double-clicks cannot start duplicate actions, and provide explicit Retry
    controls for transient upstream/broker and network failures. Track partial
    disconnect resolution as an explicit **`Revocation Pending`** UI state
    whenever upstream provider revocation or local purge remains unresolved;
    never render a `"Disconnected"` state for `revocation_pending`. Prove
    cross-principal requests receive a non-enumerating denial.
  - [ ] Wire authenticated
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` to
    create a server-side `oauth_consents` row and return JSON
    `{ authorizationUrl }` only from the frozen provider-instance catalog.
    Requiring Backstage session authentication plus anti-CSRF/header-origin
    validation under ADR-027 (`Origin` / `Sec-Fetch-Site: same-origin` /
    Backstage bearer token), the route must reject cross-origin `POST` and
    unauthenticated `GET` requests fail closed because browser link-prefetching,
    crawlers, and cross-site `GET` triggers must not mint consent rows or
    exhaust `maxPendingConsentsPerPrincipal`. The route must require
    `code_challenge_method=S256` (`RFC 7636`) for every user OAuth2
    authorization flow and every declarative preset
    (`rfc6749-standard`, `json-basic-auth`, `rotating-refresh-discovery`,
    `nested-user-token`, including GitHub and Atlassian) under `ADR-025` and
    `ADR-027`; reject `code_challenge_method=plain` or disabled PKCE at config
    validation time and verify `code_challenge_method=S256` in authorization
    URL tests. Pin `redirect_uri` only from operator-configured `app.baseUrl`
    or `ProviderInstanceConfig.redirectUri`; spoofed `Host` and
    `X-Forwarded-Host` values must have no effect, and the exact pinned value
    must be persisted and bound to the consent record.
  - [ ] Add typed `PlatformClient.startOAuthConsent(providerInstanceId, options)`
    to issue an authenticated `POST` request to
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start`,
    validate the returned `{ authorizationUrl }` JSON, navigate the browser,
    preserve an optional validated post-connect route, and handle unsupported
    external-consent mode without invalid navigation. In `external-broker`
    mode, return or render clear explanatory messaging that self-service OAuth
    consent is managed externally and that no Backstage broker callback or local
    custody exchange is available; do not expose a misleading Connect action
    when `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` is returned.
  - [ ] Wire Connect and Reconnect actions in Connected Accounts and
    `AWAITING_REAUTH` run banners. Both surfaces shall support explicit
    Reconnect actions, accessible in-flight/error/success handling, transient
    retry controls, and external-broker fallback. Announce async state updates
    and OAuth return errors from `?oauthError=...` through `aria-live`, and
    manage keyboard focus for dialogs, post-action state changes, OAuth return
    notifications, and reconnection focus.
  - [ ] Add frontend client and component tests for authorization navigation,
    malformed/missing URLs, unsupported mode, list/connect/reconnect/disconnect
    behavior, loading/empty/429/external/unsupported/upstream/broker error
    states, revocation-pending behavior (including no `"Disconnected"` rendering),
    masked account IDs, retry and in-flight double-click prevention,
    confirmation dialogs, `aria-live` and keyboard focus, accessibility, and
    `AWAITING_REAUTH` reauth. Add React component and `axe` accessibility tests
    covering every UI state, including external-broker messaging and every
    async/transient/terminal state.
  - [ ] Set `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on every
    OAuth start and callback response.
  - [ ] Validate every post-connect redirect as a safe single-slash relative
    path, `app.baseUrl` origin, explicitly allowed loopback CLI URL, or exact
    configured HTTPS origin; reject wildcards and default loopback according
    to regulated mode.
  - [ ] Persist short-lived tenant/principal/provider-instance/scope-bound
    single-use consent with cryptographic raw state, hashed state only in
    storage, encrypted or bound PKCE verifier, and purge/recovery semantics
    aligned with the P0 claim state machine.
  - [ ] Enforce a default per-principal pending-consent cap of 10 with configured
    bounds 1–100, prune expired rows, atomically check/insert, return 429 on
    cap/rate exhaustion, and rate-limit both start and callback routes by
    tenant/principal.
  - [ ] Consume callback state atomically in a tenant transaction, scrub `code`
    and `state`, tolerate `SameSite=Strict` through the P0 recovery design,
    bound callback timing, forward bounded data to the broker, and reject
    malformed, expired, replayed, mismatched, or tampered state through one
    secret-free result.
  - [ ] Enforce strict OAuth start and callback input bounds before any SHA-256
    hashing, database lookup, or upstream exchange:
    `state` is 32–256 characters matching `^[A-Za-z0-9._~-]+$` (state is
    validated before hashing); `code` is 1–2048 printable ASCII characters
    (0x20–0x7E); `code_verifier` is 43–128 characters matching
    `^[A-Za-z0-9._~-]+$`; trimmed `providerAccountId` is 1–256 characters
    with no control characters (`[\x00-\x1F\x7F]`); `iss <= 512`, `error <=
    128`, `error_description <= 512`, and `postConnectRedirectUri <= 2048`
    characters. Oversized or malformed start/callback/verifier/provider-account
    parameters must fail closed with `400 Bad Request` before hashing, consent
    lookup, DB access, or broker/upstream exchange.
  - [ ] Add negative
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` and
    `/oauth/callback` route tests proving
    oversized `state`, `code`, `code_verifier`, `providerAccountId`, `iss`,
    `error`, `error_description`, and `postConnectRedirectUri` parameters
    return `400 Bad Request` before hashing or DB access; also add character-
    set and boundary cases and assert oversized callback parameters never reach
    `OAuthCallbackExchangeClient` or an upstream exchange.
  - [ ] Implement `/oauth/callback` as an RLS-preserving recovery boundary:
    never query `oauth_consents` or call `inTenantTransaction(tenantId, ...)`
    until the route has verified the server-derived
    `(tenantId, principalId)` session context. A cookie-less cross-site
    callback arrival must use a same-origin top-level resume hop, or the
    narrowly scoped binding-cookie plus same-origin `POST` confirmation hop,
    to re-attach the browser's `SameSite=Strict` Backstage session cookie.
    Only after that resume/confirmation hop verifies the session context may
    the route claim and exchange the consent under tenant RLS. If no valid
    session remains because it genuinely expired, redirect to Backstage login
    with only `?oauthError=session_expired`; do not reveal tenant or principal
    data and do not use callback state, binding cookies, or broker results as
    an RLS identity substitute.
  - [ ] Conclude callback with a clean 302/303 redirect or validated
    post-connect redirect that never includes `code`, `state`, or verifier in
    the `Location` URL. Redirect expired or failed consents cleanly to the
    Backstage UI with only the safe `?oauthError=consent_expired` indicator
    (never raw error text), so the user can restart
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start`.
  - [ ] Harden against OAuth Mix-Up: obtain provider instance only from the
    claimed consent row, reject callback provider override, validate RFC 9207
    `iss` against pinned issuer or authorization origin, and fail before broker
    exchange.
  - [ ] Atomically claim one pending consent with
    `UPDATE ... WHERE state_hash = $1 AND status = 'pending' AND expires_at_utc > now() RETURNING *`,
    setting a bounded `claim_lease_expires_at_utc` (for example, 30 seconds)
    and transitioning `pending -> exchanging`. A concurrent duplicate callback
    that observes non-`pending` status must receive replay/conflict behavior
    and must perform no second code exchange. **Transaction 1 (Atomic Claim:
    `pending -> exchanging`)** must retain `code_verifier` in `oauth_consents`
    and return it in memory to `platform-backend`, so
    `OAuthCallbackExchangeClient.exchangeCallback(...)` can forward it to
    `apps/token-broker`.
  - [ ] Enforce the exact ADR-027 two-transaction terminal protocol:
    **Transaction 2 (Terminal Finalization:
    `exchanging -> completed | failed`)** runs after the broker RPC completes,
    setting `status = 'completed' | 'failed'` and purging `code_verifier`
    (`NULL`) at that point. Success sets `completed_at_utc`; failure on upstream
    code rejection, scope-ceiling violation, or `ACCOUNT_MATCH_ON_RECONNECT`
    mismatch sets a sanitized `failure_code`. Never revert a consumed
    authorization code to `pending`. Losers of duplicate callbacks must retain
    explicit `409/already-completed` behavior.
  - [ ] Implement stale exchange-lease expiration under ADR-027: for an
    `oauth_consents` row in `exchanging`, active unexpired leases
    (`claim_lease_expires_at_utc > now()`) return `409 Conflict`
    (`exchange_in_progress`) to duplicate callbacks and perform no second
    exchange; expired leases (`claim_lease_expires_at_utc <= now()`) are
    deterministically transitioned to terminal `expired` with
    `failure_code = 'exchange_lease_expired'` and `code_verifier = NULL` during
    sweep/cleanup, never re-attempting the authorization code. If the connection
    upsert committed
    before a crash, link `resulting_connection_id` or surface the active
    connection without duplicate creation. `/oauth/callback` must redirect
    expired or failed consents to the Backstage UI with the safe
    `?oauthError=consent_expired` indicator and no raw error text, allowing
    the user to restart
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start`.
  - [ ] Add startup configuration tests for `maxPendingConsentsPerPrincipal`,
    including default 10, valid 1–100 range, invalid below/above bounds, and
    fail-before-readiness behavior.
  - [ ] Add consent-store/route tests proving the `(N + 1)`th concurrent pending
    consent fails with 429, expiry pruning frees capacity, and the cap is never
    exceeded.
  - [ ] Add replay, expiry, CSRF, connector-change, scope, account-substitution,
    reconnect, and log-scrubbing integration tests.
  - [ ] Add dedicated consent-start and `/oauth/callback` route tests:
    `POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` route
    tests must use authenticated `POST` requests and prove that a cross-origin
    `POST` and an unauthenticated
    `GET /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` fail
    closed, with no consent-row or pending-capacity mutation. For fixed
    `redirect_uri` pinning: set conflicting `Host` and `X-Forwarded-Host`
    headers and prove they neither alter `authorizationUrl` nor reach the
    upstream token exchange; prove callback values that differ from the
    consent/provider-instance pinned value are rejected before
    `OAuthCallbackExchangeClient` and upstream exchange, and cover exact
    scheme, host, port, path, and trailing-slash drift.
  - [ ] Add a route test that simulates a cookie-less cross-site
    `GET /oauth/callback` arrival under `SameSite=Strict` behavior, verifies
    that no consent lookup or RLS transaction occurs at that arrival, then
    follows the same-origin session-authenticated resume hop and completes
    the exchange under the recovered, verified tenant RLS context.
  - [ ] Add header and clean-redirect tests for no-referrer, no-store, and
    absence of `code` and `state`.
  - [ ] Add cross-provider code replay and issuer-mismatch callback tests that
    fail before `OAuthCallbackExchangeClient` is called.
  - [ ] Add concurrent duplicate-callback tests, including browser prefetch and
    double-click races, proving one exchange attempt, one connection outcome,
    and explicit `409/already-completed` behavior for the loser. Include these
    duplicate-claim assertions in the P8/P9 compound PostgreSQL concurrency and
    fault-injection integration suite: scenario 6 requires one winner claiming
    the same `state_hash` and the loser to receive `409 Conflict` with zero
    upstream calls under real PostgreSQL transactions/RLS.
  - [ ] Add stale-lease and terminal-transition tests proving:
    expired/completed/failed/other non-`pending` states fail atomically with
    `409 Conflict` and no upstream exchange; stale leases transition to
    expired/failed and purge `code_verifier`; successful callbacks set
    `completed_at_utc` and purge `code_verifier`; and upstream rejection,
    scope-ceiling violation, and `ACCOUNT_MATCH_ON_RECONNECT` mismatch set
    sanitized `failure_code` and purge `code_verifier`. Include scenario 7 in
    the same P8/P9 compound PostgreSQL concurrency and fault-injection
    integration suite: callback claim success (`pending -> exchanging`) followed
    by upstream exchange failure must atomically finalize `failed` and purge
    `code_verifier` under real PostgreSQL transactions/RLS.
  - [ ] Integrate the P6 tests for raw state omission, state-hash-only lookup,
    RLS, and percentile-bounded mismatch behavior into the OAuth route
    acceptance suite.
  - [ ] Require `platform-backend` OAuth and connections route error mapping to
    emit a redacted structured diagnostic with a correlation `errorRef` to the
    configured audit/error sink for unexpected `500` failures (ADR-008,
    ADR-021). Never silently discard the underlying error or return a raw
    exception, stack, secret, or provider/key/SQL diagnostic; return a stable
    `INTERNAL_ERROR` response correlated by `errorRef`. Add route tests for
    unexpected callback/list/connect/disconnect failures proving the sink
    receives the redacted diagnostic and the client response never exposes the
    root cause.
  - [ ] Require the complete mandatory, redacted audit event taxonomy for every
    OAuth and regulated lifecycle outcome (ADR-008, ADR-021, ADR-027):
    OAuth consent initiation (`oauth.consent_start`), atomic callback state claim
    (`oauth.consent_claim`), and consent verification/callback failure
    (`oauth.consent_failure`); credential exchange
    (`credential.exchange`/`credential.exchange_failed`), refresh
    (`credential.refresh`/`credential.refresh_failed`), and unwrap
    (`credential.unwrap`/`credential.unwrap_failed`); connection lookup
    (`connection.lookup`), reauth verification
    (`connection.reauth_verify`), list/revoke denial
    (`connection.list_denied`/`connection.revoke_denied`), and self-service/admin
    revocation (`connection.revoke`) including the durable
    `revocation_pending` partial state; lifecycle maintenance
    (`credential.rewrap`, `service_credential.upsert`,
    `principal.offboard`) including the durable
    `offboarding_incomplete` partial state, and `credential.idle_sweep`.
    When primary audit intake fails closed, emit
    `audit.intake_failed` / `audit.system_degraded` to secondary emergency
    telemetry and record degradation/recovery, rather than returning success or
    silently retrying/downgrading the durable audit requirement. Audit delivery
    must distinguish durable primary intake from WORM-protected acknowledgement
    and must follow the governing ADR-008/RFC-004/REQ-012/013 audit authority.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/plugin-platform-backend typecheck`
  - `yarn workspace @ai-crew-suite/plugin-platform-backend lint`
  - `yarn workspace @ai-crew-suite/plugin-platform-backend test:unit`
  - `yarn workspace @ai-crew-suite/plugin-platform typecheck`
  - `yarn workspace @ai-crew-suite/plugin-platform lint`
  - `yarn workspace @ai-crew-suite/plugin-platform test:unit`
  - Strict config startup, backend route, SQL/RLS, OAuth replay/mix-up/race, UI
    accessibility, connect/reconnect/disconnect, and external-mode tests pass.
  - `plugins/platform-backend` and `plugins/platform` list/disconnect APIs and
    React components explicitly cover loading, empty, `429`,
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`, and upstream/broker/other failure
    states; provider-instance `displayName`, friendly account labels, granted
    scopes, and `lastUsedAtUtc` are rendered while raw `providerAccountId`
    remains hidden/masked by default with support-only reveal.
  - In-flight actions are disabled to prevent double-clicks, transient failures
    expose Retry controls, every Disconnect action requires confirmation, and
    unresolved upstream revocation or local purge remains visible as
    **`Revocation Pending`** (never `"Disconnected"` for `revocation_pending`)
    under `REQ-642`.
  - Async state updates, `?oauthError=...` callback errors, dialogs, focus
    transitions, and reconnection notifications have verified `aria-live`
    announcements and keyboard focus management; React component tests and `axe`
    results cover every state, and Reconnect is available from both Connected
    Accounts and `AWAITING_REAUTH` run banners.
  - `external-broker` mode renders clear messaging that consent is managed
    externally, and React/`axe` tests cover the external-broker, unsupported,
    retry, revocation-pending, empty, loading, error, and success states.
  - The P8/P9 compound PostgreSQL concurrency and fault-injection integration
    suite passes unchanged as one suite for all eight race scenarios; P9
    coverage is complete when callback-claim scenarios 6-7 pass under real
    PostgreSQL transactions/RLS together with P8 scenarios 1-5 and 8.
  - `yarn depcruise`

### Phase P10: Prove External-Broker Conformance and Implement Tier 1 Adapters

- **Blast Radius:** `packages/token-broker-client`; `packages/token-broker-external-aws`,
  `packages/token-broker-external-gcp`, `packages/token-broker-external-azure`;
  OIDC/RFC 8693 and Vault/OpenBao REST implementations in core or dedicated
  zero-SDK adapter packages; `plugins/platform-backend` and
  `apps/execution-worker` client selection wiring.

- **Entry Prerequisite:** P0 external contract, P1 extension seams, P9
  external-consent behavior, and P6 external-broker migration isolation are
  green.

- **Deliverables & Checklist:**
  - [ ] Build a fake external-broker conformance harness and prove
    `external-broker` mode omits `apps/token-broker`, broker custody migrations,
    local KMS initialization, `KeyProtectionProvider` initialization, and
    `PostgresCredentialStore`.
  - [ ] Require `external-broker` initialization and every optional adapter
    factory (OIDC/RFC 8693, Vault/OpenBao, AWS Secrets Manager, GCP Secret
    Manager, and Azure Key Vault) to emit structured, secret-free startup
    diagnostics under the ADR-026 implementation seam. Diagnostics shall
    identify the selected custody mode (`external-broker`) and configured
    `externalProvider` ID; the selected external adapter implementation package
    and exact package/version; the exact missing optional peer dependency
    package name and actionable install guidance when an optional cloud SDK is
    absent; and the client/adapter protocol-version compatibility check,
    which shall fail closed with an exact
    `EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH` classification instead of
    starting. Diagnostics shall also identify the active workload-identity
    mechanism and assumptions (for example AWS IRSA/default chain, GCP ADC,
    Azure Workload Identity, Kubernetes/JWT OIDC, or Vault token/AppRole),
    report whether an operator `externalConsentUrl` is configured or self-service
    OAuth consent will fail closed with
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`, and explicitly confirm that silent
    fallback to `kms-envelope-custody` or `ephemeral` is disabled. Missing
    optional peer SDKs shall use the exact
    `EXTERNAL_ADAPTER_OPTIONAL_PEER_MISSING` classification and shall include
    the missing package name plus the package-manager install command or
    workspace add guidance; external-broker fallback-attempt failures shall use
    the exact `EXTERNAL_BROKER_FALLBACK_PROHIBITED` classification.
  - [ ] Run one shared `ExternalBrokerBundleV1` conformance harness against the
    built-in client bundle and each of the five external adapters:
    OIDC/RFC 8693, Vault/OpenBao, AWS, GCP, and Azure. The harness shall prove
    `protocolVersion: 1`, the required `acquire` port, and every port exposed
    by an implementation against the contract expectations for
    `TokenBroker` / `ExternalSecretResolver`, `ConnectionBindingPort`,
    `ConnectionManagementPort`, and `ExternalConsentPort`. For every optional
    port omitted by an implementation, the harness shall prove an explicit
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` result and zero fallback to the
    built-in implementation, `kms-envelope-custody`, `ephemeral-interactive`,
    or any other capability. Unsupported-operation assertions and no-fallback
    assertions are mandatory for the built-in bundle and every external adapter
    (ADR-026).
  - [ ] Verify standard OIDC/RFC 8693 token exchange, Vault/OpenBao KV v2 and
    dynamic secrets, and AWS, GCP, and Azure Secret Manager behavior.
  - [ ] Verify an operator external IdP/portal consent URL is returned/redirected
    when available or fails explicitly with
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`.
  - [ ] Strictly prohibit vendor SDKs inside
    `@ai-crew-suite/token-broker-client` and
    `@ai-crew-suite/token-broker-runtime`: they shall export only fixed ports,
    contracts, and zero-SDK implementations (`LocalNodeCryptoKeyProvider`,
    REST `VaultTransitKeyProtectionProvider`, the OIDC/RFC 8693 `fetch`
    client, and the Vault/OpenBao REST resolver). Both packages shall have
    zero `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` entries in
    `dependencies` or `peerDependencies`. Package the AWS, GCP, and Azure
    Secret Manager SDK implementations only in independently installable
    `packages/token-broker-external-aws`,
    `packages/token-broker-external-gcp`, and
    `packages/token-broker-external-azure`, imported exclusively at
    composition roots (`apps/token-broker`, `plugins/platform-backend`, and
    `apps/execution-worker`). Register implementations through documented
    extension seams, never by core-package SDK dependencies (ADR-015,
    ADR-021, ADR-026).
  - [ ] Implement the five external adapters with strict package boundaries:
    OIDC/RFC 8693 client covering Keycloak/Entra/Okta/Ping/Authentik and
    Vault/OpenBao KV v2/dynamic resolver as zero-SDK implementations (in core
    packages or dedicated zero-SDK adapter packages), plus AWS Secrets Manager
    in independently installable `packages/token-broker-external-aws`, GCP
    Secret Manager in independently installable
    `packages/token-broker-external-gcp`, and Azure Key Vault Secrets in
    independently installable `packages/token-broker-external-azure`.
  - [ ] Keep cloud SDK dependencies optional in their adapter packages; use
    lightweight `fetch` for OIDC/RFC 8693 and Vault/OpenBao REST.
  - [ ] Wire `aiCrewSuite.tokenBroker.externalProvider` in Backstage and worker
    while preserving operator overrides through the client extension point and
    `createExecutionWorker({ tokenBroker })`.
  - [ ] Run the fake/built-in conformance suite and provider-specific mock tests
    against all five adapters, including missing peer, timeout, malformed
    response, auth, and regional/issuer configuration diagnostics.
  - [ ] Require OIDC/RFC 8693 external-broker clients, Vault/OpenBao KV v2 and
    dynamic REST adapters, and AWS/GCP/Azure Secret Manager endpoint overrides
    to enforce `https:` for non-loopback targets, exact pinned issuer and origin
    checks, AWS region/AWS endpoint, GCP project/location/endpoint, and Azure
    Key Vault origin checks, `redirect: 'error'`, merged caller/timeout
    `AbortSignal`s, and bounded streaming response reads. Reuse the P1 hardened
    outbound helper and reject URL userinfo, private/DNS-rebinding destinations,
    redirects, issuer/origin drift, region drift, timeout failures, and
    oversized responses. Verify these negative redirect, origin, SSRF,
    timeout, and bounded-response cases across the adapter conformance suite
    (`ADR-024`, `ADR-025`, `ADR-026`).
  - [ ] Support optional, startup-frozen, operator-configured sovereignty
    ceilings across OIDC/RFC 8693 and every external secret-manager adapter:
    `approvedIssuers`, `cloudAccountScope`, `allowedRegions` (or an explicit
    residency ceiling), exact `pinnedSecretManagerEndpoint` and
    `pinnedKmsEndpoint` values where applicable, and exact provider/account
    destination origins. Validate configuration at startup and revalidate the
    resolved issuer, account/project/subscription scope, region/residence,
    endpoint origin, and provider/account destination immediately before each
    outbound external-broker/provider call. Any mismatch, unresolved target,
    origin drift, redirect, or region/account escape shall fail closed without
    dispatch or fallback (`ADR-025`, `ADR-026`). Add negative issuer,
    region/residency, endpoint-origin, account/project, and exact-destination
    mismatch tests for all five adapters.
  - [ ] Update client and adapter documentation with supported modes, provider
    IDs, configuration, workload-identity assumptions, peer diagnostics,
    unsupported behavior, and extension examples.

- **Exit Verification Gate:**
  - `yarn workspace @ai-crew-suite/token-broker-client typecheck`
  - `yarn workspace @ai-crew-suite/token-broker-client test:unit`
  - Typecheck and unit test commands for every optional adapter workspace.
  - Phase P10 diagnostic tests pass for `external-broker` initialization and
    every OIDC/RFC 8693, Vault/OpenBao, AWS, GCP, and Azure optional adapter:
    emitted diagnostics are structured and secret-free; selected custody mode,
    `externalProvider` ID, adapter implementation package/version, protocol
    compatibility, workload-identity assumptions, and `externalConsentUrl`
    state are asserted; exact missing-peer package names and install guidance
    are asserted for absent SDK peers; version mismatches fail closed with
    `EXTERNAL_ADAPTER_PROTOCOL_VERSION_MISMATCH`; consent absence returns
    `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`; and every attempted fallback to
    `kms-envelope-custody` or `ephemeral` is rejected with
    `EXTERNAL_BROKER_FALLBACK_PROHIBITED`.
  - `yarn workspace @ai-crew-suite/plugin-platform-backend typecheck`
  - `yarn workspace @ai-crew-suite/execution-worker typecheck`
  - `yarn depcruise`
  - External-broker deployment omission, fake conformance, provider mock,
    optional peer, consent unsupported, and no-fallback tests pass.

### Phase P11: Package, Clean Up, Document, and Release-Assure

- **Blast Radius:** `apps/token-broker`; root `package.json` and `compose.yml`;
  `packages/capability-adapter`; `packages/storage-postgres`;
  `packages/token-broker-client`; `packages/token-broker-runtime`;
  documentation and package exports.

- **Entry Prerequisite:** P1 through P10 all pass their focused gates and the
  target behavior is stable enough to remove compatibility surfaces.

- **Deliverables & Checklist:**
  - [ ] Preserve the P0 traceability settlement across release documentation:
    preserve `ADR-022` without an ADR amendment: `PostgresCredentialStore`
    remains in `@ai-crew-suite/storage-postgres/broker`, and
    `.dependency-cruiser.cjs` plus `eslint-plugin-boundaries` restrict that
    subpath exclusively to `apps/token-broker`. Under `ADR-026`, the broker-only
    custody migrations (`credential_payloads`, `connector_generation_fences`,
    `credential_refresh_lease`, and `GRANT ... TO token_broker`) remain in
    `apps/token-broker/migrations/`. Release docs, schemas, validators, and
    examples must use only
    `'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'`,
    with no `'ephemeral'` alias.
  - [ ] Add a hardened local broker container build with an unprivileged UID,
    `PR_SET_DUMPABLE=0`, no `CAP_SYS_PTRACE`, minimal final image, no shell or
    debug tooling, and consistent root-context `container:build` scripts.
  - [ ] Add an optional `token-broker` Compose profile using the hardened image,
    healthy PostgreSQL dependency, broker-only internal network, secret-free
    seed template, broker custody mode, local-node development key, no published
    broker port, dropped capability, and `no-new-privileges`. Define a container
    `healthcheck` and deterministic readiness behavior for `/readyz` and
    `/healthz`; readiness must fail when no usable `ProviderInstanceConfig` is
    configured, so an empty seed template cannot present a healthy listener that
    falsely implies exchange readiness (`ADR-024`, `ADR-026`). Document internal
    Compose DNS wiring for `platform-backend` and `execution-worker`, including
    `http://token-broker:8085` with `allowInsecureHttpInDev: true` on the
    broker-only isolated internal network. Verify that `compose.yml` publishes
    zero host ports (all `ports:` entries omitted) and mounts zero real secret
    files by default. Back this with a Phase P11 Compose/readiness validation test.
  - [ ] Add a one-command local-broker startup path for the optional profile:
    `docker compose --profile broker up` and, at root, an equivalent
    package-script entry (for example, `broker:dev-up`) invoking that command.
  - [ ] Document and test a migration and PostgreSQL-role preflight command/script
    covering both `app_runtime` and `token_broker`: verify migrations are in the
    required custody mode and fail actionably when `app_runtime` or
    `token_broker` role grants are absent or mis-scoped.
  - [ ] Add side-by-side, non-secret seed-template examples showing both
    `envVar` and mounted `secretFile` references. Examples must contain no real
    secrets and `compose.yml` must not mount any host secret file by default.
  - [ ] Document actionable startup diagnostics for missing optional peer SDK
    packages, invalid KMS configuration, and missing PostgreSQL role grants;
    diagnostics must identify the missing dependency/configuration and point to
    the focused installation, validation, migration, or preflight action.
  - [ ] Document and test the automated KEK rotation/rewrap runbook against the
    authenticated broker rewrap route, including startup probe and partial
    recovery behavior.
  - [ ] Add a real local-development composition plus SQL/RLS integration tests
    for encrypted read, refresh, rotation, rewrap, revoke, and recovery
    semantics.
  - [ ] Delete `packages/capability-adapter/src/broker/` after all consumers and
    tests migrate.
  - [ ] Preserve the settled `ADR-022` storage-postgres broker implementation and
    export, and ensure no forbidden import remains; do not move
    `PostgresCredentialStore` or amend ADR-022. Preserve the `ADR-026`
    custody-migration ownership in `apps/token-broker/migrations/`.
  - [ ] Remove compatibility exports and stale class-instantiation-only tests
    only after every consumer migration is verified.
  - [ ] Update package READMEs and implementation/compliance documentation to
    distinguish client, runtime, provider, app, worker, and custody ownership,
    supported modes, current versus planned controls, and operator-required
    responsibilities. State that exact-origin pinning and regional/sovereignty
    ceiling enforcement are software routing-boundary controls only: they prevent
    in-scope broker code from targeting issuers, accounts/projects/subscriptions,
    regions/residency locations, or endpoints outside the operator's
    configuration, but they do not place or guarantee placement of underlying
    infrastructure. The operator remains responsible for infrastructure region
    placement and residency, DPAs/BAAs, and upstream vendor deletion/retention
    behavior (`ADR-025`, `ADR-026`). READMEs and implementation/compliance
    documentation shall document only routes, feature flags, and response shapes
    that are actually implemented and verified by the Phase P11 test suite;
    unimplemented features and planned endpoints shall not be presented as
    operational instructions. Frame each applicable document consistently as
    **"Designed-For Regulated Deployments"** and never claim SOC-2, HIPAA, or
    FINRA certification.
  - [ ] Make offboarding, erasure, and compliance documentation strictly
    compliant with `REQ-054` and `ADR-008` by explicitly distinguishing all
    six erasure and retention layers: (1) hard deletion of live custody-store
    rows, including `credential_payloads`, `connections`, and `oauth_consents`;
    (2) upstream provider grant revocation for every grant; (3) short-lived
    access-token TTL expiry; (4) recoverable PostgreSQL PITR copies that remain
    within the operator-configured retention window; (5) cryptographic erasure
    via KEK retirement/deletion only after `safeToDeleteAfterUtc` passes; and
    (6) retained non-PII audit records under `ADR-008`. Test and document that
    live custody-store deletion does not imply complete erasure, and forbid any
    README, API response, compliance assertion, or runbook from claiming
    complete erasure while recoverable PITR copies remain or while any upstream
    grant is unrevoked/unresolved.
  - [ ] Add the KEK Rotation/Rewrap and Disaster Recovery runbook with activation
    checks, idempotent rewrap convergence, zero remaining deprecated
    references, tested PITR restore, PITR/KMS retention alignment, safe deletion
    evidence, rollback, outage, and partial-rewrap procedures. The runbook shall
    document only routes, flags, and response shapes actually implemented and
    verified by the Phase P11 test suite; it shall not describe planned endpoints
    or otherwise present unimplemented behavior as an operational procedure.
  - [ ] Add and test the `tenantAuditHmacKey` rotation runbook in the operator
    secret store/KMS: activate a new key version, atomically freeze the matching
    explicit `auditHmacKeyVersion` on new audit events, preserve old-key
    verification only for historical verification/reconciliation, verify new
    principals and audit records use the active version, and safely retire old
    key material only after the documented retention/drill window. The runbook
    shall prohibit `tenantAuditHmacKey` and key material in `app-config.yaml`,
    require keyed `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)` with
    non-PII canonical principal attribution, and require payload scrubbing for
    raw `providerAccountId`, email addresses, raw `entityRef`, sensitive ticket
    descriptions, and raw operator PII. Rotation, fail-closed audit, append-only
    intake, and WORM acknowledgment trace exclusively to `ADR-008`, `RFC-004`,
    `REQ-012`, and `REQ-013`; RFC-007 is not an audit authority.
  - [ ] Frame every applicable README and compliance document strictly as
    **"Designed-For Regulated Deployments"**; never claim the self-hosted
    software is SOC-2, HIPAA, or FINRA certified.
  - [ ] Include the shared-responsibility matrix covering RLS, HSM/KMS custody,
    FIPS-capable HSM/KMS operation, key administration, and key availability,
    regulated mode, workload identity, redaction, non-PII audit, scope ceilings,
    offboarding, vendor revocation, BAAs/DPAs, retention, WORM/SIEM, PITR, and
    regional deployment. Clearly assign FIPS-capable HSM/KMS operation, key
    administration, and key availability as operator responsibilities. Explicitly
    distinguish software exact-origin and region-ceiling enforcement at broker
    routing boundaries from operator responsibility for underlying infrastructure
    region placement, DPA/BAA coverage, and upstream vendor deletion behavior;
    the matrix shall state that routing controls cannot attest or substitute for
    those infrastructure, contractual, and deletion guarantees. Every matrix row
    shall carry an explicit status classification as (a) **currently implemented**,
    (b) **planned**, (c) **operator-required**, or (d) **dependent on the
    deployed hosting/KMS/governance environment**. A row that spans more than one
    status shall identify every applicable classification rather than leaving
    the implementation posture ambiguous. Each matrix and every applicable
    accompanying compliance document shall retain the required
    **"Designed-For Regulated Deployments"** positioning and shall never claim
    SOC-2, HIPAA, or FINRA certification.
  - [ ] Add startup validation tests for `TOKEN_BROKER_EXPIRY_SKEW_SECONDS`,
    including default 30, accepted values through 300, and rejection above 300
    before readiness.
  - [ ] Run focused package tests, repository typecheck, lint,
    dependency-cruiser, route/SQL integration tests, migration gates, container
    build, and diff validation; no phase may be released with a skipped
    negative security fixture.

- **Exit Verification Gate:**
  - `yarn typecheck --force`
  - `yarn lint --force`
  - `yarn test:unit --force`
  - `yarn depcruise`
  - `yarn workspace @ai-crew-suite/token-broker container:build`
  - The two-mode fresh-database migration suites and broker route/SQL/RLS suites
    pass.
  - The Phase P11 Compose/readiness validation test passes: the container
    `healthcheck` and `/readyz`/`/healthz` readiness behavior reject an empty
    `ProviderInstanceConfig` seed, internal Compose DNS examples resolve
    `http://token-broker:8085` with `allowInsecureHttpInDev: true` for
    `platform-backend` and `execution-worker`, and a migration/role preflight
    covers `app_runtime` versus `token_broker`. Startup diagnostics are verified
    for missing optional peer SDKs, invalid KMS configuration, and missing
    PostgreSQL role grants.
  - The single-command startup path is verified as
    `docker compose --profile broker up` or the root package script that invokes
    it, and both `envVar` and mounted `secretFile` non-secret seed-template
    examples are present without real secrets or default host secret mounts.
  - `compose.yml` has zero host-published ports (`ports:` omitted from all
    services) and zero real secret-file mounts by default.
  - `git diff --check`
  - Final dependency and compatibility-export scans contain zero legacy broker
    imports or stale exports.
  - The shared-responsibility matrix is approved only after every row is marked
    with an explicit status of (a) **currently implemented**, (b) **planned**,
    (c) **operator-required**, or (d) **dependent on the deployed
    hosting/KMS/governance environment**; mixed-status rows identify every
    applicable status, and the matrix explicitly preserves
    **"Designed-For Regulated Deployments"** positioning without claiming
    SOC-2, HIPAA, or FINRA certification.
  - Package READMEs and the KEK Rotation/Rewrap & DR runbook are approved only
    when their routes, flags, and response shapes are limited to behavior
    verified by the Phase P11 test suite; planned or unimplemented endpoints
    are not presented as operational instructions.

## Phase-entry summary

| Phase | Must be green before work begins |
|---|---|
| P0 | None |
| P1 | P0 |
| P2 | P1 |
| P3 | P0, P1, P2 |
| P4 | P0, P3 |
| P5 | P0, P3 |
| P6 | P0, P4 |
| P7 | P3, P4, P5, P6 |
| P8 | P0, P7 |
| P9 | P1, P6, P7, P8 |
| P10 | P0, P1, P6, P9 |
| P11 | P1–P10 |

## Release condition

The Token Broker refactor is complete only when all 12 exit gates pass, all 126
tasks above are checked, no TypeScript/package boundary fixture is skipped, and
the delivered documentation accurately distinguishes implemented platform
controls from operator-owned deployment controls.
