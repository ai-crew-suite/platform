# `@ai-crew-suite/memory-adapter`

> **Architectural Zone:** Zone C (Adapters) — `ADR-019`
> **Workstream Owner:** W05 (`docs/implementation/05-persistence-memory-rag.md`)

`@ai-crew-suite/memory-adapter` implements the governed long-term memory gateway (`Mem0`), launch-default `pgvector` retrieval adapter, content-addressed `ArtifactSink` offload, and provenance-wrapped context projection primitives for **AI Crew Suite**.

It bridges the portable Zone A storage/memory ports (`@ai-crew-suite/workflow-core`) to PostgreSQL/`pgvector` and `Mem0` while enforcing strict tenant/principal isolation, pre-ingestion redaction, and anti-poisoning promotion gates.

## Responsibilities

- **Governed `Mem0` Memory Gateway (`src/mem0-gateway.ts` — `ADR-006` / `RFC-501`):**
  - Enforces hierarchical scope keys (`tenant:{tenantId}:entity:{kind}:{namespace}/{name}:channel:{channel}:thread:{threadId}:principal:{principalRef}:session:{sessionId}`) so memory reads and writes never cross tenant, catalog-entity, or principal boundaries (`OC1`, `ADR-001`, `ADR-021`).
  - Routes all candidate writes and pre-compaction memory flush extractions through `RedactionEngine` (`ADR-008`), provenance tagging, and `quarantined` / `provisional` staging gates (`O12`, `O13`, `O22`)—holding pre-compaction candidates as `provisional` until post-task stabilization and never promoting one-time answers into standing preferences without explicit user intent.
  - Propagates `AuditLogSink` records on memory promotion, merge, expiration, and right-to-be-forgotten erasure.
- **Launch-Default `pgvector` Retrieval Adapter (`src/pgvector-store.ts` — `ADR-002` / `RFC-500`):**
  - Implements hybrid vector + metadata retrieval backed by PostgreSQL/`pgvector` with mandatory verified `tenantId` and `principalId`/ACL predicates bound before similarity ranking (`WB38`).
  - Wraps all retrieved passages, `Mem0` blocks, and external context snippets in versioned provenance envelopes (`projectionVersion`, `sourceId`, `sourceRevision`) with inbound delimiter escaping (`OC5`).
- **Content-Addressed `ArtifactSink` Offload (`src/artifact-sink.ts` — `ADR-006` / `RFC-501`):**
  - Offloads oversized tool outputs, middle-out truncated stdout/stderr logs (`CDF1`), and large workflow payloads (`512 KiB` warning / `2 MiB` hard boundary) into content-addressed storage with SHA-256 integrity verification and tenant-scoped metadata records.
  - Supports `.checkpoint(name, data?)` business milestone evidence payloads without creating a standalone `CheckpointStore` (`ADR-006` / `REQ-500`).

## Boundary Rules

Per `ADR-002`, `ADR-006`, and `ADR-019`:

- **Zone C Adapter:** Implements Zone A port contracts from `@ai-crew-suite/workflow-core` and consumes database primitives from `@ai-crew-suite/storage-postgres`.
- **No Core Storage Coupling:** Storage clients (`pg`, `pgvector`, `Mem0` SDK) remain strictly inside `@ai-crew-suite/memory-adapter` and `@ai-crew-suite/storage-postgres`—never imported into Zone A (`workflow-core`) or Zone B (`reasoning-core`).
- **Launch Scope Discipline:** Ships `pgvector` as the launch-default vector backend (`ADR-002`); AST/code-graph indexing (`DF-08`) and alternative external vector database drivers remain out of V1 launch scope.
- **Prohibited Dependencies:** Must **not** import `@backstage/*` server DI (`coreServices`), `@temporalio/workflow` sandbox internals, or upward Zone D composition roots (`apps/*`).

## Related Specifications

- **Master Plan:** `docs/implementation/00-IMPLEMENTATION-PLAN.md` (§1, Layer 0 `L0.5`, Workstream `W05`)
- **Workstream Plan:** `docs/implementation/05-persistence-memory-rag.md`
- **Requirements:** `docs/requirements/05-context-memory-and-rag.md` (`REQ-500`-`REQ-540`, excluding deferred `REQ-541`)
- **ADRs & RFCs:** `ADR-001`, `ADR-002`, `ADR-006`, `ADR-008`, `ADR-019`, `ADR-021`; `RFC-004`, `RFC-500`, `RFC-501`
