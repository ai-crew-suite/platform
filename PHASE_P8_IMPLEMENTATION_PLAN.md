# Phase P8 Implementation Plan: Break-Glass Dual Control and Lifecycle Automation

## 1. Purpose and scope

This is the standalone implementation specification for
`### Phase P8: Harden Broker Administration and Regulated Lifecycle` in
`TOKEN_BROKER_REFACTOR_PHASING_PLAN.md`.

Phase P8 implements `REQ-012`, `REQ-053`, `REQ-054`, and `REQ-434` while also
completing every P8 checklist item in the phasing plan. The authoritative P0
contracts are frozen in
`docs/implementation/TOKEN_BROKER_P0_PROTOCOL_AND_BOUNDARIES.md`.

Phase P8 must:

- apply unconditional cryptographic dual control to every
  `/internal/v1/admin/*` mutation;
- durably record pre-mutation authorization and intent evidence before custody
  changes, fail closed when primary audit intake is unavailable, and append a
  terminal outcome record;
- use versioned keyed `HMAC-SHA-256` principal attribution without raw
  `providerAccountId`, email, `principalRef`, ticket descriptions, or operator
  PII;
- implement service-credential creation and rotation;
- implement bounded, retryable principal offboarding and idle sweeping;
- implement a bounded pending-revocation retry worker;
- harden rewrap, scope, KMS-admission, admin-admission, rate-limit, seed,
  privilege, lifecycle, and concurrency behavior;
- keep Express, process configuration, PostgreSQL, and provider composition in
  their existing package boundaries; and
- add exact Vitest, PostgreSQL integration, startup, and architecture coverage.

This plan does not authorize implementation changes, dependency changes, or
documentation changes. The implementation change must create or edit only the
files identified below and must remain limited to P8.

## 2. Frozen P8 outcomes

### 2.1 Admin route table

All five routes must pass through one common admin admission, identity, approval,
audit, concurrency, and rate-limit pipeline:

| Route | Required result |
| --- | --- |
| `POST /internal/v1/admin/credentials/revoke` | `200 { status: "revoked" }` only after verified local transition; no false success on an unknown target |
| `POST /internal/v1/admin/credentials/rewrap` | Bounded, convergent `{ rewrappedCount, remainingDeprecatedReferences, hasMore, safeToDeleteAfterUtc }` result |
| `POST /internal/v1/admin/credentials/service` | `200` or `201` non-secret result containing only `connectionId`, `generation`, `status`, and operation metadata |
| `POST /internal/v1/admin/principals/:principalId/offboard` | `200` completed only when every dependency is resolved; otherwise `202 { status: "offboarding_incomplete", ..., hasMore }` |
| `POST /internal/v1/admin/credentials/sweep-idle` | `200 { sweptConnectionsCount, prunedConsentsCount, hasMore }` |

No admin response, error, diagnostic, or log may contain access tokens, refresh
tokens, DEKs, wrapped DEKs, IVs, ciphertext, provider client secrets, raw
provider account IDs, service seed plaintext, or approval signature material.

### 2.2 Shared dual-control request envelope

Every admin JSON body is parsed as a closed operation-specific shape plus the
following mandatory authorization fields:

```ts
interface BreakGlassRequestEvidence {
  readonly approverOperatorId: string;
  readonly approvalArtifact: string;
  readonly reason: string;
  readonly ticketRef: string;
}
```

`approvalArtifact` is an opaque signed-token/JWS string whose exact format is
private to the broker identity verifier. It must be bounded and must never be
logged. The initiating identity is not part of this shape:

- `operatorId` in JSON is an unknown field and must cause `400`;
- the initiating `operatorId` and `authMethod` come only from verified
  `mTLS`/signed-JWT request context;
- `approverOperatorId` is accepted only as an expected identity and must equal
  the cryptographically verified identity bound inside `approvalArtifact`;
- `approverOperatorId === operatorId` is rejected;
- the signed artifact must bind the canonical operation digest, tenant/target,
  reason, ticket, initiator, approver, issuance time, expiration, and
  anti-replay nonce; and
- the artifact must have a fresh, unexpired, unrevoked durable store row.

`reason` must be trimmed, contain no C0 control/DEL characters, and have
`1..512` Unicode code points. `ticketRef` must be trimmed, contain at most 128
Unicode code points, and match the startup-frozen ticket regular expression.

### 2.3 Audit ordering and outcomes

Each admin or lifecycle mutation must use this sequence:

1. authenticate and cryptographically verify the initiator;
2. parse and validate the closed request;
3. verify the distinct approver and fresh/unrevoked/replay-safe approval
   artifact;
4. acquire global admin and operation-specific single-flight admission;
5. build a closed, redacted `phase: "pre_mutation"` authorization/intent event;
6. `await AuditLogSink.append(...)` and require a durable receipt;
7. consume the approval artifact with an atomic store CAS, if required by the
   selected artifact policy;
8. perform only the bounded, generation-fenced custody/upstream work;
9. append a second `phase: "terminal"` outcome event through
   `AuditLogSink.append(...)`;
10. return `2xx` only after the terminal event is durable.

If step 6 fails, emit only `audit.intake_failed` and
`audit.system_degraded` to injected secondary emergency telemetry, map the
request to `503 { code: "AUDIT_INTAKE_UNAVAILABLE" }`, and perform zero custody,
upstream, approval-consumption, or `2xx` work. If step 9 fails, do not emit a
success response; the durable pre-mutation event remains the attribution and
intent record, while emergency telemetry explicitly records degraded terminal
intake.

### 2.4 Principal and operator attribution

Principal actions must continue to use the exact P0/P7 helper:

```ts
brokerPrincipalAuditEvidence(
  config: BrokerAuditHmacConfig,
  canonicalPrincipalRef: string,
): BrokerPrincipalAuditEvidence
```

The result is `HMAC-SHA-256(tenantAuditHmacKey, canonicalPrincipalRef)` and must
carry `auditHmacKeyVersion`. Add a separate broker-only operator helper with the
same versioned key policy and canonical inputs
`operator:<verified-operator-id>` and
`approver:<verified-approver-operator-id>`. Only the resulting `operatorHash`
and `approverOperatorHash` may enter audit payloads. The key remains broker-only
environment/secret-store material already parsed by
`parseTokenBrokerHttpStartupConfig(...)`; it must not enter
`app-config.yaml`.

### 2.5 Honest partial lifecycle states

- Successful upstream revocation plus successful local purge yields completed
  revocation/offboarding.
- Revoked or already-revoked upstream grant plus local purge yields completed.
- Failed, timed-out, or unsupported upstream revocation yields durable
  retry/incomplete state, never completed erasure.
- `offboard` must independently purge local custody payloads and refresh leases;
  `offboarding_incomplete` remains authoritative while any upstream or
  continuation dependency is unresolved.
- A pending worker deletes a pending row only after an upstream
  `revoked` or `already_revoked` terminal result is durably confirmed.
- Sweeping a live/idle credential must not permit subsequent use after a
  successful local transition/purge.

## 3. Live P0-P7 baseline and P8 deltas

### 3.1 Broker HTTP composition

`apps/token-broker/src/main.ts` currently exports:

- `TokenBrokerRuntimeConfig`;
- `TokenBrokerHttpRoutePolicy`;
- `TokenBrokerHttpAppOptions`;
- `TokenBrokerWorkloadAuthenticator`;
- `validateTokenBrokerRuntimeConfig(...)`;
- `createTokenBrokerHttpApp(...)`;
- deprecated `createTokenBrokerApp(...)`; and
- `startTokenBroker(...)`.

The live admin router under
`app.use('/internal/v1/admin', adminRouter)` has only:

- `POST /credentials/revoke`, which authenticates a bearer token and calls
  `runtime.engine.revokeConnection(...)`; and
- `POST /credentials/rewrap`, which authenticates a bearer token and calls the
  one-row `CredentialStore.rewrapSecret(...)`.

Neither route verifies a cryptographic operator, approver, approval state,
reason, ticket, pre-audit, concurrency, rate limits, or lifecycle outcomes.
P8 must remove the inline admin handlers and delegate to typed P8 modules.

`TokenBrokerWorkloadAuthenticator` remains a boolean Promise for workload routes.
P8 adds a distinct authenticated-operator authenticator rather than weakening
that existing type.

### 3.2 Audit and errors

`apps/token-broker/src/audit-attribution.ts` already exports:

- `BrokerAuditHmacConfig`;
- `BrokerPrincipalAuditEvidence`;
- `BrokerPrincipalAuditOptions`;
- `brokerPrincipalAuditEvidence(...)`;
- `canonicalBrokerPrincipalRef(...)`; and
- `appendBrokerPrincipalAudit(...)`.

`apps/token-broker/src/route-errors.ts` already provides closed
`TokenBrokerRouteError` mapping for KMS/queue errors and secret-free `500`
responses. P8 must add explicit, testable audit-unavailable, admin-capacity,
rate-limit, overlap, invalid approval, and lifecycle error classifications;
it must not turn any approval/audit/provider failure into the generic
`connection_unavailable` shape.

`PostgresAuditLogSink.append(...)` in
`packages/storage-postgres/src/index.ts` currently validates attribution,
redacts, inserts `audit_log`, and creates `audit_archive_outbox`; its durable
receipt is distinct from WORM acknowledgement. P8 must consume the existing
`durableRecordedAt` receipt and must not conflate it with
`wormProtectedAt`/`wormReceiptId`.

