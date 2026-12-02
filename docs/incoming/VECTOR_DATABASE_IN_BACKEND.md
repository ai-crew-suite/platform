# CF-06 / Capability Map Item 3.5.UR-02 Vector backend(s)

This document is rough notes on resolving CF-06.

| ID   | Conflict | Side A | Side B | Resolution path |
| :--- | :------- | :----- | :----- | :-------------- |
| CF-06 | **Vector backend** | Qdrant as primary production backend via `@vectorstores/*`: 05 §Database-Agnostic RAG Abstraction Layer (source file missing). | Converged PostgreSQL + `pgvector` substrate: 05 §Converged Storage Substrate; 05 §Mem0 Integration Architecture | BD-02; Mem0 launch scope is resolved by SD-03, but vector-backend selection remains open |

## The Issue

> Will we include large-output inspection (rank chunks of a large log or document against the current task) or author-defined vector operations (let workflow authors search or write to a named vector store via `.vectorSearch()` / `.vectorUpsert()`)

- `3.5.PL-04` proposes separate storage boundaries for memories and document indexes.
- `3.5.PL-05` proposes document retrieval through Backstage Search.
- The `discovery notes` go further and propose a separate vector-store abstraction for document RAG.

| Need                                      | Proposed source                                              |
| ----------------------------------------- | ------------------------------------------------------------ |
| “Remember that I prefer concise answers.” | **Mem0:** learned or explicitly saved memory.                |
| “How do I troubleshoot this service?”     | **Document retrieval:** find relevant TechDocs or other source material. |
| “Who owns this service?”                  | **Direct Backstage Catalog lookup:** retrieve the current structured record. |

A vector backend stores and searches embeddings used for semantic retrieval. The notes suggest different approaches:

- **Qdrant:** A dedicated vector database.
- **PostgreSQL with pgvector:** Vector search alongside relational data.

## Resolution

- `@vectorstores` is a launch dependency, along with `@vectorstores/postgres` set as the default driver.
- **Author-defined vector operations:** In-scope and included in release. See details in the section below for implementation and fluent API.
- **Catalog and TechDocs retrieval:** deferred
- **Tool clustering:** Out of scope.
- **Large-output inspection:** In-scope and included in release. See details in the section below for implementation and fluent API.
- **Source-code indexing:** deferred

## Terms

### HNSW and IVFFlat

When you use `cosineSimilarity()` in JavaScript, you are doing an **exact k-Nearest Neighbor (k-NN)** search—comparing your query vector against 100% of stored vectors. That scales linearly O(N) and slows down once you pass a few thousand chunks. Vector databases like `pgvector` and Qdrant solve this with ANN indexes that trade a tiny fraction of recall accuracy for massive speed gains:

- **HNSW (Hierarchical Navigable Small World):** Builds a multi-layered proximity graph in memory where vectors are nodes linked to their nearest neighbors. Searches start at a sparse top layer to make big jumps across the vector space and zoom down into denser layers to find the closest matches.
  - *Trade-off:* Very fast query speeds and high recall, with zero training step required as new data arrives - but high RAM consumption and slower index build/insert times.
- **IVFFlat (Inverted File with Flat Compression):** Uses k-means clustering to partition the vector space into Voronoi cells (lists). At query time, it finds the nearest cluster centroids and only scans vectors inside those specific buckets.
  - *Trade-off:* Uses much less RAM and builds faster than HNSW—but requires an initial training pass on representative data, and recall degrades if the data distribution shifts heavily without rebuilding the index.

##  Uses of Vector Databases Outside of Mem0

