# RFC-500: Vector Stores and Large-Output Inspection

- **Status:** Accepted → ADR-002
- **RFC ID:** `RFC-500`
- **Originating Subsystem:** 05 Context, Memory & RAG
- **Impacted Subsystems:** 01 Workflow Authoring SDK, 02 Durable Execution Engine, 03 Agent Reasoning Runtime, 04 Tool & Capability Registry, 05 Context, Memory & RAG, 06 Backstage Control Plane, 07 NFRs/Security/Observability
- **Related Candidates:** **CF-06** (resolves); **BD-02** (vector-backend placement only; all other state/memory lifecycle questions remain open); **SD-03** (consumed as resolved); **SD-17** (source-code indexing dimension resolved to **DF-08** only); **SD-22** (tool-clustering dimension resolved to **OOS-04** only). Consumes **ADR-001**, **RFC-001**, **RFC-002**, **RFC-200**, and **RFC-201**. Does not resolve **CF-07**.
- **Related Capability Map IDs:** `3.5.UR-02` (resolves), `3.5.PL-03`, `3.5.PL-04`, `3.5.PL-05` (defers through DF-07), `3.5.PL-06` (direct lookup boundary only), `3.5.UR-06` (defers through DF-08), `3.6.PL-17` (defers through DF-07), `3.4.UR-10` (excludes through OOS-04); constrains the vector-inspection portions of `3.2.PL-11` and `3.4.PL-02`.
- **Dependent REQ IDs:** REQ-126, REQ-211, REQ-308, REQ-310, REQ-329, REQ-510–REQ-512, REQ-523, REQ-525–REQ-532, REQ-539, REQ-541, REQ-633
- **Target ADR(s):** [ADR-002](../adr/ADR-002-vector-storage-and-rag-architecture.md)

## 1. Problem Statement & Constraints

### 1.1 Resolution

CF-06 is resolved by ADR-002 and this RFC. The platform separates PostgreSQL governed memory-backed governed long-term memory from a dedicated vector-store abstraction, makes `@vectorstores/postgres` (`pgvector`) the default launch driver, and preserves driver portability. This RFC is normative for the contracts it specifies; it does not reopen the Qdrant-versus-PostgreSQL default or PostgreSQL governed memory's settled launch role.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** in this document are normative. TypeScript and SQL blocks define contract shape; concrete source-file layout remains an implementation concern under CD-03.

### 1.2 Non-negotiable invariants

| Reference | Required constraint |
| :-- | :-- |
| CD-04, RFC-002 | Deterministic workflow code performs no vector, embedding, artifact, database, or network I/O. Vector operations execute as Temporal Activities with explicit retry and idempotency behavior. |
| CD-05, RFC-200 | Fluent calls compile to serializable Graph IR plus pinned handlers. Live driver clients and author closures are not serialized into Graph IR or the workflow bundle. |
| CD-08 | Raw credentials and unbounded sensitive payloads never enter workflow state or Temporal history. Only opaque references cross that boundary. |
| ADR-001, RFC-201 | `tenantId` is required, non-empty, opaque, and resolved from the trusted run/caller binding. Every vector and artifact access enforces it fail-closed. |
| SD-03 | PostgreSQL governed memory is a core launch dependency for governed cross-run user/agent memory. Choosing `@vectorstores` for other vector workloads does not remove or replace PostgreSQL governed memory. |
| CD-13 | An in-memory `SimpleVectorStore` is development/test-only and is never a production fallback. |
| DF-06 | Driver configuration and credential lookup remain behind the approved configuration/client-factory seam; this RFC does not adopt Backstage's experimental Connections framework. |

### 1.3 Ownership boundary

| Capability | Canonical owner and launch disposition |
| :-- | :-- |
| Governed cross-run user/agent memory | **PostgreSQL governed memory**, under SD-03 and the upcoming state/memory lifecycle RFC. Its managed collections are not general `@vectorstores` collections. |
| Document RAG and author-defined vector search/upsert | **`@vectorstores`**, with `@vectorstores/postgres` as the default launch driver. |
| Large-output semantic inspection | **`@vectorstores`** inside a Temporal Activity, consuming bounded inline text or an `ArtifactRef`. |
| Exact entity, ownership, and relationship lookup | **Direct Backstage Catalog APIs**. Vector similarity is not a substitute for structured truth. |
| Artifact bytes, metadata, encryption, claim-check issue/resolution, offload thresholds, TTL, retention, and garbage collection | **Upcoming Proposed RFC #5: Execution state, resume, and memory lifecycle**, through its `ArtifactStore` contract. This RFC defines only the inspection consumer boundary. |
| Catalog/TechDocs semantic indexing and RAG | **DF-07**, deferred post-launch; only collection/metadata seams are required now. |
| Repository/AST/code-graph semantic indexing | **DF-08**, deferred post-launch; this settles that dimension of SD-17 (SD-17 itself resolved 2026-12-04; see DF-23 / DF-24 / DF-25). |
| Semantic tool clustering or vector pre-filtering of tool registries | **OOS-04**, permanently out of scope. |

### 1.4 Scope limits

This RFC does not choose SessionStore or CheckpointStore storage, decide checkpoint authority, reconcile memory taxonomies (CF-07), define PostgreSQL governed memory's internal vector driver, design Catalog/TechDocs ingestion pipelines, or create a separate Blob/Artifact RFC. The upcoming Proposed RFC #5 owns `ArtifactStore` and blob claim-check persistence and consumes the minimal reference contract below.

## 2. Proposed Architecture & Shared Contracts

> This section is normative following acceptance into ADR-002. The heading retains the standard RFC template name.

### 2.1 Package and composition boundaries