### 3.3 Runtime and provider contracts

`packages/token-broker-runtime/src/contracts/provider.ts` already exposes:

```ts
export interface ServiceCredentialRequest

resolveServiceCredential?(
  input: ServiceCredentialRequest,
  signal: AbortSignal,
): Promise<ProviderCredentialLease>
```

and:

```ts
revokeGrant(
  input: RevokeGrantRequest,
  signal: AbortSignal,
): Promise<'revoked' | 'already_revoked' | 'unsupported'>
```

`packages/token-broker-providers/src/oauth2/provider.ts` implements
`OAuth2BrokerProvider.resolveServiceCredential(...)` and
`OAuth2BrokerProvider.revokeGrant(...)`. The service implementation currently
resolves only configured client credentials and calls
`assertRequiredScopeCeiling(...)`; the revocation implementation already
normalizes successful, already-revoked, unsupported, and thrown/timeout
outcomes.

P8 composition code must call these interfaces. It must not import provider
implementation paths, inspect OAuth HTTP response details, or move provider
logic into Express handlers.

### 3.4 Custody and PostgreSQL

`packages/token-broker-runtime/src/contracts/storage.ts` currently exposes
`CredentialStore` methods including:

```ts
upsertConnection(input: UpsertConnectionInput): Promise<UpsertConnectionResult>;
getMetadata(tenantRef, connectionId): Promise<ConnectionMetadata | undefined>;
readSecret(tenantRef, connectionId): Promise<EncryptedCredentialRecord | undefined>;
compareAndSwapSecret(
  record: EncryptedCredentialRecord,
  expectedGeneration: number,
): Promise<'ok' | 'conflict'>;
purgeOwnedConnectionAfterRevocation(
  input: ConnectionRevocationFinalizationInput,
): Promise<'ok' | 'not_found' | 'owner_mismatch'>;
setStatus(tenantRef, connectionId, status): Promise<void>;
rewrapSecret?(tenantRef, connectionId, keyProvider):
  Promise<'ok' | 'not_found'>;
```

`packages/storage-postgres/src/broker.ts` implements these methods. Important
live limitations are:

- `rewrapSecret(...)` currently takes a PostgreSQL `FOR UPDATE` row lock across
  `rewrapKey(...)`; P8 must replace this with short selection and per-row CAS;
- `listOwnedConnectionSummaries(...)` currently derives `lastUsedAtUtc` from
  `connections.updated_at_utc`; P8 must add and use a dedicated
  `last_used_at_utc`;
- `upsertConnection(...)` supports service rows with
  `provider_account_id = NULL` but does not atomically combine service
  connection/payload generation advancement;
- `purgeOwnedConnectionAfterRevocation(...)` can delete local custody and insert
  a pending row, but `002_route_lifecycle.sql` grants the broker only `INSERT`
  on that table and therefore cannot support a retry worker; and
- `pending_connection_revocations` currently lacks enough bounded, encrypted,
  replay metadata for safe upstream retry after local deletion.

`apps/token-broker/migrations/001_broker_custody.sql` and
`002_route_lifecycle.sql` are replay-safe broker migrations. P8 must add
`003_break_glass_and_lifecycle.sql`; it must not change the two existing
migrations.

### 3.5 Startup and package boundaries

`apps/token-broker/src/start.ts` composes:

- `PostgresAuditLogSink`;
- `PostgresOAuthConsentFlowStore`;
- `PostgresCredentialStore`;
- `OAuth2BrokerProvider`;
- the bounded `BoundedKeyProtectionProvider`;
- `ProviderInstanceRegistry`;
- audit HMAC; and
- `createBrokerRuntime(...)`.

P8 must retain this composition. It must not import
`@ai-crew-suite/storage-postgres/broker` anywhere outside
`apps/token-broker/src`, and must not move Express or `pg` behavior into
`packages/token-broker-runtime`.

`.dependency-cruiser.cjs` enforces the runtime/provider/storage DAG.
`scripts/check-token-broker-package-boundaries.mjs` enforces closed package
exports and allows the broker composition root to depend on runtime, providers,
storage, workflow-core, and KMS adapters. `tsconfig.json` and root
`package.json` already include all affected workspaces. P8 should not require a
manifest export or root reference change unless implementation proves one is
unavoidable; ordinary root import paths remain sufficient.

## 4. Startup configuration

Extend `apps/token-broker/src/http-startup-config.ts` or add one
broker-local `admin-startup-config.ts` and compose both from `start.ts`.
Use the existing `canonicalInteger(...)` pattern and freeze the resulting
objects. The selected variables and bounds are:

| Variable | Default | Validation |
| --- | --- | --- |
| `TOKEN_BROKER_MAX_CONCURRENT_ADMIN_OPS` | `2` | canonical integer `1..16` |
| `TOKEN_BROKER_ADMIN_RATE_LIMIT_MAX` | `10` | canonical integer `1..120` |
| `TOKEN_BROKER_ADMIN_RATE_LIMIT_WINDOW_MS` | `60000` | canonical integer `1000..300000` |
| `TOKEN_BROKER_REWRAP_BATCH_SIZE` | `100` | canonical integer `1..1000`; hard call ceiling remains `1000` |
| `TOKEN_BROKER_OFFBOARD_MAX_CONNECTIONS` | `200` | canonical integer `1..1000` |
| `TOKEN_BROKER_SWEEP_BATCH_SIZE` | `100` | canonical integer `1..1000` |
| `TOKEN_BROKER_IDLE_SWEEP_MAX_AGE_DAYS` | `90` | canonical integer `1..36500` |
| `TOKEN_BROKER_TICKET_REF_PATTERN` | operator deployment value | compile once; reject invalid, unbounded, or empty-match expressions |
| `TOKEN_BROKER_PENDING_REVOCATION_BATCH_SIZE` | `25` | canonical integer `1..100` |
| `TOKEN_BROKER_PENDING_REVOCATION_BASE_BACKOFF_MS` | `1000` | canonical integer `100..60000` |
| `TOKEN_BROKER_PENDING_REVOCATION_MAX_BACKOFF_MS` | `300000` | canonical integer >= base and <= 86400000 |
| `TOKEN_BROKER_PENDING_REVOCATION_MAX_ATTEMPTS` | `12` | canonical integer `1..1000` |
| `TOKEN_BROKER_PENDING_REVOCATION_MAX_AGE_DAYS` | `30` | canonical integer `1..3650` |
| `TOKEN_BROKER_PENDING_REVOCATION_POLL_INTERVAL_MS` | `60000` | canonical integer `1000..3600000` |
| `TOKEN_BROKER_IDLE_SWEEP_INTERVAL_MS` | `900000` | canonical integer `60000..86400000` |

The phasing plan calls admin ceilings and lifecycle batch values mandatory.
Therefore defaults apply only to absent values; present malformed values must
fail before database/provider I/O. Freeze arrays, maps, sets, limiter policies,
and compiled regex metadata at startup.

Ticket regex handling must:

- reject catastrophic operator patterns that cannot be bounded within the
  ticket-length ceiling (for example, by using a safe-regex dependency would
  violate the no-manifest-change constraint, so the P8 implementation must use a
  conservative length/construct checker in broker-local code);
- require a full-string match by wrapping the configured source with `^(?:...)$`;
- reject a pattern that matches the empty string; and
- never include the regex source in audit or error payloads.

`TOKEN_BROKER_MAX_CONCURRENT_KMS_OPS` remains default `16` and
`TOKEN_BROKER_MAX_KMS_QUEUE_DEPTH` remains default `64` in
`kms-startup-config.ts`. Regulated administration, service seed/rotation,
rewrap, sweep, and pending retry must all receive the same
`BoundedKeyProtectionProvider` instance composed in `start.ts`.

## 5. File-by-file implementation specification

### 5.1 `apps/token-broker/src/internal-route-middleware.ts`

**Modify.**

Preserve the P7 workload guard:

- `createInternalRouteMiddleware(...)`;
- `withInternalRoutePermit(...)`; and
- `TokenBrokerWorkloadAuthenticator`.

Do not repurpose its WeakMap permits for admin operations. P8 creates a
separate admin middleware so an exchange permit cannot be released by an admin
handler or vice versa.

### 5.2 `apps/token-broker/src/admin-auth.ts`

**Create.**

Define broker-only exported, documented types:

```ts
export type TokenBrokerOperatorAuthMethod = 'mtls' | 'signed-jwt';

export interface TokenBrokerVerifiedOperator {
  readonly operatorId: string;
  readonly authMethod: TokenBrokerOperatorAuthMethod;
  readonly proofRef: string;
}

export type TokenBrokerBreakGlassAuthenticator = (
  request: Request,
) => Promise<TokenBrokerVerifiedOperator | undefined>;

export interface BreakGlassApprovalArtifact {
  readonly approvalId: string;
  readonly operatorId: string;
  readonly approverOperatorId: string;
  readonly authMethod: TokenBrokerOperatorAuthMethod;
  readonly actionDigest: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly nonce: string;
}

export interface BreakGlassApprovalVerifier {
  verify(
    input: {
      readonly initiator: TokenBrokerVerifiedOperator;
      readonly approverOperatorId: string;
      readonly approvalArtifact: string;
      readonly actionDigest: string;
      readonly now: Date;
    },
  ): Promise<BreakGlassApprovalArtifact>;
}
```

