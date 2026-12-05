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



## CHAT: Immutable Run History & Edit/Regenerate as New Follow-Up Run

```markdown
Read `docs/requirements/RELEASE-SCOPE.md`, `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate `P7` (`3.5.PL-11`, `3.6.PL-19`), `SessionStore`, `RunStore`, and the `07` acceptance test suites.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Specify the **Immutable Completed Run History & Edit/Regenerate-as-New-Follow-Up-Run** rule across `docs/requirements/RELEASE-SCOPE.md` (`3.5.PL-11`, `3.6.PL-19`), `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Append-Only Session Lineage (`05-context-memory-and-rag.md` & `RELEASE-SCOPE.md` `3.5.PL-11`):**
   - Completed Temporal runs (`RFC-002`), `RunStore` turn records (`RFC-501`), WORM audit logs (`RFC-004`), and `ADR-014` committed side-effect records are strictly immutable—editing or regenerating an earlier turn NEVER overwrites or deletes historical run records or mutates completed Temporal workflow history.
   - When a user edits/resubmits an earlier prompt or regenerates a response on an idle session (`SESSION_BUSY` enforced if `activeRunId` is active), the platform creates a **new follow-up run** (`RFC-501`) with explicit `parentTurnId` / `branchedFromRunId` lineage referencing the chosen branch point and re-authorizes all referenced `ArtifactRef` attachments (`RFC-201`).
2. **UI Side-Effect Disclosure (`06-backstage-control-plane.md` & `RELEASE-SCOPE.md` `3.6.PL-19`):**
   - If the superseded/branched run recorded committed external side effects in the `ADR-014` outcome ledger (`RFC-400`), Backstage UI explicitly notifies the user before/upon resubmission that editing or regenerating starts a new run and does **not** undo already-committed external actions.
3. **Subsystem 07 Acceptance Check (`07-nfrs-security-observability.md`):**
   - Add an acceptance check verifying that editing or regenerating an earlier turn in a session spawns a distinct `runId` with `parentTurnId` / `branchedFromRunId` lineage while leaving the prior `RunStore` record, `ADR-014` side-effect ledger, and `RFC-004` WORM audit trail completely intact.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `branchedFromRunId` and `parentTurnId` to confirm `RELEASE-SCOPE.md` (`3.5.PL-11`, `3.6.PL-19`), `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## KNOWLEDGE & RAG: @vectorstores Pre-ANN Filtering, Embedding-Space Versioning & Driver Conformance Checks