`@vectorstores` is a core launch dependency containing the driver-neutral application port, driver SPI, logical configuration types, and contract tests. `@vectorstores/postgres` is the default launch driver. Concrete drivers are bound only in the dedicated-worker composition root permitted by RFC-001 and RFC-200.

Workflow definitions MUST depend only on the fluent builder and serializable logical identifiers. They MUST NOT import `@vectorstores/postgres`, a Qdrant driver, a database client, an embedding provider client, or driver credentials. Server-side bindings map `storeRef` and `embeddingProfileRef` to validated driver, collection, embedding, authorization, and data-class configuration. Unknown or invalid bindings fail at boot for static registrations or fail closed before Activity dispatch for dynamically registered collections.

PostgreSQL governed memory and `@vectorstores` MAY share a PostgreSQL cluster or connection infrastructure where the PostgreSQL governed memory adapter supports it, but MUST use distinct tables/collections and independent lifecycle operations. No `@vectorstores` method may mutate, wipe, or re-index PostgreSQL governed memory-owned data.

### 2.2 Driver-neutral application port

The application port accepts text and a logical embedding profile. It resolves embeddings inside the Activity, then calls the driver SPI with vectors. This keeps provider SDKs and embedding generation out of both workflows and storage drivers.

```typescript
export type StoreRef = string;
export type CollectionId = string;
export type EmbeddingProfileRef = string;
export type MetadataValue = string | number | boolean | null;
export type MetadataFilter = Readonly<Record<string, MetadataValue>>;

export interface VectorOperationContext {
  /** Injected from the verified run/caller binding; never from author filters. */
  readonly tenantId: string;
  readonly runId: string;
  readonly principalRef: string;
}

export interface VectorSearchRequest {
  readonly storeRef: StoreRef;
  readonly collectionId?: CollectionId;
  readonly embeddingProfileRef: EmbeddingProfileRef;
  readonly query: string;
  readonly topK: number;
  readonly filter?: MetadataFilter;
}

export interface VectorDocumentInput {
  readonly documentId: string;
  readonly text: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly sourceRef?: string;
  readonly contentHash?: string;
  readonly chunkerVersion?: string;
}

export interface VectorUpsertRequest {
  readonly storeRef: StoreRef;
  readonly collectionId?: CollectionId;
  readonly embeddingProfileRef: EmbeddingProfileRef;
  readonly documents: readonly VectorDocumentInput[];
  readonly operationKey: string;
}

export interface VectorChunk {
  readonly chunkId: string;
  readonly documentId: string;
  readonly text: string;
  readonly score: number;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly sourceRef?: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface VectorStore {
  search(
    context: VectorOperationContext,
    request: VectorSearchRequest,
  ): Promise<readonly VectorChunk[]>;
  upsert(
    context: VectorOperationContext,
    request: VectorUpsertRequest,
  ): Promise<{ readonly accepted: number; readonly operationKey: string }>;
  ping(context: VectorOperationContext): Promise<void>;
}
```

`storeRef` names a server-registered vector store. An omitted `collectionId` selects that binding's configured default collection; an explicitly supplied collection must still pass the binding's tenant and authorization policy. `topK`, query/document text, chunk count, chunk text, metadata, and result size MUST be validated against configured bounds `[TBD: threshold]`. Reserved scope keys such as `tenantId`, `tenant_id`, `principalRef`, and `runId` in author metadata or filters MUST be rejected rather than trusted or silently overwritten.

The driver SPI MUST accept only already scoped, embedded operations and MUST NOT obtain tenant identity from metadata. A `VectorStoreDriver` registration exposes a stable open driver ID, configuration validation, a connectivity check, scoped `search` / `upsert` methods over embedded queries and documents, and trusted management operations for collection provisioning, document deletion/tombstones, and index rebuilds. Fluent workflow operations expose only search and upsert; management methods are reserved for trusted control-plane and retention paths. Drivers MUST implement atomic/idempotent chunk replacement by `(tenantId, storeRef, collectionId, documentId, chunkId)` and deterministic search ordering with a stable tie-breaker. New driver IDs require no core conditional or workflow change, consistent with CD-12's extensibility principle.

### 2.3 `@vectorstores/postgres` launch schema

The PostgreSQL driver stores canonical chunk text and provenance separately from the derived embedding. The following logical DDL establishes the required columns and tenant-first keys; migrations MAY split physical tables by embedding dimensions or tenant while preserving these contracts.

```sql
CREATE TABLE vectorstores_collection (
  tenant_id             text NOT NULL,
  store_ref             text NOT NULL,
  collection_id         text NOT NULL,
  embedding_profile_ref text NOT NULL,
  embedding_dimensions  integer NOT NULL CHECK (embedding_dimensions > 0),
  schema_version        integer NOT NULL,
  metadata              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_ref, collection_id)
);

CREATE TABLE vectorstores_chunk (
  tenant_id             text NOT NULL,
  store_ref             text NOT NULL,
  collection_id         text NOT NULL,
  document_id           text NOT NULL,
  chunk_id              text NOT NULL,
  chunk_ordinal         integer NOT NULL CHECK (chunk_ordinal >= 0),
  content               text NOT NULL,
  content_sha256        text NOT NULL,
  embedding             vector NOT NULL,
  embedding_profile_ref text NOT NULL,
  chunker_version       text NOT NULL,
  source_ref            text,
  source_metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  start_line            integer,
  end_line              integer,
  expires_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_ref, collection_id, chunk_id),
  UNIQUE (tenant_id, store_ref, collection_id, document_id, chunk_ordinal),
  FOREIGN KEY (tenant_id, store_ref, collection_id)
    REFERENCES vectorstores_collection (tenant_id, store_ref, collection_id)
);

CREATE INDEX vectorstores_chunk_scope_idx ON vectorstores_chunk
  (tenant_id, store_ref, collection_id, document_id);
CREATE INDEX vectorstores_chunk_embedding_hnsw_idx ON vectorstores_chunk
  USING hnsw (embedding vector_cosine_ops);
```

