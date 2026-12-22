# `@ai-crew-suite/plugin-platform-backend`

> **Architectural Zone:** Zone C (Backstage Backend Adapter) — `ADR-019` / `ADR-020`
> **Workstream Owner:** W06 (`docs/implementation/06-backstage-control-plane.md`)

`@ai-crew-suite/plugin-platform-backend` is the **client-only Backstage New Backend System control-plane plugin** for **AI Crew Suite**. It exposes the authenticated REST and Server-Sent Events (SSE) APIs, manages the PostgreSQL `RevisionCatalogStore`, enforces fail-closed authentication and anti-IDOR authorization, dispatches workflow commands through `@temporalio/client`, and serves the closed worker-facing internal API.

Per `SD-02` and `ADR-020`, the Backstage backend **never** embeds a Temporal worker, bundles a Temporal server, or imports workflow handler code.

## Responsibilities

- **Fail-Closed Ingress, `TenantResolver` & Anti-IDOR Enforcement (`src/auth/` — `CD-07` / `ADR-001` / `ADR-021` / `WB37`):**
  - Requires Backstage `httpAuth` and an enabled `PermissionsService` at startup, without `NODE_ENV`-based bypasses, and authorizes every protected route with an action-specific permission.
  - Resolves `TenantRef` server-side via `TenantResolver` (ignoring caller-supplied tenant/user headers or body fields), strips forwarding/identity headers from untrusted peers, and applies tenant-first anti-IDOR lookups (`3.7.PL-06`) before policy evaluation or resource counting.
- **Admission, Advisory Schema Validation & Temporal Client Dispatch (`src/routes/` — `ADR-010` / `ADR-020` / `WB32` / `WB33`):**
  - Validates `POST /runs` inputs against the pinned `DefinitionManifest` JSON Schema (including iterative `__proto__` pre-parse rejection, `WB29`), checks `RevisionCatalogStore` servability against Temporal's live `Current`/`Ramping` Worker Deployment status, persists admission idempotency bindings (`(tenantId, principalId, idempotencyKey)`), and dispatches via `@ai-crew-suite/temporal-adapter/client` (`accepted_locally → dispatching → dispatch_confirmed` / `dispatch_outcome_unknown`).
  - Serves scope-bound `(createdAtUtc, logicalRunId)` keyset `GET /runs` pagination (`cursor_scope_mismatch` on cross-scope cursors, `WB34`), durable human-in-the-loop approval/clarification submissions (`WB35`), Temporal schedules, signed/deduplicated webhook admission (`SD-04`), encrypted artifacts, governed memory, FinOps summaries (`ADR-009`), and operator controls.
  - Persists schedules, webhook deliveries, clarifications, follow-ups, and feedback in PostgreSQL; claims sessions atomically and returns `SESSION_BUSY` with the authorized active run instead of falling back to process-local state.
- **Canonical Transport Errors & Readiness (`REQ-001` / `REQ-004` / `REQ-048`):**
  - Projects every HTTP and SSE failure through one sanitized `PlatformError` envelope and live-probes PostgreSQL persistence plus Temporal readiness. Optional provider/collector outages remain independently degraded.
- **Cross-Process SSE Event Streaming (`ADR-010` / `RFC-006` / `WB24`):**
  - Streams authorized, Lane-2 redacted (`RedactionEngine`) `run_events` from PostgreSQL + `pg_notify` to Run Inspector subscribers with `Last-Event-ID` replay and `sequence_abandoned` boundary signaling.
- **Closed Worker-Facing Internal API & Fixed Extension Points (`ADR-019` / `ADR-020` / `ADR-021`):**
  - Exposes the closed control-plane internal endpoints with a configured shared Bearer credential and a durable audit record for authentication failures. A shared credential is not a verified workload identity; mTLS and signed service JWT verification are not implemented here.
  - Registers **only** the two fixed Backstage extension points (`runtimeStoreExtensionPoint` and `AuditLogSink`, `CD-13` / `ADR-019` / `ADR-020`).

## Ingress configuration

