# Phase P0 Implementation Plan: Token Broker Contracts, Fixtures, and Boundary Gates

## 1. Status and scope

This is the executable implementation plan for **Phase P0 only** from
[`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`](./TOKEN_BROKER_REFACTOR_PHASING_PLAN.md).
P0 is a freeze-and-gate phase. It defines the protocol, compatibility contracts,
golden fixtures, package boundaries, and negative proofs before mechanical
package extraction begins.

P0 must not move the broker runtime, providers, KMS implementations, HTTP routes,
PostgreSQL store, migrations, OAuth UI, or capability-worker wiring. Those changes
belong to P1-P11.

### P0 outcome

P0 is complete only when:

1. the P0 protocol document is normative and reviewed;
2. the temporary public/compatibility contracts are frozen in
   `packages/workflow-core/src/governance/broker-contracts.ts`;
3. golden fixtures cover all required operations and partial/denial outcomes;
4. TypeScript and Vitest prove that wire secrets, in-memory envelopes, and
   privileged egress are non-interchangeable;
5. ESLint and dependency-cruiser fail closed for source, test, manifest,
   transitive, subpath, and closed-export violations;
6. the prescribed package shells and explicit exports are present without
   moving P1+ implementation into them; and
7. all P0 exit commands pass without skipped, xfailed, or expected-success
   negative gates.

## 2. Current-state anchors

The plan is grounded in these current repository facts:

| Surface | Current state that P0 must preserve or correct |
| --- | --- |
| `packages/workflow-core/src/governance/broker-contracts.ts` | Exports consumer contracts plus temporary broker-private types. `SecretEnvelope` currently has no usable secret carrier, `createSecretEnvelope()` discards `_secret`, and the file uses a symbol-brand assertion. |
| `packages/workflow-core/src/index.ts` | Re-exports all of `./governance/broker-contracts.js`. |
| `packages/capability-adapter/package.json` | Has closed exports `.` and `./broker`; currently depends on `workflow-core` and `express`. The broker export is temporary and the consumer package will depend on `token-broker-client` in P1. |
| `packages/storage-postgres/package.json` | Has closed exports `.` and `./broker`; the latter is the broker-only persistence entrypoint retained by ADR-022. |
| `packages/capability-adapter/src/broker-client.ts` | Casts `response.json()` directly to `CredentialLease`; P0 will ban this bypass and P1 will replace it with sole wire rehydration. |
| `packages/capability-adapter/src/broker/index.ts` | Currently owns the broker engine and provider/KMS-facing contracts; it is a compatibility location, not the final P3 runtime owner. |
| `packages/storage-postgres/src/broker.ts` | Exposes `PostgresCredentialStore` and currently imports broker-private ports from `workflow-core`; P3/P6 will change the import owner without removing the ADR-022 subpath. |
| `apps/token-broker/src/main.ts` | Already owns the HTTP exchange, lookup, verify-reauth, and admin revoke/rewrap routes. It is the route authority today; list, self-service revoke, and OAuth callback exchange remain protocol-only in P0. |
| `eslint.config.mjs` | Defines `zoneRules`, `zoneA`, `zoneB`, and `promptContextCommon`; `zoneRules` ignores `src/**/__tests__/**`, and boundaries know only the existing package types. |
| `.dependency-cruiser.cjs` | Enforces existing zone and composition-root restrictions, but globally excludes all `__tests__`, and it does not yet model the three broker packages or manifest/export closedness. |
| `tsconfig.json` | Is a project-reference root. It does not reference `token-broker-client`, `token-broker-runtime`, or `token-broker-providers` because only a README currently exists for `packages/token-broker-client`. |
| root `package.json` | Runs `typecheck`, `test:unit`, lint through Turbo, and dependency-cruiser over an explicit list of current source roots. It has `eslint-plugin-boundaries` and `dependency-cruiser` installed. |
| `docs/implementation/04-capability-and-broker.md` | Is an existing implementation document, but P0 needs a separately versioned, normative protocol and boundary freeze so later phases have an immutable gate. |

## 3. P0 file inventory

Create or edit **only** the following files during P0. A P0 pull request must not
modify any other source, config, documentation, migration, or app file.

### 3.1 Normative specification

Create:

```text
docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md
```

This file is the normative P0 Source of Truth. It must contain the sections
specified in §4.

### 3.2 Contract and type-test files

Edit:

```text
packages/workflow-core/src/governance/broker-contracts.ts
```

Create:

```text
packages/workflow-core/src/__tests__/broker-contracts.test.ts
packages/workflow-core/src/__tests__/broker-contracts.type-test.ts
```

`broker-contracts.type-test.ts` is part of the TypeScript compilation but is
not a Vitest runtime file because it does not use the `.test.ts` suffix.
Place the file in `src/__tests__` to follow the repository's test convention
and to keep the file inside the package TypeScript project.

### 3.3 P0 package shells

Create these P0-only package shells. They contain contracts, package metadata,
and fixtures; P1, P3, and P5 own the later transport/runtime/provider behavior.

```text
packages/token-broker-client/package.json
packages/token-broker-client/tsconfig.json
packages/token-broker-client/src/index.ts
packages/token-broker-client/src/__tests__/package-boundaries.test.ts

packages/token-broker-runtime/package.json
packages/token-broker-runtime/tsconfig.json
packages/token-broker-runtime/src/index.ts

packages/token-broker-providers/package.json
packages/token-broker-providers/tsconfig.json
packages/token-broker-providers/src/index.ts
```

The package shells must:

- be registered as workspaces by the existing root `packages/*` glob;
- use `@ai-crew-suite/*` names;
- be `private: true` and `"type": "module"`;
- have explicit exports and no `"./*"` export;
- use the same `build`, `typecheck`, `lint`, and `test:unit` script pattern as
  the existing workspace packages;
- declare only the dependency edges specified in §7; and
- contain no runtime implementation other than compatibility re-exports needed
  for type compilation.

Do not remove
`packages/token-broker-client/README.md`; P0 leaves it as existing package
documentation.

### 3.4 Existing package manifests and project references

Edit:

```text
packages/capability-adapter/package.json
packages/storage-postgres/package.json
tsconfig.json
```

P0 changes these manifests only to close/verify exports and to express the P0
package-DAG scaffolding. Do not edit `packages/capability-adapter/src/` or
`packages/storage-postgres/src/` in P0.

### 3.5 Golden fixtures

Create the following fixture tree under the future client package:

```text
packages/token-broker-client/test-fixtures/v1/
  exchange/
    granted.request.json
    granted.response.json
    denied-binding.response.json
    access-lost.response.json
  lookup/
    owned.request.json
    owned.response.json
    denied.response.json
  verify-reauth/
    request.json
    verified.response.json
    not-completed.response.json
    access-revoked.response.json
    account-mismatch.response.json
  list/
    request.json
    response.json
    denied.response.json
  revoke/
    request.json
    revoked.response.json
    revocation-pending.response.json
    denied.response.json
  oauth-exchange-callback/
    request.json
    response.json
    denied.response.json
    exchange-in-progress.response.json
  redaction/
    exchange-wire-lease.json
    exchange-wire-lease.redacted.json
    secret-envelope.redacted.json
```

Also create:

```text
packages/token-broker-client/test-fixtures/v1/fixture-manifest.json
packages/token-broker-client/test-fixtures/v1/README.md
```

The manifest must list every fixture path, operation, expected HTTP status,
and SHA-256 digest. The README must state that fixtures are protocol evidence,
not runtime construction helpers, and must prohibit helpers from copying
fixture access tokens into `CredentialLease` or `SecretEnvelope` directly.

### 3.6 Boundary and fixture tests

Create:

