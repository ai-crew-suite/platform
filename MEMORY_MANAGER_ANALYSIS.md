# Memory Manager Analysis

```markdown
System / Task Instructions: Memory Engine Architectural Evaluation

Evaluate the target memory repository (<Project Name>) against our target platform architecture:
• Control Plane: Spotify Backstage IDP (TypeScript / Node.js ESM backend plugins)
• Durable Execution Engine: Temporal (deterministic workflows + idempotent activities)
• LLM Runtime: Vercel AI SDK (generateText, streamText, middleware, typed tools)
• Persistence Stack: PostgreSQL + pgvector (self-hosted, Apache-2.0 / MIT / BSD license compatible)

Mandatory Analysis Rules

1. Require file-path or symbol citations for every claim. Cite the exact repository file path, class/function symbol, SQL migration, or configuration key backing every finding (e.g., packages/memory/src/postgres/store.ts#PostgresMemoryStore). If a capability is absent or unverified in the source code, explicitly write Not implemented / No evidence in repo—do not infer or extrapolate enterprise features from marketing READMEs or docs.
2. Enforce a uniform Gap & Backport Matrix at the end of every file. Keep the closing comparison table and Patterns to Backport / Patterns Explicitly Rejected / Candidate Requirements & ADR Triggers sections identical in structure across all evaluated projects so they can be merged directly into a formal requirements specification and ADR set.
3. Evaluate against our current implementation. Compare every dimension against our existing baseline implementation (packages/memory-manager) and highlight concrete deltas.

# Memory Engine Evaluation: `<Project Name>`

* **Repository / Package:** `<link / npm / pypi>`
* **Version / Commit Evaluated:** `<tag or commit hash>`
* **Primary Language & License:** `<e.g., TypeScript / Apache-2.0>`
* **Core Memory Paradigm:** `<e.g., Flat Fact Extraction | Bi-Temporal Graph | Tiered Blocks | Working + Semantic>`
* **Evaluation Verdict:** `Adopt Patterns` | `Reference Only` | `Reject`

## 1. Architecture & Data Model

Cite exact SQL migrations, ORM schemas, TypeScript interfaces, or Pydantic models for every finding.

* **1.1 Memory Taxonomy & Separation of Concerns:**
  * How are distinct state classes separated in storage (e.g., ephemeral working/thread state vs. raw append-only event/trace logs vs. distilled semantic facts, user preferences, system policies, or procedural skills)?
  * Are they stored in distinct tables/collections with tailored schemas, or flattened into a single generic `memories` table with a `type` discriminator column?
* **1.2 Core Entities, Identifiers & Scoping Keys:**
  * What are the primary domain entities (`Memory`, `Episode`, `Entity`, `Edge`, `Block`, `Session`) and how are they keyed (UUIDv4, UUIDv7/ULID, deterministic hash)?
  * Which multi-tenant and ownership scope columns exist natively on the primary tables (`tenant_id`, `org_id`, `user_id`, `agent_id`, `session_id`, `resource_id`), and are they enforced via composite primary/unique keys or foreign-key constraints?
* **1.3 Storage Engines, Extensions & Persistence Adapters:**
  * What storage backends are required vs. optional (e.g., PostgreSQL + `pgvector`, `pg_trgm`, Redis, Neo4j/FalkorDB, Qdrant, SQLite)?
  * Does the project implement a clean repository/storage-adapter interface (allowing custom PostgreSQL drivers), or is SQL/Cypher tightly coupled to core business logic?
* **1.4 Indexing Strategy & Rebuildability:**
  * What physical indexes are created (HNSW vs. IVFFlat vector indexes, GIN/GiST `tsvector` full-text indexes, composite B-tree scope indexes, partial indexes for active records)?
  * Are vector embeddings and secondary indexes **derived artifacts** that can be deterministically rebuilt from canonical relational/text columns if the embedding model or dimensions change?
* **1.5 Versioning, Mutation & Temporal Semantics:**
  * How does the schema represent change over time: destructive in-place `UPDATE`/`DELETE`, append-only supersession chains (`superseded_by`, `version`), or bi-temporal validity intervals (`valid_at`, `invalid_at`, `created_at`, `expired_at`)?
  * How are soft-deletes, tombstones, and lifecycle states (`provisional`, `active`, `deprecated`, `revoked`) modeled in the schema?
* **1.6 Relational & Graph Topology:**
  * How are relationships between memories, source conversation turns, entities, and external Backstage/catalog resources modeled (normalized junction tables, adjacency lists, recursive CTEs, JSONB metadata pointers, or native graph edges)?
  * Does the schema preserve provenance links back to the exact source message/run IDs (`source_episode_id`, `trace_id`) that produced a memory?
* **1.7 Schema Evolution & Migration Discipline:**
  * How are DDL changes and schema migrations packaged and executed (declarative migrations, programmatic `CREATE IF NOT EXISTS` at startup, versioned migration tables), and how cleanly do they fit multi-instance rolling deployments?

## 2. Ingestion, Extraction & Promotion Pipeline

Trace the end-to-end write lifecycle from raw conversational events or tool outputs to durable, consolidated memory. Cite exact pipeline handlers, prompts, queues, and state transitions.

* **2.1 Write-Path Architecture & Execution Timing:**
  * How does data enter the memory system—synchronously on the hot path during an agent turn, asynchronously via background workers/queues, or triggered explicitly by agent tool calls?
  * How does the design balance turn latency against memory freshness, and where are the natural transaction or checkpoint boundaries?
* **2.2 Signal Filtering, Extraction & Granularity:**
  * How does the pipeline decide *what is worth remembering* versus discarding noise (e.g., rule-based pre-filters, entropy/intent gates, LLM extraction prompts, or structured Zod/JSON schema extraction)?
  * How are raw transcripts transformed—chunked verbatim, distilled into atomic facts, summarized into narrative episodes, or compiled into structured user/entity profiles?
* **2.3 Deduplication, Conflict Resolution & Consolidation:**
  * When new information overlaps with or contradicts existing memories, how does the system reconcile them (e.g., deterministic hashing, embedding similarity thresholds, LLM-driven `ADD/UPDATE/DELETE/NOOP` classification, or append-only supersession)?
  * How does it handle progressive consolidation over time—such as merging fragmented observations into higher-level reflections, adjusting confidence/proof weights, or decaying stale facts?
* **2.4 Concurrency, Ordering & Race-Condition Handling:**
  * What happens when multiple turns, parallel tool calls, or concurrent agent workflows attempt to extract and mutate memories for the same user or resource simultaneously?
  * How does the pipeline preserve causal ordering or prevent lost updates (e.g., optimistic locking, per-scope serialization keys, idempotency keys, or append-only logs)?
* **2.5 Cost, Batching & Backpressure Controls:**
  * How many LLM calls and embedding operations are triggered per turn or batch, and what mechanisms exist to batch, debounce, rate-limit, or fall back gracefully when extraction providers throttle or fail?

## 3. Retrieval & Context Assembly

Trace the read path from incoming user intent to the final compiled prompt payload sent to the LLM. Cite exact retrievers, rankers, prompt builders, and SDK hooks.

* **3.1 Retrieval Triggering & Query Formulation:**
  * Does retrieval run blindly on every turn, or does an intent classifier/router decide *when* memory lookup is warranted versus skipping small talk?
  * How is the search query constructed—raw user message, sliding conversation window, LLM-rewritten/decomposed sub-queries (fan-out), or structured entity/filter extraction?
* **3.2 Multi-Signal Search, Scoring & Reranking:**
  * How does the engine combine retrieval signals (e.g., dense vector similarity, lexical/BM25 `tsvector`, graph neighborhood traversal, metadata predicates) and fuse scores (e.g., Reciprocal Rank Fusion, weighted linear combination, cross-encoder reranking)?
  * How do temporal recency, decay curves, access frequency, and confidence/proof weights influence final ranking?
* **3.3 Context Compilation, Framing & Prompt Placement:**
  * How are retrieved memories formatted and injected into the prompt—static system prompt sections, dynamic XML/Markdown reference blocks, synthetic tool-call messages, or agent-invoked retrieval tools?
  * How does the system structurally separate **authoritative instructions** from **retrieved memory records** (e.g., framing memories as untrusted historical context rather than system directives)?
* **3.4 Prompt Prefix & KV-Cache Stability:**
  * Where in the message array are stable profile blocks versus dynamic per-turn search results placed, and how does the assembly pipeline avoid invalidating provider KV-caches on every turn?
* **3.5 Token Budgeting, Compaction & Overflow Strategy:**
  * How does the system enforce token or item budgets across competing memory tiers (e.g., core profile vs. episodic summaries vs. semantic hits), and how does it handle overflow (truncation, progressive summarization, or agent-controlled paging)?
* **3.6 Vercel AI SDK & Agent Loop Integration:**
  * How cleanly does retrieval integrate with Vercel AI SDK primitives (`generateText`, `streamText`, `LanguageModelV1Middleware` / `wrapLanguageModel`, `tool()` definitions, or `prepareStep`)?
  * How does it support multi-step tool loops—does memory stay static for the whole `generateText` run, or can it refresh/query dynamically between steps?

## 4. Security, Trust & Threat Mediation

Evaluate the system from an adversarial threat-modeling perspective. Cite exact middleware, SQL predicates, trust-state checks, redaction hooks, or explicitly note `Not implemented / No evidence in repo`.

* **4.1 Multi-Tenant, Workspace & RBAC Isolation:**
  * How are isolation boundaries (`tenant_id`, `org_id`, `user_id`, `agent_id`, Backstage catalog entity ownership) enforced on *both* read and write paths?
  * Are tenant/user filters applied as **hard pre-ranking database predicates** (`WHERE` clauses or PostgreSQL Row-Level Security) before vector similarity search, or dangerously applied as post-retrieval filters?
* **4.2 Indirect Prompt Injection & Memory Poisoning Defenses:**
  * What prevents malicious instructions embedded in external tool outputs (e.g., GitHub PRs, logs, customer tickets, web pages) from being extracted as durable facts, user preferences, or system directives?
  * Does the architecture implement **taint tracking**, **provenance trust tiers** (e.g., `trusted_user` vs. `untrusted_external_tool`), or **quarantine/provisional promotion gates** before external data becomes permanent memory?
* **4.3 Pre-Persistence DLP, Secret & PII Redaction:**
  * Where in the ingestion pipeline can secrets (API keys, JWTs, credentials), PII/PHI, or sensitive payload fields be scrubbed *before* text is passed to an external LLM extractor, embedded into vectors, or written to disk?
  * Does redaction happen deterministically on raw inputs before extraction, or does it rely unreliably on LLM prompt instructions?
* **4.4 Cross-Agent Sharing & Privilege Escalation Controls:**
  * When multiple agents or workflow steps share memory scopes (e.g., `private` vs. `team/shared` vs. `global`), how does the system prevent a lower-privileged agent or user from reading or mutating higher-privileged memory?
  * Can access to shared memory spaces be dynamically revoked when a user leaves a Backstage group or loses catalog permissions?
* **4.5 Retrieval Context Sandboxing & Instruction Hierarchy:**
  * At prompt-assembly time, how are retrieved memories structurally isolated from system instructions (e.g., randomized XML delimiters, explicit untrusted-data framing, escaping control tokens) so a stored memory cannot override tool-call guardrails?
* **4.6 Cryptographic Integrity & Tamper Resistance:**
  * Does the system protect stored memories, audit events, or sensitive profile blocks against tampering or unauthorized reads (e.g., content hashing, envelope encryption for sensitive fields, signed provenance metadata)?

## 5. Lifecycle, Governance & Compliance

Evaluate how stored memories are inspected, corrected, expired, erased, and audited over their full lifespan. Cite exact API endpoints, SQL cascade/tombstone logic, background sweepers, or note `Not implemented / No evidence in repo`.

* **5.1 User-Facing Inspection, Transparency & Self-Service Control:**
  * What APIs or UI primitives exist for end users to list, search, inspect provenance ("Why does the agent think this?"), manually edit, or delete their own stored memories?
  * Does the system support an **ephemeral / incognito session mode** where turns execute without reading from or writing to durable long-term memory?
* **5.2 Targeted vs. Cascading Erasure Semantics:**
  * How does deletion propagate across derived artifacts—when a user deletes a source episode or fact, does it automatically purge or invalidate downstream embeddings, consolidated summaries, graph edges, and reflection nodes?
  * Is deletion executed via hard `DELETE`, soft-delete flags (`deleted_at`), or cryptographic erasure (destroying per-user/per-tenant encryption keys)?
* **5.3 Asynchronous Erasure Workflows & Tombstone Propagation:**
  * Can large-scale or multi-store erasure requests (e.g., offboarding a user or purging a Backstage catalog entity) run asynchronously with verifiable job status tracking (`pending` -> `in_progress` -> `completed` / `failed`)?
  * How does the system prevent in-flight background extraction workers from resurrecting a memory that was deleted while an async job was still running (e.g., tombstone barriers or epoch/generation watermarks)?
* **5.4 Retention Policies, TTLs & Data Minimization:**
  * How are time-to-live (TTL) rules and retention policies configured—globally, per tenant, per memory tier (e.g., 7-day raw traces vs. 90-day episodic summaries vs. durable preferences), or per Backstage entity?
  * How do changes to retention policies apply to *existing* historical records (retroactive migration/re-computation vs. write-time expiration stamps only)?
* **5.5 Immutable Audit Trails & Compliance Reporting:**
  * Are memory mutations (`CREATE`, `UPDATE`, `PROMOTE`, `ACCESS`, `DELETE`, `PURGE`) recorded in an append-only, tamper-evident audit log capturing actor identity, trigger source (user vs. background consolidation vs. admin), timestamp, and reason?
  * Does the audit log scrub sensitive memory payload text while preserving the metadata required to prove compliance during an audit?
* **5.6 Export, Portability & Backup Hygiene:**
  * Can a user or tenant export their complete memory graph/profile in a structured, portable format (JSON/JSONL)?
  * How does the architecture account for point-in-time database backups (e.g., preventing restored backups from re-introducing erased user records via a post-restore tombstone replay log)?

## 6. Platform Integration & Operational Readiness

Evaluate how cleanly the system operates in a self-hosted TypeScript/Node.js + Backstage + Temporal production environment. Cite exact package manifests, worker/activity bindings, telemetry hooks, and error-handling paths.

* **6.1 Temporal Durability, Determinism & Replay Safety:**
  * How cleanly do memory reads, extractions, consolidations, and erasures decompose into **deterministic Workflow orchestration** and **idempotent Temporal Activities**?
  * Are all non-deterministic operations (LLM calls, embedding generation, UUIDs, wall-clock timestamps, vector I/O) isolated outside workflow replay paths, with deterministic idempotency keys preventing duplicate memory mutations on Activity retry?
* **6.2 Backstage IDP & Plugin Architecture Fit:**
  * How well does the module fit Backstage's backend plugin ecosystem (dependency injection via `coreServices`, clean TypeScript interfaces, decoupling from Express/Fastify HTTP specifics)?
  * Can memory scopes bind naturally to Backstage Catalog entities (`User`, `Group`, `Component`, `System`) and Backstage identity/permission policies without forcing a parallel user-directory sync?
* **6.3 TypeScript, ESM & Dependency Hygiene:**
  * Is the codebase native TypeScript with strict typing (`strict: true`, zero `any` leaks), clean ESM exports, and zero required Python sidecars or native C++/Rust binary compilation hurdles?
  * What are the exact licenses of the core package and its transitive dependencies (verifying **Apache-2.0 / MIT / BSD** compatibility and flagging any **GPL / AGPL / SSPL** viral or source-available restrictions)?
* **6.4 Multi-Instance Coordination & Stateless Scaling:**
  * Can multiple stateless Backstage backend and Temporal worker replicas run concurrently without local filesystem state, in-memory singleton locks, or split-brain cache invalidation issues?
* **6.5 Failure Modes, Graceful Degradation & Circuit Breaking:**
  * What happens to an active agent workflow when the memory store, vector index, or background LLM extractor is degraded, rate-limited, or unreachable (`503`)?
  * Does the design support **fail-open read degradation** (continuing the workflow without long-term memory rather than failing the turn) and **durable retry queues** for deferred writes?
* **6.6 Observability, Telemetry & Evaluation Hooks:**
  * Does the engine emit structured **OpenTelemetry (OTel)** traces, spans, and metrics for retrieval latency, cache hit rates, token consumption, extraction counts, and recall quality?
  * Does it expose clean fixtures, deterministic mocks, or evaluation hooks (e.g., for Promptfoo / DeepEval) to regression-test retrieval precision and prompt-injection resistance in CI?

## 7. Unscripted Observations & Notable Design Gems

Beyond the structured criteria above, inspect the codebase for clever abstractions, developer ergonomics, performance optimizations, or novel safety patterns worth noting.

* **Standout Features & Clever Mechanics:** What specific features, algorithms, prompt designs, or internal primitives in this codebase are genuinely interesting, unusually well-engineered, or solve a subtle problem elegantly?
* **Surprising Trade-offs or Hidden Gotchas:** What non-obvious architectural bottlenecks, failure modes, or clever workarounds appear in the implementation details (e.g., concurrency locks, token-counting shortcuts, retry loops, or cache invalidation tricks)?
* **Developer Experience (DX) & API Ergonomics:** What stood out about how developers configure, test, debug, or inspect this memory system in practice?

* **Standout Features & Clever Mechanics:** What specific features, algorithms, prompt designs, or internal primitives in this codebase are genuinely interesting, unusually well-engineered, or solve a subtle problem elegantly?
* **Surprising Trade-offs or Hidden Gotchas:** What non-obvious architectural bottlenecks, failure modes, or clever workarounds appear in the implementation details (e.g., concurrency locks, token-counting shortcuts, retry loops, or cache invalidation tricks)?
* **Developer Experience (DX) & API Ergonomics:** What stood out about how developers configure, test, debug, or inspect this memory system in practice?

## 8. Gap Comparison Against Current Implementation

| Capability / Dimension | `<Project Name>` Approach | Our Current Implementation | Delta / Assessment |
| :--- | :--- | :--- | :--- |
| **Memory Types & Lifecycle** | | | |
| **Storage & Schema** | | | |
| **Extraction & Reconciliation** | | | |
| **Hybrid Retrieval & Ranking** | | | |
| **Tenant Isolation & Security** | | | |
| **Audit & Erasure** | | | |

## 9. Backport Candidates & Architectural Decisions
* **Patterns to Backport (High Value):**
  * `<Feature / Pattern>` — *Why it fits our constraints and which subsystem/table it impacts.*
* **Patterns Explicitly Rejected (Anti-Patterns for Us):**
  * `<Feature / Pattern>` — *Why it conflicts with Temporal, PostgreSQL-only, compliance, or TypeScript constraints.*
* **Candidate Requirements & ADR Triggers:**
  * List any formal requirements (`REQ-MEM-XXX`) or Architecture Decision Records (`ADR-XXX`) this analysis should feed into.
```

