# Token Broker P0 Protocol and Boundaries

## 1. Normative status

This document is the normative Source of Truth for Phase P0 of the token broker
refactor. P0 freezes protocol contracts, custody boundaries, package ownership,
fixtures, and negative gates. All requirements use normative `MUST` and
`MUST NOT` language. Behavior assigned to a later phase MUST be implemented in
that phase without changing these P0 contracts unless an explicitly reviewed
amendment supersedes this document.

The protocol version is `1`.

## 2. Routes and ownership

| Operation | Canonical route | Protocol owner | P0 fixture result |
| --- | --- | --- | --- |
| exchange | `POST /internal/v1/tokens/exchange` | `apps/token-broker` | granted wire lease, denial, or access loss |
| lookup | `POST /internal/v1/connections/lookup` | broker internal binding API | owned non-secret projection or non-enumerating denial |
| verify reauth | `POST /internal/v1/connections/verify-reauth` | broker internal binding API | `verified`, `not_completed`, `access_revoked`, or `account_mismatch` |
| list | `POST /internal/v1/connections/list` | broker connection-management API | non-secret summaries or denial |
| revoke | `POST /internal/v1/connections/revoke` | broker self-service connection API | `revoked`, `revocation_pending`, or denial |
| OAuth callback exchange | `POST /internal/v1/oauth/exchange-callback` | broker internal callback exchange | metadata, denial, or `exchange_in_progress` |
| rewrap | `POST /internal/v1/admin/credentials/rewrap` | broker break-glass admin API | P8 behavior; P0 freezes attribution and ordering |
| service credential rotation | `POST /internal/v1/admin/credentials/service` | broker break-glass admin API | P8 behavior; P0 freezes custody boundary and dual control |

The browser-facing routes
`POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start` and
`GET | POST /api/ai-crew-suite/connections/oauth/callback` MUST be owned by
`plugins/platform-backend`. The start route MUST return
`{ authorizationUrl: string }`; it MUST NOT be treated as a broker route.
The broker callback-exchange route MUST remain workload-private.

OAuth start MUST use `POST` because it creates durable state and MUST be
resistant to crawler and prefetch side effects. A later `GET` compatibility
behavior MUST require an explicit reviewed amendment.

For callback `GET`, if the `SameSite=Strict` Backstage session cookie is absent,
`platform-backend` MUST render a same-origin, CSP-locked, `no-store`,
`no-referrer` confirmation document and perform no consent lookup, tenant RLS
transaction, or upstream exchange. The document MUST submit a bounded opaque
continuation through `POST` to the same callback route. The same-origin POST
MUST validate origin and anti-CSRF, reattach the session cookie, and recover
verified server-derived `(tenantId, principalId)` context before entering
`inTenantTransaction(tenantId, ...)`. A genuinely expired session MUST redirect
to Backstage login with only the bounded, tenant-unrevealing
`oauthError=session_expired` indicator.

## 3. Wire lease, runtime envelope, and rehydration

Protocol JSON MUST use the closed `TokenBrokerWireLease` shape:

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

The wire lease MUST contain exactly those seven JSON fields. It MUST contain
only strings and arrays, and MUST contain no `Date`, function, symbol, class,
brand, `WeakMap`, or consumer method. It MUST be accepted only at transport I/O
and fixture-validation boundaries.

For protocol version 1, `protocolVersion` MUST be exactly `"1"`.
`issuedAtUtc` and `expiresAtUtc` MUST be canonical parseable UTC timestamps and
MUST satisfy `issuedAtUtc < expiresAtUtc`. `destinationOrigin` MUST be a
canonical origin, `grantedScopes` MUST be unique and non-empty, and token and
token-type values MUST be bounded and non-empty.

The wire lease MUST NOT satisfy `CredentialLease`, `SecretEnvelope`, the
`CapabilityGateway` runtime surface, or `fetchWithEnvelope(...)`.
`rehydrateCredentialLease(wireLease)` MUST be the sole conversion boundary from
wire to runtime; P1 owns its implementation in `token-broker-client`.
Direct construction, type assertions, object spreads, and fixtures MUST NOT
bypass rehydration.