Implementation rules:

1. The verifier authenticates `approvalArtifact` as a signed JWS/JWT or
   equivalent operator-configured cryptographic proof. A static bearer token is
   never accepted as either individual identity.
2. Compare all identity strings using explicit canonical validation and
   `timingSafeEqual` where appropriate; never echo the artifact or proof.
3. Reject missing fields, self-approval, action-digest mismatch, stale issued
   time, expired time, a revoked store row, and a nonce already consumed.
4. Consult a broker-owned approval store operation that returns a fresh
   unrevoked record. The store implementation is supplied from
   `PostgresCredentialStore` or a narrowly scoped
   `PostgresBreakGlassApprovalStore` behind the existing broker storage
   subpath.
5. Do not parse `operatorId` from JSON. Invalid or absent request identity maps
   to `401 { code: "UNAUTHENTICATED" }`; invalid approver/approval maps to a
   closed `403 { code: "BREAK_GLASS_APPROVAL_DENIED" }`.
6. Production and regulated startup may use an optional bearer token only as an
   additional network gate. If configured there, startup must reject it. In all
   modes, it never satisfies `TokenBrokerBreakGlassAuthenticator`.

Attach verified identities to the request through a module-private WeakMap or a
typed `Request` context helper; do not use type assertions or mutate `Request`
with `any`.

### 5.3 `apps/token-broker/src/admin-route-middleware.ts`

**Create.**

Implement:

```ts
export function createAdminRouteMiddleware(
  options: AdminRouteMiddlewareOptions,
): readonly express.RequestHandler[];

export async function withAdminRoutePermit(
  request: Request,
  handler: () => Promise<void>,
): Promise<void>;
```

The middleware must, in order:

1. set `Cache-Control: no-store`;
2. require `Content-Type: application/json` and install one bounded
   `express.json({ limit: "64kb" })`;
3. authenticate the initiating operator;
4. apply the shared global concurrency limiter
   `TOKEN_BROKER_MAX_CONCURRENT_ADMIN_OPS`;
5. apply both per-operator and global token buckets using the verified
   `operatorId`;
6. audit redacted rate-limit exhaustion through `AuditLogSink`; and
7. release permits deterministically on close, error, abort, and success.

Saturation returns `503 { code: "ADMIN_CAPACITY_SATURATED" }` with
`Retry-After: 1`. Rate exhaustion returns `429 { code:
"ADMIN_RATE_LIMITED" }` and a bounded integer `Retry-After`.

Use a WeakMap for permits and verified operator context. The token bucket clock
must be injectable, and tests must prove per-operator isolation, global
exhaustion, cleanup, and no cross-request release.

### 5.4 `apps/token-broker/src/break-glass-audit.ts`

**Create.**

Define a closed audit helper that:

- computes HMAC operator/approver identities;
- computes `principalHash` only through `brokerPrincipalAuditEvidence(...)`;
- rejects unknown/free-form payload keys;
- emits
  `{ phase: "pre_mutation", ... }` and
  `{ phase: "terminal", outcome, ... }`;
- validates that no secret, raw principal, provider account, email,
  descriptive ticket, or raw operator field is present; and
- maps a rejected/failed pre-append to
  `TokenBrokerRouteError(503, { code: "AUDIT_INTAKE_UNAVAILABLE" })`.

Use only the existing `AuditLogSink` and `createAuditLogEntry(...)` contracts.
The helper must require the `durableRecordedAt` receipt, but WORM receipt fields
remain optional and never gate P8.

Define `BreakGlassAuditDegradationSink`:

```ts
export interface BreakGlassAuditDegradationSink {
  record(input: {
    readonly eventType:
      | 'audit.intake_failed'
      | 'audit.system_degraded'
      | 'audit.system_recovered';
    readonly occurredAtUtc: string;
    readonly operation: string;
  }): Promise<void>;
}
```

The degradation sink must be independent of primary PostgreSQL audit intake.
It must accept only closed non-secret fields. Failure of degradation telemetry
must still leave the original `503`/no-mutation result and must not become a
success-shaped fallback.

### 5.5 `apps/token-broker/src/audit-attribution.ts`

**Modify.**

Preserve all P7 exports. Add:

```ts
export interface BrokerOperatorAuditEvidence {
  readonly operatorHash: string;
  readonly approverOperatorHash: string;
  readonly auditHmacKeyVersion: string;
}

export function brokerOperatorAuditEvidence(
  config: BrokerAuditHmacConfig,
  operatorId: string,
  approverOperatorId: string,
): BrokerOperatorAuditEvidence;
```

Factor one private 32-byte-key/configuration validator and one private
`HMAC-SHA-256` encoder. Operator/approver canonicalization must reject empty,
over-512-code-point, untrimmed, or control-character identities.

Add a private audit payload scrubber for P8 events. Do not change
`appendBrokerPrincipalAudit(...)` response semantics for P7 callers.

### 5.6 `apps/token-broker/src/route-errors.ts`

**Modify.**

Add closed constructors/classification for:

- `503 AUDIT_INTAKE_UNAVAILABLE`;
- `503 ADMIN_CAPACITY_SATURATED`;
- `429 ADMIN_RATE_LIMITED` plus retry seconds;
- `409 ADMIN_OPERATION_IN_PROGRESS`;
- `403 BREAK_GLASS_APPROVAL_DENIED`;
- `400 INVALID_ADMIN_REASON`;
- `400 INVALID_ADMIN_TICKET`;
- `400 INVALID_SERVICE_CREDENTIAL_REQUEST`;
- `400 INVALID_OFFBOARD_REQUEST`;
- `400 INVALID_IDLE_SWEEP_REQUEST`; and
- sanitized `503` lifecycle dependency failure when no stronger honest
  partial result can be returned.

Do not include upstream errors, secrets, signer details, regex source, raw
operator identity, approval material, or SQL diagnostics in `body`.
`classifyTokenBrokerRouteFailure(...)` remains the one final Express mapper.

### 5.7 `apps/token-broker/src/http-startup-config.ts`

**Modify** or delegate lifecycle-only parsing to `admin-startup-config.ts`.

Extend the frozen policy with all P8 values in section 4. Keep
`auditHmacKey` as a 32-byte `Uint8Array`, preserving the current canonical
base64 validation and zeroing of temporary buffers.

`TOKEN_BROKER_TICKET_REF_PATTERN` must have a production-safe fallback only if
the operator deployment contract explicitly configures one. A missing value
must fail startup for production/regulated mode rather than silently broadening
admission.

### 5.8 `apps/token-broker/src/admin-operation.ts`

**Create.**

This module owns shared operation parsing and dispatch. Export:

```ts
export interface BreakGlassOperationRequest {
  readonly tenantRef: TenantRef;
  readonly reason: string;
  readonly ticketRef: string;
  readonly approverOperatorId: string;
  readonly approvalArtifact: string;
}

export function parseBreakGlassOperationRequest(
  value: unknown,
  ticketPattern: RegExp,
  operation: AdminMutationKind,
): BreakGlassOperationRequest;

export function canonicalAdminActionDigest(
  value: Readonly<Record<string, unknown>>,
): string;
```

The parser must:

- reject unknown top-level keys using operation-specific exact-key lists;
- bound and trim `reason` and `ticketRef`;
- reject JSON `operatorId`, `authMethod`, raw principal arrays, or signature
  metadata;
- reject a ticket whose regex test is stateful; compile/use a fresh
  non-global expression or reset state deterministically; and
- hash stable canonical JSON for approval binding with SHA-256.

The action digest must exclude the signed artifact itself but include target,
reason, ticket, and operation. It must never be logged with the raw source
components.

### 5.9 `apps/token-broker/src/single-flight.ts`

**Create.**

Define a process-local `SingleFlightGuard` used by rewrap and manual/scheduled
sweep. It must expose:

```ts
tryAcquire(scope: string): SingleFlightRelease | undefined
```

Overlapping rewrap or sweep invocation returns
`409 ADMIN_OPERATION_IN_PROGRESS`. The release closure must be idempotent and
execute in `finally` after success, failure, cancellation, audit failure, and
KMS/provider failure.

Scheduled and manual sweep use the same `credential-sweep:<tenant-or-global>`
scope so they cannot overlap; rewrap uses a distinct scope.

### 5.10 `packages/token-broker-runtime/src/contracts/storage.ts`

**Modify.**

Keep the existing P7 methods and add closed P8 lifecycle contracts rather than
exposing PostgreSQL row types. Required additions:

```ts
export interface ServiceCredentialCustodyCommit {
  readonly tenantRef: TenantRef;
  readonly principal: Extract<PrincipalRef, { readonly kind: 'service' }>;
  readonly providerInstanceId: string;
  readonly grantedPermissions: readonly string[];
  readonly encryptedCredential: EncryptedCredentialRecord;
  readonly expectedGeneration?: number;
}

export interface LifecycleConnectionCandidate {
  readonly connectionId: string;
  readonly tenantRef: TenantRef;
  readonly principal: PrincipalRef;
  readonly providerInstanceId: string;
  readonly generation: number;
  readonly lastUsedAtUtc: string;
}

export interface PendingRevocationRetryRecord {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly providerInstanceId: string;
  readonly principalHash: string;
  readonly auditHmacKeyVersion: string;
  readonly pendingReason: 'upstream_failed' | 'upstream_timeout' | 'unsupported';
  readonly retryCredential: EncryptedCredentialRecord;
  readonly attemptCount: number;
  readonly createdAtUtc: string;
  readonly nextAttemptAtUtc: string;
}

export interface RewrapCandidate {
  readonly tenantRef: TenantRef;
  readonly connectionId: string;
  readonly encryptedCredential: EncryptedCredentialRecord;
  readonly kekId: string;
  readonly kekVersion: string;
  readonly connectionGeneration: number;
}
```

Extend `CredentialStore` with P8 operations:

```ts
commitServiceCredential(
  input: ServiceCredentialCustodyCommit,
): Promise<
  | { readonly status: 'committed'; readonly connectionId: string; readonly generation: number }
  | { readonly status: 'conflict' }
>;

listDeprecatedCredentialCandidates?(
  input: {
    readonly tenantRef: TenantRef;
    readonly activeKekId: string;
    readonly activeKekVersion: string;
    readonly limit: number;
  },
): Promise<readonly RewrapCandidate[]>;

compareAndSwapRewrappedSecret?(
  input: {
    readonly candidate: RewrapCandidate;
    readonly encryptedCredential: EncryptedCredentialRecord;
  },
): Promise<'ok' | 'conflict' | 'not_found'>;

listIdleConnectionCandidates?(
  input: {
    readonly tenantRef?: TenantRef;
    readonly lastUsedBeforeUtc: string;
    readonly limit: number;
  },
): Promise<readonly LifecycleConnectionCandidate[]>;

purgeIdleConnectionAfterRevocation?(
  input: ConnectionRevocationFinalizationInput,
): Promise<'ok' | 'not_found' | 'generation_conflict'>;

listPendingRevocations?(
  input: {
    readonly nowUtc: string;
    readonly limit: number;
  },
): Promise<readonly PendingRevocationRetryRecord[]>;

claimPendingRevocation?(
  input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly workerLeaseId: string;
    readonly leaseMs: number;
    readonly nowUtc: string;
  },
): Promise<'claimed' | 'held' | 'missing'>;

reschedulePendingRevocation?(
  input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly workerLeaseId: string;
    readonly attemptCount: number;
    readonly nextAttemptAtUtc: string;
    readonly pendingReason: string;
  },
): Promise<'updated' | 'missing'>;

deletePendingRevocationAfterConfirmation?(
  input: {
    readonly tenantRef: TenantRef;
    readonly connectionId: string;
    readonly workerLeaseId: string;
  },
): Promise<'deleted' | 'missing'>;
```

Use exact discriminated results; never return booleans whose meaning is
ambiguous. Offboarding needs a broker-owned batch listing method in the same
contract:

```ts
listPrincipalConnections(
  tenantRef: TenantRef,
  principal: PrincipalRef,
  limit: number,
): Promise<readonly LifecycleConnectionCandidate[]>;
```

Export every new public interface from
`packages/token-broker-runtime/src/index.ts` with JSDoc.

### 5.11 `packages/token-broker-runtime/src/credential-encryption.ts`

**Modify only if necessary.**

Keep `encryptCredentialPayload(...)` as the sole payload encryption boundary.
It already:

- generates a fresh 32-byte DEK with `randomBytes(32)`;
- generates a fresh 12-byte IV with `randomBytes(12)`;
- encodes the canonical seven-field `KeyContext` AAD through
  `encodeCanonicalEnvelopeAad(...)`; and
- zeros plaintext/DEK/IV in `finally`.

For a pending-revocation retry credential, use the same function with:

- original tenant and connection IDs;
- a synthetic service principal
  `servicePrincipalId: "hmac-sha256:" + principalHash`;
- original provider instance;
- a retry-specific monotonic generation;
- and the exact `provider-credential` purpose.

Do not introduce a second encryption implementation in `apps/token-broker`.
If the current `ProviderGrant` shape is unsuitable for a minimal retry-only
token, add a narrowly typed internal retry material type in the app that is
converted to a bounded `ProviderGrant` without exposing extra JSON fields.

### 5.12 `packages/token-broker-runtime/src/provider-instance/dispatch-guards.ts`

**Modify.**

Preserve:

```ts
assertRequiredScopeCeiling(
  config: ResolvedProviderInstanceConfig,
  requiredScopes: readonly string[],
): void
```

Call it at the service route/storage composition boundary before upstream
service grant resolution. P8 tests must prove:

- no scope above `ProviderInstanceConfig.allowedScopes` reaches the provider;
- custom/provider-neutral service configurations fail closed rather than
  bypassing an OAuth-only scope branch; and
- persisted service `grantedPermissions` are a subset of the startup-frozen
  allowed scope set.

### 5.13 `packages/token-broker-runtime/src/token-broker-engine.ts`

**Do not repurpose for P8 admin operations.**

`revokeConnection(...)` currently performs a local status change and is not an
upstream revocation operation. P8:

- stops calling it from the admin route;
- leaves P7 runtime behavior intact;
- composes upstream revocation and local purge in broker lifecycle modules;
  and
- adds tests ensuring no P8 path mistakes
  `TokenBrokerEngine.revokeConnection(...)` for
  `BrokerCredentialProvider.revokeGrant(...)`.

### 5.14 `packages/token-broker-runtime/src/index.ts`

**Modify.**

Re-export the new closed storage interfaces. Do not expose approval verifier,
Express middleware, PostgreSQL SQL, or broker route implementations from this
portable runtime package.

### 5.15 `packages/token-broker-providers/src/oauth2/provider.ts`

**Preserve, with tests only unless a provider contract correction is required.**

P8 must use:

- `resolveServiceCredential(input, signal)` for operator service upsert; and
- `revokeGrant(input, signal)` for offboard, sweep, and pending retry.

If the existing implementation is changed, changes must be limited to:

- a provider-neutral pending-revocation context that remains secret-free;
- scope validation through `assertRequiredScopeCeiling(...)`; or
- a corrected distinction among timeout, unsupported, and failed outcomes.

Do not add storage, Express, raw process environment, or approval behavior to
this package.

### 5.16 `packages/token-broker-providers/src/index.ts`

**No change expected.**

The current root export of `OAuth2BrokerProvider` and provider types is
sufficient. A P8 implementation must not create a private package subpath.

### 5.17 `packages/storage-postgres/src/broker.ts`

**Modify.**

Implement the new `CredentialStore` methods and correct P7 limitations.

#### Rewrap CAS

Replace the current lock-across-KMS `rewrapSecret(...)` behavior:

1. `listDeprecatedCredentialCandidates(...)` runs a short bounded `SELECT`
   outside any long transaction and returns at most `limit`;
2. `rewrapKey(...)` executes outside every PostgreSQL transaction;
3. `compareAndSwapRewrappedSecret(...)` opens a short tenant transaction and
   updates only wrapping metadata where tenant, connection, exact old
   envelope identity, KEK identity/version, and generation still match;
4. CAS mismatch/disappearance returns a conflict or not-found result and never
   overwrites newer ciphertext; and
5. successful count includes only committed new wrapping metadata.

Retain a compatibility `rewrapSecret(...)` only for P11 removal, but implement
it through the new candidate/CAS pieces and never hold `FOR UPDATE` across
network work.

#### Safe KEK deletion evidence

Add:

```ts
getKekReferenceEvidence(
  tenantRef: TenantRef,
  kekId: string,
  kekVersion: string,
): Promise<
  | {
      readonly liveReferenceCount: number;
      readonly lastReferenceOrRewrapAtUtc: string | null;
    }
>;
```

The persisted evidence basis is `MAX(updated_at_utc)` (or a dedicated
`last_rewrapped_at_utc` added by migration), never rotation state or
`clock.now()`. `safeToDeleteAfterUtc` is:

- `null` while any live reference remains;
- `null` when persisted evidence is absent; otherwise
- evidence timestamp + `TOKEN_BROKER_PITR_RETENTION_DAYS`.

#### Service upsert

`commitServiceCredential(...)` atomically:

1. inserts or updates the service identity with
   `provider_account_id = NULL`;
2. resolves/advances exactly `generation + 1`;
3. inserts or updates `credential_payloads`;
4. leaves user/provider-account handling unchanged; and
5. returns CAS conflict on any stale expected generation.

For an existing service connection, the pre-read generation must be used only
as optimistic evidence; the transaction rechecks it. No `expectedGeneration`
or caller JSON value can bypass monotonicity.

#### Lifecycle selection and purge

- `listPrincipalConnections(...)` is tenant/principal scoped and `LIMIT`ed;
- `listIdleConnectionCandidates(...)` uses `last_used_at_utc <= cutoff`,
  deterministic ordering, and `LIMIT`;
- `purgeIdleConnectionAfterRevocation(...)` verifies tenant, principal,
  provider, and generation, deletes refresh lease and payload, and sets the
  surviving connection status to `expired`;
- offboard deletes the OAuth consent rows for the canonical principal only
  after pre-authorization audit and in bounded transactions;
- offboard extends pending retry insertion to persist only HMAC attribution,
  encrypted retry material, bounded counts, timestamps, and non-secret
  dependency data; and