### Recommended 6-Group Evaluation Structure

| Group                                                        | Core Focus                                                   | Why It Warrants Its Own Top-Level Group                      |
| ------------------------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **1. Architecture & Data Model**                             | Storage engines, schema design, memory taxonomy, indexing, and versioning/supersession. | Isolates pure data modeling and PostgreSQL/`pgvector` compatibility from runtime execution concerns. |
| **2. Ingestion, Extraction & Promotion Pipeline**            | Hot vs. async write paths, LLM extraction, deduplication, conflict resolution, and consolidation. | Focuses specifically on write-path mechanics, cost/latency trade-offs, and how raw turns become structured memory. |
| **3. Retrieval & Context Assembly**                          | Hybrid search/ranking, Vercel AI SDK integration, token budgeting, and prompt/KV-cache stability. | Separates read-path relevance and prompt compilation from ingestion mechanics. |
| **4. Security, Trust & Threat Mediation** *(New)*            | Multi-tenant RBAC, taint tracking, indirect prompt injection defense, pre-persistence DLP/secret redaction, and cross-agent isolation. | Forces explicit adversarial analysis (e.g., poisoned tool outputs entering durable memory or cross-tenant vector leakage) instead of burying security under general enterprise fit. |
| **5. Lifecycle, Governance & Compliance** *(New)*            | User-facing inspection UI/APIs, targeted vs. cascading GDPR erasure, asynchronous deletion workflows, retention/TTL sweepers, and immutable audit logs. | Ensures compliance and "Manage My Memory" workflows are evaluated with concrete API and schema evidence. |
| **6. Platform Integration & Operational Readiness** *(Refined)* | Temporal Activity idempotency/determinism, TypeScript/Node ecosystem fit, dependency/license hygiene, observability (OTel/tracing), and failure/degradation modes. | Keeps execution-engine durability, licensing (Apache-2.0), and production operability sharply focused. |

