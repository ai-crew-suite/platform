# ADR-002: Vector Storage and RAG Architecture

- **Status:** Accepted
- **Date:** 2026-12-01
- **Originating Subsystem:** 05 Context, Memory & RAG
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs / Security / Observability
- **Source RFCs:** [RFC-500](../rfc/RFC-500-vector-stores-and-large-output-inspection.md)
- **Related Candidates:** **CF-06** (resolves); **BD-02** (vector-backend dimension only; the remaining state and memory lifecycle boundary stays open); **SD-03** (consumed as resolved PostgreSQL governed memory launch scope); **SD-17** (source-code / AST / code-graph indexing dimension only, deferred by **DF-08**; SD-17 itself resolved 2026-12-04 via DF-23 / DF-24 / DF-25)
- **Dependent REQ IDs:** REQ-126, REQ-308, REQ-525–REQ-532, REQ-539, REQ-541
- **Supersedes:** None

## Context

CF-06 recorded two incompatible vector-storage directions: Qdrant as the primary production backend behind `@vectorstores/*`, and convergence on PostgreSQL with `pgvector` alongside Backstage and Temporal. SD-03 independently settled that PostgreSQL governed memory is a required launch dependency for governed cross-run memory, but it did not make PostgreSQL governed memory a general-purpose document vector API or select the backend for author-defined vector operations.

Discovery also distinguishes exact Backstage Catalog relationships from approximate semantic retrieval, requires all vector access to be tenant-isolated under ADR-001 and RFC-201, and prohibits non-deterministic I/O inside Temporal workflow code. Large logs, documents, and tool outputs introduce a second boundary: ranking relevant chunks is useful at launch, but putting the source payload or an unbounded result into Temporal history would violate payload and history-size constraints.

The decision therefore covers storage ownership, the default driver and its pluggability, the fluent execution boundary, and the consumer side of large-output claim-check inspection. It does not decide Temporal checkpoint authority, `SessionStore` or `CheckpointStore` placement, PostgreSQL governed memory's memory taxonomy, or `ArtifactStore` persistence and retention internals.

## Decision

1. **Separate governed memory from general vector storage.** PostgreSQL governed memory owns governed cross-run user / agent memory under SD-03. A dedicated `@vectorstores` abstraction owns document RAG, author-defined workflow vector operations, and large-output inspection. These paths MUST use separate logical collections or tables even when they share a physical database cluster. `@vectorstores` MUST NOT mutate PostgreSQL governed memory-managed collections, and PostgreSQL governed memory MUST NOT become the public API for arbitrary workflow vector operations. Exact structured entity and relationship lookups continue through direct Backstage Catalog APIs rather than vector similarity.

2. **Make PostgreSQL the launch default without removing the driver seam.** `@vectorstores` is a core launch dependency and defines the portable service and driver contracts. `@vectorstores/postgres`, using `pgvector`, is the default launch driver so the standard deployment converges on PostgreSQL alongside Backstage and Temporal. Drivers remain pluggable behind the same contract; Qdrant and other backends MAY be supplied without changing workflow definitions or the core API. No workflow may import a concrete driver, read driver credentials, or select a backend by vendor-specific client type. The historical `@vectorstores/pgvector` and `@vectorstores/core` names in discovery are superseded for this contract by `@vectorstores/postgres` and `@vectorstores`, respectively.

3. **Enforce tenancy below the API surface.** Every operation, collection, table, index, and query carries the verified `tenantId` from the bound run or caller. Author-supplied metadata, model output, and claim-check contents cannot establish or widen tenancy. PostgreSQL deployments MUST enforce isolation through Row-Level Security or mandatory tenant-first composite partitioning, with tenant-first composite keys and explicit tenant predicates in either profile. Missing, empty, spoofed, or cross-boundary scope fails closed. Other drivers MUST provide an equivalent mandatory isolation mechanism; an unscoped compatibility mode is prohibited.

4. **Compile fluent vector operations to Temporal Activities.** `.vectorSearch()` and `.vectorUpsert()` target logical named stores and embedding profiles and compile to Graph IR nodes. Embedding generation, author input projection, driver access, and vector I/O execute inside the Temporal Activity boundary in dedicated workers, never during workflow replay or inline in deterministic workflow code. Search returns only bounded top-k chunks. Upsert uses the stable operation identity and retry/idempotency rules of RFC-002 so Activity retries cannot silently duplicate logical writes.

5. **Use claim-check inspection for large outputs.** The large-output inspection Activity accepts either bounded inline text or an opaque `ArtifactRef`. Producers MUST offload oversized values before enqueueing a Temporal Activity; receiving a large inline payload inside an Activity is already too late to protect history. The Activity resolves artifacts through the tenant-authorized ArtifactStore reader, performs chunking, embedding, indexing, and ranking inside the Activity, and returns only bounded top-k chunks with provenance. The upcoming Proposed RFC #5 owns ArtifactStore persistence, blob encryption, claim-check issue/resolution, offload thresholds, TTL/retention, and garbage collection; no separate Blob/Artifact RFC is required.

6. **Preserve deferred ingestion seams without shipping the pipelines.** Catalog/TechDocs semantic indexing and RAG are deferred by DF-07. Repository, AST, and code-graph semantic indexing are deferred by DF-08, narrowing only that dimension of SD-17. `@vectorstores` MUST retain logical collection binding, versioned embedding/chunker metadata, source provenance, content hashes, and extensible metadata filters so those ingestion pipelines can be added without replacing the core API. Direct Catalog lookups and explicitly referenced document reads are not semantic indexing and are not prohibited by these deferrals.