```text
tests/architecture/token-broker/README.md
tests/architecture/token-broker/expected-failures.json
tests/architecture/token-broker/forbidden-imports/
  client-imports-runtime.ts
  client-imports-providers.ts
  client-imports-broker-app.ts
  runtime-imports-client.ts
  runtime-imports-providers.ts
  runtime-imports-broker-app.ts
  runtime-imports-express.ts
  runtime-imports-pg.ts
  providers-import-client.ts
  providers-import-broker-app.ts
  capability-imports-runtime.ts
  capability-imports-providers.ts
  platform-backend-imports-storage-broker.ts
  execution-worker-imports-storage-broker.ts
  capability-adapter-imports-storage-broker.ts
  token-broker-client-imports-storage-broker.ts
  workflow-core-imports-runtime.ts
tests/architecture/token-broker/forbidden-deep-paths/
  capability-imports-broker-source.ts
  storage-imports-broker-source.ts
  token-client-imports-runtime-source.ts
  token-client-imports-broker-route.ts
  token-providers-imports-provider-source.ts
  app-imports-token-broker-private-route.ts
tests/architecture/token-broker/forbidden-manifests/
  token-broker-client-forbidden-runtime/package.json
  token-broker-client-forbidden-vendor-sdk/package.json
  token-broker-runtime-forbidden-client/package.json
  token-broker-runtime-forbidden-vendor-sdk/package.json
  token-broker-providers-forbidden-client/package.json
  token-broker-providers-forbidden-app/package.json
  wildcard-exports/package.json
  missing-closed-exports/package.json
tests/architecture/token-broker/valid/
  client-imports-workflow-core.ts
  runtime-imports-workflow-core.ts
  providers-imports-runtime-and-workflow.ts
  token-broker-app-imports-storage-broker.ts
```

Create:

```text
scripts/check-token-broker-package-boundaries.mjs
```

The script reads package manifests and `package.json#exports`, computes
direct/transitive workspace dependency edges, and exits non-zero on a forbidden
edge or open/missing export. It has no broad catch or success-shaped fallback.

Create:

```text
packages/token-broker-client/src/__tests__/boundary-fixtures.test.ts
packages/token-broker-client/src/__tests__/golden-protocol-fixtures.test.ts
packages/token-broker-client/src/__tests__/wire-lease.type-test.ts
```

### 3.7 Root architecture config

Edit:

```text
eslint.config.mjs
.dependency-cruiser.cjs
package.json
```

Do not edit `tsconfig.base.json`.

## 4. Normative P0 protocol document requirements

`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md` must be
standalone and normative. Every subsequent section must use MUST/MUST NOT
language and identify the owning phase for behavior that P0 only freezes.

### 4.1 Canonical protocol version and route ownership

Define protocol version `1`.

| Operation | Canonical route | Owner in protocol | P0 fixture result |
| --- | --- | --- | --- |
| exchange | `POST /internal/v1/tokens/exchange` | `apps/token-broker` | granted wire lease, denied, or access-lost |
| lookup | `POST /internal/v1/connections/lookup` | broker internal binding API | owned non-secret projection or non-enumerating denial |
| verify reauth | `POST /internal/v1/connections/verify-reauth` | broker internal binding API | `verified`, `not_completed`, `access_revoked`, or `account_mismatch` |
| list | `POST /internal/v1/connections/list` | broker connection-management API | non-secret summaries or denial |
| revoke | `POST /internal/v1/connections/revoke` | broker self-service connection API | `revoked`, `revocation_pending`, or denial |
| OAuth callback exchange | `POST /internal/v1/oauth/exchange-callback` | broker internal callback exchange | connection metadata, denial, or `exchange_in_progress` |
| rewrap | `POST /internal/v1/admin/credentials/rewrap` | broker break-glass admin API | P8 behavior; P0 freezes attribution and ordering only |
| service credential rotation | `POST /internal/v1/admin/credentials/service` | broker break-glass admin API | P8 behavior; P0 freezes custody boundary and dual control |

The browser-facing OAuth start and callback routes remain:

```text
POST /api/ai-crew-suite/connections/:providerInstanceId/oauth/start
GET | POST /api/ai-crew-suite/connections/oauth/callback
```

owned by `plugins/platform-backend`. The start route returns JSON
`{ authorizationUrl: string }`; it is not a broker route. The broker
`oauth/exchange-callback` endpoint remains workload-private.

The callback `GET` form is the upstream provider return endpoint. If the
`SameSite=Strict` Backstage session cookie is absent on a cross-site `GET`,
`platform-backend` MUST render a same-origin, CSP-locked, `no-store`,
`no-referrer` confirmation document and perform no consent lookup, tenant RLS
transaction, or upstream exchange. The confirmation document submits a bounded,
opaque continuation through `POST` to the same callback route; that same-origin
POST re-attaches the `SameSite=Strict` Backstage session cookie. Only after the
session-derived `(tenantId, principalId)` context is verified may the POST enter
`inTenantTransaction(tenantId, ...)`. If the session is genuinely expired,
redirect to Backstage login with only a bounded, tenant-unrevealing
`oauthError=session_expired` indicator.

The document must resolve the method conflict in current prose by freezing the
P0 security disposition: start is `POST` because it creates durable state and
must be resistant to link prefetch/crawler side effects. If a later phase needs
GET compatibility, it must be a deliberately reviewed amendment, not a hidden
alias.

### 4.2 Wire lease, runtime envelope, and rehydration

Freeze two non-interchangeable types:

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

The wire type:

- contains exactly these seven JSON fields;
- contains strings and arrays only, with no `Date`, function, symbol, class,
  brand, `WeakMap`, or consumer method;
- is accepted only at transport I/O and fixture-validation boundaries; and
- must never satisfy `CredentialLease`, `SecretEnvelope`, the
  `CapabilityGateway` runtime surface, or `fetchWithEnvelope(...)`.

For protocol version 1, `protocolVersion` must validate to the exact string
`"1"`. `issuedAtUtc` and `expiresAtUtc` must be canonical parseable UTC
timestamps and must satisfy `issuedAtUtc < expiresAtUtc`. The destination must
be a canonical origin; the scopes must be a unique, non-empty list. The token
and token type must be bounded and non-empty.

`CredentialLease` and `SecretEnvelope` remain in-memory only. The envelope must
carry:

```ts
readonly referenceId: string
readonly boundOrigin: string
readonly expiresAt: Date
```

with a module-private `WeakMap` entry for secret data. There must be no
`secret`, `accessToken`, or enumerable equivalent, no exported getter, and no
public symbol exposing the raw token. `toJSON`, `toString`, and
`util.inspect.custom` must all redact. `expiresAt` must be a `Date`.

`rehydrateCredentialLease(wireLease)` is the sole conversion boundary from wire
to runtime. It is implemented by P1 in `token-broker-client`, but P0 freezes
the signature and negative type tests. Direct construction, type assertions,
object spreads, and fixtures must not bypass it.

The privileged consumer is:

```ts
fetchWithEnvelope<T>(
  envelope: SecretEnvelope,
  input: {
    readonly url: string;
    readonly init: RequestInit;
  },
): Promise<T>
```

The exact public name may be moved to `capability-adapter` in P2, but the P0
contract must freeze this semantic capability: only the central trusted HTTP
egress wrapper may retrieve the private WeakMap value immediately before
constructing the `Authorization` header. The wrapper must verify the exact
origin, expiration, and operation attempt, reject redirects, and hold the secret
only for the call. Subprocess, workflow state, logs, driver-return values, and
general serializers never receive the consumer callback or raw secret.

### 4.3 Envelope AAD and envelope version

Freeze `CredentialEnvelopeV1` as the P4 canonical envelope. P0 only specifies
and fixtures the contract; cryptographic implementation remains P4.