### Recommended 6-Group Evaluation Structure

Two Prompt-Hardening Rules for Your Evaluation Runs

When you feed this expanded rubric to your analysis model for each repository, enforce two structural constraints so the output stays actionable for your subsequent ADR and requirements phases:

1. **Require file-path or symbol citations for every claim.** Instruct the model to cite the exact repository file, class, SQL migration, or configuration key backing each finding (or explicitly write `Not implemented / No evidence in repo`) so it cannot hallucinate enterprise features from marketing READMEs.
2. **Enforce a uniform Gap & Backport Matrix at the end of every file.** Keeping the closing comparison table and `Backport` / `Reject` / `ADR Trigger` sections identical across all seven files makes it straightforward to merge them into a single formal requirements spec afterward.

## Flat fact extraction vs. bi-temporal knowledge graphs vs. agent-edited memory blocks

### Flat Fact Extraction

*Representative projects: Mem0, Supermemory*

In this model, a background or post-turn LLM pipeline distills raw conversation logs into standalone, atomic natural-language sentences (e.g., *"User prefers TypeScript over Python"*) and stores them as vector embeddings with metadata tags.

- **How updates work:** When new messages arrive, the extractor retrieves semantically similar existing facts and instructs an LLM to emit a mutation decision: `ADD` (new fact), `UPDATE` (overwrite existing fact), `DELETE` (contradicted fact), or `NOOP` (redundant).
- **Strengths:** Simple PostgreSQL/`pgvector` schema, low retrieval latency, and easy user-facing inspection ("View/Delete your saved facts").
- **Weaknesses:** Overwriting (`UPDATE`) destroys historical truth—you lose *when* a fact changed or *why*. Multi-hop reasoning across connected entities (e.g., *"Which team owns the service that failed last Tuesday?"*) is weak because facts live as isolated text rows.

