# Phase P4 Implementation Plan: Complete KMS and AAD Conformance

## 1. Purpose

This document is the standalone implementation specification for
**`### Phase P4: Complete KMS and AAD Conformance`** in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P4 makes the canonical credential envelope, canonical AAD, KEK wrapping,
historical KEK resolution, bounded KMS dispatch, endpoint/sovereignty checks,
and startup KEK recovery checks real production behavior. It completes the
applicable controls from:

- `ADR-015`;
- `ADR-026`;
- `REQ-008`;
- `REQ-012`;
- `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`; and
- the Phase P4 checklist in `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

This plan is not itself authorization to modify TypeScript, package manifests,
configuration, migrations, or existing documentation. A later implementation
must follow this plan and must not widen P4 into OAuth provider implementation
(P5), credential-route work (P7/P8), or unrelated persistence work.

## 2. Scope and non-goals

### 2.1 In scope

1. Replace the current split payload/DEK envelopes with the canonical
   `CredentialEnvelopeV1`.
2. Add the canonical length-prefixed UTF-8 AAD encoder and the centralized
   pre-crypto envelope validator.
3. Replace the P3 key-provider method vocabulary
   (`generateDataKey`, `unwrapDataKey`, `rewrap`) with the P4 fixed
   `wrapKey`, `unwrapKey`, `rewrapKey`, and `getKeyHealth` port.
4. Keep `LocalNodeCryptoKeyProvider` and `VaultTransitKeyProtectionProvider`
   zero-SDK implementations in `@ai-crew-suite/token-broker-runtime`.
5. Add independently installable AWS, GCP, and Azure KMS packages and allow
   those vendor packages to be imported only from composition roots.
6. Add bounded concurrency, queue depth, immediate abort eviction, endpoint
   hardening, and sovereignty enforcement for all KMS operations.
7. Preserve exact historical `(kekId, kekVersion)` resolution through
   PostgreSQL PITR restores and v1-to-v2 rewraps.
8. Add the broker startup KEK-health, deletion-window, and PITR-retention probe
   before `/healthz` readiness.
9. Add the minimum persistence schema/store changes necessary to persist all
   canonical envelope wrapping metadata without deriving or recomputing it.
10. Extend monorepo package boundaries, TypeScript references, and architecture
    fixtures for all P4 packages.
11. Add a shared KMS conformance harness and focused Vitest/type tests using
    zero `any` and zero type assertions (`as`).

### 2.2 Explicit non-goals

- P5 OAuth2 provider implementation and dialect presets.
- P6 broker-custody migration relocation unless that phase is performed
  separately; P4 changes only the fields immediately required by the canonical
  envelope.
- P7/P8 admin route, dual-control, or custody workflow changes beyond updating
  the existing rewrap invocation to the P4 port.
- Adding secret material, KEKs, KMS identifiers, cloud account IDs, or endpoint
  URLs to `app-config.yaml`.
- Allowing `LocalNodeCryptoKeyProvider` in production or regulated mode.
- Adding any `@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` dependency to
  `@ai-crew-suite/token-broker-runtime`.
- Implementing plaintext fallback, default KEK fallback, “best effort” unwrap,
  or version discovery by guessing the active version.

## 3. Authoritative requirements and conflict resolution

The live Phase P4 checklist and P0 implementation notes contain an older
provider-specific `kekWrapAlgorithm` vocabulary. For this requested P4
implementation, the authoritative envelope-v1 vocabulary is instead:

```ts
type KekWrapAlgorithm =
  | 'AES-256-GCM'
  | 'RSA-OAEP-256'
  | 'HMAC-SHA256-KDF'
  | 'KMS-MANAGED';
```

`payloadAlgorithm` remains exactly `'AES-256-GCM'`.

The implementation must remove or reject the older aliases
`HKDF-SHA256-AES-256-GCM`, `VAULT-TRANSIT-AES256-GCM96`,
`AWS-KMS-SYMMETRIC-DEFAULT`,
`GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION`, `AZURE-KV-RSA-OAEP-256`, and
`AZURE-KV-A256KW`. Provider-specific mechanism details belong in provider
configuration and implementation, not in the canonical envelope enum.

This plan therefore treats the exact four-value closed enum above as
normative. Existing P0 wording that says “provider-scoped enum” must be read
as “closed canonical enum” for P4 implementation. No existing document is to
be edited in this planning-only change.

## 4. Live baseline P4 must consume

### 4.1 Runtime key-protection port

`packages/token-broker-runtime/src/contracts/key-protection.ts` currently
defines:

```ts
export interface KeyContext {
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

export interface WrappedKey {
  readonly keyId: string;
  readonly ciphertext: string;
}

export interface KeyProtectionProvider {
  readonly providerId: string;
  generateDataKey(
    ctx: KeyContext,
  ): Promise<{ readonly plaintextDek: Uint8Array; readonly wrapped: WrappedKey }>;
  unwrapDataKey(wrapped: WrappedKey, ctx: KeyContext): Promise<Uint8Array>;
  rewrap(wrapped: WrappedKey, ctx: KeyContext): Promise<WrappedKey>;
}
```

P4 changes these shapes rather than adding aliases that preserve ambiguous
key/version semantics.

### 4.2 Runtime encryption

`packages/token-broker-runtime/src/credential-encryption.ts` currently:

- exports `CredentialEncryptionInput`;
- exports `validatePayloadIv(iv: Uint8Array)`;
- exports `encryptCredentialPayload(input, keyProvider)`;
- exports `decryptCredentialPayload(record, input, keyProvider)`;
- constructs AAD with `JSON.stringify(...)` in the private `aad(context)`
  helper;
- serializes payload bytes separately in the record’s `ciphertext` JSON and
  stores wrapped-key metadata separately in `wrappedKeyRef`; and
- calls `generateDataKey(context)` and `unwrapDataKey(wrapped, context)`.

The existing helper currently requires a 32-byte DEK and 12-byte IV and
zeroes plaintext buffers in `finally`, but the current formats are not
`CredentialEnvelopeV1` and current AAD is provider-local, non-canonical JSON.

### 4.3 Local provider

`packages/token-broker-runtime/src/key-protection/local-node-crypto-key-provider.ts`
currently exports:

```ts
export interface LocalNodeCryptoKeyProviderOptions {
  readonly environment: 'development' | 'test' | 'production';
  readonly masterKey: Uint8Array;
  readonly keyVersion: string;
  readonly previousMasterKeys?: Readonly<Record<string, Uint8Array>>;
  readonly allowLocalMasterKeyInProduction?: boolean;
  readonly auditLogSink: AuditLogSink;
  readonly clock: BrokerClock;
}

export class LocalNodeCryptoKeyProvider implements KeyProtectionProvider
```

Its live methods are `generateDataKey`, `unwrapDataKey`, and `rewrap`. Its
private `aad(context)` is independent JSON encoding and its wrapped form is a
JSON object containing base64 `salt`, `nonce`, `ciphertext`, and `authTag`.
It also derives historical version identity from a colon-delimited `keyId`,
which conflates `kekId` and `kekVersion`.

P4 must preserve the zero-SDK AES-256-GCM/HKDF primitive but separate stable
`kekId` from historical `kekVersion`, use canonical AAD bytes, and remove the
production opt-in path.

### 4.4 Runtime exports

`packages/token-broker-runtime/src/index.ts` currently exports:

- `createBrokerRuntime`;
- `BrokerRuntime` and `BrokerRuntimeOptions`;
- `encryptCredentialPayload` and `decryptCredentialPayload`;
- `CredentialEncryptionInput`;
- runtime storage/provider/clock types;
- `KeyContext`, `KeyProtectionProvider`, and `WrappedKey`;
- provider registry and dispatch helpers; and
- `LocalNodeCryptoKeyProvider`.

It must additionally export the canonical envelope/AAD/validation and bounded
provider/Vault REST surfaces without exporting a vendor SDK implementation.

### 4.5 Failure and audit behavior

`packages/token-broker-runtime/src/failures.ts` currently exports:

- `BrokerInternalDiagnostic`;
- `ConnectionUnavailableResult`;
- `SanitizedBrokerError`;
- `connectionUnavailable()`;
- `appendBrokerDiagnostic(options)`.

The implementation must add closed envelope/KMS diagnostic codes to
`BrokerInternalDiagnostic`, append them through `appendBrokerDiagnostic(...)`,
and never pass a provider response, key identifier, raw envelope, ciphertext,
DEK, or KEK to `SanitizedBrokerError`, console output, or public JSON.

### 4.6 Storage baseline

`packages/token-broker-runtime/src/contracts/storage.ts` currently exports
`EncryptedCredentialRecord` with:

```ts
export interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly ciphertext: string;
  readonly generation: number;
  readonly wrappedKeyRef: string;
}
```

`CredentialStore.rewrapSecret(...)` currently takes a
`KeyProtectionProvider` and returns `'ok' | 'not_found'`.

`packages/storage-postgres/src/broker.ts` reconstructs two private JSON
envelopes, reads `ciphertext`, `nonce`, `auth_tag`, `wrapped_dek`, `kek_id`,
and `kek_version`, and then updates `kek_id` and `kek_version` with the same
`rewrapped.keyId`. The live custody migration
`packages/storage-postgres/migrations/005_broker_custody.sql` has no
`envelope_version`, `kek_provider`, `kek_wrap_algorithm`, or
`payload_algorithm` columns.

This cannot preserve all canonical `CredentialEnvelopeV1` wrapping metadata.
P4 must therefore add a narrow persistence compatibility change even though
the main ownership remains in runtime and the broker composition root.

### 4.7 Broker composition baseline

`apps/token-broker/src/start.ts` currently:

- fails unless `NODE_ENV=development`;
- requires database, internal-service, break-glass, and local-master-key env;
- constructs `pg.Pool`, `PostgresCredentialStore`, and
  `PostgresAuditLogSink`;
- constructs `LocalNodeCryptoKeyProvider` with
  `keyVersion: 'development-v1'`;
- composes through `createBrokerRuntime(...)`; and
- only then calls `startTokenBroker(...)`.

`apps/token-broker/src/main.ts` currently exports:

```ts
export interface TokenBrokerRuntimeConfig;
export type TokenBrokerWorkloadAuthenticator =
  (request: Request) => Promise<boolean>;
