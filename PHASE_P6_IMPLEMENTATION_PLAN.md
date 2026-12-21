# Phase P6 Implementation Plan: Isolate Custody Persistence and Database Roles

## 1. Purpose

This document is the standalone implementation specification for
**`### Phase P6: Establish Custody Storage, Schema, and Migrations`** in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P6 isolates broker custody persistence and database roles without changing
the protocol frozen in
`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`. The
implementation must satisfy:

- `ADR-022`: direct PostgreSQL access with distinct package entrypoints and
  least-privilege runtime roles;
- `ADR-026`: broker-only custody DDL and `token_broker` grants live under
  `apps/token-broker/migrations/`, while external-broker deployments do not
  provision custody schema;
- `REQ-008`: redaction and fail-closed boundary behavior;
- `REQ-012`: append-only, attributed audit behavior; and
- the complete Phase P6 checklist in
  `TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

This plan does not authorize the implementation. The present planning change
adds only this file. The implementation phase must not modify protocol shapes,
provider behavior, HTTP routes, or later P7-P11 responsibilities.

## 2. Scope and non-goals

### 2.1 In scope

1. Preserve `@ai-crew-suite/storage-postgres/broker` as the only public
   broker-custody persistence entrypoint and allow it only in
   `apps/token-broker`.
2. Move broker-only custody DDL and broker-role grants from
   `packages/storage-postgres/migrations/` to
   `apps/token-broker/migrations/`.
3. Preserve shared `connections` and `oauth_consents` metadata in
   `packages/storage-postgres/migrations/`.
4. Make both migration sets independently replay-safe for fresh databases and
   for deployments that previously executed the current
   `005_broker_custody.sql`.
5. Enforce least-privilege custody grants and fail-closed startup verification
   for the broker and Backstage.
6. Enforce `FORCE ROW LEVEL SECURITY` and
   `inTenantTransaction(tenantId, ...)` for all operations on:
   - `connections`;
   - `oauth_consents`;
   - `credential_payloads`;
   - `connector_generation_fences`; and
   - `credential_refresh_lease`.
7. Add the P6 connection upsert, provider-account validation, credential CAS,
   refresh-lease CAS, generation-fence CAS, timeout, OAuth state-hash, envelope,
   and negative role/RLS behavior.
8. Tighten ESLint, dependency-cruiser, manifest/source boundary checks, and
   architecture fixtures so the P0/P3 exceptions that allowed broker storage
   access outside the broker are removed.
9. Add focused, typed Vitest unit and PostgreSQL integration coverage with zero
   `any` and zero TypeScript type assertions in every P6-added or P6-modified
   test.

### 2.2 Explicit non-goals

- P7 HTTP route implementation, route-level admission control, response timing
  floors, or callback exchange endpoints.
- Moving `PostgresCredentialStore` out of
  `@ai-crew-suite/storage-postgres/broker` or introducing a replacement
  broker-custody package.
- Giving Backstage, the execution worker, `capability-adapter`, or
  `token-broker-client` direct access to custody tables or the broker subpath.
- Running broker DDL with the runtime `token_broker` connection. Custody
  migrations remain an owner/admin deployment step.
- Exposing migration files or source paths through a package export map.
- Changing the P0 wire protocol, `CredentialEnvelopeV1`, or `CustodyMode`.
- Implementing service-credential APIs, P8 rewrap routes, or P11 compatibility
  removal.

## 3. Authoritative requirements and conflict resolution

### 3.1 Package ownership is fixed by ADR-022

The canonical implementation remains:

```ts
import { PostgresCredentialStore } from
  '@ai-crew-suite/storage-postgres/broker';
```

and only `apps/token-broker` may use it. The storage package's root and broker
export maps in `packages/storage-postgres/package.json` must remain:

```json
".": {
  "types": "./dist/index.d.ts",
  "import": "./dist/index.js"
},
"./broker": {
  "types": "./dist/broker.d.ts",
  "import": "./dist/broker.js"
}
```

The following consumers are forbidden from importing either that package
subpath or `packages/storage-postgres/src/broker.ts`:

- `plugins/platform-backend`;
- `apps/execution-worker`;
- `packages/capability-adapter`; and
- `packages/token-broker-client`.

P11 compatibility code must not create a second custody implementation or a
second entrypoint.

### 3.2 Metadata and custody DDL have different owners

The final ownership matrix is:

| DDL or policy | Owner after P6 |
| --- | --- |
| `connections` table, indexes, constraints, and RLS | `packages/storage-postgres/migrations/` |
| `oauth_consents` table, indexes, constraints, state-hash columns, claim state, and RLS | `packages/storage-postgres/migrations/` |
| `credential_payloads` table, envelope constraints, probe function, and RLS | `apps/token-broker/migrations/` |
| `connector_generation_fences` table and RLS | `apps/token-broker/migrations/` |
| `credential_refresh_lease` table, foreign key, and RLS | `apps/token-broker/migrations/` |
| grants to `token_broker` | `apps/token-broker/migrations/` |
| application-runtime grants unrelated to custody | `packages/storage-postgres/migrations/` |

External-broker deployments run only the storage migration set. Custody
deployments run the storage set first and then the broker migration set.
The broker migration set must work on a fresh database and on a database where
the current storage `005_broker_custody.sql` and `007_w04_effects_and_approvals.sql`
have already created any subset of the custody objects.

### 3.3 Required role matrix

The runtime `token_broker` role must have:

- `SELECT, INSERT, UPDATE, DELETE` on all three custody tables:
  - `credential_payloads`;
  - `connector_generation_fences`;
  - `credential_refresh_lease`;
- only non-secret `connections` access required by P6/P7 metadata behavior:
  read the connection metadata projection, insert or reconnect a connection,
  and update the status/generation/non-secret grant projection; it must not be
  granted broad custody-style `DELETE` access; and
- the existing minimal `SELECT` access to `runs` and `oauth_consents`, plus
  `SELECT, INSERT` on `audit_log`.

`app_runtime` is the live shared Backstage/worker role today. The migration
must revoke custody privileges from `app_runtime` and, when present, from
explicit `platform_backend` and `execution_worker` roles. None of those roles
may hold `SELECT`, `INSERT`, `UPDATE`, or `DELETE` on any custody table, whether
directly or through a role grant.

The migration must not silently recreate a privileged role. Existing role
attributes are validated as `LOGIN`, `NOINHERIT`, `NOSUPERUSER`,
`NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, and `NOBYPASSRLS`.
Startup privilege verification is a second defense; it does not replace
correct grants.

### 3.4 `CustodyMode` remains a closed type

The live canonical type in
`packages/workflow-core/src/governance/broker-contracts.ts` is:

```ts
export type CustodyMode =
  | 'kms-envelope-custody'
  | 'external-broker'
  | 'ephemeral-interactive';
```

P6 must reject and never persist an `'ephemeral'` alias. Runtime storage
configuration, examples, migration tests, and startup tests must use the exact
three values above.

### 3.5 Credential envelope remains frozen at v1

`credential_payloads` accepts only the P4 `CredentialEnvelopeV1` projection:

- `envelope_version = 1`;
- bounded `kek_provider`, `kek_id`, and `kek_version`;
- a P4-approved `kek_wrap_algorithm`;
- `payload_algorithm = 'AES-256-GCM'`;
- ciphertext length `1..32768`;
- nonce length `12`;
- authentication-tag length `16`; and
- wrapped-DEK length `1..4096`.

The database stores binary columns, while TypeScript validation remains in
`parseAndValidateCredentialEnvelopeV1(...)` and
`validateCredentialEnvelopeForProvider(...)`. SQL constraints are defense in
depth, not a replacement for pre-crypto validation.

## 4. Live P0-P5 baseline

### 4.1 Storage package exports and stores

`packages/storage-postgres/package.json` currently exports root and `./broker`.
`packages/storage-postgres/src/index.ts` exports `migrate`,
`inTenantTransaction`, shared stores, and P4/P5-era W04 OAuth storage. It does
**not** export `PostgresCredentialStore`.

`packages/storage-postgres/src/broker.ts` exports:

```ts
export class PostgresCredentialStore implements CredentialStore
```

Its current public methods are:

```ts
listBindingMetadata(tenantRef, principal)
acquireRefreshLease(tenantRef, connectionId, holderId, generation, leaseMs)
releaseRefreshLease(tenantRef, connectionId, holderId)
getMetadata(tenantRef, connectionId)
readSecret(tenantRef, connectionId)
rewrapSecret(tenantRef, connectionId, keyProvider)
rewrapCredentialSecret(tenantRef, connectionId, keyProvider)
compareAndSwapSecret(record, expectedGeneration)
advanceCredentialGenerationFence(tenantRef, connectorId, fenceGeneration)
setStatus(tenantRef, connectionId, nextStatus)
purge(tenantRef, connectionId)
```

The canonical storage port currently lives in
`packages/token-broker-runtime/src/contracts/storage.ts` and does not yet have
a connection-upsert operation:

```ts
export interface CredentialStore {
  getMetadata(...): Promise<ConnectionMetadata | undefined>;
  listBindingMetadata?(...): Promise<readonly ConnectionBindingMetadata[]>;
  readSecret(...): Promise<EncryptedCredentialRecord | undefined>;
  compareAndSwapSecret(...): Promise<'ok' | 'conflict'>;
  advanceCredentialGenerationFence?(...): Promise<'ok' | 'conflict'>;
  setStatus(...): Promise<void>;
  purge(...): Promise<void>;
  acquireRefreshLease?(...): Promise<'acquired' | 'held'>;
  releaseRefreshLease?(...): Promise<void>;
  rewrapSecret?(...): Promise<'ok' | 'not_found'>;
}
```

P6 must add the connection-upsert operation to this port or to a narrowly
derived broker-custody port used by `PostgresCredentialStore`; it must not
leave an `upsertConnection` method reachable only by a concrete-class cast.

### 4.2 Current transaction helper

`packages/storage-postgres/src/database.ts` currently exports:

```ts
export async function inTenantTransaction<T>(
  pool: PgPool,
  tenantRef: string,
  work: (client: PgClient) => Promise<T>,
): Promise<T>
```

It checks out one client, executes `BEGIN`, sets
`app.tenant_id` with `set_config(..., true)`, commits/rolls back, and releases
the client. All current broker store methods already use it, as do the shared
OAuth stores. P6 must extend this helper without bypassing it or creating a
second transaction convention.

`fromJson<T>(value)` currently contains a type assertion. That pre-existing
root helper is outside the new-test zero-assertion requirement, but new P6
tests and P6-added test helpers must not repeat that pattern.

### 4.3 Current migration overlap

The live migration ownership is not P6-complete:

- `001_roles_and_extensions.sql` creates `app_runtime` and `token_broker` and
  defines `enable_tenant_rls(regclass)`.
- `005_broker_custody.sql` creates `connections`, `credential_payloads`, and
  `connector_generation_fences`; creates and grants the KEK-reference probe;
  enables RLS on those tables; grants broad `connections` and custody access to
  `token_broker`; and revokes custody access from `app_runtime`.
- `007_w04_effects_and_approvals.sql` creates shared `oauth_consents` and the
  broker-only `credential_refresh_lease`, enables RLS, and grants lease CRUD
  to `token_broker`.
- `008_broker_runtime_grants.sql` grants `token_broker` access to shared
  `runs`, `oauth_consents`, and `audit_log`.

After P6, `005` keeps only shared `connections`; `007` keeps shared OAuth and W04
metadata; and `008` contains no `GRANT ... TO token_broker`. Broker grants
for shared and custody tables move together to the app migration so the role
boundary is auditable in one place.

### 4.4 Current broker startup

`apps/token-broker/src/start.ts`:

1. parses broker database URL, tokens, KMS/provider configuration, and port;
2. constructs `pg.Pool`;
3. executes an inline `has_table_privilege(...)` probe;
4. constructs `PostgresRunStore`, `PostgresAuditLogSink`,
   `PostgresCredentialStore`, the KMS provider, and the runtime; and
5. calls `startTokenBroker(...)`, which constructs the Express app before
   listening.

The inline probe checks required positive privileges and role safety, but it
does not verify:

- forbidden custody privileges held by `app_runtime`, `platform_backend`, or
  `execution_worker`;
- forced RLS on every custody/metadata table; or
- a dedicated verifier before any later broker composition work.

`startTokenBroker(...)` currently listens only after `createTokenBrokerApp(...)`
returns. P6 must preserve that ordering and make the explicit database
verifier the first database-dependent startup step.

### 4.5 Current Backstage startup

`plugins/platform-backend/src/plugin.ts` constructs its `pg.Pool`, registers a
shutdown hook, constructs stores, and calls `PersistenceBootRegistry.boot()`.
It imports only the root `@ai-crew-suite/storage-postgres` entrypoint and does
not currently verify forbidden custody privileges for its effective database
role.

P6 adds that verification immediately after pool creation and before
`PersistenceBootRegistry.boot()`, provider selection, or router registration.
In external-broker mode, missing custody tables are permitted; forbidden grants
are not. The verifier must determine the effective current role rather than
trust a configured role name.