### Bi-Temporal Knowledge Graphs

*Representative projects: Graphiti (Zep)*

Instead of isolated sentences, an ingestion pipeline extracts **entities (nodes)** and **relationships (edges)** while tracking **two distinct timelines** on every edge:

1. **Valid Time (`valid_at` / `invalid_at`):** When the fact was actually true in the real world (e.g., *"Service A migrated to EKS on Nov 1"*).
2. **Transaction Time (`created_at` / `expired_at`):** When the system learned about or superseded that record in the database.

- **How updates work:** Contradictory facts never overwrite or delete old edges. Instead, the engine marks the old edge's `invalid_at` timestamp and creates a new active edge, preserving full point-in-time state.
- **Strengths:** Superior multi-hop traversal across systems/people/incidents, strong temporal reasoning (*"What was true before the migration?"*), and built-in audit history.
- **Weaknesses:** High ingestion cost (multiple LLM calls per turn for entity resolution and edge invalidation), complex graph traversal queries, and a heavier operational footprint if it requires a dedicated graph database instead of relational SQL.

### Agent-Edited Memory Blocks

*Representative projects: Letta (formerly MemGPT), Mastra Working Memory*

Inspired by operating system virtual memory, the agent's context window is divided into **Core Memory** (named, size-bounded text or schema blocks pinned directly into the system prompt, such as `user_profile` or `active_task`) and **Archival/Recall Storage** (external searchable history).