The driver MUST validate that query and stored vectors have the collection's dimensions and embedding profile before executing similarity search. A collection's embedding profile or dimensions cannot change in place; a new collection/version and rebuild are required. Chunk writes replace the document's prior chunks in one tenant-scoped transaction, including removal of stale ordinals. Content and provenance remain authoritative; dropping and rebuilding an embedding index MUST NOT lose source text or deletion lineage.

### 2.4 Tenant enforcement and query rules

The launch PostgreSQL profile uses both tenant-first keys and RLS. Every collection/chunk table and every physical partition MUST have RLS enabled and forced, with a default-deny policy equivalent to:

```sql
ALTER TABLE vectorstores_chunk ENABLE ROW LEVEL SECURITY;
ALTER TABLE vectorstores_chunk FORCE ROW LEVEL SECURITY;

CREATE POLICY vectorstores_chunk_tenant_isolation ON vectorstores_chunk
  USING (
    tenant_id = NULLIF(current_setting('vectorstores.tenant_id', true), '')
  )
  WITH CHECK (
    tenant_id = NULLIF(current_setting('vectorstores.tenant_id', true), '')
  );
```

The collection table requires the equivalent policy. The worker role MUST NOT have `BYPASSRLS`, and table ownership MUST NOT provide an implicit bypass. At the start of each operation's transaction, the Activity sets the transaction-local value with `set_config('vectorstores.tenant_id', verifiedTenantId, true)` using the trusted context. A missing or empty setting returns no rows and permits no writes.

A deployment MAY instead use mandatory `LIST (tenant_id)` partitioning only if it also preserves tenant-first composite constraints, provisions partitions through a trusted control path, has no catch-all/cross-tenant partition, and denies unprovisioned tenants. Partitioning without enforced tenant predicates is not an isolation contract. RLS and partitioning MAY be combined for defense in depth; every physical partition then receives the same RLS treatment.

Every SQL statement MUST also include an explicit verified-tenant predicate before store, collection, metadata, or similarity clauses. RLS is defense in depth, not permission to omit the key from driver queries:

```sql
SELECT chunk_id, document_id, content, source_metadata,
       start_line, end_line, embedding <=> :query_embedding AS distance
FROM vectorstores_chunk
WHERE tenant_id = :verified_tenant_id
  AND store_ref = :store_ref
  AND collection_id = :collection_id
  AND embedding_profile_ref = :embedding_profile_ref
ORDER BY distance ASC, chunk_id ASC
LIMIT :validated_top_k;
```

Authorized metadata predicates are added only after these scope predicates and from a driver-neutral allow-list. For PostgreSQL filtered HNSW queries, the driver MUST use strict-order iterative scan or an equivalent plan that preserves correct bounded results without weakening RLS. Administrative rebuilds, deletion, and retention queries are equally tenant-scoped; a privileged cross-tenant maintenance role requires a separate trusted control path and cannot be used by workflow Activities.

### 2.5 Fluent `.vectorSearch()` and `.vectorUpsert()` execution

The fluent API preserves the discovery pattern of a step name plus logical vector options. `tenantId` is deliberately absent from author filters:

```typescript
const workflow = defineWorkflow('catalog-impact-analysis')
  .vectorSearch('incidentContext', {
    storeRef: 'enterprise-runbooks',
    collectionId: 'incident-runbooks-v1',
    embeddingProfileRef: 'documentation-v1',
    query: ctx => ctx.input.incidentSummary,
    topK: 5,
    filter: ctx => ({ sourceKind: 'runbook' }),
  })
  .vectorUpsert('indexApprovedNotes', {
    storeRef: 'enterprise-runbooks',
    collectionId: 'incident-runbooks-v1',
    embeddingProfileRef: 'documentation-v1',
    documents: ctx => ctx.state.approvedNoteChunks,
  });
```

These calls have two distinct phases:

1. **Authoring/compile:** the builder records a `vector.search` or `vector.upsert` Graph IR node with its step/output name, logical references, pinned input-projection handler, validated static options, and resilience policy. Compilation performs no embedding, artifact, database, or network call and serializes no closure or client.
2. **Runtime:** the generic interpreter schedules the corresponding Activity in a dedicated worker. The Activity evaluates the pinned input projection, injects trusted run scope, performs authorization and redaction, generates embeddings, calls the bound driver, validates the bounded result, and records that result in Temporal history.

The runtime operation, input projection, embedding generation, and driver I/O MUST NOT execute inline in workflow code. All attempts use the same pinned handler and immutable embedding-profile revision. Retry ownership, error dispositions, heartbeats/timeouts, and cancellation follow RFC-002.

`.vectorSearch()` is a read operation. Its result contains at most `topK` chunks and MUST satisfy configured per-chunk and aggregate result bounds `[TBD: threshold]`; raw embedding vectors and unselected source text are never returned to workflow state. An empty authorized result is valid and indistinguishable from a cross-tenant reference where anti-IDOR policy requires not-found behavior. When hybrid/reranked retrieval is active (`DF-07`, `3.5.PL-05`), a reranker or retrieval-leg failure/timeout MUST surface explicit `partial_degraded` status rather than returning an empty result indistinguishable from authoritative "no evidence"; see the cross-reference in §2.6 and the failure row in §4.1.