### 4.6 Existing architecture gates

`eslint.config.mjs` already defines:

- a `broker-storage-subpath-allowlist` style restriction;
- `storageBrokerRestriction`; and
- negative consumers for Backstage and execution worker.

The P0/P3 compatibility exception text includes
`storageBrokerPrivateRestriction` even though the live broker store imports its
custody contracts from `@ai-crew-suite/token-broker-runtime`. P6 must remove
that stale storage exception rather than preserve a P6-labeled compatibility
hole.

`.dependency-cruiser.cjs` already has `broker-storage-subpath-allowlist`.
`tests/architecture/token-broker/forbidden-imports/` already contains negative
fixtures for Backstage, worker, capability adapter, and token-broker client.
`scripts/check-token-broker-package-boundaries.mjs` enforces exact exports and
manifest DAGs but does not currently scan production source for direct broker
subpath use outside the broker app.

## 5. Target persistence API

### 5.1 Bounded tenant transaction options

Extend `packages/storage-postgres/src/database.ts` with an exported option
type similar to:

```ts
export interface TenantTransactionOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
}

export async function inTenantTransaction<T>(
  pool: PgPool,
  tenantRef: string,
  work: (client: PgClient) => Promise<T>,
  options?: TenantTransactionOptions,
): Promise<T>
```

The option is added after `work` to preserve every current call site. When a
timeout option is present, the helper must execute before custody SQL:

```sql
SELECT set_config('lock_timeout', $1, true)
SELECT set_config('statement_timeout', $1, true)
```

with canonical millisecond strings such as `2000ms` and `5000ms`. It must
reject invalid, non-integer, zero, negative, or unsafe values before issuing
SQL. It must not use a session-wide `SET`, and the transaction must be
committed or rolled back before the client is released.

All current callers omit options and retain existing behavior. Broker custody
calls pass a validated immutable option object. Shared
`PostgresOAuthConsentFlowStore` calls use the P6 option as it is composed by
the broker or Backstage; the storage package must not read `process.env`.

### 5.2 Timeout startup configuration

Add a broker-local parser in `apps/token-broker/src/database-startup-config.ts`
that returns:

```ts
export interface TokenBrokerDatabaseStartupConfig {
  readonly lockTimeoutMs: number;
  readonly statementTimeoutMs: number;
}

export function parseTokenBrokerDatabaseStartupConfig(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<TokenBrokerDatabaseStartupConfig>;
```

Defaults and bounds:

```text
TOKEN_BROKER_DB_LOCK_TIMEOUT_MS       default 2000
TOKEN_BROKER_DB_STATEMENT_TIMEOUT_MS  default 5000
```

Reject missing-variable fallbacks only by using the documented defaults;
reject malformed, fractional, non-positive, or unreasonably oversized values.
The resulting object is frozen before it is passed to
`PostgresCredentialStore` and any broker-composed consent store.

### 5.3 Connection upsert contract

Add a typed input and result to
`packages/token-broker-runtime/src/contracts/storage.ts`, then export it
through the existing runtime root:

```ts
export interface UpsertConnectionInput {
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly providerAccountId?: string;
  readonly status: ConnectionStatus;
  readonly grantedPermissions: readonly string[];
  readonly expectedGeneration?: number;
}

export interface UpsertConnectionResult {
  readonly connectionId: string;
  readonly generation: number;
}

upsertConnection(
  input: UpsertConnectionInput,
): Promise<UpsertConnectionResult>;
```

If P6 review chooses to keep this operation off the base
`CredentialStore` used by in-memory providers, introduce a derived
`BrokerConnectionStore extends CredentialStore` with the exact method and
compose that derived port instead. Do not weaken the contract to
`Record<string, unknown>` or use a concrete-class assertion.

`PostgresCredentialStore.upsertConnection(...)` must:

1. trim and validate the provider instance and user account ID;
2. require an exact, trimmed, non-empty account ID for user principals;
3. normalize every service-account ID to `NULL`;
4. use the complete tenant/principal/provider-instance/provider-account identity
   in one `INSERT ... ON CONFLICT`;
5. reconnect in place rather than allocating a second connection;
6. update non-secret metadata only;
7. increment generation exactly once for a successful reconnect; and
8. use `inTenantTransaction(...)` so RLS and timeout settings apply.

Concurrent upserts of the same identity may serialize, but they must return
one stable connection and strictly monotonic generations. A stale explicit
expected generation must produce conflict, never decrement or skip a
generation.

### 5.4 Startup privilege verifier signatures

Add the broker verifier in
`apps/token-broker/src/database-privileges.ts`:

```ts
export async function verifyTokenBrokerDatabasePrivileges(
  pool: PgPool,
): Promise<void>
```

Add the Backstage verifier in
`plugins/platform-backend/src/database-privileges.ts`:

```ts
export async function verifyPlatformBackendDatabasePrivileges(
  pool: PgPool,
): Promise<void>
```

Both functions return no success-shaped fallback and throw a stable,
secret-free error. They must not log the connection string, database error
text, role password, or a table row. The broker verifier is called before KMS
health probing and before `startTokenBroker(...)`; the Backstage verifier is
called before `PersistenceBootRegistry.boot()`.

## 6. DDL target

### 6.1 Storage-owned `connections`

Rewrite only the `connections` portion of
`packages/storage-postgres/migrations/005_broker_custody.sql`.

The final table must retain:

- explicit non-empty tenant, connection, principal, and provider-instance IDs;
- `principal_kind` as `user | service`;
- a status check for the current `ConnectionStatus` union;
- JSONB `granted_permissions`;
- non-negative `BIGINT generation`;
- timestamps; and
- the composite primary key.

Upgrade it in-place:

1. preflight and reject rather than silently merge duplicate complete
   identities;
2. preflight and reject invalid user rows where account ID is null, blank,
   leading/trailing whitespace, or inconsistent with trimmed identity;
3. convert absent/blank service account IDs to `NULL`;
4. make `provider_account_id` nullable in the column definition;
5. add an idempotent check:
   - user: account ID is non-null, equals `btrim(...)`, and is non-empty;
   - service: account ID is `NULL`;
6. replace the old unique constraint with an identity constraint/index that
   treats `NULL` service IDs as equal (`NULLS NOT DISTINCT` where supported);
7. preserve the tenant/principal/status index; and
8. call `enable_tenant_rls('public.connections'::regclass)`.

The migration must fail closed on legacy rows that cannot be classified
without guessing. It must not trim a valid-but-untrimmed user account and then
silently bind it to a different provider account.

### 6.2 Storage-owned `oauth_consents`