`CredentialLease` and `SecretEnvelope` MUST remain in-memory only. An envelope
MUST expose only:

```ts
readonly referenceId: string
readonly boundOrigin: string
readonly expiresAt: Date
```

Secret data MUST be held in a module-private `WeakMap`. The envelope MUST have
no `secret`, `accessToken`, or enumerable equivalent, no exported getter, and no
public symbol exposing the raw token. `toJSON`, `toString`, and
`util.inspect.custom` MUST redact. `expiresAt` MUST be a `Date`.

The privileged consumer surface is:

```ts
fetchWithEnvelope<T>(
  envelope: SecretEnvelope,
  input: {
    readonly url: string;
    readonly init: RequestInit;
  },
): Promise<T>
```

Only the central trusted HTTP egress wrapper MAY retrieve the private
`WeakMap` value immediately before constructing the `Authorization` header.
The wrapper MUST verify the exact origin, expiration, and operation attempt,
reject redirects, and hold the secret only for the call. Subprocesses, workflow
state, logs, driver results, and general serializers MUST NOT receive the
consumer callback or raw secret.

## 4. Envelope version and AAD

P4 MUST use `CredentialEnvelopeV1` as the canonical payload envelope. P0
specifies only its frozen contract and fixtures.

`KeyContext` MUST have this exact tuple:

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

The canonical AAD tuple MUST be, in order:

```text
(envelopeVersion, tenantId, connectionId, principalKind, principalId,
 providerInstanceId, purpose, generation)
```

with `envelopeVersion = 1`. `encodeCanonicalEnvelopeAad(context)` MUST
length-prefix each UTF-8 field with a four-byte unsigned big-endian byte length,
in the exact order above, with no names or separators. `envelopeVersion` and
`generation` MUST be canonical base-10 integer strings. Missing, ambiguous,
non-canonical, delimiter-colliding, or reordered forms MUST fail closed before
cryptography.

`kekId`, `kekVersion`, `kekProvider`, and `kekWrapAlgorithm` are wrapping
metadata and MUST be excluded from AAD. KEK rewrap MUST NOT alter payload
ciphertext or payload AAD.

P4 envelope JSON MUST contain canonical base64 fields, fixed algorithm enums,
envelope version `1`, exactly 32 random DEK bytes, exactly 12 random IV bytes,
and bounded declared byte lengths. P4 implementations MUST use fresh random
DEK and IV values for each encryption and MUST zero plaintext DEKs and IV-secret
work buffers in `finally`. `CredentialEnvelopeV1` MUST reject malformed,
non-canonical, oversized, ambiguous, or unknown-version values before crypto.

The exact P4 envelope field contract MUST be:

| Field | Frozen contract |
| --- | --- |
| `envelopeVersion` | numeric literal `1`, with no additional version |
| `kekProvider` | provider identifier, UTF-8 1-128 bytes |
| `kekId` | allowlisted key identifier, UTF-8 1-512 bytes |
| `kekVersion` | provider key/version identifier, UTF-8 1-128 bytes |
| `kekWrapAlgorithm` | closed provider-scoped enum, UTF-8 1-128 bytes |
| `wrappedDek` | canonical base64 decoding to 1-4096 bytes |
| `payloadAlgorithm` | exact string literal `AES-256-GCM` |
| `payloadIv` | canonical base64 decoding to exactly 12 bytes |
| `payloadAuthTag` | canonical base64 decoding to exactly 16 bytes |
| `payloadCiphertext` | canonical base64 decoding to 1-32768 bytes |

The envelope MUST contain exactly those fields. `payloadAlgorithm` MUST use a
256-bit random DEK, a 96-bit random IV, and a 128-bit authentication tag bound
to canonical AAD. `kekWrapAlgorithm` MUST be exactly one of
`HKDF-SHA256-AES-256-GCM`, `VAULT-TRANSIT-AES256-GCM96`,
`AWS-KMS-SYMMETRIC-DEFAULT`, `GCP-KMS-GOOGLE-SYMMETRIC-ENCRYPTION`,
`AZURE-KV-RSA-OAEP-256`, or `AZURE-KV-A256KW`. The P4 validator MUST run before
KMS unwrap/rewrap and AEAD decrypt; MUST reject unknown keys, missing fields,
unknown provider or algorithm values, wrong versions, invalid base64, and
truncated or oversized data; and MUST map external/provider failures to
non-enumerating `connection_unavailable`.