`.vectorUpsert()` is a write operation. The interpreter derives a stable `operationKey` under RFC-002 and supplies it to every Activity attempt. The service combines that key with content/document identity so retries are idempotent; an uncertain outcome follows reconcile-before-retry rules rather than blindly inserting again. Its workflow result is only a compact receipt (`operationKey`, accepted count, and collection/version identity), never the input documents or embeddings.

Workflow manifests emit the existing `vectorStore` capability requirement with logical store/collection access and effect (`read` or `write`). Control-plane preflight validates registration and policy, but every Activity attempt rechecks the current run binding and authorization. Model- or author-supplied filters cannot grant a collection, tenant, or principal scope.

### 2.6 Large-output inspection consumer contract

Existing discovery uses `ArtifactSink` with `artifactId` pointers, `artifactRef` / `ArtifactReference` handles in workflow state, content hashes, and bounded artifact windows. RFC-002 already allows `CompactResult | ArtifactRef`. This RFC retains those conventions and defines the minimum consumer envelope without taking ownership of the issuer or store:

```typescript
export interface ArtifactRef {
  /** Opaque ArtifactStore-issued handle; never parsed as a URL or filesystem path. */
  readonly artifactId: string;
  /** Optional issuer hints, verified against authoritative artifact metadata. */
  readonly mediaType?: string;
  readonly contentSha256?: string;
  /**
   * WB11 — versioned multi-artifact result/preview contract. Declared by the
   * producer and verified against authoritative `ArtifactSink` metadata
   * (RFC-501 §2.6) at fetch; preview rendering is selected from declared
   * metadata, never by heuristic content sniffing. `producerOccurrenceId`
   * identifies the producing step occurrence `(nodeId, executionPath,
   * iteration, attempt)` so multi-result steps never share one implicit
   * renderer. V1 preview kinds stay within `3.6.PL-15` (text, code/diff,
   * bounded JSON, safe Markdown, sanitized static Mermaid); chart/PNG/SVG
   * export and live iframes remain deferred (`SD-16`/`DF-27`).
   */
  readonly previewKind?: 'text' | 'code' | 'diff' | 'json' | 'markdown' | 'mermaid';
  readonly schemaVersion?: number;
  readonly byteSize?: number;
  readonly sha256?: string;
  readonly producerOccurrenceId?: string;
  readonly classification?: string;
  readonly redactionStatus?: 'unredacted' | 'redacted' | 'restricted';
}

export interface LargeOutputInspectionBase {
  readonly storeRef: StoreRef;
  readonly embeddingProfileRef: EmbeddingProfileRef;
  readonly task: string;
  readonly topK: number;
  readonly operationKey: string;
}

export type LargeOutputInspectionRequest = LargeOutputInspectionBase &
  (
    | {
        readonly source: {
          readonly kind: 'inline';
          readonly text: string;
        };
      }
    | {
        readonly source: {
          readonly kind: 'artifactRef';
          readonly artifactRef: ArtifactRef;
        };
      }
  );

export interface LargeOutputInspectionResult {
  readonly operationKey: string;
  readonly chunks: readonly VectorChunk[];
  readonly source:
    | { readonly kind: 'inline' }
    | { readonly kind: 'artifactRef'; readonly artifactRef: ArtifactRef };
}
```

The two source variants are mutually exclusive. `ArtifactRef` contains no authoritative tenant or principal claim. The Activity obtains scope from `VectorOperationContext`, resolves the handle through the ArtifactStore reader, and applies RFC-201's tenant-first resource check and run/principal authorization before reading any bytes. Optional media type and digest hints are checked against authoritative metadata; they never authorize access or replace integrity validation.

Inline text, the task, chunker options, `topK`, each returned chunk, and the aggregate result MUST be bounded by configuration `[TBD: threshold]`. The producer MUST apply the inline/offload threshold before scheduling the Activity. An oversized inline Temporal input is rejected as a non-retryable contract error; the Activity MUST NOT pretend that offloading after receipt protects history. Threshold selection, producer offload, ArtifactRef issuance, storage encryption, blob metadata, TTL/retention, and garbage collection are owned by Proposed RFC #5.

**Declared preview metadata, export hygiene & CSV neutralization (WB11, additive; `3.6.PL-05` / `3.6.PL-15`):** a step may return several `ArtifactRef` results (summary, patch, test report, provenance links) — each carries its own declared `{ mediaType, previewKind, schemaVersion, byteSize, sha256, producerOccurrenceId, classification, redactionStatus }` verified against authoritative `ArtifactSink` metadata at the separately authorized fetch; renderer selection follows declared metadata, never content sniffing, and a missing/untrusted declaration falls back to escaped text. V1 rendering is limited to safe plain text, bounded JSON, sanitized Markdown (raw HTML disabled), and sanitized static Mermaid (`securityLevel: 'strict'`); chart/PNG/SVG export and live executable iframes remain deferred under `SD-16`/`DF-27`, `dangerouslySetInnerHTML` MUST never render unreviewed SVG, and tabular downloads/clipboard neutralize spreadsheet formula injection (leading `=`, `+`, `-`, `@` escaped) under safe `Content-Disposition`/MIME rules (`06 §Artifact Preview Execution`).

The result contains only selected top-k chunks and compact source/provenance references. It MUST NOT contain the complete source, unselected chunks, embedding vectors, driver response payloads, signed URLs, or ArtifactStore credentials. The returned `artifactRef` MAY be used for a separately authorized bounded window read; it is not a bypass for that reader's policy.

