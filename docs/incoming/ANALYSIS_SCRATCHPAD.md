# Analysis Scratchpad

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