Keep the table in
`packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql` and
replace plaintext `callback_nonce` semantics with:

- `state_hash CHAR(64)` or an equivalent fixed-length text plus a lowercase
  hexadecimal check;
- a unique `(tenant_id, state_hash)` identity;
- the tenant/principal/state-hash index;
- the P0 claim states `pending`, `exchanging`, `completed`, and `failed`;
- bounded `claim_lease_expires_at_utc`;
- `completed_at_utc`;
- `resulting_connection_id`;
- `failure_code`; and
- existing tenant-safe requested-scope/provider-account fields.

For new rows, `PostgresOAuthConsentFlowStore.create(...)` accepts only a
validated digest; raw state never reaches a row or SQL parameter. For an
existing `callback_nonce` column, the upgrade must deterministically compute
the lowercase SHA-256 digest, resolve collisions as a migration failure, and
drop the plaintext column. It must not retain raw state in any compatibility
view or JSON field.

P0 claim behavior remains:

```sql
pending -> exchanging -> completed
                       -> failed
```

Expiration is a failure reason, not a state. P6 supplies the durable shape and
atomic tenant-scoped store methods; P7 owns the HTTP claim route.

### 6.3 Broker-owned custody migration

Create `apps/token-broker/migrations/001_broker_custody.sql`.

The migration must be self-contained after the storage migration set and must:

1. create `credential_payloads` if absent;
2. create `connector_generation_fences` if absent;
3. create `credential_refresh_lease` if absent;
4. add missing P4 envelope columns for an old `credential_payloads` table;
5. fail before applying constraints if any populated row has absent or invalid
   metadata rather than coercing an unknown version;
6. replace the old KEK algorithm check with the P4 closed algorithm set;
7. recreate the indexes currently in `005`;
8. move `probe_token_broker_kek_references(INTEGER)` and its
   `token_broker_kek_probe` ownership into this migration;
9. call `enable_tenant_rls(...)` for all three custody tables;
10. grant custody CRUD only to `token_broker`;
11. grant the minimal broker metadata grants on `connections`, `runs`,
    `oauth_consents`, and `audit_log`;
12. revoke custody privileges from `PUBLIC`, `app_runtime`,
    `platform_backend`, and `execution_worker`, conditionally when those named
    roles exist;
13. use conditional DO blocks for constraints, columns, role existence, and
    revokes that are not natively idempotent; and
14. contain no broad grant of `ALL` to a runtime role.

All `CREATE TABLE IF NOT EXISTS` definitions must already describe the final
schema. The following `ALTER`/constraint blocks are upgrade safety for a
database previously created by the old `005` and `007`.

### 6.4 Storage migration removals

The implementation must remove from shared migrations:

- all custody table definitions except `connections`;
- custody-specific constraints and indexes;
- `token_broker_kek_probe` and
  `probe_token_broker_kek_references(INTEGER)`;
- all RLS calls for the three custody tables;
- all grants to `token_broker`; and
- custody-specific revokes that belong to the broker migration.

Specifically:

- `packages/storage-postgres/migrations/005_broker_custody.sql` keeps
  `connections`, its constraints/index, RLS, and public/application hygiene;
- `packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql`
  removes `credential_refresh_lease`;
- `packages/storage-postgres/migrations/008_broker_runtime_grants.sql` is
  deleted if no shared content remains; and
- `packages/storage-postgres/migrations/001_roles_and_extensions.sql` keeps
  shared role/bootstrap support and `enable_tenant_rls`, but no grant matrix.

## 7. Role verification and startup ordering

### 7.1 Broker verification

`verifyTokenBrokerDatabasePrivileges(pool)` must query and validate:

1. `current_user = 'token_broker'`;
2. the role is not superuser, bypass-RLS, createdb, createrole, or
   replication;
3. the role does not inherit a role that grants broader custody access;
4. all five required relations exist for local custody mode;
5. `token_broker` has custody CRUD on all three custody tables;
6. `token_broker` has its exact minimal shared-table grants;
7. `connections` does not receive an unnecessary broad delete privilege;
8. all five relations have RLS enabled and forced;
9. `app_runtime`, `platform_backend`, and `execution_worker` have none of
   `SELECT`, `INSERT`, `UPDATE`, or `DELETE` on each custody table when the
   role exists; and
10. no role with a direct grant can acquire a forbidden privilege through role
    membership.

The SQL must use `to_regclass(...)`/`to_regrole(...)` before asking
`has_table_privilege(...)` about absent optional roles. Do not query a secret
column or return database metadata in the thrown error.

The order in `apps/token-broker/src/start.ts` must be:

1. validate all environment and provider/KMS configuration;
2. construct the owner-configured runtime pool;
3. `await verifyTokenBrokerDatabasePrivileges(pool)`;
4. construct audit/run stores;
5. run KEK health probing;
6. construct `PostgresCredentialStore` with timeout options;
7. compose runtime; and
8. call `startTokenBroker(...)`.

Any verifier failure closes the pool and prevents `startTokenBroker(...)` and
`listen(...)` from being called.

### 7.2 Backstage verification

`verifyPlatformBackendDatabasePrivileges(pool)` must:

1. verify the effective role is neither superuser nor `BYPASSRLS`;
2. if each custody table exists, verify the effective role has none of the
   four DML privileges;
3. verify those relations are not reachable with custody DML through
   membership; and
4. pass in external-broker mode where all three custody tables are absent.

Call it immediately after `new pg.Pool(...)` and before the first application
store or `PersistenceBootRegistry` operation. A later readiness probe may
re-run the database boot check, but startup verification remains mandatory and
fail-closed.

## 8. Row-level security and tenant operations

Every P6 storage method touching one of the five tenant-scoped tables must use
`inTenantTransaction(tenantRef, ...)`. This includes:

- `PostgresCredentialStore` binding metadata, upsert, read, CAS, rewrap,
  generation fence, lease, status, and purge;
- `PostgresOAuthConsentFlowStore` create/get/claim/complete/failure operations;
- all new connection metadata operations; and
- direct SQL in tests only through an explicit transaction helper that sets
  `app.tenant_id`.

No method may rely on a caller-supplied tenant as a substitute for the local
RLS setting. The explicit `WHERE tenant_id = $1` remains in SQL as defense in
depth.

The following must hold with `token_broker`, `app_runtime`, and any explicit
runtime roles:

- omitted tenant context returns zero rows;
- a Tenant A context cannot read, count, update, delete, or claim Tenant B rows;
- a cross-tenant primary key or foreign key cannot be used to infer existence;
- a denied `SELECT` returns zero rows, not a privilege or identity error; and
- `FORCE ROW LEVEL SECURITY` applies even to table owners when the policy is
  expected to be active.