**Reranker / retrieval-leg degradation (`3.5.PL-05`):** When hybrid/reranked retrieval is active (`DF-07`), a reranker or retrieval-leg failure/timeout MUST surface explicit `partial_degraded` status (`retrievalStatus: 'partial_degraded'`, `degradedStage: 'rerank'`) — and fail closed when `requireCompleteEvidence: true` — rather than silently returning an empty result indistinguishable from authoritative "no evidence" (see `05-context-memory-and-rag.md` § Explicit `partial_degraded` Retrieval Outcome, `3.5.PL-05`).
**Store-First & Executable-Recovery Precondition for Lossy Context Transforms (additive refinement; ID and scope unchanged):** any lossy compaction, elision, or representation transform applied to model-bound tool/context output MUST commit the exact original bytes to `ArtifactSink` (issued as an `ArtifactRef`) **before** emitting a shortened replacement, and MUST NOT emit a lossy replacement if `ArtifactSink` persistence fails or if the authorized inspection/recovery capability (`read_source_window` / `read_large_output_window`) is unavailable or disabled for the run. The shortened replacement MUST carry the recovery handle (`ArtifactRef` + `contentSha256`) so the original remains re-readable.

**Protected Payload Classes (additive refinement):** the following MUST be excluded from lossy heuristic text compaction: error envelopes/outputs (`isError` / non-zero failures), active recovery-tool outputs, multimodal/binary payloads, stateful provider continuation tokens, executable tool-call arguments and approval envelopes, and any turn with `requireCompleteEvidence: true`. Protected payloads MAY use only lossless projection (e.g., `ArtifactRef` pointer with full recovery) or fail closed to the unmodified original. **Attachment approved processing route / egress disclosure (additive refinement; ID and scope unchanged):** every attachment consumed via this contract records its approved processing route and egress destination — `approvedProcessingRoute: 'local_text_layer' | 'approved_ocr_service' | 'direct_multimodal_provider'` plus the resolved destination identity — alongside `processingPath` and `completeness`, and surfaces partial-batch skips and omitted byte/page/token ranges in `omissions[]` to both user and workflow (see `05-context-memory-and-rag.md` §Per-Response Resolved Provenance). An OCR failure fallback to a text-layer parser MUST NOT mark an image-only/scanned document `complete`, and bytes MUST NOT be routed to an unapproved external OCR or multimodal provider. Text-only redactors do not sanitize binary PDF/image payloads: data classification and destination egress policy (`ADR-008` / `3.3.UR-04.2`, `RFC-004`) MUST be enforced before raw binary/PDF/image bytes leave the platform boundary.



### 2.7 Inspection Activity flow and derived-index lifecycle

```mermaid
sequenceDiagram
  participant WF as Deterministic workflow
  participant ACT as Inspection Activity
  participant ART as ArtifactStore reader (RFC #5)
  participant VS as @vectorstores
  WF->>ACT: Scoped request: bounded inline text OR ArtifactRef
  opt ArtifactRef source
    ACT->>ART: Resolve/read with verified tenant + run authorization
    ART-->>ACT: Authorized content stream + verified metadata
  end
  ACT->>ACT: Chunk, preserve offsets/provenance, redact, embed
  ACT->>VS: Idempotent run-scoped derived upsert + task search
  VS-->>ACT: Bounded ranked candidates
  ACT-->>WF: Bounded top-k chunks + compact provenance only
```

Chunking, content reading, redaction, embedding, derived indexing, ranking, and result projection all run inside the Temporal Activity boundary. The workflow supplies only deterministic identity and the serialized request; it never opens an artifact stream or computes a similarity score.

The Activity uses the configured `@vectorstores` driver through a derived collection scoped by `(tenantId, runId, operationKey)`. Chunk/document identities incorporate source digest, chunker version, embedding profile, and chunk ordinal so retries replace rather than duplicate work. Inspection collections are marked as derived, run-scoped, non-PostgreSQL governed memory data and receive an expiry under the vector-index retention configuration `[TBD: threshold]`. The Activity deletes its derived chunks after ranking where possible; a tenant-scoped sweeper deletes abandoned expired derivatives after worker failure. This vector-index cleanup is separate from, and does not extend or delete, the source artifact owned by Proposed RFC #5.

An inspection attempt returns only after its result passes top-k, per-chunk, and aggregate bounds. If no compliant bounded result can be produced, it returns a sanitized non-retryable bounds error rather than recording unbounded content in Temporal history. Inspection does not write PostgreSQL governed memory memory, create Catalog/TechDocs ingestion state, or make the source artifact durable beyond its existing ArtifactStore lifecycle.

### 2.8 Deferred architectural seams and permanent non-goal

The launch schema and driver SPI preserve the following ingestion hooks without implementing the deferred pipelines:

- versioned logical collections and embedding profiles;
- stable source/document/chunk identity and content hashes;
- `sourceKind`, `entityRef`, `repoSlug`, `sourcePath`, `gitBlobSha`, `chunkSha256`, `chunkerVersion`, `schemaVersion`, `dataClass`, and provenance metadata where applicable;
- driver-neutral metadata filters and tenant-first composite scope;
- trusted driver-management operations for collection provisioning, document deletion/tombstones, and index rebuilds; and
- deterministic replacement of superseded chunks and derived-index rebuild from authoritative content.

**DF-07:** Catalog/TechDocs semantic indexing, hybrid vector RAG, Merkle synchronization, and Catalog-triggered re-index workers are post-launch. Direct Catalog API entity/relation queries and explicitly referenced bounded TechDocs/document reads remain available; they do not create a semantic Catalog/TechDocs index. `3.6.PL-17` re-index hooks are deferred with the ingestion pipeline.