| Proposed use                         | What embeddings would do                                     | Assessment                                                   |
| ------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **Catalog and TechDocs retrieval**   | Find documents by meaning for agent context. `3.5.PL-05` proposes hybrid keyword and semantic search. | This is the strongest separate use case, but we have **not established that a platform-owned vector index is necessary**. Evaluate Mem0 and the customer’s Backstage Search first. |
| **Source-code indexing**             | Index code and documentation for semantic retrieval alongside the Catalog graph. See `3.5.UR-06` and the `indexing proposal`. | A proposed capability, not a settled need. Code parsing and graph traversal do not inherently require embeddings. |
| **Tool clustering**                  | Group capabilities by meaning to help a model discover relevant tools. See `3.4.UR-10`. | We previously recommended **not requiring this** without a demonstrated need. Embeddings also would not necessarily require a vector database. |
| **Large-output inspection**          | Rank chunks of a large log or document against the current task. See the [`context-management discussion`](docs/requirements/RELEASE-SCOPE.md#L2939). | Optional technique; paging and keyword search may be sufficient. It could operate in memory without a persistent vector database. |
| **Author-defined vector operations** | Let workflow authors search or write to a named vector store via `.vectorSearch()` / `.vectorUpsert()`. See the `SDK proposal`. | A separate, lower-level capability proposal—not established as necessary. It is not automatically provided by Mem0’s memory API. |

The discovery notes also explicitly propose a **separate document RAG index and `@vectorstores/*` adapters** alongside Mem0 ([`proposal`](docs/discovery/05-context-memory-and-rag.md#L138)). That is the assumption we identified earlier—not a decision we need to preserve.

There is also existing vector-related code, including a `vector-store backend` and an existing `VectorEmbeddingService`, though it is not fully implemented. Their presence does **not** establish that a complete, governed retrieval pipeline works or that we should retain these components in the greenfield design.

### Catalog and TechDocs retrieval

- **Necessity:** **Core / Day-1 Essential.** An agentic workflow platform inside Backstage loses its primary advantage if workflows cannot semantically discover services, APIs, owners, and documentation.
- **Why Backstage makes this easy:** Backstage already owns the ingestion lifecycle. `@backstage/plugin-catalog-backend` and `@backstage/plugin-techdocs-backend` (via `@backstage/plugin-search`) continuously emit structured, pre-cleaned documents (`entityRef`, `kind`, `namespace`, `owner`, `lifecycle`, `tags`, and rendered TechDocs text).
- **Chunking & Storage:** Standard recursive Markdown/header chunking works well. Because every Backstage deployment already runs PostgreSQL, **`pgvector` is the cleanest storage fit**—it lets you filter by Catalog RBAC and entity metadata (`kind = 'Component' AND owner = 'team-payments'`) in the same SQL query as the vector similarity search.
- **Platform Boundary:** AI Crew Suite should expose this as a **first-class read-only retrieval primitive** (e.g., `ctx.catalog.semanticSearch(...)` or `ctx.techdocs.search(...)`) rather than asking workflow authors to manage raw vector collections.

### Source-code indexing

- **Necessity:** **High-Value Extension / Post-MVP Candidate.** Essential for deep code-generation, refactoring, or cross-repo dependency workflows, but far heavier to build and operate than Catalog/TechDocs retrieval.
- **Why it's a different beast:** Unlike TechDocs, Backstage does not natively maintain a parsed code index. Building this requires:
  - **Syntax-aware chunking:** AST parsing (e.g., Tree-sitter) so functions, classes, and interfaces aren't sliced mid-block.
  - **Git-level incremental sync:** Webhook listeners or CI runners tracking commit SHAs, deleted files, and branch state so embeddings don't go stale or burn tokens re-indexing unchanged files.
  - **Strict Repo RBAC:** Respecting GitHub/GitLab repository read permissions at query time, which is more granular than Backstage Catalog entity visibility.
- **Platform Boundary:** Keep source-code indexing **decoupled from the core workflow execution engine**—either as an optional external connector (integrating with an existing code-search/RAG service like Sourcegraph, GitHub Copilot/Code Search, or a standalone CI indexer writing to `pgvector`) rather than coupling it to your fluent workflow SDK.
- **Source Code:** Full-repo source indexing requires AST-aware chunking (Tree-sitter—naive line chunking splits functions and classes mid-logic), git webhook/commit-diff incremental updates, branch awareness, and repository-level RBAC.

### Tool clustering

Out of scope.

### Large-output inspection

- **High necessity (Core Platform Capability):** Without built-in large-output inspection, workflow authors are forced to write ad-hoc truncation (`slice(0, 10000)`), regex hacks, or manual chunking loops whenever a tool call returns a 500 KB CI log or a massive Terraform plan.

- **Best modeled as a built-in context-management primitive:** Rather than making authors manually call `.vectorUpsert()` and `.vectorSearch()` on transient tool outputs, AI Crew Suite can handle this transparently (e.g., via a `.inspectLargeOutput()` step or automatic context compaction when a tool output exceeds a token threshold).

- **How `.inspectLargeOutput()` would work** (and where vector comparison fits)

  Yes, it involves vector comparison, **paired with lexical (keyword) scoring** so exact technical tokens aren't lost. Because Temporal has strict payload history limits (typically 2 MB per event), the entire operation happens inside one Temporal Activity so only the relevant top-K slices ever enter workflow state:

  1. **Trigger / Threshold Check:** A tool or previous step returns a large string (e.g., a 400 KB CI build log or Terraform plan) that exceeds a configured token threshold (e.g., `> 8,000` tokens).
  2. **Structure-Aware Chunking:** Split the text into overlapping windows (e.g., 512 tokens with 64-token overlap), respecting line breaks, stack-trace boundaries, or Markdown headers.
  3. **Hybrid Scoring (Lexical + Vector Comparison):**
     - **Fast Lexical Pass (BM25 / Regex):** Score chunks against exact terms in the task prompt (error codes, file names, resource IDs).
     - **Vector Comparison (`embedMany()` + `cosineSimilarity()`):** Embed the task query and candidate chunks via Vercel AI SDK (`embedMany()`), then rank them in RAM using `cosineSimilarity()` (or insert into an ephemeral **Orama** instance in RAM to run combined BM25 + HNSW vector search in one call).
  4. **Top-K Reconstruction:** Return the highest-scoring chunks (sorted back into original line order with line-number metadata) as the compact activity output to the workflow.

  ```typescript
  // Example fluent usage for a workflow author
  const relevantLogSlices = await step.inspectLargeOutput({
    content: ciBuildLog,
    query: 'Find why the Docker build failed during the integration test stage',
    maxTokens: 4000,
    strategy: 'hybrid', // 'vector' | 'bm25' | 'hybrid'
  });
  ```

Existing frameworks solve large tool-output inspection using three established patterns you can model yours after:

#### Ephemeral In-Memory Chunk-and-Rank (Best for Temporal Activities)

This is the closest fit to a single-step `.inspectLargeOutput()` method in a Temporal-backed workflow engine:

- **How it works:**  Take a raw string, split it with a recursive or line-aware chunker, embed the chunks in a single batch (`embedMany()`), and score them against the current task prompt via `cosineSimilarity()` or BM25.
- **Why it fits AI Crew Suite:** Everything runs inside a single Temporal Activity without touching disk or network storage. Only the top-K matching slices (with line numbers) cross the activity boundary back into Temporal's event history.

#### Outbound Context-Compression Middleware (Vercel AI SDK `prepareStep` / Caveman pattern)

- **How it works:** In the Vercel AI SDK, multi-step loops (`ToolLoopAgent` / `generateText` with `stopWhen`) expose a `prepareStep` hook that intercepts oversized tool results right before the next LLM call, shrinking or retrieving only relevant spans while keeping the raw payload out of the prompt.
- **Why it fits fluent APIs:** You can apply this automatically inside your fluent step wrapper whenever any tool returns more than `N` tokens, while also exposing an explicit `.inspectLargeOutput()` helper when workflow authors want direct control over the search query.

#### Recommended blueprint for AI Crew Suite

Combine **Ephemeral In-Memory Chunk-and-Rank** and **Outbound Context-Compression Middleware**:

- **Automatic guard:** In your Temporal tool-execution activity wrapper, check token length on tool return. If it exceeds your threshold (e.g., 8k tokens), automatically rank chunks against the active step's goal using **Orama** (BM25 + `embedMany()` vector similarity) in RAM before returning the activity result.
- **Explicit fluent method:** Expose `ctx.inspectLargeOutput(text, { query, maxTokens, mode: 'hybrid' | 'bm25' | 'vector' })` for authors who fetch a large artifact (like an OpenAPI spec or build log) and want to query it directly.

### Author-defined vector operations

- **Moderate-to-High value for platform completeness:** In Backstage IDP, workflow authors frequently need to index and retrieve domain-specific artifacts that don't live in the core software catalog—such as incident postmortems, RFCs, Terraform module registries, or security runbooks.
- `.vectorUpsert()`, `.vectorSearch()`, and `.vectorDelete()`
- **Natural mapping to `@vectorstores`:** `@vectorstores/core` centers on `upsert(documents)` (or `addDocuments`) and `similaritySearch(query, k, filter)`. Wrapping those behind fluent builder methods lets your platform automatically inject Backstage context (such as `pluginId`, `namespace`, or `entityRef` metadata filters) without forcing workflow authors to manually manage vector store connections or embedding models on every step.
- **Complete the lifecycle with `.vectorDelete()`:** Incident postmortems, RFCs, and runbooks get updated or retired. Adding `.vectorDelete({ ids })` or `.vectorDelete({ filter })` prevents stale context from polluting retrieval.
- **`.vectorGet({ ids } | { filter })` (High Value for Idempotency):**
  - **Why it belongs:** Workflow authors frequently need to check whether an artifact's `contentHash` or `updatedAt` metadata already matches the indexed version before paying for embedding generation and re-upserting.
  - **Behavior:** Queries by exact ID or metadata filter without running vector similarity math or invoking an embedding model.
- **`.vectorPurgeCollection()` or `.vectorReset()` (Admin-Scoped):**
  - **Why it belongs:** Useful for scheduled full-reconcile workflows (e.g., nightly re-indexing of a Terraform registry) where wiping and rebuilding a plugin's isolated namespace is cleaner than diffing individual chunks.

| Option on `.vectorSearch()`       | Purpose in Backstage Workflows                               |
| --------------------------------- | ------------------------------------------------------------ |
| **`mode: 'semantic' | 'hybrid'`** | Combines dense vector similarity with keyword/BM25 matching—critical when searching exact Terraform resource names, error codes, or RFC numbers (`RFC-0042`). |
| **`diversity` / `mmr: boolean`**  | Enables Maximal Marginal Relevance so top-K results don't return 5 overlapping chunks from the exact same postmortem. |
| **`includeEmbeddings?: boolean`** | Defaults to `false` to keep workflow state lightweight and stay safely under your `4,000`-token `llmContent` budget. |
| **`maxTokens?: number`**          | Automatically truncates or packs returned chunks so retrieved context cannot overflow downstream LLM prompts. |

Handle collection and index provisioning **declaratively at plugin registration or startup**—via a Backstage **Backend Service / Extension Point** (or automatic lazy provisioning on first access)—rather than inside the imperative workflow execution chain.

In Backstage, workflows run repeatedly per request or schedule, whereas DDL operations (`CREATE TABLE`, `CREATE INDEX CONCURRENTLY`, HNSW index builds, or Qdrant collection setup) are **boot-time lifecycle concerns**. Keeping them separate gives authors full control over schema/index tuning without coupling DDL into runtime workflow steps.

| Pattern                                          | How Authors Use It                                           | Best For                                                     |
| ------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **1. Declarative Extension Point (Recommended)** | Authors call `vectorStoreExt.registerCollection({ ... })` inside their plugin's `register(env)` block. Your core service collects all declarations and provisions tables/indexes once during `lifecycle.addStartupHook()`. | Multi-plugin Backstage backends where centralizing schema checks, dimension validation, and startup ordering matters. |

`registerCollection()` acts as the single declarative declaration that orchestrates both `ensureCollection` and `createIndex` under the hood during backend startup.

Keeping them unified in one spec prevents partial states (such as a table existing without its HNSW or metadata indexes) and lets your core startup hook execute the full provisioning sequence in order.

What `registerCollection(spec)`  Orchestrates at Boot

1. **Resolve & Validate Spec:** Merges the author's `VectorCollectionSpec` with any operator overrides from `app-config.yaml` (e.g., `workflows.vectorStore.collections.<name>`) and verifies that `dimensions` matches the active embedding model.
2. **Ensure Collection / Table (`ensureCollection`):** Delegates to the active `@vectorstores` provider (`@vectorstores/postgres`, Qdrant, etc.) to idempotently create the underlying table or collection with the configured `dimensions` and `distanceMetric`.
3. **Create Vector & Metadata Indexes (`createIndex`):**
   - Applies the vector ANN index (`HNSW` with `m` / `efConstruction`, or `IVFFlat` with `lists`) if `index.type !== 'none'`.
   - Creates secondary indexes (such as Postgres JSONB GIN or expression B-tree indexes) on `indexedMetadataFields` so scoped filters (`pluginId`, `sourceType`, `entityRef`) don't trigger sequential scans.

## 3.5.PL-04 Collection-level separation of memory and RAG.

> This keeps long-term memories and retrieval documents in separate collections or tables, even if they use the same vector database. For example, Mem0 might manage learned user preferences, while RAG indexes TechDocs. Keeping them separate lets document indexes be rebuilt without interfering with Mem0's memory records.
>
> **RAG**
>
> Retrieval-augmented generation means:
>
> 1. Find information relevant to a question.
> 2. Give that information to a model.
> 3. Have the model use it to answer.
> 
> The information could come from documents, a database, a search engine, or Mem0.
>
> **Mem0**
>
> Mem0 specializes in maintaining and retrieving **memories**. For example, from a conversation it can extract “the user prefers concise answers,” store it, and retrieve it during a later conversation. Its [search API](https://docs.mem0.ai/core-concepts/memory-operations/search) provides the retrieval part.
> 

## 3.5.PL-05 Stateless RAG over Catalog and TechDocs through Backstage Search, with hybrid retrieval.

> RAG means finding relevant information and supplying it to the model before it answers. Here, the sources are Backstage Catalog and TechDocs, accessed through Backstage Search.
>
> - **Stateless:** The lookup retrieves existing documents; it doesn't itself create a long-term memory about the user or run.
> - **Hybrid retrieval:** Combine semantic similarity with keyword search, so both a conceptual question and an exact error code can find useful results.
>
> For example, "Who owns the payment service?" might retrieve catalog information; a specific error code might match a TechDocs runbook. Results must be permission-filtered and treated as source data, not trusted instructions. See [Backstage Search integration](docs/discovery/05-context-memory-and-rag.md#L657).
>
> **Proposed flow**
>
> For a question such as **“How do I troubleshoot checkout deployment failures?”**:
>
> 1. **Find relevant sources.** Query indexed Catalog and TechDocs content through Backstage Search. The SDK notes propose a [`ctx.search.query(...) method`](docs/discovery/01-workflow-authoring-sdk.md#L1041).
>2. **Filter by authorization.** Only return documents the caller is allowed to access.
> 3. **Select bounded excerpts.** Return relevant snippets and source locations rather than putting whole documents into the prompt.
> 4. **Supply them to the model.** The model uses the excerpts as context and can cite their source. Retrieved content remains untrusted data, not instructions.
> 5. **Answer the user.** The model generates an answer grounded in the retrieved material.
> 
> Separately, the notes propose [`refreshing indexes when source content changes`](docs/requirements/RELEASE-SCOPE.md#L4373). Updates may not become searchable immediately.
>
> **What “hybrid” means**
>
> The scope proposes combining:
>
> - **Keyword search:** useful for exact identifiers such as `CrashLoopBackOff`.
>- **Semantic search:** useful for concepts such as “deployment keeps restarting.”
> 
> That is a **proposed capability**, not a guarantee that a standard Backstage Search installation automatically provides semantic search. How semantic indexing integrates with Backstage Search and which vector backend to use still needs design; `CF-06` leaves backend choices unresolved.
>

## How Backstage Search Works

**Backstage Search works as a decoupled, plugin-based indexing and querying pipeline composed of three parts: Collators, a Search Engine, and an Indexer.**

Rather than querying TechDocs HTML files or the Software Catalog live when a user types a query, Backstage periodically crawls data sources in the background, normalizes items into flat JSON documents, and writes them into a configured search index.

- **Collators (`DocumentCollatorFactory`):**
  Data-source adapters that fetch raw content and yield standardized `IndexableDocument` objects (`title`, `text`, `location`, plus custom metadata like `kind`, `namespace`, or `lifecycle`).
  - For TechDocs, `@backstage/plugin-search-backend-module-techdocs` provides `DefaultTechDocsCollatorFactory`.
  - For the Software Catalog, `@backstage/plugin-search-backend-module-catalog` yields `Component`, `API`, `System`, and `Domain` entities.
- **IndexBuilder & Scheduler (`@backstage/plugin-search-backend`):**
  Coordinates registered collators on a recurring schedule (e.g., every 10 minutes via `SchedulerService`), optionally runs `DocumentDecorator` plugins to enrich documents (such as attaching ownership tags or permissions metadata), and streams batches into the search engine.
- **Search Engine (`SearchEngine` implementation):**
  The underlying storage and query backend. Backstage supports:
  - **Lunr (`@backstage/plugin-search-backend-module-lunr`):** Default in-memory JavaScript index suitable for local dev or small deployments (rebuilt on startup, single-node only).
  - **PostgreSQL (`@backstage/plugin-search-backend-module-pg`):** Uses Postgres full-text search (`tsvector` / `tsquery`) inside Backstage's existing database; standard for small-to-medium production deployments.
  - **Elasticsearch / OpenSearch (`@backstage/plugin-search-backend-module-elasticsearch`):** Used for large enterprise catalogs and heavy TechDocs corpora.

If your agentic workflows need to search TechDocs or the Software Catalog, you have two clean integration patterns depending on whether you want **keyword / hybrid search** or **semantic vector RAG**:

- **Fast Path — Wrapping Backstage Search API (`GET /api/search/query`):**
  Your `CapabilityGateway` can expose a `search_backstage` tool that calls Backstage's existing `/api/search/query` endpoint using the invoking user's `BackstageCredentials`. You immediately inherit Backstage's existing TechDocs indexing, deep-link URLs, and RBAC permission filtering with zero extra ingestion pipelines.
- **Semantic RAG Path — Custom Collator / Vector Indexer:**
  Because Backstage's built-in search engines (Lunr, Postgres `tsvector`, standard Elasticsearch) perform lexical/BM25 keyword matching rather than dense vector similarity, if you need semantic RAG over TechDocs, you can either read the exact same `search_index.json` files from TechDocs storage into your vector database (passing them through your `Pre-persistence and embedding gate` first) or register a custom `SearchEngine` implementation that writes embeddings alongside keyword indexes.

### Installing Search in Backstage

It is a separate set of official plugins (`@backstage/plugin-search*`), not built directly into `@backstage/core-*` or `@backstage/backend-defaults`. However, the standard `npx @backstage/create-app` scaffolding includes the search packages out of the box, which makes it look built-in in fresh Backstage repositories.

If you are building a custom Backstage plugin that depends on Backstage Search—or integrating with an existing enterprise Backstage deployment—you should treat Search as an **optional capability** that is installed via modular packages.

### Required Search Packages (When Search is Installed in Backstage)

In Backstage's New Backend System (`backend.add(...)`), Search is assembled from four separate packages:

- **Frontend UI:** `@backstage/plugin-search` (and `@backstage/plugin-search-react`)
- **Backend Core:** `@backstage/plugin-search-backend` (exposes `/api/search/query`)
- **Search Engine Module (pick one):**
  - `@backstage/plugin-search-backend-module-lunr` (in-memory default)
  - `@backstage/plugin-search-backend-module-pg` (PostgreSQL)
  - `@backstage/plugin-search-backend-module-elasticsearch` (Elasticsearch / OpenSearch)
- **Source Collator Modules (pick per data source):**
  - `@backstage/plugin-search-backend-module-catalog`
  - `@backstage/plugin-search-backend-module-techdocs`
- Architectural Implication for Your Agentic Platform (`05-context-memory-and-rag`)

Because an adopter's Backstage instance might **not** have `@backstage/plugin-search-backend` installed—or might not have the TechDocs collator module registered—your platform shouldn't hard-crash at boot if `/api/search/query` isn't mounted:

- **Discovery via `DiscoveryService`:** In your Backstage backend plugin (`06-backstage-control-plane`), probe `discovery.getBaseUrl('search')` (or handle a `404` gracefully) to detect whether the Search backend plugin is active in the host deployment.
- **Conditional Capability Registration:** If Search is available, register your `search_backstage` / `search_techdocs` capability in `CapabilityGateway`; if Search is not installed, omit the tool (or fall back to direct Catalog API queries via `CatalogClient` for entity metadata).

## Required Catalog, TechDocs, and Kubernetes Packages (when installed in Backstage)

Like Search, **Catalog**, **TechDocs**, and **Kubernetes** are all modular `@backstage/plugin-*` packages rather than baked into `@backstage/backend-defaults`—though **Catalog** is practically universal, whereas **TechDocs** and **Kubernetes** are optional capabilities.

In Backstage's New Backend System (`backend.add(...)`), each capability is composed of a core backend plugin plus optional extension modules, exposing standardized REST APIs discoverable via `DiscoveryService`.

**Overview of Core Backstage Capabilities**

| Capability           | Installation Status                                          | Core Backend & Module Packages                               | Primary REST API & Storage Model                             | Agentic Integration Notes (`04` / `05` / `06`)               |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **Software Catalog** | **De facto mandatory** (included in every Backstage app; required by most plugins) | • `@backstage/plugin-catalog-backend` • Modules: `catalog-backend-module-github`, `gitlab`, `aws`, `ldap`, `scaffolder-entity-model`, etc. | • **API:** `/api/catalog` (`CatalogClient`) • **Storage:** PostgreSQL (SQLite in dev); ingests `catalog-info.yaml` via Entity Providers & Processors into normalized `Entity` JSON (`Component`, `API`, `System`, `Domain`, `User`, `Group`, `Resource`). | **Safe to treat as a hard dependency.** Use `CatalogService` (`catalogServiceRef`) with the user's `BackstageCredentials` to resolve entity ownership, dependencies (`dependsOn`), annotations, and lifecycle metadata. |
| **TechDocs**         | **Common, but optional** (included in `create-app`, disabled in minimal or external-docs setups) | • `@backstage/plugin-techdocs-backend` • Frontend: `@backstage/plugin-techdocs` • Search bridge: `@backstage/plugin-search-backend-module-techdocs` | • **API:** `/api/techdocs` • **Storage:** Object storage (`awsS3`, `googleGcs`, `azureBlobStorage`, or local `dir`) storing static MkDocs HTML + `search_index.json` keyed by `namespace/kind/name` for entities with `backstage.io/techdocs-ref`. | **Probe before registering tools.** Check `discovery.getBaseUrl('techdocs')` or look for `backstage.io/techdocs-ref` annotations on target entities before exposing TechDocs reading/RAG capabilities. |
| **Kubernetes**       | **Optional** (not in `create-app` by default; added by teams running K8s workloads) | • `@backstage/plugin-kubernetes-backend` • Modules: `kubernetes-backend-module-aws`, `gcp`, `azure`, etc. • Frontend: `@backstage/plugin-kubernetes` | • **API:** `/api/kubernetes` • **Storage:** **Stateless proxy** (no DB persistence); queries live K8s clusters on demand using configured cluster locators/auth providers for entities annotated with `backstage.io/kubernetes-id` or `kubernetes-label-selector`. | **High-value, optional driver.** Because Kubernetes payloads are live, verbose YAML/JSON manifests and pod logs, route all responses through your `RedactionEngine` and `ToolOutputShaper` (`artifactType: 'k8s-manifest'`). |

### How Your Platform Should Handle Dependency Tiers

For your `06-backstage-control-plane` and `04-tool-and-capability-registry` requirements, splitting Backstage capabilities into two dependency tiers prevents startup failures across diverse enterprise installations:

1. **Tier 1 — Required Host Services (Hard Dependency):**
   - `coreServices` (`auth`, `httpAuth`, `permissions`, `discovery`, `database`, `logger`, `scheduler`, `rootConfig`) and `catalogServiceRef` (`@backstage/plugin-catalog-node`).
   - Your plugin can declare `catalogServiceRef` directly in `deps` of `createBackendPlugin(...)` because virtually every Backstage deployment runs the Catalog.
2. **Tier 2 — Optional Host Capabilities (Dynamic Feature Detection):**
   - `search`, `techdocs`, `kubernetes`, and `scaffolder`.
   - Do **not** declare hard `coreServices` imports that fail boot if those plugins aren't installed. Instead, probe their endpoints via `discovery.getBaseUrl('<pluginId>')` (or inspect `app-config.yaml` / `GET` health checks) at initialization and dynamically register the corresponding capabilities in `CapabilityGateway`.

## Approaches to Providing Vector Search to the Backend

### Stateless Vector Search in with Vercel AI SDK

 The Vercel AI SDK provides the stateless `embedMany()` and `cosineSimilarity()` methods for this use case. For a reasonably small sized set of chunks, a simple comparison against every vector may be enough - no additional vector-search library needed.

1. Store the permitted log in `ArtifactSink`.
2. Split it into bounded chunks, retaining their line offsets.
3. Generate an embedding for each chunk and for the search question.
4. Compare the question’s vector with each chunk’s vector, rank the results, and return a few relevant excerpts with line numbers.
5. Discard the temporary vectors when finished.

#### How `embedMany()` and `cosineSimilarity()` work in Vercel AI SDK

- **`embedMany()` is just an API client wrapper.** It sends an array of strings to your **configured embedding provider** (e.g., OpenAI, Bedrock) and returns an array of raw `number[]` arrays in Node.js memory. It has zero persistence or indexing logic.
- **`cosineSimilarity()` is pure math.** It takes two `number[]` arrays in memory and runs a dot-product/magnitude calculation in JavaScript to return a number between `-1` and `1`. You do not need anything more to do RAM based comparisons from embeddings returned by an `embedMany()` call to an embedding LLM.
- **Where that note applies (and breaks).** Doing a brute-force `Array.map()` with `cosineSimilarity()` works for small, ephemeral datasets (e.g., ranking 50–200 fetched Backstage catalog entities or TechDocs chunks inside a single Temporal activity). It does **not** solve persistence, indexing (HNSW / IVFFlat for large numbers of embedding items), metadata filtering, or multi-workflow RAG corpora—you would still have to serialize, store, and load those raw float arrays yourself (which also bloats Temporal's workflow history if passed across activity boundaries).

#### Embedding LLM Drivers with Vercel AI SDK

Provider packages (`@ai-sdk/*`) act as the standardized Vercel AI SDK embedding LLM drivers. Every official provider package implements the SDK's unified `EmbeddingModel` interface alongside its language model interfaces:

- **Built-in provider packages:** You install the provider package for your backend—such as `@ai-sdk/openai`, `@ai-sdk/amazon-bedrock`, `@ai-sdk/google`, or `@ai-sdk/cohere`—and pass its `.embedding()` factory directly to `embedMany()`:

  ```typescript
  import { embedMany } from 'ai';
  import { openai } from '@ai-sdk/openai';
  
  const { embeddings } = await embedMany({
    model: openai.embedding('text-embedding-3-small'),
    values: ['Backstage catalog entity A', 'TechDocs page B'],
  });
  ```

- **OpenAI-compatible & local endpoints:** For self-hosted or non-standard embedding endpoints (like Ollama, vLLM, or LiteLLM), you use `@ai-sdk/openai-compatible` or community providers like `ollama-ai-provider`—no custom HTTP driver code is needed as long as the endpoint exposes `/v1/embeddings`.

#### Important trade-offs

- **In-memory vectors aren’t durable.** A worker restart loses them; a later search would need to regenerate them unless we deliberately cache them.
- **In-memory search doesn’t mean local embedding.** An embedding provider may receive the log text, so provider authorization and data-policy checks still apply.
- **It has a cost.** Embedding a huge log can be slow and expensive; RAM, chunk counts, and provider calls need limits.
- **Semantic search can miss exact evidence.** Keyword search and line-window reads remain important, especially for error codes and stack traces.
- **Temporal workflows shouldn’t hold the vectors.** The work belongs in an Activity or service; workflow history should carry bounded results and references.

### Vectorstores

`@vectorstores` is a TypeScript scope on npm for **vectorstores**, a lightweight framework providing a unified interface for vector databases, document ingestion, and retrieval across Node.js, Deno, Bun, and edge runtimes. Built as a streamlined fork of LlamaIndexTS, it splits functionality into `@vectorstores/core` and separate provider packages.

#### Core & Common Packages

- **`@vectorstores/core`**: Contains core abstractions (`Document`, `VectorStoreIndex`, retrievers, and ingestion building blocks). Install via `npm i @vectorstores/core`.
- **`@vectorstores/vercel`**: Integrates vectorstores with the Vercel AI SDK via `vercelEmbedding` and `vercelTool` helpers.
- **Database & Provider Adapters**: Separate packages for specific backends and integrations—such as `@vectorstores/qdrant`, `@vectorstores/weaviate`, and `@vectorstores/cohere`—installed alongside `@vectorstores/core`.

## Using Mem0 to add and search memories

Mem0 allows you to add memories:

```typescript
import { MemoryClient } from "mem0ai";

const client = new MemoryClient({apiKey: "your-api-key"});

const messages = [
  { role: "user", content: "I'm planning a trip to Tokyo next month." },
  { role: "assistant", content: "Great! I’ll remember that for future suggestions." }
];

await client.add(messages, {
  userId: "alice",
});
```

And retrieve memories:

```typescript
import { MemoryClient } from "mem0ai";

const client = new MemoryClient({apiKey: "your-api-key"});

const query = "I'm craving some pizza. Any recommendations?";
const filters = {
  AND: [
    { user_id: "alice" }
  ]
};

const results = await client.search(query, {
  filters
});
```

### Why delegating RAG to Mem0's driver has hidden friction

Since `mem0ai` is now a confirmed release dependency, the idea of dropping `@vectorstores/*` and piggybacking on Mem0's underlying vector store driver is tempting, but there are two architectural catches in the TypeScript SDK (`mem0ai/oss`):

1. **Mem0 abstracts memory lifecycle, not raw RAG.** Mem0's `add()` pipeline isn't a dumb vector upsert—it runs LLM fact-extraction, deduplication, and conflict resolution (`ADD`/`UPDATE`/`DELETE`) on conversational turns. You don't want Mem0 rewriting or summarizing static Backstage TechDocs or OpenAPI specs when ingesting them for RAG.
2. **Driver encapsulation.** While Mem0's TypeScript SDK supports [several vector store providers](https://docs.mem0.ai/components/vectordbs/overview) (including [pgvector](https://docs.mem0.ai/components/vectordbs/dbs/pgvector), Qdrant, Redis, and an in-memory store), its internal vector store adapters are tailored to Mem0's memory schema (`user_id`, `agent_id`, `run_id`, memory hash) rather than exposing a clean, general-purpose document/chunk RAG interface for your `@vectorstores/*` contract.