- **How updates work:** The LLM itself is given explicit tool calls (`core_memory_append`, `core_memory_replace`, `archival_memory_search`) and decides *during the turn* when to rewrite its own pinned prompt blocks or page older details in and out of external storage.
- **Strengths:** Zero-latency deterministic availability of critical rules/preferences (always present in the system prompt without vector search misses) and transparent, human-readable state blocks.
- **Weaknesses:** Relies heavily on the model's tool-calling discipline (models can forget to update blocks, bloat them, or corrupt formatting) and introduces side-effect mutations mid-turn that require careful idempotency handling in durable execution engines like Temporal.

### Side-by-Side Comparison

| Dimension                   | Flat Fact Extraction                                     | Bi-Temporal Knowledge Graph                                  | Agent-Edited Memory Blocks                                  |
| --------------------------- | -------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| **Primary Data Unit**       | Atomic text sentences + embeddings                       | Entity nodes + timestamped relationship edges                | Named, bounded prompt blocks + archival store               |
| **Who Mutates Memory?**     | Out-of-band extractor LLM                                | Out-of-band graph builder LLM                                | The active agent LLM via tool calls                         |
| **Handling Contradictions** | In-place `UPDATE` or `DELETE`                            | Soft-invalidation via `invalid_at` timestamps                | Direct text replacement inside the block                    |
| **Retrieval Mechanism**     | Hybrid vector + lexical top-K search                     | Graph traversal + temporal & semantic filtering              | Always-in-prompt (Core) + tool-driven search (Archival)     |
| **Temporal Durability Fit** | **High** — runs cleanly as a post-turn Temporal Activity | **Moderate** — high activity fan-out & LLM call volume per turn | **Trickier** — mid-turn tool mutations must be checkpointed |
| **PostgreSQL-Only Fit**     | **Native** (`pgvector` + `tsvector`)                     | **Hard** (usually expects Neo4j/FalkorDB or heavy recursive SQL) | **Native** (standard relational rows / JSONB columns)       |

