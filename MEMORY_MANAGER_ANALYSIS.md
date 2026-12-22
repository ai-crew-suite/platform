# Memory Manager Analysis

```markdown
# Memory Engine Evaluation: `<Project Name>`

* **Repository / Package:** `<link / npm / pypi>`
* **Version / Commit Evaluated:** `<tag or commit hash>`
* **Primary Language & License:** `<e.g., TypeScript / Apache-2.0>`
* **Core Memory Paradigm:** `<e.g., Flat Fact Extraction | Bi-Temporal Graph | Tiered Blocks | Working + Semantic>`
* **Evaluation Verdict:** `Adopt Patterns` | `Reference Only` | `Reject`

## 1. Architecture & Data Model

* **Memory Taxonomy & Tiers:** How does it classify state (e.g., working/short-term vs. episodic, semantic facts, preferences, policies, traces)?
* **Storage Engines & Indexing:** What databases and indexes are required (e.g., PostgreSQL + `pgvector`, full-text `tsvector`, Neo4j/graph DB, Redis)? Are secondary indexes rebuildable from a primary source of truth?
* **Schema & Identifiers:** How are records keyed, deduplicated (e.g., content hashing, semantic similarity), and versioned or superseded (`superseded_by`, `valid_at` / `invalid_at`)?

## 2. Ingestion, Extraction & Promotion Pipeline

* **Write Path (Hot vs. Async):** Does memory extraction happen synchronously inside the agent turn or asynchronously in background workers?
* **Conflict Resolution & Deduplication:** How does it reconcile contradictory or duplicate facts (e.g., LLM `ADD/UPDATE/DELETE/NOOP`, deterministic gates, confidence/proof counts)?
* **Taint & Trust Controls:** How does it prevent prompt injection or unverified tool outputs from being promoted into durable long-term memory?

## 3. Retrieval & Context Assembly

* **Query & Ranking Strategy:** How does it retrieve context (e.g., pure vector, hybrid lexical + semantic + RRF, graph traversal, reranking)?
* **Vercel AI SDK Integration:** How does retrieved memory map into `generateText` / `streamText` (e.g., static system prompt block injection vs. agent-invoked tools vs. middleware)?
* **Token Budget & Context Control:** How does it cap, summarize, or page memory to stay within model context windows?

## 4. Enterprise & Platform Fit (Backstage + Temporal)

* **Temporal Durability & Idempotency:** Can ingestion, consolidation, and erasure be modeled as idempotent Temporal Activities without duplicate writes on retry?
* **Multi-Tenant & RBAC Isolation:** How are `tenant_id`, `user_id`, and `agent_id` enforced (e.g., hard pre-ranking `WHERE` predicates, PostgreSQL RLS, container tags)? Can permissions be revoked dynamically?
* **Pre-Persistence DLP & Redaction:** Are there clean hooks to scrub secrets, PII, or tokens *before* embedding or persistence?
* **User Inspection, Erasure & Auditability:** Does it support user-facing memory listing, targeted deletion, cascading erasure, and immutable audit trails/tombstones?
* **Operational & Licensing Fit:** Any native binaries, mandatory Python sidecars, GPL/AGPL dependencies, or hosted-only cloud assumptions that conflict with a self-hosted TypeScript/Node Backstage deployment?

## 5. Gap Comparison Against Current Implementation

| Capability / Dimension | `<Project Name>` Approach | Our Current Implementation | Delta / Assessment |
| :--- | :--- | :--- | :--- |
| **Memory Types & Lifecycle** | | | |
| **Storage & Schema** | | | |
| **Extraction & Reconciliation** | | | |
| **Hybrid Retrieval & Ranking** | | | |
| **Tenant Isolation & Security** | | | |
| **Audit & Erasure** | | | |

## 6. Backport Candidates & Architectural Decisions
* **Patterns to Backport (High Value):**
  * `<Feature / Pattern>` — *Why it fits our constraints and which subsystem/table it impacts.*
* **Patterns Explicitly Rejected (Anti-Patterns for Us):**
  * `<Feature / Pattern>` — *Why it conflicts with Temporal, PostgreSQL-only, compliance, or TypeScript constraints.*
* **Candidate Requirements & ADR Triggers:**
  * List any formal requirements (`REQ-MEM-XXX`) or Architecture Decision Records (`ADR-XXX`) this analysis should feed into.

```

## Flat fact extraction vs. bi-temporal knowledge graphs vs. agent-edited memory blocks