**DF-08:** Repository-wide source-code embedding, asynchronous AST indexing, and code-graph/vector weaving are post-launch. Bounded file reads and deterministic compiler/parser/symbol capabilities are not vector indexes and are not decided by this RFC. DF-08 resolves only the AST/code-graph indexing portion of SD-17 (SD-17 itself resolved 2026-12-04 via the V1 governed feedback/suppression baseline plus DF-23 / DF-24 / DF-25); promotion, self-healing, consolidation, and learned-default decisions were resolved there, not by this RFC.

**OOS-04:** `@vectorstores` MUST NOT be used to embed `CapabilityDescriptor` registries, form semantic tool clusters, pre-activate virtual tool groups, or vector-pre-filter tools for model selection. Deterministic capability requirements, policy, allow-lists, and registry negotiation remain in force. This is a permanent non-goal, not a deferred ingestion pipeline.

## 3. Alternatives Considered & Trade-offs

### Option A: Dedicated abstraction with PostgreSQL/`pgvector` launch default (Recommended)

- **Pros:** Preserves PostgreSQL governed memory's governed-memory role; converges the default deployment on PostgreSQL; supports ACID tenant-scoped source/chunk updates, RLS, composite keys, familiar backup and migration tooling, and direct joins to relational provenance. Logical store and embedding references keep Qdrant and other drivers pluggable without changing Graph IR or workflows.
- **Cons / Risks:** Vector load shares the PostgreSQL operational boundary and requires dimension, index, query-plan, connection-pool, and RLS/partition tests. PostgreSQL consolidation is the default, not a claim that it is optimal for every scale. Operators choosing another driver must supply equivalent isolation, backup, and contract-test evidence.

### Option B: Qdrant as the primary launch backend

- **Pros:** Purpose-built vector indexing and filtering, independent scaling from the relational database, and direct alignment with one branch of discovery.
- **Cons / Risks:** Makes a second stateful service the default launch dependency and duplicates tenant isolation, retention, backup/restore, observability, and credential operations. Rejected as the default; retained as a valid driver alternative rather than excluded.

### Option C: PostgreSQL governed memory-owned vector backend for all memory, documents, and inspection

- **Pros:** One visible memory dependency and reuse of PostgreSQL governed memory's configured vector driver and embedding pipeline.
- **Cons / Risks:** PostgreSQL governed memory manages its own memory schemas and extraction/fact lifecycle and is not a general vector ORM. Author upserts, bulk document replacement, and ephemeral inspection indexes would conflict with that ownership and mix incompatible retention and governance policies. Rejected; PostgreSQL governed memory remains mandatory for its own launch capability.

### Option D: Backstage Search and direct Catalog APIs only

- **Pros:** Reuses existing Backstage integration and preserves exact entity/relation lookup without a new vector-store port.
- **Cons / Risks:** Does not supply arbitrary named-store writes, author-selected embedding profiles, or general large-output ranking. Backstage Search can be a future Catalog/TechDocs ingestion source, but cannot define the whole vector contract. Rejected as a complete alternative; direct Catalog APIs remain canonical for structured truth.

### Option E: Inline large-output payloads and return full ranked documents

- **Pros:** Simpler API with no artifact resolver or derived-index lifecycle.
- **Cons / Risks:** Temporal persists Activity inputs and outputs, so the source and result inflate history before chunking can help; replay and payload limits become data-dependent. Rejected except for explicitly bounded inline text and bounded top-k results.

## 4. Failure Modes, Security & Operational Impact

### 4.1 Failure and retry behavior

| Condition | Required behavior |
| :-- | :-- |
| Missing tenant, invalid tenant setting, RLS/partition proof absent, or worker role can bypass isolation | Fail boot for static misconfiguration or fail the operation closed; never fall back to an unscoped query or in-memory production store. |
| Unknown `storeRef`, collection, embedding profile, or insufficient collection permission | Non-retryable configuration/authorization failure; preflight where possible and revalidate on every attempt. |
| Embedding dimensions/profile mismatch | Reject before vector I/O as non-retryable; do not mix vectors or silently re-embed only part of a collection. |
| Transient embedding/driver outage or throttle | Use RFC-002 disposition, bounded Temporal retry, heartbeat, and cancellation rules; record usage as unknown when the provider does not report it, never zero. |
| Reranker or retrieval-leg failure/timeout when hybrid/reranked retrieval is active (`DF-07`, `3.5.PL-05`) | Surface explicit `partial_degraded` status (`retrievalStatus: 'partial_degraded'`, `degradedStage: 'rerank'`) alongside legitimately retrieved chunks; fail closed when `requireCompleteEvidence: true`. Never silently return an empty result indistinguishable from authoritative "no evidence". |
| Crash or retry during `.vectorUpsert()` / derived inspection upsert | Reuse `operationKey` and stable document/chunk identities; reconcile uncertain writes before repeating them. |
| Artifact missing, expired, digest-mismatched, or cross-tenant | Fail closed with a sanitized non-retryable result; do not substitute another tenant's artifact, fetch a handle as a URL, or copy the full value into history. |
| Oversized inline input or unbounded result | Reject before recording an unbounded Activity payload; require producer claim-check offload or a smaller bounded request. |
| Worker crash after derived inspection indexing | A retry reuses the derived identity; abandoned derivatives expire and are removed by the tenant-scoped sweeper. Source artifact TTL is unaffected. |
| ArtifactSink write failure or missing inspection tool during lossy compaction | Fail closed to the unmodified original or reject per `3.3.PL-06` budget cap; never emit unrecoverable lossy output. |

### 4.2 Security and data governance