Startup requires a non-blank `aiCrewSuite.tenantId`, an enabled `permission.enabled`,
Backstage `httpAuth` and `PermissionsService`, and an enabled default Backstage
authentication policy. It also requires `aiCrewSuite.internalServiceToken`, a
randomly generated printable credential of at least 32 bytes. For example, generate
one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`
and supply it through a secret manager or environment-backed Backstage config. Do
not commit the generated value. Configure the worker's `internalServiceToken` to
the same value; it sends `Authorization: Bearer <token>`. Length, diversity and
placeholder checks cannot prove randomness, so the credential must come from a
cryptographically secure generator. These requirements apply in every environment.

Configure direct proxy peers through `aiCrewSuite.trustedProxyIps`; forwarding and
identity headers from every other peer are stripped. Webhooks are enabled per
adapter through `aiCrewSuite.webhooks.adapters` entries containing `adapter`,
`principalId`, and a secret-backed 32-byte minimum `secret`. Artifact encryption
requires `AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY` and
`AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY_VERSION` during boot.

### Per-replica rate limiting

An optional in-memory token-bucket guard can be enabled through
`aiCrewSuite.rateLimit`:

```yaml
aiCrewSuite:
  rateLimit:
    enabled: true
    windowSeconds: 60
    maxRequests: 300
    # maxTenantRequests: 10000
    maxBuckets: 10000
```

`enabled` defaults to `false`, but is enabled automatically when both
`maxRequests` and `windowSeconds` are configured. The defaults are 60 seconds,
300 requests per verified principal, and 10,000 retained buckets.
`maxTenantRequests` optionally adds a tenant-wide admission ceiling. Invalid,
non-positive, fractional, or out-of-range values fail plugin startup.

Buckets are keyed exclusively by server-verified tenant and caller identity;
caller-supplied forwarding and identity headers never become rate-limit keys.
The `/readyz` probe and closed worker endpoints are not counted. This is a
lightweight, bounded LRU/swept per-replica guard with zero PostgreSQL or Redis
overhead. Operators running multiple replicas can additionally enforce
cluster-wide limits at their Ingress or API Gateway.

The shared credential authenticates internal HTTP requests only. It is not a
Backstage service principal and cannot by itself authorize a re-consent operation
that requires verified Backstage service credentials. Configure an appropriate
verified identity integration before using that operation.

## Browser OAuth and connection management

The plugin is the browser-facing OAuth front door. It exposes:

- `POST /api/ai-crew-suite/connections/oauth/start`
- `GET | POST /api/ai-crew-suite/connections/oauth/callback`
- `GET /api/ai-crew-suite/connections`
- `POST /api/ai-crew-suite/connections/:connectionId/revoke`
- `POST /api/ai-crew-suite/runs/:runId/reauth/resume`

Local custody mode constructs only public S256 authorization requests and stores
hash-only state plus Backstage-encrypted verifier custody. It requires
`AI_CREW_SUITE_OAUTH_VERIFIER_KEY` as 32 base64url-encoded random bytes. This
process key is dedicated to Backstage OAuth continuation/verifier custody; it
must not reuse artifact encryption, broker DEK/KEK, or KMS material. The broker
remains the only process that receives OAuth token-exchange credentials and
stores access or refresh material.

External-broker mode delegates consent and management to the registered
`ExternalBrokerBundleV1` capabilities. Missing capabilities and unsupported
operations fail explicitly with `UNSUPPORTED_IN_EXTERNAL_BROKER_MODE`; the
Backstage plugin never synthesizes a local broker authorization URL fallback.

## Boundary Rules

Per `SD-02`, `ADR-019`, `ADR-020`, `WB30`, and `3.7.PL-17`:

- **Client-Only Control Plane:** Imports `@ai-crew-suite/temporal-adapter/client` (`@temporalio/client`) ONLY. Must **never** import `@temporalio/worker`, native worker binaries, `@ai-crew-suite/temporal-adapter/worker`, or workflow handler packages (`WB30`).
- **No Custody Store Access:** Must **never** import `@ai-crew-suite/storage-postgres/broker` or `@ai-crew-suite/capability-adapter/broker` (`ADR-015` / `ADR-021`).
- **No Broker Implementation Access:** Must **never** import broker runtime/provider/KMS packages, vendor KMS SDKs, or `apps/token-broker` source. Only public token-broker client contracts and the root storage entrypoint are permitted.
- **Scope Discipline:** Excludes `agentWorkflowExtensionPointRef` (retired by `ADR-020` Q4), embedded workers (`SD-02`), and email ingress (`OOS-15`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 1, Workstream `W06`)
- **Workstream Plan:** `docs/implementation/06-backstage-control-plane.md`
- **Requirements:** `docs/requirements/06-backstage-control-plane.md` (`REQ-600`-`REQ-641`) and `07-nfrs-security-observability.md` (`REQ-003`-`REQ-006`, `REQ-021`, `REQ-038`, `REQ-042`, `REQ-048`)
- **ADRs & RFCs:** `ADR-001`, `ADR-003`, `ADR-007`, `ADR-008`, `ADR-009`, `ADR-010`, `ADR-015`, `ADR-018`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-004`, `RFC-005`, `RFC-006`, `RFC-200`, `RFC-201`, `RFC-400`