The migration owner may seed data without a tenant transaction, but runtime
integration tests must not use owner-role visibility to validate runtime
behavior.

## 9. File-by-file implementation specification

### `packages/storage-postgres/migrations/001_roles_and_extensions.sql`

- Preserve `pgcrypto`, `vector`, shared role bootstrap, and
  `enable_tenant_rls(regclass)`.
- Keep roles `NOINHERIT NOBYPASSRLS`.
- Remove no existing shared non-custody behavior unless a grant is being moved
  to the broker migration.
- Ensure `enable_tenant_rls` remains `ENABLE` + `FORCE` and recreates the
  tenant policy idempotently.

### `packages/storage-postgres/migrations/005_broker_custody.sql`

- Reduce the filename's responsibility to shared `connections`.
- Keep and strengthen the connection identity constraints and index.
- Preserve tenant RLS.
- Remove custody table definitions, KEK probe, custody grants, and
  custody-role revokes.
- Retain or move only the generic `app_runtime` public/schema hygiene needed
  by shared storage.

### `packages/storage-postgres/migrations/007_w04_effects_and_approvals.sql`

- Keep capability, approval, and OAuth shared metadata.
- Remove `credential_refresh_lease` completely.
- Replace `oauth_consents.callback_nonce` with the state-hash and claim shape.
- Add deterministic, idempotent upgrade blocks for legacy consent rows.
- Keep OAuth RLS and its `app_runtime` grants only.

### `packages/storage-postgres/migrations/008_broker_runtime_grants.sql`

- Delete this file if every remaining statement grants `token_broker`.
- Do not leave an empty token-broker grant compatibility migration.

### `apps/token-broker/migrations/001_broker_custody.sql`

- Own all custody DDL and every P6 grant/revoke for `token_broker`.
- Own the KEK-reference probe and its dedicated `BYPASSRLS` role. The probe role
  may read only `kek_id` and `kek_version` and must be `NOLOGIN`.
- Be replay-safe twice on the same database.
- Be safe against a database where the old `005` and `007` already ran.
- Apply after the storage migration set, never as a substitute for it.

### `packages/storage-postgres/src/database.ts`

- Add `TenantTransactionOptions`.
- Apply validated transaction-local timeout settings only when provided.
- Export the option type from `src/index.ts`.
- Preserve rollback error aggregation and client release.
- Keep all SQL parameterized and avoid a dynamic table or SET expression.

### `packages/storage-postgres/src/broker.ts`

- Keep `PostgresCredentialStore` in this file and do not re-export it from the
  root entrypoint.
- Add an immutable constructor option for transaction timeout settings without
  reading environment variables.
- Add `upsertConnection(...)`.
- Route every method through `inTenantTransaction` with broker timeout
  options, including lease and fence CAS operations.
- Enforce the exact `newGeneration === expectedGeneration + 1` invariant before
  SQL.
- Keep payload and connection generation advancement in one transaction.
- Preserve `rewrapSecret` as metadata-only rewrap; it must not update ciphertext,
  nonce, authentication tag, generation, or payload AAD.
- Preserve secret-free diagnostics under `REQ-008`/`REQ-012`.

### `packages/storage-postgres/src/w04.ts`

- Replace plaintext callback-state fields with `stateHash`.
- Update `OAuthConsentFlow`, `OAuthConsentFlowStore`, and
  `PostgresOAuthConsentFlowStore` without accepting a raw-state alias.
- Add typed atomic methods for claim/finalization as required by the P0 state
  machine, or minimally expose an exact equivalent used only inside an
  `inTenantTransaction` callback.
- Parse JSON rows with explicit validators; P6-added code must not introduce
  assertions.
- Continue exporting the shared OAuth store only from the root entrypoint.

### `packages/storage-postgres/src/index.ts`

- Re-export timeout option types and shared storage additions.
- Do not export `PostgresCredentialStore` or `broker.ts`.
- Do not export broker migration helpers or migration paths.

### `packages/token-broker-runtime/src/contracts/storage.ts`

- Add the typed upsert contract and update in-memory/fake contract
  implementations needed by existing tests.
- Keep `CustodyMode` canonical in `workflow-core`; no alternate string union is
  allowed.
- Do not add PostgreSQL or `pg` types.

### `apps/token-broker/src/database-startup-config.ts` (new)

- Parse and freeze the two transaction timeout values.
- Reject invalid values before pool or KMS I/O.
- Return exact positive integer milliseconds.
- Export JSDoc for the new exported interface and function.

### `apps/token-broker/src/database-privileges.ts` (new)

- Implement `verifyTokenBrokerDatabasePrivileges(pool)`.
- Keep SQL and role lists module-private except for the exported verifier.
- Validate positive and negative grants and RLS flags in one startup query or
  a small fixed query sequence.
- Throw a stable error such as
  `TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID`; do not reveal individual role
  privilege rows in the message.

### `apps/token-broker/src/start.ts`

- Replace the inline privilege query with the verifier.
- Parse database timeout settings before creating the pool.
- Pass timeout options to `PostgresCredentialStore` and the broker-composed
  OAuth store.
- Keep the verifier before KEK health, runtime composition, and listener start.
- Close the pool on every startup failure.
- Keep the only production import of
  `@ai-crew-suite/storage-postgres/broker`.

### `apps/token-broker/src/main.ts`

- Do not instantiate the broker store from a caller outside the broker app.
- Preserve concrete/default broker composition, but accept the expanded
  `CredentialStore` port without casts.
- Do not start a listener before callers complete privilege verification.

### `apps/token-broker/src/index.ts`

- Continue exposing only the broker application root intended for composition.
- Do not export migration paths, the privilege SQL, or `PostgresCredentialStore`.

### `plugins/platform-backend/src/database-privileges.ts` (new)

- Implement `verifyPlatformBackendDatabasePrivileges(pool)`.
- Use the root storage `PgPool` type only.
- Treat an absent custody table as valid for external-broker mode, but any
  effective forbidden grant as invalid.
- Do not import or reference the broker subpath.

### `plugins/platform-backend/src/plugin.ts`

- Call the platform verifier immediately after constructing the pool.
- Keep the shutdown hook registered.
- If verification fails, do not call `PersistenceBootRegistry.boot()`, create
  the Temporal gateway, parse a broker bundle into live clients, or register
  routers.

### `plugins/platform-backend/src/__tests__/startup.test.ts`

- Add positive and negative startup privilege fixtures.
- Verify the verifier executes before store boot and external connection
  creation.
- Verify a custody-granted Backstage role prevents plugin initialization.
- Use no explicit `any` and no `as` assertions.

