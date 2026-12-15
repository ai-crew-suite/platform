# ADR-022: Direct PostgreSQL Driver (`node-postgres`) Over Backstage `DatabaseManager`

- **Status:** Accepted
- **Date:** 2026-12-14
- **Originating Subsystem:** 05 Context, Memory & RAG
- **Impacted Subsystems:** 02 Durable Execution Engine, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 Cross-Cutting NFRs/Security/Observability
- **Source RFCs:** None (direct decision)
- **Related Candidates:** SD-02; ADR-001; ADR-002; ADR-006; ADR-015; ADR-020; ADR-021
- **Dependent REQ IDs:** REQ-500, REQ-508
- **Supersedes:** None

## Context

**AI Crew Suite** consists of three distinct server-side workloads that read and write shared relational, vector (`pgvector`), audit, and credential-custody state in PostgreSQL:

1. The Backstage control-plane backend plugin (`@ai-crew-suite/plugin-platform-backend`).
2. The standalone out-of-process Temporal execution worker (`@ai-crew-suite/execution-worker`, required by `SD-02` and `ADR-020`).
3. The isolated `B2` Token Broker sidecar (`@ai-crew-suite/token-broker`, required by `ADR-015` and `ADR-021`).

In standard Backstage backend plugins, persistence is provisioned through Backstage's `coreServices.database` (`DatabaseManager`), which creates a plugin-owned logical database or schema per plugin, injects a Knex query builder instance via Backstage Dependency Injection, and runs migrations as the table owner.

Applying Backstage's `DatabaseManager` and Knex model to **AI Crew Suite** conflicts with our core topology and security invariants:

- **Out-of-process runtimes have zero Backstage server coupling (`SD-02` / `ADR-020`):** `execution-worker` and `token-broker` are standalone containers that must never import `@backstage/backend-defaults` or `coreServices`.
- **Database-level Row-Level Security (RLS) requires non-owner runtime roles (`ADR-001`):** Every repository operation executes inside a transaction setting `SET LOCAL app.tenant_id` under a non-superuser role without `BYPASSRLS`. Table-owner connections provisioned by `DatabaseManager` implicitly bypass PostgreSQL RLS policies unless `FORCE ROW LEVEL SECURITY` is maintained on every relation.
- **Asymmetric privilege separation between application runtimes and credential custody (`ADR-015` / `ADR-021`):** General application runtimes (`platform-backend` and `execution-worker`) must hold zero `SELECT`, `INSERT`, or `UPDATE` SQL grants on `credential_payloads`, whereas `token-broker` connects under a restricted `token_broker` custody role. Backstage's single-role-per-plugin `DatabaseManager` cannot model split-privilege roles over a shared schema.
- **PostgreSQL-native capabilities (`ADR-002` / `ADR-010`):** Advisory-lock migrations (`pg_advisory_lock`), `pgvector` similarity operators, monotonic state-transition triggers, and `LISTEN`/`NOTIFY` (`pg_notify`) require direct control over checked-out PostgreSQL session clients.

## Decision

**AI Crew Suite** manages PostgreSQL directly through a shared, framework-agnostic persistence library (`@ai-crew-suite/storage-postgres`, consolidating into `@ai-crew-suite/db`) built on `node-postgres` (`pg.Pool`), rather than using Backstage's `DatabaseManager` or Knex:

1. **Direct Connection String & Pool Ownership:** Each deployable runtime (`platform-backend` via Backstage config `aiCrewSuite.postgres.connectionString`, `execution-worker` via `AI_CREW_SUITE_POSTGRES_CONNECTION_STRING`, and `token-broker` via its custody connection string) constructs and owns its own `pg.Pool` lifecycle and registers graceful shutdown hooks with its host runtime.
2. **Transaction-Scoped RLS Enforcement (`inTenantTransaction`):** All tenant-scoped queries check out a dedicated `PgClient` from the pool, open an explicit SQL transaction, bind `SET LOCAL app.tenant_id`, execute parameterized SQL statements, and commit or roll back before releasing the client back to the pool.
3. **Asymmetric Role & Subpath Isolation:** The persistence library exposes two distinct package entrypoints mapped to least-privilege PostgreSQL roles (`NO BYPASSRLS`):
   - The root entrypoint (`@ai-crew-suite/storage-postgres`) for `platform-backend` and `execution-worker`, connecting with the `app_runtime` database role (zero grants on `credential_payloads`).
   - The broker-only entrypoint (`@ai-crew-suite/storage-postgres/broker`) consumed exclusively by `token-broker`, connecting with the `token_broker` custody role.