```markdown
Read `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/07-nfrs-security-observability.md`, `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md`, and `docs/adr/ADR-002-vector-storage-and-rag-architecture.md` to locate `@vectorstores` (`3.5.UR-02`), `pgvector`, and the `07` acceptance test suites.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Harden the **`@vectorstores` Contract & Driver Conformance Suite (`ADR-002` / `RFC-500` / `3.5.UR-02`)** across `docs/discovery/05-context-memory-and-rag.md` and `docs/discovery/07-nfrs-security-observability.md` (aligning with `RFC-500`):

1. **Mandatory Pre-ANN Isolation & Selective-Filter Recall (`05-context-memory-and-rag.md` & `RFC-500`):**
   - Require every `@vectorstores` driver (`@vectorstores/postgres` `pgvector` default and any pluggable driver) to enforce `tenantId`, audience/resource ACL, and lifecycle predicates **inside the trusted retrieval boundary before returning `topK` candidates** (never post-filtering after `topK` ANN search).
   - Configure and verify selective-filter ANN behavior (e.g., `pgvector` iterative index scans / pre-filtered execution) so small tenants or restrictive filters do not suffer silent recall collapse.
   - Maintain strict isolation between `@vectorstores` collections and Mem0 storage (`ADR-006` / `RFC-501`): Mem0 is accessed strictly via governed memory APIs, never by querying or mutating internal Mem0 vector tables.
2. **Embedding-Space Versioning & Fail-Closed Compatibility (`05-context-memory-and-rag.md` & `RFC-500`):**
   - Bind each `@vectorstores` collection to explicit embedding-space metadata: `(embeddingProvider, embeddingModelId, embeddingModelVersion, dimensions, normalization, prefixProfile)`—recognizing that equal dimensions alone do not imply compatible vector spaces.
   - Fail closed (`EMBEDDING_SPACE_MISMATCH`) if a query's embedding space does not match the target collection's pinned space, requiring explicit collection version migration (`v1` → `v2`) rather than mixing incompatible vectors.
3. **Subsystem 07 `@vectorstores` Driver Conformance Checks (`07-nfrs-security-observability.md`):**
   - Add the `@vectorstores` driver conformance suite to `07`: (1) near-neighbor cross-tenant isolation test (identical/near-identical vectors across `tenantA` and `tenantB` never leak across tenants), (2) selective-filter recall test (small-tenant subset inside a large multi-tenant index preserves expected recall), (3) forced index/filter failure test (fails closed cleanly rather than falling back to unfiltered search), and (4) embedding model/version change test (`EMBEDDING_SPACE_MISMATCH` enforced until explicit collection migration).

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `EMBEDDING_SPACE_MISMATCH` and `prefixProfile` to confirm `05-context-memory-and-rag.md` and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## KNOWLEDGE & RAG: Hybrid retrieval and reranking refinements

```markdown
Read `docs/requirements/RELEASE-SCOPE.md` (`3.5.PL-05`), `docs/discovery/05-context-memory-and-rag.md` (`§226` and `@vectorstores`), `docs/discovery/07-nfrs-security-observability.md`, and `docs/rfc/RFC-500-vector-stores-and-large-output-inspection.md` to ensure zero contradiction with existing Mem0 vs. document collection boundaries.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Refine **Hybrid Retrieval, Reranker Egress Governance, and Partial-Degradation Disclosure (`3.5.PL-05` / `RFC-500`)** across `docs/requirements/RELEASE-SCOPE.md` (`3.5.PL-05`), `05-context-memory-and-rag.md`, and `07-nfrs-security-observability.md` without conflating document RAG thresholds with Mem0 memory recall settings:

1. **Pushdown Lexical + Dense Fusion & Scorer Provenance (`05-context-memory-and-rag.md` & `RELEASE-SCOPE.md` `3.5.PL-05`):**
   - Execute lexical (`tsvector`) + dense (`pgvector`) hybrid retrieval via **database pushdown fused with Reciprocal Rank Fusion (`RRF`)** and bounded `candidateLimit`—**never** loading full collections into worker memory to build in-process BM25 indexes.
   - Keep document/TechDocs retrieval thresholds and candidate limits explicitly separate from Mem0 memory recall parameters (`05`).
   - Record scorer provenance on retrieved chunks: `scorerType` (`'hybrid_rrf' | 'dense_only' | 'lexical_only' | 'reranked'`), `rerankerApplied: boolean`, and `rerankerModelId?`.
2. **Pre-Reranker Authorization & Reranker Egress Policy (`05-context-memory-and-rag.md` & `ADR-008`):**
   - Apply identical server-derived `(tenantId, principalId)` ACL, audience, and freshness/lifecycle filters **inside `@vectorstores` before candidates leave the database** across lexical, dense, cached, and fallback paths—and **before** sending any query or candidate text to an external reranker.
   - Treat external rerankers as full data-egress destinations governed by `ModelRegistry` and `ADR-008` / `3.3.UR-04.2` (`regulated` ZDR policy): an unapproved reranker endpoint receives neither the query nor candidate text.
3. **Explicit `partial_degraded` Retrieval Outcome (`05-context-memory-and-rag.md` & `RELEASE-SCOPE.md` `3.5.PL-05`):**
   - When a collection/source fails or an optional reranker is unavailable, surface an explicit `retrievalStatus: 'complete' | 'partial_degraded'` with `failedSources[]` / `degradedStage` rather than silently presenting partial results as exhaustive; fail closed (or request confirmation via `CF-14`) when the workflow step declares `requireCompleteEvidence: true`.
