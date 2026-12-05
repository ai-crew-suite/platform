# Analysis Scratchpad

## CHAT: General Assistant / Triage workflow

Because every chat session runs a **workflow definition**, check whether you want a **built-in "General Assistant / Triage" workflow** (or if your architecture intentionally leaves *all* concrete agent/workflow definitions to the separate agent/workflow plugins, parallel to `SD-07` / `OOS-14` where the Platform repo ships zero concrete vendor drivers). Right now, your architecture treats the Platform as the **runtime & control plane**—meaning the chat UI interacts with whichever approved workflow/agent plugins are installed in that Backstage instance.

## CHAT: Letting the User Switch Allowed Models via `/model`

WebUI has a `/model` command in its chat interface to change models.

### Does Letting the User Switch Allowed Models via `/model` Make Sense?

Yes—when the active workflow's `DefinitionManifest` and administrative policy permit multiple models/tiers for that run/session.

Specifically:

- **Between turns in a durable session (`P7` / `RFC-501`):** Switching models before sending the next follow-up turn is completely deterministic because the new run starts with the newly selected `modelId` / `tier` pinned in its run input.
- **Mid-run during an active multi-step workflow (`RFC-002`):** A `/model <modelId>` command works cleanly as a **typed control-plane steering signal** (`steer` with `modelOverride: '<modelId>'`), taking effect on the **next** `ModelExecutor` Activity invocation—while any already-completed step stays pinned to the model it ran with (`RFC-002` §2.1, preserving full replay determinism).
- **When it should NOT appear / be locked:** If the workflow hardcodes a single model, or if administrative policy (`3.6.UR-07`) / `regulated` ZDR routing (`3.3.UR-04.2`) / FinOps budget caps (`RFC-005`) narrow the allowed set to a single endpoint, `/model` either reports `"Model selection is locked by workflow/admin policy"` or hides the switch option.

### Existing Plan for User Choosing Model

Your architecture already has all the building blocks (`inputSchema`, `ModelRegistry`, `PolicyEvaluator`, and UI launch inputs) to support this **without** giving users arbitrary unapproved model access:

1. **Author Declaration in `inputSchema` + Step Binding (`01` / `RFC-001`):**
   - A workflow author declares an explicit input field (e.g., `modelTier: z.enum(['fast', 'reasoning']).default('reasoning')` or `modelId: z.string().optional()`) in the workflow's `inputSchema` (with optional UI metadata hints like `ui:widget: 'model-selector'` or allowed tier filter) and passes `({ input }) => input.modelId` into the agent step's model configuration.
2. **Control-Plane Policy & Registry Intersection (`06` / `03` / `07`):**
   - Before rendering the launch form or chat header selector, the Backstage control plane intersects:
     1. The workflow's declared allowed models/tiers (`DefinitionManifest` JSON Schema projections per `RFC-200` / `ADR-018`),
     2. The operator's `ModelRegistry` (`3.6.UR-07`), and
     3. The caller's `(tenantId, principalId)` permissions & administrative routing overrides (`RFC-201`, `3.6.UR-07`).
   - If administrative policy locks a model/tier (or restricts `regulated` data to ZDR endpoints per `3.3.UR-04.2`), the selector shows only the permitted choices (or hides the override).
3. **How the User Chooses in Backstage UI (`06`):**
   - Rendered as a **dropdown / pill selector** on the workflow's typed launch form (generated from `DefinitionManifest` JSON Schema) or in the **chat composer header** before/between turns—and re-validated server-side on `POST /api/agent-orchestrator/v1/runs` so a modified client payload can never select a disallowed model.

### Should We Autofill `/model` With the Permitted Models?

**Yes—100%!** Just like your `#`/`@` mention autocomplete (`3.3.UR-06.2` / `3.6.UR-06`):

- **Policy-filtered autocomplete (`RFC-201` + `3.6.UR-07`):** When the user types `/model` in the chat composer, the UI fetches/filters the intersection of:
  1. Models/tiers declared eligible by the active workflow (`DefinitionManifest`),
  2. Enabled models in `ModelRegistry` (`3.6.UR-07`), and
  3. Models permitted for the caller's `(tenantId, principalId)` and data-sensitivity class (`3.3.UR-04.2`).
- **Helpful metadata in the dropdown:** Each autofill item can show the model's display name, logical tier (`fast` / `reasoning`), and relative cost tier (`$` / `$$` / `$$$` from the `RFC-005` rate card) so users make informed choices without exposing internal API keys or endpoint URLs.
- **Server-side re-validation:** Even with UI autofill, the control plane re-validates the requested `modelId` against policy and `ModelRegistry` on submission so a crafted request can never bypass admin restrictions.

