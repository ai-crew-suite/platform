# Analysis Scratchpad

## KNOWLEDGE & RAG: @vectorstores Pre-ANN Filtering, Embedding-Space Versioning & Driver Conformance Checks

## KNOWLEDGE & RAG: Hybrid retrieval and reranking refinements

## KNOWLEDGE & RAG: Content-Addressed Indexing Key Versioning & Chunk Merge Boundaries

## KNOWLEDGE & RAG: Typed Read-Only Retrieval Tools, Strict Scope Intersection & Four-State Source Provenance

## KNOWLEDGE & RAG: Full-Text Context Mode Contract, Budget Reservation & Honest Inclusion Status

## KNOWLEDGE & RAG: Staged Index Generation Publishing, Revision Fencing & Cross-Store Sync Recovery

## External Knowledge Federation Guardrails, Document-Level ACL Boundary & Degraded-Source Reporting

```markdown
Read `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate the Backstage Search / external corpus boundary (`3.5.PL-05`), `embeddingSpaceId` compatibility rules, and acceptance checks.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Document **External Knowledge Store Federation Guardrails, Document-Level Authorization Boundaries, and Partial-Availability Reporting** across `docs/discovery/05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Scope Boundary — Backstage Search & Direct Capabilities First (`05-context-memory-and-rag.md` & `06-backstage-control-plane.md`):**
   - Explicitly exclude generic multi-vendor external vector-database federation (`Qdrant`, `Milvus`, external `pgvector`, OpenAI `vector_stores`) from baseline scope (`3.5.PL-05`); satisfy retrieval via Backstage Search and governed direct source capabilities (`04`), evaluating external store federation only for a concrete enterprise corpus that cannot be served through those paths.
2. **Strict Document-Level Authorization & Anti-Confused-Deputy Rule (`05-context-memory-and-rag.md`):**
   - For any federated external source, forbid relying solely on a shared service-account credential plus a collection-level grant. Require either delegated principal identity propagation or authoritative document-level ACL filtering (`RFC-201`) inside the trusted boundary **before** chunks enter ranking, prompt context, or citations; if document-level authorization cannot be established inside the trusted boundary, forbid exposing the corpus through that path.
3. **Embedding-Space Identity, Provenance, Residency & Degraded-Store Semantics (`05-context-memory-and-rag.md` & `06-backstage-control-plane.md`):**
   - Require exact `embeddingSpaceId` (`modelId` + `dimension` + `prefixVersion`) matching—rejecting same-dimensional but mismatched embedding models.
   - Require mapped provenance (`sourceUrl` / `documentId` / `sourceRevision` / `page`), marking citations with missing URL/version metadata as unverified provenance rather than fabricating links.
   - Enforce `ADR-008` / `3.3.UR-04.2` provider and data-residency checks on federated results, forbid serving cached chunks for remotely deleted documents, and on timeout/outage return partial results from healthy sources while surfacing an explicit `SOURCE_UNAVAILABLE` omission naming only the unsearched source identifier without leaking protected contents.
4. **Subsystem 07 External Federation & Partial-Availability Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 5 verification checks to `07`: (1) a restricted document visible to a backend service credential is blocked when the requesting end user lacks document-level read access (`RFC-201`), (2) an external index built with a same-dimensional but different embedding model is rejected by `embeddingSpaceId` validation, (3) an external hit lacking source URL/revision metadata is surfaced with explicit unverified-provenance status, (4) a remotely deleted document is never served from stale local cache, and (5) an unreachable/timed-out external store reports `SOURCE_UNAVAILABLE` in `omissions` without leaking contents or aborting healthy sources.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `SOURCE_UNAVAILABLE` and `embeddingSpaceId` to confirm `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.
```

## Knowledge & RAG Subsystem Decision Matrix, Calibrated Retrieval Evaluation & Cross-Cutting Acceptance Test

```markdown
Read `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate the Subsystem 05 architectural decision summary, retrieval quality/reranker fallback rules, and Subsystem 07 end-to-end acceptance tests.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Consolidate the **Subsystem 05 Architectural Decision Matrix, Reproducible Calibrated Retrieval Evaluation, Reranker-Failure Policy Parity, and Cross-Cutting RAG Acceptance Scenario** across `docs/discovery/05-context-memory-and-rag.md` and `docs/discovery/07-nfrs-security-observability.md`:

1. **Subsystem 05 Decision Summary & Backend-Independent Lifecycle (`05-context-memory-and-rag.md`):**
   - Record the 6 subsystem architectural guardrails cleanly in `05-context-memory-and-rag.md` anchored to existing planning IDs (`3.5.PL-05`, `3.5.PL-06`, `3.6.PL-17`, `CF-06`, `BD-02`):
     1. *Product Scope:* Start from documented Catalog/TechDocs and session/workflow attachments (`3.5.PL-05/06`, `3.6.PL-17`), gating reusable libraries, multi-connector sync daemons, and external vector-store federation as separate opt-in product decisions.
     2. *Distinct Retrieval Operations:* Separate deterministic required-source pre-reads (`requiredEvidenceSources`), exact text search (`find_exact_text`), hybrid discovery (`search_passages`), bounded windowed reads (`read_source_window`), and optional `full_text` context mode.
     3. *Uniform Policy Predicates Across All Branches:* Enforce identical tenant, principal (`RFC-201`), selected-scope, audience, freshness, and provider-classification (`ADR-008` / `3.3.UR-04.2`) predicates across every retrieval branch **and every degraded/fallback branch** (including when a cross-encoder reranker times out, fails, or reconnects—never bypassing policy or completeness tags during fallback).
     4. *Versioned Extraction & Citation Lineage:* Version `extractorVersion` and `chunkerVersion`, disclose `extractionCompleteness: 'partial'`, and bind every citation to the exact authorized `sourceRevision` and passage location.
     5. *Backend-Independent Index Lifecycle (`CF-06` / `BD-02`):* Specify publication (`indexGeneration`), staleness, immediate ACL suppression, failure/retry fencing, erasure, and rebuild semantics independently of the underlying vector/lexical storage engine.
     6. *Calibrated Retrieval Evaluation:* Prohibit adopting uncalibrated vendor similarity or reranker score thresholds as hard pass/fail cutoffs; evaluate and calibrate thresholds on representative IDP queries using reproducible `(corpusVersion, extractorVersion, chunkerVersion, embeddingSpaceId)` manifests, relevance judgments, security/ACL test cases, latency budgets, and token/compute cost metrics.
2. **Minimum Cross-Cutting RAG Acceptance Scenario (`07-nfrs-security-observability.md`):**
   - Add a dedicated end-to-end verification scenario to `07-nfrs-security-observability.md`: an engineer selects two authorized runbooks (`Runbook A` with a failed OCR page -> `extractionCompleteness: 'partial'`, and `Runbook B` whose read access is revoked after indexing) and executes **exact search**, **hybrid search** (including a simulated **reranker failure and reconnect**), **agentic windowed read**, and **full-text context mode**.
   - Require assertions that across **all four paths** (including during reranker degradation/recovery): (a) `Runbook A` is disclosed as incomplete (`partial`) and evidence is never declared complete, (b) `Runbook B` is suppressed with zero leaked passages or metadata, and (c) `RunStore` (`RFC-501`) and user citations accurately identify the exact `sourceRevision` and passages that actually reached the model.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `reranker` and `calibrated` (or `Cross-Cutting RAG Acceptance`) to confirm `05-context-memory-and-rag.md` and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```