### `packages/storage-postgres/package.json`

- Preserve the exact closed root and `./broker` exports.
- Do not add a `./migrations` export.
- Do not add a dependency on `pg` merely to run tests; tests continue to use the
  root `pg` workspace graph.
- Retain the existing build/typecheck/lint/unit scripts unless a project-wide
  command change is independently required.

### `apps/token-broker/package.json`

- Keep `@ai-crew-suite/storage-postgres` as a workspace dependency and the
  `./broker` import as a source-level subpath of that dependency.
- Do not publish `migrations/` as a JavaScript package subpath.
- Add a script only if deployment packaging proves the SQL directory would
  otherwise be omitted; do not add an unnecessary runtime migration command.

### `plugins/platform-backend/package.json`

- Preserve the root-only storage dependency.
- Do not add `pg` privilege helpers as a new internal package dependency;
  `pg` and `@types/pg` are already present.

### `package.json`, `tsconfig.json`

- No package-manifest or project-reference change is expected because all new
  files live under existing workspaces/references.
- If a broker migration validation script is added, place it in an existing
  workspace script rather than creating a new workspace.
- Root `depcruise` remains the authoritative aggregate architecture command.

## 10. Architecture enforcement

### 10.1 `eslint.config.mjs`

1. Keep one canonical `storageBrokerRestriction` object for the exact
   `@ai-crew-suite/storage-postgres/broker` subpath.
2. Make the allowed production consumer set only:
   - `apps/token-broker/src/**/*.{ts,tsx}`; and
   - the single positive architecture fixture for the broker app.
3. Remove `storageBrokerPrivateRestriction` and its stale message about a P6
   legacy file, because the live broker implementation already imports custody
   contracts from `token-broker-runtime`.
4. Apply the restriction to:
   - `plugins/platform-backend`;
   - `apps/execution-worker`;
   - `packages/capability-adapter`;
   - `packages/token-broker-client`; and
   - all other workspace packages/apps/plugins by default.
5. Preserve a separate deep-path restriction for
   `packages/storage-postgres/src/broker.ts`.
6. Rename/extend the current P5-only test type-safety override to a phase-neutral
   or additive P6 override covering:
   - new storage broker/CAS tests;
   - token-broker startup/privilege/timeout tests;
   - platform-backend startup privilege tests; and
   - architecture boundary test additions.
7. The override must set `@typescript-eslint/no-explicit-any: error` and
   reject both `TSAsExpression` and `TSTypeAssertion`.

Do not globally suppress the positive/negative boundary fixtures. A negative
fixture must be a named expected failure.

### 10.2 `.dependency-cruiser.cjs`

Tighten `broker-storage-subpath-allowlist` so:

- `apps/token-broker/src` may resolve the broker subpath;
- the broker package's own unit test of `broker.ts` may import its local
  implementation;
- only the exact positive broker-app architecture fixture is excepted; and
- every other package, plugin, app, and fixture is forbidden.

Add an explicit rule if needed for
`packages/storage-postgres/src/broker.ts` deep imports that distinguishes local
implementation access from package consumers. Keep rule names stable where
`expected-failures.json` already references them.

### 10.3 `scripts/check-token-broker-package-boundaries.mjs`

Extend the script to:

- preserve exact closed exports for storage root and `./broker`;
- scan production `packages/*/src`, `plugins/*/src`, and `apps/*/src`;
- reject the literal broker subpath outside `apps/token-broker/src`;
- reject direct `packages/storage-postgres/src/broker.ts` source imports outside
  the storage package's own test;
- exclude intentional `tests/architecture/token-broker/forbidden-*` fixtures
  from this production-source scan; and
- report a deterministic `TOKEN_BROKER_PACKAGE_BOUNDARY:` error with the
  relative path.

The script remains package-DAG focused; ESLint and dependency-cruiser still own
syntax-resolution diagnostics for the negative fixtures.

### 10.4 `tests/architecture/token-broker/`

Keep the existing four exact production-edge negative fixtures:

- `forbidden-imports/platform-backend-imports-storage-broker.ts`;
- `forbidden-imports/execution-worker-imports-storage-broker.ts`;
- `forbidden-imports/capability-adapter-imports-storage-broker.ts`; and
- `forbidden-imports/token-broker-client-imports-storage-broker.ts`.

Keep:

- `valid/token-broker-app-imports-storage-broker.ts`.

Add direct-source negative fixtures if deep imports are not already proven:

- `forbidden-deep-paths/platform-backend-imports-storage-source.ts`;
- `forbidden-deep-paths/execution-worker-imports-storage-source.ts`;
- `forbidden-deep-paths/capability-imports-storage-source.ts`; and
- `forbidden-deep-paths/token-client-imports-storage-source.ts`.

Update `expected-failures.json` with exact ESLint and dependency-cruiser rule
IDs for every new fixture. Update `README.md` to state that the broker storage
subpath is app-only and that the storage compatibility exception was removed.
Do not skip, xfail, or broadly ignore a negative fixture.

## 11. Unit tests

### 11.1 Storage unit tests

Add or extend sibling `__tests__` files under
`packages/storage-postgres/src/__tests__/`:

1. `inTenantTransaction` default behavior remains backward-compatible.
2. transaction-local timeout values are set before the caller's first custody
   query;
3. invalid timeout values fail before SQL;
4. connection upsert SQL uses the complete identity and one
   `INSERT ... ON CONFLICT`;
5. user account IDs that are blank, whitespace-only, null, or untrimmed are
   rejected before SQL;
6. service account IDs normalize to `NULL`;
7. account mismatch produces a different identity and cannot reuse a row;
8. `newGeneration` not exactly `expectedGeneration + 1` fails before SQL;
9. stale credential CAS returns `conflict` and does not update generation;
10. generation-fence replay/lower/equal/higher cases are typed and exact;
11. refresh lease holder/replay/expired/stale-generation cases are exact;
12. every custody operation issues tenant `set_config` before table SQL;
13. malformed and unknown envelope versions are rejected before KMS/provider
    calls;
14. valid rewrap changes only KEK wrapping metadata; and
15. a failed read and failed write clear every plaintext DEK in `finally`.

Where a typed fake PostgreSQL client is used, define `PgClient` and `PgPool`
implementations with explicit generic method signatures. Do not use `as any`,
`as unknown as`, or any other `TSAsExpression`/`TSTypeAssertion`.

### 11.2 OAuth consent unit tests

Extend the W04/store tests to prove:

- state must be hashed before `create(...)` receives it;
- a raw state cannot be stored under a compatibility property;
- only lowercase 64-character hashes are accepted;
- lookups and claims use `(tenant_id, principal_id, state_hash)`;
- a cross-tenant hash is invisible;
- one concurrent pending claim wins;
- a replayed claim returns conflict/in-progress without upstream work;
- expiration becomes `failed` with a bounded reason; and
- completion/failure purges verifier custody at the designated P0/P7 seam.

No unit test may expose the raw state in an assertion failure message. Use a
test digest and a canary detector when necessary.

### 11.3 Migration contract unit tests

Update `packages/storage-postgres/src/tests/__tests__/storage-postgres.test.ts`
to read the shared and app migration directories separately and assert:

- shared SQL creates `connections` and `oauth_consents`;
- shared SQL contains no custody table DDL;
- broker SQL contains all three custody tables;
- broker SQL, not shared SQL, owns all `GRANT ... TO token_broker`;
- each of the five tables has a forced-RLS helper call in exactly one owner
  migration set;
- old `callback_nonce` does not remain in the final schema;
- the provider-account check is represented; and
- every new migration is replay-safe syntactically.

The test must not combine both directories and accidentally prove ownership.

### 11.4 Broker startup unit tests

Extend `apps/token-broker/src/__tests__/start.test.ts` and add focused verifier
tests:

- valid `token_broker` grants start;
- missing custody CRUD fails and never calls `startTokenBroker`;
- a superuser or `BYPASSRLS` role fails;
- a broker role lacking non-secret connection access fails;
- any custody privilege on `app_runtime`,
  `platform_backend`, or `execution_worker` fails;
- absent non-canonical optional roles do not make the query fail;
- missing/invalid timeout values fail before database I/O;
- defaults are `2000ms` and `5000ms`;
- the exact timeout config reaches `PostgresCredentialStore`;
- verification occurs before KMS health probing;
- a verifier error does not echo connection-string or database-error details;
  and
- the pool closes before rejection.

The mocks must implement typed query result shapes. Avoid casting a mock query
call to the expected interface.

### 11.5 Platform startup unit tests

Add to `plugins/platform-backend/src/__tests__/startup.test.ts`:

- a role with no custody privileges passes;
- each forbidden privilege `SELECT`, `INSERT`, `UPDATE`, and `DELETE` fails;
- forbidden privileges on each of the three custody tables fail;
- external-broker mode with absent tables passes;
- an external-broker mode with forbidden grants still fails;
- a superuser/`BYPASSRLS` current role fails; and
- the verifier runs before `PersistenceBootRegistry.boot()` and router
  registration.

## 12. PostgreSQL integration tests

Integration tests use actual non-owner roles and are gated by an explicit
environment flag; they must not silently pass when skipped in an intended
PostgreSQL gate.

### 12.1 Migration execution matrix

Create a broker-owned integration test under
`apps/token-broker/src/__tests__/` and retain/adjust the storage integration
suite.

Run these suites against fresh isolated databases:

1. **core-only/external-broker:** run every storage migration twice; assert
   `connections` and `oauth_consents` exist, all three custody tables are
   absent, and the app/Backstage verifier passes.
2. **custody:** run storage migrations twice, then broker migrations twice;
   assert all five tables, RLS, grants, probes, and constraints exist.
3. **legacy-005 upgrade:** seed a database by executing the pre-P6 shared
   custody DDL shape, then run the final storage and broker migration sets
   twice; assert the tables are preserved and grants/RLS reach the target
   state.
4. **invalid legacy row:** seed null/blank/untrimmed user account metadata or
   malformed envelope version and assert the migration fails without partial
   commit.
5. **custody-mode absence:** an external-broker database remains usable without
   any custody DDL and without a `token_broker` custody grant.

### 12.2 Negative role tests

Using admin, broker, app, and explicit role test connections:

- verify `token_broker` has custody CRUD;
- verify `app_runtime`, `platform_backend`, and `execution_worker`, when
  provisioned for the test, have no custody DML privilege;
- execute `SELECT`, `INSERT`, `UPDATE`, and `DELETE` as each forbidden role and
  expect PostgreSQL `42501`;
- verify role membership cannot restore a forbidden privilege;
- verify the Backstage privilege verifier rejects an injected grant;
- verify the broker verifier rejects the same injected grant; and
- revoke the injected grant during cleanup only through the admin fixture.

### 12.3 Cross-tenant RLS tests

Seed rows for Tenant A and Tenant B in all five tables, then for each table:

- query Tenant B under Tenant A context by exact Tenant B key and receive zero
  rows;
- count returns zero;
- update returns zero rows changed;
- delete returns zero rows changed;
- an omitted tenant context cannot see rows;
- foreign-key operations cannot reveal a cross-tenant connection; and
- a verifier confirms `relrowsecurity` and `relforcerowsecurity` are true.

Custody-table tests run as `token_broker`; `connections` and `oauth_consents`
tests run through both broker and app-role contexts appropriate to their
grants.

### 12.4 Atomic CAS tests

With concurrent PostgreSQL clients:

- two refresh-lease acquisitions for one tenant/connection/generation produce
  exactly one active winner;
- a live different holder cannot overwrite the lease;
- an expired lease can be acquired by exactly one successor;
- a stale lower generation cannot reacquire a lease;
- two equal-higher generation-fence advances are idempotent and two different
  advances never decrease the fence;
- two credential CAS writes from generation N produce one `ok` and one
  `conflict`, with one N+1 transition;
- a skipped or replayed generation returns conflict without a row change; and
- concurrent reconnect upserts produce one connection row and one monotonic
  generation step per successful call.

### 12.5 Timeout and lock tests

Hold a conflicting row lock in one transaction. In a second broker custody
transaction:

- the configured `lock_timeout` yields the PostgreSQL lock-timeout error well
  below the unbounded pool stall;
- the client is rolled back/released;
- a subsequent query succeeds on the same pool; and
- `statement_timeout` and `lock_timeout` reset after commit rather than leaking
  into session state.

Use a bounded test timeout itself; a hang is a test failure.

## 13. Zero-`any` and zero-assertion test policy

Every file added or modified by P6 for the behavior above must:

- use explicit domain interfaces and discriminated unions;
- use type guards for unknown JSON/row data;
- use `satisfies` for object validation only where it does not erase types;
- implement typed `PgPool`/`PgClient` fakes rather than cast an object;
- avoid `any`, `as`, `as unknown as`, and angle-bracket assertions; and
- use parser/refinement functions instead of `JSON.parse(...) as T`.

Existing unrelated files with pre-P6 assertions are not to be rewritten.
If an existing P6 test file is modified, the lines touched by the P6 test must
meet this standard; the P6 implementation should prefer replacing whole local
fixtures with typed helpers so the file itself passes the scoped ESLint rule.

