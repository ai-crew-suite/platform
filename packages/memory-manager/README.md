# `@ai-crew-suite/memory-manager`

> **Architectural Zone:** Zone C (Adapters) — `ADR-019`
> **Workstream Owner:** W05 (`docs/implementation/05-persistence-memory-rag.md`)

`@ai-crew-suite/memory-manager` implements the self-contained PostgreSQL-backed governed memory manager for **AI Crew Suite**. It combines canonical candidate persistence, `pgvector` retrieval, and provenance-wrapped context projection.

It bridges the portable Zone A storage/memory ports (`@ai-crew-suite/workflow-core`) to PostgreSQL/`pgvector` while enforcing strict tenant/principal isolation, RLS transactions, pre-ingestion redaction, anti-poisoning promotion gates, optimistic revision CAS, and audit/tombstone erasure.

## Responsibilities

- **Governed PostgreSQL Memory Store (`src/memory-store.ts` — `ADR-006` / `RFC-501`):**
  - Enforces hierarchical scope keys (`tenant:{tenantId}:entity:{kind}:{namespace}/{name}:channel:{channel}:thread:{threadId}:principal:{principalRef}:session:{sessionId}`) so memory reads and writes never cross tenant, catalog-entity, or principal boundaries (`OC1`, `ADR-001`, `ADR-021`).
  - Persists canonical memory candidates and optimistic revisions in
    PostgreSQL and routes all writes through `RedactionEngine` (`ADR-008`),
    provenance tagging, and `quarantined` / `provisional` staging gates.
  - Propagates `AuditLogSink` records on memory promotion, merge, expiration, and right-to-be-forgotten erasure.
  - Uses PostgreSQL `memory_candidates` as the canonical record and derived `pgvector` chunks as indexes, with no external memory synchronization service.
- **Launch-Default `pgvector` Retrieval Adapter (`src/pgvector-store.ts` — `ADR-002` / `RFC-500`):**
  - Implements vector retrieval backed by PostgreSQL/`pgvector` with mandatory
    verified tenant and principal/ACL predicates, immutable embedding profiles,
    bounded top-k, and atomic stale-chunk replacement.
  - Wraps all retrieved passages and external context snippets in versioned provenance envelopes (`projectionVersion`, `sourceId`, `sourceRevision`) with inbound delimiter escaping (`OC5`).
- **Canonical rebuild and embedding ports (`src/rebuild.ts`, `@ai-crew-suite/workflow-core`):**
  - `CanonicalMemoryRebuildOrchestrator` rebuilds derived indexes from canonical PostgreSQL memory rows; it never imports an embedding SDK or model provider.
  - `EmbeddingProvider` is the provider-neutral batch embedding port. Implementations supply `profileId`, `modelId`, and `dimensions`, validate profile compatibility, and receive optional tenant/run/operation governance context.
  - `PgVectorStore` validates every vector against the collection's immutable profile before upsert or retrieval.

## Architecture

- `GovernedMemoryStore` owns canonical memory staging, promotion, revision, erasure, and exact-scope retrieval.
- `PgVectorStore` owns only PostgreSQL/`pgvector` derived-index storage and authorized vector retrieval.
- `RetrievalOutputInspector` is the shared provenance and redaction envelope applied to governed memory and vector retrieval results.
- `CanonicalMemoryRebuildOrchestrator` coordinates rebuilds of derived `pgvector` indexes and rejects incompatible or malformed embedding profiles.
- The provider adapter package is the only layer that binds an SDK/model implementation to `EmbeddingProvider`; `memory-manager` consumes only the workflow-core port.
## Boundary Rules

Per `ADR-002`, `ADR-006`, and `ADR-019`:

- **Zone C Adapter:** Implements Zone A port contracts from `@ai-crew-suite/workflow-core` and consumes database primitives from `@ai-crew-suite/storage-postgres`.
- **Embedding Boundary:** `memory-manager` imports `EmbeddingProvider` types only from `@ai-crew-suite/workflow-core`; provider SDK/model packages and adapter implementations remain outside this package.
- **No Core Storage Coupling:** PostgreSQL and `pgvector` clients remain inside `@ai-crew-suite/memory-manager` and `@ai-crew-suite/storage-postgres`—never imported into Zone A (`workflow-core`) or Zone B (`reasoning-core`).
- **Launch Scope Discipline:** Ships `pgvector` as the launch-default vector backend (`ADR-002`); AST/code-graph indexing (`DF-08`) and alternative external vector database drivers remain out of V1 launch scope.
- **Prohibited Dependencies:** Must **not** import `@backstage/*` server DI (`coreServices`), `@temporalio/workflow` sandbox internals, or upward Zone D composition roots (`apps/*`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.5`, Workstream `W05`)
- **Workstream Plan:** `docs/implementation/05-persistence-memory-rag.md`
- **Requirements:** `docs/requirements/05-context-memory-and-rag.md` (`REQ-500`-`REQ-540`, excluding deferred `REQ-541`)
- **ADRs & RFCs:** `ADR-001`, `ADR-002`, `ADR-006`, `ADR-008`, `ADR-019`, `ADR-021`; `RFC-004`, `RFC-500`, `RFC-501`