4. **Advisory-Locked Replay-Safe Migrations:** Schema DDL, RLS policies, and monotonic state-transition triggers are applied via `migrate(pool)` using ordered SQL migration files guarded by a PostgreSQL advisory lock (`pg_advisory_lock`) executed under a migration/owner role separately from runtime roles.
5. **Backstage Control Plane Exposure Boundary:** `@ai-crew-suite/plugin-platform-backend` encapsulates the persistence library as a private implementation detail and exposes only authenticated, tenant-scoped domain REST/SSE endpoints—never generic SQL or table CRUD endpoints.

## Alternatives Considered

1. **Use Backstage `coreServices.database` (`DatabaseManager`) and Knex inside `plugin-platform-backend`, exposing CRUD/RPC endpoints to `execution-worker` and `token-broker`** — Rejected. Routing every run-state update, `run_events` append, artifact metadata write, and FinOps ledger reservation from `execution-worker` over HTTP through Backstage turns the control plane into a high-latency synchronous data bottleneck, couples worker availability to Backstage pod availability, and breaks `token-broker` custody isolation by giving Backstage database ownership over `credential_payloads`.
2. **Use Backstage `DatabaseManager` for `plugin-platform-backend` while maintaining a separate `pg.Pool` library for `execution-worker` and `token-broker`** — Rejected. Maintaining two database abstraction layers (Knex + `DatabaseManager` in Backstage alongside `node-postgres` in workers) over the same PostgreSQL tables creates migration drift, duplicates repository and RLS transaction logic, and risks table-owner RLS bypasses on connections managed by Backstage.
3. **Adopt a heavier ORM (Prisma, TypeORM, or Drizzle) on top of `node-postgres`** — Rejected. ORM query abstractions add bundle weight and code-generation steps while offering little value over parameterized SQL for PostgreSQL-specific `SET LOCAL` RLS transactions, `pgvector` distance operators, advisory locks, and `pg_notify` channels.

## Consequences

- **Deployment & Operations:** Operators must provision a PostgreSQL instance with separate `migration_owner`, `app_runtime`, and `token_broker` database roles and supply explicit connection strings to Backstage (`aiCrewSuite.postgres.connectionString`), `execution-worker`, and `token-broker` rather than relying on Backstage's automatic per-plugin database provisioning.
- **No Multi-Dialect Portability:** Because the persistence layer relies directly on PostgreSQL RLS, triggers, `pgvector`, and `pg_notify`, SQLite or MySQL backends are unsupported even for local development (local development runs against a containerized PostgreSQL instance).
- **Portability & Reuse:** `RunStore`, `SessionStore`, `ArtifactSink`, `FinOpsLedgerStore`, `AuditLogSink`, `PgVectorStore`, and `GovernedMemoryStore` remain 100% shared across `platform-backend` and `execution-worker` with identical transaction, redaction, and RLS guarantees.

## Sources

- `packages/storage-postgres/README.md` — §Package Entrypoints & Boundary Rules
- `plugins/platform-backend/src/plugin.ts` — PostgreSQL pool lifecycle and store composition root
- `apps/execution-worker/src/start.ts` — Standalone worker PostgreSQL pool initialization
- `docs/adr/ADR-001-single-organization-tenancy.md` — Multi-tenant RLS isolation requirements
- `docs/adr/ADR-015-token-broker-custody-and-pluggable-credential-exchange.md` — Credential custody separation
- `docs/adr/ADR-020-control-plane-and-worker-topology.md` — Out-of-process worker topology (`SD-02`)