## Google AI Mode Memory Management (tiered context-engineering design)

The Memory Paradigm: Tiered Hybrid Context Assembly

Instead of picking one of the three paradigms we just compared, AI Mode separates memory by **volatility, trust level, and retrieval cost**:

- **Explicit Durable Claims (Structured Facts & Directives):** Direct user instructions ("remember X", "never do Y") and high-confidence facts are extracted into concise, timestamped statements. These behave similarly to **flat fact extraction**, except they are separated into strict *negative/override constraints* (which filter conflicting data before prompt assembly) and *general preferences* injected into system context. [[1](https://www.theverge.com/news/758624/google-gemini-ai-automatic-memory-privacy-update), [2](https://www.simular.ai/articles/google-ai-mode)]
- **Tiered Episodic Summaries (Compressed Session History):** Rather than stuffing raw transcripts into the prompt, past conversations and search sessions are distilled into compressed, timestamped summaries and recent query logs. When a new turn starts, a pre-generation retrieval step selects only the summaries and past requests semantically or topically relevant to the current query. [[1](https://mem0.ai/library/llms-and-models/how-memory-works-in-google-ai-chatbots-and-agents), [2](https://www.simular.ai/articles/google-ai-mode)]
- **Federated Tool Retrieval ("Personal Intelligence"):** Rather than duplicating all user data into one giant memory index, AI Mode uses opt-in connectors (Gmail, Calendar, Drive, Photos, Wallet) as **on-demand retrieval tools**. When intent requires it, the orchestrator fans out parallel sub-queries across the web and personal data sources, assembling only the relevant snippets into the prompt. [[1](https://www.honeyb.ai/blog/google-ai-mode-io-2026), [2](https://www.simular.ai/articles/google-ai-mode), [4](https://coachdo.com/google-search-personalization-november-2026/)]
- **Ephemeral Thread Isolation:** Features like "Temporary threads" bypass long-term profile injection completely, keeping session state strictly scoped to the active window.

### What Accounts for the Recent Performance Jump?

The noticeable leap in responsiveness and relevance comes from four concrete architectural shifts rolled out across 2026:

| **Driver**                                      | **What Changed**                                             | **Why It Improves Memory & Prompting**                       |
| ----------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| **Model Upgrade (Gemini 3 / 3.5 Flash)**        | AI Mode transitioned globally to **Gemini 3.5 Flash** (with 1M-token context and native reasoning/thinking). | Faster inference allows the orchestrator to spend more compute budget *before* generating the final answer—evaluating which memories apply and ignoring tangential noise. |
| **Aggressive Parallel Query Fan-Out**           | Complex prompts trigger 5–11 parallel sub-queries simultaneously across web indexes and personal context rather than a single lookup. | Memory retrieval is no longer tied to a single embedding similarity score on the raw user prompt; sub-queries pull targeted facts for each sub-intent. |
| **Pre-Prompt Relevance Filtering & Guardrails** | Stronger scoping rules distinguish *background user context* from *active task intent*, suppressing irrelevant profile facts and applying negative overrides first. | Prevents "context pollution" (where an old, unrelated preference derails a new technical question), which was a common failure mode in early RAG-based memory. |
| **Implicit Context Caching**                    | Gemini 3 models use prefix-based **implicit context caching** (with up to 24-hour TTLs). | Stable system instructions and durable user profile blocks stay cached in KV memory across multi-turn sessions, cutting latency and allowing richer context without degrading speed. |

### Takeaway for Your Backstage Memory Manager

Notice how closely this mirrors a **decoupled, multi-table architecture** rather than a single monolithic memory library:

1. **Separate stores by lifecycle:** Keep *hard rules/negative overrides*, *durable user/entity facts*, and *compressed episodic summaries* in distinct structures with different retention and retrieval rules.
2. **Filter before ranking:** Apply strict tenant/user/negative-constraint predicates *before* semantic similarity scoring.
3. **Keep external systems federated:** Don't ingest every Backstage catalog entity or Jira ticket into vector memory—use tool calls for live source-of-truth lookups and reserve memory for distilled preferences, decisions, and cross-session continuity.

### Open-Source Projects Using Multi-Layered Hybrid Memory

These projects separate volatile working state, distilled user profiles, searchable episodic records, and governance controls rather than relying on a single vector table:

- ***\**\*[OpenViking](https://github.com/volcengine/OpenViking)\*\**\* (`volcengine/OpenViking`):** Organizes agent memory, knowledge RAG, and skills as a tiered virtual filesystem (`viking://`) with directory-level generated summaries. Agents scan lightweight summaries first before drilling down into full artifacts, keeping token usage low and making stored state directly inspectable. *(Note: AGPL-3.0 licensed—treat as a design reference if you require Apache-2.0 compatibility).*
- ***\**\*[Agent-MemoryForge](https://github.com/hellangleZ/Agent-MemoryForge)\*\**\* (`hellangleZ/Agent-MemoryForge`):** A dedicated memory plane built around strict separation of concerns—isolating short-term conversation checkpoints, active task working memory, durable user preferences, semantic facts/decisions, and graph relationships behind an async distillation pipeline and tenant/workspace RBAC.
- ***\**\*[Aegis Memory](https://github.com/quantifylabs/aegis-memory)\*\**\* (`quantifylabs/aegis-memory`):** An Apache-2.0, self-hostable engine built specifically on **PostgreSQL + `pgvector`**. It partitions memory by scope (`private`, `shared`, `global` per agent) and implements reflection and cross-agent handoff patterns.
- ***\**\*[Memobase](https://github.com/memodb-io/memobase)\*\**\* (`memodb-io/memobase`):** Focuses on **profile-based long-term memory**, separating structured, evolving user profiles (deterministic attributes and preferences) from time-stamped episodic events rather than flattening everything into unstructured embeddings.
- ***\**\*[dsh-auto-memory](https://github.com/AskTheWay/dsh-auto-memory)\*\**\* (`AskTheWay/dsh-auto-memory`):** A TypeScript memory harness worth inspecting specifically for **governance and prompt-injection defense**—it implements a 4-state trust machine, evidence chains, and audited context injections.

### Technical Articles & Architecture Guides

If you want deep engineering blueprints on **context compilation, KV-cache stability, and tiered retrieval pipelines**, these resources cover the exact mechanics:

- ***\**\*[Architecting Efficient Context-Aware Multi-Agent Frameworks for Production](https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/)\*\**\* (Google Developers Blog):** Details the **Context-as-a-Compiled-View** pattern used in Google's Agent Development Kit (ADK). It explains how to separate durable storage (Session event logs, Memory stores, externalized Artifacts) from ephemeral Working Context using ordered compilation processors, compaction, and context caching.
- ***\**\*[Designing Tiered Agentic Memory for LLMs](https://medium.com/google-cloud/mastering-ais-mind-designing-tiered-agentic-memory-for-llms-4b747afb62c9)\*\**\* (Google Cloud Community):** Breaks down a 4-tier architecture (Working, Episodic, Semantic/Relational, and Persistent Archival) alongside a production "brain loop" covering intent routing (skipping retrieval on small talk), parallel retrieval, token budgeting, and framing retrieved memories as *untrusted reference data* to prevent prompt injection.
- ***\**\*[Agent Memory Architecture: 3 Tiers for Production AI Agents](https://delos.so/blog/agent-memory-architecture-enterprise)\*\**\* (Delos Engineering):** Covers practical production write policies—specifically why you should **read on the hot path and write in the background** at session boundaries, batch consolidation to cut LLM extraction costs by 10x–100x, and keep raw episodic logs separate from derived semantic facts.
- ***\**\*[AI Agent Memory: Complete Guide & Architecture](https://mem0.ai/library/agent-memory/memory-in-agents-what-why-and-how)\*\**\* (Mem0 Engineering Library):** Maps out multi-signal retrieval (fusing semantic embeddings, BM25 lexical search, and entity linking), single-pass `ADD`-only extraction vs. destructive updates, and enterprise governance boundaries.
- ***\**\*[Awesome-Memory-for-Agents](https://github.com/TsinghuaC3I/Awesome-Memory-for-Agents)\*\**\* (TsinghuaC3I):** A curated index of recent systems papers—including **HiMem** (hierarchical long-term memory), **TiMem** (temporal-hierarchical consolidation), and **MAGMA** (multi-graph agentic memory)—if you want academic benchmarks on long-horizon consolidation.

### Key Architectural Pattern to Note: KV-Cache Preservation

One subtle takeaway across these guides (and modern frontier runtimes) is **prefix stability**:

- Mutating a "live memory block" at the very top of your system prompt on every single turn invalidates the LLM's prefix KV-cache, spiking latency and token costs.
- Keep **persistent rules and stable user profiles** at the top of the prompt (where they stay cached across turns), and append **dynamic per-turn retrieval results** either near the tail of the message history or via tool-call responses.