`KeyContext` is the exact tuple:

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

The canonical AAD tuple is:

```text
(
  envelopeVersion,
  tenantId,
  connectionId,
  principalKind,
  principalId,
  providerInstanceId,
  purpose,
  generation
)
```

with `envelopeVersion = 1`.

`encodeCanonicalEnvelopeAad(context)` must length-prefix each UTF-8 field with a
4-byte unsigned big-endian byte length, in the exact order above, without names
or separators. `envelopeVersion` and `generation` are canonical base-10 integer
strings. Non-canonical, missing, ambiguous, delimiter-colliding, or reordered
forms fail closed before crypto.

`kekId`, `kekVersion`, `kekProvider`, and `kekWrapAlgorithm` are envelope
wrapping metadata and are excluded from AAD. KEK rewrap must never alter payload
ciphertext or payload AAD.

The P0 document must reproduce the exact P0 checklist constraints for
`CredentialEnvelopeV1`, canonical base64, algorithm enums, byte lengths,
fresh 32-byte DEK/12-byte IV generation, and `finally` zeroization. These are
normative P4 implementation gates, not P0 crypto code.

### 4.4 OAuth claim and 4-state machine

Freeze the authoritative four operational claim states:

```text
pending -> exchanging -> completed
                       -> failed
```

The durable claim-state union is therefore
`pending | exchanging | completed | failed`.

Expiration is a terminal reason, not a fifth operational claim state. Pending or
exchanging records whose `expires_at_utc` or `claim_lease_expires_at_utc` has
elapsed are finalized as `failed` with the sanitized
`failure_code` `consent_expired` or `exchange_lease_expired`. This preserves a
four-state machine while retaining the required P0 expired-lease recovery
evidence.

Transaction 1:

```text
UPDATE oauth_consents
SET status = 'exchanging',
    claim_lease_expires_at_utc = now() + bounded_lease
WHERE state_hash = $1
  AND status = 'pending'
  AND expires_at_utc > now()
RETURNING *;
```

The claim must be atomic. A non-winner returns `409 Conflict` and performs zero
upstream calls. An active `exchanging` lease returns `exchange_in_progress`.
The claimant retains `code_verifier` in memory for the broker RPC and in
encrypted/durable consent custody until terminal finalization.

Transaction 2 runs only after the broker RPC:

- success: `exchanging -> completed`, set `completed_at_utc`,
  `resulting_connection_id`, and purge the verifier;
- sanitized failure: `exchanging -> failed`, set `failure_code`, and purge the
  verifier;
- expired stale lease: cleanup transitions `exchanging -> failed`, sets
  `failure_code = 'exchange_lease_expired'`, purges the verifier, and never
  retries the one-time authorization code.

Never pre-purge the verifier. Never let the broker independently claim a row
already owned by `platform-backend`. If a broker mutation committed before a
crash, recovery links `resulting_connection_id` or reports the already-active
connection without duplicate upsert.

The OAuth boundary must also freeze:

- `state`: 32-256 characters, `[A-Za-z0-9._~-]+`, validated before hashing;
- `code`: 1-2048 printable ASCII characters;
- `code_verifier`: 43-128 characters, `[A-Za-z0-9._~-]+`;
- `providerAccountId`: 1-256 trimmed characters, no C0 controls or DEL;
- `iss <= 512`, `error <= 128`, `error_description <= 512`,
  `postConnectRedirectUri <= 2048`;
- callback logs scrub `code`, `state`, and verifier;
- the callback never enters RLS before recovering a verified, server-derived
  `(tenantId, principalId)` session;
- `platform-backend` owns
  `GET | POST /api/ai-crew-suite/connections/oauth/callback`; a cross-site
  callback `GET` that lacks the `SameSite=Strict` Backstage session cookie is a
  passive recovery step only;
- the cookie-less recovery step renders a CSP-locked document with
  `Cache-Control: no-store`, an HTTP `Referrer-Policy: no-referrer` response,
  and a same-origin `POST` confirmation form; it does not perform a state hash,
  `oauth_consents` query, tenant transaction, or upstream exchange;
- the same-origin confirmation `POST` must validate origin/anti-CSRF, reattach
  the `SameSite=Strict` Backstage session cookie, and recover the verified
  server-derived `(tenantId, principalId)` before it enters
  `inTenantTransaction(tenantId, ...)`; and
- an expired Backstage session fails to the bounded login redirect
  `?oauthError=session_expired` without exposing tenant, principal, provider
  account, code, state, or verifier details.

### 4.5 Dual control and audit ordering

For every `/internal/v1/admin/*` mutation, P0 freezes unconditional
dual-control requirements:

1. verify the initiating operator from mTLS or a signed JWT; never accept an
   operator identity from JSON;
2. verify a distinct approver identity and fresh, unrevoked approval artifact;
3. reject self-approval, stale approval, revocation, invalid reason/ticket,
   or missing individual identity;
4. scrub and append attributable **pre-mutation authorization and intent
   evidence** durably through the audit sink or transactional outbox;
5. if audit intake is unavailable, return `503 AUDIT_INTAKE_UNAVAILABLE` and
   perform no custody mutation;
6. apply the custody mutation only after pre-mutation evidence is durable;
7. emit the terminal outcome as a second redacted event; and
8. return `2xx` only after the required outcome and durable audit conditions.

The bounded attribution fields are:

- `operatorId` — cryptographically verified;
- `approverOperatorId` — cryptographically verified and distinct;
- `reason` — 1-512 characters;
- `ticketRef` — at most 128 characters and validated by the configured ticket
  pattern;
- `authMethod`;
- non-secret mutation outcome.

`principalHash` is:

```text
HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)
```

and every event includes `auditHmacKeyVersion`. The secret key comes only from
the broker secret boundary, never `app-config.yaml`. Audit scrubbing omits raw
provider account IDs, emails, raw entity refs, raw operator PII, and descriptive
ticket text.

Audit authority traces only to `ADR-008`, `RFC-004`, `REQ-012`, and `REQ-013`;
`RFC-007` is not an authority.

### 4.6 Partial revocation and honest completion

Freeze these result semantics:

| Upstream revocation | Local purge | Durable result |
| --- | --- | --- |
| verified success | success | `revoked` / completed |
| failed, timed out, unsupported, or unverified | success | `revocation_pending` |
| success or pending | failed | `offboarding_incomplete` for offboarding, and no completed disconnect response |

`revocation_pending` preserves bounded retry/dependency evidence without keeping
the raw credential. Local credentials may be purged independently of upstream
revocation, but the public response remains pending and never claims
“disconnected,” “offboarded,” or “erased.”

The self-service revoke route returns:

- `200` only for fully verified revocation plus local purge;
- `202` with `status: "revocation_pending"` for partial completion; and
- the same non-enumerating denial for nonexistent, cross-tenant, or
  cross-principal connection IDs.

### 4.7 ADR-022, RFC-401, and DF-32 dispositions

Record these exact dispositions:

1. **ADR-022:** preserve the ADR unchanged. Keep
   `@ai-crew-suite/storage-postgres/broker` as the canonical broker-only
   persistence entrypoint and allow it only to `apps/token-broker`.
   `PostgresCredentialStore` remains behind that subpath. P6 may move only
   broker-custody migrations to `apps/token-broker/migrations/`; that does not
   amend ADR-022.
2. **RFC-401 signatures:** promote for launch; freeze canonical manifest digest
   and signature verification under ADR-011, including trust-anchor rotation
   and offline startup failure.
3. **RFC-401 registry:** promote for launch; use one immutable admitted
   capability/slash-prompt registry and reject post-boot mutation.
4. **RFC-401 templates:** defer to post-v1; do not pull generated shell upgrades
   into P2-P11 without an explicit amendment.
