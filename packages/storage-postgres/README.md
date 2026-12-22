# `@ai-crew-suite/storage-postgres`

> **Package:** `@ai-crew-suite/storage-postgres`
> **Architectural Zone:** Zone C (Adapters) — `ADR-019`
> **Workstream Owner:** W05 (`docs/implementation/05-persistence-memory-rag.md`)

`@ai-crew-suite/storage-postgres` implements the greenfield PostgreSQL DDL migrations, tenant-isolated Row-Level Security (RLS) policies, monotonic projection guards, an append-only durable run-event log, and durable store repositories for **AI Crew Suite**.

It binds the portable Zone A persistence ports (`@ai-crew-suite/workflow-core`) to PostgreSQL while enforcing strict multi-tenant boundary isolation (`ADR-001` / `WB38`) and separating general application runtime privileges from `B2` Token Broker credential custody privileges (`ADR-015` / `ADR-021`). `migrate(pool)` applies the ordered, replay-safe SQL files under a PostgreSQL advisory lock; repository operations run in transactions with transaction-local `app.tenant_id` scope.

Application artifact writes use AES-256-GCM with tenant-derived keys. Boot requires
`AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY` (base64-encoded 32-byte key) and
`AI_CREW_SUITE_ARTIFACT_ACTIVE_KEY_VERSION`. Retired versions may be supplied as
a JSON object in `AI_CREW_SUITE_ARTIFACT_RETIRED_KEYS_JSON`; writes never use a
retired key.

The root storage entrypoint also owns the Backstage OAuth consent state machine.
`PostgresOAuthConsentFlowStore` persists only state hashes and opaque bounded
verifier ciphertext, atomically enforces the per-principal pending-consent
ceiling, and purges ciphertext on completed or failed terminal transitions. It
does not own a cipher key, KMS adapter, plaintext verifier, or broker credential
payload.

## Responsibilities

- **Greenfield PostgreSQL DDL & RLS Migrations (`migrations/` — Layer 0 `L0.6`):**
  - Defines schema migrations for runs, admission idempotency bindings, hierarchical sessions/compaction checkpoints, `run_events`, content-addressed artifact metadata, revision catalog entries, FinOps append-only ledger reservations/settlements, durable audit log records, and broker-private credential custody tables.
  - Enforces `tenant_id NOT NULL` (without defaults), tenant-scoped composite foreign keys and unique constraints, PostgreSQL RLS read/write policies verified under non-owner roles without `BYPASSRLS` (`WB38`), and tenant-leading composite indexes (e.g., `(tenant_id, run_id, seq)`).
  - Enforces database-level append-only protections for audit, FinOps ledger, milestones, and `run_events` tables, plus monotonic state-transition triggers on run and compaction projections (`already_terminal`, `stale_physical_run`, `late_unreconciled_fact`, `REQ-209`, `REQ-508`). Audit WORM receipts can be attached once without changing canonical audit evidence.
- **Application Runtime Store Repositories (`src/index.ts` — `ADR-006` / `ADR-009` / `ADR-010` / `ADR-020`):**
  - Implements `RunStore` (preserving separation between application-owned admission/approval fields and Temporal-reconcilable execution fields, plus `.checkpoint()` business milestones—with no standalone `CheckpointStore`), `SessionStore` (unified `tenant:entity:channel:thread:principal:session` tuple fencing, `OC1`), `FinOpsLedgerStore` (atomic `reserveMany` / `settle` / `release` with decimal-safe arithmetic), `RevisionCatalogStore`, and `AuditLogSink` (durable intake distinct from WORM archive confirmation `worm_protected`).
  - Registers a fail-closed persistence boot gate for connectivity, required
    extensions/tables, all canonical stores, and complete schema upcaster chains.
  - Persists directed-tree transcript entries and principal-scoped full-text
    search rows, and requires verified audit actor attribution.
- **Durable `run_events` log (`src/index.ts` — `ADR-010`):**
  - Persists caller-assigned contiguous per-run sequences `(tenant_id, run_id, seq)` and provides ordered tenant/run cursor reads. Sequence assignment, live fan-out, and `pg_notify` are not implemented by this persistence slice.
- **Broker-Only Credential Custody Repository (`src/broker.ts` — `ADR-015` / `ADR-021`):**
  - Implements `CredentialStore` (`connections` metadata separated from `credential_payloads` AEAD ciphertext, optimistic CAS `generation` rotation, and cross-replica `advanceCredentialGenerationFence`), accessible **exclusively** by the `B2` Token Broker database role.

## Package Entrypoints & Boundary Rules

Per `ADR-015`, `ADR-019`, and `ADR-021`:

| Entrypoint | Consumer | Allowed Database Privileges |
| :--- | :--- | :--- |
| `@ai-crew-suite/storage-postgres` | `plugins/platform-backend`, `apps/execution-worker` (Zone D) | App runtime role (`NO BYPASSRLS`): read/write to application tables subject to RLS; **zero `SELECT`/`INSERT`/`UPDATE` grants** on `credential_payloads`. |
| `@ai-crew-suite/storage-postgres/broker` | `apps/token-broker` (Zone D, B2 workload) | Broker custody role (`NO BYPASSRLS`): exclusive access to `credential_payloads` and `connections` custody mutations. |

Construct application repositories from a `pg.Pool` using the package root exports. Import `PostgresCredentialStore` only from `@ai-crew-suite/storage-postgres/broker`; its serialized opaque ciphertext/key-reference fields preserve the SQL AEAD components while the application runtime has no database privileges on ciphertext.

### Prohibited Dependencies

- Must **not** be imported into Zone A (`workflow-core`), Zone B (`reasoning-core`), or the V8 Temporal workflow sandbox (`@ai-crew-suite/temporal-adapter/workflow`, `WB30`).
- Must **not** import `@backstage/*` server DI (`coreServices`) or upward Zone D composition roots (`apps/*`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.5`-`L0.6`, Workstream `W05`)
- **Workstream Plan:** `docs/implementation/05-persistence-memory-rag.md`
- **Requirements:** `docs/requirements/05-context-memory-and-rag.md` (`REQ-500`-`REQ-540`) and `07-nfrs-security-observability.md` (`REQ-007`-`REQ-009`, `REQ-012`-`REQ-013`, `REQ-019`-`REQ-020`, `REQ-029`-`REQ-030`, `REQ-045`, `REQ-047`)
- **ADRs & RFCs:** `ADR-001`, `ADR-006`, `ADR-008`, `ADR-009`, `ADR-010`, `ADR-015`, `ADR-019`, `ADR-020`, `ADR-021`; `RFC-004`, `RFC-005`, `RFC-006`, `RFC-201`, `RFC-501`