- all methods receive and honor the existing
  `TenantTransactionOptions` lock/statement timeouts.

#### Pending worker

Pending row selection must use:

```sql
WHERE next_attempt_at_utc <= $now
  AND claim_lease_expires_at_utc <= $now
  AND status = 'pending'
ORDER BY next_attempt_at_utc, created_at_utc, connection_id
LIMIT $limit
```

Claim uses a short transaction and `FOR UPDATE SKIP LOCKED`. Only the same
`workerLeaseId` can reschedule or delete. Delete upon confirmed upstream
terminal result and replay-safe audit must happen in one transaction. Exhausted
age/attempt rows become durable `failed` incomplete state; they must not be
silently deleted.

### 5.18 `packages/storage-postgres/src/w04.ts`

**Modify.**

Extend `OAuthConsentFlowStore` with a bounded expiration method:

```ts
pruneExpiredConsents?(
  input: {
    readonly tenantRef?: string;
    readonly nowUtc: string;
    readonly limit: number;
  },
): Promise<readonly {
  readonly tenantId: string;
  readonly consentId: string;
}[]>;
```

`PostgresOAuthConsentFlowStore.pruneExpiredConsents(...)` must in one bounded
transaction per row/batch:

- select at most `limit` terminally expired `pending` or stale `exchanging`
  rows in deterministic order;
- transition `pending` to `failed` with an expiry failure code;
- transition stale `exchanging` to `failed` with
  `failure_code = 'exchange_lease_expired'`;
- clear `claim_lease_expires_at_utc` and `code_verifier_ciphertext`;
- never reuse/attempt the authorization code;
- preserve a `resulting_connection_id` if the custody upsert committed before a
  crash; and
- return only non-secret tenant/consent identifiers needed for an aggregate
  audit result, not response material.

The P8 interface must not duplicate the existing claim/fail logic or permit a
caller to prune an unbounded set.

### 5.19 `packages/storage-postgres/src/index.ts`

**No public behavioral change expected.**

`PostgresAuditLogSink` remains the durable append contract and
`PostgresOAuthConsentFlowStore` remains exported from this root. If P8 adds
admin approval-store exports, they must remain behind the
`@ai-crew-suite/storage-postgres/broker` entrypoint, not the general root.

### 5.20 `packages/storage-postgres/src/tests/__tests__` and
`packages/storage-postgres/src/__tests__`

**Modify/add focused tests.**

Add no-assertion typed tests for:

- service insert/rotation generation and CAS;
- service `provider_account_id IS NULL`;
- `last_used_at_utc` selection;
- batch `LIMIT`;
- rewrap short read + KMS-outside-transaction + single-row CAS;
- pending claim `SKIP LOCKED`, lease ownership, retry updates, and terminal
  delete;
- expired pending/exchanging consent cleanup and verifier purge;
- offboard local custody deletion and pending insertion; and
- exact privilege-safe SQL shapes.

### 5.21 `apps/token-broker/migrations/003_break_glass_and_lifecycle.sql`

**Create.**

The migration must be replay-safe and remain broker-owned. Required DDL:

1. `connections.last_used_at_utc`
   - `TIMESTAMPTZ NOT NULL`;
   - backfill from `updated_at_utc`, not `clock_timestamp()`;
   - default to `clock_timestamp()` for future rows only;
   - index tenant/status/last-use order for bounded idle selection.
2. `credential_payloads.last_rewrapped_at_utc` (nullable)
   - update only after a successful rewrap CAS;
   - used with `MAX(updated_at_utc, last_rewrapped_at_utc)` as persisted
     deletion evidence.
3. Extend `pending_connection_revocations`
   - `retry_envelope JSONB NOT NULL`;
   - `retry_generation BIGINT NOT NULL CHECK (>= 1)`;
   - `worker_lease_id TEXT`;
   - `worker_lease_expires_at_utc TIMESTAMPTZ`;
   - retain/validate `attempt_count`, `last_attempt_at_utc`,
     `next_attempt_at_utc`, `created_at_utc`, `updated_at_utc`;
   - `max_attempt_at`/terminal failure code or a bounded `status` transition to
     `failed`;
   - exact length/check constraints for hash/version/IDs;
   - no raw principal reference, provider account, access/refresh token,
     ticket, email, or JSON error column.
4. Add `broker_admin_approval_artifacts`
   - tenant and approval/action identity;
   - signed-artifact digest, issuer/key version, verified initiator and
     approver canonical operator IDs or one-way hashes;
   - issued/expires/revoked/consumed timestamps;
   - anti-replay nonce;
   - action digest;
   - forced tenant RLS; and
   - exact checks/unique indexes that prevent duplicate nonce consumption.
5. Add constrained indexes for:
   - idle selection;
   - principal batch offboard;
   - pending retry due ordering;
   - approval lookup/action/revocation; and
   - deprecated KEK candidate selection.
6. Keep `oauth_consents` existing P6 columns and add no unrelated schema.

Use `ALTER ... ADD COLUMN IF NOT EXISTS`, guarded constraint/index creation,
replay-safe role checks, and no destructive `DROP` except a narrowly guarded
constraint replacement proven necessary. Every `SELECT`/`UPDATE`/`DELETE`
grant below must be reflected in `database-privileges.ts`.

Grant exactly:

- `token_broker`: `SELECT, INSERT, UPDATE, DELETE` on
  `pending_connection_revocations` (worker and terminal cleanup);
- `token_broker`: `SELECT, INSERT, UPDATE` on
  `broker_admin_approval_artifacts`; no `DELETE`;
- no application role (`app_runtime`, `platform_backend`, `execution_worker`)
  access to either table;
- keep existing `oauth_consents` broker update-column ceiling and add only the
  columns/functions actually used by expiration cleanup;
- keep `audit_log` broker `SELECT, INSERT` and prohibit `UPDATE, DELETE`; and
- preserve `credential_payloads` custody privileges only for `token_broker`.

The migration must pass twice in the existing broker migration harness.

### 5.22 `apps/token-broker/src/database-privileges.ts`

**Modify.**

Add all P8 tables/columns/index-sensitive privilege checks:

- required relations include `broker_admin_approval_artifacts`;
- pending revocations require broker `SELECT, INSERT, UPDATE, DELETE`;
- approval artifacts require broker `SELECT, INSERT, UPDATE` and explicitly deny
  `DELETE`;
- `connections.last_used_at_utc` and P8 custody columns have the exact required
  update/read privileges;
- RLS and `FORCE ROW LEVEL SECURITY` are required for both new tenant tables;
- all three application roles are denied every DML privilege; and
- any failure still throws the exact sanitized
  `TOKEN_BROKER_DATABASE_PRIVILEGES_INVALID` code with no database details.

### 5.23 `apps/token-broker/src/credential-rewrap.ts`

**Create.**

Define:

```ts
export async function rewrapDeprecatedCredentials(
  input: RewrapOperationInput,
  dependencies: RewrapOperationDependencies,
  signal: AbortSignal,
): Promise<RewrapOperationResult>;
```

Flow:

1. enforce rewrap single flight;
2. cap caller batch to the startup-frozen value and hard `1000`;
3. select candidates in a short read query;
4. for each candidate call
   `keyProtectionProvider.rewrapKey(...)` with the abort signal outside a DB
   transaction;
5. validate/construct the rewrapped envelope and commit through the store CAS;
6. count only `ok` CAS commits;
7. collect remaining references/convergent `hasMore`;
8. query persisted evidence and compute conservative
   `safeToDeleteAfterUtc`; and
9. emit aggregate terminal audit without raw KEK metadata beyond configured
   identifiers needed by an authorized operator.

A KMS call must never occur while a DB row/client transaction is open. A CAS
conflict remains visible in the count/has-more result and does not clobber
rotation.

### 5.24 `apps/token-broker/src/service-credential.ts`

**Create.**

Define:

```ts
export async function upsertServiceCredential(
  input: ServiceCredentialInput,
  dependencies: ServiceCredentialDependencies,
  signal: AbortSignal,
): Promise<ServiceCredentialResult>;
```

Input must be a closed typed operation:

```ts
interface ServiceCredentialInput {
  readonly tenantRef: TenantRef;
  readonly principal: Extract<PrincipalRef, { readonly kind: 'service' }>;
  readonly providerInstanceId: string;
  readonly destinationOrigin: string;
  readonly requiredScopes: readonly string[];
  readonly expectedGeneration?: number;
}
```

Flow:

1. resolve the exact provider instance and provider implementation;
2. reject any non-service principal and any standing/config mismatch;
3. validate `requiredScopes` through
   `assertRequiredScopeCeiling(...)`;
4. call `resolveServiceCredential(...)` with the response abort signal;
5. validate that the returned account/scopes are bounded and the provider
   account is never persisted for service standing;
6. determine optimistic existing generation through metadata for the service
   identity;
7. call `encryptCredentialPayload(...)` at exactly `generation + 1`, using a
   fresh 32-byte DEK and 12-byte IV;
8. call `commitServiceCredential(...)` once, which upserts `connections` and
   payload atomically with `provider_account_id = NULL`;
9. on CAS conflict, fail without secret return/retry ambiguity; and
10. emit only `{ connectionId, generation, status: "created" | "rotated" }`.

No function accepts DEK/IV overrides. No secret is returned in a response or
included in thrown error data.