5. **RFC-401 sandboxing:** launch with the organizational hardened-runner
   boundary from ADR-011; WASM and platform microVMs are out of scope.
6. **RFC-401 origin composition:** promote for launch; intersect driver,
   deployment, and tenant allowed origins and validate exact origin immediately
   before dispatch.
7. **RFC-401 replica proof:** promote for launch; prove registry, driver
   digest, and run pin agreement before dispatch.
8. **DF-32:** defer only the `@ai-crew-suite/cli` break-glass command group
   post-v1. Internal admin APIs remain launch work.

### 4.8 Four-surface configuration Source of Truth

Copy and freeze the four-surface matrix from P0:

| Surface | Authoritative for | MUST NOT own |
| --- | --- | --- |
| `app-config.yaml` | Public mode declaration, public URLs, public provider metadata, public OAuth client/issuer/redirect/scopes, allowed API origins, dialect selection, and non-secret deployment choices | Raw or referenced secrets, KMS/KEK identifiers, DB credentials/DSNs containing credentials, seed secrets, refresh/access tokens, private keys, or broker admin tokens |
| Broker environment and secret store | Broker-only client secrets, KMS/KEK configuration/identifiers, broker DB credentials, admin credentials, and seed references | A duplicate provider catalog or worker-facing public metadata |
| Worker composition | In-process `TokenBroker`/`ExternalSecretResolver`, private transport base URL and workload auth composition | OAuth secrets, refresh tokens, custody payloads, KMS/KEK values, DB credentials, provider endpoints, or provider display metadata |
| External adapter package config | Package-owned provider implementations, named dialect presets/default schema, external-broker capabilities, and public adapter metadata | Instance secrets, custody credentials, broker env parsing, DB/KMS material, or private workload auth |

Startup must fail closed on duplicate/conflicting secret or custody ownership.
`app-config.yaml` is the sole public provider-catalog authority plus validated
external adapter declarations; broker env cannot be an alternate catalog copy.

## 5. Exact `broker-contracts.ts` implementation

Preserve the Apache header and existing public imports from
`../identity/contracts.js`.

### 5.1 Consumer-facing types to keep

Keep and improve:

```text
CredentialIntent
AccessLossReason
CredentialLease
TokenBroker
SecretEnvelope
CustodyMode
createSecretEnvelope
validateCredentialIntent
assertValidCredentialIntent
```

`CustodyMode` must be written in this standardized order and exact spelling:

```ts
export type CustodyMode =
  | 'kms-envelope-custody'
  | 'external-broker'
  | 'ephemeral-interactive';
```

P0 must reject and never generate the legacy spelling `'ephemeral'`.

### 5.2 Add JSON-only wire type

Add and export:

```ts
export interface TokenBrokerWireLease {
  readonly protocolVersion: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly accessToken: string;
  readonly tokenType: string;
  readonly destinationOrigin: string;
  readonly grantedScopes: string[];
}
```

P0 compatibility ownership:

```ts
/** @deprecated P1 moves this DTO to @ai-crew-suite/token-broker-client; remove in Phase P11. */
```

No runtime method, brand, `Date`, symbol, or generic helper belongs on this
type.

### 5.3 Private `WeakMap` envelope

Replace the current optional `_secret` discard with a typed private carrier:

```ts
interface SecretEnvelopeSecret {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
  readonly issuedAt: Date;
}

const secretEnvelopeSecrets =
  new WeakMap<SecretEnvelope, SecretEnvelopeSecret>();
```

Freeze the factory signature:

```ts
export function createSecretEnvelope(
  referenceId: string,
  boundOrigin: string,
  expiresAt: Date,
  secret?: SecretEnvelopeSecret,
): SecretEnvelope;
```

`SecretEnvelopeSecret` is an exported input interface for the privileged factory
and rehydrator only; it is not an `accessToken` property of `SecretEnvelope`.
The optional parameter preserves current synthetic broker compatibility during
P0, but a carrier-less envelope fails closed when the privileged consumer is
used. P1 production rehydration always supplies the complete carrier.

`createSecretEnvelope(...)` must validate and store the carrier. Do not accept a
plain public object as an envelope, a secret-bearing spread, or a structural
cast. Construct a strongly typed object and use `satisfies SecretEnvelope` only
for conformance. Do not use `as`, double assertions, `as const`, `any`,
`Record<string, any>`, or `unknown` casts to circumvent the shape.

The returned enumerable own string keys must be exactly:

```text
referenceId
boundOrigin
expiresAt
```

Methods are non-enumerable or otherwise intentionally excluded by explicit
property descriptors from `Object.keys` output. The secret-bearing data is not
an own property of the envelope.

`toJSON` must return a closed object with only:

```text
referenceId
boundOrigin
expiresAt
redacted
```

where `expiresAt` is an ISO string and `redacted` is `true`.

`toString` and Node's custom inspect symbol return exactly:

```text
[REDACTED SecretEnvelope]
```

No implementation may return `[object Object]`, a token fragment, a token
length, a reference that contains the token, or a stack containing the token.

### 5.4 Privileged egress consumer

Add a module-private secret lookup plus an exported privileged function with a
narrow closure type, provisionally:

```ts
export function consumeSecretEnvelope<T>(
  envelope: SecretEnvelope,
  destinationOrigin: string,
  consumer: (secret: SecretEnvelopeSecretProjection) => T,
): T;
```

`SecretEnvelopeSecretProjection` is the minimum projection:

```ts
export interface SecretEnvelopeSecretProjection {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly grantedScopes: readonly string[];
}
```

The consumer must be restricted in the JSDoc as a privileged egress primitive
for the `capability-adapter` thin HTTP wrapper only. It validates exact origin
and expiry before invoking the callback and must not return the projection.
No property or return value on `SecretEnvelope` exposes the projection.

P1/P2 will implement `rehydrateCredentialLease(...)` and
`fetchWithEnvelope(...)` over this primitive; P0 does not move the HTTP client.

### 5.5 `ExternalBrokerBundleV1`

Add these temporary public port declarations:

```ts
ExternalSecretResolver
ConnectionBindingPort
ConnectionManagementPort
ExternalConsentPort
ExternalBrokerBundleV1
```

Freeze `ExternalBrokerBundleV1`:

```ts
export interface ExternalBrokerBundleV1 {
  readonly protocolVersion: 1;
  readonly acquire: TokenBroker & ExternalSecretResolver;
  readonly binding?: ConnectionBindingPort;
  readonly management?: ConnectionManagementPort;
  readonly consent?: ExternalConsentPort;
}
```

`binding` exposes only `lookupConnection` and `verifyReauth`.
`management` exposes only `listConnections` and `revokeConnection`.
`consent` returns either a validated external consent URL or the exact
`UNSUPPORTED_IN_EXTERNAL_BROKER_MODE` discriminant. It never supplies a
broker-internal fallback or an unversioned alternate.

Use an exact protocol literal `1` in this bundle; this is not the JSON string
field `TokenBrokerWireLease.protocolVersion`.

Mark the bundle and related temporary exports:

```ts
/** @deprecated P1 moves external-broker ports to @ai-crew-suite/token-broker-client; remove in Phase P11. */
```

### 5.6 Expanded `KeyContext`

Replace the current `tenantRef + purpose` context with the seven-field shape in
§4.3.

The `purpose` union is exactly:

```ts
readonly purpose:
  | 'provider-credential'
  | 'workflow-payload'
  | 'checkpoint'
  | 'oauth-pkce-verifier';
```

`oauth-pkce-verifier` exists so P9 can encrypt and bind callback verifier
material to the same canonical AAD tuple without changing the P0 union.

`KeyContext` is broker-private and is temporarily retained in `workflow-core`
only for P0 compatibility. Mark it and all of its broker-private dependencies:

```ts
/** @deprecated P3 moves this broker-private contract to @ai-crew-suite/token-broker-runtime; remove in Phase P11. */
```

Apply that marker to:

```text
ConnectionBindingMetadata
ConnectionStatus
ConnectionMetadata
EncryptedCredentialRecord
CredentialStore
CredentialExchangeAdapter
KeyContext
WrappedKey
KeyProtectionProvider
```

P0 does not remove these exports because current
`packages/capability-adapter/src/broker/index.ts` and
`packages/storage-postgres/src/broker.ts` still consume them. P3/P6 will update
those imports. The Phase P11 removal gate is:

- no `workflow-core` declaration is imported by source or tests;
- `workflow-core` package exports do not contain these types;
- the `workflow-core` README no longer advertises custody/storage/KMS ports; and
- dependency and lint negative tests prove imports from `workflow-core` fail.

### 5.7 Structured result additions

Expand only non-secret structured response contracts required by the P0
fixtures:

- add `RevocationResult` with `revoked | revocation_pending | denied`;
- add `ConnectionListResult` and one closed, non-secret summary shape;
- add `OAuthCallbackExchangeResult` with success metadata or a structured
  non-secret denial;
- preserve the existing access-loss and exchange-denial unions.

Do not add refresh-token, verifier, client-secret, DEK/KEK, ciphertext, or
provider-token fields to any public result.

## 6. Golden fixture specification

All fixture JSON is deterministic UTF-8 with two-space indentation and a final
newline. Use fixed UTC values and synthetic, non-secret tokens such as
`fixture-exchange-token-01`; never put a production-looking credential in a
fixture.

### 6.1 Exchange

`exchange/granted.request.json` uses the exact `CredentialIntent` shape:

```json
{
  "runId": "run-p0-exchange",
  "operationKey": "read-repository",
  "attempt": 1,
  "tenantRef": "tenant-p0",
  "principal": {
    "kind": "user",
    "entityRef": "user:default/alice"
  },
  "capabilityId": "scm.read-repository",
  "standing": "user",
  "connectionId": "connection-p0-github",
  "providerAccountId": "provider-account-p0",
  "destination": {
    "providerInstanceId": "github-enterprise",
    "origin": "https://api.github.example"
  },
  "requiredPermissions": ["repo:read"],
  "allowedOrigins": ["https://api.github.example"]
}
```

`exchange/granted.response.json`:

```json
{
  "status": "granted",
  "lease": {
    "protocolVersion": "1",
    "issuedAtUtc": "2030-01-01T00:00:00.000Z",
    "expiresAtUtc": "2030-01-01T00:05:00.000Z",
    "accessToken": "fixture-exchange-token-01",
    "tokenType": "Bearer",
    "destinationOrigin": "https://api.github.example",
    "grantedScopes": ["repo:read"]
  }
}
```

`denied-binding.response.json` uses HTTP 404 and:

```json
{
  "status": "denied",
  "reason": "connection_unavailable"
}
```

The public denial intentionally does not expose tenant/principal binding
differences. `access-lost.response.json` is HTTP 409:

```json
{
  "status": "access_lost",
  "reason": "refresh_rejected",
  "connectionId": "connection-p0-github"
}
```

### 6.2 Lookup

The lookup request contains exactly:

```json
{
  "tenantRef": "tenant-p0",
  "principal": {
    "kind": "user",
    "entityRef": "user:default/alice"
  },
  "connectionIds": ["connection-p0-github"]
}
```

The success projection contains only:

```text
connectionId
tenantRef
principal
providerInstanceId
status
```

No `providerAccountId`, token, scope, generation, or custody data is added to
this run-binding projection. Denial is HTTP 404 with the same
`connection_unavailable` shape used by exchange.

### 6.3 Verify reauth

Freeze the request with:

```text
runId
tenantRef
principal
connectionId
consentRef
providerInstanceId
```

Freeze response outcomes:

```json
{ "outcome": "verified" }
```

```json
{ "outcome": "not_completed" }
```

```json
{ "outcome": "access_revoked" }
```

```json
{ "outcome": "account_mismatch" }
```

`access_revoked` is HTTP 403. The other three are HTTP 200 because they are
closed-state verification outcomes, not transport failures.

### 6.4 List

The request contains server-attributed tenant/principal identity plus no
caller-supplied authority. The response is:

```json
{
  "connections": [
    {
      "connectionId": "connection-p0-github",
      "providerInstanceId": "github-enterprise",
      "standing": "user",
      "status": "connected",
      "providerAccountDisplay": "provider-account-…",
      "grantedScopes": ["repo:read"],
      "lastUsedAtUtc": "2029-12-31T23:59:00.000Z"
    }
  ]
}
```

The display projection must not contain a raw provider account ID.

### 6.5 Revoke

The request contains:

```json
{
  "tenantRef": "tenant-p0",
  "principal": {
    "kind": "user",
    "entityRef": "user:default/alice"
  },
  "connectionId": "connection-p0-github"
}
```

The terminal response is HTTP 200:

```json
{
  "status": "revoked",
  "connectionId": "connection-p0-github"
}
```

The partial response is HTTP 202:

```json
{
  "status": "revocation_pending",
  "connectionId": "connection-p0-github",
  "retryable": true
}
```

The denial is HTTP 404 with the same uniform `connection_unavailable` payload.
Neither response includes an upstream error string, refresh token, account ID,
or provider response body.

### 6.6 OAuth exchange callback

The broker-internal request is:

```json
{
  "tenantId": "tenant-p0",
  "principalId": "user:default/alice",
  "providerInstanceId": "github-enterprise",
  "consentId": "consent-p0",
  "authorizationCode": "fixture-code-p0",
  "codeVerifier": "fixture-verifier-0123456789-abcdefghijklmnopqrstuvwxyz",
  "redirectUri": "https://backstage.example/api/ai-crew-suite/connections/oauth/callback",
  "expectedProviderAccountId": "provider-account-p0"
}
```

The success response contains only:

```json
{
  "status": "completed",
  "connectionId": "connection-p0-github",
  "providerInstanceId": "github-enterprise",
  "generation": 2,
  "grantedScopes": ["repo:read"]
}
```

The denied fixture is HTTP 403 and uses `oauth_callback_denied`. The active
claim fixture is HTTP 409:

```json
{
  "code": "exchange_in_progress"
}
```

No fixture response contains `accessToken`, `refreshToken`, `clientSecret`,
`codeVerifier`, ciphertext, wrapped keys, or raw account identity.

### 6.7 Redaction fixtures

`exchange-wire-lease.redacted.json` and
`secret-envelope.redacted.json` are the exact approved projections for logs,
errors, tests, and inspections. They contain no access-token canary. The
redacted envelope is:

```json
{
  "referenceId": "lease-p0-01",
  "boundOrigin": "https://api.github.example",
  "expiresAt": "2030-01-01T00:05:00.000Z",
  "redacted": true
}
```

For `toString` and `util.inspect`, the exact redacted text remains
`[REDACTED SecretEnvelope]`.

## 7. Package graph and closed exports

### 7.1 Required package DAG

Freeze this graph:

```text
workflow-core
  <- token-broker-client
  <- token-broker-runtime
  <- token-broker-providers

token-broker-runtime <- token-broker-providers
```

Allowed direct dependencies:

| Workspace | Allowed internal dependencies |
| --- | --- |
| `@ai-crew-suite/workflow-core` | none of the broker packages |
| `@ai-crew-suite/token-broker-client` | `@ai-crew-suite/workflow-core` only |
| `@ai-crew-suite/token-broker-runtime` | `@ai-crew-suite/workflow-core` only |
| `@ai-crew-suite/token-broker-providers` | `@ai-crew-suite/token-broker-runtime`, `@ai-crew-suite/workflow-core` |
| `@ai-crew-suite/capability-adapter` | workflow/core consumer types and, after P1, `token-broker-client`; never runtime/providers |
| `@ai-crew-suite/storage-postgres` | workflow/core compatibility in P0 and runtime after P3 |
| `apps/token-broker` | client, runtime, providers, workflow, storage, and existing composition dependencies |

`token-broker-client` and `token-broker-runtime` must contain no
`@aws-sdk/*`, `@google-cloud/*`, or `@azure/*` declaration in
`dependencies`, `peerDependencies`, or `peerDependenciesMeta`. P0 checks all
three sections, not only the direct dependency map.

### 7.2 Exact package export maps

P0 requires these exact closed maps:

`packages/workflow-core/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  }
}
```

`packages/token-broker-client/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  }
}
```

`packages/token-broker-runtime/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  }
}
```

`packages/token-broker-providers/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  }
}
```

`packages/capability-adapter/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  },
  "./broker": {
    "types": "./dist/broker/index.d.ts",
    "import": "./dist/broker/index.js"
  }
}
```

`./broker` is a compatibility export with a P11 removal gate; P0 does not
introduce another subpath.