## 14. Step-by-step execution order

1. **Add P6 contracts and typed test fixtures.**
   - Add storage transaction options and the connection-upsert port.
   - Update runtime in-memory/fake implementations.
   - Add the P6 zero-assertion ESLint override.
2. **Split migration ownership.**
   - Rewrite shared `005` and `007`.
   - Remove/empty `008` after every token-broker grant is moved.
   - Add broker `001_broker_custody.sql`.
3. **Implement connection and consent schema upgrades.**
   - Add provider-account constraints and safe legacy-row checks.
   - Add OAuth state-hash/claim-state DDL and store changes.
4. **Implement broker store behavior.**
   - Add timeout-aware transaction composition.
   - Add connection upsert.
   - Update CAS, lease, fence, rewrap, and purge paths to the options.
5. **Implement privilege verifiers.**
   - Add broker verifier and wire it first in `start.ts`.
   - Add Backstage verifier and wire it immediately after pool creation.
6. **Add migration and storage unit tests.**
   - Prove separate migration ownership, CAS, constraints, hashes, RLS, and
     envelope failure behavior.
7. **Add PostgreSQL integration suites.**
   - Add fresh-core, fresh-custody, legacy-upgrade, role, RLS, CAS, and lock
     contention cases.
8. **Tighten architecture boundaries.**
   - Update ESLint/dependency-cruiser and remove stale storage exceptions.
   - Extend the manifest/source checker.
   - Update fixtures and expected failures.
9. **Run focused package checks, then the aggregate gates.**
   - Fix only failures caused by P6 or coupled to its changes.
10. **Run search/removal checks and final diff validation.**
   - No TypeScript source from the planning step is part of this plan file
     change; implementation begins in a later authorized change.

## 15. Search-and-removal checks

Run these after implementation. Expected output is described beside each
command.

```sh
rg -n "@ai-crew-suite/storage-postgres/broker" \
  apps plugins packages --glob '*.{ts,tsx}'
```

Expected production matches: `apps/token-broker/src/main.ts` and
`apps/token-broker/src/start.ts` only. `tests/architecture/token-broker/`
intentional fixtures are checked separately.

```sh
rg -n "packages/storage-postgres/src/broker|storage-postgres/src/broker" \
  apps plugins packages --glob '*.{ts,tsx}'
```

Expected production matches: none.

```sh
rg -n "CREATE TABLE IF NOT EXISTS public\\.(credential_payloads|connector_generation_fences|credential_refresh_lease)" \
  packages/storage-postgres/migrations
```

Expected matches: none.

```sh
rg -n "GRANT .*TO token_broker|TO token_broker" \
  packages/storage-postgres/migrations
```

Expected matches: none.

```sh
rg -n "CREATE TABLE IF NOT EXISTS public\\.(connections|oauth_consents)" \
  apps/token-broker/migrations
```

Expected matches: none.

```sh
rg -n "callback_nonce|envelopeVersion.*0|['\"]ephemeral['\"]" \
  packages/storage-postgres apps/token-broker --glob '*.{ts,sql}'
```

Expected matches: no plaintext OAuth-state field and no legacy custody mode.
An unrelated historical migration reference, if preserved only in an upgrade
DO block, must be called out and removed before the next migration squash.

```sh
rg -n "credential_payloads|connector_generation_fences|credential_refresh_lease" \
  plugins/platform-backend/src apps/execution-worker/src \
  packages/capability-adapter/src packages/token-broker-client/src
```

Expected matches: only explicitly negative words in privilege validation/tests,
never a SQL table read/write or broker import.

```sh
rg -n "storageBrokerPrivateRestriction|P6 legacy file" eslint.config.mjs
```

Expected matches: none.

For the scoped P6 tests, use the ESLint no-assertion rule rather than a broad
text search for the SQL keyword `AS`.

## 16. Exit verification commands

Run the focused workspace gates first:

```sh
yarn workspace @ai-crew-suite/storage-postgres typecheck
yarn workspace @ai-crew-suite/storage-postgres test:unit
yarn workspace @ai-crew-suite/token-broker typecheck
yarn workspace @ai-crew-suite/token-broker test:unit
yarn workspace @ai-crew-suite/plugin-platform-backend typecheck
yarn workspace @ai-crew-suite/plugin-platform-backend test:unit
```

Run the PostgreSQL gate with dedicated admin/broker/application URLs:

```sh
RUN_PG_TESTS=1 \
PG_TEST_ADMIN_URL="$PG_TEST_ADMIN_URL" \
PG_TEST_APP_URL="$PG_TEST_APP_URL" \
PG_TEST_BROKER_URL="$PG_TEST_BROKER_URL" \
yarn workspace @ai-crew-suite/storage-postgres test:unit

RUN_PG_TESTS=1 \
PG_TEST_ADMIN_URL="$PG_TEST_ADMIN_URL" \
PG_TEST_APP_URL="$PG_TEST_APP_URL" \
PG_TEST_BROKER_URL="$PG_TEST_BROKER_URL" \
yarn workspace @ai-crew-suite/token-broker test:unit
```

The PostgreSQL gate is successful only when fresh core-only, fresh custody,
legacy-upgrade, role isolation, RLS, CAS, envelope, OAuth state, timeout, and
idempotent replay suites all execute. An unintended skip is a failure.

Run aggregate gates after the focused suites:

```sh
yarn typecheck --force
yarn test:unit
yarn lint --force
yarn depcruise
git --no-pager diff --check
```

The aggregate `depcruise` command includes
`scripts/check-token-broker-package-boundaries.mjs`. It is not acceptable to
run dependency-cruiser without the manifest/source checker.

## 17. Phase P6 exit criteria

P6 is complete only when:

1. the broker subpath remains closed and app-only;
2. shared and custody migrations have distinct ownership;
3. the former `005_broker_custody.sql` deployment path upgrades idempotently;
4. custody CRUD is held only by `token_broker`;
5. Backstage/worker/application roles hold zero custody DML grants;
6. broker and Backstage startup fail before listening/readiness when role
   isolation is invalid;
7. all five tables have forced tenant RLS and no runtime method bypasses
   `inTenantTransaction`;
8. cross-tenant queries and mutations reveal zero rows;
9. connection, credential, lease, and generation-fence CAS behavior is atomic;
10. OAuth rows persist only a lowercase SHA-256 state hash;
11. envelope and provider-account constraints reject invalid data without
    coercion;
12. transaction lock/statement timeouts are bounded and leak-free;
13. all P6 architecture fixtures pass as named expected successes/failures; and
14. every exact exit command in Section 16 succeeds.