### 5.25 `apps/token-broker/src/service-credential-seed.ts`

**Create.**

Load startup seed entries through a file/secret-reference model. The manifest
must be no larger than 64 KiB, and any referenced secret file no larger than
16 KiB. Reject:

- inline secret values;
- missing referenced environment variables;
- unknown/duplicate manifest fields;
- directories, FIFOs, sockets, devices, symlinks, and non-regular files;
- oversized manifests/secrets;
- malformed encodings; and
- any scope/standing/provider configuration violation.

Resolve the service credential once, then invoke the same
`upsertServiceCredential(...)` orchestration used by live rotation. Secret
buffers must be zeroed where the Node API permits after use; no startup error may
contain the secret, file contents, client secret, or secret canary.

Startup seed is an internal automation operation and must still produce
redacted audit evidence. It is not triggered through the Express admin route
and therefore must use a broker-internal authenticated operator/service
authorization context explicitly, never a shared admin token.

### 5.26 `apps/token-broker/src/principal-offboarding.ts`

**Create.**

Define:

```ts
export async function offboardPrincipal(
  input: PrincipalOffboardingInput,
  dependencies: PrincipalOffboardingDependencies,
  signal: AbortSignal,
): Promise<PrincipalOffboardingResult>;
```

Request identity:

- `tenantRef` comes from the closed JSON body;
- `principalId` comes from the path and is validated as a bounded, canonical
  principal reference, never logged raw;
- a route cannot offboard an unbounded global principal population; and
- no caller-supplied `principalKind` may contradict the resolved target.

Flow per bounded batch (`<= TOKEN_BROKER_OFFBOARD_MAX_CONNECTIONS`):

1. select the next principal-owned connection candidates;
2. for each, read/decrypt the exact grant only when needed for revocation;
3. pre-encrypt a retry credential using the synthetic HMAC principal identity;
4. call `provider.revokeGrant(...)` with the operation signal;
5. independently purge `credential_refresh_lease`,
   `credential_payloads`, and `connections`;
6. for failed/timed-out/unsupported revocation, insert/retain a durable
   pending-revocation row containing encrypted retry material and no raw
   secret/PII;
7. purge bounded OAuth consent rows for the principal and verifier material;
8. if all upstream calls and local purges succeeded and no selected or
   additional connection/consent remains, return `200 completed`;
9. otherwise return `202` with
   `{ status: "offboarding_incomplete", hasMore, unresolvedRevocationsCount,
   remainingConnectionsCount }`; and
10. never claim complete erasure/deletion while any dependency is pending.

No database row lock is held across provider network calls. A local purge
failure itself yields `offboarding_incomplete`, not a complete claim.

### 5.27 `apps/token-broker/src/credential-idle-sweep.ts`

**Create.**

Define:

```ts
export async function sweepIdleCredentials(
  input: IdleCredentialSweepInput,
  dependencies: IdleCredentialSweepDependencies,
  signal: AbortSignal,
): Promise<IdleCredentialSweepResult>;
```

The same function serves:

- `POST /internal/v1/admin/credentials/sweep-idle`; and
- the bounded startup scheduler in `start.ts`.

Flow:

1. acquire the sweep single-flight guard;
2. compute the cutoff from injected `clock.now()` and frozen
   `TOKEN_BROKER_IDLE_SWEEP_MAX_AGE_DAYS`;
3. select at most `TOKEN_BROKER_SWEEP_BATCH_SIZE` dormant connections;
4. attempt `revokeGrant(...)` for each supported provider grant;
5. delete/purge idle custody payloads and refresh leases;
6. transition the connection status to `expired`, not `revoked`, so retained
   lifecycle state is observable;
7. persist pending retry state for failed/timed-out/unsupported upstream
   revocation;
8. prune at most the same batch size of expired `oauth_consents`, including
   stale `exchanging` leases and verifier cleanup; and
9. return `{ sweptConnectionsCount, prunedConsentsCount, hasMore }`.

`hasMore` is true only when an additional bounded batch remains; do not set it
from an approximate/future count. Emit aggregate
`credential.idle_sweep` audit evidence with
`principalHash`/`auditHmacKeyVersion`, never raw principal/provider account
data.

### 5.28 `apps/token-broker/src/pending-revocation-worker.ts`

**Create.**

Define:

```ts
export interface PendingRevocationWorkerOptions {
  readonly batchSize: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly maxAttempts: number;
  readonly maxAgeMs: number;
  readonly random: () => number;
}

export interface PendingRevocationWorker {
  runOnce(signal: AbortSignal): Promise<PendingRevocationWorkerRunResult>;
}

export function createPendingRevocationWorker(
  options: PendingRevocationWorkerOptions,
  dependencies: PendingRevocationWorkerDependencies,
): PendingRevocationWorker;
```

`runOnce(...)` must:

1. list due rows with a strict `LIMIT batchSize`;
2. claim each row with a unique lease ID and bounded lease;
3. reject a row that exceeded max age or max attempts into a durable
   `failed`/incomplete state;
4. decrypt the retry envelope with the synthetic HMAC principal context;
5. resolve provider/instance without raw provider account or principal;
6. call `revokeGrant(...)`;
7. treat `revoked` and `already_revoked` as atomic terminal confirmation and
   delete the pending row with the same worker lease;
8. reschedule `unsupported`, thrown, and timeout outcomes with
   `nextAttempt = now + min(max, base * 2^attempt)` and symmetric bounded
   jitter; and
9. audit only HMAC identity, provider instance, attempt count, reason category,
   and terminal/nonterminal outcome.

The retry loop must stop at one bounded batch. It must never spin/drain an
unbounded backlog in one timer callback. Aborted work releases no database
lease beyond the bounded expiration and leaves the retry row intact.

### 5.29 `apps/token-broker/src/main.ts`

**Modify.**

Extend:

```ts
TokenBrokerRuntimeConfig
TokenBrokerHttpRoutePolicy
TokenBrokerHttpAppOptions
```

with injected P8 dependencies, including:

- startup-frozen admin/lifecycle policy;
- `TokenBrokerBreakGlassAuthenticator`;
- `BreakGlassApprovalVerifier`;
- `SingleFlightGuard`;
- optional `BreakGlassAuditDegradationSink`;
- pending worker/scheduler handles; and
- typed app-level environment/regulated-mode booleans needed to validate
  static-token policy.

Do not make providers, storage, or audit fields optional when P8 routes are
enabled. Fail composition before creating the Express app if a P8 dependency is
absent.

Replace the inline admin router handlers with one typed route builder. Every
admin route must use the common middleware and, for each handler:

1. parse the exact closed request;
2. validate approval and produce the shared authorization evidence;
3. append the pre-mutation event;
4. execute only the P8 operation module;
5. append terminal evidence; and
6. serialize only the closed response.

Service/rewrap/offboard/sweep overlap guards and admin capacity must be
composed once, not instantiated per request. `createTokenBrokerHttpApp(...)`
remains synchronous and returns one frozen-process-policy graph.

`TokenBrokerRuntimeConfig.breakGlassToken` may remain as optional local dev
admission. `validateTokenBrokerRuntimeConfig(...)` must reject it when
`NODE_ENV === "production"` or `regulatedMode === true`. It must reject
production/regulated shared static admin authentication before readiness.

The broker continues to reject external-broker custody mode and invalid
`CustodyMode`; P8 startup remains exactly
`'kms-envelope-custody' | 'external-broker' | 'ephemeral-interactive'` at the
shared contract and rejects the broker's external mode composition.

### 5.30 `apps/token-broker/src/provider-startup-config.ts`

**Modify.**

Validate P8 service-seed references and ensure provider declarations do not
carry inline seed/plaintext credential fields. Preserve the existing
`TOKEN_BROKER_PROVIDER_INSTANCES_JSON` and
`TOKEN_BROKER_OAUTH2_CLIENT_SECRETS_JSON` secret-reference ownership.

No manifest or package change is needed: seed references stay broker
environment/file-owned and never enter `app-config.yaml`.

### 5.31 `apps/token-broker/src/kms-startup-config.ts` and
`apps/token-broker/src/kms-startup-probe.ts`

**Modify only to enforce P8 paths.**

Keep current:

- provider selection;
- `TOKEN_BROKER_KEY_ID`;
- `TOKEN_BROKER_ALLOWED_KEK_IDS`;
- `ReadonlySet`/known-version freezing;
- default 16 KMS concurrency and 64 queue depth;
- local-node prohibition outside development/test; and
- regulated/local-node fail-closed policy.

Add tests proving every P8 `wrapKey`, `unwrapKey`, `rewrapKey`, and
`getKeyHealth` call receives the same `BoundedKeyProtectionProvider`, including
seed/rotation and sweep. No P8 code may call a raw selected provider directly
after startup.

### 5.32 `apps/token-broker/src/database-startup-config.ts`

**Preserve and compose.**

P8 lifecycle store methods must receive the existing lock and statement timeout
policy. Do not hold a transaction across upstream/KMS calls. Add no additional
environment surface here unless implementation groups lifecycle timeout policy
into the same frozen object.

### 5.33 `apps/token-broker/src/start.ts`

**Modify.**

Before pool/provider I/O, parse:

- existing HTTP/KMS/provider/database config;
- all P8 admin/lifecycle config;
- regulated mode/environment/static bearer restrictions; and
- service seed file paths/references (metadata and regular-file validation may
  occur before DB I/O; secret reads must remain bounded).

Composition order:

1. parse/freeze config;
2. verify database privileges;
3. construct audit sink/degradation telemetry;
4. select raw KMS provider, wrap once with `BoundedKeyProtectionProvider`;
5. probe KEK health through the bounded wrapper;
6. construct one `PostgresCredentialStore` and consent store;
7. construct providers and provider instances;
8. compose the broker runtime and P8 operation/single-flight graph;
9. execute one service seed upsert path;
10. create the idle scheduler and pending-revocation worker;
11. start HTTP listener/readiness;
12. on `SIGINT`/`SIGTERM`, stop new timers, abort in-flight workers, wait for
    bounded shutdown, then close server and pool.

Scheduled idle sweep must use `unref()` where supported, jitter its interval
slightly to avoid replica thundering herd, enforce single flight, and never
overlap manual sweep. Scheduled runs emit audit events but do not use JSON
admin request bodies.

The pending worker processes only one `batchSize` per scheduled invocation and
uses jittered exponential backoff stored per row.

### 5.34 `apps/token-broker/src/index.ts`

**Modify exports only if needed.**

Keep the app root closed. Re-export new types only when another workspace
actually imports them; do not expose private route/admin modules through
manifest subpaths.

### 5.35 `eslint.config.mjs`

**Modify narrowly.**

Rename or extend the existing P7 type-safety rule sets to cover P8:

- `apps/token-broker/src/**/*.ts` production files: zero
  `@typescript-eslint/no-explicit-any`, zero `TSAsExpression`, zero
  `TSTypeAssertion`;
- all new P8 test files under `apps/token-broker/src/__tests__`: the same
  prohibition;
- if any P8 contract/storage tests are new under runtime/providers/storage, add
  those exact test globs rather than disabling the rule globally.

Do not add a suppression or `eslint-disable`. Existing `satisfies` types are
permitted.

### 5.36 `.dependency-cruiser.cjs` and
`scripts/check-token-broker-package-boundaries.mjs`

**No change expected.**

P8 is expected to pass the current rules:

- runtime must not import app/provider/storage/Express;
- providers must not import app/storage/Express/PostgreSQL;
- the storage broker implementation remains owned by storage but its broker
  entrypoint is imported only by the app;
- only `apps/token-broker` composes
  `@ai-crew-suite/token-broker-providers`; and
- no private app/provider/runtime migration path is exported.

Only edit these files if implementation introduces a legitimate boundary
violation. Prefer changing the design/import instead.

### 5.37 `tsconfig.json` and root `package.json`

**No change expected.**

All affected workspaces are referenced and the root scripts already include the
required `typecheck`, `test:unit`, `lint`, and `depcruise` gates. Do not add a
dependency, package export, or script for P8 without a proven need.

## 6. Exact Vitest and integration test specification

### 6.1 `apps/token-broker/src/__tests__/break-glass-auth.test.ts`

Add unit tests for:

- initiator accepted only from mTLS/signed-JWT verifier result;
- JSON `operatorId` rejected/unknown even if correct;
- self-approval rejected;
- approver ID mismatch with signed artifact rejected;
- expired/not-yet-valid/revoked approval rejected;
- consumed/replayed nonce rejected;
- action digest mismatch rejected;
- missing/malformed reason rejected, including `0` and `513` code points;
- missing/too-long/regex-invalid ticket rejected;
- auth/approval signatures and artifacts absent from diagnostics; and
- rate/concurrency identity is the verified operator, not a JSON field.

No production or P8 test file may use `any`, `as <type>`, or angle-bracket type
assertions.

### 6.2 `apps/token-broker/src/__tests__/admin-route-middleware.test.ts`

Cover:

- aggregate concurrency across different admin route types;
- saturation `503` and `Retry-After`;
- permit cleanup after success, thrown error, and abort/close;
- per-operator token-bucket isolation;
- global bucket exhaustion;
- `429` and `Retry-After`;
- redacted rate-limit audit; and
- one verified operator cannot fill another operator's bucket.

### 6.3 `apps/token-broker/src/__tests__/admin-dual-control-routes.test.ts`

For each of the five `/internal/v1/admin/*` routes, parameterize:

- self-approval;
- expired/revoked approval;
- missing reason;
- missing ticket;
- invalid ticket syntax;
- caller-supplied `operatorId`;
- pre-mutation audit sink failure; and
- zero custody/provider/store mutation on every rejection.

The audit fault injection assertion is exact:

- HTTP `503`;
- body `{ code: "AUDIT_INTAKE_UNAVAILABLE" }`;
- zero `wrapKey`/`unwrapKey`/`rewrapKey`;
- zero provider call;
- zero custody commit/update/delete;
- zero approval consumption; and
- no `2xx`.

Also assert two audit calls in the successful paths and pre-call ordering
before provider/KMS/mutation.

### 6.4 `apps/token-broker/src/__tests__/service-credential-route.test.ts`

Cover:

- `credentials/service` creation;
- creation with `provider_account_id = NULL`;
- rotation increments generation by exactly one;
- stale `expectedGeneration` yields conflict, not overwrite;
- scope above `allowedScopes` fails before provider call;
- fresh CSPRNG DEK/IV is observable through encryption-boundary spies as
  32-byte and 12-byte material with no reuse;
- canonical seven-field `KeyContext` order/AAD is used;
- access/refresh tokens, DEKs, IVs, ciphertext, and provider account are absent
  from `200` body, thrown errors, audit, and logs; and
- pre-audit failure causes zero upstream and custody calls.

### 6.5 `apps/token-broker/src/__tests__/rewrap-route.test.ts`

Cover:

- batch cap uses frozen config and absolute `1000` ceiling;
- exact deprecated candidate count;
- only successful CAS commits increment `rewrappedCount`;
- CAS mismatch is never overwritten;
- `hasMore` is deterministic;
- no DB transaction spans `rewrapKey`;
- live references and missing evidence produce
  `safeToDeleteAfterUtc: null`;
- a no-reference persisted timestamp plus PITR days produces an exact safe
  timestamp;
- overlapping rewrap returns `409`; and
- success/failure/cancel clears the single-flight guard.

### 6.6 `apps/token-broker/src/__tests__/offboard-route.test.ts`

Cover:

- upstream `revoked` plus complete local purge returns `200` completed;
- upstream `already_revoked` behaves as completed;
- one failed, timed-out, or unsupported grant returns `202` with
  `offboarding_incomplete`;
- local payload/lease/connection rows are purged despite pending upstream;
- a retry row is durably retained for every unresolved grant;
- `hasMore: true` is returned at the offboard batch ceiling;
- no complete-erasure claim is made with pending dependencies;
- raw `principalId`/account/email/ticket description is absent from audit;
- `principalHash` and `auditHmacKeyVersion` are present; and
- audit failure blocks all purge/revocation.

### 6.7 `apps/token-broker/src/__tests__/idle-sweep-route.test.ts`

Cover:

- configured 90-day/default and operator override cutoff;
- `last_used_at_utc`, not update/creation time, determines idle eligibility;
- payload and refresh-lease purge;
- stale connection transition to `expired`;
- at most one dormant batch and one consent batch;
- pending revocation after failed/unsupported upstream;
- redacted HMAC-attributed audit;
- expired `exchanging` rows get `exchange_lease_expired` and verifier purge;
- manual/scheduled shared guard returns `409` on overlap;
- cleanup on failure/cancellation; and
- `{ sweptConnectionsCount, prunedConsentsCount, hasMore }` exact shape.

### 6.8 `apps/token-broker/src/__tests__/pending-revocation-worker.test.ts`

Cover:

- strict bounded `LIMIT`;
- `SKIP LOCKED`/lease ownership;
- `revoked` and `already_revoked` atomically delete;
- failed/timeout/unsupported reschedule;
- deterministic jitter bounds;
- exponential backoff cap;
- max attempts and max age become durable failed/incomplete;
- one invocation never drains a second batch;
- abort leaves retry state;
- decrypt uses the synthetic HMAC AAD identity;
- zero raw token/PII in event or error; and
- stale/mismatched worker lease cannot update/delete.

### 6.9 `apps/token-broker/src/__tests__/start.test.ts`

Extend exact startup tests for:

- all P8 integer defaults and malformed/out-of-range rejection before DB I/O;
- invalid/empty-match ticket regex rejection;
- shared static admin token rejected in production and regulated mode;
- local-only static token accepted as transport gate but not identity;
- invalid custody mode and broker external mode rejected;
- local KMS rejected in regulated production;
- bounded KMS wrapper supplied to seed/route/sweep/worker;
- seed file parsing before readiness;
- worker/scheduler wiring and shutdown abort/close; and
- no startup error canary echo.

### 6.10 `apps/token-broker/src/__tests__/service-credential-seed.test.ts`

Cover:

- valid manifest and secret-reference upsert;
- 64 KiB manifest and 16 KiB secret boundaries;
- malformed JSON and canonical field validation;
- directories, FIFOs, sockets, devices, symlinks, and missing files;
- missing environment variable;
- inline plaintext secret;
- duplicate identities;
- no raw canary in any thrown error, console diagnostic, or audit; and
- seed and live rotation call the same `upsertServiceCredential(...)`.