### Where to Capture This Lesson

You don't need a new ADR or RFC for `/model`—it slots directly into your **Subsystem 06 (`06-backstage-control-plane.md`)** and **Subsystem 03 (`03-agent-reasoning-runtime.md`)** requirements passes alongside `3.3.UR-06.2` / `3.6.UR-06` (slash-command & mention autocomplete) and `3.6.UR-07` (`ModelRegistry` routing overrides).

Define model selection as policy-constrained: show the resolved model/provider per response and record the prompt, selected branch, attachment versions, tools, relevant parameters, and context/compaction version as policy permits. Do not promise that switching preserves *identical* context: context windows, modalities, tool schemas, signed provider-specific reasoning, and redaction rules can differ. Tell the user about omissions or an incompatible handoff.

**Checks:** switch between providers with incompatible tool/reasoning history or image support; compare one slow and one failed model; revoke access to one model or attachment; let both models propose the same write; and continue from each response. Confirm the UI and recorded provenance reflect what actually ran.

## CHAT: File, Image, and Code Attachments in Chat Client

We have the backend storage & large-output plumbing (`ArtifactSink` / `ArtifactRef` and paste/upload fallback), plus `#`/`@` Catalog/Run mentions (`3.3.UR-06.2`), but not an explicit end-to-end chat composer file/image/code attachment contract specified in Subsystem 06 or Subsystem 03.

Here is what is **already in your architecture** vs. **what is missing** if you want WebUI-style file, image, and code-snippet attachments in the chat interface:

### What Your Architecture Already Has

1. **Claim-Check Blob Storage (`ArtifactSink` & `ArtifactRef` — `ADR-006` / `RFC-501`):**
   - Designed specifically so large payloads (logs, diffs, files, reports) never bloat Temporal workflow history (`CD-04`), storing blobs in `ArtifactSink` (with tenant-scoped encryption `3.7.PL-13`) and passing lightweight `ArtifactRef` pointers into Temporal workflows.
2. **Large-Output Inspection (`RFC-500`):**
   - Accepts an opaque `ArtifactRef` in a Temporal Activity and extracts bounded top-k chunks safely.
3. **Paste / Upload Fallback for Auth-Walled URLs (`3.4.UR-06` / `OOS-09`):**
   - When browser scraping is excluded, `3.4.UR-06` explicitly notes *"paste/upload content fallback"*—and `ctx.urlReader.*` (`OWN-07`) reads allowlisted URLs.
4. **`#`/`@` Reference Expansion (`3.3.UR-06.2` / `3.6.UR-06`):**
   - Expands `@component:...` and `#run:<runId>` at ingress, though it explicitly does **not** cover local file/image/code attachments.

### What Is Missing to Enable Chat Attachments

Right now, **neither Subsystem 06 (chat UI & REST upload ingress) nor Subsystem 03 (`ModelExecutor` multimodal message parts)** explicitly defines:

1. **Control-Plane Attachment Upload Endpoint & Limits (`06`):** Multipart/presigned upload (`POST /api/agent-orchestrator/v1/attachments`) validating MIME allow-list, max byte size, `(tenantId, principalId)` ownership (`RFC-201`), and storing the blob in `ArtifactSink` (`RFC-501`) before passing only `{ artifactRef, filename, mimeType, sizeBytes }` into Temporal.
2. **`RedactionEngine` Scanning on Text/Code Attachments (`07` / `RFC-004`):** Scanning uploaded text/code/log files through `RedactionEngine` (`STRICT_REDACT`) before storing or sending to an LLM—and defining policy for **binary/image attachments** (since regex/NER redaction cannot scrub pixels in a screenshot, enterprises often restrict image attachments when `dataClass: 'regulated'` or require `approvedRegulated` vision models).
3. **Multimodal Capability Routing (`03` `ModelRegistry`):** Filtering `ModelRegistry` for `supportsVision: true` when an image attachment is present (and failing clearly if the selected/locked model does not support image inputs).
4. **Chat UI Composer UX (`06`):** Drag-and-drop / paperclip upload, pasted image screenshots, and pasted code blocks (auto-collapsing large pastes >N lines into a named code attachment chip rather than flooding the chat bubble).

### Recommendation: Should You Add This to V1 Scope?