export function validateTokenBrokerRuntimeConfig(...);
export function createTokenBrokerApp(options: ...): express.Express;
export async function startTokenBroker(options: ...): Promise<Server>;
```

The existing rewrap route calls
`credentialStore.rewrapSecret(tenantRef, connectionId, keyProtectionProvider)`.
The P4 startup probe must complete before `startTokenBroker(...)`, so a KMS
problem cannot be hidden behind a successful `/healthz`.

### 4.8 Existing sovereignty controls

`packages/token-broker-runtime/src/provider-instance/config.ts` already exposes:

- `approvedIssuers`;
- `cloudAccountScope`;
- `allowedRegions`;
- `pinnedKmsEndpoint`; and
- `pinnedSecretManagerEndpoint`.

`ProviderDispatchEvidence` and `assertProviderDispatch(config, evidence)` in
`provider-instance/dispatch-guards.ts` already compare destination origin,
issuer, account, region, account-discovery endpoint, KMS endpoint, and secret
manager endpoint. P4 KMS providers must reuse equivalent validation semantics;
they must not create provider-local “optional pinning” behavior.

### 4.9 Existing package and architecture controls

Live controls are:

- `packages/token-broker-runtime/package.json` exports only the root and
  currently depends only on `@ai-crew-suite/workflow-core`.
- `apps/token-broker/package.json` exports only the root and currently depends
  on storage, runtime, workflow-core, Express, and `pg`.
- root `package.json` defines `typecheck`, `test:unit`, `lint`, and `depcruise`.
- root `tsconfig.json` references the live runtime and broker app but not the
  three vendor KMS packages.
- `eslint.config.mjs` defines
  `token-broker-runtime`, `token-broker-providers`, and `broker-root`
  boundary elements plus explicit runtime vendor-SDK denials.
- `.dependency-cruiser.cjs` defines `token-broker-runtime-dag` and prohibits
  `@aws-sdk`, `@google-cloud`, and `@azure` imports from runtime.
- `scripts/check-token-broker-package-boundaries.mjs` maintains exact root-only
  exports, `allowedInternalDependencies`, and vendor-SDK bans.
- `tests/architecture/token-broker/expected-failures.json` enumerates every
  expected negative fixture. P4 additions must be represented there rather
  than silently excluded.

## 5. Frozen target contracts

### 5.1 `CredentialEnvelopeV1`

Add
`packages/token-broker-runtime/src/credential-envelope.ts` and make the exact
public contract:

```ts
export type KekWrapAlgorithm =
  | 'AES-256-GCM'
  | 'RSA-OAEP-256'
  | 'HMAC-SHA256-KDF'
  | 'KMS-MANAGED';

export interface CredentialEnvelopeV1 {
  readonly envelopeVersion: 1;
  readonly kekProvider: string;
  readonly kekId: string;
  readonly kekVersion: string;
  readonly kekWrapAlgorithm: KekWrapAlgorithm;
  readonly wrappedDek: string;
  readonly payloadAlgorithm: 'AES-256-GCM';
  readonly payloadIv: string;
  readonly payloadAuthTag: string;
  readonly payloadCiphertext: string;
}
```

The parsed envelope must be frozen. The JSON object must contain exactly those
ten keys; object key order is not a compatibility mechanism, but duplicate
JSON keys must not be admitted. A raw string may be parsed only after bounded
input length and prototype-shaped-key checks.

Field limits:

| Field | Validation |
| --- | --- |
| `envelopeVersion` | own property, number, exactly `1` |
| `kekProvider` | canonical string, UTF-8 `1..128` bytes |
| `kekId` | canonical approved string, UTF-8 `1..512` bytes |
| `kekVersion` | canonical known string, UTF-8 `1..128` bytes |
| `kekWrapAlgorithm` | exact member of the four-value closed enum |
| `wrappedDek` | unpadded URL-safe base64, decoded `1..4096` bytes |
| `payloadAlgorithm` | exactly `AES-256-GCM` |
| `payloadIv` | unpadded URL-safe base64, decoded exactly `12` bytes |
| `payloadAuthTag` | unpadded URL-safe base64, decoded exactly `16` bytes |
| `payloadCiphertext` | unpadded URL-safe base64, decoded `1..32768` bytes |

The wrapping metadata `kekId`, `kekVersion`, `kekProvider`, and
`kekWrapAlgorithm` is persisted but must never enter canonical payload AAD.

### 5.2 Canonical base64

All envelope binary fields use unpadded URL-safe base64:

- allowed alphabet: `[A-Za-z0-9_-]`;
- no `=`, `+`, `/`, whitespace, line breaks, or percent escapes;
- decode, then re-encode and require exact string equality; and
- reject impossible residual-bit encodings instead of normalizing them.

P4 must not use Node’s permissive `Buffer.from(value, 'base64')` as the only
validator.

### 5.3 Canonical AAD

Add:

```ts
export function encodeCanonicalEnvelopeAad(
  context: KeyContext,
): Uint8Array;
```

The exact ordered fields are:

1. `envelopeVersion`: canonical decimal `"1"`;
2. `tenantId`;
3. `connectionId`;
4. `principalKind`;
5. `principalId`;
6. `providerInstanceId`;
7. `purpose`;
8. `generation`: canonical base-10 integer string.

For each field:

1. encode UTF-8 to bytes;
2. reject a byte length of zero where the `KeyContext` contract requires a
   non-empty value;
3. write an unsigned four-byte big-endian byte length; and
4. append that field’s UTF-8 bytes immediately.

There are no field names, separators, JSON punctuation, Unicode normalization,
locale conversions, or provider-specific ordering. `generation` must be a safe
non-negative integer and must be encoded as exactly
`String(context.generation)`. The encoder must reject missing, reordered,
aliased, ambiguous, non-canonical, or unsupported context values before it
returns bytes.

### 5.4 Pre-crypto validation gate

Add:

```ts
export interface CredentialEnvelopeValidationPolicy {
  readonly activeProviderId: string;
  readonly allowedKekIds: ReadonlySet<string>;
  readonly knownKekVersions:
    ReadonlyMap<string, ReadonlySet<string>>;
  readonly approvedKekWrapAlgorithms:
    ReadonlySet<KekWrapAlgorithm>;
}