4. **Subsystem 07 Hybrid & Reranker Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 6 verification checks to `07`: (1) exact service/error/CVE identifier retrieved lexically, (2) semantic paraphrase retrieved densely, (3) one of multiple collections fails (`retrievalStatus: 'partial_degraded'`, fails closed under `requireCompleteEvidence: true`), (4) reranker unavailable (`rerankerApplied: false`, `degradedStage` disclosed), (5) selective ACL/tenant filters enforced pre-reranker across lexical and dense paths, and (6) unapproved/non-ZDR reranker under `regulated` data receives neither query nor candidate text.

### Mandatory Verification Grep Before Summary
* Search `docs/requirements/` and `docs/discovery/` for `partial_degraded` and `rerankerApplied` to confirm `RELEASE-SCOPE.md` (`3.5.PL-05`), `05-context-memory-and-rag.md`, and `07-nfrs-security-observability.md` are updated cleanly. Only after that grep confirms completion may you emit your final summary.


```



## KNOWLEDGE & RAG: Content-Addressed Indexing Key Versioning & Chunk Merge Boundaries

```markdown
Read `docs/discovery/05-context-memory-and-rag.md` (around `§Incremental content-addressed indexing` / line 789) and `docs/discovery/07-nfrs-security-observability.md` to locate the incremental indexing specification and Subsystem 05/07 acceptance checks.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Add two targeted invariants to **Incremental Content-Addressed Indexing & Chunk Construction** in `docs/discovery/05-context-memory-and-rag.md` and `docs/discovery/07-nfrs-security-observability.md`:

1. **Composite Content-Addressed Index Key (`05-context-memory-and-rag.md`):**
   - Key incremental indexing and re-index invalidation on `(contentHash, extractorVersion, chunkerVersion, embeddingSpaceId)` rather than `contentHash` alone, so upgrading an extractor/OCR engine or chunker/tokenizer version automatically invalidates and re-indexes unchanged source bytes, and a classification/ACL metadata update without content byte changes updates chunk metadata/filters immediately without stale visibility.
2. **Strict Chunk Merge & Provenance Boundaries (`05-context-memory-and-rag.md`):**
   - Preserve per-chunk source/section/page/line provenance and **never merge adjacent chunks across different documents, distinct document revisions, or differing data classification / authorization boundaries**.
3. **Subsystem 07 Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add verification checks confirming: (1) upgrading `extractorVersion` or `chunkerVersion` with identical source `contentHash` triggers re-extraction/re-chunking, (2) updating document classification/ACL without changing source bytes immediately updates retrieval visibility (`ADR-008` / `RFC-201`), and (3) chunk merging never combines segments from different documents, versions, or classification levels.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `extractorVersion` and `chunkerVersion` to confirm `05-context-memory-and-rag.md` and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```



## KNOWLEDGE & RAG: Typed Read-Only Retrieval Tools, Strict Scope Intersection & Four-State Source Provenance

```markdown
Read `docs/discovery/04-tool-and-capability-registry.md` (around `§Windowed reads` / line 1407), `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate the retrieval capability definitions, `ArtifactSink` windowed-read contract (`RFC-500`), and acceptance checks.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Harden **Agentic Retrieval Tools, Scope Intersection, Four-State Source Provenance, and Untrusted-Data Boundaries** across `docs/discovery/04-tool-and-capability-registry.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Typed Purpose-Specific Read Capabilities — No Shell-Shaped `kb_exec` (`04-tool-and-capability-registry.md`):**
   - Standardize on typed, read-only, schema-validated retrieval capabilities (`discover_sources`, `search_passages` / `ctx.search.query`, `find_exact_text`, and `read_source_window` supporting character `offset`/`maxChars` and line-range `startLine`/`endLine` pagination over `04#L1407` / `RFC-500`)—explicitly rejecting shell-pipeline tools (`kb_exec`) that require custom shell parsers or blur capability boundaries.
   - Enforce per-call and per-run budgets (`maxScanFiles`, `maxMatches`, `maxChars`, latency, and call-count caps) and return explicit `truncated`, `scannedCount`, and `nextCursor` / `nextStartLine` pagination fields on every bounded result.
   - Wrap all retrieved passages, exact-text matches, and windowed reads in untrusted-data framing with source provenance, while keeping `PolicyEvaluator` (`RFC-400`) and HITL approval gates strictly independent of prompt delimiters.