- **Text / Code-Snippet & Log File Attachments (`.txt`, `.md`, `.json`, `.yaml`, `.log`, source code files, pasted screenshots/images):** **Yes—very clean V1 addition** because `ArtifactSink` (`RFC-501`), `RedactionEngine` (`RFC-004`), and Vercel AI SDK multimodal content parts (`03`) already exist underneath.
- **Where to specify it:** Add explicit requirements during your **Subsystem 06** (upload endpoint, MIME/size limits, `ArtifactSink` claim-check, composer attachment chips / large-paste auto-collapse) and **Subsystem 03** (`ModelRegistry` `supportsVision` capability check + `RedactionEngine` text-attachment gate + `regulated` image restriction) passes—no new ADR or RFC needed.

**Our plan.** [Streaming attachment quarantine](../discovery/06-backstage-control-plane.md#L494), [attachment extraction and taint](../discovery/03-agent-reasoning-runtime.md#L362), `ArtifactSink`, and `3.5.PL-05` already cover much of the infrastructure. The [LibreChat review](ANALYSIS_LIBRECHAT.md#131-document-ingestion-can-silently-produce-incomplete-evidence) already recommends per-file completeness and provenance. Do not interpret Open WebUI's upload handler as evidence that its checks are equivalent to our proposed streaming quarantine; in the inspected path, the configured size check occurs after the storage call.

**Recommendation.** In the composer, show each attachment's upload, scanning/extraction, indexing, ready, partial, and failed states as applicable; distinguish attaching a file from actually supplying its whole contents to a model. Record the version and processing path, and disclose truncation, unavailable pages, OCR limitations, or model incompatibility. Enforce type/size policy and quarantine before use, check provider egress before sending original images or documents, and reauthorize source and derivative access at submission and later retrieval. If supporting a referenced session, decide which branch and authorized artifacts are included; do not silently make a private conversation available to another audience.

**Checks:** an oversized upload, unsupported image, OCR failure, partially extracted PDF, attachment revoked during a queued turn, and a referenced chat with restricted artifacts. If full evidence is required, a partial extraction must not satisfy that requirement.

## CHAT: Search in Workflow Run Histories in Chat

Not yet explicitly specified as a full-text search feature—right now you have structured listing & filtering (\**`P7` / `RunStore`), so adding PostgreSQL full-text search (`tsvector`) over session titles and redacted run summaries/events is a very easy, high-value V1 addition for Subsystem 05 & 06.

### What Our Architecture Currently Has

- **Structured List & Filter (`P7` / `RunStore` / `SessionStore` — `RFC-501`):** You have `GET /api/agent-orchestrator/v1/sessions` and `/runs` with cursor pagination, tenant/principal anti-IDOR filtering (`RFC-201`), and structured filters (status, workflow `definitionId`, `entityRef`, date range).
- **What is missing:** There is currently **no explicit keyword/full-text search query parameter** (`?q=...`) specified for searching across past session titles, user prompts, assistant summaries, or `run_events` text.

### How to Add Full-Text Run & Session Search Cleanly in V1 (Zero Extra Infrastructure)

Because **`RunStore`, `SessionStore`, and `run_events` already live in PostgreSQL (`ADR-006` / `RFC-501`)**, you do **not** need Elasticsearch, OpenSearch, or a vector index for chat/run history search:

1. **PostgreSQL Native Full-Text Search (`tsvector` + GIN Index — Subsystem 05):**
   - Maintain a generated `search_tsv` column (with a `GIN` index) over **already `RedactionEngine`-scrubbed** (`ADR-008` / `RFC-004`) session titles, user turn messages, assistant summaries, and normalized error messages in `SessionStore` / `RunStore`.
2. **Strict Anti-IDOR & Tenant Scoping (`RFC-201` / `3.7.PL-06`):**
   - Every search query (`GET /api/agent-orchestrator/v1/sessions?q=...` and `/runs?q=...`) **must** apply the `(tenantId, principalId)` predicate *before* ranking/returning matches—never returning snippets or counts for runs belonging to another tenant or unauthorized user.
3. **Redacted Snippets Only (`ADR-008`):**
   - Search results return matched session/run metadata plus `ts_headline` snippets generated strictly from redacted text (never raw `ArtifactSink` blobs or unredacted Temporal histories).

### Where to Capture This

You don't need a new ADR or RFC—simply add **PostgreSQL full-text search (`?q=...`) over redacted `SessionStore` / `RunStore` records** into your **Subsystem 05** (schema/index) and **Subsystem 06** (session history sidebar search box & query parameter) requirements passes.

## CHAT: External URL (e.g., a Link to Documentation) in Chat

Right now, if a user pastes `https://example.com` into the chat box:

- It is simply passed as **plain text inside the user's message** to the workflow LLM.

- The workflow LLM will **only** fetch that URL if:

  1. The active workflow includes `ctx.urlReader.*` (or a `documentation` / HTTP capability driver) in its permitted capability allow-list (`OWN-07` / `RFC-400`), **AND**
  2. The URL's host matches Backstage's **`backend.reading.allow` URL allowlist** (`ctx.urlReader` security boundary in Backstage), **AND**
  3. The LLM decides to call that tool during its reasoning loop.

- If the URL is behind an auth wall (e.g., private Confluence/Notion without a configured driver) or blocked by `backend.reading.allow`, `3.4.UR-06` (`OOS-09`) explicitly bans headless browser scraping and falls back to **paste/upload content** (`ArtifactSink`).

### Decision: add Explicit URL / Attachment Mention Chips in Chat (`@url:` or Pasted Link Fetch)

If you want WebUI-style `#https://...` or pasted-URL context attachment in the chat composer:

- **Cleanest V1 Pattern:** Keep `3.3.UR-06.2` `#`/`@` auto-expansion strictly for internal Backstage Catalog entities (`@...`) and `#run:...` at ingress (so pasting a URL doesn't trigger unauthenticated SSRF fetches at HTTP ingress), and let the **workflow's Activity-hosted `ctx.urlReader` / `documentation` capability (`RFC-400`)** fetch allowlisted URLs on demand—with **file/snippet paste upload (`ArtifactSink`)** as the immediate fallback for private/auth-walled docs.

**Our plan.** The platform already proposes capability authorization, untrusted-source handling, redaction, citation references and URL restrictions. The [LibreChat multi-hop analysis](ANALYSIS_LIBRECHAT.md#146-web-search-is-a-multi-hop-data-flow-not-one-provider-call) covers the related search/fetch/reranking egress concern.

**Recommendation.** Present **searching**, **fetching**, and **reading sources** separately, with a clear partial-result or failure state. Record whether a citation came from a search snippet, retrieved page, internal source, or another tool; include a source version/time where available, and distinguish a cited source from a verified claim. Apply query egress policy before search, per-hop network restrictions including redirects and connection-time resolution, and untrusted-content controls before model use. External links and automatically loaded images require different controls (`3.6.PL-15`); a link's existence is not permission to load it.

**Checks:** search succeeds but all pages fail, a result redirects to a private address, a fetched page changes after citation, a result contains prompt injection, and a user opens a source they are no longer authorized to see.

## Chat History Feature Where Users Can Switch Between Chats, Inspect Them, and Continue Them

This is explicitly built into our architecture via `P7` (`Durable Sessions`) + `SessionStore` (`RFC-501`) + `RunStore` (`RFC-006`):

1. **Durable Sessions Spanning Multiple Runs (`P7` & `RFC-501`):**
   - Every conversation is a **Session (`sessionId`)** stored in PostgreSQL (`SessionStore`, `RFC-501`) scoped strictly to `(tenantId, principalId)` (`RFC-201` anti-IDOR).
   - A single session can span **multiple sequential Temporal runs** (`run_1`, `run_2`, `run_3`...) plus accumulated `SessionStore` conversational history and linked `RunStore` execution records.
2. **Session History Sidebar / List (`P7` — \*"list, reopen, and follow-up runs"\*):**
   - The Backstage UI provides a **Session History list / sidebar** (just like standard AI chat interfaces) backed by `GET /api/agent-orchestrator/v1/sessions` (paginated, tenant/principal-scoped, auto-titled).
   - Clicking any past or active session:
     - **Replays the full timeline:** Loads historical `AgentStreamPart` events (`run_events` per `RFC-006`), step outcomes, HITL approvals (`RFC-400`), and links to the read-only DAG Run Inspector (`3.6.PL-05`) for any run inside that session.
     - **Attaches live if a run is still active:** Seamlessly transitions from historical replay to live SSE streaming (`Last-Event-ID` per `RFC-006`) so the user can watch progress or send a mid-run `steer` / `abort` signal.
     - **Continues the conversation if idle/completed:** Typing a follow-up message in the composer launches a new follow-up run attached to the same `sessionId`, carrying forward the session's durable context (`RFC-501`).

### Requirements Pass

All of these pieces exist across `P7`, `3.5.PL-06`, `3.6.UR-07`, `RFC-006`, `RFC-200`, and `RFC-501`, so during the **Subsystem 06 requirements pass**, make sure you write explicit `REQ-*` items for:

- The **Session History Sidebar & Multi-Run Session Thread UI** (`list`, `reopen`, `replay-to-live`, and `follow-up turn` over `SessionStore` + `run_events`), and
- The **Schema-Driven Launch / Composer Parameter Controls** (including policy-filtered model/tier selection when declared in `DefinitionManifest`).

## Selecting Workflow in Chat Interface

You already have the exact backend registry for this in `RFC-200` (`Revision Catalog` + `DefinitionManifest`)**, and you just need to surface a lightweight read endpoint + UI selector/slash-command autocomplete in Subsystem 06!

### What Your Architecture Already Has (`RFC-200` & `ADR-018`)

In **`RFC-200` (`Control-Plane / Worker Topology`)** and **`ADR-018` (`Tier 2 DefinitionManifest`)**:

- Every installed workflow/agent plugin registers its **`DefinitionManifest`** (containing `definitionId`, human-readable title/description, `inputSchema` JSON Schema projection, required capabilities, and `irVersion: 1`) into the control plane's **Revision Catalog** (`(definitionId, revision, manifestDigest, handlersDigest) → active Worker Deployment Versions`).
- Your control plane (`06`) also tracks each workflow's approved `activeRevisionId` (`SD-21`) and active worker health/polling availability (`RFC-200` §2.5).
- How to Surface It in the Chat Interface (Combo Button + `/` Slash Command)

### Copy-Paste, may not fit here:

Your architecture supports **both** entry points cleanly (`3.5.PL-06`, `3.3.UR-06.3`, `06`):

1. **Central Agent / Workflow Hub Page (`/agent-orchestrator` in Backstage Sidebar):**
   - A dedicated Backstage frontend route that lists all installed, approved workflow/agent plugins (`Revision Catalog` per `RFC-200`) filtered by the user's RBAC permissions (`RFC-400`).
   - A user can browse workflows by category/domain, pick one (or use pre-loop intent routing `3.3.UR-06.3` / explicit slash commands), and start a chat session there.
2. **Catalog Entity Page Cards & Actions (`3.5.PL-06`):**
   - Individual Backstage plugins (or your core agent frontend plugin) can mount **Entity Cards or "Run Agent" buttons** on Backstage Catalog entity pages (e.g., on `component:default/payments-api`).
   - Clicking **"Diagnose Workflow"** or **"Triage Service"** performs an explicit handoff (`{ agentId: 'service-triage', input: { entityRef: 'component:default/payments-api' } }` per `3.5.PL-06`), opening either an embedded entity-page chat/run panel or the central chat session pre-bound to that `agentId` and `entityRef`.
   - *Note:* There is **no** global floating "scrape-whatever-page-I'm-on" drawer (`OOS-16`)—every chat session is explicitly bound to a chosen workflow/agent definition (`agentId` + pinned `revisionId`).

### Back to normal from copy/paste:

To let users pick or switch workflows directly in the chat composer—e.g. something like `/workflow`:

1. **Control-Plane Discovery Endpoint (`06` — `GET /api/agent-orchestrator/v1/workflows`):**

   - Queries the **Revision Catalog** (`RFC-200`) for approved workflows with an `activeRevisionId` (`SD-21`).
   - Filters the list by the caller's `(tenantId, principalId)` and `PolicyEvaluator` permissions (`RFC-201` / `RFC-400`)—and optionally filters by compatibility when launched from a specific Catalog entity (`entityRef` `inputSchema` match).
   - Returns lightweight metadata (`definitionId`, `title`, `description`, `category`, `activeRevisionId`, `inputSchema`, `allowedModelTiers`).

### Two Seamless Chat Composer UX Entry Points (`06`)

   - **Workflow Combo Button / Pill in the Chat Header/Composer:** Displays the active workflow (e.g., `Service Triage ▾`) and lets the user switch workflows before starting a new session/run (re-rendering any required `inputSchema` fields cleanly).
   - **`/` Slash-Command Autocomplete (`/` or `/agent` / `/workflow`):** Typing `/` in the chat input opens the same permission-filtered workflow dropdown alongside built-in commands (`/model`, `/troubleshoot`), letting keyboard-driven developers select a workflow without touching the mouse.

### One Important Guardrail for Switching Workflows Mid-Chat

- Because each Temporal run is pinned to a single `(definitionId, activeRevisionId)` (`RFC-200`), switching workflows via the combo button or `/` command either **starts a new run/session** bound to the newly chosen workflow or **switches the target workflow for the next follow-up run** within the durable session (`P7` / `RFC-501`)—never mutating an already-running Temporal workflow's `graphIR` mid-flight.