- Apply the platform redaction/data-class policy before embedding or persisting chunk text. Embedding generation is an external/provider call when so configured and follows the same routing and ZDR policy as other Activity I/O.
- Treat source documents, artifacts, retrieved chunks, and metadata as untrusted input. Provenance delimiters and prompt-injection handling occur when subsystem 03 assembles model context; vector ranking is not an authorization decision.
- Resolve `tenantId` and principal from RFC-201's trusted binding. Resource checks precede reads, writes, administrative rebuilds, and returned artifact-window references. Cross-tenant IDs SHOULD use the platform's non-enumerating not-found response.
- Logs, traces, metrics, failures, and audit records include logical IDs, counts, duration, driver, and outcome but no raw source text, chunk content, embedding vector, credential, signed URL, or sensitive metadata. Tenant labels follow platform cardinality policy.
- PostgreSQL governed memory and `@vectorstores` deletion/rebuild jobs remain distinct. Vector indexes are derived; authoritative source content, provenance, and right-to-forget tombstones cannot exist only in an embedding.

### 4.3 Operational and verification impact

The standard deployment provisions the `pgvector` extension, collection/chunk migrations, RLS roles/policies, and any tenant partitions before accepting vector runs. Boot validation checks driver connectivity, embedding dimensions, default bindings, and isolation configuration. HNSW/index resource limits and inspection/result thresholds require operator configuration `[TBD: threshold]`; this RFC does not invent them.

The launch verification suite MUST include:

1. **Driver contract tests:** search/upsert behavior, stable ordering, metadata hooks, dimension mismatch, idempotent retry, and equivalent behavior for any registered alternative driver.
2. **Tenant isolation integration tests:** two tenants with identical store/document/chunk IDs; missing/empty settings; spoofed metadata; cross-tenant ArtifactRef; and proof that the Activity database role cannot bypass RLS or unprovisioned partitions.
3. **Type/architecture tests:** workflows can name only logical stores/profiles; concrete driver and credential imports fail lint; Graph IR contains serializable handler references and no live functions/clients.
4. **Temporal replay tests:** vector search, upsert, and inspection never execute inline during replay; Activity results replay deterministically; history contains no full artifact, unselected chunks, raw embeddings, credentials, or oversized result.
5. **Fault-injection tests:** embedding/driver retries do not duplicate logical upserts, uncertain outcomes reconcile, same-attempt handler/profile revisions stay pinned, and abandoned inspection derivatives are cleaned by expiry.
6. **Inspection contract tests:** both inline and ArtifactRef variants, bounded top-k output, offset/provenance preservation, artifact authorization and digest checks, non-enumerating denial, and separate bounded-window reauthorization.
7. **Migration/rebuild drills:** dropping and rebuilding the derived vector index preserves canonical chunks/provenance and never touches PostgreSQL governed memory collections.

## 5. Open Questions & Resolution Checklist

No architectural question remains open for CF-06. Numeric size, retention, capacity, and timeout values remain `[TBD: threshold]` for downstream requirements/configuration and do not reopen this decision.

- [x] Separate PostgreSQL governed memory governed memory from document RAG, author vector operations, and large-output inspection.
- [x] Select `@vectorstores/postgres` (`pgvector`) as the default launch driver while retaining Qdrant/other-driver pluggability.
- [x] Require verified `tenantId` isolation for every operation and physical/logical collection.
- [x] Place `.vectorSearch()`, `.vectorUpsert()`, embedding, artifact reads, chunking, and ranking inside Temporal Activities.
- [x] Accept bounded inline text or an opaque ArtifactRef and return only bounded top-k chunks.
- [x] Delegate ArtifactStore bytes, claim-check persistence, offload thresholds, TTL/retention, and garbage collection to upcoming Proposed RFC #5; do not create a separate Blob/Artifact RFC.
- [x] Record Catalog/TechDocs retrieval as DF-07 and source-code/AST/code-graph indexing as DF-08 while preserving ingestion seams.
- [x] Record semantic tool clustering/vector registry pre-filtering as permanent non-goal OOS-04.
- [x] Leave BD-02's other boundaries, CF-07, and the SD-22 scope decision open. (SD-17 was open at RFC drafting; it was resolved 2026-12-04 via DF-23 / DF-24 / DF-25.)

## 6. Subsystem Responsibility & Target REQ Mapping

All REQ IDs are `TBD` until their SUBSYSTEM passes assign IDs from the blocks in `docs/requirements/00-INDEX.md`.

| Subsystem | Canonical Responsibility | Target REQ Block / IDs |
| :-------- | :----------------------- | :--------------------- |
| `01 workflow-authoring-sdk` | Own `.vectorSearch()` / `.vectorUpsert()` signatures, logical reference validation, Graph IR node shape, capability-requirement emission, and compile-time examples that never contain tenants, drivers, or credentials. | `REQ-1xx` (TBD) |
| `02 durable-execution-engine` | Own interpreter Activity dispatch, stable `operationKey` derivation, RFC-002 retry/reconciliation behavior, replay protection, Activity heartbeats/timeouts, and serialized payload/result bounds. | `REQ-2xx` (TBD) |
| `03 agent-reasoning-runtime` | Consume bounded chunks as untrusted provenance-delimited context and enforce prompt-assembly/data-class rules; own no vector-store persistence. | `REQ-3xx` (TBD) |
| `04 tool-and-capability-registry` | Produce bounded tool outputs or pre-dispatch ArtifactRef handles through ArtifactSink/ArtifactStore seams; preserve deterministic capability policy and never use semantic tool clustering. | `REQ-4xx` (TBD) |
| `05 context-memory-and-rag` | Own the `@vectorstores` application/driver contracts, PostgreSQL schema and RLS/partition profile, PostgreSQL governed memory separation, embedding lifecycle, inspection Activity service, derived-index cleanup, and deferred ingestion metadata seams. | `REQ-5xx` (TBD) |
| `06 backstage-control-plane` | Own validated store/driver registration, embedding-profile configuration, collection preflight, operator status, and deferred Catalog/TechDocs re-index surface; own no workflow-side vector execution. | `REQ-6xx` (TBD) |
| `07 nfrs-security-observability` | Own platform tenant-isolation, secret-leak, replay, fault-injection, telemetry/redaction, driver-contract, migration, and rebuild verification standards. | `REQ-0xx` (TBD) |