2. **Strict Scope Intersection, Per-Call Reauthorization & Provider Egress Gate (`04-tool-and-capability-registry.md` & `05-context-memory-and-rag.md`):**
   - Compute effective retrieval scope on **every** call as `effectiveScope = selectedScope ∩ workflowAllowlist ∩ tenantPrincipalAcl ∩ providerDataPolicy`.
   - Require workflows (`RFC-200`) to declare explicitly whether an empty `selectedScope` resolves to `none` (default for governed workflows) or `all_authorized`; an omitted/null model argument **never** widens an active `selectedScope`, and out-of-scope IDs are denied.
   - Re-authorize source/document read access (`RFC-201`) on **every** search, exact-match, and windowed-read call (excluding/denying a revoked file inside an otherwise accessible collection), and enforce `ModelRegistry` / `ADR-008` / `3.3.UR-04.2` provider data-classification eligibility **before** returning chunks into the active LLM's prompt (`PROVIDER_DATA_POLICY_EXCLUDED` omission).
   - For workflows requiring guaranteed consultation of specific sources (`requiredEvidenceSources`), execute deterministic workflow pre-steps (`RFC-200`) rather than relying on model tool-choice discretion.
3. **Four-State Source Provenance Visibility (`05-context-memory-and-rag.md` & `06-backstage-control-plane.md`):**
   - Record and surface four distinct source sets per turn/run in `RunStore` (`RFC-501`) and Backstage UI (`3.6.PL-05` / `3.6.PL-19`): `availableSources`, `selectedSources`, `retrievedSources`, and `promptIncludedSources` (plus any `omissions`), so users and auditors can see exactly which sources were attached, queried, excluded, or injected into the prompt.
4. **Subsystem 07 Retrieval Tool & Scope Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 7 verification checks to `07`: (1) empty `selectedScope` under `none` policy returns zero sources without widening, (2) explicitly selected subset blocks omitted/out-of-scope IDs, (3) file revoked mid-session inside an accessible collection is immediately blocked on `read_source_window` / `find_exact_text`, (4) deterministic workflow pre-step satisfies `requiredEvidenceSources` even when the model never invokes retrieval tools, (5) over-broad `find_exact_text` exceeding `maxScanFiles` fails cleanly with narrowing guidance, (6) prompt injection inside a retrieved runbook cannot invoke unauthorized tools or bypass `RFC-400` approval, and (7) a user-authorized `regulated` document is excluded with `PROVIDER_DATA_POLICY_EXCLUDED` when the active session model lacks ZDR/regulated eligibility.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `promptIncludedSources` and `PROVIDER_DATA_POLICY_EXCLUDED` to confirm `04-tool-and-capability-registry.md`, `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.

```

## KNOWLEDGE & RAG: Full-Text Context Mode Contract, Budget Reservation & Honest Inclusion Status

```markdown
Read `docs/discovery/05-context-memory-and-rag.md`, `docs/discovery/06-backstage-control-plane.md`, `docs/discovery/07-nfrs-security-observability.md`, and `docs/discovery/08-ux-and-interaction-design.md` to locate the context assembly / token budgeting flow, source provenance badges, and acceptance checks.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Define the **Full-Text Context Mode Contract, Headroom Reservation, and Honest Inclusion Reporting** across `docs/discovery/05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, `07-nfrs-security-observability.md`, and `08-ux-and-interaction-design.md`:

1. **Per-Source Context Mode & Mandatory Headroom Reservation (`05-context-memory-and-rag.md`):**
   - Define per-source inclusion modes (`focused_retrieval`, `full_text`, `on_demand_tools`), where `full_text` injects the complete available extracted text only after reserving mandatory token headroom for `systemInstructions`, `activeToolSchemas`, `conversationState`, and `reservedOutputTokens`.
   - **Never silently truncate a `full_text` source and report it as full text:** If the full authorized text exceeds remaining context headroom (including after switching to a provider/model with a smaller context window), block silent truncation, surface `actualInclusionStatus: 'excluded_budget'` with `estimatedTokens` vs. `availableContextTokens`, and prompt the user or workflow to choose a bounded alternative (`focused_retrieval`, `read_source_window` range, or larger-context model).
   - Re-verify `RFC-201` read permissions and `ADR-008` / `3.3.UR-04.2` classification eligibility across the **entire** full-text payload on **every turn** before injecting it into the destination provider prompt (catching mid-session revocations or classification upgrades).
   - Wrap full-text injections in untrusted-data framing (`<untrusted_source ...>`) while keeping `RFC-400` capability permissions and approval gates independent.
2. **Transparent Provenance & Completeness Distinction (`05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, `08-ux-and-interaction-design.md`):**
   - Surface per-source inclusion metadata in Backstage UI (`3.6.PL-05` / `3.6.PL-19` / `08`): `requestedMode`, `actualInclusionStatus` (`included_full` | `excluded_budget` | `excluded_policy` | `downgraded_with_consent`), `extractionCompleteness` (`complete` | `partial`), `estimatedTokens`, `sourceRevision`, and `destinationProvider`.
   - Explicitly distinguish **full extracted text** from **complete original document**: when `extractionCompleteness == 'partial'` (e.g., missing OCR page or skipped table), never report the source as complete original coverage even if all extracted text was injected.
3. **Subsystem 07 Full-Text Mode Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 5 verification checks to `07`: (1) a file that fits alone but overflows once conversation history and tool schemas are reserved is never silently truncated or labeled `included_full`, (2) a `full_text` attachment from a scanned PDF with a missing OCR page surfaces `extractionCompleteness: 'partial'`, (3) a mid-session ACL revocation immediately excludes a `full_text` attachment on the next turn (`excluded_policy`), (4) switching mid-session to a provider with a smaller context window triggers explicit `excluded_budget` handling rather than silent drop, and (5) adversarial instructions inside a `full_text` document cannot escalate tool permissions or bypass `RFC-400` approvals.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `actualInclusionStatus` and `excluded_budget` to confirm `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, `07-nfrs-security-observability.md`, and `08-ux-and-interaction-design.md` are updated. Only after that grep confirms completion may you emit your final summary.
```



## KNOWLEDGE & RAG: Staged Index Generation Publishing, Revision Fencing & Cross-Store Sync Recovery

```markdown
Read `docs/discovery/05-context-memory-and-rag.md` (around `§Incremental content-addressed indexing` / line 789), `docs/discovery/06-backstage-control-plane.md`, and `docs/discovery/07-nfrs-security-observability.md` to locate the incremental diff/sync indexing design, Catalog/TechDocs ingestion event handling, and index rebuild drills.

### Strict Execution Rules (Mandatory)
1. **Act immediately:** Make your first file edit in your very first tool-call turn after reading the files above—do NOT spend turns outputting a "plan" message.
2. **Never emit a text-only turn until finished:** In Cline, any response without a tool call ends the session. Do NOT output any text summary until every item below is edited AND verified via `grep`.
3. **Active directories only:** Only read/search `docs/PLANNING.md`, `docs/requirements/`, `docs/discovery/`, `docs/rfc/`, and `docs/adr/`. Strictly ignore `docs/incoming/`.
4. **Preserve all existing IDs (No Renumbering):** Do not renumber any `CD-*`, `REQ-*`, `SD-*`, `CF-*`, `BD-*`, `DF-*`, `OOS-*`, `OWN-*`, `ADR-*`, or `RFC-*` identifiers. Do **not** create any new ADRs or RFCs.

### Task
Harden **Sync Lifecycle States, Staged Generation Publishing, Revision Fencing, and Cross-Store Erasure** across `docs/discovery/05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md`:

1. **Explicit Source & Index Lifecycle State Machine (`05-context-memory-and-rag.md` & `06-backstage-control-plane.md`):**
   - Replace any assumed cross-store single-transaction diff semantics with explicit per-source and per-collection lifecycle states: `pending`, `processing`, `ready`, `partial`, `failed`, `stale`, `deleted`, and `access_revoked`.
   - Never return an unconditional "sync/reindex complete" success status when individual items or collections failed; report structured counts (`succeeded`, `failed`, `skipped`, `stale`), per-item errors, `sourceRevision`, `lastSuccessfulSyncAt`, and actionable retry controls in Backstage (`06`).
2. **Staged Generation Publishing & Revision Fencing (`05-context-memory-and-rag.md`):**
   - **Stage-then-Flip Publishing:** Build and validate replacement extracted text, chunks, and vector/lexical index entries under a new `indexGeneration` before flipping the active serving pointer. Never delete the prior active revision prior to replacement readiness.
   - **Temporary Stale Fallback (Policy-Gated):** Retain the prior `indexGeneration` for read availability during a failed/in-progress update **only** when current `RFC-201` permissions and `ADR-008` classification policies still permit access, and tag returned citations as `stale` (`activeIndexGeneration != latestSourceRevision`). Define per-workflow `failClosedOnStaleOrPartial` behavior for high-assurance workflows.
   - **Monotonic Revision/Generation Fencing & Idempotency:** Fence all async ingestion jobs, webhook deliveries, and delayed retries by monotonic `(sourceRevision, indexGeneration)` fencing tokens so out-of-order webhooks or late retries cannot overwrite a newer generation or resurrect a `deleted` or `access_revoked` source. Treat client-supplied content hashes as optimization/dedup hints only—never as authorization or proof of client integrity.
3. **Immediate Logical Suppression & Multi-Store Erasure (`05-context-memory-and-rag.md` & `07-nfrs-security-observability.md`):**
   - Upon `deleted` or `access_revoked` events, immediately suppress the source/generation at query time via authoritative metadata/ACL filtering (`RFC-201`) **before** asynchronous physical cleanup completes across object storage, extracted text, chunks, vector/lexical indexes, caches, and previews.
   - Document explicitly that full index rebuilds (`07` rebuild drills) require authoritative source bytes and active source access to still exist; sources stored as text-only or without retained originals must be flagged as non-rebuildable from source.
4. **Subsystem 07 Sync, Fencing & Recovery Acceptance Checks (`07-nfrs-security-observability.md`):**
   - Add the 6 verification checks to `07`: (1) failure after staging starts but before replacement `indexGeneration` is ready preserves policy-authorized prior revision with `stale` label (or fails closed when `failClosedOnStaleOrPartial` is set), (2) out-of-order webhook updates (`rev 2` followed by delayed `rev 1`) are fenced and never regress active index state, (3) permission-only or embedding-model-version-only changes trigger re-evaluation/re-indexing even with unchanged file bytes, (4) deleting or revoking a source while a retry job is queued immediately suppresses results and prevents resurrection, (5) worker restart mid-rebuild recovers idempotently without leaving orphaned active pointers, and (6) partial failure in 1 of N collections reports `partial` status with per-collection diagnostics rather than `ready`.

### Mandatory Verification Grep Before Summary
* Search `docs/discovery/` for `indexGeneration` and `failClosedOnStaleOrPartial` to confirm `05-context-memory-and-rag.md`, `06-backstage-control-plane.md`, and `07-nfrs-security-observability.md` are updated. Only after that grep confirms completion may you emit your final summary.
```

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