Connect, refresh rotation, and service credential upsert MUST internally
generate a fresh cryptographically secure 32-byte DEK and 12-byte payload IV.
Production APIs MUST NOT accept caller-supplied DEK or IV overrides. Every
plaintext DEK use MUST execute `dek.fill(0)` in `finally`.

## 5. OAuth callback claim state machine

The durable claim states MUST be exactly:

```text
pending -> exchanging -> completed
                       -> failed
```

Expiration MUST be a terminal reason, not a fifth state. Expired pending or
exchanging records MUST be finalized as `failed` with sanitized
`consent_expired` or `exchange_lease_expired`.

Transaction 1 MUST atomically perform:

```text
UPDATE oauth_consents
SET status = 'exchanging',
    claim_lease_expires_at_utc = now() + bounded_lease
WHERE state_hash = $1
  AND status = 'pending'
  AND expires_at_utc > now()
RETURNING *;
```

A non-winner MUST return `409 Conflict` and perform no upstream call. An active
lease MUST return `exchange_in_progress`. The claimant MUST retain the verifier
in memory and encrypted durable consent custody until terminal finalization.

After the broker RPC, transaction 2 MUST transition:

- success: `exchanging -> completed`, set `completed_at_utc` and
  `resulting_connection_id`, and purge the verifier;
- sanitized failure: `exchanging -> failed`, set `failure_code`, and purge the
  verifier;
- expired stale lease: cleanup to `failed`, set
  `failure_code = 'exchange_lease_expired'`, purge the verifier, and MUST NOT
  retry the one-time code.

The verifier MUST NOT be purged before the RPC. The broker MUST NOT independently
claim a row owned by `platform-backend`. Crash recovery MUST link
`resulting_connection_id` or report an already-active connection without a
duplicate upsert.

The OAuth boundary MUST enforce:

- `state`: 32-256 characters and `[A-Za-z0-9._~-]+`;
- `code`: 1-2048 printable ASCII characters;
- `code_verifier`: 43-128 characters and `[A-Za-z0-9._~-]+`;
- `providerAccountId`: 1-256 trimmed characters with no C0 controls or DEL;
- `iss <= 512`, `error <= 128`, `error_description <= 512`, and
  `postConnectRedirectUri <= 2048`;
- callback logs MUST scrub code, state, and verifier;
- no tenant RLS operation before verified server-derived
  `(tenantId, principalId)` session recovery;
- cookie-less `GET` MUST perform no state hash, consent query, tenant
  transaction, or upstream exchange;
- confirmation `POST` MUST validate origin/anti-CSRF and recover identity before
  RLS; and
- expired sessions MUST use only the bounded
  `?oauthError=session_expired` login redirect.

## 6. Dual control and audit ordering

Every `/internal/v1/admin/*` mutation MUST enforce:

1. initiating operator verification through mTLS or signed JWT, never JSON;
2. a distinct verified approver and fresh unrevoked approval artifact;
3. rejection of self-approval, stale approval, revocation, invalid reason or
   ticket, and missing individual identity;
4. durable redacted pre-mutation authorization and intent evidence;
5. `503 AUDIT_INTAKE_UNAVAILABLE` with no mutation if audit intake fails;
6. custody mutation only after pre-mutation evidence is durable;
7. a second terminal redacted event; and
8. `2xx` only after outcome and durable audit conditions.

Attribution MUST contain bounded `operatorId`, distinct
`approverOperatorId`, `reason` (1-512 characters), `ticketRef` (at most 128
characters and matching the configured pattern), `authMethod`, and non-secret
outcome. Both identities MUST be cryptographically verified.