| Capability-map ID | This RFC | Remaining owner |
| :-- | :-- | :-- |
| `3.5.UR-02` | **Owns and resolves** the vector backend, default driver, fluent execution, and inspection boundary | ADR-002 |
| `3.5.PL-03` | **Constrains** large-output spillover inspection to bounded inline/ArtifactRef input and top-k output | ArtifactStore lifecycle: Proposed RFC #5 |
| `3.5.PL-04` | **Owns** PostgreSQL governed memory/`@vectorstores`/direct-Catalog separation | Memory taxonomy remains CF-07 |
| `3.5.PL-05` | **Defers** semantic Catalog/TechDocs RAG to DF-07 | Post-launch ingestion pipeline |
| `3.5.PL-06` | **Constrains** hydration: direct Catalog/explicit document reads are not vector indexing | 06 Backstage integration |
| `3.5.UR-06` | **Defers** source-code/AST/code-graph indexing to DF-08 | Remaining SD-17 decisions |

| `3.6.PL-17` | **Defers** Catalog/TechDocs re-index hooks to DF-07 | Post-launch control-plane surface |
| `3.4.UR-10` | **Excludes** semantic tool clustering under OOS-04 | None; permanent non-goal |
| `3.2.PL-11` | **Constrains** vector inspection payload claim-check consumption | Payload policy and ArtifactStore: Proposed RFC #5 |
| `3.4.PL-02` | **Constrains** high-volume tool outputs to pre-dispatch offload or bounded inline input | CapabilityGateway projection/offload contract |

**Contracts consumed, not redefined:**

- ADR-001 and RFC-201: tenant/principal authority and resource-scoped access.
- RFC-001: portable port and composition-root zones.
- RFC-002: Activity placement, retry ownership, dispositions, stable operation identity, and reconcile-before-retry.
- RFC-200: dedicated out-of-process workers, pinned handlers, and payload-reference execution boundary.
- SD-03: PostgreSQL governed memory as the governed cross-run memory launch dependency.
- Proposed RFC #5 (Execution state, resume, and memory lifecycle): ArtifactStore/blob claim-check persistence, offload thresholds, TTL/retention, and lifecycle cleanup.

## 7. Sources

- `docs/adr/ADR-001-single-organization-tenancy.md` — accepted tenant meaning and storage isolation requirements
- `docs/adr/ADR-002-vector-storage-and-rag-architecture.md` — accepted architectural decision promoted from this RFC
- `docs/requirements/RELEASE-SCOPE.md` — CF-06, `3.5.UR-02`, BD-02, SD-03, SD-17, SD-22, DF-07, DF-08, and OOS-04
- `docs/PLANNING.md` — Proposed RFC #5 state/memory grouping and ArtifactStore/blob claim-check ownership
- `docs/discovery/01-workflow-authoring-sdk.md` — §Fluent API Vector Store & RAG Primitives; §Stale `ONBOARDING.md` API Reconciliation & Canonical Authoring Invariants
- `docs/discovery/02-durable-execution-engine.md` — §Per-Provider Task Queues, `awaitOperation` Hybrid Wait & Claim-Check Payloads; §Temporal Payload Codec Encryption, Failure Converter & Codec Server Governance; §`GenericAgentOrchestrator` Temporal Workflow Execution Loop; §Temporal Replay Determinism & Payload Bounds for `ctx.search.query()`
- `docs/discovery/04-tool-and-capability-registry.md` — §Tool Output Projection, `ArtifactSink` Offloading & RBAC-Scoped Caching; §Distillation Subagent Capabilities & Raw Artifact Offloading; §Embedding-Guided Virtual Tool Clustering (`CapabilityDescriptor` Scaling); §Pack-Scoped Virtual Tool Cluster Registration; §Token-Aware Chunked Reading & Line-Indexed Windows (`read_file` / `read_artifact_window`)
- `docs/discovery/05-context-memory-and-rag.md` — §Vector Store Connection Sharing & Collection Isolation (PostgreSQL governed memory vs. RAG); §Database-Agnostic RAG Abstraction Layer (`@vectorstores/*`); §Converged Storage Substrate; §PostgreSQL governed memory Integration Architecture & Taxonomy Mapping; §Backstage Search Integration as Enterprise Document RAG Tier; §Oversized Tool Output Offloading (`ArtifactSink` + 70% Head / 20% Tail Excerpts); §Structured Catalog Graph Queries vs. Unstructured Vector RAG; §Content-Addressed RAG Indexing & Merkle/SHA Incremental Sync; §Windowed Slice Retrieval on Offloaded `ArtifactSink` Blobs
- `docs/rfc/RFC-001-portable-core-and-middleware.md` — portable contracts, adapter boundaries, and composition roots
- `docs/rfc/RFC-002-determinism-retries-and-resilience.md` — Activity boundary, retry ownership, operation identity, and `ArtifactRef` result convention
- `docs/rfc/RFC-200-control-plane-worker-topology.md` — dedicated workers, pinned handlers, and inline-or-reference payloads
- `docs/rfc/RFC-201-identity-and-tenant-context.md` — trusted tenant/principal context and anti-IDOR resource checks