export interface ValidatedCredentialEnvelopeV1 {
  readonly envelope: CredentialEnvelopeV1;
  readonly wrappedDek: Uint8Array;
  readonly payloadIv: Uint8Array;
  readonly payloadAuthTag: Uint8Array;
  readonly payloadCiphertext: Uint8Array;
}

export function parseAndValidateCredentialEnvelopeV1(
  raw: string | Uint8Array,
  policy: CredentialEnvelopeValidationPolicy,
): ValidatedCredentialEnvelopeV1;
```

`parseAndValidateCredentialEnvelopeV1(raw, policy)` is the sole pre-crypto
gate. It must reject:

- unknown or missing keys;
- missing, duplicate, wrong-type, or unknown `envelopeVersion`;
- unapproved `kekId`;
- `kekProvider !== activeProviderId`;
- missing or unknown `kekVersion` for the exact `kekId`;
- an algorithm/provider mismatch;
- noncanonical URL-safe base64;
- truncated, empty, oversized, malformed, or non-buffer binary values; and
- IV/tag lengths other than exactly 12/16 bytes.

It must be called by the following paths:

- every decrypt path before `unwrapKey`;
- every rewrap path before `unwrapKey` and `rewrapKey`;
- every direct provider wrapper entry that accepts envelope metadata; and
- storage read reconstruction before handing a record to runtime decryption.

On any validation failure:

1. do not call KMS `unwrapKey`, KMS `rewrapKey`, or AEAD `decrypt`;
2. do not create or use a default key;
3. append one closed, secret-free diagnostic to `AuditLogSink`;
4. return/throw only the internal sanitized failure that maps externally to
   `connection_unavailable`; and
5. never expose whether a KEK, provider, algorithm, version, or ciphertext was
   the specific rejected field.

### 5.5 Fixed key-protection port

Replace `KeyProtectionProvider` in
`packages/token-broker-runtime/src/contracts/key-protection.ts` with:

```ts
export interface KeyReference {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly kekProvider: string;
  readonly kekWrapAlgorithm: KekWrapAlgorithm;
  readonly wrappedDek: string;
}

export interface WrapKeyInput {
  readonly plaintextDek: Uint8Array;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

export interface UnwrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly signal?: AbortSignal;
}

export interface RewrapKeyInput {
  readonly wrappedKey: KeyReference;
  readonly context: KeyContext;
  readonly canonicalAad: Uint8Array;
  readonly targetKekVersion?: string;
  readonly signal?: AbortSignal;
}

export interface KeyHealthRequest {
  readonly kekId: string;
  readonly kekVersion?: string;
  readonly signal?: AbortSignal;
}

export interface KeyHealth {
  readonly kekId: string;
  readonly kekVersion: string;
  readonly enabled: boolean;
  readonly scheduledDeletionAtUtc?: string;
  readonly deletionWindowEndsAtUtc?: string;
}

export interface KeyProtectionProvider {
  readonly providerId: string;
  wrapKey(input: WrapKeyInput): Promise<KeyReference>;
  unwrapKey(input: UnwrapKeyInput): Promise<Uint8Array>;
  rewrapKey(input: RewrapKeyInput): Promise<KeyReference>;
  getKeyHealth(input: KeyHealthRequest): Promise<KeyHealth>;
}
```

The caller owns `encodeCanonicalEnvelopeAad(context)` and passes only those
bytes to providers. Providers must verify that `canonicalAad` decodes to the
complete exact `context` tuple and reject missing, mismatched, reordered,
substituted, or extra context before any network/SDK call.

`unwrapKey` must use the exact input `kekId` and `kekVersion`; it must not
substitute the active/latest version.

`rewrapKey` must:

1. unwrap with the historical exact `(kekId, kekVersion)`;
2. wrap the same 32-byte DEK under the configured active target version;
3. return new wrapping metadata and wrapped DEK only; and
4. never re-encrypt `payloadCiphertext`, change IV/tag, or change AAD.

### 5.6 Zeroization

Every plaintext 32-byte DEK use must be wrapped in `try/finally`:

```ts
try {
  // one wrap, unwrap, rewrap, encrypt, or decrypt use
} finally {
  dek.fill(0);
}
```

This applies to provider output, provider input, and intermediate `unwrapKey`
values. Provider implementations must zero fresh random salt/IV work buffers
where those buffers contain key-derivation material. Tests must prove zeroing
on success and failure; comparing a zeroized `Uint8Array` after the operation
must be the test seam, not logging its original value.

## 6. File-by-file implementation specification

### 6.1 `packages/token-broker-runtime/src/credential-envelope.ts`

Add:

- `KekWrapAlgorithm`;
- `CredentialEnvelopeV1`;
- `CredentialEnvelopeValidationPolicy`;
- `ValidatedCredentialEnvelopeV1`;
- `parseAndValidateCredentialEnvelopeV1(...)`;
- the exact envelope key set and UTF-8 byte-count helpers; and
- package-private canonical-base64 encode/decode helpers if not split out.

Do not export provider responses, raw error causes, or decoded plaintext.
Return frozen values. Use `Buffer`/`Uint8Array` only at the runtime package
boundary and never expose a decrypted DEK through the parsed envelope.

### 6.2 `packages/token-broker-runtime/src/canonical-envelope-aad.ts`

Add `encodeCanonicalEnvelopeAad(context)`.

Use an exact `KeyContext` validator that rejects:

- surrounding whitespace or empty required identity strings;
- invalid `principalKind` and `purpose`;
- unsafe, negative, fractional, or noncanonical `generation`; and
- values whose UTF-8 byte length does not fit the `uint32` prefix.

The encoder must never contain KEK metadata. Unit-test the exact expected
byte sequence, not only decrypt success.

### 6.3 `packages/token-broker-runtime/src/contracts/key-protection.ts`

Replace the P3 contract with the P4 shapes in §5.5. Do not retain deprecated
`WrappedKey`, `generateDataKey`, `unwrapDataKey`, or `rewrap` declarations.
Update JSDoc for all exported interfaces and types.

### 6.4 `packages/token-broker-runtime/src/key-protection/key-protection-policy.ts`

Add a shared policy adapter that:

- freezes the active provider ID;
- freezes `ReadonlySet<string>` allowed KEK IDs;
- freezes per-KEK known version sets;
- freezes the allowed wrap algorithms; and
- exposes a `validateWrappingMetadata(...)` pre-invocation assertion.

This module must contain no process environment or provider SDK import.

### 6.5 `packages/token-broker-runtime/src/key-protection/bounded-key-protection-provider.ts`

Add:

```ts
export interface BoundedKeyProtectionProviderOptions {
  readonly maxConcurrentKmsOps: number;
  readonly maxKmsQueueDepth: number;
}