`principalHash` MUST be
`HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)`, and every event
MUST include `auditHmacKeyVersion`. The key MUST come only from the broker
secret boundary and MUST NOT appear in `app-config.yaml`. Audit redaction MUST
exclude raw provider account IDs, email, raw entity references, raw operator
PII, and descriptive ticket text.

Audit authority traces MUST include only `ADR-008`, `RFC-004`, `REQ-012`, and
`REQ-013`; `RFC-007` MUST NOT be cited as authority.

## 7. Partial revocation and honest completion

| Upstream revocation | Local purge | Durable result |
| --- | --- | --- |
| verified success | success | `revoked` / completed |
| failed, timed out, unsupported, or unverified | success | `revocation_pending` |
| success or pending | failed | `offboarding_incomplete` for offboarding and no completed disconnect response |

`revocation_pending` MUST retain only bounded retry/dependency evidence and
MUST NOT retain the raw credential. Local purge MAY proceed independently, but
the public response MUST remain pending and MUST NOT claim disconnected,
offboarded, or erased.

Self-service revoke MUST return `200` only for verified upstream revocation plus
local purge, `202` with `status: "revocation_pending"` for partial completion,
and the same non-enumerating denial for nonexistent, cross-tenant, or
cross-principal IDs.

## 8. Architecture dispositions

### 8.1 ADR-022

`ADR-022` MUST remain unchanged. `@ai-crew-suite/storage-postgres/broker` MUST
remain the canonical broker-only persistence entrypoint and MUST be imported
only by `apps/token-broker`. `PostgresCredentialStore` MUST remain behind that
subpath. P6 MAY move only broker-custody migrations to
`apps/token-broker/migrations/` without amending ADR-022.

### 8.2 RFC-401 and DF-32

RFC-401 signatures MUST be promoted for launch under ADR-011, with canonical
manifest digest verification, trust-anchor rotation, and offline startup
failure. The admitted capability and slash-prompt registry MUST be promoted,
immutable, and reject post-boot mutation. Generated shell-upgrade templates
MUST be deferred post-v1. Launch sandboxing MUST use the ADR-011 organizational
hardened-runner boundary; WASM and platform microVMs MUST remain out of scope.
Origin composition MUST promote for launch by intersecting driver, deployment,
and tenant allowed origins and validating the exact origin immediately before
dispatch. Registry, driver-digest, and run-pin agreement MUST be proved before
dispatch. DF-32 MUST defer only the `@ai-crew-suite/cli` break-glass command
group; internal admin APIs remain launch work.

## 9. Four-surface configuration ownership

| Surface | Authoritative for | MUST NOT own |
| --- | --- | --- |
| `app-config.yaml` | Public mode declaration, public URLs, public provider metadata, public OAuth client/issuer/redirect/scopes, allowed API origins, dialect selection, and non-secret deployment choices | Raw or referenced secrets, KMS/KEK identifiers, credential-bearing DB URLs, seed secrets, refresh/access tokens, private keys, or broker admin tokens |
| Broker environment and secret store | Broker-only client secrets, KMS/KEK configuration and identifiers, broker DB credentials, admin credentials, and seed references | Duplicate provider catalog or worker-facing public metadata |
| Worker composition | In-process `TokenBroker`/`ExternalSecretResolver`, private transport base URL, and workload-auth composition | OAuth secrets, refresh tokens, custody payloads, KMS/KEK values, DB credentials, provider endpoints, or display metadata |
| External adapter package config | Package-owned providers, dialect presets/default schema, external-broker capabilities, and public adapter metadata | Instance secrets, custody credentials, broker env parsing, DB/KMS material, or private workload auth |

Startup MUST fail closed on duplicate or conflicting secret/custody ownership.
`app-config.yaml` MUST be the sole public provider-catalog authority plus
validated external adapter declarations; broker environment MUST NOT duplicate
the catalog.

## 10. Phase boundary

P0 MUST include only frozen contracts, fixtures, package shells, and boundary
gates. P1-P11 own transport, runtime/provider extraction, cryptography, broker
routes, PostgreSQL moves, OAuth UI, capability-worker wiring, and eventual
compatibility-export removal. P0 MUST NOT move any of those implementations.