### 6.11 `apps/token-broker/src/__tests__/database-privileges.test.ts`

Extend the statement-string contract test to require:

- `broker_admin_approval_artifacts`;
- pending retry `SELECT/INSERT/UPDATE/DELETE`;
- approval store `SELECT/INSERT/UPDATE` and no `DELETE`;
- lifecycle column privilege checks;
- forced RLS;
- application-role denial; and
- no private relation omitted from required-relation verification.

### 6.12 `apps/token-broker/src/__tests__/postgres-custody.integration.test.ts`

Extend the real PostgreSQL suite, while preserving its `RUN_PG_TESTS` gate,
with one compound P8 concurrency/fault suite for:

1. provider rotation succeeds, then local CAS fails/crashes;
2. CAS commit succeeds, then broker crashes before HTTP reply and subsequent
   exchange observes the committed generation;
3. refresh lease expires during provider rotation and a stale overwrite is
   fenced;
4. concurrent reconnect callbacks target the same complete identity;
5. stale generation retry cannot overwrite newer state;
6. P8 slot reserved for P9 callback claim winner/loser scenario;
7. P8 slot reserved for P9 terminal failed verifier purge scenario;
8. admin rewrap races live rotation and CAS preserves the new ciphertext.

Do not split scenarios 1-5 and 8 into unrelated suites. P9 must extend the same
compound suite with scenarios 6-7.

Also migrate the broker migration directory twice and assert all P8 DDL,
columns, constraints, forced RLS, role grants, and P8 store operations are
replay-safe.

### 6.13 Runtime/provider/storage tests

Add exact package-local tests:

- `packages/token-broker-runtime/src/__tests__/p8-storage-contracts.type-test.ts`
  for required discriminated interfaces and no public leaks;
- `packages/token-broker-providers/src/__tests__/service-credential-scope.test.ts`
  or extend the existing OAuth provider test to prove scope ceilings;
- `packages/storage-postgres/src/__tests__/p8-lifecycle-custody.test.ts` for
  SQL/CAS/purge/retry behavior; and
- extend
  `packages/storage-postgres/src/tests/__tests__/postgres.integration.test.ts`
  only if needed for OAuth/privilege interactions outside the broker suite.

All new P8 tests must be in `__tests__/` directories and satisfy the zero-`any`
/ zero-assertion rule.

## 7. Search-and-removal checks

Run these before final tests. The expected result is no match unless the command
is an allowlisted history/documentation search.

```sh
# Legacy admin behavior must be gone from production code.
rg -n "authenticateBreakGlass|bearerAuthenticator\\(config\\.breakGlassToken\\)|engine\\.revokeConnection" \
  apps/token-broker/src --glob '!**/__tests__/**'

# Every admin route must be represented by the shared admin builder.
rg -n "/credentials/(revoke|rewrap|service|sweep-idle)|/principals/:principalId/offboard" \
  apps/token-broker/src/main.ts

# P8 production code and new tests must contain no explicit any or type assertions.
rg -n '\bany\b|(?:\bas\b|\<)[[:space:]]*(?:const|[A-Za-z_$][A-Za-z0-9_$<>{}[\],.|& ]*)' \
  apps/token-broker/src \
  packages/token-broker-runtime/src \
  packages/token-broker-providers/src \
  packages/storage-postgres/src \
  --glob '*.ts'

# No forbidden forbidden-source imports crossed the package boundaries.
rg -n 'apps/token-broker|token-broker-providers|storage-postgres/broker|node:pg|from .pg.|express' \
  packages/token-broker-runtime/src packages/token-broker-providers/src

# No KMS network operation may bypass the bounded wrapper in P8 app code.
rg -n '\\.(wrapKey|unwrapKey|rewrapKey|getKeyHealth)\\(' \
  apps/token-broker/src --glob '!**/__tests__/**'

# No pre-existing P8 route may expose secret/account/PII fields in audit payloads.
rg -n 'providerAccountId|entityRef|servicePrincipalId|ticketDescription|approvalArtifact|accessToken|refreshToken|payloadIv|wrappedDek' \
  apps/token-broker/src/*audit*.ts \
  apps/token-broker/src/*offboard*.ts \
  apps/token-broker/src/*sweep*.ts \
  apps/token-broker/src/*service*.ts

# P8 ownership boundary remains broker-only.
rg -n '@ai-crew-suite/storage-postgres/broker' packages plugins apps \
  --glob '!apps/token-broker/src/**' --glob '!**/__tests__/**'
```

For the type-assertion search, inspect every match rather than applying a blind
deletion. Existing unrelated legacy code outside P8 must not be changed. The
intended exit assertion is that all new/edited P8 production code and all new
P8 tests have zero matches. Add exact lint coverage so this cannot regress.

Removal expectations:

- remove inline admin authentication/handlers from `main.ts`;
- remove DB row locking across KMS in `PostgresCredentialStore.rewrapSecret`;
- remove all use of `updated_at_utc` as the idle credential age source after
  `last_used_at_utc` exists;
- remove any caller-generated `operatorId` parsing;
- remove any service-secret return or logging path;
- remove any use of the P7 engine's local-only `revokeConnection(...)` from admin
  composition; and
- remove any `CREATE/DROP/GRANT` broadening not reflected by
  `database-privileges.ts`.

## 8. Step-by-step execution order

Implement in this exact dependency order:

1. Add P8 storage/runtime interfaces and export them from runtime `index.ts`.
2. Add `003_break_glass_and_lifecycle.sql`.
3. Implement the matching `PostgresCredentialStore` and OAuth consent lifecycle
   methods plus privilege verifier updates.
4. Add unit/SQL tests for storage methods and migration replay.
5. Add startup config types/parsers, ticket regex, static-token policy, and
   startup tests.
6. Add operator/approval auth types, approval store implementation, and
   verification tests.
7. Add admin middleware, single flight, audit ordering helper, degradation
   telemetry, route errors, and middleware/ordering tests.
8. Refactor `main.ts` to a shared admin route builder while preserving all P7
   workload routes and fixtures.
9. Implement `credential-rewrap.ts` using short selection and CAS; add route,
   queue, overlap, and concurrency tests.
10. Implement `service-credential.ts` and
    `service-credential-seed.ts`; add service create/rotate/seed tests.
11. Implement `principal-offboarding.ts`, encrypted retry state, and route
    tests.
12. Implement `credential-idle-sweep.ts`, consent pruning, scheduled/manual
    guard, and tests.
13. Implement `pending-revocation-worker.ts`, bounded retry/backoff/terminal
    deletion, and worker tests.
14. Wire all composition and lifecycle timers in `start.ts`, including
    shutdown.
15. Extend the KMS/provider scope tests to all regulated P8 operations.
16. Add the compound real-PostgreSQL race suite and run it when
    `RUN_PG_TESTS=1`.
17. Add the narrow P8 ESLint type-safety coverage; remove all new assertions
    and explicit `any`.
18. Run the focused workspace tests until green, then full P8 exit commands.
19. Run the exact search checks above, architecture checks, and whitespace
    verification.
20. Review `git diff` for only intended P8 files; do not modify P0 fixtures,
    existing docs, package manifests, or later-phase files.

## 9. Exit verification commands

Run from the repository root after implementation:

```sh
corepack yarn workspace @ai-crew-suite/token-broker typecheck
corepack yarn workspace @ai-crew-suite/token-broker test:unit
corepack yarn workspace @ai-crew-suite/token-broker lint
corepack yarn typecheck
corepack yarn test:unit
corepack yarn lint
corepack yarn depcruise
git --no-pager diff --check
```

When PostgreSQL test infrastructure is available, also run:

```sh
RUN_PG_TESTS=1 corepack yarn workspace @ai-crew-suite/token-broker test:unit
```

The implementation is not complete unless:

- every route class proves unconditional distinct-operator dual control;
- every route class proves caller `operatorId` is ignored/rejected and never
  sourced from JSON;
- expired/revoked approvals, reason, ticket, and replay checks pass;
- every route class proves pre-audit failure gives `503
  AUDIT_INTAKE_UNAVAILABLE` with zero mutation;
- all successful mutation classes emit durable pre and terminal records;
- service credential create/rotation is generation-fenced, encrypted with
  fresh 32-byte/12-byte material, and secret-free externally;
- offboard returns completed only for fully verified outcome and otherwise
  `202 offboarding_incomplete`;
- idle sweep is bounded, transitions stale connections to `expired`, and
  prunes expired/stale consents;
- pending retry has bounded batch/backoff/attempt/age and deletes only on
  upstream terminal confirmation;
- P8 package-boundary/type-safety searches pass;
- migration replay, forced RLS, and privilege verification pass; and
- `git diff --check` exits zero.

## 10. P8 definition of done and explicit non-goals

P8 is done only when all implementation and tests above are persistent in the
repository and all exit gates pass.

P8 does not:

- change P0 client fixtures or protocol wire schemas;
- expose a Backstage/browser admin UI;
- move broker custody to `platform-backend`;
- implement P9 OAuth browser routes;
- implement P10 UI;
- remove P11 compatibility exports;
- make WORM acknowledgement equivalent to durable audit intake;
- add package dependencies or new manifest exports by default; or
- claim complete erasure/offboarding while an upstream or local dependency is
  unresolved.