`packages/storage-postgres/package.json`:

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js"
  },
  "./broker": {
    "types": "./dist/broker.d.ts",
    "import": "./dist/broker.js"
  }
}
```

No wildcard `"./*"` export is allowed. No `package.json` file in these packages
may include a default export that defeats the closed map.

### 7.3 Project references

Add these `tsconfig.json` references after `packages/workflow-core` in logical
order:

```json
{ "path": "./packages/token-broker-client" },
{ "path": "./packages/token-broker-runtime" },
{ "path": "./packages/token-broker-providers" }
```

The individual package tsconfigs:

- client references `../workflow-core`;
- runtime references `../workflow-core`;
- providers references both `../workflow-core` and
  `../token-broker-runtime`.

Do not add P0 project references from a forbidden consumer merely to make a
type available. Every reference must represent an actual dependency edge.

## 8. `eslint.config.mjs` specification

Retain the current `zoneFiles`, `zoneRules`, `zoneA`, `zoneB`, and
`promptContextCommon` behavior. Replace the broad test exemption for package
boundary enforcement with exact negative-fixture exclusions only.

### 8.1 Add boundary element types

Extend `settings.boundaries/elements` with:

```js
{ type: 'token-broker-client', pattern: 'packages/token-broker-client/src/**' },
{ type: 'token-broker-runtime', pattern: 'packages/token-broker-runtime/src/**' },
{ type: 'token-broker-providers', pattern: 'packages/token-broker-providers/src/**' },
{ type: 'storage-postgres', pattern: 'packages/storage-postgres/src/**' },
{ type: 'capability-adapter', pattern: 'packages/capability-adapter/src/**' },
{ type: 'platform-backend-tests', pattern: 'plugins/platform-backend/src/**/__tests__/**' },
{ type: 'worker-tests', pattern: 'apps/execution-worker/src/**/__tests__/**' },
{ type: 'capability-tests', pattern: 'packages/capability-adapter/src/**/__tests__/**' },
```

If a single glob element cannot distinguish package tests from source for the
boundary plugin, use one `tokenBrokerBoundaryFiles` flat config that applies to:

```text
packages/**/src/**/*.{ts,tsx}
plugins/**/src/**/*.{ts,tsx}
apps/**/src/**/*.{ts,tsx}
```

including `__tests__`. The only ignores are:

```text
tests/architecture/token-broker/forbidden-imports/**
tests/architecture/token-broker/forbidden-deep-paths/**
```

Do not ignore `tests/**` generally.

### 8.2 `boundaries/dependencies` policies

Add policies that allow:

- client -> workflow-core;
- runtime -> workflow-core;
- providers -> runtime and workflow-core;
- capability-adapter -> workflow-core and token-broker-client only;
- existing composition root roles -> the documented adapter/client packages;

and disallow all other token-broker package edges by the existing
`default: 'disallow'`.

The rule must apply to AST `import` and `export-from` statements in source and
test files.

During P0 only, add a narrow, exact-file transitional allowlist for existing
pre-refactor imports inside:

```text
packages/capability-adapter/src/broker/index.ts
packages/capability-adapter/src/broker/adapters.ts
packages/capability-adapter/src/broker/local-node-crypto-key-provider.ts
packages/storage-postgres/src/broker.ts
```

Each exception MUST be path-scoped, import/rule-specific, and documented with
its removal owner:

- capability-adapter legacy broker implementation: remove in P3;
- storage-postgres broker compatibility import: update in P6; and
- the entire transitional allowlist must be gone by P11.

The allowlist exists only when an unchanged legacy import in those two existing
paths would otherwise fail a newly introduced P0 boundary rule before its
ownership move. It MUST NOT exempt the package outside those files, any new
file, any copied legacy implementation, any `__tests__` file, any dependency
manifest, or any `tests/**` architecture fixture. Add tests that delete or
disable the allowlist and prove the new P3/P6 removal target fails as intended.

### 8.3 `no-restricted-imports` rules

Add these restrictions:

For `packages/token-broker-client/src/**` and its tests:

```text
deny @ai-crew-suite/token-broker-runtime
deny @ai-crew-suite/token-broker-providers
deny @ai-crew-suite/storage-postgres or any subpath
deny @ai-crew-suite/capability-adapter/broker
deny pg, node:crypto, express
deny apps/token-broker
deny relative or package deep paths below src/private
```

For `packages/token-broker-runtime/src/**` and tests:

```text
deny token-broker-client
deny token-broker-providers
deny capability-adapter
deny storage-postgres/broker
deny express, pg
deny apps/token-broker, plugins/platform-backend, apps/execution-worker
```

For `packages/token-broker-providers/src/**` and tests:

```text
deny token-broker-client
deny storage-postgres/broker
deny capability-adapter
deny pg, express
deny apps/token-broker
```

For `packages/capability-adapter/src/**` and tests:

```text
deny token-broker-runtime
deny token-broker-providers
deny apps/token-broker
deny storage-postgres/broker
```

For `plugins/platform-backend`, `apps/execution-worker`,
`packages/capability-adapter`, and `packages/token-broker-client`:

```text
deny @ai-crew-suite/storage-postgres/broker
```

Only `apps/token-broker` may import the broker storage entrypoint.

### 8.4 Subpath policy

For all package imports, ban:

```text
@ai-crew-suite/*/src/**
@ai-crew-suite/*/dist/**
@ai-crew-suite/*/migrations/**
@ai-crew-suite/*/routes/**
@ai-crew-suite/*/private/**
```

Permit only exact exported package specifiers from §7.2.

### 8.5 Test and negative-fixture behavior

Normal `src/**/__tests__/**` files are linted by the same restrictions.
The explicit forbidden fixture directories are excluded from normal lint only
because `boundary-fixtures.test.ts` runs ESLint on each exact file and expects:

- a non-zero lint result;
- the named boundary rule in diagnostics; and
- at least one concrete diagnostic location.

Any fixture unexpectedly passing is a test failure. The test never converts a
lint failure into a pass unless the exact file is present in
`expected-failures.json`.

## 9. `.dependency-cruiser.cjs` specification

### 9.1 Scan roots

The root `depcruise` script must scan all of:

```text
packages/backend/src
packages/app/src
packages/workflow-core/src
packages/reasoning-core/src
packages/temporal-adapter/src
packages/storage-postgres/src
packages/memory-manager/src
packages/model-adapter/src
packages/capability-adapter/src
packages/token-broker-client/src
packages/token-broker-runtime/src
packages/token-broker-providers/src
plugins/platform-backend/src
plugins/prompt-context-common/src
plugins/prompt-context-backend/src
plugins/platform/src
apps/execution-worker/src
apps/token-broker/src
```

Remove the categorical `exclude: '(^|/)__tests__/'`. The only dependency-cruiser
exclusions are the exact two forbidden fixture source directories:

```text
tests/architecture/token-broker/forbidden-imports
tests/architecture/token-broker/forbidden-deep-paths
```

### 9.2 Forbidden rules

Add named error-severity rules:

```text
token-broker-client-dag
token-broker-runtime-dag
token-broker-providers-dag
capability-adapter-no-broker-private
broker-storage-subpath-allowlist
broker-implementation-deep-paths
broker-manifest-export-closedness
```

Rules must cover:

- package roots by regex;
- AST source/test imports;
- package `dependencies` and `peerDependencies` resolved edges;
- transitive edges, not an allow-by-first-hop exception;
- forbidden deep specifiers;
- the storage broker subpath allowlist; and
- `exports` map resolution by rejecting any non-enumerated subpath.

`broker-storage-subpath-allowlist` must:

- allow only `from.path` matching `^apps/token-broker/src`;
- target
  `@ai-crew-suite/storage-postgres/broker`; and
- reject all imports from platform-backend, execution-worker,
  capability-adapter, token-broker-client/runtime/providers, workflow-core,
  and packages/backend.

`broker-implementation-deep-paths` must reject:

```text
@ai-crew-suite/token-broker-client/src/...
@ai-crew-suite/token-broker-runtime/...
@ai-crew-suite/token-broker-providers/...
@ai-crew-suite/storage-postgres/migrations/...
@ai-crew-suite/capability-adapter/broker/private/...
apps/token-broker/src/...
```

The policy must not accept a package deep import merely because it resolves to
a file when the package export map rejects it.

Add the same P0-only transitional allowlist as exact `from.path` exceptions for:

```text
^packages/capability-adapter/src/broker/(?:index|adapters|local-node-crypto-key-provider)\.ts$
^packages/storage-postgres/src/broker\.ts$
```

Apply the exception only to the specific pre-existing P0 compatibility import
that is scheduled to move; never make it a package-wide `pathNot` or a default
allow. Tag the capability-adapter exception for P3 removal, the storage
exception for P6 removal, and require the whole allowlist to be removed in P11.
The exceptions MUST NOT cover tests, `__tests__`, sibling files, manifests,
transitive manifest edges, deep paths, or boundary-fixture failures. Every
exception must be exercised by an explicit unit test that proves removing it
causes the intended dependency rule to fail.

### 9.3 Manifest checker supplement

Dependency-cruiser does not replace explicit manifest validation. Add
`scripts/check-token-broker-package-boundaries.mjs` and invoke it as the final
command in `package.json`'s `depcruise` script.

The checker must:

1. parse every checked package manifest without a permissive fallback;
2. require an exact closed `"exports"` object;
3. reject `"./*"` or any unapproved path;
4. inspect `dependencies`, `optionalDependencies`, `peerDependencies`, and
   `peerDependenciesMeta`;
5. reject client/runtime cloud vendor SDKs and forbidden broker edges;
6. resolve direct and transitive workspace dependency graphs;
7. reject a transitive path from client/runtime/providers to a forbidden edge;
8. check the `tests/architecture/token-broker/forbidden-manifests` fixtures
   in the negative harness; and
9. print stable diagnostics containing package name and forbidden key/path.

No broad `try/catch` may turn a parse or graph error into a clean result.

## 10. Root `package.json` specification

Edit root `package.json`:

- expand `depcruise` with the new package source roots from §9.1;
- append
  `node scripts/check-token-broker-package-boundaries.mjs` after the
  dependency-cruiser invocation; and
- do not weaken `typecheck`, `test:unit`, or `lint`.

Recommended shape:

```json
"depcruise": "depcruise --config .dependency-cruiser.cjs <scan roots> && node scripts/check-token-broker-package-boundaries.mjs"
```

Do not add a new dependency. The root already declares `dependency-cruiser`,
`eslint`, `eslint-plugin-boundaries`, TypeScript, and Vitest.

## 11. Vitest and type-test requirements

### 11.1 `broker-contracts.test.ts`

Test:

1. `TokenBrokerWireLease`-compatible JSON remains plain JSON and has exactly
   seven keys in the required order-independent set;
2. `createSecretEnvelope` returns a runtime object with `expiresAt instanceof Date`;
3. `Object.keys(envelope)` exposes no secret and contains only the three
   metadata keys;
4. `JSON.stringify(envelope)`, `String(envelope)`, and
   `inspect(envelope)` contain no token canary;
5. the exact JSON redaction shape and custom-inspection text match fixtures;
6. a wrong origin is rejected by the privileged consumer without invoking the
   callback;
7. an expired envelope is rejected without invoking the callback;
8. a valid envelope invokes the consumer and the consumer observes only the
   minimum projection;
9. all three custody modes type-check and `'ephemeral'` fails at type level;
10. malformed `KeyContext` values fail validation at the P4 boundary defined by
    the type contract; and
11. broker-private contracts are still exported only through the compatibility
    surface and carry declaration-level `@deprecated` evidence.

The tests must not contain `any` or type assertions to inspect private state.
Use direct serialization, inspection, key enumeration, and runtime predicates.

### 11.2 `broker-contracts.type-test.ts`

Use `@ts-expect-error` for at least:

```ts
declare const wireLease: TokenBrokerWireLease;
declare const envelope: SecretEnvelope;
declare const gateway: CapabilityGateway;

// @ts-expect-error raw wire DTO cannot be a runtime credential lease.
const lease: CredentialLease = wireLease;

// @ts-expect-error raw wire DTO must be rehydrated before gateway use.
gateway.execute(wireLease);

// @ts-expect-error raw wire DTO cannot be consumed as an envelope.
fetchWithEnvelope(wireLease, request);

// @ts-expect-error SecretEnvelope has no public accessToken property.
envelope.accessToken;

// @ts-expect-error legacy custody spelling is not accepted.
const legacyMode: CustodyMode = 'ephemeral';

// @ts-expect-error a partial key context is invalid.
const partialContext: KeyContext = {
  tenantId: 'tenant-p0',
  purpose: 'provider-credential',
};
```

Adapt the existing `CapabilityGateway` method names to the exact final P2
consumer signature, but retain the two required negative statements: raw wire
lease cannot reach gateway use or `fetchWithEnvelope`.

Add positive compile cases for a hydrated `CredentialLease`, a factory-created
`SecretEnvelope`, and `ExternalBrokerBundleV1`.

### 11.3 Golden fixture tests

`golden-protocol-fixtures.test.ts` must:

- parse every `test-fixtures/v1/**/*.json` fixture;
- compare exact key sets and discriminants;
- verify unknown extra fields fail;
- validate status-to-HTTP mappings;
- assert all required fixture paths are present in
  `fixture-manifest.json`;
- verify SHA-256 digests match;
- ensure `revocation_pending` is HTTP 202 and never `revoked`;
- ensure no secret field survives a redaction fixture;
- ensure `oauth/exchange-callback` never exposes code/verifier/token/ciphertext;
- ensure a raw wire lease cannot be accepted by a runtime lease parser type.

### 11.4 Boundary tests

`package-boundaries.test.ts` and `boundary-fixtures.test.ts` must:

1. check the exact package export maps from §7.2;
2. check all direct and transitive manifest edges;
3. invoke dependency-cruiser against every exact forbidden import/deep-path
   fixture and require the rule-specific failure;
4. invoke ESLint against every forbidden import/deep-path fixture and require
   the expected rule;
5. run the manifest checker against every forbidden manifest fixture and
   require a non-zero exit;
6. run positive fixtures and require zero diagnostics;
7. assert `@ai-crew-suite/storage-postgres/broker` appears only in
   `apps/token-broker/src/main.ts` among current consumers; and
8. fail if any negative fixture is absent from `expected-failures.json`.

Tests execute tools with an explicit file list and an explicit timeout. They do
not shell-expand globs and do not interpret the output as success on a timed
out or killed process.

## 12. Negative boundary matrix

Every row below must have one exact negative fixture and an entry in
`expected-failures.json`.

| Forbidden edge | ESLint rule | Dependency rule |
| --- | --- | --- |
| client -> runtime | `boundaries/dependencies`, `no-restricted-imports` | `token-broker-client-dag` |
| client -> providers | same | `token-broker-client-dag` |
| client -> broker app | same | `token-broker-client-dag` |
| runtime -> client | same | `token-broker-runtime-dag` |
| runtime -> providers | same | `token-broker-runtime-dag` |
| runtime -> broker app | same | `token-broker-runtime-dag` |
| runtime -> express | `no-restricted-imports` | `token-broker-runtime-dag` |
| runtime -> pg | `no-restricted-imports` | `token-broker-runtime-dag` |
| providers -> client | same | `token-broker-providers-dag` |
| providers -> broker app | same | `token-broker-providers-dag` |
| capability -> runtime/providers | same | `capability-adapter-no-broker-private` |
| workflow -> runtime | `boundaries/dependencies` | zone/package policy |
| platform backend -> storage broker | `no-restricted-imports` | `broker-storage-subpath-allowlist` |
| execution worker -> storage broker | same | same |
| capability adapter -> storage broker | same | same |
| client -> storage broker | same | same |
| deep `src` path | package subpath rule | `broker-implementation-deep-paths` |
| deep migration path | package subpath rule | `broker-implementation-deep-paths` |
| deep provider/KMS route path | package subpath rule | `broker-implementation-deep-paths` |
| manifest forbidden direct edge | fixture import in same fixture must fail AST lint | manifest checker + dependency rule |
| manifest forbidden transitive edge | traversal fixture | manifest checker + dependency rule |
| vendor SDK in client/runtime | manifest fixture | manifest checker |
| wildcard/missing exports | no ESLint AST import equivalent | manifest/export checker and package-resolution fixture |

The test suite must never create a `skip` or expected-pass record for an
unimplemented package. A missing package is a P0 failure after scaffolding.

## 13. Step-by-step execution order

Implement P0 in this exact order:

1. **Baseline:** run `git status --short`, then run all four exit commands
   before edits to record pre-existing failures. Do not fix unrelated failures.
2. **Freeze narrative:** create
   `docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md` using §4,
   including the route table, wire/runtime split, OAuth machine, audit ordering,
   partial revocation, ADR/RFC/DF decisions, and config matrix.
3. **Freeze fixtures:** create the complete fixture tree and
   `fixture-manifest.json`; review every key set manually before code changes.
4. **Scaffold packages:** create the three package manifests, tsconfigs, and
   minimal `src/index.ts` files. Add explicit closed exports and add their root
   TypeScript references.
5. **Freeze compatibility contracts:** edit only
   `packages/workflow-core/src/governance/broker-contracts.ts` according to §5.
   Add JSDoc to every exported declaration and required `@deprecated` markers.
6. **Add runtime contract tests:** create
   `broker-contracts.test.ts` and make the exact redaction,
   WeakMap/serialization, origin, expiry, and custody-mode tests pass.
7. **Add compile-only type tests:** create
   `broker-contracts.type-test.ts` and
   `wire-lease.type-test.ts`. Confirm every `@ts-expect-error` is consumed by a
   real diagnostic and every positive use compiles.
8. **Add fixture conformance tests:** create
   `golden-protocol-fixtures.test.ts`, including exact fixture digest and
   secret-canary checks.
9. **Install boundary models:** extend `eslint.config.mjs` and
   `.dependency-cruiser.cjs` with the element types, DAGs, deep-path policies,
   test coverage, and storage-broker allowlist from §§8-9.
10. **Add manifest checker:** create
    `scripts/check-token-broker-package-boundaries.mjs`; make the checked
    manifests and the explicit manifest fixtures deterministic.
11. **Wire the root command:** edit the root `package.json` `depcruise`
    command to scan all new package roots and run the manifest checker.
12. **Add negative fixtures and harness:** create the exact fixture tree,
    `expected-failures.json`, and `boundary-fixtures.test.ts`. Verify every
    positive fixture remains clean and every negative fixture fails for the
    expected rule.
13. **Run focused contract gates:** run workflow-core and token-broker-client
    typecheck/unit tests to eliminate contract-local errors before root gates.
14. **Run P0 exit gates:** run the commands in §14 in the specified order.
15. **Review scope:** inspect `git diff --stat` and the complete diff. P0 must
    contain only §3 files. A source file outside the listed contract and
    compatibility shell files is a scope violation.
16. **Finish:** run `git diff --check` last and ensure it exits zero.

## 14. Exact verification commands

Activate the repository-configured Node version before all Yarn commands. The
repository's `.nvmrc`, when present, is authoritative; otherwise verify that
`package.json#engines.node` admits Node 22 and select the repository-supported
Node 22 major instead of relying on a stale hardcoded patch version:

```sh
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
if [ -f .nvmrc ]; then
  nvm use
else
  node_engine="$(node -p 'require("./package.json").engines?.node ?? ""')"
  case "$node_engine" in
    *22*) nvm use 22 ;;
    *) echo "package.json does not configure a Node 22 engine" >&2; exit 1 ;;
  esac
fi
```

Run focused P0 checks while iterating:

```sh
yarn workspace @ai-crew-suite/workflow-core typecheck
yarn workspace @ai-crew-suite/workflow-core test:unit
yarn workspace @ai-crew-suite/token-broker-client typecheck
yarn workspace @ai-crew-suite/token-broker-client test:unit
```

Run the mandatory exit gates, in order:

```sh
yarn typecheck --force
yarn test:unit --force
yarn lint --force
yarn depcruise
git diff --check
```

Acceptance requires:

- every command exits 0;
- no negative fixture is skipped, xfailed, or reported as success;
- every `@ts-expect-error` is consumed (unused directives are errors);
- there is no `any` or type assertion introduced in the P0 contract/test
  changes;
- dependency-cruiser and ESLint diagnostics match
  `expected-failures.json` for intended fixtures only;
- all approved package maps are closed;
- both `src/**` and `__tests__/**` are governed; and
- `git diff --check` is the final command after any review edit.

## 15. Explicitly deferred to later phases

Do not implement these in P0:

- P1: HTTP client extraction, URL/DTO transport validation, OAuth authorization
  builder, external extension wiring, or normal consumer package rewrites.
- P2: capability-gateway acquisition, lease rehydration at runtime, or
  redirect/error-redaction egress changes.
- P3: broker runtime extraction, `BrokerCredentialProvider`, generation fencing,
  or removal of `capability-adapter/broker` implementation ownership.
- P4: KMS/AAD/envelope cryptography and vendor KMS adapter packages.
- P5: provider package implementation and OAuth dialect adapters.
- P6: custody-store move behavior, schema changes, or migration movement.
- P7: route implementation for list/revoke/callback exchange.
- P8: dual-control route implementation, rewrap/service rotation, lifecycle and
  revocation automation.
- P9: Backstage routes, consent UI, callback persistence, or config schema
  wiring.
- P10: external-broker vendor adapters.
- P11: compatibility-export removal, current/planned doc cleanup, packaging,
  and release/runbook cleanup.

P0 freezes and tests the contracts that make those phases safe; it does not
silently implement them early.