7. **Exclude semantic tool routing.** Embedding-based tool clustering, virtual tool-cluster expansion, and vector pre-filtering of capability registries are permanently out of scope under OOS-04. Deterministic authorization, allow-lists, capability requirements, and registry negotiation remain the tool-selection boundary. This exclusion does not defer tool clustering and creates no post-launch commitment.

The normative API, PostgreSQL schema, Activity behavior, inspection envelope, failure handling, and verification requirements are defined by RFC-500.

## Alternatives Considered

1. **Qdrant as the mandatory primary production backend** — Provides a purpose-built vector engine and avoids putting vector load into PostgreSQL. Rejected as the launch default because it adds another stateful production system, backup/restore path, tenant-isolation implementation, and operational skill set when Backstage and Temporal already standardize on PostgreSQL. Qdrant remains a valid pluggable driver choice rather than a prohibited backend.

2. **Delegate all vector workloads to PostgreSQL governed memory's configured vector store** — Would minimize visible abstractions and reuse SD-03's dependency. Rejected because PostgreSQL governed memory is a governed memory orchestration layer with managed schemas and fact-tracking behavior, not a general vector ORM for arbitrary documents, author-controlled upserts, or ephemeral output ranking. Direct mutation of PostgreSQL governed memory collections would corrupt its lifecycle assumptions and blur memory and document retention policies.

3. **Use Backstage Search for every retrieval need** — Would avoid a new vector service for Catalog/TechDocs search. Rejected because it cannot provide the required author-defined named-store upsert API or general large-output ranking contract, and exact Catalog traversal is already served better by direct Catalog APIs. Catalog/TechDocs semantic indexing is independently deferred by DF-07.

4. **Inline large-output text in Temporal inputs and outputs** — Simplifies the Activity API and avoids an artifact read. Rejected because Temporal persists those values in history, so chunking after receipt cannot prevent payload and history growth. Inline input remains supported only when it is already within configured bounds; all other inputs use the claim-check path.

5. **Add a standalone artifact/blob RFC now** — Would separate artifact mechanics from inspection, but duplicate the execution-state lifecycle RFC's ownership of checkpoints, payload references, retention, and storage authority. Rejected; Proposed RFC #5 explicitly incorporates ArtifactStore and blob claim-check persistence while RFC-500 fixes only the inspection consumer contract.

## Consequences

- Standard launch installations need PostgreSQL with `pgvector`; Qdrant is no longer the presumed production default. Alternative drivers must pass the same tenant, search, upsert, retry, and bounded-result contract tests.
- Subsystem 01 owns the fluent authoring and Graph IR shapes; subsystem 02 owns Activity scheduling, deterministic operation identity, replay tests, and result bounds; subsystem 05 owns the vector service, default driver, collection schema, and embedding lifecycle; subsystem 04 supplies large tool-output references; subsystem 06 owns validated registration/configuration; subsystem 07 owns tenant-isolation and secret/payload-leak verification.
- Embedding and vector work adds Activity latency and provider cost. These costs are observable and budgeted at the Activity boundary, not hidden in workflow replay. Retry policies must avoid repeated logical writes, and embedding dimensions/profiles must be validated before persistence or query.
- PostgreSQL migrations, RLS/partition provisioning, HNSW query behavior, index rebuilds, embedding-model changes, and tenant-partition lifecycle become launch operational concerns. Vector indexes are derived retrieval data and never replace authoritative source content or Catalog truth.
- Large-output inspection returns selected evidence, not a durable memory write and not the whole source artifact. Derived inspection indexes are tenant/run-scoped and cannot be promoted into PostgreSQL governed memory implicitly.
- Requirements for DF-07 and DF-08 must not be drafted as launch work, but the metadata and collection hooks in RFC-500 are launch constraints. OOS-04 must not be reintroduced as an optimization in another subsystem.
- BD-02 remains open for execution-state authority, checkpoint/session stores, PostgreSQL governed memory lifecycle, and ArtifactStore. CF-07 remains open. SD-17 was open at ADR drafting (organizational knowledge promotion, self-healing memory, consolidation workflows, learned defaults); it was resolved 2026-12-04 via the V1 governed feedback/suppression baseline plus DF-23 / DF-24 / DF-25 — only AST/code-graph indexing is settled by DF-08 here.

## Sources

- `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md` — normative vector-store, Activity, PostgreSQL, and inspection contracts
- `docs/requirements/RELEASE-SCOPE.md` — CF-06, 3.5.UR-02, BD-02, SD-03, SD-17, DF-07, DF-08, and OOS-04
- `docs/adr/ADR-001-single-organization-tenancy.md` — required administrative tenant boundary and storage isolation
- `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent API Vector Store & RAG Primitives; §Stale `ONBOARDING.md` API Reconciliation & Canonical Authoring Invariants
- `docs/discovery/02-durable-execution-engine.md` — §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads; §Temporal Payload Codec Encryption, Failure Converter & Codec Server Governance; §`GenericAgentOrchestrator` Temporal Workflow Execution Loop
- `docs/discovery/04-tool-and-capability-registry.md` — §Tool Output Projection, `ArtifactSink` Offloading & RBAC-Scoped Caching; §Distillation Subagent Capabilities & Raw Artifact Offloading; §Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling)
- `docs/discovery/05-context-memory-and-rag.md` — §Vector Store Connection Sharing & Collection Isolation (PostgreSQL governed memory vs. RAG); §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`); §Converged Storage Substrate; §PostgreSQL governed memory Integration Architecture & Taxonomy Mapping; §Oversized Tool Output Offloading; §Structured Catalog Graph Queries vs. Unstructured Vector RAG
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — portable ports and adapter composition boundaries
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — Activity placement, retry ownership, stable operation identity, and `ArtifactRef` result convention
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated-worker composition and inline-or-reference payload convention
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted tenant/principal inputs and resource-scoped access checks

