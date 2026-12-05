# Analysis Scratchpad

## CHAT: File, Image, and Code Attachments in Chat Client

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/03-agent-reasoning-runtime.md` (`§Attachment extraction and taint`), `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md` (`§Streaming attachment quarantine`), and `docs/discovery/07-nfrs-security-observability.md` to locate the existing attachment, `ArtifactSink`, `ModelRegistry`, and acceptance test sections.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Specify the **End-to-End Chat Composer File, Image, and Code-Snippet Attachment Contract, Pre-Storage Streaming Quarantine, Completeness Provenance, and Egress/Reauthorization Guardrails** across `docs/requirements/RELEASE-SCOPE.md`, `03-agent-reasoning-runtime.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Control-Plane Upload Ingress & Pre-Storage Streaming Quarantine (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md`):**
   - Provide `POST /api/agent-orchestrator/v1/attachments` for chat composer file uploads (`.txt`, `.md`, `.json`, `.yaml`, `.log`, source code files, PDFs, and raster images `image/png`, `image/jpeg`, `image/webp`, `image/gif`), pasted screenshots, and large pasted code blocks (auto-collapsed >N lines into a named code attachment chip in Backstage UI).
   - Enforce MIME allow-list, magic-byte validation, and **pre-storage streaming byte-size limits** *before* committing to `ArtifactSink` (`RFC-501`)—never post-storage size checks—followed by `RedactionEngine` (`STRICT_REDACT`, `ADR-008` / `RFC-004`) scanning on text/code/extracted document text.
   - Surface explicit per-attachment lifecycle states in the chat composer: `uploading` → `scanning_and_extracting` → `ready` | `partial` | `failed` (blocking turn submission until in-flight scans finish).
2. **Completeness Provenance & Fail-Closed Full-Evidence Rule (`03-agent-reasoning-runtime.md` & `05-context-memory-and-rag.md`):**
   - Distinguish attaching a file from supplying its full contents to `ModelExecutor`: record `artifactRef`, `version` / `contentHash`, `processingPath` (`inline_text` | `large_output_topk_chunks` | `pdf_text_extract` | `vision_image`), and `completeness` (`complete` | `partial` with explicit `omissions[]` such as `truncated_at_bytes`, `unavailable_pages`, `ocr_unavailable_or_failed`, or `model_vision_unsupported`) in `RunStore` turn provenance.
   - When a workflow/step declares full evidence is required (`requireCompleteExtraction: true`), a `partial` extraction MUST NOT satisfy that requirement—it must fail closed or ask for user confirmation (`CF-14`).
3. **Provider Egress, Vision Capability & Cross-Turn Reauthorization (`03-agent-reasoning-runtime.md` & `06-backstage-control-plane.md`):**
   - Verify `ModelRegistry` `supportsVision: true` and provider egress / `dataClass: 'regulated'` policy (`3.3.UR-04.2`, `ADR-008`) before sending original images or extracted document text to `ModelExecutor` (blocking unredactable image egress to non-approved endpoints under `regulated` policy).
   - Re-verify caller `(tenantId, principalId)` and `PermissionsService` authorization (`RFC-201` / `RFC-400`) on every `ArtifactRef` (and derivative chunks) at **turn submission**, **queued follow-up dequeue** (`P7`), and **subsequent retrieval/replay**; referencing a prior session/run (`#run:<id>`) includes only the caller-authorized branch/summary and re-authorizes each linked artifact individually.
4. **Subsystem 07 Attachment & Ingestion Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 6 verification checks to `07`'s acceptance test suite: (1) oversized upload aborted during streaming before `ArtifactSink` commit, (2) unsupported image / non-vision model rejected or disclosed, (3) OCR failure marked `failed`/`partial` (never silent empty completion), (4) partially extracted PDF marked `partial` and rejected when `requireCompleteExtraction: true`, (5) attachment revoked while a follow-up turn is queued (dequeue fails closed without leaking content), and (6) referenced run/session with restricted artifacts denies unauthorized artifact access.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `requireCompleteExtraction` and `scanning_and_extracting` to confirm `RELEASE-SCOPE.md`, `03-agent-reasoning-runtime.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## CHAT: External URL (e.g., a Link to Documentation) in Chat

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/03-agent-reasoning-runtime.md`, `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate `SessionStore`, `ArtifactSink` (`3.7.PL-13`), `3.6.PL-05`, `3.6.PL-15`, and the `07` acceptance test suites.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Assign the next unused sequential `DF-*` ID in §4 of `docs/requirements/RELEASE-SCOPE.md` only if deferring live executable React/HTML iframe sandboxes. Do **not** create any new ADRs or RFCs.

### Task
Incorporate the **Context Compaction / Non-Empty Prompt Invariant** and the **Artifact Preview Execution & Data-Egress Boundary (`ArtifactSink`, `3.6.PL-05`, `3.6.PL-15`)** lessons from the LibreChat analysis across `docs/requirements/RELEASE-SCOPE.md`, `03-agent-reasoning-runtime.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Manual & Automatic Context Compaction + Progressive Tool-Output Fading (`05-context-memory-and-rag.md`, `03-agent-reasoning-runtime.md`, `06-backstage-control-plane.md`):**
   - Support both threshold-triggered automatic compaction and user-initiated manual compaction (`POST /api/agent-orchestrator/v1/sessions/:sessionId/compact`) when a session is idle, writing a non-destructive `compaction_summary` checkpoint (`RFC-501`) plus a configurable `retainRecent` verbatim tail while keeping the full original transcript visible in the UI and metering summarizer spend under `RFC-005`.
   - If the summarizer Activity fails or returns empty output, leave prior session context unchanged and report the failure cleanly.
   - Support projection-only progressive fading of older large tool outputs (`> minPrunableToolChars`) into `ArtifactRef` pointers in model input assembly without mutating canonical `SessionStore` / `RunStore` records.
   - **Never Degrade to Empty Instructions (`03-agent-reasoning-runtime.md`):** Because workflow/skill revisions are immutably pinned (`ADR-004`, `RFC-200`, `ADR-018`), a missing or inaccessible prompt/skill revision MUST fail closed—never silently execute a turn with empty system instructions.
2. **Artifact Preview Execution & Data-Egress Boundary (`06-backstage-control-plane.md`, `05-context-memory-and-rag.md`, `RELEASE-SCOPE.md` `3.6.PL-05` / `3.6.PL-15`):**
   - **Viewing active/executable content is not equivalent to reading text:** In V1, `ArtifactSink` previews default to **escaped text, syntax-highlighted code/diff viewers, safe Markdown (`3.6.PL-15` with external `<img>` blocked), and sanitized static Mermaid diagrams (`securityLevel: 'strict'`, no `foreignObject` scripts)**—with **zero external bundler/Tailwind CDN dependencies** (`ADR-008`). Live executable React/HTML iframe sandboxes (Sandpack-style) are deferred (`DF-27` in §4, requiring isolated origin, `sandbox` without `allow-same-origin`, strict CSP `connect-src 'none'`, self-hosted bundler, and explicit operator opt-in).
   - **Format-specific renderer & download isolation:** Raw `HTML` and `SVG` artifacts render as escaped source in V1, and artifact download endpoints enforce per-fetch `(tenantId, principalId)` + `PermissionsService` authorization (`RFC-201`), size/MIME limits, `Content-Disposition: attachment`, and `Content-Security-Policy: sandbox; default-src 'none'` so downloaded active files cannot execute scripts in the Backstage origin.
   - **Edited Preview = New Immutable Revision (`ArtifactSink` + `RFC-400`):** Editing an artifact or proposed patch in the UI never overwrites the original verified evidence or approved diff; it creates a new `ArtifactRef` revision (`parentArtifactRef`, `editedBy`, `editedAt`, new `contentHash`, `provenance: 'user_edited'`) and requires fresh `PolicyEvaluator` / HITL approval (`RFC-400`) before any mutating capability can execute it.
3. **Subsystem 07 Artifact Preview & Compaction Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add acceptance checks verifying: (1) malicious external URLs and script-capable `SVG`/`HTML` artifacts cannot execute scripts in Backstage UI or via download headers, (2) zero external CDN requests occur during artifact/Mermaid rendering (`ADR-008`), (3) oversized artifacts enforce size/MIME limits, (4) revoked artifact permissions fail closed on subsequent preview/download fetches, (5) editing an artifact produces a distinct `ArtifactRef` revision requiring fresh `RFC-400` approval before write execution, and (6) failed manual compaction preserves prior session context unchanged.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `parentArtifactRef` and `compaction_summary` to confirm `RELEASE-SCOPE.md` (`3.6.PL-05`, `3.6.PL-15`, `DF-27`), `03-agent-reasoning-runtime.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.
```

## CHAT: **Session History Sidebar, Multi-Run Session Thread UI (`list`, `reopen`, `replay-to-live`, `follow-up turn`), and Schema-Driven Launch/Composer Controls**

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/05-context-memory-and-rag.md`, and `docs/discovery/06-backstage-control-plane.md` to locate `P7` (`3.5.PL-11`, `3.6.PL-19`), `SessionStore`, `RunStore`, and `DefinitionManifest` launch/composer controls.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Explicitly document the **Session History Sidebar, Multi-Run Session Thread UI (`list`, `reopen`, `replay-to-live`, `follow-up turn`), and Schema-Driven Launch / Composer Parameter Controls** in `docs/requirements/RELEASE-SCOPE.md` (`3.6.PL-19` / `P7`) and `docs/discovery/06-backstage-control-plane.md` (cross-linking `05-context-memory-and-rag.md` `SessionStore` / `RunStore`):

1. **Session History Sidebar & Multi-Run Session Thread UI (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md` `3.6.PL-19`):**
   - **Paginated, Auto-Titled Session Sidebar:** Backed by `GET /api/agent-orchestrator/v1/sessions` (`SessionStore`, `RFC-501`), strictly scoped to `(tenantId, principalId)` (`RFC-201` anti-IDOR), displaying session title, active/terminal status badge, bound workflow (`definitionId`), last updated timestamp, and integration with structured filters + `?q=...` full-text search.
   - **Reopen & Full Multi-Run Timeline Replay:** Clicking any session loads its ordered sequence of runs (`run_1`, `run_2`, ...), historical `AgentStreamPart` events (`run_events` per `RFC-006`), HITL approval decisions (`RFC-400`), per-response resolved provenance, and direct links to the read-only DAG Run Inspector (`3.6.PL-05`) for each run.
   - **Seamless Replay-to-Live Attachment:** If the reopened session has an active run (`pending`, `running`, or `suspended`), the UI transitions seamlessly from historical `run_events` replay to live SSE streaming (`Last-Event-ID` per `RFC-006`), enabling mid-run `steer`, `abort`, or follow-up queuing (`3.2.PL-05`).
   - **Follow-Up Turn Continuation:** When the session is idle/completed, submitting a message in the composer starts a new follow-up run bound to the same `sessionId` (`RFC-501`), carrying forward durable session context and enforcing single-active-run `SESSION_BUSY` concurrency protection.
2. **Schema-Driven Launch & Composer Parameter Controls (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md` `3.6.PL-19`):**
   - Render typed launch forms and composer controls from `DefinitionManifest` `inputSchema` JSON Schema projections (`RFC-200`, `ADR-018`), including policy-filtered model/tier selection (`3.6.UR-07`) when declared by the workflow and permitted by caller `(tenantId, principalId)` and data-sensitivity rules (`3.3.UR-04.2`), with mandatory server-side re-validation on `POST /runs`.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `replay-to-live` and `Session History Sidebar` to confirm `RELEASE-SCOPE.md` (`3.6.PL-19`) and `06-backstage-control-plane.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## CHAT: Workflow Discovery & Chat Composer Workflow Selection

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/rfc/RFC-200-control-plane-worker-topology.md` to locate `3.6.UR-06` (mention & slash-command autocomplete), `3.5.PL-06` (entity-page launch handoff), `3.6.PL-20` (`default-general-assistant`), and the `RFC-200` Revision Catalog.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Document **Workflow Discovery (`GET /api/agent-orchestrator/v1/workflows`) and Multi-Surface Workflow Selection (Hub Page, Entity-Page Cards/Actions, Chat Combo Pill, and `/workflow` Slash-Command Autocomplete)** in `docs/requirements/RELEASE-SCOPE.md` (`3.6.UR-06` / `3.5.PL-06`) and `docs/discovery/06-backstage-control-plane.md`:

1. **Control-Plane Workflow Discovery Endpoint (`GET /api/agent-orchestrator/v1/workflows` — `06-backstage-control-plane.md`):**
   - Queries the `RFC-200` Revision Catalog for approved workflows with an `activeRevisionId` (`SD-21`), defaulting to `default-general-assistant` (`3.6.PL-20`) when no specialized workflow is installed or selected.
   - Filters results by caller `(tenantId, principalId)` and `PolicyEvaluator` permissions (`RFC-201` / `RFC-400`), supports optional `?entityRef=...` compatibility filtering (`inputSchema` match), and surfaces worker polling availability (`RFC-200` §2.5) so unavailable definitions are flagged rather than failing post-submit.
   - Returns lightweight metadata (`definitionId`, `title`, `description`, `category`, `activeRevisionId`, `inputSchema`, `allowedModelTiers`, `workerAvailable`).
2. **Unified Multi-Surface & Chat Composer Selection UX (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md` `3.6.UR-06`):**
   - **Central Agent / Workflow Hub (`/agent-orchestrator`):** Browsable, permission-filtered catalog of installed workflows.
   - **Catalog Entity Page Cards & Actions (`3.5.PL-06`):** Explicit handoff (`{ agentId, input: { entityRef } }`) into an embedded entity panel or central session pre-bound to that workflow and entity (with zero global ambient UI scraping per `OOS-16`).
   - **Chat Composer Workflow Combo Pill & `/workflow` Autocomplete:** Displays the active workflow in the chat header/composer and supports `/workflow` (plus `/` / `/agent`) slash-command autocomplete alongside `/model` and `/troubleshoot`.
3. **Pinned-Run & Mid-Session Switch Guardrails (`RFC-200` & `RFC-501`):**
   - Each Temporal run remains immutably pinned to one `(definitionId, activeRevisionId)` (`RFC-200`).
   - Switching workflows via the combo pill or `/workflow` is disabled while a run is actively executing in the session (offering to open a new session instead); on an idle session, switching updates the target workflow for the next follow-up run (`RFC-501`), re-renders required `inputSchema` fields, and carries forward only canonical `SessionStore` conversational context (never incompatible workflow-specific state).

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `/api/agent-orchestrator/v1/workflows` and `/workflow` to confirm `RELEASE-SCOPE.md` (`3.6.UR-06`) and `06-backstage-control-plane.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## CHAT: Schedule Editor Ergonomics, Occurrence Taxonomy & Trigger-Time Reauthorization

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/02-durable-execution-engine.md` (`§Trigger-session` / schedules), `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate `3.1.PL-08`, `3.2.PL-18`, `3.6.PL-06`, and the `07` acceptance test suites.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Enhance `docs/requirements/RELEASE-SCOPE.md` (`3.2.PL-18`, `3.6.PL-06`), `docs/discovery/02-durable-execution-engine.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` with the **Schedule Editor Ergonomics, Occurrence Status Taxonomy, Isolated-Session Destination, and Trigger-Time Reauthorization** rules:

1. **Schedule Editor UX, Next-Run Preview & Occurrence Taxonomy (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md` `3.6.PL-06`):**
   - Support approachable schedule presets (`Once` for one-time future execution, `Hourly`, `Daily`, `Weekly`, `Monthly`, and validated `RRULE`/cron) bound to an explicit IANA timezone, displaying the **next 3–5 computed `nextRuns` timestamps** before saving so DST transitions and schedule cadence are transparent.
   - Provide one-click **`Run now`**, **`Pause / Resume`**, and an **Occurrence History** distinguishing **`scheduled`**, **`queued`**, **`running`**, **`completed`**, **`failed`**, and **`skipped`** (e.g., skipped due to overlap policy or paused state) occurrences, each linking to its isolated run/session and DAG Run Inspector (`3.6.PL-05`).
   - Display on every schedule header: the bound approved workflow `(definitionId, activeRevisionId)` (`RFC-200`, `SD-21`), execution principal / service identity (`RFC-201`), current authorization status, and configured notification destination (`CF-10`, `OWN-07`).
2. **Governance, Trigger-Time Reauthorization & Isolated Session Boundary (`02-durable-execution-engine.md` & `RELEASE-SCOPE.md` `3.2.PL-18`):**
   - Schedules invoke **only** approved, published workflow definitions with validated `inputSchema` payloads (`CD-05`, `ADR-004`)—never ad-hoc unreviewed prompt cron jobs, and external event triggers use `AgentWebhookExtensionPoint` (`SD-04`) rather than URL-path secret tokens.
   - Each scheduled occurrence creates an **isolated background session** (`02` trigger-session boundary)—never silently appending into an active interactive chat—and snapshots the workflow revision (`activeRevisionId`) at occurrence start so mid-run schedule edits only affect future occurrences.
   - Re-evaluate `(tenantId, principalId)` / service-principal validity (`RFC-201`), `PolicyEvaluator` (`RFC-400`), and `TokenBroker` (`ADR-015`) **at trigger time**; if the principal or permission was revoked, transition the occurrence to `failed` (`AUTH_REVOKED` / `POLICY_DENIED`) and surface an actionable alert rather than running with stale authority.
3. **Subsystem 07 Schedule Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add acceptance checks verifying: (1) DST spring-forward / fall-back transitions compute expected IANA timezone `nextRuns`, (2) missed and overlapping occurrences respect Temporal overlap policy and record distinct `skipped` / `queued` / `failed` / `completed` statuses, (3) revoking the owner/service identity fails closed at trigger time without executing capabilities, (4) editing a schedule while an occurrence is running does not mutate the in-flight run, and (5) webhook replay protection (`SD-04` `deliveryId`) prevents duplicate triggered runs.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `nextRuns` and `AUTH_REVOKED` to confirm `RELEASE-SCOPE.md` (`3.2.PL-18`, `3.6.PL-06`), `02-durable-execution-engine.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