export class BoundedKeyProtectionProvider implements KeyProtectionProvider
```

The constructor validates:

- `maxConcurrentKmsOps`: safe integer `>= 1`; and
- `maxKmsQueueDepth`: safe integer `>= 0`.

It composes every provider, including local-node and Vault, and wraps all four
methods. Deterministic behavior:

1. start immediately when active count is below the concurrency limit;
2. otherwise enqueue FIFO only if queue depth is below the configured limit;
3. if the queue is already full, fail immediately;
4. observe an already-aborted signal before invoking the provider;
5. attach a one-shot abort listener to queued work and remove the work in
   place; and
6. release permits in `finally`, for success, provider error, or active-call
   cancellation.

Saturation must produce a `KmsQueueSaturatedError`/`SanitizedBrokerError` with
closed code `KMS_QUEUE_SATURATED`, the transport must map it to HTTP `503`, and
the response must contain a bounded `Retry-After` value. No provider, queue
index, KEK, or caller data appears in the error.

An aborted queued call must preserve the caller’s cancellation result and
must not invoke `wrapKey`, `unwrapKey`, `rewrapKey`, or `getKeyHealth`.

### 6.6 `packages/token-broker-runtime/src/key-protection/outbound-https.ts`

Add one zero-SDK hardened HTTPS helper shared by Vault/OpenBao REST and
available to KMS SDK package composition wrappers where endpoint overrides
are supported.

Required checks:

- parse with `new URL(...)`;
- exact operator endpoint origin must equal `pinnedKmsEndpoint`;
- protocol must be `https:` except an explicit test/dev loopback flag;
- reject URL userinfo;
- reject private/loopback/link-local/multicast/metadata addresses unless the
  explicit loopback-only development option permits exactly `127.0.0.0/8` or
  `::1`;
- reject DNS rebinding by binding the connection to the validated resolution,
  not by validating a hostname and then allowing an uncontrolled second
  resolution;
- prohibit redirects (`redirect: 'error'` for `fetch`, or immediate refusal of
  all 3xx status responses for the selected HTTP primitive);
- abort on a bounded timeout;
- stream the response and abort once the configured byte cap is exceeded; and
- parse JSON only after the full bounded response is accepted.

Loopback opt-in must never disable `pinnedKmsEndpoint`,
`cloudAccountScope`, `allowedRegions`, issuer, or origin checks. Keep timeout
and response-cap values startup-frozen and bounded.

### 6.7 `packages/token-broker-runtime/src/key-protection/local-node-crypto-key-provider.ts`

Rewrite the provider to implement the P4 port:

- options environment becomes
  `'development' | 'test' | 'production' | 'regulated'`;
- fail construction for `production` and `regulated` regardless of any
  old/legacy override;
- remove `allowLocalMasterKeyInProduction`;
- keep stable `kekId` separate from `keyVersion`;
- `wrapKey` uses a fresh 32-byte DEK only from the caller, fresh CSPRNG salt,
  fresh 12-byte CSPRNG wrap IV, and AES-256-GCM/HKDF;
- `unwrapKey` selects the exact metadata `kekVersion`;
- `rewrapKey` re-wraps under the configured target version;
- `getKeyHealth` returns the active or exact requested version, enabled state,
  and no artificial deletion date;
- use `encodeCanonicalEnvelopeAad(context)` and reject a caller’s substituted
  `canonicalAad`;
- emit `HMAC-SHA256-KDF` for the canonical wrap family;
- retain secret-free `token.dek.unwrapped` audit and fail the operation if the
  mandatory audit append cannot be made durable; and
- zero plaintext DEKs and derived key buffers in `finally`.

The wrapped DEK’s serialized inner representation may remain implementation-
private JSON, but its outer bytes must be canonical URL-safe base64 in the
`CredentialEnvelopeV1`. No plaintext salt/IV/KEK material may be emitted to
logs.

### 6.8 `packages/token-broker-runtime/src/key-protection/vault-transit-key-protection-provider.ts`

Add a REST-only `VaultTransitKeyProtectionProvider`.

The provider:

- uses the hardened HTTPS helper and no Vault vendor SDK;
- binds canonical AAD by base64-encoding the exact canonical bytes as Transit
  `context`, and verifies decode/byte equality before an HTTP call;
- sends `wrapKey`/`unwrapKey`/`rewrapKey` requests to the configured
  Vault/OpenBao Transit paths;
- sets `redirect: 'error'`, timeout, and streaming byte cap;
- supports exact `pinnedKmsEndpoint`, mount/path allowlists, and frozen token or
  workload-identity retrieval owned by composition;
- uses `KMS-MANAGED` as `kekWrapAlgorithm`;
- selects exact historical `kekId`/`kekVersion` metadata on unwrap;
- implements `getKeyHealth` from exact-key metadata; and
- maps every rejected response/body to a sanitized internal failure while
  leaving secret-free diagnostics for the audit sink.

Do not add any `@hashicorp/*` or Vault SDK dependency.

### 6.9 `packages/token-broker-runtime/src/credential-encryption.ts`

Keep the exported function names to minimize runtime consumer churn, but make
both helpers envelope-v1 aware:

```ts
export async function encryptCredentialPayload(
  input: CredentialEncryptionInput,
  keyProvider: KeyProtectionProvider,
): Promise<EncryptedCredentialRecord>;

export async function decryptCredentialPayload(
  record: EncryptedCredentialRecord,
  input: Omit<CredentialEncryptionInput, 'payload' | 'generation'> & {
    readonly generation: number;
  },
  keyProvider: KeyProtectionProvider,
): Promise<ProviderGrant>;
```

Replace:

- the private JSON `aad(...)` with
  `encodeCanonicalEnvelopeAad(context)`;
- `generateDataKey(...)` with a fresh internal 32-byte DEK generation plus
  `wrapKey(...)`;
- the two JSON envelope fields with one serialized `CredentialEnvelopeV1`;
- `unwrapDataKey(...)` with validated `unwrapKey(...)`; and
- permissive base64 parsing with the parsed bytes returned from
  `parseAndValidateCredentialEnvelopeV1(...)`.

Encryption uses fresh `randomBytes(32)` and `randomBytes(12)`, with no caller
override. Decrypt invokes the validator before any `unwrapKey` call and before
constructing the AEAD decipher. The provider policy must be injected/frozen;
the helper must not read process state.

The encrypted storage record shape may retain `connectionId`, `tenantRef`, and
`generation` for tenancy/CAS, but its secret-bearing payload must be exactly
the serialized canonical envelope.

### 6.10 `packages/token-broker-runtime/src/contracts/storage.ts`

Change `EncryptedCredentialRecord` so the canonical serialized envelope is
the secret-bearing field. Do not continue exposing two independently mutable
JSON documents. Proposed shape:

```ts
export interface EncryptedCredentialRecord {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly envelope: string;
  readonly generation: number;
}
```

Update `CredentialStore.rewrapSecret(...)` to take the same provider and keep
the return union, but require the store to reconstruct, validate, and persist
the full canonical envelope. Update all in-memory test stores and PostgreSQL
implementation.

### 6.11 `packages/storage-postgres/migrations/005_broker_custody.sql`

Add the smallest schema-compatible fields needed for full canonical metadata:

- `envelope_version SMALLINT NOT NULL DEFAULT 1 CHECK = 1`;
- `kek_provider TEXT NOT NULL` bounded at startup/store validation;
- `kek_wrap_algorithm TEXT NOT NULL` constrained to the four canonical values;
- `payload_algorithm TEXT NOT NULL CHECK (payload_algorithm = 'AES-256-GCM')`;

Retain the current bytea columns so this change does not broaden into a P6
storage redesign. Add exact decoded-size checks where PostgreSQL can enforce
them (`nonce = 12`, `auth_tag = 16`, ciphertext/wrapped-DEK bounds). Add an
index only if the startup distinct-reference query requires it; benchmark the
`SELECT DISTINCT kek_id, kek_version ... LIMIT max + 1` query before adding a
redundant index.

Because an existing database may contain rows created before these columns,
the migration implementation must be idempotent and explicitly fail rather
than invent metadata from the currently active provider. No SQL backfill may
claim a provider or algorithm for an unknown historical row. A fresh P4
installation may use strict non-null columns directly; an upgrade procedure
must require operator-verified metadata or remain unready.

### 6.12 `packages/storage-postgres/src/broker.ts`

Update `PostgresCredentialStore`:

- remove private `CiphertextEnvelope` and `WrappedDekEnvelope` as independent
  persistence envelopes;
- reconstruct one `CredentialEnvelopeV1` from database columns;
- include `envelope_version`, `kek_provider`, `kek_wrap_algorithm`, and
  `payload_algorithm`;
- use URL-safe base64 rather than normal base64 when serializing to the
  envelope;
- call `parseAndValidateCredentialEnvelopeV1(...)` before returning a secret
  record or invoking rewrap; and
- ensure `compareAndSwapSecret(...)` persists every envelope field.

For rewrap:

1. load and lock the row;
2. reconstruct/validate the old envelope;
3. construct canonical AAD from the connection identity and row generation;
4. call `rewrapKey` with exact old wrapping metadata;
5. update only `wrapped_dek`, `kek_id`, `kek_version`, `kek_provider`,
   `kek_wrap_algorithm`, and `updated_at_utc`; and
6. leave `ciphertext`, `nonce`, `auth_tag`, `payload_algorithm`, and generation
   byte-for-byte unchanged.

Add no type assertions (`as`) in modified P4 test/storage code.

### 6.13 `packages/token-broker-runtime/src/failures.ts`

Add closed internal diagnostic values for:

- `envelope_identity_invalid`;
- `envelope_kek_invalid`;
- `envelope_algorithm_invalid`;
- `envelope_binary_invalid`;
- `aad_invalid`;
- `kms_endpoint_invalid`;
- `kms_sovereignty_mismatch`;
- `kms_health_invalid`;
- `kms_deletion_window_invalid`;
- `kms_queue_saturated`; and
- `kms_operation_aborted`.

Extend `appendBrokerDiagnostic(...)` only with redacted stable IDs already
allowed by current calls. Do not add raw `kekId`, envelope, endpoint URL, SDK
request, provider response, or key ARN to diagnostic payload. Externally map
validation/provider errors to `connection_unavailable`, except the explicitly
required queue-saturation HTTP mapping.

### 6.14 `packages/token-broker-runtime/src/index.ts`

Export:

- `CredentialEnvelopeV1`, `KekWrapAlgorithm`, validation types, and
  `parseAndValidateCredentialEnvelopeV1`;
- `encodeCanonicalEnvelopeAad`;
- the new P4 key-protection input/health types and port;
- `BoundedKeyProtectionProvider`;
- `LocalNodeCryptoKeyProvider`; and
- `VaultTransitKeyProtectionProvider`.

Do not export:

- AWS/GCP/Azure implementations;
- provider SDK clients;
- vendor endpoint credentials;
- local master-key material;
- raw diagnostic causes; or
- canonical decoded binary payloads from a provider wrapper.

### 6.15 New `packages/token-broker-kms-aws`

Create:

```text
packages/token-broker-kms-aws/
  package.json
  tsconfig.json
  src/
    index.ts
    aws-kms-key-protection-provider.ts
    __tests__/
      aws-kms-key-protection-provider.test.ts
```

`package.json`:

- name: `@ai-crew-suite/token-broker-kms-aws`;
- private initially, matching existing broker packages;
- exact root-only export map;
- dependency on `@ai-crew-suite/token-broker-runtime`,
  `@ai-crew-suite/workflow-core` only if a runtime contract genuinely requires
  it, and the specific AWS KMS SDK packages;
- same build/typecheck/lint/test scripts as
  `packages/token-broker-providers`; and
- test-kit as a dev dependency only if the shared suite is packaged.

Implement `AwsKmsKeyProtectionProvider`:

- provider ID `aws-kms`;
- `KMS-MANAGED`;
- exact SDK account and region pinning;
- pinned custom endpoint origin, with SDK endpoint override never accepted
  outside the operator ceiling;
- no redirects or fallback region/account discovery;
- bounded SDK request timeout and abort support;
- exact historical key/version use on unwrap; and
- `getKeyHealth` resolves key state, enabled/disabled state, and deletion
  schedule.

### 6.16 New `packages/token-broker-kms-gcp`

Use the same package/test layout. `GcpKmsKeyProtectionProvider` must:

- use provider ID `gcp-kms`;
- return `KMS-MANAGED`;
- pin project, location, key ring/key, region, account/service identity, and
  exact endpoint override origin;
- use exact GCP crypto key version for historical unwrap;
- enforce timeout/abort bounds; and
- return redacted health plus destruction schedule for startup checks.

### 6.17 New `packages/token-broker-kms-azure`

Use the same package/test layout. `AzureKeyVaultKeyProtectionProvider` must:

- use provider ID `azure-keyvault`;
- use `RSA-OAEP-256` only when the configured Azure key is RSA-OAEP-256, or
  another approved canonical enum value only when the implementation actually
  maps that operation; it must never select provider-specific aliases;
- pin tenant, subscription/account scope, Key Vault origin, and region
  residency;
- resolve exact historical key version in the Key Vault URL;
- enforce timeout/abort bounds; and
- map disabled/deleted/imminent-deletion metadata to the health result.

### 6.18 Shared KMS conformance test kit

Create a private workspace-only test utility package
`packages/token-broker-kms-testkit` (or, if the P4 implementation review
rejects an extra package, an equivalent shared Vitest helper wired into each
workspace without crossing package root exports). The preferred package has:

- name `@ai-crew-suite/token-broker-kms-testkit`;
- no production consumers;
- dependency on runtime only plus Vitest as a dev dependency;
- a parameterized `runKeyProtectionConformanceSuite` and
  `ProviderHarness` type; and
- no vendor SDK dependency.

The suite must be invoked by:

- local-node;
- Vault Transit;
- AWS;
- GCP; and
- Azure.

It must cover:

- canonical AAD exact round-trip and byte equality;
- one-field AAD tampering for all seven `KeyContext` fields;
- provider-specific canonical context representation round trips;
- valid v1/v2 exact historical unwrap;
- v1-to-v2 rewrap preserving ciphertext/AAD;
- malformed envelope and pre-crypto denial matrix;
- fresh IV/salt/DEK uniqueness;
- zeroization on success/failure;
- AbortSignal behavior; and
- endpoint/origin/account/region mismatches.

The test kit must reject fake providers that do not increment observable
provider-call counters, otherwise a test could pass without proving
“fail before invocation.”

### 6.19 `apps/token-broker/src/start.ts`

Refactor boot into testable, explicit phases:

1. parse and freeze environment values;
2. verify database privileges;
3. construct one selected raw KMS provider:
   - local-node only in development/test;
   - Vault REST; or
   - one imported vendor package in the configured production deployment;
4. wrap it once in `BoundedKeyProtectionProvider`;
5. construct the envelope policy/startup configuration;
6. run `probeTokenBrokerKekHealth(...)`;
7. compose runtime and routes only after the probe passes; and
8. listen/readiness.

Add P4 env parsing:

- `TOKEN_BROKER_KEY_ID`: required;
- `TOKEN_BROKER_ALLOWED_KEK_IDS`: optional comma-separated legacy IDs, with
  trimming, deduplication, and rejection of empty entries;
- `TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS`: default `"16"`, integer `>= 1`;
- `TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH`: default `"64"`, integer `>= 0`;
- `TOKEN_BROKER_MAX_STARTUP_KEK_PROBES`: default `"32"`, integer `1..128`;
- `TOKEN_BROKER_PITR_RETENTION_DAYS`: default `"35"`, integer `>= 1`; and
- provider, endpoint, account, region, and approved-issuer settings owned by
  broker environment/secret config.

Integer strings must be accepted only if canonical decimal syntax. Missing
values use the explicitly documented defaults; malformed or out-of-range
values fail boot. Freeze the resolved `ReadonlySet<string>` and all limits.
Do not read these env values lazily inside runtime/provider calls.

The production broker must never import local-node as its selected provider.
Importing the zero-SDK class for the local dev branch is acceptable at the
composition root; selecting it in production/regulated configuration fails.

Vendor imports from `apps/token-broker` are:

```ts
import { AwsKmsKeyProtectionProvider } from
  '@ai-crew-suite/token-broker-kms-aws';
import { GcpKmsKeyProtectionProvider } from
  '@ai-crew-suite/token-broker-kms-gcp';
import { AzureKeyVaultKeyProtectionProvider } from
  '@ai-crew-suite/token-broker-kms-azure';
```

No runtime, storage, provider, workflow-core, execution-worker, or Backstage
package imports a vendor package.

### 6.20 `apps/token-broker/src/kms-startup-probe.ts`

Add a testable startup function:

```ts
export interface TokenBrokerKekStartupProbeOptions {
  readonly pool: PgPool;
  readonly keyProvider: KeyProtectionProvider;
  readonly activeKekId: string;
  readonly allowedKekIds: ReadonlySet<string>;
  readonly maxStartupKekProbes: number;
  readonly pitrRetentionDays: number;
  readonly clock: BrokerClock;
  readonly auditLogSink: AuditLogSink;
}

export async function probeTokenBrokerKekHealth(
  options: TokenBrokerKekStartupProbeOptions,
): Promise<void>;
```

The probe must:

1. parse/validate frozen config again defensively;
2. query:

   ```sql
   SELECT DISTINCT kek_id, kek_version
   FROM public.credential_payloads
   ORDER BY kek_id, kek_version
   LIMIT max + 1
   ```

   with `$1 = maxStartupKekProbes + 1`;
3. fail before any KMS call if row count is greater than the maximum;
4. fail before any KMS call if any historical `kek_id` is not in
   `allowedKekIds`;
5. always add the configured active KEK, even when the table is empty;
6. resolve/verify the active key’s active version through `getKeyHealth`;
7. probe every valid distinct historical `(kek_id, kek_version)` exactly
   through the bounded provider;
8. reject missing, disabled, or scheduled-soon keys;
9. compare every applicable `scheduledDeletionAtUtc` and deletion-window end
   to `clock.now() + pitrRetentionDays * 24h`;
10. fail closed if a deletion window is shorter than the PITR horizon; and
11. emit only redacted key-reference diagnostics.

“Active key probe” is not allowed to assume that `kekVersion` equals `kekId`.
Historical rows must preserve and pass their exact version.

### 6.21 `apps/token-broker/src/main.ts`

Extend `TokenBrokerRuntimeConfig` only with server startup values owned by the
app; keep KMS config in a typed P4 composition config rather than exposing
provider-specific secrets to route helpers.

Make `createTokenBrokerApp(...)` require a ready, already-bounded provider
when rewrap is configured. Do not perform startup probe lazily in a route.
Update the global error handler:

- `KMS_QUEUE_SATURATED` -> `503` with
  `Retry-After: <bounded-positive-seconds>`;
- pre-crypto/provider/health validation -> current sanitized
  `connection_unavailable` semantics at credential boundaries;
- provider errors remain secret-free; and
- unexpected route errors retain only the existing generic
  `TOKEN_BROKER_FAILURE` response.

`/healthz` must become reachable only after the startup sequence has completed.

### 6.22 `apps/token-broker/package.json`

Add only composition-root dependencies:

- `@ai-crew-suite/token-broker-kms-aws`;
- `@ai-crew-suite/token-broker-kms-gcp`; and
- `@ai-crew-suite/token-broker-kms-azure`.

Do not add a vendor SDK directly here; vendor SDK dependencies belong in the
three adapter packages. Do not add a production dependency on the conformance
test kit.

### 6.23 Root `package.json`

Add the three vendor package paths to any explicit `depcruise` input list.
Also add the test-kit path if it is implemented as a package. Do not weaken
the final `&& node scripts/check-token-broker-package-boundaries.mjs`.

No P4 package may be installed by manually editing the Yarn lockfile. Use the
repository package manager after the manifests change.

### 6.24 Root `tsconfig.json`

Add references for each new package in the logical `packages/*` group:

- `./packages/token-broker-kms-aws`;
- `./packages/token-broker-kms-gcp`;
- `./packages/token-broker-kms-azure`; and
- `./packages/token-broker-kms-testkit` if used.

Add `apps/token-broker` references to the three vendor packages in
`apps/token-broker/tsconfig.json`; each vendor package references runtime and
workflow-core only as its code requires.

### 6.25 `eslint.config.mjs`

Update:

- `zoneFiles` with `packages/token-broker-kms-*/src`;
- boundary element entries for each KMS package;
- `boundaries/dependencies` policies:
  - KMS packages may depend on runtime and workflow-core only for internal
    package edges;
  - KMS packages must not depend on broker app, client, storage, providers, or
    each other;
  - `broker-root` may depend on the three adapter roots;
  - vendor SDK elements are not allowed in runtime/client/provider cores;
- a named KMS-package `no-restricted-imports` rule disallowing app, storage,
  Express, `pg`, deep subpaths, and every other AI Crew Suite KMS package;
- architecture fixture category patterns for `kms-aws-*`, `kms-gcp-*`,
  `kms-azure-*`, and corresponding valid names;
- runtime test fixture denials for all new package roots; and
- the runtime vendor SDK denials, preserving the live exact diagnostics.

Do not disable `boundaries/dependencies` to make tests pass.

### 6.26 `.dependency-cruiser.cjs`

Add rules:

- each `token-broker-kms-*` package may depend only on runtime/workflow-core
  and its vendor SDK ecosystem;
- runtime/client/providers remain forbidden from all KMS adapter roots and
  vendor SDKs;
- composition roots may import the KMS package roots, but arbitrary packages
  and applications must not;
- KMS packages may not import one another;
- no KMS package may import `apps/token-broker`, storage custody, or Express;
  and
- architecture fixtures for the new package categories participate in the
  named rules.

Expand `includeOnly`/source path patterns only enough to cover the new package
directories and tests; retain dependency-cruiser’s existing exclusions.

### 6.27 `scripts/check-token-broker-package-boundaries.mjs`

Update:

- `defaultManifestPaths` with all new package manifests;
- `expectedExports` with exact root-only export maps;
- `allowedInternalDependencies` with each KMS package’s approved internal
  dependencies;
- `apps/token-broker` allowed dependencies with the three adapter roots;
- vendor-SDK ownership validation:
  - reject `@aws-sdk/*` outside the AWS package (including
    token-broker-runtime/client/provider cores);
  - reject `@google-cloud/*` outside the GCP package;
  - reject `@azure/*` outside the Azure package; and
  - reject vendor SDK entries in `peerDependencies` as well as
    `dependencies`;
- exact disallowance of KMS-to-KMS dependencies; and
- transitive graph checks so a noncomposition consumer cannot reintroduce the
  vendor SDK through an allowed-looking internal package.

Keep the script’s output deterministic and secret-free.

### 6.28 `tests/architecture/token-broker/`

Add/extend fixtures for:

- valid broker-app imports of all KMS package roots;
- invalid runtime/client/providers/workflow-core imports of each KMS package;
- invalid KMS package imports of broker app, storage broker, another KMS
  package, Express, or `pg`;
- invalid deep path imports into KMS package `src`, `dist`, or `private`;
- valid KMS package import of runtime root;
- manifest rejection for a vendor SDK in runtime, a wrong vendor SDK in each
  KMS package, missing closed exports, and KMS packages depending on the
  broker app; and
- exact expected rule names in `expected-failures.json`.

Update `tests/architecture/token-broker/README.md` only during implementation
to explain the new ownership split. This planning change must not edit it.

## 7. Provider conformance and negative test matrix

### 7.1 Canonical envelope and AAD

Add focused runtime tests in:

- `packages/token-broker-runtime/src/__tests__/credential-envelope.test.ts`;
- `packages/token-broker-runtime/src/__tests__/canonical-envelope-aad.test.ts`;
- `packages/token-broker-runtime/src/__tests__/credential-encryption.test.ts`;
- `packages/token-broker-runtime/src/__tests__/runtime-contracts.type-test.ts`.

Prove:

- exact round trip for one fixture;
- exact 4-byte BE lengths using UTF-8 byte count for multibyte fields;
- deterministic output for the same context;
- every one of the seven `KeyContext` fields changes AAD when changed;
- envelope wrapping metadata changes do not change AAD;
- v1-to-v2 wrapping-metadata rotation changes only wrapped DEK/KEK metadata;
- payload ciphertext, IV, auth tag, and AAD remain byte-identical after rewrap;
- the rotated payload decrypts; and
- a substituted cross-context ciphertext fails authentication before a grant
  is returned.

### 7.2 Four mandatory pre-crypto negative classes

Every case in every class must assert provider counters remained zero for
`unwrapKey`, `rewrapKey`, and provider `decrypt`, plus external
`connection_unavailable` and no plaintext/canary output.

1. **Identity/envelope rejection**
   - missing `envelopeVersion`;
   - version `0`, `2`, string `"1"`, or fractional values;
   - extra or unknown field;
   - missing field;
   - wrong primitive/object type;
   - duplicate JSON key;
   - prototype-shaped key.
2. **KEK identity rejection**
   - unapproved `kekId`;
   - mismatched `kekProvider`;
   - missing/unknown `kekVersion`;
   - a known version on the wrong `kekId`;
   - active key substituted for historical version.
3. **Algorithm rejection**
   - `payloadAlgorithm` missing/unknown/wrong case/legacy alias;
   - `kekWrapAlgorithm` missing/unknown;
   - provider-incompatible canonical algorithm;
   - cross-provider algorithm substitution;
   - every old provider-specific alias listed in §3.
4. **Binary/payload rejection**
   - each binary field truncated, empty, oversized, malformed, padded base64,
     standard base64, whitespace, impossible residual bits, or wrong type;
   - IV exactly 11/13 bytes;
   - tag exactly 15/17 bytes;
   - `wrappedDek` 0/4097 decoded bytes;
   - `payloadCiphertext` 0/32769 decoded bytes.

### 7.3 Historical multi-version PITR

Use a deterministic test provider with v1 and v2 master versions:

1. encrypt a row with v1;
2. encrypt a second row with v2;
3. rewrap the v1 row to v2 without payload ciphertext change;
4. restore/un-wrap an untouched historical v1 row and the v2 row in the same
   process;
5. record the exact `kekVersion` passed to unwrap; and
6. prove v1 unwrap does not select the v2 active version.

### 7.4 Fresh randomness and zeroization

For payload, local wrap, and rewrap:

- consecutive encryptions use distinct 32-byte DEKs and 12-byte IVs;
- consecutive local wraps use distinct salt/IV;
- random uniqueness is asserted without serializing the values into a failure
  message;
- every returned plaintext DEK buffer is all zeros after use; and
- provider/AEAD/audit failures still execute zeroization.

### 7.5 Bounded KMS queue

`bounded-key-protection-provider.test.ts` must prove:

- active calls start through the configured limit;
- queue admits exactly the configured depth;
- the next caller gets immediate `KMS_QUEUE_SATURATED`;
- the route mapper produces `503` and `Retry-After`;
- an aborted queued call is removed and is never invoked;
- remaining queued requests advance in FIFO order;
- a permit is released after success, provider failure, and active-call abort;
  and
- all four methods use the same limiter.

No timing-racy sleeps. Use deferred promises and explicit test-controlled
release points.

### 7.6 Startup probe

`apps/token-broker/src/__tests__/kms-startup-probe.test.ts` must prove:

- active KEK is always probed on an empty database;
- distinct rows are queried with `LIMIT max + 1`;
- exactly `max` references are allowed;
- `max + 1` references fail before any KMS network invocation;
- invalid historical KEK IDs fail before KMS;
- an unapproved/disabled historical key fails boot;
- missing active version, disabled active key, and deletion inside PITR fail
  boot;
- a boundary deletion at `now + retention` is defined and tested
  deterministically (choose `>=` as safe, `<` as failure);
- retention below deletion window passes;
- defaults are 35 days, max 32 probes, max concurrency 16, queue depth 64;
- accepted ranges and malformed integer strings fail as specified; and
- queue wrapper receives startup health operations.

### 7.7 Vault/AWS/GCP/Azure endpoint conformance

For each REST/SDK adapter, test without live cloud credentials:

- redirects refused;
- origin drift refused;
- URL userinfo refused;
- private/loopback/link-local/metadata target refused unless explicit
  loopback-test opt-in is exact;
- DNS-rebinding result change refused;
- timeout abort;
- oversized response abort;
- issuer/account/project/tenant mismatch;
- region/residency mismatch;
- endpoint override mismatch;
- exact valid target invokes the mocked transport once; and
- all failed ceiling checks invoke zero SDK/HTTP operations.

### 7.8 Type tests and no-assertion rule

All new/modified P4 test code must contain:

- zero explicit `any`;
- zero `as` type assertions;
- no `@ts-ignore`;
- no deep package path imports; and
- exact `@ts-expect-error` checks for forbidden envelope fields, caller DEK/IV
  overrides, missing `KeyContext` fields, obsolete key-provider methods, and
  wrong wrap algorithms.

Use discriminated construction helpers, `satisfies` only where it performs no
runtime assertion, typed JSON guards, and dependency injection rather than
casts. P4 must fix assertions in code it materially rewrites; it must not turn
the command into a pre-existing-repository-wide cleanup.

## 8. Step-by-step execution order

Implement in this order so each later step consumes a compiling fixed seam.

1. **Freeze test contracts**
   - add the shared P4 conformance types/test harness;
   - add failing runtime type fixtures for the exact envelope and P4 key port.
2. **Canonical envelope primitives**
   - add `credential-envelope.ts` and `canonical-envelope-aad.ts`;
   - add canonical base64 and strict object parser;
   - export them from runtime root.
3. **Key-protection port migration**
   - replace P3 method/`WrappedKey` shapes;
   - add all current call-site compiler errors intentionally, then migrate
     the local provider, runtime encryption, storage, engine helpers, and app
     tests.
4. **Local provider conformance**
   - migrate local provider to canonical AAD and exact historical versions;
   - remove production opt-in; add uniqueness, tamper, and zeroization tests.
5. **Canonical payload encryption**
   - migrate `credential-encryption.ts`;
   - add pre-crypto validator call and full negative matrix;
   - verify no decrypt call occurs for validation failures.
6. **Persistence compatibility**
   - add canonical metadata columns;
   - migrate `EncryptedCredentialRecord` and
     `PostgresCredentialStore` to one envelope;
   - add read/CAS/rewrap tests proving payload fields remain unchanged.
7. **Bounded provider and diagnostics**
   - add `BoundedKeyProtectionProvider`;
   - add sanitizer/diagnostic codes and route mapping;
   - run deterministic queue/abort tests.
8. **Vault REST provider**
   - add hardened HTTPS helper and zero-SDK Vault/OpenBao provider;
   - run local mock-server tests for redirect, timeout, cap, origin, and AAD.
9. **Vendor packages**
   - scaffold AWS/GCP/Azure package roots one at a time;
   - implement only their key port;
   - apply the shared conformance suite with mocked SDK transports.
10. **Composition-root wiring**
    - import vendors only in `apps/token-broker`;
    - add P4 env parsing and select one provider;
    - wrap once with the bounded provider.
11. **Startup probe**
    - add bounded distinct-KEK query and active-key probe;
    - add PITR/deletion checks;
    - fail before listening on every invalid condition.
12. **Architecture controls**
    - update `tsconfig.json`, root/package manifests, ESLint,
      dependency-cruiser, boundary script, and fixture matrix.
13. **Search/removal pass**
    - remove obsolete methods, JSON AAD, legacy algorithm aliases, split
      envelopes, and unintended SDK imports.
14. **Targeted verification**
    - run the workspace checks and focused fixture commands.
15. **Full exit gate**
    - run the exact commands in §10 and inspect the resulting diff.

## 9. Search-and-removal checks

Run all searches from repository root. Successful removal searches must have
zero production matches unless the search intentionally targets a negative
fixture or regression assertion.

### 9.1 Obsolete key-provider methods

```sh
rg -n "generateDataKey|unwrapDataKey|\\.rewrap\\(" \
  packages apps plugins tests scripts
```

Allowed only in:

- a specifically named negative test proving the old API is rejected; or
- historical compatibility documentation not modified by P4.

P4 production TypeScript must have zero matches.

### 9.2 Noncanonical/legacy AAD and envelope formats

```sh
rg -n "JSON\\.stringify\\(\\{[[:space:]]*$|private aad\\(|const aad =|wrappedKeyRef|nonce:|authTag:" \
  packages/token-broker-runtime/src packages/storage-postgres/src/broker.ts
```

Inspect every match. Credential payload AAD must be represented only by
`encodeCanonicalEnvelopeAad(...)`. `wrappedKeyRef` must be absent from the P4
record contract and storage implementation.

### 9.3 Legacy algorithm aliases

```sh
rg -n "HKDF-SHA256-AES-256-GCM|VAULT-TRANSIT-AES256-GCM96|AWS-KMS-SYMMETRIC-DEFAULT|GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION|AZURE-KV-(RSA-OAEP-256|A256KW)" \
  packages/token-broker-runtime packages/token-broker-kms-* apps/token-broker tests
```

Allowed only in negative rejection cases. No production TypeScript or manifest
may accept these values.

### 9.4 Vendor SDK isolation

```sh
rg -n "@aws-sdk/|@google-cloud/|@azure/" \
  packages/token-broker-runtime packages/token-broker-client \
  packages/token-broker-providers apps plugins tests/architecture/token-broker
```

Expected production matches:

- none in runtime/client/providers;
- only the AWS package manifest/source may contain `@aws-sdk/*`;
- only the GCP package may contain `@google-cloud/*`;
- only the Azure package may contain `@azure/*`; and
- architecture negative fixtures intentionally reference forbidden imports.

### 9.5 Composition-root-only KMS imports

```sh
rg -n "@ai-crew-suite/token-broker-kms-(aws|gcp|azure)" \
  packages plugins apps tests
```

Production matches must be limited to:

- `apps/token-broker/src/start.ts` or a dedicated broker composition module;
- `apps/token-broker/package.json`;
- architecture fixtures; and
- package manifests for the packages themselves if package self-references
  are genuinely required (they should not be).

### 9.6 Envelope metadata persistence

```sh
rg -n "kek_provider|kek_wrap_algorithm|payload_algorithm|envelope_version" \
  packages/storage-postgres apps/token-broker packages/token-broker-runtime
```

Verify every field is read, written, validated, and represented in
`CredentialEnvelopeV1`; no field may be accepted only in SQL and discarded in
runtime or vice versa.

### 9.7 Canonical base64 and fixed lengths

```sh
rg -n "toString\\(['\"]base64['\"]\\)|Buffer\\.from\\([^\\n]+['\"]base64['\"]" \
  packages/token-broker-runtime/src packages/storage-postgres/src/broker.ts \
  packages/token-broker-kms-*
```

Review every match:

- envelope-facing fields must use canonical URL-safe base64 validation;
- an existing normal-base64 use must have a documented provider-internal
  purpose and must never be persisted as a canonical envelope field.

### 9.8 Production/regulated local provider opt-in

```sh
rg -n "allowLocalMasterKeyInProduction|LocalNodeCryptoKeyProvider" \
  packages apps tests
```

There must be no retained opt-in property or production/regulated selection
path. Tests and the local development bootstrap are the only allowed
construction sites.

### 9.9 Type safety

Run these scoped searches against all new P4 packages and P4-modified tests:

```sh
rg -n "\bany\b|\sas\s[A-Za-z<{(]|@ts-ignore" \
  packages/token-broker-runtime/src \
  packages/token-broker-kms-aws/src \
  packages/token-broker-kms-gcp/src \
  packages/token-broker-kms-azure/src \
  packages/token-broker-kms-testkit/src \
  apps/token-broker/src/__tests__ \
  tests/architecture/token-broker
```

Review matches in comments/import names carefully. The intended P4 tests and
modified P4 code must have zero `any`, zero `as` assertions, and zero
`@ts-ignore`.

### 9.10 Environment parsing

```sh
rg -n "TOKEN_BROKER_(KEY_ID|ALLOWED_KEK_IDS|MAX_CONCURRENT_KMS_OPS|MAX_KMS_QUEUE_DEPTH|MAX_STARTUP_KEK_PROBES|PITR_RETENTION_DAYS)" \
  apps/token-broker packages docs
```

Only composition-root config parsing and implementation-time documentation
may refer to these broker-owned values. Runtime packages must receive typed
options and must not read `process.env`.

## 10. Exact exit verification commands

Activate the repository’s pinned Node first, then run the following from the
repository root:

```sh
nvm use 22.21.1
```

### 10.1 Focused P4 workspaces

```sh
yarn workspace @ai-crew-suite/token-broker-runtime typecheck
yarn workspace @ai-crew-suite/token-broker-runtime test:unit
yarn workspace @ai-crew-suite/token-broker-kms-testkit typecheck
yarn workspace @ai-crew-suite/token-broker-kms-aws typecheck
yarn workspace @ai-crew-suite/token-broker-kms-aws test:unit
yarn workspace @ai-crew-suite/token-broker-kms-gcp typecheck
yarn workspace @ai-crew-suite/token-broker-kms-gcp test:unit
yarn workspace @ai-crew-suite/token-broker-kms-azure typecheck
yarn workspace @ai-crew-suite/token-broker-kms-azure test:unit
yarn workspace @ai-crew-suite/storage-postgres typecheck
yarn workspace @ai-crew-suite/storage-postgres test:unit
yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/token-broker test:unit
```

If the shared suite is implemented as an in-repository helper rather than a
test-kit workspace, omit only the test-kit command and replace it with the
documented root command that executes the one shared suite.

### 10.2 Required full gates

Because P4 changes root TypeScript, ESLint, and package configuration, force
the cached monorepo checks:

```sh
yarn typecheck --force
yarn test:unit
yarn lint --force
yarn depcruise
```

### 10.3 Architecture negative fixtures

The normal `yarn lint --force` and `yarn depcruise` runs must prove:

- every expected negative `tests/architecture/token-broker/` fixture emits
  the exact ESLint/dependency-cruiser rule recorded in
  `expected-failures.json`;
- every valid fixture succeeds;
- every manifest fixture is rejected by
  `scripts/check-token-broker-package-boundaries.mjs`; and
- the root workspace manifests all pass the final boundary script invocation.

### 10.4 Final patch checks

```sh
git --no-pager diff --check
git --no-pager status --short
git --no-pager diff --stat
```

P4 is complete only if:

- the shared conformance matrix passes with no live cloud credentials;
- every pre-crypto negative test proves zero KMS/AEAD calls;
- historical v1+v2 PITR unwrap passes;
- v1-to-v2 rewrap leaves payload ciphertext/AAD unchanged;
- queue saturation and abort eviction pass without sleep-based races;
- startup excess-key and PITR-retention mismatch cases fail before network;
- `yarn typecheck --force`, `yarn test:unit`, `yarn lint --force`, and
  `yarn depcruise` all exit zero; and
- `git diff --check` exits zero.

## 11. Acceptance traceability

| P4 control | Primary implementation | Required evidence |
| --- | --- | --- |
| ADR-015 canonical envelope/AAD | `credential-envelope.ts`, `canonical-envelope-aad.ts`, `credential-encryption.ts` | exact bytes, tamper matrix, no pre-crypto calls |
| ADR-015 historical KEK/PITR | key-protection port, storage rewrap, startup probe | v1+v2 rows and exact version counters |
| ADR-015/REQ-008 secret-free behavior | validator, failures, audit diagnostics, route mapper | no canaries, only `connection_unavailable` |
| ADR-015/REQ-012 durable audit | local unwrap and validation/startup diagnostics | audit failure blocks required operation |
| ADR-026 zero-SDK runtime | local/Vault providers and manifests | no vendor dependencies/imports in runtime |
| ADR-026 independent cloud adapters | three KMS packages | package root-only import, mocked conformance |
| bounded KMS dispatch | `BoundedKeyProtectionProvider` | saturation, 503, Retry-After, abort eviction |
| endpoint/sovereignty | hardened HTTPS + vendor provider composition | zero network on endpoint/account/region mismatch |
| startup KEK deprecation | `kms-startup-probe.ts` | active+historical probes, max+1 denial, PITR window |
| package isolation | ESLint/dependency-cruiser/manifest fixtures | exact positive and negative architecture gates |
